/**
 * 飞书云文档与聊天记录的窄只读适配器。
 *
 * access token 只由组合根显式注入；本适配器不读取环境变量、文件或浏览器
 * Cookie。每次读取先通过 user_info 核验账户主体，再调用文档、固定查询或
 * IM GET 接口。文档搜索是该适配器唯一的 POST，只执行固定的只读检索体；
 * 这里不提供发送、回复、编辑或分享；消息资源只在精确消息核验后按需读取。
 */

import { createHash } from "node:crypto";
import { z } from "zod";
import {
  CLOUD_DOCUMENT_SEARCH_TYPES,
  CLOUD_DOCUMENT_SEARCH_MAX_RESULTS,
  CLOUD_DOCUMENT_SEARCH_PAGE_SIZE,
  normalizeCloudDocumentUrl,
  type CloudDocumentSearchType,
} from "../../contracts/cloudDocument.js";
import type {
  ConversationKind,
  ConversationMessageResource,
} from "../../contracts/conversation.js";
import { AppError } from "../../contracts/errors.js";
import type {
  CloudDocumentReadRequest,
  CloudDocumentReader,
  CloudDocumentSearchListing,
  CloudDocumentSearchRequest,
  CloudDocumentSnapshot,
} from "../../ports/cloudDocumentReader.js";
import type {
  ConversationReader,
  ConversationReaderListing,
  ConversationReaderMessage,
  ConversationReaderMessageRequest,
  ConversationReaderPage,
  ConversationReaderReadRequest,
  ConversationReaderResource,
  ConversationReaderResourceRequest,
} from "../../ports/conversationReader.js";

const FEISHU_BASE_URL = "https://open.feishu.cn";
const USER_INFO_PATH = "/open-apis/authen/v1/user_info";
const CHATS_PATH = "/open-apis/im/v1/chats";
const MESSAGES_PATH = "/open-apis/im/v1/messages";
const DOCUMENT_SEARCH_PATH = "/open-apis/suite/docs-api/search/object";
const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
const DEFAULT_MAX_DOCUMENT_BYTES = 256 * 1024;
const MAX_CHAT_PAGES = 10;
const MAX_LABEL_CHARS = 256;
const MAX_POST_RESOURCES = 16;
const MAX_POST_DOCUMENT_URLS = 8;

export const FEISHU_DOCUMENT_PROVIDER_ID = "feishu-docx-readonly-v1";
export const FEISHU_CONVERSATION_PROVIDER_ID = "feishu-im-readonly-v1";

export type FeishuFetch = (
  input: string,
  init?: RequestInit,
) => Promise<Response>;

export interface FeishuReadConnectorOptions {
  /** 显式绑定的飞书用户；user_info.open_id 必须与此值一致。 */
  readonly expectedAccountId: string;
  /** 只从宿主控制的秘密回调读取；空串表示需要重新认证。 */
  readonly accessToken: () => string | Promise<string>;
  /**
   * 官方消息资源接口使用应用 tenant token。缺省时仍可读取消息元数据，
   * 但不会下载图片或文件。
   */
  readonly resourceAccessToken?: (() => string | Promise<string>) | undefined;
  readonly fetchImpl?: FeishuFetch | undefined;
  readonly now: () => string;
  readonly timeoutMs?: number | undefined;
  readonly maxResponseBytes?: number | undefined;
  readonly maxDocumentBytes?: number | undefined;
}

export interface FeishuReadAccount {
  readonly account_id: string;
  readonly account_label: string;
}

const envelopeSchema = z.object({
  code: z.number().int(),
  data: z.unknown(),
});

const identitySchema = z.object({
  open_id: z.string(),
  name: z.string(),
});

const chatSchema = z.object({
  chat_id: z.string(),
  name: z.string().optional(),
  chat_mode: z.string().optional(),
  chat_status: z.string().optional(),
});

const chatListSchema = z.object({
  items: z.array(chatSchema),
  has_more: z.boolean(),
  page_token: z.string().optional(),
});

const messageSchema = z.object({
  message_id: z.string(),
  chat_id: z.string(),
  msg_type: z.string(),
  create_time: z.string(),
  deleted: z.boolean().optional(),
  sender: z.object({
    sender_type: z.string().optional(),
  }),
  body: z.object({
    content: z.string(),
  }),
});

