/**
 * 邮件连接器端口。
 *
 * 端口只暴露类型化的发送与查询；地址、正文和附件内容仅在私密链路内出现。
 * 连接器返回值是数据，不是授权：调用方仍需自行核验版本并处理 unknown。
 */

import type { ErrorCode } from "../contracts/errors.js";

export interface EmailAttachmentPayload {
  readonly file_name: string;
  readonly content_type: string;
  readonly content: string;
  /** 缺省按 UTF-8 读取，兼容旧调用方。 */
  readonly content_encoding?: "utf8" | "base64" | undefined;
}

export interface EmailSendRequest {
  readonly operation_id: string;
  readonly account_id: string;
  readonly to: readonly string[];
  readonly cc: readonly string[];
  readonly bcc: readonly string[];
  readonly subject: string;
  readonly body: string;
  readonly thread_id?: string | undefined;
  readonly in_reply_to?: string | undefined;
  readonly attachments: readonly EmailAttachmentPayload[];
}

export type EmailSendResult =
  | {
      readonly kind: "accepted";
      readonly remote_receipt_id: string;
      readonly remote_object_version: string;
    }
  | { readonly kind: "rejected"; readonly code: ErrorCode };

export interface EmailQueryRequest {
  readonly operation_id: string;
  readonly account_id: string;
  readonly remote_receipt_id?: string | undefined;
}

export type EmailQueryResult =
  | {
      readonly kind: "found";
      readonly remote_receipt_id: string;
      readonly remote_object_version: string;
    }
  | { readonly kind: "not_found" }
  | { readonly kind: "failed"; readonly code: ErrorCode };

export interface EmailConnector {
  readonly connector_id: string;
  send(request: EmailSendRequest): Promise<EmailSendResult>;
  query(request: EmailQueryRequest): Promise<EmailQueryResult>;
}
