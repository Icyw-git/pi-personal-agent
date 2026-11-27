import { afterEach, describe, expect, it } from "vitest";
import {
  PRIVATE_EMAIL_ACTION_PREPARE_TOOL_NAME,
  PRIVATE_EMAIL_DRAFT_MANAGEMENT_TOOL_NAME,
  PRIVATE_EMAIL_DRAFT_PREPARE_TOOL_NAME,
  PrivateEmailDraftAgentService,
} from "../../src/application/privateEmailDraftAgentService.js";
import { pairedDeviceActor } from "../../src/application/support.js";
import { makeDeviceId } from "../../src/contracts/ids.js";
import type { MobileAgentArtifactRef } from "../../src/contracts/mobile.js";
import { freezeDevice } from "../../src/domain/device.js";
import {
  createHarness,
  TEST_ACTOR,
  TEST_UNLOCK_CODE,
  type Harness,
} from "../support/harness.js";

const RECIPIENT_CANARY = "draft.recipient@example.test";
const SUBJECT_CANARY = "CANARY-PRIVATE-DRAFT-周五提交项目说明";
const BODY_CANARY = "CANARY-PRIVATE-DRAFT-BODY-请查收合成材料。";

describe("private Pi email draft tool", () => {
  let harness: Harness | undefined;

  afterEach(() => {
    harness?.cleanup();
    harness = undefined;
  });

  function setup(): {
    readonly h: Harness;
    readonly device: ReturnType<typeof pairedDeviceActor>;
    readonly service: PrivateEmailDraftAgentService;
  } {
    harness = createHarness({ start: "2026-11-21T04:30:00.000Z" });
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
        node_id: "private-email-draft-phone",
      },
    );
    return {
      h,
      device: pairedDeviceActor(completed.device_id),
      service: new PrivateEmailDraftAgentService({
        drafts: h.actionCenter.drafts,
        actions: h.actionCenter.actions,
        approvals: h.workbench.deviceApprovals,
      }),
    };
  }

  function connectAccount(h: Harness, accountId = "synthetic_private_draft") {
    return h.actionCenter.accounts.connectSynthetic(TEST_ACTOR, {
      account_id: accountId,
      subject: "sender@example.test",
      connector_id: h.connector.connector_id,
    });
  }

  function args() {
    return {
      to: [RECIPIENT_CANARY],
      subject: SUBJECT_CANARY,
      body: BODY_CANARY,
    };
  }

  function managementArgs(
    matchText = SUBJECT_CANARY,
    changes: { readonly subject?: string; readonly body?: string } = {
      subject: "CANARY-PRIVATE-DRAFT-改期提交项目说明",
      body: "CANARY-PRIVATE-DRAFT-BODY-请查收改期后的合成材料。",
    },
  ) {
    return {
      operation: "revise" as const,
      target: { match_text: matchText },
      changes,
    };
  }

  it("binds request attachments to a reusable draft by byte digest", async () => {
    const { h, device, service } = setup();
    connectAccount(h);
    let content = Buffer.from([0x00, 0x83, 0xff]).toString("base64");
    const makeTool = (requestId: string) => service.toolsFor(device, {
      request_id: requestId,
      read_current_email_attachments: (_tx, selections) => {
        expect(selections).toEqual([{ kind: "file", index: 1, name: "合成数据.bin" }]);
        return [{ file_name: "合成数据.bin", content_type: "application/octet-stream", content, content_encoding: "base64" }];
      },
    }).find(({ name }) => name === PRIVATE_EMAIL_DRAFT_PREPARE_TOOL_NAME)!;
    const input = { ...args(), request_attachments: [{ kind: "file", index: 1, name: "合成数据.bin" }] };
    const tool = makeTool("request_private_email_draft_attach");
    await expect(tool.execute("call-1", input)).resolves.not.toContain(content);
    await tool.execute("call-2", input);
    const [draft] = h.store.read((tx) => tx.listEmailDrafts());
    expect(h.store.read((tx) => tx.countEmailDrafts())).toBe(1);
    const [attachment] = draft!.attachments;
    expect(attachment).toMatchObject({ file_name: "合成数据.bin", byte_length: 3, content_encoding: "base64" });
    expect(h.store.read((tx) => tx.getObject(attachment!.content_ref).content)).toBe(content);
    content = Buffer.from([0x00, 0x83, 0xfe]).toString("base64");
    await expect(tool.execute("call-3", input)).rejects.toMatchObject({ code: "request_id_conflict" });
    expect(h.store.read((tx) => tx.countEmailDrafts())).toBe(1);
  });

  it("creates one local private draft and deduplicates the same request", async () => {
    const { h, device, service } = setup();
    connectAccount(h);
    const before = h.store.read((tx) => ({
      drafts: tx.countEmailDrafts(),
      plans: tx.countActionPlans(),
      approvals: tx.countApprovals(),
      deliveries: tx.listDeliveries(100).length,
    }));
    const artifacts: MobileAgentArtifactRef[] = [];
    const tool = service.toolsFor(device, {
      request_id: "request_private_email_draft_1",
      record_artifact: (artifact) => {
        artifacts.push(artifact);
      },
    }).find((candidate) =>
      candidate.name === PRIVATE_EMAIL_DRAFT_PREPARE_TOOL_NAME
    );
    if (tool === undefined) throw new Error("missing private email draft tool");

    const firstOutput = await tool.execute("draft-1", args());
    const secondOutput = await tool.execute("draft-2", args());

    expect(JSON.parse(firstOutput)).toEqual({
      status: "draft_created",
      kind: "email_draft",
      state: "local_draft",
      message: "已创建本地邮件草稿，尚未批准或发送。",
      open_path: "/mobile/agent/page",
      dispatch_calls: 0,
      remote_effects: "none",
    });
    expect(secondOutput).toBe(firstOutput);
    expect(h.store.read((tx) => ({
      drafts: tx.countEmailDrafts(),
      plans: tx.countActionPlans(),
      approvals: tx.countApprovals(),
      deliveries: tx.listDeliveries(100).length,
    }))).toEqual({
      ...before,
      drafts: before.drafts + 1,
    });
    expect(h.connector.sendCount).toBe(0);
    expect(h.connector.queryCount).toBe(0);

    const draft = h.store.read((tx) => tx.listEmailDrafts()[0]);
    if (draft === undefined) throw new Error("missing prepared draft");
    expect(artifacts).toEqual([
      {
        kind: "email_draft",
        object_id: draft.draft_id,
        revision: draft.revision,
      },
      {
        kind: "email_draft",
        object_id: draft.draft_id,
        revision: draft.revision,
      },
    ]);
    expect(draft.visibility).toBe("private");
    expect(draft.attachments).toEqual([]);
    const preview = h.actionCenter.drafts.getPreview(TEST_ACTOR, {
      draft_id: draft.draft_id,
    });
    expect(preview.payload).toMatchObject({
      to: [RECIPIENT_CANARY],
      subject: SUBJECT_CANARY,
      body: BODY_CANARY,
    });

    for (const output of [
      firstOutput,
      secondOutput,
      h.logLines.join("\n"),
    ]) {
      expect(output).not.toContain(RECIPIENT_CANARY);
      expect(output).not.toContain(SUBJECT_CANARY);
      expect(output).not.toContain(BODY_CANARY);
    }
    for (const output of [firstOutput, secondOutput]) {
      expect(output).not.toContain(draft.draft_id);
      expect(output).not.toContain(draft.account_id);
    }
  });

  it("prepares one awaiting-approval email action without approving or sending", async () => {
    const { h, device, service } = setup();
    connectAccount(h);
    const artifacts: MobileAgentArtifactRef[] = [];
    const tool = service.toolsFor(device, {
      request_id: "request_private_email_action_1",
      record_artifact: (artifact) => {
        artifacts.push(artifact);
      },
    }).find((candidate) =>
      candidate.name === PRIVATE_EMAIL_ACTION_PREPARE_TOOL_NAME
    );
    if (tool === undefined) throw new Error("missing private email action tool");

    const firstOutput = await tool.execute("action-1", args());
    const secondOutput = await tool.execute("action-2", args());

    expect(JSON.parse(firstOutput)).toEqual({
      status: "approval_preview_created",
      kind: "email_action",
      state: "awaiting_approval",
      message: "已准备邮件发送预览，尚未批准或发送。",
      open_path: "/mobile/agent/page",
      approval_calls: 0,
      dispatch_calls: 0,
      remote_effects: "none",
    });
    expect(secondOutput).toBe(firstOutput);

    const stored = h.store.read((tx) => ({
      drafts: tx.countEmailDrafts(),
      plans: tx.listActionPlans(),
      draftId: tx.listEmailDrafts()[0]?.draft_id,
      approvals: tx.countApprovals(),
      deliveries: tx.listDeliveries(100).length,
    }));
    expect(stored.drafts).toBe(1);
    expect(stored.plans).toHaveLength(1);
    expect(stored.plans[0]).toMatchObject({
      action_type: "email.send",
      execution_state: "awaiting_approval",
      revision: 1,
      draft_binding: {
        draft_id: stored.draftId,
        draft_revision: 1,
      },
    });
    expect(stored.approvals).toBe(0);
    expect(stored.deliveries).toBe(0);
    expect(h.connector.sendCount).toBe(0);
    expect(h.connector.queryCount).toBe(0);
    expect(artifacts).toEqual([
      {
        kind: "action_preview",
        ledger: "email_action",
        object_id: stored.plans[0]?.plan_id,
        revision: 1,
      },
      {
        kind: "action_preview",
        ledger: "email_action",
        object_id: stored.plans[0]?.plan_id,
        revision: 1,
      },
    ]);

    const draft = h.store.read((tx) => tx.listEmailDrafts()[0]);
    const plan = stored.plans[0];
    if (draft === undefined || plan === undefined) {
      throw new Error("missing prepared email action");
    }
    const preview = h.actionCenter.drafts.getPreview(TEST_ACTOR, {
      draft_id: draft.draft_id,
    });
    expect(preview.payload).toMatchObject({
      to: [RECIPIENT_CANARY],
      subject: SUBJECT_CANARY,
      body: BODY_CANARY,
    });
    expect(
      h.store.read((tx) =>
        h.actionCenter.actions.previewInTransaction(tx, plan)
          .plan.execution_state
      ),
    ).toBe("awaiting_approval");

    for (const output of [firstOutput, secondOutput]) {
      expect(output).not.toContain(RECIPIENT_CANARY);
      expect(output).not.toContain(SUBJECT_CANARY);
      expect(output).not.toContain(BODY_CANARY);
      expect(output).not.toContain(plan.plan_id);
      expect(output).not.toContain(plan.account_id);
    }
    expect(h.logLines.join("\n")).not.toContain(RECIPIENT_CANARY);
    expect(h.logLines.join("\n")).not.toContain(SUBJECT_CANARY);
    expect(h.logLines.join("\n")).not.toContain(BODY_CANARY);
  });

  it("prepares the saved draft revision without copying it or exposing its payload", async () => {
    const { h, device, service } = setup();
    const account = connectAccount(h);
    connectAccount(h, "synthetic_second_draft_account");
    const draft = h.actionCenter.drafts.prepare(TEST_ACTOR, {
      account_id: account.account_id,
      ...args(),
      visibility: "private",
    });
    const artifacts: MobileAgentArtifactRef[] = [];
    const tool = service.toolsFor(device, {
      request_id: "request_private_email_action_from_saved_draft",
      record_artifact: (artifact) => artifacts.push(artifact),
    }).find((candidate) => candidate.name === PRIVATE_EMAIL_ACTION_PREPARE_TOOL_NAME)!;

    const input = { target: { match_text: SUBJECT_CANARY } };
    const first = await tool.execute("saved-draft", input);
    const second = await tool.execute("saved-draft-replay", {
      target: { match_text: BODY_CANARY },
    });
    expect(JSON.parse(first)).toMatchObject({ status: "approval_preview_created" });
    expect(second).toBe(first);
    const missing = await tool.execute("missing-draft", {
      target: { match_text: "missing synthetic draft" },
    });
    expect(JSON.parse(missing)).toMatchObject({ status: "not_found" });
    await expect(tool.execute("override-recipient", {
      ...input,
      to: ["other@example.test"],
    })).rejects.toMatchObject({ code: "invalid_request" });

    const plans = h.store.read((tx) => tx.listActionPlans());
    expect(plans).toHaveLength(1);
    const plan = plans[0]!;
    expect(plan.draft_binding).toEqual({
      draft_id: draft.draft.draft_id,
      draft_revision: draft.draft.revision,
      draft_payload_digest: draft.draft.payload_digest,
    });
    expect(artifacts).toEqual(Array.from({ length: 2 }, () => ({
      kind: "action_preview",
      ledger: "email_action",
      object_id: plan.plan_id,
      revision: plan.revision,
    })));
    expect(h.store.read((tx) => tx.listEmailDrafts())).toEqual([draft.draft]);
    expect(h.store.read((tx) => tx.countApprovals())).toBe(0);
    expect(h.connector.sendCount).toBe(0);
    expect(h.connector.queryCount).toBe(0);
    const nonce = h.store.read((tx) => tx.getObject(plan.approval_nonce_ref).content);
    for (const canary of [
      RECIPIENT_CANARY, SUBJECT_CANARY, BODY_CANARY,
      draft.draft.draft_id, plan.plan_id, nonce,
    ]) expect(first).not.toContain(canary);

    h.actionCenter.drafts.reviseFromDevice(device, {
      draft_id: draft.draft.draft_id,
      expected_revision: draft.draft.revision,
      subject: SUBJECT_CANARY,
      body: "Revised synthetic content",
    });
    await expect(tool.execute("changed-draft-replay", input))
      .rejects.toMatchObject({ code: "request_id_conflict" });
    h.actionCenter.drafts.prepare(TEST_ACTOR, {
      account_id: account.account_id,
      ...args(),
      visibility: "private",
    });
    const ambiguous = await tool.execute("ambiguous-draft", input);
    expect(JSON.parse(ambiguous)).toMatchObject({
      status: "ambiguous",
      match_count: 2,
    });
    expect(h.store.read((tx) => tx.countActionPlans())).toBe(1);
  });

  it("revises one matching draft without approving or sending", async () => {
    const { h, device, service } = setup();
    connectAccount(h);
    const prepare = service.toolsFor(device, {
      request_id: "request_private_email_draft_create_for_revision",
    }).find((candidate) =>
      candidate.name === PRIVATE_EMAIL_DRAFT_PREPARE_TOOL_NAME
    );
    if (prepare === undefined) throw new Error("missing private email draft tool");
    await prepare.execute("draft-before-revision", args());

    const artifacts: MobileAgentArtifactRef[] = [];
    const revise = service.toolsFor(device, {
      request_id: "request_private_email_draft_revision",
      record_artifact: (artifact) => {
        artifacts.push(artifact);
      },
    }).find((candidate) =>
      candidate.name === PRIVATE_EMAIL_DRAFT_MANAGEMENT_TOOL_NAME
    );
    if (revise === undefined) {
      throw new Error("missing private email draft management tool");
    }

    const output = await revise.execute(
      "draft-revision",
      managementArgs(),
    );
    expect(JSON.parse(output)).toEqual({
      status: "draft_revised",
      kind: "email_draft",
      operation: "revise",
      state: "local_draft",
      message: "已更新本地邮件草稿，尚未批准或发送。",
      open_path: "/mobile/agent/page",
      approval_calls: 0,
      dispatch_calls: 0,
      remote_effects: "none",
    });

    const draft = h.store.read((tx) => tx.listEmailDrafts()[0]);
    if (draft === undefined) throw new Error("missing revised draft");
    expect(draft.revision).toBe(2);
    expect(artifacts).toEqual([{
      kind: "email_draft",
      object_id: draft.draft_id,
      revision: 2,
    }]);
    const preview = h.actionCenter.drafts.getPreview(TEST_ACTOR, {
      draft_id: draft.draft_id,
    });
    expect(preview.payload).toMatchObject({
      to: [RECIPIENT_CANARY],
      subject: "CANARY-PRIVATE-DRAFT-改期提交项目说明",
      body: "CANARY-PRIVATE-DRAFT-BODY-请查收改期后的合成材料。",
    });
    expect(h.store.read((tx) => tx.countActionPlans())).toBe(0);
    expect(h.store.read((tx) => tx.countApprovals())).toBe(0);
    expect(h.connector.sendCount).toBe(0);
    expect(h.connector.queryCount).toBe(0);

    const repeated = await revise.execute(
      "draft-revision-same",
      managementArgs("CANARY-PRIVATE-DRAFT-改期提交项目说明", {
        subject: "CANARY-PRIVATE-DRAFT-改期提交项目说明",
        body: "CANARY-PRIVATE-DRAFT-BODY-请查收改期后的合成材料。",
      }),
    );
    expect(JSON.parse(repeated)).toMatchObject({
      status: "already_applied",
      kind: "email_draft",
      operation: "revise",
    });
    expect(
      h.store.read((tx) => tx.findEmailDraft(draft.draft_id)?.revision),
    ).toBe(2);

    for (const result of [output, repeated]) {
      expect(result).not.toContain(RECIPIENT_CANARY);
      expect(result).not.toContain(SUBJECT_CANARY);
      expect(result).not.toContain(BODY_CANARY);
      expect(result).not.toContain(draft.draft_id);
      expect(result).not.toContain(draft.account_id);
    }
    expect(h.logLines.join("\n")).not.toContain(SUBJECT_CANARY);
    expect(h.logLines.join("\n")).not.toContain(BODY_CANARY);
  });

  it("does not revise when the requested draft text is ambiguous or absent", async () => {
    const { h, device, service } = setup();
    connectAccount(h);
    h.actionCenter.drafts.prepareProposedForPairedDevice(
      device,
      args(),
      "request_private_email_draft_match_one",
    );
    h.actionCenter.drafts.prepareProposedForPairedDevice(
      device,
      {
        ...args(),
        body: "CANARY-PRIVATE-DRAFT-BODY-另一份同主题材料。",
      },
      "request_private_email_draft_match_two",
    );
    const before = h.store.read((tx) =>
      tx.listEmailDrafts().map((draft) => ({
        draft_id: draft.draft_id,
        revision: draft.revision,
      }))
    );
    const revise = service.toolsFor(device, {
      request_id: "request_private_email_draft_ambiguous",
    }).find((candidate) =>
      candidate.name === PRIVATE_EMAIL_DRAFT_MANAGEMENT_TOOL_NAME
    );
    if (revise === undefined) {
      throw new Error("missing private email draft management tool");
    }

    const ambiguousOutput = await revise.execute(
      "draft-ambiguous",
      managementArgs(),
    );
    expect(JSON.parse(ambiguousOutput)).toMatchObject({
      status: "ambiguous",
      kind: "email_draft",
      operation: "revise",
      match_count: 2,
    });
    expect(
      h.store.read((tx) =>
        tx.listEmailDrafts().map((draft) => ({
          draft_id: draft.draft_id,
          revision: draft.revision,
        }))
      ),
    ).toEqual(before);

    const missingOutput = await revise.execute(
      "draft-missing",
      managementArgs("不存在的 GATE-03 草稿片段"),
    );
    expect(JSON.parse(missingOutput)).toMatchObject({
      status: "not_found",
      kind: "email_draft",
      operation: "revise",
    });
    expect(
      h.store.read((tx) =>
        tx.listEmailDrafts().map((draft) => draft.revision)
      ),
    ).toEqual([1, 1]);
    expect(h.logLines.join("\n")).not.toContain(SUBJECT_CANARY);
    expect(h.logLines.join("\n")).not.toContain(BODY_CANARY);
    expect(h.connector.sendCount).toBe(0);
    expect(h.connector.queryCount).toBe(0);
  });

  it("requires one active email account and writes nothing when ambiguous", async () => {
    const { h, device, service } = setup();
    const tools = service.toolsFor(device, {
      request_id: "request_private_email_draft_accounts",
    }).filter((candidate) =>
      candidate.name !== PRIVATE_EMAIL_DRAFT_MANAGEMENT_TOOL_NAME
    );

    for (const tool of tools) {
      await expect(
        tool.execute("draft-no-account", args()),
      ).rejects.toMatchObject({ code: "precondition_failed" });
      expect(h.store.read((tx) => tx.countEmailDrafts())).toBe(0);
      expect(h.store.read((tx) => tx.countActionPlans())).toBe(0);
    }

    connectAccount(h, "synthetic_private_draft_one");
    connectAccount(h, "synthetic_private_draft_two");
    for (const tool of tools) {
      await expect(
        tool.execute("draft-two-accounts", args()),
      ).rejects.toMatchObject({ code: "precondition_failed" });
    }
    expect(h.store.read((tx) => tx.countEmailDrafts())).toBe(0);
    expect(h.store.read((tx) => tx.countActionPlans())).toBe(0);
    expect(h.connector.sendCount).toBe(0);
    expect(h.connector.queryCount).toBe(0);
  });

  it("rejects local, unpaired, frozen, and malformed requests without writing", async () => {
    const { h, device, service } = setup();
    connectAccount(h);
    expect(() =>
      service.toolsFor(TEST_ACTOR, {
        request_id: "request_private_email_draft_local",
      })
    ).toThrow(expect.objectContaining({ code: "forbidden" }));

    const unpairedTools = service.toolsFor(
      pairedDeviceActor(makeDeviceId("device_not_registered")),
      { request_id: "request_private_email_draft_unpaired" },
    );
    for (const tool of unpairedTools.filter((candidate) =>
      candidate.name !== PRIVATE_EMAIL_DRAFT_MANAGEMENT_TOOL_NAME
    )) {
      await expect(
        tool.execute("draft-unpaired", args()),
      ).rejects.toMatchObject({ code: "device_unpaired" });
    }
    const unpairedManage = unpairedTools.find((candidate) =>
      candidate.name === PRIVATE_EMAIL_DRAFT_MANAGEMENT_TOOL_NAME
    );
    if (unpairedManage === undefined) {
      throw new Error("missing private email draft management tool");
    }
    await expect(
      unpairedManage.execute("draft-unpaired-manage", managementArgs()),
    ).rejects.toMatchObject({ code: "device_unpaired" });

    const tools = service.toolsFor(device, {
      request_id: "request_private_email_draft_invalid",
    });
    for (const tool of tools.filter((candidate) =>
      candidate.name !== PRIVATE_EMAIL_DRAFT_MANAGEMENT_TOOL_NAME
    )) {
      await expect(
        tool.execute("draft-invalid-recipient", {
          ...args(),
          to: ["not-an-address"],
        }),
      ).rejects.toMatchObject({ code: "invalid_request" });
    }
    const manageTool = tools.find((candidate) =>
      candidate.name === PRIVATE_EMAIL_DRAFT_MANAGEMENT_TOOL_NAME
    );
    if (manageTool === undefined) {
      throw new Error("missing private email draft management tool");
    }
    await expect(
      manageTool.execute("draft-invalid-change", {
        operation: "revise",
        target: { match_text: SUBJECT_CANARY },
        changes: {},
      }),
    ).rejects.toMatchObject({ code: "invalid_request" });
    expect(h.store.read((tx) => tx.countEmailDrafts())).toBe(0);
    expect(h.store.read((tx) => tx.countActionPlans())).toBe(0);

    h.store.transaction((tx) => {
      const current = tx.findDevice(device.device_id);
      if (current === undefined) throw new Error("missing paired device");
      tx.updateDevice(
        freezeDevice(current, current.revision, h.clock.now()),
        current.revision,
      );
    });
    for (const tool of tools.filter((candidate) =>
      candidate.name !== PRIVATE_EMAIL_DRAFT_MANAGEMENT_TOOL_NAME
    )) {
      await expect(
        tool.execute("draft-frozen", args()),
      ).rejects.toMatchObject({ code: "device_frozen" });
    }
    await expect(
      manageTool.execute("draft-frozen-manage", managementArgs()),
    ).rejects.toMatchObject({ code: "device_frozen" });
    expect(h.store.read((tx) => tx.countEmailDrafts())).toBe(0);
    expect(h.store.read((tx) => tx.countActionPlans())).toBe(0);
  });
});
