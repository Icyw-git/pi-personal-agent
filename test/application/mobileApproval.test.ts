/**
 * M1-a 离线手机闭环：待处理投影、明确审批效果、挑战复用、退回修改。
 *
 * 全部使用合成设备、fake passkey、fake 邮件连接器与临时数据根；
 * 不连接真实主机、通知或账户，不验证真实 WebAuthn/HTTPS。
 */
import { afterEach, describe, expect, it } from "vitest";
import type { DevicePairingCompletion } from "../../src/contracts/device.js";
import { AppError } from "../../src/contracts/errors.js";
import {
  makeApprovalChallengeId,
  makePlanId,
} from "../../src/contracts/ids.js";
import { pairedDeviceActor } from "../../src/application/support.js";
import {
  createHarness,
  TEST_ACTOR,
  TEST_UNLOCK_CODE,
  type Harness,
  type HarnessOptions,
} from "../support/harness.js";

const ACCOUNT_ID = "synthetic_mobile";
const BODY_CANARY = "CANARY-M1A-BODY-4f19";
const SUBJECT_CANARY = "CANARY-M1A-SUBJECT-a27c";
const ATTACHMENT_CANARY = "CANARY-M1A-ATTACHMENT-8b3e";

const harnesses: Harness[] = [];
afterEach(() => {
  while (harnesses.length > 0) {
    harnesses.pop()?.cleanup();
  }
});

