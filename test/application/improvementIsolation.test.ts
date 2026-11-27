/**
 * LATER-02：隔离边界证据登记与持久化。
 *
 * 只使用临时私有库与合成声明；不执行测试、不启动进程或虚拟机、不探测网络。
 */

import { afterEach, describe, expect, it } from "vitest";
import { ImprovementCandidateService } from "../../src/application/improvementCandidateService.js";
import { AppError } from "../../src/contracts/errors.js";
import { DEFAULT_IMPROVEMENT_CHECKLIST } from "../../src/contracts/improvementEvaluation.js";
import type {
  ImprovementBoundaryArea,
  ImprovementIsolationEvidence,
} from "../../src/contracts/improvementIsolation.js";
import {
  createHarness,
  type Harness,
} from "../support/harness.js";

const BASELINE = "a".repeat(64);
const FILE_PATH = "src/adapters/fake/fakeCourseNoticeMapper.ts";
const DENIAL_SURFACES: Readonly<
  Record<ImprovementBoundaryArea, "read" | "write" | "connect" | "spawn">
> = {
  filesystem: "read",
  network: "connect",
  credentials: "read",
  process: "spawn",
};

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
    diff: `--- a/${FILE_PATH}\n+++ b/${FILE_PATH}\n+export const field = 1;\n`,
    permission_delta: { added: [], removed: [] },
    new_dependencies: [],
    synthetic: true,
  };
}

function isolation(
  candidateId: string,
  candidateDigest: string,
): ImprovementIsolationEvidence {
  return {
    evidence_id: "isolation-one",
    candidate_id: candidateId,
    candidate_digest: candidateDigest,
    isolation_kind: "container",
    artifact_digest: candidateDigest,
    toolchain_digest: "c".repeat(64),
    fixture_digest: "d".repeat(64),
    measured_at: "2026-11-16T00:00:00.000Z",
    synthetic: true,
    areas: (
      ["filesystem", "network", "credentials", "process"] as const
    ).map((area) => ({
      area,
      level: "verified_isolated" as const,
      evidence_digest: "e".repeat(64),
      denials: [
        {
          surface: DENIAL_SURFACES[area],
          allowed: false as const,
          evidence_digest: "f".repeat(64),
        },
      ],
    })),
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

describe("隔离边界证据登记", () => {
  let harness: Harness | undefined;

  afterEach(() => {
    harness?.cleanup();
    harness = undefined;
  });

  it("接受完整证据、更新列表与审查包状态，并在重启后保留", () => {
    const h = createHarness();
    harness = h;
    const service = new ImprovementCandidateService(h.deps, request());
    const accepted = service.register(h.actor, candidate("candidate-one"));
    if (accepted.outcome !== "accepted") {
      throw new Error("expected accepted");
    }

    expect(
      service.list(h.actor).candidates[0]?.isolation_status,
    ).toBe("not_recorded");

    const result = service.recordIsolation(
      h.actor,
      isolation("candidate-one", accepted.candidate_digest),
    );
    expect(result).toMatchObject({
      outcome: "verified",
      candidate_id: "candidate-one",
      isolation_kind: "container",
      name_is_proof: false,
      execution: "not_run",
    });

    const view = service.review(h.actor, { candidate_id: "candidate-one" });
    expect(view.isolation).toMatchObject({
      status: "verified",
      isolation_kind: "container",
      name_is_proof: false,
    });
    expect(service.list(h.actor).candidates[0]?.isolation_status).toBe(
      "verified",
    );
    expect(service.list(h.actor).candidates[0]?.review_ready).toBe(false);
    expect(service.list(h.actor).candidates[0]?.review_blockers).toEqual([
      "not_evaluated",
    ]);

    h.reopen();
    const reloaded = new ImprovementCandidateService(h.deps, request());
    expect(reloaded.list(h.actor).candidates[0]?.isolation_status).toBe(
      "verified",
    );
    expect(
      reloaded.review(h.actor, { candidate_id: "candidate-one" }).isolation
        .status,
    ).toBe("verified");
  });

  it("等级不足或缺少拒绝项时拒绝且不保存", () => {
    const h = createHarness();
    harness = h;
    const service = new ImprovementCandidateService(h.deps, request());
    const accepted = service.register(h.actor, candidate("candidate-one"));
    if (accepted.outcome !== "accepted") {
      throw new Error("expected accepted");
    }

    const declaredOnly = isolation("candidate-one", accepted.candidate_digest);
    const weak = service.recordIsolation(h.actor, {
      ...declaredOnly,
      areas: declaredOnly.areas.map((area) =>
        area.area === "network"
          ? { ...area, level: "declared" as const }
          : area,
      ),
    });
    expect(weak).toMatchObject({
      outcome: "rejected",
      reason: "level_insufficient",
    });

    const missingDenial = service.recordIsolation(h.actor, {
      ...declaredOnly,
      areas: declaredOnly.areas.map((area) =>
        area.area === "credentials" ? { ...area, denials: [] } : area,
      ),
    });
    expect(missingDenial).toMatchObject({
      outcome: "rejected",
      reason: "denial_missing",
    });
    expect(service.list(h.actor).candidates[0]?.isolation_status).toBe(
      "not_recorded",
    );
  });

  it("重复登记、未知候选与 actor 门失败关闭", () => {
    const h = createHarness();
    harness = h;
    const service = new ImprovementCandidateService(h.deps, request());
    const accepted = service.register(h.actor, candidate("candidate-one"));
    if (accepted.outcome !== "accepted") {
      throw new Error("expected accepted");
    }
    service.recordIsolation(
      h.actor,
      isolation("candidate-one", accepted.candidate_digest),
    );

    expect(
      codeOf(() =>
        service.recordIsolation(
          h.actor,
          isolation("candidate-one", accepted.candidate_digest),
        ),
      ),
    ).toBe("precondition_failed");
    expect(
      codeOf(() =>
        service.recordIsolation(
          h.actor,
          isolation("missing-candidate", accepted.candidate_digest),
        ),
      ),
    ).toBe("precondition_failed");
    expect(
      codeOf(() =>
        service.recordIsolation(
          {},
          isolation("candidate-one", accepted.candidate_digest),
        ),
      ),
    ).toBe("forbidden");
  });
});
