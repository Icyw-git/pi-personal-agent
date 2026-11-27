/**
 * E1-d-20 / E1-d-21：课程派发 intent-before-call 的纯检查。
 *
 * 外部写只允许在派发意图已提交之后发起。调用连接器前，刚回读的派发记录
 * （`intent_recorded`）必须仍与计划快照一致：
 * - 上传：计划处于 `approved`，同计划、同 revision、同账户/课程/作业，
 *   计划摘要、文件快照摘要、批准期限与有序文件序号对应的文件快照不变；
 * - 提交：除上述绑定外，模式、覆盖关系（基线 id/状态/attempt/时间）与
 *   有序远端文件引用也必须与计划一致。
 *
 * 这里只比较传入值并抛出既有错误码，不读取存储、不消费批准、不写状态，
 * 也不改变超时、重试或结算规则。检查失败时意图已提交，调用方应保留
 * `intent_recorded` 记录供核对，而不是自动重发。
 */

import type {
  CourseFileSnapshot,
  CourseSubmissionBaseline,
  CourseSubmissionDispatch,
  CourseSubmissionFile,
  CourseSubmissionPlan,
  CourseUploadDispatch,
  CourseUploadPlan,
} from "../contracts/course.js";
import { AppError } from "../contracts/errors.js";
import { sameSubmissionBaseline } from "./courseSubmissionBaseline.js";

function sameFile(
  left: CourseFileSnapshot,
  right: CourseFileSnapshot,
): boolean {
  return (
    left.name === right.name &&
    left.byte_length === right.byte_length &&
    left.digest_sha256 === right.digest_sha256
  );
}

/** 上传意图与计划快照不一致时拒绝调用连接器。 */
export function assertCourseUploadIntentRecordedBeforeCall(
  plan: CourseUploadPlan,
  dispatch: CourseUploadDispatch,
): void {
  const expectedFile = plan.files[dispatch.file_index];
  if (
    plan.state !== "approved" ||
    plan.approval === undefined ||
    dispatch.state !== "intent_recorded" ||
    dispatch.plan_id !== plan.plan_id ||
    dispatch.plan_revision !== plan.revision ||
    dispatch.account_id !== plan.account_id ||
    dispatch.remote_course_id !== plan.remote_course_id ||
    dispatch.remote_assignment_id !== plan.remote_assignment_id ||
    dispatch.plan_digest !== plan.plan_digest ||
    dispatch.snapshot_digest !== plan.snapshot_digest ||
    dispatch.approval_expires_at !== plan.approval.expires_at ||
    expectedFile === undefined ||
    !sameFile(dispatch.file, expectedFile)
  ) {
    throw new AppError("precondition_failed", "上传派发意图与计划不一致");
  }
}

function sameSubmissionFile(
  left: CourseSubmissionFile,
  right: CourseSubmissionFile,
): boolean {
  return (
    left.dispatch_id === right.dispatch_id &&
    left.remote_file_id === right.remote_file_id &&
    sameFile(left.file, right.file)
  );
}

function sameSupersedes(
  expected: CourseSubmissionBaseline | undefined,
  recorded: CourseSubmissionBaseline | undefined,
): boolean {
  if (expected === undefined) {
    return recorded === undefined;
  }
  return recorded !== undefined && sameSubmissionBaseline(expected, recorded);
}

/** 提交/重交意图与计划快照不一致时拒绝调用连接器。 */
export function assertCourseSubmissionIntentRecordedBeforeCall(
  plan: CourseSubmissionPlan,
  dispatch: CourseSubmissionDispatch,
): void {
  const filesMatch =
    dispatch.files.length === plan.files.length &&
    plan.files.every((expected, index) => {
      const recorded = dispatch.files[index];
      return recorded !== undefined && sameSubmissionFile(expected, recorded);
    });
  if (
    plan.state !== "approved" ||
    plan.approval === undefined ||
    dispatch.state !== "intent_recorded" ||
    dispatch.plan_id !== plan.plan_id ||
    dispatch.plan_revision !== plan.revision ||
    dispatch.mode !== plan.mode ||
    dispatch.account_id !== plan.account_id ||
    dispatch.remote_course_id !== plan.remote_course_id ||
    dispatch.remote_assignment_id !== plan.remote_assignment_id ||
    dispatch.plan_digest !== plan.plan_digest ||
    dispatch.approval_expires_at !== plan.approval.expires_at ||
    !sameSupersedes(plan.supersedes, dispatch.supersedes) ||
    !filesMatch
  ) {
    throw new AppError("precondition_failed", "提交派发意图与计划不一致");
  }
}
