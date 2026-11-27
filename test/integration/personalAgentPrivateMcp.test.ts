import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  ModelRuntime,
} from "@earendil-works/pi-coding-agent";
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from "@earendil-works/pi-ai/compat";
import { expect, it, vi } from "vitest";
import { MOBILE_CSRF_HEADER } from "../../src/contracts/mobileHttp.js";
import { parsePersonalAgentHostConfig } from "../../src/contracts/personalAgentHost.js";
import { createPersonalAgentHost } from "../../src/entries/personalAgentHost.js";
import { bindPrivateMcp, describeProjectMcpBindings } from "../../src/entries/personalAgentPublicMcp.js";
import { mcpTransportKey } from "../../src/ports/mcpTransport.js";
import { NullSafeLogger } from "../../src/ports/logger.js";

const ORIGIN = "https://workbench.example.test:8443";
const PEER = {
  node_id: "PRIVATE-MCP-PHONE",
  user_id: "7201",
};
const PRIVATE_RESULT = "GATE03-PRIVATE-MCP-RESULT：周五下午提交。";
const MAGPIE_GATEWAY_KEY = "sk-magpie-synthetic-private-key";
const resource = {
  resource_id: "magpie.private",
  version: "1.0.0",
  endpoint: "http://127.0.0.1:3425/mcp/magpie/hub",
  protocol_version: "2025-06-18",
  tools: ["search_group_messages"],
  data_categories: ["feishu.group.messages"],
  timeout_ms: 1000,
  max_response_bytes: 4096,
};
const authenticatedResource = {
  ...resource,
  resource_id: "magpie.private.remote",
  endpoint: "https://magpie.example.test:3425/mcp/magpie/hub/personal-agent",
  auth: {
    type: "magpie_gateway_key" as const,
    token_env: "MAGPIE_GATEWAY_KEY",
  },
};

function rawConfig(
  root: string,
  privateMcp: typeof resource | typeof authenticatedResource = resource,
) {
  return {
    data_root: join(root, "data"),
    mobile: {
      origin: ORIGIN,
      rp_id: "workbench.example.test",
      bind_host: "100.70.1.10",
      port: 8443,
      cert_path: resolve(root, "cert.pem"),
      key_path: resolve(root, "key.pem"),
    },
    tailscale: {
      executable: resolve(root, "tailscale.exe"),
      peer: PEER,
      device_label: "Synthetic private MCP phone",
    },
    private_mcp: [privateMcp],
    pi: {
      public: {
        profile_id: "private-mcp-public",
        provider: "synthetic-cloud",
        model: "synthetic-cloud-model",
        cwd: join(root, "public-cwd"),
        agent_dir: join(root, "public-agent"),
        session_dir: join(root, "public-sessions"),
        auth_path: join(root, "public-auth.json"),
        models_path: null,
        tool_profile: "chat-only",
      },
      private: {
        profile_id: "private-mcp-private",
        provider: "synthetic-local",
        model: "synthetic-local-model",
        cwd: join(root, "private-cwd"),
        agent_dir: join(root, "private-agent"),
        auth_path: join(root, "private-auth.json"),
        models_path: null,
      },
    },
  };
}

