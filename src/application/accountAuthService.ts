/**
 * E1-c-1 账户认证会话。
 *
 * 策略负责具体登录步骤，服务只维护统一的会话状态、能力门、期限判定与
 * 维护投影。短期令牌保存在本对象内存中，不写数据库、日志、活动或通知；
 * 进程重启后不会恢复为 ready，而是需要重新认证。
 */

import type { AccountConnection } from "../contracts/action.js";
import type { ConnectorService } from "../contracts/connector.js";
import type {
  AccountAuthMaintenanceEntry,
  AccountAuthMaintenanceView,
  AuthCapability,
  AuthChallengeView,
  AuthDiagnostic,
  AuthSessionPurpose,
  AuthSessionState,
  AuthSessionStatus,
  AuthSubjectState,
  AuthUserAction,
} from "../contracts/auth.js";
import type { CredentialKind, CredentialMetadata } from "../contracts/credential.js";
import { CREDENTIAL_KINDS } from "../contracts/credential.js";
import { isInstant } from "../contracts/common.js";
import { AppError, type ErrorCode } from "../contracts/errors.js";
import {
  makeApprovalChallengeId,
  makeAuthSessionId,
  type ApprovalChallengeId,
  type AuthSessionId,
} from "../contracts/ids.js";
import {
  accountAuthDiagnostic,
  authAuthorization,
  authExpiryOutcome,
  authNeedsHumanAction,
  isExpiredAt,
  isRefreshDue,
  refreshDueAt,
} from "../domain/authSession.js";
import {
  parseInput,
  accountAuthBeginInputSchema,
  accountAuthCompleteInputSchema,
  accountAuthSessionInputSchema,
} from "../contracts/schemas.js";
import type {
  AuthChallengeMaterial,
  AuthStrategy,
  AuthTokenMaterial,
} from "../ports/authStrategy.js";
import {
  digestParts,
  readObjectText,
  requireActor,
  runCommand,
  type ApplicationDeps,
} from "./support.js";

const DEFAULT_MAX_SESSIONS = 64;
const STRATEGY_ID_PATTERN = /^[a-z][a-z0-9-]{2,63}$/;

interface PendingChallenge {
  readonly challenge_id: ApprovalChallengeId;
  readonly challenge_token: string;
  readonly user_action: AuthUserAction;
  readonly expires_at: string;
}

interface LiveAuthSession {
  readonly session_id: AuthSessionId;
  readonly account_id: string;
  readonly strategy: AuthStrategy;
  readonly purpose: AuthSessionPurpose;
  state: AuthSessionState;
  subject_state: AuthSubjectState;
  /**
   * AUDIT-35：核验通过时的主体与连接器绑定。
   *
   * 只缓存 `verified` 不足以证明“当前账户还是当初核验的那个主体”：
   * 账户主体或连接器变更后必须要求重新核验，不能沿用旧会话。
   */
  verified_subject_digest?: string | undefined;
  verified_connector_id?: string | undefined;
  material?: AuthTokenMaterial | undefined;
  challenge?: PendingChallenge | undefined;
  authenticated_at?: string | undefined;
  revision: number;
  updated_at: string;
  readonly diagnostics: Set<AuthDiagnostic>;
}

/**
 * AUDIT-36：宿主登记的策略适用范围。
 *
 * 只比较 `auth_kind` 不能证明某策略可用于该服务：同种类、同主体字符串的
 * A/B 服务会互相通过。这里要求宿主显式声明策略可用于哪些服务/连接器与用途。
 */
export interface AuthStrategyScope {
  readonly strategy_id: string;
  readonly services: readonly ConnectorService[];
  /** 缺省表示不限连接器；给出时必须是账户当前连接器。 */
  readonly connector_ids?: readonly string[] | undefined;
  readonly purposes: readonly AuthSessionPurpose[];
}

export interface AccountAuthServiceOptions {
  readonly deps: ApplicationDeps;
  readonly strategies: readonly AuthStrategy[];
  readonly maxSessions?: number | undefined;
  /**
   * 可选：策略适用范围。注入后，未登记的组合一律拒绝；未注入时保持
   * 既有“只比较 auth_kind”的行为，由宿主显式选择。
   */
  readonly strategyScopes?: readonly AuthStrategyScope[] | undefined;
}

