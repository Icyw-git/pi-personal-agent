/**
 * NEXT-06 本机每日/每周回顾契约。
 *
 * 回顾是确定性投影：显式选择来源、用途与时间窗，只读取本地权威对象，
 * 不调用模型、连接器或网络，也不产生任何外部效果。
 *
 * 私密字段（标题、收集项预览）只允许已解锁的本机工作台读取；回顾结果
 * 不进入普通事件、日志、通知或投影。
 */

import type {
  AccountHealthState,
  AccountState,
  ActionExecutionState,
  ActionVerificationState,
  DeliveryState,
} from "./action.js";
import type {
  CommitmentState,
  FactKind,
  FactState,
  InboxState,
  SourceKind,
  SourceTrust,
} from "./common.js";
import type {
  AutomationNotificationMode,
  AutomationState,
  QuietHoursSpec,
} from "./entities.js";
import type {
  CommitmentId,
  FactId,
  InboxItemId,
} from "./ids.js";

/** 回顾周期只影响窗口长度上限与展示标签，不改变过滤语义。 */
export const LOCAL_REVIEW_PERIODS = ["daily", "weekly"] as const;
export type LocalReviewPeriod = (typeof LOCAL_REVIEW_PERIODS)[number];

/** 来源由调用方显式选择；未选择的来源完全不读取。 */
export const LOCAL_REVIEW_SOURCES = [
  "commitments",
  "inbox",
  "actions",
  "accounts",
  "facts",
] as const;
export type LocalReviewSource = (typeof LOCAL_REVIEW_SOURCES)[number];

/**
 * 回顾用途白名单。
 *
 * 只接受“本地整理/回看”语义的用途；认证、外部写、业务披露等用途不会
 * 通过回顾获得额外数据。事实仍要自身 allowed_purposes 包含该用途。
 */
export const LOCAL_REVIEW_PURPOSES = [
  "triage",
  "semantic_summary",
  "commitment_tracking",
  "context_use",
  "context_retain",
  "reconcile",
  "notification",
  "diagnostics",
] as const;
export type LocalReviewPurpose = (typeof LOCAL_REVIEW_PURPOSES)[number];

/** 每日窗口最多 48 小时，每周最多 8 天，给时区/夏令时留出余量。 */
export const MAX_LOCAL_REVIEW_SPAN_MS: Readonly<
  Record<LocalReviewPeriod, number>
> = Object.freeze({
  daily: 48 * 60 * 60 * 1000,
  weekly: 8 * 24 * 60 * 60 * 1000,
});

export const LOCAL_REVIEW_DEFAULT_LIMIT = 20;
export const LOCAL_REVIEW_MAX_LIMIT = 50;

/** 已校验的回顾请求；时间窗为半开区间 [start_at, end_at)。 */
export interface LocalReviewWindow {
  readonly start_at: string;
  readonly end_at: string;
}

export interface LocalReviewRequest {
  readonly period: LocalReviewPeriod;
  readonly window: LocalReviewWindow;
  readonly sources: readonly LocalReviewSource[];
  readonly action_types?: readonly LocalReviewActionType[] | undefined;
  readonly purpose: LocalReviewPurpose;
  readonly limit_per_source: number;
}

/**
 * 策略级回顾选择（NEXT-06 切片 2）。
 *
 * 与手动请求同源：显式周期、来源子集、用途与每来源上限。注册时冻结到
 * `AutomationSchedule.local_review`，调度运行只读取这份配置，不接受客户端
 * 在运行期临时指定来源或扩大用途。
 */
export interface LocalReviewPolicyConfig {
  readonly period: LocalReviewPeriod;
  readonly sources: readonly LocalReviewSource[];
  readonly purpose: LocalReviewPurpose;
  readonly limit_per_source: number;
}

/** 低敏回顾摘要模板：只含周期与各来源计数，不含标题/预览/事实值。 */
export const LOCAL_REVIEW_DIGEST_TEMPLATE_ID = "local_review_digest";
export const LOCAL_REVIEW_DEEP_LINK = "pi-workbench://review";

/**
 * 通知已有固定 HTTPS 工作台 origin 时，使用可直接打开的回顾页路径。
 *
 * 路径只含固定周期、来源与用途，不携带事务、回执、标题或任何内容标识。
 * 浏览器随后仍要求已配对设备会话，并重新执行服务端来源与用途校验。
 */
