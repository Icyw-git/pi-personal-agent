/**
 * NEXT-09 切片 1/2 L0 演示：public MCP 传输生命周期、出口准备与工具调用。
 *
 * 使用临时私有库、合成目录与内存传输主机；不启动子进程、不打开网络、
 * 不读取宿主环境。输出只含状态、计数与布尔值，不打印环境值、命令、来源
 * 或工具结果正文。
 */

import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DEFAULT_STORE_LIMITS,
  type LocalWorkbenchActor,
} from "../contracts/common.js";
import { isAppError } from "../contracts/errors.js";
import {
  createActionCenter,
  createServices,
  createWorkbenchServices,
} from "../application/services.js";
import { ResourceCatalog } from "../application/resourceCatalog.js";
import { SchedulerService } from "../application/schedulerService.js";
import {
  FAKE_EMAIL_MANIFEST,
  FakeEmailConnector,
} from "../adapters/fake/fakeEmailConnector.js";
import { FakeMcpTransportHost } from "../adapters/fake/fakeMcpTransport.js";
import { FakePasskeyAuthenticator } from "../adapters/fake/fakePasskeyAuthenticator.js";
import { FeishuSimulatorChannel } from "../adapters/fake/feishuSimulatorChannel.js";
import { ConnectorRegistry } from "../application/connectorRegistry.js";
import { CryptoIdGenerator } from "../infrastructure/cryptoIds.js";
import { openPrivateDomainStore } from "../infrastructure/sqlite/domainStore.js";
import { JsonLineSafeLogger } from "../ports/logger.js";

const ACTOR: LocalWorkbenchActor = {
  actor_id: "demo-next09-workbench",
  surface: "local_workbench",
  verified: true,
};

const UNLOCK_CODE = "demo-next09-unlock-code";
const CALENDAR_ID = "calendar.readonly";
const NOTES_ID = "notes.readonly";
const VERSION = "1.0.0";

class DemoClock {
  private current: string;

  constructor(start: string) {
    this.current = start;
  }

  now(): string {
    return this.current;
  }
}

function digest(text: string): string {
  return createHash("sha256").update(Buffer.from(text, "utf8")).digest("hex");
}

function mcpEntry(resourceId: string): unknown {
  return {
    kind: "mcp_server",
    resource_id: resourceId,
    version: VERSION,
    source: "demo:next09-catalog",
    content_digest: digest(resourceId),
    protocol_version: "2025-06-18",
    transport: "stdio",
    command: {
      absolute_path: "C:/demo/next09-mcp.exe",
      args: ["--demo"],
    },
    tools: ["list_items"],
    lane: "public",
    data_categories: ["demo.metadata"],
    timeout_ms: 5_000,
    max_response_bytes: 65_536,
    env_keys: ["WORKSPACE_ROOT"],
  };
}

function line(step: string, detail: string): void {
  process.stdout.write(`${step}: ${detail}\n`);
}

async function blockedCode(action: () => Promise<unknown>): Promise<string> {
  try {
    await action();
    return "unexpected_success";
  } catch (error) {
    return isAppError(error) ? error.code : "internal_error";
  }
}

