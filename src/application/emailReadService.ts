/**
 * R6 一次性只读邮件读取用例。
 *
 * 在授权的固定窗口内列出最多 20 封 INBOX 邮件，逐封读取内联 text/plain，
 * 写入既有收集箱（private + external_untrusted）。不下载附件、不解析或渲染
 * HTML、不保存 token、不发送任何内容。
 *
 * 任何主体不匹配、范围不符或连接器异常都会停止本批次；返回摘要只含计数和
 * 本地收集项 id，不含邮件正文、标题、地址或远端原始响应。
 */

import { createHash } from "node:crypto";
import { AppError, toAppError, type ErrorCode } from "../contracts/errors.js";
import {
  EMAIL_READ_MAX_MESSAGES,
  parseInput,
  readEmailWindowInputSchema,
} from "../contracts/schemas.js";
import type { InboxItemId } from "../contracts/ids.js";
import type {
  EmailReadConnector,
  EmailReadMessage,
} from "../ports/emailReadConnector.js";
import type { InboxService } from "./inboxService.js";
import {
  assertContentSize,
  requireActor,
  runCommandAsync,
  type ApplicationDeps,
} from "./support.js";

/** 授权清单固定为最近 8 天以内的一次性窗口。 */
const MAX_WINDOW_SECONDS = 8 * 24 * 60 * 60;
const AUTHORIZED_LABEL = "INBOX";

export interface EmailReadServiceOptions {
  readonly deps: ApplicationDeps;
  readonly connector: EmailReadConnector;
  readonly inbox: InboxService;
}

export interface EmailReadSummary {
  readonly listed: number;
  readonly imported: number;
  readonly skipped_too_large: number;
  readonly html_only: number;
  readonly attachment_count: number;
  readonly truncated: boolean;
  readonly stopped: boolean;
  readonly stop_code?: ErrorCode | undefined;
  readonly inbox_item_ids: readonly InboxItemId[];
}

function normalizeAddress(value: string): string {
  return value.trim().toLowerCase();
}

function safeHeaderText(value: string, maxChars: number): string {
  return value
    .replace(/[\u0000-\u001f\u007f]+/gu, " ")
    .trim()
    .slice(0, maxChars);
}

function bodyOrPlaceholder(message: EmailReadMessage): string {
  if (message.html_only) {
    return "[HTML-only message: HTML body not parsed or rendered]";
  }
  if (message.body_not_inlined) {
    return "[text/plain body not inlined: not fetched]";
  }
  if (message.text_plain.trim().length === 0) {
    return "[empty text/plain body]";
  }
  return message.text_plain;
}

/** 渲染为纯文本信封；附件只记录元数据，正文保持原始 text/plain。 */
export function renderEmailContent(message: EmailReadMessage): string {
  const lines = [
    "[email]",
    `message_id: ${message.remote_message_id}`,
    `thread_id: ${message.thread_id.length > 0 ? message.thread_id : "(none)"}`,
    ...(message.rfc_message_id === undefined
      ? []
      : [`rfc_message_id: ${message.rfc_message_id}`]),
    ...(message.to === undefined || message.to.length === 0
      ? []
      : [`to: ${JSON.stringify(message.to)}`]),
    ...(message.cc === undefined || message.cc.length === 0
      ? []
      : [`cc: ${JSON.stringify(message.cc)}`]),
    `date: ${message.observed_at}`,
    `from: ${safeHeaderText(message.from, 500)}`,
    `subject: ${safeHeaderText(message.subject, 500)}`,
    `attachments: ${message.attachments.length}`,
    `attachment_sources: ${JSON.stringify(message.attachments.map((attachment) => ({
      file_name: safeHeaderText(attachment.file_name, 200),
      content_type: safeHeaderText(attachment.content_type, 128),
      size_bytes: attachment.size_bytes,
      ...(attachment.source_ref === undefined
        ? {}
        : { source_ref: attachment.source_ref }),
    })))}`,
    ...message.attachments.map(
      (attachment) =>
        `attachment: ${safeHeaderText(attachment.file_name, 200)} ` +
        `(${safeHeaderText(attachment.content_type, 128)}, ` +
        `${attachment.size_bytes} bytes; not downloaded)`,
    ),
    `html_only: ${message.html_only ? "true" : "false"}`,
    `body_not_inlined: ${message.body_not_inlined ? "true" : "false"}`,
    "---",
    bodyOrPlaceholder(message),
  ];
  return lines.join("\n");
}

