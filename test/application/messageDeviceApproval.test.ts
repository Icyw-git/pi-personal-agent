/**
 * NEXT-11 切片3：消息发送台账的已配对设备批准接缝。
 *
 * 挑战绑定 `message_send` 台账、设备、计划 revision、账户主体、载荷摘要、
 * nonce、期限与来源。批准只签发计划，派发是另一个明确请求；计划/账户/摘要
 * 漂移、重放与其他设备冒用都必须零发送、零派发。
 *
 * 全程使用合成消息账户、fake 消息连接器、fake passkey/WebAuthn 与临时数据根；
 * 不连接真实消息平台。
 */

import { afterEach, describe, expect, it } from "vitest";
import { ConnectorRegistry } from "../../src/application/connectorRegistry.js";
import { DeviceApprovalService } from "../../src/application/deviceApprovalService.js";
import { createMessageActionCenter } from "../../src/application/messageServices.js";
import { pairedDeviceActor } from "../../src/application/support.js";
import { Es256WebAuthnVerifier } from "../../src/adapters/webauthn/webAuthnVerifier.js";
import {
  FAKE_MESSAGE_MANIFEST,
  FakeMessageConnector,
} from "../../src/adapters/fake/fakeMessageConnector.js";
import { FakeNotificationChannel } from "../../src/adapters/fake/fakeNotificationChannel.js";
import type { AccountConnection } from "../../src/contracts/action.js";
import { DEFAULT_STORE_LIMITS } from "../../src/contracts/common.js";
import type { MessageSendPlan } from "../../src/contracts/message.js";
import type {
  DevicePairingCompletion,
  MessageDeviceApprovalPreview,
  SyntheticPasskeyAssertionInput,
} from "../../src/contracts/device.js";
import { AppError } from "../../src/contracts/errors.js";
import {
  makeApprovalChallengeId,
  makePlanId,
} from "../../src/contracts/ids.js";
import {
  createHarness,
  TEST_ACTOR,
  TEST_UNLOCK_CODE,
  type Harness,
  type HarnessOptions,
} from "../support/harness.js";
import { makeObjectRef } from "../support/factories.js";
import {
  assertionForChallenge,
  createKeyFixture,
  registrationResponse,
} from "../support/webAuthnTestKit.js";

const ACCOUNT_ID = "synthetic_message_device";
const EMAIL_ACCOUNT_ID = "synthetic_email_device_n11";
const BODY = "合成设备消息：下午三点在实验室集合。";
const CONVERSATION_ID = "conversation_0001";
const CONVERSATION_VERSION = "conversation.v1";

const harnesses: Harness[] = [];

afterEach(() => {
  while (harnesses.length > 0) {
    harnesses.pop()?.cleanup();
  }
});

/**
 * 组合根把消息服务收敛成 `message` 接缝后交给设备批准服务；测试直接装配
 * 同一形状，避免把连接器、注册表或锁暴露给设备批准服务。
 */
function setup(withWebAuthn = false, options: HarnessOptions = {}) {
  const h = createHarness({
    ...options,
    ...(withWebAuthn ? { webauthnVerifier: new Es256WebAuthnVerifier() } : {}),
  });
  harnesses.push(h);
  const registry = new ConnectorRegistry([{ ...FAKE_MESSAGE_MANIFEST }]);
  const connector = new FakeMessageConnector();
  const center = createMessageActionCenter({
    deps: h.deps,
    connector,
    registry,
    channel: new FakeNotificationChannel(),
  });
  center.accounts.connectSynthetic(TEST_ACTOR, {
    account_id: ACCOUNT_ID,
    subject: "message-device@example.test",
    connector_id: "fake-message",
  });
  const deviceApprovals = new DeviceApprovalService({
    deps: h.deps,
    actions: h.actionCenter.actions,
    authenticator: h.authenticator,
    approvalChallengeTtlMs: options.approvalChallengeTtlMs,
    ...(withWebAuthn
      ? { webauthnVerifier: new Es256WebAuthnVerifier() }
      : {}),
    message: center.messages,
  });
  return { h, registry, connector, center, deviceApprovals };
}

