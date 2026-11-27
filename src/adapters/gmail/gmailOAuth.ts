/**
 * Gmail 只读 OAuth 2.0 桌面客户端会话。
 *
 * - 系统浏览器 + loopback 随机端口 + PKCE(S256) + state；
 * - 只请求 gmail.readonly，不请求离线访问；
 * - access token 只留在内存，refresh token 在解析时即被丢弃；
 * - 结束时调用 revoke，失败时只返回 false，不把 token 写到文件或日志。
 */

import { randomBytes as nodeRandomBytes } from "node:crypto";
import { z } from "zod";
import { AppError } from "../../contracts/errors.js";
import type { GmailFetch } from "./gmailReadConnector.js";
import {
  createLoopbackCallbackReceiver,
  type OAuthCallbackReceiver,
} from "../oauth/loopback.js";
import { createPkce } from "../oauth/pkce.js";

export {
  createLoopbackCallbackReceiver,
  type OAuthCallback,
  type OAuthCallbackReceiver,
} from "../oauth/loopback.js";
export { createPkce, type PkcePair } from "../oauth/pkce.js";

export const GMAIL_READONLY_SCOPE =
  "https://www.googleapis.com/auth/gmail.readonly";

const AUTH_ENDPOINT = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";
const REVOKE_ENDPOINT = "https://oauth2.googleapis.com/revoke";

const DEFAULT_TIMEOUT_MS = 5 * 60 * 1000;
const DEFAULT_TOKEN_TIMEOUT_MS = 30_000;
const MAX_FORM_RESPONSE_BYTES = 16 * 1024;

export interface GmailOAuthConfig {
  readonly client_id: string;
  readonly client_secret?: string | undefined;
  /** 只允许 Gmail 只读 scope；留空表示只请求 gmail.readonly。 */
  readonly scopes?: readonly string[] | undefined;
  readonly callback_timeout_ms?: number | undefined;
  readonly token_timeout_ms?: number | undefined;
}

export interface GmailAccessSession {
  readonly granted_scopes: readonly string[];
  readonly expires_at: string;
  /** 返回空 token 时抛 reauth_required；不暴露 token 字段。 */
  readonly token_provider: () => string;
  /** 清空内存 token 并尽力撤销远端 grant；返回远端是否确认。 */
  revoke(): Promise<boolean>;
}

export interface GmailOAuthDeps {
  readonly fetchImpl?: GmailFetch | undefined;
  readonly createReceiver?:
    | ((timeoutMs: number) => Promise<OAuthCallbackReceiver>)
    | undefined;
  readonly openUrl?: ((url: string) => void | Promise<void>) | undefined;
  readonly onAuthUrl?: ((url: string) => void) | undefined;
  readonly randomBytes?: ((size: number) => Buffer) | undefined;
  readonly nowMs?: (() => number) | undefined;
}

const tokenSchema = z.object({
  access_token: z.string().min(1),
  expires_in: z.number().int().positive(),
  token_type: z.string().min(1),
  scope: z.string(),
});

const oauthErrorSchema = z.object({
  error: z.string().optional(),
});

function assertConfig(config: GmailOAuthConfig): {
  readonly scopes: readonly string[];
  readonly timeoutMs: number;
  readonly tokenTimeoutMs: number;
} {
  if (
    config.client_id.trim().length === 0 ||
    config.client_id.length > 256 ||
    /[\u0000-\u001f\u007f]/u.test(config.client_id)
  ) {
    throw new AppError("invalid_request", "OAuth client_id 无效");
  }
  if (
    config.client_secret !== undefined &&
    (config.client_secret.length === 0 ||
      config.client_secret.length > 512 ||
      /[\u0000-\u001f\u007f]/u.test(config.client_secret))
  ) {
    throw new AppError("invalid_request", "OAuth client_secret 无效");
  }
  const scopes = config.scopes ?? [GMAIL_READONLY_SCOPE];
  if (
    scopes.length !== 1 ||
    scopes[0] !== GMAIL_READONLY_SCOPE
  ) {
    throw new AppError("scope_denied", "只允许 gmail.readonly");
  }
  return {
    scopes,
    timeoutMs: config.callback_timeout_ms ?? DEFAULT_TIMEOUT_MS,
    tokenTimeoutMs: config.token_timeout_ms ?? DEFAULT_TOKEN_TIMEOUT_MS,
  };
}

export function buildGmailAuthUrl(input: {
  readonly client_id: string;
  readonly redirect_uri: string;
  readonly state: string;
  readonly code_challenge: string;
  readonly scopes?: readonly string[] | undefined;
}): string {
  const url = new URL(AUTH_ENDPOINT);
  url.searchParams.set("client_id", input.client_id);
  url.searchParams.set("redirect_uri", input.redirect_uri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set(
    "scope",
    (input.scopes ?? [GMAIL_READONLY_SCOPE]).join(" "),
  );
  url.searchParams.set("state", input.state);
  url.searchParams.set("code_challenge", input.code_challenge);
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("access_type", "online");
  url.searchParams.set("include_granted_scopes", "false");
  url.searchParams.set("prompt", "consent");
  return url.toString();
}

function isControlFree(value: string, maxChars: number): boolean {
  return (
    value.length >= 1 &&
    value.length <= maxChars &&
    !/[\u0000-\u001f\u007f]/u.test(value)
  );
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

async function postForm(
  fetchImpl: GmailFetch,
  endpoint: string,
  body: URLSearchParams,
  timeoutMs: number,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchImpl(endpoint, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        accept: "application/json",
      },
      body: body.toString(),
      signal: controller.signal,
      redirect: "error",
    });
  } catch (error) {
    if (isAbortError(error)) {
      throw new AppError("deadline_exceeded");
    }
    throw new AppError("connector_unavailable", undefined, "safe_read");
  } finally {
    clearTimeout(timer);
  }
}

