/**
 * Gmail 官方 API 只读适配器。
 *
 * 只调用 users.getProfile、users.messages.list、users.messages.get，以及用户
 * 明确要求随回复/转发时对单个附件调用 users.messages.attachments.get；
 * 不调用 send、modify、trash、delete 或任何设置接口。
 * 正文只提取内联的 text/plain；HTML 不解析、不渲染，邮件读取不自动下载附件。
 * token 由调用方注入，本适配器不读取环境变量、文件或浏览器 Cookie。
 */

import { z } from "zod";
import { AppError } from "../../contracts/errors.js";
import type {
  EmailAttachmentBytes,
  EmailAttachmentReadRequest,
  EmailAttachmentReader,
  EmailAttachmentMetadata,
  EmailReadConnector,
  EmailReadMessage,
  EmailReadMessageRef,
  EmailReadSubject,
  EmailReadWindowRequest,
  EmailReadWindowResult,
} from "../../ports/emailReadConnector.js";

const GMAIL_BASE_URL = "https://gmail.googleapis.com";
const GMAIL_PROFILE_PATH = "/gmail/v1/users/me/profile";
const GMAIL_MESSAGES_PATH = "/gmail/v1/users/me/messages";
const MAX_ID_CHARS = 256;
const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const DEFAULT_MAX_TEXT_BYTES = 200 * 1024;
const DEFAULT_RETRY_COUNT = 1;
const DEFAULT_RETRY_DELAY_MS = 500;

export type GmailFetch = (
  input: string,
  init?: RequestInit,
) => Promise<Response>;

export interface GmailReadConnectorOptions {
  /** 只从内存读取；返回空串表示已撤销或过期。 */
  readonly accessToken: () => string | Promise<string>;
  readonly fetchImpl?: GmailFetch | undefined;
  readonly baseUrl?: string | undefined;
  readonly timeoutMs?: number | undefined;
  readonly maxResponseBytes?: number | undefined;
  readonly maxTextBytes?: number | undefined;
  readonly retryCount?: number | undefined;
  readonly retryDelayMs?: number | undefined;
  readonly sleep?: ((milliseconds: number) => Promise<void>) | undefined;
}

interface GmailPart {
  readonly partId?: string | undefined;
  readonly mimeType?: string | undefined;
  readonly filename?: string | undefined;
  readonly headers?: readonly { readonly name: string; readonly value: string }[] | undefined;
  readonly body?:
    | {
        readonly attachmentId?: string | undefined;
        readonly size?: number | undefined;
        readonly data?: string | undefined;
      }
    | undefined;
  readonly parts?: readonly GmailPart[] | undefined;
}

const headerSchema = z.object({
  name: z.string(),
  value: z.string(),
});

const bodySchema = z.object({
  attachmentId: z.string().optional(),
  size: z.number().optional(),
  data: z.string().optional(),
});

const gmailPartSchema: z.ZodType<GmailPart> = z.lazy(() =>
  z.object({
    partId: z.string().optional(),
    mimeType: z.string().optional(),
    filename: z.string().optional(),
    headers: z.array(headerSchema).optional(),
    body: bodySchema.optional(),
    parts: z.array(gmailPartSchema).optional(),
  }),
);

const profileSchema = z.object({
  emailAddress: z.string(),
  messagesTotal: z.number().int().nonnegative().optional(),
});

const messageRefSchema = z.object({
  id: z.string(),
  threadId: z.string(),
});

const listSchema = z.object({
  messages: z.array(messageRefSchema).optional(),
  nextPageToken: z.string().optional(),
  resultSizeEstimate: z.number().int().nonnegative().optional(),
});

const messageSchema = z.object({
  id: z.string(),
  threadId: z.string(),
  internalDate: z.string().optional(),
  payload: gmailPartSchema.optional(),
});

const attachmentSchema = z.object({
  data: z.string().optional(),
  size: z.number().int().nonnegative().optional(),
});

function isControlFree(value: string, maxChars: number): boolean {
  return (
    value.length >= 1 &&
    value.length <= maxChars &&
    !/[\u0000-\u001f\u007f]/u.test(value)
  );
}

function assertRemoteId(value: string): string {
  if (!isControlFree(value, MAX_ID_CHARS)) {
    throw new AppError("connector_response_invalid");
  }
  return value;
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

function httpError(status: number): AppError {
  if (status === 401) {
    return new AppError("reauth_required");
  }
  if (status === 403) {
    return new AppError("forbidden");
  }
  if (status === 404) {
    return new AppError("precondition_failed", "远端对象不存在");
  }
  if (status === 429 || status >= 500) {
    return new AppError("connector_unavailable", undefined, "safe_read");
  }
  if (status >= 400) {
    return new AppError("invalid_request");
  }
  return new AppError("connector_response_invalid");
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new AppError("connector_response_invalid");
  }
}

