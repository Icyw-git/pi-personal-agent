/**
 * NEXT-07 切片 3 L0：入站死信的低敏通知投影。
 *
 * 死信提交后只排队一条 `inbound_failure` 提醒；载荷只有死信状态、当前
 * 死信总数与关注标记，不含事件身份、来源、对象、错误详情或正文。
 * 提醒按事件键永久去重；写入失败只记录稳定错误码，不改变死信行或摘要。
 * 全部使用合成来源、临时数据根与 fake 通道。
 */

import { afterEach, describe, expect, it } from "vitest";
import {
  DEFAULT_STORE_LIMITS,
  type StoreLimits,
} from "../../src/contracts/common.js";
import type { ConnectorManifest } from "../../src/contracts/connector.js";
import type {
  ObservationEnvelope,
  ObservationPollBatch,
  ObservationSourceBinding,
} from "../../src/contracts/observation.js";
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
  connector_id: "obs-notify-email",
  service: "email",
  display_name: "合成入站通知来源",
  auth_kind: "password",
  capabilities: ["email.read"],
  allowed_hosts: ["example.test"],
  receipt_query: true,
};

const BINDING: ObservationSourceBinding = {
  binding_id: "binding_synthetic_notify",
  connector_id: "obs-notify-email",
  source_kind: "email",
  scope_kind: "account",
  scope_id: "account_synthetic_notify",
  event_types: ["mail.received"],
};

const BODY_CANARY = "合成死信正文：请周五前补交实验报告。";
const OTHER_BODY = "合成死信正文：另一封不同内容的邮件。";
const THIRD_BODY = "合成死信正文：第三封不同内容的邮件。";

const harnesses: Harness[] = [];

function registry(): ConnectorRegistry {
  return new ConnectorRegistry([
    FAKE_EMAIL_MANIFEST,
    FAKE_SOCIAL_MANIFEST,
    OBS_MANIFEST,
  ]);
}

