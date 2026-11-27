/**
 * 手机私密工作台的待处理与审批效果契约。
 *
 * 这些投影只由已配对设备读取：列表不包含正文、收件人或附件内容；
 * 完整预览只通过单独的私密视图返回。“批准”只签发计划批准，不等于派发。
 */
import type { ProposalStepState } from "./entities.js";
import type { AgentDelegationView } from "./agentDelegation.js";
import type {
  ActionNotificationState,
  ActionExecutionState,
  ActionType,
  ActionVerificationState,
  EmailVisibility,
  PrivateActionView,
} from "./action.js";
import type {
  CommitmentKind,
  FactKind,
  FactState,
  ObjectRef,
  CommitmentState,
  InboxState,
  Purpose,
  SourceKind,
  SourceTrust,
} from "./common.js";
import type {
  CourseSubmissionDeviceApprovalView,
  DeviceAttachmentSummary,
  DeviceHostState,
  MessageDeviceApprovalView,
  SocialDeviceApprovalView,
} from "./device.js";
import type {
  ApprovalChallengeId,
  ApprovalId,
  CommitmentId,
  DraftId,
  FactId,
  InboxItemId,
  PlanId,
  SubmissionPlanId,
  UploadPlanId,
  WorkItemId,
} from "./ids.js";
import type {
  CourseSubmissionDispatchState,
  CourseSubmissionPlanState,
} from "./course.js";
import type { ErrorCode } from "./errors.js";
import type { MobileAgentDocumentSource } from "./cloudDocument.js";
import type { MobileAgentGroupMessageLink } from "./conversation.js";
import type {
  MessageActionType,
  MessageSendDispatchState,
  MessageSendPlanState,
} from "./message.js";
import type { ActiveInputMode, RequestState } from "./lane.js";
import type { PublicProviderQuotaView } from "./providerProfile.js";
import type { SocialReactPlanState } from "./social.js";

/**
 * NEXT-03 切片4：待处理列表覆盖的台账。
 *
 * 课程上传仍不纳入：Canvas 清单只声明 `course.read`，上传还需宿主提供
 * 本地文件路径，目前没有设备批准入口。NEXT-11 切片 3 起消息发送在
 * 装配了消息设备批准接缝时纳入。
 */
export const MOBILE_PENDING_LEDGERS = [
  "email_action",
  "social_react",
  "course_submission",
  "message_send",
] as const;
export type MobilePendingLedger = (typeof MOBILE_PENDING_LEDGERS)[number];

export type MobilePendingActionType =
  | ActionType
  | "social.react"
  | "course.submit"
  | "course.resubmit"
  | MessageActionType;

export type MobilePendingState =
  | ActionExecutionState
  | SocialReactPlanState
  | CourseSubmissionPlanState
  | MessageSendPlanState;

export const MOBILE_PENDING_KINDS = [
  "approval",
  "dispatch",
  "verification",
  "in_flight",
] as const;
export type MobilePendingKind = (typeof MOBILE_PENDING_KINDS)[number];

export const MOBILE_PENDING_EFFECTS = [
  "approve_plan_only",
  "dispatch_separately",
  "query_only",
  "none",
] as const;
export type MobilePendingEffect = (typeof MOBILE_PENDING_EFFECTS)[number];

/** 退回原因使用固定枚举，避免把用户解释或正文写入日志和通知。 */
export const MOBILE_RETURN_REASONS = [
  "content",
  "recipient",
  "attachment",
  "timing",
  "defer",
] as const;
export type MobileReturnReason = (typeof MOBILE_RETURN_REASONS)[number];

/** 只是显示刷新提示，不是主机存活或心跳证明。 */
export const MOBILE_REFRESH_HINT_MS = 30_000;

export const MOBILE_APPROVAL_EFFECT = "approve_plan_only" as const;

