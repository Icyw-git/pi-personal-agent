/**
 * R10/R6 保留期计划器（只读，不删除）。
 *
 * 用户与路线图都要求“先看清再删除”：这里只统计达到保留期且已进入终态的
 * 本地记录，输出计数与最老时间，不读取正文、不返回账户/收件人。
 * 真正的删除需要单独授权批次与逐类确认，本模块不提供 delete。
 */

import { AppError } from "../contracts/errors.js";
import type { StoreLimits } from "../contracts/common.js";
import type { ActionPlan, DeliveryState } from "../contracts/action.js";
import type { DomainStore, DomainTransaction } from "../ports/domainStore.js";
import type { Clock } from "../ports/clock.js";
import { requireActor } from "./support.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_INBOX_DAYS = 7;
const DEFAULT_SUGGESTION_DAYS = 30;
const DEFAULT_PROJECTION_DAYS = 7;
const DEFAULT_DELIVERY_DAYS = 30;
const DEFAULT_ACTION_DAYS = 90;
const TERMINAL_INBOX_STATES = new Set([
  "accepted",
  "converted",
  "dismissed",
  "archived",
  "failed",
]);
const TERMINAL_SUGGESTION_STATES = new Set([
  "accepted",
  "dismissed",
  "expired",
]);
const TERMINAL_PROJECTION_STATES = new Set([
  "consumed",
  "expired",
  "revoked",
]);
const TERMINAL_DELIVERY_STATES = new Set([
  "delivered",
  "failed",
  "abandoned",
]);
/** 执行终态不一定代表证据已结清，例如 SMTP 接受但回执尚未核验。 */
function actionEvidenceIsSettled(
  tx: DomainTransaction,
  plan: ActionPlan,
): boolean {
  const state = plan.execution_state;
  if (
    state !== "succeeded" &&
    state !== "failed" &&
    state !== "cancelled" &&
    state !== "expired"
  ) {
    return false;
  }

  const receipt = tx.findReceiptByPlan(plan.plan_id);
  const intent = tx.findIntentByOperation(plan.operation_id);
  if (state === "cancelled" || state === "expired") {
    return receipt === undefined && intent === undefined;
  }
  if (
    intent?.plan_id !== plan.plan_id ||
    receipt?.operation_id !== plan.operation_id ||
    receipt.execution_state !== state
  ) {
    return false;
  }
  // 已明确拒绝的派发没有远端对象可核验，回执按契约为 failed + pending。
  return state === "succeeded"
    ? receipt.verification === "verified"
    : receipt.verification === "pending" && receipt.next_reconcile_at === undefined;
}

export type RetentionClass =
  | "inbox_items"
  | "suggestions"
  | "projection_grants"
  | "deliveries" | "action_plans";

export interface RetentionClassPlan {
  readonly class: RetentionClass;
  readonly retention_days: number;
  readonly cutoff: string;
  readonly eligible: number;
  readonly oldest_at?: string | undefined;
}

export interface RetentionPlan {
  readonly generated_at: string;
  readonly classes: readonly RetentionClassPlan[];
  /** 固定为 false：计划器不删除任何本地记录。 */
  readonly delete_supported: false;
  readonly note: "plan_only_terminal_records";
}

export interface RetentionPlannerOptions {
  readonly store: DomainStore;
  readonly clock: Clock;
  readonly limits: StoreLimits;
  readonly inboxDays?: number | undefined;
  readonly suggestionDays?: number | undefined;
  readonly projectionDays?: number | undefined;
  readonly deliveryDays?: number | undefined;
  readonly actionDays?: number | undefined;
}

function boundedDays(value: number, field: string): number {
  if (!Number.isInteger(value) || value < 1 || value > 3_650) {
    throw new AppError("invalid_request", `${field} 保留天数无效`);
  }
  return value;
}

function cutoffOf(now: string, days: number): string {
  return new Date(Date.parse(now) - days * DAY_MS).toISOString();
}

function oldest(values: readonly string[]): string | undefined {
  let result: string | undefined;
  for (const value of values) {
    if (result === undefined || Date.parse(value) < Date.parse(result)) {
      result = value;
    }
  }
  return result;
}

export class RetentionPlanner {
  private readonly store: DomainStore;
  private readonly clock: Clock;
  private readonly limits: StoreLimits;
  private readonly days: {
    readonly inbox: number;
    readonly suggestion: number;
    readonly projection: number;
    readonly delivery: number;
    readonly action: number;
  };

