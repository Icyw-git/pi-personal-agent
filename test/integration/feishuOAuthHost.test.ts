import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/compat";
import { afterEach, expect, it } from "vitest";
import { restoreFeishuReadOnly, type FeishuOAuthSession } from "../../src/adapters/feishu/feishuOAuth.js";
import type { AppError } from "../../src/contracts/errors.js";
import { MOBILE_CSRF_HEADER } from "../../src/contracts/mobileHttp.js";
import {
  createPersonalAgentHost,
  type PersonalAgentHostOptions,
} from "../../src/entries/personalAgentHost.js";
import { SystemClock } from "../../src/infrastructure/systemClock.js";
import { NullSafeLogger } from "../../src/ports/logger.js";

const ROOTS: string[] = [];
const ORIGIN = "https://workbench.example.test:8443";
const PEER = {
  node_id: "PERSONAL-AGENT-PHONE",
  user_id: "7201",
};

afterEach(() => {
  for (const value of ROOTS.splice(0)) {
    rmSync(value, { recursive: true, force: true });
  }
});

function root(): string {
  const value = mkdtempSync(join(tmpdir(), "pi-feishu-oauth-host-"));
  ROOTS.push(value);
  return value;
}

function oauthSession(accountId: string): FeishuOAuthSession {
  return {
    account_id: accountId,
    granted_scopes: ["offline_access"],
    expires_at: "2026-11-24T02:00:00.000Z",
    accessToken: async () => "synthetic-oauth-access",
    refresh: async () => undefined,
    revoke: async () => true,
  };
}

async function fixture(dir: string): Promise<{
  readonly config: unknown;
  readonly options: PersonalAgentHostOptions;
  readonly local: ReturnType<typeof fauxProvider>;
}> {
  const publicRuntime = await ModelRuntime.create({
    authPath: join(dir, "public-auth.json"),
    modelsPath: null,
    refreshOnCreate: false,
  });
  const privateRuntime = await ModelRuntime.create({
    authPath: join(dir, "private-auth.json"),
    modelsPath: null,
    refreshOnCreate: false,
  });
  publicRuntime.registerNativeProvider(fauxProvider({
    api: "faux-cloud",
    provider: "personal-cloud",
    models: [{ id: "personal-cloud-model" }],
  }).provider);
  const local = fauxProvider({
    api: "faux-local",
    provider: "personal-local",
    models: [{ id: "personal-local-model" }],
  });
  privateRuntime.registerNativeProvider(local.provider);
  return {
    local,
    config: {
      data_root: join(dir, "data"),
      mobile: {
        origin: ORIGIN,
        rp_id: "workbench.example.test",
        bind_host: "100.70.1.10",
        port: 8443,
        cert_path: join(dir, "cert.pem"),
        key_path: join(dir, "key.pem"),
      },
      tailscale: {
        executable: join(dir, "tailscale.exe"),
        peer: PEER,
        device_label: "Huawei phone",
      },
      pi: {
        public: {
          profile_id: "personal-public",
          provider: "personal-cloud",
          model: "personal-cloud-model",
          cwd: join(dir, "public-cwd"),
          agent_dir: join(dir, "public-agent"),
          session_dir: join(dir, "public-sessions"),
          auth_path: join(dir, "public-auth.json"),
          models_path: null,
          tool_profile: "chat-only",
        },
        private: {
          profile_id: "personal-private",
          provider: "personal-local",
          model: "personal-local-model",
          cwd: join(dir, "private-cwd"),
          agent_dir: join(dir, "private-agent"),
          auth_path: join(dir, "private-auth.json"),
          models_path: null,
        },
      },
    },
    options: {
      clock: new SystemClock(),
      logger: new NullSafeLogger(),
      runtimes: { public: publicRuntime, private: privateRuntime },
    },
  };
}