function parseSchema<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    throw new AppError("connector_response_invalid");
  }
  return parsed.data;
}

function headerValue(part: GmailPart | undefined, name: string): string {
  const wanted = name.toLowerCase();
  for (const header of part?.headers ?? []) {
    if (header.name.toLowerCase() === wanted) {
      return header.value;
    }
  }
  return "";
}

function oneLine(value: string, maxChars = 500): string {
  return decodeRfc2047(value)
    .replace(/[\r\n]+/gu, " ")
    .trim()
    .slice(0, maxChars);
}

function rfcMessageId(value: string): string | undefined {
  const trimmed = value.trim();
  return /^<[^<>\s]+@[^<>\s]+>$/u.test(trimmed) && trimmed.length <= 998
    ? trimmed
    : undefined;
}

/** Keep only bare addresses from an RFC mailbox list; never relay display names. */
function mailboxAddresses(value: string): readonly string[] {
  const tokens: string[] = [];
  let token = "";
  let quoted = false;
  let angle = 0;
  let escaped = false;
  const flush = (): void => {
    const trimmed = token.trim();
    token = "";
    if (trimmed.length === 0) return;
    const bracketed = /<([^<>]+)>/u.exec(trimmed)?.[1]?.trim();
    const address = (bracketed ?? trimmed).toLowerCase();
    if (
      address.length > 0 &&
      address.length <= 320 &&
      address.includes("@") &&
      !/[\u0000-\u0020\u007f,;<>]/u.test(address)
    ) {
      tokens.push(address);
    }
  };
  for (const character of decodeRfc2047(value)) {
    if (escaped) {
      token += character;
      escaped = false;
      continue;
    }
    if (character === "\\" && quoted) {
      escaped = true;
      token += character;
      continue;
    }
    if (character === "\"") {
      quoted = !quoted;
      token += character;
      continue;
    }
    if (!quoted && character === "<") angle += 1;
    if (!quoted && character === ">") angle = Math.max(0, angle - 1);
    if (!quoted && angle === 0 && character === ",") {
      flush();
      continue;
    }
    token += character;
  }
  flush();
  return [...new Set(tokens)].slice(0, 32);
}

/**
 * 最小 RFC 2047 解码：支持 B/Q 编码与 UTF-8、US-ASCII、ISO-8859-1。
 * 未知字符集或格式不完整时保留原文，不猜测、不吞掉内容。
 */
export function decodeRfc2047(value: string): string {
  return value.replace(
    /=\?([^?\s]+)\?([bBqQ])\?([^?\s]*)\?=/gu,
    (whole, charset: string, encoding: string, payload: string) => {
      try {
        let bytes: Buffer;
        if (encoding.toLowerCase() === "b") {
          bytes = Buffer.from(payload, "base64");
        } else {
          const text = payload.replace(/_/gu, " ").replace(/=([0-9A-Fa-f]{2})/gu, (_m, hex: string) =>
            String.fromCharCode(Number.parseInt(hex, 16)),
          );
          bytes = Buffer.from(text, "latin1");
        }
        return new TextDecoder(charset.toLowerCase()).decode(bytes);
      } catch {
        return whole;
      }
    },
  );
}

function attachmentKey(metadata: EmailAttachmentMetadata): string {
  return `${metadata.content_type}\u0000${metadata.file_name}\u0000${metadata.size_bytes}\u0000${metadata.source_ref ?? ""}`;
}

interface ExtractedBody {
  readonly text: string;
  readonly htmlOnly: boolean;
  readonly bodyNotInlined: boolean;
  readonly attachments: readonly EmailAttachmentMetadata[];
}

