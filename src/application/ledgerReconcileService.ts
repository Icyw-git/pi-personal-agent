/**
 * E1-d-3 / NEXT-11 切片 2：跨台账核对路由。
 *
 * 只把“核对 unknown/未确认结果”路由到各台账已有的只读核对方法：
 * - 邮件 → `ActionService.reconcile`，只查询远端并更新回执；
 * - social → `SocialReactService.reconcile`，只查询目标状态；
 * - 消息 → `MessageSendService.reconcile`，只查询远端消息，不重发；
 * - 课程提交/重交 → 按原平台回执读取本人提交。
 * - 课程上传 → 无对应查询端口。
 *
 * 本服务不派发、不重发、不写新表，也不把某个台账的 id 拿到另一个台账查询。
 */

import { z } from "zod";
import type { ActionNotificationState, ActionReceipt } from "../contracts/action.js";
import {
  ACTION_LEDGER_KINDS,
  type LedgerReconcileResult,
} from "../contracts/maintenance.js";
import type { SocialReactDispatch } from "../contracts/social.js";
import type { MessageSendDispatch } from "../contracts/message.js";
import { parseInput } from "../contracts/schemas.js";
import type { DomainStore } from "../ports/domainStore.js";
import { notificationStateOf } from "./notificationService.js";
import type { CourseSubmissionDeviceApprovalPort } from "./courseSubmissionPlanService.js";
import {
  requireActionActor,
  runCommandAsync,
  type ApplicationDeps,
} from "./support.js";

const CONTROL_CHARACTER_PATTERN = /[\u0000-\u001f\u007f]/u;

const reconcileInputSchema = z.strictObject({
  ledger: z.enum(ACTION_LEDGER_KINDS),
  record_id: z
    .string()
    .min(1)
    .max(256)
    .refine(
      (value) => !CONTROL_CHARACTER_PATTERN.test(value),
      "invalid_record_id",
    ),
});

/** 邮件核对只依赖这一个窄方法；便于测试替换且不暴露其他行动写入口。 */
export interface EmailLedgerReconciler {
  reconcile(actor: unknown, input: unknown): Promise<ActionReceipt>;
}

/** social 核对同样只依赖窄方法；未注入时明确报告不可用。 */
export interface SocialLedgerReconciler {
  reconcile(actor: unknown, input: unknown): Promise<SocialReactDispatch>;
}

/** 消息核对只查询远端消息；不派发、不重发。 */
export interface MessageLedgerReconciler {
  reconcile(actor: unknown, input: unknown): Promise<MessageSendDispatch>;
}

export class LedgerReconcileService {
  private readonly deps: ApplicationDeps;
  private readonly email: EmailLedgerReconciler;
  private readonly social: SocialLedgerReconciler | undefined;
  private readonly message: MessageLedgerReconciler | undefined;

  constructor(
    deps: ApplicationDeps,
    email: EmailLedgerReconciler,
    social?: SocialLedgerReconciler | undefined,
    message?: MessageLedgerReconciler | undefined,
    private readonly courseSubmission?: Pick<CourseSubmissionDeviceApprovalPort, "reconcile">,
  ) {
    this.deps = deps;
    this.email = email;
    this.social = social;
    this.message = message;
  }

  /** 本机与已配对设备都只触发查询式核对；不派发、不重发。 */
  async reconcile(actor: unknown, input: unknown): Promise<LedgerReconcileResult> {
    requireActionActor(actor);
    const parsed = parseInput(reconcileInputSchema, input);
    return runCommandAsync(this.deps, "reconcileLedgerItem", async () => {
      switch (parsed.ledger) {
        case "email_action": {
          const receipt = await this.email.reconcile(actor, {
            plan_id: parsed.record_id,
          });
          return {
            outcome: "reconciled",
            ledger: "email_action",
            record_id: parsed.record_id,
            state: receipt.execution_state,
            verification: receipt.verification,
            execution_code: receipt.execution_code,
            notification: this.notificationFor(this.deps.store, parsed.record_id),
            updated_at: receipt.updated_at,
          };
        }
        case "social_react": {
          if (this.social === undefined) {
            return {
              outcome: "unsupported",
              ledger: "social_react",
              record_id: parsed.record_id,
              reason: "social_reconciler_unavailable",
            };
          }
          const dispatch = await this.social.reconcile(actor, {
            plan_id: parsed.record_id,
          });
          return {
            outcome: "reconciled",
            ledger: "social_react",
            record_id: parsed.record_id,
            state: dispatch.state,
            verification: dispatch.verification,
            execution_code: dispatch.execution_code,
            notification: this.notificationFor(this.deps.store, parsed.record_id),
            updated_at: dispatch.updated_at,
          };
        }
        case "message_send": {
          if (this.message === undefined) {
            return {
              outcome: "unsupported",
              ledger: "message_send",
              record_id: parsed.record_id,
              reason: "message_reconciler_unavailable",
            };
          }
          const dispatch = await this.message.reconcile(actor, {
            plan_id: parsed.record_id,
          });
          return {
            outcome: "reconciled",
            ledger: "message_send",
            record_id: parsed.record_id,
            state: dispatch.state,
            verification: dispatch.verification,
            execution_code: dispatch.execution_code,
            notification: this.notificationFor(this.deps.store, parsed.record_id),
            updated_at: dispatch.updated_at,
          };
        }
        case "course_submission": {
          if (this.courseSubmission?.reconcile === undefined) {
            return {
              outcome: "unsupported", ledger: parsed.ledger, record_id: parsed.record_id, reason: "no_unified_reconcile",
            };
          }
          const receipt = await this.courseSubmission.reconcile(actor, { plan_id: parsed.record_id });
          if (receipt === undefined) {
            return {
              outcome: "unsupported", ledger: parsed.ledger, record_id: parsed.record_id,
              reason: "course_submission_receipt_unconfirmed",
            };
          }
          const verified = receipt.state === "succeeded";
          return {
            outcome: "reconciled",
            ledger: parsed.ledger,
            record_id: parsed.record_id,
            state: verified ? "succeeded" : "unknown",
            verification: verified ? "verified" : "inconclusive",
            execution_code: receipt.error_code ?? "ok",
            notification: "not_applicable",
            updated_at: receipt.updated_at,
          };
        }
        case "course_upload":
          return {
            outcome: "unsupported",
            ledger: parsed.ledger,
            record_id: parsed.record_id,
            reason: "no_unified_reconcile",
          };
      }
    });
  }

  private notificationFor(
    store: DomainStore,
    planId: string,
  ): ActionNotificationState {
    const delivery = store.read((tx) =>
      tx.findLatestDeliveryBySource("action", planId),
    );
    return notificationStateOf(delivery);
  }
}