export class AccountAuthService {
  private readonly deps: ApplicationDeps;
  private readonly strategies: ReadonlyMap<string, AuthStrategy>;
  private readonly maxSessions: number;
  private readonly sessions = new Map<string, LiveAuthSession>();
  /** AUDIT-36：策略 → 允许的服务/连接器/用途；未注入时为空。 */
  private readonly scopes = new Map<string, AuthStrategyScope>();

  constructor(options: AccountAuthServiceOptions) {
    this.deps = options.deps;
    this.maxSessions = options.maxSessions ?? DEFAULT_MAX_SESSIONS;
    if (!Number.isInteger(this.maxSessions) || this.maxSessions <= 0) {
      throw new AppError("invalid_request", "认证会话上限无效");
    }
    const strategies = new Map<string, AuthStrategy>();
    for (const strategy of options.strategies) {
      validateStrategy(strategy);
      if (strategies.has(strategy.descriptor.strategy_id)) {
        throw new AppError("invalid_request", "认证策略重复注册");
      }
      strategies.set(strategy.descriptor.strategy_id, strategy);
    }
    this.strategies = strategies;
    for (const scope of options.strategyScopes ?? []) {
      if (!strategies.has(scope.strategy_id)) {
        throw new AppError("invalid_request", "认证策略适用范围指向未注册策略");
      }
      if (this.scopes.has(scope.strategy_id)) {
        throw new AppError("invalid_request", "认证策略适用范围重复登记");
      }
      this.scopes.set(scope.strategy_id, Object.freeze({ ...scope }));
    }
  }

  begin(actor: unknown, input: unknown): AuthChallengeView {
    requireActor(actor);
    const parsed = parseInput(accountAuthBeginInputSchema, input);
    return runCommand(this.deps, "beginAccountAuth", () => {
      const now = this.deps.clock.now();
      const strategy = this.requireStrategy(parsed.strategy_id);
      const begin = this.requireMethod(strategy, "begin", strategy.begin);
      const account = this.requireAccount(parsed.account_id);
      assertAccountActive(account);
      // AUDIT-36：注入范围后，未登记的策略/服务/连接器/用途组合直接拒绝。
      this.assertStrategyScope(
        strategy,
        account,
        parsed.purpose,
      );

      const existing = this.findByPurpose(
        parsed.account_id,
        parsed.strategy_id,
        parsed.purpose,
      );
      if (
        existing !== undefined &&
        (existing.state === "pending_verification" || existing.state === "ready")
      ) {
        throw new AppError("precondition_failed", "该用途已有进行中的认证会话");
      }
      if (existing !== undefined) {
        this.sessions.delete(existing.session_id);
      } else if (this.sessions.size >= this.maxSessions) {
        this.pruneRevoked();
        if (this.sessions.size >= this.maxSessions) {
          throw new AppError("capacity_exceeded", "认证会话数量已达上限");
        }
      }

      const material = begin({ account_id: parsed.account_id, purpose: parsed.purpose }, now);
      if (!validChallenge(material, strategy, now)) {
        throw new AppError("connector_response_invalid", "认证策略返回无效挑战");
      }
      const challenge: PendingChallenge = {
        challenge_id: makeApprovalChallengeId(this.deps.ids.next("challenge")),
        challenge_token: material.challenge_token,
        user_action: material.user_action,
        expires_at: material.expires_at,
      };
      const session: LiveAuthSession = {
        session_id: makeAuthSessionId(this.deps.ids.next("auth_session")),
        account_id: parsed.account_id,
        strategy,
        purpose: parsed.purpose,
        state: "needs_user_action",
        subject_state: "not_checked",
        challenge,
        revision: 1,
        updated_at: now,
        diagnostics: new Set(),
      };
      this.sessions.set(session.session_id, session);
      this.deps.logger.info("auth.challenge_issued", {
        entity_kind: "auth_session",
        account_id: session.account_id,
        state: session.state,
        revision: session.revision,
      });
      return {
        session_id: session.session_id,
        challenge_id: challenge.challenge_id,
        strategy_id: strategy.descriptor.strategy_id,
        purpose: session.purpose,
        user_action: challenge.user_action,
        expires_at: challenge.expires_at,
      };
    });
  }

