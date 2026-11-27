import {
  delegationOutcomeSchema,
  delegationRunKey,
  delegationRunSchema,
  delegationSelectionSchema,
  delegationTaskSchema,
  type AgentDelegationRecord,
  type AgentDelegationSafeSummary,
  type AgentDelegationView,
  type DelegationSourcePreview,
  type DelegationTask,
  type DelegationRun,
  type DelegationSelection,
  type DelegationStartFailure,
} from "../contracts/agentDelegation.js";
import type { PairedDeviceActor } from "../contracts/common.js";
import { AppError } from "../contracts/errors.js";
import { makeWorkItemId } from "../contracts/ids.js";
import { parseInput } from "../contracts/schemas.js";
import { requireActivePairedDevice } from "../domain/device.js";
import { DelegationNotStartedError, type AgentDelegationRunner, type OpenDelegationSource, type SearchCodexSessions } from "../ports/agentDelegationRunner.js";
import type { DomainTransaction } from "../ports/domainStore.js";
import { mobileAgentWorkItemIsForgotten } from "./mobileAgentWorkItem.js";
import { readPrivateTextLines } from "./privateTextWindow.js";
import { actorKey, requirePairedDeviceActor, type ApplicationDeps } from "./support.js";

type Snapshot = Pick<DelegationTask, "snapshot_id" | "files">;
type CompletedDelegation = Extract<AgentDelegationRecord, { state: "completed" }>;
type PendingDelegation = Extract<AgentDelegationRecord, { state: "dispatching" | "unknown" }>;
type CodexSessionCandidate = { id: string; label: string; matched_by: "magpie" | "workbench" };
const DEFAULT_CODEX_SESSION_OPTIONS = 6;
const MAGPIE_SESSION_SEARCH_MINIMUM = 12;

export class AgentDelegationService {
  private readonly touched = new Set<string>();

  constructor(
    private readonly deps: ApplicationDeps,
    private readonly runners: readonly AgentDelegationRunner[],
    private readonly searchCodexSessions?: SearchCodexSessions,
  ) {}

  /** The host supplies a brief and its approved snapshot manifest, never the whole conversation. */
  propose(actor: PairedDeviceActor, requestId: string, input: unknown): AgentDelegationRecord {
    const task = parseInput(delegationTaskSchema, input);
    const recommendation = task.recommendation;
    const recommendedRunner = recommendation === undefined
      ? undefined
      : this.runners.find(({ executor }) => executor === recommendation.executor);
    if (recommendation !== undefined && recommendedRunner === undefined) {
      throw new AppError("precondition_failed", "推荐的执行 Agent 不可用");
    }
    if (recommendation?.model !== undefined &&
        !recommendedRunner?.models.get(recommendation.model)?.includes(recommendation.effort ?? "")) {
      throw new AppError("precondition_failed", "推荐的模型或思考强度不可用");
    }
    const record = this.deps.store.transaction((tx) => {
      const workItemId = this.requireOrigin(tx, actor, requestId);
      const recommended = task.recommendation?.resume_delegation_id;
      if (recommended !== undefined) {
        const runner = this.runners.find(({ executor }) => executor === "codex");
        if (task.recommendation?.executor !== "codex" || runner === undefined ||
            !canResume(this.requireRecord(tx, actor, recommended), task, runner)) {
          throw new AppError("precondition_failed", "推荐的 Codex 会话已不可用");
        }
      }
      const existing = tx.listAgentDelegations(requestId).find((record) =>
        JSON.stringify(record.task) === JSON.stringify(task));
      if (existing !== undefined) return existing;
      const record: AgentDelegationRecord = {
        id: this.deps.ids.next("operation"), request_id: requestId, work_item_id: workItemId,
        revision: 1, updated_at: this.deps.clock.now(), state: "proposed", task,
      };
      tx.insertAgentDelegation(record);
      return record;
    });
    this.touched.add(record.id);
    return record;
  }

  availableExecutors(): readonly DelegationSelection["executor"][] {
    return this.runners.filter(({ models }) => [...models.values()].some((efforts) => efforts.length > 0))
      .map(({ executor }) => executor);
  }

  availableModels(executor: DelegationSelection["executor"]): readonly {
    readonly id: string;
    readonly efforts: readonly string[];
  }[] {
    const models = this.runners.find((runner) => runner.executor === executor)?.models;
    return models === undefined
      ? []
      : [...models].flatMap(([id, efforts]) => efforts.length === 0 ? [] : [{ id, efforts }]);
  }

