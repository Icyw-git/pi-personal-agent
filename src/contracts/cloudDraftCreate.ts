/**
 * LATER-05：云草稿创建动作。
 *
 * 本切片只开放合成连接器的 `cloud_draft.create`。预览从当前本地草稿派生，
 * 批准绑定草稿 revision、内容摘要、账户主体、随机口令和期限；派发先落意图，
 * 再至多调用一次连接器。远端结果未知时只允许只读核对。
 */

import { z } from "zod";
import type {
  ApprovalApprover,
  EmailSendPayload,
  EmailVisibility,
} from "./action.js";
import type { ObjectRef } from "./common.js";
import type {
  ApprovalId,
  AttachmentId,
  DraftId,
  PlanId,
  ReceiptId,
} from "./ids.js";
import {
  resourceDigestSchema,
  resourceIdentifierSchema,
} from "./resources.js";

export const CLOUD_DRAFT_CREATE_STATES = [
  "awaiting_approval",
  "approved",
  "dispatch_intent",
  "succeeded",
  "failed",
  "unknown",
] as const;
export type CloudDraftCreateState =
  (typeof CLOUD_DRAFT_CREATE_STATES)[number];

export type CloudDraftOperationKind = "create" | "update" | "delete";

export const CLOUD_DRAFT_CREATE_VERIFICATIONS = [
  "pending",
  "verified",
  "unverified",
  "mismatch",
] as const;
export type CloudDraftCreateVerification =
  (typeof CLOUD_DRAFT_CREATE_VERIFICATIONS)[number];

const cloudDraftObservationSchema = z.strictObject({
  state: z.enum(["unchanged", "changed", "not_found", "unavailable"]),
  checked_at: z.iso.datetime(),
});
export type CloudDraftObservation = Readonly<z.infer<typeof cloudDraftObservationSchema>>;

export interface CloudDraftCreateAttachment {
  readonly attachment_id: AttachmentId;
  readonly file_name: string;
  readonly content_type: string;
  readonly byte_length: number;
  readonly content_digest: string;
  readonly content_encoding?: "utf8" | "base64" | undefined;
  readonly content_ref: ObjectRef;
}

export interface CloudDraftCreateApproval {
  readonly approval_id: ApprovalId;
  readonly plan_id: PlanId;
  readonly plan_revision: number;
  readonly approver: ApprovalApprover;
  readonly device_id?: string | undefined;
  readonly nonce_ref: ObjectRef;
  readonly state: "issued" | "consumed";
  readonly issued_at: string;
  readonly expires_at: string;
  readonly consumed_at?: string | undefined;
}

export interface CloudDraftCreateIntent {
  readonly intent_id: string;
  readonly operation_id: string;
  readonly plan_id: PlanId;
  readonly recorded_at: string;
}

