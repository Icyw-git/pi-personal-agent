/**
 * 飞书用户 OAuth 2.0 会话。
 *
 * 使用授权码 + PKCE(S256)，显式请求 offline_access，并将轮换后的访问与
 * 刷新令牌只保存在内存。每次换取或刷新后都核对绑定的 open_id；刷新请求
 * 结果未知时不再重试一次性 refresh token，而是要求重新授权。
 */

import { randomBytes as nodeRandomBytes } from "node:crypto";
import { z } from "zod";
import { AppError } from "../../contracts/errors.js";
import {
  createLoopbackCallbackReceiver,
  type OAuthCallback,
  type OAuthCallbackReceiver,
} from "../oauth/loopback.js";
import { createPkce } from "../oauth/pkce.js";
import type { FeishuFetch } from "./feishuReadConnector.js";

const AUTH_ENDPOINT =
  "https://accounts.feishu.cn/open-apis/authen/v1/authorize";
const TOKEN_ENDPOINT = "https://accounts.feishu.cn/oauth/v3/token";
const REVOKE_ENDPOINT = "https://accounts.feishu.cn/oauth/v1/revoke";
const USER_INFO_ENDPOINT = "https://open.feishu.cn/open-apis/authen/v1/user_info";

const DEFAULT_CALLBACK_TIMEOUT_MS = 5 * 60 * 1000;
const DEFAULT_TOKEN_TIMEOUT_MS = 30_000;
const DEFAULT_REFRESH_MARGIN_MS = 5 * 60 * 1000;
const MAX_RESPONSE_BYTES = 64 * 1024;
const OFFLINE_SCOPE = "offline_access";
export const FEISHU_DESKTOP_CALLBACK_PORT = 18_766;

export interface FeishuOAuthConfig {
  readonly client_id: string;
  readonly client_secret: string;
  readonly expected_account_id: string;
  /** 必须显式包含 offline_access。 */
  readonly scopes: readonly string[];
  readonly callback_timeout_ms?: number | undefined;
  readonly token_timeout_ms?: number | undefined;
  readonly refresh_margin_ms?: number | undefined;
}

export interface FeishuOAuthSession {
  readonly account_id: string;
  readonly granted_scopes: readonly string[];
  readonly expires_at: string;
  /** 只报告宿主已知的失效状态，不刷新令牌或探测平台。 */
  readonly requires_reauthorization?: boolean;
  /** 读取当前有效访问令牌；到期前自动刷新。 */
  readonly accessToken: () => Promise<string>;
  /** 显式刷新；并发调用共用一次刷新请求。 */
  readonly refresh: () => Promise<void>;
  /** 清空本地令牌，并尽力撤销当前 refresh token。 */
  readonly revoke: () => Promise<boolean>;
}

export interface FeishuOAuthDeps {
  readonly fetchImpl?: FeishuFetch | undefined;
  readonly createReceiver?:
    | ((timeoutMs: number) => Promise<OAuthCallbackReceiver>)
    | undefined;
  readonly openUrl?: ((url: string) => void | Promise<void>) | undefined;
  readonly onAuthUrl?: ((url: string) => void) | undefined;
  readonly randomBytes?: ((size: number) => Buffer) | undefined;
  readonly nowMs?: (() => number) | undefined;
  readonly onToken?: ((
    token: FeishuOAuthTokenSnapshot,
  ) => void | Promise<void>) | undefined;
  readonly onTokenInvalid?: (() => void | Promise<void>) | undefined;
}

export interface FeishuOAuthTokenSnapshot {
  readonly client_id: string;
  readonly account_id: string;
  readonly access_token: string;
  readonly refresh_token: string;
  readonly expires_at: string;
  readonly refresh_token_expires_at?: string | undefined;
  readonly granted_scopes: readonly string[];
}

interface CheckedConfig {
  readonly scopes: readonly string[];
  readonly callbackTimeoutMs: number;
  readonly tokenTimeoutMs: number;
  readonly refreshMarginMs: number;
}

interface TokenResponse {
  readonly access_token: string;
  readonly expires_in: number;
  readonly refresh_token: string;
  readonly refresh_token_expires_in?: number | undefined;
  readonly token_type: string;
  readonly scope: string;
}

