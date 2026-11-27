/**
 * NEXT-09 切片 1：public MCP 传输生命周期与出口准备（离线 L0）。
 *
 * 全部使用合成目录、内存传输主机与固定时钟；不启动子进程、不打开网络、
 * 不读取宿主环境。启动成功只表示宿主返回了连接句柄，不代表真实 MCP 可用。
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

const SOURCE_CANARY = "offline:CANARY-TRANSPORT-SOURCE";
const COMMAND_CANARY = "C:/tools/CANARY-TRANSPORT.exe";
const ARG_CANARY = "--CANARY-TRANSPORT-ARG";
const ENV_CANARY = "synthetic-env-value";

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
    command: { absolute_path: COMMAND_CANARY, args: [ARG_CANARY] },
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

function refInput(overrides: Record<string, unknown> = {}) {
  return { resource_id: MCP_ID, version: MCP_VERSION, ...overrides };
}

function unlock(h: Harness): void {
  h.workbench.workbench.openSession(h.actor, { code: TEST_UNLOCK_CODE });
}

function activateMcp(
  h: Harness,
  contentDigest = digest("mcp"),
  expectedGeneration = 0,
  version = MCP_VERSION,
): void {
  h.workbench.workbench.activateResource(TEST_ACTOR, {
    kind: "mcp_server",
    resource_id: MCP_ID,
    version,
    content_digest: contentDigest,
    expected_generation: expectedGeneration,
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

describe("MCP 传输生命周期（NEXT-09 切片 1）", () => {
  it("未启用或未装配宿主时失败关闭，不调用主机", async () => {
    const host = new FakeMcpTransportHost();
    const h = harness({
      resources: new ResourceCatalog([mcpEntry()]),
      mcpTransports: { [hostKey()]: host },
    });
    await expectCode(
      () => h.workbench.mcpTransports.start(TEST_ACTOR, startInput()),
      "precondition_failed",
    );
    unlock(h);
    activateMcp(h);
    await expectCode(
      () =>
        h.workbench.mcpTransports.start(
          TEST_ACTOR,
          startInput({ environment: {} }),
        ),
      "invalid_request",
      ["environment"],
    );
    const emptyHosts = harness({ resources: new ResourceCatalog([mcpEntry()]) });
    unlock(emptyHosts);
    activateMcp(emptyHosts);
    await expectCode(
      () => emptyHosts.workbench.mcpTransports.start(TEST_ACTOR, startInput()),
      "connector_unavailable",
    );
    expect(host.configs).toHaveLength(0);
  });

  it("按目录逐键构造环境并启动，状态只暴露白名单与上限", async () => {
    const host = new FakeMcpTransportHost();
    const h = activatedHarness({ [hostKey()]: host });
    const status = await h.workbench.mcpTransports.start(
      TEST_ACTOR,
      startInput(),
    );
    expect(host.configs).toHaveLength(1);
    const config = host.configs[0]!;
    expect(config.tools).toEqual(["list_events", "get_event"]);
    expect(config.content_digest).toBe(digest("mcp"));
    expect(config.environment).toEqual({ WORKSPACE_ROOT: ENV_CANARY });
    expect(Object.keys(config).sort()).toEqual([
      "content_digest",
      "environment",
      "max_response_bytes",
      "resource_id",
      "timeout_ms",
      "tools",
      "version",
    ]);
    expect(status.state).toBe("running");
    expect(status.accepting_calls).toBe(true);
    expect(status.stale).toBe(false);
    expect(status.activation).toBe("active");
    expect(status.started_at).toBe(h.clock.now());
    expect(status.env_keys).toEqual(["WORKSPACE_ROOT"]);
    expect(status.limits.max_connections).toBe(1);
    const list = h.workbench.mcpTransports.list(TEST_ACTOR);
    expect(list.running).toBe(1);
    expect(list.transports).toHaveLength(1);
    expect(
      h.logLines.some((line) => line.includes("resource.transport_started")),
    ).toBe(true);
  });

  it("同一版本重复启动是幂等读，不再调用主机", async () => {
    const host = new FakeMcpTransportHost();
    const h = activatedHarness({ [hostKey()]: host });
    const first = await h.workbench.mcpTransports.start(
      TEST_ACTOR,
      startInput(),
    );
    const second = await h.workbench.mcpTransports.start(
      TEST_ACTOR,
      startInput(),
    );
    expect(host.configs).toHaveLength(1);
    expect(second).toEqual(first);
  });

  it("停用台账后运行中的传输标记 stale，显式停止会关闭连接", async () => {
    const host = new FakeMcpTransportHost();
    const h = activatedHarness({ [hostKey()]: host });
    await h.workbench.mcpTransports.start(TEST_ACTOR, startInput());
    h.workbench.workbench.disableResource(TEST_ACTOR, {
      kind: "mcp_server",
      resource_id: MCP_ID,
      version: MCP_VERSION,
      expected_generation: 1,
    });
    const stale = h.workbench.mcpTransports.status(TEST_ACTOR, refInput());
    expect(stale.activation).toBe("disabled");
    expect(stale.stale).toBe(true);
    expect(stale.accepting_calls).toBe(false);
    const stopped = await h.workbench.mcpTransports.stop(
      TEST_ACTOR,
      refInput(),
    );
    expect(stopped).toEqual({
      outcome: "stopped",
      resource_id: MCP_ID,
      version: MCP_VERSION,
    });
    expect(host.stopCount).toBe(1);
    expect(h.workbench.mcpTransports.list(TEST_ACTOR).transports).toHaveLength(0);
    expect(
      h.logLines.some((line) => line.includes("resource.transport_stopped")),
    ).toBe(true);
  });

  it("启动失败记录 failed，可由用户显式重试", async () => {
    const host = new FakeMcpTransportHost({
      startSteps: [{ kind: "failed", code: "connector_unavailable" }],
    });
    const h = activatedHarness({ [hostKey()]: host });
    await expectCode(
      () => h.workbench.mcpTransports.start(TEST_ACTOR, startInput()),
      "connector_unavailable",
    );
    const failed = h.workbench.mcpTransports.status(TEST_ACTOR, refInput());
    expect(failed.state).toBe("failed");
    expect(failed.failed_code).toBe("connector_unavailable");
    expect(failed.accepting_calls).toBe(false);
    expect(
      h.logLines.some((line) => line.includes("resource.transport_failed")),
    ).toBe(true);
    await h.workbench.mcpTransports.stop(TEST_ACTOR, refInput());
    const retried = await h.workbench.mcpTransports.start(
      TEST_ACTOR,
      startInput(),
    );
    expect(retried.state).toBe("running");
    expect(host.configs).toHaveLength(2);
  });

  it("停止失败保留 failed 与连接，再次停止才清除", async () => {
    const host = new FakeMcpTransportHost({
      stopSteps: [{ kind: "failed", code: "shutdown_degraded" }],
    });
    const h = activatedHarness({ [hostKey()]: host });
    await h.workbench.mcpTransports.start(TEST_ACTOR, startInput());
    await expectCode(
      () => h.workbench.mcpTransports.stop(TEST_ACTOR, refInput()),
      "shutdown_degraded",
    );
    const failed = h.workbench.mcpTransports.status(TEST_ACTOR, refInput());
    expect(failed.state).toBe("failed");
    expect(failed.failed_code).toBe("shutdown_degraded");
    await expectCode(
      () => h.workbench.mcpTransports.start(TEST_ACTOR, startInput()),
      "precondition_failed",
    );
    const stopped = await h.workbench.mcpTransports.stop(
      TEST_ACTOR,
      refInput(),
    );
    expect(stopped.outcome).toBe("stopped");
    expect(h.workbench.mcpTransports.list(TEST_ACTOR).transports).toHaveLength(0);
  });

  it("未运行与版本不一致的停止返回 skipped", async () => {
    const host = new FakeMcpTransportHost();
    const h = activatedHarness({ [hostKey()]: host });
    const idle = await h.workbench.mcpTransports.stop(TEST_ACTOR, refInput());
    expect(idle).toEqual({
      outcome: "skipped",
      reason: "not_running",
      resource_id: MCP_ID,
      version: MCP_VERSION,
    });
    await h.workbench.mcpTransports.start(TEST_ACTOR, startInput());
    const mismatch = await h.workbench.mcpTransports.stop(
      TEST_ACTOR,
      refInput({ version: "9.9.9" }),
    );
    expect(mismatch).toEqual({
      outcome: "skipped",
      reason: "version_mismatch",
      resource_id: MCP_ID,
      version: "9.9.9",
    });
    expect(host.stopCount).toBe(0);
  });

  it("停止失败的连接仍占全局容量，显式释放后才允许第五个资源启动", async () => {
    const ids = ["mcp.a", "mcp.b", "mcp.c", "mcp.d", "mcp.e"];
    const hosts = Object.fromEntries(ids.map((id) => [
      hostKey(id),
      new FakeMcpTransportHost({
        stopSteps: [{ kind: "failed", code: "shutdown_degraded" }],
      }),
    ]));
    const h = harness({
      resources: new ResourceCatalog(ids.map((resource_id) => mcpEntry({ resource_id }))),
      mcpTransports: hosts,
    });
    unlock(h);
    for (const resource_id of ids) {
      h.workbench.workbench.activateResource(TEST_ACTOR, {
        kind: "mcp_server", resource_id, version: MCP_VERSION,
        content_digest: digest("mcp"), expected_generation: 0,
      });
    }
    for (const resource_id of ids.slice(0, 4)) {
      await h.workbench.mcpTransports.start(TEST_ACTOR, startInput({ resource_id }));
      await expectCode(
        () => h.workbench.mcpTransports.stop(TEST_ACTOR, refInput({ resource_id })),
        "shutdown_degraded",
      );
    }
    expect(h.workbench.mcpTransports.list(TEST_ACTOR).running).toBe(0);
    await expectCode(
      () => h.workbench.mcpTransports.start(TEST_ACTOR, startInput({ resource_id: "mcp.e" })),
      "precondition_failed",
    );
    expect(hosts[hostKey("mcp.e")]!.configs).toHaveLength(0);
    await h.workbench.mcpTransports.stop(TEST_ACTOR, refInput({ resource_id: "mcp.a" }));
    await h.workbench.mcpTransports.start(TEST_ACTOR, startInput({ resource_id: "mcp.e" }));
    expect(hosts[hostKey("mcp.e")]!.configs).toHaveLength(1);
  });

  it("同一资源只运行一个版本，且全局并发有上限", async () => {
    const entries = [
      mcpEntry(),
      mcpEntry({ version: "2.0.0", content_digest: digest("mcp2") }),
      ...["b", "c", "d", "e"].map((suffix) =>
        mcpEntry({ resource_id: `mcp.${suffix}`, content_digest: digest(suffix) }),
      ),
    ];
    const host = new FakeMcpTransportHost();
    const hosts: Record<string, FakeMcpTransportHost> = {
      [hostKey()]: host,
    };
    for (const resource of ["b", "c", "d", "e"]) {
      hosts[hostKey(`mcp.${resource}`, MCP_VERSION)] = new FakeMcpTransportHost();
    }
    const h = harness({
      resources: new ResourceCatalog(entries),
      mcpTransports: hosts,
    });
    unlock(h);
    activateMcp(h);
    await h.workbench.mcpTransports.start(TEST_ACTOR, startInput());
    h.workbench.workbench.activateResource(TEST_ACTOR, {
      kind: "mcp_server",
      resource_id: MCP_ID,
      version: "2.0.0",
      content_digest: digest("mcp2"),
      expected_generation: 1,
    });
    await expectCode(
      () =>
        h.workbench.mcpTransports.start(
          TEST_ACTOR,
          startInput({ version: "2.0.0" }),
        ),
      "precondition_failed",
    );
    for (const [index, resource] of ["b", "c", "d", "e"].entries()) {
      h.workbench.workbench.activateResource(TEST_ACTOR, {
        kind: "mcp_server",
        resource_id: `mcp.${resource}`,
        version: MCP_VERSION,
        content_digest: digest(resource),
        expected_generation: 0,
      });
      if (index < 3) {
        await h.workbench.mcpTransports.start(
          TEST_ACTOR,
          startInput({ resource_id: `mcp.${resource}` }),
        );
      }
    }
    expect(h.workbench.mcpTransports.list(TEST_ACTOR).running).toBe(4);
    await expectCode(
      () =>
        h.workbench.mcpTransports.start(
          TEST_ACTOR,
          startInput({ resource_id: "mcp.e" }),
        ),
      "precondition_failed",
    );
  });
});
