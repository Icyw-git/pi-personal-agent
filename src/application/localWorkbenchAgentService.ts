/**
 * private Pi 的本机工作台只读快照。
 *
 * 工具先由既有设备待处理服务核验当前配对设备，再读取今日事项与待处理
 * 动作的安全摘要。结果不进入 Inbox、计划、批准或台账，也不开放执行。
 */

import { z } from "zod";
import { FACT_KINDS } from "../contracts/common.js";
import { parseInput } from "../contracts/schemas.js";
import type { LaneToolDefinition, PrivateLaneToolContext } from "../ports/laneRunner.js";
import type { DeviceApprovalService } from "./deviceApprovalService.js";
import { createEmailAttachmentTool, type EmailAttachmentToolOptions } from "./emailAttachmentTool.js";
import type { SearchService } from "./searchService.js";
import { requirePairedDeviceActor } from "./support.js";
import type { TodayService } from "./todayService.js";

export const LOCAL_WORKBENCH_AGENT_TOOL_NAME = "get_my_workbench";
export const PRIVATE_WORKSPACE_SEARCH_TOOL_NAME =
  "search_private_workspace";

const MAX_ITEMS_PER_SECTION = 8;
const MAX_SELECTABLE_ITEMS_PER_SECTION = 32;
const DEFAULT_SEARCH_RESULTS = 10;
const MAX_SEARCH_RESULTS = 50;
const DEFAULT_EXCERPT_CHARS = 400;
const MIN_EXCERPT_CHARS = 120;
const MAX_EXCERPT_CHARS = 800;
const inputSchema = z.strictObject({
  items_per_section: z
    .number()
    .int()
    .min(1)
    .max(MAX_SELECTABLE_ITEMS_PER_SECTION)
    .optional(),
});
const searchInputSchema = z.strictObject({
  query: z.string().trim().min(1).max(200).optional(),
  fact_kind: z.enum(FACT_KINDS).optional(),
  limit: z.number().int().min(1).max(MAX_SEARCH_RESULTS).optional(),
  excerpt_chars: z
    .number()
    .int()
    .min(MIN_EXCERPT_CHARS)
    .max(MAX_EXCERPT_CHARS)
    .optional(),
}).refine(({ query, fact_kind }) => query !== undefined || fact_kind !== undefined);

export interface LocalWorkbenchAgentServiceOptions {
  readonly today: Pick<TodayService, "getTodayForPairedDevice">;
  readonly search: Pick<
    SearchService,
    "searchCurrentForPairedDevice"
  >;
  readonly approvals: Pick<DeviceApprovalService, "listPending">;
  readonly emailAttachments?: EmailAttachmentToolOptions | undefined;
}

export class LocalWorkbenchAgentService {
  private readonly today: LocalWorkbenchAgentServiceOptions["today"];
  private readonly search: LocalWorkbenchAgentServiceOptions["search"];
  private readonly approvals: LocalWorkbenchAgentServiceOptions["approvals"];
  private readonly emailAttachments?: EmailAttachmentToolOptions | undefined;

  constructor(options: LocalWorkbenchAgentServiceOptions) {
    this.today = options.today;
    this.search = options.search;
    this.approvals = options.approvals;
    this.emailAttachments = options.emailAttachments;
  }