export interface CloudDraftCreateReceipt {
  readonly receipt_id: ReceiptId;
  readonly plan_id: PlanId;
  readonly operation_id: string;
  readonly state: "succeeded" | "failed" | "unknown";
  readonly execution_code: string;
  readonly verification: CloudDraftCreateVerification;
  readonly verification_method:
    | "none"
    | "create_response"
    | "update_response"
    | "delete_response"
    | "api_query";
  readonly remote_reference_ref?: ObjectRef | undefined;
  readonly remote_content_digest?: string | undefined;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface CloudDraftCreateRecordSummary {
  readonly plan_id: PlanId;
  readonly revision: number;
  readonly local_draft_id: DraftId;
  readonly local_revision: number;
  readonly state: CloudDraftCreateState;
  readonly expires_at: string;
  readonly approval_id?: ApprovalId | undefined;
  readonly receipt?: CloudDraftCreateReceipt | undefined;
}

export interface CloudDraftCreateRecord {
  readonly plan_id: PlanId;
  readonly revision: number;
  readonly operation_id: string;
  readonly requested_by: ApprovalApprover;
  readonly local_draft_id: DraftId;
  readonly local_revision: number;
  readonly account_id: string;
  readonly account_subject_ref: ObjectRef;
  readonly consent_version: number;
  readonly payload_ref: ObjectRef;
  readonly payload_digest: string;
  readonly attachments: readonly CloudDraftCreateAttachment[];
  readonly approval_nonce_ref: ObjectRef;
  readonly state: CloudDraftCreateState;
  readonly expires_at: string;
  readonly approval?: CloudDraftCreateApproval | undefined;
  readonly intent?: CloudDraftCreateIntent | undefined;
  readonly receipt?: CloudDraftCreateReceipt | undefined;
  readonly update_target?: CloudDraftMutationTarget | undefined;
  readonly delete_target?: CloudDraftMutationTarget | undefined;
  readonly create_after_delete_plan_id?: PlanId | undefined;
  readonly remote_observation?: CloudDraftObservation | undefined;
  readonly created_at: string;
  readonly updated_at: string;
  readonly synthetic: true;
}

export interface CloudDraftMutationTarget {
  readonly plan_id: PlanId;
  readonly remote_reference_ref: ObjectRef;
  readonly expected_digest: string;
}

export function cloudDraftOperation(record: CloudDraftCreateRecord): CloudDraftOperationKind {
  if (record.delete_target !== undefined) return "delete";
  return record.update_target === undefined ? "create" : "update";
}

export interface CloudDraftCreatePreview {
  readonly plan_id: PlanId;
  readonly revision: number;
  readonly local_draft_id: DraftId;
  readonly local_revision: number;
  readonly account_id: string;
  readonly visibility: EmailVisibility;
  readonly payload: EmailSendPayload;
  readonly attachments: readonly {
    readonly attachment_id: AttachmentId;
    readonly file_name: string;
    readonly content_type: string;
    readonly byte_length: number;
    readonly content_digest: string;
  }[];
  readonly state: CloudDraftCreateState;
  readonly expires_at: string;
  readonly synthetic: true;
  readonly operation: CloudDraftOperationKind;
}

export interface CloudDraftCreateApprovalResult {
  readonly plan_id: PlanId;
  readonly plan_revision: number;
  readonly approval_id: ApprovalId;
  readonly expires_at: string;
}

export interface MobileCloudDraftCreateView {
  readonly plan_id: PlanId;
  readonly revision: number;
  readonly state: CloudDraftCreateState;
  readonly mailbox: string;
  readonly payload: EmailSendPayload;
  readonly attachments: readonly { readonly file_name: string; readonly byte_length: number }[];
  readonly expires_at: string;
  readonly draft_changed: boolean;
  readonly other_create_recorded: boolean;
  readonly operation: CloudDraftOperationKind;
  readonly previous?: Pick<MobileCloudDraftCreateView, "payload" | "attachments"> | undefined;
  readonly remote_conflict?: boolean | undefined;
  readonly can_prepare_delete?: boolean | undefined;
  readonly next_action?: "approve" | "dispatch" | "reconcile" | "observe" | undefined;
  readonly approval_id?: ApprovalId | undefined;
  readonly verification?: CloudDraftCreateVerification | undefined;
  readonly remote_observation?: CloudDraftObservation | undefined;
}

export interface MobileCloudDraftCreateLink {
  readonly plan_id: PlanId;
  readonly confirmed: boolean;
  readonly operation: CloudDraftOperationKind;
  readonly draft_changed: boolean;
  readonly remote_observation?: CloudDraftObservation | undefined;
}

export interface CloudDraftCreateReceiptView {
  readonly plan_id: PlanId;
  readonly state: CloudDraftCreateState;
  readonly receipt?: CloudDraftCreateReceipt | undefined;
}

export interface CloudDraftCreateDispatchResult
  extends CloudDraftCreateReceiptView {
  readonly connector_called: boolean;
}

export interface CloudDraftCreateRecordView {
  readonly plan_id: PlanId;
  readonly revision: number;
  readonly state: CloudDraftCreateState;
  readonly expires_at: string;
  readonly approval_id?: ApprovalId | undefined;
  readonly receipt?: CloudDraftCreateReceipt | undefined;
}

const objectRefSchema = z.strictObject({
  object_id: z.string().min(1).max(160),
  owner: z.literal("private-broker"),
  object_kind: z.string().min(1).max(80),
  generation: z.number().int().min(1),
  object_revision: z.number().int().min(1),
  sensitivity: z.enum([
    "public",
    "private",
    "credential",
    "derived-restricted",
  ]),
}) as z.ZodType<ObjectRef>;

const attachmentSchema: z.ZodType<CloudDraftCreateAttachment> = z.strictObject({
  attachment_id: z.string().min(1).max(160),
  file_name: z.string().min(1).max(255),
  content_type: z.string().min(1).max(255),
  byte_length: z.number().int().min(1),
  content_digest: resourceDigestSchema,
  content_encoding: z.enum(["utf8", "base64"]).optional(),
  content_ref: objectRefSchema,
}) as unknown as z.ZodType<CloudDraftCreateAttachment>;

const approverSchema: z.ZodType<ApprovalApprover> = z.strictObject({
  actor_id: z.string().min(1).max(160),
  surface: z.enum(["local_workbench", "paired_device"]),
  verified: z.literal(true),
  device_id: z.string().min(1).max(160).optional(),
}) as z.ZodType<ApprovalApprover>;

export const cloudDraftCreateApprovalSchema: z.ZodType<CloudDraftCreateApproval> = z.strictObject({
  approval_id: z.string().min(1).max(160),
  plan_id: z.string().min(1).max(160),
  plan_revision: z.number().int().min(1),
  approver: approverSchema,
  device_id: z.string().min(1).max(160).optional(),
  nonce_ref: objectRefSchema,
  state: z.enum(["issued", "consumed"]),
  issued_at: z.string().min(1).max(64),
  expires_at: z.string().min(1).max(64),
  consumed_at: z.string().min(1).max(64).optional(),
}) as unknown as z.ZodType<CloudDraftCreateApproval>;

export const cloudDraftCreateIntentSchema: z.ZodType<CloudDraftCreateIntent> = z.strictObject({
  intent_id: z.string().min(1).max(160),
  operation_id: resourceIdentifierSchema,
  plan_id: z.string().min(1).max(160),
  recorded_at: z.string().min(1).max(64),
}) as unknown as z.ZodType<CloudDraftCreateIntent>;

export const cloudDraftCreateReceiptSchema: z.ZodType<CloudDraftCreateReceipt> = z.strictObject({
  receipt_id: z.string().min(1).max(160),
  plan_id: z.string().min(1).max(160),
  operation_id: resourceIdentifierSchema,
  state: z.enum(["succeeded", "failed", "unknown"]),
  execution_code: z.string().min(1).max(80),
  verification: z.enum(CLOUD_DRAFT_CREATE_VERIFICATIONS),
  verification_method: z.enum([
    "none",
    "create_response",
    "update_response",
    "delete_response",
    "api_query",
  ]),
  remote_reference_ref: objectRefSchema.optional(),
  remote_content_digest: resourceDigestSchema.optional(),
  created_at: z.string().min(1).max(64),
  updated_at: z.string().min(1).max(64),
}) as unknown as z.ZodType<CloudDraftCreateReceipt>;

const mutationTargetSchema = z.strictObject({
  plan_id: z.string().min(1).max(160),
  remote_reference_ref: objectRefSchema,
  expected_digest: resourceDigestSchema,
});

export const cloudDraftCreateRecordSchema: z.ZodType<CloudDraftCreateRecord> =
  z.strictObject({
    plan_id: z.string().min(1).max(160),
    revision: z.number().int().min(1),
    operation_id: resourceIdentifierSchema,
    requested_by: approverSchema,
    local_draft_id: z.string().min(1).max(160),
    local_revision: z.number().int().min(1),
    account_id: resourceIdentifierSchema,
    account_subject_ref: objectRefSchema,
    consent_version: z.number().int().min(1),
    payload_ref: objectRefSchema,
    payload_digest: resourceDigestSchema,
    attachments: z.array(attachmentSchema),
    approval_nonce_ref: objectRefSchema,
    state: z.enum(CLOUD_DRAFT_CREATE_STATES),
    expires_at: z.string().min(1).max(64),
    approval: cloudDraftCreateApprovalSchema.optional(),
    intent: cloudDraftCreateIntentSchema.optional(),
    receipt: cloudDraftCreateReceiptSchema.optional(),
    update_target: mutationTargetSchema.optional(),
    delete_target: mutationTargetSchema.optional(),
    create_after_delete_plan_id: z.string().min(1).max(160).optional(),
    remote_observation: cloudDraftObservationSchema.optional(),
    created_at: z.string().min(1).max(64),
    updated_at: z.string().min(1).max(64),
    synthetic: z.literal(true),
  }) as unknown as z.ZodType<CloudDraftCreateRecord>;

export const cloudDraftCreatePlanRefSchema = z.strictObject({
  plan_id: z.string().min(1).max(160),
});

export const cloudDraftCreatePrepareInputSchema = z.strictObject({
  local_draft_id: z.string().min(1).max(160),
  operation_id: resourceIdentifierSchema.optional(),
  expires_in_ms: z.number().int().min(1).max(86_400_000),
});

export const cloudDraftCreateApproveInputSchema = z.strictObject({
  plan_id: z.string().min(1).max(160),
  expected_revision: z.number().int().min(1),
  nonce: z.string().min(1).max(512),
});

export const cloudDraftCreateDispatchInputSchema =
  cloudDraftCreateApproveInputSchema.extend({
    approval_id: z.string().min(1).max(160),
  });

export const mobileCloudDraftCreateApproveInputSchema =
  cloudDraftCreateApproveInputSchema.omit({ nonce: true });

export const mobileCloudDraftCreateDispatchInputSchema =
  cloudDraftCreateDispatchInputSchema.omit({ nonce: true });
