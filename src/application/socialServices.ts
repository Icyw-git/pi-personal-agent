/**
 * R9 L0 组合根：合成社交账户 + 互动反应服务 + 安全通知。
 *
 * 与邮件行动中心相互独立；共享私有存储、时钟、id、日志、连接器注册表与
 * 通知 Delivery/outbox。通知只携带安全模板参数，不含目标对象 id 或反应内容。
 */

import type { SocialReactConnector } from "../ports/socialReactConnector.js";
import type { NotificationChannel } from "../ports/notificationChannel.js";
import type { ApplicationDeps } from "./support.js";
import type { ConnectorRegistry } from "./connectorRegistry.js";
import { KeyedLock } from "./keyedLock.js";
import { NotificationService } from "./notificationService.js";
import { createLedgerDispatchReadiness } from "./dispatchReadiness.js";
import { SocialAccountService } from "./socialAccountService.js";
import { SocialReactService } from "./socialReactService.js";

export interface SocialActionCenterServices {
  readonly accounts: SocialAccountService;
  readonly reactions: SocialReactService;
  readonly notifications: NotificationService;
}

export interface SocialActionCenterOptions {
  readonly deps: ApplicationDeps;
  readonly connector: SocialReactConnector;
  readonly registry: ConnectorRegistry;
  readonly channel: NotificationChannel;
  readonly connectorTimeoutMs?: number | undefined;
  readonly notificationMaxAttempts?: number | undefined;
  readonly notificationRetryDelayMs?: number | undefined;
  /** 可选：host 级账户锁；同一实例应传给同账户的全部派发 handler。 */
  readonly lock?: KeyedLock | undefined;
}

export function createSocialActionCenter(
  options: SocialActionCenterOptions,
): SocialActionCenterServices {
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
    accounts: new SocialAccountService(
      options.deps,
      options.connector.connector_id,
    ),
    reactions: new SocialReactService({
      deps: options.deps,
      connector: options.connector,
      registry: options.registry,
      notifications,
      lock: options.lock ?? new KeyedLock(),
      dispatchReadiness: createLedgerDispatchReadiness(
        options.deps,
        "social_react",
      ),
      ...(options.connectorTimeoutMs === undefined
        ? {}
        : { connectorTimeoutMs: options.connectorTimeoutMs }),
    }),
    notifications,
  };
}
