/**
 * LATER-01：宿主声明评估证据的登记与审查状态。
 *
 * 只使用临时私有库与合成声明；不执行测试、不读取报告正文、不批准/激活。
 */

import { afterEach, describe, expect, it } from "vitest";
import { ImprovementCandidateService } from "../../src/application/improvementCandidateService.js";
import { AppError } from "../../src/contracts/errors.js";
import {
  DEFAULT_IMPROVEMENT_CHECKLIST,
  type ImprovementEvidence,
} from "../../src/contracts/improvementEvaluation.js";
import {
  createHarness,
  type Harness,
} from "../support/harness.js";

const BASELINE = "a".repeat(64);
const FILE_PATH = "src/adapters/fake/fakeCourseNoticeMapper.ts";
const DIFF_CANARY = "CANARY-IMPROVEMENT-EVALUATION-DIFF";

function request(): Record<string, unknown> {
  return {
    request_id: "synthetic-request",
    goal: "合成字段映射",
    baseline_digest: BASELINE,
    allowed_files: [FILE_PATH],
    forbidden_files: [],
    allowed_new_capabilities: [],
    budget: {
      max_rounds: 3,
      max_minutes: 20,
      max_tokens: 30_000,
      test_timeout_seconds: 60,
    },
    checklist_id: DEFAULT_IMPROVEMENT_CHECKLIST.checklist_id,
    toolchain_digest: "c".repeat(64),
    fixture_digest: "d".repeat(64),
    channel: "synthetic",
    model_egress: "none",
  };
}

function candidate(candidate_id: string): Record<string, unknown> {
  return {
    candidate_id,
    request_id: "synthetic-request",
    revision: 1,
    base_digest: BASELINE,
    status: "candidate",
    files: [
      { path: FILE_PATH, byte_length: 120, digest_sha256: "b".repeat(64) },
    ],
    diff: `--- a/${FILE_PATH}\n+++ b/${FILE_PATH}\n+// ${DIFF_CANARY}\n`,
    permission_delta: { added: [], removed: [] },
    new_dependencies: [],
    synthetic: true,
  };
}

