/**
 * E1-d-2：跨台账只读维护投影。
 *
 * 只读取既有台账，回答“现在有哪些执行、核验或通知需要人工关注”。
 * 不写数据库、不调用连接器、不重发 unknown，也不提供统一的批准/核对入口；
 * 每个动作的核对仍走自己的服务与输入契约。
 */

import type {
  ActionMaintenanceAction,
  ActionNotificationState,
  ActionVerificationState,
  DeliveryRecord,
} from "../contracts/action.js";
import type {
  CourseUploadDispatch,
  CourseUploadDispatchState,
} from "../contracts/course.js";
import {
  ACTION_LEDGER_KINDS,
  type ActionLedgerKind,
  type CrossLedgerMaintenanceView,
  type LedgerAttentionReason,
  type LedgerDispatchState,
  type LedgerMaintenanceEntry,
} from "../contracts/maintenance.js";
import type { DomainTransaction } from "../ports/domainStore.js";
import { makeCourseSubmissionDispatchId, makeSubmissionPlanId } from "../contracts/ids.js";
import { messageActionType } from "../contracts/message.js";
import { aggregateCourseUploadDispatchState } from "../domain/courseDispatchAggregate.js";
import { courseSubmissionNeedsReconcile } from "../domain/courseSubmissionOutcome.js";
import { notificationStateOf } from "./notificationService.js";
import {
  requireLedgerReadActor,
  runCommand,
  type ActionActor,
  type ApplicationDeps,
} from "./support.js";

interface EntryDraft {
  readonly ledger: ActionLedgerKind;
  readonly record_id: string;
  readonly action_type: string;
  readonly safe_ref?: string | undefined;
  readonly plan_state: LedgerMaintenanceEntry["plan_state"];
  readonly dispatch_state?: LedgerDispatchState | undefined;
  readonly verification: ActionVerificationState;
  readonly notification: ActionNotificationState | "not_applicable";
  readonly reasons: readonly LedgerAttentionReason[];
  readonly allowed_actions: readonly ActionMaintenanceAction[];
  readonly updated_at: string;
}

function latestTimestamp(left: string, right: string): string {
  return Date.parse(right) > Date.parse(left) ? right : left;
}

function isVerificationAttention(verification: ActionVerificationState): boolean {
  return (
    verification === "mismatch" ||
    verification === "unverified" ||
    verification === "inconclusive"
  );
}

function verificationReason(
  verification: ActionVerificationState,
): LedgerAttentionReason | undefined {
  switch (verification) {
    case "mismatch":
      return "verification_mismatch";
    case "unverified":
      return "verification_unverified";
    case "inconclusive":
      return "verification_inconclusive";
    default:
      return undefined;
  }
}

function notificationNeedsAttention(
  notification: ActionNotificationState | "not_applicable",
): boolean {
  return notification === "failed" || notification === "abandoned";
}

function notificationActionAllowed(
  delivery: DeliveryRecord | undefined,
): boolean {
  return (
    delivery !== undefined &&
    delivery.state !== "delivered" &&
    delivery.state !== "abandoned"
  );
}

function aggregateUploadState(
  dispatches: readonly CourseUploadDispatch[],
): CourseUploadDispatchState | undefined {
  return aggregateCourseUploadDispatchState(dispatches);
}

export class ActionMaintenanceService {
  private readonly deps: ApplicationDeps;

  constructor(deps: ApplicationDeps, private readonly courseReconcileAvailable = false) {
    this.deps = deps;
  }

  getView(actor: unknown): CrossLedgerMaintenanceView {
    const verified = requireLedgerReadActor(actor);
    return runCommand(this.deps, "getLedgerMaintenance", () => {
      const now = this.deps.clock.now();
      return this.deps.store.read((tx) => this.viewInTransaction(tx, now, verified));
    });
  }

