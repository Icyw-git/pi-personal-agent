/**
 * private Pi 的飞书群消息发送预览工具。
 *
 * 模型可先列出或搜索可见群聊，再提交目标群标识与最终正文。宿主重新读取
 * 当前可见群列表，确认目标仍是群聊后才复用既有 `message.send` 计划。
 * 工具不批准、不派发、不发通知，也不调用消息写接口。
 */

import { z } from "zod";
import { makePlanId } from "../contracts/ids.js";
import { parseInput } from "../contracts/schemas.js";
import type {
  LaneToolDefinition,
  PrivateLaneToolContext,
} from "../ports/laneRunner.js";
import type { ConversationReadService } from "./conversationReadService.js";
import { requirePairedDeviceActor } from "./support.js";

export const PRIVATE_FEISHU_MESSAGE_PREPARE_TOOL_NAME =
  "prepare_private_feishu_message";

const MESSAGE_PREVIEW_TTL_MS = 10 * 60 * 1_000;
const inputSchema = z.strictObject({
  conversation_id: z.string().min(1).max(256),
  body: z.string().min(1).max(4_000_000),
});

export class PrivateFeishuMessageAgentService {
  constructor(
    private readonly conversations: Pick<
      ConversationReadService,
      "prepareMessage" | "messagesEnabled"
    >,
  ) {}

  toolsFor(
    actor: unknown,
    context: PrivateLaneToolContext,
  ): readonly LaneToolDefinition[] {
    const verifiedActor = requirePairedDeviceActor(actor);
    if (!this.conversations.messagesEnabled) return [];
    return [{
      name: PRIVATE_FEISHU_MESSAGE_PREPARE_TOOL_NAME,
      label: "Prepare a private Feishu group message",
      description:
        "Create one awaiting-approval text-message preview for a visible Feishu group. Use this only when the user explicitly asks Pi to send, announce, or post a message to a group. Find the group first with list_feishu_groups or search_feishu_group_messages, then pass its conversation_id and the final body. The host rechecks that the group is currently visible before creating the private plan. This does not approve, dispatch, notify, or send anything; the user must review and approve the preview on the paired phone. Never tell the user that a message was sent.",
      parameters: z.toJSONSchema(inputSchema),
      execute: async (_id, args, signal) => {
        const parsed = parseInput(inputSchema, args);
        signal?.throwIfAborted();
        const plan = await this.conversations.prepareMessage(verifiedActor, {
          ...parsed,
          expires_in_ms: MESSAGE_PREVIEW_TTL_MS,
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
          kind: "message_send",
          state: "awaiting_approval",
          message: "已准备群消息发送预览，尚未批准或发送。",
          open_path: "/mobile/agent/page",
          approval_calls: 0,
          dispatch_calls: 0,
          remote_effects: "none",
        });
      },
    }];
  }
}
