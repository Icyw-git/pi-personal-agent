/**
 * 课程提交的纯绑定与引用解析。
 *
 * 提交计划只能引用同一账户、课程、作业下已经成功上传的文件；文件引用与
 * 远端提交基线一起进入计划摘要。这里不读文件、不访问网络、不写存储记录，
 * 只做校验与规范化。
 */

import {
  DEFAULT_COURSE_FILE_LIMITS,
  type CourseAssignmentSnapshot,
  type CourseFileSnapshot,
  type CourseSubmissionBaseline,
  type CourseSubmissionFile,
  type CourseSubmissionMode,
  type CourseSubmissionPlan,
  type CourseUploadDispatch,
} from "../contracts/course.js";
import { AppError } from "../contracts/errors.js";
import { makeCourseUploadDispatchId, makeSubmissionPlanId } from "../contracts/ids.js";
import {
  assertCourseApprovalAccountBinding,
  assertCourseApprovalUnexpired,
  assertCourseSubmissionApprovalBinding,
} from "../domain/courseApprovalBinding.js";
import type { DomainTransaction } from "../ports/domainStore.js";
import type { SubmissionSummary } from "../ports/courseReadConnector.js";
import { assertIssuedEmbeddedApprovalNonce } from "./approvalNonce.js";
import { digestParts, type ActionActor } from "./support.js";

const CONTROL_CHARACTER_PATTERN = /[\u0000-\u001f\u007f]/u;

export function isSafeRemoteId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length >= 1 &&
    value.length <= 256 &&
    !CONTROL_CHARACTER_PATTERN.test(value)
  );
}

/**
 * 本切片的首次提交只接受尚未提交的作业；已有任何提交都视为重交，必须走
 * 重交计划并显式声明覆盖关系。`submitted_at` 与状态同时检查，避免平台字段
 * 不一致时误判。
 */
export function assertSubmissionOpen(submission: SubmissionSummary): void {
  if (
    submission.workflow_state !== "unsubmitted" ||
    submission.submitted_at !== undefined
  ) {
    throw new AppError("precondition_failed", "已有提交，重交需单独授权");
  }
}

/**
 * 重交目标必须已经提交，且与计划声明的覆盖关系（id + attempt）完全一致。
 *
 * 只凭“远端当前有提交”不能推断覆盖哪一次提交；声明与观测不一致时整体拒绝，
 * 由用户重新生成重交计划。
 */
export function assertResubmitTarget(
  submission: SubmissionSummary,
  supersedes: CourseSubmissionBaseline,
): void {
  if (
    supersedes.attempt === undefined ||
    supersedes.submitted_at === undefined ||
    supersedes.workflow_state === "unsubmitted"
  ) {
    throw new AppError("precondition_failed", "覆盖关系声明不完整");
  }
  if (
    submission.workflow_state === "unsubmitted" ||
    submission.submitted_at === undefined ||
    submission.remote_submission_id !== supersedes.remote_submission_id ||
    submission.attempt !== supersedes.attempt
  ) {
    throw new AppError("precondition_failed", "被覆盖的提交已变化，请重交前重新确认");
  }
}

/**
 * 重交成功的读回判据：attempt 必须严格增加，且出现新的提交时间。
 * 仅看到“已提交”不足以证明本次重交生效。
 */
export function isNewSubmissionAttempt(
  submission: SubmissionSummary,
  supersedes: CourseSubmissionBaseline,
): boolean {
  return (
    submission.workflow_state !== "unsubmitted" &&
    submission.submitted_at !== undefined &&
    submission.attempt !== undefined &&
    supersedes.attempt !== undefined &&
    submission.attempt > supersedes.attempt &&
    Date.parse(submission.submitted_at) > Date.parse(supersedes.submitted_at ?? "")
  );
}

