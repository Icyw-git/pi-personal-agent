import { afterEach, describe, expect, it } from "vitest";
import { PrivateEmailReplyAgentService } from "../../src/application/privateEmailReplyAgentService.js";
import { renderEmailContent } from "../../src/application/emailReadService.js";
import { pairedDeviceActor } from "../../src/application/support.js";
import { MAX_EMAIL_ATTACHMENTS } from "../../src/contracts/action.js";
import type { MobileAgentArtifactRef } from "../../src/contracts/mobile.js";
import type { EmailReadMessage } from "../../src/ports/emailReadConnector.js";
import {
  createHarness,
  TEST_ACTOR,
  TEST_UNLOCK_CODE,
  type Harness,
} from "../support/harness.js";
import { FakeEmailAttachmentReader } from "../support/fakeEmailAttachmentReader.js";

const SENDER = "sender@example.test";
const SUBJECT = "GATE03-REPLY: project handoff";
const SOURCE_BODY = "GATE03-REPLY-SOURCE: synthetic request for a project handoff.";
const RFC_MESSAGE_ID = "<gate03-reply-source@example.test>";
const THREAD_ID = "gate03-reply-thread";
const REPLY_BODY = "GATE03-REPLY-BODY: approved synthetic reply.";

describe("private Pi email reply tool", () => {
  let harness: Harness | undefined;

  afterEach(() => {
    harness?.cleanup();
    harness = undefined;
  });

  function setup(sourceAttachmentReader?: FakeEmailAttachmentReader) {
    harness = createHarness({
      start: "2026-11-24T05:00:00.000Z",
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
        node_id: "private-email-reply-phone",
      },
    );
    h.actionCenter.accounts.connectSynthetic(TEST_ACTOR, {
      account_id: "synthetic_private_reply",
      subject: "reply-owner@example.test",
      connector_id: h.connector.connector_id,
    });
    return {
      h,
      completion: completed,
      device: pairedDeviceActor(completed.device_id),
      service: new PrivateEmailReplyAgentService({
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
      remote_message_id: "remote-source-1",
      thread_id: THREAD_ID,
      rfc_message_id: RFC_MESSAGE_ID,
      to: [
        "reply-owner@example.test",
        "team@example.test",
      ],
      cc: [
        "manager@example.test",
        "team@example.test",
      ],
      observed_at: "2026-11-24T04:40:00.000Z",
      subject: SUBJECT,
      from: `Synthetic Sender <${SENDER}>`,
      text_plain: SOURCE_BODY,
      html_only: false,
      body_not_inlined: false,
      attachments: [],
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
      account_id: "synthetic_private_reply",
      source_kind: "email",
      source_id: message.remote_message_id,
      content_revision: 1,
      observed_at: message.observed_at,
    });
  }

  function tool(
    service: PrivateEmailReplyAgentService,
    device: ReturnType<typeof pairedDeviceActor>,
    requestId: string,
    artifacts: MobileAgentArtifactRef[] = [],
  ) {
    return service.toolsFor(device, {
      request_id: requestId,
      record_artifact: (artifact) => artifacts.push(artifact),
    })[0]!;
  }

  it("binds one unique source email to its sender, thread and final body", async () => {
    const { h, completion, device, service } = setup();
    capture(h, "capture-reply-source", source());
    const artifacts: MobileAgentArtifactRef[] = [];
    const prepare = tool(
      service,
      device,
      "request-private-email-reply",
      artifacts,
    );

    const first = await prepare.execute("reply-1", {
      target: { match_text: "project handoff" },
      body: REPLY_BODY,
    });
    const second = await prepare.execute("reply-2", {
      target: { match_text: SOURCE_BODY },
      body: REPLY_BODY,
    });

    expect(JSON.parse(first)).toEqual({
      status: "reply_preview_created",
      kind: "email_reply",
      state: "awaiting_approval",
      attachment_count: 0,
      message: "已准备邮件回复预览，尚未批准或发送。",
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
    expect(draft.target).toEqual({
      kind: "email",
      thread_id: THREAD_ID,
      in_reply_to: RFC_MESSAGE_ID,
    });
    expect(plan.target).toEqual(draft.target);
    expect(h.actionCenter.drafts.getPreview(TEST_ACTOR, {
      draft_id: draft.draft_id,
    }).payload).toMatchObject({
      to: [SENDER],
      cc: [],
      bcc: [],
      subject: `Re: ${SUBJECT}`,
      body: REPLY_BODY,
    });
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
      REPLY_BODY,
      draft.draft_id,
      plan.plan_id,
    ]) {
      expect(first).not.toContain(canary);
    }
    expect(h.logLines.join("\n")).not.toContain(REPLY_BODY);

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
      to: [SENDER],
      subject: `Re: ${SUBJECT}`,
      body: REPLY_BODY,
      thread_id: THREAD_ID,
      in_reply_to: RFC_MESSAGE_ID,
    });
    await expect(h.actionCenter.actions.dispatch(device, {
      plan_id: plan.plan_id,
      expected_revision: approved.revision,
      approval_id: approval.approval_id,
      nonce,
    })).rejects.toMatchObject({ code: "revision_conflict" });
    const dispatched = h.store.read((tx) =>
      tx.findActionPlan(plan.plan_id),
    )!;
    await expect(h.actionCenter.actions.dispatch(device, {
      plan_id: plan.plan_id,
      expected_revision: dispatched.revision,
      approval_id: approval.approval_id,
      nonce,
    })).rejects.toMatchObject({ code: "action_already_dispatched" });
    expect(h.connector.sendCount).toBe(1);
  });

  it("writes nothing when the source is absent, ambiguous or lacks Message-ID", async () => {
    const { h, device, service } = setup();
    const prepare = tool(service, device, "request-private-email-reply-negative");

    const missing = await prepare.execute("reply-missing", {
      target: { match_text: "not present" },
      body: REPLY_BODY,
    });
    expect(JSON.parse(missing)).toMatchObject({ status: "not_found" });
    expect(h.store.read((tx) => tx.countActionPlans())).toBe(0);

    capture(h, "capture-reply-one", source());
    capture(h, "capture-reply-two", source({
      remote_message_id: "remote-source-2",
      rfc_message_id: "<gate03-reply-source-2@example.test>",
    }));
    const ambiguous = await prepare.execute("reply-ambiguous", {
      target: { match_text: "project handoff" },
      body: REPLY_BODY,
    });
    expect(JSON.parse(ambiguous)).toMatchObject({
      status: "ambiguous",
      match_count: 2,
    });
    expect(h.store.read((tx) => tx.countEmailDrafts())).toBe(0);
    expect(h.store.read((tx) => tx.countActionPlans())).toBe(0);
  });

  it("does not guess a thread when the saved source has no Message-ID", async () => {
    const { h, device, service } = setup();
    capture(h, "capture-reply-without-message-id", source({
      rfc_message_id: undefined,
    }));

    const output = await tool(
      service,
      device,
      "request-private-email-reply-without-message-id",
    ).execute("reply-no-message-id", {
      target: { match_text: SUBJECT },
      body: REPLY_BODY,
    });

    expect(JSON.parse(output)).toMatchObject({
      status: "reply_target_unavailable",
      kind: "email_reply",
    });
    expect(h.store.read((tx) => tx.countEmailDrafts())).toBe(0);
    expect(h.store.read((tx) => tx.countActionPlans())).toBe(0);
    expect(h.connector.sendCount).toBe(0);
  });

  it("omits an empty source thread while retaining the reply Message-ID", async () => {
    const { h, device, service } = setup();
    capture(h, "capture-reply-without-thread", source({ thread_id: "" }));

    const output = await tool(
      service,
      device,
      "request-private-email-reply-without-thread",
    ).execute("reply-without-thread", {
      target: { match_text: SUBJECT },
      body: REPLY_BODY,
    });

    expect(JSON.parse(output)).toMatchObject({
      status: "reply_preview_created",
    });
    expect(h.store.read((tx) => tx.listEmailDrafts()[0]?.target)).toEqual({
      kind: "email",
      in_reply_to: RFC_MESSAGE_ID,
    });
  });

  it("replies to original participants without adding or duplicating third parties", async () => {
    const { h, device, service } = setup();
    capture(h, "capture-reply-all-source", source());

    const output = await tool(
      service,
      device,
      "request-private-email-reply-all",
    ).execute("reply-all", {
      target: { match_text: SUBJECT },
      body: REPLY_BODY,
      audience: "all",
    });

    expect(JSON.parse(output)).toMatchObject({
      status: "reply_preview_created",
    });
    const draft = h.store.read((tx) => tx.listEmailDrafts()[0]);
    expect(draft).toBeDefined();
    expect(h.actionCenter.drafts.getPreview(TEST_ACTOR, {
      draft_id: draft!.draft_id,
    }).payload).toMatchObject({
      to: [SENDER],
      cc: [
        "team@example.test",
        "manager@example.test",
      ],
      subject: `Re: ${SUBJECT}`,
      body: REPLY_BODY,
    });
  });

  it("quotes the original only when the user requests it", async () => {
    const { h, device, service } = setup();
    const quotedSource = source({
      text_plain: "first source line\nsecond source line",
      attachments: [{
        file_name: "synthetic-report.pdf",
        content_type: "application/pdf",
        size_bytes: 1024,
      }],
    });
    capture(h, "capture-quoted-reply-source", quotedSource);

    await tool(
      service,
      device,
      "request-private-email-quoted-reply",
    ).execute("reply-quoted", {
      target: { match_text: SUBJECT },
      body: REPLY_BODY,
      quote_source: true,
    });

    const draft = h.store.read((tx) => tx.listEmailDrafts()[0]);
    expect(draft).toBeDefined();
    expect(h.actionCenter.drafts.getPreview(TEST_ACTOR, {
      draft_id: draft!.draft_id,
    }).payload).toMatchObject({
      body: [
        REPLY_BODY,
        "",
        `On ${quotedSource.observed_at}, Synthetic Sender <${SENDER}> wrote:`,
        "> first source line",
        "> second source line",
        "> 原始附件未包含在回复中：synthetic-report.pdf (application/pdf, 1024 bytes; not downloaded)",
      ].join("\n"),
    });
  });

  it("does not present a sender-only draft as reply-all when participant data is unavailable", async () => {
    const { h, device, service } = setup();
    capture(h, "capture-reply-all-unavailable", source({
      to: [],
      cc: [],
    }));

    const output = await tool(
      service,
      device,
      "request-private-email-reply-all-unavailable",
    ).execute("reply-all-unavailable", {
      target: { match_text: SUBJECT },
      body: REPLY_BODY,
      audience: "all",
    });

    expect(JSON.parse(output)).toMatchObject({
      status: "reply_target_unavailable",
    });
    expect(h.store.read((tx) => tx.countEmailDrafts())).toBe(0);
    expect(h.store.read((tx) => tx.countActionPlans())).toBe(0);
  });

  it("applies one attachment count limit to original and newly selected reply files", async () => {
    const reader = new FakeEmailAttachmentReader();
    const { h, device, service } = setup(reader);
    capture(h, "capture-reply-attachment-count", source({
      attachments: [{
        file_name: "synthetic.bin", content_type: "application/octet-stream", size_bytes: 1,
        source_ref: "attachment-1",
      }],
    }));
    await expect(tool(service, device, "request-private-email-combined-attachments")
      .execute("too-many", {
        target: { match_text: SUBJECT },
        body: REPLY_BODY,
        include_source_attachments: true,
        request_attachments: Array.from({ length: MAX_EMAIL_ATTACHMENTS }, (_, index) => ({
          kind: "file", index: index + 1, name: `report-${index + 1}.txt`,
        })),
      })).rejects.toMatchObject({ code: "payload_too_large" });
    expect(reader.calls).toHaveLength(0);
    expect(h.store.read((tx) => tx.countEmailDrafts())).toBe(0);
    expect(h.store.read((tx) => tx.countActionPlans())).toBe(0);
  });

  it("carries an explicitly requested binary source attachment through approval and one dispatch", async () => {
    const reader = new FakeEmailAttachmentReader();
    const bytes = new Uint8Array([0, 255, 1, 254, 128, 65]);
    const sourceMessage = source({
      attachments: [{
        file_name: "synthetic.bin",
        content_type: "application/octet-stream",
        size_bytes: bytes.length,
        source_ref: "part-7",
      }],
    });
    reader.set({
      account_id: "synthetic_private_reply",
      remote_message_id: sourceMessage.remote_message_id,
      source_ref: "part-7",
    }, bytes);
    const { h, completion, device, service } = setup(reader);
    capture(h, "capture-reply-binary-attachment", sourceMessage);

    const output = await tool(
      service,
      device,
      "request-private-email-binary-attachment",
    ).execute("reply-binary-attachment", {
      target: { match_text: SUBJECT },
      body: REPLY_BODY,
      quote_source: true,
      include_source_attachments: true,
    });

    expect(JSON.parse(output)).toMatchObject({
      status: "reply_preview_created",
      attachment_count: 1,
    });
    expect(reader.calls).toEqual([{
      account_id: "synthetic_private_reply",
      remote_message_id: sourceMessage.remote_message_id,
      source_ref: "part-7",
      max_bytes: 8 * 1024 * 1024,
    }]);
    const { draft, plan } = h.store.read((tx) => ({
      draft: tx.listEmailDrafts()[0]!,
      plan: tx.listActionPlans()[0]!,
    }));
    expect(draft.attachments[0]).toMatchObject({
      file_name: "synthetic.bin",
      content_type: "application/octet-stream",
      byte_length: bytes.length,
      content_encoding: "base64",
    });
    expect(h.actionCenter.drafts.getPreview(TEST_ACTOR, {
      draft_id: draft.draft_id,
    }).payload.body).not.toContain("原始附件未包含");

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
    const sent = h.connector.sent[0]!.attachments[0]!;
    expect(sent.content_encoding).toBe("base64");
    expect(Buffer.from(sent.content, "base64")).toEqual(Buffer.from(bytes));
  });
});
