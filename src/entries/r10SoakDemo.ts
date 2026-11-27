/**
 * R10 L0 合成 soak 运行器。
 *
 * 用注入时钟模拟多日调度：每小时 tick 一次，每日新增一个合成收集项；
 * 通知通道按固定节奏注入失败，验证 Delivery 重试；中途重启同一数据根，
 * 验证 occurrence/建议去重仍然有效。全程无 timer、无网络、无模型、无外部写。
 *
 * 这不是 L3 真实常驻 soak：只证明调度/去重/通知重试/重启恢复的可测逻辑，
 * 不证明真实进程时长、RSS/句柄、真实推送或系统自启动。
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AutomationService } from "../application/automationService.js";
import { NotificationService } from "../application/notificationService.js";
import { SchedulerService } from "../application/schedulerService.js";
import { createServices } from "../application/services.js";
import {
  DEFAULT_STORE_LIMITS,
  type LocalWorkbenchActor,
} from "../contracts/common.js";
import type { SchedulerProfile } from "../domain/scheduler.js";
import type {
  NotificationChannel,
  NotificationDeliveryResult,
  SafeNotification,
} from "../ports/notificationChannel.js";
import { CryptoIdGenerator } from "../infrastructure/cryptoIds.js";
import { openPrivateDomainStore } from "../infrastructure/sqlite/domainStore.js";
import type { Clock } from "../ports/clock.js";
import { JsonLineSafeLogger } from "../ports/logger.js";

const ACTOR: LocalWorkbenchActor = {
  actor_id: "r10-soak-runner",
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

class MutableClock implements Clock {
  private current: string;

  constructor(start: string) {
    this.current = start;
  }

  now(): string {
    return this.current;
  }

  advanceMs(delta: number): void {
    this.current = new Date(Date.parse(this.current) + delta).toISOString();
  }
}

/** 每第 3 次投递失败一次；下次 tick 推进 1 小时后重试。 */
class FlakyNotificationChannel implements NotificationChannel {
  attempts = 0;
  delivered = 0;
  failed = 0;

  async deliver(_notification: SafeNotification): Promise<NotificationDeliveryResult> {
    this.attempts += 1;
    if (this.attempts % 3 === 0) {
      this.failed += 1;
      return { kind: "failed", code: "delivery_unavailable" };
    }
    this.delivered += 1;
    return { kind: "delivered" };
  }
}

interface Runtime {
  readonly deps: {
    readonly store: ReturnType<typeof openPrivateDomainStore>;
    readonly clock: Clock;
    readonly ids: CryptoIdGenerator;
    readonly logger: JsonLineSafeLogger;
    readonly limits: typeof DEFAULT_STORE_LIMITS;
  };
  readonly services: ReturnType<typeof createServices>;
  readonly automations: AutomationService;
  readonly scheduler: SchedulerService;
  readonly notifications: NotificationService;
}

export interface SoakOptions {
  readonly days?: number | undefined;
}

export interface SoakReport {
  readonly ticks: number;
  readonly occurrences: number;
  readonly already_recorded: number;
  readonly produced: number;
  readonly quiet_ticks: number;
  readonly quiet_produced: number;
  readonly restarts: number;
  readonly suggestions: number;
  readonly open_suggestions: number;
  readonly deliveries: number;
  readonly unique_deliveries: number;
  readonly attempts: number;
  readonly delivered: number;
  readonly failed_attempts: number;
  readonly connector_calls: 0;
  readonly external_effects: "none";
}

function line(step: string, detail: string): void {
  process.stdout.write(`${step}: ${detail}\n`);
}

function build(
  root: string,
  clock: Clock,
  logger: JsonLineSafeLogger,
  ids: CryptoIdGenerator,
  channel: NotificationChannel,
): Runtime {
  const store = openPrivateDomainStore({
    dataRoot: root,
    clock,
    logger,
    limits: DEFAULT_STORE_LIMITS,
  });
  const deps = { store, clock, ids, logger, limits: DEFAULT_STORE_LIMITS };
  const services = createServices(deps);
  return {
    deps,
    services,
    automations: new AutomationService(deps),
    scheduler: new SchedulerService({
      deps,
      inbox: services.inbox,
      profiles: [PROFILE],
    }),
    notifications: new NotificationService({ deps, channel }),
  };
}

function seedInitial(runtime: Runtime): void {
  const due = runtime.services.inbox.capturePrivate(ACTOR, {
    request_id: "req-r10-soak-due",
    content: "title: 合成 soak 截止项\ndue: 2026-11-14 12:00\ntimezone: Asia/Shanghai",
  });
  const triaged = runtime.services.inbox.triage(ACTOR, {
    inbox_item_id: due.inbox_item_id,
    expected_revision: due.revision,
  });
  if (triaged.candidate === undefined) {
    throw new Error("soak triage should create a candidate");
  }
  runtime.services.commitments.confirm(ACTOR, {
    commitment_id: triaged.candidate.commitment_id,
    expected_revision: triaged.candidate.revision,
  });
  runtime.services.inbox.capturePrivate(ACTOR, {
    request_id: "req-r10-soak-inbox-0",
    content: "合成 soak 收集项：待整理材料",
  });
}

