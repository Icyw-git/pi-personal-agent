import { request as httpRequest, type ClientRequest, type IncomingMessage, type RequestOptions } from "node:http";
import { PassThrough, Writable } from "node:stream";
import { expect, it, vi } from "vitest";
import { localMagpieCodexSessionSearch } from "../../src/adapters/magpie/sessionSearch.js";

vi.mock("node:http", async (original) => ({ ...await original<typeof import("node:http")>(), request: vi.fn() }));

it.each([
  { path: "/mcp/magpie/sessions", session: false },
  { path: "/mcp/run/magpie-sessions", session: true },
])("queries $path as a local backend client", async ({ path, session }) => {
  const endpoint = `http://127.0.0.1:3425${path}`;
  const calls: string[] = [];
  const nativeRequest = vi.mocked(httpRequest);
  nativeRequest.mockReset();
  nativeRequest.mockImplementation((...args) => {
    const [url, options, respond] = args as [URL, RequestOptions, (incoming: IncomingMessage) => void];
    expect(String(url)).toBe(endpoint);
    expect(options.agent).toBe(false);
    expect(options.headers).not.toHaveProperty("sec-fetch-mode");
    expect(options.headers).not.toHaveProperty("origin");
    const send = (statusCode: number, headers: Record<string, string>, body?: string) => {
      const incoming = Object.assign(new PassThrough(), { statusCode, headers });
      respond(incoming as unknown as IncomingMessage);
      incoming.end(body);
    };
    let encoded = "";
    return new Writable({
      write(chunk: Buffer, _encoding, callback) {
        encoded += chunk.toString();
        callback();
      },
      final(callback) {
        if (options.method === "DELETE") {
          calls.push("DELETE");
          send(204, {});
          callback();
          return;
        }
        expect(options.method).toBe("POST");
        const request = JSON.parse(encoded) as { method: string; id?: number; params?: unknown };
        calls.push(request.method);
        if (request.method === "notifications/initialized") {
          send(202, {});
        } else if (request.method === "initialize") {
          send(200, {
            "content-type": "application/json",
            ...(session ? { "mcp-session-id": "synthetic-magpie-connection" } : {}),
          }, JSON.stringify({
            jsonrpc: "2.0", id: request.id,
            result: { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "Magpie fixture", version: "1" } },
          }));
        } else {
          expect(request.method).toBe("tools/call");
          expect(request.params).toEqual({
            name: "search_sessions", arguments: { agent: "codex", query: "合成报表", limit: 12 },
          });
          const response = JSON.stringify({
            jsonrpc: "2.0", id: request.id, result: {
              content: [{ type: "text", text: "1. codex:thread-A · synthetic\n2. qoder:thread-B · other agent" }],
            },
          });
          if (session) send(200, { "content-type": "text/event-stream" }, `event: message\ndata: ${response}\n\n`);
          else send(200, { "content-type": "application/json" }, response);
        }
        callback();
      },
    }) as unknown as ClientRequest;
  });

  const search = localMagpieCodexSessionSearch(endpoint);
  expect(nativeRequest).not.toHaveBeenCalled();
  expect(await search("合成报表")).toEqual(["thread-A"]);
  expect(calls).toEqual(["initialize", "notifications/initialized", "tools/call", ...(session ? ["DELETE"] : [])]);
});