function evidence(
  candidateId: string,
  candidateDigest: string,
  overrides: Partial<ImprovementEvidence> = {},
): ImprovementEvidence {
  return {
    evidence_id: "evidence-one",
    candidate_id: candidateId,
    candidate_digest: candidateDigest,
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

function codeOf(action: () => unknown): string {
  try {
    action();
    return "unexpected_success";
  } catch (error) {
    return error instanceof AppError ? error.code : "internal_error";
  }
}

describe("改进评估证据登记", () => {
  let harness: Harness | undefined;

  afterEach(() => {
    harness?.cleanup();
    harness = undefined;
  });

  it("匹配证据进入 ready_for_review，视图只显示状态与计数", () => {
    const h = createHarness();
    harness = h;
    const service = new ImprovementCandidateService(h.deps, request());
    const accepted = service.register(h.actor, candidate("candidate-one"));
    if (accepted.outcome !== "accepted") {
      throw new Error("expected accepted");
    }

    const result = service.recordEvaluation(
      h.actor,
      evidence("candidate-one", accepted.candidate_digest),
    );
    expect(result).toMatchObject({
      outcome: "ready_for_review",
      candidate_id: "candidate-one",
      revision: 1,
      checklist_id: DEFAULT_IMPROVEMENT_CHECKLIST.checklist_id,
      checklist_version: 1,
      passed_checks: DEFAULT_IMPROVEMENT_CHECKLIST.checks.length,
      evidence_source: "host_declared",
      execution: "not_run",
    });

    const view = service.list(h.actor);
    expect(view.ready_for_review).toBe(1);
    expect(view.not_evaluated).toBe(0);
    expect(view.candidates[0]).toMatchObject({
      candidate_id: "candidate-one",
      evaluation_status: "ready_for_review",
      synthetic: true,
    });
    const serialized = JSON.stringify(view);
    expect(serialized).not.toContain(FILE_PATH);
    expect(serialized).not.toContain(DIFF_CANARY);
    expect(h.logLines.join("\n")).not.toContain(DIFF_CANARY);
  });

  it("失败检查登记为 failed 但不能批准，摘要漂移与未知候选拒绝", () => {
    const h = createHarness();
    harness = h;
    const service = new ImprovementCandidateService(h.deps, request());
    const accepted = service.register(h.actor, candidate("candidate-one"));
    if (accepted.outcome !== "accepted") {
      throw new Error("expected accepted");
    }

    const failed = service.recordEvaluation(
      h.actor,
      evidence("candidate-one", accepted.candidate_digest, {
        checks: DEFAULT_IMPROVEMENT_CHECKLIST.checks.map((check, index) => ({
          check_id: check.check_id,
          outcome: index === 0 ? ("failed" as const) : ("passed" as const),
          evidence_digest: "e".repeat(64),
        })),
      }),
    );
    expect(failed).toMatchObject({
      outcome: "failed",
      candidate_id: "candidate-one",
      failed_checks: 1,
      skipped_checks: 0,
      evidence_source: "host_declared",
      execution: "not_run",
    });

    // 证据已登记，但候选停在 failed：不计入待审查，也不能批准。
    const view = service.list(h.actor);
    expect(view).toMatchObject({
      ready_for_review: 0,
      failed: 1,
      not_evaluated: 0,
    });
    expect(view.candidates[0]).toMatchObject({
      evaluation_status: "failed",
      review_ready: false,
    });
    expect(view.candidates[0]?.review_blockers).toContain("evaluation_failed");
    const detail = service.review(h.actor, { candidate_id: "candidate-one" });
    expect(detail.evaluation).toMatchObject({
      status: "failed",
      failed_checks: 1,
      skipped_checks: 0,
    });
    expect(detail.review.blockers).toContain("evaluation_failed");
    expect(
      codeOf(() =>
        service.approveCandidate(h.actor, {
          candidate_id: "candidate-one",
          expected_candidate_digest: accepted.candidate_digest,
        }),
      ),
    ).toBe("precondition_failed");

    // 失败证据持久化：重启后仍加载为 failed，仍不能批准。
    h.reopen();
    const reloaded = new ImprovementCandidateService(h.deps, request());
    expect(reloaded.list(h.actor)).toMatchObject({
      failed: 1,
      ready_for_review: 0,
    });
    expect(
      codeOf(() =>
        reloaded.approveCandidate(h.actor, {
          candidate_id: "candidate-one",
          expected_candidate_digest: accepted.candidate_digest,
        }),
      ),
    ).toBe("precondition_failed");

    // 失败候选仍可退回；退回后可登记重做版本。
    expect(
      reloaded.rejectCandidate(h.actor, {
        candidate_id: "candidate-one",
        expected_candidate_digest: accepted.candidate_digest,
        reason: "manual_reject",
      }),
    ).toMatchObject({ outcome: "rejected" });

    // 摘要漂移与未知候选仍拒绝，且不覆盖已登记证据。
    const drifted = reloaded.recordEvaluation(
      h.actor,
      evidence("candidate-one", "f".repeat(64)),
    );
    expect(drifted).toMatchObject({
      outcome: "rejected",
      reason: "candidate_mismatch",
    });
    expect(
      codeOf(() =>
        reloaded.recordEvaluation(
          h.actor,
          evidence("missing-candidate", accepted.candidate_digest),
        ),
      ),
    ).toBe("precondition_failed");
    // 拒绝优先归类：退回后不再计入 failed，改计入 rejected。
    expect(reloaded.list(h.actor)).toMatchObject({ failed: 0, rejected: 1 });
  });

  it("同一候选只能有一份证据，重复证据不覆盖", () => {
    const h = createHarness();
    harness = h;
    const service = new ImprovementCandidateService(h.deps, request());
    const accepted = service.register(h.actor, candidate("candidate-one"));
    if (accepted.outcome !== "accepted") {
      throw new Error("expected accepted");
    }
    service.recordEvaluation(
      h.actor,
      evidence("candidate-one", accepted.candidate_digest),
    );

    expect(
      codeOf(() =>
        service.recordEvaluation(
          h.actor,
          evidence("candidate-one", accepted.candidate_digest, {
            evidence_id: "evidence-two",
          }),
        ),
      ),
    ).toBe("precondition_failed");
    expect(
      codeOf(() =>
        service.recordEvaluation(
          h.actor,
          evidence("candidate-one", accepted.candidate_digest, {
            evidence_id: "evidence-one",
          }),
        ),
      ),
    ).toBe("precondition_failed");
    expect(codeOf(() => service.recordEvaluation({}, evidence(
      "candidate-one",
      accepted.candidate_digest,
      { evidence_id: "evidence-three" },
    )))).toBe("forbidden");
  });
});
