/**
 * 手机私密工作台的 HTTP 会话与 CSRF 认证核心。
 *
 * 只处理 Request/Headers，不创建监听、不部署证书。会话仅存内存；
 * Cookie 只保存随机令牌，服务端只保存其摘要。宿主重启后必须重新认证。
 */

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { AppError } from "../contracts/errors.js";
import {
  MOBILE_CSRF_HEADER,
  MOBILE_MAX_SESSIONS,
  MOBILE_SECURITY_HEADERS,
  MOBILE_SESSION_COOKIE,
  MOBILE_SESSION_TTL_MS,
  type MobileHttpPolicy,
  type MobileSessionContext,
  type MobileSessionTicket,
} from "../contracts/mobileHttp.js";
import type { Clock } from "../ports/clock.js";

interface SessionRecord {
  readonly session_id: string;
  readonly device_id: string;
  /**
   * AUDIT-45：签发会话时设备的凭据对象标识。
   *
   * 只绑定设备 ID 无法发现“凭据已被替换成另一把”：旧 Cookie 仍能读到私密
   * 内容。这里记录凭据引用，鉴权时由宿主复核当前设备仍使用同一凭据。
   */
  readonly credential_ref?: string | undefined;
  readonly token_hash: string;
  readonly csrf_token: string;
  readonly created_at: string;
  readonly expires_at: string;
}

export interface MobileHttpBoundaryOptions {
  readonly policy: MobileHttpPolicy;
  readonly clock: Clock;
  readonly cookieName?: `__Host-${string}`;
}

function tokenHash(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

function constantTimeEqual(left: string, right: string): boolean {
  const leftBytes = Buffer.from(left, "utf8");
  const rightBytes = Buffer.from(right, "utf8");
  return (
    leftBytes.length === rightBytes.length &&
    timingSafeEqual(leftBytes, rightBytes)
  );
}

function parseCookieHeader(header: string | null): Map<string, string> {
  const values = new Map<string, string>();
  const duplicates = new Set<string>();
  if (header === null || header.length === 0) {
    return values;
  }
  for (const part of header.split(";")) {
    const separator = part.indexOf("=");
    if (separator <= 0) {
      continue;
    }
    const name = part.slice(0, separator).trim();
    const value = part.slice(separator + 1).trim();
    if (name.length === 0) {
      continue;
    }
    if (values.has(name)) {
      duplicates.add(name);
      continue;
    }
    values.set(name, value);
  }
  for (const name of duplicates) {
    values.delete(name);
  }
  return values;
}

function normalizeOrigin(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new AppError("invalid_request", "手机 origin 无效");
  }
  if (
    url.protocol !== "https:" ||
    url.username !== "" ||
    url.password !== "" ||
    url.pathname !== "/" ||
    url.search !== "" ||
    url.hash !== "" ||
    raw !== url.origin
  ) {
    throw new AppError("invalid_request", "手机 origin 必须是纯 HTTPS origin");
  }
  return url.origin;
}

function assertPolicy(policy: MobileHttpPolicy): {
  readonly origin: string;
  readonly ttl: number;
  readonly max: number;
} {
  const origin = normalizeOrigin(policy.origin);
  const host = new URL(origin).hostname;
  if (policy.rp_id !== host) {
    throw new AppError("invalid_request", "RP ID 必须与 origin 主机一致");
  }
  const ttl = policy.session_ttl_ms ?? MOBILE_SESSION_TTL_MS;
  if (!Number.isInteger(ttl) || ttl < 60_000 || ttl > 24 * 60 * 60 * 1000) {
    throw new AppError("invalid_request", "手机会话期限无效");
  }
  const max = policy.max_sessions ?? MOBILE_MAX_SESSIONS;
  if (!Number.isInteger(max) || max < 1 || max > 1_000) {
    throw new AppError("invalid_request", "手机会话容量无效");
  }
  return { origin, ttl, max };
}

function isUnsafeMethod(method: string): boolean {
  return !["GET", "HEAD", "OPTIONS"].includes(method.toUpperCase());
}

export class MobileHttpBoundary {
  private readonly origin: string;
  private readonly host: string;
  private readonly ttlMs: number;
  private readonly maxSessions: number;
  private readonly clock: Clock;
  private readonly cookieName: string;
  private readonly sessions = new Map<string, SessionRecord>();

  constructor(options: MobileHttpBoundaryOptions) {
    const policy = assertPolicy(options.policy);
    this.origin = policy.origin;
    this.host = new URL(policy.origin).host;
    this.ttlMs = policy.ttl;
    this.maxSessions = policy.max;
    this.clock = options.clock;
    this.cookieName = options.cookieName ?? MOBILE_SESSION_COOKIE;
  }

  get securityHeaders(): Readonly<Record<string, string>> {
    return MOBILE_SECURITY_HEADERS;
  }

  get sessionCount(): number {
    this.sweep();
    return this.sessions.size;
  }

  get canCreateSession(): boolean {
    this.sweep();
    return this.sessions.size < this.maxSessions;
  }

