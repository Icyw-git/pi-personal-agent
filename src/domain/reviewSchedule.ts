/**
 * NEXT-06 切片 2：本机回顾的周期窗口、策略校验与投递计划纯规则。
 *
 * 这里只做确定性计算：以宿主提供的当前时间为锚点计算尾部窗口与周期键，
 * 校验 `local_review` 策略配置，并复用静默/每日预算规则得到计划投递时间。
 * 不读取时钟、数据库、网络或账户，也不创建 Delivery。
 *
 * 关键不变量：
 * - 窗口是尾部区间 [now - 周期, now)，周期与 cadence_ms 必须一致；
 * - 周期键按 UTC 计算：daily 取自然日，weekly 取本周一日期；
 * - 去重键同时包含策略、周期与周期键，同一周期最多一条 Delivery；
 * - 静默只延后到静默结束后的第一分钟；预算按 UTC 自然日顺延、不丢弃；
 * - 摘要参数只有计数与不透明引用，不含标题、预览、事实值或账户标识。
 */

import { createHash } from "node:crypto";
import { AppError } from "../contracts/errors.js";
import type { AutomationSchedule, QuietHoursSpec } from "../contracts/entities.js";
import {
  LOCAL_REVIEW_MAX_LIMIT,
  LOCAL_REVIEW_PURPOSES,
  LOCAL_REVIEW_SOURCES,
  type LocalReviewDigestArgs,
  type LocalReviewPeriod,
  type LocalReviewPolicyConfig,
  type LocalReviewRequest,
  type LocalReviewSource,
  type LocalReviewSourceSummary,
  type LocalReviewSourceTotals,
  type LocalReviewWindow,
} from "../contracts/review.js";
import {
  planInboundFailureNotification,
  type InboundFailureNotificationPlan,
} from "./inboundFailureNotification.js";
import type { QuietHours, SchedulerProfile } from "./scheduler.js";

export const LOCAL_REVIEW_TEMPLATE_ID = "local_review";

/** 周期对应的调度间隔与尾部窗口长度。 */
export const LOCAL_REVIEW_PERIOD_MS: Readonly<
  Record<LocalReviewPeriod, number>
> = Object.freeze({
  daily: 24 * 60 * 60 * 1000,
  weekly: 7 * 24 * 60 * 60 * 1000,
});

const DAY_MS = 24 * 60 * 60 * 1000;

export type LocalReviewDeliveryReason = "quiet_hours" | "daily_budget";

export interface LocalReviewDeliveryPlan {
  readonly deferred: boolean;
  readonly deliver_after: string;
  readonly reason?: LocalReviewDeliveryReason | undefined;
}

function parseInstant(value: string, field: string): number {
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) {
    throw new AppError("invalid_request", `${field} 不是有效时间`);
  }
  return parsed;
}

/** 尾部回顾窗口：以 now 为右端点的半开区间。 */
export function localReviewWindow(
  period: LocalReviewPeriod,
  now: string,
): LocalReviewWindow {
  const nowMs = parseInstant(now, "当前时间");
  return {
    start_at: new Date(nowMs - LOCAL_REVIEW_PERIOD_MS[period]).toISOString(),
    end_at: new Date(nowMs).toISOString(),
  };
}

/**
 * 周期键（UTC）：daily 为当前自然日，weekly 为本周一日期。
 *
 * 同一周期内多次宿主触发得到相同键，用来保证最多排队一条回顾投递。
 */
export function localReviewPeriodKey(
  period: LocalReviewPeriod,
  now: string,
): string {
  const nowMs = parseInstant(now, "当前时间");
  const dayStart = Math.floor(nowMs / DAY_MS) * DAY_MS;
  if (period === "daily") {
    return new Date(dayStart).toISOString().slice(0, 10);
  }
  const weekday = new Date(dayStart).getUTCDay();
  const mondayOffset = (weekday + 6) % 7;
  return new Date(dayStart - mondayOffset * DAY_MS)
    .toISOString()
    .slice(0, 10);
}

/**
 * 下一自然周期的起点（UTC）。
 *
 * daily 为次日零点，weekly 为下周一零点；宿主可据此安排下一次 tick。
 * 当前周期内已经排队或跳过都不改变该时间，重复 tick 仍由持久来源键去重。
 */
export function nextLocalReviewPeriodStart(
  period: LocalReviewPeriod,
  now: string,
): string {
  const nowMs = parseInstant(now, "当前时间");
  const dayStart = Math.floor(nowMs / DAY_MS) * DAY_MS;
  if (period === "daily") {
    return new Date(dayStart + DAY_MS).toISOString();
  }
  const weekday = new Date(dayStart).getUTCDay();
  const mondayOffset = (weekday + 6) % 7;
  return new Date(dayStart - mondayOffset * DAY_MS + 7 * DAY_MS).toISOString();
}

/** 同一策略、同一周期键只对应一个来源键。 */
export function localReviewSourceId(
  policyId: string,
  period: LocalReviewPeriod,
  periodKey: string,
): string {
  return [
    LOCAL_REVIEW_TEMPLATE_ID,
    policyId,
    period,
    periodKey,
  ]
    .map((part) => encodeURIComponent(part))
    .join(":");
}

