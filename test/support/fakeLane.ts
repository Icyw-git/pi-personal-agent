/**
 * application 层测试用的确定性 lane runner 替身。
 *
 * 不启动 Pi、不发网络请求；测试显式驱动事件顺序，
 * 以便核对 delta/message_end/agent_end/agent_settled 的语义。
 */

import { AppError } from "../../src/contracts/errors.js";
import type {
  InputQueueSnapshot,
  Lane,
  ProjectedPayload,
} from "../../src/contracts/lane.js";
import type {
  MobileAgentImageInput,
  MobileAgentModelOption,
  MobileAgentModelSettings,
  MobileAgentThinkingLevel,
} from "../../src/contracts/mobile.js";
import type {
  InputDisposition,
  LaneRuntimeEvent,
  LaneSession,
  LaneSessionDiagnostics,
  LaneSessionFactory,
  LaneToolDefinition,
  OpenPrivateSessionInput,
  OpenProjectionSessionInput,
  OpenPublicSessionInput,
  PrivateLaneSessionCheckpoint,
} from "../../src/ports/laneRunner.js";

export type FakePromptHandler = (
  input: string,
  session: FakeLaneSession,
) => Promise<void> | void;

export interface FakeSessionOptions {
  readonly lane: Lane;
  readonly session_ref: string;
  readonly persisted: boolean;
  readonly provider_id: string;
  readonly model_id: string;
  readonly model_option_id?: string | undefined;
  readonly thinking_level?: MobileAgentThinkingLevel | undefined;
  readonly tools?: readonly LaneToolDefinition[] | undefined;
  readonly tool_names?: readonly string[] | undefined;
  readonly on_prompt?: FakePromptHandler | undefined;
  readonly checkpoint?: PrivateLaneSessionCheckpoint | undefined;
}

export class FakeLaneSession implements LaneSession {
  readonly lane: Lane;
  readonly session_ref: string;
  readonly inputs: string[] = [];
  readonly images: Array<readonly MobileAgentImageInput[] | undefined> = [];
  readonly steerInputs: string[] = [];
  readonly followUpInputs: string[] = [];
  readonly modelConfigurations: MobileAgentModelSettings[] = [];
  diagnosticsValue: LaneSessionDiagnostics;
  readonly tools: readonly LaneToolDefinition[];
  private readonly onPrompt: FakePromptHandler | undefined;
  private readonly listeners = new Set<(event: LaneRuntimeEvent) => void>();
  private readonly checkpoint: PrivateLaneSessionCheckpoint | undefined;
  private readonly idleWaiters: Array<() => void> = [];
  private active = false;
  private committed: string | undefined;
  private disposed = false;

  constructor(options: FakeSessionOptions) {
    this.lane = options.lane;
    this.session_ref = options.session_ref;
    this.onPrompt = options.on_prompt;
    this.tools = options.tools ?? [];
    this.checkpoint = options.checkpoint;
    this.diagnosticsValue = {
      lane: options.lane,
      session_ref: options.session_ref,
      persisted: options.persisted,
      tool_names: options.tool_names ?? this.tools.map((tool) => tool.name),
      provider_id: options.provider_id,
      model_id: options.model_id,
      ...(options.model_option_id === undefined
        ? {}
        : { model_option_id: options.model_option_id }),
      ...(options.thinking_level === undefined
        ? {}
        : { thinking_level: options.thinking_level }),
    };
  }

  isActive(): boolean {
    return this.active;
  }

  hasAuthoritativeText(): boolean {
    return this.committed !== undefined;
  }

  getCommittedText(): string | undefined {
    return this.committed;
  }

  capturePrivateCheckpoint(): PrivateLaneSessionCheckpoint | undefined {
    if (this.lane !== "private") {
      return undefined;
    }
    return {
      session_id:
        this.checkpoint?.session_id ?? this.session_ref,
      session_format: "pi-session-v3",
      entries_json: JSON.stringify({
        inputs: this.inputs,
        ...(this.committed === undefined
          ? {}
          : { responses: [this.committed] }),
      }),
      entry_count: this.inputs.length,
      ...(this.inputs.length === 0
        ? {}
        : {
            leaf_entry_id: `entry_${this.inputs.length}`,
            last_user_entry_id: `user_entry_${this.inputs.length}`,
            last_user_branch_from_entry_id:
              this.inputs.length <= 1
                ? undefined
                : `entry_${this.inputs.length - 1}`,
          }),
    };
  }

