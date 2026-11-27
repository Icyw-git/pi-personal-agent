/**
 * R4-a 本机私密工作台契约。
 *
 * 这些视图包含私密原文或可识别元数据，只允许已解锁的本机工作台读取。
 * 公共控制面只能看到安全计数、随机引用和投递状态，不能复用本文件的私密结构。
 */

import type {
  ActionExecutionState,
  ActionNotificationState,
  ActionType,
  ActionVerificationState,
  PrivateActionMaintenanceView,
  PrivateActionView,
} from "./action.js";
import type { CrossLedgerMaintenanceView } from "./maintenance.js";
import type {
  CommitmentKind,
  CommitmentState,
  DueConfirmation,
  FactKind,
  FactState,
  InboxState,
  Purpose,
  Sensitivity,
  SourceKind,
  SourceTrust,
} from "./common.js";
import type {
  ActivityEventCode,
  ActivityTargetKind,
  AutomationState,
  DeviceState,
  SuggestionKind,
  SuggestionStatus,
  SuggestionSubjectKind,
} from "./entities.js";
import type { ErrorCode } from "./errors.js";
import type {
  AutomationId,
  CommitmentId,
  DeviceId,
  FactId,
  InboxItemId,
  PlanId,
  SuggestionId,
} from "./ids.js";
import type { PrivateTodayView } from "./views.js";

export const WORKBENCH_SESSION_STATES = ["locked", "unlocked", "expired"] as const;
export type WorkbenchSessionState = (typeof WORKBENCH_SESSION_STATES)[number];

/** 解锁方式明确标记为合成实现，不能据此声称已有真实 passkey。 */
export const WORKBENCH_UNLOCK_METHODS = ["synthetic_local"] as const;
export type WorkbenchUnlockMethod = (typeof WORKBENCH_UNLOCK_METHODS)[number];

export interface WorkbenchSessionStatus {
  readonly state: WorkbenchSessionState;
  readonly unlock_method: WorkbenchUnlockMethod;
  readonly expires_at?: string | undefined;
}

export interface WorkbenchInboxSummary {
  readonly inbox_item_id: InboxItemId;
  readonly revision: number;
  readonly state: InboxState;
  readonly account_id?: string | undefined;
  readonly source_kind: SourceKind;
  readonly source_trust: SourceTrust;
  readonly sensitivity: Sensitivity;
  readonly received_at: string;
  readonly preview: string;
  readonly parse_error_code?: ErrorCode | undefined;
  readonly linked_commitment_ids: readonly CommitmentId[];
}

export interface WorkbenchInboxDetail {
  readonly item: WorkbenchInboxSummary;
  /** 私密原文；只在已解锁工作台返回。 */
  readonly content: string;
}

export interface WorkbenchCommitmentSummary {
  readonly commitment_id: CommitmentId;
  readonly revision: number;
  readonly title: string;
  readonly kind: CommitmentKind;
  readonly state: CommitmentState;
  readonly due_at?: string | undefined;
  readonly due_timezone?: string | undefined;
  readonly due_confirmation: DueConfirmation;
  readonly overdue: boolean;
  readonly project?: string | undefined;
  readonly next_action?: string | undefined;
  readonly waiting_for?: string | undefined;
  readonly updated_at: string;
}

/** 事实来源的安全摘要：只给已解锁工作台，不含账户主体或内容。 */
export interface WorkbenchFactSource {
  readonly source_id: string;
  readonly source_kind: SourceKind;
  readonly source_trust: SourceTrust;
  readonly observed_at: string;
  readonly object_revision?: number | undefined;
}

export interface WorkbenchContextSummary {
  readonly fact_id: FactId;
  readonly revision: number;
  readonly generation: number;
  readonly kind: FactKind;
  readonly state: FactState;
  readonly explicitness: "explicit" | "inferred";
  readonly sensitivity: Sensitivity;
  readonly source_trust: SourceTrust;
  readonly value: string;
  readonly scope_id: string;
  readonly allowed_purposes: readonly Purpose[];
  readonly sources: readonly WorkbenchFactSource[];
  readonly expires_at?: string | undefined;
}

/** 工作台事实动作：纠正、停止使用与本地遗忘是三种不同动作。 */
export const WORKBENCH_FACT_ACTIONS = ["correct", "stop_use", "forget"] as const;
export type WorkbenchFactAction = (typeof WORKBENCH_FACT_ACTIONS)[number];

