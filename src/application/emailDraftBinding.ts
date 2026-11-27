/**
 * 本地草稿载荷校验。
 *
 * 预览与“由草稿生成最终计划”必须使用同一份校验逻辑：只要预检 revision、
 * 载荷摘要、账户主体、可见性、线程或任一附件字节与草稿记录不一致就拒绝。
 * 校验只读私密对象，不联系连接器。
 */

import { AppError } from "../contracts/errors.js";
import type { EmailDraft } from "../contracts/action.js";
import {
  actionDigest,
  attachmentContentDigest,
  decodeAttachmentContent,
  parseCanonicalActionText,
  type ParsedCanonicalAction,
} from "../domain/action.js";
import type { DomainTransaction } from "../ports/domainStore.js";

export interface VerifiedDraft {
  readonly payload_text: string;
  readonly parsed: ParsedCanonicalAction;
  /** 与 `draft.attachments` 顺序一致的实际字节。 */
  readonly attachment_contents: readonly {
    readonly content: string;
    readonly content_encoding: "utf8" | "base64";
  }[];
}

function invalidDraftPayload(): never {
  throw new AppError("payload_digest_mismatch", "草稿载荷与摘要不匹配");
}

function refEqual(
  left: { readonly object_id: string; readonly object_revision: number },
  right: { readonly object_id: string; readonly object_revision: number },
): boolean {
  return (
    left.object_id === right.object_id &&
    left.object_revision === right.object_revision
  );
}

/**
 * 读取并逐项校验草稿载荷。
 *
 * `connectorId` 必须与草稿预检记录一致；调用方还应另行确认账户当前可用。
 */
export function verifyDraftTx(
  tx: DomainTransaction,
  draft: EmailDraft,
  connectorId: string,
): VerifiedDraft {
  if (
    draft.preflight.checked_revision !== draft.revision ||
    draft.preflight.connector_id !== connectorId
  ) {
    throw new AppError("internal_error", "草稿预检记录不一致");
  }
  let payloadText: string;
  try {
    payloadText = tx.getObject(draft.payload_ref).content;
  } catch {
    return invalidDraftPayload();
  }
  if (actionDigest(payloadText) !== draft.payload_digest) {
    return invalidDraftPayload();
  }
  const parsed = parseCanonicalActionText(payloadText);
  if (
    parsed.account_id !== draft.account_id ||
    !refEqual(parsed.account_subject_ref, draft.account_subject_ref) ||
    parsed.visibility !== draft.visibility ||
    parsed.target.thread_id !== draft.target.thread_id ||
    parsed.target.in_reply_to !== draft.target.in_reply_to ||
    parsed.attachments.length !== draft.attachments.length
  ) {
    return invalidDraftPayload();
  }

  const parsedById = new Map(
    parsed.attachments.map((attachment) => [attachment.attachment_id, attachment]),
  );
  const contents: {
    content: string;
    content_encoding: "utf8" | "base64";
  }[] = [];
  for (const attachment of draft.attachments) {
    const parsedAttachment = parsedById.get(attachment.attachment_id);
    if (
      parsedAttachment === undefined ||
      parsedAttachment.file_name !== attachment.file_name ||
      parsedAttachment.content_type !== attachment.content_type ||
      parsedAttachment.byte_length !== attachment.byte_length ||
      parsedAttachment.content_digest !== attachment.content_digest
    ) {
      return invalidDraftPayload();
    }
    let content: string;
    try {
      content = tx.getObject(attachment.content_ref).content;
    } catch {
      return invalidDraftPayload();
    }
    if (
      attachmentContentDigest(
        content,
        attachment.content_encoding ?? "utf8",
      ) !== attachment.content_digest ||
      decodeAttachmentContent(
        content,
        attachment.content_encoding ?? "utf8",
      ).length !== attachment.byte_length
    ) {
      return invalidDraftPayload();
    }
    contents.push({
      content,
      content_encoding: attachment.content_encoding ?? "utf8",
    });
  }

  return {
    payload_text: payloadText,
    parsed,
    attachment_contents: contents,
  };
}
