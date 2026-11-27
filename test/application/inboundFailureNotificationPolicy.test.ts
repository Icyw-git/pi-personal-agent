/**
 * NEXT-07 切片 5 L0：死信提醒的静默时段与每日预算接线。
 *
 * 策略只把本地 Delivery 顺延到更晚的计划时间：不丢弃提醒、不改写死信台账、
 * 不新增第二条提醒、不调用连接器；relay 在到期前跳过、到期后正常投递，
 * 重启后顺延状态由持久 Delivery 恢复。全部使用合成来源与临时数据根。
 */

import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import type { ConnectorManifest } from "../../src/contracts/connector.js";
import type {
  InboundFailureNotificationPolicy,
  ObservationEnvelope,
  ObservationPollBatch,
  ObservationSourceBinding,
} from "../../src/contracts/observation.js";
import { AppError } from "../../src/contracts/errors.js";
import { ConnectorRegistry } from "../../src/application/connectorRegistry.js";
import type { ObservationIngestService } from "../../src/application/observationIngestService.js";
import type { ObservationPollingService } from "../../src/application/observationPollingService.js";
import {
  createObservationIngestService,
  createObservationPollingService,
} from "../../src/application/services.js";
import { FAKE_EMAIL_MANIFEST } from "../../src/adapters/fake/fakeEmailConnector.js";
import { FAKE_SOCIAL_MANIFEST } from "../../src/adapters/fake/fakeSocialReactConnector.js";
import { FeishuSimulatorChannel } from "../../src/adapters/fake/feishuSimulatorChannel.js";
import type {
  ObservationPollRequest,
  ObservationPoller,
} from "../../src/ports/observationPoller.js";
import { createHarness, TEST_ACTOR, type Harness } from "../support/harness.js";

const OBS_MANIFEST: ConnectorManifest = {
  connector_id: "obs-policy-email",
  service: "email",
  display_name: "合成入站策略来源",
  auth_kind: "password",
  capabilities: ["email.read"],
  allowed_hosts: ["example.test"],
  receipt_query: true,
};

const BINDING: ObservationSourceBinding = {
  binding_id: "binding_synthetic_policy",
  connector_id: "obs-policy-email",
  source_kind: "email",
  scope_kind: "account",
  scope_id: "account_synthetic_policy",
  event_types: ["mail.received"],
};

const BODY_CANARY = "合成策略正文：请在周五前补交实验报告。";
const OTHER_BODY = "合成策略正文：另一封内容不同的邮件。";

const QUIET_HOURS = {
  start_minute: 22 * 60,
  end_minute: 7 * 60,
  time_zone: "Asia/Shanghai",
};

const harnesses: Harness[] = [];

function registry(): ConnectorRegistry {
  return new ConnectorRegistry([
    FAKE_EMAIL_MANIFEST,
    FAKE_SOCIAL_MANIFEST,
    OBS_MANIFEST,
  ]);
}

function harness(options: {
  readonly start?: string;
  readonly channel?: FeishuSimulatorChannel;
} = {}): Harness {
  const created = createHarness({
    registry: registry(),
    ...(options.start === undefined ? {} : { start: options.start }),
    ...(options.channel === undefined ? {} : { channel: options.channel }),
  });
  harnesses.push(created);
  return created;
}

afterEach(() => {
  while (harnesses.length > 0) {
    harnesses.pop()?.cleanup();
  }
});

function ingestService(h: Harness): ObservationIngestService {
  return createObservationIngestService(h.deps, h.registry, [BINDING]);
}

class ScriptedPoller implements ObservationPoller {
  private readonly responses: ObservationPollBatch[];

  constructor(responses: readonly ObservationPollBatch[]) {
    this.responses = [...responses];
  }

  poll(_request: ObservationPollRequest): Promise<ObservationPollBatch> {
    const next = this.responses.shift();
    if (next === undefined) {
      return Promise.reject(new Error("没有更多合成批次"));
    }
    return Promise.resolve(next);
  }
}

function envelope(eventId: string, body: string = BODY_CANARY): ObservationEnvelope {
  return {
    event_id: eventId,
    event_type: "mail.received",
    object_id: `mail_${eventId}`,
    object_revision: 1,
    observed_at: "2026-11-15T00:00:00.000Z",
    body,
  };
}

