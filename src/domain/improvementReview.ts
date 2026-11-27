/**
 * LATER-02：审查就绪门的纯规则，以及 §9.1 审查批准的联合摘要。
 *
 * 就绪门只汇总已登记状态：评估通过、隔离证据已记录，且尚未做出任何审查
 * 决定（拒绝或批准）才算“可人工审查”。批准摘要绑定候选工件、评估证据、
 * 隔离证据与权限快照，供激活侧按摘要比对，不能凭“已批准”标签放行。
 *
 * 本模块不执行检查、不读取文件、不激活、不部署。
 */

import { createHash } from "node:crypto";
import type {
  ImprovementCandidate,
  ImprovementCourseMappingCheck,
  ImprovementReviewBlocker,
  ImprovementReviewReadiness,
} from "../contracts/improvement.js";
import type { ImprovementEvidence } from "../contracts/improvementEvaluation.js";
import type { ImprovementIsolationEvidence } from "../contracts/improvementIsolation.js";

export interface ImprovementReviewInputs {
  /** 已登记评估证据（无论通过与否）。 */
  readonly evaluated: boolean;
  /** 评估证据存在 failed/skipped 检查：停在候选，不能进入审查批准。 */
  readonly evaluationFailed?: boolean | undefined;
  readonly isolationRecorded: boolean;
  readonly rejected: boolean;
  /** 已签发正向批准；批准后不再重复进入审查门。 */
  readonly approved?: boolean | undefined;
}

export function evaluateImprovementReview(
  inputs: ImprovementReviewInputs,
): ImprovementReviewReadiness {
  const blockers: ImprovementReviewBlocker[] = [];
  if (!inputs.evaluated) {
    blockers.push("not_evaluated");
  }
  if (inputs.evaluationFailed === true) {
    blockers.push("evaluation_failed");
  }
  if (!inputs.isolationRecorded) {
    blockers.push("isolation_not_recorded");
  }
  if (inputs.rejected) {
    blockers.push("rejected");
  }
  if (inputs.approved === true) {
    blockers.push("approved");
  }
  return Object.freeze({
    ready: blockers.length === 0,
    blockers: Object.freeze(blockers),
    grants: "none" as const,
  });
}

/**
 * §9.1：批准是否仍在有效期内。
 *
 * 期限按 `now >= expires_at` 失效（与派发侧一致）；无法解析的期限按已过期
 * 处理，失败关闭。只比较传入值，不读取时钟或存储。
 */
export function improvementApprovalExpired(
  expiresAt: string,
  now: string,
): boolean {
  const expires = Date.parse(expiresAt);
  const nowMs = Date.parse(now);
  if (Number.isNaN(expires) || Number.isNaN(nowMs)) {
    return true;
  }
  return nowMs >= expires;
}

/**
 * §9.1：审查批准摘要。
 *
 * 绑定候选工件摘要、评估证据（清单/工具链/fixture/逐项结果）、隔离证据
 * 与权限快照。候选、证据或权限任一项变化都会改变摘要，旧批准随之失效。
 */
export function improvementApprovalDigest(input: {
  readonly candidate: ImprovementCandidate;
  readonly evidence: ImprovementEvidence;
  readonly isolation: ImprovementIsolationEvidence;
  readonly courseMappingCheck?: ImprovementCourseMappingCheck | undefined;
}): string {
  const { candidate, evidence, isolation, courseMappingCheck } = input;
  const bound = [
    candidate.candidate_id,
    candidate.revision,
    candidate.base_digest,
    candidate.files.map((file) => [
      file.path,
      file.byte_length,
      file.digest_sha256,
    ]),
    candidate.diff,
    candidate.permission_delta.added,
    candidate.permission_delta.removed,
    candidate.new_dependencies,
    evidence.evidence_id,
    evidence.checklist_id,
    String(evidence.checklist_version),
    evidence.toolchain_digest,
    evidence.fixture_digest,
    evidence.checks.map((check) => [check.check_id, check.outcome]),
    isolation.evidence_id,
    isolation.artifact_digest,
    isolation.toolchain_digest,
    isolation.fixture_digest,
    isolation.areas.map((area) => [
      area.area,
      area.level,
      area.evidence_digest,
      area.denials.map((denial) => [
        denial.surface,
        denial.allowed,
        denial.evidence_digest,
      ]),
    ]),
  ];
  const mappingBound =
    courseMappingCheck === undefined
      ? []
      : [
          courseMappingCheck.mapping_id,
          courseMappingCheck.mapping_digest,
          courseMappingCheck.checklist,
          courseMappingCheck.file_sha256,
          courseMappingCheck.status,
          courseMappingCheck.checks.map((check) => [check.id, check.passed]),
        ];
  return createHash("sha256")
    .update(
      JSON.stringify([
        courseMappingCheck === undefined
          ? "improvement.review.approval.v1"
          : "improvement.review.approval.v2",
        ...bound,
        ...mappingBound,
      ]),
      "utf8",
    )
    .digest("hex");
}
