/** LATER-01：把安全失败聚合为有界、可审阅的改进提案。 */

import { createHash } from "node:crypto";
import { AppError } from "../contracts/errors.js";
import type {
  HealthImprovementIncident,
  HealthImprovementSignal,
  HealthImprovementTickSummary,
} from "../contracts/healthImprovement.js";
import { healthImprovementIncidentSchema } from "../contracts/healthImprovement.js";
import type {
  AutomationPolicy,
  Suggestion,
  SuggestionPrompt,
} from "../contracts/entities.js";
import { makeSuggestionId, type AutomationId } from "../contracts/ids.js";
import { expireSuggestion, isQuietHours, localDateKey } from "../domain/scheduler.js";
import type { DomainTransaction } from "../ports/domainStore.js";
import { requireActor, type ApplicationDeps } from "./support.js";

const DEFAULT_DAILY_BUDGET = 3;
const DEFAULT_MAX_PROPOSALS_PER_TICK = 2;
const DEFAULT_MAX_OPEN_PROPOSALS = 20;

const SOURCE_LABELS = {
  email: "邮箱",
  course: "课程平台",
  message: "消息平台",
} as const;

export interface HealthImprovementOptions {
  readonly deps: ApplicationDeps;
  readonly policyId: AutomationId;
  readonly maxProposalsPerTick?: number | undefined;
  readonly maxOpenProposals?: number | undefined;
}

function positiveInteger(value: number, field: string): number {
  if (!Number.isInteger(value) || value < 1) {
    throw new AppError("invalid_request", `${field}无效`);
  }
  return value;
}

function parseIncident(json: string): HealthImprovementIncident {
  try {
    return healthImprovementIncidentSchema.parse(JSON.parse(json) as unknown);
  } catch {
    throw new AppError("internal_error", "健康改进事件记录无效");
  }
}

function signalKey(signal: Pick<
  HealthImprovementSignal,
  "source_kind" | "failure_state" | "code"
>): string {
  return createHash("sha256")
    .update(
      `${signal.source_kind}\u0000${signal.failure_state}\u0000${signal.code}`,
      "utf8",
    )
    .digest("hex");
}

function incidentId(key: string, revision: number): string {
  const digest = createHash("sha256")
    .update(`${key}\u0000${revision}`, "utf8")
    .digest("hex");
  return `health_${digest.slice(0, 32)}_${revision}`;
}

function requestId(key: string, revision: number): string {
  return `health_${key.slice(0, 24)}_${revision}`;
}

function failureSignals(
  failures: ReturnType<DomainTransaction["listObservationFailures"]>,
): readonly HealthImprovementSignal[] {
  const signals = new Map<string, HealthImprovementSignal>();
  for (const failure of failures) {
    const base = {
      source_kind: failure.source_kind,
      failure_state: failure.state,
      code: failure.code,
    } as const;
    const key = signalKey(base);
    const existing = signals.get(key);
    signals.set(key, {
      signal_key: key,
      ...base,
      failure_count: (existing?.failure_count ?? 0) + 1,
    });
  }
  return [...signals.values()].sort((left, right) =>
    left.signal_key.localeCompare(right.signal_key)
  );
}

function proposalContent(incident: HealthImprovementIncident): Pick<
  SuggestionPrompt,
  "title" | "overview" | "facts" | "action_steps" | "prompt"
> {
  const source = SOURCE_LABELS[incident.source_kind];
  const state = incident.failure_state === "dead_letter" ? "连续失败" : "暂时失败";
  return {
    title: `${source}连接需要检查`,
    overview: `${state} ${incident.failure_count} 次，错误类型为 ${incident.code}。`,
    facts: [
      `状态：${state}`,
      `错误码：${incident.code}`,
      `来源 ${source}，当前 ${incident.failure_count} 次`,
    ],
    action_steps: [
      "核对受影响连接当前是否可用",
      "检查最近一次配置或授权变化",
      "给出最小改进方案，暂不修改配置或权限",
    ],
    prompt: [
      `请调查工作台中${source}连接的这次健康异常。`,
      `只使用稳定状态、错误码（${incident.code}）和次数（${incident.failure_count}），不要读取或展示消息、邮件、课程正文、收件人、事件标识或原始失败日志。`,
      "先说明影响范围和最可能原因，再给出一个最小、可回退的改进方案。",
      "本阶段只调研和准备；不要修改代码、配置、权限，也不要连接真实平台或执行外部写。",
    ].join("\n"),
  };
}

