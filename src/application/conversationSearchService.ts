/**
 * 私密 Pi 的飞书群聊只读工具。
 *
 * 工具由 Pi 根据用户原话自主选择；宿主固定账户和硬边界，模型可在其中选择读取深度。
 * 结果只含当前用户可见的群聊文本，不提供搜索、读取或写入任意远端地址的能力。
 */

import { z } from "zod";
import {
  CONVERSATION_READ_MAX_LIMIT,
  CONVERSATION_READ_MAX_SPAN_MS,
  normalizeConversationSourceUrl,
  type ConversationMessageResource,
  type MobileAgentGroupMessageSource,
} from "../contracts/conversation.js";
import { AppError } from "../contracts/errors.js";
import { instantSchema, parseInput } from "../contracts/schemas.js";
import type {
  ConversationReader,
  ConversationReaderListing,
  ConversationReaderMessage,
  ConversationReaderPage,
  ConversationReaderSummary,
} from "../ports/conversationReader.js";
import type { LaneToolDefinition, PrivateLaneToolContext } from "../ports/laneRunner.js";
import { createConversationAttachmentTool, type ConversationAttachmentOptions } from "./conversationAttachmentTool.js";
import {
  conversationMessageContentDigest,
  normalizeConversationMessageResources,
} from "./conversationReadService.js";
import {
  requirePairedDeviceActor,
  runCommandAsync,
  type ApplicationDeps,
} from "./support.js";

export const CONVERSATION_SEARCH_TOOL_NAMES = [
  "list_feishu_groups",
  "search_feishu_group_messages",
  "read_feishu_group_messages",
] as const;

const DEFAULT_LOOKBACK_MS = 7 * 24 * 60 * 60 * 1_000;
const MAX_GROUP_CHOICES = 20;
const MAX_GROUP_FILTERS = 10;
const MAX_LISTED_GROUPS = 50;
const MAX_RETURNED_HITS = 20;
const MAX_MESSAGE_CHARS = 8 * 1_024;
const MAX_RESULT_BYTES = 120 * 1_024;
const DEFAULT_CONTEXT_MESSAGES = 100;
const MAX_CONTEXT_MESSAGES = 200;
const MAX_CONTEXT_PAGES = 4;
const MIN_CONTEXT_RESULT_BYTES = 8 * 1_024;
const MAX_SEARCH_PAGES_PER_GROUP = 4;

const groupFilterSchema = z
  .string()
  .trim()
  .min(1)
  .max(256)
  .refine(
    (value) => !/[\u0000-\u001f\u007f]/u.test(value),
    "invalid_group_filter",
  );

const listGroupsInputSchema = z.strictObject({
  query: z.string().trim().min(1).max(200).optional(),
  limit: z.number().int().min(1).max(MAX_LISTED_GROUPS).optional(),
});

const readMessagesInputSchema = z
  .strictObject({
    group_id: z
      .string()
      .trim()
      .min(1)
      .max(256)
      .refine(
        (value) => !/[\u0000-\u001f\u007f]/u.test(value),
        "invalid_group_id",
      ),
    start_at: instantSchema.optional(),
    end_at: instantSchema.optional(),
    lookback_days: z.number().int().min(1).max(31).optional(),
    limit: z
      .number()
      .int()
      .min(1)
      .max(MAX_CONTEXT_MESSAGES)
      .optional(),
    max_pages: z.number().int().min(1).max(MAX_CONTEXT_PAGES).optional(),
    max_result_bytes: z
      .number()
      .int()
      .min(MIN_CONTEXT_RESULT_BYTES)
      .max(MAX_RESULT_BYTES)
      .optional(),
  });

