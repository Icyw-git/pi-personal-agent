/**
 * 合成认证策略。
 *
 * 只生成明显可识别的合成令牌（`synthetic-secret-*`），用于验证令牌不进入
 * 返回值、日志、活动或数据库。它不代表任何真实登录方式，也不发起网络调用。
 */

import { AppError } from "../../contracts/errors.js";
import type {
  AuthCapability,
  AuthStrategyDescriptor,
  AuthTransport,
  AuthUserAction,
} from "../../contracts/auth.js";
import type { ConnectorAuthKind } from "../../contracts/connector.js";
import type {
  AuthBeginInput,
  AuthChallengeMaterial,
  AuthStrategy,
  AuthTokenMaterial,
} from "../../ports/authStrategy.js";

const ALL_CAPABILITIES: readonly AuthCapability[] = [
  "begin",
  "complete",
  "refresh",
  "revoke",
  "verify_subject",
];
const NO_REFRESH_CAPABILITIES: readonly AuthCapability[] = [
  "begin",
  "complete",
  "revoke",
  "verify_subject",
];

export interface FakeAuthStrategyOptions {
  readonly strategy_id?: string | undefined;
  readonly auth_kind?: ConnectorAuthKind | undefined;
  readonly transport?: AuthTransport | undefined;
  readonly capabilities?: readonly AuthCapability[] | undefined;
  readonly challenge_ttl_ms?: number | undefined;
  readonly session_ttl_ms?: number | undefined;
  readonly refresh_margin_ms?: number | undefined;
  readonly subject?: string | undefined;
  readonly token_prefix?: string | undefined;
  readonly complete_failures?: number | undefined;
  readonly refresh_failures?: number | undefined;
  readonly verify_failures?: number | undefined;
  readonly revoke_failures?: number | undefined;
}

function defaultCapabilities(authKind: ConnectorAuthKind): readonly AuthCapability[] {
  switch (authKind) {
    case "oauth2":
    case "cookie_session":
      return ALL_CAPABILITIES;
    default:
      return NO_REFRESH_CAPABILITIES;
  }
}

function defaultUserAction(authKind: ConnectorAuthKind): AuthUserAction {
  switch (authKind) {
    case "oauth2":
    case "cookie_session":
      return "open_authorization_url";
    case "qr_session":
      return "scan_qr";
    case "password":
    case "personal_access_token":
      return "enter_secret";
  }
}

function defaultChallengeTtlMs(authKind: ConnectorAuthKind): number {
  return authKind === "oauth2" || authKind === "qr_session"
    ? 2 * 60 * 1000
    : 5 * 60 * 1000;
}

function defaultSessionTtlMs(authKind: ConnectorAuthKind): number {
  switch (authKind) {
    case "oauth2":
      return 15 * 60 * 1000;
    case "cookie_session":
      return 20 * 60 * 1000;
    case "qr_session":
      return 10 * 60 * 1000;
    default:
      return 4 * 60 * 60 * 1000;
  }
}

function defaultRefreshMarginMs(authKind: ConnectorAuthKind): number {
  switch (authKind) {
    case "oauth2":
      return 3 * 60 * 1000;
    case "cookie_session":
      return 4 * 60 * 1000;
    case "qr_session":
      return 2 * 60 * 1000;
    default:
      return 0;
  }
}

export class FakeAuthStrategy implements AuthStrategy {
  readonly descriptor: AuthStrategyDescriptor;
  readonly counters = {
    begin: 0,
    complete: 0,
    refresh: 0,
    revoke: 0,
    verify_subject: 0,
  };

  private readonly tokenPrefix: string;
  private readonly challengeTtlMs: number;
  private readonly sessionTtlMs: number;
  private subject: string;
  private completeFailures: number;
  private refreshFailures: number;
  private verifyFailures: number;
  private revokeFailures: number;
  private issuedChallenges = 0;
  private issuedAccess = 0;
  private issuedRefresh = 0;

