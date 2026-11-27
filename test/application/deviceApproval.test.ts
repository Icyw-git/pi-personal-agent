/**
 * R4-b L0：已配对手机的合成批准。
 *
 * 覆盖配对码单次/期限/尝试上限、挑战绑定、验签、一次批准与派发、
 * 冻结/吊销、重放、过期、载荷与 revision 漂移、伪造来源/节点/凭据、
 * 设备页面安全头与残余风险、附件单独确认、主机状态只报告。
 * 全程使用合成设备、fake passkey、fake 连接器与临时数据根。
 */

import { afterEach, describe, expect, it } from "vitest";
import type { ActionPlan } from "../../src/contracts/action.js";
import type {
  DeviceApprovalPreview,
  DevicePairingCompletion,
  SyntheticPasskeyAssertionInput,
} from "../../src/contracts/device.js";
import { PAIRING_CODE_TTL_MS } from "../../src/contracts/device.js";
import { DEFAULT_STORE_LIMITS } from "../../src/contracts/common.js";
import { AppError } from "../../src/contracts/errors.js";
import type { DeviceRegistration } from "../../src/contracts/entities.js";
import type { FeishuCommand, FeishuTarget } from "../../src/contracts/feishu.js";
import {
  makeApprovalChallengeId,
  makeDeviceId,
  makeObjectId,
  makePlanId,
} from "../../src/contracts/ids.js";
import type { PreparedAction } from "../../src/application/actionService.js";
import { pairedDeviceActor } from "../../src/application/support.js";
import {
  createHarness,
  TEST_UNLOCK_CODE,
  type Harness,
  type HarnessOptions,
} from "../support/harness.js";

const ACCOUNT_ID = "synthetic_primary";
const ACCOUNT_SUBJECT = "alex@example.test";
const SUBJECT_CANARY = "CANARY-R4B-SUBJECT-7c2b";
const BODY_CANARY = "CANARY-R4B-BODY-1e83";
const ATTACHMENT_CANARY = "CANARY-R4B-ATTACHMENT-9d47";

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

function connectAccount(h: Harness): void {
  h.actionCenter.accounts.connectSynthetic(h.actor, {
    account_id: ACCOUNT_ID,
    subject: ACCOUNT_SUBJECT,
    connector_id: "fake-email",
  });
}

function prepareEmail(h: Harness, subject = SUBJECT_CANARY): PreparedAction {
  return h.actionCenter.actions.prepare(h.actor, {
    account_id: ACCOUNT_ID,
    to: ["casey@example.test"],
    subject,
    body: BODY_CANARY,
    visibility: "private",
    attachments: [
      {
        file_name: `${ATTACHMENT_CANARY}.txt`,
        content_type: "text/plain",
        content: `${ATTACHMENT_CANARY} attachment body`,
      },
    ],
    expires_in_ms: 3_600_000,
  });
}

function beginPairing(h: Harness) {
  unlock(h);
  return h.workbench.workbench.beginDevicePairing(h.actor, {
    label: "合成手机",
  });
}

function pairDevice(
  h: Harness,
  nodeId = "node-alpha",
): DevicePairingCompletion {
  const ticket = beginPairing(h);
  return h.workbench.workbench.completeDevicePairing(h.actor, {
    pairing_id: ticket.pairing_id,
    code: ticket.pairing_code,
    node_id: nodeId,
  });
}

function credentialOf(h: Harness, completion: DevicePairingCompletion) {
  // 合成验证器确定性派生同一凭据；只用于设备侧签名。
  return h.authenticator.registerDevice(
    completion.device_id,
    completion.node_id,
    h.clock.now(),
  );
}

function assertionFor(
  h: Harness,
  completion: DevicePairingCompletion,
  challengeDigest: string,
  options: {
    readonly origin?: string | undefined;
    readonly node_id?: string | undefined;
    readonly user_verification?: boolean | undefined;
    readonly assertion_id?: string | undefined;
  } = {},
): SyntheticPasskeyAssertionInput {
  return h.authenticator.signAssertion(
    credentialOf(h, completion),
    challengeDigest,
    options,
  );
}

