/**
 * R8 课程文件预检契约。
 *
 * 预检只读取用户点名的本地文件并计算快照，不复制字节、不写入远端、
 * 不联系课程平台；快照摘要用于后续上传计划绑定同一批文件版本。
 */

import type { ErrorCode } from "./errors.js";
import type { ObjectRef } from "./common.js";
import type { ApprovalApprover } from "./action.js";
import type { ActionRefId } from "./ids.js";

export interface CourseFileSnapshot {
  /** 仅文件基本名；路径不进入结果、日志或快照摘要。 */
  readonly name: string;
  readonly byte_length: number;
  readonly digest_sha256: string;
}

export interface CourseFilePreflight {
  readonly account_id: string;
  readonly remote_course_id: string;
  readonly remote_assignment_id: string;
  readonly files: readonly CourseFileSnapshot[];
  readonly total_bytes: number;
  /** 对账户、课程、作业与文件快照的规范化摘要。 */
  readonly snapshot_digest: string;
  readonly remote_contacted: false;
  readonly checked_at: string;
}

export interface CourseFileLimits {
  readonly max_files: number;
  readonly max_file_bytes: number;
  readonly max_total_bytes: number;
}

export const DEFAULT_COURSE_FILE_LIMITS: CourseFileLimits = Object.freeze({
  max_files: 10,
  max_file_bytes: 25 * 1024 * 1024,
  max_total_bytes: 50 * 1024 * 1024,
});

/**
 * 上传计划中的作业快照。
 *
 * 只保存读取到的安全字段，不保存成绩、描述或附件；`updated_at` 与
 * `allowed_extensions` 参与计划摘要，远端变化会使批准失败并要求重新预检。
 */
export interface CourseAssignmentSnapshot {
  readonly name: string;
  readonly due_at?: string | undefined;
  readonly unlock_at?: string | undefined;
  readonly lock_at?: string | undefined;
  readonly updated_at?: string | undefined;
  readonly submission_types: readonly string[];
  readonly allowed_extensions: readonly string[];
  readonly published: boolean;
}

export const COURSE_UPLOAD_PLAN_STATES = [
  "prepared",
  "approved",
  "discarded",
] as const;
export type CourseUploadPlanState = (typeof COURSE_UPLOAD_PLAN_STATES)[number];

/**
 * 本机批准绑定计划修订、计划摘要与文件快照摘要，并有独立期限。
 * 它只表示“用户批准了这份本地计划”，不表示远端已接受文件。
 */
export interface CourseUploadApproval {
  readonly approved_by: "local_user";
  readonly approved_at: string;
  readonly expires_at: string;
  /**
   * E1-d-27：签发批准的 actor 与 surface。派发只接受同一 actor。
   * 旧行可能缺少提升字段；缺少时不能授权派发。
   */
  readonly approver?: ApprovalApprover | undefined;
  /** E1-d-27：批准绑定的账户主体；派发前与当前账户比较。 */
  readonly account_subject_ref?: ObjectRef | undefined;
  /** E1-d-27：批准绑定的账户同意版本；派发前与当前账户比较。 */
  readonly consent_version?: number | undefined;
  /**
   * E1-d-29：批准签发时的 host 外部写安全策略版本。
   * 旧批准缺少时不能授权派发；策略升级后需重新批准。
   */
  readonly policy_version?: number | undefined;
  /**
   * E1-d-28：批准签发时由 host 生成的一次性 nonce 引用。
   * 旧批准缺少时不能授权派发；重新批准会签发新的 nonce。
   */
  readonly nonce_ref?: ObjectRef | undefined;
  readonly plan_revision: number;
  readonly plan_digest: string;
  readonly snapshot_digest: string;
  /** 多文件计划的手机批准只覆盖这个序号。旧单文件批准隐含序号 0。 */
  readonly file_index?: number | undefined;
  /** 上传意图写入时标记；已消费的批准不能再次授权派发。 */
  readonly consumed_at?: string | undefined;
}

