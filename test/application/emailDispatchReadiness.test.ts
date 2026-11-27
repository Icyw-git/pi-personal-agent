/**
 * NEXT-02：邮件派发在写意图前复用统一目标前置检查与最终预览。
 *
 * 通过注入 stub readiness 验证失败关闭顺序：复核在任何写入或连接器调用
 * 之前执行；失败后批准未被消费，移除复核后仍可正常派发一次。
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { FakeAuthStrategy } from "../../src/adapters/fake/fakeAuthStrategy.js";
import { FAKE_EMAIL_MANIFEST } from "../../src/adapters/fake/fakeEmailConnector.js";
import { AccountAuthService } from "../../src/application/accountAuthService.js";
import { ActionService } from "../../src/application/actionService.js";
import { createDispatchAuthGate } from "../../src/application/dispatchAuthGate.js";
import { createLedgerDispatchReadiness, type DispatchReadiness } from "../../src/application/dispatchReadiness.js";
import { KeyedLock } from "../../src/application/keyedLock.js";
import { AppError } from "../../src/contracts/errors.js";
import { makeApprovalId, makePlanId } from "../../src/contracts/ids.js";
import { createHarness, TEST_ACTOR, type Harness } from "../support/harness.js";

const ACCOUNT_ID = "synthetic_readiness";
const ACCOUNT_SUBJECT = "readiness@example.test";
const RECIPIENT = "casey@example.test";
const SUBJECT = "合成邮件：派发前统一复核";
const BODY = "合成正文，不含真实个人信息。";

const harnesses: Harness[] = [];

function harness(): Harness {
  const fixture = createHarness();
  harnesses.push(fixture);
  return fixture;
}

afterEach(() => {
  for (const fixture of harnesses.splice(0)) fixture.cleanup();
});

function approvedEmail(h: Harness): {
  readonly planId: string;
  readonly expectedRevision: number;
  readonly approvalId: string;
  readonly nonce: string;
} {
  h.actionCenter.accounts.connectSynthetic(TEST_ACTOR, {
    account_id: ACCOUNT_ID,
    subject: ACCOUNT_SUBJECT,
    connector_id: "fake-email",
  });
  const prepared = h.actionCenter.actions.prepare(TEST_ACTOR, {
    account_id: ACCOUNT_ID,
    to: [RECIPIENT],
    subject: SUBJECT,
    body: BODY,
    visibility: "private",
    expires_in_ms: 600_000,
  });
  const approval = h.actionCenter.actions.approve(TEST_ACTOR, {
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

function service(h: Harness, readiness?: DispatchReadiness): ActionService {
  return new ActionService({
    deps: h.deps,
    connector: h.connector,
    registry: h.registry,
    notifications: h.actionCenter.notifications,
    lock: new KeyedLock(),
    ...(readiness === undefined ? {} : { dispatchReadiness: readiness }),
  });
}

function dispatch(actions: ActionService, target: ReturnType<typeof approvedEmail>) {
  return actions.dispatch(TEST_ACTOR, {
    plan_id: target.planId,
    expected_revision: target.expectedRevision,
    approval_id: target.approvalId,
    nonce: target.nonce,
  });
}

describe("NEXT-02 邮件派发前统一复核", () => {
  it("前置检查未通过时零写入、零调用，批准未被消费", async () => {
    const h = harness();
    const target = approvedEmail(h);
    const seen: string[] = [];
    const blocked = service(h, {
      assertReady(_actor, planId) {
        seen.push(planId);
        throw new AppError("precondition_failed", "统一前置检查未通过");
      },
    });

    await expect(dispatch(blocked, target)).rejects.toMatchObject({
      code: "precondition_failed",
    });
    expect(seen).toEqual([target.planId]);
    expect(h.connector.sendCount).toBe(0);
    const plan = h.deps.store.read((tx) =>
      tx.findActionPlan(makePlanId(target.planId)),
    );
    expect(plan?.execution_state).toBe("approved");
    expect(
      h.deps.store.read((tx) => tx.findIntentByOperation(plan?.operation_id ?? "")),
    ).toBeUndefined();

    const retry = service(h);
    const outcome = await dispatch(retry, target);
    expect(outcome.connector_called).toBe(true);
    expect(h.connector.sendCount).toBe(1);
  });

  it("最终预览摘要与计划不一致时拒绝", async () => {
    const h = harness();
    const target = approvedEmail(h);
    const mismatch = service(h, {
      assertReady() {
        throw new AppError("payload_digest_mismatch");
      },
    });

    await expect(dispatch(mismatch, target)).rejects.toMatchObject({
      code: "payload_digest_mismatch",
    });
    expect(h.connector.sendCount).toBe(0);
  });

  it("统一预览显示已开始派发时返回已派发", async () => {
    const h = harness();
    const target = approvedEmail(h);
    const started = service(h, {
      assertReady() {
        throw new AppError("action_already_dispatched");
      },
    });

    await expect(dispatch(started, target)).rejects.toMatchObject({
      code: "action_already_dispatched",
    });
    expect(h.connector.sendCount).toBe(0);
  });
});

it("NEXT-08：发信需要同一主体的有效写会话，恢复后只发送一次", async () => {
  const h = harness();
  const target = approvedEmail(h);
  const sessionTtlMs = 10_000;
  const strategy = new FakeAuthStrategy({
    strategy_id: "email-write-auth-test",
    auth_kind: FAKE_EMAIL_MANIFEST.auth_kind,
    // 进程内替身按写认证门要求投影传输类型，无网络请求。
    transport: "network",
    subject: ACCOUNT_SUBJECT,
    session_ttl_ms: sessionTtlMs,
    capabilities: ["begin", "complete", "verify_subject", "refresh", "revoke"],
    token_prefix: "email-write-auth-canary",
  });
  const auth = new AccountAuthService({
    deps: h.deps,
    strategies: [strategy],
    strategyScopes: [{
      strategy_id: strategy.descriptor.strategy_id,
      services: ["email"],
      connector_ids: [h.connector.connector_id],
      purposes: ["read", "write"],
    }],
  });
  const authGate = createDispatchAuthGate({ deps: h.deps, registry: h.registry, auth });
  const actions = service(h, createLedgerDispatchReadiness(h.deps, "email_action", { authGate }));
  const planId = makePlanId(target.planId);
  const approvalId = makeApprovalId(target.approvalId);
  const operationId = actions.getPreview(TEST_ACTOR, { plan_id: planId }).plan.operation_id;
  const snapshot = () => h.store.read((tx) => ({
    plan: tx.findActionPlan(planId),
    approval: tx.findApproval(approvalId),
    intent: tx.findIntentByOperation(operationId),
    receipt: tx.findReceiptByPlan(planId),
    deliveries: tx.countDeliveries(),
  }));
  const before = snapshot();
  expect(before.approval?.state).toBe("issued");
  expect(before.intent).toBeUndefined();

  function completeAuth(purpose: "read" | "write") {
    const { session_id, challenge_id } = auth.begin(TEST_ACTOR, {
      account_id: ACCOUNT_ID, strategy_id: strategy.descriptor.strategy_id, purpose,
    });
    expect(auth.complete(TEST_ACTOR, { session_id, challenge_id }).state).toBe("pending_verification");
    return { session_id };
  }

  async function expectBlocked() {
    await expect(dispatch(actions, target)).rejects.toMatchObject({ code: "reauth_required" });
    expect(snapshot()).toEqual(before);
    expect(h.connector.sendCount).toBe(0);
    expect(h.connector.queryCount).toBe(0);
  }

  const read = completeAuth("read");
  expect(auth.verifySubject(TEST_ACTOR, read).state).toBe("ready");
  expect(authGate.check(ACCOUNT_ID).blockers).toContain("write_session_missing");
  await expectBlocked();

  const write = completeAuth("write");
  expect(auth.verifySubject(TEST_ACTOR, write).state).toBe("ready");
  h.clock.advanceMs(sessionTtlMs);
  expect(authGate.check(ACCOUNT_ID).blockers).toContain("token_expired");
  await expectBlocked();

  strategy.rotateSubject("another-synthetic-email-user@example.test");
  expect(auth.refresh(TEST_ACTOR, write)).toMatchObject({ state: "reauth_required", subject_state: "changed" });
  await expectBlocked();

  strategy.rotateSubject(ACCOUNT_SUBJECT);
  const revoked = completeAuth("write");
  expect(auth.verifySubject(TEST_ACTOR, revoked).state).toBe("ready");
  expect(auth.revoke(TEST_ACTOR, revoked).state).toBe("revoked");
  await expectBlocked();

  const restored = completeAuth("write");
  await expectBlocked();
  expect(auth.verifySubject(TEST_ACTOR, restored)).toMatchObject({ state: "ready", subject_state: "verified" });
  expect(authGate.check(ACCOUNT_ID)).toEqual({ authorized: true, blockers: [] });

  const send = h.connector.send.bind(h.connector);
  let atSend: ReturnType<typeof snapshot> | undefined;
  vi.spyOn(h.connector, "send").mockImplementationOnce((request) => {
    atSend = snapshot();
    return send(request);
  });
  const outcome = await dispatch(actions, target);
  expect(outcome.receipt).toMatchObject({ execution_state: "succeeded", verification: "verified" });
  expect(atSend).toMatchObject({
    plan: { execution_state: "dispatch_intent" },
    approval: { state: "consumed" },
    intent: { operation_id: operationId, approval_id: approvalId },
  });
  await expect(dispatch(actions, { ...target, expectedRevision: outcome.plan.revision }))
    .rejects.toMatchObject({ code: "action_already_dispatched" });
  expect(h.connector.sent).toEqual([
    expect.objectContaining({ operation_id: operationId, to: [RECIPIENT], subject: SUBJECT, body: BODY }),
  ]);
  expect(h.connector.queryCount).toBe(1);
  expect(h.store.read((tx) => tx.countReceipts())).toBe(1);
  expect(JSON.stringify(h.connector.sent)).not.toContain("email-write-auth-canary");

  await h.actionCenter.notifications.relay(TEST_ACTOR, {});
  expect(h.channel.delivered).toHaveLength(1);
  const safeOutput = JSON.stringify({ logs: h.logLines, notifications: h.channel.delivered });
  for (const value of [ACCOUNT_SUBJECT, RECIPIENT, SUBJECT, BODY, "email-write-auth-canary"]) {
    expect(safeOutput).not.toContain(value);
  }
});
