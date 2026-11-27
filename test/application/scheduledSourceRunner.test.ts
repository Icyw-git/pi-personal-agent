/**
 * E1-g-2 L0：宿主触发的来源轮询调度。
 *
 * 覆盖首次轮询与调度 tick 联动、频率跳过、重投去重、宿主撤销、
 * 容量 backpressure（运行前/运行中）、单轮次数上限、单源失败不阻塞其他来源、
 * 构造校验与无正文/无外部动作。全部使用合成来源与临时数据根。
 */

import { afterEach, describe, expect, it } from "vitest";
import {
  DEFAULT_STORE_LIMITS,
  type StoreLimits,
} from "../../src/contracts/common.js";
import type { ConnectorManifest } from "../../src/contracts/connector.js";
import { AppError } from "../../src/contracts/errors.js";
import type {
  ObservationEnvelope,
  ObservationPollBatch,
  ObservationSourceBinding,
} from "../../src/contracts/observation.js";
import type { SourcePollSchedule } from "../../src/contracts/sourceSchedule.js";
import { AutomationService } from "../../src/application/automationService.js";
import { ConnectorRegistry } from "../../src/application/connectorRegistry.js";
import type { ObservationIngestService } from "../../src/application/observationIngestService.js";
import type { ObservationPollingService } from "../../src/application/observationPollingService.js";
import {
  ScheduledSourceRunner,
  type ScheduledSourceRunnerOptions,
} from "../../src/application/scheduledSourceRunner.js";
import {
  createObservationIngestService,
  createObservationPollingService,
  createScheduledSourceRunner,
} from "../../src/application/services.js";
import { FAKE_EMAIL_MANIFEST } from "../../src/adapters/fake/fakeEmailConnector.js";
import { FAKE_SOCIAL_MANIFEST } from "../../src/adapters/fake/fakeSocialReactConnector.js";
import type {
  ObservationPollRequest,
  ObservationPoller,
} from "../../src/ports/observationPoller.js";
import { createHarness, type Harness } from "../support/harness.js";

const OBS_EMAIL_MANIFEST: ConnectorManifest = {
  connector_id: "obs-email",
  service: "email",
  display_name: "合成入站邮件来源",
  auth_kind: "password",
  capabilities: ["email.read"],
  allowed_hosts: ["example.test"],
  receipt_query: true,
};

const BINDING_A: ObservationSourceBinding = {
  binding_id: "binding_schedule_email_a",
  connector_id: "obs-email",
  source_kind: "email",
  scope_kind: "account",
  scope_id: "account_synthetic_schedule_a",
  event_types: ["mail.received"],
};

const BINDING_B: ObservationSourceBinding = {
  binding_id: "binding_schedule_email_b",
  connector_id: "obs-email",
  source_kind: "email",
  scope_kind: "account",
  scope_id: "account_synthetic_schedule_b",
  event_types: ["mail.received"],
};

const BINDING_C: ObservationSourceBinding = {
  binding_id: "binding_schedule_email_c",
  connector_id: "obs-email",
  source_kind: "email",
  scope_kind: "account",
  scope_id: "account_synthetic_schedule_c",
  event_types: ["mail.received"],
};

const BINDINGS: readonly ObservationSourceBinding[] = [
  BINDING_A,
  BINDING_B,
  BINDING_C,
  ...["d", "e"].map((suffix) => ({
    ...BINDING_A,
    binding_id: `binding_schedule_email_${suffix}`,
    scope_id: `account_synthetic_schedule_${suffix}`,
  })),
];

const BODY_CANARY = "合成调度正文：周五前把实验报告发给助教。";
const OTHER_BODY = "合成调度正文：另一封不同主题的邮件。";
const THIRD_BODY = "合成调度正文：第三次轮询才出现的新内容。";

const harnesses: Harness[] = [];
let requestCounter = 0;

function nextRequestId(): string {
  requestCounter += 1;
  return `req-schedule-${String(requestCounter).padStart(4, "0")}`;
}