const searchMessagesInputSchema = z
  .strictObject({
    query: z.string().trim().min(1).max(200),
    groups: z.array(groupFilterSchema).min(1).max(MAX_GROUP_FILTERS).optional(),
    start_at: instantSchema.optional(),
    end_at: instantSchema.optional(),
    lookback_days: z.number().int().min(1).max(31).optional(),
    limit: z.number().int().min(1).max(MAX_RETURNED_HITS).optional(),
    max_groups: z.number().int().min(1).max(MAX_GROUP_CHOICES).optional(),
    max_pages_per_group: z
      .number()
      .int()
      .min(1)
      .max(MAX_SEARCH_PAGES_PER_GROUP)
      .optional(),
    max_result_bytes: z
      .number()
      .int()
      .min(MIN_CONTEXT_RESULT_BYTES)
      .max(MAX_RESULT_BYTES)
      .optional(),
  })
  .superRefine((value, context) => {
    if (value.start_at !== undefined && value.end_at !== undefined) {
      const start = Date.parse(value.start_at);
      const end = Date.parse(value.end_at);
      if (end <= start) {
        context.addIssue({
          code: "custom",
          path: ["end_at"],
          message: "conversation_range_invalid",
        });
      } else if (end - start > CONVERSATION_READ_MAX_SPAN_MS) {
        context.addIssue({
          code: "custom",
          path: ["end_at"],
          message: "conversation_range_too_wide",
        });
      }
    }
  });

type ParsedSearchMessagesInput = z.infer<typeof searchMessagesInputSchema>;
type ParsedReadMessagesInput = z.infer<typeof readMessagesInputSchema>;

interface SearchHit {
  readonly group_id: string;
  readonly group_title: string;
  readonly message_id: string;
  readonly sent_at: string;
  readonly sender: string;
  readonly text: string;
  readonly content_digest: string;
  readonly document_urls?: readonly string[] | undefined;
  readonly resources?: readonly ConversationMessageResource[] | undefined;
  readonly source_url?: string | undefined;
}

type SearchCandidate = { readonly hit: SearchHit; readonly resource_version?: string | undefined };

function recordGroupMessage(
  context: PrivateLaneToolContext | undefined,
  range: { readonly start_at: string; readonly end_at: string },
  hit: Pick<SearchHit, "group_title" | "group_id" | "message_id" | "sent_at" | "content_digest">,
  resourceVersion?: string,
): void {
  context?.record_group_message_source?.({
    group_title: hit.group_title,
    ...(resourceVersion === undefined ? {} : { resource_version: resourceVersion }),
    message: {
      ...range,
      conversation_id: hit.group_id,
      message_id: hit.message_id,
      expected_sent_at: hit.sent_at,
      expected_content_digest: hit.content_digest,
    },
  });
}

function canonicalInstant(value: string): string {
  const time = Date.parse(value);
  if (!Number.isFinite(time)) {
    throw new AppError("connector_response_invalid");
  }
  return new Date(time).toISOString();
}

function safeText(
  value: string,
  max: number,
  allowControls = false,
): boolean {
  return (
    value.length > 0 &&
    value.length <= max &&
    !(allowControls
      ? /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value)
      : /[\u0000-\u001f\u007f]/u.test(value))
  );
}

function validateListing(value: ConversationReaderListing): ConversationReaderListing {
  if (
    !safeText(value.account_id, 256) ||
    !safeText(value.account_label, 256)
  ) {
    throw new AppError("connector_response_invalid");
  }
  const ids = new Set<string>();
  const conversations = value.conversations.map((conversation) => {
    if (
      !safeText(conversation.conversation_id, 256) ||
      !safeText(conversation.title, 256) ||
      (conversation.kind !== "group" && conversation.kind !== "direct") ||
      ids.has(conversation.conversation_id)
    ) {
      throw new AppError("connector_response_invalid");
    }
    ids.add(conversation.conversation_id);
    return {
      ...conversation,
      updated_at: canonicalInstant(conversation.updated_at),
      ...(conversation.source_url === undefined
        ? {}
        : { source_url: normalizeConversationSourceUrl(conversation.source_url) }),
    };
  });
  return { ...value, conversations };
}

