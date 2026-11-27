/**
 * 今日页投影。
 *
 * 今日页不保存独立业务状态，每次从权威领域对象重建；
 * 候选事务只进入“待我确认”，不混入正式日程。
 */

import type { CommitmentState } from "../contracts/common.js";
import type { Commitment, InboxItem, PersonalFact } from "../contracts/entities.js";
import type {
  PrivateTodayAttentionView,
  PrivateTodayCommitmentView,
  PrivateTodayConfirmationView,
  PrivateTodayView,
  SafeTodaySummary,
  TodayCounts,
} from "../contracts/views.js";
import { isOverdue } from "./time.js";
import { factStateAt } from "./fact.js";

export interface TodayCommitmentInput {
  readonly commitment: Commitment;
  readonly title: string;
  readonly waitingFor?: string | undefined;
  readonly nextAction?: string | undefined;
}

export interface TodayInboxInput {
  readonly item: InboxItem;
  readonly label: string;
}

export interface TodaySource {
  readonly now: string;
  readonly commitments: readonly TodayCommitmentInput[];
  readonly inbox: readonly TodayInboxInput[];
  readonly facts: readonly PersonalFact[];
  readonly attention?: readonly PrivateTodayAttentionView[] | undefined;
}

const UPCOMING_STATES = new Set<CommitmentState>(["confirmed", "active", "waiting"]);

export function boundLabel(value: string, maximum = 200): string {
  const normalized = value.replace(/\s+/gu, " ").trim();
  if (normalized.length <= maximum) {
    return normalized;
  }
  return `${normalized.slice(0, maximum - 1)}…`;
}