  /** 供工作台在同一只读事务内复用，不嵌套事务。 */
  viewInTransaction(
    tx: DomainTransaction,
    now: string,
    actor?: ActionActor,
  ): CrossLedgerMaintenanceView {
    const entries: EntryDraft[] = [
      ...this.emailEntries(tx),
      ...this.courseUploadEntries(tx),
      ...this.courseSubmissionEntries(tx, actor),
      ...this.socialEntries(tx),
      ...this.messageEntries(tx),
    ];
    const ledgerOrder = new Map<ActionLedgerKind, number>(
      ACTION_LEDGER_KINDS.map((kind, index) => [kind, index]),
    );
    entries.sort((left, right) => {
      const byTime = Date.parse(right.updated_at) - Date.parse(left.updated_at);
      if (byTime !== 0) {
        return byTime;
      }
      const byLedger =
        (ledgerOrder.get(left.ledger) ?? 0) -
        (ledgerOrder.get(right.ledger) ?? 0);
      return byLedger !== 0
        ? byLedger
        : left.record_id.localeCompare(right.record_id);
    });

    const counts: Record<ActionLedgerKind, number> = {
      email_action: 0,
      course_upload: 0,
      course_submission: 0,
      social_react: 0,
      message_send: 0,
    };
    for (const entry of entries) {
      counts[entry.ledger] += 1;
    }
    return {
      generated_at: now,
      entries,
      counts: {
        email_action: counts.email_action,
        course_upload: counts.course_upload,
        course_submission: counts.course_submission,
        social_react: counts.social_react,
        message_send: counts.message_send,
      },
      total: entries.length,
      resend_supported: false,
      automatic_retry_supported: false,
    };
  }

  private emailEntries(tx: DomainTransaction): EntryDraft[] {
    const entries: EntryDraft[] = [];
    for (const plan of tx.listActionPlans()) {
      const receipt = tx.findReceiptByPlan(plan.plan_id);
      const delivery = tx.findLatestDeliveryBySource("action", plan.plan_id);
      const notification = notificationStateOf(delivery);
      const executionAttention =
        plan.execution_state === "unknown" ||
        plan.execution_state === "failed" ||
        plan.execution_state === "dispatch_intent";
      const verification =
        receipt?.verification ??
        (plan.execution_state === "dispatch_intent" ? "inconclusive" : "pending");
      const verificationAttention =
        !executionAttention && isVerificationAttention(verification);
      const notificationAttention = notificationNeedsAttention(notification);
      if (
        !executionAttention &&
        !verificationAttention &&
        !notificationAttention
      ) {
        continue;
      }

      const reasons: LedgerAttentionReason[] = [];
      if (plan.execution_state === "unknown") {
        reasons.push("unknown_result");
      }
      if (plan.execution_state === "failed") {
        reasons.push("failed_result");
      }
      if (plan.execution_state === "dispatch_intent") {
        reasons.push("intent_unsettled");
      }
      if (verificationAttention) {
        const reason = verificationReason(verification);
        if (reason !== undefined) {
          reasons.push(reason);
        }
      }
      if (notificationAttention) {
        reasons.push("notification_failed");
      }

      const allowed: ActionMaintenanceAction[] = [];
      if (
        plan.execution_state === "unknown" ||
        plan.execution_state === "failed" ||
        verificationAttention
      ) {
        allowed.push("reconcile");
      }
      if (notificationActionAllowed(delivery)) {
        allowed.push("retry_notification");
      }

      entries.push({
        ledger: "email_action",
        record_id: plan.plan_id,
        action_type: plan.action_type,
        safe_ref: plan.safe_ref,
        plan_state: plan.execution_state,
        verification,
        notification,
        reasons,
        allowed_actions: allowed,
        updated_at: plan.updated_at,
      });
    }
    return entries;
  }

