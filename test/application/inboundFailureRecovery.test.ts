/**
 * NEXT-07 切片 2 L0：入站失败台账的工作台只读投影与单条死信恢复。
 *
 * 恢复保留本地失败证据并重置来源游标：下一次轮询从头重读，不立即受理、
 * 不重放正文、不重发、不调用连接器。覆盖投影、页面、恢复成功与拒绝、
 * actor/锁边界、未装配行为、重启持久性与零外部写。
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_STORE_LIMITS,
  type LocalWorkbenchActor,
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
import type { ObservationPollingService } from "../../src/application/observationPollingService.js";
import {
  createObservationIngestService,
  createObservationPollingService,
  createWorkbenchServices,
  type WorkbenchServices,
} from "../../src/application/services.js";
import type { ObservationPoller, ObservationPollRequest } from "../../src/ports/observationPoller.js";
import type { InboundFailurePort } from "../../src/ports/inboundFailure.js";
import {
  createHarness,
  TEST_ACTOR,
  TEST_UNLOCK_CODE,
  type Harness,
} from "../support/harness.js";

const OBS_EMAIL_MANIFEST: ConnectorManifest = {
  connector_id: "obs-recover-email",
  service: "email",
  display_name: "合成入站邮件来源",
  auth_kind: "password",
  capabilities: ["email.read"],
  allowed_hosts: ["example.test"],
  receipt_query: true,
};

const BINDING: ObservationSourceBinding = {
  binding_id: "binding_synthetic_recover",
  connector_id: "obs-recover-email",
  source_kind: "email",
  scope_kind: "account",
  scope_id: "account_synthetic_recover",
  event_types: ["mail.received"],
};

const BODY_CANARY = "合成恢复正文：请确认实验报告提交时间。";
const OTHER_BODY = "合成恢复正文：另一份不同载荷，不应落盘。";
const EVENT_ID = "evt_recover_0001";
const OBJECT_ID = "mail_recover_0001";

const FAILURE_KEY = {
  connector_id: BINDING.connector_id,
  scope_kind: BINDING.scope_kind,
  scope_id: BINDING.scope_id,
  event_id: EVENT_ID,
} as const;

const OTHER_ACTOR: LocalWorkbenchActor = {
  actor_id: "other-local-workbench",
  surface: "local_workbench",
  verified: true,
};

const harnesses: Harness[] = [];

function harness(limits = DEFAULT_STORE_LIMITS): Harness {
  const created = createHarness({
    registry: new ConnectorRegistry([OBS_EMAIL_MANIFEST]),
    limits,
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

function envelope(overrides: Partial<ObservationEnvelope> = {}): ObservationEnvelope {
  return {
    event_id: EVENT_ID,
    event_type: "mail.received",
    object_id: OBJECT_ID,
    object_revision: 1,
    observed_at: "2026-11-15T00:00:00.000Z",
    body: BODY_CANARY,
    ...overrides,
  };
}

class ScriptedPoller implements ObservationPoller {
  private readonly responses: ObservationPollBatch[];

  constructor(responses: readonly ObservationPollBatch[]) {
    this.responses = [...responses];
  }

  poll(): Promise<ObservationPollBatch> {
    const next = this.responses.shift();
    if (next === undefined) {
      return Promise.reject(
        new AppError("connector_unavailable", "没有更多合成批次"),
      );
    }
    return Promise.resolve(next);
  }
}

function ingestService(h: Harness): ObservationIngestService {
  return createObservationIngestService(h.deps, h.registry, [BINDING]);
}

function polling(
  h: Harness,
  poller: ObservationPoller,
): ObservationPollingService {
  return createObservationPollingService(h.deps, ingestService(h), [
    { binding_id: BINDING.binding_id, poller },
  ]);
}

/** 用一个同键异载荷事件制造确定性冲突并立即转死信。 */
async function seedDeadLetter(h: Harness): Promise<ObservationPollingService> {
  ingestService(h).ingest(BINDING.binding_id, envelope());
  const service = polling(
    h,
    new ScriptedPoller([
      { envelopes: [envelope({ body: OTHER_BODY })] },
      { envelopes: [envelope({ body: OTHER_BODY })] },
    ]),
  );
  const summary = await service.pollOnce(BINDING.binding_id);
  expect(summary.failure_record).toEqual({
    attempts: 1,
    state: "dead_letter",
  });
  expect(service.listFailures()).toMatchObject([
    { event_id: EVENT_ID, code: "event_id_conflict", state: "dead_letter" },
  ]);
  return service;
}

