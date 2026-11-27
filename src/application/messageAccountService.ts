/**
 * NEXT-11 L0 合成消息账户。
 *
 * 只创建显式 `synthetic_*` 账户，subject 为合成标识；不接入真实登录态、
 * Cookie、凭据或真实消息平台。状态迁移复用账户域的暂停/撤销规则。
 */

import { z } from "zod";
import { AppError } from "../contracts/errors.js";
import {
  SYNTHETIC_ACCOUNT_PREFIX,
  type AccountConnection,
} from "../contracts/action.js";
import { PERSONAL_SCOPE } from "../contracts/common.js";
import {
  normalizeSyntheticSubject,
  pauseAccount,
  revokeAccount,
} from "../domain/account.js";
import { parseInput } from "../contracts/schemas.js";
import {
  appendActivity,
  digestParts,
  insertBrokerObject,
  insertPrivateObject,
  requireActor,
  runCommand,
  type ApplicationDeps,
} from "./support.js";

const accountIdSchema = z
  .string()
  .min(SYNTHETIC_ACCOUNT_PREFIX.length + 1)
  .max(128)
  .refine(
    (value) => /^synthetic_[a-z0-9_-]+$/u.test(value),
    "invalid_synthetic_account_id",
  );

const connectSchema = z.strictObject({
  account_id: accountIdSchema,
  subject: z.string().min(1).max(320),
  connector_id: z.literal("fake-message"),
});

const connectVerifiedSchema = z.strictObject({
  account_id: z
    .string()
    .min(1)
    .max(128)
    .refine(
      (value) => !/[\u0000-\u001f\u007f]|\s/u.test(value),
      "invalid_account_id",
    ),
  subject: z
    .string()
    .min(1)
    .max(320)
    .refine(
      (value) => !/[\u0000-\u001f\u007f]/u.test(value),
      "invalid_account_subject",
    ),
  connector_id: z.literal("feishu-im"),
});

const transitionSchema = z.strictObject({
  account_id: accountIdSchema,
  expected_revision: z.number().int().min(1),
});

export class MessageAccountService {
  constructor(
    private readonly deps: ApplicationDeps,
    private readonly connectorId: string,
  ) {}

  connectSynthetic(actor: unknown, input: unknown): AccountConnection {
    requireActor(actor);
    const parsed = parseInput(connectSchema, input);
    return runCommand(this.deps, "connectSyntheticMessageAccount", () => {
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
          service: "message",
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

  /** 组合根在用户授权完成后登记真实消息账户；手机不能调用此入口。 */
  ensureVerified(actor: unknown, input: unknown): AccountConnection {
    requireActor(actor);
    const parsed = parseInput(connectVerifiedSchema, input);
    return runCommand(this.deps, "connectVerifiedMessageAccount", () => {
      const now = this.deps.clock.now();
      return this.deps.store.transaction((tx) => {
        if (parsed.connector_id !== this.connectorId) {
          throw new AppError("precondition_failed", "连接器与消息账户不匹配");
        }
        const existing = tx.findAccount(parsed.account_id);
        if (existing !== undefined) {
          const subject = tx.getObject(existing.subject_ref).content;
          if (
            existing.service === "message" &&
            existing.connector_id === parsed.connector_id &&
            subject === parsed.subject
          ) {
            return existing;
          }
          throw new AppError("request_id_conflict", "该消息账户已绑定其他主体");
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
          digestParts([parsed.subject]),
          "derived-restricted",
          now,
        );
        const account: AccountConnection = {
          account_id: parsed.account_id,
          revision: 1,
          generation: 1,
          service: "message",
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
    return this.transition(
      actor,
      input,
      "pauseAccount",
      "account.paused",
      pauseAccount,
    );
  }

  revoke(actor: unknown, input: unknown): AccountConnection {
    return this.transition(
      actor,
      input,
      "revokeAccount",
      "account.revoked",
      revokeAccount,
    );
  }

  private transition(
    actor: unknown,
    input: unknown,
    command: "pauseAccount" | "revokeAccount",
    event: "account.paused" | "account.revoked",
    apply: (
      account: AccountConnection,
      expectedRevision: number,
      now: string,
    ) => AccountConnection,
  ): AccountConnection {
    requireActor(actor);
    const parsed = parseInput(transitionSchema, input);
    return runCommand(this.deps, command, () => {
      const now = this.deps.clock.now();
      return this.deps.store.transaction((tx) => {
        const account = tx.findAccount(parsed.account_id);
        if (account === undefined) {
          throw new AppError("precondition_failed", "账户连接不存在");
        }
        if (account.service !== "message") {
          throw new AppError("precondition_failed", "账户不是消息账户");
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
          account_id: updated.account_id,
          state: updated.state,
          revision: updated.revision,
        });
        return updated;
      });
    });
  }
}
