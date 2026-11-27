import { addAbortListener } from "node:events";
import { MAX_EMAIL_ATTACHMENT_BYTES } from "../contracts/action.js";
import { AppError } from "../contracts/errors.js";
import { makeInboxItemId, type InboxItemId } from "../contracts/ids.js";
import { mobileAgentMimeTypeSchema } from "../contracts/schemas.js";
import { assertAccountUsable } from "../domain/action.js";
import { requireActivePairedDevice } from "../domain/device.js";
import type { DomainTransaction } from "../ports/domainStore.js";
import type { EmailAttachmentReader, EmailReadConnector } from "../ports/emailReadConnector.js";
import { mobileAgentFileMimeType, sanitizeMobileAgentFileName } from "./mobileAgentAttachments.js";
import { readStoredEmail, type StoredEmailAttachmentSource } from "./storedEmail.js";
import { requirePairedDeviceActor, runCommandAsync, type ApplicationDeps } from "./support.js";

export interface MobileEmailAttachmentSource {
  readonly accountId: string;
  readonly connector: EmailAttachmentReader & Pick<EmailReadConnector, "readSubject">;
  readonly allowedInboxItemIds?: ReadonlySet<InboxItemId>;
}

function readable(reader: EmailAttachmentReader, metadata: StoredEmailAttachmentSource): boolean {
  return metadata.source_ref !== undefined &&
    (reader.attachmentSizeKind === "transfer" || metadata.size_bytes <= MAX_EMAIL_ATTACHMENT_BYTES);
}

/** Shared byte bound for direct downloads and attachments copied into a draft. */
export async function readStoredEmailAttachment(
  reader: EmailAttachmentReader,
  accountId: string,
  remoteMessageId: string,
  metadata: StoredEmailAttachmentSource,
  signal?: AbortSignal,
): Promise<Buffer> {
  if (metadata.source_ref === undefined) throw new AppError("precondition_failed", "附件来源不可用");
  if (reader.attachmentSizeKind !== "transfer" && metadata.size_bytes > MAX_EMAIL_ATTACHMENT_BYTES) {
    throw new AppError("payload_too_large");
  }
  const { content } = await reader.readAttachment({
    account_id: accountId, remote_message_id: remoteMessageId,
    source_ref: metadata.source_ref, max_bytes: MAX_EMAIL_ATTACHMENT_BYTES,
    ...(signal === undefined ? {} : { signal }),
  });
  signal?.throwIfAborted();
  if (content.byteLength > MAX_EMAIL_ATTACHMENT_BYTES) throw new AppError("payload_too_large");
  if (reader.attachmentSizeKind !== "transfer" && metadata.size_bytes > 0 && content.byteLength !== metadata.size_bytes) {
    throw new AppError("connector_response_invalid", "附件大小与已保存的邮件不一致");
  }
  return Buffer.from(content);
}

function mailboxAddress(value: string): string {
  return value.trim().toLowerCase();
}

const READ_TIMEOUT_MS = 15_000;

async function readWithinDeadline<T>(
  read: (signal: AbortSignal) => Promise<T>,
  caller?: AbortSignal,
): Promise<T> {
  const cancelled = new AppError("precondition_failed", "附件读取已取消");
  if (caller?.aborted) throw cancelled;
  const deadline = new AbortController();
  const expired = new AppError("deadline_exceeded");
  const signal = caller === undefined ? deadline.signal : AbortSignal.any([caller, deadline.signal]);
  const timer = setTimeout(() => deadline.abort(expired), READ_TIMEOUT_MS);
  let subscription: Disposable | undefined;
  try {
    const interruption = new Promise<never>((_, reject) => {
      subscription = addAbortListener(signal, () => reject(deadline.signal.aborted ? expired : cancelled));
    });
    return await Promise.race([interruption, read(signal)]);
  } finally {
    clearTimeout(timer);
    subscription?.[Symbol.dispose]();
  }
}

/** Resolve the exact stored attachment only in the mailbox wired by the host. */
export class StoredEmailAttachmentService {
  constructor(private readonly deps: ApplicationDeps, private readonly source: MobileEmailAttachmentSource) {}

