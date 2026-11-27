/**
 * AUDIT-12：MCP 在途调用上限、取消约定与停止收尾（离线 L0）。
 *
 * 全部使用合成目录、内存传输主机与固定时钟；不启动子进程、不打开网络、
 * 不读取宿主环境。`stuck` 调用忽略取消，用于验证停止不会在归属不明时
 * 伪报释放；`hang` 在收到取消后结算，用于验证超时后的名额回收。
 */

import { createHash } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { ResourceCatalog } from "../../src/application/resourceCatalog.js";
import { AppError } from "../../src/contracts/errors.js";
import type { McpTransportHosts } from "../../src/ports/mcpTransport.js";
import {
  resourcePortKey,
  type PublicMcpReadOnlyClient,
  type PublicMcpToolRequest,
  type PublicMcpToolResponse,
} from "../../src/ports/resourceRuntime.js";
import { FakeMcpTransportHost } from "../../src/adapters/fake/fakeMcpTransport.js";
import {
  createHarness,
  TEST_ACTOR,
  TEST_UNLOCK_CODE,
  type Harness,
  type HarnessOptions,
} from "../support/harness.js";

const MCP_ID = "calendar.readonly";
const MCP_VERSION = "1.0.0";
const OUTPUT_CANARY = "synthetic-tool-output";

function digest(text: string): string {
  return createHash("sha256").update(Buffer.from(text, "utf8")).digest("hex");
}

function mcpEntry(overrides: Record<string, unknown> = {}) {
  return {
    kind: "mcp_server",
    resource_id: MCP_ID,
    version: MCP_VERSION,
    source: "offline:CANARY-AUDIT-12",
    content_digest: digest("mcp"),
    protocol_version: "2025-06-18",
    transport: "stdio",
    command: { absolute_path: "C:/tools/CANARY-AUDIT-12.exe", args: [] },
    tools: ["list_events"],
    lane: "public",
    data_categories: ["calendar.metadata"],
    timeout_ms: 5_000,
    max_response_bytes: 65_536,
    env_keys: [],
    ...overrides,
  };
}

function hostKey(): string {
  return `mcp_server:${MCP_ID}@${MCP_VERSION}`;
}

function startInput() {
  return { resource_id: MCP_ID, version: MCP_VERSION };
}

function refInput() {
  return { resource_id: MCP_ID, version: MCP_VERSION };
}

function callInput() {
  return {
    resource_id: MCP_ID,
    version: MCP_VERSION,
    tool: "list_events",
    arguments: { limit: 5 },
  };
}

function unlock(h: Harness): void {
  h.workbench.workbench.openSession(h.actor, { code: TEST_UNLOCK_CODE });
}

