/**
 * R10 首切片合成演示：有界调度与只读建议。
 *
 * 全程使用临时私有库、合成数据与进程内固定时钟；不联网、不调用模型、
 * 不启动常驻 timer，也不产生任何外部写。
 *
 * stdout 只输出步骤名、计数、建议类型与状态分布；不打印标题、正文、
 * 账户、收件人或任何私密文本。
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AutomationService } from "../application/automationService.js";
import { NotificationService } from "../application/notificationService.js";
import { SchedulerService } from "../application/schedulerService.js";
import { createServices } from "../application/services.js";
import { DEFAULT_STORE_LIMITS, type LocalWorkbenchActor } from "../contracts/common.js";
import { pauseAutomation } from "../domain/automation.js";
import type { SchedulerProfile } from "../domain/scheduler.js";
import { FakeNotificationChannel } from "../adapters/fake/fakeNotificationChannel.js";
import { CryptoIdGenerator } from "../infrastructure/cryptoIds.js";
import { openPrivateDomainStore } from "../infrastructure/sqlite/domainStore.js";
import type { Clock } from "../ports/clock.js";
import { JsonLineSafeLogger } from "../ports/logger.js";

const ACTOR: LocalWorkbenchActor = {
  actor_id: "demo-r10-workbench",
  surface: "local_workbench",
  verified: true,
};

/** 宿主模板默认值；演示策略会用策略级 schedule 全量覆盖。 */
const PROFILE: SchedulerProfile = {
  templateId: "synthetic_watch",
  cadenceMs: 60 * 60 * 1000,
  lookaheadMs: 24 * 60 * 60 * 1000,
  waitingFollowUpMs: 24 * 60 * 60 * 1000,
  misfireGraceMs: 15 * 60 * 1000,
  dailySuggestionBudget: 6,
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
}

function line(step: string, detail: string): void {
  process.stdout.write(`${step}: ${detail}\n`);
}

function build(
  root: string,
  clock: Clock,
  logger: JsonLineSafeLogger,
  ids: CryptoIdGenerator,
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
  };
}

function seed(runtime: Runtime): void {
  const due = runtime.services.inbox.capturePrivate(ACTOR, {
    request_id: "req-r10-demo-due",
    content: "title: 合成报告\ndue: 2026-11-14 12:00\ntimezone: Asia/Shanghai",
  });
  const triaged = runtime.services.inbox.triage(ACTOR, {
    inbox_item_id: due.inbox_item_id,
    expected_revision: due.revision,
  });
  if (triaged.candidate === undefined) {
    throw new Error("triage should create a candidate");
  }
  runtime.services.commitments.confirm(ACTOR, {
    commitment_id: triaged.candidate.commitment_id,
    expected_revision: triaged.candidate.revision,
  });
  runtime.services.inbox.capturePrivate(ACTOR, {
    request_id: "req-r10-demo-inbox",
    content: "合成收集项：待整理的合成材料",
  });
}

function summarize(runtime: Runtime): string {
  const suggestions = runtime.scheduler.listSuggestions(ACTOR);
  const byKind = new Map<string, number>();
  const byStatus = new Map<string, number>();
  for (const suggestion of suggestions) {
    byKind.set(suggestion.kind, (byKind.get(suggestion.kind) ?? 0) + 1);
    byStatus.set(suggestion.status, (byStatus.get(suggestion.status) ?? 0) + 1);
  }
  const kinds = [...byKind.entries()]
    .sort((left, right) => (left[0] < right[0] ? -1 : 1))
    .map(([kind, count]) => `${kind}=${count}`)
    .join(",");
  const statuses = [...byStatus.entries()]
    .sort((left, right) => (left[0] < right[0] ? -1 : 1))
    .map(([status, count]) => `${status}=${count}`)
    .join(",");
  return `total=${suggestions.length} kinds=[${kinds || "none"}] status=[${statuses || "none"}]`;
}

