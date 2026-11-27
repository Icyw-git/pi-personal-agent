/**
 * E1-d-2 / NEXT-11 切片 2：跨台账只读维护投影。
 *
 * 把邮件行动、课程上传、课程提交、social 互动与消息发送各自的台账聚合成
 * 一份“需要人工关注”的视图。它只读数据库，不调用连接器、不重发、不重试
 * 业务动作，也不把不同动作套成同一种载荷结构；每项仍带自己的台账类型与
 * 原始状态。
 *
 * `record_id` 是私密工作台内部标识，不是可对外分发的深链令牌；
 * 各台账的新计划都额外提供不透明 `safe_ref`。旧课程行可能缺少该字段，
 * 此时不进入深链，也不回填猜测值。
 */

import type {
  ActionExecutionState,
  ActionMaintenanceAction,
  ActionNotificationState,
  ActionVerificationState,
  DeliveryState,
} from "./action.js";
import type {
  CourseSubmissionDispatchState,
  CourseSubmissionPlanState,
  CourseUploadDispatchState,
  CourseUploadPlanState,
} from "./course.js";
import type {
  MessageSendDispatchState,
  MessageSendPlanState,
} from "./message.js";
import type {
  SocialReactDispatchState,
  SocialReactPlanState,
} from "./social.js";

export const ACTION_LEDGER_KINDS = [
  "email_action",
  "course_upload",
  "course_submission",
  "social_react",
  "message_send",
] as const;
export type ActionLedgerKind = (typeof ACTION_LEDGER_KINDS)[number];

export type LedgerPlanState =
  | ActionExecutionState
  | CourseUploadPlanState
  | CourseSubmissionPlanState
  | SocialReactPlanState
  | MessageSendPlanState;

export type LedgerDispatchState =
  | CourseUploadDispatchState
  | CourseSubmissionDispatchState
  | SocialReactDispatchState
  | MessageSendDispatchState;

export const LEDGER_ATTENTION_REASONS = [
  "unknown_result",
  "failed_result",
  "intent_unsettled",
  "verification_mismatch",
  "verification_unverified",
  "verification_inconclusive",
  "notification_failed",
] as const;
export type LedgerAttentionReason =
  (typeof LEDGER_ATTENTION_REASONS)[number];

/**
 * 单条需要关注的台账记录。
 *
 * `needs_attention` 不设为恒真字面量，避免调用方把它当作可配置字段；
 * 只有 `reasons` 至少一项的记录才会出现在视图里。
 */
export interface LedgerMaintenanceEntry {
  readonly ledger: ActionLedgerKind;
  /** 计划标识；课程与 social 不复制正文或远端对象标识。 */
  readonly record_id: string;
  /** 台账自己的动作类型，例如 `email.send`、`course.upload`、`social.react`。 */
  readonly action_type: string;
  /** E1-d-33：四类台账的新记录都生成；旧课程行可能缺少。 */
  readonly safe_ref?: string | undefined;
  readonly plan_state: LedgerPlanState;
  /** 已有派发记录时的聚合状态；没有派发记录时省略。 */
  readonly dispatch_state?: LedgerDispatchState | undefined;
  readonly verification: ActionVerificationState;
  /** 课程台账当前不产生 Delivery，因此为 `not_applicable`。 */
  readonly notification: ActionNotificationState | "not_applicable";
  readonly reasons: readonly LedgerAttentionReason[];
  /**
   * 仅表示该台账已有对应能力；调用方仍需带台账类型与真实主键。
   * 邮件/social/消息的 `reconcile` 只做查询，不派发、不重发。
   */
  readonly allowed_actions: readonly ActionMaintenanceAction[];
  readonly updated_at: string;
}

export interface LedgerMaintenanceCounts {
  readonly email_action: number;
  readonly course_upload: number;
  readonly course_submission: number;
  readonly social_react: number;
  readonly message_send: number;
}

export interface CrossLedgerMaintenanceView {
  readonly generated_at: string;
  readonly entries: readonly LedgerMaintenanceEntry[];
  readonly counts: LedgerMaintenanceCounts;
  readonly total: number;
  /** 固定为 false：unknown/失败记录没有一键重发入口。 */
  readonly resend_supported: false;
  /** 固定为 false：通知重试与业务动作重试严格分开。 */
  readonly automatic_retry_supported: false;
}

/** 台账核对输入：台账类型与真实主键，不接受跨台账猜测。 */
export interface LedgerReconcileInput {
  readonly ledger: ActionLedgerKind;
  readonly record_id: string;
}

