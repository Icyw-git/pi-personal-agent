/**
 * NEXT-07 切片 5：死信提醒的静默时段与每日预算纯规则。
 *
 * 这里只做确定性时间计算，不读取时钟、网络或数据库；调用方提供当前时间
 * 与“某日已安排条数”的只读回调。策略命中时只计算更晚的计划投递时间，
 * 绝不把提醒标记为已发送、已跳过或已过时。
 *
 * 关键不变量：
 * - 静默时段只延后到静默结束后的第一分钟，支持跨午夜与 IANA 时区；
 * - 每日预算按 UTC 自然日的计划投递日统计，顺延不丢弃、不新建第二条；
 * - 顺延最多向后寻找 30 天，找不到空位时仍按最后一个检查日排队，
 *   宁可在极端积压下多提醒，也不静默丢失死信事实。
 */

import { AppError } from "../contracts/errors.js";
import type { InboundFailureNotificationPolicy } from "../contracts/observation.js";
import type { QuietHoursSpec } from "../contracts/entities.js";
import {
  isQuietHours,
  isValidTimeZone,
  utcDayBounds,
  type QuietHours,
} from "./scheduler.js";

/** 预算顺延的最大天数；超过后按最后一个检查日排队，避免无限推迟。 */
export const MAX_NOTIFICATION_DEFERRAL_DAYS = 30;

const MIN_DAILY_BUDGET = 1;
const MAX_DAILY_BUDGET = 100;
const MAX_QUIET_SCAN_MINUTES = 26 * 60;

export type InboundFailureNotificationReason =
  | "quiet_hours"
  | "daily_budget";

export interface InboundFailureNotificationPlan {
  /** 是否晚于当前时间投递；false 时与切片 3 的立即排队完全一致。 */
  readonly deferred: boolean;
  /** 计划最早投递时间（含）；写入 Delivery 的 `next_retry_at`。 */
  readonly deliver_after: string;
  /** 首个导致顺延的原因；两者同时命中时以 `daily_budget` 为准。 */
  readonly reason?: InboundFailureNotificationReason | undefined;
}

function assertMinute(value: number, field: string): void {
  if (!Number.isInteger(value) || value < 0 || value > 1_439) {
    throw new AppError("invalid_request", `${field} 必须是 0..1439 的分钟数`);
  }
}

/** 构造期策略校验；越界、非整数或非法时区一律拒绝，不做默认纠正。 */
export function assertInboundFailureNotificationPolicy(
  policy: InboundFailureNotificationPolicy,
): void {
  if (
    policy.daily_budget !== undefined &&
    (!Number.isInteger(policy.daily_budget) ||
      policy.daily_budget < MIN_DAILY_BUDGET ||
      policy.daily_budget > MAX_DAILY_BUDGET)
  ) {
    throw new AppError("invalid_request", "死信提醒每日预算无效");
  }
  if (policy.quiet_hours !== undefined) {
    assertMinute(policy.quiet_hours.start_minute, "死信提醒静默开始时间");
    assertMinute(policy.quiet_hours.end_minute, "死信提醒静默结束时间");
    if (!isValidTimeZone(policy.quiet_hours.time_zone)) {
      throw new AppError("invalid_request", "死信提醒静默时区无效");
    }
  }
}

function toQuietHours(spec: QuietHoursSpec): QuietHours {
  return {
    startMinute: spec.start_minute,
    endMinute: spec.end_minute,
    timeZone: spec.time_zone,
  };
}

/**
 * 静默结束后第一分钟的绝对时间；不在静默时段内返回 `undefined`。
 *
 * 逐分钟前扫，因此跨午夜、半小时时区与 DST 切换都由 `isQuietHours`
 * 本身决定，不另行推算本地偏移。
 */
export function quietHoursEnd(
  instant: string,
  quietHours: QuietHours,
): string | undefined {
  const startMs = Date.parse(instant);
  if (!Number.isFinite(startMs)) {
    throw new AppError("invalid_request", "当前时间无效");
  }
  if (!isQuietHours(instant, quietHours)) {
    return undefined;
  }
  for (let offset = 1; offset <= MAX_QUIET_SCAN_MINUTES; offset += 1) {
    const candidate = new Date(startMs + offset * 60_000).toISOString();
    if (!isQuietHours(candidate, quietHours)) {
      return candidate;
    }
  }
  throw new AppError("internal_error", "静默时段结束时间计算失败");
}

/**
 * 计算一条死信提醒的计划投递时间。
 *
 * `countScheduled(from, to)` 返回 `[from, to)` 内已安排投递的同模板条数；
 * 预算内逐日寻找空位，最多 `MAX_NOTIFICATION_DEFERRAL_DAYS` 天。回调只读，
 * 规划本身不写任何行。
 */
export function planInboundFailureNotification(input: {
  readonly now: string;
  readonly policy?: InboundFailureNotificationPolicy | undefined;
  readonly countScheduled: (from: string, to: string) => number;
}): InboundFailureNotificationPlan {
  const nowMs = Date.parse(input.now);
  if (!Number.isFinite(nowMs)) {
    throw new AppError("invalid_request", "当前时间无效");
  }

  let deliverAfterMs = nowMs;
  let reason: InboundFailureNotificationReason | undefined;

  const quiet = input.policy?.quiet_hours;
  if (quiet !== undefined) {
    const end = quietHoursEnd(input.now, toQuietHours(quiet));
    if (end !== undefined) {
      deliverAfterMs = Date.parse(end);
      reason = "quiet_hours";
    }
  }

  const budget = input.policy?.daily_budget;
  if (budget !== undefined) {
    for (let day = 0; day < MAX_NOTIFICATION_DEFERRAL_DAYS; day += 1) {
      const bounds = utcDayBounds(new Date(deliverAfterMs).toISOString());
      if (input.countScheduled(bounds.from, bounds.to) < budget) {
        break;
      }
      deliverAfterMs = Date.parse(bounds.to);
      reason = "daily_budget";
    }
  }

  // AUDIT-38：预算把投递推进到次日零点后，必须重新检查静默——零点常常正好
  // 落在静默时段内，不能在静默期投递。
  if (quiet !== undefined && deliverAfterMs > nowMs) {
    const end = quietHoursEnd(
      new Date(deliverAfterMs).toISOString(),
      toQuietHours(quiet),
    );
    if (end !== undefined) {
      deliverAfterMs = Date.parse(end);
      reason = "quiet_hours";
    }
  }

  return {
    deferred: deliverAfterMs > nowMs,
    deliver_after: new Date(deliverAfterMs).toISOString(),
    ...(reason === undefined ? {} : { reason }),
  };
}
