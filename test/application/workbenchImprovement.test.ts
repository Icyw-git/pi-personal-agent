/**
 * LATER-01 切片 3：本地合成改进候选审查页。
 *
 * 只使用临时私有库与合成声明；页面只读，不批准、不激活、不执行。
 */

import { afterEach, describe, expect, it } from "vitest";
import { ImprovementCandidateService } from "../../src/application/improvementCandidateService.js";
import { AppError } from "../../src/contracts/errors.js";
import { DEFAULT_IMPROVEMENT_CHECKLIST } from "../../src/contracts/improvementEvaluation.js";
import {
  createHarness,
  type Harness,
} from "../support/harness.js";

const BASELINE = "a".repeat(64);
const FILE_PATH = "src/adapters/fake/fakeCourseNoticeMapper.ts";
const DIFF_CANARY = "CANARY-IMPROVEMENT-REVIEW-DIFF";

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

function unlock(h: Harness): void {
  h.workbench.workbench.openSession(h.actor, {
    code: h.workbenchOptions.unlockCode,
  });
}

function codeOf(action: () => unknown): string {
  try {
    action();
    return "unexpected_success";
  } catch (error) {
    return error instanceof AppError ? error.code : "internal_error";
  }
}

describe("工作台改进候选审查页", () => {
  let harness: Harness | undefined;

  afterEach(() => {
    harness?.cleanup();
    harness = undefined;
  });

  it("未装配时失败关闭，锁定页不含候选或 diff", () => {
    harness = createHarness();
    const h = harness;

    const locked = h.workbench.workbench.getImprovementCandidatePage(h.actor, {
      candidate_id: "candidate-one",
    });
    expect(locked.body).not.toContain("candidate-one");
    expect(locked.body).not.toContain(DIFF_CANARY);

    unlock(h);
    expect(
      codeOf(() =>
        h.workbench.workbench.getImprovementCandidatePage(h.actor, {
          candidate_id: "candidate-one",
        }),
      ),
    ).toBe("precondition_failed");
  });

  it("展示完整 synthetic diff、权限与证据，不提供批准/激活/执行入口", () => {
    const h = createHarness();
    harness = h;
    const service = new ImprovementCandidateService(h.deps, request());
    const accepted = service.register(h.actor, candidate("candidate-one"));
    if (accepted.outcome !== "accepted") {
      throw new Error("expected accepted");
    }
    service.recordEvaluation(h.actor, {
      evidence_id: "evidence-one",
      candidate_id: "candidate-one",
      candidate_digest: accepted.candidate_digest,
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
    });
    service.rejectCandidate(h.actor, {
      candidate_id: "candidate-one",
      expected_candidate_digest: accepted.candidate_digest,
      reason: "manual_reject",
    });
    h.applyImprovementCandidates(service);
    unlock(h);

    const page = h.workbench.workbench.getImprovementCandidatePage(h.actor, {
      candidate_id: "candidate-one",
    });
    expect(page.status).toBe(200);
    expect(page.body).toContain("candidate-one");
    expect(page.body).toContain(DIFF_CANARY);
    expect(page.body).toContain("ready_for_review");
    expect(page.body).toContain("functional-positive");
    expect(page.body).toContain("状态 rejected");
    expect(page.body).toContain("manual_reject");
    expect(page.body).toContain("不批准、不激活、不执行");
    expect(page.body).not.toContain("<form");
    expect(page.body).not.toContain("action.approve");
    expect(page.body).not.toContain("activation_pending");
  });
  it("未评估候选只显示未评估，且锁定页无内容", () => {
    const h = createHarness();
    harness = h;
    const service = new ImprovementCandidateService(h.deps, request());
    service.register(h.actor, candidate("candidate-unreviewed"));
    h.applyImprovementCandidates(service);

    const locked = h.workbench.workbench.getImprovementCandidatePage(h.actor, {
      candidate_id: "candidate-unreviewed",
    });
    expect(locked.body).not.toContain("candidate-unreviewed");
    expect(locked.body).not.toContain(DIFF_CANARY);

    unlock(h);
    const page = h.workbench.workbench.getImprovementCandidatePage(h.actor, {
      candidate_id: "candidate-unreviewed",
    });
    expect(page.body).toContain("candidate-unreviewed");
    expect(page.body).toContain("未评估");
    expect(page.body).toContain(DIFF_CANARY);
  });

  it("已批准候选页显示授权效果，且仍无批准/激活入口", () => {
    const h = createHarness();
    harness = h;
    const service = new ImprovementCandidateService(h.deps, request());
    const accepted = service.register(h.actor, candidate("candidate-approved"));
    if (accepted.outcome !== "accepted") {
      throw new Error("expected accepted");
    }
    service.recordEvaluation(h.actor, {
      evidence_id: "evidence-approved",
      candidate_id: "candidate-approved",
      candidate_digest: accepted.candidate_digest,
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
    });
    service.recordIsolation(h.actor, {
      evidence_id: "isolation-approved",
      candidate_id: "candidate-approved",
      candidate_digest: accepted.candidate_digest,
      isolation_kind: "container",
      artifact_digest: accepted.candidate_digest,
      toolchain_digest: "c".repeat(64),
      fixture_digest: "d".repeat(64),
      measured_at: "2026-11-16T00:00:00.000Z",
      synthetic: true,
      areas: (["filesystem", "network", "credentials", "process"] as const).map(
        (area) => ({
          area,
          level: "verified_isolated" as const,
          evidence_digest: "e".repeat(64),
          denials: [
            {
              surface:
                area === "network"
                  ? ("connect" as const)
                  : area === "process"
                    ? ("spawn" as const)
                    : ("read" as const),
              allowed: false as const,
              evidence_digest: "f".repeat(64),
            },
          ],
        }),
      ),
    });
    service.approveCandidate(h.actor, {
      candidate_id: "candidate-approved",
      expected_candidate_digest: accepted.candidate_digest,
    });
    h.applyImprovementCandidates(service);
    unlock(h);

    const page = h.workbench.workbench.getImprovementCandidatePage(h.actor, {
      candidate_id: "candidate-approved",
    });
    expect(page.status).toBe(200);
    expect(page.body).toContain("授权效果 review_only");
    expect(page.body).toContain("尚未用于激活");
    expect(page.body).not.toContain("action.approve");
  });

  it("失败评估显示失败计数与阻断项，且不提供批准入口", () => {
    const h = createHarness();
    harness = h;
    const service = new ImprovementCandidateService(h.deps, request());
    const accepted = service.register(h.actor, candidate("candidate-failed"));
    if (accepted.outcome !== "accepted") {
      throw new Error("expected accepted");
    }
    service.recordEvaluation(h.actor, {
      evidence_id: "evidence-failed",
      candidate_id: "candidate-failed",
      candidate_digest: accepted.candidate_digest,
      checklist_id: DEFAULT_IMPROVEMENT_CHECKLIST.checklist_id,
      checklist_version: DEFAULT_IMPROVEMENT_CHECKLIST.checklist_version,
      toolchain_digest: "c".repeat(64),
      fixture_digest: "d".repeat(64),
      executed_at: "2026-11-16T00:00:00.000Z",
      synthetic: true,
      checks: DEFAULT_IMPROVEMENT_CHECKLIST.checks.map((check, index) => ({
        check_id: check.check_id,
        outcome: index === 0 ? ("failed" as const) : ("passed" as const),
        evidence_digest: "e".repeat(64),
      })),
    });
    h.applyImprovementCandidates(service);
    unlock(h);

    const page = h.workbench.workbench.getImprovementCandidatePage(h.actor, {
      candidate_id: "candidate-failed",
    });
    expect(page.status).toBe(200);
    expect(page.body).toContain("状态 failed");
    expect(page.body).toContain("失败 1");
    expect(page.body).toContain("evaluation_failed");
    expect(page.body).toContain("不能批准");
    expect(page.body).not.toContain("action.approve");
  });
});