export interface MobilePendingItem {
  readonly pending_ref: string;
  /** 决定手机详情页路由与动作语义；不同台账的计划 id 命名空间不混用。 */
  readonly ledger: MobilePendingLedger;
  readonly plan_id: PlanId | SubmissionPlanId;
  readonly action_type: MobilePendingActionType;
  readonly revision: number;
  readonly state: MobilePendingState;
  readonly pending_kind: MobilePendingKind;
  readonly effect: MobilePendingEffect;
  /**
   * 课程提交计划没有独立期限；仅内嵌批准可能带到期时间。邮件与 social
   * 仍始终给出计划期限。
   */
  readonly expires_at?: string | undefined;
  readonly needs_attention: boolean;
  readonly open_challenge_id?: ApprovalChallengeId | undefined;
}

export interface MobilePendingOverview {
  readonly host: {
    readonly state: DeviceHostState;
    /** 由宿主注入的可达性回调得到；不是主机心跳或电源状态。 */
    readonly checked_at: string;
    readonly refresh_hint_ms: typeof MOBILE_REFRESH_HINT_MS;
    readonly host_modifications: "none";
    readonly requires_unlock: true;
  };
  readonly items: readonly MobilePendingItem[];
  readonly counts: Readonly<Record<MobilePendingKind, number>>;
  readonly generated_at: string;
}

/** 手机向 Pi 提交单条纯文本请求的首批边界。 */
export const MOBILE_AGENT_REQUEST_MAX_CHARS = 8_000;
/** 超过这段时间没有模型或工具进展时，手机提示可以补充或停止。 */
export const MOBILE_AGENT_NO_PROGRESS_AFTER_MS = 90_000;
export const MOBILE_AGENT_CONTINUATION_MAX_TURNS = 8;
export const MOBILE_AGENT_CONTINUATION_MAX_CHARS = 32_000;
export const MOBILE_AGENT_THREAD_MAX_TURNS = 50;
/** Pi 原生会话快照单独允许更大的单对象预算；普通私密对象上限保持不变。 */
export const MOBILE_AGENT_SESSION_CHECKPOINT_MAX_BYTES = 8 * 1024 * 1024;
export const MOBILE_AGENT_MAX_IMAGES = 16;
export const MOBILE_AGENT_MAX_IMAGE_BYTES = 32 * 1024 * 1024;
export const MOBILE_AGENT_MAX_ENCODED_IMAGE_CHARS =
  Math.ceil(MOBILE_AGENT_MAX_IMAGE_BYTES / 3) * 4;
export const MOBILE_AGENT_MAX_TOTAL_IMAGE_BYTES = 128 * 1024 * 1024;
export const MOBILE_AGENT_IMAGE_MIME_TYPES = [
  "image/jpeg",
  "image/png",
  "image/webp",
] as const;
export type MobileAgentImageMimeType =
  (typeof MOBILE_AGENT_IMAGE_MIME_TYPES)[number];
export const MOBILE_AGENT_MAX_FILES = 8;
export const MOBILE_AGENT_MAX_FILE_BYTES = 8 * 1024 * 1024;
export const MOBILE_AGENT_MAX_ENCODED_FILE_CHARS =
  Math.ceil(MOBILE_AGENT_MAX_FILE_BYTES / 3) * 4;
export const MOBILE_AGENT_MAX_TOTAL_FILE_BYTES = 16 * 1024 * 1024;
export const MOBILE_AGENT_MAX_OUTPUTS = 8;
export const MOBILE_AGENT_MAX_OUTPUT_BYTES = 8 * 1024 * 1024;
export const MOBILE_AGENT_MAX_FILE_NAME_CHARS = 180;
export const MAX_PROPOSAL_FEEDBACK_CHARS = 1_000;

/**
 * Pi 原生 thinkingLevel 的产品边界。
 *
 * 这里复制稳定枚举，避免 application 依赖 Pi SDK；adapter 负责与
 * `setThinkingLevel()` 对接，并只返回当前模型实际支持的等级。
 */
export const MOBILE_AGENT_THINKING_LEVELS = [
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
] as const;
export type MobileAgentThinkingLevel =
  (typeof MOBILE_AGENT_THINKING_LEVELS)[number];

export interface MobileAgentModelOption {
  readonly id: string;
  readonly label: string;
  readonly available_thinking_levels: readonly MobileAgentThinkingLevel[];
  readonly default_thinking_level: MobileAgentThinkingLevel;
}

export interface MobileAgentModelSettings {
  readonly model_id: string;
  readonly thinking_level: MobileAgentThinkingLevel;
}

