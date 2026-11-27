/**
 * NEXT-12：public provider 显式声明与工具 profile 契约。
 *
 * 声明只引用配置路径与模型标识，不包含密钥、Cookie 或环境值；本契约不读取
 * 任何配置文件、不访问网络，也不把路径回显到结果。路径绝对性、工作区约束
 * 与工具类别由纯策略在就绪检查中报告，不在解析期猜测实际部署。
 */

import { z } from "zod";

const CONTROL_CHARACTER_PATTERN = /[\u0000-\u001f\u007f]/u;
const PROFILE_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/u;

function safeText(max: number): z.ZodString {
  return z
    .string()
    .min(1)
    .max(max)
    .refine(
      (value) => !CONTROL_CHARACTER_PATTERN.test(value),
      "invalid_text",
    );
}

export const PUBLIC_TOOL_PROFILES = [
  "chat-only",
  "read-only",
  "workspace-write",
] as const;
export type PublicToolProfile = (typeof PUBLIC_TOOL_PROFILES)[number];

/** 工具类别，不是 Pi 内部工具名；只表示该 profile 允许的能力面。 */
export const PUBLIC_TOOL_CAPABILITIES = ["read", "search", "write"] as const;
export type PublicToolCapability =
  (typeof PUBLIC_TOOL_CAPABILITIES)[number];

export const publicProviderDeclarationSchema = z.strictObject({
  profile_id: z.string().regex(PROFILE_ID_PATTERN, "invalid_profile_id"),
  provider: safeText(64),
  model_id: safeText(128),
  /** 只引用路径；服务不读取、不打印、不复制其中的密钥或模型配置。 */
  auth_path: safeText(4096),
  /** null 表示使用 Pi 自带模型目录；模型实际可解析性由宿主预检核验。 */
  models_path: safeText(4096).nullable(),
  tool_profile: z.enum(PUBLIC_TOOL_PROFILES),
  /** chat-only 禁止；read-only/workspace-write 必须显式给出。 */
  workspace_root: safeText(4096).optional(),
});

export const publicProviderDeclarationsSchema = z
  .array(publicProviderDeclarationSchema)
  .max(16);

export type PublicProviderDeclaration = z.infer<
  typeof publicProviderDeclarationSchema
>;

/** 固定顺序；`ready` 仅当列表为空。 */
export const PUBLIC_PROVIDER_BLOCKERS = [
  "auth_path_not_absolute",
  "models_path_not_absolute",
  "workspace_required",
  "workspace_not_allowed",
  "workspace_not_absolute",
] as const;
export type PublicProviderBlocker =
  (typeof PUBLIC_PROVIDER_BLOCKERS)[number];

export type PublicProviderStatus = "ready" | "blocked";

export const PUBLIC_PROVIDER_QUOTA_STATUSES = [
  "ample",
  "limited",
  "exhausted",
  "unavailable",
] as const;
export type PublicProviderQuotaStatus =
  (typeof PUBLIC_PROVIDER_QUOTA_STATUSES)[number];

/** Safe projection of a Magpie kept quota snapshot for one public provider. */
export interface PublicProviderQuotaView {
  readonly status: PublicProviderQuotaStatus;
  readonly updated_at?: string | undefined;
}

export interface PublicProviderProfileReadiness {
  readonly profile_id: string;
  readonly provider: string;
  readonly model_id: string;
  readonly tool_profile: PublicToolProfile;
  readonly status: PublicProviderStatus;
  readonly blockers: readonly PublicProviderBlocker[];
  /** 该 profile 允许的工具类别；不表示已注册或已启用。 */
  readonly tools: readonly PublicToolCapability[];
  readonly workspace_scoped: boolean;
  /** public profile 不提供任何 private handle/connector 工具。 */
  readonly private_tools: "none";
  readonly config_read: "none";
  readonly credential_access: "none";
  readonly real_execution: "not_run";
  /** Only present when the host explicitly configured a public quota source. */
  readonly quota?: PublicProviderQuotaView | undefined;
}

export interface PublicProviderReadinessView {
  readonly declared: number;
  readonly ready: number;
  readonly blocked: number;
  readonly profiles: readonly PublicProviderProfileReadiness[];
  readonly config_read: "none";
  readonly credential_access: "none";
  readonly real_execution: "not_run";
  readonly quota_source: "configured" | "none";
}
