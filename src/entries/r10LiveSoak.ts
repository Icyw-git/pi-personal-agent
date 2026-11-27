/**
 * R10 本地-only 真实计时 soak。
 *
 * 默认运行 24 小时，每 60 秒 tick 一次；只使用本地私有库与确定性建议，
 * 不接飞书、不开 HTTP、不调用模型或业务连接器。通知只写入本地
 * Delivery/outbox，供工作台查看，不做外部投递。
 *
 * 用法：
 *   node dist/entries/r10LiveSoak.js [--minutes 1440] [--seconds 3] [--root <绝对路径>] [--tick-ms 60000]
 *
 * E1-g-1 起，时间、定时器、停止信号、内存读数、进程存活与原子写入都经
 * `SoakRuntime` 注入；默认使用系统实现，测试可确定性驱动睡眠、gap 与落盘失败。
 * 每次运行写入 `report.json`、`health.json` 与 `runs/<run_id>.json`（最多保留 20 份）；
 * pid 占位在初始化前原子创建，只清理本进程写入的 pid。
 *
 * 这是 L0/L1 本地运行证据，不是 L3 真实常驻报告；真实推送、监听与自启动
 * 需要单独授权。
 */

import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { AutomationService } from "../application/automationService.js";
import { SchedulerService } from "../application/schedulerService.js";
import { createServices } from "../application/services.js";
import {
  DEFAULT_STORE_LIMITS,
  type LocalWorkbenchActor,
} from "../contracts/common.js";
import { isAppError } from "../contracts/errors.js";
import type { SchedulerProfile } from "../domain/scheduler.js";
import { CryptoIdGenerator } from "../infrastructure/cryptoIds.js";
import { openPrivateDomainStore } from "../infrastructure/sqlite/domainStore.js";
import { SystemSoakRuntime } from "../infrastructure/systemSoakRuntime.js";
import { SystemClock } from "../infrastructure/systemClock.js";
import { JsonLineSafeLogger } from "../ports/logger.js";
import type { SoakRuntime } from "../ports/soakRuntime.js";

process.umask(0o077);

const ACTOR: LocalWorkbenchActor = {
  actor_id: "r10-live-soak",
  surface: "local_workbench",
  verified: true,
};

const PROFILE: SchedulerProfile = {
  templateId: "synthetic_watch",
  cadenceMs: 60 * 60 * 1000,
  lookaheadMs: 24 * 60 * 60 * 1000,
  waitingFollowUpMs: 24 * 60 * 60 * 1000,
  misfireGraceMs: 15 * 60 * 1000,
  dailySuggestionBudget: 3,
};

const POLICY_SCHEDULE = {
  cadence_ms: 60 * 60 * 1000,
  lookahead_ms: 24 * 60 * 60 * 1000,
  waiting_follow_up_ms: 24 * 60 * 60 * 1000,
  misfire_grace_ms: 15 * 60 * 1000,
  daily_suggestion_budget: 3,
  quiet_hours: {
    start_minute: 22 * 60,
    end_minute: 7 * 60,
    time_zone: "Asia/Shanghai",
  },
};

const MAX_DURATION_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_CONSECUTIVE_FAILURES = 5;
/** 睡眠/挂起造成的时间断层：超过 5 分钟直接停止，避免把中断运行当成连续 soak。 */
const GAP_STOP_MS = 5 * 60 * 1000;
const MIN_GAP_THRESHOLD_MS = 30_000;
/** 每次运行保留一份独立报告副本；超过上限只删除最旧的副本。 */
const EVIDENCE_DIR_NAME = "runs";
const MAX_EVIDENCE_REPORTS = 20;
/** 陈旧占位回收的最多尝试次数；持续争用则失败关闭。 */
const ACQUIRE_ATTEMPTS = 3;

export interface LiveSoakOptions {
  readonly root?: string | undefined;
  readonly durationMs?: number | undefined;
  readonly tickMs?: number | undefined;
  /** 测试可注入确定性时间、定时器与落盘动作；缺省使用真实进程运行时。 */
  readonly runtime?: SoakRuntime | undefined;
}

