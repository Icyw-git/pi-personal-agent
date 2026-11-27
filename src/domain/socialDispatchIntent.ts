/**
 * E1-d-16：社交派发 intent-before-call 的纯检查。
 *
 * 外部写只允许在派发意图已提交之后发起。调用连接器前，刚写入的
 * `SocialReactDispatch`（`dispatching`）必须仍与派发计划快照一致：
 * 计划处于 `approved`，同计划、同 revision、同操作、同账户，载荷摘要
 * 与目标/载荷快照不变。
 *
 * 这里只比较传入值并抛出既有错误码，不读取存储、不消费批准、不写状态，
 * 也不改变超时、重试或 reconcile 规则。检查失败时意图已提交，调用方应沿
 * 既有 `dispatching → unknown → 只读核对` 路径处理，而不是自动重发。
 */

import type {
  SocialReactDispatch,
  SocialReactPlan,
} from "../contracts/social.js";
import { AppError } from "../contracts/errors.js";

/** 意图与计划快照不一致时拒绝调用连接器。 */
export function assertSocialIntentRecordedBeforeCall(
  plan: SocialReactPlan,
  dispatch: SocialReactDispatch,
): void {
  if (
    plan.state !== "approved" ||
    dispatch.state !== "dispatching" ||
    dispatch.plan_id !== plan.plan_id ||
    dispatch.plan_revision !== plan.revision ||
    dispatch.operation_id !== plan.operation_id ||
    dispatch.account_id !== plan.account_id ||
    dispatch.payload_digest !== plan.payload_digest ||
    dispatch.target.object_kind !== plan.target.object_kind ||
    dispatch.target.object_id !== plan.target.object_id ||
    dispatch.target.object_version !== plan.target.object_version ||
    dispatch.payload.kind !== plan.payload.kind ||
    dispatch.payload.reaction !== plan.payload.reaction ||
    dispatch.payload.desired_state !== plan.payload.desired_state
  ) {
    throw new AppError("precondition_failed", "互动派发意图与计划不一致");
  }
}
