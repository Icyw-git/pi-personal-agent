import { createHash } from "node:crypto";
import { Temporal } from "temporal-polyfill";
import type { DomainTransaction } from "../ports/domainStore.js";
import type { PrivateCalendarEvent, PrivateCalendarWindow, ReadPrivateCalendarOccurrences } from "../ports/privateCalendar.js";

const DAY_MS = 24 * 60 * 60 * 1_000;
const MAX_OCCURRENCES = 200;

export interface CalendarSuggestionEvent extends PrivateCalendarEvent {
  readonly time_bucket: "today" | "next_3_days" | "later";
  readonly start_ms: number;
}

export interface CalendarSuggestionSnapshot {
  readonly events: ReadonlyMap<string, CalendarSuggestionEvent>;
  readonly complete: boolean;
}

export type ReadCalendarSuggestions = (now: string, tx: DomainTransaction) => CalendarSuggestionSnapshot | undefined;

export function calendarSuggestionWindow(now: string, timeZone: string, lookaheadDays = 1): PrivateCalendarWindow {
  const instant = Temporal.Instant.from(now);
  const today = instant.toZonedDateTimeISO(timeZone).toPlainDate();
  const horizon = instant.add({ milliseconds: lookaheadDays * DAY_MS });
  const end = horizon.toZonedDateTimeISO(timeZone).toPlainDate().add({ days: 1 });
  return { start_date: today.toString(), end_date: end.toString(), time_zone: timeZone, limit: MAX_OCCURRENCES };
}

export function createCalendarSuggestionSource(
  read: ReadPrivateCalendarOccurrences,
  sourceId: string,
  timeZone: string,
  lookaheadDays = 1,
): (now: string) => CalendarSuggestionSnapshot {
  return (now) => {
    const instant = Temporal.Instant.from(now);
    const today = instant.toZonedDateTimeISO(timeZone).toPlainDate();
    const horizon = instant.add({ milliseconds: lookaheadDays * DAY_MS });
    const result = read(calendarSuggestionWindow(now, timeZone, lookaheadDays));
    const events = new Map<string, CalendarSuggestionEvent>();
    if (result.status !== "ok" || result.partial) return { events, complete: false };

    for (const { event, uid, recurrence } of result.events) {
      if (uid === undefined) continue;
      const start = event.all_day
        ? Temporal.PlainDate.from(event.start).toZonedDateTime(timeZone).toInstant()
        : Temporal.Instant.from(event.start);
      if (start.epochMilliseconds >= horizon.epochMilliseconds) continue;
      const lastRelevant = event.all_day
        ? Temporal.PlainDate.from(event.end).toZonedDateTime(timeZone).epochMilliseconds
        : start.epochMilliseconds;
      if (lastRelevant <= instant.epochMilliseconds) continue;

      // A versioned reference gives the usual suggestion dedupe key no calendar content.
      const id = createHash("sha256")
        .update(JSON.stringify([sourceId, uid, recurrence ?? null, event]))
        .digest("hex");
      const startDay = start.toZonedDateTimeISO(timeZone).toPlainDate();
      const daysUntilStart = today.until(startDay).days;
      events.set(id, {
        ...event,
        start_ms: start.epochMilliseconds,
        time_bucket: daysUntilStart <= 0 ? "today" : daysUntilStart <= 3 ? "next_3_days" : "later",
      });
    }
    return { events, complete: true };
  };
}
