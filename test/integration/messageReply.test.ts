import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { FakeAuthStrategy } from "../../src/adapters/fake/fakeAuthStrategy.js";
import {
  FAKE_MESSAGE_MANIFEST,
  FAKE_MESSAGE_REPLY_MANIFEST,
  FakeMessageConnector,
} from "../../src/adapters/fake/fakeMessageConnector.js";
import {
  FAKE_MESSAGE_INBOUND_MANIFEST,
  fakeMessageInboundBinding,
} from "../../src/adapters/fake/fakeMessageInboundSource.js";
import {
  FEISHU_MESSAGE_ACCOUNT_ID,
  FEISHU_MESSAGE_CONNECTOR_ID,
  FEISHU_MESSAGE_REPLY_MANIFEST,
  FeishuMessageConnector,
} from "../../src/adapters/feishu/feishuMessageConnector.js";
import { AccountAuthService } from "../../src/application/accountAuthService.js";
import { ConnectorRegistry } from "../../src/application/connectorRegistry.js";
import { createDispatchAuthGate, type DispatchAuthGate } from "../../src/application/dispatchAuthGate.js";
import { createMessageActionCenter } from "../../src/application/messageServices.js";
import { createObservationIngestService } from "../../src/application/services.js";
import type { MessageSendPlan } from "../../src/contracts/message.js";
import { createHarness, TEST_ACTOR } from "../support/harness.js";

const ACCOUNT = "synthetic_reply_account";
const OTHER_ACCOUNT = "synthetic_other_account";
const SUBJECT = "reply-test@example.test";
const CONVERSATION = "reply-test-private-conversation";
const ORIGINAL_ID = "reply-test-original-message";
const ORIGINAL_TEXT = "reply-test-untrusted-inbound-text";
const REPLY_TEXT = "reply-test-approved-private-text";
const roots: { root: string; cleanup: () => void }[] = [];

afterEach(() => {
  for (const fixture of roots.splice(0)) {
    const root = realpathSync(fixture.root);
    if (dirname(root) !== realpathSync(tmpdir()) || !basename(root).startsWith("pi-personal-agent-test-")) {
      throw new Error("unexpected message reply test directory");
    }
    fixture.cleanup();
  }
});

function setup(replyEnabled = true) {
  const fixture = createHarness();
  roots.push(fixture);
  const actor = fixture.actor;
  const connector = new FakeMessageConnector();
  const registry = new ConnectorRegistry([
    FAKE_MESSAGE_INBOUND_MANIFEST,
    replyEnabled ? FAKE_MESSAGE_REPLY_MANIFEST : FAKE_MESSAGE_MANIFEST,
  ]);
  const center = (authGate?: DispatchAuthGate) => createMessageActionCenter({
    deps: fixture.deps, connector, registry, channel: fixture.channel, authGate,
  });
  const binding = fakeMessageInboundBinding({ binding_id: "reply-test-inbound", scope_id: ACCOUNT });
  const ingest = createObservationIngestService(fixture.deps, registry, [binding]);
  const receive = (eventId: string, revision: number) => ingest.ingest(binding.binding_id, {
    event_id: eventId,
    event_type: "message.received",
    object_id: CONVERSATION,
    object_revision: revision,
    observed_at: fixture.clock.now(),
    body: ORIGINAL_TEXT,
  });
  const original = receive(ORIGINAL_ID, 1);
  const { accounts, messages, notifications } = center();
  for (const accountId of [ACCOUNT, OTHER_ACCOUNT]) {
    accounts.connectSynthetic(actor, {
      account_id: accountId, subject: SUBJECT, connector_id: connector.connector_id,
    });
  }
  const input = {
    account_id: ACCOUNT, in_reply_to_message_id: ORIGINAL_ID, body: REPLY_TEXT, expires_in_ms: 600_000,
  };
  const command = (plan: MessageSendPlan) => ({ plan_id: plan.plan_id, expected_revision: plan.revision });
  const prepare = () => messages.prepareReply(actor, input);
  const approve = (plan: MessageSendPlan) => messages.approve(actor, command(plan));
  return { fixture, actor, connector, registry, messages, notifications, center, original, receive, input, command, prepare, approve };
}

