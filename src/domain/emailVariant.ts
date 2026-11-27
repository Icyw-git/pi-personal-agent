/**
 * LATER-05：邮件变体载荷的纯规则。
 *
 * 只比较声明与摘要：不读取正文、不查询联系人、不连接账户、不创建计划、
 * 不派发、不发送。每个动作的能力必须由宿主显式开放，不继承 `email.send`。
 */

import type {
  EmailVariant,
  EmailVariantCapabilities,
  EmailVariantRejectionReason,
  EmailVariantRegistration,
  EmailVariantSource,
} from "../contracts/emailVariant.js";

const VISIBILITY_RANK: Readonly<Record<string, number>> = {
  private: 0,
  restricted: 1,
  public: 2,
};

export type EmailVariantValidation =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: EmailVariantRejectionReason };

function rejected(
  reason: EmailVariantRejectionReason,
): EmailVariantValidation {
  return { ok: false, reason };
}

/**
 * 校验变体载荷。
 *
 * 固定顺序：能力 → 重复收件人 → 重复附件 → 来源 → 线程 → 主题 → 披露范围
 * → 收件人 → 正文来源。
 *
 * 能力门先于一切内容检查，避免“未开放的动作”被当成普通载荷错误；也避免
 * 通过“来源缺失”与“来源不符”的差异探测哪些来源已登记。重复项在来源比对
 * 之前拒绝，否则同一 `recipient_ref` 重复出现会被计入收件人数，派发时可能
 * 重复投递。
 */
export function validateEmailVariant(
  source: EmailVariantSource | undefined,
  variant: EmailVariant,
  capabilities: EmailVariantCapabilities | undefined,
): EmailVariantValidation {
  if (capabilities?.[variant.kind] !== true) {
    return rejected("capability_not_granted");
  }
  if (
    new Set(variant.recipients.map((item) => item.recipient_ref)).size !==
    variant.recipients.length
  ) {
    return rejected("duplicate_recipient");
  }
  if (
    new Set(variant.attachment_digests).size !==
    variant.attachment_digests.length
  ) {
    return rejected("duplicate_attachment");
  }
  if (
    source === undefined ||
    variant.source_message_id !== source.source_message_id ||
    variant.source_digest !== source.source_digest
  ) {
    return rejected("source_mismatch");
  }
  if (variant.thread_digest !== source.thread_digest) {
    return rejected("thread_mismatch");
  }
  if (variant.subject_digest !== source.subject_digest) {
    return rejected("subject_mismatch");
  }
  // 变体不得把来源内容披露到更宽的范围。
  if (
    (VISIBILITY_RANK[variant.visibility] ?? 2) >
    (VISIBILITY_RANK[source.visibility] ?? 2)
  ) {
    return rejected("visibility_widened");
  }
  if (variant.kind === "reply") {
    // 回复只回来源发件人，且恰好一位；多人回复必须用 reply_all 并显式声明。
    if (
      variant.recipients.length !== 1 ||
      variant.recipients[0]?.source !== "source_sender"
    ) {
      return rejected("recipient_not_allowed");
    }
  }
  if (variant.kind === "reply_all") {
    if (
      variant.recipients.some(
        (item) =>
          item.source !== "source_sender" &&
          item.source !== "source_recipients",
      )
    ) {
      return rejected("recipient_not_allowed");
    }
  }
  if (variant.kind === "forward") {
    // 转发必须显式新增第三方，不能只沿用来源发件人。
    if (
      !variant.recipients.some((item) => item.source === "explicit") ||
      variant.recipients.some(
        (item) =>
          item.source !== "explicit" && item.source !== "source_sender",
      )
    ) {
      return rejected("recipient_not_allowed");
    }
  }
  // AUDIT-46：`source_sender`/`source_recipients` 标签必须命中宿主提供的
  // 来源集合；只凭标签不能证明成员身份，伪标的第三方一律拒绝。
  for (const recipient of variant.recipients) {
    if (recipient.source === "source_sender") {
      if (source.sender_ref === undefined || recipient.recipient_ref !== source.sender_ref) {
        return rejected("recipient_not_allowed");
      }
      continue;
    }
    if (recipient.source === "source_recipients") {
      if (
        source.recipient_refs === undefined ||
        !source.recipient_refs.includes(recipient.recipient_ref)
      ) {
        return rejected("recipient_not_allowed");
      }
    }
  }
  if (variant.kind !== "forward" && variant.attachment_digests.length > 0) {
    return rejected("body_source_not_allowed");
  }
  return { ok: true };
}

/** 登记结果只到“声明自洽”；不创建计划、不批准、不派发。 */
export function registerEmailVariant(
  source: EmailVariantSource | undefined,
  variant: EmailVariant,
  capabilities: EmailVariantCapabilities | undefined,
): EmailVariantRegistration {
  const validation = validateEmailVariant(source, variant, capabilities);
  if (!validation.ok) {
    return Object.freeze({
      outcome: "rejected" as const,
      variant_id: variant.variant_id,
      kind: variant.kind,
      reason: validation.reason,
    });
  }
  return Object.freeze({
    outcome: "accepted" as const,
    variant_id: variant.variant_id,
    kind: variant.kind,
    recipient_count: variant.recipients.length,
    attachment_count: variant.attachment_digests.length,
    visibility: variant.visibility,
    grants: "none" as const,
    execution: "not_run" as const,
    synthetic: true as const,
  });
}