function activateMcp(h: Harness): void {
  h.workbench.workbench.activateResource(TEST_ACTOR, {
    kind: "mcp_server",
    resource_id: MCP_ID,
    version: MCP_VERSION,
    content_digest: digest("mcp"),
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
): Promise<AppError> {
  try {
    await action();
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    const appError = error as AppError;
    expect(appError.code).toBe(code);
    return appError;
  }
  throw new Error(`expected ${code}`);
}

function flush(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

async function settle(
  predicate: () => boolean,
  attempts = 100,
): Promise<void> {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (predicate()) {
      return;
    }
    await flush();
  }
  throw new Error("condition not reached");
}

function statusOf(h: Harness) {
  return h.workbench.mcpTransports.status(TEST_ACTOR, refInput());
}

function activatedHarness(
  hosts: McpTransportHosts,
  entries: readonly unknown[] = [mcpEntry()],
): Harness {
  const h = harness({
    resources: new ResourceCatalog(entries),
    mcpTransports: hosts,
    mcpTransportTimeoutMs: 25,
  });
  unlock(h);
  activateMcp(h);
  return h;
}

describe("MCP 传输在途上限与取消（AUDIT-12）", () => {
  it("在途达到上限后拒绝新调用；停止不伪报释放，迟到结算后可显式收尾", async () => {
    const host = new FakeMcpTransportHost({
      callSteps: [{ kind: "stuck" }, { kind: "stuck" }],
    });
    const h = activatedHarness({ [hostKey()]: host });
    await h.workbench.mcpTransports.start(TEST_ACTOR, startInput());

    const first = h.workbench.mcpTransports
      .callTool(TEST_ACTOR, callInput())
      .catch((error: unknown) => error);
    const second = h.workbench.mcpTransports
      .callTool(TEST_ACTOR, callInput())
      .catch((error: unknown) => error);
    await settle(
      () => host.calls.length === 2 && statusOf(h).in_flight_calls === 2,
    );

    await expectCode(
      () => h.workbench.mcpTransports.callTool(TEST_ACTOR, callInput()),
      "precondition_failed",
    );
    expect(host.calls).toHaveLength(2);

    // 取消被忽略：连接停止成功也不能删除记录或返回 stopped。
    await expectCode(
      () => h.workbench.mcpTransports.stop(TEST_ACTOR, refInput()),
      "shutdown_degraded",
    );
    const degraded = statusOf(h);
    expect(degraded.state).toBe("failed");
    expect(degraded.failed_code).toBe("shutdown_degraded");
    expect(degraded.in_flight_calls).toBe(2);
    expect(host.stopCount).toBe(1);

    host.releaseStuck();
    for (const result of await Promise.all([first, second])) {
      expect(result).toBeInstanceOf(AppError);
      expect((result as AppError).code).toBe("deadline_exceeded");
    }
    await settle(() => statusOf(h).in_flight_calls === 0);

    await expectCode(
      () => h.workbench.mcpTransports.callTool(TEST_ACTOR, callInput()),
      "precondition_failed",
    );

    const stopped = await h.workbench.mcpTransports.stop(
      TEST_ACTOR,
      refInput(),
    );
    expect(stopped.outcome).toBe("stopped");
    expect(host.stopCount).toBe(2);
    expect(statusOf(h).state).toBe("stopped");
    expect(statusOf(h).in_flight_calls).toBe(0);
  });

  it("调用超时请求取消；底层结算后才释放名额，且不自动重发", async () => {
    const host = new FakeMcpTransportHost({
      callSteps: [
        { kind: "hang" },
        { kind: "content", content: OUTPUT_CANARY },
      ],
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
    expect(host.callSignals).toHaveLength(1);
    expect(host.callSignals[0]?.aborted).toBe(true);
    await settle(() => statusOf(h).in_flight_calls === 0);

    const result = await h.workbench.mcpTransports.callTool(
      TEST_ACTOR,
      callInput(),
    );
    expect(result.content).toBe(OUTPUT_CANARY);
    // 第二次是显式调用；超时本身没有触发任何自动重发。
    expect(host.calls).toHaveLength(2);
  });

  it("连续超时不会累计占满在途名额", async () => {
    const host = new FakeMcpTransportHost({
      callSteps: [{ kind: "hang" }, { kind: "hang" }, { kind: "hang" }],
    });
    const h = activatedHarness({ [hostKey()]: host }, [
      mcpEntry({ timeout_ms: 100 }),
    ]);
    await h.workbench.mcpTransports.start(TEST_ACTOR, startInput());

    for (let attempt = 0; attempt < 3; attempt += 1) {
      await expectCode(
        () => h.workbench.mcpTransports.callTool(TEST_ACTOR, callInput()),
        "deadline_exceeded",
      );
    }
    await settle(() => statusOf(h).in_flight_calls === 0);
    expect(host.calls).toHaveLength(3);
    expect(statusOf(h).state).toBe("running");
    expect(statusOf(h).accepting_calls).toBe(true);
  });

  it("停止会取消在途调用并等待结算后才返回 stopped", async () => {
    const host = new FakeMcpTransportHost({
      callSteps: [{ kind: "hang" }],
    });
    const h = activatedHarness({ [hostKey()]: host });
    await h.workbench.mcpTransports.start(TEST_ACTOR, startInput());

    const pending = h.workbench.mcpTransports
      .callTool(TEST_ACTOR, callInput())
      .catch((error: unknown) => error);
    await settle(() => host.calls.length === 1);
    await settle(() => statusOf(h).in_flight_calls === 1);

    const stopped = await h.workbench.mcpTransports.stop(
      TEST_ACTOR,
      refInput(),
    );
    expect(stopped.outcome).toBe("stopped");
    const error = await pending;
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).code).toBe("deadline_exceeded");
    expect(host.callSignals[0]?.aborted).toBe(true);
    expect(host.stopCount).toBe(1);
    expect(statusOf(h).state).toBe("stopped");
  });

  it("停止失败后在途调用仍保留归属，不能再次启动", async () => {
    const host = new FakeMcpTransportHost({
      callSteps: [{ kind: "stuck" }],
      stopSteps: [{ kind: "failed", code: "connector_unavailable" }],
    });
    const h = activatedHarness({ [hostKey()]: host });
    await h.workbench.mcpTransports.start(TEST_ACTOR, startInput());
    const pending = h.workbench.mcpTransports
      .callTool(TEST_ACTOR, callInput())
      .catch((error: unknown) => error);
    await settle(
      () => host.calls.length === 1 && statusOf(h).in_flight_calls === 1,
    );

    await expectCode(
      () => h.workbench.mcpTransports.stop(TEST_ACTOR, refInput()),
      "shutdown_degraded",
    );
    expect(statusOf(h).state).toBe("failed");
    expect(statusOf(h).in_flight_calls).toBe(1);
    await expectCode(
      () => h.workbench.mcpTransports.start(TEST_ACTOR, startInput()),
      "precondition_failed",
    );

    host.releaseStuck();
    await pending;
    await settle(() => statusOf(h).in_flight_calls === 0);
    const stopped = await h.workbench.mcpTransports.stop(
      TEST_ACTOR,
      refInput(),
    );
    expect(stopped.outcome).toBe("stopped");
  });
});

class StuckMcpClient implements PublicMcpReadOnlyClient {
  readonly calls: PublicMcpToolRequest[] = [];
  readonly signals: AbortSignal[] = [];

  private readonly steps: Array<"hang" | "stuck" | "content">;
  private readonly stuckRejects: Array<(reason?: unknown) => void> = [];

  constructor(steps: readonly ("hang" | "stuck" | "content")[]) {
    this.steps = [...steps];
  }

  call(
    request: PublicMcpToolRequest,
    signal?: AbortSignal,
  ): Promise<PublicMcpToolResponse> {
    this.calls.push(request);
    if (signal !== undefined) {
      this.signals.push(signal);
    }
    const step = this.steps.shift() ?? "content";
    if (step === "hang") {
      return new Promise<PublicMcpToolResponse>((_resolve, reject) => {
        const abort = () => reject(new AppError("deadline_exceeded"));
        if (signal?.aborted === true) {
          abort();
          return;
        }
        signal?.addEventListener("abort", abort, { once: true });
      });
    }
    if (step === "stuck") {
      return new Promise<PublicMcpToolResponse>((_resolve, reject) => {
        this.stuckRejects.push(reject);
      });
    }
    return Promise.resolve({ content: OUTPUT_CANARY });
  }

  releaseStuck(): void {
    const pending = this.stuckRejects.splice(0);
    for (const reject of pending) {
      reject(new AppError("deadline_exceeded"));
    }
  }
}

describe("public MCP 运行时在途上限与取消（AUDIT-12）", () => {
  function runtimeHarness(client: PublicMcpReadOnlyClient, timeoutMs = 5_000) {
    const h = harness({
      resources: new ResourceCatalog([mcpEntry({ timeout_ms: timeoutMs })]),
      resourcePorts: {
        mcp: {
          [resourcePortKey("mcp_server", MCP_ID, MCP_VERSION)]: client,
        },
      },
    });
    unlock(h);
    activateMcp(h);
    return h;
  }

  it("超时请求取消，底层结算后释放名额", async () => {
    const client = new StuckMcpClient(["hang", "content"]);
    const h = runtimeHarness(client, 100);

    await expectCode(
      () =>
        h.workbench.workbench.callPublicMcp(
          TEST_ACTOR,
          callInput(),
        ),
      "deadline_exceeded",
    );
    expect(client.calls).toHaveLength(1);
    expect(client.signals[0]?.aborted).toBe(true);
    // 取消后底层拒绝在微任务中结算；显式刷新后再验证名额已释放。
    await flush();
    await flush();
    const result = await h.workbench.workbench.callPublicMcp(
      TEST_ACTOR,
      callInput(),
    );
    expect(result.content).toBe(OUTPUT_CANARY);
    expect(client.calls).toHaveLength(2);
  });

  it("在途达到上限后拒绝新调用，结算后恢复", async () => {
    const client = new StuckMcpClient(["stuck", "stuck", "content"]);
    const h = runtimeHarness(client);

    const first = h.workbench.workbench
      .callPublicMcp(TEST_ACTOR, callInput())
      .catch((error: unknown) => error);
    const second = h.workbench.workbench
      .callPublicMcp(TEST_ACTOR, callInput())
      .catch((error: unknown) => error);
    await settle(() => client.calls.length === 2);

    await expectCode(
      () =>
        h.workbench.workbench.callPublicMcp(
          TEST_ACTOR,
          callInput(),
        ),
      "precondition_failed",
    );
    expect(client.calls).toHaveLength(2);

    client.releaseStuck();
    for (const result of await Promise.all([first, second])) {
      expect(result).toBeInstanceOf(AppError);
    }
    await flush();
    await flush();
    const result = await h.workbench.workbench.callPublicMcp(
      TEST_ACTOR,
      callInput(),
    );
    expect(result.content).toBe(OUTPUT_CANARY);
  });
});
