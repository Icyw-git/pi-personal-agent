/**
 * 低敏通知 outbox / delivery。
 *
 * 业务结果与权威 Delivery 同事务落库；relay 只投递安全模板参数。
 * 通知失败只重试 Delivery，绝不重新调用业务连接器；重复投递也不会增加
 * 连接器调用次数。
 */

import { AppError, isAppError } from "../contracts/errors.js";
import type {
  ActionResultTemplateArgs,
  ActionExecutionState,
  ActionNotificationState,
  ActionPlan,
  ActionReceipt,
  DeliveryRecord,
  InboundFailureTemplateArgs,
  NotificationOutboxEntry,
  SafeDeliveryStatus,
  SuggestionReadyTemplateArgs,
} from "../contracts/action.js";
import type { Suggestion } from "../contracts/entities.js";
import type {
  InboundFailureNotificationPolicy,
  ObservationFailureRecord,
} from "../contracts/observation.js";
import {
  LOCAL_REVIEW_DIGEST_TEMPLATE_ID,
  type LocalReviewDigestArgs,
} from "../contracts/review.js";
import { planInboundFailureNotification } from "../domain/inboundFailureNotification.js";
import type { LocalReviewDeliveryPlan } from "../domain/reviewSchedule.js";
import type {
  SocialReactDispatch,
  SocialReactPlan,
} from "../contracts/social.js";
import type {
  MessageSendDispatch,
  MessageSendPlan,
} from "../contracts/message.js";
import {
  buildActionResultArgs,
  noticeNeedsAttention,
} from "../domain/actionNotification.js";
import { makeDeliveryId, makeOutboxId } from "../contracts/ids.js";
import type { DomainTransaction } from "../ports/domainStore.js";
import type {
  NotificationChannel,
  NotificationDeliveryResult,
} from "../ports/notificationChannel.js";
import {
  appendActivity,
  requireActor,
  requirePairedDeviceActor,
  runCommand,
  runCommandAsync,
  withTimeout,
  type ApplicationDeps,
} from "./support.js";
import {
  deliveryAckInputSchema,
  deliveryRefInputSchema,
  notificationRelayInputSchema,
  parseInput,
} from "../contracts/schemas.js";

const ACTION_TEMPLATE_ID = "action_result";
const SUGGESTION_TEMPLATE_ID = "suggestion_ready";
const SUGGESTION_DIGEST_TEMPLATE_ID = "suggestion_digest";
const INBOUND_FAILURE_TEMPLATE_ID = "inbound_failure";
const LOCAL_RECIPIENT = "local_workbench";
const DEFAULT_MAX_ATTEMPTS = 3;
const DEFAULT_RETRY_DELAY_MS = 60_000;
const DEFAULT_DELIVERY_TTL_MS = 24 * 60 * 60 * 1000;

export interface NotificationServiceOptions {
  readonly deps: ApplicationDeps;
  readonly channel: NotificationChannel;
  readonly maxAttempts?: number | undefined;
  readonly retryDelayMs?: number | undefined;
  readonly deliveryTtlMs?: number | undefined;
  readonly deliverTimeoutMs?: number | undefined;
}

export interface RelaySummary {
  readonly delivered: number;
  readonly retry_wait: number;
  readonly failed: number;
  readonly skipped: number;
}

export function notificationStateOf(
  delivery: DeliveryRecord | undefined,
): ActionNotificationState {
  if (delivery === undefined) {
    return "pending";
  }
  switch (delivery.state) {
    case "delivered":
      return "delivered";
    case "failed":
      return "failed";
    case "abandoned":
      return "abandoned";
    case "pending":
    case "delivering":
    case "retry_wait":
      return "pending";
  }
}

export function actionNeedsAttention(
  executionState: ActionExecutionState,
  receipt: ActionReceipt | undefined,
): boolean {
  return noticeNeedsAttention(executionState, receipt?.verification);
}

function safeArgs(
  plan: ActionPlan,
  receipt: ActionReceipt,
): ActionResultTemplateArgs {
  return buildActionResultArgs({
    ledger: "email_action",
    action_ref: plan.safe_ref,
    execution_state: plan.execution_state,
    verification: receipt.verification,
  });
}

/**
 * 为一次业务状态转移写入权威 Delivery 与 outbox。
 *
 * 同一计划同一 revision 只产生一条；更晚的 revision 通过 supersedes 关联前一条，
 * 不会把旧通知“修正”成新状态。
 */
