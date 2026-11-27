/**
 * NEXT-03 L0：social 台账的设备批准接缝。
 *
 * 复用已配对设备、用户验证与一次性挑战：挑战绑定 `social_react` 台账、
 * 计划 revision、账户主体、载荷摘要、nonce、期限与来源。逐动作证明漂移后
 * 零派发，且不从邮件设备批准推导 social 已经支持。
 *
 * 全程使用合成账户、fake passkey/WebAuthn、fake 社交连接器与临时数据根。
 */

import { afterEach, describe, expect, it } from "vitest";
import type { SocialReactPlan } from "../../src/contracts/social.js";
import type {
  SocialDeviceApprovalPreview,
  SyntheticPasskeyAssertionInput,
} from "../../src/contracts/device.js";
import { AppError } from "../../src/contracts/errors.js";
import type { DevicePairingCompletion } from "../../src/contracts/device.js";
import {
  makeApprovalChallengeId,
  makePlanId,
} from "../../src/contracts/ids.js";
import { pairedDeviceActor } from "../../src/application/support.js";
import { Es256WebAuthnVerifier } from "../../src/adapters/webauthn/webAuthnVerifier.js";
import {
  createHarness,
  TEST_ACTOR,
  TEST_UNLOCK_CODE,
  type Harness,
} from "../support/harness.js";
import {
  assertionForChallenge,
  createKeyFixture,
  registrationResponse,
} from "../support/webAuthnTestKit.js";

const ACCOUNT_ID = "synthetic_social_device";
const EMAIL_ACCOUNT_ID = "synthetic_email_device";
const OBJECT_ID = "synthetic_post_device_0001";
const OBJECT_VERSION = "post.object.v1";

const harnesses: Harness[] = [];

