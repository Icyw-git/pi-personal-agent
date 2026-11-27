import { afterEach, describe, expect, it } from "vitest";
import {
  PRIVATE_COMMITMENT_MANAGEMENT_TOOL_NAME,
  PRIVATE_COMMITMENT_PROPOSAL_TOOL_NAME,
  PrivateCommitmentAgentService,
} from "../../src/application/privateCommitmentAgentService.js";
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

const TITLE_CANARY = "CANARY-PRIVATE-COMMITMENT-周五提交项目报告";
const NEXT_ACTION_CANARY = "CANARY-PRIVATE-COMMITMENT-NEXT-打开提纲";
const PROJECT_CANARY = "CANARY-PRIVATE-COMMITMENT-PROJECT-合成课程";

describe("private Pi commitment proposal tool", () => {
  let harness: Harness | undefined;

  afterEach(() => {
    harness?.cleanup();
    harness = undefined;
  });

  function setup(): {
    readonly h: Harness;
    readonly device: ReturnType<typeof pairedDeviceActor>;
    readonly service: PrivateCommitmentAgentService;
  } {
    harness = createHarness({ start: "2026-11-21T03:30:00.000Z" });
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
        node_id: "private-commitment-phone",
      },
    );
    return {
      h,
      device: pairedDeviceActor(completed.device_id),
      service: new PrivateCommitmentAgentService({
        deps: {
          store: h.store,
          clock: h.clock,
          ids: h.ids,
          logger: h.logger,
          limits: h.limits,
        },
        inbox: h.services.inbox,
        commitments: h.services.commitments,
        approvals: h.workbench.deviceApprovals,
      }),
    };
  }

  function args() {
    return {
      title: TITLE_CANARY,
      kind: "coursework" as const,
      due_at: "2026-11-27T10:00:00.000Z",
      due_timezone: "Asia/Shanghai",
      next_action_text: NEXT_ACTION_CANARY,
      project_name: PROJECT_CANARY,
    };
  }

  it("creates one inferred commitment candidate and deduplicates replay", async () => {
    const { h, device, service } = setup();
    const before = {
      commitments: h.store.read((tx) => tx.listCommitments().length),
      inbox: h.store.read((tx) => tx.countInboxItems()),
      facts: h.store.read((tx) => tx.listFacts().length),
      plans: h.store.read((tx) => tx.listActionPlans().length),
      approvals: h.store.read((tx) => tx.countApprovals()),
      deliveries: h.store.read((tx) => tx.listDeliveries(100).length),
    };
    const artifacts: MobileAgentArtifactRef[] = [];
    const tool = service.toolsFor(device, {
      request_id: "request_private_commitment_1",
      record_artifact: (artifact) => artifacts.push(artifact),
    }).find((candidate) =>
      candidate.name === PRIVATE_COMMITMENT_PROPOSAL_TOOL_NAME
    );
    if (tool === undefined) throw new Error("missing private commitment tool");

    const firstOutput = await tool.execute("commitment-1", args());
    const secondOutput = await tool.execute("commitment-2", args());

    expect(JSON.parse(firstOutput)).toEqual({
      status: "candidate_for_review",
      kind: "commitment",
      commitment_kind: "coursework",
      state: "candidate",
      message: "已整理为待确认事务。",
      open_path: "/mobile/pending",
    });
    expect(secondOutput).toBe(firstOutput);
    expect({
      commitments: h.store.read((tx) => tx.listCommitments().length),
      inbox: h.store.read((tx) => tx.countInboxItems()),
      facts: h.store.read((tx) => tx.listFacts().length),
      plans: h.store.read((tx) => tx.listActionPlans().length),
      approvals: h.store.read((tx) => tx.countApprovals()),
      deliveries: h.store.read((tx) => tx.listDeliveries(100).length),
    }).toEqual({
      ...before,
      commitments: before.commitments + 1,
      inbox: before.inbox + 1,
    });
    expect(h.connector.sendCount).toBe(0);
    expect(h.connector.queryCount).toBe(0);

    const commitment = h.store.read((tx) =>
      tx.listCommitments().find((candidate) =>
        tx.getObject(candidate.title_ref).content === TITLE_CANARY,
      ),
    );
    if (commitment === undefined) throw new Error("missing proposed commitment");
    expect(commitment).toMatchObject({
      kind: "coursework",
      state: "candidate",
      due_at: "2026-11-27T10:00:00.000Z",
      due_timezone: "Asia/Shanghai",
      due_confirmation: "confirmed",
      field_origins: {
        title: "inferred",
        kind: "inferred",
        due: "inferred",
        next_action: "inferred",
        project: "inferred",
      },
    });
    expect(commitment.source_refs[0]).toMatchObject({
      source_kind: "model_inferred",
      source_trust: "inferred",
      object_revision: 1,
    });
    expect(h.store.read((tx) =>
      tx.getObject(commitment.next_action_ref!).content
    )).toBe(NEXT_ACTION_CANARY);
    expect(h.store.read((tx) =>
      tx.getObject(commitment.project_or_course_ref!).content
    )).toBe(PROJECT_CANARY);
    expect(artifacts).toHaveLength(2);
    expect(artifacts).toEqual([
      {
        kind: "commitment",
        object_id: commitment.commitment_id,
        revision: commitment.revision,
      },
      {
        kind: "commitment",
        object_id: commitment.commitment_id,
        revision: commitment.revision,
      },
    ]);
    const inbox = h.store.read((tx) =>
      tx.findInboxItem(commitment.linked_inbox_item_ids[0]!)
    );
    expect(inbox).toMatchObject({
      state: "needs_review",
      source: {
        source_kind: "model_inferred",
        source_trust: "inferred",
      },
    });

    for (const output of [
      firstOutput,
      secondOutput,
      h.logLines.join("\n"),
    ]) {
      expect(output).not.toContain(TITLE_CANARY);
      expect(output).not.toContain(NEXT_ACTION_CANARY);
      expect(output).not.toContain(PROJECT_CANARY);
      expect(output).not.toContain(commitment.commitment_id);
      expect(output).not.toContain(commitment.source_refs[0]!.source_id);
    }
  });

  it("does not reopen or overwrite a commitment confirmed after proposal", async () => {
    const { h, device, service } = setup();
    const tool = service.toolsFor(device, {
      request_id: "request_private_commitment_confirmed",
    })[0]!;

    await tool.execute("commitment-before-confirmation", args());
    const proposed = h.store.read((tx) =>
      tx.listCommitments().find((candidate) =>
        tx.getObject(candidate.title_ref).content === TITLE_CANARY,
      ),
    );
    if (proposed === undefined) throw new Error("missing proposed commitment");
    const confirmed = h.services.commitments.confirm(TEST_ACTOR, {
      commitment_id: proposed.commitment_id,
      expected_revision: proposed.revision,
    });

    const replay = JSON.parse(
      await tool.execute("commitment-after-confirmation", args()),
    ) as Record<string, unknown>;

    expect(replay).toEqual({
      status: "already_recorded",
      kind: "commitment",
      commitment_kind: "coursework",
      state: "confirmed",
      message: "这条事务已经存在，未作修改。",
    });
    expect(h.store.read((tx) => tx.findCommitment(proposed.commitment_id)))
      .toEqual(confirmed);
    expect(h.store.read((tx) => tx.countCommitments())).toBe(1);
    expect(h.store.read((tx) => tx.countInboxItems())).toBe(1);
  });

  it("confirms, updates, and completes one uniquely titled commitment", async () => {
    const { h, device, service } = setup();
    const artifacts: MobileAgentArtifactRef[] = [];
    const tools = service.toolsFor(device, {
      request_id: "request_private_commitment_manage",
      record_artifact: (artifact) => artifacts.push(artifact),
    });
    const proposal = tools.find((tool) =>
      tool.name === PRIVATE_COMMITMENT_PROPOSAL_TOOL_NAME
    )!;
    const manage = tools.find((tool) =>
      tool.name === PRIVATE_COMMITMENT_MANAGEMENT_TOOL_NAME
    )!;

    await proposal.execute("commitment-propose", args());
    const candidate = h.store.read((tx) =>
      tx.listCommitments().find((item) =>
        tx.getObject(item.title_ref).content === TITLE_CANARY,
      ),
    );
    if (candidate === undefined) throw new Error("missing proposed commitment");

    const confirmedOutput = JSON.parse(
      await manage.execute("commitment-confirm", {
        operation: "confirm",
        target: {
          title: TITLE_CANARY,
          due_at: candidate.due_at,
        },
      }),
    ) as Record<string, unknown>;
    expect(confirmedOutput).toMatchObject({
      status: "updated",
      operation: "confirm",
      state: "confirmed",
      message: "事务已确认。",
    });
    const confirmed = h.store.read((tx) =>
      tx.findCommitment(candidate.commitment_id)
    )!;
    expect(confirmed.state).toBe("confirmed");
    const replayOutput = JSON.parse(
      await manage.execute("commitment-confirm-replay", {
        operation: "confirm",
        target: {
          title: TITLE_CANARY,
          due_at: confirmed.due_at,
        },
      }),
    ) as Record<string, unknown>;
    expect(replayOutput).toMatchObject({
      status: "already_applied",
      operation: "confirm",
      state: "confirmed",
      message: "这条事务已经是所需状态，未重复修改。",
    });

    const startedOutput = JSON.parse(
      await manage.execute("commitment-start", {
        operation: "start",
        target: {
          title: TITLE_CANARY,
          due_at: confirmed.due_at,
        },
      }),
    ) as Record<string, unknown>;
    expect(startedOutput).toMatchObject({
      status: "updated",
      operation: "start",
      state: "active",
      message: "事务已开始。",
    });
    const active = h.store.read((tx) =>
      tx.findCommitment(candidate.commitment_id)
    )!;
    const nextDue = "2026-11-28T10:00:00.000Z";
    const updatedOutput = JSON.parse(
      await manage.execute("commitment-update", {
        operation: "update",
        target: {
          title: TITLE_CANARY,
          due_at: active.due_at,
        },
        changes: {
          due_at: nextDue,
          due_timezone: "Asia/Shanghai",
          next_action_text: "修改后的下一动作",
        },
      }),
    ) as Record<string, unknown>;
    expect(updatedOutput).toMatchObject({
      status: "updated",
      operation: "update",
      state: "active",
      message: "事务已更新。",
    });
    const updated = h.store.read((tx) =>
      tx.findCommitment(candidate.commitment_id)
    )!;
    expect(updated).toMatchObject({
      state: "active",
      due_at: nextDue,
      due_timezone: "Asia/Shanghai",
    });
    expect(h.store.read((tx) =>
      tx.getObject(updated.next_action_ref!).content
    )).toBe("修改后的下一动作");

    const completedOutput = JSON.parse(
      await manage.execute("commitment-complete", {
        operation: "complete",
        target: {
          title: TITLE_CANARY,
          due_at: nextDue,
        },
      }),
    ) as Record<string, unknown>;
    expect(completedOutput).toMatchObject({
      status: "updated",
      operation: "complete",
      state: "completed",
      message: "事务已标记完成。",
    });
    const completed = h.store.read((tx) =>
      tx.findCommitment(candidate.commitment_id)
    )!;
    expect(completed).toMatchObject({
      state: "completed",
      completion_evidence: {
        kind: "user_explicit",
      },
    });
    expect(artifacts.map((artifact) => artifact.revision)).toEqual([
      candidate.revision,
      confirmed.revision,
      active.revision,
      updated.revision,
      completed.revision,
    ]);

    const safeOutput = [
      JSON.stringify(confirmedOutput),
      JSON.stringify(startedOutput),
      JSON.stringify(updatedOutput),
      JSON.stringify(completedOutput),
      h.logLines.join("\n"),
    ].join("\n");
    expect(safeOutput).not.toContain(TITLE_CANARY);
    expect(safeOutput).not.toContain(NEXT_ACTION_CANARY);
    expect(safeOutput).not.toContain(completed.commitment_id);
  });

  it("cancels one active commitment without reopening or completing it", async () => {
    const { h, device, service } = setup();
    const artifacts: MobileAgentArtifactRef[] = [];
    const tools = service.toolsFor(device, {
      request_id: "request_private_commitment_cancel",
      record_artifact: (artifact) => artifacts.push(artifact),
    });
    const proposal = tools.find((tool) =>
      tool.name === PRIVATE_COMMITMENT_PROPOSAL_TOOL_NAME
    )!;
    const manage = tools.find((tool) =>
      tool.name === PRIVATE_COMMITMENT_MANAGEMENT_TOOL_NAME
    )!;

    await proposal.execute("commitment-cancel-propose", args());
    const candidate = h.store.read((tx) =>
      tx.listCommitments().find((item) =>
        tx.getObject(item.title_ref).content === TITLE_CANARY,
      ),
    );
    if (candidate === undefined) throw new Error("missing proposed commitment");
    const confirmed = h.services.commitments.confirm(TEST_ACTOR, {
      commitment_id: candidate.commitment_id,
      expected_revision: candidate.revision,
    });
    const active = h.services.commitments.start(TEST_ACTOR, {
      commitment_id: confirmed.commitment_id,
      expected_revision: confirmed.revision,
      explicit_start: true,
    });

    const cancelledOutput = JSON.parse(
      await manage.execute("commitment-cancel", {
        operation: "cancel",
        target: {
          title: TITLE_CANARY,
          due_at: active.due_at,
        },
      }),
    ) as Record<string, unknown>;
    expect(cancelledOutput).toMatchObject({
      status: "updated",
      operation: "cancel",
      state: "cancelled",
      message: "事务已取消。",
    });
    const cancelled = h.store.read((tx) =>
      tx.findCommitment(candidate.commitment_id)
    )!;
    expect(cancelled.state).toBe("cancelled");
    expect(cancelled.completion_evidence).toBeUndefined();
    expect(artifacts.at(-1)).toEqual({
      kind: "commitment",
      object_id: cancelled.commitment_id,
      revision: cancelled.revision,
    });
    expect(JSON.stringify(cancelledOutput)).not.toContain(TITLE_CANARY);
    expect(h.connector.sendCount).toBe(0);
    expect(h.connector.queryCount).toBe(0);
  });

  it("returns safe results and performs no writes for missing or malformed management input", async () => {
    const { h, device, service } = setup();
    const tools = service.toolsFor(device, {
      request_id: "request_private_commitment_management_errors",
    });
    const manage = tools.find((tool) =>
      tool.name === PRIVATE_COMMITMENT_MANAGEMENT_TOOL_NAME
    )!;
    const before = h.store.read((tx) => ({
      commitments: tx.countCommitments(),
      inbox: tx.countInboxItems(),
      plans: tx.listActionPlans().length,
      approvals: tx.countApprovals(),
      deliveries: tx.listDeliveries(100).length,
    }));

    const missing = JSON.parse(
      await manage.execute("commitment-missing", {
        operation: "complete",
        target: { title: "不存在的合成事务" },
      }),
    ) as Record<string, unknown>;
    expect(missing).toEqual({
      status: "not_found",
      kind: "commitment",
      operation: "complete",
      message:
        "没有找到可执行该操作的已保存事务。请先在自然语言回复中确认完整标题和当前状态。",
    });
    await expect(
      manage.execute("commitment-bad-operation", {
        operation: "execute",
        target: { title: TITLE_CANARY },
      }),
    ).rejects.toMatchObject({ code: "invalid_request" });
    await expect(
      manage.execute("commitment-bad-update", {
        operation: "update",
        target: { title: TITLE_CANARY },
        changes: { due_at: "2026-11-29T10:00:00.000Z" },
      }),
    ).rejects.toMatchObject({ code: "invalid_request" });
    await expect(
      manage.execute("commitment-empty-update", {
        operation: "update",
        target: { title: TITLE_CANARY },
        changes: {},
      }),
    ).rejects.toMatchObject({ code: "invalid_request" });
    expect(h.store.read((tx) => ({
      commitments: tx.countCommitments(),
      inbox: tx.countInboxItems(),
      plans: tx.listActionPlans().length,
      approvals: tx.countApprovals(),
      deliveries: tx.listDeliveries(100).length,
    }))).toEqual(before);
    expect(h.connector.sendCount).toBe(0);
    expect(h.connector.queryCount).toBe(0);
  });

  it("rejects ambiguous title matches without mutating either task", async () => {
    const { h, device, service } = setup();
    const tools = service.toolsFor(device, {
      request_id: "request_private_commitment_ambiguous",
    });
    const proposal = tools.find((tool) =>
      tool.name === PRIVATE_COMMITMENT_PROPOSAL_TOOL_NAME
    )!;
    const manage = tools.find((tool) =>
      tool.name === PRIVATE_COMMITMENT_MANAGEMENT_TOOL_NAME
    )!;
    const secondDue = "2026-11-29T10:00:00.000Z";

    await proposal.execute("commitment-first", args());
    await proposal.execute("commitment-second", {
      ...args(),
      due_at: secondDue,
    });
    const matches = h.store.read((tx) =>
      tx.listCommitments().filter((item) =>
        tx.getObject(item.title_ref).content === TITLE_CANARY,
      ),
    );
    expect(matches).toHaveLength(2);
    for (const item of matches) {
      const confirmed = h.services.commitments.confirm(TEST_ACTOR, {
        commitment_id: item.commitment_id,
        expected_revision: item.revision,
      });
      h.services.commitments.start(TEST_ACTOR, {
        commitment_id: confirmed.commitment_id,
        expected_revision: confirmed.revision,
        explicit_start: true,
      });
    }

    const before = h.store.read((tx) =>
      tx.listCommitments().map(({ commitment_id, state, revision }) => ({
        commitment_id,
        state,
        revision,
      }))
    );
    const ambiguous = JSON.parse(
      await manage.execute("commitment-ambiguous", {
        operation: "complete",
        target: { title: TITLE_CANARY },
      }),
    ) as Record<string, unknown>;
    expect(ambiguous).toEqual({
      status: "ambiguous",
      kind: "commitment",
      operation: "complete",
      match_count: 2,
      message: "有多个事务使用相同标题。请让用户指定截止时间以区分目标。",
    });
    expect(h.store.read((tx) =>
      tx.listCommitments().map(({ commitment_id, state, revision }) => ({
        commitment_id,
        state,
        revision,
      }))
    )).toEqual(before);

    const completed = JSON.parse(
      await manage.execute("commitment-disambiguated", {
        operation: "complete",
        target: {
          title: TITLE_CANARY,
          due_at: args().due_at,
        },
      }),
    ) as Record<string, unknown>;
    expect(completed).toMatchObject({
      status: "updated",
      operation: "complete",
      state: "completed",
    });
    expect(h.store.read((tx) =>
      tx.listCommitments().filter((item) =>
        tx.getObject(item.title_ref).content === TITLE_CANARY,
      ).map(({ due_at, state }) => ({ due_at, state }))
    )).toEqual([
      { due_at: args().due_at, state: "completed" },
      { due_at: secondDue, state: "active" },
    ]);
  });

  it("rejects local, unpaired, frozen, and malformed device proposals", async () => {
    const { h, device, service } = setup();
    expect(() =>
      service.toolsFor(TEST_ACTOR, {
        request_id: "request_private_commitment_local",
      })
    ).toThrow(expect.objectContaining({ code: "forbidden" }));

    const before = h.store.read((tx) => ({
      commitments: tx.countCommitments(),
      inbox: tx.countInboxItems(),
    }));
    const unpairedTool = service.toolsFor(
      pairedDeviceActor(makeDeviceId("device_not_registered")),
      { request_id: "request_private_commitment_unpaired" },
    )[0]!;
    await expect(
      unpairedTool.execute("commitment-unpaired", args()),
    ).rejects.toMatchObject({ code: "device_unpaired" });
    expect(h.store.read((tx) => ({
      commitments: tx.countCommitments(),
      inbox: tx.countInboxItems(),
    }))).toEqual(before);

    const tool = service.toolsFor(device, {
      request_id: "request_private_commitment_invalid",
    })[0]!;
    await expect(
      tool.execute("commitment-invalid-timezone", {
        ...args(),
        due_timezone: undefined,
      }),
    ).rejects.toMatchObject({ code: "invalid_request" });
    await expect(
      tool.execute("commitment-invalid-title", {
        ...args(),
        title: "第一行\n第二行",
      }),
    ).rejects.toMatchObject({ code: "invalid_request" });
    await expect(
      tool.execute("commitment-invalid-zone", {
        ...args(),
        due_timezone: "Pacific/Nowhere",
      }),
    ).rejects.toMatchObject({ code: "invalid_request" });
    expect(h.store.read((tx) => ({
      commitments: tx.countCommitments(),
      inbox: tx.countInboxItems(),
    }))).toEqual(before);

    h.store.transaction((tx) => {
      const current = tx.findDevice(device.device_id);
      if (current === undefined) throw new Error("missing paired device");
      tx.updateDevice(
        freezeDevice(current, current.revision, h.clock.now()),
        current.revision,
      );
    });
    await expect(
      tool.execute("commitment-frozen", args()),
    ).rejects.toMatchObject({ code: "device_frozen" });
    expect(h.store.read((tx) => ({
      commitments: tx.countCommitments(),
      inbox: tx.countInboxItems(),
    }))).toEqual(before);
  });
});
