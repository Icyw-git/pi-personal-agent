/**
 * private Pi 的手机自然语言事务工具。
 *
 * 工具创建待确认候选，并按用户明确要求管理既有本地事务；不执行外部行动。
 */

import { z } from "zod";
import {
  COMMITMENT_KINDS,
  isInstant,
} from "../contracts/common.js";
import type { Commitment } from "../contracts/entities.js";
import { parseInput } from "../contracts/schemas.js";
import type {
  LaneToolDefinition,
  PrivateLaneToolContext,
} from "../ports/laneRunner.js";
import type { CommitmentService } from "./commitmentService.js";
import type { DeviceApprovalService } from "./deviceApprovalService.js";
import type { InboxService } from "./inboxService.js";
import {
  digestParts,
  requirePairedDeviceActor,
  type ApplicationDeps,
} from "./support.js";

export const PRIVATE_COMMITMENT_PROPOSAL_TOOL_NAME =
  "propose_private_commitment";
export const PRIVATE_COMMITMENT_MANAGEMENT_TOOL_NAME =
  "manage_private_commitment";

const lineText = z
  .string()
  .trim()
  .min(1)
  .max(500)
  .refine(
    (value) => !/[\r\n]/u.test(value),
    "invalid_commitment_proposal_line",
  );

const inputSchema = z
  .strictObject({
    title: lineText,
    kind: z.enum(COMMITMENT_KINDS),
    due_at: z.string().refine(isInstant, "invalid_instant").optional(),
    due_timezone: z.string().trim().min(1).max(64).optional(),
    next_action_text: lineText.optional(),
    project_name: lineText.optional(),
    waiting_for_text: lineText.optional(),
  })
  .refine(
    (value) => value.due_at === undefined || value.due_timezone !== undefined,
    {
      message: "due_at_requires_timezone",
      path: ["due_timezone"],
    },
  )
  .refine(
    (value) => value.due_at !== undefined || value.due_timezone === undefined,
    {
      message: "due_timezone_requires_due_at",
      path: ["due_timezone"],
    },
  );

const targetSchema = z.strictObject({
  title: lineText,
  due_at: z.string().refine(isInstant, "invalid_instant").optional(),
});

const changesSchema = z
  .strictObject({
    title: lineText.optional(),
    kind: z.enum(COMMITMENT_KINDS).optional(),
    due_at: z.string().refine(isInstant, "invalid_instant").optional(),
    due_timezone: z.string().trim().min(1).max(64).optional(),
    clear_due: z.boolean().optional(),
    next_action_text: lineText.optional(),
    waiting_for_text: lineText.optional(),
  })
  .refine(
    (value) =>
      value.title !== undefined ||
      value.kind !== undefined ||
      value.due_at !== undefined ||
      value.clear_due === true ||
      value.next_action_text !== undefined ||
      value.waiting_for_text !== undefined,
    { message: "commitment_update_required" },
  )
  .refine(
    (value) => value.due_at === undefined || value.due_timezone !== undefined,
    {
      message: "due_at_requires_timezone",
      path: ["due_timezone"],
    },
  )
  .refine(
    (value) => value.due_at !== undefined || value.due_timezone === undefined,
    {
      message: "due_timezone_requires_due_at",
      path: ["due_timezone"],
    },
  )
  .refine(
    (value) =>
      value.clear_due !== true ||
      (value.due_at === undefined && value.due_timezone === undefined),
    {
      message: "clear_due_conflicts_with_due",
      path: ["clear_due"],
    },
  );

const managementInputSchema = z.discriminatedUnion("operation", [
  z.strictObject({
    operation: z.literal("confirm"),
    target: targetSchema,
  }),
  z.strictObject({
    operation: z.literal("update"),
    target: targetSchema,
    changes: changesSchema,
  }),
  z.strictObject({
    operation: z.literal("start"),
    target: targetSchema,
  }),
  z.strictObject({
    operation: z.literal("complete"),
    target: targetSchema,
  }),
  z.strictObject({
    operation: z.literal("cancel"),
    target: targetSchema,
  }),
]);

type ManagementInput = z.infer<typeof managementInputSchema>;

interface CommitmentMatch {
  readonly commitment: Commitment;
  readonly title: string;
}

function normalizedText(value: string): string {
  return value.normalize("NFKC").trim().replace(/\s+/gu, " ");
}

function matchesTarget(
  item: CommitmentMatch,
  target: ManagementInput["target"],
): boolean {
  return (
    normalizedText(item.title) === normalizedText(target.title) &&
    (target.due_at === undefined || item.commitment.due_at === target.due_at)
  );
}

function eligibleStates(
  operation: ManagementInput["operation"],
): ReadonlySet<Commitment["state"]> {
  switch (operation) {
    case "confirm":
      return new Set(["candidate"]);
    case "update":
      return new Set(["candidate", "confirmed", "active", "waiting"]);
    case "start":
      return new Set(["confirmed"]);
    case "complete":
      return new Set(["active", "waiting"]);
    case "cancel":
      return new Set(["confirmed", "active", "waiting"]);
  }
}

