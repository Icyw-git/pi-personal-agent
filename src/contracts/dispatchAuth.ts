/**
 * NEXT-08 切片 2：派发写授权门的稳定结果。
 *
 * 门只回答“当前进程内是否有一份可用于写派发的服务认证会话”，不携带
 * 令牌、主体原文、凭据标识或策略方法。阻断原因顺序固定，便于比较与
 * 记录；`authorized` 为 true 也只表示认证会话可用，能力门、批准绑定、
 * 载荷摘要与账户检查仍由各派发服务逐项执行。
 */

export const DISPATCH_AUTH_BLOCKERS = [
  "connector_unregistered",
  "write_session_missing",
  "auth_kind_mismatch",
  "synthetic_transport",
  "session_not_ready",
  "subject_not_verified",
  "account_blocked",
  "token_expired",
] as const;
export type DispatchAuthBlocker = (typeof DISPATCH_AUTH_BLOCKERS)[number];

export interface DispatchAuthCheck {
  readonly authorized: boolean;
  readonly blockers: readonly DispatchAuthBlocker[];
}
