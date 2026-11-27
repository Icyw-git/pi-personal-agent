/**
 * R4-b 已配对手机合成演示。
 *
 * 全程使用临时私有库、合成账户、fake passkey、fake 连接器与飞书模拟通道。
 * 输出只含步骤、状态、计数与长度；不打印配对码、nonce、挑战摘要、
 * 私密正文、收件人、主题或附件内容。
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DEFAULT_STORE_LIMITS,
  type ControlPlaneActor,
  type LocalWorkbenchActor,
} from "../contracts/common.js";
import { isAppError } from "../contracts/errors.js";
import { PAIRED_DEVICE_ORIGIN } from "../contracts/device.js";
import { makePlanId } from "../contracts/ids.js";
import {
  createActionCenter,
  createServices,
  createWorkbenchServices,
} from "../application/services.js";
import { pairedDeviceActor } from "../application/support.js";
import {
  FAKE_EMAIL_MANIFEST,
  FakeEmailConnector,
} from "../adapters/fake/fakeEmailConnector.js";
import { ConnectorRegistry } from "../application/connectorRegistry.js";
import { FakePasskeyAuthenticator } from "../adapters/fake/fakePasskeyAuthenticator.js";
import { FeishuSimulatorChannel } from "../adapters/fake/feishuSimulatorChannel.js";
import { SchedulerService } from "../application/schedulerService.js";
import { CryptoIdGenerator } from "../infrastructure/cryptoIds.js";
import { openPrivateDomainStore } from "../infrastructure/sqlite/domainStore.js";
import { SystemClock } from "../infrastructure/systemClock.js";
import { JsonLineSafeLogger } from "../ports/logger.js";

const ACTOR: LocalWorkbenchActor = {
  actor_id: "demo-local-workbench",
  surface: "local_workbench",
  verified: true,
};

const CONTROL_ACTOR: ControlPlaneActor = {
  actor_id: "demo-feishu-control",
  surface: "control_plane",
  verified: true,
  channel: "feishu_simulator",
};

const ACCOUNT_ID = "synthetic_demo";
const UNLOCK_CODE = "demo-local-unlock-code";

function line(step: string, detail: string): void {
  process.stdout.write(`${step}: ${detail}\n`);
}

function deniedCode(action: () => unknown): string {
  try {
    action();
    return "unexpected-success";
  } catch (error) {
    return isAppError(error) ? error.code : "internal_error";
  }
}

async function main(): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), "pi-personal-agent-mobile-demo-"));
  const logger = new JsonLineSafeLogger({
    sink: (value) => process.stdout.write(`${value}\n`),
  });
  const clock = new SystemClock();
  const ids = new CryptoIdGenerator();
  const connector = new FakeEmailConnector();
  const channel = new FeishuSimulatorChannel();
  const authenticator = new FakePasskeyAuthenticator({
    rootKey: "demo-mobile-passkey-root",
  });

  const store = openPrivateDomainStore({ dataRoot: root, clock, logger });
  try {
    const deps = { store, clock, ids, logger, limits: DEFAULT_STORE_LIMITS };
    const services = createServices(deps);
    const center = createActionCenter({
      deps,
      connector,
      registry: new ConnectorRegistry([FAKE_EMAIL_MANIFEST]),
      channel,
    });
    const { workbench, feishu, deviceApprovals } = createWorkbenchServices({
      deps,
      services,
      actionCenter: center,
      scheduler: new SchedulerService({
        deps,
        inbox: services.inbox,
        profiles: [],
      }),
      unlockCode: UNLOCK_CODE,
      passkeyAuthenticator: authenticator,
      hostReachability: () => "offline",
    });

    center.accounts.connectSynthetic(ACTOR, {
      account_id: ACCOUNT_ID,
      subject: "alex@example.test",
      connector_id: "fake-email",
    });
    const prepared = center.actions.prepare(ACTOR, {
      account_id: ACCOUNT_ID,
      to: ["casey@example.test"],
      subject: "合成汇报材料",
      body: "合成正文，不含真实个人信息。",
      visibility: "private",
      attachments: [
        {
          file_name: "synthetic-report.txt",
          content_type: "text/plain",
          content: "合成附件字节，不含真实个人信息。",
        },
      ],
      expires_in_ms: 600_000,
    });

    workbench.openSession(ACTOR, { code: UNLOCK_CODE });
    const ticket = workbench.beginDevicePairing(ACTOR, { label: "合成手机" });
    line(
      "pairing_ticket",
      `code_chars=${ticket.pairing_code.length} attempts=${ticket.max_attempts}`,
    );
    const completion = workbench.completeDevicePairing(ACTOR, {
      pairing_id: ticket.pairing_id,
      code: ticket.pairing_code,
      node_id: "demo-node-alpha",
    });
    line(
      "paired",
      `device=${completion.device_id} revision=${completion.revision} origin=${completion.origin === PAIRED_DEVICE_ORIGIN}`,
    );

    const device = pairedDeviceActor(completion.device_id);
    const deviceCredential = authenticator.registerDevice(
      completion.device_id,
      completion.node_id,
      clock.now(),
    );

    const preview = deviceApprovals.requestApprovalChallenge(device, {
      plan_id: prepared.view.plan.plan_id,
    });
    line(
      "challenge",
      [
        `plan_revision=${preview.plan_revision}`,
        `digest_chars=${preview.challenge_digest.length}`,
        `attachments=${preview.attachment_summaries.length}`,
      ].join(" "),
    );

    const page = deviceApprovals.getActionPage(device, {
      plan_id: prepared.view.plan.plan_id,
    });
    line(
      "device_page",
      `status=${page.status} bytes=${page.body.length} cache=${page.headers["Cache-Control"] ?? ""} risks=${page.body.includes("手机截屏")} effect=${page.body.includes("仅批准此版本")}`,
    );

    const pending = deviceApprovals.listPending(device);
    line(
      "pending",
      `items=${pending.items.length} approval=${pending.counts.approval} effect=${pending.items[0]?.effect ?? "none"} host=${pending.host.state}`,
    );
    const reused = deviceApprovals.requestApprovalChallenge(device, {
      plan_id: prepared.view.plan.plan_id,
    });
    line(
      "challenge_reuse",
      `same=${reused.challenge_id === preview.challenge_id} digest_same=${reused.challenge_digest === preview.challenge_digest}`,
    );
    const jsonPreview = deviceApprovals.getPlanPreview(device, {
      plan_id: prepared.view.plan.plan_id,
    });
    line(
      "plan_preview",
      `effect=${jsonPreview.effect} separate=${jsonPreview.dispatch_requires_separate_request} body_chars=${jsonPreview.view.payload.body.length}`,
    );

    const assertion = authenticator.signAssertion(
      deviceCredential,
      preview.challenge_digest,
    );
    const approval = deviceApprovals.approveAction(device, {
      challenge_id: preview.challenge_id,
      expected_revision: preview.plan_revision,
      ...assertion,
    });
    line(
      "approved",
      `surface=${approval.approver.surface} device_bound=${approval.device_id === completion.device_id}`,
    );

    const replay = deniedCode(() =>
      deviceApprovals.approveAction(device, {
        challenge_id: preview.challenge_id,
        expected_revision: preview.plan_revision,
        ...assertion,
      }),
    );
    line("replay", `denied=${replay}`);

    const approvedPlan = store.read((tx) => {
      const plan = tx.findActionPlan(makePlanId(prepared.view.plan.plan_id));
      if (plan === undefined) {
        throw new Error("demo plan missing");
      }
      return plan;
    });
    const outcome = await deviceApprovals.dispatchApprovedPlan(device, {
      plan_id: approvedPlan.plan_id,
      expected_revision: approvedPlan.revision,
      approval_id: approval.approval_id,
    });
    line(
      "dispatch",
      `calls=${connector.sendCount} state=${outcome.plan.execution_state} verification=${outcome.receipt.verification}`,
    );

    const attachmentId = prepared.view.plan.attachments[0]?.attachment_id;
    if (attachmentId === undefined) {
      throw new Error("demo attachment missing");
    }
    line(
      "attachment_confirm",
      `denied=${deniedCode(() =>
        deviceApprovals.downloadAttachment(device, {
          plan_id: prepared.view.plan.plan_id,
          attachment_id: attachmentId,
          confirm: false,
        }),
      )}`,
    );
    const download = deviceApprovals.downloadAttachment(device, {
      plan_id: prepared.view.plan.plan_id,
      attachment_id: attachmentId,
      confirm: true,
    });
    line(
      "attachment",
      `bytes=${download.byte_length} digest_chars=${download.content_digest.length}`,
    );

    const host = deviceApprovals.getHostStatus(device);
    line(
      "host",
      `state=${host.state} requires_unlock=${host.requires_unlock} modifications=${host.host_modifications}`,
    );

    // 退回修改：作废未派发计划并失效挑战，不产生远端效果。
    const third = center.actions.prepare(ACTOR, {
      account_id: ACCOUNT_ID,
      to: ["casey@example.test"],
      subject: "合成第三封（待修改）",
      body: "合成正文三，不含真实个人信息。",
      visibility: "private",
      expires_in_ms: 600_000,
    });
    deviceApprovals.requestApprovalChallenge(device, {
      plan_id: third.view.plan.plan_id,
    });
    const callsBeforeReturn = connector.sendCount;
    const returned = deviceApprovals.returnForRevision(device, {
      plan_id: third.view.plan.plan_id,
      expected_revision: third.view.plan.revision,
      reason: "content",
    });
    line(
      "return_for_revision",
      `state=${returned.state} reason=${returned.reason} calls_delta=${connector.sendCount - callsBeforeReturn} effects=${returned.remote_effects}`,
    );

    const second = center.actions.prepare(ACTOR, {
      account_id: ACCOUNT_ID,
      to: ["casey@example.test"],
      subject: "合成第二封",
      body: "合成正文二，不含真实个人信息。",
      visibility: "private",
      expires_in_ms: 600_000,
    });
    const secondPreview = deviceApprovals.requestApprovalChallenge(device, {
      plan_id: second.view.plan.plan_id,
    });
    const currentDevice = store.read((tx) =>
      tx.findDevice(completion.device_id),
    );
    if (currentDevice === undefined) {
      throw new Error("demo device missing");
    }
    const freeze = feishu.handleInbound(CONTROL_ACTOR, {
      message_id: "demo-mobile-freeze-1",
      kind: "command",
      command: "device.freeze",
      target: {
        kind: "device",
        id: completion.device_id,
        expected_revision: currentDevice.revision,
      },
    });
    const frozenApproval = deniedCode(() =>
      deviceApprovals.approveAction(device, {
        challenge_id: secondPreview.challenge_id,
        expected_revision: secondPreview.plan_revision,
        ...authenticator.signAssertion(
          deviceCredential,
          secondPreview.challenge_digest,
        ),
      }),
    );
    line(
      "freeze",
      `disposition=${freeze.disposition} approval_denied=${frozenApproval} calls=${connector.sendCount}`,
    );

    workbench.lockSession(ACTOR);
    line("lock", `state=${workbench.getSessionStatus().state}`);
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
}

main().catch((error: unknown) => {
  const code = isAppError(error) ? error.code : "internal_error";
  process.stderr.write(`mobile_demo_failed: ${code}\n`);
  process.exitCode = 1;
});