export interface LiveSoakReport {
  readonly run_id: string;
  readonly started_at: string;
  readonly stopped_at: string;
  readonly stop_reason: "deadline" | "signal" | "manual" | "failures" | "gap";
  readonly duration_ms: number;
  readonly requested_duration_ms: number;
  readonly tick_ms: number;
  readonly ticks: number;
  readonly failures: number;
  readonly gaps: number;
  readonly max_gap_ms: number;
  readonly continuity_ok: boolean;
  readonly continuous_window_completed: boolean;
  readonly occurrences: number;
  readonly produced: number;
  readonly suggestions: number;
  readonly deliveries: number;
  readonly pending_outbox: number;
  readonly rss_bytes: number;
  readonly mode: "local-only";
  readonly external_effects: "none";
  /** report/健康/证据副本任一落盘失败时为 true；不改变已产生的本地业务事实。 */
  readonly shutdown_degraded: boolean;
}

function formatShanghai(iso: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(new Date(iso));
  const value = (type: string): string =>
    parts.find((part) => part.type === type)?.value ?? "00";
  return `${value("year")}-${value("month")}-${value("day")} ${value("hour")}:${value("minute")}`;
}

function seedIfEmpty(
  deps: ReturnType<typeof buildDeps>,
  services: ReturnType<typeof createServices>,
  automations: AutomationService,
  now: string,
): void {
  const policies = deps.store.read((tx) => tx.listAutomationPolicies());
  if (policies.length > 0) {
    return;
  }
  automations.register(ACTOR, {
    template_id: PROFILE.templateId,
    account_ids: [],
    schedule: POLICY_SCHEDULE,
  });
  const dueAt = new Date(Date.parse(now) + 6 * 60 * 60 * 1000).toISOString();
  const due = services.inbox.capturePrivate(ACTOR, {
    request_id: "req-r10-live-due",
    content: `title: 合成 live soak 截止项\ndue: ${formatShanghai(dueAt)}\ntimezone: Asia/Shanghai`,
  });
  const triaged = services.inbox.triage(ACTOR, {
    inbox_item_id: due.inbox_item_id,
    expected_revision: due.revision,
  });
  if (triaged.candidate === undefined) {
    throw new Error("live soak triage should create a candidate");
  }
  services.commitments.confirm(ACTOR, {
    commitment_id: triaged.candidate.commitment_id,
    expected_revision: triaged.candidate.revision,
  });
  services.inbox.capturePrivate(ACTOR, {
    request_id: "req-r10-live-inbox",
    content: "合成 live soak 收集项：待整理材料",
  });
}

function buildDeps(root: string, logger: JsonLineSafeLogger) {
  const clock = new SystemClock();
  const store = openPrivateDomainStore({
    dataRoot: root,
    clock,
    logger,
    limits: DEFAULT_STORE_LIMITS,
  });
  return {
    store,
    clock,
    ids: new CryptoIdGenerator(),
    logger,
    limits: DEFAULT_STORE_LIMITS,
  };
}

function readPid(path: string): number | undefined {
  try {
    const value = Number.parseInt(readFileSync(path, "utf8").trim(), 10);
    return Number.isInteger(value) && value > 0 ? value : undefined;
  } catch {
    return undefined;
  }
}

/**
 * 原子取得单实例占位。
 *
 * 使用仅当文件不存在才成功的创建操作，消除“先检查 pid、初始化后再普通写
 * pid”的竞争窗口：多个进程同时启动时只有一个能创建成功。已存在占位时，
 * 存活持有者（包括本进程）直接失败关闭；陈旧或损坏占位在确认内容未变后
 * 删除并重试，最多 `ACQUIRE_ATTEMPTS` 次，持续争用则不启动。
 */