export class HealthImprovementService {
  private readonly deps: ApplicationDeps;
  private readonly policyId: AutomationId;
  private readonly maxProposalsPerTick: number;
  private readonly maxOpenProposals: number;

  constructor(options: HealthImprovementOptions) {
    this.deps = options.deps;
    this.policyId = options.policyId;
    this.maxProposalsPerTick = positiveInteger(
      options.maxProposalsPerTick ?? DEFAULT_MAX_PROPOSALS_PER_TICK,
      "单次健康提案上限",
    );
    this.maxOpenProposals = positiveInteger(
      options.maxOpenProposals ?? DEFAULT_MAX_OPEN_PROPOSALS,
      "健康提案总队列上限",
    );
  }

  tick(actor: unknown): HealthImprovementTickSummary {
    requireActor(actor);
    const now = this.deps.clock.now();
    return this.deps.store.transaction((tx) => {
      const policy = tx.findAutomationPolicy(this.policyId);
      if (policy === undefined) {
        throw new AppError("precondition_failed", "个人关注策略不存在");
      }
      return this.runTick(tx, policy, now);
    });
  }

  private runTick(
    tx: DomainTransaction,
    policy: AutomationPolicy,
    now: string,
  ): HealthImprovementTickSummary {
    const summary = {
      signals: 0,
      active: 0,
      proposed: 0,
      quiet: 0,
      budget: 0,
      capacity: 0,
      already_proposed: 0,
      recovered: 0,
    };
    const signals = failureSignals(
      tx.listObservationFailures(this.deps.limits.maxObservationFailures),
    );
    const present = new Set(signals.map((signal) => signal.signal_key));
    const latestByKey = new Map<string, HealthImprovementIncident>();
    for (const json of tx.listHealthImprovementIncidents()) {
      const incident = parseIncident(json);
      const previous = latestByKey.get(incident.signal_key);
      if (previous === undefined || incident.revision > previous.revision) {
        latestByKey.set(incident.signal_key, incident);
      }
    }

    for (const [key, incident] of latestByKey) {
      if (incident.recovered_at !== undefined || present.has(key)) continue;
      const recovered = { ...incident, recovered_at: now };
      tx.updateHealthImprovementIncident(
        incident.incident_id,
        JSON.stringify(recovered),
        incident.revision,
        now,
      );
      this.expireLinkedSuggestion(tx, incident, now);
      summary.recovered += 1;
    }

    const active: HealthImprovementIncident[] = [];
    for (const signal of signals) {
      summary.signals += 1;
      const previous = latestByKey.get(signal.signal_key);
      let incident: HealthImprovementIncident;
      if (previous === undefined || previous.recovered_at !== undefined) {
        const revision = (previous?.revision ?? 0) + 1;
        const id = incidentId(signal.signal_key, revision);
        incident = {
          incident_id: id,
          signal_key: signal.signal_key,
          revision,
          source_kind: signal.source_kind,
          failure_state: signal.failure_state,
          code: signal.code,
          failure_count: signal.failure_count,
          first_seen_at: now,
          last_seen_at: now,
          observation_count: 1,
        };
        tx.insertHealthImprovementIncident(
          id,
          signal.signal_key,
          revision,
          JSON.stringify(incident),
          now,
        );
      } else {
        incident = {
          ...previous,
          failure_count: signal.failure_count,
          last_seen_at: now,
          observation_count: previous.observation_count + 1,
        };
        tx.updateHealthImprovementIncident(
          incident.incident_id,
          JSON.stringify(incident),
          incident.revision,
          now,
        );
      }
      active.push(incident);
    }
    summary.active = active.length;

    if (policy.state !== "enabled") return summary;
    const quietHours = policy.schedule?.quiet_hours;
    if (
      quietHours !== undefined &&
      isQuietHours(now, {
        startMinute: quietHours.start_minute,
        endMinute: quietHours.end_minute,
        timeZone: quietHours.time_zone,
      })
    ) {
      summary.quiet = active.filter((incident) =>
        incident.suggestion_id === undefined
      ).length;
      return summary;
    }

    const current = tx.listSuggestions(this.deps.limits.maxSuggestions);
    const healthSuggestions = current.filter(
      (suggestion) => suggestion.kind === "improvement_health",
    );
    let open = healthSuggestions.filter(
      (suggestion) =>
        suggestion.status === "proposed" || suggestion.status === "snoozed",
    ).length;
    const timeZone = quietHours?.time_zone ?? "UTC";
    const today = localDateKey(now, timeZone);
    let producedToday = healthSuggestions.filter(
      (suggestion) => localDateKey(suggestion.proposed_at, timeZone) === today,
    ).length;
    const dailyBudget =
      policy.schedule?.daily_suggestion_budget ?? DEFAULT_DAILY_BUDGET;

    for (const incident of active) {
      if (incident.suggestion_id !== undefined) {
        summary.already_proposed += 1;
        continue;
      }
      if (summary.proposed >= this.maxProposalsPerTick) break;
      if (producedToday >= dailyBudget) {
        summary.budget += 1;
        continue;
      }
      if (open >= this.maxOpenProposals) {
        summary.capacity += 1;
        continue;
      }
      this.publishProposal(tx, policy, incident, now);
      producedToday += 1;
      open += 1;
      summary.proposed += 1;
    }
    return summary;
  }