  async findCodexSessions(
    actor: PairedDeviceActor, requestId: string, snapshot: Snapshot, query: string,
    {
      signal, includeHistory = false, maxSessions = DEFAULT_CODEX_SESSION_OPTIONS,
    }: { signal?: AbortSignal | undefined; includeHistory?: boolean; maxSessions?: number } = {},
  ): Promise<readonly CodexSessionCandidate[]> {
    const readCandidates = () => this.deps.store.read((tx) => {
      this.requireOrigin(tx, actor, requestId);
      const runner = this.runners.find(({ executor }) => executor === "codex");
      return runner === undefined ? [] : this.codexSessions(tx, actorKey(actor), snapshot, runner);
    });
    signal?.throwIfAborted();
    let candidates = readCandidates();
    if (candidates.length === 0) return [];
    const terms = [...new Set(query.toLowerCase().match(/\S+/gu) ?? [])];
    const score = (brief: string) => {
      const text = brief.toLowerCase();
      return terms.filter((term) => text.includes(term)).length;
    };
    const localMatch = terms.length > 0 && candidates.some(({ task }) => score(task.brief) === terms.length);
    const matches = new Map<string, number>();
    if (this.searchCodexSessions !== undefined && (includeHistory || !localMatch)) {
      const ids = await this.searchCodexSessions(
        query,
        signal,
        Math.max(MAGPIE_SESSION_SEARCH_MINIMUM, maxSessions),
      ).catch(() => []);
      signal?.throwIfAborted();
      ids.forEach((id, index) => matches.set(id, index));
      candidates = readCandidates();
    }
    const ranked = candidates.map((candidate) => {
      const rank = matches.get(candidate.run.session_ref);
      return { candidate, rank: rank ?? Infinity, matched: rank !== undefined, score: score(candidate.task.brief) };
    }).sort((left, right) => {
      if (left.rank !== right.rank) return left.rank - right.rank;
      return right.score - left.score;
    });
    const sessions = new Map<string, CodexSessionCandidate>();
    for (const { candidate, matched } of ranked) {
      if (sessions.has(candidate.run.session_ref)) continue;
      sessions.set(candidate.run.session_ref, {
        id: candidate.id, label: candidate.task.brief.slice(0, 80), matched_by: matched ? "magpie" : "workbench",
      });
      if (sessions.size === maxSessions) break;
    }
    return [...sessions.values()];
  }

  private codexSessions(
    tx: DomainTransaction, owner: string, snapshot: Snapshot, runner: AgentDelegationRunner,
  ): CompletedDelegation[] {
    const candidates = tx.listCompletedCodexDelegations(owner, snapshot.snapshot_id, runner.profile_id);
    if (candidates.length === 0) return [];
    const held = new Set(tx.listOpenAgentDelegationSessions("codex", runner.profile_id));
    return candidates
      .filter((candidate): candidate is CompletedDelegation => canResume(candidate, snapshot, runner) &&
        !held.has(candidate.run.session_ref) &&
        !mobileAgentWorkItemIsForgotten(tx, makeWorkItemId(candidate.work_item_id)));
  }

  confirmationOptions(tx: DomainTransaction, record: AgentDelegationRecord): AgentDelegationView["options"] {
    if (
      record.state !== "proposed" &&
      (record.state !== "not_started" || record.reason !== "session_unavailable")
    ) return undefined;
    const owner = tx.findMobileAgentRequest(record.request_id)?.actor_key;
    const recommended = record.task.recommendation?.resume_delegation_id;
    return this.runners.flatMap((runner) => {
      const models = [...runner.models].flatMap(([id, efforts]) => efforts.length === 0 ? [] : [{ id, efforts }]);
      if (models.length === 0) return [];
      const previous = runner.executor === "codex" && owner !== undefined
        ? this.codexSessions(tx, owner, record.task, runner)
        : tx.listAgentDelegationsForWorkItem(record.work_item_id);
      const preferred = previous.find(({ id }) => id === recommended);
      const sessions = new Map<string, { id: string; label: string }>();
      for (const candidate of preferred === undefined ? previous : [preferred, ...previous]) {
        if (canResume(candidate, record.task, runner) && !sessions.has(candidate.run.session_ref)) {
          sessions.set(candidate.run.session_ref, { id: candidate.id, label: candidate.task.brief.slice(0, 80) });
          if (runner.executor === "codex" && sessions.size === DEFAULT_CODEX_SESSION_OPTIONS) break;
        }
      }
      return [{ executor: runner.executor, models, sessions: [...sessions.values()] }];
    });
  }

