/**
 * E1-f-2：public 只读 MCP 与合成知识 Skill 的离线运行时接缝。
 *
 * 端口由宿主显式注入；本测试只使用合成文本与内存替身，不启动进程、不打开
 * 网络、不读取真实文件、不执行 Skill 步骤。载入成功只表示该版本已在本机
 * 激活并通过逐文件校验，不代表真实执行或账户授权。
 */

import { createHash } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import type { LocalWorkbenchActor } from "../../src/contracts/common.js";
import { AppError } from "../../src/contracts/errors.js";
import { ResourceCatalog } from "../../src/application/resourceCatalog.js";
import {
  resourcePortKey,
  type PublicMcpReadOnlyClient,
  type PublicMcpToolRequest,
  type PublicMcpToolResponse,
  type SkillContentSource,
  type SkillTextFile,
} from "../../src/ports/resourceRuntime.js";
import {
  createHarness,
  TEST_ACTOR,
  TEST_UNLOCK_CODE,
  type Harness,
  type HarnessOptions,
} from "../support/harness.js";

const SOURCE_CANARY = "offline:CANARY-RUNTIME-SOURCE";
const COMMAND_CANARY = "C:/tools/CANARY-RUNTIME.exe";
const ARG_CANARY = "--CANARY-RUNTIME-ARG";
const RESPONSE_CANARY = "CANARY-MCP-RESPONSE";
const SKILL_BODY_CANARY = "CANARY-SKILL-BODY";
const PURPOSE_CANARY = "CANARY-RUNTIME-PURPOSE 合成知识";

const MCP_ID = "calendar.readonly";
const MCP_VERSION = "1.0.0";
const SKILL_ID = "note.triage";
const SKILL_VERSION = "0.1.0";

function digest(text: string): string {
  return createHash("sha256").update(Buffer.from(text, "utf8")).digest("hex");
}

function skillEntry(files: readonly { path: string; text: string }[], lane: "public" | "private" = "public") {
  const catalogFiles = files.map((file) => ({
    path: file.path,
    byte_length: Buffer.byteLength(file.text, "utf8"),
    digest_sha256: digest(file.text),
  }));
  return {
    kind: "skill",
    resource_id: SKILL_ID,
    version: SKILL_VERSION,
    source: SOURCE_CANARY,
    content_digest: digest("skill"),
    lane,
    purpose: PURPOSE_CANARY,
    files: catalogFiles,
    dependencies: [],
    max_content_bytes: 64 * 1024,
  };
}

function mcpEntry(overrides: Record<string, unknown> = {}) {
  return {
    kind: "mcp_server",
    resource_id: MCP_ID,
    version: MCP_VERSION,
    source: SOURCE_CANARY,
    content_digest: digest("mcp"),
    protocol_version: "2025-06-18",
    transport: "stdio",
    command: { absolute_path: COMMAND_CANARY, args: [ARG_CANARY] },
    tools: ["list_events", "get_event"],
    lane: "public",
    data_categories: ["calendar.metadata"],
    timeout_ms: 5_000,
    max_response_bytes: 65_536,
    ...overrides,
  };
}

const SKILL_FILES = [
  { path: "SKILL.md", text: `# 合成知识\n${SKILL_BODY_CANARY}-1` },
  { path: "references/notes.md", text: `备注\n${SKILL_BODY_CANARY}-2` },
];

class RecordingMcpClient implements PublicMcpReadOnlyClient {
  readonly calls: PublicMcpToolRequest[] = [];
  private readonly respond: (
    request: PublicMcpToolRequest,
  ) => Promise<PublicMcpToolResponse>;

  constructor(
    respond: (
      request: PublicMcpToolRequest,
    ) => Promise<PublicMcpToolResponse> = async () => ({
      content: RESPONSE_CANARY,
    }),
  ) {
    this.respond = respond;
  }

  call(request: PublicMcpToolRequest): Promise<PublicMcpToolResponse> {
    this.calls.push(request);
    return this.respond(request);
  }
}

class StaticSkillSource implements SkillContentSource {
  calls = 0;
  private readonly files: readonly SkillTextFile[];

