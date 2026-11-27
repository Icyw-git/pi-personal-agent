/**
 * LATER-05 切片 1：邮件变体（reply/reply_all/forward）的离线载荷契约。
 *
 * 设计约束（R7 §6 未覆盖与后续门槛、路线图 LATER-05）：
 * - 每个动作独立定义载荷、披露范围、能力与验收，不随 `email.send` 自动开放；
 * - 变体必须显式声明引用哪一封来源邮件，且只引用本地已存消息的安全摘要；
 * - reply_all 会扩大收件人集合，必须单独给出收件人清单与披露声明；
 * - forward 会把正文转给新的第三方，必须单独声明新增收件人与正文披露。
 *
 * 本切片只校验声明与摘要：不读取邮件正文、不查询联系人、不连接任何账户、
 * 不创建计划、不派发、不发送。真实接入须由用户点名对象与效果后另批进行。
 */

import { z } from "zod";
import {
  resourceDigestSchema,
  resourceIdentifierSchema,
} from "./resources.js";

/**
 * 变体动作：各自独立，不继承 `email.send` 的批准或能力。
 * 首版只登记载荷与披露声明，不开放任何派发路径。
 */
export const EMAIL_VARIANT_KINDS = [
  "reply",
  "reply_all",
  "forward",
] as const;
export type EmailVariantKind = (typeof EMAIL_VARIANT_KINDS)[number];

/** 变体新增的收件人来源；用于区分“沿用来源”与“显式新增第三方”。 */
export const EMAIL_VARIANT_RECIPIENT_SOURCES = [
  "source_sender",
  "source_recipients",
  "explicit",
] as const;
export type EmailVariantRecipientSource =
  (typeof EMAIL_VARIANT_RECIPIENT_SOURCES)[number];

/** 正文来源：回复引用原文摘要，转发可带或不带原文。 */
export const EMAIL_VARIANT_BODY_SOURCES = [
  "new_only",
  "quote_source",
] as const;
export type EmailVariantBodySource =
  (typeof EMAIL_VARIANT_BODY_SOURCES)[number];

export const EMAIL_VARIANT_MAX_RECIPIENTS = 32;

const recipientSchema = z.strictObject({
  /** 收件人标识只作内部引用，不承载真实地址。 */
  recipient_ref: resourceIdentifierSchema,
  source: z.enum(EMAIL_VARIANT_RECIPIENT_SOURCES),
});

export const emailVariantSchema = z
  .strictObject({
    variant_id: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/u, "invalid_variant_id"),
    kind: z.enum(EMAIL_VARIANT_KINDS),
    /** 来源消息的安全摘要与标识；不保存正文或真实地址。 */
    source_message_id: resourceIdentifierSchema,
    source_digest: resourceDigestSchema,
    /** 来源消息所在线程摘要；用于防止跨线程回复。 */
    thread_digest: resourceDigestSchema,
    subject_digest: resourceDigestSchema,
    recipients: z.array(recipientSchema).min(1).max(EMAIL_VARIANT_MAX_RECIPIENTS),
    body_source: z.enum(EMAIL_VARIANT_BODY_SOURCES),
    /** 正文摘要；不含正文。 */
    body_digest: resourceDigestSchema,
    /** 附件摘要清单；空表示不转发附件。 */
    attachment_digests: z.array(resourceDigestSchema).max(16),
    /** 披露范围：变体不得比来源更宽。 */
    visibility: z.enum(["private", "restricted", "public"]),
    synthetic: z.literal(true),
  })
  .refine(
    (variant) =>
      variant.kind === "forward"
        ? variant.body_source === "quote_source" || variant.body_source === "new_only"
        : true,
    "invalid_body_source",
  )
  .refine(
    (variant) =>
      variant.kind === "reply" || variant.kind === "reply_all"
        ? variant.recipients.every(
            (recipient) => recipient.source !== "explicit",
          ) || variant.recipients.some((recipient) => recipient.source === "source_sender")
        : true,
    "invalid_recipient_source",
  );
export type EmailVariant = z.infer<typeof emailVariantSchema>;

/** 来源消息的只读声明：变体必须与来源的线程、披露范围自洽。 */
export interface EmailVariantSource {
  readonly source_message_id: string;
  readonly source_digest: string;
  readonly thread_digest: string;
  readonly subject_digest: string;
  readonly visibility: "private" | "restricted" | "public";
  /**
   * AUDIT-46：来源消息的发件人与收件人引用集合（由宿主提供）。
   *
   * 只校验调用方填写的 `source` 标签不足以证明成员身份：伪标为
   * `source_sender` 的第三方也会通过。缺省表示宿主未提供，相关来源标签
   * 一律按未确认处理。
   */
  readonly sender_ref?: string | undefined;
  readonly recipient_refs?: readonly string[] | undefined;
}

export const EMAIL_VARIANT_REJECTION_REASONS = [
  "capability_not_granted",
  "duplicate_recipient",
  "duplicate_attachment",
  "source_mismatch",
  "thread_mismatch",
  "subject_mismatch",
  "visibility_widened",
  "recipient_not_allowed",
  "body_source_not_allowed",
] as const;
export type EmailVariantRejectionReason =
  (typeof EMAIL_VARIANT_REJECTION_REASONS)[number];

/**
 * 登记结果只表示“载荷声明自洽”；不表示已创建计划、已批准或可派发。
 * 每个变体动作的能力必须由宿主显式开放，不随 `email.send` 自动继承。
 */
export type EmailVariantRegistration =
  | {
      readonly outcome: "accepted";
      readonly variant_id: string;
      readonly kind: EmailVariantKind;
      readonly recipient_count: number;
      readonly attachment_count: number;
      readonly visibility: "private" | "restricted" | "public";
      /** 仅登记声明；不创建计划、不批准、不派发。 */
      readonly grants: "none";
      readonly execution: "not_run";
      readonly synthetic: true;
    }
  | {
      readonly outcome: "rejected";
      readonly variant_id: string;
      readonly kind: EmailVariantKind;
      readonly reason: EmailVariantRejectionReason;
    };

/** 能力门：宿主显式声明开放哪些变体动作；缺省全部关闭。 */
export const emailVariantCapabilitiesSchema = z
  .strictObject({
    reply: z.boolean(),
    reply_all: z.boolean(),
    forward: z.boolean(),
  })
  .optional();
export type EmailVariantCapabilities = NonNullable<
  z.infer<typeof emailVariantCapabilitiesSchema>
>;

export const emailVariantRefSchema = z.strictObject({
  variant_id: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/u, "invalid_variant_id"),
});
export type EmailVariantRef = z.infer<typeof emailVariantRefSchema>;

/** 只读摘要：不含正文、地址或附件名。 */
export interface EmailVariantSummary {
  readonly variant_id: string;
  readonly kind: EmailVariantKind;
  readonly source_message_id: string;
  readonly recipient_count: number;
  readonly attachment_count: number;
  readonly visibility: "private" | "restricted" | "public";
  readonly body_source: EmailVariantBodySource;
  readonly enabled: boolean;
  readonly grants: "none";
  readonly execution: "not_run";
}

export interface EmailVariantListView {
  readonly variants: readonly EmailVariantSummary[];
  readonly total: number;
  /** 宿主显式开放的能力；未开放的动作即使登记也保持禁用。 */
  readonly capabilities: {
    readonly reply: boolean;
    readonly reply_all: boolean;
    readonly forward: boolean;
  };
  readonly dispatch_supported: false;
  readonly real_execution: "not_run";
  readonly synthetic: true;
}
