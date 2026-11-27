import { z } from "zod";
import type { PairedDeviceActor } from "../contracts/common.js";
import type { MobileAgentGroupMessageSource } from "../contracts/conversation.js";
import { AppError } from "../contracts/errors.js";
import { MOBILE_AGENT_IMAGE_MIME_TYPES, MOBILE_AGENT_MAX_FILE_BYTES, MOBILE_AGENT_MAX_IMAGE_BYTES } from "../contracts/mobile.js";
import { parseInput } from "../contracts/schemas.js";
import { requireActivePairedDevice } from "../domain/device.js";
import type { LaneToolDefinition, PrivateLaneToolContext } from "../ports/laneRunner.js";
import type { ConversationReadService } from "./conversationReadService.js";
import { attachmentReadPositionSchema, readAttachmentContent, sanitizeMobileAgentFileName,
  type AttachmentTextReaders } from "./mobileAgentAttachments.js";
import type { ApplicationDeps } from "./support.js";

const attachmentInput = attachmentReadPositionSchema.pick({
  page: true, pdf_mode: true, section: true, archive_entry: true, offset: true, byte_offset: true, max_chars: true,
}).extend({
  group_id: z.string().min(1).max(256),
  message_id: z.string().min(1).max(256),
  resource_index: z.number().int().min(0).max(15).describe("选中消息的 resources 中给出的序号。"),
  operation: z.enum(["read", "attach"]).default("read"),
});

export interface ConversationAttachmentOptions extends AttachmentTextReaders {
  readonly conversations: Pick<ConversationReadService, "readMessageResource">;
}

async function readResourceBytes(body: ReadableStream<Uint8Array>, limit: number, signal?: AbortSignal): Promise<Buffer> {
  const reader = body.getReader();
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal?.addEventListener("abort", cancel, { once: true });
  const chunks: Uint8Array[] = [];
  let size = 0;
  let finished = false;
  try {
    signal?.throwIfAborted();
    for (;;) {
      const { value, done } = await reader.read();
      signal?.throwIfAborted();
      if (done) {
        finished = true;
        return Buffer.concat(chunks, size);
      }
      size += value.byteLength;
      if (size > limit) throw new AppError("payload_too_large");
      chunks.push(value);
    }
  } finally {
    signal?.removeEventListener("abort", cancel);
    if (!finished) await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export function createConversationAttachmentTool(
  deps: ApplicationDeps,
  actor: PairedDeviceActor,
  context: PrivateLaneToolContext & Required<Pick<PrivateLaneToolContext, "record_output">>,
  options: ConversationAttachmentOptions,
): { remember(source: MobileAgentGroupMessageSource): void; tool: LaneToolDefinition } {
  const messages = new Map<string, MobileAgentGroupMessageSource>();
  const key = (groupId: string, messageId: string) => JSON.stringify([groupId, messageId]);
  const assertActive = () => deps.store.read((tx) => requireActivePairedDevice(tx.findDevice(actor.device_id)));
  return {
    remember(source) {
      messages.set(key(source.message.conversation_id, source.message.message_id), source);
    },
    tool: {
      name: "read_feishu_group_attachment",
      label: "读取群消息附件",
      description: "按需读取当前对话已查到的飞书群消息附件，包括前文的查阅结果。使用原结果给出的群、消息和附件序号。read 阅读内容，attach 将原件附到本次答复。附件已变更或原引用不可用时，重新查阅消息。",
      parameters: z.toJSONSchema(attachmentInput, { io: "input" }),
      execute: async (_id, args, signal, addImage) => {
        const input = parseInput(attachmentInput, args);
        signal?.throwIfAborted();
        assertActive();
        const messageKey = key(input.group_id, input.message_id);
        const source = messages.get(messageKey)
          ?? context.find_previous_group_message_source?.(input.group_id, input.message_id);
        if (source === undefined) throw new AppError("precondition_failed", "请先查找这条群消息");
        const resource = await options.conversations.readMessageResource(actor, source.message, input.resource_index, source.resource_version);
        const imageMime = MOBILE_AGENT_IMAGE_MIME_TYPES.find((value) => value === resource.mime_type);
        const limit = input.operation === "read" && imageMime !== undefined ? MOBILE_AGENT_MAX_IMAGE_BYTES : MOBILE_AGENT_MAX_FILE_BYTES;
        const tooLarge = resource.byte_length !== undefined && resource.byte_length > limit;
        const noVision = input.operation === "read" && imageMime !== undefined && addImage === undefined;
        if (signal?.aborted || tooLarge || noVision) {
          await resource.body.cancel().catch(() => {});
          signal?.throwIfAborted();
          return JSON.stringify({ status: tooLarge ? "file_too_large" : "vision_unavailable" });
        }
        const bytes = await readResourceBytes(resource.body, limit, signal);
        assertActive();
        if (!messages.has(messageKey)) {
          messages.set(messageKey, source);
          context.record_group_message_source?.(source);
        }
        const file = { name: sanitizeMobileAgentFileName(resource.name), mime_type: resource.mime_type,
          data: bytes.toString("base64") };
        if (input.operation === "attach") {
          context.record_output({ ...file, kind: imageMime === undefined ? "file" : "image" });
          return JSON.stringify({ status: "attached", name: file.name, byte_length: bytes.length });
        }
        if (imageMime !== undefined) {
          addImage?.({ data: file.data, mime_type: imageMime });
          return JSON.stringify({ status: "ok", mode: "image", name: file.name });
        }
        return readAttachmentContent(file, input, options, { signal, addImage });
      },
    },
  };
}