export function queueActionNotification(
  deps: ApplicationDeps,
  tx: DomainTransaction,
  plan: ActionPlan,
  receipt: ActionReceipt,
  now: string,
  ttlMs: number = DEFAULT_DELIVERY_TTL_MS,
): DeliveryRecord | undefined {
  const latest = tx.findLatestDeliveryBySource("action", plan.plan_id);
  if (latest !== undefined && latest.source_revision === plan.revision) {
    return undefined;
  }
  const deliveryId = makeDeliveryId(deps.ids.next("delivery"));
  const outboxId = makeOutboxId(deps.ids.next("outbox"));
  const args = safeArgs(plan, receipt);
  const expiresAt = new Date(Date.parse(now) + ttlMs).toISOString();
  const delivery: DeliveryRecord = {
    delivery_id: deliveryId,
    source_kind: "action",
    source_id: plan.plan_id,
    source_revision: plan.revision,
    recipient: LOCAL_RECIPIENT,
    template_id: ACTION_TEMPLATE_ID,
    safe_args: args,
    state: "pending",
    attempts: 0,
    expires_at: expiresAt,
    ...(latest === undefined
      ? {}
      : { supersedes_delivery_id: latest.delivery_id }),
    created_at: now,
    updated_at: now,
  };
  tx.insertDelivery(delivery);
  tx.insertOutbox({
    outbox_id: outboxId,
    delivery_id: deliveryId,
    source_kind: "action",
    source_id: plan.plan_id,
    source_revision: plan.revision,
    recipient: LOCAL_RECIPIENT,
    template_id: ACTION_TEMPLATE_ID,
    safe_args: args,
    state: "pending",
    control_persisted_at: now,
    expires_at: expiresAt,
    created_at: now,
  });
  deps.logger.info("notification.queued", {
    entity_kind: "delivery",
    delivery_id: deliveryId,
  });
  return delivery;
}

/**
 * 为一条新提出/重开的建议写入权威 Delivery 与 outbox。
 *
 * 同一建议同一 revision 只产生一条；重开建议 revision 增加后才再次提醒。
 * 载荷只有建议不透明引用、类型与待处理计数，不含标题、正文或账户。
 */
export function queueSuggestionNotification(
  deps: ApplicationDeps,
  tx: DomainTransaction,
  suggestion: Suggestion,
  openCount: number,
  now: string,
  ttlMs: number = DEFAULT_DELIVERY_TTL_MS,
): DeliveryRecord | undefined {
  const latest = tx.findLatestDeliveryBySource(
    "suggestion",
    suggestion.suggestion_id,
  );
  if (latest !== undefined && latest.source_revision === suggestion.revision) {
    return undefined;
  }
  const deliveryId = makeDeliveryId(deps.ids.next("delivery"));
  const outboxId = makeOutboxId(deps.ids.next("outbox"));
  const args: SuggestionReadyTemplateArgs = {
    suggestion_ref: suggestion.suggestion_id,
    suggestion_kind: suggestion.kind,
    open_count: openCount,
  };
  const expiresAt = new Date(Date.parse(now) + ttlMs).toISOString();
  const delivery: DeliveryRecord = {
    delivery_id: deliveryId,
    source_kind: "suggestion",
    source_id: suggestion.suggestion_id,
    source_revision: suggestion.revision,
    recipient: LOCAL_RECIPIENT,
    template_id: SUGGESTION_TEMPLATE_ID,
    safe_args: args,
    state: "pending",
    attempts: 0,
    expires_at: expiresAt,
    ...(latest === undefined
      ? {}
      : { supersedes_delivery_id: latest.delivery_id }),
    created_at: now,
    updated_at: now,
  };
  tx.insertDelivery(delivery);
  tx.insertOutbox({
    outbox_id: outboxId,
    delivery_id: deliveryId,
    source_kind: "suggestion",
    source_id: suggestion.suggestion_id,
    source_revision: suggestion.revision,
    recipient: LOCAL_RECIPIENT,
    template_id: SUGGESTION_TEMPLATE_ID,
    safe_args: args,
    state: "pending",
    control_persisted_at: now,
    expires_at: expiresAt,
    created_at: now,
  });
  deps.logger.info("notification.queued", {
    entity_kind: "delivery",
    delivery_id: deliveryId,
  });
  return delivery;
}

export interface SuggestionDigestCounts {
  readonly open_count: number;
  readonly deadline_count: number;
  readonly inbox_count: number;
  readonly action_count: number;
  readonly account_count: number;
}

/**
 * 按策略每天最多一条摘要通知：同一天重复产生建议不会重复提醒。
 *
 * 摘要只含按类计数，不含对象引用、标题或正文；接收人仍是 local_workbench。
 */