/** 通知里使用的不透明回顾引用；不包含策略、窗口或任何内容。 */
export function localReviewRef(
  policyId: string,
  period: LocalReviewPeriod,
  periodKey: string,
): string {
  const digest = createHash("sha256")
    .update(localReviewSourceId(policyId, period, periodKey), "utf8")
    .digest("hex")
    .slice(0, 32);
  return `review_${digest}`;
}

function isReviewSource(value: string): value is LocalReviewSource {
  return (LOCAL_REVIEW_SOURCES as readonly string[]).includes(value);
}

function assertReviewConfig(config: LocalReviewPolicyConfig): void {
  if (config.sources.length === 0) {
    throw new AppError("invalid_request", "回顾至少选择一个来源");
  }
  if (new Set(config.sources).size !== config.sources.length) {
    throw new AppError("invalid_request", "回顾来源重复");
  }
  for (const source of config.sources) {
    if (!isReviewSource(source)) {
      throw new AppError("invalid_request", "回顾来源无效");
    }
  }
  if (
    !(LOCAL_REVIEW_PURPOSES as readonly string[]).includes(config.purpose)
  ) {
    throw new AppError("invalid_request", "回顾用途无效");
  }
  if (
    !Number.isInteger(config.limit_per_source) ||
    config.limit_per_source < 1 ||
    config.limit_per_source > LOCAL_REVIEW_MAX_LIMIT
  ) {
    throw new AppError("invalid_request", "回顾条目上限无效");
  }
}

/**
 * 注册期策略校验。
 *
 * `local_review` 策略必须携带回顾配置，且 cadence_ms 与所选周期一致；
 * 其他模板一律拒绝回顾配置，避免把回顾参数挂到无关策略上。
 */
export function assertAutomationScheduleForTemplate(
  templateId: string,
  schedule: AutomationSchedule | undefined,
): void {
  const config = schedule?.local_review;
  if (templateId !== LOCAL_REVIEW_TEMPLATE_ID) {
    if (config !== undefined) {
      throw new AppError("invalid_request", "仅本地回顾策略可配置回顾参数");
    }
    return;
  }
  if (schedule === undefined || config === undefined) {
    throw new AppError("invalid_request", "本地回顾策略缺少回顾配置");
  }
  assertReviewConfig(config);
  const expected = LOCAL_REVIEW_PERIOD_MS[config.period];
  if (schedule.cadence_ms !== expected) {
    throw new AppError("invalid_request", "回顾周期与调度间隔不一致");
  }
}

/** 从策略配置生成显式回顾请求。 */
export function localReviewRequest(
  config: LocalReviewPolicyConfig,
  now: string,
): LocalReviewRequest {
  assertReviewConfig(config);
  return {
    period: config.period,
    window: localReviewWindow(config.period, now),
    sources: [...config.sources],
    purpose: config.purpose,
    limit_per_source: config.limit_per_source,
  };
}

function toQuietHours(quietHours: QuietHours): QuietHoursSpec {
  return {
    start_minute: quietHours.startMinute,
    end_minute: quietHours.endMinute,
    time_zone: quietHours.timeZone,
  };
}

/**
 * 静默与每日预算下的计划投递时间。
 *
 * 复用死信提醒的纯规则：静默只延后，预算按 UTC 自然日顺延，最多向后
 * 寻找 30 天；规划本身不写行，也不丢弃回顾事实。
 */
export function planLocalReviewDelivery(input: {
  readonly now: string;
  readonly profile: Pick<
    SchedulerProfile,
    "dailySuggestionBudget" | "quietHours"
  >;
  readonly countScheduled: (from: string, to: string) => number;
}): LocalReviewDeliveryPlan {
  const plan: InboundFailureNotificationPlan = planInboundFailureNotification({
    now: input.now,
    policy: {
      daily_budget: input.profile.dailySuggestionBudget,
      ...(input.profile.quietHours === undefined
        ? {}
        : { quiet_hours: toQuietHours(input.profile.quietHours) }),
    },
    countScheduled: input.countScheduled,
  });
  return {
    deferred: plan.deferred,
    deliver_after: plan.deliver_after,
    ...(plan.reason === undefined ? {} : { reason: plan.reason }),
  };
}

/** 未选择来源记 0；只使用通过用途门的 total，不读取条目内容。 */
export function localReviewTotals(
  summaries: readonly LocalReviewSourceSummary[],
): LocalReviewSourceTotals {
  const totals: Record<LocalReviewSource, number> = {
    commitments: 0,
    inbox: 0,
    actions: 0,
    accounts: 0,
    facts: 0,
  };
  for (const summary of summaries) {
    totals[summary.source] = summary.total;
  }
  return {
    commitments: totals.commitments,
    inbox: totals.inbox,
    actions: totals.actions,
    accounts: totals.accounts,
    facts: totals.facts,
  };
}

/** 低敏摘要载荷：只有计数、周期与不透明引用。 */
export function buildLocalReviewDigestArgs(input: {
  readonly policy_id: string;
  readonly period: LocalReviewPeriod;
  readonly period_key: string;
  readonly totals: LocalReviewSourceTotals;
}): LocalReviewDigestArgs {
  return {
    review_ref: localReviewRef(input.policy_id, input.period, input.period_key),
    period: input.period,
    commitment_count: input.totals.commitments,
    inbox_count: input.totals.inbox,
    action_count: input.totals.actions,
    account_count: input.totals.accounts,
    fact_count: input.totals.facts,
  };
}