  constructor(files: readonly SkillTextFile[]) {
    this.files = files;
  }

  async read(): Promise<readonly SkillTextFile[]> {
    this.calls += 1;
    return this.files;
  }
}

const OTHER_ACTOR: LocalWorkbenchActor = {
  actor_id: "test-other-resource-runtime",
  surface: "local_workbench",
  verified: true,
};

const harnesses: Harness[] = [];

function harness(options: HarnessOptions = {}): Harness {
  const created = createHarness(options);
  harnesses.push(created);
  return created;
}

afterEach(() => {
  while (harnesses.length > 0) {
    harnesses.pop()?.cleanup();
  }
});

async function expectCode(
  action: () => Promise<unknown>,
  code: string,
  fields: readonly string[] = [],
): Promise<AppError> {
  try {
    await action();
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    const appError = error as AppError;
    expect(appError.code).toBe(code);
    for (const field of fields) {
      expect(appError.invalidFields).toContain(field);
    }
    return appError;
  }
  throw new Error(`expected ${code}`);
}

function unlock(h: Harness): void {
  h.workbench.workbench.openSession(h.actor, { code: TEST_UNLOCK_CODE });
}

function callInput(tool: string, args: Record<string, unknown> = {}) {
  return {
    resource_id: MCP_ID,
    version: MCP_VERSION,
    tool,
    arguments: args,
  };
}

function skillInput(resourceId = SKILL_ID) {
  return { resource_id: resourceId, version: SKILL_VERSION };
}

/** E1-f-5：载入前必须先按目录摘要完成本机激活。 */
function activateSkill(h: Harness): void {
  h.workbench.workbench.activateResource(TEST_ACTOR, {
    resource_id: SKILL_ID,
    version: SKILL_VERSION,
    content_digest: digest("skill"),
    expected_generation: 0,
  });
}

/** E1-f-6：MCP 调用前必须先按目录摘要完成本机激活。 */
function activateMcp(h: Harness): void {
  h.workbench.workbench.activateResource(TEST_ACTOR, {
    kind: "mcp_server",
    resource_id: MCP_ID,
    version: MCP_VERSION,
    content_digest: digest("mcp"),
    expected_generation: 0,
  });
}

function disableMcp(h: Harness, expectedGeneration: number): void {
  h.workbench.workbench.disableResource(TEST_ACTOR, {
    kind: "mcp_server",
    resource_id: MCP_ID,
    version: MCP_VERSION,
    expected_generation: expectedGeneration,
  });
}

function activateMcpAgain(h: Harness): void {
  h.workbench.workbench.activateResource(TEST_ACTOR, {
    kind: "mcp_server",
    resource_id: MCP_ID,
    version: MCP_VERSION,
    content_digest: digest("mcp"),
    expected_generation: 2,
  });
}

function mcpPorts(client: PublicMcpReadOnlyClient) {
  return {
    mcp: { [resourcePortKey("mcp_server", MCP_ID, MCP_VERSION)]: client },
  };
}

function skillPorts(source: SkillContentSource) {
  return {
    skills: { [resourcePortKey("skill", SKILL_ID, SKILL_VERSION)]: source },
  };
}