export function queueSuggestionDigest(
  deps: ApplicationDeps,
  tx: DomainTransaction,
  policyId: string,
  counts: SuggestionDigestCounts,
  dayKey: string,
  now: string,
  ttlMs: number = DEFAULT_DELIVERY_TTL_MS,
): DeliveryRecord | undefined {
  const digestRef = `digest:${policyId}:${dayKey}`;
  const latest = tx.findLatestDeliveryBySource("suggestion", digestRef);
  if (latest !== undefined) {
    return undefined;
  }
  const deliveryId = makeDeliveryId(deps.ids.next("delivery"));
  const outboxId = makeOutboxId(deps.ids.next("outbox"));
  const args = {
    digest_ref: digestRef,
    ...counts,
  };
  const expiresAt = new Date(Date.parse(now) + ttlMs).toISOString();
  const delivery: DeliveryRecord = {
    delivery_id: deliveryId,
    source_kind: "suggestion",
    source_id: digestRef,
    source_revision: 1,
    recipient: LOCAL_RECIPIENT,
    template_id: SUGGESTION_DIGEST_TEMPLATE_ID,
    safe_args: args,
    state: "pending",
    attempts: 0,
    expires_at: expiresAt,
    created_at: now,
    updated_at: now,
  };
  tx.insertDelivery(delivery);
  tx.insertOutbox({
    outbox_id: outboxId,
    delivery_id: deliveryId,
    source_kind: "suggestion",
    source_id: digestRef,
    source_revision: 1,
    recipient: LOCAL_RECIPIENT,
    template_id: SUGGESTION_DIGEST_TEMPLATE_ID,
    safe_args: args,
    state: "pending",
    control_persisted_at: now,
    expires_at: expiresAt,
    created_at: now,
  });
  deps.logger.info("notification.queued", {
    entity_kind: "delivery",
    delivery_id: deliveryId,
  });
  return delivery;
}

export interface InboundFailureNotificationOptions {
  /** 投递保留期；静默/预算顺延会在此基础上延长到计划投递之后。 */
  readonly ttlMs?: number | undefined;
  /** 切片 5：静默时段与每日预算；省略时与切片 3 完全一致。 */
  readonly policy?: InboundFailureNotificationPolicy | undefined;
}

/**
 * NEXT-07 切片 3 / 5：入站事件转为死信后的低敏提醒。
 *
 * 每个上游事件键只提醒一次（`source_kind="system"`，永远不比较 revision），
 * 手动恢复后再次转死信不会重复提醒；死信台账仍是权威事实来源。
 * 载荷只有死信状态、当前死信总数与关注标记，不含事件身份、来源、对象 id、
 * 错误详情或正文。提醒不授予任何重放、受理或外部写权限。
 *
 * 切片 5 起可配置静默时段与每日预算：命中时仍然只写这一条 Delivery/outbox，
 * 以 `retry_wait` + `next_retry_at` 表示顺延，保留期延长到计划投递之后；
 * relay 到点前跳过、到点后正常投递，不需要新的调度器或第二次排队。
 */
export function queueInboundFailureNotification(
  deps: ApplicationDeps,
  tx: DomainTransaction,
  failure: ObservationFailureRecord,
  now: string,
  options: InboundFailureNotificationOptions = {},
): DeliveryRecord | undefined {
  const sourceId = inboundFailureSourceId(failure);
  const latest = tx.findLatestDeliveryBySource("system", sourceId);
  if (latest !== undefined) {
    return undefined;
  }
  const deadLetterCount = tx.countObservationFailures("dead_letter");
  if (deadLetterCount < 1) {
    throw new AppError("internal_error", "死信提醒缺少已提交的死信记录");
  }
  const plan = planInboundFailureNotification({
    now,
    ...(options.policy === undefined ? {} : { policy: options.policy }),
    countScheduled: (from, to) =>
      tx.countDeliveriesByTemplate(INBOUND_FAILURE_TEMPLATE_ID, from, to),
  });
  const ttlMs = options.ttlMs ?? DEFAULT_DELIVERY_TTL_MS;
  const deliveryId = makeDeliveryId(deps.ids.next("delivery"));
  const outboxId = makeOutboxId(deps.ids.next("outbox"));
  const args: InboundFailureTemplateArgs = {
    failure_state: "dead_letter",
    dead_letter_count: deadLetterCount,
    needs_attention: true,
  };
  const expiresAt = new Date(
    Math.max(Date.parse(now), Date.parse(plan.deliver_after)) + ttlMs,
  ).toISOString();
  const delivery: DeliveryRecord = {
    delivery_id: deliveryId,
    source_kind: "system",
    source_id: sourceId,
    source_revision: 1,
    recipient: LOCAL_RECIPIENT,
    template_id: INBOUND_FAILURE_TEMPLATE_ID,
    safe_args: args,
    state: plan.deferred ? "retry_wait" : "pending",
    attempts: 0,
    ...(plan.deferred ? { next_retry_at: plan.deliver_after } : {}),
    expires_at: expiresAt,
    created_at: now,
    updated_at: now,
  };
  tx.insertDelivery(delivery);
  tx.insertOutbox({
    outbox_id: outboxId,
    delivery_id: deliveryId,
    source_kind: "system",
    source_id: sourceId,
    source_revision: 1,
    recipient: LOCAL_RECIPIENT,
    template_id: INBOUND_FAILURE_TEMPLATE_ID,
    safe_args: args,
    state: "pending",
    control_persisted_at: now,
    expires_at: expiresAt,
    created_at: now,
  });
  deps.logger.info("notification.queued", {
    entity_kind: "delivery",
    delivery_id: deliveryId,
  });
  if (plan.deferred) {
    deps.logger.info("notification.deferred", {
      entity_kind: "delivery",
      delivery_id: deliveryId,
    });
  }
  return delivery;
}

