import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { buildPersonalAgentHostConfig } from "../../src/application/personalAgentConfigBootstrap.js";
import { parsePersonalAgentRehearsalConfig } from "../../src/contracts/personalAgentHost.js";
import {
  detectStandardMagpiePublicDirectory,
  main,
} from "../../src/entries/personalAgentConfig.js";

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "pi-config-bootstrap-"));
  roots.push(root);
  const mobile = {
    origin: "https://workbench.example-tailnet.ts.net:8443",
    rp_id: "workbench.example-tailnet.ts.net",
    bind_host: "fd7a:115c:a1e0::1",
    port: 8443,
    cert_path: join(root, "cert.pem"),
    key_path: join(root, "key.pem"),
  };
  const status = {
    BackendState: "Running",
    Self: {
      DNSName: "workbench.example-tailnet.ts.net.",
      TailscaleIPs: ["fd7a:115c:a1e0::1", "100.70.1.10"],
    },
    Peer: {
      phone: {
        ID: "stable-phone-node",
        UserID: 7201,
        HostName: "Huawei phone",
        OS: "android",
        Online: false,
      },
    },
  };
  const models = {
    providers: {
      cloud: {
        api: "openai-completions",
        baseUrl: "https://models.example.test/v1",
        models: [{ id: "cloud-model" }],
      },
      magpie: {
        api: "openai-completions",
        baseUrl: "http://127.0.0.1:3425/v1",
        models: [
          {
            id: "auto/assistant",
            name: "Assistant",
            reasoning: true,
            thinkingLevelMap: {
              off: null,
              low: "low",
              medium: null,
              high: "high",
              max: "max",
            },
          },
          {
            id: "auto/fast",
            name: "Fast",
            reasoning: true,
            thinkingLevelMap: {
              off: null,
              low: "low",
              medium: null,
              high: "high",
              max: null,
            },
          },
        ],
      },
    },
  };
  const settings = { defaultProvider: "magpie", defaultModel: "auto/assistant" };
  return {
    root,
    mobile,
    status,
    models,
    settings,
    defaultThinkingLevel: () => "low" as const,
    modelsPath: join(root, "models.json"),
    authPath: join(root, "auth.json"),
    dataRoot: join(root, "data"),
  };
}

it("detects only the dedicated Personal Agent Magpie directory", () => {
  const f = fixture();
  const standardDirectory = join(
    f.root,
    ".config",
    "pi-personal-agent",
    "magpie",
    "public",
  );

  expect(detectStandardMagpiePublicDirectory(f.root)).toBeUndefined();
  mkdirSync(join(f.root, ".config", "pi-personal-agent", "magpie"), { recursive: true });
  mkdirSync(standardDirectory);
  writeFileSync(join(standardDirectory, "settings.json"), JSON.stringify({}));
  expect(detectStandardMagpiePublicDirectory(f.root)).toBeUndefined();
  writeFileSync(
    join(standardDirectory, "models.json"),
    JSON.stringify({ providers: {} }),
  );
  expect(detectStandardMagpiePublicDirectory(f.root)).toBe(standardDirectory);
});

it("builds a complete config from a Tailscale snapshot without copying credentials", () => {
  const f = fixture();
  const result = buildPersonalAgentHostConfig({
    mobile: f.mobile,
    tailscaleExecutable: join(f.root, "tailscale.exe"),
    tailscaleStatus: f.status,
    modelsCatalog: f.models,
    piSettings: f.settings,
    modelsPath: f.modelsPath,
    authPath: f.authPath,
    dataRoot: f.dataRoot,
    voiceTranscription: {
      model: "audio/transcribe",
      language: "zh",
      appId: "magpie-personal-agent",
    },
    speech: {
      model: "audio/speech",
      voice: "assistant",
      appId: "magpie-personal-agent",
    },
    defaultThinkingLevel: f.defaultThinkingLevel,
  });

  expect(result.config.mobile.bind_host).toBe("100.70.1.10");
  expect(result.config.tailscale).toMatchObject({
    peer: { node_id: "stable-phone-node", user_id: "7201" },
    device_label: "Huawei phone",
  });
  expect(result.config.pi.private).toMatchObject({
    provider: "magpie",
    model: "auto/assistant",
    models_path: f.modelsPath,
    auth_path: f.authPath,
    default_model_id: expect.stringMatching(/^auto-assistant-[0-9a-f]{8}$/u),
    models: [
      {
        id: expect.stringMatching(/^auto-assistant-[0-9a-f]{8}$/u),
        label: "Assistant",
        model: "auto/assistant",
        default_thinking_level: "low",
      },
      {
        id: expect.stringMatching(/^auto-fast-[0-9a-f]{8}$/u),
        label: "Fast",
        model: "auto/fast",
        default_thinking_level: "low",
      },
    ],
  });
  expect(result.config.private_voice_transcription).toEqual({
    endpoint: "http://127.0.0.1:3425/v1/audio/transcriptions",
    model: "audio/transcribe",
    language: "zh",
    app_id: "magpie-personal-agent",
  });
  expect(result.config.private_speech).toEqual({
    endpoint: "http://127.0.0.1:3425/v1/audio/speech",
    model: "audio/speech",
    voice: "assistant",
    app_id: "magpie-personal-agent",
  });
  expect(JSON.stringify(result.config)).not.toContain("cloud-model");
});

