/**
 * E1-f-1：离线 MCP / Skill 目录清单与校验。
 *
 * 本切片只登记宿主显式提供的候选清单：不扫描目录、不导入桌面会话、
 * 不启动 MCP、不读取 Skill 文件、不执行脚本，也不登记秘密字段。
 * 结构校验拒绝额外字段；跨字段范围由 `ResourceCatalog` 复核。
 */

import { z } from "zod";

export const RESOURCE_KINDS = ["mcp_server", "skill"] as const;
export type ResourceKind = (typeof RESOURCE_KINDS)[number];

export const RESOURCE_LANES = ["public", "private"] as const;
export type ResourceLane = (typeof RESOURCE_LANES)[number];

export const MCP_TRANSPORTS = ["stdio", "https"] as const;
export type McpTransport = (typeof MCP_TRANSPORTS)[number];

/** 目录登记只表示“已收录”，不等于批准启用。 */
export const RESOURCE_REVIEW_STATES = ["unreviewed"] as const;
export type ResourceReviewState = (typeof RESOURCE_REVIEW_STATES)[number];

const CONTROL_CHARACTER_PATTERN = /[\u0000-\u001f\u007f]/u;
const IDENTIFIER_PATTERN = /^[a-z0-9][a-z0-9._-]{0,127}$/u;
const VERSION_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/u;
const DIGEST_PATTERN = /^[0-9a-f]{64}$/u;
const TOOL_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u;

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

function isSafeRelativePath(value: string): boolean {
  if (value.length === 0 || value.length > 512) {
    return false;
  }
  if (
    value.startsWith("/") ||
    value.startsWith("\\") ||
    /^[A-Za-z]:/u.test(value) ||
    value.includes("\\") ||
    CONTROL_CHARACTER_PATTERN.test(value)
  ) {
    return false;
  }
  return value
    .split("/")
    .every((segment) => segment.length > 0 && segment !== "." && segment !== "..");
}

function isAbsoluteCommandPath(value: string): boolean {
  if (value.length === 0 || value.length > 1024) {
    return false;
  }
  if (CONTROL_CHARACTER_PATTERN.test(value)) {
    return false;
  }
  return (
    /^[A-Za-z]:[\\/]/u.test(value) ||
    value.startsWith("\\\\") ||
    value.startsWith("/")
  );
}

function isFixedMcpOrigin(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      url.username === "" &&
      url.password === "" &&
      url.pathname === "/" &&
      url.search === "" &&
      url.hash === "" &&
      !url.hostname.includes("*") &&
      (url.protocol === "https:" ||
        (url.protocol === "http:" &&
          ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname)))
    );
  } catch {
    return false;
  }
}

export const resourceIdentifierSchema = z
  .string()
  .regex(IDENTIFIER_PATTERN, "invalid_identifier");
export const resourceVersionSchema = z
  .string()
  .regex(VERSION_PATTERN, "invalid_version");
export const resourceDigestSchema = z
  .string()
  .regex(DIGEST_PATTERN, "invalid_digest");
export const resourceRelativePathSchema = z
  .string()
  .min(1)
  .max(512)
  .refine(isSafeRelativePath, "invalid_relative_path");

const mcpCommandSchema = z.strictObject({
  absolute_path: z
    .string()
    .min(1)
    .max(1024)
    .refine(isAbsoluteCommandPath, "invalid_absolute_path"),
  args: z.array(safeText(256)).max(32),
});

/** NEXT-09：传输环境键只允许大写字母、数字与下划线。 */
export const MCP_ENV_KEY_PATTERN = /^[A-Z][A-Z0-9_]{0,63}$/u;

/**
 * NEXT-09：秘密不经子进程环境传递。
 *
 * 认证应走代理或受限连接器回调；目录声明这些名称一律拒绝，避免把宿主
 * 环境中的凭据复制进传输进程。
 */
const FORBIDDEN_ENV_KEY_PARTS = [
  "TOKEN",
  "SECRET",
  "PASSWORD",
  "PASSWD",
  "API_KEY",
  "APIKEY",
  "COOKIE",
  "CREDENTIAL",
  "PRIVATE_KEY",
] as const;

function isForbiddenEnvKey(value: string): boolean {
  const upper = value.toUpperCase();
  return FORBIDDEN_ENV_KEY_PARTS.some((part) => upper.includes(part));
}

const mcpEnvKeySchema = z
  .string()
  .regex(MCP_ENV_KEY_PATTERN, "invalid_environment_key")
  .refine((value) => !isForbiddenEnvKey(value), "forbidden_environment_key");