/**
 * NEXT-06 切片 2：本机回顾的低敏摘要投递。
 *
 * 每个策略、周期与周期键最多一条 Delivery/outbox；载荷只有计数、周期与
 * 不透明引用，不含标题、预览、事实值或账户标识。静默/预算命中时仍只写
 * 这一条，以 `retry_wait` + `next_retry_at` 表示顺延。
 */
export function queueLocalReviewNotification(
  deps: ApplicationDeps,
  tx: DomainTransaction,
  input: {
    readonly source_id: string;
    readonly args: LocalReviewDigestArgs;
    readonly plan: LocalReviewDeliveryPlan;
    readonly now: string;
    readonly ttlMs?: number | undefined;
  },
): DeliveryRecord {
  const ttlMs = input.ttlMs ?? DEFAULT_DELIVERY_TTL_MS;
  const deliveryId = makeDeliveryId(deps.ids.next("delivery"));
  const outboxId = makeOutboxId(deps.ids.next("outbox"));
  const expiresAt = new Date(
    Math.max(Date.parse(input.now), Date.parse(input.plan.deliver_after)) + ttlMs,
  ).toISOString();
  const delivery: DeliveryRecord = {
    delivery_id: deliveryId,
    source_kind: "system",
    source_id: input.source_id,
    source_revision: 1,
    recipient: LOCAL_RECIPIENT,
    template_id: LOCAL_REVIEW_DIGEST_TEMPLATE_ID,
    safe_args: input.args,
    state: input.plan.deferred ? "retry_wait" : "pending",
    attempts: 0,
    ...(input.plan.deferred ? { next_retry_at: input.plan.deliver_after } : {}),
    expires_at: expiresAt,
    created_at: input.now,
    updated_at: input.now,
  };
  tx.insertDelivery(delivery);
  tx.insertOutbox({
    outbox_id: outboxId,
    delivery_id: deliveryId,
    source_kind: "system",
    source_id: input.source_id,
    source_revision: 1,
    recipient: LOCAL_RECIPIENT,
    template_id: LOCAL_REVIEW_DIGEST_TEMPLATE_ID,
    safe_args: input.args,
    state: "pending",
    control_persisted_at: input.now,
    expires_at: expiresAt,
    created_at: input.now,
  });
  deps.logger.info("notification.queued", {
    entity_kind: "delivery",
    delivery_id: deliveryId,
  });
  if (input.plan.deferred) {
    deps.logger.info("notification.deferred", {
      entity_kind: "delivery",
      delivery_id: deliveryId,
    });
  }
  return delivery;
}

function inboundFailureSourceId(failure: ObservationFailureRecord): string {  return [
    "observation_failure",
    failure.connector_id,
    failure.scope_kind,
    failure.scope_id,
    failure.event_id,
  ]
    .map((part) => encodeURIComponent(part))
    .join(":");
}

/**
 * R9：互动计划结果的安全通知。
 *
 * 与邮件共用 `action_result` 模板与 Delivery/outbox；safe_args 只含不透明
 * 引用、执行/核验状态与是否需要关注，不含目标对象 id 或反应内容。
 */
