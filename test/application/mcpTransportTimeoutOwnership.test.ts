/**
 * AUDIT-11：MCP 启动超时后的资源占位与迟到连接归属（离线 L0）。
 *
 * 用可控 deferred 主机与短注入期限模拟“宿主尚未返回、结果未知”：
 * - 超时后占位保留，同资源重试在迟到结果收尾前被拒绝；
 * - 迟到成功只做一次补偿停止，补偿失败保留句柄供显式 stop；
 * - 迟到失败释放占位，允许用户显式重试。
 *
 * 不启动子进程、不打开网络、不读取宿主环境。
 */

import { createHash } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { ResourceCatalog } from "../../src/application/resourceCatalog.js";
import { AppError } from "../../src/contracts/errors.js";
import type {
  McpTransportConnection,
  McpTransportHost,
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
const TIMEOUT_MS = 25;

function digest(text: string): string {
  return createHash("sha256").update(Buffer.from(text, "utf8")).digest("hex");
}

function mcpEntry(overrides: Record<string, unknown> = {}) {
  return {
    kind: "mcp_server",
    resource_id: MCP_ID,
    version: MCP_VERSION,
    source: "offline:CANARY-TIMEOUT-SOURCE",
    content_digest: digest("mcp"),
    protocol_version: "2025-06-18",
    transport: "stdio",
    command: { absolute_path: "C:/tools/CANARY-TIMEOUT.exe", args: [] },
    tools: ["list_events"],
    lane: "public",
    data_categories: ["calendar.metadata"],
    timeout_ms: 5_000,
    max_response_bytes: 65_536,
    env_keys: [],
    ...overrides,
  };
}

function startInput() {
  return { resource_id: MCP_ID, version: MCP_VERSION, environment: {} };
}

function refInput() {
  return { resource_id: MCP_ID, version: MCP_VERSION };
}

interface Deferred<T> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
  readonly reject: (error: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

type StopStep = "ok" | "fail";

/** 启动结果由测试显式结算；补偿与显式停止按步骤返回。 */
class DeferredTransportHost implements McpTransportHost {
  readonly starts: Array<{ deferred: Deferred<McpTransportConnection> }> = [];
  stopCount = 0;
  private readonly stopSteps: StopStep[];

  constructor(stopSteps: readonly StopStep[] = []) {
    this.stopSteps = [...stopSteps];
  }

  start(): Promise<McpTransportConnection> {
    const pending = deferred<McpTransportConnection>();
    this.starts.push({ deferred: pending });
    return pending.promise;
  }

  connection(): McpTransportConnection {
    return Object.freeze({
      call: async () => ({ content: "synthetic-tool-result" }),
      stop: async () => {
        this.stopCount += 1;
        if ((this.stopSteps.shift() ?? "ok") === "fail") {
          throw new AppError("shutdown_degraded");
        }
      },
    });
  }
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

async function flush(): Promise<void> {
  for (let index = 0; index < 5; index += 1) {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}

async function settle(
  predicate: () => boolean,
  attempts = 40,
): Promise<void> {
  for (let index = 0; index < attempts; index += 1) {
    if (predicate()) {
      return;
    }
    await flush();
  }
  throw new Error("condition not settled");
}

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

function timedHarness(host: McpTransportHost): Harness {
  const h = harness({
    resources: new ResourceCatalog([mcpEntry()]),
    mcpTransports: { [`mcp_server:${MCP_ID}@${MCP_VERSION}`]: host },
    mcpTransportTimeoutMs: TIMEOUT_MS,
  });
  h.workbench.workbench.openSession(h.actor, { code: TEST_UNLOCK_CODE });
  h.workbench.workbench.activateResource(TEST_ACTOR, {
    kind: "mcp_server",
    resource_id: MCP_ID,
    version: MCP_VERSION,
    content_digest: digest("mcp"),
    expected_generation: 0,
  });
  return h;
}

describe("MCP 启动超时归属（AUDIT-11）", () => {
  it("超时后保留占位，迟到成功补偿停止后才允许重试", async () => {
    const host = new DeferredTransportHost();
    const h = timedHarness(host);

    await expectCode(
      () => h.workbench.mcpTransports.start(TEST_ACTOR, startInput()),
      "deadline_exceeded",
    );
    const failed = h.workbench.mcpTransports.status(TEST_ACTOR, refInput());
    expect(failed.state).toBe("failed");
    expect(failed.failed_code).toBe("deadline_exceeded");
    expect(h.workbench.mcpTransports.list(TEST_ACTOR).transports).toHaveLength(1);

    // 迟到结果未收尾前，同资源重试被拒绝，不会叠加第二条连接。
    await expectCode(
      () => h.workbench.mcpTransports.start(TEST_ACTOR, startInput()),
      "precondition_failed",
    );
    expect(host.starts).toHaveLength(1);

    // 迟到成功：只做一次补偿停止，不视为启动成功。
    host.starts[0]!.deferred.resolve(host.connection());
    await settle(() => host.stopCount === 1);
    expect(
      h.workbench.mcpTransports.status(TEST_ACTOR, refInput()).state,
    ).toBe("failed");

    // 占位释放后，显式重试可以正常启动。
    const retried = h.workbench.mcpTransports.start(TEST_ACTOR, startInput());
    await settle(() => host.starts.length === 2);
    host.starts[1]!.deferred.resolve(host.connection());
    await expect(retried).resolves.toMatchObject({
      state: "running",
      accepting_calls: true,
    });
    expect(host.stopCount).toBe(1);

    const stopped = await h.workbench.mcpTransports.stop(TEST_ACTOR, refInput());
    expect(stopped.outcome).toBe("stopped");
    expect(host.stopCount).toBe(2);
    expect(h.workbench.mcpTransports.list(TEST_ACTOR).transports).toHaveLength(0);
  });

  it("迟到失败释放占位，记录保持超时状态并允许显式重试", async () => {
    const host = new DeferredTransportHost();
    const h = timedHarness(host);

    await expectCode(
      () => h.workbench.mcpTransports.start(TEST_ACTOR, startInput()),
      "deadline_exceeded",
    );
    host.starts[0]!.deferred.reject(new AppError("connector_unavailable"));
    await flush();

    const failed = h.workbench.mcpTransports.status(TEST_ACTOR, refInput());
    expect(failed.state).toBe("failed");
    expect(failed.failed_code).toBe("deadline_exceeded");
    expect(host.stopCount).toBe(0);

    const retried = h.workbench.mcpTransports.start(TEST_ACTOR, startInput());
    await settle(() => host.starts.length === 2);
    host.starts[1]!.deferred.resolve(host.connection());
    await expect(retried).resolves.toMatchObject({ state: "running" });
  });

  it("迟到成功但补偿停止失败时保留句柄，显式停止可恢复", async () => {
    const host = new DeferredTransportHost(["fail", "ok"]);
    const h = timedHarness(host);

    await expectCode(
      () => h.workbench.mcpTransports.start(TEST_ACTOR, startInput()),
      "deadline_exceeded",
    );
    host.starts[0]!.deferred.resolve(host.connection());
    await settle(() => host.stopCount === 1);
    await settle(
      () =>
        h.workbench.mcpTransports.status(TEST_ACTOR, refInput()).failed_code ===
        "shutdown_degraded",
    );

    const degraded = h.workbench.mcpTransports.status(TEST_ACTOR, refInput());
    expect(degraded.state).toBe("failed");
    expect(degraded.failed_code).toBe("shutdown_degraded");
    await expectCode(
      () => h.workbench.mcpTransports.start(TEST_ACTOR, startInput()),
      "precondition_failed",
    );

    // 句柄仍在记录中，显式 stop 继续收尾；成功后才允许重新启动。
    const stopped = await h.workbench.mcpTransports.stop(TEST_ACTOR, refInput());
    expect(stopped.outcome).toBe("stopped");
    expect(host.stopCount).toBe(2);
    expect(h.workbench.mcpTransports.list(TEST_ACTOR).transports).toHaveLength(0);

    const retried = h.workbench.mcpTransports.start(TEST_ACTOR, startInput());
    await settle(() => host.starts.length === 2);
    host.starts[1]!.deferred.resolve(host.connection());
    await expect(retried).resolves.toMatchObject({ state: "running" });
  });

  it("收尾期间显式停止等待迟到结果，不提前伪报释放", async () => {
    const host = new DeferredTransportHost();
    const h = timedHarness(host);

    await expectCode(
      () => h.workbench.mcpTransports.start(TEST_ACTOR, startInput()),
      "deadline_exceeded",
    );
    let stopSettled = false;
    const stopping = h.workbench.mcpTransports
      .stop(TEST_ACTOR, refInput())
      .finally(() => {
        stopSettled = true;
      });
    await flush();
    expect(stopSettled).toBe(false);
    expect(host.stopCount).toBe(0);

    host.starts[0]!.deferred.resolve(host.connection());
    await expect(stopping).resolves.toEqual({
      outcome: "stopped",
      resource_id: MCP_ID,
      version: MCP_VERSION,
    });
    expect(host.stopCount).toBe(1);
    expect(h.workbench.mcpTransports.list(TEST_ACTOR).transports).toHaveLength(0);
  });
});
