/**
 * SJTU IMAP 只读适配器。
 *
 * 只执行 EXAMINE INBOX、UID SEARCH、UID FETCH 和 BODY.PEEK；用户明确要求
 * 随回复或转发时，只按单封邮件保存的附件部件读取一次。不发送 STORE、APPEND、
 * COPY、MOVE、EXPUNGE 或任何写入命令。HTML 不解析、不渲染。
 *
 * 连接与登录由调用方注入，本适配器不读取环境变量、配置文件或密码；也不在
 * 日志、异常或摘要中暴露账号、主题、正文或服务器原文。
 */

import { addAbortSignal, type Readable } from "node:stream";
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

const INBOX = "INBOX";
const DEFAULT_MAX_TEXT_BYTES = 200 * 1024;
const MAX_WINDOW_SECONDS = 8 * 24 * 60 * 60;
const SEARCH_SLACK_SECONDS = 2 * 24 * 60 * 60;
const MAX_CANDIDATES = 10_000;
const FETCH_CHUNK_SIZE = 200;
const MAX_REMOTE_ID_CHARS = 64;

export interface ImapEnvelopeAddress {
  readonly address?: string | undefined;
  readonly name?: string | undefined;
}

export interface ImapEnvelope {
  readonly subject?: string | undefined;
  readonly from?: readonly ImapEnvelopeAddress[] | undefined;
  readonly to?: readonly ImapEnvelopeAddress[] | undefined;
  readonly cc?: readonly ImapEnvelopeAddress[] | undefined;
  readonly messageId?: string | undefined;
}

export interface ImapBodyNode {
  readonly part?: string | undefined;
  readonly type: string;
  readonly parameters?: Readonly<Record<string, string>> | undefined;
  readonly encoding?: string | undefined;
  readonly size?: number | undefined;
  readonly disposition?: string | undefined;
  readonly dispositionParameters?: Readonly<Record<string, string>> | undefined;
  readonly childNodes?: readonly ImapBodyNode[] | undefined;
}

export interface ImapFetchMessage {
  readonly uid?: number | undefined;
  readonly envelope?: ImapEnvelope | undefined;
  readonly internalDate?: Date | string | undefined;
  readonly bodyStructure?: ImapBodyNode | undefined;
}

export interface ImapMailbox {
  readonly path: string;
  readonly uidValidity: bigint;
  readonly exists?: number | undefined;
  readonly readOnly?: boolean | undefined;
}

export interface ImapDownloadMeta {
  readonly contentType?: string | undefined;
  readonly charset?: string | undefined;
}

export interface ImapDownload {
  readonly meta?: ImapDownloadMeta | undefined;
  readonly content?: Readable | undefined;
}

/**
 * 只声明本适配器实际使用的 IMAP 客户端能力；ImapFlow 的结构化实现可直接注入。
 * 测试用 fake 客户端也只实现这些方法。
 */
export interface ImapClient {
  readonly authenticated: string | boolean;
  connect(): Promise<void>;
  logout(): Promise<void | boolean>;
  on?(event: "error" | "close", listener: () => void): unknown;
  mailboxOpen(
    path: string,
    options: { readonly readOnly: boolean },
  ): Promise<ImapMailbox | false | undefined>;
  search(
    query: Readonly<Record<string, unknown>>,
    options: { readonly uid: boolean },
  ): Promise<readonly number[] | false | undefined>;
  fetchAll(
    range: readonly number[],
    query: Readonly<Record<string, unknown>>,
    options: { readonly uid: boolean },
  ): Promise<readonly ImapFetchMessage[]>;
  fetchOne(
    range: number,
    query: Readonly<Record<string, unknown>>,
    options: { readonly uid: boolean },
  ): Promise<ImapFetchMessage | false | undefined>;
  download(
    range: number,
    part: string,
    options: {
      readonly uid: boolean;
      readonly maxBytes: number;
      readonly decodeText: boolean;
    },
  ): Promise<ImapDownload | undefined>;
}

export interface ImapReadConnectorOptions {
  readonly client: ImapClient;
  /** IMAP 没有 profile 端点的独立身份核验；这里必须传入登录用户名。 */
  readonly username: string;
  readonly connectorId?: string | undefined;
  readonly maxTextBytes?: number | undefined;
}

interface SelectedBody {
  readonly textPart: string | undefined;
  readonly htmlOnly: boolean;
  readonly bodyNotInlined: boolean;
  readonly attachments: readonly EmailAttachmentMetadata[];
}