const messageListSchema = z.object({
  items: z.array(messageSchema),
  has_more: z.boolean(),
  page_token: z.string().optional(),
});

const messageDetailSchema = z.object({
  items: z.array(messageSchema),
});

const documentMetadataSchema = z.object({
  document: z.object({
    document_id: z.string(),
    revision_id: z.number().int().positive(),
    title: z.string(),
  }),
});

const rawDocumentSchema = z.object({
  content: z.string(),
});

const documentSearchSchema = z.object({
  docs_entities: z.array(z.object({
    docs_token: z.string(),
    docs_type: z.enum(CLOUD_DOCUMENT_SEARCH_TYPES),
    title: z.string(),
  })),
  has_more: z.boolean(),
});

const cursorSchema = z.strictObject({
  version: z.literal(1),
  conversation_id: z.string(),
  start_at: z.string(),
  end_at: z.string(),
  page_token: z.string(),
});

interface FeishuContext extends FeishuReadAccount {
  readonly token: string;
}

interface ChatMetadata {
  readonly conversation_id: string;
  readonly title: string;
  readonly kind: ConversationKind;
}

interface MessageResourceLocator extends ConversationMessageResource {
  readonly resource_key: string;
}

interface MessageSnapshot {
  readonly content: string;
  readonly document_urls?: readonly string[] | undefined;
  readonly resources: readonly ConversationMessageResource[];
  readonly locators: readonly MessageResourceLocator[];
}

function resourceVersion(snapshot: MessageSnapshot): string {
  return createHash("sha256").update(JSON.stringify(snapshot.locators)).digest("hex");
}

function isControlFree(value: string, maxChars: number): boolean {
  return (
    value.length > 0 &&
    value.length <= maxChars &&
    !/[\u0000-\u001f\u007f]/u.test(value)
  );
}

function parseSchema<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    throw new AppError("connector_response_invalid");
  }
  return parsed.data;
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

function httpError(status: number): AppError {
  if (status === 401) return new AppError("reauth_required");
  if (status === 403) return new AppError("scope_denied");
  if (status === 404) return new AppError("precondition_failed", "飞书对象不存在");
  if (status === 429 || status >= 500) {
    return new AppError("connector_unavailable", undefined, "safe_read");
  }
  return new AppError("invalid_request", "飞书请求被拒绝");
}

function apiError(code: number): AppError {
  if (code === 20005 || code === 99991661 || code === 99991663) {
    return new AppError("reauth_required");
  }
  if (
    code === 1770032 ||
    code === 230013 ||
    code === 230027 ||
    code === 230050 ||
    code === 231203 ||
    code === 231204
  ) {
    return new AppError("scope_denied");
  }
  if (code === 1770002 || code === 1770003 || code === 230110) {
    return new AppError("precondition_failed", "飞书对象不可用");
  }
  if (
    code === 20050 ||
    code === 99991400 ||
    code === 1771001 ||
    code === 1771002 ||
    code === 1771003 ||
    code === 1771004 ||
    code === 1771005 ||
    code === 1771006
  ) {
    return new AppError("connector_unavailable", undefined, "safe_read");
  }
  return new AppError("invalid_request", "飞书接口请求无效");
}

function documentId(value: string): string {
  if (
    !isControlFree(value, 128) ||
    !/^[A-Za-z0-9_-]+$/u.test(value)
  ) {
    throw new AppError("invalid_request", "飞书文档标识无效");
  }
  return value;
}

function documentLocation(request: CloudDocumentReadRequest): {
  readonly document_id: string;
  readonly source_url: string;
} {
  if (!("url" in request)) {
    const id = documentId(request.document_id);
    return {
      document_id: id,
      source_url: `https://www.feishu.cn/docx/${encodeURIComponent(id)}`,
    };
  }
  const sourceUrl = normalizeCloudDocumentUrl(request.url);
  const parsed = new URL(sourceUrl);
  const host = parsed.hostname.toLowerCase();
  if (
    host !== "feishu.cn" &&
    !host.endsWith(".feishu.cn") &&
    host !== "larksuite.com" &&
    !host.endsWith(".larksuite.com")
  ) {
    throw new AppError("scope_denied", "只允许飞书云文档链接");
  }
  const match = /^\/docx\/([A-Za-z0-9_-]{1,128})\/?$/u.exec(parsed.pathname);
  if (match?.[1] === undefined) {
    throw new AppError(
      "invalid_request",
      "当前只支持新版权限明确的 /docx/ 单篇文档链接",
    );
  }
  return {
    document_id: documentId(match[1]),
    source_url: sourceUrl,
  };
}

