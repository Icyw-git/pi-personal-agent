import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import type { PrivateActionView } from "../contracts/action.js";
import { AppError, isAppError } from "../contracts/errors.js";
import { MOBILE_CSRF_HEADER, MOBILE_SECURITY_HEADERS } from "../contracts/mobileHttp.js";
import type { Clock } from "../ports/clock.js";
import { readGate03Text } from "./gate03RequestBody.js";
import { MobileHttpBoundary } from "./mobileHttpBoundary.js";
import { escapeHtml } from "./workbenchPage.js";

const LOGIN = "/mobile/backup/login";
const PREVIEW = "/mobile/backup/preview";
const LOGOUT = "/mobile/backup/logout";
const USERNAME = "gate03";
const FORM_TYPE = "application/x-www-form-urlencoded";
const SESSION_TTL_MS = 5 * 60_000;
const LOGIN_LIMIT = 5;
const SCRYPT_OPTIONS = { N: 2 ** 15, r: 8, p: 3, maxmem: 64 * 1024 * 1024 };
const FORM_HEADERS = {
  ...MOBILE_SECURITY_HEADERS,
  "Content-Type": "text/html; charset=utf-8",
  "Content-Security-Policy": MOBILE_SECURITY_HEADERS["Content-Security-Policy"]!.replace(
    "form-action 'none'", "form-action 'self'",
  ),
  // Native form POSTs need to supply Origin even though they are navigations.
  "Referrer-Policy": "same-origin",
};

function page(title: string, content: string, status = 200): Response {
  return new Response(`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title></head>
<body><main><h1>${title}</h1>${content}</main></body></html>`, { status, headers: FORM_HEADERS });
}

function loginPage(status = 200, message = ""): Response {
  return page("工作台备用登录", `${message === "" ? "" : `<p role="alert">${message}</p>`}
<form method="post" action="${LOGIN}">
<p><label for="username">账号</label> <input id="username" name="username" autocomplete="username" autocapitalize="none" required maxlength="64"></p>
<p><label for="password">独立密码</label> <input id="password" name="password" type="password" autocomplete="current-password" required maxlength="128"></p>
<button type="submit">登录并查看预览</button>
</form>`, status);
}

function previewPage({ payload }: PrivateActionView, csrf: string): Response {
  return page("合成邮件只读预览", `<dl>
<dt>收件人</dt><dd>${payload.to.map(escapeHtml).join("、")}</dd>
<dt>抄送</dt><dd>${payload.cc.map(escapeHtml).join("、") || "无"}</dd>
<dt>密送</dt><dd>${payload.bcc.map(escapeHtml).join("、") || "无"}</dd>
<dt>主题</dt><dd>${escapeHtml(payload.subject)}</dd>
<dt>附件</dt><dd>无</dd></dl><h2>正文</h2><pre>${escapeHtml(payload.body)}</pre>
<form method="post" action="${LOGOUT}">
<input type="hidden" name="csrf" value="${escapeHtml(csrf)}">
<button type="submit">退出备用登录</button>
</form>`);
}

function redirect(path: string, cookie: string): Response {
  return new Response(null, {
    status: 303,
    headers: { ...MOBILE_SECURITY_HEADERS, Location: path, "Set-Cookie": cookie },
  });
}

async function readForm(request: Request, ...fields: string[]): Promise<URLSearchParams> {
  const form = new URLSearchParams(await readGate03Text(request, FORM_TYPE, 1024));
  if (form.size !== fields.length || fields.some((name) => form.getAll(name).length !== 1)) {
    throw new AppError("invalid_request");
  }
  return form;
}

function errorPage(error: unknown): Response {
  switch (isAppError(error) ? error.code : "internal_error") {
    case "unauthenticated": return loginPage(401, "请先登录工作台。");
    case "forbidden":
    case "origin_mismatch": return page("请求被拒绝", "", 403);
    case "deadline_exceeded": return page("请求超时", "", 408);
    case "payload_too_large": return page("请求过大", "", 413);
    case "invalid_request": return page("表单内容无效", "", 400);
    default: return page("暂时无法处理请求", "", 500);
  }
}

/** Read-only access to one fixed synthetic preview. This never issues a paired-device session. */
export function createGate03PasswordLogin(options: {
  readonly origin: string;
  readonly rpId: string;
  readonly clock: Clock;
  readonly readPreview: () => PrivateActionView;
}) {
  const boundary = new MobileHttpBoundary({
    policy: { origin: options.origin, rp_id: options.rpId, session_ttl_ms: SESSION_TTL_MS, max_sessions: 1 },
    clock: options.clock,
    cookieName: "__Host-pi_gate03_preview",
  });
  const salt = randomBytes(16);
  const derive = (password: string) => scryptSync(password, salt, 32, SCRYPT_OPTIONS);
  const password = randomBytes(24).toString("base64url");
  let verifier: Buffer | undefined = derive(password);
  let windowStart = Date.parse(options.clock.now());
  let attempts = 0;

  async function login(request: Request): Promise<Response> {
    const now = Date.parse(options.clock.now());
    if (now - windowStart >= 60_000) {
      windowStart = now;
      attempts = 0;
    }
    if (attempts >= LOGIN_LIMIT) return loginPage(429, "尝试次数过多，请稍后重试。");
    attempts += 1;
    const form = await readForm(request, "username", "password");
    const candidate = form.get("password") ?? "";
    if (verifier === undefined) return page("备用登录已停用", "", 403);
    if (form.get("username") !== USERNAME || candidate.length > 128 ||
        !timingSafeEqual(derive(candidate), verifier)) {
      return loginPage(401, "账号或密码不正确。");
    }
    boundary.revokeDevice(USERNAME);
    return redirect(PREVIEW, boundary.createSession(USERNAME).set_cookie);
  }

  async function handle(request: Request): Promise<Response | undefined> {
    const path = new URL(request.url).pathname;
    if (path !== LOGIN && path !== PREVIEW && path !== LOGOUT) return undefined;
    try {
      boundary.assertPublicRequest(request);
      if (verifier === undefined) return page("备用登录已停用", "", 403);
      if (path === LOGIN && request.method === "GET") return loginPage();
      if (path === LOGIN && request.method === "POST") return await login(request);
      if (path === PREVIEW && request.method === "GET") {
        const session = boundary.authenticate(request);
        return previewPage(options.readPreview(), session.csrf_token);
      }
      if (path === LOGOUT && request.method === "POST") {
        const form = await readForm(request, "csrf");
        const headers = new Headers(request.headers);
        headers.set(MOBILE_CSRF_HEADER, form.get("csrf") ?? "");
        const session = boundary.authenticate(new Request(request.url, { method: "POST", headers }));
        boundary.revokeSession(session.session_id);
        return redirect(LOGIN, boundary.clearCookie());
      }
      return page("请求方式不支持", "", 405);
    } catch (error) {
      return errorPage(error);
    }
  }

  function revoke(): void {
    verifier = undefined;
    boundary.revokeDevice(USERNAME);
  }

  return {
    localCredentials: { username: USERNAME, password, loginPath: LOGIN },
    handle, revoke,
  };
}
