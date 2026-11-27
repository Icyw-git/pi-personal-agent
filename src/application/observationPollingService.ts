/**
 * E1-e-2 / NEXT-07：有界轮询受理与失败台账。
 *
 * 宿主按 `binding_id` 显式注入轮询器；一次 `pollOnce` 只调用一次端口，
 * 不重试、不换来源、不启动定时器，也不访问网络以外的宿主状态。整批信封
 * 先经来源绑定、事件白名单与正文大小校验，全部通过后才逐条走既有
 * `ObservationIngestService`，因此不会出现“前几条已落库、后一条才非法”
 * 的部分写入。
 *
 * NEXT-07 在既有持久受理/去重上增加有界失败处理：
 * - 可重试错误按事件累计尝试次数，达到上限转死信；
 * - 确定性冲突（同键异载荷、版本/修订冲突、非法请求、超限、越权、
 *   前置失败）立即转死信，不再重复尝试；
 * - 死信是终态，后续批次跳过该事件并继续推进游标，避免毒事件卡住整条来源；
 * - 受理成功会清除该事件的历史失败行；摘要只返回计数与稳定错误码。
 *
 * 失败台账键与受理回执一致（上游事件身份），不存正文、收件人或远端响应。
 * 游标只保存在本进程内；重启后从开头重读，由回执去重、由失败台账续跑。
 *
 * NEXT-07 切片 2 增加只读投影与单条死信手动恢复：恢复把死信改为可重试并
 * 保留原有证据，复位同来源全部内存游标，下一次轮询从头重读、由持久回执
 * 去重；不立即受理、不重放正文、不调用连接器。
 *
 * NEXT-07 切片 3 在死信提交后排队一条低敏提醒（`system` 来源）；提醒写入
 * 使用独立事务，失败只记录稳定错误码，不改变死信行、原始错误或游标。
 *
 * NEXT-07 切片 5 允许宿主显式配置提醒的静默时段与 UTC 每日预算：命中时只把
 * 本地 Delivery 顺延到更晚的计划时间，不丢弃、不改写死信台账，也不产生
 * 第二条提醒或外部写。
 *
 * NEXT-07 切片 6 增加按来源的有界批量死信恢复：只标识一个已登记来源范围，
 * 单次最多把 `limit` 条最旧死信改为可重试，可重试记录与其它来源不受影响；
 * 仍不立即受理、不重放正文、不调用连接器。
 */

import type {
  InboundFailureBulkRecoveryResult,
  InboundFailureNotificationPolicy,
  InboundFailureProjection,
  InboundFailureRecoveryResult,
  ObservationEnvelope,
  ObservationFailureRecord,
  ObservationFailureResult,
  ObservationPollBatch,
  ObservationPollFailure,
  ObservationPollSummary,
  ObservationSourceBinding,
} from "../contracts/observation.js";
import { AppError, toAppError, type ErrorCode } from "../contracts/errors.js";
import { assertInboundFailureNotificationPolicy } from "../domain/inboundFailureNotification.js";
import {
  observationFailureRefSchema,
  observationFailureSourceSchema,
  observationPollBatchSchema,
  parseInput,
} from "../contracts/schemas.js";
import type {
  ObservationPoller,
  ObservationPollerBinding,
} from "../ports/observationPoller.js";
import { InflightCallRegistry } from "./inflightCalls.js";
import type { ObservationIngestService } from "./observationIngestService.js";
import { queueInboundFailureNotification } from "./notificationService.js";
import {
  requireActor,
  runCommand,
  runCommandAsync,
  withTimeout,
  type ApplicationDeps,
} from "./support.js";
import type { ObservationReadAuthGate } from "./observationReadAuthGate.js";

const DEFAULT_MAX_ITEMS_PER_POLL = 20;
const HARD_MAX_ITEMS_PER_POLL = 50;
const DEFAULT_POLL_TIMEOUT_MS = 5_000;
const MIN_POLL_TIMEOUT_MS = 100;
const MAX_POLL_TIMEOUT_MS = 60_000;
const DEFAULT_DEAD_LETTER_AFTER_ATTEMPTS = 3;
const HARD_MAX_DEAD_LETTER_AFTER_ATTEMPTS = 10;
const DEFAULT_FAILURE_LIST_LIMIT = 50;
const HARD_MAX_FAILURE_LIST_LIMIT = 200;

