/**
 * SMTP 发信适配器（离线）：注入伪传输，不连接真实 SMTP。
 */

import { describe, expect, it } from "vitest";
import { AppError } from "../../src/contracts/errors.js";
import type { EmailSendRequest } from "../../src/ports/emailConnector.js";
import {
  SMTP_SJTU_HOST,
  SMTP_SJTU_MANIFEST,
  SmtpSendConnector,
  type SmtpSendInfo,
  type SmtpTransportLike,
} from "../../src/adapters/smtp/smtpSendConnector.js";

function request(overrides: Partial<EmailSendRequest> = {}): EmailSendRequest {
  return {
    operation_id: "op_test_0001",
    account_id: "sjtu_smtp_real",
    to: ["recipient@example.edu"],
    cc: [],
    bcc: [],
    subject: "合成主题：报告提交",
    body: "合成正文",
    attachments: [
      {
        file_name: "report.txt",
        content_type: "text/plain",
        content: "附件内容",
      },
    ],
    ...overrides,
  };
}

class FakeTransport implements SmtpTransportLike {
  readonly calls: Parameters<SmtpTransportLike["sendMail"]>[0][] = [];
  private readonly outcome: "ok" | "auth" | "no-id" | "partial" | "rejected" | "throw";
  readonly verifyOutcome: "ok" | "auth" | "throw";

  constructor(
    outcome: FakeTransport["outcome"],
    verifyOutcome: "ok" | "auth" | "throw" = "ok",
  ) {
    this.outcome = outcome;
    this.verifyOutcome = verifyOutcome;
  }

  async verify(): Promise<void> {
    if (this.verifyOutcome === "auth") {
      const error = new Error("Invalid login") as Error & { code: string };
      error.code = "EAUTH";
      throw error;
    }
    if (this.verifyOutcome === "throw") {
      throw new Error("connect ECONNREFUSED");
    }
  }

  async sendMail(
    options: Parameters<SmtpTransportLike["sendMail"]>[0],
  ): Promise<SmtpSendInfo> {
    this.calls.push(options);
    switch (this.outcome) {
      case "ok":
        return { messageId: "<synthetic@mail.sjtu.edu.cn>" };
      case "auth": {
        const error = new Error("Invalid login") as Error & { code: string };
        error.code = "EAUTH";
        throw error;
      }
      case "no-id":
        return {};
      case "partial":
        return { messageId: "<id@x>", rejected: ["bad@example.test"] };
      case "rejected":
        throw Object.assign(new Error("synthetic envelope rejection"), {
          code: "EENVELOPE", command: "RCPT TO", rejected: ["bad@example.test"],
        });
      case "throw":
        throw new Error("connect ETIMEDOUT");
    }
  }
}

describe("SJTU SMTP 适配器", () => {
  it("manifest 固定官方主机、仅 email.send、无回执查询", () => {
    expect(SMTP_SJTU_MANIFEST.allowed_hosts).toEqual([SMTP_SJTU_HOST]);
    expect(SMTP_SJTU_MANIFEST.capabilities).toEqual(["email.send"]);
    expect(SMTP_SJTU_MANIFEST.receipt_query).toBe(false);
  });

  it("把已批准载荷映射为 SMTP 邮件并保留附件与回复头", async () => {
    const transport = new FakeTransport("ok");
    const connector = new SmtpSendConnector({
      from: "sender@example.edu",
      transport,
    });
    const result = await connector.send(request({
      in_reply_to: "<source-11@example.test>",
    }));
    expect(result).toEqual({
      kind: "accepted",
      remote_receipt_id: "<synthetic@mail.sjtu.edu.cn>",
      remote_object_version: "<synthetic@mail.sjtu.edu.cn>",
    });
    const call = transport.calls[0];
    expect(call?.from).toBe("sender@example.edu");
    expect(call?.to).toBe("recipient@example.edu");
    expect(call?.subject).toBe("合成主题：报告提交");
    expect(call?.headers).toEqual({
      "In-Reply-To": "<source-11@example.test>",
      References: "<source-11@example.test>",
    });
    expect(call?.attachments[0]?.filename).toBe("report.txt");
    expect(call?.attachments[0]?.content.toString("utf8")).toBe("附件内容");
  });

  it("认证失败视为未发送（rejected），网络错误抛错转 unknown", async () => {
    const auth = new SmtpSendConnector({
      from: "sender@example.edu",
      transport: new FakeTransport("auth"),
    });
    expect(await auth.send(request())).toEqual({
      kind: "rejected",
      code: "forbidden",
    });

    const network = new SmtpSendConnector({
      from: "sender@example.edu",
      transport: new FakeTransport("throw"),
    });
    await expect(network.send(request())).rejects.toBeInstanceOf(AppError);
  });

  it("缺少 messageId 或只有部分收件人被拒时交由原计划核对", async () => {
    const noId = new SmtpSendConnector({
      from: "a@sjtu.edu.cn",
      transport: new FakeTransport("no-id"),
    });
    await expect(noId.send(request())).rejects.toMatchObject({ code: "connector_response_invalid" });

    const partial = new SmtpSendConnector({
      from: "a@sjtu.edu.cn",
      transport: new FakeTransport("partial"),
    });
    await expect(partial.send(request({ cc: ["bad@example.test"] })))
      .rejects.toMatchObject({ code: "action_result_unknown" });
  });

  it("全体收件人在 SMTP 信封阶段被拒时记录明确失败", async () => {
    const rejected = new SmtpSendConnector({
      from: "a@sjtu.edu.cn",
      transport: new FakeTransport("rejected"),
    });
    expect(await rejected.send(request({ to: ["bad@example.test"] }))).toEqual({
      kind: "rejected",
      code: "connector_response_invalid",
    });
  });

  it("发送前预检区分认证失败与网络不可用", async () => {
    const ok = new SmtpSendConnector({
      from: "a@sjtu.edu.cn",
      transport: new FakeTransport("ok", "ok"),
    });
    expect(await ok.verify()).toEqual({ kind: "ok" });

    const auth = new SmtpSendConnector({
      from: "a@sjtu.edu.cn",
      transport: new FakeTransport("ok", "auth"),
    });
    expect(await auth.verify()).toEqual({ kind: "auth_failed" });

    const network = new SmtpSendConnector({
      from: "a@sjtu.edu.cn",
      transport: new FakeTransport("ok", "throw"),
    });
    expect(await network.verify()).toEqual({ kind: "unavailable" });
  });

  it("SMTP 不提供回执查询", async () => {
    const connector = new SmtpSendConnector({
      from: "a@sjtu.edu.cn",
      transport: new FakeTransport("ok"),
    });
    await expect(
      connector.query({ operation_id: "op_test_0001", account_id: "a" }),
    ).resolves.toEqual({ kind: "not_found" });
  });
});
