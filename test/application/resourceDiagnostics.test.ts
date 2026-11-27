/**
 * E1-f-4：资源就绪诊断。
 *
 * 只汇总目录登记、审查状态与端口装配；不调用端口、不读取内容。诊断不写
 * 激活台账；MCP 与 Skill 激活分别由 E1-f-6 / E1-f-5 独立台账管理。
 */

import { afterEach, describe, expect, it } from "vitest";
import type { LocalWorkbenchActor } from "../../src/contracts/common.js";
import { AppError } from "../../src/contracts/errors.js";
import { ResourceCatalog } from "../../src/application/resourceCatalog.js";
import {
  resourcePortKey,
  type PublicMcpReadOnlyClient,
  type SkillContentSource,
} from "../../src/ports/resourceRuntime.js";
import {
  createHarness,
  TEST_ACTOR,
  TEST_UNLOCK_CODE,
  type Harness,
  type HarnessOptions,
} from "../support/harness.js";

const DIGEST_A = "a".repeat(64);
const DIGEST_B = "b".repeat(64);
const DIGEST_C = "c".repeat(64);
const DIGEST_D = "d".repeat(64);

const SOURCE_CANARY = "offline:CANARY-DIAG-SOURCE";
const COMMAND_CANARY = "C:/tools/CANARY-DIAG.exe";
const RESPONSE_CANARY = "CANARY-DIAG-RESPONSE";
const PURPOSE_CANARY = "CANARY-DIAG-PURPOSE";
const FILE_CANARY = "references/CANARY-DIAG.md";

const MCP_ID = "calendar.readonly";
const PUBLIC_SKILL_ID = "note.public";
const PRIVATE_SKILL_ID = "note.private";

const mcpV1 = {
  kind: "mcp_server",
  resource_id: MCP_ID,
  version: "1.0.0",
  source: SOURCE_CANARY,
  content_digest: DIGEST_A,
  protocol_version: "2025-06-18",
  transport: "stdio",
  command: { absolute_path: COMMAND_CANARY, args: [] },
  tools: ["list_events"],
  lane: "public",
  data_categories: ["calendar.metadata"],
  timeout_ms: 5_000,
  max_response_bytes: 65_536,
};

const mcpV1b = { ...mcpV1, version: "1.1.0", content_digest: DIGEST_B };

const publicSkill = {
  kind: "skill",
  resource_id: PUBLIC_SKILL_ID,
  version: "0.1.0",
  source: SOURCE_CANARY,
  content_digest: DIGEST_C,
  lane: "public",
  purpose: PURPOSE_CANARY,
  files: [{ path: FILE_CANARY, byte_length: 10, digest_sha256: DIGEST_D }],
  dependencies: [],
  max_content_bytes: 1_024,
};

const privateSkill = { ...publicSkill, resource_id: PRIVATE_SKILL_ID, lane: "private" };

const OTHER_ACTOR: LocalWorkbenchActor = {
  actor_id: "test-other-resource-diagnostics",
  surface: "local_workbench",
  verified: true,
};

const mcpClient: PublicMcpReadOnlyClient = {
  async call() {
    return { content: RESPONSE_CANARY };
  },
};

const skillSource: SkillContentSource = {
  async read() {
    return [{ path: FILE_CANARY, text: "synthetic" }];
  },
};

function ports(): {
  readonly mcp: Record<string, PublicMcpReadOnlyClient>;
  readonly skills: Record<string, SkillContentSource>;
} {
  return {
    mcp: {
      [resourcePortKey("mcp_server", MCP_ID, "1.0.0")]: mcpClient,
    },
    skills: {
      [resourcePortKey("skill", PUBLIC_SKILL_ID, "0.1.0")]: skillSource,
      [resourcePortKey("skill", PRIVATE_SKILL_ID, "0.1.0")]: skillSource,
    },
  };
}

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

function expectCode(
  action: () => unknown,
  code: string,
): AppError {
  try {
    action();
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    const appError = error as AppError;
    expect(appError.code).toBe(code);
    return appError;
  }
  throw new Error(`expected ${code}`);
}

function unlock(h: Harness): void {
  h.workbench.workbench.openSession(h.actor, { code: TEST_UNLOCK_CODE });
}

