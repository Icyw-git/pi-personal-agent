import { createHash } from "node:crypto";
import { isAbsolute, join } from "node:path";
import { z } from "zod";
import {
  parsePersonalAgentHostConfig,
  personalAgentMobileConfigSchema,
  PERSONAL_AGENT_MAX_MODEL_OPTIONS,
  type PersonalAgentHostConfig,
  type PersonalAgentMobileConfig,
} from "../contracts/personalAgentHost.js";
import { AppError } from "../contracts/errors.js";
import type { MobileAgentThinkingLevel } from "../contracts/mobile.js";
import type {
  PrivateSpeechConfig,
  PrivateVoiceTranscriptionConfig,
} from "../contracts/privateAudio.js";
import { tailscalePeerNodeId, tailscaleStatusSchema } from "../contracts/tailscaleStatus.js";

const loopbackBaseUrl = z.string().refine((value) => {
  const url = URL.parse(value);
  return url !== null &&
    (url.protocol === "http:" || url.protocol === "https:") &&
    ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname) &&
    url.username === "" &&
    url.password === "";
}, "model provider must use a loopback address");

const modelsCatalogSchema = z.object({
  providers: z.record(z.string(), z.object({
    baseUrl: z.string(),
    models: z.array(z.object({
      id: z.string().min(1),
      name: z.string().min(1).optional(),
    }).loose()).min(1),
  }).loose()),
}).loose();

const piSettingsSchema = z.object({
  defaultProvider: z.string().min(1).optional(),
  defaultModel: z.string().min(1).optional(),
}).loose();

export interface PersonalAgentConfigBootstrapInput {
  readonly mobile: PersonalAgentMobileConfig;
  readonly tailscaleExecutable: string;
  readonly tailscaleStatus: unknown;
  readonly modelsCatalog: unknown;
  readonly piSettings?: unknown;
  readonly modelsPath: string;
  readonly authPath: string;
  readonly dataRoot: string;
  readonly magpiePublicDir?: string | undefined;
  readonly provider?: string | undefined;
  readonly model?: string | undefined;
  readonly phoneNodeId?: string | undefined;
  readonly offeredModels?: readonly string[] | undefined;
  readonly voiceTranscription?: {
    readonly model: string;
    readonly language?: string;
    readonly appId?: string;
  } | undefined;
  readonly speech?: {
    readonly model: string;
    readonly voice: string;
    readonly appId?: string;
  } | undefined;
  readonly defaultThinkingLevel: (provider: string, model: string) => MobileAgentThinkingLevel;
}

export interface PersonalAgentConfigBootstrapResult {
  readonly config: PersonalAgentHostConfig;
  readonly provider: string;
  readonly model: string;
  readonly deviceLabel: string;
}

function invalid(message: string): AppError {
  return new AppError("invalid_request", message);
}

function absolutePath(value: string, field: string): string {
  if (!isAbsolute(value)) throw invalid(`${field} 必须是绝对路径`);
  return value;
}

function tailscaleIPv4(addresses: readonly string[]): string {
  const address = addresses.find((value) => {
    const match = /^100\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/u.exec(value);
    if (match === null) return false;
    const octets = match.slice(1).map(Number);
    return octets.every((octet) => octet <= 255) &&
      (octets[0] ?? 0) >= 64 && (octets[0] ?? 255) <= 127;
  });
  if (address === undefined) throw invalid("Tailscale 状态中没有可绑定的 IPv4 地址");
  return address;
}

function matchingPhone(status: z.output<typeof tailscaleStatusSchema>, phoneNodeId: string | undefined) {
  const peers = Object.values(status.Peer);
  if (phoneNodeId !== undefined) {
    const matches = peers.filter((peer) => tailscalePeerNodeId(peer) === phoneNodeId);
    if (matches.length !== 1) throw invalid("Tailscale 状态中未找到唯一的指定手机节点");
    return matches[0]!;
  }
  const android = peers.filter(({ OS }) => OS === "android");
  if (android.length !== 1) {
    throw invalid(android.length === 0
      ? "Tailscale 中没有 Android 手机"
      : "Tailscale 中有多台 Android 手机，请用 --phone 指定一台的节点标识");
  }
  return android[0]!;
}

