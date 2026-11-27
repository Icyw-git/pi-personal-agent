import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { expect, it, vi } from "vitest";
import { ResourceCatalog } from "../../src/application/resourceCatalog.js";
import {
  mcpTransportKey,
  type McpTransportCallRequest,
  type McpTransportCallResponse,
  type McpTransportConnection,
  type McpTransportHost,
} from "../../src/ports/mcpTransport.js";
import { createHarness, TEST_ACTOR, TEST_UNLOCK_CODE } from "../support/harness.js";

const fixture = fileURLToPath(new URL("../support/mcpStdioFixture.mjs", import.meta.url));
const protocolVersion = "2025-06-18";
const ref = { resource_id: "synthetic.stdio", version: "1.0.0" };
const tool = "read_status";
const envKey = "PI_MCP_FIXTURE_LABEL";
const environment = { [envKey]: "fixture-label-canary" };
const windowsRequiredEnv = new Set([
  "HOMEDRIVE", "HOMEPATH", "LOGONSERVER", "PATH", "SYSTEMDRIVE", "SYSTEMROOT",
  "TEMP", "USERDOMAIN", "USERNAME", "USERPROFILE", "WINDIR",
]);

interface FixtureStatus {
  readonly label: string;
  readonly envKeys: readonly string[];
  readonly nonemptyEnvKeys: readonly string[];
  readonly calls: number;
  readonly cancellations: number;
  readonly waiting: number;
}

interface FixtureReply {
  readonly id: number;
  readonly result: {
    readonly protocolVersion?: string;
    readonly content?: readonly { readonly type: string; readonly text: string }[];
  };
}

// This host speaks only the messages needed by the repository-owned fixture.
class FixtureConnection implements McpTransportConnection {
  private readonly child;
  readonly closed: Promise<number | null>;
  private readonly pending = new Map<number, {
    resolve: (result: FixtureReply["result"]) => void;
    reject: (error: Error) => void;
  }>();
  private nextId = 0;

  constructor(environment: Readonly<Record<string, string>>) {
    this.child = spawn(process.execPath, [fixture], {
      env: { ...environment },
      stdio: ["pipe", "pipe", "ignore"],
      windowsHide: true,
    });
    const failPending = (error: Error) => {
      for (const { reject } of this.pending.values()) reject(error);
      this.pending.clear();
    };
    this.child.on("error", failPending);
    this.child.stdin.on("error", failPending);
    this.closed = new Promise((resolve) => {
      this.child.once("close", (code) => {
        failPending(new Error("Synthetic stdio process closed"));
        resolve(code);
      });
    });
    createInterface({ input: this.child.stdout }).on("line", (line) => {
      const { id, result } = JSON.parse(line) as FixtureReply;
      const request = this.pending.get(id);
      this.pending.delete(id);
      request?.resolve(result);
    });
  }

  async initialize(): Promise<void> {
    const result = await this.request("initialize", {
      protocolVersion,
      capabilities: {},
      clientInfo: { name: "synthetic-stdio-test", version: "1.0.0" },
    });
    if (result.protocolVersion !== protocolVersion) {
      throw new Error("Synthetic server selected an unexpected protocol version");
    }
    this.send({ method: "notifications/initialized" });
  }

  async call(
    { tool, arguments: args }: McpTransportCallRequest,
    signal?: AbortSignal,
  ): Promise<McpTransportCallResponse> {
    const { content } = await this.request("tools/call", { name: tool, arguments: args }, signal);
    const first = content?.[0];
    if (first?.type !== "text") throw new Error("Expected synthetic text response");
    return { content: first.text };
  }

  async stop(): Promise<void> {
    this.child.stdin.end();
    const code = await this.closed;
    if (code !== 0) throw new Error("Synthetic server did not exit cleanly");
  }

  async dispose(): Promise<void> {
    if (this.child.exitCode === null && this.child.signalCode === null) {
      this.child.kill();
    }
    await this.closed;
  }

  private send(message: Record<string, unknown>): void {
    this.child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
  }

  private request(
    method: string,
    params: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<FixtureReply["result"]> {
    signal?.throwIfAborted();
    const id = ++this.nextId;
    const cancel = () => {
      const request = this.pending.get(id);
      if (!request) return;
      this.pending.delete(id);
      this.send({ method: "notifications/cancelled", params: { requestId: id } });
      // The fixture handles stdin in order. A pong confirms it processed the cancellation.
      void this.request("ping", {}).then(
        () => request.reject(new Error("Synthetic tool call cancelled")),
        request.reject,
      );
    };
    const response = new Promise<FixtureReply["result"]>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.send({ id, method, params });
      signal?.addEventListener("abort", cancel, { once: true });
    });
    return response.finally(() => signal?.removeEventListener("abort", cancel));
  }
}

