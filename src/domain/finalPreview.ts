/**
 * E1-d-31：最终预览的统一执行/核验/通知状态规则。
 *
 * 纯函数：不读存储、不调用连接器、不读时钟。各台账的状态名不同，
 * 这里只把它们映射到同一组“是否已开始派发、核验状态、通知状态”。
 * “已开始派发”不表示可以重试；未知或失败仍只能核对。
 */

import type {
  ActionNotificationState,
  ActionVerificationState,
} from "../contracts/action.js";
import type {
  FinalPreviewExecution,
  FinalPreviewKind,
} from "../contracts/finalPreview.js";

export interface FinalPreviewExecutionFacts {
  readonly kind: FinalPreviewKind;
  readonly planState: string;
  readonly dispatchState?: string | undefined;
  /** 邮件回执上的核验结果；没有回执时省略。 */
  readonly receiptVerification?: ActionVerificationState | undefined;
  /** social 派发记录上的核验结果；没有派发记录时省略。 */
  readonly dispatchVerification?: ActionVerificationState | undefined;
  readonly notification: ActionNotificationState | "not_applicable";
}

/** 邮件离开批准阶段即视为已开始；失败可能是调用前失败，但不再按未派发处理。 */
const EMAIL_STARTED_STATES: ReadonlySet<string> = new Set([
  "dispatch_intent",
  "dispatched",
  "succeeded",
  "failed",
  "unknown",
]);

/** social 计划进入终态时，即使派发记录缺失也不再视为未开始。 */
const SOCIAL_STARTED_STATES: ReadonlySet<string> = new Set([
  "succeeded",
  "failed",
  "unknown",
]);

const MESSAGE_STARTED_STATES: ReadonlySet<string> = new Set([
  "succeeded",
  "failed",
  "unknown",
]);

function dispatchStarted(facts: FinalPreviewExecutionFacts): boolean {
  if (facts.dispatchState !== undefined) {
    return true;
  }
  switch (facts.kind) {
    case "email":
      return EMAIL_STARTED_STATES.has(facts.planState);
    case "social":
      return SOCIAL_STARTED_STATES.has(facts.planState);
    case "message":
      return MESSAGE_STARTED_STATES.has(facts.planState);
    case "course_upload":
    case "course_submission":
      // 课程计划只有 prepared/approved/discarded；派发是否存在由派发记录决定。
      return false;
  }
}

/**
 * 核验状态优先级：回执 > 派发记录 > 状态推断。
 *
 * 已开始但没有任何核验结果时记 `inconclusive`，不把“没有回执”当成
 * `pending` 或 `verified`。课程台账没有独立核验记录，派发后同样记
 * `inconclusive`；成功只表示连接器调用与读回分类，不等于独立验证。
 */
function verificationOf(
  facts: FinalPreviewExecutionFacts,
  started: boolean,
): ActionVerificationState {
  if (facts.receiptVerification !== undefined) {
    return facts.receiptVerification;
  }
  if (facts.dispatchVerification !== undefined) {
    return facts.dispatchVerification;
  }
  if (started) {
    return "inconclusive";
  }
  return "pending";
}

export function summarizeFinalPreviewExecution(
  facts: FinalPreviewExecutionFacts,
): FinalPreviewExecution {
  const started = dispatchStarted(facts);
  return {
    plan_state: facts.planState,
    ...(facts.dispatchState === undefined
      ? {}
      : { dispatch_state: facts.dispatchState }),
    dispatch_started: started,
    verification: verificationOf(facts, started),
    notification: facts.notification,
  };
}