  private courseUploadEntries(tx: DomainTransaction): EntryDraft[] {
    const dispatchesByPlan = new Map<string, CourseUploadDispatch[]>();
    for (const dispatch of tx.listCourseUploadDispatches()) {
      const existing = dispatchesByPlan.get(dispatch.plan_id) ?? [];
      existing.push(dispatch);
      dispatchesByPlan.set(dispatch.plan_id, existing);
    }

    const entries: EntryDraft[] = [];
    for (const plan of tx.listCourseUploadPlans()) {
      const dispatches = dispatchesByPlan.get(plan.plan_id) ?? [];
      const dispatchState = aggregateUploadState(dispatches);
      if (dispatchState === undefined || dispatchState === "succeeded") {
        continue;
      }

      const reasons: LedgerAttentionReason[] = [];
      if (dispatches.some((dispatch) => dispatch.state === "unknown")) {
        reasons.push("unknown_result");
      }
      if (dispatches.some((dispatch) => dispatch.state === "failed")) {
        reasons.push("failed_result");
      }
      if (dispatches.some((dispatch) => dispatch.state === "intent_recorded")) {
        reasons.push("intent_unsettled");
      }

      let updatedAt = plan.updated_at;
      for (const dispatch of dispatches) {
        updatedAt = latestTimestamp(updatedAt, dispatch.updated_at);
      }
      entries.push({
        ledger: "course_upload",
        record_id: plan.plan_id,
        action_type: "course.upload",
        safe_ref: plan.safe_ref,
        plan_state: plan.state,
        dispatch_state: dispatchState,
        verification: "inconclusive",
        notification: "not_applicable",
        reasons,
        // 课程台账没有统一的核对方法；核对仍由用户与课程入口完成。
        allowed_actions: [],
        updated_at: updatedAt,
      });
    }
    return entries;
  }

  private courseSubmissionEntries(tx: DomainTransaction, actor?: ActionActor): EntryDraft[] {
    const entries: EntryDraft[] = [];
    for (const plan of tx.listCourseSubmissionPlans()) {
      const dispatch = tx.findCourseSubmissionDispatchByPlan(
        makeSubmissionPlanId(plan.plan_id),
      );
      if (dispatch === undefined || dispatch.state === "succeeded") {
        continue;
      }
      const reasons: LedgerAttentionReason[] = [];
      if (dispatch.state === "unknown") {
        reasons.push("unknown_result");
      }
      if (dispatch.state === "failed") {
        reasons.push("failed_result");
      }
      if (dispatch.state === "intent_recorded") {
        reasons.push("intent_unsettled");
      }
      entries.push({
        ledger: "course_submission",
        record_id: plan.plan_id,
        action_type:
          plan.mode === "resubmit" ? "course.resubmit" : "course.submit",
        safe_ref: plan.safe_ref,
        plan_state: plan.state,
        dispatch_state: dispatch.state,
        verification: "inconclusive",
        notification: "not_applicable",
        reasons,
        allowed_actions: this.courseReconcileAvailable && courseSubmissionNeedsReconcile(dispatch.state) &&
            (actor?.surface !== "paired_device" || plan.approval?.approver?.device_id === actor.device_id) &&
            tx.findCourseSubmissionAcknowledgment(makeCourseSubmissionDispatchId(dispatch.dispatch_id)) !== undefined
          ? ["reconcile"]
          : [],
        updated_at: latestTimestamp(plan.updated_at, dispatch.updated_at),
      });
    }
    return entries;
  }

