/**
 * 常驻 personal-agent 宿主的显式配置。
 *
 * 配置只引用路径和标识，不包含密钥或聊天正文。解析阶段只做静态约束；
 * 实际文件读取、设备登记、模型创建和监听由宿主单独执行。
 */

import { isAbsolute, join, parse, resolve } from "node:path";
import { z } from "zod";
import { delegationTaskSchema } from "./agentDelegation.js";
import { improvementRequestSchema } from "./improvement.js";
import { PRIVATE_SKILL_MAX_SNAPSHOTS, privateSkillSnapshotSchema } from "./privateSkill.js";
import { mcpServerCatalogEntrySchema, mcpToolArgumentsSchema, resourceDigestSchema } from "./resources.js";
import {
  privateAudioEndpointSchema,
  privateSpeechSchema,
  privateVoiceTranscriptionSchema,
  type PrivateSpeechConfig,
  type PrivateVoiceTranscriptionConfig,
} from "./privateAudio.js";

const CONTROL_CHARACTER_PATTERN = /[\u0000-\u001f\u007f]/u;
const PROFILE_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/u;

function text(max: number): z.ZodString {
  return z.string().min(1).max(max).refine(
    (value) => !CONTROL_CHARACTER_PATTERN.test(value),
    "invalid_text",
  );
}

const absolutePath = text(4096).refine(isAbsolute, "path_must_be_absolute");
const comparablePath = (path: string): string => process.platform === "win32"
  ? resolve(path).toLowerCase() : resolve(path);
const nullableModelsPath = z.union([absolutePath, z.null()]);
const publicToolProfile = z.enum(["chat-only", "read-only", "workspace-write"]);
const thinkingLevelSchema = z.enum([
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
]);

const publicProfileSchema = z.strictObject({
  profile_id: z.string().regex(PROFILE_ID_PATTERN),
  /** Friendly label shown to a paired phone; never a provider/model identifier. */
  label: text(80).default("公开模型"),
  provider: text(64),
  model: text(128),
  thinking_level: thinkingLevelSchema.default("off"),
  cwd: absolutePath,
  agent_dir: absolutePath,
  session_dir: absolutePath,
  auth_path: absolutePath,
  models_path: nullableModelsPath,
  /** Optional dedicated Pi settings file managed independently of the desktop Pi. */
  settings_path: absolutePath.optional(),
  magpie_config_dir: absolutePath.optional(),
  tool_profile: publicToolProfile.default("chat-only"),
  workspace_root: absolutePath.optional(),
}).superRefine((value, context) => {
  if (value.magpie_config_dir !== undefined && value.settings_path !== undefined) {
    context.addIssue({ code: "custom", path: ["settings_path"], message: "public_model_settings_sources_conflict" });
  }
  if (value.tool_profile === "chat-only" && value.workspace_root !== undefined) {
    context.addIssue({
      code: "custom",
      path: ["workspace_root"],
      message: "workspace_not_allowed",
    });
  }
  if (value.tool_profile !== "chat-only" && value.workspace_root === undefined) {
    context.addIssue({
      code: "custom",
      path: ["workspace_root"],
      message: "workspace_required",
    });
  }
});

export const PERSONAL_AGENT_MAX_MODEL_OPTIONS = 16;

const privateModelSchema = z.strictObject({
  id: z.string().regex(PROFILE_ID_PATTERN),
  label: text(80),
  model: text(128),
  default_thinking_level: thinkingLevelSchema,
}).readonly();

const privateProfileFields = z.strictObject({
  profile_id: z.string().regex(PROFILE_ID_PATTERN),
  provider: text(64),
  model: text(128),
  models: z.array(privateModelSchema).min(1).max(PERSONAL_AGENT_MAX_MODEL_OPTIONS).readonly().optional(),
  default_model_id: z.string().regex(PROFILE_ID_PATTERN).optional(),
  cwd: absolutePath,
  agent_dir: absolutePath,
  auth_path: absolutePath,
  models_path: nullableModelsPath,
});