function alreadyAppliedState(
  operation: ManagementInput["operation"],
): Commitment["state"] | undefined {
  switch (operation) {
    case "confirm":
      return "confirmed";
    case "update":
      return undefined;
    case "start":
      return "active";
    case "complete":
      return "completed";
    case "cancel":
      return "cancelled";
  }
}

export interface PrivateCommitmentAgentServiceOptions {
  readonly deps: ApplicationDeps;
  readonly inbox: Pick<
    InboxService,
    "proposeInferredCommitmentForPairedDevice"
  >;
  readonly commitments: Pick<
    CommitmentService,
    | "confirmAnyForDevice"
    | "updateForDevice"
    | "startForDevice"
    | "completeForDevice"
    | "cancelForDevice"
  >;
  readonly approvals: Pick<DeviceApprovalService, "listPending">;
}

export class PrivateCommitmentAgentService {
  private readonly deps: PrivateCommitmentAgentServiceOptions["deps"];
  private readonly inbox: PrivateCommitmentAgentServiceOptions["inbox"];
  private readonly commitments: PrivateCommitmentAgentServiceOptions["commitments"];
  private readonly approvals: PrivateCommitmentAgentServiceOptions["approvals"];

  constructor(options: PrivateCommitmentAgentServiceOptions) {
    this.deps = options.deps;
    this.inbox = options.inbox;
    this.commitments = options.commitments;
    this.approvals = options.approvals;
  }

