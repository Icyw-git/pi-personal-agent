/**
 * LATER-02：审查就绪门纯规则。
 *
 * 只汇总已登记状态，不执行检查，也不授予批准或激活。
 */

import { describe, expect, it } from "vitest";
import { evaluateImprovementReview } from "../../src/domain/improvementReview.js";

describe("审查就绪门纯规则", () => {
  it("评估通过、隔离已记录且未被拒绝时才能审查", () => {
    const ready = evaluateImprovementReview({
      evaluated: true,
      isolationRecorded: true,
      rejected: false,
    });
    expect(ready).toEqual({ ready: true, blockers: [], grants: "none" });
  });

  it("按固定顺序报告缺失条件", () => {
    expect(
      evaluateImprovementReview({
        evaluated: false,
        isolationRecorded: false,
        rejected: false,
      }),
    ).toEqual({
      ready: false,
      blockers: ["not_evaluated", "isolation_not_recorded"],
      grants: "none",
    });
    expect(
      evaluateImprovementReview({
        evaluated: true,
        isolationRecorded: false,
        rejected: true,
      }),
    ).toEqual({
      ready: false,
      blockers: ["isolation_not_recorded", "rejected"],
      grants: "none",
    });
  });

  it("已拒绝的候选即使证据齐全也不可审查", () => {
    expect(
      evaluateImprovementReview({
        evaluated: true,
        isolationRecorded: true,
        rejected: true,
      }),
    ).toEqual({ ready: false, blockers: ["rejected"], grants: "none" });
  });

  it("评估失败按固定顺序阻断审查", () => {
    expect(
      evaluateImprovementReview({
        evaluated: true,
        evaluationFailed: true,
        isolationRecorded: false,
        rejected: false,
      }),
    ).toEqual({
      ready: false,
      blockers: ["evaluation_failed", "isolation_not_recorded"],
      grants: "none",
    });
    // 失败证据 + 已拒绝：两个阻断项都保留，顺序固定。
    expect(
      evaluateImprovementReview({
        evaluated: true,
        evaluationFailed: true,
        isolationRecorded: true,
        rejected: true,
      }),
    ).toEqual({
      ready: false,
      blockers: ["evaluation_failed", "rejected"],
      grants: "none",
    });
  });
});
