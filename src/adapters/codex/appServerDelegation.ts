import { createHash } from "node:crypto";
import { isAbsolute, relative } from "node:path";
import { z } from "zod";
import type { DelegationOutcome, DelegationProgress, DelegationRun } from "../../contracts/agentDelegation.js";
import { AppError } from "../../contracts/errors.js";
import { DelegationNotStartedError, type AgentDelegationRunner } from "../../ports/agentDelegationRunner.js";
import { CodexWindowsFileScopeError, type CodexAppServerRpc } from "./appServerConnection.js";

const threadSummarySchema = z.object({
  id: z.string().min(1),
  status: z.object({ type: z.enum(["idle", "notLoaded", "active", "systemError"]) }).optional(),
});
const threadReadSchema = z.object({ thread: threadSummarySchema });
const threadSchema = threadReadSchema.extend({
  model: z.string().min(1),
  activePermissionProfile: z.object({ id: z.string().min(1) }).nullish(),
  runtimeWorkspaceRoots: z.array(z.string()),
  approvalPolicy: z.unknown(),
});
const turnSchema = z.object({ id: z.string().min(1), status: z.enum(["inProgress", "completed", "interrupted", "failed"]) });
const startSchema = z.object({ turn: turnSchema });
const turnNotification = z.object({ threadId: z.string(), turn: turnSchema });
const steerSchema = z.strictObject({ turnId: z.string().min(1) });
const itemNotification = z.object({
  threadId: z.string(), turnId: z.string(),
  item: z.object({ type: z.string(), phase: z.string().nullish(), commandActions: z.array(z.object({ type: z.string() })).optional() }),
});
const pageCursor = z.string().min(1).nullish();
const modelPageSchema = z.object({
  data: z.array(z.object({
    model: z.string().min(1), hidden: z.boolean().optional(),
    supportedReasoningEfforts: z.array(z.object({ reasoningEffort: z.string().min(1) })),
  })),
  nextCursor: pageCursor,
});
const turnPageSchema = z.object({ data: z.array(turnSchema), nextCursor: pageCursor });
const permissionPageSchema = z.object({
  data: z.array(z.object({ id: z.string().min(1), allowed: z.boolean() })), nextCursor: pageCursor,
});
const itemPageSchema = z.object({
  data: z.array(z.object({
    turnId: z.string().min(1),
    item: z.object({ type: z.string(), text: z.string().optional(), phase: z.string().nullish(), clientId: z.string().nullish() }),
  })),
  nextCursor: pageCursor,
});
const answerSchema = z.strictObject({
  answer: z.string().min(1).max(64_000),
  sources: z.array(z.strictObject({ path: z.string().min(1).max(1_024), line: z.number().int().positive() })).max(100),
});
const outputSchema = {
  type: "object", additionalProperties: false, required: ["answer", "sources"],
  properties: {
    answer: { type: "string" },
    sources: { type: "array", items: {
      type: "object", additionalProperties: false, required: ["path", "line"],
      properties: { path: { type: "string" }, line: { type: "integer" } },
    } },
  },
};

const LIVE_UPDATE_MS = 6_000;
const MAX_OBSERVED_TURNS = 128;
const MAX_RECOVERY_ITEMS = 200;

interface ObservedTurn {
  readonly status: z.infer<typeof turnSchema>["status"];
  readonly updatedAt: number;
  readonly progress?: DelegationProgress;
}

export interface CodexDelegationOptions {
  readonly rpc: CodexAppServerRpc;
  readonly profileId: string;
  /** Name of the host-configured restricted profile in the dedicated Codex home. */
  readonly permissionProfile: string;
  /** Host-resolved directories for explicitly registered repository snapshots. */
  readonly snapshotRoots: ReadonlyMap<string, string>;
}

