/**
 * E1-d-16：社交 intent-before-call 纯检查。
 *
 * 只验证“已提交 dispatching 记录与计划快照一致”的比较，
 * 不经过存储、连接器或锁。
 */

import { describe, expect, it } from "vitest";
import {
  SOCIAL_REACT_CANONICALIZATION_VERSION,
  type SocialReactDispatch,
  type SocialReactPlan,
} from "../../src/contracts/social.js";
import { AppError } from "../../src/contracts/errors.js";
import {
  makeActionRefId,
  makeIntentId,
  makePlanId,
} from "../../src/contracts/ids.js";
import { assertSocialIntentRecordedBeforeCall } from "../../src/domain/socialDispatchIntent.js";
import { makeObjectRef } from "../support/factories.js";

const NOW = "2026-11-14T00:00:00.000Z";
const TARGET = {
  object_kind: "post",
  object_id: "post_000001",
  object_version: "social.react.object.v1",
} as const;
const PAYLOAD = {
  kind: "social.react",
  reaction: "like",
  desired_state: "present",
} as const;

const PLAN = (overrides: Partial<SocialReactPlan> = {}): SocialReactPlan => ({
  plan_id: makePlanId("plan_000001"),
  revision: 2,
  safe_ref: makeActionRefId("action_ref_000001"),
  operation_id: "operation_000001",
  account_id: "synthetic_social",
  account_subject_ref: makeObjectRef("account_subject"),
  platform: "fake-social",
  target: TARGET,
  visibility: "private",
  payload: PAYLOAD,
  payload_digest: "digest_v1",
  canonicalization_version: SOCIAL_REACT_CANONICALIZATION_VERSION,
  consent_version: 1,
  state: "approved",
  approval: {
    approved_by: "local_user",
    approved_at: NOW,
    plan_revision: 1,
    payload_digest: "digest_v1",
  },
  expires_at: "2026-11-14T01:00:00.000Z",
  created_at: NOW,
  updated_at: NOW,
  ...overrides,
});

const DISPATCH = (
  overrides: Partial<SocialReactDispatch> = {},
): SocialReactDispatch => ({
  dispatch_id: makeIntentId("intent_000001"),
  revision: 1,
  plan_id: makePlanId("plan_000001"),
  plan_revision: 2,
  operation_id: "operation_000001",
  account_id: "synthetic_social",
  payload_digest: "digest_v1",
  target: TARGET,
  payload: PAYLOAD,
  state: "dispatching",
  execution_code: "pending",
  verification: "pending",
  created_at: NOW,
  updated_at: NOW,
  ...overrides,
});

function codeOf(run: () => void): string | undefined {
  try {
    run();
    return undefined;
  } catch (error) {
    if (error instanceof AppError) {
      return error.code;
    }
    throw error;
  }
}

describe("assertSocialIntentRecordedBeforeCall", () => {
  it("accepts a recorded intent that matches the dispatch snapshot", () => {
    expect(
      codeOf(() => assertSocialIntentRecordedBeforeCall(PLAN(), DISPATCH())),
    ).toBeUndefined();
  });

  it("refuses when the plan is not approved", () => {
    for (const state of ["prepared", "succeeded", "unknown"] as const) {
      expect(
        codeOf(() =>
          assertSocialIntentRecordedBeforeCall(PLAN({ state }), DISPATCH()),
        ),
      ).toBe("precondition_failed");
    }
  });

  it("refuses when the dispatch record is no longer dispatching", () => {
    for (const state of ["succeeded", "failed", "unknown"] as const) {
      expect(
        codeOf(() =>
          assertSocialIntentRecordedBeforeCall(PLAN(), DISPATCH({ state })),
        ),
      ).toBe("precondition_failed");
    }
  });

  it("refuses a different plan or operation", () => {
    expect(
      codeOf(() =>
        assertSocialIntentRecordedBeforeCall(
          PLAN(),
          DISPATCH({ plan_id: makePlanId("plan_000002") }),
        ),
      ),
    ).toBe("precondition_failed");
    expect(
      codeOf(() =>
        assertSocialIntentRecordedBeforeCall(
          PLAN(),
          DISPATCH({ operation_id: "operation_000002" }),
        ),
      ),
    ).toBe("precondition_failed");
  });

  it("requires the dispatch plan revision to equal the current plan", () => {
    for (const plan_revision of [1, 3]) {
      expect(
        codeOf(() =>
          assertSocialIntentRecordedBeforeCall(
            PLAN(),
            DISPATCH({ plan_revision }),
          ),
        ),
      ).toBe("precondition_failed");
    }
  });

  it("refuses account or payload digest drift", () => {
    expect(
      codeOf(() =>
        assertSocialIntentRecordedBeforeCall(
          PLAN(),
          DISPATCH({ account_id: "other_account" }),
        ),
      ),
    ).toBe("precondition_failed");
    expect(
      codeOf(() =>
        assertSocialIntentRecordedBeforeCall(
          PLAN(),
          DISPATCH({ payload_digest: "digest_v2" }),
        ),
      ),
    ).toBe("precondition_failed");
  });

  it("refuses target or payload snapshot drift", () => {
    for (const target of [
      { ...TARGET, object_id: "post_000002" },
      { ...TARGET, object_version: "social.react.object.v2" },
    ]) {
      expect(
        codeOf(() =>
          assertSocialIntentRecordedBeforeCall(PLAN(), DISPATCH({ target })),
        ),
      ).toBe("precondition_failed");
    }
    expect(
      codeOf(() =>
        assertSocialIntentRecordedBeforeCall(
          PLAN(),
          DISPATCH({ payload: { ...PAYLOAD, desired_state: "absent" } }),
        ),
      ),
    ).toBe("precondition_failed");
  });
});
