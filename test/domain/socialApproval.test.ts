/**
 * E1-d-15 / E1-d-27 / E1-d-29：社交互动批准绑定与期限纯检查。
 *
 * 只验证传入计划/批准的映射与既有错误码；不经过存储、时钟或连接器。
 */

import { describe, expect, it } from "vitest";
import { EMBEDDED_APPROVAL_POLICY_VERSION } from "../../src/contracts/action.js";
import type {
  SocialReactApproval,
  SocialReactPlan,
} from "../../src/contracts/social.js";
import {
  assertSocialApprovalBinding,
  assertSocialApprovalUnexpired,
  type SocialApprovalPlanBinding,
} from "../../src/domain/socialApproval.js";
import { makeObjectRef } from "../support/factories.js";

const DIGEST = "social-digest-0001";
const NOW = "2026-11-14T00:00:00.000Z";
const EXPIRES_AT = "2026-11-14T00:15:00.000Z";
const SUBJECT = makeObjectRef("account_subject");
const ACTOR = { actor_id: "actor_0001", surface: "local_workbench" } as const;

const APPROVAL: SocialReactApproval = {
  approved_by: "local_user",
  approved_at: NOW,
  approver: {
    actor_id: ACTOR.actor_id,
    surface: ACTOR.surface,
    verified: true,
  },
  account_subject_ref: SUBJECT,
  consent_version: 1,
  policy_version: EMBEDDED_APPROVAL_POLICY_VERSION,
  plan_revision: 1,
  payload_digest: DIGEST,
  expires_at: EXPIRES_AT,
};

/** E1-d-27 之前的旧批准：只有 local_user、revision 与摘要。 */
const OLD_APPROVAL: SocialReactApproval = {
  approved_by: "local_user",
  approved_at: NOW,
  plan_revision: 1,
  payload_digest: DIGEST,
};

function approvedPlan(
  overrides: Partial<SocialApprovalPlanBinding> = {},
): SocialApprovalPlanBinding {
  return {
    revision: 2,
    state: "approved",
    payload_digest: DIGEST,
    account_subject_ref: SUBJECT,
    consent_version: 1,
    approval: APPROVAL,
    ...overrides,
  };
}

function codeOf(run: () => void): string {
  try {
    run();
  } catch (error) {
    return (error as { code?: string }).code ?? "no-code";
  }
  return "no-error";
}

describe("assertSocialApprovalBinding", () => {
  it("accepts an approval written exactly one revision behind the plan", () => {
    expect(
      codeOf(() => assertSocialApprovalBinding(approvedPlan(), ACTOR)),
    ).toBe("no-error");
  });

  it("rejects terminal plans before checking approval details", () => {
    for (const state of ["succeeded", "failed", "unknown"] as const) {
      expect(
        codeOf(() =>
          assertSocialApprovalBinding(
            approvedPlan({ state, approval: undefined }),
            ACTOR,
          ),
        ),
      ).toBe("action_already_dispatched");
    }
  });

  it("rejects plans that are not approved or lack an approval record", () => {
    expect(
      codeOf(() =>
        assertSocialApprovalBinding(approvedPlan({ state: "prepared" }), ACTOR),
      ),
    ).toBe("precondition_failed");
    expect(
      codeOf(() =>
        assertSocialApprovalBinding(approvedPlan({ approval: undefined }), ACTOR),
      ),
    ).toBe("precondition_failed");
  });

  it("rejects approval revisions that are not exactly one behind", () => {
    for (const revision of [1, 3]) {
      expect(
        codeOf(() =>
          assertSocialApprovalBinding(approvedPlan({ revision }), ACTOR),
        ),
      ).toBe("stale_approval");
    }
  });

  it("rejects a payload digest drift even when the revision matches", () => {
    expect(
      codeOf(() =>
        assertSocialApprovalBinding(
          approvedPlan({
            approval: { ...APPROVAL, payload_digest: "other-digest" },
          }),
          ACTOR,
        ),
      ),
    ).toBe("stale_approval");
    expect(
      codeOf(() =>
        assertSocialApprovalBinding(
          approvedPlan({ payload_digest: "other-digest" }),
          ACTOR,
        ),
      ),
    ).toBe("stale_approval");
  });

  it("rejects old approvals that lack the raised binding fields", () => {
    expect(
      codeOf(() =>
        assertSocialApprovalBinding(approvedPlan({ approval: OLD_APPROVAL }), ACTOR),
      ),
    ).toBe("stale_approval");
  });

  it("rejects an approval issued to a different actor or surface", () => {
    expect(
      codeOf(() =>
        assertSocialApprovalBinding(approvedPlan(), {
          actor_id: "actor_0002",
          surface: "local_workbench",
        }),
      ),
    ).toBe("actor_mismatch");
    expect(
      codeOf(() =>
        assertSocialApprovalBinding(approvedPlan(), {
          actor_id: ACTOR.actor_id,
          surface: "paired_device",
        }),
      ),
    ).toBe("actor_mismatch");
  });

  it("rejects approval account subject or consent drift from the plan", () => {
    expect(
      codeOf(() =>
        assertSocialApprovalBinding(
          approvedPlan({
            approval: {
              ...APPROVAL,
              account_subject_ref: makeObjectRef("account_subject", "object_2"),
            },
          }),
          ACTOR,
        ),
      ),
    ).toBe("stale_approval");
    expect(
      codeOf(() =>
        assertSocialApprovalBinding(
          approvedPlan({ approval: { ...APPROVAL, consent_version: 2 } }),
          ACTOR,
        ),
      ),
    ).toBe("stale_approval");
  });

  it("rejects approvals without a policy version as stale", () => {
    const { policy_version: _omitted, ...unversioned } = APPROVAL;
    expect(
      codeOf(() =>
        assertSocialApprovalBinding(
          approvedPlan({ approval: unversioned }),
          ACTOR,
        ),
      ),
    ).toBe("stale_approval");
  });

  it("rejects approvals bound to a different policy version", () => {
    expect(
      codeOf(() =>
        assertSocialApprovalBinding(
          approvedPlan({
            approval: {
              ...APPROVAL,
              policy_version: EMBEDDED_APPROVAL_POLICY_VERSION + 1,
            },
          }),
          ACTOR,
        ),
      ),
    ).toBe("approval_invalidated");
  });

  it("does not mutate the plan or approval it receives", () => {
    const plan = approvedPlan();
    const snapshot = JSON.stringify(plan);
    assertSocialApprovalBinding(plan, ACTOR);
    expect(JSON.stringify(plan)).toBe(snapshot);
  });
});

describe("assertSocialApprovalUnexpired", () => {
  it("accepts a future deadline", () => {
    expect(
      codeOf(() => assertSocialApprovalUnexpired(APPROVAL, NOW)),
    ).toBe("no-error");
  });

  it("treats the exact deadline as expired", () => {
    expect(
      codeOf(() => assertSocialApprovalUnexpired(APPROVAL, EXPIRES_AT)),
    ).toBe("approval_expired");
  });

  it("rejects old approvals without a deadline", () => {
    expect(
      codeOf(() => assertSocialApprovalUnexpired(OLD_APPROVAL, NOW)),
    ).toBe("stale_approval");
  });
});

/** 编译期确认：完整计划可直接传入绑定检查。 */
const fullPlanShape: SocialReactPlan | undefined = undefined;
if (fullPlanShape !== undefined) {
  assertSocialApprovalBinding(fullPlanShape, ACTOR);
}
