/**
 * Unix domain socket 传输（R5-b，Linux）。
 *
 * 与内存传输共用 `ipcProtocol` 的校验、期限与幂等逻辑；本文件只负责
 * 字节分帧、连接生命周期和 socket 文件权限。OS 身份边界来自：
 *   1. socket 所在目录的属主/权限（不可枚举、不可替换），
 *   2. socket 文件的 0660 + 专属组（只有该组 uid 能连接），
 *   3. 服务端进程以非 root 身份运行，且不读取任何调用方自报的 surface。
 *
 * 注意：Node 不暴露 SO_PEERCRED，peer_id 只是幂等与日志标签，不是身份证明；
 * 身份由谁能在文件系统上打开该 socket 决定。Windows 上 Node 不支持 AF_UNIX。
 */

import { chmodSync, chownSync, statSync, unlinkSync } from "node:fs";
import {
  createServer,
  connect as connectSocket,
  type Server,
  type Socket,
} from "node:net";
import { AppError } from "../../contracts/errors.js";
import {
  DEFAULT_IPC_DEADLINE_MS,
  DEFAULT_IPC_LIMITS,
  type IpcChannel,
  type IpcLimits,
  type IpcRequestEnvelope,
  type IpcResponseEnvelope,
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
  decodeIpcResponse,
  failureRaw,
  validatePeerHandle,
} from "./ipcProtocol.js";
import { roundTripLine } from "./lineTransport.js";

const NEWLINE = 0x0a;
const MAX_SOCKET_PATH_CHARS = 104;
const DEFAULT_SOCKET_MODE = 0o660;

function assertSocketPath(path: string): void {
  if (
    !path.startsWith("/") ||
    path.length > MAX_SOCKET_PATH_CHARS ||
    /[\u0000-\u001f\u007f]/u.test(path)
  ) {
    throw new AppError("precondition_failed", "IPC socket 路径无效");
  }
}

export interface UnixSocketIpcHubOptions {
  readonly channel: IpcChannel;
  readonly authenticate: IpcPeerAuthenticator;
  readonly handler: IpcHandler;
  readonly now: () => string;
  readonly path: string;
  /** socket 文件权限，默认 0660；不提供“所有用户可写”的开关。 */
  readonly socketMode?: number | undefined;
  /** 绑定的组；提供时在 listen 后 chown 到当前 uid + 该 gid。 */
  readonly socketGid?: number | undefined;
  readonly limits?: Partial<IpcLimits> | undefined;
  readonly logger?: SafeLogger | undefined;
}

/** 单通道 Unix socket 服务端。start 之前 connect 会失败，stop 后 socket 文件被移除。 */
export class UnixSocketIpcHub implements IpcHub {
  readonly channel: IpcChannel;
  private readonly path: string;
  private readonly mode: number;
  private readonly gid: number | undefined;
  private readonly protocol: IpcProtocolServer;
  private readonly clientSurface: IpcSurface;
  private readonly logger: SafeLogger | undefined;
  private readonly sockets = new Set<Socket>();
  private server: Server | undefined;
  private started = false;

  constructor(options: UnixSocketIpcHubOptions) {
    assertSocketPath(options.path);
    this.channel = options.channel;
    this.path = options.path;
    this.mode = options.socketMode ?? DEFAULT_SOCKET_MODE;
    this.gid = options.socketGid;
    this.protocol = new IpcProtocolServer(options);
    this.clientSurface = clientSurfaceOf(options.channel);
    this.logger = options.logger;
  }

  isOpen(): boolean {
    return this.started;
  }

  async start(): Promise<void> {
    if (this.started) {
      return;
    }
    await this.clearStaleSocket();
    await new Promise<void>((resolve, reject) => {
      const server = createServer({ allowHalfOpen: false }, (socket) => {
        this.accept(socket);
      });
      const onError = (): void => {
        server.close();
        reject(new AppError("precondition_failed", "IPC socket 监听失败"));
      };
      server.once("error", onError);
      server.listen(this.path, () => {
        server.off("error", onError);
        server.on("error", () => {
          // 已建立连接后的错误不改变监听状态；由 stop() 收尾。
        });
        try {
          chmodSync(this.path, this.mode);
          if (this.gid !== undefined) {
            const uid = typeof process.getuid === "function" ? process.getuid() : undefined;
            if (uid === undefined) {
              throw new AppError("precondition_failed", "当前平台无法设置 socket 属主");
            }
            chownSync(this.path, uid, this.gid);
          }
        } catch {
          server.close();
          this.removeSocketFile();
          reject(new AppError("precondition_failed", "IPC socket 权限设置失败"));
          return;
        }
        this.server = server;
        this.started = true;
        this.logger?.info("ipc.started", { channel: this.channel });
        resolve();
      });
    });
  }

