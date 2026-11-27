/**
 * R10 live soak：真实计时循环、健康文件与有界退出。
 *
 * E1-g-1 用注入的 SoakRuntime 确定性覆盖睡眠后 deadline 先到、gap 停止、
 * 关闭落盘失败、单实例与重复运行证据；两个真实计时用例保留。
 */

import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runLiveSoak, acquireSoakInstanceLock } from "../../src/entries/r10LiveSoak.js";
import { openPrivateDomainStore } from "../../src/infrastructure/sqlite/domainStore.js";
import { SystemSoakRuntime } from "../../src/infrastructure/systemSoakRuntime.js";
import { JsonLineSafeLogger } from "../../src/ports/logger.js";
import { makeAutomationId, makeSuggestionId } from "../../src/contracts/ids.js";
import type { SoakRuntime } from "../../src/ports/soakRuntime.js";

const roots: string[] = [];

afterEach(() => {
  while (roots.length > 0) {
    const root = roots.pop();
    if (root !== undefined) {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

function tempRoot(prefix: string): string {
  const root = mkdtempSync(join(tmpdir(), prefix));
  roots.push(root);
  return root;
}

async function waitFor(
  condition: () => boolean,
  label: string,
): Promise<void> {
  for (let attempt = 0; attempt < 400; attempt += 1) {
    if (condition()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`timed out waiting for ${label}`);
}

/** timer 在首个 tick 之前登记，因此还要等待首个 tick 的可观察结果。 */
async function waitForFirstTick(
  root: string,
  runtime: FakeSoakRuntime,
): Promise<void> {
  const logPath = join(root, "soak.jsonl");
  await waitFor(
    () =>
      runtime.timersRegistered &&
      (existsSync(join(root, "health.json")) ||
        (existsSync(logPath) &&
          readFileSync(logPath, "utf8").includes("command.failed"))),
    "first tick",
  );
}

/** 可脚本驱动的运行时；不注册真实 timer，也不读真实进程状态。 */
class FakeSoakRuntime implements SoakRuntime {
  private currentMs: number;
  private nextHandle = 1;
  private readonly intervals = new Map<number, () => void>();
  private readonly timeouts = new Map<
    number,
    { readonly milliseconds: number; readonly callback: () => void }
  >();
  private readonly signals = new Set<() => void>();
  readonly alive = new Set<number>();
  failReport = false;
  failHealth = false;
  failEvidence = false;
  evidenceWriteMs = 0;
  unsubscribed = 0;
  private readonly rss = 64 * 1024 * 1024;

  constructor(startMs: number) {
    this.currentMs = startMs;
  }

  nowMs(): number {
    return this.currentMs;
  }

  advance(ms: number): void {
    this.currentMs += ms;
  }

  setInterval(callback: () => void, milliseconds: number): unknown {
    void milliseconds;
    const handle = this.nextHandle;
    this.nextHandle += 1;
    this.intervals.set(handle, callback);
    return handle;
  }

  clearInterval(handle: unknown): void {
    if (typeof handle === "number") {
      this.intervals.delete(handle);
    }
  }

  setTimeout(callback: () => void, milliseconds: number): unknown {
    const handle = this.nextHandle;
    this.nextHandle += 1;
    this.timeouts.set(handle, { milliseconds, callback });
    return handle;
  }

  clearTimeout(handle: unknown): void {
    if (typeof handle === "number") {
      this.timeouts.delete(handle);
    }
  }

  onStopSignal(handler: () => void): () => void {
    this.signals.add(handler);
    return () => {
      if (this.signals.delete(handler)) {
        this.unsubscribed += 1;
      }
    };
  }

  rssBytes(): number {
    return this.rss;
  }

  isProcessAlive(pid: number): boolean {
    return this.alive.has(pid);
  }

  writeFileAtomic(path: string, content: string): void {
    if (this.failReport && path.endsWith("report.json")) {
      throw new Error("report write failed");
    }
    if (this.failHealth && path.endsWith("health.json")) {
      throw new Error("health write failed");
    }
    const isEvidence = path.includes(`${sep}runs${sep}`);
    if (this.failEvidence && isEvidence) {
      throw new Error("evidence write failed");
    }
    writeFileSync(path, content, { mode: 0o600 });
    if (isEvidence) {
      this.advance(this.evidenceWriteMs);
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

  get timersRegistered(): boolean {
    return this.intervals.size > 0 && this.timeouts.size > 0;
  }

  get timerCount(): number {
    return this.intervals.size + this.timeouts.size;
  }

  fireDeadline(): void {
    for (const [handle, timer] of [...this.timeouts]) {
      if (timer.milliseconds > 0) {
        this.timeouts.delete(handle);
        timer.callback();
      }
    }
  }

  fireImmediateTimeouts(): void {
    for (const [handle, timer] of [...this.timeouts]) {
      if (timer.milliseconds === 0) {
        this.timeouts.delete(handle);
        timer.callback();
      }
    }
  }

  fireInterval(): void {
    for (const callback of [...this.intervals.values()]) {
      callback();
    }
  }
}

describe("R10 live soak", () => {
  it("短时运行 tick、写健康/报告文件并有界退出", async () => {
    const root = tempRoot("pi-personal-agent-r10-live-");
    const report = await runLiveSoak({
      root,
      durationMs: 2_000,
      tickMs: 100,
    });

    expect(report.mode).toBe("local-only");
    expect(report.external_effects).toBe("none");
    expect(report.stop_reason).toBe("deadline");
    expect(report.requested_duration_ms).toBe(2_000);
    expect(report.continuous_window_completed).toBe(true);
    expect(report.ticks).toBeGreaterThanOrEqual(2);
    expect(report.failures).toBe(0);
    expect(report.gaps).toBe(0);
    expect(report.continuity_ok).toBe(true);
    expect(report.max_gap_ms).toBeLessThan(30_000);
    expect(report.shutdown_degraded).toBe(false);
    expect(report.run_id).toMatch(/^run_/);
    expect(existsSync(join(root, "health.json"))).toBe(true);
    expect(existsSync(join(root, "report.json"))).toBe(true);
    expect(readFileSync(join(root, "runs", `${report.run_id}.json`), "utf8")).toBe(
      readFileSync(join(root, "report.json"), "utf8"),
    );
    expect(existsSync(join(root, "soak.jsonl"))).toBe(true);
    expect(existsSync(join(root, "soak.pid"))).toBe(false);
    expect(existsSync(join(root, "stop"))).toBe(false);
    const health = JSON.parse(
      readFileSync(join(root, "health.json"), "utf8"),
    ) as { readonly continuity_ok?: boolean; readonly gaps?: number };
    expect(health.continuity_ok).toBe(true);
    expect(health.gaps).toBe(0);
  }, 10_000);

  it("健康与报告的建议计数不受列表上限影响", async () => {
    const root = tempRoot("pi-personal-agent-r10-count-");
    // 预置一个策略与 250 条建议；soak 会复用同一个数据根。
    const store = openPrivateDomainStore({
      dataRoot: root,
      clock: { now: () => "2026-11-18T00:00:00.000Z" },
      logger: new JsonLineSafeLogger({ sink: () => {} }),
    });
    try {
      store.transaction((tx) => {
        const policyId = makeAutomationId("automation_000001");
        tx.insertAutomationPolicy({
          policy_id: policyId,
          revision: 1,
          template_id: "synthetic_watch",
          state: "paused",
          account_ids: [],
          created_at: "2026-11-18T00:00:00.000Z",
          updated_at: "2026-11-18T00:00:00.000Z",
        });
        for (let index = 0; index < 250; index += 1) {
          tx.insertSuggestion({
            suggestion_id: makeSuggestionId(`suggestion_${String(index).padStart(6, "0")}`),
            revision: 1,
            policy_id: policyId,
            kind: "inbox_review",
            subject_kind: "inbox_item",
            subject_id: `inbox_${index}`,
            subject_revision: 1,
            dedupe_key: `soak:suggestion:${index}`,
            status: "proposed",
            proposed_at: "2026-11-18T00:00:00.000Z",
            updated_at: "2026-11-18T00:00:00.000Z",
          });
        }
      });
    } finally {
      store.close();
    }

    const runtime = new FakeSoakRuntime(1_700_000_000_000);
    const running = runLiveSoak({
      root,
      durationMs: 60_000,
      tickMs: 1_000,
      runtime,
    });
    await waitForFirstTick(root, runtime);
    const health = JSON.parse(
      readFileSync(join(root, "health.json"), "utf8"),
    ) as { readonly suggestions?: number };
    // 健康文件的建议数必须真实：列表接口上限 200 会把 250 少报成 200。
    expect(health.suggestions).toBeGreaterThanOrEqual(250);
    runtime.fireDeadline();
    const report = await running;
    expect(report.suggestions).toBeGreaterThanOrEqual(250);
    expect(report.shutdown_degraded).toBe(false);
  }, 10_000);

  it("stop 文件触发优雅停止并清理控制文件", async () => {
    const root = tempRoot("pi-personal-agent-r10-stop-");
    writeFileSync(join(root, "stop"), "stop\n", { mode: 0o600 });
    const report = await runLiveSoak({
      root,
      durationMs: 5_000,
      tickMs: 50,
    });
    expect(report.stop_reason).toBe("manual");
    expect(report.requested_duration_ms).toBe(5_000);
    expect(report.continuity_ok).toBe(true);
    expect(report.continuous_window_completed).toBe(false);
    expect(report.external_effects).toBe("none");
    expect(existsSync(join(root, "stop"))).toBe(false);
    expect(existsSync(join(root, "soak.pid"))).toBe(false);
    expect(existsSync(join(root, "report.json"))).toBe(true);
  }, 10_000);

  it("提前停止已请求时，到期回调不能把它改成完成", async () => {
    const root = tempRoot("pi-personal-agent-r10-stop-at-deadline-");
    const runtime = new FakeSoakRuntime(1_700_000_000_000);
    runtime.evidenceWriteMs = 25;
    const running = runLiveSoak({ root, durationMs: 2_000, tickMs: 1_000, runtime });
    await waitForFirstTick(root, runtime);

    runtime.advance(1_000);
    writeFileSync(join(root, "stop"), "stop\n", { mode: 0o600 });
    runtime.fireInterval();
    runtime.advance(1_000);
    runtime.fireDeadline();
    runtime.fireImmediateTimeouts();
    const report = await running;

    expect(report).toMatchObject({
      stop_reason: "manual",
      requested_duration_ms: 2_000,
      duration_ms: 2_000,
      continuity_ok: true,
      continuous_window_completed: false,
    });
    const evidence = JSON.parse(readFileSync(join(root, "runs", `${report.run_id}.json`), "utf8"));
    const latest = JSON.parse(readFileSync(join(root, "report.json"), "utf8"));
    expect(evidence).toEqual(report);
    expect(latest).toEqual(report);
  });

  it("睡眠越过整个窗口后 deadline 先到，不补 tick 且标记不连续", async () => {
    const root = tempRoot("pi-personal-agent-r10-sleep-");
    const runtime = new FakeSoakRuntime(1_700_000_000_000);
    const running = runLiveSoak({
      root,
      durationMs: 60_000,
      tickMs: 1_000,
      runtime,
    });
    await waitForFirstTick(root, runtime);

    runtime.advance(10 * 60_000);
    runtime.fireDeadline();
    const report = await running;

    expect(report.stop_reason).toBe("deadline");
    expect(report.ticks).toBe(1);
    expect(report.gaps).toBe(1);
    expect(report.max_gap_ms).toBe(600_000);
    expect(report.continuity_ok).toBe(false);
    expect(report.continuous_window_completed).toBe(false);
    expect(report.duration_ms).toBe(600_000);
    expect(report.shutdown_degraded).toBe(false);
    expect(runtime.unsubscribed).toBe(1);
    expect(runtime.timerCount).toBe(0);
    expect(existsSync(join(root, "soak.pid"))).toBe(false);
    expect(existsSync(join(root, "report.json"))).toBe(true);
  }, 10_000);

  it("时间断层超过上限时以 gap 停止，并保留已写入证据", async () => {
    const root = tempRoot("pi-personal-agent-r10-gap-");
    const runtime = new FakeSoakRuntime(1_700_000_000_000);
    const running = runLiveSoak({
      root,
      durationMs: 60 * 60_000,
      tickMs: 1_000,
      runtime,
    });
    await waitForFirstTick(root, runtime);

    runtime.advance(6 * 60_000);
    runtime.fireInterval();
    runtime.fireImmediateTimeouts();
    const report = await running;

    expect(report.stop_reason).toBe("gap");
    expect(report.ticks).toBe(1);
    expect(report.gaps).toBe(1);
    expect(report.max_gap_ms).toBe(360_000);
    expect(report.continuity_ok).toBe(false);
    expect(report.shutdown_degraded).toBe(false);
    expect(runtime.unsubscribed).toBe(1);
    expect(runtime.timerCount).toBe(0);
    expect(existsSync(join(root, "report.json"))).toBe(true);
  }, 10_000);

  it.each([false, true])("报告落盘失败时归档仍标记降级，健康文件也失败 %s", async (failHealth) => {
    const root = tempRoot("pi-personal-agent-r10-persist-");
    const runtime = new FakeSoakRuntime(1_700_000_000_000);
    runtime.failHealth = failHealth;
    runtime.failReport = true;
    runtime.evidenceWriteMs = 25;
    const running = runLiveSoak({
      root,
      durationMs: 60_000,
      tickMs: 1_000,
      runtime,
    });
    await waitForFirstTick(root, runtime);

    runtime.fireDeadline();
    const report = await running;

    expect(report.shutdown_degraded).toBe(true);
    expect(report.failures).toBe(failHealth ? 1 : 0);
    expect(runtime.unsubscribed).toBe(1);
    expect(runtime.timerCount).toBe(0);
    expect(existsSync(join(root, "report.json"))).toBe(false);
    expect(existsSync(join(root, "health.json"))).toBe(!failHealth);
    expect(existsSync(join(root, "soak.pid"))).toBe(false);
    const evidence = readdirSync(join(root, "runs"));
    expect(evidence).toHaveLength(1);
    const copied: unknown = JSON.parse(
      readFileSync(join(root, "runs", evidence[0] ?? ""), "utf8"),
    );
    expect(copied).toEqual(report);
    expect(report.duration_ms).toBe(0);
    expect(readFileSync(join(root, "soak.jsonl"), "utf8")).toContain(
      "soak.persist_failed",
    );
  }, 10_000);

  it("连续五次健康文件写入失败时停止并释放占位", async () => {
    const root = tempRoot("pi-personal-agent-r10-health-failures-");
    const runtime = new FakeSoakRuntime(1_700_000_000_000);
    runtime.failHealth = true;
    const running = runLiveSoak({ root, durationMs: 60_000, tickMs: 1_000, runtime });
    await waitForFirstTick(root, runtime);

    for (let count = 0; count < 4; count += 1) {
      runtime.advance(1_000);
      runtime.fireInterval();
      await Promise.resolve();
    }
    expect(runtime.timersRegistered).toBe(false);
    runtime.fireImmediateTimeouts();
    const report = await running;
    expect(report.stop_reason).toBe("failures");
    expect(report.failures).toBe(5);
    expect(report.shutdown_degraded).toBe(true);
    expect(report.continuous_window_completed).toBe(false);
    expect(runtime.timerCount).toBe(0);
    expect(existsSync(join(root, "soak.pid"))).toBe(false);
  }, 10_000);

  it("文件替换失败时清除本次原子写入的暂存文件", () => {
    const root = tempRoot("pi-personal-agent-r10-replace-failed-");
    const report = join(root, "report.json");
    mkdirSync(report);
    expect(() => new SystemSoakRuntime().writeFileAtomic(report, "{}")).toThrow();
    expect(readdirSync(root)).toEqual(["report.json"]);
  });

  it("证据副本落盘失败时报告仍写入并标记降级", async () => {
    const root = tempRoot("pi-personal-agent-r10-evidence-");
    const runtime = new FakeSoakRuntime(1_700_000_000_000);
    runtime.failEvidence = true;
    const running = runLiveSoak({
      root,
      durationMs: 60_000,
      tickMs: 1_000,
      runtime,
    });
    await waitForFirstTick(root, runtime);

    runtime.fireDeadline();
    const report = await running;

    expect(report.shutdown_degraded).toBe(true);
    expect(report.failures).toBe(0);
    expect(existsSync(join(root, "report.json"))).toBe(true);
    const persisted = JSON.parse(
      readFileSync(join(root, "report.json"), "utf8"),
    ) as { readonly shutdown_degraded?: boolean };
    expect(persisted.shutdown_degraded).toBe(true);
    expect(existsSync(join(root, "runs"))).toBe(true);
    expect(readdirSync(join(root, "runs"))).toHaveLength(0);
  }, 10_000);

  it("存活 pid 阻止第二个实例，陈旧 pid 被替换且不误删他人 pid", async () => {
    const root = tempRoot("pi-personal-agent-r10-instance-");
    const pidPath = join(root, "soak.pid");
    const runtime = new FakeSoakRuntime(1_700_000_000_000);
    writeFileSync(pidPath, "4242\n", { mode: 0o600 });
    runtime.alive.add(4242);

    await expect(
      runLiveSoak({ root, durationMs: 1_000, tickMs: 100, runtime }),
    ).rejects.toThrow(/soak already running/);
    expect(readFileSync(pidPath, "utf8")).toBe("4242\n");
    expect(existsSync(join(root, "report.json"))).toBe(false);

    runtime.alive.clear();
    const running = runLiveSoak({
      root,
      durationMs: 60_000,
      tickMs: 1_000,
      runtime,
    });
    await waitForFirstTick(root, runtime);
    writeFileSync(pidPath, "9999\n", { mode: 0o600 });
    runtime.fireDeadline();
    const report = await running;

    expect(report.stop_reason).toBe("deadline");
    expect(readFileSync(pidPath, "utf8")).toBe("9999\n");
  }, 10_000);

  it("AUDIT-08 原子占位：并发争用仅一个成功，陈旧与损坏占位可替换", () => {
    const root = tempRoot("pi-personal-agent-r10-atomic-");
    const pidPath = join(root, "soak.pid");
    const runtime = new FakeSoakRuntime(1_700_000_000_000);
    runtime.alive.add(1111);

    acquireSoakInstanceLock(runtime, pidPath, 1111);
    expect(readFileSync(pidPath, "utf8")).toBe("1111\n");

    expect(() => acquireSoakInstanceLock(runtime, pidPath, 2222)).toThrow(
      /soak already running/,
    );
    expect(readFileSync(pidPath, "utf8")).toBe("1111\n");
    // 同一 pid 也视为仍在运行，不会在同一进程内并行启动。
    expect(() => acquireSoakInstanceLock(runtime, pidPath, 1111)).toThrow(
      /soak already running/,
    );

    runtime.alive.delete(1111);
    acquireSoakInstanceLock(runtime, pidPath, 2222);
    expect(readFileSync(pidPath, "utf8")).toBe("2222\n");
    runtime.removeFile(pidPath);

    writeFileSync(pidPath, "not-a-pid\n", { mode: 0o600 });
    acquireSoakInstanceLock(runtime, pidPath, 3333);
    expect(readFileSync(pidPath, "utf8")).toBe("3333\n");
  });

  it("AUDIT-08 运行中第二实例被拒绝且不覆盖健康/报告", async () => {
    const root = tempRoot("pi-personal-agent-r10-second-");
    const runtime = new FakeSoakRuntime(1_700_000_000_000);
    const running = runLiveSoak({
      root,
      durationMs: 60_000,
      tickMs: 1_000,
      runtime,
    });
    await waitForFirstTick(root, runtime);
    const pidPath = join(root, "soak.pid");
    const heldPid = readFileSync(pidPath, "utf8");
    const heldHealth = readFileSync(join(root, "health.json"), "utf8");

    await expect(
      runLiveSoak({ root, durationMs: 60_000, tickMs: 1_000, runtime }),
    ).rejects.toThrow(/soak already running/);
    expect(readFileSync(pidPath, "utf8")).toBe(heldPid);
    expect(readFileSync(join(root, "health.json"), "utf8")).toBe(heldHealth);

    runtime.fireDeadline();
    const report = await running;
    expect(report.stop_reason).toBe("deadline");
    expect(existsSync(pidPath)).toBe(false);
  }, 10_000);

  it("AUDIT-08 初始化失败只释放自己的占位", async () => {
    const root = tempRoot("pi-personal-agent-r10-initfail-");
    // 用同名目录占住私有库路径，使初始化在占位取得之后失败。
    mkdirSync(join(root, "private-domain.sqlite"));
    const runtime = new FakeSoakRuntime(1_700_000_000_000);

    await expect(
      runLiveSoak({ root, durationMs: 1_000, tickMs: 100, runtime }),
    ).rejects.toThrow();
    expect(existsSync(join(root, "soak.pid"))).toBe(false);
    expect(existsSync(join(root, "report.json"))).toBe(false);
    expect(existsSync(join(root, "health.json"))).toBe(false);
  }, 10_000);

  it("按次证据只保留最近 20 份", async () => {
    const root = tempRoot("pi-personal-agent-r10-retain-");
    const runsDir = join(root, "runs");
    mkdirSync(runsDir, { recursive: true, mode: 0o700 });
    for (let index = 0; index < 25; index += 1) {
      writeFileSync(
        join(runsDir, `run_${String(index).padStart(3, "0")}.json`),
        "{}\n",
        { mode: 0o600 },
      );
    }
    const runtime = new FakeSoakRuntime(1_700_000_000_000);
    const running = runLiveSoak({
      root,
      durationMs: 60_000,
      tickMs: 1_000,
      runtime,
    });
    await waitForFirstTick(root, runtime);
    runtime.fireDeadline();
    const report = await running;

    const names = readdirSync(runsDir).sort();
    expect(names).toHaveLength(20);
    expect(names).toContain(`${report.run_id}.json`);
    expect(names[0]).toBe("run_006.json");
  }, 10_000);
});
