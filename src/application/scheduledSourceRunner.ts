/**
 * E1-g-2：宿主触发的来源轮询调度。
 *
 * 在既有 `SchedulerService` 与 E1-e-2 `ObservationPollingService` 之间做一层
 * 有界编排：按宿主登记的间隔轮询已批准的只读来源，然后再跑一次调度 tick，
 * 让新受理的收集项在同一轮参与候选生成。本服务不创建 timer、不发现来源、
 * 不在同一轮重复调用、不调用模型，也不改变批准或派发权限。
 *
 * 边界：
 * - 撤销：来源绑定不存在，或宿主在本次调用显式排除该 binding，则不调用轮询器。
 * - 频率：每个来源的 `next_poll_at` 只保存在进程内；重启后重新轮询并由持久
 *   回执去重。未配置退避时，端口错误后等待一个完整间隔。
 * - NEXT-07 切片 4：来源显式配置 `retry_backoff_ms` 时，可重试的端口错误
 *   （超时、连接器不可用、响应无效、内部错误）按连续错误次数指数退避，
 *   封顶为轮询间隔、最多提前重试 3 次；之后回到完整间隔。成功轮询清除
 *   错误链。失败台账的死信仍为终态，事件级失败与权限/参数/容量错误不进入
 *   提前重试，也不自动重放死信。
 * - backpressure：收集项或受理回执达到容量上限时，本轮跳过尚未执行的轮询；
 *   单批容量仍由既有受理事务强制。
 * - 有界：单轮最多轮询 `maxPollsPerRun` 个来源；单个来源的批次条数由
 *   E1-e-2 的 `maxItemsPerPoll` 限制。
 */

import { AppError, toAppError, type ErrorCode } from "../contracts/errors.js";
import type {
  SourceCapacitySnapshot,
  SourcePollOutcome,
  SourcePollRetry,
  SourcePollSchedule,
} from "../contracts/sourceSchedule.js";
import type { ObservationIngestService } from "./observationIngestService.js";
import type { ObservationPollingService } from "./observationPollingService.js";
import type {
  SchedulerService,
  SchedulerTickSummary,
} from "./schedulerService.js";
import {
  requireActor,
  runCommandAsync,
  type ApplicationDeps,
} from "./support.js";

const DEFAULT_MAX_POLLS_PER_RUN = 4;
const HARD_MAX_POLLS_PER_RUN = 16;
const MIN_POLL_INTERVAL_MS = 1_000;
const MAX_POLL_INTERVAL_MS = 24 * 60 * 60 * 1000;
const MAX_SCHEDULES = 32;
/** NEXT-07 切片 4：同一连续错误链最多提前重试的次数，之后回到完整间隔。 */
const MAX_AUTOMATIC_RETRIES = 3;
/**
 * 只对传输/内部类错误安排提前重试；权限、参数、冲突与容量错误重试
 * 不会自行恢复，仍等待完整间隔并保留原有失败语义。
 */
const AUTOMATIC_RETRY_ERROR_CODES: ReadonlySet<ErrorCode> = new Set<ErrorCode>([
  "deadline_exceeded",
  "connector_unavailable",
  "connector_response_invalid",
  "internal_error",
]);

export interface ScheduledSourceRunnerOptions {
  readonly deps: ApplicationDeps;
  readonly scheduler: SchedulerService;
  readonly polling: ObservationPollingService;
  readonly ingest: ObservationIngestService;
  /** 宿主显式登记；未登记 binding 的条目在构造期拒绝。 */
  readonly schedules: readonly SourcePollSchedule[];
  readonly maxPollsPerRun?: number | undefined;
}

export interface ScheduledSourceRunSummary {
  readonly capacity_before: SourceCapacitySnapshot;
  readonly capacity_after: SourceCapacitySnapshot;
  readonly polls: readonly SourcePollOutcome[];
  /** 端口错误与批内失败的来源数；已写入的条目不会回滚。 */
  readonly failed: number;
  /** 本切片不接模型；显式报告 0，避免把预算当成已实现能力。 */
  readonly model_calls: 0;
  readonly tick: SchedulerTickSummary;
}

export interface ScheduledSourceRunOptions {
  /**
   * 宿主本次认可的绑定集合。缺省表示全部登记来源仍有效；提供时，
   * 不在集合内的来源记为 `revoked` 且不调用轮询器。
   */
  readonly enabled_binding_ids?: readonly string[] | undefined;
}

function boundedInteger(
  value: number,
  minimum: number,
  maximum: number,
  message: string,
): number {
  if (!Number.isInteger(value) || value < minimum || value > maximum) {
    throw new AppError("invalid_request", message);
  }
  return value;
}

