/**
 * E1-g-1：SoakRuntime 的系统实现。
 *
 * 组合真实定时器、SIGINT/SIGTERM、`process.kill(pid, 0)` 与原子文件写入；
 * 不改变进程 umask、不安装持久 watcher、不启动外部进程。
 */
import { renameSync, rmSync, writeFileSync } from "node:fs";
import type { SoakRuntime } from "../ports/soakRuntime.js";

export class SystemSoakRuntime implements SoakRuntime {
  nowMs(): number {
    return Date.now();
  }

  setInterval(callback: () => void, milliseconds: number): unknown {
    return setInterval(callback, milliseconds);
  }

  clearInterval(handle: unknown): void {
    clearInterval(handle as ReturnType<typeof setInterval>);
  }

  setTimeout(callback: () => void, milliseconds: number): unknown {
    return setTimeout(callback, milliseconds);
  }

  clearTimeout(handle: unknown): void {
    clearTimeout(handle as ReturnType<typeof setTimeout>);
  }

  onStopSignal(handler: () => void): () => void {
    process.once("SIGINT", handler);
    process.once("SIGTERM", handler);
    return () => {
      process.off("SIGINT", handler);
      process.off("SIGTERM", handler);
    };
  }

  rssBytes(): number {
    return process.memoryUsage().rss;
  }

  isProcessAlive(pid: number): boolean {
    try {
      process.kill(pid, 0);
      return true;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      return code === "EPERM";
    }
  }

  writeFileAtomic(path: string, content: string): void {
    const temporary = `${path}.tmp`;
    writeFileSync(temporary, content, { mode: 0o600 });
    try {
      renameSync(temporary, path);
    } catch (error) {
      try {
        rmSync(temporary, { force: true });
      } catch {
        // Keep the original write failure for the caller.
      }
      throw error;
    }
  }

  createFileExclusive(path: string, content: string): boolean {
    try {
      writeFileSync(path, content, { mode: 0o600, flag: "wx" });
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") {
        return false;
      }
      throw error;
    }
  }

  removeFile(path: string): void {
    rmSync(path, { force: true });
  }
}