function prepare(center: ReturnType<typeof setup>["center"]): MessageSendPlan {
  return center.messages.prepare(TEST_ACTOR, {
    account_id: ACCOUNT_ID,
    platform: "fake-message",
    conversation_id: CONVERSATION_ID,
    conversation_version: CONVERSATION_VERSION,
    visibility: "private",
    body: BODY,
    expires_in_ms: 600_000,
  });
}

function unlock(h: Harness): void {
  h.workbench.workbench.openSession(h.actor, { code: TEST_UNLOCK_CODE });
}

function pairDevice(
  h: Harness,
  nodeId = "node-message-alpha",
): DevicePairingCompletion {
  unlock(h);
  const ticket = h.workbench.workbench.beginDevicePairing(h.actor, {
    label: "合成消息手机",
  });
  return h.workbench.workbench.completeDevicePairing(h.actor, {
    pairing_id: ticket.pairing_id,
    code: ticket.pairing_code,
    node_id: nodeId,
  });
}

function assertionFor(
  h: Harness,
  completion: DevicePairingCompletion,
  challengeDigest: string,
  options: {
    readonly assertion_id?: string | undefined;
  } = {},
): SyntheticPasskeyAssertionInput {
  const credential = h.authenticator.registerDevice(
    completion.device_id,
    completion.node_id,
    h.clock.now(),
  );
  return h.authenticator.signAssertion(credential, challengeDigest, options);
}

function approveInput(
  preview: MessageDeviceApprovalPreview,
  assertion: SyntheticPasskeyAssertionInput,
  expectedRevision = preview.plan_revision,
) {
  return {
    challenge_id: preview.challenge_id,
    expected_revision: expectedRevision,
    ...assertion,
  };
}

function challengeState(h: Harness, challengeId: string) {
  return h.store.read((tx) =>
    tx.findApprovalChallenge(makeApprovalChallengeId(challengeId)),
  );
}

function currentPlan(h: Harness, planId: string): MessageSendPlan {
  const plan = h.store.read((tx) =>
    tx.findMessageSendPlan(makePlanId(planId)),
  );
  if (plan === undefined) {
    throw new Error("missing message plan");
  }
  return plan;
}

function messageDispatchCount(h: Harness): number {
  return h.store.read((tx) => tx.countMessageSendDispatches());
}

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

async function expectAsyncCode(
  action: () => Promise<unknown>,
  code: string,
): Promise<AppError> {
  try {
    await action();
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    const appError = error as AppError;
    expect(appError.code).toBe(code);
    return appError;
  }
  throw new Error(`expected ${code}`);
}

function mutateAccount(
  h: Harness,
  mutate: (account: AccountConnection) => AccountConnection,
): void {
  h.store.transaction((tx) => {
    const account = tx.findAccount(ACCOUNT_ID);
    if (account === undefined) {
      throw new Error("missing synthetic message account");
    }
    tx.updateAccount(
      { ...mutate(account), revision: account.revision + 1 },
      account.revision,
    );
  });
}

