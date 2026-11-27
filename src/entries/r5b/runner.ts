/**
 * R5-b private_pi_runner 进程。
 *
 * 以独立的 OS 身份运行：Linux 下是专用 uid + Unix socket，Windows 路线 B 下
 * 是临时本地用户 + C# 宿主创建的自定义 DACL 命名管道（stdio 行协议）。
 * 后端是合成状态与中止，不加载模型、不读会话文件、不发网络请求。
 */

import { UnixSocketIpcHub } from "../../adapters/ipc/unixSocket.js";
import { StdioIpcHub } from "../../adapters/ipc/stdio.js";
import type { IpcHubFactory, PrivateSemanticBackend } from "../../ports/ipc.js";
import { SystemClock } from "../../infrastructure/systemClock.js";
import { createPrivateRunnerUnit } from "../units.js";
import {
  createLogger,
  emit,
  onShutdown,
  requiredId,
  runnerEndpoint,
  transportKind,
  type R5bTransport,
} from "./support.js";

process.umask(0o077);

const backend: PrivateSemanticBackend = {
  getSafeStatus: (requestId) => ({
    request_id: requestId,
    state: "active",
    has_authoritative_text: true,
    retry_count: 0,
  }),
  abort: async (requestId) => ({ request_id: requestId, state: "cancelled" }),
};

function runnerHubFactory(
  kind: R5bTransport,
  endpoint: string,
): IpcHubFactory {
  if (kind === "unix") {
    const brokerGid = requiredId("PI_R5_BROKER_GID");
    return (spec) =>
      new UnixSocketIpcHub({
        ...spec,
        path: endpoint,
        socketMode: 0o660,
        socketGid: brokerGid,
      });
  }
  return (spec) =>
    new StdioIpcHub({
      ...spec,
      input: process.stdin,
      output: process.stdout,
    });
}

async function main(): Promise<void> {
  const kind = transportKind();
  const endpoint = runnerEndpoint();
  const clock = new SystemClock();
  const logger = createLogger();
  const runner = createPrivateRunnerUnit({
    clock,
    backend,
    logger,
    hubFactory: runnerHubFactory(kind, endpoint),
  });

  await runner.unit.start();
  const health = runner.unit.health();
  emit({
    probe: "runner.ready",
    unit: health.unit,
    state: health.state,
    accepting: health.accepting,
    transport: kind,
    endpoint,
  });

  onShutdown(async () => {
    const outcome = await runner.unit.shutdown();
    emit({
      probe: "shutdown.outcome",
      unit: "private_pi_runner",
      clean: outcome.clean,
      timed_out: outcome.timed_out,
      failed: outcome.failed,
    });
  }, "private_pi_runner");
}

main().catch((error: unknown) => {
  emit({
    probe: "runner.failed",
    code: error instanceof Error ? error.name : "unknown",
  });
  process.exitCode = 1;
});
