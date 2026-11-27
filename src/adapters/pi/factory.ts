/**
 * Pi lane session factory。
 *
 * 配置全部显式：不调用无参数 create，不读取用户全局 Pi 配置。
 * private 使用 in-memory SessionManager、空资源和仅本地 provider；每个请求
 * 获得宿主登记的有限工具面，创建后再次核对持久化状态与精确工具名单。
 */

import {
  createAgentSession,
  createEditToolDefinition,
  createGrepToolDefinition,
  createLsToolDefinition,
  createReadToolDefinition,
  createWriteToolDefinition,
  defineTool,
  ModelRuntime,
  SessionManager,
  SettingsManager,
  type AgentSession,
  type FileEntry,
  type Skill,
  type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { access } from "node:fs/promises";
import { homedir } from "node:os";
import { parse, win32 } from "node:path";
import { promisify } from "node:util";
import type { Model } from "@earendil-works/pi-ai/compat";
import { AppError } from "../../contracts/errors.js";
import type { Lane } from "../../contracts/lane.js";
import type {
  MobileAgentModelOption,
  MobileAgentModelSettings,
  MobileAgentThinkingLevel,
} from "../../contracts/mobile.js";
import type {
  LaneSession,
  LaneSessionFactory,
  LaneToolDefinition,
  OpenPrivateSessionInput,
  OpenProjectionSessionInput,
  OpenPublicSessionInput,
  PrivateLaneSessionCheckpoint,
} from "../../ports/laneRunner.js";
import { canonicalProjectionText } from "../../domain/projection.js";
import {
  buildProjectionSystemPrompt,
  createFixedResourceLoader,
  PRIVATE_SYSTEM_PROMPT,
  PUBLIC_READ_ONLY_SYSTEM_PROMPT,
  PUBLIC_SYSTEM_PROMPT,
  PUBLIC_WORKSPACE_WRITE_SYSTEM_PROMPT,
} from "./resourceLoader.js";
import type { ActivatedPrivateSkills } from "./privateSkills.js";
import { createLocalFindTool } from "./localFindTool.js";
import { createWindowsFileIndexTool } from "./windowsFileIndex.js";
import { createWorkspaceTools } from "./workspaceTools.js";
import { PiLaneSession } from "./session.js";
import {
  mobileModelOptions,
  supportedThinkingLevels,
  type PiPrivateModelOption,
} from "./modelSettings.js";

interface PiPublicProfileBase {
  readonly profile_id: string;
  readonly cwd: string;
  readonly agent_dir: string;
  readonly session_dir: string;
  readonly runtime: ModelRuntime;
  readonly model: Model<never>;
}

export type PiPublicProfileOptions = PiPublicProfileBase & (
  | { readonly tool_profile?: "chat-only"; readonly workspace_root?: never }
  | { readonly tool_profile: "read-only" | "workspace-write"; readonly workspace_root: string }
) & {
  readonly thinking_level?: MobileAgentThinkingLevel | undefined;
};

export interface PiPrivateProfileOptions {
  readonly profile_id: string;
  readonly cwd: string;
  readonly agent_dir: string;
  readonly runtime: ModelRuntime;
  readonly model: Model<never>;
  /** 宿主显式登记的模型选项；省略时仅保留原单一模型。 */
  readonly model_options?: readonly PiPrivateModelOption[] | undefined;
  readonly default_model_id?: string | undefined;
  readonly local_provider_id: string;
  /** 宿主显式启用的已核验 private Skill 快照。 */
  readonly private_skills?: ActivatedPrivateSkills | undefined;
}

export interface PiLaneSessionFactoryOptions {
  readonly public: PiPublicProfileOptions;
  readonly private: PiPrivateProfileOptions;
}

/** 显式创建 ModelRuntime；不读取默认 ~/.pi 授权与模型配置。 */
export async function createExplicitModelRuntime(input: {
  readonly auth_path: string;
  readonly models_path: string | null;
}): Promise<ModelRuntime> {
  return ModelRuntime.create({
    authPath: input.auth_path,
    modelsPath: input.models_path,
    refreshOnCreate: false,
  });
}

function inMemorySettings(contextModels?: readonly PiPrivateModelOption[]): SettingsManager {
  return SettingsManager.inMemory({
    compaction: contextModels === undefined
      ? { enabled: false }
      : {
          enabled: true,
          modelOverrides: Object.fromEntries(contextModels.map(({ model }) => [
            `${model.provider}/${model.id}`,
            {
              reserveTokens: Math.min(16_384, Math.floor(model.contextWindow / 4)),
              keepRecentTokens: Math.min(20_000, Math.floor(model.contextWindow / 3)),
            },
          ])),
        },
    retry: { enabled: false },
  });
}

function checkpointEntries(
  checkpoint: PrivateLaneSessionCheckpoint,
): FileEntry[] {
  const entries: unknown = JSON.parse(checkpoint.entries_json);
  if (!Array.isArray(entries)) {
    throw new AppError("lane_mismatch", "私有会话快照格式无效");
  }
  return entries as FileEntry[];
}

function laneTools(
  tools: readonly LaneToolDefinition[],
  allowImageResults = false,
): ToolDefinition[] | undefined {
  if (tools.length === 0) return undefined;
  const names = new Set<string>();
  for (const tool of tools) {
    if (
      !/^[a-z][a-z0-9_]{0,63}$/u.test(tool.name) ||
      names.has(tool.name)
    ) {
      throw new AppError("invalid_request", "宿主工具名称无效或重复");
    }
    names.add(tool.name);
  }
  return tools.map((tool) =>
    defineTool({
      name: tool.name,
      label: tool.label,
      description: tool.description,
      parameters: tool.parameters,
      async execute(id, args, signal, _onUpdate, ctx) {
        const images: { type: "image"; mimeType: string; data: string }[] = [];
        const acceptsImageResults = allowImageResults && ctx.model?.input.includes("image");
        const text = await tool.execute(id, args, signal, acceptsImageResults
          ? (image) => images.push({ type: "image", mimeType: image.mime_type, data: image.data })
          : undefined);
        return {
          content: [{ type: "text" as const, text }, ...images],
          details: {},
        };
      },
    }),
  );
}

const runFile = promisify(execFile);

async function localFileRoots(cwd: string, signal?: AbortSignal) {
  const home = homedir();
  if (process.platform !== "win32") return { home, roots: [parse(cwd).root] };
  const powershell = win32.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const { stdout } = await runFile(powershell, ["-NoProfile", "-NonInteractive", "-Command",
    "[IO.DriveInfo]::GetDrives() | Where-Object { $_.DriveType -in 'Fixed','Removable','CDRom','Ram' -and $_.IsReady } | ForEach-Object { $_.Name }"],
    { windowsHide: true, timeout: 5_000, maxBuffer: 4096, ...(signal === undefined ? {} : { signal }) });
  return { home, roots: stdout.split(/\r?\n/u).map((line) => line.trim()).filter((line) => /^[a-z]:\\$/iu.test(line)) };
}

function privateReadTool(cwd: string, pdf: LaneToolDefinition | undefined, office: LaneToolDefinition | undefined) {
  const read = createReadToolDefinition(cwd);
  if (pdf === undefined && office === undefined) return read;
  const nativeExecute = read.execute;
  if (pdf !== undefined) {
    read.description += " For a local PDF, returns a text window from page 1 and the page count. Use read_local_pc_pdf for other pages, longer sections or page images.";
  }
  if (office !== undefined) {
    read.description += " For local DOCX, PPTX and XLSX files, reads the first paragraph group, slide or worksheet window. Use read_local_pc_office to choose other sections or exact worksheet cells.";
  }
  read.execute = (id, input, signal, onUpdate, context) => {
    const reader = /\.pdf$/iu.test(input.path) ? pdf : /\.(?:docx|pptx|xlsx)$/iu.test(input.path) ? office : undefined;
    if (reader === undefined) return nativeExecute(id, input, signal, onUpdate, context);
    // Pi resolves the path as usual and gives the installed reader the absolute local path.
    const documentRead = createReadToolDefinition(cwd, { operations: {
      access,
      async readFile(path) {
        const content = await reader.execute(id, { path, max_chars: 6_000 }, signal);
        return Buffer.from(content, "utf8");
      },
    } });
    return documentRead.execute(id, { path: input.path }, signal, onUpdate, context);
  };
  return read;
}

function privateNativeFileTools(cwd: string, pdf: LaneToolDefinition | undefined, office: LaneToolDefinition | undefined): ToolDefinition<any, any, any>[] {
  return [
    privateReadTool(cwd, pdf, office),
    createLsToolDefinition(cwd),
    createLocalFindTool(cwd),
    createGrepToolDefinition(cwd),
    createWriteToolDefinition(cwd),
    createEditToolDefinition(cwd),
    ...(laneTools([
      ...(process.platform === "win32" ? [createWindowsFileIndexTool()] : []),
      {
        name: "list_pc_search_roots", label: "Local search locations",
        description: "List the home folder and mounted local drive roots for searching this computer when the target folder is unknown.",
        parameters: { type: "object", properties: {}, additionalProperties: false },
        async execute(_id, _args, signal) { return JSON.stringify(await localFileRoots(cwd, signal)); },
      },
    ]) ?? []),
  ];
}

interface CreateSessionInput {
  readonly cwd: string;
  readonly agentDir: string;
  readonly runtime: ModelRuntime;
  readonly model: Model<never>;
  readonly thinkingLevel?: "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max" | undefined;
  readonly systemPrompt: string;
  readonly sessionManager: SessionManager;
  readonly customTools?: ToolDefinition[] | undefined;
  readonly skills?: readonly Skill[] | undefined;
  readonly contextModels?: readonly PiPrivateModelOption[];
}

async function createSession(input: CreateSessionInput): Promise<AgentSession> {
  const { session } = await createAgentSession({
    cwd: input.cwd,
    agentDir: input.agentDir,
    model: input.model,
    thinkingLevel: input.thinkingLevel ?? "off",
    modelRuntime: input.runtime,
    resourceLoader: createFixedResourceLoader(input.systemPrompt, input.skills),
    ...(input.customTools === undefined
      ? { noTools: "all" }
      : { customTools: input.customTools, tools: input.customTools.map((tool) => tool.name) }),
    sessionManager: input.sessionManager,
    settingsManager: inMemorySettings(input.contextModels),
  });
  return session;
}

export async function openPiPublicSession(
  options: PiPublicProfileOptions,
  input: OpenPublicSessionInput,
  publicTools: readonly LaneToolDefinition[] = [],
): Promise<LaneSession> {
  const profile = options.tool_profile;
  const workspaceTools = profile === "read-only" || profile === "workspace-write"
    ? await createWorkspaceTools(options.workspace_root, profile)
    : [];
  const customTools = [...workspaceTools, ...(laneTools(publicTools) ?? [])];
  const basePrompt = profile === "workspace-write"
    ? PUBLIC_WORKSPACE_WRITE_SYSTEM_PROMPT
    : profile === "read-only" ? PUBLIC_READ_ONLY_SYSTEM_PROMPT : PUBLIC_SYSTEM_PROMPT;
  const systemPrompt = publicTools.length === 0 ? basePrompt : [
    profile === "read-only" || profile === "workspace-write" ? basePrompt :
      "You are a public-lane assistant. Do not request private files, credentials, accounts, or private-lane history.",
    "Use the supplied public source tool when it helps answer the user's request. Use only public data in its arguments.",
  ].join("\n");
  const session = await createSession({
    cwd: options.cwd,
    agentDir: options.agent_dir,
    runtime: options.runtime,
    model: options.model,
    thinkingLevel: input.model_settings?.thinking_level ?? options.thinking_level,
    systemPrompt,
    sessionManager: input.session_id === undefined
      ? SessionManager.create(options.cwd, options.session_dir)
      : await recoverPublicSession(options, input.session_id),
    ...(customTools.length === 0 ? {} : { customTools }),
  });
  return new PiLaneSession({
    lane: "public",
    session,
    fallback_provider_id: options.model.provider,
    fallback_model_id: options.model.id,
  });
}

async function recoverPublicSession(options: PiPublicProfileOptions, sessionId: string): Promise<SessionManager> {
  const sessions = await SessionManager.list(options.cwd, options.session_dir);
  const found = sessions.find((session) => session.id === sessionId);
  if (found === undefined) throw new AppError("precondition_failed", "公共会话不存在");
  return SessionManager.open(found.path, options.session_dir, options.cwd);
}

export class PiLaneSessionFactory implements LaneSessionFactory {
  readonly public_profile_id: string;
  readonly private_profile_id: string;
  readonly public_provider_id: string;
  readonly private_model_options: readonly MobileAgentModelOption[];
  readonly private_default_model_settings: MobileAgentModelSettings;
  readonly private_model_config_revision: string;
  private readonly publicOptions: PiPublicProfileOptions;
  private readonly privateOptions: PiPrivateProfileOptions;
  private readonly privateModelOptions: readonly PiPrivateModelOption[];

  constructor(options: PiLaneSessionFactoryOptions) {
    this.publicOptions = options.public;
    this.privateOptions = options.private;
    this.public_profile_id = options.public.profile_id;
    this.private_profile_id = options.private.profile_id;
    this.public_provider_id = options.public.model.provider;
    this.privateModelOptions = options.private.model_options ?? [{
      id: "local_default",
      label: "本地默认",
      model: options.private.model,
      default_thinking_level: "off",
    }];
    this.private_model_options = mobileModelOptions(this.privateModelOptions);
    const defaultModelId = options.private.default_model_id ??
      this.privateModelOptions[0]?.id;
    const defaultOption = this.privateModelOptions.find(
      ({ id }) => id === defaultModelId,
    );
    if (defaultOption === undefined) {
      throw new AppError("lane_mismatch", "私有默认模型未登记");
    }
    for (const option of this.privateModelOptions) {
      if (!supportedThinkingLevels(option).includes(option.default_thinking_level)) {
        throw new AppError("lane_mismatch", "私有默认推理强度不受模型支持");
      }
    }
    this.private_default_model_settings = {
      model_id: defaultOption.id,
      thinking_level: defaultOption.default_thinking_level,
    };
    this.private_model_config_revision = createHash("sha256")
      .update(JSON.stringify({
        models: this.privateModelOptions.map((option) => ({
          id: option.id,
          label: option.label,
          provider: option.model.provider,
          model: option.model.id,
          api: option.model.api,
          endpoint: option.model.baseUrl,
          input: option.model.input,
          context_window: option.model.contextWindow,
          max_tokens: option.model.maxTokens,
          available_thinking_levels: supportedThinkingLevels(option),
          default_thinking_level: option.default_thinking_level,
        })),
        default_model_id: defaultOption.id,
      }))
      .digest("hex")
      .slice(0, 32);
    this.assertPrivateModel();
  }

  async openPublic(input: OpenPublicSessionInput): Promise<LaneSession> {
    return openPiPublicSession(this.publicOptions, input, input.tools ?? []);
  }

  async openPrivate(
    input: OpenPrivateSessionInput = {},
  ): Promise<PiLaneSession> {
    this.assertPrivateModel();
    // Pi virtual models can route summarization to a different provider.
    if (input.manage_context && this.privateModelOptions.some(({ model }) => String(model.api) === "pi-virtual")) {
      throw new AppError("lane_mismatch", "私密上下文整理只使用本地直连模型");
    }
    const settings = input.model_settings ?? this.private_default_model_settings;
    const option = this.privateModelOptions.find(({ id }) => id === settings.model_id);
    if (option === undefined) {
      throw new AppError("precondition_failed", "模型选项不存在");
    }
    const tools = input.tools ?? [];
    const skillTool = this.privateOptions.private_skills?.tool();
    const localPdf = tools.find(({ name }) => name === "read_local_pc_pdf");
    const localOffice = tools.find(({ name }) => name === "read_local_pc_office");
    const nativeFileTools = input.native_file_tools === true
      ? privateNativeFileTools(this.privateOptions.cwd, localPdf, localOffice)
      : [];
    const privateTools = laneTools(
      skillTool === undefined ? tools : [skillTool, ...tools],
      true,
    ) ?? [];
    const customTools = [...nativeFileTools, ...privateTools];
    const sessionManager = input.checkpoint === undefined
      ? SessionManager.inMemory(this.privateOptions.cwd)
      : SessionManager.inMemory(
          this.privateOptions.cwd,
          undefined,
          checkpointEntries(input.checkpoint),
        );
    const expected = [
      ...nativeFileTools.map((tool) => tool.name),
      ...(skillTool === undefined ? [] : [skillTool.name]),
      ...tools.map((tool) => tool.name),
    ].sort();
    const session = await createSession({
      cwd: this.privateOptions.cwd,
      agentDir: this.privateOptions.agent_dir,
      runtime: this.privateOptions.runtime,
      model: option.model,
      thinkingLevel: settings.thinking_level,
      systemPrompt: nativeFileTools.length === 0 ? PRIVATE_SYSTEM_PROMPT : [
        PRIVATE_SYSTEM_PROMPT,
        "This conversation can search the entire computer under the current Windows user's file permissions. Read a known path directly. For a partial name or remembered content phrase with an unknown location, try search_indexed_pc_files when available; pass filename fragments as query and indexed content phrases as content, together with any known folder or extension. If the index has no suitable candidate, use find with remembered name fragments or grep in likely folders, using list_pc_search_roots to locate other folders and drives as needed. Use budget_ms for an exploratory filename scan and inspect any useful results before expanding it. Prefer reading likely candidate files over starting a content search at a drive root. Join relative find hits to its reported directory. Inspect a suitable hit directly before searching more or asking for a location. If still unresolved, report which scopes were checked and whether the results were limited. Never claim a read or search ran unless a tool result confirms it.",
        ...(localPdf !== undefined
          ? ["For a PDF found on the computer, use read_local_pc_pdf with its absolute path. If the user refers to a PDF previously opened through a live computer link, use search_local_pc_file_history (scope=current_conversation for this conversation), then pass its file_ref to read_local_pc_pdf. Use attachment history for uploaded files and saved attachment copies. Read each required page, cite page numbers, and report unchecked pages."]
          : []),
        ...(localOffice !== undefined
          ? ["Use read_local_pc_office to read DOCX, PPTX and XLSX originals directly by absolute path or a file_ref from search_local_pc_file_history. Select the requested section or worksheet cells. For a preview use attach_local_pc_file with operation=open for the same version. Save copies when the user requests them."]
          : []),
      ].join("\n"),
      sessionManager,
      ...(input.manage_context ? { contextModels: this.privateModelOptions } : {}),
      skills: this.privateOptions.private_skills?.descriptors(),
      ...(customTools.length === 0 ? {} : { customTools }),
    });
    if (input.branch_from_entry_id === null) {
      session.sessionManager.resetLeaf();
      session.refreshContext();
    } else if (input.branch_from_entry_id !== undefined) {
      if (session.sessionManager.getEntry(input.branch_from_entry_id) === undefined) {
        session.dispose();
        throw new AppError("precondition_failed", "Pi 分支点不存在");
      }
      session.sessionManager.branch(input.branch_from_entry_id);
      session.refreshContext();
    }
    session.setActiveToolsByName(expected);
    const wrapped = new PiLaneSession({
      lane: "private",
      session,
      ...(input.manage_context ? { manage_context: true } : {}),
      model_options: this.privateModelOptions,
      current_model_option_id: option.id,
      fallback_provider_id: this.privateOptions.local_provider_id,
      fallback_model_id: option.model.id,
    });
    const diagnostics = wrapped.diagnostics();
    const actual = [...diagnostics.tool_names].sort();
    if (
      diagnostics.persisted ||
      (input.checkpoint !== undefined &&
        diagnostics.session_ref !== input.checkpoint.session_id) ||
      actual.length !== expected.length ||
      actual.some((name, index) => name !== expected[index])
    ) {
      await wrapped.dispose();
      throw new AppError("lane_mismatch", "私有会话未通过隔离检查");
    }
    return wrapped;
  }

  async compactPrivateContext(
    checkpoint: PrivateLaneSessionCheckpoint,
    settings: MobileAgentModelSettings,
    signal: AbortSignal,
  ): Promise<PrivateLaneSessionCheckpoint> {
    const session = await this.openPrivate({
      checkpoint, model_settings: settings, manage_context: true,
    });
    try {
      return await session.compactContext(signal);
    } finally {
      await session.dispose();
    }
  }

  async openProjection(input: OpenProjectionSessionInput): Promise<LaneSession> {
    const session = await createSession({
      cwd: this.publicOptions.cwd,
      agentDir: this.publicOptions.agent_dir,
      runtime: this.publicOptions.runtime,
      model: this.publicOptions.model,
      systemPrompt: buildProjectionSystemPrompt(
        canonicalProjectionText(input.projection),
      ),
      sessionManager: SessionManager.create(
        this.publicOptions.cwd,
        this.publicOptions.session_dir,
      ),
    });
    return this.wrap("projection", session);
  }

  private assertPrivateModel(): void {
    for (const { model } of this.privateModelOptions) {
      if (model.provider !== this.privateOptions.local_provider_id) {
        throw new AppError("lane_mismatch", "私有 lane 只接受本地 provider");
      }
    }
    if (this.privateOptions.runtime.getProvider(this.privateOptions.local_provider_id) === undefined) {
      throw new AppError("local_model_unavailable");
    }
  }

  private wrap(lane: Lane, session: AgentSession): LaneSession {
    const profile =
      lane === "private" ? this.privateOptions : this.publicOptions;
    return new PiLaneSession({
      lane,
      session,
      fallback_provider_id:
        lane === "private"
          ? this.privateOptions.local_provider_id
          : profile.model.provider,
      fallback_model_id: profile.model.id,
    });
  }
}
