/**
 * M1-c-2：飞书回调 HTTP 边缘契约（离线）。
 *
 * 边缘只处理已到达进程的请求字节：方法、路径、媒体类型、大小上限、
 * 签名头、时间窗与 nonce 重放。它不创建监听、不读取证书、不保存或
 * 回显应用凭据，也不访问网络。
 *
 * 签名算法与飞书一致：SHA-256(timestamp + nonce + Encrypt Key + body)，
 * 不是 HMAC，时间戳按原始请求头参与签名。Unix 秒时间头用于普通事件。
 * 新版加密卡片使用非数字时间头时，在验签后以信封中的创建时间校验时间窗。
 * 是否要求签名由宿主是否配置 Encrypt Key
 * 决定；未配置时仍由解析器的 Verification Token 校验信封。加密 URL 校验
 * 请求可不带签名头，由解密后的 Verification Token 校验，仅回显 challenge。
 */

import type { ErrorCode } from "./errors.js";

/** 固定回调路径；宿主部署时只能在应用后台登记同一路径。 */
export const FEISHU_EDGE_PATH = "/feishu/events";

export const FEISHU_TIMESTAMP_HEADER = "x-lark-request-timestamp";
export const FEISHU_NONCE_HEADER = "x-lark-request-nonce";
export const FEISHU_SIGNATURE_HEADER = "x-lark-signature";

/** 本地策略：时间戳与本地时钟的最大偏差；不是飞书官方常量。 */
export const FEISHU_MAX_CLOCK_SKEW_MS = 5 * 60 * 1000;

/**
 * 进程内 nonce 缓存的容量；溢出时淘汰最早条目。
 * 这是尽力而为的重放抑制，不是持久或跨进程台账。
 */
export const FEISHU_MAX_REPLAY_ENTRIES = 512;

/**
 * AUDIT-55：回调正文的总读取期限。
 *
 * 只限字节数不足以保证有界：对端可以持续不结束流，`reader.read()` 会一直
 * 等待。超期即取消读取并返回稳定失败码。
 */
export const FEISHU_BODY_TIMEOUT_MS = 5_000;

export const FEISHU_EDGE_REJECTIONS = [
  "method_not_allowed",
  "not_found",
  "unsupported_media_type",
  "payload_too_large",
  "signature_required",
  "stale_request",
  "replayed_request",
  "invalid_signature",
  "invalid_payload",
  "forbidden",
  "internal_error",
] as const;
export type FeishuEdgeRejection = (typeof FEISHU_EDGE_REJECTIONS)[number];

export interface FeishuEdgeRejectionInfo {
  /** 返回给飞书的 HTTP 状态码；不包含任何请求内容。 */
  readonly status: number;
  readonly reason: FeishuEdgeRejection;
  /** 仅用于安全日志的稳定错误码。 */
  readonly code: ErrorCode;
}

/**
 * 失败应答固定映射。401 用于签名/时间窗/重放，400 用于信封或 JSON，
 * 403 用于解析器明确拒绝的来源，413 用于超限；文案只回原因枚举。
 */
const REJECTION_INFO: Readonly<
  Record<FeishuEdgeRejection, FeishuEdgeRejectionInfo>
> = {
  method_not_allowed: {
    status: 405,
    reason: "method_not_allowed",
    code: "invalid_request",
  },
  not_found: { status: 404, reason: "not_found", code: "invalid_request" },
  unsupported_media_type: {
    status: 415,
    reason: "unsupported_media_type",
    code: "invalid_request",
  },
  payload_too_large: {
    status: 413,
    reason: "payload_too_large",
    code: "payload_too_large",
  },
  signature_required: {
    status: 401,
    reason: "signature_required",
    code: "unauthenticated",
  },
  stale_request: {
    status: 401,
    reason: "stale_request",
    code: "unauthenticated",
  },
  replayed_request: {
    status: 401,
    reason: "replayed_request",
    code: "unauthenticated",
  },
  invalid_signature: {
    status: 401,
    reason: "invalid_signature",
    code: "unauthenticated",
  },
  invalid_payload: {
    status: 400,
    reason: "invalid_payload",
    code: "invalid_request",
  },
  forbidden: { status: 403, reason: "forbidden", code: "forbidden" },
  internal_error: {
    status: 500,
    reason: "internal_error",
    code: "internal_error",
  },
};

export function feishuEdgeRejectionInfo(
  reason: FeishuEdgeRejection,
): FeishuEdgeRejectionInfo {
  return REJECTION_INFO[reason];
}
