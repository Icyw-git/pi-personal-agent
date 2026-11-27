/**
 * R6 只读读取用例的离线测试。
 *
 * 使用真实临时 SQLite 存储与合成连接器；不访问 Gmail、不读取真实邮件。
 */

import { afterEach, describe, expect, it } from "vitest";
import { AppError } from "../../src/contracts/errors.js";
import {
  EmailReadService,
  renderEmailContent,
} from "../../src/application/emailReadService.js";
import type {
  EmailReadConnector,
  EmailReadMessage,
  EmailReadSubject,
  EmailReadWindowRequest,
  EmailReadWindowResult,
} from "../../src/ports/emailReadConnector.js";
import { createHarness, type Harness } from "../support/harness.js";

class StubReadConnector implements EmailReadConnector {
  readonly connector_id = "stub-readonly";
  subject = "reader@example.test";
  listResult: EmailReadWindowResult = { messages: [], has_more: false };
  readonly messages = new Map<string, EmailReadMessage | Error>();
  readonly listCalls: EmailReadWindowRequest[] = [];
  readonly readIds: string[] = [];

  async readSubject(): Promise<EmailReadSubject> {
    return { email_address: this.subject };
  }

  async listWindow(
    request: EmailReadWindowRequest,
  ): Promise<EmailReadWindowResult> {
    this.listCalls.push(request);
    return this.listResult;
  }

  async readMessage(remoteMessageId: string): Promise<EmailReadMessage> {
    this.readIds.push(remoteMessageId);
    const value = this.messages.get(remoteMessageId);
    if (value instanceof Error) {
      throw value;
    }
    if (value === undefined) {
      throw new AppError("precondition_failed");
    }
    return value;
  }

  setRefs(ids: readonly string[]): void {
    this.listResult = {
      messages: ids.map((id) => ({ remote_message_id: id, thread_id: `t-${id}` })),
      has_more: false,
    };
  }
}

function message(
  id: string,
  overrides: Partial<EmailReadMessage> = {},
): EmailReadMessage {
  return {
    remote_message_id: id,
    thread_id: `t-${id}`,
    observed_at: "2026-11-12T03:04:05.000Z",
    subject: "合成主题",
    from: "sender@example.test",
    text_plain: "合成正文",
    html_only: false,
    body_not_inlined: false,
    attachments: [],
    ...overrides,
  };
}

const REQUEST = {
  account_id: "gmail-primary",
  expected_subject: "reader@example.test",
  after_epoch_seconds: 1_700_000_000,
  before_epoch_seconds: 1_700_500_000,
  max_messages: 20,
  label_ids: ["INBOX"],
} as const;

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