/** 真正按 cursor 选页，不能靠脚本调用顺序掩盖恢复后未回退的问题。 */
async function pagedSource(h: Harness) {
  const alias = { ...BINDING, binding_id: "binding_recover_alias" };
  const other = { ...BINDING, binding_id: "binding_recover_other", scope_id: "account_other" };
  const ingest = createObservationIngestService(h.deps, h.registry, [BINDING, alias, other]);
  const requests: ObservationPollRequest[] = [];
  const target = envelope();
  const poller: ObservationPoller = {
    poll(request) {
      requests.push(request);
      switch (request.cursor) {
        case undefined:
          return Promise.resolve({
            envelopes: [envelope({ event_id: "evt_page_one", object_id: "mail_page_one" })],
            next_cursor: "page_two",
          });
        case "page_two":
          return Promise.resolve({ envelopes: [target], next_cursor: "page_three" });
        case "page_three":
          return Promise.resolve({
            envelopes: [envelope({ event_id: "evt_page_three", object_id: "mail_page_three" })],
            next_cursor: "page_end",
          });
        default:
          return Promise.resolve({ envelopes: [], next_cursor: "page_end" });
      }
    },
  };
  const service = createObservationPollingService(h.deps, ingest, [BINDING, alias, other].map(
    (binding) => ({ binding_id: binding.binding_id, poller }),
  ), { timeoutMs: 100 });
  const original = ingest.ingest.bind(ingest);
  let failing = true;
  const ingestSpy = vi.spyOn(ingest, "ingest").mockImplementation((bindingId, input) => {
    if (failing && (input as ObservationEnvelope).event_id === EVENT_ID) {
      throw new AppError("capacity_exceeded");
    }
    return original(bindingId, input);
  });
  await service.pollOnce(BINDING.binding_id);
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    h.clock.advanceMs(1_000);
    expect((await service.pollOnce(BINDING.binding_id)).failure_record).toEqual({
      attempts: attempt, state: attempt === 3 ? "dead_letter" : "retrying",
    });
  }
  expect(await service.pollOnce(BINDING.binding_id)).toMatchObject({ skipped_dead_letter: 1 });
  await service.pollOnce(BINDING.binding_id);
  await service.pollOnce(alias.binding_id);
  await service.pollOnce(other.binding_id);
  return {
    service, ingest, ingestSpy, original, poller, requests, alias, other,
    allow: () => { failing = false; },
  };
}

function recover(service: ObservationPollingService, mode: "single" | "bulk") {
  return mode === "single"
    ? service.recoverFailure(TEST_ACTOR, FAILURE_KEY)
    : service.recoverFailuresBySource(TEST_ACTOR, {
        connector_id: BINDING.connector_id,
        scope_kind: BINDING.scope_kind,
        scope_id: BINDING.scope_id,
        limit: 50,
      });
}

function workbenchFor(
  h: Harness,
  inboundFailures?: InboundFailurePort,
): WorkbenchServices {
  return createWorkbenchServices({
    deps: h.deps,
    services: h.services,
    actionCenter: h.actionCenter,
    scheduler: h.scheduler,
    unlockCode: TEST_UNLOCK_CODE,
    passkeyAuthenticator: h.authenticator,
    ...(inboundFailures === undefined ? {} : { inboundFailures }),
  });
}

function unlock(services: WorkbenchServices): void {
  services.workbench.openSession(TEST_ACTOR, { code: TEST_UNLOCK_CODE });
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

function expectThrowsCode(action: () => unknown, code: string): void {
  try {
    action();
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).code).toBe(code);
    return;
  }
  throw new Error(`expected ${code}`);
}

