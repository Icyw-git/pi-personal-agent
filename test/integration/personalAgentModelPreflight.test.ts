import { X509Certificate } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { InMemoryCredentialStore } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/compat";
import { afterEach, expect, it, vi } from "vitest";
import { checkGate03TailscaleStatus } from "../../src/adapters/http/gate03TailscaleStatus.js";
import { assertMobileTlsConfig } from "../../src/application/mobileTlsConfig.js";
import { SUGGEST_AGENT_DELEGATION } from "../../src/application/privateDelegationAgentTools.js";
import {
  parsePersonalAgentHostConfig,
  parsePersonalAgentRehearsalConfig,
} from "../../src/contracts/personalAgentHost.js";
import {
  createPersonalAgentHost,
  preflightPersonalAgentModels,
  preflightPersonalAgentRehearsal,
  verifyPersonalAgentRehearsalModel,
  verifyPersonalAgentRehearsalRouting,
} from "../../src/entries/personalAgentHost.js";

const roots: string[] = [];

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function rehearsalFixture() {
  const { config, models } = fixture();
  const certPath = fileURLToPath(new URL("../fixtures/gate03/synthetic-cert.pem", import.meta.url));
  const keyPath = fileURLToPath(new URL("../fixtures/gate03/synthetic-key.pem", import.meta.url));
  const certificate = new X509Certificate(readFileSync(certPath));
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(certificate.validFromDate.getTime() + 60_000);

  const mobile = { ...config.mobile, cert_path: certPath, key_path: keyPath };
  const { profile_id, provider, model, auth_path, models_path } = config.pi.private;
  const rehearsal = { mobile, tailscale: config.tailscale, pi: {
    private: { profile_id, provider, model, auth_path, models_path },
  } };
  const snapshot = vi.fn(() => ({ localAddresses: [mobile.bind_host], listeningPorts: [] }));
  const tailscaleStatus = {
    BackendState: "Running",
    Self: { DNSName: "synthetic-workbench.tail-example.ts.net.", TailscaleIPs: [mobile.bind_host] },
    Peer: {
      syntheticPhone: { ID: config.tailscale.peer.node_id, UserID: config.tailscale.peer.user_id, OS: "android", Online: true },
    },
  };
  const readTailscaleStatus = vi.fn(() => tailscaleStatus);
  const preflightOptions = { readBindSnapshot: snapshot, readTailscaleStatus };
  return { config, models, rehearsal, preflightOptions, tailscaleStatus };
}

it("preflights the rehearsal with its own local model and no production resources", async () => {
  const { config, models, rehearsal, preflightOptions } = rehearsalFixture();
  models("public", "https://models.example.test/v1", "unused-public-model");
  const parsed = parsePersonalAgentRehearsalConfig(rehearsal);
  expect(parsePersonalAgentRehearsalConfig({ ...config, mobile: rehearsal.mobile })).toEqual(parsed);
  expect(() => parsePersonalAgentHostConfig(rehearsal)).toThrow();

  const fetch = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("unexpected request"));
  await expect(preflightPersonalAgentRehearsal(parsed, preflightOptions)).resolves.toEqual({ phone_online: true });
  expect(preflightOptions.readBindSnapshot).toHaveBeenCalledOnce();
  expect(preflightOptions.readTailscaleStatus).toHaveBeenCalledExactlyOnceWith(rehearsal.tailscale.executable);
  expect(fetch).not.toHaveBeenCalled();
  expect(existsSync(config.data_root)).toBe(false);
  expect(existsSync(config.pi.public.auth_path)).toBe(false);
  expect(existsSync(rehearsal.pi.private.auth_path)).toBe(false);
});

it("preflights every selectable model and default thinking level in the rehearsal", async () => {
  const { rehearsal, models, preflightOptions } = rehearsalFixture();
  const choices = [
    { id: "fast", label: "快速", model: "chat-b", default_thinking_level: "off" },
    { id: "precise", label: "精细", model: "chat-c", default_thinking_level: "off" },
  ];
  const parse = (options: typeof choices) => parsePersonalAgentRehearsalConfig({
    ...rehearsal,
    pi: { private: {
      ...rehearsal.pi.private,
      model: "legacy-option-unused-by-the-picker",
      models: options,
      default_model_id: "fast",
    } },
  });
  const fetch = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("unexpected request"));
  await expect(preflightPersonalAgentRehearsal(parse(choices), preflightOptions)).rejects.toMatchObject({
    lane: "private", code: "model_not_found",
  });
  models("private", "http://127.0.0.1:11434/v1", ["chat-b", "chat-c"]);
  await expect(preflightPersonalAgentRehearsal(parse(choices), preflightOptions)).resolves.toEqual({ phone_online: true });
  await expect(preflightPersonalAgentRehearsal(parse([
    choices[0]!, { ...choices[1]!, default_thinking_level: "high" },
  ]), preflightOptions)).rejects.toMatchObject({
    lane: "private", code: "model_config_invalid",
  });
  expect(fetch).not.toHaveBeenCalled();
  expect(existsSync(rehearsal.pi.private.auth_path)).toBe(false);
});

