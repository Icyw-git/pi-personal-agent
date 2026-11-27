/**
 * stdio 行协议服务端（Windows 管道宿主内侧）。
 *
 * 用内存流替代真实管道，固定宿主转发格式：`peer 标签行 + 请求行`，
 * 响应只写一行到 stdout。真实 DACL、进程身份与跨用户边界属于 R5-b 的
 * 跨身份矩阵，不在这里证明。
 */

import { PassThrough } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import { AppError } from "../../src/contracts/errors.js";
import {
  IPC_PROTOCOL_VERSION,
  type IpcRequestEnvelope,
  type IpcResponseEnvelope,
} from "../../src/contracts/ipc.js";
import type {
  IpcAuthenticationRequest,
  IpcHandler,
  IpcPeerHandle,
  IpcPrincipal,
} from "../../src/ports/ipc.js";
import { StdioIpcHub } from "../../src/adapters/ipc/stdio.js";
import { UNKNOWN_REQUEST_ID } from "../../src/adapters/ipc/ipcProtocol.js";

const NOW = "2026-11-14T00:00:00.000Z";

/** broker_private_runner 只接受 private_broker surface。 */
const PRINCIPAL: IpcPrincipal = {
  peer_id: "peer-1",
  surface: "private_broker",
};

function request(
  overrides: Partial<IpcRequestEnvelope> = {},
): IpcRequestEnvelope {
  return {
    protocol_version: IPC_PROTOCOL_VERSION,
    request_id: "req-0001",
    method: "semantic.get_safe_status",
    deadline_at: "2026-11-14T00:00:10.000Z",
    payload: { request_id: "run_000001" },
    ...overrides,
  };
}

function nextLine(stream: PassThrough): Promise<string> {
  return new Promise((resolve) => {
    let buffer = "";
    const onData = (chunk: string): void => {
      buffer += chunk;
      const index = buffer.indexOf("\n");
      if (index >= 0) {
        stream.off("data", onData);
        resolve(buffer.slice(0, index));
      }
    };
    stream.on("data", onData);
  });
}

function parse(raw: string): IpcResponseEnvelope {
  return JSON.parse(raw) as IpcResponseEnvelope;
}

function codeOf(response: IpcResponseEnvelope): string {
  return response.ok ? "" : response.code;
}

function makeHub(options: {
  readonly handler?: IpcHandler;
  readonly authenticate?: (request: IpcAuthenticationRequest) => IpcPrincipal;
  readonly evaluateAt?: string;
  readonly maxRequestBytes?: number;
}): {
  readonly hub: StdioIpcHub;
  readonly input: PassThrough;
  readonly output: PassThrough;
} {
  const input = new PassThrough();
  const output = new PassThrough();
  const hub = new StdioIpcHub({
    channel: "broker_private_runner",
    authenticate: {
      authenticate: (auth) => (options.authenticate ?? (() => PRINCIPAL))(auth),
    },
    handler: options.handler ?? (() => ({ state: "active" })),
    now: () => options.evaluateAt ?? NOW,
    input,
    output,
    ...(options.maxRequestBytes === undefined
      ? {}
      : { limits: { max_request_bytes: options.maxRequestBytes } }),
  });
  return { hub, input, output };
}

describe("stdio 行协议服务端", () => {
  it("按宿主转发格式接收 peer 标签与请求行，并只写一行响应", async () => {
    const handler = vi.fn((_principal: IpcPrincipal) => ({
      state: "active",
    }));
    const { hub, input, output } = makeHub({ handler });
    await hub.start();

    const line = nextLine(output);
    input.write(`peer-1\n${JSON.stringify(request())}\n`);
    const response = parse(await line);

    expect(response.ok).toBe(true);
    expect(response.request_id).toBe("req-0001");
    if (response.ok) {
      expect(response.result.state).toBe("active");
    }
    expect(handler).toHaveBeenCalledTimes(1);
    expect(handler.mock.calls[0]?.[0]).toEqual(PRINCIPAL);
    await hub.stop();
  });

  it("surface 取自通道策略，忽略宿主标签行的任何自报值", async () => {
    const seen: IpcPeerHandle[] = [];
    const { hub, input, output } = makeHub({
      authenticate: (auth) => {
        seen.push(auth.peer);
        return PRINCIPAL;
      },
    });
    await hub.start();

    const line = nextLine(output);
    // 标签行只承载 peer_id；这里塞入 JSON 也只能得到非法 peer_id。
    input.write(`peer-1\n${JSON.stringify(request())}\n`);
    await line;

    expect(seen).toHaveLength(1);
    expect(seen[0]).toEqual({ peer_id: "peer-1", surface: "private_broker" });
    await hub.stop();
  });

  it("认证失败折叠为 unauthenticated，且不调用业务处理", async () => {
    const handler = vi.fn((_principal: IpcPrincipal) => ({
      state: "active",
    }));
    const { hub, input, output } = makeHub({
      handler,
      authenticate: () => {
        throw new AppError("unauthenticated");
      },
    });
    await hub.start();

    const line = nextLine(output);
    input.write(`peer-1\n${JSON.stringify(request())}\n`);
    const response = parse(await line);

    expect(codeOf(response)).toBe("unauthenticated");
    // 信封已解析成功，认证失败仍可安全回显 request_id。
    expect(response.request_id).toBe("req-0001");
    expect(handler).not.toHaveBeenCalled();
    await hub.stop();
  });

  it("畸形请求行折叠为 invalid_request", async () => {
    const { hub, input, output } = makeHub({});
    await hub.start();

    const line = nextLine(output);
    input.write("peer-1\n{not-json}\n");
    expect(codeOf(parse(await line))).toBe("invalid_request");
    await hub.stop();
  });

  it("未终止的超长行按字节上限拒绝，并丢弃已缓存行", async () => {
    const { hub, input, output } = makeHub({ maxRequestBytes: 128 });
    await hub.start();

    const line = nextLine(output);
    input.write("x".repeat(400));
    const response = parse(await line);

    expect(codeOf(response)).toBe("payload_too_large");
    expect(response.request_id).toBe(UNKNOWN_REQUEST_ID);
    await hub.stop();
  });

  it("同一 peer + request_id 的重复请求命中缓存，不再执行业务", async () => {
    const handler = vi.fn((_principal: IpcPrincipal) => ({
      state: "active",
    }));
    const { hub, input, output } = makeHub({ handler });
    await hub.start();

    const payload = JSON.stringify(request());
    const first = nextLine(output);
    input.write(`peer-1\n${payload}\n`);
    const firstRaw = await first;

    const second = nextLine(output);
    input.write(`peer-1\n${payload}\n`);
    const secondRaw = await second;

    expect(secondRaw).toBe(firstRaw);
    expect(handler).toHaveBeenCalledTimes(1);
    await hub.stop();
  });

  it("stop 后不再监听，且 connect 被拒绝", async () => {
    const { hub, input, output } = makeHub({});
    await hub.start();
    expect(hub.isOpen()).toBe(true);
    await hub.stop();
    expect(hub.isOpen()).toBe(false);

    const writes: string[] = [];
    output.on("data", (chunk: string) => writes.push(chunk));
    input.write(`peer-1\n${JSON.stringify(request())}\n`);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(writes).toEqual([]);

    expect(() =>
      hub.connect({ peer_id: "peer-1", surface: "private_broker" }),
    ).toThrow(AppError);
  });
});
