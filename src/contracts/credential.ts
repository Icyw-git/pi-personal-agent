/**
 * 凭据元数据契约。
 *
 * 秘密本身只存在宿主凭据保险库中，元数据表与日志不保存密码、令牌或 Cookie。
 * 凭据引用只用于关联，不包含账户名、服务地址或秘密片段。
 */

import type { CredentialId } from "./ids.js";

export const CREDENTIAL_KINDS = [
  "password",
  "personal_access_token",
  "oauth_refresh_token",
  "cookie_session",
  "qr_session",
] as const;
export type CredentialKind = (typeof CREDENTIAL_KINDS)[number];

export const CREDENTIAL_PURPOSES = ["read", "write", "refresh"] as const;
export type CredentialPurpose = (typeof CREDENTIAL_PURPOSES)[number];

export interface CredentialMetadata {
  readonly credential_id: CredentialId;
  readonly account_id: string;
  readonly connector_id: string;
  readonly kind: CredentialKind;
  readonly scopes: readonly string[];
  readonly created_at: string;
  readonly updated_at: string;
  readonly expires_at?: string | undefined;
}

export interface CredentialPutInput {
  readonly account_id: string;
  readonly connector_id: string;
  readonly kind: CredentialKind;
  readonly secret: string;
  readonly scopes?: readonly string[] | undefined;
  readonly expires_at?: string | undefined;
}
