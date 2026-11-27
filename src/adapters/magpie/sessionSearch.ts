import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { Readable } from "node:stream";
import { createPiMcpHost } from "../pi/mcpHttpsHost.js";
import type { SearchCodexSessions } from "../../ports/agentDelegationRunner.js";
import type { McpTransportConnection } from "../../ports/mcpTransport.js";

const searchTool = "search_sessions";
const defaultSearchTimeoutMs = 3_000;
const sessionsPaths = new Set(["/mcp/magpie/sessions", "/mcp/run/magpie-sessions"]);

export function createMagpieCodexSessionSearch(connection: Pick<McpTransportConnection, "call">): SearchCodexSessions {
  return async (query, signal, limit = 12) => {
    const { content } = await connection.call({
      tool: searchTool,
      arguments: { agent: "codex", query, limit },
    }, signal);
    return [...new Set(Array.from(
      content.matchAll(/^\d+\. codex:([A-Za-z0-9_-]+)(?= ·|\r?$)/gmu),
      ([, id]) => id!,
    ))];
  };
}

export function localMagpieCodexSessionSearch(endpoint: string, timeoutMs = defaultSearchTimeoutMs): SearchCodexSessions {
  const url = new URL(endpoint);
  if (!["127.0.0.1", "[::1]"].includes(url.hostname) || !["http:", "https:"].includes(url.protocol) ||
      !sessionsPaths.has(url.pathname) || url.search || url.hash || url.username || url.password) {
    throw new Error("请选择本机 Magpie Sessions 地址");
  }
  const binding = {
    resource_id: "magpie-sessions",
    version: "1",
    content_digest: "magpie-sessions-search-v1",
    origin: url.origin,
    protocol_version: "2025-06-18",
  };
  return async (query, signal, limit) => {
    const deadline = AbortSignal.timeout(timeoutMs);
    const scope = signal === undefined ? deadline : AbortSignal.any([deadline, signal]);
    const host = createPiMcpHost(binding, endpoint, (_input, init) => {
      const signal = init?.signal == null ? scope : AbortSignal.any([scope, init.signal]);
      return requestMagpieSessions(url, init, signal);
    }, { allowLoopbackHttp: true });
    const connection = await host.start({
      ...binding, tools: [searchTool], timeout_ms: timeoutMs, max_response_bytes: 16_384, environment: {},
    });
    try {
      return await createMagpieCodexSessionSearch(connection)(query, scope, limit);
    } finally {
      await connection.stop();
    }
  };
}

function requestMagpieSessions(url: URL, init: RequestInit | undefined, signal: AbortSignal): Promise<Response> {
  const request = url.protocol === "https:" ? httpsRequest : httpRequest;
  const body = init?.body;
  if (body != null && typeof body !== "string") throw new TypeError("Magpie MCP expects a JSON request body");

  // This is a server-to-server connection. Web fetch adds Sec-Fetch-Mode, which Magpie treats as a browser request.
  return new Promise((resolve, reject) => {
    const outgoing = request(url, {
      method: init?.method, headers: Object.fromEntries(new Headers(init?.headers)), agent: false, signal,
    }, (incoming) => {
      const status = incoming.statusCode ?? 502;
      const headers = new Headers();
      for (const [name, value] of Object.entries(incoming.headers)) {
        if (value !== undefined) headers.set(name, Array.isArray(value) ? value.join(", ") : value);
      }
      if (status === 204 || status === 205 || status === 304) {
        incoming.resume();
        resolve(new Response(null, { status, headers }));
        return;
      }
      resolve(new Response(Readable.toWeb(incoming) as ReadableStream<Uint8Array>, { status, headers }));
    });
    outgoing.once("error", reject);
    outgoing.end(body ?? undefined);
  });
}
