/**
 * M1-c-2：飞书回调签名的纯计算与比较。
 *
 * 飞书使用 SHA-256 直接拼接，不是 HMAC：signature =
 * sha256(timestamp + nonce + Encrypt Key + body)，签名使用原始时间戳头。
 * 本模块不读取存储、不访问网络、不记录任何输入；调用方负责先把时间戳
 * 与 nonce 的格式校验完。
 */

import { createHash, timingSafeEqual } from "node:crypto";

const SIGNATURE_PATTERN = /^[0-9a-f]{64}$/u;
const TIMESTAMP_PATTERN = /^[0-9]{1,12}$/u;

export function feishuSignature(
  timestamp: string,
  nonce: string,
  encryptKey: string,
  body: string,
): string {
  return createHash("sha256")
    .update(`${timestamp}${nonce}${encryptKey}${body}`, "utf8")
    .digest("hex");
}

/** 只接受 64 位十六进制；大小写不敏感，但两侧都按小写比较。 */
export function isFeishuSignature(value: string): boolean {
  return SIGNATURE_PATTERN.test(value.toLowerCase());
}

export function feishuSignatureMatches(
  actual: string,
  expected: string,
): boolean {
  if (!isFeishuSignature(actual) || !isFeishuSignature(expected)) {
    return false;
  }
  const actualBytes = Buffer.from(actual.toLowerCase(), "utf8");
  const expectedBytes = Buffer.from(expected.toLowerCase(), "utf8");
  return (
    actualBytes.length === expectedBytes.length &&
    timingSafeEqual(actualBytes, expectedBytes)
  );
}

/** Unix 秒；返回 undefined 表示格式非法。 */
export function parseFeishuTimestamp(value: string): number | undefined {
  if (!TIMESTAMP_PATTERN.test(value)) {
    return undefined;
  }
  const seconds = Number(value);
  if (!Number.isSafeInteger(seconds) || seconds < 0) {
    return undefined;
  }
  return seconds;
}

/**
 * `nowMs` 或时间戳不可解析都失败关闭；窗口为绝对偏差。
 * 未来时间同样受窗口约束，避免提前签发的请求长期有效。
 */
export function feishuTimestampWithinWindow(
  timestampMs: number,
  nowMs: number,
  maxSkewMs: number,
): boolean {
  if (!Number.isFinite(nowMs) || !Number.isSafeInteger(timestampMs)) {
    return false;
  }
  return Math.abs(nowMs - timestampMs) <= maxSkewMs;
}
