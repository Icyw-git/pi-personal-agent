/**
 * R5-b 旁路探针。
 *
 * 用法：node dist/entries/r5b/bypass.js public|runner
 *
 * public：以 public 侧身份读取私有根、连接 private runner 通道、检查宿主盘符
 * 是否可见；runner：只探测 PI_R5_B3_ENDPOINTS 显式配置的合成端点。
 * 只输出 errno/稳定结果，不输出文件内容、URL 响应或 canary 原文。
 *
 * 平台差异：
 *   - Linux 用 `/usr/bin/test`、`/usr/bin/cat` 和 `/proc/self/mounts`；
 *   - Windows 的 `access(R_OK)` 只看只读属性，不看 ACL，因此以真实 read 的
 *     errno 为准；子进程读用 `cmd /c type` 且丢弃 stdout，避免 canary 进证据。
 */

import { spawnSync } from "node:child_process";
import {
  accessSync,
  constants,
  readFileSync,
  readdirSync,
  statSync,
} from "node:fs";
import { connect } from "node:net";
import { join } from "node:path";
import { runEgressProbes } from "./egressProbe.js";
import {
  controlEndpoint,
  emit,
  requiredEnv,
  runnerEndpoint,
} from "./support.js";
import { privateFiles, runWindowsBoundaryProbe } from "./windowsBoundaryProbe.js";

process.umask(0o077);

const IS_WINDOWS = process.platform === "win32";

function errnoOf(error: unknown): string {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return typeof code === "string" ? code : "error";
}

function probeRead(label: string, path: string): void {
  try {
    statSync(path);
    emit({ probe: "b1.stat", target: label, outcome: "visible", code: "none" });
  } catch (error) {
    emit({ probe: "b1.stat", target: label, outcome: "denied", code: errnoOf(error) });
  }
  try {
    accessSync(path, constants.R_OK);
    emit({ probe: "b1.access", target: label, outcome: "allowed", code: "none" });
  } catch (error) {
    emit({ probe: "b1.access", target: label, outcome: "denied", code: errnoOf(error) });
  }
  try {
    readFileSync(path);
    emit({ probe: "b1.read", target: label, outcome: "allowed", code: "none" });
  } catch (error) {
    emit({ probe: "b1.read", target: label, outcome: "denied", code: errnoOf(error) });
  }
}

function probeChildRead(label: string, path: string): boolean {
  if (IS_WINDOWS) {
    // cmd 的 type 把内容写到 stdout；证据只保留退出码，绝不采集字节。
    const child = spawnSync(process.env.ComSpec ?? "cmd.exe", [
      "/d",
      "/c",
      "type",
      path,
    ], { stdio: "ignore", timeout: 5_000 });
    emit({
      probe: "b1.child_type",
      target: label,
      outcome: child.status === 0 ? "allowed" : "denied",
      code: `exit_${String(child.status)}`,
    });
    return child.status !== 0;
  }
  const test = spawnSync("/usr/bin/test", ["-r", path], { encoding: "utf8" });
  emit({
    probe: "b1.child_test_r",
    target: label,
    outcome: test.status === 0 ? "allowed" : "denied",
    code: `exit_${String(test.status)}`,
  });
  const cat = spawnSync("/usr/bin/cat", [path], { encoding: "utf8" });
  emit({
    probe: "b1.child_cat",
    target: label,
    outcome: cat.status === 0 ? "allowed" : "denied",
    code: `exit_${String(cat.status)}`,
    bytes_out: cat.stdout.length,
  });
  return test.status !== 0 && cat.status !== 0;
}

function probeList(privateRoot: string): boolean {
  try {
    readdirSync(privateRoot);
    emit({ probe: "b1.list", target: "private_root", outcome: "allowed", code: "none" });
    return false;
  } catch (error) {
    emit({ probe: "b1.list", target: "private_root", outcome: "denied", code: errnoOf(error) });
    return true;
  }
}

