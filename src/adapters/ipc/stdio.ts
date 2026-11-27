/**
 * 行协议 stdio 服务端（R5-b，Windows 命名管道宿主内）。
 *
 * 宿主 `pipe-bridge.ps1` 持有带自定义 DACL 的命名管道，把每条连接的
 * 「peer 标签行 + 请求行」转发到本进程 stdin，并把 stdout 的一行响应写回。
 * 因此本模块不监听任何 OS 资源，只复用 `ipcProtocol` 的校验、期限与幂等。
 *
 * stdout 必须只承载协议响应；探针与日志走 stderr（`emit` 的 Windows 模式）。
 */

import type { Readable, Writable } from "node:stream";
import { AppError } from "../../contracts/errors.js";
import {
  DEFAULT_IPC_LIMITS,
  type IpcChannel,
  type IpcLimits,
  type IpcSurface,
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
  MAX_PEER_ID_CHARS,
  UNKNOWN_REQUEST_ID,
  byteLength,
  clientSurfaceOf,
  failureRaw,
  validatePeerHandle,
} from "./ipcProtocol.js";

export interface StdioIpcHubOptions {
  readonly channel: IpcChannel;
  readonly authenticate: IpcPeerAuthenticator;
  readonly handler: IpcHandler;
  readonly now: () => string;
  readonly input: Readable;
  readonly output: Writable;
  readonly limits?: Partial<IpcLimits> | undefined;
  readonly logger?: SafeLogger | undefined;
}

/**
 * 单通道 stdio 服务端。
 *
 * 宿主按连接串行转发，因此这里也串行处理；响应顺序与请求顺序一致。
 * `stop()` 只解除监听并等待已入队请求完成，不结束调用方持有的流。
 */
export class StdioIpcHub implements IpcHub {
  readonly channel: IpcChannel;
  private readonly protocol: IpcProtocolServer;
  private readonly input: Readable;
  private readonly output: Writable;
  private readonly clientSurface: IpcSurface;
  private readonly logger: SafeLogger | undefined;
  private readonly maxBufferedBytes: number;
  private readonly onData = (chunk: string | Buffer): void => {
    this.consume(chunk.toString());
  };
  private readonly onEnd = (): void => {
    this.buffer = "";
    this.lines = [];
  };
  private buffer = "";
  private lines: string[] = [];
  private queue: Promise<void> = Promise.resolve();
  private started = false;

  constructor(options: StdioIpcHubOptions) {
    this.channel = options.channel;
    this.protocol = new IpcProtocolServer(options);
    this.input = options.input;
    this.output = options.output;
    this.clientSurface = clientSurfaceOf(options.channel);
    this.logger = options.logger;
    const limits = { ...DEFAULT_IPC_LIMITS, ...options.limits };
    this.maxBufferedBytes =
      limits.max_request_bytes + MAX_PEER_ID_CHARS + 4;
  }

  isOpen(): boolean {
    return this.started;
  }

  start(): Promise<void> {
    if (this.started) {
      return Promise.resolve();
    }
    this.started = true;
    this.input.setEncoding("utf8");
    this.input.on("data", this.onData);
    this.input.on("end", this.onEnd);
    this.logger?.info("ipc.started", { channel: this.channel });
    return Promise.resolve();
  }

  async stop(): Promise<void> {
    if (!this.started) {
      return;
    }
    this.started = false;
    this.input.off("data", this.onData);
    this.input.off("end", this.onEnd);
    this.input.pause();
    await this.queue;
    this.buffer = "";
    this.lines = [];
    this.protocol.reset();
    this.logger?.info("ipc.stopped", { channel: this.channel });
  }

  /** 服务端只有外部宿主连接；同进程装配请直接用内存传输。 */
  connect(_peer: IpcPeerHandle): IpcClient {
    throw new AppError(
      "precondition_failed",
      "stdio 传输不支持同进程客户端",
    );
  }

  private consume(chunk: string): void {
    this.buffer += chunk;
    let index = this.buffer.indexOf("\n");
    while (index >= 0) {
      this.lines.push(this.buffer.slice(0, index));
      this.buffer = this.buffer.slice(index + 1);
      index = this.buffer.indexOf("\n");
    }
    if (byteLength(this.buffer) > this.maxBufferedBytes) {
      // 超限行没有可信 request_id；拒绝后丢弃已缓存行，等待宿主重连。
      this.buffer = "";
      this.lines = [];
      this.logger?.warn("ipc.rejected", {
        channel: this.channel,
        code: "payload_too_large",
      });
      this.enqueueWrite(failureRaw(UNKNOWN_REQUEST_ID, "payload_too_large"));
      return;
    }
    while (this.lines.length >= 2) {
      const peerId = this.lines.shift();
      const raw = this.lines.shift();
      if (peerId === undefined || raw === undefined) {
        return;
      }
      this.enqueue(peerId, raw);
    }
  }

  private enqueue(peerId: string, raw: string): void {
    this.queue = this.queue
      .then(() => this.exchange(peerId, raw))
      .catch(() => {
        // exchange 已折叠协议错误；这里只吸收写流异常。
        this.logger?.warn("ipc.rejected", {
          channel: this.channel,
          code: "internal_error",
        });
      });
  }

  private async exchange(peerId: string, raw: string): Promise<void> {
    const peer: IpcPeerHandle = {
      peer_id: peerId,
      // surface 由通道策略决定，不读取宿主转发的自报值。
      surface: this.clientSurface,
    };
    try {
      validatePeerHandle(this.channel, peer);
    } catch {
      this.logger?.warn("ipc.rejected", {
        channel: this.channel,
        code: "unauthenticated",
      });
      await this.writeLine(failureRaw(UNKNOWN_REQUEST_ID, "unauthenticated"));
      return;
    }
    const response = await this.protocol.handle(peer, raw);
    await this.writeLine(response);
  }

  private enqueueWrite(raw: string): void {
    this.queue = this.queue
      .then(() => this.writeLine(raw))
      .catch(() => undefined);
  }

  private writeLine(raw: string): Promise<void> {
    return new Promise<void>((resolve) => {
      if (this.output.destroyed || this.output.writableEnded) {
        resolve();
        return;
      }
      this.output.write(`${raw}\n`, () => resolve());
    });
  }
}
