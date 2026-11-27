/**
 * NEXT-06 本机回顾用例。
 *
 * 两条路径共用同一确定性读取：
 * - `getReview`：已解锁本机工作台的显式请求，返回有界回顾视图；
 * - `runScheduled`：宿主显式触发一次策略回顾，按周期键去重后排队低敏摘要。
 *
 * 两者都不调用模型、连接器或网络，不创建批准、意图或外部写；回顾内容
 * 只进入私密视图，通知载荷只有计数与不透明引用。
 */

import type {
  LocalReviewRequest,
  LocalReviewRunResult,
  LocalReviewSkipReason,
  LocalReviewSourceTotals,
  LocalReviewTickEntry,
  LocalReviewTickSummary,
  LocalReviewView,
} from "../contracts/review.js";
import type {
  ActionExecutionState,
  ActionVerificationState,
} from "../contracts/action.js";
import {
  LOCAL_REVIEW_DEFAULT_LIMIT,
  LOCAL_REVIEW_DIGEST_TEMPLATE_ID,
  LOCAL_REVIEW_MAX_POLICIES_PER_TICK,
} from "../contracts/review.js";
import type { AutomationPolicy } from "../contracts/entities.js";
import { parseInput, workbenchReviewInputSchema } from "../contracts/schemas.js";
import { isAppError } from "../contracts/errors.js";
import {
  buildLocalReview,
  LOCAL_REVIEW_BASE_PROFILE,
  type ReviewActionInput,
} from "../domain/review.js";
import { maxFactSourceRevision } from "../domain/fact.js";
import { tombstoneBlocks } from "../domain/tombstone.js";
import { aggregateCourseUploadDispatchState } from "../domain/courseDispatchAggregate.js";
import { makeSubmissionPlanId } from "../contracts/ids.js";
import { messageActionType } from "../contracts/message.js";
import type {
  LedgerDispatchState,
  LedgerPlanState,
} from "../contracts/maintenance.js";
import {
  assertAutomationScheduleForTemplate,
  buildLocalReviewDigestArgs,
  localReviewPeriodKey,
  localReviewRequest,
  localReviewSourceId,
  localReviewTotals,
  nextLocalReviewPeriodStart,
  planLocalReviewDelivery,
  LOCAL_REVIEW_TEMPLATE_ID,
} from "../domain/reviewSchedule.js";
import { profileForPolicy } from "../domain/scheduler.js";
import { isInboxItemSuppressed } from "./inboxService.js";
import { queueLocalReviewNotification } from "./notificationService.js";
import {
  readObjectText,
  requireActor,
  requirePairedDeviceActor,
  runCommand,
  type ApplicationDeps,
} from "./support.js";
import type { DomainTransaction } from "../ports/domainStore.js";

const ZERO_TOTALS: LocalReviewSourceTotals = Object.freeze({
  commitments: 0,
  inbox: 0,
  actions: 0,
  accounts: 0,
  facts: 0,
});

const REVIEW_ATTENTION_VERIFICATIONS: ReadonlySet<ActionVerificationState> =
  new Set(["mismatch", "unverified", "inconclusive"]);

function latestTimestamp(left: string, right: string): string {
  return Date.parse(right) > Date.parse(left) ? right : left;
}

function reviewExecutionState(
  planState: LedgerPlanState,
  dispatchState?: LedgerDispatchState | undefined,
): ActionExecutionState {
  switch (dispatchState) {
    case "dispatching":
    case "intent_recorded":
      return "dispatch_intent";
    case "succeeded":
      return "succeeded";
    case "failed":
      return "failed";
    case "unknown":
      return "unknown";
    case undefined:
      break;
  }

  switch (planState) {
    case "prepared":
    case "awaiting_approval":
    case "approved":
    case "dispatch_intent":
    case "dispatched":
    case "succeeded":
    case "failed":
    case "unknown":
    case "expired":
      return planState;
    case "cancelled":
    case "discarded":
      return "cancelled";
  }
}

function reviewNeedsAttention(
  planState: LedgerPlanState,
  verification: ActionVerificationState,
  dispatchState?: LedgerDispatchState | undefined,
): boolean {
  return (
    planState === "failed" ||
    planState === "unknown" ||
    planState === "dispatch_intent" ||
    dispatchState === "failed" ||
    dispatchState === "unknown" ||
    dispatchState === "dispatching" ||
    dispatchState === "intent_recorded" ||
    REVIEW_ATTENTION_VERIFICATIONS.has(verification)
  );
}

