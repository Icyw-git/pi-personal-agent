import { afterEach, describe, expect, it } from "vitest";
import {
  PRIVATE_FACT_MANAGEMENT_TOOL_NAME,
  PRIVATE_FACT_PROPOSAL_TOOL_NAME,
  PrivateFactAgentService,
} from "../../src/application/privateFactAgentService.js";
import { pairedDeviceActor } from "../../src/application/support.js";
import type { MobileAgentArtifactRef } from "../../src/contracts/mobile.js";
import { makeDeviceId } from "../../src/contracts/ids.js";
import { freezeDevice } from "../../src/domain/device.js";
import {
  createHarness,
  TEST_ACTOR,
  TEST_UNLOCK_CODE,
  type Harness,
} from "../support/harness.js";

const VALUE_CANARY = "CANARY-PRIVATE-FACT-周五上午整理项目材料";

describe("private Pi fact proposal tool", () => {
  let harness: Harness | undefined;

  afterEach(() => {
    harness?.cleanup();
    harness = undefined;
  });

  function setup(): {
    readonly h: Harness;
    readonly device: ReturnType<typeof pairedDeviceActor>;
    readonly service: PrivateFactAgentService;
  } {
    harness = createHarness({ start: "2026-11-21T02:30:00.000Z" });
    const h = harness;
    h.workbench.workbench.openSession(TEST_ACTOR, {
      code: TEST_UNLOCK_CODE,
    });
    const pairing = h.workbench.workbench.beginDevicePairing(TEST_ACTOR, {
      label: "GATE-03 synthetic phone",
    });
    const completed = h.workbench.workbench.completeDevicePairing(
      TEST_ACTOR,
      {
        pairing_id: pairing.pairing_id,
        code: pairing.pairing_code,
        node_id: "private-fact-phone",
      },
    );
    return {
      h,
      device: pairedDeviceActor(completed.device_id),
      service: new PrivateFactAgentService({
        deps: h.deps,
        facts: h.services.facts,
        approvals: h.workbench.deviceApprovals,
      }),
    };
  }

  it("creates one inferred candidate and deduplicates a repeated tool call", async () => {
    const { h, device, service } = setup();
    const before = {
      facts: h.store.read((tx) => tx.listFacts().length),
      inbox: h.store.read((tx) => tx.countInboxItems()),
      plans: h.store.read((tx) => tx.listActionPlans().length),
      approvals: h.store.read((tx) => tx.countApprovals()),
      deliveries: h.store.read((tx) => tx.listDeliveries(100).length),
    };
    const artifacts: MobileAgentArtifactRef[] = [];
    const tool = service.toolsFor(device, {
      request_id: "request_private_fact_1",
      record_artifact: (artifact) => {
        artifacts.push(artifact);
      },
    }).find((candidate) => candidate.name === PRIVATE_FACT_PROPOSAL_TOOL_NAME);
    if (tool === undefined) throw new Error("missing private fact tool");

    const firstOutput = await tool.execute("fact-1", {
      kind: "preference",
      value: `  ${VALUE_CANARY}  `,
    });
    const secondOutput = await tool.execute("fact-2", {
      kind: "preference",
      value: VALUE_CANARY,
    });

    expect(JSON.parse(firstOutput)).toEqual({
      status: "candidate_for_review",
      kind: "fact",
      fact_kind: "preference",
      state: "candidate",
      message: "已记录为待确认记忆。",
    });
    expect(secondOutput).toBe(firstOutput);
    expect({
      facts: h.store.read((tx) => tx.listFacts().length),
      inbox: h.store.read((tx) => tx.countInboxItems()),
      plans: h.store.read((tx) => tx.listActionPlans().length),
      approvals: h.store.read((tx) => tx.countApprovals()),
      deliveries: h.store.read((tx) => tx.listDeliveries(100).length),
    }).toEqual({
      ...before,
      facts: before.facts + 1,
    });
    expect(h.connector.sendCount).toBe(0);
    expect(h.connector.queryCount).toBe(0);

    const fact = h.store.read((tx) =>
      tx.listFacts().find((candidate) =>
        tx.getObject(candidate.value_ref).content.includes(VALUE_CANARY),
      ),
    );
    if (fact === undefined) throw new Error("missing proposed fact");
    expect(fact).toMatchObject({
      kind: "preference",
      state: "candidate",
      explicitness: "inferred",
      source_trust: "inferred",
      allowed_purposes: ["context_use", "context_retain"],
      scope: { scope_id: "personal", scope_kind: "personal" },
    });
    expect(fact.source_refs[0]).toMatchObject({
      source_kind: "model_inferred",
      source_trust: "inferred",
      object_revision: 1,
    });
    expect(h.store.read((tx) => tx.getObject(fact.value_ref).content)).toBe(
      VALUE_CANARY,
    );
    expect(artifacts).toHaveLength(2);
    expect(artifacts).toEqual([
      {
        kind: "fact",
        object_id: fact.fact_id,
        revision: fact.revision,
      },
      {
        kind: "fact",
        object_id: fact.fact_id,
        revision: fact.revision,
      },
    ]);

    for (const output of [firstOutput, secondOutput, h.logLines.join("\n")]) {
      expect(output).not.toContain(VALUE_CANARY);
      expect(output).not.toContain(fact.fact_id);
      expect(output).not.toContain(fact.source_refs[0]!.source_id);
    }
  });

  it("does not reopen or overwrite a fact confirmed after an earlier proposal", async () => {
    const { h, device, service } = setup();
    const tool = service.toolsFor(device, {
      request_id: "request_private_fact_confirmed",
    })[0]!;

    await tool.execute("fact-before-confirmation", {
      kind: "preference",
      value: VALUE_CANARY,
    });
    const proposed = h.store.read((tx) =>
      tx.listFacts().find((candidate) =>
        tx.getObject(candidate.value_ref).content === VALUE_CANARY,
      ),
    );
    if (proposed === undefined) throw new Error("missing proposed fact");
    const confirmed = h.services.facts.confirm(TEST_ACTOR, {
      fact_id: proposed.fact_id,
      expected_revision: proposed.revision,
    });

    const replay = JSON.parse(
      await tool.execute("fact-after-confirmation", {
        kind: "preference",
        value: VALUE_CANARY,
      }),
    ) as Record<string, unknown>;

    expect(replay).toEqual({
      status: "already_recorded",
      kind: "fact",
      fact_kind: "preference",
      state: "confirmed",
      message: "这条记忆已经存在，未作修改。",
    });
    expect(h.store.read((tx) => tx.findFact(proposed.fact_id))).toEqual(
      confirmed,
    );
    expect(h.store.read((tx) => tx.getObject(proposed.value_ref).content)).toBe(
      VALUE_CANARY,
    );
  });

  it("confirms and corrects one uniquely matched fact", async () => {
    const { h, device, service } = setup();
    const correctedValue = "CANARY-PRIVATE-FACT-CORRECTED-周六上午整理项目材料";
    const artifacts: MobileAgentArtifactRef[] = [];
    const tools = service.toolsFor(device, {
      request_id: "request_private_fact_manage",
      record_artifact: (artifact) => artifacts.push(artifact),
    });
    const proposal = tools.find((tool) =>
      tool.name === PRIVATE_FACT_PROPOSAL_TOOL_NAME
    )!;
    const manage = tools.find((tool) =>
      tool.name === PRIVATE_FACT_MANAGEMENT_TOOL_NAME
    )!;

    await proposal.execute("fact-manage-propose", {
      kind: "preference",
      value: VALUE_CANARY,
    });
    const candidate = h.store.read((tx) =>
      tx.listFacts().find((fact) =>
        tx.getObject(fact.value_ref).content === VALUE_CANARY
      ),
    );
    if (candidate === undefined) throw new Error("missing proposed fact");

    const confirmedOutput = JSON.parse(
      await manage.execute("fact-manage-confirm", {
        operation: "confirm",
        target: {
          fact_kind: "preference",
          match_text: "CANARY-PRIVATE-FACT",
        },
      }),
    ) as Record<string, unknown>;
    expect(confirmedOutput).toMatchObject({
      status: "updated",
      kind: "fact",
      fact_kind: "preference",
      operation: "confirm",
      state: "confirmed",
      message: "这条记忆已确认。",
    });
    const confirmed = h.store.read((tx) =>
      tx.findFact(candidate.fact_id)
    )!;
    expect(confirmed.state).toBe("confirmed");

    const replayOutput = JSON.parse(
      await manage.execute("fact-manage-confirm-replay", {
        operation: "confirm",
        target: {
          fact_kind: "preference",
          match_text: "CANARY-PRIVATE-FACT",
        },
      }),
    ) as Record<string, unknown>;
    expect(replayOutput).toMatchObject({
      status: "already_applied",
      operation: "confirm",
      state: "confirmed",
      message: "这条记忆已经是所需状态，未重复修改。",
    });

    const correctedOutput = JSON.parse(
      await manage.execute("fact-manage-correct", {
        operation: "correct",
        target: {
          fact_kind: "preference",
          match_text: "CANARY-PRIVATE-FACT",
        },
        value: correctedValue,
      }),
    ) as Record<string, unknown>;
    expect(correctedOutput).toMatchObject({
      status: "updated",
      kind: "fact",
      fact_kind: "preference",
      operation: "correct",
      state: "confirmed",
      message: "这条记忆已按用户给出的内容纠正并确认。",
    });
    const corrected = h.store.read((tx) =>
      tx.findFact(candidate.fact_id)
    )!;
    expect(corrected).toMatchObject({
      state: "confirmed",
      explicitness: "explicit",
      source_trust: "user_explicit",
      generation: confirmed.generation + 1,
    });
    expect(h.store.read((tx) =>
      tx.getObject(corrected.value_ref).content
    )).toBe(correctedValue);
    expect(corrected.source_refs.at(-1)).toMatchObject({
      source_kind: "user_confirmed",
      source_trust: "user_explicit",
    });
    expect(artifacts).toEqual([
      {
        kind: "fact",
        object_id: candidate.fact_id,
        revision: candidate.revision,
      },
      {
        kind: "fact",
        object_id: confirmed.fact_id,
        revision: confirmed.revision,
      },
      {
        kind: "fact",
        object_id: corrected.fact_id,
        revision: corrected.revision,
      },
    ]);

    const safeOutput = [
      JSON.stringify(confirmedOutput),
      JSON.stringify(replayOutput),
      JSON.stringify(correctedOutput),
      h.logLines.join("\n"),
    ].join("\n");
    expect(safeOutput).not.toContain(VALUE_CANARY);
    expect(safeOutput).not.toContain(correctedValue);
    expect(safeOutput).not.toContain(corrected.fact_id);
    expect(h.connector.sendCount).toBe(0);
    expect(h.connector.queryCount).toBe(0);
  });

  it("rejects one candidate and does not mutate ambiguous matches", async () => {
    const { h, device, service } = setup();
    const secondValue = "CANARY-PRIVATE-FACT-SECOND-周五下午复习";
    const tools = service.toolsFor(device, {
      request_id: "request_private_fact_reject",
    });
    const proposal = tools.find((tool) =>
      tool.name === PRIVATE_FACT_PROPOSAL_TOOL_NAME
    )!;
    const manage = tools.find((tool) =>
      tool.name === PRIVATE_FACT_MANAGEMENT_TOOL_NAME
    )!;

    await proposal.execute("fact-reject-first", {
      kind: "preference",
      value: VALUE_CANARY,
    });
    h.clock.advanceMs(60_000);
    await proposal.execute("fact-reject-second", {
      kind: "preference",
      value: secondValue,
    });
    const facts = h.store.read((tx) => tx.listFacts());
    expect(facts).toHaveLength(2);
    const before = h.store.read((tx) =>
      tx.listFacts().map(({ fact_id, state, revision }) => ({
        fact_id,
        state,
        revision,
      }))
    );

    const ambiguous = JSON.parse(
      await manage.execute("fact-reject-ambiguous", {
        operation: "reject",
        target: {
          fact_kind: "preference",
          match_text: "周五",
        },
      }),
    ) as Record<string, unknown>;
    expect(ambiguous).toEqual({
      status: "ambiguous",
      kind: "fact",
      fact_kind: "preference",
      operation: "reject",
      match_count: 2,
      message: "有多条记忆匹配。请让用户提供更具体的内容，或用时间区分目标。",
    });
    expect(h.store.read((tx) =>
      tx.listFacts().map(({ fact_id, state, revision }) => ({
        fact_id,
        state,
        revision,
      }))
    )).toEqual(before);

    const second = facts.find((fact) =>
      h.store.read((tx) => tx.getObject(fact.value_ref).content) === secondValue
    );
    if (second === undefined) throw new Error("missing second fact");
    const rejectedOutput = JSON.parse(
      await manage.execute("fact-reject-target", {
        operation: "reject",
        target: {
          fact_kind: "preference",
          match_text: "CANARY-PRIVATE-FACT-SECOND",
          observed_at: second.observed_at,
        },
      }),
    ) as Record<string, unknown>;
    expect(rejectedOutput).toMatchObject({
      status: "updated",
      operation: "reject",
      state: "rejected",
      message: "这条候选记忆已忽略。",
    });
    expect(h.store.read((tx) =>
      tx.listFacts().map(({ fact_id, state }) => ({ fact_id, state }))
    )).toEqual([
      { fact_id: facts[0]!.fact_id, state: "candidate" },
      { fact_id: second.fact_id, state: "rejected" },
    ]);

    const replay = JSON.parse(
      await manage.execute("fact-reject-replay", {
        operation: "reject",
        target: {
          fact_kind: "preference",
          match_text: "CANARY-PRIVATE-FACT-SECOND",
          observed_at: second.observed_at,
        },
      }),
    ) as Record<string, unknown>;
    expect(replay).toMatchObject({
      status: "already_applied",
      operation: "reject",
      state: "rejected",
    });
  });

  it("does not read the deleted value of a forgotten fact while managing another", async () => {
    const { h, device, service } = setup();
    const forgottenValue = "CANARY-PRIVATE-FACT-FORGOTTEN-不存在的旧值";
    const forgotten = h.services.facts.propose(TEST_ACTOR, {
      fact_id: "fact_agent_forgotten_filter",
      kind: "project",
      value: forgottenValue,
      source_trust: "inferred",
      source_revision: 1,
      generation: 1,
      source: {
        source_id: "private_agent_forgotten_filter",
        source_kind: "model_inferred",
      },
    });
    h.services.forget.forget(TEST_ACTOR, {
      target_kind: "fact",
      target_id: forgotten.fact_id,
      expected_revision: forgotten.revision,
      mode: "delete_local",
    });

    const tools = service.toolsFor(device, {
      request_id: "request_private_fact_after_forget",
    });
    await tools.find((tool) =>
      tool.name === PRIVATE_FACT_PROPOSAL_TOOL_NAME
    )!.execute("fact-after-forget-propose", {
      kind: "preference",
      value: VALUE_CANARY,
    });
    const confirmed = JSON.parse(
      await tools.find((tool) =>
        tool.name === PRIVATE_FACT_MANAGEMENT_TOOL_NAME
      )!.execute("fact-after-forget-confirm", {
        operation: "confirm",
        target: {
          fact_kind: "preference",
          match_text: VALUE_CANARY,
        },
      }),
    ) as Record<string, unknown>;

    expect(confirmed).toMatchObject({
      status: "updated",
      operation: "confirm",
      state: "confirmed",
    });
    expect(h.store.read((tx) =>
      tx.findFact(forgotten.fact_id)
    )?.state).toBe("suppressed");
  });

  it("returns safe results and performs no writes for missing or malformed management input", async () => {
    const { h, device, service } = setup();
    const manage = service.toolsFor(device, {
      request_id: "request_private_fact_management_errors",
    }).find((tool) =>
      tool.name === PRIVATE_FACT_MANAGEMENT_TOOL_NAME
    )!;
    const before = h.store.read((tx) => ({
      facts: tx.listFacts().length,
      inbox: tx.countInboxItems(),
      plans: tx.listActionPlans().length,
      approvals: tx.countApprovals(),
      deliveries: tx.listDeliveries(100).length,
    }));

    const missing = JSON.parse(
      await manage.execute("fact-missing", {
        operation: "confirm",
        target: {
          fact_kind: "preference",
          match_text: "不存在的合成记忆",
        },
      }),
    ) as Record<string, unknown>;
    expect(missing).toEqual({
      status: "not_found",
      kind: "fact",
      operation: "confirm",
      message:
        "没有找到可执行该操作的已保存记忆。请先用私域搜索确认事实种类、内容和状态。",
    });
    await expect(
      manage.execute("fact-invalid-operation", {
        operation: "forget",
        target: {
          fact_kind: "preference",
          match_text: VALUE_CANARY,
        },
      }),
    ).rejects.toMatchObject({ code: "invalid_request" });
    await expect(
      manage.execute("fact-invalid-time", {
        operation: "confirm",
        target: {
          fact_kind: "preference",
          match_text: VALUE_CANARY,
          observed_at: "not-an-instant",
        },
      }),
    ).rejects.toMatchObject({ code: "invalid_request" });
    await expect(
      manage.execute("fact-invalid-correction", {
        operation: "correct",
        target: {
          fact_kind: "preference",
          match_text: VALUE_CANARY,
        },
        value: " ",
      }),
    ).rejects.toMatchObject({ code: "invalid_request" });
    expect(h.store.read((tx) => ({
      facts: tx.listFacts().length,
      inbox: tx.countInboxItems(),
      plans: tx.listActionPlans().length,
      approvals: tx.countApprovals(),
      deliveries: tx.listDeliveries(100).length,
    }))).toEqual(before);
    expect(h.connector.sendCount).toBe(0);
    expect(h.connector.queryCount).toBe(0);
  });

  it("rejects local, unpaired, and frozen devices without writing", async () => {
    const { h, device, service } = setup();
    expect(() =>
      service.toolsFor(TEST_ACTOR, {
        request_id: "request_private_fact_local",
      })
    ).toThrow(expect.objectContaining({ code: "forbidden" }));

    const before = h.store.read((tx) => tx.listFacts().length);
    const unpairedTool = service.toolsFor(
      pairedDeviceActor(makeDeviceId("device_not_registered")),
      { request_id: "request_private_fact_unpaired" },
    )[0]!;
    await expect(
      unpairedTool.execute("fact-unpaired", {
        kind: "project",
        value: "不应写入的未配对候选",
      }),
    ).rejects.toMatchObject({ code: "device_unpaired" });
    expect(h.store.read((tx) => tx.listFacts().length)).toBe(before);

    const frozenTool = service.toolsFor(device, {
      request_id: "request_private_fact_frozen",
    })[0]!;
    h.store.transaction((tx) => {
      const current = tx.findDevice(device.device_id);
      if (current === undefined) throw new Error("missing paired device");
      tx.updateDevice(
        freezeDevice(current, current.revision, h.clock.now()),
        current.revision,
      );
    });
    await expect(
      frozenTool.execute("fact-frozen", {
        kind: "project",
        value: "不应写入的冻结设备候选",
      }),
    ).rejects.toMatchObject({ code: "device_frozen" });
    expect(h.store.read((tx) => tx.listFacts().length)).toBe(before);
  });
});