describe("E1-f-2 public MCP 只读调用", () => {
  it("命中白名单工具时返回内容与字节数，且结果与日志不含命令或来源", async () => {
    const client = new RecordingMcpClient();
    const h = harness({
      resources: new ResourceCatalog([mcpEntry()]),
      resourcePorts: mcpPorts(client),
    });
    unlock(h);
    activateMcp(h);

    const result = await h.workbench.workbench.callPublicMcp(
      TEST_ACTOR,
      callInput("list_events", {
        limit: 5,
        filters: ["a", true],
      }),
    );

    expect(result).toMatchObject({
      resource_id: MCP_ID,
      version: MCP_VERSION,
      tool: "list_events",
      content: RESPONSE_CANARY,
      byte_length: Buffer.byteLength(RESPONSE_CANARY, "utf8"),
    });
    expect(client.calls).toHaveLength(1);
    expect(client.calls[0]).toMatchObject({
      resource_id: MCP_ID,
      version: MCP_VERSION,
      tool: "list_events",
      arguments: { limit: 5, filters: ["a", true] },
    });

    const serialized = JSON.stringify(result);
    for (const canary of [SOURCE_CANARY, COMMAND_CANARY, ARG_CANARY]) {
      expect(serialized).not.toContain(canary);
    }
    const logText = h.logLines.join("\n");
    expect(logText).toContain("callPublicMcpTool");
    expect(logText).not.toContain(RESPONSE_CANARY);
    expect(logText).not.toContain(COMMAND_CANARY);
    expect(logText).not.toContain(ARG_CANARY);
  });

  it("E1-f-6 未启用或停用后拒绝调用且端口调用为 0", async () => {
    const client = new RecordingMcpClient();
    const h = harness({
      resources: new ResourceCatalog([mcpEntry()]),
      resourcePorts: mcpPorts(client),
    });
    unlock(h);
    const workbench = h.workbench.workbench;

    await expectCode(
      () => workbench.callPublicMcp(TEST_ACTOR, callInput("list_events")),
      "precondition_failed",
    );
    expect(client.calls).toHaveLength(0);

    activateMcp(h);
    await workbench.callPublicMcp(TEST_ACTOR, callInput("list_events"));
    expect(client.calls).toHaveLength(1);

    disableMcp(h, 1);
    await expectCode(
      () => workbench.callPublicMcp(TEST_ACTOR, callInput("list_events")),
      "precondition_failed",
    );
    expect(client.calls).toHaveLength(1);

    activateMcpAgain(h);
    await workbench.callPublicMcp(TEST_ACTOR, callInput("list_events"));
    expect(client.calls).toHaveLength(2);
  });

  it("目录外工具、未登记资源与缺少端口分别稳定失败且不调用端口", async () => {
    const client = new RecordingMcpClient();
    const h = harness({
      resources: new ResourceCatalog([mcpEntry()]),
      resourcePorts: mcpPorts(client),
    });
    unlock(h);
    const workbench = h.workbench.workbench;
    activateMcp(h);

    await expectCode(
      () => workbench.callPublicMcp(TEST_ACTOR, callInput("delete_event")),
      "scope_denied",
    );
    await expectCode(
      () =>
        workbench.callPublicMcp(TEST_ACTOR, {
          ...callInput("list_events"),
          resource_id: "calendar.missing",
        }),
      "precondition_failed",
    );
    expect(client.calls).toHaveLength(0);

    const noPorts = harness({ resources: new ResourceCatalog([mcpEntry()]) });
    unlock(noPorts);
    activateMcp(noPorts);
    await expectCode(
      () => noPorts.workbench.workbench.callPublicMcp(TEST_ACTOR, callInput("list_events")),
      "connector_unavailable",
    );
  });

  it("超时只报 deadline_exceeded，不重发也不换资源", async () => {
    const client = new RecordingMcpClient(
      () => new Promise<PublicMcpToolResponse>(() => {}),
    );
    const h = harness({
      resources: new ResourceCatalog([mcpEntry({ timeout_ms: 100 })]),
      resourcePorts: mcpPorts(client),
    });
    unlock(h);
    activateMcp(h);

    await expectCode(
      () => h.workbench.workbench.callPublicMcp(TEST_ACTOR, callInput("list_events")),
      "deadline_exceeded",
    );
    expect(client.calls).toHaveLength(1);
    expect(h.logLines.join("\n")).toContain("deadline_exceeded");
  });

  it("参数超过 16 KB 或格式非法时拒绝且不调用端口", async () => {
    const client = new RecordingMcpClient();
    const h = harness({
      resources: new ResourceCatalog([mcpEntry()]),
      resourcePorts: mcpPorts(client),
    });
    unlock(h);
    const workbench = h.workbench.workbench;
    activateMcp(h);

    const oversized: Record<string, string> = {};
    for (let index = 0; index < 32; index += 1) {
      oversized[`k${index}`] = "x".repeat(512);
    }
    await expectCode(
      () => workbench.callPublicMcp(TEST_ACTOR, callInput("list_events", oversized)),
      "payload_too_large",
      ["arguments"],
    );
    await expectCode(
      () =>
        workbench.callPublicMcp(TEST_ACTOR, {
          ...callInput("list_events"),
          approved: true,
        }),
      "invalid_request",
    );
    await expectCode(
      () =>
        workbench.callPublicMcp(TEST_ACTOR, callInput("list_events", {
          query: { nested: true },
        })),
      "invalid_request",
    );
    expect(client.calls).toHaveLength(0);
  });

  it("响应类型错误或超过目录字节上限返回 connector_response_invalid", async () => {
    const invalidType = new RecordingMcpClient(
      async () => ({ content: 123 }) as unknown as PublicMcpToolResponse,
    );
    const h = harness({
      resources: new ResourceCatalog([mcpEntry({ max_response_bytes: 1_024 })]),
      resourcePorts: mcpPorts(invalidType),
    });
    unlock(h);
    activateMcp(h);
    await expectCode(
      () => h.workbench.workbench.callPublicMcp(TEST_ACTOR, callInput("list_events")),
      "connector_response_invalid",
    );

    const oversized = new RecordingMcpClient(async () => ({
      content: "x".repeat(1_025),
    }));
    const h2 = harness({
      resources: new ResourceCatalog([mcpEntry({ max_response_bytes: 1_024 })]),
      resourcePorts: mcpPorts(oversized),
    });
    unlock(h2);
    activateMcp(h2);
    await expectCode(
      () => h2.workbench.workbench.callPublicMcp(TEST_ACTOR, callInput("list_events")),
      "connector_response_invalid",
    );
  });
});

