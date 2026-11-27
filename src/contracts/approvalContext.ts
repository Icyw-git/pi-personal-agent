/**
 * E1-d-8：统一批准上下文的只读投影。
 *
 * 设计要求的批准上下文包含 actor、账户 subject、对象版本、最终载荷、
 * policy/consent、revision、期限与单次 nonce。现有三套批准记录并不都绑定
 * 这些字段：邮件批准最完整，课程批准有期限与摘要但没有 actor/nonce，
 * social 仍使用 `local_user` 简化模型。
 *
 * 本投影只回答“这份批准现在绑定了什么、哪些字段缺失或已漂移”，
 * 不创建批准、不派发、不重发、不扩大任何权限，也不把缺失字段自动补齐。
 * 因此它不是新的批准规则；批准规则提升仍属于单独的行为变化批次。
 */

import type { ApprovalState } from "./action.js";
import type { ActionLedgerKind } from "./maintenance.js";

export const APPROVAL_BINDING_FIELDS = [
  "actor",
  "account_subject",
  "object_version",
  "payload",
  "policy_consent",
  "revision",
  "expiry",
  "nonce",
] as const;
export type ApprovalBindingField = (typeof APPROVAL_BINDING_FIELDS)[number];

/**
 * 绑定来源。
 *
 * - `approval`：批准记录直接携带该字段或摘要引用。
 * - `plan_snapshot`：批准只绑定计划修订；对象版本等计划快照字段经修订间接覆盖。
 * - `none`：批准没有绑定该字段，投影不会从计划或账户猜测补齐。
 */
export const APPROVAL_BINDING_SOURCES = [
  "approval",
  "plan_snapshot",
  "none",
] as const;
export type ApprovalBindingSource = (typeof APPROVAL_BINDING_SOURCES)[number];

export interface ApprovalBindingState {
  readonly field: ApprovalBindingField;
  readonly source: ApprovalBindingSource;
  /** 有绑定来源时是否仍与当前计划/期限一致；`none` 恒为 false。 */
  readonly matched: boolean;
}

/**
 * 批准状态。
 *
 * 邮件使用 `ApprovalState`；课程与 social 的批准是计划内嵌的 `local_user`
 * 标记，没有独立状态机，因此单独表示为 `local_approved`。
 */
export const APPROVAL_CONTEXT_STATES = [
  "absent",
  "issued",
  "consumed",
  "invalidated",
  "expired",
  "local_approved",
] as const;
export type ApprovalContextState =
  | (typeof APPROVAL_CONTEXT_STATES)[number]
  | ApprovalState;

export const APPROVAL_CONTEXT_VERDICTS = [
  "bound",
  "incomplete",
  "drifted",
  "expired",
  "unavailable",
] as const;
export type ApprovalContextVerdict =
  (typeof APPROVAL_CONTEXT_VERDICTS)[number];

/**
 * 单条计划的批准上下文。
 *
 * 只含安全状态与字段名：不含摘要值、nonce、账户 subject 标识、收件人、
 * 正文、课程文件或 social 目标对象。`record_id` 是私密台账内部主键，
 * 只在本机已解锁的工作台返回。
 */
export interface ApprovalContext {
  readonly ledger: ActionLedgerKind;
  readonly record_id: string;
  readonly action_type: string;
  readonly approval_state: ApprovalContextState;
  /** 仅邮件批准记录提供；课程与 social 的 `local_user` 没有 surface。 */
  readonly approver_surface?:
    | "local_workbench"
    | "paired_device"
    | undefined;
  /** 仅批准记录本身带期限时存在；不借用计划期限冒充批准期限。 */
  readonly approval_expires_at?: string | undefined;
  readonly bindings: readonly ApprovalBindingState[];
  /** 批准没有绑定的字段，按固定顺序。 */
  readonly missing_fields: readonly ApprovalBindingField[];
  /** 已绑定但不再与当前计划一致的字段，按固定顺序。 */
  readonly drifted_fields: readonly ApprovalBindingField[];
  readonly verdict: ApprovalContextVerdict;
  readonly evaluated_at: string;
  readonly updated_at: string;
}

/** 批准上下文输入：真实台账类型与主键，不接受跨台账猜测。 */
export interface ApprovalContextInput {
  readonly ledger: ActionLedgerKind;
  readonly record_id: string;
}
