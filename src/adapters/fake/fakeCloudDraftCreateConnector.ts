/** 只记录合成调用的云草稿连接器；不连接网络或真实邮箱。 */

import type { ConnectorManifest } from "../../contracts/connector.js";
import type {
  CloudDraftCreateConnector,
  CloudDraftCreateQueryResult,
  CloudDraftCreateRequest,
  CloudDraftCreateResult,
  CloudDraftDeleteRequest,
  CloudDraftDeleteResult,
  CloudDraftOperationQueryResult,
  CloudDraftUpdateRequest,
  CloudDraftUpdateResult,
} from "../../ports/cloudDraftCreateConnector.js";

export type FakeCloudDraftCreateStep =
  | { readonly kind: "created" }
  | { readonly kind: "response_lost" }
  | { readonly kind: "hang" }
  | { readonly kind: "rejected" };

export type FakeCloudDraftQueryStep =
  | { readonly kind: "found"; readonly remote_content_digest?: string }
  | { readonly kind: "not_found" }
  | { readonly kind: "failed" };

export const FAKE_CLOUD_DRAFT_MANIFEST: ConnectorManifest = {
  connector_id: "fake-cloud-draft",
  service: "cloud_draft",
  display_name: "合成云草稿连接器",
  auth_kind: "password",
  capabilities: ["cloud_draft.create", "cloud_draft.read", "cloud_draft.update", "cloud_draft.delete"],
  allowed_hosts: ["example.test"],
  receipt_query: true,
};

export interface FakeCloudDraftCreateConnectorOptions {
  readonly contentDigest?: string;
  readonly steps?: readonly FakeCloudDraftCreateStep[] | undefined;
  readonly querySteps?: readonly FakeCloudDraftQueryStep[] | undefined;
  readonly updateSteps?: readonly ("updated" | "response_lost")[] | undefined;
  readonly deleteSteps?: readonly ("deleted" | "response_lost")[] | undefined;
}

interface RemoteDraft {
  readonly account_id: string;
  readonly remote_draft_id: string;
  readonly remote_content_digest: string;
}

