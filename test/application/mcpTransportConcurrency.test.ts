/**
 * AUDIT-10 L0：MCP 启停按资源串行化，停止只删除自己持有的记录。
 *
 * 用可控停止门模拟两个并发 stop：首个停止挂起时第二个排队；首个完成后
 * 新的 start 能建立新连接，随后旧 stop 返回 skipped，新连接记录、状态与
 * 显式停止能力都保持正确。全程离线，不启动子进程或打开网络。
 */

import { afterEach, describe, expect, it } from "vitest";
import { ResourceCatalog } from "../../src/application/resourceCatalog.js";
import type {
  McpTransportCallRequest,
  McpTransportCallResponse,
  McpTransportConnection,
  McpTransportHost,
  McpTransportStartConfig,
} from "../../src/ports/mcpTransport.js";
import {
  createHarness,
  TEST_ACTOR,
  TEST_UNLOCK_CODE,
  type Harness,
  type HarnessOptions,
} from "../support/harness.js";

const MCP_ID = "calendar.readonly";
const MCP_VERSION = "1.0.0";

/**
 * 停止挂起直到测试显式放行；启动与调用都立即返回合成结果。
 * 同时记录每次 stop 调用，用于证明排队后没有重复停止同一连接。
 */
class GatedTransportHost implements McpTransportHost {
  startCount = 0;
  stopCount = 0;
  private readonly gates: Array<() => void> = [];

  async start(
    _config: McpTransportStartConfig,
  ): Promise<McpTransportConnection> {
    this.startCount += 1;
    return {
      call: async (
        _request: McpTransportCallRequest,
      ): Promise<McpTransportCallResponse> => ({ content: "synthetic" }),
      stop: (): Promise<void> => this.gatedStop(),
    };
  }

  get pendingStops(): number {
    return this.gates.length;
  }

  releaseNextStop(): void {
    this.gates.shift()?.();
  }

  private gatedStop(): Promise<void> {
    this.stopCount += 1;
    return new Promise<void>((resolve) => {
      this.gates.push(resolve);
    });
  }
}

function mcpEntry() {
  return {
    kind: "mcp_server",
    resource_id: MCP_ID,
    version: MCP_VERSION,
    source: "offline:audit10",
    content_digest: "a".repeat(64),
    protocol_version: "2025-06-18",
    transport: "stdio",
    command: { absolute_path: "C:/tools/audit10.exe", args: [] },
    tools: ["list_events"],
    lane: "public",
    data_categories: ["calendar.metadata"],
    timeout_ms: 5_000,
    max_response_bytes: 65_536,
    env_keys: [],
  };
}

function hostKey(): string {
  return `mcp_server:${MCP_ID}@${MCP_VERSION}`;
}

function startInput() {
  return { resource_id: MCP_ID, version: MCP_VERSION, environment: {} };
}

function refInput() {
  return { resource_id: MCP_ID, version: MCP_VERSION };
}

const harnesses: Harness[] = [];

function harness(options: HarnessOptions): Harness {
  const created = createHarness(options);
  harnesses.push(created);
  return created;
}

afterEach(() => {
  while (harnesses.length > 0) {
    harnesses.pop()?.cleanup();
  }
});

function flush(): Promise<void> {
  return new Promise<void>((resolve) => setImmediate(resolve));
}

async function settle(predicate: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 20 && !predicate(); attempt += 1) {
    await flush();
  }
}

