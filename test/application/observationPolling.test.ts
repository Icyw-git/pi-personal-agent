/**
 * E1-e-2 L0：有界轮询受理。
 *
 * 轮询器由宿主显式注入，一次调用只轮询一个来源一次；整批先校验后受理，
 * 失败处停止且不推进游标。覆盖翻页、重投、混合批次、非法批次零写入、
 * 白名单、冲突停止、容量、超时与装配错误。全部使用合成来源与临时数据根。
 */

import { afterEach, describe, expect, it, vi } from "vitest";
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
import { ConnectorRegistry } from "../../src/application/connectorRegistry.js";
import type { ObservationIngestService } from "../../src/application/observationIngestService.js";
import { ObservationPollingService } from "../../src/application/observationPollingService.js";
import {
  createObservationIngestService,
  createObservationPollingService,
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

const OBS_COURSE_MANIFEST: ConnectorManifest = {
  connector_id: "obs-course",
  service: "course",
  display_name: "合成入站课程来源",
  auth_kind: "password",
  capabilities: ["course.read"],
  allowed_hosts: ["example.test"],
  receipt_query: true,
};

const BINDING_EMAIL_A: ObservationSourceBinding = {
  binding_id: "binding_synthetic_email_a",
  connector_id: "obs-email",
  source_kind: "email",
  scope_kind: "account",
  scope_id: "account_synthetic_a",
  event_types: ["mail.received"],
};

const BINDING_EMAIL_B: ObservationSourceBinding = {
  binding_id: "binding_synthetic_email_b",
  connector_id: "obs-email",
  source_kind: "email",
  scope_kind: "account",
  scope_id: "account_synthetic_b",
  event_types: ["mail.received"],
};

const BINDING_COURSE_A: ObservationSourceBinding = {
  binding_id: "binding_synthetic_course_a",
  connector_id: "obs-course",
  source_kind: "course",
  scope_kind: "tenant",
  scope_id: "tenant_synthetic_a",
  event_types: ["assignment.updated"],
};

const BINDINGS: readonly ObservationSourceBinding[] = [
  BINDING_EMAIL_A,
  BINDING_EMAIL_B,
  BINDING_COURSE_A,
];

const BODY_CANARY = "合成轮询正文：下周一向老师确认实验报告。";
const OTHER_BODY = "合成轮询正文：另一封不同内容的邮件。";

const harnesses: Harness[] = [];

function registry(): ConnectorRegistry {
  return new ConnectorRegistry([
    FAKE_EMAIL_MANIFEST,
    FAKE_SOCIAL_MANIFEST,
    OBS_EMAIL_MANIFEST,
    OBS_COURSE_MANIFEST,
  ]);
}

function harness(limits?: StoreLimits): Harness {
  const created = createHarness({
    registry: registry(),
    ...(limits === undefined ? {} : { limits }),
  });
  harnesses.push(created);
  return created;
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  while (harnesses.length > 0) {
    harnesses.pop()?.cleanup();
  }
});

function ingestService(h: Harness): ObservationIngestService {
  return createObservationIngestService(h.deps, h.registry, BINDINGS);
}

function envelope(overrides: {
  readonly event_id?: string;
  readonly event_type?: string;
  readonly object_id?: string;
  readonly object_revision?: number;
  readonly observed_at?: string;
  readonly body?: string;
} = {}): ObservationEnvelope {
  return {
    event_id: overrides.event_id ?? "evt_poll_0001",
    event_type: overrides.event_type ?? "mail.received",
    object_id: overrides.object_id ?? "mail_poll_0001",
    object_revision: overrides.object_revision ?? 1,
    observed_at: overrides.observed_at ?? "2026-11-15T00:00:00.000Z",
    body: overrides.body ?? BODY_CANARY,
  };
}

/** 按调用顺序返回预设批次，并记录每次请求参数。 */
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

function polling(
  h: Harness,
  poller: ObservationPoller,
  options: {
    readonly bindingId?: string;
    readonly maxItemsPerPoll?: number;
    readonly timeoutMs?: number;
    readonly deadLetterAfterAttempts?: number;
  } = {},
): { readonly service: ObservationPollingService; readonly ingest: ObservationIngestService } {
  const ingest = ingestService(h);
  const service = createObservationPollingService(
    h.deps,
    ingest,
    [{ binding_id: options.bindingId ?? BINDING_EMAIL_A.binding_id, poller }],
    {
      ...(options.maxItemsPerPoll === undefined
        ? {}
        : { maxItemsPerPoll: options.maxItemsPerPoll }),
      ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
      ...(options.deadLetterAfterAttempts === undefined
        ? {}
        : { deadLetterAfterAttempts: options.deadLetterAfterAttempts }),
    },
  );
  return { service, ingest };
}