function approveInput(
  preview: DeviceApprovalPreview,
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

function currentPlan(h: Harness, planId: string): ActionPlan {
  const plan = h.store.read((tx) => tx.findActionPlan(makePlanId(planId)));
  if (plan === undefined) {
    throw new Error("missing action plan");
  }
  return plan;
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

describe("R4-b 合成配对", () => {
  it("错误配对码累计尝试，用尽后正确配对码也不再受理", () => {
    const h = harness();
    const ticket = beginPairing(h);

    for (let attempt = 0; attempt < ticket.max_attempts; attempt += 1) {
      expectCode(
        () =>
          h.workbench.workbench.completeDevicePairing(h.actor, {
            pairing_id: ticket.pairing_id,
            code: "WRONGCODE",
            node_id: "node-alpha",
          }),
        "pairing_invalid",
      );
    }

    expectCode(
      () =>
        h.workbench.workbench.completeDevicePairing(h.actor, {
          pairing_id: ticket.pairing_id,
          code: ticket.pairing_code,
          node_id: "node-alpha",
        }),
      "pairing_invalid",
    );
    const device = h.store.read((tx) =>
      tx.findDevice(makeDeviceId(ticket.device_id)),
    );
    expect(device?.state).toBe("pairing");
  });

  it("配对码过期后不能完成配对，设备仍不可用", () => {
    const h = harness();
    const ticket = beginPairing(h);
    h.clock.advanceMs(PAIRING_CODE_TTL_MS);

    expectCode(
      () =>
        h.workbench.workbench.completeDevicePairing(h.actor, {
          pairing_id: ticket.pairing_id,
          code: ticket.pairing_code,
          node_id: "node-alpha",
        }),
      "pairing_expired",
    );
    const device = h.store.read((tx) =>
      tx.findDevice(makeDeviceId(ticket.device_id)),
    );
    expect(device?.state).toBe("pairing");
  });

  it("已配对设备占用节点后，其他配对不能复用同一节点", () => {
    const h = harness();
    pairDevice(h, "node-alpha");
    const second = beginPairing(h);

    expectCode(
      () =>
        h.workbench.workbench.completeDevicePairing(h.actor, {
          pairing_id: second.pairing_id,
          code: second.pairing_code,
          node_id: "node-alpha",
        }),
      "precondition_failed",
    );
  });

  it("未完成配对的设备不能请求挑战或读取页面", () => {
    const h = harness();
    connectAccount(h);
    const prepared = prepareEmail(h);
    const ticket = beginPairing(h);
    const pendingActor = pairedDeviceActor(makeDeviceId(ticket.device_id));

    expectCode(
      () =>
        h.workbench.deviceApprovals.requestApprovalChallenge(pendingActor, {
          plan_id: prepared.view.plan.plan_id,
        }),
      "device_unpaired",
    );
    expectCode(
      () =>
        h.workbench.deviceApprovals.getActionPage(pendingActor, {
          plan_id: prepared.view.plan.plan_id,
        }),
      "device_unpaired",
    );
  });

  it("本机 actor 不能冒充设备调用设备接口", () => {
    const h = harness();
    connectAccount(h);
    const prepared = prepareEmail(h);

    expectCode(
      () =>
        h.workbench.deviceApprovals.requestApprovalChallenge(h.actor, {
          plan_id: prepared.view.plan.plan_id,
        }),
      "forbidden",
    );
    // actor 校验先于输入解析，避免向错误身份泄露契约细节。
    expectCode(
      () => h.workbench.deviceApprovals.approveAction(h.actor, {}),
      "forbidden",
    );
  });
});

describe("R4-b 挑战批准与设备派发", () => {
  it("正确设备完成一次批准并派发一次，页面与日志不泄露私密正文", async () => {
    const h = harness();
    connectAccount(h);
    const prepared = prepareEmail(h);
    const completion = pairDevice(h);
    const device = pairedDeviceActor(completion.device_id);
    const planId = prepared.view.plan.plan_id;

    const preview = h.workbench.deviceApprovals.requestApprovalChallenge(device, {
      plan_id: planId,
    });
    expect(preview.plan_revision).toBe(prepared.view.plan.revision);
    expect(preview.view.payload.body).toBe(BODY_CANARY);
    expect(preview.challenge_digest).toHaveLength(64);
    expect(preview.attachment_summaries).toHaveLength(1);

    const page = h.workbench.deviceApprovals.getActionPage(device, {
      plan_id: planId,
    });
    expect(page.status).toBe(200);
    expect(page.headers["Cache-Control"] ?? "").toContain("no-store");
    expect(page.headers["X-Content-Type-Options"]).toBe("nosniff");
    expect(page.body).toContain(SUBJECT_CANARY);
    expect(page.body).toContain(BODY_CANARY);
    expect(page.body).toContain("手机截屏");
    expect(page.body).not.toContain("<script");
    expect(page.body).not.toContain(prepared.approval_nonce);
    expect(page.body).not.toContain(`${ATTACHMENT_CANARY} attachment body`);

    const approval = h.workbench.deviceApprovals.approveAction(
      device,
      approveInput(
        preview,
        assertionFor(h, completion, preview.challenge_digest),
      ),
    );
    expect(approval.state).toBe("issued");
    expect(approval.approver.surface).toBe("paired_device");
    expect(approval.device_id).toBe(completion.device_id);
    expect(challengeState(h, preview.challenge_id)?.state).toBe("consumed");

    const approved = currentPlan(h, planId);
    expect(approved.execution_state).toBe("approved");

    const outcome = await h.actionCenter.actions.dispatch(device, {
      plan_id: planId,
      expected_revision: approved.revision,
      approval_id: approval.approval_id,
      nonce: prepared.approval_nonce,
    });
    expect(outcome.connector_called).toBe(true);
    expect(outcome.receipt.execution_state).toBe("succeeded");
    expect(h.connector.sendCount).toBe(1);

    const host = h.workbench.deviceApprovals.getHostStatus(device);
    expect(host.state).toBe("unknown");
    expect(host.host_modifications).toBe("none");
    expect(host.requires_unlock).toBe(true);

    const logs = h.logLines.join("\n");
    expect(logs).toContain("device.paired");
    expect(logs).toContain("device.challenge_issued");
    expect(logs).toContain("device.approved");
    for (const canary of [
      SUBJECT_CANARY,
      BODY_CANARY,
      ATTACHMENT_CANARY,
      prepared.approval_nonce,
      preview.challenge_digest,
    ]) {
      expect(logs).not.toContain(canary);
    }
  });

  it("reclaims elapsed challenges across reopen while preserving a live email approval and its references", async () => {
    const h = harness({
      limits: { ...DEFAULT_STORE_LIMITS, maxApprovalChallenges: 2 },
      approvalChallengeTtlMs: 1_000,
    });
    connectAccount(h);
    const prepared = prepareEmail(h);
    const waiting = prepareEmail(h, "Synthetic waiting plan");
    const extra = prepareEmail(h, "Synthetic extra plan");
    const completion = pairDevice(h);
    const device = pairedDeviceActor(completion.device_id);
    const live = h.workbench.deviceApprovals.requestApprovalChallenge(device, {
      plan_id: prepared.view.plan.plan_id,
    });
    const approval = h.workbench.deviceApprovals.approveAction(
      device,
      approveInput(live, assertionFor(h, completion, live.challenge_digest)),
    );
    const old = h.workbench.deviceApprovals.requestApprovalChallenge(device, {
      plan_id: waiting.view.plan.plan_id,
    });
    const oldChallenge = challengeState(h, old.challenge_id)!;
    expectCode(
      () => h.workbench.deviceApprovals.requestApprovalChallenge(device, {
        plan_id: extra.view.plan.plan_id,
      }),
      "capacity_exceeded",
    );

    h.clock.advanceMs(1_000);
    h.reopen();
    let newest = old;
    for (let round = 0; round < 3; round += 1) {
      newest = h.workbench.deviceApprovals.requestApprovalChallenge(device, {
        plan_id: round % 2 === 0 ? extra.view.plan.plan_id : waiting.view.plan.plan_id,
      });
      if (round < 2) h.clock.advanceMs(1_000);
    }
    expect(h.store.read((tx) => tx.countApprovalChallenges())).toBe(2);
    expect(challengeState(h, newest.challenge_id)?.state).toBe("issued");
    expectCode(
      () => h.workbench.deviceApprovals.approveAction(
        device,
        approveInput(old, assertionFor(h, completion, old.challenge_digest)),
      ),
      "precondition_failed",
    );
    const liveChallenge = challengeState(h, live.challenge_id)!;
    expect(liveChallenge.state).toBe("consumed");
    h.store.read((tx) => {
      expect(tx.getObject(liveChallenge.challenge_digest_ref).content).toBe(live.challenge_digest);
      expect(tx.getObject(approval.nonce_ref).content).toBe(prepared.approval_nonce);
      expect(tx.getObject(approval.challenge_binding_ref).content).toHaveLength(64);
      expect(tx.getObject(oldChallenge.nonce_ref).content).toBe(waiting.approval_nonce);
      expectCode(() => tx.getObject(oldChallenge.challenge_digest_ref), "precondition_failed");
    });
    const result = await h.workbench.deviceApprovals.dispatchApprovedPlan(device, {
      plan_id: prepared.view.plan.plan_id,
      expected_revision: currentPlan(h, prepared.view.plan.plan_id).revision,
      approval_id: approval.approval_id,
    });
    expect(result.connector_called).toBe(true);
    expect(h.connector.sendCount).toBe(1);
  });

  it("同一 assertion 重放与另一 assertion 复用挑战都被拒绝，0 次调用", () => {
    const h = harness();
    connectAccount(h);
    const prepared = prepareEmail(h);
    const completion = pairDevice(h);
    const device = pairedDeviceActor(completion.device_id);
    const planId = prepared.view.plan.plan_id;

    const preview = h.workbench.deviceApprovals.requestApprovalChallenge(device, {
      plan_id: planId,
    });
    const assertion = assertionFor(h, completion, preview.challenge_digest);
    h.workbench.deviceApprovals.approveAction(
      device,
      approveInput(preview, assertion),
    );

    expectCode(
      () =>
        h.workbench.deviceApprovals.approveAction(
          device,
          approveInput(preview, assertion),
        ),
      "assertion_replayed",
    );
    const another = assertionFor(h, completion, preview.challenge_digest);
    expectCode(
      () =>
        h.workbench.deviceApprovals.approveAction(
          device,
          approveInput(preview, another),
        ),
      "challenge_consumed",
    );
    expect(h.connector.sendCount).toBe(0);
  });

  it("挑战过期后不能批准，0 次调用", () => {
    const h = harness({ approvalChallengeTtlMs: 2_000 });
    connectAccount(h);
    const prepared = prepareEmail(h);
    const completion = pairDevice(h);
    const device = pairedDeviceActor(completion.device_id);
    const planId = prepared.view.plan.plan_id;

    const preview = h.workbench.deviceApprovals.requestApprovalChallenge(device, {
      plan_id: planId,
    });
    h.clock.advanceMs(2_000);

    expectCode(
      () =>
        h.workbench.deviceApprovals.approveAction(
          device,
          approveInput(
            preview,
            assertionFor(h, completion, preview.challenge_digest),
          ),
        ),
      "challenge_expired",
    );
    expect(h.connector.sendCount).toBe(0);
    expect(currentPlan(h, planId).execution_state).not.toBe("approved");
  });

  it("计划 revision 变化使旧挑战失效，0 次调用", () => {
    const h = harness();
    connectAccount(h);
    const prepared = prepareEmail(h);
    const completion = pairDevice(h);
    const device = pairedDeviceActor(completion.device_id);
    const planId = prepared.view.plan.plan_id;

    const preview = h.workbench.deviceApprovals.requestApprovalChallenge(device, {
      plan_id: planId,
    });

    // 即使设备签名仍基于旧摘要，也必须先按最新 revision 失败。
    h.store.transaction((tx) => {
      const plan = tx.findActionPlan(makePlanId(planId));
      if (plan === undefined) {
        throw new Error("missing plan");
      }
      tx.updateActionPlan(
        { ...plan, revision: plan.revision + 1, updated_at: h.clock.now() },
        plan.revision,
      );
    });
    expectCode(
      () =>
        h.workbench.deviceApprovals.approveAction(
          device,
          approveInput(
            preview,
            assertionFor(h, completion, preview.challenge_digest),
          ),
        ),
      "revision_conflict",
    );
    expect(h.connector.sendCount).toBe(0);
  });

  it("载荷摘要漂移使挑战失效，0 次调用", () => {
    const h = harness();
    connectAccount(h);
    const prepared = prepareEmail(h);
    const completion = pairDevice(h);
    const device = pairedDeviceActor(completion.device_id);
    const planId = prepared.view.plan.plan_id;

    const preview = h.workbench.deviceApprovals.requestApprovalChallenge(device, {
      plan_id: planId,
    });

    // 保持 revision 不变，替换计划指向的摘要对象。
    h.store.transaction((tx) => {
      const plan = tx.findActionPlan(makePlanId(planId));
      if (plan === undefined) {
        throw new Error("missing plan");
      }
      const digestRef = tx.insertObject(
        {
          object_id: makeObjectId(
            `object_099${String(h.ids.next("object")).slice(-3)}`,
          ),
          object_kind: "action_digest",
          sensitivity: "derived-restricted",
          generation: 1,
          content: "f".repeat(64),
        },
        h.clock.now(),
      ).ref;
      tx.updateActionPlan({ ...plan, payload_digest_ref: digestRef }, plan.revision);
    });
    expectCode(
      () =>
        h.workbench.deviceApprovals.approveAction(
          device,
          approveInput(
            preview,
            assertionFor(h, completion, preview.challenge_digest),
          ),
        ),
      "challenge_invalidated",
    );
    expect(h.connector.sendCount).toBe(0);
  });

  it("伪造来源、节点、凭据或缺少用户验证都被拒绝", () => {
    const h = harness();
    connectAccount(h);
    const prepared = prepareEmail(h);
    const completion = pairDevice(h);
    const device = pairedDeviceActor(completion.device_id);
    const planId = prepared.view.plan.plan_id;

    const preview = h.workbench.deviceApprovals.requestApprovalChallenge(device, {
      plan_id: planId,
    });

    expectCode(
      () =>
        h.workbench.deviceApprovals.approveAction(
          device,
          approveInput(
            preview,
            assertionFor(h, completion, preview.challenge_digest, {
              origin: "https://attacker.example",
            }),
          ),
        ),
      "origin_mismatch",
    );
    expectCode(
      () =>
        h.workbench.deviceApprovals.approveAction(
          device,
          approveInput(
            preview,
            assertionFor(h, completion, preview.challenge_digest, {
              node_id: "node-forged",
            }),
          ),
        ),
      "node_mismatch",
    );
    expectCode(
      () =>
        h.workbench.deviceApprovals.approveAction(
          device,
          approveInput(preview, {
            ...assertionFor(h, completion, preview.challenge_digest),
            credential_id: "credential_forged",
          }),
        ),
      "assertion_invalid",
    );
    expectCode(
      () =>
        h.workbench.deviceApprovals.approveAction(
          device,
          approveInput(
            preview,
            assertionFor(h, completion, preview.challenge_digest, {
              user_verification: false,
            }),
          ),
        ),
      "assertion_invalid",
    );

    const assertion = assertionFor(h, completion, preview.challenge_digest);
    // 确定性改写最后一个十六进制字符，避免偶然与原签名相同。
    const tampered =
      assertion.signature.endsWith("0")
        ? `${assertion.signature.slice(0, -1)}1`
        : `${assertion.signature.slice(0, -1)}0`;
    expectCode(
      () =>
        h.workbench.deviceApprovals.approveAction(
          device,
          approveInput(preview, {
            ...assertion,
            signature: tampered,
          }),
        ),
      "assertion_invalid",
    );
    expect(h.connector.sendCount).toBe(0);
    expect(challengeState(h, preview.challenge_id)?.state).toBe("issued");
  });

  it("另一台设备不能消费本设备挑战", () => {
    const h = harness();
    connectAccount(h);
    const prepared = prepareEmail(h);
    const first = pairDevice(h, "node-alpha");
    const second = pairDevice(h, "node-beta");
    const firstActor = pairedDeviceActor(first.device_id);
    const secondActor = pairedDeviceActor(second.device_id);

    const preview = h.workbench.deviceApprovals.requestApprovalChallenge(
      firstActor,
      { plan_id: prepared.view.plan.plan_id },
    );
    expectCode(
      () =>
        h.workbench.deviceApprovals.approveAction(
          secondActor,
          approveInput(
            preview,
            assertionFor(h, second, preview.challenge_digest),
          ),
        ),
      "actor_mismatch",
    );
    expect(challengeState(h, preview.challenge_id)?.state).toBe("issued");
  });

  it("冻结/吊销后不能请求或消费挑战，并立即失效未用挑战", async () => {
    const h = harness();
    connectAccount(h);
    const prepared = prepareEmail(h);
    const completion = pairDevice(h);
    const device = pairedDeviceActor(completion.device_id);
    const planId = prepared.view.plan.plan_id;

    const preview = h.workbench.deviceApprovals.requestApprovalChallenge(device, {
      plan_id: planId,
    });
    expect(
      sendCommand(h, "msg-r4b-freeze", "device.freeze", {
        kind: "device",
        id: completion.device_id,
        expected_revision: completion.revision,
      }).disposition,
    ).toBe("applied");
    expect(challengeState(h, preview.challenge_id)?.state).toBe("invalidated");

    expectCode(
      () =>
        h.workbench.deviceApprovals.approveAction(
          device,
          approveInput(
            preview,
            assertionFor(h, completion, preview.challenge_digest),
          ),
        ),
      "device_frozen",
    );
    expectCode(
      () =>
        h.workbench.deviceApprovals.requestApprovalChallenge(device, {
          plan_id: planId,
        }),
      "device_frozen",
    );

    const frozen = h.store.read((tx) => tx.findDevice(completion.device_id));
    if (frozen === undefined) {
      throw new Error("missing device");
    }
    expect(
      sendCommand(h, "msg-r4b-revoke", "device.revoke", {
        kind: "device",
        id: completion.device_id,
        expected_revision: frozen.revision,
      }).disposition,
    ).toBe("applied");
    expectCode(
      () =>
        h.workbench.deviceApprovals.getActionPage(device, { plan_id: planId }),
      "device_revoked",
    );
    expect(h.connector.sendCount).toBe(0);
  });

  it("批准后派发前设备被冻结时，连接器调用 0 次", async () => {
    const h = harness();
    connectAccount(h);
    const prepared = prepareEmail(h);
    const completion = pairDevice(h);
    const device = pairedDeviceActor(completion.device_id);
    const planId = prepared.view.plan.plan_id;

    const preview = h.workbench.deviceApprovals.requestApprovalChallenge(device, {
      plan_id: planId,
    });
    const approval = h.workbench.deviceApprovals.approveAction(
      device,
      approveInput(
        preview,
        assertionFor(h, completion, preview.challenge_digest),
      ),
    );
    const approved = currentPlan(h, planId);

    const paired = h.store.read((tx) => tx.findDevice(completion.device_id));
    if (paired === undefined) {
      throw new Error("missing device");
    }
    expect(
      sendCommand(h, "msg-r4b-freeze-late", "device.freeze", {
        kind: "device",
        id: completion.device_id,
        expected_revision: paired.revision,
      }).disposition,
    ).toBe("applied");

    await expectAsyncCode(
      () =>
        h.actionCenter.actions.dispatch(device, {
          plan_id: planId,
          expected_revision: approved.revision,
          approval_id: approval.approval_id,
          nonce: prepared.approval_nonce,
        }),
      "device_frozen",
    );
    expect(h.connector.sendCount).toBe(0);
  });

  it("本机工作台不能代派手机批准的计划，0 次调用", async () => {
    const h = harness();
    connectAccount(h);
    const prepared = prepareEmail(h);
    const completion = pairDevice(h);
    const device = pairedDeviceActor(completion.device_id);
    const planId = prepared.view.plan.plan_id;

    const preview = h.workbench.deviceApprovals.requestApprovalChallenge(device, {
      plan_id: planId,
    });
    const approval = h.workbench.deviceApprovals.approveAction(
      device,
      approveInput(
        preview,
        assertionFor(h, completion, preview.challenge_digest),
      ),
    );
    const approved = currentPlan(h, planId);

    await expectAsyncCode(
      () =>
        h.actionCenter.actions.dispatch(h.actor, {
          plan_id: planId,
          expected_revision: approved.revision,
          approval_id: approval.approval_id,
          nonce: prepared.approval_nonce,
        }),
      "actor_mismatch",
    );
    expect(h.connector.sendCount).toBe(0);
  });

  it("附件下载必须显式确认，确认后返回一致字节", () => {
    const h = harness();
    connectAccount(h);
    const prepared = prepareEmail(h);
    const completion = pairDevice(h);
    const device = pairedDeviceActor(completion.device_id);
    const planId = prepared.view.plan.plan_id;
    const attachmentId = prepared.view.plan.attachments[0]?.attachment_id;
    if (attachmentId === undefined) {
      throw new Error("missing attachment");
    }

    expectCode(
      () =>
        h.workbench.deviceApprovals.downloadAttachment(device, {
          plan_id: planId,
          attachment_id: attachmentId,
          confirm: false,
        }),
      "consent_missing",
    );
    const download = h.workbench.deviceApprovals.downloadAttachment(device, {
      plan_id: planId,
      attachment_id: attachmentId,
      confirm: true,
    });
    expect(download.content).toContain(ATTACHMENT_CANARY);
    expect(download.byte_length).toBe(
      Buffer.byteLength(download.content, "utf8"),
    );
    expect(h.connector.sendCount).toBe(0);
  });

  it("主机离线只报告离线，不声明任何主机修改", () => {
    const h = harness({ hostReachability: () => "offline" });
    const completion = pairDevice(h);
    const device = pairedDeviceActor(completion.device_id);

    const status = h.workbench.deviceApprovals.getHostStatus(device);
    expect(status.state).toBe("offline");
    expect(status.host_modifications).toBe("none");
    expect(status.requires_unlock).toBe(true);
  });

  it("已登记但无凭据的设备不能作为配对设备使用", () => {
    const h = harness();
    connectAccount(h);
    const prepared = prepareEmail(h);
    unlock(h);
    const registered: DeviceRegistration = h.workbench.workbench.registerDevice(
      h.actor,
      { label: "仅登记设备" },
    );
    const actor = pairedDeviceActor(registered.device_id);

    expectCode(
      () =>
        h.workbench.deviceApprovals.requestApprovalChallenge(actor, {
          plan_id: prepared.view.plan.plan_id,
        }),
      "device_key_missing",
    );
  });
});
