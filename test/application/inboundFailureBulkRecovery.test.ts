/**
 * NEXT-07 切片 6 L0：按来源的有界批量死信恢复。
 *
 * 只恢复一个来源内最旧的至多 `limit` 条死信并保留证据：后续从头分页重新
 * 处理，不立即受理、不重放正文、不重发、不调用连接器。可重试记录、其它
 * 来源与页面投影不受影响；覆盖选择顺序、上限、幂等、严格输入、锁与 actor
 * 边界、未装配行为和重启持久性。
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
  ObservationFailureRecord,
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
import type { ObservationPoller } from "../../src/ports/observationPoller.js";
import type { InboundFailurePort } from "../../src/ports/inboundFailure.js";
import {
  createHarness,
  TEST_ACTOR,
  TEST_CONTROL_ACTOR,
  TEST_UNLOCK_CODE,
  type Harness,
} from "../support/harness.js";

const OBS_EMAIL_MANIFEST: ConnectorManifest = {
  connector_id: "obs-bulk-email",
  service: "email",
  display_name: "合成批量恢复邮件来源",
  auth_kind: "password",
  capabilities: ["email.read"],
  allowed_hosts: ["example.test"],
  receipt_query: true,
};

const BINDING: ObservationSourceBinding = {
  binding_id: "binding_synthetic_bulk",
  connector_id: "obs-bulk-email",
  source_kind: "email",
  scope_kind: "account",
  scope_id: "account_synthetic_bulk",
  event_types: ["mail.received"],
};

const FOREIGN_SOURCE = {
  binding_id: "binding_synthetic_bulk_other",
  connector_id: "obs-bulk-other",
  source_kind: "email",
  scope_kind: "account",
  scope_id: "account_synthetic_bulk_other",
} as const;

const SOURCE_INPUT = {
  connector_id: BINDING.connector_id,
  scope_kind: BINDING.scope_kind,
  scope_id: BINDING.scope_id,
} as const;

const BODY_CANARY = "合成批量恢复正文：请确认实验报告提交时间。";
const OTHER_BODY = "合成批量恢复正文：同键异载荷，不应落盘。";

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
  while (harnesses.length > 0) {
    harnesses.pop()?.cleanup();
  }
});

function envelope(
  eventId: string,
  objectId: string,
  overrides: Partial<ObservationEnvelope> = {},
): ObservationEnvelope {
  return {
    event_id: eventId,
    event_type: "mail.received",
    object_id: objectId,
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

/** 必须装配可重读来源，但恢复操作不得调用轮询器。 */
function bulkService(h: Harness): ObservationPollingService {
  return polling(h, { poll: () => { throw new Error("recovery must not poll"); } });
}

/** 受理一个事件后，用同键异载荷制造确定性冲突并立即转死信。 */
async function seedDeadLetter(
  h: Harness,
  eventId: string,
  objectId: string,
): Promise<void> {
  ingestService(h).ingest(BINDING.binding_id, envelope(eventId, objectId));
  h.clock.advanceMs(1_000);
  const service = polling(
    h,
    new ScriptedPoller([
      {
        envelopes: [
          envelope(eventId, objectId, { body: OTHER_BODY }),
        ],
      },
    ]),
  );
  const summary = await service.pollOnce(BINDING.binding_id);
  expect(summary.failure_record).toEqual({ attempts: 1, state: "dead_letter" });
  h.clock.advanceMs(1_000);
}

function failureRecord(
  eventId: string,
  state: ObservationFailureRecord["state"],
  now: string,
): ObservationFailureRecord {
  return {
    binding_id: BINDING.binding_id,
    connector_id: BINDING.connector_id,
    source_kind: BINDING.source_kind,
    scope_kind: BINDING.scope_kind,
    scope_id: BINDING.scope_id,
    event_id: eventId,
    event_type: "mail.received",
    object_id: `mail_${eventId}`,
    code: "event_id_conflict",
    attempts: 1,
    state,
    first_failed_at: now,
    last_failed_at: now,
    ...(state === "dead_letter" ? { dead_lettered_at: now } : {}),
  };
}