function assertSchedule(schedule: SourcePollSchedule): void {
  if (typeof schedule.binding_id !== "string" || schedule.binding_id.length === 0) {
    throw new AppError("invalid_request", "调度来源缺少绑定标识");
  }
  boundedInteger(
    schedule.poll_interval_ms,
    MIN_POLL_INTERVAL_MS,
    MAX_POLL_INTERVAL_MS,
    "轮询间隔无效",
  );
  if (schedule.retry_backoff_ms !== undefined) {
    boundedInteger(
      schedule.retry_backoff_ms,
      MIN_POLL_INTERVAL_MS,
      schedule.poll_interval_ms,
      "自动重试退避无效",
    );
  }
}

/**
 * NEXT-07 切片 4：按连续错误次数计算退避，封顶为轮询间隔。
 *
 * 指数最多放大到 2^16，避免溢出。
 */
function retryDelayMs(
  intervalMs: number,
  backoffMs: number,
  attempt: number,
): number {
  const exponential = Math.min(Math.max(attempt, 1) - 1, 16);
  return Math.min(intervalMs, backoffMs * 2 ** exponential);
}

export class ScheduledSourceRunner {
  private readonly deps: ApplicationDeps;
  private readonly scheduler: SchedulerService;
  private readonly polling: ObservationPollingService;
  private readonly ingest: ObservationIngestService;
  private readonly schedules: readonly SourcePollSchedule[];
  private readonly maxPollsPerRun: number;
  private readonly nextPollMs = new Map<string, number>();
  /** 下一轮从上一次实际尝试之后开始，游标仅保存在当前实例。 */
  private nextScheduleIndex = 0;
  /** NEXT-07 切片 4：连续可重试错误的快速重试次数，仅进程内。 */
  private readonly retryAttempts = new Map<string, number>();

  constructor(options: ScheduledSourceRunnerOptions) {
    this.deps = options.deps;
    this.scheduler = options.scheduler;
    this.polling = options.polling;
    this.ingest = options.ingest;
    this.maxPollsPerRun = boundedInteger(
      options.maxPollsPerRun ?? DEFAULT_MAX_POLLS_PER_RUN,
      1,
      HARD_MAX_POLLS_PER_RUN,
      "单轮轮询来源上限无效",
    );
    if (options.schedules.length > MAX_SCHEDULES) {
      throw new AppError("invalid_request", "登记来源数量超过上限");
    }
    const seen = new Set<string>();
    const schedules: SourcePollSchedule[] = [];
    for (const schedule of options.schedules) {
      assertSchedule(schedule);
      if (seen.has(schedule.binding_id)) {
        throw new AppError("invalid_request", "同一来源登记了重复的轮询计划");
      }
      if (!this.ingest.hasBinding(schedule.binding_id)) {
        throw new AppError("precondition_failed", "调度来源未登记");
      }
      seen.add(schedule.binding_id);
      schedules.push({
        binding_id: schedule.binding_id,
        poll_interval_ms: schedule.poll_interval_ms,
        ...(schedule.retry_backoff_ms === undefined
          ? {}
          : { retry_backoff_ms: schedule.retry_backoff_ms }),
      });
    }
    this.schedules = schedules;
  }