function extractBody(payload: GmailPart | undefined): ExtractedBody {
  const plain: string[] = [];
  const attachments: EmailAttachmentMetadata[] = [];
  const seenAttachments = new Set<string>();
  let plainParts = 0;
  let plainWithData = 0;
  let htmlSeen = false;

  const visit = (part: GmailPart): void => {
    const mime = (part.mimeType ?? "").toLowerCase();
    const fileName = part.filename?.trim() ?? "";
    const body = part.body;
    const isMultipart = mime.startsWith("multipart/");
    const isText = mime === "text/plain";
    const isHtml = mime === "text/html";
    const isInlineBody = fileName.length === 0 && body?.attachmentId === undefined;

    if (isText) {
      plainParts += 1;
      if (isInlineBody && body?.data !== undefined) {
        plainWithData += 1;
        try {
          plain.push(Buffer.from(body.data, "base64url").toString("utf8"));
        } catch {
          throw new AppError("connector_response_invalid");
        }
      }
    }
    if (isHtml) {
      htmlSeen = true;
    }

    const looksLikeAttachment =
      !isMultipart &&
      !isText &&
      !isHtml &&
      (fileName.length > 0 ||
        body?.attachmentId !== undefined ||
        mime.startsWith("image/"));
    if (looksLikeAttachment) {
      const metadata: EmailAttachmentMetadata = {
        file_name: fileName.length > 0 ? fileName.slice(0, 200) : "(unnamed)",
        content_type: mime.length > 0 ? mime.slice(0, 128) : "application/octet-stream",
        size_bytes: Math.max(0, body?.size ?? 0),
        ...(body?.attachmentId === undefined || body.attachmentId.length === 0
          ? {}
          : { source_ref: assertRemoteId(body.attachmentId) }),
      };
      const key = attachmentKey(metadata);
      if (!seenAttachments.has(key)) {
        seenAttachments.add(key);
        attachments.push(metadata);
      }
    }

    for (const child of part.parts ?? []) {
      visit(child);
    }
  };

  if (payload !== undefined) {
    visit(payload);
  }

  return {
    text: plain.join("\n\n").trim(),
    htmlOnly: plain.length === 0 && htmlSeen,
    bodyNotInlined: plainParts > 0 && plainWithData === 0,
    attachments,
  };
}

export class GmailReadConnector implements EmailReadConnector, EmailAttachmentReader {
  readonly connector_id = "gmail-readonly-v1";

  private readonly accessToken: () => string | Promise<string>;
  private readonly fetchImpl: GmailFetch;
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly maxResponseBytes: number;
  private readonly maxTextBytes: number;
  private readonly retryCount: number;
  private readonly retryDelayMs: number;
  private readonly sleep: (milliseconds: number) => Promise<void>;

  constructor(options: GmailReadConnectorOptions) {
    this.accessToken = options.accessToken;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.baseUrl = options.baseUrl ?? GMAIL_BASE_URL;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.maxResponseBytes =
      options.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES;
    this.maxTextBytes = options.maxTextBytes ?? DEFAULT_MAX_TEXT_BYTES;
    this.retryCount = options.retryCount ?? DEFAULT_RETRY_COUNT;
    this.retryDelayMs = options.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS;
    this.sleep =
      options.sleep ??
      ((milliseconds) =>
        new Promise<void>((resolve) => {
          setTimeout(resolve, milliseconds);
        }));
  }

  async readSubject(signal?: AbortSignal): Promise<EmailReadSubject> {
    const value = await this.requestJson(GMAIL_PROFILE_PATH, new URLSearchParams(), this.maxResponseBytes, signal);
    const profile = parseSchema(profileSchema, value);
    if (!isControlFree(profile.emailAddress.trim(), 320)) {
      throw new AppError("connector_response_invalid");
    }
    return {
      email_address: profile.emailAddress.trim(),
      ...(profile.messagesTotal === undefined
        ? {}
        : { messages_total: profile.messagesTotal }),
    };
  }

  async listWindow(
    request: EmailReadWindowRequest,
  ): Promise<EmailReadWindowResult> {
    if (
      !Number.isInteger(request.after_epoch_seconds) ||
      !Number.isInteger(request.before_epoch_seconds) ||
      request.after_epoch_seconds <= 0 ||
      request.before_epoch_seconds <= request.after_epoch_seconds
    ) {
      throw new AppError("invalid_request", "读取窗口无效");
    }
    if (
      !Number.isInteger(request.max_messages) ||
      request.max_messages < 1 ||
      request.max_messages > 500
    ) {
      throw new AppError("invalid_request", "读取条数无效");
    }
    if (request.label_ids.length === 0 || request.label_ids.length > 5) {
      throw new AppError("invalid_request", "标签范围无效");
    }

    const params = new URLSearchParams();
    params.set("maxResults", String(request.max_messages));
    params.set(
      "q",
      `after:${request.after_epoch_seconds} before:${request.before_epoch_seconds}`,
    );
    for (const label of request.label_ids) {
      if (!isControlFree(label, 64)) {
        throw new AppError("invalid_request", "标签范围无效");
      }
      params.append("labelIds", label);
    }
    params.set("includeSpamTrash", "false");

    const value = await this.requestJson(GMAIL_MESSAGES_PATH, params);
    const list = parseSchema(listSchema, value);
    const messages: EmailReadMessageRef[] = [];
    const seen = new Set<string>();
    for (const item of list.messages ?? []) {
      const id = assertRemoteId(item.id);
      if (!seen.has(id)) {
        seen.add(id);
        messages.push({ remote_message_id: id, thread_id: assertRemoteId(item.threadId) });
      }
    }
    return {
      messages,
      has_more:
        list.nextPageToken !== undefined && list.nextPageToken.length > 0,
    };
  }