export async function runSoak(options: SoakOptions = {}): Promise<SoakReport> {
  const days = options.days ?? 7;
  if (!Number.isInteger(days) || days < 1 || days > 90) {
    throw new Error("soak days must be an integer in 1..90");
  }
  const tickMs = 60 * 60 * 1000;
  const ticks = days * 24;
  const root = mkdtempSync(join(tmpdir(), "pi-personal-agent-r10-soak-"));
  const clock = new MutableClock("2026-11-14T00:00:00.000Z");
  const ids = new CryptoIdGenerator();
  const logger = new JsonLineSafeLogger({ sink: () => {} });
  const channel = new FlakyNotificationChannel();

  let occurrences = 0;
  let alreadyRecorded = 0;
  let produced = 0;
  let quietTicks = 0;
  let quietProduced = 0;
  let restarts = 0;
  let runtime = build(root, clock, logger, ids, channel);

  try {
    runtime.automations.register(ACTOR, {
      template_id: PROFILE.templateId,
      account_ids: [],
      schedule: POLICY_SCHEDULE,
    });
    seedInitial(runtime);

    for (let index = 0; index < ticks; index += 1) {
      if (index > 0) {
        clock.advanceMs(tickMs);
      }
      const result = runtime.scheduler.tick(ACTOR);
      occurrences += result.occurrences;
      alreadyRecorded += result.already_recorded;
      produced += result.produced;
      if (result.quiet > 0) {
        quietTicks += 1;
        quietProduced += result.produced;
      }

      // 每日新增一个合成收集项，保持有界的新建议输入。
      if (index > 0 && index % 24 === 0) {
        runtime.services.inbox.capturePrivate(ACTOR, {
          request_id: `req-r10-soak-inbox-${index}`,
          content: `合成 soak 收集项：第 ${index / 24} 天`,
        });
      }

      // 中途重启同一数据根，验证 occurrence 与建议去重。
      if (index === Math.floor(ticks / 2)) {
        runtime.deps.store.close();
        runtime = build(root, clock, logger, ids, channel);
        restarts += 1;
        const restarted = runtime.scheduler.tick(ACTOR);
        occurrences += restarted.occurrences;
        alreadyRecorded += restarted.already_recorded;
        produced += restarted.produced;
      }

      // 每 tick 都尝试投递；失败进入 retry_wait，下一小时再试。
      await runtime.notifications.relay(ACTOR, { limit: 50 });
    }

    const suggestions = runtime.scheduler.listSuggestions(ACTOR);
    const openSuggestions = suggestions.filter(
      (entry) => entry.status === "proposed" || entry.status === "snoozed",
    ).length;
    const deliveries = runtime.deps.store.read((tx) => tx.listDeliveries(2_000));
    const uniqueDeliveries = new Set(
      deliveries.map((entry) => `${entry.source_id}\u0000${entry.source_revision}`),
    ).size;

    const report: SoakReport = {
      ticks,
      occurrences,
      already_recorded: alreadyRecorded,
      produced,
      quiet_ticks: quietTicks,
      quiet_produced: quietProduced,
      restarts,
      suggestions: suggestions.length,
      open_suggestions: openSuggestions,
      deliveries: deliveries.length,
      unique_deliveries: uniqueDeliveries,
      attempts: channel.attempts,
      delivered: channel.delivered,
      failed_attempts: channel.failed,
      connector_calls: 0,
      external_effects: "none",
    };
    assertSoakInvariants(report);
    return report;
  } finally {
    try {
      runtime.deps.store.close();
    } catch {
      // 关闭失败不改变 soak 结论。
    }
    rmSync(root, { recursive: true, force: true });
  }
}

function assertSoakInvariants(report: SoakReport): void {
  if (report.ticks <= 0 || report.occurrences <= 0) {
    throw new Error("soak produced no scheduler occurrences");
  }
  if (report.already_recorded <= 0) {
    throw new Error("soak did not observe occurrence dedup");
  }
  if (report.restarts !== 1) {
    throw new Error("soak restart boundary not exercised");
  }
  if (report.quiet_produced !== 0) {
    throw new Error("quiet window produced suggestions");
  }
  if (report.quiet_ticks <= 0) {
    throw new Error("soak did not exercise quiet hours");
  }
  if (report.suggestions < 1 || report.suggestions > 60) {
    throw new Error("soak suggestion count out of bounds");
  }
  if (report.unique_deliveries !== report.deliveries) {
    throw new Error("soak produced duplicate deliveries for one revision");
  }
  if (report.attempts !== report.delivered + report.failed_attempts) {
    throw new Error("soak channel attempt accounting mismatch");
  }
  if (report.delivered <= 0 || report.failed_attempts <= 0) {
    throw new Error("soak did not exercise delivery success and retry");
  }
}

function main(): void {
  runSoak()
    .then((report) => {
      line(
        "soak",
        [
          `ticks=${report.ticks}`,
          `occurrences=${report.occurrences}`,
          `already_recorded=${report.already_recorded}`,
          `produced=${report.produced}`,
          `quiet_ticks=${report.quiet_ticks}`,
          `quiet_produced=${report.quiet_produced}`,
          `restarts=${report.restarts}`,
          `suggestions=${report.suggestions}`,
          `open=${report.open_suggestions}`,
          `deliveries=${report.deliveries}`,
          `unique_deliveries=${report.unique_deliveries}`,
          `attempts=${report.attempts}`,
          `delivered=${report.delivered}`,
          `failed_attempts=${report.failed_attempts}`,
          `connector_calls=${report.connector_calls}`,
        ].join(" "),
      );
      line("note", "synthetic L0 soak only; not an L3 real residency report");
    })
    .then(
      () => {
        process.exitCode = 0;
      },
      (error: unknown) => {
        process.stderr.write(
          `r10_soak_failed: ${error instanceof Error ? error.message : "internal_error"}\n`,
        );
        process.exitCode = 1;
      },
    );
}

const invokedDirectly = process.argv[1]?.endsWith("r10SoakDemo.js") ?? false;
if (invokedDirectly) {
  main();
}