function validatePage(
  value: ConversationReaderPage,
  conversation: ConversationReaderSummary,
  startAt: string,
  endAt: string,
): ConversationReaderPage {
  if (
    value.conversation_id !== conversation.conversation_id ||
    value.title !== conversation.title ||
    value.kind !== "group" ||
    canonicalInstant(value.start_at) !== startAt ||
    canonicalInstant(value.end_at) !== endAt ||
    value.messages.length > CONVERSATION_READ_MAX_LIMIT
  ) {
    throw new AppError("connector_response_invalid");
  }
  const ids = new Set<string>();
  const messages = value.messages.map((message) => {
    const resources = normalizeConversationMessageResources(message.resources);
    if (
      message.conversation_id !== conversation.conversation_id ||
      message.kind !== "group" ||
      !safeText(message.message_id, 256) ||
      !safeText(message.sender_label, 256) ||
      !safeText(message.content, 64 * 1_024, true) ||
      ids.has(message.message_id)
    ) {
      throw new AppError("connector_response_invalid");
    }
    ids.add(message.message_id);
    const sentAt = canonicalInstant(message.sent_at);
    const sentTime = Date.parse(sentAt);
    if (sentTime < Date.parse(startAt) || sentTime >= Date.parse(endAt)) {
      throw new AppError("connector_response_invalid");
    }
    return {
      ...message,
      sent_at: sentAt,
      ...(resources === undefined ? {} : { resources }),
      ...(message.source_url === undefined
        ? {}
        : { source_url: normalizeConversationSourceUrl(message.source_url) }),
    };
  });
  return { ...value, messages };
}

function normalized(value: string): string {
  return value.toLocaleLowerCase("zh-CN");
}

function matchesGroup(
  conversation: ConversationReaderSummary,
  filters: readonly string[],
): boolean {
  if (filters.length === 0) return true;
  return filters.some((filter) => {
    const query = normalized(filter);
    return (
      conversation.conversation_id === filter ||
      normalized(conversation.title).includes(query)
    );
  });
}

function rangeFor(
  parsed: Pick<
    ParsedSearchMessagesInput,
    "start_at" | "end_at" | "lookback_days"
  >,
  now: string,
): { readonly start_at: string; readonly end_at: string } {
  const endAt =
    parsed.end_at === undefined ? new Date(now).toISOString() : canonicalInstant(parsed.end_at);
  const lookbackMs =
    parsed.lookback_days === undefined
      ? DEFAULT_LOOKBACK_MS
      : parsed.lookback_days * 24 * 60 * 60 * 1_000;
  const startAt =
    parsed.start_at === undefined
      ? new Date(Date.parse(endAt) - lookbackMs).toISOString()
      : canonicalInstant(parsed.start_at);
  if (Date.parse(endAt) <= Date.parse(startAt)) {
    throw new AppError("invalid_request", "conversation_range_invalid");
  }
  if (Date.parse(endAt) - Date.parse(startAt) > CONVERSATION_READ_MAX_SPAN_MS) {
    throw new AppError("invalid_request", "conversation_range_too_wide");
  }
  return { start_at: startAt, end_at: endAt };
}

function hitFrom(
  reader: Pick<ConversationReader, "provider_id">,
  accountId: string,
  conversation: ConversationReaderSummary,
  message: ConversationReaderMessage,
): SearchHit {
  return {
    group_id: conversation.conversation_id,
    group_title: conversation.title,
    message_id: message.message_id,
    sent_at: message.sent_at,
    sender: message.sender_label,
    text:
      message.content.length <= MAX_MESSAGE_CHARS
        ? message.content
        : `${message.content.slice(0, MAX_MESSAGE_CHARS)}…`,
    content_digest: conversationMessageContentDigest(
      reader,
      {
        account_id: accountId,
        conversation_id: conversation.conversation_id,
        title: conversation.title,
        kind: conversation.kind,
      },
      message,
    ),
    ...(message.document_urls === undefined ? {} : { document_urls: message.document_urls }),
    ...(message.resources === undefined
      ? {}
      : { resources: message.resources }),
    ...(message.source_url === undefined
      ? {}
      : { source_url: message.source_url }),
  };
}

