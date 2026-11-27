/**
 * 手机私密工作台 HTTP 边界契约。
 *
 * 这里固定安全 Cookie、CSRF、响应头及邮件台账链接；不装配路由或监听。
 * 会话只存内存并由设备解锁建立，宿主重启后需要重新认证。
 */

export const MOBILE_SESSION_COOKIE = "__Host-pi_mobile";
export const MOBILE_CSRF_HEADER = "x-pi-csrf";
export const MOBILE_SESSION_TTL_MS = 15 * 60 * 1000;
export const MOBILE_MAX_SESSIONS = 32;
export const MOBILE_VOICE_TRANSCRIPTION_PATH = "/mobile/agent/voice/transcribe";
export const MOBILE_SPEECH_NEXT_HEADER = "x-pi-speech-next";

export function mobileEmailLedgerPagePath(actionRef: string): string {
  return `/mobile/ledger/email_action/${encodeURIComponent(actionRef)}/page`;
}

export function mobileCloudDraftCreatePath(planId: string): string {
  return `/mobile/cloud-draft/create/${encodeURIComponent(planId)}`;
}

export function matchMobileCloudDraftCreatePath(path: string) {
  return /^\/mobile\/cloud-draft\/create\/(plan_[A-Za-z0-9][A-Za-z0-9_-]{3,127})(?:\/(page|approve|dispatch|reconcile|observe|prepare-delete))?$/u.exec(path);
}

export function matchMobileFactPath(path: string) {
  return /^\/mobile\/facts\/([a-z0-9][a-z0-9._-]{0,127})(?:\/(page|confirm|reject|stop-use))?$/u.exec(path);
}

export const MOBILE_SECURITY_HEADERS: Readonly<Record<string, string>> =
  Object.freeze({
    "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0",
    Pragma: "no-cache",
    Expires: "0",
    "Content-Security-Policy":
      "default-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Cross-Origin-Opener-Policy": "same-origin",
    "Cross-Origin-Resource-Policy": "same-origin",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
  });

export interface MobileHttpPolicy {
  /** 必须是纯 HTTPS origin，例如 https://workbench.pi.local。 */
  readonly origin: string;
  /** WebAuthn RP ID；必须与 origin 主机一致。 */
  readonly rp_id: string;
  readonly session_ttl_ms?: number | undefined;
  readonly max_sessions?: number | undefined;
}

export interface MobileSessionTicket {
  readonly session_id: string;
  readonly device_id: string;
  readonly csrf_token: string;
  readonly expires_at: string;
  /** 直接用于 Set-Cookie；不包含在响应体。 */
  readonly set_cookie: string;
}

export interface MobileSessionContext {
  readonly session_id: string;
  readonly device_id: string;
  /**
   * AUDIT-45：签发会话时设备的凭据对象标识。
   *
   * 宿主必须把当前设备的 `credential_ref` 与它比较；凭据已被替换时拒绝
   * 该会话，避免旧 Cookie 在换钥后继续读取私密内容。
   */
  readonly credential_ref?: string | undefined;
  readonly csrf_token: string;
  readonly expires_at: string;
}

/**
 * 真实 HTTPS 监听的部署配置。
 *
 * 这里只校验参数；不读取证书、不创建目录、不启动监听。
 */
export interface MobileTlsConfig {
  readonly origin: string;
  readonly rp_id: string;
  /** 仅允许 loopback、RFC1918 或 ULA 私有地址。 */
  readonly bind_host: string;
  readonly port: number;
  readonly cert_path: string;
  readonly key_path: string;
}