export function toSubmissionBaseline(
  submission: SubmissionSummary,
): CourseSubmissionBaseline {
  return {
    remote_submission_id: submission.remote_submission_id,
    workflow_state: submission.workflow_state,
    ...(submission.attempt === undefined ? {} : { attempt: submission.attempt }),
    ...(submission.submitted_at === undefined
      ? {}
      : { submitted_at: submission.submitted_at }),
  };
}

export { sameSubmissionBaseline } from "../domain/courseSubmissionBaseline.js";

/** 上传派发必须成功且带远端文件 id，才能被提交计划引用。 */
export function toSubmissionFile(
  dispatch: CourseUploadDispatch,
): CourseSubmissionFile {
  if (dispatch.state !== "succeeded") {
    throw new AppError("precondition_failed", "引用的上传尚未成功");
  }
  if (!isSafeRemoteId(dispatch.remote_file_id)) {
    throw new AppError("precondition_failed", "上传记录缺少有效远端文件标识");
  }
  return {
    dispatch_id: dispatch.dispatch_id,
    remote_file_id: dispatch.remote_file_id,
    file: dispatch.file,
  };
}

export interface SubmissionFileBinding {
  readonly account_id: string;
  readonly remote_course_id: string;
  readonly remote_assignment_id: string;
}

/**
 * 按输入顺序解析上传派发并校验绑定；重复派发、重复远端文件、跨作业引用
 * 或未成功记录都整体拒绝。数量上限与上传计划一致。
 */
export function resolveSubmissionFiles(
  tx: DomainTransaction,
  dispatchIds: readonly string[],
  binding: SubmissionFileBinding,
): readonly CourseSubmissionFile[] {
  if (
    dispatchIds.length < 1 ||
    dispatchIds.length > DEFAULT_COURSE_FILE_LIMITS.max_files
  ) {
    throw new AppError("invalid_request", "提交文件数量超出允许范围");
  }
  const seenDispatchIds = new Set<string>();
  const seenRemoteFileIds = new Set<string>();
  const files: CourseSubmissionFile[] = [];
  for (const rawId of dispatchIds) {
    const dispatchId = makeCourseUploadDispatchId(rawId);
    if (seenDispatchIds.has(dispatchId)) {
      throw new AppError("invalid_request", "上传派发重复引用");
    }
    seenDispatchIds.add(dispatchId);
    const dispatch = tx.findCourseUploadDispatch(dispatchId);
    if (dispatch === undefined) {
      throw new AppError("precondition_failed", "引用的上传派发不存在");
    }
    if (
      dispatch.account_id !== binding.account_id ||
      dispatch.remote_course_id !== binding.remote_course_id ||
      dispatch.remote_assignment_id !== binding.remote_assignment_id
    ) {
      throw new AppError("precondition_failed", "上传派发与目标作业不匹配");
    }
    const file = toSubmissionFile(dispatch);
    if (seenRemoteFileIds.has(file.remote_file_id)) {
      throw new AppError("invalid_request", "远端文件重复引用");
    }
    seenRemoteFileIds.add(file.remote_file_id);
    files.push(file);
  }
  return files;
}

/** 批准与派发前确认每个引用仍是同一个成功上传，防止本地记录被改写。 */
export function assertSubmissionFilesCurrent(
  tx: DomainTransaction,
  files: readonly CourseSubmissionFile[],
): void {
  for (const file of files) {
    const dispatch = tx.findCourseUploadDispatch(
      makeCourseUploadDispatchId(file.dispatch_id),
    );
    if (
      dispatch === undefined ||
      dispatch.state !== "succeeded" ||
      dispatch.remote_file_id !== file.remote_file_id ||
      !sameFile(dispatch.file, file.file)
    ) {
      throw new AppError("precondition_failed", "引用的上传已变化，请重新计划");
    }
  }
}

function sameFile(left: CourseFileSnapshot, right: CourseFileSnapshot): boolean {
  return (
    left.name === right.name &&
    left.byte_length === right.byte_length &&
    left.digest_sha256 === right.digest_sha256
  );
}