it("binds a reply to the received message and calls only reply after its own approval", async () => {
  const { fixture, actor, connector, messages, notifications, prepare, approve, command } = setup();
  expect(fixture.store.read((tx) => tx.countMessageSendPlans())).toBe(0);
  const plan = prepare();
  const preview = messages.preview(actor, { plan_id: plan.plan_id });
  expect(preview).toMatchObject({
    action_type: "message.reply", in_reply_to_message_id: ORIGINAL_ID, body: REPLY_TEXT,
    target: { conversation_id: CONVERSATION, conversation_version: "1" },
  });
  expect(preview.approval).toBeUndefined();
  await expect(messages.dispatch(actor, command(plan))).rejects.toMatchObject({ code: "precondition_failed" });
  expect(connector.replies).toHaveLength(0);
  const approved = approve(plan);
  expect(connector.replies).toHaveLength(0);

  const reply = connector.reply.bind(connector);
  vi.spyOn(connector, "reply").mockImplementationOnce(async (request) => {
    expect(fixture.store.read((tx) => tx.findMessageSendDispatchByPlan(plan.plan_id)?.state))
      .toBe("dispatching");
    return reply(request);
  });
  const outcome = await messages.dispatch(actor, command(approved));
  expect(outcome.dispatch.verification).toBe("verified");
  expect(connector.replies).toEqual([expect.objectContaining({
    target: preview.target,
    payload: { kind: "message.reply", body: REPLY_TEXT, in_reply_to_message_id: ORIGINAL_ID },
  })]);
  expect(connector.sendCount).toBe(0);
  await notifications.relay(actor, {});
  const safe = JSON.stringify({
    logs: fixture.logLines, notifications: fixture.channel.delivered,
    status: messages.getStatus(actor, { plan_id: plan.plan_id }),
  });
  for (const value of [ORIGINAL_ID, ORIGINAL_TEXT, REPLY_TEXT, CONVERSATION]) expect(safe).not.toContain(value);
});

it("rejects a forged target, another account, and conversation drift after approval", async () => {
  const { actor, messages, input, prepare, approve, command, receive, connector, fixture } = setup();
  expect(() => messages.prepareReply(actor, { ...input, conversation_id: "elsewhere" }))
    .toThrow(expect.objectContaining({ code: "invalid_request" }));
  expect(() => messages.prepareReply(actor, { ...input, account_id: OTHER_ACCOUNT }))
    .toThrow(expect.objectContaining({ code: "precondition_failed" }));
  const approved = approve(prepare());
  receive("reply-test-next-message", 2);
  await expect(messages.dispatch(actor, command(approved))).rejects.toMatchObject({ code: "payload_digest_mismatch" });
  expect(connector.replies).toHaveLength(0);
  expect(fixture.store.read((tx) => tx.countMessageSendDispatches())).toBe(0);
});

it("does not inherit message.send capability and excludes forgotten received messages", async () => {
  const { actor, original, fixture, connector, messages, prepare, approve, command } = setup(false);
  const approved = approve(prepare());
  await expect(messages.dispatch(actor, command(approved))).rejects.toMatchObject({ code: "forbidden" });
  expect(connector.replies).toHaveLength(0);
  const item = fixture.store.read((tx) => tx.findInboxItem(original.inbox_item_id));
  if (item === undefined) throw new Error("missing synthetic received message");
  fixture.services.forget.forget(actor, {
    target_kind: "inbox_item",
    target_id: item.inbox_item_id,
    expected_revision: item.revision,
    mode: "stop_use",
  });
  expect(prepare).toThrow(expect.objectContaining({ code: "precondition_failed" }));
});