it("NEXT-09 runs one allowlisted read-only tool over synthetic stdio and cleans up", async () => {
  const contentDigest = createHash("sha256").update(readFileSync(fixture)).digest("hex");
  const parentKey = "PI_MCP_PARENT_CANARY";
  const connections: FixtureConnection[] = [];
  const host: McpTransportHost = {
    async start({ environment }) {
      const connection = new FixtureConnection(environment);
      connections.push(connection);
      await connection.initialize();
      return connection;
    },
  };
  const h = createHarness({
    resources: new ResourceCatalog([{
      ...ref,
      kind: "mcp_server",
      source: "offline:synthetic-stdio",
      content_digest: contentDigest,
      protocol_version: protocolVersion,
      transport: "stdio",
      command: { absolute_path: process.execPath, args: [fixture] },
      tools: [tool],
      lane: "public",
      data_categories: ["synthetic.status"],
      timeout_ms: 500,
      max_response_bytes: 1024,
      env_keys: [envKey],
    }]),
    mcpTransports: { [mcpTransportKey(ref)]: host },
  });
  const windows = process.platform === "win32";
  vi.stubEnv(parentKey, "synthetic-parent-only");
  try {
    const { mcpTransports, workbench } = h.workbench;
    workbench.openSession(TEST_ACTOR, { code: TEST_UNLOCK_CODE });
    const startInput = { ...ref, environment };
    const callInput = { ...ref, tool, arguments: {} };
    await expect(mcpTransports.start(TEST_ACTOR, startInput)).rejects.toMatchObject({
      code: "precondition_failed",
    });
    expect(connections).toHaveLength(0);

    workbench.activateResource(TEST_ACTOR, {
      ...ref,
      kind: "mcp_server",
      content_digest: contentDigest,
      expected_generation: 0,
    });
    await expect(mcpTransports.start(TEST_ACTOR, {
      ...ref,
      environment: { ...environment, [parentKey]: "synthetic-extra" },
    })).rejects.toMatchObject({ code: "invalid_request" });
    expect(connections).toHaveLength(0);
    await expect(mcpTransports.start(TEST_ACTOR, startInput)).resolves.toMatchObject({
      state: "running",
      accepting_calls: true,
    });
    await expect(mcpTransports.callTool(TEST_ACTOR, { ...callInput, tool: "other_tool" }))
      .rejects.toMatchObject({ code: "scope_denied" });
    const first = await mcpTransports.callTool(TEST_ACTOR, callInput);
    const firstStatus = JSON.parse(first.content) as FixtureStatus;
    // libuv injects a fixed group on Windows even when spawn receives an explicit env.
    const suppliedKeys = windows
      ? firstStatus.envKeys.filter((key) => !windowsRequiredEnv.has(key.toUpperCase()))
      : firstStatus.envKeys;
    expect(suppliedKeys).toEqual([envKey]);
    if (windows) expect(firstStatus.nonemptyEnvKeys).toContain("SYSTEMROOT");
    expect(firstStatus).toMatchObject({
      label: environment[envKey],
      calls: 1,
      cancellations: 0,
      waiting: 0,
    });

    await expect(mcpTransports.callTool(TEST_ACTOR, { ...callInput, arguments: { wait: true } }))
      .rejects.toMatchObject({ code: "deadline_exceeded" });
    await expect.poll(() => mcpTransports.status(TEST_ACTOR, ref)).toMatchObject({
      state: "running",
      in_flight_calls: 0,
    });
    const next = await mcpTransports.callTool(TEST_ACTOR, callInput);
    expect(JSON.parse(next.content)).toEqual({
      ...firstStatus,
      calls: 3,
      cancellations: 1,
    });

    await expect(mcpTransports.stop(TEST_ACTOR, ref)).resolves.toMatchObject({ outcome: "stopped" });
    expect(connections).toHaveLength(1);
    await expect(connections[0]?.closed).resolves.toBe(0);
    await expect(mcpTransports.callTool(TEST_ACTOR, callInput)).rejects.toMatchObject({
      code: "precondition_failed",
    });
    expect(h.logLines.join("\n")).not.toContain(environment[envKey]);
  } finally {
    vi.unstubAllEnvs();
    await Promise.all(connections.map((connection) => connection.dispose()));
    h.cleanup();
  }
});

it.runIf(process.platform === "win32")(
  "NEXT-09 gives the Windows fixture only the declared value and system root without changing the parent",
  async () => {
    const systemRoot = process.env.SYSTEMROOT;
    if (!systemRoot) throw new Error("Windows fixture requires SYSTEMROOT");

    const parentPath = process.env.PATH;
    const parentUser = process.env.USERNAME;
    // Explicit empty values prevent libuv from copying these keys from the parent.
    const emptyWindowsEnv = Object.fromEntries(
      [...windowsRequiredEnv].map((key) => [key, ""]),
    );
    const connection = new FixtureConnection({
      ...emptyWindowsEnv,
      SYSTEMROOT: systemRoot,
      ...environment,
    });
    try {
      await connection.initialize();
      const { content } = await connection.call({ tool, arguments: {} });
      const status = JSON.parse(content) as FixtureStatus;
      expect(status.label).toBe(environment[envKey]);
      expect(status.nonemptyEnvKeys).toEqual([envKey, "SYSTEMROOT"]);
      await connection.stop();
      expect(process.env.PATH === parentPath).toBe(true);
      expect(process.env.USERNAME === parentUser).toBe(true);
      expect(process.env.SYSTEMROOT === systemRoot).toBe(true);
    } finally {
      await connection.dispose();
    }
  },
);