export class ConversationSearchService {
  constructor(
    private readonly deps: ApplicationDeps,
    private readonly reader: ConversationReader,
    private readonly attachmentOptions?: ConversationAttachmentOptions,
  ) {}

  toolsFor(actor: unknown, context?: PrivateLaneToolContext): readonly LaneToolDefinition[] {
    const device = requirePairedDeviceActor(actor);
    const attachment = this.attachmentOptions === undefined || context?.record_output === undefined
      ? undefined
      : createConversationAttachmentTool(this.deps, device, {
          ...context,
          record_output: context.record_output,
        }, this.attachmentOptions);
    const sourceContext = attachment === undefined || context === undefined ? context : {
      ...context,
      record_group_message_source: (source: MobileAgentGroupMessageSource) => {
        attachment.remember(source);
        context.record_group_message_source?.(source);
      },
    };
    return [
      {
        name: CONVERSATION_SEARCH_TOOL_NAMES[0],
        label: "List Feishu groups",
        description:
          "List group chats visible to the bound user. Use this when the user's intended group is ambiguous. Direct chats are excluded.",
        parameters: z.toJSONSchema(listGroupsInputSchema),
        execute: (_id, args) =>
          this.listGroups(actor, parseInput(listGroupsInputSchema, args)),
      },
      {
        name: CONVERSATION_SEARCH_TOOL_NAMES[1],
        label: "Search Feishu group messages",
        description:
          "Search text messages in visible group chats. Use a concise literal keyword. Omit groups to search the most recently updated visible groups. Defaults to the last 7 days, 20 groups, one transport page per group and at most 20 matches. Increase max_pages_per_group for older discussion, lower max_groups or max_result_bytes for a narrow question, and use limit for match count. If truncated, describe the search as partial and narrow the group or time range if needed.",
        parameters: z.toJSONSchema(searchMessagesInputSchema),
        execute: (_id, args, signal) =>
          this.searchMessages(
            actor,
            parseInput(searchMessagesInputSchema, args),
            signal,
            sourceContext,
          ),
      },
      {
        name: CONVERSATION_SEARCH_TOOL_NAMES[2],
        label: "Read Feishu group messages",
        description:
          "Read bounded text context from one visible group. Use the exact group_id returned by list_feishu_groups or search_feishu_group_messages. Use this for questions about recent discussion or context rather than a literal keyword. Defaults to the last 7 days, 100 messages, four transport pages and a 120 KiB result budget; lower limit, max_pages or max_result_bytes when the question is narrow. If truncated is true, describe the result as partial and narrow the time range.",
        parameters: z.toJSONSchema(readMessagesInputSchema),
        execute: (_id, args, signal) =>
          this.readMessages(
            actor,
            parseInput(readMessagesInputSchema, args),
            signal,
            sourceContext,
          ),
      },
      ...(attachment === undefined ? [] : [attachment.tool]),
    ];
  }

  private async listGroups(
    actor: unknown,
    input: z.infer<typeof listGroupsInputSchema>,
  ): Promise<string> {
    requirePairedDeviceActor(actor);
    const now = canonicalInstant(this.deps.clock.now());
    const listing = await runCommandAsync(
      this.deps,
      "listConversations",
      () => this.reader.listConversations(),
    ).then(validateListing);
    const groupQuery = input.query === undefined ? undefined : normalized(input.query);
    const groups = listing.conversations
      .filter(
        (conversation) =>
          conversation.kind === "group" &&
          (groupQuery === undefined ||
            normalized(conversation.title).includes(groupQuery) ||
            normalized(conversation.conversation_id).includes(groupQuery)),
      )
      .sort(
        (left, right) =>
          right.updated_at.localeCompare(left.updated_at) ||
          left.conversation_id.localeCompare(right.conversation_id),
      );
    const limit = input.limit ?? MAX_LISTED_GROUPS;
    return JSON.stringify({
      provider: this.reader.provider_label,
      account: listing.account_label,
      now,
      groups: groups.slice(0, limit).map((group) => ({
        id: group.conversation_id,
        title: group.title,
        updated_at: group.updated_at,
      })),
      truncated: groups.length > limit,
    });
  }

