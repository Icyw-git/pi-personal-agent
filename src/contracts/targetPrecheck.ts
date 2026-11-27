/**
 * E1-d-30：统一目标前置检查的只读投影。
 *
 * 本投影回答“如果现在尝试派发，本地可验证的前置条件是否仍然成立”。
 * 它只读取本地计划、账户、批准上下文与派发记录；不访问远端、不调用连接器、
 * 不创建批准、不消费 nonce、不写意图，也不补齐缺失字段。
 *
 * 它与 E1-d-8 的批准上下文分工不同：批准上下文逐字段回答“批准绑定了什么、
 * 是否漂移”；目标前置检查把批准绑定概括为一项，并补齐计划状态、时间窗、
 * 账户可用性与“是否已经派发过”。两者都不构成授权，派发仍会在锁内重跑
 * 全部检查。
 */

import type {
  ApprovalContextState,
  ApprovalContextVerdict,
} from "./approvalContext.js";
import type { ActionLedgerKind } from "./maintenance.js";

/**
 * 固定检查项与顺序。
 *
 * 顺序即输出顺序，也是 `blockers` 的稳定顺序；新增项必须追加，不能重排，
 * 以免既有只读消费方按位置读取时错位。
 */
export const TARGET_PRECHECK_ITEMS = [
  "plan_state",
  "plan_window",
  "account_present",
  "account_active",
  "account_service",
  "account_subject",
  "consent_version",
  "approval_binding",
  "dispatch_not_started",
] as const;
export type TargetPrecheckItem = (typeof TARGET_PRECHECK_ITEMS)[number];

/**
 * 单项结果。
 *
 * - `pass`：本地事实满足该项。
 * - `fail`：本地事实明确不满足该项，进入 `blockers`。
 * - `not_applicable`：该台账没有这项本地事实（例如课程计划自身无期限、
 *   缺少批准时无从比较主体），不计为阻塞，也不从账户或常量猜测补齐。
 */
export const TARGET_PRECHECK_STATES = [
  "pass",
  "fail",
  "not_applicable",
] as const;
export type TargetPrecheckState = (typeof TARGET_PRECHECK_STATES)[number];

export const TARGET_PRECHECK_VERDICTS = ["ready", "blocked"] as const;
export type TargetPrecheckVerdict = (typeof TARGET_PRECHECK_VERDICTS)[number];

export interface TargetPrecheckCheck {
  readonly item: TargetPrecheckItem;
  readonly state: TargetPrecheckState;
}

/**
 * 单条计划的目标前置检查结果。
 *
 * 只含安全状态与字段名：不含正文、主题、收件人、附件、摘要值、nonce、
 * 账户主体标识、social 目标对象或课程文件。`record_id` 是私密台账内部主键，
 * 只在本机已解锁的工作台返回。
 */
export interface TargetPrecheck {
  readonly ledger: ActionLedgerKind;
  readonly record_id: string;
  readonly action_type: string;
  /** 计划当前状态字符串；用于区分“尚未批准”和“已进入终态”。 */
  readonly plan_state: string;
  readonly checks: readonly TargetPrecheckCheck[];
  /** 结果为 `fail` 的检查项，按固定顺序。 */
  readonly blockers: readonly TargetPrecheckItem[];
  readonly verdict: TargetPrecheckVerdict;
  /** 批准上下文摘要：完整绑定报告仍由 E1-d-8 投影提供。 */
  readonly approval: {
    readonly state: ApprovalContextState;
    readonly verdict: ApprovalContextVerdict;
  };
  /** 契约的一部分：本投影从未尝试外部写。 */
  readonly external_write_attempted: false;
  /** 不支持自动重试；unknown 只能走独立只读核对。 */
  readonly automatic_retry_supported: false;
  /** 无重发入口；失败或未知都必须重新预览并重新批准。 */
  readonly resend_supported: false;
  readonly evaluated_at: string;
  readonly updated_at: string;
}

/** 目标前置检查输入：真实台账类型与主键，不接受 safe_ref 代查。 */
export interface TargetPrecheckInput {
  readonly ledger: ActionLedgerKind;
  readonly record_id: string;
}
