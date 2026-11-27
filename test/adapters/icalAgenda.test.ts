import { expect, it } from "vitest";
import { readIcalAgenda } from "../../src/adapters/documents/icalAgenda.js";

function calendar(...events: string[][]): string {
  return ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Pi//Synthetic calendar//EN",
    ...events.flatMap((event) => ["BEGIN:VEVENT", ...event, "END:VEVENT"]), "END:VCALENDAR", ""].join("\r\n");
}

it("keeps all-day dates, includes overnight items and uses the configured timezone for floating times", () => {
  const data = calendar(
    ["UID:overnight", "DTSTART:20261122T152000Z", "DTEND:20261122T163000Z", "SUMMARY:跨日会议"],
    ["UID:all-day", "DTSTART;VALUE=DATE:20261123", "DTEND;VALUE=DATE:20261124", "SUMMARY:全天安排", "DESCRIPTION:PRIVATE-CANARY"],
    ["UID:floating", "DTSTART:20261123T093000", "DTEND:20261123T101500", "SUMMARY:项目评审"],
    ["UID:outside", "DTSTART:20261123T160000Z", "SUMMARY:明天安排"],
  );
  expect(readIcalAgenda(data, { start_date: "2026-11-23", end_date: "2026-11-24", time_zone: "Asia/Shanghai", limit: 10 })).toEqual({
    status: "ok", partial: false, events: [
      { title: "跨日会议", start: "2026-11-22T23:20:00+08:00", end: "2026-11-23T00:30:00+08:00", all_day: false },
      { title: "全天安排", start: "2026-11-23", end: "2026-11-24", all_day: true },
      { title: "项目评审", start: "2026-11-23T09:30:00+08:00", end: "2026-11-23T10:15:00+08:00", all_day: false },
    ],
  });
});

it("applies daylight saving, excluded dates, a moved occurrence and a cancellation without DTSTART", () => {
  const data = calendar(
    ["UID:daily", "DTSTART;TZID=America/New_York:20260306T090000", "DTEND;TZID=America/New_York:20260306T093000",
      "RRULE:FREQ=DAILY;COUNT=5", "EXDATE;TZID=America/New_York:20260307T090000", "SUMMARY:Daily review"],
    ["UID:daily", "RECURRENCE-ID:20260309T130000Z", "DTSTART;TZID=America/New_York:20260311T150000",
      "DTEND;TZID=America/New_York:20260311T153000", "SUMMARY:Moved review"],
    ["UID:daily", "RECURRENCE-ID:20260310T130000Z", "STATUS:CANCELLED"],
  );
  const window = { start_date: "2026-03-06", end_date: "2026-03-12", time_zone: "America/New_York", limit: 10 };
  expect(readIcalAgenda(data, window)).toEqual({ status: "ok", partial: false, events: [
    { title: "Daily review", start: "2026-03-06T09:00:00-05:00", end: "2026-03-06T09:30:00-05:00", all_day: false },
    { title: "Daily review", start: "2026-03-08T09:00:00-04:00", end: "2026-03-08T09:30:00-04:00", all_day: false },
    { title: "Moved review", start: "2026-03-11T15:00:00-04:00", end: "2026-03-11T15:30:00-04:00", all_day: false },
  ] });
  expect(readIcalAgenda(data, { ...window, limit: 1 })).toMatchObject({ status: "ok", partial: true, events: [{ title: "Daily review" }] });
});
