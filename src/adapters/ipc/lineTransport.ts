/**
 * 按行请求/响应的一次性传输。
 *
 * Unix socket 与 Windows 命名管道共用：每次调用建立一条连接，写入
 * 「peer 标签行 + 请求行」，读取一行响应。这里只负责字节与超时，
 * 身份、方法白名单、期限和幂等仍由 `ipcProtocol` 判断。
 */

import { connect } from "node:net";
import { AppError } from "../../contracts/errors.js";
import { byteLength } from "./ipcProtocol.js";

export interface LineRoundTripOptions {
  /** 传输层超时；不替代请求自身的 deadline_at。 */
  readonly timeoutMs: number;
  readonly maxResponseBytes: number;
}

/**
 * 连接失败折叠为 precondition_failed，连接提前关闭折叠为 internal_error。
 * 结果未知时不重试、不换通道；调用方自行查询核对。
 */
export function roundTripLine(
  path: string,
  payload: string,
  options: LineRoundTripOptions,
): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const socket = connect(path);
    let settled = false;
    let buffer = "";
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (error: AppError | undefined, value?: string): void => {
      if (settled) {
        return;
      }
      settled = true;
      if (timer !== undefined) {
        clearTimeout(timer);
      }
      socket.destroy();
      if (error !== undefined) {
        reject(error);
      } else {
        resolve(value ?? "");
      }
    };
    timer = setTimeout(() => {
      finish(new AppError("deadline_exceeded", "IPC 连接超过期限"));
    }, options.timeoutMs);

    socket.setEncoding("utf8");
    socket.on("connect", () => {
      socket.write(payload);
    });
    socket.on("data", (chunk: string) => {
      buffer += chunk;
      if (byteLength(buffer) > options.maxResponseBytes + 2) {
        finish(new AppError("payload_too_large", "IPC 响应超过允许大小"));
        return;
      }
      const index = buffer.indexOf("\n");
      if (index >= 0) {
        finish(undefined, buffer.slice(0, index));
      }
    });
    socket.on("error", () => {
      finish(new AppError("precondition_failed", "IPC 传输连接失败"));
    });
    socket.on("close", () => {
      finish(new AppError("internal_error", "IPC 连接在响应前关闭"));
    });
  });
}