  complete(actor: unknown, input: unknown): AuthSessionStatus {
    requireActor(actor);
    const parsed = parseInput(accountAuthCompleteInputSchema, input);
    return runCommand(this.deps, "completeAccountAuth", () => {
      const now = this.deps.clock.now();
      const session = this.requireSession(parsed.session_id);
      if (session.state === "reauth_required") {
        throw new AppError("reauth_required", "认证会话需要重新开始");
      }
      if (session.state !== "needs_user_action") {
        throw new AppError("precondition_failed", "认证会话不在等待用户操作状态");
      }
      const challenge = session.challenge;
      if (
        challenge === undefined ||
        challenge.challenge_id !== parsed.challenge_id
      ) {
        throw new AppError("challenge_invalidated", "认证挑战不匹配");
      }
      if (isExpiredAt(challenge.expires_at, now)) {
        this.failSession(session, now, "challenge_expired");
        throw new AppError("challenge_expired", "认证挑战已过期");
      }
      const account = this.requireAccount(session.account_id);
      assertAccountActive(account);

      const complete = this.requireMethod(session.strategy, "complete", session.strategy.complete);
      // 先消费挑战，再调用策略，失败后必须重新开始。
      session.challenge = undefined;
      let material: AuthTokenMaterial;
      try {
        material = complete(challenge.challenge_token, now);
      } catch {
        this.failSession(session, now, "complete_failed");
        throw new AppError("connector_unavailable", "认证步骤失败");
      }
      if (!validMaterial(material, now)) {
        this.failSession(session, now, "complete_failed");
        throw new AppError("connector_response_invalid", "认证策略返回无效会话");
      }
      session.material = material;
      session.state = "pending_verification";
      session.subject_state = "not_checked";
      bumpSession(session, now);
      this.deps.logger.info("auth.session_started", {
        entity_kind: "auth_session",
        account_id: session.account_id,
        state: session.state,
        revision: session.revision,
      });
      return this.projectSession(session, account, now);
    });
  }

  verifySubject(actor: unknown, input: unknown): AuthSessionStatus {
    requireActor(actor);
    const parsed = parseInput(accountAuthSessionInputSchema, input);
    return runCommand(this.deps, "verifyAccountAuthSubject", () => {
      const now = this.deps.clock.now();
      const session = this.requireSession(parsed.session_id);
      if (session.state === "revoked") {
        throw new AppError("precondition_failed", "认证会话已撤销");
      }
      if (session.state === "reauth_required") {
        throw new AppError("reauth_required", "认证会话需要重新开始");
      }
      if (session.state === "needs_user_action") {
        throw new AppError("precondition_failed", "认证步骤尚未完成");
      }
      const account = this.requireAccount(session.account_id);
      assertAccountActive(account);
      const material = session.material;
      // AUDIT-42：可刷新的过期令牌只关闭授权，不销毁会话；不可恢复的
      // 失效才转 `reauth_required`。
      if (material === undefined || isExpiredAt(material.expires_at, now)) {
        this.expireIfNeeded(session, now);
        return this.projectSession(session, account, now);
      }

      if (!this.verifySessionSubject(session, material, account, now)) {
        return this.projectSession(session, account, now);
      }
      bumpSession(session, now);
      this.deps.logger.info("auth.session_ready", {
        entity_kind: "auth_session",
        account_id: session.account_id,
        state: session.state,
        revision: session.revision,
      });
      return this.projectSession(session, account, now);
    });
  }