function harness(limits?: StoreLimits): Harness {
  const created = createHarness({
    registry: new ConnectorRegistry([FAKE_EMAIL_MANIFEST, FAKE_SOCIAL_MANIFEST, OBS_EMAIL_MANIFEST]),
    ...(limits === undefined ? {} : { limits }),
  });
  harnesses.push(created);
  return created;
}

afterEach(() => {
  while (harnesses.length > 0) {
    harnesses.pop()?.cleanup();
  }
});

function envelope(overrides: {
  readonly event_id?: string;
  readonly event_type?: string;
  readonly object_id?: string;
  readonly body?: string;
} = {}): ObservationEnvelope {
  return {
    event_id: overrides.event_id ?? "evt_schedule_0001",
    event_type: overrides.event_type ?? "mail.received",
    object_id: overrides.object_id ?? "mail_schedule_0001",
    object_revision: 1,
    observed_at: "2026-11-15T00:00:00.000Z",
    body: overrides.body ?? BODY_CANARY,
  };
}

class ScriptedPoller implements ObservationPoller {
  readonly requests: ObservationPollRequest[] = [];
  private readonly responses: Array<
    ObservationPollBatch | (() => Promise<ObservationPollBatch>)
  >;

  constructor(
    responses: ReadonlyArray<
      ObservationPollBatch | (() => Promise<ObservationPollBatch>)
    >,
  ) {
    this.responses = [...responses];
  }

  poll(request: ObservationPollRequest): Promise<ObservationPollBatch> {
    this.requests.push(request);
    const next = this.responses.shift();
    if (next === undefined) {
      return Promise.reject(
        new AppError("connector_unavailable", "没有更多合成批次"),
      );
    }
    return typeof next === "function" ? next() : Promise.resolve(next);
  }
}

interface Fixture {
  readonly runner: ScheduledSourceRunner;
  readonly ingest: ObservationIngestService;
  readonly polling: ObservationPollingService;
}

function build(
  h: Harness,
  schedules: readonly SourcePollSchedule[],
  pollers: ReadonlyArray<{ readonly binding_id: string; readonly poller: ObservationPoller }>,
  options: Partial<Pick<ScheduledSourceRunnerOptions, "maxPollsPerRun">> = {},
): Fixture {
  const ingest = createObservationIngestService(h.deps, h.registry, BINDINGS);
  const polling = createObservationPollingService(
    h.deps,
    ingest,
    pollers.map((entry) => ({ binding_id: entry.binding_id, poller: entry.poller })),
  );
  const runner = createScheduledSourceRunner({
    deps: h.deps,
    scheduler: h.scheduler,
    polling,
    ingest,
    schedules,
    ...options,
  });
  return { runner, ingest, polling };
}

function registerPolicy(h: Harness): void {
  new AutomationService(h.deps).register(h.actor, {
    template_id: "synthetic_watch",
    account_ids: [],
  });
}

function counts(h: Harness): {
  readonly inbox: number;
  readonly receipts: number;
  readonly suggestions: number;
  readonly outbox: number;
  readonly deliveries: number;
} {
  return h.store.read((tx) => ({
    inbox: tx.countInboxItems(),
    receipts: tx.countObservationReceipts(),
    suggestions: tx.countSuggestions(),
    outbox: tx.countOutbox(),
    deliveries: tx.countDeliveries(),
  }));
}

function expectCode(action: () => unknown, code: string): void {
  try {
    action();
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).code).toBe(code);
    return;
  }
  throw new Error(`expected ${code}`);
}