  canCancel(record: AgentDelegationRecord): boolean {
    return record.state === "running" && this.findRunner(record)?.cancel !== undefined;
  }

  canSteer(record: AgentDelegationRecord): boolean {
    return record.state === "running" && this.findRunner(record)?.steer !== undefined;
  }

  list(actor: PairedDeviceActor, requestId: string): readonly AgentDelegationRecord[] {
    return this.deps.store.read((tx) => {
      this.requireOrigin(tx, actor, requestId);
      return tx.listAgentDelegations(requestId);
    });
  }

  async readSource(
    actor: PairedDeviceActor, requestId: string, id: string, index: number,
    openSource: OpenDelegationSource, signal?: AbortSignal,
  ): Promise<DelegationSourcePreview> {
    signal?.throwIfAborted();
    const selected = this.deps.store.read((tx) => {
      const record = this.requireRecord(tx, actor, id, requestId);
      if (record.state !== "completed") throw new AppError("precondition_failed", "引用未就绪");
      const source = record.result.sources[index - 1];
      const file = record.task.files.find(({ path }) => path === source?.path);
      if (source === undefined || file?.version === undefined) throw new AppError("precondition_failed", "这个引用没有可预览的文件版本");
      return { source, snapshotId: record.task.snapshot_id, version: file.version };
    });
    const { path, line } = selected.source;
    const file = openSource(selected.snapshotId, path, selected.version);
    try {
      const lines = await readPrivateTextLines(file, Math.max(1, line - 5), line + 5, signal);
      file.verify();
      if (!lines.some(({ number }) => number === line)) throw new AppError("precondition_failed", "文件中没有这一行");
      this.deps.store.read((tx) => this.requireRecord(tx, actor, id, requestId));
      return { path, line, lines };
    } finally {
      file.close();
    }
  }