function chooseProvider(
  catalog: z.output<typeof modelsCatalogSchema>,
  requested: string | undefined,
  defaultProvider: string | undefined,
): {
  readonly id: string;
  readonly baseUrl: string;
  readonly models: z.output<typeof modelsCatalogSchema>["providers"][string]["models"];
} {
  const loopbackProviders = Object.entries(catalog.providers)
    .filter(([, provider]) => loopbackBaseUrl.safeParse(provider.baseUrl).success);
  const candidates = requested === undefined
    ? loopbackProviders
    : loopbackProviders.filter(([id]) => id === requested);
  if (candidates.length === 0) {
    throw invalid(requested === undefined
      ? "Pi 模型目录中没有回环地址 provider"
      : "指定的 Pi provider 不存在或不是回环地址");
  }
  if (requested === undefined && candidates.length > 1) {
    const preferred = candidates.find(([id]) => id === defaultProvider);
    if (preferred !== undefined) candidates.splice(0, candidates.length, preferred);
  }
  if (candidates.length !== 1) {
    throw invalid("Pi 模型目录中有多个回环地址 provider，请指定 provider");
  }
  const [id, provider] = candidates[0]!;
  return {
    id,
    baseUrl: provider.baseUrl,
    models: provider.models,
  };
}

function chooseModel(
  provider: ReturnType<typeof chooseProvider>,
  requested: string | undefined,
  defaultModel: string | undefined,
): ReturnType<typeof chooseProvider>["models"][number] {
  const selected = requested ??
    (defaultModel !== undefined && provider.models.some(({ id }) => id === defaultModel)
      ? defaultModel
      : provider.models[0]?.id);
  const model = selected === undefined
    ? undefined
    : provider.models.find(({ id }) => id === selected);
  if (model === undefined) {
    throw invalid("指定的 Pi model 不在所选 provider 中");
  }
  return model;
}

function mobileModelDefinitions(
  provider: ReturnType<typeof chooseProvider>,
  selected: ReturnType<typeof chooseModel>,
  offered: PersonalAgentConfigBootstrapInput["offeredModels"],
  defaultThinkingLevel: PersonalAgentConfigBootstrapInput["defaultThinkingLevel"],
) {
  const catalog = new Map(provider.models.map((model) => [model.id, model]));
  const modelIds = [...new Set([selected.id, ...(offered ?? catalog.keys())])];
  if (offered !== undefined && modelIds.length > PERSONAL_AGENT_MAX_MODEL_OPTIONS) {
    throw invalid(`手机模型选项最多可登记 ${PERSONAL_AGENT_MAX_MODEL_OPTIONS} 个`);
  }
  const ordered = modelIds.slice(0, PERSONAL_AGENT_MAX_MODEL_OPTIONS).map((id) => {
    const model = catalog.get(id);
    if (model === undefined) throw invalid(`指定的手机模型不在当前 provider 中：${id}`);
    return model;
  });
  return ordered.map((model) => ({
    id: mobileModelId(model.id),
    label: (model.name ?? model.id).slice(0, 80),
    model: model.id,
    default_thinking_level: defaultThinkingLevel(provider.id, model.id),
  }));
}

function mobileModelId(model: string): string {
  const slug = model
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/gu, "-")
    .replace(/^[^a-z0-9]+|[^a-z0-9]+$/gu, "")
    .slice(0, 48) || "model";
  const digest = createHash("sha256").update(model).digest("hex").slice(0, 8);
  return `${slug}-${digest}`;
}

function loopbackAudioEndpoint(providerBaseUrl: string, path: string): string {
  const base = new URL(providerBaseUrl);
  return new URL(path, base.origin).toString();
}

/**
 * Turns local, explicit runtime facts into the full host configuration.
 * Secrets stay in the referenced Pi auth file; only paths and model names are copied.
 */
