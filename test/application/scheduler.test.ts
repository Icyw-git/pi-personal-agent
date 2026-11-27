/**
 * R10 首切片 L0：有界调度与只读建议。
 *
 * 覆盖：occurrence 去重与重启、静默时段、每日预算、补跑超期、容量、
 * 策略暂停、未知模板、建议稍后/忽略，以及日志 canary。
 * 全程使用合成数据、临时数据根与固定时钟，不联网、不调用模型、不写外部系统。
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import type { DomainTransaction } from "../../src/ports/domainStore.js";
import { AutomationService } from "../../src/application/automationService.js";
import {
  buildSuggestionCandidates,
  SchedulerService,
} from "../../src/application/schedulerService.js";
import type { ActionPlan, ActionReceipt } from "../../src/contracts/action.js";
import {
  DEFAULT_STORE_LIMITS,
  type LocalWorkbenchActor,
} from "../../src/contracts/common.js";
import { AppError } from "../../src/contracts/errors.js";
import { makeCommitmentId } from "../../src/contracts/ids.js";
import { pauseAutomation } from "../../src/domain/automation.js";
import { FeishuSimulatorChannel } from "../../src/adapters/fake/feishuSimulatorChannel.js";
import type { SchedulerProfile } from "../../src/domain/scheduler.js";
import {
  createHarness,
  TEST_SCHEDULER_PROFILE,
  type Harness,
  type HarnessOptions,
} from "../support/harness.js";

const START = "2026-11-14T00:00:00.000Z";
const CANARY = "CANARY-R10-SYNTHETIC";
const harnesses: Harness[] = [];
let requestCounter = 0;

function setup(options: HarnessOptions = {}): Harness {
  const harness = createHarness({ start: START, ...options });
  harnesses.push(harness);
  return harness;
}

afterEach(() => {
  while (harnesses.length > 0) {
    harnesses.pop()?.cleanup();
  }
});

function nextRequestId(): string {
  requestCounter += 1;
  return `req-r10-${String(requestCounter).padStart(4, "0")}`;
}

function registerPolicy(harness: Harness, templateId = "synthetic_watch"): void {
  new AutomationService(harness.deps).register(harness.actor, {
    template_id: templateId,
    account_ids: [],
  });
}

function seedDueCommitment(harness: Harness, title: string): void {
  const captured = harness.services.inbox.capturePrivate(harness.actor, {
    request_id: nextRequestId(),
    content: `title: ${title}\ndue: 2026-11-14 12:00\ntimezone: Asia/Shanghai`,
  });
  const triaged = harness.services.inbox.triage(harness.actor, {
    inbox_item_id: captured.inbox_item_id,
    expected_revision: captured.revision,
  });
  if (triaged.candidate === undefined) {
    throw new Error("triage should create a candidate");
  }
  harness.services.commitments.confirm(harness.actor, {
    commitment_id: triaged.candidate.commitment_id,
    expected_revision: triaged.candidate.revision,
  });
}

function seedWaitingCommitment(harness: Harness, title: string): void {
  const captured = harness.services.inbox.capturePrivate(harness.actor, {
    request_id: nextRequestId(),
    content: `title: ${title}\nwaiting_for: 合成对方回复`,
  });
  const triaged = harness.services.inbox.triage(harness.actor, {
    inbox_item_id: captured.inbox_item_id,
    expected_revision: captured.revision,
  });
  if (triaged.candidate === undefined) {
    throw new Error("triage should create a candidate");
  }
  const confirmed = harness.services.commitments.confirm(harness.actor, {
    commitment_id: triaged.candidate.commitment_id,
    expected_revision: triaged.candidate.revision,
  });
  const started = harness.services.commitments.start(harness.actor, {
    commitment_id: confirmed.commitment_id,
    expected_revision: confirmed.revision,
    explicit_start: true,
  });
  harness.services.commitments.wait(harness.actor, {
    commitment_id: started.commitment_id,
    expected_revision: started.revision,
    waiting_for_text: "合成对方回复",
  });
}

function seedNeedsReview(harness: Harness, title: string): void {
  harness.services.inbox.capturePrivate(harness.actor, {
    request_id: nextRequestId(),
    content: title,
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

function assertNoCanary(harness: Harness): void {
  for (const line of harness.logLines) {
    expect(line).not.toContain(CANARY);
  }
}

describe("调度与建议正向闭环", () => {
  it("到期事务与待复核收集项产生建议，同一时刻重复 tick 不重复", () => {
    const harness = setup();
    registerPolicy(harness);
    seedDueCommitment(harness, `${CANARY} 合成报告`);
    seedNeedsReview(harness, `${CANARY} 合成收集项`);

    harness.clock.advanceMs(60 * 60 * 1000);
    const first = harness.scheduler.tick(harness.actor);
    expect(first.occurrences).toBe(1);
    expect(first.produced).toBe(2);

    const suggestions = harness.scheduler.listSuggestions(harness.actor);
    expect(suggestions).toHaveLength(2);
    expect(suggestions.map((item) => item.kind).sort()).toEqual([
      "deadline_due",
      "inbox_review",
    ]);
    expect(suggestions.every((item) => item.status === "proposed")).toBe(true);
    expect(
      suggestions.every((item) => !item.dedupe_key.includes(CANARY)),
    ).toBe(true);

    const second = harness.scheduler.tick(harness.actor);
    expect(second.produced).toBe(0);
    expect(second.already_recorded).toBe(1);
    expect(harness.scheduler.listSuggestions(harness.actor)).toHaveLength(2);
    assertNoCanary(harness);
  });

  it("暂停账户产生连接健康建议，活动账户不产生", () => {
    const harness = setup();
    registerPolicy(harness);
    const account = harness.actionCenter.accounts.connectSynthetic(harness.actor, {
      account_id: "synthetic_health",
      subject: "health@example.test",
      connector_id: "fake-email",
    });
    harness.actionCenter.accounts.pause(harness.actor, {
      account_id: account.account_id,
      expected_revision: account.revision,
    });

    harness.clock.advanceMs(60 * 60 * 1000);
    const summary = harness.scheduler.tick(harness.actor);
    expect(summary.produced).toBe(1);
    const [suggestion] = harness.scheduler.listSuggestions(harness.actor);
    expect(suggestion?.kind).toBe("account_health");
    expect(suggestion?.subject_kind).toBe("account");
    expect(suggestion?.subject_id).toBe(account.account_id);
    assertNoCanary(harness);
  });

  it("等待超期产生等待跟进建议", () => {
    const harness = setup({
      schedulerProfiles: [{ ...TEST_SCHEDULER_PROFILE, waitingFollowUpMs: 0 }],
    });
    registerPolicy(harness);
    seedWaitingCommitment(harness, `${CANARY} 等待事项`);

    harness.clock.advanceMs(60 * 60 * 1000);
    const summary = harness.scheduler.tick(harness.actor);
    expect(summary.produced).toBe(1);
    expect(
      harness.scheduler
        .listSuggestions(harness.actor)
        .map((item) => item.kind),
    ).toEqual(["waiting_followup"]);
    assertNoCanary(harness);
  });

  it("建议写入安全通知 outbox，同一 revision 不重复，relay 只发安全参数", async () => {
    const channel = new FeishuSimulatorChannel();
    const harness = setup({ channel });
    registerPolicy(harness);
    seedNeedsReview(harness, `${CANARY} 合成收集项`);

    harness.clock.advanceMs(60 * 60 * 1000);
    harness.scheduler.tick(harness.actor);
    const deliveries = harness.store.read((tx) => tx.listDeliveries(10));
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0]?.source_kind).toBe("suggestion");
    expect(deliveries[0]?.template_id).toBe("suggestion_ready");
    expect(deliveries[0]?.safe_args).toMatchObject({
      suggestion_kind: "inbox_review",
      open_count: 1,
    });
    expect(JSON.stringify(deliveries[0]?.safe_args)).not.toContain(CANARY);

    harness.scheduler.tick(harness.actor);
    expect(harness.store.read((tx) => tx.listDeliveries(10))).toHaveLength(1);

    const relayed = await harness.actionCenter.notifications.relay(harness.actor, {
      limit: 10,
    });
    expect(relayed.delivered).toBe(1);
    expect(channel.cards).toHaveLength(1);
    expect(channel.cards[0]?.deep_link).toBe("pi-workbench://suggestions");
    expect(channel.cards[0]?.open_count).toBe(1);
    expect(JSON.stringify(channel.cards[0])).not.toContain(CANARY);
    expect(harness.connector.sent).toHaveLength(0);
  });

  it("稍后重开会新增一条通知，忽略不产生新通知", async () => {
    const harness = setup();
    registerPolicy(harness);
    seedNeedsReview(harness, `${CANARY} 合成收集项`);

    harness.clock.advanceMs(60 * 60 * 1000);
    harness.scheduler.tick(harness.actor);
    const [suggestion] = harness.scheduler.listSuggestions(harness.actor);
    if (suggestion === undefined) {
      throw new Error("suggestion missing");
    }
    harness.scheduler.snooze(harness.actor, {
      suggestion_id: suggestion.suggestion_id,
      expected_revision: suggestion.revision,
      until: new Date(Date.parse(START) + 2 * 60 * 60 * 1000).toISOString(),
    });
    expect(harness.store.read((tx) => tx.listDeliveries(10))).toHaveLength(1);

    harness.clock.advanceMs(2 * 60 * 60 * 1000);
    harness.scheduler.tick(harness.actor);
    const reopenedDeliveries = harness.store.read((tx) => tx.listDeliveries(10));
    expect(reopenedDeliveries).toHaveLength(2);
    expect(
      reopenedDeliveries.map((delivery) => delivery.source_revision).sort(),
    ).toEqual([1, 3]);

    const [reopened] = harness.scheduler.listSuggestions(harness.actor);
    if (reopened === undefined) {
      throw new Error("reopened suggestion missing");
    }
    harness.scheduler.dismiss(harness.actor, {
      suggestion_id: reopened.suggestion_id,
      expected_revision: reopened.revision,
    });
    harness.clock.advanceMs(60 * 60 * 1000);
    harness.scheduler.tick(harness.actor);
    expect(harness.store.read((tx) => tx.listDeliveries(10))).toHaveLength(2);
  });

  it("重启后 occurrence 仍去重，不重复提出同一建议", () => {
    const harness = setup();
    registerPolicy(harness);
    seedNeedsReview(harness, `${CANARY} 合成收集项`);

    harness.clock.advanceMs(2 * 60 * 60 * 1000);
    const first = harness.scheduler.tick(harness.actor);
    expect(first.occurrences).toBe(2);
    expect(first.produced).toBe(1);
    const before = harness.scheduler.listSuggestions(harness.actor).length;

    harness.reopen();
    const second = harness.scheduler.tick(harness.actor);
    expect(second.already_recorded).toBe(2);
    expect(second.produced).toBe(0);
    expect(harness.scheduler.listSuggestions(harness.actor)).toHaveLength(before);
  });
});

describe("边界与失败关闭", () => {
  it("补跑超期记为 misfire，不把历史窗口当作正常产出", () => {
    const harness = setup();
    registerPolicy(harness);
    seedNeedsReview(harness, `${CANARY} 合成收集项`);

    harness.clock.advanceMs(5 * 60 * 60 * 1000);
    const summary = harness.scheduler.tick(harness.actor);
    expect(summary.occurrences).toBe(5);
    expect(summary.misfire).toBe(3);
    expect(summary.produced).toBe(1);
    expect(harness.scheduler.listSuggestions(harness.actor)).toHaveLength(1);
  });

  it("静默时段只记录 quiet，不产生建议", () => {
    const profile: SchedulerProfile = {
      ...TEST_SCHEDULER_PROFILE,
      quietHours: { startMinute: 0, endMinute: 1_439, timeZone: "UTC" },
    };
    const harness = setup({ schedulerProfiles: [profile] });
    registerPolicy(harness);
    seedNeedsReview(harness, `${CANARY} 合成收集项`);

    harness.clock.advanceMs(60 * 60 * 1000);
    const summary = harness.scheduler.tick(harness.actor);
    expect(summary.quiet).toBe(1);
    expect(summary.produced).toBe(0);
    expect(harness.scheduler.listSuggestions(harness.actor)).toHaveLength(0);
  });

  it("每日预算限制产出的 occurrence 数", () => {
    const profile: SchedulerProfile = {
      ...TEST_SCHEDULER_PROFILE,
      dailySuggestionBudget: 1,
    };
    const harness = setup({ schedulerProfiles: [profile] });
    registerPolicy(harness);
    seedNeedsReview(harness, `${CANARY} 收集项一`);
    seedNeedsReview(harness, `${CANARY} 收集项二`);

    harness.clock.advanceMs(2 * 60 * 60 * 1000);
    const summary = harness.scheduler.tick(harness.actor);
    expect(summary.budget).toBe(1);
    expect(summary.produced).toBe(2);
    expect(harness.scheduler.listSuggestions(harness.actor)).toHaveLength(2);
  });

  it("容量满时记录 capacity，不删除既有建议也不抛错", () => {
    const harness = setup({
      limits: { ...DEFAULT_STORE_LIMITS, maxSuggestions: 1 },
    });
    registerPolicy(harness);
    seedNeedsReview(harness, `${CANARY} 收集项一`);
    seedNeedsReview(harness, `${CANARY} 收集项二`);

    harness.clock.advanceMs(2 * 60 * 60 * 1000);
    const summary = harness.scheduler.tick(harness.actor);
    expect(summary.produced).toBe(1);
    expect(summary.capacity).toBe(1);
    expect(harness.scheduler.listSuggestions(harness.actor)).toHaveLength(1);
  });

  it("暂停策略后不再调度，恢复前不处理历史窗口", () => {
    const harness = setup();
    registerPolicy(harness);
    seedNeedsReview(harness, `${CANARY} 合成收集项`);

    const policy = harness.store.read((tx) => tx.listAutomationPolicies()[0]);
    if (policy === undefined) {
      throw new Error("policy missing");
    }
    harness.store.transaction((tx) => {
      const paused = pauseAutomation(policy, policy.revision, harness.clock.now());
      tx.updateAutomationPolicy(paused, policy.revision);
    });

    harness.clock.advanceMs(60 * 60 * 1000);
    const summary = harness.scheduler.tick(harness.actor);
    expect(summary.occurrences).toBe(0);
    expect(summary.produced).toBe(0);
    expect(harness.scheduler.listSuggestions(harness.actor)).toHaveLength(0);
  });

  it("未登记模板只计数 unsupported，不写 occurrence", () => {
    const harness = setup();
    registerPolicy(harness, "unregistered_watch");

    harness.clock.advanceMs(60 * 60 * 1000);
    const summary = harness.scheduler.tick(harness.actor);
    expect(summary.unsupported).toBe(1);
    expect(summary.occurrences).toBe(0);
    expect(harness.store.read((tx) => tx.countAutomationOccurrences())).toBe(0);
  });

  it("非本机已解锁 actor 不能运行调度或读取建议", () => {
    const harness = setup();
    const other = {
      actor_id: "test-other",
      surface: "local_workbench",
      verified: false,
    } as unknown as LocalWorkbenchActor;
    expectCode(() => harness.scheduler.tick(other), "forbidden");
    expectCode(() => harness.scheduler.listSuggestions(other), "forbidden");
  });
});

describe("建议决定与去重", () => {
  it("先跳过仍在稍后期的建议，再按每类限额挑选待处理来源", () => {
    const harness = setup({ maxCandidatesPerKind: 1 });
    registerPolicy(harness);
    seedNeedsReview(harness, `${CANARY} 收集项一`);
    seedNeedsReview(harness, `${CANARY} 收集项二`);
    const hour = 60 * 60 * 1000;

    harness.clock.advanceMs(hour);
    expect(harness.scheduler.tick(harness.actor).produced).toBe(1);
    const [first] = harness.scheduler.listSuggestions(harness.actor);
    if (first === undefined) throw new Error("suggestion missing");
    harness.scheduler.snooze(harness.actor, {
      suggestion_id: first.suggestion_id,
      expected_revision: first.revision,
      until: new Date(Date.parse(START) + 3 * hour).toISOString(),
    });

    harness.reopen();
    harness.clock.advanceMs(hour);
    expect(harness.scheduler.tick(harness.actor).produced).toBe(1);
    const secondTick = harness.scheduler.listSuggestions(harness.actor);
    expect(secondTick).toHaveLength(2);
    expect(secondTick).toEqual(expect.arrayContaining([
      expect.objectContaining({ suggestion_id: first.suggestion_id, status: "snoozed" }),
      expect.objectContaining({ status: "proposed" }),
    ]));
    expect(new Set(secondTick.map((suggestion) => suggestion.subject_id)).size).toBe(2);

    harness.clock.advanceMs(hour);
    expect(harness.scheduler.tick(harness.actor).produced).toBe(1);
    const thirdTick = harness.scheduler.listSuggestions(harness.actor);
    expect(thirdTick).toHaveLength(2);
    expect(thirdTick.find((item) => item.suggestion_id === first.suggestion_id))
      .toMatchObject({ status: "proposed", revision: first.revision + 2 });
    assertNoCanary(harness);
  });

  it("仅日程模式在读取恢复后处理原周期且重启不重复", () => {
    const harness = setup();
    const { templateId } = TEST_SCHEDULER_PROFILE;
    registerPolicy(harness, templateId);
    seedNeedsReview(harness, `${CANARY} 合成收集项`);
    const events = new Map([["calendar-recovered", {
      title: `${CANARY} 合成日程`,
      start: "2026-11-14T09:00:00.000Z",
      end: "2026-11-14T09:30:00.000Z",
      start_ms: Date.parse("2026-11-14T09:00:00.000Z"),
      all_day: false,
      time_bucket: "today" as const,
    }]]);
    let complete = false;
    const makeScheduler = () => new SchedulerService({
      deps: harness.deps,
      inbox: harness.services.inbox,
      profiles: [TEST_SCHEDULER_PROFILE],
      calendar: { templateId, only: true, read: () => ({ events, complete }) },
    });
    const scheduler = makeScheduler();
    harness.clock.advanceMs(60 * 60_000);
    const occurrenceStart = harness.clock.now();
    expect(scheduler.tick(harness.actor).produced).toBe(0);
    expect(harness.store.read((tx) => tx.listAutomationOccurrences(10))).toEqual([]);

    complete = true;
    harness.clock.advanceMs(60_000);
    expect(scheduler.tick(harness.actor).produced).toBe(1);
    expect(harness.store.read((tx) => tx.listAutomationOccurrences(10))).toMatchObject([
      { occurrence_start: occurrenceStart, status: "produced", suggestion_count: 1 },
    ]);
    harness.reopen();
    const restarted = makeScheduler();
    expect(restarted.tick(harness.actor)).toMatchObject({ produced: 0, already_recorded: 1 });
    expect(restarted.listSuggestions(harness.actor)).toMatchObject([
      { kind: "calendar_upcoming", subject_id: "calendar-recovered" },
    ]);
    expect(harness.store.read((tx) => tx.listDeliveries(10))).toEqual([]);
    assertNoCanary(harness);
  });

  it("先安排临近日程，忽略后同一时间窗的后续日程仍可安排", () => {
    const harness = setup();
    const { templateId } = TEST_SCHEDULER_PROFILE;
    registerPolicy(harness, templateId);
    const event = {
      title: `${CANARY} 合成日程`,
      start: "2026-11-14T09:00:00.000Z",
      end: "2026-11-14T09:30:00.000Z",
      start_ms: Date.parse("2026-11-14T09:00:00.000Z"),
      all_day: false,
      time_bucket: "today" as const,
    };
    const calendar = {
      templateId,
      read: () => ({ events: new Map([
        ["calendar-second", {
          ...event, start: "2026-11-14T12:00:00.000Z", end: "2026-11-14T12:30:00.000Z",
          start_ms: Date.parse("2026-11-14T12:00:00.000Z"),
        }],
        ["calendar-first", event],
      ]), complete: true }),
    };
    const createScheduler = () => new SchedulerService({
      deps: harness.deps,
      inbox: harness.services.inbox,
      profiles: [TEST_SCHEDULER_PROFILE],
      calendar,
      maxCandidatesPerKind: 1,
    });
    const hour = 60 * 60 * 1000;
    let scheduler = createScheduler();
    harness.clock.advanceMs(hour);
    expect(scheduler.tick(harness.actor).produced).toBe(1);
    const [first] = scheduler.listSuggestions(harness.actor);
    if (first === undefined) throw new Error("calendar suggestion missing");
    expect(first.subject_id).toBe("calendar-first");
    scheduler.dismiss(harness.actor, {
      suggestion_id: first.suggestion_id,
      expected_revision: first.revision,
    });

    harness.reopen();
    scheduler = createScheduler();
    harness.clock.advanceMs(hour);
    expect(scheduler.tick(harness.actor).produced).toBe(1);
    const suggestions = scheduler.listSuggestions(harness.actor);
    expect(suggestions.map(({ subject_id, status }) => [subject_id, status])).toEqual([
      ["calendar-second", "proposed"],
      ["calendar-first", "dismissed"],
    ]);
    expect(harness.store.read((tx) => tx.listDeliveries(10))).toHaveLength(0);
    assertNoCanary(harness);
  });

  it("未来 14 天内的日程超过普通保留期后仍可处理原提案", () => {
    const harness = setup();
    const { templateId } = TEST_SCHEDULER_PROFILE;
    registerPolicy(harness, templateId);
    const events = new Map([["calendar-future", {
      title: `${CANARY} 合成远期日程`,
      start: "2026-11-26T09:00:00.000Z",
      end: "2026-11-26T09:30:00.000Z",
      start_ms: Date.parse("2026-11-26T09:00:00.000Z"),
      all_day: false,
      time_bucket: "later" as const,
    }]]);
    const scheduler = new SchedulerService({
      deps: harness.deps,
      inbox: harness.services.inbox,
      profiles: [TEST_SCHEDULER_PROFILE],
      calendar: { templateId, read: () => ({ events, complete: true }) },
    });
    harness.clock.advanceMs(60 * 60_000);
    expect(scheduler.tick(harness.actor).produced).toBe(1);
    const [original] = scheduler.listSuggestions(harness.actor);

    harness.clock.advanceMs(8 * 24 * 60 * 60_000);
    expect(scheduler.tick(harness.actor)).toMatchObject({ expired: 0, produced: 0 });
    expect(scheduler.listSuggestions(harness.actor)).toEqual([original]);

    events.clear();
    expect(scheduler.tick(harness.actor).expired).toBe(1);
    expect(scheduler.listSuggestions(harness.actor)).toMatchObject([{ status: "expired" }]);
  });

  it("稍后到期后原地重开；忽略后同一对象版本不再提出", () => {
    const harness = setup();
    registerPolicy(harness);
    seedNeedsReview(harness, `${CANARY} 合成收集项`);

    harness.clock.advanceMs(60 * 60 * 1000);
    harness.scheduler.tick(harness.actor);
    const [suggestion] = harness.scheduler.listSuggestions(harness.actor);
    if (suggestion === undefined) {
      throw new Error("suggestion missing");
    }

    const snoozed = harness.scheduler.snooze(harness.actor, {
      suggestion_id: suggestion.suggestion_id,
      expected_revision: suggestion.revision,
      until: new Date(Date.parse(START) + 2 * 60 * 60 * 1000).toISOString(),
    });
    expect(snoozed.status).toBe("snoozed");
    expect(snoozed.revision).toBe(2);

    harness.clock.advanceMs(2 * 60 * 60 * 1000);
    const reopenedSummary = harness.scheduler.tick(harness.actor);
    expect(reopenedSummary.produced).toBe(1);
    const [reopened] = harness.scheduler.listSuggestions(harness.actor);
    if (reopened === undefined) {
      throw new Error("reopened suggestion missing");
    }
    expect(reopened.suggestion_id).toBe(suggestion.suggestion_id);
    expect(reopened.status).toBe("proposed");
    expect(reopened.revision).toBe(3);

    const dismissed = harness.scheduler.dismiss(harness.actor, {
      suggestion_id: reopened.suggestion_id,
      expected_revision: reopened.revision,
    });
    expect(dismissed.status).toBe("dismissed");

    harness.clock.advanceMs(60 * 60 * 1000);
    const afterDismiss = harness.scheduler.tick(harness.actor);
    expect(afterDismiss.produced).toBe(0);
    expect(harness.scheduler.listSuggestions(harness.actor)[0]?.status).toBe(
      "dismissed",
    );
    assertNoCanary(harness);
  });

  it("对象 revision 变化后允许重新提出", () => {
    const harness = setup();
    registerPolicy(harness);
    seedDueCommitment(harness, `${CANARY} 合成报告`);

    harness.clock.advanceMs(60 * 60 * 1000);
    harness.scheduler.tick(harness.actor);
    const [commitment] = harness.store.read((tx) => tx.listCommitments());
    if (commitment === undefined) {
      throw new Error("commitment missing");
    }
    harness.services.commitments.update(harness.actor, {
      commitment_id: commitment.commitment_id,
      expected_revision: commitment.revision,
      title: `${CANARY} 合成报告（修订）`,
    });

    harness.clock.advanceMs(60 * 60 * 1000);
    const summary = harness.scheduler.tick(harness.actor);
    expect(summary.produced).toBe(1);
    expect(harness.scheduler.listSuggestions(harness.actor)).toHaveLength(2);
  });

  it("错误的 revision 被拒绝且不改变状态", () => {
    const harness = setup();
    registerPolicy(harness);
    seedNeedsReview(harness, `${CANARY} 合成收集项`);
    harness.clock.advanceMs(60 * 60 * 1000);
    harness.scheduler.tick(harness.actor);
    const [suggestion] = harness.scheduler.listSuggestions(harness.actor);
    if (suggestion === undefined) {
      throw new Error("suggestion missing");
    }
    expectCode(
      () =>
        harness.scheduler.snooze(harness.actor, {
          suggestion_id: suggestion.suggestion_id,
          expected_revision: suggestion.revision + 1,
          until: "2026-11-14T03:00:00.000Z",
        }),
      "revision_conflict",
    );
    expect(
      harness.scheduler.listSuggestions(harness.actor)[0]?.status,
    ).toBe("proposed");
  });
});

describe("建议过期", () => {
  it("大量同类事务时保留仍有效的旧建议，来源取消后才过期", () => {
    const harness = setup({ maxCandidatesPerKind: 1 });
    registerPolicy(harness);
    seedDueCommitment(harness, `${CANARY} 合成报告`);
    const hour = 60 * 60 * 1000;
    harness.clock.advanceMs(hour);
    expect(harness.scheduler.tick(harness.actor).produced).toBe(1);
    const [suggestion] = harness.scheduler.listSuggestions(harness.actor);
    const [source] = harness.store.read((tx) => tx.listCommitments());
    if (suggestion === undefined || source === undefined) throw new Error("suggestion or source missing");

    const earlier = new Date(Date.parse(source.created_at) - 1).toISOString();
    harness.store.transaction((tx) => {
      for (let index = 0; index < 1_000; index += 1) {
        tx.insertCommitment({
          ...source,
          commitment_id: makeCommitmentId(harness.deps.ids.next("commitment")),
          created_at: earlier,
        });
      }
    });
    harness.reopen();
    harness.clock.advanceMs(hour);
    expect(harness.scheduler.tick(harness.actor).expired).toBe(0);
    expect(harness.store.read((tx) => tx.findSuggestion(suggestion.suggestion_id))).toEqual(suggestion);

    harness.services.commitments.cancel(harness.actor, {
      commitment_id: source.commitment_id,
      expected_revision: source.revision,
    });
    harness.clock.advanceMs(hour);
    expect(harness.scheduler.tick(harness.actor).expired).toBe(1);
    expect(harness.store.read((tx) => tx.findSuggestion(suggestion.suggestion_id))).toMatchObject({
      status: "expired",
      revision: suggestion.revision + 1,
    });
    assertNoCanary(harness);
  });

  it("对象仍有效时过期扫描不误杀（含截止窗口外但未逾期）", () => {
    const harness = setup();
    registerPolicy(harness);
    seedDueCommitment(harness, `${CANARY} 合成报告`);
    seedNeedsReview(harness, `${CANARY} 收集项`);
    harness.clock.advanceMs(60 * 60 * 1000);
    harness.scheduler.tick(harness.actor);
    expect(harness.scheduler.listSuggestions(harness.actor)).toHaveLength(2);

    harness.clock.advanceMs(60 * 60 * 1000);
    const summary = harness.scheduler.tick(harness.actor);
    expect(summary.expired).toBe(0);
    expect(
      harness.scheduler
        .listSuggestions(harness.actor)
        .every((item) => item.status === "proposed"),
    ).toBe(true);
  });

  it("对象失效后建议过期，不再占用待处理计数且不产生通知", () => {
    const harness = setup();
    registerPolicy(harness);
    seedDueCommitment(harness, `${CANARY} 合成报告`);
    harness.clock.advanceMs(60 * 60 * 1000);
    harness.scheduler.tick(harness.actor);
    const deliveriesBefore = harness.store.read((tx) => tx.countDeliveries());

    const [commitment] = harness.store.read((tx) => tx.listCommitments());
    if (commitment === undefined) {
      throw new Error("commitment missing");
    }
    harness.services.commitments.cancel(harness.actor, {
      commitment_id: commitment.commitment_id,
      expected_revision: commitment.revision,
    });

    harness.clock.advanceMs(60 * 60 * 1000);
    const summary = harness.scheduler.tick(harness.actor);
    expect(summary.expired).toBe(1);
    const [suggestion] = harness.scheduler.listSuggestions(harness.actor);
    expect(suggestion?.status).toBe("expired");
    expect(harness.store.read((tx) => tx.countDeliveries())).toBe(deliveriesBefore);
    assertNoCanary(harness);
  });

  it("已忽略/已接受是终态，过期扫描不改写", () => {
    const harness = setup();
    registerPolicy(harness);
    seedNeedsReview(harness, `${CANARY} 收集项一`);
    seedNeedsReview(harness, `${CANARY} 收集项二`);
    harness.clock.advanceMs(60 * 60 * 1000);
    harness.scheduler.tick(harness.actor);
    const suggestions = harness.scheduler.listSuggestions(harness.actor);
    const first = suggestions[0];
    const second = suggestions[1];
    if (first === undefined || second === undefined) {
      throw new Error("suggestions missing");
    }
    harness.scheduler.dismiss(harness.actor, {
      suggestion_id: first.suggestion_id,
      expected_revision: first.revision,
    });
    harness.scheduler.accept(harness.actor, {
      suggestion_id: second.suggestion_id,
      expected_revision: second.revision,
    });

    // 令两个被引用收集项都不再是 received/needs_review。
    for (const item of harness.store.read((tx) => tx.listInboxItems())) {
      if (item.state === "received") {
        harness.services.inbox.triage(harness.actor, {
          inbox_item_id: item.inbox_item_id,
          expected_revision: item.revision,
        });
      }
    }

    harness.clock.advanceMs(60 * 60 * 1000);
    harness.scheduler.tick(harness.actor);
    const byId = new Map(
      harness.scheduler
        .listSuggestions(harness.actor)
        .map((item) => [item.suggestion_id, item.status]),
    );
    expect(byId.get(first.suggestion_id)).toBe("dismissed");
    expect(byId.get(second.suggestion_id)).toBe("accepted");
  });

  it("超过保留期的建议标记 expired，且不会在同一轮重新提出", () => {
    const harness = setup({ suggestionTtlMs: 60_000 });
    registerPolicy(harness);
    seedNeedsReview(harness, `${CANARY} 收集项`);
    harness.clock.advanceMs(60 * 60 * 1000);
    harness.scheduler.tick(harness.actor);

    harness.clock.advanceMs(2 * 60 * 1000);
    const summary = harness.scheduler.tick(harness.actor);
    expect(summary.expired).toBe(1);
    expect(summary.produced).toBe(0);
    expect(harness.scheduler.listSuggestions(harness.actor)).toHaveLength(1);
    expect(harness.scheduler.listSuggestions(harness.actor)[0]?.status).toBe(
      "expired",
    );
  });

  it("对象版本变化时旧建议过期，新版本产生新建议", () => {
    const harness = setup();
    registerPolicy(harness);
    seedDueCommitment(harness, `${CANARY} 合成报告`);
    harness.clock.advanceMs(60 * 60 * 1000);
    harness.scheduler.tick(harness.actor);
    const [commitment] = harness.store.read((tx) => tx.listCommitments());
    if (commitment === undefined) {
      throw new Error("commitment missing");
    }
    harness.services.commitments.update(harness.actor, {
      commitment_id: commitment.commitment_id,
      expected_revision: commitment.revision,
      title: `${CANARY} 合成报告（修订）`,
    });

    harness.clock.advanceMs(60 * 60 * 1000);
    const summary = harness.scheduler.tick(harness.actor);
    expect(summary.expired).toBe(1);
    expect(summary.produced).toBe(1);
    const statuses = harness.scheduler
      .listSuggestions(harness.actor)
      .map((item) => item.status)
      .sort();
    expect(statuses).toEqual(["expired", "proposed"]);
  });
});

describe("接受建议", () => {
  it("经正常受理创建 system 来源收集项，重复接受幂等且不重复生成", () => {
    const harness = setup();
    registerPolicy(harness);
    seedDueCommitment(harness, `${CANARY} 合成报告`);

    harness.clock.advanceMs(60 * 60 * 1000);
    harness.scheduler.tick(harness.actor);
    const [suggestion] = harness.scheduler.listSuggestions(harness.actor);
    if (suggestion === undefined) {
      throw new Error("suggestion missing");
    }
    const deliveriesBefore = harness.store.read((tx) => tx.countDeliveries());

    const acceptance = harness.scheduler.accept(harness.actor, {
      suggestion_id: suggestion.suggestion_id,
      expected_revision: suggestion.revision,
    });
    expect(acceptance.suggestion.status).toBe("accepted");
    expect(acceptance.suggestion.revision).toBe(suggestion.revision + 1);

    const item = harness.store.read((tx) =>
      tx.findInboxItem(acceptance.inbox_item_id),
    );
    expect(item?.state).toBe("received");
    expect(item?.source.source_kind).toBe("system");
    expect(item?.source_trust).toBe("host_verified");
    const content = harness.store.read((tx) =>
      tx.getObject(item!.content_ref).content,
    );
    expect(content).toContain(`${CANARY} 合成报告`);
    expect(item?.source.source_id).toBe(
      `suggestion:${suggestion.suggestion_id}`,
    );

    const again = harness.scheduler.accept(harness.actor, {
      suggestion_id: suggestion.suggestion_id,
      expected_revision: acceptance.suggestion.revision,
    });
    expect(again.inbox_item_id).toBe(acceptance.inbox_item_id);
    expect(harness.store.read((tx) => tx.countInboxItems())).toBe(2);
    expect(harness.store.read((tx) => tx.countDeliveries())).toBe(deliveriesBefore);
    expect(harness.connector.sent).toHaveLength(0);

    harness.clock.advanceMs(60 * 60 * 1000);
    harness.scheduler.tick(harness.actor);
    const suggestions = harness.scheduler.listSuggestions(harness.actor);
    expect(
      suggestions.filter((item) => item.status === "accepted"),
    ).toHaveLength(1);
    expect(
      suggestions.some((item) => item.status === "proposed"),
    ).toBe(true);
    assertNoCanary(harness);
  });

  it("停止使用后旧建议不读取正文或受理，仍有效的收集项建议可接受", () => {
    const h = setup();
    registerPolicy(h);
    const stopped = h.services.inbox.capturePrivate(h.actor, {
      request_id: nextRequestId(),
      content: `${CANARY} 停止使用`,
    });
    const live = h.services.inbox.capturePrivate(h.actor, {
      request_id: nextRequestId(),
      content: "合成有效收集项建议",
    });
    h.clock.advanceMs(60 * 60 * 1000);
    h.scheduler.tick(h.actor);
    const suggestions = h.scheduler.listSuggestions(h.actor);
    const stale = suggestions.find((item) => item.subject_id === stopped.inbox_item_id);
    const valid = suggestions.find((item) => item.subject_id === live.inbox_item_id);
    if (stale === undefined || valid === undefined) {
      throw new Error("inbox suggestions missing");
    }
    h.services.forget.forget(h.actor, {
      target_kind: "inbox_item",
      target_id: stopped.inbox_item_id,
      expected_revision: stopped.revision,
      mode: "stop_use",
    });

    const prototype = h.store.read((tx) => Object.getPrototypeOf(tx) as DomainTransaction);
    const getObject = vi.spyOn(prototype, "getObject");
    try {
      expectCode(() => h.scheduler.accept(h.actor, {
        suggestion_id: stale.suggestion_id,
        expected_revision: stale.revision,
      }), "precondition_failed");
      expect(getObject).not.toHaveBeenCalled();
      expect(h.store.read((tx) => tx.countInboxItems())).toBe(2);
      expect(h.store.read((tx) => tx.findCaptureRequest(`suggestion-accept-${stale.suggestion_id}`)))
        .toBeUndefined();
      expect(h.store.read((tx) => tx.findSuggestion(stale.suggestion_id)?.status)).toBe("proposed");

      const accepted = h.scheduler.accept(h.actor, {
        suggestion_id: valid.suggestion_id,
        expected_revision: valid.revision,
      });
      expect(accepted.suggestion.status).toBe("accepted");
      expect(getObject.mock.calls).toEqual([[live.content_ref]]);
      expect(h.store.read((tx) => tx.countInboxItems())).toBe(3);
    } finally {
      getObject.mockRestore();
    }
  });

  it("旧建议不能从已更新的收集项复制新版本正文", () => {
    const h = setup();
    registerPolicy(h);
    const capture = (revision: number) => h.services.inbox.captureExternal(h.actor, {
      request_id: nextRequestId(),
      account_id: "synthetic-account",
      source_id: "synthetic-versioned-inbox",
      source_kind: "email",
      content_revision: revision,
      content: `${CANARY} v${revision}`,
    });
    const source = capture(1);
    h.clock.advanceMs(60 * 60 * 1000);
    h.scheduler.tick(h.actor);
    const [suggestion] = h.scheduler.listSuggestions(h.actor);
    if (suggestion === undefined) {
      throw new Error("suggestion missing");
    }
    expect(suggestion.subject_id).toBe(source.inbox_item_id);
    expect(capture(2).inbox_item_id).toBe(source.inbox_item_id);

    const prototype = h.store.read((tx) => Object.getPrototypeOf(tx) as DomainTransaction);
    const getObject = vi.spyOn(prototype, "getObject");
    try {
      expectCode(() => h.scheduler.accept(h.actor, {
        suggestion_id: suggestion.suggestion_id,
        expected_revision: suggestion.revision,
      }), "revision_conflict");
      expect(getObject).not.toHaveBeenCalled();
      expect(h.store.read((tx) => tx.countInboxItems())).toBe(1);
    } finally {
      getObject.mockRestore();
    }
  });

  it("保存接受状态失败时回滚新收集项、正文与受理记录", () => {
    const h = setup();
    registerPolicy(h);
    seedNeedsReview(h, `${CANARY} 合成收集项`);
    h.clock.advanceMs(60 * 60 * 1000);
    h.scheduler.tick(h.actor);
    const [suggestion] = h.scheduler.listSuggestions(h.actor);
    if (suggestion === undefined) {
      throw new Error("suggestion missing");
    }
    const input = { suggestion_id: suggestion.suggestion_id, expected_revision: suggestion.revision };
    const prototype = h.store.read((tx) => Object.getPrototypeOf(tx) as DomainTransaction);
    const update = vi.spyOn(prototype, "updateSuggestion").mockImplementationOnce(() => {
      throw new Error("synthetic suggestion update failure");
    });
    try {
      expectCode(() => h.scheduler.accept(h.actor, input), "internal_error");
      expect(h.store.read((tx) => ({
        inbox: tx.countInboxItems(),
        objects: tx.countObjects(),
        request: tx.findCaptureRequest(`suggestion-accept-${suggestion.suggestion_id}`),
        status: tx.findSuggestion(suggestion.suggestion_id)?.status,
      }))).toEqual({ inbox: 1, objects: 1, request: undefined, status: "proposed" });
    } finally {
      update.mockRestore();
    }
    expect(h.scheduler.accept(h.actor, input).suggestion.status).toBe("accepted");
    expect(h.store.read((tx) => tx.countInboxItems())).toBe(2);
  });

  it("已忽略的建议不能接受；错误 revision 被拒绝且不创建收集项", () => {
    const harness = setup();
    registerPolicy(harness);
    seedNeedsReview(harness, `${CANARY} 合成收集项`);
    harness.clock.advanceMs(60 * 60 * 1000);
    harness.scheduler.tick(harness.actor);

    const [suggestion] = harness.scheduler.listSuggestions(harness.actor);
    if (suggestion === undefined) {
      throw new Error("suggestion missing");
    }
    expectCode(
      () =>
        harness.scheduler.accept(harness.actor, {
          suggestion_id: suggestion.suggestion_id,
          expected_revision: suggestion.revision + 1,
        }),
      "revision_conflict",
    );
    expect(harness.store.read((tx) => tx.countInboxItems())).toBe(1);

    harness.scheduler.dismiss(harness.actor, {
      suggestion_id: suggestion.suggestion_id,
      expected_revision: suggestion.revision,
    });
    expectCode(
      () =>
        harness.scheduler.accept(harness.actor, {
          suggestion_id: suggestion.suggestion_id,
          expected_revision: suggestion.revision + 1,
        }),
      "precondition_failed",
    );
    expect(harness.store.read((tx) => tx.countInboxItems())).toBe(1);
  });

  it("关联对象不可用时失败关闭，不凭空生成受理内容", () => {
    const harness = setup();
    registerPolicy(harness);
    seedNeedsReview(harness, `${CANARY} 合成收集项`);
    harness.clock.advanceMs(60 * 60 * 1000);
    harness.scheduler.tick(harness.actor);
    const [suggestion] = harness.scheduler.listSuggestions(harness.actor);
    if (suggestion === undefined) {
      throw new Error("suggestion missing");
    }
    harness.store.transaction((tx) => {
      tx.deleteInboxItem(
        suggestion.subject_id as unknown as Parameters<typeof tx.deleteInboxItem>[0],
      );
    });
    expectCode(
      () =>
        harness.scheduler.accept(harness.actor, {
          suggestion_id: suggestion.suggestion_id,
          expected_revision: suggestion.revision,
        }),
      "precondition_failed",
    );
    expect(harness.store.read((tx) => tx.countInboxItems())).toBe(0);
  });
});

describe("策略级调度配置", () => {
  const BASE_SCHEDULE = {
    cadence_ms: 60 * 60 * 1000,
    lookahead_ms: 24 * 60 * 60 * 1000,
    waiting_follow_up_ms: 24 * 60 * 60 * 1000,
    misfire_grace_ms: 15 * 60 * 1000,
    daily_suggestion_budget: 1,
  };

  it("策略级静默与预算覆盖宿主 profile，重启后保留", () => {
    const harness = setup();
    new AutomationService(harness.deps).register(harness.actor, {
      template_id: "synthetic_watch",
      account_ids: [],
      schedule: {
        ...BASE_SCHEDULE,
        quiet_hours: {
          start_minute: 0,
          end_minute: 1_439,
          time_zone: "UTC",
        },
      },
    });
    seedNeedsReview(harness, `${CANARY} 合成收集项`);

    harness.clock.advanceMs(60 * 60 * 1000);
    const quiet = harness.scheduler.tick(harness.actor);
    expect(quiet.quiet).toBe(1);
    expect(quiet.produced).toBe(0);

    harness.reopen();
    const policy = harness.store.read(
      (tx) => tx.listAutomationPolicies()[0],
    );
    expect(policy?.schedule?.daily_suggestion_budget).toBe(1);
    expect(policy?.schedule?.quiet_hours?.time_zone).toBe("UTC");
    expect(policy?.schedule?.cadence_ms).toBe(60 * 60 * 1000);
  });

  it("策略级每日预算限制产出，未配置时回退宿主 profile", () => {
    const harness = setup();
    new AutomationService(harness.deps).register(harness.actor, {
      template_id: "synthetic_watch",
      account_ids: [],
      schedule: BASE_SCHEDULE,
    });
    seedNeedsReview(harness, `${CANARY} 收集项一`);
    seedNeedsReview(harness, `${CANARY} 收集项二`);

    harness.clock.advanceMs(2 * 60 * 60 * 1000);
    const summary = harness.scheduler.tick(harness.actor);
    expect(summary.budget).toBe(1);
    expect(summary.produced).toBe(2);

    const other = setup();
    registerPolicy(other);
    const fallback = other.store.read((tx) => tx.listAutomationPolicies()[0]);
    expect(fallback?.schedule).toBeUndefined();
  });

  it("非法策略 schedule 在登记时拒绝，不写入策略", () => {
    const harness = setup();
    const automations = new AutomationService(harness.deps);
    for (const schedule of [
      { ...BASE_SCHEDULE, cadence_ms: 1 },
      { ...BASE_SCHEDULE, daily_suggestion_budget: 0 },
      { ...BASE_SCHEDULE, quiet_hours: { start_minute: 0, end_minute: 0, time_zone: "Mars/Base" } },
      { ...BASE_SCHEDULE, quiet_hours: { start_minute: 1_440, end_minute: 60, time_zone: "UTC" } },
    ]) {
      expectCode(
        () =>
          automations.register(harness.actor, {
            template_id: "synthetic_watch",
            account_ids: [],
            schedule,
          }),
        "invalid_request",
      );
    }
    expect(harness.store.read((tx) => tx.countAutomationPolicies())).toBe(0);
  });
});

describe("按策略通知模式", () => {
  const SCHEDULE = {
    cadence_ms: 60 * 60 * 1000,
    lookahead_ms: 24 * 60 * 60 * 1000,
    waiting_follow_up_ms: 24 * 60 * 60 * 1000,
    misfire_grace_ms: 15 * 60 * 1000,
    daily_suggestion_budget: 6,
  };

  it("digest 模式每天最多一条摘要通知", () => {
    const harness = setup();
    new AutomationService(harness.deps).register(harness.actor, {
      template_id: "synthetic_watch",
      account_ids: [],
      schedule: { ...SCHEDULE, notification: { mode: "digest" } },
    });
    seedNeedsReview(harness, `${CANARY} 收集项`);
    harness.clock.advanceMs(60 * 60 * 1000);
    harness.scheduler.tick(harness.actor);

    const deliveries = harness.store.read((tx) => tx.listDeliveries(10));
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0]?.template_id).toBe("suggestion_digest");
    expect(deliveries[0]?.safe_args).toMatchObject({
      open_count: 1,
      inbox_count: 1,
      deadline_count: 0,
      action_count: 0,
      account_count: 0,
    });
    expect(deliveries[0]?.safe_args).not.toHaveProperty("suggestion_ref");
    expect(JSON.stringify(deliveries[0]?.safe_args)).not.toContain(CANARY);

    harness.scheduler.tick(harness.actor);
    expect(harness.store.read((tx) => tx.listDeliveries(10))).toHaveLength(1);
    assertNoCanary(harness);
  });

  it("摘要按策略 IANA 时区换日，而不是固定 UTC 日", () => {
    const harness = setup();
    new AutomationService(harness.deps).register(harness.actor, {
      template_id: "synthetic_watch",
      account_ids: [],
      schedule: {
        ...SCHEDULE,
        notification: { mode: "digest", time_zone: "Asia/Shanghai" },
      },
    });
    seedNeedsReview(harness, `${CANARY} 收集项一`);

    // 2026-11-14T23:00Z = 上海 11-15 07:00
    harness.clock.advanceMs(23 * 60 * 60 * 1000);
    harness.scheduler.tick(harness.actor);
    let deliveries = harness.store.read((tx) => tx.listDeliveries(10));
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0]?.source_id).toContain("2026-11-15");

    // UTC 已换日、但上海仍是 11-15：新建议不产生第二条摘要
    seedNeedsReview(harness, `${CANARY} 收集项二`);
    harness.clock.advanceMs(2 * 60 * 60 * 1000);
    harness.scheduler.tick(harness.actor);
    deliveries = harness.store.read((tx) => tx.listDeliveries(10));
    expect(deliveries).toHaveLength(1);

    // 进入上海 11-18 后再次产生摘要
    harness.clock.advanceMs(64 * 60 * 60 * 1000);
    seedNeedsReview(harness, `${CANARY} 收集项三`);
    harness.scheduler.tick(harness.actor);
    deliveries = harness.store.read((tx) => tx.listDeliveries(10));
    expect(deliveries).toHaveLength(2);
    expect(
      deliveries.some((item) => item.source_id.includes("2026-11-18")),
    ).toBe(true);
  });

  it("非法摘要时区在登记时拒绝", () => {
    const harness = setup();
    expectCode(
      () =>
        new AutomationService(harness.deps).register(harness.actor, {
          template_id: "synthetic_watch",
          account_ids: [],
          schedule: {
            ...SCHEDULE,
            notification: { mode: "digest", time_zone: "Mars/Base" },
          },
        }),
      "invalid_request",
    );
  });

  it("off 模式不产生通知但建议仍可见", () => {
    const harness = setup();
    new AutomationService(harness.deps).register(harness.actor, {
      template_id: "synthetic_watch",
      account_ids: [],
      schedule: { ...SCHEDULE, notification: { mode: "off" } },
    });
    seedNeedsReview(harness, `${CANARY} 收集项`);
    harness.clock.advanceMs(60 * 60 * 1000);
    harness.scheduler.tick(harness.actor);

    expect(harness.store.read((tx) => tx.countDeliveries())).toBe(0);
    expect(harness.scheduler.listSuggestions(harness.actor)).toHaveLength(1);
  });

  it("非法通知模式在登记时拒绝", () => {
    const harness = setup();
    expectCode(
      () =>
        new AutomationService(harness.deps).register(harness.actor, {
          template_id: "synthetic_watch",
          account_ids: [],
          schedule: {
            ...SCHEDULE,
            notification: { mode: "eager" },
          },
        }),
      "invalid_request",
    );
    expect(harness.store.read((tx) => tx.countAutomationPolicies())).toBe(0);
  });
});

describe("候选生成", () => {
  it("只读地识别截止、等待与行动待核对", () => {
    const now = "2026-11-14T00:00:00.000Z";
    const profile = TEST_SCHEDULER_PROFILE;
    const dueCommitment = {
      commitment_id: "commitment_000001",
      revision: 2,
      state: "confirmed",
      due_at: "2026-11-14T04:00:00.000Z",
      updated_at: "2026-11-13T00:00:00.000Z",
    };
    const waitingCommitment = {
      commitment_id: "commitment_000002",
      revision: 1,
      state: "waiting",
      updated_at: "2026-11-12T00:00:00.000Z",
    };
    const unknownPlan = {
      plan_id: "plan_000001",
      revision: 3,
      execution_state: "unknown",
    };
    const mismatchPlan = {
      plan_id: "plan_000002",
      revision: 1,
      execution_state: "succeeded",
    };
    const cleanPlan = {
      plan_id: "plan_000003",
      revision: 1,
      execution_state: "succeeded",
    };
    const candidates = buildSuggestionCandidates({
      now,
      profile,
      maxPerKind: 10,
      commitments: [dueCommitment, waitingCommitment] as never,
      inbox: [
        {
          inbox_item_id: "inbox_000001",
          revision: 4,
          state: "needs_review",
        },
      ] as never,
      plans: [unknownPlan, mismatchPlan, cleanPlan] as unknown as ActionPlan[],
      receipts: [
        undefined,
        { verification: "mismatch" } as ActionReceipt,
        { verification: "verified" } as ActionReceipt,
      ],
      accounts: [
        { account_id: "account_paused", revision: 2, state: "paused" },
        { account_id: "account_active", revision: 1, state: "active" },
      ] as never,
    });
    expect(candidates).toEqual([
      {
        kind: "deadline_due",
        subject_kind: "commitment",
        subject_id: "commitment_000001",
        subject_revision: 2,
      },
      {
        kind: "waiting_followup",
        subject_kind: "commitment",
        subject_id: "commitment_000002",
        subject_revision: 1,
      },
      {
        kind: "action_attention",
        subject_kind: "action_plan",
        subject_id: "plan_000001",
        subject_revision: 3,
      },
      {
        kind: "action_attention",
        subject_kind: "action_plan",
        subject_id: "plan_000002",
        subject_revision: 1,
      },
      {
        kind: "account_health",
        subject_kind: "account",
        subject_id: "account_paused",
        subject_revision: 2,
      },
      {
        kind: "inbox_review",
        subject_kind: "inbox_item",
        subject_id: "inbox_000001",
        subject_revision: 4,
      },
    ]);
    expect(
      candidates.some((candidate) => candidate.subject_id === "plan_000003"),
    ).toBe(false);
  });

  it("构造参数非法时拒绝启动", () => {
    const harness = setup();
    expectCode(
      () =>
        new SchedulerService({
          deps: harness.deps,
          inbox: harness.services.inbox,
          profiles: [{ ...TEST_SCHEDULER_PROFILE, cadenceMs: 1 }],
        }),
      "invalid_request",
    );
  });
});
