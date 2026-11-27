import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  ModelRuntime,
  SessionManager,
} from "@earendil-works/pi-coding-agent";
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
  type FauxProviderHandle,
  type Model,
} from "@earendil-works/pi-ai/compat";
import { AppError } from "../../src/contracts/errors.js";
import { FakeConversationReader } from "../../src/adapters/fake/fakeConversationReader.js";
import { ConversationSearchService } from "../../src/application/conversationSearchService.js";
import { pairedDeviceActor } from "../../src/application/support.js";
import {
  buildProjectionSystemPrompt,
  PRIVATE_SYSTEM_PROMPT,
} from "../../src/adapters/pi/resourceLoader.js";
import { PiLaneSessionFactory } from "../../src/adapters/pi/factory.js";
import { makeDeviceId } from "../../src/contracts/ids.js";
import { canonicalProjectionText } from "../../src/domain/projection.js";
import type { ProjectedPayload } from "../../src/contracts/lane.js";
import type {
  LaneRuntimeEvent,
  LaneSession,
} from "../../src/ports/laneRunner.js";
import { createHarness } from "../support/harness.js";

const PRIVATE_CANARY = "CANARY-PRIVATE-4b8e";
const WAITING_CANARY = "CANARY-WAITING-2f0a";
const SYNTHETIC_PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

function listFiles(root: string): string[] {
  try {
    return readdirSync(root, { recursive: true })
      .map(String)
      .filter((entry) => entry.includes("."));
  } catch {
    return [];
  }
}

function readAll(root: string): string {
  return listFiles(root)
    .map((file) => {
      try {
        return readFileSync(join(root, file), "utf8");
      } catch {
        return "";
      }
    })
    .join("\n");
}