describe("AUDIT-10 MCP 启停串行化", () => {
  it("并发停止与重启不误删新连接，新连接仍可显式停止", async () => {
    const host = new GatedTransportHost();
    const h = harness({
      resources: new ResourceCatalog([mcpEntry()]),
      mcpTransports: { [hostKey()]: host },
    });
    h.workbench.workbench.openSession(h.actor, { code: TEST_UNLOCK_CODE });
    h.workbench.workbench.activateResource(TEST_ACTOR, {
      kind: "mcp_server",
      resource_id: MCP_ID,
      version: MCP_VERSION,
      content_digest: "a".repeat(64),
      expected_generation: 0,
    });

    const started = await h.workbench.mcpTransports.start(
      TEST_ACTOR,
      startInput(),
    );
    expect(started.state).toBe("running");

    // 两个 stop 与一个 restart 同时进入：第二个 stop 与 restart 排队。
    const first = h.workbench.mcpTransports.stop(TEST_ACTOR, refInput());
    const second = h.workbench.mcpTransports.stop(TEST_ACTOR, refInput());
    const restart = h.workbench.mcpTransports.start(TEST_ACTOR, startInput());

    await settle(() => host.pendingStops === 1);
    expect(host.stopCount).toBe(1);
    expect(host.pendingStops).toBe(1);
    host.releaseNextStop();

    await expect(first).resolves.toEqual({
      outcome: "stopped",
      resource_id: MCP_ID,
      version: MCP_VERSION,
    });
    // 排队后的第二个 stop 重读记录：旧连接已清除，不重复调用停止。
    await expect(second).resolves.toEqual({
      outcome: "skipped",
      reason: "not_running",
      resource_id: MCP_ID,
      version: MCP_VERSION,
    });
    expect(host.stopCount).toBe(1);

    // restart 在前两个 stop 之后执行，建立新连接并保持可调用状态。
    const restarted = await restart;
    expect(restarted.state).toBe("running");
    expect(host.startCount).toBe(2);
    expect(h.workbench.mcpTransports.list(TEST_ACTOR).running).toBe(1);
    expect(h.workbench.mcpTransports.status(TEST_ACTOR, refInput())).toMatchObject(
      { state: "running", accepting_calls: true, stale: false },
    );

    // 新连接仍可显式停止，说明记录归属没有被旧 stop 删除。
    const finalStop = h.workbench.mcpTransports.stop(TEST_ACTOR, refInput());
    await settle(() => host.pendingStops === 1);
    host.releaseNextStop();
    await expect(finalStop).resolves.toEqual({
      outcome: "stopped",
      resource_id: MCP_ID,
      version: MCP_VERSION,
    });
    expect(host.stopCount).toBe(2);
    expect(h.workbench.mcpTransports.list(TEST_ACTOR).transports).toHaveLength(0);
  });

  it("排队启动在执行前复查停用状态，不启动已撤销的资源", async () => {
    const host = new GatedTransportHost();
    const h = harness({
      resources: new ResourceCatalog([mcpEntry()]),
      mcpTransports: { [hostKey()]: host },
    });
    h.workbench.workbench.openSession(h.actor, { code: TEST_UNLOCK_CODE });
    h.workbench.workbench.activateResource(TEST_ACTOR, {
      kind: "mcp_server",
      resource_id: MCP_ID,
      version: MCP_VERSION,
      content_digest: "a".repeat(64),
      expected_generation: 0,
    });
    await h.workbench.mcpTransports.start(TEST_ACTOR, startInput());
    const stop = h.workbench.mcpTransports.stop(TEST_ACTOR, refInput());
    await settle(() => host.pendingStops === 1);
    expect(host.pendingStops).toBe(1);
    const restart = h.workbench.mcpTransports.start(TEST_ACTOR, startInput());
    const result = restart.then((value) => value, (error: unknown) => error);
    h.workbench.workbench.disableResource(TEST_ACTOR, {
      kind: "mcp_server",
      resource_id: MCP_ID,
      version: MCP_VERSION,
      expected_generation: 1,
    });
    host.releaseNextStop();
    await stop;
    expect(await result).toMatchObject({ code: "precondition_failed" });
    expect(host.startCount).toBe(1);
    expect(h.workbench.mcpTransports.list(TEST_ACTOR).transports).toHaveLength(0);
  });

  it("停止完成后队列清空，仍能重新启动", async () => {
    const host = new GatedTransportHost();
    const h = harness({
      resources: new ResourceCatalog([mcpEntry()]),
      mcpTransports: { [hostKey()]: host },
    });
    h.workbench.workbench.openSession(h.actor, { code: TEST_UNLOCK_CODE });
    h.workbench.workbench.activateResource(TEST_ACTOR, {
      kind: "mcp_server",
      resource_id: MCP_ID,
      version: MCP_VERSION,
      content_digest: "a".repeat(64),
      expected_generation: 0,
    });

    await h.workbench.mcpTransports.start(TEST_ACTOR, startInput());
    const stop = h.workbench.mcpTransports.stop(TEST_ACTOR, refInput());
    await settle(() => host.pendingStops === 1);
    host.releaseNextStop();
    await stop;

    const second = await h.workbench.mcpTransports.start(
      TEST_ACTOR,
      startInput(),
    );
    expect(second.state).toBe("running");
    expect(host.startCount).toBe(2);
  });

  it("停止超时后重复 stop 不叠加底层清理任务", async () => {
    const host = new GatedTransportHost();
    const h = harness({
      resources: new ResourceCatalog([mcpEntry()]),
      mcpTransports: { [hostKey()]: host },
      mcpTransportTimeoutMs: 20,
    });
    h.workbench.workbench.openSession(h.actor, { code: TEST_UNLOCK_CODE });
    h.workbench.workbench.activateResource(TEST_ACTOR, {
      kind: "mcp_server",
      resource_id: MCP_ID,
      version: MCP_VERSION,
      content_digest: "a".repeat(64),
      expected_generation: 0,
    });
    await h.workbench.mcpTransports.start(TEST_ACTOR, startInput());

    // 第一次 stop 超时：底层停止仍未结算。
    const first = h.workbench.mcpTransports.stop(TEST_ACTOR, refInput());
    await settle(() => host.pendingStops === 1);
    await expect(first).rejects.toMatchObject({ code: "shutdown_degraded" });
    expect(host.stopCount).toBe(1);

    // 重复 stop：复用同一底层任务，不新增第二个 stop 调用。
    const second = h.workbench.mcpTransports.stop(TEST_ACTOR, refInput());
    await expect(second).rejects.toMatchObject({ code: "shutdown_degraded" });
    expect(host.stopCount).toBe(1);
    expect(host.pendingStops).toBe(1);

    // 放行首次底层停止后，显式 stop 重新发起一次并成功收尾。
    host.releaseNextStop();
    await settle(() => host.pendingStops === 0);
    const third = h.workbench.mcpTransports.stop(TEST_ACTOR, refInput());
    await settle(() => host.pendingStops === 1);
    expect(host.stopCount).toBe(2);
    host.releaseNextStop();
    await expect(third).resolves.toMatchObject({ outcome: "stopped" });
    expect(h.workbench.mcpTransports.list(TEST_ACTOR).transports).toHaveLength(0);
  });

  it("排队请求超过容量时直接拒绝，不无限追加", async () => {
    const host = new GatedTransportHost();
    const h = harness({
      resources: new ResourceCatalog([mcpEntry()]),
      mcpTransports: { [hostKey()]: host },
    });
    h.workbench.workbench.openSession(h.actor, { code: TEST_UNLOCK_CODE });
    h.workbench.workbench.activateResource(TEST_ACTOR, {
      kind: "mcp_server",
      resource_id: MCP_ID,
      version: MCP_VERSION,
      content_digest: "a".repeat(64),
      expected_generation: 0,
    });
    await h.workbench.mcpTransports.start(TEST_ACTOR, startInput());

    // 首个 stop 占用队列；随后再排满 4 个请求即达到容量上限。
    const held = h.workbench.mcpTransports.stop(TEST_ACTOR, refInput());
    const queued = Array.from({ length: 4 }, () =>
      h.workbench.mcpTransports.stop(TEST_ACTOR, refInput()).then(
        (value) => value,
        (error: unknown) => error,
      ),
    );
    await settle(() => host.pendingStops === 1);
    await expect(
      h.workbench.mcpTransports.stop(TEST_ACTOR, refInput()),
    ).rejects.toMatchObject({ code: "capacity_exceeded" });

    host.releaseNextStop();
    await held;
    for (const result of await Promise.all(queued)) {
      expect(result).toBeDefined();
    }
  });
});