export class FakeCloudDraftCreateConnector
  implements CloudDraftCreateConnector
{
  readonly connector_id = FAKE_CLOUD_DRAFT_MANIFEST.connector_id;
  readonly created: CloudDraftCreateRequest[] = [];
  readonly updated: CloudDraftUpdateRequest[] = [];
  readonly deleted: CloudDraftDeleteRequest[] = [];
  readonly queried: string[] = [];
  readonly read: { readonly account_id: string; readonly remote_draft_id: string }[] = [];
  private readonly contentDigest: string | undefined;
  private readonly steps: FakeCloudDraftCreateStep[];
  private readonly querySteps: FakeCloudDraftQueryStep[];
  private readonly readSteps: FakeCloudDraftQueryStep[] = [];
  private readonly updateSteps: ("updated" | "response_lost")[];
  private readonly deleteSteps: ("deleted" | "response_lost")[];
  private readonly remote = new Map<string, RemoteDraft>();
  private readonly operations = new Map<string, RemoteDraft>();
  private readonly deletions = new Map<string, string>();

  constructor(options: FakeCloudDraftCreateConnectorOptions) {
    this.contentDigest = options.contentDigest;
    this.steps = [...(options.steps ?? [])];
    this.querySteps = [...(options.querySteps ?? [])];
    this.updateSteps = [...(options.updateSteps ?? [])];
    this.deleteSteps = [...(options.deleteSteps ?? [])];
  }

  get createCount(): number {
    return this.created.length;
  }

  get queryCount(): number {
    return this.queried.length;
  }

  queueQuery(step: FakeCloudDraftQueryStep): void {
    this.querySteps.push(step);
  }

  queueDraftRead(step: FakeCloudDraftQueryStep): void {
    this.readSteps.push(step);
  }

  /** Simulate an edit from another client without changing the prior operation receipt. */
  editRemoteDraft(remoteDraftId: string, contentDigest: string): void {
    const draft = this.remote.get(remoteDraftId);
    if (draft === undefined) throw new Error("Synthetic cloud draft not found");
    this.remote.set(remoteDraftId, { ...draft, remote_content_digest: contentDigest });
  }

  async create(
    request: CloudDraftCreateRequest,
  ): Promise<CloudDraftCreateResult> {
    this.created.push(request);
    const step = this.steps.shift() ?? { kind: "created" };
    switch (step.kind) {
      case "created":
      case "response_lost": {
        const remoteDraftId = `remote_draft_${request.operation_id}`;
        const digest = this.contentDigest ?? request.payload_digest;
        this.recordEffect(request.operation_id, {
          account_id: request.account_id,
          remote_draft_id: remoteDraftId,
          remote_content_digest: digest,
        });
        if (step.kind === "response_lost") {
          throw new Error("synthetic response lost");
        }
        return {
          kind: "created",
          remote_draft_id: remoteDraftId,
          remote_content_digest: digest,
        };
      }
      case "hang":
        return new Promise<CloudDraftCreateResult>(() => undefined);
      case "rejected":
        return { kind: "rejected", code: "connector_unavailable" };
    }
  }

  async query(operationId: string): Promise<CloudDraftOperationQueryResult> {
    this.queried.push(operationId);
    const step = this.querySteps.shift();
    const deletedId = this.deletions.get(operationId);
    return deletedId !== undefined && step === undefined
      ? { kind: "deleted", remote_draft_id: deletedId }
      : queryResult(this.operations.get(operationId), step);
  }

  async readDraft(accountId: string, remoteDraftId: string): Promise<CloudDraftCreateQueryResult> {
    this.read.push({ account_id: accountId, remote_draft_id: remoteDraftId });
    const draft = this.remote.get(remoteDraftId);
    return queryResult(draft?.account_id === accountId ? draft : undefined, this.readSteps.shift());
  }

  async update(request: CloudDraftUpdateRequest): Promise<CloudDraftUpdateResult> {
    const draft = this.matchingDraft(request);
    if (draft === undefined) {
      return { kind: "rejected", code: "verification_mismatch" };
    }
    const updated = { ...draft, remote_content_digest: request.payload_digest };
    this.updated.push(request);
    this.recordEffect(request.operation_id, updated);
    if (this.updateSteps.shift() === "response_lost") throw new Error("synthetic update response lost");
    return {
      kind: "updated",
      remote_draft_id: updated.remote_draft_id,
      remote_content_digest: updated.remote_content_digest,
    };
  }

  async deleteDraft(request: CloudDraftDeleteRequest): Promise<CloudDraftDeleteResult> {
    const draft = this.matchingDraft(request);
    if (draft === undefined) return { kind: "rejected", code: "verification_mismatch" };
    this.deleted.push(request);
    this.remote.delete(draft.remote_draft_id);
    this.deletions.set(request.operation_id, draft.remote_draft_id);
    if (this.deleteSteps.shift() === "response_lost") throw new Error("synthetic delete response lost");
    return { kind: "deleted", remote_draft_id: draft.remote_draft_id };
  }

  private matchingDraft(request: Omit<CloudDraftDeleteRequest, "operation_id">): RemoteDraft | undefined {
    const draft = this.remote.get(request.remote_draft_id);
    return draft?.account_id === request.account_id &&
      draft.remote_content_digest === request.expected_remote_content_digest ? draft : undefined;
  }

  private recordEffect(operationId: string, draft: RemoteDraft): void {
    this.remote.set(draft.remote_draft_id, draft);
    this.operations.set(operationId, draft);
  }
}

function queryResult(
  found: { readonly remote_draft_id: string; readonly remote_content_digest: string } | undefined,
  step: FakeCloudDraftQueryStep | undefined,
): CloudDraftCreateQueryResult {
  if (step?.kind === "failed") {
    return { kind: "failed", code: "verification_unavailable" };
  }
  if (step?.kind === "not_found" || found === undefined) {
    return { kind: "not_found" };
  }
  return {
    kind: "found",
    remote_draft_id: found.remote_draft_id,
    remote_content_digest:
      step?.kind === "found"
        ? step.remote_content_digest ?? found.remote_content_digest
        : found.remote_content_digest,
  };
}