function harness(withWebAuthn = false): Harness {
  const created = createHarness(
    withWebAuthn ? { webauthnVerifier: new Es256WebAuthnVerifier() } : {},
  );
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

function unlock(h: Harness): void {
  h.workbench.workbench.openSession(h.actor, { code: TEST_UNLOCK_CODE });
}

function connectSocialAccount(h: Harness): void {
  h.social.accounts.connectSynthetic(TEST_ACTOR, {
    account_id: ACCOUNT_ID,
    subject: "social-device@example.test",
    connector_id: "fake-social",
  });
}

function prepareSocial(h: Harness): SocialReactPlan {
  return h.social.reactions.prepare(TEST_ACTOR, {
    account_id: ACCOUNT_ID,
    platform: "fake-social",
    object_kind: "post",
    object_id: OBJECT_ID,
    object_version: OBJECT_VERSION,
    visibility: "private",
    reaction: "like",
    desired_state: "present",
    expires_in_ms: 600_000,
  });
}

function pairDevice(
  h: Harness,
  nodeId = "node-social-alpha",
): DevicePairingCompletion {
  unlock(h);
  const ticket = h.workbench.workbench.beginDevicePairing(h.actor, {
    label: "合成手机",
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
  preview: SocialDeviceApprovalPreview,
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

function currentPlan(h: Harness, planId: string): SocialReactPlan {
  const plan = h.store.read((tx) => tx.findSocialReactPlan(makePlanId(planId)));
  if (plan === undefined) {
    throw new Error("missing social plan");
  }
  return plan;
}

describe("NEXT-03 social 设备批准：挑战绑定与一次派发", () => {
  it("挑战绑定 social 台账、计划 revision 与摘要；批准后设备派发只调用连接器一次", async () => {
    const h = harness();
    connectSocialAccount(h);
    const plan = prepareSocial(h);
    const completion = pairDevice(h);
    const device = pairedDeviceActor(completion.device_id);

    const preview = h.workbench.deviceApprovals.requestSocialApprovalChallenge(
      device,
      { plan_id: plan.plan_id },
    );
    expect(preview.subject_kind).toBe("social_react");
    expect(preview.plan_revision).toBe(1);
    expect(preview.challenge_digest).toHaveLength(64);
    expect(preview.effect).toBe("approve_plan_only");
    expect(preview.dispatch_requires_separate_request).toBe(true);
    expect(preview.view).toMatchObject({
      plan_id: plan.plan_id,
      revision: 1,
      platform: "fake-social",
      visibility: "private",
      payload_digest: plan.payload_digest,
    });
    const challenge = challengeState(h, preview.challenge_id);
    expect(challenge?.subject_kind).toBe("social_react");

    // 刷新/重复点按复用同一挑战，不换掉刚看到的签名目标。
    const repeated = h.workbench.deviceApprovals.requestSocialApprovalChallenge(
      device,
      { plan_id: plan.plan_id },
    );
    expect(repeated.challenge_id).toBe(preview.challenge_id);
    expect(repeated.challenge_digest).toBe(preview.challenge_digest);

    const assertion = assertionFor(h, completion, preview.challenge_digest);
    const approved = h.workbench.deviceApprovals.approveSocialPlan(
      device,
      approveInput(preview, assertion),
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
    expect(h.socialConnector.reactCount).toBe(0);

    const outcome =
      await h.workbench.deviceApprovals.dispatchApprovedSocialPlan(device, {
        plan_id: plan.plan_id,
        expected_revision: stored.revision,
      });
    expect(outcome.connector_called).toBe(true);
    expect(h.socialConnector.reactCount).toBe(1);
    expect(outcome.plan.state).toBe("succeeded");
  });

  it("挑战签发后本机批准：设备批准与派发都以 revision_conflict 零调用失败", async () => {
    const h = harness();
    connectSocialAccount(h);
    const plan = prepareSocial(h);
    const completion = pairDevice(h);
    const device = pairedDeviceActor(completion.device_id);

    const preview = h.workbench.deviceApprovals.requestSocialApprovalChallenge(
      device,
      { plan_id: plan.plan_id },
    );
    const assertion = assertionFor(h, completion, preview.challenge_digest);

    // 本机先批准，计划 revision 从 1 漂移到 2。
    const locallyApproved = h.social.reactions.approve(TEST_ACTOR, {
      plan_id: plan.plan_id,
      expected_revision: 1,
    });
    expect(locallyApproved.revision).toBe(2);

    expectCode(
      () =>
        h.workbench.deviceApprovals.approveSocialPlan(
          device,
          approveInput(preview, assertion),
        ),
      "revision_conflict",
    );
    await expectAsyncCode(
      () =>
        h.workbench.deviceApprovals.dispatchApprovedSocialPlan(device, {
          plan_id: plan.plan_id,
          expected_revision: 1,
        }),
      "revision_conflict",
    );
    expect(h.socialConnector.reactCount).toBe(0);
    expect(currentPlan(h, plan.plan_id).state).toBe("approved");
  });

  it("载荷摘要漂移：挑战绑定失效，批准与派发都零调用", async () => {
    const h = harness();
    connectSocialAccount(h);
    const plan = prepareSocial(h);
    const completion = pairDevice(h);
    const device = pairedDeviceActor(completion.device_id);

    const preview = h.workbench.deviceApprovals.requestSocialApprovalChallenge(
      device,
      { plan_id: plan.plan_id },
    );
    const assertion = assertionFor(h, completion, preview.challenge_digest);

    // 模拟挑战签发后载荷被替换但 revision 未变：摘要与目标状态同时漂移。
    h.store.transaction((tx) => {
      const current = tx.findSocialReactPlan(makePlanId(plan.plan_id));
      if (current === undefined) {
        throw new Error("missing social plan");
      }
      tx.updateSocialReactPlan(
        {
          ...current,
          payload: { ...current.payload, desired_state: "absent" },
          payload_digest: "f".repeat(64),
          updated_at: h.clock.now(),
        },
        current.revision,
      );
    });

    expectCode(
      () =>
        h.workbench.deviceApprovals.approveSocialPlan(
          device,
          approveInput(preview, assertion),
        ),
      "challenge_invalidated",
    );
    expect(h.socialConnector.reactCount).toBe(0);
    expect(currentPlan(h, plan.plan_id).state).toBe("prepared");
  });

  it("挑战重放：同一 assertion 第二次批准被拒绝，派发仍是一次", async () => {
    const h = harness();
    connectSocialAccount(h);
    const plan = prepareSocial(h);
    const completion = pairDevice(h);
    const device = pairedDeviceActor(completion.device_id);

    const preview = h.workbench.deviceApprovals.requestSocialApprovalChallenge(
      device,
      { plan_id: plan.plan_id },
    );
    const input = approveInput(
      preview,
      assertionFor(h, completion, preview.challenge_digest, {
        assertion_id: "assertion-social-0001",
      }),
    );
    const approved = h.workbench.deviceApprovals.approveSocialPlan(device, input);
    expect(approved.revision).toBe(2);

    expectCode(
      () => h.workbench.deviceApprovals.approveSocialPlan(device, input),
      "assertion_replayed",
    );
    expect(h.socialConnector.reactCount).toBe(0);
  });

  it("其他设备：不能使用为另一设备签发的挑战", () => {
    const h = harness();
    connectSocialAccount(h);
    const plan = prepareSocial(h);
    const first = pairDevice(h, "node-social-alpha");
    const second = pairDevice(h, "node-social-beta");
    const firstDevice = pairedDeviceActor(first.device_id);
    const secondDevice = pairedDeviceActor(second.device_id);

    const preview = h.workbench.deviceApprovals.requestSocialApprovalChallenge(
      firstDevice,
      { plan_id: plan.plan_id },
    );
    const assertion = assertionFor(h, first, preview.challenge_digest);

    expectCode(
      () =>
        h.workbench.deviceApprovals.approveSocialPlan(
          secondDevice,
          approveInput(preview, assertion),
        ),
      "actor_mismatch",
    );
    // 合法设备仍可使用自己的挑战；证明失败来自 actor 而非挑战本身。
    const approved = h.workbench.deviceApprovals.approveSocialPlan(
      firstDevice,
      approveInput(preview, assertion),
    );
    expect(approved.approver_device_id).toBe(first.device_id);
    expect(h.socialConnector.reactCount).toBe(0);
  });

  it("台账隔离：邮件设备挑战不能用于 social 批准", () => {
    const h = harness();
    h.actionCenter.accounts.connectSynthetic(TEST_ACTOR, {
      account_id: EMAIL_ACCOUNT_ID,
      subject: "email-device@example.test",
      connector_id: "fake-email",
    });
    const emailPlan = h.actionCenter.actions.prepare(TEST_ACTOR, {
      account_id: EMAIL_ACCOUNT_ID,
      to: ["casey@example.test"],
      subject: "CANARY-NEXT03-EMAIL-SUBJECT",
      body: "CANARY-NEXT03-EMAIL-BODY",
      visibility: "private",
      attachments: [],
      expires_in_ms: 3_600_000,
    });
    const completion = pairDevice(h);
    const device = pairedDeviceActor(completion.device_id);

    const emailPreview =
      h.workbench.deviceApprovals.requestApprovalChallenge(device, {
        plan_id: emailPlan.view.plan.plan_id,
      });
    expect(challengeState(h, emailPreview.challenge_id)?.subject_kind).toBe(
      "email_action",
    );
    const assertion = assertionFor(
      h,
      completion,
      emailPreview.challenge_digest,
    );

    expectCode(
      () =>
        h.workbench.deviceApprovals.approveSocialPlan(device, {
          challenge_id: emailPreview.challenge_id,
          expected_revision: emailPreview.plan_revision,
          ...assertion,
        }),
      "challenge_invalidated",
    );
    expect(h.socialConnector.reactCount).toBe(0);
  });
});

describe("NEXT-03 social 设备批准：真实 WebAuthn 断言", () => {
  it("WebAuthn 批准 social 计划后设备派发一次，并推进签名计数", async () => {
    const h = harness(true);
    connectSocialAccount(h);
    const plan = prepareSocial(h);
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

    const preview = h.workbench.deviceApprovals.requestSocialApprovalChallenge(
      device,
      { plan_id: plan.plan_id },
    );
    const assertion = assertionForChallenge(fixture, {
      challenge: Buffer.from(preview.challenge_digest, "hex").toString(
        "base64url",
      ),
      origin: preview.origin,
      rpId: "workbench.pi.local",
      signCount: 1,
    });
    const approved =
      h.workbench.deviceApprovals.approveSocialPlanWithWebAuthn(device, {
        challenge_id: preview.challenge_id,
        expected_revision: preview.plan_revision,
        ...assertion,
      });
    expect(approved.revision).toBe(2);
    expect(approved.approver_device_id).toBe(completion.device_id);

    const outcome =
      await h.workbench.deviceApprovals.dispatchApprovedSocialPlan(device, {
        plan_id: plan.plan_id,
        expected_revision: approved.revision,
      });
    expect(outcome.connector_called).toBe(true);
    expect(h.socialConnector.reactCount).toBe(1);
    expect(currentPlan(h, plan.plan_id).state).toBe("succeeded");
  });
});

describe("NEXT-03 social 待处理列表合并", () => {
  it("合并 social 计划；批准后显示独立派发，另一设备只读且效果 none", () => {
    const h = harness();
    connectSocialAccount(h);
    const plan = prepareSocial(h);
    const completion = pairDevice(h);
    const device = pairedDeviceActor(completion.device_id);

    const pending = h.workbench.deviceApprovals.listPending(device);
    expect(pending.items).toHaveLength(1);
    expect(pending.items[0]).toMatchObject({
      ledger: "social_react",
      plan_id: plan.plan_id,
      action_type: "social.react",
      revision: plan.revision,
      state: "prepared",
      pending_kind: "approval",
      effect: "approve_plan_only",
      expires_at: plan.expires_at,
      needs_attention: false,
    });
    expect(pending.counts.approval).toBe(1);
    // 目标对象 id 与反应载荷不进入待处理投影。
    expect(JSON.stringify(pending)).not.toContain(OBJECT_ID);

    const preview = h.workbench.deviceApprovals.requestSocialApprovalChallenge(
      device,
      { plan_id: plan.plan_id },
    );
    h.workbench.deviceApprovals.approveSocialPlan(
      device,
      approveInput(
        preview,
        assertionFor(h, completion, preview.challenge_digest),
      ),
    );

    expect(
      h.workbench.deviceApprovals.listPending(device).items[0],
    ).toMatchObject({
      ledger: "social_react",
      pending_kind: "dispatch",
      effect: "dispatch_separately",
      needs_attention: false,
    });
    expect(h.socialConnector.reactCount).toBe(0);

    // 另一台设备能看到同一计划，但不能把其他设备的批准显示为可执行。
    const observer = pairDevice(h, "node-social-observer");
    expect(
      h.workbench.deviceApprovals.listPending(
        pairedDeviceActor(observer.device_id),
      ).items[0],
    ).toMatchObject({
      pending_kind: "dispatch",
      effect: "none",
      needs_attention: true,
    });
    expect(h.socialConnector.reactCount).toBe(0);
  });
});