const tokenResponseSchema = z.object({
  code: z.literal(0),
  access_token: z.string().min(1).max(16_384),
  expires_in: z.number().int().positive(),
  refresh_token: z.string().min(1).max(16_384),
  refresh_token_expires_in: z.number().int().positive().optional(),
  token_type: z.string(),
  scope: z.string(),
});

const identitySchema = z.object({
  code: z.literal(0),
  data: z.object({
    open_id: z.string().min(1).max(256),
  }),
});

const errorSchema = z.object({
  code: z.number().int().optional(),
  error: z.string().optional(),
  error_description: z.string().optional(),
});

function isControlFree(value: string, maxChars: number): boolean {
  return (
    value.length > 0 &&
    value.length <= maxChars &&
    !/[\u0000-\u001f\u007f]/u.test(value)
  );
}

function checkedConfig(config: FeishuOAuthConfig): CheckedConfig {
  if (
    !isControlFree(config.client_id, 256) ||
    !isControlFree(config.client_secret, 512) ||
    !isControlFree(config.expected_account_id, 256)
  ) {
    throw new AppError("invalid_request", "飞书 OAuth 配置无效");
  }
  const scopes = [...new Set(config.scopes.map((scope) => scope.trim()))];
  if (
    scopes.length === 0 ||
    scopes.some((scope) => !isControlFree(scope, 200)) ||
    !scopes.includes(OFFLINE_SCOPE)
  ) {
    throw new AppError(
      "invalid_request",
      "飞书 OAuth scopes 必须包含 offline_access",
    );
  }
  const callbackTimeoutMs =
    config.callback_timeout_ms ?? DEFAULT_CALLBACK_TIMEOUT_MS;
  const tokenTimeoutMs = config.token_timeout_ms ?? DEFAULT_TOKEN_TIMEOUT_MS;
  const refreshMarginMs =
    config.refresh_margin_ms ?? DEFAULT_REFRESH_MARGIN_MS;
  if (
    !Number.isSafeInteger(callbackTimeoutMs) ||
    callbackTimeoutMs <= 0 ||
    !Number.isSafeInteger(tokenTimeoutMs) ||
    tokenTimeoutMs <= 0 ||
    !Number.isSafeInteger(refreshMarginMs) ||
    refreshMarginMs < 0
  ) {
    throw new AppError("invalid_request", "飞书 OAuth 期限无效");
  }
  return {
    scopes: Object.freeze(scopes),
    callbackTimeoutMs,
    tokenTimeoutMs,
    refreshMarginMs,
  };
}

