/**
 * 飞书 OAuth 在宿主秘密存储中的持久化。
 *
 * App Secret 和轮换令牌只写入 SecretStore，不进入配置、SQLite 或日志。
 * 目标名由固定前缀和不可逆摘要组成，不包含账户、地址或秘密片段。
 */

import { createHash } from "node:crypto";
import { z } from "zod";
import type { SecretStore } from "../../ports/secretStore.js";

const sessionSchema = z.strictObject({
  version: z.literal(1),
  client_id: z.string().min(1).max(256),
  account_id: z.string().min(1).max(256),
  access_token: z.string().min(1).max(16_384),
  refresh_token: z.string().min(1).max(16_384),
  expires_at: z.string().min(1).max(64),
  refresh_token_expires_at: z.string().min(1).max(64).optional(),
  granted_scopes: z.array(z.string().min(1).max(200)).min(1).max(32),
}).readonly();

export interface StoredFeishuOAuthSession {
  readonly version: 1;
  readonly client_id: string;
  readonly account_id: string;
  readonly access_token: string;
  readonly refresh_token: string;
  readonly expires_at: string;
  readonly refresh_token_expires_at?: string | undefined;
  readonly granted_scopes: readonly string[];
}

export class FeishuOAuthVault {
  constructor(private readonly secrets: SecretStore) {}

  async loadAppSecret(clientId: string): Promise<string | null> {
    return this.secrets.get(appSecretTarget(clientId));
  }

  async saveAppSecret(clientId: string, secret: string): Promise<void> {
    await this.secrets.set(appSecretTarget(clientId), secret);
  }

  async loadSession(
    clientId: string,
    accountId: string,
  ): Promise<StoredFeishuOAuthSession | null> {
    const raw = await this.secrets.get(sessionTarget(clientId, accountId));
    if (raw === null) return null;
    try {
      const parsed = sessionSchema.safeParse(JSON.parse(raw) as unknown);
      if (!parsed.success) return null;
      return Object.freeze({
        ...parsed.data,
        granted_scopes: Object.freeze([...parsed.data.granted_scopes]),
      });
    } catch {
      return null;
    }
  }

  async saveSession(
    session: Omit<StoredFeishuOAuthSession, "version">,
  ): Promise<void> {
    await this.secrets.set(
      sessionTarget(session.client_id, session.account_id),
      JSON.stringify({ version: 1, ...session }),
    );
  }

  async clearSession(clientId: string, accountId: string): Promise<void> {
    await this.secrets.delete(sessionTarget(clientId, accountId));
  }

  async clearAppSecret(clientId: string): Promise<void> {
    await this.secrets.delete(appSecretTarget(clientId));
  }
}

function appSecretTarget(clientId: string): string {
  return `credential:feishu_oauth_app_${digest(clientId)}`;
}

function sessionTarget(clientId: string, accountId: string): string {
  return `credential:feishu_oauth_session_${digest(`${clientId}\n${accountId}`)}`;
}

function digest(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex").slice(0, 32);
}
