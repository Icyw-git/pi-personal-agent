/**
 * Lane 受理、run 生命周期与安全状态。
 *
 * application 只依赖 LaneSessionFactory；Pi 细节在 adapters/pi。
 * 权威文本只留在内存中的私有字段，不进 RunRecord、日志、安全事件或错误。
 */

import { AppError, isAppError } from "../contracts/errors.js";
import type { ErrorCode } from "../contracts/errors.js";
import type {
  InputQueueSnapshot,
  Lane,
  RequestRecord,
  RunRecord,
  RunState,
  SafeRunEventSink,
  SafeRunStatus,
} from "../contracts/lane.js";
import type { Purpose } from "../contracts/common.js";
import type {
  MobileAgentContext,
  MobileAgentImageInput,
  MobileAgentModelOption,
  MobileAgentModelSettings,
} from "../contracts/mobile.js";
import { makeRunId, type RunId } from "../contracts/ids.js";
import {
  laneAbortInputSchema,
  laneInputSchema,
  laneStatusInputSchema,
  laneSteerInputSchema,
  mobileAgentModelSettingsInputSchema,
  parseInput,
} from "../contracts/schemas.js";
import type {
  LaneSession,
  LaneSessionFactory,
  LaneRuntimeEvent,
  LaneToolDefinition,
  PrivateLaneSessionCheckpoint,
  RetryProgress,
} from "../ports/laneRunner.js";
import {
  digestParts,
  requireActionActor,
  type ActionActor,
  type ApplicationDeps,
} from "./support.js";

export interface SubmitLaneOptions {
  readonly actor: unknown;
  readonly signal?: AbortSignal | undefined;
  readonly onResponseReset?: (() => void) | undefined;
  readonly onDelta?: ((delta: string) => void) | undefined;
  readonly onResponseCommitted?: ((text: string) => void) | undefined;
  readonly onInputQueue?: ((queue: InputQueueSnapshot) => void) | undefined;
  readonly onToolProgress?:
    | ((event: Extract<LaneRuntimeEvent, {
        type: "tool_started" | "tool_finished";
      }>) => void)
    | undefined;
  readonly onRetry?: ((retry: RetryProgress) => void) | undefined;
  readonly onContextProgress?: ((context: MobileAgentContext | undefined) => void) | undefined;
  /** 仅由可信组合根为本次 private run 注入宿主登记的工具面。 */
  readonly private_tools?: readonly LaneToolDefinition[] | undefined;
  readonly private_native_file_tools?: true | undefined;
  /** 仅由可信组合根为本次 public run 注入宿主登记的工具面。 */
  readonly public_tools?: readonly LaneToolDefinition[] | undefined;
  /** 同一 WorkItem 上一次已结算的 Pi session；只由宿主传入。 */
  readonly private_checkpoint?: PrivateLaneSessionCheckpoint | undefined;
  /** Move to this Pi entry after restore; null resets before the first user turn. */
  readonly private_branch_from_entry_id?: string | null | undefined;
  readonly private_model_settings?: MobileAgentModelSettings | undefined;
  readonly public_model_settings?: MobileAgentModelSettings | undefined;
}

export interface SubmitLaneResult {
  readonly request: RequestRecord;
  readonly run: RunRecord;
}

export interface ConversationServiceOptions {
  readonly deps: ApplicationDeps;
  readonly sessions: LaneSessionFactory;
  readonly safeEvents?: SafeRunEventSink | undefined;
}

interface RequestEntry {
  readonly digest: string;
  readonly actor_key: string;
  record: RequestRecord;
  run_id?: RunId | undefined;
}

interface RunEntry {
  record: RunRecord;
  session: LaneSession;
  authoritative_text?: string | undefined;
  readonly onResponseReset?: (() => void) | undefined;
  readonly onDelta?: ((delta: string) => void) | undefined;
  readonly onResponseCommitted?: ((text: string) => void) | undefined;
  readonly onInputQueue?: SubmitLaneOptions["onInputQueue"];
  readonly onToolProgress?: SubmitLaneOptions["onToolProgress"];
  readonly onRetry?: SubmitLaneOptions["onRetry"];
  readonly onContextProgress?: SubmitLaneOptions["onContextProgress"];
}