  private publishProposal(
    tx: DomainTransaction,
    policy: AutomationPolicy,
    incident: HealthImprovementIncident,
    now: string,
  ): void {
    const suggestionId = makeSuggestionId(this.deps.ids.next("suggestion"));
    const suggestion: Suggestion = {
      suggestion_id: suggestionId,
      revision: 1,
      policy_id: policy.policy_id,
      kind: "improvement_health",
      subject_kind: "health_signal",
      subject_id: incident.incident_id,
      subject_revision: incident.revision,
      dedupe_key: `improvement_health|${incident.signal_key}|${incident.revision}`,
      status: "proposed",
      proposed_at: now,
      updated_at: now,
    };
    tx.insertSuggestion(suggestion);

    const content = proposalContent(incident);
    const prompt: SuggestionPrompt = {
      prompt_id: `prompt_${suggestionId}_1`,
      suggestion_id: suggestion.suggestion_id,
      suggestion_revision: suggestion.revision,
      kind: suggestion.kind,
      time_bucket: "attention",
      ordinal: 1,
      ...content,
      request_id: requestId(incident.signal_key, incident.revision),
      status: "proposed",
      created_at: now,
    };
    tx.insertSuggestionPrompt(prompt);
    tx.insertSuggestionPromptRun({
      suggestion_id: suggestion.suggestion_id,
      suggestion_revision: suggestion.revision,
      status: "completed",
      prompt_count: 1,
      created_at: now,
    });
    tx.updateHealthImprovementIncident(
      incident.incident_id,
      JSON.stringify({
        ...incident,
        suggestion_id: suggestion.suggestion_id,
        prompt_id: prompt.prompt_id,
      }),
      incident.revision,
      now,
    );
    this.deps.logger.info("suggestion.proposed", {
      suggestion_id: suggestion.suggestion_id,
      revision: suggestion.revision,
    });
  }

  private expireLinkedSuggestion(
    tx: DomainTransaction,
    incident: HealthImprovementIncident,
    now: string,
  ): void {
    if (incident.suggestion_id === undefined) return;
    const suggestion = tx.findSuggestion(incident.suggestion_id as Suggestion["suggestion_id"]);
    if (
      suggestion === undefined ||
      (suggestion.status !== "proposed" && suggestion.status !== "snoozed")
    ) {
      return;
    }
    tx.updateSuggestion(
      expireSuggestion(suggestion, suggestion.revision, now),
      suggestion.revision,
    );
  }
}