export function buildPersonalAgentHostConfig(
  input: PersonalAgentConfigBootstrapInput,
): PersonalAgentConfigBootstrapResult {
  const mobile = personalAgentMobileConfigSchema.parse(input.mobile);
  const status = tailscaleStatusSchema.parse(input.tailscaleStatus);
  if (status.BackendState !== "Running") throw invalid("Tailscale 当前未连接");

  const magicDnsName = status.Self.DNSName.replace(/\.$/u, "");
  if (new URL(mobile.origin).hostname !== magicDnsName || mobile.rp_id !== magicDnsName) {
    throw invalid("手机入口 origin、rp_id 与当前 Tailscale MagicDNS 名称不一致");
  }

  const catalog = modelsCatalogSchema.parse(input.modelsCatalog);
  const settings = input.piSettings === undefined
    ? {}
    : piSettingsSchema.parse(input.piSettings);
  const provider = chooseProvider(
    catalog,
    input.provider,
    settings.defaultProvider,
  );
  const model = chooseModel(provider, input.model, settings.defaultModel);
  const privateModels = mobileModelDefinitions(provider, model, input.offeredModels, input.defaultThinkingLevel);
  const peer = matchingPhone(status, input.phoneNodeId);
  const peerNodeId = tailscalePeerNodeId(peer);
  if (peerNodeId === undefined) throw invalid("Tailscale 手机节点缺少稳定标识");
  const deviceLabel = peer.HostName || "Huawei phone";
  const root = absolutePath(input.dataRoot, "data_root");
  const modelsPath = absolutePath(input.modelsPath, "models_path");
  const authPath = absolutePath(input.authPath, "auth_path");
  const magpiePublicDir = input.magpiePublicDir === undefined
    ? undefined : absolutePath(input.magpiePublicDir, "magpie_config_dir");
  const privateVoiceTranscription: PrivateVoiceTranscriptionConfig | undefined =
    input.voiceTranscription === undefined
      ? undefined
      : {
          endpoint: loopbackAudioEndpoint(provider.baseUrl, "/v1/audio/transcriptions"),
          model: input.voiceTranscription.model,
          ...(input.voiceTranscription.language === undefined
            ? {}
            : { language: input.voiceTranscription.language }),
          ...(input.voiceTranscription.appId === undefined
            ? {}
            : { app_id: input.voiceTranscription.appId }),
        };
  const privateSpeech: PrivateSpeechConfig | undefined = input.speech === undefined
    ? undefined
    : {
        endpoint: loopbackAudioEndpoint(provider.baseUrl, "/v1/audio/speech"),
        model: input.speech.model,
        voice: input.speech.voice,
        ...(input.speech.appId === undefined ? {} : { app_id: input.speech.appId }),
      };

  const config = parsePersonalAgentHostConfig({
    data_root: root,
    ...(magpiePublicDir === undefined ? {} : { public_mcp_project_file: join(magpiePublicDir, "mcp.json") }),
    mobile: {
      ...mobile,
      bind_host: tailscaleIPv4(status.Self.TailscaleIPs),
    },
    tailscale: {
      executable: absolutePath(input.tailscaleExecutable, "tailscale.executable"),
      peer: {
        node_id: peerNodeId,
        user_id: String(peer.UserID),
      },
      device_label: deviceLabel,
    },
    pi: {
      public: {
        profile_id: "personal-public",
        label: "公开任务",
        provider: provider.id,
        model: model.id,
        thinking_level: privateModels[0]!.default_thinking_level,
        cwd: join(root, "public-cwd"),
        agent_dir: join(root, "public-agent"),
        session_dir: join(root, "public-sessions"),
        auth_path: authPath,
        models_path: modelsPath,
        ...(magpiePublicDir === undefined ? {} : { magpie_config_dir: magpiePublicDir }),
        tool_profile: "chat-only",
      },
      private: {
        profile_id: "personal-private",
        provider: provider.id,
        model: model.id,
        models: privateModels,
        default_model_id: privateModels[0]!.id,
        cwd: join(root, "private-cwd"),
        agent_dir: join(root, "private-agent"),
        auth_path: authPath,
        models_path: modelsPath,
      },
    },
    ...(privateVoiceTranscription === undefined
      ? {}
      : { private_voice_transcription: privateVoiceTranscription }),
    ...(privateSpeech === undefined ? {} : { private_speech: privateSpeech }),
  });
  return {
    config,
    provider: provider.id,
    model: model.id,
    deviceLabel,
  };
}
