/**
 * SJTU IMAP 只读适配器的合成测试。
 *
 * 全部使用 fake 客户端与内存流，不连接 mail.sjtu.edu.cn，不读取真实邮箱。
 */

import { EventEmitter } from "node:events";
import { PassThrough, Readable } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import { AppError } from "../../src/contracts/errors.js";
import {
  ImapReadConnector,
  type ImapBodyNode,
  type ImapClient,
  type ImapDownload,
  type ImapFetchMessage,
  type ImapMailbox,
} from "../../src/adapters/imap/imapReadConnector.js";
import type { EmailReadWindowRequest } from "../../src/ports/emailReadConnector.js";

const AFTER = Date.parse("2026-11-07T00:00:00+08:00") / 1000;
const BEFORE = Date.parse("2026-11-13T00:00:00+08:00") / 1000;
const DAY = 24 * 60 * 60;
const UID_VALIDITY = 123456n;

interface SearchCall {
  readonly query: Readonly<Record<string, unknown>>;
  readonly options: { readonly uid: boolean };
}

interface FetchAllCall {
  readonly range: readonly number[];
  readonly query: Readonly<Record<string, unknown>>;
  readonly options: { readonly uid: boolean };
}

interface FetchOneCall {
  readonly range: number;
  readonly query: Readonly<Record<string, unknown>>;
  readonly options: { readonly uid: boolean };
}

interface DownloadCall {
  readonly range: number;
  readonly part: string;
  readonly options: {
    readonly uid: boolean;
    readonly maxBytes: number;
    readonly decodeText: boolean;
  };
}

class FakeImapClient extends EventEmitter implements ImapClient {
  authenticated: string | boolean = false;
  connectError: unknown;
  logoutError: unknown;
  mailbox: ImapMailbox = {
    path: "INBOX",
    uidValidity: UID_VALIDITY,
    exists: 42,
    readOnly: true,
  };
  searchResult: readonly number[] | false = [];
  internalDates = new Map<number, number>();
  message: ImapFetchMessage | false = false;
  downloadResult: ImapDownload | undefined;
  connectCalls = 0;
  logoutCalls = 0;
  mailboxOpenCalls: { readonly path: string; readonly readOnly: boolean }[] = [];
  searchCalls: SearchCall[] = [];
  fetchAllCalls: FetchAllCall[] = [];
  fetchOneCalls: FetchOneCall[] = [];
  downloadCalls: DownloadCall[] = [];

  async connect(): Promise<void> {
    this.connectCalls += 1;
    if (this.connectError !== undefined) {
      throw this.connectError;
    }
    this.authenticated = true;
  }

  async logout(): Promise<void> {
    this.logoutCalls += 1;
    if (this.logoutError !== undefined) {
      throw this.logoutError;
    }
  }

  async mailboxOpen(
    path: string,
    options: { readonly readOnly: boolean },
  ): Promise<ImapMailbox> {
    this.mailboxOpenCalls.push({ path, readOnly: options.readOnly });
    return this.mailbox;
  }

  async search(
    query: Readonly<Record<string, unknown>>,
    options: { readonly uid: boolean },
  ): Promise<readonly number[] | false> {
    this.searchCalls.push({ query, options });
    return this.searchResult;
  }

  async fetchAll(
    range: readonly number[],
    query: Readonly<Record<string, unknown>>,
    options: { readonly uid: boolean },
  ): Promise<readonly ImapFetchMessage[]> {
    this.fetchAllCalls.push({ range, query, options });
    return range.map((uid) => {
      const seconds = this.internalDates.get(uid);
      return {
        uid,
        ...(seconds === undefined
          ? {}
          : { internalDate: new Date(seconds * 1000) }),
      };
    });
  }

  async fetchOne(
    range: number,
    query: Readonly<Record<string, unknown>>,
    options: { readonly uid: boolean },
  ): Promise<ImapFetchMessage | false> {
    this.fetchOneCalls.push({ range, query, options });
    return this.message;
  }

  async download(
    range: number,
    part: string,
    options: DownloadCall["options"],
  ): Promise<ImapDownload | undefined> {
    this.downloadCalls.push({ range, part, options });
    return this.downloadResult;
  }
}