  private async searchMessages(
    actor: unknown,
    input: ParsedSearchMessagesInput,
    signal?: AbortSignal,
    context?: PrivateLaneToolContext,
  ): Promise<string> {
    requirePairedDeviceActor(actor);
    signal?.throwIfAborted();
    const range = rangeFor(input, canonicalInstant(this.deps.clock.now()));
    const listing = await runCommandAsync(
      this.deps,
      "listConversations",
      () => this.reader.listConversations(),
    ).then(validateListing);
    const filters = input.groups ?? [];
    const matchingGroups = listing.conversations
      .filter(
        (conversation) =>
          conversation.kind === "group" &&
          matchesGroup(conversation, filters),
      )
      .sort(
        (left, right) =>
          right.updated_at.localeCompare(left.updated_at) ||
          left.conversation_id.localeCompare(right.conversation_id),
      );
    const groupLimit = input.max_groups ?? MAX_GROUP_CHOICES;
    const pageLimit = input.max_pages_per_group ?? 1;
    const resultByteLimit = input.max_result_bytes ?? MAX_RESULT_BYTES;
    const hitLimit = input.limit ?? MAX_RETURNED_HITS;
    const groups = matchingGroups.slice(0, groupLimit);

    const needle = normalized(input.query);
    const hits: SearchCandidate[] = [];
    let scannedMessages = 0;
    let pagesRead = 0;
    let truncated = matchingGroups.length > groups.length;
    for (const group of groups) {
      let cursor: string | undefined;
      let groupPages = 0;
      while (groupPages < pageLimit) {
        signal?.throwIfAborted();
        const page = await runCommandAsync(
          this.deps,
          "readConversation",
          () =>
            this.reader.readConversation({
              conversation_id: group.conversation_id,
              start_at: range.start_at,
              end_at: range.end_at,
              limit: CONVERSATION_READ_MAX_LIMIT,
              ...(cursor === undefined ? {} : { cursor }),
            }),
        ).then((value) =>
          validatePage(value, group, range.start_at, range.end_at),
        );
        pagesRead += 1;
        groupPages += 1;
        scannedMessages += page.messages.length;
        for (const message of page.messages) {
          if (!normalized(message.content).includes(needle)) continue;
          hits.push({ hit: hitFrom(this.reader, listing.account_id, group, message), resource_version: message.resource_version });
        }
        cursor = page.next_cursor;
        if (cursor === undefined) break;
      }
      if (cursor !== undefined) truncated = true;
    }

    hits.sort(
      (left, right) =>
        right.hit.sent_at.localeCompare(left.hit.sent_at) ||
        right.hit.message_id.localeCompare(left.hit.message_id),
    );
    const selected: SearchCandidate[] = [];
    let bytes = 0;
    for (const candidate of hits.slice(0, hitLimit)) {
      const hitBytes = Buffer.byteLength(JSON.stringify(candidate.hit), "utf8");
      if (bytes + hitBytes > resultByteLimit) break;
      selected.push(candidate);
      bytes += hitBytes;
    }
    const result = {
      provider: this.reader.provider_label,
      account: listing.account_label,
      query: input.query,
      range,
      scanned_groups: groups.length,
      scanned_messages: scannedMessages,
      pages_read: pagesRead,
      results: selected.map(({ hit }) => hit),
      limits: {
        groups: groupLimit,
        pages_per_group: pageLimit,
        messages_per_group: CONVERSATION_READ_MAX_LIMIT,
        results: hitLimit,
        result_bytes: resultByteLimit,
      },
    };
    while (
      result.results.length > 0 &&
      Buffer.byteLength(JSON.stringify(result), "utf8") > resultByteLimit
    ) {
      result.results.pop();
    }
    for (const { hit, resource_version } of selected.slice(0, result.results.length)) {
      recordGroupMessage(context, range, hit, resource_version);
    }
    return JSON.stringify({
      ...result,
      truncated: truncated || hits.length > result.results.length,
    });
  }

