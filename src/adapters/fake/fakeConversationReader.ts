/**
 * 合成会话读取器：只在内存中返回指定会话、时间窗与分页，不联网。
 */

import { AppError } from "../../contracts/errors.js";
import {
  normalizeConversationSourceUrl,
  type ConversationKind,
  type ConversationMessageResource,
} from "../../contracts/conversation.js";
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

export const FAKE_CONVERSATION_PROVIDER_ID = "fake-conversation-readonly";

export type FakeConversationAccess =
  | "readable"
  | "forbidden"
  | "reauth_required"
  | "revoked"
  | "unavailable";

export interface FakeConversationSeed {
  readonly conversation_id: string;
  readonly title: string;
  readonly kind: ConversationKind;
  readonly updated_at: string;
  readonly source_url?: string | undefined;
}

export interface FakeConversationMessageSeed {
  readonly conversation_id: string;
  readonly message_id: string;
  readonly sent_at: string;
  readonly sender_label: string;
  readonly content: string;
  readonly document_urls?: readonly string[] | undefined;
  readonly resources?: readonly FakeConversationResourceSeed[] | undefined;
}

export interface FakeConversationResourceSeed {
  readonly kind: "image" | "file";
  readonly name: string;
  readonly mime_type?: string | undefined;
  readonly data: Uint8Array;
}

export interface FakeConversationReaderOptions {
  readonly account_id?: string | undefined;
  readonly account_label?: string | undefined;
  readonly conversations?: readonly FakeConversationSeed[] | undefined;
  readonly messages?: readonly FakeConversationMessageSeed[] | undefined;
}

interface StoredMessage extends Omit<FakeConversationMessageSeed, "resources"> {
  readonly resources?: readonly StoredResource[] | undefined;
  readonly sent_time: number;
}

interface StoredResource extends ConversationMessageResource {
  readonly data: Uint8Array;
}

interface ConversationCursor {
  readonly version: 1;
  readonly conversation_id: string;
  readonly start_at: string;
  readonly end_at: string;
  readonly sent_at: string;
  readonly message_id: string;
}

function validText(value: string, max: number): boolean {
  return (
    value.length > 0 &&
    value.length <= max &&
    !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value)
  );
}

function validLabel(value: string, max: number): boolean {
  return validText(value, max) && !/[\u0000-\u001f\u007f]/u.test(value);
}

function encodeCursor(cursor: ConversationCursor): string {
  return Buffer.from(JSON.stringify(cursor), "utf8").toString("base64url");
}

function decodeCursor(
  value: string,
  request: ConversationReaderReadRequest,
): ConversationCursor {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
  } catch {
    throw new AppError("invalid_request", "合成会话游标无效");
  }
  if (
    typeof parsed !== "object" ||
    parsed === null ||
    !("version" in parsed) ||
    parsed.version !== 1 ||
    !("conversation_id" in parsed) ||
    typeof parsed.conversation_id !== "string" ||
    !("start_at" in parsed) ||
    typeof parsed.start_at !== "string" ||
    !("end_at" in parsed) ||
    typeof parsed.end_at !== "string" ||
    !("sent_at" in parsed) ||
    typeof parsed.sent_at !== "string" ||
    !("message_id" in parsed) ||
    typeof parsed.message_id !== "string"
  ) {
    throw new AppError("invalid_request", "合成会话游标无效");
  }
  const cursor = parsed as ConversationCursor;
  if (
    cursor.conversation_id !== request.conversation_id ||
    cursor.start_at !== request.start_at ||
    cursor.end_at !== request.end_at ||
    !Number.isFinite(Date.parse(cursor.sent_at)) ||
    !validLabel(cursor.message_id, 256)
  ) {
    throw new AppError("invalid_request", "合成会话游标与本次读取范围不符");
  }
  return cursor;
}

function compareMessages(left: StoredMessage, right: StoredMessage): number {
  return (
    right.sent_time - left.sent_time ||
    right.message_id.localeCompare(left.message_id)
  );
}

function olderThanCursor(
  message: StoredMessage,
  cursor: ConversationCursor,
): boolean {
  return (
    message.sent_time < Date.parse(cursor.sent_at) ||
    (
      message.sent_time === Date.parse(cursor.sent_at) &&
      message.message_id < cursor.message_id
    )
  );
}

function storedResources(
  resources: readonly FakeConversationResourceSeed[] | undefined,
): readonly StoredResource[] | undefined {
  if (resources === undefined || resources.length === 0) return undefined;
  if (resources.length > 16) {
    throw new AppError("invalid_request", "合成消息资源过多");
  }
  return resources.map((resource, index) => {
    if (
      (resource.kind !== "image" && resource.kind !== "file") ||
      !validLabel(resource.name, 256) ||
      (resource.mime_type !== undefined &&
        !validLabel(resource.mime_type, 128))
    ) {
      throw new AppError("invalid_request", "合成消息资源定义无效");
    }
    return {
      index,
      kind: resource.kind,
      name: resource.name,
      ...(resource.mime_type === undefined
        ? {}
        : { mime_type: resource.mime_type }),
      data: Uint8Array.from(resource.data),
    };
  });
}

