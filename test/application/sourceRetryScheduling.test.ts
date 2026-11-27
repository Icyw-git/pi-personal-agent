/**
 * NEXT-07 切片 4 L0：入站来源的可重试端口错误自动重试调度。
 *
 * 只覆盖宿主显式配置 `retry_backoff_ms` 后的退避时间线：可重试端口错误
 * 按连续错误次数指数退避，封顶为轮询间隔、最多提前重试 3 次，之后回到
 * 完整间隔；成功轮询清除错误链；不可重试错误、事件级死信与未配置退避的
 * 来源保持原有频率。全部使用合成来源、合成正文与临时数据根。
 */

import { afterEach, describe, expect, it } from "vitest";
import type { ConnectorManifest } from "../../src/contracts/connector.js";
import { AppError } from "../../src/contracts/errors.js";
import type {
  ObservationEnvelope,
  ObservationPollBatch,
  ObservationSourceBinding,
} from "../../src/contracts/observation.js";
import type { SourcePollSchedule } from "../../src/contracts/sourceSchedule.js";
import { ConnectorRegistry } from "../../src/application/connectorRegistry.js";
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

const BINDING: ObservationSourceBinding = {
  binding_id: "binding_retry_email_a",
  connector_id: "obs-email",
  source_kind: "email",
  scope_kind: "account",
  scope_id: "account_synthetic_retry_a",
  event_types: ["mail.received"],
};

const BINDINGS: readonly ObservationSourceBinding[] = [BINDING];

const BODY_CANARY = "合成重试正文：周五前补交实验报告。";
const OTHER_BODY = "合成重试正文：同一事件的不同内容。";

const harnesses: Harness[] = [];