/**
 * Public-lane model entry projected for the paired phone.
 *
 * Quota belongs to this public route only. It must not be attached to a
 * private model option, whose local availability is unrelated to Magpie.
 */
export interface MobilePublicModelOption extends MobileAgentModelOption {
  readonly quota?: PublicProviderQuotaView | undefined;
}

export interface MobilePublicModelCatalogView {
  readonly models: readonly MobilePublicModelOption[];
  readonly default_model_settings: MobileAgentModelSettings;
  /**
   * Stable revision of phone-visible public model metadata. Paths, provider
   * identifiers, credentials and raw quota windows are excluded.
   */
  readonly config_revision: string;
  readonly source: "host_registered";
  readonly private_tools: "none";
  readonly private_data: "none";
}

/** UI projection of the Pi context window, separate from provider quota. */
export interface MobileAgentContext {
  readonly percent?: number | undefined;
  readonly compaction?: "running" | "compacted" | "failed" | undefined;
}

/** 图片字节只进入 private lane 和私密对象；base64 不进入普通页面或日志。 */
export interface MobileAgentImageInput {
  readonly mime_type: MobileAgentImageMimeType;
  readonly data: string;
}

export interface MobileAgentImageView {
  readonly index: number;
  readonly mime_type: MobileAgentImageMimeType;
  readonly byte_length: number;
}

/** 非图片附件；图片继续走 Pi 原生视觉输入。 */
export interface MobileAgentFileInput {
  readonly name: string;
  readonly mime_type: string;
  readonly data: string;
}

export type MobileAgentPreviewKind =
  | "text"
  | "image"
  | "pdf"
  | "office"
  | "audio"
  | "video"
  | "archive"
  | "download";

export interface MobileAgentFileView {
  readonly index: number;
  readonly name: string;
  readonly mime_type: string;
  readonly byte_length: number;
  readonly preview_kind: MobileAgentPreviewKind;
  readonly href: string;
}

export interface MobileAgentOutputView extends MobileAgentFileView {
  readonly kind: "file" | "image";
}

/** Host-owned payload for recording a file or image returned to the device. */
export interface MobileAgentOutputInput {
  readonly kind: "file" | "image";
  readonly name: string;
  readonly mime_type: string;
  /** Base64 bytes. */
  readonly data: string;
}

export const MOBILE_AGENT_HANDOFF_KINDS = [
  "commitment_candidate",
  "email_draft",
  "action_preview",
] as const;
export type MobileAgentHandoffKind =
  (typeof MOBILE_AGENT_HANDOFF_KINDS)[number];
type MobilePlanHandoffLedger = Exclude<
  MobilePendingLedger,
  "course_submission"
>;

/**
 * Pi 答复可以链接到一种已存在的私密工作台对象。
 *
 * 引用由宿主在提交时校验并绑定当前 revision。它只提供打开原预览的入口，
 * 不批准、派发、修改对象，也不从模型答复文字推断对象。
 */
export type MobileAgentHandoffRef =
  | {
      readonly kind: "commitment_candidate";
      readonly object_id: CommitmentId;
      readonly revision: number;
    }
  | {
      readonly kind: "email_draft";
      readonly object_id: DraftId;
      readonly revision: number;
    }
  | {
      readonly kind: "action_preview";
      readonly ledger: "course_submission";
      readonly object_id: SubmissionPlanId;
      readonly revision: number;
    }
  | {
      readonly kind: "action_preview";
      readonly ledger: MobilePlanHandoffLedger;
      readonly object_id: PlanId;
      readonly revision: number;
    };

export type MobileAgentHandoffOption = MobileAgentHandoffRef & {
  readonly label: string;
  readonly href: string;
};

export type MobileAgentHandoffView = MobileAgentHandoffOption & {
  readonly link_state: "current" | "stale" | "missing";
  readonly current_revision?: number | undefined;
};

export interface MobilePublicQueryPreview {
  readonly confirmation_id: string;
  readonly endpoint: string;
  readonly tool: string;
  readonly arguments_json: string;
}

export interface MobileAttachmentSavePreview {
  readonly confirmation_id: string;
  readonly name: string;
  readonly destination: string;
}

export const MOBILE_AGENT_MAX_EMAIL_SOURCES = 10;