function resourceBody(data: Uint8Array): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(data);
      controller.close();
    },
  });
}

function resourceMetadata(
  resource: StoredResource,
): ConversationMessageResource {
  return {
    index: resource.index,
    kind: resource.kind,
    name: resource.name,
    ...(resource.mime_type === undefined
      ? {}
      : { mime_type: resource.mime_type }),
  };
}

export class FakeConversationReader implements ConversationReader {
  readonly provider_id = FAKE_CONVERSATION_PROVIDER_ID;
  readonly provider_label = "合成飞书会话";
  readonly account_id: string;
  readonly account_label: string;
  readonly reads: ConversationReaderReadRequest[] = [];

  private access: FakeConversationAccess = "readable";
  private readonly conversations = new Map<string, FakeConversationSeed>();
  private readonly messages = new Map<string, StoredMessage[]>();
  private readonly messageIds = new Set<string>();

  constructor(options: FakeConversationReaderOptions = {}) {
    this.account_id = options.account_id ?? "synthetic-conversation-account";
    this.account_label = options.account_label ?? "合成飞书账户";
    for (const conversation of options.conversations ?? []) {
      this.addConversation(conversation);
    }
    for (const message of options.messages ?? []) {
      this.addMessage(message);
    }
  }

  setAccess(access: FakeConversationAccess): void {
    this.access = access;
  }

  addConversation(seed: FakeConversationSeed): void {
    if (
      !validLabel(seed.conversation_id, 256) ||
      !validLabel(seed.title, 256) ||
      !Number.isFinite(Date.parse(seed.updated_at)) ||
      this.conversations.has(seed.conversation_id)
    ) {
      throw new AppError("invalid_request", "合成会话定义无效或重复");
    }
    this.conversations.set(seed.conversation_id, {
      ...seed,
      updated_at: new Date(seed.updated_at).toISOString(),
      ...(seed.source_url === undefined
        ? {}
        : { source_url: normalizeConversationSourceUrl(seed.source_url) }),
    });
    this.messages.set(seed.conversation_id, []);
  }

  addMessage(seed: FakeConversationMessageSeed): void {
    if (!this.conversations.has(seed.conversation_id)) {
      throw new AppError("invalid_request", "合成会话不存在");
    }
    if (
      !validLabel(seed.message_id, 256) ||
      !validLabel(seed.sender_label, 256) ||
      !validText(seed.content, 64 * 1_024) ||
      !Number.isFinite(Date.parse(seed.sent_at)) ||
      this.messageIds.has(seed.message_id)
    ) {
      throw new AppError("invalid_request", "合成会话消息定义无效或重复");
    }
    const { resources, ...message } = seed;
    const stored: StoredMessage = {
      ...message,
      ...(resources === undefined
        ? {}
        : { resources: storedResources(resources) }),
      sent_at: new Date(seed.sent_at).toISOString(),
      sent_time: Date.parse(seed.sent_at),
    };
    this.messageIds.add(stored.message_id);
    this.messages.get(stored.conversation_id)!.push(stored);
  }

  updateMessage(
    messageId: string,
    patch: { readonly sender_label?: string; readonly content: string },
  ): void {
    for (const messages of this.messages.values()) {
      const index = messages.findIndex((message) => message.message_id === messageId);
      const message = messages[index];
      if (message === undefined) continue;
      if (
        !validText(patch.content, 64 * 1_024) ||
        (patch.sender_label !== undefined && !validLabel(patch.sender_label, 256))
      ) {
        throw new AppError("invalid_request", "合成会话消息更新无效");
      }
      messages[index] = {
        ...message,
        ...(patch.sender_label === undefined
          ? {}
          : { sender_label: patch.sender_label }),
        content: patch.content,
      };
      return;
    }
    throw new AppError("precondition_failed", "合成会话消息不存在");
  }

  listConversations(): Promise<ConversationReaderListing> {
    this.assertReadable();
    return Promise.resolve({
      account_id: this.account_id,
      account_label: this.account_label,
      conversations: [...this.conversations.values()].sort(
        (left, right) =>
          right.updated_at.localeCompare(left.updated_at) ||
          left.conversation_id.localeCompare(right.conversation_id),
      ),
    });
  }

