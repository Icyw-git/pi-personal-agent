/**
 * NEXT-11 L0：合成消息连接器的发送、重复操作与回执查询。
 */

import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { AppError } from "../../src/contracts/errors.js";
import {
  FAKE_MESSAGE_MANIFEST,
  FakeMessageConnector,
} from "../../src/adapters/fake/fakeMessageConnector.js";
import type { MessageSendRequest } from "../../src/ports/messageSendConnector.js";

const request: MessageSendRequest = {
  operation_id: "plan_000001",
  account_id: "synthetic_message",
  target: {
    conversation_kind: "conversation",
    conversation_id: "conversation_0001",
    conversation_version: "conversation.v1",
  },
  payload: { kind: "message.send", body: "合成正文一" },
};

function digest(body: string): string {
  return createHash("sha256").update(body, "utf8").digest("hex");
}

describe("FakeMessageConnector", () => {
  it("manifest 只声明消息发送能力并允许回执查询", () => {
    expect(FAKE_MESSAGE_MANIFEST.service).toBe("message");
    expect(FAKE_MESSAGE_MANIFEST.capabilities).toEqual(["message.send"]);
    expect(FAKE_MESSAGE_MANIFEST.receipt_query).toBe(true);
    expect(FAKE_MESSAGE_MANIFEST.allowed_hosts).toEqual(["fake-message.test"]);
  });

  it("发送保存会话与正文摘要；同 operation_id 不产生第二条消息", async () => {
    const connector = new FakeMessageConnector();
    const first = await connector.send(request);
    expect(first).toMatchObject({
      kind: "accepted",
      conversation_id: "conversation_0001",
      conversation_version: "conversation.v1",
    });
    expect(connector.sendCount).toBe(1);
    expect(connector.messageOf(request.operation_id)).toMatchObject({
      body_digest: digest("合成正文一"),
    });

    const second = await connector.send(request);
    expect(second).toEqual(first);
    expect(connector.sendCount).toBe(2);
    expect(connector.messageCount).toBe(1);
  });

  it("query 返回已发送消息；未找到与失败步骤可注入", async () => {
    const connector = new FakeMessageConnector();
    const query = {
      operation_id: request.operation_id,
      account_id: request.account_id,
      target: request.target,
    };
    expect(await connector.query(query)).toEqual({ kind: "not_found" });
    await connector.send(request);
    expect(await connector.query(query)).toMatchObject({
      kind: "found",
      conversation_id: "conversation_0001",
      body_digest: digest("合成正文一"),
    });

    connector.queueQuery({ kind: "failed", code: "verification_unavailable" });
    expect(await connector.query(query)).toEqual({
      kind: "failed",
      code: "verification_unavailable",
    });
  });

  it("发送故障步骤覆盖拒绝、抛错与无效响应", async () => {
    const rejected = new FakeMessageConnector({
      sendSteps: [{ kind: "rejected", code: "recipient_revoked" }],
    });
    expect(await rejected.send(request)).toEqual({
      kind: "rejected",
      code: "recipient_revoked",
    });

    const throwing = new FakeMessageConnector({
      sendSteps: [{ kind: "throw" }],
    });
    await expect(throwing.send(request)).rejects.toBeInstanceOf(AppError);

    const invalid = new FakeMessageConnector({
      sendSteps: [{ kind: "invalid" }],
    });
    expect(await invalid.send(request)).toMatchObject({ kind: "accepted" });
  });
});
