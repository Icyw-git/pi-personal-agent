import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { readLocalTailscaleStatus } from "../adapters/http/gate03TailscaleStatus.js";
import { createModelDefinitionRuntime, defaultModelThinkingLevel } from "../adapters/pi/modelSettings.js";
import { buildPersonalAgentHostConfig } from "../application/personalAgentConfigBootstrap.js";
import { personalAgentVoicePreflightLines } from "../application/personalAgentVoicePreflight.js";
import {
  parsePersonalAgentRehearsalConfig,
  personalAgentMobileConfigSchema,
  type PersonalAgentHostConfig,
  type PersonalAgentRehearsalConfig,
} from "../contracts/personalAgentHost.js";

type OptionName =
  | "--mobile"
  | "--status"
  | "--output"
  | "--rehearsal"
  | "--phone"
  | "--pi-config-dir"
  | "--magpie-public-dir"
  | "--models"
  | "--auth"
  | "--settings"
  | "--tailscale"
  | "--data-root"
  | "--provider"
  | "--model"
  | "--offer-model"
  | "--voice-transcription-model"
  | "--voice-transcription-language"
  | "--speech-model"
  | "--speech-voice"
  | "--audio-app-id";

const OPTION_NAMES = new Set<OptionName>([
  "--mobile",
  "--status",
  "--output",
  "--rehearsal",
  "--phone",
  "--pi-config-dir",
  "--magpie-public-dir",
  "--models",
  "--auth",
  "--settings",
  "--tailscale",
  "--data-root",
  "--provider",
  "--model",
  "--offer-model",
  "--voice-transcription-model",
  "--voice-transcription-language",
  "--speech-model",
  "--speech-voice",
  "--audio-app-id",
]);

/** Magpie 的 Personal Agent 插件使用固定专用目录；只识别已在其中生成的模型目录。 */
export function detectStandardMagpiePublicDirectory(home: string): string | undefined {
  const directory = join(home, ".config", "pi-personal-agent", "magpie", "public");
  return existsSync(join(directory, "models.json")) ? directory : undefined;
}

function usage(): string {
  return "Usage: personalAgentConfig.js --mobile <fragment.json> (--output <config.json> | --rehearsal <rehearsal.json>) [--phone <node-id>] [--status <tailscale-status.json>] [--data-root <dir>] [--pi-config-dir <dir>] [--magpie-public-dir <dir>] [--models <models.json>] [--auth <auth.json>] [--settings <settings.json>] [--tailscale <tailscale.exe>] [--provider <id>] [--model <id>] [--offer-model <id>]... [--voice-transcription-model <id>] [--voice-transcription-language <language>] [--speech-model <id> --speech-voice <voice>] [--audio-app-id <id>]\nThe dedicated Magpie Personal Agent directory is detected automatically when models.json exists.";
}

function parseOptions(argv: readonly string[]) {
  if (argv.length === 0 || argv.length % 2 !== 0) throw new Error(usage());
  const options = new Map<OptionName, string>();
  const offeredModels: string[] = [];
  for (let index = 0; index < argv.length; index += 2) {
    const name = argv[index];
    const value = argv[index + 1];
    if (name === undefined || value === undefined || !OPTION_NAMES.has(name as OptionName)) {
      throw new Error(usage());
    }
    if (name === "--offer-model") {
      offeredModels.push(value);
      continue;
    }
    if (options.has(name as OptionName)) throw new Error(`重复参数：${name}`);
    options.set(name as OptionName, value);
  }
  return { options, offeredModels };
}

function required(options: ReadonlyMap<OptionName, string>, name: OptionName): string {
  const value = options.get(name);
  if (value === undefined) throw new Error(usage());
  return resolve(value);
}

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(path, "utf8"));
}

function readTailscaleStatus(executable: string, savedPath: string | undefined): unknown {
  if (savedPath !== undefined) return readJson(resolve(savedPath));
  try {
    return readLocalTailscaleStatus(executable);
  } catch {
    throw new Error("无法读取 Tailscale 状态。请在能访问 Tailscale 的终端重试，或用 --status 提供只读状态快照。");
  }
}