  async start(
    actor: PairedDeviceActor, id: string, input: unknown, requestId?: string, openSource?: OpenDelegationSource,
  ): Promise<AgentDelegationRecord> {
    const selection = parseInput(delegationSelectionSchema, input);
    const dispatch = this.deps.store.transaction((tx) => {
      const record = this.requireRecord(tx, actor, id, requestId);
      if (record.state !== "proposed") {
        const retryAfterFailedSession = record.state === "not_started" &&
          record.reason === "session_unavailable" &&
          JSON.stringify(record.selection) !== JSON.stringify(selection);
        if (!retryAfterFailedSession) {
          if (JSON.stringify(record.selection) !== JSON.stringify(selection)) {
            throw new AppError("request_id_conflict");
          }
          return { record };
        }
      }

      const runner = this.runners.find(({ executor }) => executor === selection.executor);
      if (!runner?.models.get(selection.model)?.includes(selection.effort)) {
        throw new AppError("precondition_failed", "所选执行器、模型或思考强度不可用");
      }
      const sessionRef = this.resumeSession(tx, actor, record, selection, runner);
      if (openSource !== undefined) {
        for (const { path, version } of record.task.files) {
          if (version !== undefined) openSource(record.task.snapshot_id, path, version).close();
        }
      }
      const pending: AgentDelegationRecord = {
        id: record.id,
        request_id: record.request_id,
        work_item_id: record.work_item_id,
        task: record.task,
        ...this.nextRevision(record),
        selection,
        profile_id: runner.profile_id,
        state: "dispatching",
        ...(sessionRef !== undefined && runner.findStartedRun !== undefined ? { start_session_ref: sessionRef } : {}),
      };
      tx.updateAgentDelegation(pending);
      return { record: pending, runner, sessionRef };
    });
    if (dispatch.runner === undefined) {
      this.touched.add(dispatch.record.id);
      return dispatch.record;
    }

    const { record, runner, sessionRef } = dispatch;
    let run: DelegationRun | undefined;
    let startFailure: DelegationStartFailure | undefined;
    try {
      const task = {
        delegation_id: record.id, brief: record.task.brief, snapshot_id: record.task.snapshot_id,
        model: selection.model, effort: selection.effort,
        ...(sessionRef === undefined ? {} : { session_ref: sessionRef }),
      };
      const started = runner.findStartedRun === undefined ? await runner.start(task)
        : await runner.start(task, (session) => {
          const boundSession = parseInput(delegationRunSchema.shape.session_ref, session);
          if (sessionRef !== undefined && sessionRef !== boundSession) throw new AppError("verification_mismatch");
          this.deps.store.transaction((tx) => {
            const current = this.requireRecord(tx, actor, id);
            if (current.state !== "dispatching") {
              throw new AppError("precondition_failed");
            }
            if (current.start_session_ref === boundSession) return;
            if (current.start_session_ref !== undefined) throw new AppError("verification_mismatch");
            if (tx.listOpenAgentDelegationSessions(runner.executor, runner.profile_id).includes(boundSession)) {
              throw new AppError("run_already_active");
            }
            tx.updateAgentDelegation({ ...current, ...this.nextRevision(current), start_session_ref: boundSession });
          });
        });
      const parsed = delegationRunSchema.parse(started);
      if (sessionRef === undefined || parsed.session_ref === sessionRef) run = parsed;
    } catch (error) {
      if (error instanceof DelegationNotStartedError) {
        if (error.code === "run_already_active") {
          this.deps.store.transaction((tx) => {
            const current = this.requireRecord(tx, actor, id);
            if (current.state !== "dispatching") return;
            const { request_id, work_item_id, task } = current;
            tx.updateAgentDelegation({ id, request_id, work_item_id, task, ...this.nextRevision(current), state: "proposed" });
          });
          throw error;
        }
        startFailure = error.reason;
      }
    }

    const startedRecord = this.deps.store.transaction((tx) => {
      const current = this.requireRecord(tx, actor, id);
      if (current.state !== "dispatching") return current;
      const { start_session_ref, ...dispatchFields } = current;
      const linkedRun = run !== undefined &&
        (start_session_ref === undefined || start_session_ref === run.session_ref) &&
        !tx.hasAgentDelegationRun(delegationRunKey(selection.executor, current.profile_id, run)) ? run : undefined;
      const fields = { ...dispatchFields, ...this.nextRevision(current) };
      let next: AgentDelegationRecord;
      if (startFailure !== undefined) next = { ...fields, state: "not_started", reason: startFailure };
      else if (linkedRun === undefined) next = { ...fields, state: "unknown", start_session_ref };
      else next = { ...fields, state: "running", run: linkedRun };
      tx.updateAgentDelegation(next);
      return next;
    });
    this.touched.add(startedRecord.id);
    return startedRecord;
  }

  async reconcile(actor: PairedDeviceActor, id: string, requestId?: string): Promise<AgentDelegationRecord> {
    const current = this.deps.store.read((tx) => this.requireRecord(tx, actor, id, requestId));
    const record = current.state === "dispatching" || current.state === "unknown"
      ? await this.recoverStart(actor, current)
      : current;
    if (record.state !== "running" && record.state !== "cancel_requested") {
      this.touched.add(record.id);
      return record;
    }
    const runner = this.findRunner(record);
    if (runner === undefined) throw new AppError("verification_unavailable");
    const received = await runner.lookup(record.run).catch(() => {
      throw new AppError("verification_unavailable");
    });
    if (received === undefined) {
      this.touched.add(record.id);
      return record;
    }
    const outcome = delegationOutcomeSchema.safeParse(received);
    if (!outcome.success || !sameRun(outcome.data.run, record.run)) {
      throw new AppError("verification_mismatch");
    }

    const reconciled = this.deps.store.transaction((tx) => {
      const current = this.requireRecord(tx, actor, id);
      if (current.state !== "running" && current.state !== "cancel_requested") return current;
      if (!sameRun(outcome.data.run, current.run)) throw new AppError("verification_mismatch");
      const fields = { ...current, ...this.nextRevision(current) };
      const result = outcome.data;
      let next: AgentDelegationRecord;
      if (result.state === "running") {
        if (current.state !== "running" || result.progress.sequence <= (current.progress?.sequence ?? 0)) return current;
        next = { ...fields, progress: result.progress };
      } else if (result.state !== "completed") {
        next = { ...fields, state: result.state };
      } else if ((result.reported_model !== undefined && result.reported_model !== current.selection.model) ||
          (result.reported_effort !== undefined && result.reported_effort !== current.selection.effort)) {
        next = { ...fields, state: "failed" };
      } else {
        const lines = new Map(current.task.files.map((file) => [file.path, file.lines]));
        const sources = result.sources.filter((source) => source.line <= (lines.get(source.path) ?? 0));
        next = {
          ...fields, state: "completed",
          result: {
            answer: result.answer, sources, unverified_source_count: result.sources.length - sources.length,
            reported_model: result.reported_model, reported_effort: result.reported_effort,
          },
        };
      }
      tx.updateAgentDelegation(next);
      return next;
    });
    this.touched.add(reconciled.id);
    return reconciled;
  }

