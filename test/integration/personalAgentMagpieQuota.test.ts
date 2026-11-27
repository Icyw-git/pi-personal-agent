import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { fauxProvider } from "@earendil-works/pi-ai/compat";
import { expect, it, vi } from "vitest";
import { MOBILE_CSRF_HEADER } from "../../src/contracts/mobileHttp.js";
import { createPersonalAgentHost } from "../../src/entries/personalAgentHost.js";
import { NullSafeLogger } from "../../src/ports/logger.js";
import { FixedClock } from "../support/harness.js";

it("refreshes one configured Magpie quota snapshot without opening the network", async () => {
  const root = mkdtempSync(join(tmpdir(), "pi-agent-magpie-quota-"));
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
    const publicFaux = fauxProvider({
      api: "faux-cloud",
      provider: "public-route",
      models: [{ id: "public-model" }],
    });
    publicRuntime.registerNativeProvider(publicFaux.provider);
    const privateFaux = fauxProvider({
      api: "faux-local",
      provider: "local-route",
      models: [{ id: "local-model" }],
    });
    privateRuntime.registerNativeProvider(privateFaux.provider);
    const clock = new FixedClock("2026-11-24T10:00:00.000Z");
    let quotaReadAt = "2026-11-24T09:59:00.000Z";
    let remainingQuota = 19;
    const quotaFetch = vi.fn(async () => Response.json({
      object: "list",
      data: [{
        provider: "gateway-vendor",
        readAt: quotaReadAt,
        windows: [{ remaining: remainingQuota, used: 100 - remainingQuota }],
      }],
    }));
    const host = await createPersonalAgentHost({
      data_root: join(root, "data"),
      mobile: {
        origin: "https://workbench.example.test:8443",
        rp_id: "workbench.example.test",
        bind_host: "100.70.1.10",
        port: 8443,
        cert_path: join(root, "cert.pem"),
        key_path: join(root, "key.pem"),
      },
      tailscale: {
        executable: join(root, "tailscale.exe"),
        peer: { node_id: "MAGPIE-QUOTA-PHONE", user_id: "1" },
      },
      public_quota: {
        gateway_origin: "http://127.0.0.1:3425",
        provider: "gateway-vendor",
        token_env: "SYNTHETIC_MAGPIE_QUOTA_KEY",
      },
      pi: {
        public: {
          profile_id: "public",
          provider: "public-route",
          model: "public-model",
          cwd: join(root, "public"),
          agent_dir: join(root, "public-agent"),
          session_dir: join(root, "public-sessions"),
          auth_path: join(root, "unused-public-auth.json"),
          models_path: null,
        },
        private: {
          profile_id: "private",
          provider: "local-route",
          model: "local-model",
          cwd: join(root, "private"),
          agent_dir: join(root, "private-agent"),
          auth_path: join(root, "unused-private-auth.json"),
          models_path: null,
        },
      },
    }, {
      clock,
      logger: new NullSafeLogger(),
      runtimes: { public: publicRuntime, private: privateRuntime },
      publicQuotaFetch: quotaFetch as unknown as typeof fetch,
      readEnvironment: (name) =>
        name === "SYNTHETIC_MAGPIE_QUOTA_KEY" ? "synthetic-key" : undefined,
    });
    try {
      expect(quotaFetch).toHaveBeenCalledTimes(1);
      const [url, init] = quotaFetch.mock.calls[0] as unknown as [
        string,
        RequestInit,
      ];
      expect(url).toBe(
        "http://127.0.0.1:3425/v1/magpie/quotas?kept=1",
      );
      expect((init.headers as Headers).get("authorization")).toBe(
        "Bearer synthetic-key",
      );
      const login = await host.handle(
        new Request("https://workbench.example.test:8443/mobile/tailscale/session", {
          method: "POST",
          headers: { origin: "https://workbench.example.test:8443" },
        }),
        { node_id: "MAGPIE-QUOTA-PHONE", user_id: "1" },
      );
      expect(login.status).toBe(200);
      const cookie = login.headers.get("set-cookie")?.split(";", 1)[0];
      if (cookie === undefined) throw new Error("missing mobile session cookie");

      const catalogResponse = await host.handle(
        new Request(
          "https://workbench.example.test:8443/mobile/agent/public-models",
          { headers: { cookie } },
        ),
        { node_id: "MAGPIE-QUOTA-PHONE", user_id: "1" },
      );
      expect(catalogResponse.status).toBe(200);
      const catalog = await catalogResponse.json() as {
        catalog: {
          models: Array<{
            label: string;
            quota?: { status: string };
          }>;
          config_revision: string;
          private_tools: string;
          private_data: string;
        };
      };
      expect(catalog.catalog).toMatchObject({
        private_tools: "none",
        private_data: "none",
        models: [{
          label: "公开模型",
          quota: { status: "limited", updated_at: "2026-11-24T09:59:00.000Z" },
        }],
      });
      const serialized = JSON.stringify(catalog);
      expect(serialized).not.toContain("public-route");
      expect(serialized).not.toContain("gateway-vendor");
      expect(serialized).not.toContain("public-model");
      expect(serialized).not.toContain("synthetic-key");

      const origin = "https://workbench.example.test:8443";
      const peer = { node_id: "MAGPIE-QUOTA-PHONE", user_id: "1" };
      const legacyPage = await host.handle(new Request(
        `${origin}/mobile/public-chat/page?conversation_id=synthetic-previous-session`,
        { headers: { cookie } },
      ), peer);
      expect(legacyPage.status).toBe(303);
      expect(legacyPage.headers.get("location")).toBe("/mobile/agent/page");

      const compose = await host.handle(new Request(`${origin}/mobile/agent/page`, {
        headers: { cookie },
      }), peer);
      expect(compose.status).toBe(200);
      const html = await compose.text();
      expect(html).not.toMatch(/公开对话|私密对话|对话模式|public_default/u);
      expect(html).toContain("Magpie 公开线路");
      expect(html).toContain("额度有限");
      expect(html).toContain("1 分钟前");
      expect(html).not.toMatch(/gateway-vendor|synthetic-key/u);
      const modelRevision = html.match(/name="pi-model-config-revision" content="([^"]+)"/u)?.[1];
      const csrf = html.match(/name="pi-csrf" content="([^"]+)"/u)?.[1];
      if (csrf === undefined) throw new Error("missing mobile CSRF token");

      const models = async () => host.handle(new Request(`${origin}/mobile/agent/models`, { headers: { cookie } }), peer);
      expect(await (await models()).json()).toMatchObject({
        config_revision: modelRevision, settings_html: expect.stringContaining("额度有限"),
      });
      expect(quotaFetch).toHaveBeenCalledTimes(1);
      clock.advanceMs(60_000);
      quotaReadAt = clock.now();
      remainingQuota = 70;
      await host.runProactiveCycle();
      expect(await (await models()).json()).toMatchObject({
        config_revision: modelRevision, settings_html: expect.stringContaining("额度充足"),
      });
      expect(quotaFetch).toHaveBeenCalledTimes(2);

      const retired = await host.handle(new Request(`${origin}/mobile/public-chat`, {
        method: "POST",
        headers: {
          cookie, origin, "content-type": "application/json", [MOBILE_CSRF_HEADER]: csrf,
        },
        body: JSON.stringify({
          request_id: "request_synthetic_legacy",
          model_config_revision: catalog.catalog.config_revision,
          model_id: "public_default",
          thinking_level: "off",
          input: "SYNTHETIC-MIXED-CONVERSATION-CANARY",
        }),
      }), peer);
      expect(retired.status).toBe(404);
      expect(publicFaux.state.callCount).toBe(0);
      expect(privateFaux.state.callCount).toBe(0);
    } finally {
      await host.close();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