export interface WorkbenchFactActionResult {
  readonly action: WorkbenchFactAction;
  readonly fact: WorkbenchContextSummary;
  /** `forget` 为 true；`stop_use` 只抑制与阻断旧候选，不删除值。 */
  readonly deleted_local: boolean;
  readonly residues: readonly string[];
}

/** 行动列表只带安全状态和私密账户归属；完整载荷由详情接口按需读取。 */
export interface WorkbenchActionSummary {
  readonly plan_id: PlanId;
  readonly safe_ref: string;
  readonly revision: number;
  readonly action_type: ActionType;
  readonly account_id: string;
  readonly execution_state: ActionExecutionState;
  readonly verification: ActionVerificationState;
  readonly notification: ActionNotificationState;
  readonly needs_attention: boolean;
  readonly expires_at: string;
  readonly updated_at: string;
}

export interface WorkbenchActivitySummary {
  readonly event_id: string;
  readonly occurred_at: string;
  readonly event_code: ActivityEventCode;
  readonly target_kind: ActivityTargetKind;
  readonly target_id: string;
  readonly revision: number;
  readonly generation: number;
}

export interface WorkbenchCounts {
  readonly inbox_items: number;
  readonly commitments: number;
  readonly facts: number;
  readonly action_plans: number;
  readonly actions_needing_attention: number;
  readonly unknown_actions: number;
  readonly suggestions_open: number;
  readonly activity_rows: number;
}

export const WORKBENCH_SUGGESTION_ACTIONS = [
  "accept",
  "snooze",
  "dismiss",
] as const;
export type WorkbenchSuggestionAction =
  (typeof WORKBENCH_SUGGESTION_ACTIONS)[number];

export interface WorkbenchSuggestionActionResult {
  readonly action: WorkbenchSuggestionAction;
  readonly suggestion: WorkbenchSuggestionSummary;
  readonly inbox_item_id?: InboxItemId | undefined;
}

/** 建议列表只含类型、对象引用与时间，不复制标题或正文。 */
export interface WorkbenchSuggestionSummary {
  readonly suggestion_id: SuggestionId;
  readonly revision: number;
  readonly kind: SuggestionKind;
  readonly status: SuggestionStatus;
  readonly subject_kind: SuggestionSubjectKind;
  readonly subject_id: string;
  readonly subject_revision: number;
  readonly snooze_until?: string | undefined;
  readonly proposed_at: string;
  readonly updated_at: string;
}

export interface PrivateWorkbenchSnapshot {
  readonly generated_at: string;
  readonly session_expires_at: string;
  readonly today: PrivateTodayView;
  readonly inbox: readonly WorkbenchInboxSummary[];
  readonly commitments: readonly WorkbenchCommitmentSummary[];
  readonly context: readonly WorkbenchContextSummary[];
  readonly actions: readonly WorkbenchActionSummary[];
  readonly maintenance: PrivateActionMaintenanceView;
  readonly ledger_maintenance: CrossLedgerMaintenanceView;
  readonly suggestions: readonly WorkbenchSuggestionSummary[];
  readonly activity: readonly WorkbenchActivitySummary[];
  readonly counts: WorkbenchCounts;
}

export interface WorkbenchDeviceSummary {
  readonly device_id: DeviceId;
  readonly revision: number;
  readonly state: DeviceState;
  readonly label: string;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface WorkbenchAutomationSummary {
  readonly policy_id: AutomationId;
  readonly revision: number;
  readonly template_id: string;
  readonly state: AutomationState;
  readonly account_ids: readonly string[];
  readonly updated_at: string;
}

/**
 * 工作台页面响应。
 *
 * 未解锁时返回 401 锁定页，正文只有锁定说明，不含私密字段。
 * 所有响应都声明 no-store，避免浏览器缓存私密视图。
 */
export interface WorkbenchPageResponse {
  readonly status: 200 | 401;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
}

/**
 * 行动详情。
 *
 * approval_nonce 只返回本机已解锁工作台，用于挑战绑定；它不是可转发的批准凭据，
 * 批准仍由 ActionService 在当前 revision、载荷摘要和账户主体上复查。
 */
export interface WorkbenchActionDetail {
  readonly view: PrivateActionView;
  readonly approval_nonce: string;
}
