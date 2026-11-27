/**
 * Gmail 只读适配器的离线契约测试。
 *
 * 全部使用注入的 fetch 与合成邮件；不访问网络、真实账户或用户数据。
 */

import { describe, expect, it } from "vitest";
import { AppError } from "../../src/contracts/errors.js";
import {
  GmailReadConnector,
  decodeRfc2047,
} from "../../src/adapters/gmail/gmailReadConnector.js";

interface Call {
  readonly url: string;
  readonly init: RequestInit | undefined;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function b64url(value: string): string {
  return Buffer.from(value, "utf8").toString("base64url");
}

function makeConnector(
  handler: (call: Call) => Response,
  overrides: Partial<ConstructorParameters<typeof GmailReadConnector>[0]> = {},
): { connector: GmailReadConnector; calls: Call[] } {
  const calls: Call[] = [];
  const connector = new GmailReadConnector({
    accessToken: () => "synthetic-access-token",
    fetchImpl: async (input, init) => {
      const call = { url: input, init };
      calls.push(call);
      return handler(call);
    },
    retryDelayMs: 1,
    sleep: async () => {},
    ...overrides,
  });
  return { connector, calls };
}

function expectCode(promise: Promise<unknown>, code: string): Promise<void> {
  return promise.then(
    () => {
      throw new Error(`expected ${code}`);
    },
    (error: unknown) => {
      expect(error).toBeInstanceOf(AppError);
      expect((error as AppError).code).toBe(code);
    },
  );
}

describe("Gmail 只读适配器：主体", () => {
  it("只调用 profile 接口并携带 Bearer token", async () => {
    const { connector, calls } = makeConnector(() =>
      jsonResponse({ emailAddress: "reader@example.test", messagesTotal: 42 }),
    );
    const subject = await connector.readSubject();

    expect(subject).toEqual({
      email_address: "reader@example.test",
      messages_total: 42,
    });
    expect(calls).toHaveLength(1);
    const call = calls[0];
    expect(call?.url).toBe(
      "https://gmail.googleapis.com/gmail/v1/users/me/profile",
    );
    expect(call?.init?.method).toBe("GET");
    expect(call?.init?.redirect).toBe("error");
    expect(call?.init?.headers).toMatchObject({
      authorization: "Bearer synthetic-access-token",
    });
  });

  it("拒绝控制字符或空地址的响应", async () => {
    const { connector } = makeConnector(() =>
      jsonResponse({ emailAddress: "bad\naddress@example.test" }),
    );
    await expectCode(connector.readSubject(), "connector_response_invalid");
  });

  it("无 token 时不发起请求", async () => {
    const { connector, calls } = makeConnector(() => jsonResponse({}), {
      accessToken: () => "",
    });
    await expectCode(connector.readSubject(), "reauth_required");
    expect(calls).toHaveLength(0);
  });
});

describe("Gmail 只读适配器：窗口列表", () => {
  it("使用 epoch 秒、INBOX 标签且不包含垃圾箱", async () => {
    const { connector, calls } = makeConnector(() =>
      jsonResponse({
        messages: [
          { id: "m1", threadId: "t1" },
          { id: "m1", threadId: "t1" },
          { id: "m2", threadId: "t2" },
        ],
        nextPageToken: "next-page",
      }),
    );
    const result = await connector.listWindow({
      after_epoch_seconds: 1_700_000_000,
      before_epoch_seconds: 1_700_500_000,
      max_messages: 20,
      label_ids: ["INBOX"],
    });

    const url = new URL(calls[0]?.url ?? "");
    expect(url.pathname).toBe("/gmail/v1/users/me/messages");
    expect(url.searchParams.get("maxResults")).toBe("20");
    expect(url.searchParams.get("q")).toBe(
      "after:1700000000 before:1700500000",
    );
    expect(url.searchParams.getAll("labelIds")).toEqual(["INBOX"]);
    expect(url.searchParams.get("includeSpamTrash")).toBe("false");
    expect(url.searchParams.has("pageToken")).toBe(false);
    expect(result.messages).toEqual([
      { remote_message_id: "m1", thread_id: "t1" },
      { remote_message_id: "m2", thread_id: "t2" },
    ]);
    expect(result.has_more).toBe(true);
  });

  it("拒绝反向或过长的窗口参数", async () => {
    const { connector } = makeConnector(() => jsonResponse({}));
    await expectCode(
      connector.listWindow({
        after_epoch_seconds: 20,
        before_epoch_seconds: 10,
        max_messages: 20,
        label_ids: ["INBOX"],
      }),
      "invalid_request",
    );
    await expectCode(
      connector.listWindow({
        after_epoch_seconds: 10,
        before_epoch_seconds: 20,
        max_messages: 501,
        label_ids: ["INBOX"],
      }),
      "invalid_request",
    );
  });

  it("把 401/429/5xx 映射为稳定错误码，并对 429 做一次有界重试", async () => {
    const { connector: unauthorized } = makeConnector(() =>
      jsonResponse({}, 401),
    );
    await expectCode(
      unauthorized.listWindow({
        after_epoch_seconds: 10,
        before_epoch_seconds: 20,
        max_messages: 20,
        label_ids: ["INBOX"],
      }),
      "reauth_required",
    );

    const sleeps: number[] = [];
    let attempts = 0;
    const { connector: throttled, calls } = makeConnector(
      () => {
        attempts += 1;
        return jsonResponse({}, 429);
      },
      {
        sleep: async (milliseconds) => {
          sleeps.push(milliseconds);
        },
      },
    );
    await expectCode(
      throttled.listWindow({
        after_epoch_seconds: 10,
        before_epoch_seconds: 20,
        max_messages: 20,
        label_ids: ["INBOX"],
      }),
      "connector_unavailable",
    );
    expect(attempts).toBe(2);
    expect(calls).toHaveLength(2);
    expect(sleeps).toEqual([1]);
  });
});

describe("Gmail 只读适配器：单封读取", () => {
  it("提取嵌套 text/plain、解码主题并只收集附件元数据", async () => {
    const { connector, calls } = makeConnector(() =>
      jsonResponse({
        id: "m1",
        threadId: "t1",
        internalDate: "1763000000000",
        payload: {
          mimeType: "multipart/mixed",
          headers: [
            { name: "Subject", value: "=?UTF-8?B?5ZCI5oiQ5Li76aKY?=" },
            { name: "From", value: "sender@example.test" },
            { name: "Message-ID", value: "<synthetic-m1@example.test>" },
            {
              name: "To",
              value: "\"Owner, Work\" <owner@example.test>, team@example.test",
            },
            { name: "Cc", value: "manager@example.test" },
          ],
          parts: [
            {
              mimeType: "multipart/alternative",
              parts: [
                { mimeType: "text/plain", body: { data: b64url("合成正文") } },
                {
                  mimeType: "text/html",
                  body: { data: b64url("<p>HTML 不应被解析</p>") },
                },
              ],
            },
            {
              mimeType: "application/pdf",
              filename: "report.pdf",
              body: { attachmentId: "att-1", size: 1234 },
            },
            {
              mimeType: "image/png",
              filename: "chart.png",
              body: { attachmentId: "att-2", size: 88 },
            },
          ],
        },
      }),
    );

    const message = await connector.readMessage("m1");
    const url = new URL(calls[0]?.url ?? "");
    expect(url.pathname).toBe("/gmail/v1/users/me/messages/m1");
    expect(url.searchParams.get("format")).toBe("full");
    expect(message.remote_message_id).toBe("m1");
    expect(message.thread_id).toBe("t1");
    expect(message.rfc_message_id).toBe("<synthetic-m1@example.test>");
    expect(message.to).toEqual(["owner@example.test", "team@example.test"]);
    expect(message.cc).toEqual(["manager@example.test"]);
    expect(message.observed_at).toBe(
      new Date(1_763_000_000_000).toISOString(),
    );
    expect(message.subject).toBe("合成主题");
    expect(message.from).toBe("sender@example.test");
    expect(message.text_plain).toBe("合成正文");
    expect(message.html_only).toBe(false);
    expect(message.body_not_inlined).toBe(false);
    expect(message.attachments).toEqual([
      {
        file_name: "report.pdf",
        content_type: "application/pdf",
        size_bytes: 1234,
        source_ref: "att-1",
      },
      {
        file_name: "chart.png",
        content_type: "image/png",
        size_bytes: 88,
        source_ref: "att-2",
      },
    ]);
    expect(calls).toHaveLength(1);
  });

  it("HTML-only 与未内联正文都被标记，且不返回 HTML", async () => {
    const { connector } = makeConnector(() =>
      jsonResponse({
        id: "m2",
        threadId: "t2",
        internalDate: "1763000000000",
        payload: {
          mimeType: "multipart/alternative",
          parts: [
            {
              mimeType: "text/html",
              body: { data: b64url("<p>secret html</p>") },
            },
          ],
        },
      }),
    );
    const htmlOnly = await connector.readMessage("m2");
    expect(htmlOnly.html_only).toBe(true);
    expect(htmlOnly.text_plain).toBe("");
    expect(htmlOnly.body_not_inlined).toBe(false);

    const { connector: notInlined } = makeConnector(() =>
      jsonResponse({
        id: "m3",
        threadId: "t3",
        internalDate: "1763000000000",
        payload: {
          mimeType: "text/plain",
          body: { attachmentId: "body-1", size: 999 },
        },
      }),
    );
    const message = await notInlined.readMessage("m3");
    expect(message.body_not_inlined).toBe(true);
    expect(message.text_plain).toBe("");
    expect(message.attachments).toEqual([]);
  });

  it("正文超过上限时返回 payload_too_large", async () => {
    const { connector } = makeConnector(
      () =>
        jsonResponse({
          id: "m4",
          threadId: "t4",
          internalDate: "1763000000000",
          payload: {
            mimeType: "text/plain",
            body: { data: b64url("123456789") },
          },
        }),
      { maxTextBytes: 4 },
    );
    await expectCode(connector.readMessage("m4"), "payload_too_large");
  });

  it("缺少 internalDate 时拒绝响应", async () => {
    const { connector } = makeConnector(() =>
      jsonResponse({ id: "m5", threadId: "t5", payload: {} }),
    );
    await expectCode(connector.readMessage("m5"), "connector_response_invalid");
  });

  it("只按显式附件引用读取二进制并保留原始字节", async () => {
    const bytes = Buffer.from([0, 255, 1, 254, 128]);
    const { connector, calls } = makeConnector(() =>
      jsonResponse({
        data: bytes.toString("base64url"),
        size: bytes.length,
      }),
    );

    const result = await connector.readAttachment({
      account_id: "synthetic-account",
      remote_message_id: "m-attachment",
      source_ref: "att/one",
      max_bytes: 1024,
    });

    expect(Buffer.from(result.content)).toEqual(bytes);
    const url = new URL(calls[0]?.url ?? "");
    expect(url.pathname).toBe(
      "/gmail/v1/users/me/messages/m-attachment/attachments/att%2Fone",
    );
    expect(calls).toHaveLength(1);
  });

  it("停止时取消 Gmail 的在途请求且不重试", async () => {
    let markStarted!: (signal: AbortSignal) => void;
    const started = new Promise<AbortSignal>((resolve) => { markStarted = resolve; });
    let calls = 0;
    const { connector } = makeConnector(() => jsonResponse({}), {
      fetchImpl: async (_url, init) => {
        calls += 1;
        if (init?.signal == null) throw new Error("missing signal");
        const signal = init.signal;
        markStarted(signal);
        return new Promise((_, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason), { once: true });
        });
      },
    });
    const controller = new AbortController();
    const reading = expect(connector.readAttachment({
      account_id: "synthetic-account", remote_message_id: "message", source_ref: "part", max_bytes: 1024,
      signal: controller.signal,
    })).rejects.toMatchObject({ name: "AbortError" });
    const requestSignal = await started;
    controller.abort();
    await reading;
    expect(requestSignal.aborted).toBe(true);
    expect(calls).toBe(1);
  });
});

describe("RFC 2047 解码", () => {
  it("支持 B 与 Q 编码，未知格式保持原文", () => {
    expect(decodeRfc2047("=?UTF-8?B?5ZCI5oiQ?=")).toBe("合成");
    expect(decodeRfc2047("=?ISO-8859-1?Q?caf=E9?=")).toBe("café");
    expect(decodeRfc2047("plain subject")).toBe("plain subject");
    expect(decodeRfc2047("=?x-unknown?Z?abc?=")).toBe("=?x-unknown?Z?abc?=");
  });
});