/**
 * AUDIT-09：策略回顾的账户范围。
 *
 * `accounts` 是策略声明的可展示账户（只用于账户来源的状态元数据）；
 * `content` 只含其中当前仍为 `active` 的账户。内容来源（承诺、收集项、
 * 行动、事实）只读取 `content` 范围内的对象，且在读取标题/预览等私密
 * 对象之前完成过滤。策略声明为空时返回 `undefined`，保持旧策略的全量
 * 只读行为；非空但无可用账户时得到空集合，计数为零而不读取任何内容。
 */
interface ReviewAccountScope {
  readonly accounts: ReadonlySet<string>;
  readonly content: ReadonlySet<string>;
}

/** 承诺必须至少绑定一个账户，且全部落在可用范围内才读取标题。 */
function inCommitmentScope(
  scope: ReviewAccountScope | undefined,
  accountIds: readonly string[],
): boolean {
  return (
    scope === undefined ||
    (accountIds.length > 0 &&
      accountIds.every((accountId) => scope.content.has(accountId)))
  );
}

/** 单一账户对象（收集项、行动、事实）必须绑定范围内且仍可用的账户。 */
function inContentScope(
  scope: ReviewAccountScope | undefined,
  accountId: string | undefined,
): boolean {
  return (
    scope === undefined ||
    (accountId !== undefined && scope.content.has(accountId))
  );
}

export class ReviewService {
  // 仅实例内轮转，不持久化；重启从头处理，周期去重仍由持久 Delivery 保证。
  private lastProcessedPolicyId: string | undefined;

  constructor(private readonly deps: ApplicationDeps) {}

  getReview(actor: unknown, input: unknown): LocalReviewView {
    requireActor(actor);
    return this.readReview(input, "getLocalReview");
  }

  /**
   * NEXT-06 切片 3：已配对手机的只读回顾。
   *
   * 与 `getReview` 使用同一确定性读取；不写通知、不调用模型或连接器。
   * actor 必须由宿主在验证设备断言后构造，不能由客户端自报。
   */
  getDeviceReview(actor: unknown, input: unknown): LocalReviewView {
    requirePairedDeviceActor(actor);
    return this.readReview(input, "getDeviceLocalReview");
  }

  private readReview(
    input: unknown,
    command: "getLocalReview" | "getDeviceLocalReview",
  ): LocalReviewView {
    const parsed = parseInput(workbenchReviewInputSchema, input);
    return runCommand(this.deps, command, () =>
      this.deps.store.read((tx) => {
        const request: LocalReviewRequest = {
          period: parsed.period,
          window: {
            start_at: parsed.window.start_at,
            end_at: parsed.window.end_at,
          },
          sources: parsed.sources,
          action_types: parsed.action_types,
          purpose: parsed.purpose,
          limit_per_source:
            parsed.limit_per_source ?? LOCAL_REVIEW_DEFAULT_LIMIT,
        };
        return this.buildReview(tx, request, this.deps.clock.now());
      }),
    );
  }

  /**
   * 宿主触发一次策略回顾。
   *
   * 不要求工作台解锁：调用方是本地宿主组合根，返回结果只含状态、计数与
   * 不透明引用；私密条目仍只经 `getReview` 的解锁路径读取。
   */
  runScheduled(actor: unknown): LocalReviewRunResult {
    requireActor(actor);
    return runCommand(this.deps, "runScheduledReview", () =>
      this.deps.store.transaction((tx) => {
        const policy = this.reviewPolicies(tx)[0];
        if (policy === undefined) {
          return this.skipped("unregistered", ZERO_TOTALS);
        }
        return this.runPolicy(tx, policy, this.deps.clock.now());
      }),
    );
  }

  /**
   * NEXT-06 切片 4：宿主触发的回顾调度循环体。
   *
   * 不启动 timer、不自动重试：宿主按自己的节拍调用本方法。每个 tick 从
   * 上一成功轮的末尾之后按 `policy_id` 升序环形处理有界数量的策略，
   * skipped 也占名额并推进；逐个保留原有门顺序与持久周期去重。
   * 单个事务内完成，避免半排队；未选策略不读取来源。游标仅实例内保留，
   * 重启从头轮转，不保证跨重启公平性，但仍按持久周期键去重。
   */
  runScheduledTick(actor: unknown): LocalReviewTickSummary {
    requireActor(actor);
    return runCommand(this.deps, "runScheduledReviewTick", () => {
      const summary = this.deps.store.transaction((tx) => this.runTick(tx));
      // 提交成功后才推进；事务失败保留旧游标，空成功轮清空游标。
      this.lastProcessedPolicyId = summary.entries.at(-1)?.policy_id;
      return summary;
    });
  }

