/**
 * R5-b 进程入口的共用装配。
 *
 * 两种宿主：
 *   - Linux 一次性实验发行版：每个 unit 一个用户，通过 0660 Unix socket 通信；
 *   - Windows 主机路线 B：每个 unit 一个临时本地用户，C# 宿主创建带自定义
 *     DACL 的命名管道，并把行协议转发到常驻 Node 子进程的 stdin/stdout。
 *
 * 传输选择由 `PI_R5_TRANSPORT` 显式指定；未指定时按平台取默认值，
 * 使 WSL 里已有的脚本行为保持不变。
 */

import { appendFileSync } from "node:fs";
import { JsonLineSafeLogger } from "../../ports/logger.js";

export type R5bTransport = "unix" | "stdio";

/** 这些只是 Linux 默认值；Windows 上必须用 env 指向实际管道与目录。 */
const WSL_RUNNER_SOCKET = "/run/pi-r5/runner/broker.sock";
const WSL_CONTROL_SOCKET = "/run/pi-r5/control/broker.sock";
const WSL_HANDOFF = "/run/pi-r5/handoff/handoff.json";

export function transportKind(): R5bTransport {
  const explicit = process.env.PI_R5_TRANSPORT;
  if (explicit === "unix" || explicit === "stdio") {
    return explicit;
  }
  if (explicit !== undefined && explicit.length > 0) {
    throw new Error(`invalid PI_R5_TRANSPORT ${explicit}`);
  }
  return process.platform === "win32" ? "stdio" : "unix";
}

export function runnerEndpoint(): string {
  if (transportKind() === "stdio") {
    return requiredEnv("PI_R5_RUNNER_PIPE");
  }
  const value = process.env.PI_R5_RUNNER_SOCKET;
  return value !== undefined && value.length > 0 ? value : WSL_RUNNER_SOCKET;
}

export function controlEndpoint(): string {
  if (transportKind() === "stdio") {
    return requiredEnv("PI_R5_CONTROL_PIPE");
  }
  const value = process.env.PI_R5_CONTROL_SOCKET;
  return value !== undefined && value.length > 0 ? value : WSL_CONTROL_SOCKET;
}

export function handoffPath(): string {
  const value = process.env.PI_R5_HANDOFF;
  if (value !== undefined && value.length > 0) {
    return value;
  }
  if (transportKind() === "stdio") {
    throw new Error("missing env PI_R5_HANDOFF");
  }
  return WSL_HANDOFF;
}

/**
 * 证据/探针记录默认走 stdout；standalone 下的安全日志走 stderr，分开采集。
 * stdio 宿主里 stdout 是协议响应通道，因此该模式默认改走 stderr；
 * 两者都可以用 `PI_R5_EMIT_FILE` 改写到独立证据文件。
 */
export function emit(record: Readonly<Record<string, unknown>>): void {
  const line = `${JSON.stringify(record)}\n`;
  const file = process.env.PI_R5_EMIT_FILE;
  if (file !== undefined && file.length > 0) {
    appendFileSync(file, line);
    return;
  }
  const explicit = process.env.PI_R5_EMIT_STREAM;
  const stream =
    explicit === "stdout" || (explicit === undefined && transportKind() === "unix")
      ? process.stdout
      : process.stderr;
  stream.write(line);
}

export function requiredEnv(name: string): string {
  const value = process.env[name];
  if (value === undefined || value.length === 0) {
    throw new Error(`missing env ${name}`);
  }
  return value;
}

export function requiredId(name: string): number {
  const raw = requiredEnv(name);
  const value = Number.parseInt(raw, 10);
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error(`invalid id env ${name}`);
  }
  return value;
}

export function createLogger(): JsonLineSafeLogger {
  const file = process.env.PI_R5_LOG_FILE;
  if (file !== undefined && file.length > 0) {
    return new JsonLineSafeLogger({
      sink: (line) => appendFileSync(file, `${line}\n`),
    });
  }
  // 默认 sink 写 stderr；不把日志混进证据 stdout。
  return new JsonLineSafeLogger();
}

/** 有界关闭：超过 5 s 仍未完成则按失败退出，不假装已关闭。 */
export function onShutdown(
  stop: () => Promise<void>,
  label: string,
): void {
  let stopping = false;
  const handle = (signal: string): void => {
    if (stopping) {
      return;
    }
    stopping = true;
    emit({ probe: "shutdown.begin", unit: label, signal });
    const watchdog = setTimeout(() => {
      emit({ probe: "shutdown.watchdog", unit: label, clean: false });
      process.exit(1);
    }, 5_000);
    watchdog.unref();
    void stop().then(
      () => {
        clearTimeout(watchdog);
        process.exit(0);
      },
      () => {
        clearTimeout(watchdog);
        process.exit(1);
      },
    );
  };
  process.on("SIGTERM", () => {
    handle("SIGTERM");
  });
  process.on("SIGINT", () => {
    handle("SIGINT");
  });
  // Windows 没有可被 JS 捕获的跨会话 SIGTERM；宿主关闭 stdin 作为优雅停止信号。
  if (transportKind() === "stdio") {
    process.stdin.on("end", () => {
      handle("stdin_end");
    });
  }
}
