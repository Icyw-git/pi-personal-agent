/**
 * Pi AgentSession 的 lane 包装。
 *
 * 只向 application 暴露安全事件、权威文本读取和生命周期方法。
 * provider 异常折叠为稳定错误码，原始 message/stack 不离开本文件。
 */

import type { AgentSession } from "@earendil-works/pi-coding-agent";
import { AppError } from "../../contracts/errors.js";
import type { InputQueueSnapshot, Lane } from "../../contracts/lane.js";
import type { MobileAgentImageInput } from "../../contracts/mobile.js";
import type {
  InputDisposition,
  LaneRuntimeEvent,
  LaneSession,
  LaneSessionDiagnostics,
  PrivateLaneSessionCheckpoint,
} from "../../ports/laneRunner.js";
import type {
  MobileAgentContext,
  MobileAgentModelSettings,
  MobileAgentThinkingLevel,
} from "../../contracts/mobile.js";
import {
  supportedThinkingLevels,
  type PiPrivateModelOption,
} from "./modelSettings.js";
import {
  createPiEventState,
  reducePiEvent,
  type PiEventState,
} from "./events.js";

export interface PiLaneSessionOptions {
  readonly lane: Lane;
  readonly session: AgentSession;
  readonly fallback_provider_id: string;
  readonly fallback_model_id: string;
  readonly model_options?: readonly PiPrivateModelOption[] | undefined;
  readonly current_model_option_id?: string | undefined;
  readonly manage_context?: true;
}

export class PiLaneSession implements LaneSession {
  readonly lane: Lane;
  private readonly session: AgentSession;
  private readonly fallbackProviderId: string;
  private readonly fallbackModelId: string;
  private readonly modelOptions: readonly PiPrivateModelOption[];
  private currentModelOptionId: string | undefined;
  private readonly manageContext: boolean;
  private compaction: MobileAgentContext["compaction"];
  private readonly state: PiEventState;
  private readonly listeners = new Set<(event: LaneRuntimeEvent) => void>();
  private readonly unsubscribeSession: () => void;
  private abortRequested = false;
  private disposed = false;
  private currentUserEntryId: string | undefined;
  private currentUserBranchFromEntryId: string | undefined;
  private promptBaseUserEntryIds = new Set<string>();

  constructor(options: PiLaneSessionOptions) {
    this.lane = options.lane;
    this.session = options.session;
    this.fallbackProviderId = options.fallback_provider_id;
    this.fallbackModelId = options.fallback_model_id;
    this.modelOptions = options.model_options ?? [];
    this.currentModelOptionId = options.current_model_option_id;
    this.manageContext = options.manage_context === true;
    this.state = createPiEventState(
      options.lane === "private" ? "local_model_unavailable" : "internal_error",
    );
    this.unsubscribeSession = this.session.subscribe((event) => {
      if (
        this.lane === "private" &&
        event.type === "entry_appended" &&
        event.entry.type === "message" &&
        event.entry.message.role === "user" &&
        this.currentUserEntryId === undefined
      ) {
        this.currentUserEntryId = event.entry.id;
        this.currentUserBranchFromEntryId = event.entry.parentId ?? undefined;
      }
      const reduced = reducePiEvent(this.state, event);
      for (const laneEvent of reduced) {
        if (laneEvent.type === "context_compaction") this.compaction = laneEvent.state;
        for (const listener of this.listeners) {
          listener(laneEvent);
        }
      }
    });
  }

  get session_ref(): string {
    return this.session.sessionManager.getSessionId();
  }

  isActive(): boolean {
    return this.state.active;
  }

  hasAuthoritativeText(): boolean {
    return this.state.committed_text !== undefined;
  }

  getCommittedText(): string | undefined {
    return this.state.committed_text;
  }

  getContextProgress(): MobileAgentContext | undefined {
    if (!this.manageContext) return undefined;
    const usage = this.session.getContextUsage();
    const percent = usage?.percent;
    const measured = percent === null || percent === undefined || !Number.isFinite(percent)
      ? undefined
      : Math.round(Math.min(100, Math.max(0, percent)));
    return measured === undefined && this.compaction === undefined
      ? undefined
      : { percent: measured, compaction: this.compaction };
  }

  capturePrivateCheckpoint(): PrivateLaneSessionCheckpoint | undefined {
    if (this.lane !== "private") {
      return undefined;
    }
    const manager = this.session.sessionManager;
    const header = manager.getHeader();
    if (header === null) {
      return undefined;
    }
    const entries = manager.getEntries();
    const leafEntryId = manager.getLeafId();
    return {
      session_id: manager.getSessionId(),
      session_format: "pi-session-v3",
      entries_json: JSON.stringify([header, ...entries]),
      entry_count: entries.length,
      context: this.getContextProgress(),
      ...(leafEntryId === null ? {} : { leaf_entry_id: leafEntryId }),
      ...(this.currentUserEntryId === undefined
        ? {}
        : {
            last_user_entry_id: this.currentUserEntryId,
            ...(this.currentUserBranchFromEntryId === undefined
              ? {}
              : {
                  last_user_branch_from_entry_id:
                    this.currentUserBranchFromEntryId,
                }),
          }),
    };
  }

  async compactContext(signal: AbortSignal): Promise<PrivateLaneSessionCheckpoint> {
    signal.throwIfAborted();
    const cancel = () => this.session.abortCompaction();
    signal.addEventListener("abort", cancel, { once: true });
    try {
      await this.session.compact();
    } catch (error) {
      if (
        error instanceof Error &&
        (error.message === "Already compacted" ||
          error.message === "Nothing to compact (session too small)")
      ) {
        throw new AppError("precondition_failed", "这段对话暂时无需整理");
      }
      throw new AppError("local_model_unavailable", "上下文整理未完成");
    } finally {
      signal.removeEventListener("abort", cancel);
    }
    signal.throwIfAborted();
    const checkpoint = this.capturePrivateCheckpoint();
    if (checkpoint === undefined) {
      throw new AppError("internal_error", "整理后的会话快照不可用");
    }
    return checkpoint;
  }

