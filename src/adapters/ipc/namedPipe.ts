/**
 * Windows 命名管道客户端（R5-b，路线 B）。
 *
 * 服务端由 `scripts/r5b/windows/pipe-bridge.ps1` 创建：它用自定义
 * `PipeSecurity` 把管道限制给服务身份与一个明确的客户端 SID，再把行协议
 * 转发给常驻 Node 子进程。本文件只负责客户端连接与行协议。
 *
 * 与 Unix socket 的差异：Node 不能创建自定义 DACL，因此这里没有服务端；
 * 连接失败只折叠为 precondition_failed，不重试、不换通道。
 */

import {
  DEFAULT_IPC_DEADLINE_MS,
  DEFAULT_IPC_LIMITS,
  type IpcChannel,
  type IpcLimits,
  type IpcRequestEnvelope,
  type IpcResponseEnvelope,
} from "../../contracts/ipc.js";
import { AppError } from "../../contracts/errors.js";
import type { IpcClient } from "../../ports/ipc.js";
import { byteLength, decodeIpcResponse } from "./ipcProtocol.js";
import { roundTripLine } from "./lineTransport.js";

const PIPE_PREFIX = "\\\\.\\pipe\\";
const MAX_PIPE_PATH_CHARS = 256;

/** 只接受本机命名管道，拒绝远程管道、空名和控制字符。 */
export function assertNamedPipePath(path: string): void {
  const name = path.startsWith(PIPE_PREFIX)
    ? path.slice(PIPE_PREFIX.length)
    : "";
  if (
    name.length === 0 ||
    name.includes("\\") ||
    path.length > MAX_PIPE_PATH_CHARS ||
    /[\u0000-\u001f\u007f]/u.test(path)
  ) {
    throw new AppError("precondition_failed", "IPC 命名管道路径无效");
  }
}

export interface NamedPipeIpcClientOptions {
  readonly channel: IpcChannel;
  readonly path: string;
  readonly peer_id: string;
  /** 传输层超时；默认与服务端默认期限一致，不替代请求自身的 deadline_at。 */
  readonly timeoutMs?: number | undefined;
  readonly limits?: Partial<IpcLimits> | undefined;
}

/** 每次调用建立一条连接：peer 标签行 + 请求行，读取一行响应。 */
export class NamedPipeIpcClient implements IpcClient {
  readonly channel: IpcChannel;
  readonly peer_id: string;
  private readonly path: string;
  private readonly timeoutMs: number;
  private readonly limits: IpcLimits;
  private open = true;

  constructor(options: NamedPipeIpcClientOptions) {
    assertNamedPipePath(options.path);
    this.channel = options.channel;
    this.peer_id = options.peer_id;
    this.path = options.path;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_IPC_DEADLINE_MS;
    this.limits = { ...DEFAULT_IPC_LIMITS, ...options.limits };
  }

  isOpen(): boolean {
    return this.open;
  }

  close(): void {
    this.open = false;
  }

  async call(request: IpcRequestEnvelope): Promise<IpcResponseEnvelope> {
    if (!this.open) {
      throw new AppError("precondition_failed", "IPC 客户端已关闭");
    }
    const raw = JSON.stringify(request);
    if (byteLength(raw) > this.limits.max_request_bytes) {
      throw new AppError("payload_too_large", "IPC 请求超过允许大小");
    }
    const responseRaw = await roundTripLine(
      this.path,
      `${this.peer_id}\n${raw}\n`,
      {
        timeoutMs: this.timeoutMs,
        maxResponseBytes: this.limits.max_response_bytes,
      },
    );
    return decodeIpcResponse(responseRaw, request, this.limits);
  }
}