interface PendingSubmission {
  readonly digest: string;
  readonly actor_key: string;
  readonly promise: Promise<SubmitLaneResult>;
}

type ParsedLaneInput = ReturnType<typeof laneInputSchema.parse>;

function runnerKindFor(lane: "public" | "private"): RunRecord["runner_kind"] {
  return lane === "private" ? "private-pi" : "public-pi";
}

function terminal(state: RunState): boolean {
  return (
    state === "settled" ||
    state === "failed" ||
    state === "cancelled" ||
    state === "interrupted" ||
    state === "needs_review"
  );
}

export class ConversationService {
  private readonly deps: ApplicationDeps;
  private readonly sessions: LaneSessionFactory;
  private readonly safeEvents: SafeRunEventSink | undefined;
  private readonly requests = new Map<string, RequestEntry>();
  private readonly pendingSubmissions = new Map<string, PendingSubmission>();
  private readonly runs = new Map<RunId, RunEntry>();
  private readonly runsByRequest = new Map<string, RunEntry>();
  private readonly publicSessions = new Map<string, LaneSession>();
  private readonly contextMaintenance = new AbortController();
  private closed = false;

  constructor(options: ConversationServiceOptions) {
    this.deps = options.deps;
    this.sessions = options.sessions;
    this.safeEvents = options.safeEvents;
  }

  async submit(
    input: unknown,
    options: SubmitLaneOptions,
  ): Promise<SubmitLaneResult> {
    this.assertOpen();
    options.signal?.throwIfAborted();
    const parsed = parseInput(laneInputSchema, input);
    const actor = requireActionActor(options.actor);
    const actorKey = this.actorKey(actor);
    const digest = this.requestDigest(
      actorKey,
      parsed.origin,
      parsed.lane,
      parsed.purpose,
      parsed.input,
      parsed.images,
      parsed.session_id,
      options.private_model_settings,
      options.public_model_settings,
    );

    const existing = this.requests.get(parsed.request_id);
    if (existing !== undefined) {
      this.assertOwner(existing.actor_key, actorKey);
      if (existing.digest !== digest) {
        throw new AppError("request_id_conflict");
      }
      const run = this.runForRequest(parsed.request_id);
      return { request: existing.record, run };
    }

    const pending = this.pendingSubmissions.get(parsed.request_id);
    if (pending !== undefined) {
      this.assertOwner(pending.actor_key, actorKey);
      if (pending.digest !== digest) {
        throw new AppError("request_id_conflict");
      }
      return pending.promise;
    }

    const work = this.beginSubmit(
      parsed,
      actor,
      actorKey,
      digest,
      options.onResponseReset,
      options.onDelta,
      options.onResponseCommitted,
      options.onInputQueue,
      options.onToolProgress,
      options.onRetry,
      options.onContextProgress,
      options.private_checkpoint,
      options.private_branch_from_entry_id,
      options.private_tools,
      options.private_native_file_tools,
      options.public_tools,
      options.private_model_settings,
      options.public_model_settings,
      options.signal,
    );
    const reservation: PendingSubmission = {
      digest,
      actor_key: actorKey,
      promise: work,
    };
    this.pendingSubmissions.set(parsed.request_id, reservation);
    try {
      return await work;
    } finally {
      if (this.pendingSubmissions.get(parsed.request_id) === reservation) {
        this.pendingSubmissions.delete(parsed.request_id);
      }
    }
  }

