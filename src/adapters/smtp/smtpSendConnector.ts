/**
 * SJTU 官方 SMTP 发信适配器（受控、单次、无自动重试）。
 *
 * 官方服务器信息（2026-11-14 核对，net.sjtu.edu.cn/info/1191/2699.htm）：
 * SMTP = mail.sjtu.edu.cn:465（SSL），用户名=完整邮箱，密码=jAccount 密码。
 *
 * 该适配器只做“把已批准的最终载荷交给 SMTP”：
 * - 主机固定为 mail.sjtu.edu.cn，端口 465，secure=true；
 * - 不读取浏览器 Cookie，不保存密码（密码由宿主运行时注入）；
 * - 不声明回执查询能力，ActionService 会落为 succeeded + unverified；
 * - 认证失败或全体收件人被拒可判定未发送；部分拒收、回执缺失与网络异常进入 unknown。
 */

import { lookup } from "node:dns/promises";
import * as nodemailer from "nodemailer";
import { AppError } from "../../contracts/errors.js";
import { decodeAttachmentContent } from "../../domain/action.js";
import type { ConnectorManifest } from "../../contracts/connector.js";
import type {
  EmailConnector,
  EmailQueryRequest,
  EmailQueryResult,
  EmailSendRequest,
  EmailSendResult,
} from "../../ports/emailConnector.js";

export const SMTP_SJTU_HOST = "mail.sjtu.edu.cn";
export const SMTP_SJTU_PORT = 465;

export const SMTP_SJTU_MANIFEST: ConnectorManifest = {
  connector_id: "smtp-sjtu",
  service: "email",
  display_name: "SJTU 官方 SMTP（单次发信）",
  auth_kind: "password",
  capabilities: ["email.send"],
  allowed_hosts: [SMTP_SJTU_HOST],
  receipt_query: false,
};

export interface SmtpSendInfo {
  readonly messageId?: string;
  readonly rejected?: readonly unknown[];
}

/** 可注入传输层：测试用伪传输，真实运行用 nodemailer。 */
export interface SmtpTransportLike {
  sendMail(options: {
    readonly from: string;
    readonly to: string;
    readonly cc?: string;
    readonly bcc?: string;
    readonly subject: string;
    readonly text: string;
    readonly headers?: Readonly<Record<string, string>> | undefined;
    readonly attachments: readonly {
      readonly filename: string;
      readonly contentType: string;
      readonly content: Buffer;
    }[];
  }): Promise<SmtpSendInfo>;
  verify?(): Promise<void>;
}

export interface SmtpSendConnectorOptions {
  readonly from: string;
  readonly transport: SmtpTransportLike;
}

/**
 * 解析主机后以 IP 连接，但 TLS 仍按官方主机名校验证书。
 *
 * 本机 DNS 的直接 resolve4/6 被拦截时，nodemailer 内置解析会超时（EDNS）；
 * 用系统 getaddrinfo（dns.lookup）解析可避免把可用的网络误判为不可达。
 */
export async function createSmtpTransport(
  user: string,
  password: string,
): Promise<SmtpTransportLike> {
  const { address } = await lookup(SMTP_SJTU_HOST);
  const transport = nodemailer.createTransport({
    host: address,
    port: SMTP_SJTU_PORT,
    secure: true,
    servername: SMTP_SJTU_HOST,
    tls: { servername: SMTP_SJTU_HOST },
    auth: { user, pass: password },
    connectionTimeout: 20_000,
    greetingTimeout: 20_000,
    socketTimeout: 60_000,
    logger: false,
    debug: false,
  });
  return {
    async verify() {
      await transport.verify();
    },
    async sendMail(options) {
      const info = await new Promise<unknown>((resolve, reject) => {
        transport.sendMail(
          {
            from: options.from,
            to: options.to,
            ...(options.cc === undefined ? {} : { cc: options.cc }),
            ...(options.bcc === undefined ? {} : { bcc: options.bcc }),
            subject: options.subject,
            text: options.text,
            ...(options.headers === undefined ? {} : { headers: options.headers }),
            attachments: options.attachments.map((attachment) => ({
              filename: attachment.filename,
              contentType: attachment.contentType,
              content: attachment.content,
            })),
          },
          (error, result) => {
            if (error !== null && error !== undefined) {
              reject(error);
              return;
            }
            resolve(result);
          },
        );
      });
      const record = info as { messageId?: unknown; rejected?: unknown };
      const result: SmtpSendInfo = {
        ...(typeof record.messageId === "string"
          ? { messageId: record.messageId }
          : {}),
        ...(Array.isArray(record.rejected)
          ? { rejected: record.rejected as readonly unknown[] }
          : {}),
      };
      return result;
    },
  };
}

function isAuthError(error: unknown): boolean {
  return error instanceof Error && "code" in error && (error.code === "EAUTH" || error.code === "AUTH");
}

function isEnvelopeRejected(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "EENVELOPE" &&
    "command" in error && error.command === "RCPT TO" &&
    "rejected" in error && Array.isArray(error.rejected) && error.rejected.length > 0;
}

export type SmtpVerifyResult =
  | { readonly kind: "ok" }
  | { readonly kind: "auth_failed" }
  | { readonly kind: "unavailable" };

export class SmtpSendConnector implements EmailConnector {
  readonly connector_id = SMTP_SJTU_MANIFEST.connector_id;
  private readonly from: string;
  private readonly transport: SmtpTransportLike;

  constructor(options: SmtpSendConnectorOptions) {
    this.from = options.from;
    this.transport = options.transport;
  }

  /** 发送前预检：只建立连接并认证，不发送邮件。 */
  async verify(): Promise<SmtpVerifyResult> {
    if (this.transport.verify === undefined) {
      return { kind: "ok" };
    }
    try {
      await this.transport.verify();
      return { kind: "ok" };
    } catch (error) {
      return isAuthError(error)
        ? { kind: "auth_failed" }
        : { kind: "unavailable" };
    }
  }

  async send(request: EmailSendRequest): Promise<EmailSendResult> {
    let info: SmtpSendInfo;
    try {
      info = await this.transport.sendMail({
        from: this.from,
        to: request.to.join(", "),
        ...(request.cc.length === 0 ? {} : { cc: request.cc.join(", ") }),
        ...(request.bcc.length === 0 ? {} : { bcc: request.bcc.join(", ") }),
        subject: request.subject,
        text: request.body,
        ...(request.in_reply_to === undefined
          ? {}
          : {
              headers: {
                "In-Reply-To": request.in_reply_to,
                References: request.in_reply_to,
              },
            }),
        attachments: request.attachments.map((attachment) => ({
          filename: attachment.file_name,
          contentType: attachment.content_type,
          content: decodeAttachmentContent(
            attachment.content,
            attachment.content_encoding ?? "utf8",
          ),
        })),
      });
    } catch (error) {
      if (isAuthError(error)) return { kind: "rejected", code: "forbidden" };
      if (isEnvelopeRejected(error)) return { kind: "rejected", code: "connector_response_invalid" };
      throw new AppError("connector_unavailable");
    }
    if ((info.rejected?.length ?? 0) > 0) throw new AppError("action_result_unknown");
    if (!info.messageId?.trim()) throw new AppError("connector_response_invalid");
    return {
      kind: "accepted",
      remote_receipt_id: info.messageId,
      remote_object_version: info.messageId,
    };
  }

  async query(request: EmailQueryRequest): Promise<EmailQueryResult> {
    void request;
    // SMTP 没有回执查询；manifest 已声明 receipt_query=false，正常不会调用。
    return { kind: "not_found" };
  }
}