  diagnostics(): LaneSessionDiagnostics {
    const model = this.session.model;
    return {
      lane: this.lane,
      session_ref: this.session_ref,
      persisted: this.session.sessionManager.isPersisted(),
      tool_names: this.session.getActiveToolNames(),
      provider_id: model?.provider ?? this.fallbackProviderId,
      model_id: model?.id ?? this.fallbackModelId,
      ...(this.currentModelOptionId === undefined
        ? {}
        : { model_option_id: this.currentModelOptionId }),
      thinking_level: this.session.agent.state.thinkingLevel as MobileAgentThinkingLevel,
    };
  }

  async configurePrivateModel(
    modelId: string,
    thinkingLevel: MobileAgentThinkingLevel,
  ): Promise<MobileAgentModelSettings> {
    this.assertUsable();
    if (this.lane !== "private") {
      throw new AppError("lane_mismatch", "只有私有会话可以切换模型");
    }
    const option = this.modelOptions.find(({ id }) => id === modelId);
    if (option === undefined) {
      throw new AppError("precondition_failed", "模型选项不存在");
    }
    if (!supportedThinkingLevels(option).includes(thinkingLevel)) {
      throw new AppError("invalid_request", "当前模型不支持这个推理强度");
    }
    const previousModel = this.session.model;
    const previousThinking = this.session.agent.state.thinkingLevel;
    try {
      await this.session.setModel(option.model, { persist: false });
      this.session.setThinkingLevel(thinkingLevel, { persist: false });
    } catch {
      if (previousModel !== undefined && previousModel !== null) {
        await this.session.setModel(previousModel, { persist: false }).catch(() => undefined);
        this.session.setThinkingLevel(previousThinking, { persist: false });
      }
      throw new AppError("local_model_unavailable");
    }
    this.currentModelOptionId = option.id;
    return {
      model_id: option.id,
      thinking_level: thinkingLevel,
    };
  }

  async prompt(
    input: string,
    images?: readonly MobileAgentImageInput[] | undefined,
  ): Promise<void> {
    this.assertUsable();
    if (this.state.active || this.session.isStreaming) {
      throw new AppError("run_already_active");
    }
    this.currentUserEntryId = undefined;
    this.currentUserBranchFromEntryId = undefined;
    this.promptBaseUserEntryIds = new Set(
      this.session.sessionManager.getEntries()
        .filter((entry) =>
          entry.type === "message" && entry.message.role === "user"
        )
        .map((entry) => entry.id),
    );
    this.state.active = true;
    try {
      await this.session.prompt(
        input,
        images === undefined || images.length === 0
          ? undefined
          : {
              images: images.map((image) => ({
                type: "image",
                data: image.data,
                mimeType: image.mime_type,
              })),
            },
      );
    } catch (error) {
      this.state.active = false;
      throw new AppError(
        this.lane === "private" ? "local_model_unavailable" : "internal_error",
      );
    }
    await this.session.waitForIdle();
    if (this.currentUserEntryId === undefined) {
      const userEntry = this.session.sessionManager.getEntries().find(
        (entry) =>
          entry.type === "message" &&
          entry.message.role === "user" &&
          !this.promptBaseUserEntryIds.has(entry.id),
      );
      if (userEntry !== undefined) {
        this.currentUserEntryId = userEntry.id;
        this.currentUserBranchFromEntryId = userEntry.parentId ?? undefined;
      }
    }
    if (this.state.last_failure_code !== undefined) {
      const code = this.state.last_failure_code;
      this.state.last_failure_code = undefined;
      throw new AppError(code);
    }
    if (this.state.active) {
      this.state.active = false;
      this.emit({ type: "settled", aborted: this.abortRequested });
    }
  }

  async steer(text: string): Promise<InputDisposition> {
    this.assertUsable();
    if (!this.state.active) {
      throw new AppError("precondition_failed", "当前没有运行中的任务");
    }
    const disposition = await this.session.steer(text);
    return disposition;
  }

  async followUp(text: string): Promise<InputDisposition> {
    this.assertUsable();
    if (!this.state.active) {
      throw new AppError("precondition_failed", "当前没有运行中的任务");
    }
    const disposition = await this.session.followUp(text);
    return disposition;
  }

  clearQueuedInput(): InputQueueSnapshot {
    this.assertUsable();
    const cleared = this.session.clearQueue();
    return {
      steering: cleared.steering.length,
      follow_up: cleared.followUp.length,
    };
  }

  async abort(): Promise<void> {
    if (this.disposed) {
      return;
    }
    this.abortRequested = true;
    try {
      await this.session.abort();
      await this.session.waitForIdle();
      if (this.state.active) {
        this.state.active = false;
        this.emit({ type: "settled", aborted: true });
      }
    } finally {
      this.abortRequested = false;
    }
  }

  async waitForIdle(): Promise<void> {
    if (this.disposed) {
      return;
    }
    await this.session.waitForIdle();
  }

  async dispose(): Promise<void> {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.unsubscribeSession();
    this.listeners.clear();
    this.state.active = false;
    this.session.dispose();
  }

  subscribe(listener: (event: LaneRuntimeEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(event: LaneRuntimeEvent): void {
    for (const listener of this.listeners) {
      listener(event);
    }
  }

  private assertUsable(): void {
    if (this.disposed) {
      throw new AppError("shutdown_degraded", "会话已关闭");
    }
  }
}
