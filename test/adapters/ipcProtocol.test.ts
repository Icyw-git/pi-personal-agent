/**
 * R5-a 共享 IPC 协议接缝。
 *
 * 这里直接测试内存 hub 与 Unix socket hub 共用的 `ipcProtocol`：信封校验、
 * 方法白名单、peer 标识、期限、幂等淘汰与响应解码。全部为同进程合成数据，
 * 不启动进程、不触碰文件系统，也不证明 OS 身份或网络隔离。
 */

import { describe, expect, it, vi } from "vitest";
import { AppError } from "../../src/contracts/errors.js";
import {
  DEFAULT_IPC_LIMITS,
  IPC_PROTOCOL_VERSION,
  type IpcChannel,
  type IpcLimits,
  type IpcMethod,
  type IpcRequestEnvelope,
  type IpcResponseEnvelope,
} from "../../src/contracts/ipc.js";
import type {
  IpcAuthenticationRequest,
  IpcHandler,
  IpcPeerHandle,
  IpcPrincipal,
} from "../../src/ports/ipc.js";
import {
  IpcProtocolServer,
  MAX_PEER_ID_CHARS,
  UNKNOWN_REQUEST_ID,
  decodeIpcResponse,
  validatePeerHandle,
} from "../../src/adapters/ipc/ipcProtocol.js";

const NOW = "2026-11-14T00:00:00.000Z";
const PEER: IpcPeerHandle = { peer_id: "peer-1", surface: "control_plane" };
const OTHER_PEER: IpcPeerHandle = {
  peer_id: "peer-2",
  surface: "control_plane",
};

const PRINCIPAL: IpcPrincipal = {
  peer_id: PEER.peer_id,
  surface: "control_plane",
  actor: {
    actor_id: "control-plane:peer-1",
    surface: "control_plane",
    verified: true,
    channel: "broker_ipc",
  },
};

function request(
  overrides: Partial<IpcRequestEnvelope> = {},
): IpcRequestEnvelope {
  return {
    protocol_version: IPC_PROTOCOL_VERSION,
    request_id: "req-0001",
    method: "action.get_safe_status",
    deadline_at: "2026-11-14T00:00:10.000Z",
    payload: { plan_id: "plan_000001" },
    ...overrides,
  };
}

function parse(raw: string): IpcResponseEnvelope {
  return JSON.parse(raw) as IpcResponseEnvelope;
}

function codeOf(response: IpcResponseEnvelope): string {
  return response.ok ? "" : response.code;
}

function expectCode(action: () => unknown, code: string): void {
  try {
    action();
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).code).toBe(code);
    return;
  }
  throw new Error(`expected ${code}`);
}

interface ProtocolFixture {
  readonly server: IpcProtocolServer;
  readonly handler: ReturnType<typeof vi.fn>;
  readonly authenticate: ReturnType<typeof vi.fn>;
}

function createServer(
  overrides: {
    readonly handler?: IpcHandler;
    readonly authenticate?: (
      request: IpcAuthenticationRequest,
    ) => IpcPrincipal;
    readonly limits?: Partial<IpcLimits>;
    readonly channel?: IpcChannel;
  } = {},
): ProtocolFixture {
  const handler = vi.fn(overrides.handler ?? (() => ({ ok: true })));
  const authenticate = vi.fn(
    overrides.authenticate ?? (() => PRINCIPAL),
  );
  const server = new IpcProtocolServer({
    channel: overrides.channel ?? "control_broker",
    authenticate: { authenticate },
    handler,
    now: () => NOW,
    limits: overrides.limits,
  });
  return { server, handler, authenticate };
}

