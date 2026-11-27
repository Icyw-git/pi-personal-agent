/**
 * E1-d-13：社交互动派发结果分类。
 *
 * 只验证纯映射：连接器结果 + 核验结果 → 计划终态/执行码/核验状态/
 * 观察状态与远端版本；不经过存储、连接器或通知。
 */

import { describe, expect, it } from "vitest";
import {
  classifySocialDispatchResult,
  type SocialDispatchSendOutcome,
  type SocialDispatchVerificationOutcome,
} from "../../src/domain/socialDispatchOutcome.js";

const ACCEPTED: SocialDispatchSendOutcome = {
  kind: "accepted",
  code: "precondition_failed",
  remoteObjectVersion: "social.object.v1",
};

const REJECTED: SocialDispatchSendOutcome = {
  kind: "rejected",
  code: "object_version_conflict",
};

const UNKNOWN: SocialDispatchSendOutcome = {
  kind: "unknown",
  code: "connector_unavailable",
};

const VERIFIED: SocialDispatchVerificationOutcome = {
  verification: "verified",
  code: "ok",
  observedState: "present",
  remoteObjectVersion: "social.object.v2",
};

describe("classifySocialDispatchResult accepted", () => {
  it("maps verified acceptance to succeeded and keeps the observed snapshot", () => {
    const result = classifySocialDispatchResult(ACCEPTED, VERIFIED);
    expect(result).toEqual({
      nextState: "succeeded",
      executionCode: "ok",
      verification: "verified",
      observedState: "present",
      remoteObjectVersion: "social.object.v2",
    });
  });

  it("keeps mismatch but still records the observed state and version", () => {
    const result = classifySocialDispatchResult(ACCEPTED, {
      verification: "mismatch",
      code: "verification_mismatch",
      observedState: "absent",
      remoteObjectVersion: "social.object.v3",
    });
    expect(result.nextState).toBe("succeeded");
    expect(result.executionCode).toBe("verification_mismatch");
    expect(result.verification).toBe("mismatch");
    expect(result.observedState).toBe("absent");
    expect(result.remoteObjectVersion).toBe("social.object.v3");
  });

  it("treats unverified acceptance as success with unavailable verification", () => {
    const result = classifySocialDispatchResult(ACCEPTED, {
      verification: "unverified",
      code: "verification_unavailable",
    });
    expect(result.nextState).toBe("succeeded");
    expect(result.executionCode).toBe("verification_unavailable");
    expect(result.verification).toBe("unverified");
    expect("observedState" in result).toBe(false);
  });

  it("falls back to the send receipt version when verification has none", () => {
    const result = classifySocialDispatchResult(ACCEPTED, {
      verification: "verified",
      code: "ok",
      observedState: "present",
    });
    expect(result.remoteObjectVersion).toBe("social.object.v1");
  });

  it("treats a missing verification as succeeded but unverified", () => {
    const result = classifySocialDispatchResult(ACCEPTED, undefined);
    expect(result).toEqual({
      nextState: "succeeded",
      executionCode: "verification_unavailable",
      verification: "unverified",
      remoteObjectVersion: "social.object.v1",
    });
    expect("observedState" in result).toBe(false);
  });
});

describe("classifySocialDispatchResult rejected", () => {
  it("maps rejection to failed and ignores the verification result", () => {
    const result = classifySocialDispatchResult(REJECTED, VERIFIED);
    expect(result).toEqual({
      nextState: "failed",
      executionCode: "object_version_conflict",
      verification: "pending",
    });
    expect("observedState" in result).toBe(false);
    expect("remoteObjectVersion" in result).toBe(false);
  });
});

describe("classifySocialDispatchResult unknown", () => {
  it("maps unknown to inconclusive without observed state or version", () => {
    const result = classifySocialDispatchResult(UNKNOWN, VERIFIED);
    expect(result).toEqual({
      nextState: "unknown",
      executionCode: "connector_unavailable",
      verification: "inconclusive",
    });
    expect("observedState" in result).toBe(false);
    expect("remoteObjectVersion" in result).toBe(false);
  });

  it("keeps invalid connector responses unknown as well", () => {
    const result = classifySocialDispatchResult(
      { kind: "unknown", code: "connector_response_invalid" },
      undefined,
    );
    expect(result.nextState).toBe("unknown");
    expect(result.executionCode).toBe("connector_response_invalid");
    expect(result.verification).toBe("inconclusive");
  });
});
