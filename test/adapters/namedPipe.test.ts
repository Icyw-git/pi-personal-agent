/**
 * Windows 命名管道客户端。
 *
 * 只固定客户端侧契约：路径形状、连接失败折叠、请求字节上限与关闭语义。
 * 管道的 DACL 由 C# 宿主创建，真实跨用户读写边界在 R5-b 跨身份矩阵验证。
 */

import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { AppError } from "../../src/contracts/errors.js";
import {
  IPC_PROTOCOL_VERSION,
  type IpcRequestEnvelope,
} from "../../src/contracts/ipc.js";
import {
  NamedPipeIpcClient,
  assertNamedPipePath,
} from "../../src/adapters/ipc/namedPipe.js";

function request(
  overrides: Partial<IpcRequestEnvelope> = {},
): IpcRequestEnvelope {
  return {
    protocol_version: IPC_PROTOCOL_VERSION,
    request_id: "req-0001",
    method: "workbench.get_deep_link_status",
    deadline_at: new Date(Date.now() + 10_000).toISOString(),
    payload: { link_ref: "link-1" },
    ...overrides,
  };
}

function capture(action: () => unknown): unknown {
  try {
    action();
    return undefined;
  } catch (error) {
    return error;
  }
}

function expectCode(value: unknown, code: string): void {
  expect(value).toBeInstanceOf(AppError);
  expect((value as AppError).code).toBe(code);
}

describe("命名管道路径", () => {
  it("接受本机管道名", () => {
    expect(() =>
      assertNamedPipePath("\\\\.\\pipe\\pi-r5-control-abc"),
    ).not.toThrow();
  });

  it("拒绝相对路径、远程管道、嵌套路径和控制字符", () => {
    for (const path of [
      "",
      "\\\\?\\pipe\\pi-r5",
      "\\\\host\\pipe\\pi-r5",
      "\\\\.\\pipe\\",
      "\\\\.\\pipe\\a\\b",
      "\\\\.\\pipe\\pi-r5\n",
      `\\\\.\\pipe\\${"a".repeat(300)}`,
    ]) {
      expectCode(
        capture(() => assertNamedPipePath(path)),
        "precondition_failed",
      );
    }
  });
});

describe("命名管道客户端", () => {
  it("构造时校验路径", () => {
    expect(
      () =>
        new NamedPipeIpcClient({
          channel: "control_broker",
          path: "relative.sock",
          peer_id: "peer-1",
        }),
    ).toThrow(AppError);
    expect(
      () =>
        new NamedPipeIpcClient({
          channel: "control_broker",
          path: "\\\\.\\pipe\\pi-r5-control",
          peer_id: "peer-1",
        }),
    ).not.toThrow();
  });

  it("连接不存在的管道折叠为 precondition_failed，不重试", async () => {
    const client = new NamedPipeIpcClient({
      channel: "control_broker",
      path: `\\\\.\\pipe\\pi-r5-missing-${randomUUID()}`,
      peer_id: "peer-1",
      timeoutMs: 500,
    });
    const error = await client.call(request()).catch((value: unknown) => value);
    expectCode(error, "precondition_failed");
  });

  it("请求超过字节上限时在本地拒绝", async () => {
    const client = new NamedPipeIpcClient({
      channel: "control_broker",
      path: "\\\\.\\pipe\\pi-r5-control",
      peer_id: "peer-1",
      limits: { max_request_bytes: 64 },
    });
    const error = await client
      .call(request({ payload: { link_ref: "x".repeat(200) } }))
      .catch((value: unknown) => value);
    expectCode(error, "payload_too_large");
  });

  it("close 后不再发起连接", async () => {
    const client = new NamedPipeIpcClient({
      channel: "control_broker",
      path: "\\\\.\\pipe\\pi-r5-control",
      peer_id: "peer-1",
    });
    client.close();
    expect(client.isOpen()).toBe(false);
    const error = await client.call(request()).catch((value: unknown) => value);
    expectCode(error, "precondition_failed");
  });
});