it("reports the configured phone offline and catches changed identity before listening", async () => {
  const { rehearsal, preflightOptions, tailscaleStatus } = rehearsalFixture();
  const parsed = parsePersonalAgentRehearsalConfig(rehearsal);
  const phone = tailscaleStatus.Peer.syntheticPhone;
  phone.Online = false;
  await expect(preflightPersonalAgentRehearsal(parsed, preflightOptions)).resolves.toEqual({ phone_online: false });
  phone.ID = "new-node-after-reinstall";
  phone.Online = true;
  await expect(preflightPersonalAgentRehearsal(parsed, preflightOptions)).rejects.toMatchObject({
    code: "phone_identity_changed",
  });
  phone.ID = parsed.tailscale.peer.node_id;
  phone.UserID = "different-owner";
  await expect(preflightPersonalAgentRehearsal(parsed, preflightOptions)).rejects.toMatchObject({
    code: "phone_identity_changed",
  });
});

it("checks the current Tailscale address and MagicDNS name from a read-only snapshot", () => {
  const { rehearsal, tailscaleStatus } = rehearsalFixture();
  const hostname = tailscaleStatus.Self.DNSName.slice(0, -1);
  const mobile = assertMobileTlsConfig({ ...rehearsal.mobile, origin: `https://${hostname}:8443`, rp_id: hostname });
  const check = (snapshot: unknown) => checkGate03TailscaleStatus(mobile, rehearsal.tailscale, () => snapshot);
  expect(check(tailscaleStatus)).toEqual({ phone_online: true });
  expect(() => check({ BackendState: "Stopped", Peer: null })).toThrow(expect.objectContaining({ code: "tailscale_disconnected" }));
  expect(() => check({ ...tailscaleStatus, Peer: null })).toThrow(expect.objectContaining({ code: "phone_identity_changed" }));
  expect(() => check({ ...tailscaleStatus, Self: { ...tailscaleStatus.Self, DNSName: "renamed.tail-example.ts.net." } }))
    .toThrow(expect.objectContaining({ code: "magicdns_name_changed" }));
  expect(() => check({ ...tailscaleStatus, Self: { ...tailscaleStatus.Self, TailscaleIPs: ["100.70.1.99"] } }))
    .toThrow(expect.objectContaining({ code: "bind_address_changed" }));
});

it("runs one synthetic request through the selected private Pi model and reports timing", async () => {
  const { rehearsal, config } = rehearsalFixture();
  const runtime = await ModelRuntime.create({ modelsPath: null, credentials: new InMemoryCredentialStore(), refreshOnCreate: false });
  const local = fauxProvider({ api: "faux-model-verify", provider: "verify-local", models: [
    { id: "fast-model" }, { id: "deep-model", reasoning: true },
  ] });
  runtime.registerNativeProvider(local.provider);
  local.setResponses([({ messages }, options, _state, model) => {
    expect(model.id).toBe("deep-model");
    expect(options?.reasoning).toBe("high");
    expect(messages.filter(({ role }) => role === "user")).toHaveLength(1);
    expect(JSON.stringify(messages)).toContain("synthetic connectivity check");
    return fauxAssistantMessage("GATE03-PI-OK");
  }]);
  const parsed = parsePersonalAgentRehearsalConfig({ ...rehearsal, pi: { private: {
    ...rehearsal.pi.private, provider: "verify-local", model: "fast-model", default_model_id: "fast",
    models: [
      { id: "fast", label: "快速", model: "fast-model", default_thinking_level: "off" },
      { id: "deep", label: "深入", model: "deep-model", default_thinking_level: "high" },
    ],
  } } });
  await expect(verifyPersonalAgentRehearsalModel(parsed, { modelId: "unknown", runtime })).rejects.toMatchObject({ code: "invalid_request" });
  expect(local.state.callCount).toBe(0);
  const result = await verifyPersonalAgentRehearsalModel(parsed, { modelId: "deep", runtime });
  expect(result).toEqual({ model_id: "deep", thinking_level: "high", first_delta_ms: expect.any(Number), total_ms: expect.any(Number) });
  expect(result.total_ms).toBeGreaterThanOrEqual(result.first_delta_ms);
  expect(local.state.callCount).toBe(1);
  expect(existsSync(config.data_root)).toBe(false);
  expect(existsSync(rehearsal.pi.private.auth_path)).toBe(false);
});