export interface CourseUploadPlan {
  readonly plan_id: string;
  readonly revision: number;
  /**
   * E1-d-33：不透明安全引用，供本机深链与已认证手机映射到真实计划。
   * 旧行可能缺少该字段；缺少时深链失败关闭，本机预览不受影响。
   */
  readonly safe_ref?: ActionRefId | undefined;
  readonly account_id: string;
  readonly remote_course_id: string;
  readonly remote_assignment_id: string;
  readonly assignment: CourseAssignmentSnapshot;
  readonly files: readonly CourseFileSnapshot[];
  readonly total_bytes: number;
  readonly snapshot_digest: string;
  readonly plan_digest: string;
  readonly state: CourseUploadPlanState;
  readonly approval?: CourseUploadApproval | undefined;
  readonly created_at: string;
  readonly updated_at: string;
}

/**
 * 单个文件的派发记录。
 *
 * `intent_recorded` 表示意图已经在调用前持久化，因此只要看到该状态就必须
 * 假定远端可能已经收到请求；它不能自动重试，只能核对后再决定。
 * 每个（计划、文件序号）最多一条记录，失败或未知都不在原记录上重发。
 */
export const COURSE_UPLOAD_DISPATCH_STATES = [
  "intent_recorded",
  "succeeded",
  "failed",
  "unknown",
] as const;
export type CourseUploadDispatchState =
  (typeof COURSE_UPLOAD_DISPATCH_STATES)[number];

export interface CourseUploadDispatch {
  readonly dispatch_id: string;
  readonly revision: number;
  readonly plan_id: string;
  readonly plan_revision: number;
  readonly file_index: number;
  readonly file: CourseFileSnapshot;
  readonly account_id: string;
  readonly remote_course_id: string;
  readonly remote_assignment_id: string;
  readonly plan_digest: string;
  readonly snapshot_digest: string;
  readonly approval_expires_at: string;
  readonly state: CourseUploadDispatchState;
  /** 远端文件标识；不保存上传 URL、签名参数或响应正文。 */
  readonly remote_file_id?: string | undefined;
  readonly error_code?: ErrorCode | undefined;
  readonly recorded_at: string;
  readonly updated_at: string;
  readonly settled_at?: string | undefined;
}

/**
 * 提交前的远端提交基线。
 *
 * 首次提交只允许 `unsubmitted`；重交必须显式给出被替代提交的 id 与 attempt，
 * 并由 `supersedes` 记录该覆盖关系。`attempt`、提交 id 与提交时间参与计划摘要，
 * 避免在别处提交或再次重交后继续按旧计划派发。
 */
export interface CourseSubmissionBaseline {
  readonly remote_submission_id: string;
  readonly workflow_state: string;
  readonly attempt?: number | undefined;
  readonly submitted_at?: string | undefined;
}

/** 已成功上传的远端文件；不含本地路径、URL、签名参数或文件字节。 */
export interface CourseSubmissionFile {
  readonly dispatch_id: string;
  readonly remote_file_id: string;
  readonly file: CourseFileSnapshot;
}

export const COURSE_SUBMISSION_PLAN_STATES = [
  "prepared",
  "approved",
  "discarded",
] as const;
export type CourseSubmissionPlanState =
  (typeof COURSE_SUBMISSION_PLAN_STATES)[number];

export interface CourseSubmissionApproval {
  readonly approved_by: "local_user";
  readonly approved_at: string;
  readonly expires_at: string;
  /** E1-d-27：签发批准的 actor 与 surface；派发只接受同一 actor。 */
  readonly approver?: ApprovalApprover | undefined;
  /** E1-d-27：批准绑定的账户主体；派发前与当前账户比较。 */
  readonly account_subject_ref?: ObjectRef | undefined;
  /** E1-d-27：批准绑定的账户同意版本；派发前与当前账户比较。 */
  readonly consent_version?: number | undefined;
  /**
   * E1-d-29：批准签发时的 host 外部写安全策略版本。
   * 旧批准缺少时不能授权派发；策略升级后需重新批准。
   */
  readonly policy_version?: number | undefined;
  /**
   * E1-d-28：批准签发时由 host 生成的一次性 nonce 引用。
   * 旧批准缺少时不能授权派发；重新批准会签发新的 nonce。
   */
  readonly nonce_ref?: ObjectRef | undefined;
  readonly plan_revision: number;
  readonly plan_digest: string;
  /** 提交意图写入时标记；已消费的批准不能再次授权派发。 */
  readonly consumed_at?: string | undefined;
}

