/**
 * 宿主凭据保险库用例。
 *
 * 秘密只写入宿主 SecretStore（Windows 凭据管理器），私有库仅保存元数据：
 * 凭据 id、账户/连接器绑定、种类、范围与到期时间。日志、活动记录和返回值
 * 都不包含密码、令牌或 Cookie。
 *
 * put/remove/list/describe 需要本机 actor；use 只向宿主控制的连接器提供短
 * 生命周期回调，调用方不能把秘密带出回调，也不能写入对象、事件或错误信息。
 *
 * 同一 account/connector/kind 的再次写入视为轮换：保留 credential_id，
 * 覆盖 OS 中的秘密并更新范围与到期时间，避免每次使用都重新配置。
 */

import {
  CREDENTIAL_PURPOSES,
  type CredentialMetadata,
  type CredentialPurpose,
} from "../contracts/credential.js";
import { AppError, toAppError } from "../contracts/errors.js";
import { makeCredentialId, type CredentialId } from "../contracts/ids.js";
import {
  credentialPutInputSchema,
  credentialRefInputSchema,
  parseInput,
} from "../contracts/schemas.js";
import type { CredentialVault } from "../ports/credentialVault.js";
import type { SecretStore } from "../ports/secretStore.js";
import {
  appendActivity,
  requireActor,
  runCommand,
  runCommandAsync,
  type ApplicationDeps,
} from "./support.js";

export class CredentialVaultService implements CredentialVault {
  constructor(
    private readonly deps: ApplicationDeps,
    private readonly secrets: SecretStore,
  ) {}

  async put(actor: unknown, input: unknown): Promise<CredentialMetadata> {
    requireActor(actor);
    const parsed = parseInput(credentialPutInputSchema, input);
    return runCommandAsync(this.deps, "putCredential", () =>
      this.writeSecret(parsed),
    );
  }

  async use<T>(
    credentialId: CredentialId,
    purpose: CredentialPurpose,
    action: (secret: string) => T | Promise<T>,
  ): Promise<T> {
    if (!isCredentialPurpose(purpose)) {
      throw new AppError("invalid_request", "凭据用途无效");
    }
    const metadata = this.requireMetadata(credentialId);
    this.assertUsable(metadata, purpose);
    const secret = await this.secrets.get(secretTarget(credentialId));
    if (secret === null) {
      throw new AppError("reauth_required", "凭据材料缺失，需要重新认证");
    }
    return action(secret);
  }

  async remove(actor: unknown, input: unknown): Promise<CredentialMetadata> {
    requireActor(actor);
    const parsed = parseInput(credentialRefInputSchema, input);
    return runCommandAsync(this.deps, "removeCredential", async () => {
      const metadata = this.requireMetadata(
        makeCredentialId(parsed.credential_id),
      );
      const target = secretTarget(metadata.credential_id);
      await this.secrets.delete(target);
      if ((await this.secrets.get(target)) !== null) {
        throw new AppError("internal_error", "凭据材料未能删除");
      }
      const now = this.deps.clock.now();
      this.deps.store.transaction((tx) => {
        if (tx.findCredential(metadata.credential_id) === undefined) {
          throw new AppError("precondition_failed", "凭据元数据不存在");
        }
        tx.deleteCredential(metadata.credential_id);
        appendActivity(
          this.deps,
          tx,
          now,
          "credential.removed",
          "credential",
          metadata.credential_id,
          1,
          1,
        );
      });
      this.deps.logger.info("credential.removed", {
        entity_kind: "credential",
      });
      return metadata;
    });
  }

  list(actor: unknown, accountId?: string): readonly CredentialMetadata[] {
    requireActor(actor);
    return this.deps.store.read((tx) => tx.listCredentials(accountId));
  }

  describe(actor: unknown, input: unknown): CredentialMetadata | undefined {
    requireActor(actor);
    const parsed = parseInput(credentialRefInputSchema, input);
    return this.deps.store.read((tx) =>
      tx.findCredential(makeCredentialId(parsed.credential_id)),
    );
  }

  /**
   * 仅更新本机凭据范围声明，不读取或改写秘密。
   * 用于用户明确授权扩展写范围后，避免要求重复粘贴令牌。
   */
  grantScopes(actor: unknown, input: {
    readonly account_id: string;
    readonly connector_id: string;
    readonly kind: CredentialMetadata['kind'];
    readonly scopes: readonly string[];
  }): CredentialMetadata {
    requireActor(actor);
    return runCommand(this.deps, 'grantCredentialScopes', () => {
      const now = this.deps.clock.now();
      const existing = this.deps.store.read((tx) =>
        tx.findCredentialByBinding(input.account_id, input.connector_id, input.kind),
      );
      if (existing === undefined) {
        throw new AppError('precondition_failed', '凭据不存在');
      }
      const next: CredentialMetadata = {
        ...existing,
        scopes: [...input.scopes],
        updated_at: now,
      };
      this.deps.store.transaction((tx) => tx.updateCredential(next));
      return next;
    });
  }

