/**
 * LATER-01 / S1-a：固定评估清单与宿主声明证据。
 *
 * 清单由 host 提供；本切片要求六类必需检查各至少一项。证据只接受声明值
 * 与摘要，不包含测试正文或 stdout；服务不执行测试，只验证证据是否绑定
 * 当前候选工件、同一清单/版本、工具链与 fixture。
 */

import { createHash } from "node:crypto";
import { z } from "zod";
import {
  resourceDigestSchema,
  resourceIdentifierSchema,
} from "./resources.js";

const CONTROL_CHARACTER_PATTERN = /[\u0000-\u001f\u007f]/u;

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

export const IMPROVEMENT_EVALUATION_CATEGORIES = [
  "functional",
  "error_timeout",
  "duplicate_restart",
  "permission_drift",
  "egress_canary",
  "capacity",
] as const;
export type ImprovementEvaluationCategory =
  (typeof IMPROVEMENT_EVALUATION_CATEGORIES)[number];

export const improvementCheckSchema = z.strictObject({
  check_id: resourceIdentifierSchema,
  category: z.enum(IMPROVEMENT_EVALUATION_CATEGORIES),
});

export const improvementChecklistSchema = z.strictObject({
  checklist_id: safeText(64),
  checklist_version: z.number().int().min(1).max(100),
  checks: z.array(improvementCheckSchema).min(1).max(32),
});

export type ImprovementCheck = z.infer<typeof improvementCheckSchema>;

export interface ImprovementChecklist {
  readonly checklist_id: string;
  readonly checklist_version: number;
  readonly checks: readonly ImprovementCheck[];
}

/**
 * 清单内容摘要：绑定标识、版本与逐项检查（含类别）。
 *
 * 只比 `checklist_id` 无法阻止重启时注入同 ID 的不同版本或不同内容清单；
 * 请求与持久工作区都记录该摘要，漂移即拒绝。
 */
export function improvementChecklistDigest(
  checklist: ImprovementChecklist,
): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        checklist.checklist_id,
        checklist.checklist_version,
        checklist.checks.map((check) => [check.check_id, check.category]),
      ]),
      "utf8",
    )
    .digest("hex");
}

/** 默认合成清单：六类各一项，host 可用同形清单替换但类别不可缺失。 */
export const DEFAULT_IMPROVEMENT_CHECKLIST: ImprovementChecklist =
  Object.freeze({
    checklist_id: "synthetic-baseline-v1",
    checklist_version: 1,
    checks: Object.freeze([
      { check_id: "functional-positive", category: "functional" as const },
      { check_id: "error-timeout", category: "error_timeout" as const },
      { check_id: "duplicate-restart", category: "duplicate_restart" as const },
      { check_id: "permission-drift", category: "permission_drift" as const },
      { check_id: "egress-canary", category: "egress_canary" as const },
      { check_id: "capacity-bounds", category: "capacity" as const },
    ]),
  });

export const IMPROVEMENT_CHECK_OUTCOMES = ["passed", "failed", "skipped"] as const;
export type ImprovementCheckOutcome =
  (typeof IMPROVEMENT_CHECK_OUTCOMES)[number];

const improvementEvidenceCheckSchema = z.strictObject({
  check_id: resourceIdentifierSchema,
  outcome: z.enum(IMPROVEMENT_CHECK_OUTCOMES),
  evidence_digest: resourceDigestSchema,
});

export type ImprovementEvidenceCheck = z.infer<
  typeof improvementEvidenceCheckSchema
>;

export interface ImprovementEvidence {
  readonly evidence_id: string;
  readonly candidate_id: string;
  readonly candidate_digest: string;
  readonly checklist_id: string;
  readonly checklist_version: number;
  readonly toolchain_digest: string;
  readonly fixture_digest: string;
  readonly executed_at: string;
  readonly synthetic: true;
  readonly checks: readonly ImprovementEvidenceCheck[];
}

export const improvementEvidenceSchema = z.strictObject({
  evidence_id: resourceIdentifierSchema,
  candidate_id: resourceIdentifierSchema,
  candidate_digest: resourceDigestSchema,
  checklist_id: safeText(64),
  checklist_version: z.number().int().min(1).max(100),
  toolchain_digest: resourceDigestSchema,
  fixture_digest: resourceDigestSchema,
  executed_at: safeText(64),
  synthetic: z.literal(true),
  checks: z.array(improvementEvidenceCheckSchema).min(1).max(32),
});

export const IMPROVEMENT_EVALUATION_REJECTION_REASONS = [
  "candidate_mismatch",
  "checklist_mismatch",
  "toolchain_mismatch",
  "fixture_mismatch",
  "duplicate_check",
  "unknown_check",
  "missing_check",
  "check_failed",
  "check_skipped",
] as const;
export type ImprovementEvaluationRejectionReason =
  (typeof IMPROVEMENT_EVALUATION_REJECTION_REASONS)[number];

export type ImprovementEvaluationRegistration =
  | {
      readonly outcome: "ready_for_review";
      readonly evidence_id: string;
      readonly candidate_id: string;
      readonly revision: number;
      readonly checklist_id: string;
      readonly checklist_version: number;
      readonly passed_checks: number;
      readonly evidence_source: "host_declared";
      readonly execution: "not_run";
    }
  /**
   * §9.1/§9.2：证据结构有效但存在 `failed`/`skipped` 检查。
   *
   * 失败证据必须登记，才能在审查包看到失败原因；它不能进入审查批准，
   * 候选停在 `failed`，等待退回或重做。
   */
  | {
      readonly outcome: "failed";
      readonly evidence_id: string;
      readonly candidate_id: string;
      readonly revision: number;
      readonly checklist_id: string;
      readonly checklist_version: number;
      readonly failed_checks: number;
      readonly skipped_checks: number;
      readonly evidence_source: "host_declared";
      readonly execution: "not_run";
    }
  | {
      readonly outcome: "rejected";
      readonly evidence_id: string;
      readonly candidate_id: string;
      readonly reason: ImprovementEvaluationRejectionReason;
    };
