import { describe, expect, it } from "vitest";
import { AppError } from "../../src/contracts/errors.js";
import {
  activateCommitment,
  completeCommitment,
  confirmCommitment,
  mergeCandidateFields,
  updateCommitmentFields,
} from "../../src/domain/commitment.js";
import {
  makeCommitment,
  makeObjectRef,
  makeSourceRef,
} from "../support/factories.js";

const NOW = "2026-11-14T00:00:00.000Z";

function expectCode(action: () => unknown, code: string): void {
  try {
    action();
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).code).toBe(code);
    return;
  }
  throw new Error("expected action to fail");
}

describe("commitment state machine", () => {
  it("候选确认后 revision 递增并保留来源", () => {
    const candidate = makeCommitment();
    const confirmed = confirmCommitment(candidate, 1, NOW);
    expect(confirmed.state).toBe("confirmed");
    expect(confirmed.revision).toBe(2);
    expect(confirmed.source_refs).toEqual(candidate.source_refs);
  });

  it("开始事务需要下一动作或显式开始", () => {
    const confirmed = makeCommitment({ state: "confirmed" });
    expectCode(() => activateCommitment(confirmed, 1, NOW, false), "precondition_failed");

    const explicit = activateCommitment(confirmed, 1, NOW, true);
    expect(explicit.state).toBe("active");
  });

  it("有下一动作时可以直接开始", () => {
    const confirmed = makeCommitment({
      state: "confirmed",
      next_action_ref: makeObjectRef("commitment_next_action", "object_000002"),
    });
    expect(activateCommitment(confirmed, 1, NOW, false).state).toBe("active");
  });

  it("完成必须携带用户明确确认", () => {
    const active = makeCommitment({ state: "active" });
    expectCode(
      () =>
        completeCommitment(
          active,
          1,
          {
            kind: "user_explicit",
            confirmed_at: NOW,
            source_ref: {
              ...makeSourceRef(NOW),
              source_kind: "local_input",
            },
          },
          NOW,
        ),
      "precondition_failed",
    );

    const completed = completeCommitment(
      active,
      1,
      {
        kind: "user_explicit",
        confirmed_at: NOW,
        source_ref: {
          source_id: "test-local-workbench",
          source_kind: "user_confirmed",
          observed_at: NOW,
          source_trust: "user_explicit",
        },
      },
      NOW,
    );
    expect(completed.state).toBe("completed");
    expect(completed.completion_evidence?.kind).toBe("user_explicit");
  });

  it("经核验回执必须来自 host_verified 且带 receipt id", () => {
    const active = makeCommitment({ state: "active" });
    expectCode(
      () =>
        completeCommitment(
          active,
          1,
          {
            kind: "verified_receipt",
            receipt_id: "",
            verified_at: NOW,
            source_ref: {
              source_id: "connector",
              source_kind: "system",
              observed_at: NOW,
              source_trust: "host_verified",
            },
          },
          NOW,
        ),
      "precondition_failed",
    );
  });

  it("终态不能再次确认", () => {
    const completed = makeCommitment({ state: "completed" });
    expectCode(() => confirmCommitment(completed, 1, NOW), "precondition_failed");
  });
});

describe("commitment editing", () => {
  it("用户编辑字段标记为 user_explicit", () => {
    const candidate = makeCommitment();
    const updated = updateCommitmentFields(
      candidate,
      1,
      {
        title_ref: makeObjectRef("commitment_title", "object_000009"),
        due_at: "2026-11-20T01:00:00.000Z",
        due_timezone: "Asia/Shanghai",
      },
      NOW,
    );
    expect(updated.title_ref.object_id).toBe("object_000009");
    expect(updated.field_origins.title).toBe("user_explicit");
    expect(updated.field_origins.due).toBe("user_explicit");
    expect(updated.due_confirmation).toBe("confirmed");
  });

  it("清空截止时间回到 not_applicable", () => {
    const candidate = makeCommitment({
      due_at: "2026-11-20T01:00:00.000Z",
      due_timezone: "Asia/Shanghai",
      due_confirmation: "confirmed",
    });
    const updated = updateCommitmentFields(candidate, 1, { clear_due: true }, NOW);
    expect(updated.due_at).toBeUndefined();
    expect(updated.due_timezone).toBeUndefined();
    expect(updated.due_confirmation).toBe("not_applicable");
  });

  it("没有字段的更新被拒绝", () => {
    expectCode(
      () => updateCommitmentFields(makeCommitment(), 1, {}, NOW),
      "invalid_request",
    );
  });

  it("终态不可编辑", () => {
    expectCode(
      () =>
        updateCommitmentFields(
          makeCommitment({ state: "completed" }),
          1,
          { kind: "personal" },
          NOW,
        ),
      "precondition_failed",
    );
  });
});

describe("candidate merge", () => {
  it("外部推断字段被新候选覆盖", () => {
    const existing = makeCommitment({
      field_origins: { title: "external_untrusted" },
    });
    const incoming = makeCommitment({
      title_ref: makeObjectRef("commitment_title", "object_000010"),
      field_origins: { title: "external_untrusted" },
    });
    const merged = mergeCandidateFields(existing, incoming, NOW);
    expect(merged.changed).toBe(true);
    expect(merged.commitment.title_ref.object_id).toBe("object_000010");
    expect(merged.commitment.revision).toBe(2);
  });

  it("用户已确认字段不被外部候选覆盖", () => {
    const existing = makeCommitment({
      field_origins: { title: "user_explicit" },
    });
    const incoming = makeCommitment({
      title_ref: makeObjectRef("commitment_title", "object_000010"),
      field_origins: { title: "external_untrusted" },
    });
    const merged = mergeCandidateFields(existing, incoming, NOW);
    expect(merged.changed).toBe(false);
    expect(merged.commitment.title_ref.object_id).toBe(existing.title_ref.object_id);
  });

  it("非 candidate 状态不被来源重写", () => {
    const existing = makeCommitment({
      state: "active",
      field_origins: { title: "external_untrusted" },
    });
    const incoming = makeCommitment({
      title_ref: makeObjectRef("commitment_title", "object_000010"),
      field_origins: { title: "external_untrusted" },
    });
    expect(mergeCandidateFields(existing, incoming, NOW)).toEqual({
      commitment: existing,
      changed: false,
    });
  });
});