  private async beginSubmit(
    parsed: ParsedLaneInput,
    actor: ActionActor,
    actorKey: string,
    digest: string,
    onResponseReset: SubmitLaneOptions["onResponseReset"],
    onDelta: SubmitLaneOptions["onDelta"],
    onResponseCommitted: SubmitLaneOptions["onResponseCommitted"],
    onInputQueue: SubmitLaneOptions["onInputQueue"],
    onToolProgress: SubmitLaneOptions["onToolProgress"],
    onRetry: SubmitLaneOptions["onRetry"],
    onContextProgress: SubmitLaneOptions["onContextProgress"],
    privateCheckpoint: SubmitLaneOptions["private_checkpoint"],
    privateBranchFromEntryId: SubmitLaneOptions["private_branch_from_entry_id"],
    privateTools: SubmitLaneOptions["private_tools"],
    nativeFileTools: SubmitLaneOptions["private_native_file_tools"],
    publicTools: SubmitLaneOptions["public_tools"],
    privateModelSettings: SubmitLaneOptions["private_model_settings"],
    publicModelSettings: SubmitLaneOptions["public_model_settings"],
    signal: SubmitLaneOptions["signal"],
  ): Promise<SubmitLaneResult> {
    if (
      parsed.lane !== "private" &&
      ((privateTools?.length ?? 0) > 0 || nativeFileTools === true)
    ) {
      throw new AppError("invalid_request", "私有工具只能进入 private lane");
    }
    if (parsed.lane !== "private" && privateCheckpoint !== undefined) {
      throw new AppError("invalid_request", "会话快照只能进入 private lane");
    }
    if (parsed.lane !== "private" && privateBranchFromEntryId !== undefined) {
      throw new AppError("invalid_request", "Pi 分支点只能进入 private lane");
    }
    if (parsed.lane !== "public" && publicTools !== undefined) {
      throw new AppError("invalid_request", "公开工具只能进入 public lane");
    }
    if (parsed.lane !== "private" && privateModelSettings !== undefined) {
      throw new AppError("invalid_request", "模型设置只能进入 private lane");
    }
    if (parsed.lane !== "public" && publicModelSettings !== undefined) {
      throw new AppError("invalid_request", "公开模型设置只能进入 public lane");
    }
    const session = await this.openSession(
      parsed.lane,
      parsed.session_id,
      privateCheckpoint,
      privateBranchFromEntryId,
      privateTools,
      nativeFileTools,
      publicTools,
      privateModelSettings,
      publicModelSettings,
      onContextProgress !== undefined,
    );
    if (session.isActive()) {
      throw new AppError("run_already_active");
    }

    const now = this.deps.clock.now();
    const runId = makeRunId(this.deps.ids.next("run"));
    const diagnostics = session.diagnostics();
    const runRecord: RunRecord = {
      run_id: runId,
      request_id: parsed.request_id,
      runner_kind: runnerKindFor(parsed.lane),
      session_ref: session.session_ref,
      profile_id:
        parsed.lane === "private"
          ? this.sessions.private_profile_id
          : this.sessions.public_profile_id,
      state: "active",
      started_at: now,
      retry_count: 0,
      model_config_id: `${diagnostics.provider_id}/${diagnostics.model_id}`,
    };
    const requestRecord: RequestRecord = {
      request_id: parsed.request_id,
      origin: parsed.origin,
      lane: parsed.lane,
      actor,
      purpose: parsed.purpose,
      state: "running",
      correlation_refs: [
        { kind: "request", id: parsed.request_id },
        { kind: "run", id: runId },
      ],
      created_at: now,
      updated_at: now,
    };
    const entry: RequestEntry = {
      digest,
      actor_key: actorKey,
      record: requestRecord,
      run_id: runId,
    };
    const runEntry: RunEntry = {
      record: runRecord,
      session,
      ...(onResponseReset === undefined ? {} : { onResponseReset }),
      ...(onDelta === undefined ? {} : { onDelta }),
      ...(onResponseCommitted === undefined ? {} : { onResponseCommitted }),
      ...(onInputQueue === undefined ? {} : { onInputQueue }),
      ...(onToolProgress === undefined ? {} : { onToolProgress }),
      ...(onRetry === undefined ? {} : { onRetry }),
      ...(onContextProgress === undefined ? {} : { onContextProgress }),
    };
    this.requests.set(parsed.request_id, entry);
    this.runs.set(runId, runEntry);
    this.runsByRequest.set(parsed.request_id, runEntry);
    session.subscribe((event) => {
      this.handleEvent(runEntry, event);
    });
    if (parsed.lane === "public" && parsed.session_id !== undefined) {
      this.publicSessions.set(parsed.session_id, session);
    }
    this.logRun("run.started", runEntry);
    this.emitSafe(runEntry);

    const cancel = () => {
      void this.abort({ request_id: parsed.request_id }, actor).catch(() => undefined);
    };
    signal?.addEventListener("abort", cancel, { once: true });
    try {
      if (signal?.aborted) {
        this.settleRun(runEntry, true);
      } else {
        try {
          onContextProgress?.(session.getContextProgress?.());
          await session.prompt(parsed.input, parsed.images);
        } catch (error) {
          const code = this.failureCode(parsed.lane, error);
          this.failRun(runEntry, code);
          throw new AppError(code);
        }
        await session.waitForIdle();
        if (!terminal(runEntry.record.state)) this.settleRun(runEntry, signal?.aborted === true);
      }
    } finally {
      signal?.removeEventListener("abort", cancel);
    }
    return {
      request: entry.record,
      run: runEntry.record,
    };
  }

