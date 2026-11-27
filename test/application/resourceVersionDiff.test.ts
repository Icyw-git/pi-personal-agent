/**
 * E1-f-3：离线版本差异。
 *
 * 只比较目录中已登记的两个版本；结果不含命令、origin、用途正文、文件路径
 * 或依赖标识，也不代表批准启用或运行时可用。
 */

import { afterEach, describe, expect, it } from "vitest";
import type { LocalWorkbenchActor } from "../../src/contracts/common.js";
import { AppError } from "../../src/contracts/errors.js";
import type { ResourceVersionChange } from "../../src/contracts/resources.js";
import { ResourceCatalog } from "../../src/application/resourceCatalog.js";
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
const DIGEST_E = "e".repeat(64);
const DIGEST_F = "f".repeat(64);

const SOURCE_CANARY = "offline:CANARY-DIFF-SOURCE";
const COMMAND_CANARY = "C:/tools/CANARY-DIFF.exe";
const ARG_CANARY = "--CANARY-DIFF-ARG";
const ORIGIN_CANARY = "https://diff.example.test";
const PURPOSE_OLD_CANARY = "CANARY-OLD-PURPOSE";
const PURPOSE_NEW_CANARY = "CANARY-NEW-PURPOSE";
const FILE_OLD_CANARY = "references/old-CANARY.md";
const FILE_NEW_CANARY = "references/new-CANARY.md";
const DEPENDENCY_OLD_CANARY = "dep.old-canary";
const DEPENDENCY_NEW_CANARY = "dep.new-canary";

const MCP_ID = "calendar.readonly";
const SKILL_ID = "note.triage";

const mcpV1 = {
  kind: "mcp_server",
  resource_id: MCP_ID,
  version: "1.0.0",
  source: SOURCE_CANARY,
  content_digest: DIGEST_A,
  protocol_version: "2025-06-18",
  transport: "stdio",
  command: { absolute_path: COMMAND_CANARY, args: [ARG_CANARY] },
  tools: ["list_events", "get_event"],
  lane: "public",
  data_categories: ["calendar.metadata"],
  timeout_ms: 5_000,
  max_response_bytes: 65_536,
};

const mcpV2 = {
  ...mcpV1,
  version: "2.0.0",
  content_digest: DIGEST_B,
  protocol_version: "2025-06-19",
  transport: "https",
  command: undefined,
  origin: ORIGIN_CANARY,
  tools: ["list_events", "create_event"],
  data_categories: ["calendar.metadata", "calendar.body"],
  timeout_ms: 10_000,
  max_response_bytes: 131_072,
};

const skillV1 = {
  kind: "skill",
  resource_id: SKILL_ID,
  version: "0.1.0",
  source: SOURCE_CANARY,
  content_digest: DIGEST_C,
  lane: "public",
  purpose: PURPOSE_OLD_CANARY,
  files: [
    { path: "SKILL.md", byte_length: 10, digest_sha256: DIGEST_D },
    { path: FILE_OLD_CANARY, byte_length: 20, digest_sha256: DIGEST_E },
  ],
  dependencies: [DEPENDENCY_OLD_CANARY],
  max_content_bytes: 8_192,
};

const skillV2 = {
  ...skillV1,
  version: "0.2.0",
  content_digest: DIGEST_F,
  lane: "private",
  purpose: PURPOSE_NEW_CANARY,
  files: [
    { path: "SKILL.md", byte_length: 11, digest_sha256: DIGEST_A },
    { path: FILE_NEW_CANARY, byte_length: 5, digest_sha256: DIGEST_B },
  ],
  dependencies: [DEPENDENCY_OLD_CANARY, DEPENDENCY_NEW_CANARY],
  max_content_bytes: 16_384,
};

