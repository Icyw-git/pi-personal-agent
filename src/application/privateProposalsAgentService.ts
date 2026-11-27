/** private Pi 从当前对话读取或修订仍有效的主动提案。 */

import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { SuggestionPrompt } from "../contracts/entities.js";
import { parseInput } from "../contracts/schemas.js";
import { AppError } from "../contracts/errors.js";
import { MAX_PROPOSAL_FEEDBACK_CHARS } from "../contracts/mobile.js";
import type {
  LaneToolDefinition,
  PrivateLaneToolContext,
} from "../ports/laneRunner.js";
import type { DeviceApprovalService } from "./deviceApprovalService.js";
import { suggestionPromptQuerySchema, type ProactiveSuggestionService } from "./proactiveSuggestionService.js";
import { requirePairedDeviceActor } from "./support.js";

export const PRIVATE_PROPOSALS_TOOL_NAME = "get_private_proposals";
export const PRIVATE_PROPOSAL_REVISION_TOOL_NAME = "revise_private_proposal";

const MAX_RESULTS = 3;
const proposalRevisionInput = z.strictObject({
  proposal_ref: z.uuid(),
  feedback: z.string().trim().min(1).max(MAX_PROPOSAL_FEEDBACK_CHARS),
});

export interface PrivateProposalsAgentServiceOptions {
  readonly proposals: Pick<ProactiveSuggestionService, "queryPrompts"> &
    Partial<Pick<ProactiveSuggestionService, "reviseProposal">>;
  readonly approvals: Pick<DeviceApprovalService, "listPending">;
}

export class PrivateProposalsAgentService {
  private readonly proposals: PrivateProposalsAgentServiceOptions["proposals"];
  private readonly approvals: PrivateProposalsAgentServiceOptions["approvals"];

  constructor(options: PrivateProposalsAgentServiceOptions) {
    this.proposals = options.proposals;
    this.approvals = options.approvals;
  }

  toolsFor(
    actor: unknown,
    context: PrivateLaneToolContext,
  ): readonly LaneToolDefinition[] {
    const verifiedActor = requirePairedDeviceActor(actor);
    const references = new Map<string, SuggestionPrompt>();
    const reviseProposal = this.proposals.reviseProposal?.bind(this.proposals);
    const tools: LaneToolDefinition[] = [{
      name: PRIVATE_PROPOSALS_TOOL_NAME,
      label: "Read current private proposals",
      description:
        "Read current proposals for this paired device. Filter by title, time bucket or kind. Use next_page with the same filters and limit when there are more matches. Results contain the title, reason, facts and preparation steps. A proposal_ref, when returned, identifies a proposal for revision in this request.",
      parameters: z.toJSONSchema(suggestionPromptQuerySchema),
      execute: async (_id, args, signal) => {
        const parsed = parseInput(suggestionPromptQuerySchema, args);
        signal?.throwIfAborted();

        // listPending is the established active-device check for private tools.
        this.approvals.listPending(verifiedActor);
        signal?.throwIfAborted();

        const limit = parsed.limit ?? MAX_RESULTS;
        const { proposals: selected, ...page } = this.proposals.queryPrompts(verifiedActor, { ...parsed, limit });

        for (const proposal of selected) {
          context.record_artifact?.({
            kind: "proposal",
            object_id: proposal.prompt_id,
            revision: proposal.suggestion_revision,
          });
        }
        return JSON.stringify({
          ...page,
          ...(page.page < page.page_count ? { next_page: page.page + 1 } : {}),
          returned: selected.length,
          truncated: selected.length < page.matching_total,
          filters: {
            time_bucket: parsed.time_bucket ?? null,
            kind: parsed.kind ?? null,
            ...(parsed.title_query === undefined ? {} : { title_query: parsed.title_query }),
            limit,
          },
          proposals: selected.map((proposal) => {
            if (reviseProposal === undefined) return publicProposal(proposal);
            const proposal_ref = randomUUID();
            references.set(proposal_ref, proposal);
            return { ...publicProposal(proposal), proposal_ref };
          }),
          approval_effect: "prepare_only",
          external_effects: "none",
        });
      },
    }];
    if (reviseProposal !== undefined) {
      tools.push({
        name: PRIVATE_PROPOSAL_REVISION_TOOL_NAME,
        label: "Revise a proposal",
        description: "When the user asks to change an active proposal, first find it with get_private_proposals and use its proposal_ref from this request. Choose only a clearly identified proposal and pass the user's requested changes as feedback. This produces a new version for review. Approval and execution remain separate.",
        parameters: z.toJSONSchema(proposalRevisionInput),
        execute: async (_id, args, signal) => {
          const { proposal_ref, feedback } = parseInput(proposalRevisionInput, args);
          signal?.throwIfAborted();
          const original = references.get(proposal_ref);
          if (original === undefined) throw new AppError("precondition_failed", "请先查找本次可修改的提案");
          const revised = await reviseProposal(verifiedActor, original.prompt_id, { feedback }, signal);
          context.record_artifact?.({
            kind: "proposal",
            object_id: revised.prompt_id,
            revision: revised.suggestion_revision,
          });
          return JSON.stringify({ status: "ready_for_review", ...publicProposal(revised) });
        },
      });
    }
    return tools;
  }
}

function publicProposal(proposal: SuggestionPrompt) {
  return {
    title: proposal.title,
    overview: proposal.overview,
    facts: proposal.facts,
    action_steps: proposal.action_steps,
    kind: proposal.kind,
    time_bucket: proposal.time_bucket,
    created_at: proposal.created_at,
  };
}
