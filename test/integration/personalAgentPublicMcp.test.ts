import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/compat";
import { expect, it } from "vitest";
import { createHash } from "node:crypto";
import { createExplicitModelRuntime } from "../../src/adapters/pi/factory.js";
import { MOBILE_CSRF_HEADER } from "../../src/contracts/mobileHttp.js";
import type { MobilePublicQueryPreview } from "../../src/contracts/mobile.js";
import { parsePersonalAgentHostConfig } from "../../src/contracts/personalAgentHost.js";
import {
  createPersonalAgentHost,
  runPublicChat,
} from "../../src/entries/personalAgentHost.js";
import { bindPublicMcp, runPublicMcpCommand } from "../../src/entries/personalAgentPublicMcp.js";

const resource = {
  resource_id: "synthetic.reference",
  version: "1.0.0",
  endpoint: "https://synthetic.example.test/mcp",
  protocol_version: "2025-06-18",
  tools: ["read_status"],
  data_categories: ["synthetic.status"],
  timeout_ms: 1000,
  max_response_bytes: 4096,
};
const ref = [resource.resource_id, resource.version];

function rawConfig(root: string) {
  const profile = {
    profile_id: "public",
    provider: "synthetic",
    model: "unused",
    cwd: join(root, "public"),
    agent_dir: join(root, "public-agent"),
    auth_path: join(root, "unused-auth.json"),
    models_path: null,
  };
  return {
    data_root: join(root, "data"),
    mobile: {
      origin: "https://workbench.example.test:8443",
      rp_id: "workbench.example.test",
      bind_host: "100.70.1.10",
      port: 8443,
      cert_path: join(root, "unused-cert.pem"),
      key_path: join(root, "unused-key.pem"),
    },
    tailscale: {
      executable: join(root, "unused-tailscale.exe"),
      peer: { node_id: "MCP-TEST-PHONE", user_id: "1" },
    },
    pi: {
      public: { ...profile, session_dir: join(root, "sessions") },
      private: { ...profile, profile_id: "private", cwd: join(root, "private") },
    },
  };
}

function syntheticMcp(query: string | readonly string[] = "status", resultText = "SYNTHETIC-MCP-RESULT") {
  const requests: { url: string; method: string }[] = [];
  let calls = 0;
  const fetch = async (url: URL | string, init?: RequestInit) => {
    const request = new Request(url, init);
    if (request.method === "DELETE") {
      requests.push({ url: request.url, method: request.method });
      expect(request.headers.get("Mcp-Session-Id")).toBe("synthetic-session");
      return new Response(null, { status: 204 });
    }
    const message = await request.json() as { id: number; method: string; params: unknown };
    requests.push({ url: request.url, method: message.method });
    switch (message.method) {
      case "initialize":
        return Response.json({ jsonrpc: "2.0", id: message.id, result: {
          protocolVersion: resource.protocol_version,
          capabilities: { tools: {} },
          serverInfo: { name: "synthetic", version: "1" },
        } }, { headers: { "Mcp-Session-Id": "synthetic-session" } });
      case "notifications/initialized":
        return new Response(null, { status: 202 });
      case "tools/call":
        expect(message.params).toEqual({
          name: "read_status", arguments: { query: typeof query === "string" ? query : query[calls++] },
        });
        return Response.json({ jsonrpc: "2.0", id: message.id, result: {
          content: [{ type: "text", text: resultText }],
        } });
      default:
        throw new Error(`Unexpected synthetic method: ${message.method}`);
    }
  };
  return { requests, fetch };
}