/**
 * 确定性失败：同一输入重试不会改变结果，立即转为死信。
 * 其余错误（容量、内部错误等）按尝试上限重试。
 */
const PERMANENT_FAILURE_CODES: ReadonlySet<ErrorCode> = new Set<ErrorCode>([
  "event_id_conflict",
  "object_version_conflict",
  "revision_conflict",
  "invalid_request",
  "payload_too_large",
  "forbidden",
  "precondition_failed",
]);

export interface ObservationPollingOptions {
  readonly deps: ApplicationDeps;
  readonly ingest: ObservationIngestService;
  /** 宿主显式装配的轮询器；未装配的来源不会被自动发现或替换。 */
  readonly pollers: readonly ObservationPollerBinding[];
  /** 由宿主选择启用。只给持有当前读取会话的账号来源发起轮询。 */
  readonly readAuth?: ObservationReadAuthGate | undefined;
  readonly maxItemsPerPoll?: number | undefined;
  readonly timeoutMs?: number | undefined;
  /** 可重试错误达到该次数后转死信；确定性冲突不受此上限影响。 */
  readonly deadLetterAfterAttempts?: number | undefined;
  /** 死信提醒的静默时段与每日预算；省略时立即排队。 */
  readonly notificationPolicy?: InboundFailureNotificationPolicy | undefined;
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

export class ObservationPollingService {
  private readonly deps: ApplicationDeps;
  private readonly ingest: ObservationIngestService;
  private readonly pollers: ReadonlyMap<string, ObservationPoller>;
  private readonly readAuth: ObservationReadAuthGate | undefined;
  private readonly maxItemsPerPoll: number;
  private readonly timeoutMs: number;
  private readonly deadLetterAfterAttempts: number;
  private readonly notificationPolicy:
    | InboundFailureNotificationPolicy
    | undefined;
  private readonly cursors = new Map<string, string>();
  private readonly inflight = new InflightCallRegistry(1);
  // 底层已结算不等于游标已提交；保留消费门直到整次 pollOnce 收尾。
  private readonly processing = new Set<string>();

  constructor(options: ObservationPollingOptions) {
    this.deps = options.deps;
    this.ingest = options.ingest;
    this.readAuth = options.readAuth;
    this.maxItemsPerPoll = boundedInteger(
      options.maxItemsPerPoll ?? DEFAULT_MAX_ITEMS_PER_POLL,
      1,
      HARD_MAX_ITEMS_PER_POLL,
      "单次轮询上限无效",
    );
    this.timeoutMs = boundedInteger(
      options.timeoutMs ?? DEFAULT_POLL_TIMEOUT_MS,
      MIN_POLL_TIMEOUT_MS,
      MAX_POLL_TIMEOUT_MS,
      "轮询超时无效",
    );
    this.deadLetterAfterAttempts = boundedInteger(
      options.deadLetterAfterAttempts ?? DEFAULT_DEAD_LETTER_AFTER_ATTEMPTS,
      1,
      HARD_MAX_DEAD_LETTER_AFTER_ATTEMPTS,
      "死信尝试上限无效",
    );
    if (options.notificationPolicy !== undefined) {
      assertInboundFailureNotificationPolicy(options.notificationPolicy);
    }
    this.notificationPolicy = options.notificationPolicy;

    const pollers = new Map<string, ObservationPoller>();
    for (const entry of options.pollers) {
      if (!this.ingest.hasBinding(entry.binding_id)) {
        throw new AppError("precondition_failed", "轮询器绑定了未登记的来源");
      }
      if (pollers.has(entry.binding_id)) {
        throw new AppError("precondition_failed", "同一来源登记了多个轮询器");
      }
      if (typeof entry.poller?.poll !== "function") {
        throw new AppError("invalid_request", "轮询器缺少 poll 方法");
      }
      pollers.set(entry.binding_id, entry.poller);
    }
    this.pollers = pollers;
  }

