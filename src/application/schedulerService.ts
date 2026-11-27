/**
 * R10 首切片：有界调度与只读建议。
 *
 * 调度由宿主显式触发（tick），不启动 timer、不联网、不调用模型、不写外部系统。
 * 一次 tick 只做三件事：
 * 1. 对启用中的策略按固定周期补记录 occurrence（有上限、可重启去重）；
 * 2. 按补跑超期、静默时段、每日预算与容量决定是否产生建议；
 * 3. 建议只记录类型、不透明对象引用与去重键，不复制标题或正文。
 *
 * 建议不能授权任何外部动作；稍后/忽略只改建议自身状态，接受建议经正常受理创建收集项。
 */

import { AppError } from "../contracts/errors.js";
import type { AccountConnection, ActionPlan, ActionReceipt } from "../contracts/action.js";
import type {
  AutomationNotificationMode,
  AutomationOccurrence,
  AutomationOccurrenceStatus,
  Commitment,
  InboxItem,
  Suggestion,
  SuggestionKind,
  SuggestionSubjectKind,
} from "../contracts/entities.js";
import {
  makeAutomationOccurrenceId,
  makeCommitmentId,
  makeInboxItemId,
  makePlanId,
  makeSuggestionId,
  type AutomationId,
  type InboxItemId,
} from "../contracts/ids.js";
import {
  parseInput,
  snoozeSuggestionInputSchema,
  suggestionRefInputSchema,
} from "../contracts/schemas.js";
import { expectRevision } from "../domain/invariants.js";
import {
  acceptSuggestion,
  assertSchedulerProfile,
  dismissSuggestion,
  expireSuggestion,
  localDateKey,
  profileForPolicy,
  dueOccurrenceStarts,
  isQuietHours,
  reopenSuggestionIfDue,
  snoozeSuggestion,
  suggestionDedupeKey,
  utcDayBounds,
  type SchedulerProfile,
} from "../domain/scheduler.js";
import type { DomainTransaction } from "../ports/domainStore.js";
import type { CalendarSuggestionSnapshot, ReadCalendarSuggestions } from "./calendarSuggestionSource.js";
import { isInboxItemSuppressed, type InboxService } from "./inboxService.js";
import {
  queueSuggestionDigest,
  queueSuggestionNotification,
} from "./notificationService.js";
import {
  appendActivity,
  readObjectText,
  requireActor,
  runCommand,
  type ApplicationDeps,
} from "./support.js";

const DEFAULT_MAX_OCCURRENCES_PER_TICK = 8;
const DEFAULT_MAX_SUGGESTIONS_PER_OCCURRENCE = 10;
const DEFAULT_MAX_SUGGESTIONS_PER_TICK = 20;
const DEFAULT_MAX_CANDIDATES_PER_KIND = 20;
const DEFAULT_LIST_LIMIT = 200;
const DEFAULT_SUGGESTION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const ATTENTION_VERIFICATIONS: ReadonlySet<ActionReceipt["verification"]> =
  new Set(["mismatch", "unverified", "inconclusive"]);

export interface SchedulerOptions {
  readonly deps: ApplicationDeps;
  /** 接受建议时复用的正常受理入口；不在调度器内复制收集项写入逻辑。 */
  readonly inbox: InboxService;
  /** 宿主显式登记的调度模板；未登记的 policy.template_id 不会被调度。 */
  readonly profiles: readonly SchedulerProfile[];
  readonly calendar?: {
    readonly templateId: string;
    readonly read: ReadCalendarSuggestions;
    readonly only?: boolean;
  };
  readonly maxOccurrencesPerTick?: number | undefined;
  readonly maxSuggestionsPerOccurrence?: number | undefined;
  readonly maxSuggestionsPerTick?: number | undefined;
  readonly maxCandidatesPerKind?: number | undefined;
  /** 是否把新建议写入安全通知 outbox；默认 true，测试可关闭。 */
  readonly notify?: boolean | undefined;
  /** 建议保留期；超过后由 tick 标记 expired（默认 7 天）。 */
  readonly suggestionTtlMs?: number | undefined;
}

export interface SuggestionAcceptance {
  readonly suggestion: Suggestion;
  readonly inbox_item_id: InboxItemId;
}