  private async readMessages(
    actor: unknown,
    input: ParsedReadMessagesInput,
    signal?: AbortSignal,
    context?: PrivateLaneToolContext,
  ): Promise<string> {
    requirePairedDeviceActor(actor);
    signal?.throwIfAborted();
    const range = rangeFor(input, canonicalInstant(this.deps.clock.now()));
    const listing = await runCommandAsync(
      this.deps,
      "listConversations",
      () => this.reader.listConversations(),
    ).then(validateListing);
    const group = listing.conversations.find(
      (conversation) =>
        conversation.kind === "group" &&
        conversation.conversation_id === input.group_id,
    );
    if (group === undefined) {
      throw new AppError("invalid_request", "conversation_not_found");
    }
    signal?.throwIfAborted();
    const requested = input.limit ?? DEFAULT_CONTEXT_MESSAGES;
    const pageLimit = input.max_pages ?? MAX_CONTEXT_PAGES;
    const resultByteLimit = input.max_result_bytes ?? MAX_RESULT_BYTES;
    const collected: ConversationReaderMessage[] = [];
    let cursor: string | undefined;
    let pagesRead = 0;
    while (collected.length < requested && pagesRead < pageLimit) {
      signal?.throwIfAborted();
      const page = await runCommandAsync(
        this.deps,
        "readConversation",
        () =>
          this.reader.readConversation({
            conversation_id: group.conversation_id,
            start_at: range.start_at,
            end_at: range.end_at,
            limit: Math.min(
              CONVERSATION_READ_MAX_LIMIT,
              requested - collected.length,
            ),
            ...(cursor === undefined ? {} : { cursor }),
          }),
      ).then((value) =>
        validatePage(value, group, range.start_at, range.end_at),
      );
      pagesRead += 1;
      collected.push(...page.messages);
      cursor = page.next_cursor;
      if (cursor === undefined) break;
    }
    const messages = collected.map((message) => ({
      message_id: message.message_id,
      sent_at: message.sent_at,
      sender: message.sender_label,
      text:
        message.content.length <= MAX_MESSAGE_CHARS
          ? message.content
          : `${message.content.slice(0, MAX_MESSAGE_CHARS)}…`,
      ...(message.document_urls === undefined ? {} : { document_urls: message.document_urls }),
      ...(message.resources === undefined
        ? {}
        : { resources: message.resources }),
      ...(message.source_url === undefined
        ? {}
        : { source_url: message.source_url }),
    }));
    const result = {
      provider: this.reader.provider_label,
      account: listing.account_label,
      group: {
        id: group.conversation_id,
        title: group.title,
      },
      range,
      messages,
      pages_read: pagesRead,
      truncated: cursor !== undefined,
      limits: {
        messages: requested,
        pages: pageLimit,
        message_chars: MAX_MESSAGE_CHARS,
        result_bytes: resultByteLimit,
      },
    };
    while (
      result.messages.length > 0 &&
      Buffer.byteLength(JSON.stringify({ ...result, truncated: true }), "utf8") >
        resultByteLimit
    ) {
      result.messages.pop();
      result.truncated = true;
    }
    if (context?.record_group_message_source !== undefined) {
      for (const message of collected.slice(0, result.messages.length)) {
        recordGroupMessage(context, range, hitFrom(this.reader, listing.account_id, group, message), message.resource_version);
      }
    }
    return JSON.stringify(result);
  }
}