export interface MobileAgentEmailSourceRef {
  readonly kind: "email_source";
  readonly object_id: InboxItemId;
  readonly revision: number;
}

/** 本次 private run 的产物或读取依据；与提交前选择的 handoff 分开。 */
export type MobileAgentArtifactRef =
  | MobileAgentHandoffRef
  | MobileAgentEmailSourceRef
  | {
      readonly kind: "course_upload_plan";
      readonly object_id: UploadPlanId;
      readonly revision: number;
    }
  | {
      readonly kind: "cloud_draft_create";
      readonly object_id: PlanId;
      /** Local draft revision pinned by the create plan. */
      readonly revision: number;
    }
  | {
      readonly kind: "pc_pdf";
      readonly object_id: string;
      readonly revision: 1;
    }
  | {
      readonly kind: "pc_workbook";
      readonly object_id: string;
      readonly revision: 1;
    }
  | {
      readonly kind: "pc_file";
      readonly object_id: string;
      readonly revision: 1;
    }
  | {
      readonly kind: "mobile_agent_request";
      readonly object_id: string;
      readonly revision: 1;
    }
  | {
      readonly kind: "inbox_item";
      readonly object_id: InboxItemId;
      readonly revision: number;
    }
  | {
      readonly kind: "fact";
      readonly object_id: FactId;
      readonly revision: number;
    }
  | {
      readonly kind: "commitment";
      readonly object_id: CommitmentId;
      readonly revision: number;
    }
  | {
      readonly kind: "proposal";
      readonly object_id: string;
      readonly revision: number;
    };

export type MobileAgentArtifactView = MobileAgentArtifactRef & {
  readonly label: string;
  readonly href: string;
  /** Completed prior conversations can reopen the same WorkItem in one tap. */
  readonly continue_href?: string | undefined;
  readonly link_state: "current" | "stale" | "missing";
  readonly current_revision?: number | undefined;
  readonly course_upload?: {
    readonly due_at?: string | undefined;
    readonly files: readonly { readonly name: string; readonly byte_length: number }[];
  } | undefined;
};

export interface MobileAgentHandoffRecord {
  readonly request_id: string;
  readonly handoff: MobileAgentHandoffRef;
  readonly created_at: string;
}

/** 宿主记录本次请求的私密对象关联，不接收模型自报的关联。 */
export interface MobileAgentArtifactRecord {
  readonly request_id: string;
  readonly artifact: MobileAgentArtifactRef;
  readonly created_at: string;
}

export type MobileAgentWorkItemState = "active" | "open" | "forgotten";

/** 一项手机对话任务；Pi session 与 checkpoint 随该任务跨请求恢复。 */
export interface MobileAgentWorkItemRecord {
  readonly work_item_id: WorkItemId;
  readonly actor_key: string;
  readonly state: MobileAgentWorkItemState;
  /** Opaque host-registered workspace identity; never an absolute path. */
  readonly workspace_id?: string | undefined;
  /** 宿主登记的模型选项；手机永远看不到 provider、实际模型 id 或凭据。 */
  readonly model_option_id?: string | undefined;
  readonly thinking_level?: MobileAgentThinkingLevel | undefined;
  readonly session_id?: string | undefined;
  readonly revision: number;
  readonly created_at: string;
  readonly updated_at: string;
}

/** 最近一次已结算的 Pi in-memory session；payload 只引用私密对象。 */
export interface MobileAgentSessionCheckpointRecord {
  readonly work_item_id: WorkItemId;
  readonly covered_request_id?: string | undefined;
  readonly session_id: string;
  readonly session_format: "pi-session-v3";
  readonly payload_ref: ObjectRef;
  readonly entry_count: number;
  readonly leaf_entry_id?: string | undefined;
  readonly context?: MobileAgentContext | undefined;
  readonly created_at: string;
  readonly updated_at: string;
}

/**
 * 手机私密请求页只返回原设备可读的原文、状态与权威答复。
 *
 * `state` 沿用 lane 的请求状态；提交后尚未完成私密会话登记时临时显示
 * `accepted`，不伪造 run 状态。
 */
export interface MobileProposalStep {
  readonly text: string;
  readonly state: ProposalStepState;
}

