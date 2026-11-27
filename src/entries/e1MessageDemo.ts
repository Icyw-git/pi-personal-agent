/**
 * NEXT-11 L0 演示：合成入站受理，以及一条单独批准的纯文本回复。
 *
 * 只使用临时私有库、合成消息源与内存连接器。输出只含计数、状态与
 * 布尔值，不打印正文、会话标识或对象标识。
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_STORE_LIMITS, type LocalWorkbenchActor } from "../contracts/common.js";
import type { ObservationPollSummary } from "../contracts/observation.js";
import { ConnectorRegistry } from "../application/connectorRegistry.js";
import { createMessageActionCenter } from "../application/messageServices.js";
import { FAKE_MESSAGE_REPLY_MANIFEST, FakeMessageConnector } from "../adapters/fake/fakeMessageConnector.js";
import { FakeNotificationChannel } from "../adapters/fake/fakeNotificationChannel.js";
import {
  createObservationIngestService,
  createObservationPollingService,
} from "../application/services.js";
import {
  FAKE_MESSAGE_INBOUND_MANIFEST,
  FakeMessageInboundSource,
  fakeMessageInboundBinding,
} from "../adapters/fake/fakeMessageInboundSource.js";
import { CryptoIdGenerator } from "../infrastructure/cryptoIds.js";
import { openPrivateDomainStore } from "../infrastructure/sqlite/domainStore.js";
import { SystemClock } from "../infrastructure/systemClock.js";
import { JsonLineSafeLogger } from "../ports/logger.js";

const BINDING = fakeMessageInboundBinding({
  binding_id: "binding_demo_message",
  scope_id: "synthetic_message_account",
});

const ACTOR: LocalWorkbenchActor = {
  actor_id: "demo-e1-message", surface: "local_workbench", verified: true,
};

const SEED = [
  {
    message_id: "synthetic_message_0001",
    conversation_id: "synthetic_conversation_a",
    conversation_revision: 1,
    received_at: "2026-11-16T00:00:00.000Z",
    body: "合成消息一：第一版内容。",
  },
  {
    message_id: "synthetic_message_0002",
    conversation_id: "synthetic_conversation_a",
    conversation_revision: 2,
    received_at: "2026-11-16T00:01:00.000Z",
    body: "合成消息二：同一会话的更新内容。",
  },
  {
    message_id: "synthetic_message_0003",
    conversation_id: "synthetic_conversation_b",
    conversation_revision: 1,
    received_at: "2026-11-16T00:02:00.000Z",
    body: "合成消息三：另一会话。",
  },
] as const;

function line(step: string, detail: string): void {
  process.stdout.write(`${step}: ${detail}\n`);
}

function summaryLine(label: string, summary: ObservationPollSummary): void {
  line(
    label,
    [
      `polled=${summary.polled}`,
      `accepted=${summary.accepted}`,
      `duplicates=${summary.duplicates}`,
      `stop_reason=${summary.stop_reason}`,
    ].join(" "),
  );
}

async function main(): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), "pi-personal-agent-e1-message-"));
  const logger = new JsonLineSafeLogger({
    sink: (value) => process.stdout.write(`${value}\n`),
  });
  const clock = new SystemClock();
  const ids = new CryptoIdGenerator();
  const source = new FakeMessageInboundSource(SEED);
  let store = openPrivateDomainStore({ dataRoot: root, clock, logger });

  try {
    const deps = {
      store,
      clock,
      ids,
      logger,
      limits: DEFAULT_STORE_LIMITS,
    };
    const registry = new ConnectorRegistry([FAKE_MESSAGE_INBOUND_MANIFEST, FAKE_MESSAGE_REPLY_MANIFEST]);
    const ingest = createObservationIngestService(deps, registry, [BINDING]);
    const polling = createObservationPollingService(
      deps,
      ingest,
      [{ binding_id: BINDING.binding_id, poller: source }],
      { maxItemsPerPoll: 2 },
    );

    summaryLine("poll_1", await polling.pollOnce(BINDING.binding_id));
    summaryLine("poll_2", await polling.pollOnce(BINDING.binding_id));
    summaryLine("poll_3", await polling.pollOnce(BINDING.binding_id));

    source.push({
      message_id: "synthetic_message_0004",
      conversation_id: "synthetic_conversation_a",
      conversation_revision: 3,
      received_at: "2026-11-16T00:03:00.000Z",
      body: "合成消息四：同一会话的第三版内容。",
    });
    summaryLine("poll_after_push", await polling.pollOnce(BINDING.binding_id));

    const beforeRestart = store.read((tx) => ({
      inbox: tx.countInboxItems(),
      receipts: tx.countObservationReceipts(),
      objects: tx.countObjects(),
      max_inbox_revision: Math.max(
        0,
        ...tx.listInboxItems().map((item) => item.revision),
      ),
    }));
    line(
      "before_restart",
      `inbox=${beforeRestart.inbox} receipts=${beforeRestart.receipts} objects=${beforeRestart.objects} max_inbox_revision=${beforeRestart.max_inbox_revision}`,
    );

    // 模拟进程重启：游标只存在进程内，因此从开头重读并由持久回执去重。
    store.close();
    store = openPrivateDomainStore({ dataRoot: root, clock, logger });
    const restartedDeps = {
      store,
      clock,
      ids,
      logger,
      limits: DEFAULT_STORE_LIMITS,
    };
    const restartedIngest = createObservationIngestService(
      restartedDeps,
      registry,
      [BINDING],
    );
    const restartedPolling = createObservationPollingService(
      restartedDeps,
      restartedIngest,
      [{ binding_id: BINDING.binding_id, poller: source }],
      { maxItemsPerPoll: 20 },
    );
    summaryLine(
      "poll_after_restart",
      await restartedPolling.pollOnce(BINDING.binding_id),
    );

    const after = store.read((tx) => ({
      inbox: tx.countInboxItems(),
      receipts: tx.countObservationReceipts(),
      objects: tx.countObjects(),
      commitments: tx.countCommitments(),
      approvals: tx.countApprovals(),
      plans: tx.countActionPlans(),
      message_plans: tx.countMessageSendPlans(),
      message_dispatches: tx.countMessageSendDispatches(),
      outbox: tx.countOutbox(),
      deliveries: tx.countDeliveries(),
    }));
    line(
      "ledger",
      [
        `inbox=${after.inbox}`,
        `receipts=${after.receipts}`,
        `objects=${after.objects}`,
        `commitments=${after.commitments}`,
        `approvals=${after.approvals}`,
        `plans=${after.plans}`,
        `message_plans=${after.message_plans}`,
        `message_dispatches=${after.message_dispatches}`,
        `outbox=${after.outbox}`,
        `deliveries=${after.deliveries}`,
      ].join(" "),
    );
    line(
      "source",
      `messages=${source.size} polls=${source.requests.length} outbound_calls=0`,
    );
    const connector = new FakeMessageConnector();
    const { accounts, messages } = createMessageActionCenter({
      deps: restartedDeps, connector, registry, channel: new FakeNotificationChannel(),
    });
    accounts.connectSynthetic(ACTOR, {
      account_id: BINDING.scope_id,
      connector_id: connector.connector_id,
      subject: "message-demo@example.test",
    });
    const plan = messages.prepareReply(ACTOR, {
      account_id: BINDING.scope_id,
      in_reply_to_message_id: "synthetic_message_0004",
      body: "合成回复：已收到。",
      expires_in_ms: 600_000,
    });
    const preview = messages.preview(ACTOR, { plan_id: plan.plan_id });
    const approval = messages.approve(ACTOR, {
      plan_id: preview.plan_id, expected_revision: preview.revision,
    });
    const beforeDispatch = connector.replies.length;
    connector.queueQuery({ kind: "not_found" });
    const dispatched = await messages.dispatch(ACTOR, {
      plan_id: approval.plan_id, expected_revision: approval.revision,
    });
    const checked = await messages.reconcile(ACTOR, { plan_id: approval.plan_id });
    line("reply", `action=${preview.action_type} before_dispatch=${beforeDispatch} initial_verification=${dispatched.dispatch.verification} verification=${checked.verification} reply_calls=${connector.replies.length} send_calls=${connector.sendCount}`);
    line("done", "synthetic_only=true external_effects=none");
  } finally {
    try {
      store.close();
    } catch {
      // 关闭失败不改变演示结论。
    }
    rmSync(root, { recursive: true, force: true });
  }
}

await main();
