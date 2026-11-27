/**
 * R10 首切片 L0：调度纯规则。
 *
 * 只覆盖确定性计算：occurrence 窗口、静默时段、UTC 日界、去重键与建议状态机。
 * 不涉及数据库、网络、模型或任何真实账户。
 */

import { describe, expect, it } from "vitest";
import type { Suggestion } from "../../src/contracts/entities.js";
import { AppError } from "../../src/contracts/errors.js";
import {
  makeAutomationId,
  makeSuggestionId,
} from "../../src/contracts/ids.js";
import {
  acceptSuggestion,
  assertSchedulerProfile,
  dismissSuggestion,
  dueOccurrenceStarts,
  isQuietHours,
  minuteOfDay,
  profileForPolicy,
  reopenSuggestionIfDue,
  snoozeSuggestion,
  suggestionDedupeKey,
  utcDayBounds,
  type SchedulerProfile,
} from "../../src/domain/scheduler.js";

const PROFILE: SchedulerProfile = {
  templateId: "synthetic_watch",
  cadenceMs: 60 * 60 * 1000,
  lookaheadMs: 24 * 60 * 60 * 1000,
  waitingFollowUpMs: 24 * 60 * 60 * 1000,
  misfireGraceMs: 15 * 60 * 1000,
  dailySuggestionBudget: 6,
};

const CREATED_AT = "2026-11-14T00:00:00.000Z";