  toolsFor(
    actor: unknown,
    context: PrivateLaneToolContext,
  ): readonly LaneToolDefinition[] {
    requirePairedDeviceActor(actor);
    return [
      {
        name: PRIVATE_COMMITMENT_PROPOSAL_TOOL_NAME,
        label: "Propose a private commitment",
        description:
          "Create one actionable private commitment candidate for the user to review. Use this for tasks, coursework, projects, obligations, waiting-for items, or personal to-dos when the user asks Pi to remember or organize something they intend to do. Include a due time only when the user stated it. This creates a candidate only; it does not confirm, start, complete, approve, or execute the task, and it does not prepare or send an external action. Use the private Inbox tool for unstructured notes and the private fact tool for stable preferences or knowledge.",
        parameters: z.toJSONSchema(inputSchema),
        execute: async (_id, args, signal) => {
          const verifiedActor = requirePairedDeviceActor(actor);
          const parsed = parseInput(inputSchema, args);
          signal?.throwIfAborted();

          // The existing pending projection is the active-device check.
          this.approvals.listPending(verifiedActor);
          signal?.throwIfAborted();

          const digest = digestParts([
            "private-commitment",
            verifiedActor.device_id,
            context.request_id,
            parsed.title,
            parsed.kind,
            parsed.due_at ?? "",
            parsed.due_timezone ?? "",
            parsed.next_action_text ?? "",
            parsed.project_name ?? "",
            parsed.waiting_for_text ?? "",
          ]);
          const commitment = this.inbox.proposeInferredCommitmentForPairedDevice(
            verifiedActor,
            {
              request_id: `agent_commitment_${digest.slice(0, 64)}`,
              source_id: `private_agent_${digest.slice(64, 96)}`,
              title: parsed.title,
              kind: parsed.kind,
              ...(parsed.due_at === undefined
                ? {}
                : {
                    due_at: parsed.due_at,
                    due_timezone: parsed.due_timezone,
                  }),
              ...(parsed.next_action_text === undefined
                ? {}
                : { next_action_text: parsed.next_action_text }),
              ...(parsed.project_name === undefined
                ? {}
                : { project_name: parsed.project_name }),
              ...(parsed.waiting_for_text === undefined
                ? {}
                : { waiting_for_text: parsed.waiting_for_text }),
            },
          );
          signal?.throwIfAborted();
          context.record_artifact?.({
            kind: "commitment",
            object_id: commitment.commitment_id,
            revision: commitment.revision,
          });

          const recordedStates = new Set([
            "confirmed",
            "active",
            "waiting",
            "completed",
          ]);
          const status = commitment.state === "candidate"
            ? "candidate_for_review"
            : recordedStates.has(commitment.state)
              ? "already_recorded"
              : "not_recorded";
          return JSON.stringify({
            status,
            kind: "commitment",
            commitment_kind: commitment.kind,
            state: commitment.state,
            message:
              status === "candidate_for_review"
                ? "已整理为待确认事务。"
                : status === "already_recorded"
                  ? "这条事务已经存在，未作修改。"
                  : "这条事务当前不再待确认，未重新创建。",
            ...(status === "candidate_for_review"
              ? { open_path: "/mobile/pending" }
              : {}),
          });
        },
      },
      {
        name: PRIVATE_COMMITMENT_MANAGEMENT_TOOL_NAME,
        label: "Manage an existing private commitment",
        description:
          "Confirm, edit, start, complete, or cancel one existing private commitment only when the user explicitly asks for that state change. First use get_my_workbench or search_private_workspace to obtain the exact title. Put that exact title in target; add due_at when repeated titles make the target ambiguous. The completion operation is only for a task the user explicitly says is done, never for work that merely appears finished. No external action is taken.",
        parameters: z.toJSONSchema(managementInputSchema),
        execute: async (_id, args, signal) => {
          const verifiedActor = requirePairedDeviceActor(actor);
          const parsed = parseInput(managementInputSchema, args);
          signal?.throwIfAborted();

          this.approvals.listPending(verifiedActor);
          signal?.throwIfAborted();

          const matches = this.deps.store.read((tx) =>
            tx.listCommitments().flatMap((commitment) => {
              const title = tx.getObject(commitment.title_ref).content;
              return matchesTarget({ commitment, title }, parsed.target)
                ? [{ commitment, title }]
                : [];
            }),
          );
          const eligible = matches.filter(({ commitment }) =>
            eligibleStates(parsed.operation).has(commitment.state),
          );
          if (eligible.length === 0) {
            const appliedState = alreadyAppliedState(parsed.operation);
            const applied = appliedState === undefined
              ? matches[0]?.commitment
              : matches.find(({ commitment }) =>
                  commitment.state === appliedState,
                )?.commitment;
            return JSON.stringify(
              appliedState !== undefined && applied !== undefined
                ? {
                    status: "already_applied",
                    kind: "commitment",
                    operation: parsed.operation,
                    state: applied.state,
                    message: "这条事务已经是所需状态，未重复修改。",
                  }
                : {
                    status: "not_found",
                    kind: "commitment",
                    operation: parsed.operation,
                    message:
                      "没有找到可执行该操作的已保存事务。请先在自然语言回复中确认完整标题和当前状态。",
                  },
            );
          }
          if (eligible.length > 1) {
            return JSON.stringify({
              status: "ambiguous",
              kind: "commitment",
              operation: parsed.operation,
              match_count: eligible.length,
              message:
                "有多个事务使用相同标题。请让用户指定截止时间以区分目标。",
            });
          }

          const current = eligible[0]!.commitment;
          let updated: Commitment;
          switch (parsed.operation) {
            case "confirm":
              updated = this.commitments.confirmAnyForDevice(verifiedActor, {
                commitment_id: current.commitment_id,
                expected_revision: current.revision,
              });
              break;
            case "update":
              updated = this.commitments.updateForDevice(verifiedActor, {
                commitment_id: current.commitment_id,
                expected_revision: current.revision,
                ...(parsed.changes.title === undefined
                  ? {}
                  : { title: parsed.changes.title }),
                ...(parsed.changes.kind === undefined
                  ? {}
                  : { kind: parsed.changes.kind }),
                ...(parsed.changes.due_at === undefined
                  ? {}
                  : {
                      due_at: parsed.changes.due_at,
                      due_timezone: parsed.changes.due_timezone,
                    }),
                ...(parsed.changes.clear_due === undefined
                  ? {}
                  : { clear_due: parsed.changes.clear_due }),
                ...(parsed.changes.next_action_text === undefined
                  ? {}
                  : { next_action_text: parsed.changes.next_action_text }),
                ...(parsed.changes.waiting_for_text === undefined
                  ? {}
                  : { waiting_for_text: parsed.changes.waiting_for_text }),
              });
              break;
            case "start":
              updated = this.commitments.startForDevice(verifiedActor, {
                commitment_id: current.commitment_id,
                expected_revision: current.revision,
                explicit_start: true,
              });
              break;
            case "complete":
              updated = this.commitments.completeForDevice(verifiedActor, {
                commitment_id: current.commitment_id,
                expected_revision: current.revision,
              });
              break;
            case "cancel":
              updated = this.commitments.cancelForDevice(verifiedActor, {
                commitment_id: current.commitment_id,
                expected_revision: current.revision,
              });
              break;
          }
          signal?.throwIfAborted();
          context.record_artifact?.({
            kind: "commitment",
            object_id: updated.commitment_id,
            revision: updated.revision,
          });
          return JSON.stringify({
            status: "updated",
            kind: "commitment",
            operation: parsed.operation,
            commitment_kind: updated.kind,
            state: updated.state,
            message:
              parsed.operation === "confirm"
                ? "事务已确认。"
                : parsed.operation === "update"
                  ? "事务已更新。"
                  : parsed.operation === "start"
                    ? "事务已开始。"
                  : parsed.operation === "complete"
                    ? "事务已标记完成。"
                    : "事务已取消。",
          });
        },
      },
    ];
  }
}
