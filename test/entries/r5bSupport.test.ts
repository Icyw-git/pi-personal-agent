/**
 * R5-b 入口装配的平台选择。
 *
 * 这里只验证 env/平台分支与证据落点；真实管道与进程身份由 Windows
 * dev-smoke / 跨身份矩阵验证。
 */

import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  controlEndpoint,
  emit,
  handoffPath,
  requiredEnv,
  runnerEndpoint,
  transportKind,
} from "../../src/entries/r5b/support.js";

const platformDefault = process.platform === "win32" ? "stdio" : "unix";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("R5-b 传输选择", () => {
  it("未指定时按平台取默认值", () => {
    vi.stubEnv("PI_R5_TRANSPORT", "");
    expect(transportKind()).toBe(platformDefault);
  });

  it("显式值覆盖平台默认值，非法值直接失败", () => {
    vi.stubEnv("PI_R5_TRANSPORT", "unix");
    expect(transportKind()).toBe("unix");
    vi.stubEnv("PI_R5_TRANSPORT", "stdio");
    expect(transportKind()).toBe("stdio");
    vi.stubEnv("PI_R5_TRANSPORT", "named-pipe");
    expect(() => transportKind()).toThrow(/PI_R5_TRANSPORT/);
  });

  it("stdio 模式必须显式给出两个管道名", () => {
    vi.stubEnv("PI_R5_TRANSPORT", "stdio");
    vi.stubEnv("PI_R5_RUNNER_PIPE", "");
    vi.stubEnv("PI_R5_CONTROL_PIPE", "");
    expect(() => runnerEndpoint()).toThrow(/PI_R5_RUNNER_PIPE/);
    expect(() => controlEndpoint()).toThrow(/PI_R5_CONTROL_PIPE/);
    vi.stubEnv("PI_R5_RUNNER_PIPE", "\\\\.\\pipe\\pi-r5-runner");
    vi.stubEnv("PI_R5_CONTROL_PIPE", "\\\\.\\pipe\\pi-r5-control");
    expect(runnerEndpoint()).toBe("\\\\.\\pipe\\pi-r5-runner");
    expect(controlEndpoint()).toBe("\\\\.\\pipe\\pi-r5-control");
  });

  it("unix 模式保留 WSL 默认路径并允许覆盖", () => {
    vi.stubEnv("PI_R5_TRANSPORT", "unix");
    vi.stubEnv("PI_R5_RUNNER_SOCKET", "");
    vi.stubEnv("PI_R5_CONTROL_SOCKET", "");
    expect(runnerEndpoint()).toBe("/run/pi-r5/runner/broker.sock");
    expect(controlEndpoint()).toBe("/run/pi-r5/control/broker.sock");
    vi.stubEnv("PI_R5_RUNNER_SOCKET", "/tmp/custom-runner.sock");
    expect(runnerEndpoint()).toBe("/tmp/custom-runner.sock");
  });

  it("handoff 路径优先取 env，stdio 下缺失即失败", () => {
    vi.stubEnv("PI_R5_HANDOFF", "/tmp/handoff.json");
    expect(handoffPath()).toBe("/tmp/handoff.json");
    vi.stubEnv("PI_R5_HANDOFF", "");
    vi.stubEnv("PI_R5_TRANSPORT", "stdio");
    expect(() => handoffPath()).toThrow(/PI_R5_HANDOFF/);
    vi.stubEnv("PI_R5_TRANSPORT", "unix");
    expect(handoffPath()).toBe("/run/pi-r5/handoff/handoff.json");
  });
});

describe("R5-b 证据落点", () => {
  it("PI_R5_EMIT_FILE 时追加写入，不污染 stdout", () => {
    const root = mkdtempSync(join(tmpdir(), "pi-r5b-emit-"));
    const file = join(root, "evidence.jsonl");
    try {
      vi.stubEnv("PI_R5_EMIT_FILE", file);
      emit({ probe: "first", ok: true });
      emit({ probe: "second", ok: false });
      const lines = readFileSync(file, "utf8").trim().split("\n");
      expect(lines).toHaveLength(2);
      expect(JSON.parse(lines[0] ?? "{}")).toMatchObject({ probe: "first" });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("requiredEnv 拒绝空值", () => {
    vi.stubEnv("PI_R5_EMPTY", "");
    expect(() => requiredEnv("PI_R5_EMPTY")).toThrow(/PI_R5_EMPTY/);
  });
});