function writeNewFile(path: string, config: PersonalAgentHostConfig | PersonalAgentRehearsalConfig): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(config, null, 2)}\n`, {
    encoding: "utf8",
    flag: "wx",
  });
}

export async function main(argv: readonly string[]): Promise<number> {
  const { options, offeredModels } = parseOptions(argv);
  const rehearsal = options.has("--rehearsal");
  if (rehearsal === options.has("--output")) throw new Error(usage());
  const requestedMagpiePublicDir = options.has("--magpie-public-dir")
    ? required(options, "--magpie-public-dir")
    : undefined;
  const magpiePublicDir = requestedMagpiePublicDir ??
    detectStandardMagpiePublicDirectory(homedir());
  if (rehearsal && magpiePublicDir !== undefined) throw new Error("--magpie-public-dir 只适用于宿主配置。");
  const outputPath = required(options, rehearsal ? "--rehearsal" : "--output");
  const mobilePath = required(options, "--mobile");
  const piConfigDir = options.has("--pi-config-dir")
    ? required(options, "--pi-config-dir")
    : join(homedir(), ".pi", "agent");
  const modelsPath = options.has("--models")
    ? required(options, "--models")
    : join(piConfigDir, "models.json");
  const authPath = options.has("--auth")
    ? required(options, "--auth")
    : join(piConfigDir, "auth.json");
  const settingsPath = options.has("--settings")
    ? required(options, "--settings")
    : join(piConfigDir, "settings.json");
  const tailscaleExecutable = options.has("--tailscale")
    ? required(options, "--tailscale")
    : join(process.env.ProgramFiles ?? "C:\\Program Files", "Tailscale", "tailscale.exe");
  const dataRoot = options.has("--data-root")
    ? required(options, "--data-root")
    : join(dirname(outputPath), "data");
  const voiceTranscriptionModel = options.get("--voice-transcription-model");
  const voiceTranscriptionLanguage = options.get("--voice-transcription-language");
  const speechModel = options.get("--speech-model");
  const speechVoice = options.get("--speech-voice");
  const audioAppId = options.get("--audio-app-id");
  if (voiceTranscriptionLanguage !== undefined && voiceTranscriptionModel === undefined) {
    throw new Error("--voice-transcription-language 需要同时指定 --voice-transcription-model。");
  }
  if ((speechModel === undefined) !== (speechVoice === undefined)) {
    throw new Error("--speech-model 与 --speech-voice 必须同时指定。");
  }
  if (audioAppId !== undefined && voiceTranscriptionModel === undefined && speechModel === undefined) {
    throw new Error("--audio-app-id 需要同时配置语音转写或语音朗读。");
  }
  const effectiveAudioAppId = audioAppId ??
    (voiceTranscriptionModel === undefined && speechModel === undefined ? undefined : "magpie-personal-agent");
  const mobile = personalAgentMobileConfigSchema.parse(readJson(mobilePath));
  const settings = existsSync(settingsPath) ? readJson(settingsPath) : {};
  const statusPath = options.get("--status");
  const runtime = await createModelDefinitionRuntime(modelsPath);
  const result = buildPersonalAgentHostConfig({
    mobile,
    tailscaleExecutable: resolve(tailscaleExecutable),
    tailscaleStatus: readTailscaleStatus(tailscaleExecutable, statusPath),
    modelsCatalog: readJson(modelsPath),
    piSettings: settings,
    modelsPath,
    authPath,
    dataRoot,
    magpiePublicDir,
    ...(options.has("--provider") ? { provider: options.get("--provider") } : {}),
    ...(options.has("--model") ? { model: options.get("--model") } : {}),
    phoneNodeId: options.get("--phone"),
    offeredModels: offeredModels.length === 0 ? undefined : offeredModels,
    ...(voiceTranscriptionModel === undefined ? {} : {
      voiceTranscription: {
        model: voiceTranscriptionModel,
        ...(voiceTranscriptionLanguage === undefined
          ? {}
          : { language: voiceTranscriptionLanguage }),
        ...(effectiveAudioAppId === undefined ? {} : { appId: effectiveAudioAppId }),
      },
    }),
    ...(speechModel === undefined || speechVoice === undefined ? {} : {
      speech: {
        model: speechModel,
        voice: speechVoice,
        ...(effectiveAudioAppId === undefined ? {} : { appId: effectiveAudioAppId }),
      },
    }),
    defaultThinkingLevel: (provider, model) => defaultModelThinkingLevel(runtime, provider, model),
  });
  const config = rehearsal ? parsePersonalAgentRehearsalConfig(result.config) : result.config;
  writeNewFile(outputPath, config);
  const next = rehearsal
    ? `node .\\dist\\entries\\personalAgentHost.js --gate03-rehearsal "${outputPath}" --check`
    : `npm run personal-agent:check -- "${outputPath}"`;
  process.stdout.write(
    `已生成${rehearsal ? "演练" : "宿主"}配置：${outputPath}\n` +
    `入口：${result.config.mobile.origin}/mobile\n` +
    `模型：${result.provider}/${result.model}\n` +
    `手机：${result.deviceLabel}\n` +
    (requestedMagpiePublicDir === undefined && magpiePublicDir !== undefined
      ? `Magpie 专用配置：已自动发现 ${magpiePublicDir}\n`
      : "") +
    `${personalAgentVoicePreflightLines(config).join("\n")}\n` +
    `下一步：${next}\n`,
  );
  return 0;
}

if (import.meta.main) {
  try {
    process.exitCode = await main(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : "配置生成失败"}\n`);
    process.exitCode = 1;
  }
}
