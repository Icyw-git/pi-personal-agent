/**
 * E1-d-15：社交互动批准绑定的纯检查。
 *
 * 只比较调用方传入的计划与批准值并抛出既有稳定错误码；不读取存储、
 * 不消费批准、不写状态。期限检查、账户可用性与当前摘要重算仍由
 * SocialReactService 在事务内负责。E1-d-26 起，已带 `consumed_at` 的
 * 批准在绑定阶段即以 `approval_consumed` 拒绝，消费写入仍由服务在
 * 派发意图事务内完成。
 *
 * E1-d-27 起，批准还必须携带批准人、账户主体与同意版本，并与派发
 * actor 和计划快照一致；缺少这些字段的旧批准返回 `stale_approval`，
 * 需要用户重新批准。E1-d-28 起，nonce 引用由服务在派发前核验；本模块
 * 仍只比较传入值。E1-d-29 起，批准还必须绑定当前 host 外部写安全策略
 * 版本；缺少版本按旧批准拒绝，版本不同返回 `approval_invalidated`。
 */

import { EMBEDDED_APPROVAL_POLICY_VERSION } from "../contracts/action.js";
import type {
  SocialReactApproval,
  SocialReactPlan,
} from "../contracts/social.js";
import { AppError } from "../contracts/errors.js";
import { assertApprovalNotConsumed } from "./approvalConsumption.js";
import {
  assertEmbeddedApprovalApprover,
  assertEmbeddedApprovalMatchesPlan,
  assertEmbeddedApprovalPolicyVersion,
  assertEmbeddedApprovalUnexpired,
  assertRaisedEmbeddedApproval,
} from "./embeddedApprovalBinding.js";

/** 绑定检查所需的计划字段子集；与完整 SocialReactPlan 结构兼容。 */
export interface SocialApprovalPlanBinding {
  readonly revision: number;
  readonly state: SocialReactPlan["state"];
  readonly payload_digest: string;
  readonly account_subject_ref: SocialReactPlan["account_subject_ref"];
  readonly consent_version: SocialReactPlan["consent_version"];
  readonly approval?: SocialReactPlan["approval"];
}

/**
 * 终态计划拒绝再次派发；未批准缺少批准记录拒绝；已消费批准拒绝重复使用；
 * 批准 revision 必须恰为当前计划的前一版且摘要等于计划摘要；随后要求
 * 批准人、账户主体与同意版本与当前 actor/计划一致。
 */
export function assertSocialApprovalBinding(
  plan: SocialApprovalPlanBinding,
  actor: { readonly actor_id: string; readonly surface: string },
): SocialReactApproval {
  if (
    plan.state === "succeeded" ||
    plan.state === "failed" ||
    plan.state === "unknown"
  ) {
    throw new AppError("action_already_dispatched");
  }
  if (plan.state !== "approved" || plan.approval === undefined) {
    throw new AppError("precondition_failed", "互动计划尚未批准");
  }
  assertApprovalNotConsumed(plan.approval);
  if (
    plan.approval.plan_revision + 1 !== plan.revision ||
    plan.approval.payload_digest !== plan.payload_digest
  ) {
    throw new AppError("stale_approval");
  }
  const raised = assertRaisedEmbeddedApproval(plan.approval);
  assertEmbeddedApprovalApprover(raised, actor);
  assertEmbeddedApprovalMatchesPlan(raised, plan);
  assertEmbeddedApprovalPolicyVersion(raised, EMBEDDED_APPROVAL_POLICY_VERSION);
  return plan.approval;
}

/**
 * E1-d-27：social 批准自身期限。旧批准缺少 `expires_at` 时按旧批准拒绝；
 * 期限比较沿用 `now >= expires_at` 失败关闭语义。
 */
export function assertSocialApprovalUnexpired(
  approval: SocialReactApproval,
  now: string,
): void {
  if (approval.expires_at === undefined) {
    throw new AppError("stale_approval", "批准缺少期限，请重新批准");
  }
  assertEmbeddedApprovalUnexpired(approval.expires_at, now);
}
