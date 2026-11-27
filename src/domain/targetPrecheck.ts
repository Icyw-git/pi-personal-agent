/**
 * E1-d-30：目标前置检查的纯评估。
 *
 * 只比较传入本地事实并返回逐项结果；不读取存储、不访问远端、不调用连接器、
 * 不抛业务错误。调用方负责先确认计划存在，并把批准上下文的 verdict 传入。
 *
 * 失败关闭：无法解析的时间或期限一律记为 `fail`，不因“看起来没超时”放行。
 * 缺少本地事实（例如课程计划无自身期限）记为 `not_applicable`，不从账户、
 * 常量或远端猜测补齐。
 */

import type { AccountConnection } from "../contracts/action.js";
import type { ApprovalContextVerdict } from "../contracts/approvalContext.js";
import type { ObjectRef } from "../contracts/common.js";
import type { ConnectorService } from "../contracts/connector.js";
import type {
  TargetPrecheckCheck,
  TargetPrecheckItem,
  TargetPrecheckState,
} from "../contracts/targetPrecheck.js";
import { objectRefsEqual } from "./approvalBinding.js";

export interface TargetPrecheckFacts {
  /** 计划当前状态，仅用于输出，不参与判断。 */
  readonly planState: string;
  /** 计划状态是否仍允许派发；未批准、已开始与终态均为 false。 */
  readonly planDispatchable: boolean;
  /** 计划自身的生效下限；缺省表示无本地下限。 */
  readonly notBefore?: string | undefined;
  /** 计划自身的期限；缺省表示计划无本地期限（课程由批准期限覆盖）。 */
  readonly expiresAt?: string | undefined;
  readonly account: AccountConnection | undefined;
  /** 该动作族要求的账户服务；账户主体、同意版本仍逐项比较。 */
  readonly expectedService: ConnectorService;
  /** 计划或批准绑定的账户主体；缺省表示没有可比较的主体快照。 */
  readonly expectedSubjectRef?: ObjectRef | undefined;
  /** 计划或批准绑定的同意版本；缺省表示没有可比较的同意快照。 */
  readonly expectedConsentVersion?: number | undefined;
  readonly approvalVerdict: ApprovalContextVerdict;
  /** 是否已有派发记录或回执；存在时不能再次派发。 */
  readonly dispatchExists: boolean;
  readonly now: string;
}

export interface TargetPrecheckEvaluation {
  readonly checks: readonly TargetPrecheckCheck[];
  readonly blockers: readonly TargetPrecheckItem[];
}

/** `now >= expires_at` 即过期；任一时间不可解析都失败关闭。 */
function windowState(
  notBefore: string | undefined,
  expiresAt: string | undefined,
  now: string,
): TargetPrecheckState {
  if (notBefore === undefined && expiresAt === undefined) {
    return "not_applicable";
  }
  const nowMs = Date.parse(now);
  if (Number.isNaN(nowMs)) {
    return "fail";
  }
  if (notBefore !== undefined) {
    const start = Date.parse(notBefore);
    if (Number.isNaN(start) || nowMs < start) {
      return "fail";
    }
  }
  if (expiresAt !== undefined) {
    const end = Date.parse(expiresAt);
    if (Number.isNaN(end) || nowMs >= end) {
      return "fail";
    }
  }
  return "pass";
}

function accountChecks(facts: TargetPrecheckFacts): readonly TargetPrecheckCheck[] {
  const account = facts.account;
  if (account === undefined) {
    return [
      { item: "account_present", state: "fail" },
      { item: "account_active", state: "not_applicable" },
      { item: "account_service", state: "not_applicable" },
      { item: "account_subject", state: "not_applicable" },
      { item: "consent_version", state: "not_applicable" },
    ];
  }
  return [
    { item: "account_present", state: "pass" },
    {
      item: "account_active",
      state: account.state === "active" ? "pass" : "fail",
    },
    {
      item: "account_service",
      state: account.service === facts.expectedService ? "pass" : "fail",
    },
    {
      item: "account_subject",
      state:
        facts.expectedSubjectRef === undefined
          ? "not_applicable"
          : objectRefsEqual(facts.expectedSubjectRef, account.subject_ref)
            ? "pass"
            : "fail",
    },
    {
      item: "consent_version",
      state:
        facts.expectedConsentVersion === undefined
          ? "not_applicable"
          : account.consent_version === facts.expectedConsentVersion
            ? "pass"
            : "fail",
    },
  ];
}

/** 按固定顺序返回逐项检查与阻塞项；不为缺失事实补默认值。 */
export function evaluateTargetPrecheck(
  facts: TargetPrecheckFacts,
): TargetPrecheckEvaluation {
  const checks: readonly TargetPrecheckCheck[] = [
    {
      item: "plan_state",
      state: facts.planDispatchable ? "pass" : "fail",
    },
    {
      item: "plan_window",
      state: windowState(facts.notBefore, facts.expiresAt, facts.now),
    },
    ...accountChecks(facts),
    {
      item: "approval_binding",
      state: facts.approvalVerdict === "bound" ? "pass" : "fail",
    },
    {
      item: "dispatch_not_started",
      state: facts.dispatchExists ? "fail" : "pass",
    },
  ];
  const blockers = checks
    .filter((check) => check.state === "fail")
    .map((check) => check.item);
  return { checks, blockers };
}