it("uses the persisted activation from the local MCP command and closes every one-shot connection", async () => {
  const root = mkdtempSync(join(tmpdir(), "pi-agent-public-mcp-"));
  try {
    const raw = rawConfig(root);
    const config = parsePersonalAgentHostConfig({ ...raw, public_mcp: [resource] });
    const { requests, fetch } = syntheticMcp();
    const call = ["call", ...ref, "read_status", '{"query":"status"}'];
    await expect(runPublicMcpCommand(config, ["list"], fetch)).resolves.toMatchObject([
      { resource_id: resource.resource_id, version: resource.version, state: "inactive", endpoint: resource.endpoint },
    ]);
    await expect(runPublicMcpCommand(config, call, fetch)).rejects.toMatchObject({ code: "precondition_failed" });
    await expect(runPublicMcpCommand(config, ["enable", ...ref], fetch)).resolves.toMatchObject({ state: "active" });
    await expect(runPublicMcpCommand(config, ["call", ...ref, "unlisted"], fetch))
      .rejects.toMatchObject({ code: "scope_denied" });
    const changed = parsePersonalAgentHostConfig({ ...raw, public_mcp: [{
      ...resource, endpoint: "https://synthetic.example.test/another-path",
    }] });
    await expect(runPublicMcpCommand(changed, call, fetch)).rejects.toMatchObject({ code: "precondition_failed" });
    expect(requests).toEqual([]);

    await expect(runPublicMcpCommand(config, call, fetch)).resolves.toMatchObject({ content: "SYNTHETIC-MCP-RESULT" });
    expect(requests).toEqual(["initialize", "notifications/initialized", "tools/call", "DELETE"]
      .map((method) => ({ url: resource.endpoint, method })));

    // A local operator can revoke the persisted permission after removing the server from configuration.
    const withoutMcp = parsePersonalAgentHostConfig(raw);
    await expect(runPublicMcpCommand(withoutMcp, ["disable", ...ref], fetch)).resolves.toMatchObject({ state: "disabled" });
    await expect(runPublicMcpCommand(config, call, fetch)).rejects.toMatchObject({ code: "precondition_failed" });
    expect(requests).toHaveLength(4);
    expect(existsSync(config.pi.public.auth_path)).toBe(false);
    expect(existsSync(config.mobile.cert_path)).toBe(false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("lets public Pi choose enabled MCP tools in a resumable conversation and closes the shared session", async () => {
  const root = mkdtempSync(join(tmpdir(), "pi-agent-public-chat-"));
  try {
    const config = parsePersonalAgentHostConfig({ ...rawConfig(root), public_mcp: [resource] });
    const { requests, fetch } = syntheticMcp();
    const provider = fauxProvider({
      api: "faux-public-mcp", provider: config.pi.public.provider, models: [{ id: config.pi.public.model }],
    });
    const runtime = await createExplicitModelRuntime(config.pi.public);
    runtime.registerNativeProvider(provider.provider);
    const readStatus = { tool: `${resource.resource_id}/read_status`, arguments: { query: "status" } };
    const results = new Map<string, { content: unknown; isError: boolean }>();
    let resumedHistory = "";
    await runPublicMcpCommand(config, ["enable", ...ref], fetch);
    provider.setResponses([
      fauxAssistantMessage("你好，我可以查询公开资料。"),
      (context) => {
        resumedHistory = JSON.stringify(context.messages);
        return fauxAssistantMessage([
          fauxToolCall("read_public_mcp", readStatus, { id: "status-a" }),
          fauxToolCall("read_public_mcp", { tool: `${resource.resource_id}/write_status` }, { id: "outside" }),
          fauxToolCall("read_public_mcp", readStatus, { id: "status-b" }),
        ], { stopReason: "toolUse" });
      },
      (context) => {
        for (const result of context.messages) {
          if (result.role === "toolResult") results.set(result.toolCallId, result);
        }
        return fauxAssistantMessage("公开资料的状态已核对。");
      },
      fauxAssistantMessage([fauxToolCall("read_public_mcp", readStatus, { id: "disabled" })], { stopReason: "toolUse" }),
      (context) => {
        for (const result of context.messages) {
          if (result.role === "toolResult") results.set(result.toolCallId, result);
        }
        return fauxAssistantMessage("该公开工具已停用。");
      },
    ]);
    const first = await runPublicChat(config, "你好", { runtime, fetch });
    expect(first.text).toContain("你好");
    expect(requests).toEqual([]);

    const options = { runtime, fetch, sessionId: first.session_id };
    const second = await runPublicChat(config, "请核对刚才提到的公开状态", options);
    expect(second).toEqual({ session_id: first.session_id, text: "公开资料的状态已核对。" });
    expect(resumedHistory).toContain("你好，我可以查询公开资料。");
    expect(results.get("outside")?.isError).toBe(true);
    for (const id of ["status-a", "status-b"]) {
      expect(results.get(id)).toMatchObject({
        isError: false,
        content: [{ type: "text", text: "SYNTHETIC-MCP-RESULT" }],
      });
    }
    expect(requests).toEqual(["initialize", "notifications/initialized", "tools/call", "tools/call", "DELETE"]
      .map((method) => ({ url: resource.endpoint, method })));

    await runPublicMcpCommand(config, ["disable", ...ref], fetch);
    await expect(runPublicChat(config, "再查一次", options)).resolves.toMatchObject({ text: "该公开工具已停用。" });
    expect(results.get("disabled")?.isError).toBe(true);
    expect(requests).toHaveLength(5);
    expect(existsSync(config.pi.private.cwd)).toBe(false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("keeps a public question and a personal follow-up in one mobile conversation", async () => {
  const root = mkdtempSync(join(tmpdir(), "pi-agent-unified-mcp-"));
  try {
    const config = parsePersonalAgentHostConfig({
      ...rawConfig(root),
      public_mcp: [{ ...resource, workbench_arguments: { read_status: { query: "status" } } }],
      private_mcp: [{ ...resource, resource_id: "synthetic.personal", endpoint: "https://personal.example.test/mcp" }],
    });
    const { requests, fetch } = syntheticMcp(["status", "approved public term"]);
    const privateSource = syntheticMcp("status", "SYNTHETIC-PRIVATE-CANARY");
    const publicRuntime = await createExplicitModelRuntime(config.pi.public);
    const privateRuntime = await createExplicitModelRuntime(config.pi.private);
    const publicProvider = fauxProvider({
      api: "faux-unified-public",
      provider: config.pi.public.provider,
      models: [{ id: config.pi.public.model }],
    });
    const privateProvider = fauxProvider({
      api: "faux-unified-private",
      provider: config.pi.private.provider,
      models: [{ id: config.pi.private.model }],
    });
    publicRuntime.registerNativeProvider(publicProvider.provider);
    privateRuntime.registerNativeProvider(privateProvider.provider);
    const initialQuestion = "公开项目的状态查询是做什么的？";
    const initialAnswer = "它可以查询项目的当前状态。";
    const followUp = "请对照公开项目状态和我的个人资料，个人备注是 SYNTHETIC-PRIVATE-CANARY。";
    const toolResults = new Map<string, { content: unknown; isError: boolean }>();
    privateProvider.setResponses([
      fauxAssistantMessage(initialAnswer),
      (context) => {
        expect(context.messages.map(({ content }) => JSON.stringify(content))).toEqual(
          expect.arrayContaining([initialQuestion, initialAnswer, followUp].map(
            (value) => expect.stringContaining(value),
          )),
        );
        return fauxAssistantMessage([
          fauxToolCall("get_personal_agent_capabilities", { category: "extensions" }, { id: "unified-capabilities" }),
          fauxToolCall("discover_mcp_tools", {}, { id: "unified-discovery" }),
        ], { stopReason: "toolUse" });
      },
      () => {
        expect(requests).toHaveLength(0);
        expect(privateSource.requests).toHaveLength(0);
        return fauxAssistantMessage([
          fauxToolCall("read_mcp_tool", {
            tool: "synthetic.personal/read_status", arguments: { query: "status" },
          }, { id: "unified-private-read" }),
          fauxToolCall("read_mcp_tool", {
            tool: `${resource.resource_id}/read_status`, arguments: { query: "status" },
          }, { id: "unified-public-read" }),
        ], { stopReason: "toolUse" });
      },
      fauxAssistantMessage([
        fauxToolCall("read_mcp_tool", {
          tool: `${resource.resource_id}/read_status`, arguments: { query: "SYNTHETIC-PRIVATE-CANARY" },
        }, { id: "skipped-dynamic" }),
      ], { stopReason: "toolUse" }),
      fauxAssistantMessage([
        fauxToolCall("read_mcp_tool", {
          tool: `${resource.resource_id}/read_status`, arguments: { query: "approved public term" },
        }, { id: "approved-dynamic" }),
      ], { stopReason: "toolUse" }),
      (context) => {
        for (const message of context.messages) {
          if (message.role === "toolResult") toolResults.set(message.toolCallId, message);
        }
        return fauxAssistantMessage("统一入口已读取两项资料。");
      },
    ]);

    await runPublicMcpCommand(config, ["enable", ...ref], fetch);
    const options = {
      runtimes: { public: publicRuntime, private: privateRuntime },
      publicMcp: { fetch },
      privateMcp: { fetch: privateSource.fetch },
    };
    const host = await createPersonalAgentHost(config, options);
    try {
      const origin = config.mobile.origin;
      const peer = config.tailscale.peer;
      const login = await host.handle(
        new Request(`${origin}/mobile/tailscale/session`, {
          method: "POST",
          headers: { origin },
        }),
        peer,
      );
      expect(login.status).toBe(200);
      const cookie = login.headers.get("set-cookie")?.split(";", 1)[0];
      if (cookie === undefined) throw new Error("missing mobile session cookie");

      const home = await host.handle(
        new Request(`${origin}/mobile`, { headers: { cookie } }),
        peer,
      );
      const homeHtml = await home.text();
      expect(homeHtml).toContain("开始对话");
      expect(homeHtml).not.toContain("公开对话");
      const csrf = homeHtml.match(/name="pi-csrf" content="([^"]+)"/u)?.[1];
      if (csrf === undefined) throw new Error("missing mobile CSRF token");

      const form = await host.handle(
        new Request(`${origin}/mobile/agent/page`, { headers: { cookie } }),
        peer,
      );
      const formHtml = await form.text();
      const initialRequestId = formHtml.match(
        /id="pi-agent-request-id" type="hidden" value="([^"]+)"/u,
      )?.[1];
      if (initialRequestId === undefined) throw new Error("missing request id");

      const submit = (body: { request_id: string; input: string; parent_request_id?: string }) => host.handle(
        new Request(`${origin}/mobile/agent`, {
          method: "POST",
          headers: {
            cookie,
            origin,
            "content-type": "application/json",
            [MOBILE_CSRF_HEADER]: csrf,
          },
          body: JSON.stringify(body),
        }),
        peer,
      );
      const readRequest = async (id: string) => {
        const response = await host.handle(
          new Request(`${origin}/mobile/agent/${id}`, { headers: { cookie } }),
          peer,
        );
        return response.json();
      };
      expect((await submit({ request_id: initialRequestId, input: initialQuestion })).status).toBe(200);
      await expect.poll(() => readRequest(initialRequestId)).toMatchObject({
        request: { state: "settled", response: initialAnswer },
      });
      const requestId = "request_unified_mcp_follow_up";
      expect((await submit({
        request_id: requestId,
        parent_request_id: initialRequestId,
        input: followUp,
      })).status).toBe(200);
      const connectEvents = async () => {
        const events = await host.handle(new Request(`${origin}/mobile/agent/${requestId}/events`, {
          headers: { cookie }, signal: AbortSignal.timeout(5_000),
        }), peer);
        expect(events.status).toBe(200);
        return events.body!.pipeThrough(new TextDecoderStream()).getReader();
      };
      let reader = await connectEvents();
      const nextPreview = async () => {
        for (;;) {
          const frame = await reader.read();
          if (frame.done) throw new Error("no public query preview");
          const data = frame.value.split("\n").find((line) => line.startsWith("data: "));
          if (data === undefined) continue;
          const event = JSON.parse(data.slice(6)) as {
            public_query?: MobilePublicQueryPreview;
          };
          if (event.public_query !== undefined) return event.public_query;
        }
      };
      const decide = (confirmationId: string, approve: boolean, token?: string, editedArguments?: unknown) => host.handle(new Request(
        `${origin}/mobile/agent/${requestId}/public-query/decision`, {
          method: "POST",
          headers: {
            origin, cookie, "content-type": "application/json",
            ...(token === undefined ? {} : { [MOBILE_CSRF_HEADER]: token }),
          },
          body: JSON.stringify({
            confirmation_id: confirmationId, approve,
            ...(editedArguments === undefined ? {} : { arguments: editedArguments }),
          }),
        },
      ), peer);
      const skipped = await nextPreview();
      expect(skipped).toMatchObject({ endpoint: resource.endpoint, tool: `${resource.resource_id}/read_status` });
      expect(JSON.parse(skipped.arguments_json)).toEqual({ query: "SYNTHETIC-PRIVATE-CANARY" });
      await reader.cancel();
      reader = await connectEvents();
      expect(await nextPreview()).toEqual(skipped);
      expect((await decide(skipped.confirmation_id, true)).status).toBe(403);
      expect(requests.filter(({ method }) => method === "tools/call")).toHaveLength(1);
      expect((await decide(skipped.confirmation_id, false, csrf)).status).toBe(200);
      const approved = await nextPreview();
      expect(JSON.parse(approved.arguments_json)).toEqual({ query: "approved public term" });
      expect((await decide(skipped.confirmation_id, true, csrf)).status).toBe(409);
      expect((await decide(approved.confirmation_id, true, csrf, { query: "substituted term" })).status).toBe(400);
      expect(requests.filter(({ method }) => method === "tools/call")).toHaveLength(1);
      expect((await decide(approved.confirmation_id, true, csrf)).status).toBe(200);
      expect((await decide(approved.confirmation_id, true, csrf)).status).toBe(409);
      await reader.cancel();
      await expect.poll(() => readRequest(requestId)).toMatchObject({
        request: {
          request_id: requestId,
          parent_request_id: initialRequestId,
          state: "settled",
          response: "统一入口已读取两项资料。",
        },
      });
      expect(requests).toEqual(
        ["initialize", "notifications/initialized", "tools/call", "tools/call"]
          .map((method) => ({ url: resource.endpoint, method })),
      );
      expect(toolResults.get("unified-private-read")).toMatchObject({
        isError: false, content: [{ type: "text", text: "SYNTHETIC-PRIVATE-CANARY" }],
      });
      const capabilityResult = toolResults.get("unified-capabilities");
      expect(capabilityResult?.isError).toBe(false);
      const [{ text: capabilities }] = capabilityResult?.content as [{ text: string }];
      expect(JSON.parse(capabilities)).toMatchObject({
        live_probe: false,
        capabilities: [{
          id: "connected_mcp", label: "已接入的查询工具", status: "available",
          detail: expect.stringContaining("2 个已接入的 MCP 来源"),
        }],
      });
      expect(capabilities).not.toContain(resource.endpoint);
      expect(toolResults.get("unified-discovery")).toMatchObject({
        isError: false,
        content: [{ type: "text", text: JSON.stringify({ sources: [
          { resource_id: "synthetic.personal", tools: [{ tool: "synthetic.personal/read_status", preset: false }] },
          { resource_id: resource.resource_id, tools: [{ tool: `${resource.resource_id}/read_status`, preset: true }] },
        ] }) }],
      });
      expect(toolResults.get("unified-public-read")).toMatchObject({
        isError: false, content: [{ type: "text", text: "SYNTHETIC-MCP-RESULT" }],
      });
      expect(toolResults.get("skipped-dynamic")).toMatchObject({
        isError: false, content: [{ type: "text", text: expect.stringContaining("No request was sent") }],
      });
      expect(toolResults.get("approved-dynamic")).toMatchObject({
        isError: false, content: [{ type: "text", text: "SYNTHETIC-MCP-RESULT" }],
      });
      expect(privateProvider.state.callCount).toBe(6);
      expect(publicProvider.state.callCount).toBe(0);
    } finally {
      await host.close();
    }
    expect(requests.map(({ method }) => method)).toEqual([
      "initialize", "notifications/initialized", "tools/call", "tools/call", "DELETE",
    ]);
    expect(privateSource.requests.map(({ method }) => method)).toEqual([
      "initialize", "notifications/initialized", "tools/call", "DELETE",
    ]);
    await runPublicMcpCommand(config, ["disable", ...ref], fetch);
    const restarted = await createPersonalAgentHost(config, options);
    await restarted.close();
    await expect(runPublicMcpCommand(config, ["list"], fetch)).resolves.toMatchObject([
      { resource_id: resource.resource_id, state: "disabled" },
    ]);
    expect(requests).toHaveLength(5);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("requires explicit credential-free HTTPS configuration for a public MCP", () => {
  const raw = rawConfig(tmpdir());
  expect(parsePersonalAgentHostConfig(raw).public_mcp).toBeUndefined();
  for (const endpoint of [
    "http://synthetic.example.test/mcp",
    "https://user:password@synthetic.example.test/mcp",
    "https://synthetic.example.test/mcp?token=synthetic",
  ]) {
    expect(() => parsePersonalAgentHostConfig({ ...raw, public_mcp: [{ ...resource, endpoint }] })).toThrow();
  }
  expect(() => parsePersonalAgentHostConfig({ ...raw, public_mcp: [{ ...resource, lane: "private" }] })).toThrow();
  expect(() => parsePersonalAgentHostConfig({ ...raw, public_mcp: [{
    ...resource, workbench_arguments: { unlisted: {} },
  }] })).toThrow();
  expect(() => parsePersonalAgentHostConfig({
    ...raw, public_mcp: [resource], private_mcp: [resource],
  })).toThrow();
});

it("reads only the selected Pi project MCP, honors changes and leaves the project file intact", async () => {
  const root = mkdtempSync(join(tmpdir(), "pi-agent-mcp-project-"));
  try {
    const projectFile = join(root, "mcp.json");
    const { endpoint, ...metadata } = resource;
    const direct = { ...resource, resource_id: "direct.reference" };
    const raw = {
      ...rawConfig(root),
      public_mcp_project_file: projectFile,
      public_mcp: [{ ...metadata, project_server: "project_docs" }, direct],
    };
    const config = parsePersonalAgentHostConfig(raw);
    const { requests, fetch } = syntheticMcp();
    const terminal = (args: readonly string[]) => runPublicMcpCommand(config, args, fetch);
    const call = ["call", ...ref, "read_status", '{"query":"status"}'];
    const writeProject = (projectDocs: unknown) => {
      const content = JSON.stringify({ mcpServers: {
        project_docs: projectDocs,
        unrelated: { type: "stdio", command: "SYNTHETIC-NEVER-START" },
      } });
      writeFileSync(projectFile, content);
      return content;
    };

    const original = writeProject({ type: "http", url: endpoint });
    await expect(terminal(["list"])).resolves.toEqual([
      expect.objectContaining({ resource_id: resource.resource_id, state: "inactive", endpoint, project_server: "project_docs" }),
      expect.objectContaining({ resource_id: direct.resource_id, state: "inactive" }),
    ]);
    await expect(terminal(["enable", ...ref])).resolves.toMatchObject({ state: "active" });
    await expect(terminal(call)).resolves.toMatchObject({ content: "SYNTHETIC-MCP-RESULT" });
    expect(requests.map(({ url }) => url)).toEqual(Array(4).fill(endpoint));
    expect(readFileSync(projectFile, "utf8")).toBe(original);

    writeProject({ url: endpoint, enabled: false });
    await expect(terminal(["list"])).resolves.toEqual(expect.arrayContaining([
      expect.objectContaining({ resource_id: resource.resource_id, state: "unavailable", issue: "project_server_disabled" }),
    ]));
    await expect(terminal(call)).rejects.toMatchObject({ code: "precondition_failed" });

    writeProject({ url: endpoint, headers: { Authorization: "Bearer SYNTHETIC-PROJECT-CREDENTIAL" } });
    const unsupported = await terminal(["list"]);
    expect(unsupported).toEqual(expect.arrayContaining([
      expect.objectContaining({ resource_id: resource.resource_id, state: "unavailable", issue: "project_server_unsupported" }),
    ]));
    expect(JSON.stringify(unsupported)).not.toContain("SYNTHETIC-PROJECT-CREDENTIAL");
    await expect(terminal(call)).rejects.toMatchObject({ code: "precondition_failed" });

    const updatedEndpoint = "https://synthetic.example.test/updated-path";
    writeProject({ url: updatedEndpoint });
    await expect(terminal(["list"])).resolves.toEqual(expect.arrayContaining([
      expect.objectContaining({ resource_id: resource.resource_id, state: "inactive" }),
    ]));
    await expect(terminal(call)).rejects.toMatchObject({ code: "precondition_failed" });
    expect(requests).toHaveLength(4);
    await expect(terminal(["enable", ...ref])).resolves.toMatchObject({ state: "active", generation: 2 });
    await expect(terminal(call)).resolves.toMatchObject({ content: "SYNTHETIC-MCP-RESULT" });
    expect(requests.slice(4).map(({ url }) => url)).toEqual(Array(4).fill(updatedEndpoint));

    rmSync(projectFile);
    await expect(terminal(["list"])).resolves.toEqual(expect.arrayContaining([
      expect.objectContaining({ resource_id: direct.resource_id, state: "inactive" }),
      expect.objectContaining({ resource_id: resource.resource_id, state: "unavailable", issue: "project_file_unavailable" }),
    ]));
    await expect(terminal(call)).rejects.toMatchObject({ code: "precondition_failed" });
    await expect(terminal(["disable", ...ref])).resolves.toMatchObject({ state: "disabled" });
    expect(requests).toHaveLength(8);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("preserves approval digests for existing directly configured MCP resources", () => {
  const config = parsePersonalAgentHostConfig({ ...rawConfig(tmpdir()), public_mcp: [resource] });
  const { endpoint, ...previousOrdering } = config.public_mcp![0] as typeof resource;
  const digest = createHash("sha256").update(JSON.stringify({ ...previousOrdering, endpoint })).digest("hex");
  expect(bindPublicMcp(config).resources.findMcp(resource.resource_id, resource.version)?.content_digest).toBe(digest);
});
