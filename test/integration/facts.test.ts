import { afterEach, describe, expect, it } from "vitest";
import { AppError } from "../../src/contracts/errors.js";
import { createHarness, type Harness } from "../support/harness.js";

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

describe("personal facts", () => {
  let cleanupHarness: Harness | undefined;

  afterEach(() => {
    cleanupHarness?.cleanup();
    cleanupHarness = undefined;
  });

  function newHarness(): Harness {
    const harness = createHarness();
    cleanupHarness = harness;
    return harness;
  }

  function propose(
    harness: Harness,
    options: {
      sourceRevision: number;
      generation?: number;
      value?: string;
      sourceTrust?: "inferred" | "external_untrusted";
    },
  ) {
    return harness.services.facts.propose(harness.actor, {
      fact_id: "fact_000200",
      kind: "preference",
      value: options.value ?? "合成偏好：先处理短任务",
      source_trust: options.sourceTrust ?? "inferred",
      source_revision: options.sourceRevision,
      generation: options.generation ?? 1,
      source: { source_id: "model-1", source_kind: "model_inferred" },
    });
  }

  it("同版本同内容重复提议保持幂等", () => {
    const harness = newHarness();
    const first = propose(harness, { sourceRevision: 1 });
    const confirmed = harness.services.facts.confirm(harness.actor, {
      fact_id: first.fact_id,
      expected_revision: first.revision,
    });

    const replay = propose(harness, { sourceRevision: 1 });
    expect(replay.fact_id).toBe(confirmed.fact_id);
    expect(replay.revision).toBe(confirmed.revision);
    expect(replay.state).toBe("confirmed");
    expect(harness.store.read((tx) => tx.countFacts())).toBe(1);
  });

  it("新来源版本合并来源但复用同一事实值对象", () => {
    const harness = newHarness();
    const first = propose(harness, { sourceRevision: 1 });
    const objectsAfterFirst = harness.store.read((tx) => tx.countObjects());

    const second = propose(harness, { sourceRevision: 2 });
    expect(second.fact_id).toBe(first.fact_id);
    expect(second.revision).toBe(2);
    expect(second.value_ref.object_id).toBe(first.value_ref.object_id);
    expect(second.source_refs).toHaveLength(2);
    expect(harness.store.read((tx) => tx.countObjects())).toBe(objectsAfterFirst);
  });

  it("旧来源版本不能覆盖更新的候选", () => {
    const harness = newHarness();
    propose(harness, { sourceRevision: 2 });
    expectCode(() => propose(harness, { sourceRevision: 1 }), "revision_conflict");
    expectCode(
      () => propose(harness, { sourceRevision: 1, value: "旧内容" }),
      "revision_conflict",
    );
  });

  it("用户纠正后旧 generation 的候选被拒绝", () => {
    const harness = newHarness();
    const candidate = propose(harness, { sourceRevision: 1 });
    const confirmed = harness.services.facts.confirm(harness.actor, {
      fact_id: candidate.fact_id,
      expected_revision: candidate.revision,
    });
    const corrected = harness.services.facts.correct(harness.actor, {
      fact_id: confirmed.fact_id,
      expected_revision: confirmed.revision,
      expected_generation: confirmed.generation,
      value: "合成偏好：先处理长任务",
    });
    expect(corrected.generation).toBe(confirmed.generation + 1);
    expect(corrected.explicitness).toBe("explicit");

    expectCode(
      () => propose(harness, { sourceRevision: 3, generation: confirmed.generation }),
      "revision_conflict",
    );
    const stored = harness.store.read((tx) => tx.findFact(corrected.fact_id));
    expect(stored?.value_ref.object_id).toBe(corrected.value_ref.object_id);
  });

  it("外部不可信来源不能伪装成推断候选", () => {
    const harness = newHarness();
    expectCode(
      () =>
        harness.services.facts.propose(harness.actor, {
          fact_id: "fact_000201",
          kind: "contact",
          value: "合成联系人",
          source_trust: "inferred",
          source_revision: 1,
          generation: 1,
          source: { source_id: "mail-1", source_kind: "email" },
        }),
      "invalid_request",
    );
  });
});
