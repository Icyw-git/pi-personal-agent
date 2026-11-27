/**
 * E1-d-9：邮件批准绑定纯检查。
 *
 * 只验证纯比较函数与既有错误码/边界，不经过存储或派发。
 */

import { describe, expect, it } from "vitest";
import {
  ACTION_CANONICALIZATION_VERSION,
  type ActionApproval,
} from "../../src/contracts/action.js";
import { AppError } from "../../src/contracts/errors.js";
import { makeApprovalId, makePlanId } from "../../src/contracts/ids.js";
import {
  assertApprovalApprovedBy,
  assertApprovalDigestMatches,
  assertApprovalMatchesPlan,
  assertApprovalNonceMatches,
  assertApprovalUnexpired,
  assertApprovalUsableState,
  objectRefsEqual,
  type ApprovalPlanBinding,
} from "../../src/domain/approvalBinding.js";
import { makeObjectRef } from "../support/factories.js";

const SUBJECT = makeObjectRef("account_subject");
const DIGEST = makeObjectRef("action_digest");

const PLAN: ApprovalPlanBinding = {
  revision: 2,
  canonicalization_version: ACTION_CANONICALIZATION_VERSION,
  policy_version: 1,
  consent_version: 1,
  account_subject_ref: SUBJECT,
  payload_digest_ref: DIGEST,
};

const APPROVAL = (overrides: Partial<ActionApproval> = {}): ActionApproval => ({
  approval_id: makeApprovalId("approval_000001"),
  plan_id: makePlanId("plan_000001"),
  plan_revision: 1,
  account_subject_ref: SUBJECT,
  canonicalization_version: ACTION_CANONICALIZATION_VERSION,
  payload_digest_ref: DIGEST,
  policy_version: 1,
  consent_version: 1,
  approver: {
    actor_id: "local-user",
    surface: "local_workbench",
    verified: true,
  },
  user_verification_ref: makeObjectRef("approval_evidence"),
  challenge_binding_ref: makeObjectRef("approval_challenge"),
  nonce_ref: makeObjectRef("approval_nonce"),
  state: "issued",
  issued_at: "2026-11-14T00:00:00.000Z",
  expires_at: "2026-11-14T01:00:00.000Z",
  ...overrides,
});

/** 捕获 AppError 的稳定 code；非 AppError 直接抛回。 */
function codeOf(run: () => void): string {
  try {
    run();
  } catch (error) {
    if (error instanceof AppError) {
      return error.code;
    }
    throw error;
  }
  throw new Error("预期抛出 AppError");
}

describe("objectRefsEqual", () => {
  it("requires both object id and revision to match", () => {
    const base = makeObjectRef("account_subject");
    expect(objectRefsEqual(base, { ...base })).toBe(true);
    expect(
      objectRefsEqual(base, {
        ...base,
        object_revision: base.object_revision + 1,
      }),
    ).toBe(false);
    expect(
      objectRefsEqual(base, {
        ...base,
        object_id: `${base.object_id}_other`,
      }),
    ).toBe(false);
  });
});

describe("assertApprovalUsableState", () => {
  it("maps consumed, invalidated and expired to existing codes", () => {
    expect(codeOf(() => assertApprovalUsableState("consumed"))).toBe(
      "approval_consumed",
    );
    expect(codeOf(() => assertApprovalUsableState("invalidated"))).toBe(
      "approval_invalidated",
    );
    expect(codeOf(() => assertApprovalUsableState("expired"))).toBe(
      "approval_expired",
    );
  });

  it("accepts an issued approval", () => {
    expect(() => assertApprovalUsableState("issued")).not.toThrow();
  });
});

describe("assertApprovalMatchesPlan", () => {
  it("accepts the exact revision and bound fields", () => {
    expect(() =>
      assertApprovalMatchesPlan(APPROVAL(), PLAN),
    ).not.toThrow();
  });

  it("rejects revision drift with stale_approval", () => {
    expect(
      codeOf(() => assertApprovalMatchesPlan(APPROVAL(), { ...PLAN, revision: 3 })),
    ).toBe("stale_approval");
  });

  it("rejects policy and consent drift", () => {
    expect(
      codeOf(() =>
        assertApprovalMatchesPlan(APPROVAL(), { ...PLAN, policy_version: 2 }),
      ),
    ).toBe("stale_approval");
    expect(
      codeOf(() =>
        assertApprovalMatchesPlan(APPROVAL(), { ...PLAN, consent_version: 2 }),
      ),
    ).toBe("stale_approval");
  });

  it("rejects account subject or payload digest changes by id or revision", () => {
    for (const plan of [
      { ...PLAN, account_subject_ref: { ...SUBJECT, object_revision: 2 } },
      {
        ...PLAN,
        account_subject_ref: {
          ...SUBJECT,
          object_id: "account_subject_other",
        },
      },
      { ...PLAN, payload_digest_ref: { ...DIGEST, object_revision: 2 } },
      {
        ...PLAN,
        payload_digest_ref: { ...DIGEST, object_id: "action_digest_other" },
      },
    ]) {
      expect(codeOf(() => assertApprovalMatchesPlan(APPROVAL(), plan))).toBe(
        "stale_approval",
      );
    }
  });
});

describe("assertApprovalApprovedBy", () => {
  it("requires actor id and surface to match", () => {
    expect(() =>
      assertApprovalApprovedBy(APPROVAL(), {
        actor_id: "local-user",
        surface: "local_workbench",
      }),
    ).not.toThrow();
    expect(
      codeOf(() =>
        assertApprovalApprovedBy(APPROVAL(), {
          actor_id: "other-user",
          surface: "local_workbench",
        }),
      ),
    ).toBe("actor_mismatch");
    expect(
      codeOf(() =>
        assertApprovalApprovedBy(APPROVAL(), {
          actor_id: "local-user",
          surface: "paired_device",
        }),
      ),
    ).toBe("actor_mismatch");
  });
});

describe("assertApprovalUnexpired", () => {
  it("expires at the exact boundary and stays valid before it", () => {
    const approval = APPROVAL();
    expect(() =>
      assertApprovalUnexpired(approval, "2026-11-14T00:59:59.999Z"),
    ).not.toThrow();
    expect(
      codeOf(() => assertApprovalUnexpired(approval, approval.expires_at)),
    ).toBe("approval_expired");
    expect(
      codeOf(() => assertApprovalUnexpired(approval, "2026-11-14T01:00:00.001Z")),
    ).toBe("approval_expired");
  });
});

describe("assertApprovalNonceMatches", () => {
  it("rejects a different nonce with approval_invalidated", () => {
    expect(() => assertApprovalNonceMatches("n-1", "n-1")).not.toThrow();
    expect(codeOf(() => assertApprovalNonceMatches("n-2", "n-1"))).toBe(
      "approval_invalidated",
    );
  });
});

describe("assertApprovalDigestMatches", () => {
  it("rejects a digest object whose content differs from the plan", () => {
    expect(() => assertApprovalDigestMatches("digest", "digest")).not.toThrow();
    expect(codeOf(() => assertApprovalDigestMatches("other", "digest"))).toBe(
      "stale_approval",
    );
  });
});