it("会话连接中断后读取失败，已关闭的连接不重连或再次退出", async () => {
  const client = new FakeImapClient();
  const connector = new ImapReadConnector({ client, username: "reader@example.test" });
  await connector.readSubject();
  client.emit("error", new Error("synthetic socket error"));
  await expectCode(() => connector.readSubject(), "connector_unavailable");
  client.emit("close");
  await expect(connector.close()).resolves.toBe(true);
  expect(client.connectCalls).toBe(1);
  expect(client.logoutCalls).toBe(0);
});

function request(
  overrides: Partial<EmailReadWindowRequest> = {},
): EmailReadWindowRequest {
  return {
    after_epoch_seconds: AFTER,
    before_epoch_seconds: BEFORE,
    max_messages: 20,
    label_ids: ["INBOX"],
    ...overrides,
  };
}

function textNode(part: string, extra: Partial<ImapBodyNode> = {}): ImapBodyNode {
  return { part, type: "text/plain", ...extra };
}

function message(
  structure: ImapBodyNode,
  overrides: Partial<ImapFetchMessage> = {},
): ImapFetchMessage {
  return {
    uid: 11,
    internalDate: new Date((AFTER + 60) * 1000),
    envelope: {
      subject: "Synthetic subject",
      from: [{ name: "Sender", address: "sender@example.test" }],
    },
    bodyStructure: structure,
    ...overrides,
  };
}

async function expectCode(
  action: () => Promise<unknown>,
  code: string,
): Promise<void> {
  try {
    await action();
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).code).toBe(code);
    return;
  }
  throw new Error(`expected ${code}`);
}