  private runTick(tx: DomainTransaction): LocalReviewTickSummary {
    const now = this.deps.clock.now();
    const policies = this.reviewPolicies(tx);
    const lastProcessedPolicyId = this.lastProcessedPolicyId;
    const startIndex = lastProcessedPolicyId === undefined
      ? 0
      : Math.max(
          0,
          policies.findIndex((policy) => policy.policy_id > lastProcessedPolicyId),
        );
    const limit = Math.min(LOCAL_REVIEW_MAX_POLICIES_PER_TICK, policies.length);
    const selected = policies.slice(startIndex, startIndex + limit);
    if (selected.length < limit) {
      selected.push(...policies.slice(0, limit - selected.length));
    }
    const entries: LocalReviewTickEntry[] = selected.map((policy) => {
      const result = this.runPolicy(tx, policy, now);
      const nextDueAt =
        result.period === undefined
          ? undefined
          : nextLocalReviewPeriodStart(result.period, now);
      return {
        policy_id: policy.policy_id,
        result,
        ...(nextDueAt === undefined ? {} : { next_due_at: nextDueAt }),
      };
    });
    const summary: LocalReviewTickSummary = {
      policies: policies.length,
      processed: entries.length,
      truncated: policies.length > entries.length,
      queued: entries.filter((entry) => entry.result.outcome === "queued").length,
      deferred: entries.filter((entry) => entry.result.outcome === "deferred")
        .length,
      skipped: entries.filter((entry) => entry.result.outcome === "skipped")
        .length,
      entries,
      model: "none",
      external_effects: "none",
      model_calls: 0,
      connector_calls: 0,
    };
    this.deps.logger.info("review.tick", { count: summary.processed });
    return summary;
  }

  private reviewPolicies(
    tx: DomainTransaction,
  ): readonly AutomationPolicy[] {
    return tx
      .listAutomationPolicies()
      .filter((item) => item.template_id === LOCAL_REVIEW_TEMPLATE_ID)
      .sort((left, right) =>
        left.policy_id < right.policy_id
          ? -1
          : left.policy_id > right.policy_id
            ? 1
            : 0,
      );
  }

  private buildReview(
    tx: DomainTransaction,
    request: LocalReviewRequest,
    now: string,
    scope?: ReviewAccountScope | undefined,
  ): LocalReviewView {
    const selected = new Set(request.sources);

    // AUDIT-09：先按账户范围过滤，再读取标题/预览等私密对象；范围内没有
    // 账户或对象未绑定账户时失败关闭，不把其他账户的内容扩进摘要。
    const commitments = selected.has("commitments")
      ? tx
          .listCommitments()
          .filter((commitment) =>
            inCommitmentScope(scope, commitment.account_ids),
          )
          .map((commitment) => ({
            commitment,
            title: readObjectText(tx, commitment.title_ref, ""),
          }))
      : [];
    const inbox = selected.has("inbox")
      ? tx
          .listInboxItems()
          .filter((item) =>
            inContentScope(scope, item.account_id) && !isInboxItemSuppressed(tx, item),
          )
          .map((item) => ({
            item,
            preview: readObjectText(tx, item.content_ref, ""),
          }))
      : [];
    const actions = selected.has("actions")
      ? this.reviewActions(tx, scope)
      : [];
    const accounts = selected.has("accounts")
      ? tx
          .listAccounts()
          .filter(
            (account) =>
              scope === undefined || scope.accounts.has(account.account_id),
          )
      : [];
    const facts = selected.has("facts")
      ? tx
          .listFacts()
          .filter((fact) => inContentScope(scope, fact.account_id))
      : [];
    const suppressedFacts = new Set(
      selected.has("facts")
        ? facts
            .filter((fact) =>
              tombstoneBlocks(
                tx.listTombstonesFor("fact", fact.fact_id),
                "fact",
                fact.fact_id,
                fact.generation,
                maxFactSourceRevision(fact),
              ),
            )
            .map((fact) => fact.fact_id)
        : [],
    );

    return buildLocalReview({
      now,
      request,
      commitments,
      inbox,
      actions,
      accounts,
      facts,
      suppressedFacts,
      policies: tx.listAutomationPolicies(),
      latestDelivery: tx.findLatestDeliveryByTemplate(
        LOCAL_REVIEW_DIGEST_TEMPLATE_ID,
      ),
    });
  }

