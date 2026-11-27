/**
 * 手机 HTTPS 监听配置校验（M1-b-6）。
 *
 * 只校验 origin、绑定地址、端口和证书路径；不读取证书/私钥，不创建目录，
 * 不启动 socket。真实监听需要用户点名系统与环境参数后另行执行。
 */

import { isIP } from "node:net";
import { isAbsolute } from "node:path";
import { AppError } from "../contracts/errors.js";
import type { MobileTlsConfig } from "../contracts/mobileHttp.js";

/**
 * 严格解析绑定地址：先按 IP 字面量判断，再检查私有范围。
 *
 * 不使用字符串前缀，因此 `10.example.com`、`192.168.evil.test` 之类
 * 形似私有地址的域名不会被放行；`localhost` 单独精确匹配。
 */
function isPrivateBindHost(host: string): boolean {
  if (host.toLowerCase() === "localhost") {
    return true;
  }
  if (isIP(host) === 4) {
    const parts = host.split(".").map(Number);
    const a = parts[0] ?? -1;
    const b = parts[1] ?? -1;
    // 127.0.0.0/8、RFC1918 与 Tailscale 使用的 100.64.0.0/10。
    return (
      a === 127 ||
      a === 10 ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127)
    );
  }
  if (isIP(host) !== 6 || host.includes("%")) {
    return false;
  }
  let normalized: string;
  try {
    const hostname = new URL(`http://[${host}]`).hostname;
    normalized =
      hostname.startsWith("[") && hostname.endsWith("]")
        ? hostname.slice(1, -1)
        : hostname;
  } catch {
    return false;
  }
  if (normalized === "::1") {
    return true;
  }
  // fc00::/7：首个 16 位分组落在 0xfc00–0xfdff。
  const first = Number.parseInt(normalized.split(":")[0] ?? "", 16);
  return (first & 0xfe00) === 0xfc00;
}

function assertPrivateBindHost(host: string): void {
  if (isPrivateBindHost(host)) {
    return;
  }
  throw new AppError(
    "invalid_request",
    "监听地址只允许 loopback、RFC1918 或 ULA 私有地址",
  );
}

export function assertMobileTlsConfig(input: unknown): MobileTlsConfig {
  if (typeof input !== "object" || input === null) {
    throw new AppError("invalid_request", "手机 TLS 配置无效");
  }
  const record = input as Record<string, unknown>;
  if (
    typeof record.origin !== "string" ||
    typeof record.rp_id !== "string" ||
    typeof record.bind_host !== "string" ||
    typeof record.port !== "number" ||
    typeof record.cert_path !== "string" ||
    typeof record.key_path !== "string"
  ) {
    throw new AppError("invalid_request", "手机 TLS 配置字段无效");
  }
  let url: URL;
  try {
    url = new URL(record.origin);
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
    record.origin !== url.origin
  ) {
    throw new AppError("invalid_request", "手机 origin 必须是纯 HTTPS origin");
  }
  if (record.rp_id !== url.hostname) {
    throw new AppError("invalid_request", "RP ID 必须与 origin 主机一致");
  }
  assertPrivateBindHost(record.bind_host);
  if (
    !Number.isInteger(record.port) ||
    record.port < 1 ||
    record.port > 65_535
  ) {
    throw new AppError("invalid_request", "手机监听端口无效");
  }
  if (
    !isAbsolute(record.cert_path) ||
    !isAbsolute(record.key_path) ||
    record.cert_path.length === 0 ||
    record.key_path.length === 0 ||
    record.cert_path === record.key_path ||
    /[\u0000-\u001f\u007f]/u.test(record.cert_path) ||
    /[\u0000-\u001f\u007f]/u.test(record.key_path)
  ) {
    throw new AppError("invalid_request", "手机 TLS 证书路径无效");
  }
  return Object.freeze({
    origin: record.origin,
    rp_id: record.rp_id,
    bind_host: record.bind_host,
    port: record.port,
    cert_path: record.cert_path,
    key_path: record.key_path,
  });
}