export interface SchedulerTickSummary {
  readonly policies: number;
  readonly occurrences: number;
  readonly produced: number;
  readonly quiet: number;
  readonly budget: number;
  readonly misfire: number;
  readonly capacity: number;
  readonly unsupported: number;
  readonly already_recorded: number;
  readonly expired: number;
}

interface Candidate {
  readonly kind: SuggestionKind;
  readonly subject_kind: SuggestionSubjectKind;
  readonly subject_id: string;
  readonly subject_revision: number;
}

function candidateKey(candidate: Candidate): string {
  return suggestionDedupeKey(
    candidate.kind, candidate.subject_kind, candidate.subject_id, candidate.subject_revision,
  );
}

export interface BuildCandidatesInput {
  readonly now: string;
  readonly profile: SchedulerProfile;
  readonly maxPerKind: number;
  readonly commitments: readonly Commitment[];
  readonly inbox: readonly InboxItem[];
  readonly plans: readonly ActionPlan[];
  /** 与 plans 一一对应；缺失表示尚无回执。 */
  readonly receipts: readonly (ActionReceipt | undefined)[];
  readonly accounts: readonly AccountConnection[];
  readonly isEligible?: (candidate: Candidate) => boolean;
}

function assertPositiveInteger(value: number, field: string): number {
  if (!Number.isInteger(value) || value < 1) {
    throw new AppError("invalid_request", `${field} 无效`);
  }
  return value;
}

function planNeedsAttention(
  plan: ActionPlan,
  receipt: ActionReceipt | undefined,
): boolean {
  if (plan.execution_state === "unknown" || plan.execution_state === "failed") {
    return true;
  }
  return (
    receipt !== undefined && ATTENTION_VERIFICATIONS.has(receipt.verification)
  );
}

/** 刚录入或待复核的收集项仍需要处理。 */
function needsInboxReview(item: InboxItem): boolean {
  return item.state === "received" || item.state === "needs_review";
}

/**
 * 确定性候选生成：只读、按固定顺序、每类有上限。
 *
 * 候选只包含对象引用与 revision；跳过已有建议后才占用每类限额。
 * 过期扫描不传 isEligible，保留所有仍有效的来源。
 * 不读取对象正文，因此候选本身不携带标题、主题或收件人。
 */
export function buildSuggestionCandidates(
  input: BuildCandidatesInput,
): readonly Candidate[] {
  const nowMs = Date.parse(input.now);
  const byKind = new Map<SuggestionKind, Candidate[]>();
  const push = (candidate: Candidate): void => {
    const list = byKind.get(candidate.kind) ?? [];
    if (list.length >= input.maxPerKind || input.isEligible?.(candidate) === false) {
      return;
    }
    list.push(candidate);
    byKind.set(candidate.kind, list);
  };

  for (const commitment of input.commitments) {
    if (
      (commitment.state === "confirmed" || commitment.state === "active") &&
      commitment.due_at !== undefined &&
      Date.parse(commitment.due_at) - nowMs <= input.profile.lookaheadMs
    ) {
      push({
        kind: "deadline_due",
        subject_kind: "commitment",
        subject_id: commitment.commitment_id,
        subject_revision: commitment.revision,
      });
    }
    if (
      commitment.state === "waiting" &&
      nowMs - Date.parse(commitment.updated_at) >=
        input.profile.waitingFollowUpMs
    ) {
      push({
        kind: "waiting_followup",
        subject_kind: "commitment",
        subject_id: commitment.commitment_id,
        subject_revision: commitment.revision,
      });
    }
  }

  for (const item of input.inbox) {
    if (needsInboxReview(item)) {
      push({
        kind: "inbox_review",
        subject_kind: "inbox_item",
        subject_id: item.inbox_item_id,
        subject_revision: item.revision,
      });
    }
  }

  input.plans.forEach((plan, index) => {
    if (planNeedsAttention(plan, input.receipts[index])) {
      push({
        kind: "action_attention",
        subject_kind: "action_plan",
        subject_id: plan.plan_id,
        subject_revision: plan.revision,
      });
    }
  });

  for (const account of input.accounts) {
    if (
      account.state === "paused" ||
      account.state === "expired" ||
      account.state === "revoked"
    ) {
      push({
        kind: "account_health",
        subject_kind: "account",
        subject_id: account.account_id,
        subject_revision: account.revision,
      });
    }
  }

  const candidates: Candidate[] = [];
  for (const kind of [
    "deadline_due",
    "waiting_followup",
    "action_attention",
    "account_health",
    "inbox_review",
  ] as const) {
    const list = byKind.get(kind) ?? [];
    list.sort((left, right) =>
      left.subject_id < right.subject_id
        ? -1
        : left.subject_id > right.subject_id
          ? 1
          : 0,
    );
    candidates.push(...list);
  }
  return candidates;
}

