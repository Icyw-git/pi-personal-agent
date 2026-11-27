/** 指定会话、时间窗与分页的只读预览，以及单条消息的显式收集。 */

import { z } from "zod";
import {
  CONVERSATION_KINDS,
  CONVERSATION_RESOURCE_KINDS,
  CONVERSATION_READ_DEFAULT_LIMIT,
  conversationMessageAddInputSchema,
  conversationReadInputSchema,
  conversationReplyInputSchema,
  normalizeConversationSourceUrl,
  type ConversationKind,
  type ConversationListing,
  type ConversationMessageAddResult,
  type ConversationMessageAddInput,
  type ConversationMessagePreview,
  type ConversationMessageResource,
  type ConversationMessageSourcePreview,
  type ConversationPage,
  type ConversationReplyPlanResult,
} from "../contracts/conversation.js";
import type { InboxItem } from "../contracts/entities.js";
import { AppError } from "../contracts/errors.js";
import type { MessageSendPlan } from "../contracts/message.js";
import { parseInput } from "../contracts/schemas.js";
import type {
  ConversationReader,
  ConversationReaderMessage,
  ConversationReaderPage,
  ConversationReaderResource,
} from "../ports/conversationReader.js";
import type { InboxService } from "./inboxService.js";
import {
  digestParts,
  requirePairedDeviceActor,
  runCommandAsync,
  type ApplicationDeps,
} from "./support.js";

export interface ConversationMessageDigestMetadata {
  readonly account_id: string;
  readonly conversation_id: string;
  readonly title: string;
  readonly kind: ConversationKind;
}

interface ConversationMetadata extends ConversationMessageDigestMetadata {
  readonly account_label: string;
}

export interface ConversationReplyPlannerInput {
  readonly account_id: string;
  readonly conversation_id: string;
  readonly conversation_version: string;
  readonly in_reply_to_message_id: string;
  readonly body: string;
  readonly expires_in_ms: number;
}

export interface ConversationReplyPlanner {
  prepareVerifiedReply(
    actor: unknown,
    input: ConversationReplyPlannerInput,
  ): ConversationReplyPlanResult;
}

export interface ConversationReplyBinding {
  /** 只读适配器每次核验得到的飞书用户 open_id。 */
  readonly source_account_id: string;
  /** 本地消息账户；由组合根固定，不能由 HTTP 请求声明。 */
  readonly message_account_id: string;
  readonly planner: ConversationReplyPlanner;
}

export interface ConversationMessagePlannerInput {
  readonly account_id: string;
  readonly conversation_id: string;
  readonly conversation_version: string;
  readonly body: string;
  readonly expires_in_ms: number;
}

export interface ConversationMessagePlanner {
  prepareVerifiedMessage(
    actor: unknown,
    input: ConversationMessagePlannerInput,
  ): MessageSendPlan;
}

export interface ConversationMessageBinding {
  /** 只读适配器每次核验得到的飞书用户 open_id。 */
  readonly source_account_id: string;
  /** 本地消息账户；由组合根固定，不能由 HTTP 或模型声明。 */
  readonly message_account_id: string;
  readonly planner: ConversationMessagePlanner;
}

const conversationMessageInputSchema = z.strictObject({
  conversation_id: z
    .string()
    .min(1)
    .max(256)
    .refine(
      (value) => !/[\u0000-\u001f\u007f]|\s/u.test(value),
      "invalid_conversation_id",
    ),
  body: z.string().min(1).max(4_000_000),
  expires_in_ms: z.number().int().min(60_000).max(86_400_000),
});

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

function canonicalInstant(value: string): string | undefined {
  const time = Date.parse(value);
  return Number.isFinite(time) ? new Date(time).toISOString() : undefined;
}

function validSourceUrl(value: string | undefined): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  try {
    return normalizeConversationSourceUrl(value);
  } catch {
    throw new AppError("connector_response_invalid");
  }
}

