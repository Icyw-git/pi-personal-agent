/** 飞书云文档的受限搜索、单篇预览与显式加入收集箱用例。 */

import { z } from "zod";
import {
  cloudDocumentAddInputSchema,
  cloudDocumentIdSchema,
  cloudDocumentSearchInputSchema,
  cloudDocumentReadInputSchema,
  CLOUD_DOCUMENT_SEARCH_TYPES,
  normalizeCloudDocumentUrl,
  type CloudDocumentAddResult,
  type CloudDocumentPreview,
  type CloudDocumentSearchPreview,
} from "../contracts/cloudDocument.js";
import { AppError } from "../contracts/errors.js";
import {
  parseInput,
} from "../contracts/schemas.js";
import type { CloudDocumentReader, CloudDocumentSnapshot } from "../ports/cloudDocumentReader.js";
import type { InboxItem } from "../contracts/entities.js";
import type { InboxService } from "./inboxService.js";
import {
  digestParts,
  requirePairedDeviceActor,
  runCommandAsync,
  type ApplicationDeps,
} from "./support.js";

interface ValidatedSnapshot {
  readonly snapshot: CloudDocumentSnapshot;
  readonly source_url: string;
  readonly content_digest: string;
}

function validateSnapshot(
  reader: CloudDocumentReader,
  snapshot: CloudDocumentSnapshot,
): ValidatedSnapshot {
  if (
    snapshot.provider_id !== reader.provider_id ||
    snapshot.provider_label.length === 0 ||
    snapshot.account_id.length === 0 ||
    snapshot.account_label.length === 0 ||
    snapshot.document_id.length === 0 ||
    snapshot.title.length === 0 ||
    snapshot.content.length === 0 ||
    !Number.isSafeInteger(snapshot.revision) ||
    snapshot.revision < 1 ||
    !Number.isFinite(Date.parse(snapshot.observed_at))
  ) {
    throw new AppError("connector_response_invalid");
  }
  const sourceUrl = normalizeCloudDocumentUrl(snapshot.source_url);
  return {
    snapshot,
    source_url: sourceUrl,
    content_digest: digestParts([
      snapshot.provider_id,
      snapshot.account_id,
      snapshot.document_id,
      snapshot.title,
      snapshot.content,
      sourceUrl,
      String(snapshot.revision),
    ]),
  };
}

function previewOf(validated: ValidatedSnapshot): CloudDocumentPreview {
  const { snapshot } = validated;
  return {
    provider: snapshot.provider_label,
    account_label: snapshot.account_label,
    document_id: snapshot.document_id,
    title: snapshot.title,
    content: snapshot.content,
    source_url: validated.source_url,
    revision: snapshot.revision,
    content_digest: validated.content_digest,
    observed_at: snapshot.observed_at,
  };
}

function validateSearch(
  reader: CloudDocumentReader,
  listing: Awaited<ReturnType<CloudDocumentReader["searchDocuments"]>>,
  query: string,
  requestedLimit: number,
): CloudDocumentSearchPreview {
  if (
    listing.provider_id !== reader.provider_id ||
    listing.provider_label.length === 0 ||
    listing.account_id.length === 0 ||
    listing.account_label.length === 0 ||
    listing.query !== query ||
    listing.results.length > requestedLimit ||
    listing.limits.results !== requestedLimit
  ) {
    throw new AppError("connector_response_invalid");
  }
  const ids = new Set<string>();
  for (const result of listing.results) {
    if (
      result.document_id.length === 0 ||
      result.document_id.length > 128 ||
      result.title.length === 0 ||
      result.title.length > 256 ||
      !CLOUD_DOCUMENT_SEARCH_TYPES.includes(result.document_type) ||
      ids.has(result.document_id)
    ) {
      throw new AppError("connector_response_invalid");
    }
    ids.add(result.document_id);
  }
  return {
    provider: listing.provider_label,
    account_label: listing.account_label,
    query: listing.query,
    results: listing.results,
    truncated: listing.truncated,
    limits: listing.limits,
  };
}

export class CloudDocumentService {
  constructor(
    private readonly deps: ApplicationDeps,
    private readonly reader: CloudDocumentReader,
    private readonly inbox: InboxService,
  ) {}

  async read(actor: unknown, input: unknown): Promise<CloudDocumentPreview> {
    requirePairedDeviceActor(actor);
    const parsed = parseInput(cloudDocumentReadInputSchema, input);
    return runCommandAsync(this.deps, "readCloudDocument", async () =>
      previewOf(
        validateSnapshot(
          this.reader,
          await this.reader.readDocument({
            url: normalizeCloudDocumentUrl(parsed.url),
          }),
        ),
      ),
    );
  }

  async readByDocumentId(
    actor: unknown,
    input: unknown,
  ): Promise<CloudDocumentPreview> {
    requirePairedDeviceActor(actor);
    const parsed = parseInput(
      z.strictObject({ document_id: cloudDocumentIdSchema }),
      input,
    );
    return runCommandAsync(this.deps, "readCloudDocument", async () =>
      previewOf(
        validateSnapshot(
          this.reader,
          await this.reader.readDocument({
            document_id: parsed.document_id,
          }),
        ),
      ),
    );
  }

  async search(
    actor: unknown,
    input: unknown,
  ): Promise<CloudDocumentSearchPreview> {
    requirePairedDeviceActor(actor);
    const parsed = parseInput(cloudDocumentSearchInputSchema, input);
    return runCommandAsync(this.deps, "search", async () =>
      validateSearch(
        this.reader,
        await this.reader.searchDocuments(parsed),
        parsed.query,
        parsed.limit,
      ),
    );
  }

  async addToInbox(
    actor: unknown,
    input: unknown,
  ): Promise<CloudDocumentAddResult> {
    requirePairedDeviceActor(actor);
    const parsed = parseInput(cloudDocumentAddInputSchema, input);
    return runCommandAsync(this.deps, "addCloudDocumentToInbox", async () => {
      const validated = validateSnapshot(
        this.reader,
        await this.reader.readDocument({
          url: normalizeCloudDocumentUrl(parsed.url),
        }),
      );
      if (validated.snapshot.document_id !== parsed.expected_document_id) {
        throw new AppError("revision_conflict", "云文档标识已变化");
      }
      if (validated.snapshot.revision !== parsed.expected_revision) {
        throw new AppError("revision_conflict", "云文档已更新");
      }
      if (validated.content_digest !== parsed.expected_content_digest) {
        throw new AppError("object_version_conflict", "云文档内容已变化");
      }

      const requestId = `document_${digestParts([
        validated.snapshot.provider_id,
        validated.snapshot.account_id,
        validated.snapshot.document_id,
        String(validated.snapshot.revision),
        validated.content_digest,
      ]).slice(0, 48)}`;
      const item: InboxItem = this.inbox.captureVerifiedExternalForDevice(actor, {
        request_id: requestId,
        connector_id: validated.snapshot.provider_id,
        account_id: validated.snapshot.account_id,
        source_kind: "document",
        source_id: validated.snapshot.document_id,
        source_url: validated.source_url,
        title: validated.snapshot.title,
        content: validated.snapshot.content,
        content_revision: validated.snapshot.revision,
        observed_at: validated.snapshot.observed_at,
      });
      return {
        inbox_item_id: item.inbox_item_id,
        revision: item.revision,
      };
    });
  }
}
