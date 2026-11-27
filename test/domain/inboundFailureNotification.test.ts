/**
 * NEXT-07 切片 5 L0：死信提醒静默/预算纯规则。
 *
 * 只验证确定性时间计算与策略校验：不读时钟、存储或网络，不改变任何
 * 死信事实或通知状态。
 */

import { describe, expect, it } from "vitest";
import { AppError } from "../../src/contracts/errors.js";
import {
  MAX_NOTIFICATION_DEFERRAL_DAYS,
  assertInboundFailureNotificationPolicy,
  planInboundFailureNotification,
  quietHoursEnd,
} from "../../src/domain/inboundFailureNotification.js";

const QUIET = {
  startMinute: 22 * 60,
  endMinute: 7 * 60,
  timeZone: "Asia/Shanghai",
};

const QUIET_SPEC = {
  start_minute: 22 * 60,
  end_minute: 7 * 60,
  time_zone: "Asia/Shanghai",
};

function codeOf(run: () => unknown): string | undefined {
  try {
    run();
    return undefined;
  } catch (error) {
    return error instanceof AppError ? error.code : "not_app_error";
  }
}

describe("NEXT-07 切片 5 死信提醒策略纯规则", () => {
  it("静默时段跨午夜时顺延到本地结束后的第一分钟", () => {
    // 2026-11-15T15:00Z = 上海 23:00，处于 22:00–07:00 静默。
    expect(quietHoursEnd("2026-11-15T15:00:00.000Z", QUIET)).toBe(
      "2026-11-15T23:00:00.000Z",
    );
    // 本地 09:00 不在静默时段。
    expect(quietHoursEnd("2026-11-16T01:00:00.000Z", QUIET)).toBeUndefined();
    // start === end 视为未设置，不产生静默顺延。
    expect(
      quietHoursEnd("2026-11-15T15:00:00.000Z", {
        ...QUIET,
        startMinute: 60,
        endMinute: 60,
      }),
    ).toBeUndefined();
  });

  it("每日预算按 UTC 计划投递日逐日寻找空位", () => {
    const windows: string[] = [];
    const counts: Record<string, number> = {
      "2026-11-16": 2,
      "2026-11-17": 2,
    };
    const plan = planInboundFailureNotification({
      now: "2026-11-16T10:00:00.000Z",
      policy: { daily_budget: 2 },
      countScheduled: (from, to) => {
        windows.push(`${from}..${to}`);
        return counts[from.slice(0, 10)] ?? 0;
      },
    });
    expect(plan).toEqual({
      deferred: true,
      deliver_after: "2026-11-18T00:00:00.000Z",
      reason: "daily_budget",
    });
    expect(windows).toHaveLength(3);

    const immediate = planInboundFailureNotification({
      now: "2026-11-16T10:00:00.000Z",
      policy: { daily_budget: 2 },
      countScheduled: () => 0,
    });
    expect(immediate).toEqual({
      deferred: false,
      deliver_after: "2026-11-16T10:00:00.000Z",
    });
  });

  it("静默结束当日预算已满时继续顺延到下一天", () => {
    const plan = planInboundFailureNotification({
      now: "2026-11-15T15:00:00.000Z",
      policy: { quiet_hours: QUIET_SPEC, daily_budget: 1 },
      countScheduled: (from) =>
        from.startsWith("2026-11-15") ? 1 : 0,
    });
    expect(plan).toEqual({
      deferred: true,
      deliver_after: "2026-11-16T00:00:00.000Z",
      reason: "daily_budget",
    });
  });

  it("预算顺延到次日零点后重查静默，不在静默期投递", () => {
    // 静默 22:00–07:00（上海）。当日预算已满 → 推进到次日 00:00Z，
    // 即上海 08:00，已离开静默期，允许投递。
    const plan = planInboundFailureNotification({
      now: "2026-11-16T10:00:00.000Z",
      policy: { quiet_hours: QUIET_SPEC, daily_budget: 1 },
      countScheduled: (from) => (from.startsWith("2026-11-16") ? 1 : 0),
    });
    expect(plan).toEqual({
      deferred: true,
      deliver_after: "2026-11-17T00:00:00.000Z",
      reason: "daily_budget",
    });

    // 静默 00:00–09:00 UTC：次日零点正处静默内，必须继续顺延到 09:00Z。
    const overnight = planInboundFailureNotification({
      now: "2026-11-16T10:00:00.000Z",
      policy: {
        quiet_hours: {
          start_minute: 0,
          end_minute: 9 * 60,
          time_zone: "UTC",
        },
        daily_budget: 1,
      },
      countScheduled: (from) => (from.startsWith("2026-11-16") ? 1 : 0),
    });
    expect(overnight).toEqual({
      deferred: true,
      deliver_after: "2026-11-17T09:00:00.000Z",
      reason: "quiet_hours",
    });
  });

  it("预算顺延有上限，缺失策略时不顺延", () => {
    expect(MAX_NOTIFICATION_DEFERRAL_DAYS).toBe(30);
    let calls = 0;
    const plan = planInboundFailureNotification({
      now: "2026-11-16T10:00:00.000Z",
      policy: { daily_budget: 1 },
      countScheduled: () => {
        calls += 1;
        return 1;
      },
    });
    expect(calls).toBe(MAX_NOTIFICATION_DEFERRAL_DAYS);
    expect(plan.deferred).toBe(true);
    expect(plan.reason).toBe("daily_budget");

    expect(
      planInboundFailureNotification({
        now: "2026-11-16T10:00:00.000Z",
        countScheduled: () => 99,
      }),
    ).toEqual({
      deferred: false,
      deliver_after: "2026-11-16T10:00:00.000Z",
    });
  });

  it("拒绝越界预算、非法分钟与未知时区", () => {
    expect(codeOf(() => assertInboundFailureNotificationPolicy({}))).toBeUndefined();
    expect(
      codeOf(() =>
        assertInboundFailureNotificationPolicy({
          daily_budget: 1,
          quiet_hours: QUIET_SPEC,
        }),
      ),
    ).toBeUndefined();
    for (const daily_budget of [0, 101, 1.5]) {
      expect(
        codeOf(() => assertInboundFailureNotificationPolicy({ daily_budget })),
      ).toBe("invalid_request");
    }
    expect(
      codeOf(() =>
        assertInboundFailureNotificationPolicy({
          quiet_hours: { ...QUIET_SPEC, start_minute: 1_440 },
        }),
      ),
    ).toBe("invalid_request");
    expect(
      codeOf(() =>
        assertInboundFailureNotificationPolicy({
          quiet_hours: { ...QUIET_SPEC, time_zone: "Mars/Olympus" },
        }),
      ),
    ).toBe("invalid_request");
  });
});
