/**
 * NEXT-11 切片 2：消息发送结果通知与跨台账只读投影。
 *
 * 全程使用临时私有库、合成消息账户与 fake 连接器/通知通道，不连接任何
 * 真实消息平台或通知服务。覆盖：
 * - 结果通知只含不透明引用与状态，不含正文、目标会话或远端消息 id；
 * - 成功/失败/unknown 的通知参数、supersedes 与「只调用一次连接器」；
 * - 台账维护条目、深链安全摘要、只读核对路由与已配对设备通知重试。
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_STORE_LIMITS } from "../../src/contracts/common.js";
import { AppError } from "../../src/contracts/errors.js";
import type { MessageSendPlan } from "../../src/contracts/message.js";
import { makeDeviceId } from "../../src/contracts/ids.js";
import { messageBodyDigest } from "../../src/domain/message.js";
import { ActionMaintenanceService } from "../../src/application/actionMaintenanceService.js";
import { ConnectorRegistry } from "../../src/application/connectorRegistry.js";
import { LedgerLinkService } from "../../src/application/ledgerLinkService.js";
import { LedgerNotificationRetryService } from "../../src/application/ledgerNotificationRetryService.js";
import { LedgerReconcileService } from "../../src/application/ledgerReconcileService.js";
import {
  createMessageActionCenter,
  type MessageActionCenterServices,
} from "../../src/application/messageServices.js";
import { renderMobileMessageLedgerPage } from "../../src/application/mobilePage.js";
import { pairedDeviceActor } from "../../src/application/support.js";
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

const ACCOUNT_ID = "synthetic_message_notify";
const BODY = "合成消息正文：下午三点在实验室门口见。";
const CONVERSATION_ID = "conversation_notify_0001";
const CONVERSATION_VERSION = "conversation.v9";
const DEVICE_ACTOR = pairedDeviceActor(
  makeDeviceId("device_synthetic_message_01"),
);
const SAFE_ARG_KEYS = [
  "action_ref",
  "execution_state",
  "ledger",
  "needs_attention",
  "verification",
];

interface MessageNotificationHarnessOptions {
  readonly connectorTimeoutMs?: number | undefined;
  readonly notificationMaxAttempts?: number | undefined;
}

class MessageNotificationHarness {
  readonly root: string;
  readonly clock = new FixedClock();
  readonly ids = new SequentialIdGenerator();
  readonly logLines: string[] = [];
  readonly logger: JsonLineSafeLogger;
  readonly connector = new FakeMessageConnector();
  readonly registry = new ConnectorRegistry([FAKE_MESSAGE_MANIFEST]);
  readonly channel = new FakeNotificationChannel();
  readonly emailStub = {
    reconcile: async (): Promise<never> => {
      throw new AppError("precondition_failed", "本用例不使用邮件核对");
    },
  };
  store: SqliteDomainStore;
  center: MessageActionCenterServices;
  private readonly options: MessageNotificationHarnessOptions;

  constructor(options: MessageNotificationHarnessOptions = {}) {
    this.options = options;
    this.root = mkdtempSync(join(tmpdir(), "pi-personal-agent-n11b-"));
    this.logger = new JsonLineSafeLogger({
      sink: (value) => {
        this.logLines.push(value);
      },
      now: () => this.clock.now(),
    });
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

  maintenance(): ActionMaintenanceService {
    return new ActionMaintenanceService(this.deps);
  }

  links(): LedgerLinkService {
    return new LedgerLinkService(this.deps);
  }

  reconcileRoute(withMessage = true): LedgerReconcileService {
    return new LedgerReconcileService(
      this.deps,
      this.emailStub,
      undefined,
      withMessage ? this.center.messages : undefined,
    );
  }

  retryRoute(): LedgerNotificationRetryService {
    return new LedgerNotificationRetryService(
      this.deps,
      this.center.notifications,
    );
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
      ...(this.options.connectorTimeoutMs === undefined
        ? {}
        : { connectorTimeoutMs: this.options.connectorTimeoutMs }),
      ...(this.options.notificationMaxAttempts === undefined
        ? {}
        : { notificationMaxAttempts: this.options.notificationMaxAttempts }),
    });
  }
}

const harnesses: MessageNotificationHarness[] = [];

function harness(
  options: MessageNotificationHarnessOptions = {},
): MessageNotificationHarness {
  const created = new MessageNotificationHarness(options);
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

function createAccount(h: MessageNotificationHarness): void {
  h.center.accounts.connectSynthetic(TEST_ACTOR, {
    account_id: ACCOUNT_ID,
    subject: "message-notify@example.test",
    connector_id: "fake-message",
  });
}

function approveAndPlan(h: MessageNotificationHarness): {
  readonly prepared: MessageSendPlan;
  readonly approved: MessageSendPlan;
} {
  const prepared = h.center.messages.prepare(TEST_ACTOR, {
    account_id: ACCOUNT_ID,
    platform: "fake-message",
    conversation_id: CONVERSATION_ID,
    conversation_version: CONVERSATION_VERSION,
    visibility: "private",
    body: BODY,
    expires_in_ms: 600_000,
  });
  const approved = h.center.messages.approve(TEST_ACTOR, {
    plan_id: prepared.plan_id,
    expected_revision: prepared.revision,
  });
  return { prepared, approved };
}

function dispatch(h: MessageNotificationHarness, plan: MessageSendPlan) {
  return h.center.messages.dispatch(TEST_ACTOR, {
    plan_id: plan.plan_id,
    expected_revision: plan.revision,
  });
}

function deliveriesOf(h: MessageNotificationHarness, planId: string) {
  return h.store
    .read((tx) => tx.listDeliveries(20))
    .filter((entry) => entry.source_kind === "action" && entry.source_id === planId);
}

function latestDelivery(h: MessageNotificationHarness, planId: string) {
  return h.store.read((tx) =>
    tx.findLatestDeliveryBySource("action", planId),
  );
}

describe("NEXT-11 切片 2：消息结果通知", () => {
  it("成功派发只排队一条安全通知，投递后状态可见且不重发消息", async () => {
    const h = harness();
    createAccount(h);
    const { approved } = approveAndPlan(h);

    const outcome = await dispatch(h, approved);
    expect(outcome.plan.state).toBe("succeeded");
    expect(outcome.dispatch.state).toBe("succeeded");
    expect(outcome.dispatch.verification).toBe("verified");
    expect(h.connector.sendCount).toBe(1);
    expect(h.connector.queryCount).toBe(1);

    const deliveries = deliveriesOf(h, approved.plan_id);
    expect(deliveries).toHaveLength(1);
    const delivery = deliveries[0];
    expect(delivery).toBeDefined();
    expect(delivery?.template_id).toBe("action_result");
    expect(delivery?.state).toBe("pending");
    expect(delivery?.source_revision).toBe(outcome.plan.revision);
    expect(Object.keys(delivery?.safe_args ?? {}).sort()).toEqual(SAFE_ARG_KEYS);
    expect(delivery?.safe_args).toEqual({
      ledger: "message_send",
      action_ref: approved.safe_ref,
      execution_state: "succeeded",
      verification: "verified",
      needs_attention: false,
    });

    const status = h.center.messages.getStatus(TEST_ACTOR, {
      plan_id: approved.plan_id,
    });
    expect(status.notification).toBe("pending");
    expect(status.verification).toBe("verified");

    const exposed = JSON.stringify({ delivery, status });
    expect(exposed).not.toContain(BODY);
    expect(exposed).not.toContain(CONVERSATION_ID);
    expect(exposed).not.toContain(CONVERSATION_VERSION);
    expect(exposed).not.toContain("fake_message_");
    expect(h.logLines.join("\n")).not.toContain(BODY);
    expect(h.logLines.join("\n")).not.toContain(CONVERSATION_ID);

    const firstRelay = await h.center.notifications.relay(TEST_ACTOR, {});
    expect(firstRelay.delivered).toBe(1);
    expect(h.channel.attempts).toBe(1);
    expect(
      h.center.messages.getStatus(TEST_ACTOR, { plan_id: approved.plan_id })
        .notification,
    ).toBe("delivered");

    const secondRelay = await h.center.notifications.relay(TEST_ACTOR, {});
    expect(secondRelay.delivered).toBe(0);
    expect(h.channel.attempts).toBe(1);
    expect(h.connector.sendCount).toBe(1);
  });

  it("rejected 派发：失败通知、维护条目与只读核对都不重发", async () => {
    const h = harness();
    createAccount(h);
    h.connector.queueSend({ kind: "rejected", code: "connector_unavailable" });
    const { approved } = approveAndPlan(h);

    const outcome = await dispatch(h, approved);
    expect(outcome.plan.state).toBe("failed");
    expect(outcome.dispatch.state).toBe("failed");
    expect(outcome.dispatch.verification).toBe("pending");
    expect(h.connector.sendCount).toBe(1);
    expect(h.connector.queryCount).toBe(0);

    const delivery = latestDelivery(h, approved.plan_id);
    expect(delivery?.safe_args).toEqual({
      ledger: "message_send",
      action_ref: approved.safe_ref,
      execution_state: "failed",
      verification: "pending",
      needs_attention: true,
    });
    expect(JSON.stringify(delivery)).not.toContain(BODY);

    const view = h.maintenance().getView(TEST_ACTOR);
    expect(view.counts.message_send).toBe(1);
    const entry = view.entries.find(
      (candidate) => candidate.record_id === approved.plan_id,
    );
    expect(entry).toMatchObject({
      ledger: "message_send",
      action_type: "message.send",
      safe_ref: approved.safe_ref,
      plan_state: "failed",
      dispatch_state: "failed",
      verification: "pending",
      notification: "pending",
    });
    expect(entry?.reasons).toEqual(["failed_result"]);
    expect(entry?.allowed_actions).toEqual(
      expect.arrayContaining(["reconcile", "retry_notification"]),
    );

    const reconciled = await h.reconcileRoute().reconcile(TEST_ACTOR, {
      ledger: "message_send",
      record_id: approved.plan_id,
    });
    expect(reconciled).toMatchObject({
      outcome: "reconciled",
      ledger: "message_send",
      record_id: approved.plan_id,
      state: "failed",
      verification: "pending",
      execution_code: "connector_unavailable",
    });
    // 失败派发不会再查询远端，更不会重新发送。
    expect(h.connector.sendCount).toBe(1);
    expect(h.connector.queryCount).toBe(0);
  });

  it("unknown：维护与深链只读，核对只查询一次并排队替代通知", async () => {
    const h = harness({ connectorTimeoutMs: 25 });
    createAccount(h);
    h.connector.queueSend({ kind: "hang" });
    const { approved } = approveAndPlan(h);

    const outcome = await dispatch(h, approved);
    expect(outcome.plan.state).toBe("unknown");
    expect(outcome.dispatch.state).toBe("unknown");
    expect(outcome.dispatch.verification).toBe("inconclusive");
    expect(h.connector.sendCount).toBe(1);
    expect(h.connector.queryCount).toBe(0);

    const first = latestDelivery(h, approved.plan_id);
    expect(first?.safe_args).toEqual({
      ledger: "message_send",
      action_ref: approved.safe_ref,
      execution_state: "unknown",
      verification: "inconclusive",
      needs_attention: true,
    });

    const view = h.maintenance().getView(TEST_ACTOR);
    const entry = view.entries.find(
      (candidate) => candidate.record_id === approved.plan_id,
    );
    expect(entry).toMatchObject({
      ledger: "message_send",
      plan_state: "unknown",
      dispatch_state: "unknown",
      verification: "inconclusive",
      notification: "pending",
    });
    expect(entry?.reasons).toEqual(["unknown_result"]);
    expect(entry?.allowed_actions).toContain("reconcile");

    const link = h.links().resolve(TEST_ACTOR, {
      ledger: "message_send",
      link_ref: approved.safe_ref,
    });
    expect(link.outcome).toBe("resolved");
    if (link.outcome !== "resolved") {
      throw new Error("expected resolved link");
    }
    expect(link.detail).toMatchObject({
      ledger: "message_send",
      link_ref: approved.safe_ref,
      record_id: approved.plan_id,
      action_type: "message.send",
      plan_state: "unknown",
      dispatch_state: "unknown",
      verification: "inconclusive",
      notification: "pending",
      needs_attention: true,
    });
    const linkJson = JSON.stringify(link.detail);
    expect(linkJson).not.toContain(BODY);
    expect(linkJson).not.toContain(CONVERSATION_ID);
    expect(linkJson).not.toContain(CONVERSATION_VERSION);

    h.connector.queueQuery({
      kind: "found",
      body_digest: messageBodyDigest(BODY),
      conversation_id: CONVERSATION_ID,
      conversation_version: CONVERSATION_VERSION,
    });
    const reconciled = await h.center.messages.reconcile(TEST_ACTOR, {
      plan_id: approved.plan_id,
    });
    expect(reconciled.state).toBe("succeeded");
    expect(reconciled.verification).toBe("verified");
    expect(h.connector.sendCount).toBe(1);
    expect(h.connector.queryCount).toBe(1);

    const deliveries = deliveriesOf(h, approved.plan_id);
    expect(deliveries).toHaveLength(2);
    const latest = latestDelivery(h, approved.plan_id);
    expect(latest?.source_revision).toBe(4);
    expect(latest?.supersedes_delivery_id).toBe(first?.delivery_id);
    expect(latest?.safe_args).toEqual({
      ledger: "message_send",
      action_ref: approved.safe_ref,
      execution_state: "succeeded",
      verification: "verified",
      needs_attention: false,
    });
    expect(
      h.center.messages.getStatus(TEST_ACTOR, { plan_id: approved.plan_id })
        .notification,
    ).toBe("pending");
    expect(h.connector.sendCount).toBe(1);
  });
});

describe("NEXT-11 切片 2：台账投影、核对与通知重试", () => {
  it("通知失败进入维护视图，已配对设备只重送同一 Delivery", async () => {
    const h = harness({ notificationMaxAttempts: 1 });
    createAccount(h);
    h.channel.queue({ kind: "failed", code: "delivery_unavailable" });
    const { approved } = approveAndPlan(h);

    const outcome = await dispatch(h, approved);
    expect(outcome.plan.state).toBe("succeeded");
    expect(h.connector.sendCount).toBe(1);

    const relay = await h.center.notifications.relay(TEST_ACTOR, {});
    expect(relay.failed).toBe(1);
    const failed = latestDelivery(h, approved.plan_id);
    expect(failed?.state).toBe("failed");

    const view = h.maintenance().getView(TEST_ACTOR);
    const entry = view.entries.find(
      (candidate) => candidate.record_id === approved.plan_id,
    );
    expect(entry).toMatchObject({
      ledger: "message_send",
      notification: "failed",
      verification: "verified",
    });
    expect(entry?.reasons).toEqual(["notification_failed"]);
    expect(entry?.allowed_actions).toEqual(
      expect.arrayContaining(["retry_notification"]),
    );

    const retried = await h.retryRoute().retry(DEVICE_ACTOR, {
      ledger: "message_send",
      record_id: approved.plan_id,
    });
    expect(retried).toMatchObject({
      outcome: "retried",
      ledger: "message_send",
      record_id: approved.plan_id,
      delivery_state: "delivered",
      reexecuted: false,
    });
    expect(h.channel.attempts).toBe(2);
    // 通知重试只重送低敏 Delivery，不触发任何业务连接器调用。
    expect(h.connector.sendCount).toBe(1);
    expect(h.connector.queryCount).toBe(1);
    expect(
      h.center.messages.getStatus(TEST_ACTOR, { plan_id: approved.plan_id })
        .notification,
    ).toBe("delivered");

    await expectCode(
      () =>
        h.retryRoute().retry(DEVICE_ACTOR, {
          ledger: "message_send",
          record_id: "plan_999999",
        }),
      "precondition_failed",
    );
  });

  it("未装配消息核对时明确不可用；缺引用的深链失败关闭", async () => {
    const h = harness();
    createAccount(h);
    const { approved } = approveAndPlan(h);
    await dispatch(h, approved);

    const unsupported = await h.reconcileRoute(false).reconcile(TEST_ACTOR, {
      ledger: "message_send",
      record_id: approved.plan_id,
    });
    expect(unsupported).toEqual({
      outcome: "unsupported",
      ledger: "message_send",
      record_id: approved.plan_id,
      reason: "message_reconciler_unavailable",
    });

    expectSyncCode(
      () =>
        h.links().resolve(TEST_ACTOR, {
          ledger: "message_send",
          link_ref: "msg_safe_ref_missing",
        }),
      "precondition_failed",
    );
  });

  it("手机台账摘要投影只展示安全摘要，不含正文、会话或远端消息 id", async () => {
    const h = harness();
    createAccount(h);
    const { approved } = approveAndPlan(h);
    const outcome = await dispatch(h, approved);

    const link = h.links().resolve(TEST_ACTOR, {
      ledger: "message_send",
      link_ref: approved.safe_ref,
    });
    expect(link.outcome).toBe("resolved");
    if (link.outcome !== "resolved") {
      throw new Error("expected resolved link");
    }

    const html = renderMobileMessageLedgerPage(link.detail, "csrf_synthetic");
    const technical = html.indexOf("<summary>技术信息</summary>");
    expect(html).toContain("消息执行记录");
    expect(html).toContain("发送消息");
    expect(html).toContain("计划 发送请求已受理");
    expect(html).toContain("派发 发送请求已结算");
    expect(html).toContain("核验 已核验");
    expect(html).toContain("通知 待投递");
    expect(html).toContain("message.send");
    expect(html).toContain(approved.plan_id);
    expect(html).toContain(outcome.plan.state);
    expect(technical).toBeGreaterThan(-1);
    expect(html.indexOf("message.send")).toBeGreaterThan(technical);
    expect(html.indexOf(approved.plan_id)).toBeGreaterThan(technical);
    expect(html.indexOf(outcome.plan.state)).toBeGreaterThan(technical);
    expect(html).not.toContain(BODY);
    expect(html).not.toContain(CONVERSATION_ID);
    expect(html).not.toContain(CONVERSATION_VERSION);
    expect(html).not.toContain("fake_message_");
    // 只读页不提供发送、批准或重发入口。
    expect(html).not.toContain("/approve");
    expect(html).not.toContain("/dispatch");
  });
});