export type LedgerReconcileState =
  | "dispatched"
  | "dispatching"
  | "succeeded"
  | "failed"
  | "unknown";

export const LEDGER_RECONCILE_UNSUPPORTED_REASONS = [
  "no_unified_reconcile",
  "social_reconciler_unavailable",
  "message_reconciler_unavailable",
  "course_submission_receipt_unconfirmed",
] as const;
export type LedgerReconcileUnsupportedReason =
  (typeof LEDGER_RECONCILE_UNSUPPORTED_REASONS)[number];

export interface LedgerReconciledResult {
  readonly outcome: "reconciled";
  readonly ledger: "email_action" | "social_react" | "message_send" | "course_submission";
  readonly record_id: string;
  readonly state: LedgerReconcileState;
  readonly verification: ActionVerificationState;
  readonly execution_code: string;
  readonly notification: ActionNotificationState | "not_applicable";
  readonly updated_at: string;
}

export interface LedgerUnsupportedResult {
  readonly outcome: "unsupported";
  readonly ledger: ActionLedgerKind;
  readonly record_id: string;
  readonly reason: LedgerReconcileUnsupportedReason;
}

/**
 * 统一核对只做查询与结果记录，不重发、不重新派发。
 * 缺少连接器或可绑定的回执时返回 unsupported。
 */
export type LedgerReconcileResult =
  | LedgerReconciledResult
  | LedgerUnsupportedResult;

/**
 * 台账深链输入：台账类型 + 不透明安全引用。
 *
 * 链接本身不携带内部主键、正文、目标对象或批准材料；只有工作台解锁后，
 * 服务才按台账把安全引用映射到真实记录。
 */
export interface LedgerLinkInput {
  readonly ledger: ActionLedgerKind;
  readonly link_ref: string;
}

/**
 * 深链详情：只含安全状态，不复制邮件正文、social 目标或课程文件。
 *
 * E1-d-33：四类台账都可解析。旧课程行缺少 `safe_ref` 时按“目标不存在”
 * 失败关闭，而不是返回一个可被误用的 unsupported 分支。
 */
export interface LedgerLinkSummary {
  readonly ledger: ActionLedgerKind;
  readonly link_ref: string;
  /** 解锁后映射出的真实台账主键；不进入链接本身。 */
  readonly record_id: string;
  readonly action_type: string;
  readonly plan_state: LedgerPlanState;
  readonly dispatch_state?: LedgerDispatchState | undefined;
  readonly verification: ActionVerificationState;
  /** 课程台账不产生 Delivery，因此为 `not_applicable`。 */
  readonly notification: ActionNotificationState | "not_applicable";
  readonly needs_attention: boolean;
  readonly updated_at: string;
}

export interface LedgerLinkResolvedResult {
  readonly outcome: "resolved";
  readonly detail: LedgerLinkSummary;
}

/** 深链只读解析结果；不授予核对、批准或重发权限。 */
export type LedgerLinkResult = LedgerLinkResolvedResult;

/**
 * NEXT-01：手机台账通知重试结果。
 *
 * 只重送同一权威 Delivery（低敏模板），不重新执行原业务动作。结果不含
 * Delivery/来源/模板标识、收件人、正文或远端对象，只保留台账、计划主键
 * 与安全状态；`reexecuted` 固定为 false 以显式区分“重送通知”与“重做动作”。
 */
export interface LedgerNotificationRetriedResult {
  readonly outcome: "retried";
  /** 邮件、social 与消息产生 Delivery；课程台账不会进入该分支。 */
  readonly ledger: "email_action" | "social_react" | "message_send";
  readonly record_id: string;
  readonly notification: ActionNotificationState;
  readonly delivery_state: DeliveryState;
  readonly attempts: number;
  readonly next_retry_at?: string | undefined;
  readonly updated_at: string;
  readonly reexecuted: false;
}

export const LEDGER_NOTIFICATION_RETRY_UNSUPPORTED_REASONS = [
  "no_notification_retry",
  "no_delivery",
] as const;
export type LedgerNotificationRetryUnsupportedReason =
  (typeof LEDGER_NOTIFICATION_RETRY_UNSUPPORTED_REASONS)[number];

/** 课程台账与缺投递记录明确返回 unsupported，不猜 delivery_id。 */
export interface LedgerNotificationRetryUnsupportedResult {
  readonly outcome: "unsupported";
  readonly ledger: ActionLedgerKind;
  readonly record_id: string;
  readonly reason: LedgerNotificationRetryUnsupportedReason;
}

export type LedgerNotificationRetryResult =
  | LedgerNotificationRetriedResult
  | LedgerNotificationRetryUnsupportedResult;
