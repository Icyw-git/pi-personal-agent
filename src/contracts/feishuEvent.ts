/**
 * 飞书开放平台 v2 事件回调契约（M1-c 离线核心）。
 *
 * 回调信封由宿主侧的纯解析器校验：schema、应用、租户、验证 token、
 * 发送者与会话白名单。消息正文不进入解析结果、回执、日志或活动记录。
 * 这里只定义类型与上限，不创建监听、不读取证书、不调用飞书接口。
 */

import type { ErrorCode } from "./errors.js";
import type { FeishuDisposition, FeishuTarget } from "./feishu.js";

/** 与手机 HTTP 入口相同的保守上限；超限请求在解析前拒绝。 */
export const MAX_FEISHU_CALLBACK_BYTES = 256 * 1024;

/**
 * 宿主注入的飞书通道配置。
 *
 * verification_token 与 encrypt_key 只用于本地校验/解密，不进入回执、
 * 活动、日志或模型。白名单为空时通道不接收任何事件。
 */
export interface FeishuChannelConfig {
  readonly app_id: string;
  readonly tenant_key: string;
  readonly verification_token: string;
  readonly encrypt_key?: string | undefined;
  readonly allowed_chat_ids: readonly string[];
  readonly allowed_sender_open_ids: readonly string[];
}

export const FEISHU_IGNORED_REASONS = [
  "unsupported_event",
  "unsupported_message",
  "scope_mismatch",
] as const;
export type FeishuIgnoredReason = (typeof FEISHU_IGNORED_REASONS)[number];

/** 受理层从可信信封得出的结论；只含不透明引用。 */
export type FeishuEventDecision =
  | { readonly kind: "safe_notice_only" }
  | { readonly kind: "open_workbench"; readonly target: FeishuTarget }
  | { readonly kind: "rejected"; readonly code: ErrorCode };

/** 纯解析结果；不含消息正文、标题、发送者显示名或附件信息。 */
export type FeishuParsedCallback =
  | { readonly kind: "url_verification"; readonly challenge: string }
  | {
      readonly kind: "ignored";
      readonly event_id: string;
      readonly event_type: string;
      readonly reason: FeishuIgnoredReason;
    }
  | {
      readonly kind: "event";
      readonly event_id: string;
      readonly event_type: string;
      readonly message_id?: string | undefined;
      readonly decision: FeishuEventDecision;
    };

/** 持久回执只记录受理结论与不透明引用；duplicate 表示本次是否重投。 */
export interface FeishuEventReceipt {
  readonly event_id: string;
  readonly event_type: string;
  readonly message_id?: string | undefined;
  readonly disposition: FeishuDisposition;
  readonly safe_code?: ErrorCode | undefined;
  readonly result_ref?: string | undefined;
  readonly duplicate: boolean;
  readonly created_at: string;
}

/** HTTP 边缘只需把 challenge 原样回给飞书；其余结果回空成功即可。 */
export type FeishuCallbackResult =
  | { readonly kind: "url_verification"; readonly challenge: string }
  | { readonly kind: "ignored" }
  | { readonly kind: "receipt"; readonly receipt: FeishuEventReceipt };
