import { afterEach, describe, expect, it } from "vitest";
import { FakeConversationReader } from "../../src/adapters/fake/fakeConversationReader.js";
import {
  FAKE_MESSAGE_REPLY_MANIFEST,
  FakeMessageConnector,
} from "../../src/adapters/fake/fakeMessageConnector.js";
import { ConversationReadService } from "../../src/application/conversationReadService.js";
import {
  CONVERSATION_SEARCH_TOOL_NAMES,
  ConversationSearchService,
} from "../../src/application/conversationSearchService.js";
import { ConnectorRegistry } from "../../src/application/connectorRegistry.js";
import { createMessageActionCenter } from "../../src/application/messageServices.js";
import { resolveMobileAgentArtifact } from "../../src/application/mobileAgentHandoff.js";
import {
  PRIVATE_CONVERSATION_REPLY_PREPARE_TOOL_NAME,
  PrivateConversationReplyAgentService,
} from "../../src/application/privateConversationReplyAgentService.js";
import { pairedDeviceActor } from "../../src/application/support.js";
import type { MobileAgentArtifactRef } from "../../src/contracts/mobile.js";
import {
  createHarness,
  TEST_ACTOR,
  type Harness,
} from "../support/harness.js";
import { makeDeviceId } from "../../src/contracts/ids.js";

const DEVICE = pairedDeviceActor(
  makeDeviceId("device_private_conversation_reply"),
);
const ACCOUNT = "synthetic_conversation_reply";
const REPLY_BODY = "周五下午可以，我会提交合成项目说明。";
const ORIGINAL_BODY = "提交日期改到周五下午。";

