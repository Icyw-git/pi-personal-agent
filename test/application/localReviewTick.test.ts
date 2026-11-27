/**
 * NEXT-06 切片 4 L0：宿主触发的回顾调度循环。
 *
 * 一个 tick 按 policy_id 有界处理全部 `local_review` 策略，逐个保留原有
 * 门顺序与持久周期去重；不启动 timer、不自动重试、不调用模型或连接器。
 * 全部使用合成文本与临时数据根。
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { pairedDeviceActor } from "../../src/application/support.js";
import { AppError } from "../../src/contracts/errors.js";
import { makeDeviceId } from "../../src/contracts/ids.js";
import {
  LOCAL_REVIEW_DIGEST_TEMPLATE_ID,
  LOCAL_REVIEW_MAX_POLICIES_PER_TICK,
} from "../../src/contracts/review.js";
import { LOCAL_REVIEW_TEMPLATE_ID } from "../../src/domain/review.js";
import { createHarness, TEST_UNLOCK_CODE, type Harness } from "../support/harness.js";

const INBOX_CANARY = "CANARY-NEXT06-TICK-INBOX-91ab";

const REVIEW_SELECTION = {
  period: "daily" as const,
  sources: ["inbox"] as const,
  purpose: "context_use" as const,
  limit_per_source: 10,
};

const harnesses: Harness[] = [];

function harness(start = "2026-11-14T10:00:00.000Z"): Harness {
  const created = createHarness({ start });
  harnesses.push(created);
  return created;
}

afterEach(() => {
  vi.restoreAllMocks();
  while (harnesses.length > 0) {
    harnesses.pop()?.cleanup();
  }
});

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

let requestCounter = 0;

function seedInbox(h: Harness) {
  requestCounter += 1;
  return h.services.inbox.capturePrivate(h.actor, {
    request_id: `next06-tick-${requestCounter}`,
    content: INBOX_CANARY,
  });
}

function schedule(overrides: Record<string, unknown> = {}) {
  return {
    cadence_ms: 86_400_000,
    lookahead_ms: 0,
    waiting_follow_up_ms: 0,
    misfire_grace_ms: 0,
    daily_suggestion_budget: 5,
    local_review: { ...REVIEW_SELECTION },
    ...overrides,
  };
}

function registerReview(h: Harness, overrides: Record<string, unknown> = {}) {
  h.workbench.workbench.openSession(h.actor, { code: TEST_UNLOCK_CODE });
  return h.workbench.workbench.registerAutomation(h.actor, {
    template_id: LOCAL_REVIEW_TEMPLATE_ID,
    account_ids: [],
    schedule: schedule(overrides),
  });
}

function registerReviewIds(h: Harness, count: number): string[] {
  return Array.from({ length: count }, () => registerReview(h).policy_id).sort();
}

function pause(h: Harness, policy: ReturnType<typeof registerReview>): void {
  h.store.transaction((tx) =>
    tx.updateAutomationPolicy(
      {
        ...policy,
        revision: policy.revision + 1,
        state: "paused",
        updated_at: h.clock.now(),
      },
      policy.revision,
    ),
  );
}

describe("NEXT-06 切片 4 宿主回顾调度 tick", () => {
  it("未登记回顾策略时返回空摘要且不写投递", () => {
    const h = harness();

    const tick = h.services.review.runScheduledTick(h.actor);
    expect(tick).toEqual({
      policies: 0,
      processed: 0,
      truncated: false,
      queued: 0,
      deferred: 0,
      skipped: 0,
      entries: [],
      model: "none",
      external_effects: "none",
      model_calls: 0,
      connector_calls: 0,
    });
    expect(h.store.read((tx) => tx.countDeliveries())).toBe(0);
    expect(h.store.read((tx) => tx.countOutbox())).toBe(0);
  });

  it("同一 tick 处理多个周期策略并计算下一周期起点", () => {
    const h = harness();
    seedInbox(h);
    h.clock.set("2026-11-14T11:00:00.000Z");
    const daily = registerReview(h);
    const weekly = registerReview(h, {
      cadence_ms: 604_800_000,
      local_review: { ...REVIEW_SELECTION, period: "weekly" },
    });

    const tick = h.services.review.runScheduledTick(h.actor);
    expect(tick).toMatchObject({
      policies: 2,
      processed: 2,
      truncated: false,
      queued: 2,
      deferred: 0,
      skipped: 0,
      model: "none",
      external_effects: "none",
      model_calls: 0,
      connector_calls: 0,
    });
    expect(tick.entries).toHaveLength(2);
    const dailyEntry = tick.entries.find(
      (entry) => entry.policy_id === daily.policy_id,
    );
    const weeklyEntry = tick.entries.find(
      (entry) => entry.policy_id === weekly.policy_id,
    );
    expect(dailyEntry?.result).toMatchObject({
      outcome: "queued",
      period: "daily",
      counts: { commitments: 0, inbox: 1, actions: 0, accounts: 0, facts: 0 },
    });
    expect(dailyEntry?.next_due_at).toBe("2026-11-15T00:00:00.000Z");
    expect(weeklyEntry?.result).toMatchObject({
      outcome: "queued",
      period: "weekly",
    });
    expect(weeklyEntry?.next_due_at).toBe("2026-11-16T00:00:00.000Z");

    const deliveries = h.store.read((tx) => tx.listDeliveries(10));
    expect(deliveries).toHaveLength(2);
    expect(
      deliveries.every(
        (item) => item.template_id === LOCAL_REVIEW_DIGEST_TEMPLATE_ID,
      ),
    ).toBe(true);
    expect(new Set(deliveries.map((item) => item.source_id)).size).toBe(2);
    expect(JSON.stringify(deliveries)).not.toContain(INBOX_CANARY);
    expect(h.logLines.join("\n")).not.toContain(INBOX_CANARY);
  });

  it("单次 tick 有界处理，超出上限的策略留到下一次且共享每日预算", () => {
    const h = harness();
    seedInbox(h);
    h.clock.set("2026-11-14T11:00:00.000Z");
    expect(LOCAL_REVIEW_MAX_POLICIES_PER_TICK).toBe(8);
    const policyIds = registerReviewIds(h, 10);

    const first = h.services.review.runScheduledTick(h.actor);
    expect(first.entries.map((entry) => entry.policy_id)).toEqual(
      policyIds.slice(0, 8),
    );
    expect(first.policies).toBe(LOCAL_REVIEW_MAX_POLICIES_PER_TICK + 2);
    expect(first.processed).toBe(LOCAL_REVIEW_MAX_POLICIES_PER_TICK);
    expect(first.entries).toHaveLength(LOCAL_REVIEW_MAX_POLICIES_PER_TICK);
    expect(first.truncated).toBe(true);
    // 默认每日预算 5：前 5 个排队，其余顺延到下一 UTC 日。
    expect(first.queued).toBe(5);
    expect(first.deferred).toBe(3);
    expect(first.skipped).toBe(0);
    expect(h.store.read((tx) => tx.countDeliveries())).toBe(
      LOCAL_REVIEW_MAX_POLICIES_PER_TICK,
    );

    // 下一轮先处理尾部两条，再回首；已排队条目仍占用本轮名额。
    const repeat = h.services.review.runScheduledTick(h.actor);
    expect(repeat).toMatchObject({
      policies: 10,
      processed: 8,
      truncated: true,
      queued: 0,
      deferred: 2,
      skipped: 6,
    });
    expect(repeat.entries.map((entry) => entry.policy_id)).toEqual([
      ...policyIds.slice(8),
      ...policyIds.slice(0, 6),
    ]);
    expect(new Set(repeat.entries.map((entry) => entry.policy_id)).size).toBe(8);
    for (const entry of repeat.entries.slice(0, 2)) {
      expect(entry.result).toMatchObject({
        outcome: "deferred",
        next_retry_at: "2026-11-15T00:00:00.000Z",
        counts: { inbox: 1 },
      });
    }
    expect(
      repeat.entries.slice(2).every((entry) => entry.result.reason === "already_queued"),
    ).toBe(true);
    expect(h.store.read((tx) => tx.countDeliveries())).toBe(10);
    expect(h.store.read((tx) => tx.countOutbox())).toBe(10);
    for (const day of ["2026-11-14", "2026-11-15"]) {
      expect(h.store.read((tx) => tx.countDeliveriesByTemplate(
        LOCAL_REVIEW_DIGEST_TEMPLATE_ID,
        `${day}T00:00:00.000Z`,
        `${day}T23:59:59.999Z`,
      ))).toBe(5);
    }
    expect(h.logLines.join("\n")).not.toContain(INBOX_CANARY);
  });

  it("17 条策略在三轮内全部覆盖，每轮最多 8 条且不重复", () => {
    const h = harness();
    const policyIds = registerReviewIds(h, 17);
    const expectedBatches = [
      policyIds.slice(0, 8),
      policyIds.slice(8, 16),
      [...policyIds.slice(16), ...policyIds.slice(0, 7)],
    ];
    const seen = new Set<string>();

    for (const batch of expectedBatches) {
      const tick = h.services.review.runScheduledTick(h.actor);
      const ids = tick.entries.map((entry) => entry.policy_id);
      expect(tick).toMatchObject({ policies: 17, processed: 8, truncated: true });
      expect(ids).toEqual(batch);
      expect(new Set(ids).size).toBe(8);
      ids.forEach((id) => seen.add(id));
    }
    expect([...seen].sort()).toEqual(policyIds);
    expect(h.store.read((tx) => tx.countDeliveries())).toBe(17);
    expect(h.store.read((tx) => tx.countOutbox())).toBe(17);
  });

  it.each(["paused", "notification_off", "already_queued"] as const)(
    "前 8 条均为 %s 时仍计入上限并在下一轮处理尾部",
    (reason) => {
      const h = harness();
      const leading = Array.from({ length: 8 }, () => {
        const policy = registerReview(h, reason === "notification_off"
          ? { notification: { mode: "off" } }
          : {});
        if (reason === "paused") pause(h, policy);
        return policy.policy_id;
      }).sort();
      if (reason === "already_queued") {
        h.services.review.runScheduledTick(h.actor);
        h.reopen();
      }
      const trailing = registerReviewIds(h, 2);
      const first = h.services.review.runScheduledTick(h.actor);
      expect(first).toMatchObject({ processed: 8, queued: 0, deferred: 0, skipped: 8 });
      expect(first.entries.map((entry) => entry.policy_id)).toEqual(leading);
      expect(first.entries.every((entry) => entry.result.reason === reason)).toBe(true);
      expect(h.store.read((tx) => tx.countDeliveries())).toBe(
        reason === "already_queued" ? 8 : 0,
      );

      const next = h.services.review.runScheduledTick(h.actor);
      expect(next).toMatchObject({ processed: 8, skipped: 6 });
      expect(next.entries.map((entry) => entry.policy_id)).toEqual([
        ...trailing,
        ...leading.slice(0, 6),
      ]);
      expect(next.queued + next.deferred).toBe(2);
      expect(next.entries.slice(2).every((entry) => entry.result.reason === reason)).toBe(true);
      expect(h.store.read((tx) => tx.countDeliveries())).toBe(
        reason === "already_queued" ? 10 : 2,
      );
    },
  );

  it("事务回滚后保留上一次成功游标，重试仍处理同一批", () => {
    const h = harness();
    const policyIds = registerReviewIds(h, 17);
    const first = h.services.review.runScheduledTick(h.actor);
    expect(first.entries.map((entry) => entry.policy_id)).toEqual(policyIds.slice(0, 8));

    const transaction = h.store.transaction.bind(h.store);
    let attemptedDeliveries = 0;
    let attemptedOutbox = 0;
    const failBeforeCommit = vi.spyOn(h.store, "transaction").mockImplementationOnce(
      (fn) => transaction((tx) => {
        fn(tx);
        attemptedDeliveries = tx.countDeliveries();
        attemptedOutbox = tx.countOutbox();
        // 在真实 SQLite 事务内、tick callback 完成后抛错，触发实际 ROLLBACK。
        throw new AppError("internal_error");
      }),
    );
    expectCode(() => h.services.review.runScheduledTick(h.actor), "internal_error");
    failBeforeCommit.mockRestore();
    expect(h.store.read((tx) => tx.countDeliveries())).toBe(8);
    expect(h.store.read((tx) => tx.countOutbox())).toBe(8);
    expect(attemptedDeliveries).toBe(16);
    expect(attemptedOutbox).toBe(16);

    const retry = h.services.review.runScheduledTick(h.actor);
    expect(retry.entries.map((entry) => entry.policy_id)).toEqual(policyIds.slice(8, 16));
    expect(retry.skipped).toBe(0);
    expect(h.store.read((tx) => tx.countDeliveries())).toBe(16);
    const next = h.services.review.runScheduledTick(h.actor);
    expect(next.entries.map((entry) => entry.policy_id)).toEqual([
      ...policyIds.slice(16),
      ...policyIds.slice(0, 7),
    ]);
    expect(h.store.read((tx) => tx.countDeliveries())).toBe(17);
  });

  it("重启从头轮转，但持久周期去重阻止重复投递", () => {
    const h = harness();
    const policyIds = registerReviewIds(h, 10);
    const first = h.services.review.runScheduledTick(h.actor);
    expect(first.entries.map((entry) => entry.policy_id)).toEqual(policyIds.slice(0, 8));
    h.reopen();

    const restarted = h.services.review.runScheduledTick(h.actor);
    expect(restarted.entries.map((entry) => entry.policy_id)).toEqual(policyIds.slice(0, 8));
    expect(restarted).toMatchObject({ processed: 8, queued: 0, deferred: 0, skipped: 8 });
    expect(restarted.entries.every((entry) => entry.result.reason === "already_queued")).toBe(true);
    expect(h.store.read((tx) => tx.countDeliveries())).toBe(8);

    const next = h.services.review.runScheduledTick(h.actor);
    expect(next.entries.map((entry) => entry.policy_id)).toEqual([
      ...policyIds.slice(8),
      ...policyIds.slice(0, 6),
    ]);
    expect(next).toMatchObject({ processed: 8, queued: 0, deferred: 2, skipped: 6 });
    expect(h.store.read((tx) => tx.countDeliveries())).toBe(10);
    expect(h.store.read((tx) => tx.countOutbox())).toBe(10);
  });

  it("单策略 runScheduled 不读取或改动 tick 游标", () => {
    const h = harness();
    const policyIds = registerReviewIds(h, 10);
    expect(h.services.review.runScheduled(h.actor)).toMatchObject({
      policy_id: policyIds[0],
      outcome: "queued",
    });
    const first = h.services.review.runScheduledTick(h.actor);
    expect(first.entries.map((entry) => entry.policy_id)).toEqual(policyIds.slice(0, 8));
    expect(h.services.review.runScheduled(h.actor)).toMatchObject({
      policy_id: policyIds[0],
      reason: "already_queued",
    });
    const next = h.services.review.runScheduledTick(h.actor);
    expect(next.entries.map((entry) => entry.policy_id)).toEqual([
      ...policyIds.slice(8),
      ...policyIds.slice(0, 6),
    ]);
    expect(h.store.read((tx) => tx.countDeliveries())).toBe(10);
  });

  it("暂停与关闭通知的策略只跳过，其他策略仍在同一 tick 排队", () => {
    const h = harness();
    seedInbox(h);
    h.clock.set("2026-11-14T11:00:00.000Z");
    const healthy = registerReview(h);
    const paused = registerReview(h);
    const muted = registerReview(h, { notification: { mode: "off" } });
    pause(h, paused);

    const tick = h.services.review.runScheduledTick(h.actor);
    expect(tick).toMatchObject({
      policies: 3,
      processed: 3,
      truncated: false,
      queued: 1,
      deferred: 0,
      skipped: 2,
    });
    const byId = new Map(
      tick.entries.map((entry) => [entry.policy_id, entry] as const),
    );
    expect(byId.get(healthy.policy_id)?.result.outcome).toBe("queued");
    expect(byId.get(healthy.policy_id)?.next_due_at).toBe(
      "2026-11-15T00:00:00.000Z",
    );
    expect(byId.get(paused.policy_id)?.result).toMatchObject({
      outcome: "skipped",
      reason: "paused",
    });
    expect(byId.get(paused.policy_id)?.next_due_at).toBeUndefined();
    expect(byId.get(muted.policy_id)?.result).toMatchObject({
      outcome: "skipped",
      reason: "notification_off",
      period: "daily",
    });
    expect(byId.get(muted.policy_id)?.next_due_at).toBe(
      "2026-11-15T00:00:00.000Z",
    );

    expect(h.store.read((tx) => tx.countDeliveries())).toBe(1);
    expect(h.store.read((tx) => tx.countOutbox())).toBe(1);
    expect(JSON.stringify(tick)).not.toContain(INBOX_CANARY);
    expect(h.logLines.join("\n")).not.toContain(INBOX_CANARY);
  });

  it("宿主 tick 只接受本机 actor 且不要求工作台解锁", () => {
    const h = harness();
    h.clock.set("2026-11-14T11:00:00.000Z");
    registerReview(h);
    h.workbench.workbench.lockSession(h.actor);

    expect(h.services.review.runScheduledTick(h.actor).processed).toBe(1);
    expectCode(
      () =>
        h.services.review.runScheduledTick(
          pairedDeviceActor(makeDeviceId("device_synthetic_tick")),
        ),
      "forbidden",
    );
  });
});
