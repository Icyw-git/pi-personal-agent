/**
 * R7 切片 4 合成演示：unknown 行动的人工接管、只读核对与通知重试。
 *
 * 全程使用临时私有库、合成账户与 fake 连接器；不发信、不换通道。
 * 输出只含状态、错误码、safe_ref 与调用计数，不打印收件人、主题或正文。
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
  actor_id: "demo-r7-maintenance",
  surface: "local_workbench",
  verified: true,
};
const ACCOUNT_ID = "synthetic_maintenance";

function line(step: string, detail: string): void {
  process.stdout.write(`${step}: ${detail}\n`);
}

async function main(): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), "pi-personal-agent-r7-maintenance-"));
  const logger = new JsonLineSafeLogger({
    sink: (value) => process.stdout.write(`${value}\n`),
  });
  const clock = new SystemClock();
  const ids = new CryptoIdGenerator();
  const connector = new FakeEmailConnector();
  const channel = new FakeNotificationChannel();
  const store = openPrivateDomainStore({ dataRoot: root, clock, logger });

  try {
    const center: ActionCenterServices = createActionCenter({
      deps: { store, clock, ids, logger, limits: DEFAULT_STORE_LIMITS },
      connector,
      registry: new ConnectorRegistry([FAKE_EMAIL_MANIFEST]),
      channel,
      connectorTimeoutMs: 25,
    });
    center.accounts.connectSynthetic(ACTOR, {
      account_id: ACCOUNT_ID,
      subject: "maintenance@example.test",
      connector_id: "fake-email",
    });

    // 让发送挂起并超时，制造 unknown。
    connector.queueSend({ kind: "hang" });
    const prepared = center.actions.prepare(ACTOR, {
      account_id: ACCOUNT_ID,
      to: ["casey@example.test"],
      cc: [],
      bcc: [],
      subject: "合成主题：人工接管演示",
      body: "合成正文，不含真实个人信息。",
      thread_id: "thread-maintenance-1",
      in_reply_to: "<maintenance-1@example.test>",
      visibility: "private",
      attachments: [],
      expires_in_ms: 600_000,
    });
    const approval = center.actions.approve(ACTOR, {
      plan_id: prepared.view.plan.plan_id,
      expected_revision: prepared.view.plan.revision,
      nonce: prepared.approval_nonce,
    });
    const outcome = await center.actions.dispatch(ACTOR, {
      plan_id: prepared.view.plan.plan_id,
      expected_revision: approval.plan_revision + 1,
      approval_id: approval.approval_id,
      nonce: prepared.approval_nonce,
    });
    line(
      "dispatch",
      `state=${outcome.plan.execution_state} send_calls=${connector.sendCount}`,
    );

    const view = center.actions.getMaintenanceView(ACTOR);
    line(
      "maintenance_view",
      `entries=${view.entries.length} resend_supported=${view.resend_supported} allowed=[${view.entries[0]?.allowed_actions.join(",") ?? ""}]`,
    );

    // 只读核对：连接器查询不增加发送次数。
    connector.queueQuery({ kind: "not_found" });
    const reconciled = await center.actions.reconcile(ACTOR, {
      plan_id: outcome.plan.plan_id,
    });
    line(
      "reconcile",
      `state=${reconciled.execution_state} verification=${reconciled.verification} send_calls=${connector.sendCount} query_calls=${connector.queryCount}`,
    );

    const safeStatus = center.actions.getSafeStatus({
      plan_id: outcome.plan.plan_id,
    });
    if (safeStatus.delivery_id === undefined) {
      throw new Error("unknown plan should have one delivery to retry");
    }
    const relayed = await center.notifications.retry(ACTOR, {
      delivery_id: safeStatus.delivery_id,
    });
    line(
      "retry_notification",
      `delivery=${relayed.state} send_calls=${connector.sendCount}`,
    );

    const after = center.actions.getMaintenanceView(ACTOR);
    line(
      "maintenance_after",
      `entries=${after.entries.length} allowed=[${after.entries[0]?.allowed_actions.join(",") ?? ""}]`,
    );

    // 证明没有一键重发入口：再次派发只会被拒绝，连接器不会多调一次。
    const resendCode = await (async () => {
      try {
        await center.actions.dispatch(ACTOR, {
          plan_id: prepared.view.plan.plan_id,
          expected_revision: outcome.plan.revision,
          approval_id: approval.approval_id,
          nonce: prepared.approval_nonce,
        });
        return "none";
      } catch (error) {
        return isAppError(error) ? error.code : "internal_error";
      }
    })();
    line(
      "resend_guard",
      `code=${resendCode} send_calls=${connector.sendCount}`,
    );

    line("done", "synthetic_only=true external_effects=none");
  } finally {
    try {
      store.close();
    } catch {
      // 关闭失败不改变演示结论。
    }
    try {
      rmSync(root, { recursive: true, force: true });
    } catch {
      // 清理失败不改变演示结论。
    }
  }
}

await main();
