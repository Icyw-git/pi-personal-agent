/**
 * LATER-04：C 级人工变更审查纯规则。
 *
 * 只比较声明与摘要；不构建、不部署、不启用、不改权限。
 */

import { describe, expect, it } from "vitest";
import {
  describeExtensionChangeReview,
  extensionChangeDigest,
  validateExtensionChangeDecision,
} from "../../src/domain/extensionChange.js";
import type {
  ExtensionChange,
  ExtensionChangeDecisionInput,
} from "../../src/contracts/extensionChange.js";

function change(overrides: Partial<ExtensionChange> = {}): ExtensionChange {
  return {
    change_id: "host-connector-pack",
    kind: "host_code",
    title: "宿主连接器包更新",
    diff_digest: "a".repeat(64),
    build_input_digest: "b".repeat(64),
    rollback_digest: "c".repeat(64),
    items: [
      {
        path: "connector.pack",
        operation: "modified",
        before_digest: "d".repeat(64),
        after_digest: "e".repeat(64),
      },
    ],
    capabilities: ["connector.read"],
    requires_host_restart: true,
    requires_migration: false,
    requested_at: "2026-11-17T00:00:00.000Z",
    synthetic: true,
    ...overrides,
  };
}

function decision(
  overrides: Partial<ExtensionChangeDecisionInput> = {},
): ExtensionChangeDecisionInput {
  return {
    change_id: "host-connector-pack",
    expected_change_digest: extensionChangeDigest(change()),
    decision: "approve_for_manual_deploy",
    ...overrides,
  };
}

describe("C 级变更审查纯规则", () => {
  it("摘要绑定差异、构建、回退、条目与能力", () => {
    const base = extensionChangeDigest(change());
    expect(base).toMatch(/^[0-9a-f]{64}$/u);
    expect(extensionChangeDigest(change({ diff_digest: "f".repeat(64) }))).not.toBe(base);
    expect(
      extensionChangeDigest(change({ capabilities: ["connector.write"] })),
    ).not.toBe(base);
    expect(
      extensionChangeDigest(change({ requires_migration: true })),
    ).not.toBe(base);
  });

  it("批准不带原因，拒绝或需补充必须给原因", () => {
    expect(validateExtensionChangeDecision(change(), decision())).toEqual({
      ok: true,
    });
    expect(
      validateExtensionChangeDecision(
        change(),
        decision({ decision: "reject", reason: "manual_reject" }),
      ),
    ).toEqual({ ok: true });
    expect(
      validateExtensionChangeDecision(
        change(),
        decision({ decision: "needs_more_info", reason: "insufficient_evidence" }),
      ),
    ).toEqual({ ok: true });
    expect(
      validateExtensionChangeDecision(
        change(),
        decision({ decision: "reject" }),
      ),
    ).toEqual({ ok: false, reason: "reason_required" });
    expect(
      validateExtensionChangeDecision(
        change(),
        decision({ reason: "manual_reject" }),
      ),
    ).toEqual({ ok: false, reason: "reason_not_allowed" });
  });

  it("摘要不符拒绝，避免审查后换包", () => {
    expect(
      validateExtensionChangeDecision(
        change(),
        decision({ expected_change_digest: "9".repeat(64) }),
      ),
    ).toEqual({ ok: false, reason: "change_digest_mismatch" });
  });

  it("审查视图固定人工部署且不授予权限", () => {
    expect(describeExtensionChangeReview("none")).toEqual({
      status: "none",
      deploy: "manual_required",
      grants: "none",
    });
    expect(
      describeExtensionChangeReview(
        "reject",
        "manual_reject",
        "local-actor",
        "2026-11-17T01:00:00.000Z",
      ),
    ).toMatchObject({
      status: "reject",
      reason: "manual_reject",
      decided_by: "local-actor",
      deploy: "manual_required",
      grants: "none",
    });
  });
});