describe("E1-f-2 合成知识 Skill 载入", () => {
  it("按目录顺序拼接并通过长度与 SHA-256 校验", async () => {
    const source = new StaticSkillSource([...SKILL_FILES].reverse());
    const h = harness({
      resources: new ResourceCatalog([skillEntry(SKILL_FILES)]),
      resourcePorts: skillPorts(source),
    });
    unlock(h);
    activateSkill(h);

    const result = await h.workbench.workbench.loadSkill(TEST_ACTOR, skillInput());
    expect(result).toMatchObject({
      outcome: "loaded",
      resource_id: SKILL_ID,
      version: SKILL_VERSION,
      purpose: PURPOSE_CANARY,
      file_count: 2,
    });
    if (result.outcome !== "loaded") {
      throw new Error("expected loaded");
    }
    expect(result.total_bytes).toBe(
      SKILL_FILES.reduce((sum, file) => sum + Buffer.byteLength(file.text, "utf8"), 0),
    );
    expect(result.text.indexOf("## SKILL.md")).toBeLessThan(
      result.text.indexOf("## references/notes.md"),
    );
    expect(result.text).toContain(`${SKILL_BODY_CANARY}-1`);
    expect(result.text).toContain(`${SKILL_BODY_CANARY}-2`);
    expect(source.calls).toBe(1);

    const runtime = h.workbench.workbench.listResourceRuntime(TEST_ACTOR);
    expect(runtime).toEqual([
      {
        kind: "skill",
        resource_id: SKILL_ID,
        version: SKILL_VERSION,
        runtime_state: "configured",
        file_count: 2,
      },
    ]);
    const page = h.workbench.workbench.getResourcesPage(TEST_ACTOR);
    expect(page.body).toContain("运行时 已装配");
    expect(page.body).not.toContain(SKILL_BODY_CANARY);
    expect(h.logLines.join("\n")).not.toContain(SKILL_BODY_CANARY);
  });

  it("逐文件校验失败映射到稳定原因", async () => {
    const cases: {
      readonly label: string;
      readonly files: readonly SkillTextFile[];
      readonly reason: string;
    }[] = [
      {
        label: "duplicate_file",
        files: [SKILL_FILES[0]!, SKILL_FILES[0]!],
        reason: "duplicate_file",
      },
      {
        label: "missing_file",
        files: [SKILL_FILES[0]!],
        reason: "missing_file",
      },
      {
        label: "length_mismatch",
        files: [
          { path: "SKILL.md", text: SKILL_FILES[0]!.text.slice(1) },
          SKILL_FILES[1]!,
        ],
        reason: "length_mismatch",
      },
      {
        label: "digest_mismatch",
        files: [
          { path: "SKILL.md", text: "x".repeat(Buffer.byteLength(SKILL_FILES[0]!.text, "utf8")) },
          SKILL_FILES[1]!,
        ],
        reason: "digest_mismatch",
      },
      {
        label: "unexpected_file",
        files: [...SKILL_FILES, { path: "references/extra.md", text: "extra" }],
        reason: "unexpected_file",
      },
    ];

    for (const testCase of cases) {
      const source = new StaticSkillSource(testCase.files);
      const h = harness({
        resources: new ResourceCatalog([skillEntry(SKILL_FILES)]),
        resourcePorts: skillPorts(source),
      });
      unlock(h);
      activateSkill(h);
      const result = await h.workbench.workbench.loadSkill(TEST_ACTOR, skillInput());
      expect(result, testCase.label).toEqual({
        outcome: "rejected",
        resource_id: SKILL_ID,
        version: SKILL_VERSION,
        reason: testCase.reason,
      });
    }
  });

  it("private Skill 返回 forbidden；缺少源返回 connector_unavailable", async () => {
    const privateSource = new StaticSkillSource(SKILL_FILES);
    const privateHarness = harness({
      resources: new ResourceCatalog([skillEntry(SKILL_FILES, "private")]),
      resourcePorts: skillPorts(privateSource),
    });
    unlock(privateHarness);
    await expectCode(
      () => privateHarness.workbench.workbench.loadSkill(TEST_ACTOR, skillInput()),
      "forbidden",
    );
    expect(privateSource.calls).toBe(0);

    const noSource = harness({
      resources: new ResourceCatalog([skillEntry(SKILL_FILES)]),
    });
    unlock(noSource);
    activateSkill(noSource);
    await expectCode(
      () => noSource.workbench.workbench.loadSkill(TEST_ACTOR, skillInput()),
      "connector_unavailable",
    );
  });
});

