/**
 * NEXT-09 切片 2：经已启动 public MCP 传输的只读工具调用（离线 L0）。
 *
 * 全部使用合成目录、内存传输主机与固定时钟；不启动子进程、不打开网络、
 * 不读取宿主环境。调用成功只表示合成连接返回了文本，不代表真实 MCP 可用。
 */

import { createHash } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { ResourceCatalog } from "../../src/application/resourceCatalog.js";
import { AppError } from "../../src/contracts/errors.js";
import type { McpTransportHosts } from "../../src/ports/mcpTransport.js";
import { FakeMcpTransportHost } from "../../src/adapters/fake/fakeMcpTransport.js";
import {
  createHarness,
  TEST_ACTOR,
  TEST_UNLOCK_CODE,
  type Harness,
  type HarnessOptions,
} from "../support/harness.js";

const SOURCE_CANARY = "offline:CANARY-TRANSPORT-CALL-SOURCE";
const COMMAND_CANARY = "C:/tools/CANARY-TRANSPORT-CALL.exe";
const ENV_CANARY = "synthetic-env-value";
const OUTPUT_CANARY = "synthetic-tool-output";

const MCP_ID = "calendar.readonly";
const MCP_VERSION = "1.0.0";

function digest(text: string): string {
  return createHash("sha256").update(Buffer.from(text, "utf8")).digest("hex");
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
    command: { absolute_path: COMMAND_CANARY, args: [] },
    tools: ["list_events", "get_event"],
    lane: "public",
    data_categories: ["calendar.metadata"],
    timeout_ms: 5_000,
    max_response_bytes: 65_536,
    env_keys: ["WORKSPACE_ROOT"],
    ...overrides,
  };
}

function hostKey(resourceId = MCP_ID, version = MCP_VERSION): string {
  return `mcp_server:${resourceId}@${version}`;
}

function startInput(overrides: Record<string, unknown> = {}) {
  return {
    resource_id: MCP_ID,
    version: MCP_VERSION,
    environment: { WORKSPACE_ROOT: ENV_CANARY },
    ...overrides,
  };
}

function callInput(overrides: Record<string, unknown> = {}) {
  return {
    resource_id: MCP_ID,
    version: MCP_VERSION,
    tool: "list_events",
    arguments: { limit: 5 },
    ...overrides,
  };
}

function unlock(h: Harness): void {
  h.workbench.workbench.openSession(h.actor, { code: TEST_UNLOCK_CODE });
}