interface Candidate {
  readonly uid: number;
  readonly receivedAt: number;
}

function mapImapError(error: unknown): AppError {
  const candidate =
    typeof error === "object" && error !== null
      ? (error as {
          authenticationFailed?: unknown;
          responseCode?: unknown;
          code?: unknown;
        })
      : {};
  if (candidate.authenticationFailed === true) {
    return new AppError("reauth_required");
  }
  if (candidate.code === "DownloadOverflow") {
    return new AppError("payload_too_large");
  }
  const responseCode =
    typeof candidate.responseCode === "string"
      ? candidate.responseCode.toUpperCase()
      : "";
  if (responseCode === "NONEXISTENT" || responseCode === "TRYCREATE") {
    return new AppError("precondition_failed", "远端邮箱不存在");
  }
  return new AppError("connector_unavailable", undefined, "safe_read");
}

function remoteId(uidValidity: bigint, uid: number): string {
  return `${uidValidity.toString()}:${uid}`;
}

function parseRemoteId(value: string): { uidValidity: bigint; uid: number } {
  const match = /^(\d{1,20}):(\d{1,10})$/u.exec(value);
  if (match === null || value.length > MAX_REMOTE_ID_CHARS) {
    throw new AppError("connector_response_invalid");
  }
  const uid = Number(match[2]);
  if (!Number.isSafeInteger(uid) || uid <= 0) {
    throw new AppError("connector_response_invalid");
  }
  return { uidValidity: BigInt(match[1] ?? "0"), uid };
}

function toTimestamp(value: Date | string | undefined): number | undefined {
  if (value === undefined) {
    return undefined;
  }
  const parsed = value instanceof Date ? value.getTime() : Date.parse(value);
  return Number.isFinite(parsed) ? Math.floor(parsed / 1000) : undefined;
}

function formatFrom(envelope: ImapEnvelope | undefined): string {
  const first = envelope?.from?.[0];
  if (first === undefined) {
    return "";
  }
  const address = first.address?.trim() ?? "";
  const name = first.name?.trim() ?? "";
  if (address.length === 0) {
    return name;
  }
  return name.length > 0 ? `${name} <${address}>` : address;
}

function rfcMessageId(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed !== undefined &&
      /^<[^<>\s]+@[^<>\s]+>$/u.test(trimmed) &&
      trimmed.length <= 998
    ? trimmed
    : undefined;
}

function mailboxAddresses(
  values: readonly ImapEnvelopeAddress[] | undefined,
): readonly string[] {
  const addresses = values?.flatMap(({ address }) => {
    const normalized = address?.trim().toLowerCase() ?? "";
    return normalized.length > 0 &&
        normalized.length <= 320 &&
        normalized.includes("@") &&
        !/[\u0000-\u0020\u007f,;<>]/u.test(normalized)
      ? [normalized]
      : [];
  }) ?? [];
  return [...new Set(addresses)].slice(0, 32);
}

function attachmentOf(node: ImapBodyNode): EmailAttachmentMetadata {
  const fileName =
    node.dispositionParameters?.filename ?? node.parameters?.name ?? "";
  const contentType = node.type.trim().toLowerCase();
  return {
    file_name: fileName.length > 0 ? fileName.slice(0, 200) : "(unnamed)",
    content_type:
      contentType.length > 0 ? contentType.slice(0, 128) : "application/octet-stream",
    size_bytes:
      typeof node.size === "number" && Number.isFinite(node.size) && node.size >= 0
        ? Math.floor(node.size)
        : 0,
    source_ref: node.part ?? "1",
  };
}

