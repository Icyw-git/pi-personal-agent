import { spawn, type ChildProcessByStdio, type SpawnOptionsWithStdioTuple } from "node:child_process";
import { realpath, stat } from "node:fs/promises";
import { isAbsolute, relative, sep } from "node:path";
import type { Readable, Writable } from "node:stream";
import { AppError } from "../../contracts/errors.js";
import { CodexAppServerConnection } from "./appServerConnection.js";
import { createCodexAppServerDelegation, type CodexDelegationOptions } from "./appServerDelegation.js";

export interface CodexAppServerProcessOptions extends Omit<CodexDelegationOptions, "rpc"> {
  readonly executable: string;
  readonly profileDirectory: string;
  readonly workingDirectory: string;
}

type Launch = (
  executable: string, args: readonly string[], options: SpawnOptionsWithStdioTuple<"pipe", "pipe", "ignore">,
) => ChildProcessByStdio<Writable, Readable, null>;

export async function resolveCodexAppServerPaths(options: CodexAppServerProcessOptions) {
  if (![options.executable, options.profileDirectory, options.workingDirectory].every(isAbsolute)) {
    throw new AppError("invalid_request", "Codex 程序、配置和工作目录必须是绝对路径");
  }
  if (!(await stat(options.executable)).isFile() || !(await stat(options.workingDirectory)).isDirectory() ||
      !(await stat(options.profileDirectory)).isDirectory()) {
    throw new AppError("precondition_failed", "Codex 程序或目录不可用");
  }
  const profileDirectory = await realpath(options.profileDirectory);
  const snapshotRoots = new Map<string, string>();
  for (const [id, directory] of options.snapshotRoots) {
    if (!isAbsolute(directory)) throw new AppError("invalid_request", "Codex 快照目录必须是绝对路径");
    const snapshot = await realpath(directory);
    if (!(await stat(snapshot)).isDirectory()) throw new AppError("precondition_failed", "Codex 快照目录不可用");
    const offset = relative(snapshot, profileDirectory);
    if (!isAbsolute(offset) && offset !== ".." && !offset.startsWith(`..${sep}`)) {
      throw new AppError("scope_denied", "Codex 配置目录必须位于委派快照之外");
    }
    snapshotRoots.set(id, snapshot);
  }
  return { profileDirectory, snapshotRoots };
}

/** Opens a dedicated subprocess only when the host explicitly configures a Codex runner. */
export async function openCodexAppServerProcess(options: CodexAppServerProcessOptions, launch: Launch = spawn) {
  const { profileDirectory, snapshotRoots } = await resolveCodexAppServerPaths(options);
  const systemRoot = process.env.SystemRoot;
  const localAppData = process.platform === "win32" ? process.env.LOCALAPPDATA : undefined;
  const child = launch(options.executable, ["app-server", "--listen", "stdio://"], {
    cwd: options.workingDirectory,
    env: {
      CODEX_HOME: profileDirectory,
      ...(systemRoot === undefined ? {} : { SystemRoot: systemRoot }),
      // The native MXC backend needs this Windows runtime path to construct its sandbox.
      ...(localAppData === undefined ? {} : { LOCALAPPDATA: localAppData }),
    },
    stdio: ["pipe", "pipe", "ignore"], windowsHide: true, shell: false,
  });
  const rpc = new CodexAppServerConnection(child.stdout, child.stdin);
  const terminated = new Promise<void>((done) => {
    child.once("exit", () => done());
    child.once("close", () => done());
    child.once("error", () => rpc.close());
  });

  let closing: Promise<void> | undefined;
  const close = (): Promise<void> => closing ??= (async () => {
    rpc.close();
    child.stdin.end();
    try {
      if (await exitsWithin(terminated, 500)) return;
      child.kill();
      if (!await exitsWithin(terminated, 2_000)) {
        throw new AppError("shutdown_degraded", "Codex 子进程尚未确认退出");
      }
    } finally {
      child.stdin.destroy();
      child.stdout.destroy();
    }
  })();

  try {
    const runner = await createCodexAppServerDelegation({
      rpc, profileId: options.profileId, permissionProfile: options.permissionProfile, snapshotRoots,
    });
    return { runner, close };
  } catch (error) {
    await close();
    throw error;
  }
}

async function exitsWithin(exit: Promise<void>, ms: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      exit.then(() => true),
      new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), ms); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