  private async writeSecret(input: {
    readonly account_id: string;
    readonly connector_id: string;
    readonly kind: CredentialMetadata["kind"];
    readonly secret: string;
    readonly scopes?: readonly string[] | undefined;
    readonly expires_at?: string | undefined;
  }): Promise<CredentialMetadata> {
    const now = this.deps.clock.now();
    const account = this.deps.store.read((tx) =>
      tx.findAccount(input.account_id),
    );
    if (account === undefined) {
      throw new AppError("precondition_failed", "账户连接不存在");
    }
    if (account.connector_id !== input.connector_id) {
      throw new AppError("precondition_failed", "连接器与账户不匹配");
    }
    if (account.state !== "active") {
      throw accountStateError(account.state);
    }
    if (input.expires_at !== undefined && input.expires_at <= now) {
      throw new AppError("precondition_failed", "凭据到期时间已过去");
    }

    const existing = this.deps.store.read((tx) =>
      tx.findCredentialByBinding(
        input.account_id,
        input.connector_id,
        input.kind,
      ),
    );
    const credentialId =
      existing?.credential_id ?? makeCredentialId(this.deps.ids.next("credential"));
    const metadata: CredentialMetadata = {
      credential_id: credentialId,
      account_id: input.account_id,
      connector_id: input.connector_id,
      kind: input.kind,
      scopes: [...(input.scopes ?? existing?.scopes ?? [])],
      created_at: existing?.created_at ?? now,
      updated_at: now,
      ...(input.expires_at === undefined
        ? existing?.expires_at === undefined
          ? {}
          : { expires_at: existing.expires_at }
        : { expires_at: input.expires_at }),
    };

    const target = secretTarget(credentialId);
    await this.secrets.set(target, input.secret);
    try {
      this.deps.store.transaction((tx) => {
        if (tx.findAccount(input.account_id) === undefined) {
          throw new AppError("precondition_failed", "账户连接不存在");
        }
        if (existing === undefined) {
          tx.insertCredential(metadata);
        } else {
          tx.updateCredential(metadata);
        }
        appendActivity(
          this.deps,
          tx,
          now,
          existing === undefined ? "credential.added" : "credential.rotated",
          "credential",
          credentialId,
          1,
          1,
        );
      });
    } catch (error) {
      if (existing === undefined) {
        try {
          await this.secrets.delete(target);
        } catch {
          // 元数据未写入；清理失败只会留下无引用的 OS 条目，不含账户信息。
        }
      }
      throw toAppError(error);
    }
    this.deps.logger.info(
      existing === undefined ? "credential.added" : "credential.rotated",
      { entity_kind: "credential" },
    );
    return metadata;
  }

  private requireMetadata(credentialId: CredentialId): CredentialMetadata {
    const metadata = this.deps.store.read((tx) =>
      tx.findCredential(credentialId),
    );
    if (metadata === undefined) {
      throw new AppError("precondition_failed", "凭据不存在");
    }
    return metadata;
  }

  private assertUsable(
    metadata: CredentialMetadata,
    purpose: CredentialPurpose,
  ): void {
    if (
      metadata.expires_at !== undefined &&
      metadata.expires_at <= this.deps.clock.now()
    ) {
      throw new AppError("account_expired", "凭据已过期，需要重新认证");
    }
    const account = this.deps.store.read((tx) =>
      tx.findAccount(metadata.account_id),
    );
    if (account === undefined) {
      throw new AppError("precondition_failed", "账户连接不存在");
    }
    if (account.state !== "active") {
      throw accountStateError(account.state);
    }
    if (account.connector_id !== metadata.connector_id) {
      throw new AppError("precondition_failed", "连接器与账户不匹配");
    }
    if (purpose === "write" && !metadata.scopes.includes("write")) {
      throw new AppError("scope_denied", "该凭据未授予写范围");
    }
  }
}

function secretTarget(credentialId: CredentialId): string {
  return `credential:${credentialId}`;
}

function isCredentialPurpose(value: unknown): value is CredentialPurpose {
  return (
    typeof value === "string" &&
    (CREDENTIAL_PURPOSES as readonly string[]).includes(value)
  );
}

function accountStateError(state: string): AppError {
  if (state === "revoked") {
    return new AppError("account_revoked");
  }
  if (state === "expired") {
    return new AppError("account_expired");
  }
  if (state === "paused") {
    return new AppError("account_paused");
  }
  return new AppError("precondition_failed", "账户尚未激活");
}
