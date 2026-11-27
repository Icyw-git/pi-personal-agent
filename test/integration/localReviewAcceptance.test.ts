import { expect, it } from "vitest";
import { FeishuSimulatorChannel } from "../../src/adapters/fake/feishuSimulatorChannel.js";
import {
  LOCAL_REVIEW_DIGEST_TEMPLATE_ID,
  localReviewWebPath,
} from "../../src/contracts/review.js";
import { LOCAL_REVIEW_PERIOD_MS, LOCAL_REVIEW_TEMPLATE_ID } from "../../src/domain/reviewSchedule.js";
import { createHarness, TEST_UNLOCK_CODE } from "../support/harness.js";

const OLDER_BODY = "NEXT-06 合成私密正文：只落入每周窗口";
const RECENT_BODY = "NEXT-06 合成私密正文：落入每日和每周窗口";
const QUIET_END = "2026-11-15T22:00:00.000Z";
const MONDAY = "2026-11-16T00:00:00.000Z";
const MOBILE_ORIGIN = "https://workbench.example.test";

it("NEXT-06 schedules daily and weekly reviews with pause, quiet hours, budget and restart deduplication", async () => {
  const channel = new FeishuSimulatorChannel([], { mobileOrigin: MOBILE_ORIGIN });
  const h = createHarness({ start: "2026-11-13T20:30:00.000Z", channel });
  try {
    h.services.inbox.capturePrivate(h.actor, { request_id: "next06-older", content: OLDER_BODY });
    h.clock.set("2026-11-15T20:30:00.000Z");
    h.services.inbox.capturePrivate(h.actor, { request_id: "next06-recent", content: RECENT_BODY });

    const { workbench, feishu } = h.workbench;
    workbench.openSession(h.actor, { code: TEST_UNLOCK_CODE });
    const register = (period: "daily" | "weekly") => workbench.registerAutomation(h.actor, {
      template_id: LOCAL_REVIEW_TEMPLATE_ID,
      account_ids: [],
      schedule: {
        cadence_ms: LOCAL_REVIEW_PERIOD_MS[period],
        lookahead_ms: 0,
        waiting_follow_up_ms: 0,
        misfire_grace_ms: 0,
        daily_suggestion_budget: 1,
        quiet_hours: { start_minute: 21 * 60, end_minute: 22 * 60, time_zone: "UTC" },
        local_review: { period, sources: ["inbox"], purpose: "context_use", limit_per_source: 10 },
      },
    });
    const daily = register("daily");
    const weekly = register("weekly");
    const paused = register("daily");
    expect(feishu.handleInbound(h.controlActor, {
      message_id: "next06-pause",
      kind: "command",
      command: "automation.pause",
      target: { kind: "automation", id: paused.policy_id, expected_revision: paused.revision },
    })).toMatchObject({ disposition: "applied" });

    h.clock.set("2026-11-15T21:00:00.000Z");
    const first = h.services.review.runScheduledTick(h.actor);
    expect(first).toMatchObject({
      processed: 3, queued: 0, deferred: 2, skipped: 1, model_calls: 0, connector_calls: 0,
    });
    expect(first.entries).toMatchObject([
      {
        policy_id: daily.policy_id,
        next_due_at: MONDAY,
        result: {
          outcome: "deferred", period: "daily", delivery_state: "retry_wait", next_retry_at: QUIET_END,
          counts: { inbox: 1 },
          window: { start_at: "2026-11-14T21:00:00.000Z", end_at: h.clock.now() },
        },
      },
      {
        policy_id: weekly.policy_id,
        next_due_at: MONDAY,
        result: {
          outcome: "deferred", period: "weekly", delivery_state: "retry_wait", next_retry_at: MONDAY,
          counts: { inbox: 2 },
          window: { start_at: "2026-11-08T21:00:00.000Z", end_at: h.clock.now() },
        },
      },
      { policy_id: paused.policy_id, result: { outcome: "skipped", reason: "paused" } },
    ]);
    const pending = h.store.read((tx) => tx.listDeliveries(10));
    expect(pending).toHaveLength(2);
    expect(pending.every(({ state, attempts }) => state === "retry_wait" && attempts === 0)).toBe(true);
    expect(h.store.read((tx) => tx.countOutbox())).toBe(2);

    h.reopen();
    const reopened = h.services.review.runScheduledTick(h.actor);
    expect(reopened).toMatchObject({ processed: 3, queued: 0, deferred: 0, skipped: 3 });
    expect(reopened.entries).toMatchObject([
      { policy_id: daily.policy_id, result: { reason: "already_queued" } },
      { policy_id: weekly.policy_id, result: { reason: "already_queued" } },
      { policy_id: paused.policy_id, result: { reason: "paused" } },
    ]);
    expect(h.store.read((tx) => tx.listDeliveries(10))).toEqual(pending);
    expect(h.store.read((tx) => tx.countOutbox())).toBe(2);

    const relay = () => h.actionCenter.notifications.relay(h.actor, {});
    h.clock.set("2026-11-15T21:59:59.000Z");
    expect(await relay()).toMatchObject({ delivered: 0, failed: 0 });
    expect(channel.attempts).toBe(0);
    h.clock.set(QUIET_END);
    expect(await relay()).toMatchObject({ delivered: 1, failed: 0 });
    expect(channel.attempts).toBe(1);
    h.clock.set("2026-11-15T23:59:59.000Z");
    expect(await relay()).toMatchObject({ delivered: 0, failed: 0 });
    expect(channel.attempts).toBe(1);
    h.clock.set(MONDAY);
    expect(await relay()).toMatchObject({ delivered: 1, failed: 0 });
    expect(await relay()).toMatchObject({ delivered: 0, failed: 0 });
    expect(channel.attempts).toBe(2);
    expect(channel.cards).toEqual([
      expect.objectContaining({
        template_id: LOCAL_REVIEW_DIGEST_TEMPLATE_ID, period: "daily", inbox_count: 1,
        deep_link: `${MOBILE_ORIGIN}${localReviewWebPath("daily")}`,
      }),
      expect.objectContaining({
        template_id: LOCAL_REVIEW_DIGEST_TEMPLATE_ID, period: "weekly", inbox_count: 2,
        deep_link: `${MOBILE_ORIGIN}${localReviewWebPath("weekly")}`,
      }),
    ]);

    h.clock.advanceMs(60_000);
    const next = h.services.review.runScheduledTick(h.actor);
    expect(next.entries).toMatchObject([
      {
        policy_id: daily.policy_id,
        result: { period: "daily", outcome: "deferred", next_retry_at: "2026-11-17T00:00:00.000Z" },
      },
      {
        policy_id: weekly.policy_id,
        result: { period: "weekly", outcome: "deferred", next_retry_at: "2026-11-18T00:00:00.000Z" },
      },
      { policy_id: paused.policy_id, result: { reason: "paused" } },
    ]);
    const deliveries = h.store.read((tx) => tx.listDeliveries(10));
    expect(new Set(deliveries.map((delivery) => delivery.source_id)).size).toBe(4);
    expect(await relay()).toMatchObject({ delivered: 0, failed: 0 });
    expect(channel.attempts).toBe(2);

    const safe = JSON.stringify({
      first, reopened, next, deliveries, cards: channel.cards, notifications: channel.delivered, logs: h.logLines,
    });
    expect(safe).not.toContain(OLDER_BODY);
    expect(safe).not.toContain(RECENT_BODY);
  } finally {
    h.cleanup();
  }
});