  async steer(input: unknown, actor: unknown): Promise<RunRecord> {
    this.assertOpen();
    const parsed = parseInput(laneSteerInputSchema, input);
    const verifiedActor = requireActionActor(actor);
    const entry = this.requireOwnedActive(parsed.request_id, verifiedActor);
    await entry.session.steer(parsed.text);
    entry.record = {
      ...entry.record,
      active_input_mode: "steer",
    };
    return entry.record;
  }

  async followUp(input: unknown, actor: unknown): Promise<RunRecord> {
    this.assertOpen();
    const parsed = parseInput(laneSteerInputSchema, input);
    const verifiedActor = requireActionActor(actor);
    const entry = this.requireOwnedActive(parsed.request_id, verifiedActor);
    await entry.session.followUp(parsed.text);
    entry.record = {
      ...entry.record,
      active_input_mode: "follow_up",
    };
    return entry.record;
  }

  clearQueuedInput(input: unknown, actor: unknown): InputQueueSnapshot {
    this.assertOpen();
    const parsed = parseInput(laneAbortInputSchema, input);
    const verifiedActor = requireActionActor(actor);
    const entry = this.requireOwnedActive(parsed.request_id, verifiedActor);
    const cleared = entry.session.clearQueuedInput();
    if (entry.record.active_input_mode !== undefined) {
      entry.record = {
        ...entry.record,
        active_input_mode: undefined,
      };
    }
    return cleared;
  }

  async abort(input: unknown, actor: unknown): Promise<RunRecord> {
    this.assertOpen();
    const parsed = parseInput(laneAbortInputSchema, input);
    const verifiedActor = requireActionActor(actor);
    const entry = this.requireOwnedActive(parsed.request_id, verifiedActor);
    entry.session.clearQueuedInput();
    await entry.session.abort();
    await entry.session.waitForIdle();
    if (!terminal(entry.record.state)) {
      this.settleRun(entry, true);
    }
    return entry.record;
  }

  listPrivateModelOptions(): readonly MobileAgentModelOption[] {
    return this.sessions.private_model_options;
  }

  getPrivateDefaultModelSettings(): MobileAgentModelSettings {
    return this.sessions.private_default_model_settings;
  }

  getPrivateModelConfigRevision(): string {
    return this.sessions.private_model_config_revision;
  }

  normalizePrivateModelSettings(input: unknown): MobileAgentModelSettings {
    const parsed = parseInput(mobileAgentModelSettingsInputSchema, input);
    const option = this.sessions.private_model_options.find(
      ({ id }) => id === parsed.model_id,
    );
    if (option === undefined) {
      throw new AppError("invalid_request", "模型选项不存在");
    }
    if (!option.available_thinking_levels.includes(parsed.thinking_level)) {
      throw new AppError("invalid_request", "当前模型不支持这个推理强度");
    }
    return parsed;
  }

  async configurePrivateModel(
    requestId: string,
    input: unknown,
    actor: unknown,
  ): Promise<MobileAgentModelSettings> {
    this.assertOpen();
    const parsed = parseInput(laneStatusInputSchema, {
      request_id: requestId,
    });
    const verifiedActor = requireActionActor(actor);
    const entry = this.requireOwnedActive(parsed.request_id, verifiedActor);
    const settings = this.normalizePrivateModelSettings(input);
    const applied = await entry.session.configurePrivateModel(
      settings.model_id,
      settings.thinking_level,
    );
    entry.record = {
      ...entry.record,
      model_config_id: `${applied.model_id}/${applied.thinking_level}`,
    };
    entry.onContextProgress?.(entry.session.getContextProgress?.());
    return applied;
  }

