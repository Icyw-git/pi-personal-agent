import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import {
  FeishuMessageConnector,
  type FeishuMessageConnectorOptions,
} from "../../src/adapters/feishu/feishuMessageConnector.js";
import type { FeishuFetch } from "../../src/adapters/feishu/feishuReadConnector.js";
import type {
  MessageReplyRequest,
  MessageSendRequest,
} from "../../src/ports/messageSendConnector.js";

const ACCOUNT_ID = "ou_synthetic_group_user";
const CHAT_ID = "oc_synthetic_group";
const ORIGINAL_ID = "om_synthetic_original";
const TOKEN = "u-synthetic-feishu-write-token-canary";

function success(data: unknown): Response {
  return Response.json({ code: 0, msg: "success", data });
}

function connector(fetchImpl: FeishuFetch): FeishuMessageConnector {
  const options: FeishuMessageConnectorOptions = {
    expectedAccountId: ACCOUNT_ID,
    accessToken: () => TOKEN,
    fetchImpl,
  };
  return new FeishuMessageConnector(options);
}

function replyRequest(): MessageReplyRequest {
  return {
    operation_id: "plan_synthetic_group_reply",
    account_id: "feishu_synthetic_group_user",
    target: {
      conversation_kind: "conversation",
      conversation_id: CHAT_ID,
      conversation_version: "7",
    },
    payload: {
      kind: "message.reply",
      in_reply_to_message_id: ORIGINAL_ID,
      body: "群聊合成回复",
    },
  };
}

function sendRequest(): MessageSendRequest {
  return {
    operation_id: "plan_synthetic_group_send",
    account_id: "feishu_synthetic_group_user",
    target: replyRequest().target,
    payload: {
      kind: "message.send",
      body: "群聊合成发送",
    },
  };
}

it("checks the user before one reply to the approved original message", async () => {
  const calls: Array<{
    readonly url: URL;
    readonly method: string;
    readonly authorization: string | null;
    readonly body: string | undefined;
  }> = [];
  const fetchImpl: FeishuFetch = async (input, init) => {
    const url = new URL(input);
    calls.push({
      url,
      method: init?.method ?? "GET",
      authorization: new Headers(init?.headers).get("authorization"),
      body: typeof init?.body === "string" ? init.body : undefined,
    });
    if (url.pathname === "/open-apis/authen/v1/user_info") {
      return success({ open_id: ACCOUNT_ID, name: "合成群聊用户" });
    }
    if (url.pathname === `/open-apis/im/v1/messages/${ORIGINAL_ID}/reply`) {
      return success({
        message_id: "om_synthetic_reply",
        chat_id: CHAT_ID,
      });
    }
    return Response.json({ code: 230027, data: null });
  };

  await expect(connector(fetchImpl).reply(replyRequest())).resolves.toEqual({
    kind: "accepted",
    message_id: "om_synthetic_reply",
    conversation_id: CHAT_ID,
    conversation_version: "7",
  });

  expect(calls.map((call) => `${call.method} ${call.url.pathname}`)).toEqual([
    "GET /open-apis/authen/v1/user_info",
    `POST /open-apis/im/v1/messages/${ORIGINAL_ID}/reply`,
  ]);
  expect(calls.every((call) => call.authorization === `Bearer ${TOKEN}`))
    .toBe(true);
  const posted = JSON.parse(calls[1]!.body!) as {
    readonly content: string;
    readonly msg_type: string;
    readonly uuid: string;
  };
  expect(posted.msg_type).toBe("text");
  expect(JSON.parse(posted.content)).toEqual({ text: "群聊合成回复" });
  expect(posted.uuid.length).toBeLessThanOrEqual(50);
});

it("does not inspect or reply to the original message when the subject changed", async () => {
  const paths: string[] = [];
  const fetchImpl: FeishuFetch = async (input) => {
    const path = new URL(input).pathname;
    paths.push(path);
    return success({ open_id: "ou_other_group_user" });
  };

  await expect(connector(fetchImpl).reply(replyRequest())).rejects.toMatchObject({
    code: "account_subject_mismatch",
  });
  expect(paths).toEqual(["/open-apis/authen/v1/user_info"]);
});

