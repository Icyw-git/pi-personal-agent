/**
 * 消息发送结果分类：纯映射，不调用连接器、不读写存储、不通知。
 *
 * 分类规则与邮件/社交派发一致：accepted 落 `succeeded` 并采用核验结果；
 * rejected 落 `failed` 并保留连接器稳定错误码；unknown 落
 * `unknown + inconclusive`。rejected/unknown 不读取传入的核验结果，
 * unknown 不记录远端消息 id。核验缺失时按“已发送、未核验”处理，
 * 不把缺少回执当作失败。
 */

import type { ActionVerificationState } from "../contracts/action.js";
import type { ErrorCode } from "../contracts/errors.js";
import type { MessageSendPlanState } from "../contracts/message.js";

export interface MessageDispatchSendOutcome {
  readonly kind: "accepted" | "rejected" | "unknown";
  readonly code: ErrorCode;
  readonly remoteMessageId?: string | undefined;
}

export interface MessageDispatchVerificationOutcome {
  readonly verification: ActionVerificationState;
  readonly code: string;
  readonly remoteMessageId?: string | undefined;
}

export type MessageDispatchFinalState = Extract<
  MessageSendPlanState,
  "succeeded" | "failed" | "unknown"
>;

export interface ClassifiedMessageDispatchResult {
  readonly nextState: MessageDispatchFinalState;
  readonly executionCode: string;
  readonly verification: ActionVerificationState;
  readonly remoteMessageId?: string | undefined;
}

/**
 * 只依据派发结果与（accepted 时的）核验结果决定终态。
 *
 * 发送回执携带的消息 id 不可被核验观察值覆盖；没有回执 id 时只采用
 * verified 的观察值。身份冲突不因正文相同而成为已核验。
 */
export function classifyMessageDispatchResult(
  send: MessageDispatchSendOutcome,
  verification: MessageDispatchVerificationOutcome | undefined,
): ClassifiedMessageDispatchResult {
  if (send.kind === "accepted") {
    const identityMismatch = send.remoteMessageId !== undefined &&
      verification?.remoteMessageId !== undefined &&
      send.remoteMessageId !== verification.remoteMessageId;
    const remoteMessageId = send.remoteMessageId ??
      (verification?.verification === "verified" ? verification.remoteMessageId : undefined);
    return {
      nextState: "succeeded",
      executionCode: identityMismatch ? "verification_mismatch" : verification?.code ?? "verification_unavailable",
      verification: identityMismatch ? "mismatch" : verification?.verification ?? "unverified",
      ...(remoteMessageId === undefined ? {} : { remoteMessageId }),
    };
  }
  if (send.kind === "rejected") {
    return {
      nextState: "failed",
      executionCode: send.code,
      verification: "pending",
    };
  }
  return {
    nextState: "unknown",
    executionCode: send.code,
    verification: "inconclusive",
  };
}
