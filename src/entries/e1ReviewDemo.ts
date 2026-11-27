/**
 * NEXT-06 L0 演示：本机每日/每周回顾。
 *
 * 全程使用临时私有库、合成内容与 fake 连接器；不连接真实账户、不读写
 * 用户文件、不调用模型、不发通知。输出只含计数、状态与布尔值，不打印
 * 标题、正文、事实值或内部载荷。
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DEFAULT_STORE_LIMITS,
  type LocalWorkbenchActor,
} from "../contracts/common.js";
import { isAppError } from "../contracts/errors.js";
import {
  createActionCenter,
  createServices,
  createWorkbenchServices,
} from "../application/services.js";
import { AutomationService } from "../application/automationService.js";
import {
  FAKE_EMAIL_MANIFEST,
  FakeEmailConnector,
} from "../adapters/fake/fakeEmailConnector.js";
import { ConnectorRegistry } from "../application/connectorRegistry.js";
import { FakePasskeyAuthenticator } from "../adapters/fake/fakePasskeyAuthenticator.js";
import { FeishuSimulatorChannel } from "../adapters/fake/feishuSimulatorChannel.js";
import { SchedulerService } from "../application/schedulerService.js";
import { CryptoIdGenerator } from "../infrastructure/cryptoIds.js";
import { openPrivateDomainStore } from "../infrastructure/sqlite/domainStore.js";
import { JsonLineSafeLogger } from "../ports/logger.js";

const ACTOR: LocalWorkbenchActor = {
  actor_id: "demo-next06-workbench",
  surface: "local_workbench",
  verified: true,
};

const UNLOCK_CODE = "demo-next06-unlock-code";

/** 演示用可调时钟：固定起点后只按脚本推进，不读取本机真实时间。 */
class DemoClock {
  private current: string;

  constructor(start: string) {
    this.current = start;
  }

  now(): string {
    return this.current;
  }

  advance(ms: number): void {
    this.current = new Date(Date.parse(this.current) + ms).toISOString();
  }
}

function line(step: string, detail: string): void {
  process.stdout.write(`${step}: ${detail}\n`);
}

function blockedCode(action: () => unknown): string {
  try {
    action();
    return "unexpected_success";
  } catch (error) {
    return isAppError(error) ? error.code : "internal_error";
  }
}