function compareInstant(left: string | undefined, right: string | undefined): number {
  if (left === right) {
    return 0;
  }
  if (left === undefined) {
    return 1;
  }
  if (right === undefined) {
    return -1;
  }
  return Date.parse(left) - Date.parse(right);
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function sourceTrustOf(commitment: Commitment): Commitment["source_refs"][number]["source_trust"] | undefined {
  return commitment.source_refs[0]?.source_trust;
}

function toUpcoming(input: TodayCommitmentInput, now: string): PrivateTodayCommitmentView {
  const { commitment, title, waitingFor, nextAction } = input;
  return {
    commitment_id: commitment.commitment_id,
    title: boundLabel(title),
    kind: commitment.kind,
    state: commitment.state,
    due_at: commitment.due_at,
    due_timezone: commitment.due_timezone,
    due_confirmation: commitment.due_confirmation,
    overdue: isOverdue(commitment.due_at, now),
    waiting_for: waitingFor === undefined ? undefined : boundLabel(waitingFor),
    next_action: nextAction === undefined ? undefined : boundLabel(nextAction),
  };
}

interface ConfirmationEntry {
  readonly view: PrivateTodayConfirmationView;
  readonly sortAt: string;
}

function buildConfirmationEntries(source: TodaySource): readonly ConfirmationEntry[] {
  const entries: ConfirmationEntry[] = [];

  for (const input of source.commitments) {
    if (input.commitment.state !== "candidate") {
      continue;
    }
    entries.push({
      sortAt: input.commitment.created_at,
      view: {
        entity_kind: "commitment",
        entity_id: input.commitment.commitment_id,
        revision: input.commitment.revision,
        generation: input.commitment.generation,
        label: boundLabel(input.title),
        state: "candidate",
        source_trust: sourceTrustOf(input.commitment),
      },
    });
  }

  for (const input of source.inbox) {
    if (input.item.state !== "needs_review") {
      continue;
    }
    entries.push({
      sortAt: input.item.received_at,
      view: {
        entity_kind: "inbox_item",
        entity_id: input.item.inbox_item_id,
        revision: input.item.revision,
        generation: input.item.generation,
        label: boundLabel(input.label),
        state: input.item.state,
        source_trust: input.item.source_trust,
      },
    });
  }

  for (const fact of source.facts) {
    if (factStateAt(fact, source.now) !== "candidate") {
      continue;
    }
    entries.push({
      sortAt: fact.observed_at,
      view: {
        entity_kind: "fact",
        entity_id: fact.fact_id,
        revision: fact.revision,
        generation: fact.generation,
        label: "事实候选",
        state: "candidate",
        source_trust: fact.source_trust,
      },
    });
  }

  return entries.sort((left, right) => {
    const byTime = compareInstant(left.sortAt, right.sortAt);
    if (byTime !== 0) {
      return byTime;
    }
    const byKind = compareText(left.view.entity_kind, right.view.entity_kind);
    return byKind !== 0
      ? byKind
      : compareText(left.view.entity_id, right.view.entity_id);
  });
}

function buildAttention(source: TodaySource): readonly PrivateTodayAttentionView[] {
  const attention: PrivateTodayAttentionView[] = [...(source.attention ?? [])];

  for (const input of source.inbox) {
    if (input.item.state === "failed") {
      attention.push({
        entity_kind: "inbox_item",
        entity_id: input.item.inbox_item_id,
        code: input.item.parse_error_code ?? "internal_error",
        label: "收集项解析失败",
      });
    }
  }

  return attention.sort((left, right) => {
    const byCode = compareText(left.code, right.code);
    if (byCode !== 0) {
      return byCode;
    }
    return compareText(left.entity_id ?? "", right.entity_id ?? "");
  });
}

function buildCounts(
  source: TodaySource,
  upcoming: readonly PrivateTodayCommitmentView[],
  attention: readonly PrivateTodayAttentionView[],
): TodayCounts {
  return {
    inbox_needs_review: source.inbox.filter((input) => input.item.state === "needs_review")
      .length,
    commitment_candidates: source.commitments.filter(
      (input) => input.commitment.state === "candidate",
    ).length,
    fact_candidates: source.facts.filter((fact) => factStateAt(fact, source.now) === "candidate").length,
    commitments_upcoming: upcoming.length,
    needs_attention: attention.length,
  };
}

/**
 * 安全聚合只依赖状态与数量，不读取正文或标题，
 * 因此可给未来的 control-plane 使用而不构成内容出口。
 */
export function countToday(
  commitments: readonly Commitment[],
  inbox: readonly InboxItem[],
  facts: readonly PersonalFact[],
): TodayCounts {
  return {
    inbox_needs_review: inbox.filter((item) => item.state === "needs_review").length,
    commitment_candidates: commitments.filter((item) => item.state === "candidate").length,
    fact_candidates: facts.filter((fact) => fact.state === "candidate").length,
    commitments_upcoming: commitments.filter((item) => UPCOMING_STATES.has(item.state)).length,
    needs_attention: inbox.filter((item) => item.state === "failed").length,
  };
}

export function buildPrivateTodayView(source: TodaySource): PrivateTodayView {
  const upcoming = source.commitments
    .filter((input) => UPCOMING_STATES.has(input.commitment.state))
    .map((input) => toUpcoming(input, source.now))
    .sort((left, right) => {
      const byDue = compareInstant(left.due_at, right.due_at);
      if (byDue !== 0) {
        return byDue;
      }
      return compareText(left.commitment_id, right.commitment_id);
    });

  const confirmationEntries = buildConfirmationEntries(source);
  const needsConfirmation = confirmationEntries.map((entry) => entry.view);
  const needsAttention = buildAttention(source);
  const counts = buildCounts(source, upcoming, needsAttention);

  return {
    generated_at: source.now,
    upcoming,
    needs_confirmation: needsConfirmation,
    needs_attention: needsAttention,
    counts,
    suggestions: [],
  };
}

export function buildSafeTodaySummary(view: PrivateTodayView): SafeTodaySummary {
  return {
    generated_at: view.generated_at,
    needs_attention: view.counts.needs_attention > 0,
    counts: view.counts,
  };
}