describe("E1-f-2 工作台边界", () => {
  it("未解锁与错误 actor 均被拒绝", async () => {
    const h = harness({ resources: new ResourceCatalog([mcpEntry()]) });

    await expectCode(
      () => Promise.resolve(h.workbench.workbench.listResourceRuntime(TEST_ACTOR)),
      "unauthenticated",
    );
    await expectCode(
      () => h.workbench.workbench.callPublicMcp(TEST_ACTOR, callInput("list_events")),
      "unauthenticated",
    );

    unlock(h);
    await expectCode(
      () => Promise.resolve(h.workbench.workbench.listResourceRuntime(OTHER_ACTOR)),
      "actor_mismatch",
    );
    await expectCode(
      () => h.workbench.workbench.callPublicMcp(OTHER_ACTOR, callInput("list_events")),
      "actor_mismatch",
    );
  });

  it("锁定页不含资源标识；运行时状态只反映端口是否装配", () => {
    const h = harness({
      resources: new ResourceCatalog([mcpEntry(), skillEntry(SKILL_FILES)]),
      resourcePorts: mcpPorts(new RecordingMcpClient()),
    });

    const locked = h.workbench.workbench.getResourcesPage(TEST_ACTOR);
    expect(locked.status).toBe(401);
    for (const value of [MCP_ID, SKILL_ID, "mcp_server", "skill"]) {
      expect(locked.body).not.toContain(value);
    }

    unlock(h);
    const runtime = h.workbench.workbench.listResourceRuntime(TEST_ACTOR);
    expect(runtime.map((entry) => entry.runtime_state)).toEqual([
      "configured",
      "unavailable",
    ]);

    const page = h.workbench.workbench.getResourcesPage(TEST_ACTOR);
    expect(page.status).toBe(200);
    expect(page.body).toContain("运行时 已装配");
    expect(page.body).toContain("运行时 未装配");
    for (const canary of [RESPONSE_CANARY, SKILL_BODY_CANARY, COMMAND_CANARY]) {
      expect(page.body).not.toContain(canary);
    }
    expect(page.body).not.toContain("<script");
    expect(page.body).not.toContain("https://");
  });
});
