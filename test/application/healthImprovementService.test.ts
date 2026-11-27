import { afterEach, describe, expect, it } from "vitest";
import { AutomationService } from "../../src/application/automationService.js";
import { HealthImprovementService } from "../../src/application/healthImprovementService.js";
import { ProactiveSuggestionService } from "../../src/application/proactiveSuggestionService.js";
import { pairedDeviceActor } from "../../src/application/support.js";
import type { AutomationSchedule } from "../../src/contracts/entities.js";
import type { ObservationFailureRecord } from "../../src/contracts/observation.js";
import {
  createHarness,
  TEST_UNLOCK_CODE,
  type Harness,
} from "../support/harness.js";

const START = "2026-11-14T00:00:00.000Z";
const harnesses: Harness[] = [];

afterEach(() => {
  while (harnesses.length > 0) harnesses.pop()?.cleanup();
});

function setup(schedule?: AutomationSchedule): {
  readonly harness: Harness;
  readonly service: HealthImprovementService;
} {
  const harness = createHarness({ start: START });
  harnesses.push(harness);
  const policy = new AutomationService(harness.deps).register(harness.actor, {
    template_id: "synthetic_watch",
    account_ids: [],
    ...(schedule === undefined ? {} : { schedule }),
  });
  return {
    harness,
    service: new HealthImprovementService({
      deps: harness.deps,
      policyId: policy.policy_id,
    }),
  };
}

function pairedPhone(harness: Harness) {
  harness.workbench.workbench.openSession(harness.actor, {
    code: TEST_UNLOCK_CODE,
  });
  const pairing = harness.workbench.workbench.beginDevicePairing(
    harness.actor,
    { label: "合成健康提案手机" },
  );
  const peer = {
    node_id: "SYNTHETIC-HEALTH-PHONE",
    user_id: "8124",
  };
  const device = harness.workbench.workbench.completeTailscalePairing(
    harness.actor,
    {
      pairing_id: pairing.pairing_id,
      code: pairing.pairing_code,
      node_id: peer.node_id,
    },
    peer,
  );
  return pairedDeviceActor(device.device_id);
}

function failure(
  index: number,
  overrides: Partial<ObservationFailureRecord> = {},
): ObservationFailureRecord {
  return {
    binding_id: `binding-${index}`,
    connector_id: `connector-${index}`,
    source_kind: "email",
    scope_kind: "account",
    scope_id: `scope-${index}`,
    event_id: `event-${index}`,
    event_type: "message.received",
    object_id: `object-${index}`,
    code: "connector_unavailable",
    attempts: 1,
    state: "dead_letter",
    first_failed_at: START,
    last_failed_at: START,
    dead_lettered_at: START,
    ...overrides,
  };
}

function seed(harness: Harness, records: readonly ObservationFailureRecord[]): void {
  harness.store.transaction((tx) => {
    for (const record of records) tx.insertObservationFailure(record);
  });
}