function validatePrivateModels(
  value: {
    readonly models?: readonly { readonly id: string }[] | undefined;
    readonly default_model_id?: string | undefined;
  },
  context: z.RefinementCtx,
): void {
  if (value.models === undefined) {
    if (value.default_model_id !== undefined) {
      context.addIssue({
        code: "custom",
        path: ["default_model_id"],
        message: "private_models_required",
      });
    }
    return;
  }
  if (new Set(value.models.map(({ id }) => id)).size !== value.models.length) {
    context.addIssue({
      code: "custom",
      path: ["models"],
      message: "duplicate_private_model_id",
    });
  }
  if (value.default_model_id === undefined) {
    context.addIssue({
      code: "custom",
      path: ["default_model_id"],
      message: "private_default_model_required",
    });
  } else if (!value.models.some(({ id }) => id === value.default_model_id)) {
    context.addIssue({
      code: "custom",
      path: ["default_model_id"],
      message: "private_default_model_not_found",
    });
  }
}

const privateProfileSchema = privateProfileFields
  .readonly()
  .superRefine(validatePrivateModels);

export const personalAgentMobileConfigSchema = z.strictObject({
  origin: text(2048),
  rp_id: text(253),
  bind_host: text(64),
  port: z.number().int().min(1).max(65_535),
  cert_path: absolutePath,
  key_path: absolutePath,
});

const tailscaleSchema = z.strictObject({
  executable: absolutePath,
  peer: z.strictObject({
    node_id: text(128),
    user_id: z.string().regex(/^[0-9]{1,20}$/u),
  }),
  device_id: text(128).optional(),
  device_label: text(128).default("Personal agent phone"),
});

const publicMcpResourceSchema = mcpServerCatalogEntrySchema.pick({
  resource_id: true,
  version: true,
  protocol_version: true,
  tools: true,
  data_categories: true,
  timeout_ms: true,
  max_response_bytes: true,
}).extend({
  tools: mcpServerCatalogEntrySchema.shape.tools.readonly(),
  data_categories: mcpServerCatalogEntrySchema.shape.data_categories.readonly(),
});

const environmentNameSchema = text(128).regex(
  /^[A-Z_][A-Z0-9_]{0,127}$/u,
  "invalid_environment_name",
);

const magpieGatewayAuthSchema = z.strictObject({
  type: z.literal("magpie_gateway_key"),
  token_env: environmentNameSchema,
}).readonly();

const magpieQuotaSchema = z.strictObject({
  gateway_origin: text(2048).refine((value) => {
    const url = URL.parse(value);
    return url !== null &&
      url.username === "" && url.password === "" &&
      url.pathname === "/" && url.search === "" && url.hash === "" &&
      (url.protocol === "https:" ||
        (url.protocol === "http:" &&
          ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname)));
  }, "quota_gateway_origin_required"),
  provider: text(64),
  token_env: environmentNameSchema.optional(),
}).readonly();

export const publicMcpEndpointSchema = text(2048).refine((endpoint) => {
  const url = URL.parse(endpoint);
  return url !== null && url.protocol === "https:" &&
    url.username === "" && url.password === "" && url.search === "" && url.hash === "";
}, "mcp_endpoint_must_be_https_without_credentials_query_or_fragment");

const publicMcpWorkbenchSchema = publicMcpResourceSchema.extend({
  workbench_arguments: z.record(z.string(), mcpToolArgumentsSchema).optional(),
});
const publicMcpServerSchema = z.union([
  publicMcpWorkbenchSchema.extend({ endpoint: publicMcpEndpointSchema }),
  publicMcpWorkbenchSchema.extend({ project_server: text(128) }),
]).refine(({ tools, workbench_arguments }) =>
  Object.keys(workbench_arguments ?? {}).every((tool) => tools.includes(tool)),
"workbench_arguments_require_registered_tools").readonly();