export const mcpServerCatalogEntrySchema = z.strictObject({
  kind: z.literal("mcp_server"),
  resource_id: resourceIdentifierSchema,
  version: resourceVersionSchema,
  source: safeText(256),
  content_digest: resourceDigestSchema,
  protocol_version: safeText(64),
  transport: z.enum(MCP_TRANSPORTS),
  command: mcpCommandSchema.optional(),
  origin: z
    .string()
    .max(256)
    .refine(isFixedMcpOrigin, "invalid_origin")
    .optional(),
  tools: z.array(z.string().regex(TOOL_NAME_PATTERN, "invalid_tool_name")).min(1).max(64),
  lane: z.enum(RESOURCE_LANES),
  data_categories: z.array(safeText(64)).min(1).max(16),
  timeout_ms: z.number().int().min(100).max(120_000),
  max_response_bytes: z.number().int().min(1024).max(16 * 1024 * 1024),
  /** 可选：传输启动时允许逐键构造的环境变量名；值不进入目录。 */
  env_keys: z.array(mcpEnvKeySchema).max(32).optional(),
});

const skillFileSchema = z.strictObject({
  path: resourceRelativePathSchema,
  byte_length: z.number().int().min(1).max(8 * 1024 * 1024),
  digest_sha256: resourceDigestSchema,
});

const skillSchema = z.strictObject({
  kind: z.literal("skill"),
  resource_id: resourceIdentifierSchema,
  version: resourceVersionSchema,
  source: safeText(256),
  content_digest: resourceDigestSchema,
  lane: z.enum(RESOURCE_LANES),
  purpose: safeText(500),
  files: z.array(skillFileSchema).min(1).max(200),
  dependencies: z.array(resourceIdentifierSchema).max(32),
  max_content_bytes: z.number().int().min(1).max(64 * 1024 * 1024),
});

export const resourceCatalogEntrySchema = z.discriminatedUnion("kind", [
  mcpServerCatalogEntrySchema,
  skillSchema,
]);

export type McpCommandCatalog = z.infer<typeof mcpCommandSchema>;
export type McpServerCatalogEntry = z.infer<typeof mcpServerCatalogEntrySchema>;
export type SkillFileCatalogEntry = z.infer<typeof skillFileSchema>;
export type SkillCatalogEntry = z.infer<typeof skillSchema>;
export type ResourceCatalogEntry = z.infer<typeof resourceCatalogEntrySchema>;

/** 只读摘要：不复制命令参数、来源路径、文件路径或依赖清单。 */
export interface CatalogResourceSummary {
  readonly kind: ResourceKind;
  readonly resource_id: string;
  readonly version: string;
  readonly lane: ResourceLane;
  readonly review_state: ResourceReviewState;
  readonly content_digest: string;
  readonly transport?: McpTransport | undefined;
  readonly protocol_version?: string | undefined;
  readonly tool_count?: number | undefined;
  readonly file_count?: number | undefined;
  readonly total_bytes?: number | undefined;
}

/** E1-f-2：MCP 运行参数只允许标量与标量数组，避免任意嵌套对象进入端口。 */
export type McpArgumentScalar = string | number | boolean | null;
export type McpArgumentValue = McpArgumentScalar | readonly McpArgumentScalar[];
export type McpToolArguments = Readonly<Record<string, McpArgumentValue>>;

const ARGUMENT_NAME_PATTERN = /^[A-Za-z0-9_.-]{1,64}$/u;

const mcpArgumentScalarSchema = z.union([
  z
    .string()
    .max(512)
    .refine((value) => !value.includes("\u0000"), "invalid_text"),
  z.number().refine(Number.isFinite, "invalid_number"),
  z.boolean(),
  z.null(),
]);

const mcpArgumentValueSchema = z.union([
  mcpArgumentScalarSchema,
  z.array(mcpArgumentScalarSchema).max(32),
]);

export const mcpToolArgumentsSchema = z
  .record(
    z.string().regex(ARGUMENT_NAME_PATTERN, "invalid_argument_name"),
    mcpArgumentValueSchema,
  )
  .refine((value) => Object.keys(value).length <= 32, "too_many_arguments");

export const publicMcpToolCallInputSchema = z.strictObject({
  resource_id: resourceIdentifierSchema,
  version: resourceVersionSchema,
  tool: z.string().regex(TOOL_NAME_PATTERN, "invalid_tool_name"),
  arguments: mcpToolArgumentsSchema,
});

