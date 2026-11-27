import type {
  CloudDocumentSearchType,
} from "../contracts/cloudDocument.js";

/** 云文档窄只读端口；实现负责授权、主体、链接和结果范围核验。 */
export type CloudDocumentReadRequest =
  | { readonly url: string }
  | { readonly document_id: string };

export interface CloudDocumentSearchRequest {
  readonly query: string;
  readonly limit: number;
}

export interface CloudDocumentSearchResult {
  readonly document_id: string;
  readonly document_type: CloudDocumentSearchType;
  readonly title: string;
}

export interface CloudDocumentSearchListing {
  readonly provider_id: string;
  readonly provider_label: string;
  readonly account_id: string;
  readonly account_label: string;
  readonly query: string;
  readonly results: readonly CloudDocumentSearchResult[];
  readonly truncated: boolean;
  readonly limits: {
    readonly results: number;
  };
}

export interface CloudDocumentSnapshot {
  readonly provider_id: string;
  readonly provider_label: string;
  readonly account_id: string;
  readonly account_label: string;
  readonly document_id: string;
  readonly title: string;
  readonly content: string;
  readonly source_url: string;
  readonly revision: number;
  readonly observed_at: string;
}

export interface CloudDocumentReader {
  readonly provider_id: string;
  readonly provider_label: string;
  readDocument(
    request: CloudDocumentReadRequest,
  ): Promise<CloudDocumentSnapshot>;
  searchDocuments(
    request: CloudDocumentSearchRequest,
  ): Promise<CloudDocumentSearchListing>;
}
