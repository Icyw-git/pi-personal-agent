/**
 * LATER-01：合成改进候选登记与只读审查视图。
 *
 * 只使用临时私有库与合成声明；不读取文件、不应用 diff、不构建/测试、
 * 不评估或激活。列表只返回计数与摘要。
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
const DIFF_CANARY = "CANARY-IMPROVEMENT-DIFF-BODY";

function request(overrides: Record<string, unknown> = {}): Record<string, unknown> {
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
    checklist_id: "synthetic-baseline-v1",
    toolchain_digest: "c".repeat(64),
    fixture_digest: "d".repeat(64),
    channel: "synthetic",
    model_egress: "none",
    ...overrides,
  };
}

function candidate(
  candidate_id: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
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

function isolation(
  candidateId: string,
  candidateDigest: string,
): Record<string, unknown> {
  const surfaces = {
    filesystem: "read",
    network: "connect",
    credentials: "read",
    process: "spawn",
  } as const;
  return {
    evidence_id: "isolation-redo",
    candidate_id: candidateId,
    candidate_digest: candidateDigest,
    isolation_kind: "container",
    artifact_digest: candidateDigest,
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
            surface: surfaces[area],
            allowed: false as const,
            evidence_digest: "f".repeat(64),
          },
        ],
      }),
    ),
  };
}

function evaluation(candidateId: string, candidateDigest: string): Record<string, unknown> {
  return {
    evidence_id: "evidence-redo",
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
  };
}

describe("合成改进候选登记", () => {
  let harness: Harness | undefined;

  afterEach(() => {
    harness?.cleanup();
    harness = undefined;
  });

  it("接受范围内候选、返回安全摘要，不保存越权候选", () => {
    const h = createHarness();
    harness = h;
    const service = new ImprovementCandidateService(h.deps, request());

    const accepted = service.register(h.actor, candidate("candidate-one"));
    expect(accepted).toMatchObject({
      outcome: "accepted",
      candidate_id: "candidate-one",
      status: "candidate",
      file_count: 1,
      total_bytes: 120,
      diff_lines: 4,
      new_dependency_count: 0,
      synthetic: true,
      real_execution: "not_run",
    });

    const rejected = service.register(
      h.actor,
      candidate("candidate-bad", {
        permission_delta: { added: ["action.approve"], removed: [] },
      }),
    );
    expect(rejected).toMatchObject({
      outcome: "rejected",
      reason: "permission_escalation",
    });

    const view = service.list(h.actor);
    expect(view.candidates).toHaveLength(1);
    expect(view).toMatchObject({
      request_id: "synthetic-request",
      channel: "synthetic",
      model_egress: "none",
      real_execution: "not_run",
    });
    const serialized = JSON.stringify(view);
    expect(serialized).not.toContain(FILE_PATH);
    expect(serialized).not.toContain(DIFF_CANARY);
    expect(h.logLines.join("\n")).not.toContain(DIFF_CANARY);
  });

  it("重复标识或重复 revision 拒绝覆盖", () => {
    const h = createHarness();
    harness = h;
    const service = new ImprovementCandidateService(h.deps, request());
    service.register(h.actor, candidate("candidate-one"));

    expect(
      codeOf(() => service.register(h.actor, candidate("candidate-one"))),
    ).toBe("precondition_failed");
    expect(
      codeOf(() =>
        service.register(
          h.actor,
          candidate("candidate-two", { revision: 1 }),
        ),
      ),
    ).toBe("precondition_failed");

    const view = service.list(h.actor);
    expect(view.candidates).toHaveLength(1);
  });

  it("按 revision 排序，并要求已验证本机 actor", () => {
    const h = createHarness();
    harness = h;
    const service = new ImprovementCandidateService(h.deps, request());
    service.register(h.actor, candidate("candidate-two", { revision: 2 }));
    service.register(h.actor, candidate("candidate-one", { revision: 1 }));

    expect(service.list(h.actor).candidates.map((item) => item.revision)).toEqual([
      1, 2,
    ]);
    expect(codeOf(() => service.list({}))).toBe("forbidden");
    expect(codeOf(() => service.register({}, candidate("candidate-x")))).toBe(
      "forbidden",
    );
  });

  it("审查包返回完整合成 diff 与未评估状态，未知候选失败关闭", () => {
    const h = createHarness();
    harness = h;
    const service = new ImprovementCandidateService(h.deps, request());
    service.register(h.actor, candidate("candidate-one"));

    const detail = service.review(h.actor, { candidate_id: "candidate-one" });
    expect(detail).toMatchObject({
      candidate_id: "candidate-one",
      revision: 1,
      synthetic: true,
      real_execution: "not_run",
      evaluation: { status: "not_evaluated" },
    });
    expect(detail.diff).toContain(DIFF_CANARY);
    expect(detail.files[0]?.path).toBe(FILE_PATH);

    expect(
      codeOf(() =>
        service.review(h.actor, { candidate_id: "missing-candidate" }),
      ),
    ).toBe("precondition_failed");
    expect(codeOf(() => service.review(h.actor, {}))).toBe("invalid_request");
    expect(codeOf(() => service.review({}, { candidate_id: "candidate-one" }))).toBe(
      "forbidden",
    );
  });

  it("重启后加载候选与证据，请求漂移失败关闭", () => {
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

    h.reopen();
    const reloaded = new ImprovementCandidateService(h.deps, request());
    const view = reloaded.list(h.actor);
    expect(view.ready_for_review).toBe(1);
    expect(view.candidates[0]).toMatchObject({
      candidate_id: "candidate-one",
      evaluation_status: "ready_for_review",
    });
    expect(reloaded.review(h.actor, { candidate_id: "candidate-one" }).diff).toContain(
      DIFF_CANARY,
    );

    expect(
      codeOf(
        () =>
          new ImprovementCandidateService(
            h.deps,
            request({ goal: "changed goal" }),
          ),
      ),
    ).toBe("precondition_failed");
  });

  it("加载期校验重做链：旧候选未拒绝或多份重做都失败关闭", () => {
    const h = createHarness();
    harness = h;
    const service = new ImprovementCandidateService(h.deps, request());
    service.register(h.actor, candidate("candidate-one"));
    service.register(h.actor, candidate("candidate-two", { revision: 2 }));

    const readWorkspace = (): {
      candidates: Record<string, unknown>[];
    } => {
      const record = h.deps.store.read((tx) =>
        tx.findImprovementWorkspace("synthetic-request"),
      );
      if (record === undefined) {
        throw new Error("expected workspace");
      }
      return JSON.parse(record) as { candidates: Record<string, unknown>[] };
    };

    // 旧候选尚无拒绝决定：重做链不自洽，加载期必须拒绝。
    const tampered = readWorkspace();
    const second = tampered.candidates.find(
      (item) => item.candidate_id === "candidate-two",
    ) as Record<string, unknown>;
    second.supersedes_candidate_id = "candidate-one";
    h.deps.store.transaction((tx) =>
      tx.saveImprovementWorkspace(
        "synthetic-request",
        JSON.stringify(tampered),
        h.clock.now(),
      ),
    );
    expect(
      codeOf(() => new ImprovementCandidateService(h.deps, request())),
    ).toBe("internal_error");
  });

  it("只允许拒绝已通过评估的候选，决定持久化且不可重复", () => {
    const h = createHarness();
    harness = h;
    const service = new ImprovementCandidateService(h.deps, request());
    const accepted = service.register(h.actor, candidate("candidate-one"));
    if (accepted.outcome !== "accepted") {
      throw new Error("expected accepted");
    }

    expect(
      codeOf(() =>
        service.rejectCandidate(h.actor, {
          candidate_id: "candidate-one",
          expected_candidate_digest: accepted.candidate_digest,
          reason: "manual_reject",
        }),
      ),
    ).toBe("precondition_failed");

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

    const rejected = service.rejectCandidate(h.actor, {
      candidate_id: "candidate-one",
      expected_candidate_digest: accepted.candidate_digest,
      reason: "manual_reject",
    });
    expect(rejected).toMatchObject({
      outcome: "rejected",
      candidate_id: "candidate-one",
      reason: "manual_reject",
      decided_by: h.actor.actor_id,
      real_execution: "not_run",
    });
    expect(service.list(h.actor)).toMatchObject({
      ready_for_review: 0,
      rejected: 1,
    });
    expect(service.review(h.actor, { candidate_id: "candidate-one" }).decision).toMatchObject({
      status: "rejected",
      reason: "manual_reject",
    });

    expect(
      codeOf(() =>
        service.rejectCandidate(h.actor, {
          candidate_id: "candidate-one",
          expected_candidate_digest: accepted.candidate_digest,
          reason: "manual_reject",
        }),
      ),
    ).toBe("precondition_failed");
    expect(
      codeOf(() =>
        service.rejectCandidate(h.actor, {
          candidate_id: "candidate-one",
          expected_candidate_digest: "f".repeat(64),
          reason: "manual_reject",
        }),
      ),
    ).toBe("precondition_failed");

    h.reopen();
    const reloaded = new ImprovementCandidateService(h.deps, request());
    expect(reloaded.list(h.actor).rejected).toBe(1);
    expect(
      reloaded.review(h.actor, { candidate_id: "candidate-one" }).decision,
    ).toMatchObject({ status: "rejected", reason: "manual_reject" });
  });

  it("重做候选只能关联已拒绝旧候选，且每份旧候选只允许一次", () => {
    const h = createHarness();
    harness = h;
    const service = new ImprovementCandidateService(h.deps, request());
    const first = service.register(h.actor, candidate("candidate-one"));
    if (first.outcome !== "accepted") {
      throw new Error("expected accepted");
    }

    // 旧候选尚未被拒绝时不能重做。
    expect(
      codeOf(() =>
        service.register(
          h.actor,
          candidate("candidate-redo-early", {
            revision: 2,
            supersedes_candidate_id: "candidate-one",
          }),
        ),
      ),
    ).toBe("precondition_failed");

    service.recordEvaluation(h.actor, {
      evidence_id: "evidence-one",
      candidate_id: "candidate-one",
      candidate_digest: first.candidate_digest,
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
      expected_candidate_digest: first.candidate_digest,
      reason: "manual_reject",
    });

    const redo = service.register(
      h.actor,
      candidate("candidate-redo", {
        revision: 2,
        supersedes_candidate_id: "candidate-one",
      }),
    );
    expect(redo).toMatchObject({
      outcome: "accepted",
      candidate_id: "candidate-redo",
      revision: 2,
    });
    expect(
      service.list(h.actor).candidates.find(
        (item) => item.candidate_id === "candidate-redo",
      )?.supersedes_candidate_id,
    ).toBe("candidate-one");

    // 同一旧候选只允许一个重做版本；旧工件不被改写。
    expect(
      codeOf(() =>
        service.register(
          h.actor,
          candidate("candidate-redo-two", {
            revision: 3,
            supersedes_candidate_id: "candidate-one",
          }),
        ),
      ),
    ).toBe("precondition_failed");
    const selfReference = service.register(
      h.actor,
      candidate("candidate-self", {
        revision: 3,
        supersedes_candidate_id: "candidate-self",
      }),
    );
    expect(selfReference).toMatchObject({
      outcome: "rejected",
      reason: "request_mismatch",
    });
    expect(
      service.list(h.actor).candidates.find(
        (item) => item.candidate_id === "candidate-one",
      )?.decision_status,
    ).toBe("rejected");
  });

  it("批准（含已过期批准）不构成重做依据，退回后才可重做", () => {
    const h = createHarness();
    harness = h;
    const service = new ImprovementCandidateService(h.deps, request());
    const accepted = service.register(h.actor, candidate("candidate-one"));
    if (accepted.outcome !== "accepted") {
      throw new Error("expected accepted");
    }
    service.recordEvaluation(
      h.actor,
      evaluation("candidate-one", accepted.candidate_digest),
    );
    service.recordIsolation(
      h.actor,
      isolation("candidate-one", accepted.candidate_digest),
    );
    service.approveCandidate(h.actor, {
      candidate_id: "candidate-one",
      expected_candidate_digest: accepted.candidate_digest,
    });

    // 有效批准不是拒绝：不能据此生成重做版本。
    expect(
      codeOf(() =>
        service.register(
          h.actor,
          candidate("candidate-redo", {
            revision: 2,
            supersedes_candidate_id: "candidate-one",
          }),
        ),
      ),
    ).toBe("precondition_failed");

    // 批准过期后回到待审查，同样不是拒绝。
    h.clock.advanceMs(60 * 60 * 1000 + 1);
    expect(
      codeOf(() =>
        service.register(
          h.actor,
          candidate("candidate-redo", {
            revision: 2,
            supersedes_candidate_id: "candidate-one",
          }),
        ),
      ),
    ).toBe("precondition_failed");

    // 明确退回后才允许重做。
    service.rejectCandidate(h.actor, {
      candidate_id: "candidate-one",
      expected_candidate_digest: accepted.candidate_digest,
      reason: "manual_reject",
    });
    expect(
      service.register(
        h.actor,
        candidate("candidate-redo", {
          revision: 2,
          supersedes_candidate_id: "candidate-one",
        }),
      ),
    ).toMatchObject({ outcome: "accepted", candidate_id: "candidate-redo" });
  });

  it("加载期拒绝以批准候选为重做目标的记录", () => {
    const h = createHarness();
    harness = h;
    const service = new ImprovementCandidateService(h.deps, request());
    const accepted = service.register(h.actor, candidate("candidate-one"));
    if (accepted.outcome !== "accepted") {
      throw new Error("expected accepted");
    }
    service.recordEvaluation(
      h.actor,
      evaluation("candidate-one", accepted.candidate_digest),
    );
    service.recordIsolation(
      h.actor,
      isolation("candidate-one", accepted.candidate_digest),
    );
    service.approveCandidate(h.actor, {
      candidate_id: "candidate-one",
      expected_candidate_digest: accepted.candidate_digest,
    });

    // 绕过登记规则直接写入一份“重做自已批准候选”的记录：旧校验只要求
    // 旧候选有决定，现在要求该决定必须是拒绝。
    h.store.transaction((tx) => {
      const stored = tx.findImprovementWorkspace("synthetic-request");
      if (stored === undefined) {
        throw new Error("missing workspace");
      }
      const workspace = JSON.parse(stored) as {
        candidates: Record<string, unknown>[];
      };
      const base = workspace.candidates[0] as Record<string, unknown>;
      workspace.candidates.push({
        ...base,
        candidate_id: "candidate-forged",
        revision: 2,
        supersedes_candidate_id: "candidate-one",
      });
      tx.saveImprovementWorkspace(
        "synthetic-request",
        JSON.stringify(workspace),
        h.clock.now(),
      );
    });
    expect(
      codeOf(() => new ImprovementCandidateService(h.deps, request())),
    ).toBe("internal_error");
  });

  it("请求范围自相矛盾时构造期拒绝", () => {
    const h = createHarness();
    harness = h;
    expect(
      codeOf(
        () =>
          new ImprovementCandidateService(
            h.deps,
            request({ forbidden_files: [FILE_PATH] }),
          ),
      ),
    ).toBe("invalid_request");
  });
});


describe("改进请求停止与预算", () => {
  let harness: Harness | undefined;

  afterEach(() => {
    harness?.cleanup();
    harness = undefined;
  });

  it("停止后拒绝新候选与证据，但保留既有候选并展示原因", () => {
    const h = createHarness();
    harness = h;
    const service = new ImprovementCandidateService(h.deps, request());
    const accepted = service.register(h.actor, candidate("candidate-one"));
    if (accepted.outcome !== "accepted") {
      throw new Error("expected accepted");
    }

    const stopped = service.stopRequest(h.actor, { reason: "manual_cancel" });
    expect(stopped).toMatchObject({
      outcome: "stopped",
      reason: "manual_cancel",
      preserved_candidates: 1,
      preserved_evidence: 0,
      preserved_decisions: 0,
      real_execution: "not_run",
    });

    const view = service.list(h.actor);
    expect(view.stopped).toBe("manual_cancel");
    expect(view.candidates[0]).toMatchObject({
      candidate_id: "candidate-one",
      stopped_reason: "manual_cancel",
    });

    expect(service.register(h.actor, candidate("candidate-two"))).toMatchObject({
      outcome: "rejected",
      reason: "budget_exhausted",
    });
    expect(
      codeOf(() =>
        service.recordEvaluation(h.actor, {
          evidence_id: "evidence-one",
          candidate_id: "candidate-one",
          candidate_digest: accepted.candidate_digest,
          checklist_id: DEFAULT_IMPROVEMENT_CHECKLIST.checklist_id,
          checklist_version: DEFAULT_IMPROVEMENT_CHECKLIST.checklist_version,
          toolchain_digest: "c".repeat(64),
          fixture_digest: "d".repeat(64),
          executed_at: "2026-11-17T00:00:00.000Z",
          synthetic: true,
          checks: DEFAULT_IMPROVEMENT_CHECKLIST.checks.map((check) => ({
            check_id: check.check_id,
            outcome: "passed" as const,
            evidence_digest: "e".repeat(64),
          })),
        }),
      ),
    ).toBe("precondition_failed");

    expect(service.stopRequest(h.actor, { reason: "budget_time" })).toMatchObject({
      outcome: "already_stopped",
      reason: "manual_cancel",
    });

    // 隔离证据同样属于推进评估链，停止后不得再登记。
    expect(
      codeOf(() =>
        service.recordIsolation(h.actor, {
          evidence_id: "isolation-after-stop",
          candidate_id: "candidate-one",
          candidate_digest: accepted.candidate_digest,
          isolation_kind: "container",
          artifact_digest: accepted.candidate_digest,
          toolchain_digest: "c".repeat(64),
          fixture_digest: "d".repeat(64),
          measured_at: "2026-11-17T00:00:00.000Z",
          synthetic: true,
          areas: [
            {
              area: "filesystem",
              level: "verified_isolated",
              evidence_digest: "e".repeat(64),
              denials: [
                { surface: "read", allowed: false, evidence_digest: "e".repeat(64) },
              ],
            },
            {
              area: "network",
              level: "verified_isolated",
              evidence_digest: "e".repeat(64),
              denials: [
                { surface: "connect", allowed: false, evidence_digest: "e".repeat(64) },
              ],
            },
            {
              area: "credentials",
              level: "verified_isolated",
              evidence_digest: "e".repeat(64),
              denials: [
                { surface: "read", allowed: false, evidence_digest: "e".repeat(64) },
              ],
            },
            {
              area: "process",
              level: "verified_isolated",
              evidence_digest: "e".repeat(64),
              denials: [
                { surface: "spawn", allowed: false, evidence_digest: "e".repeat(64) },
              ],
            },
          ],
        }),
      ),
    ).toBe("precondition_failed");
    expect(service.list(h.actor).candidates[0]).toMatchObject({
      isolation_status: "not_recorded",
    });
  });

  it("停止状态持久化，重启后仍拒绝新候选", () => {
    const h = createHarness();
    harness = h;
    const service = new ImprovementCandidateService(h.deps, request());
    service.stopRequest(h.actor, { reason: "baseline_drift" });

    h.reopen();
    const reloaded = new ImprovementCandidateService(h.deps, request());
    expect(reloaded.list(h.actor).stopped).toBe("baseline_drift");
    expect(reloaded.register(h.actor, candidate("candidate-late"))).toMatchObject({
      outcome: "rejected",
      reason: "budget_exhausted",
    });
  });

  it("预算用尽或基线漂移时给出固定停止原因，未用尽保持 open", () => {
    const h = createHarness();
    harness = h;
    const service = new ImprovementCandidateService(h.deps, request());
    const base = {
      rounds: 0,
      tokens: 0,
      minutes: 0,
      baseline_digest: BASELINE,
    };
    expect(service.budget(h.actor, base)).toMatchObject({
      state: "open",
      rounds_limit: 3,
      tokens_limit: 30_000,
      minutes_limit: 20,
    });
    expect(
      service.budget(h.actor, { ...base, rounds: 3 }),
    ).toMatchObject({ state: "stop", stop_reason: "budget_rounds" });
    expect(
      service.budget(h.actor, { ...base, tokens: 30_000 }),
    ).toMatchObject({ state: "stop", stop_reason: "budget_tokens" });
    expect(
      service.budget(h.actor, { ...base, minutes: 20 }),
    ).toMatchObject({ state: "stop", stop_reason: "budget_time" });
    expect(
      service.budget(h.actor, { ...base, baseline_digest: "9".repeat(64) }),
    ).toMatchObject({ state: "stop", stop_reason: "baseline_drift" });
  });
});


describe("改进请求停止的工作台展示", () => {
  let harness: Harness | undefined;

  afterEach(() => {
    harness?.cleanup();
    harness = undefined;
  });

  it("审查页与列表显示请求已停止原因", () => {
    const h = createHarness();
    harness = h;
    const service = new ImprovementCandidateService(h.deps, request());
    service.register(h.actor, candidate("candidate-one"));
    service.stopRequest(h.actor, { reason: "budget_rounds" });
    h.applyImprovementCandidates(service);
    h.workbench.workbench.openSession(h.actor, {
      code: h.workbenchOptions.unlockCode,
    });

    const page = h.workbench.workbench.getImprovementCandidatePage(h.actor, {
      candidate_id: "candidate-one",
    });
    expect(page.body).toContain("请求已停止");
    expect(page.body).toContain("budget_rounds");
    expect(page.body).not.toContain("<form");
  });
});


describe("改进请求与评估清单绑定", () => {
  let harness: Harness | undefined;

  afterEach(() => {
    harness?.cleanup();
    harness = undefined;
  });

  it("重启时换同 ID 不同版本或不同内容清单被拒绝", () => {
    const h = createHarness();
    harness = h;
    new ImprovementCandidateService(h.deps, request());
    h.reopen();

    // 同 ID、版本不同：不能静默换评估目标。
    expect(
      codeOf(
        () =>
          new ImprovementCandidateService(h.deps, request(), {
            ...DEFAULT_IMPROVEMENT_CHECKLIST,
            checklist_version: 2,
          }),
      ),
    ).toBe("precondition_failed");

    // 同 ID、同版本、内容不同（改检查标识）：同样拒绝。
    expect(
      codeOf(
        () =>
          new ImprovementCandidateService(h.deps, request(), {
            ...DEFAULT_IMPROVEMENT_CHECKLIST,
            checks: DEFAULT_IMPROVEMENT_CHECKLIST.checks.map(
              (check, index) =>
                index === 0 ? { ...check, check_id: "renamed-check" } : check,
            ),
          }),
      ),
    ).toBe("precondition_failed");

    // 完全一致仍可加载。
    expect(
      codeOf(
        () =>
          new ImprovementCandidateService(
            h.deps,
            request(),
            DEFAULT_IMPROVEMENT_CHECKLIST,
          ),
      ),
    ).toBe("unexpected_success");
  });

  it("注入清单与请求声明不一致时构造期失败关闭", () => {
    const h = createHarness();
    harness = h;
    expect(
      codeOf(
        () =>
          new ImprovementCandidateService(h.deps, request(), {
            ...DEFAULT_IMPROVEMENT_CHECKLIST,
            checklist_id: "another-checklist",
          }),
      ),
    ).toBe("invalid_request");
    // 一致时正常构造。
    expect(
      codeOf(
        () =>
          new ImprovementCandidateService(
            h.deps,
            request(),
            DEFAULT_IMPROVEMENT_CHECKLIST,
          ),
      ),
    ).toBe("unexpected_success");
  });
});


describe("候选保留摘要", () => {
  let harness: Harness | undefined;

  afterEach(() => {
    harness?.cleanup();
    harness = undefined;
  });

  it("按状态区分必须保留与可人工清理，且不自动删除", () => {
    const h = createHarness();
    harness = h;
    const service = new ImprovementCandidateService(h.deps, request());
    const accepted = service.register(h.actor, candidate("candidate-one"));
    if (accepted.outcome !== "accepted") {
      throw new Error("expected accepted");
    }
    service.register(h.actor, candidate("candidate-two", { revision: 2 }));

    const before = service.retention(h.actor);
    expect(before).toMatchObject({
      total: 2,
      awaiting_review: 0,
      rejected: 0,
      not_evaluated: 2,
      policy: "manual_only",
      auto_deleted: 0,
      real_execution: "not_run",
    });
    expect(before.candidates[0]).toMatchObject({
      state: "not_evaluated",
      must_keep: false,
    });

    service.recordEvaluation(h.actor, {
      evidence_id: "evidence-one",
      candidate_id: "candidate-one",
      candidate_digest: accepted.candidate_digest,
      checklist_id: DEFAULT_IMPROVEMENT_CHECKLIST.checklist_id,
      checklist_version: DEFAULT_IMPROVEMENT_CHECKLIST.checklist_version,
      toolchain_digest: "c".repeat(64),
      fixture_digest: "d".repeat(64),
      executed_at: "2026-11-17T00:00:00.000Z",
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

    const after = service.retention(h.actor);
    expect(after).toMatchObject({ rejected: 1, not_evaluated: 1 });
    expect(after.candidates[0]).toMatchObject({
      candidate_id: "candidate-one",
      state: "rejected",
      must_keep: true,
      evaluated: true,
      rejected: true,
    });
    // 候选仍保留，未被删除。
    expect(service.list(h.actor).candidates).toHaveLength(2);
  });

  it("手机只读拒绝本机 actor", () => {
    const h = createHarness();
    harness = h;
    const service = new ImprovementCandidateService(h.deps, request());
    expect(codeOf(() => service.retentionForDevice(h.actor))).toBe("forbidden");
  });
});


describe("改进候选保留摘要工作台页", () => {
  let harness: Harness | undefined;

  afterEach(() => {
    harness?.cleanup();
    harness = undefined;
  });

  it("未装配时返回空视图，锁定页不含候选", () => {
    const h = createHarness();
    harness = h;
    const locked = h.workbench.workbench.getImprovementRetentionPage(h.actor);
    expect(locked.body).not.toContain("candidate-one");

    h.workbench.workbench.openSession(h.actor, {
      code: h.workbenchOptions.unlockCode,
    });
    expect(h.workbench.workbench.getImprovementRetention(h.actor)).toEqual({
      request_id: "",
      candidates: [],
      total: 0,
      awaiting_review: 0,
      approved: 0,
      rejected: 0,
      not_evaluated: 0,
      failed: 0,
      policy: "manual_only",
      auto_deleted: 0,
      real_execution: "not_run",
      synthetic: true,
    });
  });

  it("展示保留结论且无清理入口", () => {
    const h = createHarness();
    harness = h;
    const service = new ImprovementCandidateService(h.deps, request());
    service.register(h.actor, candidate("candidate-one"));
    h.applyImprovementCandidates(service);
    h.workbench.workbench.openSession(h.actor, {
      code: h.workbenchOptions.unlockCode,
    });

    const page = h.workbench.workbench.getImprovementRetentionPage(h.actor);
    expect(page.status).toBe(200);
    expect(page.body).toContain("candidate-one");
    expect(page.body).toContain("manual_only");
    expect(page.body).toContain("自动删除 0");
    expect(page.body).not.toContain("<form");
    expect(page.body).not.toContain("<script");
  });
});


describe("候选登记受请求轮数预算约束", () => {
  let harness: Harness | undefined;

  afterEach(() => {
    harness?.cleanup();
    harness = undefined;
  });

  it("达到 max_rounds 后拒绝新候选，且不写入", () => {
    const h = createHarness();
    harness = h;
    const service = new ImprovementCandidateService(
      h.deps,
      request({
        budget: {
          max_rounds: 1,
          max_minutes: 20,
          max_tokens: 30_000,
          test_timeout_seconds: 60,
        },
      }),
    );
    expect(service.register(h.actor, candidate("candidate-one"))).toMatchObject({
      outcome: "accepted",
    });
    expect(
      service.register(h.actor, candidate("candidate-two", { revision: 2 })),
    ).toMatchObject({ outcome: "rejected", reason: "budget_exhausted" });
    expect(service.list(h.actor).candidates).toHaveLength(1);
    expect(service.budget(h.actor, {
      rounds: 1,
      tokens: 0,
      minutes: 0,
      baseline_digest: BASELINE,
    })).toMatchObject({ state: "stop", stop_reason: "budget_rounds" });
  });
});
