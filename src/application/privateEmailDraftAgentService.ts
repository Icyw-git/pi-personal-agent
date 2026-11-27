/**
 * private Pi 的手机自然语言邮件草稿与动作预览工具。
 *
 * 草稿工具只写入本地草稿；动作工具可同时生成待批准计划。
 * 两者都不批准、派发或联系邮件连接器。
 */

import { z } from "zod";
import type { ActionPlan } from "../contracts/action.js";
import {
  parseInput,
  privateEmailActionInputSchema,
  privateEmailDraftManagementInputSchema,
  privateEmailDraftProposalInputSchema,
} from "../contracts/schemas.js";
import type {
  LaneToolDefinition,
  PrivateLaneToolContext,
} from "../ports/laneRunner.js";
import type { DeviceApprovalService } from "./deviceApprovalService.js";
import type { EmailDraftService } from "./emailDraftService.js";
import type { ActionService } from "./actionService.js";
import {
  digestParts,
  requirePairedDeviceActor,
} from "./support.js";

export const PRIVATE_EMAIL_DRAFT_PREPARE_TOOL_NAME =
  "prepare_private_email_draft";
export const PRIVATE_EMAIL_DRAFT_MANAGEMENT_TOOL_NAME =
  "manage_private_email_draft";
export const PRIVATE_EMAIL_ACTION_PREPARE_TOOL_NAME =
  "prepare_private_email_action";

const PRIVATE_EMAIL_ACTION_TTL_MS = 10 * 60 * 1_000;

export interface PrivateEmailDraftAgentServiceOptions {
  readonly drafts: Pick<
    EmailDraftService,
    | "prepareProposedForPairedDevice"
    | "prepareProposedPlanForPairedDevice"
    | "prepareExistingPlanForPairedDevice"
    | "findProposedForPairedDevice"
    | "reviseFromDevice"
  >;
  readonly actions: Pick<ActionService, "prepareFromDraftInTransaction">;
  readonly approvals: Pick<DeviceApprovalService, "listPending">;
}

export class PrivateEmailDraftAgentService {
  private readonly drafts: PrivateEmailDraftAgentServiceOptions["drafts"];
  private readonly actions: PrivateEmailDraftAgentServiceOptions["actions"];
  private readonly approvals: PrivateEmailDraftAgentServiceOptions["approvals"];

  constructor(options: PrivateEmailDraftAgentServiceOptions) {
    this.drafts = options.drafts;
    this.actions = options.actions;
    this.approvals = options.approvals;
  }

