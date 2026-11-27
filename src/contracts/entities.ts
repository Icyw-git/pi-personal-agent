/**
 * R1 私有领域实体。
 *
 * 这些形状是持久化与用例层的共同契约；它们只存在于 private lane。
 * revision 表示普通修改代次，generation 表示需要永久阻止旧写者复活的生命周期代次。
 */

import type {
  AutomationId,
  AutomationOccurrenceId,
  CommitmentId,
  DeviceId,
  EventId,
  FactId,
  InboxItemId,
  ObjectId,
  SuggestionId,
  TombstoneId,
} from "./ids.js";
import type { LocalReviewPolicyConfig } from "./review.js";
import type {
  CommitmentKind,
  CommitmentState,
  DueConfirmation,
  FactKind,
  FactState,
  InboxState,
  ObjectKind,
  ObjectRef,
  Purpose,
  Scope,
  Sensitivity,
  SourceRef,
  SourceTrust,
  TombstoneMode,
  TombstoneTargetKind,
} from "./common.js";
import type { ErrorCode } from "./errors.js";

export type FieldName =
  | "title"
  | "kind"
  | "due"
  | "next_action"
  | "waiting_for"
  | "project";

export type FieldOriginMap = Readonly<Partial<Record<FieldName, SourceTrust>>>;

export type CompletionEvidence =
  | {
      readonly kind: "user_explicit";
      readonly confirmed_at: string;
      readonly source_ref: SourceRef;
    }
  | {
      readonly kind: "verified_receipt";
      readonly receipt_id: string;
      readonly verified_at: string;
      readonly source_ref: SourceRef;
    };

export interface InboxItem {
  readonly inbox_item_id: InboxItemId;
  readonly revision: number;
  readonly generation: number;
  readonly account_id?: string | undefined;
  readonly source: SourceRef;
  readonly content_ref: ObjectRef;
  readonly content_revision: number;
  readonly sensitivity: "private" | "public" | "derived-restricted";
  readonly source_trust: SourceTrust;
  readonly purposes: readonly Purpose[];
  readonly state: InboxState;
  readonly linked_commitment_ids: readonly CommitmentId[];
  readonly parse_error_code?: ErrorCode | undefined;
  readonly received_at: string;
  readonly updated_at: string;
}