  /**
   * 对单个已登记来源执行一次有界轮询。
   *
   * 未登记来源为 `forbidden`；没有装配轮询器为 `connector_unavailable`；
   * 已装配的认证检查失败为 `reauth_required`，端口超时为 `deadline_exceeded`，
   * 均不写入观察项。死信条目被跳过且不阻断本批；
   * 遇到可重试失败时记录台账后停止本批、不推进游标。返回的摘要只含计数与
   * 稳定错误码，不含正文。
   */
  pollOnce(bindingId: string): Promise<ObservationPollSummary> {
    const binding = this.ingest.getBinding(bindingId);
    if (binding === undefined) {
      return Promise.reject(new AppError("forbidden", "入站来源绑定未登记"));
    }
    const poller = this.pollers.get(bindingId);
    if (poller === undefined) {
      return Promise.reject(
        new AppError("connector_unavailable", "该来源未装配轮询器"),
      );
    }

    if (this.processing.has(bindingId)) {
      return Promise.reject(new AppError("precondition_failed", "该来源轮询尚未收尾"));
    }
    const call = this.inflight.begin(bindingId);
    if (call === undefined) {
      return Promise.reject(new AppError("precondition_failed", "该来源轮询尚未收尾"));
    }
    this.processing.add(bindingId);

    return runCommandAsync(this.deps, "pollObservations", async () => {
      const cursor = this.cursors.get(bindingId);
      let pending: Promise<ObservationPollBatch>;
      try {
        this.readAuth?.assertReadAuthorized(binding);
        pending = poller.poll({
          binding_id: bindingId,
          ...(cursor === undefined ? {} : { cursor }),
          max_items: this.maxItemsPerPoll,
        }, call.signal);
      } catch (error) {
        call.finish();
        throw error;
      }
      // 只有底层真正结算才释放名额；迟到结果不进入受理或游标提交路径。
      void pending.then(call.finish, call.finish);
      let response: ObservationPollBatch;
      try {
        response = await withTimeout(pending, this.timeoutMs);
      } catch (error) {
        call.abort();
        throw error;
      }

      const batch = this.parseBatch(response);
      const envelopes = this.validateBatch(bindingId, batch);

      let accepted = 0;
      let duplicates = 0;
      let skippedDeadLetter = 0;
      for (let index = 0; index < envelopes.length; index += 1) {
        const envelope = envelopes[index];
        if (envelope === undefined) {
          throw new AppError("internal_error", "轮询批次索引损坏");
        }
        const previous = this.readFailure(binding, envelope.event_id);
        if (previous?.state === "dead_letter") {
          skippedDeadLetter += 1;
          continue;
        }
        try {
          const ack = this.ingest.ingest(bindingId, envelope);
          if (ack.duplicate) {
            duplicates += 1;
          } else {
            accepted += 1;
          }
          if (previous !== undefined) {
            this.clearFailure(binding, envelope.event_id);
          }
        } catch (error) {
          const appError = toAppError(error);
          const failure: ObservationPollFailure = {
            index,
            event_id: envelope.event_id,
            code: appError.code,
          };
          this.deps.logger.warn("observation.poll_failed", {
            code: appError.code,
            count: accepted,
          });
          const failureRecord = this.recordFailure(
            binding,
            envelope,
            appError.code,
            previous,
          );
          return {
            binding_id: bindingId,
            polled: envelopes.length,
            accepted,
            duplicates,
            stop_reason: "failed" as const,
            failure,
            ...(skippedDeadLetter === 0
              ? {}
              : { skipped_dead_letter: skippedDeadLetter }),
            ...(failureRecord === undefined
              ? {}
              : { failure_record: failureRecord }),
          };
        }
      }

      if (batch.next_cursor === undefined) {
        this.cursors.delete(bindingId);
      } else {
        this.cursors.set(bindingId, batch.next_cursor);
      }
      this.deps.logger.info("observation.polled", {
        count: envelopes.length,
      });
      return {
        binding_id: bindingId,
        polled: envelopes.length,
        accepted,
        duplicates,
        stop_reason: "completed" as const,
        ...(skippedDeadLetter === 0
          ? {}
          : { skipped_dead_letter: skippedDeadLetter }),
      };
    }).finally(() => this.processing.delete(bindingId));
  }