export function conversationMessageContentDigest(
  reader: Pick<ConversationReader, "provider_id">,
  metadata: ConversationMessageDigestMetadata,
  message: {
    readonly message_id: string;
    readonly sent_at: string;
    readonly sender_label: string;
    readonly content: string;
    readonly resources?: readonly ConversationMessageResource[] | undefined;
    readonly source_url?: string | undefined;
  },
): string {
  return digestParts([
    "conversation-message",
    reader.provider_id,
    metadata.account_id,
    metadata.conversation_id,
    metadata.title,
    metadata.kind,
    message.message_id,
    message.sent_at,
    message.sender_label,
    message.content,
    ...(message.resources === undefined || message.resources.length === 0
      ? []
      : ["conversation-resources", JSON.stringify(message.resources)]),
    message.source_url ?? "",
  ]);
}

function validMimeType(value: string): boolean {
  return (
    value.length > 0 &&
    value.length <= 128 &&
    /^[A-Za-z0-9!#$&^_.+-]+\/[A-Za-z0-9!#$&^_.+-]+(?:\s*;\s*charset=[A-Za-z0-9._-]+)?$/u
      .test(value)
  );
}

export function normalizeConversationMessageResources(
  resources: readonly ConversationMessageResource[] | undefined,
): readonly ConversationMessageResource[] | undefined {
  if (resources === undefined || resources.length === 0) return undefined;
  const seen = new Set<number>();
  return resources.map((resource, position) => {
    if (
      resource.index !== position ||
      resource.index > 15 ||
      seen.has(resource.index) ||
      !CONVERSATION_RESOURCE_KINDS.includes(resource.kind) ||
      !validLabel(resource.name, 256) ||
      (resource.mime_type !== undefined && !validMimeType(resource.mime_type))
    ) {
      throw new AppError("connector_response_invalid");
    }
    seen.add(resource.index);
    return resource;
  });
}

function validateMessage(
  reader: ConversationReader,
  metadata: ConversationMetadata,
  message: {
    readonly message_id: string;
    readonly sent_at: string;
    readonly sender_label: string;
    readonly content: string;
    readonly resources?: readonly ConversationMessageResource[] | undefined;
    readonly source_url?: string | undefined;
  },
): { readonly preview: ConversationMessagePreview; readonly sent_time: number } {
  const sentAt = canonicalInstant(message.sent_at);
  if (
    sentAt === undefined ||
    !validLabel(message.message_id, 256) ||
    !validLabel(message.sender_label, 256) ||
    !validText(message.content, 64 * 1_024)
  ) {
    throw new AppError("connector_response_invalid");
  }
  const sourceUrl = validSourceUrl(message.source_url);
  const resources = normalizeConversationMessageResources(message.resources);
  const normalized = {
    ...message,
    sent_at: sentAt,
    ...(resources === undefined ? {} : { resources }),
    ...(sourceUrl === undefined ? {} : { source_url: sourceUrl }),
  };
  return {
    preview: {
      message_id: normalized.message_id,
      sent_at: sentAt,
      sender_label: normalized.sender_label,
      content: normalized.content,
      content_digest: conversationMessageContentDigest(
        reader,
        metadata,
        normalized,
      ),
      ...(resources === undefined ? {} : { resources }),
    },
    sent_time: Date.parse(sentAt),
  };
}

function validateMetadata(value: ConversationMetadata): ConversationMetadata {
  if (
    !validLabel(value.account_id, 256) ||
    !validLabel(value.account_label, 256) ||
    !validLabel(value.conversation_id, 256) ||
    !validLabel(value.title, 256) ||
    !CONVERSATION_KINDS.includes(value.kind)
  ) {
    throw new AppError("connector_response_invalid");
  }
  return value;
}

function validatePage(
  reader: ConversationReader,
  page: ConversationReaderPage,
  request: {
    readonly conversation_id: string;
    readonly start_at: string;
    readonly end_at: string;
    readonly cursor?: string | undefined;
    readonly limit: number;
  },
): ConversationPage {
  const metadata = validateMetadata(page);
  const startAt = canonicalInstant(page.start_at);
  const endAt = canonicalInstant(page.end_at);
  const sourceUrl = validSourceUrl(page.source_url);
  if (
    metadata.conversation_id !== request.conversation_id ||
    startAt !== request.start_at ||
    endAt !== request.end_at ||
    page.messages.length > request.limit ||
    (page.next_cursor !== undefined &&
      (
        !validLabel(page.next_cursor, 4_096) ||
        page.next_cursor === request.cursor
      ))
  ) {
    throw new AppError("connector_response_invalid");
  }
  const start = Date.parse(request.start_at);
  const end = Date.parse(request.end_at);
  const seen = new Map<string, string>();
  const messages: ConversationMessagePreview[] = [];
  for (const message of page.messages) {
    const validated = validateMessage(reader, metadata, message);
    if (
      validated.sent_time < start ||
      validated.sent_time >= end
    ) {
      throw new AppError("connector_response_invalid");
    }
    const previousDigest = seen.get(validated.preview.message_id);
    if (previousDigest !== undefined) {
      if (previousDigest !== validated.preview.content_digest) {
        throw new AppError("connector_response_invalid");
      }
      continue;
    }
    seen.set(validated.preview.message_id, validated.preview.content_digest);
    messages.push(validated.preview);
  }
  return {
    provider: reader.provider_label,
    account_label: metadata.account_label,
    conversation_id: metadata.conversation_id,
    title: metadata.title,
    kind: metadata.kind,
    start_at: startAt,
    end_at: endAt,
    messages,
    ...(sourceUrl === undefined ? {} : { source_url: sourceUrl }),
    ...(page.next_cursor === undefined
      ? {}
      : { next_cursor: page.next_cursor }),
  };
}

function validateMessageSnapshot(
  reader: ConversationReader,
  message: ConversationReaderMessage,
): {
  readonly metadata: ConversationMetadata;
  readonly preview: ConversationMessagePreview;
  readonly sent_time: number;
  readonly resource_version?: string | undefined;
  readonly source_url?: string | undefined;
} {
  const metadata = validateMetadata(message);
  const validated = validateMessage(reader, metadata, message);
  const sourceUrl = validSourceUrl(message.source_url);
  return {
    metadata,
    preview: validated.preview,
    sent_time: validated.sent_time,
    resource_version: message.resource_version,
    ...(sourceUrl === undefined ? {} : { source_url: sourceUrl }),
  };
}

export class ConversationReadService {
  constructor(
    private readonly deps: ApplicationDeps,
    private readonly reader: ConversationReader,
    private readonly inbox: InboxService,
    private readonly reply: ConversationReplyBinding | undefined = undefined,
    private readonly message: ConversationMessageBinding | undefined = undefined,
  ) {}

  get repliesEnabled(): boolean {
    return this.reply !== undefined;
  }

  get messagesEnabled(): boolean {
    return this.message !== undefined;
  }

  async listAvailable(actor: unknown): Promise<ConversationListing> {
    requirePairedDeviceActor(actor);
    return runCommandAsync(this.deps, "listConversations", async () => {
      const listing = await this.reader.listConversations();
      if (
        !validLabel(listing.account_id, 256) ||
        !validLabel(listing.account_label, 256)
      ) {
        throw new AppError("connector_response_invalid");
      }
      const conversationIds = new Set<string>();
      const conversations = listing.conversations.map((conversation) => {
          const updatedAt = canonicalInstant(conversation.updated_at);
          if (
            !validLabel(conversation.conversation_id, 256) ||
            !validLabel(conversation.title, 256) ||
            !CONVERSATION_KINDS.includes(conversation.kind) ||
            updatedAt === undefined ||
            conversationIds.has(conversation.conversation_id)
          ) {
            throw new AppError("connector_response_invalid");
          }
          conversationIds.add(conversation.conversation_id);
          const sourceUrl = validSourceUrl(conversation.source_url);
          return {
            ...conversation,
            updated_at: updatedAt,
            ...(sourceUrl === undefined ? {} : { source_url: sourceUrl }),
          };
        });
      return {
        provider: this.reader.provider_label,
        account_label: listing.account_label,
        conversations,
      };
    });
  }

  async read(actor: unknown, input: unknown): Promise<ConversationPage> {
    requirePairedDeviceActor(actor);
    const parsed = parseInput(conversationReadInputSchema, input);
    const request = {
      conversation_id: parsed.conversation_id,
      start_at: new Date(parsed.start_at).toISOString(),
      end_at: new Date(parsed.end_at).toISOString(),
      limit: parsed.limit ?? CONVERSATION_READ_DEFAULT_LIMIT,
      ...(parsed.cursor === undefined ? {} : { cursor: parsed.cursor }),
    };
    return runCommandAsync(this.deps, "readConversation", async () =>
      validatePage(
        this.reader,
        await this.reader.readConversation(request),
        request,
      ),
    );
  }

  async addMessageToInbox(
    actor: unknown,
    input: unknown,
  ): Promise<ConversationMessageAddResult> {
    requirePairedDeviceActor(actor);
    const parsed = parseInput(conversationMessageAddInputSchema, input);
    return runCommandAsync(this.deps, "addConversationMessageToInbox", async () => {
      const validated = await this.readBoundMessage(parsed);
      const requestId = `message_${digestParts([
        this.reader.provider_id,
        validated.metadata.account_id,
        validated.metadata.conversation_id,
        validated.preview.message_id,
        validated.preview.content_digest,
      ]).slice(0, 48)}`;
      const item: InboxItem = this.inbox.captureVerifiedExternalForDevice(actor, {
        request_id: requestId,
        connector_id: this.reader.provider_id,
        account_id: validated.metadata.account_id,
        source_kind: "message",
        source_id: validated.preview.message_id,
        ...(validated.source_url === undefined
          ? {}
          : { source_url: validated.source_url }),
        title: validated.metadata.title,
        content: `${validated.preview.sender_label} · ${validated.preview.sent_at}\n${validated.preview.content}`,
        content_revision: 1,
        observed_at: validated.preview.sent_at,
      });
      return {
        inbox_item_id: item.inbox_item_id,
        revision: item.revision,
      };
    });
  }

  async readMessageSource(actor: unknown, input: unknown, expectedResourceVersion?: string): Promise<ConversationMessageSourcePreview> {
    requirePairedDeviceActor(actor);
    const parsed = parseInput(conversationMessageAddInputSchema, input);
    return runCommandAsync(this.deps, "readConversation", async () => {
      const { metadata, preview, resource_version } = await this.readBoundMessage(parsed);
      if (metadata.kind !== "group") throw new AppError("connector_response_invalid");
      return {
        group_title: metadata.title,
        sender_label: preview.sender_label,
        sent_at: preview.sent_at,
        content: preview.content,
        ...(preview.resources === undefined
          ? {}
          : resource_version === expectedResourceVersion
            ? { resources: preview.resources }
            : { resources_require_refresh: true }),
      };
    });
  }

  async readMessageResource(
    actor: unknown,
    input: unknown,
    resourceIndex: number,
    expectedResourceVersion?: string,
  ): Promise<ConversationReaderResource> {
    requirePairedDeviceActor(actor);
    const parsed = parseInput(conversationMessageAddInputSchema, input);
    return runCommandAsync(this.deps, "readConversation", async () => {
      const { metadata, preview, resource_version } = await this.readBoundMessage(parsed);
      if (metadata.kind !== "group") {
        throw new AppError("connector_response_invalid");
      }
      const expected = preview.resources?.find(
        (resource) => resource.index === resourceIndex,
      );
      if (expected === undefined) {
        throw new AppError("precondition_failed", "消息中不存在这个资源");
      }
      if (resource_version !== expectedResourceVersion) {
        throw new AppError("object_version_conflict", "请重新查阅原群消息以打开附件");
      }
      const resource = await this.reader.readMessageResource({
        conversation_id: parsed.conversation_id,
        message_id: parsed.message_id,
        start_at: new Date(parsed.start_at).toISOString(),
        end_at: new Date(parsed.end_at).toISOString(),
        resource_index: resourceIndex,
        ...(expectedResourceVersion === undefined ? {} : { expected_resource_version: expectedResourceVersion }),
      });
      if (
        resource.kind !== expected.kind ||
        resource.name !== expected.name ||
        !validMimeType(resource.mime_type) ||
        (resource.byte_length !== undefined &&
          (
            !Number.isSafeInteger(resource.byte_length) ||
            resource.byte_length < 0
          ))
      ) {
        await resource.body.cancel().catch(() => {});
        throw new AppError("connector_response_invalid");
      }
      return resource;
    });
  }

  private async readBoundMessage(parsed: ConversationMessageAddInput) {
    const startAt = new Date(parsed.start_at).toISOString();
    const endAt = new Date(parsed.end_at).toISOString();
    const validated = validateMessageSnapshot(
      this.reader,
      await this.reader.readMessage({
        conversation_id: parsed.conversation_id,
        message_id: parsed.message_id,
        start_at: startAt,
        end_at: endAt,
      }),
    );
    if (
      validated.metadata.conversation_id !== parsed.conversation_id ||
      validated.preview.message_id !== parsed.message_id ||
      validated.sent_time < Date.parse(startAt) ||
      validated.sent_time >= Date.parse(endAt)
    ) {
      throw new AppError("connector_response_invalid");
    }
    if (validated.preview.sent_at !== new Date(parsed.expected_sent_at).toISOString()) {
      throw new AppError("revision_conflict", "消息时间已变化");
    }
    if (validated.preview.content_digest !== parsed.expected_content_digest) {
      throw new AppError("object_version_conflict", "消息内容已变化");
    }
    return validated;
  }

  async prepareReply(
    actor: unknown,
    input: unknown,
  ): Promise<ConversationReplyPlanResult> {
    requirePairedDeviceActor(actor);
    if (this.reply === undefined) {
      throw new AppError("precondition_failed", "群聊回复入口未装配");
    }
    const reply = this.reply;
    const parsed = parseInput(conversationReplyInputSchema, input);
    const startAt = new Date(parsed.start_at).toISOString();
    const endAt = new Date(parsed.end_at).toISOString();
    return runCommandAsync(this.deps, "prepareConversationReply", async () => {
      const validated = validateMessageSnapshot(
        this.reader,
        await this.reader.readMessage({
          conversation_id: parsed.conversation_id,
          message_id: parsed.message_id,
          start_at: startAt,
          end_at: endAt,
        }),
      );
      if (
        validated.metadata.account_id !== reply.source_account_id ||
        validated.metadata.conversation_id !== parsed.conversation_id ||
        validated.metadata.kind !== "group" ||
        validated.preview.message_id !== parsed.message_id ||
        validated.sent_time < Date.parse(startAt) ||
        validated.sent_time >= Date.parse(endAt)
      ) {
        throw new AppError("connector_response_invalid");
      }
      if (
        validated.preview.sent_at !==
        new Date(parsed.expected_sent_at).toISOString()
      ) {
        throw new AppError("revision_conflict", "消息时间已变化");
      }
      if (validated.preview.content_digest !== parsed.expected_content_digest) {
        throw new AppError("object_version_conflict", "消息内容已变化");
      }
      return reply.planner.prepareVerifiedReply(actor, {
        account_id: reply.message_account_id,
        conversation_id: validated.metadata.conversation_id,
        conversation_version: validated.preview.content_digest,
        in_reply_to_message_id: validated.preview.message_id,
        body: parsed.body,
        expires_in_ms: parsed.expires_in_ms,
      });
    });
  }

  /**
   * 重新列出当前用户可见群聊，确认目标仍是群聊后才创建普通消息计划。
   * 对话版本绑定本次列表快照；模型不能声明账户、平台或可见范围。
   */
  async prepareMessage(
    actor: unknown,
    input: unknown,
  ): Promise<MessageSendPlan> {
    requirePairedDeviceActor(actor);
    if (this.message === undefined) {
      throw new AppError("precondition_failed", "群聊发送入口未装配");
    }
    const message = this.message;
    const parsed = parseInput(conversationMessageInputSchema, input);
    return runCommandAsync(this.deps, "prepareConversationMessage", async () => {
      const listing = await this.listAvailable(actor);
      const conversation = listing.conversations.find(
        (item) => item.conversation_id === parsed.conversation_id,
      );
      if (conversation === undefined || conversation.kind !== "group") {
        throw new AppError("precondition_failed", "群聊不在当前可见范围");
      }
      const conversationVersion = digestParts([
        "feishu-group-snapshot",
        this.reader.provider_id,
        message.source_account_id,
        conversation.conversation_id,
        conversation.title,
        conversation.updated_at,
      ]);
      return message.planner.prepareVerifiedMessage(actor, {
        account_id: message.message_account_id,
        conversation_id: conversation.conversation_id,
        conversation_version: conversationVersion,
        body: parsed.body,
        expires_in_ms: parsed.expires_in_ms,
      });
    });
  }
}
