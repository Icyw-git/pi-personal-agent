/**
 * 品牌化标识与格式校验。
 *
 * id 只用于关联，不承载账户名、邮箱、路径或对象标题。
 * 所有 id 构造都经过同一格式检查，避免把任意字符串直接当作实体主键。
 */

import { AppError, type ErrorCode } from "./errors.js";

declare const entityIdBrand: unique symbol;

type BrandedId<Name extends string> = string & { readonly [entityIdBrand]: Name };

export type ObjectId = BrandedId<"ObjectId">;
export type InboxItemId = BrandedId<"InboxItemId">;
export type CommitmentId = BrandedId<"CommitmentId">;
export type FactId = BrandedId<"FactId">;
export type TombstoneId = BrandedId<"TombstoneId">;
export type EventId = BrandedId<"EventId">;
export type RunId = BrandedId<"RunId">;
export type ProjectionId = BrandedId<"ProjectionId">;
export type PlanId = BrandedId<"PlanId">;
export type DraftId = BrandedId<"DraftId">;
export type UploadPlanId = BrandedId<"UploadPlanId">;
export type CourseUploadDispatchId = BrandedId<"CourseUploadDispatchId">;
export type SubmissionPlanId = BrandedId<"SubmissionPlanId">;
export type CourseSubmissionDispatchId = BrandedId<"CourseSubmissionDispatchId">;
export type CredentialId = BrandedId<"CredentialId">;
export type ApprovalId = BrandedId<"ApprovalId">;
export type IntentId = BrandedId<"IntentId">;
export type ReceiptId = BrandedId<"ReceiptId">;
export type OutboxId = BrandedId<"OutboxId">;
export type DeliveryId = BrandedId<"DeliveryId">;
export type AttachmentId = BrandedId<"AttachmentId">;
export type ActionRefId = BrandedId<"ActionRefId">;
export type OperationId = BrandedId<"OperationId">;
export type DeviceId = BrandedId<"DeviceId">;
export type PairingId = BrandedId<"PairingId">;
export type ApprovalChallengeId = BrandedId<"ApprovalChallengeId">;
export type AutomationId = BrandedId<"AutomationId">;
export type AutomationOccurrenceId = BrandedId<"AutomationOccurrenceId">;
export type SuggestionId = BrandedId<"SuggestionId">;
export type AuthSessionId = BrandedId<"AuthSessionId">;
export type WorkItemId = BrandedId<"WorkItemId">;

export const ENTITY_PREFIXES = {
  object: "object",
  inbox: "inbox",
  commitment: "commitment",
  fact: "fact",
  tombstone: "tombstone",
  event: "event",
  run: "run",
  projection: "projection",
  plan: "plan",
  draft: "draft",
  upload: "upload",
  upload_dispatch: "upload_dispatch",
  submit_plan: "submit_plan",
  submit_dispatch: "submit_dispatch",
  credential: "credential",
  operation: "operation",
  approval: "approval",
  intent: "intent",
  receipt: "receipt",
  outbox: "outbox",
  delivery: "delivery",
  attachment: "attachment",
  action_ref: "action_ref",
  nonce: "nonce",
  device: "device",
  pairing: "pairing",
  challenge: "challenge",
  automation: "automation",
  occurrence: "occurrence",
  suggestion: "suggestion",
  auth_session: "auth_session",
  work_item: "work_item",
} as const;

export type EntityPrefix = (typeof ENTITY_PREFIXES)[keyof typeof ENTITY_PREFIXES];

const ENTITY_ID_PATTERN = /^[a-z][a-z0-9]*_[A-Za-z0-9][A-Za-z0-9_-]{3,127}$/;
const REQUEST_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const CONTROL_CHARACTER_PATTERN = /[\u0000-\u001f\u007f]/u;

export function isEntityId(value: unknown, prefix: EntityPrefix): value is string {
  return (
    typeof value === "string" &&
    value.startsWith(`${prefix}_`) &&
    ENTITY_ID_PATTERN.test(value)
  );
}

export function asEntityId<Id extends string>(
  value: unknown,
  prefix: EntityPrefix,
  code: ErrorCode = "invalid_request",
): Id {
  if (!isEntityId(value, prefix)) {
    throw new AppError(code, "对象标识无效");
  }
  return value as Id;
}

export function isRequestId(value: unknown): value is string {
  return typeof value === "string" && REQUEST_ID_PATTERN.test(value);
}

export function asRequestId(value: unknown, code: ErrorCode = "invalid_request"): string {
  if (!isRequestId(value)) {
    throw new AppError(code, "请求标识无效");
  }
  return value;
}

function isExternalIdentifier(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length >= 1 &&
    value.length <= 256 &&
    !CONTROL_CHARACTER_PATTERN.test(value)
  );
}

export function asExternalIdentifier(
  value: unknown,
  code: ErrorCode = "invalid_request",
): string {
  if (!isExternalIdentifier(value)) {
    throw new AppError(code, "外部标识无效");
  }
  return value;
}