  getSafeRunStatus(input: unknown): SafeRunStatus {
    const parsed = parseInput(laneStatusInputSchema, input);
    const entry = this.runsByRequest.get(parsed.request_id);
    if (entry === undefined) {
      throw new AppError("precondition_failed", "请求尚未被受理");
    }
    const record = entry.record;
    const request = this.requests.get(record.request_id);
    return {
      request_id: record.request_id,
      run_id: record.run_id,
      lane: this.laneForRequest(record.request_id),
      runner_kind: record.runner_kind,
      state: record.state,
      request_state: request?.record.state ?? "running",
      retry_count: record.retry_count,
      has_authoritative_text: entry.authoritative_text !== undefined,
      ...(record.active_input_mode === undefined
        ? {}
        : { active_input_mode: record.active_input_mode }),
      ...(record.usage === undefined ? {} : { usage: record.usage }),
      ...(record.error_code === undefined ? {} : { error_code: record.error_code }),
    };
  }

  /** 只供本机工作台读取权威文本；不进入任何安全状态或日志。 */
  getPrivateRunText(
    actor: unknown,
    requestId: string,
  ): { readonly state: RunState; readonly text?: string | undefined } {
    const verifiedActor = requireActionActor(actor);
    const entry = this.runsByRequest.get(requestId);
    if (entry === undefined) {
      throw new AppError("precondition_failed", "请求尚未被受理");
    }
    const request = this.requests.get(requestId);
    if (request === undefined) {
      throw new AppError("internal_error", "受理记录缺失");
    }
    this.assertOwner(request.actor_key, this.actorKey(verifiedActor));
    return {
      state: entry.record.state,
      ...(entry.authoritative_text === undefined
        ? {}
        : { text: entry.authoritative_text }),
    };
  }

  getPrivateSessionCheckpoint(
    actor: unknown,
    requestId: string,
  ): PrivateLaneSessionCheckpoint | undefined {
    const verifiedActor = requireActionActor(actor);
    const request = this.requests.get(requestId);
    if (request === undefined) {
      throw new AppError("precondition_failed", "请求尚未被受理");
    }
    this.assertOwner(request.actor_key, this.actorKey(verifiedActor));
    if (request.record.lane !== "private") {
      throw new AppError("lane_mismatch", "只有私有请求可以保存会话快照");
    }
    const entry = this.runsByRequest.get(requestId);
    if (entry === undefined) {
      throw new AppError("internal_error", "受理记录缺少运行关联");
    }
    if (entry.record.state !== "settled") {
      throw new AppError("precondition_failed", "私有请求尚未完成");
    }
    return entry.session.capturePrivateCheckpoint();
  }

  get canCompactPrivateContext(): boolean {
    return this.sessions.compactPrivateContext !== undefined;
  }

  compactPrivateContext(
    checkpoint: PrivateLaneSessionCheckpoint,
    settings: MobileAgentModelSettings,
  ): Promise<PrivateLaneSessionCheckpoint> {
    this.assertOpen();
    if (this.sessions.compactPrivateContext === undefined) {
      throw new AppError("precondition_failed", "当前组件不支持整理上下文");
    }
    return this.sessions.compactPrivateContext(checkpoint, settings, this.contextMaintenance.signal);
  }

  async close(): Promise<void> {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.contextMaintenance.abort(new AppError("precondition_failed", "工作台正在关闭"));
    for (const entry of this.runs.values()) {
      if (!terminal(entry.record.state)) {
        this.settleRun(entry, true);
      }
      await entry.session.dispose();
    }
    this.publicSessions.clear();
  }

