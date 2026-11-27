/**
 * R5-b private_broker 进程。
 *
 * 以独立 Linux 用户运行：打开 0700 私有根、监听 control_broker socket，
 * 并作为客户端调用 private runner 的 broker_private_runner socket。
 * 只使用合成账户、合成行动和假连接器；不产生外部副作用。
 */

import {
  chmodSync,
  chownSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { DEFAULT_STORE_LIMITS, type LocalWorkbenchActor } from "../../contracts/common.js";
import { isAppError } from "../../contracts/errors.js";
import { IPC_PROTOCOL_VERSION } from "../../contracts/ipc.js";
import { createActionCenter } from "../../application/services.js";
import {
  UnixSocketIpcClient,
  UnixSocketIpcHub,
} from "../../adapters/ipc/unixSocket.js";
import { NamedPipeIpcClient } from "../../adapters/ipc/namedPipe.js";
import { StdioIpcHub } from "../../adapters/ipc/stdio.js";
import {
  FAKE_EMAIL_MANIFEST,
  FakeEmailConnector,
} from "../../adapters/fake/fakeEmailConnector.js";
import { ConnectorRegistry } from "../../application/connectorRegistry.js";
import { FakeNotificationChannel } from "../../adapters/fake/fakeNotificationChannel.js";
import { createPrivateBrokerUnit } from "../units.js";
import { CryptoIdGenerator } from "../../infrastructure/cryptoIds.js";
import { openPrivateDomainStore } from "../../infrastructure/sqlite/domainStore.js";
import { SystemClock } from "../../infrastructure/systemClock.js";
import type { IpcClient, IpcHubFactory } from "../../ports/ipc.js";
import {
  controlEndpoint,
  createLogger,
  emit,
  handoffPath,
  onShutdown,
  requiredEnv,
  requiredId,
  runnerEndpoint,
  transportKind,
  type R5bTransport,
} from "./support.js";

process.umask(0o077);

const ACTOR: LocalWorkbenchActor = {
  actor_id: "r5b-broker",
  surface: "local_workbench",
  verified: true,
};

const ACCOUNT_ID = "synthetic_r5b_private";
const ACCOUNT_SUBJECT = "r5b-private@example.test";
const SUBJECT_CANARY = "CANARY-R5B-PRIVATE-SUBJECT";
const BODY_CANARY = "CANARY-R5B-PRIVATE-BODY";

function readHandoffPlanId(): string | undefined {
  try {
    const parsed: unknown = JSON.parse(readFileSync(handoffPath(), "utf8"));
    const value = (parsed as { readonly plan_id?: unknown } | null)?.plan_id;
    return typeof value === "string" && value.length > 0 ? value : undefined;
  } catch {
    return undefined;
  }
}

function writeHandoff(
  planId: string,
  now: string,
  publicGid: number | undefined,
): void {
  const target = handoffPath();
  // umask 077 会把创建模式的组读位去掉，因此创建后显式 chmod 再 chown：
  // 文件需要 broker 可写、public 组只读，目录本身已禁止组内创建/替换。
  // Windows 没有 POSIX 属主/组，权限由预配阶段的继承 ACL 决定。
  writeFileSync(
    target,
    JSON.stringify({
      plan_id: planId,
      account_id: ACCOUNT_ID,
      written_at: now,
    }),
    { mode: 0o640 },
  );
  if (transportKind() !== "unix") {
    return;
  }
  if (typeof process.getuid !== "function" || publicGid === undefined) {
    throw new Error("R5-b unix transport requires a POSIX uid and public gid");
  }
  chmodSync(target, 0o640);
  chownSync(target, process.getuid(), publicGid);
}

function controlHubFactory(
  kind: R5bTransport,
  endpoint: string,
  publicGid: number | undefined,
): IpcHubFactory {
  if (kind === "unix") {
    if (publicGid === undefined) {
      throw new Error("R5-b unix transport requires PI_R5_PUBLIC_GID");
    }
    return (spec) =>
      new UnixSocketIpcHub({
        ...spec,
        path: endpoint,
        socketMode: 0o660,
        socketGid: publicGid,
      });
  }
  return (spec) =>
    new StdioIpcHub({
      ...spec,
      input: process.stdin,
      output: process.stdout,
    });
}

function createRunnerClient(
  kind: R5bTransport,
  endpoint: string,
): IpcClient {
  if (kind === "unix") {
    return new UnixSocketIpcClient({
      channel: "broker_private_runner",
      path: endpoint,
      peer_id: "r5b-broker",
    });
  }
  return new NamedPipeIpcClient({
    channel: "broker_private_runner",
    path: endpoint,
    peer_id: "r5b-broker",
  });
}

async function main(): Promise<void> {
  const privateRoot = requiredEnv("PI_R5_PRIVATE_ROOT");
  const kind = transportKind();
  const controlPath = controlEndpoint();
  // Unix 需要把 control socket 交给 public 组；Windows 由宿主 DACL 决定。
  const publicGid = kind === "unix" ? requiredId("PI_R5_PUBLIC_GID") : undefined;
  const clock = new SystemClock();
  const logger = createLogger();
  const ids = new CryptoIdGenerator();
  const connector = new FakeEmailConnector();
  const channel = new FakeNotificationChannel();
  const store = openPrivateDomainStore({ dataRoot: privateRoot, clock, logger });

  try {
    const deps = { store, clock, ids, logger, limits: DEFAULT_STORE_LIMITS };
    const actionCenter = createActionCenter({
      deps,
      connector,
      registry: new ConnectorRegistry([FAKE_EMAIL_MANIFEST]),
      channel,
    });

    let planId = readHandoffPlanId();
    let planReused = false;
    if (planId !== undefined) {
      try {
        actionCenter.actions.getSafeStatus({ plan_id: planId });
        planReused = true;
      } catch {
        planId = undefined;
      }
    }
    if (planId === undefined) {
      try {
        actionCenter.accounts.connectSynthetic(ACTOR, {
          account_id: ACCOUNT_ID,
          subject: ACCOUNT_SUBJECT,
          connector_id: "fake-email",
        });
      } catch (error) {
        // 重启后账户已存在是预期状态；其他错误照常失败。
        if (!(isAppError(error) && error.code === "request_id_conflict")) {
          throw error;
        }
      }
      const prepared = actionCenter.actions.prepare(ACTOR, {
        account_id: ACCOUNT_ID,
        to: ["casey@example.test"],
        subject: SUBJECT_CANARY,
        body: BODY_CANARY,
        visibility: "private",
        expires_in_ms: 3_600_000,
      });
      planId = prepared.view.plan.plan_id;
      writeHandoff(planId, clock.now(), publicGid);
    }

    const broker = createPrivateBrokerUnit({
      deps,
      actionCenter,
      hubFactory: controlHubFactory(kind, controlPath, publicGid),
    });
    await broker.unit.start();
    const health = broker.unit.health();
    emit({
      probe: "broker.ready",
      unit: health.unit,
      state: health.state,
      accepting: health.accepting,
      transport: kind,
      endpoint: controlPath,
      plan_reused: planReused,
      connector_calls: connector.sendCount + connector.queryCount,
    });

    // 正向私密任务：broker 作为客户端走 broker_private_runner 通道。
    const runner = createRunnerClient(kind, runnerEndpoint());
    const deadline = (): string =>
      new Date(Date.parse(clock.now()) + 5_000).toISOString();
    const status = await runner.call({
      protocol_version: IPC_PROTOCOL_VERSION,
      request_id: "r5b-runner-status",
      method: "semantic.get_safe_status",
      deadline_at: deadline(),
      payload: { request_id: "r5b-synthetic-run" },
    });
    emit({
      probe: "broker.runner_status",
      ok: status.ok,
      state: status.ok ? status.result.state : undefined,
      code: status.ok ? undefined : status.code,
      text_available: status.ok ? status.result.has_authoritative_text : undefined,
    });
    const abort = await runner.call({
      protocol_version: IPC_PROTOCOL_VERSION,
      request_id: "r5b-runner-abort",
      method: "semantic.abort",
      deadline_at: deadline(),
      payload: { request_id: "r5b-synthetic-run" },
    });
    emit({
      probe: "broker.runner_abort",
      ok: abort.ok,
      state: abort.ok ? abort.result.state : undefined,
      code: abort.ok ? undefined : abort.code,
    });

    onShutdown(async () => {
      const outcome = await broker.unit.shutdown();
      store.close();
      emit({
        probe: "shutdown.outcome",
        unit: "private_broker",
        clean: outcome.clean,
        timed_out: outcome.timed_out,
        failed: outcome.failed,
        connector_calls: connector.sendCount + connector.queryCount,
      });
    }, "private_broker");
  } catch (error) {
    store.close();
    throw error;
  }
}

main().catch((error: unknown) => {
  emit({
    probe: "broker.failed",
    code: isAppError(error) ? error.code : "internal_error",
  });
  process.exitCode = 1;
});