export function queueSocialActionNotification(
  deps: ApplicationDeps,
  tx: DomainTransaction,
  plan: SocialReactPlan,
  dispatch: SocialReactDispatch,
  now: string,
  ttlMs: number = DEFAULT_DELIVERY_TTL_MS,
): DeliveryRecord | undefined {
  const latest = tx.findLatestDeliveryBySource("action", plan.plan_id);
  if (latest !== undefined && latest.source_revision === plan.revision) {
    return undefined;
  }
  const deliveryId = makeDeliveryId(deps.ids.next("delivery"));
  const outboxId = makeOutboxId(deps.ids.next("outbox"));
  const args = buildActionResultArgs({
    ledger: "social_react",
    action_ref: plan.safe_ref,
    execution_state: plan.state,
    verification: dispatch.verification,
  });
  const expiresAt = new Date(Date.parse(now) + ttlMs).toISOString();
  const delivery: DeliveryRecord = {
    delivery_id: deliveryId,
    source_kind: "action",
    source_id: plan.plan_id,
    source_revision: plan.revision,
    recipient: LOCAL_RECIPIENT,
    template_id: ACTION_TEMPLATE_ID,
    safe_args: args,
    state: "pending",
    attempts: 0,
    expires_at: expiresAt,
    ...(latest === undefined
      ? {}
      : { supersedes_delivery_id: latest.delivery_id }),
    created_at: now,
    updated_at: now,
  };
  tx.insertDelivery(delivery);
  tx.insertOutbox({
    outbox_id: outboxId,
    delivery_id: deliveryId,
    source_kind: "action",
    source_id: plan.plan_id,
    source_revision: plan.revision,
    recipient: LOCAL_RECIPIENT,
    template_id: ACTION_TEMPLATE_ID,
    safe_args: args,
    state: "pending",
    control_persisted_at: now,
    expires_at: expiresAt,
    created_at: now,
  });
  deps.logger.info("notification.queued", {
    entity_kind: "delivery",
    delivery_id: deliveryId,
  });
  return delivery;
}

/**
 * NEXT-11 切片 2：消息发送结果的安全通知。
 *
 * 与邮件/social 共用 `action_result` 模板、Delivery/outbox 与去重规则；
 * safe_args 只有不透明台账/动作引用、执行/核验状态与关注标记，
 * 不含目标会话 id、正文或远端消息 id。消息台账不产生独立的正文通知。
 */
export function queueMessageActionNotification(
  deps: ApplicationDeps,
  tx: DomainTransaction,
  plan: MessageSendPlan,
  dispatch: MessageSendDispatch,
  now: string,
  ttlMs: number = DEFAULT_DELIVERY_TTL_MS,
): DeliveryRecord | undefined {
  const latest = tx.findLatestDeliveryBySource("action", plan.plan_id);
  if (latest !== undefined && latest.source_revision === plan.revision) {
    return undefined;
  }
  const deliveryId = makeDeliveryId(deps.ids.next("delivery"));
  const outboxId = makeOutboxId(deps.ids.next("outbox"));
  const args = buildActionResultArgs({
    ledger: "message_send",
    action_ref: plan.safe_ref,
    execution_state: plan.state,
    verification: dispatch.verification,
  });
  const expiresAt = new Date(Date.parse(now) + ttlMs).toISOString();
  const delivery: DeliveryRecord = {
    delivery_id: deliveryId,
    source_kind: "action",
    source_id: plan.plan_id,
    source_revision: plan.revision,
    recipient: LOCAL_RECIPIENT,
    template_id: ACTION_TEMPLATE_ID,
    safe_args: args,
    state: "pending",
    attempts: 0,
    expires_at: expiresAt,
    ...(latest === undefined
      ? {}
      : { supersedes_delivery_id: latest.delivery_id }),
    created_at: now,
    updated_at: now,
  };
  tx.insertDelivery(delivery);
  tx.insertOutbox({
    outbox_id: outboxId,
    delivery_id: deliveryId,
    source_kind: "action",
    source_id: plan.plan_id,
    source_revision: plan.revision,
    recipient: LOCAL_RECIPIENT,
    template_id: ACTION_TEMPLATE_ID,
    safe_args: args,
    state: "pending",
    control_persisted_at: now,
    expires_at: expiresAt,
    created_at: now,
  });
  deps.logger.info("notification.queued", {
    entity_kind: "delivery",
    delivery_id: deliveryId,
  });
  return delivery;
}

export class NotificationService {
  private readonly deps: ApplicationDeps;
  private readonly channel: NotificationChannel;
  private readonly maxAttempts: number;
  private readonly retryDelayMs: number;
  private readonly deliveryTtlMs: number;
  private readonly deliverTimeoutMs: number;

  constructor(options: NotificationServiceOptions) {
    this.deps = options.deps;
    this.channel = options.channel;
    this.maxAttempts = options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
    this.retryDelayMs = options.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS;
    this.deliveryTtlMs = options.deliveryTtlMs ?? DEFAULT_DELIVERY_TTL_MS;
    this.deliverTimeoutMs = options.deliverTimeoutMs ?? 5_000;
  }

