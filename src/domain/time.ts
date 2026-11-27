/**
 * 截止时间解析。
 *
 * 原则：没有明确时区时不猜测本机时区，due_at 宁可不落盘并标记 unconfirmed。
 * 转换使用 IANA 时区；DST 不存在的时间（春季跳变）会被拒绝，重叠时间取确定性解。
 */

import { AppError } from "../contracts/errors.js";
import { isInstant } from "../contracts/common.js";

export type DueParseResult =
  | { readonly kind: "none" }
  | {
      readonly kind: "confirmed";
      readonly due_at: string;
      readonly due_timezone: string;
    }
  | {
      readonly kind: "unconfirmed";
      readonly reason: "timezone_missing" | "timezone_invalid" | "invalid_due";
    };

const DUE_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(?:(Z)|([+-])(\d{2}):?(\d{2}))?$/;

interface WallTime {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly hour: number;
  readonly minute: number;
  readonly second: number;
  readonly millisecond: number;
}

function parseComponents(match: RegExpExecArray): WallTime {
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = match[6] === undefined ? 0 : Number(match[6]);
  const millisecond =
    match[7] === undefined ? 0 : Number(match[7].padEnd(3, "0"));
  if (
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31 ||
    hour > 23 ||
    minute > 59 ||
    second > 59 ||
    millisecond > 999
  ) {
    throw new AppError("invalid_request", "截止时间无效");
  }
  return { year, month, day, hour, minute, second, millisecond };
}

function wallAsUtcMs(wall: WallTime): number {
  return Date.UTC(
    wall.year,
    wall.month - 1,
    wall.day,
    wall.hour,
    wall.minute,
    wall.second,
    wall.millisecond,
  );
}

function assertRealWallTime(wall: WallTime): void {
  const check = new Date(wallAsUtcMs(wall));
  if (
    check.getUTCFullYear() !== wall.year ||
    check.getUTCMonth() !== wall.month - 1 ||
    check.getUTCDate() !== wall.day ||
    check.getUTCHours() !== wall.hour ||
    check.getUTCMinutes() !== wall.minute ||
    check.getUTCSeconds() !== wall.second ||
    check.getUTCMilliseconds() !== wall.millisecond
  ) {
    throw new AppError("invalid_request", "截止时间无效");
  }
}

export function isValidTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone }).format(0);
    return true;
  } catch {
    return false;
  }
}

function zoneParts(instantMs: number, timeZone: string): WallTime {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    fractionalSecondDigits: 3,
  });
  const parts = formatter.formatToParts(new Date(instantMs));
  const values = new Map<string, number>();
  for (const part of parts) {
    if (part.type !== "literal") {
      values.set(part.type, Number(part.value));
    }
  }
  const year = values.get("year");
  const month = values.get("month");
  const day = values.get("day");
  const hour = values.get("hour");
  const minute = values.get("minute");
  const second = values.get("second");
  const millisecond = values.get("fractionalSecond");
  if (
    year === undefined ||
    month === undefined ||
    day === undefined ||
    hour === undefined ||
    minute === undefined ||
    second === undefined ||
    millisecond === undefined
  ) {
    throw new AppError("internal_error", "时区解析失败");
  }
  return { year, month, day, hour, minute, second, millisecond };
}

function sameWallTime(left: WallTime, right: WallTime): boolean {
  return (
    left.year === right.year &&
    left.month === right.month &&
    left.day === right.day &&
    left.hour === right.hour &&
    left.minute === right.minute &&
    left.second === right.second &&
    left.millisecond === right.millisecond
  );
}

/**
 * 把 IANA 时区中的墙钟时间转换为 UTC instant。
 * 迭代求解偏移；最终用反向格式化校验，避免把 DST 跳变中的不存在时间静默归一化。
 */
export function zonedWallTimeToInstant(wall: WallTime, timeZone: string): string {
  assertRealWallTime(wall);
  const targetWallMs = wallAsUtcMs(wall);
  let guess = targetWallMs;

  for (let attempt = 0; attempt < 4; attempt += 1) {
    const actual = zoneParts(guess, timeZone);
    const actualAsUtc = wallAsUtcMs(actual);
    const offset = actualAsUtc - guess;
    const next = targetWallMs - offset;
    if (next === guess) {
      break;
    }
    guess = next;
  }

  const roundTrip = zoneParts(guess, timeZone);
  if (!sameWallTime(roundTrip, wall)) {
    throw new AppError("invalid_request", "截止时间在该时区不存在");
  }
  return new Date(guess).toISOString();
}

export function parseDueText(
  rawValue: string,
  timeZone: string | undefined,
): DueParseResult {
  const value = rawValue.trim();
  if (value.length === 0) {
    return { kind: "none" };
  }

  const match = DUE_PATTERN.exec(value);
  if (match === null) {
    return { kind: "unconfirmed", reason: "invalid_due" };
  }

  let wall: WallTime;
  try {
    wall = parseComponents(match);
    assertRealWallTime(wall);
  } catch {
    return { kind: "unconfirmed", reason: "invalid_due" };
  }

  const utcSuffix = match[8];
  const offsetSign = match[9];
  const offsetHours = match[10];
  const offsetMinutes = match[11];

  if (utcSuffix === "Z" || offsetSign !== undefined) {
    let offsetMs = 0;
    if (offsetSign !== undefined) {
      const hours = Number(offsetHours);
      const minutes = Number(offsetMinutes);
      if (hours > 23 || minutes > 59) {
        return { kind: "unconfirmed", reason: "invalid_due" };
      }
      offsetMs = (offsetSign === "-" ? -1 : 1) * (hours * 60 + minutes) * 60_000;
    }
    const utcMs = wallAsUtcMs(wall) - offsetMs;
    const dueAt = new Date(utcMs).toISOString();
    if (!isInstant(dueAt)) {
      return { kind: "unconfirmed", reason: "invalid_due" };
    }
    const annotation = timeZone !== undefined && isValidTimeZone(timeZone) ? timeZone : "UTC";
    return { kind: "confirmed", due_at: dueAt, due_timezone: annotation };
  }

  if (timeZone === undefined || timeZone.trim().length === 0) {
    return { kind: "unconfirmed", reason: "timezone_missing" };
  }
  if (!isValidTimeZone(timeZone)) {
    return { kind: "unconfirmed", reason: "timezone_invalid" };
  }

  try {
    const dueAt = zonedWallTimeToInstant(wall, timeZone);
    return { kind: "confirmed", due_at: dueAt, due_timezone: timeZone };
  } catch {
    return { kind: "unconfirmed", reason: "invalid_due" };
  }
}

export function isOverdue(dueAt: string | undefined, now: string): boolean {
  if (dueAt === undefined) {
    return false;
  }
  return Date.parse(dueAt) < Date.parse(now);
}
