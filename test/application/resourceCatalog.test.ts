/**
 * E1-f-1：离线 MCP / Skill 目录清单与校验。
 *
 * 目录只登记宿主显式提供的候选清单，不扫描目录、不启动 MCP、不读取 Skill
 * 文件、不执行脚本；摘要不含命令参数、来源、文件路径或依赖。登记不等于批准启用。
 */

import { afterEach, describe, expect, it } from "vitest";
import type { LocalWorkbenchActor } from "../../src/contracts/common.js";
import { AppError } from "../../src/contracts/errors.js";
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

const SOURCE_MCP_CANARY = "offline:CANARY-SOURCE-MCP";
const SOURCE_SKILL_CANARY = "offline:CANARY-SOURCE-SKILL";
const COMMAND_CANARY = "C:/tools/CANARY-COMMAND.exe";
const ARG_CANARY = "--CANARY-ARG";
const PURPOSE_CANARY = "CANARY-PURPOSE 合成知识说明";
const FILE_CANARY = "references/CANARY-FILE.md";

const baseMcp = {
  kind: "mcp_server",
  resource_id: "calendar.readonly",
  version: "1.0.0",
  source: SOURCE_MCP_CANARY,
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

const baseSkill = {
  kind: "skill",
  resource_id: "note.triage",
  version: "0.1.0",
  source: SOURCE_SKILL_CANARY,
  content_digest: DIGEST_B,
  lane: "private",
  purpose: PURPOSE_CANARY,
  files: [
    { path: "SKILL.md", byte_length: 1_024, digest_sha256: DIGEST_C },
    { path: FILE_CANARY, byte_length: 2_048, digest_sha256: DIGEST_D },
  ],
  dependencies: [],
  max_content_bytes: 8_192,
};

const OTHER_ACTOR: LocalWorkbenchActor = {
  actor_id: "test-other-resource-catalog",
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

describe("E1-f-1 目录摘要", () => {
  it("按 kind/id/version 排序，只暴露安全摘要", () => {
    const catalog = new ResourceCatalog([baseSkill, baseMcp]);
    const summaries = catalog.list();

    expect(summaries.map((item) => item.resource_id)).toEqual([
      "calendar.readonly",
      "note.triage",
    ]);
    expect(summaries[0]).toMatchObject({
      kind: "mcp_server",
      resource_id: "calendar.readonly",
      version: "1.0.0",
      lane: "public",
      review_state: "unreviewed",
      content_digest: DIGEST_A,
      transport: "stdio",
      protocol_version: "2025-06-18",
      tool_count: 2,
    });
    expect(summaries[1]).toMatchObject({
      kind: "skill",
      resource_id: "note.triage",
      version: "0.1.0",
      lane: "private",
      review_state: "unreviewed",
      content_digest: DIGEST_B,
      file_count: 2,
      total_bytes: 3_072,
    });

    const serialized = JSON.stringify(summaries);
    for (const canary of [
      SOURCE_MCP_CANARY,
      SOURCE_SKILL_CANARY,
      COMMAND_CANARY,
      ARG_CANARY,
      PURPOSE_CANARY,
      FILE_CANARY,
    ]) {
      expect(serialized).not.toContain(canary);
    }
  });
});

describe("E1-f-1 MCP 范围与传输", () => {
  it("显式 private MCP 被登记，自声明批准字段仍被拒绝", () => {
    expect(new ResourceCatalog([{ ...baseMcp, lane: "private" }]).list()).toEqual([
      expect.objectContaining({
        kind: "mcp_server",
        resource_id: baseMcp.resource_id,
        lane: "private",
      }),
    ]);
    expectCode(
      () => new ResourceCatalog([{ ...baseMcp, approved: true }]),
      "invalid_request",
    );
  });

  it("stdio 需要绝对命令且不得同时声明 origin", () => {
    const { command: _omitted, ...withoutCommand } = baseMcp;
    expectCode(
      () => new ResourceCatalog([withoutCommand]),
      "invalid_request",
      ["transport"],
    );
    expectCode(
      () =>
        new ResourceCatalog([
          {
            ...baseMcp,
            origin: "https://mcp.example.test",
          },
        ]),
      "invalid_request",
      ["transport"],
    );
    expectCode(
      () =>
        new ResourceCatalog([
          {
            ...baseMcp,
            command: { absolute_path: "tools/calendar-mcp.exe", args: [] },
          },
        ]),
      "invalid_request",
      ["command.absolute_path"],
    );
  });

  it("https 只接受固定安全 origin，且不得携带命令", () => {
    const httpsEntry = {
      ...baseMcp,
      transport: "https",
      command: undefined,
      origin: "https://mcp.example.test",
    };
    const catalog = new ResourceCatalog([httpsEntry]);
    expect(catalog.list()[0]).toMatchObject({
      transport: "https",
      protocol_version: "2025-06-18",
    });

    for (const origin of [
      "http://mcp.example.test",
      "https://user:pass@mcp.example.test",
      "https://mcp.example.test/path",
      "https://*.example.test",
    ]) {
      expectCode(
        () => new ResourceCatalog([{ ...baseMcp, transport: "https", command: undefined, origin }]),
        "invalid_request",
        ["origin"],
      );
    }

    expectCode(
      () =>
        new ResourceCatalog([
          {
            ...httpsEntry,
            command: { absolute_path: "C:/tools/calendar-mcp.exe", args: [] },
          },
        ]),
      "invalid_request",
      ["transport"],
    );
  });

  it("工具清单不得为空或重复", () => {
    expectCode(
      () => new ResourceCatalog([{ ...baseMcp, tools: [] }]),
      "invalid_request",
      ["tools"],
    );
    expectCode(
      () => new ResourceCatalog([{ ...baseMcp, tools: ["get_event", "get_event"] }]),
      "invalid_request",
      ["tools"],
    );
    expectCode(
      () =>
        new ResourceCatalog([
          { ...baseMcp, data_categories: ["calendar.metadata", "calendar.metadata"] },
        ]),
      "invalid_request",
      ["data_categories"],
    );
  });
});

describe("E1-f-1 Skill 文件与依赖范围", () => {
  it("拒绝绝对路径、目录穿越、反斜杠和重复文件", () => {
    for (const path of ["/etc/passwd", "../secret.md", "dir/../secret.md", "dir\\file.md"]) {
      expectCode(
        () =>
          new ResourceCatalog([
            { ...baseSkill, files: [{ path, byte_length: 10, digest_sha256: DIGEST_C }] },
          ]),
        "invalid_request",
        ["files.0.path"],
      );
    }
    expectCode(
      () =>
        new ResourceCatalog([
          {
            ...baseSkill,
            files: [
              { path: "SKILL.md", byte_length: 10, digest_sha256: DIGEST_C },
              { path: "SKILL.md", byte_length: 20, digest_sha256: DIGEST_D },
            ],
          },
        ]),
      "invalid_request",
      ["files"],
    );
  });

  it("总字节数超过声明上限、重复或自依赖都被拒绝", () => {
    expectCode(
      () => new ResourceCatalog([{ ...baseSkill, max_content_bytes: 2_000 }]),
      "invalid_request",
      ["max_content_bytes"],
    );
    expectCode(
      () =>
        new ResourceCatalog([
          { ...baseSkill, dependencies: ["other.skill", "other.skill"] },
        ]),
      "invalid_request",
      ["dependencies"],
    );
    expectCode(
      () => new ResourceCatalog([{ ...baseSkill, dependencies: ["note.triage"] }]),
      "invalid_request",
      ["dependencies"],
    );
  });

  it("超出数组与数值上限的登记被拒绝", () => {
    expectCode(
      () =>
        new ResourceCatalog([
          {
            ...baseSkill,
            files: Array.from({ length: 201 }, (_ignored, index) => ({
              path: `references/file-${index}.md`,
              byte_length: 1,
              digest_sha256: DIGEST_C,
            })),
            max_content_bytes: 1_000,
          },
        ]),
      "invalid_request",
      ["files"],
    );
    expectCode(
      () => new ResourceCatalog([{ ...baseMcp, timeout_ms: 99 }]),
      "invalid_request",
      ["timeout_ms"],
    );
    expectCode(
      () => new ResourceCatalog([{ ...baseMcp, max_response_bytes: 512 }]),
      "invalid_request",
      ["max_response_bytes"],
    );
    expectCode(
      () => new ResourceCatalog([{ ...baseSkill, purpose: "bad\u0000purpose" }]),
      "invalid_request",
      ["purpose"],
    );
  });
});

describe("E1-f-1 重复登记", () => {
  it("同一 kind/id/version 重复登记返回 precondition_failed", () => {
    expectCode(
      () => new ResourceCatalog([baseMcp, { ...baseMcp }]),
      "precondition_failed",
    );
  });

  it("同一资源的不同版本可以同时登记", () => {
    const catalog = new ResourceCatalog([
      baseMcp,
      { ...baseMcp, version: "1.1.0", content_digest: DIGEST_D },
    ]);
    expect(catalog.list()).toHaveLength(2);
    expect(catalog.list().map((item) => item.version)).toEqual(["1.0.0", "1.1.0"]);
  });
});

describe("E1-f-1 工作台只读入口", () => {
  it("未解锁返回 unauthenticated，其他 actor 返回 actor_mismatch", () => {
    const h = harness({ resources: new ResourceCatalog([baseMcp]) });

    expectCode(
      () => h.workbench.workbench.listResources(TEST_ACTOR),
      "unauthenticated",
    );

    unlock(h);
    expectCode(
      () => h.workbench.workbench.listResources(OTHER_ACTOR),
      "actor_mismatch",
    );
  });

  it("解锁后返回摘要；锁定页不含资源标识或计数", () => {
    const h = harness({ resources: new ResourceCatalog([baseMcp, baseSkill]) });

    const locked = h.workbench.workbench.getResourcesPage(TEST_ACTOR);
    expect(locked.status).toBe(401);
    for (const value of ["calendar.readonly", "note.triage", "mcp_server"]) {
      expect(locked.body).not.toContain(value);
    }

    unlock(h);
    const resources = h.workbench.workbench.listResources(TEST_ACTOR);
    expect(resources.map((item) => item.resource_id)).toEqual([
      "calendar.readonly",
      "note.triage",
    ]);

    const page = h.workbench.workbench.getResourcesPage(TEST_ACTOR);
    expect(page.status).toBe(200);
    expect(page.body).toContain("Resources");
    expect(page.body).toContain("只读离线目录");
    expect(page.body).toContain("calendar.readonly");
    expect(page.body).toContain("note.triage");
    expect(page.body).toContain("工具 2");
    expect(page.body).toContain("3072 字节");
    expect(page.body).not.toContain("<script");
    expect(page.body).not.toContain("http://");
    expect(page.body).not.toContain("https://");
    for (const canary of [
      COMMAND_CANARY,
      ARG_CANARY,
      PURPOSE_CANARY,
      FILE_CANARY,
      SOURCE_MCP_CANARY,
      SOURCE_SKILL_CANARY,
    ]) {
      expect(page.body).not.toContain(canary);
    }
  });

  it("未配置目录时显示无已登记资源", () => {
    const h = harness();
    unlock(h);
    const page = h.workbench.workbench.getResourcesPage(TEST_ACTOR);
    expect(page.status).toBe(200);
    expect(page.body).toContain("无已登记资源");
    expect(page.body).not.toContain("<script");
  });
});