const OTHER_ACTOR: LocalWorkbenchActor = {
  actor_id: "test-other-resource-diff",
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

function expectCode(
  action: () => unknown,
  code: string,
  fields: readonly string[] = [],
): AppError {
  try {
    action();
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

function changeCodes(changes: readonly ResourceVersionChange[]): readonly string[] {
  return changes.map((change) => change.code);
}

function diffInput(
  kind: "mcp_server" | "skill",
  resourceId: string,
  fromVersion: string,
  toVersion: string,
) {
  return { kind, resource_id: resourceId, from_version: fromVersion, to_version: toVersion };
}

describe("E1-f-3 MCP 版本差异", () => {
  it("报告传输、协议、工具、数据类别与上限变化，不复制命令或 origin", () => {
    const catalog = new ResourceCatalog([mcpV1, mcpV2]);
    const diff = catalog.diff("mcp_server", MCP_ID, "1.0.0", "2.0.0");

    expect(diff).toMatchObject({
      kind: "mcp_server",
      resource_id: MCP_ID,
      from_version: "1.0.0",
      to_version: "2.0.0",
      content_changed: true,
      review_required: true,
    });
    expect(changeCodes(diff.changes)).toEqual([
      "content_digest_changed",
      "transport_changed",
      "protocol_version_changed",
      "command_changed",
      "origin_changed",
      "tools_changed",
      "data_categories_changed",
      "timeout_changed",
      "max_response_bytes_changed",
    ]);
    expect(diff.changes).toContainEqual({
      code: "tools_changed",
      added: ["create_event"],
      removed: ["get_event"],
    });
    expect(diff.changes).toContainEqual({
      code: "data_categories_changed",
      added: ["calendar.body"],
      removed: [],
    });

    const serialized = JSON.stringify(diff);
    for (const canary of [
      SOURCE_CANARY,
      COMMAND_CANARY,
      ARG_CANARY,
      ORIGIN_CANARY,
    ]) {
      expect(serialized).not.toContain(canary);
    }
  });

  it("仅环境键变化也要求复审，结果和页面只显示增删计数", () => {
    const entries = [
      { ...mcpV1, env_keys: ["WORKSPACE_ROOT"] },
      { ...mcpV1, version: "1.0.1", env_keys: ["CACHE_ROOT"] },
    ];
    const catalog = new ResourceCatalog(entries);
    const diff = catalog.diff("mcp_server", MCP_ID, "1.0.0", "1.0.1");
    expect(diff.content_changed).toBe(false);
    expect(diff.review_required).toBe(true);
    expect(diff.changes).toEqual([
      { code: "env_keys_changed", added: 1, removed: 1 },
    ]);
    const h = harness({ resources: catalog });
    unlock(h);
    const page = h.workbench.workbench.getResourceComparisonPage(
      TEST_ACTOR, diffInput("mcp_server", MCP_ID, "1.0.0", "1.0.1"),
    );
    expect(page.status).toBe(200);
    expect(page.body).toContain("环境键新增 1；移除 1");
    expect(page.body).not.toContain("WORKSPACE_ROOT");
    expect(page.body).not.toContain("CACHE_ROOT");
  });

  it("环境键仅重排不构成变更，省略与空集合等价", () => {
    const catalog = new ResourceCatalog([
      { ...mcpV1, env_keys: ["WORKSPACE_ROOT", "CACHE_ROOT"] },
      { ...mcpV1, version: "1.0.1", env_keys: ["CACHE_ROOT", "WORKSPACE_ROOT"] },
      { ...mcpV1, version: "1.0.2" },
      { ...mcpV1, version: "1.0.3", env_keys: [] },
    ]);
    expect(catalog.diff("mcp_server", MCP_ID, "1.0.0", "1.0.1").changes).toEqual([]);
    expect(catalog.diff("mcp_server", MCP_ID, "1.0.2", "1.0.3").changes).toEqual([]);
  });

  it("配置完全相同的两个版本返回空差异，仍需人工判断", () => {
    const catalog = new ResourceCatalog([
      mcpV1,
      { ...mcpV1, version: "1.0.1" },
    ]);
    const diff = catalog.diff("mcp_server", MCP_ID, "1.0.0", "1.0.1");
    expect(diff.content_changed).toBe(false);
    expect(diff.review_required).toBe(false);
    expect(diff.changes).toEqual([]);
  });
});

describe("E1-f-3 Skill 版本差异", () => {
  it("报告 lane、用途、文件计数、依赖计数与内容上限，不暴露正文或路径", () => {
    const catalog = new ResourceCatalog([skillV1, skillV2]);
    const diff = catalog.diff("skill", SKILL_ID, "0.1.0", "0.2.0");

    expect(changeCodes(diff.changes)).toEqual([
      "content_digest_changed",
      "lane_changed",
      "purpose_changed",
      "files_changed",
      "dependencies_changed",
      "max_content_bytes_changed",
    ]);
    expect(diff.changes).toContainEqual({
      code: "lane_changed",
      from: "public",
      to: "private",
    });
    expect(diff.changes).toContainEqual({
      code: "files_changed",
      added: 1,
      removed: 1,
      modified: 1,
    });
    expect(diff.changes).toContainEqual({
      code: "dependencies_changed",
      added: 1,
      removed: 0,
    });
    expect(diff.changes).toContainEqual({
      code: "max_content_bytes_changed",
      from: 8_192,
      to: 16_384,
    });

    const serialized = JSON.stringify(diff);
    for (const canary of [
      SOURCE_CANARY,
      PURPOSE_OLD_CANARY,
      PURPOSE_NEW_CANARY,
      FILE_OLD_CANARY,
      FILE_NEW_CANARY,
      DEPENDENCY_OLD_CANARY,
      DEPENDENCY_NEW_CANARY,
    ]) {
      expect(serialized).not.toContain(canary);
    }
  });
});

describe("E1-f-3 输入与边界", () => {
  it("同版本、缺失版本、错 kind 与额外字段稳定失败", () => {
    const catalog = new ResourceCatalog([mcpV1, mcpV2, skillV1, skillV2]);

    expectCode(
      () => catalog.diff("mcp_server", MCP_ID, "1.0.0", "1.0.0"),
      "invalid_request",
      ["to_version"],
    );
    expectCode(
      () => catalog.diff("mcp_server", MCP_ID, "1.0.0", "9.9.9"),
      "precondition_failed",
    );
    expectCode(
      () => catalog.diff("skill", MCP_ID, "1.0.0", "2.0.0"),
      "precondition_failed",
    );

    const h = harness({ resources: new ResourceCatalog([mcpV1, mcpV2]) });
    unlock(h);
    expectCode(
      () =>
        h.workbench.workbench.compareResourceVersions(TEST_ACTOR, {
          ...diffInput("mcp_server", MCP_ID, "1.0.0", "2.0.0"),
          approved: true,
        }),
      "invalid_request",
    );
    expectCode(
      () =>
        h.workbench.workbench.compareResourceVersions(TEST_ACTOR, {
          ...diffInput("mcp_server", MCP_ID, "1.0.0", "2.0.0"),
          kind: "tool",
        }),
      "invalid_request",
      ["kind"],
    );
  });

  it("未解锁与错误 actor 不返回差异；锁定页不含标识", () => {
    const h = harness({ resources: new ResourceCatalog([mcpV1, mcpV2]) });
    const input = diffInput("mcp_server", MCP_ID, "1.0.0", "2.0.0");

    expectCode(
      () => h.workbench.workbench.compareResourceVersions(TEST_ACTOR, input),
      "unauthenticated",
    );
    const locked = h.workbench.workbench.getResourceComparisonPage(
      TEST_ACTOR,
      input,
    );
    expect(locked.status).toBe(401);
    for (const value of [MCP_ID, "1.0.0", "2.0.0", "content_digest_changed"]) {
      expect(locked.body).not.toContain(value);
    }

    unlock(h);
    expectCode(
      () => h.workbench.workbench.compareResourceVersions(OTHER_ACTOR, input),
      "actor_mismatch",
    );
    expectCode(
      () => h.workbench.workbench.getResourceComparisonPage(OTHER_ACTOR, input),
      "actor_mismatch",
    );
  });

  it("差异页只显示稳定变更码与安全值", () => {
    const h = harness({
      resources: new ResourceCatalog([mcpV1, mcpV2, skillV1, skillV2]),
    });
    unlock(h);

    const page = h.workbench.workbench.getResourceComparisonPage(
      TEST_ACTOR,
      diffInput("mcp_server", MCP_ID, "1.0.0", "2.0.0"),
    );
    expect(page.status).toBe(200);
    expect(page.body).toContain("资源版本差异");
    expect(page.body).toContain("版本 1.0.0 → 2.0.0");
    expect(page.body).toContain("工具新增 create_event；移除 get_event");
    expect(page.body).toContain("数据类别新增 calendar.body；移除 无");
    expect(page.body).toContain("需重新审查 是");
    expect(page.body).not.toContain("<script");
    expect(page.body).not.toContain("http://");
    expect(page.body).not.toContain("https://");
    for (const canary of [
      SOURCE_CANARY,
      COMMAND_CANARY,
      ARG_CANARY,
      ORIGIN_CANARY,
      PURPOSE_OLD_CANARY,
      PURPOSE_NEW_CANARY,
      FILE_OLD_CANARY,
      FILE_NEW_CANARY,
      DEPENDENCY_OLD_CANARY,
      DEPENDENCY_NEW_CANARY,
    ]) {
      expect(page.body).not.toContain(canary);
    }
    expect(h.logLines.join("\n")).toContain("compareResourceVersions");

    const skillPage = h.workbench.workbench.getResourceComparisonPage(
      TEST_ACTOR,
      diffInput("skill", SKILL_ID, "0.1.0", "0.2.0"),
    );
    expect(skillPage.body).toContain("文件新增 1、移除 1、修改 1（不显示路径）");
    expect(skillPage.body).not.toContain(FILE_NEW_CANARY);
  });
});
