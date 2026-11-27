/**
 * private Pi 的手机自然语言 Inbox 工具。
 *
 * 工具创建待整理项，并在用户明确要求时整理、延后、忽略或归档一个既有
 * 来源；不确认事务、不写事实、不准备或执行外部行动。
 */

import { z } from "zod";
import {
  isInstant,
  type InboxState,
} from "../contracts/common.js";
import type { InboxItem } from "../contracts/entities.js";
import { parseInput } from "../contracts/schemas.js";
import type {
  LaneToolDefinition,
  PrivateLaneToolContext,
} from "../ports/laneRunner.js";
import type { DomainTransaction } from "../ports/domainStore.js";
import type { DeviceApprovalService } from "./deviceApprovalService.js";
import {
  isInboxItemSuppressed,
  type InboxService,
} from "./inboxService.js";
import { readStoredEmail } from "./storedEmail.js";
import {
  digestParts,
  requirePairedDeviceActor,
  type ApplicationDeps,
} from "./support.js";

export const PRIVATE_INBOX_CAPTURE_TOOL_NAME =
  "capture_private_inbox_item";
export const PRIVATE_INBOX_MANAGEMENT_TOOL_NAME =
  "manage_private_inbox";

const MAX_CAPTURE_CHARS = 4_000;
const inputSchema = z.strictObject({
  content: z.string().trim().min(1).max(MAX_CAPTURE_CHARS),
});
const targetSchema = z.strictObject({
  match_text: z.string().trim().min(1).max(500),
  updated_at: z.string().refine(isInstant, "invalid_instant").optional(),
});
const managementInputSchema = z.discriminatedUnion("operation", [
  z.strictObject({
    operation: z.literal("triage"),
    target: targetSchema,
  }),
  z.strictObject({
    operation: z.literal("defer"),
    target: targetSchema,
  }),
  z.strictObject({
    operation: z.literal("dismiss"),
    target: targetSchema,
  }),
  z.strictObject({
    operation: z.literal("archive"),
    target: targetSchema,
  }),
]);

type ManagementInput = z.infer<typeof managementInputSchema>;

interface InboxMatch {
  readonly item: InboxItem;
  readonly text: string;
}

const SEARCHABLE_STATES: ReadonlySet<InboxState> = new Set([
  "received",
  "triaging",
  "needs_review",
  "accepted",
  "converted",
  "deferred",
  "failed",
]);
const TRIAGE_ACTIVE_STATES: ReadonlySet<InboxState> = new Set([
  "received",
  "failed",
  "deferred",
]);
const TRIAGE_ALREADY_APPLIED: ReadonlySet<InboxState> = new Set([
  "needs_review",
  "accepted",
  "converted",
]);
const DEFER_ACTIVE_STATES: ReadonlySet<InboxState> = new Set([
  "received",
  "triaging",
  "failed",
]);
const DISMISS_ACTIVE_STATES: ReadonlySet<InboxState> = new Set([
  "received",
  "triaging",
  "needs_review",
  "deferred",
  "failed",
]);
const ARCHIVE_ACTIVE_STATES: ReadonlySet<InboxState> = new Set([
  "accepted",
  "converted",
]);

function normalizedText(value: string): string {
  return value.normalize("NFKC").trim().replace(/\s+/gu, " ");
}

function inboxText(item: InboxItem, tx: DomainTransaction): string {
  return tx.getObject(item.content_ref).content;
}

function matchesTarget(
  item: InboxMatch,
  target: ManagementInput["target"],
): boolean {
  return (
    normalizedText(item.text).includes(normalizedText(target.match_text)) &&
    (target.updated_at === undefined ||
      item.item.updated_at === target.updated_at)
  );
}

export interface PrivateInboxAgentServiceOptions {
  readonly deps: ApplicationDeps;
  readonly inbox: Pick<
    InboxService,
    | "captureInferredForPairedDevice"
    | "triageForDevice"
    | "dismissForDevice"
    | "deferForDevice"
    | "archiveForDevice"
  >;
  readonly approvals: Pick<DeviceApprovalService, "listPending">;
}