function requestIdFor(
  accountId: string,
  message: EmailReadMessage,
): string {
  const digest = createHash("sha256")
    .update(
      JSON.stringify([
        accountId,
        message.remote_message_id,
        message.observed_at,
      ]),
      "utf8",
    )
    .digest("hex");
  return `r6-${digest.slice(0, 48)}`;
}

export class EmailReadService {
  constructor(private readonly options: EmailReadServiceOptions) {}

  async readWindow(actor: unknown, input: unknown): Promise<EmailReadSummary> {
    requireActor(actor);
    const parsedInput = parseInput(readEmailWindowInputSchema, input);
    if (
      parsedInput.before_epoch_seconds - parsedInput.after_epoch_seconds >
      MAX_WINDOW_SECONDS
    ) {
      throw new AppError("invalid_request", "读取窗口超过允许范围");
    }
    if (parsedInput.max_messages > EMAIL_READ_MAX_MESSAGES) {
      throw new AppError("invalid_request", "读取条数超过允许范围");
    }
    if (parsedInput.label_ids[0] !== AUTHORIZED_LABEL) {
      throw new AppError("scope_denied", "只允许读取 INBOX");
    }

    const expectedSubject = normalizeAddress(parsedInput.expected_subject);

    return runCommandAsync(this.options.deps, "readEmailWindow", async () => {
      const { connector, inbox, deps } = this.options;

      const subject = await connector.readSubject();
      if (normalizeAddress(subject.email_address) !== expectedSubject) {
        throw new AppError("account_subject_mismatch");
      }

      const listed = await connector.listWindow({
        after_epoch_seconds: parsedInput.after_epoch_seconds,
        before_epoch_seconds: parsedInput.before_epoch_seconds,
        max_messages: parsedInput.max_messages,
        label_ids: [AUTHORIZED_LABEL],
      });
      const refs = listed.messages.slice(0, parsedInput.max_messages);
      const truncated =
        listed.has_more || listed.messages.length > refs.length;

      let imported = 0;
      let skippedTooLarge = 0;
      let htmlOnly = 0;
      let attachmentCount = 0;
      let stopped = false;
      let stopCode: ErrorCode | undefined;
      const inboxItemIds: InboxItemId[] = [];

      for (const ref of refs) {
        let message: EmailReadMessage;
        try {
          message = await connector.readMessage(ref.remote_message_id);
        } catch (error) {
          const appError = toAppError(error);
          if (appError.code === "payload_too_large") {
            skippedTooLarge += 1;
            continue;
          }
          stopped = true;
          stopCode = appError.code;
          break;
        }

        if (message.remote_message_id !== ref.remote_message_id) {
          stopped = true;
          stopCode = "connector_response_invalid";
          break;
        }
        if (message.html_only) {
          htmlOnly += 1;
        }
        attachmentCount += message.attachments.length;

        const content = renderEmailContent(message);
        try {
          assertContentSize(content, deps.limits);
        } catch (error) {
          const appError = toAppError(error);
          if (appError.code === "payload_too_large") {
            skippedTooLarge += 1;
            continue;
          }
          throw appError;
        }

        try {
          const item = inbox.captureExternal(actor, {
            request_id: requestIdFor(parsedInput.account_id, message),
            content,
            account_id: parsedInput.account_id,
            source_kind: "email",
            source_id: message.remote_message_id,
            content_revision: 1,
            observed_at: message.observed_at,
          });
          inboxItemIds.push(item.inbox_item_id);
          imported += 1;
        } catch (error) {
          stopped = true;
          stopCode = toAppError(error).code;
          break;
        }
      }

      const logFields = {
        count: imported,
        attachment_count: attachmentCount,
      };
      if (stopped) {
        deps.logger.warn("email.read", {
          ...logFields,
          ...(stopCode === undefined ? {} : { code: stopCode }),
        });
      } else {
        deps.logger.info("email.read", logFields);
      }

      return {
        listed: refs.length,
        imported,
        skipped_too_large: skippedTooLarge,
        html_only: htmlOnly,
        attachment_count: attachmentCount,
        truncated,
        stopped,
        ...(stopCode === undefined ? {} : { stop_code: stopCode }),
        inbox_item_ids: inboxItemIds,
      };
    });
  }
}
