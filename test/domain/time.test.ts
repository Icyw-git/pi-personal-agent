import { describe, expect, it } from "vitest";
import { parseDueText, zonedWallTimeToInstant } from "../../src/domain/time.js";

describe("parseDueText", () => {
  it("把带时区的墙钟时间转换为 UTC instant", () => {
    const result = parseDueText("2026-11-20 09:00", "Asia/Shanghai");
    expect(result).toEqual({
      kind: "confirmed",
      due_at: "2026-11-20T01:00:00.000Z",
      due_timezone: "Asia/Shanghai",
    });
  });

  it("没有时区时不猜测本机时区", () => {
    expect(parseDueText("2026-11-20 09:00", undefined)).toEqual({
      kind: "unconfirmed",
      reason: "timezone_missing",
    });
  });

  it("无效时区不落盘为 confirmed", () => {
    expect(parseDueText("2026-11-20 09:00", "Mars/Olympus")).toEqual({
      kind: "unconfirmed",
      reason: "timezone_invalid",
    });
  });

  it("接受显式 UTC 后缀", () => {
    expect(parseDueText("2026-11-20T09:00:00Z", undefined)).toEqual({
      kind: "confirmed",
      due_at: "2026-11-20T09:00:00.000Z",
      due_timezone: "UTC",
    });
  });

  it("接受显式偏移量", () => {
    expect(parseDueText("2026-11-20T09:00:00+08:00", undefined)).toEqual({
      kind: "confirmed",
      due_at: "2026-11-20T01:00:00.000Z",
      due_timezone: "UTC",
    });
  });

  it("拒绝不存在的日期", () => {
    expect(parseDueText("2026-02-30 10:00", "Asia/Shanghai")).toEqual({
      kind: "unconfirmed",
      reason: "invalid_due",
    });
  });

  it("拒绝 DST 跳变中不存在的墙钟时间", () => {
    expect(parseDueText("2026-03-08 02:30", "America/New_York")).toEqual({
      kind: "unconfirmed",
      reason: "invalid_due",
    });
  });

  it("空值表示没有截止时间", () => {
    expect(parseDueText("   ", "Asia/Shanghai")).toEqual({ kind: "none" });
  });
});

describe("zonedWallTimeToInstant", () => {
  it("对有效墙钟时间做往返校验", () => {
    expect(
      zonedWallTimeToInstant(
        {
          year: 2026,
          month: 7,
          day: 1,
          hour: 12,
          minute: 0,
          second: 0,
          millisecond: 0,
        },
        "Europe/Berlin",
      ),
    ).toBe("2026-07-01T10:00:00.000Z");
  });
});