describe("IMAP 只读窗口", () => {
  it("readSubject 以 EXAMINE 打开 INBOX 并返回登录用户名", async () => {
    const client = new FakeImapClient();
    const connector = new ImapReadConnector({
      client,
      username: "reader@example.test",
    });
    const subject = await connector.readSubject();
    expect(subject).toEqual({
      email_address: "reader@example.test",
      messages_total: 42,
    });
    expect(client.connectCalls).toBe(1);
    expect(client.mailboxOpenCalls).toEqual([
      { path: "INBOX", readOnly: true },
    ]);
  });

  it("搜索日期带两天余量，最终按 INTERNALDATE 精确过滤并取最新", async () => {
    const client = new FakeImapClient();
    client.searchResult = [10, 11, 12, 13, 14];
    client.internalDates = new Map([
      [10, AFTER - DAY],
      [11, AFTER],
      [12, BEFORE - 1],
      [13, BEFORE],
      [14, AFTER + 10],
    ]);
    const connector = new ImapReadConnector({
      client,
      username: "reader@example.test",
    });
    const result = await connector.listWindow(request());

    const search = client.searchCalls[0];
    expect(search?.options).toEqual({ uid: true });
    expect((search?.query.since as Date).getTime()).toBe(
      (AFTER - 2 * DAY) * 1000,
    );
    expect((search?.query.before as Date).getTime()).toBe(
      (BEFORE + 2 * DAY) * 1000,
    );
    expect(client.fetchAllCalls[0]?.options).toEqual({ uid: true });
    expect(client.fetchAllCalls[0]?.query).toEqual({
      uid: true,
      internalDate: true,
    });
    expect(result.messages).toEqual([
      { remote_message_id: `${UID_VALIDITY}:12`, thread_id: "" },
      { remote_message_id: `${UID_VALIDITY}:14`, thread_id: "" },
      { remote_message_id: `${UID_VALIDITY}:11`, thread_id: "" },
    ]);
    expect(result.has_more).toBe(false);
  });

  it("同一时间按 UID 降序，超过上限时标记 has_more", async () => {
    const client = new FakeImapClient();
    client.searchResult = [1, 2, 3, 4];
    client.internalDates = new Map([
      [1, AFTER + 5],
      [2, AFTER + 5],
      [3, AFTER + 1],
      [4, AFTER + 1],
    ]);
    const connector = new ImapReadConnector({
      client,
      username: "reader@example.test",
    });
    const result = await connector.listWindow(request({ max_messages: 2 }));
    expect(result.messages.map((entry) => entry.remote_message_id)).toEqual([
      `${UID_VALIDITY}:2`,
      `${UID_VALIDITY}:1`,
    ]);
    expect(result.has_more).toBe(true);
  });

  it("候选超过单次 FETCH 时按 200 分批读取 INTERNALDATE", async () => {
    const client = new FakeImapClient();
    const uids = Array.from({ length: 450 }, (_value, index) => index + 1);
    client.searchResult = uids;
    client.internalDates = new Map(
      uids.map((uid) => [uid, AFTER + uid]),
    );
    const connector = new ImapReadConnector({
      client,
      username: "reader@example.test",
    });
    const result = await connector.listWindow(request());
    expect(client.fetchAllCalls.map((call) => call.range.length)).toEqual([
      200, 200, 50,
    ]);
    expect(result.messages).toHaveLength(20);
    expect(result.has_more).toBe(true);
  });

  it("拒绝非 INBOX、超长窗口和超量条数", async () => {
    const client = new FakeImapClient();
    const connector = new ImapReadConnector({
      client,
      username: "reader@example.test",
    });
    await expectCode(
      () => connector.listWindow(request({ label_ids: ["All Mail"] })),
      "scope_denied",
    );
    await expectCode(
      () =>
        connector.listWindow(
          request({ before_epoch_seconds: AFTER + 9 * DAY }),
        ),
      "invalid_request",
    );
    await expectCode(
      () => connector.listWindow(request({ max_messages: 21 })),
      "invalid_request",
    );
    expect(client.connectCalls).toBe(0);
  });

  it("拒绝未授予只读的邮箱和无效 UIDVALIDITY", async () => {
    const client = new FakeImapClient();
    client.mailbox = {
      path: "INBOX",
      uidValidity: UID_VALIDITY,
      exists: 1,
      readOnly: false,
    };
    const connector = new ImapReadConnector({
      client,
      username: "reader@example.test",
    });
    await expectCode(() => connector.readSubject(), "connector_response_invalid");

    const other = new FakeImapClient();
    other.mailbox = { path: "INBOX", uidValidity: 0n, exists: 1, readOnly: true };
    const second = new ImapReadConnector({
      client: other,
      username: "reader@example.test",
    });
    await expectCode(() => second.readSubject(), "connector_response_invalid");
  });

  it("认证失败映射为 reauth_required，网络失败映射为 safe_read 的 connector_unavailable", async () => {
    const auth = new FakeImapClient();
    auth.connectError = Object.assign(new Error("synthetic"), {
      authenticationFailed: true,
    });
    const first = new ImapReadConnector({
      client: auth,
      username: "reader@example.test",
    });
    await expectCode(() => first.readSubject(), "reauth_required");

    const network = new FakeImapClient();
    network.connectError = Object.assign(new Error("synthetic"), {
      code: "ECONNREFUSED",
    });
    const second = new ImapReadConnector({
      client: network,
      username: "reader@example.test",
    });
    try {
      await second.readSubject();
      throw new Error("expected connector_unavailable");
    } catch (error) {
      expect(error).toBeInstanceOf(AppError);
      expect((error as AppError).code).toBe("connector_unavailable");
      expect((error as AppError).retryClass).toBe("safe_read");
    }
  });
});

