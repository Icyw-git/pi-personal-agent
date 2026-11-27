/**
 * IPC 协议核心：与具体传输无关的校验、期限、幂等与错误折叠。
 *
 * 内存 hub 与 Unix socket hub 共用这里的逻辑，避免两套校验漂移。
 * peer 身份由传输层给出；本模块不读取、也不相信请求载荷里的身份字段。
 */

import { createHash } from "node:crypto";
import {
  AppError,
  isAppError,
  toAppError,
  type ErrorCode,
} from "../../contracts/errors.js";
import {
  DEFAULT_IPC_LIMITS,
  IPC_CHANNEL_POLICIES,
  IPC_PROTOCOL_VERSION,
  IPC_SURFACES,
  methodsForChannel,
  type IpcChannel,
  type IpcLimits,
  type IpcMethod,
  type IpcRequestEnvelope,
  type IpcResponseEnvelope,
  type IpcSurface,
} from "../../contracts/ipc.js";
import {
  ipcRequestEnvelopeSchema,
  ipcResponseEnvelopeSchema,
} from "../../contracts/ipcSchemas.js";
import { isRequestId } from "../../contracts/ids.js";
import type {
  IpcHandler,
  IpcPeerAuthenticator,
  IpcPeerHandle,
  IpcPrincipal,
} from "../../ports/ipc.js";
import type { SafeLogger } from "../../ports/logger.js";

export const MAX_PEER_ID_CHARS = 128;
export const UNKNOWN_REQUEST_ID = "invalid";

interface CachedResponse {
  readonly digest: string;
  readonly raw: string;
}