  listForDevice(actor: unknown, inboxId: string): readonly number[] {
    return this.describeForDevice(actor, inboxId)?.attachments.map(({ index }) => index) ?? [];
  }

  describeForDevice(actor: unknown, inboxId: string, revision?: number) {
    const device = requirePairedDeviceActor(actor);
    return this.deps.store.read((tx) => {
      requireActivePairedDevice(tx.findDevice(device.device_id));
      const snapshot = this.findSource(tx, makeInboxItemId(inboxId));
      if (snapshot?.account.state !== "active" ||
          (revision !== undefined && revision !== snapshot.item.revision)) return undefined;
      return {
        subject: snapshot.email.subject,
        attachments: snapshot.email.attachment_sources.flatMap((attachment, index) =>
          readable(this.source.connector, attachment) ? [{ index: index + 1, name: attachment.file_name }] : []),
      };
    });
  }

  async downloadForDevice(actor: unknown, inboxId: string, revision: number, index: number, signal?: AbortSignal) {
    const device = requirePairedDeviceActor(actor);
    const id = makeInboxItemId(inboxId);
    return runCommandAsync(this.deps, "readStoredEmailAttachment", async () => {
      const original = this.deps.store.read((tx) => {
        requireActivePairedDevice(tx.findDevice(device.device_id));
        const snapshot = this.findSource(tx, id);
        if (snapshot === undefined) throw new AppError("precondition_failed", "邮件附件不可用");
        if (snapshot.item.revision !== revision) throw new AppError("revision_conflict");
        const metadata = snapshot.email.attachment_sources[index - 1];
        if (metadata === undefined || !readable(this.source.connector, metadata)) {
          throw new AppError("precondition_failed", "这个附件未开放下载");
        }
        assertAccountUsable(snapshot.account, snapshot.account.subject_ref, snapshot.account.consent_version);
        return { ...snapshot, metadata, subject: tx.getObject(snapshot.account.subject_ref).content };
      });
      const assertCurrent = () => this.deps.store.read((tx) => {
        requireActivePairedDevice(tx.findDevice(device.device_id));
        assertAccountUsable(tx.findAccount(this.source.accountId),
          original.account.subject_ref, original.account.consent_version);
        if (tx.findInboxItem(id)?.revision !== revision) throw new AppError("revision_conflict");
      });
      const content = await readWithinDeadline(async (readSignal) => {
        const { email_address: actual } = await this.source.connector.readSubject(readSignal);
        readSignal.throwIfAborted();
        if (mailboxAddress(actual) !== mailboxAddress(original.subject)) {
          throw new AppError("account_subject_mismatch");
        }
        assertCurrent();
        return readStoredEmailAttachment(
          this.source.connector, this.source.accountId,
          original.email.remote_message_id, original.metadata, readSignal,
        );
      }, signal);
      assertCurrent();
      const name = sanitizeMobileAgentFileName(original.metadata.file_name);
      const declaredMime = mobileAgentMimeTypeSchema.safeParse(
        original.metadata.content_type.toLowerCase().split(";", 1)[0]?.trim(),
      );
      return {
        name,
        content,
        mime_type: !declaredMime.success || declaredMime.data === "application/octet-stream"
          ? mobileAgentFileMimeType(name)
          : declaredMime.data,
      };
    });
  }

  private findSource(tx: DomainTransaction, id: InboxItemId) {
    if (this.source.allowedInboxItemIds?.has(id) === false) return undefined;
    const item = tx.findInboxItem(id);
    if (
      item?.source.source_kind !== "email" || item.account_id !== this.source.accountId ||
      item.state === "archived" || item.state === "dismissed"
    ) return undefined;
    const account = tx.findAccount(this.source.accountId);
    if (account?.service !== "email") return undefined;
    const email = readStoredEmail(tx.getObject(item.content_ref).content);
    if (email?.remote_message_id !== item.source.source_id ||
        email.attachment_sources.length !== email.attachments.length) return undefined;
    return { item, account, email };
  }
}