function harness(options: {
  readonly limits?: StoreLimits;
  readonly channel?: FeishuSimulatorChannel;
} = {}): Harness {
  const created = createHarness({
    registry: registry(),
    ...(options.limits === undefined ? {} : { limits: options.limits }),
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
  readonly requests: ObservationPollRequest[] = [];
  private readonly responses: ObservationPollBatch[];

  constructor(responses: readonly ObservationPollBatch[]) {
    this.responses = [...responses];
  }

  poll(request: ObservationPollRequest): Promise<ObservationPollBatch> {
    this.requests.push(request);
    const next = this.responses.shift();
    if (next === undefined) {
      return Promise.reject(new Error("没有更多合成批次"));
    }
    return Promise.resolve(next);
  }
}

function envelope(overrides: {
  readonly event_id: string;
  readonly object_id: string;
  readonly body?: string;
}): ObservationEnvelope {
  return {
    event_id: overrides.event_id,
    event_type: "mail.received",
    object_id: overrides.object_id,
    object_revision: 1,
    observed_at: "2026-11-15T00:00:00.000Z",
    body: overrides.body ?? BODY_CANARY,
  };
}

function polling(
  h: Harness,
  poller: ObservationPoller,
): ObservationPollingService {
  return createObservationPollingService(
    h.deps,
    ingestService(h),
    [{ binding_id: BINDING.binding_id, poller }],
  );
}

function queuedLogCount(h: Harness): number {
  return h.logLines.filter((line) => line.includes("notification.queued"))
    .length;
}

describe("NEXT-07 切片 3 入站死信通知", () => {
  it("确定性冲突只排队一条安全提醒，并渲染私密失败页卡片", async () => {
    const channel = new FeishuSimulatorChannel();
    const h = harness({ channel });
    const poller = new ScriptedPoller([
      { envelopes: [envelope({ event_id: "evt_notify_1", object_id: "mail_1" })] },
      {
        envelopes: [
          envelope({
            event_id: "evt_notify_1",
            object_id: "mail_1",
            body: OTHER_BODY,
          }),
        ],
      },
    ]);
    const service = polling(h, poller);

    await service.pollOnce(BINDING.binding_id);
    expect(h.store.read((tx) => tx.countDeliveries())).toBe(0);

    const summary = await service.pollOnce(BINDING.binding_id);
    expect(summary).toMatchObject({
      stop_reason: "failed",
      failure: { event_id: "evt_notify_1", code: "event_id_conflict" },
      failure_record: { attempts: 1, state: "dead_letter" },
    });

    expect(h.store.read((tx) => tx.countOutbox())).toBe(1);
    const delivery = h.store.read((tx) => tx.listDeliveries(10))[0];
    expect(delivery).toMatchObject({
      source_kind: "system",
      source_revision: 1,
      recipient: "local_workbench",
      template_id: "inbound_failure",
      state: "pending",
      attempts: 0,
      safe_args: {
        failure_state: "dead_letter",
        dead_letter_count: 1,
        needs_attention: true,
      },
    });
    expect(Object.keys(delivery?.safe_args ?? {}).sort()).toEqual([
      "dead_letter_count",
      "failure_state",
      "needs_attention",
    ]);
    const safePayload = JSON.stringify(delivery?.safe_args);
    expect(safePayload).not.toContain("evt_notify_1");
    expect(safePayload).not.toContain(BINDING.connector_id);
    expect(safePayload).not.toContain(BINDING.scope_id);
    expect(safePayload).not.toContain(BODY_CANARY);
    expect(safePayload).not.toContain(OTHER_BODY);
    expect(queuedLogCount(h)).toBe(1);

    const relayed = await h.actionCenter.notifications.relay(TEST_ACTOR, {
      limit: 10,
    });
    expect(relayed).toEqual({
      delivered: 1,
      retry_wait: 0,
      failed: 0,
      skipped: 0,
    });
    expect(channel.cards).toEqual([
      {
        delivery_id: delivery?.delivery_id,
        template_id: "inbound_failure",
        failure_state: "dead_letter",
        dead_letter_count: 1,
        needs_attention: true,
        deep_link: "pi-workbench://inbound-failures",
        available_actions: ["private_workbench.open"],
      },
    ]);
    const cardText = JSON.stringify(channel.cards);
    expect(cardText).not.toContain("evt_notify_1");
    expect(cardText).not.toContain(BINDING.scope_id);
    expect(cardText).not.toContain(BODY_CANARY);
    expect(h.logLines.join("\n")).not.toContain(BODY_CANARY);
    expect(h.logLines.join("\n")).not.toContain(OTHER_BODY);
  });

  it("可重试失败达到上限才提醒；跳过死信与重启都不再重复", async () => {
    const h = harness({
      limits: { ...DEFAULT_STORE_LIMITS, maxInboxItems: 1 },
    });
    ingestService(h).ingest(
      BINDING.binding_id,
      envelope({ event_id: "evt_seed_notify", object_id: "mail_seed_notify" }),
    );
    const batch = (): ObservationPollBatch => ({
      envelopes: [
        envelope({ event_id: "evt_retry_notify", object_id: "mail_retry_notify" }),
      ],
    });
    const firstService = polling(
      h,
      new ScriptedPoller([batch(), batch(), batch(), batch()]),
    );

    const first = await firstService.pollOnce(BINDING.binding_id);
    expect(first.failure_record).toEqual({ attempts: 1, state: "retrying" });
    expect(h.store.read((tx) => tx.countDeliveries())).toBe(0);
    expect(h.store.read((tx) => tx.countOutbox())).toBe(0);

    const second = await firstService.pollOnce(BINDING.binding_id);
    expect(second.failure_record).toEqual({ attempts: 2, state: "retrying" });
    expect(h.store.read((tx) => tx.countDeliveries())).toBe(0);

    const third = await firstService.pollOnce(BINDING.binding_id);
    expect(third.failure_record).toEqual({ attempts: 3, state: "dead_letter" });
    expect(h.store.read((tx) => tx.countDeliveries())).toBe(1);
    expect(
      h.store.read((tx) => tx.listDeliveries(10))[0]?.safe_args,
    ).toMatchObject({ dead_letter_count: 1, failure_state: "dead_letter" });

    const skipped = await firstService.pollOnce(BINDING.binding_id);
    expect(skipped).toMatchObject({
      stop_reason: "completed",
      skipped_dead_letter: 1,
    });
    expect(h.store.read((tx) => tx.countDeliveries())).toBe(1);
    expect(queuedLogCount(h)).toBe(1);

    // 重启后死信仍被跳过，通知去重覆盖持久 Delivery，不新增提醒。
    h.reopen();
    const reopened = polling(
      h,
      new ScriptedPoller([batch()]),
    );
    const afterRestart = await reopened.pollOnce(BINDING.binding_id);
    expect(afterRestart).toMatchObject({
      stop_reason: "completed",
      skipped_dead_letter: 1,
    });
    expect(h.store.read((tx) => tx.countDeliveries())).toBe(1);
    expect(h.store.read((tx) => tx.countOutbox())).toBe(1);
    expect(queuedLogCount(h)).toBe(1);
    expect(h.logLines.join("\n")).not.toContain(BODY_CANARY);
  });

  it("提醒写入容量失败时保留死信行、原始摘要与游标行为", async () => {
    const h = harness({
      limits: { ...DEFAULT_STORE_LIMITS, maxDeliveries: 1 },
    });
    const poller = new ScriptedPoller([
      {
        envelopes: [
          envelope({ event_id: "evt_capacity_1", object_id: "mail_capacity_1" }),
          envelope({ event_id: "evt_capacity_2", object_id: "mail_capacity_2" }),
        ],
      },
      {
        envelopes: [
          envelope({
            event_id: "evt_capacity_1",
            object_id: "mail_capacity_1",
            body: OTHER_BODY,
          }),
        ],
      },
      {
        envelopes: [
          envelope({
            event_id: "evt_capacity_2",
            object_id: "mail_capacity_2",
            body: THIRD_BODY,
          }),
        ],
      },
    ]);
    const service = polling(h, poller);

    const accepted = await service.pollOnce(BINDING.binding_id);
    expect(accepted).toMatchObject({ accepted: 2, stop_reason: "completed" });

    const firstDeadLetter = await service.pollOnce(BINDING.binding_id);
    expect(firstDeadLetter.failure_record).toEqual({
      attempts: 1,
      state: "dead_letter",
    });
    expect(h.store.read((tx) => tx.countDeliveries())).toBe(1);

    const secondDeadLetter = await service.pollOnce(BINDING.binding_id);
    expect(secondDeadLetter).toMatchObject({
      stop_reason: "failed",
      failure: { event_id: "evt_capacity_2", code: "event_id_conflict" },
      failure_record: { attempts: 1, state: "dead_letter" },
    });

    // 死信台账完整，提醒写入失败只记录稳定错误码。
    expect(
      h.store.read((tx) => tx.countObservationFailures("dead_letter")),
    ).toBe(2);
    expect(h.store.read((tx) => tx.countDeliveries())).toBe(1);
    expect(h.store.read((tx) => tx.countOutbox())).toBe(1);
    expect(h.logLines.join("\n")).toContain(
      "observation.failure_notify_failed",
    );
    const failureLog = h.logLines.find((line) =>
      line.includes("observation.failure_notify_failed"),
    );
    expect(failureLog).toContain("capacity_exceeded");
    expect(h.logLines.join("\n")).not.toContain(BODY_CANARY);
    expect(h.logLines.join("\n")).not.toContain(OTHER_BODY);
    expect(h.logLines.join("\n")).not.toContain(THIRD_BODY);
  });
});