/** 私密来源可以连接本机 Magpie；其他地址仍必须是固定 HTTPS origin。 */
export const privateMcpEndpointSchema = text(2048).refine((endpoint) => {
  const url = URL.parse(endpoint);
  if (url === null || url.username !== "" || url.password !== "" ||
      url.search !== "" || url.hash !== "") {
    return false;
  }
  if (url.protocol === "https:") return true;
  return url.protocol === "http:" &&
    ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname);
}, "private_mcp_endpoint_must_be_https_or_loopback_http");

const privateMcpServerSchema = z.union([
  publicMcpResourceSchema.extend({
    endpoint: privateMcpEndpointSchema,
    auth: magpieGatewayAuthSchema.optional(),
  }),
  publicMcpResourceSchema.extend({
    project_server: text(128),
    auth: magpieGatewayAuthSchema.optional(),
  }),
]).readonly();

const privatePcFolderSchema = z.strictObject({
  id: z.string().regex(PROFILE_ID_PATTERN),
  path: absolutePath.refine((path) => !/^[\\/]{2}/u.test(path) &&
    !path.slice(2).includes(":") && resolve(path) !== parse(resolve(path)).root,
  "local_shared_folder_required"),
  label: text(120).optional(),
}).readonly();

const calendarOptionsSchema = z.strictObject({
  time_zone: text(64).refine((zone) => {
    try { new Intl.DateTimeFormat("en", { timeZone: zone }); return true; }
    catch { return false; }
  }, "invalid_calendar_time_zone"),
  allow_proactive_context: z.boolean().default(false),
  suggest_upcoming: z.boolean().default(false),
});
const privateCalendarSchema = z.union([
  calendarOptionsSchema.extend({
    path: absolutePath.refine((path) => !/^[\\/]{2}/u.test(path) &&
      !path.slice(2).includes(":") && /\.ics$/iu.test(path), "local_calendar_file_required"),
  }),
  calendarOptionsSchema.extend({ source: z.literal("canvas"), lookahead_days: z.number().int().min(1).max(14).default(1) }),
]).readonly();

const privateAudioSchema = z.strictObject({ endpoint: privateAudioEndpointSchema }).readonly();
const privateVideoSchema = z.strictObject({
  ffmpeg_path: absolutePath.refine((path) => !/^[\\/]{2}/u.test(path) && !path.slice(2).includes(":"),
    "local_ffmpeg_path_required"),
}).readonly();

const feishuOAuthConfigSchema = z.strictObject({
  client_id: text(256).regex(/^cli_[A-Za-z0-9_-]+$/u, "invalid_feishu_client_id"),
  expected_account_id: text(256).regex(/^ou_[A-Za-z0-9_-]+$/u, "invalid_feishu_open_id"),
  scopes: z.array(text(200)).min(1).max(32).readonly().refine(
    (scopes) => new Set(scopes).size === scopes.length,
    "duplicate_feishu_scope",
  ).refine(
    (scopes) => scopes.includes("offline_access"),
    "feishu_offline_access_required",
  ),
}).readonly();

export const PRIVATE_SKILL_MARKDOWN_MAX_BYTES = 64 * 1024;

export const privateSkillFileSourceSchema = privateSkillSnapshotSchema.pick({
  resource_id: true,
  version: true,
  purpose: true,
}).extend({
  path: absolutePath.refine((path) => !/^[\\/]{2}/u.test(path) &&
    !path.slice(2).includes(":") && /[\\/]SKILL\.md$/iu.test(path), "local_skill_markdown_required"),
});

const privateSkillFileSchema = privateSkillFileSourceSchema.extend({
  byte_length: z.int().min(1).max(PRIVATE_SKILL_MARKDOWN_MAX_BYTES),
  digest_sha256: resourceDigestSchema,
}).readonly();