export const skillLoadInputSchema = z.strictObject({
  resource_id: resourceIdentifierSchema,
  version: resourceVersionSchema,
});

/** E1-f-3：比较同一资源两个已登记版本的离线差异。 */
export const resourceVersionDiffInputSchema = z.strictObject({
  kind: z.enum(RESOURCE_KINDS),
  resource_id: resourceIdentifierSchema,
  from_version: resourceVersionSchema,
  to_version: resourceVersionSchema,
});

/** 只读工具结果：只含安全标识、合成文本与实际字节数。 */
export interface PublicMcpToolResult {
  readonly resource_id: string;
  readonly version: string;
  readonly tool: string;
  readonly content: string;
  readonly byte_length: number;
}

export const SKILL_LOAD_REJECTION_REASONS = [
  "duplicate_file",
  "missing_file",
  "unexpected_file",
  "length_mismatch",
  "digest_mismatch",
] as const;
export type SkillLoadRejectionReason =
  (typeof SKILL_LOAD_REJECTION_REASONS)[number];

export type SkillLoadResult =
  | {
      readonly outcome: "loaded";
      readonly resource_id: string;
      readonly version: string;
      readonly purpose: string;
      readonly file_count: number;
      readonly total_bytes: number;
      /** 按目录文件顺序拼接的知识上下文；只在调用方本地使用。 */
      readonly text: string;
    }
  | {
      readonly outcome: "rejected";
      readonly resource_id: string;
      readonly version: string;
      readonly reason: SkillLoadRejectionReason;
    };

/** 运行时描述符不含命令、origin、source 或用途之外的内容。 */
export interface McpRuntimeDescriptor {
  readonly resource_id: string;
  readonly version: string;
  readonly lane: ResourceLane;
  /** E1-f-6：激活台账按目录摘要绑定，运行时在调用端口前复核。 */
  readonly content_digest: string;
  readonly tools: readonly string[];
  readonly timeout_ms: number;
  readonly max_response_bytes: number;
  /** NEXT-09：允许逐键构造的环境变量名；空表示不传任何环境。 */
  readonly env_keys: readonly string[];
}

export interface SkillRuntimeFile {
  readonly path: string;
  readonly byte_length: number;
  readonly digest_sha256: string;
}

export interface SkillRuntimeDescriptor {
  readonly resource_id: string;
  readonly version: string;
  readonly lane: ResourceLane;
  readonly content_digest: string;
  readonly purpose: string;
  readonly files: readonly SkillRuntimeFile[];
}

export type ResourceRuntimeState = "configured" | "unavailable";

/** 只表示宿主是否注入只读端口，不代表批准启用或已启动。 */
export interface ResourceRuntimeSummary {
  readonly kind: ResourceKind;
  readonly resource_id: string;
  readonly version: string;
  readonly runtime_state: ResourceRuntimeState;
  readonly tool_count?: number | undefined;
  readonly file_count?: number | undefined;
}

/**
 * E1-f-3：版本差异只报告稳定变更码。
 *
 * 命令、origin、用途正文、文件路径与依赖标识不进入差异结果；只给出是否
 * 变化或计数，避免把目录摘要刻意隐藏的字段重新暴露。
 */
export type ResourceVersionChange =
  | Readonly<{ code: "content_digest_changed"; from: string; to: string }>
  | Readonly<{ code: "lane_changed"; from: ResourceLane; to: ResourceLane }>
  | Readonly<{ code: "transport_changed"; from: McpTransport; to: McpTransport }>
  | Readonly<{ code: "protocol_version_changed"; from: string; to: string }>
  | Readonly<{ code: "command_changed" }>
  | Readonly<{ code: "origin_changed" }>
  | Readonly<{ code: "env_keys_changed"; added: number; removed: number }>
  | Readonly<{
      code: "tools_changed";
      added: readonly string[];
      removed: readonly string[];
    }>
  | Readonly<{
      code: "data_categories_changed";
      added: readonly string[];
      removed: readonly string[];
    }>
  | Readonly<{ code: "timeout_changed"; from: number; to: number }>
  | Readonly<{ code: "max_response_bytes_changed"; from: number; to: number }>
  | Readonly<{ code: "purpose_changed" }>
  | Readonly<{
      code: "files_changed";
      added: number;
      removed: number;
      modified: number;
    }>
  | Readonly<{ code: "dependencies_changed"; added: number; removed: number }>
  | Readonly<{ code: "max_content_bytes_changed"; from: number; to: number }>;