  async relay(actor: unknown, input: unknown): Promise<RelaySummary> {
    requireActor(actor);
    const parsed = parseInput(notificationRelayInputSchema, input);
    const limit = parsed.limit ?? 20;
    return runCommandAsync(this.deps, "relayNotifications", async () => {
      // AUDIT-39：在限量前排除未到期的重试项，避免队首长期占位。
      const now = this.deps.clock.now();
      const entries = this.deps.store.read((tx) =>
        tx.listRelayableOutbox(limit, now),
      );
      const summary = {
        delivered: 0,
        retry_wait: 0,
        failed: 0,
        skipped: 0,
      };
      for (const entry of entries) {
        const delivered = await this.relayEntry(entry);
        if (delivered === null) {
          summary.skipped += 1;
        } else if (delivered.state === "delivered") {
          summary.delivered += 1;
        } else if (delivered.state === "retry_wait") {
          summary.retry_wait += 1;
        } else {
          summary.failed += 1;
        }
      }
      return summary;
    });
  }

  async retry(actor: unknown, input: unknown): Promise<SafeDeliveryStatus> {
    requireActor(actor);
    return this.retryDelivery(input);
  }

  /**
   * NEXT-01：已配对手机的私密台账页重送同一通知。
   *
   * 与本地重试共用同一实现，只放宽 actor 为已配对设备；仍只重送低敏
   * Delivery，不重新执行原业务动作，也不新建业务派发。
   */
  async retryFromDevice(
    actor: unknown,
    input: unknown,
  ): Promise<SafeDeliveryStatus> {
    requirePairedDeviceActor(actor);
    return this.retryDelivery(input);
  }

  private retryDelivery(input: unknown): Promise<SafeDeliveryStatus> {
    const parsed = parseInput(deliveryRefInputSchema, input);
    return runCommandAsync(this.deps, "retryNotification", async () => {
      const now = this.deps.clock.now();
      const delivery = this.deps.store.read((tx) =>
        tx.findDelivery(makeDeliveryId(parsed.delivery_id)),
      );
      if (delivery === undefined) {
        throw new AppError("precondition_failed", "投递记录不存在");
      }
      if (delivery.state === "delivered") {
        return this.safeStatus(delivery);
      }
      if (delivery.state === "abandoned") {
        throw new AppError("delivery_expired");
      }
      if (delivery.state === "delivering") {
        throw new AppError("precondition_failed", "投递正在进行");
      }
      if (Date.parse(now) >= Date.parse(delivery.expires_at)) {
        this.deps.store.transaction((tx) => {
          tx.updateDelivery(
            { ...delivery, state: "abandoned", updated_at: now },
            delivery.attempts,
          );
        });
        throw new AppError("delivery_expired");
      }
      const reset = this.deps.store.transaction((tx) => {
        const updated: DeliveryRecord = {
          ...delivery,
          state: "pending",
          updated_at: now,
        };
        const { next_retry_at: _retry, ...withoutRetry } = updated;
        tx.updateDelivery(withoutRetry, delivery.attempts);
        return withoutRetry;
      });
      const result = await this.deliverOne(reset);
      return this.safeStatus(result);
    });
  }

  /**
   * 启动时调用：未确认的 `delivering` 一律退回 `retry_wait`，不自动重发业务。
   *
   * AUDIT-40：按状态分页推进，覆盖第 101 条及以后的在途记录；不能再用
   * “最早 100 条历史记录”代替未决查询。重复恢复幂等，不调用业务连接器。
   */
  recoverDeliveries(actor: unknown): number {
    requireActor(actor);
    return runCommand(this.deps, "recoverPendingActions", () => {
      const now = this.deps.clock.now();
      let recovered = 0;
      let cursor:
        | { readonly updated_at: string; readonly delivery_id: string }
        | undefined;
      // 每页 100 条，最多推进 200 页，保证单次调用有界。
      for (let page = 0; page < 200; page += 1) {
        const deliveries = this.deps.store.read((tx) =>
          tx.listDeliveriesByState("delivering", 100, cursor),
        );
        if (deliveries.length === 0) {
          break;
        }
        for (const delivery of deliveries) {
          this.deps.store.transaction((tx) => {
            tx.updateDelivery(
              {
                ...delivery,
                state: "retry_wait",
                next_retry_at: now,
                updated_at: now,
              },
              delivery.attempts,
            );
          });
          recovered += 1;
          this.deps.logger.warn("notification.retry_wait", {
            entity_kind: "delivery",
            delivery_id: delivery.delivery_id,
            retry_count: delivery.attempts,
          });
        }
        const last = deliveries[deliveries.length - 1] as DeliveryRecord;
        cursor = {
          updated_at: last.updated_at,
          delivery_id: last.delivery_id,
        };
      }
      return recovered;
    });
  }