async function main(): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), "pi-personal-agent-next06-"));
  const logger = new JsonLineSafeLogger({
    sink: (value) => process.stdout.write(`${value}\n`),
  });
  const clock = new DemoClock("2026-11-16T14:00:00.000Z");
  const ids = new CryptoIdGenerator();

  const store = openPrivateDomainStore({ dataRoot: root, clock, logger });
  try {
    const deps = { store, clock, ids, logger, limits: DEFAULT_STORE_LIMITS };
    const services = createServices(deps);
    const channel = new FeishuSimulatorChannel();
    const center = createActionCenter({
      deps,
      connector: new FakeEmailConnector(),
      registry: new ConnectorRegistry([FAKE_EMAIL_MANIFEST]),
      channel,
    });
    const { workbench } = createWorkbenchServices({
      deps,
      services,
      actionCenter: center,
      scheduler: new SchedulerService({
        deps,
        inbox: services.inbox,
        profiles: [],
      }),
      unlockCode: UNLOCK_CODE,
      passkeyAuthenticator: new FakePasskeyAuthenticator({
        rootKey: "demo-next06-passkey-root",
      }),
    });

    new AutomationService(deps).register(ACTOR, {
      template_id: "local_review",
      account_ids: [],
      schedule: {
        cadence_ms: 24 * 60 * 60 * 1000,
        lookahead_ms: 0,
        waiting_follow_up_ms: 0,
        misfire_grace_ms: 0,
        daily_suggestion_budget: 2,
        quiet_hours: {
          start_minute: 22 * 60,
          end_minute: 7 * 60,
          time_zone: "Asia/Shanghai",
        },
        notification: { mode: "immediate" },
        local_review: {
          period: "daily",
          sources: ["commitments", "inbox", "facts"],
          purpose: "context_use",
          limit_per_source: 10,
        },
      },
    });

    const captured = services.inbox.capturePrivate(ACTOR, {
      request_id: "demo-next06-commitment",
      content: "title: 合成课程作业\ndue: 2026-11-20 18:00\ntimezone: Asia/Shanghai",
    });
    const triaged = services.inbox.triage(ACTOR, {
      inbox_item_id: captured.inbox_item_id,
      expected_revision: captured.revision,
    });
    if (triaged.candidate !== undefined) {
      services.commitments.confirm(ACTOR, {
        commitment_id: triaged.candidate.commitment_id,
        expected_revision: triaged.candidate.revision,
      });
    }
    services.inbox.capturePrivate(ACTOR, {
      request_id: "demo-next06-inbox",
      content: "合成待整理内容",
    });
    services.facts.propose(ACTOR, {
      kind: "preference",
      value: "合成偏好：每周回顾放在周日",
      source_trust: "inferred",
      source_revision: 1,
      generation: 1,
      source: { source_id: "demo-model", source_kind: "model_inferred" },
    });
    line("seeded", "commitment=1 inbox=2 facts=1");

    // 尾部窗口右端为触发时刻；推进一分钟，让刚播种的对象落在窗口内。
    clock.advance(60_000);
    const now = clock.now();
    const reviewInput = {
      period: "daily" as const,
      window: {
        start_at: new Date(Date.parse(now) - 24 * 60 * 60 * 1000).toISOString(),
        end_at: new Date(Date.parse(now) + 60 * 60 * 1000).toISOString(),
      },
      sources: ["commitments", "inbox", "facts"] as const,
      purpose: "context_use" as const,
      limit_per_source: 10,
    };

    const locked = workbench.getPage(ACTOR);
    line("locked_page", `status=${locked.status} leak=${locked.body.includes("合成")}`);
    line(
      "locked_review",
      [
        `page=${workbench.getReviewPage(ACTOR, reviewInput).status}`,
        `direct=${blockedCode(() => workbench.getReview(ACTOR, reviewInput))}`,
      ].join(" "),
    );

    workbench.openSession(ACTOR, { code: UNLOCK_CODE });
    const daily = workbench.getReview(ACTOR, reviewInput);
    line(
      "daily",
      [
        `sources=${daily.sources.map((item) => `${item.source}:${item.total}`).join(",")}`,
        `model=${daily.model}`,
        `model_calls=${daily.model_calls}`,
        `connector_calls=${daily.connector_calls}`,
        `effects=${daily.external_effects}`,
      ].join(" "),
    );
    line(
      "automation",
      [
        `configured=${daily.automation.configured}`,
        `state=${daily.automation.state}`,
        `quiet_now=${daily.automation.schedule?.quiet_now ?? "n/a"}`,
        `budget=${daily.automation.schedule?.daily_suggestion_budget ?? "n/a"}`,
        `mode=${daily.automation.schedule?.notification_mode ?? "n/a"}`,
      ].join(" "),
    );

    const summaryPurpose = workbench.getReview(ACTOR, {
      ...reviewInput,
      purpose: "semantic_summary",
    });
    const facts = summaryPurpose.sources.find((item) => item.source === "facts");
    line(
      "purpose_gate",
      `facts=${facts?.total ?? 0} excluded=${facts?.excluded_by_purpose ?? 0}`,
    );

    const truncated = workbench.getReview(ACTOR, {
      ...reviewInput,
      sources: ["inbox"],
      limit_per_source: 1,
    });
    line(
      "limit",
      [
        `total=${truncated.sources[0]?.total ?? 0}`,
        `entries=${truncated.sources[0]?.entries.length ?? 0}`,
        `truncated=${truncated.sources[0]?.truncated ?? false}`,
      ].join(" "),
    );

    line(
      "invalid_window",
      blockedCode(() =>
        workbench.getReview(ACTOR, {
          ...reviewInput,
          period: "daily",
          window: {
            start_at: "2026-11-01T00:00:00.000Z",
            end_at: "2026-11-10T00:00:00.000Z",
          },
        }),
      ),
    );
    line(
      "duplicate_source",
      blockedCode(() =>
        workbench.getReview(ACTOR, {
          ...reviewInput,
          sources: ["inbox", "inbox"],
        }),
      ),
    );

    const page = workbench.getReviewPage(ACTOR, reviewInput);
    line(
      "page",
      [
        `status=${page.status}`,
        `scope=${page.body.includes("确定性展示")}`,
        `review=${page.body.includes("来源 commitments,inbox,facts")}`,
        `script=${page.body.includes("<script")}`,
      ].join(" "),
    );

    workbench.lockSession(ACTOR);
    line("lock", `status=${workbench.getPage(ACTOR).status}`);

    // 切片 2：宿主触发一次回顾；默认 22:00 Asia/Shanghai 起为静默时段。
    const scheduled = services.review.runScheduled(ACTOR);
    line(
      "scheduled_first",
      [
        `outcome=${scheduled.outcome}`,
        `period=${scheduled.period ?? "n/a"}`,
        `counts=${JSON.stringify(scheduled.counts)}`,
        `model=${scheduled.model}`,
        `effects=${scheduled.external_effects}`,
        `deferred=${scheduled.next_retry_at !== undefined}`,
      ].join(" "),
    );
    line(
      "scheduled_locked",
      `page=${workbench.getPage(ACTOR).status} run_without_unlock=${scheduled.outcome}`,
    );

    const beforeRelay = await center.notifications.relay(ACTOR, {});
    line(
      "scheduled_relay_before",
      `delivered=${beforeRelay.delivered} skipped=${beforeRelay.skipped}`,
    );

    clock.advance(9 * 60 * 60 * 1000 + 1_000);
    const afterRelay = await center.notifications.relay(ACTOR, {});
    line(
      "scheduled_relay_after",
      [
        `delivered=${afterRelay.delivered}`,
        `cards=${channel.cards.length}`,
        `template=${channel.cards.at(-1)?.template_id ?? "n/a"}`,
        `counts_only=${channel.cards.at(-1)?.review_ref !== undefined && !JSON.stringify(channel.cards).includes("合成")}`,
        `deep_link=${channel.cards.at(-1)?.deep_link ?? "n/a"}`,
      ].join(" "),
    );

    const repeat = services.review.runScheduled(ACTOR);
    line(
      "scheduled_repeat",
      `outcome=${repeat.outcome} reason=${repeat.reason ?? "n/a"}`,
    );

    // 切片 4：宿主调度循环体；同一周期只报告已排队，并给出下一周期起点。
    const tick = services.review.runScheduledTick(ACTOR);
    line(
      "scheduled_tick",
      [
        `policies=${tick.policies}`,
        `processed=${tick.processed}`,
        `queued=${tick.queued}`,
        `deferred=${tick.deferred}`,
        `skipped=${tick.skipped}`,
        `truncated=${tick.truncated}`,
        `next_due_at=${tick.entries[0]?.next_due_at ?? "n/a"}`,
      ].join(" "),
    );
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
}

main().catch((error: unknown) => {
  const code = isAppError(error) ? error.code : "internal_error";
  process.stderr.write(`next06_demo_failed: ${code}\n`);
  process.exitCode = 1;
});
