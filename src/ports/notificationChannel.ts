/**
 * 低敏通知通道端口。
 *
 * 通知只接受安全模板参数，不携带账户、收件人、正文、附件名或摘要。
 * 该端口与业务连接器完全分离：重试通知永远不会重新调用业务连接器。
 */

import type { SafeTemplateArgs } from "../contracts/action.js";
import type { ErrorCode } from "../contracts/errors.js";

export interface SafeNotification {
  readonly delivery_id: string;
  readonly recipient: string;
  readonly template_id: string;
  readonly safe_args: SafeTemplateArgs;
}

export type NotificationDeliveryResult =
  | { readonly kind: "delivered" }
  | { readonly kind: "failed"; readonly code: ErrorCode };

export interface NotificationChannel {
  deliver(notification: SafeNotification): Promise<NotificationDeliveryResult>;
}