const codexDelegationSchema = z.strictObject({
  executable: absolutePath,
  profile_directory: absolutePath,
  working_directory: absolutePath,
  profile_id: z.string().regex(PROFILE_ID_PATTERN),
  permission_profile: text(128),
  magpie_sessions_endpoint: text(1_024).optional(),
  magpie_sessions_timeout_ms: z.number().int().min(1_000).max(60_000).optional(),
  snapshots: z.array(z.strictObject({
    snapshot_id: delegationTaskSchema.shape.snapshot_id,
    snapshot_label: text(200),
    root: absolutePath,
    files: z.array(delegationTaskSchema.shape.files.element.omit({ version: true })).max(2_000),
  })).min(1).refine(
    (snapshots) => new Set(snapshots.map(({ snapshot_id }) => snapshot_id)).size === snapshots.length,
    "duplicate_snapshot_id",
  ),
});

const configSchema = z.strictObject({
  data_root: absolutePath,
  mobile: personalAgentMobileConfigSchema,
  tailscale: tailscaleSchema,
  codex_delegation: codexDelegationSchema.optional(),
  public_mcp: z.array(publicMcpServerSchema).readonly().optional(),
  public_mcp_project_file: absolutePath.optional(),
  public_quota: magpieQuotaSchema.optional(),
  private_mcp: z.array(privateMcpServerSchema).readonly().optional(),
  private_mcp_project_file: absolutePath.optional(),
  private_skill_files: z.array(privateSkillFileSchema).max(PRIVATE_SKILL_MAX_SNAPSHOTS).readonly().refine(
    (files) => new Set(files.map(({ resource_id }) => resource_id)).size === files.length,
    "duplicate_private_skill_id",
  ).optional(),
  private_pc_folders: z.array(privatePcFolderSchema).max(8).readonly().refine(
    (folders) => new Set(folders.map(({ id }) => id)).size === folders.length,
    "duplicate_pc_folder_id",
  ).optional(),
  private_calendar: privateCalendarSchema.optional(),
  proactive_research_scope: z.enum(["all", "calendar_only"]).optional(),
  private_audio: privateAudioSchema.optional(),
  private_voice_transcription: privateVoiceTranscriptionSchema.optional(),
  private_speech: privateSpeechSchema.optional(),
  private_video: privateVideoSchema.optional(),
  canvas_read: z.boolean().optional(),
  improvement_review_request_id: improvementRequestSchema.shape.request_id.optional(),
  feishu_oauth: feishuOAuthConfigSchema.optional(),
  pi: z.strictObject({
    public: publicProfileSchema,
    private: privateProfileSchema,
  }),
}).refine((value) => value.public_mcp_project_file !== undefined ||
  !value.public_mcp?.some((entry) => "project_server" in entry), {
  path: ["public_mcp_project_file"], message: "mcp_project_file_required",
}).refine((value) => value.private_mcp_project_file !== undefined ||
  !value.private_mcp?.some((entry) => "project_server" in entry), {
  path: ["private_mcp_project_file"], message: "mcp_project_file_required",
}).refine(({ public_mcp, private_mcp }) => {
  const publicIds = new Set(public_mcp?.map(({ resource_id }) => resource_id));
  return !private_mcp?.some(({ resource_id }) => publicIds.has(resource_id));
}, {
  path: ["private_mcp"], message: "mcp_resource_id_used_in_both_catalogs",
}).refine(({ pi }) => {
  const directory = pi.public.magpie_config_dir;
  if (directory === undefined) return true;
  const managedFiles = new Set(["models.json", "auth.json"].map((name) => comparablePath(join(directory, name))));
  return [pi.public.models_path, pi.public.auth_path, pi.private.models_path, pi.private.auth_path]
    .every((path) => path === null || !managedFiles.has(comparablePath(path)));
}, {
  path: ["pi", "public", "magpie_config_dir"], message: "magpie_public_files_must_be_separate",
});

const rehearsalProfileSchema = privateProfileFields
  .omit({ cwd: true, agent_dir: true })
  .readonly()
  .superRefine(validatePrivateModels);

