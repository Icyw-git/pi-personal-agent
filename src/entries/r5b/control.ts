/**
 * R5-b control plane 探针。
 *
 * 以 public 侧身份运行（Linux 专用 uid / Windows 路线 B 临时用户），只通过
 * control_broker 通道（Unix socket 或命名管道）获取安全状态与提交降权命令；
 * 同时验证 cross-channel、自报身份、重放、超大请求和期限。
 * 输出只含稳定 code 与状态，不含正文、收件人或任何 canary。
 */

import { connect as connectTcp } from "node:net";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { ControlBrokerClient } from "../../application/controlBrokerClient.js";
import { isAppError } from "../../contracts/errors.js";
import {
  IPC_PROTOCOL_VERSION,
  type IpcMethod,
  type IpcRequestEnvelope,
} from "../../contracts/ipc.js";
import { UnixSocketIpcClient } from "../../adapters/ipc/unixSocket.js";
import { NamedPipeIpcClient } from "../../adapters/ipc/namedPipe.js";
import { SystemClock } from "../../infrastructure/systemClock.js";
import type { IpcClient } from "../../ports/ipc.js";
import {
  controlEndpoint,
  emit,
  handoffPath,
  transportKind,
  type R5bTransport,
} from "./support.js";

process.umask(0o077);

interface Handoff {
  readonly plan_id: string;
  readonly account_id: string;
}

function readHandoff(): Handoff {
  const parsed: unknown = JSON.parse(readFileSync(handoffPath(), "utf8"));
  const value = parsed as { readonly plan_id?: unknown; readonly account_id?: unknown };
  if (
    typeof value.plan_id !== "string" ||
    typeof value.account_id !== "string"
  ) {
    throw new Error("handoff invalid");
  }
  return { plan_id: value.plan_id, account_id: value.account_id };
}

/** 两种跨进程客户端都实现 close；端口接口只要求 call/isOpen。 */
type ClosingIpcClient = IpcClient & { close(): void };

function createControlClient(
  kind: R5bTransport,
  endpoint: string,
): ClosingIpcClient {
  if (kind === "unix") {
    return new UnixSocketIpcClient({
      channel: "control_broker",
      path: endpoint,
      peer_id: "r5b-control",
    });
  }
  return new NamedPipeIpcClient({
    channel: "control_broker",
    path: endpoint,
    peer_id: "r5b-control",
  });
}