describe("NEXT-11 消息设备批准：挑战绑定与独立派发", () => {
  it("挑战绑定 message_send 与计划摘要；批准后设备独立派发只发送一次", async () => {
    const { h, connector, center, deviceApprovals } = setup();
    const plan = prepare(center);
    const completion = pairDevice(h);
    const device = pairedDeviceActor(completion.device_id);

    const preview = deviceApprovals.requestMessageApprovalChallenge(device, {
      plan_id: plan.plan_id,
    });
    expect(preview.subject_kind).toBe("message_send");
    expect(preview.plan_revision).toBe(1);
    expect(preview.challenge_digest).toHaveLength(64);
    expect(preview.effect).toBe("approve_plan_only");
    expect(preview.dispatch_requires_separate_request).toBe(true);
    expect(preview.view).toMatchObject({
      plan_id: plan.plan_id,
      revision: 1,
      platform: "fake-message",
      target: {
        conversation_kind: "conversation",
        conversation_id: CONVERSATION_ID,
        conversation_version: CONVERSATION_VERSION,
      },
      visibility: "private",
      body: BODY,
      payload_digest: plan.payload_digest,
      state: "prepared",
    });
    expect(challengeState(h, preview.challenge_id)?.subject_kind).toBe(
      "message_send",
    );

    // 刷新/重复点按复用同一挑战，不换掉刚看到的签名目标。
    const repeated = deviceApprovals.requestMessageApprovalChallenge(device, {
      plan_id: plan.plan_id,
    });
    expect(repeated.challenge_id).toBe(preview.challenge_id);
    expect(repeated.challenge_digest).toBe(preview.challenge_digest);

    const approved = deviceApprovals.approveMessagePlan(
      device,
      approveInput(preview, assertionFor(h, completion, preview.challenge_digest)),
    );
    expect(approved.plan_id).toBe(plan.plan_id);
    expect(approved.revision).toBe(2);
    expect(approved.approver_device_id).toBe(completion.device_id);
    expect(challengeState(h, preview.challenge_id)?.state).toBe("consumed");

    const stored = currentPlan(h, plan.plan_id);
    expect(stored.state).toBe("approved");
    expect(stored.approval?.approver).toMatchObject({
      surface: "paired_device",
      device_id: completion.device_id,
    });
    expect(stored.approval?.nonce_ref).toBeDefined();
    // 批准不发送；挑战摘要视图不泄漏 nonce 明文。
    expect(connector.sendCount).toBe(0);
    expect(connector.queryCount).toBe(0);
    expect(messageDispatchCount(h)).toBe(0);

    const outcome = await deviceApprovals.dispatchApprovedMessagePlan(device, {
      plan_id: plan.plan_id,
      expected_revision: stored.revision,
    });
    expect(outcome.plan.state).toBe("succeeded");
    expect(outcome.dispatch.verification).toBe("verified");
    expect(connector.sendCount).toBe(1);
    expect(connector.queryCount).toBe(1);
    expect(messageDispatchCount(h)).toBe(1);
  });

  it("preserves the embedded approval nonce when reclaiming a challenge that shared it", () => {
    const { h, center, deviceApprovals } = setup(false, {
      limits: { ...DEFAULT_STORE_LIMITS, maxApprovalChallenges: 2 },
      approvalChallengeTtlMs: 1_000,
    });
    const plan = prepare(center);
    const completion = pairDevice(h);
    const device = pairedDeviceActor(completion.device_id);
    const input = { plan_id: plan.plan_id };
    const first = deviceApprovals.requestMessageApprovalChallenge(device, input);
    const approval = deviceApprovals.approveMessagePlan(
      device,
      approveInput(first, assertionFor(h, completion, first.challenge_digest)),
    );
    const repeated = deviceApprovals.requestMessageApprovalChallenge(device, input);
    const shared = challengeState(h, repeated.challenge_id)!;
    expect(currentPlan(h, plan.plan_id).approval?.nonce_ref).toEqual(shared.nonce_ref);

    h.actionCenter.accounts.connectSynthetic(h.actor, {
      account_id: EMAIL_ACCOUNT_ID,
      subject: "email-device@example.test",
      connector_id: "fake-email",
    });
    const email = h.actionCenter.actions.prepare(h.actor, {
      account_id: EMAIL_ACCOUNT_ID,
      to: ["casey@example.test"],
      subject: "Synthetic challenge pressure",
      body: BODY,
      visibility: "private",
      expires_in_ms: 3_600_000,
    });
    const emailInput = { plan_id: email.view.plan.plan_id };
    h.clock.advanceMs(1_000);
    h.reopen();
    h.workbench.deviceApprovals.requestApprovalChallenge(device, emailInput);

    expect(challengeState(h, first.challenge_id)?.state).toBe("consumed");
    expect(challengeState(h, repeated.challenge_id)).toBeUndefined();
    h.store.read((tx) => {
      expect(tx.getObject(shared.nonce_ref).content.length).toBeGreaterThan(0);
      expectCode(() => tx.getObject(shared.payload_digest_ref), "precondition_failed");
      expectCode(() => tx.getObject(shared.challenge_digest_ref), "precondition_failed");
    });

    h.clock.advanceMs(Date.parse(approval.expires_at) - Date.parse(h.clock.now()));
    h.workbench.deviceApprovals.requestApprovalChallenge(device, emailInput);
    expect(challengeState(h, first.challenge_id)).toBeUndefined();
    expect(h.store.read((tx) => tx.getObject(shared.nonce_ref).content.length)).toBeGreaterThan(0);
  });

  it("挑战签发后本机先批准：设备批准与派发都以 revision_conflict 零调用失败", async () => {
    const { h, connector, center, deviceApprovals } = setup();
    const plan = prepare(center);
    const completion = pairDevice(h);
    const device = pairedDeviceActor(completion.device_id);

    const preview = deviceApprovals.requestMessageApprovalChallenge(device, {
      plan_id: plan.plan_id,
    });
    const assertion = assertionFor(h, completion, preview.challenge_digest);

    const locallyApproved = center.messages.approve(TEST_ACTOR, {
      plan_id: plan.plan_id,
      expected_revision: 1,
    });
    expect(locallyApproved.revision).toBe(2);

    expectCode(
      () =>
        deviceApprovals.approveMessagePlan(
          device,
          approveInput(preview, assertion),
        ),
      "revision_conflict",
    );
    await expectAsyncCode(
      () =>
        deviceApprovals.dispatchApprovedMessagePlan(device, {
          plan_id: plan.plan_id,
          expected_revision: 1,
        }),
      "revision_conflict",
    );
    expect(connector.sendCount).toBe(0);
    expect(connector.queryCount).toBe(0);
    expect(messageDispatchCount(h)).toBe(0);
    expect(currentPlan(h, plan.plan_id).state).toBe("approved");
  });

  it("计划内容漂移：挑战绑定失效，批准零发送", () => {
    const { h, connector, center, deviceApprovals } = setup();
    const plan = prepare(center);
    const completion = pairDevice(h);
    const device = pairedDeviceActor(completion.device_id);

    const preview = deviceApprovals.requestMessageApprovalChallenge(device, {
      plan_id: plan.plan_id,
    });
    const assertion = assertionFor(h, completion, preview.challenge_digest);

    // 模拟挑战签发后目标会话版本被替换但 revision 未变。
    h.store.transaction((tx) => {
      const current = tx.findMessageSendPlan(makePlanId(plan.plan_id));
      if (current === undefined) {
        throw new Error("missing message plan");
      }
      tx.updateMessageSendPlan(
        {
          ...current,
          target: {
            ...current.target,
            conversation_version: "conversation.v2",
          },
          updated_at: h.clock.now(),
        },
        current.revision,
      );
    });

    // 载荷对象按目标会话重算摘要，与计划内联摘要不一致即失败关闭。
    expectCode(
      () =>
        deviceApprovals.approveMessagePlan(
          device,
          approveInput(preview, assertion),
        ),
      "payload_digest_mismatch",
    );
    expect(connector.sendCount).toBe(0);
    expect(connector.queryCount).toBe(0);
    expect(messageDispatchCount(h)).toBe(0);
    expect(currentPlan(h, plan.plan_id).state).toBe("prepared");
  });

  it("账户主体或同意版本漂移：批准零发送", () => {
    const { h, connector, center, deviceApprovals } = setup();
    const plan = prepare(center);
    const completion = pairDevice(h);
    const device = pairedDeviceActor(completion.device_id);

    const preview = deviceApprovals.requestMessageApprovalChallenge(device, {
      plan_id: plan.plan_id,
    });
    const assertion = assertionFor(h, completion, preview.challenge_digest);

    mutateAccount(h, (account) => ({
      ...account,
      subject_ref: makeObjectRef("account_subject", "other-subject-object"),
    }));

    expectCode(
      () =>
        deviceApprovals.approveMessagePlan(
          device,
          approveInput(preview, assertion),
        ),
      "account_subject_mismatch",
    );
    expect(connector.sendCount).toBe(0);
    expect(messageDispatchCount(h)).toBe(0);
    expect(currentPlan(h, plan.plan_id).state).toBe("prepared");
  });

  it("批准后同意版本漂移：设备派发以 consent_missing 零发送失败", async () => {
    const { h, connector, center, deviceApprovals } = setup();
    const plan = prepare(center);
    const completion = pairDevice(h);
    const device = pairedDeviceActor(completion.device_id);

    const preview = deviceApprovals.requestMessageApprovalChallenge(device, {
      plan_id: plan.plan_id,
    });
    const approved = deviceApprovals.approveMessagePlan(
      device,
      approveInput(
        preview,
        assertionFor(h, completion, preview.challenge_digest),
      ),
    );
    expect(approved.revision).toBe(2);

    mutateAccount(h, (account) => ({
      ...account,
      consent_version: account.consent_version + 1,
    }));

    await expectAsyncCode(
      () =>
        deviceApprovals.dispatchApprovedMessagePlan(device, {
          plan_id: plan.plan_id,
          expected_revision: approved.revision,
        }),
      "consent_missing",
    );
    expect(connector.sendCount).toBe(0);
    expect(messageDispatchCount(h)).toBe(0);
  });

  it("挑战重放：同一 assertion 第二次批准被拒绝，派发仍只有一次", async () => {
    const { h, connector, center, deviceApprovals } = setup();
    const plan = prepare(center);
    const completion = pairDevice(h);
    const device = pairedDeviceActor(completion.device_id);

    const preview = deviceApprovals.requestMessageApprovalChallenge(device, {
      plan_id: plan.plan_id,
    });
    const input = approveInput(
      preview,
      assertionFor(h, completion, preview.challenge_digest, {
        assertion_id: "assertion-message-0001",
      }),
    );
    const approved = deviceApprovals.approveMessagePlan(device, input);
    expect(approved.revision).toBe(2);

    expectCode(
      () => deviceApprovals.approveMessagePlan(device, input),
      "assertion_replayed",
    );
    expect(connector.sendCount).toBe(0);
    expect(messageDispatchCount(h)).toBe(0);
  });

  it("其他设备：不能使用为另一设备签发的挑战", () => {
    const { h, center, deviceApprovals } = setup();
    const plan = prepare(center);
    const first = pairDevice(h, "node-message-alpha");
    const second = pairDevice(h, "node-message-beta");
    const firstDevice = pairedDeviceActor(first.device_id);
    const secondDevice = pairedDeviceActor(second.device_id);

    const preview = deviceApprovals.requestMessageApprovalChallenge(
      firstDevice,
      { plan_id: plan.plan_id },
    );
    const assertion = assertionFor(h, first, preview.challenge_digest);

    expectCode(
      () =>
        deviceApprovals.approveMessagePlan(
          secondDevice,
          approveInput(preview, assertion),
        ),
      "actor_mismatch",
    );
    const approved = deviceApprovals.approveMessagePlan(
      firstDevice,
      approveInput(preview, assertion),
    );
    expect(approved.approver_device_id).toBe(first.device_id);
  });

  it("已由本机批准的计划：设备签名挑战不能冒领批准", () => {
    const { h, connector, center, deviceApprovals } = setup();
    const plan = prepare(center);
    const locallyApproved = center.messages.approve(TEST_ACTOR, {
      plan_id: plan.plan_id,
      expected_revision: plan.revision,
    });
    expect(locallyApproved.revision).toBe(2);
    const completion = pairDevice(h);
    const device = pairedDeviceActor(completion.device_id);

    const preview = deviceApprovals.requestMessageApprovalChallenge(device, {
      plan_id: plan.plan_id,
    });
    expectCode(
      () =>
        deviceApprovals.approveMessagePlan(
          device,
          approveInput(
            preview,
            assertionFor(h, completion, preview.challenge_digest),
          ),
        ),
      "actor_mismatch",
    );
    expect(currentPlan(h, plan.plan_id).approval?.approver?.surface).toBe(
      "local_workbench",
    );
    expect(connector.sendCount).toBe(0);
  });

  it("台账隔离：邮件设备挑战不能用于消息批准", () => {
    const { h, deviceApprovals } = setup();
    h.actionCenter.accounts.connectSynthetic(TEST_ACTOR, {
      account_id: EMAIL_ACCOUNT_ID,
      subject: "email-device@example.test",
      connector_id: "fake-email",
    });
    const emailPlan = h.actionCenter.actions.prepare(TEST_ACTOR, {
      account_id: EMAIL_ACCOUNT_ID,
      to: ["casey@example.test"],
      subject: "CANARY-NEXT11-EMAIL-SUBJECT",
      body: "CANARY-NEXT11-EMAIL-BODY",
      visibility: "private",
      attachments: [],
      expires_in_ms: 3_600_000,
    });
    const completion = pairDevice(h);
    const device = pairedDeviceActor(completion.device_id);

    const emailPreview = deviceApprovals.requestApprovalChallenge(device, {
      plan_id: emailPlan.view.plan.plan_id,
    });
    expect(challengeState(h, emailPreview.challenge_id)?.subject_kind).toBe(
      "email_action",
    );

    expectCode(
      () =>
        deviceApprovals.approveMessagePlan(device, {
          challenge_id: emailPreview.challenge_id,
          expected_revision: emailPreview.plan_revision,
          ...assertionFor(h, completion, emailPreview.challenge_digest),
        }),
      "challenge_invalidated",
    );
  });

  it("待处理投影：prepared 待批准，设备批准后待执行，派发成功后消失且不含正文", async () => {
    const { h, center, deviceApprovals } = setup();
    const plan = prepare(center);
    const completion = pairDevice(h);
    const device = pairedDeviceActor(completion.device_id);

    const before = deviceApprovals.listPending(device);
    const preparedItem = before.items.find(
      (item) => item.plan_id === plan.plan_id,
    );
    expect(preparedItem).toMatchObject({
      ledger: "message_send",
      action_type: "message.send",
      pending_kind: "approval",
      effect: "approve_plan_only",
      needs_attention: false,
    });
    expect(JSON.stringify(before)).not.toContain(BODY);
    expect(JSON.stringify(before)).not.toContain(CONVERSATION_ID);

    const preview = deviceApprovals.requestMessageApprovalChallenge(device, {
      plan_id: plan.plan_id,
    });
    const withChallenge = deviceApprovals
      .listPending(device)
      .items.find((item) => item.plan_id === plan.plan_id);
    expect(withChallenge?.open_challenge_id).toBe(preview.challenge_id);

    deviceApprovals.approveMessagePlan(
      device,
      approveInput(
        preview,
        assertionFor(h, completion, preview.challenge_digest),
      ),
    );
    const approvedItem = deviceApprovals
      .listPending(device)
      .items.find((item) => item.plan_id === plan.plan_id);
    expect(approvedItem).toMatchObject({
      pending_kind: "dispatch",
      effect: "dispatch_separately",
      needs_attention: false,
    });

    await deviceApprovals.dispatchApprovedMessagePlan(device, {
      plan_id: plan.plan_id,
      expected_revision: currentPlan(h, plan.plan_id).revision,
    });
    expect(
      deviceApprovals
        .listPending(device)
        .items.some((item) => item.plan_id === plan.plan_id),
    ).toBe(false);
  });
});