  async readMessage(remoteMessageId: string): Promise<EmailReadMessage> {
    assertRemoteId(remoteMessageId);
    const params = new URLSearchParams();
    params.set("format", "full");
    const value = await this.requestJson(
      `${GMAIL_MESSAGES_PATH}/${encodeURIComponent(remoteMessageId)}`,
      params,
    );
    const message = parseSchema(messageSchema, value);
    assertRemoteId(message.id);
    assertRemoteId(message.threadId);

    const internalDate = message.internalDate;
    if (internalDate === undefined) {
      throw new AppError("connector_response_invalid");
    }
    const milliseconds = Number(internalDate);
    if (!Number.isFinite(milliseconds) || milliseconds <= 0) {
      throw new AppError("connector_response_invalid");
    }
    const observedAt = new Date(milliseconds).toISOString();
    const body = extractBody(message.payload);
    if (Buffer.byteLength(body.text, "utf8") > this.maxTextBytes) {
      throw new AppError("payload_too_large");
    }
    const messageId = rfcMessageId(headerValue(message.payload, "message-id"));
    const to = mailboxAddresses(headerValue(message.payload, "to"));
    const cc = mailboxAddresses(headerValue(message.payload, "cc"));

    return {
      remote_message_id: message.id,
      thread_id: message.threadId,
      ...(messageId === undefined ? {} : { rfc_message_id: messageId }),
      ...(to.length === 0 ? {} : { to }),
      ...(cc.length === 0 ? {} : { cc }),
      observed_at: observedAt,
      subject: oneLine(headerValue(message.payload, "subject")),
      from: oneLine(headerValue(message.payload, "from")),
      text_plain: body.text,
      html_only: body.htmlOnly,
      body_not_inlined: body.bodyNotInlined,
      attachments: body.attachments,
    };
  }

  async readAttachment(
    request: EmailAttachmentReadRequest,
  ): Promise<EmailAttachmentBytes> {
    assertRemoteId(request.remote_message_id);
    assertRemoteId(request.source_ref);
    if (!Number.isSafeInteger(request.max_bytes) || request.max_bytes < 1) {
      throw new AppError("invalid_request", "附件读取上限无效");
    }
    const value = await this.requestJson(
      `${GMAIL_MESSAGES_PATH}/${encodeURIComponent(request.remote_message_id)}/attachments/${encodeURIComponent(request.source_ref)}`,
      new URLSearchParams(),
      Math.ceil(request.max_bytes / 3) * 4 + 1024,
      request.signal,
    );
    const attachment = parseSchema(attachmentSchema, value);
    if (attachment.data === undefined) {
      throw new AppError("connector_response_invalid");
    }
    const content = Buffer.from(attachment.data, "base64url");
    if (
      content.length > request.max_bytes ||
      (attachment.size !== undefined && attachment.size !== content.length)
    ) {
      throw new AppError("connector_response_invalid");
    }
    return { content };
  }

  private async requestJson(
    path: string,
    params: URLSearchParams,
    maxResponseBytes = this.maxResponseBytes,
    signal?: AbortSignal,
  ): Promise<unknown> {
    for (let attempt = 0; ; attempt += 1) {
      signal?.throwIfAborted();
      const token = (await this.accessToken()).trim();
      signal?.throwIfAborted();
      if (token.length === 0) {
        throw new AppError("reauth_required");
      }

      const url = new URL(path, this.baseUrl);
      const query = params.toString();
      if (query.length > 0) {
        url.search = query;
      }

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.timeoutMs);
      try {
        const response = await this.fetchImpl(url.toString(), {
          method: "GET",
          headers: {
            authorization: `Bearer ${token}`,
            accept: "application/json",
          },
          signal: signal === undefined ? controller.signal : AbortSignal.any([controller.signal, signal]),
          redirect: "error",
        });

        if (!response.ok) {
          if (
            (response.status === 429 || response.status >= 500) &&
            attempt < this.retryCount
          ) {
            await this.sleep(this.retryDelayMs);
            continue;
          }
          throw httpError(response.status);
        }

        const text = await response.text();
        signal?.throwIfAborted();
        if (Buffer.byteLength(text, "utf8") > maxResponseBytes) {
          throw new AppError("payload_too_large");
        }
        return parseJson(text);
      } catch (error) {
        signal?.throwIfAborted();
        if (error instanceof AppError) {
          throw error;
        }
        if (isAbortError(error)) {
          throw new AppError("deadline_exceeded");
        }
        throw new AppError("connector_unavailable", undefined, "safe_read");
      } finally {
        clearTimeout(timer);
      }
    }
  }
}