/**
 * 提交模式：首次提交与重交是不同计划、不同能力与不同载荷。
 *
 * 重交必须显式引用被替代的远端提交（id + attempt），不能仅凭“已有提交”
 * 推断覆盖关系。两者不共用批准。
 */
export const COURSE_SUBMISSION_MODES = [
  "first_submission",
  "resubmit",
] as const;
export type CourseSubmissionMode = (typeof COURSE_SUBMISSION_MODES)[number];

/**
 * 提交计划是本机最终预览：绑定作业版本、当前提交基线与已成功上传的文件。
 * 它不提交远端，也不证明平台会接受这些文件。
 */
export interface CourseSubmissionPlan {
  readonly plan_id: string;
  readonly revision: number;
  /**
   * E1-d-33：不透明安全引用，供本机深链与已认证手机映射到真实计划。
   * 旧行可能缺少该字段；缺少时深链失败关闭，本机预览不受影响。
   */
  readonly safe_ref?: ActionRefId | undefined;
  readonly mode: CourseSubmissionMode;
  readonly account_id: string;
  readonly remote_course_id: string;
  readonly remote_assignment_id: string;
  readonly assignment: CourseAssignmentSnapshot;
  /** 首次提交要求 unsubmitted；重交要求已提交，且与 supersedes 一致。 */
  readonly baseline: CourseSubmissionBaseline;
  /** 仅重交计划存在：明确要被替代的远端提交。 */
  readonly supersedes?: CourseSubmissionBaseline | undefined;
  readonly files: readonly CourseSubmissionFile[];
  readonly plan_digest: string;
  readonly state: CourseSubmissionPlanState;
  readonly approval?: CourseSubmissionApproval | undefined;
  readonly created_at: string;
  readonly updated_at: string;
}

/**
 * 单次提交派发记录。
 *
 * 每个计划最多一条记录；失败或未知都必须新开计划，不能原记录重试。
 * `succeeded` 只在调用后的只读核验确认提交号、attempt 与已提交状态后写入。
 */
export const COURSE_SUBMISSION_DISPATCH_STATES = [
  "intent_recorded",
  "succeeded",
  "failed",
  "unknown",
] as const;
export type CourseSubmissionDispatchState =
  (typeof COURSE_SUBMISSION_DISPATCH_STATES)[number];

export interface CourseSubmissionAcknowledgment {
  readonly remote_submission_id: string;
  readonly attempt: number;
  readonly attachment_set_digest?: string | undefined;
}

export interface CourseSubmissionDispatch {
  readonly dispatch_id: string;
  readonly revision: number;
  readonly plan_id: string;
  readonly plan_revision: number;
  readonly mode: CourseSubmissionMode;
  readonly account_id: string;
  readonly remote_course_id: string;
  readonly remote_assignment_id: string;
  readonly plan_digest: string;
  readonly approval_expires_at: string;
  /** 仅重交派发存在：派发时确认要替代的远端提交。 */
  readonly supersedes?: CourseSubmissionBaseline | undefined;
  readonly files: readonly CourseSubmissionFile[];
  readonly state: CourseSubmissionDispatchState;
  readonly remote_submission_id?: string | undefined;
  readonly attempt?: number | undefined;
  readonly workflow_state?: string | undefined;
  readonly submitted_at?: string | undefined;
  readonly error_code?: ErrorCode | undefined;
  readonly recorded_at: string;
  readonly updated_at: string;
  readonly settled_at?: string | undefined;
}
