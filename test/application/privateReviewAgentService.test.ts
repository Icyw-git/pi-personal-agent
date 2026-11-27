import { afterEach, describe, expect, it } from "vitest";
import {
  PRIVATE_REVIEW_TOOL_NAME,
  PrivateReviewAgentService,
} from "../../src/application/privateReviewAgentService.js";
import { pairedDeviceActor } from "../../src/application/support.js";
import {
  makeDeviceId,
  makeTombstoneId,
} from "../../src/contracts/ids.js";
import { freezeDevice } from "../../src/domain/device.js";
import {
  createHarness,
  TEST_ACTOR,
  TEST_UNLOCK_CODE,
  type Harness,
} from "../support/harness.js";

const COMMITMENT_CANARY = "CANARY-PRIVATE-REVIEW-COMMITMENT";
const INBOX_CANARY = "CANARY-PRIVATE-REVIEW-INBOX";
const OLD_INBOX_CANARY = "CANARY-PRIVATE-REVIEW-OLD-INBOX";
const FACT_VALUE_CANARY = "CANARY-PRIVATE-REVIEW-FACT-VALUE";
const STOPPED_FACT_CANARY = "CANARY-PRIVATE-REVIEW-STOPPED-FACT";
const TOMBSTONED_FACT_CANARY = "CANARY-PRIVATE-REVIEW-TOMBSTONED-FACT";
const TOMBSTONED_INBOX_CANARY = "CANARY-PRIVATE-REVIEW-TOMBSTONED-INBOX";

