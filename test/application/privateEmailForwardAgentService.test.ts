import { afterEach, describe, expect, it, vi } from "vitest";
import { PrivateEmailForwardAgentService } from "../../src/application/privateEmailForwardAgentService.js";
import { renderEmailContent } from "../../src/application/emailReadService.js";
import { pairedDeviceActor } from "../../src/application/support.js";
import type { MobileAgentArtifactRef } from "../../src/contracts/mobile.js";
import type { EmailReadMessage } from "../../src/ports/emailReadConnector.js";
import {
  createHarness,
  TEST_ACTOR,
  TEST_UNLOCK_CODE,
  type Harness,
} from "../support/harness.js";
import { FakeEmailAttachmentReader } from "../support/fakeEmailAttachmentReader.js";

const SENDER = "forward.sender@example.test";
const SUBJECT = "GATE03-FORWARD: project handoff";
const SOURCE_BODY = "GATE03-FORWARD-SOURCE: synthetic source body.";
const RFC_MESSAGE_ID = "<gate03-forward-source@example.test>";
const THREAD_ID = "gate03-forward-thread";
const RECIPIENT = "forward.recipient@example.test";
const CC = "forward.cc@example.test";
const BCC = "forward.bcc@example.test";
const NOTE = "GATE03-FORWARD-NOTE: please review the forwarded details.";