export function buildFeishuAuthUrl(input: {
  readonly client_id: string;
  readonly redirect_uri: string;
  readonly state: string;
  readonly code_challenge: string;
  readonly scopes: readonly string[];
}): string {
  const url = new URL(AUTH_ENDPOINT);
  url.searchParams.set("client_id", input.client_id);
  url.searchParams.set("redirect_uri", input.redirect_uri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", input.scopes.join(" "));
  url.searchParams.set("state", input.state);
  url.searchParams.set("code_challenge", input.code_challenge);
  url.searchParams.set("code_challenge_method", "S256");
  return url.toString();
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

async function readSmallJson(response: Response): Promise<unknown> {
  const text = await response.text();
  if (Buffer.byteLength(text, "utf8") > MAX_RESPONSE_BYTES) {
    throw new AppError("connector_response_invalid");
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new AppError("connector_response_invalid");
  }
}

function authErrorCode(value: unknown): number | undefined {
  const parsed = errorSchema.safeParse(value);
  return parsed.success ? parsed.data.code : undefined;
}

function mapTokenFailure(status: number, body: unknown): AppError {
  const code = authErrorCode(body);
  if (
    status === 401 ||
    status === 403 ||
    code === 20002 ||
    code === 20003 ||
    code === 20004 ||
    code === 20024 ||
    code === 20026 ||
    code === 20037 ||
    code === 20064 ||
    code === 20065 ||
    code === 20073 ||
    code === 20074
  ) {
    return new AppError("reauth_required");
  }
  if (status === 429 || status >= 500) {
    // 一次性 refresh token 的刷新结果可能未知，不能自动重试。
    return new AppError("reauth_required");
  }
  return new AppError("connector_response_invalid");
}

async function postForm(
  fetchImpl: FeishuFetch,
  endpoint: string,
  body: URLSearchParams,
  timeoutMs: number,
): Promise<Response> {
  try {
    return await fetchImpl(endpoint, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        accept: "application/json",
      },
      body: body.toString(),
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    if (isAbortError(error)) {
      throw new AppError("deadline_exceeded");
    }
    throw new AppError("reauth_required");
  }
}

async function requestToken(
  fetchImpl: FeishuFetch,
  body: URLSearchParams,
  timeoutMs: number,
  expectedScopes: readonly string[],
): Promise<TokenResponse> {
  const response = await postForm(fetchImpl, TOKEN_ENDPOINT, body, timeoutMs);
  const raw = await readSmallJson(response);
  if (!response.ok) {
    throw mapTokenFailure(response.status, raw);
  }
  const parsed = tokenResponseSchema.safeParse(raw);
  if (!parsed.success) {
    throw new AppError("connector_response_invalid");
  }
  if (parsed.data.token_type.toLowerCase() !== "bearer") {
    throw new AppError("connector_response_invalid");
  }
  const granted = parsed.data.scope.split(/\s+/u).filter(Boolean);
  // offline_access is an authorization request for a refresh token; Feishu's
  // granted scope list describes API permissions and may omit it.
  const requiredApiScopes = expectedScopes.filter(
    (scope) => scope !== OFFLINE_SCOPE,
  );
  if (requiredApiScopes.some((scope) => !granted.includes(scope))) {
    throw new AppError("scope_denied");
  }
  return { ...parsed.data, scope: granted.join(" ") };
}

async function verifyIdentity(
  fetchImpl: FeishuFetch,
  accessToken: string,
  expectedAccountId: string,
  timeoutMs: number,
): Promise<void> {
  let response: Response;
  try {
    response = await fetchImpl(USER_INFO_ENDPOINT, {
      method: "GET",
      headers: {
        authorization: `Bearer ${accessToken}`,
        accept: "application/json; charset=utf-8",
      },
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    if (isAbortError(error)) throw new AppError("deadline_exceeded");
    throw new AppError("connector_unavailable", undefined, "safe_read");
  }
  if (!response.ok) {
    throw response.status === 401
      ? new AppError("reauth_required")
      : new AppError("connector_unavailable", undefined, "safe_read");
  }
  const parsed = identitySchema.safeParse(await readSmallJson(response));
  if (!parsed.success) {
    throw new AppError("connector_response_invalid");
  }
  if (parsed.data.data.open_id !== expectedAccountId) {
    throw new AppError("account_subject_mismatch");
  }
}

async function revokeRemote(
  fetchImpl: FeishuFetch,
  config: FeishuOAuthConfig,
  token: string,
  timeoutMs: number,
): Promise<boolean> {
  try {
    const body = new URLSearchParams({
      token,
      client_id: config.client_id,
      client_secret: config.client_secret,
      token_type_hint: "refresh_token",
    });
    const response = await postForm(
      fetchImpl,
      REVOKE_ENDPOINT,
      body,
      timeoutMs,
    );
    return response.ok;
  } catch {
    return false;
  }
}

function sessionFromToken(
  config: FeishuOAuthConfig,
  checked: CheckedConfig,
  fetchImpl: FeishuFetch,
  nowMs: () => number,
  initial: TokenResponse,
  deps: FeishuOAuthDeps,
  initialExpiresAtMs?: number | undefined,
  initialRefreshExpiresAtMs?: number | undefined,
): FeishuOAuthSession {
  let accessToken = initial.access_token;
  let refreshToken = initial.refresh_token;
  let expiresAtMs = initialExpiresAtMs ?? nowMs() + initial.expires_in * 1000;
  let refreshExpiresAtMs = initialRefreshExpiresAtMs ??
    (initial.refresh_token_expires_in === undefined
      ? undefined
      : nowMs() + initial.refresh_token_expires_in * 1000);
  let revoked = false;
  let refreshing: Promise<void> | undefined;
  let revoking: Promise<boolean> | undefined;

  const refreshExpired = () => refreshExpiresAtMs !== undefined && nowMs() >= refreshExpiresAtMs;
  const refreshDue = () => nowMs() >= expiresAtMs - checked.refreshMarginMs;

  const invalidate = async (): Promise<void> => {
    revoked = true;
    accessToken = "";
    refreshToken = "";
    try {
      await deps.onTokenInvalid?.();
    } catch {
      // 本地令牌已清空；清理存储失败时仍需停止使用该会话。
    }
  };

  const tokenSnapshot = (token: TokenResponse): FeishuOAuthTokenSnapshot => ({
    client_id: config.client_id,
    account_id: config.expected_account_id,
    access_token: token.access_token,
    refresh_token: token.refresh_token,
    expires_at: new Date(nowMs() + token.expires_in * 1000).toISOString(),
    ...(token.refresh_token_expires_in === undefined ? {} : {
      refresh_token_expires_at: new Date(
        nowMs() + token.refresh_token_expires_in * 1000,
      ).toISOString(),
    }),
    granted_scopes: Object.freeze([...checked.scopes]),
  });

  const refreshNow = async (): Promise<void> => {
    if (revoked) {
      throw new AppError("reauth_required");
    }
    if (refreshExpired()) {
      await invalidate();
      throw new AppError("reauth_required");
    }
    const previousRefresh = refreshToken;
    refreshToken = "";
    accessToken = "";
    let next: TokenResponse;
    try {
      next = await requestToken(
        fetchImpl,
        new URLSearchParams({
          grant_type: "refresh_token",
          client_id: config.client_id,
          client_secret: config.client_secret,
          refresh_token: previousRefresh,
        }),
        checked.tokenTimeoutMs,
        checked.scopes,
      );
      refreshToken = next.refresh_token;
      if (!revoked) {
        await verifyIdentity(
          fetchImpl,
          next.access_token,
          config.expected_account_id,
          checked.tokenTimeoutMs,
        );
      }
    } catch (error) {
      if (!revoked) await invalidate();
      throw error;
    }
    if (revoked) throw new AppError("reauth_required");
    accessToken = next.access_token;
    expiresAtMs = nowMs() + next.expires_in * 1000;
    refreshExpiresAtMs = next.refresh_token_expires_in === undefined
      ? undefined
      : nowMs() + next.refresh_token_expires_in * 1000;
    try {
      await deps.onToken?.(tokenSnapshot(next));
    } catch (error) {
      if (!revoked) await invalidate();
      throw error;
    }
    if (revoked) throw new AppError("reauth_required");
  };

  const refresh = async (): Promise<void> => {
    if (refreshing === undefined) {
      refreshing = refreshNow().finally(() => {
        refreshing = undefined;
      });
    }
    await refreshing;
  };

  const accessTokenProvider = async (): Promise<string> => {
    if (!revoked && (refreshing !== undefined || refreshDue())) await refresh();
    if (revoked || accessToken.length === 0) {
      throw new AppError("reauth_required");
    }
    return accessToken;
  };

  const session: FeishuOAuthSession = {
    account_id: config.expected_account_id,
    granted_scopes: Object.freeze([...checked.scopes]),
    get expires_at(): string {
      return new Date(expiresAtMs).toISOString();
    },
    get requires_reauthorization(): boolean {
      return revoked || (refreshing === undefined && refreshDue() && refreshExpired());
    },
    accessToken: accessTokenProvider,
    refresh,
    revoke: async () => {
      if (revoking !== undefined) return revoking;
      if (revoked) return true;
      revoked = true;
      revoking = (async () => {
        // 等已经发出的刷新交回新令牌，并让已开始的保管库写入先完成。
        await refreshing?.catch(() => undefined);
        const token = refreshToken || accessToken;
        await invalidate();
        return token.length === 0 || revokeRemote(fetchImpl, config, token, checked.tokenTimeoutMs);
      })();
      try {
        return await revoking;
      } finally {
        revoking = undefined;
      }
    },
  };
  return session;
}

export async function authorizeFeishuReadOnly(
  config: FeishuOAuthConfig,
  deps: FeishuOAuthDeps = {},
): Promise<FeishuOAuthSession> {
  const checked = checkedConfig(config);
  const fetchImpl = deps.fetchImpl ?? fetch;
  const random = deps.randomBytes ?? nodeRandomBytes;
  const nowMs = deps.nowMs ?? (() => Date.now());
  const createReceiver =
    deps.createReceiver ?? ((timeout) => createLoopbackCallbackReceiver(timeout, FEISHU_DESKTOP_CALLBACK_PORT));
  const receiver = await createReceiver(checked.callbackTimeoutMs);

  try {
    const pkce = createPkce(random);
    const state = random(32).toString("base64url");
    const authUrl = buildFeishuAuthUrl({
      client_id: config.client_id,
      redirect_uri: receiver.redirect_uri,
      state,
      code_challenge: pkce.challenge,
      scopes: checked.scopes,
    });
    deps.onAuthUrl?.(authUrl);
    if (deps.openUrl !== undefined) {
      try {
        await deps.openUrl(authUrl);
      } catch {
        // URL 已通过 onAuthUrl 交给本机用户。
      }
    }

    const callback: OAuthCallback = await receiver.wait();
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
      !isControlFree(callback.code, 4_096)
    ) {
      throw new AppError("unauthenticated");
    }

    const token = await requestToken(
      fetchImpl,
      new URLSearchParams({
        grant_type: "authorization_code",
        client_id: config.client_id,
        client_secret: config.client_secret,
        code: callback.code,
        redirect_uri: receiver.redirect_uri,
        code_verifier: pkce.verifier,
      }),
      checked.tokenTimeoutMs,
      checked.scopes,
    );
    try {
      await verifyIdentity(
        fetchImpl,
        token.access_token,
        config.expected_account_id,
        checked.tokenTimeoutMs,
      );
    } catch (error) {
      await revokeRemote(
        fetchImpl,
        config,
        token.refresh_token,
        checked.tokenTimeoutMs,
      );
      throw error;
    }
    const snapshot: FeishuOAuthTokenSnapshot = {
      client_id: config.client_id,
      account_id: config.expected_account_id,
      access_token: token.access_token,
      refresh_token: token.refresh_token,
      expires_at: new Date(nowMs() + token.expires_in * 1000).toISOString(),
      ...(token.refresh_token_expires_in === undefined ? {} : {
        refresh_token_expires_at: new Date(
          nowMs() + token.refresh_token_expires_in * 1000,
        ).toISOString(),
      }),
      granted_scopes: Object.freeze([...checked.scopes]),
    };
    try {
      await deps.onToken?.(snapshot);
    } catch (error) {
      await revokeRemote(
        fetchImpl,
        config,
        token.refresh_token,
        checked.tokenTimeoutMs,
      );
      throw error;
    }
    return sessionFromToken(
      config,
      checked,
      fetchImpl,
      nowMs,
      token,
      deps,
      Date.parse(snapshot.expires_at),
      snapshot.refresh_token_expires_at === undefined
        ? undefined
        : Date.parse(snapshot.refresh_token_expires_at),
    );
  } finally {
    await receiver.close();
  }
}

export async function restoreFeishuReadOnly(
  config: FeishuOAuthConfig,
  stored: FeishuOAuthTokenSnapshot,
  deps: FeishuOAuthDeps = {},
): Promise<FeishuOAuthSession> {
  const checked = checkedConfig(config);
  if (
    stored.client_id !== config.client_id ||
    stored.account_id !== config.expected_account_id ||
    stored.granted_scopes.length !== checked.scopes.length ||
    stored.granted_scopes.some((scope, index) => scope !== checked.scopes[index])
  ) {
    throw new AppError("reauth_required");
  }
  const expiresAtMs = Date.parse(stored.expires_at);
  const refreshExpiresAtMs = stored.refresh_token_expires_at === undefined
    ? undefined
    : Date.parse(stored.refresh_token_expires_at);
  if (
    !Number.isFinite(expiresAtMs) ||
    (refreshExpiresAtMs !== undefined && !Number.isFinite(refreshExpiresAtMs))
  ) {
    throw new AppError("reauth_required");
  }
  return sessionFromToken(
    config,
    checked,
    deps.fetchImpl ?? fetch,
    deps.nowMs ?? (() => Date.now()),
    {
      access_token: stored.access_token,
      expires_in: 1,
      refresh_token: stored.refresh_token,
      ...(refreshExpiresAtMs === undefined
        ? {}
        : { refresh_token_expires_in: 1 }),
      token_type: "Bearer",
      scope: checked.scopes.filter((scope) => scope !== OFFLINE_SCOPE).join(" "),
    },
    deps,
    expiresAtMs,
    refreshExpiresAtMs,
  );
}