describe("健康事件改进提案", () => {
  it("持续故障只产生一条提案，重复 tick 与重启不重复", () => {
    const { harness, service } = setup();
    seed(harness, [failure(1), failure(2)]);

    expect(service.tick(harness.actor)).toMatchObject({
      signals: 1,
      active: 1,
      proposed: 1,
      already_proposed: 0,
    });
    const [suggestion] = harness.store.read((tx) => tx.listSuggestions(20));
    expect(suggestion).toMatchObject({
      kind: "improvement_health",
      subject_kind: "health_signal",
      status: "proposed",
    });
    const [prompt] = harness.store.read((tx) =>
      tx.listSuggestionPrompts(suggestion?.suggestion_id)
    );
    expect(prompt).toMatchObject({
      kind: "improvement_health",
      title: "邮箱连接需要检查",
      time_bucket: "attention",
    });
    expect(JSON.stringify(prompt)).not.toContain("event-1");
    expect(JSON.stringify(prompt)).not.toContain("scope-1");

    const proactive = new ProactiveSuggestionService({
      deps: harness.deps,
      conversation: undefined as never,
      readOnlyTools: () => [],
    });
    expect(proactive.queryPrompts(pairedPhone(harness)).proposals).toMatchObject([
      {
        kind: "improvement_health",
        title: "邮箱连接需要检查",
        time_bucket: "attention",
      },
    ]);

    expect(service.tick(harness.actor)).toMatchObject({
      proposed: 0,
      already_proposed: 1,
    });

    const policyId = suggestion?.policy_id;
    if (policyId === undefined) throw new Error("policy missing");
    harness.reopen();
    const reopened = new HealthImprovementService({
      deps: harness.deps,
      policyId,
    });
    expect(reopened.tick(harness.actor)).toMatchObject({
      proposed: 0,
      already_proposed: 1,
    });
    expect(harness.store.read((tx) => tx.listSuggestions(20))).toHaveLength(1);
  });

  it("通用建议调度不会把健康提案当作失效来源过期", () => {
    const { harness, service } = setup();
    seed(harness, [failure(1)]);
    service.tick(harness.actor);
    const [suggestion] = harness.store.read((tx) => tx.listSuggestions(20));

    expect(harness.scheduler.tick(harness.actor).expired).toBe(0);
    expect(
      harness.store.read((tx) =>
        suggestion === undefined
          ? undefined
          : tx.findSuggestion(suggestion.suggestion_id)
      ),
    ).toMatchObject({
      kind: "improvement_health",
      status: "proposed",
    });
  });

  it("恢复后收起旧提案，再次发生才生成下一 revision", () => {
    const { harness, service } = setup();
    seed(harness, [failure(1)]);
    service.tick(harness.actor);
    const [first] = harness.store.read((tx) => tx.listSuggestions(20));

    harness.store.transaction((tx) =>
      tx.deleteObservationFailure(
        "connector-1",
        "account",
        "scope-1",
        "event-1",
      )
    );
    expect(service.tick(harness.actor)).toMatchObject({
      recovered: 1,
      proposed: 0,
    });
    const proactive = new ProactiveSuggestionService({
      deps: harness.deps,
      conversation: undefined as never,
      readOnlyTools: () => [],
    });
    expect(proactive.queryPrompts(pairedPhone(harness)).proposals).toHaveLength(0);
    const expired = harness.store.read((tx) =>
      first === undefined ? undefined : tx.findSuggestion(first.suggestion_id)
    );
    expect(expired?.status).toBe("expired");

    seed(harness, [failure(1)]);
    expect(service.tick(harness.actor)).toMatchObject({
      proposed: 1,
      already_proposed: 0,
    });
    const suggestions = harness.store.read((tx) => tx.listSuggestions(20));
    expect(suggestions).toHaveLength(2);
    expect(suggestions.map((item) => item.status).sort()).toEqual([
      "expired",
      "proposed",
    ]);
  });

  it("静默时保留事件，结束后再提议案", () => {
    const { harness, service } = setup({
      cadence_ms: 60_000,
      lookahead_ms: 0,
      waiting_follow_up_ms: 0,
      misfire_grace_ms: 0,
      daily_suggestion_budget: 3,
      quiet_hours: {
        start_minute: 480,
        end_minute: 540,
        time_zone: "Asia/Shanghai",
      },
    });
    seed(harness, [failure(1)]);

    expect(service.tick(harness.actor)).toMatchObject({
      quiet: 1,
      proposed: 0,
    });
    expect(harness.store.read((tx) => tx.listSuggestions(20))).toHaveLength(0);

    harness.clock.advanceMs(60 * 60 * 1_000);
    expect(service.tick(harness.actor)).toMatchObject({
      quiet: 0,
      proposed: 1,
    });
  });

  it("单周期、每日预算与总队列分别限额", () => {
    const { harness, service } = setup({
      cadence_ms: 60_000,
      lookahead_ms: 0,
      waiting_follow_up_ms: 0,
      misfire_grace_ms: 0,
      daily_suggestion_budget: 1,
    });
    seed(harness, [
      failure(1, { code: "connector_unavailable" }),
      failure(2, { code: "connector_response_invalid" }),
      failure(3, { source_kind: "course", code: "deadline_exceeded" }),
    ]);

    expect(service.tick(harness.actor)).toMatchObject({
      signals: 3,
      proposed: 1,
      budget: 2,
      capacity: 0,
    });

    const capped = new HealthImprovementService({
      deps: harness.deps,
      policyId: harness.store.read((tx) =>
        tx.listAutomationPolicies()[0]?.policy_id
      )!,
      maxOpenProposals: 1,
    });
    harness.clock.advanceMs(24 * 60 * 60 * 1_000);
    expect(capped.tick(harness.actor)).toMatchObject({
      proposed: 0,
      capacity: 2,
    });
  });
});