  readConversation(
    request: ConversationReaderReadRequest,
  ): Promise<ConversationReaderPage> {
    this.reads.push(request);
    this.assertReadable();
    const conversation = this.conversations.get(request.conversation_id);
    if (conversation === undefined) {
      throw new AppError("scope_denied");
    }
    const cursor = request.cursor === undefined
      ? undefined
      : decodeCursor(request.cursor, request);
    const start = Date.parse(request.start_at);
    const end = Date.parse(request.end_at);
    const matching = (this.messages.get(request.conversation_id) ?? [])
      .filter(
        (message) =>
          message.sent_time >= start &&
          message.sent_time < end &&
          (cursor === undefined || olderThanCursor(message, cursor)),
      )
      .sort(compareMessages);
    const page = matching.slice(0, request.limit);
    const last = page.at(-1);
    return Promise.resolve({
      account_id: this.account_id,
      account_label: this.account_label,
      conversation_id: conversation.conversation_id,
      title: conversation.title,
      kind: conversation.kind,
      start_at: request.start_at,
      end_at: request.end_at,
      ...(conversation.source_url === undefined
        ? {}
        : { source_url: conversation.source_url }),
      messages: page.map((message) => ({
        account_id: this.account_id,
        account_label: this.account_label,
        conversation_id: conversation.conversation_id,
        title: conversation.title,
        kind: conversation.kind,
        message_id: message.message_id,
        sent_at: message.sent_at,
        sender_label: message.sender_label,
        content: message.content,
        ...(message.document_urls === undefined ? {} : { document_urls: message.document_urls }),
        ...(message.resources === undefined
          ? {}
          : {
              resources: message.resources.map(resourceMetadata),
            }),
        ...(conversation.source_url === undefined
          ? {}
          : { source_url: conversation.source_url }),
      })),
      ...(matching.length <= page.length || last === undefined
        ? {}
        : {
            next_cursor: encodeCursor({
              version: 1,
              conversation_id: request.conversation_id,
              start_at: request.start_at,
              end_at: request.end_at,
              sent_at: last.sent_at,
              message_id: last.message_id,
            }),
          }),
    });
  }

  readMessage(
    request: ConversationReaderMessageRequest,
  ): Promise<ConversationReaderMessage> {
    this.assertReadable();
    const conversation = this.conversations.get(request.conversation_id);
    if (conversation === undefined) {
      throw new AppError("scope_denied");
    }
    const message = this.messages
      .get(request.conversation_id)
      ?.find((candidate) => candidate.message_id === request.message_id);
    if (message === undefined) {
      throw new AppError("scope_denied");
    }
    if (
      message.sent_time < Date.parse(request.start_at) ||
      message.sent_time >= Date.parse(request.end_at)
    ) {
      throw new AppError("scope_denied");
    }
    return Promise.resolve({
      account_id: this.account_id,
      account_label: this.account_label,
      conversation_id: conversation.conversation_id,
      title: conversation.title,
      kind: conversation.kind,
      message_id: message.message_id,
      sent_at: message.sent_at,
      sender_label: message.sender_label,
      content: message.content,
      ...(message.document_urls === undefined ? {} : { document_urls: message.document_urls }),
      ...(message.resources === undefined
        ? {}
        : {
            resources: message.resources.map(resourceMetadata),
          }),
      ...(conversation.source_url === undefined
        ? {}
        : { source_url: conversation.source_url }),
    });
  }

  readMessageResource(
    request: ConversationReaderResourceRequest,
  ): Promise<ConversationReaderResource> {
    this.assertReadable();
    const conversation = this.conversations.get(request.conversation_id);
    const message = this.messages
      .get(request.conversation_id)
      ?.find((candidate) => candidate.message_id === request.message_id);
    if (conversation === undefined || message === undefined) {
      throw new AppError("scope_denied");
    }
    if (
      message.sent_time < Date.parse(request.start_at) ||
      message.sent_time >= Date.parse(request.end_at)
    ) {
      throw new AppError("scope_denied");
    }
    const resource = message.resources?.find(
      (candidate) => candidate.index === request.resource_index,
    );
    if (resource === undefined) {
      throw new AppError("precondition_failed", "合成消息资源不存在");
    }
    const mimeType = resource.mime_type ??
      (resource.kind === "image" ? "application/octet-stream" : "text/plain");
    return Promise.resolve({
      kind: resource.kind,
      name: resource.name,
      mime_type: mimeType,
      byte_length: resource.data.byteLength,
      body: resourceBody(Uint8Array.from(resource.data)),
    });
  }

  private assertReadable(): void {
    switch (this.access) {
      case "readable":
        return;
      case "forbidden":
        throw new AppError("scope_denied");
      case "reauth_required":
        throw new AppError("reauth_required");
      case "revoked":
        throw new AppError("account_revoked");
      case "unavailable":
        throw new AppError("connector_unavailable");
    }
  }
}
