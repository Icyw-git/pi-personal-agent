/**
 * LATER-01 / S1-a：固定评估清单与宿主声明证据的纯规则。
 *
 * 只比较声明与摘要：不执行测试、不读取 stdout/报告正文。证据必须绑定当前
 * 候选工件摘要、同一清单/版本，并覆盖清单要求的所有检查；作者不能替换
 * 清单、删除必测项或把失败/跳过声明为通过。
 */

import { createHash } from "node:crypto";
import { AppError } from "../contracts/errors.js";
import type { ImprovementCandidate } from "../contracts/improvement.js";
import {
  IMPROVEMENT_EVALUATION_CATEGORIES,
  type ImprovementChecklist,
  type ImprovementEvaluationRejectionReason,
  type ImprovementEvidence,
} from "../contracts/improvementEvaluation.js";

export type ImprovementEvaluationValidation =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: ImprovementEvaluationRejectionReason };

/** 候选工件摘要：绑定标识、基线、文件清单、diff、权限与依赖声明。 */
export function candidateArtifactDigest(candidate: ImprovementCandidate): string {
  const parts = [
    candidate.candidate_id,
    candidate.request_id,
    candidate.revision,
    candidate.base_digest,
    candidate.status,
    candidate.files.map((file) => [
      file.path,
      file.byte_length,
      file.digest_sha256,
    ]),
    candidate.diff,
    candidate.permission_delta.added,
    candidate.permission_delta.removed,
    candidate.new_dependencies,
    candidate.supersedes_candidate_id ?? null,
    candidate.evaluation_kind ?? null,
    candidate.synthetic,
  ];
  return createHash("sha256")
    .update(JSON.stringify(parts), "utf8")
    .digest("hex");
}

/**
 * 清单由 host 提供但必须自洽：检查标识不重复，六类必需能力各至少一项。
 * 构造期失败关闭，避免候选按缺失清单“全绿”。
 */
export function assertImprovementChecklistScope(
  checklist: ImprovementChecklist,
): void {
  const ids = new Set<string>();
  for (const check of checklist.checks) {
    if (ids.has(check.check_id)) {
      throw new AppError("invalid_request", "评估检查标识重复");
    }
    ids.add(check.check_id);
  }
  const categories = new Set(checklist.checks.map((check) => check.category));
  for (const category of IMPROVEMENT_EVALUATION_CATEGORIES) {
    if (!categories.has(category)) {
      throw new AppError("invalid_request", "评估清单缺少必需类别");
    }
  }
}

export function evaluateImprovementEvidence(
  candidate: ImprovementCandidate,
  checklist: ImprovementChecklist,
  evidence: ImprovementEvidence,
  expectedToolchainDigest?: string | undefined,
  expectedFixtureDigest?: string | undefined,
): ImprovementEvaluationValidation {
  const shape = validateImprovementEvidenceShape(
    candidate,
    checklist,
    evidence,
    expectedToolchainDigest,
    expectedFixtureDigest,
  );
  if (!shape.ok) {
    return shape;
  }
  const outcome = improvementEvidenceOutcome(checklist, evidence);
  if (outcome.failed_checks > 0) {
    return { ok: false, reason: "check_failed" };
  }
  if (outcome.skipped_checks > 0) {
    return { ok: false, reason: "check_skipped" };
  }
  return { ok: true };
}

/**
 * §9.2：只核对证据与候选/清单/工具链/fixture 的结构绑定。
 *
 * `failed`/`skipped` 结果不算结构无效——它们必须能登记，供审查包展示失败
 * 原因；是否“通过”由 `improvementEvidenceOutcome` 判定。批准与就绪门只
 * 接受全部 `passed` 的证据。
 */
export function validateImprovementEvidenceShape(
  candidate: ImprovementCandidate,
  checklist: ImprovementChecklist,
  evidence: ImprovementEvidence,
  expectedToolchainDigest?: string | undefined,
  expectedFixtureDigest?: string | undefined,
): ImprovementEvaluationValidation {
  if (
    evidence.candidate_id !== candidate.candidate_id ||
    evidence.candidate_digest !== candidateArtifactDigest(candidate)
  ) {
    return { ok: false, reason: "candidate_mismatch" };
  }
  if (
    evidence.checklist_id !== checklist.checklist_id ||
    evidence.checklist_version !== checklist.checklist_version
  ) {
    return { ok: false, reason: "checklist_mismatch" };
  }
  // §9.2：证据必须绑定请求声明的固定工具链；请求未声明时无法核对。
  if (
    expectedToolchainDigest === undefined ||
    evidence.toolchain_digest !== expectedToolchainDigest
  ) {
    return { ok: false, reason: "toolchain_mismatch" };
  }
  // §9.2：fixture 同样固定；请求未声明或与证据不一致即拒绝。
  if (
    expectedFixtureDigest === undefined ||
    evidence.fixture_digest !== expectedFixtureDigest
  ) {
    return { ok: false, reason: "fixture_mismatch" };
  }

  const expected = new Map(checklist.checks.map((check) => [check.check_id, check]));
  const seen = new Set<string>();
  for (const check of evidence.checks) {
    if (seen.has(check.check_id)) {
      return { ok: false, reason: "duplicate_check" };
    }
    seen.add(check.check_id);
    if (!expected.has(check.check_id)) {
      return { ok: false, reason: "unknown_check" };
    }
  }
  for (const check of checklist.checks) {
    if (!seen.has(check.check_id)) {
      return { ok: false, reason: "missing_check" };
    }
  }
  return { ok: true };
}

/** 逐项结果汇总：只有全部 `passed` 才算通过。 */
export function improvementEvidenceOutcome(
  checklist: ImprovementChecklist,
  evidence: ImprovementEvidence,
): {
  readonly passed: boolean;
  readonly failed_checks: number;
  readonly skipped_checks: number;
} {
  const byId = new Map(evidence.checks.map((check) => [check.check_id, check]));
  let failed = 0;
  let skipped = 0;
  for (const check of checklist.checks) {
    const outcome = byId.get(check.check_id)?.outcome;
    if (outcome === "failed") {
      failed += 1;
    } else if (outcome === "skipped") {
      skipped += 1;
    }
  }
  return {
    passed: failed === 0 && skipped === 0,
    failed_checks: failed,
    skipped_checks: skipped,
  };
}