describe("IMAP 邮件读取", () => {
  it("只取内联 text/plain，附件仅记录元数据", async () => {
    const client = new FakeImapClient();
    client.message = message({
      type: "multipart/mixed",
      childNodes: [
        {
          part: "1",
          type: "multipart/alternative",
          childNodes: [
            textNode("1.1", { parameters: { charset: "utf-8" } }),
            { part: "1.2", type: "text/html" },
          ],
        },
        {
          part: "2",
          type: "application/pdf",
          disposition: "attachment",
          dispositionParameters: { filename: "report.pdf" },
          size: 4096,
        },
        {
          part: "3",
          type: "image/png",
          disposition: "inline",
          dispositionParameters: { filename: "logo.png" },
          size: 128,
        },
      ],
    }, {
      envelope: {
        subject: "Synthetic subject",
        from: [{ name: "Sender", address: "sender@example.test" }],
        to: [
          { name: "Owner", address: "owner@example.test" },
          { name: "Team", address: "team@example.test" },
        ],
        cc: [{ name: "Manager", address: "manager@example.test" }],
        messageId: "<synthetic-11@example.test>",
      },
    });
    client.downloadResult = {
      meta: { contentType: "text/plain", charset: "utf-8" },
      content: Readable.from([Buffer.from("Synthetic plain body")]),
    };
    const connector = new ImapReadConnector({
      client,
      username: "reader@example.test",
    });
    const result = await connector.readMessage(`${UID_VALIDITY}:11`);

    expect(client.fetchOneCalls[0]).toEqual({
      range: 11,
      query: {
        uid: true,
        envelope: true,
        internalDate: true,
        bodyStructure: true,
      },
      options: { uid: true },
    });
    expect(client.downloadCalls).toEqual([
      {
        range: 11,
        part: "1.1",
        options: { uid: true, maxBytes: 200 * 1024 + 1, decodeText: true },
      },
    ]);
    expect(result).toEqual({
      remote_message_id: `${UID_VALIDITY}:11`,
      thread_id: "",
      rfc_message_id: "<synthetic-11@example.test>",
      to: ["owner@example.test", "team@example.test"],
      cc: ["manager@example.test"],
      observed_at: new Date((AFTER + 60) * 1000).toISOString(),
      subject: "Synthetic subject",
      from: "Sender <sender@example.test>",
      text_plain: "Synthetic plain body",
      html_only: false,
      body_not_inlined: false,
      attachments: [
        {
          file_name: "report.pdf",
          content_type: "application/pdf",
          size_bytes: 4096,
          source_ref: "2",
        },
        {
          file_name: "logo.png",
          content_type: "image/png",
          size_bytes: 128,
          source_ref: "3",
        },
      ],
    });
  });

  it("HTML-only 不下载正文，text/plain 仅作附件时标记未内联", async () => {
    const client = new FakeImapClient();
    client.message = message({ part: "1", type: "text/html" });
    const connector = new ImapReadConnector({
      client,
      username: "reader@example.test",
    });
    const html = await connector.readMessage(`${UID_VALIDITY}:11`);
    expect(html.html_only).toBe(true);
    expect(html.text_plain).toBe("");
    expect(client.downloadCalls).toHaveLength(0);

    const attached = new FakeImapClient();
    attached.message = message({
      type: "multipart/mixed",
      childNodes: [
        textNode("1", {
          disposition: "attachment",
          dispositionParameters: { filename: "notes.txt" },
          size: 12,
        }),
      ],
    });
    const second = new ImapReadConnector({
      client: attached,
      username: "reader@example.test",
    });
    const result = await second.readMessage(`${UID_VALIDITY}:11`);
    expect(result.body_not_inlined).toBe(true);
    expect(result.html_only).toBe(false);
    expect(result.attachments).toEqual([
      {
        file_name: "notes.txt",
        content_type: "text/plain",
        size_bytes: 12,
        source_ref: "1",
      },
    ]);
    expect(attached.downloadCalls).toHaveLength(0);
  });

  it("显式读取附件时按 MIME 部件返回原始字节", async () => {
    const client = new FakeImapClient();
    const bytes = Buffer.from([0, 255, 1, 254, 128, 65]);
    client.downloadResult = {
      meta: { contentType: "application/octet-stream" },
      content: Readable.from([bytes]),
    };
    const connector = new ImapReadConnector({
      client,
      username: "reader@example.test",
    });

    const result = await connector.readAttachment({
      account_id: "synthetic-private-email",
      remote_message_id: `${UID_VALIDITY}:11`,
      source_ref: "2.1",
      max_bytes: 64,
    });

    expect(client.downloadCalls).toEqual([{
      range: 11,
      part: "2.1",
      options: { uid: true, maxBytes: 65, decodeText: false },
    }]);
    expect(Buffer.from(result.content)).toEqual(bytes);
  });

  it("取消附件读取时关闭当前部件流，后续仍可读取同一邮箱", async () => {
    const client = new FakeImapClient();
    const stream = new PassThrough();
    client.downloadResult = { content: stream };
    const connector = new ImapReadConnector({ client, username: "reader@example.test" });
    const controller = new AbortController();
    const request = {
      account_id: "synthetic-private-email", remote_message_id: `${UID_VALIDITY}:11`,
      source_ref: "2.1", max_bytes: 64,
    };
    const reading = expect(connector.readAttachment({ ...request, signal: controller.signal }))
      .rejects.toMatchObject({ name: "AbortError" });
    await vi.waitFor(() => expect(stream.listenerCount("readable")).toBeGreaterThan(0));
    stream.write(Buffer.from("partial"));
    controller.abort();
    await reading;
    expect(stream.destroyed).toBe(true);

    client.downloadResult = { content: Readable.from([Buffer.from("complete")]) };
    expect(Buffer.from((await connector.readAttachment(request)).content).toString()).toBe("complete");
    expect(client.connectCalls).toBe(1);
    expect(client.logoutCalls).toBe(0);
  });

  it("单部件 text/plain 使用部件 1，并拒绝超过正文上限的内容", async () => {
    const client = new FakeImapClient();
    client.message = message({ type: "text/plain" });
    client.downloadResult = {
      meta: { contentType: "text/plain" },
      content: Readable.from([Buffer.from("1234567890abcdef")]),
    };
    const connector = new ImapReadConnector({
      client,
      username: "reader@example.test",
      maxTextBytes: 16,
    });
    const result = await connector.readMessage(`${UID_VALIDITY}:11`);
    expect(client.downloadCalls[0]?.part).toBe("1");
    expect(result.text_plain).toBe("1234567890abcdef");

    client.downloadResult = {
      meta: { contentType: "text/plain" },
      content: Readable.from([Buffer.from("1234567890abcdefg")]),
    };
    await expectCode(
      () => connector.readMessage(`${UID_VALIDITY}:11`),
      "payload_too_large",
    );
  });

  it("UIDVALIDITY 变化、邮件消失和响应错配都停止读取", async () => {
    const client = new FakeImapClient();
    client.message = message({ type: "text/plain" });
    const connector = new ImapReadConnector({
      client,
      username: "reader@example.test",
    });
    await expectCode(
      () => connector.readMessage("999:11"),
      "precondition_failed",
    );
    expect(client.fetchOneCalls).toHaveLength(0);

    client.message = false;
    await expectCode(
      () => connector.readMessage(`${UID_VALIDITY}:11`),
      "precondition_failed",
    );

    client.message = message({ type: "text/plain" }, { uid: 12 });
    await expectCode(
      () => connector.readMessage(`${UID_VALIDITY}:11`),
      "connector_response_invalid",
    );
  });

  it("缺少 INTERNALDATE、BODYSTRUCTURE 或正文部件时拒绝响应", async () => {
    const missingDate = new FakeImapClient();
    missingDate.message = message(
      { type: "text/plain" },
      { internalDate: undefined },
    );
    const first = new ImapReadConnector({
      client: missingDate,
      username: "reader@example.test",
    });
    await expectCode(
      () => first.readMessage(`${UID_VALIDITY}:11`),
      "connector_response_invalid",
    );

    const missingStructure = new FakeImapClient();
    missingStructure.message = message(
      { type: "text/plain" },
      { bodyStructure: undefined },
    );
    const second = new ImapReadConnector({
      client: missingStructure,
      username: "reader@example.test",
    });
    await expectCode(
      () => second.readMessage(`${UID_VALIDITY}:11`),
      "connector_response_invalid",
    );

    const missingContent = new FakeImapClient();
    missingContent.message = message({ type: "text/plain" });
    const third = new ImapReadConnector({
      client: missingContent,
      username: "reader@example.test",
    });
    await expectCode(
      () => third.readMessage(`${UID_VALIDITY}:11`),
      "connector_response_invalid",
    );
  });

  it("关闭会话只调用 logout，并返回真实结果", async () => {
    const client = new FakeImapClient();
    const connector = new ImapReadConnector({
      client,
      username: "reader@example.test",
    });
    expect(await connector.close()).toBe(true);
    expect(await connector.close()).toBe(true);
    expect(client.logoutCalls).toBe(1);

    const failing = new FakeImapClient();
    failing.logoutError = new Error("synthetic");
    const second = new ImapReadConnector({
      client: failing,
      username: "reader@example.test",
    });
    expect(await second.close()).toBe(false);
    expect(await second.close()).toBe(false);
    expect(failing.logoutCalls).toBe(1);
  });
});