  diagnostics(): LaneSessionDiagnostics {
    return this.diagnosticsValue;
  }

  async configurePrivateModel(
    modelId: string,
    thinkingLevel: MobileAgentThinkingLevel,
  ): Promise<MobileAgentModelSettings> {
    if (this.lane !== "private") {
      throw new AppError("lane_mismatch");
    }
    const settings = {
      model_id: modelId,
      thinking_level: thinkingLevel,
    };
    this.modelConfigurations.push(settings);
    this.diagnosticsValue = {
      ...this.diagnosticsValue,
      model_option_id: modelId,
      thinking_level: thinkingLevel,
    };
    return settings;
  }

  async prompt(
    input: string,
    images?: readonly MobileAgentImageInput[] | undefined,
  ): Promise<void> {
    if (this.disposed) {
      throw new AppError("shutdown_degraded");
    }
    if (this.active) {
      throw new AppError("run_already_active");
    }
    this.active = true;
    this.inputs.push(input);
    this.images.push(images);
    if (this.onPrompt !== undefined) {
      await this.onPrompt(input, this);
      return;
    }
    this.commit(`echo:${input}`);
    this.finish(false);
  }

  async steer(text: string): Promise<InputDisposition> {
    if (!this.active) {
      throw new AppError("precondition_failed");
    }
    this.steerInputs.push(text);
    return "handled";
  }

  async followUp(text: string): Promise<InputDisposition> {
    if (!this.active) {
      throw new AppError("precondition_failed");
    }
    this.followUpInputs.push(text);
    return "queued";
  }

  clearQueuedInput(): InputQueueSnapshot {
    if (!this.active) {
      throw new AppError("precondition_failed");
    }
    const cleared = {
      steering: this.steerInputs.length,
      follow_up: this.followUpInputs.length,
    };
    this.steerInputs.length = 0;
    this.followUpInputs.length = 0;
    return cleared;
  }

  async abort(): Promise<void> {
    if (this.active) {
      this.finish(true);
    }
  }

  async waitForIdle(): Promise<void> {
    if (!this.active) {
      return;
    }
    await new Promise<void>((resolve) => {
      this.idleWaiters.push(resolve);
    });
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    this.active = false;
    this.resolveIdleWaiters();
    this.listeners.clear();
  }

