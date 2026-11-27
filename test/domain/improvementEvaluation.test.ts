/**
 * LATER-01：固定评估清单与宿主声明证据纯规则。
 *
 * 只验证候选工件摘要、清单/版本、检查覆盖与结果；不执行测试或读取报告。
 */

import { describe, expect, it } from "vitest";
import type { ImprovementCandidate } from "../../src/contracts/improvement.js";
import {
  DEFAULT_IMPROVEMENT_CHECKLIST,
  type ImprovementChecklist,
  type ImprovementEvidence,
} from "../../src/contracts/improvementEvaluation.js";
import {
  assertImprovementChecklistScope,
  candidateArtifactDigest,
  evaluateImprovementEvidence,
  improvementEvidenceOutcome,
  validateImprovementEvidenceShape,
} from "../../src/domain/improvementEvaluation.js";

const BASELINE = "a".repeat(64);
const FILE_PATH = "src/adapters/fake/fakeCourseNoticeMapper.ts";

function candidate(
  overrides: Partial<ImprovementCandidate> = {},
): ImprovementCandidate {
  return {
    candidate_id: "candidate-one",
    request_id: "synthetic-request",
    revision: 1,
    base_digest: BASELINE,
    status: "candidate",
    files: [
      { path: FILE_PATH, byte_length: 120, digest_sha256: "b".repeat(64) },
    ],
    diff: `--- a/${FILE_PATH}\n+++ b/${FILE_PATH}\n+export const field = 1;\n`,
    permission_delta: { added: [], removed: [] },
    new_dependencies: [],
    synthetic: true,
    ...overrides,
  };
}

function evidence(
  candidateValue: ImprovementCandidate,
  overrides: Partial<ImprovementEvidence> = {},
): ImprovementEvidence {
  return {
    evidence_id: "evidence-one",
    candidate_id: candidateValue.candidate_id,
    candidate_digest: candidateArtifactDigest(candidateValue),
    checklist_id: DEFAULT_IMPROVEMENT_CHECKLIST.checklist_id,
    checklist_version: DEFAULT_IMPROVEMENT_CHECKLIST.checklist_version,
    toolchain_digest: "c".repeat(64),
    fixture_digest: "d".repeat(64),
    executed_at: "2026-11-16T00:00:00.000Z",
    synthetic: true,
    checks: DEFAULT_IMPROVEMENT_CHECKLIST.checks.map((check) => ({
      check_id: check.check_id,
      outcome: "passed" as const,
      evidence_digest: "e".repeat(64),
    })),
    ...overrides,
  };
}

function reasonOf(
  candidateValue: ImprovementCandidate,
  checklist: ImprovementChecklist,
  evidenceValue: ImprovementEvidence,
): string {
  const result = evaluateImprovementEvidence(
    candidateValue,
    checklist,
    evidenceValue,
    "c".repeat(64),
    "d".repeat(64),
  );
  return result.ok ? "ready_for_review" : result.reason;
}