export class SchedulerService {
  private readonly deps: ApplicationDeps;
  private readonly inbox: InboxService;
  private readonly profiles: ReadonlyMap<string, SchedulerProfile>;
  private readonly calendar: SchedulerOptions["calendar"];
  private readonly maxOccurrencesPerTick: number;
  private readonly maxSuggestionsPerOccurrence: number;
  private readonly maxSuggestionsPerTick: number;
  private readonly maxCandidatesPerKind: number;
  private readonly notify: boolean;
  private readonly suggestionTtlMs: number;

  constructor(options: SchedulerOptions) {
    this.deps = options.deps;
    this.inbox = options.inbox;
    this.calendar = options.calendar;
    this.profiles = new Map(
      options.profiles.map((profile) => {
        assertSchedulerProfile(profile);
        return [profile.templateId, profile] as const;
      }),
    );
    this.maxOccurrencesPerTick = assertPositiveInteger(
      options.maxOccurrencesPerTick ?? DEFAULT_MAX_OCCURRENCES_PER_TICK,
      "单次补跑上限",
    );
    this.maxSuggestionsPerOccurrence = assertPositiveInteger(
      options.maxSuggestionsPerOccurrence ??
        DEFAULT_MAX_SUGGESTIONS_PER_OCCURRENCE,
      "单次 occurrence 建议上限",
    );
    this.maxSuggestionsPerTick = assertPositiveInteger(
      options.maxSuggestionsPerTick ?? DEFAULT_MAX_SUGGESTIONS_PER_TICK,
      "单次 tick 建议上限",
    );
    this.maxCandidatesPerKind = assertPositiveInteger(
      options.maxCandidatesPerKind ?? DEFAULT_MAX_CANDIDATES_PER_KIND,
      "候选上限",
    );
    this.notify = options.notify ?? true;
    const ttl = options.suggestionTtlMs ?? DEFAULT_SUGGESTION_TTL_MS;
    if (!Number.isInteger(ttl) || ttl < 60_000) {
      throw new AppError("invalid_request", "建议保留期无效");
    }
    this.suggestionTtlMs = ttl;
  }

  tick(actor: unknown): SchedulerTickSummary {
    requireActor(actor);
    return runCommand(this.deps, "runAutomationTick", () =>
      this.deps.store.transaction((tx) => this.runTick(tx)),
    );
  }

  listSuggestions(actor: unknown): readonly Suggestion[] {
    requireActor(actor);
    return runCommand(this.deps, "listSuggestions", () =>
      this.deps.store.read((tx) => tx.listSuggestions(DEFAULT_LIST_LIMIT)),
    );
  }

  snooze(actor: unknown, input: unknown): Suggestion {
    requireActor(actor);
    const parsed = parseInput(snoozeSuggestionInputSchema, input);
    return runCommand(this.deps, "snoozeSuggestion", () =>
      this.deps.store.transaction((tx) => {
        const now = this.deps.clock.now();
        const suggestion = this.requireSuggestion(tx, parsed.suggestion_id);
        const next = snoozeSuggestion(
          suggestion,
          parsed.expected_revision,
          parsed.until,
          now,
        );
        tx.updateSuggestion(next, suggestion.revision);
        appendActivity(
          this.deps,
          tx,
          now,
          "suggestion.snoozed",
          "suggestion",
          next.suggestion_id,
          next.revision,
          1,
        );
        this.deps.logger.info("suggestion.snoozed", {
          suggestion_id: next.suggestion_id,
          revision: next.revision,
        });
        return next;
      }),
    );
  }