function chatMetadata(value: z.infer<typeof chatSchema>): ChatMetadata {
  const conversationId = value.chat_id.trim();
  if (!isControlFree(conversationId, MAX_LABEL_CHARS)) {
    throw new AppError("connector_response_invalid");
  }
  const kind: ConversationKind = value.chat_mode === "p2p" ? "direct" : "group";
  const name = value.name?.trim();
  return {
    conversation_id: conversationId,
    title:
      name !== undefined && name.length > 0
        ? name.slice(0, MAX_LABEL_CHARS)
        : kind === "direct"
          ? "单聊"
          : "未命名群聊",
    kind,
  };
}

function senderLabel(value: z.infer<typeof messageSchema>): string {
  switch (value.sender.sender_type) {
    case "user":
      return "飞书用户";
    case "app":
      return "飞书应用";
    case "anonymous":
      return "匿名发送者";
    default:
      return "未知发送者";
  }
}

function postSnapshot(value: unknown): MessageSnapshot | undefined {
  const texts: string[] = [];
  const documentUrls = new Set<string>();
  const images = new Map<string, MessageResourceLocator>();
  const visit = (candidate: unknown): void => {
    if (Array.isArray(candidate)) {
      for (const child of candidate) visit(child);
      return;
    }
    if (typeof candidate !== "object" || candidate === null) return;
    const record = candidate as Record<string, unknown>;
    if (typeof record.title === "string" && record.title.length > 0) {
      texts.push(record.title);
    }
    if (typeof record.text === "string" && record.text.length > 0) {
      texts.push(record.text);
    } else if (
      typeof record.user_name === "string" &&
      record.user_name.length > 0
    ) {
      texts.push(`@${record.user_name}`);
    }
    if (record.tag === "a" && typeof record.href === "string" && documentUrls.size < MAX_POST_DOCUMENT_URLS) {
      try {
        documentUrls.add(documentLocation({ url: record.href }).source_url);
      } catch (error) {
        if (!(error instanceof AppError || error instanceof z.ZodError)) throw error;
        // The label remains readable when a link is outside the Docx connector's scope.
      }
    }
    if (
      record.tag === "img" && typeof record.image_key === "string" &&
      isControlFree(record.image_key, 512) && images.size < MAX_POST_RESOURCES && !images.has(record.image_key)
    ) {
      const index = images.size;
      images.set(record.image_key, { index, kind: "image", name: `图片 ${index + 1}`, resource_key: record.image_key });
    }
    for (const [key, child] of Object.entries(record)) {
      if (key !== "title" && key !== "text" && key !== "user_name") visit(child);
    }
  };
  visit(value);
  const text = texts.join("").trim();
  const locators = [...images.values()];
  if (text.length === 0 && locators.length === 0) return undefined;
  return {
    content: text || "[图片]",
    ...(documentUrls.size === 0 ? {} : { document_urls: [...documentUrls] }),
    resources: locators.map(({ index, kind, name }) => ({ index, kind, name })),
    locators,
  };
}

function messageSnapshot(
  value: z.infer<typeof messageSchema>,
): MessageSnapshot | undefined {
  let content: unknown;
  try {
    content = JSON.parse(value.body.content) as unknown;
  } catch {
    throw new AppError("connector_response_invalid");
  }
  if (value.msg_type === "text") {
    if (
      typeof content !== "object" ||
      content === null ||
      !("text" in content) ||
      typeof content.text !== "string" ||
      content.text.length === 0
    ) {
      throw new AppError("connector_response_invalid");
    }
    return { content: content.text, resources: [], locators: [] };
  }
  if (value.msg_type === "post") {
    return postSnapshot(content);
  }
  if (
    typeof content !== "object" ||
    content === null
  ) {
    throw new AppError("connector_response_invalid");
  }
  if (value.msg_type === "image") {
    if (
      !("image_key" in content) ||
      typeof content.image_key !== "string" ||
      !isControlFree(content.image_key, 512)
    ) {
      throw new AppError("connector_response_invalid");
    }
    const resource: ConversationMessageResource = {
      index: 0,
      kind: "image",
      name: "图片",
    };
    return {
      content: "[图片]",
      resources: [resource],
      locators: [{ ...resource, resource_key: content.image_key }],
    };
  }
  if (value.msg_type === "file") {
    if (
      !("file_key" in content) ||
      typeof content.file_key !== "string" ||
      !isControlFree(content.file_key, 512)
    ) {
      throw new AppError("connector_response_invalid");
    }
    const name =
      "file_name" in content &&
      typeof content.file_name === "string" &&
      isControlFree(content.file_name, 256)
        ? content.file_name
        : "文件";
    const resource: ConversationMessageResource = {
      index: 0,
      kind: "file",
      name,
    };
    return {
      content: `[文件] ${name}`,
      resources: [resource],
      locators: [{ ...resource, resource_key: content.file_key }],
    };
  }
  return undefined;
}