  toolsFor(actor: unknown, context?: PrivateLaneToolContext): readonly LaneToolDefinition[] {
    const verifiedActor = requirePairedDeviceActor(actor);
    const emailAttachments = context?.record_output === undefined || this.emailAttachments === undefined
      ? undefined
      : createEmailAttachmentTool(verifiedActor, { ...context, record_output: context.record_output }, this.emailAttachments);
    return [{
      name: LOCAL_WORKBENCH_AGENT_TOOL_NAME,
      label: "Read my workbench",
      description:
        "Read a bounded private snapshot of the current user's workbench: upcoming commitments, items needing confirmation or attention, and pending approvals, dispatch, or result checks. Use it when the user asks what they need to do, confirm, track, or verify. Returns up to 8 items per section by default; increase items_per_section when the user asks for a fuller list. It cannot approve, execute, reconcile, or change anything.",
      parameters: z.toJSONSchema(inputSchema),
      execute: async (_id, args, signal) => {
        const verifiedActor = requirePairedDeviceActor(actor);
        const parsed = parseInput(inputSchema, args);
        signal?.throwIfAborted();

        // listPending verifies that the paired device is still active before
        // any private workbench content is read.
        const pending = this.approvals.listPending(verifiedActor);
        signal?.throwIfAborted();
        const today = this.today.getTodayForPairedDevice(verifiedActor);
        signal?.throwIfAborted();

        const itemLimit =
          parsed.items_per_section ?? MAX_ITEMS_PER_SECTION;
        const upcoming = today.upcoming.slice(0, itemLimit);
        const needsConfirmation = today.needs_confirmation.slice(
          0,
          itemLimit,
        );
        const needsAttention = today.needs_attention.slice(
          0,
          itemLimit,
        );
        const actions = pending.items.slice(0, itemLimit);

        return JSON.stringify({
          generated_at: today.generated_at,
          counts: {
            inbox_needs_review: today.counts.inbox_needs_review,
            commitment_candidates: today.counts.commitment_candidates,
            fact_candidates: today.counts.fact_candidates,
            commitments_upcoming: today.counts.commitments_upcoming,
            needs_attention: today.counts.needs_attention,
            pending_actions: pending.items.length,
            pending_approval: pending.counts.approval,
            pending_dispatch: pending.counts.dispatch,
            pending_verification: pending.counts.verification,
            pending_in_flight: pending.counts.in_flight,
          },
          limits: { items_per_section: itemLimit },
          upcoming: upcoming.map((item) => ({
            title: item.title,
            kind: item.kind,
            state: item.state,
            ...(item.due_at === undefined ? {} : { due_at: item.due_at }),
            ...(item.due_timezone === undefined
              ? {}
              : { due_timezone: item.due_timezone }),
            due_confirmation: item.due_confirmation,
            overdue: item.overdue,
            ...(item.waiting_for === undefined
              ? {}
              : { waiting_for: item.waiting_for }),
            ...(item.next_action === undefined
              ? {}
              : { next_action: item.next_action }),
          })),
          needs_confirmation: needsConfirmation.map((item) => ({
            entity_kind: item.entity_kind,
            label: item.label,
            state: item.state,
            ...(item.source_trust === undefined
              ? {}
              : { source_trust: item.source_trust }),
          })),
          needs_attention: needsAttention.map((item) => ({
            entity_kind: item.entity_kind,
            code: item.code,
            label: item.label,
          })),
          pending_actions: actions.map((item) => ({
            ledger: item.ledger,
            action_type: item.action_type,
            state: item.state,
            pending_kind: item.pending_kind,
            effect: item.effect,
            ...(item.expires_at === undefined
              ? {}
              : { expires_at: item.expires_at }),
            needs_attention: item.needs_attention,
          })),
          truncated: {
            upcoming: today.upcoming.length > upcoming.length,
            needs_confirmation:
              today.needs_confirmation.length > needsConfirmation.length,
            needs_attention:
              today.needs_attention.length > needsAttention.length,
            pending_actions: pending.items.length > actions.length,
          },
        });
      },
    }, {
      name: PRIVATE_WORKSPACE_SEARCH_TOOL_NAME,
      label: "Search my private workspace",
      description: "Search active private Inbox items, commitments and "
        + (context?.proactive_research ? "confirmed facts" : "confirmed or candidate facts")
        + " by a short keyword or phrase. For current confirmed memories, set fact_kind (for example preference) and omit query if you do not know the wording. Returns at most 10 matches with 400-character excerpts by default. Set limit and excerpt_chars when needed. Results contain kind, state and time. When available, email_attachments lists numbered attachments for use_private_email_attachment. This tool reads locally saved content.",
      parameters: {
        ...z.toJSONSchema(searchInputSchema),
        anyOf: [{ required: ["query"] }, { required: ["fact_kind"] }],
      },
      execute: async (_id, args, signal) => {
        const verifiedActor = requirePairedDeviceActor(actor);
        const parsed = parseInput(searchInputSchema, args);
        signal?.throwIfAborted();

        // The same pending projection is the existing active-device check.
        this.approvals.listPending(verifiedActor);
        signal?.throwIfAborted();
        const result = this.search.searchCurrentForPairedDevice(
          verifiedActor,
          parsed,
          context?.proactive_research === true,
        );
        signal?.throwIfAborted();

        for (const source of result.email_sources ?? []) {
          context?.record_artifact?.({ kind: "email_source", ...source });
        }

        return JSON.stringify({
          query: parsed.query,
          fact_kind: parsed.fact_kind,
          total_matches: result.total_matches,
          returned: result.hits.length,
          truncated: result.total_matches > result.hits.length,
          limits: {
            results: parsed.limit ?? DEFAULT_SEARCH_RESULTS,
            excerpt_chars:
              parsed.excerpt_chars ?? DEFAULT_EXCERPT_CHARS,
          },
          results: result.hits,
          ...(emailAttachments === undefined ? {} : {
            email_attachments: (result.email_sources ?? []).flatMap((source) => {
              const detail = emailAttachments.describe(source);
              return detail === undefined ? [] : [detail];
            }),
          }),
        });
      },
    }, ...(emailAttachments === undefined ? [] : [emailAttachments.tool])];
  }
}