  dismiss(actor: unknown, input: unknown): Suggestion {
    requireActor(actor);
    const parsed = parseInput(suggestionRefInputSchema, input);
    return runCommand(this.deps, "dismissSuggestion", () =>
      this.deps.store.transaction((tx) => {
        const now = this.deps.clock.now();
        const suggestion = this.requireSuggestion(tx, parsed.suggestion_id);
        const next = dismissSuggestion(suggestion, parsed.expected_revision, now);
        tx.updateSuggestion(next, suggestion.revision);
        appendActivity(
          this.deps,
          tx,
          now,
          "suggestion.dismissed",
          "suggestion",
          next.suggestion_id,
          next.revision,
          1,
        );
        this.deps.logger.info("suggestion.dismissed", {
          suggestion_id: next.suggestion_id,
          revision: next.revision,
        });
        return next;
      }),
    );
  }

  /**
   * 接受建议：经正常受理创建一条 system 来源的私密收集项，然后标记建议 accepted。
   *
   * 来源复核、正文受理与建议更新共用事务；重复接受返回同一收集项。
   */
  accept(actor: unknown, input: unknown): SuggestionAcceptance {
    requireActor(actor);
    const parsed = parseInput(suggestionRefInputSchema, input);
    return runCommand(this.deps, "acceptSuggestion", () =>
      this.deps.store.transaction((tx) => {
        const suggestion = this.requireSuggestion(tx, parsed.suggestion_id);
        const suggestionId = suggestion.suggestion_id;
        const requestId = `suggestion-accept-${suggestionId}`;
        if (suggestion.status === "accepted") {
          const existing = tx.findCaptureRequest(requestId);
          if (existing === undefined) {
            throw new AppError("internal_error", "已接受建议缺少受理记录");
          }
          return { suggestion, inbox_item_id: existing.inbox_item_id };
        }

        const now = this.deps.clock.now();
        const next = acceptSuggestion(suggestion, parsed.expected_revision, now);
        const content = this.resolveAcceptText(tx, suggestion);
        const item = this.inbox.captureSystem(
          actor,
          { request_id: requestId, content, source_id: `suggestion:${suggestionId}` },
          tx,
        );
        tx.updateSuggestion(next, suggestion.revision);
        appendActivity(
          this.deps,
          tx,
          now,
          "suggestion.accepted",
          "suggestion",
          next.suggestion_id,
          next.revision,
          1,
        );
        this.deps.logger.info("suggestion.accepted", {
          suggestion_id: next.suggestion_id,
          revision: next.revision,
        });
        return { suggestion: next, inbox_item_id: item.inbox_item_id };
      }),
    );
  }

  /** 只读取被引用对象的文本；对象已不可用时失败关闭，不凭空生成内容。 */
  private resolveAcceptText(
    tx: DomainTransaction,
    suggestion: Suggestion,
  ): string {
    const bound = (text: string): string =>
      text.length > 4_000 ? text.slice(0, 4_000) : text;
    if (suggestion.subject_kind === "commitment") {
      const commitment = tx.findCommitment(
        makeCommitmentId(suggestion.subject_id),
      );
      if (commitment === undefined) {
        throw new AppError("precondition_failed", "关联事务已不可用");
      }
      const title = readObjectText(tx, commitment.title_ref, "");
      if (title.length === 0) {
        throw new AppError("precondition_failed", "关联事务标题已不可用");
      }
      return bound(title);
    }
    if (suggestion.subject_kind === "inbox_item") {
      const item = tx.findInboxItem(makeInboxItemId(suggestion.subject_id));
      if (item === undefined || isInboxItemSuppressed(tx, item) || !needsInboxReview(item)) {
        throw new AppError("precondition_failed", "关联收集项已不可用");
      }
      expectRevision(item.revision, suggestion.subject_revision);
      return bound(readObjectText(tx, item.content_ref, ""));
    }
    if (suggestion.subject_kind === "action_plan") {
      const plan = tx.findActionPlan(makePlanId(suggestion.subject_id));
      if (plan === undefined) {
        throw new AppError("precondition_failed", "关联行动计划已不可用");
      }
      return `待核对行动结果（${plan.safe_ref}）`;
    }
    if (suggestion.subject_kind === "calendar_event") {
      throw new AppError("precondition_failed", "请在工作台打开日程提案并批准");
    }
    const account = tx.findAccount(suggestion.subject_id);
    if (account === undefined) {
      throw new AppError("precondition_failed", "关联账户已不可用");
    }
    return "请检查账户连接状态";
  }

  private requireSuggestion(tx: DomainTransaction, id: string): Suggestion {
    const suggestion = tx.findSuggestion(makeSuggestionId(id));
    if (suggestion === undefined) {
      throw new AppError("precondition_failed", "建议不存在");
    }
    return suggestion;
  }

