/**
 * 合成账户连接用例。
 *
 * R3 只支持显式合成的邮箱账户：账户 id 带 `synthetic_` 前缀，主体是合成地址，
 * 不接入真实登录态、Cookie 或凭据。暂停/恢复/过期/撤销都是本地受控状态。
 */

import { AppError } from "../contracts/errors.js";
import type { AccountConnection } from "../contracts/action.js";
import { PERSONAL_SCOPE } from "../contracts/common.js";
import {
  expireAccount,
  normalizeSyntheticSubject,
  pauseAccount,
  resumeAccount,
  revokeAccount,
} from "../domain/account.js";
import {
  accountConnectDeclaredInputSchema,
  accountConnectSyntheticInputSchema,
  accountRefInputSchema,
  parseInput,
} from "../contracts/schemas.js";
import {
  appendActivity,
  digestParts,
  insertBrokerObject,
  insertPrivateObject,
  requireActor,
  runCommand,
  type ApplicationDeps,
} from "./support.js";

export class AccountService {
  constructor(
    private readonly deps: ApplicationDeps,
    private readonly connectorId: string,
  ) {}

  connectSynthetic(actor: unknown, input: unknown): AccountConnection {
    requireActor(actor);
    const parsed = parseInput(accountConnectSyntheticInputSchema, input);
    return runCommand(this.deps, "connectSyntheticAccount", () => {
      const now = this.deps.clock.now();
      const subject = normalizeSyntheticSubject(parsed.subject);

      return this.deps.store.transaction((tx) => {
        if (parsed.connector_id !== this.connectorId) {
          throw new AppError("precondition_failed", "连接器与合成账户不匹配");
        }
        if (tx.findAccount(parsed.account_id) !== undefined) {
          throw new AppError("request_id_conflict", "该合成账户已连接");
        }
        const subjectRef = insertPrivateObject(
          this.deps,
          tx,
          "account_subject",
          subject,
          now,
        );
        const fingerprintRef = insertBrokerObject(
          this.deps,
          tx,
          "account_subject_fingerprint",
          digestParts([subject]),
          "derived-restricted",
          now,
        );
        const account: AccountConnection = {
          account_id: parsed.account_id,
          revision: 1,
          generation: 1,
          service: "email",
          connector_id: parsed.connector_id,
          subject_ref: subjectRef,
          subject_fingerprint_ref: fingerprintRef,
          state: "active",
          scopes: [
            { scope_id: parsed.account_id, scope_kind: "account" },
            PERSONAL_SCOPE,
          ],
          consent_version: 1,
          last_verified_at: now,
          health: "healthy",
          created_at: now,
          updated_at: now,
        };
        tx.insertAccount(account);
        appendActivity(
          this.deps,
          tx,
          now,
          "account.connected",
          "account",
          account.account_id,
          account.revision,
          account.generation,
        );
        this.deps.logger.info("account.connected", {
          entity_kind: "account",
          state: account.state,
          revision: account.revision,
        });
        return account;
      });
    });
  }

  /**
   * 真实邮箱账户声明：用户在本机显式确认主体，连接器由宿主静态注册。
   *
   * 不验证远端身份、不保存密码；后续发信仍需逐次批准与一次性凭据。
   */
  connectDeclaredEmail(actor: unknown, input: unknown): AccountConnection {
    requireActor(actor);
    const parsed = parseInput(accountConnectDeclaredInputSchema, input);
    return runCommand(this.deps, "connectDeclaredEmailAccount", () => {
      const now = this.deps.clock.now();
      const subject = normalizeSyntheticSubject(parsed.subject);
      return this.deps.store.transaction((tx) => {
        if (parsed.connector_id !== this.connectorId) {
          throw new AppError("precondition_failed", "连接器与声明账户不匹配");
        }
        if (tx.findAccount(parsed.account_id) !== undefined) {
          throw new AppError("request_id_conflict", "该账户已连接");
        }
        const subjectRef = insertPrivateObject(
          this.deps,
          tx,
          "account_subject",
          subject,
          now,
        );
        const fingerprintRef = insertBrokerObject(
          this.deps,
          tx,
          "account_subject_fingerprint",
          digestParts([subject]),
          "derived-restricted",
          now,
        );
        const account: AccountConnection = {
          account_id: parsed.account_id,
          revision: 1,
          generation: 1,
          service: "email",
          connector_id: parsed.connector_id,
          subject_ref: subjectRef,
          subject_fingerprint_ref: fingerprintRef,
          state: "active",
          scopes: [
            { scope_id: parsed.account_id, scope_kind: "account" },
            PERSONAL_SCOPE,
          ],
          consent_version: 1,
          last_verified_at: now,
          health: "healthy",
          created_at: now,
          updated_at: now,
        };
        tx.insertAccount(account);
        appendActivity(
          this.deps,
          tx,
          now,
          "account.connected",
          "account",
          account.account_id,
          account.revision,
          account.generation,
        );
        this.deps.logger.info("account.connected", {
          entity_kind: "account",
          account_id: account.account_id,
          state: account.state,
          revision: account.revision,
        });
        return account;
      });
    });
  }

  pause(actor: unknown, input: unknown): AccountConnection {
    return this.transition(actor, input, "pauseAccount", "account.paused", pauseAccount);
  }

  resume(actor: unknown, input: unknown): AccountConnection {
    return this.transition(actor, input, "resumeAccount", "account.resumed", resumeAccount);
  }

  expire(actor: unknown, input: unknown): AccountConnection {
    return this.transition(actor, input, "expireAccount", "account.expired", expireAccount);
  }

  revoke(actor: unknown, input: unknown): AccountConnection {
    return this.transition(actor, input, "revokeAccount", "account.revoked", revokeAccount);
  }

  private transition(
    actor: unknown,
    input: unknown,
    command: "pauseAccount" | "resumeAccount" | "expireAccount" | "revokeAccount",
    event: "account.paused" | "account.resumed" | "account.expired" | "account.revoked",
    apply: (
      account: AccountConnection,
      expectedRevision: number,
      now: string,
    ) => AccountConnection,
  ): AccountConnection {
    requireActor(actor);
    const parsed = parseInput(accountRefInputSchema, input);
    return runCommand(this.deps, command, () => {
      const now = this.deps.clock.now();
      return this.deps.store.transaction((tx) => {
        const account = tx.findAccount(parsed.account_id);
        if (account === undefined) {
          throw new AppError("precondition_failed", "账户连接不存在");
        }
        const updated = apply(account, parsed.expected_revision, now);
        tx.updateAccount(updated, account.revision);
        appendActivity(
          this.deps,
          tx,
          now,
          event,
          "account",
          updated.account_id,
          updated.revision,
          updated.generation,
        );
        this.deps.logger.info(event, {
          entity_kind: "account",
          state: updated.state,
          revision: updated.revision,
        });
        return updated;
      });
    });
  }
}