  /**
   * 确认通知已在本地工作台送达（回执台账）。
   *
   * 同一 delivery + recipient 只有一条；重复确认幂等。首切片只接受
   * local_workbench，真实设备接收需要单独的传输与授权批次。
   */
  acknowledge(actor: unknown, input: unknown): SafeDeliveryStatus {
    requireActor(actor);
    const parsed = parseInput(deliveryAckInputSchema, input);
    return runCommand(this.deps, "acknowledgeDelivery", () => {
      const deliveryId = makeDeliveryId(parsed.delivery_id);
      const now = this.deps.clock.now();
      const delivery = this.deps.store.read((tx) => tx.findDelivery(deliveryId));
      if (delivery === undefined) {
        throw new AppError("precondition_failed", "投递记录不存在");
      }
      if (delivery.state !== "delivered") {
        throw new AppError("precondition_failed", "仅已送达的通知可确认");
      }
      const existing = this.deps.store.read((tx) =>
        tx.findDeliveryAck(deliveryId, parsed.recipient),
      );
      if (existing === undefined) {
        this.deps.store.transaction((tx) => {
          tx.insertDeliveryAck({
            delivery_id: deliveryId,
            recipient: parsed.recipient,
            revision: 1,
            acked_at: now,
          });
          appendActivity(
            this.deps,
            tx,
            now,
            "delivery.acked",
            "delivery",
            deliveryId,
            1,
            1,
          );
        });
        this.deps.logger.info("notification.acked", {
          entity_kind: "delivery",
          delivery_id: deliveryId,
        });
      }
      return this.safeStatus(delivery);
    });
  }

  getStatus(input: unknown): SafeDeliveryStatus {
    const parsed = parseInput(deliveryRefInputSchema, input);
    return runCommand(this.deps, "getSafeDeliveryStatus", () => {
      const delivery = this.deps.store.read((tx) =>
        tx.findDelivery(makeDeliveryId(parsed.delivery_id)),
      );
      if (delivery === undefined) {
        throw new AppError("precondition_failed", "投递记录不存在");
      }
      return this.safeStatus(delivery);
    });
  }

  /** 内部使用：为业务结果排队通知，与业务事务共用同一提交。 */
  queue(
    tx: DomainTransaction,
    plan: ActionPlan,
    receipt: ActionReceipt,
    now: string,
  ): DeliveryRecord | undefined {
    return queueActionNotification(
      this.deps,
      tx,
      plan,
      receipt,
      now,
      this.deliveryTtlMs,
    );
  }

  /** R9：互动计划结果通知，与邮件共用 Delivery/outbox 和安全模板。 */
  queueSocial(
    tx: DomainTransaction,
    plan: SocialReactPlan,
    dispatch: SocialReactDispatch,
    now: string,
  ): DeliveryRecord | undefined {
    return queueSocialActionNotification(
      this.deps,
      tx,
      plan,
      dispatch,
      now,
      this.deliveryTtlMs,
    );
  }

  /** NEXT-11 切片 2：消息发送结果通知，只携带不透明引用与状态。 */
  queueMessage(
    tx: DomainTransaction,
    plan: MessageSendPlan,
    dispatch: MessageSendDispatch,
    now: string,
  ): DeliveryRecord | undefined {
    return queueMessageActionNotification(
      this.deps,
      tx,
      plan,
      dispatch,
      now,
      this.deliveryTtlMs,
    );
  }

  private async relayEntry(
    entry: NotificationOutboxEntry,
  ): Promise<DeliveryRecord | null> {
    const now = this.deps.clock.now();
    const delivery = this.deps.store.read((tx) =>
      tx.findDelivery(entry.delivery_id),
    );
    if (delivery === undefined) {
      this.deps.store.transaction((tx) => {
        tx.updateOutbox({ ...entry, state: "abandoned" });
      });
      this.deps.logger.error("notification.failed", {
        entity_kind: "delivery",
        delivery_id: entry.delivery_id,
        code: "internal_error",
      });
      return null;
    }
    if (delivery.state === "delivered") {
      this.markOutboxRelayed(entry, now);
      return delivery;
    }
    if (delivery.state === "failed" || delivery.state === "abandoned") {
      this.deps.store.transaction((tx) => {
        tx.updateOutbox({ ...entry, state: "abandoned" });
      });
      return delivery;
    }
    if (delivery.state === "delivering") {
      return null;
    }
    if (
      delivery.state === "retry_wait" &&
      delivery.next_retry_at !== undefined &&
      Date.parse(delivery.next_retry_at) > Date.parse(now)
    ) {
      return null;
    }
    if (Date.parse(now) >= Date.parse(delivery.expires_at)) {
      this.deps.store.transaction((tx) => {
        tx.updateDelivery(
          { ...delivery, state: "abandoned", updated_at: now },
          delivery.attempts,
        );
        tx.updateOutbox({ ...entry, state: "abandoned" });
      });
      return { ...delivery, state: "abandoned", updated_at: now };
    }
    return this.deliverOne(delivery);
  }

