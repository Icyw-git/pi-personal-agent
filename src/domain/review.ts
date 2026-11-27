/**
 * NEXT-06 本机每日/每周回顾的确定性构建。
 *
 * 纯函数：只读取调用方已取得的本地对象与来源文本，按显式时间窗、来源和
 * 用途过滤，输出有界、稳定排序的回顾视图。不读数据库、不联网、不调用模型。
 *
 * 关键不变量：
 * - 事实必须自身 allowed_purposes 包含请求用途；suppressed 事实不展示；
 * - 未选择的来源完全不读取，也不出现在视图里；
 * - 计数不受 limit 截断影响，条目才受 limit 影响；
 * - 时间窗是半开区间 [start_at, end_at)，且按周期限制最大跨度；
 * - 所有排序都有稳定次序：时间倒序，再按主键升序。
 */

import type {
  AccountConnection,
  DeliveryRecord,
} from "../contracts/action.js";
import {
  ACCOUNT_STATES,
  ACTION_EXECUTION_STATES,
} from "../contracts/action.js";
import {
  COMMITMENT_STATES,
  FACT_STATES,
  INBOX_STATES,
  type CommitmentState,
} from "../contracts/common.js";
import type {
  AutomationPolicy,
  Commitment,
  InboxItem,
  PersonalFact,
} from "../contracts/entities.js";
import { AppError } from "../contracts/errors.js";
import { factStateAt } from "./fact.js";
import {
  MAX_LOCAL_REVIEW_SPAN_MS,
  type LocalReviewActionEntry,
  type LocalReviewAutomation,
  type LocalReviewCommitmentEntry,
  type LocalReviewCount,
  type LocalReviewEntry,
  type LocalReviewFactEntry,
  type LocalReviewInboxEntry,
  type LocalReviewRequest,
  type LocalReviewSource,
  type LocalReviewSourceSummary,
  type LocalReviewView,
} from "../contracts/review.js";
import {
  isQuietHours,
  profileForPolicy,
  type SchedulerProfile,
} from "./scheduler.js";
import { LOCAL_REVIEW_TEMPLATE_ID } from "./reviewSchedule.js";
import { boundLabel } from "./today.js";
import { isOverdue } from "./time.js";

export { LOCAL_REVIEW_TEMPLATE_ID };

/** 未登记策略时的基线：展示用默认值，不启动任何调度。 */
export const LOCAL_REVIEW_BASE_PROFILE: SchedulerProfile = {
  templateId: LOCAL_REVIEW_TEMPLATE_ID,
  cadenceMs: 24 * 60 * 60 * 1000,
  lookaheadMs: 0,
  waitingFollowUpMs: 0,
  misfireGraceMs: 0,
  dailySuggestionBudget: 1,
};

const PREVIEW_CHARS = 80;
const OVERDUE_STATES: ReadonlySet<CommitmentState> = new Set<CommitmentState>([
  "candidate",
  "confirmed",
  "active",
  "waiting",
]);

export interface ReviewCommitmentInput {
  readonly commitment: Commitment;
  readonly title: string;
}

export interface ReviewInboxInput {
  readonly item: InboxItem;
  readonly preview: string;
}

export interface ReviewActionInput {
  readonly plan_id: string;
  readonly safe_ref?: string | undefined;
  readonly revision: number;
  readonly action_type: LocalReviewActionEntry["action_type"];
  readonly execution_state: LocalReviewActionEntry["execution_state"];
  readonly verification: LocalReviewActionEntry["verification"];
  readonly needs_attention: boolean;
  readonly updated_at: string;
}

export interface BuildLocalReviewInput {
  readonly now: string;
  readonly request: LocalReviewRequest;
  readonly commitments: readonly ReviewCommitmentInput[];
  readonly inbox: readonly ReviewInboxInput[];
  readonly actions: readonly ReviewActionInput[];
  readonly accounts: readonly AccountConnection[];
  readonly facts: readonly PersonalFact[];
  /** 已被 tombstone 阻止的事实；只计入排除数量，不进入条目。 */
  readonly suppressedFacts?: ReadonlySet<string> | undefined;
  readonly policies: readonly AutomationPolicy[];
  /** 最近一条回顾投递；只用于工作台状态展示，不读取载荷。 */
  readonly latestDelivery?: DeliveryRecord | undefined;
}

function withinWindow(
  instant: string | undefined,
  request: LocalReviewRequest,
): boolean {
  if (instant === undefined) {
    return false;
  }
  const parsed = Date.parse(instant);
  return (
    parsed >= Date.parse(request.window.start_at) &&
    parsed < Date.parse(request.window.end_at)
  );
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function compareTimeDesc(left: string, right: string): number {
  const delta = Date.parse(right) - Date.parse(left);
  return delta === 0 ? 0 : delta < 0 ? -1 : 1;
}

function firstLine(content: string): string {
  for (const line of content.split(/\r?\n/u)) {
    const trimmed = line.trim();
    if (trimmed.length > 0) {
      return trimmed;
    }
  }
  return "";
}

export function assertLocalReviewRequest(request: LocalReviewRequest): void {
  if (!Number.isInteger(request.limit_per_source)) {
    throw new AppError("invalid_request", "回顾条目上限无效");
  }
  const startMs = Date.parse(request.window.start_at);
  const endMs = Date.parse(request.window.end_at);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
    throw new AppError("invalid_request", "回顾时间窗无效");
  }
  if (endMs - startMs > MAX_LOCAL_REVIEW_SPAN_MS[request.period]) {
    throw new AppError("invalid_request", "回顾时间窗超出周期上限");
  }
  if (request.sources.length === 0) {
    throw new AppError("invalid_request", "回顾至少选择一个来源");
  }
  if (new Set(request.sources).size !== request.sources.length) {
    throw new AppError("invalid_request", "回顾来源重复");
  }
}