describe("private Pi review tool", () => {
  let harness: Harness | undefined;
  let requestCounter = 0;

  afterEach(() => {
    harness?.cleanup();
    harness = undefined;
    requestCounter = 0;
  });

  function setup(): {
    readonly h: Harness;
    readonly device: ReturnType<typeof pairedDeviceActor>;
    readonly service: PrivateReviewAgentService;
  } {
    harness = createHarness({ start: "2026-11-20T13:00:00.000Z" });
    const h = harness;
    h.workbench.workbench.openSession(TEST_ACTOR, {
      code: TEST_UNLOCK_CODE,
    });
    const pairing = h.workbench.workbench.beginDevicePairing(TEST_ACTOR, {
      label: "GATE-03 synthetic review phone",
    });
    const completed = h.workbench.workbench.completeDevicePairing(TEST_ACTOR, {
      pairing_id: pairing.pairing_id,
      code: pairing.pairing_code,
      node_id: "private-review-phone",
    });
    return {
      h,
      device: pairedDeviceActor(completed.device_id),
      service: new PrivateReviewAgentService({
        review: h.services.review,
        approvals: h.workbench.deviceApprovals,
        clock: h.clock,
      }),
    };
  }

  function seedInbox(h: Harness, content: string) {
    requestCounter += 1;
    return h.services.inbox.capturePrivate(TEST_ACTOR, {
      request_id: `private-review-${requestCounter}`,
      content,
    });
  }

  function seedCommitment(h: Harness, title: string) {
    const item = seedInbox(h, `${title}\nnext: 完成合成检查`);
    const triaged = h.services.inbox.triage(TEST_ACTOR, {
      inbox_item_id: item.inbox_item_id,
      expected_revision: item.revision,
    });
    const candidate = triaged.candidate;
    if (candidate === undefined) throw new Error("missing commitment candidate");
    return h.services.commitments.confirm(TEST_ACTOR, {
      commitment_id: candidate.commitment_id,
      expected_revision: candidate.revision,
    });
  }

  function seedFact(h: Harness, value: string) {
    requestCounter += 1;
    return h.services.facts.propose(TEST_ACTOR, {
      kind: "preference",
      value,
      source_trust: "inferred",
      source_revision: 1,
      generation: 1,
      source: {
        source_id: `private-review-fact-${requestCounter}`,
        source_kind: "model_inferred",
      },
    });
  }

  function toolFor(
    service: PrivateReviewAgentService,
    device: ReturnType<typeof pairedDeviceActor>,
  ) {
    const tool = service.toolsFor(device, {
      request_id: "request_private_review_1",
    }).find((candidate) => candidate.name === PRIVATE_REVIEW_TOOL_NAME);
    if (tool === undefined) throw new Error("missing private review tool");
    return tool;
  }

  it("uses a host-derived window and returns bounded content without internal identifiers", async () => {
    const { h, device, service } = setup();
    seedInbox(h, OLD_INBOX_CANARY);
    h.clock.set("2026-11-21T14:00:00.000Z");

    const commitment = seedCommitment(h, COMMITMENT_CANARY);
    const firstInbox = seedInbox(h, `${INBOX_CANARY}-1`);
    const secondInbox = seedInbox(h, `${INBOX_CANARY}-2`);
    const fact = seedFact(h, FACT_VALUE_CANARY);
    h.actionCenter.accounts.connectSynthetic(TEST_ACTOR, {
      account_id: "synthetic_private_review",
      subject: "sender@example.test",
      connector_id: h.connector.connector_id,
    });
    const prepared = h.actionCenter.actions.prepare(TEST_ACTOR, {
      account_id: "synthetic_private_review",
      to: ["recipient@example.test"],
      subject: "CANARY-PRIVATE-REVIEW-EMAIL-SUBJECT",
      body: "CANARY-PRIVATE-REVIEW-EMAIL-BODY",
      visibility: "private",
      expires_in_ms: 3_600_000,
    });
    h.clock.advanceMs(1_000);

    const tool = toolFor(service, device);
    const result = JSON.parse(await tool.execute("review-daily", {
      period: "daily",
      sources: ["commitments", "inbox", "actions", "facts"],
      limit_per_source: 2,
    })) as {
      readonly period: string;
      readonly window: { readonly start_at: string; readonly end_at: string };
      readonly purpose: string;
      readonly sources: readonly {
        readonly source: string;
        readonly total: number;
        readonly returned: number;
        readonly truncated: boolean;
        readonly excluded_by_purpose: number;
        readonly entries: readonly Record<string, unknown>[];
      }[];
      readonly open_path: string;
      readonly external_effects: string;
      readonly connector_calls: number;
    };

    expect(result).toMatchObject({
      period: "daily",
      window: {
        start_at: "2026-11-20T14:00:01.000Z",
        end_at: "2026-11-21T14:00:01.000Z",
      },
      purpose: "context_use",
      external_effects: "none",
      connector_calls: 0,
    });
    expect(result.open_path).toBe(
      "/mobile/review/page?period=daily&purpose=context_use&limit_per_source=2&sources=commitments&sources=inbox&sources=actions&sources=facts",
    );
    expect(result.sources.find((source) => source.source === "commitments"))
      .toMatchObject({
        total: 1,
        entries: [expect.objectContaining({ label: COMMITMENT_CANARY })],
      });
    expect(result.sources.find((source) => source.source === "inbox"))
      .toMatchObject({ total: 3, returned: 2, truncated: true });
    expect(result.sources.find((source) => source.source === "actions"))
      .toMatchObject({
        total: 1,
        entries: [expect.objectContaining({
          action_type: "email.send",
          execution_state: "awaiting_approval",
        })],
      });
    expect(result.sources.find((source) => source.source === "facts"))
      .toMatchObject({
        total: 1,
        excluded_by_purpose: 0,
        entries: [expect.objectContaining({
          fact_kind: "preference",
          state: "candidate",
        })],
      });

    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain(OLD_INBOX_CANARY);
    expect(serialized).not.toContain(FACT_VALUE_CANARY);
    for (const internalId of [
      commitment.commitment_id,
      firstInbox.inbox_item_id,
      secondInbox.inbox_item_id,
      fact.fact_id,
      prepared.view.plan.plan_id,
      prepared.view.plan.safe_ref,
      "synthetic_private_review",
      fact.source_refs[0]!.source_id,
    ]) {
      expect(serialized).not.toContain(internalId);
    }
    expect(h.connector.sendCount).toBe(0);
    expect(h.connector.queryCount).toBe(0);
    expect(h.channel.delivered).toHaveLength(0);
  });

  it("uses the weekly window and excludes tombstoned or stopped-use records", async () => {
    const { h, device, service } = setup();
    seedInbox(h, OLD_INBOX_CANARY);
    h.clock.set("2026-11-21T14:00:00.000Z");

    const activeFact = seedFact(h, FACT_VALUE_CANARY);
    const stoppedFact = seedFact(h, STOPPED_FACT_CANARY);
    h.services.forget.forget(TEST_ACTOR, {
      target_kind: "fact",
      target_id: stoppedFact.fact_id,
      expected_revision: stoppedFact.revision,
      mode: "stop_use",
    });
    const tombstonedFact = seedFact(h, TOMBSTONED_FACT_CANARY);
    h.store.transaction((tx) => tx.insertTombstone({
      tombstone_id: makeTombstoneId(h.ids.next("tombstone")),
      target_kind: "fact",
      target_id: tombstonedFact.fact_id,
      target_generation: tombstonedFact.generation,
      minimum_source_revision: 1,
      consent_version: 1,
      mode: "stop_use",
      created_at: h.clock.now(),
    }));
    const tombstonedInbox = seedInbox(h, TOMBSTONED_INBOX_CANARY);
    h.store.transaction((tx) => tx.insertTombstone({
      tombstone_id: makeTombstoneId(h.ids.next("tombstone")),
      target_kind: "inbox_item",
      target_id: tombstonedInbox.inbox_item_id,
      target_generation: tombstonedInbox.generation,
      minimum_source_revision: tombstonedInbox.content_revision,
      consent_version: 1,
      mode: "stop_use",
      created_at: h.clock.now(),
    }));
    h.clock.advanceMs(1_000);

    const result = JSON.parse(await toolFor(service, device).execute(
      "review-weekly",
      {
        period: "weekly",
        sources: ["inbox", "facts"],
        limit_per_source: 10,
      },
    )) as {
      readonly window: { readonly start_at: string; readonly end_at: string };
      readonly sources: readonly {
        readonly source: string;
        readonly total: number;
        readonly excluded_by_purpose: number;
        readonly entries: readonly Record<string, unknown>[];
      }[];
    };

    expect(result.window).toEqual({
      start_at: "2026-11-14T14:00:01.000Z",
      end_at: "2026-11-21T14:00:01.000Z",
    });
    expect(result.sources.find((source) => source.source === "inbox"))
      .toMatchObject({ total: 1 });
    expect(result.sources.find((source) => source.source === "facts"))
      .toMatchObject({ total: 1, excluded_by_purpose: 2 });

    const serialized = JSON.stringify(result);
    expect(serialized).toContain(OLD_INBOX_CANARY);
    expect(serialized).not.toContain(TOMBSTONED_INBOX_CANARY);
    expect(serialized).not.toContain(FACT_VALUE_CANARY);
    expect(serialized).not.toContain(STOPPED_FACT_CANARY);
    expect(serialized).not.toContain(TOMBSTONED_FACT_CANARY);
    expect(serialized).not.toContain(activeFact.fact_id);
  });

  it("rejects local, unpaired, and frozen devices before reading content", async () => {
    const { h, device, service } = setup();
    expect(() =>
      service.toolsFor(TEST_ACTOR, { request_id: "private-review-local" })
    ).toThrow(expect.objectContaining({ code: "forbidden" }));

    const unpairedTool = service.toolsFor(
      pairedDeviceActor(makeDeviceId("device_review_unpaired")),
      { request_id: "private-review-unpaired" },
    )[0]!;
    await expect(
      unpairedTool.execute("review-unpaired", { period: "daily" }),
    ).rejects.toMatchObject({ code: "device_unpaired" });

    const frozenTool = toolFor(service, device);
    h.store.transaction((tx) => {
      const current = tx.findDevice(device.device_id);
      if (current === undefined) throw new Error("missing paired device");
      tx.updateDevice(
        freezeDevice(current, current.revision, h.clock.now()),
        current.revision,
      );
    });
    await expect(
      frozenTool.execute("review-frozen", { period: "daily" }),
    ).rejects.toMatchObject({ code: "device_frozen" });
  });
});
