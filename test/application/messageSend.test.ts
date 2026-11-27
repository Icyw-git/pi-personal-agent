/**
 * NEXT-11 L0：合成消息发送闭环。
 *
 * 全程使用临时私有库、合成消息账户与 fake 连接器；不连接真实消息平台。
 * 覆盖最终正文只落 private 对象、批准绑定、能力门、单次派发与回执核对、
 * unknown 只查询不重发、账户/载荷漂移失败关闭、nonce 与重启持久化。
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  EMBEDDED_APPROVAL_POLICY_VERSION,
  type ApprovalApprover,
} from "../../src/contracts/action.js";
import { DEFAULT_STORE_LIMITS } from "../../src/contracts/common.js";
import { AppError } from "../../src/contracts/errors.js";
import type { MessageSendPlan } from "../../src/contracts/message.js";
import { makePlanId } from "../../src/contracts/ids.js";
import { messageBodyDigest } from "../../src/domain/message.js";
import { ConnectorRegistry } from "../../src/application/connectorRegistry.js";
import {
  createMessageActionCenter,
  type MessageActionCenterServices,
} from "../../src/application/messageServices.js";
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

const ACCOUNT_ID = "synthetic_message_primary";
const BODY = "合成消息正文：明天上午十点在图书馆集合。";
const CONVERSATION_ID = "conversation_0001";
const CONVERSATION_VERSION = "conversation.v1";

const OTHER_ACTOR = {
  actor_id: "test-other-workbench",
  surface: "local_workbench",
  verified: true,
} as const;

interface MessageHarnessOptions {
  readonly registry?: ConnectorRegistry | undefined;
  readonly connector?: FakeMessageConnector | undefined;
  readonly connectorTimeoutMs?: number | undefined;
  readonly channel?: FakeNotificationChannel | undefined;
}

class MessageHarness {
  readonly root: string;
  readonly clock = new FixedClock();
  readonly ids = new SequentialIdGenerator();
  readonly logLines: string[] = [];
  readonly logger: JsonLineSafeLogger;
  readonly connector: FakeMessageConnector;
  readonly registry: ConnectorRegistry;
  readonly channel: FakeNotificationChannel;
  store: SqliteDomainStore;
  center: MessageActionCenterServices;
  private readonly connectorTimeoutMs: number | undefined;

  constructor(options: MessageHarnessOptions = {}) {
    this.root = mkdtempSync(join(tmpdir(), "pi-personal-agent-n11-"));
    this.logger = new JsonLineSafeLogger({
      sink: (value) => {
        this.logLines.push(value);
      },
      now: () => this.clock.now(),
    });
    this.connector = options.connector ?? new FakeMessageConnector();
    this.registry =
      options.registry ??
      new ConnectorRegistry([FAKE_MESSAGE_MANIFEST]);
    this.channel = options.channel ?? new FakeNotificationChannel();
    this.connectorTimeoutMs = options.connectorTimeoutMs;
    this.store = this.openStore();
    this.center = this.buildCenter();
  }

  get deps() {
    return {
      store: this.store,
      clock: this.clock,
      ids: this.ids,
      logger: this.logger,
      limits: DEFAULT_STORE_LIMITS,
    };
  }

  reopen(): void {
    this.store.close();
    this.store = this.openStore();
    this.center = this.buildCenter();
  }

  cleanup(): void {
    try {
      this.store.close();
    } catch {
      // 清理不掩盖用例失败。
    }
    rmSync(this.root, { recursive: true, force: true });
  }

  private openStore(): SqliteDomainStore {
    return openPrivateDomainStore({
      dataRoot: this.root,
      clock: this.clock,
      logger: this.logger,
      limits: DEFAULT_STORE_LIMITS,
    });
  }

  private buildCenter(): MessageActionCenterServices {
    return createMessageActionCenter({
      deps: this.deps,
      connector: this.connector,
      registry: this.registry,
      channel: this.channel,
      ...(this.connectorTimeoutMs === undefined
        ? {}
        : { connectorTimeoutMs: this.connectorTimeoutMs }),
    });
  }
}

const harnesses: MessageHarness[] = [];

function harness(options: MessageHarnessOptions = {}): MessageHarness {
  const created = new MessageHarness(options);
  harnesses.push(created);
  return created;
}

afterEach(() => {
  while (harnesses.length > 0) {
    harnesses.pop()?.cleanup();
  }
});

async function expectCode(
  action: () => unknown,
  code: string,
): Promise<AppError> {
  try {
    await action();
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).code).toBe(code);
    return error as AppError;
  }
  throw new Error(`expected ${code}`);
}

function expectSyncCode(action: () => unknown, code: string): void {
  try {
    action();
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).code).toBe(code);
    return;
  }
  throw new Error(`expected ${code}`);
}

function createAccount(h: MessageHarness, accountId = ACCOUNT_ID): void {
  h.center.accounts.connectSynthetic(TEST_ACTOR, {
    account_id: accountId,
    subject: "message@example.test",
    connector_id: "fake-message",
  });
}

function prepareInput(overrides: Record<string, unknown> = {}) {
  return {
    account_id: ACCOUNT_ID,
    platform: "fake-message",
    conversation_id: CONVERSATION_ID,
    conversation_version: CONVERSATION_VERSION,
    visibility: "private",
    body: BODY,
    expires_in_ms: 600_000,
    ...overrides,
  };
}

function prepare(
  h: MessageHarness,
  overrides: Record<string, unknown> = {},
): MessageSendPlan {
  return h.center.messages.prepare(TEST_ACTOR, prepareInput(overrides));
}

function approve(h: MessageHarness, plan: MessageSendPlan): MessageSendPlan {
  return h.center.messages.approve(TEST_ACTOR, {
    plan_id: plan.plan_id,
    expected_revision: plan.revision,
  });
}

function approveAndPlan(h: MessageHarness): {
  readonly prepared: MessageSendPlan;
  readonly approved: MessageSendPlan;
} {
  const prepared = prepare(h);
  return { prepared, approved: approve(h, prepared) };
}

function currentPlan(h: MessageHarness, planId: string): MessageSendPlan {
  const plan = h.store.read((tx) =>
    tx.findMessageSendPlan(makePlanId(planId)),
  );
  if (plan === undefined) {
    throw new Error("missing message plan");
  }
  return plan;
}

function currentDispatch(h: MessageHarness, planId: string) {
  return h.store.read((tx) =>
    tx.findMessageSendDispatchByPlan(makePlanId(planId)),
  );
}

function approverOf(plan: MessageSendPlan): ApprovalApprover {
  const approver = plan.approval?.approver;
  if (approver === undefined) {
    throw new Error("missing approver");
  }
  return approver;
}

describe("NEXT-11 消息发送：计划与最终正文", () => {
  it("正文只落 private 对象；计划、状态与日志不含正文", () => {
    const h = harness();
    createAccount(h);

    const plan = prepare(h);
    expect(plan.state).toBe("prepared");
    expect(plan.revision).toBe(1);
    expect(plan.platform).toBe("fake-message");
    expect(plan.visibility).toBe("private");
    expect(plan.target).toEqual({
      conversation_kind: "conversation",
      conversation_id: CONVERSATION_ID,
      conversation_version: CONVERSATION_VERSION,
    });
    expect(plan.payload_ref).toMatchObject({
      object_kind: "message_payload",
      sensitivity: "private",
    });
    const stored = h.store.read((tx) => tx.getObject(plan.payload_ref));
    expect(stored.content).toContain(BODY);

    // 会话标识是派发所需的目标快照，属于本机工作台行动卡内容；
    // 正文不进入计划，安全状态与日志也不带会话标识。
    expect(JSON.stringify(plan)).not.toContain(BODY);
    const status = h.center.messages.getStatus(TEST_ACTOR, {
      plan_id: plan.plan_id,
    });
    expect(status).toMatchObject({
      action_type: "message.send",
      state: "prepared",
      notification: "pending",
    });
    expect(JSON.stringify(status)).not.toContain(BODY);
    expect(JSON.stringify(status)).not.toContain(CONVERSATION_ID);
    expect(h.logLines.join("\n")).not.toContain(BODY);
    expect(h.connector.sendCount).toBe(0);
    expect(h.connector.queryCount).toBe(0);
  });

  it("最终预览返回正文与会话快照，但不批准、不写派发、不调用连接器", () => {
    const h = harness();
    createAccount(h);
    const { approved } = approveAndPlan(h);

    const preview = h.center.messages.preview(TEST_ACTOR, {
      plan_id: approved.plan_id,
    });
    expect(preview.body).toBe(BODY);
    expect(preview.target.conversation_id).toBe(CONVERSATION_ID);
    expect(preview.state).toBe("approved");
    expect(preview.approval?.plan_revision).toBe(approved.approval?.plan_revision);
    expect(preview.dispatch_started).toBe(false);
    expect(h.connector.sendCount).toBe(0);
    expect(currentDispatch(h, approved.plan_id)).toBeUndefined();
  });

  it("空正文、含空白的会话标识、账户或平台不匹配在写入前拒绝", () => {
    const h = harness();
    createAccount(h);
    expectSyncCode(
      () => prepare(h, { body: "" }),
      "invalid_request",
    );
    expectSyncCode(
      () => prepare(h, { conversation_id: "conversation 1" }),
      "invalid_request",
    );
    expectSyncCode(
      () => prepare(h, { account_id: "synthetic_missing" }),
      "precondition_failed",
    );
    expectSyncCode(
      () => prepare(h, { platform: "feishu-im" }),
      "precondition_failed",
    );
    expect(
      h.store.read((tx) => tx.countMessageSendPlans()),
    ).toBe(0);
  });
});

describe("NEXT-11 消息发送：批准绑定与能力门", () => {
  it("批准绑定 actor、账户主体、同意版本、策略版本、revision 与摘要", () => {
    const h = harness();
    createAccount(h);
    const { approved } = approveAndPlan(h);

    const approval = approved.approval;
    if (approval === undefined) {
      throw new Error("missing approval");
    }
    const account = h.store.read((tx) => tx.findAccount(ACCOUNT_ID));
    expect(approverOf(approved)).toEqual({
      actor_id: TEST_ACTOR.actor_id,
      surface: TEST_ACTOR.surface,
      verified: true,
    });
    expect(approval.account_subject_ref).toEqual(account?.subject_ref);
    expect(approval.consent_version).toBe(account?.consent_version);
    expect(approval.policy_version).toBe(EMBEDDED_APPROVAL_POLICY_VERSION);
    expect(approval.plan_revision + 1).toBe(approved.revision);
    expect(approval.payload_digest).toBe(approved.payload_digest);
    expect(approval.nonce_ref).toMatchObject({
      object_kind: "approval_nonce",
      sensitivity: "private",
    });
    expect(h.connector.sendCount).toBe(0);
  });

  it("派发 actor 与批准人不一致时 actor_mismatch，0 次调用", async () => {
    const h = harness();
    createAccount(h);
    const { prepared, approved } = approveAndPlan(h);

    await expectCode(
      () =>
        h.center.messages.dispatch(OTHER_ACTOR, {
          plan_id: approved.plan_id,
          expected_revision: approved.revision,
        }),
      "actor_mismatch",
    );
    expect(h.connector.sendCount).toBe(0);
    expect(
      h.store.read((tx) => tx.countMessageSendDispatches()),
    ).toBe(0);
    expect(currentPlan(h, prepared.plan_id).state).toBe("approved");
  });

  it("未声明 message.send 能力时在写入与网络前拒绝", async () => {
    const h = harness({
      registry: new ConnectorRegistry([
        { ...FAKE_MESSAGE_MANIFEST, capabilities: ["message.read"] },
      ]),
    });
    createAccount(h);
    const { prepared, approved } = approveAndPlan(h);

    await expectCode(
      () =>
        h.center.messages.dispatch(TEST_ACTOR, {
          plan_id: approved.plan_id,
          expected_revision: approved.revision,
        }),
      "forbidden",
    );
    expect(h.connector.sendCount).toBe(0);
    expect(h.connector.queryCount).toBe(0);
    expect(
      h.store.read((tx) => tx.countMessageSendDispatches()),
    ).toBe(0);
    expect(currentPlan(h, prepared.plan_id).state).toBe("approved");
  });

  it("批准后目标会话版本漂移时拒绝派发，0 次调用", async () => {
    const h = harness();
    createAccount(h);
    const { prepared, approved } = approveAndPlan(h);
    h.store.transaction((tx) => {
      const current = tx.findMessageSendPlan(prepared.plan_id);
      if (current === undefined) {
        throw new Error("missing plan");
      }
      tx.updateMessageSendPlan(
        {
          ...current,
          target: { ...current.target, conversation_version: "conversation.v2" },
          updated_at: h.clock.now(),
        },
        current.revision,
      );
    });

    await expectCode(
      () =>
        h.center.messages.dispatch(TEST_ACTOR, {
          plan_id: approved.plan_id,
          expected_revision: approved.revision,
        }),
      "payload_digest_mismatch",
    );
    expect(h.connector.sendCount).toBe(0);
    expect(currentPlan(h, prepared.plan_id).state).toBe("approved");
  });

  it("载荷对象被替换后批准与派发都失败关闭，0 次调用", async () => {
    const h = harness();
    createAccount(h);
    const prepared = prepare(h);
    h.store.transaction((tx) => {
      tx.replaceObject(
        prepared.payload_ref,
        '{"version":"message.send.v1","action_type":"message.send"}',
        h.clock.now(),
      );
    });

    expectSyncCode(
      () =>
        h.center.messages.approve(TEST_ACTOR, {
          plan_id: prepared.plan_id,
          expected_revision: prepared.revision,
        }),
      "payload_digest_mismatch",
    );
    expect(h.connector.sendCount).toBe(0);
    expect(currentPlan(h, prepared.plan_id).state).toBe("prepared");
  });

  it("批准后账户暂停时拒绝派发，0 次调用", async () => {
    const h = harness();
    createAccount(h);
    const { approved } = approveAndPlan(h);
    h.center.accounts.pause(TEST_ACTOR, {
      account_id: ACCOUNT_ID,
      expected_revision: 1,
    });

    await expectCode(
      () =>
        h.center.messages.dispatch(TEST_ACTOR, {
          plan_id: approved.plan_id,
          expected_revision: approved.revision,
        }),
      "account_paused",
    );
    expect(h.connector.sendCount).toBe(0);
    expect(currentDispatch(h, approved.plan_id)).toBeUndefined();
  });
});

describe("NEXT-11 消息发送：单次派发与核对", () => {
  it.each([false, true])("AUDIT-13 在途跨过期限后重复批准零变更，回执丢失=%s", async (loseReceipt) => {
    const h = harness();
    createAccount(h);
    const { approved } = approveAndPlan(h);
    let enter!: () => void;
    let release!: () => void;
    const entered = new Promise<void>((resolve) => { enter = resolve; });
    const released = new Promise<void>((resolve) => { release = resolve; });
    const originalSend = h.connector.send.bind(h.connector);
    vi.spyOn(h.connector, "send").mockImplementationOnce(async (request) => {
      const receipt = await originalSend(request);
      enter();
      await released;
      if (loseReceipt) throw new AppError("connector_unavailable");
      return receipt;
    });
    const pending = h.center.messages.dispatch(TEST_ACTOR, {
      plan_id: approved.plan_id,
      expected_revision: approved.revision,
    });
    // 即使旧实现收尾失败，也先收集结果，避免复现用例产生未处理拒绝。
    const settled = pending.then((value) => value, (error: unknown) => error);
    await entered;
    const before = currentPlan(h, approved.plan_id);
    const intent = currentDispatch(h, approved.plan_id);
    let outcome: unknown;
    try {
      expect(intent?.state).toBe("dispatching");
      expect(before.approval?.consumed_at).toBeDefined();
      h.clock.set(approved.expires_at);
      expectSyncCode(() => approve(h, before), "action_already_dispatched");
      expect(currentPlan(h, approved.plan_id)).toEqual(before);
      expect(currentDispatch(h, approved.plan_id)).toEqual(intent);
    } finally {
      release();
      outcome = await settled;
    }
    expect(outcome).toMatchObject({
      plan: { state: loseReceipt ? "unknown" : "succeeded" },
      dispatch: { state: loseReceipt ? "unknown" : "succeeded" },
    });
    const reconciled = await h.center.messages.reconcile(TEST_ACTOR, {
      plan_id: approved.plan_id,
    });
    expect(reconciled.state).toBe("succeeded");
    expect(reconciled.verification).toBe("verified");
    expect(currentPlan(h, approved.plan_id).state).toBe("succeeded");
    expect(h.connector.sendCount).toBe(1);
  });

  it.each([false, true])("AUDIT-14 同正文异 ID 不得核验或覆盖发送回执，延后核对=%s", async (later) => {
    const h = harness();
    createAccount(h);
    const { approved } = approveAndPlan(h);
    h.connector.queueSend({ kind: "accepted", message_id: "message_A" });
    if (later) h.connector.queueQuery({ kind: "not_found" });
    const originalQuery = h.connector.query.bind(h.connector);
    const wrongQuery = async (request: Parameters<typeof originalQuery>[0]) => {
      const result = await originalQuery(request);
      return result.kind === "found" ? { ...result, message_id: "message_B" } : result;
    };
    if (!later) vi.spyOn(h.connector, "query").mockImplementationOnce(wrongQuery);
    const outcome = await h.center.messages.dispatch(TEST_ACTOR, {
      plan_id: approved.plan_id,
      expected_revision: approved.revision,
    });
    if (later) vi.spyOn(h.connector, "query").mockImplementationOnce(wrongQuery);
    const dispatch = later
      ? await h.center.messages.reconcile(TEST_ACTOR, { plan_id: approved.plan_id })
      : outcome.dispatch;
    expect(dispatch.verification).toBe("mismatch");
    expect(dispatch.execution_code).toBe("verification_mismatch");
    expect(dispatch.remote_message_id).toBe("message_A");
    expect(currentDispatch(h, approved.plan_id)?.remote_message_id).toBe("message_A");
    expect(h.connector.sendCount).toBe(1);
  });

  it("派发只发送一次并核对会话与正文摘要；结果与日志不含正文", async () => {
    const h = harness();
    createAccount(h);
    const { approved } = approveAndPlan(h);

    const outcome = await h.center.messages.dispatch(TEST_ACTOR, {
      plan_id: approved.plan_id,
      expected_revision: approved.revision,
    });
    expect(outcome.plan.state).toBe("succeeded");
    expect(outcome.dispatch.state).toBe("succeeded");
    expect(outcome.dispatch.verification).toBe("verified");
    expect(outcome.dispatch.execution_code).toBe("ok");
    expect(outcome.dispatch.remote_message_id).toBeDefined();
    expect(h.connector.sendCount).toBe(1);
    expect(h.connector.queryCount).toBe(1);
    expect(h.connector.sent[0]?.payload.body).toBe(BODY);
    expect(h.connector.messageOf(approved.plan_id)).toMatchObject({
      body_digest: messageBodyDigest(BODY),
    });
    expect(h.connector.maxConcurrentSends).toBe(1);

    expect(JSON.stringify(outcome)).not.toContain(BODY);
    expect(h.logLines.join("\n")).not.toContain(BODY);
    expect(h.logLines.join("\n")).not.toContain(CONVERSATION_ID);
    const status = h.center.messages.getStatus(TEST_ACTOR, {
      plan_id: approved.plan_id,
    });
    expect(JSON.stringify(status)).not.toContain(BODY);
    expect(JSON.stringify(status)).not.toContain(CONVERSATION_ID);
    expect(status).toMatchObject({
      state: "succeeded",
      verification: "verified",
      needs_attention: false,
    });
  });

  it("重复派发同一计划被拒绝，连接器仍只调用一次", async () => {
    const h = harness();
    createAccount(h);
    const { approved } = approveAndPlan(h);
    const outcome = await h.center.messages.dispatch(TEST_ACTOR, {
      plan_id: approved.plan_id,
      expected_revision: approved.revision,
    });

    await expectCode(
      () =>
        h.center.messages.dispatch(TEST_ACTOR, {
          plan_id: outcome.plan.plan_id,
          expected_revision: outcome.plan.revision,
        }),
      "action_already_dispatched",
    );
    expect(h.connector.sendCount).toBe(1);
    expect(h.connector.queryCount).toBe(1);
  });

  it("连接器拒绝时落为 failed，不查询、不重发", async () => {
    const h = harness();
    createAccount(h);
    h.connector.queueSend({ kind: "rejected", code: "recipient_revoked" });
    const { approved } = approveAndPlan(h);

    const outcome = await h.center.messages.dispatch(TEST_ACTOR, {
      plan_id: approved.plan_id,
      expected_revision: approved.revision,
    });
    expect(outcome.plan.state).toBe("failed");
    expect(outcome.dispatch.state).toBe("failed");
    expect(outcome.dispatch.execution_code).toBe("recipient_revoked");
    expect(outcome.dispatch.verification).toBe("pending");
    expect(h.connector.sendCount).toBe(1);
    expect(h.connector.queryCount).toBe(0);
  });

  it("连接器未声明回执查询时只派发一次并保留 unverified", async () => {
    const h = harness({
      registry: new ConnectorRegistry([
        { ...FAKE_MESSAGE_MANIFEST, receipt_query: false },
      ]),
    });
    createAccount(h);
    const { approved } = approveAndPlan(h);
    const outcome = await h.center.messages.dispatch(TEST_ACTOR, {
      plan_id: approved.plan_id,
      expected_revision: approved.revision,
    });
    expect(outcome.plan.state).toBe("succeeded");
    expect(outcome.dispatch.verification).toBe("unverified");
    expect(outcome.dispatch.execution_code).toBe("verification_unavailable");
    expect(h.connector.sendCount).toBe(1);
    expect(h.connector.queryCount).toBe(0);
  });

  it("回执正文摘要不一致时标记 mismatch，再次核对不会自动修正", async () => {
    const h = harness();
    createAccount(h);
    const { approved } = approveAndPlan(h);
    h.connector.queueQuery({
      kind: "found",
      body_digest: "0".repeat(64),
    });

    const outcome = await h.center.messages.dispatch(TEST_ACTOR, {
      plan_id: approved.plan_id,
      expected_revision: approved.revision,
    });
    expect(outcome.plan.state).toBe("succeeded");
    expect(outcome.dispatch.verification).toBe("mismatch");
    expect(outcome.dispatch.execution_code).toBe("verification_mismatch");
    expect(h.connector.queryCount).toBe(1);

    const reconciled = await h.center.messages.reconcile(TEST_ACTOR, {
      plan_id: approved.plan_id,
    });
    expect(reconciled.verification).toBe("mismatch");
    expect(h.connector.queryCount).toBe(1);
    expect(h.connector.sendCount).toBe(1);
  });
});

describe("NEXT-11 消息发送：unknown 核对与恢复", () => {
  it("发送超时后原连接器结算前阻止同账户新写，期间仍可只读核对", async () => {
    const h = harness({ connectorTimeoutMs: 25 });
    createAccount(h);
    const first = approveAndPlan(h).approved;
    const second = approve(h, prepare(h, { body: "另一份合成批准正文" }));
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const send = h.connector.send.bind(h.connector);
    let firstWrite!: ReturnType<typeof send>;
    const sends = vi.spyOn(h.connector, "send").mockImplementationOnce((request) => {
      firstWrite = gate.then(() => send(request));
      return firstWrite;
    });
    const dispatch = (plan: MessageSendPlan) => h.center.messages.dispatch(TEST_ACTOR, {
      plan_id: plan.plan_id,
      expected_revision: plan.revision,
    });

    expect((await dispatch(first)).plan.state).toBe("unknown");
    await expectCode(() => dispatch(second), "precondition_failed");
    expect(currentPlan(h, second.plan_id)).toEqual(second);
    expect(sends).toHaveBeenCalledTimes(1);

    await h.center.messages.reconcile(TEST_ACTOR, { plan_id: first.plan_id });
    expect(h.connector.queryCount).toBe(1);
    expect(sends).toHaveBeenCalledTimes(1);

    release();
    await firstWrite;
    expect((await dispatch(second)).plan.state).toBe("succeeded");
    expect(sends).toHaveBeenCalledTimes(2);
    expect(h.connector.sent.map((request) => request.operation_id)).toEqual([
      first.operation_id,
      second.operation_id,
    ]);
  });

  it("调用超时落为 unknown，只读查询恢复 verified 且不重复发送", async () => {
    const h = harness({ connectorTimeoutMs: 25 });
    createAccount(h);
    const { approved } = approveAndPlan(h);
    h.connector.queueSend({ kind: "hang" });

    const outcome = await h.center.messages.dispatch(TEST_ACTOR, {
      plan_id: approved.plan_id,
      expected_revision: approved.revision,
    });
    expect(outcome.plan.state).toBe("unknown");
    expect(outcome.dispatch.state).toBe("unknown");
    expect(outcome.dispatch.verification).toBe("inconclusive");
    expect(h.connector.sendCount).toBe(1);

    h.connector.queueQuery({
      kind: "found",
      body_digest: messageBodyDigest(BODY),
    });
    const reconciled = await h.center.messages.reconcile(TEST_ACTOR, {
      plan_id: approved.plan_id,
    });
    expect(reconciled.verification).toBe("verified");
    expect(reconciled.state).toBe("succeeded");
    expect(currentPlan(h, approved.plan_id).state).toBe("succeeded");
    expect(currentDispatch(h, approved.plan_id)?.state).toBe("succeeded");
    expect(h.connector.sendCount).toBe(1);
    expect(h.connector.queryCount).toBe(1);
  });

  it("崩溃后仍停留在 dispatching 的派发在核对时先落 unknown 再查询", async () => {
    const h = harness();
    createAccount(h);
    const { approved } = approveAndPlan(h);
    await h.center.messages.dispatch(TEST_ACTOR, {
      plan_id: approved.plan_id,
      expected_revision: approved.revision,
    });
    // 模拟旧实现或崩溃：派发/计划回退到未收敛状态。
    h.store.transaction((tx) => {
      const plan = tx.findMessageSendPlan(makePlanId(approved.plan_id));
      const dispatch = tx.findMessageSendDispatchByPlan(
        makePlanId(approved.plan_id),
      );
      if (plan === undefined || dispatch === undefined) {
        throw new Error("missing message records");
      }
      tx.updateMessageSendDispatch(
        {
          ...dispatch,
          revision: dispatch.revision + 1,
          state: "dispatching",
          verification: "pending",
          execution_code: "pending",
          updated_at: h.clock.now(),
        },
        dispatch.revision,
      );
      tx.updateMessageSendPlan(
        {
          ...plan,
          revision: plan.revision + 1,
          state: "approved",
          updated_at: h.clock.now(),
        },
        plan.revision,
      );
    });

    const reconciled = await h.center.messages.reconcile(TEST_ACTOR, {
      plan_id: approved.plan_id,
    });
    expect(reconciled.verification).toBe("verified");
    expect(reconciled.state).toBe("succeeded");
    expect(currentPlan(h, approved.plan_id).state).toBe("succeeded");
    expect(h.connector.sendCount).toBe(1);
    expect(h.connector.queryCount).toBe(2);
  });
});

describe("NEXT-11 消息发送：nonce 与重启", () => {
  it("缺少 nonce 的旧批准零远端调用；重新批准签发新 nonce 后只发送一次", async () => {
    const h = harness();
    createAccount(h);
    const approved = approveAndPlan(h).approved;
    const firstNonce = approved.approval?.nonce_ref;
    if (firstNonce === undefined) {
      throw new Error("missing nonce");
    }
    const legacy = h.store.transaction((tx) => {
      const current = tx.findMessageSendPlan(makePlanId(approved.plan_id));
      if (current === undefined || current.approval === undefined) {
        throw new Error("missing message plan");
      }
      const approval = {
        approved_by: current.approval.approved_by,
        approved_at: current.approval.approved_at,
        approver: current.approval.approver,
        account_subject_ref: current.approval.account_subject_ref,
        consent_version: current.approval.consent_version,
        policy_version: EMBEDDED_APPROVAL_POLICY_VERSION,
        plan_revision: current.approval.plan_revision,
        payload_digest: current.approval.payload_digest,
        expires_at: current.approval.expires_at,
      } as const;
      tx.updateMessageSendPlan({ ...current, approval }, current.revision);
      const updated = tx.findMessageSendPlan(makePlanId(approved.plan_id));
      if (updated === undefined) {
        throw new Error("missing updated message plan");
      }
      return updated;
    });

    const error = await expectCode(
      () =>
        h.center.messages.dispatch(TEST_ACTOR, {
          plan_id: approved.plan_id,
          expected_revision: legacy.revision,
        }),
      "stale_approval",
    );
    expect(error.message).toContain("nonce");
    expect(h.connector.sendCount).toBe(0);
    expect(currentDispatch(h, approved.plan_id)).toBeUndefined();

    const reapproved = h.center.messages.approve(TEST_ACTOR, {
      plan_id: approved.plan_id,
      expected_revision: legacy.revision,
    });
    expect(reapproved.approval?.nonce_ref?.object_id).not.toBe(
      firstNonce.object_id,
    );
    const outcome = await h.center.messages.dispatch(TEST_ACTOR, {
      plan_id: approved.plan_id,
      expected_revision: reapproved.revision,
    });
    expect(outcome.plan.state).toBe("succeeded");
    expect(h.connector.sendCount).toBe(1);
  });

  it("nonce 对象不可用时失败关闭，重新批准后恢复", async () => {
    const h = harness();
    createAccount(h);
    const approved = approveAndPlan(h).approved;
    const nonce = approved.approval?.nonce_ref;
    if (nonce === undefined) {
      throw new Error("missing nonce");
    }
    expect(h.store.transaction((tx) => tx.deleteObject(nonce))).toBe("deleted");

    await expectCode(
      () =>
        h.center.messages.dispatch(TEST_ACTOR, {
          plan_id: approved.plan_id,
          expected_revision: approved.revision,
        }),
      "stale_approval",
    );
    expect(h.connector.sendCount).toBe(0);
    expect(currentDispatch(h, approved.plan_id)).toBeUndefined();

    const reapproved = h.center.messages.approve(TEST_ACTOR, {
      plan_id: approved.plan_id,
      expected_revision: approved.revision,
    });
    const outcome = await h.center.messages.dispatch(TEST_ACTOR, {
      plan_id: approved.plan_id,
      expected_revision: reapproved.revision,
    });
    expect(outcome.plan.state).toBe("succeeded");
    expect(h.connector.sendCount).toBe(1);
  });

  it("重启后计划与批准仍在；派发仍只调用一次", async () => {
    const h = harness();
    createAccount(h);
    const { approved } = approveAndPlan(h);
    h.reopen();

    const persisted = currentPlan(h, approved.plan_id);
    expect(persisted.state).toBe("approved");
    expect(
      h.center.messages.list(TEST_ACTOR).map((plan) => plan.plan_id),
    ).toContain(approved.plan_id);

    const outcome = await h.center.messages.dispatch(TEST_ACTOR, {
      plan_id: persisted.plan_id,
      expected_revision: persisted.revision,
    });
    expect(outcome.plan.state).toBe("succeeded");
    expect(h.connector.sendCount).toBe(1);
  });
});