const rehearsalConfigSchema = z.strictObject({
  mobile: personalAgentMobileConfigSchema,
  tailscale: tailscaleSchema,
  private_audio: privateAudioSchema.optional(),
  private_voice_transcription: privateVoiceTranscriptionSchema.optional(),
  private_speech: privateSpeechSchema.optional(),
  private_video: privateVideoSchema.optional(),
  codex_delegation: codexDelegationSchema.optional(),
  pi: z.strictObject({ private: rehearsalProfileSchema }),
});
const rehearsalInputSchema = z.union([rehearsalConfigSchema, configSchema]);

export type PersonalAgentRehearsalConfig = z.infer<typeof rehearsalConfigSchema>;
export type PersonalAgentRehearsalCodexConfig = z.infer<typeof codexDelegationSchema>;

export type PersonalAgentPublicProfileConfig =
  z.infer<typeof publicProfileSchema>;
export type PersonalAgentPrivateProfileConfig =
  z.infer<typeof privateProfileSchema>;
export type PersonalAgentPrivateModelConfig =
  z.infer<typeof privateModelSchema>;
export type PersonalAgentTailscaleConfig = z.infer<typeof tailscaleSchema>;
export type PersonalAgentMobileConfig = z.infer<typeof personalAgentMobileConfigSchema>;
export type PersonalAgentPublicMcpConfig = z.infer<typeof publicMcpServerSchema>;
export type PersonalAgentPublicQuotaConfig = z.infer<typeof magpieQuotaSchema>;
export type PersonalAgentPrivateMcpConfig = z.infer<typeof privateMcpServerSchema>;
export type PersonalAgentPrivateSkillFileConfig = z.infer<typeof privateSkillFileSchema>;
export type PersonalAgentPrivatePcFolderConfig = z.infer<typeof privatePcFolderSchema>;
export type PersonalAgentFeishuOAuthConfig = z.infer<typeof feishuOAuthConfigSchema>;

export interface PersonalAgentHostConfig {
  readonly canvas_read?: boolean | undefined;
  readonly improvement_review_request_id?: string | undefined;
  readonly data_root: string;
  readonly mobile: PersonalAgentMobileConfig;
  readonly tailscale: PersonalAgentTailscaleConfig;
  readonly codex_delegation?: PersonalAgentRehearsalCodexConfig | undefined;
  readonly public_mcp?: readonly PersonalAgentPublicMcpConfig[] | undefined;
  readonly public_mcp_project_file?: string | undefined;
  readonly public_quota?: PersonalAgentPublicQuotaConfig | undefined;
  readonly private_mcp?: readonly PersonalAgentPrivateMcpConfig[] | undefined;
  readonly private_mcp_project_file?: string | undefined;
  readonly private_skill_files?: readonly PersonalAgentPrivateSkillFileConfig[] | undefined;
  readonly private_pc_folders?: readonly PersonalAgentPrivatePcFolderConfig[] | undefined;
  readonly private_calendar?: z.output<typeof privateCalendarSchema> | undefined;
  readonly proactive_research_scope?: "all" | "calendar_only" | undefined;
  readonly private_audio?: { readonly endpoint: string } | undefined;
  readonly private_voice_transcription?: PrivateVoiceTranscriptionConfig | undefined;
  readonly private_speech?: PrivateSpeechConfig | undefined;
  readonly private_video?: { readonly ffmpeg_path: string } | undefined;
  readonly feishu_oauth?: PersonalAgentFeishuOAuthConfig | undefined;
  readonly pi: {
    readonly public: PersonalAgentPublicProfileConfig;
    readonly private: PersonalAgentPrivateProfileConfig;
  };
}

function isTailscaleIPv4(host: string): boolean {
  const match = /^100\.([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})$/u.exec(host);
  if (match === null) return false;
  const octets = match.slice(1).map(Number);
  return octets.every((octet) => octet >= 0 && octet <= 255) &&
    (octets[0] ?? 0) >= 64 && (octets[0] ?? 255) <= 127;
}

function validateMobileAddress(mobile: PersonalAgentMobileConfig): void {
  if (Number(new URL(mobile.origin).port || 443) !== mobile.port) {
    throw new Error("mobile.origin must use mobile.port");
  }
  if (!isTailscaleIPv4(mobile.bind_host)) {
    throw new Error("mobile.bind_host must be a Tailscale IPv4 address");
  }
}