function harness(options: HarnessOptions = {}): Harness {
  const created = createHarness(options);
  harnesses.push(created);
  return created;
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

function connect(h: Harness): void {
  h.actionCenter.accounts.connectSynthetic(TEST_ACTOR, {
    account_id: ACCOUNT_ID,
    subject: "synthetic-mobile@example.test",
    connector_id: "fake-email",
  });
}

function preparePlan(h: Harness, expiresInMs = 3_600_000) {
  return h.actionCenter.actions.prepare(TEST_ACTOR, {
    account_id: ACCOUNT_ID,
    to: ["casey@example.test"],
    subject: SUBJECT_CANARY,
    body: BODY_CANARY,
    visibility: "private",
    attachments: [
      {
        file_name: `${ATTACHMENT_CANARY}.txt`,
        content_type: "text/plain",
        content: `${ATTACHMENT_CANARY} body`,
      },
    ],
    expires_in_ms: expiresInMs,
  });
}

function prepareFromDraft(h: Harness) {
  const draft = h.actionCenter.drafts.prepare(TEST_ACTOR, {
    account_id: ACCOUNT_ID,
    to: ["casey@example.test"],
    cc: [],
    bcc: [],
    subject: SUBJECT_CANARY,
    body: BODY_CANARY,
    thread_id: "thread-mobile-1",
    visibility: "private",
    attachments: [
      {
        file_name: `${ATTACHMENT_CANARY}.txt`,
        content_type: "text/plain",
        content: `${ATTACHMENT_CANARY} body`,
      },
    ],
  }).draft;
  return h.actionCenter.actions.prepareFromDraft(TEST_ACTOR, {
    draft_id: draft.draft_id,
    expected_revision: draft.revision,
    expires_in_ms: 3_600_000,
  });
}

function pairDevice(h: Harness, nodeId = "node-m1a"): DevicePairingCompletion {
  h.workbench.workbench.openSession(TEST_ACTOR, { code: TEST_UNLOCK_CODE });
  const ticket = h.workbench.workbench.beginDevicePairing(TEST_ACTOR, {
    label: "合成手机 M1-a",
  });
  return h.workbench.workbench.completeDevicePairing(TEST_ACTOR, {
    pairing_id: ticket.pairing_id,
    code: ticket.pairing_code,
    node_id: nodeId,
  });
}

function challengeState(h: Harness, challengeId: string) {
  return h.store.read((tx) =>
    tx.findApprovalChallenge(makeApprovalChallengeId(challengeId)),
  );
}

function planState(h: Harness, planId: string) {
  return h.store.read((tx) => tx.findActionPlan(makePlanId(planId)));
}

describe("手机待处理投影", () => {
  it("列出待批准计划但只含安全元数据，并明确批准不自动执行", () => {
    const h = harness({ hostReachability: () => "reachable" });
    connect(h);
    const first = preparePlan(h);
    preparePlan(h);
    const completion = pairDevice(h);
    const device = pairedDeviceActor(completion.device_id);

    const overview = h.workbench.deviceApprovals.listPending(device);
    expect(overview.items).toHaveLength(2);
    expect(overview.counts.approval).toBe(2);
    expect(overview.counts.dispatch).toBe(0);
    expect(overview.host).toMatchObject({
      state: "reachable",
      host_modifications: "none",
      requires_unlock: true,
    });
    expect(overview.items[0]).toMatchObject({
      action_type: "email.send",
      pending_kind: "approval",
      effect: "approve_plan_only",
      needs_attention: false,
    });
    expect(overview.items.some((item) => item.pending_ref === first.view.plan.safe_ref)).toBe(true);

    const output = JSON.stringify(overview);
    for (const canary of [BODY_CANARY, SUBJECT_CANARY, ATTACHMENT_CANARY]) {
      expect(output).not.toContain(canary);
    }
  });

  it("未注入主机探针时不默认声称在线", () => {
    const h = harness();
    connect(h);
    preparePlan(h);
    const completion = pairDevice(h);
    const device = pairedDeviceActor(completion.device_id);
    const overview = h.workbench.deviceApprovals.listPending(device);
    expect(overview.host.state).toBe("unknown");
    expect(overview.host.host_modifications).toBe("none");
  });

  it("主机不可达只显示离线，不声称唤醒或修改", () => {
    const h = harness({ hostReachability: () => "offline" });
    pairDevice(h);
    const device = pairedDeviceActor(
      h.store.read((tx) => tx.listDevices())[0]!.device_id,
    );
    const overview = h.workbench.deviceApprovals.listPending(device);
    expect(overview.host.state).toBe("offline");
    expect(overview.host.host_modifications).toBe("none");
  });

  it("已过期计划不再进入待批准列表", () => {
    const h = harness();
    connect(h);
    preparePlan(h, 60_000);
    const completion = pairDevice(h);
    const device = pairedDeviceActor(completion.device_id);
    h.clock.advanceMs(60_000);
    expect(h.workbench.deviceApprovals.listPending(device).items).toHaveLength(0);
  });

  it("已批准但批准过期时重新显示为待批准，而不是可执行", () => {
    const h = harness({ approvalTtlMs: 2_000 });
    connect(h);
    const prepared = preparePlan(h);
    const completion = pairDevice(h);
    const device = pairedDeviceActor(completion.device_id);
    const planId = prepared.view.plan.plan_id;
    const preview = h.workbench.deviceApprovals.requestApprovalChallenge(device, {
      plan_id: planId,
    });
    h.workbench.deviceApprovals.approveAction(device, {
      challenge_id: preview.challenge_id,
      expected_revision: preview.plan_revision,
      ...h.authenticator.signAssertion(
        h.authenticator.registerDevice(
          completion.device_id,
          completion.node_id,
          h.clock.now(),
        ),
        preview.challenge_digest,
      ),
    });
    expect(h.workbench.deviceApprovals.listPending(device).items[0]).toMatchObject({
      pending_kind: "dispatch",
      effect: "dispatch_separately",
    });
    h.clock.advanceMs(2_000);
    expect(h.workbench.deviceApprovals.listPending(device).items[0]).toMatchObject({
      pending_kind: "approval",
      effect: "approve_plan_only",
    });
  });

  it("本机批准的计划在手机上不显示为可执行", () => {
    const h = harness();
    connect(h);
    const prepared = preparePlan(h);
    const completion = pairDevice(h);
    const device = pairedDeviceActor(completion.device_id);
    h.actionCenter.actions.approve(TEST_ACTOR, {
      plan_id: prepared.view.plan.plan_id,
      expected_revision: prepared.view.plan.revision,
      nonce: prepared.approval_nonce,
    });
    const item = h.workbench.deviceApprovals.listPending(device).items[0];
    expect(item).toMatchObject({
      pending_kind: "dispatch",
      effect: "none",
      needs_attention: true,
    });
    expect(h.connector.sendCount).toBe(0);
  });

  it("本机 actor 与控制面不能读取手机待处理", () => {
    const h = harness();
    expectCode(
      () => h.workbench.deviceApprovals.listPending(TEST_ACTOR),
      "forbidden",
    );
    expectCode(
      () => h.workbench.deviceApprovals.listPending(h.controlActor),
      "forbidden",
    );
  });
});

describe("手机预览与挑战复用", () => {
  it("重复请求同一计划复用未过期挑战，不换掉已展示的签名目标", () => {
    const h = harness();
    connect(h);
    const prepared = preparePlan(h);
    const completion = pairDevice(h);
    const device = pairedDeviceActor(completion.device_id);
    const planId = prepared.view.plan.plan_id;

    const first = h.workbench.deviceApprovals.requestApprovalChallenge(device, {
      plan_id: planId,
    });
    const second = h.workbench.deviceApprovals.requestApprovalChallenge(device, {
      plan_id: planId,
    });
    expect(second.challenge_id).toBe(first.challenge_id);
    expect(second.challenge_digest).toBe(first.challenge_digest);
    expect(first.effect).toBe("approve_plan_only");
    expect(first.dispatch_requires_separate_request).toBe(true);

    const challenges = h.store.read((tx) =>
      tx.listApprovalChallengesForDevice(completion.device_id),
    );
    expect(challenges).toHaveLength(1);
    expect(challenges[0]?.state).toBe("issued");
  });

  it("旧 revision 或已过期的开放挑战不会渲染为签名目标", () => {
    const h = harness();
    connect(h);
    const prepared = preparePlan(h);
    const completion = pairDevice(h);
    const device = pairedDeviceActor(completion.device_id);
    const challenge = h.workbench.deviceApprovals.requestApprovalChallenge(device, {
      plan_id: prepared.view.plan.plan_id,
    });
    // 本机取消推进 revision，但不会清理旧的 issued 挑战。
    h.actionCenter.actions.cancel(TEST_ACTOR, {
      plan_id: prepared.view.plan.plan_id,
      expected_revision: prepared.view.plan.revision,
    });
    const page = h.workbench.deviceApprovals.getActionPage(device, {
      plan_id: prepared.view.plan.plan_id,
    });
    expect(page.body).toContain("当前没有待批准挑战");
    expect(page.body).not.toContain(challenge.challenge_digest);
  });

  it("JSON 预览包含完整私密载荷，并标明执行需要另一次请求", () => {
    const h = harness();
    connect(h);
    const prepared = preparePlan(h);
    const completion = pairDevice(h);
    const device = pairedDeviceActor(completion.device_id);
    const preview = h.workbench.deviceApprovals.requestApprovalChallenge(device, {
      plan_id: prepared.view.plan.plan_id,
    });

    const json = h.workbench.deviceApprovals.getPlanPreview(device, {
      plan_id: prepared.view.plan.plan_id,
    });
    expect(json.effect).toBe("approve_plan_only");
    expect(json.dispatch_requires_separate_request).toBe(true);
    expect(json.view.payload.body).toBe(BODY_CANARY);
    expect(json.view.payload.subject).toBe(SUBJECT_CANARY);
    expect(json.attachment_summaries).toHaveLength(1);
    expect(json.open_challenge?.challenge_id).toBe(preview.challenge_id);

    const page = h.workbench.deviceApprovals.getActionPage(device, {
      plan_id: prepared.view.plan.plan_id,
    });
    expect(page.body).toContain("仅批准此版本");
    expect(page.body).not.toContain("<script");
  });
});

describe("手机退回修改", () => {
  it("退回作废未派发计划、失效开放挑战，并保留草稿绑定", () => {
    const h = harness();
    connect(h);
    const prepared = prepareFromDraft(h);
    const completion = pairDevice(h);
    const device = pairedDeviceActor(completion.device_id);
    const planId = prepared.view.plan.plan_id;
    const challenge = h.workbench.deviceApprovals.requestApprovalChallenge(device, {
      plan_id: planId,
    });

    const result = h.workbench.deviceApprovals.returnForRevision(device, {
      plan_id: planId,
      expected_revision: prepared.view.plan.revision,
      reason: "content",
    });
    expect(result).toMatchObject({
      plan_id: planId,
      state: "cancelled",
      reason: "content",
      dispatch_calls: 0,
      remote_effects: "none",
    });
    expect(result.draft_binding?.draft_id).toBe(
      prepared.view.plan.draft_binding?.draft_id,
    );
    expect(planState(h, planId)?.execution_state).toBe("cancelled");
    expect(challengeState(h, challenge.challenge_id)?.state).toBe("invalidated");
    expect(h.connector.sendCount).toBe(0);

    // 旧挑战不能再用于批准已作废的计划。
    expectCode(
      () =>
        h.workbench.deviceApprovals.approveAction(device, {
          challenge_id: challenge.challenge_id,
          expected_revision: challenge.plan_revision,
          ...h.authenticator.signAssertion(
            h.authenticator.registerDevice(
              completion.device_id,
              completion.node_id,
              h.clock.now(),
            ),
            challenge.challenge_digest,
          ),
        }),
      "challenge_invalidated",
    );
    expect(h.connector.sendCount).toBe(0);
    expect(h.logLines.join("\n")).toContain("device.returned_for_revision");
  });

  it("退回会让另一台设备上的同计划挑战一并失效", () => {
    const h = harness();
    connect(h);
    const prepared = preparePlan(h);
    const first = pairDevice(h, "node-alpha");
    const second = pairDevice(h, "node-beta");
    const firstActor = pairedDeviceActor(first.device_id);
    const secondActor = pairedDeviceActor(second.device_id);
    const planId = prepared.view.plan.plan_id;

    const firstChallenge = h.workbench.deviceApprovals.requestApprovalChallenge(
      firstActor,
      { plan_id: planId },
    );
    const secondChallenge = h.workbench.deviceApprovals.requestApprovalChallenge(
      secondActor,
      { plan_id: planId },
    );
    h.workbench.deviceApprovals.returnForRevision(firstActor, {
      plan_id: planId,
      expected_revision: prepared.view.plan.revision,
      reason: "recipient",
    });
    expect(challengeState(h, firstChallenge.challenge_id)?.state).toBe("invalidated");
    expect(challengeState(h, secondChallenge.challenge_id)?.state).toBe("invalidated");
  });

  it("已批准计划退回后旧批准不能再派发，连接器 0 次", async () => {
    const h = harness();
    connect(h);
    const prepared = preparePlan(h);
    const completion = pairDevice(h);
    const device = pairedDeviceActor(completion.device_id);
    const planId = prepared.view.plan.plan_id;

    const preview = h.workbench.deviceApprovals.requestApprovalChallenge(device, {
      plan_id: planId,
    });
    const approval = h.workbench.deviceApprovals.approveAction(device, {
      challenge_id: preview.challenge_id,
      expected_revision: preview.plan_revision,
      ...h.authenticator.signAssertion(
        h.authenticator.registerDevice(
          completion.device_id,
          completion.node_id,
          h.clock.now(),
        ),
        preview.challenge_digest,
      ),
    });
    const approved = planState(h, planId);
    if (approved === undefined) {
      throw new Error("missing approved plan");
    }

    const returned = h.workbench.deviceApprovals.returnForRevision(device, {
      plan_id: planId,
      expected_revision: approved.revision,
      reason: "timing",
    });
    await expect(
      h.actionCenter.actions.dispatch(device, {
        plan_id: planId,
        expected_revision: returned.revision,
        approval_id: approval.approval_id,
        nonce: prepared.approval_nonce,
      }),
    ).rejects.toMatchObject({ code: "precondition_failed" });
    expect(h.connector.sendCount).toBe(0);
  });

  it("已成功派发的计划不能退回，连接器仍只有原来一次调用", async () => {
    const h = harness();
    connect(h);
    const prepared = preparePlan(h);
    const completion = pairDevice(h);
    const device = pairedDeviceActor(completion.device_id);
    const planId = prepared.view.plan.plan_id;
    const preview = h.workbench.deviceApprovals.requestApprovalChallenge(device, {
      plan_id: planId,
    });
    const approval = h.workbench.deviceApprovals.approveAction(device, {
      challenge_id: preview.challenge_id,
      expected_revision: preview.plan_revision,
      ...h.authenticator.signAssertion(
        h.authenticator.registerDevice(
          completion.device_id,
          completion.node_id,
          h.clock.now(),
        ),
        preview.challenge_digest,
      ),
    });
    const approved = planState(h, planId);
    if (approved === undefined) {
      throw new Error("missing approved plan");
    }
    await h.workbench.deviceApprovals.dispatchApprovedPlan(device, {
      plan_id: planId,
      expected_revision: approved.revision,
      approval_id: approval.approval_id,
    });
    expect(h.connector.sendCount).toBe(1);

    const succeeded = planState(h, planId);
    if (succeeded === undefined) {
      throw new Error("missing succeeded plan");
    }
    expectCode(
      () =>
        h.workbench.deviceApprovals.returnForRevision(device, {
          plan_id: planId,
          expected_revision: succeeded.revision,
          reason: "content",
        }),
      "precondition_failed",
    );
    expect(h.connector.sendCount).toBe(1);
  });

  it("设备执行由 host 取用 nonce；另一设备或重复执行都零调用", async () => {
    const h = harness();
    connect(h);
    const prepared = preparePlan(h);
    const first = pairDevice(h, "node-owner");
    const second = pairDevice(h, "node-other");
    const owner = pairedDeviceActor(first.device_id);
    const other = pairedDeviceActor(second.device_id);
    const planId = prepared.view.plan.plan_id;

    const preview = h.workbench.deviceApprovals.requestApprovalChallenge(owner, {
      plan_id: planId,
    });
    const approval = h.workbench.deviceApprovals.approveAction(owner, {
      challenge_id: preview.challenge_id,
      expected_revision: preview.plan_revision,
      ...h.authenticator.signAssertion(
        h.authenticator.registerDevice(
          first.device_id,
          first.node_id,
          h.clock.now(),
        ),
        preview.challenge_digest,
      ),
    });
    const approved = planState(h, planId);
    if (approved === undefined) {
      throw new Error("missing approved plan");
    }
    const pending = h.workbench.deviceApprovals.listPending(owner);
    expect(pending.items[0]).toMatchObject({
      pending_kind: "dispatch",
      effect: "dispatch_separately",
    });

    await expect(
      h.workbench.deviceApprovals.dispatchApprovedPlan(other, {
        plan_id: planId,
        expected_revision: approved.revision,
        approval_id: approval.approval_id,
      }),
    ).rejects.toMatchObject({ code: "actor_mismatch" });
    expect(h.connector.sendCount).toBe(0);
    expect(h.workbench.deviceApprovals.listPending(other).items[0]).toMatchObject({
      pending_kind: "dispatch",
      effect: "none",
      needs_attention: true,
    });

    const outcome = await h.workbench.deviceApprovals.dispatchApprovedPlan(owner, {
      plan_id: planId,
      expected_revision: approved.revision,
      approval_id: approval.approval_id,
    });
    expect(outcome.receipt.execution_state).toBe("succeeded");
    expect(h.connector.sendCount).toBe(1);
    expect(JSON.stringify(outcome)).not.toContain(prepared.approval_nonce);

    await expect(
      h.workbench.deviceApprovals.dispatchApprovedPlan(owner, {
        plan_id: planId,
        expected_revision: outcome.plan.revision,
        approval_id: approval.approval_id,
      }),
    ).rejects.toMatchObject({ code: "action_already_dispatched" });
    expect(h.connector.sendCount).toBe(1);
  });

  it("revision 漂移与错误 actor 都不能退回", () => {
    const h = harness();
    connect(h);
    const prepared = preparePlan(h);
    const completion = pairDevice(h);
    const device = pairedDeviceActor(completion.device_id);
    const planId = prepared.view.plan.plan_id;

    expectCode(
      () =>
        h.workbench.deviceApprovals.returnForRevision(device, {
          plan_id: planId,
          expected_revision: prepared.view.plan.revision + 1,
          reason: "content",
        }),
      "revision_conflict",
    );
    expectCode(
      () =>
        h.workbench.deviceApprovals.returnForRevision(TEST_ACTOR, {
          plan_id: planId,
          expected_revision: prepared.view.plan.revision,
          reason: "content",
        }),
      "forbidden",
    );
    expect(planState(h, planId)?.execution_state).not.toBe("cancelled");
    expect(h.connector.sendCount).toBe(0);
  });

  it("退回原因必须是固定枚举，未知原因在写库前拒绝", () => {
    const h = harness();
    connect(h);
    const prepared = preparePlan(h);
    const completion = pairDevice(h);
    const device = pairedDeviceActor(completion.device_id);
    expectCode(
      () =>
        h.workbench.deviceApprovals.returnForRevision(device, {
          plan_id: prepared.view.plan.plan_id,
          expected_revision: prepared.view.plan.revision,
          reason: BODY_CANARY,
        }),
      "invalid_request",
    );
    expect(planState(h, prepared.view.plan.plan_id)?.execution_state).not.toBe("cancelled");
    expect(h.logLines.join("\n")).not.toContain(BODY_CANARY);
  });
});