function stateCounts(
  order: readonly string[],
  entries: readonly { readonly state: string }[],
): readonly LocalReviewCount[] {
  return order.map((key) => ({
    key,
    count: entries.filter((entry) => entry.state === key).length,
  }));
}

function stateOf(entry: LocalReviewEntry): string {
  return entry.kind === "actions" ? entry.execution_state : entry.state;
}

function summarize(
  source: LocalReviewSource,
  total: number,
  order: readonly string[],
  entries: readonly LocalReviewEntry[],
  limit: number,
  excludedByPurpose = 0,
): LocalReviewSourceSummary {
  const byState = entries.map((entry) => ({ state: stateOf(entry) }));
  return {
    source,
    total,
    entries: entries.slice(0, limit),
    truncated: entries.length > limit,
    counts: stateCounts(order, byState),
    excluded_by_purpose: excludedByPurpose,
  };
}

function commitmentEntries(
  input: BuildLocalReviewInput,
): readonly LocalReviewCommitmentEntry[] {
  const entries: LocalReviewCommitmentEntry[] = [];
  for (const candidate of input.commitments) {
    const { commitment } = candidate;
    const updated = withinWindow(commitment.updated_at, input.request);
    const due = withinWindow(commitment.due_at, input.request);
    if (!updated && !due) {
      continue;
    }
    entries.push({
      kind: "commitments",
      commitment_id: commitment.commitment_id,
      inbox_item_id: commitment.linked_inbox_item_ids[0],
      revision: commitment.revision,
      state: commitment.state,
      label: boundLabel(candidate.title),
      due_at: commitment.due_at,
      due_timezone: commitment.due_timezone,
      overdue:
        OVERDUE_STATES.has(commitment.state) &&
        isOverdue(commitment.due_at, input.now),
      reason: updated && due ? "updated_and_due" : updated ? "updated" : "due",
      updated_at: commitment.updated_at,
    });
  }
  return entries.sort((left, right) => {
    const byTime = compareTimeDesc(left.updated_at, right.updated_at);
    return byTime !== 0
      ? byTime
      : compareText(left.commitment_id, right.commitment_id);
  });
}

function inboxEntries(
  input: BuildLocalReviewInput,
): readonly LocalReviewInboxEntry[] {
  const entries: LocalReviewInboxEntry[] = [];
  for (const candidate of input.inbox) {
    const { item } = candidate;
    if (
      !withinWindow(item.received_at, input.request) &&
      !withinWindow(item.updated_at, input.request)
    ) {
      continue;
    }
    entries.push({
      kind: "inbox",
      inbox_item_id: item.inbox_item_id,
      revision: item.revision,
      state: item.state,
      source_kind: item.source.source_kind,
      source_trust: item.source_trust,
      preview: boundLabel(firstLine(candidate.preview), PREVIEW_CHARS),
      received_at: item.received_at,
      updated_at: item.updated_at,
    });
  }
  return entries.sort((left, right) => {
    const byTime = compareTimeDesc(left.received_at, right.received_at);
    return byTime !== 0
      ? byTime
      : compareText(left.inbox_item_id, right.inbox_item_id);
  });
}

function actionEntries(
  input: BuildLocalReviewInput,
): readonly LocalReviewActionEntry[] {
  const entries: LocalReviewActionEntry[] = [];
  const types = input.request.action_types;
  for (const candidate of input.actions) {
    if (!withinWindow(candidate.updated_at, input.request) ||
        (types !== undefined && !types.includes(candidate.action_type))) {
      continue;
    }
    entries.push({
      kind: "actions",
      plan_id: candidate.plan_id,
      safe_ref: candidate.safe_ref,
      revision: candidate.revision,
      action_type: candidate.action_type,
      execution_state: candidate.execution_state,
      verification: candidate.verification,
      needs_attention: candidate.needs_attention,
      updated_at: candidate.updated_at,
    });
  }
  return entries.sort((left, right) => {
    const byTime = compareTimeDesc(left.updated_at, right.updated_at);
    return byTime !== 0
      ? byTime
      : compareText(left.plan_id, right.plan_id);
  });
}