  constructor(options: FakeAuthStrategyOptions = {}) {
    const authKind = options.auth_kind ?? "password";
    const capabilities = options.capabilities ?? defaultCapabilities(authKind);
    this.descriptor = Object.freeze({
      strategy_id: options.strategy_id ?? `synthetic-${authKind}-v1`,
      auth_kind: authKind,
      transport: options.transport ?? "synthetic",
      capabilities: Object.freeze([...capabilities]),
      challenge_ttl_ms: options.challenge_ttl_ms ?? defaultChallengeTtlMs(authKind),
      session_ttl_ms: options.session_ttl_ms ?? defaultSessionTtlMs(authKind),
      refresh_margin_ms:
        options.refresh_margin_ms ?? defaultRefreshMarginMs(authKind),
    });
    this.tokenPrefix = options.token_prefix ?? "synthetic-secret";
    this.challengeTtlMs = this.descriptor.challenge_ttl_ms;
    this.sessionTtlMs = this.descriptor.session_ttl_ms;
    this.subject = options.subject ?? "synthetic-auth-subject@example.test";
    this.completeFailures = options.complete_failures ?? 0;
    this.refreshFailures = options.refresh_failures ?? 0;
    this.verifyFailures = options.verify_failures ?? 0;
    this.revokeFailures = options.revoke_failures ?? 0;
  }

  /** 测试用：改变策略下一次观察到的主体，模拟远端账号切换。 */
  rotateSubject(subject: string): void {
    this.subject = subject;
  }

  begin(_input: AuthBeginInput, now: string): AuthChallengeMaterial {
    this.counters.begin += 1;
    this.issuedChallenges += 1;
    return {
      challenge_token: `${this.tokenPrefix}-challenge-${this.issuedChallenges}`,
      user_action: defaultUserAction(this.descriptor.auth_kind),
      expires_at: new Date(
        Date.parse(now) + this.challengeTtlMs,
      ).toISOString(),
    };
  }

  complete(challengeToken: string, now: string): AuthTokenMaterial {
    this.counters.complete += 1;
    if (this.completeFailures > 0) {
      this.completeFailures -= 1;
      throw new AppError("connector_unavailable", "合成认证步骤失败");
    }
    if (!challengeToken.startsWith(`${this.tokenPrefix}-challenge-`)) {
      throw new AppError("precondition_failed", "合成认证挑战无效");
    }
    this.issuedAccess += 1;
    const material: AuthTokenMaterial = {
      access_token: `${this.tokenPrefix}-access-${this.issuedAccess}`,
      expires_at: new Date(Date.parse(now) + this.sessionTtlMs).toISOString(),
      subject: this.subject,
      ...(this.descriptor.capabilities.includes("refresh")
        ? {
            refresh_token: `${this.tokenPrefix}-refresh-${++this.issuedRefresh}`,
          }
        : {}),
    };
    return material;
  }

  refresh(material: AuthTokenMaterial, now: string): AuthTokenMaterial {
    this.counters.refresh += 1;
    if (this.refreshFailures > 0) {
      this.refreshFailures -= 1;
      throw new AppError("connector_unavailable", "合成刷新失败");
    }
    if (material.refresh_token === undefined) {
      throw new AppError("precondition_failed", "合成策略没有刷新令牌");
    }
    this.issuedAccess += 1;
    return {
      access_token: `${this.tokenPrefix}-access-${this.issuedAccess}`,
      refresh_token: material.refresh_token,
      expires_at: new Date(Date.parse(now) + this.sessionTtlMs).toISOString(),
      subject: this.subject,
    };
  }

  revoke(_material: AuthTokenMaterial): void {
    this.counters.revoke += 1;
    if (this.revokeFailures > 0) {
      this.revokeFailures -= 1;
      throw new AppError("connector_unavailable", "合成撤销失败");
    }
  }

  verifySubject(_material: AuthTokenMaterial): string {
    this.counters.verify_subject += 1;
    if (this.verifyFailures > 0) {
      this.verifyFailures -= 1;
      throw new AppError("connector_unavailable", "合成主体核对失败");
    }
    return this.subject;
  }
}
