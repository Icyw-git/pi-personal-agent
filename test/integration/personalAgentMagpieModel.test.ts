import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import type { LaneRuntimeEvent } from "../../src/ports/laneRunner.js";

it("streams an explicitly public Pi model through a Magpie-shaped gateway", async () => {
  const root = mkdtempSync(join(tmpdir(), "pi-agent-magpie-model-"));
  const dailyPi = join(root, "daily-pi");
  const modelsPath = join(root, "public-models.json");
  const magpiePublicDir = join(root, "managed-public");
  const settingsPath = join(magpiePublicDir, "settings.json");
  const managedModelsPath = join(magpiePublicDir, "models.json");
  const dailySettingsPath = join(dailyPi, "settings.json");
  const dailySettings = '{"defaultProvider":"desktop-only","defaultModel":"desktop-model"}';
  const identity = "magpie-personal-agent-public";
  const routeA = "synthetic/route-a";
  const routeB = "synthetic/route-b";
  const encoder = new TextEncoder();
  const requests: Request[] = [];
  const streams: ReadableStreamDefaultController<Uint8Array>[] = [];

  function chunk(index: number, model: string, data: object): void {
    streams[index]!.enqueue(encoder.encode(`data: ${JSON.stringify({
      id: `completion-${index}`, object: "chat.completion.chunk", created: 1, model, ...data,
    })}\n\n`));
  }

  function complete(index: number, model: string): void {
    chunk(index, model, { choices: [{ index: 0, delta: {}, finish_reason: "stop" }] });
    chunk(index, model, { choices: [], usage: { prompt_tokens: 23, completion_tokens: 5, total_tokens: 28 } });
    streams[index]!.enqueue(encoder.encode("data: [DONE]\n\n"));
    streams[index]!.close();
  }

  try {
    mkdirSync(dailyPi);
    mkdirSync(magpiePublicDir);
    writeFileSync(dailySettingsPath, dailySettings);
    vi.stubEnv("PI_CODING_AGENT_DIR", dailyPi);
    vi.stubGlobal("fetch", vi.fn(async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const request = new Request(input, init);
      requests.push(request);
      if (request.url !== "http://127.0.0.1:3425/v1/chat/completions") {
        throw new Error("request escaped the synthetic gateway");
      }
      const response = new ReadableStream<Uint8Array>({ start: (controller) => { streams.push(controller); } });
      return new Response(response, { headers: { "content-type": "text/event-stream" } });
    }));
    const { parsePersonalAgentHostConfig } = await import("../../src/contracts/personalAgentHost.js");
    const { runPublicChat } = await import("../../src/entries/personalAgentHost.js");
    const pluginUrl = new URL("../../integrations/magpie/personal-agent.agent.mjs", import.meta.url).href;
    const plugin = await import(pluginUrl) as {
      agent: { id: string; config: string; startup: { model: string; keys: { defaultProvider: string } }; library: { mcp: string; skills: string } };
      connect(input: { gateway: { v1: string }; model: { id: string; name: string; efforts?: string[] } }): Record<string, unknown>;
    };
    expect(plugin.agent.id).toBe("personal-agent");
    expect([plugin.agent.config, plugin.agent.library.mcp, plugin.agent.library.skills]).toEqual([
      "~/.config/pi-personal-agent/magpie/public/models.json",
      "~/.config/pi-personal-agent/magpie/public/mcp.json",
      "~/.config/pi-personal-agent/magpie/public/skills",
    ]);
    expect(() => plugin.connect({ gateway: { v1: "https://gateway.example.test/v1" }, model: { id: routeB, name: "B" } })).toThrow();
    expect(plugin.connect({
      gateway: { v1: "http://127.0.0.1:3425/v1" },
      model: { id: routeB, name: "B", efforts: ["off", "low", "high"] },
    })).toMatchObject({
      "providers.magpie-personal-agent": {
        models: [{
          reasoning: true,
          thinkingLevelMap: {
            off: "off",
            minimal: null,
            low: "low",
            medium: null,
            high: "high",
            xhigh: null,
            max: null,
          },
        }],
      },
    });
    expect(plugin.connect({
      gateway: { v1: "http://127.0.0.1:3425/v1" },
      model: { id: routeB, name: "B", efforts: [] },
    })).toMatchObject({
      "providers.magpie-personal-agent": {
        models: [{ reasoning: false }],
      },
    });
    expect(plugin.connect({
      gateway: { v1: "http://127.0.0.1:3425/v1" },
      model: { id: routeB, name: "B", efforts: ["off"] },
    })).toMatchObject({
      "providers.magpie-personal-agent": {
        models: [{
          reasoning: false,
          thinkingLevelMap: {
            off: "off",
            low: null,
          },
        }],
      },
    });
    expect(plugin.connect({
      gateway: { v1: "http://127.0.0.1:3425/v1" },
      model: { id: routeB, name: "B", efforts: ["low", "high"] },
    })).toMatchObject({
      "providers.magpie-personal-agent": {
        models: [{
          reasoning: true,
          thinkingLevelMap: {
            low: "low",
            high: "high",
          },
        }],
      },
    });
    const privateModelsPath = join(root, "unopened-private-models.json");
    const profile = {
      profile_id: "magpie-public", provider: "magpie", model: routeA,
      thinking_level: "low",
      cwd: join(root, "public"), agent_dir: join(root, "public-agent"),
      auth_path: join(root, "public-auth.json"), models_path: modelsPath,
    };
    const privateProfile = {
      profile_id: "private", provider: "magpie", model: routeA,
      cwd: join(root, "private"), agent_dir: join(root, "private-agent"),
      auth_path: join(root, "private-auth.json"), models_path: privateModelsPath,
    };
    writeFileSync(privateModelsPath, "unreadable synthetic private definition");
    const config = parsePersonalAgentHostConfig({
      data_root: join(root, "private-data"),
      mobile: { origin: "https://workbench.example.test:8443", rp_id: "workbench.example.test", bind_host: "100.70.1.10", port: 8443, cert_path: join(root, "unused-cert.pem"), key_path: join(root, "unused-key.pem") },
      tailscale: { executable: join(root, "unused-tailscale.exe"), peer: { node_id: "UNUSED-PHONE", user_id: "1" } },
      pi: {
        public: { ...profile, session_dir: join(root, "public-sessions"), magpie_config_dir: magpiePublicDir },
        private: privateProfile,
      },
    });
    const directModels = { magpie: {
      baseUrl: "http://127.0.0.1:3425/v1", api: "openai-completions", apiKey: identity,
      models: [{ id: routeA }, { id: routeB }],
    } };
    const directSettings = JSON.stringify({ unrelated_setting: "preserved" });
    writeFileSync(modelsPath, JSON.stringify({ providers: directModels }));
    writeFileSync(settingsPath, directSettings);

    const events: LaneRuntimeEvent[] = [];
    const first = runPublicChat(config, "合成公开样本 A", { onEvent: (event) => events.push(event) });
    await vi.waitFor(() => expect(streams).toHaveLength(1));
    chunk(0, routeA, { choices: [{ index: 0, delta: { role: "assistant", content: "公开" }, finish_reason: null }] });
    await vi.waitFor(() => expect(events).toContainEqual({ type: "delta", delta: "公开" }));
    expect(events).not.toContainEqual(expect.objectContaining({ type: "usage" }));
    chunk(0, routeA, { choices: [{ index: 0, delta: { content: "答复" }, finish_reason: null }] });
    complete(0, routeA);
    const firstResult = await first;
    expect(firstResult.text).toBe("公开答复");
    expect(events.at(-1)).toEqual({ type: "usage", usage: { input_tokens: 23, output_tokens: 5, total_tokens: 28 } });
    const startup = plugin.agent.startup;
    const providerPatch = plugin.connect({
      gateway: { v1: "http://127.0.0.1:3425/v1" },
      model: { id: routeB, name: "B", efforts: ["low", "high"] },
    });
    const pluginProvider = startup.keys.defaultProvider;
    writeFileSync(managedModelsPath, JSON.stringify({ providers: { [pluginProvider]: providerPatch[`providers.${pluginProvider}`] } }));
    writeFileSync(settingsPath, JSON.stringify({ ...JSON.parse(directSettings), ...startup.keys, [startup.model]: routeB }));
    const next = runPublicChat(config, "合成公开样本 B");
    await vi.waitFor(() => expect(streams).toHaveLength(2));
    chunk(1, routeB, { choices: [{ index: 0, delta: { role: "assistant", content: "新线路" }, finish_reason: null }] });
    complete(1, routeB);
    const nextResult = await next;
    expect(nextResult.text).toBe("新线路");
    expect(nextResult.session_id).not.toBe(firstResult.session_id);

    const interruptedEvents: LaneRuntimeEvent[] = [];
    const interrupted = runPublicChat(config, "模拟网关断开", { onEvent: (event) => interruptedEvents.push(event) });
    const failure = expect(interrupted).rejects.toMatchObject({ code: "internal_error" });
    await vi.waitFor(() => expect(streams).toHaveLength(3));
    chunk(2, routeB, { choices: [{ index: 0, delta: { role: "assistant", content: "临时片段" }, finish_reason: null }] });
    await vi.waitFor(() => expect(interruptedEvents).toContainEqual({ type: "delta", delta: "临时片段" }));
    streams[2]!.error(new Error("synthetic disconnect"));
    await failure;

    writeFileSync(settingsPath, JSON.stringify({ defaultProvider: pluginProvider }));
    await expect(runPublicChat(config, "不完整切换")).rejects.toMatchObject({ code: "model_config_invalid" });
    expect(requests).toHaveLength(3);
    writeFileSync(settingsPath, directSettings);
    writeFileSync(modelsPath, JSON.stringify({ providers: directModels }));
    const disconnected = runPublicChat(config, "恢复原线路");
    await vi.waitFor(() => expect(streams).toHaveLength(4));
    chunk(3, routeA, { choices: [{ index: 0, delta: { role: "assistant", content: "原线路" }, finish_reason: null }] });
    complete(3, routeA);
    expect((await disconnected).text).toBe("原线路");

    expect(requests).toHaveLength(4);
    for (const [index, request] of requests.entries()) {
      const pluginActive = index === 1 || index === 2;
      expect(request.method).toBe("POST");
      expect(request.headers.get("authorization")).toBe(`Bearer ${pluginActive ? "magpie-personal-agent" : identity}`);
      const body: unknown = await request.json();
      expect(body).toMatchObject({ model: pluginActive ? routeB : routeA, stream: true, stream_options: { include_usage: true } });
      expect(JSON.stringify(body)).not.toMatch(/desktop-only|unreadable synthetic private definition|magpie-personal-agent-public/u);
      if (index > 0) expect(JSON.stringify(body)).not.toContain("合成公开样本 A");
    }
    expect(existsSync(config.data_root)).toBe(false);
    expect(existsSync(config.pi.private.agent_dir)).toBe(false);
    expect(readFileSync(dailySettingsPath, "utf8")).toBe(dailySettings);
    expect(readFileSync(managedModelsPath, "utf8")).not.toContain(identity);
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  }
});
