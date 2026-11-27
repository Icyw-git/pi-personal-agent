/**
 * R3 外部写行动、账户与通知契约。
 *
 * ActionPlan 是私密台账中的计划；批准、派发意图和回执互相独立。
 * SafeActionStatus 只含状态与安全引用，不含账户、收件人、正文、附件名或摘要。
 */

import type { ObjectRef, Scope } from "./common.js";
import type { ConnectorService } from "./connector.js";
import type { ErrorCode } from "./errors.js";
import type { SuggestionKind } from "./entities.js";
import type { LocalReviewDigestArgs as LocalReviewDigestTemplateArgs } from "./review.js";
import type {
  ActionRefId,
  ApprovalId,
  AttachmentId,
  DeliveryId,
  DeviceId,
  DraftId,
  IntentId,
  OutboxId,
  PlanId,
  ReceiptId,
} from "./ids.js";

export const ACTION_TYPES = ["email.send"] as const;
export type ActionType = (typeof ACTION_TYPES)[number];

/** 规范化版本变化会使旧批准与旧摘要不再匹配。 */
export const ACTION_CANONICALIZATION_VERSION = "email.send.v1" as const;

/** R3 合成邮件目标没有真实远端对象，使用固定版本表示计划绑定的目标快照。 */
export const EMAIL_OBJECT_VERSION = "email.object.v1" as const;

/**
 * E1-d-29：社交与课程内嵌批准绑定的 host 外部写安全策略版本。
 *
 * 这不是 `AutomationPolicy.revision`（后者只负责只读观察与建议）。批准签发时
 * 记录当时的策略版本；策略升级后，旧批准在派发前失败关闭（`approval_invalidated`），
 * 需要用户重新批准。缺少该字段的旧批准按 `stale_approval` 拒绝派发。
 */
export const EMBEDDED_APPROVAL_POLICY_VERSION = 1 as const;

export const ACTION_EXECUTION_STATES = [
  "prepared",
  "awaiting_approval",
  "approved",
  "dispatch_intent",
  "dispatched",
  "succeeded",
  "failed",
  "unknown",
  "cancelled",
  "expired",
] as const;
export type ActionExecutionState = (typeof ACTION_EXECUTION_STATES)[number];

export const ACTION_VERIFICATION_STATES = [
  "pending",
  "verified",
  "unverified",
  "inconclusive",
  "mismatch",
] as const;
export type ActionVerificationState = (typeof ACTION_VERIFICATION_STATES)[number];

export const ACTION_NOTIFICATION_STATES = [
  "pending",
  "delivered",
  "failed",
  "abandoned",
] as const;
export type ActionNotificationState = (typeof ACTION_NOTIFICATION_STATES)[number];

export const APPROVAL_STATES = ["issued", "consumed", "invalidated", "expired"] as const;
export type ApprovalState = (typeof APPROVAL_STATES)[number];

export const ACCOUNT_STATES = [
  "unconnected",
  "authenticating",
  "verified",
  "active",
  "paused",
  "expired",
  "revoked",
] as const;
export type AccountState = (typeof ACCOUNT_STATES)[number];

export const ACCOUNT_HEALTH_STATES = [
  "healthy",
  "degraded",
  "needs_reauth",
  "unknown",
] as const;
export type AccountHealthState = (typeof ACCOUNT_HEALTH_STATES)[number];

export const EMAIL_VISIBILITIES = ["private", "restricted", "public"] as const;
export type EmailVisibility = (typeof EMAIL_VISIBILITIES)[number];

export const ACTION_PRECONDITION_KINDS = [
  "account_active",
  "subject_matches",
  "consent_version",
  "commitment_unchanged",
] as const;
export type ActionPreconditionKind = (typeof ACTION_PRECONDITION_KINDS)[number];

export const OUTBOX_STATES = ["pending", "relayed", "abandoned"] as const;
export type OutboxState = (typeof OUTBOX_STATES)[number];

export const DELIVERY_STATES = [
  "pending",
  "delivering",
  "retry_wait",
  "delivered",
  "failed",
  "abandoned",
] as const;
export type DeliveryState = (typeof DELIVERY_STATES)[number];