  /**
   * 执行一轮：按频率轮询来源，再运行一次既有调度 tick。
   *
   * 单个来源的端口错误只记为该来源失败并继续其他来源；未配置退避时
   * 下一次在完整间隔之后才重新尝试。配置了 `retry_backoff_ms` 时，
   * 可重试端口错误按指数退避提前重试，最多 3 次。构造期错误与 actor
   * 错误直接抛出。
   */
  async runOnce(
    actor: unknown,
    options: ScheduledSourceRunOptions = {},
  ): Promise<ScheduledSourceRunSummary> {
    requireActor(actor);
    return runCommandAsync(this.deps, "runScheduledSources", async () => {
      const nowMs = Date.parse(this.deps.clock.now());
      const enabled =
        options.enabled_binding_ids === undefined
          ? undefined
          : new Set(options.enabled_binding_ids);
      const capacityBefore = this.capacity();
      const polls: SourcePollOutcome[] = [];
      let failed = 0;
      let polled = 0;
      let stopped: "backpressure" | "poll_limit" | undefined =
        capacityBefore.backpressure ? "backpressure" : undefined;

      const startIndex = this.nextScheduleIndex;
      const scheduleCount = this.schedules.length;
      // 轮询顺序跨轮转动，摘要保持登记顺序。
      for (let offset = 0; offset < scheduleCount; offset += 1) {
        const index = (startIndex + offset) % scheduleCount;
        const schedule = this.schedules[index]!;
        const bindingId = schedule.binding_id;
        if (enabled !== undefined && !enabled.has(bindingId)) {
          polls[index] = { binding_id: bindingId, status: "skipped", reason: "revoked" };
          continue;
        }
        if (!this.ingest.hasBinding(bindingId)) {
          polls[index] = { binding_id: bindingId, status: "skipped", reason: "revoked" };
          continue;
        }
        if (nowMs < (this.nextPollMs.get(bindingId) ?? 0)) {
          polls[index] = { binding_id: bindingId, status: "skipped", reason: "not_due" };
          continue;
        }
        if (stopped !== undefined) {
          polls[index] = { binding_id: bindingId, status: "skipped", reason: stopped };
          continue;
        }
        if (polled >= this.maxPollsPerRun) {
          stopped = "poll_limit";
          polls[index] = { binding_id: bindingId, status: "skipped", reason: "poll_limit" };
          continue;
        }

        polled += 1;
        this.nextScheduleIndex = (index + 1) % scheduleCount;
        try {
          const summary = await this.polling.pollOnce(bindingId);
          // 成功轮询（含批内可重试失败）结束连续错误链，回到完整间隔。
          this.retryAttempts.delete(bindingId);
          this.nextPollMs.set(bindingId, nowMs + schedule.poll_interval_ms);
          polls[index] = {
            binding_id: bindingId,
            status: "polled",
            summary,
            next_poll_at: new Date(
              nowMs + schedule.poll_interval_ms,
            ).toISOString(),
          };
          if (summary.stop_reason === "failed") {
            failed += 1;
          }
        } catch (error) {
          const appError = toAppError(error);
          if (appError.code === "forbidden") {
            // 绑定在构造后失效：视为撤销，不自动恢复或换来源。
            this.nextPollMs.delete(bindingId);
            this.retryAttempts.delete(bindingId);
            polls[index] = { binding_id: bindingId, status: "skipped", reason: "revoked" };
            continue;
          }
          const retry = this.planPortRetry(schedule, appError.code, nowMs);
          const delayMs = retry?.delay_ms ?? schedule.poll_interval_ms;
          this.nextPollMs.set(bindingId, nowMs + delayMs);
          polls[index] = {
            binding_id: bindingId,
            status: "error",
            code: appError.code,
            next_poll_at: new Date(nowMs + delayMs).toISOString(),
            ...(retry === undefined ? {} : { retry }),
          };
          failed += 1;
          this.deps.logger.warn("source.poll_failed", {
            code: appError.code,
          });
        }

        if (this.capacity().backpressure) {
          stopped = "backpressure";
        }
      }

      const tick = this.scheduler.tick(actor);
      const summary: ScheduledSourceRunSummary = {
        capacity_before: capacityBefore,
        capacity_after: this.capacity(),
        polls,
        failed,
        model_calls: 0,
        tick,
      };
      this.deps.logger.info("source.run", { count: polls.length });
      return summary;
    });
  }

  /**
   * NEXT-07 切片 4：仅为可重试端口错误安排提前重试。
   *
   * 连续错误链最多提前重试 `MAX_AUTOMATIC_RETRIES` 次；不可重试错误与
   * 未配置退避的来源清除链并等待完整间隔。计数只保存在进程内。
   */
  private planPortRetry(
    schedule: SourcePollSchedule,
    code: ErrorCode,
    nowMs: number,
  ): SourcePollRetry | undefined {
    const backoffMs = schedule.retry_backoff_ms;
    if (backoffMs === undefined || !AUTOMATIC_RETRY_ERROR_CODES.has(code)) {
      this.retryAttempts.delete(schedule.binding_id);
      return undefined;
    }
    const attempt = (this.retryAttempts.get(schedule.binding_id) ?? 0) + 1;
    if (attempt > MAX_AUTOMATIC_RETRIES) {
      this.retryAttempts.delete(schedule.binding_id);
      return undefined;
    }
    const delayMs = retryDelayMs(schedule.poll_interval_ms, backoffMs, attempt);
    this.retryAttempts.set(schedule.binding_id, attempt);
    return {
      attempt,
      delay_ms: delayMs,
      next_retry_at: new Date(nowMs + delayMs).toISOString(),
    };
  }

  private capacity(): SourceCapacitySnapshot {
    return this.deps.store.read((tx) => {
      const inboxItems = tx.countInboxItems();
      const receipts = tx.countObservationReceipts();
      return {
        inbox_items: inboxItems,
        inbox_limit: this.deps.limits.maxInboxItems,
        observation_receipts: receipts,
        receipt_limit: this.deps.limits.maxObservationReceipts,
        backpressure:
          inboxItems >= this.deps.limits.maxInboxItems ||
          receipts >= this.deps.limits.maxObservationReceipts,
      };
    });
  }
}
