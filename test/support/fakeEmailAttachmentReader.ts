import { AppError } from "../../src/contracts/errors.js";
import type {
  EmailAttachmentBytes,
  EmailAttachmentReadRequest,
  EmailAttachmentReader,
} from "../../src/ports/emailReadConnector.js";

export class FakeEmailAttachmentReader implements EmailAttachmentReader {
  readonly calls: EmailAttachmentReadRequest[] = [];
  private readonly contents = new Map<string, Buffer>();

  set(
    request: Pick<
      EmailAttachmentReadRequest,
      "account_id" | "remote_message_id" | "source_ref"
    >,
    content: Uint8Array,
  ): void {
    this.contents.set(
      `${request.account_id}\u0000${request.remote_message_id}\u0000${request.source_ref}`,
      Buffer.from(content),
    );
  }

  async readAttachment(
    request: EmailAttachmentReadRequest,
  ): Promise<EmailAttachmentBytes> {
    this.calls.push({ ...request });
    const content = this.contents.get(
      `${request.account_id}\u0000${request.remote_message_id}\u0000${request.source_ref}`,
    );
    if (content === undefined || content.length > request.max_bytes) {
      throw new AppError("precondition_failed", "synthetic attachment unavailable");
    }
    return { content };
  }
}
