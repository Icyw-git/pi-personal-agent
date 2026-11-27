/**
 * NEXT-11：消息派发 intent-before-call 的纯检查。
 *
 * 外部写只允许在派发意图已提交之后发起。调用连接器前，刚写入的
 * `MessageSendDispatch`（`dispatching`）必须仍与派发计划快照一致：
 * 计划处于 `approved`，同计划、同 revision、同操作、同账户，载荷摘要、
 * 目标会话与载荷对象引用不变。
 *
 * 这里只比较传入值并抛出既有错误码，不读取存储、不消费批准、不写状态，
 * 也不改变超时、重试或 reconcile 规则。检查失败时意图已提交，调用方应沿
 * `dispatching → unknown → 只读核对` 路径处理，而不是自动重发。
 */

import type {
  MessageSendDispatch,
  MessageSendPlan,
} from "../contracts/message.js";
import { AppError } from "../contracts/errors.js";

/** 意图与计划快照不一致时拒绝调用连接器。 */
export function assertMessageIntentRecordedBeforeCall(
  plan: MessageSendPlan,
  dispatch: MessageSendDispatch,
): void {
  if (
    plan.state !== "approved" ||
    dispatch.state !== "dispatching" ||
    dispatch.plan_id !== plan.plan_id ||
    dispatch.plan_revision !== plan.revision ||
    dispatch.operation_id !== plan.operation_id ||
    dispatch.account_id !== plan.account_id ||
    dispatch.payload_digest !== plan.payload_digest ||
    dispatch.payload_ref.object_id !== plan.payload_ref.object_id ||
    dispatch.payload_ref.object_revision !==
      plan.payload_ref.object_revision ||
    dispatch.target.conversation_kind !== plan.target.conversation_kind ||
    dispatch.target.conversation_id !== plan.target.conversation_id ||
    dispatch.target.conversation_version !==
      plan.target.conversation_version
  ) {
    throw new AppError("precondition_failed", "消息派发意图与计划不一致");
  }
}