function messageTime(value: z.infer<typeof messageSchema>): number {
  if (!/^[0-9]{1,16}$/u.test(value.create_time)) {
    throw new AppError("connector_response_invalid");
  }
  const milliseconds = Number(value.create_time);
  if (!Number.isSafeInteger(milliseconds) || milliseconds <= 0) {
    throw new AppError("connector_response_invalid");
  }
  return milliseconds;
}

function encodeCursor(input: {
  readonly conversation_id: string;
  readonly start_at: string;
  readonly end_at: string;
  readonly page_token: string;
}): string {
  return Buffer.from(
    JSON.stringify({ version: 1, ...input } satisfies z.infer<typeof cursorSchema>),
    "utf8",
  ).toString("base64url");
}

function decodeCursor(
  value: string,
  request: ConversationReaderReadRequest,
): string {
  let input: unknown;
  try {
    input = JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
  } catch {
    throw new AppError("invalid_request", "会话游标无效");
  }
  const parsed = parseSchema(cursorSchema, input);
  if (
    parsed.conversation_id !== request.conversation_id ||
    parsed.start_at !== request.start_at ||
    parsed.end_at !== request.end_at ||
    !isControlFree(parsed.page_token, 4_096)
  ) {
    throw new AppError("invalid_request", "会话游标与当前读取范围不符");
  }
  return parsed.page_token;
}

export class FeishuReadConnector {
  readonly documents: CloudDocumentReader = {
    provider_id: FEISHU_DOCUMENT_PROVIDER_ID,
    provider_label: "飞书云文档",
    readDocument: (request) => this.readDocument(request),
    searchDocuments: (request) => this.searchDocuments(request),
  };
  readonly conversations: ConversationReader = {
    provider_id: FEISHU_CONVERSATION_PROVIDER_ID,
    provider_label: "飞书聊天",
    listConversations: () => this.listConversations(),
    readConversation: (request) => this.readConversation(request),
    readMessage: (request) => this.readMessage(request),
    readMessageResource: (request) => this.readMessageResource(request),
  };

  private readonly expectedAccountId: string;
  private readonly accessToken: () => string | Promise<string>;
  private readonly resourceAccessToken:
    | (() => string | Promise<string>)
    | undefined;
  private readonly fetchImpl: FeishuFetch;
  private readonly now: () => string;
  private readonly timeoutMs: number;
  private readonly maxResponseBytes: number;
  private readonly maxDocumentBytes: number;

  constructor(options: FeishuReadConnectorOptions) {
    if (!isControlFree(options.expectedAccountId, MAX_LABEL_CHARS)) {
      throw new AppError("invalid_request", "飞书账户标识无效");
    }
    this.expectedAccountId = options.expectedAccountId;
    this.accessToken = options.accessToken;
    this.resourceAccessToken = options.resourceAccessToken;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.now = options.now;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.maxResponseBytes =
      options.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES;
    this.maxDocumentBytes =
      options.maxDocumentBytes ?? DEFAULT_MAX_DOCUMENT_BYTES;
  }

  async readAccount(): Promise<FeishuReadAccount> {
    const context = await this.context();
    return {
      account_id: context.account_id,
      account_label: context.account_label,
    };
  }