export function localReviewWebPath(period: LocalReviewPeriod): string {
  return [
    `/mobile/review/page?period=${encodeURIComponent(period)}`,
    "sources=commitments",
    "sources=inbox",
    "sources=actions",
    "purpose=triage",
  ].join("&");
}

export interface LocalReviewDigestArgs {
  readonly review_ref: string;
  readonly period: LocalReviewPeriod;
  readonly commitment_count: number;
  readonly inbox_count: number;
  readonly action_count: number;
  readonly account_count: number;
  readonly fact_count: number;
}

export const LOCAL_REVIEW_RUN_OUTCOMES = [
  "queued",
  "deferred",
  "skipped",
] as const;
export type LocalReviewRunOutcome = (typeof LOCAL_REVIEW_RUN_OUTCOMES)[number];

export const LOCAL_REVIEW_SKIP_REASONS = [
  "unregistered",
  "paused",
  "notification_off",
  "already_queued",
  "invalid_policy",
] as const;
export type LocalReviewSkipReason = (typeof LOCAL_REVIEW_SKIP_REASONS)[number];

export interface LocalReviewSourceTotals {
  readonly commitments: number;
  readonly inbox: number;
  readonly actions: number;
  readonly accounts: number;
  readonly facts: number;
}

/** 调度运行结果：只报告结果、原因、窗口与计数，不含任何回顾正文。 */
export interface LocalReviewRunResult {
  readonly outcome: LocalReviewRunOutcome;
  readonly reason?: LocalReviewSkipReason | undefined;
  readonly policy_id?: string | undefined;
  readonly period?: LocalReviewPeriod | undefined;
  readonly review_ref?: string | undefined;
  readonly window?: LocalReviewWindow | undefined;
  readonly delivery_id?: string | undefined;
  readonly delivery_state?: DeliveryState | undefined;
  readonly next_retry_at?: string | undefined;
  readonly counts: LocalReviewSourceTotals;
  readonly model: "none";
  readonly external_effects: "none";
  readonly model_calls: 0;
  readonly connector_calls: 0;
}

/**
 * NEXT-06 切片 4：单次宿主调度最多处理的回顾策略数。
 *
 * 宿主只需按自己的节拍反复调用 tick；周期去重仍由持久来源键保证。
 * 超过上限的策略留到下一次 tick，不丢弃。
 */
export const LOCAL_REVIEW_MAX_POLICIES_PER_TICK = 8;

/** 单个策略的 tick 结果；`next_due_at` 为下一自然周期起点（UTC）。 */
export interface LocalReviewTickEntry {
  readonly policy_id: string;
  readonly result: LocalReviewRunResult;
  readonly next_due_at?: string | undefined;
}

/**
 * 宿主触发的回顾调度循环摘要。
 *
 * 一个 tick 只处理有界数量的 `local_review` 策略，逐个保持原有门顺序与
 * 持久去重；摘要只含结果、计数与时间，不含回顾正文或策略配置。
 */
export interface LocalReviewTickSummary {
  /** 当前登记的回顾策略总数。 */
  readonly policies: number;
  /** 本次实际处理的策略数。 */
  readonly processed: number;
  readonly truncated: boolean;
  readonly queued: number;
  readonly deferred: number;
  readonly skipped: number;
  readonly entries: readonly LocalReviewTickEntry[];
  readonly model: "none";
  readonly external_effects: "none";
  readonly model_calls: 0;
  readonly connector_calls: 0;
}

/** 状态计数按固定枚举顺序给出，零值也保留，便于稳定展示与比较。 */
export interface LocalReviewCount {
  readonly key: string;
  readonly count: number;
}

export interface LocalReviewCommitmentEntry {
  readonly kind: "commitments";
  readonly commitment_id: CommitmentId;
  /** 来源 Inbox 项可用于回到原事务；没有关联来源时只显示摘要。 */
  readonly inbox_item_id?: InboxItemId | undefined;
  readonly revision: number;
  readonly state: CommitmentState;
  readonly label: string;
  readonly due_at?: string | undefined;
  readonly due_timezone?: string | undefined;
  readonly overdue: boolean;
  /** 进入本次回顾的原因：窗口内更新、窗口内到期，或两者都有。 */
  readonly reason: "updated" | "due" | "updated_and_due";
  readonly updated_at: string;
}