export class PrivateInboxAgentService {
  private readonly deps: PrivateInboxAgentServiceOptions["deps"];
  private readonly inbox: PrivateInboxAgentServiceOptions["inbox"];
  private readonly approvals: PrivateInboxAgentServiceOptions["approvals"];

  constructor(options: PrivateInboxAgentServiceOptions) {
    this.deps = options.deps;
    this.inbox = options.inbox;
    this.approvals = options.approvals;
  }

  toolsFor(
    actor: unknown,
    context: PrivateLaneToolContext,
  ): readonly LaneToolDefinition[] {
    requirePairedDeviceActor(actor);
    return [
      {
        name: PRIVATE_INBOX_CAPTURE_TOOL_NAME,
        label: "Save a private inbox item",
        description:
          "Save one private item that the user asks Pi to remember, note, or bring forward later. The item enters the private Inbox for review and is not a confirmed task, fact, approval, or external action. Use this when the user wants to retain information rather than immediately asking to execute an action. Do not include secrets or credentials.",
        parameters: z.toJSONSchema(inputSchema),
        execute: async (_id, args, signal) => {
          const verifiedActor = requirePairedDeviceActor(actor);
          const parsed = parseInput(inputSchema, args);
          signal?.throwIfAborted();

          // The existing pending projection is the active-device check.
          this.approvals.listPending(verifiedActor);
          signal?.throwIfAborted();

          const captureRequestId =
            `agent_capture_${digestParts([
              "private-inbox",
              verifiedActor.device_id,
              context.request_id,
              parsed.content,
            ]).slice(0, 64)}`;
          const item = this.inbox.captureInferredForPairedDevice(
            verifiedActor,
            {
              request_id: captureRequestId,
              content: parsed.content,
            },
          );
          signal?.throwIfAborted();
          context.record_artifact?.({
            kind: "inbox_item",
            object_id: item.inbox_item_id,
            revision: item.revision,
          });

          return JSON.stringify({
            status: "saved_for_review",
            kind: "inbox_item",
            state: item.state,
            message: "已放入私密待确认事项。",
            open_path: "/mobile/pending",
          });
        },
      },
      {
        name: PRIVATE_INBOX_MANAGEMENT_TOOL_NAME,
        label: "Manage a private inbox item",
        description:
          "Triage, defer, dismiss, or archive one existing private Inbox item only when the user explicitly asks for that change. First use search_private_workspace to find a distinctive substring and its time; put that substring in target.match_text and pass target.updated_at when repeated matches need disambiguation. Triage uses the existing deterministic parser and may create a commitment candidate. Dismiss removes a pending source without creating a candidate. Archive only applies to sources already accepted or converted. This does not confirm a task, alter facts, create approvals, or execute external actions.",
        parameters: z.toJSONSchema(managementInputSchema),
        execute: async (_id, args, signal) => {
          const verifiedActor = requirePairedDeviceActor(actor);
          const parsed = parseInput(managementInputSchema, args);
          signal?.throwIfAborted();

          this.approvals.listPending(verifiedActor);
          signal?.throwIfAborted();

          const matches = this.deps.store.read((tx) =>
            tx.listInboxItems().flatMap((item) => {
              if (
                !SEARCHABLE_STATES.has(item.state) ||
                isInboxItemSuppressed(tx, item)
              ) {
                return [];
              }
              const raw = inboxText(item, tx);
              const email =
                item.source.source_kind === "email"
                  ? readStoredEmail(raw)
                  : undefined;
              return matchesTarget(
                {
                  item,
                  text:
                    email === undefined
                      ? raw
                      : [
                          email.subject,
                          email.from,
                          email.body,
                        ].join(" "),
                },
                parsed.target,
              )
                ? [{ item }]
                : [];
            }),
          );

          const activeStates =
            parsed.operation === "triage"
              ? TRIAGE_ACTIVE_STATES
              : parsed.operation === "defer"
                ? DEFER_ACTIVE_STATES
                : parsed.operation === "dismiss"
                  ? DISMISS_ACTIVE_STATES
                  : ARCHIVE_ACTIVE_STATES;
          const eligible = matches.filter(({ item }) =>
            activeStates.has(item.state),
          );
          if (eligible.length === 0) {
            const applied = parsed.operation === "triage"
              ? matches.find(({ item }) =>
                  TRIAGE_ALREADY_APPLIED.has(item.state),
                )
              : parsed.operation === "defer"
                ? matches.find(({ item }) => item.state === "deferred")
                : undefined;
            if (applied !== undefined) {
              return JSON.stringify({
                status: "already_applied",
                kind: "inbox_item",
                operation: parsed.operation,
                state: applied.item.state,
                message: "这条待整理事项已经是所需状态，未重复修改。",
              });
            }
            if (matches[0] !== undefined) {
              return JSON.stringify({
                status: "not_actionable",
                kind: "inbox_item",
                operation: parsed.operation,
                state: matches[0].item.state,
                message:
                  "这条待整理事项当前状态不允许该操作，请先查看原事项。",
              });
            }
            return JSON.stringify({
              status: "not_found",
              kind: "inbox_item",
              operation: parsed.operation,
              message:
                "没有找到可执行该操作的待整理来源。请先搜索并确认目标内容和时间。",
            });
          }
          if (eligible.length > 1) {
            return JSON.stringify({
              status: "ambiguous",
              kind: "inbox_item",
              operation: parsed.operation,
              match_count: eligible.length,
              message:
                "有多条待整理来源匹配。请让用户提供更具体的内容，或用时间区分目标。",
            });
          }

          const current = eligible[0]!.item;
          let updated: InboxItem;
          switch (parsed.operation) {
            case "triage": {
              const result = this.inbox.triageForDevice(verifiedActor, {
                inbox_item_id: current.inbox_item_id,
                expected_revision: current.revision,
              });
              updated = result.inbox_item;
              if (result.candidate !== undefined) {
                context.record_artifact?.({
                  kind: "commitment",
                  object_id: result.candidate.commitment_id,
                  revision: result.candidate.revision,
                });
              } else {
                context.record_artifact?.({
                  kind: "inbox_item",
                  object_id: result.inbox_item.inbox_item_id,
                  revision: result.inbox_item.revision,
                });
              }
              break;
            }
            case "defer":
              updated = this.inbox.deferForDevice(verifiedActor, {
                inbox_item_id: current.inbox_item_id,
                expected_revision: current.revision,
              });
              break;
            case "dismiss":
              updated = this.inbox.dismissForDevice(verifiedActor, {
                inbox_item_id: current.inbox_item_id,
                expected_revision: current.revision,
              });
              break;
            case "archive":
              updated = this.inbox.archiveForDevice(verifiedActor, {
                inbox_item_id: current.inbox_item_id,
                expected_revision: current.revision,
              });
              break;
          }
          signal?.throwIfAborted();
          if (parsed.operation !== "triage") {
            context.record_artifact?.({
              kind: "inbox_item",
              object_id: updated.inbox_item_id,
              revision: updated.revision,
            });
          }

          return JSON.stringify({
            status:
              parsed.operation === "triage" && updated.state === "failed"
                ? "needs_manual_review"
                : "updated",
            kind: "inbox_item",
            operation: parsed.operation,
            state: updated.state,
            message:
              parsed.operation === "triage" && updated.state === "failed"
                ? "没有识别出结构化事务，来源已保留待人工查看。"
                : parsed.operation === "triage"
                  ? "待整理事项已处理。"
                  : parsed.operation === "defer"
                    ? "待整理事项已延后。"
                    : parsed.operation === "dismiss"
                      ? "待整理事项已忽略。"
                      : "待整理事项已归档。",
          });
        },
      },
    ];
  }
}