export interface Commitment {
  readonly commitment_id: CommitmentId;
  readonly revision: number;
  readonly generation: number;
  readonly title_ref: ObjectRef;
  readonly kind: CommitmentKind;
  readonly state: CommitmentState;
  readonly account_ids: readonly string[];
  readonly source_refs: readonly SourceRef[];
  readonly project_or_course_ref?: ObjectRef | undefined;
  readonly due_at?: string | undefined;
  readonly due_timezone?: string | undefined;
  readonly due_confirmation: DueConfirmation;
  readonly next_action_ref?: ObjectRef | undefined;
  readonly waiting_for_ref?: ObjectRef | undefined;
  readonly follow_up_at?: string | undefined;
  readonly completion_evidence?: CompletionEvidence | undefined;
  readonly linked_inbox_item_ids: readonly InboxItemId[];
  readonly field_origins: FieldOriginMap;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface PersonalFact {
  readonly fact_id: FactId;
  readonly revision: number;
  readonly generation: number;
  readonly kind: FactKind;
  readonly value_ref: ObjectRef;
  readonly explicitness: "explicit" | "inferred";
  readonly state: FactState;
  readonly sensitivity: "private" | "public" | "derived-restricted";
  readonly source_trust: SourceTrust;
  readonly account_id?: string | undefined;
  readonly scope: Scope;
  readonly allowed_purposes: readonly Purpose[];
  readonly source_refs: readonly SourceRef[];
  readonly observed_at: string;
  readonly confirmed_at?: string | undefined;
  readonly expires_at?: string | undefined;
}

export interface SuppressionTombstone {
  readonly tombstone_id: TombstoneId;
  readonly target_kind: TombstoneTargetKind;
  readonly target_id: string;
  readonly target_generation: number;
  readonly minimum_source_revision: number;
  readonly consent_version: number;
  readonly mode: TombstoneMode;
  readonly created_at: string;
}

export const DEVICE_STATES = ["pairing", "active", "frozen", "revoked"] as const;
export type DeviceState = (typeof DEVICE_STATES)[number];

/**
 * 合成设备。
 *
 * R4-a 只支持本机登记与飞书降权；R4-b 配对成功后写入 node_id 与合成凭据引用。
 * credential_ref 指向 credential 敏感度的验证器材料，不保存私钥。
 */
export interface DeviceRegistration {
  readonly device_id: DeviceId;
  readonly revision: number;
  readonly state: DeviceState;
  readonly label: string;
  readonly credential_ref?: ObjectRef | undefined;
  readonly node_id?: string | undefined;
  readonly paired_by: "local_workbench";
  readonly paired_at: string;
  readonly last_verified_at?: string | undefined;
  readonly frozen_at?: string | undefined;
  readonly revoked_at?: string | undefined;
  readonly created_at: string;
  readonly updated_at: string;
}

export const AUTOMATION_STATES = ["enabled", "paused", "disabled"] as const;
export type AutomationState = (typeof AUTOMATION_STATES)[number];

/**
 * R4-a 只实现自动化策略的合成登记与暂停降权，不包含调度器或任何自动写。
 */
/** 策略级调度配置；缺省时回退到宿主为该模板注入的 profile。 */
/** 通知模式：立即逐条提醒、按 UTC 日摘要、只留工作台不提醒。 */
export const AUTOMATION_NOTIFICATION_MODES = [
  "immediate",
  "digest",
  "off",
] as const;
export type AutomationNotificationMode =
  (typeof AUTOMATION_NOTIFICATION_MODES)[number];

export interface AutomationNotificationSetting {
  readonly mode: AutomationNotificationMode;
  /** 摘要的“自然日”时区；缺省 UTC。必须是 IANA 名称。 */
  readonly time_zone?: string | undefined;
}

export interface AutomationSchedule {
  readonly cadence_ms: number;
  readonly lookahead_ms: number;
  readonly waiting_follow_up_ms: number;
  readonly misfire_grace_ms: number;
  readonly daily_suggestion_budget: number;
  readonly quiet_hours?: QuietHoursSpec | undefined;
  readonly notification?: AutomationNotificationSetting | undefined;
  /** NEXT-06 切片 2：仅 `local_review` 模板使用的显式回顾选择。 */
  readonly local_review?: LocalReviewPolicyConfig | undefined;
}

export interface QuietHoursSpec {
  readonly start_minute: number;
  readonly end_minute: number;
  readonly time_zone: string;
}

export interface AutomationPolicy {
  readonly policy_id: AutomationId;
  readonly revision: number;
  readonly template_id: string;
  readonly state: AutomationState;
  readonly account_ids: readonly string[];
  readonly schedule?: AutomationSchedule | undefined;
  readonly paused_at?: string | undefined;
  readonly created_at: string;
  readonly updated_at: string;
}

/** R10 首切片：只读观察产生的建议类型，不包含任何自动外部写。 */
export const SUGGESTION_KINDS = [
  "deadline_due",
  "waiting_followup",
  "action_attention",
  "inbox_review",
  "account_health",
  "calendar_upcoming",
  "improvement_health",
] as const;
export type SuggestionKind = (typeof SUGGESTION_KINDS)[number];

export const SUGGESTION_TIME_BUCKETS = ["today", "next_3_days", "attention", "later"] as const;
export type SuggestionTimeBucket = (typeof SUGGESTION_TIME_BUCKETS)[number];

export const SUGGESTION_SUBJECT_KINDS = [
  "commitment",
  "inbox_item",
  "action_plan",
  "account",
  "calendar_event",
  "health_signal",
] as const;
export type SuggestionSubjectKind =
  (typeof SUGGESTION_SUBJECT_KINDS)[number];

/** 首切片只支持提出、稍后与忽略；接受并转入受理留待下一切片。 */
export const SUGGESTION_STATUSES = [
  "proposed",
  "snoozed",
  "dismissed",
  "accepted",
  "expired",
] as const;
export type SuggestionStatus = (typeof SUGGESTION_STATUSES)[number];

export interface Suggestion {
  readonly suggestion_id: SuggestionId;
  readonly revision: number;
  readonly policy_id: AutomationId;
  readonly kind: SuggestionKind;
  readonly subject_kind: SuggestionSubjectKind;
  /** 关联对象 id；不是访问许可，读取仍需经过用例与 actor 校验。 */
  readonly subject_id: string;
  readonly subject_revision: number;
  /** 建议去重键：kind + subject + subject_revision，不含任何正文或标题。 */
  readonly dedupe_key: string;
  readonly status: SuggestionStatus;
  readonly snooze_until?: string | undefined;
  readonly proposed_at: string;
  readonly updated_at: string;
}

/**
 * 一次具体事项调研保存到手机的可批准提案。
 *
 * 每个来源建议版本只保留一条当前提案。概览、已核实事实和行动步骤由宿主校验后
 * 分开保存；批准只会让 Pi 继续调查和准备，不直接产生外部效果。
 */
export const PROPOSAL_STEP_STATES = ["pending", "running", "completed", "blocked"] as const;
export type ProposalStepState = (typeof PROPOSAL_STEP_STATES)[number];

export interface SuggestionPrompt {
  readonly prompt_id: string;
  readonly suggestion_id: SuggestionId;
  readonly suggestion_revision: number;
  readonly kind: SuggestionKind;
  readonly time_bucket: SuggestionTimeBucket;
  readonly ordinal: number;
  /** 具体事项名称。 */
  readonly title: string;
  /** 一句话说明当前为什么值得处理。 */
  readonly overview: string;
  /** Pi 根据只读调查整理的 1–3 条事实陈述。 */
  readonly facts: readonly string[];
  /** 批准后按顺序准备的动作；外部写仍须在最终预览中确认。 */
  readonly action_steps: readonly string[];
  readonly preparation_step_states?: readonly ProposalStepState[] | undefined;
  /** 批准后交给 private Pi 的完整请求。 */
  readonly prompt: string;
  readonly revision_feedback?: readonly string[] | undefined;
  /** 同一提案重复批准时复用该请求，避免启动第二次运行。 */
  readonly request_id: string;
  readonly status: "proposed" | "approved";
  readonly created_at: string;
  readonly approved_at?: string | undefined;
  readonly snoozed_until?: string | undefined;
  readonly dismissed_at?: string | undefined;
}

export interface SuggestionPromptDetail extends SuggestionPrompt {
  readonly disposition?: "snoozed" | "dismissed";
  /** Current triggering occurrence read by the host, not supplied by the model. */
  readonly calendar_event?: {
    readonly title: string;
    readonly start: string;
    readonly end: string;
    readonly all_day: boolean;
  };
}

/** 每个建议 revision 只做一次私密调研，失败也不在后续 tick 自动重试。 */
export interface SuggestionPromptRun {
  readonly suggestion_id: SuggestionId;
  readonly suggestion_revision: number;
  readonly status: "completed" | "failed";
  readonly prompt_count: number;
  readonly created_at: string;
}

/** 调度 occurrence 的结果；只记录计数与安全状态，不含建议内容。 */
export const AUTOMATION_OCCURRENCE_STATUSES = [
  "produced",
  "quiet",
  "budget",
  "misfire",
  "capacity",
] as const;
export type AutomationOccurrenceStatus =
  (typeof AUTOMATION_OCCURRENCE_STATUSES)[number];

export interface AutomationOccurrence {
  readonly occurrence_id: AutomationOccurrenceId;
  readonly policy_id: AutomationId;
  /** 计划内的 occurrence 起点（UTC ISO）；与 policy_id 组成唯一键，保证重启后不重复。 */
  readonly occurrence_start: string;
  readonly status: AutomationOccurrenceStatus;
  readonly suggestion_count: number;
  readonly created_at: string;
}

export interface CaptureRequestRecord {
  readonly request_id: string;
  readonly input_digest: string;
  readonly inbox_item_id: InboxItemId;
  readonly created_at: string;
}

export interface StoredObject {
  readonly ref: ObjectRef;
  readonly content: string;
  readonly content_bytes: number;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface NewObject {
  readonly object_id: ObjectId;
  readonly object_kind: ObjectKind;
  readonly sensitivity: Sensitivity;
  readonly generation: number;
  readonly content: string;
}

export const ACTIVITY_EVENT_CODES = [
  "inbox.received",
  "inbox.updated",
  "inbox.triaged",
  "inbox.failed",
  "inbox.accepted",
  "inbox.converted",
  "inbox.dismissed",
  "inbox.deferred",
  "inbox.resumed",
  "inbox.archived",
  "inbox.forgotten",
  "commitment.candidate",
  "commitment.updated",
  "commitment.confirmed",
  "commitment.started",
  "commitment.waiting",
  "commitment.resumed",
  "commitment.completed",
  "commitment.cancelled",
  "commitment.dismissed",
  "commitment.forgotten",
  "fact.candidate",
  "fact.confirmed",
  "fact.rejected",
  "fact.corrected",
  "fact.forgotten",
  "search.rebuilt",
  "account.connected",
  "account.paused",
  "account.resumed",
  "account.expired",
  "account.revoked",
  "credential.added",
  "credential.rotated",
  "credential.removed",
  "draft.prepared",
  "draft.revised",
  "draft.commitment_bound",
  "draft.bindings_invalidated",
  "draft.discarded",
  "action.prepared",
  "action.approved",
  "action.cancelled",
  "action.expired",
  "action.dispatch_intent",
  "action.dispatched",
  "action.succeeded",
  "action.failed",
  "action.unknown",
  "action.verified",
  "action.unverified",
  "action.mismatch",
  "action.reconciled",
  "action.recovery_unknown",
  "delivery.queued",
  "delivery.delivered",
  "delivery.retry_wait",
  "delivery.failed",
  "delivery.abandoned",
  "delivery.acked",
  "device.registered",
  "device.pairing_started",
  "device.paired",
  "device.pairing_rejected",
  "device.challenge_issued",
  "device.challenge_invalidated",
  "device.approved",
  "device.returned_for_revision",
  "device.webauthn_registration_started",
  "device.webauthn_registered",
  "device.webauthn_approved",
  "device.webauthn_login_started",
  "device.webauthn_logged_in",
  "device.attachment_exported",
  "device.frozen",
  "device.revoked",
  "automation.registered",
  "automation.paused",
  "automation.tick",
  "suggestion.proposed",
  "suggestion.snoozed",
  "suggestion.dismissed",
  "suggestion.accepted",
  "suggestion.expired",
  "feishu.command_applied",
  "feishu.command_rejected",
  "feishu.safe_notice",
] as const;

export type ActivityEventCode = (typeof ACTIVITY_EVENT_CODES)[number];

export type ActivityTargetKind =
  | "inbox_item"
  | "commitment"
  | "fact"
  | "tombstone"
  | "search"
  | "account"
  | "credential"
  | "email_draft"
  | "action_plan"
  | "action_receipt"
  | "delivery"
  | "device"
  | "approval_challenge"
  | "automation"
  | "suggestion"
  | "feishu_message"
  | "feishu_event";

export interface ActivityRecord {
  readonly event_id: EventId;
  readonly occurred_at: string;
  readonly event_code: ActivityEventCode;
  readonly target_kind: ActivityTargetKind;
  readonly target_id: string;
  readonly revision: number;
  readonly generation: number;
}

export type SearchEntityKind = "inbox_item" | "commitment" | "fact";

export interface SearchDoc {
  readonly entity_kind: SearchEntityKind;
  readonly entity_id: string;
  readonly revision: number;
  readonly generation: number;
  readonly text: string;
}
