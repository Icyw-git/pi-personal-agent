/**
 * 社交互动派发结果分类：纯映射，不调用连接器、不读写存储、不通知。
 *
 * 分类规则与邮件派发一致：accepted 落 `succeeded` 并采用核验结果；
 * rejected 落 `failed` 并保留连接器稳定错误码；unknown 落 `unknown + inconclusive`。
 * rejected/unknown 不读取传入的核验结果，unknown 不记录观察状态或远端版本。
 * 核验缺失时按“已操作、未核验”处理，不把缺少回执当作失败。
 */

import type { ActionVerificationState } from "../contracts/action.js";
import type { ErrorCode } from "../contracts/errors.js";
import type {
  SocialReactionState,
  SocialReactPlanState,
} from "../contracts/social.js";

export interface SocialDispatchSendOutcome {
  readonly kind: "accepted" | "rejected" | "unknown";
  readonly code: ErrorCode;
  readonly remoteObjectVersion?: string | undefined;
}

export interface SocialDispatchVerificationOutcome {
  readonly verification: ActionVerificationState;
  readonly code: string;
  readonly observedState?: SocialReactionState | undefined;
  readonly remoteObjectVersion?: string | undefined;
}

export type SocialDispatchFinalState = Extract<
  SocialReactPlanState,
  "succeeded" | "failed" | "unknown"
>;

export interface ClassifiedSocialDispatchResult {
  readonly nextState: SocialDispatchFinalState;
  readonly executionCode: string;
  readonly verification: ActionVerificationState;
  readonly observedState?: SocialReactionState | undefined;
  readonly remoteObjectVersion?: string | undefined;
}

/**
 * 只依据派发结果与（accepted 时的）核验结果决定终态。
 *
 * 远程对象版本优先取核验观察值，缺失时回退到发送回执携带的版本；
 * 两者都没有则不写该字段，避免用计划目标版本冒充远端观察。
 */
export function classifySocialDispatchResult(
  send: SocialDispatchSendOutcome,
  verification: SocialDispatchVerificationOutcome | undefined,
): ClassifiedSocialDispatchResult {
  if (send.kind === "accepted") {
    const remoteObjectVersion =
      verification?.remoteObjectVersion ?? send.remoteObjectVersion;
    return {
      nextState: "succeeded",
      executionCode: verification?.code ?? "verification_unavailable",
      verification: verification?.verification ?? "unverified",
      ...(verification?.observedState === undefined
        ? {}
        : { observedState: verification.observedState }),
      ...(remoteObjectVersion === undefined ? {} : { remoteObjectVersion }),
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
