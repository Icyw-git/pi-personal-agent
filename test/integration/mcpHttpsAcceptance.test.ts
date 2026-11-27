import { createHash } from "node:crypto";
import { expect, it, vi } from "vitest";
import { createPiMcpHttpsHost } from "../../src/adapters/pi/mcpHttpsHost.js";
import { ResourceCatalog } from "../../src/application/resourceCatalog.js";
import {
  mcpTransportKey,
  type McpTransportCallRequest,
} from "../../src/ports/mcpTransport.js";
import { createHarness, TEST_ACTOR, TEST_UNLOCK_CODE } from "../support/harness.js";

const RESOURCE_ID = "synthetic.https-status";
const PROTOCOL_VERSION = "2025-06-18";
const TOOL = "read_status";
const TIMEOUT_MS = 100;
const OUTPUT = "synthetic-https-status-canary";

function httpsEntry(version: string, origin: string) {
  const binding = { version, origin, protocol_version: PROTOCOL_VERSION, tools: [TOOL] };
  return {
    ...binding,
    kind: "mcp_server",
    resource_id: RESOURCE_ID,
    source: "offline:synthetic-https",
    content_digest: createHash("sha256").update(JSON.stringify(binding)).digest("hex"),
    transport: "https",
    lane: "public",
    data_categories: ["synthetic.status"],
    timeout_ms: TIMEOUT_MS,
    max_response_bytes: 1024,
  };
}

type FixtureMessage =
  | {
      readonly id: number;
      readonly method: "initialize";
      readonly params: {
        readonly protocolVersion: string;
        readonly capabilities: Record<string, never>;
        readonly clientInfo: { readonly name: string; readonly version: string };
      };
    }
  | { readonly method: "notifications/initialized" | "notifications/cancelled" }
  | {
      readonly id: number;
      readonly method: "tools/call";
      readonly params: {
        readonly name: string;
        readonly arguments: McpTransportCallRequest["arguments"];
      };
    };

/** 用进程内 Request 和 Response 重现固定版本的握手和只读工具调用。 */
function httpsFixture(entry: ReturnType<typeof httpsEntry>, options: {
  readonly serverProtocolVersion?: string;
  readonly redirect?: { readonly at: "initialize" | "tools/call"; readonly response: Response };
} = {}) {
  const endpoint = new URL("/mcp", entry.origin);
  const requests: { request: Request; message: FixtureMessage }[] = [];
  const calls: McpTransportCallRequest[] = [];
  const closes: Request[] = [];
  let finishAbort!: () => void;
  const finishedAbort = new Promise<void>((resolve) => { finishAbort = resolve; });
  let eventStreamCancelled = false;
  const host = createPiMcpHttpsHost(entry, endpoint.href, async (url, init) => {
    const request = new Request(url, init);
    if (request.method === "DELETE") {
      closes.push(request);
      return new Response(null, { status: 204 });
    }
    expect(request.method).toBe("POST");
    const received = await request.json() as FixtureMessage;
    requests.push({ request, message: received });
    if (options.redirect?.at === received.method) return options.redirect.response;
    switch (received.method) {
      case "initialize":
        return Response.json({ jsonrpc: "2.0", id: received.id, result: {
          protocolVersion: options.serverProtocolVersion ?? PROTOCOL_VERSION,
          capabilities: { tools: {} },
          serverInfo: { name: "synthetic-https-peer", version: "1.0.0" },
        } }, { headers: { "Mcp-Session-Id": "synthetic-session" } });
      case "notifications/initialized":
      case "notifications/cancelled":
        return new Response(null, { status: 202 });
      case "tools/call": {
        calls.push({ tool: received.params.name, arguments: received.params.arguments });
        if (calls.length === 2) {
          return new Promise<Response>((_, reject) => {
            request.signal.addEventListener("abort", () => {
              void finishedAbort.then(() => reject(request.signal.reason));
            }, { once: true });
          });
        }
        const result = { jsonrpc: "2.0", id: received.id, result: {
          content: [{ type: "text", text: OUTPUT }],
        } };
        if (calls.length === 3) {
          // Leave the stream open after the result so the client must release it.
          const stream = new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new TextEncoder().encode(`event: message\ndata: ${JSON.stringify(result)}\n\n`));
            },
            cancel() { eventStreamCancelled = true; },
          });
          return new Response(stream, {
            headers: { "content-type": "text/event-stream" },
          });
        }
        return Response.json(result);
      }
    }
  });
  return { host, requests, calls, closes, finishAbort,
    get eventStreamCancelled() { return eventStreamCancelled; } };
}

