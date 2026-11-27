/**
 * R3 行动中心合成演示。
 *
 * 只用 fake 邮件连接器、fake 通知通道与临时私有库：
 * 合成收集项 → 事务 → 最终发信计划 → 一次批准 → 单次派发与核验。
 * 另跑一条超时计划，重启后确认 unknown 只被核对、不会被自动重发。
 * 输出仅含步骤、状态、计数与字节版本，不打印收件人、正文或附件名。
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DEFAULT_STORE_LIMITS,
  type LocalWorkbenchActor,
} from "../contracts/common.js";
import { isAppError } from "../contracts/errors.js";
import {
  createActionCenter,
  createServices,
  type ActionCenterServices,
} from "../application/services.js";
import {
  FAKE_EMAIL_MANIFEST,
  FakeEmailConnector,
} from "../adapters/fake/fakeEmailConnector.js";
import { ConnectorRegistry } from "../application/connectorRegistry.js";
import { FakeNotificationChannel } from "../adapters/fake/fakeNotificationChannel.js";
import { CryptoIdGenerator } from "../infrastructure/cryptoIds.js";
import { openPrivateDomainStore } from "../infrastructure/sqlite/domainStore.js";
import { SystemClock } from "../infrastructure/systemClock.js";
import { JsonLineSafeLogger } from "../ports/logger.js";

const ACTOR: LocalWorkbenchActor = {
  actor_id: "demo-local-workbench",
  surface: "local_workbench",
  verified: true,
};

const ACCOUNT_ID = "synthetic_demo";

function line(step: string, detail: string): void {
  process.stdout.write(`${step}: ${detail}\n`);
}

async function main(): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), "pi-personal-agent-action-demo-"));
  const logger = new JsonLineSafeLogger({
    sink: (value) => process.stdout.write(`${value}\n`),
  });
  const clock = new SystemClock();
  const ids = new CryptoIdGenerator();
  const connector = new FakeEmailConnector();
  const channel = new FakeNotificationChannel();

  let store = openPrivateDomainStore({ dataRoot: root, clock, logger });

  try {
    const deps = { store, clock, ids, logger, limits: DEFAULT_STORE_LIMITS };
    const baseServices = createServices(deps);
    let center: ActionCenterServices = createActionCenter({
      deps,
      connector,
      registry: new ConnectorRegistry([FAKE_EMAIL_MANIFEST]),
      channel,
      connectorTimeoutMs: 30,
    });

    center.accounts.connectSynthetic(ACTOR, {
      account_id: ACCOUNT_ID,
      subject: "alex@example.test",
      connector_id: "fake-email",
    });
    line("account", "active synthetic");

    const captured = baseServices.inbox.capturePrivate(ACTOR, {
      request_id: "demo-action-capture-1",
      content: [
        "合成演示：回复课程邮件",
        "kind: coursework",
        "due: 2026-11-20 09:00",
        "timezone: Asia/Shanghai",
        "next: 回复助教邮件",
        "project: 合成课程",
      ].join("\n"),
    });
    const triaged = baseServices.inbox.triage(ACTOR, {
      inbox_item_id: captured.inbox_item_id,
      expected_revision: captured.revision,
    });
    if (triaged.candidate === undefined) {
      throw new Error("demo candidate missing");
    }
    const commitment = baseServices.commitments.confirm(ACTOR, {
      commitment_id: triaged.candidate.commitment_id,
      expected_revision: triaged.candidate.revision,
    });
    line("commitment", commitment.state);

    const prepared = center.actions.prepare(ACTOR, {
      account_id: ACCOUNT_ID,
      commitment_id: commitment.commitment_id,
      expected_commitment_revision: commitment.revision,
      to: ["casey@example.test"],
      cc: ["dana@example.test"],
      bcc: ["erin@example.test"],
      subject: "合成回复：课程进度",
      body: "合成正文，不含真实个人信息。",
      thread_id: "thread-demo-1",
      in_reply_to: "<demo-1@example.test>",
      visibility: "private",
      attachments: [
        {
          file_name: "demo.txt",
          content_type: "text/plain",
          content: "synthetic attachment body",
        },
      ],
      expires_in_ms: 600_000,
    });
    const view = prepared.view;
    line(
      "preview",
      [
        `account=${view.plan.account_id}`,
        `to=${view.payload.to.length}`,
        `cc=${view.payload.cc.length}`,
        `bcc=${view.payload.bcc.length}`,
        `subject_chars=${view.payload.subject.length}`,
        `body_chars=${view.payload.body.length}`,
        `thread=present`,
        `attachments=${view.plan.attachments
          .map((entry) => `${entry.content_type}:${entry.byte_length}B`)
          .join(",")}`,
        `canonical=${view.plan.canonicalization_version}`,
      ].join(" "),
    );

    const approval = center.actions.approve(ACTOR, {
      plan_id: view.plan.plan_id,
      expected_revision: view.plan.revision,
      nonce: prepared.approval_nonce,
    });
    line("approve", approval.state);

    const outcome = await center.actions.dispatch(ACTOR, {
      plan_id: view.plan.plan_id,
      expected_revision: approval.plan_revision + 1,
      approval_id: approval.approval_id,
      nonce: prepared.approval_nonce,
    });
    line(
      "dispatch",
      `calls=${connector.sendCount} state=${outcome.plan.execution_state} verification=${outcome.receipt.verification}`,
    );

    const relayed = await center.notifications.relay(ACTOR, { limit: 10 });
    line(
      "notify",
      `delivered=${relayed.delivered} retry_wait=${relayed.retry_wait} calls=${connector.sendCount}`,
    );

    const safeStatus = center.actions.getSafeStatus({
      plan_id: view.plan.plan_id,
    });
    line(
      "safe_status",
      JSON.stringify({
        execution_state: safeStatus.execution_state,
        verification: safeStatus.verification,
        notification: safeStatus.notification,
        needs_attention: safeStatus.needs_attention,
      }),
    );

    // 故障与重启：第二条计划在调用阶段超时，落为 unknown。
    const failing = center.actions.prepare(ACTOR, {
      account_id: ACCOUNT_ID,
      to: ["casey@example.test"],
      subject: "合成回复：故障演示",
      body: "合成故障正文。",
      visibility: "private",
      expires_in_ms: 600_000,
    });
    const failingApproval = center.actions.approve(ACTOR, {
      plan_id: failing.view.plan.plan_id,
      expected_revision: failing.view.plan.revision,
      nonce: failing.approval_nonce,
    });
    connector.queueSend({ kind: "hang" });
    const unknownOutcome = await center.actions.dispatch(ACTOR, {
      plan_id: failing.view.plan.plan_id,
      expected_revision: failingApproval.plan_revision + 1,
      approval_id: failingApproval.approval_id,
      nonce: failing.approval_nonce,
    });
    line(
      "fault",
      `state=${unknownOutcome.plan.execution_state} code=${unknownOutcome.receipt.execution_code}`,
    );

    store.close();
    store = openPrivateDomainStore({ dataRoot: root, clock, logger });
    center = createActionCenter({
      deps: { store, clock, ids, logger, limits: DEFAULT_STORE_LIMITS },
      connector,
      registry: new ConnectorRegistry([FAKE_EMAIL_MANIFEST]),
      channel,
      connectorTimeoutMs: 30,
    });

    const recovery = center.actions.recoverPendingActions(ACTOR);
    line(
      "recover",
      `unknown_actions=${recovery.unknown_actions} retry_deliveries=${recovery.retry_deliveries} calls=${connector.sendCount}`,
    );

    connector.queueQuery({ kind: "not_found" });
    const reconciled = await center.actions.reconcile(ACTOR, {
      plan_id: unknownOutcome.plan.plan_id,
    });
    line(
      "reconcile",
      `state=${reconciled.execution_state} verification=${reconciled.verification} calls=${connector.sendCount}`,
    );
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
}

main().catch((error: unknown) => {
  const code = isAppError(error) ? error.code : "internal_error";
  process.stderr.write(`action_demo_failed: ${code}\n`);
  process.exitCode = 1;
});
