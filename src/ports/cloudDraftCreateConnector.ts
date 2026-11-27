/** 合成云草稿连接器的窄写、读端口。 */

export interface CloudDraftCreateRequest {
  readonly operation_id: string;
  readonly account_id: string;
  readonly local_draft_id: string;
  readonly local_revision: number;
  readonly payload_digest: string;
  readonly subject: string;
  readonly to: readonly string[];
  readonly cc: readonly string[];
  readonly bcc: readonly string[];
  readonly body: string;
  readonly attachments: readonly {
    readonly file_name: string;
    readonly content_type: string;
    readonly content: string;
    readonly content_encoding: "utf8" | "base64";
  }[];
}

export type CloudDraftCreateResult =
  | {
      readonly kind: "created";
      readonly remote_draft_id: string;
      readonly remote_content_digest: string;
    }
  | {
      readonly kind: "rejected";
      readonly code: "connector_unavailable" | "precondition_failed" | "verification_mismatch";
    };

export type CloudDraftCreateQueryResult =
  | {
      readonly kind: "found";
      readonly remote_draft_id: string;
      readonly remote_content_digest: string;
    }
  | { readonly kind: "not_found" }
  | {
      readonly kind: "failed";
      readonly code: "connector_unavailable" | "verification_unavailable";
    };

export interface CloudDraftUpdateRequest extends CloudDraftCreateRequest {
  readonly remote_draft_id: string;
  readonly expected_remote_content_digest: string;
}

export type CloudDraftUpdateResult =
  | Extract<CloudDraftCreateResult, { readonly kind: "rejected" }>
  | {
      readonly kind: "updated";
      readonly remote_draft_id: string;
      readonly remote_content_digest: string;
    };

export interface CloudDraftDeleteRequest {
  readonly operation_id: string;
  readonly account_id: string;
  readonly remote_draft_id: string;
  readonly expected_remote_content_digest: string;
}

type CloudDraftDeleted = { readonly kind: "deleted"; readonly remote_draft_id: string };
export type CloudDraftDeleteResult =
  | Extract<CloudDraftCreateResult, { readonly kind: "rejected" }>
  | CloudDraftDeleted;
export type CloudDraftOperationQueryResult = CloudDraftCreateQueryResult | CloudDraftDeleted;

export interface CloudDraftCreateConnector {
  readonly connector_id: string;
  create(request: CloudDraftCreateRequest): Promise<CloudDraftCreateResult>;
  /** Mutate only if the target still matches the expected remote version. */
  update(request: CloudDraftUpdateRequest): Promise<CloudDraftUpdateResult>;
  /** Delete only if the target still matches the expected remote version. */
  deleteDraft(request: CloudDraftDeleteRequest): Promise<CloudDraftDeleteResult>;
  /** Original operation evidence. A missing draft alone cannot confirm deletion. */
  query(operationId: string): Promise<CloudDraftOperationQueryResult>;
  /** Current state of an already confirmed draft, scoped to its bound account. */
  readDraft(accountId: string, remoteDraftId: string): Promise<CloudDraftCreateQueryResult>;
}