  constructor(options: RetentionPlannerOptions) {
    this.store = options.store;
    this.clock = options.clock;
    this.limits = options.limits;
    this.days = {
      inbox: boundedDays(options.inboxDays ?? DEFAULT_INBOX_DAYS, "收集项"),
      suggestion: boundedDays(
        options.suggestionDays ?? DEFAULT_SUGGESTION_DAYS,
        "建议",
      ),
      projection: boundedDays(
        options.projectionDays ?? DEFAULT_PROJECTION_DAYS,
        "投影",
      ),
      delivery: boundedDays(
        options.deliveryDays ?? DEFAULT_DELIVERY_DAYS,
        "通知投递",
      ),
      action: boundedDays(options.actionDays ?? DEFAULT_ACTION_DAYS, "行动计划"),
    };
  }

  plan(actor: unknown): RetentionPlan {
    requireActor(actor);
    const now = this.clock.now();
    const classes = this.store.read((tx) => {
      const inboxCutoff = cutoffOf(now, this.days.inbox);
      const inbox = tx
        .listInboxItems()
        .filter(
          (item) =>
            TERMINAL_INBOX_STATES.has(item.state) &&
            Date.parse(item.received_at) < Date.parse(inboxCutoff),
        )
        .map((item) => item.received_at);

      const suggestionCutoff = cutoffOf(now, this.days.suggestion);
      const suggestions = tx
        .listSuggestions(this.limits.maxSuggestions)
        .filter(
          (item) =>
            TERMINAL_SUGGESTION_STATES.has(item.status) &&
            Date.parse(item.updated_at) < Date.parse(suggestionCutoff),
        )
        .map((item) => item.updated_at);

      const projectionCutoff = cutoffOf(now, this.days.projection);
      const projections = tx
        .listProjectionGrants(this.limits.maxProjectionGrants)
        .filter(
          (record) =>
            TERMINAL_PROJECTION_STATES.has(record.grant.state) &&
            Date.parse(record.grant.updated_at) < Date.parse(projectionCutoff),
        )
        .map((record) => record.grant.updated_at);

      const deliveryCutoff = cutoffOf(now, this.days.delivery);
      // AUDIT-56 同类口径：`listDeliveries` 有 100 条上限，用列表长度会把
      // 超过上限的候选少报成 100。改为按状态真实计数，仍不读取载荷。
      let deliveryEligible = 0;
      let deliveryOldest: string | undefined;
      for (const state of TERMINAL_DELIVERY_STATES) {
        const terminal = state as DeliveryState;
        deliveryEligible += tx.countTerminalDeliveriesBefore(
          terminal,
          deliveryCutoff,
        );
        const oldestAt = tx.oldestTerminalDeliveryAt(terminal, deliveryCutoff);
        if (
          oldestAt !== undefined &&
          (deliveryOldest === undefined ||
            Date.parse(oldestAt) < Date.parse(deliveryOldest))
        ) {
          deliveryOldest = oldestAt;
        }
      }

      const actionCutoff = cutoffOf(now, this.days.action);
      const actions = tx
        .listActionPlans()
        .filter(
          (plan) =>
            Date.parse(plan.updated_at) < Date.parse(actionCutoff) &&
            actionEvidenceIsSettled(tx, plan),
        )
        .map((plan) => plan.updated_at);

      return [
        {
          class: "inbox_items" as const,
          retention_days: this.days.inbox,
          cutoff: inboxCutoff,
          eligible: inbox.length,
          ...(oldest(inbox) === undefined ? {} : { oldest_at: oldest(inbox) }),
        },
        {
          class: "suggestions" as const,
          retention_days: this.days.suggestion,
          cutoff: suggestionCutoff,
          eligible: suggestions.length,
          ...(oldest(suggestions) === undefined
            ? {}
            : { oldest_at: oldest(suggestions) }),
        },
        {
          class: "projection_grants" as const,
          retention_days: this.days.projection,
          cutoff: projectionCutoff,
          eligible: projections.length,
          ...(oldest(projections) === undefined
            ? {}
            : { oldest_at: oldest(projections) }),
        },
        {
          class: "deliveries" as const,
          retention_days: this.days.delivery,
          cutoff: deliveryCutoff,
          eligible: deliveryEligible,
          ...(deliveryOldest === undefined
            ? {}
            : { oldest_at: deliveryOldest }),
        },
        {
          class: "action_plans" as const,
          retention_days: this.days.action,
          cutoff: actionCutoff,
          eligible: actions.length,
          ...(oldest(actions) === undefined
            ? {}
            : { oldest_at: oldest(actions) }),
        },
      ];
    });
    return {
      generated_at: now,
      classes,
      delete_supported: false,
      note: "plan_only_terminal_records",
    };
  }
}
