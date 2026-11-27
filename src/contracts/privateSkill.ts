/**
 * NEXT-10：private Skill 内容加载边界的离线契约。
 *
 * 快照由宿主显式登记：用途固定、出口固定、文件清单与聚合摘要绑定，结构
 * 拒绝任何额外字段。契约本身不读取目录、不导入桌面工具或配置、不携带
 * 凭据；是否能加载仍由运行时保持为“空 ResourceLoader”。
 */

import { z } from "zod";
import {
  resourceDigestSchema,
  resourceIdentifierSchema,
  resourceRelativePathSchema,
  resourceVersionSchema,
} from "./resources.js";

const CONTROL_CHARACTER_PATTERN = /[\u0000-\u001f\u007f]/u;

export const PRIVATE_SKILL_MAX_SNAPSHOTS = 64;
export const PRIVATE_SKILL_MAX_FILES = 200;
export const PRIVATE_SKILL_MAX_FILE_BYTES = 8 * 1024 * 1024;
export const PRIVATE_SKILL_MAX_CONTENT_BYTES = 64 * 1024 * 1024;
/** 合成来源读取上限；超时只表示本次未完成，不自动重试。 */
export const PRIVATE_SKILL_READ_TIMEOUT_MS = 10_000;

/** 当前边界只允许这一个固定出口；任何其他组合都在构造期被拒绝。 */
export const PRIVATE_SKILL_EGRESS = Object.freeze({
  model: "local_only" as const,
  tool_results: "local_only" as const,
  network: "none" as const,
  external_write: "none" as const,
});

export const privateSkillEgressSchema = z.strictObject({
  model: z.literal("local_only"),
  tool_results: z.literal("local_only"),
  network: z.literal("none"),
  external_write: z.literal("none"),
});

const privateSkillPurposeSchema = z
  .string()
  .min(1)
  .max(500)
  .refine(
    (value) => !CONTROL_CHARACTER_PATTERN.test(value),
    "invalid_text",
  );

const privateSkillFileSchema = z.strictObject({
  path: resourceRelativePathSchema,
  byte_length: z.number().int().min(1).max(PRIVATE_SKILL_MAX_FILE_BYTES),
  digest_sha256: resourceDigestSchema,
});

export const privateSkillSnapshotSchema = z.strictObject({
  resource_id: resourceIdentifierSchema,
  version: resourceVersionSchema,
  /** 文件清单的聚合摘要，必须与 `privateSkillSnapshotDigest` 一致。 */
  content_digest: resourceDigestSchema,
  /** 用途固定文本；调用方必须原样声明，不能扩写。 */
  purpose: privateSkillPurposeSchema,
  egress: privateSkillEgressSchema,
  files: z.array(privateSkillFileSchema).min(1).max(PRIVATE_SKILL_MAX_FILES),
  max_content_bytes: z
    .number()
    .int()
    .min(1)
    .max(PRIVATE_SKILL_MAX_CONTENT_BYTES),
});

export const privateSkillSnapshotsSchema = z
  .array(privateSkillSnapshotSchema)
  .max(PRIVATE_SKILL_MAX_SNAPSHOTS);

export const privateSkillVerifyInputSchema = z.strictObject({
  resource_id: resourceIdentifierSchema,
  version: resourceVersionSchema,
  purpose: privateSkillPurposeSchema,
});

export const privateSkillLoadInputSchema = privateSkillVerifyInputSchema;

export type PrivateSkillSnapshot = z.infer<typeof privateSkillSnapshotSchema>;
export type PrivateSkillVerifyInput = z.infer<
  typeof privateSkillVerifyInputSchema
>;

/** 文件级拒绝原因；顺序与纯校验的检查顺序一致。 */
export const PRIVATE_SKILL_REJECTION_REASONS = [
  "purpose_mismatch",
  "duplicate_file",
  "missing_file",
  "length_mismatch",
  "digest_mismatch",
  "content_too_large",
  "unexpected_file",
] as const;
export type PrivateSkillRejectionReason =
  (typeof PRIVATE_SKILL_REJECTION_REASONS)[number];

/**
 * 核验结果只含计数与固定布尔/枚举，不返回文件路径、用途正文或内容。
 * `verified` 只表示字节与已登记清单一致，仍不代表已加载到模型。
 */
export type PrivateSkillVerifyResult =
  | {
      readonly outcome: "verified";
      readonly resource_id: string;
      readonly version: string;
      readonly purpose_pinned: true;
      readonly egress: "local_only";
      readonly file_count: number;
      readonly total_bytes: number;
    }
  | {
      readonly outcome: "rejected";
      readonly resource_id: string;
      readonly version: string;
      readonly reason: PrivateSkillRejectionReason;
    };

export interface PrivateSkillSnapshotSummary {
  readonly resource_id: string;
  readonly version: string;
  readonly file_count: number;
  readonly total_bytes: number;
  readonly purpose_pinned: true;
  readonly egress: "local_only";
}

/**
 * 工作台/演示只读视图。
 *
 * `loader` 固定为 `empty`；本切片没有任何路径会返回内容或改变该值。
 */
export interface PrivateSkillBoundaryView {
  readonly configured: boolean;
  readonly loader: "empty";
  readonly secret_import: "none";
  readonly desktop_discovery: "none";
  /** 快照是否已与宿主审查过的离线目录逐项绑定。 */
  readonly catalog_bound: boolean;
  readonly snapshot_count: number;
  readonly snapshots: readonly PrivateSkillSnapshotSummary[];
}