export async function createCodexAppServerDelegation(options: CodexDelegationOptions): Promise<CodexAppServerDelegation> {
  await options.rpc.request("initialize", {
    clientInfo: { name: "pi_personal_agent", title: "Pi Personal Agent", version: "0.1.0" },
    capabilities: { experimentalApi: true, requestAttestation: false },
  });
  options.rpc.notify("initialized");
  for (const cwd of new Set(options.snapshotRoots.values())) {
    if (!isAbsolute(cwd)) throw new AppError("scope_denied");
    let found = false;
    for await (const profile of codexPages(options.rpc, "permissionProfile/list", { cwd }, permissionPageSchema)) {
      if (profile.id === options.permissionProfile && profile.allowed) {
        found = true;
        break;
      }
    }
    if (!found) throw new AppError("precondition_failed", "Codex 快照权限配置不可用");
  }
  const models = new Map<string, readonly string[]>();
  for await (const model of codexPages(options.rpc, "model/list", { includeHidden: false }, modelPageSchema)) {
    if (model.hidden !== true && model.supportedReasoningEfforts.length > 0) {
      models.set(model.model, model.supportedReasoningEfforts.map(({ reasoningEffort }) => reasoningEffort));
    }
  }
  return new CodexAppServerDelegation(options, models);
}

export class CodexAppServerDelegation implements AgentDelegationRunner {
  readonly executor = "codex";
  readonly profile_id: string;
  private readonly startingThreads = new Set<string>();
  private readonly observed = new Map<string, ObservedTurn>();

  constructor(private readonly options: CodexDelegationOptions, readonly models: ReadonlyMap<string, readonly string[]>) {
    this.profile_id = options.profileId;
    options.rpc.onNotification?.((method, params) => this.observe(method, params));
  }

  /** Checks the native thread setup with a disposable session, without opening a turn. */
  async checkSnapshot(snapshotId: string, model: string): Promise<void> {
    try {
      await this.prepareThread({ snapshot_id: snapshotId, model }, true);
    } catch (error) {
      throw startRejection(error);
    }
  }

  async start(input: Parameters<AgentDelegationRunner["start"]>[0], onSessionReady?: (sessionRef: string) => void): Promise<DelegationRun> {
    const { threadId, threadSettings } = await this.prepareThread(input).catch((error: unknown) => {
      throw startRejection(error);
    });
    if (this.startingThreads.has(threadId)) throw new DelegationNotStartedError("session_unavailable", "run_already_active");
    this.startingThreads.add(threadId);
    try {
      try {
        onSessionReady?.(threadId);
      } catch (error) {
        throw startRejection(error);
      }
      const { turn } = parseResponse(startSchema, await this.options.rpc.request("turn/start", {
        ...threadSettings, threadId, effort: input.effort,
        clientUserMessageId: delegationMessageId(input.delegation_id),
        input: [{
          type: "text",
          text: `Analyze only this repository snapshot. Return the answer and any supporting relative file paths with one-based line numbers.\n\n${input.brief}`,
        }],
        outputSchema,
      }));
      const run = { session_ref: threadId, run_ref: turn.id };
      if (!this.observed.has(runKey(run))) this.remember(run, { status: turn.status, updatedAt: performance.now() });
      return run;
    } finally {
      this.startingThreads.delete(threadId);
    }
  }

  async findStartedRun(sessionRef: string, delegationId: string): Promise<DelegationRun | undefined> {
    const clientId = delegationMessageId(delegationId);
    let inspected = 0;
    for await (const { turnId, item } of codexPages(this.options.rpc, "thread/items/list", {
      threadId: sessionRef, sortDirection: "desc",
    }, itemPageSchema)) {
      if (item.type === "userMessage" && item.clientId === clientId) {
        return { session_ref: sessionRef, run_ref: turnId };
      }
      if (++inspected >= MAX_RECOVERY_ITEMS) break;
    }
    return undefined;
  }

