/**
 * 稳定错误码与安全错误对象。
 *
 * 约束：跨进程/用户可见的错误只携带稳定 code、安全文案和安全的字段路径；
 * 不携带原始异常 message、SQL、请求正文、正文摘要或连接器响应。
 */

export const ERROR_CODES = [
  "invalid_request",
  "unsupported_protocol_version",
  "payload_too_large",
  "deadline_exceeded",
  "unauthenticated",
  "forbidden",
  "actor_mismatch",
  "lane_mismatch",
  "request_id_conflict",
  "event_id_conflict",
  "revision_conflict",
  "run_already_active",
  "capacity_exceeded",
  "data_ref_invalid",
  "data_ref_expired",
  "data_ref_revision_changed",
  "consent_missing",
  "consent_expired",
  "consent_revoked",
  "purpose_denied",
  "scope_denied",
  "sink_denied",
  "account_paused",
  "account_expired",
  "account_revoked",
  "account_subject_mismatch",
  "local_model_unavailable",
  "cloud_fallback_forbidden",
  "semantic_output_invalid",
  "projection_required",
  "projection_expired",
  "projection_destination_mismatch",
  "approval_expired",
  "approval_consumed",
  "approval_invalidated",
  "stale_approval",
  "nonce_reused",
  "payload_digest_mismatch",
  "precondition_failed",
  "device_unpaired",
  "device_key_missing",
  "device_frozen",
  "device_revoked",
  "pairing_invalid",
  "pairing_expired",
  "pairing_consumed",
  "challenge_expired",
  "challenge_consumed",
  "challenge_invalidated",
  "assertion_invalid",
  "assertion_replayed",
  "node_mismatch",
  "origin_mismatch",
  "relying_party_mismatch",
  "stale_assertion",
  "object_version_conflict",
  "action_expired",
  "action_already_dispatched",
  "dispatch_intent_persist_failed",
  "action_result_unknown",
  "verification_unavailable",
  "verification_mismatch",
  "connector_unavailable",
  "connector_response_invalid",
  "reauth_required",
  "delivery_unavailable",
  "delivery_expired",
  "recipient_revoked",
  "interrupted_needs_review",
  "shutdown_degraded",
  "internal_error",
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

export const RETRY_CLASSES = [
  "safe_read",
  "user_retry_prepare",
  "reconcile_only",
  "delivery_only",
  "none",
] as const;

export type RetryClass = (typeof RETRY_CLASSES)[number];

const SAFE_MESSAGES: Readonly<Record<ErrorCode, string>> = {
  invalid_request: "请求不符合契约",
  unsupported_protocol_version: "协议版本不受支持",
  payload_too_large: "内容超过允许大小",
  deadline_exceeded: "操作超过期限",
  unauthenticated: "未通过身份认证",
  forbidden: "当前身份无权执行该操作",
  actor_mismatch: "身份与目标不匹配",
  lane_mismatch: "处理通道不匹配",
  request_id_conflict: "同一请求标识对应了不同输入",
  event_id_conflict: "同一来源事件对应了不同载荷",
  revision_conflict: "对象已变化，请基于最新状态重试",
  run_already_active: "已有运行中的任务",
  capacity_exceeded: "存储容量已满，未执行本次写入",
  data_ref_invalid: "数据引用无效",
  data_ref_expired: "数据引用已过期",
  data_ref_revision_changed: "数据引用对应的版本已变化",
  consent_missing: "缺少所需同意",
  consent_expired: "同意已过期",
  consent_revoked: "同意已撤销",
  purpose_denied: "该用途未被允许",
  scope_denied: "该范围未被允许",
  sink_denied: "该数据出口未被允许",
  account_paused: "账户已暂停",
  account_expired: "账户连接已过期",
  account_revoked: "账户连接已撤销",
  account_subject_mismatch: "账户主体不匹配",
  local_model_unavailable: "本地模型不可用",
  cloud_fallback_forbidden: "禁止回退到云模型",
  semantic_output_invalid: "语义输出不符合契约",
  projection_required: "需要先完成投影批准",
  projection_expired: "投影批准已过期",
  projection_destination_mismatch: "投影目的地不匹配",
  approval_expired: "批准已过期",
  approval_consumed: "批准已被使用",
  approval_invalidated: "批准已失效",
  stale_approval: "批准对应旧版本",
  nonce_reused: "随机挑战已被使用",
  payload_digest_mismatch: "载荷摘要不匹配",
  precondition_failed: "当前状态不满足操作前提",
  device_unpaired: "设备尚未完成配对",
  device_key_missing: "设备缺少可用的 passkey 凭据",
  device_frozen: "设备已冻结",
  device_revoked: "设备已吊销",
  pairing_invalid: "配对码无效",
  pairing_expired: "配对码已过期",
  pairing_consumed: "配对码已被使用",
  challenge_expired: "批准挑战已过期",
  challenge_consumed: "批准挑战已被使用",
  challenge_invalidated: "批准挑战已失效",
  assertion_invalid: "设备签名验证失败",
  assertion_replayed: "设备签名已被使用",
  node_mismatch: "覆盖网络节点与设备不匹配",
  origin_mismatch: "请求来源与私密工作台不匹配",
  relying_party_mismatch: "WebAuthn RP ID 不匹配",
  stale_assertion: "设备签名计数未前进",
  object_version_conflict: "对象版本已变化",
  action_expired: "行动计划已过期",
  action_already_dispatched: "行动计划已派发",
  dispatch_intent_persist_failed: "派发意图未能持久化，未执行",
  action_result_unknown: "行动结果未知，需要核对",
  verification_unavailable: "暂时无法核验结果",
  verification_mismatch: "核验结果不一致",
  connector_unavailable: "连接器暂不可用",
  connector_response_invalid: "连接器响应不符合契约",
  reauth_required: "需要重新认证",
  delivery_unavailable: "通知投递暂不可用",
  delivery_expired: "通知投递已过期",
  recipient_revoked: "接收方已撤销",
  interrupted_needs_review: "执行被中断，需要核对",
  shutdown_degraded: "关闭过程未完全完成",
  internal_error: "内部错误",
};

export interface SafeErrorView {
  readonly code: ErrorCode;
  readonly message: string;
  readonly retry_class: RetryClass;
  readonly invalid_fields: readonly string[];
}

export class AppError extends Error {
  readonly code: ErrorCode;
  readonly retryClass: RetryClass;
  readonly invalidFields: readonly string[];

  constructor(
    code: ErrorCode,
    message?: string,
    retryClass: RetryClass = "none",
    invalidFields: readonly string[] = [],
  ) {
    super(message ?? SAFE_MESSAGES[code]);
    this.name = "AppError";
    this.code = code;
    this.retryClass = retryClass;
    this.invalidFields = Object.freeze([...invalidFields]);
    Object.setPrototypeOf(this, new.target.prototype);
  }

  toSafeView(): SafeErrorView {
    return {
      code: this.code,
      message: this.message,
      retry_class: this.retryClass,
      invalid_fields: this.invalidFields,
    };
  }
}

export function isAppError(value: unknown): value is AppError {
  return value instanceof AppError;
}

/**
 * 把未知异常折叠成安全错误。原始异常不进入 message、stack 对外视图或日志。
 * 调用方需要诊断时只能读取稳定 code 和安全字段名。
 */
export function toAppError(value: unknown): AppError {
  if (isAppError(value)) {
    return value;
  }
  return new AppError("internal_error");
}

export function safeErrorView(value: unknown): SafeErrorView {
  return toAppError(value).toSafeView();
}