async function main(): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), "pi-personal-agent-next09-"));
  const logger = new JsonLineSafeLogger({
    sink: (value) => process.stdout.write(`${value}\n`),
  });
  const clock = new DemoClock("2026-11-16T15:00:00.000Z");
  const ids = new CryptoIdGenerator();
  const host = new FakeMcpTransportHost();
  const catalog = new ResourceCatalog([
    mcpEntry(CALENDAR_ID),
    mcpEntry(NOTES_ID),
  ]);

  const store = openPrivateDomainStore({ dataRoot: root, clock, logger });
  try {
    const deps = { store, clock, ids, logger, limits: DEFAULT_STORE_LIMITS };
    const services = createServices(deps);
    const center = createActionCenter({
      deps,
      connector: new FakeEmailConnector(),
      registry: new ConnectorRegistry([FAKE_EMAIL_MANIFEST]),
      channel: new FeishuSimulatorChannel(),
    });
    const { workbench, mcpTransports } = createWorkbenchServices({
      deps,
      services,
      actionCenter: center,
      scheduler: new SchedulerService({
        deps,
        inbox: services.inbox,
        profiles: [],
      }),
      unlockCode: UNLOCK_CODE,
      passkeyAuthenticator: new FakePasskeyAuthenticator({
        rootKey: "demo-next09-passkey-root",
      }),
      resources: catalog,
      mcpTransports: {
        [`mcp_server:${CALENDAR_ID}@${VERSION}`]: host,
      },
    });

    const start = (resourceId: string, environment?: Record<string, string>) =>
      mcpTransports.start(ACTOR, {
        resource_id: resourceId,
        version: VERSION,
        ...(environment === undefined ? {} : { environment }),
      });
    const callTool = (tool: string, args: Record<string, unknown> = {}) =>
      mcpTransports.callTool(ACTOR, {
        resource_id: CALENDAR_ID,
        version: VERSION,
        tool,
        arguments: args,
      });

    line(
      "catalog",
      `entries=${catalog.list().length} runtime_hosts=1 env_keys=WORKSPACE_ROOT`,
    );
    line(
      "start_before_activation",
      await blockedCode(() =>
        start(CALENDAR_ID, { WORKSPACE_ROOT: "demo-root" }),
      ),
    );

    workbench.openSession(ACTOR, { code: UNLOCK_CODE });
    workbench.activateResource(ACTOR, {
      kind: "mcp_server",
      resource_id: CALENDAR_ID,
      version: VERSION,
      content_digest: digest(CALENDAR_ID),
      expected_generation: 0,
    });
    workbench.activateResource(ACTOR, {
      kind: "mcp_server",
      resource_id: NOTES_ID,
      version: VERSION,
      content_digest: digest(NOTES_ID),
      expected_generation: 0,
    });

    line(
      "env_key_mismatch",
      await blockedCode(() => start(CALENDAR_ID, { OTHER_KEY: "demo" })),
    );
    line(
      "missing_host",
      await blockedCode(() =>
        start(NOTES_ID, { WORKSPACE_ROOT: "demo-root" }),
      ),
    );

    const first = await start(CALENDAR_ID, { WORKSPACE_ROOT: "demo-root" });
    line(
      "started",
      [
        `state=${first.state}`,
        `activation=${first.activation}`,
        `stale=${first.stale}`,
        `accepting=${first.accepting_calls}`,
        `host_calls=${host.configs.length}`,
        `limit_connections=${first.limits.max_connections}`,
        `limit_inflight=${first.limits.max_inflight_calls}`,
        `inflight=${first.in_flight_calls}`,
      ].join(" "),
    );
    const again = await start(CALENDAR_ID, { WORKSPACE_ROOT: "demo-root" });
    line(
      "idempotent",
      `state=${again.state} host_calls=${host.configs.length}`,
    );

    const call = await callTool("list_items", { limit: 5 });
    line(
      "call_ok",
      `tool=${call.tool} bytes=${call.byte_length} host_tool_calls=${host.calls.length}`,
    );
    line(
      "call_tool_denied",
      `${await blockedCode(() => callTool("delete_items"))} host_tool_calls=${host.calls.length}`,
    );

    workbench.disableResource(ACTOR, {
      kind: "mcp_server",
      resource_id: CALENDAR_ID,
      version: VERSION,
      expected_generation: 1,
    });
    const stale = mcpTransports.status(ACTOR, {
      resource_id: CALENDAR_ID,
      version: VERSION,
    });
    line(
      "disabled_stale",
      `activation=${stale.activation} stale=${stale.stale} accepting=${stale.accepting_calls}`,
    );
    line(
      "call_stale",
      `${await blockedCode(() => callTool("list_items"))} host_tool_calls=${host.calls.length}`,
    );

    const stopped = await mcpTransports.stop(ACTOR, {
      resource_id: CALENDAR_ID,
      version: VERSION,
    });
    const listed = mcpTransports.list(ACTOR);
    line(
      "stopped",
      [
        `outcome=${stopped.outcome}`,
        `host_stops=${host.stopCount}`,
        `running=${listed.running}`,
        `max_running=${listed.max_running}`,
      ].join(" "),
    );

    // 重新启用只恢复调用资格，不自动重启传输；显式 start 之前仍拒绝调用。
    workbench.activateResource(ACTOR, {
      kind: "mcp_server",
      resource_id: CALENDAR_ID,
      version: VERSION,
      content_digest: digest(CALENDAR_ID),
      expected_generation: 2,
    });
    line(
      "call_stopped",
      `${await blockedCode(() => callTool("list_items"))} host_tool_calls=${host.calls.length}`,
    );
    workbench.lockSession(ACTOR);
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
}

main().catch((error: unknown) => {
  const code = isAppError(error) ? error.code : "internal_error";
  process.stderr.write(`next09_demo_failed: ${code}\n`);
  process.exitCode = 1;
});
