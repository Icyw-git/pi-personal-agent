/**
 * E1-d-26：共享批准消费纯规则。
 *
 * 三类批准（邮件 `ActionApproval`、social 内嵌、课程上传/提交内嵌）共用
 * “每份批准最多消费一次”的判定。这里只验证传入值与返回副本，不读取存储、
 * 不写状态，也不改变修订或绑定字段。
 */

import { describe, expect, it } from "vitest";
import type { ActionApproval } from "../../src/contracts/action.js";
import type { SocialReactApproval } from "../../src/contracts/social.js";
import {
  makeApprovalId,
  makePlanId,
} from "../../src/contracts/ids.js";
import {
  assertApprovalNotConsumed,
  consumeApprovalOnce,
  consumeIssuedApproval,
  isApprovalConsumed,
} from "../../src/domain/approvalConsumption.js";

const NOW = "2026-11-15T00:00:00.000Z";

function codeOf(run: () => void): string {
  try {
    run();
  } catch (error) {
    return (error as { code?: string }).code ?? "no-code";
  }
  return "no-error";
}

const ISSUED_APPROVAL: ActionApproval = {
  approval_id: makeApprovalId("approval_000001"),
  plan_id: makePlanId("plan_000001"),
  plan_revision: 1,
  account_subject_ref: {
    object_id: "object_subject_000001",
    owner: "private-broker",
    object_kind: "action_payload",
    generation: 1,
    object_revision: 1,
    sensitivity: "private",
  },
  canonicalization_version: "email.send.v1",
  payload_digest_ref: {
    object_id: "object_digest_000001",
    owner: "private-broker",
    object_kind: "action_payload",
    generation: 1,
    object_revision: 1,
    sensitivity: "private",
  },
  policy_version: 1,
  consent_version: 1,
  approver: {
    actor_id: "test-actor",
    surface: "local_workbench",
    verified: true,
  },
  user_verification_ref: {
    object_id: "object_verification_000001",
    owner: "private-broker",
    object_kind: "action_payload",
    generation: 1,
    object_revision: 1,
    sensitivity: "private",
  },
  challenge_binding_ref: {
    object_id: "object_binding_000001",
    owner: "private-broker",
    object_kind: "action_payload",
    generation: 1,
    object_revision: 1,
    sensitivity: "private",
  },
  nonce_ref: {
    object_id: "object_nonce_000001",
    owner: "private-broker",
    object_kind: "action_payload",
    generation: 1,
    object_revision: 1,
    sensitivity: "private",
  },
  state: "issued",
  issued_at: "2026-11-14T00:00:00.000Z",
  expires_at: "2026-11-15T01:00:00.000Z",
};

describe("approval consumption rules", () => {
  it("treats only an explicit consumed_at as consumed", () => {
    expect(isApprovalConsumed({})).toBe(false);
    expect(isApprovalConsumed({ consumed_at: NOW })).toBe(true);
    expect(codeOf(() => assertApprovalNotConsumed({}))).toBe("no-error");
    expect(codeOf(() => assertApprovalNotConsumed({ consumed_at: NOW }))).toBe(
      "approval_consumed",
    );
  });

  it("consumes an embedded approval without touching revision or payload", () => {
    const approval: SocialReactApproval = {
      approved_by: "local_user" as const,
      approved_at: "2026-11-14T00:00:00.000Z",
      plan_revision: 1,
      payload_digest: "a".repeat(64),
    };
    const consumed = consumeApprovalOnce(approval, NOW);

    expect(consumed).toEqual({ ...approval, consumed_at: NOW });
    expect(approval).not.toHaveProperty("consumed_at");
    expect(consumed.plan_revision).toBe(approval.plan_revision);
    expect(consumed.payload_digest).toBe(approval.payload_digest);
    expect(codeOf(() => consumeApprovalOnce(consumed, NOW))).toBe(
      "approval_consumed",
    );
  });

  it("consumes an issued email approval and rejects other states", () => {
    const consumed = consumeIssuedApproval(ISSUED_APPROVAL, NOW);
    expect(consumed.state).toBe("consumed");
    expect(consumed.consumed_at).toBe(NOW);
    expect(consumed.plan_revision).toBe(ISSUED_APPROVAL.plan_revision);
    expect(consumed.nonce_ref).toEqual(ISSUED_APPROVAL.nonce_ref);
    expect(ISSUED_APPROVAL.state).toBe("issued");
    expect(ISSUED_APPROVAL).not.toHaveProperty("consumed_at");

    for (const state of ["consumed", "invalidated", "expired"] as const) {
      expect(
        codeOf(() =>
          consumeIssuedApproval({ ...ISSUED_APPROVAL, state }, NOW),
        ),
      ).toBe("approval_consumed");
    }
  });
});