describe("Pi lane sessions (faux provider)", () => {
  let root: string;
  let runtime: ModelRuntime;
  let cloud: FauxProviderHandle;
  let local: FauxProviderHandle;
  let factory: PiLaneSessionFactory;
  let publicSessionDir: string;
  let sessions: LaneSession[];

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), "pi-lane-test-"));
    publicSessionDir = join(root, "public-sessions");
    const privateCwd = join(root, "private-cwd");
    const publicCwd = join(root, "public-cwd");
    mkdirSync(privateCwd, { recursive: true });
    mkdirSync(publicCwd, { recursive: true });
    mkdirSync(publicSessionDir, { recursive: true });
    mkdirSync(join(root, "public-agent"), { recursive: true });
    mkdirSync(join(root, "private-agent"), { recursive: true });

    runtime = await ModelRuntime.create({
      authPath: join(root, "auth.json"),
      modelsPath: null,
      refreshOnCreate: false,
    });
    cloud = fauxProvider({
      api: "faux-cloud",
      provider: "fake-cloud",
      models: [{ id: "fake-cloud-model" }],
    });
    local = fauxProvider({
      api: "faux-local",
      provider: "fake-local",
      models: [
        { id: "fake-local-model", input: ["text"] },
        { id: "fake-local-reasoning", reasoning: true, input: ["text", "image"] },
      ],
    });
    runtime.registerNativeProvider(cloud.provider);
    runtime.registerNativeProvider(local.provider);

    factory = new PiLaneSessionFactory({
      public: {
        profile_id: "public-profile",
        cwd: publicCwd,
        agent_dir: join(root, "public-agent"),
        session_dir: publicSessionDir,
        runtime,
        model: cloud.getModel() as unknown as Model<never>,
      },
      private: {
        profile_id: "private-profile",
        cwd: privateCwd,
        agent_dir: join(root, "private-agent"),
        runtime,
        model: local.getModel() as unknown as Model<never>,
        local_provider_id: "fake-local",
      },
    });
    sessions = [];
  });

  afterEach(async () => {
    for (const session of sessions) {
      await session.dispose();
    }
    rmSync(root, { recursive: true, force: true });
  });

  async function openPrivate(): Promise<LaneSession> {
    const session = await factory.openPrivate();
    sessions.push(session);
    return session;
  }

  async function openPublic(sessionId?: string): Promise<LaneSession> {
    const session = await factory.openPublic(
      sessionId === undefined ? {} : { session_id: sessionId },
    );
    sessions.push(session);
    return session;
  }

  it("private 只走本地 provider、内存会话、零工具，cloud 调用为 0", async () => {
    let seenContext: unknown;
    local.setResponses([
      (context) => {
        seenContext = context;
        return fauxAssistantMessage(`摘要：${PRIVATE_CANARY}`);
      },
    ]);

    const session = await openPrivate();
    const events: LaneRuntimeEvent[] = [];
    session.subscribe((event) => events.push(event));

    await session.prompt(`私密输入 ${PRIVATE_CANARY}`);

    expect(local.state.callCount).toBe(1);
    expect(cloud.state.callCount).toBe(0);
    expect(JSON.stringify(seenContext)).toContain(PRIVATE_CANARY);

    const diagnostics = session.diagnostics();
    expect(diagnostics.lane).toBe("private");
    expect(diagnostics.persisted).toBe(false);
    expect(diagnostics.tool_names).toEqual([]);
    expect(diagnostics.provider_id).toBe("fake-local");

    expect(session.getCommittedText()).toBe(`摘要：${PRIVATE_CANARY}`);
    expect(session.hasAuthoritativeText()).toBe(true);
    expect(session.isActive()).toBe(false);
    expect(events.some((event) => event.type === "delta")).toBe(true);
    expect(events.some((event) => event.type === "message_committed")).toBe(true);
    expect(events.at(-1)).toEqual({ type: "settled", aborted: false });

    expect(readAll(publicSessionDir)).not.toContain(PRIVATE_CANARY);
    expect(readAll(publicSessionDir)).not.toContain("摘要");
    expect(readAll(join(root, "private-agent"))).not.toContain(PRIVATE_CANARY);
    expect(readAll(join(root, "private-cwd"))).not.toContain(PRIVATE_CANARY);
  });

  it.each([
    { from: "local_fast", to: "local_deep", nextCanSeeImage: true },
    { from: "local_deep", to: "local_fast", nextCanSeeImage: false },
  ] as const)("切换模型 $from → $to 后按当前模型读取图片且保留既有答复", async ({ from, to, nextCanSeeImage }) => {
    const settings = {
      local_fast: { model: "fake-local-model", thinking: "off", reasoning: undefined },
      local_deep: { model: "fake-local-reasoning", thinking: "high", reasoning: "high" },
    } as const;
    const first = settings[from];
    const next = settings[to];
    const calls: Array<{ model: string; reasoning: string | undefined }> = [];
    const imageResults: unknown[] = [];
    let markToolStarted!: () => void;
    let releaseTool!: () => void;
    const toolStarted = new Promise<void>((resolve) => { markToolStarted = resolve; });
    const toolRelease = new Promise<void>((resolve) => { releaseTool = resolve; });
    local.setResponses([
      (_context, options, _state, model) => {
        calls.push({ model: model.id, reasoning: options?.reasoning });
        return fauxAssistantMessage("第一段答复");
      },
      (_context, options, _state, model) => {
        calls.push({ model: model.id, reasoning: options?.reasoning });
        return fauxAssistantMessage(
          [fauxToolCall("read_private_evidence", {}, { id: "switch-evidence" })],
          { stopReason: "toolUse" },
        );
      },
      (_context, options, _state, model) => {
        calls.push({ model: model.id, reasoning: options?.reasoning });
        return fauxAssistantMessage(
          [fauxToolCall("read_private_evidence", {}, { id: "read-image-after-switch" })],
          { stopReason: "toolUse" },
        );
      },
      ({ messages }, options, _state, model) => {
        calls.push({ model: model.id, reasoning: options?.reasoning });
        const result = messages.find((message) =>
          message.role === "toolResult" && message.toolCallId === "read-image-after-switch",
        );
        imageResults.push(result?.content);
        return fauxAssistantMessage("第二段答复");
      },
    ]);
    const modelFactory = new PiLaneSessionFactory({
      public: {
        profile_id: "public-profile",
        cwd: join(root, "public-cwd"),
        agent_dir: join(root, "public-agent"),
        session_dir: publicSessionDir,
        runtime,
        model: cloud.getModel() as unknown as Model<never>,
      },
      private: {
        profile_id: "private-profile",
        cwd: join(root, "private-cwd"),
        agent_dir: join(root, "private-agent"),
        runtime,
        model: local.getModel() as unknown as Model<never>,
        model_options: [
          {
            id: "local_fast",
            label: "本地快速",
            model: local.getModel("fake-local-model") as unknown as Model<never>,
            default_thinking_level: "off",
          },
          {
            id: "local_deep",
            label: "本地深入",
            model: local.getModel("fake-local-reasoning") as unknown as Model<never>,
            default_thinking_level: "high",
          },
        ],
        default_model_id: "local_fast",
        local_provider_id: "fake-local",
      },
    });
    const session = await modelFactory.openPrivate({
      model_settings: { model_id: from, thinking_level: first.thinking },
      tools: [{
        name: "read_private_evidence",
        label: "合成资料",
        description: "读取一条合成资料。",
        parameters: { type: "object", properties: {}, additionalProperties: false },
        async execute(id, _input, _signal, addImage) {
          if (id === "switch-evidence") {
            markToolStarted();
            await toolRelease;
            return "SYNTHETIC-SWITCH-EVIDENCE";
          }
          if (addImage === undefined) return "vision_unavailable";
          addImage({ mime_type: "image/png", data: SYNTHETIC_PNG });
          return "合成图片";
        },
      }],
    });
    sessions.push(session);

    await session.prompt("先深入分析");
    expect(calls[0]).toEqual({
      model: first.model,
      reasoning: first.reasoning,
    });
    expect(session.getCommittedText()).toBe("第一段答复");

    const pending = session.prompt("再查一条资料");
    try {
      await Promise.race([
        toolStarted,
        pending.then(() => { throw new Error("没有执行合成资料工具"); }),
      ]);
      expect(session.isActive()).toBe(true);
      await session.configurePrivateModel(to, next.thinking);
      expect(calls).toEqual([
        { model: first.model, reasoning: first.reasoning },
        { model: first.model, reasoning: first.reasoning },
      ]);
    } finally {
      releaseTool();
      await pending;
    }
    expect(calls.slice(2)).toEqual([
      { model: next.model, reasoning: next.reasoning },
      { model: next.model, reasoning: next.reasoning },
    ]);
    const expectedImageResult = nextCanSeeImage ? [
      { type: "text", text: "合成图片" },
      { type: "image", mimeType: "image/png", data: SYNTHETIC_PNG },
    ] : [{ type: "text", text: "vision_unavailable" }];
    expect(imageResults).toEqual([expectedImageResult]);
    expect(session.capturePrivateCheckpoint()?.entries_json).toContain("第一段答复");
    expect(session.getCommittedText()).toBe("第二段答复");
    expect(local.state.callCount).toBe(4);
    expect(cloud.state.callCount).toBe(0);
  });

  it("模型目录修订随手机选项和实际推理配置变化", () => {
    const create = (input: {
      readonly label?: string;
      readonly defaultModelId?: string;
      readonly useReasoningModel?: boolean;
      readonly endpoint?: string;
      readonly contextWindow?: number;
    } = {}) => new PiLaneSessionFactory({
      public: {
        profile_id: "public-profile",
        cwd: join(root, "public-cwd"),
        agent_dir: join(root, "public-agent"),
        session_dir: publicSessionDir,
        runtime,
        model: cloud.getModel() as unknown as Model<never>,
      },
      private: {
        profile_id: "private-profile",
        cwd: join(root, "private-cwd"),
        agent_dir: join(root, "private-agent"),
        runtime,
        model: local.getModel("fake-local-reasoning") as unknown as Model<never>,
        model_options: [{
          id: "local",
          label: input.label ?? "本地模型",
          model: {
            ...(local.getModel(input.useReasoningModel === true
              ? "fake-local-reasoning" : "fake-local-model") as unknown as Model<never>),
            ...(input.endpoint === undefined ? {} : { baseUrl: input.endpoint }),
            ...(input.contextWindow === undefined ? {} : { contextWindow: input.contextWindow }),
          },
          default_thinking_level: input.useReasoningModel === true ? "high" : "off",
        }],
        default_model_id: input.defaultModelId ?? "local",
        local_provider_id: "fake-local",
      },
    });

    const baseline = create();
    expect(create().private_model_config_revision).toBe(
      baseline.private_model_config_revision,
    );
    expect(create({ label: "本地均衡" }).private_model_config_revision).not.toBe(
      baseline.private_model_config_revision,
    );
    expect(create({ useReasoningModel: true }).private_model_config_revision).not.toBe(
      baseline.private_model_config_revision,
    );
    expect(create({ endpoint: "http://127.0.0.1:11435/v1" }).private_model_config_revision).not.toBe(
      baseline.private_model_config_revision,
    );
    expect(create({ contextWindow: 4096 }).private_model_config_revision).not.toBe(
      baseline.private_model_config_revision,
    );
  });

  it("private 使用 Pi 原生图片输入，图片只留在内存会话", async () => {
    let seenContext: unknown;
    local.setResponses([
      (context) => {
        seenContext = context;
        return fauxAssistantMessage("已查看合成图片");
      },
    ]);

    const session = await openPrivate();
    await session.prompt("查看这张合成图片", [{
      mime_type: "image/png",
      data: SYNTHETIC_PNG,
    }]);

    expect(JSON.stringify(seenContext)).toContain(SYNTHETIC_PNG);
    expect(JSON.stringify(seenContext)).toContain('"mimeType":"image/png"');
    expect(local.state.callCount).toBe(1);
    expect(cloud.state.callCount).toBe(0);
    expect(session.getCommittedText()).toBe("已查看合成图片");
    expect(readAll(publicSessionDir)).not.toContain(SYNTHETIC_PNG);
    expect(readAll(join(root, "private-agent"))).not.toContain(SYNTHETIC_PNG);
    expect(readAll(join(root, "private-cwd"))).not.toContain(SYNTHETIC_PNG);
  });

  it("private 重新打开是空内存会话，不带旧对话", async () => {
    local.setResponses([fauxAssistantMessage("第一次摘要")]);
    const first = await openPrivate();
    await first.prompt("第一次输入");
    expect(first.getCommittedText()).toBe("第一次摘要");
    const firstRef = first.session_ref;
    await first.dispose();

    local.setResponses([fauxAssistantMessage("第二次摘要")]);
    const second = await openPrivate();
    expect(second.getCommittedText()).toBeUndefined();
    expect(second.session_ref).not.toBe(firstRef);
    await second.prompt("第二次输入");
    expect(second.getCommittedText()).toBe("第二次摘要");
  });

  it("整机工作区跨目录创建与编辑后，新会话能按文件名查找并读取", async () => {
    const otherDirectory = join(root, "outside-private-cwd", "nested");
    const file = join(otherDirectory, "synthetic-plan.md");
    const initial = "第一阶段：收集资料";
    const revised = "第一阶段：收集并核对资料";
    mkdirSync(otherDirectory, { recursive: true });
    local.setResponses([
      fauxAssistantMessage(
        [fauxToolCall("write", { path: file, content: initial })],
        { stopReason: "toolUse" },
      ),
      () => {
        expect(readFileSync(file, "utf8")).toBe(initial);
        return fauxAssistantMessage(
          [fauxToolCall("read", { path: file })],
          { stopReason: "toolUse" },
        );
      },
      () => fauxAssistantMessage(
        [fauxToolCall("edit", {
          path: file,
          edits: [{ oldText: "收集资料", newText: "收集并核对资料" }],
        })],
        { stopReason: "toolUse" },
      ),
      () => {
        expect(readFileSync(file, "utf8")).toBe(revised);
        return fauxAssistantMessage(
          [fauxToolCall("ls", { path: otherDirectory })],
          { stopReason: "toolUse" },
        );
      },
      (context) => {
        expect(readFileSync(file, "utf8")).toBe(revised);
        expect(JSON.stringify(context.messages)).toContain("synthetic-plan.md");
        return fauxAssistantMessage("已创建、读取并更新合成计划。");
      },
    ]);

    const session = await factory.openPrivate({ native_file_tools: true });
    sessions.push(session);
    expect([...session.diagnostics().tool_names].sort()).toEqual([
      "edit",
      "find",
      "grep",
      "list_pc_search_roots",
      "ls",
      "read",
      ...(process.platform === "win32" ? ["search_indexed_pc_files"] : []),
      "write",
    ]);
    await session.prompt("在另一个目录创建并更新合成计划。");
    expect(session.getCommittedText()).toBe("已创建、读取并更新合成计划。");
    let locatedPath: string | undefined;
    local.setResponses([
      fauxAssistantMessage([fauxToolCall("find", { path: root, pattern: "*plan*" })], { stopReason: "toolUse" }),
      (context) => {
        const match = context.messages.findLast((message) => message.role === "toolResult")?.content[0];
        expect(match).toMatchObject({ type: "text", text: "outside-private-cwd/nested/synthetic-plan.md" });
        const otherNestedDirectory = join(root, "archive", "outside-private-cwd", "nested");
        mkdirSync(otherNestedDirectory, { recursive: true });
        writeFileSync(join(otherNestedDirectory, "old-plan.md"), "过时计划");
        return fauxAssistantMessage(
          [fauxToolCall("find", { path: root, pattern: join("outside-private-cwd", "nested", "*plan*") })],
          { stopReason: "toolUse" },
        );
      },
      (context) => {
        const match = context.messages.findLast((message) => message.role === "toolResult")?.content[0];
        if (match?.type !== "text") throw new Error("missing find result");
        locatedPath = match.text.trim();
        expect(locatedPath).toBe("outside-private-cwd/nested/synthetic-plan.md");
        return fauxAssistantMessage([fauxToolCall("read", { path: join(root, locatedPath) })], { stopReason: "toolUse" });
      },
      (context) => {
        const result = context.messages.findLast((message) => message.role === "toolResult")?.content[0];
        expect(result).toMatchObject({ type: "text", text: revised });
        return fauxAssistantMessage("已找回合成计划。");
      },
    ]);
    const newSession = await factory.openPrivate({ native_file_tools: true });
    sessions.push(newSession);
    expect(newSession.session_ref).not.toBe(session.session_ref);
    await newSession.prompt("找一下文件名里有 plan 的资料，它好像放在另一个目录。说出第一阶段。");
    expect(newSession.getCommittedText()).toBe("已找回合成计划。");
    expect(cloud.state.callCount).toBe(0);
  });

  it("private checkpoint 恢复工具证据但只激活本轮工具", async () => {
    local.setResponses([
      fauxAssistantMessage(
        [fauxToolCall("read_private_evidence", {}, { id: "evidence" })],
        { stopReason: "toolUse" },
      ),
      fauxAssistantMessage("合成证据已读取"),
    ]);
    const first = await factory.openPrivate({
      tools: [{
        name: "read_private_evidence",
        label: "Read private evidence",
        description: "Read one synthetic private evidence item.",
        parameters: {
          type: "object",
          properties: {},
          additionalProperties: false,
        },
        async execute() {
          return "CHECKPOINT-EVIDENCE-7d1c";
        },
      }],
    });
    sessions.push(first);
    await first.prompt("读取合成证据");
    const checkpoint = first.capturePrivateCheckpoint();
    expect(checkpoint).toMatchObject({
      session_format: "pi-session-v3",
      entry_count: expect.any(Number),
    });
    await first.dispose();

    let restoredContext: unknown;
    local.setResponses([
      (context) => {
        restoredContext = context;
        return fauxAssistantMessage("已基于旧证据回答");
      },
    ]);
    const restored = await factory.openPrivate({
      checkpoint,
      tools: [{
        name: "write_private_output",
        label: "Write private output",
        description: "Write one synthetic private output.",
        parameters: {
          type: "object",
          properties: {},
          additionalProperties: false,
        },
        async execute() {
          return "synthetic output written";
        },
      }],
    });
    sessions.push(restored);
    expect(restored.diagnostics().tool_names).toEqual([
      "write_private_output",
    ]);
    await restored.prompt("刚才的证据是什么？");
    expect(JSON.stringify(restoredContext)).toContain(
      "CHECKPOINT-EVIDENCE-7d1c",
    );
    expect(local.state.callCount).toBe(3);
    expect(cloud.state.callCount).toBe(0);
  });

  it("private 只注册宿主提供的工具面，并由模型自主选择群聊读取", async () => {
    const h = createHarness({ start: "2026-11-14T00:00:00.000Z" });
    try {
      const reader = new FakeConversationReader({
        conversations: [{
          conversation_id: "oc_project",
          title: "项目讨论群",
          kind: "group",
          updated_at: "2026-11-13T10:00:00.000Z",
        }],
        messages: [{
          conversation_id: "oc_project",
          message_id: "om_submit",
          sent_at: "2026-11-13T09:00:00.000Z",
          sender_label: "项目同学",
          content: "提交日期改到周五下午。",
        }],
      });
      const items = new ConversationSearchService(h.deps, reader).toolsFor(
        pairedDeviceActor(makeDeviceId("device_private_tools")),
      );
      const toolResults: string[] = [];
      local.setResponses([
        fauxAssistantMessage(
          [
            fauxToolCall("list_feishu_groups", { query: "项目" }, { id: "groups" }),
            fauxToolCall(
              "search_feishu_group_messages",
              {
                query: "提交",
                groups: ["项目讨论群"],
                lookback_days: 7,
              },
              { id: "messages" },
            ),
          ],
          { stopReason: "toolUse" },
        ),
        (context) => {
          for (const message of context.messages) {
            if (message.role !== "toolResult") continue;
            toolResults.push(
              message.content
                .flatMap((block) => block.type === "text" ? [block.text] : [])
                .join("\n"),
            );
          }
          return fauxAssistantMessage(
            "项目讨论群在 11 月 13 日由项目同学说明：提交日期改到周五下午。",
          );
        },
      ]);

      const session = await factory.openPrivate({ tools: items });
      sessions.push(session);
      expect(session.diagnostics()).toMatchObject({
        persisted: false,
        tool_names: [
          "list_feishu_groups",
          "search_feishu_group_messages",
          "read_feishu_group_messages",
        ],
      });

      await session.prompt(
        "查一下项目群里最近关于提交日期的讨论，并告诉我是谁在什么时候说的。",
      );
      expect(session.getCommittedText()).toContain("周五下午");
      expect(toolResults).toHaveLength(2);
      expect(toolResults.join("\n")).toContain("om_submit");
      expect(toolResults.join("\n")).toContain("提交日期改到周五下午");
      expect(local.state.callCount).toBe(2);
      expect(cloud.state.callCount).toBe(0);
      expect(readAll(publicSessionDir)).not.toContain("提交日期改到周五下午");
      expect(readAll(join(root, "private-agent"))).not.toContain(
        "提交日期改到周五下午",
      );
    } finally {
      h.cleanup();
    }
  });

  it("public 会话写入独立目录并可恢复", async () => {
    cloud.setResponses([fauxAssistantMessage("public answer")]);
    const first = await openPublic();
    const ref = first.session_ref;
    await first.prompt("hello public");
    expect(first.getCommittedText()).toBe("public answer");
    expect(first.diagnostics().persisted).toBe(true);
    expect(cloud.state.callCount).toBe(1);
    await first.dispose();

    const listed = await SessionManager.list(
      join(root, "public-cwd"),
      publicSessionDir,
    );
    expect(listed.some((entry) => entry.id === ref)).toBe(true);

    cloud.setResponses([fauxAssistantMessage("recovered answer")]);
    const recovered = await openPublic(ref);
    expect(recovered.session_ref).toBe(ref);
    await recovered.prompt("continue");
    expect(recovered.getCommittedText()).toBe("recovered answer");
    expect(cloud.state.callCount).toBe(2);
  });

  it("projection 会话只包含预览字段的 canonical 文本", async () => {
    const payload: ProjectedPayload = {
      canonicalization_version: "projection.v1",
      sensitivity: "derived-restricted",
      fields: [
        { field: "title", value: "合成课程报告" },
        { field: "next_action", value: "打开报告草稿" },
      ],
    };
    const prompt = buildProjectionSystemPrompt(canonicalProjectionText(payload));
    expect(prompt).toContain("合成课程报告");
    expect(prompt).not.toContain(WAITING_CANARY);
    expect(prompt.startsWith("You are a public-lane assistant")).toBe(true);
    expect(prompt).not.toContain(PRIVATE_SYSTEM_PROMPT.split("\n")[0]);

    let seenContext: unknown;
    cloud.setResponses([
      (context) => {
        seenContext = context;
        return fauxAssistantMessage("已总结");
      },
    ]);
    const session = await factory.openProjection({ projection: payload });
    sessions.push(session);
    await session.prompt("总结这个投影");

    expect(session.diagnostics().lane).toBe("projection");
    expect(session.diagnostics().persisted).toBe(true);
    expect(session.getCommittedText()).toBe("已总结");
    const serialized = JSON.stringify(seenContext);
    expect(serialized).toContain("总结这个投影");
    expect(serialized).toContain("APPROVED_PROJECTION");
    expect(serialized).toContain("合成课程报告");
    expect(serialized).not.toContain(PRIVATE_CANARY);
    expect(serialized).not.toContain(WAITING_CANARY);
    expect(serialized).not.toContain("私密");
    expect(local.state.callCount).toBe(0);
  });

  it("本地 provider 失败折叠为 local_model_unavailable，不切换 cloud", async () => {
    local.setResponses([
      () => {
        throw new Error(`local exploded ${PRIVATE_CANARY}`);
      },
    ]);
    const session = await openPrivate();

    let failure: unknown;
    try {
      await session.prompt(`私密输入 ${PRIVATE_CANARY}`);
    } catch (error) {
      failure = error;
    }
    expect(failure).toBeInstanceOf(AppError);
    expect((failure as AppError).code).toBe("local_model_unavailable");
    expect((failure as AppError).message).not.toContain(PRIVATE_CANARY);
    expect(cloud.state.callCount).toBe(0);
    expect(session.isActive()).toBe(false);
  });

  it("dispose 后会话不可再用", async () => {
    local.setResponses([fauxAssistantMessage("ok")]);
    const session = await openPrivate();
    await session.prompt("hello");
    await session.dispose();
    await session.dispose();

    await expect(async () => session.steer("again")).rejects.toMatchObject({
      code: "shutdown_degraded",
    });
    await expect(async () => session.prompt("again")).rejects.toMatchObject({
      code: "shutdown_degraded",
    });
  });
});