describe("改进评估清单与证据纯规则", () => {
  it("候选工件摘要随 diff 或文件变化，证据只绑定当前摘要", () => {
    const base = candidate();
    const changed = candidate({ diff: `--- a/${FILE_PATH}\n+++ b/${FILE_PATH}\n+changed\n` });
    expect(candidateArtifactDigest(base)).not.toBe(
      candidateArtifactDigest(changed),
    );
    expect(
      reasonOf(base, DEFAULT_IMPROVEMENT_CHECKLIST, evidence(base)),
    ).toBe("ready_for_review");
    expect(
      reasonOf(base, DEFAULT_IMPROVEMENT_CHECKLIST, evidence(changed)),
    ).toBe("candidate_mismatch");
  });

  it("清单必须有唯一检查标识并覆盖六类能力", () => {
    expect(() =>
      assertImprovementChecklistScope(DEFAULT_IMPROVEMENT_CHECKLIST),
    ).not.toThrow();

    const missingCategory: ImprovementChecklist = {
      checklist_id: "bad-checklist",
      checklist_version: 1,
      checks: DEFAULT_IMPROVEMENT_CHECKLIST.checks.filter(
        (check) => check.category !== "capacity",
      ),
    };
    expect(() =>
      assertImprovementChecklistScope(missingCategory),
    ).toThrowError(/缺少必需类别/u);

    const duplicate: ImprovementChecklist = {
      checklist_id: "dup-checklist",
      checklist_version: 1,
      checks: [
        ...DEFAULT_IMPROVEMENT_CHECKLIST.checks,
        DEFAULT_IMPROVEMENT_CHECKLIST.checks[0]!,
      ],
    };
    expect(() => assertImprovementChecklistScope(duplicate)).toThrowError(
      /检查标识重复/u,
    );
  });

  it("候选或清单不匹配、重复/未知/缺失检查均拒绝", () => {
    const base = candidate();
    expect(
      reasonOf(
        base,
        DEFAULT_IMPROVEMENT_CHECKLIST,
        evidence(base, { candidate_id: "other-candidate" }),
      ),
    ).toBe("candidate_mismatch");
    expect(
      reasonOf(
        base,
        DEFAULT_IMPROVEMENT_CHECKLIST,
        evidence(base, { checklist_version: 2 }),
      ),
    ).toBe("checklist_mismatch");

    const passedChecks = evidence(base).checks;
    expect(
      reasonOf(
        base,
        DEFAULT_IMPROVEMENT_CHECKLIST,
        evidence(base, { checks: [passedChecks[0]!, passedChecks[0]!] }),
      ),
    ).toBe("duplicate_check");
    expect(
      reasonOf(
        base,
        DEFAULT_IMPROVEMENT_CHECKLIST,
        evidence(base, {
          checks: [
            ...passedChecks,
            {
              check_id: "unknown-check",
              outcome: "passed",
              evidence_digest: "f".repeat(64),
            },
          ],
        }),
      ),
    ).toBe("unknown_check");
    expect(
      reasonOf(
        base,
        DEFAULT_IMPROVEMENT_CHECKLIST,
        evidence(base, { checks: passedChecks.slice(1) }),
      ),
    ).toBe("missing_check");
  });

  it("失败或跳过检查不能进入 ready_for_review", () => {
    const base = candidate();
    const passedChecks = evidence(base).checks;
    expect(
      reasonOf(
        base,
        DEFAULT_IMPROVEMENT_CHECKLIST,
        evidence(base, {
          checks: [
            { ...passedChecks[0]!, outcome: "failed" },
            ...passedChecks.slice(1),
          ],
        }),
      ),
    ).toBe("check_failed");
    expect(
      reasonOf(
        base,
        DEFAULT_IMPROVEMENT_CHECKLIST,
        evidence(base, {
          checks: [
            { ...passedChecks[0]!, outcome: "skipped" },
            ...passedChecks.slice(1),
          ],
        }),
      ),
    ).toBe("check_skipped");
  });

  it("失败/跳过证据结构有效，由结果汇总判定未通过", () => {
    const base = candidate();
    const passedChecks = evidence(base).checks;
    const mixed = evidence(base, {
      checks: [
        { ...passedChecks[0]!, outcome: "failed" },
        { ...passedChecks[1]!, outcome: "skipped" },
        ...passedChecks.slice(2),
      ],
    });
    // 结构校验通过：failed/skipped 必须能登记，供审查包展示。
    expect(
      validateImprovementEvidenceShape(
        base,
        DEFAULT_IMPROVEMENT_CHECKLIST,
        mixed,
        "c".repeat(64),
        "d".repeat(64),
      ).ok,
    ).toBe(true);
    expect(
      improvementEvidenceOutcome(DEFAULT_IMPROVEMENT_CHECKLIST, mixed),
    ).toEqual({ passed: false, failed_checks: 1, skipped_checks: 1 });
    // 缺检查仍算结构无效，不能借“失败证据”绕过完整性。
    expect(
      validateImprovementEvidenceShape(
        base,
        DEFAULT_IMPROVEMENT_CHECKLIST,
        evidence(base, { checks: passedChecks.slice(1) }),
        "c".repeat(64),
        "d".repeat(64),
      ),
    ).toEqual({ ok: false, reason: "missing_check" });
    expect(
      improvementEvidenceOutcome(
        DEFAULT_IMPROVEMENT_CHECKLIST,
        evidence(base),
      ),
    ).toEqual({
      passed: true,
      failed_checks: 0,
      skipped_checks: 0,
    });
  });
});
describe("证据必须绑定请求声明的工具链", () => {
  it("工具链不一致或请求未声明时拒绝", () => {
    const subject = candidate();
    const record = evidence(subject);
    expect(
      evaluateImprovementEvidence(
        subject,
        DEFAULT_IMPROVEMENT_CHECKLIST,
        record,
        "9".repeat(64),
        "d".repeat(64),
      ),
    ).toEqual({ ok: false, reason: "toolchain_mismatch" });
    expect(
      evaluateImprovementEvidence(
        subject,
        DEFAULT_IMPROVEMENT_CHECKLIST,
        record,
        undefined,
        "d".repeat(64),
      ),
    ).toEqual({ ok: false, reason: "toolchain_mismatch" });
    expect(
      evaluateImprovementEvidence(
        subject,
        DEFAULT_IMPROVEMENT_CHECKLIST,
        record,
        "c".repeat(64),
        "d".repeat(64),
      ),
    ).toEqual({ ok: true });
  });
});

describe("证据必须绑定请求声明的固定 fixture", () => {
  it("fixture 不一致或请求未声明时拒绝", () => {
    const subject = candidate();
    const record = evidence(subject);
    expect(
      evaluateImprovementEvidence(
        subject,
        DEFAULT_IMPROVEMENT_CHECKLIST,
        record,
        "c".repeat(64),
        "9".repeat(64),
      ),
    ).toEqual({ ok: false, reason: "fixture_mismatch" });
    expect(
      evaluateImprovementEvidence(
        subject,
        DEFAULT_IMPROVEMENT_CHECKLIST,
        record,
        "c".repeat(64),
      ),
    ).toEqual({ ok: false, reason: "fixture_mismatch" });
  });
});
