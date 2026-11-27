/**
 * E1-d-12：intent-before-call 的纯检查。
 *
 * 外部写只允许在派发意图已提交之后发起。调用连接器前，已落盘的
 * `DispatchIntent` 必须仍与当前计划快照一致：同一计划、同一操作、
 * 账户/对象版本与载荷摘要引用不变，计划确实处于 `dispatch_intent`，
 * 且意图记录的 revision 正好是计划 revision 的前一版。
 *
 * 这里只比较传入值并抛出既有错误码，不读取存储、不消费批准、不写状态，
 * 也不改变超时、重试或 reconcile 规则。检查失败时调用方应在已提交的
 * intent 上走恢复/核对，而不是自动重发或换通道。
 */

import type { ActionPlan, DispatchIntent } from "../contracts/action.js";
import { AppError } from "../contracts/errors.js";
import { objectRefsEqual } from "./approvalBinding.js";

/** 意图与计划快照不一致时拒绝调用连接器。 */
export function assertIntentRecordedBeforeCall(
  plan: ActionPlan,
  intent: DispatchIntent,
): void {
  if (
    plan.execution_state !== "dispatch_intent" ||
    intent.plan_id !== plan.plan_id ||
    intent.plan_revision + 1 !== plan.revision ||
    intent.operation_id !== plan.operation_id ||
    intent.account_id !== plan.account_id ||
    intent.object_version !== plan.object_version ||
    !objectRefsEqual(intent.payload_digest_ref, plan.payload_digest_ref)
  ) {
    throw new AppError("precondition_failed", "派发意图与计划不一致");
  }
}
