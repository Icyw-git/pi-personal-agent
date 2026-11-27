/**
 * E1-d-11 / E1-d-14：行动结果安全通知参数。
 *
 * 只验证纯构造与关注规则；不经过 Delivery/outbox、通知通道或存储。
 * E1-d-14 追加社交关注规则与共享真值表的等价性。
 */

import { describe, expect, it } from "vitest";
import {
  ACTION_VERIFICATION_STATES,
  type ActionExecutionState,
  type ActionVerificationState,
} from "../../src/contracts/action.js";
import {
  SOCIAL_REACT_PLAN_STATES,
  type SocialReactPlanState,
} from "../../src/contracts/social.js";
import {
  buildActionResultArgs,
  noticeNeedsAttention,
  type ActionResultNoticeInput,
} from "../../src/domain/actionNotification.js";
import { socialNeedsAttention } from "../../src/domain/social.js";

const INPUT: ActionResultNoticeInput = {
  ledger: "email_action",
  action_ref: "safe-ref-0001",
  execution_state: "succeeded",
  verification: "verified",
};

describe("buildActionResultArgs", () => {
  it("builds the five fixed fields for an email result", () => {
    expect(buildActionResultArgs(INPUT)).toEqual({
      ledger: "email_action",
      action_ref: "safe-ref-0001",
      execution_state: "succeeded",
      verification: "verified",
      needs_attention: false,
    });
  });

  it("does not copy extra input properties", () => {
    const widened = {
      ...INPUT,
      subject: "should-not-leak",
      to: ["should-not-leak@example.test"],
    };
    const args = buildActionResultArgs(widened);
    expect(Object.keys(args).sort()).toEqual([
      "action_ref",
      "execution_state",
      "ledger",
      "needs_attention",
      "verification",
    ]);
    expect("subject" in args).toBe(false);
    expect("to" in args).toBe(false);
  });

  it("keeps the ledger and computes attention from the same state", () => {
    expect(
      buildActionResultArgs({
        ...INPUT,
        ledger: "social_react",
        execution_state: "unknown",
        verification: "inconclusive",
      }),
    ).toEqual({
      ledger: "social_react",
      action_ref: "safe-ref-0001",
      execution_state: "unknown",
      verification: "inconclusive",
      needs_attention: true,
    });
  });
});

describe("noticeNeedsAttention", () => {
  it("flags unknown and failed regardless of verification", () => {
    expect(noticeNeedsAttention("unknown", "verified")).toBe(true);
    expect(noticeNeedsAttention("failed", "pending")).toBe(true);
    expect(noticeNeedsAttention("unknown", undefined)).toBe(true);
  });

  it("flags successful but unconfirmed observations", () => {
    for (const verification of [
      "mismatch",
      "unverified",
      "inconclusive",
    ] as const) {
      expect(noticeNeedsAttention("succeeded", verification)).toBe(true);
    }
  });

  it("does not flag verified or still-pending results", () => {
    const quiet: readonly [ActionExecutionState, ActionVerificationState][] = [
      ["succeeded", "verified"],
      ["succeeded", "pending"],
      ["prepared", "verified"],
      ["approved", "pending"],
    ];
    for (const [state, verification] of quiet) {
      expect(noticeNeedsAttention(state, verification)).toBe(false);
    }
    expect(noticeNeedsAttention("prepared", undefined)).toBe(false);
  });
});

describe("socialNeedsAttention", () => {
  it("matches the shared truth table for every social state and verification", () => {
    for (const state of SOCIAL_REACT_PLAN_STATES) {
      for (const verification of ACTION_VERIFICATION_STATES) {
        expect(socialNeedsAttention(state, verification)).toBe(
          noticeNeedsAttention(state, verification),
        );
      }
    }
  });

  it("keeps the social-specific expectations", () => {
    const states: readonly SocialReactPlanState[] = [
      "unknown",
      "failed",
      "succeeded",
    ];
    expect(states.map((state) => socialNeedsAttention(state, "verified"))).toEqual([
      true,
      true,
      false,
    ]);
  });
});