  private async recoverStart(actor: PairedDeviceActor, record: PendingDelegation): Promise<AgentDelegationRecord> {
    const session = record.start_session_ref;
    if (session === undefined) return record;
    const runner = this.findRunner(record);
    if (runner?.findStartedRun === undefined) throw new AppError("verification_unavailable");
    const found = await runner.findStartedRun(session, record.id).catch(() => {
      throw new AppError("verification_unavailable");
    });
    if (found === undefined) return record;
    const parsed = delegationRunSchema.safeParse(found);
    if (!parsed.success || parsed.data.session_ref !== session) throw new AppError("verification_mismatch");

    return this.deps.store.transaction((tx) => {
      const current = this.requireRecord(tx, actor, record.id);
      if (current.state !== "dispatching" && current.state !== "unknown") return current;
      if (current.start_session_ref !== session ||
          tx.hasAgentDelegationRun(delegationRunKey(current.selection.executor, current.profile_id, parsed.data))) {
        throw new AppError("verification_mismatch");
      }
      const { start_session_ref: _session, ...fields } = current;
      const next = { ...fields, ...this.nextRevision(current), state: "running" as const, run: parsed.data };
      tx.updateAgentDelegation(next);
      return next;
    });
  }

  async cancel(actor: PairedDeviceActor, id: string, requestId?: string): Promise<void> {
    const pending = this.deps.store.transaction((tx) => {
      const record = this.requireRecord(tx, actor, id, requestId);
      if (record.state !== "running") return undefined;
      const runner = this.findRunner(record);
      if (runner?.cancel === undefined) throw new AppError("precondition_failed", "执行器不支持停止");
      tx.updateAgentDelegation({ ...record, ...this.nextRevision(record), state: "cancel_requested" });
      return { runner, run: record.run };
    });
    if (pending === undefined) {
      this.touched.add(id);
      return;
    }
    this.touched.add(id);
    try {
      await pending.runner.cancel?.(pending.run);
    } catch {
      // The interrupt may have been received. Reconcile the exact turn for its final state.
    }
  }

  async steer(
    actor: PairedDeviceActor, id: string, text: string, steerId: string, requestId?: string,
  ): Promise<void> {
    const pending = this.deps.store.read((tx) => {
      const record = this.requireRecord(tx, actor, id, requestId);
      if (record.state !== "running") throw new AppError("precondition_failed", "这次委派当前不能补充要求");
      const runner = this.findRunner(record);
      if (runner?.steer === undefined) throw new AppError("precondition_failed", "执行器不支持补充要求");
      return { steer: runner.steer.bind(runner), run: record.run };
    });
    await pending.steer(pending.run, text, steerId);
  }

  /** Host-only receipt for acceptance: no task text, paths, session or run identifiers. */
  summary(): readonly AgentDelegationSafeSummary[] {
    return this.deps.store.read((tx) => {
      const summaries: AgentDelegationSafeSummary[] = [];
      for (const id of this.touched) {
        const record = tx.findAgentDelegation(id);
        if (record === undefined) continue;
        if (record.state === "proposed") {
          summaries.push({ state: record.state });
          continue;
        }
        const currentSession = "run" in record ? record.run.session_ref :
          "start_session_ref" in record ? record.start_session_ref : undefined;
        const previous = record.selection.session.mode === "resume"
          ? tx.findAgentDelegation(record.selection.session.delegation_id)
          : undefined;
        const previousSession = previous !== undefined && "run" in previous ? previous.run.session_ref : undefined;
        summaries.push({
          state: record.state,
          executor: record.selection.executor,
          session_mode: record.selection.session.mode,
          ...(record.selection.session.mode === "resume"
            ? { reused_session: currentSession !== undefined && currentSession === previousSession }
            : {}),
          ...(record.state === "completed" ? { source_count: record.result.sources.length } : {}),
        });
      }
      return summaries;
    });
  }

