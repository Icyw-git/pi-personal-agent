/**
 * NEXT-11 L0 组合根：合成消息账户 + 消息发送服务 + 安全通知。
 *
 * 与邮件/社交行动中心相互独立；共享私有存储、时钟、id、日志、连接器注册表
 * 与 host 账户锁。结果通知复用 NotificationChannel/Delivery，只携带不透明
 * 台账引用与状态，不含正文、目标会话或远端消息 id。
 */

import type { MessageSendConnector } from "../ports/messageSendConnector.js";
import type { NotificationChannel } from "../ports/notificationChannel.js";
import type { ApplicationDeps } from "./support.js";
import type { ConnectorRegistry } from "./connectorRegistry.js";
import type { DispatchAuthGate } from "./dispatchAuthGate.js";
import { KeyedLock } from "./keyedLock.js";
import { MessageAccountService } from "./messageAccountService.js";
import { MessageSendService } from "./messageSendService.js";
import { NotificationService } from "./notificationService.js";

export interface MessageActionCenterServices {
  readonly accounts: MessageAccountService;
  readonly messages: MessageSendService;
  readonly notifications: NotificationService;
}

export interface MessageActionCenterOptions {
  readonly deps: ApplicationDeps;
  readonly connector: MessageSendConnector;
  readonly registry: ConnectorRegistry;
  readonly channel: NotificationChannel;
  readonly connectorTimeoutMs?: number | undefined;
  readonly notificationMaxAttempts?: number | undefined;
  readonly notificationRetryDelayMs?: number | undefined;
  /** 可选：host 级账户锁；同一实例应传给同账户的全部派发 handler。 */
  readonly lock?: KeyedLock | undefined;
  /** 可选：NEXT-08 写派发认证门；缺省不检查认证会话。 */
  readonly authGate?: DispatchAuthGate | undefined;
}

export function createMessageActionCenter(
  options: MessageActionCenterOptions,
): MessageActionCenterServices {
  const notifications = new NotificationService({
    deps: options.deps,
    channel: options.channel,
    ...(options.notificationMaxAttempts === undefined
      ? {}
      : { maxAttempts: options.notificationMaxAttempts }),
    ...(options.notificationRetryDelayMs === undefined
      ? {}
      : { retryDelayMs: options.notificationRetryDelayMs }),
  });
  return {
    accounts: new MessageAccountService(
      options.deps,
      options.connector.connector_id,
    ),
    messages: new MessageSendService({
      deps: options.deps,
      connector: options.connector,
      registry: options.registry,
      notifications,
      lock: options.lock ?? new KeyedLock(),
      ...(options.authGate === undefined ? {} : { authGate: options.authGate }),
      ...(options.connectorTimeoutMs === undefined
        ? {}
        : { connectorTimeoutMs: options.connectorTimeoutMs }),
    }),
    notifications,
  };
}