export type MobileProposalRevisionPhase = "researching" | "draft_ready";
export type MobileProposalRevisionStatus =
  | { readonly phase: MobileProposalRevisionPhase | "idle" }
  | { readonly phase: "saved"; readonly href: string };

export interface MobileAgentRequestView {
  readonly request_id: string;
  readonly parent_request_id?: string | undefined;
  readonly input: string;
  readonly images?: readonly MobileAgentImageView[] | undefined;
  readonly files?: readonly MobileAgentFileView[] | undefined;
  readonly outputs?: readonly MobileAgentOutputView[] | undefined;
  readonly state: RequestState;
  readonly created_at: string;
  readonly model_settings?: MobileAgentModelSettings | undefined;
  readonly context?: MobileAgentContext | undefined;
  readonly can_compact_context?: true;
  readonly active_input_mode?: ActiveInputMode | undefined;
  readonly response?: string | undefined;
  /** Server-rendered, sanitized Markdown for the authoritative final reply. */
  readonly response_html?: string | undefined;
  readonly proposal_steps?: readonly MobileProposalStep[] | undefined;
  readonly handoff?: MobileAgentHandoffView | undefined;
  readonly artifacts?: readonly MobileAgentArtifactView[] | undefined;
  /** The same WorkItem can be branched before this completed turn and sent again. */
  readonly can_retry_from_turn?: true | undefined;
  readonly delegations?: readonly AgentDelegationView[] | undefined;
  readonly document_sources?: readonly MobileAgentDocumentSource[] | undefined;
  readonly group_message_sources?: readonly MobileAgentGroupMessageLink[] | undefined;
  readonly error_code?: ErrorCode | undefined;
  /** 已遗忘任务只保留实体存在与归属事实，不再返回原文或派生内容。 */
  readonly forgotten?: true | undefined;
}

export function canRetryMobileAgentRequest(state: RequestState): boolean {
  return state === "failed" || state === "cancelled" || state === "interrupted" || state === "needs_review";
}

/** 一项任务沿同一续问关系的对话轮次；只含用户可读的原文、答复与状态。 */
export interface MobileAgentThreadTurnView {
  readonly request_id: string;
  readonly input: string;
  readonly state: RequestState;
  readonly created_at: string;
  readonly response?: string | undefined;
  readonly error_code?: ErrorCode | undefined;
}

export interface MobileAgentThreadView {
  readonly current_request_id: string;
  readonly turns: readonly MobileAgentThreadTurnView[];
  readonly truncated?: true | undefined;
  /** Opens the next older page through the same protected thread route. */
  readonly older_request_id?: string | undefined;
  readonly forgotten?: true | undefined;
}

/** 首页摘要只含用户输入截成的短标签，不含完整原文或模型答复。 */
export interface MobileAgentRequestSummary {
  readonly request_id: string;
  readonly parent_request_id?: string | undefined;
  /** 由用户原文截取的本地短标签；不调用模型，不改变私密正文。 */
  readonly label: string;
  readonly state: RequestState;
  readonly created_at: string;
  readonly has_response: boolean;
  readonly error_code?: ErrorCode | undefined;
  readonly forgotten?: true | undefined;
}

/** A conversation list entry uses the first turn's label and opens the latest turn. */
export type MobileAgentConversationSummary = Pick<MobileAgentRequestSummary,
  "request_id" | "label" | "state" | "created_at" | "forgotten"
> & { readonly turn_count: number };

/**
 * 手机 Pi 请求的持久元数据。
 *
 * 原文、答复与运行关联可在重启后恢复；`actor_key` 只用于本机归属核对。
 * 正文始终经私有对象引用读取，不写入本表。
 */