describe("private Pi email forward tool", () => {
  let harness: Harness | undefined;

  afterEach(() => {
    harness?.cleanup();
    harness = undefined;
  });

  function setup(sourceAttachmentReader?: FakeEmailAttachmentReader) {
    harness = createHarness({
      start: "2026-11-24T06:00:00.000Z",
      ...(sourceAttachmentReader === undefined
        ? {}
        : { sourceAttachmentReader }),
    });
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
        node_id: "private-email-forward-phone",
      },
    );
    h.actionCenter.accounts.connectSynthetic(TEST_ACTOR, {
      account_id: "synthetic_private_forward",
      subject: "forward-owner@example.test",
      connector_id: h.connector.connector_id,
    });
    return {
      h,
      completion: completed,
      device: pairedDeviceActor(completed.device_id),
      service: new PrivateEmailForwardAgentService({
        drafts: h.actionCenter.drafts,
        actions: h.actionCenter.actions,
        approvals: h.workbench.deviceApprovals,
      }),
    };
  }

  function source(
    overrides: Partial<EmailReadMessage> = {},
  ): EmailReadMessage {
    return {
      remote_message_id: "remote-forward-source-1",
      thread_id: THREAD_ID,
      rfc_message_id: RFC_MESSAGE_ID,
      to: [
        "forward-owner@example.test",
        "team@example.test",
      ],
      cc: ["manager@example.test"],
      observed_at: "2026-11-24T05:50:00.000Z",
      subject: SUBJECT,
      from: `Synthetic Sender <${SENDER}>`,
      text_plain: SOURCE_BODY,
      html_only: false,
      body_not_inlined: false,
      attachments: [{
        file_name: "synthetic-report.pdf",
        content_type: "application/pdf",
        size_bytes: 1024,
      }],
      ...overrides,
    };
  }

  function capture(
    h: Harness,
    requestId: string,
    message: EmailReadMessage,
  ): void {
    h.services.inbox.captureExternal(TEST_ACTOR, {
      request_id: requestId,
      content: renderEmailContent(message),
      account_id: "synthetic_private_forward",
      source_kind: "email",
      source_id: message.remote_message_id,
      content_revision: 1,
      observed_at: message.observed_at,
    });
  }

  function tool(
    service: PrivateEmailForwardAgentService,
    device: ReturnType<typeof pairedDeviceActor>,
    requestId: string,
    artifacts: MobileAgentArtifactRef[] = [],
  ) {
    return service.toolsFor(device, {
      request_id: requestId,
      record_artifact: (artifact) => artifacts.push(artifact),
    })[0]!;
  }

  it("prepares one text-only forward for explicit recipients and sends only after approval", async () => {
    const { h, completion, device, service } = setup();
    capture(h, "capture-forward-source", source());
    const artifacts: MobileAgentArtifactRef[] = [];
    const prepare = tool(
      service,
      device,
      "request-private-email-forward",
      artifacts,
    );

    const first = await prepare.execute("forward-1", {
      target: { match_text: "project handoff" },
      to: [RECIPIENT],
      cc: [CC],
      bcc: [BCC],
      note: NOTE,
    });
    const second = await prepare.execute("forward-2", {
      target: { match_text: SOURCE_BODY },
      to: [RECIPIENT],
      cc: [CC],
      bcc: [BCC],
      note: NOTE,
    });

    expect(JSON.parse(first)).toEqual({
      status: "forward_preview_created",
      kind: "email_forward",
      state: "awaiting_approval",
      attachment_count: 0,
      message: "已准备邮件转发预览，原文已引用，尚未批准或发送。",
      open_path: "/mobile/agent/page",
      approval_calls: 0,
      dispatch_calls: 0,
      remote_effects: "none",
    });
    expect(second).toBe(first);

    const stored = h.store.read((tx) => ({
      drafts: tx.listEmailDrafts(),
      plans: tx.listActionPlans(),
    }));
    expect(stored.drafts).toHaveLength(1);
    expect(stored.plans).toHaveLength(1);
    const draft = stored.drafts[0]!;
    const plan = stored.plans[0]!;
    expect(draft.target).toEqual({ kind: "email" });
    expect(plan.target).toEqual({ kind: "email" });
    const preview = h.actionCenter.drafts.getPreview(TEST_ACTOR, {
      draft_id: draft.draft_id,
    }).payload;
    expect(preview).toMatchObject({
      to: [RECIPIENT],
      cc: [CC],
      bcc: [BCC],
      subject: `Fwd: ${SUBJECT}`,
    });
    expect(preview.body).toContain(NOTE);
    expect(preview.body).toContain("---------- 转发邮件 ----------");
    expect(preview.body).toContain(`From: Synthetic Sender <${SENDER}>`);
    expect(preview.body).toContain(`Date: ${source().observed_at}`);
    expect(preview.body).toContain(SOURCE_BODY);
    expect(preview.body).toContain(
      "原始附件未随本次转发：synthetic-report.pdf",
    );
    expect(artifacts).toEqual(Array.from({ length: 2 }, () => ({
      kind: "action_preview",
      ledger: "email_action",
      object_id: plan.plan_id,
      revision: plan.revision,
    })));
    expect(h.store.read((tx) => tx.countApprovals())).toBe(0);
    expect(h.connector.sendCount).toBe(0);
    expect(h.connector.queryCount).toBe(0);
    for (const canary of [
      SENDER,
      SUBJECT,
      SOURCE_BODY,
      RFC_MESSAGE_ID,
      RECIPIENT,
      CC,
      BCC,
      NOTE,
      draft.draft_id,
      plan.plan_id,
    ]) {
      expect(first).not.toContain(canary);
    }
    expect(h.logLines.join("\n")).not.toContain(NOTE);

    const challenge = h.workbench.deviceApprovals.requestApprovalChallenge(
      device,
      { plan_id: plan.plan_id },
    );
    const credential = h.authenticator.registerDevice(
      completion.device_id,
      completion.node_id,
      h.clock.now(),
    );
    const approval = h.workbench.deviceApprovals.approveAction(device, {
      challenge_id: challenge.challenge_id,
      expected_revision: challenge.plan_revision,
      ...h.authenticator.signAssertion(
        credential,
        challenge.challenge_digest,
      ),
    });
    const approved = h.store.read((tx) =>
      tx.findActionPlan(plan.plan_id),
    )!;
    const nonce = h.store.read((tx) =>
      tx.getObject(plan.approval_nonce_ref).content,
    );
    const outcome = await h.actionCenter.actions.dispatch(device, {
      plan_id: plan.plan_id,
      expected_revision: approved.revision,
      approval_id: approval.approval_id,
      nonce,
    });
    expect(outcome.receipt.execution_state).toBe("succeeded");
    expect(h.connector.sendCount).toBe(1);
    expect(h.connector.sent[0]).toMatchObject({
      to: [RECIPIENT],
      cc: [CC],
      bcc: [BCC],
      subject: `Fwd: ${SUBJECT}`,
      attachments: [],
    });
    expect(h.connector.sent[0]?.thread_id).toBeUndefined();
    expect(h.connector.sent[0]?.in_reply_to).toBeUndefined();
    expect(h.connector.sent[0]?.body).toContain(SOURCE_BODY);
  });

  it("writes nothing when the source is absent or ambiguous", async () => {
    const { h, device, service } = setup();
    const prepare = tool(
      service,
      device,
      "request-private-email-forward-negative",
    );

    const missing = await prepare.execute("forward-missing", {
      target: { match_text: "not present" },
      to: [RECIPIENT],
    });
    expect(JSON.parse(missing)).toMatchObject({ status: "not_found" });
    expect(h.store.read((tx) => tx.countActionPlans())).toBe(0);

    capture(h, "capture-forward-one", source());
    capture(h, "capture-forward-two", source({
      remote_message_id: "remote-forward-source-2",
      rfc_message_id: "<gate03-forward-source-2@example.test>",
    }));
    const ambiguous = await prepare.execute("forward-ambiguous", {
      target: { match_text: "project handoff" },
      to: [RECIPIENT],
    });
    expect(JSON.parse(ambiguous)).toMatchObject({
      status: "ambiguous",
      match_count: 2,
    });
    expect(h.store.read((tx) => tx.countEmailDrafts())).toBe(0);
    expect(h.store.read((tx) => tx.countActionPlans())).toBe(0);
    expect(h.connector.sendCount).toBe(0);
  });

  it("validates the selection before reading and forwards only the requested bytes", async () => {
    const reader = new FakeEmailAttachmentReader();
    const bytes = new Uint8Array([137, 80, 78, 71, 0, 255, 13, 10]);
    const sourceMessage = source({
      attachments: [{
        file_name: "internal-not-for-forward.txt",
        content_type: "text/plain",
        size_bytes: 18,
        source_ref: "unselected-part",
      }, {
        file_name: "synthetic-forward.bin",
        content_type: "application/octet-stream",
        size_bytes: bytes.length,
        source_ref: "attachment-part",
      }],
    });
    reader.set({
      account_id: "synthetic_private_forward",
      remote_message_id: sourceMessage.remote_message_id,
      source_ref: "attachment-part",
    }, bytes);
    const { h, completion, device, service } = setup(reader);
    capture(h, "capture-forward-binary-attachment", sourceMessage);

    const prepare = tool(
      service,
      device,
      "request-private-email-forward-binary-attachment",
    );
    const target = {
      target: { match_text: SUBJECT },
      to: [RECIPIENT],
      note: NOTE,
    };
    const mismatch = await prepare.execute("wrong-pair", {
      ...target,
      source_attachments: [
        { index: 1, name: "internal-not-for-forward.txt" },
        { index: 2, name: "renamed-part.bin" },
      ],
    });
    expect(JSON.parse(mismatch)).toMatchObject({ status: "source_attachment_selection_mismatch" });
    expect(reader.calls).toHaveLength(0);
    expect(h.store.read((tx) => tx.listActionPlans())).toEqual([]);
    await expect(prepare.execute("conflicting-selection", {
      ...target,
      include_source_attachments: true,
      source_attachments: [{ index: 2, name: "synthetic-forward.bin" }],
    })).rejects.toMatchObject({ code: "invalid_request" });

    const output = await prepare.execute("forward-binary-attachment", {
      ...target,
      source_attachments: [{ index: 2, name: "synthetic-forward.bin" }],
    });

    expect(JSON.parse(output)).toMatchObject({
      status: "forward_preview_created",
      attachment_count: 1,
    });
    expect(reader.calls).toHaveLength(1);
    expect(reader.calls[0]?.source_ref).toBe("attachment-part");
    const { draft, plan } = h.store.read((tx) => ({
      draft: tx.listEmailDrafts()[0]!,
      plan: tx.listActionPlans()[0]!,
    }));
    expect(draft.attachments[0]).toMatchObject({
      file_name: "synthetic-forward.bin",
      content_type: "application/octet-stream",
      byte_length: bytes.length,
      content_encoding: "base64",
    });
    const body = h.actionCenter.drafts.getPreview(TEST_ACTOR, {
      draft_id: draft.draft_id,
    }).payload.body;
    expect(body).toContain("本次转发仅附上选中的原始附件");
    expect(body).not.toContain("internal-not-for-forward.txt");

    const challenge = h.workbench.deviceApprovals.requestApprovalChallenge(
      device,
      { plan_id: plan.plan_id },
    );
    const credential = h.authenticator.registerDevice(
      completion.device_id,
      completion.node_id,
      h.clock.now(),
    );
    const approval = h.workbench.deviceApprovals.approveAction(device, {
      challenge_id: challenge.challenge_id,
      expected_revision: challenge.plan_revision,
      ...h.authenticator.signAssertion(
        credential,
        challenge.challenge_digest,
      ),
    });
    const approved = h.store.read((tx) => tx.findActionPlan(plan.plan_id))!;
    const outcome = await h.actionCenter.actions.dispatch(device, {
      plan_id: plan.plan_id,
      expected_revision: approved.revision,
      approval_id: approval.approval_id,
      nonce: h.store.read((tx) => tx.getObject(plan.approval_nonce_ref).content),
    });

    expect(outcome.receipt.execution_state).toBe("succeeded");
    expect(h.connector.sendCount).toBe(1);
    expect(h.connector.sent[0]!.attachments).toHaveLength(1);
    const sent = h.connector.sent[0]!.attachments[0]!;
    expect(sent.content_encoding).toBe("base64");
    expect(Buffer.from(sent.content, "base64")).toEqual(Buffer.from(bytes));
  });

  it("does not create a draft or preview after the selected read is cancelled", async () => {
    const reader = new FakeEmailAttachmentReader();
    let markStarted!: (signal: AbortSignal | undefined) => void;
    let release!: () => void;
    const started = new Promise<AbortSignal | undefined>((resolve) => { markStarted = resolve; });
    const pending = new Promise<void>((resolve) => { release = resolve; });
    vi.spyOn(reader, "readAttachment").mockImplementation(async ({ signal }) => {
      markStarted(signal);
      await pending;
      return { content: Buffer.from("late bytes") };
    });
    const { h, device, service } = setup(reader);
    capture(h, "capture-forward-cancel-attachment", source({ attachments: [{
      file_name: "synthetic-cancel.txt", content_type: "text/plain", size_bytes: 10, source_ref: "cancel-part",
    }] }));
    const controller = new AbortController();
    const prepare = tool(service, device, "request-private-email-forward-cancel");
    const result = expect(prepare.execute("cancel-read", {
      target: { match_text: SUBJECT }, to: [RECIPIENT],
      source_attachments: [{ index: 1, name: "synthetic-cancel.txt" }],
    }, controller.signal)).rejects.toBeDefined();
    const signal = await started;
    controller.abort();
    release();
    await result;
    expect(signal?.aborted).toBe(true);
    expect(h.store.read((tx) => tx.listEmailDrafts())).toEqual([]);
    expect(h.store.read((tx) => tx.listActionPlans())).toEqual([]);
  });
});