  refresh(actor: unknown, input: unknown): AuthSessionStatus {
    requireActor(actor);
    const parsed = parseInput(accountAuthSessionInputSchema, input);
    return runCommand(this.deps, "refreshAccountAuth", () => {
      const now = this.deps.clock.now();
      const session = this.requireSession(parsed.session_id);
      if (session.state === "revoked") {
        throw new AppError("precondition_failed", "认证会话已撤销");
      }
      if (session.state === "reauth_required") {
        throw new AppError("reauth_required", "认证会话需要重新开始");
      }
      // AUDIT-42：`refresh_required` 是“访问令牌过期但仍可刷新”，必须允许
      // 沿同一路径换新令牌；只有真正不可恢复的失效才要求重新开始。
      if (
        (session.state !== "ready" && session.state !== "refresh_required") ||
        session.material === undefined
      ) {
        throw new AppError("precondition_failed", "认证会话尚未就绪");
      }
      const account = this.requireAccount(session.account_id);
      assertAccountActive(account);
      const descriptor = session.strategy.descriptor;
      if (
        !descriptor.capabilities.includes("refresh") ||
        !isRefreshDue(session.material.expires_at, descriptor.refresh_margin_ms, now)
      ) {
        if (!descriptor.capabilities.includes("refresh")) {
          throw new AppError("precondition_failed", "认证策略不支持刷新");
        }
        return this.projectSession(session, account, now);
      }

      const refresh = this.requireMethod(
        session.strategy,
        "refresh",
        session.strategy.refresh,
      );
      let material: AuthTokenMaterial;
      try {
        material = refresh(session.material, now);
      } catch {
        this.failSession(session, now, "refresh_failed");
        return this.projectSession(session, account, now);
      }
      if (!validMaterial(material, now)) {
        this.failSession(session, now, "refresh_failed");
        return this.projectSession(session, account, now);
      }
      session.material = material;
      // 旧材料的主体证明不能沿用；新材料与当前账户重新匹配前不得授权。
      session.state = "pending_verification";
      session.subject_state = "not_checked";
      if (!this.verifySessionSubject(session, material, account, now)) {
        return this.projectSession(session, account, now);
      }
      session.diagnostics.delete("refresh_failed");
      // AUDIT-42：换到新令牌后旧到期诊断不再成立。
      session.diagnostics.delete("token_expired");
      bumpSession(session, now);
      this.deps.logger.info("auth.refreshed", {
        entity_kind: "auth_session",
        account_id: session.account_id,
        state: session.state,
        revision: session.revision,
      });
      return this.projectSession(session, account, now);
    });
  }

  revoke(actor: unknown, input: unknown): AuthSessionStatus {
    requireActor(actor);
    const parsed = parseInput(accountAuthSessionInputSchema, input);
    return runCommand(this.deps, "revokeAccountAuth", () => {
      const now = this.deps.clock.now();
      const session = this.requireSession(parsed.session_id);
      const account = this.requireAccount(session.account_id);
      if (session.state !== "revoked") {
        const material = session.material;
        const revoke = session.strategy.revoke;
        if (
          material !== undefined &&
          session.strategy.descriptor.capabilities.includes("revoke") &&
          revoke !== undefined
        ) {
          try {
            revoke.call(session.strategy, material, now);
          } catch {
            // 本地撤销仍然生效；远端结果未知，只记录稳定诊断，不自动重试。
            session.diagnostics.add("remote_revoke_failed");
          }
        }
        session.state = "revoked";
        session.material = undefined;
        session.challenge = undefined;
        bumpSession(session, now);
        this.deps.logger.info("auth.revoked", {
          entity_kind: "auth_session",
          account_id: session.account_id,
          state: session.state,
          revision: session.revision,
        });
      }
      return this.projectSession(session, account, now);
    });
  }

  getStatus(actor: unknown, input: unknown): AuthSessionStatus {
    requireActor(actor);
    const parsed = parseInput(accountAuthSessionInputSchema, input);
    return runCommand(this.deps, "getAccountAuthStatus", () => {
      const now = this.deps.clock.now();
      const session = this.requireSession(parsed.session_id);
      const account = this.requireAccount(session.account_id);
      return this.projectSession(session, account, now);
    });
  }

  /**
   * 只读会话投影：不保留令牌、主体原文或凭据标识。
   *
   * 供派发与来源轮询检查使用；不单独记录命令，也不代表任何
   * 外部认证已发生。账户记录缺失时抛 `precondition_failed`。
   */
  sessionsForAccount(accountId: string): readonly AuthSessionStatus[] {
    const account = this.requireAccount(accountId);
    const now = this.deps.clock.now();
    return [...this.sessions.values()]
      .filter((session) => session.account_id === accountId)
      .sort(
        (left, right) =>
          left.purpose.localeCompare(right.purpose) ||
          left.strategy.descriptor.strategy_id.localeCompare(
            right.strategy.descriptor.strategy_id,
          ) ||
          left.session_id.localeCompare(right.session_id),
      )
      .map((session) => this.projectSession(session, account, now));
  }

