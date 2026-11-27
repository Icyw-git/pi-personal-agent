import { expect, it } from "vitest";
import { calendarSuggestionWindow, createCalendarSuggestionSource } from "../../src/application/calendarSuggestionSource.js";

it("把 14 天内的 Canvas 日程分到对应日期，并排除达到期限边界的事项", () => {
  const now = "2026-11-25T14:00:00Z";
  const timeZone = "Asia/Shanghai";
  const read = createCalendarSuggestionSource((window) => {
    expect(window).toEqual(calendarSuggestionWindow(now, timeZone, 14));
    const occurrence = (title: string, start: string) => ({
      uid: title, event: { title, start, end: start, all_day: false },
    });
    return { status: "ok", partial: false, events: [
      occurrence("今天", "2026-11-25T15:00:00Z"),
      occurrence("三天内", "2026-11-28T01:00:00Z"),
      occurrence("十四天内", "2026-12-09T13:59:59Z"),
      occurrence("达到边界", "2026-12-09T14:00:00Z"),
    ] };
  }, "canvas", timeZone, 14);
  const snapshot = read(now);
  expect(snapshot.complete).toBe(true);
  expect([...snapshot.events.values()].map(({ title, time_bucket }) => [title, time_bucket])).toEqual([
    ["今天", "today"], ["三天内", "next_3_days"], ["十四天内", "later"],
  ]);
});

it("calculates the start of an all-day event in the calendar time zone", () => {
  const read = createCalendarSuggestionSource(() => ({
    status: "ok", partial: false, events: [
      { uid: "all-day", event: { title: "全天活动", start: "2026-11-26", end: "2026-11-27", all_day: true } },
      { uid: "timed", event: { title: "定时活动", start: "2026-11-25T17:00:00Z", end: "2026-11-25T18:00:00Z", all_day: false } },
    ],
  }), "synthetic", "Asia/Shanghai");
  const [allDay, timed] = [...read("2026-11-25T14:00:00Z").events.values()];
  expect(allDay?.start_ms).toBe(Date.parse("2026-11-25T16:00:00Z"));
  expect(timed?.start_ms).toBe(Date.parse("2026-11-25T17:00:00Z"));
});