export const NOTIFICATION_SOURCE_KINDS = [
  "action",
  "suggestion",
  "account",
  "system",
  "run",
] as const;
export type NotificationSourceKind = (typeof NOTIFICATION_SOURCE_KINDS)[number];

export const VERIFICATION_METHODS = [
  "api_query",
  "object_version",
  "user_confirmed",
  "none",
] as const;
export type VerificationMethod = (typeof VERIFICATION_METHODS)[number];

export const MAX_EMAIL_RECIPIENTS = 50;
export const MAX_EMAIL_SUBJECT_CHARS = 998;
export const MAX_EMAIL_ATTACHMENTS = 10;
export const MAX_ATTACHMENT_FILE_NAME_CHARS = 255;
export const MAX_ATTACHMENT_CONTENT_TYPE_CHARS = 255;
export const MAX_EMAIL_ADDRESS_CHARS = 320;
export const MAX_THREAD_ID_CHARS = 998;
export const MAX_EMAIL_ATTACHMENT_BYTES = 8 * 1024 * 1024;
export const MAX_EMAIL_ATTACHMENT_TOTAL_BYTES = 16 * 1024 * 1024;
export const MAX_ATTACHMENT_CONTENT_CHARS =
  Math.ceil(MAX_EMAIL_ATTACHMENT_BYTES / 3) * 4;

export const ATTACHMENT_CONTENT_ENCODINGS = ["utf8", "base64"] as const;
export type AttachmentContentEncoding =
  (typeof ATTACHMENT_CONTENT_ENCODINGS)[number];

/** 合成账户 id 必须显式带前缀，避免把真实邮箱地址当作账户主键。 */
export const SYNTHETIC_ACCOUNT_PREFIX = "synthetic_";

export interface EmailTarget {
  readonly kind: "email";
  readonly thread_id?: string | undefined;
  readonly in_reply_to?: string | undefined;
}

export interface EmailSendPayload {
  readonly kind: "email.send";
  readonly to: readonly string[];
  readonly cc: readonly string[];
  readonly bcc: readonly string[];
  readonly subject: string;
  readonly body: string;
}

export interface ApprovedAttachment {
  readonly attachment_id: AttachmentId;
  readonly file_name: string;
  readonly content_type: string;
  readonly byte_length: number;
  readonly content_digest: string;
  /** 缺省按 `utf8` 读取，兼容旧记录。 */
  readonly content_encoding?: AttachmentContentEncoding | undefined;
  readonly content_ref: ObjectRef;
}

export interface ActionPrecondition {
  readonly kind: ActionPreconditionKind;
  readonly value: string;
}

/**
 * 由本地草稿生成计划时固定的来源绑定。
 *
 * 计划只在创建时复制草稿的规范化载荷与附件字节；绑定记录“批准的是哪一版草稿”。
 * 草稿被修订或丢弃后，旧计划不再可派发，必须重新生成最终预览。
 */
export interface ActionDraftBinding {
  readonly draft_id: DraftId;
  readonly draft_revision: number;
  /** 必须是该草稿修订的 `email.send.v1` 摘要，与计划载荷摘要相同。 */
  readonly draft_payload_digest: string;
}

export interface ActionPlan {
  readonly plan_id: PlanId;
  readonly revision: number;
  readonly operation_id: string;
  readonly safe_ref: ActionRefId;
  readonly action_type: ActionType;
  readonly account_id: string;
  readonly account_subject_ref: ObjectRef;
  readonly target: EmailTarget;
  readonly visibility: EmailVisibility;
  /** 规范化载荷正文对象；预览与派发都从这里读取，避免两份内容。 */
  readonly payload_ref: ObjectRef;
  readonly payload_digest_ref: ObjectRef;
  readonly canonicalization_version: typeof ACTION_CANONICALIZATION_VERSION;
  readonly attachments: readonly ApprovedAttachment[];
  readonly object_version: string;
  readonly preconditions: readonly ActionPrecondition[];
  readonly policy_version: number;
  readonly consent_version: number;
  readonly execution_state: ActionExecutionState;
  readonly not_before: string;
  readonly expires_at: string;
  readonly approval_nonce_ref: ObjectRef;
  readonly approval_id?: ApprovalId | undefined;
  /** 仅由本地草稿生成的计划存在；直接准备的计划没有来源绑定。 */
  readonly draft_binding?: ActionDraftBinding | undefined;
  readonly commitment_id?: string | undefined;
  readonly commitment_revision?: number | undefined;
  readonly created_at: string;
  readonly updated_at: string;
}

