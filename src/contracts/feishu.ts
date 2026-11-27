/**
 * R4-a 飞书模拟器契约。
 *
 * 飞书只承担低敏控制面：安全通知、深链和降权命令。
 * 消息正文不进入业务、模型、日志或通知；审批只在本机工作台签发。
 */

import type {
  ActionExecutionState,
  ActionNotificationLedger,
  ActionVerificationState,
} from "./action.js";
import type { ErrorCode } from "./errors.js";
import type { LocalReviewPeriod } from "./review.js";

export const FEISHU_MESSAGE_KINDS = ["command", "text", "card_action"] as const;
export type FeishuMessageKind = (typeof FEISHU_MESSAGE_KINDS)[number];

/** 只允许降低权限或停止未开始工作的命令。 */
export const FEISHU_DOWNGRADE_COMMANDS = [
  "account.pause",
  "account.revoke",
  "device.freeze",
  "device.revoke",
  "automation.pause",
  "action.cancel_before_dispatch",
] as const;
export type FeishuDowngradeCommand = (typeof FEISHU_DOWNGRADE_COMMANDS)[number];

export function isFeishuDowngradeCommand(
  value: unknown,
): value is FeishuDowngradeCommand {
  return (
    typeof value === "string" &&
    (FEISHU_DOWNGRADE_COMMANDS as readonly string[]).includes(value)
  );
}

/** 明确列为拒绝项，返回可读 forbidden，而不是静默失败。 */
export const FEISHU_ELEVATION_COMMANDS = [
  "account.resume",
  "device.unfreeze",
  "device.pair",
  "consent.grant",
  "scope.expand",
  "action.approve",
  "action.dispatch",
  "approval.create",
] as const;
export type FeishuElevationCommand = (typeof FEISHU_ELEVATION_COMMANDS)[number];

export type FeishuCommand = FeishuDowngradeCommand | FeishuElevationCommand;

/** 解析层同时接受增权命令，才能在受理阶段明确返回 forbidden。 */
export const FEISHU_COMMANDS = [
  ...FEISHU_DOWNGRADE_COMMANDS,
  ...FEISHU_ELEVATION_COMMANDS,
] as const;

/** 卡片按钮同样不能签发批准。 */
export const FEISHU_CARD_ACTIONS = [
  "private_workbench.open",
  "action.approve",
] as const;
export type FeishuCardAction = (typeof FEISHU_CARD_ACTIONS)[number];

export const FEISHU_DISPOSITIONS = [
  "applied",
  "rejected",
  "safe_notice_only",
  "open_workbench",
] as const;
export type FeishuDisposition = (typeof FEISHU_DISPOSITIONS)[number];

export const FEISHU_TARGET_KINDS = [
  "account",
  "device",
  "automation",
  "action_plan",
] as const;
export type FeishuTargetKind = (typeof FEISHU_TARGET_KINDS)[number];

export interface FeishuTarget {
  readonly kind: FeishuTargetKind;
  readonly id: string;
  readonly expected_revision?: number | undefined;
}

export interface FeishuInboundMessage {
  readonly message_id: string;
  readonly kind: FeishuMessageKind;
  readonly command?: FeishuCommand | undefined;
  readonly target?: FeishuTarget | undefined;
  /** 自由文本只用于证明“只回安全提示”，不会被保存或解析。 */
  readonly text?: string | undefined;
  readonly button_action?: FeishuCardAction | undefined;
}

/**
 * 受理回执。
 *
 * result_ref 只放不透明实体 id；文本消息的正文、标题、收件人和附件名永不进入回执。
 */
export interface FeishuReceipt {
  readonly message_id: string;
  readonly disposition: FeishuDisposition;
  readonly command?: FeishuCommand | undefined;
  readonly safe_code?: ErrorCode | undefined;
  readonly result_ref?: string | undefined;
  readonly duplicate: boolean;
  readonly created_at: string;
}

export interface FeishuSafeCard {
  readonly delivery_id: string;
  readonly template_id: string;
  /** 台账类型只用于私密端选择解析入口；不含真实主键。 */
  readonly ledger?: ActionNotificationLedger | undefined;
  readonly action_ref?: string | undefined;
  readonly execution_state?: ActionExecutionState | undefined;
  readonly verification?: ActionVerificationState | undefined;
  readonly needs_attention?: boolean | undefined;
  readonly suggestion_ref?: string | undefined;
  readonly suggestion_kind?: string | undefined;
  readonly open_count?: number | undefined;
  readonly digest_ref?: string | undefined;
  readonly deadline_count?: number | undefined;
  readonly inbox_count?: number | undefined;
  readonly action_count?: number | undefined;
  readonly account_count?: number | undefined;
  /** NEXT-07 切片 3：死信提醒只含状态与总数，不含事件身份或正文。 */
  readonly failure_state?: "dead_letter" | undefined;
  readonly dead_letter_count?: number | undefined;
  /** NEXT-06 切片 2：回顾摘要只含计数、周期与不透明引用。 */
  readonly review_ref?: string | undefined;
  readonly period?: LocalReviewPeriod | undefined;
  readonly commitment_count?: number | undefined;
  readonly fact_count?: number | undefined;
  /** 只含随机 action_ref 的深链；私密正文在私密端重新认证后查看。 */
  readonly deep_link?: string | undefined;
  readonly available_actions: readonly "private_workbench.open"[];
}

export const DEEP_LINK_STATES = ["reachable", "offline", "unknown"] as const;
export type DeepLinkState = (typeof DEEP_LINK_STATES)[number];

/** 深链状态只回答“私密端是否可达”，不代理正文，也不修改主机状态。 */
export interface FeishuDeepLinkStatus {
  readonly link_ref: string;
  readonly state: DeepLinkState;
  readonly requires_unlock: true;
  readonly checked_at: string;
}