describe("private Pi Feishu reply preview tool", () => {
  let harness: Harness | undefined;

  afterEach(() => {
    harness?.cleanup();
    harness = undefined;
  });

  function setup() {
    const h = createHarness({ start: "2026-11-14T00:00:00.000Z" });
    harness = h;
    const reader = new FakeConversationReader({
      conversations: [{
        conversation_id: "oc_project",
        title: "项目讨论群",
        kind: "group",
        updated_at: "2026-11-13T11:00:00.000Z",
      }],
      messages: [{
        conversation_id: "oc_project",
        message_id: "om_submit_date",
        sent_at: "2026-11-13T10:00:00.000Z",
        sender_label: "项目同学",
        content: ORIGINAL_BODY,
      }],
    });
    const connector = new FakeMessageConnector();
    const messages = createMessageActionCenter({
      deps: h.deps,
      connector,
      registry: new ConnectorRegistry([FAKE_MESSAGE_REPLY_MANIFEST]),
      channel: h.channel,
    });
    messages.accounts.connectSynthetic(TEST_ACTOR, {
      account_id: ACCOUNT,
      subject: "conversation-reply@example.test",
      connector_id: "fake-message",
    });
    const conversations = new ConversationReadService(
      h.deps,
      reader,
      h.services.inbox,
      {
        source_account_id: reader.account_id,
        message_account_id: ACCOUNT,
        planner: messages.messages,
      },
    );
    const search = new ConversationSearchService(h.deps, reader);
    const reply = new PrivateConversationReplyAgentService(conversations);
    return { h, reader, connector, messages, conversations, search, reply };
  }

  it("creates one private reply preview from the searched message without sending", async () => {
    const { h, reader, connector, messages, search, reply } = setup();
    const artifacts: MobileAgentArtifactRef[] = [];
    const context = {
      request_id: "request_private_reply",
      record_artifact: (artifact: MobileAgentArtifactRef) => {
        artifacts.push(artifact);
      },
    };
    const searchTool = search.toolsFor(DEVICE).find(
      (tool) => tool.name === CONVERSATION_SEARCH_TOOL_NAMES[1],
    );
    const replyTool = reply.toolsFor(DEVICE, context).find(
      (tool) =>
        tool.name === PRIVATE_CONVERSATION_REPLY_PREPARE_TOOL_NAME,
    );
    if (searchTool === undefined || replyTool === undefined) {
      throw new Error("missing private reply tools");
    }

    const searched = JSON.parse(await searchTool.execute("search", {
      query: "提交日期",
      groups: ["项目讨论群"],
    })) as {
      readonly range: { readonly start_at: string; readonly end_at: string };
      readonly results: readonly {
        readonly group_id: string;
        readonly message_id: string;
        readonly sent_at: string;
        readonly content_digest: string;
        readonly text: string;
      }[];
    };
    expect(searched.results).toHaveLength(1);
    const hit = searched.results[0]!;
    expect(hit.text).toBe(ORIGINAL_BODY);

    const toolResult = JSON.parse(await replyTool.execute("reply", {
      conversation_id: hit.group_id,
      message_id: hit.message_id,
      start_at: searched.range.start_at,
      end_at: searched.range.end_at,
      expected_sent_at: hit.sent_at,
      expected_content_digest: hit.content_digest,
      body: REPLY_BODY,
    })) as Record<string, unknown>;
    expect(toolResult).toEqual({
      status: "approval_preview_created",
      kind: "message_reply",
      state: "awaiting_approval",
      message: "已准备群消息回复预览，尚未批准或发送。",
      open_path: "/mobile/agent/page",
      approval_calls: 0,
      dispatch_calls: 0,
      remote_effects: "none",
    });
    const serialized = JSON.stringify(toolResult);
    expect(serialized).not.toContain(REPLY_BODY);
    expect(serialized).not.toContain(hit.group_id);
    expect(serialized).not.toContain(hit.message_id);
    expect(artifacts).toHaveLength(1);
    expect(artifacts[0]).toMatchObject({
      kind: "action_preview",
      ledger: "message_send",
      revision: 1,
    });
    const artifact = artifacts[0]!;
    const plan = messages.messages.getPlan(TEST_ACTOR, {
      plan_id:
        artifact.kind === "action_preview" ? artifact.object_id : "",
    });
    expect(messages.messages.preview(TEST_ACTOR, {
      plan_id: plan.plan_id,
    })).toMatchObject({
      action_type: "message.reply",
      in_reply_to_message_id: hit.message_id,
      target: {
        conversation_id: hit.group_id,
        conversation_version: hit.content_digest,
      },
      body: REPLY_BODY,
    });
    expect(h.store.read((tx) =>
      resolveMobileAgentArtifact(tx, artifact),
    )).toMatchObject({
      kind: "action_preview",
      ledger: "message_send",
      object_id: plan.plan_id,
      revision: plan.revision,
      label: `消息行动：${REPLY_BODY}`,
      href: `/mobile/message/plans/${plan.plan_id}/page`,
      link_state: "current",
    });
    expect(connector.replies).toHaveLength(0);
    expect(connector.sent).toHaveLength(0);
    expect(connector.queries).toHaveLength(0);
    expect(h.channel.delivered).toHaveLength(0);

    h.clock.advanceMs(10 * 60 * 1_000 + 1);
    expect(() => messages.messages.approve(TEST_ACTOR, {
      plan_id: plan.plan_id,
      expected_revision: plan.revision,
    })).toThrow(expect.objectContaining({ code: "action_expired" }));
    expect(h.store.read((tx) =>
      resolveMobileAgentArtifact(tx, artifact),
    )).toMatchObject({
      link_state: "stale",
      current_revision: plan.revision + 1,
    });
    expect(connector.replies).toHaveLength(0);

    reader.updateMessage(hit.message_id, {
      content: "提交日期又改回周四。",
    });
    await expect(replyTool.execute("reply-drifted", {
      conversation_id: hit.group_id,
      message_id: hit.message_id,
      start_at: searched.range.start_at,
      end_at: searched.range.end_at,
      expected_sent_at: hit.sent_at,
      expected_content_digest: hit.content_digest,
      body: REPLY_BODY,
    })).rejects.toMatchObject({ code: "object_version_conflict" });
    expect(h.store.read((tx) =>
      tx.countMessageSendPlans(),
    )).toBe(1);
    expect(artifacts).toHaveLength(1);
    expect(connector.replies).toHaveLength(0);
  });

  it("exposes no reply tool when the host has not enabled reply plans", () => {
    const h = createHarness();
    harness = h;
    const conversations = new ConversationReadService(
      h.deps,
      new FakeConversationReader(),
      h.services.inbox,
    );
    const service = new PrivateConversationReplyAgentService(conversations);
    expect(conversations.repliesEnabled).toBe(false);
    expect(service.toolsFor(DEVICE, {
      request_id: "request_private_reply_disabled",
    })).toEqual([]);
  });
});
