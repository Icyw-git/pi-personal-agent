/**
 * E1-d-10：邮件派发结果的纯分类。
 *
 * 连接器返回后，派发服务需要把“已接受 / 已拒绝 / 结果未知”与远程核验
 * 结果映射为回执状态、执行码、核验状态、活动类别和下次核对时间。
 * 这里只做该映射，不读取存储、不调用连接器、不消费 nonce、不写状态，
 * 也不改变“unknown 只能 reconcile 查询、不自动重发”的既有约束。
 *
 * 社交与课程派发仍由各自服务分类，没有切换到本模块。
 */

import type {
  ActionExecutionState,
  ActionVerificationState,
} from "../contracts/action.js";
import type { ErrorCode } from "../contracts/errors.js";

/** 与连接器调用结果的本地结构一致；远程引用只用于回执与复查。 */
export interface DispatchSendOutcome {
  readonly kind: "accepted" | "rejected" | "unknown";
  readonly code: ErrorCode;
  readonly remoteReceiptId?: string | undefined;
  readonly remoteObjectVersion?: string | undefined;
}

/** 远程核验结果；仅 `accepted` 分支会读取它。 */
export interface DispatchVerification {
  readonly verification: ActionVerificationState;
  readonly method: "api_query" | "none";
  readonly verifiedObjectVersion?: string | undefined;
  readonly code?: ErrorCode | undefined;
}

export type DispatchFinalState = Extract<
  ActionExecutionState,
  "succeeded" | "failed" | "unknown"
>;

export interface ClassifiedDispatchResult {
  readonly nextState: DispatchFinalState;
  readonly executionCode: string;
  readonly verification: ActionVerificationState;
  readonly verificationMethod: "api_query" | "none";
  readonly executedAt?: string | undefined;
  readonly verifiedObjectVersion?: string | undefined;
  readonly nextReconcileAt?: string | undefined;
  readonly activityCode:
    | "action.succeeded"
    | "action.failed"
    | "action.unknown";
  /** 无核验观察（`pending`）时为空，不追加核验活动。 */
  readonly verificationActivityCode?:
    | "action.verified"
    | "action.mismatch"
    | "action.unverified"
    | undefined;
}

/**
 * 分类规则：
 * - accepted：计划成功；`verified` → `ok`，`mismatch` → `verification_mismatch`，
 *   其余核验状态 → `verification_unavailable`。除 `verified` 外都安排复查。
 * - rejected：计划失败，使用连接器返回的稳定错误码，核验保持 `pending`。
 * - unknown：计划未知、核验 `inconclusive`，安排复查；不记录执行时间，
 *   以免把“可能已执行”写成已观察事实。
 */
export function classifyDispatchResult(
  outcome: DispatchSendOutcome,
  verification: DispatchVerification,
  now: string,
  reconcileDelayMs: number,
): ClassifiedDispatchResult {
  if (outcome.kind === "accepted") {
    const verificationState = verification.verification;
    const executionCode =
      verificationState === "verified"
        ? "ok"
        : verificationState === "mismatch"
          ? "verification_mismatch"
          : "verification_unavailable";
    const activity = verificationActivityCode(verificationState);
    return {
      nextState: "succeeded",
      executionCode,
      verification: verificationState,
      verificationMethod: verification.method,
      executedAt: now,
      ...(verification.verifiedObjectVersion === undefined
        ? {}
        : { verifiedObjectVersion: verification.verifiedObjectVersion }),
      ...(verificationState === "verified"
        ? {}
        : { nextReconcileAt: reconcileAt(now, reconcileDelayMs) }),
      activityCode: "action.succeeded",
      ...(activity === undefined ? {} : { verificationActivityCode: activity }),
    };
  }

  if (outcome.kind === "rejected") {
    return {
      nextState: "failed",
      executionCode: outcome.code,
      verification: "pending",
      verificationMethod: "none",
      executedAt: now,
      activityCode: "action.failed",
    };
  }

  return {
    nextState: "unknown",
    executionCode: outcome.code,
    verification: "inconclusive",
    verificationMethod: "none",
    nextReconcileAt: reconcileAt(now, reconcileDelayMs),
    activityCode: "action.unknown",
    verificationActivityCode: "action.unverified",
  };
}

function verificationActivityCode(
  state: ActionVerificationState,
):
  | "action.verified"
  | "action.mismatch"
  | "action.unverified"
  | undefined {
  if (state === "verified") {
    return "action.verified";
  }
  if (state === "mismatch") {
    return "action.mismatch";
  }
  if (state === "pending") {
    return undefined;
  }
  return "action.unverified";
}

function reconcileAt(now: string, delayMs: number): string {
  return new Date(Date.parse(now) + delayMs).toISOString();
}
