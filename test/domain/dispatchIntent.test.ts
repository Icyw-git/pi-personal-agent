/**
 * E1-d-12：intent-before-call 纯检查。
 *
 * 只验证“已提交意图与计划快照一致”的比较，不经过存储、连接器或锁。
 */

import { describe, expect, it } from "vitest";
import {
  ACTION_CANONICALIZATION_VERSION,
  type ActionPlan,
  type DispatchIntent,
} from "../../src/contracts/action.js";
import { AppError } from "../../src/contracts/errors.js";
import {
  makeActionRefId,
  makeApprovalId,
  makeIntentId,
  makePlanId,
} from "../../src/contracts/ids.js";
import { assertIntentRecordedBeforeCall } from "../../src/domain/dispatchIntent.js";
import { makeObjectRef } from "../support/factories.js";

const NOW = "2026-11-14T00:00:00.000Z";
const DIGEST = makeObjectRef("action_digest");

const PLAN = (overrides: Partial<ActionPlan> = {}): ActionPlan => ({
  plan_id: makePlanId("plan_000001"),
  revision: 3,
  operation_id: "operation_000001",
  safe_ref: makeActionRefId("action_ref_000001"),
  action_type: "email.send",
  account_id: "synthetic_mail",
  account_subject_ref: makeObjectRef("account_subject"),
  target: { kind: "email" },
  visibility: "private",
  payload_ref: makeObjectRef("action_payload"),
  payload_digest_ref: DIGEST,
  canonicalization_version: ACTION_CANONICALIZATION_VERSION,
  attachments: [],
  object_version: "email.object.v1",
  preconditions: [],
  policy_version: 1,
  consent_version: 1,
  execution_state: "dispatch_intent",
  not_before: NOW,
  expires_at: "2026-11-14T01:00:00.000Z",
  approval_nonce_ref: makeObjectRef("approval_nonce"),
  created_at: NOW,
  updated_at: NOW,
  ...overrides,
});

const INTENT = (overrides: Partial<DispatchIntent> = {}): DispatchIntent => ({
  intent_id: makeIntentId("intent_000001"),
  operation_id: "operation_000001",
  plan_id: makePlanId("plan_000001"),
  plan_revision: 2,
  approval_id: makeApprovalId("approval_000001"),
  payload_digest_ref: DIGEST,
  account_id: "synthetic_mail",
  object_version: "email.object.v1",
  recorded_at: NOW,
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

describe("assertIntentRecordedBeforeCall", () => {
  it("accepts a recorded intent that matches the dispatch snapshot", () => {
    expect(
      codeOf(() => assertIntentRecordedBeforeCall(PLAN(), INTENT())),
    ).toBeUndefined();
  });

  it("refuses when the plan is not in dispatch_intent", () => {
    for (const execution_state of ["approved", "succeeded", "unknown"] as const) {
      expect(
        codeOf(() =>
          assertIntentRecordedBeforeCall(PLAN({ execution_state }), INTENT()),
        ),
      ).toBe("precondition_failed");
    }
  });

  it("refuses a different plan or operation", () => {
    expect(
      codeOf(() =>
        assertIntentRecordedBeforeCall(
          PLAN(),
          INTENT({ plan_id: makePlanId("plan_000002") }),
        ),
      ),
    ).toBe("precondition_failed");
    expect(
      codeOf(() =>
        assertIntentRecordedBeforeCall(
          PLAN(),
          INTENT({ operation_id: "operation_000002" }),
        ),
      ),
    ).toBe("precondition_failed");
  });

  it("requires the intent revision to be exactly one behind the plan", () => {
    for (const plan_revision of [1, 3]) {
      expect(
        codeOf(() =>
          assertIntentRecordedBeforeCall(PLAN(), INTENT({ plan_revision })),
        ),
      ).toBe("precondition_failed");
    }
  });

  it("refuses account or object version drift", () => {
    expect(
      codeOf(() =>
        assertIntentRecordedBeforeCall(
          PLAN(),
          INTENT({ account_id: "other_account" }),
        ),
      ),
    ).toBe("precondition_failed");
    expect(
      codeOf(() =>
        assertIntentRecordedBeforeCall(
          PLAN(),
          INTENT({ object_version: "email.object.v2" }),
        ),
      ),
    ).toBe("precondition_failed");
  });

  it("refuses payload digest reference drift", () => {
    expect(
      codeOf(() =>
        assertIntentRecordedBeforeCall(
          PLAN(),
          INTENT({
            payload_digest_ref: { ...DIGEST, object_id: "object_other_digest" },
          }),
        ),
      ),
    ).toBe("precondition_failed");
    expect(
      codeOf(() =>
        assertIntentRecordedBeforeCall(
          PLAN(),
          INTENT({
            payload_digest_ref: { ...DIGEST, object_revision: DIGEST.object_revision + 1 },
          }),
        ),
      ),
    ).toBe("precondition_failed");
  });
});