it("NEXT-09 拒绝跨 origin 宿主地址和与启用摘要不符的连接绑定", async () => {
  const entry = httpsEntry("1.0.0", "https://mcp-v1.example.test");
  const fetch = vi.fn();
  expect(() => createPiMcpHttpsHost(entry, "https://other.example.test/mcp", fetch))
    .toThrow(expect.objectContaining({ code: "invalid_request" }));
  const host = createPiMcpHttpsHost(entry, `${entry.origin}/mcp`, fetch);
  await expect(host.start({ ...entry, content_digest: "0".repeat(64), environment: {} }))
    .rejects.toMatchObject({ code: "precondition_failed" });
  expect(fetch).not.toHaveBeenCalled();
});

it("NEXT-09 合成 public MCP HTTPS 固定地址、资源版本和只读工具，超时取消且停用后拒绝调用", async () => {
  const entry = httpsEntry("1.0.0", "https://mcp-v1.example.test");
  const alternate = httpsEntry("2.0.0", "https://mcp-v2.example.test");
  const expectedEndpoint = `${entry.origin}/mcp`;
  const active = httpsFixture(entry);
  const inactive = httpsFixture(alternate);
  const h = createHarness({
    resources: new ResourceCatalog([entry, alternate]),
    mcpTransports: {
      [mcpTransportKey(entry)]: active.host,
      [mcpTransportKey(alternate)]: inactive.host,
    },
  });
  vi.useFakeTimers();
  try {
    const { workbench, mcpTransports } = h.workbench;
    workbench.openSession(TEST_ACTOR, { code: TEST_UNLOCK_CODE });
    const ref = { resource_id: RESOURCE_ID, version: entry.version };
    const alternateRef = { ...ref, version: alternate.version };
    const call = { ...ref, tool: TOOL, arguments: {} };
    await expect(mcpTransports.start(TEST_ACTOR, ref))
      .rejects.toMatchObject({ code: "precondition_failed" });
    expect(active.requests).toHaveLength(0);

    workbench.activateResource(TEST_ACTOR, {
      ...ref, kind: "mcp_server", content_digest: entry.content_digest, expected_generation: 0,
    });
    await expect(mcpTransports.start(TEST_ACTOR, { ...ref, origin: alternate.origin }))
      .rejects.toMatchObject({ code: "invalid_request" });
    await expect(mcpTransports.start(TEST_ACTOR, alternateRef))
      .rejects.toMatchObject({ code: "precondition_failed" });
    await expect(mcpTransports.start(TEST_ACTOR, ref)).resolves.toMatchObject({
      state: "running", accepting_calls: true, tools: [TOOL],
    });
    expect(active.requests.map(({ message }) => message)).toEqual([
      expect.objectContaining({ method: "initialize", params: expect.objectContaining({
        protocolVersion: PROTOCOL_VERSION,
      }) }),
      expect.objectContaining({ method: "notifications/initialized" }),
    ]);
    expect(active.requests[1]?.request.headers.get("MCP-Protocol-Version")).toBe(PROTOCOL_VERSION);
    expect(active.requests[1]?.request.headers.get("Mcp-Session-Id")).toBe("synthetic-session");

    await expect(mcpTransports.callTool(TEST_ACTOR, { ...call, ...alternateRef }))
      .rejects.toMatchObject({ code: "precondition_failed" });
    await expect(mcpTransports.callTool(TEST_ACTOR, { ...call, origin: alternate.origin }))
      .rejects.toMatchObject({ code: "invalid_request" });
    await expect(mcpTransports.callTool(TEST_ACTOR, { ...call, tool: "unlisted_tool" }))
      .rejects.toMatchObject({ code: "scope_denied" });
    expect(active.requests).toHaveLength(2);
    expect(inactive.requests).toHaveLength(0);

    const argumentsWithOrigin = { origin: alternate.origin };
    await expect(mcpTransports.callTool(TEST_ACTOR, { ...call, arguments: argumentsWithOrigin }))
      .resolves.toMatchObject({ version: entry.version, tool: TOOL, content: OUTPUT });
    expect(active.requests[2]?.request.url).toBe(expectedEndpoint);
    expect(active.requests[2]?.request.headers.get("MCP-Protocol-Version")).toBe(PROTOCOL_VERSION);
    expect(active.calls[0]).toEqual({ tool: TOOL, arguments: argumentsWithOrigin });

    const timedOut = expect(mcpTransports.callTool(TEST_ACTOR, call))
      .rejects.toMatchObject({ code: "deadline_exceeded" });
    await vi.advanceTimersByTimeAsync(TIMEOUT_MS);
    await timedOut;
    expect(active.requests[3]?.request.signal.aborted).toBe(true);
    expect(active.requests[4]?.message.method).toBe("notifications/cancelled");
    expect(mcpTransports.status(TEST_ACTOR, ref)).toMatchObject({ in_flight_calls: 1 });
    expect(mcpTransports.status(TEST_ACTOR, ref)).toMatchObject({
      accepting_calls: true,
    });
    await expect(mcpTransports.callTool(TEST_ACTOR, call)).resolves.toMatchObject({ content: OUTPUT });
    expect(active.eventStreamCancelled).toBe(true);
    expect(mcpTransports.status(TEST_ACTOR, ref)).toMatchObject({ in_flight_calls: 1 });
    active.finishAbort();
    await vi.advanceTimersByTimeAsync(0);
    expect(mcpTransports.status(TEST_ACTOR, ref)).toMatchObject({ in_flight_calls: 0 });
    expect(active.requests.map(({ request }) => request.url)).toEqual(Array(6).fill(expectedEndpoint));
    expect(active.calls).toHaveLength(3);

    workbench.disableResource(TEST_ACTOR, { ...ref, kind: "mcp_server", expected_generation: 1 });
    expect(mcpTransports.status(TEST_ACTOR, ref)).toMatchObject({
      state: "running", activation: "disabled", stale: true, accepting_calls: false,
    });
    await expect(mcpTransports.callTool(TEST_ACTOR, call))
      .rejects.toMatchObject({ code: "precondition_failed" });
    await expect(mcpTransports.stop(TEST_ACTOR, ref)).resolves.toMatchObject({ outcome: "stopped" });
    await expect(mcpTransports.callTool(TEST_ACTOR, call))
      .rejects.toMatchObject({ code: "precondition_failed" });
    expect(active.closes.map((request) => request.headers.get("Mcp-Session-Id"))).toEqual(["synthetic-session"]);
    expect(active.requests).toHaveLength(6);
    expect(inactive.requests).toHaveLength(0);
    const safeOutput = JSON.stringify({ log: h.logLines, status: mcpTransports.status(TEST_ACTOR, ref) });
    for (const value of [entry.origin, alternate.origin, OUTPUT]) expect(safeOutput).not.toContain(value);
  } finally {
    active.finishAbort();
    vi.useRealTimers();
    h.cleanup();
  }
});