export function acquireSoakInstanceLock(
  runtime: SoakRuntime,
  pidPath: string,
  ownPid: number,
): void {
  for (let attempt = 0; attempt < ACQUIRE_ATTEMPTS; attempt += 1) {
    if (runtime.createFileExclusive(pidPath, `${ownPid}\n`)) {
      return;
    }
    const holder = readPid(pidPath);
    if (holder === undefined) {
      // 存在但无法解析：视为损坏占位，删除后重试。
      runtime.removeFile(pidPath);
      continue;
    }
    if (holder === ownPid || runtime.isProcessAlive(holder)) {
      throw new Error(`soak already running (pid ${holder})`);
    }
    // 再读一次，避免删除刚刚被其他实例替换掉的占位。
    if (readPid(pidPath) === holder) {
      runtime.removeFile(pidPath);
    }
  }
  throw new Error("soak instance lock contention");
}

/** 只清理本进程写入的 pid，避免并发启动后误删新实例的控制文件。 */
function removeOwnedPid(
  runtime: SoakRuntime,
  pidPath: string,
  ownPid: number,
): void {
  if (readPid(pidPath) === ownPid) {
    runtime.removeFile(pidPath);
  }
}

/** 释放失败路径上的占位；清理异常不覆盖原始错误。 */
function releaseSoakInstanceLock(
  runtime: SoakRuntime,
  pidPath: string,
  ownPid: number,
): void {
  try {
    removeOwnedPid(runtime, pidPath, ownPid);
  } catch {
    // 占位清理失败不改变初始化错误。
  }
}

/** 保留最近 `MAX_EVIDENCE_REPORTS` 份按次报告；删除失败只影响旧证据。 */
function pruneEvidence(runtime: SoakRuntime, directory: string): void {
  let names: string[];
  try {
    names = readdirSync(directory)
      .filter((name) => name.endsWith(".json"))
      .sort();
  } catch {
    return;
  }
  const excess = names.length - MAX_EVIDENCE_REPORTS;
  for (let index = 0; index < excess; index += 1) {
    const name = names[index];
    if (name === undefined) {
      continue;
    }
    try {
      runtime.removeFile(join(directory, name));
    } catch {
      // 旧证据删除失败不改变本次运行结论。
    }
  }
}