describe("E1-f-4 资源诊断", () => {
  it("汇总数量、运行时装配与逐资源问题", () => {
    const h = harness({
      resources: new ResourceCatalog([mcpV1, mcpV1b, publicSkill, privateSkill]),
      resourcePorts: ports(),
    });
    unlock(h);

    const diagnostics = h.workbench.workbench.diagnoseResources(TEST_ACTOR);
    expect(diagnostics.summary).toEqual({
      total: 4,
      mcp_servers: 2,
      skills: 2,
      runtime_configured: 3,
      runtime_unavailable: 1,
      review_pending: 4,
      mcp_activation_supported: true,
      skill_activation_supported: true,
    });

    expect(diagnostics.resources.map((item) => [item.resource_id, item.version])).toEqual([
      [MCP_ID, "1.0.0"],
      [MCP_ID, "1.1.0"],
      [PRIVATE_SKILL_ID, "0.1.0"],
      [PUBLIC_SKILL_ID, "0.1.0"],
    ]);
    expect(diagnostics.resources[0]).toMatchObject({
      runtime_state: "configured",
      version_count: 2,
      issues: ["review_pending", "version_choice_required"],
    });
    expect(diagnostics.resources[1]).toMatchObject({
      runtime_state: "unavailable",
      version_count: 2,
      issues: [
        "review_pending",
        "runtime_unavailable",
        "version_choice_required",
      ],
    });
    expect(diagnostics.resources[2]).toMatchObject({
      runtime_state: "configured",
      issues: ["review_pending", "private_lane_load_disabled"],
    });
    expect(diagnostics.resources[3]).toMatchObject({
      runtime_state: "configured",
      issues: ["review_pending"],
    });

    const serialized = JSON.stringify(diagnostics);
    for (const canary of [SOURCE_CANARY, COMMAND_CANARY, PURPOSE_CANARY, FILE_CANARY]) {
      expect(serialized).not.toContain(canary);
    }
    expect(serialized).not.toContain(RESPONSE_CANARY);
    expect(h.logLines.join("\n")).toContain("diagnoseResources");
  });

  it("空目录返回零计数", () => {
    const h = harness();
    unlock(h);
    const diagnostics = h.workbench.workbench.diagnoseResources(TEST_ACTOR);
    expect(diagnostics.summary).toEqual({
      total: 0,
      mcp_servers: 0,
      skills: 0,
      runtime_configured: 0,
      runtime_unavailable: 0,
      review_pending: 0,
      mcp_activation_supported: true,
      skill_activation_supported: true,
    });
    expect(diagnostics.resources).toEqual([]);

    const page = h.workbench.workbench.getResourceDiagnosticsPage(TEST_ACTOR);
    expect(page.status).toBe(200);
    expect(page.body).toContain("无");
  });
});

describe("E1-f-4 工作台边界与页面", () => {
  it("未解锁与错误 actor 被拒绝；锁定页不含标识", () => {
    const h = harness({
      resources: new ResourceCatalog([mcpV1, publicSkill]),
      resourcePorts: ports(),
    });

    expectCode(
      () => h.workbench.workbench.diagnoseResources(TEST_ACTOR),
      "unauthenticated",
    );
    const locked = h.workbench.workbench.getResourceDiagnosticsPage(TEST_ACTOR);
    expect(locked.status).toBe(401);
    for (const value of [MCP_ID, PUBLIC_SKILL_ID, "review_pending"]) {
      expect(locked.body).not.toContain(value);
    }

    unlock(h);
    expectCode(
      () => h.workbench.workbench.diagnoseResources(OTHER_ACTOR),
      "actor_mismatch",
    );
    expectCode(
      () => h.workbench.workbench.getResourceDiagnosticsPage(OTHER_ACTOR),
      "actor_mismatch",
    );
  });

  it("诊断页只显示计数与问题标签，不含内容", () => {
    const h = harness({
      resources: new ResourceCatalog([mcpV1, mcpV1b, publicSkill, privateSkill]),
      resourcePorts: ports(),
    });
    unlock(h);
    const page = h.workbench.workbench.getResourceDiagnosticsPage(TEST_ACTOR);

    expect(page.status).toBe(200);
    expect(page.body).toContain("资源诊断");
    expect(page.body).toContain("资源总数 4");
    expect(page.body).toContain("MCP 2 · Skill 2");
    expect(page.body).toContain("运行时 已装配 3 · 未装配 1");
    expect(page.body).toContain("待审查 4");
    expect(page.body).toContain("MCP 与 Skill 激活见激活页");
    expect(page.body).toContain("未注入只读端口");
    expect(page.body).toContain("private 不加载");
    expect(page.body).toContain("存在多个版本待选择");
    expect(page.body).not.toContain("<script");
    expect(page.body).not.toContain("http://");
    expect(page.body).not.toContain("https://");
    for (const canary of [
      SOURCE_CANARY,
      COMMAND_CANARY,
      PURPOSE_CANARY,
      FILE_CANARY,
      RESPONSE_CANARY,
    ]) {
      expect(page.body).not.toContain(canary);
    }
  });
});