it("reconciles a lost reply response after reopen, and verifies the original message on readback", async () => {
  const { fixture, actor, connector, messages, center, prepare, approve, command } = setup();
  const reply = connector.reply.bind(connector);
  vi.spyOn(connector, "reply").mockImplementationOnce(async (request) => {
    await reply(request);
    throw new Error("synthetic reply response lost");
  });
  const approved = approve(prepare());
  const lost = await messages.dispatch(actor, command(approved));
  expect(lost.dispatch.state).toBe("unknown");
  fixture.reopen();
  const reopened = center().messages;
  const ref = { plan_id: approved.plan_id };
  expect(reopened.preview(actor, ref).in_reply_to_message_id).toBe(ORIGINAL_ID);
  expect((await reopened.reconcile(actor, ref)).verification).toBe("verified");
  await expect(reopened.dispatch(actor, command(reopened.getPlan(actor, ref))))
    .rejects.toMatchObject({ code: "action_already_dispatched" });
  expect(connector.replies).toHaveLength(1);
  expect(connector.sendCount).toBe(0);

  connector.queueQuery({ kind: "found", in_reply_to_message_id: "some-other-message" });
  const next = reopened.approve(actor, command(reopened.prepareReply(actor, {
    account_id: ACCOUNT, in_reply_to_message_id: ORIGINAL_ID, body: "另一条明确批准的合成回复", expires_in_ms: 600_000,
  })));
  expect((await reopened.dispatch(actor, command(next))).dispatch.verification).toBe("mismatch");
});

it("NEXT-08 requires a currently verified write session for a synthetic reply", async () => {
  const { fixture, actor, connector, registry, center, prepare, approve, command } = setup();
  const strategy = new FakeAuthStrategy({
    strategy_id: "reply-test-auth",
    transport: "network", // Exercises the network-session contract with an in-memory strategy.
    subject: SUBJECT,
    session_ttl_ms: 60_000,
    capabilities: ["begin", "complete", "verify_subject", "refresh", "revoke"],
    revoke_failures: 1,
  });
  const auth = new AccountAuthService({
    deps: fixture.deps,
    strategies: [strategy],
    strategyScopes: [{
      strategy_id: strategy.descriptor.strategy_id,
      services: ["message"],
      connector_ids: [connector.connector_id],
      purposes: ["read", "write"],
    }],
  });
  const gate = createDispatchAuthGate({ deps: fixture.deps, registry, auth });
  const { messages } = center(gate);
  const approved = approve(prepare());

  function authenticate(purpose: "read" | "write") {
    const challenge = auth.begin(actor, {
      account_id: ACCOUNT, strategy_id: strategy.descriptor.strategy_id, purpose,
    });
    auth.complete(actor, { session_id: challenge.session_id, challenge_id: challenge.challenge_id });
    const ref = { session_id: challenge.session_id };
    expect(auth.verifySubject(actor, ref).state).toBe("ready");
    return ref;
  }

  async function expectBlocked() {
    await expect(messages.dispatch(actor, command(approved))).rejects.toMatchObject({
      code: "reauth_required",
    });
    expect(messages.getPlan(actor, { plan_id: approved.plan_id })).toEqual(approved);
    expect(fixture.store.read((tx) => tx.countMessageSendDispatches())).toBe(0);
    expect(connector.replies).toHaveLength(0);
  }

  authenticate("read");
  await expectBlocked();

  const firstWrite = authenticate("write");
  fixture.clock.advanceMs(60_001);
  await expectBlocked();
  strategy.rotateSubject("reply-test-different-subject@example.test");
  expect(auth.refresh(actor, firstWrite)).toMatchObject({
    state: "reauth_required",
    subject_state: "changed",
  });
  await expectBlocked();

  strategy.rotateSubject(SUBJECT);
  const nextWrite = authenticate("write");
  fixture.clock.advanceMs(60_001);
  expect(auth.refresh(actor, nextWrite)).toMatchObject({
    state: "ready", subject_state: "verified",
  });
  expect(gate.check(ACCOUNT).authorized).toBe(true);
  expect(auth.revoke(actor, nextWrite)).toMatchObject({
    state: "revoked",
    diagnostics: expect.arrayContaining(["remote_revoke_failed"]),
  });
  expect(strategy.counters.revoke).toBe(1);
  await expectBlocked();

  authenticate("write");
  const result = await messages.dispatch(actor, command(approved));
  expect(result.dispatch).toMatchObject({ state: "succeeded", verification: "verified" });
  expect(connector.replies).toHaveLength(1);
  expect(connector.sendCount).toBe(0);
  expect(fixture.logLines.join("\n")).not.toContain("synthetic-secret");
});