  /**
   * 由宿主在设备解锁/验证后调用；会话令牌只在返回值中出现一次。
   *
   * AUDIT-45：`credentialRef` 是签发时设备的凭据对象标识；宿主在鉴权时用
   * `authenticate` 的返回值复核，凭据被替换后旧会话即失效。
   */
  createSession(deviceId: string, credentialRef?: string): MobileSessionTicket {
    if (
      typeof deviceId !== "string" ||
      deviceId.length === 0 ||
      deviceId.length > 256 ||
      /[\u0000-\u001f\u007f]/u.test(deviceId)
    ) {
      throw new AppError("invalid_request", "设备标识无效");
    }
    this.sweep();
    if (this.sessions.size >= this.maxSessions) {
      throw new AppError("capacity_exceeded", "手机会话已满");
    }
    const now = this.clock.now();
    const token = randomBytes(32).toString("base64url");
    const csrfToken = randomBytes(32).toString("base64url");
    const sessionId = `session_${randomBytes(12).toString("hex")}`;
    const expiresAt = new Date(
      Date.parse(now) + this.ttlMs,
    ).toISOString();
    const record: SessionRecord = {
      session_id: sessionId,
      device_id: deviceId,
      ...(credentialRef === undefined ? {} : { credential_ref: credentialRef }),
      token_hash: tokenHash(token),
      csrf_token: csrfToken,
      created_at: now,
      expires_at: expiresAt,
    };
    this.sessions.set(record.token_hash, record);
    return {
      session_id: sessionId,
      device_id: deviceId,
      csrf_token: csrfToken,
      expires_at: expiresAt,
      set_cookie: this.cookie(token, Math.floor(this.ttlMs / 1_000)),
    };
  }

  /**
   * 认证一个已解锁会话。
   *
   * 所有请求必须来自固定 HTTPS origin；非安全方法额外要求同源 Origin
   * 与 `x-pi-csrf`。跨站 Fetch Metadata 直接拒绝。
   */
  authenticate(request: Request): MobileSessionContext {
    this.assertPublicRequest(request);
    this.sweep();
    const cookies = parseCookieHeader(request.headers.get("cookie"));
    const token = cookies.get(this.cookieName);
    if (token === undefined || token.length === 0) {
      throw new AppError("unauthenticated");
    }
    const record = this.sessions.get(tokenHash(token));
    if (record === undefined) {
      throw new AppError("unauthenticated");
    }
    if (Date.parse(this.clock.now()) >= Date.parse(record.expires_at)) {
      this.sessions.delete(record.token_hash);
      throw new AppError("unauthenticated");
    }
    if (isUnsafeMethod(request.method)) {
      if (request.headers.get("origin") !== this.origin) {
        throw new AppError("origin_mismatch");
      }
      const csrf = request.headers.get(MOBILE_CSRF_HEADER);
      if (csrf === null || !constantTimeEqual(csrf, record.csrf_token)) {
        throw new AppError("forbidden", "CSRF 校验失败");
      }
    }
    return {
      session_id: record.session_id,
      device_id: record.device_id,
      ...(record.credential_ref === undefined
        ? {}
        : { credential_ref: record.credential_ref }),
      csrf_token: record.csrf_token,
      expires_at: record.expires_at,
    };
  }

  /** 登录等未认证入口仍必须来自固定 origin，并拒绝跨站 Fetch Metadata。 */
  assertPublicRequest(request: Request): void {
    this.assertRequestOrigin(request);
    const fetchSite = request.headers.get("sec-fetch-site");
    if (
      fetchSite !== null &&
      fetchSite !== "same-origin" &&
      fetchSite !== "none"
    ) {
      throw new AppError("forbidden", "跨站请求被拒绝");
    }
    if (
      isUnsafeMethod(request.method) &&
      request.headers.get("origin") !== this.origin
    ) {
      throw new AppError("origin_mismatch");
    }
  }

  /** External result-card opens can render a neutral login page, never authenticated data. */
  assertExternalDocumentNavigation(request: Request): void {
    this.assertRequestOrigin(request);
    if (
      request.method !== "GET" ||
      request.headers.get("sec-fetch-mode") !== "navigate" ||
      request.headers.get("sec-fetch-dest") !== "document"
    ) {
      throw new AppError("forbidden", "仅接受浏览器页面导航");
    }
  }

  /** 设备冻结/吊销时由宿主调用；不影响其他设备会话。 */
  revokeDevice(deviceId: string): number {
    let revoked = 0;
    for (const [hash, record] of this.sessions) {
      if (record.device_id === deviceId) {
        this.sessions.delete(hash);
        revoked += 1;
      }
    }
    return revoked;
  }

  /** 登出只删除当前会话。 */
  revokeSession(sessionId: string): boolean {
    for (const [hash, record] of this.sessions) {
      if (record.session_id === sessionId) {
        this.sessions.delete(hash);
        return true;
      }
    }
    return false;
  }

  clearCookie(): string {
    return this.cookie("", 0);
  }

  private assertRequestOrigin(request: Request): void {
    let url: URL;
    try {
      url = new URL(request.url);
    } catch {
      throw new AppError("origin_mismatch");
    }
    if (url.protocol !== "https:" || url.origin !== this.origin) {
      throw new AppError("origin_mismatch");
    }
    // 宿主必须用权威配置构造 Request URL；若存在 Host 头，也必须一致。
    const host = request.headers.get("host");
    if (host !== null && host !== this.host) {
      throw new AppError("origin_mismatch");
    }
  }

  private cookie(value: string, maxAgeSeconds: number): string {
    return [
      `${this.cookieName}=${value}`,
      "Path=/",
      "Secure",
      "HttpOnly",
      "SameSite=Strict",
      `Max-Age=${maxAgeSeconds}`,
    ].join("; ");
  }

  private sweep(): void {
    const now = Date.parse(this.clock.now());
    for (const [hash, record] of this.sessions) {
      if (now >= Date.parse(record.expires_at)) {
        this.sessions.delete(hash);
      }
    }
  }
}