  private reviewActions(
    tx: DomainTransaction,
    scope: ReviewAccountScope | undefined,
  ): readonly ReviewActionInput[] {
    const email = tx
      .listActionPlans()
      .filter((plan) => inContentScope(scope, plan.account_id))
      .map((plan): ReviewActionInput => {
        const receipt = tx.findReceiptByPlan(plan.plan_id);
        const verification =
          receipt?.verification ??
          (plan.execution_state === "dispatch_intent"
            ? "inconclusive"
            : "pending");
        return {
          plan_id: plan.plan_id,
          safe_ref: plan.safe_ref,
          revision: plan.revision,
          action_type: plan.action_type,
          execution_state: plan.execution_state,
          verification,
          needs_attention: reviewNeedsAttention(
            plan.execution_state,
            verification,
          ),
          updated_at: plan.updated_at,
        };
      });

    const social = tx
      .listSocialReactPlans()
      .filter((plan) => inContentScope(scope, plan.account_id))
      .map((plan): ReviewActionInput => {
        const dispatch = tx.findSocialReactDispatchByPlan(plan.plan_id);
        const verification = dispatch?.verification ?? "pending";
        const executionState = reviewExecutionState(plan.state, dispatch?.state);
        return {
          plan_id: plan.plan_id,
          safe_ref: plan.safe_ref,
          revision: dispatch?.revision ?? plan.revision,
          action_type: "social.react",
          execution_state: executionState,
          verification,
          needs_attention: reviewNeedsAttention(
            plan.state,
            verification,
            dispatch?.state,
          ),
          updated_at:
            dispatch === undefined
              ? plan.updated_at
              : latestTimestamp(plan.updated_at, dispatch.updated_at),
        };
      });

    const uploadDispatches = new Map<
      string,
      ReturnType<DomainTransaction["listCourseUploadDispatches"]>[number][]
    >();
    for (const dispatch of tx.listCourseUploadDispatches()) {
      const existing = uploadDispatches.get(dispatch.plan_id) ?? [];
      existing.push(dispatch);
      uploadDispatches.set(dispatch.plan_id, existing);
    }
    const courseUploads = tx
      .listCourseUploadPlans()
      .filter((plan) => inContentScope(scope, plan.account_id))
      .map((plan): ReviewActionInput => {
        const dispatches = uploadDispatches.get(plan.plan_id) ?? [];
        const dispatchState = aggregateCourseUploadDispatchState(dispatches);
        const verification =
          dispatchState === undefined ? "pending" : "inconclusive";
        let updatedAt = plan.updated_at;
        let revision = plan.revision;
        for (const dispatch of dispatches) {
          updatedAt = latestTimestamp(updatedAt, dispatch.updated_at);
          revision = Math.max(revision, dispatch.revision);
        }
        return {
          plan_id: plan.plan_id,
          safe_ref: plan.safe_ref,
          revision,
          action_type: "course.upload",
          execution_state: reviewExecutionState(plan.state, dispatchState),
          verification,
          needs_attention: reviewNeedsAttention(
            plan.state,
            verification,
            dispatchState,
          ),
          updated_at: updatedAt,
        };
      });

    const courseSubmissions = tx
      .listCourseSubmissionPlans()
      .filter((plan) => inContentScope(scope, plan.account_id))
      .map((plan): ReviewActionInput => {
        const dispatch = tx.findCourseSubmissionDispatchByPlan(
          makeSubmissionPlanId(plan.plan_id),
        );
        const verification = dispatch?.state === "succeeded" ? "verified"
          : dispatch === undefined ? "pending" : "inconclusive";
        return {
          plan_id: plan.plan_id,
          safe_ref: plan.safe_ref,
          revision: dispatch?.revision ?? plan.revision,
          action_type:
            plan.mode === "resubmit" ? "course.resubmit" : "course.submit",
          execution_state: reviewExecutionState(plan.state, dispatch?.state),
          verification,
          needs_attention: reviewNeedsAttention(
            plan.state,
            verification,
            dispatch?.state,
          ),
          updated_at:
            dispatch === undefined
              ? plan.updated_at
              : latestTimestamp(plan.updated_at, dispatch.updated_at),
        };
      });

    const messages = tx
      .listMessageSendPlans()
      .filter((plan) => inContentScope(scope, plan.account_id))
      .map((plan): ReviewActionInput => {
        const dispatch = tx.findMessageSendDispatchByPlan(plan.plan_id);
        const verification = dispatch?.verification ?? "pending";
        return {
          plan_id: plan.plan_id,
          safe_ref: plan.safe_ref,
          revision: dispatch?.revision ?? plan.revision,
          action_type: messageActionType(plan.canonicalization_version),
          execution_state: reviewExecutionState(plan.state, dispatch?.state),
          verification,
          needs_attention: reviewNeedsAttention(
            plan.state,
            verification,
            dispatch?.state,
          ),
          updated_at:
            dispatch === undefined
              ? plan.updated_at
              : latestTimestamp(plan.updated_at, dispatch.updated_at),
        };
      });

    return [
      ...email,
      ...social,
      ...courseUploads,
      ...courseSubmissions,
      ...messages,
    ];
  }

