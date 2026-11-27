/**
 * LATER-02：合成改进候选的隔离边界证据契约。
 *
 * 只接受“实际测得的边界”声明：每类边界必须给出证据等级与摘要，网络与凭据
 * 还必须有明确拒绝项。worker/VM/container 名称本身不是隔离证明，声明等级
 * 不足即失败关闭。本契约不执行测试、不启动进程或虚拟机、不探测网络。
 */

import { z } from "zod";
import { resourceDigestSchema, resourceIdentifierSchema } from "./resources.js";

export const IMPROVEMENT_BOUNDARY_AREAS = [
  "filesystem",
  "network",
  "credentials",
  "process",
] as const;
export type ImprovementBoundaryArea =
  (typeof IMPROVEMENT_BOUNDARY_AREAS)[number];

/** 只有 `verified_isolated` 才算通过；`declared` 与 `measured` 都不足。 */
export const IMPROVEMENT_EVIDENCE_LEVELS = [
  "declared",
  "measured",
  "verified_isolated",
] as const;
export type ImprovementEvidenceLevel =
  (typeof IMPROVEMENT_EVIDENCE_LEVELS)[number];

/** 隔离载体只用于描述，不构成证据；`none` 表示没有任何隔离声明。 */
export const IMPROVEMENT_ISOLATION_KINDS = [
  "none",
  "host_process",
  "worker",
  "container",
  "vm",
] as const;
export type ImprovementIsolationKind =
  (typeof IMPROVEMENT_ISOLATION_KINDS)[number];

export const IMPROVEMENT_DENIAL_SURFACES = [
  "read",
  "write",
  "connect",
  "spawn",
] as const;
export type ImprovementDenialSurface =
  (typeof IMPROVEMENT_DENIAL_SURFACES)[number];

const denialSchema = z.strictObject({
  surface: z.enum(IMPROVEMENT_DENIAL_SURFACES),
  /** 实测结果：true 表示该出口实际可用，因此不是隔离证据。 */
  allowed: z.boolean(),
  evidence_digest: resourceDigestSchema,
});

const areaSchema = z.strictObject({
  area: z.enum(IMPROVEMENT_BOUNDARY_AREAS),
  level: z.enum(IMPROVEMENT_EVIDENCE_LEVELS),
  evidence_digest: resourceDigestSchema,
  denials: z.array(denialSchema).max(8),
});

export const improvementIsolationEvidenceSchema = z.strictObject({
  evidence_id: resourceIdentifierSchema,
  candidate_id: resourceIdentifierSchema,
  candidate_digest: resourceDigestSchema,
  isolation_kind: z.enum(IMPROVEMENT_ISOLATION_KINDS),
  artifact_digest: resourceDigestSchema,
  toolchain_digest: resourceDigestSchema,
  fixture_digest: resourceDigestSchema,
  measured_at: z
    .string()
    .min(1)
    .max(64)
    .refine(
      (value) => !/[\u0000-\u001f\u007f]/u.test(value),
      "invalid_timestamp",
    ),
  synthetic: z.literal(true),
  areas: z.array(areaSchema).min(1).max(4),
});

export type ImprovementDenial = z.infer<typeof denialSchema>;

export interface ImprovementBoundaryAreaEvidence {
  readonly area: ImprovementBoundaryArea;
  readonly level: ImprovementEvidenceLevel;
  readonly evidence_digest: string;
  readonly denials: readonly ImprovementDenial[];
}

export interface ImprovementIsolationEvidence {
  readonly evidence_id: string;
  readonly candidate_id: string;
  readonly candidate_digest: string;
  readonly isolation_kind: ImprovementIsolationKind;
  readonly artifact_digest: string;
  readonly toolchain_digest: string;
  readonly fixture_digest: string;
  readonly measured_at: string;
  readonly synthetic: true;
  readonly areas: readonly ImprovementBoundaryAreaEvidence[];
}

export const IMPROVEMENT_ISOLATION_REJECTION_REASONS = [
  "candidate_mismatch",
  "artifact_mismatch",
  "toolchain_mismatch",
  "fixture_mismatch",
  "duplicate_area",
  "area_missing",
  "level_insufficient",
  "denial_conflict",
  "denial_missing",
] as const;
export type ImprovementIsolationRejectionReason =
  (typeof IMPROVEMENT_ISOLATION_REJECTION_REASONS)[number];

export type ImprovementIsolationStatus =
  | "not_recorded"
  | "verified"
  | "blocked";

export interface ImprovementIsolationView {
  readonly status: ImprovementIsolationStatus;
  readonly isolation_kind?: ImprovementIsolationKind | undefined;
  readonly measured_at?: string | undefined;
  readonly areas?: readonly ImprovementBoundaryArea[] | undefined;
  readonly reason?: ImprovementIsolationRejectionReason | undefined;
  /** 名称或载体本身从不等于隔离证明。 */
  readonly name_is_proof: false;
}

export type ImprovementIsolationRegistration =
  | {
      readonly outcome: "verified";
      readonly evidence_id: string;
      readonly candidate_id: string;
      readonly isolation_kind: ImprovementIsolationKind;
      readonly areas: readonly ImprovementBoundaryArea[];
      readonly name_is_proof: false;
      readonly execution: "not_run";
    }
  | {
      readonly outcome: "rejected";
      readonly evidence_id: string;
      readonly candidate_id: string;
      readonly reason: ImprovementIsolationRejectionReason;
    };
