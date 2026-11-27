/**
 * NEXT-06 L0：本机每日/每周回顾。
 *
 * 覆盖显式来源/用途/时间窗、半开窗口、用途门、抑制事实、截断、自动化
 * 只读投影与工作台锁定边界。全程使用合成文本与临时数据根；不调用模型、
 * 连接器或网络，不产生通知或外部效果。
 */

import { afterEach, describe, expect, it } from "vitest";
import { COMMITMENT_STATES, type LocalWorkbenchActor } from "../../src/contracts/common.js";
import { AppError } from "../../src/contracts/errors.js";
import { makeTombstoneId } from "../../src/contracts/ids.js";
import { LOCAL_REVIEW_TEMPLATE_ID } from "../../src/domain/review.js";
import {
  createHarness,
  TEST_UNLOCK_CODE,
  type Harness,
} from "../support/harness.js";

const INBOX_CANARY = "CANARY-NEXT06-INBOX-4b21";
const COMMITMENT_CANARY = "CANARY-NEXT06-COMMITMENT-8e07";
const FACT_CANARY = "CANARY-NEXT06-FACT-1d93";
const OTHER_ACTOR: LocalWorkbenchActor = {
  actor_id: "test-other-workbench",
  surface: "local_workbench",
  verified: true,
};

const harnesses: Harness[] = [];

function harness(start?: string): Harness {
  const created = createHarness(start === undefined ? {} : { start });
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
    request_id: `next06-req-${requestCounter}`,
    content: `${firstLine}\nnext: 合成下一动作`,
  });
}

function seedCommitment(h: Harness, title: string) {
  const item = seedInbox(h, title);
  const triaged = h.services.inbox.triage(h.actor, {
    inbox_item_id: item.inbox_item_id,
    expected_revision: item.revision,
  });
  const candidate = triaged.candidate;
  if (candidate === undefined) {
    throw new Error("commitment candidate missing");
  }
  return h.services.commitments.confirm(h.actor, {
    commitment_id: candidate.commitment_id,
    expected_revision: candidate.revision,
  });
}

function seedFact(h: Harness, value = FACT_CANARY) {
  return h.services.facts.propose(h.actor, {
    kind: "preference",
    value,
    source_trust: "inferred",
    source_revision: 1,
    generation: 1,
    source: { source_id: "synthetic-model", source_kind: "model_inferred" },
  });
}

function dailyWindow(
  start = "2026-11-13T00:00:00.000Z",
  end = "2026-11-14T12:00:00.000Z",
) {
  return { start_at: start, end_at: end };
}

function reviewInput(overrides: Record<string, unknown> = {}) {
  return {
    period: "daily",
    window: dailyWindow(),
    sources: ["commitments", "inbox", "facts"],
    purpose: "context_use",
    ...overrides,
  };
}

