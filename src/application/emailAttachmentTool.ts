import { z } from "zod";
import type { PairedDeviceActor } from "../contracts/common.js";
import { AppError } from "../contracts/errors.js";
import { MOBILE_AGENT_IMAGE_MIME_TYPES, MOBILE_AGENT_MAX_EMAIL_SOURCES, MOBILE_AGENT_MAX_IMAGE_BYTES } from "../contracts/mobile.js";
import { parseInput } from "../contracts/schemas.js";
import type { LaneToolDefinition, PrivateLaneToolContext } from "../ports/laneRunner.js";
import { attachmentReadPositionSchema, readAttachmentContent, type AttachmentTextReaders } from "./mobileAgentAttachments.js";
import type { EmailSourceLocator } from "./searchService.js";
import type { StoredEmailAttachmentService } from "./storedEmailAttachmentService.js";

const attachmentInput = attachmentReadPositionSchema.extend({
  email_index: z.number().int().positive().optional().describe("当前工具列表或搜索结果中的邮件序号。"),
  attachment_index: z.number().int().positive().optional().describe("这封邮件返回的附件序号。"),
  operation: z.enum(["list", "read", "attach"]).default("read"),
});

type EmailAttachmentContext = Pick<PrivateLaneToolContext, "record_artifact" | "list_previous_email_sources"> & {
  readonly record_output: NonNullable<PrivateLaneToolContext["record_output"]>;
};

export interface EmailAttachmentToolOptions extends AttachmentTextReaders {
  readonly source: Pick<StoredEmailAttachmentService, "describeForDevice" | "downloadForDevice">;
}

export function createEmailAttachmentTool(
  actor: PairedDeviceActor,
  context: EmailAttachmentContext,
  options: EmailAttachmentToolOptions,
) {
  const sources: EmailSourceLocator[] = [];
  const describe = (source: EmailSourceLocator) => {
    const detail = options.source.describeForDevice(actor, source.object_id, source.revision);
    if (detail === undefined || detail.attachments.length === 0) return undefined;
    let index = sources.findIndex((entry) => entry.object_id === source.object_id && entry.revision === source.revision);
    if (index < 0) index = sources.push(source) - 1;
    return { email_index: index + 1, ...detail };
  };
  return {
    describe,
    tool: {
      name: "use_private_email_attachment",
      label: "读取邮件附件",
      description: "list 列出这项任务前文查过的近期邮件和附件。read 阅读文件，可指定页码、节或偏移；attach 把原件附到当前答复。read 和 attach 使用本轮 list 或 search_private_workspace 返回的邮件和附件序号。找不到旧版本时重新搜索。不会发送或转发邮件。",
      parameters: z.toJSONSchema(attachmentInput, { io: "input" }),
      execute: async (_id, args, signal, addImage) => {
        const input = parseInput(attachmentInput, args);
        signal?.throwIfAborted();
        if (input.operation === "list") {
          const seen = new Set<string>();
          const emails: NonNullable<ReturnType<typeof describe>>[] = [];
          for (const source of context.list_previous_email_sources?.() ?? []) {
            if (seen.has(source.object_id)) continue;
            const detail = describe(source);
            if (detail === undefined) continue;
            seen.add(source.object_id);
            emails.push(detail);
            if (emails.length === MOBILE_AGENT_MAX_EMAIL_SOURCES) break;
          }
          return JSON.stringify({ email_attachments: emails });
        }
        if (input.email_index === undefined || input.attachment_index === undefined) {
          throw new AppError("invalid_request", "读取或附回时需要邮件和附件序号");
        }
        const email = sources[input.email_index - 1];
        if (email === undefined) throw new AppError("precondition_failed", "请先搜索或列出前文邮件");
        const { name, mime_type, content } = await options.source.downloadForDevice(
          actor, email.object_id, email.revision, input.attachment_index, signal,
        );
        signal?.throwIfAborted();
        context.record_artifact?.({ kind: "email_source", ...email });
        const imageMime = MOBILE_AGENT_IMAGE_MIME_TYPES.find((type) => type === mime_type);
        const file = { name, mime_type, data: content.toString("base64") };
        if (input.operation === "attach") {
          context.record_output({ ...file, kind: "file" });
          return JSON.stringify({ status: "attached", name, byte_length: content.byteLength });
        }
        if (imageMime !== undefined) {
          if (addImage === undefined) return JSON.stringify({ status: "vision_unavailable", name });
          if (content.byteLength > MOBILE_AGENT_MAX_IMAGE_BYTES) throw new AppError("payload_too_large");
          addImage({ data: file.data, mime_type: imageMime });
          return JSON.stringify({ status: "ok", mode: "image", name });
        }
        return readAttachmentContent(file, input, options, { signal, addImage, recordOutput: context.record_output });
      },
    } satisfies LaneToolDefinition,
  };
}
