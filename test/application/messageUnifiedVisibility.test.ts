import { afterEach, describe, expect, it } from "vitest";
import {
  FAKE_MESSAGE_MANIFEST,
  FakeMessageConnector,
} from "../../src/adapters/fake/fakeMessageConnector.js";
import {
  FAKE_MESSAGE_INBOUND_MANIFEST,
  fakeMessageInboundBinding,
} from "../../src/adapters/fake/fakeMessageInboundSource.js";
import { ConnectorRegistry } from "../../src/application/connectorRegistry.js";
import { createMessageActionCenter } from "../../src/application/messageServices.js";
import { createObservationIngestService } from "../../src/application/services.js";
import {
  createHarness,
  TEST_ACTOR,
  TEST_UNLOCK_CODE,
  type Harness,
} from "../support/harness.js";

const ACCOUNT_ID = "synthetic_message_unified";
const BODY = "合成消息：请确认统一预览中的最终正文。";
const CONVERSATION_ID = "conversation_unified_preview";
const CONVERSATION_VERSION = "conversation.unified.v1";

const harnesses: Harness[] = [];

afterEach(() => {
  while (harnesses.length > 0) {
    harnesses.pop()?.cleanup();
  }
});

describe("message unified approval context and previews", () => {
  it("shows absent or bound approval, exact final content, and dispatch readiness", async () => {
    const h = createHarness();
    harnesses.push(h);
    const connector = new FakeMessageConnector();
    const center = createMessageActionCenter({
      deps: h.deps,
      connector,
      registry: new ConnectorRegistry([FAKE_MESSAGE_MANIFEST]),
      channel: h.channel,
    });
    center.accounts.connectSynthetic(TEST_ACTOR, {
      account_id: ACCOUNT_ID,
      subject: "message-unified@example.test",
      connector_id: connector.connector_id,
    });
    h.workbench.workbench.openSession(TEST_ACTOR, {
      code: TEST_UNLOCK_CODE,
    });

    const prepared = center.messages.prepare(TEST_ACTOR, {
      account_id: ACCOUNT_ID,
      platform: "fake-message",
      conversation_id: CONVERSATION_ID,
      conversation_version: CONVERSATION_VERSION,
      visibility: "private",
      body: BODY,
      expires_in_ms: 600_000,
    });
    const target = {
      ledger: "message_send" as const,
      record_id: prepared.plan_id,
    };

    expect(
      h.workbench.workbench.getApprovalContext(TEST_ACTOR, target),
    ).toMatchObject({
      ledger: "message_send",
      action_type: "message.send",
      approval_state: "absent",
      verdict: "unavailable",
      missing_fields: [
        "actor",
        "account_subject",
        "object_version",
        "payload",
        "policy_consent",
        "revision",
        "expiry",
        "nonce",
      ],
    });
    expect(
      h.workbench.workbench.getFinalPreview(TEST_ACTOR, target),
    ).toMatchObject({
      ledger: "message_send",
      action_type: "message.send",
      plan_state: "prepared",
      canonicalization_version: "message.send.v1",
      content: {
        kind: "message",
        platform: "fake-message",
        target: prepared.target,
        visibility: "private",
        payload: { kind: "message.send", body: BODY },
        expires_at: prepared.expires_at,
      },
      execution: {
        plan_state: "prepared",
        dispatch_started: false,
        verification: "pending",
      },
      external_write_attempted: false,
    });
    expect(
      h.workbench.workbench.getTargetPrecheck(TEST_ACTOR, target),
    ).toMatchObject({
      ledger: "message_send",
      action_type: "message.send",
      plan_state: "prepared",
      verdict: "blocked",
      blockers: ["plan_state", "approval_binding"],
      approval: { state: "absent", verdict: "unavailable" },
      external_write_attempted: false,
    });
    expect(connector.sendCount).toBe(0);
    expect(connector.queryCount).toBe(0);

    const approved = center.messages.approve(TEST_ACTOR, {
      plan_id: prepared.plan_id,
      expected_revision: prepared.revision,
    });
    expect(
      h.workbench.workbench.getApprovalContext(TEST_ACTOR, target),
    ).toMatchObject({
      approval_state: "local_approved",
      verdict: "bound",
      missing_fields: [],
      drifted_fields: [],
    });
    expect(
      h.workbench.workbench.getTargetPrecheck(TEST_ACTOR, target),
    ).toMatchObject({
      plan_state: "approved",
      verdict: "ready",
      blockers: [],
      approval: { state: "local_approved", verdict: "bound" },
    });
    expect(h.workbench.workbench.getFinalPreview(TEST_ACTOR, target))
      .toMatchObject({
        plan_revision: approved.revision,
        plan_state: "approved",
        execution: {
          plan_state: "approved",
          dispatch_started: false,
          verification: "pending",
        },
      });
    expect(connector.sendCount).toBe(0);
    expect(connector.queryCount).toBe(0);

    const outcome = await center.messages.dispatch(TEST_ACTOR, {
      plan_id: approved.plan_id,
      expected_revision: approved.revision,
    });
    expect(outcome.dispatch.verification).toBe("verified");
    expect(connector.sendCount).toBe(1);
    expect(connector.queryCount).toBe(1);

    expect(
      h.workbench.workbench.getApprovalContext(TEST_ACTOR, target),
    ).toMatchObject({
      approval_state: "consumed",
      verdict: "unavailable",
    });
    expect(
      h.workbench.workbench.getTargetPrecheck(TEST_ACTOR, target).blockers,
    ).toEqual(expect.arrayContaining([
      "plan_state",
      "dispatch_not_started",
    ]));
    expect(h.workbench.workbench.getFinalPreview(TEST_ACTOR, target))
      .toMatchObject({
        plan_state: "succeeded",
        execution: {
          plan_state: "succeeded",
          dispatch_state: "succeeded",
          dispatch_started: true,
          verification: "verified",
        },
      });
    expect(connector.sendCount).toBe(1);
    expect(connector.queryCount).toBe(1);
  });

  it("keeps the original message binding in reply previews", () => {
    const h = createHarness();
    harnesses.push(h);
    const connector = new FakeMessageConnector();
    const registry = new ConnectorRegistry([
      FAKE_MESSAGE_MANIFEST,
      FAKE_MESSAGE_INBOUND_MANIFEST,
    ]);
    const center = createMessageActionCenter({
      deps: h.deps,
      connector,
      registry,
      channel: h.channel,
    });
    center.accounts.connectSynthetic(TEST_ACTOR, {
      account_id: ACCOUNT_ID,
      subject: "message-unified@example.test",
      connector_id: connector.connector_id,
    });
    h.workbench.workbench.openSession(TEST_ACTOR, {
      code: TEST_UNLOCK_CODE,
    });

    const binding = fakeMessageInboundBinding({
      binding_id: "message-unified-reply-inbound",
      scope_id: ACCOUNT_ID,
    });
    const ingest = createObservationIngestService(
      h.deps,
      registry,
      [binding],
    );
    const originalMessageId = "message_unified_original";
    ingest.ingest(binding.binding_id, {
      event_id: originalMessageId,
      event_type: "message.received",
      object_id: CONVERSATION_ID,
      object_revision: 1,
      observed_at: h.clock.now(),
      body: "合成原消息",
    });
    const prepared = center.messages.prepareReply(TEST_ACTOR, {
      account_id: ACCOUNT_ID,
      in_reply_to_message_id: originalMessageId,
      body: BODY,
      expires_in_ms: 600_000,
    });

    expect(
      h.workbench.workbench.getFinalPreview(TEST_ACTOR, {
        ledger: "message_send",
        record_id: prepared.plan_id,
      }),
    ).toMatchObject({
      action_type: "message.reply",
      canonicalization_version: "message.reply.v1",
      content: {
        kind: "message",
        target: prepared.target,
        payload: {
          kind: "message.reply",
          body: BODY,
          in_reply_to_message_id: originalMessageId,
        },
      },
      approval: {
        approval_state: "absent",
        verdict: "unavailable",
      },
      external_write_attempted: false,
    });
    expect(connector.sendCount).toBe(0);
    expect(connector.queryCount).toBe(0);
  });
});