export interface ResourceVersionDiff {
  readonly kind: ResourceKind;
  readonly resource_id: string;
  readonly from_version: string;
  readonly to_version: string;
  readonly content_changed: boolean;
  /** 任一差异都需要重新审查；空差异仍不代表批准启用。 */
  readonly review_required: boolean;
  readonly changes: readonly ResourceVersionChange[];
}

/**
 * E1-f-4：资源就绪诊断。
 *
 * 只汇总目录登记与端口装配状态，不调用端口、不读取内容，也不表示已批准
 * 启用。启用/禁用需要独立的激活协议，本切片明确报告不可用。
 */
export const RESOURCE_DIAGNOSTIC_CODES = [
  "review_pending",
  "runtime_unavailable",
  "private_lane_load_disabled",
  "version_choice_required",
] as const;
export type ResourceDiagnosticCode =
  (typeof RESOURCE_DIAGNOSTIC_CODES)[number];

export interface ResourceDiagnostic {
  readonly kind: ResourceKind;
  readonly resource_id: string;
  readonly version: string;
  readonly review_state: ResourceReviewState;
  readonly runtime_state: ResourceRuntimeState;
  /** 同一 kind + resource_id 已登记的版本数。 */
  readonly version_count: number;
  readonly issues: readonly ResourceDiagnosticCode[];
}

export interface ResourceDiagnosticsSummary {
  readonly total: number;
  readonly mcp_servers: number;
  readonly skills: number;
  readonly runtime_configured: number;
  readonly runtime_unavailable: number;
  readonly review_pending: number;
  /** public MCP 由 E1-f-6 激活台账启用；仍不启动进程或网络。 */
  readonly mcp_activation_supported: true;
  /** public Skill 由 E1-f-5 激活台账启用。 */
  readonly skill_activation_supported: true;
}

export interface ResourceDiagnostics {
  readonly summary: ResourceDiagnosticsSummary;
  readonly resources: readonly ResourceDiagnostic[];
}

/**
 * E1-f-5：A 级 public Skill 的本机激活台账。
 *
 * 只绑定已登记版本的目录摘要与单调 generation；不启动进程、不读取文件、
 * 不执行 Skill 步骤，也不为 MCP 启动真实传输。E1-f-5 只开放 public Skill；
 * E1-f-6 起同一台账也登记 public MCP 的本机启用状态与运行时门。
 */
export const RESOURCE_ACTIVATION_STATES = ["active", "disabled"] as const;
export type ResourceActivationState =
  (typeof RESOURCE_ACTIVATION_STATES)[number];

/** 激活台账键为 `kind + resource_id`；private Skill 不进入台账。 */
export const RESOURCE_ACTIVATION_KINDS = ["skill", "mcp_server"] as const;
export type ResourceActivationKind =
  (typeof RESOURCE_ACTIVATION_KINDS)[number];

const resourceActivationKindSchema = z
  .enum(RESOURCE_ACTIVATION_KINDS)
  /* 兼容 E1-f-5 的既有调用：缺省表示 Skill；MCP 必须显式声明 kind。 */
  .default("skill");

export const resourceActivateInputSchema = z.strictObject({
  kind: resourceActivationKindSchema,
  resource_id: resourceIdentifierSchema,
  version: resourceVersionSchema,
  content_digest: resourceDigestSchema,
  expected_generation: z.number().int().min(0).max(1_000_000),
});

export const resourceDisableInputSchema = z.strictObject({
  kind: resourceActivationKindSchema,
  resource_id: resourceIdentifierSchema,
  version: resourceVersionSchema,
  expected_generation: z.number().int().min(1).max(1_000_000),
});

/** 持久化的当前激活状态；每次状态变化递增 generation。 */
export interface ResourceActivationRecord {
  readonly kind: ResourceActivationKind;
  readonly resource_id: string;
  readonly version: string;
  readonly content_digest: string;
  readonly state: ResourceActivationState;
  readonly generation: number;
  readonly approved_by: string;
  readonly approved_at: string;
  readonly updated_at: string;
}

/** 工作台只读视图：private Skill 不参与离线激活。 */
export interface ResourceActivationView {
  readonly kind: ResourceActivationKind;
  readonly resource_id: string;
  readonly version: string;
  readonly state: ResourceActivationState | "inactive" | "unsupported";
  readonly generation: number;
  readonly approved_at?: string | undefined;
}
