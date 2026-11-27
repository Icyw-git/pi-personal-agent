import { z } from "zod";
import type { InboxItemId } from "./ids.js";
import {
  externalIdentifierSchema,
  instantSchema,
} from "./schemas.js";

export const CONVERSATION_READ_DEFAULT_LIMIT = 20;
export const CONVERSATION_READ_MAX_LIMIT = 50;
export const CONVERSATION_READ_MAX_SPAN_MS = 31 * 24 * 60 * 60 * 1_000;

export const conversationSourceUrlSchema = z
  .string()
  .min(1)
  .max(2_048)
  .url()
  .refine((value) => {
    try {
      const url = new URL(value);
      return (
        url.protocol === "https:" &&
        url.username === "" &&
        url.password === ""
      );
    } catch {
      return false;
    }
  }, "conversation_source_url_invalid");

export function normalizeConversationSourceUrl(value: string): string {
  const parsed = conversationSourceUrlSchema.parse(value);
  const url = new URL(parsed);
  url.hash = "";
  return url.toString();
}

const conversationCursorSchema = z
  .string()
  .min(1)
  .max(4_096)
  .refine((value) => !/[\u0000-\u001f\u007f]/u.test(value), "invalid_cursor");

export const conversationReadInputSchema = z
  .strictObject({
    conversation_id: externalIdentifierSchema,
    start_at: instantSchema,
    end_at: instantSchema,
    cursor: conversationCursorSchema.optional(),
    limit: z
      .number()
      .int()
      .min(1)
      .max(CONVERSATION_READ_MAX_LIMIT)
      .optional(),
  })
  .superRefine((value, context) => {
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
  });

const contentDigestSchema = z.string().regex(/^[a-f0-9]{64}$/u);

export const conversationMessageAddInputSchema = z.strictObject({
  conversation_id: externalIdentifierSchema,
  message_id: externalIdentifierSchema,
  start_at: instantSchema,
  end_at: instantSchema,
  expected_sent_at: instantSchema,
  expected_content_digest: contentDigestSchema,
}).superRefine((value, context) => {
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
});

const conversationReplyBaseSchema = z.strictObject({
  conversation_id: externalIdentifierSchema,
  message_id: externalIdentifierSchema,
  start_at: instantSchema,
  end_at: instantSchema,
  expected_sent_at: instantSchema,
  expected_content_digest: contentDigestSchema,
  body: z.string().min(1).max(150_000),
});

function validateConversationReplyRange(
  value: { readonly start_at: string; readonly end_at: string },
  context: z.RefinementCtx,
): void {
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

/** 手机明确点选原消息后提交的完整回复计划输入。 */
export const conversationReplyInputSchema = conversationReplyBaseSchema
  .extend({
    expires_in_ms: z
      .number()
      .int()
      .min(60_000)
      .max(86_400_000)
      .default(600_000),
  })
  .superRefine(validateConversationReplyRange);

/** private Pi 只能提交正文与来源快照，计划期限由宿主固定。 */
export const conversationReplyPreviewInputSchema = conversationReplyBaseSchema
  .superRefine(validateConversationReplyRange);

export type ConversationReadInput = z.infer<typeof conversationReadInputSchema>;
export type ConversationMessageAddInput = z.infer<
  typeof conversationMessageAddInputSchema
>;

export const MOBILE_AGENT_MAX_GROUP_MESSAGE_SOURCES = 8;
export const mobileAgentGroupMessageSourcesSchema = z.array(z.strictObject({
  group_title: z.string().min(1).max(256),
  message: conversationMessageAddInputSchema,
  resource_version: contentDigestSchema.optional(),
})).max(MOBILE_AGENT_MAX_GROUP_MESSAGE_SOURCES);
export type MobileAgentGroupMessageSource = z.infer<typeof mobileAgentGroupMessageSourcesSchema>[number];

export interface MobileAgentGroupMessageLink {
  readonly group_title: string;
  readonly sent_at: string;
  readonly href: string;
}

export interface ConversationMessageSourcePreview {
  readonly group_title: string;
  readonly sender_label: string;
  readonly sent_at: string;
  readonly content: string;
  readonly resources?: readonly ConversationMessageResource[] | undefined;
  readonly resources_require_refresh?: true | undefined;
}
export type ConversationReplyInput = z.infer<
  typeof conversationReplyInputSchema
>;
export type ConversationReplyPreviewInput = z.infer<
  typeof conversationReplyPreviewInputSchema
>;

export const CONVERSATION_KINDS = ["direct", "group"] as const;
export type ConversationKind = (typeof CONVERSATION_KINDS)[number];

export const CONVERSATION_RESOURCE_KINDS = ["image", "file"] as const;
export type ConversationResourceKind =
  (typeof CONVERSATION_RESOURCE_KINDS)[number];

export interface ConversationMessageResource {
  readonly index: number;
  readonly kind: ConversationResourceKind;
  readonly name: string;
  readonly mime_type?: string | undefined;
}

export interface ConversationSummary {
  readonly conversation_id: string;
  readonly title: string;
  readonly kind: ConversationKind;
  readonly updated_at: string;
  readonly source_url?: string | undefined;
}

export interface ConversationMessagePreview {
  readonly message_id: string;
  readonly sent_at: string;
  readonly sender_label: string;
  readonly content: string;
  readonly content_digest: string;
  readonly resources?: readonly ConversationMessageResource[] | undefined;
}

export interface ConversationListing {
  readonly provider: string;
  readonly account_label: string;
  readonly conversations: readonly ConversationSummary[];
}

export interface ConversationPage {
  readonly provider: string;
  readonly account_label: string;
  readonly conversation_id: string;
  readonly title: string;
  readonly kind: ConversationKind;
  readonly start_at: string;
  readonly end_at: string;
  readonly messages: readonly ConversationMessagePreview[];
  readonly source_url?: string | undefined;
  readonly next_cursor?: string | undefined;
}

export interface ConversationMessageAddResult {
  readonly inbox_item_id: InboxItemId;
  readonly revision: number;
}

export interface ConversationReplyPlanResult {
  readonly plan_id: string;
  readonly revision: number;
}
