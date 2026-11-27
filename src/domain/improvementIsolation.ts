/**
 * LATER-02：隔离边界证据的纯规则。
 *
 * 只比较声明与摘要：要求四类边界齐全、每类达到 `verified_isolated`，
 * 且网络与凭据给出实际拒绝项。载体名称（worker/VM/container）不参与判定，
 * 只作为描述返回。不执行测试、不启动进程、不探测网络。
 */

import type { ImprovementCandidate } from "../contracts/improvement.js";
import {
  IMPROVEMENT_BOUNDARY_AREAS,
  type ImprovementBoundaryArea,
  type ImprovementBoundaryAreaEvidence,
  type ImprovementIsolationEvidence,
  type ImprovementIsolationRejectionReason,
} from "../contracts/improvementIsolation.js";
import { candidateArtifactDigest } from "./improvementEvaluation.js";

export type ImprovementIsolationValidation =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: ImprovementIsolationRejectionReason };

function areaSatisfiesDenials(area: ImprovementBoundaryAreaEvidence): boolean {
  const denied = (surface: string): boolean =>
    area.denials.some(
      (denial) => denial.surface === surface && denial.allowed === false,
    );
  switch (area.area) {
    case "network":
      return denied("connect");
    case "credentials":
      return denied("read");
    case "filesystem":
      return denied("read") || denied("write");
    case "process":
      return denied("spawn");
  }
}

/**
 * 同一出口既记“允许”又记“拒绝”时，证据自相矛盾，不能当作隔离证明。
 *
 * 只看“存在拒绝项”会让冲突记录通过：同一个 `surface` 出现两条相反结果，
 * 至少有一条是错的，必须先澄清再判定。
 */
function hasConflictingDenial(area: ImprovementBoundaryAreaEvidence): boolean {
  const seen = new Map<string, boolean>();
  for (const denial of area.denials) {
    const previous = seen.get(denial.surface);
    if (previous !== undefined && previous !== denial.allowed) {
      return true;
    }
    seen.set(denial.surface, denial.allowed);
  }
  return false;
}

export function evaluateImprovementIsolation(
  candidate: ImprovementCandidate,
  evidence: ImprovementIsolationEvidence,
  expectedFixtureDigest?: string | undefined,
  expectedToolchainDigest?: string | undefined,
): ImprovementIsolationValidation {
  if (
    evidence.candidate_id !== candidate.candidate_id ||
    evidence.candidate_digest !== candidateArtifactDigest(candidate)
  ) {
    return { ok: false, reason: "candidate_mismatch" };
  }
  if (evidence.artifact_digest !== candidateArtifactDigest(candidate)) {
    return { ok: false, reason: "artifact_mismatch" };
  }
  // §9.2：隔离证据必须绑定请求声明的固定工具链。
  if (
    expectedToolchainDigest === undefined ||
    evidence.toolchain_digest !== expectedToolchainDigest
  ) {
    return { ok: false, reason: "toolchain_mismatch" };
  }
  // §9.2：隔离证据必须绑定请求声明的固定 fixture。
  if (
    expectedFixtureDigest === undefined ||
    evidence.fixture_digest !== expectedFixtureDigest
  ) {
    return { ok: false, reason: "fixture_mismatch" };
  }

  const seen = new Set<ImprovementBoundaryArea>();
  for (const area of evidence.areas) {
    if (seen.has(area.area)) {
      return { ok: false, reason: "duplicate_area" };
    }
    seen.add(area.area);
  }
  for (const area of IMPROVEMENT_BOUNDARY_AREAS) {
    if (!seen.has(area)) {
      return { ok: false, reason: "area_missing" };
    }
  }
  for (const area of evidence.areas) {
    if (area.level !== "verified_isolated") {
      return { ok: false, reason: "level_insufficient" };
    }
  }
  for (const area of evidence.areas) {
    if (hasConflictingDenial(area)) {
      return { ok: false, reason: "denial_conflict" };
    }
  }
  for (const area of evidence.areas) {
    if (!areaSatisfiesDenials(area)) {
      return { ok: false, reason: "denial_missing" };
    }
  }
  return { ok: true };
}