export interface MobileAgentRequestRecord {
  readonly request_id: string;
  readonly parent_request_id?: string | undefined;
  /** A new explicit request branched before this completed turn. */
  readonly branch_from_request_id?: string | undefined;
  readonly work_item_id?: WorkItemId | undefined;
  readonly actor_key: string;
  readonly input_ref: ObjectRef;
  readonly images_ref?: ObjectRef | undefined;
  readonly files_ref?: ObjectRef | undefined;
  readonly outputs_ref?: ObjectRef | undefined;
  readonly state: RequestState;
  readonly created_at: string;
  readonly updated_at: string;
  readonly run_id?: string | undefined;
  readonly response_ref?: ObjectRef | undefined;
  readonly document_sources_ref?: ObjectRef | undefined;
  readonly group_message_sources_ref?: ObjectRef | undefined;
  readonly active_input_mode?: ActiveInputMode | undefined;
  readonly error_code?: ErrorCode | undefined;
  /** Pi user-message entry for this request, owned by Pi and never exposed to mobile. */
  readonly pi_user_entry_id?: string | undefined;
  /** Parent entry to restore when retrying this request; absent on the first turn. */
  readonly pi_branch_from_entry_id?: string | undefined;
}

/**
 * NEXT-01 切片 5：计划所绑定草稿的当前状态。
 *
 * `stale` 表示草稿已产生新 revision 或载荷摘要变化；`missing` 表示草稿已
 * 被丢弃。两者都不允许继续批准旧计划，必须重新加载预览并从新版本重新
 * 生成计划。
 */
export interface MobilePlanDraftLink {
  readonly draft_id: DraftId;
  readonly plan_draft_revision: number;
  readonly current_revision?: number | undefined;
  readonly state: "current" | "stale" | "missing";
}

export interface MobilePlanPreview {
  readonly plan_id: PlanId;
  readonly revision: number;
  readonly action_type: ActionType;
  readonly state: ActionExecutionState;
  readonly effect: typeof MOBILE_APPROVAL_EFFECT;
  readonly dispatch_requires_separate_request: true;
  readonly expires_at: string;
  readonly view: PrivateActionView;
  readonly attachment_summaries: readonly DeviceAttachmentSummary[];
  readonly open_challenge?:
    | {
        readonly challenge_id: ApprovalChallengeId;
        readonly expires_at: string;
      }
    | undefined;
  /**
   * 当前设备仍可用、未过期且绑定本计划的批准；仅用于手机页面显示
   * “执行一次”入口。执行仍要求独立请求、会话、CSRF 与计划版本复核。
   */
  readonly approval?:
    | {
        readonly approval_id: ApprovalId;
        readonly plan_revision: number;
        readonly expires_at: string;
      }
    | undefined;
  /** 仅由草稿生成的计划存在；直接准备的邮件计划没有来源绑定。 */
  readonly draft?: MobilePlanDraftLink | undefined;
}

export interface MobileReturnResult {
  readonly plan_id: PlanId;
  readonly revision: number;
  readonly state: "cancelled";
  readonly reason: MobileReturnReason;
  readonly draft_binding?:
    | {
        readonly draft_id: DraftId;
        readonly draft_revision: number;
      }
    | undefined;
  readonly dispatch_calls: 0;
  readonly remote_effects: "none";
}

/**
 * NEXT-04 切片 2：草稿已绑定事务的只读链接。
 *
 * `current` 表示事务 revision 与绑定版本一致且仍可生成外部写；`changed`
 * 表示事务已修订或进入终态，修订、计划生成与派发都会失败关闭；`missing`
 * 表示事务对象已不存在。只读追溯不静默升级到新 revision。
 */
export interface MobileDraftCommitmentLink {
  readonly commitment_id: string;
  readonly bound_revision: number;
  readonly current_revision?: number | undefined;
  readonly kind?: CommitmentKind | undefined;
  readonly state?: CommitmentState | undefined;
  readonly title?: string | undefined;
  readonly due_at?: string | undefined;
  readonly link_state: "current" | "changed" | "missing";
}

/**
 * 手机端可绑定事务候选：只含已确认且可生成外部写的状态。
 *
 * 候选用于把既有草稿关联到来源事务；绑定本身不授予批准、披露或派发，
 * 也不把候选文本升级为已确认事务。标题只经配对设备通道返回。
 */
export interface MobileCommitmentCandidate {
  readonly commitment_id: string;
  readonly revision: number;
  readonly kind: CommitmentKind;
  readonly state: "confirmed" | "active" | "waiting";
  readonly title: string;
  readonly due_at?: string | undefined;
  readonly updated_at: string;
}

