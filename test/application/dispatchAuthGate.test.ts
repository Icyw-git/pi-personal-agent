/**
 * NEXT-08 切片 2：认证会话接入统一派发复核（离线 L0）。
 *
 * 使用临时私有库、fake 邮件连接器与合成认证策略；不读取真实账户、凭据
 * 或网络。验证认证门在任何写入与连接器调用之前执行，读会话不派生写
 * 授权，合成传输与过期令牌仍然阻断，网络写会话就绪后同一批准只派发一次。
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { AccountAuthService } from "../../src/application/accountAuthService.js";
import { ActionService } from "../../src/application/actionService.js";
import { ConnectorRegistry } from "../../src/application/connectorRegistry.js";
import { createDispatchAuthGate } from "../../src/application/dispatchAuthGate.js";
import { createLedgerDispatchReadiness } from "../../src/application/dispatchReadiness.js";
import { KeyedLock } from "../../src/application/keyedLock.js";
import { FakeAuthStrategy } from "../../src/adapters/fake/fakeAuthStrategy.js";
import type { AuthSessionStatus } from "../../src/contracts/auth.js";
import { makePlanId } from "../../src/contracts/ids.js";
import { createHarness, TEST_ACTOR, type Harness } from "../support/harness.js";

const ACCOUNT_ID = "synthetic_dispatch_auth";
const SYNTHETIC_ACCOUNT_ID = "synthetic_dispatch_synthetic";
const SUBJECT = "synthetic-auth-subject@example.test";
const NETWORK_STRATEGY = "synthetic-password-network";
const SYNTHETIC_STRATEGY = "synthetic-password-local";

const harnesses: Harness[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  while (harnesses.length > 0) harnesses.pop()?.cleanup();
});

function setup(options: { readonly refresh?: boolean } = {}) {
  const h = createHarness();
  harnesses.push(h);
  h.actionCenter.accounts.connectSynthetic(TEST_ACTOR, {
    account_id: ACCOUNT_ID,
    subject: SUBJECT,
    connector_id: h.connector.connector_id,
  });
  const network = new FakeAuthStrategy({
    strategy_id: NETWORK_STRATEGY,
    transport: "network",
    subject: SUBJECT,
    // 会话 60 秒：过期用例可在计划批准期限（10 分钟）内观察到认证阻断。
    session_ttl_ms: 60_000,
    // 保持与邮件 manifest 的 password 匹配，只给本批 fake 显式启用刷新。
    ...(options.refresh ? {
      capabilities: ["begin", "complete", "refresh", "revoke", "verify_subject"] as const,
      refresh_margin_ms: 10_000,
    } : {}),
  });
  const synthetic = new FakeAuthStrategy({
    strategy_id: SYNTHETIC_STRATEGY,
    transport: "synthetic",
    subject: SUBJECT,
  });
  const auth = new AccountAuthService({
    deps: h.deps,
    strategies: [network, synthetic],
  });
  const gate = createDispatchAuthGate({
    deps: h.deps,
    registry: h.registry,
    auth,
  });
  const readiness = createLedgerDispatchReadiness(h.deps, "email_action", {
    authGate: gate,
  });
  const actions = new ActionService({
    deps: h.deps,
    connector: h.connector,
    registry: h.registry,
    notifications: h.actionCenter.notifications,
    lock: new KeyedLock(),
    dispatchReadiness: readiness,
  });
  return { h, network, synthetic, auth, gate, actions };
}

function approvedEmail(
  actions: ActionService,
  accountId = ACCOUNT_ID,
): {
  readonly planId: string;
  readonly expectedRevision: number;
  readonly approvalId: string;
  readonly nonce: string;
} {
  const prepared = actions.prepare(TEST_ACTOR, {
    account_id: accountId,
    to: ["casey@example.test"],
    subject: "合成邮件：认证门复核",
    body: "合成正文，不含真实个人信息。",
    visibility: "private",
    expires_in_ms: 600_000,
  });
  const approval = actions.approve(TEST_ACTOR, {
    plan_id: prepared.view.plan.plan_id,
    expected_revision: prepared.view.plan.revision,
    nonce: prepared.approval_nonce,
  });
  return {
    planId: prepared.view.plan.plan_id,
    expectedRevision: approval.plan_revision + 1,
    approvalId: approval.approval_id,
    nonce: prepared.approval_nonce,
  };
}

function authenticate(
  auth: AccountAuthService,
  purpose: "read" | "write",
  strategyId = NETWORK_STRATEGY,
  accountId = ACCOUNT_ID,
): AuthSessionStatus {
  const challenge = auth.begin(TEST_ACTOR, {
    account_id: accountId,
    strategy_id: strategyId,
    purpose,
  });
  const started = auth.complete(TEST_ACTOR, {
    session_id: challenge.session_id,
    challenge_id: challenge.challenge_id,
  });
  return auth.verifySubject(TEST_ACTOR, { session_id: started.session_id });
}

function dispatch(actions: ActionService, target: ReturnType<typeof approvedEmail>) {
  return actions.dispatch(TEST_ACTOR, {
    plan_id: target.planId,
    expected_revision: target.expectedRevision,
    approval_id: target.approvalId,
    nonce: target.nonce,
  });
}

describe("NEXT-08 派发认证门", () => {
  it("缺少账户记录时报告 account_blocked，断言抛统一的 reauth_required", () => {
    const { gate } = setup();

    expect(gate.check("synthetic_missing_account")).toEqual({
      authorized: false,
      blockers: ["account_blocked"],
    });
    expect(() => gate.assertWriteAuthorized("synthetic_missing_account")).toThrow(
      expect.objectContaining({ code: "reauth_required" }),
    );
  });

  it("连接器未登记时报告 connector_unregistered", () => {
    const h = createHarness();
    harnesses.push(h);
    h.actionCenter.accounts.connectSynthetic(TEST_ACTOR, {
      account_id: ACCOUNT_ID,
      subject: SUBJECT,
      connector_id: h.connector.connector_id,
    });
    const auth = new AccountAuthService({ deps: h.deps, strategies: [] });
    const gate = createDispatchAuthGate({
      deps: h.deps,
      registry: new ConnectorRegistry([]),
      auth,
    });

    expect(gate.check(ACCOUNT_ID)).toEqual({
      authorized: false,
      blockers: ["connector_unregistered"],
    });
  });

  it("没有写会话时零写入、零调用，批准未被消费；认证后可派发一次", async () => {
    const { h, auth, gate, actions } = setup();
    const target = approvedEmail(actions);

    expect(gate.check(ACCOUNT_ID)).toEqual({
      authorized: false,
      blockers: ["write_session_missing"],
    });
    await expect(dispatch(actions, target)).rejects.toMatchObject({
      code: "reauth_required",
    });
    expect(h.connector.sendCount).toBe(0);
    const blockedPlan = h.deps.store.read((tx) =>
      tx.findActionPlan(makePlanId(target.planId)),
    );
    expect(blockedPlan?.execution_state).toBe("approved");
    expect(
      h.deps.store.read((tx) =>
        tx.findIntentByOperation(blockedPlan?.operation_id ?? ""),
      ),
    ).toBeUndefined();

    authenticate(auth, "write");
    expect(gate.check(ACCOUNT_ID).authorized).toBe(true);
    const outcome = await dispatch(actions, target);
    expect(outcome.connector_called).toBe(true);
    expect(h.connector.sendCount).toBe(1);

    await expect(dispatch(actions, target)).rejects.toBeDefined();
    expect(h.connector.sendCount).toBe(1);
    expect(h.deps.store.read((tx) => tx.countReceipts())).toBe(1);
  });

  it("读会话不派生写授权", async () => {
    const { h, auth, gate, actions } = setup();
    const target = approvedEmail(actions);

    expect(authenticate(auth, "read").state).toBe("ready");
    expect(gate.check(ACCOUNT_ID)).toEqual({
      authorized: false,
      blockers: ["write_session_missing"],
    });
    await expect(dispatch(actions, target)).rejects.toMatchObject({
      code: "reauth_required",
    });
    expect(h.connector.sendCount).toBe(0);
    expect(
      h.deps.store.read((tx) =>
        tx.findActionPlan(makePlanId(target.planId)),
      )?.execution_state,
    ).toBe("approved");
  });

  it("合成传输的写会话仍然阻断", async () => {
    const { h, auth, gate, actions } = setup();
    h.actionCenter.accounts.connectSynthetic(TEST_ACTOR, {
      account_id: SYNTHETIC_ACCOUNT_ID,
      subject: SUBJECT,
      connector_id: h.connector.connector_id,
    });
    const target = approvedEmail(actions, SYNTHETIC_ACCOUNT_ID);

    expect(
      authenticate(auth, "write", SYNTHETIC_STRATEGY, SYNTHETIC_ACCOUNT_ID)
        .state,
    ).toBe("ready");
    expect(gate.check(SYNTHETIC_ACCOUNT_ID)).toEqual({
      authorized: false,
      blockers: ["synthetic_transport"],
    });
    await expect(dispatch(actions, target)).rejects.toMatchObject({
      code: "reauth_required",
    });
    expect(h.connector.sendCount).toBe(0);
    expect(
      h.deps.store.read((tx) =>
        tx.findActionPlan(makePlanId(target.planId)),
      )?.execution_state,
    ).toBe("approved");
  });

  it("同主体刷新后写会话仍可通过门，不执行派发", () => {
    const { h, auth, gate, network } = setup({ refresh: true });
    const ready = authenticate(auth, "write");
    expect(gate.check(ACCOUNT_ID).authorized).toBe(true);
    h.clock.advanceMs(50_000);

    const refreshed = auth.refresh(TEST_ACTOR, { session_id: ready.session_id });
    expect(refreshed).toMatchObject({
      state: "ready",
      subject_state: "verified",
      write_authorized: true,
      revision: ready.revision + 1,
    });
    expect(network.counters.verify_subject).toBe(2);
    expect(gate.check(ACCOUNT_ID)).toEqual({ authorized: true, blockers: [] });
    expect(h.connector.sendCount).toBe(0);
    expect(h.connector.queryCount).toBe(0);
  });

  it.each(["changed", "throw", "empty", "whitespace", "null", "undefined"] as const)(
    "刷新主体复核 %s 后门拒绝，派发零调用",
    async (failure) => {
      const { h, auth, gate, actions, network } = setup({ refresh: true });
      const target = approvedEmail(actions);
      const ready = authenticate(auth, "write");
      expect(ready.state).toBe("ready");
      expect(gate.check(ACCOUNT_ID).authorized).toBe(true);
      if (failure === "changed") {
        network.rotateSubject("synthetic-refresh-subject-b@example.test");
      } else {
        vi.spyOn(network, "verifySubject").mockImplementation(() => {
          if (failure === "throw") throw new Error("synthetic-secret-check-error");
          if (failure === "null") return null as unknown as string;
          if (failure === "undefined") return undefined as unknown as string;
          return failure === "empty" ? "" : " \t ";
        });
      }
      h.clock.advanceMs(50_000);
      const refreshed = auth.refresh(TEST_ACTOR, { session_id: ready.session_id });

      expect(gate.check(ACCOUNT_ID)).toEqual({
        authorized: false,
        blockers: ["session_not_ready", "subject_not_verified", "token_expired"],
      });
      expect(refreshed.diagnostics).toEqual([
        failure === "changed" ? "subject_changed" : "subject_check_failed",
      ]);
      await expect(dispatch(actions, target)).rejects.toMatchObject({ code: "reauth_required" });
      expect(h.connector.sendCount).toBe(0);
      expect(h.connector.queryCount).toBe(0);
      const plan = h.store.read((tx) => tx.findActionPlan(makePlanId(target.planId)));
      expect(plan?.execution_state).toBe("approved");
      expect(h.store.read((tx) => tx.findIntentByOperation(plan?.operation_id ?? "")))
        .toBeUndefined();
      expect(h.store.read((tx) => tx.countReceipts())).toBe(0);
    },
  );

  it("写会话过期后阻断", async () => {
    const { h, auth, gate, actions } = setup();
    const target = approvedEmail(actions);

    authenticate(auth, "write");
    expect(gate.check(ACCOUNT_ID).authorized).toBe(true);
    h.clock.advanceMs(60_001);

    expect(gate.check(ACCOUNT_ID)).toEqual({
      authorized: false,
      blockers: ["session_not_ready", "token_expired"],
    });
    await expect(dispatch(actions, target)).rejects.toMatchObject({
      code: "reauth_required",
    });
    expect(h.connector.sendCount).toBe(0);
  });
});