it("rejects ambiguous phones instead of choosing one by position", () => {
  const f = fixture();
  const status = {
    ...f.status,
    Peer: {
      ...f.status.Peer,
      second: {
        StableID: "another-phone",
        UserID: 7201,
        HostName: "Another Android",
        OS: "android",
        Online: true,
      },
    },
  };
  const input = {
    mobile: f.mobile,
    tailscaleExecutable: join(f.root, "tailscale.exe"),
    tailscaleStatus: status,
    modelsCatalog: f.models,
    piSettings: f.settings,
    modelsPath: f.modelsPath,
    authPath: f.authPath,
    dataRoot: f.dataRoot,
    defaultThinkingLevel: f.defaultThinkingLevel,
  };
  expect(() => buildPersonalAgentHostConfig(input)).toThrow(expect.objectContaining({ code: "invalid_request" }));
  expect(buildPersonalAgentHostConfig({ ...input, phoneNodeId: "another-phone" }).config.tailscale.peer)
    .toEqual({ node_id: "another-phone", user_id: "7201" });
  expect(() => buildPersonalAgentHostConfig({ ...input, phoneNodeId: "retired-phone" }))
    .toThrow(expect.objectContaining({ code: "invalid_request" }));
});

it("keeps a stable model id when the catalog order changes", () => {
  const f = fixture();
  const models = Array.from({ length: 18 }, (_, index) => ({
    id: `auto/model-${index}`,
    name: `Model ${index}`,
  }));
  const build = (selectedIndex: number) => buildPersonalAgentHostConfig({
    mobile: f.mobile,
    tailscaleExecutable: join(f.root, "tailscale.exe"),
    tailscaleStatus: f.status,
    modelsCatalog: {
      providers: {
        magpie: { baseUrl: "http://127.0.0.1:3425/v1", models },
      },
    },
    piSettings: {
      defaultProvider: "magpie",
      defaultModel: models[selectedIndex]!.id,
    },
    modelsPath: f.modelsPath,
    authPath: f.authPath,
    dataRoot: f.dataRoot,
    defaultThinkingLevel: () => "off",
  });
  const first = build(11);
  const reordered = [models[11]!, ...models.filter((_, index) => index !== 11)];
  const second = buildPersonalAgentHostConfig({
    mobile: f.mobile,
    tailscaleExecutable: join(f.root, "tailscale.exe"),
    tailscaleStatus: f.status,
    modelsCatalog: {
      providers: {
        magpie: { baseUrl: "http://127.0.0.1:3425/v1", models: reordered },
      },
    },
    piSettings: { defaultProvider: "magpie", defaultModel: models[11]!.id },
    modelsPath: f.modelsPath,
    authPath: f.authPath,
    dataRoot: f.dataRoot,
    defaultThinkingLevel: () => "off",
  });

  expect(first.config.pi.private.models).toHaveLength(16);
  expect(first.config.pi.private.models?.[0]).toMatchObject({
    label: "Model 11",
    model: "auto/model-11",
    default_thinking_level: "off",
  });
  expect(first.config.pi.private.default_model_id).toBe(
    first.config.pi.private.models?.[0]?.id,
  );
  expect(second.config.pi.private.default_model_id).toBe(
    first.config.pi.private.default_model_id,
  );
});