/**
 * 本地草稿的目标预检结果。
 *
 * 只记录本地可验证的事实：账户状态、健康、连接器与同意版本。
 * 不访问远端，因此不能证明收件人存在、远端草稿已保存或发件权限可用；
 * `remote_contacted: false` 是契约的一部分，而不是运行时建议。
 */
export interface EmailDraftPreflight {
  readonly checked_at: string;
  readonly checked_revision: number;
  readonly account_state: AccountState;
  readonly account_health: AccountHealthState;
  readonly connector_id: string;
  readonly remote_contacted: false;
}

export interface EmailDraftAttachment {
  readonly attachment_id: AttachmentId;
  readonly file_name: string;
  readonly content_type: string;
  readonly byte_length: number;
  readonly content_digest: string;
  /** 缺省按 `utf8` 读取，兼容旧记录。 */
  readonly content_encoding?: AttachmentContentEncoding | undefined;
  readonly content_ref: ObjectRef;
}

/**
 * 本地邮件草稿：只存在于私密台账，不是远端草稿。
 *
 * 每次修订沿用同一 draft_id，revision 递增并重新执行本地预检；
 * 丢弃草稿会删除载荷与附件对象，不会在远端产生任何变化。
 */
export interface EmailDraft {
  readonly draft_id: DraftId;
  readonly revision: number;
  readonly account_id: string;
  readonly account_subject_ref: ObjectRef;
  readonly target: EmailTarget;
  readonly visibility: EmailVisibility;
  readonly payload_ref: ObjectRef;
  readonly payload_digest: string;
  readonly canonicalization_version: typeof ACTION_CANONICALIZATION_VERSION;
  readonly attachments: readonly EmailDraftAttachment[];
  readonly object_version: string;
  readonly consent_version: number;
  readonly preflight: EmailDraftPreflight;
  /**
   * 可选的来源事务绑定（NEXT-04）。
   *
   * 只有显式创建时事务已确认（`confirmed`/`active`/`waiting`）才写入；
   * 记录创建当时的 revision，之后事务变化由计划生成与派发前提复核。
   * 绑定本身不授予批准或派发权限，外部文本也不能借此跳过确认。
   */
  readonly commitment_id?: string | undefined;
  readonly commitment_revision?: number | undefined;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface EmailDraftView {
  readonly draft: EmailDraft;
  readonly payload: EmailSendPayload;
}

/** 草稿列表只含计数与安全元数据，不返回正文、主题或收件人。 */
export interface EmailDraftSummary {
  readonly draft_id: DraftId;
  readonly revision: number;
  readonly account_id: string;
  readonly attachment_count: number;
  readonly preflight_checked_at: string;
  readonly updated_at: string;
}

export interface EmailDraftDiscardResult {
  readonly draft_id: DraftId;
  readonly discarded: true;
}

/**
 * 批准人只允许本机工作台或已配对设备。
 *
 * 手机批准会额外写入 device_id；派生字段不包含设备凭据、签名或会话令牌。
 */
export interface ApprovalApprover {
  readonly actor_id: string;
  readonly surface: "local_workbench" | "paired_device";
  readonly verified: true;
  readonly device_id?: DeviceId | undefined;
}

export interface ActionApproval {
  readonly approval_id: ApprovalId;
  readonly plan_id: PlanId;
  readonly plan_revision: number;
  readonly account_subject_ref: ObjectRef;
  readonly canonicalization_version: typeof ACTION_CANONICALIZATION_VERSION;
  readonly payload_digest_ref: ObjectRef;
  readonly policy_version: number;
  readonly consent_version: number;
  readonly approver: ApprovalApprover;
  readonly device_id?: DeviceId | undefined;
  readonly user_verification_ref: ObjectRef;
  readonly challenge_binding_ref: ObjectRef;
  readonly nonce_ref: ObjectRef;
  readonly state: ApprovalState;
  readonly issued_at: string;
  readonly expires_at: string;
  readonly consumed_at?: string | undefined;
}

export interface DispatchIntent {
  readonly intent_id: IntentId;
  readonly operation_id: string;
  readonly plan_id: PlanId;
  readonly plan_revision: number;
  readonly approval_id: ApprovalId;
  readonly payload_digest_ref: ObjectRef;
  readonly account_id: string;
  readonly object_version: string;
  readonly recorded_at: string;
}

export interface ActionReceipt {
  readonly receipt_id: ReceiptId;
  readonly plan_id: PlanId;
  readonly operation_id: string;
  readonly execution_state: "dispatched" | "succeeded" | "failed" | "unknown";
  readonly execution_code: string;
  readonly remote_receipt_ref?: ObjectRef | undefined;
  readonly executed_at?: string | undefined;
  readonly verification: ActionVerificationState;
  readonly verification_method?: VerificationMethod | undefined;
  readonly verified_object_version?: string | undefined;
  readonly last_observed_at?: string | undefined;
  readonly reconcile_attempts: number;
  readonly next_reconcile_at?: string | undefined;
  readonly revision: number;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface AccountConnection {
  readonly account_id: string;
  readonly revision: number;
  readonly generation: number;
  readonly service: ConnectorService;
  readonly connector_id: string;
  readonly subject_ref: ObjectRef;
  readonly subject_fingerprint_ref: ObjectRef;
  readonly state: AccountState;
  readonly scopes: readonly Scope[];
  readonly consent_version: number;
  readonly last_verified_at?: string | undefined;
  readonly health: AccountHealthState;
  readonly created_at: string;
  readonly updated_at: string;
}

/**
 * E1-d-7 / NEXT-11 切片 2：会进入安全通知的台账类型。
 *
 * 课程台账没有独立结果通知；邮件行动、social 互动与消息发送都只携带
 * 不透明安全引用。消息通知不包含正文或目标会话，深链解析仍由私密工作台
 * 按 `message_send` 台账完成。
 */
export const ACTION_NOTIFICATION_LEDGERS = [
  "email_action",
  "social_react",
  "message_send",
] as const;
export type ActionNotificationLedger =
  (typeof ACTION_NOTIFICATION_LEDGERS)[number];

/** 通知只携带安全类别、随机引用和必要状态。 */
export interface ActionResultTemplateArgs {
  /** 决定私密端按哪个台账解析 `action_ref`；不含真实主键。 */
  readonly ledger: ActionNotificationLedger;
  readonly action_ref: string;
  readonly execution_state: ActionExecutionState;
  readonly verification: ActionVerificationState;
  readonly needs_attention: boolean;
}

/**
 * E1-d-7 之前写入的 `action_result` 载荷。
 *
 * 没有台账字段，无法可靠判断邮件或 social；通道只为这些旧行保留原来的
 * 不透明动作链接，不猜测台账，也不静默改写成新链接。
 */
export interface LegacyActionResultTemplateArgs {
  readonly action_ref: string;
  readonly execution_state: ActionExecutionState;
  readonly verification: ActionVerificationState;
  readonly needs_attention: boolean;
}

/** R10：建议通知只含不透明引用、类型与待处理计数，不含标题/正文/账户。 */
export interface SuggestionReadyTemplateArgs {
  readonly suggestion_ref: string;
  readonly suggestion_kind: SuggestionKind;
  readonly open_count: number;
}

/** R10 摘要：只含按类计数，不含任何对象引用或正文。 */
export interface SuggestionDigestTemplateArgs {
  readonly digest_ref: string;
  readonly open_count: number;
  readonly deadline_count: number;
  readonly inbox_count: number;
  readonly action_count: number;
  readonly account_count: number;
}

/**
 * NEXT-07 切片 3：入站死信的安全提醒。
 *
 * 只说明“有事件进入死信、需要本机处理”与当前死信总数；不含事件身份、
 * 来源、对象 id、错误详情或正文。提醒与 `message.send` 无关，也不代表
 * 任何外部写权限。
 */
export interface InboundFailureTemplateArgs {
  readonly failure_state: "dead_letter";
  readonly dead_letter_count: number;
  readonly needs_attention: true;
}

export type SafeTemplateArgs =
  | ActionResultTemplateArgs
  | LegacyActionResultTemplateArgs
  | SuggestionReadyTemplateArgs
  | SuggestionDigestTemplateArgs
  | InboundFailureTemplateArgs
  | LocalReviewDigestTemplateArgs;

export interface NotificationOutboxEntry {
  readonly outbox_id: OutboxId;
  readonly delivery_id: DeliveryId;
  readonly source_kind: NotificationSourceKind;
  readonly source_id: string;
  readonly source_revision: number;
  readonly recipient: string;
  readonly template_id: string;
  readonly safe_args: SafeTemplateArgs;
  readonly state: OutboxState;
  readonly control_persisted_at?: string | undefined;
  readonly expires_at: string;
  readonly created_at: string;
}

export interface DeliveryRecord {
  readonly delivery_id: DeliveryId;
  readonly source_kind: NotificationSourceKind;
  readonly source_id: string;
  readonly source_revision: number;
  readonly recipient: string;
  readonly template_id: string;
  readonly safe_args: SafeTemplateArgs;
  readonly state: DeliveryState;
  readonly attempts: number;
  readonly next_retry_at?: string | undefined;
  readonly expires_at: string;
  readonly last_error_code?: ErrorCode | undefined;
  readonly supersedes_delivery_id?: DeliveryId | undefined;
  readonly created_at: string;
  readonly updated_at: string;
}

/** 公共安全视图：不含任何私密载荷或账户标识。 */
export interface SafeActionStatus {
  readonly action_ref: string;
  readonly execution_state: ActionExecutionState;
  readonly verification: ActionVerificationState;
  readonly notification: ActionNotificationState;
  /** 当前权威 Delivery 的不透明引用，用于只重试通知。 */
  readonly delivery_id?: string | undefined;
  readonly needs_attention: boolean;
  readonly safe_error_code?: ErrorCode | undefined;
  readonly updated_at: string;
}

/** 人工接管只允许只读核对与重试通知；不支持重发有副作用的动作。 */
export const ACTION_MAINTENANCE_ACTIONS = [
  "reconcile",
  "retry_notification",
] as const;
export type ActionMaintenanceAction =
  (typeof ACTION_MAINTENANCE_ACTIONS)[number];

export interface ActionMaintenanceEntry {
  readonly plan_id: PlanId;
  readonly safe_ref: string;
  readonly execution_state: ActionExecutionState;
  readonly verification: ActionVerificationState;
  readonly notification: ActionNotificationState;
  readonly allowed_actions: readonly ActionMaintenanceAction[];
  readonly updated_at: string;
}

export interface PrivateActionMaintenanceView {
  readonly generated_at: string;
  readonly entries: readonly ActionMaintenanceEntry[];
  /** 固定为 false：unknown/失败的计划没有一键重发入口。 */
  readonly resend_supported: false;
}

/** 私密工作台预览；只允许本机已解锁 actor 读取。 */
export interface PrivateActionView {
  readonly plan: ActionPlan;
  readonly payload: EmailSendPayload;
  readonly approval?: ActionApproval | undefined;
  readonly receipt?: ActionReceipt | undefined;
  readonly notification: ActionNotificationState;
}

export interface ActionDispatchOutcome {
  readonly plan: ActionPlan;
  readonly receipt: ActionReceipt;
  readonly connector_called: boolean;
}

/** 低敏投递状态：用于控制面展示重试与失败，不含任何载荷。 */
export interface SafeDeliveryStatus {
  readonly delivery_id: string;
  readonly source_kind: NotificationSourceKind;
  readonly source_id: string;
  readonly template_id: string;
  readonly state: DeliveryState;
  readonly attempts: number;
  readonly next_retry_at?: string | undefined;
  readonly acknowledged?: boolean | undefined;
  readonly acked_at?: string | undefined;
  readonly updated_at: string;
}

/**
 * 投递回执：同一 delivery 对同一接收人最多一条。
 * 首切片只允许 local_workbench；真实设备接收需要单独的传输与授权批次。
 */
export interface DeliveryAck {
  readonly delivery_id: DeliveryId;
  readonly recipient: string;
  readonly revision: number;
  readonly acked_at: string;
}
