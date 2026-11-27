/**
 * NEXT-08 切片 3：message.send 派发接入写认证门（离线 L0）。
 *
 * 使用临时私有库、fake 消息连接器与合成认证策略；不读取真实账户、凭据
 * 或网络。验证认证门在任何写入与连接器调用之前执行，读会话不派生写
 * 授权。合成传输、主体不符、过期和撤销均阻断，重新核验同一主体后原批准只派发一次；
 * 未注入门时保持既有派发行为。
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AccountAuthService } from "../../src/application/accountAuthService.js";
import { ConnectorRegistry } from "../../src/application/connectorRegistry.js";
import { createDispatchAuthGate } from "../../src/application/dispatchAuthGate.js";
import {
  createMessageActionCenter,
  type MessageActionCenterServices,
} from "../../src/application/messageServices.js";
import type { AuthSessionStatus } from "../../src/contracts/auth.js";
import { DEFAULT_STORE_LIMITS } from "../../src/contracts/common.js";
import { makePlanId } from "../../src/contracts/ids.js";
import type { MessageSendPlan } from "../../src/contracts/message.js";
import { FakeAuthStrategy } from "../../src/adapters/fake/fakeAuthStrategy.js";
import {
  FAKE_MESSAGE_MANIFEST,
  FakeMessageConnector,
} from "../../src/adapters/fake/fakeMessageConnector.js";
import { FakeNotificationChannel } from "../../src/adapters/fake/fakeNotificationChannel.js";
import {
  openPrivateDomainStore,
  type SqliteDomainStore,
} from "../../src/infrastructure/sqlite/domainStore.js";
import { JsonLineSafeLogger } from "../../src/ports/logger.js";
import {
  FixedClock,
  SequentialIdGenerator,
  TEST_ACTOR,
} from "../support/harness.js";

const ACCOUNT_ID = "synthetic_message_auth";
const SYNTHETIC_ACCOUNT_ID = "synthetic_message_local";
const SUBJECT = "synthetic-auth-subject@example.test";
const NETWORK_STRATEGY = "synthetic-password-network";
const SYNTHETIC_STRATEGY = "synthetic-password-local";
const SESSION_TTL_MS = 60_000;
const CONVERSATION_ID = "conversation_0001";
const BODY = "合成消息正文：明天上午十点在图书馆集合。";

interface Setup {
  readonly clock: FixedClock;
  readonly store: SqliteDomainStore;
  readonly connector: FakeMessageConnector;
  readonly channel: FakeNotificationChannel;
  readonly logLines: readonly string[];
  readonly auth: AccountAuthService;
  readonly network: FakeAuthStrategy;
  readonly center: MessageActionCenterServices;
  readonly gate: ReturnType<typeof createDispatchAuthGate>;
}

interface Cleanup {
  readonly store: () => SqliteDomainStore;
  readonly close: () => void;
}

const cleanups: Cleanup[] = [];
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()?.close();
});

function setup(options: { readonly withGate: boolean }): Setup {
  const root = mkdtempSync(join(tmpdir(), "pi-personal-agent-n08-message-"));
  const clock = new FixedClock();
  const ids = new SequentialIdGenerator();
  const logLines: string[] = [];
  const logger = new JsonLineSafeLogger({
    sink: (value) => {
      logLines.push(value);
    },
    now: () => clock.now(),
  });
  const store = openPrivateDomainStore({
    dataRoot: root,
    clock,
    logger,
    limits: DEFAULT_STORE_LIMITS,
  });
  cleanups.push({
    store: () => store,
    close: () => {
      try {
        store.close();
      } catch {
        // 清理不掩盖用例失败。
      }
      rmSync(root, { recursive: true, force: true });
    },
  });
  let currentStore = store;
  const deps = {
    store,
    clock,
    ids,
    logger,
    limits: DEFAULT_STORE_LIMITS,
  };
  const connector = new FakeMessageConnector();
  const registry = new ConnectorRegistry([FAKE_MESSAGE_MANIFEST]);
  const channel = new FakeNotificationChannel();
  const network = new FakeAuthStrategy({
    strategy_id: NETWORK_STRATEGY,
    transport: "network",
    subject: SUBJECT,
    // 会话 60 秒：过期用例可在计划批准期限（15 分钟）内观察。
    session_ttl_ms: SESSION_TTL_MS,
  });
  const synthetic = new FakeAuthStrategy({
    strategy_id: SYNTHETIC_STRATEGY,
    transport: "synthetic",
    subject: SUBJECT,
  });
  const auth = new AccountAuthService({
    deps,
    strategies: [network, synthetic],
  });
  const gate = createDispatchAuthGate({ deps, registry, auth });
  const center = createMessageActionCenter({
    deps,
    connector,
    registry,
    channel,
    ...(options.withGate ? { authGate: gate } : {}),
  });
  for (const accountId of [ACCOUNT_ID, SYNTHETIC_ACCOUNT_ID]) {
    center.accounts.connectSynthetic(TEST_ACTOR, {
      account_id: accountId,
      subject: SUBJECT,
      connector_id: "fake-message",
    });
  }
  return {
    clock,
    store: currentStore,
    connector,
    channel,
    logLines,
    auth,
    network,
    center,
    gate,
  };
}

function approvedMessage(
  center: MessageActionCenterServices,
  accountId = ACCOUNT_ID,
): MessageSendPlan {
  const prepared = center.messages.prepare(TEST_ACTOR, {
    account_id: accountId,
    platform: "fake-message",
    conversation_id: CONVERSATION_ID,
    conversation_version: "conversation.v1",
    visibility: "private",
    body: BODY,
    expires_in_ms: 600_000,
  });
  return center.messages.approve(TEST_ACTOR, {
    plan_id: prepared.plan_id,
    expected_revision: prepared.revision,
  });
}

function completeAuthentication(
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
  return auth.complete(TEST_ACTOR, {
    session_id: challenge.session_id,
    challenge_id: challenge.challenge_id,
  });
}

function authenticate(
  auth: AccountAuthService,
  purpose: "read" | "write",
  strategyId = NETWORK_STRATEGY,
  accountId = ACCOUNT_ID,
): AuthSessionStatus {
  const { session_id } = completeAuthentication(auth, purpose, strategyId, accountId);
  return auth.verifySubject(TEST_ACTOR, { session_id });
}

function dispatch(
  center: MessageActionCenterServices,
  plan: MessageSendPlan,
) {
  return center.messages.dispatch(TEST_ACTOR, {
    plan_id: plan.plan_id,
    expected_revision: plan.revision,
  });
}

describe("NEXT-08 message.send 派发认证门", () => {
  it("同一条已批准消息在写认证阻断时零发送，重新核验原主体后只发送一次", async () => {
    const { clock, store, connector, channel, logLines, auth, network, center, gate } = setup({ withGate: true });
    const approved = approvedMessage(center);
    const snapshot = () => store.read((tx) => ({
      plan: tx.findMessageSendPlan(approved.plan_id),
      dispatch: tx.findMessageSendDispatchByPlan(approved.plan_id),
      deliveries: tx.countDeliveries(),
    }));
    const expectBlocked = async () => {
      await expect(dispatch(center, approved)).rejects.toMatchObject({ code: "reauth_required" });
      expect(snapshot()).toEqual({ plan: approved, dispatch: undefined, deliveries: 0 });
      expect(connector.sendCount).toBe(0);
      expect(connector.queryCount).toBe(0);
    };

    await expectBlocked();
    expect(authenticate(auth, "read").state).toBe("ready");
    expect(gate.check(ACCOUNT_ID).blockers).toContain("write_session_missing");
    await expectBlocked();

    expect(authenticate(auth, "write").state).toBe("ready");
    clock.advanceMs(SESSION_TTL_MS);
    expect(gate.check(ACCOUNT_ID).blockers).toContain("token_expired");
    await expectBlocked();

    network.rotateSubject("other-synthetic-message-user@example.test");
    expect(authenticate(auth, "write")).toMatchObject({
      state: "reauth_required", subject_state: "changed",
    });
    await expectBlocked();

    network.rotateSubject(SUBJECT);
    const revoked = authenticate(auth, "write");
    expect(revoked.state).toBe("ready");
    expect(auth.revoke(TEST_ACTOR, { session_id: revoked.session_id }).state).toBe("revoked");
    await expectBlocked();

    const restored = completeAuthentication(auth, "write");
    expect(restored.state).toBe("pending_verification");
    await expectBlocked();
    expect(auth.verifySubject(TEST_ACTOR, { session_id: restored.session_id })).toMatchObject({
      state: "ready", subject_state: "verified",
    });
    expect(gate.check(ACCOUNT_ID)).toEqual({ authorized: true, blockers: [] });

    const send = connector.send.bind(connector);
    let atSend: ReturnType<typeof snapshot> | undefined;
    vi.spyOn(connector, "send").mockImplementationOnce((request) => {
      atSend = snapshot();
      return send(request);
    });
    const outcome = await dispatch(center, approved);
    expect(outcome.dispatch).toMatchObject({ state: "succeeded", verification: "verified" });
    expect(atSend).toMatchObject({
      plan: { approval: { consumed_at: expect.any(String) } },
      dispatch: { operation_id: approved.operation_id, state: "dispatching" },
    });
    await expect(dispatch(center, outcome.plan))
      .rejects.toMatchObject({ code: "action_already_dispatched" });
    expect(connector.sent).toEqual([expect.objectContaining({
      operation_id: approved.operation_id,
      target: approved.target,
      payload: { kind: "message.send", body: BODY },
    })]);
    expect(connector.replies).toHaveLength(0);
    expect(connector.queryCount).toBe(1);
    expect(store.read((tx) => tx.countMessageSendDispatches())).toBe(1);
    expect(JSON.stringify(connector.sent)).not.toContain("synthetic-secret");

    await center.notifications.relay(TEST_ACTOR, {});
    expect(channel.delivered).toHaveLength(1);
    const safeOutput = JSON.stringify({ logs: logLines, notifications: channel.delivered });
    for (const value of [SUBJECT, CONVERSATION_ID, BODY, "synthetic-secret"]) {
      expect(safeOutput).not.toContain(value);
    }
  });

  it("读会话不派生写授权", async () => {
    const { connector, auth, center, gate } = setup({ withGate: true });
    const approved = approvedMessage(center);

    expect(authenticate(auth, "read").state).toBe("ready");
    expect(gate.check(ACCOUNT_ID)).toEqual({
      authorized: false,
      blockers: ["write_session_missing"],
    });
    await expect(dispatch(center, approved)).rejects.toMatchObject({
      code: "reauth_required",
    });
    expect(connector.sendCount).toBe(0);
  });

  it("合成传输的写会话仍然阻断", async () => {
    const { connector, auth, center, gate } = setup({ withGate: true });
    const approved = approvedMessage(center, SYNTHETIC_ACCOUNT_ID);

    expect(
      authenticate(auth, "write", SYNTHETIC_STRATEGY, SYNTHETIC_ACCOUNT_ID)
        .state,
    ).toBe("ready");
    expect(gate.check(SYNTHETIC_ACCOUNT_ID)).toEqual({
      authorized: false,
      blockers: ["synthetic_transport"],
    });
    await expect(dispatch(center, approved)).rejects.toMatchObject({
      code: "reauth_required",
    });
    expect(connector.sendCount).toBe(0);
  });

  it("写会话过期后阻断且不消费批准", async () => {
    const { clock, store, connector, auth, center, gate } = setup({
      withGate: true,
    });
    const approved = approvedMessage(center);

    authenticate(auth, "write");
    expect(gate.check(ACCOUNT_ID).authorized).toBe(true);
    clock.advanceMs(SESSION_TTL_MS);

    expect(gate.check(ACCOUNT_ID)).toEqual({
      authorized: false,
      blockers: ["session_not_ready", "token_expired"],
    });
    await expect(dispatch(center, approved)).rejects.toMatchObject({
      code: "reauth_required",
    });
    expect(connector.sendCount).toBe(0);
    const plan = store.read((tx) =>
      tx.findMessageSendPlan(makePlanId(approved.plan_id)),
    );
    expect(plan?.state).toBe("approved");
    expect(plan?.approval?.consumed_at).toBeUndefined();
  });

  it("未注入门时保持既有派发行为", async () => {
    const { connector, center } = setup({ withGate: false });
    const approved = approvedMessage(center);

    const outcome = await dispatch(center, approved);
    expect(outcome.connector_called).toBe(true);
    expect(outcome.plan.state).toBe("succeeded");
    expect(connector.sendCount).toBe(1);
  });
});
