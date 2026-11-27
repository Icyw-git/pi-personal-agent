import { afterEach, describe, expect, it } from "vitest";
import {
  LOCAL_WORKBENCH_AGENT_TOOL_NAME,
  LocalWorkbenchAgentService,
  PRIVATE_WORKSPACE_SEARCH_TOOL_NAME,
} from "../../src/application/localWorkbenchAgentService.js";
import { pairedDeviceActor } from "../../src/application/support.js";
import {
  makeDeviceId,
  makeTombstoneId,
} from "../../src/contracts/ids.js";
import { createHarness, TEST_ACTOR, TEST_UNLOCK_CODE, type Harness } from "../support/harness.js";

const SUBJECT_CANARY = "CANARY-LOCAL-WORKBENCH-SUBJECT";
const BODY_CANARY = "CANARY-LOCAL-WORKBENCH-BODY";
const CONTENT = [
  "GATE-03 合成项目报告",
  "kind: coursework",
  "due: 2026-11-20 09:00",
  "timezone: Asia/Shanghai",
  "next: 打开报告草稿",
  "project: 合成课程",
].join("\n");

describe("private local workbench tool", () => {
  let harness: Harness | undefined;

  afterEach(() => {
    harness?.cleanup();
    harness = undefined;
  });

  function setup(): {
    readonly h: Harness;
    readonly device: ReturnType<typeof pairedDeviceActor>;
    readonly service: LocalWorkbenchAgentService;
    readonly commitmentId: string;
    readonly planId: string;
  } {
    harness = createHarness({ start: "2026-11-14T00:00:00.000Z" });
    const h = harness;

    const captured = h.services.inbox.capturePrivate(TEST_ACTOR, {
      request_id: "local-workbench-active",
      content: CONTENT,
    });
    const triaged = h.services.inbox.triage(TEST_ACTOR, {
      inbox_item_id: captured.inbox_item_id,
      expected_revision: captured.revision,
    });
    const candidate = triaged.candidate;
    if (candidate === undefined) throw new Error("missing commitment candidate");
    const confirmed = h.services.commitments.confirm(TEST_ACTOR, {
      commitment_id: candidate.commitment_id,
      expected_revision: candidate.revision,
    });
    h.services.commitments.start(TEST_ACTOR, {
      commitment_id: confirmed.commitment_id,
      expected_revision: confirmed.revision,
    });

    h.services.inbox.capturePrivate(TEST_ACTOR, {
      request_id: "local-workbench-review",
      content: "GATE-03 合成待确认事项",
    });
    const review = h.store.read((tx) => tx.listInboxItems())
      .find((item) => item.state === "received");
    if (review === undefined) throw new Error("missing inbox review item");
    h.services.inbox.triage(TEST_ACTOR, {
      inbox_item_id: review.inbox_item_id,
      expected_revision: review.revision,
    });

    h.actionCenter.accounts.connectSynthetic(TEST_ACTOR, {
      account_id: "synthetic_local_workbench_email",
      subject: "sender@example.test",
      connector_id: "fake-email",
    });
    const prepared = h.actionCenter.actions.prepare(TEST_ACTOR, {
      account_id: "synthetic_local_workbench_email",
      to: ["recipient@example.test"],
      subject: SUBJECT_CANARY,
      body: BODY_CANARY,
      visibility: "private",
      expires_in_ms: 3_600_000,
    });

    h.workbench.workbench.openSession(TEST_ACTOR, { code: TEST_UNLOCK_CODE });
    const pairing = h.workbench.workbench.beginDevicePairing(TEST_ACTOR, {
      label: "GATE-03 合成手机",
    });
    const completed = h.workbench.workbench.completeDevicePairing(TEST_ACTOR, {
      pairing_id: pairing.pairing_id,
      code: pairing.pairing_code,
      node_id: "local-workbench-phone",
    });
    return {
      h,
      device: pairedDeviceActor(completed.device_id),
      commitmentId: confirmed.commitment_id,
      planId: prepared.view.plan.plan_id,
      service: new LocalWorkbenchAgentService({
        today: h.services.today,
        search: h.services.search,
        approvals: h.workbench.deviceApprovals,
      }),
    };
  }

  it("returns bounded today and pending metadata without action capabilities", async () => {
    const { h, device, service, commitmentId, planId } = setup();
    const before = {
      inbox: h.store.read((tx) => tx.countInboxItems()),
      facts: h.store.read((tx) => tx.listFacts().length),
      plans: h.store.read((tx) => tx.listActionPlans().length),
    };
    const tool = service.toolsFor(device)[0]!;
    expect(tool.name).toBe(LOCAL_WORKBENCH_AGENT_TOOL_NAME);

    const result = JSON.parse(
      await tool.execute("workbench", {}),
    ) as {
      readonly upcoming: readonly { readonly title: string }[];
      readonly needs_confirmation: readonly { readonly label: string }[];
      readonly pending_actions: readonly {
        readonly action_type: string;
        readonly pending_kind: string;
      }[];
      readonly counts: Record<string, number>;
    };
    expect(result.upcoming[0]?.title).toBe("GATE-03 合成项目报告");
    expect(result.needs_confirmation[0]?.label).toBe(
      "GATE-03 合成待确认事项",
    );
    expect(result.pending_actions[0]).toMatchObject({
      action_type: "email.send",
      pending_kind: "approval",
    });
    expect(result.counts).toMatchObject({
      commitments_upcoming: 1,
      inbox_needs_review: 1,
      pending_actions: 1,
      pending_approval: 1,
    });

    const output = JSON.stringify(result);
    expect(output).not.toContain(SUBJECT_CANARY);
    expect(output).not.toContain(BODY_CANARY);
    expect(output).not.toContain(commitmentId);
    expect(output).not.toContain(planId);
    expect({
      inbox: h.store.read((tx) => tx.countInboxItems()),
      facts: h.store.read((tx) => tx.listFacts().length),
      plans: h.store.read((tx) => tx.listActionPlans().length),
    }).toEqual(before);
    expect(h.connector.sendCount).toBe(0);
  });

  it("caps every returned section and marks omitted items", async () => {
    const actor = pairedDeviceActor(makeDeviceId("device_local_bounds"));
    const item = {
      entity_kind: "inbox_item" as const,
      entity_id: "internal-id",
      revision: 1,
      generation: 1,
      label: "合成事项",
      state: "needs_review" as const,
    };
    const pendingItem = {
      pending_ref: "internal-pending-ref",
      ledger: "email_action" as const,
      plan_id: "internal-plan-id" as never,
      action_type: "email.send" as const,
      revision: 1,
      state: "awaiting_approval" as const,
      pending_kind: "approval" as const,
      effect: "approve_plan_only" as const,
      needs_attention: false,
    };
    const service = new LocalWorkbenchAgentService({
      today: {
        getTodayForPairedDevice: () => ({
          generated_at: "2026-11-21T00:00:00.000Z",
          upcoming: Array.from({ length: 10 }, (_, index) => ({
            commitment_id: `commitment-${index}` as never,
            title: `事项 ${index}`,
            kind: "coursework" as const,
            state: "active" as const,
            due_confirmation: "confirmed" as const,
            overdue: false,
          })),
          needs_confirmation: Array.from({ length: 10 }, () => item),
          needs_attention: Array.from({ length: 10 }, () => ({
            entity_kind: "system" as const,
            code: "connector_unavailable" as const,
            label: "合成关注",
          })),
          counts: {
            inbox_needs_review: 10,
            commitment_candidates: 0,
            fact_candidates: 0,
            commitments_upcoming: 10,
            needs_attention: 10,
          },
          suggestions: [],
        }),
      },
      search: {
        searchCurrentForPairedDevice: () => ({
          hits: [],
          total_matches: 0,
        }),
      },
      approvals: {
        listPending: () => ({
          host: {
            state: "reachable",
            checked_at: "2026-11-21T00:00:00.000Z",
            refresh_hint_ms: 30_000,
            host_modifications: "none",
            requires_unlock: true,
          },
          items: Array.from({ length: 10 }, () => pendingItem),
          counts: {
            approval: 5,
            dispatch: 2,
            verification: 2,
            in_flight: 1,
          },
          generated_at: "2026-11-21T00:00:00.000Z",
        }),
      },
    });

    const result = JSON.parse(
      await service.toolsFor(actor)[0]!.execute("bounds", {}),
    ) as {
      readonly upcoming: readonly unknown[];
      readonly needs_confirmation: readonly unknown[];
      readonly needs_attention: readonly unknown[];
      readonly pending_actions: readonly unknown[];
      readonly truncated: Record<string, boolean>;
    };
    expect(result.upcoming).toHaveLength(8);
    expect(result.needs_confirmation).toHaveLength(8);
    expect(result.needs_attention).toHaveLength(8);
    expect(result.pending_actions).toHaveLength(8);
    expect(result.truncated).toEqual({
      upcoming: true,
      needs_confirmation: true,
      needs_attention: true,
      pending_actions: true,
    });
    expect(JSON.stringify(result)).not.toContain("internal-");

    const smaller = JSON.parse(
      await service.toolsFor(actor)[0]!.execute("bounds", {
        items_per_section: 4,
      }),
    ) as {
      readonly upcoming: readonly unknown[];
      readonly needs_confirmation: readonly unknown[];
      readonly needs_attention: readonly unknown[];
      readonly pending_actions: readonly unknown[];
      readonly limits: { readonly items_per_section: number };
    };
    expect(smaller.upcoming).toHaveLength(4);
    expect(smaller.needs_confirmation).toHaveLength(4);
    expect(smaller.needs_attention).toHaveLength(4);
    expect(smaller.pending_actions).toHaveLength(4);
    expect(smaller.limits.items_per_section).toBe(4);
  });

  it("searches current private objects without stale-index filters or internal identifiers", async () => {
    const { h, device, service } = setup();
    const activeInbox = h.services.inbox.capturePrivate(TEST_ACTOR, {
      request_id: "local-search-active-inbox",
      content:
        `${"合成记录".repeat(150)} CANARY-SEARCH-ACTIVE-INBOX 课程提交记录`,
    });
    const archivedInbox = h.services.inbox.capturePrivate(TEST_ACTOR, {
      request_id: "local-search-archived-inbox",
      content: "CANARY-SEARCH-ARCHIVED-INBOX",
    });
    const archivedTriage = h.services.inbox.triage(TEST_ACTOR, {
      inbox_item_id: archivedInbox.inbox_item_id,
      expected_revision: archivedInbox.revision,
    });
    if (archivedTriage.candidate !== undefined) {
      h.services.commitments.dismiss(TEST_ACTOR, {
        commitment_id: archivedTriage.candidate.commitment_id,
        expected_revision: archivedTriage.candidate.revision,
      });
    }
    const archivedAccepted = h.services.inbox.accept(TEST_ACTOR, {
      inbox_item_id: archivedTriage.inbox_item.inbox_item_id,
      expected_revision: archivedTriage.inbox_item.revision,
    });
    h.services.inbox.archive(TEST_ACTOR, {
      inbox_item_id: archivedAccepted.inbox_item_id,
      expected_revision: archivedAccepted.revision,
    });
    const dismissedInbox = h.services.inbox.capturePrivate(TEST_ACTOR, {
      request_id: "local-search-dismissed-inbox",
      content: "CANARY-SEARCH-DISMISSED-INBOX",
    });
    const dismissedTriage = h.services.inbox.triage(TEST_ACTOR, {
      inbox_item_id: dismissedInbox.inbox_item_id,
      expected_revision: dismissedInbox.revision,
    });
    if (dismissedTriage.candidate !== undefined) {
      h.services.commitments.dismiss(TEST_ACTOR, {
        commitment_id: dismissedTriage.candidate.commitment_id,
        expected_revision: dismissedTriage.candidate.revision,
      });
    }
    h.services.inbox.dismiss(TEST_ACTOR, {
      inbox_item_id: dismissedTriage.inbox_item.inbox_item_id,
      expected_revision: dismissedTriage.inbox_item.revision,
    });

    const activeFact = h.services.facts.propose(TEST_ACTOR, {
      kind: "course",
      value: "CANARY-SEARCH-ACTIVE-FACT 课程提交偏好",
      source_trust: "inferred",
      source_revision: 1,
      generation: 1,
      source: {
        source_id: "synthetic-local-search",
        source_kind: "model_inferred",
      },
    });
    const rejectedFact = h.services.facts.propose(TEST_ACTOR, {
      kind: "course",
      value: "CANARY-SEARCH-REJECTED-FACT",
      source_trust: "inferred",
      source_revision: 1,
      generation: 1,
      source: {
        source_id: "synthetic-local-search",
        source_kind: "model_inferred",
      },
    });
    h.services.facts.reject(TEST_ACTOR, {
      fact_id: rejectedFact.fact_id,
      expected_revision: rejectedFact.revision,
    });
    const forgottenFact = h.services.facts.propose(TEST_ACTOR, {
      kind: "course",
      value: "CANARY-SEARCH-FORGOTTEN-FACT",
      source_trust: "inferred",
      source_revision: 1,
      generation: 1,
      source: {
        source_id: "synthetic-local-search",
        source_kind: "model_inferred",
      },
    });
    const confirmedForgotten = h.services.facts.confirm(TEST_ACTOR, {
      fact_id: forgottenFact.fact_id,
      expected_revision: forgottenFact.revision,
    });
    h.services.forget.forget(TEST_ACTOR, {
      target_kind: "fact",
      target_id: confirmedForgotten.fact_id,
      expected_revision: confirmedForgotten.revision,
      expected_generation: confirmedForgotten.generation,
      mode: "stop_use",
    });
    const tombstonedFact = h.services.facts.propose(TEST_ACTOR, {
      kind: "course",
      value: "CANARY-SEARCH-TOMBSTONED-FACT",
      source_trust: "inferred",
      source_revision: 1,
      generation: 1,
      source: {
        source_id: "synthetic-local-search",
        source_kind: "model_inferred",
      },
    });
    h.store.transaction((tx) => tx.insertTombstone({
      tombstone_id: makeTombstoneId(h.deps.ids.next("tombstone")),
      target_kind: "fact",
      target_id: tombstonedFact.fact_id,
      target_generation: tombstonedFact.generation,
      minimum_source_revision: 1,
      consent_version: 1,
      mode: "stop_use",
      created_at: h.clock.now(),
    }));

    const before = {
      inbox: h.store.read((tx) => tx.countInboxItems()),
      facts: h.store.read((tx) => tx.listFacts().length),
      commitments: h.store.read((tx) => tx.countCommitments()),
      plans: h.store.read((tx) => tx.listActionPlans().length),
    };
    const tool = service.toolsFor(device)
      .find((item) => item.name === PRIVATE_WORKSPACE_SEARCH_TOOL_NAME);
    if (tool === undefined) {
      throw new Error("missing private workspace search tool");
    }
    const result = JSON.parse(
      await tool.execute("search", {
        query: "canary-search",
        limit: 10,
      }),
    ) as {
      readonly total_matches: number;
      readonly returned: number;
      readonly truncated: boolean;
      readonly limits: {
        readonly results: number;
        readonly excerpt_chars: number;
      };
      readonly results: readonly {
        readonly entity_kind: string;
        readonly state: string;
        readonly text: string;
        readonly time: string;
        readonly fact_kind?: string;
      }[];
    };

    expect(result.results).toEqual(expect.arrayContaining([
      expect.objectContaining({
        entity_kind: "inbox_item",
        state: "received",
        text: expect.stringContaining("CANARY-SEARCH-ACTIVE-INBOX"),
      }),
      expect.objectContaining({
        entity_kind: "fact",
        state: "candidate",
        fact_kind: "course",
        text: "CANARY-SEARCH-ACTIVE-FACT 课程提交偏好",
      }),
    ]));
    const output = JSON.stringify(result);
    for (const excluded of [
      "CANARY-SEARCH-ARCHIVED-INBOX",
      "CANARY-SEARCH-DISMISSED-INBOX",
      "CANARY-SEARCH-REJECTED-FACT",
      "CANARY-SEARCH-FORGOTTEN-FACT",
      "CANARY-SEARCH-TOMBSTONED-FACT",
    ]) {
      expect(output).not.toContain(excluded);
    }
    for (const internalId of [
      activeInbox.inbox_item_id,
      activeFact.fact_id,
    ]) {
      expect(output).not.toContain(internalId);
    }
    expect(result.results.every((hit) => hit.text.length <= 402)).toBe(true);
    expect(result.limits).toEqual({
      results: 10,
      excerpt_chars: 400,
    });

    const shorter = JSON.parse(
      await tool.execute("search-excerpt", {
        query: "CANARY-SEARCH-ACTIVE-INBOX",
        limit: 1,
        excerpt_chars: 120,
      }),
    ) as {
      readonly returned: number;
      readonly limits: {
        readonly results: number;
        readonly excerpt_chars: number;
      };
      readonly results: readonly { readonly text: string }[];
    };
    expect(shorter.returned).toBe(1);
    expect(shorter.limits).toEqual({
      results: 1,
      excerpt_chars: 120,
    });
    expect(shorter.results[0]?.text.length).toBeLessThanOrEqual(122);
    expect({
      inbox: h.store.read((tx) => tx.countInboxItems()),
      facts: h.store.read((tx) => tx.listFacts().length),
      commitments: h.store.read((tx) => tx.countCommitments()),
      plans: h.store.read((tx) => tx.listActionPlans().length),
    }).toEqual(before);
    expect(h.connector.sendCount).toBe(0);
    expect(h.connector.queryCount).toBe(0);
  });

  it("uses only active, confirmed preferences for proactive research", async () => {
    const { h, device, service } = setup();
    const query = "SYNTHETIC-RESEARCH-PREFERENCE";
    const expiresAt = "2026-11-14T00:01:00.000Z";
    const propose = (value: string, expires_at?: string) => h.services.facts.propose(TEST_ACTOR, {
      kind: "preference",
      value: `${query} ${value}`,
      source_trust: "inferred",
      source_revision: 1,
      generation: 1,
      source: { source_id: "proactive-preference-search", source_kind: "model_inferred" },
      ...(expires_at === undefined ? {} : { expires_at }),
    });
    const confirm = (fact: ReturnType<typeof propose>) => h.services.facts.confirm(TEST_ACTOR, {
      fact_id: fact.fact_id,
      expected_revision: fact.revision,
    });
    const expiring = confirm(propose("ACTIVE-CONFIRMED", expiresAt));
    const pending = propose("PENDING-CANDIDATE");
    const retained = confirm(propose("RETAIN-ONLY"));
    h.store.transaction((tx) => tx.updateFact({
      ...retained,
      revision: retained.revision + 1,
      allowed_purposes: ["context_retain"],
    }, retained.revision));

    const research = service.toolsFor(device, { request_id: "research", proactive_research: true })
      .find(({ name }) => name === PRIVATE_WORKSPACE_SEARCH_TOOL_NAME)!;
    h.services.search.rebuild(TEST_ACTOR);
    const activeResult = await research.execute("research-active", { query });
    expect(JSON.parse(activeResult)).toMatchObject({ total_matches: 1 });
    expect(activeResult).toContain("ACTIVE-CONFIRMED");
    expect(activeResult).not.toContain("PENDING-CANDIDATE");
    expect(activeResult).not.toContain("RETAIN-ONLY");
    expect(h.services.search.search(TEST_ACTOR, { query }).map(({ entity_id }) => entity_id))
      .toEqual([expiring.fact_id, pending.fact_id]);

    const ordinarySearch = service.toolsFor(device).find(({ name }) => name === PRIVATE_WORKSPACE_SEARCH_TOOL_NAME)!;
    await expect(ordinarySearch.execute("empty-search", { limit: 1 })).rejects.toMatchObject({ code: "invalid_request" });
    const recalled = await ordinarySearch.execute("typed-recall", { fact_kind: "preference", limit: 1, excerpt_chars: 120 });
    expect(JSON.parse(recalled)).toMatchObject({
      fact_kind: "preference", total_matches: 1, limits: { results: 1, excerpt_chars: 120 },
      results: [{ entity_kind: "fact", state: "confirmed", fact_kind: "preference" }],
    });
    expect(recalled).toContain("ACTIVE-CONFIRMED");
    expect(recalled).not.toContain(expiring.fact_id);
    expect(recalled).not.toContain("RETAIN-ONLY");
    expect(recalled).not.toContain("PENDING-CANDIDATE");
    expect(JSON.parse(await ordinarySearch.execute("different-kind", {
      fact_kind: "availability", query,
    }))).toMatchObject({ total_matches: 0, results: [] });

    h.clock.set(expiresAt);
    const expiredResult = await research.execute("research-expired", { query });
    expect(JSON.parse(expiredResult)).toMatchObject({ total_matches: 0 });
    expect(expiredResult).not.toContain("ACTIVE-CONFIRMED");
    expect(h.services.search.searchCurrentForPairedDevice(device, { query })).toMatchObject({
      total_matches: 1,
      hits: [{ entity_kind: "fact", state: "candidate" }],
    });
    expect(h.services.search.search(TEST_ACTOR, { query })).toMatchObject([{ entity_id: pending.fact_id }]);
    expect(h.services.facts.getForDevice(device, expiring.fact_id)).toMatchObject({ state: "expired", value: "" });
  });

  it("rejects a local actor and an unpaired device before returning content", async () => {
    const { service } = setup();
    expect(() => service.toolsFor(TEST_ACTOR)).toThrow(
      expect.objectContaining({ code: "forbidden" }),
    );
    const unpaired = pairedDeviceActor(makeDeviceId("device_not_registered"));
    await expect(
      service.toolsFor(unpaired)[0]!.execute("unpaired", {}),
    ).rejects.toMatchObject({ code: "device_unpaired" });
  });
});