async function main(): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), "pi-personal-agent-r10-demo-"));
  const clock = new MutableClock("2026-11-14T00:00:00.000Z");
  const ids = new CryptoIdGenerator();
  // 演示日志不打印：所有可观察结论都通过显式计数行输出。
  const logger = new JsonLineSafeLogger({ sink: () => {} });
  const channel = new FakeNotificationChannel();

  try {
    let runtime = build(root, clock, logger, ids);
    runtime.automations.register(ACTOR, {
      template_id: PROFILE.templateId,
      account_ids: [],
      schedule: POLICY_SCHEDULE,
    });
    seed(runtime);

    const noOccurrence = runtime.scheduler.tick(ACTOR);
    line(
      "t0",
      `occurrences=${noOccurrence.occurrences} produced=${noOccurrence.produced}`,
    );

    clock.advanceMs(60 * 60 * 1000);
    const first = runtime.scheduler.tick(ACTOR);
    line(
      "first_tick",
      `occurrences=${first.occurrences} produced=${first.produced} ${summarize(runtime)}`,
    );

    const repeat = runtime.scheduler.tick(ACTOR);
    line(
      "repeat_tick",
      `produced=${repeat.produced} already_recorded=${repeat.already_recorded}`,
    );

    // 建议通知：outbox → relay 只投递安全参数；重复 relay 不重复投递。
    const notifications = new NotificationService({ deps: runtime.deps, channel });
    const relayed = await notifications.relay(ACTOR, { limit: 10 });
    const relayedAgain = await notifications.relay(ACTOR, { limit: 10 });
    line(
      "notify_relay",
      `delivered=${relayed.delivered} repeated=${relayedAgain.delivered} cards=${channel.delivered.length} templates=[${[...new Set(channel.delivered.map((item) => item.template_id))].join(",")}]`,
    );

    const [firstSuggestion] = runtime.scheduler.listSuggestions(ACTOR);
    if (firstSuggestion === undefined) {
      throw new Error("suggestion missing");
    }
    runtime.scheduler.snooze(ACTOR, {
      suggestion_id: firstSuggestion.suggestion_id,
      expected_revision: firstSuggestion.revision,
      until: new Date(Date.parse(clock.now()) + 2 * 60 * 60 * 1000).toISOString(),
    });
    line("snooze", summarize(runtime));

    clock.advanceMs(2 * 60 * 60 * 1000);
    const reopened = runtime.scheduler.tick(ACTOR);
    line(
      "reopen",
      `produced=${reopened.produced} occurrences=${reopened.occurrences} ${summarize(runtime)}`,
    );

    const [reopenedSuggestion] = runtime.scheduler.listSuggestions(ACTOR);
    if (reopenedSuggestion === undefined) {
      throw new Error("reopened suggestion missing");
    }
    runtime.scheduler.dismiss(ACTOR, {
      suggestion_id: reopenedSuggestion.suggestion_id,
      expected_revision: reopenedSuggestion.revision,
    });
    clock.advanceMs(60 * 60 * 1000);
    const afterDismiss = runtime.scheduler.tick(ACTOR);
    line(
      "dismiss",
      `produced=${afterDismiss.produced} ${summarize(runtime)}`,
    );

    // 重启：关闭并重新打开同一数据根，occurrence 与建议去重仍然有效。
    runtime.deps.store.close();
    runtime = build(root, clock, logger, ids);
    const restarted = runtime.scheduler.tick(ACTOR);
    line(
      "restart",
      `occurrences=${restarted.occurrences} already_recorded=${restarted.already_recorded} produced=${restarted.produced}`,
    );

    const [acceptedTarget] = runtime.scheduler
      .listSuggestions(ACTOR)
      .filter((item) => item.status === "proposed");
    if (acceptedTarget !== undefined) {
      const accepted = runtime.scheduler.accept(ACTOR, {
        suggestion_id: acceptedTarget.suggestion_id,
        expected_revision: acceptedTarget.revision,
      });
      const inboxCount = runtime.deps.store.read((tx) => tx.countInboxItems());
      line(
        "accept",
        `status=${accepted.suggestion.status} inbox_items=${inboxCount} external_effects=none`,
      );
    }

    // 静默时段：15:00Z = 23:00 Asia/Shanghai，落在 22:00–07:00 的静默窗口内。
    clock.advanceMs(11 * 60 * 60 * 1000);
    const quiet = runtime.scheduler.tick(ACTOR);
    line(
      "quiet_window",
      `occurrences=${quiet.occurrences} quiet=${quiet.quiet} budget=${quiet.budget} misfire=${quiet.misfire} produced=${quiet.produced}`,
    );

    const policy = runtime.deps.store.read(
      (tx) => tx.listAutomationPolicies()[0],
    );
    if (policy === undefined) {
      throw new Error("policy missing");
    }
    runtime.deps.store.transaction((tx) => {
      const paused = pauseAutomation(policy, policy.revision, clock.now());
      tx.updateAutomationPolicy(paused, policy.revision);
    });
    clock.advanceMs(60 * 60 * 1000);
    const paused = runtime.scheduler.tick(ACTOR);
    line(
      "paused",
      `occurrences=${paused.occurrences} produced=${paused.produced}`,
    );

    line("done", "synthetic_only=true external_effects=none");
  } finally {
    try {
      rmSync(root, { recursive: true, force: true });
    } catch {
      // 清理失败不改变演示结论。
    }
  }
}

await main();
