/**
 * NEXT-11：消息发送批准绑定的纯检查。
 *
 * 只比较调用方传入的计划与批准值并抛出既有稳定错误码；不读取存储、
 * 不消费批准、不写状态。期限检查、账户可用性与当前摘要重算仍由
 * MessageSendService 在事务内负责。已带 `consumed_at` 的批准在绑定阶段
 * 即以 `approval_consumed` 拒绝，消费写入仍由服务在派发意图事务内完成。
 *
 * 缺少批准人、账户主体、同意版本、策略版本或 nonce 引用的旧批准一律
 * 失败关闭；派发只接受与当前 actor、计划快照和 host 策略一致的批准。
 */

import { EMBEDDED_APPROVAL_POLICY_VERSION } from "../contracts/action.js";
import type {
  MessageSendApproval,
  MessageSendPlan,
} from "../contracts/message.js";
import { AppError } from "../contracts/errors.js";
import { assertApprovalNotConsumed } from "./approvalConsumption.js";
import {
  assertEmbeddedApprovalApprover,
  assertEmbeddedApprovalMatchesPlan,
  assertEmbeddedApprovalPolicyVersion,
  assertEmbeddedApprovalUnexpired,
  assertRaisedEmbeddedApproval,
} from "./embeddedApprovalBinding.js";

/** 绑定检查所需的计划字段子集；与完整 MessageSendPlan 结构兼容。 */
export interface MessageApprovalPlanBinding {
  readonly revision: number;
  readonly state: MessageSendPlan["state"];
  readonly payload_digest: string;
  readonly account_subject_ref: MessageSendPlan["account_subject_ref"];
  readonly consent_version: MessageSendPlan["consent_version"];
  readonly approval?: MessageSendPlan["approval"];
}

/**
 * 终态计划拒绝再次派发；未批准缺少批准记录拒绝；已消费批准拒绝重复使用；
 * 批准 revision 必须恰为当前计划的前一版且摘要等于计划摘要；随后要求
 * 批准人、账户主体与同意版本与当前 actor/计划一致。
 */
export function assertMessageApprovalBinding(
  plan: MessageApprovalPlanBinding,
  actor: { readonly actor_id: string; readonly surface: string },
): MessageSendApproval {
  if (
    plan.state === "succeeded" ||
    plan.state === "failed" ||
    plan.state === "unknown"
  ) {
    throw new AppError("action_already_dispatched");
  }
  if (plan.state !== "approved" || plan.approval === undefined) {
    throw new AppError("precondition_failed", "消息计划尚未批准");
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

/** 批准自身期限；旧批准缺少 `expires_at` 时按旧批准拒绝。 */
export function assertMessageApprovalUnexpired(
  approval: MessageSendApproval,
  now: string,
): void {
  if (approval.expires_at === undefined) {
    throw new AppError("stale_approval", "批准缺少期限，请重新批准");
  }
  assertEmbeddedApprovalUnexpired(approval.expires_at, now);
}
