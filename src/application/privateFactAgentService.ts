/**
 * private Pi 的手机自然语言个人事实工具。
 *
 * 工具创建待确认候选，并按用户明确要求确认、忽略或纠正既有事实；不创建
 * 任务、批准或外部行动。
 */

import { z } from "zod";
import {
  FACT_KINDS,
  isInstant,
  type FactState,
} from "../contracts/common.js";
import type { PersonalFact } from "../contracts/entities.js";
import { parseInput } from "../contracts/schemas.js";
import type {
  LaneToolDefinition,
  PrivateLaneToolContext,
} from "../ports/laneRunner.js";
import type { DeviceApprovalService } from "./deviceApprovalService.js";
import type { FactService } from "./factService.js";
import { factStateAt } from "../domain/fact.js";
import {
  digestParts,
  requirePairedDeviceActor,
  type ApplicationDeps,
} from "./support.js";

export const PRIVATE_FACT_PROPOSAL_TOOL_NAME = "propose_private_fact";
export const PRIVATE_FACT_MANAGEMENT_TOOL_NAME = "manage_private_fact";

const inputSchema = z.strictObject({
  kind: z.enum(FACT_KINDS),
  value: z.string().trim().min(1).max(4_000),
});

const targetSchema = z.strictObject({
  fact_kind: z.enum(FACT_KINDS),
  match_text: z.string().trim().min(1).max(500),
  observed_at: z.string().refine(isInstant, "invalid_instant").optional(),
});

const managementInputSchema = z.discriminatedUnion("operation", [
  z.strictObject({
    operation: z.literal("confirm"),
    target: targetSchema,
  }),
  z.strictObject({
    operation: z.literal("reject"),
    target: targetSchema,
  }),
  z.strictObject({
    operation: z.literal("correct"),
    target: targetSchema,
    value: z.string().trim().min(1).max(4_000),
  }),
  z.strictObject({
    operation: z.literal("prepare_stop_use"),
    target: targetSchema,
  }),
]);

type ManagementInput = z.infer<typeof managementInputSchema>;

interface FactMatch {
  readonly fact: PersonalFact;
  readonly value: string;
}

const MATCHABLE_STATES: ReadonlySet<FactState> = new Set([
  "candidate",
  "confirmed",
  "rejected",
]);

function normalizedText(value: string): string {
  return value.normalize("NFKC").trim().replace(/\s+/gu, " ");
}

function matchesTarget(
  item: FactMatch,
  target: ManagementInput["target"],
): boolean {
  return (
    item.fact.kind === target.fact_kind &&
    normalizedText(item.value).includes(normalizedText(target.match_text)) &&
    (target.observed_at === undefined ||
      item.fact.observed_at === target.observed_at)
  );
}

function eligibleStates(
  operation: ManagementInput["operation"],
): ReadonlySet<FactState> {
  if (operation === "prepare_stop_use") return new Set(["confirmed"]);
  return operation === "correct"
    ? new Set(["candidate", "confirmed"])
    : new Set(["candidate"]);
}

function alreadyAppliedState(
  operation: ManagementInput["operation"],
): FactState | undefined {
  return operation === "confirm"
    ? "confirmed"
    : operation === "reject"
      ? "rejected"
      : undefined;
}

export interface PrivateFactAgentServiceOptions {
  readonly deps: ApplicationDeps;
  readonly facts: Pick<
    FactService,
    | "proposeInferredForPairedDevice"
    | "confirmForDevice"
    | "rejectForDevice"
    | "correctForDevice"
  >;
  readonly approvals: Pick<DeviceApprovalService, "listPending">;
}

export class PrivateFactAgentService {
  private readonly deps: PrivateFactAgentServiceOptions["deps"];
  private readonly facts: PrivateFactAgentServiceOptions["facts"];
  private readonly approvals: PrivateFactAgentServiceOptions["approvals"];

  constructor(options: PrivateFactAgentServiceOptions) {
    this.deps = options.deps;
    this.facts = options.facts;
    this.approvals = options.approvals;
  }

