/**
 * R4-a L0：飞书模拟器与低敏控制面。
 *
 * 覆盖消息幂等受理、自由文本不落库、卡片批准拒绝、增权拒绝、
 * 降权命令生效、目标/revision 校验、深链状态与安全卡片。
 */

import { afterEach, describe, expect, it } from "vitest";
import type { LocalWorkbenchActor } from "../../src/contracts/common.js";
import type { AutomationPolicy, DeviceRegistration } from "../../src/contracts/entities.js";
import { AppError } from "../../src/contracts/errors.js";
import type { FeishuCommand, FeishuTarget } from "../../src/contracts/feishu.js";
import { FEISHU_ELEVATION_COMMANDS } from "../../src/contracts/feishu.js";
import { makeDeliveryId } from "../../src/contracts/ids.js";
import type { SafeNotification } from "../../src/ports/notificationChannel.js";
import { FeishuSimulatorChannel } from "../../src/adapters/fake/feishuSimulatorChannel.js";
import type { PreparedAction } from "../../src/application/actionService.js";
import {
  createHarness,
  TEST_UNLOCK_CODE,
  type Harness,
  type HarnessOptions,
} from "../support/harness.js";

const ACCOUNT_ID = "synthetic_primary";
const ACCOUNT_SUBJECT = "alex@example.test";
const TEXT_CANARY = "CANARY-R4A-FEISHU-TEXT-9d13";
const SUBJECT_CANARY = "CANARY-R4A-FEISHU-SUBJECT-5b7a";
const BODY_CANARY = "CANARY-R4A-FEISHU-BODY-2f60";
const LOCAL_ACTOR: LocalWorkbenchActor = {
  actor_id: "test-local-workbench",
  surface: "local_workbench",
  verified: true,
};

const harnesses: Harness[] = [];

function harness(options: HarnessOptions = {}): Harness {
  const created = createHarness(options);
  harnesses.push(created);
  return created;
}

afterEach(() => {
  while (harnesses.length > 0) {
    harnesses.pop()?.cleanup();
  }
});

function expectCode(action: () => unknown, code: string): AppError {
  try {
    action();
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    const appError = error as AppError;
    expect(appError.code).toBe(code);
    return appError;
  }
  throw new Error(`expected ${code}`);
}

function unlock(h: Harness): void {
  h.workbench.workbench.openSession(h.actor, { code: TEST_UNLOCK_CODE });
}

function connectAccount(h: Harness): void {
  h.actionCenter.accounts.connectSynthetic(h.actor, {
    account_id: ACCOUNT_ID,
    subject: ACCOUNT_SUBJECT,
    connector_id: "fake-email",
  });
}

function prepareEmail(h: Harness): PreparedAction {
  return h.actionCenter.actions.prepare(h.actor, {
    account_id: ACCOUNT_ID,
    to: ["casey@example.test"],
    subject: SUBJECT_CANARY,
    body: BODY_CANARY,
    visibility: "private",
    expires_in_ms: 3_600_000,
  });
}

function registerDevice(h: Harness): DeviceRegistration["device_id"] {
  unlock(h);
  return h.workbench.workbench.registerDevice(h.actor, { label: "合成手机" })
    .device_id;
}

function registerAutomation(h: Harness): AutomationPolicy["policy_id"] {
  unlock(h);
  return h.workbench.workbench.registerAutomation(h.actor, {
    template_id: "weekday_digest",
    account_ids: [ACCOUNT_ID],
  }).policy_id;
}

function sendCommand(
  h: Harness,
  messageId: string,
  command: FeishuCommand,
  target: FeishuTarget,
) {
  return h.workbench.feishu.handleInbound(h.controlActor, {
    message_id: messageId,
    kind: "command",
    command,
    target,
  });
}

function activityCodes(h: Harness, code: string): number {
  return h.store
    .read((tx) => tx.listActivity(200))
    .filter((record) => record.event_code === code).length;
}