  private async openSession(
    lane: "public" | "private",
    sessionId: string | undefined,
    privateCheckpoint: PrivateLaneSessionCheckpoint | undefined,
    privateBranchFromEntryId: string | null | undefined,
    privateTools: readonly LaneToolDefinition[] | undefined,
    nativeFileTools: true | undefined,
    publicTools: readonly LaneToolDefinition[] | undefined,
    privateModelSettings: MobileAgentModelSettings | undefined,
    publicModelSettings: MobileAgentModelSettings | undefined,
    manageContext: boolean,
  ): Promise<LaneSession> {
    if (lane === "private") {
      return this.sessions.openPrivate(
        {
          ...(nativeFileTools === undefined ? {} : { native_file_tools: nativeFileTools }),
          ...(privateTools === undefined ? {} : { tools: privateTools }),
          ...(privateCheckpoint === undefined
            ? {}
            : { checkpoint: privateCheckpoint }),
          ...(privateBranchFromEntryId === undefined
            ? {}
            : { branch_from_entry_id: privateBranchFromEntryId }),
          ...(privateModelSettings === undefined
            ? {}
            : { model_settings: privateModelSettings }),
          ...(manageContext ? { manage_context: true } : {}),
        },
      );
    }
    if (sessionId !== undefined) {
      const existing = this.publicSessions.get(sessionId);
      if (existing !== undefined) {
        return existing;
      }
    }
    const session = await this.sessions.openPublic({
      ...(sessionId === undefined ? {} : { session_id: sessionId }),
      ...(publicTools === undefined ? {} : { tools: publicTools }),
      ...(publicModelSettings === undefined
        ? {}
        : { model_settings: publicModelSettings }),
    });
    if (sessionId !== undefined) {
      this.publicSessions.set(sessionId, session);
    }
    return session;
  }

  private handleEvent(entry: RunEntry, event: LaneRuntimeEvent): void {
    if (terminal(entry.record.state)) {
      return;
    }
    switch (event.type) {
      case "message_started":
        entry.onResponseReset?.();
        return;
      case "delta":
        if (entry.onDelta !== undefined) {
          entry.onDelta(event.delta);
        }
        return;
      case "tool_started":
      case "tool_finished":
        entry.onToolProgress?.(event);
        return;
      case "input_queue":
        entry.onInputQueue?.(event.queue);
        return;
      case "message_committed":
        entry.authoritative_text = entry.session.getCommittedText();
        if (
          entry.authoritative_text !== undefined &&
          entry.onResponseCommitted !== undefined
        ) {
          entry.onResponseCommitted(entry.authoritative_text);
        }
        return;
      case "agent_ended":
        // agent_end 只表示一个低层 run 结束；自动 retry/排队仍可能继续。
      case "context_compaction":
        entry.onContextProgress?.(entry.session.getContextProgress?.());
        return;
      case "retry":
        entry.record = {
          ...entry.record,
          retry_count: entry.record.retry_count + 1,
        };
        entry.onRetry?.(event.retry);
        this.emitSafe(entry);
        return;
      case "usage":
        entry.record = {
          ...entry.record,
          usage: event.usage,
        };
        return;
      case "failed":
        this.failRun(entry, event.code);
        return;
      case "settled":
        this.settleRun(entry, event.aborted);
        return;
    }
  }

  private failRun(entry: RunEntry, code: ErrorCode): void {
    if (terminal(entry.record.state)) {
      return;
    }
    const now = this.deps.clock.now();
    entry.record = {
      ...entry.record,
      state: "failed",
      settled_at: now,
      error_code: code,
    };
    const request = this.requests.get(entry.record.request_id);
    if (request !== undefined) {
      request.record = {
        ...request.record,
        state: code === "local_model_unavailable" ? "needs_review" : "failed",
        updated_at: now,
        error_code: code,
      };
    }
    this.logRun("run.failed", entry);
    this.emitSafe(entry);
  }

  private settleRun(entry: RunEntry, aborted: boolean): void {
    if (terminal(entry.record.state)) {
      return;
    }
    const now = this.deps.clock.now();
    entry.record = {
      ...entry.record,
      state: aborted ? "cancelled" : "settled",
      settled_at: now,
    };
    const request = this.requests.get(entry.record.request_id);
    if (request !== undefined) {
      request.record = {
        ...request.record,
        state: aborted ? "cancelled" : "settled",
        updated_at: now,
      };
    }
    this.logRun("run.settled", entry);
    this.emitSafe(entry);
  }