export function parsePersonalAgentRehearsalConfig(input: unknown): PersonalAgentRehearsalConfig {
  const parsed = rehearsalInputSchema.parse(input);
  const {
    mobile,
    tailscale,
    pi,
    private_audio,
    private_voice_transcription,
    private_speech,
    private_video,
  } = parsed;
  validateMobileAddress(mobile);
  const {
    profile_id,
    provider,
    model,
    models,
    default_model_id,
    auth_path,
    models_path,
  } = pi.private;
  return {
    mobile,
    tailscale,
    ...(private_audio === undefined ? {} : { private_audio }),
    ...(private_voice_transcription === undefined ? {} : { private_voice_transcription }),
    ...(private_speech === undefined ? {} : { private_speech }),
    ...(private_video === undefined ? {} : { private_video }),
    ...("codex_delegation" in parsed && parsed.codex_delegation !== undefined
      ? { codex_delegation: parsed.codex_delegation }
      : {}),
    pi: {
      private: {
        profile_id,
        provider,
        model,
        ...(models === undefined ? {} : { models }),
        ...(default_model_id === undefined ? {} : { default_model_id }),
        auth_path,
        models_path,
      },
    },
  };
}

export function parsePersonalAgentHostConfig(input: unknown): PersonalAgentHostConfig {
  const parsed = configSchema.parse(input);
  validateMobileAddress(parsed.mobile);
  return Object.freeze({
    data_root: parsed.data_root,
    mobile: Object.freeze({ ...parsed.mobile }),
    tailscale: Object.freeze({
      ...parsed.tailscale,
      peer: Object.freeze({ ...parsed.tailscale.peer }),
    }),
    ...(parsed.codex_delegation === undefined ? {} : { codex_delegation: parsed.codex_delegation }),
    ...(parsed.public_mcp === undefined ? {} : { public_mcp: parsed.public_mcp }),
    ...(parsed.public_mcp_project_file === undefined ? {} : { public_mcp_project_file: parsed.public_mcp_project_file }),
    ...(parsed.public_quota === undefined ? {} : { public_quota: Object.freeze({ ...parsed.public_quota }) }),
    ...(parsed.private_mcp === undefined ? {} : { private_mcp: parsed.private_mcp }),
    ...(parsed.private_mcp_project_file === undefined
      ? {}
      : { private_mcp_project_file: parsed.private_mcp_project_file }),
    ...(parsed.private_skill_files === undefined ? {} : { private_skill_files: parsed.private_skill_files }),
    ...(parsed.private_pc_folders === undefined ? {} : { private_pc_folders: parsed.private_pc_folders }),
    ...(parsed.private_calendar === undefined ? {} : { private_calendar: parsed.private_calendar }),
    ...(parsed.proactive_research_scope === undefined ? {} : { proactive_research_scope: parsed.proactive_research_scope }),
    ...(parsed.private_audio === undefined ? {} : { private_audio: parsed.private_audio }),
    ...(parsed.private_voice_transcription === undefined
      ? {}
      : { private_voice_transcription: parsed.private_voice_transcription }),
    ...(parsed.private_speech === undefined ? {} : { private_speech: parsed.private_speech }),
    ...(parsed.private_video === undefined ? {} : { private_video: parsed.private_video }),
    ...(parsed.canvas_read === undefined ? {} : { canvas_read: parsed.canvas_read }),
    ...(parsed.improvement_review_request_id === undefined ? {}
      : { improvement_review_request_id: parsed.improvement_review_request_id }),
    ...(parsed.feishu_oauth === undefined ? {} : {
      feishu_oauth: Object.freeze({
        ...parsed.feishu_oauth,
        scopes: Object.freeze([...parsed.feishu_oauth.scopes]),
      }),
    }),
    pi: Object.freeze({
      public: Object.freeze({ ...parsed.pi.public }),
      private: Object.freeze({ ...parsed.pi.private }),
    }),
  });
}