function digestsJson(value: unknown): string {
  return createHash("sha256")
    .update(JSON.stringify(value) ?? "null", "utf8")
    .digest("hex");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isSurface(value: unknown): value is IpcSurface {
  return (
    typeof value === "string" &&
    (IPC_SURFACES as readonly string[]).includes(value)
  );
}

export function byteLength(value: string): number {
  return Buffer.byteLength(value, "utf8");
}

/** 每个通道只有声明的客户端 surface；服务端不接受调用方自报值。 */
export function clientSurfaceOf(channel: IpcChannel): IpcSurface {
  const surface = IPC_CHANNEL_POLICIES[channel].client_surfaces[0];
  if (surface === undefined) {
    throw new AppError("precondition_failed", "IPC 通道没有可用的客户端 surface");
  }
  return surface;
}

/** 无法解析请求时的兜底响应；request_id 用固定占位，不回显不可信输入。 */
export function failureRaw(
  requestId: string,
  code: ErrorCode,
  invalidFields: readonly string[] = [],
): string {
  const envelope: IpcResponseEnvelope = {
    protocol_version: IPC_PROTOCOL_VERSION,
    request_id: requestId,
    ok: false,
    code,
    invalid_fields: [...invalidFields],
  };
  return JSON.stringify(envelope);
}

/** 校验 peer 标识的形状以及该 surface 是否允许使用此通道。 */
export function validatePeerHandle(
  channel: IpcChannel,
  peer: IpcPeerHandle,
): void {
  if (
    typeof peer.peer_id !== "string" ||
    peer.peer_id.length < 1 ||
    peer.peer_id.length > MAX_PEER_ID_CHARS ||
    /[\u0000-\u001f\u007f]/u.test(peer.peer_id) ||
    !isSurface(peer.surface)
  ) {
    throw new AppError("invalid_request", "IPC peer 标识无效");
  }
  const policy = IPC_CHANNEL_POLICIES[channel];
  if (!policy.client_surfaces.includes(peer.surface)) {
    throw new AppError("forbidden", "该 surface 不能使用此 IPC 通道");
  }
}

/** 和平台无关的期限等待；超时只表示结果未知，不自动重发。 */
async function withinDeadline<T>(
  promise: Promise<T>,
  remainingMs: number,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          reject(new AppError("deadline_exceeded"));
        }, remainingMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

export interface IpcProtocolServerOptions {
  readonly channel: IpcChannel;
  readonly authenticate: IpcPeerAuthenticator;
  readonly handler: IpcHandler;
  readonly now: () => string;
  readonly limits?: Partial<IpcLimits> | undefined;
  readonly logger?: SafeLogger | undefined;
}

/**
 * 单通道服务端协议。
 *
 * `handle()` 接收一条已解码的原始请求字符串并返回响应字符串；
 * 所有拒绝都折叠成安全 envelope，不抛出到传输层。
 */
export class IpcProtocolServer {
  readonly channel: IpcChannel;
  readonly limits: IpcLimits;
  private readonly authenticate: IpcPeerAuthenticator["authenticate"];
  private readonly handler: IpcHandler;
  private readonly now: () => string;
  private readonly logger: SafeLogger | undefined;
  private readonly cache = new Map<string, CachedResponse>();

  constructor(options: IpcProtocolServerOptions) {
    this.channel = options.channel;
    this.authenticate = options.authenticate.authenticate.bind(
      options.authenticate,
    );
    this.handler = options.handler;
    this.now = options.now;
    this.limits = { ...DEFAULT_IPC_LIMITS, ...options.limits };
    this.logger = options.logger;
  }

  reset(): void {
    this.cache.clear();
  }

  async handle(peer: IpcPeerHandle, raw: string): Promise<string> {
    if (byteLength(raw) > this.limits.max_request_bytes) {
      this.reject(peer, undefined, "payload_too_large");
      return failureRaw(UNKNOWN_REQUEST_ID, "payload_too_large");
    }

    let decoded: unknown;
    try {
      decoded = JSON.parse(raw);
    } catch {
      return failureRaw(UNKNOWN_REQUEST_ID, "invalid_request");
    }
    const requestId =
      isRecord(decoded) && isRequestId(decoded.request_id)
        ? decoded.request_id
        : UNKNOWN_REQUEST_ID;
    const parsed = ipcRequestEnvelopeSchema.safeParse(decoded);
    if (!parsed.success) {
      return failureRaw(requestId, "invalid_request");
    }
    const request = parsed.data;
    if (request.protocol_version !== IPC_PROTOCOL_VERSION) {
      return failureRaw(request.request_id, "unsupported_protocol_version");
    }
    if (!methodsForChannel(this.channel).includes(request.method)) {
      this.reject(peer, request.method, "invalid_request");
      return failureRaw(request.request_id, "invalid_request");
    }

    let principal: IpcPrincipal;
    try {
      principal = this.authenticate({ channel: this.channel, peer });
    } catch (error) {
      const code = isAppError(error) ? error.code : "unauthenticated";
      this.reject(peer, request.method, code);
      return failureRaw(request.request_id, code);
    }

    const nowMs = Date.parse(this.now());
    const deadlineMs = Date.parse(request.deadline_at);
    if (!Number.isFinite(deadlineMs) || deadlineMs - nowMs <= 0) {
      return failureRaw(request.request_id, "deadline_exceeded");
    }
    if (deadlineMs - nowMs > this.limits.max_deadline_ms) {
      this.reject(peer, request.method, "invalid_request");
      return failureRaw(request.request_id, "invalid_request");
    }

    // 幂等按 peer + request_id；同一 id 必须对应同一方法与载荷字节。
    const key = `${peer.peer_id}\u0000${request.request_id}`;
    const digest = digestsJson({
      method: request.method,
      payload: request.payload,
    });
    const cached = this.cache.get(key);
    if (cached !== undefined) {
      if (cached.digest !== digest) {
        return failureRaw(request.request_id, "request_id_conflict");
      }
      // 命中即刷新：Map 的插入序在这里代表最近使用序，使容量上限淘汰最久未用项。
      this.cache.delete(key);
      this.cache.set(key, cached);
      this.logger?.info("ipc.replayed", {
        channel: this.channel,
        peer_surface: peer.surface,
        method: request.method,
      });
      return cached.raw;
    }

    try {
      const result = await withinDeadline(
        Promise.resolve(this.handler(principal, request)),
        deadlineMs - nowMs,
      );
      if (!isRecord(result)) {
        throw new AppError("internal_error");
      }
      const envelope: IpcResponseEnvelope = {
        protocol_version: IPC_PROTOCOL_VERSION,
        request_id: request.request_id,
        ok: true,
        result,
      };
      const responseRaw = JSON.stringify(envelope);
      if (byteLength(responseRaw) > this.limits.max_response_bytes) {
        this.reject(peer, request.method, "payload_too_large");
        return failureRaw(request.request_id, "payload_too_large");
      }
      this.remember(key, { digest, raw: responseRaw });
      return responseRaw;
    } catch (error) {
      const appError = toAppError(error);
      this.reject(peer, request.method, appError.code);
      const failure = failureRaw(
        request.request_id,
        appError.code,
        appError.invalidFields,
      );
      // 内部错误与超时的真实执行结果未知，不缓存，调用方必须查询核对。
      if (
        appError.code !== "internal_error" &&
        appError.code !== "deadline_exceeded"
      ) {
        this.remember(key, { digest, raw: failure });
      }
      return failure;
    }
  }

  private reject(
    peer: IpcPeerHandle,
    method: IpcMethod | undefined,
    code: ErrorCode,
  ): void {
    this.logger?.warn("ipc.rejected", {
      channel: this.channel,
      peer_surface: peer.surface,
      ...(method === undefined ? {} : { method }),
      code,
    });
  }

  private remember(key: string, response: CachedResponse): void {
    if (this.limits.idempotency_capacity <= 0) {
      return;
    }
    if (this.cache.size >= this.limits.idempotency_capacity) {
      const oldest = this.cache.keys().next().value;
      if (oldest !== undefined) {
        this.cache.delete(oldest);
      }
    }
    this.cache.set(key, response);
  }
}

/** 客户端侧响应校验；畸形响应折叠为 internal_error，不进入业务层。 */
export function decodeIpcResponse(
  raw: string,
  request: IpcRequestEnvelope,
  limits: IpcLimits,
): IpcResponseEnvelope {
  if (byteLength(raw) > limits.max_response_bytes) {
    throw new AppError("payload_too_large", "IPC 响应超过允许大小");
  }
  let decoded: unknown;
  try {
    decoded = JSON.parse(raw);
  } catch {
    throw new AppError("internal_error", "IPC 响应不符合协议");
  }
  const parsed = ipcResponseEnvelopeSchema.safeParse(decoded);
  if (!parsed.success || parsed.data.request_id !== request.request_id) {
    throw new AppError("internal_error", "IPC 响应不符合协议");
  }
  return parsed.data;
}
