/**
 * E1-d-11：行动结果安全通知参数的纯构造。
 *
 * 结果通知只允许携带台账类型、不透明动作引用、执行/核验状态和
 * “是否需要关注”布尔值。这里集中构造该参数对象并计算关注规则，
 * 不读取存储、不接触通知通道、不生成深链，也不改变 Delivery/outbox
 * 的写入时机。
 *
 * 本切片只切换邮件行动（`email_action`）的用例；社交结果通知仍由
 * `queueSocialActionNotification` 内联构造，课程不产生结果通知。
 */

import type {
  ActionResultTemplateArgs,
  ActionExecutionState,
  ActionNotificationLedger,
  ActionVerificationState,
} from "../contracts/action.js";

/** 安全通知参数的全部输入；调用方负责提供已脱敏的动作引用。 */
export interface ActionResultNoticeInput {
  readonly ledger: ActionNotificationLedger;
  readonly action_ref: string;
  readonly execution_state: ActionExecutionState;
  readonly verification: ActionVerificationState;
}

/**
 * 未知/失败，或成功但核验为不一致/未核验/不确定时需要关注。
 *
 * 与既有 `actionNeedsAttention` 的真值表一致；`verification` 允许缺省，
 * 供无回执的调用方复用同一规则。
 */
export function noticeNeedsAttention(
  executionState: ActionExecutionState,
  verification: ActionVerificationState | undefined,
): boolean {
  if (executionState === "unknown" || executionState === "failed") {
    return true;
  }
  return (
    verification === "mismatch" ||
    verification === "unverified" ||
    verification === "inconclusive"
  );
}

/** 只输出五个固定字段；调用方不能借扩展对象夹带载荷或收件人。 */
export function buildActionResultArgs(
  input: ActionResultNoticeInput,
): ActionResultTemplateArgs {
  return {
    ledger: input.ledger,
    action_ref: input.action_ref,
    execution_state: input.execution_state,
    verification: input.verification,
    needs_attention: noticeNeedsAttention(
      input.execution_state,
      input.verification,
    ),
  };
}
