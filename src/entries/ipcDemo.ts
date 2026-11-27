/**
 * R5-a 类型化 IPC 同进程演示。
 *
 * 四个部署单元在单进程内通过内存 IPC 装配：control-plane 只能读安全状态、
 * 查可达性和提交降权命令；private runner 只暴露语义状态与中止。
 * 输出不含正文、收件人、主题、附件名、nonce 或任何私密引用；
 * 该演示不证明 OS 身份、ACL、命名管道或网络隔离。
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
  IPC_PROTOCOL_VERSION,
  type IpcRequestEnvelope,
} from "../contracts/ipc.js";
import { createActionCenter } from "../application/services.js";
import { ControlBrokerClient } from "../application/controlBrokerClient.js";
import {
  createControlPlaneUnit,
  createPrivateBrokerUnit,
  createPrivateRunnerUnit,
  createPublicRunnerUnit,
} from "./units.js";
import {
  FAKE_EMAIL_MANIFEST,
  FakeEmailConnector,
} from "../adapters/fake/fakeEmailConnector.js";
import { ConnectorRegistry } from "../application/connectorRegistry.js";
import { FakeNotificationChannel } from "../adapters/fake/fakeNotificationChannel.js";
import type { PrivateSemanticBackend } from "../ports/ipc.js";
import { CryptoIdGenerator } from "../infrastructure/cryptoIds.js";
import { openPrivateDomainStore } from "../infrastructure/sqlite/domainStore.js";
import { SystemClock } from "../infrastructure/systemClock.js";
import { JsonLineSafeLogger } from "../ports/logger.js";

const ACTOR: LocalWorkbenchActor = {
  actor_id: "demo-local-workbench",
  surface: "local_workbench",
  verified: true,
};

const ACCOUNT_ID = "synthetic_ipc_demo";
const ACCOUNT_SUBJECT = "ipc-demo@example.test";
const SUBJECT_CANARY = "CANARY-R5-DEMO-SUBJECT";
const BODY_CANARY = "CANARY-R5-DEMO-BODY";

const backend: PrivateSemanticBackend = {
  getSafeStatus: (requestId) => ({
    request_id: requestId,
    state: "active",
    has_authoritative_text: true,
    retry_count: 0,
  }),
  abort: async (requestId) => ({ request_id: requestId, state: "cancelled" }),
};

function line(step: string, detail: string): void {
  process.stdout.write(`${step}: ${detail}\n`);
}

async function main(): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), "pi-personal-agent-ipc-demo-"));
  const logLines: string[] = [];
  const logger = new JsonLineSafeLogger({
    sink: (value) => {
      logLines.push(value);
      process.stdout.write(`${value}\n`);
    },
  });
  const clock = new SystemClock();
  const ids = new CryptoIdGenerator();
  const connector = new FakeEmailConnector();
  const channel = new FakeNotificationChannel();

  const store = openPrivateDomainStore({ dataRoot: root, clock, logger });
  let sequence = 0;
  const nextRequestId = (): string => `demo-ipc-${(sequence += 1)}`;
  const deadline = (): string =>
    new Date(Date.parse(clock.now()) + 5_000).toISOString();

  try {
    const deps = { store, clock, ids, logger, limits: DEFAULT_STORE_LIMITS };
    const actionCenter = createActionCenter({
      deps,
      connector,
      registry: new ConnectorRegistry([FAKE_EMAIL_MANIFEST]),
      channel,
    });

    actionCenter.accounts.connectSynthetic(ACTOR, {
      account_id: ACCOUNT_ID,
      subject: ACCOUNT_SUBJECT,
      connector_id: "fake-email",
    });
    const prepared = actionCenter.actions.prepare(ACTOR, {
      account_id: ACCOUNT_ID,
      to: ["casey@example.test"],
      subject: SUBJECT_CANARY,
      body: BODY_CANARY,
      visibility: "private",
      expires_in_ms: 3_600_000,
    });
    const planId = prepared.view.plan.plan_id;

    const broker = createPrivateBrokerUnit({ deps, actionCenter });
    const runner = createPrivateRunnerUnit({ clock, backend, logger });
    await broker.unit.start();
    await runner.unit.start();

    const rawControl = broker.hub.connect({
      peer_id: "control-plane-demo",
      surface: "control_plane",
    });
    const control = new ControlBrokerClient(rawControl, clock);
    const controlUnit = createControlPlaneUnit({ clock, broker: control });
    const publicUnit = createPublicRunnerUnit({
      clock,
      sessionsConfigured: false,
      modelVerified: false,
    });
    await controlUnit.start();
    await publicUnit.start();

    for (const unit of [
      controlUnit,
      publicUnit,
      broker.unit,
      runner.unit,
    ]) {
      const health = unit.health();
      line(
        `unit.${health.unit}`,
        `${health.state} accepting=${String(health.accepting)} components=${health.components
          .map((entry) => `${entry.name}=${entry.state}`)
          .join(",")}`,
      );
    }

    const status = await control.getActionStatus(nextRequestId(), {
      plan_id: planId,
    });
    line(
      "control.action_status",
      `${status.execution_state} attention=${String(status.needs_attention)} ref_len=${status.action_ref.length}`,
    );

    const deepLink = await control.getDeepLinkStatus(nextRequestId(), {
      link_ref: "demo-link-ref",
    });
    line(
      "control.deeplink",
      `${deepLink.state} requires_unlock=${String(deepLink.requires_unlock)}`,
    );

    const applied = await control.applyControlCommand(nextRequestId(), {
      command: "account.pause",
      target: { kind: "account", id: ACCOUNT_ID },
    });
    line(
      "control.pause",
      `${applied.kind} state=${applied.kind === "applied" ? applied.state : applied.code} connector_calls=${connector.sendCount}`,
    );

    const elevation: IpcRequestEnvelope = {
      protocol_version: IPC_PROTOCOL_VERSION,
      request_id: nextRequestId(),
      method: "account.pause",
      deadline_at: deadline(),
      payload: {
        command: "account.resume",
        target: { kind: "account", id: ACCOUNT_ID },
      },
    };
    const elevationResponse = await rawControl.call(elevation);
    line(
      "control.elevation",
      `code=${elevationResponse.ok ? "unexpected-success" : elevationResponse.code}`,
    );

    const brokerPeer = runner.hub.connect({
      peer_id: "private-broker-demo",
      surface: "private_broker",
    });
    const runnerStatus = await brokerPeer.call({
      protocol_version: IPC_PROTOCOL_VERSION,
      request_id: nextRequestId(),
      method: "semantic.get_safe_status",
      deadline_at: deadline(),
      payload: { request_id: "demo-run-1" },
    });
    line(
      "runner.semantic_status",
      runnerStatus.ok
        ? `${String(runnerStatus.result.state)} text_available=${String(runnerStatus.result.has_authoritative_text)}`
        : runnerStatus.code,
    );
    const runnerAbort = await brokerPeer.call({
      protocol_version: IPC_PROTOCOL_VERSION,
      request_id: nextRequestId(),
      method: "semantic.abort",
      deadline_at: deadline(),
      payload: { request_id: "demo-run-1" },
    });
    line(
      "runner.semantic_abort",
      runnerAbort.ok ? String(runnerAbort.result.state) : runnerAbort.code,
    );

    const rendered = JSON.stringify([status, deepLink, applied]);
    const logText = logLines.join("\n");
    line(
      "boundary.canary",
      `response_leak=${String(rendered.includes(SUBJECT_CANARY) || rendered.includes(BODY_CANARY))} log_leak=${String(logText.includes(SUBJECT_CANARY) || logText.includes(BODY_CANARY))}`,
    );
    line(
      "boundary.connector",
      `send_calls=${connector.sendCount} approvals_issued=0`,
    );

    for (const [name, unit] of [
      ["control_plane", controlUnit],
      ["public_pi_runner", publicUnit],
      ["private_pi_runner", runner.unit],
      ["private_broker", broker.unit],
    ] as const) {
      const outcome = await unit.shutdown();
      line(
        `shutdown.${name}`,
        `clean=${String(outcome.clean)} timed_out=${outcome.timed_out.length} failed=${outcome.failed.length}`,
      );
    }
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
}

main().catch((error: unknown) => {
  process.stderr.write(
    `demo failed: ${isAppError(error) ? error.code : "internal_error"}\n`,
  );
  process.exitCode = 1;
});
