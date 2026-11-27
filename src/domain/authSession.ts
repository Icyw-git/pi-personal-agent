/**
 * 认证会话的纯时间与授权判定。
 *
 * 这里不读取时钟、不访问存储，也不持有令牌。调用方传入当前时刻与服务
 * 策略给出的期限/余量，避免全局固定刷新时长。
 */

import type { AccountState } from "../contracts/action.js";
import type {
  AuthDiagnostic,
  AuthSessionPurpose,
  AuthSessionState,
  AuthSubjectState,
} from "../contracts/auth.js";

export function isExpiredAt(expiresAt: string, now: string): boolean {
  return Date.parse(now) >= Date.parse(expiresAt);
}

/**
 * AUDIT-42：会话到期后的处置结果。
 *
 * 访问令牌过期不等于会话失效：策略声明刷新能力且材料仍带刷新令牌时，
 * 会话保持可刷新，授权由 `expires_at` 关闭；只有不可恢复的失效才转
 * `reauth_required`。这样状态查询不会偶然夺走仍可合法刷新的机会。
 */
export type AuthExpiryOutcome = "valid" | "refreshable" | "terminal";

export interface AuthExpiryFacts {
  readonly has_material: boolean;
  readonly expires_at?: string | undefined;
  /** 策略声明刷新能力且材料仍带非空刷新令牌。 */
  readonly refreshable: boolean;
  readonly now: string;
}

export function authExpiryOutcome(facts: AuthExpiryFacts): AuthExpiryOutcome {
  if (!facts.has_material || facts.expires_at === undefined) {
    return "terminal";
  }
  if (!isExpiredAt(facts.expires_at, facts.now)) {
    return "valid";
  }
  return facts.refreshable ? "refreshable" : "terminal";
}

export function refreshDueAt(expiresAt: string, marginMs: number): string {
  return new Date(Date.parse(expiresAt) - marginMs).toISOString();
}

export function isRefreshDue(
  expiresAt: string,
  marginMs: number,
  now: string,
): boolean {
  return Date.parse(now) >= Date.parse(expiresAt) - marginMs;
}

export interface AuthAuthorizationFacts {
  readonly state: AuthSessionState;
  readonly purpose: AuthSessionPurpose;
  readonly subject_state: AuthSubjectState;
  readonly account_state: AccountState;
  readonly expires_at?: string | undefined;
}

export interface AuthAuthorization {
  readonly usable: boolean;
  readonly read_authorized: boolean;
  readonly write_authorized: boolean;
}

/**
 * 读取与写入按用途严格分离：读取会话就绪不会派生出写授权。
 * 暂停、过期、撤销或令牌过期都会让已有会话不可用。
 */
export function authAuthorization(
  facts: AuthAuthorizationFacts,
  now: string,
): AuthAuthorization {
  const usable =
    facts.state === "ready" &&
    facts.subject_state === "verified" &&
    facts.account_state === "active" &&
    facts.expires_at !== undefined &&
    !isExpiredAt(facts.expires_at, now);
  return {
    usable,
    read_authorized: usable && facts.purpose === "read",
    write_authorized: usable && facts.purpose === "write",
  };
}

export function authNeedsHumanAction(state: AuthSessionState): boolean {
  return (
    state === "needs_user_action" ||
    state === "pending_verification" ||
    state === "reauth_required"
  );
}

export function accountAuthDiagnostic(
  state: AccountState,
): AuthDiagnostic | undefined {
  switch (state) {
    case "active":
      return undefined;
    case "paused":
      return "account_paused";
    case "expired":
      return "account_expired";
    case "revoked":
      return "account_revoked";
    default:
      return "account_not_active";
  }
}