  async readDocument(
    request: CloudDocumentReadRequest,
  ): Promise<CloudDocumentSnapshot> {
    const location = documentLocation(request);
    const context = await this.context();
    const [metadataValue, rawValue] = await Promise.all([
      this.requestJson(
        context.token,
        `/open-apis/docx/v1/documents/${encodeURIComponent(location.document_id)}`,
        new URLSearchParams(),
      ),
      this.requestJson(
        context.token,
        `/open-apis/docx/v1/documents/${encodeURIComponent(location.document_id)}/raw_content`,
        new URLSearchParams([["lang", "0"]]),
      ),
    ]);
    const metadata = parseSchema(documentMetadataSchema, metadataValue).document;
    const content = parseSchema(rawDocumentSchema, rawValue).content;
    if (
      metadata.document_id !== location.document_id ||
      !isControlFree(metadata.document_id, MAX_LABEL_CHARS) ||
      !isControlFree(metadata.title, MAX_LABEL_CHARS)
    ) {
      throw new AppError("connector_response_invalid");
    }
    if (content.length === 0) {
      throw new AppError("connector_response_invalid", "飞书文档没有可预览文本");
    }
    if (Buffer.byteLength(content, "utf8") > this.maxDocumentBytes) {
      throw new AppError("payload_too_large");
    }
    return {
      provider_id: FEISHU_DOCUMENT_PROVIDER_ID,
      provider_label: this.documents.provider_label,
      account_id: context.account_id,
      account_label: context.account_label,
      document_id: metadata.document_id,
      title: metadata.title,
      content,
      source_url: location.source_url,
      revision: metadata.revision_id,
      observed_at: this.currentTime(),
    };
  }

  async searchDocuments(
    request: CloudDocumentSearchRequest,
  ): Promise<CloudDocumentSearchListing> {
    const query = request.query.trim();
    if (
      !isControlFree(query, 200) ||
      !Number.isSafeInteger(request.limit) ||
      request.limit < 1 ||
      request.limit > CLOUD_DOCUMENT_SEARCH_MAX_RESULTS
    ) {
      throw new AppError("invalid_request", "飞书文档搜索范围无效");
    }
    const context = await this.context();
    const seen = new Set<string>();
    const results: Array<{
      readonly document_id: string;
      readonly document_type: CloudDocumentSearchType;
      readonly title: string;
    }> = [];
    let offset = 0;
    let truncated = false;
    for (
      let pageNumber = 0;
      pageNumber * CLOUD_DOCUMENT_SEARCH_PAGE_SIZE < request.limit;
      pageNumber += 1
    ) {
      const count = Math.min(
        CLOUD_DOCUMENT_SEARCH_PAGE_SIZE,
        request.limit - results.length,
      );
      const value = await this.requestJson(
        context.token,
        DOCUMENT_SEARCH_PATH,
        new URLSearchParams(),
        {
          method: "POST",
          body: {
            search_key: query,
            count,
            offset,
            owner_ids: [],
            chat_ids: [],
            docs_types: [...CLOUD_DOCUMENT_SEARCH_TYPES],
          },
        },
      );
      const response = parseSchema(documentSearchSchema, value);
      for (const item of response.docs_entities) {
        const id = documentId(item.docs_token.trim());
        if (seen.has(id)) continue;
        seen.add(id);
        const title = item.title.trim();
        results.push({
          document_id: id,
          document_type: item.docs_type,
          title:
            title.length === 0
              ? "未命名文档"
              : title.slice(0, MAX_LABEL_CHARS),
        });
        if (results.length === request.limit) break;
      }
      if (results.length === request.limit) {
        truncated = response.has_more;
        break;
      }
      if (!response.has_more) {
        truncated = false;
        break;
      }
      if (response.docs_entities.length === 0) {
        throw new AppError("connector_response_invalid");
      }
      offset += response.docs_entities.length;
      truncated = true;
    }
    return {
      provider_id: FEISHU_DOCUMENT_PROVIDER_ID,
      provider_label: this.documents.provider_label,
      account_id: context.account_id,
      account_label: context.account_label,
      query,
      results,
      truncated,
      limits: { results: request.limit },
    };
  }