  toolsFor(
    actor: unknown,
    context: PrivateLaneToolContext,
  ): readonly LaneToolDefinition[] {
    requirePairedDeviceActor(actor);
    return [
      {
        name: PRIVATE_EMAIL_DRAFT_PREPARE_TOOL_NAME,
        label: "Prepare a private email draft",
        description:
          "Create one editable private email draft for later review. Provide recipients, subject and body grounded in the request. When explicitly asked to attach files, use request_attachments with kind=file or output and the exact name and one-based index shown in this request, or kind=image with the one-based input image index. The host copies those bytes into the draft. This creates no send plan and contacts no email provider.",
        parameters: z.toJSONSchema(privateEmailDraftProposalInputSchema),
        execute: async (_id, args, signal) => {
          const verifiedActor = requirePairedDeviceActor(actor);
          const parsed = parseInput(privateEmailDraftProposalInputSchema, args);
          signal?.throwIfAborted();

          // The existing pending projection is the active-device check.
          this.approvals.listPending(verifiedActor);
          signal?.throwIfAborted();

          const view = this.drafts.prepareProposedForPairedDevice(
            verifiedActor,
            parsed,
            context.request_id,
            context.read_current_email_attachments,
          );
          context.record_artifact?.({
            kind: "email_draft",
            object_id: view.draft.draft_id,
            revision: view.draft.revision,
          });
          signal?.throwIfAborted();

          return JSON.stringify({
            status: "draft_created",
            kind: "email_draft",
            state: "local_draft",
            message: "已创建本地邮件草稿，尚未批准或发送。",
            open_path: "/mobile/agent/page",
            dispatch_calls: 0,
            remote_effects: "none",
          });
        },
      },
      {
        name: PRIVATE_EMAIL_DRAFT_MANAGEMENT_TOOL_NAME,
        label: "Revise a private email draft",
        description:
          "Revise the subject or body of one existing local private email draft only when the user explicitly asks to change it. Put a distinctive phrase from the draft's current subject or body in target.match_text and provide only the fields that should change. The host locates the draft and preserves its recipients, visibility, thread target, and attachments. If more than one draft matches, ask the user for a more distinctive phrase. This does not create an approval, prepare a send plan, contact an email provider, or send anything.",
        parameters: z.toJSONSchema(
          privateEmailDraftManagementInputSchema,
        ),
        execute: async (_id, args, signal) => {
          const verifiedActor = requirePairedDeviceActor(actor);
          const parsed = parseInput(
            privateEmailDraftManagementInputSchema,
            args,
          );
          signal?.throwIfAborted();

          this.approvals.listPending(verifiedActor);
          signal?.throwIfAborted();

          const matches = this.drafts.findProposedForPairedDevice(
            verifiedActor,
            parsed.target,
          );
          if (matches.length === 0) {
            return JSON.stringify({
              status: "not_found",
              kind: "email_draft",
              operation: "revise",
              message:
                "没有找到匹配的本地邮件草稿。请让用户提供主题或正文中的独特片段。",
            });
          }
          if (matches.length > 1) {
            return JSON.stringify({
              status: "ambiguous",
              kind: "email_draft",
              operation: "revise",
              match_count: matches.length,
              message:
                "有多封本地邮件草稿匹配。请让用户提供更独特的主题或正文片段。",
            });
          }

          const current = matches[0]!;
          const subject = parsed.changes.subject ?? current.payload.subject;
          const body = parsed.changes.body ?? current.payload.body;
          if (
            subject === current.payload.subject &&
            body === current.payload.body
          ) {
            return JSON.stringify({
              status: "already_applied",
              kind: "email_draft",
              operation: "revise",
              state: "local_draft",
              message: "这封本地邮件草稿已经是所需内容，未重复修改。",
              dispatch_calls: 0,
              remote_effects: "none",
            });
          }

          const revised = this.drafts.reviseFromDevice(verifiedActor, {
            draft_id: current.draft.draft_id,
            expected_revision: current.draft.revision,
            subject,
            body,
          });
          signal?.throwIfAborted();
          context.record_artifact?.({
            kind: "email_draft",
            object_id: revised.draft_id,
            revision: revised.revision,
          });

          return JSON.stringify({
            status: "draft_revised",
            kind: "email_draft",
            operation: "revise",
            state: "local_draft",
            message: "已更新本地邮件草稿，尚未批准或发送。",
            open_path: "/mobile/agent/page",
            approval_calls: 0,
            dispatch_calls: 0,
            remote_effects: "none",
          });
        },
      },
      {
        name: PRIVATE_EMAIL_ACTION_PREPARE_TOOL_NAME,
        label: "Prepare a private email for approval",
        description:
          "Prepare an email send preview. For an existing local draft, provide only target.match_text with a distinctive phrase from its current subject or body. For a new email, provide recipients, subject and body grounded in the request. When explicitly asked to attach files, use request_attachments with kind=file or output and the exact name and one-based index shown in this request, or kind=image with the one-based input image index. The preview includes the exact selected bytes. The user must review, approve and send separately.",
        parameters: z.toJSONSchema(privateEmailActionInputSchema),
        execute: async (_id, args, signal) => {
          const verifiedActor = requirePairedDeviceActor(actor);
          const parsed = parseInput(privateEmailActionInputSchema, args);
          signal?.throwIfAborted();

          // The existing pending projection is the active-device check.
          this.approvals.listPending(verifiedActor);
          signal?.throwIfAborted();

          const operationId = (kind: string, target: string) =>
            `operation_agent_${digestParts([
              kind,
              verifiedActor.device_id,
              context.request_id,
              target,
            ]).slice(0, 96)}`;

          let plan: ActionPlan;
          if ("target" in parsed) {
            const prepared = this.drafts.prepareExistingPlanForPairedDevice(
              verifiedActor,
              parsed.target,
              (tx, draft) =>
                this.actions.prepareFromDraftInTransaction(tx, draft, {
                  operationId: operationId(
                    "private-email-action-from-draft",
                    draft.draft_id,
                  ),
                  expiresInMs: PRIVATE_EMAIL_ACTION_TTL_MS,
                }),
            );
            if (prepared.status !== "prepared") {
              return JSON.stringify({
                ...prepared,
                kind: "email_action",
                message: "请提供草稿主题或正文中更独特的片段。",
              });
            }
            plan = prepared.plan;
          } else {
            plan = this.drafts.prepareProposedPlanForPairedDevice(
              verifiedActor,
              parsed,
              context.request_id,
              (tx, draft) =>
                this.actions.prepareFromDraftInTransaction(tx, draft, {
                  operationId: operationId(
                    "private-email-action",
                    JSON.stringify(parsed),
                  ),
                  expiresInMs: PRIVATE_EMAIL_ACTION_TTL_MS,
                }),
              context.read_current_email_attachments,
            ).plan;
          }
          context.record_artifact?.({
            kind: "action_preview",
            ledger: "email_action",
            object_id: plan.plan_id,
            revision: plan.revision,
          });
          signal?.throwIfAborted();

          return JSON.stringify({
            status: "approval_preview_created",
            kind: "email_action",
            state: "awaiting_approval",
            message: "已准备邮件发送预览，尚未批准或发送。",
            open_path: "/mobile/agent/page",
            approval_calls: 0,
            dispatch_calls: 0,
            remote_effects: "none",
          });
        },
      },
    ];
  }
}