  private runTick(tx: DomainTransaction): SchedulerTickSummary {
    const now = this.deps.clock.now();
    const policies = tx.listAutomationPolicies();
    const summary = {
      policies: policies.length,
      occurrences: 0,
      produced: 0,
      quiet: 0,
      budget: 0,
      misfire: 0,
      capacity: 0,
      unsupported: 0,
      already_recorded: 0,
      expired: 0,
    };
    const commitments = tx.listCommitments();
    const inbox = tx.listInboxItems();
    const plans = tx.listActionPlans();
    const receipts = plans.map((plan) => tx.findReceiptByPlan(plan.plan_id));
    const accounts = tx.listAccounts();
    const calendar = this.calendar?.read(now, tx);
    // 过期扫描先于本 tick 的新建议生成，避免同一轮里先提后杀。
    summary.expired += this.expireStaleSuggestions(
      tx,
      now,
      { commitments, inbox, plans, receipts, accounts },
      calendar,
    );
    let occurrencesLeft = this.maxOccurrencesPerTick;
    let suggestionsLeft = this.maxSuggestionsPerTick;

    for (const policy of policies) {
      if (policy.state !== "enabled") {
        continue;
      }
      const baseProfile = this.profiles.get(policy.template_id);
      if (baseProfile === undefined) {
        summary.unsupported += 1;
        continue;
      }
      const profile = profileForPolicy(baseProfile, policy.schedule);
      if (occurrencesLeft <= 0) {
        break;
      }
      const starts = dueOccurrenceStarts(
        profile,
        policy.created_at,
        now,
        occurrencesLeft,
      );
      let policyProduced = 0;
      let notifiableProduced = 0;
      const usesCalendar = policy.template_id === this.calendar?.templateId;
      const calendarOnly = usesCalendar && this.calendar?.only === true;

      for (const start of starts) {
        if (occurrencesLeft <= 0) {
          break;
        }
        occurrencesLeft -= 1;
        summary.occurrences += 1;

        if (tx.findAutomationOccurrence(policy.policy_id, start) !== undefined) {
          summary.already_recorded += 1;
          continue;
        }

        const dayBounds = utcDayBounds(start);
        const producedToday = tx.countProducedOccurrences(
          policy.policy_id,
          dayBounds.from,
          dayBounds.to,
        );
        const status = this.classifyOccurrence(
          profile,
          start,
          now,
          producedToday,
          suggestionsLeft,
          tx.countSuggestions() >= this.deps.limits.maxSuggestions,
        );
        if (status !== "produced") {
          this.recordOccurrence(tx, policy.policy_id, start, status, 0);
          if (status === "quiet") {
            summary.quiet += 1;
          } else if (status === "budget") {
            summary.budget += 1;
          } else if (status === "misfire") {
            summary.misfire += 1;
          } else {
            summary.capacity += 1;
          }
          continue;
        }
        // 保留本周期，下一次完整读取后可沿用既有的补跑窗口。
        if (calendarOnly && calendar?.complete !== true) continue;

        const existing = new Map(
          tx.listSuggestions(this.deps.limits.maxSuggestions).map((item) => [item.dedupe_key, item]),
        );
        const isEligible = (candidate: Candidate): boolean => {
          const previous = existing.get(candidateKey(candidate));
          return previous === undefined || reopenSuggestionIfDue(previous, now) !== undefined;
        };
        const candidates = calendarOnly ? [] : [...buildSuggestionCandidates({
          now,
          profile,
          maxPerKind: this.maxCandidatesPerKind,
          commitments,
          inbox,
          plans,
          receipts,
          accounts,
          isEligible,
        })];
        if (usesCalendar && calendar?.complete === true) {
          const upcoming = [...calendar.events]
            .sort(([, left], [, right]) => left.start_ms - right.start_ms)
            .map(([id]): Candidate => ({
              kind: "calendar_upcoming", subject_kind: "calendar_event", subject_id: id, subject_revision: 1,
            }));
          candidates.push(...upcoming.filter(isEligible).slice(0, this.maxCandidatesPerKind));
        }
        const mode = policy.schedule?.notification?.mode ?? "immediate";
        const { produced, notifiable } = this.produceSuggestions(
          tx,
          policy.policy_id,
          candidates,
          Math.min(this.maxSuggestionsPerOccurrence, suggestionsLeft),
          now,
          mode,
          existing,
        );
        suggestionsLeft -= produced;
        policyProduced += produced;
        notifiableProduced += notifiable;
        summary.produced += produced;
        this.recordOccurrence(
          tx,
          policy.policy_id,
          start,
          "produced",
          produced,
        );
      }

      if (
        notifiableProduced > 0 &&
        (policy.schedule?.notification?.mode ?? "immediate") === "digest"
      ) {
        const open = tx
          .listSuggestionsByPolicy(policy.policy_id)
          .filter(
            (item) =>
              item.subject_kind !== "calendar_event" &&
              (item.status === "proposed" || item.status === "snoozed"),
          );
        const countOf = (kind: string): number =>
          open.filter((item) => item.kind === kind).length;
        const dayKey = localDateKey(
          now,
          policy.schedule?.notification?.time_zone ?? "UTC",
        );
        queueSuggestionDigest(
          this.deps,
          tx,
          policy.policy_id,
          {
            open_count: open.length,
            deadline_count: countOf("deadline_due"),
            inbox_count: countOf("inbox_review"),
            action_count: countOf("action_attention"),
            account_count: countOf("account_health"),
          },
          dayKey,
          now,
        );
      }
      if (policyProduced > 0) {
        appendActivity(
          this.deps,
          tx,
          now,
          "automation.tick",
          "automation",
          policy.policy_id,
          policy.revision,
          1,
        );
      }
    }

    this.deps.logger.info("automation.tick", { count: summary.produced });
    return summary;
  }