  toolsFor(
    actor: unknown,
    context: PrivateLaneToolContext,
  ): readonly LaneToolDefinition[] {
    requirePairedDeviceActor(actor);
    return [
      {
        name: PRIVATE_FACT_PROPOSAL_TOOL_NAME,
        label: "Propose a private fact",
        description:
          "Propose one inferred personal fact for the user to review later. Use only for stable preferences, courses, projects, contacts, availability, or identity aliases that the user asks Pi to remember. This does not confirm the fact or overwrite an existing confirmed value. Do not use it for tasks, approvals, secrets, credentials, or temporary notes; use the private inbox tool for reminders and tasks.",
        parameters: z.toJSONSchema(inputSchema),
        execute: async (_id, args, signal) => {
          const verifiedActor = requirePairedDeviceActor(actor);
          const parsed = parseInput(inputSchema, args);
          signal?.throwIfAborted();

          // The existing pending projection is the active-device check.
          this.approvals.listPending(verifiedActor);
          signal?.throwIfAborted();

          const digest = digestParts([
            "private-fact",
            verifiedActor.device_id,
            context.request_id,
            parsed.kind,
            parsed.value,
          ]);
          const fact = this.facts.proposeInferredForPairedDevice(
            verifiedActor,
            {
              fact_id: `fact_agent_${digest.slice(0, 64)}`,
              kind: parsed.kind,
              value: parsed.value,
              source_id: `private_agent_${digest.slice(64, 96)}`,
            },
          );
          signal?.throwIfAborted();
          context.record_artifact?.({
            kind: "fact",
            object_id: fact.fact_id,
            revision: fact.revision,
          });

          const alreadyRecorded = fact.state === "confirmed";
          return JSON.stringify({
            status: alreadyRecorded
              ? "already_recorded"
              : "candidate_for_review",
            kind: "fact",
            fact_kind: fact.kind,
            state: fact.state,
            message: alreadyRecorded
              ? "这条记忆已经存在，未作修改。"
              : "已记录为待确认记忆。",
          });
        },
      },
      {
        name: PRIVATE_FACT_MANAGEMENT_TOOL_NAME,
        label: "Manage a private fact",
        description:
          "Confirm, reject, or correct one existing private fact only when explicitly requested. For a request to stop using a confirmed memory, choose prepare_stop_use to link to its review page. The user confirms there. First use search_private_workspace to find the fact and its fact_kind. Use a distinctive target.match_text and target.observed_at when repeated matches need disambiguation. Reject dismisses a candidate. Correct stores the user's final value and confirms it. The tool does not delete memory or execute external actions.",
        parameters: z.toJSONSchema(managementInputSchema),
        execute: async (_id, args, signal) => {
          const verifiedActor = requirePairedDeviceActor(actor);
          const parsed = parseInput(managementInputSchema, args);
          signal?.throwIfAborted();

          this.approvals.listPending(verifiedActor);
          signal?.throwIfAborted();

          const now = this.deps.clock.now();
          const matches = this.deps.store.read((tx) =>
            tx.listFacts().flatMap((fact) => {
              if (!MATCHABLE_STATES.has(factStateAt(fact, now))) {
                return [];
              }
              const value = tx.getObject(fact.value_ref).content;
              return matchesTarget({ fact, value }, parsed.target)
                ? [{ fact, value }]
                : [];
            }),
          );
          const eligible = matches.filter(({ fact }) =>
            eligibleStates(parsed.operation).has(fact.state),
          );
          if (eligible.length === 0) {
            const appliedState = alreadyAppliedState(parsed.operation);
            const applied = appliedState === undefined
              ? matches[0]?.fact
              : matches.find(({ fact }) => fact.state === appliedState)?.fact;
            return JSON.stringify(
              appliedState !== undefined && applied !== undefined
                ? {
                    status: "already_applied",
                    kind: "fact",
                    fact_kind: applied.kind,
                    operation: parsed.operation,
                    state: applied.state,
                    message: "这条记忆已经是所需状态，未重复修改。",
                  }
                : {
                    status: "not_found",
                    kind: "fact",
                    operation: parsed.operation,
                    message:
                      "没有找到可执行该操作的已保存记忆。请先用私域搜索确认事实种类、内容和状态。",
                  },
            );
          }
          if (eligible.length > 1) {
            return JSON.stringify({
              status: "ambiguous",
              kind: "fact",
              fact_kind: eligible[0]!.fact.kind,
              operation: parsed.operation,
              match_count: eligible.length,
              message:
                "有多条记忆匹配。请让用户提供更具体的内容，或用时间区分目标。",
            });
          }

          const current = eligible[0]!.fact;
          if (parsed.operation === "prepare_stop_use") {
            context.record_artifact?.({ kind: "fact", object_id: current.fact_id, revision: current.revision });
            return JSON.stringify({
              status: "review_stop_use",
              kind: "fact",
              fact_kind: current.kind,
              state: current.state,
              message: "已找到这条记忆。请打开结果，核对后点「停止使用」。",
            });
          }
          let updated: PersonalFact;
          switch (parsed.operation) {
            case "confirm":
              updated = this.facts.confirmForDevice(verifiedActor, {
                fact_id: current.fact_id,
                expected_revision: current.revision,
              });
              break;
            case "reject":
              updated = this.facts.rejectForDevice(verifiedActor, {
                fact_id: current.fact_id,
                expected_revision: current.revision,
              });
              break;
            case "correct":
              updated = this.facts.correctForDevice(verifiedActor, {
                fact_id: current.fact_id,
                expected_revision: current.revision,
                expected_generation: current.generation,
                value: parsed.value,
              });
              break;
          }
          signal?.throwIfAborted();
          context.record_artifact?.({
            kind: "fact",
            object_id: updated.fact_id,
            revision: updated.revision,
          });
          return JSON.stringify({
            status: "updated",
            kind: "fact",
            fact_kind: updated.kind,
            operation: parsed.operation,
            state: updated.state,
            message:
              parsed.operation === "confirm"
                ? "这条记忆已确认。"
                : parsed.operation === "reject"
                  ? "这条候选记忆已忽略。"
                  : "这条记忆已按用户给出的内容纠正并确认。",
          });
        },
      },
    ];
  }
}