  private async prepareThread(
    input: Pick<Parameters<AgentDelegationRunner["start"]>[0], "snapshot_id" | "model" | "session_ref"> & { effort?: string },
    ephemeral = false,
  ) {
    const cwd = this.options.snapshotRoots.get(input.snapshot_id);
    if (cwd === undefined || !isAbsolute(cwd)) throw new AppError("scope_denied");
    const efforts = this.models.get(input.model);
    if (efforts === undefined || (input.effort !== undefined && !efforts.includes(input.effort))) {
      throw new AppError("precondition_failed");
    }

    const { rpc } = this.options;
    const threadSettings = {
      cwd, runtimeWorkspaceRoots: [cwd], model: input.model,
      permissions: this.options.permissionProfile, approvalPolicy: "never",
    };
    if (input.session_ref !== undefined) {
      const { thread } = parseResponse(threadReadSchema, await rpc.request("thread/read", { threadId: input.session_ref }));
      if (thread.id !== input.session_ref) throw new AppError("verification_mismatch");
      requireReusableThread(thread);
    }
    const opened = input.session_ref === undefined
      ? await rpc.request("thread/start", {
          ...threadSettings, allowProviderModelFallback: false,
          ...(ephemeral ? { ephemeral } : { historyMode: "paginated" }),
        })
      : await rpc.request("thread/resume", { ...threadSettings, threadId: input.session_ref, excludeTurns: true });
    const confirmation = parseResponse(threadSchema, opened);
    const { thread, activePermissionProfile, runtimeWorkspaceRoots } = confirmation;
    if (input.session_ref !== undefined && input.session_ref !== thread.id) throw new AppError("verification_mismatch");
    const [activeRoot] = runtimeWorkspaceRoots;
    if (confirmation.model !== input.model || confirmation.approvalPolicy !== "never" ||
        activePermissionProfile?.id !== this.options.permissionProfile ||
        runtimeWorkspaceRoots.length !== 1 || activeRoot === undefined || !isAbsolute(activeRoot) || relative(cwd, activeRoot) !== "") {
      throw new AppError("precondition_failed", "Codex 会话未采用确认的模型或权限范围");
    }
    if (input.session_ref !== undefined) requireReusableThread(thread);
    return { threadId: thread.id, threadSettings };
  }

  async lookup(run: Readonly<DelegationRun>): Promise<DelegationOutcome | undefined> {
    const { rpc } = this.options;
    const observed = this.observed.get(runKey(run));
    // The live acknowledgement precedes the persisted turn, which may briefly look interrupted.
    if (observed !== undefined && performance.now() - observed.updatedAt < LIVE_UPDATE_MS) {
      if (observed.status === "inProgress") return runningOutcome(run, observed);
      const result = await this.terminalOutcome(run, observed.status, true);
      if (result !== undefined) this.observed.delete(runKey(run));
      return result;
    }
    for await (const turn of codexPages(rpc, "thread/turns/list", {
      threadId: run.session_ref, itemsView: "notLoaded", sortDirection: "desc",
    }, turnPageSchema)) {
      if (turn.id !== run.run_ref) continue;
      if (turn.status === "inProgress") return runningOutcome(run, this.observed.get(runKey(run)));
      const result = await this.terminalOutcome(run, turn.status, false);
      this.observed.delete(runKey(run));
      return result;
    }
    return undefined;
  }

  async cancel(run: Readonly<DelegationRun>): Promise<void> {
    await this.options.rpc.request("turn/interrupt", { threadId: run.session_ref, turnId: run.run_ref });
  }

  async steer(run: Readonly<DelegationRun>, text: string, instructionId: string): Promise<void> {
    const steered = parseResponse(steerSchema, await this.options.rpc.request("turn/steer", {
      threadId: run.session_ref,
      expectedTurnId: run.run_ref,
      clientUserMessageId: steeringMessageId(instructionId),
      input: [{ type: "text", text, text_elements: [] }],
    }));
    if (steered.turnId !== run.run_ref) throw new AppError("verification_mismatch");
  }

  private observe(method: string, params: unknown): void {
    if (method === "turn/completed") {
      const parsed = turnNotification.safeParse(params);
      if (!parsed.success) return;
      const { threadId, turn } = parsed.data;
      const run = { session_ref: threadId, run_ref: turn.id };
      if (this.observed.has(runKey(run)) || this.startingThreads.has(threadId)) {
        this.remember(run, { status: turn.status, updatedAt: performance.now() });
      }
      return;
    }
    if (method !== "item/started") return;
    const parsed = itemNotification.safeParse(params);
    if (!parsed.success) return;
    const { threadId, turnId, item } = parsed.data;
    const run = { session_ref: threadId, run_ref: turnId };
    const current = this.observed.get(runKey(run));
    if (current === undefined ? !this.startingThreads.has(threadId) : current.status !== "inProgress") return;
    const phase = itemPhase(item);
    if (phase === undefined) return;
    const previous = current?.progress;
    const progress = previous?.phase === phase ? previous : { phase, sequence: (previous?.sequence ?? 0) + 1 };
    this.remember(run, { status: "inProgress", progress, updatedAt: performance.now() });
  }