export const makeObjectId = (value: unknown): ObjectId =>
  asEntityId<ObjectId>(value, ENTITY_PREFIXES.object);
export const makeInboxItemId = (value: unknown): InboxItemId =>
  asEntityId<InboxItemId>(value, ENTITY_PREFIXES.inbox);
export const makeCommitmentId = (value: unknown): CommitmentId =>
  asEntityId<CommitmentId>(value, ENTITY_PREFIXES.commitment);
export const makeFactId = (value: unknown): FactId =>
  asEntityId<FactId>(value, ENTITY_PREFIXES.fact);
export const makeTombstoneId = (value: unknown): TombstoneId =>
  asEntityId<TombstoneId>(value, ENTITY_PREFIXES.tombstone);
export const makeEventId = (value: unknown): EventId =>
  asEntityId<EventId>(value, ENTITY_PREFIXES.event);
export const makeRunId = (value: unknown): RunId =>
  asEntityId<RunId>(value, ENTITY_PREFIXES.run);
export const makeProjectionId = (value: unknown): ProjectionId =>
  asEntityId<ProjectionId>(value, ENTITY_PREFIXES.projection);
export const makePlanId = (value: unknown): PlanId =>
  asEntityId<PlanId>(value, ENTITY_PREFIXES.plan);
export const makeDraftId = (value: unknown): DraftId =>
  asEntityId<DraftId>(value, ENTITY_PREFIXES.draft);
export const makeUploadPlanId = (value: unknown): UploadPlanId =>
  asEntityId<UploadPlanId>(value, ENTITY_PREFIXES.upload);
export const makeCourseUploadDispatchId = (
  value: unknown,
): CourseUploadDispatchId =>
  asEntityId<CourseUploadDispatchId>(value, ENTITY_PREFIXES.upload_dispatch);
export const makeSubmissionPlanId = (value: unknown): SubmissionPlanId =>
  asEntityId<SubmissionPlanId>(value, ENTITY_PREFIXES.submit_plan);
export const makeCourseSubmissionDispatchId = (
  value: unknown,
): CourseSubmissionDispatchId =>
  asEntityId<CourseSubmissionDispatchId>(
    value,
    ENTITY_PREFIXES.submit_dispatch,
  );
export const makeCredentialId = (value: unknown): CredentialId =>
  asEntityId<CredentialId>(value, ENTITY_PREFIXES.credential);
export const makeApprovalId = (value: unknown): ApprovalId =>
  asEntityId<ApprovalId>(value, ENTITY_PREFIXES.approval);
export const makeIntentId = (value: unknown): IntentId =>
  asEntityId<IntentId>(value, ENTITY_PREFIXES.intent);
export const makeReceiptId = (value: unknown): ReceiptId =>
  asEntityId<ReceiptId>(value, ENTITY_PREFIXES.receipt);
export const makeOutboxId = (value: unknown): OutboxId =>
  asEntityId<OutboxId>(value, ENTITY_PREFIXES.outbox);
export const makeDeliveryId = (value: unknown): DeliveryId =>
  asEntityId<DeliveryId>(value, ENTITY_PREFIXES.delivery);
export const makeAttachmentId = (value: unknown): AttachmentId =>
  asEntityId<AttachmentId>(value, ENTITY_PREFIXES.attachment);
export const makeActionRefId = (value: unknown): ActionRefId =>
  asEntityId<ActionRefId>(value, ENTITY_PREFIXES.action_ref);
export const makeOperationId = (value: unknown): OperationId =>
  asEntityId<OperationId>(value, ENTITY_PREFIXES.operation);
export const makeDeviceId = (value: unknown): DeviceId =>
  asEntityId<DeviceId>(value, ENTITY_PREFIXES.device);
export const makePairingId = (value: unknown): PairingId =>
  asEntityId<PairingId>(value, ENTITY_PREFIXES.pairing);
export const makeApprovalChallengeId = (value: unknown): ApprovalChallengeId =>
  asEntityId<ApprovalChallengeId>(value, ENTITY_PREFIXES.challenge);
export const makeAutomationId = (value: unknown): AutomationId =>
  asEntityId<AutomationId>(value, ENTITY_PREFIXES.automation);
export const makeAutomationOccurrenceId = (
  value: unknown,
): AutomationOccurrenceId =>
  asEntityId<AutomationOccurrenceId>(value, ENTITY_PREFIXES.occurrence);
export const makeSuggestionId = (value: unknown): SuggestionId =>
  asEntityId<SuggestionId>(value, ENTITY_PREFIXES.suggestion);
export const makeAuthSessionId = (value: unknown): AuthSessionId =>
  asEntityId<AuthSessionId>(value, ENTITY_PREFIXES.auth_session);
export const makeWorkItemId = (value: unknown): WorkItemId =>
  asEntityId<WorkItemId>(value, ENTITY_PREFIXES.work_item);