  listMaintenance(actor: unknown): AccountAuthMaintenanceView {
    requireActor(actor);
    return runCommand(this.deps, "getAccountAuthMaintenance", () => {
      const now = this.deps.clock.now();
      return this.deps.store.read((tx) => {
        const accounts = tx.listAccounts();
        const credentials = tx.listCredentials();
        const entries = accounts
          .map((account) =>
            this.maintenanceEntry(
              account,
              credentials,
              now,
              readObjectText(tx, account.subject_fingerprint_ref, ""),
            ),
          )
          .sort((left, right) =>
            left.account_id.localeCompare(right.account_id),
          );
        return {
          generated_at: now,
          token_storage: "process_memory" as const,
          entries,
        };
      });
    });
  }

  private maintenanceEntry(
    account: AccountConnection,
    credentials: readonly CredentialMetadata[],
    now: string,
    fingerprint: string,
  ): AccountAuthMaintenanceEntry {
    const sessions = [...this.sessions.values()]
      .filter((session) => session.account_id === account.account_id)
      .sort(
        (left, right) =>
          left.purpose.localeCompare(right.purpose) ||
          left.session_id.localeCompare(right.session_id),
      )
      .map((session) => this.projectSession(session, account, now, fingerprint));
    const diagnostics = new Set<AuthDiagnostic>();
    for (const session of sessions) {
      for (const diagnostic of session.diagnostics) {
        diagnostics.add(diagnostic);
      }
    }
    const accountDiagnostic = accountAuthDiagnostic(account.state);
    if (accountDiagnostic !== undefined) {
      diagnostics.add(accountDiagnostic);
    }
    const matching = credentials.filter(
      (entry) =>
        entry.account_id === account.account_id &&
        entry.connector_id === account.connector_id,
    );
    const kinds: CredentialKind[] = CREDENTIAL_KINDS.filter((kind) =>
      matching.some((entry) => entry.kind === kind),
    );
    const authenticatedAt = sessions
      .map((session) => session.authenticated_at)
      .filter((value): value is string => value !== undefined);
    const lastAuthenticatedAt =
      authenticatedAt.length === 0
        ? undefined
        : authenticatedAt.reduce((latest, value) =>
            Date.parse(value) > Date.parse(latest) ? value : latest,
          );
    return {
      account_id: account.account_id,
      service: account.service,
      connector_id: account.connector_id,
      state: account.state,
      health: account.health,
      authentication: sessions.some(
        (session) => session.state === "ready" && session.transport === "synthetic",
      )
        ? "synthetic_strategy"
        : "not_checked",
      subject_verified: sessions.some(
        (session) => session.subject_state === "verified",
      ),
      credential_kinds: kinds,
      credential_metadata_expired: matching.some(
        (entry) =>
          entry.expires_at !== undefined &&
          Date.parse(entry.expires_at) <= Date.parse(now),
      ),
      last_authenticated_at: lastAuthenticatedAt,
      needs_human_action:
        sessions.some((session) => session.needs_human_action) ||
        account.health === "needs_reauth" ||
        account.state !== "active",
      sessions,
      diagnostics: [...diagnostics].sort(),
      updated_at: now,
    };
  }

