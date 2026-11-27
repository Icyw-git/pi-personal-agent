import ICAL from "ical.js";
import { Temporal } from "temporal-polyfill";
import type { PrivateCalendarOccurrence, PrivateCalendarResult, PrivateCalendarWindow } from "../../ports/privateCalendar.js";

const MAX_COMPONENTS = 2_000;
const MAX_RECURRENCE_STEPS = 24_000;
type CalendarTime = InstanceType<typeof ICAL.Time>;
type CalendarEvent = InstanceType<typeof ICAL.Event>;

function calendarPoint(time: CalendarTime, timeZone: string, tzid?: string) {
  if (time.isDate) {
    const day = Temporal.PlainDate.from(time.toString());
    return { order: day.toZonedDateTime(timeZone).epochMilliseconds, display: day.toString() };
  }
  const instant = time.zone === ICAL.Timezone.localTimezone
    ? Temporal.PlainDateTime.from(time.toString()).toZonedDateTime(tzid ?? timeZone).toInstant()
    : Temporal.Instant.fromEpochMilliseconds(time.toUnixTime() * 1000);
  return { order: instant.epochMilliseconds, display: instant.toZonedDateTimeISO(timeZone).toString({ timeZoneName: "never", smallestUnit: "second" }) };
}

function zoneId(event: CalendarEvent, property: "dtstart" | "dtend" | "recurrence-id"): string | undefined {
  const tzid = event.component.getFirstProperty(property)?.getParameter("tzid");
  return typeof tzid === "string" ? tzid : undefined;
}

function recurrenceOrder(item: CalendarEvent, timeZone: string, seriesZone?: string): number {
  return calendarPoint(item.recurrenceId, timeZone, zoneId(item, "recurrence-id") ?? seriesZone).order;
}

export function readIcalAgenda(text: string, window: PrivateCalendarWindow): PrivateCalendarResult {
  return projectCalendarAgenda(readIcalOccurrences(text, window));
}

export function projectCalendarAgenda(result: PrivateCalendarResult<PrivateCalendarOccurrence>): PrivateCalendarResult {
  return result.status === "ok" ? { ...result, events: result.events.map(({ event }) => event) } : result;
}

export function readIcalOccurrences(text: string, window: PrivateCalendarWindow): PrivateCalendarResult<PrivateCalendarOccurrence> {
  try {
    const calendar = new ICAL.Component(ICAL.parse(text));
    if (calendar.name !== "vcalendar") return { status: "invalid_calendar" };
    const zone = window.time_zone;
    const from = Temporal.PlainDate.from(window.start_date).toZonedDateTime(zone).epochMilliseconds;
    const until = Temporal.PlainDate.from(window.end_date).toZonedDateTime(zone).epochMilliseconds;
    const all = calendar.getAllSubcomponents("vevent");
    const originals: CalendarEvent[] = [];
    const exceptions = new Map<string, CalendarEvent[]>();
    let partial = all.length > MAX_COMPONENTS;
    for (const component of all.slice(0, MAX_COMPONENTS)) {
      const event = new ICAL.Event(component, { exceptions: [] });
      if (event.isRecurrenceException()) {
        const group = exceptions.get(event.uid) ?? [];
        group.push(event);
        exceptions.set(event.uid, group);
      } else {
        originals.push(event);
      }
    }

    const matches = new Map<string, { order: number; occurrence: PrivateCalendarOccurrence }>();
    function record(key: string, item: CalendarEvent, startTime: CalendarTime, endTime: CalendarTime, recurrence?: number): void {
      if (item.component.getFirstPropertyValue("status") === "CANCELLED") return;
      const startZone = zoneId(item, "dtstart");
      const start = calendarPoint(startTime, zone, startZone);
      const end = calendarPoint(endTime, zone, zoneId(item, "dtend") ?? startZone);
      if (start.order >= until || (start.order < from && end.order <= from)) return;
      const title = (item.summary ?? "").replace(/\s+/gu, " ").trim().slice(0, 160) || "未命名日程";
      matches.set(key, { order: start.order, occurrence: {
        uid: item.uid || undefined,
        recurrence,
        event: { title, start: start.display, end: end.display, all_day: startTime.isDate },
      } });
    }

    let remainingSteps = MAX_RECURRENCE_STEPS;
    for (const [index, event] of originals.entries()) {
      try {
        if (event.component.getFirstPropertyValue("status") === "CANCELLED") {
          exceptions.delete(event.uid);
          continue;
        }
        if (!event.isRecurring()) {
          record(String(index), event, event.startDate, event.endDate);
          continue;
        }
        const amendments = exceptions.get(event.uid) ?? [];
        exceptions.delete(event.uid);
        const startZone = zoneId(event, "dtstart");
        const cancelled = new Set<number>();
        const moved = new Map<number, CalendarEvent>();
        let cancelledFrom = Infinity;
        let searchUntil = until;
        for (const item of amendments) {
          const order = recurrenceOrder(item, zone, startZone);
          if (item.component.getFirstPropertyValue("status") === "CANCELLED") {
            if (item.modifiesFuture()) cancelledFrom = Math.min(cancelledFrom, order);
            else cancelled.add(order);
          } else {
            event.relateException(item);
            if (item.modifiesFuture()) {
              const amendedStart = calendarPoint(item.startDate, zone, zoneId(item, "dtstart")).order;
              searchUntil = Math.max(searchUntil, until + order - amendedStart);
            } else moved.set(order, item);
          }
        }
        const iterator = event.iterator();
        while (remainingSteps > 0) {
          remainingSteps--;
          const next = iterator.next();
          if (next === null || next === undefined) break;
          const order = calendarPoint(next, zone, startZone).order;
          if (order >= searchUntil || order >= cancelledFrom) break;
          if (cancelled.has(order) || moved.has(order)) continue;
          const instance = event.getOccurrenceDetails(next);
          record(`${index}:${order}`, instance.item, instance.startDate, instance.endDate, order);
        }
        if (remainingSteps === 0) partial = true;
        // A moved occurrence may start inside the window even if its old date lies outside it.
        for (const [order, item] of moved) {
          if (order < cancelledFrom) record(`${index}:${order}`, item, item.startDate, item.endDate, order);
        }
      } catch {
        partial = true;
      }
    }
    // Some exporters include an edited instance without the original series.
    for (const [uid, amendments] of exceptions) {
      for (const item of amendments) {
        try {
          if (item.component.getFirstPropertyValue("status") === "CANCELLED") continue;
          const order = recurrenceOrder(item, zone);
          record(`standalone:${uid}:${order}`, item, item.startDate, item.endDate, order);
        } catch {
          partial = true;
        }
      }
    }
    const events = [...matches.values()].sort((a, b) => a.order - b.order || a.occurrence.event.title.localeCompare(b.occurrence.event.title));
    return { status: "ok", events: events.slice(0, window.limit).map(({ occurrence }) => occurrence), partial: partial || events.length > window.limit };
  } catch {
    return { status: "invalid_calendar" };
  }
}
