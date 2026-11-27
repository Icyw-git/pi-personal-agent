/**
 * LATER-04 / S1-c 后续：B 级扩展的逐项验收契约。
 *
 * 设计约束（§8 等级表、§10、§11）：
 * - B 级是受限代码插件，必须在经验证的独立受限进程/身份与类型化 IPC 下运行，
 *   有 CPU/内存/时限与文件/网络边界，且不直接读取原始凭据；
 * - private 出口必须先有专门设计，本切片一律不允许；
 * - C 级是宿主/权限变更，不能走本验收路径，保留本机独立审查；
 * - 手机只能查看与退回，不能自授扩权，因此验收只能由本机 actor 记录。
 *
 * 本切片只校验声明与摘要：不构建、不运行、不启动进程、不探测网络。
 */

import { z } from "zod";
import {
  resourceDigestSchema,
  resourceIdentifierSchema,
} from "./resources.js";
import { EXTENSION_LEVELS, type ExtensionLevel } from "./extensionActivation.js";

const CONTROL_CHARACTER_PATTERN = /[\u0000-\u001f\u007f]/u;
const ACCEPTANCE_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/u;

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

/** B 级必须逐项验收的边界；缺一项都不能启用。 */
export const EXTENSION_ACCEPTANCE_AREAS = [
  "process_isolation",
  "typed_ipc",
  "resource_limits",
  "filesystem",
  "network",
  "credentials",
  "private_egress",
] as const;
export type ExtensionAcceptanceArea =
  (typeof EXTENSION_ACCEPTANCE_AREAS)[number];

/** `declared` 只是声明，不足以验收；必须 `verified`。 */
export const EXTENSION_ACCEPTANCE_LEVELS = ["declared", "verified"] as const;
export type ExtensionAcceptanceLevel =
  (typeof EXTENSION_ACCEPTANCE_LEVELS)[number];

export const EXTENSION_MAX_ACCEPTANCE_PERMISSIONS = 16;

const acceptanceAreaSchema = z.strictObject({
  area: z.enum(EXTENSION_ACCEPTANCE_AREAS),
  level: z.enum(EXTENSION_ACCEPTANCE_LEVELS),
  evidence_digest: resourceDigestSchema,
});

const permissionAcceptanceSchema = z.strictObject({
  capability: resourceIdentifierSchema,
  /** 逐项验收：只有显式 `true` 才算通过。 */
  accepted: z.boolean(),
  evidence_digest: resourceDigestSchema,
});

export const extensionAcceptanceSchema = z.strictObject({
  acceptance_id: z.string().regex(ACCEPTANCE_ID_PATTERN, "invalid_acceptance_id"),
  slot_id: resourceIdentifierSchema,
  level: z.enum(EXTENSION_LEVELS),
  artifact_id: resourceIdentifierSchema,
  artifact_digest: resourceDigestSchema,
  /** 本切片 B 级不接受 private 出口，固定 `none`。 */
  private_egress: z.literal("none"),
  areas: z.array(acceptanceAreaSchema).min(1).max(EXTENSION_ACCEPTANCE_AREAS.length),
  permissions: z
    .array(permissionAcceptanceSchema)
    .max(EXTENSION_MAX_ACCEPTANCE_PERMISSIONS),
  recorded_at: safeText(64),
  synthetic: z.literal(true),
});
export type ExtensionAcceptance = z.infer<typeof extensionAcceptanceSchema>;

export const EXTENSION_ACCEPTANCE_REJECTION_REASONS = [
  "slot_mismatch",
  "level_requires_host_review",
  "level_not_applicable",
  "artifact_mismatch",
  "duplicate_area",
  "area_missing",
  "level_insufficient",
  "duplicate_permission",
  "permission_not_accepted",
] as const;
export type ExtensionAcceptanceRejectionReason =
  (typeof EXTENSION_ACCEPTANCE_REJECTION_REASONS)[number];

/** 验收结果只表示“可进入本机启用审查”，不启用、不激活、不运行。 */
export type ExtensionAcceptanceRegistration =
  | {
      readonly outcome: "accepted";
      readonly acceptance_id: string;
      readonly slot_id: string;
      readonly level: "B";
      readonly artifact_id: string;
      readonly artifact_digest: string;
      readonly verified_areas: number;
      readonly accepted_permissions: number;
      readonly private_egress: "none";
      /** 只允许本机启用审查，手机不能自授。 */
      readonly approval_surface: "local_only";
      readonly grants: "none";
      readonly execution: "not_run";
      readonly synthetic: true;
    }
  | {
      readonly outcome: "rejected";
      readonly acceptance_id: string;
      readonly slot_id: string;
      readonly reason: ExtensionAcceptanceRejectionReason;
    };

export const EXTENSION_ACCEPTANCE_BLOCKERS = [
  "not_recorded",
  "level_requires_host_review",
  "area_missing",
  "level_insufficient",
  "permission_pending",
] as const;
export type ExtensionAcceptanceBlocker =
  (typeof EXTENSION_ACCEPTANCE_BLOCKERS)[number];

/** 宿主登记的 B 级目标；验收必须绑定同一工件摘要。 */
export interface ExtensionAcceptanceTarget {
  readonly slot_id: string;
  readonly level: ExtensionLevel;
  readonly artifact_id: string;
  readonly artifact_digest: string;
}

export interface ExtensionAcceptanceView {
  readonly slot_id: string;
  readonly level: ExtensionLevel;
  readonly artifact_id: string;
  readonly recorded: boolean;
  readonly accepted_areas: readonly ExtensionAcceptanceArea[];
  readonly pending_areas: readonly ExtensionAcceptanceArea[];
  readonly permissions: readonly {
    readonly capability: string;
    readonly accepted: boolean;
  }[];
  readonly private_egress: "none";
  /** 全部边界 verified 且权限逐项通过才为 true；仍不启用。 */
  readonly ready: boolean;
  readonly blockers: readonly ExtensionAcceptanceBlocker[];
  readonly approval_surface: "local_only";
  readonly grants: "none";
}

export interface ExtensionAcceptanceListView {
  readonly slots: readonly ExtensionAcceptanceView[];
  readonly ready: number;
  readonly pending: number;
  readonly requires_host_review: number;
  readonly real_execution: "not_run";
  readonly synthetic: true;
}

export const extensionAcceptanceRefSchema = z.strictObject({
  slot_id: resourceIdentifierSchema,
});
export type ExtensionAcceptanceRef = z.infer<
  typeof extensionAcceptanceRefSchema
>;

/** 持久化：每个槽位一份验收记录。 */
export const extensionAcceptanceStateSchema = z.strictObject({
  target: z.strictObject({
    slot_id: resourceIdentifierSchema,
    level: z.enum(EXTENSION_LEVELS),
    artifact_id: resourceIdentifierSchema,
    artifact_digest: resourceDigestSchema,
  }),
  acceptance: extensionAcceptanceSchema.optional(),
});
export type ExtensionAcceptanceState = z.infer<
  typeof extensionAcceptanceStateSchema
>;
