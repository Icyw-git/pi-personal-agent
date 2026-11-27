/**
 * §9.1：改进候选的正向审查批准。
 *
 * 只使用临时私有库与合成声明；批准只签发审查决定，不激活、不部署、
 * 不执行候选，也不读取文件或调用连接器。
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { ExtensionActivationService } from "../../src/application/extensionActivationService.js";
import { ImprovementCandidateService } from "../../src/application/improvementCandidateService.js";
import { AppError } from "../../src/contracts/errors.js";
import { DEFAULT_IMPROVEMENT_CHECKLIST } from "../../src/contracts/improvementEvaluation.js";
import type { ImprovementIsolationEvidence } from "../../src/contracts/improvementIsolation.js";
import { createHarness, type Harness } from "../support/harness.js";

const BASELINE = "a".repeat(64);
const FILE_PATH = "src/adapters/fake/fakeCourseNoticeMapper.ts";

function request(): Record<string, unknown> {
  return {
    request_id: "synthetic-approval-request",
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

function candidate(candidateId: string): Record<string, unknown> {
  return {
    candidate_id: candidateId,
    request_id: "synthetic-approval-request",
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
  const surfaces = {
    filesystem: "read",
    network: "connect",
    credentials: "read",
    process: "spawn",
  } as const;
  return {
    evidence_id: "isolation-approval",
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

function codeOf(action: () => unknown): string {
  try {
    action();
    return "unexpected_success";
  } catch (error) {
    return error instanceof AppError ? error.code : "internal_error";
  }
}

function readyCandidate(
  service: ImprovementCandidateService,
  h: Harness,
  candidateId = "candidate-one",
): string {
  const accepted = service.register(h.actor, candidate(candidateId));
  if (accepted.outcome !== "accepted") {
    throw new Error("expected accepted");
  }
  service.recordEvaluation(h.actor, {
    evidence_id: "evidence-approval",
    candidate_id: candidateId,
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
  service.recordIsolation(
    h.actor,
    isolation(candidateId, accepted.candidate_digest),
  );
  return accepted.candidate_digest;
}

describe("§9.1 改进候选审查批准", () => {
  let harness: Harness | undefined;

  afterEach(() => {
    harness?.cleanup();
    harness = undefined;
  });

  it("批准已就绪候选，签发摘要与期限，但不激活", () => {
    const h = createHarness();
    harness = h;
    const service = new ImprovementCandidateService(h.deps, request());
    const digest = readyCandidate(service, h);

    const result = service.approveCandidate(h.actor, {
      candidate_id: "candidate-one",
      expected_candidate_digest: digest,
    });
    expect(result).toMatchObject({
      outcome: "approved",
      candidate_id: "candidate-one",
      candidate_digest: digest,
      evidence_id: "evidence-approval",
      grants: "review_only",
      activation: "not_run",
      real_execution: "not_run",
    });
    expect(result.approval_digest).toMatch(/^[0-9a-f]{64}$/u);
    expect(Date.parse(result.expires_at)).toBeGreaterThan(
      Date.parse(h.clock.now()),
    );

    const view = service.list(h.actor);
    expect(view).toMatchObject({ approved: 1, ready_for_review: 0 });
    expect(view.candidates[0]).toMatchObject({
      decision_status: "approved",
      review_ready: false,
      review_blockers: ["approved"],
    });

    const detail = service.review(h.actor, { candidate_id: "candidate-one" });
    expect(detail.decision).toMatchObject({
      status: "approved",
      effect: "review_only",
      approval_digest: result.approval_digest,
    });
    // 批准摘要与 nonce 明文都不进入只读列表。
    expect(JSON.stringify(view)).not.toContain(result.approval_digest);
  });

  it("缺少隔离证据或已有决定时拒绝批准", () => {
    const h = createHarness();
    harness = h;
    const service = new ImprovementCandidateService(h.deps, request());
    const accepted = service.register(h.actor, candidate("candidate-one"));
    if (accepted.outcome !== "accepted") {
      throw new Error("expected accepted");
    }
    // 未评估：连批准所需证据都没有。
    expect(
      codeOf(() =>
        service.approveCandidate(h.actor, {
          candidate_id: "candidate-one",
          expected_candidate_digest: accepted.candidate_digest,
        }),
      ),
    ).toBe("precondition_failed");

    // 只补评估、不补隔离：批准仍失败关闭。
    service.recordEvaluation(h.actor, {
      evidence_id: "evidence-approval",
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
    expect(
      codeOf(() =>
        service.approveCandidate(h.actor, {
          candidate_id: "candidate-one",
          expected_candidate_digest: accepted.candidate_digest,
        }),
      ),
    ).toBe("precondition_failed");

    service.recordIsolation(
      h.actor,
      isolation("candidate-one", accepted.candidate_digest),
    );
    service.approveCandidate(h.actor, {
      candidate_id: "candidate-one",
      expected_candidate_digest: accepted.candidate_digest,
    });
    // 已有批准后不能再次决定。
    expect(
      codeOf(() =>
        service.approveCandidate(h.actor, {
          candidate_id: "candidate-one",
          expected_candidate_digest: accepted.candidate_digest,
        }),
      ),
    ).toBe("precondition_failed");
    // 批准后也不能再拒绝。
    expect(
      codeOf(() =>
        service.rejectCandidate(h.actor, {
          candidate_id: "candidate-one",
          expected_candidate_digest: accepted.candidate_digest,
          reason: "manual_reject",
        }),
      ),
    ).toBe("precondition_failed");
  });

  it("候选摘要漂移时拒绝批准", () => {
    const h = createHarness();
    harness = h;
    const service = new ImprovementCandidateService(h.deps, request());
    readyCandidate(service, h);
    expect(
      codeOf(() =>
        service.approveCandidate(h.actor, {
          candidate_id: "candidate-one",
          expected_candidate_digest: "0".repeat(64),
        }),
      ),
    ).toBe("precondition_failed");
  });

  it("批准持久化后重启仍按联合摘要复核，篡改则失败关闭", () => {
    const h = createHarness();
    harness = h;
    const service = new ImprovementCandidateService(h.deps, request());
    const digest = readyCandidate(service, h);
    const approved = service.approveCandidate(h.actor, {
      candidate_id: "candidate-one",
      expected_candidate_digest: digest,
    });

    h.reopen();
    const reloaded = new ImprovementCandidateService(h.deps, request());
    const view = reloaded.list(h.actor);
    expect(view.approved).toBe(1);
    expect(view.candidates[0]?.decision_status).toBe("approved");
    expect(
      reloaded.review(h.actor, { candidate_id: "candidate-one" }).decision,
    ).toMatchObject({
      status: "approved",
      approval_digest: approved.approval_digest,
    });

    // 篡改批准摘要：联合摘要不再匹配，加载失败关闭。
    h.store.transaction((tx) => {
      const stored = tx.findImprovementWorkspace("synthetic-approval-request");
      if (stored === undefined) {
        throw new Error("missing workspace");
      }
      const record = JSON.parse(stored) as {
        decisions: { approval_digest: string }[];
      };
      const decision = record.decisions[0];
      if (decision === undefined) {
        throw new Error("missing decision");
      }
      decision.approval_digest = "0".repeat(64);
      tx.saveImprovementWorkspace(
        "synthetic-approval-request",
        JSON.stringify(record),
        h.clock.now(),
      );
    });
    expect(
      codeOf(() => new ImprovementCandidateService(h.deps, request())),
    ).toBe("internal_error");
  });

  it("§9.1：批准到期后不再计为已批准，可重新审查", () => {
    const h = createHarness();
    harness = h;
    const service = new ImprovementCandidateService(h.deps, request());
    const digest = readyCandidate(service, h);
    service.approveCandidate(h.actor, {
      candidate_id: "candidate-one",
      expected_candidate_digest: digest,
    });

    // 批准期限内：仍显示已批准，重复批准被拒。
    expect(service.list(h.actor).approved).toBe(1);
    expect(
      codeOf(() =>
        service.approveCandidate(h.actor, {
          candidate_id: "candidate-one",
          expected_candidate_digest: digest,
        }),
      ),
    ).toBe("precondition_failed");

    // 越过 1 小时批准期限：候选回到待审查，审查包不再投影批准摘要。
    h.clock.advanceMs(60 * 60 * 1000 + 1);
    const view = service.list(h.actor);
    expect(view).toMatchObject({
      approved: 0,
      ready_for_review: 1,
      rejected: 0,
    });
    expect(view.candidates[0]).toMatchObject({
      decision_status: "none",
      review_ready: true,
      review_blockers: [],
    });
    expect(
      service.review(h.actor, { candidate_id: "candidate-one" }).decision,
    ).toEqual({ status: "none" });
    expect(service.retention(h.actor)).toMatchObject({
      approved: 0,
      awaiting_review: 1,
    });

    // 允许按同一摘要重新批准；新批准摘要与原批准独立。
    const reapproved = service.approveCandidate(h.actor, {
      candidate_id: "candidate-one",
      expected_candidate_digest: digest,
    });
    expect(reapproved).toMatchObject({
      outcome: "approved",
      grants: "review_only",
      activation: "not_run",
    });
    expect(service.list(h.actor).approved).toBe(1);

    // 重启后仍按新期限判断：过期状态不会因重启被“复活”为有效批准。
    h.clock.advanceMs(60 * 60 * 1000 + 1);
    h.reopen();
    const reloaded = new ImprovementCandidateService(h.deps, request());
    expect(reloaded.list(h.actor)).toMatchObject({
      approved: 0,
      ready_for_review: 1,
    });
    expect(
      reloaded.review(h.actor, { candidate_id: "candidate-one" }).decision,
    ).toEqual({ status: "none" });
  });

  it("§9.1：拒绝决定不随期限失效", () => {
    const h = createHarness();
    harness = h;
    const service = new ImprovementCandidateService(h.deps, request());
    const digest = readyCandidate(service, h);
    service.rejectCandidate(h.actor, {
      candidate_id: "candidate-one",
      expected_candidate_digest: digest,
      reason: "manual_reject",
    });

    h.clock.advanceMs(24 * 60 * 60 * 1000);
    const view = service.list(h.actor);
    expect(view).toMatchObject({ rejected: 1, ready_for_review: 0 });
    expect(view.candidates[0]?.decision_status).toBe("rejected");
    // 已拒绝仍不能改为批准。
    expect(
      codeOf(() =>
        service.approveCandidate(h.actor, {
          candidate_id: "candidate-one",
          expected_candidate_digest: digest,
        }),
      ),
    ).toBe("precondition_failed");
  });

  it("§10：激活器按当前审查批准复核，批准过期后零写入", () => {
    const h = createHarness();
    harness = h;
    const service = new ImprovementCandidateService(h.deps, request());
    const digest = readyCandidate(service, h);
    const approved = service.approveCandidate(h.actor, {
      candidate_id: "candidate-one",
      expected_candidate_digest: digest,
    });

    const activation = new ExtensionActivationService(
      h.deps,
      [
        {
          slot_id: "declarative.notice",
          level: "A",
          approved_artifact_id: "candidate-one",
          approved_artifact_digest: digest,
          approval_digest: approved.approval_digest,
        },
        {
          slot_id: "declarative.other",
          level: "A",
          approved_artifact_id: "candidate-one",
          approved_artifact_digest: digest,
          approval_digest: approved.approval_digest,
        },
      ],
      {
        approvalVerified: (_slotId, artifactDigest, approvalDigest) =>
          service.isApprovalCurrent(artifactDigest, approvalDigest),
        consumeApproval: (_slotId, artifactDigest, approvalDigest) => {
          service.consumeApproval(h.actor, artifactDigest, approvalDigest);
        },
      },
    );
    const intent = {
      intent_id: "intent-approval",
      slot_id: "declarative.notice",
      level: "A",
      artifact_id: "candidate-one",
      artifact_digest: digest,
      approval_digest: approved.approval_digest,
      expected_generation: 0,
      requested_at: "2026-11-16T00:00:00.000Z",
      synthetic: true,
    };
    expect(activation.activate(h.actor, intent)).toMatchObject({
      outcome: "switched",
      generation: 1,
    });

    // 批准过期后，另一个槽位不能再用同一批准切换。
    h.clock.advanceMs(60 * 60 * 1000 + 1);
    expect(service.isApprovalCurrent(digest, approved.approval_digest)).toBe(
      false,
    );
    expect(
      activation.activate(h.actor, {
        ...intent,
        intent_id: "intent-expired",
        slot_id: "declarative.other",
      }),
    ).toMatchObject({ outcome: "rejected", reason: "approval_unverified" });
    expect(
      activation
        .list(h.actor)
        .slots.find((slot) => slot.slot_id === "declarative.other")?.generation,
    ).toBe(0);
  });

  it("LATER-03：槽位写入回滚后重启保留旧版，已消费的批准无法重用", () => {
    const h = createHarness();
    harness = h;
    const { actor } = h;
    const slot = { slot_id: "declarative.notice", level: "A" as const };
    const previous = { artifact_id: "synthetic-notice-v1", artifact_digest: "1".repeat(64) };
    const oldApproval = "2".repeat(64);
    const initial = new ExtensionActivationService(h.deps, [{
      ...slot,
      approved_artifact_id: previous.artifact_id,
      approved_artifact_digest: previous.artifact_digest,
      approval_digest: oldApproval,
    }]);
    expect(initial.activate(actor, {
      ...slot, ...previous,
      intent_id: "synthetic-activate-v1",
      approval_digest: oldApproval,
      expected_generation: 0,
      requested_at: h.clock.now(),
      synthetic: true,
    })).toMatchObject({ outcome: "switched", generation: 1 });
    expect(initial.settle(actor, {
      intent_id: "synthetic-activate-v1", instance: "loaded_ready",
    })).toMatchObject({ outcome: "active", generation: 1, execution: "not_run" });

    const review = new ImprovementCandidateService(h.deps, request());
    const artifactId = "candidate-one";
    const digest = readyCandidate(review, h, artifactId);
    const approval = review.approveCandidate(actor, {
      candidate_id: artifactId, expected_candidate_digest: digest,
    });
    const intent = {
      ...slot,
      intent_id: "synthetic-activate-v2",
      artifact_id: artifactId,
      artifact_digest: digest,
      approval_digest: approval.approval_digest,
      expected_generation: 1,
      requested_at: h.clock.now(),
      synthetic: true,
    };
    const activator = (reviewer: ImprovementCandidateService, approvalDigest = approval.approval_digest) => new ExtensionActivationService(h.deps, [{
      ...slot,
      approved_artifact_id: artifactId,
      approved_artifact_digest: digest,
      approval_digest: approvalDigest,
    }], {
      approvalVerified: (_slot, artifactDigest, approvalDigest) =>
        reviewer.isApprovalCurrent(artifactDigest, approvalDigest),
      consumeApproval: (_slot, artifactDigest, approvalDigest) => {
        reviewer.consumeApproval(actor, artifactDigest, approvalDigest);
      },
    });
    const readSlots = () => h.store.read((tx) => tx.listExtensionSlots());
    const before = readSlots();
    const activation = activator(review);
    const consume = review.consumeApproval.bind(review);
    const transaction = h.store.transaction.bind(h.store);
    let attempted: readonly unknown[] | undefined;
    vi.spyOn(review, "consumeApproval").mockImplementationOnce((...args) => {
      const result = consume(...args);
      // 批准已提交，只有下一笔槽位事务在写入之后、提交之前失败。
      vi.spyOn(h.store, "transaction").mockImplementationOnce((write) => transaction((tx) => {
        write(tx);
        attempted = tx.listExtensionSlots().map((row) => JSON.parse(row) as unknown);
        throw new AppError("internal_error", "合成槽位提交前故障");
      }));
      return result;
    });

    expect(review.isApprovalCurrent(digest, approval.approval_digest)).toBe(true);
    expect(() => activation.activate(actor, intent)).toThrow(expect.objectContaining({
      code: "internal_error", message: "合成槽位提交前故障",
    }));
    expect(attempted).toMatchObject([{
      generation: 2,
      artifact_id: artifactId,
      records: expect.arrayContaining([expect.objectContaining({ intent_id: intent.intent_id, state: "switched" })]),
    }]);
    expect(activation.list(actor).slots[0]).toMatchObject({
      generation: 1, state: "active", artifact_id: previous.artifact_id,
    });
    expect(readSlots()).toEqual(before);

    h.reopen();
    const reopenedReview = new ImprovementCandidateService(h.deps, request());
    const recovered = activator(reopenedReview);
    expect(recovered.list(actor)).toMatchObject({ active: 1, pending: 0, slots: [{
      generation: 1, state: "active", artifact_id: previous.artifact_id,
    }] });
    expect(recovered.recovery(actor)).toMatchObject({ waiting: 0, manual_review: 0 });
    expect(reopenedReview.review(actor, { candidate_id: artifactId }).decision).toMatchObject({
      status: "approved", consumed_at: h.clock.now(),
    });
    expect(reopenedReview.isApprovalCurrent(digest, approval.approval_digest)).toBe(false);
    expect(recovered.activate(actor, intent)).toMatchObject({
      outcome: "rejected", reason: "approval_unverified",
    });
    expect(readSlots()).toEqual(before);
    expect(recovered.pinTask(actor, { slot_id: slot.slot_id, task_id: "synthetic-task-after-reopen" }))
      .toMatchObject({ outcome: "pinned", generation: 1, ...previous });

    h.clock.set(approval.expires_at);
    const renewed = reopenedReview.approveCandidate(actor, {
      candidate_id: artifactId, expected_candidate_digest: digest,
    });
    const resumed = activator(reopenedReview, renewed.approval_digest);
    expect(resumed.activate(actor, {
      ...intent,
      intent_id: "synthetic-activate-v2-reapproved",
      approval_digest: renewed.approval_digest,
      requested_at: h.clock.now(),
    })).toMatchObject({ outcome: "switched", generation: 2, state: "switched", execution: "not_run" });
  });

  it("§9.1：过期批准后允许退回，并清理旧 nonce", () => {
    const h = createHarness();
    harness = h;
    const service = new ImprovementCandidateService(h.deps, request());
    const digest = readyCandidate(service, h);
    const approved = service.approveCandidate(h.actor, {
      candidate_id: "candidate-one",
      expected_candidate_digest: digest,
    });
    const nonceRef = h.store.read((tx) => {
      const stored = tx.findImprovementWorkspace("synthetic-approval-request");
      const record = JSON.parse(stored ?? "{}") as {
        decisions?: { nonce_ref?: unknown }[];
      };
      return record.decisions?.[0]?.nonce_ref as
        | Parameters<typeof tx.getObject>[0]
        | undefined;
    });
    expect(nonceRef).toBeDefined();
    expect(h.store.read((tx) => tx.getObject(nonceRef!).content)).toBeTruthy();

    // 期限内：退回被拒（已有有效批准）。
    expect(
      codeOf(() =>
        service.rejectCandidate(h.actor, {
          candidate_id: "candidate-one",
          expected_candidate_digest: digest,
          reason: "manual_reject",
        }),
      ),
    ).toBe("precondition_failed");

    // 期限过后：允许退回，旧 nonce 对象随新决定一起清理。
    h.clock.advanceMs(60 * 60 * 1000 + 1);
    const rejected = service.rejectCandidate(h.actor, {
      candidate_id: "candidate-one",
      expected_candidate_digest: digest,
      reason: "manual_reject",
    });
    expect(rejected.outcome).toBe("rejected");
    expect(
      codeOf(() => h.store.read((tx) => tx.getObject(nonceRef!))),
    ).toBe("precondition_failed");
    expect(service.isApprovalCurrent(digest, approved.approval_digest)).toBe(
      false,
    );
    expect(service.list(h.actor)).toMatchObject({ rejected: 1, approved: 0 });
  });

  it("§9.1：一次批准只能授权一次切换，消费后必须重新审查", () => {
    const h = createHarness();
    harness = h;
    const service = new ImprovementCandidateService(h.deps, request());
    const digest = readyCandidate(service, h);
    const approved = service.approveCandidate(h.actor, {
      candidate_id: "candidate-one",
      expected_candidate_digest: digest,
    });
    expect(service.isApprovalCurrent(digest, approved.approval_digest)).toBe(
      true,
    );

    const consumed = service.consumeApproval(
      h.actor,
      digest,
      approved.approval_digest,
    );
    expect(consumed).toMatchObject({
      status: "approved",
      approval_digest: approved.approval_digest,
    });
    expect(consumed.consumed_at).toBeDefined();

    // 已消费：不能再用于激活，也不能重复消费。
    expect(service.isApprovalCurrent(digest, approved.approval_digest)).toBe(
      false,
    );
    expect(
      codeOf(() =>
        service.consumeApproval(h.actor, digest, approved.approval_digest),
      ),
    ).toBe("precondition_failed");

    // 审查包显示消费时间；批准本身仍保留为历史。
    const detail = service.review(h.actor, { candidate_id: "candidate-one" });
    expect(detail.decision).toMatchObject({
      status: "approved",
      consumed_at: consumed.consumed_at,
    });
    expect(service.list(h.actor).approved).toBe(1);

    // 过期后重新批准：工件/证据未变，批准摘要相同；新批准重置消费状态，
    // 因此可再次授权一次切换。
    h.clock.advanceMs(60 * 60 * 1000 + 1);
    const reapproved = service.approveCandidate(h.actor, {
      candidate_id: "candidate-one",
      expected_candidate_digest: digest,
    });
    expect(reapproved.approval_digest).toBe(approved.approval_digest);
    expect(service.isApprovalCurrent(digest, reapproved.approval_digest)).toBe(
      true,
    );
    // 新批准只恢复一次消费机会：消费后再次失效。
    service.consumeApproval(h.actor, digest, reapproved.approval_digest);
    expect(service.isApprovalCurrent(digest, reapproved.approval_digest)).toBe(
      false,
    );
  });

  it("旧工作区快照不能重复消费批准或覆盖消费记录", () => {
    const h = createHarness();
    harness = h;
    const reviewer = new ImprovementCandidateService(h.deps, request());
    const digest = readyCandidate(reviewer, h);
    const { approval_digest: approvalDigest } = reviewer.approveCandidate(h.actor, {
      candidate_id: "candidate-one",
      expected_candidate_digest: digest,
    });
    const stale = new ImprovementCandidateService(h.deps, request());
    expect(stale.isApprovalCurrent(digest, approvalDigest)).toBe(true);

    h.clock.advanceMs(1);
    const consumed = reviewer.consumeApproval(h.actor, digest, approvalDigest);
    expect(stale.isApprovalCurrent(digest, approvalDigest)).toBe(false);
    expect(codeOf(() => stale.consumeApproval(h.actor, digest, approvalDigest)))
      .toBe("revision_conflict");
    expect(codeOf(() => stale.stopRequest(h.actor, { reason: "manual_cancel" })))
      .toBe("revision_conflict");

    h.reopen();
    const reopened = new ImprovementCandidateService(h.deps, request());
    expect(reopened.isApprovalCurrent(digest, approvalDigest)).toBe(false);
    expect(reopened.review(h.actor, { candidate_id: "candidate-one" }).decision)
      .toMatchObject({ status: "approved", consumed_at: consumed.consumed_at });
    expect(reopened.stopRequest(h.actor, { reason: "manual_cancel" }))
      .toMatchObject({ outcome: "stopped" });
  });

  it("§9.1：批准记录缺授权效果时失败关闭，需重新审查", () => {
    const h = createHarness();
    harness = h;
    const service = new ImprovementCandidateService(h.deps, request());
    const digest = readyCandidate(service, h);
    const approved = service.approveCandidate(h.actor, {
      candidate_id: "candidate-one",
      expected_candidate_digest: digest,
    });
    expect(
      h.store.read((tx) => {
        const stored = tx.findImprovementWorkspace("synthetic-approval-request");
        const record = JSON.parse(stored ?? "{}") as {
          decisions?: { effect?: unknown }[];
        };
        return record.decisions?.[0]?.effect;
      }),
    ).toBe("review_only");

    // 模拟缺少效果字段的旧记录：只删 effect，工件/证据/批准摘要都不变。
    h.store.transaction((tx) => {
      const stored = tx.findImprovementWorkspace("synthetic-approval-request");
      if (stored === undefined) {
        throw new Error("missing workspace");
      }
      const record = JSON.parse(stored) as {
        decisions: { effect?: unknown }[];
      };
      delete record.decisions[0]?.effect;
      tx.saveImprovementWorkspace(
        "synthetic-approval-request",
        JSON.stringify(record),
        h.clock.now(),
      );
    });
    h.reopen();
    const reloaded = new ImprovementCandidateService(h.deps, request());
    // 旧记录仍作为历史显示为已批准，但不能授权切换或消费。
    expect(reloaded.list(h.actor).approved).toBe(1);
    expect(
      reloaded.isApprovalCurrent(digest, approved.approval_digest),
    ).toBe(false);
    expect(
      codeOf(() =>
        reloaded.consumeApproval(h.actor, digest, approved.approval_digest),
      ),
    ).toBe("precondition_failed");

    // 期限过后可按同一摘要重新审查，恢复一次切换授权。
    h.clock.advanceMs(60 * 60 * 1000 + 1);
    const reapproved = reloaded.approveCandidate(h.actor, {
      candidate_id: "candidate-one",
      expected_candidate_digest: digest,
    });
    expect(
      reloaded.isApprovalCurrent(digest, reapproved.approval_digest),
    ).toBe(true);
    expect(
      reloaded.review(h.actor, { candidate_id: "candidate-one" }).decision,
    ).toMatchObject({ status: "approved", effect: "review_only" });
  });
});
