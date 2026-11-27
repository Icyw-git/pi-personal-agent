/**
 * 合成低敏通知通道（L0）。
 *
 * 只记录安全模板参数；失败与挂起用于验证“通知失败只重试 Delivery”，
 * 不触发任何业务连接器调用。
 */

import { AppError, type ErrorCode } from "../../contracts/errors.js";
import type {
  NotificationChannel,
  NotificationDeliveryResult,
  SafeNotification,
} from "../../ports/notificationChannel.js";

export type FakeDeliveryStep =
  | { readonly kind: "delivered" }
  | { readonly kind: "failed"; readonly code: ErrorCode }
  | { readonly kind: "throw" }
  | { readonly kind: "hang" };

export class FakeNotificationChannel implements NotificationChannel {
  readonly delivered: SafeNotification[] = [];
  private readonly steps: FakeDeliveryStep[];

  constructor(steps: readonly FakeDeliveryStep[] = []) {
    this.steps = [...steps];
  }

  get attempts(): number {
    return this.delivered.length;
  }

  queue(step: FakeDeliveryStep): void {
    this.steps.push(step);
  }

  async deliver(notification: SafeNotification): Promise<NotificationDeliveryResult> {
    this.delivered.push(notification);
    const step = this.steps.shift() ?? { kind: "delivered" };
    switch (step.kind) {
      case "delivered":
        return { kind: "delivered" };
      case "failed":
        return { kind: "failed", code: step.code };
      case "throw":
        throw new AppError("delivery_unavailable");
      case "hang":
        return new Promise<NotificationDeliveryResult>(() => {
          // 永不完成：由调用方超时并转入 retry_wait。
        });
    }
  }
}