  private runPolicy(
    tx: DomainTransaction,
    policy: AutomationPolicy,
    now: string,
  ): LocalReviewRunResult {
    if (policy.state !== "enabled") {
      return this.skipped("paused", ZERO_TOTALS, policy.policy_id);
    }
    const config = policy.schedule?.local_review;
    if (config === undefined) {
      return this.skipped("invalid_policy", ZERO_TOTALS, policy.policy_id);
    }
    try {
      assertAutomationScheduleForTemplate(policy.template_id, policy.schedule);
    } catch (error) {
      if (isAppError(error) && error.code === "invalid_request") {
        return this.skipped("invalid_policy", ZERO_TOTALS, policy.policy_id);
      }
      throw error;
    }

    const mode = policy.schedule?.notification?.mode ?? "immediate";
    if (mode === "off") {
      return this.skipped("notification_off", ZERO_TOTALS, policy.policy_id, config.period);
    }

    const request = localReviewRequest(config, now);
    const periodKey = localReviewPeriodKey(request.period, now);
    const sourceId = localReviewSourceId(
      policy.policy_id,
      request.period,
      periodKey,
    );
    if (tx.findLatestDeliveryBySource("system", sourceId) !== undefined) {
      return this.skipped(
        "already_queued",
        ZERO_TOTALS,
        policy.policy_id,
        request.period,
      );
    }

    // 只有通过全部门后才读取被选来源，暂停/关闭时不去接触私密内容。
    // AUDIT-09：策略限定了账户时，读取前先按声明范围与当前授权裁剪。
    const view = this.buildReview(
      tx,
      request,
      now,
      this.reviewScope(tx, policy),
    );
    const totals = localReviewTotals(view.sources);
    const profile = profileForPolicy(LOCAL_REVIEW_BASE_PROFILE, policy.schedule);
    const plan = planLocalReviewDelivery({
      now,
      profile,
      countScheduled: (from, to) =>
        tx.countDeliveriesByTemplate(LOCAL_REVIEW_DIGEST_TEMPLATE_ID, from, to),
    });
    const args = buildLocalReviewDigestArgs({
      policy_id: policy.policy_id,
      period: request.period,
      period_key: periodKey,
      totals,
    });
    const delivery = queueLocalReviewNotification(this.deps, tx, {
      source_id: sourceId,
      args,
      plan,
      now,
    });

    return {
      outcome: plan.deferred ? "deferred" : "queued",
      policy_id: policy.policy_id,
      period: request.period,
      review_ref: args.review_ref,
      window: request.window,
      delivery_id: delivery.delivery_id,
      delivery_state: delivery.state,
      ...(delivery.next_retry_at === undefined
        ? {}
        : { next_retry_at: delivery.next_retry_at }),
      counts: totals,
      model: "none",
      external_effects: "none",
      model_calls: 0,
      connector_calls: 0,
    };
  }

  /**
   * AUDIT-09：从策略声明与账户当前状态计算回顾范围。
   *
   * 旧策略（`account_ids` 为空）保持全量只读；限定范围的策略只读取声明
   * 账户，且内容来源额外要求账户当前为 `active`。暂停、过期、撤销或尚未
   * 完成连接的账户不贡献内容，也不会因绑定关系被扩成其他账户的内容。
   */
  private reviewScope(
    tx: DomainTransaction,
    policy: AutomationPolicy,
  ): ReviewAccountScope | undefined {
    if (policy.account_ids.length === 0) {
      return undefined;
    }
    const accounts = new Set(policy.account_ids);
    const content = new Set(
      tx
        .listAccounts()
        .filter(
          (account) =>
            accounts.has(account.account_id) && account.state === "active",
        )
        .map((account) => account.account_id),
    );
    return { accounts, content };
  }

  private skipped(
    reason: LocalReviewSkipReason,
    counts: LocalReviewSourceTotals,
    policyId?: string,
    period?: LocalReviewRequest["period"],
  ): LocalReviewRunResult {
    return {
      outcome: "skipped",
      reason,
      ...(policyId === undefined ? {} : { policy_id: policyId }),
      ...(period === undefined ? {} : { period }),
      counts,
      model: "none",
      external_effects: "none",
      model_calls: 0,
      connector_calls: 0,
    };
  }
}