  private remember(run: DelegationRun, observation: ObservedTurn): void {
    const key = runKey(run);
    this.observed.delete(key);
    this.observed.set(key, observation);
    if (this.observed.size > MAX_OBSERVED_TURNS) {
      const oldest = this.observed.keys().next().value;
      if (oldest !== undefined) this.observed.delete(oldest);
    }
  }

  private async terminalOutcome(
    run: DelegationRun, status: Exclude<ObservedTurn["status"], "inProgress">, recentNotification: boolean,
  ): Promise<DelegationOutcome | undefined> {
    if (status === "interrupted") return { state: "cancelled", run };
    if (status === "failed") return { state: "failed", run };
    const answer = await this.readAnswer(run);
    // A notification can reach stdio before the final item is visible in persisted history.
    return answer ?? (recentNotification ? undefined : { state: "failed", run });
  }

  private async readAnswer(run: Readonly<DelegationRun>): Promise<DelegationOutcome | undefined> {
    for await (const item of codexPages(this.options.rpc, "thread/items/list", {
      threadId: run.session_ref, turnId: run.run_ref, sortDirection: "desc",
    }, itemPageSchema)) {
      if (item.turnId !== run.run_ref) throw new AppError("verification_mismatch");
      const { text, phase, type } = item.item;
      if (type !== "agentMessage" || text === undefined || (phase != null && phase !== "final_answer")) continue;
      try {
        const answer = parseResponse(answerSchema, JSON.parse(text));
        return { state: "completed", run, ...answer };
      } catch {
        return { state: "failed", run };
      }
    }
    return undefined;
  }
}

function runKey(run: Readonly<DelegationRun>): string {
  return JSON.stringify([run.session_ref, run.run_ref]);
}

function delegationMessageId(delegationId: string): string {
  return createHash("sha256").update("pi-personal-agent/codex:").update(delegationId).digest("hex");
}

function steeringMessageId(instructionId: string): string {
  return createHash("sha256").update("pi-personal-agent/codex-steer:").update(instructionId).digest("hex");
}

function requireReusableThread(thread: z.infer<typeof threadSummarySchema>): void {
  const status = thread.status?.type;
  if (status === "active") throw new AppError("run_already_active");
  if (status !== "idle" && status !== "notLoaded") throw new AppError("precondition_failed", "无法确认 Codex 会话可继续");
}

function startRejection(error: unknown): DelegationNotStartedError {
  if (error instanceof CodexWindowsFileScopeError) return new DelegationNotStartedError("windows_file_scope_unavailable");
  const code = error instanceof AppError ? error.code : "connector_unavailable";
  return new DelegationNotStartedError("session_unavailable", code);
}

function runningOutcome(run: Readonly<DelegationRun>, turn?: ObservedTurn): DelegationOutcome | undefined {
  if (turn?.progress === undefined) return undefined;
  return { state: "running", run, progress: turn.progress };
}

function itemPhase(item: z.infer<typeof itemNotification>["item"]): DelegationProgress["phase"] | undefined {
  if (item.type === "agentMessage" && item.phase === "final_answer") return "composing";
  if (item.type === "commandExecution") {
    const actions = item.commandActions ?? [];
    if (actions.some(({ type }) => type === "search" || type === "listFiles")) return "searching";
    if (actions.some(({ type }) => type === "read")) return "reading";
    return "using_tool";
  }
  if (item.type === "mcpToolCall" || item.type === "dynamicToolCall") return "using_tool";
  return undefined;
}

function parseResponse<T>(schema: z.ZodType<T>, response: unknown): T {
  const parsed = schema.safeParse(response);
  if (!parsed.success) throw new AppError("connector_response_invalid");
  return parsed.data;
}

async function* codexPages<T>(
  rpc: CodexAppServerRpc,
  method: string,
  params: Record<string, unknown>,
  schema: z.ZodType<{ data: T[]; nextCursor?: string | null | undefined }>,
): AsyncGenerator<T> {
  let cursor: string | null | undefined;
  const seen = new Set<string>();
  do {
    const response = parseResponse(schema, await rpc.request(method, {
      ...params, limit: 50, ...(cursor == null ? {} : { cursor }),
    }));
    yield* response.data;
    cursor = response.nextCursor;
    if (cursor != null) {
      if (seen.has(cursor)) throw new AppError("connector_response_invalid");
      seen.add(cursor);
    }
  } while (cursor != null);
}
