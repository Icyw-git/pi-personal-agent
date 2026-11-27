export interface StoredEmailContent {
  readonly remote_message_id: string;
  readonly subject: string;
  readonly from: string;
  readonly body: string;
  readonly attachments: readonly string[];
  readonly attachment_sources: readonly StoredEmailAttachmentSource[];
  readonly rfc_message_id?: string | undefined;
  readonly thread_id?: string | undefined;
  readonly date?: string | undefined;
  readonly to: readonly string[];
  readonly cc: readonly string[];
}

export interface StoredEmailAttachmentSource {
  readonly file_name: string;
  readonly content_type: string;
  readonly size_bytes: number;
  readonly source_ref?: string | undefined;
}

/** 从 R6 保存的纯文本信封提取阅读字段。旧格式仍可按原文显示。 */
export function readStoredEmail(content: string): StoredEmailContent | undefined {
  if (!content.startsWith("[email]\n")) return undefined;
  const boundary = content.indexOf("\n---\n");
  if (boundary < 0) return undefined;
  const header = content.slice(0, boundary);
  const remoteMessageId = /^message_id: (.*)$/mu.exec(header)?.[1];
  const subject = /^subject: (.*)$/mu.exec(header)?.[1];
  const from = /^from: (.*)$/mu.exec(header)?.[1];
  if (
    remoteMessageId === undefined ||
    subject === undefined ||
    from === undefined
  ) {
    return undefined;
  }
  const rfcMessageId = /^rfc_message_id: (<[^<>\s]+@[^<>\s]+>)$/mu.exec(header)?.[1];
  const threadId = /^thread_id: (.*)$/mu.exec(header)?.[1];
  const date = /^date: (.*)$/mu.exec(header)?.[1];
  const rawAttachmentSources =
    /^attachment_sources: (.*)$/mu.exec(header)?.[1];
  return {
    remote_message_id: remoteMessageId,
    subject: subject || "无主题",
    from: from || "发件人未知",
    body: content.slice(boundary + "\n---\n".length),
    attachments: Array.from(header.matchAll(/^attachment: (.*)$/gmu), (match) => match[1]!),
    attachment_sources: storedAttachmentSources(rawAttachmentSources),
    ...(rfcMessageId === undefined ? {} : { rfc_message_id: rfcMessageId }),
    ...(threadId === undefined || threadId === "(none)"
      ? {}
      : { thread_id: threadId }),
    ...(date === undefined || date.length === 0 ? {} : { date }),
    to: storedAddresses(header, "to"),
    cc: storedAddresses(header, "cc"),
  };
}

function storedAttachmentSources(
  raw: string | undefined,
): readonly StoredEmailAttachmentSource[] {
  if (raw === undefined) return [];
  try {
    const value = JSON.parse(raw) as unknown;
    if (!Array.isArray(value)) return [];
    return value.flatMap((entry) => {
      if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
        return [];
      }
      const record = entry as Record<string, unknown>;
      if (
        typeof record.file_name !== "string" ||
        typeof record.content_type !== "string" ||
        typeof record.size_bytes !== "number" ||
        !Number.isSafeInteger(record.size_bytes) ||
        record.size_bytes < 0
      ) {
        return [];
      }
      return [{
        file_name: record.file_name,
        content_type: record.content_type,
        size_bytes: record.size_bytes,
        ...(typeof record.source_ref === "string" &&
            record.source_ref.length > 0 &&
            !/[\u0000-\u001f\u007f]/u.test(record.source_ref)
          ? { source_ref: record.source_ref }
          : {}),
      }];
    });
  } catch {
    return [];
  }
}

function storedAddresses(
  header: string,
  name: "to" | "cc",
): readonly string[] {
  const raw = new RegExp(`^${name}: (.*)$`, "mu").exec(header)?.[1];
  if (raw === undefined) return [];
  try {
    const value = JSON.parse(raw) as unknown;
    return Array.isArray(value)
      ? value.filter((address): address is string =>
          typeof address === "string" &&
          address.length > 0 &&
          !/[\u0000-\u0020\u007f,;<>]/u.test(address)
        )
      : [];
  } catch {
    return [];
  }
}