  private findRunner(record: Exclude<AgentDelegationRecord, { state: "proposed" }>): AgentDelegationRunner | undefined {
    return this.runners.find(({ executor, profile_id }) =>
      executor === record.selection.executor && profile_id === record.profile_id);
  }

  private resumeSession(
    tx: DomainTransaction, actor: PairedDeviceActor, record: AgentDelegationRecord,
    selection: DelegationSelection, runner: AgentDelegationRunner,
  ): string | undefined {
    if (selection.session.mode === "new") return undefined;
    const previous = this.requireRecord(tx, actor, selection.session.delegation_id);
    if (!canResume(previous, record.task, runner)) {
      throw new AppError("precondition_failed", "该执行会话不可用于本次委派");
    }
    if (runner.executor === "codex" &&
        tx.listOpenAgentDelegationSessions(runner.executor, runner.profile_id).includes(previous.run.session_ref)) {
      throw new AppError("run_already_active", "该 Codex 会话还有一条正在执行或待核对的委派");
    }
    return previous.run.session_ref;
  }

  private requireRecord(tx: DomainTransaction, actor: PairedDeviceActor, id: string, requestId?: string): AgentDelegationRecord {
    const record = tx.findAgentDelegation(id);
    if (record === undefined || (requestId !== undefined && record.request_id !== requestId) ||
        this.requireOrigin(tx, actor, record.request_id) !== record.work_item_id) {
      throw new AppError("precondition_failed", "委派任务不可用");
    }
    return record;
  }

  private requireOrigin(tx: DomainTransaction, actor: PairedDeviceActor, requestId: string): string {
    const verified = requirePairedDeviceActor(actor);
    requireActivePairedDevice(tx.findDevice(verified.device_id));
    const origin = tx.findMobileAgentRequest(requestId);
    if (origin?.work_item_id === undefined || origin.actor_key !== actorKey(verified) ||
        tx.findMobileAgentWorkItem(origin.work_item_id)?.actor_key !== origin.actor_key ||
        mobileAgentWorkItemIsForgotten(tx, origin.work_item_id)) {
      throw new AppError("precondition_failed", "原对话不可用");
    }
    return origin.work_item_id;
  }

  private nextRevision(record: AgentDelegationRecord): Pick<AgentDelegationRecord, "revision" | "updated_at"> {
    return { revision: record.revision + 1, updated_at: this.deps.clock.now() };
  }
}

function sameRun(left: DelegationRun, right: DelegationRun): boolean {
  return left.session_ref === right.session_ref && left.run_ref === right.run_ref;
}

function canResume(record: AgentDelegationRecord, snapshot: Snapshot, runner: AgentDelegationRunner): record is CompletedDelegation {
  return record.state === "completed" && record.selection.executor === runner.executor &&
    record.profile_id === runner.profile_id && sameSnapshot(record.task, snapshot);
}

function sameSnapshot(left: Snapshot, right: Snapshot): boolean {
  if (left.snapshot_id !== right.snapshot_id || left.files.length !== right.files.length) return false;
  const files = new Map(left.files.map((file) => [file.path, file]));
  return right.files.every((file) => {
    const previous = files.get(file.path);
    return previous?.lines === file.lines && previous.version === file.version;
  });
}

export function agentDelegationView(record: AgentDelegationRecord, canPreviewSources = false): AgentDelegationView {
  const { brief, snapshot_label, recommendation } = record.task;
  const summary = { id: record.id, brief, snapshot_label, recommendation, state: record.state };
  if (record.state === "proposed") return summary;
  const { executor, model, effort, session } = record.selection;
  return {
    ...summary,
    settings: { executor, model, effort, session_mode: session.mode },
    ...(record.state === "not_started" ? { start_failure: record.reason } : {}),
    ...((record.state === "dispatching" || record.state === "unknown") && record.start_session_ref !== undefined
      ? { can_check_start: true as const } : {}),
    ...(record.state === "running" && record.progress !== undefined ? { progress: record.progress } : {}),
    ...(record.state === "completed" ? {
      result: {
        ...record.result,
        sources: record.result.sources.map((source, index) => {
          const hasVersion = record.task.files.some(({ path, version }) => path === source.path && version !== undefined);
          return canPreviewSources && hasVersion ? {
            ...source,
            href: `/mobile/agent/${encodeURIComponent(record.request_id)}/delegation/${encodeURIComponent(record.id)}/source/${index + 1}/page`,
          } : source;
        }),
      },
    } : {}),
  };
}