describe("R4-a 飞书模拟器与低敏控制面", () => {
  it("自由文本只回安全提示，正文不落库、不写日志", () => {
    const h = harness();
    const receipt = h.workbench.feishu.handleInbound(h.controlActor, {
      message_id: "msg-text-1",
      kind: "text",
      text: `${TEXT_CANARY} 私密原文不应进入任何公共面`,
    });
    expect(receipt.disposition).toBe("safe_notice_only");
    expect(receipt.command).toBeUndefined();
    expect(receipt.result_ref).toBeUndefined();
    expect(receipt.duplicate).toBe(false);

    const stored = h.store.read((tx) =>
      tx.findFeishuReceipt("msg-text-1"),
    );
    expect(stored).toBeDefined();
    expect(JSON.stringify(stored)).not.toContain(TEXT_CANARY);
    expect(h.logLines.join("\n")).not.toContain(TEXT_CANARY);
    expect(activityCodes(h, "feishu.safe_notice")).toBe(1);
  });

  it("重复消息只返回原受理关联，不重复执行", () => {
    const h = harness();
    const deviceId = registerDevice(h);
    const input = {
      message_id: "msg-dup-1",
      kind: "command" as const,
      command: "device.freeze" as const,
      target: { kind: "device" as const, id: deviceId, expected_revision: 1 },
    };
    const first = h.workbench.feishu.handleInbound(h.controlActor, input);
    expect(first.disposition).toBe("applied");
    expect(first.duplicate).toBe(false);

    const deviceAfterFirst = h.store.read((tx) => tx.findDevice(deviceId));
    expect(deviceAfterFirst?.state).toBe("frozen");
    expect(deviceAfterFirst?.revision).toBe(2);

    const second = h.workbench.feishu.handleInbound(h.controlActor, input);
    expect(second.duplicate).toBe(true);
    expect(second.created_at).toBe(first.created_at);
    expect(second.disposition).toBe("applied");

    const deviceAfterSecond = h.store.read((tx) => tx.findDevice(deviceId));
    expect(deviceAfterSecond?.revision).toBe(2);
    expect(h.store.read((tx) => tx.countFeishuReceipts())).toBe(1);
    expect(activityCodes(h, "device.frozen")).toBe(1);
    expect(activityCodes(h, "feishu.command_applied")).toBe(1);
  });

  it("卡片“批准”按钮被拒绝，不能签发 private Approval", () => {
    const h = harness();
    connectAccount(h);
    const prepared = prepareEmail(h);

    const receipt = h.workbench.feishu.handleInbound(h.controlActor, {
      message_id: "msg-card-approve",
      kind: "card_action",
      button_action: "action.approve",
      target: { kind: "action_plan", id: prepared.view.plan.plan_id },
    });
    expect(receipt.disposition).toBe("rejected");
    expect(receipt.safe_code).toBe("forbidden");
    expect(h.store.read((tx) => tx.countApprovals())).toBe(0);
    expect(
      h.store.read((tx) => tx.findActionPlan(prepared.view.plan.plan_id))
        ?.execution_state,
    ).toBe("awaiting_approval");
    expect(h.connector.sendCount).toBe(0);
  });

  it("卡片打开按钮只返回工作台深链引用", () => {
    const h = harness();
    connectAccount(h);
    const prepared = prepareEmail(h);
    const receipt = h.workbench.feishu.handleInbound(h.controlActor, {
      message_id: "msg-card-open",
      kind: "card_action",
      button_action: "private_workbench.open",
      target: { kind: "action_plan", id: prepared.view.plan.safe_ref },
    });
    expect(receipt.disposition).toBe("open_workbench");
    expect(receipt.result_ref).toBe(prepared.view.plan.safe_ref);
    expect(h.store.read((tx) => tx.countApprovals())).toBe(0);
  });

  it("所有增权命令都明确拒绝", () => {
    const h = harness();
    connectAccount(h);
    const deviceId = registerDevice(h);
    const prepared = prepareEmail(h);
    const targetFor = (command: FeishuCommand): FeishuTarget => {
      if (command === "device.unfreeze" || command === "device.pair") {
        return { kind: "device", id: deviceId, expected_revision: 1 };
      }
      if (
        command === "action.approve" ||
        command === "action.dispatch" ||
        command === "approval.create"
      ) {
        return { kind: "action_plan", id: prepared.view.plan.plan_id };
      }
      return { kind: "account", id: ACCOUNT_ID };
    };

    let index = 0;
    for (const command of FEISHU_ELEVATION_COMMANDS) {
      index += 1;
      const receipt = sendCommand(
        h,
        `msg-elevation-${index}`,
        command,
        targetFor(command),
      );
      expect(receipt.disposition).toBe("rejected");
      expect(receipt.command).toBe(command);
      expect(receipt.safe_code).toBe("forbidden");
    }
    expect(h.store.read((tx) => tx.countApprovals())).toBe(0);
    expect(h.connector.sendCount).toBe(0);
  });

  it("账户暂停生效，暂停后不能再准备或派发", async () => {
    const h = harness();
    connectAccount(h);
    const prepared = prepareEmail(h);
    unlock(h);
    const preview = h.workbench.workbench.getActionPreview(h.actor, {
      plan_id: prepared.view.plan.plan_id,
    });
    const approval = h.workbench.workbench.approveAction(h.actor, {
      plan_id: prepared.view.plan.plan_id,
      expected_revision: prepared.view.plan.revision,
      nonce: preview.approval_nonce,
    });
    const approved = h.workbench.workbench.getActionPreview(h.actor, {
      plan_id: prepared.view.plan.plan_id,
    });

    const receipt = sendCommand(h, "msg-account-pause", "account.pause", {
      kind: "account",
      id: ACCOUNT_ID,
      expected_revision: 1,
    });
    expect(receipt.disposition).toBe("applied");
    expect(receipt.result_ref).toBe(ACCOUNT_ID);
    expect(h.store.read((tx) => tx.findAccount(ACCOUNT_ID)?.state)).toBe("paused");

    await expect(
      h.workbench.workbench.dispatchAction(h.actor, {
        plan_id: approved.view.plan.plan_id,
        expected_revision: approved.view.plan.revision,
        approval_id: approval.approval_id,
        nonce: preview.approval_nonce,
      }),
    ).rejects.toMatchObject({ code: "account_paused" });
    expect(h.connector.sendCount).toBe(0);
    expectCode(() => prepareEmail(h), "account_paused");
  });

  it("设备冻结与吊销生效，状态机拒绝重复冻结", () => {
    const h = harness();
    const deviceId = registerDevice(h);

    expect(
      sendCommand(h, "msg-device-freeze", "device.freeze", {
        kind: "device",
        id: deviceId,
        expected_revision: 1,
      }).disposition,
    ).toBe("applied");
    expect(h.store.read((tx) => tx.findDevice(deviceId)?.state)).toBe("frozen");

    expect(
      sendCommand(h, "msg-device-revoke", "device.revoke", {
        kind: "device",
        id: deviceId,
        expected_revision: 2,
      }).disposition,
    ).toBe("applied");
    const revoked = h.store.read((tx) => tx.findDevice(deviceId));
    expect(revoked?.state).toBe("revoked");
    expect(revoked?.revision).toBe(3);
    expect(revoked?.revoked_at).toBe(h.clock.now());

    const repeat = sendCommand(h, "msg-device-freeze-again", "device.freeze", {
      kind: "device",
      id: deviceId,
      expected_revision: 3,
    });
    expect(repeat.disposition).toBe("rejected");
    expect(repeat.safe_code).toBe("precondition_failed");
  });

  it("自动化暂停生效", () => {
    const h = harness();
    connectAccount(h);
    const policyId = registerAutomation(h);
    const receipt = sendCommand(h, "msg-automation-pause", "automation.pause", {
      kind: "automation",
      id: policyId,
      expected_revision: 1,
    });
    expect(receipt.disposition).toBe("applied");
    const policy = h.store.read((tx) => tx.findAutomationPolicy(policyId));
    expect(policy?.state).toBe("paused");
    expect(policy?.paused_at).toBe(h.clock.now());
  });

  it("意图前取消生效并失效已签发批准", () => {
    const h = harness();
    connectAccount(h);
    const prepared = prepareEmail(h);
    unlock(h);
    const preview = h.workbench.workbench.getActionPreview(h.actor, {
      plan_id: prepared.view.plan.plan_id,
    });
    h.workbench.workbench.approveAction(h.actor, {
      plan_id: prepared.view.plan.plan_id,
      expected_revision: prepared.view.plan.revision,
      nonce: preview.approval_nonce,
    });
    const approved = h.store.read((tx) =>
      tx.findActionPlan(prepared.view.plan.plan_id),
    );
    if (approved === undefined) {
      throw new Error("plan missing");
    }

    const receipt = sendCommand(
      h,
      "msg-action-cancel",
      "action.cancel_before_dispatch",
      {
        kind: "action_plan",
        id: approved.plan_id,
        expected_revision: approved.revision,
      },
    );
    expect(receipt.disposition).toBe("applied");

    const cancelled = h.store.read((tx) => tx.findActionPlan(approved.plan_id));
    expect(cancelled?.execution_state).toBe("cancelled");
    expect(h.store.read((tx) => tx.findApprovalByPlan(approved.plan_id))?.state).toBe(
      "invalidated",
    );
    expect(h.connector.sendCount).toBe(0);
  });

  it("revision 冲突、目标不匹配与未知实体都拒绝且不写入", () => {
    const h = harness();
    connectAccount(h);
    const prepared = prepareEmail(h);

    const conflict = sendCommand(
      h,
      "msg-action-cancel-conflict",
      "action.cancel_before_dispatch",
      {
        kind: "action_plan",
        id: prepared.view.plan.plan_id,
        expected_revision: 99,
      },
    );
    expect(conflict.disposition).toBe("rejected");
    expect(conflict.safe_code).toBe("revision_conflict");
    expect(
      h.store.read((tx) => tx.findActionPlan(prepared.view.plan.plan_id))
        ?.execution_state,
    ).toBe("awaiting_approval");

    const mismatch = sendCommand(h, "msg-mismatch", "account.pause", {
      kind: "device",
      id: "device_missing1",
    });
    expect(mismatch.safe_code).toBe("precondition_failed");

    const unknown = sendCommand(h, "msg-unknown", "account.pause", {
      kind: "account",
      id: "synthetic_missing",
    });
    expect(unknown.safe_code).toBe("precondition_failed");
    expect(activityCodes(h, "feishu.command_rejected")).toBe(3);
  });

  it("本机工作台 actor 不能提交控制面命令", () => {
    const h = harness();
    expectCode(
      () =>
        h.workbench.feishu.handleInbound(LOCAL_ACTOR, {
          message_id: "msg-wrong-actor",
          kind: "text",
          text: TEXT_CANARY,
        }),
      "forbidden",
    );
    expect(h.store.read((tx) => tx.countFeishuReceipts())).toBe(0);
  });

  it("深链状态只回答可达性，并要求私密端解锁", () => {
    const h = harness();
    const status = h.workbench.feishu.getDeepLinkStatus(h.controlActor, {
      link_ref: "action_ref_unknown1",
    });
    expect(status.link_ref).toBe("action_ref_unknown1");
    expect(status.state).toBe("reachable");
    expect(status.requires_unlock).toBe(true);
    expect(status.checked_at).toBe(h.clock.now());
  });

  it("离线与未知可达性按注入报告", () => {
    const offline = harness({ workbenchReachability: () => "offline" });
    expect(
      offline.workbench.feishu.getDeepLinkStatus(offline.controlActor, {
        link_ref: "action_ref_offline1",
      }).state,
    ).toBe("offline");

    const unknown = harness({ workbenchReachability: () => "unknown" });
    expect(
      unknown.workbench.feishu.getDeepLinkStatus(unknown.controlActor, {
        link_ref: "action_ref_unknown2",
      }).state,
    ).toBe("unknown");
  });

  it("安全卡片只含不透明引用与打开动作", async () => {
    const channel = new FeishuSimulatorChannel();
    const notification: SafeNotification = {
      delivery_id: makeDeliveryId("delivery_000001"),
      recipient: "local_workbench",
      template_id: "action_result",
      safe_args: {
        ledger: "email_action",
        action_ref: "action_ref_000001",
        execution_state: "succeeded",
        verification: "verified",
        needs_attention: false,
      },
    };
    const result = await channel.deliver(notification);
    expect(result).toEqual({ kind: "delivered" });
    expect(channel.cards).toHaveLength(1);
    const card = channel.cards[0];
    expect(card?.ledger).toBe("email_action");
    expect(card?.deep_link).toBe(
      "pi-workbench://ledger/email_action/action_ref_000001",
    );
    expect(card?.available_actions).toEqual(["private_workbench.open"]);
    expect(JSON.stringify(card)).not.toContain("approve");
  });

  it("social 与旧版 action 载荷使用各自可解析的链接", async () => {
    const channel = new FeishuSimulatorChannel();
    const social: SafeNotification = {
      delivery_id: makeDeliveryId("delivery_000003"),
      recipient: "local_workbench",
      template_id: "action_result",
      safe_args: {
        ledger: "social_react",
        action_ref: "action_ref_social_01",
        execution_state: "succeeded",
        verification: "verified",
        needs_attention: false,
      },
    };
    expect(await channel.deliver(social)).toEqual({ kind: "delivered" });
    expect(channel.cards[0]?.ledger).toBe("social_react");
    expect(channel.cards[0]?.deep_link).toBe(
      "pi-workbench://ledger/social_react/action_ref_social_01",
    );

    const legacy: SafeNotification = {
      delivery_id: makeDeliveryId("delivery_000004"),
      recipient: "local_workbench",
      template_id: "action_result",
      safe_args: {
        action_ref: "action_ref_legacy_01",
        execution_state: "unknown",
        verification: "inconclusive",
        needs_attention: true,
      },
    };
    expect(await channel.deliver(legacy)).toEqual({ kind: "delivered" });
    expect(channel.cards[1]?.ledger).toBeUndefined();
    expect(channel.cards[1]?.deep_link).toBe(
      "pi-workbench://action/action_ref_legacy_01",
    );

    const badLedger = {
      ...social,
      safe_args: { ...social.safe_args, ledger: "course_upload" },
    } as unknown as SafeNotification;
    expect(await channel.deliver(badLedger)).toEqual({
      kind: "failed",
      code: "sink_denied",
    });
    expect(channel.cards).toHaveLength(2);
  });

  it("建议通知只含引用/类型/计数，拒绝额外字段与未知类型", async () => {
    const channel = new FeishuSimulatorChannel();
    const notification: SafeNotification = {
      delivery_id: makeDeliveryId("delivery_000010"),
      recipient: "local_workbench",
      template_id: "suggestion_ready",
      safe_args: {
        suggestion_ref: "suggestion_000001",
        suggestion_kind: "deadline_due",
        open_count: 2,
      },
    };
    expect(await channel.deliver(notification)).toEqual({ kind: "delivered" });
    const card = channel.cards[0];
    expect(card?.deep_link).toBe("pi-workbench://suggestions");
    expect(card?.suggestion_ref).toBe("suggestion_000001");
    expect(card?.open_count).toBe(2);
    expect(JSON.stringify(card)).not.toContain("approve");

    const withExtra = {
      ...notification,
      safe_args: { ...notification.safe_args, body: BODY_CANARY },
    } as unknown as SafeNotification;
    expect(await channel.deliver(withExtra)).toEqual({
      kind: "failed",
      code: "sink_denied",
    });

    const badKind = {
      ...notification,
      safe_args: {
        suggestion_ref: "suggestion_000001",
        suggestion_kind: "unknown_kind",
        open_count: 1,
      },
    } as unknown as SafeNotification;
    expect(await channel.deliver(badKind)).toEqual({
      kind: "failed",
      code: "sink_denied",
    });
    expect(channel.cards).toHaveLength(1);
  });

  it("摘要通知只含分类计数，拒绝额外字段", async () => {
    const channel = new FeishuSimulatorChannel();
    const notification: SafeNotification = {
      delivery_id: makeDeliveryId("delivery_000011"),
      recipient: "local_workbench",
      template_id: "suggestion_digest",
      safe_args: {
        digest_ref: "digest:automation_000001:2026-11-14",
        open_count: 4,
        deadline_count: 1,
        inbox_count: 2,
        action_count: 1,
        account_count: 0,
      },
    };
    expect(await channel.deliver(notification)).toEqual({ kind: "delivered" });
    const card = channel.cards[0];
    expect(card?.template_id).toBe("suggestion_digest");
    expect(card?.deep_link).toBe("pi-workbench://suggestions");
    expect(card?.open_count).toBe(4);
    expect(card?.inbox_count).toBe(2);
    expect(JSON.stringify(card)).not.toContain("approve");

    const withExtra = {
      ...notification,
      safe_args: { ...notification.safe_args, body: BODY_CANARY },
    } as unknown as SafeNotification;
    expect(await channel.deliver(withExtra)).toEqual({
      kind: "failed",
      code: "sink_denied",
    });
    expect(channel.cards).toHaveLength(1);
  });

  it("通道拒绝额外字段、未知模板与非本地收件人", async () => {
    const channel = new FeishuSimulatorChannel();
    const base: SafeNotification = {
      delivery_id: makeDeliveryId("delivery_000002"),
      recipient: "local_workbench",
      template_id: "action_result",
      safe_args: {
        action_ref: "action_ref_000002",
        execution_state: "succeeded",
        verification: "verified",
        needs_attention: false,
      },
    };
    const withExtra = {
      ...base,
      subject: SUBJECT_CANARY,
    } as unknown as SafeNotification;
    expect(await channel.deliver(withExtra)).toEqual({
      kind: "failed",
      code: "sink_denied",
    });

    const withExtraArg = {
      ...base,
      safe_args: { ...base.safe_args, body: BODY_CANARY },
    } as unknown as SafeNotification;
    expect(await channel.deliver(withExtraArg)).toEqual({
      kind: "failed",
      code: "sink_denied",
    });

    const wrongRecipient = {
      ...base,
      recipient: "feishu_public",
    } as SafeNotification;
    expect(await channel.deliver(wrongRecipient)).toEqual({
      kind: "failed",
      code: "sink_denied",
    });

    expect(channel.delivered).toHaveLength(0);
    expect(channel.cards).toHaveLength(0);
  });

  it("业务通知只携带安全模板参数并生成打开深链的卡片", async () => {
    const channel = new FeishuSimulatorChannel();
    const h = harness({ channel });
    connectAccount(h);
    const prepared = prepareEmail(h);
    unlock(h);
    const preview = h.workbench.workbench.getActionPreview(h.actor, {
      plan_id: prepared.view.plan.plan_id,
    });
    const approval = h.workbench.workbench.approveAction(h.actor, {
      plan_id: prepared.view.plan.plan_id,
      expected_revision: prepared.view.plan.revision,
      nonce: preview.approval_nonce,
    });
    const approved = h.workbench.workbench.getActionPreview(h.actor, {
      plan_id: prepared.view.plan.plan_id,
    });
    await h.workbench.workbench.dispatchAction(h.actor, {
      plan_id: approved.view.plan.plan_id,
      expected_revision: approved.view.plan.revision,
      approval_id: approval.approval_id,
      nonce: preview.approval_nonce,
    });

    const summary = await h.actionCenter.notifications.relay(h.actor, {
      limit: 10,
    });
    expect(summary.delivered).toBe(1);

    const delivered = channel.delivered[0];
    expect(Object.keys(delivered ?? {}).sort()).toEqual([
      "delivery_id",
      "recipient",
      "safe_args",
      "template_id",
    ]);
    const serialized = JSON.stringify(delivered);
    for (const canary of [SUBJECT_CANARY, BODY_CANARY]) {
      expect(serialized).not.toContain(canary);
    }

    const card = channel.cards[0];
    expect(card?.ledger).toBe("email_action");
    expect(card?.action_ref).toBe(prepared.view.plan.safe_ref);
    expect(card?.deep_link).toBe(
      `pi-workbench://ledger/email_action/${encodeURIComponent(prepared.view.plan.safe_ref)}`,
    );
    expect(card?.available_actions).toEqual(["private_workbench.open"]);
    expect(JSON.stringify(card)).not.toContain(SUBJECT_CANARY);
  });

  it("控制面 actor 才能读取受理回执", () => {
    const h = harness();
    h.workbench.feishu.handleInbound(h.controlActor, {
      message_id: "msg-receipt-1",
      kind: "text",
      text: TEXT_CANARY,
    });
    expectCode(
      () => h.workbench.feishu.getInboundReceipt(LOCAL_ACTOR, {
        message_id: "msg-receipt-1",
      }),
      "forbidden",
    );
    const receipt = h.workbench.feishu.getInboundReceipt(
      h.controlActor,
      { message_id: "msg-receipt-1" },
    );
    expect(receipt.disposition).toBe("safe_notice_only");
    expectCode(
      () =>
        h.workbench.feishu.getInboundReceipt(h.controlActor, {
          message_id: "msg-missing-1",
        }),
      "precondition_failed",
    );
  });
});
