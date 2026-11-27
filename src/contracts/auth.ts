/**
 * 账户认证策略契约。
 *
 * 不同登录方式（密码、PAT、OAuth、二维码、Cookie 会话）共用同一组状态与
 * 能力子集，不强行套用同一步骤。短期令牌只属于 broker 的进程内认证会话，
 * 本文件的视图不包含令牌、密码、Cookie、主体原文或凭据标识。
 */

import type { AccountHealthState, AccountState } from "./action.js";
import type { ConnectorAuthKind, ConnectorService } from "./connector.js";
import type { CredentialKind } from "./credential.js";
import type { AuthSessionId } from "./ids.js";

export const AUTH_SESSION_STATES = [
  "needs_user_action",
  "pending_verification",
  "ready",
  /**
   * AUDIT-42：访问令牌已到期，但策略声明刷新能力且材料仍带刷新令牌。
   *
   * 这不是失效，也不要求用户重新登录：不授予读写，`refresh` 可沿既有
   * 路径换新令牌回到 `ready`。只有不可恢复的失效才进入 `reauth_required`。
   */
  "refresh_required",
  "reauth_required",
  "revoked",
] as const;
export type AuthSessionState = (typeof AUTH_SESSION_STATES)[number];

/** 策略可声明支持的动作子集；未声明的动作在能力门处拒绝。 */
export const AUTH_CAPABILITIES = [
  "begin",
  "complete",
  "refresh",
  "revoke",
  "verify_subject",
] as const;
export type AuthCapability = (typeof AUTH_CAPABILITIES)[number];

export const AUTH_SESSION_PURPOSES = ["read", "write"] as const;
export type AuthSessionPurpose = (typeof AUTH_SESSION_PURPOSES)[number];

export const AUTH_USER_ACTIONS = [
  "enter_secret",
  "open_authorization_url",
  "scan_qr",
  "approve_prompt",
] as const;
export type AuthUserAction = (typeof AUTH_USER_ACTIONS)[number];

export const AUTH_SUBJECT_STATES = [
  "not_checked",
  "verified",
  "changed",
  "check_failed",
] as const;
export type AuthSubjectState = (typeof AUTH_SUBJECT_STATES)[number];

export const AUTH_TRANSPORTS = ["synthetic", "network"] as const;
export type AuthTransport = (typeof AUTH_TRANSPORTS)[number];

export const AUTH_DIAGNOSTICS = [
  "account_not_active",
  "account_paused",
  "account_expired",
  "account_revoked",
  "challenge_expired",
  "complete_failed",
  "token_expired",
  "refresh_failed",
  "subject_changed",
  "subject_check_failed",
  "remote_revoke_failed",
] as const;
export type AuthDiagnostic = (typeof AUTH_DIAGNOSTICS)[number];

/**
 * 策略声明。session_ttl_ms 与 refresh_margin_ms 由具体服务给出，
 * 认证服务不设置全局固定刷新时长。
 */
export interface AuthStrategyDescriptor {
  readonly strategy_id: string;
  readonly auth_kind: ConnectorAuthKind;
  readonly transport: AuthTransport;
  readonly capabilities: readonly AuthCapability[];
  readonly challenge_ttl_ms: number;
  readonly session_ttl_ms: number;
  readonly refresh_margin_ms: number;
}

/** 需要用户操作的挑战视图；不含挑战令牌。 */
export interface AuthChallengeView {
  readonly session_id: AuthSessionId;
  readonly challenge_id: string;
  readonly strategy_id: string;
  readonly purpose: AuthSessionPurpose;
  readonly user_action: AuthUserAction;
  readonly expires_at: string;
}

/**
 * 认证会话维护视图。
 *
 * read_authorized 与 write_authorized 按用途严格分离：读取会话就绪不会
 * 授予写权限。两者都要求主体已核对、账户当前 active 且令牌未过期。
 */
export interface AuthSessionStatus {
  readonly session_id: AuthSessionId;
  readonly account_id: string;
  readonly strategy_id: string;
  readonly auth_kind: ConnectorAuthKind;
  readonly transport: AuthTransport;
  readonly purpose: AuthSessionPurpose;
  readonly state: AuthSessionState;
  readonly subject_state: AuthSubjectState;
  readonly read_authorized: boolean;
  readonly write_authorized: boolean;
  readonly needs_human_action: boolean;
  readonly blocked_by_account: boolean;
  readonly user_action?: AuthUserAction | undefined;
  readonly challenge_expires_at?: string | undefined;
  readonly authenticated_at?: string | undefined;
  readonly token_expires_at?: string | undefined;
  readonly refresh_due_at?: string | undefined;
  readonly diagnostics: readonly AuthDiagnostic[];
  readonly revision: number;
  readonly updated_at: string;
}

/**
 * 统一账户维护条目：账户状态、凭据元数据、认证会话与人工动作。
 *
 * 不包含主体、凭据标识、原始 scope 或任何秘密；authentication 只表示
 * 当前合成策略是否报告就绪，不能当作真实远端认证。
 */
export interface AccountAuthMaintenanceEntry {
  readonly account_id: string;
  readonly service: ConnectorService;
  readonly connector_id: string;
  readonly state: AccountState;
  readonly health: AccountHealthState;
  readonly authentication: "not_checked" | "synthetic_strategy";
  readonly subject_verified: boolean;
  readonly credential_kinds: readonly CredentialKind[];
  readonly credential_metadata_expired: boolean;
  readonly last_authenticated_at?: string | undefined;
  readonly needs_human_action: boolean;
  readonly sessions: readonly AuthSessionStatus[];
  readonly diagnostics: readonly AuthDiagnostic[];
  readonly updated_at: string;
}

export interface AccountAuthMaintenanceView {
  readonly generated_at: string;
  readonly token_storage: "process_memory";
  readonly entries: readonly AccountAuthMaintenanceEntry[];
}