  /**
   * 只读失败台账投影：死信在前，其余按最近失败时间倒序。
   * 不返回正文、摘要或远端响应；不提供自动重试或状态改写入口。
   */
  listFailures(
    limit: number = DEFAULT_FAILURE_LIST_LIMIT,
  ): readonly ObservationFailureRecord[] {
    const bounded = boundedInteger(
      limit,
      1,
      HARD_MAX_FAILURE_LIST_LIMIT,
      "失败台账查询上限无效",
    );
    return runCommand(this.deps, "listObservationFailures", () =>
      this.deps.store.read((tx) => tx.listObservationFailures(bounded)),
    );
  }

  /**
   * 工作台只读投影：整表计数 + 有界列表（死信在前）。
   *
   * 与 `listFailures` 相同，不返回正文、摘要或远端响应；额外要求本机工作台
   * actor，避免被设备或控制面直接读取。
   */
  getFailureProjection(
    actor: unknown,
    limit: number = DEFAULT_FAILURE_LIST_LIMIT,
  ): InboundFailureProjection {
    requireActor(actor);
    const bounded = boundedInteger(
      limit,
      1,
      HARD_MAX_FAILURE_LIST_LIMIT,
      "失败台账查询上限无效",
    );
    return runCommand(this.deps, "getInboundFailureProjection", () =>
      this.deps.store.read((tx) => ({
        configured: true as const,
        total: tx.countObservationFailures(),
        dead_letter: tx.countObservationFailures("dead_letter"),
        retrying: tx.countObservationFailures("retrying"),
        limit: bounded,
        failures: tx.listObservationFailures(bounded),
      })),
    );
  }

  /**
   * 手动恢复一条死信：把本地死信改为可重试并保留原失败证据。
   *
   * 复位同来源全部已装配 binding 的内存游标，下一次轮询从起点重读，由
   * 持久回执去重；只有该事件再次受理成功才删除失败行。尝试次数继续累计，
   * 不重置预算。可重试记录、未知记录与越权 actor 均被拒绝且不写任何行。
   */
  recoverFailure(
    actor: unknown,
    input: unknown,
  ): InboundFailureRecoveryResult {
    requireActor(actor);
    const parsed = parseInput(observationFailureRefSchema, input);
    return runCommand(this.deps, "recoverInboundFailure", () => {
      const recoveredAt = this.deps.clock.now();
      const { record: previous, bindingIds } = this.deps.store.transaction((tx) => {
        const record = tx.findObservationFailure(
          parsed.connector_id,
          parsed.scope_kind,
          parsed.scope_id,
          parsed.event_id,
        );
        if (record === undefined) {
          throw new AppError("precondition_failed", "入站失败记录不存在");
        }
        if (record.state !== "dead_letter") {
          throw new AppError("precondition_failed", "仅死信记录可手动恢复");
        }
        const bindingIds = this.requireRecoveryBindings([record]);
        const { dead_lettered_at: _deadLetteredAt, ...evidence } = record;
        tx.updateObservationFailure({ ...evidence, state: "retrying" }, record.attempts);
        return { record, bindingIds };
      });
      // 事务成功返回后才重置完整来源范围，提交失败不得改变内存游标。
      for (const bindingId of bindingIds) this.cursors.delete(bindingId);
      this.deps.logger.info("observation.failure_recovered", {
        count: previous.attempts,
      });
      return {
        connector_id: previous.connector_id,
        scope_kind: previous.scope_kind,
        scope_id: previous.scope_id,
        event_id: previous.event_id,
        previous_state: previous.state,
        previous_attempts: previous.attempts,
        retry: "next_poll" as const,
        connector_calls: 0 as const,
        remote_effects: "none" as const,
        recovered_at: recoveredAt,
      };
    });
  }

