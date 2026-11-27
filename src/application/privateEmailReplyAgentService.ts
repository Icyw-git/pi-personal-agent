/**
 * private Pi natural-language reply preparation for locally collected email.
 *
 * The model supplies a source phrase and final body. The host resolves the
 * source sender, thread, RFC Message-ID, reply subject and active account, then
 * creates an awaiting-approval plan. It never approves, dispatches or sends.
 */

import { z } from "zod";
import {
  parseInput,
  privateEmailReplyProposalInputSchema,
} from "../contracts/schemas.js";
import type {
  LaneToolDefinition,
  PrivateLaneToolContext,
} from "../ports/laneRunner.js";
import type { ActionService } from "./actionService.js";
import type { DeviceApprovalService } from "./deviceApprovalService.js";
import type { EmailDraftService } from "./emailDraftService.js";
import { digestParts, requirePairedDeviceActor } from "./support.js";

export const PRIVATE_EMAIL_REPLY_PREPARE_TOOL_NAME =
  "prepare_private_email_reply";

const PRIVATE_EMAIL_REPLY_TTL_MS = 10 * 60 * 1_000;

export interface PrivateEmailReplyAgentServiceOptions {
  readonly drafts: Pick<
    EmailDraftService,
    "prepareStoredReplyPlanForPairedDevice"
  >;
  readonly actions: Pick<ActionService, "prepareFromDraftInTransaction">;
  readonly approvals: Pick<DeviceApprovalService, "listPending">;
}

export class PrivateEmailReplyAgentService {
  constructor(
    private readonly options: PrivateEmailReplyAgentServiceOptions,
  ) {}

  toolsFor(
    actor: unknown,
    context: PrivateLaneToolContext,
  ): readonly LaneToolDefinition[] {
    requirePairedDeviceActor(actor);
    return [{
      name: PRIVATE_EMAIL_REPLY_PREPARE_TOOL_NAME,
      label: "Prepare a private email reply",
      description:
        "Prepare a reply preview for a saved email. Use search_private_workspace to find the original and put a distinctive phrase in target.match_text. Provide the final body. Set audience=all or quote_source=true when requested. For selected original attachments use source_attachments with the exact name and one-based index, or include_source_attachments=true when asked for all originals. To include files from the current request, add request_attachments with kind=file or output and the exact name and index, or kind=image with the input image index. The two sources can be combined. The user reviews the preview, approves and sends separately.",
      parameters: z.toJSONSchema(privateEmailReplyProposalInputSchema),
      execute: async (_id, args, signal) => {
        const verifiedActor = requirePairedDeviceActor(actor);
        const parsed = parseInput(privateEmailReplyProposalInputSchema, args);
        signal?.throwIfAborted();

        this.options.approvals.listPending(verifiedActor);
        signal?.throwIfAborted();

        const prepared =
          await this.options.drafts.prepareStoredReplyPlanForPairedDevice(
            verifiedActor,
            parsed,
            context.request_id,
            (tx, draft) =>
              this.options.actions.prepareFromDraftInTransaction(tx, draft, {
                operationId: `operation_agent_${digestParts([
                  "private-email-reply",
                  verifiedActor.device_id,
                  context.request_id,
                  draft.draft_id,
                ]).slice(0, 96)}`,
                expiresInMs: PRIVATE_EMAIL_REPLY_TTL_MS,
              }),
            signal,
            context.read_current_email_attachments,
          );
        if (prepared.status === "not_found") {
          return JSON.stringify({
            status: "not_found",
            kind: "email_reply",
            message:
              "没有找到匹配的本地邮件。请让用户提供更独特的主题、发件人或正文片段。",
          });
        }
        if (prepared.status === "ambiguous") {
          return JSON.stringify({
            status: "ambiguous",
            kind: "email_reply",
            match_count: prepared.match_count,
            message:
              "有多封本地邮件匹配。请让用户提供更独特的主题、发件人或正文片段。",
          });
        }
        if (prepared.status === "reply_target_unavailable") {
          return JSON.stringify({
            status: "reply_target_unavailable",
            kind: "email_reply",
            message:
              "这封本地邮件缺少可验证的回复标识，无法安全关联原线程；请重新读取该邮件后再试。",
          });
        }
        if (prepared.status === "source_attachments_unavailable" || prepared.status === "source_attachment_selection_mismatch") {
          return JSON.stringify({
            status: prepared.status,
            kind: "email_reply",
            message: prepared.status === "source_attachment_selection_mismatch"
              ? "附件名称和序号与原邮件不一致。请重新查找原邮件的附件后再准备回复。"
              : "无法读取原邮件附件，尚未创建回复预览。请稍后重试，或只按正文回复。",
          });
        }

        const plan = prepared.plan;
        context.record_artifact?.({
          kind: "action_preview",
          ledger: "email_action",
          object_id: plan.plan_id,
          revision: plan.revision,
        });
        signal?.throwIfAborted();

        return JSON.stringify({
          status: "reply_preview_created",
          kind: "email_reply",
          state: "awaiting_approval",
          attachment_count: prepared.attachment_count,
          message: prepared.attachment_count === 0
            ? "已准备邮件回复预览，尚未批准或发送。"
            : `已准备邮件回复预览，包含 ${prepared.attachment_count} 个附件，尚未批准或发送。`,
          open_path: "/mobile/agent/page",
          approval_calls: 0,
          dispatch_calls: 0,
          remote_effects: "none",
        });
      },
    }];
  }
}