  private projectSession(
    session: LiveAuthSession,
    account: AccountConnection,
    now: string,
    fingerprint?: string | undefined,
  ): AuthSessionStatus {
    this.expireIfNeeded(session, now);
    if (
      session.state === "needs_user_action" &&
      session.challenge !== undefined &&
      isExpiredAt(session.challenge.expires_at, now)
    ) {
      session.challenge = undefined;
      session.state = "reauth_required";
      session.diagnostics.add("challenge_expired");
      bumpSession(session, now);
    }
    const descriptor = session.strategy.descriptor;
    const expiresAt = session.material?.expires_at;
    // AUDIT-35：主体或连接器在核验后发生变化，视为需要重新核验；
    // 不能因为缓存里还是 `verified` 就继续授权写。指纹由调用方按需传入。
    const bindingDrifted =
      session.subject_state === "verified" &&
      !this.subjectBindingMatches(
        session,
        account,
        fingerprint ?? this.subjectFingerprintOf(account),
      );
    const subjectState: AuthSubjectState = bindingDrifted
      ? "changed"
      : session.subject_state;
    const authorization = authAuthorization(
      {
        state: session.state,
        purpose: session.purpose,
        subject_state: subjectState,
        account_state: account.state,
        expires_at: expiresAt,
      },
      now,
    );
    const challenge =
      session.state === "needs_user_action" ? session.challenge : undefined;
    const diagnostics = new Set<AuthDiagnostic>(session.diagnostics);
    const accountDiagnostic = accountAuthDiagnostic(account.state);
    if (accountDiagnostic !== undefined) {
      diagnostics.add(accountDiagnostic);
    }
    return {
      session_id: session.session_id,
      account_id: session.account_id,
      strategy_id: descriptor.strategy_id,
      auth_kind: descriptor.auth_kind,
      transport: descriptor.transport,
      purpose: session.purpose,
      state: session.state,
      // 主体绑定漂移时投影为 `changed`，与授权判定保持一致。
      subject_state: subjectState,
      read_authorized: authorization.read_authorized,
      write_authorized: authorization.write_authorized,
      needs_human_action:
        authNeedsHumanAction(session.state) ||
        account.health === "needs_reauth" ||
        account.state !== "active",
      blocked_by_account: account.state !== "active",
      user_action: challenge?.user_action,
      challenge_expires_at: challenge?.expires_at,
      authenticated_at: session.authenticated_at,
      token_expires_at: expiresAt,
      refresh_due_at:
        expiresAt !== undefined &&
        descriptor.capabilities.includes("refresh")
          ? refreshDueAt(expiresAt, descriptor.refresh_margin_ms)
          : undefined,
      diagnostics: [...diagnostics].sort(),
      revision: session.revision,
      updated_at: session.updated_at,
    };
  }

  /**
   * AUDIT-35：核验记录是否仍匹配当前账户。
   *
   * 比较核验时的主体指纹与连接器身份；旧会话没有绑定记录时按“未绑定”
   * 处理，要求重新核验而不是默认放行。指纹由调用方传入，避免在既有
   * 只读事务内再次开启读取。
   */
  private subjectBindingMatches(
    session: LiveAuthSession,
    account: AccountConnection,
    fingerprint: string,
  ): boolean {
    if (
      session.verified_subject_digest === undefined ||
      session.verified_connector_id === undefined
    ) {
      return false;
    }
    if (session.verified_connector_id !== account.connector_id) {
      return false;
    }
    return (
      fingerprint.length > 0 && fingerprint === session.verified_subject_digest
    );
  }

  /**
   * 读取账户主体指纹。
   *
   * 只在没有显式传入时调用；`listMaintenance` 已在事务内，会把指纹传入，
   * 避免嵌套事务错误。
   */
  private subjectFingerprintOf(account: AccountConnection): string {
    try {
      return this.deps.store.read((tx) =>
        readObjectText(tx, account.subject_fingerprint_ref, ""),
      );
    } catch {
      // 读取失败按“无法确认”处理：绑定检查随失败关闭。
      return "";
    }
  }

  /**
   * AUDIT-42：按材料到期结果处置会话。
   *
   * 访问令牌过期但策略可刷新时转入 `refresh_required`：不销毁材料、不授予
   * 读写，也不要求用户重新登录；`refresh` 沿既有路径换新令牌回到 `ready`。
   * 只有不可恢复的失效才转 `reauth_required`。这样 `getStatus` 不会偶然
   * 夺走一次合法刷新机会，查询与直接刷新的结果一致。
   */
  private expireIfNeeded(session: LiveAuthSession, now: string): void {
    // 只有已拿到材料的阶段才谈“令牌到期”；等待用户操作/撤销/已要求重认证
    // 的会话保持原状态，不在这里改写。
    if (
      session.state !== "ready" &&
      session.state !== "pending_verification"
    ) {
      return;
    }
    const material = session.material;
    const outcome = authExpiryOutcome({
      has_material: material !== undefined,
      expires_at: material?.expires_at,
      refreshable:
        material?.refresh_token !== undefined &&
        session.strategy.descriptor.capabilities.includes("refresh"),
      now,
    });
    if (outcome === "terminal") {
      this.failSession(session, now, "token_expired");
      return;
    }
    if (outcome === "refreshable") {
      session.state = "refresh_required";
      session.diagnostics.add("token_expired");
      bumpSession(session, now);
    }
  }

