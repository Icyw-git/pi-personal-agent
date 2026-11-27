/**
 * private Pi 的每日/每周回顾工具。
 *
 * 模型只选择周期、来源和每来源上限；宿主固定尾随时间窗、用途和当前
 * 配对设备。结果复用 ReviewService 的确定性投影并移除内部标识与事实
 * 原文，不创建批准、派发、通知或连接器调用。
 */

import { z } from "zod";
import {
  LOCAL_REVIEW_MAX_LIMIT,
  LOCAL_REVIEW_PERIODS,
  LOCAL_REVIEW_SOURCES,
  type LocalReviewActionType,
  type LocalReviewPeriod,
  type LocalReviewSource,
  type LocalReviewSourceSummary,
} from "../contracts/review.js";
import { localReviewActionTypesSchema, parseInput } from "../contracts/schemas.js";
import { localReviewWindow } from "../domain/reviewSchedule.js";
import type { LaneToolDefinition, PrivateLaneToolContext } from "../ports/laneRunner.js";
import type { Clock } from "../ports/clock.js";
import type { DeviceApprovalService } from "./deviceApprovalService.js";
import type { ReviewService } from "./reviewService.js";
import { requirePairedDeviceActor } from "./support.js";

export const PRIVATE_REVIEW_TOOL_NAME = "get_private_review";

const DEFAULT_LIMIT_PER_SOURCE = 10;
const inputSchema = z
  .strictObject({
    period: z.enum(LOCAL_REVIEW_PERIODS),
    action_types: localReviewActionTypesSchema.optional(),
    sources: z
      .array(z.enum(LOCAL_REVIEW_SOURCES))
      .min(1)
      .max(LOCAL_REVIEW_SOURCES.length)
      .optional(),
    limit_per_source: z
      .number()
      .int()
      .min(1)
      .max(LOCAL_REVIEW_MAX_LIMIT)
      .optional(),
  })
  .refine(
    (value) =>
      value.sources === undefined ||
      new Set(value.sources).size === value.sources.length,
    { message: "duplicate_review_source", path: ["sources"] },
  );

function reviewPath(
  period: LocalReviewPeriod,
  sources: readonly LocalReviewSource[],
  limitPerSource: number,
  actionTypes: readonly LocalReviewActionType[] = [],
): string {
  const params = new URLSearchParams({
    period,
    purpose: "context_use",
    limit_per_source: String(limitPerSource),
  });
  for (const source of sources) {
    params.append("sources", source);
  }
  for (const actionType of actionTypes) {
    params.append("action_types", actionType);
  }
  return `/mobile/review/page?${params.toString()}`;
}

function safeEntry(entry: LocalReviewSourceSummary["entries"][number]) {
  switch (entry.kind) {
    case "commitments":
      return {
        kind: entry.kind,
        state: entry.state,
        label: entry.label,
        overdue: entry.overdue,
        reason: entry.reason,
        ...(entry.due_at === undefined ? {} : { due_at: entry.due_at }),
        ...(entry.due_timezone === undefined
          ? {}
          : { due_timezone: entry.due_timezone }),
        updated_at: entry.updated_at,
      };
    case "inbox":
      return {
        kind: entry.kind,
        state: entry.state,
        source_kind: entry.source_kind,
        source_trust: entry.source_trust,
        preview: entry.preview,
        received_at: entry.received_at,
        updated_at: entry.updated_at,
      };
    case "actions":
      return {
        kind: entry.kind,
        action_type: entry.action_type,
        execution_state: entry.execution_state,
        verification: entry.verification,
        needs_attention: entry.needs_attention,
        updated_at: entry.updated_at,
      };
    case "accounts":
      return {
        kind: entry.kind,
        state: entry.state,
        health: entry.health,
        updated_at: entry.updated_at,
      };
    case "facts":
      return {
        kind: entry.kind,
        fact_kind: entry.fact_kind,
        state: entry.state,
        observed_at: entry.observed_at,
        ...(entry.confirmed_at === undefined
          ? {}
          : { confirmed_at: entry.confirmed_at }),
      };
  }
}

function safeSource(summary: LocalReviewSourceSummary) {
  return {
    source: summary.source,
    total: summary.total,
    returned: summary.entries.length,
    truncated: summary.truncated,
    counts: summary.counts,
    excluded_by_purpose: summary.excluded_by_purpose,
    entries: summary.entries.map(safeEntry),
  };
}

export interface PrivateReviewAgentServiceOptions {
  readonly review: Pick<ReviewService, "getDeviceReview">;
  readonly approvals: Pick<DeviceApprovalService, "listPending">;
  readonly clock: Pick<Clock, "now">;
}

export class PrivateReviewAgentService {
  private readonly review: PrivateReviewAgentServiceOptions["review"];
  private readonly approvals: PrivateReviewAgentServiceOptions["approvals"];
  private readonly clock: PrivateReviewAgentServiceOptions["clock"];

  constructor(options: PrivateReviewAgentServiceOptions) {
    this.review = options.review;
    this.approvals = options.approvals;
    this.clock = options.clock;
  }

  toolsFor(
    actor: unknown,
    _context: PrivateLaneToolContext,
  ): readonly LaneToolDefinition[] {
    requirePairedDeviceActor(actor);
    return [{
      name: PRIVATE_REVIEW_TOOL_NAME,
      label: "Review my private day or week",
      description:
        "Read a bounded private review of commitments, Inbox, action receipts, accounts, and saved facts for the last day or week. Use action_types to read specific kinds of local receipts, such as course.submit and course.resubmit when asked whether coursework was submitted. An upload is a distinct action. You can link open_path to let the user inspect the same review and open original receipts. The result contains no internal identifiers or fact values. It cannot approve, execute, query a platform, or notify.",
      parameters: z.toJSONSchema(inputSchema),
      execute: async (_id, args, signal) => {
        const verifiedActor = requirePairedDeviceActor(actor);
        const parsed = parseInput(inputSchema, args);
        signal?.throwIfAborted();

        // The existing pending projection is the active-device check.
        this.approvals.listPending(verifiedActor);
        signal?.throwIfAborted();

        const sources = parsed.sources ?? (parsed.action_types === undefined ? LOCAL_REVIEW_SOURCES : ["actions"] as const);
        const limitPerSource =
          parsed.limit_per_source ?? DEFAULT_LIMIT_PER_SOURCE;
        const now = this.clock.now();
        const view = this.review.getDeviceReview(verifiedActor, {
          period: parsed.period,
          window: localReviewWindow(parsed.period, now),
          sources,
          action_types: parsed.action_types,
          purpose: "context_use",
          limit_per_source: limitPerSource,
        });
        signal?.throwIfAborted();

        return JSON.stringify({
          generated_at: view.generated_at,
          period: view.period,
          window: view.window,
          purpose: view.purpose,
          sources: view.sources.map(safeSource),
          ...(view.action_types === undefined ? {} : { action_types: view.action_types }),
          open_path: reviewPath(view.period, sources, limitPerSource, view.action_types),
          model: "none",
          external_effects: "none",
          model_calls: 0,
          connector_calls: 0,
        });
      },
    }];
  }
}