it("NEXT-09 合成 HTTPS 服务返回其他协议版本时启动失败且零工具调用", async () => {
  const entry = httpsEntry("1.0.0", "https://mcp-mismatch.example.test");
  const fixture = httpsFixture(entry, { serverProtocolVersion: "2025-03-26" });
  const ref = { resource_id: entry.resource_id, version: entry.version };
  const h = createHarness({
    resources: new ResourceCatalog([entry]),
    mcpTransports: { [mcpTransportKey(ref)]: fixture.host },
  });
  try {
    const { workbench, mcpTransports } = h.workbench;
    workbench.openSession(TEST_ACTOR, { code: TEST_UNLOCK_CODE });
    workbench.activateResource(TEST_ACTOR, {
      ...ref, kind: "mcp_server", content_digest: entry.content_digest, expected_generation: 0,
    });
    await expect(mcpTransports.start(TEST_ACTOR, ref)).rejects.toMatchObject({
      code: "connector_response_invalid",
    });
    expect(mcpTransports.status(TEST_ACTOR, ref)).toMatchObject({
      state: "failed", accepting_calls: false, in_flight_calls: 0,
      failed_code: "connector_response_invalid",
    });
    await expect(mcpTransports.callTool(TEST_ACTOR, { ...ref, tool: TOOL, arguments: {} }))
      .rejects.toMatchObject({ code: "precondition_failed" });
    expect(fixture.requests.map(({ message }) => message.method)).toEqual(["initialize"]);
    expect(fixture.calls).toHaveLength(0);
  } finally {
    h.cleanup();
  }
});