describe("IPC 信封与方法白名单", () => {
  it("畸形 JSON、非法 request_id 与自报身份字段均在认证前拒绝", async () => {
    const { server, handler, authenticate } = createServer();

    const malformed = parse(await server.handle(PEER, "{not json"));
    expect(codeOf(malformed)).toBe("invalid_request");
    expect(malformed.request_id).toBe(UNKNOWN_REQUEST_ID);

    const badId = parse(
      await server.handle(
        PEER,
        JSON.stringify(request({ request_id: "bad id" })),
      ),
    );
    expect(codeOf(badId)).toBe("invalid_request");
    expect(badId.request_id).toBe(UNKNOWN_REQUEST_ID);

    const smuggled = parse(
      await server.handle(
        PEER,
        JSON.stringify({
          ...request(),
          actor: { surface: "control_plane" },
        }),
      ),
    );
    expect(codeOf(smuggled)).toBe("invalid_request");
    // request_id 自身格式合法，可以回显；额外身份字段仍被 strictObject 拒绝。
    expect(smuggled.request_id).toBe("req-0001");
    expect(handler).not.toHaveBeenCalled();
    expect(authenticate).not.toHaveBeenCalled();
  });

  it("未知方法与跨通道方法在认证和 handler 之前被拒", async () => {
    const { server, handler, authenticate } = createServer();

    const unknown = parse(
      await server.handle(
        PEER,
        JSON.stringify(
          request({ method: "store.execute" as unknown as IpcMethod }),
        ),
      ),
    );
    expect(codeOf(unknown)).toBe("invalid_request");

    // semantic.* 是合法方法，但只属于 broker→runner 通道。
    const crossChannel = parse(
      await server.handle(
        PEER,
        JSON.stringify(request({ method: "semantic.get_safe_status" })),
      ),
    );
    expect(codeOf(crossChannel)).toBe("invalid_request");
    expect(handler).not.toHaveBeenCalled();
    expect(authenticate).not.toHaveBeenCalled();
  });

  it("peer 标识只接受 1–128 字符、无控制字符，且 surface 必须匹配通道", () => {
    expectCode(
      () =>
        validatePeerHandle("control_broker", {
          peer_id: "",
          surface: "control_plane",
        }),
      "invalid_request",
    );
    expectCode(
      () =>
        validatePeerHandle("control_broker", {
          peer_id: "a".repeat(MAX_PEER_ID_CHARS + 1),
          surface: "control_plane",
        }),
      "invalid_request",
    );
    expectCode(
      () =>
        validatePeerHandle("control_broker", {
          peer_id: "peer\u0000-1",
          surface: "control_plane",
        }),
      "invalid_request",
    );
    expectCode(
      () =>
        validatePeerHandle("control_broker", {
          peer_id: "peer-1",
          surface: "private_broker",
        }),
      "forbidden",
    );
    expect(() =>
      validatePeerHandle("control_broker", PEER),
    ).not.toThrow();
  });
});

describe("IPC 认证、期限与错误折叠", () => {
  it("认证失败折叠为 unauthenticated，且不进入 handler", async () => {
    const { server, handler } = createServer({
      authenticate: () => {
        throw new AppError("unauthenticated");
      },
    });
    const response = parse(
      await server.handle(PEER, JSON.stringify(request())),
    );
    expect(codeOf(response)).toBe("unauthenticated");
    expect(handler).not.toHaveBeenCalled();
  });

  it("过期、过长与格式错误的 deadline 都不执行 handler", async () => {
    const { server, handler } = createServer();

    const expired = parse(
      await server.handle(
        PEER,
        JSON.stringify(
          request({ deadline_at: "2026-11-13T23:59:59.000Z" }),
        ),
      ),
    );
    expect(codeOf(expired)).toBe("deadline_exceeded");

    const tooFar = parse(
      await server.handle(
        PEER,
        JSON.stringify(
          request({ deadline_at: "2026-11-14T00:01:00.000Z" }),
        ),
      ),
    );
    expect(codeOf(tooFar)).toBe("invalid_request");

    const malformed = parse(
      await server.handle(
        PEER,
        JSON.stringify(request({ deadline_at: "not-a-date" })),
      ),
    );
    expect(codeOf(malformed)).toBe("invalid_request");
    expect(handler).not.toHaveBeenCalled();
  });

  it("非对象结果折叠为 internal_error，且不缓存以便核对重试", async () => {
    let calls = 0;
    const { server } = createServer({
      handler: () => {
        calls += 1;
        return "not-an-object";
      },
    });

    const first = parse(
      await server.handle(PEER, JSON.stringify(request())),
    );
    const second = parse(
      await server.handle(PEER, JSON.stringify(request())),
    );
    expect(codeOf(first)).toBe("internal_error");
    expect(codeOf(second)).toBe("internal_error");
    expect(calls).toBe(2);
  });

  it("internal_error 与超时不缓存，业务拒绝缓存后原样重放", async () => {
    let mode: "fail" | "succeed" = "fail";
    const handler = vi.fn(() => {
      if (mode === "fail") {
        throw new AppError("internal_error");
      }
      return { ok: true };
    });
    const { server } = createServer({ handler });

    expect(
      codeOf(parse(await server.handle(PEER, JSON.stringify(request())))),
    ).toBe("internal_error");
    mode = "succeed";
    expect(
      parse(await server.handle(PEER, JSON.stringify(request()))).ok,
    ).toBe(true);
    expect(handler).toHaveBeenCalledTimes(2);

    const rejecting = vi.fn(() => {
      throw new AppError("forbidden");
    });
    const second = createServer({ handler: rejecting });
    const firstFailure = await second.server.handle(
      PEER,
      JSON.stringify(request({ request_id: "req-0002" })),
    );
    const replayed = await second.server.handle(
      PEER,
      JSON.stringify(request({ request_id: "req-0002" })),
    );
    expect(codeOf(parse(firstFailure))).toBe("forbidden");
    expect(replayed).toBe(firstFailure);
    expect(rejecting).toHaveBeenCalledTimes(1);
  });

  it("异步 handler 超过期限返回 deadline_exceeded，且再次调用仍会执行", async () => {
    const handler = vi.fn(async () => {
      await new Promise((resolve) => setTimeout(resolve, 80));
      return { ok: true };
    });
    const { server } = createServer({ handler });
    const envelope = request({
      deadline_at: "2026-11-14T00:00:00.020Z",
    });

    const first = parse(
      await server.handle(PEER, JSON.stringify(envelope)),
    );
    const second = parse(
      await server.handle(PEER, JSON.stringify(envelope)),
    );
    expect(codeOf(first)).toBe("deadline_exceeded");
    expect(codeOf(second)).toBe("deadline_exceeded");
    expect(handler).toHaveBeenCalledTimes(2);
  });
});