/**
 * 手机待整理来源摘要。
 *
 * 首页只显示来源种类与状态，不返回原文或事务标题；完整内容仅由单独详情
 * 页面按已配对设备会话读取。
 */
export interface MobileInboxSummary {
  readonly inbox_item_id: InboxItemId;
  readonly revision: number;
  readonly source_kind: SourceKind;
  readonly state: InboxState;
  readonly linked_commitment_state?: CommitmentState | undefined;
  readonly received_at: string;
  readonly updated_at: string;
}

/** 手机详情中的候选或已确认事务；正文仍属于来源 inbox 项。 */
export interface MobileInboxCommitment {
  readonly commitment_id: string;
  readonly revision: number;
  readonly title: string;
  readonly kind: CommitmentKind;
  readonly state: CommitmentState;
  readonly due_confirmation: "confirmed" | "unconfirmed" | "not_applicable";
  readonly due_at?: string | undefined;
  readonly due_timezone?: string | undefined;
  readonly next_action?: string | undefined;
  readonly updated_at: string;
}

/** 已配对设备专用的来源详情；包含原文并只在认证会话响应中出现。 */
export interface MobileInboxDetail extends MobileInboxSummary {
  readonly content: string;
  readonly source_url?: string | undefined;
  readonly linked_commitment?: MobileInboxCommitment | undefined;
}

/** 已配对设备专用的事实候选详情；值只在认证会话响应中出现。 */
export interface MobileFactDetail {
  readonly fact_id: FactId;
  readonly revision: number;
  readonly kind: FactKind;
  readonly value: string;
  readonly state: FactState;
  readonly explicitness: "explicit" | "inferred";
  readonly source_trust: SourceTrust;
  readonly allowed_purposes: readonly Purpose[];
  readonly observed_at: string;
  readonly confirmed_at?: string | undefined;
}

/**
 * NEXT-01 切片 5：手机端草稿私密预览。
 *
 * 只在已配对设备通道返回收件人、主题与正文；附件只含基本摘要。手机端
 * 仅可修改主题与正文，收件人、目标、可见性与附件字节沿用当前修订。
 */
export interface MobileDraftPreview {
  readonly draft_id: DraftId;
  readonly revision: number;
  readonly account_id: string;
  readonly recipients: {
    readonly to: readonly string[];
    readonly cc: readonly string[];
    readonly bcc: readonly string[];
  };
  readonly subject: string;
  readonly body: string;
  readonly visibility: EmailVisibility;
  readonly thread_id?: string | undefined;
  readonly in_reply_to?: string | undefined;
  readonly attachment_summaries: readonly DeviceAttachmentSummary[];
  readonly preflight: {
    readonly checked_at: string;
    readonly checked_revision: number;
    readonly account_state: string;
    readonly account_health: string;
    readonly remote_contacted: false;
  };
  /** 该草稿各修订上的计划；只含状态与版本，不含载荷。 */
  readonly bound_plans: readonly {
    readonly plan_id: PlanId;
    readonly plan_revision: number;
    readonly draft_revision: number;
    readonly state: ActionExecutionState;
  }[];
  /** 已绑定的来源事务；未绑定时不出现。 */
  readonly commitment?: MobileDraftCommitmentLink | undefined;
  /**
   * 仅当草稿尚未绑定事务且没有任何绑定计划时为 true。已有计划意味着
   * 计划前提已固定，补绑事务会让旧计划缺少 `commitment_unchanged` 前提。
   */
  readonly can_bind_commitment: boolean;
  readonly editable_fields: readonly ["subject", "body"];
  readonly dispatch_calls: 0;
  readonly remote_effects: "none";
}

/** 绑定结果：只写入来源引用，不改变草稿 revision，也不产生计划或批准。 */
export interface MobileDraftBindResult {
  readonly draft_id: DraftId;
  readonly revision: number;
  readonly commitment: MobileDraftCommitmentLink;
  readonly dispatch_calls: 0;
  readonly remote_effects: "none";
}

/**
 * 草稿修订结果：新 revision 已生成，旧批准与开放挑战在服务端失效。
 * 旧计划不被删除，但派发会因来源草稿变化失败关闭。
 */
