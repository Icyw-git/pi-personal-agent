/**
 * R5-a 同进程内存 IPC。
 *
 * 它模拟“传输层认证 + 字节上限 + 期限 + 幂等”的协议行为，但不是 OS 隔离：
 * peer 身份由构造方声明，没有命名管道 ACL、用户身份或网络规则。
 * 协议校验集中在 `ipcProtocol`，Unix socket 传输复用同一套逻辑。
 */

import { AppError } from "../../contracts/errors.js";
import {
  DEFAULT_IPC_LIMITS,
  type IpcChannel,
  type IpcLimits,
  type IpcRequestEnvelope,
  type IpcResponseEnvelope,
} from "../../contracts/ipc.js";
import type {
  IpcClient,
  IpcHandler,
  IpcHub,
  IpcPeerAuthenticator,
  IpcPeerHandle,
} from "../../ports/ipc.js";
import type { SafeLogger } from "../../ports/logger.js";
import {
  IpcProtocolServer,
  byteLength,
  decodeIpcResponse,
  validatePeerHandle,
} from "./ipcProtocol.js";

export type InMemoryIpcHandler = IpcHandler;

export interface InMemoryIpcHubOptions {
  readonly channel: IpcChannel;
  readonly authenticate: IpcPeerAuthenticator;
  readonly handler: IpcHandler;
  readonly now: () => string;
  readonly limits?: Partial<IpcLimits> | undefined;
  readonly logger?: SafeLogger | undefined;
}

/**
 * 单个通道的内存 hub。
 *
 * `start()` 之前连接会被拒绝；`stop()` 之后所有客户端立即失效。
 * 关闭是有界的：没有残留 timer；正在执行的同步方法由调用方期限约束。
 */
export class InMemoryIpcHub implements IpcHub {
  readonly channel: IpcChannel;
  private readonly protocol: IpcProtocolServer;
  private readonly limits: IpcLimits;
  private readonly logger: SafeLogger | undefined;
  private started = false;

  constructor(options: InMemoryIpcHubOptions) {
    this.channel = options.channel;
    this.protocol = new IpcProtocolServer(options);
    this.limits = { ...DEFAULT_IPC_LIMITS, ...options.limits };
    this.logger = options.logger;
  }

  isOpen(): boolean {
    return this.started;
  }

  /** 内存传输没有异步准备阶段；本方法同步生效并返回已完成 promise。 */
  start(): Promise<void> {
    if (this.started) {
      return Promise.resolve();
    }
    this.started = true;
    this.logger?.info("ipc.started", { channel: this.channel });
    return Promise.resolve();
  }

  async stop(): Promise<void> {
    if (!this.started) {
      return;
    }
    this.started = false;
    this.protocol.reset();
    this.logger?.info("ipc.stopped", { channel: this.channel });
  }

  /** 只允许该通道声明的客户端 surface 连接。 */
  connect(peer: IpcPeerHandle): IpcClient {
    validatePeerHandle(this.channel, peer);
    return new InMemoryIpcClient(
      this.channel,
      peer,
      this.limits,
      () => this.started,
      (raw) => this.protocol.handle(peer, raw),
    );
  }
}

class InMemoryIpcClient implements IpcClient {
  constructor(
    readonly channel: IpcChannel,
    readonly peer: IpcPeerHandle,
    private readonly limits: IpcLimits,
    private readonly isHubOpen: () => boolean,
    private readonly send: (raw: string) => Promise<string>,
  ) {}

  get peer_id(): string {
    return this.peer.peer_id;
  }

  isOpen(): boolean {
    return this.isHubOpen();
  }

  async call(request: IpcRequestEnvelope): Promise<IpcResponseEnvelope> {
    if (!this.isHubOpen()) {
      throw new AppError("precondition_failed", "IPC 通道未启动");
    }
    const raw = JSON.stringify(request);
    if (byteLength(raw) > this.limits.max_request_bytes) {
      throw new AppError("payload_too_large", "IPC 请求超过允许大小");
    }
    return decodeIpcResponse(await this.send(raw), request, this.limits);
  }
}