it("dispatches one approved reply for a re-read Feishu group message and verifies it", async () => {
  const fixture = createHarness();
  roots.push(fixture);
  const openId = "ou_group_reply_user";
  const groupId = "oc_group_reply";
  const originalId = "om_group_reply_original";
  const replyId = "om_group_reply_sent";
  const body = "群聊合成回复正文";
  const calls: string[] = [];
  const connector = new FeishuMessageConnector({
    expectedAccountId: openId,
    accessToken: () => "synthetic-feishu-token",
    fetchImpl: async (input, init) => {
      const url = new URL(input);
      const method = init?.method ?? "GET";
      calls.push(`${method} ${url.pathname}`);
      if (url.pathname === "/open-apis/authen/v1/user_info") {
        return Response.json({ code: 0, data: { open_id: openId } });
      }
      if (
        method === "POST" &&
        url.pathname === `/open-apis/im/v1/messages/${originalId}/reply`
      ) {
        return Response.json({
          code: 0,
          data: { message_id: replyId, chat_id: groupId },
        });
      }
      if (
        method === "GET" &&
        url.pathname === `/open-apis/im/v1/messages/${replyId}`
      ) {
        return Response.json({
          code: 0,
          data: {
            items: [{
              message_id: replyId,
              chat_id: groupId,
              msg_type: "text",
              parent_id: originalId,
              body: { content: JSON.stringify({ text: body }) },
            }],
          },
        });
      }
      return Response.json({ code: 230027, data: null });
    },
  });
  const center = createMessageActionCenter({
    deps: fixture.deps,
    connector,
    registry: new ConnectorRegistry([FEISHU_MESSAGE_REPLY_MANIFEST]),
    channel: fixture.channel,
  });
  center.accounts.ensureVerified(TEST_ACTOR, {
    account_id: FEISHU_MESSAGE_ACCOUNT_ID,
    subject: openId,
    connector_id: FEISHU_MESSAGE_CONNECTOR_ID,
  });

  const plan = center.messages.prepareVerifiedReply(TEST_ACTOR, {
    account_id: FEISHU_MESSAGE_ACCOUNT_ID,
    conversation_id: groupId,
    conversation_version: "a".repeat(64),
    in_reply_to_message_id: originalId,
    body,
    expires_in_ms: 600_000,
  });
  expect(center.messages.preview(TEST_ACTOR, { plan_id: plan.plan_id }))
    .toMatchObject({
      action_type: "message.reply",
      in_reply_to_message_id: originalId,
      target: {
        conversation_id: groupId,
        conversation_version: "a".repeat(64),
      },
      body,
    });
  expect(calls).toEqual([]);

  const approved = center.messages.approve(TEST_ACTOR, {
    plan_id: plan.plan_id,
    expected_revision: plan.revision,
  });
  expect(calls).toEqual([]);
  const outcome = await center.messages.dispatch(TEST_ACTOR, {
    plan_id: plan.plan_id,
    expected_revision: approved.revision,
  });
  expect(outcome.dispatch).toMatchObject({
    state: "succeeded",
    verification: "verified",
    remote_message_id: replyId,
  });
  expect(calls).toEqual([
    "GET /open-apis/authen/v1/user_info",
    `POST /open-apis/im/v1/messages/${originalId}/reply`,
    "GET /open-apis/authen/v1/user_info",
    `GET /open-apis/im/v1/messages/${replyId}`,
  ]);
  await expect(center.messages.dispatch(TEST_ACTOR, {
    plan_id: plan.plan_id,
    expected_revision: approved.revision,
  })).rejects.toBeInstanceOf(Error);
  expect(calls).toHaveLength(4);
  expect(fixture.logLines.join("\n")).not.toContain(body);
  expect(fixture.logLines.join("\n")).not.toContain(originalId);
  expect(fixture.logLines.join("\n")).not.toContain(groupId);
});