function batch(...envelopes: ObservationEnvelope[]): ObservationPollBatch {
  return { envelopes };
}

function polling(
  h: Harness,
  poller: ObservationPoller,
  notificationPolicy?: InboundFailureNotificationPolicy,
): ObservationPollingService {
  return createObservationPollingService(
    h.deps,
    ingestService(h),
    [{ binding_id: BINDING.binding_id, poller }],
    notificationPolicy === undefined ? {} : { notificationPolicy },
  );
}

describe("NEXT-07 切片 5 死信提醒静默与预算", () => {
  it("静默时段只顺延提醒，重启后到点仍能投递", async () => {
    const channel = new FeishuSimulatorChannel();
    // 2026-11-15T15:00Z = 上海 23:00，处于 22:00–07:00 静默。
    const h = harness({ start: "2026-11-15T15:00:00.000Z", channel });
    const service = polling(
      h,
      new ScriptedPoller([
        batch(envelope("evt_quiet")),
        batch(envelope("evt_quiet", OTHER_BODY)),
      ]),
      { quiet_hours: QUIET_HOURS },
    );

    await service.pollOnce(BINDING.binding_id);
    const summary = await service.pollOnce(BINDING.binding_id);
    expect(summary).toMatchObject({
      stop_reason: "failed",
      failure: { event_id: "evt_quiet", code: "event_id_conflict" },
      failure_record: { attempts: 1, state: "dead_letter" },
    });

    const deferred = h.store.read((tx) => tx.listDeliveries(10))[0];
    expect(deferred).toMatchObject({
      template_id: "inbound_failure",
      state: "retry_wait",
      attempts: 0,
      next_retry_at: "2026-11-15T23:00:00.000Z",
      created_at: "2026-11-15T15:00:00.000Z",
    });
    // 保留期覆盖顺延后的计划时间，不会在静默期过期。
    expect(Date.parse(deferred?.expires_at ?? "")).toBeGreaterThanOrEqual(
      Date.parse("2026-11-16T23:00:00.000Z"),
    );
    expect(h.store.read((tx) => tx.countOutbox())).toBe(1);
    expect(
      h.logLines.filter((line) => line.includes("notification.deferred")),
    ).toHaveLength(1);

    // 到点前 relay 不再取出该项（AUDIT-39 在限量前排除未来项），
    // 因此既不计 skipped，也不消费尝试次数、不投递。
    expect(
      await h.actionCenter.notifications.relay(TEST_ACTOR, { limit: 10 }),
    ).toEqual({ delivered: 0, retry_wait: 0, failed: 0, skipped: 0 });
    expect(channel.cards).toHaveLength(0);

    // 重启后顺延状态由持久 Delivery 恢复。
    h.reopen();
    h.clock.set("2026-11-15T22:59:00.000Z");
    expect(
      await h.actionCenter.notifications.relay(TEST_ACTOR, { limit: 10 }),
    ).toEqual({ delivered: 0, retry_wait: 0, failed: 0, skipped: 0 });

    h.clock.set("2026-11-15T23:00:00.000Z");
    expect(
      await h.actionCenter.notifications.relay(TEST_ACTOR, { limit: 10 }),
    ).toEqual({ delivered: 1, retry_wait: 0, failed: 0, skipped: 0 });
    expect(h.store.read((tx) => tx.countDeliveries())).toBe(1);
    expect(h.store.read((tx) => tx.countOutbox())).toBe(1);
    expect(channel.cards).toHaveLength(1);
    expect(channel.cards[0]).toMatchObject({
      template_id: "inbound_failure",
      failure_state: "dead_letter",
      dead_letter_count: 1,
      deep_link: "pi-workbench://inbound-failures",
    });
    expect(h.logLines.join("\n")).not.toContain(BODY_CANARY);
    expect(h.logLines.join("\n")).not.toContain(OTHER_BODY);
  });

  it("每日预算把超出部分逐日顺延，已送达日继续占用当天预算", async () => {
    const h = harness({ start: "2026-11-16T10:00:00.000Z" });
    const service = polling(
      h,
      new ScriptedPoller([
        batch(envelope("evt_a"), envelope("evt_b"), envelope("evt_c")),
        batch(envelope("evt_a", OTHER_BODY)),
        batch(envelope("evt_b", OTHER_BODY)),
        batch(envelope("evt_c", OTHER_BODY)),
      ]),
      { daily_budget: 1 },
    );

    await service.pollOnce(BINDING.binding_id);
    await service.pollOnce(BINDING.binding_id);
    await service.pollOnce(BINDING.binding_id);
    const deliveries = h.store.read((tx) => tx.listDeliveries(10));
    expect(deliveries).toHaveLength(2);
    expect(deliveries[0]).toMatchObject({ state: "pending" });
    expect(deliveries[0]?.next_retry_at).toBeUndefined();
    expect(deliveries[1]).toMatchObject({
      state: "retry_wait",
      next_retry_at: "2026-11-17T00:00:00.000Z",
    });
    expect(
      h.logLines.filter((line) => line.includes("notification.deferred")),
    ).toHaveLength(1);

    expect(
      await h.actionCenter.notifications.relay(TEST_ACTOR, { limit: 10 }),
    ).toEqual({ delivered: 1, retry_wait: 0, failed: 0, skipped: 0 });

    h.clock.set("2026-11-17T00:00:00.000Z");
    expect(
      await h.actionCenter.notifications.relay(TEST_ACTOR, { limit: 10 }),
    ).toEqual({ delivered: 1, retry_wait: 0, failed: 0, skipped: 0 });

    // 已送达的顺延提醒占用 11-17 当日预算，新死信继续顺延到 11-18。
    const third = await service.pollOnce(BINDING.binding_id);
    expect(third).toMatchObject({
      stop_reason: "failed",
      failure: { event_id: "evt_c", code: "event_id_conflict" },
      failure_record: { attempts: 1, state: "dead_letter" },
    });
    const thirdDelivery = h.store.read((tx) => tx.listDeliveries(10))[2];
    expect(thirdDelivery).toMatchObject({
      state: "retry_wait",
      next_retry_at: "2026-11-18T00:00:00.000Z",
    });
    expect(h.store.read((tx) => tx.countDeliveries())).toBe(3);
    expect(h.store.read((tx) => tx.countObservationFailures("dead_letter"))).toBe(3);
  });

  it("未配置策略时保持立即排队，不写入顺延字段", async () => {
    const h = harness({ start: "2026-11-16T10:00:00.000Z" });
    const service = polling(
      h,
      new ScriptedPoller([
        batch(envelope("evt_default")),
        batch(envelope("evt_default", OTHER_BODY)),
      ]),
    );

    await service.pollOnce(BINDING.binding_id);
    await service.pollOnce(BINDING.binding_id);
    const delivery = h.store.read((tx) => tx.listDeliveries(10))[0];
    expect(delivery).toMatchObject({ state: "pending", attempts: 0 });
    expect(delivery?.next_retry_at).toBeUndefined();
    expect(
      h.logLines.filter((line) => line.includes("notification.deferred")),
    ).toHaveLength(0);
    expect(
      await h.actionCenter.notifications.relay(TEST_ACTOR, { limit: 10 }),
    ).toEqual({ delivered: 1, retry_wait: 0, failed: 0, skipped: 0 });
  });

  it("队首被未来通知占用时 relay 不再反复扫描同一批", async () => {
    const h = harness({ start: "2026-11-16T10:00:00.000Z" });
    const service = polling(
      h,
      new ScriptedPoller([
        batch(envelope("evt_a"), envelope("evt_b"), envelope("evt_c")),
        batch(envelope("evt_a", OTHER_BODY)),
        batch(envelope("evt_b", OTHER_BODY)),
      ]),
      { daily_budget: 1 },
    );

    // 三条事件产生两条死信提醒：一条即发、一条顺延到次日。
    await service.pollOnce(BINDING.binding_id);
    await service.pollOnce(BINDING.binding_id);
    await service.pollOnce(BINDING.binding_id);
    const queued = h.store.read((tx) => tx.listDeliveries(10));
    expect(queued).toHaveLength(2);
    expect(queued[0]).toMatchObject({ state: "pending" });
    expect(queued[1]).toMatchObject({ state: "retry_wait" });

    expect(
      await h.actionCenter.notifications.relay(TEST_ACTOR, { limit: 10 }),
    ).toEqual({ delivered: 1, retry_wait: 0, failed: 0, skipped: 0 });

    // 只剩未来项：在限量前被排除，因此既不投递也不计 skipped，
    // 不会每次 relay 都重复扫描同一批。
    expect(
      await h.actionCenter.notifications.relay(TEST_ACTOR, { limit: 10 }),
    ).toEqual({ delivered: 0, retry_wait: 0, failed: 0, skipped: 0 });
  });

  it("relays past an unsettled delivery at limit one and leaves it for recovery", async () => {
    const channel = new FeishuSimulatorChannel();
    const h = harness({ channel });
    const service = polling(h, new ScriptedPoller([
      batch(envelope("evt_first"), envelope("evt_second")),
      batch(envelope("evt_first", OTHER_BODY)),
      batch(envelope("evt_second", OTHER_BODY)),
    ]));
    await service.pollOnce(BINDING.binding_id);
    await service.pollOnce(BINDING.binding_id);
    h.clock.advanceMs(1);
    await service.pollOnce(BINDING.binding_id);
    const queued = h.store.read((tx) => tx.listDeliveries(10));
    expect(queued.map((delivery) => delivery.state)).toEqual(["pending", "pending"]);
    const [first, second] = queued;
    const notifications = h.actionCenter.notifications;

    const db = new DatabaseSync(join(h.root, "private-domain.sqlite"));
    try {
      db.exec(`CREATE TRIGGER reject_delivery_settlement
        BEFORE UPDATE OF state ON deliveries
        WHEN OLD.state = 'delivering' AND NEW.state = 'delivered'
        BEGIN SELECT RAISE(ABORT, 'synthetic settlement failure'); END`);
      await expect(notifications.relay(TEST_ACTOR, { limit: 1 })).rejects.toMatchObject({
        code: "internal_error",
      });
    } finally {
      db.exec("DROP TRIGGER IF EXISTS reject_delivery_settlement");
      db.close();
    }
    expect(channel.delivered.map((delivery) => delivery.delivery_id)).toEqual([first?.delivery_id]);
    expect(h.store.read((tx) => tx.listDeliveries(10)[0])).toMatchObject({
      state: "delivering",
      attempts: 1,
    });

    expect(await notifications.relay(TEST_ACTOR, { limit: 1 })).toEqual({
      delivered: 1, retry_wait: 0, failed: 0, skipped: 0,
    });
    expect(channel.delivered.map((delivery) => delivery.delivery_id)).toEqual([
      first?.delivery_id, second?.delivery_id,
    ]);
    expect(h.store.read((tx) => tx.listDeliveries(10)).map((delivery) => delivery.state))
      .toEqual(["delivering", "delivered"]);
    expect(notifications.recoverDeliveries(TEST_ACTOR)).toBe(1);
    expect(h.store.read((tx) => tx.listDeliveries(10)[0])).toMatchObject({
      state: "retry_wait",
      attempts: 1,
      next_retry_at: h.clock.now(),
    });
    expect(await notifications.relay(TEST_ACTOR, { limit: 1 })).toMatchObject({ delivered: 1 });
    expect(channel.delivered.map((delivery) => delivery.delivery_id)).toEqual([
      first?.delivery_id, second?.delivery_id, first?.delivery_id,
    ]);
    expect(h.connector.sendCount).toBe(0);
  });

  it("构造期拒绝非法预算与静默配置", () => {
    const h = harness();
    const poller = new ScriptedPoller([]);
    const build = (notificationPolicy: InboundFailureNotificationPolicy) =>
      polling(h, poller, notificationPolicy);

    for (const notificationPolicy of [
      { daily_budget: 0 },
      { daily_budget: 101 },
      { daily_budget: 1.5 },
      { quiet_hours: { ...QUIET_HOURS, start_minute: 1_440 } },
      { quiet_hours: { ...QUIET_HOURS, end_minute: -1 } },
      { quiet_hours: { ...QUIET_HOURS, time_zone: "Mars/Olympus" } },
    ]) {
      try {
        build(notificationPolicy);
        throw new Error("应当拒绝非法策略");
      } catch (error) {
        expect(error).toBeInstanceOf(AppError);
        expect((error as AppError).code).toBe("invalid_request");
      }
    }
  });
});