  private socialEntries(tx: DomainTransaction): EntryDraft[] {
    const entries: EntryDraft[] = [];
    for (const plan of tx.listSocialReactPlans()) {
      const dispatch = tx.findSocialReactDispatchByPlan(plan.plan_id);
      const delivery = tx.findLatestDeliveryBySource("action", plan.plan_id);
      const notification = notificationStateOf(delivery);
      const executionAttention =
        plan.state === "unknown" ||
        plan.state === "failed" ||
        dispatch?.state === "unknown" ||
        dispatch?.state === "failed" ||
        dispatch?.state === "dispatching";
      const verification = dispatch?.verification ?? "pending";
      const verificationAttention =
        !executionAttention && isVerificationAttention(verification);
      const notificationAttention = notificationNeedsAttention(notification);
      if (
        !executionAttention &&
        !verificationAttention &&
        !notificationAttention
      ) {
        continue;
      }

      const reasons: LedgerAttentionReason[] = [];
      if (plan.state === "unknown" || dispatch?.state === "unknown") {
        reasons.push("unknown_result");
      }
      if (plan.state === "failed" || dispatch?.state === "failed") {
        reasons.push("failed_result");
      }
      if (dispatch?.state === "dispatching") {
        reasons.push("intent_unsettled");
      }
      if (verificationAttention) {
        const reason = verificationReason(verification);
        if (reason !== undefined) {
          reasons.push(reason);
        }
      }
      if (notificationAttention) {
        reasons.push("notification_failed");
      }

      const allowed: ActionMaintenanceAction[] = [];
      if (plan.state === "unknown" || plan.state === "failed" || verificationAttention) {
        allowed.push("reconcile");
      }
      if (notificationActionAllowed(delivery)) {
        allowed.push("retry_notification");
      }

      entries.push({
        ledger: "social_react",
        record_id: plan.plan_id,
        action_type: plan.payload.kind,
        safe_ref: plan.safe_ref,
        plan_state: plan.state,
        ...(dispatch === undefined ? {} : { dispatch_state: dispatch.state }),
        verification,
        notification,
        reasons,
        allowed_actions: allowed,
        updated_at:
          dispatch === undefined
            ? plan.updated_at
            : latestTimestamp(plan.updated_at, dispatch.updated_at),
      });
    }
    return entries;
  }

  /**
   * NEXT-11 切片 2：消息发送台账。
   *
   * 与 social 同构：正文、会话 id 与远端消息 id 都不进入维护视图；
   * 核对只查询既有派发，通知重试只重送同一低敏 Delivery。
   */
  private messageEntries(tx: DomainTransaction): EntryDraft[] {
    const entries: EntryDraft[] = [];
    for (const plan of tx.listMessageSendPlans()) {
      const dispatch = tx.findMessageSendDispatchByPlan(plan.plan_id);
      const delivery = tx.findLatestDeliveryBySource("action", plan.plan_id);
      const notification = notificationStateOf(delivery);
      const executionAttention =
        plan.state === "unknown" ||
        plan.state === "failed" ||
        dispatch?.state === "unknown" ||
        dispatch?.state === "failed" ||
        dispatch?.state === "dispatching";
      const verification = dispatch?.verification ?? "pending";
      const verificationAttention =
        !executionAttention && isVerificationAttention(verification);
      const notificationAttention = notificationNeedsAttention(notification);
      if (
        !executionAttention &&
        !verificationAttention &&
        !notificationAttention
      ) {
        continue;
      }

      const reasons: LedgerAttentionReason[] = [];
      if (plan.state === "unknown" || dispatch?.state === "unknown") {
        reasons.push("unknown_result");
      }
      if (plan.state === "failed" || dispatch?.state === "failed") {
        reasons.push("failed_result");
      }
      if (dispatch?.state === "dispatching") {
        reasons.push("intent_unsettled");
      }
      if (verificationAttention) {
        const reason = verificationReason(verification);
        if (reason !== undefined) {
          reasons.push(reason);
        }
      }
      if (notificationAttention) {
        reasons.push("notification_failed");
      }

      const allowed: ActionMaintenanceAction[] = [];
      if (
        plan.state === "unknown" ||
        plan.state === "failed" ||
        verificationAttention
      ) {
        allowed.push("reconcile");
      }
      if (notificationActionAllowed(delivery)) {
        allowed.push("retry_notification");
      }

      entries.push({
        ledger: "message_send",
        record_id: plan.plan_id,
        action_type: messageActionType(plan.canonicalization_version),
        safe_ref: plan.safe_ref,
        plan_state: plan.state,
        ...(dispatch === undefined ? {} : { dispatch_state: dispatch.state }),
        verification,
        notification,
        reasons,
        allowed_actions: allowed,
        updated_at:
          dispatch === undefined
            ? plan.updated_at
            : latestTimestamp(plan.updated_at, dispatch.updated_at),
      });
    }
    return entries;
  }
}