export interface MobileDraftReviseResult {
  readonly draft_id: DraftId;
  readonly revision: number;
  readonly bound_plans: number;
  readonly invalidated: {
    readonly approvals: number;
    readonly challenges: number;
  };
  readonly dispatch_calls: 0;
  readonly remote_effects: "none";
}

/** 手机待签名挑战的安全摘要；不含 nonce、账户主体或载荷摘要对象。 */
export interface MobileOpenChallenge {
  readonly challenge_id: ApprovalChallengeId;
  readonly expires_at: string;
}

/**
 * 当前设备可用的内嵌批准摘要。
 *
 * social/课程提交的批准保存在各自计划内，没有邮件式的独立 `approval_id`；
 * 这里只暴露确认执行所需的修订、签发与到期时间。
 */
export interface MobileEmbeddedApproval {
  readonly approved_at: string;
  readonly plan_revision: number;
  readonly expires_at: string;
}

/** NEXT-03：social 互动计划的手机私密预览。 */
export interface MobileSocialPlanPreview {
  readonly ledger: "social_react";
  readonly plan_id: PlanId;
  readonly revision: number;
  readonly action_type: "social.react";
  readonly state: SocialReactPlanState;
  readonly effect: typeof MOBILE_APPROVAL_EFFECT;
  readonly dispatch_requires_separate_request: true;
  readonly expires_at: string;
  /** 目标对象 id 只在本机/已认证设备通道出现，不进入普通通知或日志。 */
  readonly view: SocialDeviceApprovalView;
  readonly open_challenge?: MobileOpenChallenge | undefined;
  readonly approval?: MobileEmbeddedApproval | undefined;
}

/**
 * NEXT-03：课程提交计划的手机私密预览。
 *
 * 课程计划没有独立期限；只有当前设备可用的批准带到期时间。文件只保留
 * 基本名、字节数与摘要，不含本地路径、远端上传 URL 或批准 nonce。
 */
export interface MobileCourseSubmissionPlanPreview {
  readonly ledger: "course_submission";
  readonly plan_id: string;
  readonly revision: number;
  readonly action_type: "course.submit" | "course.resubmit";
  readonly state: CourseSubmissionPlanState;
  readonly effect: typeof MOBILE_APPROVAL_EFFECT;
  readonly dispatch_requires_separate_request: true;
  readonly approval_expires_at?: string | undefined;
  readonly view: CourseSubmissionDeviceApprovalView;
  /** 派发后只读安全回执；不含远端提交标识、错误正文或连接器响应。 */
  readonly receipt?: MobileCourseSubmissionReceipt | undefined;
  readonly open_challenge?: MobileOpenChallenge | undefined;
  readonly approval?: MobileEmbeddedApproval | undefined;
}

export interface MobileCourseSubmissionReceipt {
  readonly dispatch_state: CourseSubmissionDispatchState;
  readonly needs_attention: boolean;
  readonly can_reconcile?: true;
  readonly updated_at: string;
}

/**
 * NEXT-11 切片 3：消息发送计划的手机私密预览。
 *
 * 正文、目标会话与公开范围只在本机/已配对设备通道出现；不含批准 nonce、
 * 账户主体引用、载荷对象引用、远端消息 id 或连接器凭据。批准只签发计划，
 * 执行是另一次明确请求。
 */
export interface MobileMessagePlanPreview {
  readonly ledger: "message_send";
  readonly plan_id: PlanId;
  readonly revision: number;
  readonly action_type: MessageActionType;
  readonly state: MessageSendPlanState;
  readonly effect: typeof MOBILE_APPROVAL_EFFECT;
  readonly dispatch_requires_separate_request: true;
  readonly expires_at: string;
  readonly view: MessageDeviceApprovalView;
  /** 派发后只读安全回执；不含正文、会话标识或远端消息标识。 */
  readonly receipt?: MobileMessageReceipt | undefined;
  readonly open_challenge?: MobileOpenChallenge | undefined;
  readonly approval?: MobileEmbeddedApproval | undefined;
}

export interface MobileMessageReceipt {
  readonly dispatch_state?: MessageSendDispatchState | undefined;
  readonly verification: ActionVerificationState;
  readonly notification: ActionNotificationState;
  readonly needs_attention: boolean;
  readonly updated_at: string;
}