function seedForeignDeadLetter(h: Harness, eventId: string): void {
  const now = h.clock.now();
  h.store.transaction((tx) =>
    tx.insertObservationFailure({
      binding_id: FOREIGN_SOURCE.binding_id,
      connector_id: FOREIGN_SOURCE.connector_id,
      source_kind: FOREIGN_SOURCE.source_kind,
      scope_kind: FOREIGN_SOURCE.scope_kind,
      scope_id: FOREIGN_SOURCE.scope_id,
      event_id: eventId,
      event_type: "mail.received",
      object_id: `mail_${eventId}`,
      code: "event_id_conflict",
      attempts: 1,
      state: "dead_letter",
      first_failed_at: now,
      last_failed_at: now,
      dead_lettered_at: now,
    }),
  );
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

function eventIds(h: Harness): readonly string[] {
  return h.store
    .read((tx) => tx.listObservationFailures(20))
    .filter((record) => record.state === "dead_letter")
    .map((record) => record.event_id)
    .sort();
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

describe("NEXT-07 切片 6 按来源有界批量死信恢复", () => {
  it("只恢复本来源最旧的死信，外部零写且重复调用幂等", async () => {
    const h = harness();
    await seedDeadLetter(h, "evt_bulk_a", "mail_bulk_a");
    await seedDeadLetter(h, "evt_bulk_b", "mail_bulk_b");
    await seedDeadLetter(h, "evt_bulk_c", "mail_bulk_c");
    seedForeignDeadLetter(h, "evt_bulk_foreign");
    expect(h.store.read((tx) => tx.countObservationFailures())).toBe(4);
    expect(eventIds(h)).toEqual([
      "evt_bulk_a",
      "evt_bulk_b",
      "evt_bulk_c",
      "evt_bulk_foreign",
    ]);
    const before = counts(h);
    expect(before).toEqual({
      inbox: 3,
      receipts: 3,
      objects: 3,
      commitments: 0,
      approvals: 0,
      plans: 0,
      outbox: 3,
      deliveries: 3,
    });

    const services = workbenchFor(h, bulkService(h));
    expectThrowsCode(
      () =>
        services.workbench.recoverInboundFailures(TEST_ACTOR, {
          ...SOURCE_INPUT,
          limit: 2,
        }),
      "unauthenticated",
    );
    unlock(services);

    const first = services.workbench.recoverInboundFailures(TEST_ACTOR, {
      ...SOURCE_INPUT,
      limit: 2,
    });
    expect(first).toEqual({
      connector_id: BINDING.connector_id,
      scope_kind: BINDING.scope_kind,
      scope_id: BINDING.scope_id,
      recovered: 2,
      source_drained: false,
      remaining_dead_letter: 1,
      retry: "next_poll",
      connector_calls: 0,
      remote_effects: "none",
      recovered_at: h.clock.now(),
    });
    // 最旧的两条转 retrying；同来源最新的与其它来源的死信仍保留。
    expect(eventIds(h)).toEqual(["evt_bulk_c", "evt_bulk_foreign"]);

    const second = services.workbench.recoverInboundFailures(TEST_ACTOR, {
      ...SOURCE_INPUT,
      limit: 2,
    });
    expect(second).toMatchObject({
      recovered: 1,
      source_drained: true,
      remaining_dead_letter: 0,
    });
    expect(eventIds(h)).toEqual(["evt_bulk_foreign"]);
    expect(services.workbench.getInboundFailures(TEST_ACTOR)).toMatchObject({
      configured: true,
      total: 4,
      dead_letter: 1,
      retrying: 3,
    });

    const third = services.workbench.recoverInboundFailures(TEST_ACTOR, {
      ...SOURCE_INPUT,
      limit: 50,
    });
    expect(third).toMatchObject({
      recovered: 0,
      source_drained: true,
      remaining_dead_letter: 0,
    });
    expect(eventIds(h)).toEqual(["evt_bulk_foreign"]);

    // 恢复不重放、不新增通知、不产生外部写；已排队的提醒保持不变。
    expect(counts(h)).toEqual(before);
    expect(h.connector.sent).toHaveLength(0);
    expect(h.connector.queries).toHaveLength(0);
    expect(h.socialConnector.reactCount).toBe(0);
    const logs = h.logLines.join("\n");
    expect(logs).toContain("observation.failures_recovered");
    expect(logs).not.toContain(BODY_CANARY);
    expect(logs).not.toContain(OTHER_BODY);
  });

  it("可重试记录与其它来源不受影响，结果只统计本来源剩余死信", async () => {
    const h = harness();
    const now = h.clock.now();
    h.store.transaction((tx) => {
      tx.insertObservationFailure(failureRecord("evt_retry_keep", "retrying", now));
      tx.insertObservationFailure(
        failureRecord("evt_dead_old", "dead_letter", now),
      );
      h.clock.advanceMs(1_000);
      tx.insertObservationFailure(
        failureRecord("evt_dead_new", "dead_letter", h.clock.now()),
      );
    });
    seedForeignDeadLetter(h, "evt_foreign_keep");
    expect(h.store.read((tx) => tx.countObservationFailures())).toBe(4);

    const services = workbenchFor(h, bulkService(h));
    unlock(services);
    const result = services.workbench.recoverInboundFailures(TEST_ACTOR, {
      ...SOURCE_INPUT,
      limit: 50,
    });
    expect(result).toMatchObject({
      recovered: 2,
      source_drained: true,
      remaining_dead_letter: 0,
    });

    const remaining = h.store.read((tx) => tx.listObservationFailures(20));
    expect(remaining).toHaveLength(4);
    expect(remaining).toEqual(expect.arrayContaining([
      expect.objectContaining({ event_id: "evt_foreign_keep", state: "dead_letter" }),
      expect.objectContaining({ event_id: "evt_retry_keep", state: "retrying", attempts: 1 }),
      expect.objectContaining({ event_id: "evt_dead_old", state: "retrying", attempts: 1 }),
      expect.objectContaining({ event_id: "evt_dead_new", state: "retrying", attempts: 1 }),
    ]));
    expect(services.workbench.getInboundFailures(TEST_ACTOR)).toMatchObject({
      total: 4,
      dead_letter: 1,
      retrying: 3,
    });

    services.workbench.recoverInboundFailures(TEST_ACTOR, {
      ...SOURCE_INPUT,
      limit: 50,
    });
    // 空来源重复调用不新增恢复日志，也不触碰可重试行。
    expect(
      h.logLines.filter((line) => line.includes("observation.failures_recovered")),
    ).toHaveLength(1);
    expect(
      h.store
        .read((tx) => tx.listObservationFailures(20))
        .filter((record) => record.event_id === "evt_retry_keep"),
    ).toMatchObject([{ event_id: "evt_retry_keep", attempts: 1 }]);
  });

  it("来源死信只读查询按时间/event_id 排序，硬上限 50 且不修改台账", () => {
    const h = harness();
    const now = h.clock.now();
    const rows = ["evt_tie_b", "evt_tie_a"].map((id) => failureRecord(id, "dead_letter", now));
    h.clock.advanceMs(1_000);
    rows.push(failureRecord("evt_new", "dead_letter", h.clock.now()));
    h.store.transaction((tx) => {
      for (const row of rows) tx.insertObservationFailure(row);
      tx.insertObservationFailure(failureRecord("evt_retry", "retrying", now));
    });
    seedForeignDeadLetter(h, "evt_foreign");
    const before = h.store.read((tx) => tx.listObservationFailures(20));
    const query = (limit: number) => h.store.read((tx) => tx.listDeadLettersBySource(
      BINDING.connector_id, BINDING.scope_kind, BINDING.scope_id, limit,
    ));
    expect(query(2).map((row) => row.event_id)).toEqual(["evt_tie_a", "evt_tie_b"]);
    expect(query(50).map((row) => row.event_id)).toEqual(["evt_tie_a", "evt_tie_b", "evt_new"]);
    for (const limit of [0, -1, 51, 1.5, NaN, Infinity]) {
      expectThrowsCode(() => query(limit), "invalid_request");
    }
    expect(h.store.read((tx) => tx.listObservationFailures(20))).toEqual(before);
  });

  it("每批选择和 CAS 更新至多 50 行，同事务统计剩余数且保留全部证据", () => {
    const h = harness();
    const now = h.clock.now();
    const records = Array.from({ length: 53 }, (_, index) => ({
      ...failureRecord(`evt_bound_${String(index).padStart(3, "0")}`, "dead_letter", now),
      attempts: index + 1,
    }));
    h.store.transaction((tx) => { for (const record of records) tx.insertObservationFailure(record); });
    const transaction = h.store.transaction.bind(h.store);
    const operations: string[] = [];
    vi.spyOn(h.store, "transaction").mockImplementationOnce((fn) => transaction((tx) => {
      const update = tx.updateObservationFailure.bind(tx);
      vi.spyOn(tx, "updateObservationFailure").mockImplementation((record, expected) => {
        operations.push(record.event_id);
        expect(record.attempts).toBe(expected);
        update(record, expected);
      });
      const count = tx.countObservationFailuresBySource.bind(tx);
      vi.spyOn(tx, "countObservationFailuresBySource").mockImplementation((...args) => {
        operations.push("count");
        return count(...args);
      });
      return fn(tx);
    }));
    expect(bulkService(h).recoverFailuresBySource(TEST_ACTOR, { ...SOURCE_INPUT, limit: 50 }))
      .toMatchObject({ recovered: 50, remaining_dead_letter: 3, source_drained: false });
    expect(operations).toEqual([...records.slice(0, 50).map((row) => row.event_id), "count"]);
    const actual = h.store.read((tx) => tx.listObservationFailures(100));
    expect(actual).toHaveLength(53);
    for (const [index, record] of records.entries()) {
      const { dead_lettered_at: _deadAt, ...evidence } = record;
      expect(actual.find((row) => row.event_id === record.event_id)).toEqual(
        index < 50 ? { ...evidence, state: "retrying" } : record,
      );
    }
  });

  it("任一 CAS 失败回滚整批；不能部分恢复或报告已排空", () => {
    const h = harness();
    const rows = ["evt_cas_a", "evt_cas_b"].map((id) => failureRecord(id, "dead_letter", h.clock.now()));
    h.store.transaction((tx) => { for (const row of rows) tx.insertObservationFailure(row); });
    const transaction = h.store.transaction.bind(h.store);
    vi.spyOn(h.store, "transaction").mockImplementationOnce((fn) => transaction((tx) => {
      const update = tx.updateObservationFailure.bind(tx);
      let calls = 0;
      vi.spyOn(tx, "updateObservationFailure").mockImplementation((record, expected) => {
        calls += 1;
        update(record, calls === 2 ? expected + 1 : expected);
      });
      return fn(tx);
    }));
    expectThrowsCode(() => bulkService(h).recoverFailuresBySource(TEST_ACTOR, {
      ...SOURCE_INPUT, limit: 50,
    }), "revision_conflict");
    expect(h.store.read((tx) => tx.listObservationFailures(20))).toEqual(rows);
  });

  it("空 bulk 即使来源未登记/装配也幂等，无台账变化", () => {
    const h = harness();
    const service = createObservationPollingService(h.deps,
      createObservationIngestService(h.deps, h.registry, []), []);
    for (let index = 0; index < 2; index += 1) {
      expect(service.recoverFailuresBySource(TEST_ACTOR, { ...SOURCE_INPUT, limit: 50 }))
        .toMatchObject({ recovered: 0, source_drained: true, remaining_dead_letter: 0 });
    }
    expect(h.store.read((tx) => tx.countObservationFailures())).toBe(0);
  });

  it("严格拒绝非法输入、越权 actor 与非本机工作台", async () => {
    const h = harness();
    const now = h.clock.now();
    h.store.transaction((tx) =>
      tx.insertObservationFailure(failureRecord("evt_strict", "dead_letter", now)),
    );
    const service = bulkService(h);
    const services = workbenchFor(h, service);
    unlock(services);

    const invalidInputs: readonly unknown[] = [
      { ...SOURCE_INPUT, limit: 0 },
      { ...SOURCE_INPUT, limit: 51 },
      { ...SOURCE_INPUT, limit: 1.5 },
      { ...SOURCE_INPUT, limit: "2" },
      { ...SOURCE_INPUT },
      { ...SOURCE_INPUT, limit: 2, event_id: "evt_strict" },
      { ...SOURCE_INPUT, limit: 2, binding_id: BINDING.binding_id },
      { ...SOURCE_INPUT, scope_kind: "device", limit: 2 },
      { ...SOURCE_INPUT, connector_id: "", limit: 2 },
    ];
    for (const input of invalidInputs) {
      expectThrowsCode(
        () => services.workbench.recoverInboundFailures(TEST_ACTOR, input),
        "invalid_request",
      );
    }
    expect(h.store.read((tx) => tx.countObservationFailures())).toBe(1);

    expectThrowsCode(
      () => services.workbench.recoverInboundFailures(OTHER_ACTOR, {
        ...SOURCE_INPUT,
        limit: 2,
      }),
      "actor_mismatch",
    );
    expectThrowsCode(
      () => service.recoverFailuresBySource(TEST_CONTROL_ACTOR, {
        ...SOURCE_INPUT,
        limit: 2,
      }),
      "forbidden",
    );
    expect(h.store.read((tx) => tx.countObservationFailures())).toBe(1);

    expect(
      services.workbench.recoverInboundFailures(TEST_ACTOR, {
        ...SOURCE_INPUT,
        limit: 1,
      }),
    ).toMatchObject({ recovered: 1, source_drained: true });
  });

  it("未装配失败服务时拒绝批量恢复，且不影响只读投影", async () => {
    const h = harness();
    const services = workbenchFor(h);

    expectThrowsCode(
      () =>
        services.workbench.recoverInboundFailures(TEST_ACTOR, {
          ...SOURCE_INPUT,
          limit: 2,
        }),
      "unauthenticated",
    );
    unlock(services);
    expectThrowsCode(
      () =>
        services.workbench.recoverInboundFailures(TEST_ACTOR, {
          ...SOURCE_INPUT,
          limit: 2,
        }),
      "precondition_failed",
    );
    expect(services.workbench.getInboundFailures(TEST_ACTOR)).toMatchObject({
      configured: false,
      total: 0,
      dead_letter: 0,
      retrying: 0,
    });
  });

  it("恢复结果跨重启保留，retrying 证据不丢失也不重放正文", async () => {
    const h = harness();
    await seedDeadLetter(h, "evt_restart_a", "mail_restart_a");
    await seedDeadLetter(h, "evt_restart_b", "mail_restart_b");

    const firstServices = workbenchFor(h, bulkService(h));
    unlock(firstServices);
    expect(
      firstServices.workbench.recoverInboundFailures(TEST_ACTOR, {
        ...SOURCE_INPUT,
        limit: 1,
      }),
    ).toMatchObject({ recovered: 1, remaining_dead_letter: 1 });

    h.reopen();
    const secondServices = workbenchFor(h, bulkService(h));
    unlock(secondServices);
    const projection = secondServices.workbench.getInboundFailures(TEST_ACTOR);
    expect(projection).toMatchObject({
      configured: true,
      total: 2,
      dead_letter: 1,
      retrying: 1,
    });
    expect(projection.failures).toMatchObject([
      { event_id: "evt_restart_b", state: "dead_letter" },
      { event_id: "evt_restart_a", state: "retrying", attempts: 1 },
    ]);
    expect(JSON.stringify(projection)).not.toContain(BODY_CANARY);

    expect(
      secondServices.workbench.recoverInboundFailures(TEST_ACTOR, {
        ...SOURCE_INPUT,
        limit: 50,
      }),
    ).toMatchObject({ recovered: 1, source_drained: true });

    h.reopen();
    const thirdServices = workbenchFor(h, bulkService(h));
    unlock(thirdServices);
    expect(thirdServices.workbench.getInboundFailures(TEST_ACTOR)).toMatchObject({
      total: 2,
      dead_letter: 0,
      retrying: 2,
      failures: [
        { event_id: "evt_restart_b", state: "retrying", attempts: 1 },
        { event_id: "evt_restart_a", state: "retrying", attempts: 1 },
      ],
    });
    expect(counts(h)).toMatchObject({ inbox: 2, receipts: 2, objects: 2 });
    expect(h.connector.sent).toHaveLength(0);
    expect(h.connector.queries).toHaveLength(0);
    expect(h.socialConnector.reactCount).toBe(0);
    expect(JSON.stringify(thirdServices.workbench.getInboundFailures(TEST_ACTOR)))
      .not.toContain(BODY_CANARY);
  });
});
