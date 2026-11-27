/**
 * private Pi 的飞书群消息回复预览工具。
 *
 * 模型先用只读搜索定位一条消息，再提供一个最终正文。宿主重新读取原消息、
 * 核对时间与内容摘要后，才复用既有消息服务创建 `message.reply` 待批准计划。
 * 工具不批准、不派发、不发通知，也不调用消息写接口。
 */

import { z } from "zod";
import { makePlanId } from "../contracts/ids.js";
import { conversationReplyPreviewInputSchema } from "../contracts/conversation.js";
import { parseInput } from "../contracts/schemas.js";
import type {
  LaneToolDefinition,
  PrivateLaneToolContext,
} from "../ports/laneRunner.js";
import type { ConversationReadService } from "./conversationReadService.js";
import { requirePairedDeviceActor } from "./support.js";

export const PRIVATE_CONVERSATION_REPLY_PREPARE_TOOL_NAME =
  "prepare_private_feishu_reply";

const REPLY_PREVIEW_TTL_MS = 10 * 60 * 1_000;
const inputSchema = conversationReplyPreviewInputSchema;

export class PrivateConversationReplyAgentService {
  constructor(
    private readonly conversations: Pick<
      ConversationReadService,
      "prepareReply" | "repliesEnabled"
    >,
  ) {}

  toolsFor(
    actor: unknown,
    context: PrivateLaneToolContext,
  ): readonly LaneToolDefinition[] {
    const verifiedActor = requirePairedDeviceActor(actor);
    if (!this.conversations.repliesEnabled) return [];
    return [{
      name: PRIVATE_CONVERSATION_REPLY_PREPARE_TOOL_NAME,
      label: "Prepare a private Feishu group reply",
      description:
        "Create one awaiting-approval reply preview for a message previously found with search_feishu_group_messages. Use this only when the user explicitly asks Pi to prepare a reply. Copy the selected message's conversation_id, message_id, sent_at, content_digest and the search range exactly, and provide the final reply body. The host rereads the source message before creating the private plan. This does not approve, dispatch, notify, or send anything; the user must review and approve the separate preview on the paired phone. Never tell the user that a reply was sent.",
      parameters: z.toJSONSchema(inputSchema),
      execute: async (_id, args, signal) => {
        const parsed = parseInput(inputSchema, args);
        signal?.throwIfAborted();
        const plan = await this.conversations.prepareReply(verifiedActor, {
          ...parsed,
          expires_in_ms: REPLY_PREVIEW_TTL_MS,
        });
        context.record_artifact?.({
          kind: "action_preview",
          ledger: "message_send",
          object_id: makePlanId(plan.plan_id),
          revision: plan.revision,
        });
        signal?.throwIfAborted();
        return JSON.stringify({
          status: "approval_preview_created",
          kind: "message_reply",
          state: "awaiting_approval",
          message: "已准备群消息回复预览，尚未批准或发送。",
          open_path: "/mobile/agent/page",
          approval_calls: 0,
          dispatch_calls: 0,
          remote_effects: "none",
        });
      },
    }];
  }
}