export function computeSubmissionFilesDigest(
  files: readonly CourseSubmissionFile[],
): string {
  return digestParts(
    files.map((file) =>
      JSON.stringify([
        file.dispatch_id,
        file.remote_file_id,
        file.file.name,
        file.file.byte_length,
        file.file.digest_sha256,
      ]),
    ),
  );
}

/**
 * 提交计划摘要覆盖作业版本、当前提交基线与有序远端文件引用。
 *
 * 首次提交继续使用 `course.submit.v1` 字节格式，已批准的计划不因重交能力
 * 引入而失效；重交使用独立前缀并额外绑定被覆盖提交，两种计划不可能互相
 * 冒充。
 */
export function computeSubmissionPlanDigest(
  mode: CourseSubmissionMode,
  accountId: string,
  courseId: string,
  assignmentId: string,
  assignment: CourseAssignmentSnapshot,
  baseline: CourseSubmissionBaseline,
  supersedes: CourseSubmissionBaseline | undefined,
  files: readonly CourseSubmissionFile[],
): string {
  if (mode === "resubmit" && supersedes === undefined) {
    throw new AppError("internal_error", "重交计划缺少覆盖关系");
  }
  if (mode === "first_submission" && supersedes !== undefined) {
    throw new AppError("internal_error", "首次提交计划不应携带覆盖关系");
  }
  return digestParts([
    mode === "resubmit" ? "course.resubmit.v1" : "course.submit.v1",
    accountId,
    courseId,
    assignmentId,
    assignment.name,
    assignment.updated_at ?? "",
    assignment.unlock_at ?? "",
    assignment.lock_at ?? "",
    assignment.due_at ?? "",
    JSON.stringify(assignment.submission_types),
    JSON.stringify(assignment.allowed_extensions),
    assignment.published ? "published" : "unpublished",
    baseline.remote_submission_id,
    baseline.workflow_state,
    baseline.attempt === undefined ? "" : String(baseline.attempt),
    baseline.submitted_at ?? "",
    ...(supersedes === undefined
      ? []
      : [
          supersedes.remote_submission_id,
          supersedes.workflow_state,
          supersedes.attempt === undefined ? "" : String(supersedes.attempt),
          supersedes.submitted_at ?? "",
        ]),
    computeSubmissionFilesDigest(files),
  ]);
}

/** Shared by dispatch and the local acceptance preflight. No approval is consumed here. */
export function requireLocalSubmissionDispatch(
  tx: DomainTransaction,
  plan: CourseSubmissionPlan,
  actor: ActionActor,
  connectorId: string,
  now: string,
) {
  const approval = assertCourseSubmissionApprovalBinding(plan, actor);
  assertCourseApprovalUnexpired(approval.expires_at, now, "提交");
  assertIssuedEmbeddedApprovalNonce(tx, approval);
  if (plan.mode === "resubmit" && plan.supersedes === undefined) {
    throw new AppError("precondition_failed", "重交计划缺少覆盖关系");
  }
  if (computeSubmissionPlanDigest(
    plan.mode, plan.account_id, plan.remote_course_id, plan.remote_assignment_id,
    plan.assignment, plan.baseline, plan.supersedes, plan.files,
  ) !== plan.plan_digest) {
    throw new AppError("precondition_failed", "提交计划内容不一致");
  }
  const account = tx.findAccount(plan.account_id);
  if (account === undefined) throw new AppError("precondition_failed", "账户连接不存在");
  if (account.connector_id !== connectorId) {
    throw new AppError("precondition_failed", "提交计划与连接器不匹配");
  }
  if (tx.findCourseSubmissionDispatchByPlan(makeSubmissionPlanId(plan.plan_id)) !== undefined) {
    throw new AppError("action_already_dispatched", "该提交计划已经派发过");
  }
  assertCourseApprovalAccountBinding(approval, account);
  assertSubmissionFilesCurrent(tx, plan.files);
  return { approval, account };
}
