/**
 * R10 有界调度与建议的纯规则。
 *
 * 这里只做确定性计算：occurrence 窗口、静默时段、预算与建议去重键。
 * 不读取 Pi、网络、账户或数据库；调度器是否真的运行由宿主显式触发。
 *
 * 关键不变量：
 * - occurrence 以 (policy, occurrence_start) 唯一，重启后不会重复处理同一窗口；
 * - 建议去重键包含对象 revision，对象版本变化才允许再次提出；
 * - 静默时段、每日预算与补跑上限都可能让一次 occurrence 不产生建议，
 *   但不会把未决证据删除来“腾出”容量。
 */

import { AppError } from "../contracts/errors.js";
import type {
  AutomationSchedule,
  Suggestion,
  SuggestionKind,
  SuggestionSubjectKind,
} from "../contracts/entities.js";
import { advanceRevision, expectRevision } from "./invariants.js";

/** 单条建议最长稍后期限；避免无限期静默绕过“少打扰”与预算。 */
export const MAX_SUGGESTION_SNOOZE_MS = 30 * 24 * 60 * 60 * 1000;

export interface QuietHours {
  /** 本地时间起止分钟（0..1439），支持跨午夜；start === end 视为未设置。 */
  readonly startMinute: number;
  readonly endMinute: number;
  /** IANA 时区，例如 Asia/Shanghai；不使用本机时区猜测。 */
  readonly timeZone: string;
}

export interface SchedulerProfile {
  /** 与 AutomationPolicy.template_id 对应；未登记模板不会被调度。 */
  readonly templateId: string;
  readonly cadenceMs: number;
  readonly lookaheadMs: number;
  readonly waitingFollowUpMs: number;
  readonly misfireGraceMs: number;
  readonly dailySuggestionBudget: number;
  readonly quietHours?: QuietHours | undefined;
}

const MIN_CADENCE_MS = 1_000;
const MAX_CADENCE_MS = 30 * 24 * 60 * 60 * 1000;

function assertMinute(value: number, field: string): void {
  if (!Number.isInteger(value) || value < 0 || value > 1_439) {
    throw new AppError("invalid_request", `${field} 必须是 0..1439 的分钟数`);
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

/**
 * 策略级 schedule 覆盖宿主 profile；未配置的字段不会部分继承。
 *
 * 显式传入 schedule 即视为完整配置：quiet_hours 省略表示该策略没有静默时段。
 * 校验复用 assertSchedulerProfile，避免两套边界。
 */
export function profileForPolicy(
  base: SchedulerProfile,
  schedule: AutomationSchedule | undefined,
): SchedulerProfile {
  if (schedule === undefined) {
    return base;
  }
  const profile: SchedulerProfile = {
    templateId: base.templateId,
    cadenceMs: schedule.cadence_ms,
    lookaheadMs: schedule.lookahead_ms,
    waitingFollowUpMs: schedule.waiting_follow_up_ms,
    misfireGraceMs: schedule.misfire_grace_ms,
    dailySuggestionBudget: schedule.daily_suggestion_budget,
    ...(schedule.quiet_hours === undefined
      ? {}
      : {
          quietHours: {
            startMinute: schedule.quiet_hours.start_minute,
            endMinute: schedule.quiet_hours.end_minute,
            timeZone: schedule.quiet_hours.time_zone,
          },
        }),
  };
  assertSchedulerProfile(profile);
  return profile;
}

export function assertSchedulerProfile(profile: SchedulerProfile): void {
  if (profile.templateId.length === 0 || profile.templateId.length > 128) {
    throw new AppError("invalid_request", "调度模板标识无效");
  }
  if (
    !Number.isInteger(profile.cadenceMs) ||
    profile.cadenceMs < MIN_CADENCE_MS ||
    profile.cadenceMs > MAX_CADENCE_MS
  ) {
    throw new AppError("invalid_request", "调度周期超出允许范围");
  }
  for (const [field, value] of [
    ["lookaheadMs", profile.lookaheadMs],
    ["waitingFollowUpMs", profile.waitingFollowUpMs],
    ["misfireGraceMs", profile.misfireGraceMs],
  ] as const) {
    if (!Number.isInteger(value) || value < 0) {
      throw new AppError("invalid_request", `${field} 无效`);
    }
  }
  if (
    !Number.isInteger(profile.dailySuggestionBudget) ||
    profile.dailySuggestionBudget < 1
  ) {
    throw new AppError("invalid_request", "每日建议预算无效");
  }
  if (profile.quietHours !== undefined) {
    assertMinute(profile.quietHours.startMinute, "静默开始时间");
    assertMinute(profile.quietHours.endMinute, "静默结束时间");
    if (!isValidTimeZone(profile.quietHours.timeZone)) {
      throw new AppError("invalid_request", "静默时段时区无效");
    }
  }
}

function parseInstant(value: string, field: string): number {
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) {
    throw new AppError("invalid_request", `${field} 不是有效时间`);
  }
  return parsed;
}

/**
 * 返回截至 now 已到期、按时间升序的 occurrence 起点。
 *
 * 以 policy.created_at 为锚点，只取最近的 maxCount 个窗口；更早的窗口
 * 由调用方按超期宽度记为 misfire，避免重启后一次性补跑大量历史。
 */
export function dueOccurrenceStarts(
  profile: SchedulerProfile,
  createdAt: string,
  now: string,
  maxCount: number,
): readonly string[] {
  if (!Number.isInteger(maxCount) || maxCount < 0) {
    throw new AppError("invalid_request", "补跑上限无效");
  }
  if (maxCount === 0) {
    return [];
  }
  const createdMs = parseInstant(createdAt, "策略创建时间");
  const nowMs = parseInstant(now, "当前时间");
  if (nowMs < createdMs) {
    return [];
  }
  const latestIndex = Math.floor((nowMs - createdMs) / profile.cadenceMs);
  const starts: string[] = [];
  for (let index = latestIndex; index >= 1 && starts.length < maxCount; index -= 1) {
    starts.push(new Date(createdMs + index * profile.cadenceMs).toISOString());
  }
  return starts.reverse();
}

/** 本地分钟数；用于判断 occurrence 起点是否落在静默时段。 */
export function minuteOfDay(instant: string, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    hour: "2-digit",
    minute: "2-digit",
  }).formatToParts(new Date(parseInstant(instant, "时间")));
  const values = new Map<string, number>();
  for (const part of parts) {
    if (part.type !== "literal") {
      values.set(part.type, Number(part.value));
    }
  }
  const hour = values.get("hour");
  const minute = values.get("minute");
  if (hour === undefined || minute === undefined) {
    throw new AppError("internal_error", "时区时间格式化失败");
  }
  return hour * 60 + minute;
}