describe("E1-g-2 来源轮询调度", () => {
  it("按频率轮询、重投去重，并在同一轮让调度 tick 看到新收集项", async () => {
    const h = harness();
    registerPolicy(h);
    h.clock.advanceMs(60 * 60 * 1000);
    const poller = new ScriptedPoller([
      {
        envelopes: [
          envelope({ event_id: "evt_a_1", object_id: "mail_a_1" }),
          envelope({ event_id: "evt_a_2", object_id: "mail_a_2", body: OTHER_BODY }),
        ],
      },
      {
        envelopes: [
          envelope({ event_id: "evt_a_1", object_id: "mail_a_1" }),
          envelope({ event_id: "evt_a_2", object_id: "mail_a_2", body: OTHER_BODY }),
        ],
      },
      {
        envelopes: [
          envelope({ event_id: "evt_a_3", object_id: "mail_a_3", body: THIRD_BODY }),
        ],
      },
    ]);
    const { runner } = build(
      h,
      [{ binding_id: BINDING_A.binding_id, poll_interval_ms: 60_000 }],
      [{ binding_id: BINDING_A.binding_id, poller }],
    );

    const first = await runner.runOnce(h.actor);
    expect(first.capacity_before.backpressure).toBe(false);
    expect(first.polls).toHaveLength(1);
    const firstPoll = first.polls[0];
    expect(firstPoll?.status).toBe("polled");
    if (firstPoll?.status !== "polled") {
      throw new Error("expected polled");
    }
    expect(firstPoll.summary).toEqual({
      binding_id: BINDING_A.binding_id,
      polled: 2,
      accepted: 2,
      duplicates: 0,
      stop_reason: "completed",
    });
    expect(firstPoll.next_poll_at).toBe("2026-11-14T01:01:00.000Z");
    expect(first.tick.produced).toBe(2);
    expect(first.failed).toBe(0);
    expect(first.model_calls).toBe(0);

    const second = await runner.runOnce(h.actor);
    expect(second.polls[0]).toEqual({
      binding_id: BINDING_A.binding_id,
      status: "skipped",
      reason: "not_due",
    });
    expect(second.tick.produced).toBe(0);

    h.clock.advanceMs(60_000);
    const third = await runner.runOnce(h.actor);
    const thirdPoll = third.polls[0];
    if (thirdPoll?.status !== "polled") {
      throw new Error("expected polled");
    }
    expect(thirdPoll.summary).toEqual({
      binding_id: BINDING_A.binding_id,
      polled: 2,
      accepted: 0,
      duplicates: 2,
      stop_reason: "completed",
    });

    h.clock.advanceMs(59 * 60 * 1000);
    const fourth = await runner.runOnce(h.actor);
    const fourthPoll = fourth.polls[0];
    if (fourthPoll?.status !== "polled") {
      throw new Error("expected polled");
    }
    expect(fourthPoll.summary).toEqual({
      binding_id: BINDING_A.binding_id,
      polled: 1,
      accepted: 1,
      duplicates: 0,
      stop_reason: "completed",
    });
    expect(fourth.tick.produced).toBe(1);

    expect(poller.requests).toEqual([
      { binding_id: BINDING_A.binding_id, max_items: 20 },
      { binding_id: BINDING_A.binding_id, max_items: 20 },
      { binding_id: BINDING_A.binding_id, max_items: 20 },
    ]);
    expect(counts(h)).toEqual({
      inbox: 3,
      receipts: 3,
      suggestions: 3,
      outbox: 3,
      deliveries: 3,
    });
    expect(
      h.store
        .read((tx) => tx.listDeliveries(10))
        .every((delivery) => delivery.state === "pending" && delivery.attempts === 0),
    ).toBe(true);
    expect(h.channel.delivered).toHaveLength(0);
    expect(h.connector.sent).toHaveLength(0);
    expect(h.connector.queries).toHaveLength(0);
    expect(h.socialConnector.reactCount).toBe(0);
    expect(JSON.stringify([first, second, third, fourth])).not.toContain(BODY_CANARY);
    expect(JSON.stringify([first, second, third, fourth])).not.toContain(OTHER_BODY);
    expect(h.logLines.join("\n")).not.toContain(BODY_CANARY);
    expect(h.logLines.join("\n")).not.toContain(OTHER_BODY);
  });

  it("宿主排除的来源记为撤销且不调用轮询器，恢复后可再次轮询", async () => {
    const h = harness();
    const pollerA = new ScriptedPoller([{ envelopes: [] }, { envelopes: [] }]);
    const pollerB = new ScriptedPoller([{ envelopes: [] }]);
    const { runner } = build(
      h,
      [
        { binding_id: BINDING_A.binding_id, poll_interval_ms: 60_000 },
        { binding_id: BINDING_B.binding_id, poll_interval_ms: 60_000 },
      ],
      [
        { binding_id: BINDING_A.binding_id, poller: pollerA },
        { binding_id: BINDING_B.binding_id, poller: pollerB },
      ],
    );

    const first = await runner.runOnce(h.actor, {
      enabled_binding_ids: [BINDING_A.binding_id],
    });
    expect(first.polls.map((entry) => entry.status)).toEqual(["polled", "skipped"]);
    expect(first.polls[1]).toEqual({
      binding_id: BINDING_B.binding_id,
      status: "skipped",
      reason: "revoked",
    });
    expect(pollerB.requests).toHaveLength(0);

    const second = await runner.runOnce(h.actor);
    expect(second.polls[0]).toEqual({
      binding_id: BINDING_A.binding_id,
      status: "skipped",
      reason: "not_due",
    });
    expect(second.polls[1]?.status).toBe("polled");
    expect(pollerB.requests).toHaveLength(1);
  });

  it("容量达到上限时运行前即跳过轮询，tick 仍执行", async () => {
    const h = harness({ ...DEFAULT_STORE_LIMITS, maxInboxItems: 1 });
    h.services.inbox.capturePrivate(h.actor, {
      request_id: nextRequestId(),
      content: "合成容量占位内容",
    });
    const poller = new ScriptedPoller([{ envelopes: [] }]);
    const { runner } = build(
      h,
      [{ binding_id: BINDING_A.binding_id, poll_interval_ms: 60_000 }],
      [{ binding_id: BINDING_A.binding_id, poller }],
    );

    const summary = await runner.runOnce(h.actor);
    expect(summary.capacity_before).toEqual({
      inbox_items: 1,
      inbox_limit: 1,
      observation_receipts: 0,
      receipt_limit: DEFAULT_STORE_LIMITS.maxObservationReceipts,
      backpressure: true,
    });
    expect(summary.capacity_after.backpressure).toBe(true);
    expect(summary.polls[0]).toEqual({
      binding_id: BINDING_A.binding_id,
      status: "skipped",
      reason: "backpressure",
    });
    expect(poller.requests).toHaveLength(0);
    expect(summary.tick.policies).toBe(0);
    expect(summary.failed).toBe(0);
  });

  it("单批写入触发容量后，本轮剩余来源跳过且不调用轮询器", async () => {
    const h = harness({ ...DEFAULT_STORE_LIMITS, maxInboxItems: 2 });
    const pollerA = new ScriptedPoller([
      {
        envelopes: [
          envelope({ event_id: "evt_bp_1", object_id: "mail_bp_1" }),
          envelope({ event_id: "evt_bp_2", object_id: "mail_bp_2", body: OTHER_BODY }),
        ],
      },
    ]);
    const pollerB = new ScriptedPoller([{ envelopes: [] }]);
    const { runner } = build(
      h,
      [
        { binding_id: BINDING_A.binding_id, poll_interval_ms: 60_000 },
        { binding_id: BINDING_B.binding_id, poll_interval_ms: 60_000 },
      ],
      [
        { binding_id: BINDING_A.binding_id, poller: pollerA },
        { binding_id: BINDING_B.binding_id, poller: pollerB },
      ],
    );

    const summary = await runner.runOnce(h.actor);
    expect(summary.polls[0]?.status).toBe("polled");
    expect(summary.polls[1]).toEqual({
      binding_id: BINDING_B.binding_id,
      status: "skipped",
      reason: "backpressure",
    });
    expect(pollerB.requests).toHaveLength(0);
    expect(summary.capacity_after).toEqual({
      inbox_items: 2,
      inbox_limit: 2,
      observation_receipts: 2,
      receipt_limit: DEFAULT_STORE_LIMITS.maxObservationReceipts,
      backpressure: true,
    });
  });

  it("单轮轮询来源数有上限，其余标记 poll_limit", async () => {
    const h = harness();
    const pollers = [BINDING_A, BINDING_B, BINDING_C].map((binding) => ({
      binding_id: binding.binding_id,
      poller: new ScriptedPoller([{ envelopes: [] }]),
    }));
    const { runner } = build(
      h,
      [BINDING_A, BINDING_B, BINDING_C].map((binding) => ({
        binding_id: binding.binding_id,
        poll_interval_ms: 60_000,
      })),
      pollers,
      { maxPollsPerRun: 2 },
    );

    const summary = await runner.runOnce(h.actor);
    expect(summary.polls.map((entry) => entry.status)).toEqual([
      "polled",
      "polled",
      "skipped",
    ]);
    expect(summary.polls[2]).toEqual({
      binding_id: BINDING_C.binding_id,
      status: "skipped",
      reason: "poll_limit",
    });
    expect(summary.failed).toBe(0);
    expect((pollers[2]?.poller as ScriptedPoller).requests).toHaveLength(0);
  });

  it("rotates actual polls across five equally due sources under the default limit", async () => {
    const h = harness();
    const intervalMs = 60_000;
    const bindingIds = BINDINGS.map((binding) => binding.binding_id);
    const poller = new ScriptedPoller(Array.from({ length: 20 }, () => ({ envelopes: [] })));
    const { runner } = build(
      h,
      bindingIds.map((binding_id) => ({ binding_id, poll_interval_ms: intervalMs })),
      bindingIds.map((binding_id) => ({ binding_id, poller })),
    );

    for (let round = 0; round < bindingIds.length; round += 1) {
      const start = poller.requests.length;
      const summary = await runner.runOnce(h.actor);
      const actual = poller.requests.slice(start).map((request) => request.binding_id);
      const expected = Array.from({ length: 4 }, (_, index) =>
        bindingIds[(round * 4 + index) % bindingIds.length],
      );
      expect(actual).toEqual(expected);
      expect(summary.failed).toBe(0);
      expect(summary.polls.map((entry) => entry.binding_id)).toEqual(bindingIds);
      expect(summary.polls.filter((entry) => entry.status === "polled")).toHaveLength(4);
      h.clock.advanceMs(intervalMs);
    }
    for (const bindingId of bindingIds) {
      expect(poller.requests.filter((request) => request.binding_id === bindingId)).toHaveLength(4);
    }
  });

  it("单源端口失败不阻塞其他来源，且要等一个间隔才重试", async () => {
    const h = harness();
    const pollerA = new ScriptedPoller([
      () => Promise.reject(new AppError("deadline_exceeded")),
      { envelopes: [] },
    ]);
    const pollerB = new ScriptedPoller([
      { envelopes: [envelope({ event_id: "evt_b_1", object_id: "mail_b_1" })] },
      { envelopes: [] },
    ]);
    const { runner } = build(
      h,
      [
        { binding_id: BINDING_A.binding_id, poll_interval_ms: 60_000 },
        { binding_id: BINDING_B.binding_id, poll_interval_ms: 60_000 },
      ],
      [
        { binding_id: BINDING_A.binding_id, poller: pollerA },
        { binding_id: BINDING_B.binding_id, poller: pollerB },
      ],
    );

    const first = await runner.runOnce(h.actor);
    expect(first.polls[0]).toMatchObject({
      binding_id: BINDING_A.binding_id,
      status: "error",
      code: "deadline_exceeded",
    });
    expect(first.polls[1]?.status).toBe("polled");
    expect(first.failed).toBe(1);
    expect(pollerB.requests).toHaveLength(1);
    expect(h.logLines.join("\n")).toContain("source.poll_failed");

    h.clock.advanceMs(30_000);
    const early = await runner.runOnce(h.actor);
    expect(early.polls.map((entry) => entry.status)).toEqual(["skipped", "skipped"]);
    expect(pollerA.requests).toHaveLength(1);
    expect(pollerB.requests).toHaveLength(1);

    h.clock.advanceMs(30_000);
    const retry = await runner.runOnce(h.actor);
    expect(retry.polls[0]?.status).toBe("polled");
    expect(pollerA.requests).toHaveLength(2);
    expect(pollerB.requests).toHaveLength(2);
    expect(retry.failed).toBe(0);
  });

  it("批内第二条失败时停止该批、保留已写入条目，其他来源继续", async () => {
    const h = harness();
    const pollerA = new ScriptedPoller([
      {
        envelopes: [
          envelope({ event_id: "evt_conflict", object_id: "mail_conflict" }),
          envelope({
            event_id: "evt_conflict",
            object_id: "mail_conflict",
            body: OTHER_BODY,
          }),
        ],
      },
    ]);
    const pollerB = new ScriptedPoller([
      { envelopes: [envelope({ event_id: "evt_b_ok", object_id: "mail_b_ok" })] },
    ]);
    const { runner } = build(
      h,
      [
        { binding_id: BINDING_A.binding_id, poll_interval_ms: 60_000 },
        { binding_id: BINDING_B.binding_id, poll_interval_ms: 60_000 },
      ],
      [
        { binding_id: BINDING_A.binding_id, poller: pollerA },
        { binding_id: BINDING_B.binding_id, poller: pollerB },
      ],
    );

    const summary = await runner.runOnce(h.actor);
    const first = summary.polls[0];
    if (first?.status !== "polled") {
      throw new Error("expected polled");
    }
    expect(first.summary).toEqual({
      binding_id: BINDING_A.binding_id,
      polled: 2,
      accepted: 1,
      duplicates: 0,
      stop_reason: "failed",
      failure: { index: 1, event_id: "evt_conflict", code: "event_id_conflict" },
      // NEXT-07：确定性冲突立即转死信，下一批会跳过该事件。
      failure_record: { attempts: 1, state: "dead_letter" },
    });
    expect(summary.polls[1]?.status).toBe("polled");
    expect(summary.failed).toBe(1);
    expect(counts(h).inbox).toBe(2);
    expect(counts(h).receipts).toBe(2);
  });

  it("构造期拒绝未登记、重复或非法计划；runOnce 要求本机已解锁 actor", async () => {
    const h = harness();
    const ingest = createObservationIngestService(h.deps, h.registry, BINDINGS);
    const polling = createObservationPollingService(h.deps, ingest, [
      { binding_id: BINDING_A.binding_id, poller: new ScriptedPoller([{ envelopes: [] }]) },
    ]);
    const base = {
      deps: h.deps,
      scheduler: h.scheduler,
      polling,
      ingest,
    };

    expectCode(
      () =>
        createScheduledSourceRunner({
          ...base,
          schedules: [{ binding_id: "binding_unknown", poll_interval_ms: 60_000 }],
        }),
      "precondition_failed",
    );
    expectCode(
      () =>
        createScheduledSourceRunner({
          ...base,
          schedules: [
            { binding_id: BINDING_A.binding_id, poll_interval_ms: 60_000 },
            { binding_id: BINDING_A.binding_id, poll_interval_ms: 60_000 },
          ],
        }),
      "invalid_request",
    );
    expectCode(
      () =>
        createScheduledSourceRunner({
          ...base,
          schedules: [{ binding_id: BINDING_A.binding_id, poll_interval_ms: 999 }],
        }),
      "invalid_request",
    );
    expectCode(
      () =>
        createScheduledSourceRunner({
          ...base,
          schedules: [{ binding_id: BINDING_A.binding_id, poll_interval_ms: 60_000 }],
          maxPollsPerRun: 17,
        }),
      "invalid_request",
    );

    const runner = createScheduledSourceRunner({
      ...base,
      schedules: [{ binding_id: BINDING_A.binding_id, poll_interval_ms: 60_000 }],
    });
    await expect(
      runner.runOnce({ actor_id: "x", surface: "local_workbench", verified: false }),
    ).rejects.toMatchObject({ code: "forbidden" });
  });
});
