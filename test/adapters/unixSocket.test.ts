/**
 * Unix socket 适配器的平台无关护栏。
 *
 * Windows 上 Node 不支持 AF_UNIX，真实收发在 WSL 内由 r5b 矩阵验证；
 * 这里只固定：路径与 surface 校验在触达文件系统之前完成。
 */

import { describe, expect, it } from "vitest";
import { AppError } from "../../src/contracts/errors.js";
import {
  UnixSocketIpcClient,
  UnixSocketIpcHub,
} from "../../src/adapters/ipc/unixSocket.js";

const authenticator = {
  authenticate: () => {
    throw new AppError("unauthenticated");
  },
};

const handler = () => ({ ok: true });

function hub(path: string): UnixSocketIpcHub {
  return new UnixSocketIpcHub({
    channel: "control_broker",
    authenticate: authenticator,
    handler,
    now: () => new Date().toISOString(),
    path,
  });
}

describe("unix socket 适配器", () => {
  it("拒绝相对路径和超长路径", () => {
    expect(() => hub("relative.sock")).toThrow(AppError);
    expect(() => hub(`/${"a".repeat(200)}.sock`)).toThrow(AppError);
    expect(() => hub("/run/pi-r5/control.sock")).not.toThrow();
  });

  it("客户端同样在连接前校验路径", () => {
    expect(
      () =>
        new UnixSocketIpcClient({
          channel: "control_broker",
          path: "no-slash.sock",
          peer_id: "peer",
        }),
    ).toThrow(AppError);
  });

  it("连接时只接受通道声明的客户端 surface", () => {
    const instance = hub("/run/pi-r5/control.sock");
    expect(() =>
      instance.connect({ peer_id: "peer", surface: "private_pi_runner" }),
    ).toThrow(AppError);
    expect(() =>
      instance.connect({ peer_id: "", surface: "control_plane" }),
    ).toThrow(AppError);
    expect(
      instance.connect({ peer_id: "peer", surface: "control_plane" }).peer_id,
    ).toBe("peer");
  });
});