  /** 只复核材料与账户绑定；成功的命令、revision 和事件仍由调用方维护。 */
  private verifySessionSubject(
    session: LiveAuthSession,
    material: AuthTokenMaterial,
    account: AccountConnection,
    now: string,
  ): boolean {
    const verify = this.requireMethod(
      session.strategy,
      "verify_subject",
      session.strategy.verifySubject,
    );
    let observed: string;
    try {
      observed = verify(material, now);
    } catch {
      this.failSession(session, now, "subject_check_failed", "check_failed");
      return false;
    }
    if (typeof observed !== "string" || observed.trim().length === 0) {
      this.failSession(session, now, "subject_check_failed", "check_failed");
      return false;
    }
    const fingerprint = this.deps.store.read((tx) =>
      readObjectText(tx, account.subject_fingerprint_ref, ""),
    );
    if (fingerprint.length === 0) {
      this.failSession(session, now, "subject_check_failed", "check_failed");
      return false;
    }
    // 通用连接器账户的指纹包含连接器标识；邮件等专用账户使用主体本身。
    if (
      digestParts([observed]) !== fingerprint &&
      digestParts([account.connector_id, observed]) !== fingerprint
    ) {
      this.failSession(session, now, "subject_changed", "changed");
      this.deps.logger.warn("auth.subject_changed", {
        entity_kind: "auth_session",
        account_id: session.account_id,
        state: session.state,
        revision: session.revision,
      });
      return false;
    }
    session.state = "ready";
    session.subject_state = "verified";
    // 记录核验当时的绑定：账户主体或连接器变化后必须重新核验。
    session.verified_subject_digest = fingerprint;
    session.verified_connector_id = account.connector_id;
    session.authenticated_at = now;
    return true;
  }

  private failSession(
    session: LiveAuthSession,
    now: string,
    diagnostic: AuthDiagnostic,
    subjectState?: AuthSubjectState,
  ): void {
    session.state = "reauth_required";
    session.material = undefined;
    session.challenge = undefined;
    if (subjectState !== undefined) {
      session.subject_state = subjectState;
    }
    session.diagnostics.add(diagnostic);
    bumpSession(session, now);
  }

  private requireSession(sessionId: string): LiveAuthSession {
    const session = this.sessions.get(sessionId);
    if (session === undefined) {
      throw new AppError("precondition_failed", "认证会话不存在");
    }
    return session;
  }

  private findByPurpose(
    accountId: string,
    strategyId: string,
    purpose: AuthSessionPurpose,
  ): LiveAuthSession | undefined {
    for (const session of this.sessions.values()) {
      if (
        session.account_id === accountId &&
        session.strategy.descriptor.strategy_id === strategyId &&
        session.purpose === purpose
      ) {
        return session;
      }
    }
    return undefined;
  }

  private pruneRevoked(): void {
    for (const [sessionId, session] of this.sessions) {
      if (session.state === "revoked") {
        this.sessions.delete(sessionId);
      }
    }
  }

  /**
   * AUDIT-36：核对策略是否被宿主登记用于该服务、连接器与用途。
   *
   * 未注入任何范围时保持既有行为；一旦注入，未登记组合一律失败关闭，
   * 不允许“同 auth_kind 即可跨服务复用”。
   */
  private assertStrategyScope(
    strategy: AuthStrategy,
    account: AccountConnection,
    purpose: AuthSessionPurpose,
  ): void {
    if (this.scopes.size === 0) {
      return;
    }
    const scope = this.scopes.get(strategy.descriptor.strategy_id);
    if (scope === undefined) {
      throw new AppError("precondition_failed", "认证策略未登记适用服务");
    }
    if (!scope.services.includes(account.service)) {
      throw new AppError("precondition_failed", "认证策略不适用于该服务");
    }
    if (
      scope.connector_ids !== undefined &&
      !scope.connector_ids.includes(account.connector_id)
    ) {
      throw new AppError("precondition_failed", "认证策略不适用于该连接器");
    }
    if (!scope.purposes.includes(purpose)) {
      throw new AppError("precondition_failed", "认证策略不适用于该用途");
    }
  }