export function isQuietHours(
  instant: string,
  quietHours: QuietHours | undefined,
): boolean {
  if (quietHours === undefined) {
    return false;
  }
  const minute = minuteOfDay(instant, quietHours.timeZone);
  if (quietHours.startMinute === quietHours.endMinute) {
    return false;
  }
  if (quietHours.startMinute < quietHours.endMinute) {
    return (
      minute >= quietHours.startMinute && minute < quietHours.endMinute
    );
  }
  return minute >= quietHours.startMinute || minute < quietHours.endMinute;
}

/** 返回指定 IANA 时区的 YYYY-MM-DD，用于“按自然日”去重。 */
export function localDateKey(instant: string, timeZone: string): string {
  if (!isValidTimeZone(timeZone)) {
    throw new AppError("invalid_request", "时区无效");
  }
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date(parseInstant(instant, "时间")));
  const values = new Map<string, string>();
  for (const part of parts) {
    if (part.type !== "literal") {
      values.set(part.type, part.value);
    }
  }
  const year = values.get("year");
  const month = values.get("month");
  const day = values.get("day");
  if (year === undefined || month === undefined || day === undefined) {
    throw new AppError("internal_error", "时区日期格式化失败");
  }
  return `${year}-${month}-${day}`;
}

/** 以 UTC 日界返回 [from, to)，用于每日预算与去重计数。 */
export function utcDayBounds(instant: string): {
  readonly from: string;
  readonly to: string;
} {
  const parsed = parseInstant(instant, "时间");
  const dayStart = Math.floor(parsed / 86_400_000) * 86_400_000;
  return {
    from: new Date(dayStart).toISOString(),
    to: new Date(dayStart + 86_400_000).toISOString(),
  };
}

/**
 * 建议去重键：类型 + 对象 + 对象 revision。
 *
 * 不包含标题、正文、账户或时间；对象 revision 变化后允许重新提出，
 * 同一版本的建议被忽略后不会在后续 tick 中复活。
 */
export function suggestionDedupeKey(
  kind: SuggestionKind,
  subjectKind: SuggestionSubjectKind,
  subjectId: string,
  subjectRevision: number,
): string {
  if (!Number.isInteger(subjectRevision) || subjectRevision < 1) {
    throw new AppError("invalid_request", "对象 revision 无效");
  }
  return `${kind}:${subjectKind}:${subjectId}:${subjectRevision}`;
}

