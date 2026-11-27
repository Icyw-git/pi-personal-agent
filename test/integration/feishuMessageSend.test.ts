import { afterEach, expect, it } from "vitest";
import {
  FEISHU_MESSAGE_ACCOUNT_ID,
  FEISHU_MESSAGE_CONNECTOR_ID,
  FEISHU_MESSAGE_SEND_MANIFEST,
  FeishuMessageConnector,
} from "../../src/adapters/feishu/feishuMessageConnector.js";
import { ConnectorRegistry } from "../../src/application/connectorRegistry.js";
import { createMessageActionCenter } from "../../src/application/messageServices.js";
import { createHarness, TEST_ACTOR, type Harness } from "../support/harness.js";

let harness: Harness | undefined;

afterEach(() => {
  harness?.cleanup();
  harness = undefined;
});

it("sends one approved text message and verifies its body and group", async () => {
  const h = createHarness({ start: "2026-11-21T00:00:00.000Z" });
  harness = h;
  const openId = "ou_message_send_user";
  const groupId = "oc_message_send_group";
  const sentId = "om_message_send_sent";
  const body = "群消息发送合成正文";
  const calls: string[] = [];
  const connector = new FeishuMessageConnector({
    expectedAccountId: openId,
    accessToken: () => "synthetic-feishu-message-token",
    fetchImpl: async (input, init) => {
      const url = new URL(input);
      const method = init?.method ?? "GET";
      calls.push(`${method} ${url.pathname}`);
      if (url.pathname === "/open-apis/authen/v1/user_info") {
        return Response.json({ code: 0, data: { open_id: openId } });
      }
      if (method === "POST" && url.pathname === "/open-apis/im/v1/messages") {
        return Response.json({
          code: 0,
          data: { message_id: sentId, chat_id: groupId },
        });
      }
      if (
        method === "GET" &&
        url.pathname === `/open-apis/im/v1/messages/${sentId}`
      ) {
        return Response.json({
          code: 0,
          data: {
            items: [{
              message_id: sentId,
              chat_id: groupId,
              msg_type: "text",
              body: { content: JSON.stringify({ text: body }) },
            }],
          },
        });
      }
      return Response.json({ code: 230027, data: null });
    },
  });
  const center = createMessageActionCenter({
    deps: h.deps,
    connector,
    registry: new ConnectorRegistry([FEISHU_MESSAGE_SEND_MANIFEST]),
    channel: h.channel,
  });
  center.accounts.ensureVerified(TEST_ACTOR, {
    account_id: FEISHU_MESSAGE_ACCOUNT_ID,
    subject: openId,
    connector_id: FEISHU_MESSAGE_CONNECTOR_ID,
  });
  const plan = center.messages.prepareVerifiedMessage(TEST_ACTOR, {
    account_id: FEISHU_MESSAGE_ACCOUNT_ID,
    conversation_id: groupId,
    conversation_version: "b".repeat(64),
    body,
    expires_in_ms: 600_000,
  });
  expect(center.messages.preview(TEST_ACTOR, { plan_id: plan.plan_id }))
    .toMatchObject({
      action_type: "message.send",
      target: {
        conversation_id: groupId,
        conversation_version: "b".repeat(64),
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
    remote_message_id: sentId,
  });
  expect(calls).toEqual([
    "GET /open-apis/authen/v1/user_info",
    "POST /open-apis/im/v1/messages",
    "GET /open-apis/authen/v1/user_info",
    `GET /open-apis/im/v1/messages/${sentId}`,
  ]);
  const settled = center.messages.getPlan(TEST_ACTOR, { plan_id: plan.plan_id });
  await expect(center.messages.dispatch(TEST_ACTOR, {
    plan_id: plan.plan_id,
    expected_revision: settled.revision,
  })).rejects.toMatchObject({ code: "action_already_dispatched" });
  expect(calls).toHaveLength(4);
  expect(h.logLines.join("\n")).not.toContain(body);
  expect(h.logLines.join("\n")).not.toContain(groupId);
  expect(h.logLines.join("\n")).not.toContain(sentId);
});
