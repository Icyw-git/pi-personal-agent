import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import {
  createAgentSession,
  defineTool,
  ModelRuntime,
  SessionManager,
  SettingsManager,
  type FileEntry,
} from "@earendil-works/pi-coding-agent";
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
  type Model,
} from "@earendil-works/pi-ai/compat";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createFixedResourceLoader,
  PRIVATE_SYSTEM_PROMPT,
} from "../../src/adapters/pi/resourceLoader.js";
import { PiLaneSession } from "../../src/adapters/pi/session.js";
import { MOBILE_AGENT_SESSION_CHECKPOINT_MAX_BYTES } from "../../src/contracts/mobile.js";

const EVIDENCE_CANARY = "EVIDENCE-CANARY-9f27";

describe("Pi 原生会话连续性", () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "pi-session-continuity-"));
    mkdirSync(join(root, "private-cwd"), { recursive: true });
    mkdirSync(join(root, "private-agent"), { recursive: true });
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("同一会话和外部 entries 恢复保留工具结果，新建会话不继承", async () => {
    const cwd = join(root, "private-cwd");
    const agentDir = join(root, "private-agent");
    const runtime = await ModelRuntime.create({
      authPath: join(root, "auth.json"),
      modelsPath: null,
      refreshOnCreate: false,
    });
    const local = fauxProvider({
      api: "faux-continuity",
      provider: "continuity-local",
      models: [{ id: "continuity-model" }],
    });
    runtime.registerNativeProvider(local.provider);

    let sameSessionContext = "";
    let restoredContext = "";
    let freshContext = "";
    local.setResponses([
      fauxAssistantMessage([
        fauxToolCall(
          "read_synthetic_evidence",
          { query: "提交时间" },
          { id: "synthetic-evidence" },
        ),
      ], { stopReason: "toolUse" }),
      fauxAssistantMessage("第一次回答已经完成。"),
      (context) => {
        sameSessionContext = JSON.stringify(context.messages);
        return fauxAssistantMessage("同一会话看到了工具结果。");
      },
      (context) => {
        restoredContext = JSON.stringify(context.messages);
        return fauxAssistantMessage("恢复会话看到了工具结果。");
      },
      (context) => {
        freshContext = JSON.stringify(context.messages);
        return fauxAssistantMessage("新会话没有旧工具结果。");
      },
    ]);

    const evidenceTool = defineTool({
      name: "read_synthetic_evidence",
      label: "Read synthetic evidence",
      description: "Read one synthetic private-workspace evidence item.",
      parameters: {
        type: "object",
        properties: { query: { type: "string" } },
        required: ["query"],
        additionalProperties: false,
      },
      async execute() {
        return {
          content: [{ type: "text" as const, text: EVIDENCE_CANARY }],
          details: {},
        };
      },
    });
    const outputTool = defineTool({
      name: "write_synthetic_output",
      label: "Write synthetic output",
      description: "Write one synthetic private output.",
      parameters: {
        type: "object",
        properties: { content: { type: "string" } },
        required: ["content"],
        additionalProperties: false,
      },
      async execute() {
        return {
          content: [{ type: "text" as const, text: "synthetic output written" }],
          details: {},
        };
      },
    });
    const model = local.getModel() as unknown as Model<never>;
    const createSession = async (
      manager: SessionManager,
      tools = [evidenceTool],
    ) => {
      const { session } = await createAgentSession({
        cwd,
        agentDir,
        model,
        thinkingLevel: "off",
        modelRuntime: runtime,
        resourceLoader: createFixedResourceLoader(PRIVATE_SYSTEM_PROMPT),
        customTools: tools,
        tools: tools.map((tool) => tool.name),
        sessionManager: manager,
        settingsManager: SettingsManager.inMemory({
          compaction: { enabled: false },
          retry: { enabled: false },
        }),
      });
      session.setActiveToolsByName(tools.map((tool) => tool.name));
      return session;
    };

    const originalManager = SessionManager.inMemory(cwd);
    const original = await createSession(originalManager);
    await original.prompt("先读取合成证据。");
    await original.prompt("刚才工具返回了什么？");
    expect(sameSessionContext).toContain(EVIDENCE_CANARY);

    const header = originalManager.getHeader();
    if (header === null) throw new Error("Pi session header unavailable");
    const storedEntries = JSON.parse(JSON.stringify([
      header,
      ...originalManager.getEntries(),
    ])) as FileEntry[];
    expect(JSON.stringify(storedEntries)).toContain(EVIDENCE_CANARY);
    original.dispose();

    const restoredManager = SessionManager.inMemory(
      cwd,
      undefined,
      storedEntries,
    );
    const restored = await createSession(restoredManager, [outputTool]);
    const restoredToolNames = restored.getActiveToolNames();
    expect(restoredManager.getCwd()).toBe(cwd);
    await restored.prompt("恢复后再次引用刚才的工具结果。");
    expect(restoredContext).toContain(EVIDENCE_CANARY);
    expect(restoredToolNames).toEqual(["write_synthetic_output"]);
    expect(restoredManager.getSessionId()).toBe(originalManager.getSessionId());
    restored.dispose();

    const fresh = await createSession(SessionManager.inMemory(cwd));
    await fresh.prompt("这是一个独立的新工作项。");
    expect(freshContext).not.toContain(EVIDENCE_CANARY);
    fresh.dispose();

    expect(local.state.callCount).toBe(5);
  });

  it("重试从 Pi 用户消息的父入口分支，后续轮次不进入新上下文", async () => {
    const cwd = join(root, "private-cwd");
    const agentDir = join(root, "private-agent");
    const runtime = await ModelRuntime.create({
      authPath: join(root, "auth.json"),
      modelsPath: null,
      refreshOnCreate: false,
    });
    const local = fauxProvider({
      api: "faux-branch-retry",
      provider: "branch-retry-local",
      models: [{ id: "branch-retry-model" }],
    });
    runtime.registerNativeProvider(local.provider);
    let retryContext = "";
    local.setResponses([
      fauxAssistantMessage("FIRST-ANSWER"),
      fauxAssistantMessage("SELECTED-ANSWER"),
      fauxAssistantMessage("AFTER-ANSWER"),
      (context) => {
        retryContext = JSON.stringify(context.messages);
        return fauxAssistantMessage("RETRY-ANSWER");
      },
    ]);
    const model = local.getModel() as unknown as Model<never>;
    const createSession = async (manager: SessionManager) => {
      const { session } = await createAgentSession({
        cwd,
        agentDir,
        model,
        thinkingLevel: "off",
        modelRuntime: runtime,
        resourceLoader: createFixedResourceLoader(PRIVATE_SYSTEM_PROMPT),
        customTools: [],
        tools: [],
        sessionManager: manager,
        settingsManager: SettingsManager.inMemory({
          compaction: { enabled: false },
          retry: { enabled: false },
        }),
      });
      session.setActiveToolsByName([]);
      return session;
    };
    const wrap = (session: Awaited<ReturnType<typeof createSession>>) =>
      new PiLaneSession({
        lane: "private",
        session,
        fallback_provider_id: "branch-retry-local",
        fallback_model_id: "branch-retry-model",
      });

    const manager = SessionManager.inMemory(cwd);
    const first = wrap(await createSession(manager));
    await first.prompt("FIRST-QUESTION");
    await first.prompt("SELECTED-QUESTION");
    const selectedCheckpoint = first.capturePrivateCheckpoint();
    expect(selectedCheckpoint?.last_user_entry_id).toBeDefined();
    await first.prompt("AFTER-QUESTION");
    await first.dispose();

    const header = manager.getHeader();
    if (header === null) throw new Error("Pi session header unavailable");
    const entries = JSON.parse(JSON.stringify([
      header,
      ...manager.getEntries(),
    ])) as FileEntry[];
    const restoredManager = SessionManager.inMemory(cwd, undefined, entries);
    const restoredSession = await createSession(restoredManager);
    restoredManager.branch(
      selectedCheckpoint?.last_user_branch_from_entry_id ??
      (() => { throw new Error("selected branch point missing"); })(),
    );
    restoredSession.refreshContext();
    const restored = wrap(restoredSession);
    await restored.prompt("RETRY-QUESTION");

    expect(retryContext).toContain("FIRST-QUESTION");
    expect(retryContext).toContain("FIRST-ANSWER");
    expect(retryContext).not.toContain("SELECTED-QUESTION");
    expect(retryContext).not.toContain("SELECTED-ANSWER");
    expect(retryContext).not.toContain("AFTER-QUESTION");
    expect(retryContext).not.toContain("AFTER-ANSWER");
    expect(restored.capturePrivateCheckpoint()?.last_user_entry_id).toBeDefined();
    await restored.dispose();
  });

  it("50 轮 Pi 原生会话保持在快照预算内并可快速恢复", async () => {
    const cwd = join(root, "private-cwd");
    const agentDir = join(root, "private-agent");
    const runtime = await ModelRuntime.create({
      authPath: join(root, "auth.json"),
      modelsPath: null,
      refreshOnCreate: false,
    });
    const local = fauxProvider({
      api: "faux-capacity",
      provider: "capacity-local",
      models: [{ id: "capacity-model" }],
    });
    runtime.registerNativeProvider(local.provider);
    local.setResponses([
      ...Array.from(
        { length: 50 },
        (_, index) =>
          fauxAssistantMessage(
            `第 ${index + 1} 轮：${"合成上下文".repeat(180)}`,
          ),
      ),
      fauxAssistantMessage("50 轮后恢复完成。"),
    ]);
    const model = local.getModel() as unknown as Model<never>;
    const createSession = async (manager: SessionManager) => {
      const { session } = await createAgentSession({
        cwd,
        agentDir,
        model,
        thinkingLevel: "off",
        modelRuntime: runtime,
        resourceLoader: createFixedResourceLoader(PRIVATE_SYSTEM_PROMPT),
        customTools: [],
        tools: [],
        sessionManager: manager,
        settingsManager: SettingsManager.inMemory({
          compaction: { enabled: false },
          retry: { enabled: false },
        }),
      });
      session.setActiveToolsByName([]);
      return session;
    };

    const manager = SessionManager.inMemory(cwd);
    const session = await createSession(manager);
    for (let turn = 1; turn <= 50; turn += 1) {
      await session.prompt(`第 ${turn} 轮合成问题`);
    }
    const header = manager.getHeader();
    if (header === null) throw new Error("Pi session header unavailable");
    const entries = JSON.parse(JSON.stringify([
      header,
      ...manager.getEntries(),
    ])) as FileEntry[];
    const checkpointBytes = Buffer.byteLength(JSON.stringify(entries), "utf8");
    expect(manager.getEntries().length).toBeGreaterThanOrEqual(50);
    expect(checkpointBytes).toBeLessThan(
      MOBILE_AGENT_SESSION_CHECKPOINT_MAX_BYTES,
    );
    session.dispose();

    const started = performance.now();
    const restored = await createSession(
      SessionManager.inMemory(cwd, undefined, entries),
    );
    await restored.prompt("恢复后继续。");
    const restoreAndPromptMs = performance.now() - started;
    expect(restoreAndPromptMs).toBeLessThan(15_000);
    restored.dispose();
  });

  it("两个工作项交替恢复时各自工具证据和会话边界不串线", async () => {
    const cwdA = join(root, "workspace-a");
    const cwdB = join(root, "workspace-b");
    const agentDir = join(root, "private-agent");
    mkdirSync(cwdA, { recursive: true });
    mkdirSync(cwdB, { recursive: true });
    const runtime = await ModelRuntime.create({
      authPath: join(root, "auth.json"),
      modelsPath: null,
      refreshOnCreate: false,
    });
    const local = fauxProvider({
      api: "faux-work-items",
      provider: "work-items-local",
      models: [{ id: "work-items-model" }],
    });
    runtime.registerNativeProvider(local.provider);

    let restoredAContext = "";
    let restoredBContext = "";
    local.setResponses([
      fauxAssistantMessage([
        fauxToolCall(
          "read_synthetic_evidence",
          { query: "A" },
          { id: "work-item-a-evidence" },
        ),
      ], { stopReason: "toolUse" }),
      fauxAssistantMessage("任务 A 第一次回答完成。"),
      fauxAssistantMessage([
        fauxToolCall(
          "read_synthetic_evidence",
          { query: "B" },
          { id: "work-item-b-evidence" },
        ),
      ], { stopReason: "toolUse" }),
      fauxAssistantMessage("任务 B 第一次回答完成。"),
      (context) => {
        restoredAContext = JSON.stringify(context.messages);
        return fauxAssistantMessage("任务 A 恢复后继续。");
      },
      (context) => {
        restoredBContext = JSON.stringify(context.messages);
        return fauxAssistantMessage("任务 B 恢复后继续。");
      },
    ]);

    const evidenceTool = defineTool({
      name: "read_synthetic_evidence",
      label: "Read synthetic evidence",
      description: "Read one synthetic private-workspace evidence item.",
      parameters: {
        type: "object",
        properties: { query: { type: "string" } },
        required: ["query"],
        additionalProperties: false,
      },
      async execute(_toolCallId, { query }) {
        return {
          content: [{ type: "text" as const, text: `EVIDENCE-${query}` }],
          details: {},
        };
      },
    });
    const model = local.getModel() as unknown as Model<never>;
    const createSession = async (
      cwd: string,
      manager: SessionManager,
      tools = [evidenceTool],
    ) => {
      const { session } = await createAgentSession({
        cwd,
        agentDir,
        model,
        thinkingLevel: "off",
        modelRuntime: runtime,
        resourceLoader: createFixedResourceLoader(PRIVATE_SYSTEM_PROMPT),
        customTools: tools,
        tools: tools.map((tool) => tool.name),
        sessionManager: manager,
        settingsManager: SettingsManager.inMemory({
          compaction: { enabled: false },
          retry: { enabled: false },
        }),
      });
      session.setActiveToolsByName(tools.map((tool) => tool.name));
      return session;
    };
    const snapshot = (manager: SessionManager): FileEntry[] => {
      const header = manager.getHeader();
      if (header === null) throw new Error("Pi session header unavailable");
      return JSON.parse(JSON.stringify([
        header,
        ...manager.getEntries(),
      ])) as FileEntry[];
    };

    const managerA = SessionManager.inMemory(cwdA);
    const sessionA = await createSession(cwdA, managerA);
    await sessionA.prompt("任务 A 先读取自己的证据。");
    const entriesA = snapshot(managerA);
    sessionA.dispose();

    const managerB = SessionManager.inMemory(cwdB);
    const sessionB = await createSession(cwdB, managerB);
    await sessionB.prompt("任务 B 先读取自己的证据。");
    const entriesB = snapshot(managerB);
    sessionB.dispose();

    const restoredA = await createSession(
      cwdA,
      SessionManager.inMemory(cwdA, undefined, entriesA),
      [],
    );
    await restoredA.prompt("任务 A 切换到后台后继续。");
    restoredA.dispose();

    const restoredB = await createSession(
      cwdB,
      SessionManager.inMemory(cwdB, undefined, entriesB),
      [],
    );
    await restoredB.prompt("任务 B 切换到后台后继续。");
    restoredB.dispose();

    expect(restoredAContext).toContain("EVIDENCE-A");
    expect(restoredAContext).not.toContain("EVIDENCE-B");
    expect(restoredBContext).toContain("EVIDENCE-B");
    expect(restoredBContext).not.toContain("EVIDENCE-A");
    expect(local.state.callCount).toBe(6);
  });
});
