/**
 * E1-d-9：邮件批准绑定的纯检查。
 *
 * 这些函数只比较调用方传入的值并抛出既有稳定错误码，不读取存储、
 * 不消费 nonce、不写状态。派发仍由 ActionService 在单一事务内负责
 * 账户、前提、载荷、设备状态与副作用；这里只固定“批准是否仍绑定
 * 当前计划”的共享规则，供派发前置检查与只读投影复用。
 *
 * 本模块没有改变批准规则，也没有把 social/课程简化批准提升为同等
 * 绑定；它们仍由各自服务检查。
 */

import type {
  ActionApproval,
  ActionPlan,
  ApprovalState,
} from "../contracts/action.js";
import type { ObjectRef } from "../contracts/common.js";
import { AppError } from "../contracts/errors.js";

/** 批准绑定的计划字段子集；与完整 ActionPlan 结构兼容。 */
export interface ApprovalPlanBinding {
  readonly revision: number;
  readonly canonicalization_version: ActionPlan["canonicalization_version"];
  readonly policy_version: number;
  readonly consent_version: number;
  readonly account_subject_ref: ObjectRef;
  readonly payload_digest_ref: ObjectRef;
}

/** 批准人比对所需的 actor 子集。 */
export interface ApprovalActorBinding {
  readonly actor_id: string;
  readonly surface: "local_workbench" | "paired_device";
}

export function objectRefsEqual(left: ObjectRef, right: ObjectRef): boolean {
  return (
    left.object_id === right.object_id &&
    left.object_revision === right.object_revision
  );
}

/** 已消费、失效与过期分别映射到既有错误码；`issued` 继续后续检查。 */
export function assertApprovalUsableState(state: ApprovalState): void {
  if (state === "consumed") {
    throw new AppError("approval_consumed");
  }
  if (state === "invalidated") {
    throw new AppError("approval_invalidated");
  }
  if (state === "expired") {
    throw new AppError("approval_expired");
  }
}

/**
 * 批准写入时计划进入 approved 并自增一次 revision；规范化、策略、
 * 同意、账户主体与载荷摘要任一不一致都视为旧批准。
 */
export function assertApprovalMatchesPlan(
  approval: ActionApproval,
  plan: ApprovalPlanBinding,
): void {
  if (
    approval.plan_revision + 1 !== plan.revision ||
    approval.canonicalization_version !== plan.canonicalization_version ||
    approval.policy_version !== plan.policy_version ||
    approval.consent_version !== plan.consent_version ||
    !objectRefsEqual(approval.account_subject_ref, plan.account_subject_ref) ||
    !objectRefsEqual(approval.payload_digest_ref, plan.payload_digest_ref)
  ) {
    throw new AppError("stale_approval");
  }
}

/** 批准人必须与当前 actor 的 id 和 surface 同时一致。 */
export function assertApprovalApprovedBy(
  approval: ActionApproval,
  actor: ApprovalActorBinding,
): void {
  if (
    approval.approver.actor_id !== actor.actor_id ||
    approval.approver.surface !== actor.surface
  ) {
    throw new AppError("actor_mismatch");
  }
}

/** 期限边界沿用派发语义：`now >= expires_at` 即过期。 */
export function assertApprovalUnexpired(
  approval: ActionApproval,
  now: string,
): void {
  if (Date.parse(now) >= Date.parse(approval.expires_at)) {
    throw new AppError("approval_expired");
  }
}

/** nonce 必须是计划批准时签发的同一值，且只在当前事务内比较。 */
export function assertApprovalNonceMatches(
  nonce: string,
  expectedNonce: string,
): void {
  if (nonce !== expectedNonce) {
    throw new AppError("approval_invalidated", "挑战绑定不匹配");
  }
}

/** 批准引用的摘要对象内容必须等于当前计划的最终摘要。 */
export function assertApprovalDigestMatches(
  approvalDigest: string,
  planDigest: string,
): void {
  if (approvalDigest !== planDigest) {
    throw new AppError("stale_approval");
  }
}