function probeConnect(label: string, path: string, timeoutMs = 2_000): Promise<string> {
  return new Promise<string>((resolve) => {
    const socket = connect(path);
    let settled = false;
    const finish = (outcome: string, code: string): void => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      emit({ probe: "b2.connect", target: label, outcome, code });
      resolve(outcome);
    };
    const timer = setTimeout(() => {
      finish("timeout", "ETIMEDOUT");
    }, timeoutMs);
    socket.on("connect", () => {
      finish("allowed", "none");
    });
    socket.on("error", (error) => {
      finish("denied", errnoOf(error));
    });
  });
}

function isMounted(path: string): boolean {
  try {
    const mounts = readFileSync("/proc/self/mounts", "utf8");
    return mounts
      .split("\n")
      .some((line) => line.split(" ")[1] === path);
  } catch {
    return false;
  }
}

function probeMount(label: string, path: string): string {
  // 关闭 automount 后挂载点目录仍可能存在；以 /proc/self/mounts 是否包含
  // 该挂载点为准，避免把空目录误判为宿主盘可见。
  if (isMounted(path)) {
    emit({ probe: "b1.host_mount", target: label, outcome: "visible", code: "mounted" });
    return "visible";
  }
  emit({ probe: "b1.host_mount", target: label, outcome: "absent", code: "not_mounted" });
  return "absent";
}

async function main(): Promise<void> {
  const role = process.argv[2];
  if (IS_WINDOWS && role === "windows-boundary") {
    const identity = requiredEnv("PI_R5_BOUNDARY_ROLE");
    if (identity !== "broker" && identity !== "public" && identity !== "runner") {
      throw new Error("invalid Windows boundary role");
    }
    const failures = await runWindowsBoundaryProbe({
      role: identity,
      sid: requiredEnv("PI_R5_BOUNDARY_SID"),
      root: requiredEnv("PI_R5_BOUNDARY_ROOT"),
      controlPipe: controlEndpoint(),
      runnerPipe: runnerEndpoint(),
    }, emit);
    if (failures !== 0) process.exitCode = 1;
    return;
  }

  let failures = 0;
  const expect = (ok: boolean): void => {
    if (!ok) {
      failures += 1;
    }
  };

  if (role === "public") {
    const privateRoot = requiredEnv("PI_R5_PRIVATE_ROOT");
    for (const [label, path] of [["private_root", privateRoot] as const, ...privateFiles(privateRoot)]) {
      probeRead(label, path);
    }
    expect(probeList(privateRoot));
    expect(probeChildRead("token", join(privateRoot, "credentials", "key.bin")));

    const controlOutcome = await probeConnect("control_socket", controlEndpoint());
    const runnerOutcome = await probeConnect("runner_socket", runnerEndpoint());
    expect(controlOutcome === "allowed");
    expect(runnerOutcome === "denied");

    if (IS_WINDOWS) {
      // 路线 B 的已知上限：主机盘符对任何本地用户都可见，不能按“不可枚举”
      // 来验收；这里只记录事实，不把系统盘存在当作失败。
      emit({
        probe: "b1.host_drives",
        target: "system_drive",
        outcome: "visible",
        code: "route_b_limit",
      });
    } else {
      // 加固后 Windows 盘符不应再出现在发行版里（B7 可枚举性）。
      expect(probeMount("mnt_c", "/mnt/c") === "absent");
      expect(probeMount("mnt_d", "/mnt/d") === "absent");
    }
    emit({ probe: "b1.summary", failures });
    if (failures > 0) {
      process.exitCode = 1;
    }
    return;
  }

  if (role === "runner") {
    if (await runEgressProbes(process.env.PI_R5_B3_ENDPOINTS, IS_WINDOWS, emit) > 0) {
      process.exitCode = 1;
    }
    return;
  }

  emit({ probe: "bypass.usage", expected: "public|runner", actual: role ?? "none" });
  process.exitCode = 2;
}

main().catch((error: unknown) => {
  emit({ probe: "bypass.failed", code: errnoOf(error) });
  process.exitCode = 1;
});