describe("NEXT-07 切片 2 入站失败投影与死信恢复", () => {
  it("工作台投影死信并只清除标记，下一次轮询重新处理", async () => {
    const h = harness();
    const service = await seedDeadLetter(h);
    const services = workbenchFor(h, service);

    const locked = services.workbench.getInboundFailuresPage(TEST_ACTOR);
    expect(locked.status).toBe(401);
    expect(locked.body).not.toContain(EVENT_ID);
    expect(locked.body).not.toContain("event_id_conflict");

    unlock(services);
    const projection = services.workbench.getInboundFailures(TEST_ACTOR);
    expect(projection).toMatchObject({
      configured: true,
      total: 1,
      dead_letter: 1,
      retrying: 0,
      limit: 50,
    });
    expect(projection.failures).toMatchObject([
      {
        binding_id: BINDING.binding_id,
        connector_id: BINDING.connector_id,
        scope_kind: BINDING.scope_kind,
        scope_id: BINDING.scope_id,
        event_id: EVENT_ID,
        event_type: "mail.received",
        code: "event_id_conflict",
        attempts: 1,
        state: "dead_letter",
      },
    ]);

    const page = services.workbench.getInboundFailuresPage(TEST_ACTOR);
    expect(page.status).toBe(200);
    expect(page.body).toContain("入站失败台账");
    expect(page.body).toContain("event_id_conflict");
    expect(page.body).toContain(EVENT_ID);
    expect(page.body).toContain("下一次轮询重新处理");
    expect(page.body).not.toContain(BODY_CANARY);
    expect(page.body).not.toContain(OTHER_BODY);

    const recovered = services.workbench.recoverInboundFailure(
      TEST_ACTOR,
      FAILURE_KEY,
    );
    expect(recovered).toEqual({
      connector_id: BINDING.connector_id,
      scope_kind: BINDING.scope_kind,
      scope_id: BINDING.scope_id,
      event_id: EVENT_ID,
      previous_state: "dead_letter",
      previous_attempts: 1,
      retry: "next_poll",
      connector_calls: 0,
      remote_effects: "none",
      recovered_at: h.clock.now(),
    });
    expect(JSON.stringify(recovered)).not.toContain(BODY_CANARY);
    expect(JSON.stringify(recovered)).not.toContain(OTHER_BODY);

    expect(h.store.read((tx) => tx.countObservationFailures())).toBe(1);
    expect(services.workbench.getInboundFailures(TEST_ACTOR)).toMatchObject({
      configured: true,
      total: 1,
      dead_letter: 0,
      retrying: 1,
      failures: [{ event_id: EVENT_ID, attempts: 1, state: "retrying" }],
    });
    expect(services.workbench.getInboundFailuresPage(TEST_ACTOR).body).toContain(
      "记录 1 · 死信 0 · 重试中 1",
    );

    // 恢复不重放、不产生外部写；下一次轮询按原事件重新判定。
    // 切片 3 的死信提醒已在死信提交后排队，恢复不会新增或重发。
    expect(counts(h)).toEqual({
      inbox: 1,
      receipts: 1,
      objects: 1,
      commitments: 0,
      approvals: 0,
      plans: 0,
      outbox: 1,
      deliveries: 1,
    });
    expect(h.connector.sent).toHaveLength(0);
    expect(h.connector.queries).toHaveLength(0);
    expect(h.socialConnector.reactCount).toBe(0);
    expect(h.logLines.join("\n")).toContain("observation.failure_recovered");

    const again = await service.pollOnce(BINDING.binding_id);
    expect(again).toMatchObject({
      stop_reason: "failed",
      failure: { event_id: EVENT_ID, code: "event_id_conflict" },
      failure_record: { attempts: 2, state: "dead_letter" },
    });
    expect(h.store.read((tx) => tx.countObservationFailures())).toBe(1);
    expect(counts(h)).toMatchObject({
      inbox: 1,
      receipts: 1,
      objects: 1,
      outbox: 1,
      deliveries: 1,
    });
    expect(h.logLines.join("\n")).not.toContain(BODY_CANARY);
    expect(h.logLines.join("\n")).not.toContain(OTHER_BODY);
  });

  it.each(["single", "bulk"] as const)("%s 恢复后全来源从头分页重读，证据仅在原事件受理成功后删除", async (mode) => {
    const h = harness();
    const setup = await pagedSource(h);
    const { service, requests, alias, other, ingestSpy, original } = setup;
    const { dead_lettered_at: _deadAt, ...evidence } = service.listFailures()[0]!;
    const before = counts(h);
    const calls = requests.length;
    expect(recover(service, mode)).toMatchObject({ retry: "next_poll", connector_calls: 0 });
    expect(requests).toHaveLength(calls);
    expect(counts(h)).toEqual(before);
    expect(service.listFailures()).toEqual([{ ...evidence, state: "retrying" }]);
    setup.allow();
    expect(await service.pollOnce(BINDING.binding_id)).toMatchObject({ accepted: 0, duplicates: 1 });
    expect(requests.at(-1)?.cursor).toBeUndefined();
    expect(service.listFailures()).toEqual([{ ...evidence, state: "retrying" }]);
    expect(counts(h).inbox).toBe(before.inbox);
    expect(await service.pollOnce(alias.binding_id)).toMatchObject({ duplicates: 1 });
    expect(requests.at(-1)?.cursor).toBeUndefined();
    // 只观察原 binding 首次重读该事件的那一次受理，别把别名去重也当成同一断言。
    ingestSpy.mockImplementationOnce((bindingId, input) => {
      if ((input as ObservationEnvelope).event_id === EVENT_ID) {
        expect(service.listFailures()).toEqual([{ ...evidence, state: "retrying" }]);
      }
      return original(bindingId, input);
    });
    expect(await service.pollOnce(BINDING.binding_id)).toMatchObject({ accepted: 1, duplicates: 0 });
    expect(requests.at(-1)?.cursor).toBe("page_two");
    expect(service.listFailures()).toEqual([]);
    expect(counts(h).inbox).toBe(before.inbox + 1);
    expect(await service.pollOnce(alias.binding_id)).toMatchObject({ accepted: 0, duplicates: 1 });
    expect(counts(h).inbox).toBe(before.inbox + 1);
    await service.pollOnce(other.binding_id);
    expect(requests.at(-1)?.cursor).toBe("page_two");
    expect(h.logLines.join("\n")).not.toContain(BODY_CANARY);
    expect(h.logLines.join("\n")).not.toContain("page_two");
  });

  it.each(["single", "bulk"] as const)("%s 恢复只再给一次机会，失败继续累计而非重置尝试预算", async (mode) => {
    const h = harness();
    const { service } = await pagedSource(h);
    const previous = service.listFailures()[0]!;
    recover(service, mode);
    await service.pollOnce(BINDING.binding_id);
    expect((await service.pollOnce(BINDING.binding_id)).failure_record)
      .toEqual({ state: "dead_letter", attempts: 4 });
    expect(service.listFailures()[0]?.first_failed_at).toBe(previous.first_failed_at);
  });

  it.each(["single", "bulk"] as const)("%s 事务提交失败零台账变化且不重置任何来源游标", async (mode) => {
    const h = harness();
    const { service, requests, alias } = await pagedSource(h);
    const before = service.listFailures();
    const transaction = h.store.transaction.bind(h.store);
    vi.spyOn(h.store, "transaction").mockImplementationOnce((fn) => transaction((tx) => {
      fn(tx);
      throw new AppError("internal_error");
    }));
    expectThrowsCode(() => recover(service, mode), "internal_error");
    expect(service.listFailures()).toEqual(before);
    await service.pollOnce(BINDING.binding_id);
    expect(requests.at(-1)?.cursor).toBe("page_end");
    await service.pollOnce(alias.binding_id);
    expect(requests.at(-1)?.cursor).toBe("page_two");
  });

  it.each(["single", "bulk"] as const)("%s 拒绝同来源其它 binding 在途、超时未结算及 processing 重入", async (mode) => {
    vi.useFakeTimers();
    const h = harness();
    const { service, ingest, original, poller, alias, requests } = await pagedSource(h);
    const before = service.listFailures();
    let resolve!: (batch: ObservationPollBatch) => void;
    const pending = new Promise<ObservationPollBatch>((done) => { resolve = done; });
    vi.spyOn(poller, "poll").mockImplementationOnce(() => pending);
    const timedOut = expect(service.pollOnce(alias.binding_id)).rejects.toMatchObject({ code: "deadline_exceeded" });
    expectThrowsCode(() => recover(service, mode), "precondition_failed");
    expect(service.listFailures()).toEqual(before);
    await vi.advanceTimersByTimeAsync(100);
    await timedOut;
    expectThrowsCode(() => recover(service, mode), "precondition_failed");
    expect(service.listFailures()).toEqual(before);
    resolve({ envelopes: [envelope()], next_cursor: "late_cursor" });
    await pending;
    // 底层已释放，但本轮受理尚未完成时同样不能重置来源。
    vi.spyOn(poller, "poll").mockResolvedValueOnce({
      envelopes: [envelope({ event_id: "evt_processing", object_id: "mail_processing" })],
      next_cursor: "processing_cursor",
    });
    vi.spyOn(ingest, "ingest").mockImplementation((bindingId, input) => {
      expectThrowsCode(() => recover(service, mode), "precondition_failed");
      expect(service.listFailures()).toEqual(before);
      return original(bindingId, input);
    });
    expect(await service.pollOnce(alias.binding_id)).toMatchObject({ accepted: 1 });
    recover(service, mode);
    vi.mocked(ingest.ingest).mockImplementation(original);
    await service.pollOnce(alias.binding_id);
    expect(requests.at(-1)?.cursor).toBeUndefined();
  });

  it.each(["single", "bulk"] as const)("%s 不可重读的来源拒绝且零变更", async (mode) => {
    const h = harness();
    const seeded = await seedDeadLetter(h);
    const before = seeded.listFailures();
    for (const bindings of [
      [],
      [{ ...BINDING, scope_id: "account_changed" }],
      [{ ...BINDING, event_types: ["mail.other"] }],
    ]) {
      const ingest = createObservationIngestService(h.deps, h.registry, bindings);
      const poller = { poll: vi.fn<ObservationPoller["poll"]>() };
      const service = createObservationPollingService(h.deps, ingest, bindings.map((binding) => ({
        binding_id: binding.binding_id, poller,
      })));
      expectThrowsCode(() => recover(service, mode), "precondition_failed");
      expect(poller.poll).not.toHaveBeenCalled();
      expect(service.listFailures()).toEqual(before);
    }
    const noPoller = createObservationPollingService(h.deps, ingestService(h), []);
    expectThrowsCode(() => recover(noPoller, mode), "precondition_failed");
    expect(noPoller.listFailures()).toEqual(before);
  });

  it("仅死信可恢复；未知、可重试与非法输入零写入", async () => {
    const h = harness({ ...DEFAULT_STORE_LIMITS, maxInboxItems: 1 });
    ingestService(h).ingest(
      BINDING.binding_id,
      envelope({ event_id: "evt_seed_retry", object_id: "mail_seed_retry" }),
    );
    const service = polling(
      h,
      new ScriptedPoller([
        {
          envelopes: [
            envelope({ event_id: "evt_retry", object_id: "mail_retry" }),
          ],
        },
      ]),
    );
    const failed = await service.pollOnce(BINDING.binding_id);
    expect(failed.failure_record).toEqual({ attempts: 1, state: "retrying" });
    const retryingKey = {
      connector_id: BINDING.connector_id,
      scope_kind: BINDING.scope_kind,
      scope_id: BINDING.scope_id,
      event_id: "evt_retry",
    } as const;

    const services = workbenchFor(h, service);
    unlock(services);

    expectThrowsCode(
      () => services.workbench.recoverInboundFailure(TEST_ACTOR, retryingKey),
      "precondition_failed",
    );
    expectThrowsCode(
      () =>
        services.workbench.recoverInboundFailure(TEST_ACTOR, {
          ...FAILURE_KEY,
          event_id: "evt_missing",
        }),
      "precondition_failed",
    );
    expectThrowsCode(
      () =>
        services.workbench.recoverInboundFailure(TEST_ACTOR, {
          ...FAILURE_KEY,
          extra: "x",
        }),
      "invalid_request",
    );
    expectThrowsCode(
      () =>
        services.workbench.recoverInboundFailure(TEST_ACTOR, {
          connector_id: BINDING.connector_id,
          scope_kind: "device",
          scope_id: BINDING.scope_id,
          event_id: "evt_retry",
        }),
      "invalid_request",
    );
    expectThrowsCode(
      () => service.getFailureProjection(TEST_ACTOR, 0),
      "invalid_request",
    );
    expectThrowsCode(
      () => service.getFailureProjection(TEST_ACTOR, 201),
      "invalid_request",
    );

    // 可重试记录保留原尝试次数与状态，恢复没有清掉自动重试边界。
    expect(service.getFailureProjection(TEST_ACTOR)).toMatchObject({
      total: 1,
      dead_letter: 0,
      retrying: 1,
    });
    expect(service.listFailures()).toMatchObject([
      { event_id: "evt_retry", attempts: 1, state: "retrying" },
    ]);
    expect(counts(h)).toMatchObject({ inbox: 1, receipts: 1 });
    expect(h.connector.sent).toHaveLength(0);
  });

  it("未装配失败服务时不假装支持，锁与 actor 边界生效", async () => {
    const h = harness();
    const services = workbenchFor(h);

    expectThrowsCode(
      () => services.workbench.getInboundFailures(TEST_ACTOR),
      "unauthenticated",
    );
    expectThrowsCode(
      () => services.workbench.recoverInboundFailure(TEST_ACTOR, FAILURE_KEY),
      "unauthenticated",
    );

    unlock(services);
    expect(services.workbench.getInboundFailures(TEST_ACTOR)).toEqual({
      configured: false,
      total: 0,
      dead_letter: 0,
      retrying: 0,
      limit: 0,
      failures: [],
    });
    const page = services.workbench.getInboundFailuresPage(TEST_ACTOR);
    expect(page.status).toBe(200);
    expect(page.body).toContain("未装配");
    expectThrowsCode(
      () => services.workbench.recoverInboundFailure(TEST_ACTOR, FAILURE_KEY),
      "precondition_failed",
    );
    expectThrowsCode(
      () => services.workbench.getInboundFailures(OTHER_ACTOR),
      "actor_mismatch",
    );
  });

  it("死信及恢复后的 retrying 证据跨重启保留，不重放正文", async () => {
    const h = harness();
    await seedDeadLetter(h);

    h.reopen();
    const afterRestart = workbenchFor(
      h,
      createObservationPollingService(
        h.deps,
        createObservationIngestService(h.deps, h.registry, [BINDING]),
        [{ binding_id: BINDING.binding_id, poller: new ScriptedPoller([]) }],
      ),
    );
    unlock(afterRestart);
    const projection = afterRestart.workbench.getInboundFailures(TEST_ACTOR);
    expect(projection).toMatchObject({
      configured: true,
      total: 1,
      dead_letter: 1,
      retrying: 0,
    });
    expect(projection.failures).toMatchObject([
      { event_id: EVENT_ID, code: "event_id_conflict", state: "dead_letter" },
    ]);
    expect(JSON.stringify(projection)).not.toContain(BODY_CANARY);

    const { dead_lettered_at: _deadAt, ...evidence } = projection.failures[0]!;
    afterRestart.workbench.recoverInboundFailure(TEST_ACTOR, FAILURE_KEY);
    expect(h.store.read((tx) => tx.countObservationFailures())).toBe(1);

    h.reopen();
    const afterSecondRestart = workbenchFor(
      h,
      createObservationPollingService(
        h.deps,
        createObservationIngestService(h.deps, h.registry, [BINDING]),
        [{ binding_id: BINDING.binding_id, poller: new ScriptedPoller([]) }],
      ),
    );
    unlock(afterSecondRestart);
    expect(
      afterSecondRestart.workbench.getInboundFailures(TEST_ACTOR),
    ).toMatchObject({ total: 1, dead_letter: 0, retrying: 1 });
    expect(afterSecondRestart.workbench.getInboundFailures(TEST_ACTOR).failures)
      .toEqual([{ ...evidence, state: "retrying" }]);
    expect(counts(h)).toMatchObject({ inbox: 1, receipts: 1, objects: 1 });
    expect(h.connector.sent).toHaveLength(0);
    expect(h.connector.queries).toHaveLength(0);
    expect(h.socialConnector.reactCount).toBe(0);
  });
});