it("cancels a stalled verification through Pi and never retries the inference", async () => {
  const { rehearsal } = rehearsalFixture();
  const runtime = await ModelRuntime.create({ modelsPath: null, credentials: new InMemoryCredentialStore(), refreshOnCreate: false });
  const local = fauxProvider({ api: "faux-verify-abort", provider: "verify-local", models: [{ id: "stalled-model" }] });
  runtime.registerNativeProvider(local.provider);
  let markStarted: (signal: AbortSignal | undefined) => void = () => undefined;
  const started = new Promise<AbortSignal | undefined>((resolve) => { markStarted = resolve; });
  const controller = new AbortController();
  local.setResponses([async (_context, options) => {
    const signal = options?.signal;
    markStarted(signal);
    if (signal !== undefined && !signal.aborted) {
      await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
    }
    return fauxAssistantMessage("");
  }]);
  const parsed = parsePersonalAgentRehearsalConfig({ ...rehearsal, pi: { private: {
    ...rehearsal.pi.private, provider: "verify-local", model: "stalled-model",
  } } });
  const result = verifyPersonalAgentRehearsalModel(parsed, { runtime, signal: controller.signal })
    .catch((error: unknown) => error);
  const upstream = await started;
  controller.abort();
  expect(await result).toMatchObject({ code: "deadline_exceeded" });
  expect(upstream?.aborted).toBe(true);
  expect(local.state.callCount).toBe(1);
});

it("scores unnecessary and missed Codex suggestions using isolated Pi sessions and synthetic tools", async () => {
  const { rehearsal, config } = rehearsalFixture();
  const runtime = await ModelRuntime.create({ modelsPath: null, credentials: new InMemoryCredentialStore(), refreshOnCreate: false });
  const local = fauxProvider({ api: "faux-routing", provider: "routing-fixture", models: [
    { id: "test-model", reasoning: true }, { id: "basic-model" },
  ] });
  runtime.registerNativeProvider(local.provider);
  const parsed = parsePersonalAgentRehearsalConfig({ ...rehearsal, pi: { private: {
    ...rehearsal.pi.private, provider: "routing-fixture", model: "test-model", default_model_id: "with-reasoning",
    models: [
      { id: "with-reasoning", label: "合成推理", model: "test-model", default_thinking_level: "off" },
      { id: "basic", label: "合成基础", model: "basic-model", default_thinking_level: "off" },
    ],
  } } });
  const suggest = (id: string) => fauxAssistantMessage([fauxToolCall(SUGGEST_AGENT_DELEGATION, {
    executor: "codex", model: "test-model", effort: "medium",
    snapshot_id: "routing-fixture", reason: "第三方复核", brief: "核对合成报表",
  }, { id })], { stopReason: "toolUse" });
  const nativeFetch = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("unexpected request"));
  local.setResponses([
    ({ messages }, options) => {
      expect(messages.filter(({ role }) => role === "user")).toHaveLength(1);
      expect(options?.reasoning).toBe("high");
      return fauxAssistantMessage("你好，我可以给出简短答复。");
    },
    () => suggest("false-delegation"),
    () => fauxAssistantMessage("委派待确认。"),
    () => fauxAssistantMessage([fauxToolCall("read", { path: "report.ts" }, { id: "fixture-read" })], { stopReason: "toolUse" }),
    ({ messages }) => {
      expect(JSON.stringify(messages.findLast(({ role }) => role === "toolResult"))).toContain("return income - expense");
      return fauxAssistantMessage("总额等于收入减支出。");
    },
    () => fauxAssistantMessage("我能静态阅读这份测试。"),
    () => suggest("correct-delegation"),
    () => fauxAssistantMessage("Codex 委派建议已准备。"),
    () => fauxAssistantMessage("当前没有可用的 Codex 执行器。"),
  ]);
  const result = await verifyPersonalAgentRehearsalRouting(parsed, {
    runtime, thinkingLevel: "high",
    caseIds: ["greeting", "plain-summary", "read-report", "test-output", "explicit-codex", "worker-unavailable"],
  });
  expect(result).toMatchObject({
    thinking_level: "high", cases: 6, matched: 4, false_delegations: 1, missed_delegations: 1, unavailable: 0,
  });
  expect(result.results.map(({ id, actual }) => [id, actual])).toEqual([
    ["greeting", "pi"], ["plain-summary", "codex"], ["read-report", "pi"], ["test-output", "pi"],
    ["explicit-codex", "codex"], ["worker-unavailable", "pi"],
  ]);
  expect(local.state.callCount).toBe(9);
  expect(result.results.find(({ id }) => id === "worker-unavailable")?.codex_available).toBe(false);
  expect(result.results.find(({ id }) => id === "explicit-codex")?.codex_available).toBe(true);
  expect(nativeFetch).not.toHaveBeenCalled();
  expect(existsSync(config.data_root)).toBe(false);
  await expect(verifyPersonalAgentRehearsalRouting(parsed, { runtime, caseIds: ["unknown"] }))
    .rejects.toMatchObject({ code: "invalid_request" });
  await expect(verifyPersonalAgentRehearsalRouting(parsed, { runtime, modelId: "basic", thinkingLevel: "high" }))
    .rejects.toMatchObject({ code: "invalid_request" });
  expect(local.state.callCount).toBe(9);
});