  async listConversations(): Promise<ConversationReaderListing> {
    const context = await this.context();
    const conversations: Array<{
      readonly conversation_id: string;
      readonly title: string;
      readonly kind: ConversationKind;
      readonly updated_at: string;
    }> = [];
    const seenIds = new Set<string>();
    const seenTokens = new Set<string>();
    let pageToken: string | undefined;
    for (let pageNumber = 0; pageNumber < MAX_CHAT_PAGES; pageNumber += 1) {
      const params = new URLSearchParams([
        ["user_id_type", "open_id"],
        ["sort_type", "ByActiveTimeDesc"],
        ["page_size", "100"],
      ]);
      if (pageToken !== undefined) params.set("page_token", pageToken);
      const page = parseSchema(
        chatListSchema,
        await this.requestJson(context.token, CHATS_PATH, params),
      );
      const observedAt = this.currentTime();
      for (const item of page.items) {
        const metadata = chatMetadata(item);
        if (metadata.kind !== "group" || seenIds.has(metadata.conversation_id)) {
          continue;
        }
        seenIds.add(metadata.conversation_id);
        conversations.push({
          conversation_id: metadata.conversation_id,
          title: metadata.title,
          kind: metadata.kind,
          updated_at: observedAt,
        });
      }
      if (!page.has_more) {
        return {
          account_id: context.account_id,
          account_label: context.account_label,
          conversations,
        };
      }
      const next = page.page_token;
      if (
        next === undefined ||
        !isControlFree(next, 4_096) ||
        next === pageToken ||
        seenTokens.has(next)
      ) {
        throw new AppError("connector_response_invalid");
      }
      seenTokens.add(next);
      pageToken = next;
    }
    throw new AppError("payload_too_large", "可见群聊超过单次读取上限");
  }

  async readConversation(
    request: ConversationReaderReadRequest,
  ): Promise<ConversationReaderPage> {
    const start = Date.parse(request.start_at);
    const end = Date.parse(request.end_at);
    if (
      !Number.isFinite(start) ||
      !Number.isFinite(end) ||
      end <= start ||
      !Number.isSafeInteger(request.limit) ||
      request.limit < 1 ||
      request.limit > 50
    ) {
      throw new AppError("invalid_request", "会话读取范围无效");
    }
    const context = await this.context();
    const metadata = await this.readChat(context.token, request.conversation_id);
    const pageToken =
      request.cursor === undefined
        ? undefined
        : decodeCursor(request.cursor, request);
    const params = new URLSearchParams([
      ["container_id_type", "chat"],
      ["container_id", request.conversation_id],
      ["start_time", String(Math.floor(start / 1_000))],
      ["end_time", String(Math.ceil(end / 1_000))],
      ["sort_type", "ByCreateTimeAsc"],
      ["page_size", String(request.limit)],
    ]);
    if (pageToken !== undefined) params.set("page_token", pageToken);
    const page = parseSchema(
      messageListSchema,
      await this.requestJson(context.token, MESSAGES_PATH, params),
    );
    const messages: ConversationReaderMessage[] = [];
    for (const item of page.items) {
      if (item.deleted === true || item.chat_id !== request.conversation_id) {
        continue;
      }
      const sentTime = messageTime(item);
      if (sentTime < start || sentTime >= end) continue;
      const snapshot = messageSnapshot(item);
      if (snapshot === undefined) continue;
      messages.push({
        account_id: context.account_id,
        account_label: context.account_label,
        conversation_id: metadata.conversation_id,
        title: metadata.title,
        kind: metadata.kind,
        message_id: item.message_id,
        sent_at: new Date(sentTime).toISOString(),
        sender_label: senderLabel(item),
        content: snapshot.content,
        ...(snapshot.document_urls === undefined ? {} : { document_urls: snapshot.document_urls }),
        ...(snapshot.resources.length === 0
          ? {}
          : { resources: snapshot.resources, resource_version: resourceVersion(snapshot) }),
      });
    }
    if (page.has_more && page.page_token === undefined) {
      throw new AppError("connector_response_invalid");
    }
    return {
      account_id: context.account_id,
      account_label: context.account_label,
      conversation_id: metadata.conversation_id,
      title: metadata.title,
      kind: metadata.kind,
      start_at: request.start_at,
      end_at: request.end_at,
      messages,
      ...(page.has_more && page.page_token !== undefined
        ? {
            next_cursor: encodeCursor({
              conversation_id: request.conversation_id,
              start_at: request.start_at,
              end_at: request.end_at,
              page_token: page.page_token,
            }),
          }
        : {}),
    };
  }