function harness(): Harness {
  const created = createHarness({
    registry: new ConnectorRegistry([
      FAKE_EMAIL_MANIFEST,
      FAKE_SOCIAL_MANIFEST,
      OBS_EMAIL_MANIFEST,
    ]),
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
  readonly object_id?: string;
  readonly body?: string;
} = {}): ObservationEnvelope {
  return {
    event_id: overrides.event_id ?? "evt_retry_0001",
    event_type: "mail.received",
    object_id: overrides.object_id ?? "mail_retry_0001",
    object_revision: 1,
    observed_at: "2026-11-15T00:00:00.000Z",
    body: overrides.body ?? BODY_CANARY,
  };
}

type ScriptedResponse =
  | ObservationPollBatch
  | (() => Promise<ObservationPollBatch>);

class ScriptedPoller implements ObservationPoller {
  readonly requests: ObservationPollRequest[] = [];
  private readonly responses: ScriptedResponse[];

  constructor(responses: readonly ScriptedResponse[]) {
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

function failing(code:
  | "deadline_exceeded"
  | "connector_unavailable"
  | "precondition_failed"): () => Promise<ObservationPollBatch> {
  return () => Promise.reject(new AppError(code));
}

function build(
  h: Harness,
  schedules: readonly SourcePollSchedule[],
  poller: ObservationPoller,
  options: Partial<Pick<ScheduledSourceRunnerOptions, "maxPollsPerRun">> = {},
): ScheduledSourceRunner {
  const ingest = createObservationIngestService(h.deps, h.registry, BINDINGS);
  const polling = createObservationPollingService(h.deps, ingest, [
    { binding_id: BINDING.binding_id, poller },
  ]);
  return createScheduledSourceRunner({
    deps: h.deps,
    scheduler: h.scheduler,
    polling,
    ingest,
    schedules,
    ...options,
  });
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

describe("NEXT-07 切片 4 可重试端口错误自动重试调度", () => {
  it("按连续错误次数指数退避，达上限回到间隔，成功后重新开始", async () => {
    const h = harness();
    const poller = new ScriptedPoller([
      failing("deadline_exceeded"),
      failing("connector_unavailable"),
      failing("deadline_exceeded"),
      failing("connector_unavailable"),
      { envelopes: [] },
      failing("deadline_exceeded"),
    ]);
    const runner = build(
      h,
      [
        {
          binding_id: BINDING.binding_id,
          poll_interval_ms: 60_000,
          retry_backoff_ms: 5_000,
        },
      ],
      poller,
    );

    const first = await runner.runOnce(h.actor);
    expect(first.polls[0]).toEqual({
      binding_id: BINDING.binding_id,
      status: "error",
      code: "deadline_exceeded",
      next_poll_at: "2026-11-14T00:00:05.000Z",
      retry: {
        attempt: 1,
        delay_ms: 5_000,
        next_retry_at: "2026-11-14T00:00:05.000Z",
      },
    });
    expect(first.failed).toBe(1);

    h.clock.advanceMs(2_000);
    const early = await runner.runOnce(h.actor);
    expect(early.polls[0]).toEqual({
      binding_id: BINDING.binding_id,
      status: "skipped",
      reason: "not_due",
    });
    expect(poller.requests).toHaveLength(1);

    h.clock.advanceMs(3_000);
    const second = await runner.runOnce(h.actor);
    expect(second.polls[0]).toMatchObject({
      status: "error",
      next_poll_at: "2026-11-14T00:00:15.000Z",
      retry: {
        attempt: 2,
        delay_ms: 10_000,
        next_retry_at: "2026-11-14T00:00:15.000Z",
      },
    });

    h.clock.advanceMs(10_000);
    const third = await runner.runOnce(h.actor);
    expect(third.polls[0]).toMatchObject({
      status: "error",
      next_poll_at: "2026-11-14T00:00:35.000Z",
      retry: {
        attempt: 3,
        delay_ms: 20_000,
        next_retry_at: "2026-11-14T00:00:35.000Z",
      },
    });

    h.clock.advanceMs(20_000);
    const fourth = await runner.runOnce(h.actor);
    expect(fourth.polls[0]).toEqual({
      binding_id: BINDING.binding_id,
      status: "error",
      code: "connector_unavailable",
      next_poll_at: "2026-11-14T00:01:35.000Z",
    });

    h.clock.advanceMs(60_000);
    const recovered = await runner.runOnce(h.actor);
    expect(recovered.polls[0]).toEqual({
      binding_id: BINDING.binding_id,
      status: "polled",
      summary: {
        binding_id: BINDING.binding_id,
        polled: 0,
        accepted: 0,
        duplicates: 0,
        stop_reason: "completed",
      },
      next_poll_at: "2026-11-14T00:02:35.000Z",
    });

    h.clock.advanceMs(60_000);
    const again = await runner.runOnce(h.actor);
    expect(again.polls[0]).toMatchObject({
      status: "error",
      next_poll_at: "2026-11-14T00:02:40.000Z",
      retry: {
        attempt: 1,
        delay_ms: 5_000,
        next_retry_at: "2026-11-14T00:02:40.000Z",
      },
    });
    expect(poller.requests).toHaveLength(6);
    expect(h.logLines.join("\n")).not.toContain(BODY_CANARY);
  });

  it("未配置退避时保持完整间隔，结果不带重试安排", async () => {
    const h = harness();
    const poller = new ScriptedPoller([failing("deadline_exceeded")]);
    const runner = build(
      h,
      [{ binding_id: BINDING.binding_id, poll_interval_ms: 60_000 }],
      poller,
    );

    const result = await runner.runOnce(h.actor);
    expect(result.polls[0]).toEqual({
      binding_id: BINDING.binding_id,
      status: "error",
      code: "deadline_exceeded",
      next_poll_at: "2026-11-14T00:01:00.000Z",
    });

    h.clock.advanceMs(5_000);
    const early = await runner.runOnce(h.actor);
    expect(early.polls[0]).toMatchObject({ status: "skipped", reason: "not_due" });
    expect(poller.requests).toHaveLength(1);
  });

  it("不可重试错误不进入提前退避", async () => {
    const h = harness();
    const poller = new ScriptedPoller([failing("precondition_failed")]);
    const runner = build(
      h,
      [
        {
          binding_id: BINDING.binding_id,
          poll_interval_ms: 60_000,
          retry_backoff_ms: 5_000,
        },
      ],
      poller,
    );

    const result = await runner.runOnce(h.actor);
    expect(result.polls[0]).toEqual({
      binding_id: BINDING.binding_id,
      status: "error",
      code: "precondition_failed",
      next_poll_at: "2026-11-14T00:01:00.000Z",
    });

    h.clock.advanceMs(5_000);
    const early = await runner.runOnce(h.actor);
    expect(early.polls[0]).toMatchObject({ status: "skipped", reason: "not_due" });
  });

  it("事件级死信不进入自动重试", async () => {
    const h = harness();
    const poller = new ScriptedPoller([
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
    const runner = build(
      h,
      [
        {
          binding_id: BINDING.binding_id,
          poll_interval_ms: 60_000,
          retry_backoff_ms: 5_000,
        },
      ],
      poller,
    );

    const result = await runner.runOnce(h.actor);
    const poll = result.polls[0];
    if (poll?.status !== "polled") {
      throw new Error("expected polled");
    }
    expect(poll.summary.failure_record).toEqual({
      attempts: 1,
      state: "dead_letter",
    });
    expect(poll.next_poll_at).toBe("2026-11-14T00:01:00.000Z");

    h.clock.advanceMs(5_000);
    const early = await runner.runOnce(h.actor);
    expect(early.polls[0]).toMatchObject({ status: "skipped", reason: "not_due" });
  });

  it("退避配置越界或非整数在构造期拒绝", () => {
    const h = harness();
    const toFactory = (retry_backoff_ms: number): (() => unknown) => () =>
      build(
        h,
        [
          {
            binding_id: BINDING.binding_id,
            poll_interval_ms: 60_000,
            retry_backoff_ms,
          },
        ],
        new ScriptedPoller([]),
      );

    expectCode(toFactory(999), "invalid_request");
    expectCode(toFactory(60_001), "invalid_request");
    expectCode(toFactory(1_500.5), "invalid_request");
  });
});