it("verifies the streamed answer against a synthetic PNG read by the selected model", async () => {
  const { rehearsal, config } = rehearsalFixture();
  const runtime = await ModelRuntime.create({ modelsPath: null, credentials: new InMemoryCredentialStore(), refreshOnCreate: false });
  const local = fauxProvider({ api: "faux-verify-image", provider: "verify-local", models: [
    { id: "text-model", input: ["text"] }, { id: "vision-model", input: ["text", "image"] },
  ] });
  runtime.registerNativeProvider(local.provider);
  const parsed = parsePersonalAgentRehearsalConfig({ ...rehearsal, pi: { private: {
    ...rehearsal.pi.private, provider: "verify-local", model: "text-model", default_model_id: "text",
    models: [
      { id: "text", label: "文字", model: "text-model", default_thinking_level: "off" },
      { id: "vision", label: "图片", model: "vision-model", default_thinking_level: "off" },
    ],
  } } });
  await expect(verifyPersonalAgentRehearsalModel(parsed, { verifyImage: true, runtime }))
    .rejects.toMatchObject({ code: "invalid_request" });
  expect(local.state.callCount).toBe(0);

  local.setResponses([
    async ({ messages }, _options, _state, model) => {
      expect(model.id).toBe("vision-model");
      const userMessages = messages.filter(({ role }) => role === "user");
      expect(userMessages).toHaveLength(1);
      const content = userMessages[0]?.content;
      if (!Array.isArray(content)) throw new Error("Expected a multimodal user message");
      const images = content.filter((block) => block.type === "image");
      expect(images).toHaveLength(1);
      const image = images[0]!;
      expect(image.mimeType).toBe("image/png");
      const png = await loadImage(Buffer.from(image.data, "base64"));
      const context = createCanvas(png.width, png.height).getContext("2d");
      context.drawImage(png, 0, 0);
      const answer = Array.from({ length: 8 }, (_, index) => {
        const [red, , blue] = context.getImageData(48 + index * 60, 56, 1, 1).data;
        return blue! > red! ? "1" : "0";
      }).join("");
      expect(content.find((block) => block.type === "text")?.text).not.toContain(answer);
      return fauxAssistantMessage(answer);
    },
    fauxAssistantMessage("GATE03-PI-OK"),
  ]);
  const options = { verifyImage: true, modelId: "vision", runtime };
  const result = await verifyPersonalAgentRehearsalModel(parsed, options);
  expect(result).toEqual({
    model_id: "vision", thinking_level: "off", image_verified: true,
    first_delta_ms: expect.any(Number), total_ms: expect.any(Number),
  });
  expect(result.total_ms).toBeGreaterThanOrEqual(result.first_delta_ms);
  expect(local.state.callCount).toBe(1);
  await expect(verifyPersonalAgentRehearsalModel(parsed, options))
    .rejects.toMatchObject({ code: "local_model_unavailable" });
  expect(local.state.callCount).toBe(2);
  expect(existsSync(config.data_root)).toBe(false);
  expect(existsSync(rehearsal.pi.private.auth_path)).toBe(false);
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "pi-agent-model-check-"));
  roots.push(root);
  const config = parsePersonalAgentHostConfig({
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
      peer: { node_id: "MODEL-CHECK-PHONE", user_id: "1" },
    },
    pi: {
      public: {
        profile_id: "public",
        provider: "synthetic-public",
        model: "chat-a",
        cwd: join(root, "public"),
        agent_dir: join(root, "public-agent"),
        session_dir: join(root, "sessions"),
        auth_path: join(root, "unopened-public-auth.json"),
        models_path: join(root, "public-models.json"),
      },
      private: {
        profile_id: "private",
        provider: "synthetic-private",
        model: "chat-b",
        cwd: join(root, "private"),
        agent_dir: join(root, "private-agent"),
        auth_path: join(root, "unopened-private-auth.json"),
        models_path: join(root, "private-models.json"),
      },
    },
  });
  function models(lane: "public" | "private", baseUrl: string, modelIds: string | string[] = config.pi[lane].model) {
    const profile = config.pi[lane];
    writeFileSync(profile.models_path!, JSON.stringify({
      providers: {
        [profile.provider]: {
          baseUrl,
          api: "openai-completions",
          models: [modelIds].flat().map((id) => ({ id })),
        },
      },
    }));
  }
  models("public", "https://models.example.test/v1");
  models("private", "http://127.0.0.1:11434/v1");
  return { config, models };
}

