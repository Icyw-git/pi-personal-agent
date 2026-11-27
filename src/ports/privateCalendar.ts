export interface PrivateCalendarWindow {
  readonly start_date: string;
  readonly end_date: string;
  readonly time_zone: string;
  readonly limit: number;
}

export interface PrivateCalendarEvent {
  readonly title: string;
  readonly start: string;
  readonly end: string;
  readonly all_day: boolean;
}

export interface PrivateCalendarOccurrence {
  readonly event: PrivateCalendarEvent;
  readonly uid?: string | undefined;
  readonly recurrence?: number | undefined;
}

export type PrivateCalendarResult<T = PrivateCalendarEvent> =
  | { readonly status: "ok"; readonly events: readonly T[]; readonly partial: boolean }
  | { readonly status: "unavailable" | "invalid_calendar" | "calendar_too_large" };

export type ReadPrivateCalendar = (window: PrivateCalendarWindow) => Promise<PrivateCalendarResult>;
export type ReadPrivateCalendarOccurrences = (window: PrivateCalendarWindow) => PrivateCalendarResult<PrivateCalendarOccurrence>;