describe("IPC 幂等缓存与响应上限", () => {
  it("同一 request_id 按 peer 隔离，不跨 peer 共享结果", async () => {
    const handler = vi.fn(() => ({ ok: true }));
    const { server } = createServer({ handler });
    const raw = JSON.stringify(request());

    await server.handle(PEER, raw);
    await server.handle(OTHER_PEER, raw);
    expect(handler).toHaveBeenCalledTimes(2);
  });

  it("有界缓存按最近使用淘汰：命中刷新，最久未用项被移除", async () => {
    const handler = vi.fn(
      (_principal: IpcPrincipal, envelope: IpcRequestEnvelope) => ({
        n: envelope.payload.n,
      }),
    );
    const { server } = createServer({
      handler,
      limits: { idempotency_capacity: 2 },
    });
    const call = (requestId: string, n: number): string =>
      JSON.stringify(request({ request_id: requestId, payload: { n } }));

    await server.handle(PEER, call("req-a", 1));
    await server.handle(PEER, call("req-b", 2));
    await server.handle(PEER, call("req-a", 1)); // 刷新 a
    await server.handle(PEER, call("req-c", 3)); // 淘汰 b
    expect(handler).toHaveBeenCalledTimes(3);

    // a 因刚才的命中被刷新，插入 c 后仍保留，重放不再执行 handler。
    await server.handle(PEER, call("req-a", 1));
    expect(handler).toHaveBeenCalledTimes(3);

    // b 是最久未用项，重新执行；随后重放命中。
    await server.handle(PEER, call("req-b", 2));
    expect(handler).toHaveBeenCalledTimes(4);
    await server.handle(PEER, call("req-b", 2));
    expect(handler).toHaveBeenCalledTimes(4);
  });

  it("超过请求字节上限的原始串在解析前拒绝，不回显其内容", async () => {
    const { server, handler } = createServer();
    const oversized = JSON.stringify({
      ...request(),
      payload: { pad: "x".repeat(DEFAULT_IPC_LIMITS.max_request_bytes) },
    });

    const response = parse(await server.handle(PEER, oversized));
    expect(codeOf(response)).toBe("payload_too_large");
    expect(response.request_id).toBe(UNKNOWN_REQUEST_ID);
    expect(handler).not.toHaveBeenCalled();
  });

  it("超过响应字节上限时不缓存，条件变化后同一 request_id 可成功", async () => {
    let big = true;
    const handler = vi.fn(() =>
      big ? { blob: "x".repeat(512) } : { ok: true },
    );
    const { server } = createServer({
      handler,
      limits: { max_response_bytes: 128 },
    });
    const raw = JSON.stringify(request());

    expect(
      codeOf(parse(await server.handle(PEER, raw))),
    ).toBe("payload_too_large");
    big = false;
    expect(parse(await server.handle(PEER, raw)).ok).toBe(true);
    expect(handler).toHaveBeenCalledTimes(2);
  });

  it("客户端解码拒绝 request_id 漂移、畸形响应与超限响应", () => {
    const envelope = request();
    const success = JSON.stringify({
      protocol_version: IPC_PROTOCOL_VERSION,
      request_id: "req-0001",
      ok: true,
      result: {},
    });
    expect(decodeIpcResponse(success, envelope, DEFAULT_IPC_LIMITS).ok).toBe(
      true,
    );

    const drifted = JSON.stringify({
      protocol_version: IPC_PROTOCOL_VERSION,
      request_id: "req-9999",
      ok: true,
      result: {},
    });
    expectCode(
      () => decodeIpcResponse(drifted, envelope, DEFAULT_IPC_LIMITS),
      "internal_error",
    );
    expectCode(
      () => decodeIpcResponse("not json", envelope, DEFAULT_IPC_LIMITS),
      "internal_error",
    );
    expectCode(
      () =>
        decodeIpcResponse(success, envelope, {
          ...DEFAULT_IPC_LIMITS,
          max_response_bytes: 8,
        }),
      "payload_too_large",
    );
  });
});