function makeSuggestion(overrides: Partial<Suggestion> = {}): Suggestion {
  return {
    suggestion_id: makeSuggestionId("suggestion_000001"),
    revision: 1,
    policy_id: makeAutomationId("automation_000001"),
    kind: "deadline_due",
    subject_kind: "commitment",
    subject_id: "commitment_000001",
    subject_revision: 1,
    dedupe_key: "deadline_due:commitment:commitment_000001:1",
    status: "proposed",
    proposed_at: CREATED_AT,
    updated_at: CREATED_AT,
    ...overrides,
  };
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

describe("dueOccurrenceStarts", () => {
  it("以创建时间为锚点，不早于第一个周期", () => {
    expect(dueOccurrenceStarts(PROFILE, CREATED_AT, CREATED_AT, 8)).toEqual([]);
    expect(
      dueOccurrenceStarts(PROFILE, CREATED_AT, "2026-11-14T00:59:59.999Z", 8),
    ).toEqual([]);
  });

  it("按升序返回已到期窗口，并只保留最近 maxCount 个", () => {
    const starts = dueOccurrenceStarts(
      PROFILE,
      CREATED_AT,
      "2026-11-14T05:30:00.000Z",
      3,
    );
    expect(starts).toEqual([
      "2026-11-14T03:00:00.000Z",
      "2026-11-14T04:00:00.000Z",
      "2026-11-14T05:00:00.000Z",
    ]);
  });

  it("拒绝非法补跑上限", () => {
    expectCode(
      () => dueOccurrenceStarts(PROFILE, CREATED_AT, CREATED_AT, -1),
      "invalid_request",
    );
  });
});

describe("静默时段", () => {
  it("同起止视为未设置", () => {
    expect(
      isQuietHours("2026-11-14T01:00:00.000Z", {
        startMinute: 60,
        endMinute: 60,
        timeZone: "UTC",
      }),
    ).toBe(false);
  });

  it("使用 IANA 时区判断，而不是本机时区", () => {
    // 01:00Z = 09:00 Asia/Shanghai
    expect(minuteOfDay("2026-11-14T01:00:00.000Z", "Asia/Shanghai")).toBe(540);
    expect(
      isQuietHours("2026-11-14T01:00:00.000Z", {
        startMinute: 0,
        endMinute: 480,
        timeZone: "Asia/Shanghai",
      }),
    ).toBe(false);
    expect(
      isQuietHours("2026-11-14T01:00:00.000Z", {
        startMinute: 480,
        endMinute: 600,
        timeZone: "Asia/Shanghai",
      }),
    ).toBe(true);
  });

  it("支持跨午夜的静默窗口", () => {
    const quiet = {
      startMinute: 22 * 60,
      endMinute: 7 * 60,
      timeZone: "UTC",
    } as const;
    expect(isQuietHours("2026-11-14T23:00:00.000Z", quiet)).toBe(true);
    expect(isQuietHours("2026-11-14T06:59:00.000Z", quiet)).toBe(true);
    expect(isQuietHours("2026-11-14T07:00:00.000Z", quiet)).toBe(false);
    expect(isQuietHours("2026-11-14T12:00:00.000Z", quiet)).toBe(false);
  });

  it("拒绝无效时区与越界分钟", () => {
    expectCode(
      () =>
        assertSchedulerProfile({
          ...PROFILE,
          quietHours: { startMinute: 0, endMinute: 60, timeZone: "Mars/Base" },
        }),
      "invalid_request",
    );
    expectCode(
      () =>
        assertSchedulerProfile({
          ...PROFILE,
          quietHours: { startMinute: 1_440, endMinute: 60, timeZone: "UTC" },
        }),
      "invalid_request",
    );
    expectCode(
      () => assertSchedulerProfile({ ...PROFILE, cadenceMs: 10 }),
      "invalid_request",
    );
  });
});

describe("策略级 profile 合并", () => {
  it("未配置 schedule 时原样使用宿主 profile", () => {
    expect(profileForPolicy(PROFILE, undefined)).toBe(PROFILE);
  });

  it("schedule 全量覆盖宿主 profile；省略 quiet_hours 即无静默", () => {
    const base = {
      ...PROFILE,
      quietHours: { startMinute: 0, endMinute: 60, timeZone: "UTC" },
    } as const;
    const merged = profileForPolicy(base, {
      cadence_ms: 2 * 60 * 60 * 1000,
      lookahead_ms: 1,
      waiting_follow_up_ms: 2,
      misfire_grace_ms: 3,
      daily_suggestion_budget: 2,
    });
    expect(merged.cadenceMs).toBe(2 * 60 * 60 * 1000);
    expect(merged.lookaheadMs).toBe(1);
    expect(merged.waitingFollowUpMs).toBe(2);
    expect(merged.misfireGraceMs).toBe(3);
    expect(merged.dailySuggestionBudget).toBe(2);
    expect(merged.quietHours).toBeUndefined();

    const withQuiet = profileForPolicy(base, {
      cadence_ms: 60 * 60 * 1000,
      lookahead_ms: 0,
      waiting_follow_up_ms: 0,
      misfire_grace_ms: 0,
      daily_suggestion_budget: 1,
      quiet_hours: { start_minute: 60, end_minute: 120, time_zone: "Asia/Shanghai" },
    });
    expect(withQuiet.quietHours).toEqual({
      startMinute: 60,
      endMinute: 120,
      timeZone: "Asia/Shanghai",
    });
  });

  it("非法 schedule 抛出 invalid_request", () => {
    expectCode(
      () =>
        profileForPolicy(PROFILE, {
          cadence_ms: 1,
          lookahead_ms: 0,
          waiting_follow_up_ms: 0,
          misfire_grace_ms: 0,
          daily_suggestion_budget: 1,
        }),
      "invalid_request",
    );
    expectCode(
      () =>
        profileForPolicy(PROFILE, {
          cadence_ms: 60_000,
          lookahead_ms: 0,
          waiting_follow_up_ms: 0,
          misfire_grace_ms: 0,
          daily_suggestion_budget: 1,
          quiet_hours: { start_minute: 0, end_minute: 60, time_zone: "Mars/Base" },
        }),
      "invalid_request",
    );
  });
});

describe("预算边界与去重键", () => {
  it("UTC 日界是半开区间", () => {
    expect(utcDayBounds("2026-11-14T23:30:00.000Z")).toEqual({
      from: "2026-11-14T00:00:00.000Z",
      to: "2026-11-15T00:00:00.000Z",
    });
  });

  it("去重键包含对象 revision，不包含标题或时间", () => {
    const first = suggestionDedupeKey(
      "deadline_due",
      "commitment",
      "commitment_000001",
      1,
    );
    expect(first).toBe("deadline_due:commitment:commitment_000001:1");
    expect(
      suggestionDedupeKey("deadline_due", "commitment", "commitment_000001", 2),
    ).not.toBe(first);
    expectCode(
      () =>
        suggestionDedupeKey(
          "deadline_due",
          "commitment",
          "commitment_000001",
          0,
        ),
      "invalid_request",
    );
  });
});

describe("建议状态机", () => {
  it("稍后绑定 revision 与时间上限", () => {
    const snoozed = snoozeSuggestion(
      makeSuggestion(),
      1,
      "2026-11-14T02:00:00.000Z",
      "2026-11-14T01:00:00.000Z",
    );
    expect(snoozed.status).toBe("snoozed");
    expect(snoozed.snooze_until).toBe("2026-11-14T02:00:00.000Z");
    expect(snoozed.revision).toBe(2);
    expectCode(
      () =>
        snoozeSuggestion(
          makeSuggestion(),
          2,
          "2026-11-14T02:00:00.000Z",
          "2026-11-14T01:00:00.000Z",
        ),
      "revision_conflict",
    );
    expectCode(
      () =>
        snoozeSuggestion(
          makeSuggestion(),
          1,
          "2026-11-14T01:00:00.000Z",
          "2026-11-14T01:00:00.000Z",
        ),
      "invalid_request",
    );
    expectCode(
      () =>
        snoozeSuggestion(
          makeSuggestion(),
          1,
          "2027-01-01T00:00:00.000Z",
          "2026-11-14T01:00:00.000Z",
        ),
      "invalid_request",
    );
  });

  it("到期前不重开，到期后原地重开同一建议", () => {
    const snoozed = makeSuggestion({
      status: "snoozed",
      snooze_until: "2026-11-14T02:00:00.000Z",
      revision: 2,
    });
    expect(reopenSuggestionIfDue(snoozed, "2026-11-14T01:59:00.000Z")).toBeUndefined();
    const reopened = reopenSuggestionIfDue(snoozed, "2026-11-14T02:00:00.000Z");
    expect(reopened?.status).toBe("proposed");
    expect(reopened?.suggestion_id).toBe(snoozed.suggestion_id);
    expect(reopened?.revision).toBe(3);
    expect(reopened?.snooze_until).toBeUndefined();
  });

  it("接受与忽略互斥，accepted 为终态", () => {
    const accepted = acceptSuggestion(
      makeSuggestion(),
      1,
      "2026-11-14T01:00:00.000Z",
    );
    expect(accepted.status).toBe("accepted");
    expect(accepted.revision).toBe(2);
    expectCode(
      () => acceptSuggestion(accepted, 2, "2026-11-14T01:00:00.000Z"),
      "precondition_failed",
    );
    expectCode(
      () => dismissSuggestion(accepted, 2, "2026-11-14T01:00:00.000Z"),
      "precondition_failed",
    );
    expectCode(
      () => acceptSuggestion(makeSuggestion({ status: "dismissed" }), 1, "2026-11-14T01:00:00.000Z"),
      "precondition_failed",
    );
  });

  it("忽略是终态；忽略后不能稍后", () => {
    const dismissed = dismissSuggestion(
      makeSuggestion(),
      1,
      "2026-11-14T01:00:00.000Z",
    );
    expect(dismissed.status).toBe("dismissed");
    expect(dismissed.revision).toBe(2);
    expectCode(
      () =>
        snoozeSuggestion(
          dismissed,
          2,
          "2026-11-14T02:00:00.000Z",
          "2026-11-14T01:00:00.000Z",
        ),
      "precondition_failed",
    );
    expectCode(
      () => dismissSuggestion(dismissed, 2, "2026-11-14T01:00:00.000Z"),
      "precondition_failed",
    );
  });
});