  private async deliverOne(delivery: DeliveryRecord): Promise<DeliveryRecord> {
    const now = this.deps.clock.now();
    const claimed = this.deps.store.transaction((tx) => {
      const current = tx.findDelivery(delivery.delivery_id);
      if (current === undefined) {
        throw new AppError("precondition_failed", "投递记录不存在");
      }
      if (current.state === "delivered") {
        return current;
      }
      if (current.state === "delivering") {
        throw new AppError("precondition_failed", "投递正在进行");
      }
      const next: DeliveryRecord = {
        ...current,
        state: "delivering",
        attempts: current.attempts + 1,
        updated_at: now,
      };
      const { next_retry_at: _retry, ...withoutRetry } = next;
      tx.updateDelivery(withoutRetry, current.attempts);
      return withoutRetry;
    });
    if (claimed.state === "delivered") {
      return claimed;
    }

    let result: NotificationDeliveryResult;
    try {
      result = await withTimeout(
        this.channel.deliver({
          delivery_id: claimed.delivery_id,
          recipient: claimed.recipient,
          template_id: claimed.template_id,
          safe_args: claimed.safe_args,
        }),
        this.deliverTimeoutMs,
      );
    } catch (error) {
      result = {
        kind: "failed",
        code: isAppError(error) ? error.code : "delivery_unavailable",
      };
    }

    const finishedAt = this.deps.clock.now();
    if (result.kind === "delivered") {
      return this.deps.store.transaction((tx) => {
        const updated: DeliveryRecord = {
          ...claimed,
          state: "delivered",
          updated_at: finishedAt,
        };
        tx.updateDelivery(updated, claimed.attempts);
        const outbox = tx.findOutboxByDelivery(updated.delivery_id);
        if (outbox !== undefined) {
          tx.updateOutbox({
            ...outbox,
            state: "relayed",
            control_persisted_at: finishedAt,
          });
        }
        this.deps.logger.info("notification.delivered", {
          entity_kind: "delivery",
          delivery_id: updated.delivery_id,
          retry_count: updated.attempts - 1,
        });
        return updated;
      });
    }

    const exhausted = claimed.attempts >= this.maxAttempts;
    const nextRetryAt = new Date(
      Date.parse(finishedAt) + this.retryDelayMs,
    ).toISOString();
    return this.deps.store.transaction((tx) => {
      const updated: DeliveryRecord = exhausted
        ? {
            ...claimed,
            state: "failed",
            last_error_code: result.code,
            updated_at: finishedAt,
          }
        : {
            ...claimed,
            state: "retry_wait",
            next_retry_at: nextRetryAt,
            last_error_code: result.code,
            updated_at: finishedAt,
          };
      tx.updateDelivery(updated, claimed.attempts);
      this.deps.logger.warn(
        exhausted ? "notification.failed" : "notification.retry_wait",
        {
          entity_kind: "delivery",
          delivery_id: updated.delivery_id,
          code: result.code,
          retry_count: updated.attempts,
        },
      );
      return updated;
    });
  }

  private markOutboxRelayed(entry: NotificationOutboxEntry, now: string): void {
    if (entry.state === "relayed") {
      return;
    }
    this.deps.store.transaction((tx) => {
      tx.updateOutbox({
        ...entry,
        state: "relayed",
        control_persisted_at: entry.control_persisted_at ?? now,
      });
    });
  }

  private safeStatus(delivery: DeliveryRecord): SafeDeliveryStatus {
    const ack = this.deps.store.read((tx) =>
      tx.findDeliveryAck(delivery.delivery_id, delivery.recipient),
    );
    return {
      delivery_id: delivery.delivery_id,
      source_kind: delivery.source_kind,
      source_id: delivery.source_id,
      template_id: delivery.template_id,
      state: delivery.state,
      attempts: delivery.attempts,
      ...(delivery.next_retry_at === undefined
        ? {}
        : { next_retry_at: delivery.next_retry_at }),
      ...(ack === undefined
        ? {}
        : { acknowledged: true, acked_at: ack.acked_at }),
      updated_at: delivery.updated_at,
    };
  }
}