  /**
   * 标记不再需要关注的建议。
   *
   * 判据：来源不再有效、来源版本变化，或超过保留期。
   * 终态（accepted/dismissed/expired）保持不动；snoozed 在主体失效时同样过期。
   */
  private expireStaleSuggestions(
    tx: DomainTransaction,
    now: string,
    input: {
      readonly commitments: readonly Commitment[];
      readonly inbox: readonly InboxItem[];
      readonly plans: readonly ActionPlan[];
      readonly receipts: readonly (ActionReceipt | undefined)[];
      readonly accounts: readonly AccountConnection[];
    },
    calendar: CalendarSuggestionSnapshot | undefined,
  ): number {
    const open = tx.listAutomationPolicies()
      .flatMap((policy) => tx.listSuggestionsByPolicy(policy.policy_id))
      // 健康提案由 HealthImprovementService 根据故障恢复状态管理生命周期。
      .filter((suggestion) => suggestion.kind !== "improvement_health")
      .filter((suggestion) => suggestion.status === "proposed" || suggestion.status === "snoozed");
    if (open.length === 0) return 0;

    const openKeys = new Set(open.map((suggestion) => suggestion.dedupe_key));
    const liveKeys = new Set(
      buildSuggestionCandidates({
        now,
        profile: {
          templateId: "expiry_scan",
          cadenceMs: 60_000,
          // 过期扫描只看“对象当前是否仍值得关注”，不能用业务窗口误杀。
          lookaheadMs: Number.MAX_SAFE_INTEGER,
          waitingFollowUpMs: 0,
          misfireGraceMs: 0,
          dailySuggestionBudget: 1,
        },
        maxPerKind: openKeys.size,
        isEligible: (candidate) => openKeys.has(candidateKey(candidate)),
        commitments: input.commitments,
        inbox: input.inbox,
        plans: input.plans,
        receipts: input.receipts,
        accounts: input.accounts,
      }).map(candidateKey),
    );
    let expired = 0;
    const nowMs = Date.parse(now);
    for (const suggestion of open) {
      const isCalendar = suggestion.subject_kind === "calendar_event";
      const sourceChanged = isCalendar
        ? calendar?.complete === true && !calendar.events.has(suggestion.subject_id)
        : !liveKeys.has(suggestion.dedupe_key);
      const exceededTtl = (!isCalendar || calendar === undefined) &&
        nowMs - Date.parse(suggestion.proposed_at) > this.suggestionTtlMs;
      if (!sourceChanged && !exceededTtl) {
        continue;
      }
      const next = expireSuggestion(suggestion, suggestion.revision, now);
      tx.updateSuggestion(next, suggestion.revision);
      appendActivity(
        this.deps,
        tx,
        now,
        "suggestion.expired",
        "suggestion",
        next.suggestion_id,
        next.revision,
        1,
      );
      this.deps.logger.info("suggestion.expired", {
        suggestion_id: next.suggestion_id,
        revision: next.revision,
      });
      expired += 1;
    }
    return expired;
  }

