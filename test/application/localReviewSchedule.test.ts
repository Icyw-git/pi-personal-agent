/**
 * NEXT-06 切片 2 L0：策略调度的确定性本机回顾与低敏摘要投递。
 *
 * 宿主显式触发一次策略回顾：尾部周期窗口、按周期键去重、静默/预算顺延，
 * 并只排队一条计数摘要 Delivery；不调用模型、连接器或网络，不产生外部
 * 效果。锁定会话不影响宿主运行，但私密条目仍只经解锁页读取。
 * 全部使用合成文本与临时数据根。
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import type { DomainTransaction } from "../../src/ports/domainStore.js";
import { queueLocalReviewNotification } from "../../src/application/notificationService.js";
import { FeishuSimulatorChannel } from "../../src/adapters/fake/feishuSimulatorChannel.js";
import { AppError } from "../../src/contracts/errors.js";
import {
  LOCAL_REVIEW_DEEP_LINK,
  LOCAL_REVIEW_DIGEST_TEMPLATE_ID,
  type LocalReviewDigestArgs,
} from "../../src/contracts/review.js";
import { LOCAL_REVIEW_TEMPLATE_ID } from "../../src/domain/review.js";
import type { AutomationSchedule } from "../../src/contracts/entities.js";
import type { SafeNotification } from "../../src/ports/notificationChannel.js";
import {
  createHarness,
  TEST_UNLOCK_CODE,
  type Harness,
} from "../support/harness.js";

const INBOX_CANARY = "CANARY-NEXT06-SCHED-INBOX-7c14";
const FACT_CANARY = "CANARY-NEXT06-SCHED-FACT-2f58";

const REVIEW_SELECTION = {
  period: "daily" as const,
  sources: ["inbox", "facts"] as const,
  purpose: "context_use" as const,
  limit_per_source: 10,
};

const harnesses: Harness[] = [];

function harness(start?: string, channel?: FeishuSimulatorChannel): Harness {
  const created = createHarness({
    ...(start === undefined ? {} : { start }),
    ...(channel === undefined ? {} : { channel }),
  });
  harnesses.push(created);
  return created;
}

afterEach(() => {
  while (harnesses.length > 0) {
    harnesses.pop()?.cleanup();
  }
});

function expectCode(action: () => unknown, code: string): AppError {
  try {
    action();
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    const appError = error as AppError;
    expect(appError.code).toBe(code);
    return appError;
  }
  throw new Error(`expected ${code}`);
}

let requestCounter = 0;

function seedInbox(h: Harness, firstLine: string) {
  requestCounter += 1;
  return h.services.inbox.capturePrivate(h.actor, {
    request_id: `next06-sched-${requestCounter}`,
    content: `${firstLine}\nnext: 合成下一动作`,
  });
}

function seedFact(h: Harness) {
  return h.services.facts.propose(h.actor, {
    kind: "preference",
    value: FACT_CANARY,
    source_trust: "inferred",
    source_revision: 1,
    generation: 1,
    source: { source_id: "synthetic-model", source_kind: "model_inferred" },
  });
}

function unlock(h: Harness): void {
  h.workbench.workbench.openSession(h.actor, { code: TEST_UNLOCK_CODE });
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
  unlock(h);
  return h.workbench.workbench.registerAutomation(h.actor, {
    template_id: LOCAL_REVIEW_TEMPLATE_ID,
    account_ids: [],
    schedule: schedule(overrides),
  });
}

function reviewInput(overrides: Record<string, unknown> = {}) {
  return {
    period: "daily",
    window: {
      start_at: "2026-11-13T12:00:00.000Z",
      end_at: "2026-11-14T12:00:00.000Z",
    },
    sources: ["inbox", "facts"],
    purpose: "context_use",
    ...overrides,
  };
}

describe("NEXT-06 切片 2 策略调度回顾", () => {
  it("本机与策略回顾均在读正文前排除停止使用项，并保留普通归档", () => {
    const h = harness();
    const stopped = seedInbox(h, INBOX_CANARY);
    const kept = seedInbox(h, "合成普通归档正文");
    const triaged = h.services.inbox.triage(h.actor, {
      inbox_item_id: kept.inbox_item_id,
      expected_revision: kept.revision,
    }).inbox_item;
    const accepted = h.services.inbox.accept(h.actor, {
      inbox_item_id: triaged.inbox_item_id,
      expected_revision: triaged.revision,
    });
    h.services.inbox.archive(h.actor, {
      inbox_item_id: accepted.inbox_item_id,
      expected_revision: accepted.revision,
    });
    h.services.forget.forget(h.actor, {
      target_kind: "inbox_item",
      target_id: stopped.inbox_item_id,
      expected_revision: stopped.revision,
      mode: "stop_use",
    });
    expect(h.store.read((tx) => tx.getObject(stopped.content_ref).content))
      .toContain(INBOX_CANARY);
    h.clock.advanceMs(60 * 60 * 1000);
    registerReview(h);

    const prototype = h.store.read((tx) => Object.getPrototypeOf(tx) as DomainTransaction);
    const getObject = vi.spyOn(prototype, "getObject");
    try {
      const view = h.workbench.workbench.getReview(h.actor, reviewInput({ sources: ["inbox"] }));
      expect(view.sources).toMatchObject([{
        total: 1,
        entries: [{ inbox_item_id: kept.inbox_item_id, state: "archived", preview: "合成普通归档正文" }],
      }]);
      expect(getObject.mock.calls).toEqual([[kept.content_ref]]);
      getObject.mockClear();

      expect(h.services.review.runScheduled(h.actor)).toMatchObject({
        outcome: "queued",
        counts: { inbox: 1 },
      });
      expect(getObject.mock.calls).toEqual([[kept.content_ref]]);
    } finally {
      getObject.mockRestore();
    }
  });

  it("未登记、暂停或缺少回顾配置时只跳过，不写投递", () => {
    const h = harness();

    const unregistered = h.services.review.runScheduled(h.actor);
    expect(unregistered).toMatchObject({
      outcome: "skipped",
      reason: "unregistered",
      counts: { commitments: 0, inbox: 0, actions: 0, accounts: 0, facts: 0 },
      model: "none",
      external_effects: "none",
      model_calls: 0,
      connector_calls: 0,
    });
    expect(h.store.read((tx) => tx.countDeliveries())).toBe(0);

    const policy = registerReview(h);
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
    const paused = h.services.review.runScheduled(h.actor);
    expect(paused).toMatchObject({
      outcome: "skipped",
      reason: "paused",
      policy_id: policy.policy_id,
    });
    expect(h.store.read((tx) => tx.countDeliveries())).toBe(0);

    // 重新启用但缺少回顾配置：运行期仍然拒绝并跳过。
    const scheduleWithoutReview = Object.fromEntries(
      Object.entries(policy.schedule ?? {}).filter(
        ([key]) => key !== "local_review",
      ),
    ) as unknown as AutomationSchedule;
    h.store.transaction((tx) =>
      tx.updateAutomationPolicy(
        {
          ...policy,
          revision: policy.revision + 2,
          state: "enabled",
          schedule: scheduleWithoutReview,
          updated_at: h.clock.now(),
        },
        policy.revision + 1,
      ),
    );
    const invalid = h.services.review.runScheduled(h.actor);
    expect(invalid).toMatchObject({
      outcome: "skipped",
      reason: "invalid_policy",
      policy_id: policy.policy_id,
    });
    expect(h.store.read((tx) => tx.countDeliveries())).toBe(0);
    expect(h.store.read((tx) => tx.countOutbox())).toBe(0);
  });

  it("通知模式 off 时只跳过，工作台仍只读展示配置", () => {
    const h = harness("2026-11-14T10:00:00.000Z");
    seedInbox(h, INBOX_CANARY);
    h.clock.set("2026-11-14T11:00:00.000Z");
    const policy = registerReview(h, { notification: { mode: "off" } });

    const result = h.services.review.runScheduled(h.actor);
    expect(result).toMatchObject({
      outcome: "skipped",
      reason: "notification_off",
      policy_id: policy.policy_id,
      period: "daily",
    });
    expect(h.store.read((tx) => tx.countDeliveries())).toBe(0);
    expect(h.store.read((tx) => tx.countOutbox())).toBe(0);
    expect(h.logLines.join("\n")).not.toContain(INBOX_CANARY);

    unlock(h);
    const page = h.workbench.workbench.getReviewPage(h.actor, reviewInput());
    expect(page.status).toBe(200);
    expect(page.body).toContain("通知模式 off");
    expect(page.body).toContain(
      "回顾 daily · 来源 inbox,facts · 用途 context_use · 每条上限 10",
    );
    expect(page.body).toContain("尚未排队回顾摘要");
  });

  it("同一周期只排队一条摘要，下一周期可再次排队", () => {
    const h = harness("2026-11-14T10:00:00.000Z");
    seedInbox(h, INBOX_CANARY);
    seedFact(h);
    h.clock.set("2026-11-14T11:00:00.000Z");
    const policy = registerReview(h);

    const first = h.services.review.runScheduled(h.actor);
    expect(first).toMatchObject({
      outcome: "queued",
      policy_id: policy.policy_id,
      period: "daily",
      delivery_state: "pending",
      counts: { commitments: 0, inbox: 1, actions: 0, accounts: 0, facts: 1 },
      model: "none",
      external_effects: "none",
      model_calls: 0,
      connector_calls: 0,
    });
    expect(first.review_ref).toMatch(/^review_[0-9a-f]{32}$/u);
    expect(first.window).toEqual({
      start_at: "2026-11-13T11:00:00.000Z",
      end_at: "2026-11-14T11:00:00.000Z",
    });
    expect(h.store.read((tx) => tx.countDeliveries())).toBe(1);
    expect(h.store.read((tx) => tx.countOutbox())).toBe(1);

    const delivery = h.store.read((tx) => tx.listDeliveries(10))[0];
    expect(delivery).toMatchObject({
      template_id: LOCAL_REVIEW_DIGEST_TEMPLATE_ID,
      state: "pending",
      attempts: 0,
      source_id: ["local_review", policy.policy_id, "daily", "2026-11-14"].join(
        ":",
      ),
    });

    // 摘要载荷只有计数、周期与不透明引用。
    const serializedArgs = JSON.stringify(delivery?.safe_args);
    expect(serializedArgs).not.toContain(INBOX_CANARY);
    expect(serializedArgs).not.toContain(FACT_CANARY);
    expect(serializedArgs).not.toContain("synthetic-model");
    expect(Object.keys(delivery?.safe_args ?? {}).sort()).toEqual([
      "account_count",
      "action_count",
      "commitment_count",
      "fact_count",
      "inbox_count",
      "period",
      "review_ref",
    ]);
    expect(h.logLines.join("\n")).not.toContain(INBOX_CANARY);
    expect(h.logLines.join("\n")).not.toContain(FACT_CANARY);

    // 同一周期重复触发：只报告已排队，计数归零且不产生第二条。
    const repeat = h.services.review.runScheduled(h.actor);
    expect(repeat).toMatchObject({
      outcome: "skipped",
      reason: "already_queued",
      policy_id: policy.policy_id,
      period: "daily",
      counts: { commitments: 0, inbox: 0, actions: 0, accounts: 0, facts: 0 },
    });
    expect(h.store.read((tx) => tx.countDeliveries())).toBe(1);

    // 下一 UTC 自然日是新周期键，可以再次排队。
    h.clock.set("2026-11-15T11:00:00.000Z");
    const nextDay = h.services.review.runScheduled(h.actor);
    expect(nextDay.outcome).toBe("queued");
    expect(nextDay.review_ref).not.toBe(first.review_ref);
    expect(h.store.read((tx) => tx.countDeliveries())).toBe(2);
  });

  it("静默时段顺延到静默结束，relay 到点后投递计数摘要", async () => {
    const channel = new FeishuSimulatorChannel();
    const h = harness("2026-11-14T14:00:00.000Z", channel);
    seedInbox(h, INBOX_CANARY);
    seedFact(h);
    // 2026-11-14T15:00Z = 上海 23:00，处于 22:00–07:00 静默。
    h.clock.set("2026-11-14T15:00:00.000Z");
    const policy = registerReview(h, {
      quiet_hours: {
        start_minute: 1320,
        end_minute: 420,
        time_zone: "Asia/Shanghai",
      },
      notification: { mode: "immediate" },
    });

    const result = h.services.review.runScheduled(h.actor);
    expect(result).toMatchObject({
      outcome: "deferred",
      policy_id: policy.policy_id,
      period: "daily",
      delivery_state: "retry_wait",
      next_retry_at: "2026-11-14T23:00:00.000Z",
      counts: { commitments: 0, inbox: 1, actions: 0, accounts: 0, facts: 1 },
      model_calls: 0,
      connector_calls: 0,
    });

    const deferred = h.store.read((tx) => tx.listDeliveries(10))[0];
    expect(deferred).toMatchObject({
      template_id: LOCAL_REVIEW_DIGEST_TEMPLATE_ID,
      state: "retry_wait",
      attempts: 0,
      next_retry_at: "2026-11-14T23:00:00.000Z",
    });
    // 保留期覆盖顺延后的计划时间，不会在静默期过期。
    expect(Date.parse(deferred?.expires_at ?? "")).toBeGreaterThanOrEqual(
      Date.parse("2026-11-15T23:00:00.000Z"),
    );
    expect(h.store.read((tx) => tx.countOutbox())).toBe(1);
    expect(
      h.logLines.filter((line) => line.includes("notification.deferred")),
    ).toHaveLength(1);
    expect(h.logLines.join("\n")).not.toContain(INBOX_CANARY);
    expect(h.logLines.join("\n")).not.toContain(FACT_CANARY);

    // 到点前 relay 不再取出该项（AUDIT-39 在限量前排除未来项），
    // 因此既不计 skipped，也不投递、不消费尝试次数。
    expect(
      await h.actionCenter.notifications.relay(h.actor, { limit: 10 }),
    ).toEqual({ delivered: 0, retry_wait: 0, failed: 0, skipped: 0 });
    expect(channel.cards).toHaveLength(0);

    h.clock.set("2026-11-14T23:00:00.000Z");
    expect(
      await h.actionCenter.notifications.relay(h.actor, { limit: 10 }),
    ).toEqual({ delivered: 1, retry_wait: 0, failed: 0, skipped: 0 });
    expect(channel.cards).toHaveLength(1);
    expect(channel.cards[0]).toMatchObject({
      template_id: LOCAL_REVIEW_DIGEST_TEMPLATE_ID,
      period: "daily",
      commitment_count: 0,
      inbox_count: 1,
      action_count: 0,
      account_count: 0,
      fact_count: 1,
      deep_link: LOCAL_REVIEW_DEEP_LINK,
      available_actions: ["private_workbench.open"],
    });
    const serializedCards = JSON.stringify(channel.cards);
    expect(serializedCards).not.toContain(INBOX_CANARY);
    expect(serializedCards).not.toContain(FACT_CANARY);
    expect(h.store.read((tx) => tx.countDeliveries())).toBe(1);

    // 同一周期再次触发仍只报告已排队。
    const repeat = h.services.review.runScheduled(h.actor);
    expect(repeat).toMatchObject({ outcome: "skipped", reason: "already_queued" });
    expect(h.store.read((tx) => tx.countDeliveries())).toBe(1);
  });

  it("每日预算把摘要顺延到下一个 UTC 日，不丢弃", () => {
    const h = harness("2026-11-14T10:00:00.000Z");
    seedInbox(h, INBOX_CANARY);
    h.clock.set("2026-11-14T11:00:00.000Z");
    const now = h.clock.now();
    h.store.transaction((tx) =>
      queueLocalReviewNotification(h.deps, tx, {
        source_id: "local_review:seed:daily:2026-11-14",
        args: {
          review_ref: `review_${"b".repeat(32)}`,
          period: "daily",
          commitment_count: 0,
          inbox_count: 0,
          action_count: 0,
          account_count: 0,
          fact_count: 0,
        } satisfies LocalReviewDigestArgs,
        plan: { deferred: false, deliver_after: now },
        now,
      }),
    );
    const policy = registerReview(h, { daily_suggestion_budget: 1 });

    const result = h.services.review.runScheduled(h.actor);
    expect(result).toMatchObject({
      outcome: "deferred",
      policy_id: policy.policy_id,
      delivery_state: "retry_wait",
      next_retry_at: "2026-11-15T00:00:00.000Z",
    });
    expect(h.store.read((tx) => tx.countDeliveries())).toBe(2);
    expect(h.store.read((tx) => tx.countOutbox())).toBe(2);

    const deferred = h.store.read((tx) => tx.listDeliveries(10))[1];
    expect(deferred).toMatchObject({
      template_id: LOCAL_REVIEW_DIGEST_TEMPLATE_ID,
      state: "retry_wait",
      next_retry_at: "2026-11-15T00:00:00.000Z",
    });

    unlock(h);
    const view = h.services.review.getReview(h.actor, reviewInput());
    expect(view.automation.schedule?.last_delivery).toMatchObject({
      state: "retry_wait",
      attempts: 0,
      next_retry_at: "2026-11-15T00:00:00.000Z",
    });
  });

  it("每周策略使用 7 天尾窗并按周一键去重", () => {
    const h = harness("2026-11-14T10:00:00.000Z");
    seedInbox(h, INBOX_CANARY);
    h.clock.set("2026-11-14T11:00:00.000Z");
    registerReview(h, {
      cadence_ms: 604_800_000,
      local_review: { ...REVIEW_SELECTION, period: "weekly" },
    });

    const first = h.services.review.runScheduled(h.actor);
    expect(first.outcome).toBe("queued");
    expect(first.period).toBe("weekly");
    expect(first.window).toEqual({
      start_at: "2026-11-07T11:00:00.000Z",
      end_at: "2026-11-14T11:00:00.000Z",
    });

    const repeat = h.services.review.runScheduled(h.actor);
    expect(repeat).toMatchObject({
      outcome: "skipped",
      reason: "already_queued",
      period: "weekly",
    });
    expect(h.store.read((tx) => tx.countDeliveries())).toBe(1);
  });

  it("注册期拒绝缺失、错配、重复或越界的回顾配置", () => {
    const h = harness();
    unlock(h);
    const register = (templateId: string, sched: Record<string, unknown>) =>
      h.workbench.workbench.registerAutomation(h.actor, {
        template_id: templateId,
        account_ids: [],
        schedule: sched,
      });

    const scheduleWithoutReview = Object.fromEntries(
      Object.entries(schedule()).filter(([key]) => key !== "local_review"),
    );
    const cases: Array<[string, Record<string, unknown>]> = [
      [LOCAL_REVIEW_TEMPLATE_ID, scheduleWithoutReview],
      [
        LOCAL_REVIEW_TEMPLATE_ID,
        schedule({ cadence_ms: 604_800_000 }),
      ],
      [
        LOCAL_REVIEW_TEMPLATE_ID,
        schedule({
          local_review: { ...REVIEW_SELECTION, sources: ["inbox", "inbox"] },
        }),
      ],
      [
        LOCAL_REVIEW_TEMPLATE_ID,
        schedule({ local_review: { ...REVIEW_SELECTION, sources: [] } }),
      ],
      [
        LOCAL_REVIEW_TEMPLATE_ID,
        schedule({ local_review: { ...REVIEW_SELECTION, limit_per_source: 0 } }),
      ],
      [
        LOCAL_REVIEW_TEMPLATE_ID,
        schedule({
          local_review: { ...REVIEW_SELECTION, limit_per_source: 51 },
        }),
      ],
      ["synthetic_watch", schedule()],
    ];
    for (const [templateId, sched] of cases) {
      expectCode(() => register(templateId, sched), "invalid_request");
    }
    expect(h.store.read((tx) => tx.listAutomationPolicies())).toHaveLength(0);
  });

  it("投影回顾配置与最近投递，锁定时宿主仍可运行且页面不泄漏", () => {
    const h = harness("2026-11-14T10:00:00.000Z");
    seedInbox(h, INBOX_CANARY);
    seedFact(h);
    h.clock.set("2026-11-14T11:00:00.000Z");
    registerReview(h);
    h.workbench.workbench.lockSession(h.actor);

    const lockedPage = h.workbench.workbench.getReviewPage(
      h.actor,
      reviewInput(),
    );
    expect(lockedPage.status).toBe(401);
    expect(lockedPage.body).not.toContain(INBOX_CANARY);
    expect(lockedPage.body).not.toContain(FACT_CANARY);
    expectCode(
      () => h.workbench.workbench.getReview(h.actor, reviewInput()),
      "unauthenticated",
    );

    // 宿主触发不要求解锁；结果只含状态、计数与不透明引用。
    const result = h.services.review.runScheduled(h.actor);
    expect(result.outcome).toBe("queued");
    expect(JSON.stringify(result)).not.toContain(INBOX_CANARY);
    expect(JSON.stringify(result)).not.toContain(FACT_CANARY);

    unlock(h);
    const view = h.services.review.getReview(h.actor, reviewInput());
    expect(view.automation.schedule?.review).toEqual(REVIEW_SELECTION);
    expect(view.automation.schedule?.last_delivery).toMatchObject({
      state: "pending",
      attempts: 0,
      updated_at: "2026-11-14T11:00:00.000Z",
    });

    const page = h.workbench.workbench.getReviewPage(h.actor, reviewInput());
    expect(page.status).toBe(200);
    expect(page.body).toContain(
      "回顾 daily · 来源 inbox,facts · 用途 context_use · 每条上限 10",
    );
    expect(page.body).toContain("最近投递 pending · 尝试 0");
    expect(page.body).toContain("摘要深链 pi-workbench://review");
    expect(page.body).not.toContain("<script");
    expect(page.body).not.toContain(FACT_CANARY);
  });

  it("模拟通道只接受精确的计数摘要载荷", async () => {
    const channel = new FeishuSimulatorChannel();
    const args: LocalReviewDigestArgs = {
      review_ref: `review_${"a".repeat(32)}`,
      period: "daily",
      commitment_count: 1,
      inbox_count: 2,
      action_count: 0,
      account_count: 0,
      fact_count: 3,
    };
    const notification: SafeNotification = {
      delivery_id: "delivery_synthetic_review",
      recipient: "local_workbench",
      template_id: LOCAL_REVIEW_DIGEST_TEMPLATE_ID,
      safe_args: args,
    };

    expect(await channel.deliver(notification)).toEqual({ kind: "delivered" });
    expect(channel.cards).toHaveLength(1);
    expect(channel.cards[0]).toMatchObject({
      ...args,
      template_id: LOCAL_REVIEW_DIGEST_TEMPLATE_ID,
      deep_link: LOCAL_REVIEW_DEEP_LINK,
      available_actions: ["private_workbench.open"],
    });
    expect(JSON.stringify(channel.delivered)).not.toContain(INBOX_CANARY);

    const invalid = [
      { ...notification, safe_args: { ...args, note: "extra" } },
      {
        ...notification,
        safe_args: { ...args, review_ref: `review_${"a".repeat(33)}` },
      },
      { ...notification, safe_args: { ...args, fact_count: -1 } },
      { ...notification, template_id: "unknown_template" },
    ] as unknown as SafeNotification[];
    for (const item of invalid) {
      expect(await channel.deliver(item)).toEqual({
        kind: "failed",
        code: "sink_denied",
      });
    }
    expect(channel.cards).toHaveLength(1);
    expect(channel.delivered).toHaveLength(1);
  });
});
