/**
 * E1-d-19：课程上传/提交批准与期限绑定的纯检查。
 *
 * 只比较传入的计划与批准值并抛出既有稳定错误码；不读取存储、不消费批准、
 * 不写状态。账户绑定、能力门、计划自洽、远端作业/提交复核与摘要重算仍由
 * CourseUploadDispatchService / CourseSubmissionDispatchService 负责。
 *
 * 两个用例的绑定字段不同：上传批准同时绑定文件快照摘要，提交批准只绑定
 * 计划摘要；因此分别保留检查函数，避免一个用例的字段被另一个用例忽略。
 * 返回已校验的批准记录，调用方无需再次窄化即可读取期限。
 *
 * E1-d-29 起，两类批准还必须绑定当前 host 外部写安全策略版本；缺少版本
 * 按旧批准拒绝，版本不同返回 `approval_invalidated`，都需要重新批准。
 */

import { EMBEDDED_APPROVAL_POLICY_VERSION } from "../contracts/action.js";
import type {
  CourseSubmissionApproval,
  CourseSubmissionPlan,
  CourseUploadApproval,
  CourseUploadPlan,
} from "../contracts/course.js";
import type { ObjectRef } from "../contracts/common.js";
import { AppError } from "../contracts/errors.js";
import {
  assertEmbeddedApprovalApprover,
  assertEmbeddedApprovalMatchesAccount,
  assertEmbeddedApprovalPolicyVersion,
  assertRaisedEmbeddedApproval,
} from "./embeddedApprovalBinding.js";

/** 单文件的旧手机批准没有序号；它只能用于原计划的唯一文件。 */
export function courseUploadApprovalMatchesFile(plan: CourseUploadPlan, fileIndex: number): boolean {
  return plan.approval !== undefined &&
    (plan.approval.file_index ?? (plan.files.length === 1 ? 0 : undefined)) === fileIndex;
}

/** 未批准或缺批准记录时拒绝；返回已通过结构、批准人及文件绑定的批准记录。 */
export function assertCourseUploadApprovalBinding(
  plan: CourseUploadPlan,
  actor: { readonly actor_id: string; readonly surface: string },
  fileIndex?: number,
): CourseUploadApproval {
  if (plan.state !== "approved" || plan.approval === undefined) {
    throw new AppError("precondition_failed", "上传计划尚未批准");
  }
  if (
    plan.approval.plan_revision !== plan.revision - 1 ||
    plan.approval.plan_digest !== plan.plan_digest ||
    plan.approval.snapshot_digest !== plan.snapshot_digest
  ) {
    throw new AppError("stale_approval", "批准与当前计划不一致");
  }
  const raised = assertRaisedEmbeddedApproval(plan.approval);
  assertEmbeddedApprovalApprover(raised, actor);
  assertEmbeddedApprovalPolicyVersion(raised, EMBEDDED_APPROVAL_POLICY_VERSION);
  if (actor.surface === "paired_device" &&
      (fileIndex === undefined || !courseUploadApprovalMatchesFile(plan, fileIndex))) {
    throw new AppError("stale_approval", "批准与本次上传文件不一致");
  }
  return plan.approval;
}

/** 与上传相同，但提交批准不携带文件快照摘要。 */
export function assertCourseSubmissionApprovalBinding(
  plan: CourseSubmissionPlan,
  actor: { readonly actor_id: string; readonly surface: string },
): CourseSubmissionApproval {
  if (plan.state !== "approved" || plan.approval === undefined) {
    throw new AppError("precondition_failed", "提交计划尚未批准");
  }
  if (
    plan.approval.plan_revision !== plan.revision - 1 ||
    plan.approval.plan_digest !== plan.plan_digest
  ) {
    throw new AppError("stale_approval", "批准与当前计划不一致");
  }
  const raised = assertRaisedEmbeddedApproval(plan.approval);
  assertEmbeddedApprovalApprover(raised, actor);
  assertEmbeddedApprovalPolicyVersion(raised, EMBEDDED_APPROVAL_POLICY_VERSION);
  return plan.approval;
}

/**
 * 账户主体与同意版本比较必须在读取当前账户之后执行；课程计划不保存
 * 账户主体快照，因此直接与账户台账比较。缺少提升字段仍按旧批准拒绝。
 */
export function assertCourseApprovalAccountBinding(
  approval: CourseUploadApproval | CourseSubmissionApproval,
  account: {
    readonly subject_ref: ObjectRef;
    readonly consent_version: number;
  },
): void {
  const raised = assertRaisedEmbeddedApproval(approval);
  assertEmbeddedApprovalMatchesAccount(raised, account);
}

export type CourseApprovalSubject = "上传" | "提交";

/**
 * 期限边界保持既有语义：`now >= expires_at` 即过期；无法解析的期限或时钟
 * 也按过期处理，失败关闭。派发前与写意图前各调用一次，不延长期限。
 */
export function assertCourseApprovalUnexpired(
  expiresAt: string,
  now: string,
  subject: CourseApprovalSubject,
): void {
  const expires = Date.parse(expiresAt);
  if (
    Number.isNaN(expires) ||
    Number.isNaN(Date.parse(now)) ||
    expires <= Date.parse(now)
  ) {
    throw new AppError("approval_expired", `${subject}批准已过期，请重新批准`);
  }
}