  private requireAccount(accountId: string): AccountConnection {
    const account = this.deps.store.read((tx) => tx.findAccount(accountId));
    if (account === undefined) {
      throw new AppError("precondition_failed", "账户连接不存在");
    }
    return account;
  }

  private requireStrategy(strategyId: string): AuthStrategy {
    const strategy = this.strategies.get(strategyId);
    if (strategy === undefined) {
      throw new AppError("precondition_failed", "认证策略未注册");
    }
    return strategy;
  }

  private requireMethod<T extends (...args: never[]) => unknown>(
    strategy: AuthStrategy,
    capability: AuthCapability,
    method: T | undefined,
  ): T {
    if (
      !strategy.descriptor.capabilities.includes(capability) ||
      method === undefined
    ) {
      throw new AppError("precondition_failed", `认证策略不支持 ${capability}`);
    }
    return method.bind(strategy) as T;
  }
}

function bumpSession(session: LiveAuthSession, now: string): void {
  session.revision += 1;
  session.updated_at = now;
}

function assertAccountActive(account: AccountConnection): void {
  if (account.state === "active") {
    return;
  }
  const code: ErrorCode =
    account.state === "paused"
      ? "account_paused"
      : account.state === "expired"
        ? "account_expired"
        : account.state === "revoked"
          ? "account_revoked"
          : "precondition_failed";
  throw new AppError(code, "账户当前不可执行认证");
}

function validateStrategy(strategy: AuthStrategy): void {
  const descriptor = strategy.descriptor;
  if (!STRATEGY_ID_PATTERN.test(descriptor.strategy_id)) {
    throw new AppError("invalid_request", "认证策略标识无效");
  }
  if (descriptor.capabilities.length === 0) {
    throw new AppError("invalid_request", "认证策略必须声明至少一个能力");
  }
  if (new Set(descriptor.capabilities).size !== descriptor.capabilities.length) {
    throw new AppError("invalid_request", "认证策略能力重复");
  }
  if (
    !Number.isInteger(descriptor.challenge_ttl_ms) ||
    descriptor.challenge_ttl_ms <= 0 ||
    !Number.isInteger(descriptor.session_ttl_ms) ||
    descriptor.session_ttl_ms <= 0 ||
    !Number.isInteger(descriptor.refresh_margin_ms) ||
    descriptor.refresh_margin_ms < 0 ||
    descriptor.refresh_margin_ms >= descriptor.session_ttl_ms
  ) {
    throw new AppError("invalid_request", "认证策略期限无效");
  }
  for (const capability of descriptor.capabilities) {
    if (strategyMethod(strategy, capability) === undefined) {
      throw new AppError("invalid_request", "认证策略能力缺少实现");
    }
  }
}

function strategyMethod(
  strategy: AuthStrategy,
  capability: AuthCapability,
): unknown {
  switch (capability) {
    case "begin":
      return strategy.begin;
    case "complete":
      return strategy.complete;
    case "refresh":
      return strategy.refresh;
    case "revoke":
      return strategy.revoke;
    case "verify_subject":
      return strategy.verifySubject;
  }
}

function validChallenge(
  material: AuthChallengeMaterial,
  strategy: AuthStrategy,
  now: string,
): boolean {
  const expires = Date.parse(material.expires_at);
  const nowMs = Date.parse(now);
  return (
    material.challenge_token.trim().length > 0 &&
    isInstant(material.expires_at) &&
    expires > nowMs &&
    expires <= nowMs + strategy.descriptor.challenge_ttl_ms
  );
}

function validMaterial(material: AuthTokenMaterial, now: string): boolean {
  return (
    material.access_token.trim().length > 0 &&
    material.subject.trim().length > 0 &&
    (material.refresh_token === undefined ||
      material.refresh_token.trim().length > 0) &&
    isInstant(material.expires_at) &&
    Date.parse(material.expires_at) > Date.parse(now)
  );
}