function accountEntries(input: BuildLocalReviewInput): readonly LocalReviewEntry[] {
  const entries: LocalReviewEntry[] = [];
  for (const account of input.accounts) {
    if (!withinWindow(account.updated_at, input.request)) {
      continue;
    }
    entries.push({
      kind: "accounts",
      account_id: account.account_id,
      revision: account.revision,
      state: account.state,
      health: account.health,
      updated_at: account.updated_at,
    });
  }
  return entries.sort((left, right) => {
    if (left.kind !== "accounts" || right.kind !== "accounts") {
      return 0;
    }
    const byTime = compareTimeDesc(left.updated_at, right.updated_at);
    return byTime !== 0
      ? byTime
      : compareText(left.account_id, right.account_id);
  });
}

interface FactSelection {
  readonly entries: readonly LocalReviewFactEntry[];
  readonly excluded: number;
}

function factEntries(input: BuildLocalReviewInput): FactSelection {
  const entries: LocalReviewFactEntry[] = [];
  let excluded = 0;
  for (const fact of input.facts) {
    const inWindow =
      withinWindow(fact.observed_at, input.request) ||
      withinWindow(fact.confirmed_at, input.request);
    if (!inWindow) {
      continue;
    }
    if (
      fact.state === "suppressed" ||
      input.suppressedFacts?.has(fact.fact_id) === true ||
      !fact.allowed_purposes.includes(input.request.purpose)
    ) {
      excluded += 1;
      continue;
    }
    entries.push({
      kind: "facts",
      fact_id: fact.fact_id,
      revision: fact.revision,
      generation: fact.generation,
      fact_kind: fact.kind,
      state: factStateAt(fact, input.now),
      observed_at: fact.observed_at,
      confirmed_at: fact.confirmed_at,
    });
  }
  entries.sort((left, right) => {
    const byTime = compareTimeDesc(left.observed_at, right.observed_at);
    return byTime !== 0
      ? byTime
      : compareText(left.fact_id, right.fact_id);
  });
  return { entries, excluded };
}

/**
 * 自动化策略只读投影：选择按 policy_id 升序的第一条 `local_review` 策略。
 *
 * 多策略并存时不会合并；本切片不创建 occurrence，也不排队通知。
 */
export function buildLocalReviewAutomation(
  now: string,
  policies: readonly AutomationPolicy[],
  latestDelivery?: DeliveryRecord | undefined,
): LocalReviewAutomation {
  const matched = policies
    .filter((policy) => policy.template_id === LOCAL_REVIEW_TEMPLATE_ID)
    .sort((left, right) => compareText(left.policy_id, right.policy_id))[0];
  if (matched === undefined) {
    return { configured: false, state: "unregistered", schedule: null };
  }
  const effective = profileForPolicy(LOCAL_REVIEW_BASE_PROFILE, matched.schedule);
  return {
    configured: true,
    state: matched.state,
    schedule: {
      cadence_ms: effective.cadenceMs,
      daily_suggestion_budget: effective.dailySuggestionBudget,
      quiet_hours:
        effective.quietHours === undefined
          ? null
          : {
              start_minute: effective.quietHours.startMinute,
              end_minute: effective.quietHours.endMinute,
              time_zone: effective.quietHours.timeZone,
            },
      quiet_now: isQuietHours(now, effective.quietHours),
      notification_mode: matched.schedule?.notification?.mode ?? "immediate",
      review: matched.schedule?.local_review ?? null,
      last_delivery:
        latestDelivery === undefined
          ? null
          : {
              state: latestDelivery.state,
              attempts: latestDelivery.attempts,
              updated_at: latestDelivery.updated_at,
              next_retry_at: latestDelivery.next_retry_at,
            },
    },
  };
}

export function buildLocalReview(input: BuildLocalReviewInput): LocalReviewView {
  assertLocalReviewRequest(input.request);
  const limit = input.request.limit_per_source;
  const summaries: LocalReviewSourceSummary[] = [];

  for (const source of input.request.sources) {
    if (source === "commitments") {
      const entries = commitmentEntries(input);
      summaries.push(
        summarize(source, entries.length, COMMITMENT_STATES, entries, limit),
      );
    } else if (source === "inbox") {
      const entries = inboxEntries(input);
      summaries.push(
        summarize(source, entries.length, INBOX_STATES, entries, limit),
      );
    } else if (source === "actions") {
      const entries = actionEntries(input);
      summaries.push(
        summarize(
          source,
          entries.length,
          ACTION_EXECUTION_STATES,
          entries,
          limit,
        ),
      );
    } else if (source === "accounts") {
      const entries = accountEntries(input);
      summaries.push(
        summarize(source, entries.length, ACCOUNT_STATES, entries, limit),
      );
    } else {
      const facts = factEntries(input);
      summaries.push(
        summarize(
          source,
          facts.entries.length,
          FACT_STATES,
          facts.entries,
          limit,
          facts.excluded,
        ),
      );
    }
  }

  return {
    generated_at: input.now,
    period: input.request.period,
    window: input.request.window,
    purpose: input.request.purpose,
    ...(input.request.action_types === undefined ? {} : { action_types: input.request.action_types }),
    sources: summaries,
    automation: buildLocalReviewAutomation(
      input.now,
      input.policies,
      input.latestDelivery,
    ),
    model: "none",
    external_effects: "none",
    model_calls: 0,
    connector_calls: 0,
  };
}