it.each([
  { at: "initialize", status: 307 },
  { at: "tools/call", status: 308 },
] as const)("NEXT-09 拒绝 $at 阶段的跨 origin 重定向 ($status)，目标零请求", async ({ at, status }) => {
  const entry = httpsEntry("1.0.0", "https://mcp-source.example.test");
  const target = "https://mcp-redirect.example.test/mcp";
  const redirect = Response.redirect(target, status);
  const fixture = httpsFixture(entry, { redirect: { at, response: redirect } });
  const ref = { resource_id: entry.resource_id, version: entry.version };
  const h = createHarness({
    resources: new ResourceCatalog([entry]),
    mcpTransports: { [mcpTransportKey(ref)]: fixture.host },
  });
  try {
    const { workbench, mcpTransports } = h.workbench;
    workbench.openSession(TEST_ACTOR, { code: TEST_UNLOCK_CODE });
    workbench.activateResource(TEST_ACTOR, {
      ...ref, kind: "mcp_server", content_digest: entry.content_digest, expected_generation: 0,
    });
    const call = { ...ref, tool: TOOL, arguments: {} };
    if (at === "initialize") {
      await expect(mcpTransports.start(TEST_ACTOR, ref)).rejects.toMatchObject({ code: "scope_denied" });
      expect(mcpTransports.status(TEST_ACTOR, ref)).toMatchObject({
        state: "failed", failed_code: "scope_denied", accepting_calls: false,
      });
      await expect(mcpTransports.callTool(TEST_ACTOR, call))
        .rejects.toMatchObject({ code: "precondition_failed" });
      expect(fixture.requests.map(({ message }) => message.method)).toEqual(["initialize"]);
    } else {
      await expect(mcpTransports.start(TEST_ACTOR, ref)).resolves.toMatchObject({ state: "running" });
      await expect(mcpTransports.callTool(TEST_ACTOR, call)).rejects.toMatchObject({ code: "scope_denied" });
      expect(mcpTransports.status(TEST_ACTOR, ref)).toMatchObject({ state: "running", in_flight_calls: 0 });
      expect(fixture.requests.map(({ message }) => message.method)).toEqual([
        "initialize", "notifications/initialized", "tools/call",
      ]);
      await expect(mcpTransports.stop(TEST_ACTOR, ref)).resolves.toMatchObject({ outcome: "stopped" });
    }
    expect(fixture.calls).toHaveLength(0);
    expect(fixture.requests.map(({ request }) => ({ url: request.url, redirect: request.redirect })))
      .toEqual(fixture.requests.map(() => ({ url: `${entry.origin}/mcp`, redirect: "manual" })));
    expect(h.logLines.join("\n")).not.toContain(target);
  } finally {
    h.cleanup();
  }
});
