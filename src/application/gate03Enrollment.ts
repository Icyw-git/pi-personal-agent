import { createHash, timingSafeEqual } from "node:crypto";
import type { WebAuthnRegistrationTicket } from "../contracts/device.js";
import { AppError, isAppError } from "../contracts/errors.js";
import { MOBILE_SECURITY_HEADERS } from "../contracts/mobileHttp.js";
import { deviceWebAuthnRegistrationCompleteInputSchema, parseInput } from "../contracts/schemas.js";
import type { Clock } from "../ports/clock.js";
import { readGate03Text } from "./gate03RequestBody.js";
import type { MobileHttpBoundary } from "./mobileHttpBoundary.js";

const PAGE = "/mobile/enroll";
const CODE_HEADER = "x-pi-enrollment";
const MAX_BYTES = 256 * 1024;
const proofSchema = deviceWebAuthnRegistrationCompleteInputSchema.omit({ challenge_id: true });

const script = `
const form = document.querySelector("form");
const codeInput = document.getElementById("enrollment-code");
const status = document.getElementById("status");
const device = document.getElementById("device-id");
const login = document.getElementById("login");
const button = form.querySelector("button");
const decode = (value) => Uint8Array.from(atob(value.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
const encode = (buffer) => btoa(Array.from(new Uint8Array(buffer), (b) => String.fromCharCode(b)).join("")).replace(/\\+/g, "-").replace(/\\//g, "_").replace(/=+$/, "");
form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const code = codeInput.value.trim();
  codeInput.value = "";
  button.disabled = true;
  const post = async (step, body) => {
    const response = await fetch("${PAGE}/" + step, {
      method: "POST", credentials: "omit", redirect: "error",
      headers: { "Content-Type": "application/json", "${CODE_HEADER}": code },
      body: JSON.stringify(body)
    });
    if (!response.ok) throw new Error("enrollment_rejected");
    return response.json();
  };
  try {
    const ticket = await post("begin", {});
    status.textContent = "请完成手机的用户验证。";
    const credential = await navigator.credentials.create({ publicKey: {
      challenge: decode(ticket.challenge),
      rp: { id: ticket.rp_id, name: "Pi 私密工作台验收" },
      user: { id: new TextEncoder().encode(ticket.device_id), name: ticket.device_id, displayName: "GATE-03 测试手机" },
      pubKeyCredParams: [{ type: "public-key", alg: -7 }],
      authenticatorSelection: {
        authenticatorAttachment: "platform",
        residentKey: "required",
        requireResidentKey: true,
        userVerification: "required"
      },
      attestation: "none", timeout: 60000
    } });
    if (!credential) throw new Error("credential_missing");
    const result = await post("complete", {
      credential_id: encode(credential.rawId),
      client_data_json: new TextDecoder("utf-8", { fatal: true }).decode(credential.response.clientDataJSON),
      attestation_object: encode(credential.response.attestationObject)
    });
    form.hidden = true;
    status.textContent = "Passkey 已注册。请复制设备标识后打开登录页。";
    device.textContent = result.device_id;
    login.hidden = false;
  } catch {
    status.textContent = "未确认注册完成。若手机已创建 Passkey，请先尝试用主机显示的设备标识登录；仍失败时停止本次验收。";
  } finally { button.disabled = false; }
});`;

const integrity = createHash("sha256").update(script).digest("base64");
const html = `<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>测试手机首次注册</title>
<h1>测试手机首次注册</h1><p>请使用主机控制台显示的一次性注册口令。</p>
<form><label for="enrollment-code">注册口令</label>
<input id="enrollment-code" type="password" required autocomplete="off" maxlength="43">
<button type="submit">创建 Passkey</button></form>
<p id="status" role="status"></p><p id="device-id"></p><a id="login" href="/mobile/login" hidden>打开登录页</a>
<script defer src="${PAGE}.js" integrity="sha256-${integrity}"></script></html>`;

function json(body: object, status = 200): Response {
  return Response.json(body, { status, headers: MOBILE_SECURITY_HEADERS });
}

async function readProof(request: Request): Promise<unknown> {
  try {
    return JSON.parse(await readGate03Text(request, "application/json", MAX_BYTES)) as unknown;
  } catch (error) {
    throw isAppError(error) ? error : new AppError("invalid_request");
  }
}

export function createGate03Enrollment(options: {
  readonly boundary: MobileHttpBoundary;
  readonly clock: Clock;
  readonly ticket: WebAuthnRegistrationTicket;
  readonly deviceId: string;
  readonly code: string;
  readonly complete: (input: unknown) => void;
}) {
  let digest: Buffer | undefined = createHash("sha256").update(options.code).digest();
  const clear = () => { digest = undefined; };
  const verifyCode = (request: Request): void => {
    const code = request.headers.get(CODE_HEADER) ?? "";
    if (Date.parse(options.clock.now()) >= Date.parse(options.ticket.expires_at)) clear();
    if (digest === undefined || !/^[A-Za-z0-9_-]{43}$/u.test(code) ||
      !timingSafeEqual(digest, createHash("sha256").update(code).digest())) {
      throw new AppError("forbidden");
    }
  };
  async function handle(request: Request): Promise<Response | undefined> {
    const url = new URL(request.url);
    const path = url.pathname;
    if (path !== PAGE && path !== `${PAGE}.js` && path !== `${PAGE}/begin` && path !== `${PAGE}/complete`) return undefined;
    try {
      options.boundary.assertPublicRequest(request);
      if (url.search || url.hash) throw new AppError("invalid_request");
      if (request.method === "GET" && path === PAGE) {
        return new Response(html, { headers: {
          ...MOBILE_SECURITY_HEADERS,
          "Content-Type": "text/html; charset=utf-8",
          "Content-Security-Policy": `${MOBILE_SECURITY_HEADERS["Content-Security-Policy"]}; script-src 'self'; connect-src 'self'`,
        } });
      }
      if (request.method === "GET" && path === `${PAGE}.js`) {
        return new Response(script, { headers: { ...MOBILE_SECURITY_HEADERS, "Content-Type": "text/javascript; charset=utf-8" } });
      }
      if (request.method !== "POST" || (path !== `${PAGE}/begin` && path !== `${PAGE}/complete`)) {
        return json({ error: { code: "not_found" } }, 404);
      }
      verifyCode(request);
      if (path === `${PAGE}/begin`) {
        return json({ challenge: options.ticket.challenge, rp_id: options.ticket.rp_id, device_id: options.deviceId });
      }
      const proof = parseInput(proofSchema, await readProof(request));
      verifyCode(request);
      options.complete({ ...proof, challenge_id: options.ticket.challenge_id });
      clear();
      return json({ device_id: options.deviceId });
    } catch (error) {
      const code = isAppError(error) ? error.code : "internal_error";
      const status = code === "origin_mismatch" || code === "forbidden" ? 403 :
        code === "payload_too_large" ? 413 : code === "deadline_exceeded" ? 408 :
          code === "internal_error" ? 500 : 400;
      return json({ error: { code } }, status);
    }
  }
  return { handle, clear };
}