function selectBody(structure: ImapBodyNode | undefined): SelectedBody {
  const attachments: EmailAttachmentMetadata[] = [];
  const seen = new Set<string>();
  let textPart: string | undefined;
  let hasTextPlain = false;
  let hasInlineHtml = false;

  const visit = (node: ImapBodyNode): void => {
    const type = node.type.trim().toLowerCase();
    if (type.startsWith("multipart/")) {
      for (const child of node.childNodes ?? []) {
        visit(child);
      }
      return;
    }
    const disposition = node.disposition?.trim().toLowerCase() ?? "";
    const fileName =
      node.dispositionParameters?.filename ?? node.parameters?.name ?? "";
    const hasFileName = fileName.trim().length > 0;
    if (type === "text/plain") {
      hasTextPlain = true;
    }

    if (hasFileName || disposition === "attachment" || type === "message/rfc822") {
      const metadata = attachmentOf(node);
      const key = `${metadata.content_type}\u0000${metadata.file_name}\u0000${metadata.size_bytes}\u0000${metadata.source_ref ?? ""}`;
      if (!seen.has(key)) {
        seen.add(key);
        attachments.push(metadata);
      }
      return;
    }
    if (type === "text/plain") {
      hasTextPlain = true;
      if (textPart === undefined) {
        textPart = node.part ?? "1";
      }
      return;
    }
    if (type === "text/html") {
      hasInlineHtml = true;
      return;
    }
    // 其他不带文件名的叶子（例如内联图片）按附件记录元数据，但不读取内容。
    const metadata = attachmentOf(node);
    const key = `${metadata.content_type}\u0000${metadata.file_name}\u0000${metadata.size_bytes}\u0000${metadata.source_ref ?? ""}`;
    if (!seen.has(key)) {
      seen.add(key);
      attachments.push(metadata);
    }
  };

  if (structure !== undefined) {
    visit(structure);
  }

  return {
    textPart,
    htmlOnly: textPart === undefined && hasInlineHtml,
    bodyNotInlined: hasTextPlain && textPart === undefined,
    attachments,
  };
}

async function readBounded(stream: Readable, maxBytes: number): Promise<string> {
  return (await readBoundedBytes(stream, maxBytes)).toString("utf8");
}

async function readBoundedBytes(
  stream: Readable,
  maxBytes: number,
): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of stream) {
    const buffer = Buffer.isBuffer(chunk)
      ? chunk
      : Buffer.from(chunk as Uint8Array);
    total += buffer.length;
    if (total > maxBytes) {
      stream.destroy();
      throw new AppError("payload_too_large");
    }
    chunks.push(buffer);
  }
  return Buffer.concat(chunks, total);
}

export const SJTU_IMAP_CONNECTOR_ID = "sjtu-imap-r6";

export class ImapReadConnector implements EmailReadConnector, EmailAttachmentReader {
  readonly connector_id: string;
  // BODYSTRUCTURE reports octets before transfer decoding; download returns the original file.
  readonly attachmentSizeKind = "transfer" as const;
  private readonly client: ImapClient;
  private readonly username: string;
  private readonly maxTextBytes: number;
  private connected = false;
  private closed = false;
  private closeResult: boolean | undefined;
  private mailbox: ImapMailbox | undefined;

  constructor(options: ImapReadConnectorOptions) {
    this.client = options.client;
    this.username = options.username;
    this.connector_id = options.connectorId ?? SJTU_IMAP_CONNECTOR_ID;
    this.maxTextBytes = options.maxTextBytes ?? DEFAULT_MAX_TEXT_BYTES;
    const disconnect = () => {
      this.closed = true;
      this.mailbox = undefined;
    };
    this.client.on?.("error", disconnect);
    this.client.on?.("close", () => {
      disconnect();
      this.closeResult = true;
    });
  }

  async readSubject(signal?: AbortSignal): Promise<EmailReadSubject> {
    signal?.throwIfAborted();
    const mailbox = await this.openInbox();
    signal?.throwIfAborted();
    return {
      email_address: this.username,
      ...(mailbox.exists === undefined
        ? {}
        : { messages_total: mailbox.exists }),
    };
  }

  async listWindow(
    request: EmailReadWindowRequest,
  ): Promise<EmailReadWindowResult> {
    this.assertWindow(request);
    const mailbox = await this.openInbox();
    const candidates = await this.searchCandidates(request);
    if (candidates.length > MAX_CANDIDATES) {
      throw new AppError("invalid_request", "候选邮件过多，请缩短读取窗口");
    }
    const inWindow = await this.filterByInternalDate(candidates, request);
    inWindow.sort((left, right) =>
      right.receivedAt === left.receivedAt
        ? right.uid - left.uid
        : right.receivedAt - left.receivedAt,
    );
    const selected = inWindow.slice(0, request.max_messages);
    const messages: EmailReadMessageRef[] = selected.map((candidate) => {
      const id = remoteId(mailbox.uidValidity, candidate.uid);
      return { remote_message_id: id, thread_id: "" };
    });
    return {
      messages,
      has_more: inWindow.length > request.max_messages,
    };
  }

