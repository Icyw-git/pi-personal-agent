import { afterEach, describe, expect, it } from "vitest";
import {
  PRIVATE_INBOX_CAPTURE_TOOL_NAME,
  PRIVATE_INBOX_MANAGEMENT_TOOL_NAME,
  PrivateInboxAgentService,
} from "../../src/application/privateInboxAgentService.js";
import { pairedDeviceActor } from "../../src/application/support.js";
import { freezeDevice } from "../../src/domain/device.js";
import { makeDeviceId } from "../../src/contracts/ids.js";
import type { MobileAgentArtifactRef } from "../../src/contracts/mobile.js";
import {
  createHarness,
  TEST_ACTOR,
  TEST_UNLOCK_CODE,
  type Harness,
} from "../support/harness.js";

const CONTENT_CANARY = "GATE03-PRIVATE-INBOX-CANARY";
const MANAGED_CONTENT = [
  "GATE03-PRIVATE-INBOX-MANAGED",
  "kind: coursework",
  "due: 2026-11-27 09:00",
  "timezone: Asia/Shanghai",
  "next: 打开合成报告",
].join("\n");

describe("private Pi inbox capture tool", () => {
  let harness: Harness | undefined;

  afterEach(() => {
    harness?.cleanup();
    harness = undefined;
  });

  function setup(): {
    readonly h: Harness;
    readonly device: ReturnType<typeof pairedDeviceActor>;
    readonly service: PrivateInboxAgentService;
  } {
    harness = createHarness({ start: "2026-11-21T00:00:00.000Z" });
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
        node_id: "private-inbox-phone",
      },
    );
    return {
      h,
      device: pairedDeviceActor(completed.device_id),
      service: new PrivateInboxAgentService({
        deps: h.deps,
        inbox: h.services.inbox,
        approvals: h.workbench.deviceApprovals,
      }),
    };
  }

  it("creates one inferred inbox item and deduplicates a repeated tool call", async () => {
    const { h, device, service } = setup();
    const before = {
      inbox: h.store.read((tx) => tx.countInboxItems()),
      plans: h.store.read((tx) => tx.listActionPlans().length),
      approvals: h.store.read((tx) => tx.countApprovals()),
      deliveries: h.store.read((tx) => tx.listDeliveries(100).length),
    };
    const artifacts: MobileAgentArtifactRef[] = [];
    const tool = service.toolsFor(device, {
      request_id: "request_private_inbox_1",
      record_artifact: (artifact) => {
        artifacts.push(artifact);
      },
    }).find((candidate) => candidate.name === PRIVATE_INBOX_CAPTURE_TOOL_NAME);
    if (tool === undefined) throw new Error("missing private inbox tool");

    const firstOutput = await tool.execute("capture-1", {
      content: `  ${CONTENT_CANARY}\n周五前整理合成项目材料。  `,
    });
    const secondOutput = await tool.execute("capture-2", {
      content: `${CONTENT_CANARY}\n周五前整理合成项目材料。`,
    });

    expect(JSON.parse(firstOutput)).toEqual({
      status: "saved_for_review",
      kind: "inbox_item",
      state: "received",
      message: "已放入私密待确认事项。",
      open_path: "/mobile/pending",
    });
    expect(secondOutput).toBe(firstOutput);
    expect({
      inbox: h.store.read((tx) => tx.countInboxItems()),
      plans: h.store.read((tx) => tx.listActionPlans().length),
      approvals: h.store.read((tx) => tx.countApprovals()),
      deliveries: h.store.read((tx) => tx.listDeliveries(100).length),
    }).toEqual({
      ...before,
      inbox: before.inbox + 1,
    });
    expect(h.connector.sendCount).toBe(0);
    expect(h.connector.queryCount).toBe(0);

    const item = h.store.read((tx) =>
      tx.listInboxItems().find((candidate) =>
        tx.getObject(candidate.content_ref).content.includes(CONTENT_CANARY),
      ),
    );
    if (item === undefined) throw new Error("missing captured inbox item");
    expect(artifacts).toEqual([
      {
        kind: "inbox_item",
        object_id: item.inbox_item_id,
        revision: item.revision,
      },
      {
        kind: "inbox_item",
        object_id: item.inbox_item_id,
        revision: item.revision,
      },
    ]);
    expect(item).toMatchObject({
      state: "received",
      source_trust: "inferred",
      source: {
        source_kind: "model_inferred",
        source_trust: "inferred",
      },
      purposes: ["capture", "triage"],
    });
    expect(h.store.read((tx) => tx.getObject(item.content_ref).content)).toBe(
      `${CONTENT_CANARY}\n周五前整理合成项目材料。`,
    );

    for (const output of [firstOutput, secondOutput, h.logLines.join("\n")]) {
      expect(output).not.toContain(CONTENT_CANARY);
      expect(output).not.toContain(item.inbox_item_id);
    }
  });

  it("rejects local, unpaired, and frozen devices without writing", async () => {
    const { h, device, service } = setup();
    expect(() =>
      service.toolsFor(TEST_ACTOR, {
        request_id: "request_private_inbox_local",
      })
    ).toThrow(expect.objectContaining({ code: "forbidden" }));

    const before = h.store.read((tx) => tx.countInboxItems());
    const unpairedTool = service.toolsFor(
      pairedDeviceActor(makeDeviceId("device_not_registered")),
      { request_id: "request_private_inbox_unpaired" },
    )[0]!;
    await expect(
      unpairedTool.execute("capture-unpaired", {
        content: "不应写入的未配对内容",
      }),
    ).rejects.toMatchObject({ code: "device_unpaired" });
    expect(h.store.read((tx) => tx.countInboxItems())).toBe(before);

    const frozenTool = service.toolsFor(device, {
      request_id: "request_private_inbox_frozen",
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
      frozenTool.execute("capture-frozen", {
        content: "不应写入的冻结设备内容",
      }),
    ).rejects.toMatchObject({ code: "device_frozen" });
    expect(h.store.read((tx) => tx.countInboxItems())).toBe(before);
  });

  it("triages one uniquely matched item and links the candidate to the request", async () => {
    const { h, device, service } = setup();
    const captured = h.services.inbox.capturePrivate(TEST_ACTOR, {
      request_id: "private-inbox-managed-triage",
      content: MANAGED_CONTENT,
    });
    const artifacts: MobileAgentArtifactRef[] = [];
    const tool = service.toolsFor(device, {
      request_id: "request_private_inbox_manage_triage",
      record_artifact: (artifact) => {
        artifacts.push(artifact);
      },
    }).find((candidate) =>
      candidate.name === PRIVATE_INBOX_MANAGEMENT_TOOL_NAME
    );
    if (tool === undefined) throw new Error("missing private inbox management tool");

    const input = {
      operation: "triage" as const,
      target: {
        match_text: "GATE03-PRIVATE-INBOX-MANAGED",
      },
    };
    const firstOutput = await tool.execute("triage-1", input);
    const secondOutput = await tool.execute("triage-2", input);

    expect(JSON.parse(firstOutput)).toEqual({
      status: "updated",
      kind: "inbox_item",
      operation: "triage",
      state: "needs_review",
      message: "待整理事项已处理。",
    });
    expect(JSON.parse(secondOutput)).toEqual({
      status: "already_applied",
      kind: "inbox_item",
      operation: "triage",
      state: "needs_review",
      message: "这条待整理事项已经是所需状态，未重复修改。",
    });

    const stored = h.store.read((tx) => tx.findInboxItem(captured.inbox_item_id));
    if (stored === undefined) throw new Error("missing managed inbox item");
    expect(stored.state).toBe("needs_review");
    const candidateId = stored.linked_commitment_ids[0];
    if (candidateId === undefined) throw new Error("missing commitment candidate");
    const candidate = h.store.read((tx) => tx.findCommitment(candidateId));
    if (candidate === undefined) throw new Error("missing stored candidate");
    expect(candidate.state).toBe("candidate");
    expect(artifacts).toEqual([{
      kind: "commitment",
      object_id: candidate.commitment_id,
      revision: candidate.revision,
    }]);
    expect(h.connector.sendCount).toBe(0);
    expect(h.connector.queryCount).toBe(0);
    for (const output of [firstOutput, secondOutput, h.logLines.join("\n")]) {
      expect(output).not.toContain("GATE03-PRIVATE-INBOX-MANAGED");
      expect(output).not.toContain(captured.inbox_item_id);
      expect(output).not.toContain(candidate.commitment_id);
    }
  });

  it("dismisses a fresh item without creating a task candidate", async () => {
    const { h, device, service } = setup();
    const captured = h.services.inbox.capturePrivate(TEST_ACTOR, {
      request_id: "private-inbox-managed-dismiss",
      content: `${MANAGED_CONTENT}\nGATE03-PRIVATE-INBOX-DISMISS`,
    });
    const before = {
      commitments: h.store.read((tx) => tx.listCommitments().length),
      plans: h.store.read((tx) => tx.listActionPlans().length),
      approvals: h.store.read((tx) => tx.countApprovals()),
    };
    const artifacts: MobileAgentArtifactRef[] = [];
    const tool = service.toolsFor(device, {
      request_id: "request_private_inbox_manage_dismiss",
      record_artifact: (artifact) => artifacts.push(artifact),
    }).find((candidate) =>
      candidate.name === PRIVATE_INBOX_MANAGEMENT_TOOL_NAME
    );
    if (tool === undefined) throw new Error("missing private inbox management tool");

    const output = await tool.execute("dismiss-1", {
      operation: "dismiss",
      target: {
        match_text: "GATE03-PRIVATE-INBOX-DISMISS",
        updated_at: captured.updated_at,
      },
    });

    expect(JSON.parse(output)).toEqual({
      status: "updated",
      kind: "inbox_item",
      operation: "dismiss",
      state: "dismissed",
      message: "待整理事项已忽略。",
    });
    const stored = h.store.read((tx) => tx.findInboxItem(captured.inbox_item_id));
    if (stored === undefined) throw new Error("missing dismissed inbox item");
    expect(stored).toMatchObject({
      state: "dismissed",
      linked_commitment_ids: [],
    });
    expect({
      commitments: h.store.read((tx) => tx.listCommitments().length),
      plans: h.store.read((tx) => tx.listActionPlans().length),
      approvals: h.store.read((tx) => tx.countApprovals()),
    }).toEqual(before);
    expect(artifacts).toEqual([{
      kind: "inbox_item",
      object_id: captured.inbox_item_id,
      revision: stored.revision,
    }]);
    expect(output).not.toContain("GATE03-PRIVATE-INBOX-DISMISS");
    expect(h.connector.sendCount).toBe(0);
    expect(h.connector.queryCount).toBe(0);
  });

  it("defers one item and makes repeated deferral idempotent", async () => {
    const { h, device, service } = setup();
    const captured = h.services.inbox.capturePrivate(TEST_ACTOR, {
      request_id: "private-inbox-managed-defer",
      content: `${MANAGED_CONTENT}\nGATE03-PRIVATE-INBOX-DEFER`,
    });
    const tool = service.toolsFor(device, {
      request_id: "request_private_inbox_manage_defer",
    }).find((candidate) =>
      candidate.name === PRIVATE_INBOX_MANAGEMENT_TOOL_NAME
    );
    if (tool === undefined) throw new Error("missing private inbox management tool");
    const input = {
      operation: "defer" as const,
      target: {
        match_text: "GATE03-PRIVATE-INBOX-DEFER",
        updated_at: captured.updated_at,
      },
    };

    expect(JSON.parse(await tool.execute("defer-1", input))).toMatchObject({
      status: "updated",
      operation: "defer",
      state: "deferred",
    });
    const deferred = h.store.read((tx) =>
      tx.findInboxItem(captured.inbox_item_id)
    );
    expect(JSON.parse(await tool.execute("defer-2", {
      operation: "defer",
      target: {
        match_text: "GATE03-PRIVATE-INBOX-DEFER",
        updated_at: deferred?.updated_at,
      },
    }))).toMatchObject({
      status: "already_applied",
      operation: "defer",
      state: "deferred",
    });
    expect(h.store.read((tx) =>
      tx.findInboxItem(captured.inbox_item_id)?.revision
    )).toBe(deferred?.revision);
  });

  it("archives only a source already accepted by the Inbox state machine", async () => {
    const { h, device, service } = setup();
    const captured = h.services.inbox.capturePrivate(TEST_ACTOR, {
      request_id: "private-inbox-managed-archive",
      content: `${MANAGED_CONTENT}\nGATE03-PRIVATE-INBOX-ARCHIVE`,
    });
    const triaged = h.services.inbox.triage(TEST_ACTOR, {
      inbox_item_id: captured.inbox_item_id,
      expected_revision: captured.revision,
    });
    const accepted = h.services.inbox.accept(TEST_ACTOR, {
      inbox_item_id: triaged.inbox_item.inbox_item_id,
      expected_revision: triaged.inbox_item.revision,
    });
    const tool = service.toolsFor(device, {
      request_id: "request_private_inbox_manage_archive",
    }).find((candidate) =>
      candidate.name === PRIVATE_INBOX_MANAGEMENT_TOOL_NAME
    );
    if (tool === undefined) throw new Error("missing private inbox management tool");

    expect(JSON.parse(await tool.execute("archive-1", {
      operation: "archive",
      target: {
        match_text: "GATE03-PRIVATE-INBOX-ARCHIVE",
        updated_at: accepted.updated_at,
      },
    }))).toEqual({
      status: "updated",
      kind: "inbox_item",
      operation: "archive",
      state: "archived",
      message: "待整理事项已归档。",
    });
    expect(h.store.read((tx) =>
      tx.findInboxItem(captured.inbox_item_id)?.state
    )).toBe("archived");
  });

  it("returns ambiguity without changing either matching item", async () => {
    const { h, device, service } = setup();
    const first = h.services.inbox.capturePrivate(TEST_ACTOR, {
      request_id: "private-inbox-managed-ambiguous-1",
      content: "GATE03-PRIVATE-INBOX-AMBIGUOUS 第一条合成事项",
    });
    const second = h.services.inbox.capturePrivate(TEST_ACTOR, {
      request_id: "private-inbox-managed-ambiguous-2",
      content: "GATE03-PRIVATE-INBOX-AMBIGUOUS 第二条合成事项",
    });
    const tool = service.toolsFor(device, {
      request_id: "request_private_inbox_manage_ambiguous",
    }).find((candidate) =>
      candidate.name === PRIVATE_INBOX_MANAGEMENT_TOOL_NAME
    );
    if (tool === undefined) throw new Error("missing private inbox management tool");

    const output = await tool.execute("ambiguous", {
      operation: "dismiss",
      target: { match_text: "GATE03-PRIVATE-INBOX-AMBIGUOUS" },
    });

    expect(JSON.parse(output)).toEqual({
      status: "ambiguous",
      kind: "inbox_item",
      operation: "dismiss",
      match_count: 2,
      message:
        "有多条待整理来源匹配。请让用户提供更具体的内容，或用时间区分目标。",
    });
    expect(h.store.read((tx) => [
      tx.findInboxItem(first.inbox_item_id)?.state,
      tx.findInboxItem(second.inbox_item_id)?.state,
    ])).toEqual(["received", "received"]);
    expect(output).not.toContain("第一条合成事项");
    expect(output).not.toContain("第二条合成事项");
  });
});