it("queries the known remote reply and verifies text, group, and original message", async () => {
  const body = "群聊合成回复";
  const fetchImpl: FeishuFetch = async (input) => {
    const url = new URL(input);
    if (url.pathname === "/open-apis/authen/v1/user_info") {
      return success({ open_id: ACCOUNT_ID });
    }
    if (url.pathname === "/open-apis/im/v1/messages/om_synthetic_reply") {
      expect(url.searchParams.get("user_id_type")).toBe("open_id");
      return success({
        items: [{
          message_id: "om_synthetic_reply",
          chat_id: CHAT_ID,
          msg_type: "text",
          parent_id: ORIGINAL_ID,
          body: { content: JSON.stringify({ text: body }) },
        }],
      });
    }
    return Response.json({ code: 230027, data: null });
  };

  await expect(connector(fetchImpl).query({
    operation_id: "plan_synthetic_group_reply",
    account_id: "feishu_synthetic_group_user",
    target: replyRequest().target,
    expected_message_id: "om_synthetic_reply",
    expected_in_reply_to_message_id: ORIGINAL_ID,
  })).resolves.toEqual({
    kind: "found",
    message_id: "om_synthetic_reply",
    conversation_id: CHAT_ID,
    conversation_version: "7",
    body_digest: createHash("sha256").update(body, "utf8").digest("hex"),
    in_reply_to_message_id: ORIGINAL_ID,
  });
});

it("checks the user before one ordinary text send to the approved group", async () => {
  const calls: Array<{
    readonly url: URL;
    readonly method: string;
    readonly body: string | undefined;
  }> = [];
  const fetchImpl: FeishuFetch = async (input, init) => {
    const url = new URL(input);
    calls.push({
      url,
      method: init?.method ?? "GET",
      body: typeof init?.body === "string" ? init.body : undefined,
    });
    if (url.pathname === "/open-apis/authen/v1/user_info") {
      return success({ open_id: ACCOUNT_ID });
    }
    if (url.pathname === "/open-apis/im/v1/messages") {
      return success({
        message_id: "om_synthetic_sent",
        chat_id: CHAT_ID,
      });
    }
    return Response.json({ code: 230027, data: null });
  };

  await expect(connector(fetchImpl).send(sendRequest())).resolves.toEqual({
    kind: "accepted",
    message_id: "om_synthetic_sent",
    conversation_id: CHAT_ID,
    conversation_version: "7",
  });
  expect(calls.map((call) => `${call.method} ${call.url.pathname}`)).toEqual([
    "GET /open-apis/authen/v1/user_info",
    "POST /open-apis/im/v1/messages",
  ]);
  expect(calls[1]!.url.searchParams.get("receive_id_type")).toBe("chat_id");
  const posted = JSON.parse(calls[1]!.body!) as {
    readonly receive_id: string;
    readonly content: string;
    readonly msg_type: string;
    readonly uuid: string;
  };
  expect(posted.receive_id).toBe(CHAT_ID);
  expect(posted.msg_type).toBe("text");
  expect(JSON.parse(posted.content)).toEqual({ text: "群聊合成发送" });
  expect(posted.uuid.length).toBeLessThanOrEqual(50);
});

it("does not send when the token subject differs from the approved account", async () => {
  const paths: string[] = [];
  const write = connector(async (input) => {
    paths.push(new URL(input).pathname);
    return success({ open_id: "ou_other_group_user" });
  });

  await expect(write.send(sendRequest())).rejects.toMatchObject({
    code: "account_subject_mismatch",
  });
  expect(paths).toEqual(["/open-apis/authen/v1/user_info"]);
});

it("rejects oversized text before network access", async () => {
  let calls = 0;
  const write = connector(async () => {
    calls += 1;
    return success({ open_id: ACCOUNT_ID });
  });

  const oversized: MessageReplyRequest = {
    ...replyRequest(),
    payload: {
      ...replyRequest().payload,
      body: "群".repeat(60_000),
    },
  };
  await expect(write.reply(oversized)).resolves.toEqual({
    kind: "rejected",
    code: "payload_too_large",
  });
  expect(calls).toBe(0);
});
