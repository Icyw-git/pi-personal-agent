/**
 * E1-d-31：跨台账共用的类型化最终预览（只读行动卡）。
 *
 * 本契约只回答“用户此刻准备批准/已经批准的是哪一份计划”。字段对齐
 * `PRODUCT_DESIGN.md` 的行动卡要求：准备状态、账户、目标、公开范围、
 * 最终载荷、附件、有效期限、前置条件、执行、核验与通知状态。
 *
 * 内容按动作族判别，不把四类计划塞进一个通用 JSON；共同字段固定，
 * 便于工作台与后续手机入口用同一形状渲染。只有本机已解锁工作台可读取；
 * 不是授权对象，不创建批准、不消费 nonce、不写派发意图、不调用连接器。
 * 内嵌批准上下文复用 E1-d-8 的只读投影，不重复解释八类绑定字段。
 */

import type {
  ActionNotificationState,
  ActionPrecondition,
  ActionVerificationState,
  AccountState,
  EmailSendPayload,
  EmailTarget,
  EmailVisibility,
} from "./action.js";
import type { ApprovalContext } from "./approvalContext.js";
import type { ConnectorService } from "./connector.js";
import type {
  CourseAssignmentSnapshot,
  CourseFileSnapshot,
  CourseSubmissionBaseline,
  CourseSubmissionFile,
  CourseSubmissionMode,
} from "./course.js";
import type { ActionLedgerKind } from "./maintenance.js";
import type {
  MessagePayload,
  MessagePlatform,
  MessageTarget,
  MessageVisibility,
} from "./message.js";
import type {
  SocialPlatform,
  SocialReactPayload,
  SocialTarget,
  SocialVisibility,
} from "./social.js";

/** 动作族判别值；与 `ledger` 一一对应，但语义是“预览内容形状”。 */
export const FINAL_PREVIEW_KINDS = [
  "email",
  "social",
  "course_upload",
  "course_submission",
  "message",
] as const;
export type FinalPreviewKind = (typeof FINAL_PREVIEW_KINDS)[number];

/** 附件只暴露确认所需元数据；正文引用与字节不进入行动卡。 */
export interface FinalPreviewAttachment {
  readonly attachment_id: string;
  readonly file_name: string;
  readonly content_type: string;
  readonly byte_length: number;
  readonly content_digest: string;
}

export interface FinalPreviewEmailContent {
  readonly kind: "email";
  readonly target: EmailTarget;
  readonly visibility: EmailVisibility;
  readonly payload: EmailSendPayload;
  readonly attachments: readonly FinalPreviewAttachment[];
  readonly not_before: string;
  readonly expires_at: string;
  /**
   * 前置条件只展示项目与安全值；`subject_matches` 的原始值含账户主体
   * 对象引用，统一降为 `matched`，不把私有引用带进行动卡。
   */
  readonly preconditions: readonly ActionPrecondition[];
}

export interface FinalPreviewSocialContent {
  readonly kind: "social";
  readonly platform: SocialPlatform;
  readonly target: SocialTarget;
  readonly visibility: SocialVisibility;
  readonly payload: SocialReactPayload;
  readonly expires_at: string;
}

export interface FinalPreviewCourseUploadContent {
  readonly kind: "course_upload";
  readonly remote_course_id: string;
  readonly remote_assignment_id: string;
  readonly assignment: CourseAssignmentSnapshot;
  readonly files: readonly CourseFileSnapshot[];
  readonly total_bytes: number;
  readonly snapshot_digest: string;
}

export interface FinalPreviewCourseSubmissionContent {
  readonly kind: "course_submission";
  readonly mode: CourseSubmissionMode;
  readonly remote_course_id: string;
  readonly remote_assignment_id: string;
  readonly assignment: CourseAssignmentSnapshot;
  readonly baseline: CourseSubmissionBaseline;
  readonly supersedes?: CourseSubmissionBaseline | undefined;
  readonly files: readonly CourseSubmissionFile[];
}

export interface FinalPreviewMessageContent {
  readonly kind: "message";
  readonly platform: MessagePlatform;
  readonly target: MessageTarget;
  readonly visibility: MessageVisibility;
  readonly payload: MessagePayload;
  readonly expires_at: string;
}

export type FinalPreviewContent =
  | FinalPreviewEmailContent
  | FinalPreviewSocialContent
  | FinalPreviewCourseUploadContent
  | FinalPreviewCourseSubmissionContent
  | FinalPreviewMessageContent;

/**
 * 账户摘要：只报告本机可确认的身份与可用性。
 *
 * 不复制凭据、令牌、scope 或账户 subject 标识；账户行已删除时省略，
 * 不从计划猜测补齐。
 */
export interface FinalPreviewAccount {
  readonly account_id: string;
  readonly connector_id: string;
  readonly service: ConnectorService;
  readonly state: AccountState;
  readonly consent_version: number;
}

/**
 * 执行、核验与通知的统一状态。
 *
 * `dispatch_started` 一旦为 true 就不表示可以重试；它只说明本地已经存在
 * 派发记录或计划已进入派发中/终态，后续只能核对。
 */
export interface FinalPreviewExecution {
  readonly plan_state: string;
  readonly dispatch_state?: string | undefined;
  readonly dispatch_started: boolean;
  readonly verification: ActionVerificationState;
  readonly notification: ActionNotificationState | "not_applicable";
}

/**
 * 最终预览行动卡。
 *
 * `plan_digest` 是批准绑定的摘要：邮件与 social 为规范化载荷摘要，
 * 课程为计划摘要（上传另在内容中给出文件快照摘要）。`expires_at` 是该
 * 计划当前的有效期限：邮件/social 取计划期限，课程取内嵌批准期限；
 * 它不代表远端作业截止时间。`approval` 直接复用 E1-d-8 的投影。
 */
export interface FinalPreview {
  readonly ledger: ActionLedgerKind;
  readonly record_id: string;
  readonly action_type: string;
  readonly plan_revision: number;
  readonly plan_state: string;
  readonly plan_digest: string;
  readonly canonicalization_version?: string | undefined;
  readonly account?: FinalPreviewAccount | undefined;
  readonly expires_at?: string | undefined;
  readonly content: FinalPreviewContent;
  readonly approval: ApprovalContext;
  readonly execution: FinalPreviewExecution;
  readonly evaluated_at: string;
  readonly updated_at: string;
  /** 本投影本身从不尝试外部写；字段固定为 false。 */
  readonly external_write_attempted: false;
}

/** 最终预览输入：真实台账类型与主键，与批准上下文/目标前置检查同形。 */
export interface FinalPreviewInput {
  readonly ledger: ActionLedgerKind;
  readonly record_id: string;
}