export async function runLiveSoak(
  options: LiveSoakOptions = {},
): Promise<LiveSoakReport> {
  const durationMs = options.durationMs ?? 24 * 60 * 60 * 1000;
  const tickMs = options.tickMs ?? 60_000;
  if (
    !Number.isFinite(durationMs) ||
    durationMs <= 0 ||
    durationMs > MAX_DURATION_MS
  ) {
    throw new Error("duration must be in (0, 7d]");
  }
  if (!Number.isInteger(tickMs) || tickMs < 10 || tickMs > 60_000) {
    throw new Error("tickMs must be an integer in 10..60000");
  }
  const root = resolve(
    options.root ?? join(process.cwd(), ".private-data", "r10-soak"),
  );
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const logPath = join(root, "soak.jsonl");
  const healthPath = join(root, "health.json");
  const reportPath = join(root, "report.json");
  const pidPath = join(root, "soak.pid");
  const stopPath = join(root, "stop");
  const logger = new JsonLineSafeLogger({
    sink: (line) => appendFileSync(logPath, `${line}\n`, { mode: 0o600 }),
  });
  const runtime = options.runtime ?? new SystemSoakRuntime();
  // AUDIT-08：初始化前先原子取得单实例占位；失败只释放自己的占位。
  acquireSoakInstanceLock(runtime, pidPath, process.pid);

  let deps: ReturnType<typeof buildDeps>;
  let services: ReturnType<typeof createServices>;
  let automations: AutomationService;
  let scheduler: SchedulerService;
  let runId: string;
  let startedAt: string;
  let startedMs: number;
  try {
    deps = buildDeps(root, logger);
    services = createServices(deps);
    automations = new AutomationService(deps);
    scheduler = new SchedulerService({
      deps,
      inbox: services.inbox,
      profiles: [PROFILE],
    });
    seedIfEmpty(deps, services, automations, deps.clock.now());
    runId = deps.ids.next("run");
    startedAt = deps.clock.now();
    startedMs = runtime.nowMs();
  } catch (error) {
    releaseSoakInstanceLock(runtime, pidPath, process.pid);
    throw error;
  }

  let ticks = 0;
  let failures = 0;
  let consecutiveFailures = 0;
  let gaps = 0;
  let maxGapMs = 0;
  let continuityOk = true;
  let lastTickStartedMs = startedMs;
  let occurrences = 0;
  let produced = 0;
  let stopping = false;
  let shutdownDegraded = false;
  let stopReason: LiveSoakReport["stop_reason"] = "deadline";
  let stopRequestedAtMs: number | undefined;
  let finalReport: LiveSoakReport | undefined;
  let inFlight: Promise<void> | undefined;
  let interval: unknown;
  let deadline: unknown;
  let unsubscribeSignals: (() => void) | undefined;
  let resolveDone: (() => void) | undefined;
  const done = new Promise<void>((resolveDonePromise) => {
    resolveDone = resolveDonePromise;
  });

  const writeHealth = (): void => {
    const counts = deps.store.read((tx) => ({
      // AUDIT-56 同类口径：列表接口有上限（建议 200、投递 100），健康报告
      // 必须用真实计数，否则积压时严重少报。
      suggestions: tx.countSuggestions(),
      deliveries: tx.countDeliveries(),
      pending: tx.countOutboxByState("pending"),
    }));
    runtime.writeFileAtomic(
      healthPath,
      JSON.stringify(
        {
          mode: "local-only",
          run_id: runId,
          started_at: startedAt,
          updated_at: deps.clock.now(),
          ticks,
          failures,
          gaps,
          max_gap_ms: maxGapMs,
          continuity_ok: continuityOk,
          occurrences,
          produced,
          suggestions: counts.suggestions,
          deliveries: counts.deliveries,
          pending_outbox: counts.pending,
          rss_bytes: runtime.rssBytes(),
          external_effects: "none",
        },
        null,
        2,
      ),
    );
  };

  const requestStop = (reason: LiveSoakReport["stop_reason"], afterTick = false): void => {
    if (stopRequestedAtMs !== undefined) return;
    stopReason = reason;
    stopRequestedAtMs = runtime.nowMs();
    if (afterTick) {
      if (interval !== undefined) {
        runtime.clearInterval(interval);
        interval = undefined;
      }
      runtime.setTimeout(() => { void stop(); }, 0);
    } else {
      void stop();
    }
  };

  const tick = async (): Promise<void> => {
    if (stopRequestedAtMs !== undefined || inFlight !== undefined) {
      return;
    }
    const run = (async () => {
      try {
        if (existsSync(stopPath)) {
          requestStop("manual", true);
          return;
        }
        const wallNow = runtime.nowMs();
        const gap = wallNow - lastTickStartedMs;
        lastTickStartedMs = wallNow;
        if (gap > Math.max(tickMs * 3, MIN_GAP_THRESHOLD_MS)) {
          gaps += 1;
          maxGapMs = Math.max(maxGapMs, gap);
          continuityOk = false;
          logger.warn("soak.gap", { duration_ms: gap });
          if (gap >= GAP_STOP_MS) {
            requestStop("gap", true);
            return;
          }
        }
        const summary = scheduler.tick(ACTOR);
        ticks += 1;
        occurrences += summary.occurrences;
        produced += summary.produced;
        writeHealth();
        consecutiveFailures = 0;
      } catch (error) {
        failures += 1;
        consecutiveFailures += 1;
        logger.error("command.failed", {
          command: "runAutomationTick",
          code: isAppError(error) ? error.code : "internal_error",
        });
        if (consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
          requestStop("failures", true);
        }
      }
    })();
    inFlight = run;
    await run;
    if (inFlight === run) {
      inFlight = undefined;
    }
  };

  const buildReport = (
    suggestions: number,
    deliveries: number,
    pendingOutbox: number,
    degraded: boolean,
  ): LiveSoakReport => ({
    run_id: runId,
    started_at: startedAt,
    stopped_at: deps.clock.now(),
    stop_reason: stopReason,
    duration_ms: runtime.nowMs() - startedMs,
    requested_duration_ms: durationMs,
    tick_ms: tickMs,
    ticks,
    failures,
    gaps,
    max_gap_ms: maxGapMs,
    continuity_ok: continuityOk,
    continuous_window_completed: stopReason === "deadline" &&
      continuityOk && (stopRequestedAtMs ?? startedMs) - startedMs >= durationMs,
    occurrences,
    produced,
    suggestions,
    deliveries,
    pending_outbox: pendingOutbox,
    rss_bytes: runtime.rssBytes(),
    mode: "local-only",
    external_effects: "none",
    shutdown_degraded: degraded,
  });

  const stop = async (): Promise<void> => {
    if (stopping) {
      return;
    }
    stopping = true;
    try {
      if (interval !== undefined) {
        runtime.clearInterval(interval);
        interval = undefined;
      }
      if (deadline !== undefined) {
        runtime.clearTimeout(deadline);
        deadline = undefined;
      }
      if (inFlight !== undefined) {
        await inFlight;
      }
      // 睡眠后 deadline 先到时不会再有 tick；停止时补一次尾部 gap 观测。
      const tailGap = runtime.nowMs() - lastTickStartedMs;
      if (
        stopReason !== "gap" &&
        tailGap > Math.max(tickMs * 3, MIN_GAP_THRESHOLD_MS)
      ) {
        gaps += 1;
        maxGapMs = Math.max(maxGapMs, tailGap);
        continuityOk = false;
        logger.warn("soak.gap", { duration_ms: tailGap });
      }
      let suggestions = 0;
      let deliveries = 0;
      let pendingOutbox = 0;
      try {
        const counts = deps.store.read((tx) => ({
          // AUDIT-56 同类口径：收尾报告同样使用真实计数。
          suggestions: tx.countSuggestions(),
          deliveries: tx.countDeliveries(),
          pending: tx.countOutboxByState("pending"),
        }));
        suggestions = counts.suggestions;
        deliveries = counts.deliveries;
        pendingOutbox = counts.pending;
      } catch {
        shutdownDegraded = true;
      }
      try {
        writeHealth();
      } catch {
        shutdownDegraded = true;
      }
      const evidenceDir = join(root, EVIDENCE_DIR_NAME);
      const evidencePath = join(evidenceDir, `${runId}.json`);
      // 两份报告共用停机快照，落盘耗时不会改变报告中的运行时长。
      let report = buildReport(suggestions, deliveries, pendingOutbox, shutdownDegraded);
      try {
        mkdirSync(evidenceDir, { recursive: true, mode: 0o700 });
        runtime.writeFileAtomic(evidencePath, JSON.stringify(report, null, 2));
        pruneEvidence(runtime, evidenceDir);
      } catch {
        report = { ...report, shutdown_degraded: true };
      }
      finalReport = report;
      try {
        runtime.writeFileAtomic(reportPath, JSON.stringify(report, null, 2));
      } catch {
        finalReport = { ...report, shutdown_degraded: true };
        if (!report.shutdown_degraded) {
          runtime.writeFileAtomic(evidencePath, JSON.stringify(finalReport, null, 2));
        }
      }
      if (finalReport.shutdown_degraded) {
        logger.error("soak.persist_failed", { code: "internal_error" });
      }
    } catch (error) {
      shutdownDegraded = true;
      try {
        logger.error("soak.persist_failed", {
          code: isAppError(error) ? error.code : "internal_error",
        });
      } catch {
        // 日志本身不可写时仍要完成有界退出。
      }
      finalReport ??= buildReport(0, 0, 0, true);
    } finally {
      try {
        unsubscribeSignals?.();
      } catch {
        // 注销失败不改变报告。
      }
      unsubscribeSignals = undefined;
      resolveDone?.();
    }
  };

  try {
    unsubscribeSignals = runtime.onStopSignal(() => requestStop("signal"));
    interval = runtime.setInterval(() => {
      void tick();
    }, tickMs);
    deadline = runtime.setTimeout(() => requestStop("deadline"), durationMs);
    await tick();
    await done;
  } finally {
    if (interval !== undefined) {
      runtime.clearInterval(interval);
    }
    if (deadline !== undefined) {
      runtime.clearTimeout(deadline);
    }
    try {
      unsubscribeSignals?.();
    } catch {
      // 注销失败不改变已有报告。
    }
    try {
      deps.store.close();
    } catch {
      // 关闭失败不改变已有报告。
    }
    try {
      removeOwnedPid(runtime, pidPath, process.pid);
      if (existsSync(stopPath)) {
        runtime.removeFile(stopPath);
      }
    } catch {
      // pid/stop 文件清理失败不影响结论。
    }
  }

  if (finalReport === undefined) {
    throw new Error("soak report missing");
  }
  return finalReport;
}