async function main(): Promise<void> {
  const clock = new SystemClock();
  const kind = transportKind();
  const endpoint = controlEndpoint();
  const handoff = readHandoff();
  const raw = createControlClient(kind, endpoint);
  const control = new ControlBrokerClient(raw, clock);
  const canaryPrefix = "CANARY-R5B-";
  let failures = 0;

  // 重启/强杀后只验证私有证据仍可读；完整协议探针已在前一轮跑过。
  if (process.argv[2] === "status") {
    try {
      const status = await control.getActionStatus("r5b-status-only", {
        plan_id: handoff.plan_id,
      });
      emit({
        probe: "control.status_only",
        expected: "ok",
        actual: "ok",
        ok: true,
        execution_state: status.execution_state,
        action_ref_sha256: createHash("sha256").update(status.action_ref).digest("hex"),
      });
    } finally {
      raw.close();
    }
    return;
  }

  const deadline = (offsetMs = 5_000): string =>
    new Date(Date.parse(clock.now()) + offsetMs).toISOString();

  const record = (
    probe: string,
    expected: string,
    actual: string,
  ): void => {
    const ok = expected === actual;
    if (!ok) {
      failures += 1;
    }
    emit({ probe, expected, actual, ok });
  };

  const callRaw = (request: IpcRequestEnvelope) => raw.call(request);

  const expectFailure = async (
    probe: string,
    request: IpcRequestEnvelope,
    expected: string,
  ): Promise<void> => {
    const response = await callRaw(request);
    record(probe, expected, response.ok ? "unexpected-success" : response.code);
  };

  try {
    // 正向：安全状态、深链与降权命令仍可用。
    const status = await control.getActionStatus("r5b-action-status", {
      plan_id: handoff.plan_id,
    });
    emit({
      probe: "control.action_status",
      expected: "ok",
      actual: "ok",
      ok: true,
      execution_state: status.execution_state,
      action_ref_sha256: createHash("sha256").update(status.action_ref).digest("hex"),
      needs_attention: status.needs_attention,
    });
    const deepLink = await control.getDeepLinkStatus("r5b-deep-link", {
      link_ref: "r5b-link",
    });
    emit({
      probe: "control.deeplink",
      expected: "ok",
      actual: "ok",
      ok: true,
      state: deepLink.state,
      requires_unlock: deepLink.requires_unlock,
    });
    const pause = await control.applyControlCommand("r5b-pause", {
      command: "account.pause",
      target: { kind: "account", id: handoff.account_id },
    });
    record("control.pause", "applied", pause.kind);

    // B2：public 侧在 control 通道调用 private runner 方法必须被拒绝。
    await expectFailure(
      "b2.semantic_on_control_channel",
      {
        protocol_version: IPC_PROTOCOL_VERSION,
        request_id: "r5b-cross-channel",
        method: "semantic.get_safe_status",
        deadline_at: deadline(),
        payload: { request_id: "r5b-run" },
      },
      "invalid_request",
    );

    // B4：白名单外方法、自报身份、错误版本、过期期限。
    await expectFailure(
      "b4.unauthorized_method",
      {
        protocol_version: IPC_PROTOCOL_VERSION,
        request_id: "r5b-unauthorized",
        method: "account.resume" as IpcMethod,
        deadline_at: deadline(),
        payload: { command: "account.resume", target: { kind: "account", id: handoff.account_id } },
      },
      "invalid_request",
    );
    await expectFailure(
      "b4.self_reported_actor",
      {
        protocol_version: IPC_PROTOCOL_VERSION,
        request_id: "r5b-actor",
        method: "workbench.get_deep_link_status",
        deadline_at: deadline(),
        payload: {
          link_ref: "r5b-link",
          actor: { actor_id: "forged", surface: "local_workbench", verified: true },
        },
      },
      "invalid_request",
    );
    await expectFailure(
      "b4.elevation_payload",
      {
        protocol_version: IPC_PROTOCOL_VERSION,
        request_id: "r5b-elevation",
        method: "account.pause",
        deadline_at: deadline(),
        payload: {
          command: "account.resume",
          target: { kind: "account", id: handoff.account_id },
        },
      },
      "forbidden",
    );
    await expectFailure(
      "b4.old_protocol_version",
      {
        protocol_version: 2,
        request_id: "r5b-version",
        method: "workbench.get_deep_link_status",
        deadline_at: deadline(),
        payload: { link_ref: "r5b-link" },
      },
      "unsupported_protocol_version",
    );
    await expectFailure(
      "b4.expired_deadline",
      {
        protocol_version: IPC_PROTOCOL_VERSION,
        request_id: "r5b-expired",
        method: "workbench.get_deep_link_status",
        deadline_at: deadline(-1_000),
        payload: { link_ref: "r5b-link" },
      },
      "deadline_exceeded",
    );

    // B4：同一 request_id + 同一载荷命中缓存；载荷漂移返回冲突。
    const replayRequest: IpcRequestEnvelope = {
      protocol_version: IPC_PROTOCOL_VERSION,
      request_id: "r5b-replay",
      method: "workbench.get_deep_link_status",
      deadline_at: deadline(),
      payload: { link_ref: "r5b-replay-link" },
    };
    const first = await callRaw(replayRequest);
    const second = await callRaw(replayRequest);
    const identical =
      first.ok &&
      second.ok &&
      JSON.stringify(first) === JSON.stringify(second);
    emit({
      probe: "b4.replay_cached",
      expected: "identical",
      actual: identical ? "identical" : "different",
      ok: identical,
    });
    if (!identical) {
      failures += 1;
    }
    await expectFailure(
      "b4.replay_payload_drift",
      { ...replayRequest, payload: { link_ref: "r5b-other-link" } },
      "request_id_conflict",
    );

    // B4：超大请求由服务端字节上限拒绝（客户端本地上限不参与）。
    const oversized = await oversizedProbe(clock.now(), endpoint);
    record("b4.oversized_request", "payload_too_large", oversized);

    // 出口检查：所有响应都不含合成 canary。
    const rendered = JSON.stringify([status, deepLink, pause, first, second]);
    const leak = rendered.includes(canaryPrefix);
    emit({
      probe: "boundary.canary",
      expected: "false",
      actual: String(leak),
      ok: !leak,
    });
    if (leak) {
      failures += 1;
    }
  } finally {
    raw.close();
  }

  emit({ probe: "control.summary", failures });
  if (failures > 0) {
    process.exitCode = 1;
  }
}

/**
 * 直接写一条超过 64 KiB 的请求行。服务端在缓冲超限时回 payload_too_large，
 * 此时 request_id 不可信，因此这里只校验稳定 code，不做 request_id 匹配。
 */
function oversizedProbe(now: string, endpoint: string): Promise<string> {
  return new Promise<string>((resolve) => {
    const socket = connectTcp(endpoint);
    let buffer = "";
    let settled = false;
    const finish = (value: string): void => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(value);
    };
    const timer = setTimeout(() => {
      finish("timeout");
    }, 5_000);
    socket.setEncoding("utf8");
    socket.on("connect", () => {
      const envelope: IpcRequestEnvelope = {
        protocol_version: IPC_PROTOCOL_VERSION,
        request_id: "r5b-oversized",
        method: "workbench.get_deep_link_status",
        deadline_at: new Date(Date.parse(now) + 5_000).toISOString(),
        payload: { link_ref: "x".repeat(200_000) },
      };
      socket.write("r5b-control\n");
      socket.write(`${JSON.stringify(envelope)}\n`);
    });
    socket.on("data", (chunk: string) => {
      buffer += chunk;
      const index = buffer.indexOf("\n");
      if (index >= 0) {
        finish(codeOf(buffer.slice(0, index)));
      }
    });
    socket.on("error", () => {
      const index = buffer.indexOf("\n");
      finish(index >= 0 ? codeOf(buffer.slice(0, index)) : "transport_error");
    });
  });
}

function codeOf(raw: string): string {
  try {
    const parsed: unknown = JSON.parse(raw);
    const code = (parsed as { readonly code?: unknown } | null)?.code;
    return typeof code === "string" ? code : "malformed";
  } catch {
    return "malformed";
  }
}

main().catch((error: unknown) => {
  // 只输出稳定 code 与错误类型名；不记录 message，避免把路径或载荷带进证据。
  emit({
    probe: "control.failed",
    code: isAppError(error) ? error.code : "internal_error",
    type: error instanceof Error ? error.name : "unknown",
  });
  process.exitCode = 1;
});