  /**
   * 只清理“无人监听”的遗留 socket 文件（例如上一次被 SIGKILL）。
   * 若仍能连上，说明另一个实例还活着，拒绝启动而不是抢走路径。
   */
  private async clearStaleSocket(): Promise<void> {
    try {
      statSync(this.path);
    } catch {
      return;
    }
    const live = await new Promise<boolean>((resolve) => {
      const probe = connectSocket(this.path);
      let settled = false;
      const finish = (value: boolean): void => {
        if (settled) {
          return;
        }
        settled = true;
        probe.destroy();
        resolve(value);
      };
      probe.once("connect", () => finish(true));
      probe.once("error", () => finish(false));
    });
    if (live) {
      throw new AppError("precondition_failed", "IPC socket 已被其他实例占用");
    }
    this.removeSocketFile();
  }

  async stop(): Promise<void> {
    if (!this.started) {
      return;
    }
    this.started = false;
    this.protocol.reset();
    for (const socket of this.sockets) {
      socket.destroy();
    }
    this.sockets.clear();
    const server = this.server;
    this.server = undefined;
    if (server !== undefined) {
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
    }
    this.removeSocketFile();
    this.logger?.info("ipc.stopped", { channel: this.channel });
  }

  connect(peer: IpcPeerHandle): IpcClient {
    validatePeerHandle(this.channel, peer);
    return new UnixSocketIpcClient({
      channel: this.channel,
      path: this.path,
      peer_id: peer.peer_id,
      limits: this.protocol.limits,
    });
  }

  private removeSocketFile(): void {
    try {
      unlinkSync(this.path);
    } catch {
      // socket 文件已不存在或从未创建。
    }
  }

  private accept(socket: Socket): void {
    this.sockets.add(socket);
    socket.on("close", () => {
      this.sockets.delete(socket);
    });
    socket.on("error", () => {
      // 对端断开不升级为服务端错误；响应已写出或连接已失效。
    });

    const maxBuffered =
      this.protocol.limits.max_request_bytes + MAX_PEER_ID_CHARS + 4;
    let pending: Buffer[] = [];
    let pendingBytes = 0;
    let peerId: string | undefined;
    let dispatched = false;

    socket.on("data", (chunk: Buffer) => {
      if (dispatched) {
        return;
      }
      pendingBytes += chunk.length;
      if (pendingBytes > maxBuffered) {
        dispatched = true;
        this.reply(socket, failureRaw(UNKNOWN_REQUEST_ID, "payload_too_large"));
        return;
      }
      pending.push(chunk);
      let combined = Buffer.concat(pending);
      let index = combined.indexOf(NEWLINE);
      while (index >= 0 && !dispatched) {
        const line = combined.subarray(0, index).toString("utf8");
        combined = combined.subarray(index + 1);
        if (peerId === undefined) {
          peerId = line;
          index = combined.indexOf(NEWLINE);
          continue;
        }
        dispatched = true;
        void this.dispatch(socket, peerId, line);
        return;
      }
      pending = combined.length > 0 ? [combined] : [];
    });
  }

  private async dispatch(
    socket: Socket,
    peerId: string,
    raw: string,
  ): Promise<void> {
    const peer: IpcPeerHandle = {
      peer_id: peerId,
      // surface 由通道策略决定，不读取客户端自报值。
      surface: this.clientSurface,
    };
    try {
      validatePeerHandle(this.channel, peer);
    } catch {
      this.logger?.warn("ipc.rejected", {
        channel: this.channel,
        code: "unauthenticated",
      });
      this.reply(socket, failureRaw(UNKNOWN_REQUEST_ID, "unauthenticated"));
      return;
    }
    const response = await this.protocol.handle(peer, raw);
    this.reply(socket, response);
  }

  private reply(socket: Socket, raw: string): void {
    if (socket.destroyed) {
      return;
    }
    socket.end(`${raw}\n`);
  }
}

export interface UnixSocketIpcClientOptions {
  readonly channel: IpcChannel;
  readonly path: string;
  readonly peer_id: string;
  /** 传输层超时；默认与服务端默认期限一致，不替代请求自身的 deadline_at。 */
  readonly timeoutMs?: number | undefined;
  readonly limits?: Partial<IpcLimits> | undefined;
}

/**
 * 每次调用建立一条连接：请求一行（peer 标签 + 信封），响应一行。
 * 连接失败只折叠为 precondition_failed，不重试、不换通道。
 */
export class UnixSocketIpcClient implements IpcClient {
  readonly channel: IpcChannel;
  readonly peer_id: string;
  private readonly path: string;
  private readonly timeoutMs: number;
  private readonly limits: IpcLimits;
  private open = true;

  constructor(options: UnixSocketIpcClientOptions) {
    assertSocketPath(options.path);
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
