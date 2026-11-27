/**
 * 非邮件连接器账户接入用例。
 *
 * 账户由宿主入口在注册表中确认 manifest 后创建；service 取自 manifest，
 * 不接受调用方自报。主体只保存连接器实例标识（例如课程站点主机），
 * 真实登录名、密码与令牌不进入账户对象。
 */

import type { AccountConnection } from "../contracts/action.js";
import { AppError } from "../contracts/errors.js";
import { PERSONAL_SCOPE } from "../contracts/common.js";
import {
  connectorAccountConnectInputSchema,
  connectorAccountRefInputSchema,
  parseInput,
} from "../contracts/schemas.js";
import {
  expireAccount,
  pauseAccount,
  resumeAccount,
  revokeAccount,
} from "../domain/account.js";
import type { ConnectorRegistry } from "./connectorRegistry.js";
import {
  appendActivity,
  digestParts,
  insertBrokerObject,
  insertPrivateObject,
  requireActor,
  runCommand,
  type ApplicationDeps,
} from "./support.js";

export class ConnectorAccountService {
  constructor(
    private readonly deps: ApplicationDeps,
    private readonly registry: ConnectorRegistry,
  ) {}

  connect(actor: unknown, input: unknown): AccountConnection {
    requireActor(actor);
    const parsed = parseInput(connectorAccountConnectInputSchema, input);
    const manifest = this.registry.require(parsed.connector_id);
    return runCommand(this.deps, "connectConnectorAccount", () => {
      const now = this.deps.clock.now();
      return this.deps.store.transaction((tx) => {
        if (tx.findAccount(parsed.account_id) !== undefined) {
          throw new AppError("request_id_conflict", "该账户已连接");
        }
        const subjectRef = insertPrivateObject(
          this.deps,
          tx,
          "account_subject",
          parsed.subject,
          now,
        );
        const fingerprintRef = insertBrokerObject(
          this.deps,
          tx,
          "account_subject_fingerprint",
          digestParts([parsed.connector_id, parsed.subject]),
          "derived-restricted",
          now,
        );
        const account: AccountConnection = {
          account_id: parsed.account_id,
          revision: 1,
          generation: 1,
          service: manifest.service,
          connector_id: manifest.connector_id,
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
    const parsed = parseInput(connectorAccountRefInputSchema, input);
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