function line(step: string, detail: string): void {
  process.stdout.write(`${step}: ${detail}\n`);
}

function parseArgs(argv: readonly string[]): {
  readonly minutes: number;
  readonly seconds: number | undefined;
  readonly root: string | undefined;
  readonly tickMs: number;
} {
  let minutes = 24 * 60;
  let seconds: number | undefined;
  let root: string | undefined;
  let tickMs = 60_000;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const value = argv[index + 1];
    if (
      (arg === "--minutes" ||
        arg === "--seconds" ||
        arg === "--root" ||
        arg === "--tick-ms") &&
      value === undefined
    ) {
      throw new Error(`missing value for ${arg}`);
    }
    if (arg === "--minutes" && value !== undefined) {
      minutes = Number(value);
      index += 1;
      continue;
    }
    if (arg === "--seconds" && value !== undefined) {
      seconds = Number(value);
      index += 1;
      continue;
    }
    if (arg === "--root" && value !== undefined) {
      root = value;
      index += 1;
      continue;
    }
    if (arg === "--tick-ms" && value !== undefined) {
      tickMs = Number(value);
      index += 1;
      continue;
    }
    throw new Error(`unknown argument: ${arg}`);
  }
  return { minutes, seconds, root, tickMs };
}

async function main(argv: readonly string[] = process.argv.slice(2)): Promise<number> {
  const parsed = parseArgs(argv);
  const durationMs =
    parsed.seconds !== undefined ? parsed.seconds * 1000 : parsed.minutes * 60_000;
  line(
    "live_soak_start",
    `mode=local-only duration_s=${(durationMs / 1000).toFixed(0)} tick_ms=${parsed.tickMs}`,
  );
  const report = await runLiveSoak({
    durationMs,
    tickMs: parsed.tickMs,
    ...(parsed.root === undefined ? {} : { root: parsed.root }),
  });
  line(
    "live_soak_stop",
    [
      `run_id=${report.run_id}`,
      `reason=${report.stop_reason}`,
      `ticks=${report.ticks}`,
      `failures=${report.failures}`,
      `gaps=${report.gaps}`,
      `max_gap_ms=${report.max_gap_ms}`,
      `continuity=${report.continuity_ok ? "ok" : "gap"}`,
      `continuous_window_completed=${report.continuous_window_completed}`,
      `occurrences=${report.occurrences}`,
      `produced=${report.produced}`,
      `suggestions=${report.suggestions}`,
      `deliveries=${report.deliveries}`,
      `pending_outbox=${report.pending_outbox}`,
      `rss_mb=${(report.rss_bytes / (1024 * 1024)).toFixed(1)}`,
      `shutdown=${report.shutdown_degraded ? "degraded" : "ok"}`,
    ].join(" "),
  );
  line("health", "local");
  return report.failures >= MAX_CONSECUTIVE_FAILURES ||
    !report.continuity_ok ||
    report.shutdown_degraded
    ? 1
    : 0;
}

const invokedDirectly = process.argv[1]?.endsWith("r10LiveSoak.js") ?? false;
if (invokedDirectly) {
  main().then(
    (code) => {
      process.exitCode = code;
    },
    (error: unknown) => {
      process.stderr.write(
        `r10_live_soak_failed: ${error instanceof Error ? error.message : "internal_error"}\n`,
      );
      process.exitCode = 1;
    },
  );
}