it("uses the dedicated Pi configuration directory and refuses to overwrite the generated config", async () => {
  const f = fixture();
  const mobilePath = join(f.root, "mobile.json");
  const statusPath = join(f.root, "status.json");
  const piConfigDir = join(f.root, "personal-agent-pi");
  mkdirSync(piConfigDir);
  const modelsPath = join(piConfigDir, "models.json");
  const authPath = join(piConfigDir, "auth.json");
  const settingsPath = join(piConfigDir, "settings.json");
  const outputPath = join(f.root, "config.json");
  writeFileSync(mobilePath, JSON.stringify(f.mobile));
  writeFileSync(statusPath, JSON.stringify(f.status));
  writeFileSync(modelsPath, JSON.stringify(f.models));
  writeFileSync(settingsPath, JSON.stringify({ ...f.settings, defaultModel: "auto/fast" }));

  const argv = [
    "--mobile", mobilePath,
    "--status", statusPath,
    "--pi-config-dir", piConfigDir,
    "--output", outputPath,
    "--tailscale", join(f.root, "tailscale.exe"),
  ];
  await expect(main(argv)).resolves.toBe(0);
  expect(JSON.parse(readFileSync(outputPath, "utf8"))).toMatchObject({
    data_root: join(f.root, "data"),
    pi: {
      public: {
        auth_path: authPath, models_path: modelsPath,
        agent_dir: join(f.root, "data", "public-agent"), session_dir: join(f.root, "data", "public-sessions"),
      },
      private: {
        auth_path: authPath, models_path: modelsPath, agent_dir: join(f.root, "data", "private-agent"),
        provider: "magpie", model: "auto/fast",
      },
    },
  });
  expect(existsSync(authPath)).toBe(false);
  await expect(main(argv)).rejects.toThrow(expect.objectContaining({ code: "EEXIST" }));

  const managedDir = join(f.root, "magpie-public");
  const magpieOutput = join(f.root, "config-magpie.json");
  const withOutput = argv.map((arg) => arg === outputPath ? magpieOutput : arg);
  await expect(main([...withOutput, "--magpie-public-dir", piConfigDir])).rejects.toThrow("magpie_public_files_must_be_separate");
  expect(existsSync(magpieOutput)).toBe(false);
  await expect(main([...withOutput, "--magpie-public-dir", managedDir])).resolves.toBe(0);
  expect(JSON.parse(readFileSync(magpieOutput, "utf8"))).toMatchObject({
    public_mcp_project_file: join(managedDir, "mcp.json"),
    pi: {
      public: { auth_path: authPath, models_path: modelsPath, magpie_config_dir: managedDir },
      private: { auth_path: authPath, models_path: modelsPath, model: "auto/fast" },
    },
  });
  expect(existsSync(managedDir)).toBe(false);
  expect(existsSync(authPath)).toBe(false);
});

it("generates Magpie voice endpoints and validates paired speech options", async () => {
  const f = fixture();
  const mobilePath = join(f.root, "mobile.json");
  const statusPath = join(f.root, "status.json");
  const modelsPath = join(f.root, "models.json");
  const authPath = join(f.root, "auth.json");
  const outputPath = join(f.root, "config-voice.json");
  writeFileSync(mobilePath, JSON.stringify(f.mobile));
  writeFileSync(statusPath, JSON.stringify(f.status));
  writeFileSync(modelsPath, JSON.stringify(f.models));

  const argv = [
    "--mobile", mobilePath,
    "--status", statusPath,
    "--models", modelsPath,
    "--auth", authPath,
    "--output", outputPath,
    "--tailscale", join(f.root, "tailscale.exe"),
    "--voice-transcription-model", "audio/transcribe",
    "--voice-transcription-language", "zh",
    "--speech-model", "audio/speech",
    "--speech-voice", "assistant",
  ];
  await expect(main(argv)).resolves.toBe(0);
  expect(JSON.parse(readFileSync(outputPath, "utf8"))).toMatchObject({
    private_voice_transcription: {
      endpoint: "http://127.0.0.1:3425/v1/audio/transcriptions",
      model: "audio/transcribe",
      language: "zh",
      app_id: "magpie-personal-agent",
    },
    private_speech: {
      endpoint: "http://127.0.0.1:3425/v1/audio/speech",
      model: "audio/speech",
      voice: "assistant",
      app_id: "magpie-personal-agent",
    },
  });
  expect(existsSync(authPath)).toBe(false);

  const invalidOutput = join(f.root, "invalid-voice.json");
  await expect(main([
    "--mobile", mobilePath,
    "--status", statusPath,
    "--models", modelsPath,
    "--auth", authPath,
    "--output", invalidOutput,
    "--tailscale", join(f.root, "tailscale.exe"),
    "--speech-model", "audio/speech",
  ])).rejects.toThrow("--speech-model 与 --speech-voice 必须同时指定");
  await expect(main([
    "--mobile", mobilePath,
    "--status", statusPath,
    "--models", modelsPath,
    "--auth", authPath,
    "--output", invalidOutput,
    "--tailscale", join(f.root, "tailscale.exe"),
    "--voice-transcription-language", "zh",
  ])).rejects.toThrow("--voice-transcription-language 需要同时指定");
  expect(existsSync(invalidOutput)).toBe(false);
});