describe("R6 只读读取用例", () => {
  let cleanup: Harness | undefined;

  afterEach(() => {
    cleanup?.cleanup();
    cleanup = undefined;
  });

  function setup(): {
    harness: Harness;
    connector: StubReadConnector;
    service: EmailReadService;
  } {
    const harness = createHarness();
    cleanup = harness;
    const connector = new StubReadConnector();
    const service = new EmailReadService({
      deps: harness.deps,
      connector,
      inbox: harness.services.inbox,
    });
    return { harness, connector, service };
  }

  it("把窗口内的邮件写入私密收集箱并返回不含内容的摘要", async () => {
    const { harness, connector, service } = setup();
    connector.setRefs(["m1", "m2"]);
    connector.messages.set("m1", message("m1"));
    connector.messages.set(
      "m2",
      message("m2", {
        subject: "第二封",
        text_plain: "第二封正文",
        observed_at: "2026-11-13T00:00:00.000Z",
        attachments: [
          {
            file_name: "report.pdf",
            content_type: "application/pdf",
            size_bytes: 1234,
          },
        ],
      }),
    );

    const summary = await service.readWindow(harness.actor, REQUEST);

    expect(summary.listed).toBe(2);
    expect(summary.imported).toBe(2);
    expect(summary.skipped_too_large).toBe(0);
    expect(summary.attachment_count).toBe(1);
    expect(summary.truncated).toBe(false);
    expect(summary.stopped).toBe(false);
    expect(summary.inbox_item_ids).toHaveLength(2);

    const first = harness.store.read((tx) =>
      tx.findInboxItem(summary.inbox_item_ids[0]!),
    );
    expect(first?.source.source_kind).toBe("email");
    expect(first?.source.source_id).toBe("m1");
    expect(first?.account_id).toBe("gmail-primary");
    expect(first?.source_trust).toBe("external_untrusted");
    expect(first?.sensitivity).toBe("private");
    expect(first?.content_revision).toBe(1);

    const content = harness.store.read((tx) =>
      tx.getObject(first!.content_ref).content,
    );
    expect(content).toContain("[email]");
    expect(content).toContain("subject: 合成主题");
    expect(content).toContain("合成正文");

    const secondContent = harness.store.read((tx) => {
      const item = tx.findInboxItem(summary.inbox_item_ids[1]!);
      return item === undefined ? "" : tx.getObject(item.content_ref).content;
    });
    expect(secondContent).toContain("report.pdf");
    expect(secondContent).toContain("not downloaded");

    const logs = harness.logLines.join("\n");
    expect(logs).toContain('"event":"email.read"');
    for (const secret of [
      "合成主题",
      "合成正文",
      "第二封正文",
      "reader@example.test",
      "sender@example.test",
    ]) {
      expect(logs).not.toContain(secret);
    }
  });

  it("保存标准 RFC Message-ID，供后续回复绑定原线程", async () => {
    const { harness, connector, service } = setup();
    connector.setRefs(["m1"]);
    connector.messages.set(
      "m1",
      message("m1", {
        rfc_message_id: "<source-11@example.test>",
        to: ["owner@example.test", "team@example.test"],
        cc: ["manager@example.test"],
      }),
    );

    const summary = await service.readWindow(harness.actor, REQUEST);
    const item = harness.store.read((tx) =>
      tx.findInboxItem(summary.inbox_item_ids[0]!),
    );
    const content = harness.store.read((tx) =>
      tx.getObject(item!.content_ref).content,
    );
    expect(content).toContain("rfc_message_id: <source-11@example.test>");
    expect(content).toContain(
      'to: ["owner@example.test","team@example.test"]',
    );
    expect(content).toContain('cc: ["manager@example.test"]');
  });

  it("主体不匹配时在读信前失败", async () => {
    const { harness, connector, service } = setup();
    connector.subject = "someone-else@example.test";
    connector.setRefs(["m1"]);
    connector.messages.set("m1", message("m1"));

    await expectCode(
      service.readWindow(harness.actor, REQUEST),
      "account_subject_mismatch",
    );
    expect(connector.listCalls).toHaveLength(0);
  });

  it("只允许 INBOX，超长窗口和超量条数被拒绝", async () => {
    const { harness, service } = setup();
    await expectCode(
      service.readWindow(harness.actor, { ...REQUEST, label_ids: ["SENT"] }),
      "scope_denied",
    );
    await expectCode(
      service.readWindow(harness.actor, {
        ...REQUEST,
        before_epoch_seconds: REQUEST.after_epoch_seconds + 9 * 24 * 3600,
      }),
      "invalid_request",
    );
    await expectCode(
      service.readWindow(harness.actor, { ...REQUEST, max_messages: 21 }),
      "invalid_request",
    );
    await expectCode(
      service.readWindow(harness.actor, { ...REQUEST, account_id: "a@b.test" }),
      "invalid_request",
    );
  });

  it("超过条数上限时只读第一页并标记 truncated", async () => {
    const { harness, connector, service } = setup();
    connector.setRefs(["m1", "m2", "m3"]);
    connector.messages.set("m1", message("m1"));
    connector.messages.set("m2", message("m2"));
    connector.messages.set("m3", message("m3"));

    const summary = await service.readWindow(harness.actor, {
      ...REQUEST,
      max_messages: 2,
    });
    expect(summary.listed).toBe(2);
    expect(summary.imported).toBe(2);
    expect(summary.truncated).toBe(true);
    expect(connector.readIds).toEqual(["m1", "m2"]);
  });

  it("单封过大时跳过并继续，不中断批次", async () => {
    const { harness, connector, service } = setup();
    connector.setRefs(["m1", "m2"]);
    connector.messages.set("m1", new AppError("payload_too_large"));
    connector.messages.set("m2", message("m2"));

    const summary = await service.readWindow(harness.actor, REQUEST);
    expect(summary.skipped_too_large).toBe(1);
    expect(summary.imported).toBe(1);
    expect(summary.stopped).toBe(false);
  });

  it("连接器异常时停止并记录稳定错误码", async () => {
    const { harness, connector, service } = setup();
    connector.setRefs(["m1", "m2", "m3"]);
    connector.messages.set("m1", message("m1"));
    connector.messages.set("m2", new AppError("forbidden"));
    connector.messages.set("m3", message("m3"));

    const summary = await service.readWindow(harness.actor, REQUEST);
    expect(summary.imported).toBe(1);
    expect(summary.stopped).toBe(true);
    expect(summary.stop_code).toBe("forbidden");
    expect(connector.readIds).toEqual(["m1", "m2"]);
    expect(
      harness.logLines.some(
        (line) =>
          line.includes('"event":"email.read"') &&
          line.includes('"code":"forbidden"'),
      ),
    ).toBe(true);
  });

  it("重复运行复用同一收集项，不复制内容", async () => {
    const { harness, connector, service } = setup();
    connector.setRefs(["m1"]);
    connector.messages.set("m1", message("m1"));

    const first = await service.readWindow(harness.actor, REQUEST);
    const second = await service.readWindow(harness.actor, REQUEST);

    expect(second.inbox_item_ids).toEqual(first.inbox_item_ids);
    expect(harness.store.read((tx) => tx.countObjects())).toBe(1);
  });

  it("HTML-only 与未内联正文只写占位符", async () => {
    const { harness, connector, service } = setup();
    connector.setRefs(["m1", "m2"]);
    connector.messages.set(
      "m1",
      message("m1", { subject: "HTML", text_plain: "", html_only: true }),
    );
    connector.messages.set(
      "m2",
      message("m2", { subject: "未内联", text_plain: "", body_not_inlined: true }),
    );

    const summary = await service.readWindow(harness.actor, REQUEST);
    expect(summary.html_only).toBe(1);
    const contents = summary.inbox_item_ids.map((id) =>
      harness.store.read((tx) => {
        const item = tx.findInboxItem(id);
        return item === undefined ? "" : tx.getObject(item.content_ref).content;
      }),
    );
    expect(contents[0]).toContain("HTML-only message");
    expect(contents[0]).not.toContain("<p>");
    expect(contents[1]).toContain("not inlined");
  });
});

describe("邮件信封渲染", () => {
  it("规范化头部控制字符且不写入 HTML", () => {
    const content = renderEmailContent(
      message("m9", {
        from: "first line\nsecond line",
        subject: "主题\r\n伪造头: 值",
        html_only: true,
        text_plain: "",
        attachments: [
          {
            file_name: "a\nb.pdf",
            content_type: "application/pdf",
            size_bytes: 10,
          },
        ],
      }),
    );
    expect(content).toContain("from: first line second line");
    expect(content).toContain("subject: 主题 伪造头: 值");
    expect(content).toContain("attachment: a b.pdf");
    expect(content).toContain("html_only: true");
  });
});