  async readMessage(remoteMessageId: string): Promise<EmailReadMessage> {
    const mailbox = await this.openInbox();
    const parsed = parseRemoteId(remoteMessageId);
    if (parsed.uidValidity !== mailbox.uidValidity) {
      throw new AppError("precondition_failed", "邮箱 UIDVALIDITY 已变化");
    }
    const response = await this.fetchMessage(parsed.uid);
    const observedAt = toTimestamp(response.internalDate);
    if (observedAt === undefined) {
      throw new AppError("connector_response_invalid");
    }
    if (response.bodyStructure === undefined) {
      throw new AppError("connector_response_invalid");
    }
    const body = selectBody(response.bodyStructure);
    const text = body.textPart === undefined
      ? ""
      : await this.downloadText(parsed.uid, body.textPart);
    const messageId = rfcMessageId(response.envelope?.messageId);
    const to = mailboxAddresses(response.envelope?.to);
    const cc = mailboxAddresses(response.envelope?.cc);
    return {
      remote_message_id: remoteMessageId,
      thread_id: "",
      ...(messageId === undefined
        ? {}
        : { rfc_message_id: messageId }),
      ...(to.length === 0 ? {} : { to }),
      ...(cc.length === 0 ? {} : { cc }),
      observed_at: new Date(observedAt * 1000).toISOString(),
      subject: response.envelope?.subject ?? "",
      from: formatFrom(response.envelope),
      text_plain: text,
      html_only: body.htmlOnly,
      body_not_inlined: body.bodyNotInlined,
      attachments: body.attachments,
    };
  }

  async readAttachment(
    request: EmailAttachmentReadRequest,
  ): Promise<EmailAttachmentBytes> {
    request.signal?.throwIfAborted();
    const mailbox = await this.openInbox();
    request.signal?.throwIfAborted();
    const parsed = parseRemoteId(request.remote_message_id);
    if (parsed.uidValidity !== mailbox.uidValidity) {
      throw new AppError("precondition_failed", "邮箱 UIDVALIDITY 已变化");
    }
    if (
      !/^\d+(?:\.\d+)*$/u.test(request.source_ref) ||
      !Number.isSafeInteger(request.max_bytes) ||
      request.max_bytes < 1
    ) {
      throw new AppError("invalid_request", "附件读取参数无效");
    }
    let download: ImapDownload | undefined;
    try {
      download = await this.client.download(parsed.uid, request.source_ref, {
        uid: true,
        maxBytes: request.max_bytes + 1,
        decodeText: false,
      });
    } catch (error) {
      throw mapImapError(error);
    }
    if (download?.content === undefined) {
      request.signal?.throwIfAborted();
      throw new AppError("connector_response_invalid");
    }
    const stream = download.content;
    if (request.signal?.aborted) {
      stream.destroy();
      request.signal.throwIfAborted();
    }
    if (request.signal !== undefined) addAbortSignal(request.signal, stream);
    return {
      content: await readBoundedBytes(stream, request.max_bytes),
    };
  }

  /** 结束会话；已观察到连接关闭时无需再次 logout。 */
  async close(): Promise<boolean> {
    if (this.closeResult !== undefined) {
      return this.closeResult;
    }
    this.closed = true;
    this.mailbox = undefined;
    try {
      const result = await this.client.logout();
      this.closeResult ??= result !== false;
    } catch {
      // 会话可能已被服务器关闭；关闭失败不覆盖已经返回的读取结果。
      this.closeResult ??= false;
    }
    return this.closeResult;
  }

  private assertWindow(request: EmailReadWindowRequest): void {
    if (
      !Number.isSafeInteger(request.after_epoch_seconds) ||
      !Number.isSafeInteger(request.before_epoch_seconds) ||
      request.before_epoch_seconds <= request.after_epoch_seconds ||
      request.before_epoch_seconds - request.after_epoch_seconds >
        MAX_WINDOW_SECONDS
    ) {
      throw new AppError("invalid_request", "读取窗口无效");
    }
    if (
      !Number.isSafeInteger(request.max_messages) ||
      request.max_messages < 1 ||
      request.max_messages > 20
    ) {
      throw new AppError("invalid_request", "读取条数无效");
    }
    if (
      request.label_ids.length !== 1 ||
      request.label_ids[0] !== INBOX
    ) {
      throw new AppError("scope_denied", "只允许读取 INBOX");
    }
  }