async function expectCode(
  action: () => Promise<unknown>,
  code: string,
): Promise<AppError> {
  try {
    await action();
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    const appError = error as AppError;
    expect(appError.code).toBe(code);
    return appError;
  }
  throw new Error(`expected ${code}`);
}

function counts(h: Harness): {
  readonly inbox: number;
  readonly receipts: number;
  readonly objects: number;
  readonly commitments: number;
  readonly approvals: number;
  readonly plans: number;
  readonly outbox: number;
  readonly deliveries: number;
} {
  return h.store.read((tx) => ({
    inbox: tx.countInboxItems(),
    receipts: tx.countObservationReceipts(),
    objects: tx.countObjects(),
    commitments: tx.countCommitments(),
    approvals: tx.countApprovals(),
    plans: tx.countActionPlans(),
    outbox: tx.countOutbox(),
    deliveries: tx.countDeliveries(),
  }));
}

function activityCodes(h: Harness, code: string): number {
  return h.store
    .read((tx) => tx.listActivity(200))
    .filter((record) => record.event_code === code).length;
}

describe("E1-e-2 有界轮询受理", () => {
  it("按页受理并在完整批次后推进游标，不产生业务写或外部调用", async () => {
    const h = harness();
    const poller = new ScriptedPoller([
      {
        envelopes: [
          envelope({ event_id: "evt_poll_page1_a", object_id: "mail_p1_a" }),
          envelope({ event_id: "evt_poll_page1_b", object_id: "mail_p1_b" }),
        ],
        next_cursor: "cursor_page_2",
      },
      {
        envelopes: [
          envelope({ event_id: "evt_poll_page2_a", object_id: "mail_p2_a" }),
        ],
      },
    ]);
    const { service } = polling(h, poller, { maxItemsPerPoll: 5 });

    const first = await service.pollOnce(BINDING_EMAIL_A.binding_id);
    expect(first).toEqual({
      binding_id: BINDING_EMAIL_A.binding_id,
      polled: 2,
      accepted: 2,
      duplicates: 0,
      stop_reason: "completed",
    });
    expect(JSON.stringify(first)).not.toContain(BODY_CANARY);

    const second = await service.pollOnce(BINDING_EMAIL_A.binding_id);
    expect(second).toEqual({
      binding_id: BINDING_EMAIL_A.binding_id,
      polled: 1,
      accepted: 1,
      duplicates: 0,
      stop_reason: "completed",
    });

    expect(poller.requests).toEqual([
      {
        binding_id: BINDING_EMAIL_A.binding_id,
        max_items: 5,
      },
      {
        binding_id: BINDING_EMAIL_A.binding_id,
        cursor: "cursor_page_2",
        max_items: 5,
      },
    ]);
    expect(counts(h)).toEqual({
      inbox: 3,
      receipts: 3,
      objects: 3,
      commitments: 0,
      approvals: 0,
      plans: 0,
      outbox: 0,
      deliveries: 0,
    });
    expect(activityCodes(h, "inbox.received")).toBe(3);
    expect(h.connector.sent).toHaveLength(0);
    expect(h.connector.queries).toHaveLength(0);
    expect(h.socialConnector.reactCount).toBe(0);
    expect(h.logLines.join("\n")).not.toContain(BODY_CANARY);
  });

  it("同一批重投只返回重复计数，不新增收集项、回执或活动", async () => {
    const h = harness();
    const batch = { envelopes: [envelope()] };
    const poller = new ScriptedPoller([batch, batch]);
    const { service } = polling(h, poller);

    const first = await service.pollOnce(BINDING_EMAIL_A.binding_id);
    const second = await service.pollOnce(BINDING_EMAIL_A.binding_id);
    expect(first).toMatchObject({ accepted: 1, duplicates: 0 });
    expect(second).toMatchObject({ accepted: 0, duplicates: 1 });

    expect(counts(h).inbox).toBe(1);
    expect(counts(h).receipts).toBe(1);
    expect(activityCodes(h, "inbox.received")).toBe(1);
    expect(activityCodes(h, "inbox.updated")).toBe(0);
    expect(poller.requests).toHaveLength(2);
  });

  it("混合批次区分新事件与已受理事件", async () => {
    const h = harness();
    const { service, ingest } = polling(h, new ScriptedPoller([]));
    ingest.ingest(BINDING_EMAIL_A.binding_id, envelope());

    const mixed = polling(
      h,
      new ScriptedPoller([
        {
          envelopes: [
            envelope(),
            envelope({ event_id: "evt_poll_new", object_id: "mail_poll_new" }),
          ],
        },
      ]),
    );
    const summary = await mixed.service.pollOnce(BINDING_EMAIL_A.binding_id);
    expect(summary).toMatchObject({
      polled: 2,
      accepted: 1,
      duplicates: 1,
      stop_reason: "completed",
    });
    expect(counts(h).inbox).toBe(2);
    expect(counts(h).receipts).toBe(2);
    expect(service).toBeDefined();
  });

  it("非法批次、超限批次与畸形信封整批拒绝且零写入", async () => {
    const h = harness();
    const invalidTopLevel = new ScriptedPoller([
      {
        envelopes: [envelope()],
        unexpected: "not-allowed",
      } as unknown as ObservationPollBatch,
    ]);
    await expectCode(
      () => polling(h, invalidTopLevel).service.pollOnce(BINDING_EMAIL_A.binding_id),
      "connector_response_invalid",
    );

    const tooMany = new ScriptedPoller([
      {
        envelopes: [
          envelope({ event_id: "evt_too_many_1", object_id: "mail_tm_1" }),
          envelope({ event_id: "evt_too_many_2", object_id: "mail_tm_2" }),
          envelope({ event_id: "evt_too_many_3", object_id: "mail_tm_3" }),
        ],
      },
    ]);
    await expectCode(
      () =>
        polling(h, tooMany, { maxItemsPerPoll: 2 }).service.pollOnce(
          BINDING_EMAIL_A.binding_id,
        ),
      "connector_response_invalid",
    );

    const malformed = new ScriptedPoller([
      {
        envelopes: [envelope({ body: "" })],
      },
    ]);
    await expectCode(
      () => polling(h, malformed).service.pollOnce(BINDING_EMAIL_A.binding_id),
      "connector_response_invalid",
    );

    expect(counts(h)).toMatchObject({ inbox: 0, receipts: 0, objects: 0 });
    expect(activityCodes(h, "inbox.received")).toBe(0);
  });

  it("白名单外事件使整批零写入，且游标不推进", async () => {
    const h = harness();
    const poller = new ScriptedPoller([
      {
        envelopes: [
          envelope({ event_id: "evt_whitelist_ok", object_id: "mail_wl_ok" }),
          envelope({
            event_id: "evt_whitelist_bad",
            event_type: "mail.other",
            object_id: "mail_wl_bad",
          }),
        ],
        next_cursor: "cursor_should_not_apply",
      },
      {
        envelopes: [
          envelope({ event_id: "evt_whitelist_ok", object_id: "mail_wl_ok" }),
        ],
      },
    ]);
    const { service } = polling(h, poller, { maxItemsPerPoll: 5 });

    await expectCode(
      () => service.pollOnce(BINDING_EMAIL_A.binding_id),
      "forbidden",
    );
    expect(counts(h)).toMatchObject({ inbox: 0, receipts: 0, objects: 0 });

    await service.pollOnce(BINDING_EMAIL_A.binding_id);
    expect(poller.requests[1]).toEqual({
      binding_id: BINDING_EMAIL_A.binding_id,
      max_items: 5,
    });
    expect(counts(h).inbox).toBe(1);
  });

  it("确定性冲突立即转死信，后续批次跳过并推进游标", async () => {
    const h = harness();
    const poller = new ScriptedPoller([
      {
        envelopes: [
          envelope({ event_id: "evt_conflict_1", body: BODY_CANARY }),
        ],
        next_cursor: "cursor_after_first",
      },
      {
        envelopes: [
          envelope({ event_id: "evt_conflict_2", object_id: "mail_conflict_2" }),
          envelope({ event_id: "evt_conflict_1", body: OTHER_BODY }),
        ],
        next_cursor: "cursor_should_not_apply",
      },
      {
        envelopes: [
          envelope({ event_id: "evt_conflict_2", object_id: "mail_conflict_2" }),
          envelope({ event_id: "evt_conflict_1", body: OTHER_BODY }),
        ],
        next_cursor: "cursor_after_dead_letter",
      },
      { envelopes: [] },
    ]);
    const { service } = polling(h, poller, { maxItemsPerPoll: 5 });

    await service.pollOnce(BINDING_EMAIL_A.binding_id);
    const failed = await service.pollOnce(BINDING_EMAIL_A.binding_id);
    expect(failed).toMatchObject({
      polled: 2,
      accepted: 1,
      duplicates: 0,
      stop_reason: "failed",
      failure: {
        index: 1,
        event_id: "evt_conflict_1",
        code: "event_id_conflict",
      },
      failure_record: { attempts: 1, state: "dead_letter" },
    });
    expect(counts(h)).toMatchObject({ inbox: 2, receipts: 2 });

    // 死信是终态：下一批跳过该事件，其余条目照常区分重复并推进游标。
    const skipped = await service.pollOnce(BINDING_EMAIL_A.binding_id);
    expect(skipped).toEqual({
      binding_id: BINDING_EMAIL_A.binding_id,
      polled: 2,
      accepted: 0,
      duplicates: 1,
      stop_reason: "completed",
      skipped_dead_letter: 1,
    });
    expect(poller.requests[2]).toEqual({
      binding_id: BINDING_EMAIL_A.binding_id,
      cursor: "cursor_after_first",
      max_items: 5,
    });

    await service.pollOnce(BINDING_EMAIL_A.binding_id);
    expect(poller.requests[3]).toEqual({
      binding_id: BINDING_EMAIL_A.binding_id,
      cursor: "cursor_after_dead_letter",
      max_items: 5,
    });

    const failures = service.listFailures();
    expect(failures).toHaveLength(1);
    expect(failures[0]).toMatchObject({
      binding_id: BINDING_EMAIL_A.binding_id,
      connector_id: BINDING_EMAIL_A.connector_id,
      event_id: "evt_conflict_1",
      event_type: "mail.received",
      object_id: "mail_poll_0001",
      code: "event_id_conflict",
      attempts: 1,
      state: "dead_letter",
    });
    expect(failures[0]?.dead_lettered_at).toBe(h.clock.now());
    expect(JSON.stringify(failures)).not.toContain(BODY_CANARY);
    expect(JSON.stringify(failures)).not.toContain(OTHER_BODY);
    expect(h.logLines.join("\n")).not.toContain(BODY_CANARY);
    expect(h.logLines.join("\n")).not.toContain(OTHER_BODY);
    expect(counts(h)).toMatchObject({ inbox: 2, receipts: 2 });
  });

  it("收集箱容量不足时停止且不产生孤立回执", async () => {
    const h = harness({ ...DEFAULT_STORE_LIMITS, maxInboxItems: 1 });
    const poller = new ScriptedPoller([
      {
        envelopes: [
          envelope({ event_id: "evt_cap_1", object_id: "mail_cap_1" }),
          envelope({ event_id: "evt_cap_2", object_id: "mail_cap_2" }),
        ],
        next_cursor: "cursor_should_not_apply",
      },
    ]);
    const { service } = polling(h, poller);

    const summary = await service.pollOnce(BINDING_EMAIL_A.binding_id);
    expect(summary).toMatchObject({
      polled: 2,
      accepted: 1,
      duplicates: 0,
      stop_reason: "failed",
      failure: { index: 1, event_id: "evt_cap_2", code: "capacity_exceeded" },
    });
    expect(counts(h)).toMatchObject({ inbox: 1, receipts: 1, objects: 1 });
    expect(activityCodes(h, "inbox.received")).toBe(1);
  });

  it("超时、未装配轮询器与未知绑定均零写入且不重试", async () => {
    const h = harness();
    let calls = 0;
    const hanging = new ScriptedPoller([
      () => {
        calls += 1;
        return new Promise<ObservationPollBatch>(() => {
          // 永不完成：验证超时后调用方不自动重试。
        });
      },
    ]);
    const { service } = polling(h, hanging, { timeoutMs: 100 });
    await expectCode(
      () => service.pollOnce(BINDING_EMAIL_A.binding_id),
      "deadline_exceeded",
    );
    expect(calls).toBe(1);
    expect(counts(h)).toMatchObject({ inbox: 0, receipts: 0, objects: 0 });

    const boundToA = polling(h, new ScriptedPoller([]));
    await expectCode(
      () => boundToA.service.pollOnce(BINDING_EMAIL_B.binding_id),
      "connector_unavailable",
    );
    await expectCode(
      () => boundToA.service.pollOnce("binding_unregistered"),
      "forbidden",
    );
    expect(counts(h)).toMatchObject({ inbox: 0, receipts: 0, objects: 0 });
  });

  it.each(["resolve", "reject"] as const)(
    "ignore-abort 超时后仍单在途，迟到 %s 零受理且结算后可再轮询",
    async (settlement) => {
      vi.useFakeTimers();
      const h = harness();
      let resolve!: (batch: ObservationPollBatch) => void;
      let reject!: (error: Error) => void;
      const pending = new Promise<ObservationPollBatch>((done, fail) => {
        resolve = done;
        reject = fail;
      });
      const requests: ObservationPollRequest[] = [];
      const signals: Array<AbortSignal | undefined> = [];
      const poller: ObservationPoller = {
        poll(request: ObservationPollRequest, signal?: AbortSignal) {
          requests.push(request);
          signals.push(signal);
          if (requests.length === 1) {
            return Promise.resolve({ envelopes: [], next_cursor: "cursor_kept" });
          }
          return requests.length === 2 ? pending : Promise.resolve({ envelopes: [] });
        },
      };
      const other = new ScriptedPoller([{ envelopes: [envelope()] }]);
      const ingest = ingestService(h);
      const ingestSpy = vi.spyOn(ingest, "ingest");
      const service = createObservationPollingService(h.deps, ingest, [
        { binding_id: BINDING_EMAIL_A.binding_id, poller },
        { binding_id: BINDING_EMAIL_B.binding_id, poller: other },
      ], { timeoutMs: 100 });
      await service.pollOnce(BINDING_EMAIL_A.binding_id);
      const timedOut = expectCode(
        () => service.pollOnce(BINDING_EMAIL_A.binding_id), "deadline_exceeded",
      );
      await vi.advanceTimersByTimeAsync(100);
      await timedOut;
      expect(signals[1]?.aborted).toBe(true);
      for (let index = 0; index < 5; index += 1) {
        await expectCode(
          () => service.pollOnce(BINDING_EMAIL_A.binding_id), "precondition_failed",
        );
      }
      expect(requests).toHaveLength(2);
      expect(ingestSpy).not.toHaveBeenCalled();
      expect(await service.pollOnce(BINDING_EMAIL_B.binding_id)).toMatchObject({ accepted: 1 });
      ingestSpy.mockClear();
      if (settlement === "resolve") {
        resolve({ envelopes: [envelope()], next_cursor: "cursor_late_canary" });
      } else {
        reject(new Error("synthetic late failure"));
      }
      await pending.catch(() => undefined);
      await service.pollOnce(BINDING_EMAIL_A.binding_id);
      expect(requests).toHaveLength(3);
      expect(requests[2]?.cursor).toBe("cursor_kept");
      expect(ingestSpy).not.toHaveBeenCalled();
      expect(counts(h)).toMatchObject({ inbox: 1, receipts: 1 });
      expect(service.listFailures()).toEqual([]);
      expect(h.logLines.join("\n")).not.toContain("cursor_late_canary");
    },
  );

  it("底层刚结算及受理回调重入均拒绝，游标提交后才允许下次调用", async () => {
    const h = harness();
    let resolve!: (batch: ObservationPollBatch) => void;
    const pending = new Promise<ObservationPollBatch>((done) => { resolve = done; });
    const poller = new ScriptedPoller([
      () => pending,
      { envelopes: [] },
    ]);
    const { service, ingest } = polling(h, poller);
    const original = ingest.ingest.bind(ingest);
    let duringIngest: Promise<AppError> | undefined;
    vi.spyOn(ingest, "ingest").mockImplementation((bindingId, input) => {
      duringIngest = expectCode(() => service.pollOnce(bindingId), "precondition_failed");
      return original(bindingId, input);
    });
    const first = service.pollOnce(BINDING_EMAIL_A.binding_id);
    const settledReentry = pending.then(() => expectCode(
      () => service.pollOnce(BINDING_EMAIL_A.binding_id), "precondition_failed",
    ));
    resolve({ envelopes: [envelope()], next_cursor: "cursor_committed" });
    await first;
    await settledReentry;
    await duringIngest;
    await service.pollOnce(BINDING_EMAIL_A.binding_id);
    expect(poller.requests).toHaveLength(2);
    expect(poller.requests[1]?.cursor).toBe("cursor_committed");
    expect(counts(h)).toMatchObject({ inbox: 1, receipts: 1 });
  });

  it("同步 throw 释放在途名额，下一次显式调用仍可成功", async () => {
    const h = harness();
    const poller = new ScriptedPoller([
      () => { throw new AppError("connector_unavailable"); },
      { envelopes: [envelope()] },
    ]);
    const { service } = polling(h, poller);
    await expectCode(() => service.pollOnce(BINDING_EMAIL_A.binding_id), "connector_unavailable");
    expect(await service.pollOnce(BINDING_EMAIL_A.binding_id)).toMatchObject({ accepted: 1 });
    expect(poller.requests).toHaveLength(2);
  });

  it("宿主装配时拒绝重复、未登记来源与越界配置", () => {
    const h = harness();
    const ingest = ingestService(h);
    const poller = new ScriptedPoller([]);

    expect(() =>
      createObservationPollingService(h.deps, ingest, [
        { binding_id: BINDING_EMAIL_A.binding_id, poller },
        { binding_id: BINDING_EMAIL_A.binding_id, poller },
      ]),
    ).toThrowError(/precondition_failed|轮询器/);
    expect(() =>
      createObservationPollingService(h.deps, ingest, [
        { binding_id: "binding_unregistered", poller },
      ]),
    ).toThrowError(/precondition_failed|未登记/);
    expect(() =>
      createObservationPollingService(h.deps, ingest, [], {
        maxItemsPerPoll: 0,
      }),
    ).toThrowError(/invalid_request|上限/);
    expect(() =>
      createObservationPollingService(h.deps, ingest, [], { timeoutMs: 10 }),
    ).toThrowError(/invalid_request|超时/);
  });

  it("不同来源的游标互不影响", async () => {
    const h = harness();
    const pollerA = new ScriptedPoller([
      { envelopes: [], next_cursor: "cursor_a" },
      { envelopes: [] },
    ]);
    const pollerB = new ScriptedPoller([{ envelopes: [] }]);
    const ingest = ingestService(h);
    const service = createObservationPollingService(h.deps, ingest, [
      { binding_id: BINDING_EMAIL_A.binding_id, poller: pollerA },
      { binding_id: BINDING_EMAIL_B.binding_id, poller: pollerB },
    ]);

    await service.pollOnce(BINDING_EMAIL_A.binding_id);
    await service.pollOnce(BINDING_EMAIL_B.binding_id);
    await service.pollOnce(BINDING_EMAIL_A.binding_id);

    expect(pollerB.requests[0]).toEqual({
      binding_id: BINDING_EMAIL_B.binding_id,
      max_items: 20,
    });
    expect(pollerA.requests[1]).toEqual({
      binding_id: BINDING_EMAIL_A.binding_id,
      cursor: "cursor_a",
      max_items: 20,
    });
  });

  it("可重试失败累计尝试次数，达上限转死信后跳过", async () => {
    const h = harness({ ...DEFAULT_STORE_LIMITS, maxInboxItems: 1 });
    ingestService(h).ingest(
      BINDING_EMAIL_A.binding_id,
      envelope({ event_id: "evt_seed_retry", object_id: "mail_seed_retry" }),
    );
    const batch = (): ObservationPollBatch => ({
      envelopes: [
        envelope({ event_id: "evt_retry", object_id: "mail_retry" }),
      ],
    });
    const poller = new ScriptedPoller([batch(), batch(), batch(), batch()]);
    const { service } = polling(h, poller);

    const first = await service.pollOnce(BINDING_EMAIL_A.binding_id);
    expect(first).toMatchObject({
      polled: 1,
      accepted: 0,
      duplicates: 0,
      stop_reason: "failed",
      failure: { code: "capacity_exceeded" },
      failure_record: { attempts: 1, state: "retrying" },
    });

    const second = await service.pollOnce(BINDING_EMAIL_A.binding_id);
    expect(second).toMatchObject({
      stop_reason: "failed",
      failure_record: { attempts: 2, state: "retrying" },
    });

    const third = await service.pollOnce(BINDING_EMAIL_A.binding_id);
    expect(third).toMatchObject({
      stop_reason: "failed",
      failure_record: { attempts: 3, state: "dead_letter" },
    });
    expect(service.listFailures()).toMatchObject([
      {
        event_id: "evt_retry",
        code: "capacity_exceeded",
        attempts: 3,
        state: "dead_letter",
      },
    ]);
    expect(h.store.read((tx) => tx.countObservationFailures())).toBe(1);

    const fourth = await service.pollOnce(BINDING_EMAIL_A.binding_id);
    expect(fourth).toEqual({
      binding_id: BINDING_EMAIL_A.binding_id,
      polled: 1,
      accepted: 0,
      duplicates: 0,
      stop_reason: "completed",
      skipped_dead_letter: 1,
    });
    expect(counts(h)).toMatchObject({ inbox: 1, receipts: 1, objects: 1 });
    expect(h.logLines.join("\n")).toContain("observation.dead_lettered");
  });

  it("重试成功后清除该事件的历史失败行", async () => {
    const h = harness({ ...DEFAULT_STORE_LIMITS, maxInboxItems: 1 });
    const ingest = ingestService(h);
    const seed = ingest.ingest(
      BINDING_EMAIL_A.binding_id,
      envelope({ event_id: "evt_seed_clear", object_id: "mail_seed_clear" }),
    );
    const batch = (): ObservationPollBatch => ({
      envelopes: [
        envelope({ event_id: "evt_clear", object_id: "mail_clear" }),
      ],
    });
    const { service } = polling(h, new ScriptedPoller([batch(), batch()]));

    const failed = await service.pollOnce(BINDING_EMAIL_A.binding_id);
    expect(failed.failure_record).toEqual({ attempts: 1, state: "retrying" });
    expect(service.listFailures()).toHaveLength(1);

    // 宿主释放一个收集箱位置后重试成功：失败行随受理一起清除。
    h.store.transaction((tx) => tx.deleteInboxItem(seed.inbox_item_id));
    const retried = await service.pollOnce(BINDING_EMAIL_A.binding_id);
    expect(retried).toEqual({
      binding_id: BINDING_EMAIL_A.binding_id,
      polled: 1,
      accepted: 1,
      duplicates: 0,
      stop_reason: "completed",
    });
    expect(service.listFailures()).toEqual([]);
    expect(h.store.read((tx) => tx.countObservationFailures())).toBe(0);
    // 删除的是收集项，不回收其正文对象；新事件体积正常落库。
    expect(counts(h)).toMatchObject({ inbox: 1, receipts: 1, objects: 2 });
  });

  it("失败台账与死信跨重启保留", async () => {
    const h = harness({ ...DEFAULT_STORE_LIMITS, maxInboxItems: 1 });
    ingestService(h).ingest(
      BINDING_EMAIL_A.binding_id,
      envelope({ event_id: "evt_seed_restart", object_id: "mail_seed_restart" }),
    );
    const batch = (): ObservationPollBatch => ({
      envelopes: [
        envelope({ event_id: "evt_restart", object_id: "mail_restart" }),
      ],
    });

    const firstRun = polling(h, new ScriptedPoller([batch(), batch()]));
    const failed = await firstRun.service.pollOnce(BINDING_EMAIL_A.binding_id);
    expect(failed.failure_record).toEqual({ attempts: 1, state: "retrying" });

    h.reopen();
    const secondRun = polling(h, new ScriptedPoller([batch(), batch()]));
    const resumed = await secondRun.service.pollOnce(BINDING_EMAIL_A.binding_id);
    expect(resumed.failure_record).toEqual({ attempts: 2, state: "retrying" });
    const deadLettered = await secondRun.service.pollOnce(
      BINDING_EMAIL_A.binding_id,
    );
    expect(deadLettered.failure_record).toEqual({
      attempts: 3,
      state: "dead_letter",
    });
    expect(secondRun.service.listFailures()).toMatchObject([
      { event_id: "evt_restart", attempts: 3, state: "dead_letter" },
    ]);

    h.reopen();
    const thirdRun = polling(h, new ScriptedPoller([batch()]));
    const skipped = await thirdRun.service.pollOnce(BINDING_EMAIL_A.binding_id);
    expect(skipped).toMatchObject({
      polled: 1,
      accepted: 0,
      duplicates: 0,
      stop_reason: "completed",
      skipped_dead_letter: 1,
    });
    expect(h.store.read((tx) => tx.countObservationFailures())).toBe(1);
    expect(counts(h)).toMatchObject({ inbox: 1, receipts: 1 });
  });

  it("ack 丢失后重投只返回重复，跨重启不重复写入", async () => {
    const h = harness();
    const batch = (): ObservationPollBatch => ({
      envelopes: [
        envelope({ event_id: "evt_ack_lost", object_id: "mail_ack_lost" }),
      ],
    });

    const firstRun = polling(h, new ScriptedPoller([batch()]));
    const accepted = await firstRun.service.pollOnce(
      BINDING_EMAIL_A.binding_id,
    );
    expect(accepted).toEqual({
      binding_id: BINDING_EMAIL_A.binding_id,
      polled: 1,
      accepted: 1,
      duplicates: 0,
      stop_reason: "completed",
    });

    // 模拟 ack 未到达宿主：同一事件在新进程里重投。
    h.reopen();
    const secondRun = polling(h, new ScriptedPoller([batch()]));
    const replay = await secondRun.service.pollOnce(BINDING_EMAIL_A.binding_id);
    expect(replay).toEqual({
      binding_id: BINDING_EMAIL_A.binding_id,
      polled: 1,
      accepted: 0,
      duplicates: 1,
      stop_reason: "completed",
    });
    expect(secondRun.service.listFailures()).toEqual([]);
    expect(counts(h)).toMatchObject({ inbox: 1, receipts: 1, objects: 1 });
    expect(activityCodes(h, "inbox.received")).toBe(1);
    expect(h.connector.sent).toHaveLength(0);
  });

  it("失败台账满时保留原始失败且不推进游标", async () => {
    const h = harness({
      ...DEFAULT_STORE_LIMITS,
      maxInboxItems: 1,
      maxObservationFailures: 1,
    });
    ingestService(h).ingest(
      BINDING_EMAIL_A.binding_id,
      envelope({ event_id: "evt_seed_ledger", object_id: "mail_seed_ledger" }),
    );
    const poller = new ScriptedPoller([
      {
        envelopes: [
          envelope({ event_id: "evt_ledger_1", object_id: "mail_ledger_1" }),
        ],
        next_cursor: "cursor_ledger_1",
      },
      {
        envelopes: [
          envelope({ event_id: "evt_ledger_2", object_id: "mail_ledger_2" }),
        ],
        next_cursor: "cursor_ledger_2",
      },
    ]);
    const { service } = polling(h, poller);

    const first = await service.pollOnce(BINDING_EMAIL_A.binding_id);
    expect(first).toMatchObject({
      stop_reason: "failed",
      failure: { event_id: "evt_ledger_1", code: "capacity_exceeded" },
      failure_record: { attempts: 1, state: "retrying" },
    });

    const second = await service.pollOnce(BINDING_EMAIL_A.binding_id);
    expect(second).toMatchObject({
      stop_reason: "failed",
      failure: { event_id: "evt_ledger_2", code: "capacity_exceeded" },
    });
    expect(second.failure_record).toBeUndefined();
    expect(service.listFailures()).toMatchObject([
      { event_id: "evt_ledger_1" },
    ]);
    expect(h.logLines.join("\n")).toContain("observation.failure_record_failed");
    // 两次失败都没有推进游标。
    expect(poller.requests[1]).toEqual({
      binding_id: BINDING_EMAIL_A.binding_id,
      max_items: 20,
    });
  });

  it("失败台账投影校验查询上限", () => {
    const h = harness();
    const { service } = polling(h, new ScriptedPoller([]));
    expect(() => service.listFailures(0)).toThrowError(/invalid_request|上限/);
    expect(() => service.listFailures(201)).toThrowError(/invalid_request|上限/);
    expect(service.listFailures()).toEqual([]);
    expect(service.listFailures(1)).toEqual([]);
  });
});