  private classifyOccurrence(
    profile: SchedulerProfile,
    start: string,
    now: string,
    producedToday: number,
    suggestionsLeft: number,
    suggestionsFull: boolean,
  ): AutomationOccurrenceStatus {
    if (
      Date.parse(now) - Date.parse(start) >
      profile.cadenceMs + profile.misfireGraceMs
    ) {
      return "misfire";
    }
    if (isQuietHours(start, profile.quietHours)) {
      return "quiet";
    }
    if (producedToday >= profile.dailySuggestionBudget) {
      return "budget";
    }
    if (suggestionsFull || suggestionsLeft <= 0) {
      return "capacity";
    }
    return "produced";
  }

  private recordOccurrence(
    tx: DomainTransaction,
    policyId: AutomationId,
    start: string,
    status: AutomationOccurrenceStatus,
    suggestionCount: number,
  ): AutomationOccurrence {
    const occurrence: AutomationOccurrence = {
      occurrence_id: makeAutomationOccurrenceId(
        this.deps.ids.next("occurrence"),
      ),
      policy_id: policyId,
      occurrence_start: start,
      status,
      suggestion_count: suggestionCount,
      created_at: this.deps.clock.now(),
    };
    tx.insertAutomationOccurrence(occurrence);
    return occurrence;
  }

  /**
   * 写入或重新提出建议；返回本次实际新增/重开的数量。
   *
   * 同一 dedupe_key 已被忽略时不再提出；snoozed 到期则原地重开同一建议，
   * 保留 id 与修订历史，避免制造重复对象。
   */
  private produceSuggestions(
    tx: DomainTransaction,
    policyId: AutomationId,
    candidates: readonly Candidate[],
    limit: number,
    now: string,
    mode: AutomationNotificationMode,
    existing: ReadonlyMap<string, Suggestion>,
  ): { produced: number; notifiable: number } {
    let produced = 0;
    let notifiable = 0;
    let openCount = [...existing.values()]
      .filter(
        (item) => item.subject_kind !== "calendar_event" &&
          (item.status === "proposed" || item.status === "snoozed"),
      ).length;
    for (const candidate of candidates) {
      if (produced >= limit) {
        break;
      }
      if (tx.countSuggestions() >= this.deps.limits.maxSuggestions) {
        break;
      }
      const dedupeKey = candidateKey(candidate);
      const canNotify = candidate.subject_kind !== "calendar_event";
      const previous = existing.get(dedupeKey);
      if (previous !== undefined) {
        const reopened = reopenSuggestionIfDue(previous, now);
        if (reopened === undefined) {
          continue;
        }
        tx.updateSuggestion(reopened, previous.revision);
        if (canNotify && this.notify && mode === "immediate") {
          queueSuggestionNotification(this.deps, tx, reopened, openCount, now);
        }
        this.logProposed(reopened);
        produced += 1;
        if (canNotify) notifiable += 1;
        continue;
      }
      const suggestion: Suggestion = {
        suggestion_id: makeSuggestionId(this.deps.ids.next("suggestion")),
        revision: 1,
        policy_id: policyId,
        kind: candidate.kind,
        subject_kind: candidate.subject_kind,
        subject_id: candidate.subject_id,
        subject_revision: candidate.subject_revision,
        dedupe_key: dedupeKey,
        status: "proposed",
        proposed_at: now,
        updated_at: now,
      };
      tx.insertSuggestion(suggestion);
      if (canNotify) openCount += 1;
      if (canNotify && this.notify && mode === "immediate") {
        queueSuggestionNotification(this.deps, tx, suggestion, openCount, now);
      }
      appendActivity(
        this.deps,
        tx,
        now,
        "suggestion.proposed",
        "suggestion",
        suggestion.suggestion_id,
        suggestion.revision,
        1,
      );
      this.logProposed(suggestion);
      produced += 1;
      if (canNotify) notifiable += 1;
    }
    return { produced, notifiable };
  }

  private logProposed(suggestion: Suggestion): void {
    this.deps.logger.info("suggestion.proposed", {
      suggestion_id: suggestion.suggestion_id,
      revision: suggestion.revision,
    });
  }
}