describe("本机回顾（确定性投影）", () => {
  it("按显式来源与时间窗汇总，不包含事实原文或未选来源", () => {
    const h = harness();
    const commitment = seedCommitment(h, COMMITMENT_CANARY);
    const fact = seedFact(h);

    const view = h.services.review.getReview(h.actor, reviewInput());

    expect(view.model).toBe("none");
    expect(view.external_effects).toBe("none");
    expect(view.model_calls).toBe(0);
    expect(view.connector_calls).toBe(0);
    expect(view.period).toBe("daily");
    expect(view.purpose).toBe("context_use");
    expect(view.sources.map((summary) => summary.source)).toEqual([
      "commitments",
      "inbox",
      "facts",
    ]);

    const commitments = view.sources[0];
    expect(commitments?.total).toBe(1);
    expect(commitments?.truncated).toBe(false);
    expect(commitments?.counts).toHaveLength(COMMITMENT_STATES.length);
    expect(
      commitments?.counts.find((count) => count.key === "confirmed")?.count,
    ).toBe(1);
    expect(commitments?.entries[0]?.kind).toBe("commitments");
    if (commitments?.entries[0]?.kind === "commitments") {
      expect(commitments.entries[0].commitment_id).toBe(commitment.commitment_id);
      expect(commitments.entries[0].label).toBe(COMMITMENT_CANARY);
      expect(commitments.entries[0].overdue).toBe(false);
    }

    const inbox = view.sources[1];
    expect(inbox?.total).toBe(1);
    expect(inbox?.entries[0]?.kind).toBe("inbox");
    if (inbox?.entries[0]?.kind === "inbox") {
      expect(inbox.entries[0].preview).toBe(COMMITMENT_CANARY);
      expect(inbox.entries[0].source_trust).toBe("user_explicit");
    }

    const facts = view.sources[2];
    expect(facts?.total).toBe(1);
    expect(facts?.excluded_by_purpose).toBe(0);
    expect(facts?.entries[0]?.kind).toBe("facts");
    if (facts?.entries[0]?.kind === "facts") {
      expect(facts.entries[0].fact_id).toBe(fact.fact_id);
      expect(facts.entries[0].state).toBe("candidate");
    }

    const serialized = JSON.stringify(view);
    expect(serialized).not.toContain(FACT_CANARY);
    expect(serialized).not.toContain("synthetic-model");
    // 标题与预览是回顾的有界展示字段；事实原文与来源标识不出现。
    expect(serialized).toContain(COMMITMENT_CANARY);
    expect(h.logLines.join("\n")).toContain("getLocalReview");
    expect(h.logLines.join("\n")).not.toContain(FACT_CANARY);
    expect(h.logLines.join("\n")).not.toContain(COMMITMENT_CANARY);
  });

  it("只读取被选中的来源", () => {
    const h = harness();
    const commitment = seedCommitment(h, COMMITMENT_CANARY);
    seedFact(h);

    const view = h.services.review.getReview(
      h.actor,
      reviewInput({ sources: ["inbox"] }),
    );

    expect(view.sources).toHaveLength(1);
    expect(view.sources[0]?.source).toBe("inbox");
    const serialized = JSON.stringify(view);
    expect(serialized).not.toContain(commitment.commitment_id);
    expect(serialized).not.toContain(FACT_CANARY);
  });

  it("事实用途门与停止使用都会排除并计数", () => {
    const h = harness();
    seedFact(h);

    const excluded = h.services.review.getReview(
      h.actor,
      reviewInput({ sources: ["facts"], purpose: "semantic_summary" }),
    );
    expect(excluded.sources[0]?.total).toBe(0);
    expect(excluded.sources[0]?.entries).toHaveLength(0);
    expect(excluded.sources[0]?.excluded_by_purpose).toBe(1);

    const allowed = h.services.review.getReview(
      h.actor,
      reviewInput({ sources: ["facts"], purpose: "context_use" }),
    );
    expect(allowed.sources[0]?.total).toBe(1);
    expect(allowed.sources[0]?.excluded_by_purpose).toBe(0);
  });

  it("停止使用的事实不再展示但保留排除计数", () => {
    const h = harness();
    const fact = seedFact(h);
    h.services.forget.forget(h.actor, {
      target_kind: "fact",
      target_id: fact.fact_id,
      expected_revision: fact.revision,
      mode: "stop_use",
    });

    const view = h.services.review.getReview(
      h.actor,
      reviewInput({ sources: ["facts"], purpose: "context_use" }),
    );
    expect(view.sources[0]?.total).toBe(0);
    expect(view.sources[0]?.excluded_by_purpose).toBe(1);
    expect(JSON.stringify(view)).not.toContain(FACT_CANARY);
  });

  it("tombstone 阻止的事实不再展示但保留排除计数", () => {
    const h = harness();
    const fact = seedFact(h);
    h.store.transaction((tx) => tx.insertTombstone({
      tombstone_id: makeTombstoneId(h.deps.ids.next("tombstone")),
      target_kind: "fact",
      target_id: fact.fact_id,
      target_generation: fact.generation,
      minimum_source_revision: 1,
      consent_version: 1,
      mode: "stop_use",
      created_at: h.clock.now(),
    }));

    const view = h.services.review.getReview(
      h.actor,
      reviewInput({ sources: ["facts"], purpose: "context_use" }),
    );
    expect(view.sources[0]?.total).toBe(0);
    expect(view.sources[0]?.excluded_by_purpose).toBe(1);
    expect(JSON.stringify(view)).not.toContain(FACT_CANARY);
  });

  it("时间窗为半开区间，开始时刻包含、结束时刻排除", () => {
    const h = harness("2026-11-14T10:00:00.000Z");
    seedInbox(h, INBOX_CANARY);

    const before = h.services.review.getReview(
      h.actor,
      reviewInput({
        sources: ["inbox"],
        window: dailyWindow(
          "2026-11-14T08:00:00.000Z",
          "2026-11-14T10:00:00.000Z",
        ),
      }),
    );
    expect(before.sources[0]?.total).toBe(0);

    const after = h.services.review.getReview(
      h.actor,
      reviewInput({
        sources: ["inbox"],
        window: dailyWindow(
          "2026-11-14T10:00:00.000Z",
          "2026-11-14T12:00:00.000Z",
        ),
      }),
    );
    expect(after.sources[0]?.total).toBe(1);
  });

  it("截断只影响条目，不影响总数与状态计数", () => {
    const h = harness();
    for (let index = 0; index < 3; index += 1) {
      seedInbox(h, `${INBOX_CANARY}-${index}`);
    }

    const view = h.services.review.getReview(
      h.actor,
      reviewInput({ sources: ["inbox"], limit_per_source: 2 }),
    );
    const inbox = view.sources[0];
    expect(inbox?.total).toBe(3);
    expect(inbox?.entries).toHaveLength(2);
    expect(inbox?.truncated).toBe(true);
    expect(
      inbox?.counts.reduce((sum, count) => sum + count.count, 0),
    ).toBe(3);
  });

  it("拒绝重复来源、空来源、过宽窗口与无效上限", () => {
    const h = harness();
    seedInbox(h, INBOX_CANARY);

    expectCode(
      () => h.services.review.getReview(h.actor, reviewInput({ sources: [] })),
      "invalid_request",
    );
    expectCode(
      () =>
        h.services.review.getReview(
          h.actor,
          reviewInput({ sources: ["inbox", "inbox"] }),
        ),
      "invalid_request",
    );
    expectCode(
      () =>
        h.services.review.getReview(
          h.actor,
          reviewInput({
            window: dailyWindow(
              "2026-11-14T12:00:00.000Z",
              "2026-11-14T10:00:00.000Z",
            ),
          }),
        ),
      "invalid_request",
    );
    expectCode(
      () =>
        h.services.review.getReview(
          h.actor,
          reviewInput({
            window: dailyWindow(
              "2026-11-12T00:00:00.000Z",
              "2026-11-14T12:00:00.000Z",
            ),
          }),
        ),
      "invalid_request",
    );
    expectCode(
      () =>
        h.services.review.getReview(
          h.actor,
          reviewInput({ limit_per_source: 0 }),
        ),
      "invalid_request",
    );
    expectCode(
      () =>
        h.services.review.getReview(
          h.actor,
          reviewInput({ purpose: "external_write" }),
        ),
      "invalid_request",
    );
  });

  it("每周窗口最多 8 天", () => {
    const h = harness();
    const weekly = (startAt: string, endAt: string) =>
      reviewInput({
        period: "weekly",
        window: dailyWindow(startAt, endAt),
        sources: ["inbox"],
      });

    expect(
      h.services.review.getReview(
        h.actor,
        weekly("2026-11-06T00:00:00.000Z", "2026-11-13T12:00:00.000Z"),
      ).window.end_at,
    ).toBe("2026-11-13T12:00:00.000Z");
    expectCode(
      () =>
        h.services.review.getReview(
          h.actor,
          weekly("2026-11-05T00:00:00.000Z", "2026-11-14T12:00:00.000Z"),
        ),
      "invalid_request",
    );
  });

  it("自动化未登记时报告 unregistered，登记后只读投影预算与静默", () => {
    const h = harness();
    const unregistered = h.services.review.getReview(h.actor, reviewInput());
    expect(unregistered.automation).toEqual({
      configured: false,
      state: "unregistered",
      schedule: null,
    });

    h.workbench.workbench.openSession(h.actor, { code: TEST_UNLOCK_CODE });
    h.workbench.workbench.registerAutomation(h.actor, {
      template_id: LOCAL_REVIEW_TEMPLATE_ID,
      account_ids: [],
      schedule: {
        cadence_ms: 86_400_000,
        lookahead_ms: 0,
        waiting_follow_up_ms: 0,
        misfire_grace_ms: 0,
        daily_suggestion_budget: 2,
        quiet_hours: {
          start_minute: 1320,
          end_minute: 420,
          time_zone: "Asia/Shanghai",
        },
        notification: { mode: "off" },
        local_review: {
          period: "daily",
          sources: ["commitments", "inbox", "facts"],
          purpose: "context_use",
          limit_per_source: 10,
        },
      },
    });

    const daytime = h.services.review.getReview(h.actor, reviewInput());
    expect(daytime.automation.configured).toBe(true);
    expect(daytime.automation.state).toBe("enabled");
    expect(daytime.automation.schedule?.cadence_ms).toBe(86_400_000);
    expect(daytime.automation.schedule?.daily_suggestion_budget).toBe(2);
    expect(daytime.automation.schedule?.quiet_hours).toEqual({
      start_minute: 1320,
      end_minute: 420,
      time_zone: "Asia/Shanghai",
    });
    expect(daytime.automation.schedule?.quiet_now).toBe(false);
    expect(daytime.automation.schedule?.notification_mode).toBe("off");

    // 2026-11-13T15:00Z = 23:00 Asia/Shanghai，落在静默时段。
    h.clock.set("2026-11-13T15:00:00.000Z");
    const nighttime = h.services.review.getReview(
      h.actor,
      reviewInput({
        window: dailyWindow(
          "2026-11-13T00:00:00.000Z",
          "2026-11-14T00:00:00.000Z",
        ),
      }),
    );
    expect(nighttime.automation.schedule?.quiet_now).toBe(true);
  });

  it("锁定会话不能读取回顾，页面也不泄漏内容", () => {
    const h = harness();
    seedFact(h);
    const input = reviewInput();

    const lockedPage = h.workbench.workbench.getReviewPage(h.actor, input);
    expect(lockedPage.status).toBe(401);
    expect(lockedPage.body).not.toContain("本机回顾");
    expect(lockedPage.body).not.toContain(FACT_CANARY);
    expectCode(
      () => h.workbench.workbench.getReview(h.actor, input),
      "unauthenticated",
    );

    h.workbench.workbench.openSession(h.actor, { code: TEST_UNLOCK_CODE });
    expectCode(
      () => h.workbench.workbench.getReview(OTHER_ACTOR, input),
      "actor_mismatch",
    );

    const page = h.workbench.workbench.getReviewPage(h.actor, input);
    expect(page.status).toBe(200);
    expect(page.headers["Cache-Control"]).toContain("no-store");
    expect(page.body).toContain("本机回顾");
    expect(page.body).toContain("确定性展示（model=none）");
    expect(page.body).toContain("外部效果：无");
    expect(page.body).toContain("用途 context_use");
    expect(page.body).toContain("未登记 local_review 策略");
    expect(page.body).not.toContain("<script");
    expect(page.body).not.toContain('action="/workbench/review"');
    expect(page.body).not.toContain(FACT_CANARY);
  });
});
