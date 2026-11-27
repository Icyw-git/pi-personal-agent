/**
 * R4-a 本机工作台 + 飞书模拟器合成演示。
 *
 * 全程使用临时私有库、合成账户、fake 连接器与飞书模拟通道。
 * 输出只含步骤、状态、计数、字节长度与安全引用；不打印私密正文、
 * 收件人、主题、附件名、nonce 或任何通知卡片全文。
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
import {
  createActionCenter,
  createServices,
  createWorkbenchServices,
} from "../application/services.js";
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

async function main(): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), "pi-personal-agent-workbench-demo-"));
  const logger = new JsonLineSafeLogger({
    sink: (value) => process.stdout.write(`${value}\n`),
  });
  const clock = new SystemClock();
  const ids = new CryptoIdGenerator();
  const connector = new FakeEmailConnector();
  const channel = new FeishuSimulatorChannel();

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
    const { workbench, feishu } = createWorkbenchServices({
      deps,
      services,
      actionCenter: center,
      scheduler: new SchedulerService({
        deps,
        inbox: services.inbox,
        profiles: [],
      }),
      unlockCode: UNLOCK_CODE,
      passkeyAuthenticator: new FakePasskeyAuthenticator({
        rootKey: "demo-passkey-root",
      }),
    });

    center.accounts.connectSynthetic(ACTOR, {
      account_id: ACCOUNT_ID,
      subject: "alex@example.test",
      connector_id: "fake-email",
    });
    const captured = services.inbox.capturePrivate(ACTOR, {
      request_id: "demo-workbench-capture-1",
      content: [
        "合成演示：准备课程汇报",
        "kind: coursework",
        "due: 2026-11-20 09:00",
        "timezone: Asia/Shanghai",
        "next: 整理大纲",
      ].join("\n"),
    });
    const triaged = services.inbox.triage(ACTOR, {
      inbox_item_id: captured.inbox_item_id,
      expected_revision: captured.revision,
    });
    if (triaged.candidate === undefined) {
      throw new Error("demo candidate missing");
    }
    services.commitments.confirm(ACTOR, {
      commitment_id: triaged.candidate.commitment_id,
      expected_revision: triaged.candidate.revision,
    });
    services.facts.propose(ACTOR, {
      kind: "preference",
      value: "偏好上午处理课程事务",
      source_trust: "inferred",
      source_revision: 1,
      generation: 1,
      source: { source_id: "demo-model", source_kind: "model_inferred" },
    });
    line("seed", "inbox=1 commitment=confirmed fact=candidate");

    const prepared = center.actions.prepare(ACTOR, {
      account_id: ACCOUNT_ID,
      to: ["casey@example.test"],
      subject: "合成汇报材料",
      body: "合成正文，不含真实个人信息。",
      visibility: "private",
      expires_in_ms: 600_000,
    });

    const lockedPage = workbench.getPage(ACTOR);
    line("locked_page", `status=${lockedPage.status} bytes=${lockedPage.body.length}`);
    try {
      workbench.getSnapshot(ACTOR);
      line("locked_snapshot", "unexpected-success");
    } catch (error) {
      line(
        "locked_snapshot",
        `denied=${isAppError(error) ? error.code : "internal_error"}`,
      );
    }

    workbench.openSession(ACTOR, { code: UNLOCK_CODE });
    const snapshot = workbench.getSnapshot(ACTOR);
    line(
      "snapshot",
      [
        `inbox=${snapshot.counts.inbox_items}`,
        `commitments=${snapshot.counts.commitments}`,
        `facts=${snapshot.counts.facts}`,
        `actions=${snapshot.counts.action_plans}`,
        `activity=${snapshot.counts.activity_rows}`,
      ].join(" "),
    );
    const page = workbench.getPage(ACTOR);
    line(
      "page",
      `status=${page.status} bytes=${page.body.length} cache=${page.headers["Cache-Control"] ?? ""}`,
    );

    const preview = workbench.getActionPreview(ACTOR, {
      plan_id: prepared.view.plan.plan_id,
    });
    line(
      "preview",
      [
        `recipients=${preview.view.payload.to.length}`,
        `subject_chars=${preview.view.payload.subject.length}`,
        `body_chars=${preview.view.payload.body.length}`,
        `nonce_len=${preview.approval_nonce.length}`,
      ].join(" "),
    );
    const approval = workbench.approveAction(ACTOR, {
      plan_id: prepared.view.plan.plan_id,
      expected_revision: prepared.view.plan.revision,
      nonce: preview.approval_nonce,
    });
    const approved = workbench.getActionPreview(ACTOR, {
      plan_id: prepared.view.plan.plan_id,
    });
    const outcome = await workbench.dispatchAction(ACTOR, {
      plan_id: approved.view.plan.plan_id,
      expected_revision: approved.view.plan.revision,
      approval_id: approval.approval_id,
      nonce: preview.approval_nonce,
    });
    line(
      "dispatch",
      `calls=${connector.sendCount} state=${outcome.plan.execution_state} verification=${outcome.receipt.verification}`,
    );

    const relayed = await center.notifications.relay(ACTOR, { limit: 10 });
    const card = channel.cards[0];
    line(
      "notify",
      [
        `delivered=${relayed.delivered}`,
        `cards=${channel.cards.length}`,
        `needs_attention=${card?.needs_attention === true}`,
        `actions=${card?.available_actions.join(",") ?? ""}`,
        `deep_link=${card?.deep_link === undefined ? "none" : "pi-workbench"}`,
      ].join(" "),
    );

    const textReceipt = feishu.handleInbound(CONTROL_ACTOR, {
      message_id: "demo-feishu-text-1",
      kind: "text",
      text: "合成自由文本，演示只回安全提示。",
    });
    const duplicate = feishu.handleInbound(CONTROL_ACTOR, {
      message_id: "demo-feishu-text-1",
      kind: "text",
      text: "合成自由文本，演示只回安全提示。",
    });
    line(
      "feishu_text",
      `disposition=${textReceipt.disposition} duplicate=${duplicate.duplicate}`,
    );

    const approveCard = feishu.handleInbound(CONTROL_ACTOR, {
      message_id: "demo-feishu-card-approve-1",
      kind: "card_action",
      button_action: "action.approve",
      target: { kind: "action_plan", id: prepared.view.plan.plan_id },
    });
    const elevation = feishu.handleInbound(CONTROL_ACTOR, {
      message_id: "demo-feishu-resume-1",
      kind: "command",
      command: "account.resume",
      target: { kind: "account", id: ACCOUNT_ID },
    });
    line(
      "feishu_rejects",
      `card=${approveCard.safe_code ?? ""} elevation=${elevation.safe_code ?? ""}`,
    );

    workbench.openSession(ACTOR, { code: UNLOCK_CODE });
    const device = workbench.registerDevice(ACTOR, { label: "合成手机" });
    const policy = workbench.registerAutomation(ACTOR, {
      template_id: "weekday_digest",
      account_ids: [ACCOUNT_ID],
    });
    const freeze = feishu.handleInbound(CONTROL_ACTOR, {
      message_id: "demo-feishu-freeze-1",
      kind: "command",
      command: "device.freeze",
      target: { kind: "device", id: device.device_id, expected_revision: 1 },
    });
    const pause = feishu.handleInbound(CONTROL_ACTOR, {
      message_id: "demo-feishu-automation-1",
      kind: "command",
      command: "automation.pause",
      target: { kind: "automation", id: policy.policy_id, expected_revision: 1 },
    });
    line(
      "control_downgrade",
      `device=${freeze.disposition} automation=${pause.disposition}`,
    );

    const linkStatus = feishu.getDeepLinkStatus(CONTROL_ACTOR, {
      link_ref: prepared.view.plan.safe_ref,
    });
    line(
      "deep_link",
      `state=${linkStatus.state} requires_unlock=${linkStatus.requires_unlock}`,
    );

    workbench.lockSession(ACTOR);
    const relocked = workbench.getPage(ACTOR);
    line("lock", `status=${relocked.status}`);
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
}

main().catch((error: unknown) => {
  const code = isAppError(error) ? error.code : "internal_error";
  process.stderr.write(`workbench_demo_failed: ${code}\n`);
  process.exitCode = 1;
});