export function assertSuggestionDecision(
  suggestion: Suggestion,
  expectedRevision: number,
): void {
  expectRevision(suggestion.revision, expectedRevision);
}

export function snoozeSuggestion(
  suggestion: Suggestion,
  expectedRevision: number,
  until: string,
  now: string,
): Suggestion {
  assertSuggestionDecision(suggestion, expectedRevision);
  if (suggestion.status === "dismissed") {
    throw new AppError("precondition_failed", "已忽略的建议不能再稍后");
  }
  if (suggestion.status === "accepted") {
    throw new AppError("precondition_failed", "已接受的建议不能再稍后");
  }
  if (suggestion.status === "expired") {
    throw new AppError("precondition_failed", "已过期的建议不能再稍后");
  }
  const untilMs = parseInstant(until, "稍后时间");
  const nowMs = parseInstant(now, "当前时间");
  if (untilMs <= nowMs) {
    throw new AppError("invalid_request", "稍后时间必须晚于当前时间");
  }
  if (untilMs - nowMs > MAX_SUGGESTION_SNOOZE_MS) {
    throw new AppError("invalid_request", "稍后时间超出允许范围");
  }
  return {
    ...suggestion,
    status: "snoozed",
    snooze_until: until,
    revision: advanceRevision(suggestion.revision),
    updated_at: now,
  };
}

export function dismissSuggestion(
  suggestion: Suggestion,
  expectedRevision: number,
  now: string,
): Suggestion {
  assertSuggestionDecision(suggestion, expectedRevision);
  if (suggestion.status === "dismissed") {
    throw new AppError("precondition_failed", "建议已被忽略");
  }
  if (suggestion.status === "accepted") {
    throw new AppError("precondition_failed", "已接受的建议不能忽略");
  }
  if (suggestion.status === "expired") {
    throw new AppError("precondition_failed", "已过期的建议不能忽略");
  }
  return {
    ...suggestion,
    status: "dismissed",
    revision: advanceRevision(suggestion.revision),
    updated_at: now,
  };
}

/**
 * 建议过期：对象不再需要关注、版本已变化或超过保留期时进入终态。
 *
 * 不通知、不创建受理；expired 与 accepted/dismissed 一样是终态，
 * 不会被 tick 重新提出（对象新版本会产生新的去重键与新建议）。
 */
export function expireSuggestion(
  suggestion: Suggestion,
  expectedRevision: number,
  now: string,
): Suggestion {
  assertSuggestionDecision(suggestion, expectedRevision);
  if (
    suggestion.status === "accepted" ||
    suggestion.status === "dismissed" ||
    suggestion.status === "expired"
  ) {
    throw new AppError("precondition_failed", "建议已处于终态");
  }
  return {
    ...suggestion,
    status: "expired",
    snooze_until: undefined,
    revision: advanceRevision(suggestion.revision),
    updated_at: now,
  };
}

/**
 * 接受建议：只把建议标记为 accepted，并把接收动作留给调用方的正常受理用例。
 *
 * 领域层不创建收集项、不授予外部写权限；dismissed 为终态，
 * accepted 也不能被再次接受或忽略。
 */
export function acceptSuggestion(
  suggestion: Suggestion,
  expectedRevision: number,
  now: string,
): Suggestion {
  assertSuggestionDecision(suggestion, expectedRevision);
  if (suggestion.status === "accepted") {
    throw new AppError("precondition_failed", "建议已被接受");
  }
  if (suggestion.status === "dismissed") {
    throw new AppError("precondition_failed", "已忽略的建议不能再接受");
  }
  if (suggestion.status === "expired") {
    throw new AppError("precondition_failed", "已过期的建议不能再接受");
  }
  return {
    ...suggestion,
    status: "accepted",
    revision: advanceRevision(suggestion.revision),
    updated_at: now,
  };
}

/**
 * 稍后期限到点后重新提出同一建议（不新建对象，保留原 id 与历史）。
 * 只接受 snoozed 且已到期；其他状态由调用方决定是否跳过。
 */
export function reopenSuggestionIfDue(
  suggestion: Suggestion,
  now: string,
): Suggestion | undefined {
  if (suggestion.status !== "snoozed" || suggestion.snooze_until === undefined) {
    return undefined;
  }
  if (parseInstant(suggestion.snooze_until, "稍后时间") > parseInstant(now, "当前时间")) {
    return undefined;
  }
  return {
    ...suggestion,
    status: "proposed",
    snooze_until: undefined,
    revision: advanceRevision(suggestion.revision),
    proposed_at: now,
    updated_at: now,
  };
}