it("uses one OAuth session for read and write connectors", async () => {
  const dir = root();
  const { config, options: base } = await fixture(dir);
  const paths: string[] = [];
  const host = await createPersonalAgentHost(config, {
    ...base,
    feishu: {
      expected_account_id: "ou_synthetic_oauth_user",
      oauth: oauthSession("ou_synthetic_oauth_user"),
      message_reply: true,
      fetchImpl: async (input, init) => {
        const url = new URL(input);
        paths.push(url.pathname);
        expect(new Headers(init?.headers).get("authorization")).toBe(
          "Bearer synthetic-oauth-access",
        );
        if (url.pathname === "/open-apis/authen/v1/user_info") {
          return Response.json({
            code: 0,
            data: {
              open_id: "ou_synthetic_oauth_user",
              name: "合成 OAuth 用户",
            },
          });
        }
        if (url.pathname === "/open-apis/im/v1/chats") {
          return Response.json({
            code: 0,
            data: { items: [], has_more: false },
          });
        }
        return Response.json({ error: "unexpected" }, { status: 500 });
      },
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
    const cookie = login.headers.get("set-cookie")?.split(";", 1)[0];
    if (cookie === undefined) throw new Error("missing session");
    const response = await host.handle(
      new Request(`${ORIGIN}/mobile/conversations/available`, {
        headers: { cookie },
      }),
      PEER,
    );
    expect(response.status).toBe(200);
    expect(paths).toEqual([
      "/open-apis/authen/v1/user_info",
      "/open-apis/im/v1/chats",
    ]);
  } finally {
    await host.close();
  }
});

it("reports known Feishu authorization loss through Pi without probing the platform", async () => {
  const { config, options, local } = await fixture(root());
  const accountId = "ou_synthetic_capability_user";
  const clientId = "cli_synthetic_capability_app";
  const scopes = ["offline_access", "im:message:readonly"] as const;
  const hits: string[] = [];
  let invalidations = 0;
  const oauth = await restoreFeishuReadOnly({
    client_id: clientId, client_secret: "synthetic-secret-canary",
    expected_account_id: accountId, scopes,
  }, {
    client_id: clientId, account_id: accountId, granted_scopes: scopes,
    access_token: "synthetic-access-canary", refresh_token: "synthetic-refresh-canary",
    expires_at: "2026-11-24T00:10:00.000Z", refresh_token_expires_at: "2026-11-24T00:20:00.000Z",
  }, {
    nowMs: () => Date.parse("2026-11-24T00:11:00.000Z"),
    fetchImpl: async (input) => {
      hits.push(new URL(input).pathname);
      return Response.json({ code: 20050, error: "server_error" }, { status: 500 });
    },
    onTokenInvalid: () => { invalidations += 1; },
  });
  const host = await createPersonalAgentHost(config, {
    ...options,
    feishu: {
      expected_account_id: accountId, oauth, message_reply: true,
      fetchImpl: async (input) => {
        hits.push(new URL(input).pathname);
        throw new Error("unexpected Feishu resource request");
      },
    },
  });
  try {
    const login = await host.handle(new Request(`${ORIGIN}/mobile/tailscale/session`, {
      method: "POST", headers: { origin: ORIGIN },
    }), PEER);
    const cookie = login.headers.get("set-cookie")?.split(";", 1)[0];
    if (cookie === undefined) throw new Error("missing session");
    const read = (path: string) => host.handle(new Request(`${ORIGIN}${path}`, { headers: { cookie } }), PEER);

    const ask = async (): Promise<string> => {
      let result = "";
      local.setResponses([
        fauxAssistantMessage([fauxToolCall("get_personal_agent_capabilities", { include_unavailable: true })], { stopReason: "toolUse" }),
        (context) => {
          const text = context.messages.findLast((message) => message.role === "toolResult")?.content[0];
          if (text?.type === "text") result = text.text;
          return fauxAssistantMessage("已核对飞书能力。");
        },
      ]);
      const form = await (await read("/mobile/agent/page")).text();
      const requestId = form.match(/id="pi-agent-request-id" type="hidden" value="([^"]+)"/u)?.[1];
      const csrf = form.match(/name="pi-csrf" content="([^"]+)"/u)?.[1];
      if (requestId === undefined || csrf === undefined) throw new Error("missing agent form metadata");
      const submitted = await host.handle(new Request(`${ORIGIN}/mobile/agent`, {
        method: "POST",
        headers: { cookie, origin: ORIGIN, "content-type": "application/json", [MOBILE_CSRF_HEADER]: csrf },
        body: JSON.stringify({ request_id: requestId, input: "飞书群聊和文档可以用吗？" }),
      }), PEER);
      expect(submitted.status).toBe(200);
      await expect.poll(async () => (await read(`/mobile/agent/${requestId}`)).json()).toMatchObject({
        request: { state: "settled", response: "已核对飞书能力。" },
      });
      return result;
    };

    const listed = ["feishu_group_read", "feishu_document_read", "feishu_message_reply"];
    expect(JSON.parse(await ask())).toMatchObject({
      live_probe: false,
      capabilities: expect.arrayContaining(listed.map((id) => expect.objectContaining({ id, status: "available" }))),
    });
    expect(hits).toEqual([]);

    const failed = await read("/mobile/conversations/available");
    expect(failed.status).toBe(401);
    expect(await failed.json()).toMatchObject({ error: { code: "reauth_required" } });
    const after = await ask();
    expect(JSON.parse(after)).toMatchObject({
      live_probe: false,
      capabilities: expect.arrayContaining([
        ...listed.map((id) => expect.objectContaining({ id, status: "disabled", detail: expect.stringContaining("重新授权") })),
        expect.objectContaining({ id: "feishu_message_send", status: "not_configured" }),
        expect.objectContaining({ id: "private_conversation", status: "available" }),
      ]),
    });
    expect(after).not.toMatch(/synthetic-|oauth\/v3|open\.feishu/iu);
    expect((await read("/mobile/conversations/available")).status).toBe(401);
    expect(hits).toEqual(["/oauth/v3/token"]);
    expect(invalidations).toBe(1);
  } finally {
    await host.close();
  }
});

it("rejects ambiguous token sources and a mismatched OAuth subject", async () => {
  const dir = root();
  const { config, options: base } = await fixture(dir);
  await expect(
    createPersonalAgentHost(config, {
      ...base,
      feishu: {
        expected_account_id: "ou_synthetic_oauth_user",
        access_token: () => "synthetic-token",
        oauth: oauthSession("ou_synthetic_oauth_user"),
      },
    }),
  ).rejects.toMatchObject({
    code: "invalid_request",
  } satisfies Partial<AppError>);
  await expect(
    createPersonalAgentHost(config, {
      ...base,
      feishu: {
        expected_account_id: "ou_synthetic_oauth_user",
        oauth: oauthSession("ou_synthetic_other"),
      },
    }),
  ).rejects.toMatchObject({
    code: "account_subject_mismatch",
  } satisfies Partial<AppError>);
});
