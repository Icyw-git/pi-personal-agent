/**
 * E1-d-10：邮件派发结果分类。
 *
 * 只验证纯映射：连接器结果 + 远程核验 → 回执状态/执行码/核验状态/
 * 活动类别/下次核对时间；不经过存储、连接器或通知。
 */

import { describe, expect, it } from "vitest";
import {
  classifyDispatchResult,
  type DispatchSendOutcome,
  type DispatchVerification,
} from "../../src/domain/dispatchOutcome.js";

const NOW = "2026-11-14T00:00:00.000Z";
const DELAY = 30_000;
const RECONCILE_AT = "2026-11-14T00:00:30.000Z";

const ACCEPTED: DispatchSendOutcome = {
  kind: "accepted",
  code: "precondition_failed",
  remoteReceiptId: "remote-receipt-1",
  remoteObjectVersion: "email.object.v1",
};

const REJECTED: DispatchSendOutcome = {
  kind: "rejected",
  code: "object_version_conflict",
};

const UNKNOWN: DispatchSendOutcome = {
  kind: "unknown",
  code: "connector_unavailable",
};

const VERIFIED: DispatchVerification = {
  verification: "verified",
  method: "api_query",
  verifiedObjectVersion: "email.object.v1",
};

const NO_QUERY: DispatchVerification = {
  verification: "pending",
  method: "none",
};

describe("classifyDispatchResult accepted", () => {
  it("maps verified acceptance to succeeded/ok without scheduling a recheck", () => {
    const result = classifyDispatchResult(ACCEPTED, VERIFIED, NOW, DELAY);
    expect(result).toEqual({
      nextState: "succeeded",
      executionCode: "ok",
      verification: "verified",
      verificationMethod: "api_query",
      executedAt: NOW,
      verifiedObjectVersion: "email.object.v1",
      activityCode: "action.succeeded",
      verificationActivityCode: "action.verified",
    });
    expect("nextReconcileAt" in result).toBe(false);
  });

  it("keeps the actual version on mismatch and schedules a recheck", () => {
    const result = classifyDispatchResult(
      ACCEPTED,
      {
        verification: "mismatch",
        method: "api_query",
        verifiedObjectVersion: "email.object.v2",
      },
      NOW,
      DELAY,
    );
    expect(result.nextState).toBe("succeeded");
    expect(result.executionCode).toBe("verification_mismatch");
    expect(result.verification).toBe("mismatch");
    expect(result.verifiedObjectVersion).toBe("email.object.v2");
    expect(result.nextReconcileAt).toBe(RECONCILE_AT);
    expect(result.verificationActivityCode).toBe("action.mismatch");
  });

  it("treats unverified acceptance as success with unavailable verification", () => {
    const result = classifyDispatchResult(
      ACCEPTED,
      { verification: "unverified", method: "none", code: "verification_unavailable" },
      NOW,
      DELAY,
    );
    expect(result.nextState).toBe("succeeded");
    expect(result.executionCode).toBe("verification_unavailable");
    expect(result.verification).toBe("unverified");
    expect(result.verificationMethod).toBe("none");
    expect(result.nextReconcileAt).toBe(RECONCILE_AT);
    expect(result.verificationActivityCode).toBe("action.unverified");
  });

  it("omits verifiedObjectVersion when the query result has none", () => {
    const result = classifyDispatchResult(
      ACCEPTED,
      { verification: "verified", method: "api_query" },
      NOW,
      DELAY,
    );
    expect("verifiedObjectVersion" in result).toBe(false);
  });

  it("keeps pending verification without a verification activity", () => {
    const result = classifyDispatchResult(ACCEPTED, NO_QUERY, NOW, DELAY);
    expect(result.executionCode).toBe("verification_unavailable");
    expect(result.verification).toBe("pending");
    expect("verificationActivityCode" in result).toBe(false);
    expect(result.nextReconcileAt).toBe(RECONCILE_AT);
  });

  it("uses the injected clock and reconcile delay for the next check", () => {
    const result = classifyDispatchResult(
      ACCEPTED,
      { verification: "unverified", method: "api_query" },
      "2026-11-14T08:30:00.000Z",
      5_000,
    );
    expect(result.nextReconcileAt).toBe("2026-11-14T08:30:05.000Z");
  });
});

describe("classifyDispatchResult rejected", () => {
  it("maps rejection to failed with the connector code and no recheck", () => {
    const result = classifyDispatchResult(REJECTED, VERIFIED, NOW, DELAY);
    expect(result).toEqual({
      nextState: "failed",
      executionCode: "object_version_conflict",
      verification: "pending",
      verificationMethod: "none",
      executedAt: NOW,
      activityCode: "action.failed",
    });
    expect("nextReconcileAt" in result).toBe(false);
    expect("verificationActivityCode" in result).toBe(false);
  });
});

describe("classifyDispatchResult unknown", () => {
  it("maps unknown to inconclusive without claiming an execution time", () => {
    const result = classifyDispatchResult(UNKNOWN, VERIFIED, NOW, DELAY);
    expect(result).toEqual({
      nextState: "unknown",
      executionCode: "connector_unavailable",
      verification: "inconclusive",
      verificationMethod: "none",
      nextReconcileAt: RECONCILE_AT,
      activityCode: "action.unknown",
      verificationActivityCode: "action.unverified",
    });
    expect("executedAt" in result).toBe(false);
    expect("verifiedObjectVersion" in result).toBe(false);
  });

  it("keeps invalid connector responses unknown as well", () => {
    const result = classifyDispatchResult(
      { kind: "unknown", code: "connector_response_invalid" },
      NO_QUERY,
      NOW,
      DELAY,
    );
    expect(result.nextState).toBe("unknown");
    expect(result.executionCode).toBe("connector_response_invalid");
  });
});