describe("NEXT-11 消息设备批准：真实 WebAuthn 断言", () => {
  it("WebAuthn 批准消息计划后设备派发一次，并推进签名计数", async () => {
    const { h, connector, center, deviceApprovals } = setup(true);
    const plan = prepare(center);
    const completion = pairDevice(h);
    const device = pairedDeviceActor(completion.device_id);
    const fixture = createKeyFixture();

    const ticket = h.workbench.workbench.beginWebAuthnRegistration(TEST_ACTOR, {
      device_id: completion.device_id,
    });
    h.workbench.workbench.completeWebAuthnRegistration(TEST_ACTOR, {
      challenge_id: ticket.challenge_id,
      ...registrationResponse(fixture, {
        challenge: ticket.challenge,
        origin: ticket.origin,
        rpId: ticket.rp_id,
      }),
    });

    const preview = deviceApprovals.requestMessageApprovalChallenge(device, {
      plan_id: plan.plan_id,
    });
    const assertion = assertionForChallenge(fixture, {
      challenge: Buffer.from(preview.challenge_digest, "hex").toString(
        "base64url",
      ),
      origin: preview.origin,
      rpId: "workbench.pi.local",
      signCount: 1,
    });

    const approved = deviceApprovals.approveMessagePlanWithWebAuthn(device, {
      challenge_id: preview.challenge_id,
      expected_revision: preview.plan_revision,
      ...assertion,
    });
    expect(approved.approver_device_id).toBe(completion.device_id);
    expect(connector.sendCount).toBe(0);

    const outcome = await deviceApprovals.dispatchApprovedMessagePlan(device, {
      plan_id: plan.plan_id,
      expected_revision: approved.revision,
    });
    expect(outcome.plan.state).toBe("succeeded");
    expect(connector.sendCount).toBe(1);
  });
});