function activateMcp(h: Harness, contentDigest = digest("mcp")): void {
  h.workbench.workbench.activateResource(TEST_ACTOR, {
    kind: "mcp_server",
    resource_id: MCP_ID,
    version: MCP_VERSION,
    content_digest: contentDigest,
    expected_generation: 0,
  });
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

function activatedHarness(
  hosts: McpTransportHosts,
  entries: readonly unknown[] = [mcpEntry()],
): Harness {
  const h = harness({
    resources: new ResourceCatalog(entries),
    mcpTransports: hosts,
  });
  unlock(h);
  activateMcp(h);
  return h;
}

describe("MCP 传输工具调用（NEXT-09 切片 2）", () => {
  it("未启动、未启用或版本不符时失败关闭，不调用连接", async () => {
    const host = new FakeMcpTransportHost();
    const h = harness({
      resources: new ResourceCatalog([mcpEntry()]),
      mcpTransports: { [hostKey()]: host },
    });
    await expectCode(
      () => h.workbench.mcpTransports.callTool(TEST_ACTOR, callInput()),
      "precondition_failed",
    );
    unlock(h);
    activateMcp(h);
    await expectCode(
      () => h.workbench.mcpTransports.callTool(TEST_ACTOR, callInput()),
      "precondition_failed",
    );
    await h.workbench.mcpTransports.start(TEST_ACTOR, startInput());
    await expectCode(
      () =>
        h.workbench.mcpTransports.callTool(
          TEST_ACTOR,
          callInput({ version: "9.9.9" }),
        ),
      "precondition_failed",
    );
    expect(host.calls).toHaveLength(0);
  });

  it("经运行连接调用白名单工具并返回文本与字节数", async () => {
    const host = new FakeMcpTransportHost({
      callSteps: [{ kind: "content", content: OUTPUT_CANARY }],
    });
    const h = activatedHarness({ [hostKey()]: host });
    await h.workbench.mcpTransports.start(TEST_ACTOR, startInput());
    const result = await h.workbench.mcpTransports.callTool(
      TEST_ACTOR,
      callInput({ tool: "get_event", arguments: { id: "synthetic-1" } }),
    );
    expect(result).toEqual({
      resource_id: MCP_ID,
      version: MCP_VERSION,
      tool: "get_event",
      content: OUTPUT_CANARY,
      byte_length: Buffer.byteLength(OUTPUT_CANARY, "utf8"),
    });
    expect(host.calls).toEqual([
      { tool: "get_event", arguments: { id: "synthetic-1" } },
    ]);
    expect(
      h.logLines.some((line) => line.includes("callMcpTransportTool")),
    ).toBe(true);
    expect(h.logLines.some((line) => line.includes(OUTPUT_CANARY))).toBe(false);
  });

  it("工具不在目录白名单时拒绝，不调用连接", async () => {
    const host = new FakeMcpTransportHost();
    const h = activatedHarness({ [hostKey()]: host });
    await h.workbench.mcpTransports.start(TEST_ACTOR, startInput());
    await expectCode(
      () =>
        h.workbench.mcpTransports.callTool(
          TEST_ACTOR,
          callInput({ tool: "delete_events" }),
        ),
      "scope_denied",
    );
    expect(host.calls).toHaveLength(0);
  });

  it("参数超过上限时拒绝，不调用连接", async () => {
    const host = new FakeMcpTransportHost();
    const h = activatedHarness({ [hostKey()]: host });
    await h.workbench.mcpTransports.start(TEST_ACTOR, startInput());
    const oversized = Object.fromEntries(
      Array.from({ length: 32 }, (_, index) => [
        `key_${index}`,
        "x".repeat(512),
      ]),
    );
    await expectCode(
      () =>
        h.workbench.mcpTransports.callTool(
          TEST_ACTOR,
          callInput({ arguments: oversized }),
        ),
      "payload_too_large",
      ["arguments"],
    );
    expect(host.calls).toHaveLength(0);
  });

  it("启用台账停用后运行连接不再接受调用", async () => {
    const host = new FakeMcpTransportHost();
    const h = activatedHarness({ [hostKey()]: host });
    await h.workbench.mcpTransports.start(TEST_ACTOR, startInput());
    h.workbench.workbench.disableResource(TEST_ACTOR, {
      kind: "mcp_server",
      resource_id: MCP_ID,
      version: MCP_VERSION,
      expected_generation: 1,
    });
    const status = h.workbench.mcpTransports.status(TEST_ACTOR, {
      resource_id: MCP_ID,
      version: MCP_VERSION,
    });
    expect(status.stale).toBe(true);
    expect(status.accepting_calls).toBe(false);
    await expectCode(
      () => h.workbench.mcpTransports.callTool(TEST_ACTOR, callInput()),
      "precondition_failed",
    );
    expect(host.calls).toHaveLength(0);
  });

  it("停止后即使重新启用也不恢复调用，必须显式重启", async () => {
    const host = new FakeMcpTransportHost();
    const h = activatedHarness({ [hostKey()]: host });
    await h.workbench.mcpTransports.start(TEST_ACTOR, startInput());
    await h.workbench.mcpTransports.stop(TEST_ACTOR, {
      resource_id: MCP_ID,
      version: MCP_VERSION,
    });
    h.workbench.workbench.activateResource(TEST_ACTOR, {
      kind: "mcp_server",
      resource_id: MCP_ID,
      version: MCP_VERSION,
      content_digest: digest("mcp"),
      expected_generation: 1,
    });
    await expectCode(
      () => h.workbench.mcpTransports.callTool(TEST_ACTOR, callInput()),
      "precondition_failed",
    );
    expect(host.calls).toHaveLength(0);
  });

  it("响应形状非法或超过大小上限时失败关闭，连接仍保持运行", async () => {
    const invalidHost = new FakeMcpTransportHost({
      callSteps: [{ kind: "invalid" }],
    });
    const invalid = activatedHarness({ [hostKey()]: invalidHost });
    await invalid.workbench.mcpTransports.start(TEST_ACTOR, startInput());
    await expectCode(
      () => invalid.workbench.mcpTransports.callTool(TEST_ACTOR, callInput()),
      "connector_response_invalid",
    );
    expect(invalidHost.calls).toHaveLength(1);
    expect(
      invalid.workbench.mcpTransports.status(TEST_ACTOR, {
        resource_id: MCP_ID,
        version: MCP_VERSION,
      }).accepting_calls,
    ).toBe(true);

    const largeHost = new FakeMcpTransportHost({
      callSteps: [{ kind: "content", content: "x".repeat(1025) }],
    });
    const large = activatedHarness(
      { [hostKey()]: largeHost },
      [mcpEntry({ max_response_bytes: 1024 })],
    );
    await large.workbench.mcpTransports.start(TEST_ACTOR, startInput());
    await expectCode(
      () => large.workbench.mcpTransports.callTool(TEST_ACTOR, callInput()),
      "connector_response_invalid",
    );
    expect(largeHost.calls).toHaveLength(1);
  });

  it("调用超时只报未知结果，不自动重试也不自动停止", async () => {
    const host = new FakeMcpTransportHost({
      callSteps: [{ kind: "hang" }],
    });
    const h = activatedHarness({ [hostKey()]: host }, [
      mcpEntry({ timeout_ms: 100 }),
    ]);
    await h.workbench.mcpTransports.start(TEST_ACTOR, startInput());
    await expectCode(
      () => h.workbench.mcpTransports.callTool(TEST_ACTOR, callInput()),
      "deadline_exceeded",
    );
    expect(host.calls).toHaveLength(1);
    const status = h.workbench.mcpTransports.status(TEST_ACTOR, {
      resource_id: MCP_ID,
      version: MCP_VERSION,
    });
    expect(status.state).toBe("running");
    expect(status.accepting_calls).toBe(true);
    expect(host.stopCount).toBe(0);
  });
});
