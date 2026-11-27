import { afterEach, describe, expect, it } from "vitest";
import { FakeConversationReader } from "../../src/adapters/fake/fakeConversationReader.js";
import {
  FAKE_MESSAGE_MANIFEST,
  FakeMessageConnector,
} from "../../src/adapters/fake/fakeMessageConnector.js";
import { ConversationReadService } from "../../src/application/conversationReadService.js";
import { ConnectorRegistry } from "../../src/application/connectorRegistry.js";
import { createMessageActionCenter } from "../../src/application/messageServices.js";
import { resolveMobileAgentArtifact } from "../../src/application/mobileAgentHandoff.js";
import {
  PRIVATE_FEISHU_MESSAGE_PREPARE_TOOL_NAME,
  PrivateFeishuMessageAgentService,
} from "../../src/application/privateFeishuMessageAgentService.js";
import { pairedDeviceActor } from "../../src/application/support.js";
import { makeDeviceId } from "../../src/contracts/ids.js";
import type { MobileAgentArtifactRef } from "../../src/contracts/mobile.js";
import {
  createHarness,
  TEST_ACTOR,
  type Harness,
} from "../support/harness.js";

const DEVICE = pairedDeviceActor(
  makeDeviceId("device_private_feishu_message"),
);
const ACCOUNT = "synthetic_feishu_message_send";
const BODY = "周五下午发布合成测试版本。";

describe("private Pi Feishu group message preview tool", () => {
  let harness: Harness | undefined;

  afterEach(() => {
    harness?.cleanup();
    harness = undefined;
  });

  function setup() {
    const h = createHarness({ start: "2026-11-14T00:00:00.000Z" });
    harness = h;
    const reader = new FakeConversationReader({
      conversations: [
        {
          conversation_id: "oc_project",
          title: "项目讨论群",
          kind: "group",
          updated_at: "2026-11-13T11:00:00.000Z",
        },
        {
          conversation_id: "oc_private",
          title: "私聊",
          kind: "direct",
          updated_at: "2026-11-13T12:00:00.000Z",
        },
      ],
    });
    const connector = new FakeMessageConnector();
    const messages = createMessageActionCenter({
      deps: h.deps,
      connector,
      registry: new ConnectorRegistry([FAKE_MESSAGE_MANIFEST]),
      channel: h.channel,
    });
    messages.accounts.connectSynthetic(TEST_ACTOR, {
      account_id: ACCOUNT,
      subject: "feishu-message-send@example.test",
      connector_id: "fake-message",
    });
    const conversations = new ConversationReadService(
      h.deps,
      reader,
      h.services.inbox,
      undefined,
      {
        source_account_id: reader.account_id,
        message_account_id: ACCOUNT,
        planner: messages.messages,
      },
    );
    const service = new PrivateFeishuMessageAgentService(conversations);
    return { h, reader, connector, messages, conversations, service };
  }

  it("creates one private send preview for a currently visible group", async () => {
    const { h, connector, messages, service } = setup();
    const artifacts: MobileAgentArtifactRef[] = [];
    const tool = service.toolsFor(DEVICE, {
      request_id: "request_private_feishu_message",
      record_artifact: (artifact) => {
        artifacts.push(artifact);
      },
    }).find((candidate) =>
      candidate.name === PRIVATE_FEISHU_MESSAGE_PREPARE_TOOL_NAME
    );
    if (tool === undefined) throw new Error("missing group message tool");

    const toolResult = JSON.parse(await tool.execute("prepare", {
      conversation_id: "oc_project",
      body: BODY,
    })) as Record<string, unknown>;
    expect(toolResult).toEqual({
      status: "approval_preview_created",
      kind: "message_send",
      state: "awaiting_approval",
      message: "已准备群消息发送预览，尚未批准或发送。",
      open_path: "/mobile/agent/page",
      approval_calls: 0,
      dispatch_calls: 0,
      remote_effects: "none",
    });
    const serialized = JSON.stringify(toolResult);
    expect(serialized).not.toContain(BODY);
    expect(serialized).not.toContain("oc_project");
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
      action_type: "message.send",
      target: {
        conversation_id: "oc_project",
        conversation_version: expect.stringMatching(/^[a-f0-9]{64}$/u),
      },
      body: BODY,
    });
    expect(h.store.read((tx) =>
      resolveMobileAgentArtifact(tx, artifact),
    )).toMatchObject({
      kind: "action_preview",
      ledger: "message_send",
      object_id: plan.plan_id,
      revision: plan.revision,
      label: `消息行动：${BODY}`,
      href: `/mobile/message/plans/${plan.plan_id}/page`,
      link_state: "current",
    });
    expect(connector.sent).toHaveLength(0);
    expect(connector.replies).toHaveLength(0);
    expect(connector.queries).toHaveLength(0);
    expect(h.channel.delivered).toHaveLength(0);
  });

  it("rejects direct chats, invisible groups, and model-supplied authority fields", async () => {
    const { h, connector, service } = setup();
    const tool = service.toolsFor(DEVICE, {
      request_id: "request_private_feishu_message_rejected",
    })[0];
    if (tool === undefined) throw new Error("missing group message tool");

    await expect(tool.execute("direct", {
      conversation_id: "oc_private",
      body: BODY,
    })).rejects.toMatchObject({ code: "precondition_failed" });
    await expect(tool.execute("invisible", {
      conversation_id: "oc_elsewhere",
      body: BODY,
    })).rejects.toMatchObject({ code: "precondition_failed" });
    await expect(tool.execute("authority", {
      conversation_id: "oc_project",
      body: BODY,
      account_id: "attacker_account",
    })).rejects.toMatchObject({ code: "invalid_request" });
    expect(h.store.read((tx) => tx.countMessageSendPlans())).toBe(0);
    expect(connector.sent).toHaveLength(0);
  });

  it("exposes no send tool when the host has not enabled send plans", () => {
    const h = createHarness();
    harness = h;
    const conversations = new ConversationReadService(
      h.deps,
      new FakeConversationReader(),
      h.services.inbox,
    );
    const service = new PrivateFeishuMessageAgentService(conversations);
    expect(conversations.messagesEnabled).toBe(false);
    expect(service.toolsFor(DEVICE, {
      request_id: "request_private_feishu_message_disabled",
    })).toEqual([]);
  });
});
