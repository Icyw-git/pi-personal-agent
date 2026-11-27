/**
 * NEXT-01：手机台账的通知重试路由。
 *
 * 只重送既有权威 Delivery（低敏模板），绝不重新执行原业务动作，也不新建
 * 业务派发。调用方必须带台账类型与真实计划主键；服务先确认该主键属于该
 * 台账，再按“最新投递”定位 Delivery，避免把某个台账的 id 拿到另一个台账
 * 查询或重试。
 *
 * 邮件、social 与消息台账产生 Delivery；课程上传/提交当前不产生 Delivery，
 * 明确返回 unsupported；缺投递时同样明确 unsupported，而不是让调用方猜一个
 * delivery_id。
 */

import { z } from "zod";
import { AppError } from "../contracts/errors.js";
import type { SafeDeliveryStatus } from "../contracts/action.js";
import { makePlanId } from "../contracts/ids.js";
import {
  ACTION_LEDGER_KINDS,
  type LedgerNotificationRetryResult,
} from "../contracts/maintenance.js";
import { parseInput } from "../contracts/schemas.js";
import type { DomainStore } from "../ports/domainStore.js";
import { notificationStateOf } from "./notificationService.js";
import {
  requireActionActor,
  runCommandAsync,
  type ApplicationDeps,
} from "./support.js";

const CONTROL_CHARACTER_PATTERN = /[\u0000-\u001f\u007f]/u;

const retryInputSchema = z.strictObject({
  ledger: z.enum(ACTION_LEDGER_KINDS),
  record_id: z
    .string()
    .min(1)
    .max(256)
    .refine(
      (value) => !CONTROL_CHARACTER_PATTERN.test(value),
      "invalid_record_id",
    ),
});

/** 通知重试只依赖这一个窄方法；不暴露业务派发或其他通知写入口。 */
export interface NotificationRetryPort {
  retryFromDevice(actor: unknown, input: unknown): Promise<SafeDeliveryStatus>;
}

export class LedgerNotificationRetryService {
  private readonly deps: ApplicationDeps;
  private readonly notifications: NotificationRetryPort;

  constructor(deps: ApplicationDeps, notifications: NotificationRetryPort) {
    this.deps = deps;
    this.notifications = notifications;
  }

  async retry(
    actor: unknown,
    input: unknown,
  ): Promise<LedgerNotificationRetryResult> {
    requireActionActor(actor);
    const parsed = parseInput(retryInputSchema, input);
    return runCommandAsync(this.deps, "retryLedgerNotification", async () => {
      if (
        parsed.ledger !== "email_action" &&
        parsed.ledger !== "social_react" &&
        parsed.ledger !== "message_send"
      ) {
        return {
          outcome: "unsupported",
          ledger: parsed.ledger,
          record_id: parsed.record_id,
          reason: "no_notification_retry",
        };
      }
      this.assertRecordInLedger(
        this.deps.store,
        parsed.ledger,
        parsed.record_id,
      );
      const delivery = this.deps.store.read((tx) =>
        tx.findLatestDeliveryBySource("action", parsed.record_id),
      );
      if (delivery === undefined) {
        return {
          outcome: "unsupported",
          ledger: parsed.ledger,
          record_id: parsed.record_id,
          reason: "no_delivery",
        };
      }
      // 只传服务端读到的 delivery_id；客户端不能指定其他投递。
      const status = await this.notifications.retryFromDevice(actor, {
        delivery_id: delivery.delivery_id,
      });
      return {
        outcome: "retried",
        ledger: parsed.ledger,
        record_id: parsed.record_id,
        notification: notificationStateOf({
          ...delivery,
          state: status.state,
        }),
        delivery_state: status.state,
        attempts: status.attempts,
        ...(status.next_retry_at === undefined
          ? {}
          : { next_retry_at: status.next_retry_at }),
        updated_at: status.updated_at,
        reexecuted: false,
      };
    });
  }

  /** 先确认主键属于所声明台账；跨台账或不存在一律失败关闭。 */
  private assertRecordInLedger(
    store: DomainStore,
    ledger: "email_action" | "social_react" | "message_send",
    recordId: string,
  ): void {
    const plan = store.read((tx) => {
      switch (ledger) {
        case "email_action":
          return tx.findActionPlan(makePlanId(recordId));
        case "social_react":
          return tx.findSocialReactPlan(makePlanId(recordId));
        case "message_send":
          return tx.findMessageSendPlan(makePlanId(recordId));
      }
    });
    if (plan === undefined) {
      throw new AppError("precondition_failed", "台账记录不存在");
    }
  }
}