  /**
   * NEXT-07 切片 6：按来源有界批量恢复死信。
   *
   * 只把该来源最旧的至多 `limit` 条死信改为可重试，并保留全部失败证据；
   * 复位同来源内存游标后由下一次轮询从头重读。可重试记录与其它来源不受
   * 影响；空来源重复调用是幂等的，返回 `recovered=0` 与已排空状态。
   */
  recoverFailuresBySource(
    actor: unknown,
    input: unknown,
  ): InboundFailureBulkRecoveryResult {
    requireActor(actor);
    const parsed = parseInput(observationFailureSourceSchema, input);
    return runCommand(this.deps, "recoverInboundFailures", () => {
      const recoveredAt = this.deps.clock.now();
      const outcome = this.deps.store.transaction((tx) => {
        const records = tx.listDeadLettersBySource(
          parsed.connector_id,
          parsed.scope_kind,
          parsed.scope_id,
          parsed.limit,
        );
        const bindingIds = this.requireRecoveryBindings(records);
        for (const record of records) {
          const { dead_lettered_at: _deadLetteredAt, ...evidence } = record;
          tx.updateObservationFailure({ ...evidence, state: "retrying" }, record.attempts);
        }
        const remaining = tx.countObservationFailuresBySource(
          parsed.connector_id,
          parsed.scope_kind,
          parsed.scope_id,
          "dead_letter",
        );
        return { recovered: records.length, remaining, bindingIds };
      });
      for (const bindingId of outcome.bindingIds) this.cursors.delete(bindingId);
      if (outcome.recovered > 0) {
        this.deps.logger.info("observation.failures_recovered", {
          count: outcome.recovered,
        });
      }
      return {
        connector_id: parsed.connector_id,
        scope_kind: parsed.scope_kind,
        scope_id: parsed.scope_id,
        recovered: outcome.recovered,
        source_drained: outcome.remaining === 0,
        remaining_dead_letter: outcome.remaining,
        retry: "next_poll" as const,
        connector_calls: 0 as const,
        remote_effects: "none" as const,
        recovered_at: recoveredAt,
      };
    });
  }

  /**
   * 失败键归属完整来源，不依赖历史 binding_id；重绑仍须身份与事件白名单一致。
   * 全范围先检查再写库，任一同源 binding 未收尾都可能覆盖重置，必须拒绝。
   * 空 bulk 不重置游标，也不要求宿主仍装配该来源。
   */
  private requireRecoveryBindings(
    records: readonly ObservationFailureRecord[],
  ): readonly string[] {
    const source = records[0];
    if (source === undefined) return [];
    const bindings: ObservationSourceBinding[] = [];
    for (const bindingId of this.pollers.keys()) {
      const binding = this.ingest.getBinding(bindingId);
      if (binding !== undefined &&
          binding.connector_id === source.connector_id &&
          binding.scope_kind === source.scope_kind &&
          binding.scope_id === source.scope_id) {
        if (this.inflight.count(bindingId) > 0 || this.processing.has(bindingId)) {
          throw new AppError("precondition_failed", "该来源轮询尚未收尾，不能恢复");
        }
        bindings.push(binding);
      }
    }
    for (const record of records) {
      if (!bindings.some((binding) =>
        binding.source_kind === record.source_kind &&
        binding.event_types.includes(record.event_type))) {
        throw new AppError("precondition_failed", "该来源未装配身份一致的重读轮询器");
      }
    }
    return bindings.map((binding) => binding.binding_id);
  }

  private parseBatch(response: unknown): {
    readonly envelopes: readonly unknown[];
    readonly next_cursor?: string | undefined;
  } {
    try {
      return parseInput(observationPollBatchSchema, response);
    } catch {
      throw new AppError("connector_response_invalid", "轮询响应格式无效");
    }
  }

