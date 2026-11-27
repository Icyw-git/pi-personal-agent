/**
 * E1-d-30：目标前置检查纯评估。
 *
 * 只验证逐项结果与固定顺序；不验证存储、派发或批准签发。
 */

import { describe, expect, it } from "vitest";
import type { AccountConnection } from "../../src/contracts/action.js";
import type { ObjectRef } from "../../src/contracts/common.js";
import type { ConnectorService } from "../../src/contracts/connector.js";
import { TARGET_PRECHECK_ITEMS } from "../../src/contracts/targetPrecheck.js";
import {
  evaluateTargetPrecheck,
  type TargetPrecheckFacts,
} from "../../src/domain/targetPrecheck.js";

const NOW = "2026-11-15T00:00:00.000Z";
const FUTURE = "2026-11-15T01:00:00.000Z";
const PAST = "2026-11-14T00:00:00.000Z";

function objectRef(name: string, revision = 1): ObjectRef {
  return {
    object_id: `object_${name}`,
    owner: "private-broker",
    object_kind: "account_subject",
    generation: 1,
    object_revision: revision,
    sensitivity: "private",
  };
}

function account(
  overrides: Partial<AccountConnection> = {},
): AccountConnection {
  return {
    account_id: "synthetic_account",
    revision: 1,
    generation: 1,
    service: "email",
    connector_id: "fake-email",
    subject_ref: objectRef("subject"),
    subject_fingerprint_ref: objectRef("fingerprint"),
    state: "active",
    scopes: [{ scope_id: "personal", scope_kind: "personal" }],
    consent_version: 1,
    health: "healthy",
    created_at: NOW,
    updated_at: NOW,
    ...overrides,
  };
}

function facts(
  overrides: Partial<TargetPrecheckFacts> = {},
): TargetPrecheckFacts {
  return {
    planState: "approved",
    planDispatchable: true,
    notBefore: NOW,
    expiresAt: FUTURE,
    account: account(),
    expectedService: "email" as ConnectorService,
    expectedSubjectRef: objectRef("subject"),
    expectedConsentVersion: 1,
    approvalVerdict: "bound",
    dispatchExists: false,
    now: NOW,
    ...overrides,
  };
}

describe("E1-d-30 目标前置检查纯评估", () => {
  it("全部本地事实成立时 ready，检查项按固定顺序输出", () => {
    const result = evaluateTargetPrecheck(facts());
    expect(result.checks.map((check) => check.item)).toEqual([
      ...TARGET_PRECHECK_ITEMS,
    ]);
    expect(result.checks.every((check) => check.state === "pass")).toBe(true);
    expect(result.blockers).toEqual([]);
  });

  it("计划未批准且批准不可用时两项阻塞，其余仍逐项报告", () => {
    const result = evaluateTargetPrecheck(
      facts({
        planState: "prepared",
        planDispatchable: false,
        approvalVerdict: "unavailable",
      }),
    );
    expect(result.blockers).toEqual(["plan_state", "approval_binding"]);
    expect(
      result.checks.find((check) => check.item === "account_active"),
    ).toEqual({ item: "account_active", state: "pass" });
  });

  it("时间窗失败关闭：未来下限、已到期限与不可解析时间都记为 fail", () => {
    const notYet = evaluateTargetPrecheck(facts({ notBefore: FUTURE }));
    expect(notYet.blockers).toEqual(["plan_window"]);

    const expired = evaluateTargetPrecheck(facts({ expiresAt: PAST }));
    expect(expired.blockers).toEqual(["plan_window"]);

    const invalid = evaluateTargetPrecheck(facts({ expiresAt: "not-a-time" }));
    expect(invalid.blockers).toEqual(["plan_window"]);

    const noWindow = evaluateTargetPrecheck(
      facts({ notBefore: undefined, expiresAt: undefined }),
    );
    expect(
      noWindow.checks.find((check) => check.item === "plan_window"),
    ).toEqual({ item: "plan_window", state: "not_applicable" });
    expect(noWindow.blockers).toEqual([]);
  });

  it("账户缺失时只阻塞 account_present，账户其他项记为 not_applicable", () => {
    const result = evaluateTargetPrecheck(facts({ account: undefined }));
    expect(result.blockers).toEqual(["account_present"]);
    expect(
      result.checks.filter((check) =>
        ["account_active", "account_service", "account_subject"].includes(
          check.item,
        ),
      ),
    ).toEqual([
      { item: "account_active", state: "not_applicable" },
      { item: "account_service", state: "not_applicable" },
      { item: "account_subject", state: "not_applicable" },
    ]);
    expect(
      result.checks.find((check) => check.item === "consent_version"),
    ).toEqual({ item: "consent_version", state: "not_applicable" });
  });

  it("账户暂停或服务不符分别阻塞对应项", () => {
    const paused = evaluateTargetPrecheck(
      facts({ account: account({ state: "paused" }) }),
    );
    expect(paused.blockers).toEqual(["account_active"]);

    const wrongService = evaluateTargetPrecheck(
      facts({ account: account({ service: "social" }) }),
    );
    expect(wrongService.blockers).toEqual(["account_service"]);
  });

  it("主体或同意版本漂移分别阻塞对应项", () => {
    const subjectDrift = evaluateTargetPrecheck(
      facts({ account: account({ subject_ref: objectRef("other_subject", 2) }) }),
    );
    expect(subjectDrift.blockers).toEqual(["account_subject"]);

    const consentDrift = evaluateTargetPrecheck(
      facts({ account: account({ consent_version: 2 }) }),
    );
    expect(consentDrift.blockers).toEqual(["consent_version"]);
  });

  it("缺少可比较的主体与同意快照记为 not_applicable，不阻塞", () => {
    const result = evaluateTargetPrecheck(
      facts({
        expectedService: "course",
        expectedSubjectRef: undefined,
        expectedConsentVersion: undefined,
        notBefore: undefined,
        expiresAt: undefined,
        account: account({ service: "course", connector_id: "canvas" }),
      }),
    );
    expect(result.blockers).toEqual([]);
    expect(
      result.checks.filter((check) => check.state === "not_applicable"),
    ).toEqual([
      { item: "plan_window", state: "not_applicable" },
      { item: "account_subject", state: "not_applicable" },
      { item: "consent_version", state: "not_applicable" },
    ]);
  });

  it("已有派发记录时阻塞 dispatch_not_started", () => {
    const result = evaluateTargetPrecheck(facts({ dispatchExists: true }));
    expect(result.blockers).toEqual(["dispatch_not_started"]);
  });

  it("多个失败按固定顺序汇总，不因先遇到失败而提前返回", () => {
    const result = evaluateTargetPrecheck(
      facts({
        planDispatchable: false,
        expiresAt: PAST,
        account: account({ state: "revoked", consent_version: 3 }),
        approvalVerdict: "drifted",
        dispatchExists: true,
      }),
    );
    expect(result.blockers).toEqual([
      "plan_state",
      "plan_window",
      "account_active",
      "consent_version",
      "approval_binding",
      "dispatch_not_started",
    ]);
  });
});