it("writes the rehearsal config with explicitly selected models and uses Pi thinking defaults", async () => {
  const f = fixture();
  const mobilePath = join(f.root, "mobile.json");
  const statusPath = join(f.root, "status.json");
  const outputPath = join(f.root, "rehearsal.json");
  writeFileSync(mobilePath, JSON.stringify(f.mobile));
  writeFileSync(statusPath, JSON.stringify({
    ...f.status,
    Peer: { ...f.status.Peer, second: { ID: "other-phone", UserID: 8123, OS: "android", Online: true } },
  }));
  const models = {
    ...f.models,
    providers: {
      ...f.models.providers,
      magpie: {
        ...f.models.providers.magpie,
        models: [
          ...f.models.providers.magpie.models,
          ...Array.from({ length: 16 }, (_, index) => ({ id: `extra-${index}` })),
          {
            id: "auto/reasoning-only",
            reasoning: true,
            thinkingLevelMap: { off: null, minimal: null, low: null, high: "high" },
          },
        ],
      },
    },
  };
  writeFileSync(f.modelsPath, JSON.stringify(models));
  const argv = [
    "--mobile", mobilePath, "--status", statusPath, "--models", f.modelsPath,
    "--auth", f.authPath, "--settings", join(f.root, "absent-settings.json"),
    "--rehearsal", outputPath, "--phone", "stable-phone-node", "--tailscale", join(f.root, "tailscale.exe"),
    "--offer-model", "auto/fast", "--offer-model", "auto/reasoning-only",
  ];
  await expect(main(argv)).resolves.toBe(0);
  const output: unknown = JSON.parse(readFileSync(outputPath, "utf8"));
  const saved = parsePersonalAgentRehearsalConfig(output);
  expect(output).toEqual(saved);
  expect(output).toMatchObject({
    mobile: { bind_host: "100.70.1.10" },
    tailscale: { peer: { node_id: "stable-phone-node", user_id: "7201" } },
    pi: { private: { auth_path: f.authPath, models_path: f.modelsPath, model: "auto/assistant" } },
  });
  const options = saved.pi.private.models;
  expect(options?.map(({ model, default_thinking_level }) => [model, default_thinking_level])).toEqual([
    ["auto/assistant", "low"],
    ["auto/fast", "low"],
    ["auto/reasoning-only", "medium"],
  ]);
  expect(saved.pi.private.default_model_id).toBe(options?.[0]?.id);
  expect(output).not.toHaveProperty("data_root");
  expect(output).not.toHaveProperty("pi.public");
  expect(output).not.toHaveProperty("pi.private.cwd");
  expect(existsSync(f.authPath)).toBe(false);
  expect(existsSync(f.dataRoot)).toBe(false);
  await expect(main(argv)).rejects.toThrow();
  await expect(main([...argv, "--offer-model", "unknown-model"])).rejects.toThrow("unknown-model");
  await expect(main([...argv, "--output", join(f.root, "host.json")])).rejects.toThrow();
  expect(existsSync(join(f.root, "host.json"))).toBe(false);
});