function syntheticMcp(options: { readonly authorization?: string } = {}) {
  const requests: string[] = [];
  const authorizations: (string | null)[] = [];
  const fetch = async (input: URL | string, init?: RequestInit) => {
    const request = new Request(input, init);
    const authorization = request.headers.get("authorization");
    authorizations.push(authorization);
    if (options.authorization !== undefined && authorization !== options.authorization) {
      return Response.json({ error: "unauthorized" }, { status: 401 });
    }
    if (new URL(request.url).pathname === "/v1/magpie/limit") {
      requests.push("GET");
      return Response.json({ limits: [], heldTo: "mcp" });
    }
    if (request.method === "DELETE") {
      requests.push("DELETE");
      return new Response(null, { status: 204 });
    }
    const message = await request.json() as {
      readonly id: number;
      readonly method: string;
      readonly params: unknown;
    };
    requests.push(message.method);
    switch (message.method) {
      case "initialize":
        return Response.json({
          jsonrpc: "2.0",
          id: message.id,
          result: {
            protocolVersion: resource.protocol_version,
            capabilities: { tools: {} },
            serverInfo: { name: "synthetic-private", version: "1" },
          },
        }, { headers: { "Mcp-Session-Id": "private-session" } });
      case "notifications/initialized":
        return new Response(null, { status: 202 });
      case "tools/list":
        return Response.json({
          jsonrpc: "2.0",
          id: message.id,
          result: {
            tools: [{
              name: "search_group_messages",
              title: "搜索群消息",
              description: "按关键词搜索当前用户可见群消息。",
              inputSchema: {
                type: "object",
                properties: {
                  query: { type: "string" },
                  limit: { type: "integer", minimum: 1, maximum: 50 },
                },
                required: ["query"],
                additionalProperties: false,
              },
            }, {
              name: "delete_group",
              description: "不应交给模型。",
              inputSchema: { type: "object" },
            }],
          },
        });
      case "tools/call":
        expect(message.params).toEqual({
          name: "search_group_messages",
          arguments: { query: "交付日期", limit: 5 },
        });
        return Response.json({
          jsonrpc: "2.0",
          id: message.id,
          result: {
            content: [{ type: "text", text: PRIVATE_RESULT }],
          },
        });
      default:
        throw new Error(`Unexpected MCP method: ${message.method}`);
    }
  };
  return { fetch, requests, authorizations };
}

function syntheticAuthenticatedMagpie() {
  const requests: {
    readonly method: string;
    readonly pathname: string;
    readonly authorization: string | null;
  }[] = [];
  const fetch = async (input: URL | string, init?: RequestInit) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    const authorization = request.headers.get("authorization");
    requests.push({ method: request.method, pathname: url.pathname, authorization });
    if (authorization !== `Bearer ${MAGPIE_GATEWAY_KEY}`) {
      return Response.json({ error: "unauthorized" }, { status: 401 });
    }
    if (url.pathname === "/v1/magpie/limit") {
      expect(request.method).toBe("GET");
      return Response.json({ limits: [], heldTo: "mcp" });
    }
    expect(request.method).not.toBe("GET");
    if (request.method === "DELETE") return new Response(null, { status: 204 });
    const message = await request.json() as {
      readonly id: number;
      readonly method: string;
      readonly params: unknown;
    };
    switch (message.method) {
      case "initialize":
        return Response.json({
          jsonrpc: "2.0",
          id: message.id,
          result: {
            protocolVersion: authenticatedResource.protocol_version,
            capabilities: { tools: {} },
            serverInfo: { name: "synthetic-magpie-gateway", version: "1" },
          },
        }, { headers: { "Mcp-Session-Id": "authenticated-private-session" } });
      case "notifications/initialized":
        return new Response(null, { status: 202 });
      case "tools/list":
        return Response.json({
          jsonrpc: "2.0",
          id: message.id,
          result: {
            tools: [{
              name: "search_group_messages",
              title: "搜索群消息",
              description: "按关键词搜索当前用户可见群消息。",
              inputSchema: {
                type: "object",
                properties: { query: { type: "string" }, limit: { type: "integer" } },
                required: ["query"],
              },
            }],
          },
        });
      case "tools/call":
        expect(message.params).toEqual({
          name: "search_group_messages",
          arguments: { query: "交付日期", limit: 5 },
        });
        return Response.json({
          jsonrpc: "2.0",
          id: message.id,
          result: { content: [{ type: "text", text: PRIVATE_RESULT }] },
        });
      default:
        throw new Error(`Unexpected MCP method: ${message.method}`);
    }
  };
  return { fetch, requests };
}