  private async ensureConnected(): Promise<void> {
    if (this.closed) {
      throw new AppError("connector_unavailable", undefined, "safe_read");
    }
    if (this.connected) {
      return;
    }
    try {
      await this.client.connect();
    } catch (error) {
      throw mapImapError(error);
    }
    if (this.client.authenticated !== true) {
      throw new AppError("reauth_required");
    }
    this.connected = true;
  }

  private async openInbox(): Promise<ImapMailbox> {
    if (this.mailbox !== undefined) {
      return this.mailbox;
    }
    await this.ensureConnected();
    let mailbox: ImapMailbox | false | undefined;
    try {
      mailbox = await this.client.mailboxOpen(INBOX, { readOnly: true });
    } catch (error) {
      throw mapImapError(error);
    }
    if (
      mailbox === false ||
      mailbox === undefined ||
      mailbox.path.toUpperCase() !== INBOX ||
      mailbox.readOnly === false
    ) {
      throw new AppError("connector_response_invalid");
    }
    if (mailbox.uidValidity <= 0n) {
      throw new AppError("connector_response_invalid");
    }
    this.mailbox = mailbox;
    return mailbox;
  }

  private async searchCandidates(
    request: EmailReadWindowRequest,
  ): Promise<number[]> {
    const since = new Date(
      (request.after_epoch_seconds - SEARCH_SLACK_SECONDS) * 1000,
    );
    const before = new Date(
      (request.before_epoch_seconds + SEARCH_SLACK_SECONDS) * 1000,
    );
    let result: readonly number[] | false | undefined;
    try {
      result = await this.client.search(
        { since, before },
        { uid: true },
      );
    } catch (error) {
      throw mapImapError(error);
    }
    if (result === false || result === undefined) {
      throw new AppError("connector_unavailable", undefined, "safe_read");
    }
    const seen = new Set<number>();
    for (const uid of result) {
      if (!Number.isSafeInteger(uid) || uid <= 0) {
        throw new AppError("connector_response_invalid");
      }
      seen.add(uid);
    }
    return [...seen];
  }

  private async filterByInternalDate(
    uids: readonly number[],
    request: EmailReadWindowRequest,
  ): Promise<Candidate[]> {
    const candidates: Candidate[] = [];
    const wanted = new Set(uids);
    const collected = new Set<number>();
    for (let offset = 0; offset < uids.length; offset += FETCH_CHUNK_SIZE) {
      const chunk = uids.slice(offset, offset + FETCH_CHUNK_SIZE);
      let rows: readonly ImapFetchMessage[];
      try {
        rows = await this.client.fetchAll(
          chunk,
          { uid: true, internalDate: true },
          { uid: true },
        );
      } catch (error) {
        throw mapImapError(error);
      }
      for (const row of rows) {
        if (row.uid === undefined || !wanted.has(row.uid)) {
          continue;
        }
        const receivedAt = toTimestamp(row.internalDate);
        if (receivedAt === undefined) {
          throw new AppError("connector_response_invalid");
        }
        if (
          receivedAt >= request.after_epoch_seconds &&
          receivedAt < request.before_epoch_seconds &&
          !collected.has(row.uid)
        ) {
          collected.add(row.uid);
          candidates.push({ uid: row.uid, receivedAt });
        }
      }
    }
    return candidates;
  }

  private async fetchMessage(uid: number): Promise<ImapFetchMessage> {
    let response: ImapFetchMessage | false | undefined;
    try {
      response = await this.client.fetchOne(
        uid,
        {
          uid: true,
          envelope: true,
          internalDate: true,
          bodyStructure: true,
        },
        { uid: true },
      );
    } catch (error) {
      throw mapImapError(error);
    }
    if (response === false || response === undefined) {
      throw new AppError("precondition_failed", "远端邮件已不存在");
    }
    if (response.uid !== uid) {
      throw new AppError("connector_response_invalid");
    }
    return response;
  }

  private async downloadText(uid: number, part: string): Promise<string> {
    let download: ImapDownload | undefined;
    try {
      download = await this.client.download(uid, part, {
        uid: true,
        maxBytes: this.maxTextBytes + 1,
        decodeText: true,
      });
    } catch (error) {
      throw mapImapError(error);
    }
    if (download?.content === undefined) {
      throw new AppError("connector_response_invalid");
    }
    const contentType = download.meta?.contentType?.trim().toLowerCase();
    if (contentType !== undefined && contentType !== "text/plain") {
      throw new AppError("connector_response_invalid");
    }
    return readBounded(download.content, this.maxTextBytes);
  }
}