  subscribe(listener: (event: LaneRuntimeEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  emit(event: LaneRuntimeEvent): void {
    if (event.type === "settled") {
      this.active = false;
    }
    for (const listener of [...this.listeners]) {
      listener(event);
    }
    if (event.type === "settled") {
      this.resolveIdleWaiters();
    }
  }

  emitDelta(delta: string): void {
    this.emit({ type: "delta", delta });
  }

  commit(text: string): void {
    this.committed = text;
    this.emit({ type: "message_committed" });
  }

  finish(aborted: boolean): void {
    if (!this.active) {
      return;
    }
    this.active = false;
    this.emit({ type: "settled", aborted });
    this.resolveIdleWaiters();
  }

  get disposedState(): boolean {
    return this.disposed;
  }

  private resolveIdleWaiters(): void {
    while (this.idleWaiters.length > 0) {
      const resolve = this.idleWaiters.shift();
      resolve?.();
    }
  }
}

export class FakeLaneSessionFactory implements LaneSessionFactory {
  readonly public_profile_id = "fake-public-profile";
  readonly private_profile_id = "fake-private-profile";
  readonly public_provider_id = "fake-cloud";
  readonly private_model_options: readonly MobileAgentModelOption[] = [
    {
      id: "fake-balanced",
      label: "合成均衡",
      available_thinking_levels: ["off", "low", "medium", "high"],
      default_thinking_level: "medium",
    },
    {
      id: "fake-deep",
      label: "合成深度",
      available_thinking_levels: ["off", "high", "max"],
      default_thinking_level: "high",
    },
  ];
  readonly private_default_model_settings: MobileAgentModelSettings = {
    model_id: "fake-balanced",
    thinking_level: "medium",
  };
  readonly private_model_config_revision = "11111111111111111111111111111111";
  openPublicCalls = 0;
  openPrivateCalls = 0;
  openProjectionCalls = 0;
  readonly publicSessions: FakeLaneSession[] = [];
  readonly publicTools: Array<readonly LaneToolDefinition[] | undefined> = [];
  readonly publicModelSettings: Array<MobileAgentModelSettings | undefined> = [];
  readonly privateSessions: FakeLaneSession[] = [];
  readonly privateCheckpoints: Array<
    PrivateLaneSessionCheckpoint | undefined
  > = [];
  readonly privateBranchFromEntryIds: Array<string | null | undefined> = [];
  readonly privateNativeFileTools: Array<true | undefined> = [];
  readonly privateModelSettings: Array<MobileAgentModelSettings | undefined> = [];
  readonly projectionSessions: FakeLaneSession[] = [];
  readonly projections: ProjectedPayload[] = [];
  privatePrompt: FakePromptHandler | undefined;
  publicPrompt: FakePromptHandler | undefined;

  get lastPrivate(): FakeLaneSession {
    const session = this.privateSessions.at(-1);
    if (session === undefined) {
      throw new Error("no private session was opened");
    }
    return session;
  }

  get lastPublic(): FakeLaneSession {
    const session = this.publicSessions.at(-1);
    if (session === undefined) {
      throw new Error("no public session was opened");
    }
    return session;
  }

  get lastProjection(): FakeLaneSession {
    const session = this.projectionSessions.at(-1);
    if (session === undefined) {
      throw new Error("no projection session was opened");
    }
    return session;
  }

  async openPublic(input: OpenPublicSessionInput): Promise<LaneSession> {
    if (input.session_id !== undefined) {
      const existing = this.publicSessions.find(
        (session) => session.session_ref === input.session_id,
      );
      if (existing !== undefined) return existing;
    }
    this.openPublicCalls += 1;
    this.publicModelSettings.push(input.model_settings);
    this.publicTools.push(input.tools);
    const settings = input.model_settings;
    const session = new FakeLaneSession({
      lane: "public",
      session_ref:
        input.session_id ?? `public_session_${this.openPublicCalls}`,
      persisted: true,
      provider_id: this.public_provider_id,
      model_id: "fake-cloud-model",
      tools: input.tools,
      ...(settings === undefined
        ? {}
        : {
            model_option_id: settings.model_id,
            thinking_level: settings.thinking_level,
          }),
      ...(this.publicPrompt === undefined ? {} : { on_prompt: this.publicPrompt }),
    });
    this.publicSessions.push(session);
    return session;
  }

  async openPrivate(
    input: OpenPrivateSessionInput = {},
  ): Promise<LaneSession> {
    this.openPrivateCalls += 1;
    this.privateCheckpoints.push(input.checkpoint);
    this.privateBranchFromEntryIds.push(input.branch_from_entry_id);
    this.privateNativeFileTools.push(input.native_file_tools);
    const settings = input.model_settings ?? this.private_default_model_settings;
    this.privateModelSettings.push(input.model_settings);
    const session = new FakeLaneSession({
      lane: "private",
      session_ref:
        input.checkpoint?.session_id ?? `private_session_${this.openPrivateCalls}`,
      persisted: false,
      provider_id: "fake-local",
      model_id: "fake-local-model",
      model_option_id: settings.model_id,
      thinking_level: settings.thinking_level,
      tools: input.tools ?? [],
      ...(input.checkpoint === undefined
        ? {}
        : { checkpoint: input.checkpoint }),
      ...((input.tools ?? []).length === 0
        ? {}
        : { tool_names: (input.tools ?? []).map((tool) => tool.name) }),
      ...(this.privatePrompt === undefined ? {} : { on_prompt: this.privatePrompt }),
    });
    this.privateSessions.push(session);
    return session;
  }

  async openProjection(input: OpenProjectionSessionInput): Promise<LaneSession> {
    this.openProjectionCalls += 1;
    this.projections.push(input.projection);
    const session = new FakeLaneSession({
      lane: "projection",
      session_ref: `projection_session_${this.openProjectionCalls}`,
      persisted: true,
      provider_id: this.public_provider_id,
      model_id: "fake-cloud-model",
    });
    this.projectionSessions.push(session);
    return session;
  }
}