  async readMessage(
    request: ConversationReaderMessageRequest,
  ): Promise<ConversationReaderMessage> {
    const start = Date.parse(request.start_at);
    const end = Date.parse(request.end_at);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
      throw new AppError("invalid_request", "消息读取范围无效");
    }
    const context = await this.context();
    const [metadata, detailValue] = await Promise.all([
      this.readChat(context.token, request.conversation_id),
      this.requestJson(
        context.token,
        `${MESSAGES_PATH}/${encodeURIComponent(request.message_id)}`,
        new URLSearchParams([["user_id_type", "open_id"]]),
      ),
    ]);
    const detail = parseSchema(messageDetailSchema, detailValue);
    const item = detail.items.find(
      (candidate) => candidate.message_id === request.message_id,
    );
    if (item === undefined || item.deleted === true) {
      throw new AppError("scope_denied");
    }
    if (item.chat_id !== request.conversation_id) {
      throw new AppError("connector_response_invalid");
    }
    const sentTime = messageTime(item);
    if (sentTime < start || sentTime >= end) {
      throw new AppError("scope_denied");
    }
    const snapshot = messageSnapshot(item);
    if (snapshot === undefined) {
      throw new AppError("invalid_request", "当前仅支持文本、图片和文件消息");
    }
    return {
      account_id: context.account_id,
      account_label: context.account_label,
      conversation_id: metadata.conversation_id,
      title: metadata.title,
      kind: metadata.kind,
      message_id: item.message_id,
      sent_at: new Date(sentTime).toISOString(),
      sender_label: senderLabel(item),
      content: snapshot.content,
      ...(snapshot.document_urls === undefined ? {} : { document_urls: snapshot.document_urls }),
      ...(snapshot.resources.length === 0
        ? {}
        : { resources: snapshot.resources, resource_version: resourceVersion(snapshot) }),
    };
  }

  async readMessageResource(
    request: ConversationReaderResourceRequest,
  ): Promise<ConversationReaderResource> {
    if (
      !Number.isSafeInteger(request.resource_index) ||
      request.resource_index < 0 ||
      request.resource_index > 15
    ) {
      throw new AppError("invalid_request", "消息资源序号无效");
    }
    if (this.resourceAccessToken === undefined) {
      throw new AppError("precondition_failed", "飞书消息资源读取未装配");
    }
    const start = Date.parse(request.start_at);
    const end = Date.parse(request.end_at);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
      throw new AppError("invalid_request", "消息读取范围无效");
    }
    const context = await this.context();
    const detailValue = await this.requestJson(
      context.token,
      `${MESSAGES_PATH}/${encodeURIComponent(request.message_id)}`,
      new URLSearchParams([["user_id_type", "open_id"]]),
    );
    const item = parseSchema(messageDetailSchema, detailValue).items.find(
      (candidate) => candidate.message_id === request.message_id,
    );
    if (
      item === undefined ||
      item.deleted === true ||
      item.chat_id !== request.conversation_id
    ) {
      throw new AppError("scope_denied");
    }
    const sentTime = messageTime(item);
    if (sentTime < start || sentTime >= end) {
      throw new AppError("scope_denied");
    }
    const snapshot = messageSnapshot(item);
    if (snapshot === undefined || resourceVersion(snapshot) !== request.expected_resource_version) {
      throw new AppError("object_version_conflict", "附件已变化，请重新查阅原群消息");
    }
    const locator = snapshot.locators.find(
      (resource) => resource.index === request.resource_index,
    );
    if (locator === undefined) {
      throw new AppError("precondition_failed", "消息中不存在这个资源");
    }
    const token = (await this.resourceAccessToken()).trim();
    if (!isControlFree(token, 8_192)) {
      throw new AppError("reauth_required");
    }
    const response = await this.requestBinary(
      token,
      `${MESSAGES_PATH}/${encodeURIComponent(request.message_id)}/resources/${encodeURIComponent(locator.resource_key)}`,
      new URLSearchParams([["type", locator.kind]]),
    );
    const rawType = response.headers.get("content-type")?.split(";", 1)[0]?.trim();
    const mimeType = rawType === undefined || rawType === ""
      ? "application/octet-stream"
      : rawType.toLowerCase();
    if (
      !/^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/u.test(mimeType) ||
      response.body === null
    ) {
      throw new AppError("connector_response_invalid");
    }
    const lengthHeader = response.headers.get("content-length");
    const byteLength = lengthHeader === null ? undefined : Number(lengthHeader);
    return {
      kind: locator.kind,
      name: locator.name,
      mime_type: mimeType,
      ...(byteLength !== undefined &&
      Number.isSafeInteger(byteLength) &&
      byteLength >= 0
        ? { byte_length: byteLength }
        : {}),
      body: response.body,
    };
  }

  private async context(): Promise<FeishuContext> {
    const token = (await this.accessToken()).trim();
    if (!isControlFree(token, 8_192)) {
      throw new AppError("reauth_required");
    }
    const identity = parseSchema(
      identitySchema,
      await this.requestJson(token, USER_INFO_PATH, new URLSearchParams()),
    );
    const accountId = identity.open_id.trim();
    if (accountId !== this.expectedAccountId) {
      throw new AppError("account_subject_mismatch");
    }
    const label = identity.name.trim();
    if (
      !isControlFree(accountId, MAX_LABEL_CHARS) ||
      !isControlFree(label, MAX_LABEL_CHARS)
    ) {
      throw new AppError("connector_response_invalid");
    }
    return {
      token,
      account_id: accountId,
      account_label: label,
    };
  }

  private async readChat(
    token: string,
    conversationId: string,
  ): Promise<ChatMetadata> {
    if (!isControlFree(conversationId, MAX_LABEL_CHARS)) {
      throw new AppError("invalid_request", "会话标识无效");
    }
    const value = await this.requestJson(
      token,
      `${CHATS_PATH}/${encodeURIComponent(conversationId)}`,
      new URLSearchParams([["user_id_type", "open_id"]]),
    );
    const metadata = chatMetadata(parseSchema(chatSchema, value));
    if (metadata.conversation_id !== conversationId) {
      throw new AppError("connector_response_invalid");
    }
    return metadata;
  }

  private currentTime(): string {
    const value = this.now();
    const milliseconds = Date.parse(value);
    if (!Number.isFinite(milliseconds)) {
      throw new AppError("internal_error", "飞书读取时钟无效");
    }
    return new Date(milliseconds).toISOString();
  }

  private async requestJson(
    token: string,
    path: string,
    params: URLSearchParams,
    options: {
      readonly method?: "GET" | "POST";
      readonly body?: unknown;
    } = {},
  ): Promise<unknown> {
    const url = new URL(path, FEISHU_BASE_URL);
    const query = params.toString();
    if (query.length > 0) url.search = query;
    let response: Response;
    const body = options.body === undefined
      ? undefined
      : JSON.stringify(options.body);
    try {
      response = await this.fetchImpl(url.toString(), {
        method: options.method ?? "GET",
        headers: {
          authorization: `Bearer ${token}`,
          accept: "application/json; charset=utf-8",
          ...(body === undefined
            ? {}
            : { "content-type": "application/json; charset=utf-8" }),
        },
        ...(body === undefined ? {} : { body }),
        redirect: "error",
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      if (isAbortError(error)) throw new AppError("deadline_exceeded");
      throw new AppError("connector_unavailable", undefined, "safe_read");
    }
    if (!response.ok) {
      throw httpError(response.status);
    }
    let text: string;
    try {
      text = await response.text();
    } catch (error) {
      if (isAbortError(error)) throw new AppError("deadline_exceeded");
      throw new AppError("connector_unavailable", undefined, "safe_read");
    }
    if (Buffer.byteLength(text, "utf8") > this.maxResponseBytes) {
      throw new AppError("payload_too_large");
    }
    let value: unknown;
    try {
      value = JSON.parse(text) as unknown;
    } catch {
      throw new AppError("connector_response_invalid");
    }
    const envelope = parseSchema(envelopeSchema, value);
    if (envelope.code !== 0) {
      throw apiError(envelope.code);
    }
    return envelope.data;
  }

  private async requestBinary(
    token: string,
    path: string,
    params: URLSearchParams,
  ): Promise<Response> {
    const url = new URL(path, FEISHU_BASE_URL);
    const query = params.toString();
    if (query.length > 0) url.search = query;
    let response: Response;
    try {
      response = await this.fetchImpl(url.toString(), {
        method: "GET",
        headers: {
          authorization: `Bearer ${token}`,
          accept: "application/octet-stream",
        },
        redirect: "error",
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      if (isAbortError(error)) throw new AppError("deadline_exceeded");
      throw new AppError("connector_unavailable", undefined, "safe_read");
    }
    if (!response.ok) throw httpError(response.status);
    return response;
  }
}