  /** 整批预校验：任一条不合格时，本批零写入。 */
  private validateBatch(
    bindingId: string,
    batch: { readonly envelopes: readonly unknown[] },
  ): readonly ObservationEnvelope[] {
    if (batch.envelopes.length > this.maxItemsPerPoll) {
      throw new AppError("connector_response_invalid", "轮询结果超过单次上限");
    }
    return batch.envelopes.map((raw) =>
      this.ingest.validateEnvelope(bindingId, raw),
    );
  }

  private readFailure(
    binding: ObservationSourceBinding,
    eventId: string,
  ): ObservationFailureRecord | undefined {
    return this.deps.store.read((tx) =>
      tx.findObservationFailure(
        binding.connector_id,
        binding.scope_kind,
        binding.scope_id,
        eventId,
      ),
    );
  }

  /**
   * 累计一次失败并按规则决定是否转死信。
   *
   * 台账写入失败不覆盖原始轮询失败，也不推进游标；本次摘要省略
   * `failure_record`，下次轮询会重新尝试该事件。
   */
  private recordFailure(
    binding: ObservationSourceBinding,
    envelope: ObservationEnvelope,
    code: ErrorCode,
    previous: ObservationFailureRecord | undefined,
  ): ObservationFailureResult | undefined {
    const attempts = (previous?.attempts ?? 0) + 1;
    const deadLetter =
      PERMANENT_FAILURE_CODES.has(code) ||
      attempts >= this.deadLetterAfterAttempts;
    const state = deadLetter ? ("dead_letter" as const) : ("retrying" as const);
    const now = this.deps.clock.now();
    const record: ObservationFailureRecord = {
      binding_id: binding.binding_id,
      connector_id: binding.connector_id,
      source_kind: binding.source_kind,
      scope_kind: binding.scope_kind,
      scope_id: binding.scope_id,
      event_id: envelope.event_id,
      event_type: envelope.event_type,
      object_id: envelope.object_id,
      code,
      attempts,
      state,
      first_failed_at: previous?.first_failed_at ?? now,
      last_failed_at: now,
      ...(deadLetter ? { dead_lettered_at: now } : {}),
    };

    try {
      this.deps.store.transaction((tx) => {
        if (previous === undefined) {
          tx.insertObservationFailure(record);
        } else {
          tx.updateObservationFailure(record, previous.attempts);
        }
      });
    } catch (error) {
      const recordError = toAppError(error);
      this.deps.logger.warn("observation.failure_record_failed", {
        code: recordError.code,
        count: attempts,
      });
      return undefined;
    }

    if (deadLetter) {
      this.deps.logger.warn("observation.dead_lettered", { count: attempts });
      this.notifyDeadLetter(record);
    }
    return { attempts, state };
  }

  /**
   * 死信提醒与失败台账分离：提醒写入失败不回滚已提交的死信行，
   * 也不改变本次轮询摘要或游标。同一事件键由通知去重保证只提醒一次。
   */
  private notifyDeadLetter(record: ObservationFailureRecord): void {
    try {
      const policy = this.notificationPolicy;
      this.deps.store.transaction((tx) => {
        queueInboundFailureNotification(
          this.deps,
          tx,
          record,
          record.last_failed_at,
          policy === undefined ? {} : { policy },
        );
      });
    } catch (error) {
      this.deps.logger.warn("observation.failure_notify_failed", {
        code: toAppError(error).code,
        count: 1,
      });
    }
  }

  /**
   * 受理已经提交后清除历史失败行；清理失败只记录稳定错误码，
   * 不回滚已落库的受理结果，也不改变本次轮询摘要。
   */
  private clearFailure(
    binding: ObservationSourceBinding,
    eventId: string,
  ): void {
    try {
      this.deps.store.transaction((tx) =>
        tx.deleteObservationFailure(
          binding.connector_id,
          binding.scope_kind,
          binding.scope_id,
          eventId,
        ),
      );
    } catch (error) {
      this.deps.logger.warn("observation.failure_clear_failed", {
        code: toAppError(error).code,
      });
    }
  }
}