async function readSmallText(response: Response): Promise<string> {
  const text = await response.text();
  if (Buffer.byteLength(text, "utf8") > MAX_FORM_RESPONSE_BYTES) {
    throw new AppError("connector_response_invalid");
  }
  return text;
}

async function revokeToken(
  fetchImpl: GmailFetch,
  token: string,
  timeoutMs: number,
): Promise<boolean> {
  try {
    const body = new URLSearchParams();
    body.set("token", token);
    const response = await postForm(fetchImpl, REVOKE_ENDPOINT, body, timeoutMs);
    return response.ok;
  } catch {
    return false;
  }
}

async function exchangeCode(
  fetchImpl: GmailFetch,
  config: GmailOAuthConfig,
  scopes: readonly string[],
  code: string,
  verifier: string,
  redirectUri: string,
  timeoutMs: number,
  nowMs: () => number,
): Promise<GmailAccessSession> {
  const body = new URLSearchParams();
  body.set("client_id", config.client_id);
  if (config.client_secret !== undefined) {
    body.set("client_secret", config.client_secret);
  }
  body.set("code", code);
  body.set("code_verifier", verifier);
  body.set("grant_type", "authorization_code");
  body.set("redirect_uri", redirectUri);

  const response = await postForm(fetchImpl, TOKEN_ENDPOINT, body, timeoutMs);
  const text = await readSmallText(response);
  if (!response.ok) {
    let oauthError: string | undefined;
    try {
      oauthError = oauthErrorSchema.parse(JSON.parse(text) as unknown).error;
    } catch {
      oauthError = undefined;
    }
    if (oauthError === "invalid_grant" || response.status === 401) {
      throw new AppError("reauth_required");
    }
    if (response.status === 429 || response.status >= 500) {
      throw new AppError("connector_unavailable", undefined, "safe_read");
    }
    throw new AppError("connector_response_invalid");
  }

  let raw: unknown;
  try {
    raw = JSON.parse(text) as unknown;
  } catch {
    throw new AppError("connector_response_invalid");
  }
  const parsed = tokenSchema.safeParse(raw);
  if (!parsed.success) {
    throw new AppError("connector_response_invalid");
  }
  if (parsed.data.token_type.toLowerCase() !== "bearer") {
    await revokeToken(fetchImpl, parsed.data.access_token, timeoutMs);
    throw new AppError("connector_response_invalid");
  }

  const granted = parsed.data.scope
    .split(/\s+/u)
    .filter((item) => item.length > 0);
  if (
    granted.length !== 1 ||
    granted[0] !== GMAIL_READONLY_SCOPE ||
    scopes.length !== 1 ||
    scopes[0] !== GMAIL_READONLY_SCOPE
  ) {
    await revokeToken(fetchImpl, parsed.data.access_token, timeoutMs);
    throw new AppError("scope_denied");
  }

  let currentToken = parsed.data.access_token;
  let revoked = false;
  const expiresAtMs = nowMs() + parsed.data.expires_in * 1000;

  return {
    granted_scopes: Object.freeze([...granted]),
    expires_at: new Date(expiresAtMs).toISOString(),
    token_provider: () => {
      if (revoked || currentToken.length === 0) {
        throw new AppError("reauth_required");
      }
      if (nowMs() >= expiresAtMs) {
        throw new AppError("reauth_required");
      }
      return currentToken;
    },
    revoke: async () => {
      if (revoked) {
        return true;
      }
      revoked = true;
      const token = currentToken;
      currentToken = "";
      if (token.length === 0) {
        return true;
      }
      return revokeToken(fetchImpl, token, timeoutMs);
    },
  };
}

export async function authorizeGmailReadOnly(
  config: GmailOAuthConfig,
  deps: GmailOAuthDeps = {},
): Promise<GmailAccessSession> {
  const checked = assertConfig(config);
  const fetchImpl = deps.fetchImpl ?? fetch;
  const random = deps.randomBytes ?? nodeRandomBytes;
  const nowMs = deps.nowMs ?? (() => Date.now());
  const createReceiver =
    deps.createReceiver ?? createLoopbackCallbackReceiver;
  const receiver: OAuthCallbackReceiver = await createReceiver(
    checked.timeoutMs,
  );

  try {
    const pkce = createPkce(random);
    const state = random(32).toString("base64url");
    const url = buildGmailAuthUrl({
      client_id: config.client_id,
      redirect_uri: receiver.redirect_uri,
      state,
      code_challenge: pkce.challenge,
      scopes: checked.scopes,
    });

    deps.onAuthUrl?.(url);
    if (deps.openUrl !== undefined) {
      try {
        await deps.openUrl(url);
      } catch {
        // 打开浏览器失败不改变授权边界；URL 已通过 onAuthUrl 交给本地用户。
      }
    }

    const callback = await receiver.wait();
    if (callback.error !== undefined) {
      if (callback.error === "access_denied") {
        throw new AppError("consent_revoked");
      }
      throw new AppError("unauthenticated");
    }
    if (
      callback.code === undefined ||
      callback.state === undefined ||
      callback.state !== state ||
      !isControlFree(callback.code, 4096)
    ) {
      throw new AppError("unauthenticated");
    }

    return await exchangeCode(
      fetchImpl,
      config,
      checked.scopes,
      callback.code,
      pkce.verifier,
      receiver.redirect_uri,
      checked.tokenTimeoutMs,
      nowMs,
    );
  } finally {
    await receiver.close();
  }
}