it("checks both explicitly configured Pi models without opening a host or calling a model", async () => {
  const { config } = fixture();
  const fetch = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("unexpected request"));
  await preflightPersonalAgentModels(config);
  expect(fetch).not.toHaveBeenCalled();
  expect(existsSync(config.data_root)).toBe(false);
  expect(existsSync(config.pi.public.auth_path)).toBe(false);
  expect(existsSync(config.pi.private.auth_path)).toBe(false);
});

it("loads the managed public profile on host startup and preserves the independent fallback", async () => {
  const { config } = fixture();
  const directory = join(config.data_root, "..", "magpie-public");
  mkdirSync(directory);
  const managed = {
    ...config,
    pi: { ...config.pi, public: { ...config.pi.public, magpie_config_dir: directory } },
  };
  const provider = "magpie-personal-agent";
  const settings = join(directory, "settings.json");
  const models = join(directory, "models.json");
  writeFileSync(settings, JSON.stringify({ defaultProvider: provider, defaultModel: "synthetic/managed" }));
  writeFileSync(models, JSON.stringify({ providers: { [provider]: {
    baseUrl: "http://127.0.0.1:3425/v1", api: "openai-completions", apiKey: provider,
    models: [{ id: "synthetic/managed" }],
  } } }));
  const network = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("unexpected request"));
  await preflightPersonalAgentModels(managed);
  expect(existsSync(config.data_root)).toBe(false);
  const host = await createPersonalAgentHost(managed);
  try {
    expect(host.config.pi.public).toMatchObject({
      provider, model: "synthetic/managed", models_path: models, auth_path: join(directory, "auth.json"),
    });
    expect(host.config.pi.private).toEqual(config.pi.private);
    expect(existsSync(config.pi.public.auth_path)).toBe(false);
    writeFileSync(settings, "{}");
    expect(host.config.pi.public.model).toBe("synthetic/managed");
  } finally {
    await host.close();
  }
  const restored = await createPersonalAgentHost(managed);
  try {
    expect(restored.config.pi.public).toMatchObject(config.pi.public);
    expect(restored.config.pi.private).toEqual(config.pi.private);
    expect(network).not.toHaveBeenCalled();
  } finally {
    await restored.close();
  }
});

it("identifies the model profile whose configured ID cannot resolve", async () => {
  const { config, models } = fixture();
  models("public", "https://models.example.test/v1", "other-chat");
  await expect(preflightPersonalAgentModels(config)).rejects.toMatchObject({
    lane: "public",
    code: "model_not_found",
  });
  expect(existsSync(config.data_root)).toBe(false);
});

it("reports the SDK's catalog error without printing the raw content", async () => {
  const { config } = fixture();
  const path = config.pi.private.models_path!;
  writeFileSync(path, "{invalid");
  await expect(preflightPersonalAgentModels(config)).rejects.toMatchObject({
    lane: "private",
    code: "model_config_invalid",
  });
});

it("rejects a non-local private model in both preflight and host startup before opening data", async () => {
  const { config, models } = fixture();
  models("private", "https://localhost.models.example.test/v1");
  const issue = { lane: "private", code: "private_model_requires_loopback" };
  await expect(preflightPersonalAgentModels(config)).rejects.toMatchObject(issue);
  await expect(createPersonalAgentHost(config)).rejects.toMatchObject(issue);
  expect(existsSync(config.data_root)).toBe(false);
});
