/**
 * 合成云文档读取器：只从内存种子返回文本，不联网、不读取账户或凭据。
 */

import { AppError } from "../../contracts/errors.js";
import {
  CLOUD_DOCUMENT_SEARCH_MAX_RESULTS,
  normalizeCloudDocumentUrl,
} from "../../contracts/cloudDocument.js";
import type {
  CloudDocumentReadRequest,
  CloudDocumentReader,
  CloudDocumentSearchListing,
  CloudDocumentSearchRequest,
  CloudDocumentSnapshot,
} from "../../ports/cloudDocumentReader.js";

export const FAKE_CLOUD_DOCUMENT_PROVIDER_ID = "fake-cloud-documents";

export type FakeCloudDocumentAccess =
  | "readable"
  | "forbidden"
  | "reauth_required"
  | "revoked"
  | "unavailable";

export interface FakeCloudDocumentSeed {
  readonly document_id: string;
  readonly url: string;
  readonly title: string;
  readonly content: string;
  readonly revision: number;
  readonly observed_at: string;
}

interface StoredDocument extends FakeCloudDocumentSeed {
  readonly normalized_url: string;
  access: FakeCloudDocumentAccess;
}

export interface FakeCloudDocumentReaderOptions {
  readonly origin: string;
  readonly account_id?: string | undefined;
  readonly account_label?: string | undefined;
  readonly documents?: readonly FakeCloudDocumentSeed[] | undefined;
}

function validateText(value: string, field: "title" | "content" | "document_id"): string {
  if (
    value.length === 0 ||
    value.length > (field === "content" ? 256 * 1024 : 256) ||
    /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value)
  ) {
    throw new AppError("invalid_request", `合成云文档 ${field} 无效`);
  }
  return value;
}

export class FakeCloudDocumentReader implements CloudDocumentReader {
  readonly provider_id = FAKE_CLOUD_DOCUMENT_PROVIDER_ID;
  readonly provider_label = "合成云文档";
  readonly account_id: string;
  readonly account_label: string;
  readonly requests: CloudDocumentReadRequest[] = [];
  readonly searchRequests: CloudDocumentSearchRequest[] = [];

  private readonly origin: string;
  private readonly documentsByUrl = new Map<string, StoredDocument>();
  private readonly documentsById = new Map<string, StoredDocument>();

  constructor(options: FakeCloudDocumentReaderOptions) {
    this.origin = new URL(options.origin).origin;
    this.account_id = options.account_id ?? "synthetic-document-account";
    this.account_label = options.account_label ?? "合成飞书账户";
    for (const seed of options.documents ?? []) {
      this.add(seed);
    }
  }

  get readCount(): number {
    return this.requests.length;
  }

  get searchCount(): number {
    return this.searchRequests.length;
  }

  add(seed: FakeCloudDocumentSeed): void {
    const normalizedUrl = normalizeCloudDocumentUrl(seed.url);
    if (new URL(normalizedUrl).origin !== this.origin) {
      throw new AppError("invalid_request", "合成云文档链接不在固定来源范围");
    }
    if (!Number.isSafeInteger(seed.revision) || seed.revision < 1) {
      throw new AppError("invalid_request", "合成云文档版本无效");
    }
    if (!Number.isFinite(Date.parse(seed.observed_at))) {
      throw new AppError("invalid_request", "合成云文档时间无效");
    }
    validateText(seed.document_id, "document_id");
    validateText(seed.title, "title");
    validateText(seed.content, "content");
    if (
      this.documentsByUrl.has(normalizedUrl) ||
      this.documentsById.has(seed.document_id)
    ) {
      throw new AppError("invalid_request", "合成云文档标识重复");
    }
    const stored: StoredDocument = {
      ...seed,
      normalized_url: normalizedUrl,
      access: "readable",
    };
    this.documentsByUrl.set(normalizedUrl, stored);
    this.documentsById.set(seed.document_id, stored);
  }

  setAccess(documentId: string, access: FakeCloudDocumentAccess): void {
    const document = this.documentsById.get(documentId);
    if (document === undefined) {
      throw new AppError("precondition_failed", "合成云文档不存在");
    }
    document.access = access;
  }

  updateDocument(
    documentId: string,
    patch: { readonly title: string; readonly content: string },
  ): number {
    const document = this.documentsById.get(documentId);
    if (document === undefined) {
      throw new AppError("precondition_failed", "合成云文档不存在");
    }
    const title = validateText(patch.title, "title");
    const content = validateText(patch.content, "content");
    Object.assign(document, {
      title,
      content,
      revision: document.revision + 1,
    });
    return document.revision;
  }

  async readDocument(
    request: CloudDocumentReadRequest,
  ): Promise<CloudDocumentSnapshot> {
    let document: StoredDocument | undefined;
    if ("url" in request) {
      const normalizedUrl = normalizeCloudDocumentUrl(request.url);
      this.requests.push({ url: normalizedUrl });
      document = this.documentsByUrl.get(normalizedUrl);
    } else {
      this.requests.push({ document_id: request.document_id });
      document = this.documentsById.get(request.document_id);
    }
    if (document === undefined) {
      throw new AppError("scope_denied");
    }
    switch (document.access) {
      case "readable":
        break;
      case "forbidden":
        throw new AppError("scope_denied");
      case "reauth_required":
        throw new AppError("reauth_required");
      case "revoked":
        throw new AppError("account_revoked");
      case "unavailable":
        throw new AppError("connector_unavailable");
    }
    return {
      provider_id: this.provider_id,
      provider_label: this.provider_label,
      account_id: this.account_id,
      account_label: this.account_label,
      document_id: document.document_id,
      title: document.title,
      content: document.content,
      source_url: document.normalized_url,
      revision: document.revision,
      observed_at: document.observed_at,
    };
  }

  async searchDocuments(
    request: CloudDocumentSearchRequest,
  ): Promise<CloudDocumentSearchListing> {
    const query = request.query.trim();
    if (
      query.length === 0 ||
      query.length > 200 ||
      !Number.isSafeInteger(request.limit) ||
      request.limit < 1 ||
      request.limit > CLOUD_DOCUMENT_SEARCH_MAX_RESULTS
    ) {
      throw new AppError("invalid_request", "合成云文档搜索范围无效");
    }
    this.searchRequests.push({ query, limit: request.limit });
    const needle = query.toLocaleLowerCase("zh-CN");
    const matches = [...this.documentsById.values()]
      .filter(
        (document) =>
          document.access === "readable" &&
          (
            document.title.toLocaleLowerCase("zh-CN").includes(needle) ||
            document.content.toLocaleLowerCase("zh-CN").includes(needle)
          ),
      )
      .sort((left, right) => left.document_id.localeCompare(right.document_id));
    return {
      provider_id: this.provider_id,
      provider_label: this.provider_label,
      account_id: this.account_id,
      account_label: this.account_label,
      query,
      results: matches.slice(0, request.limit).map((document) => ({
        document_id: document.document_id,
        document_type: "doc",
        title: document.title,
      })),
      truncated: matches.length > request.limit,
      limits: { results: request.limit },
    };
  }
}