function startConfig(bound: ReturnType<typeof bindPrivateMcp>) {
  const descriptor = bound.resources.findMcp(
    authenticatedResource.resource_id,
    authenticatedResource.version,
  );
  if (descriptor === undefined) throw new Error("missing synthetic authenticated MCP");
  return {
    resource_id: descriptor.resource_id,
    version: descriptor.version,
    content_digest: descriptor.content_digest,
    tools: descriptor.tools,
    timeout_ms: descriptor.timeout_ms,
    max_response_bytes: descriptor.max_response_bytes,
    environment: {},
  };
}

it("admits a named Magpie MCP only through explicit private configuration", () => {
  const root = mkdtempSync(join(tmpdir(), "pi-agent-private-mcp-config-"));
  try {
    const projectFile = join(root, "mcp.json");
    writeFileSync(projectFile, JSON.stringify({
      mcpServers: {
        magpie: { type: "http", url: resource.endpoint },
        disabled: { type: "http", url: resource.endpoint, enabled: false },
        embedded: { type: "http", url: resource.endpoint, headers: { Authorization: MAGPIE_GATEWAY_KEY } },
      },
    }));
    const { endpoint, ...metadata } = resource;
    const config = parsePersonalAgentHostConfig({
      ...rawConfig(root),
      private_mcp: [{ ...metadata, project_server: "magpie" }],
      private_mcp_project_file: projectFile,
    });
    const bound = bindPrivateMcp(config);
    expect(bound.unavailable).toEqual([]);
    expect(bound.bindings).toEqual([
      expect.objectContaining({
        endpoint,
        project_server: "magpie",
      }),
    ]);
    expect(bound.resources.findMcp(resource.resource_id, resource.version))
      .toMatchObject({ lane: "private", tools: ["search_group_messages"] });

    const fetch = vi.fn();
    const mixed = bindPrivateMcp({
      ...config,
      private_mcp: ["magpie", "disabled", "embedded", "absent"].map((project_server) => ({
        ...metadata, resource_id: `magpie.${project_server}`, project_server,
      })),
    }, fetch);
    const report = describeProjectMcpBindings(mixed).join("\n");
    expect(report).toContain('private magpie.magpie@1.0.0 ("magpie")：已读取配置，连接未检测');
    expect(report).toContain('("disabled")：该服务已在项目文件中停用');
    expect(report).toContain('("embedded")：地址、认证方式或传输类型不适用于当前配置');
    expect(report).toContain('("absent")：项目文件中没有该服务');
    expect(report).not.toMatch(/127\.0\.0\.1|sk-magpie|Authorization/u);
    expect(fetch).not.toHaveBeenCalled();

    expect(() => parsePersonalAgentHostConfig({
      ...rawConfig(root),
      private_mcp: [{
        ...resource,
        endpoint: "http://192.168.1.20:3425/mcp/magpie/hub",
      }],
    })).toThrow();

    const authenticated = parsePersonalAgentHostConfig({
      ...rawConfig(root),
      private_mcp: [authenticatedResource],
    });
    expect(authenticated.private_mcp).toEqual([authenticatedResource]);
    expect(JSON.stringify(authenticated)).not.toContain(MAGPIE_GATEWAY_KEY);
    expect(() => parsePersonalAgentHostConfig({
      ...rawConfig(root),
      private_mcp: [{ ...authenticatedResource, token: MAGPIE_GATEWAY_KEY }],
    })).toThrow();
    const loopbackAuth = parsePersonalAgentHostConfig({
      ...rawConfig(root),
      private_mcp: [{ ...authenticatedResource, endpoint: resource.endpoint }],
    });
    expect(() => bindPrivateMcp(
      loopbackAuth,
      vi.fn(),
      () => MAGPIE_GATEWAY_KEY,
    )).toThrow(expect.objectContaining({ code: "invalid_request" }));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("authenticates a remote Magpie gateway by named secret and fails closed before MCP after revocation", async () => {
  const root = mkdtempSync(join(tmpdir(), "pi-agent-authenticated-magpie-"));
  try {
    const config = parsePersonalAgentHostConfig({
      ...rawConfig(root),
      private_mcp: [authenticatedResource],
    });

    const missingFetch = vi.fn();
    expect(() => bindPrivateMcp(config, missingFetch, () => undefined))
      .toThrow(expect.objectContaining({ code: "reauth_required" }));
    expect(missingFetch).not.toHaveBeenCalled();

    const revoked = syntheticAuthenticatedMagpie();
    const revokedBound = bindPrivateMcp(
      config,
      revoked.fetch,
      () => "sk-magpie-synthetic-revoked",
    );
    const revokedHost = revokedBound.mcpTransports[
      mcpTransportKey(authenticatedResource)
    ];
    if (revokedHost === undefined) throw new Error("missing authenticated MCP host");
    await expect(revokedHost.start(startConfig(revokedBound)))
      .rejects.toMatchObject({ code: "reauth_required" });
    expect(revoked.requests).toEqual([expect.objectContaining({
      method: "GET",
      pathname: "/v1/magpie/limit",
    })]);

    const active = syntheticAuthenticatedMagpie();
    const bound = bindPrivateMcp(
      config,
      active.fetch,
      (name) => name === "MAGPIE_GATEWAY_KEY" ? MAGPIE_GATEWAY_KEY : undefined,
    );
    const host = bound.mcpTransports[mcpTransportKey(authenticatedResource)];
    if (host === undefined) throw new Error("missing authenticated MCP host");
    const connection = await host.start(startConfig(bound));
    await expect(connection.call({
      tool: "search_group_messages",
      arguments: { query: "交付日期", limit: 5 },
    })).resolves.toEqual({ content: PRIVATE_RESULT });
    await connection.stop();

    expect(active.requests.map(({ method, pathname }) => ({ method, pathname }))).toEqual([
      { method: "GET", pathname: "/v1/magpie/limit" },
      { method: "POST", pathname: "/mcp/magpie/hub/personal-agent" },
      { method: "POST", pathname: "/mcp/magpie/hub/personal-agent" },
      { method: "POST", pathname: "/mcp/magpie/hub/personal-agent" },
      { method: "DELETE", pathname: "/mcp/magpie/hub/personal-agent" },
    ]);
    expect(active.requests.every(({ authorization }) =>
      authorization === `Bearer ${MAGPIE_GATEWAY_KEY}`
    )).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("lets private Pi choose an admitted MCP read tool from a phone request", async () => {
  const root = mkdtempSync(join(tmpdir(), "pi-agent-private-mcp-"));
  try {
    const publicRuntime = await ModelRuntime.create({
      authPath: join(root, "public-auth.json"),
      modelsPath: null,
      refreshOnCreate: false,
    });
    const privateRuntime = await ModelRuntime.create({
      authPath: join(root, "private-auth.json"),
      modelsPath: null,
      refreshOnCreate: false,
    });
    const cloud = fauxProvider({
      api: "faux-cloud",
      provider: "synthetic-cloud",
      models: [{ id: "synthetic-cloud-model" }],
    });
    const local = fauxProvider({
      api: "faux-local",
      provider: "synthetic-local",
      models: [{ id: "synthetic-local-model" }],
    });
    publicRuntime.registerNativeProvider(cloud.provider);
    privateRuntime.registerNativeProvider(local.provider);

    let toolResults: string[] = [];
    local.setResponses([
      fauxAssistantMessage([
        fauxToolCall("discover_mcp_tools", { source: authenticatedResource.resource_id }, {
          id: "private-mcp-discover",
        }),
      ], { stopReason: "toolUse" }),
      (context) => {
        toolResults = context.messages.flatMap((message) =>
          message.role === "toolResult"
            ? [
                message.content
                  .flatMap((part) => part.type === "text" ? [part.text] : [])
                  .join("\n"),
              ]
            : [],
        );
        expect(toolResults[0]).toContain('"description":"按关键词搜索当前用户可见群消息。"');
        expect(toolResults[0]).toContain('"query":{"type":"string"}');
        expect(toolResults[0]).not.toContain("delete_group");
        return fauxAssistantMessage([
          fauxToolCall("read_mcp_tool", {
          tool: `${authenticatedResource.resource_id}/search_group_messages`,
          arguments: { query: "交付日期", limit: 5 },
          }, { id: "private-mcp-read" }),
          fauxToolCall("read_mcp_tool", {
            tool: `${authenticatedResource.resource_id}/delete_group`,
          }, { id: "private-mcp-unlisted" }),
        ], { stopReason: "toolUse" });
      },
      (context) => {
        toolResults = context.messages.flatMap((message) =>
          message.role === "toolResult"
            ? [
                message.content
                  .flatMap((part) => part.type === "text" ? [part.text] : [])
                  .join("\n"),
              ]
            : [],
        );
        return fauxAssistantMessage("群聊里的交付时间已核对。");
      },
    ]);

    const mcp = syntheticMcp({ authorization: `Bearer ${MAGPIE_GATEWAY_KEY}` });
    const host = await createPersonalAgentHost(rawConfig(root, authenticatedResource), {
      logger: new NullSafeLogger(),
      runtimes: {
        public: publicRuntime,
        private: privateRuntime,
      },
      privateMcp: {
        fetch: mcp.fetch,
        readSecret: (name) =>
          name === "MAGPIE_GATEWAY_KEY" ? MAGPIE_GATEWAY_KEY : undefined,
      },
    });

    try {
      const login = await host.handle(
        new Request(`${ORIGIN}/mobile/tailscale/session`, {
          method: "POST",
          headers: { origin: ORIGIN },
        }),
        PEER,
      );
      expect(login.status).toBe(200);
      const cookie = login.headers.get("set-cookie")?.split(";", 1)[0];
      if (cookie === undefined) throw new Error("missing mobile session cookie");

      const home = await host.handle(
        new Request(`${ORIGIN}/mobile`, { headers: { cookie } }),
        PEER,
      );
      const homeHtml = await home.text();
      const csrf = homeHtml.match(/name="pi-csrf" content="([^"]+)"/u)?.[1];
      if (csrf === undefined) throw new Error("missing mobile CSRF token");

      const form = await host.handle(
        new Request(`${ORIGIN}/mobile/agent/page`, { headers: { cookie } }),
        PEER,
      );
      const formHtml = await form.text();
      const requestId = formHtml.match(
        /id="pi-agent-request-id" type="hidden" value="([^"]+)"/u,
      )?.[1];
      if (requestId === undefined) throw new Error("missing Pi request id");

      const submitted = await host.handle(
        new Request(`${ORIGIN}/mobile/agent`, {
          method: "POST",
          headers: {
            cookie,
            origin: ORIGIN,
            "content-type": "application/json",
            [MOBILE_CSRF_HEADER]: csrf,
          },
          body: JSON.stringify({
            request_id: requestId,
            input: "查一下项目群最近关于交付日期的讨论。",
          }),
        }),
        PEER,
      );
      expect(submitted.status).toBe(200);

      await expect.poll(async () => {
        const response = await host.handle(
          new Request(`${ORIGIN}/mobile/agent/${requestId}`, {
            headers: { cookie },
          }),
          PEER,
        );
        return response.clone().json();
      }).toMatchObject({
        request: {
          request_id: requestId,
          state: "settled",
          response: "群聊里的交付时间已核对。",
        },
      });

      expect(toolResults).toHaveLength(3);
      expect(toolResults[1]).toContain(PRIVATE_RESULT);
      expect(toolResults[2]).toContain(
        `${authenticatedResource.resource_id}/search_group_messages`,
      );
      expect(toolResults[2]).not.toContain(PRIVATE_RESULT);
      expect(mcp.requests).toEqual([
        "GET",
        "initialize",
        "notifications/initialized",
        "tools/list",
        "tools/call",
      ]);
      expect(mcp.authorizations.every((value) =>
        value === `Bearer ${MAGPIE_GATEWAY_KEY}`
      )).toBe(true);
      expect(local.state.callCount).toBe(3);
      expect(cloud.state.callCount).toBe(0);
    } finally {
      await host.close();
    }
    expect(mcp.requests.at(-1)).toBe("DELETE");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