export interface LocalReviewInboxEntry {
  readonly kind: "inbox";
  readonly inbox_item_id: InboxItemId;
  readonly revision: number;
  readonly state: InboxState;
  readonly source_kind: SourceKind;
  readonly source_trust: SourceTrust;
  readonly preview: string;
  readonly received_at: string;
  readonly updated_at: string;
}

export const LOCAL_REVIEW_ACTION_TYPES = [
  "email.send",
  "social.react",
  "course.upload",
  "course.submit",
  "course.resubmit",
  "message.send",
  "message.reply",
] as const;
export type LocalReviewActionType =
  (typeof LOCAL_REVIEW_ACTION_TYPES)[number];

export interface LocalReviewActionEntry {
  readonly kind: "actions";
  readonly plan_id: string;
  /** 旧课程计划可能没有安全引用；此时仍显示状态，但不提供深链。 */
  readonly safe_ref?: string | undefined;
  readonly revision: number;
  readonly action_type: LocalReviewActionType;
  readonly execution_state: ActionExecutionState;
  readonly verification: ActionVerificationState;
  readonly needs_attention: boolean;
  readonly updated_at: string;
}

export interface LocalReviewAccountEntry {
  readonly kind: "accounts";
  readonly account_id: string;
  readonly revision: number;
  readonly state: AccountState;
  readonly health: AccountHealthState;
  readonly updated_at: string;
}

export interface LocalReviewFactEntry {
  readonly kind: "facts";
  readonly fact_id: FactId;
  readonly revision: number;
  readonly generation: number;
  readonly fact_kind: FactKind;
  readonly state: FactState;
  readonly observed_at: string;
  readonly confirmed_at?: string | undefined;
}

export type LocalReviewEntry =
  | LocalReviewCommitmentEntry
  | LocalReviewInboxEntry
  | LocalReviewActionEntry
  | LocalReviewAccountEntry
  | LocalReviewFactEntry;

export interface LocalReviewSourceSummary {
  readonly source: LocalReviewSource;
  /** 通过时间窗与用途门的对象总数；不受 limit 截断影响。 */
  readonly total: number;
  readonly entries: readonly LocalReviewEntry[];
  readonly truncated: boolean;
  readonly counts: readonly LocalReviewCount[];
  /** 只用于 facts：因用途不允许或已停止使用而被排除的数量。 */
  readonly excluded_by_purpose: number;
}

/**
 * 自动化策略投影：只读报告暂停/静默/预算与最近一次调度投递。
 *
 * `state === "unregistered"` 表示尚未登记 `local_review` 策略；
 * `schedule` 为 null 时没有可展示的调度配置。
 */
export interface LocalReviewDeliverySummary {
  readonly state: DeliveryState;
  readonly attempts: number;
  readonly updated_at: string;
  readonly next_retry_at?: string | undefined;
}

export interface LocalReviewScheduleSummary {
  readonly cadence_ms: number;
  readonly daily_suggestion_budget: number;
  readonly quiet_hours: QuietHoursSpec | null;
  readonly quiet_now: boolean;
  readonly notification_mode: AutomationNotificationMode;
  /** 策略登记的回顾选择；旧策略或非法配置为 null（不会被执行）。 */
  readonly review: LocalReviewPolicyConfig | null;
  /** 最近一次 `local_review_digest` 投递状态；从未排队为 null。 */
  readonly last_delivery: LocalReviewDeliverySummary | null;
}

export interface LocalReviewAutomation {
  readonly configured: boolean;
  readonly state: AutomationState | "unregistered";
  readonly schedule: LocalReviewScheduleSummary | null;
}

export interface LocalReviewView {
  readonly generated_at: string;
  readonly period: LocalReviewPeriod;
  readonly window: LocalReviewWindow;
  readonly purpose: LocalReviewPurpose;
  readonly action_types?: readonly LocalReviewActionType[] | undefined;
  /** 只包含请求中选择的来源，顺序与请求一致。 */
  readonly sources: readonly LocalReviewSourceSummary[];
  readonly automation: LocalReviewAutomation;
  /** 本切片固定为确定性展示；接入本地模型需要单独授权。 */
  readonly model: "none";
  readonly external_effects: "none";
  readonly model_calls: 0;
  readonly connector_calls: 0;
}
