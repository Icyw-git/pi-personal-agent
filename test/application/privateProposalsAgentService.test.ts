import { expect, it, vi } from "vitest";
import {
  PRIVATE_PROPOSALS_TOOL_NAME,
  PrivateProposalsAgentService,
} from "../../src/application/privateProposalsAgentService.js";
import { pairedDeviceActor } from "../../src/application/support.js";
import { pageSuggestionPrompts, type SuggestionPromptQuery } from "../../src/application/proactiveSuggestionService.js";
import type { SuggestionPrompt } from "../../src/contracts/entities.js";
import { makeDeviceId, makeSuggestionId } from "../../src/contracts/ids.js";

const ACTOR = pairedDeviceActor(makeDeviceId("device_private_proposals"));
const NOW = "2026-11-22T00:01:00.000Z";

function prompt(
  id: string,
  overrides: Partial<SuggestionPrompt> = {},
): SuggestionPrompt {
  return {
    prompt_id: `suggestion_prompt_${id}`,
    suggestion_id: makeSuggestionId(`suggestion_${id}`),
    suggestion_revision: 1,
    kind: "deadline_due",
    time_bucket: "today",
    ordinal: 1,
    title: `提案 ${id}`,
    overview: `原因 ${id}`,
    facts: [`事实 ${id}`],
    action_steps: [`准备 ${id}`],
    prompt: `完整请求 ${id}`,
    request_id: `request_${id}`,
    status: "proposed",
    created_at: "2026-11-22T00:00:00.000Z",
    ...overrides,
  };
}

it("returns bounded current proposals, filters by time and kind, and records only selected cards", async () => {
  const values = [
    prompt("onea"),
    prompt("twob", {
      kind: "waiting_followup",
      time_bucket: "next_3_days",
    }),
    prompt("threec", {
      kind: "calendar_upcoming",
      time_bucket: "today",
    }),
    prompt("fourd", {
      kind: "inbox_review",
      time_bucket: "attention",
    }),
  ];
  const listPending = vi.fn(() => ({
    host: {
      state: "reachable" as const,
      checked_at: "2026-11-22T00:00:00.000Z",
      refresh_hint_ms: 30_000 as const,
      host_modifications: "none" as const,
      requires_unlock: true as const,
    },
    items: [],
    counts: {
      approval: 0,
      dispatch: 0,
      verification: 0,
      in_flight: 0,
    },
    generated_at: "2026-11-22T00:00:00.000Z",
  }));
  const queryPrompts = vi.fn((_actor: unknown, query: SuggestionPromptQuery) => pageSuggestionPrompts(values, query, NOW));
  const service = new PrivateProposalsAgentService({
    proposals: { queryPrompts },
    approvals: { listPending },
  });
  const recordArtifact = vi.fn();
  const tool = service.toolsFor(ACTOR, {
    request_id: "request_private_proposals",
    record_artifact: recordArtifact,
  })[0]!;

  expect(tool.name).toBe(PRIVATE_PROPOSALS_TOOL_NAME);
  const today = JSON.parse(await tool.execute("today", {
    time_bucket: "today",
    limit: 1,
  })) as {
    readonly returned: number;
    readonly truncated: boolean;
    readonly proposals: readonly { readonly title: string }[];
  };
  expect(listPending).toHaveBeenCalledOnce();
  expect(queryPrompts).toHaveBeenCalledOnce();
  expect(today).toMatchObject({
    available_total: 4,
    matching_total: 2,
    returned: 1,
    truncated: true,
    approval_effect: "prepare_only",
    external_effects: "none",
    proposals: [{ title: "提案 onea" }],
  });
  expect(queryPrompts).toHaveBeenCalledWith(ACTOR, { time_bucket: "today", limit: 1 });
  expect(recordArtifact).toHaveBeenCalledWith({
    kind: "proposal",
    object_id: "suggestion_prompt_onea",
    revision: 1,
  });

  const followup = JSON.parse(await tool.execute("followup", {
    kind: "waiting_followup",
  })) as {
    readonly proposals: readonly Record<string, unknown>[];
  };
  expect(followup.proposals).toEqual([{
    title: "提案 twob",
    overview: "原因 twob",
    facts: ["事实 twob"],
    action_steps: ["准备 twob"],
    kind: "waiting_followup",
    time_bucket: "next_3_days",
    created_at: "2026-11-22T00:00:00.000Z",
  }]);
  expect(JSON.stringify(followup)).not.toMatch(
    /suggestion_prompt_|suggestion_|request_|完整请求/iu,
  );
  expect(recordArtifact).toHaveBeenCalledTimes(2);
  expect(recordArtifact).toHaveBeenLastCalledWith({
    kind: "proposal",
    object_id: "suggestion_prompt_twob",
    revision: 1,
  });
});

it("lets Pi find a matching older proposal or read the next page without exposing request text", async () => {
  const values = Array.from({ length: 25 }, (_, index) =>
    prompt(`many${String(index).padStart(2, "0")}`),
  );
  const service = new PrivateProposalsAgentService({
    proposals: {
      queryPrompts: (_actor, query = {}) => pageSuggestionPrompts(values, query, NOW),
    },
    approvals: {
      listPending: vi.fn(() => ({
        host: {
          state: "reachable" as const,
          checked_at: "2026-11-22T00:00:00.000Z",
          refresh_hint_ms: 30_000 as const,
          host_modifications: "none" as const,
          requires_unlock: true as const,
        },
        items: [],
        counts: {
          approval: 0,
          dispatch: 0,
          verification: 0,
          in_flight: 0,
        },
        generated_at: "2026-11-22T00:00:00.000Z",
      })),
    },
  });
  const recordArtifact = vi.fn();
  const tool = service.toolsFor(ACTOR, {
    request_id: "request_private_proposals_many",
    record_artifact: recordArtifact,
  })[0]!;

  const result = JSON.parse(await tool.execute("many", { limit: 20 })) as {
    readonly available_total: number;
    readonly matching_total: number;
    readonly returned: number;
    readonly next_page: number;
    readonly truncated: boolean;
    readonly proposals: readonly { readonly title: string }[];
  };
  expect(result).toMatchObject({
    available_total: 25,
    matching_total: 25,
    returned: 20,
    truncated: true,
    next_page: 2,
  });
  expect(result.proposals[0]?.title).toBe("提案 many00");
  expect(recordArtifact).toHaveBeenCalledTimes(20);
  expect(JSON.stringify(result)).not.toMatch(
    /suggestion_prompt_|request_|完整请求/iu,
  );
  const next = JSON.parse(await tool.execute("next", { page: result.next_page, limit: 20 }));
  expect(next).toMatchObject({ page: 2, returned: 5 });
  expect(next.proposals.at(-1)?.title).toBe("提案 many24");
  expect(next.next_page).toBeUndefined();
  const match = JSON.parse(await tool.execute("older", { title_query: "ＭＡＮＹ２４", kind: "deadline_due", time_bucket: "today" }));
  expect(match).toMatchObject({ available_total: 25, matching_total: 1, proposals: [{ title: "提案 many24" }] });
});