  private requireActive(requestId: string): RunEntry {
    const entry = this.runsByRequest.get(requestId);
    if (entry === undefined) {
      throw new AppError("precondition_failed", "请求尚未被受理");
    }
    if (entry.record.state !== "active") {
      throw new AppError("precondition_failed", "当前没有运行中的任务");
    }
    return entry;
  }

  private requireOwnedActive(requestId: string, actor: ActionActor): RunEntry {
    const request = this.requests.get(requestId);
    if (request === undefined) {
      throw new AppError("precondition_failed", "请求尚未被受理");
    }
    this.assertOwner(request.actor_key, this.actorKey(actor));
    return this.requireActive(requestId);
  }

  private runForRequest(requestId: string): RunRecord {
    const entry = this.runsByRequest.get(requestId);
    if (entry === undefined) {
      throw new AppError("internal_error", "受理记录缺少运行关联");
    }
    return entry.record;
  }

  private laneForRequest(requestId: string): Lane {
    const record = this.requests.get(requestId);
    if (record === undefined) {
      throw new AppError("internal_error", "受理记录缺失");
    }
    return record.record.lane;
  }

  private requestDigest(
    actorKey: string,
    origin: string,
    lane: "public" | "private",
    purpose: Purpose,
    input: string,
    images: readonly MobileAgentImageInput[] | undefined,
    sessionId: string | undefined,
    modelSettings: MobileAgentModelSettings | undefined,
    publicModelSettings: MobileAgentModelSettings | undefined,
  ): string {
    return digestParts([
      actorKey,
      origin,
      lane,
      purpose,
      input,
      ...(images ?? []).map(
        (image) => `${image.mime_type}:${image.data}`,
      ),
      sessionId ?? "",
      ...(modelSettings === undefined
        ? []
        : [
            modelSettings.model_id,
            modelSettings.thinking_level,
          ]),
      ...(publicModelSettings === undefined
        ? []
        : [
            publicModelSettings.model_id,
            publicModelSettings.thinking_level,
          ]),
    ]);
  }

  private actorKey(actor: ActionActor): string {
    return actor.surface === "paired_device"
      ? `paired_device:${actor.device_id}`
      : `local_workbench:${actor.actor_id}`;
  }

  private assertOwner(expected: string, actual: string): void {
    if (expected !== actual) {
      throw new AppError("actor_mismatch", "请求归属不符");
    }
  }

  private failureCode(lane: "public" | "private", error: unknown): ErrorCode {
    if (isAppError(error)) {
      return error.code;
    }
    // 未映射的 provider/runner 异常不得把原始 message 带出 private lane。
    return lane === "private" ? "local_model_unavailable" : "internal_error";
  }

  private emitSafe(entry: RunEntry): void {
    if (this.safeEvents === undefined) {
      return;
    }
    this.safeEvents.emit({
      type: "run.state",
      run_id: entry.record.run_id,
      request_id: entry.record.request_id,
      lane: this.laneForRequest(entry.record.request_id),
      state: entry.record.state,
      retry_count: entry.record.retry_count,
      ...(entry.record.error_code === undefined
        ? {}
        : { error_code: entry.record.error_code }),
    });
  }

  private logRun(
    event: "run.started" | "run.settled" | "run.failed",
    entry: RunEntry,
  ): void {
    const fields = {
      run_id: entry.record.run_id,
      lane: this.laneForRequest(entry.record.request_id),
      state: entry.record.state,
      retry_count: entry.record.retry_count,
      ...(entry.record.usage === undefined
        ? {}
        : {
            input_tokens: entry.record.usage.input_tokens,
            output_tokens: entry.record.usage.output_tokens,
            total_tokens: entry.record.usage.total_tokens,
          }),
      ...(entry.record.error_code === undefined
        ? {}
        : { code: entry.record.error_code }),
    };
    if (event === "run.failed") {
      this.deps.logger.error(event, fields);
    } else {
      this.deps.logger.info(event, fields);
    }
  }

  private assertOpen(): void {
    if (this.closed) {
      throw new AppError("shutdown_degraded", "服务已关闭");
    }
  }
}
