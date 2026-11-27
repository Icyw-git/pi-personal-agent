import { describe, expect, it } from "vitest";
import { AppError } from "../../src/contracts/errors.js";
import {
  assertFactCandidateWritable,
  confirmFact,
  correctFact,
  suppressFact,
} from "../../src/domain/fact.js";
import { makeFact, makeObjectRef, makeTombstone } from "../support/factories.js";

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

const USER_SOURCE = {
  source_id: "test-local-workbench",
  source_kind: "user_confirmed" as const,
  observed_at: NOW,
  source_trust: "user_explicit" as const,
};

describe("fact state machine", () => {
  it("确认候选需要用户明确来源", () => {
    const candidate = makeFact();
    expectCode(
      () =>
        confirmFact(
          candidate,
          1,
          {
            source_id: "model",
            source_kind: "model_inferred",
            observed_at: NOW,
            source_trust: "inferred",
          },
          NOW,
        ),
      "precondition_failed",
    );

    const confirmed = confirmFact(candidate, 1, USER_SOURCE, NOW);
    expect(confirmed.state).toBe("confirmed");
    expect(confirmed.explicitness).toBe("explicit");
    expect(confirmed.confirmed_at).toBe(NOW);
  });

  it("纠正同时递增 revision 与 generation", () => {
    const confirmed = makeFact({ state: "confirmed", explicitness: "explicit" });
    const corrected = correctFact(
      confirmed,
      1,
      1,
      makeObjectRef("fact_value", "object_000020"),
      USER_SOURCE,
      NOW,
    );
    expect(corrected.revision).toBe(2);
    expect(corrected.generation).toBe(2);
    expect(corrected.value_ref.object_id).toBe("object_000020");
    expect(corrected.state).toBe("confirmed");
  });

  it("抑制事实递增 generation", () => {
    const suppressed = suppressFact(makeFact({ state: "confirmed" }), 1);
    expect(suppressed.state).toBe("suppressed");
    expect(suppressed.generation).toBe(2);
  });
});

describe("assertFactCandidateWritable", () => {
  const baseCheck = {
    targetId: "fact_000001",
    generation: 1,
    sourceRevision: 1,
    tombstones: [],
    contentDiffers: true,
  };

  it("新事实允许写入", () => {
    expect(assertFactCandidateWritable({ ...baseCheck, existing: undefined })).toBe(false);
  });

  it("同版本同内容视为幂等", () => {
    expect(
      assertFactCandidateWritable({
        ...baseCheck,
        existing: makeFact({ state: "confirmed", explicitness: "explicit" }),
        contentDiffers: false,
      }),
    ).toBe(true);
  });

  it("已确认事实不被推断值覆盖", () => {
    expectCode(
      () =>
        assertFactCandidateWritable({
          ...baseCheck,
          existing: makeFact({ state: "confirmed", explicitness: "explicit" }),
        }),
      "revision_conflict",
    );
  });

  it("generation 不匹配拒绝旧写者", () => {
    expectCode(
      () =>
        assertFactCandidateWritable({
          ...baseCheck,
          existing: makeFact(),
          generation: 2,
        }),
      "revision_conflict",
    );
  });

  it("tombstone 阻止旧候选复活", () => {
    expectCode(
      () =>
        assertFactCandidateWritable({
          ...baseCheck,
          existing: makeFact(),
          tombstones: [makeTombstone({ target_generation: 2, minimum_source_revision: 9 })],
        }),
      "revision_conflict",
    );
  });

  it("旧来源版本不能覆盖新事实", () => {
    const existing = makeFact({
      source_refs: [
        {
          source_id: "model",
          source_kind: "model_inferred",
          object_revision: 5,
          observed_at: NOW,
          source_trust: "inferred",
        },
      ],
    });
    expectCode(
      () =>
        assertFactCandidateWritable({
          ...baseCheck,
          existing,
          sourceRevision: 4,
        }),
      "revision_conflict",
    );
  });

  it("suppressed 状态不接受新候选", () => {
    expectCode(
      () =>
        assertFactCandidateWritable({
          ...baseCheck,
          existing: makeFact({ state: "suppressed", generation: 1 }),
        }),
      "revision_conflict",
    );
  });
});
