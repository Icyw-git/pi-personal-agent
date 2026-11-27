/**
 * SQLite 行映射。
 *
 * 所有读取都重新校验枚举、数字与 JSON 结构；数据库损坏按 internal_error 处理，
 * 不把不可信行直接当作领域对象。
 */

import { z } from "zod";
import { AppError } from "../../contracts/errors.js";
import type { MobileUploadRecord } from "../../contracts/mobileUploads.js";
import {
  COMMITMENT_KINDS,
  COMMITMENT_STATES,
  DUE_CONFIRMATIONS,
  FACT_KINDS,
  FACT_STATES,
  INBOX_STATES,
  OBJECT_KINDS,
  OBJECT_OWNER,
  PURPOSES,
  SENSITIVITIES,
  SOURCE_KINDS,
  SOURCE_TRUST_LEVELS,
  TOMBSTONE_MODES,
  TOMBSTONE_TARGET_KINDS,
  assertInstant,
  type ObjectRef,
  type Scope,
  type SourceRef,
} from "../../contracts/common.js";
import {
  ACCOUNT_HEALTH_STATES,
  ACCOUNT_STATES,
  ACTION_CANONICALIZATION_VERSION,
  ACTION_EXECUTION_STATES,
  ACTION_NOTIFICATION_LEDGERS,
  ACTION_PRECONDITION_KINDS,
  ACTION_TYPES,
  ACTION_VERIFICATION_STATES,
  APPROVAL_STATES,
  DELIVERY_STATES,
  EMAIL_VISIBILITIES,
  NOTIFICATION_SOURCE_KINDS,
  OUTBOX_STATES,
  VERIFICATION_METHODS,
  type AccountConnection,
  type ActionApproval,
  type ActionDraftBinding,
  type ActionPlan,
  type ActionPrecondition,
  type ActionReceipt,
  type ApprovalApprover,
  type ApprovedAttachment,
  type DeliveryRecord,
  type DispatchIntent,
  type EmailDraft,
  type EmailDraftAttachment,
  type EmailDraftPreflight,
  type EmailTarget,
  type NotificationOutboxEntry,
  type SafeTemplateArgs,
} from "../../contracts/action.js";
import {
  APPROVAL_CHALLENGE_STATES,
  APPROVAL_SUBJECT_KINDS,
  PAIRING_STATES,
  WEBAUTHN_REGISTRATION_CHALLENGE_STATES,
  WEBAUTHN_LOGIN_CHALLENGE_STATES,
  type ApprovalChallenge,
  type DevicePairing,
  type WebAuthnRegistrationChallenge,
  type WebAuthnLoginChallenge,
} from "../../contracts/device.js";
import {
  SOCIAL_PLATFORMS,
  SOCIAL_REACTIONS,
  SOCIAL_REACT_CANONICALIZATION_VERSION,
  SOCIAL_REACT_DISPATCH_STATES,
  SOCIAL_REACT_PLAN_STATES,
  SOCIAL_REACTION_STATES,
  SOCIAL_VISIBILITIES,
  type SocialReactApproval,
  type SocialReactDispatch,
  type SocialReactPayload,
  type SocialReactPlan,
  type SocialTarget,
} from "../../contracts/social.js";
import {
  MESSAGE_PLATFORMS,
  MESSAGE_CANONICALIZATION_VERSIONS,
  MESSAGE_SEND_DISPATCH_STATES,
  MESSAGE_SEND_PLAN_STATES,
  MESSAGE_VISIBILITIES,
  type MessageSendApproval,
  type MessageSendDispatch,
  type MessageSendPlan,
  type MessageTarget,
} from "../../contracts/message.js";
import {
  CREDENTIAL_KINDS,
  type CredentialMetadata,
} from "../../contracts/credential.js";
import {
  COURSE_SUBMISSION_DISPATCH_STATES,
  COURSE_SUBMISSION_MODES,
  COURSE_SUBMISSION_PLAN_STATES,
  COURSE_UPLOAD_DISPATCH_STATES,
  COURSE_UPLOAD_PLAN_STATES,
  type CourseAssignmentSnapshot,
  type CourseFileSnapshot,
  type CourseSubmissionApproval,
  type CourseSubmissionBaseline,
  type CourseSubmissionDispatch,
  type CourseSubmissionFile,
  type CourseSubmissionPlan,
  type CourseUploadApproval,
  type CourseUploadDispatch,
  type CourseUploadPlan,
} from "../../contracts/course.js";
import {
  ACTIVITY_EVENT_CODES,
  AUTOMATION_OCCURRENCE_STATUSES,
  AUTOMATION_STATES,
  DEVICE_STATES,
  SUGGESTION_KINDS,
  SUGGESTION_STATUSES,
  SUGGESTION_SUBJECT_KINDS,
  type ActivityRecord,
  type ActivityTargetKind,
  type AutomationOccurrence,
  type AutomationPolicy,
  type AutomationSchedule,
  type Commitment,
  type CompletionEvidence,
  type DeviceRegistration,
  type FieldOriginMap,
  type InboxItem,
  type PersonalFact,
  type SearchDoc,
  type SearchEntityKind,
  type StoredObject,
  type Suggestion,
  PROPOSAL_STEP_STATES,
  type SuggestionPrompt,
  type SuggestionPromptRun,
  type SuppressionTombstone,
} from "../../contracts/entities.js";
import {
  FEISHU_COMMANDS,
  FEISHU_DISPOSITIONS,
  type FeishuReceipt,
} from "../../contracts/feishu.js";
import type { FeishuEventReceipt } from "../../contracts/feishuEvent.js";
import {
  cloudDraftSchema,
  type CloudDraft,
} from "../../contracts/cloudDraft.js";
import {
  cloudDraftCreateRecordSchema,
  type CloudDraftCreateRecord,
} from "../../contracts/cloudDraftCreate.js";
import {
  OBSERVATION_FAILURE_STATES,
  OBSERVATION_SCOPE_KINDS,
  OBSERVATION_SOURCE_KINDS,
  type ObservationFailureRecord,
  type ObservationReceipt,
} from "../../contracts/observation.js";
import {
  ACTIVE_INPUT_MODES,
  PROJECTION_CANONICALIZATION_VERSION,
  PROJECTION_FIELDS,
  PROJECTION_STATES,
  REQUEST_STATES,
  type ProjectionGrant,
  type ProjectionGrantRecord,
} from "../../contracts/lane.js";
import type {
  MobileAgentArtifactRecord,
  MobileAgentHandoffRecord,
  MobileAgentHandoffRef,
  MobileAgentRequestRecord,
  MobileAgentSessionCheckpointRecord,
  MobileAgentWorkItemRecord,
  MobilePendingLedger,
} from "../../contracts/mobile.js";
import {
  LOCAL_REVIEW_MAX_LIMIT,
  LOCAL_REVIEW_PERIODS,
  LOCAL_REVIEW_PURPOSES,
  LOCAL_REVIEW_SOURCES,
} from "../../contracts/review.js";
import {
  isEntityId,
  isRequestId,
  type CommitmentId,
  type DraftId,
  type FactId,
  type InboxItemId,
  type PlanId,
  type SubmissionPlanId,
  type UploadPlanId,
  type WorkItemId,
} from "../../contracts/ids.js";
import {
  RESOURCE_ACTIVATION_KINDS,
  RESOURCE_ACTIVATION_STATES,
  type ResourceActivationRecord,
} from "../../contracts/resources.js";
import { ERROR_CODES, type ErrorCode } from "../../contracts/errors.js";

export type Row = Record<string, unknown>;

const objectRefJsonSchema: z.ZodType<ObjectRef> = z.strictObject({
  object_id: z.string().min(1).max(128),
  owner: z.literal(OBJECT_OWNER),
  object_kind: z.enum(OBJECT_KINDS),
  generation: z.number().int().min(1),
  object_revision: z.number().int().min(1),
  sensitivity: z.enum(SENSITIVITIES),
});

const sourceRefJsonSchema: z.ZodType<SourceRef> = z.strictObject({
  source_id: z.string().min(1).max(256),
  source_kind: z.enum(SOURCE_KINDS),
  account_id: z.string().min(1).max(256).optional(),
  source_url: z.string().min(1).max(2048).optional(),
  connector_id: z.string().min(1).max(256).optional(),
  inbox_item_id: z.string().min(1).max(128).optional(),
  object_revision: z.number().int().min(1).optional(),
  observed_at: z.string(),
  source_trust: z.enum(SOURCE_TRUST_LEVELS),
});

const completionEvidenceJsonSchema: z.ZodType<CompletionEvidence> = z.discriminatedUnion(
  "kind",
  [
    z.strictObject({
      kind: z.literal("user_explicit"),
      confirmed_at: z.string(),
      source_ref: sourceRefJsonSchema,
    }),
    z.strictObject({
      kind: z.literal("verified_receipt"),
      receipt_id: z.string().min(1).max(256),
      verified_at: z.string(),
      source_ref: sourceRefJsonSchema,
    }),
  ],
);

const fieldOriginsJsonSchema = z.strictObject({
  title: z.enum(SOURCE_TRUST_LEVELS).optional(),
  kind: z.enum(SOURCE_TRUST_LEVELS).optional(),
  due: z.enum(SOURCE_TRUST_LEVELS).optional(),
  next_action: z.enum(SOURCE_TRUST_LEVELS).optional(),
  waiting_for: z.enum(SOURCE_TRUST_LEVELS).optional(),
  project: z.enum(SOURCE_TRUST_LEVELS).optional(),
});

const scopeJsonSchema: z.ZodType<Scope> = z.strictObject({
  scope_id: z.string().min(1).max(256),
  scope_kind: z.enum(["personal", "account", "project"]),
});

const purposesJsonSchema = z.array(z.enum(PURPOSES));
const stringArrayJsonSchema = z.array(z.string());
const errorCodeSchema = z.enum(ERROR_CODES);

const actorJsonSchema = z.strictObject({
  actor_id: z.string().min(1).max(256),
  surface: z.enum(["local_workbench", "paired_device"]),
  verified: z.literal(true),
  device_id: z.string().min(1).max(256).optional(),
});

/** 存储只校验形状；branded id 由读取方按实体约束使用。 */
const approvalApproverJsonSchema =
  actorJsonSchema as unknown as z.ZodType<ApprovalApprover>;

const emailTargetJsonSchema: z.ZodType<EmailTarget> = z.strictObject({
  kind: z.literal("email"),
  thread_id: z.string().min(1).max(998).optional(),
  in_reply_to: z.string().min(1).max(998).optional(),
});

const approvedAttachmentJsonSchema = z.strictObject({
  attachment_id: z.string().min(1).max(128),
  file_name: z.string().min(1).max(255),
  content_type: z.string().min(1).max(255),
  byte_length: z.number().int().min(0),
  content_digest: z.string().min(64).max(64),
  content_encoding: z.enum(["utf8", "base64"]).optional(),
  content_ref: objectRefJsonSchema,
});

const emailDraftAttachmentJsonSchema = z.strictObject({
  attachment_id: z.string().min(1).max(128),
  file_name: z.string().min(1).max(255),
  content_type: z.string().min(1).max(255),
  byte_length: z.number().int().min(1),
  content_digest: z.string().min(64).max(64),
  content_encoding: z.enum(["utf8", "base64"]).optional(),
  content_ref: objectRefJsonSchema,
});

const emailDraftPreflightJsonSchema: z.ZodType<EmailDraftPreflight> = z.strictObject({
  checked_at: z.string().min(1).max(64),
  checked_revision: z.number().int().min(1),
  account_state: z.enum(ACCOUNT_STATES),
  account_health: z.enum(ACCOUNT_HEALTH_STATES),
  connector_id: z.string().min(1).max(128),
  remote_contacted: z.literal(false),
});

const courseFileSnapshotJsonSchema: z.ZodType<CourseFileSnapshot> = z.strictObject({
  name: z.string().min(1).max(512),
  byte_length: z.number().int().min(0),
  digest_sha256: z.string().regex(/^[0-9a-f]{64}$/u),
});

const courseUploadAssignmentJsonSchema: z.ZodType<CourseAssignmentSnapshot> =
  z.strictObject({
    name: z.string().min(1).max(1024),
    due_at: z.string().max(64).optional(),
    unlock_at: z.string().max(64).optional(),
    lock_at: z.string().max(64).optional(),
    updated_at: z.string().max(64).optional(),
    submission_types: z.array(z.string().max(64)).max(16),
    allowed_extensions: z.array(z.string().max(64)).max(32),
    published: z.boolean(),
  });

const courseUploadApprovalJsonSchema: z.ZodType<CourseUploadApproval> =
  z.strictObject({
    approved_by: z.literal("local_user"),
    approved_at: z.string().min(1).max(64),
    expires_at: z.string().min(1).max(64),
    approver: approvalApproverJsonSchema.optional(),
    account_subject_ref: objectRefJsonSchema.optional(),
    consent_version: z.number().int().min(1).optional(),
    policy_version: z.number().int().min(1).optional(),
    nonce_ref: objectRefJsonSchema.optional(),
    plan_revision: z.number().int().min(1),
    plan_digest: z.string().regex(/^[0-9a-f]{64}$/u),
    snapshot_digest: z.string().regex(/^[0-9a-f]{64}$/u),
    file_index: z.number().int().min(0).max(99).optional(),
    consumed_at: z.string().min(1).max(64).optional(),
  });

const courseSubmissionBaselineJsonSchema: z.ZodType<CourseSubmissionBaseline> =
  z.strictObject({
    remote_submission_id: z.string().min(1).max(256),
    workflow_state: z.string().min(1).max(64),
    attempt: z.number().int().min(0).optional(),
    submitted_at: z.string().min(1).max(64).optional(),
  });

const courseSubmissionFileJsonSchema: z.ZodType<CourseSubmissionFile> =
  z.strictObject({
    dispatch_id: z.string().min(1).max(160),
    remote_file_id: z.string().min(1).max(256),
    file: courseFileSnapshotJsonSchema,
  });

const courseSubmissionFilesJsonSchema = z
  .array(courseSubmissionFileJsonSchema)
  .min(1)
  .max(10);

const courseSubmissionApprovalJsonSchema: z.ZodType<CourseSubmissionApproval> =
  z.strictObject({
    approved_by: z.literal("local_user"),
    approved_at: z.string().min(1).max(64),
    expires_at: z.string().min(1).max(64),
    approver: approvalApproverJsonSchema.optional(),
    account_subject_ref: objectRefJsonSchema.optional(),
    consent_version: z.number().int().min(1).optional(),
    policy_version: z.number().int().min(1).optional(),
    nonce_ref: objectRefJsonSchema.optional(),
    plan_revision: z.number().int().min(1),
    plan_digest: z.string().regex(/^[0-9a-f]{64}$/u),
    consumed_at: z.string().min(1).max(64).optional(),
  });

const socialTargetJsonSchema: z.ZodType<SocialTarget> = z.strictObject({
  object_kind: z.literal("post"),
  object_id: z.string().min(1).max(256),
  object_version: z.string().min(1).max(256),
});

const socialPayloadJsonSchema: z.ZodType<SocialReactPayload> = z.strictObject({
  kind: z.literal("social.react"),
  reaction: z.enum(SOCIAL_REACTIONS),
  desired_state: z.enum(SOCIAL_REACTION_STATES),
});

const socialReactApprovalJsonSchema: z.ZodType<SocialReactApproval> =
  z.strictObject({
    approved_by: z.literal("local_user"),
    approved_at: z.string().min(1).max(64),
    approver: approvalApproverJsonSchema.optional(),
    account_subject_ref: objectRefJsonSchema.optional(),
    consent_version: z.number().int().min(1).optional(),
    policy_version: z.number().int().min(1).optional(),
    nonce_ref: objectRefJsonSchema.optional(),
    plan_revision: z.number().int().min(1),
    payload_digest: z.string().regex(/^[0-9a-f]{64}$/u),
    expires_at: z.string().min(1).max(64).optional(),
    consumed_at: z.string().min(1).max(64).optional(),
  });

const messageTargetJsonSchema: z.ZodType<MessageTarget> = z.strictObject({
  conversation_kind: z.literal("conversation"),
  conversation_id: z.string().min(1).max(256),
  conversation_version: z.string().min(1).max(256),
});

const messageSendApprovalJsonSchema: z.ZodType<MessageSendApproval> =
  z.strictObject({
    approved_by: z.literal("local_user"),
    approved_at: z.string().min(1).max(64),
    approver: approvalApproverJsonSchema.optional(),
    account_subject_ref: objectRefJsonSchema.optional(),
    consent_version: z.number().int().min(1).optional(),
    policy_version: z.number().int().min(1).optional(),
    nonce_ref: objectRefJsonSchema.optional(),
    plan_revision: z.number().int().min(1),
    payload_digest: z.string().regex(/^[0-9a-f]{64}$/u),
    expires_at: z.string().min(1).max(64).optional(),
    consumed_at: z.string().min(1).max(64).optional(),
  });

const actionPreconditionJsonSchema: z.ZodType<ActionPrecondition> = z.strictObject({
  kind: z.enum(ACTION_PRECONDITION_KINDS),
  value: z.string().min(0).max(512),
});

const safeTemplateArgsJsonSchema: z.ZodType<SafeTemplateArgs> = z.union([
  z.strictObject({
    ledger: z.enum(ACTION_NOTIFICATION_LEDGERS),
    action_ref: z.string().min(1).max(128),
    execution_state: z.enum(ACTION_EXECUTION_STATES),
    verification: z.enum(ACTION_VERIFICATION_STATES),
    needs_attention: z.boolean(),
  }),
  // E1-d-7 之前写入的行没有台账字段；保留读取，不反向改写已排队通知。
  z.strictObject({
    action_ref: z.string().min(1).max(128),
    execution_state: z.enum(ACTION_EXECUTION_STATES),
    verification: z.enum(ACTION_VERIFICATION_STATES),
    needs_attention: z.boolean(),
  }),
  z.strictObject({
    suggestion_ref: z.string().min(1).max(128),
    suggestion_kind: z.enum(SUGGESTION_KINDS),
    open_count: z.number().int().min(0),
  }),
  z.strictObject({
    digest_ref: z.string().min(1).max(160),
    open_count: z.number().int().min(0),
    deadline_count: z.number().int().min(0),
    inbox_count: z.number().int().min(0),
    action_count: z.number().int().min(0),
    account_count: z.number().int().min(0),
  }),
  // NEXT-07 切片 3：死信提醒不含事件身份、来源或正文。
  z.strictObject({
    failure_state: z.literal("dead_letter"),
    dead_letter_count: z.number().int().min(1),
    needs_attention: z.literal(true),
  }),
  // NEXT-06 切片 2：回顾摘要只有计数、周期与不透明引用。
  z.strictObject({
    review_ref: z.string().regex(/^review_[0-9a-f]{32}$/u),
    period: z.enum(LOCAL_REVIEW_PERIODS),
    commitment_count: z.number().int().min(0),
    inbox_count: z.number().int().min(0),
    action_count: z.number().int().min(0),
    account_count: z.number().int().min(0),
    fact_count: z.number().int().min(0),
  }),
]);

const quietHoursSpecJsonSchema = z.strictObject({
  start_minute: z.number().int().min(0).max(1_439),
  end_minute: z.number().int().min(0).max(1_439),
  time_zone: z.string().min(1).max(64),
});

// NEXT-06 切片 2：回顾策略随 schedule_json 落库，读取时按同一严格结构重校验。
const localReviewPolicyConfigJsonSchema = z.strictObject({
  period: z.enum(LOCAL_REVIEW_PERIODS),
  sources: z
    .array(z.enum(LOCAL_REVIEW_SOURCES))
    .min(1)
    .max(LOCAL_REVIEW_SOURCES.length),
  purpose: z.enum(LOCAL_REVIEW_PURPOSES),
  limit_per_source: z.number().int().min(1).max(LOCAL_REVIEW_MAX_LIMIT),
});

const automationScheduleJsonSchema = z.strictObject({
  cadence_ms: z.number().int().min(1_000).max(2_592_000_000),
  lookahead_ms: z.number().int().min(0),
  waiting_follow_up_ms: z.number().int().min(0),
  misfire_grace_ms: z.number().int().min(0),
  daily_suggestion_budget: z.number().int().min(1).max(100),
  quiet_hours: quietHoursSpecJsonSchema.optional(),
  notification: z
    .strictObject({
      mode: z.enum(["immediate", "digest", "off"]),
      time_zone: z.string().min(1).max(64).optional(),
    })
    .optional(),
  local_review: localReviewPolicyConfigJsonSchema.optional(),
});

function readAutomationSchedule(row: Row): AutomationSchedule | undefined {
  const raw = readNullableString(row, "schedule_json");
  if (raw === undefined) {
    return undefined;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw corrupt();
  }
  const result = automationScheduleJsonSchema.safeParse(parsed);
  if (!result.success) {
    throw corrupt();
  }
  return result.data;
}

const fieldProjectionJsonSchema = z.array(
  z.strictObject({
    field: z.enum(PROJECTION_FIELDS),
    max_chars: z.number().int().min(1).max(2_000),
  }),
);

const localWorkbenchActorJsonSchema = z.strictObject({
  actor_id: z.string().min(1).max(256),
  surface: z.literal("local_workbench"),
  verified: z.literal(true),
});

const projectionSnapshotJsonSchema = z.strictObject({
  commitment_id: z.string().min(1).max(128),
  commitment_revision: z.number().int().min(1),
  source_object_refs: z.array(objectRefJsonSchema),
});

export function mapDeliveryAckRow(row: Row): import("../../contracts/action.js").DeliveryAck {
  return {
    delivery_id: readString(row, "delivery_id") as
      import("../../contracts/action.js").DeliveryAck["delivery_id"],
    recipient: readString(row, "recipient"),
    revision: readNumber(row, "revision"),
    acked_at: readString(row, "acked_at"),
  };
}

const ACTIVITY_TARGET_KINDS = [
  "inbox_item",
  "commitment",
  "fact",
  "tombstone",
  "search",
  "account",
  "credential",
  "email_draft",
  "action_plan",
  "action_receipt",
  "delivery",
  "device",
  "approval_challenge",
  "automation",
  "suggestion",
  "feishu_message",
  "feishu_event",
] as const satisfies readonly ActivityTargetKind[];
const SEARCH_ENTITY_KINDS = ["inbox_item", "commitment", "fact"] as const satisfies readonly SearchEntityKind[];

function corrupt(): AppError {
  return new AppError("internal_error", "存储记录损坏");
}

export function readString(row: Row, key: string): string {
  const value = row[key];
  if (typeof value !== "string") {
    throw corrupt();
  }
  return value;
}

export function readNumber(row: Row, key: string): number {
  const value = row[key];
  if (typeof value !== "number" || !Number.isInteger(value)) {
    throw corrupt();
  }
  return value;
}

export function readNullableString(row: Row, key: string): string | undefined {
  const value = row[key];
  if (value === null || value === undefined) {
    return undefined;
  }
  if (typeof value !== "string") {
    throw corrupt();
  }
  return value;
}

export function readOptionalInstant(row: Row, key: string): string | undefined {
  const value = readNullableString(row, key);
  return value === undefined ? undefined : assertInstant(value, "internal_error");
}

export function readOptionalNumber(row: Row, key: string): number | undefined {
  const value = row[key];
  if (value === null || value === undefined) {
    return undefined;
  }
  if (typeof value !== "number" || !Number.isInteger(value)) {
    throw corrupt();
  }
  return value;
}

export function readEnum<Value extends string>(
  row: Row,
  key: string,
  values: readonly Value[],
): Value {
  const value = readString(row, key);
  if (!(values as readonly string[]).includes(value)) {
    throw corrupt();
  }
  return value as Value;
}

export function readOptionalEnum<Value extends string>(
  row: Row,
  key: string,
  values: readonly Value[],
): Value | undefined {
  const value = readNullableString(row, key);
  if (value === undefined) {
    return undefined;
  }
  if (!(values as readonly string[]).includes(value)) {
    throw corrupt();
  }
  return value as Value;
}

export function readJsonField<T>(
  row: Row,
  key: string,
  schema: z.ZodType<T>,
): T {
  const raw = readString(row, key);
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw corrupt();
  }
  const result = schema.safeParse(parsed);
  if (!result.success) {
    throw corrupt();
  }
  return result.data;
}

export function readOptionalJsonField<T>(
  row: Row,
  key: string,
  schema: z.ZodType<T>,
): T | undefined {
  const raw = readNullableString(row, key);
  if (raw === undefined) {
    return undefined;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw corrupt();
  }
  const result = schema.safeParse(parsed);
  if (!result.success) {
    throw corrupt();
  }
  return result.data;
}

export function parseErrorCode(value: string | undefined): ErrorCode | undefined {
  if (value === undefined) {
    return undefined;
  }
  const result = errorCodeSchema.safeParse(value);
  if (!result.success) {
    throw corrupt();
  }
  return result.data;
}

export function mapObjectRow(row: Row): StoredObject {
  return {
    ref: {
      object_id: readString(row, "object_id"),
      owner: OBJECT_OWNER,
      object_kind: readEnum(row, "object_kind", OBJECT_KINDS),
      generation: readNumber(row, "generation"),
      object_revision: readNumber(row, "revision"),
      sensitivity: readEnum(row, "sensitivity", SENSITIVITIES),
    },
    content: readString(row, "content"),
    content_bytes: readNumber(row, "content_bytes"),
    created_at: readString(row, "created_at"),
    updated_at: readString(row, "updated_at"),
  };
}

export function mapMobileAgentRequestRow(
  row: Row,
): MobileAgentRequestRecord {
  const parentRequestId = readNullableString(row, "parent_request_id");
  const branchFromRequestId = readNullableString(row, "branch_from_request_id");
  const workItemId = readNullableString(row, "work_item_id");
  if (
    workItemId !== undefined &&
    !isEntityId(workItemId, "work_item")
  ) {
    corrupt();
  }
  return {
    request_id: readString(row, "request_id"),
    ...(parentRequestId === undefined
      ? {}
      : { parent_request_id: parentRequestId }),
    ...(branchFromRequestId === undefined
      ? {}
      : { branch_from_request_id: branchFromRequestId }),
    ...(workItemId === undefined
      ? {}
      : { work_item_id: workItemId as WorkItemId }),
    actor_key: readString(row, "actor_key"),
    input_ref: readJsonField(row, "input_ref_json", objectRefJsonSchema),
    images_ref: readOptionalJsonField(
      row,
      "images_ref_json",
      objectRefJsonSchema,
    ),
    files_ref: readOptionalJsonField(
      row,
      "files_ref_json",
      objectRefJsonSchema,
    ),
    outputs_ref: readOptionalJsonField(
      row,
      "outputs_ref_json",
      objectRefJsonSchema,
    ),
    state: readEnum(row, "state", REQUEST_STATES),
    created_at: readString(row, "created_at"),
    updated_at: readString(row, "updated_at"),
    run_id: readNullableString(row, "run_id"),
    response_ref: readOptionalJsonField(
      row,
      "response_ref_json",
      objectRefJsonSchema,
    ),
    document_sources_ref: readOptionalJsonField(
      row,
      "document_sources_ref_json",
      objectRefJsonSchema,
    ),
    group_message_sources_ref: readOptionalJsonField(
      row,
      "group_message_sources_ref_json",
      objectRefJsonSchema,
    ),
    active_input_mode: readOptionalEnum(
      row,
      "active_input_mode",
      ACTIVE_INPUT_MODES,
    ),
    error_code: parseErrorCode(readNullableString(row, "error_code")),
    pi_user_entry_id: readNullableString(row, "pi_user_entry_id"),
    pi_branch_from_entry_id: readNullableString(
      row,
      "pi_branch_from_entry_id",
    ),
  };
}

export function mapMobileAgentWorkItemRow(
  row: Row,
): MobileAgentWorkItemRecord {
  const workItemId = readString(row, "work_item_id");
  if (!isEntityId(workItemId, "work_item")) {
    corrupt();
  }
  return {
    work_item_id: workItemId as WorkItemId,
    actor_key: readString(row, "actor_key"),
    state: readEnum(row, "state", ["active", "open", "forgotten"] as const),
    workspace_id: readNullableString(row, "workspace_id"),
    model_option_id: readNullableString(row, "model_option_id"),
    thinking_level: readOptionalEnum(row, "thinking_level", [
      "off",
      "minimal",
      "low",
      "medium",
      "high",
      "xhigh",
      "max",
    ] as const),
    session_id: readNullableString(row, "session_id"),
    revision: readNumber(row, "revision"),
    created_at: readString(row, "created_at"),
    updated_at: readString(row, "updated_at"),
  };
}

export function mapMobileAgentSessionCheckpointRow(
  row: Row,
): MobileAgentSessionCheckpointRecord {
  const workItemId = readString(row, "work_item_id");
  if (!isEntityId(workItemId, "work_item")) {
    corrupt();
  }
  const percent = readOptionalNumber(row, "context_percent");
  const compaction = row.context_compaction === null
    ? undefined
    : readEnum(row, "context_compaction", ["compacted", "failed"] as const);
  return {
    work_item_id: workItemId as WorkItemId,
    covered_request_id: readNullableString(row, "covered_request_id"),
    session_id: readString(row, "session_id"),
    session_format: readEnum(row, "session_format", [
      "pi-session-v3",
    ] as const),
    payload_ref: readJsonField(
      row,
      "payload_ref_json",
      objectRefJsonSchema,
    ),
    entry_count: readNumber(row, "entry_count"),
    leaf_entry_id: readNullableString(row, "leaf_entry_id"),
    ...(percent === undefined && compaction === undefined ? {} : { context: { percent, compaction } }),
    created_at: readString(row, "created_at"),
    updated_at: readString(row, "updated_at"),
  };
}

export function mapMobileAgentHandoffRow(
  row: Row,
): MobileAgentHandoffRecord {
  const kind = readEnum(row, "kind", [
    "commitment_candidate",
    "email_draft",
    "action_preview",
  ] as const);
  const objectId = readString(row, "object_id");
  const revision = readNumber(row, "revision");
  const ledger = readNullableString(row, "ledger");
  let handoff: MobileAgentHandoffRef;
  switch (kind) {
    case "commitment_candidate":
      if (ledger !== undefined || !isEntityId(objectId, "commitment")) corrupt();
      handoff = {
        kind,
        object_id: objectId as CommitmentId,
        revision,
      };
      break;
    case "email_draft":
      if (ledger !== undefined || !isEntityId(objectId, "draft")) corrupt();
      handoff = {
        kind,
        object_id: objectId as DraftId,
        revision,
      };
      break;
    case "action_preview": {
      if (ledger === undefined) corrupt();
      const parsedLedger = readEnum(
        { ledger },
        "ledger",
        ["email_action", "social_react", "course_submission", "message_send"] as const,
      ) as MobilePendingLedger;
      if (parsedLedger === "course_submission") {
        if (!isEntityId(objectId, "submit_plan")) corrupt();
        handoff = {
          kind,
          ledger: parsedLedger,
          object_id: objectId as SubmissionPlanId,
          revision,
        };
      } else {
        if (!isEntityId(objectId, "plan")) corrupt();
        handoff = {
          kind,
          ledger: parsedLedger,
          object_id: objectId as PlanId,
          revision,
        };
      }
      break;
    }
  }
  return {
    request_id: readString(row, "request_id"),
    handoff,
    created_at: readString(row, "created_at"),
  };
}

export function mapMobileUploadRow(row: Row): MobileUploadRecord {
  return {
    upload_id: readString(row, "upload_id"), request_id: readString(row, "request_id"), actor_key: readString(row, "actor_key"),
    name: readString(row, "name"), mime_type: readString(row, "mime_type"), byte_length: readNumber(row, "byte_length"),
    chunks: readJsonField(row, "chunk_hashes_json", z.array(z.string())),
    received_bytes: readNumber(row, "received_bytes"), updated_at: readString(row, "updated_at"),
    ...(row.file_index === null ? {} : { file_index: readNumber(row, "file_index") }),
    ...(row.output_state === null ? {} : { output_state: readEnum(row, "output_state", ["writing", "ready"] as const) }),
  };
}

export function mapMobileAgentArtifactRow(
  row: Row,
): MobileAgentArtifactRecord {
  const kind = readEnum(row, "kind", [
    "commitment_candidate",
    "email_draft",
    "action_preview",
    "inbox_item",
    "email_source",
    "fact",
    "commitment",
    "proposal",
    "mobile_agent_request",
    "pc_pdf",
    "pc_workbook",
    "pc_file",
    "cloud_draft_create",
    "course_upload_plan",
  ] as const);
  if (kind === "course_upload_plan") {
    const objectId = readString(row, "object_id");
    if (readNullableString(row, "ledger") !== undefined || !isEntityId(objectId, "upload")) corrupt();
    return {
      request_id: readString(row, "request_id"),
      artifact: { kind, object_id: objectId as UploadPlanId, revision: readNumber(row, "revision") },
      created_at: readString(row, "created_at"),
    };
  }
  if (kind === "cloud_draft_create") {
    const objectId = readString(row, "object_id");
    if (readNullableString(row, "ledger") !== undefined || !isEntityId(objectId, "plan")) corrupt();
    return {
      request_id: readString(row, "request_id"),
      artifact: { kind, object_id: objectId as PlanId, revision: readNumber(row, "revision") },
      created_at: readString(row, "created_at"),
    };
  }
  if (kind === "mobile_agent_request" || kind === "pc_pdf" || kind === "pc_workbook" || kind === "pc_file") {
    const objectId = readString(row, "object_id");
    if (
      readNullableString(row, "ledger") !== undefined ||
      !(kind === "mobile_agent_request" ? isRequestId(objectId) : isEntityId(objectId, "object")) ||
      readNumber(row, "revision") !== 1
    ) {
      corrupt();
    }
    return {
      request_id: readString(row, "request_id"),
      artifact: {
        kind,
        object_id: objectId,
        revision: 1,
      },
      created_at: readString(row, "created_at"),
    };
  }
  if (kind === "proposal") {
    if (readNullableString(row, "ledger") !== undefined) corrupt();
    const objectId = readString(row, "object_id");
    if (!/^suggestion_prompt_[a-z0-9][a-z0-9._-]{0,159}$/u.test(objectId)) {
      corrupt();
    }
    return {
      request_id: readString(row, "request_id"),
      artifact: {
        kind,
        object_id: objectId,
        revision: readNumber(row, "revision"),
      },
      created_at: readString(row, "created_at"),
    };
  }
  if (
    kind !== "inbox_item" &&
    kind !== "email_source" &&
    kind !== "fact" &&
    kind !== "commitment"
  ) {
    const handoff = mapMobileAgentHandoffRow(row);
    return {
      request_id: handoff.request_id,
      artifact: handoff.handoff,
      created_at: handoff.created_at,
    };
  }
  if (readNullableString(row, "ledger") !== undefined) corrupt();
  const objectId = readString(row, "object_id");
  if (
    !isEntityId(
      objectId,
      kind === "inbox_item" || kind === "email_source"
        ? "inbox"
        : kind === "fact"
          ? "fact"
          : "commitment",
    )
  ) {
    corrupt();
  }
  return {
    request_id: readString(row, "request_id"),
    artifact:
      kind === "inbox_item" || kind === "email_source"
        ? {
            kind,
            object_id: objectId as InboxItemId,
            revision: readNumber(row, "revision"),
          }
        : kind === "fact"
          ? {
              kind,
              object_id: objectId as FactId,
              revision: readNumber(row, "revision"),
            }
          : {
              kind,
              object_id: objectId as CommitmentId,
              revision: readNumber(row, "revision"),
            },
    created_at: readString(row, "created_at"),
  };
}

export function mapInboxItemRow(row: Row): InboxItem {
  return {
    inbox_item_id: readString(row, "inbox_item_id") as InboxItemId,
    revision: readNumber(row, "revision"),
    generation: readNumber(row, "generation"),
    account_id: readNullableString(row, "account_id"),
    source: readJsonField(row, "source_json", sourceRefJsonSchema),
    content_ref: readJsonField(row, "content_ref_json", objectRefJsonSchema),
    content_revision: readNumber(row, "content_revision"),
    sensitivity: readEnum(row, "sensitivity", ["private", "public", "derived-restricted"]),
    source_trust: readEnum(row, "source_trust", SOURCE_TRUST_LEVELS),
    purposes: readJsonField(row, "purposes_json", purposesJsonSchema),
    state: readEnum(row, "state", INBOX_STATES),
    linked_commitment_ids: readJsonField(
      row,
      "linked_commitment_ids_json",
      stringArrayJsonSchema,
    ) as unknown as readonly CommitmentId[],
    parse_error_code: parseErrorCode(readNullableString(row, "parse_error_code")),
    received_at: readString(row, "received_at"),
    updated_at: readString(row, "updated_at"),
  };
}

export function mapCommitmentRow(row: Row): Commitment {
  return {
    commitment_id: readString(row, "commitment_id") as CommitmentId,
    revision: readNumber(row, "revision"),
    generation: readNumber(row, "generation"),
    title_ref: readJsonField(row, "title_ref_json", objectRefJsonSchema),
    kind: readEnum(row, "kind", COMMITMENT_KINDS),
    state: readEnum(row, "state", COMMITMENT_STATES),
    account_ids: readJsonField(row, "account_ids_json", stringArrayJsonSchema),
    source_refs: readJsonField(row, "source_refs_json", z.array(sourceRefJsonSchema)),
    project_or_course_ref: readOptionalJsonField(
      row,
      "project_ref_json",
      objectRefJsonSchema,
    ),
    due_at: readOptionalInstant(row, "due_at"),
    due_timezone: readNullableString(row, "due_timezone"),
    due_confirmation: readEnum(row, "due_confirmation", DUE_CONFIRMATIONS),
    next_action_ref: readOptionalJsonField(
      row,
      "next_action_ref_json",
      objectRefJsonSchema,
    ),
    waiting_for_ref: readOptionalJsonField(
      row,
      "waiting_for_ref_json",
      objectRefJsonSchema,
    ),
    follow_up_at: readOptionalInstant(row, "follow_up_at"),
    completion_evidence: readOptionalJsonField(
      row,
      "completion_evidence_json",
      completionEvidenceJsonSchema,
    ),
    linked_inbox_item_ids: readJsonField(
      row,
      "linked_inbox_item_ids_json",
      stringArrayJsonSchema,
    ) as unknown as readonly InboxItemId[],
    field_origins: readJsonField(
      row,
      "field_origins_json",
      fieldOriginsJsonSchema,
    ) as FieldOriginMap,
    created_at: readString(row, "created_at"),
    updated_at: readString(row, "updated_at"),
  };
}

export function mapFactRow(row: Row): PersonalFact {
  return {
    fact_id: readString(row, "fact_id") as PersonalFact["fact_id"],
    revision: readNumber(row, "revision"),
    generation: readNumber(row, "generation"),
    kind: readEnum(row, "kind", FACT_KINDS),
    value_ref: readJsonField(row, "value_ref_json", objectRefJsonSchema),
    explicitness: readEnum(row, "explicitness", ["explicit", "inferred"]),
    state: readEnum(row, "state", FACT_STATES),
    sensitivity: readEnum(row, "sensitivity", ["private", "public", "derived-restricted"]),
    source_trust: readEnum(row, "source_trust", SOURCE_TRUST_LEVELS),
    account_id: readNullableString(row, "account_id"),
    scope: readJsonField(row, "scope_json", scopeJsonSchema),
    allowed_purposes: readJsonField(row, "allowed_purposes_json", purposesJsonSchema),
    source_refs: readJsonField(row, "source_refs_json", z.array(sourceRefJsonSchema)),
    observed_at: readString(row, "observed_at"),
    confirmed_at: readOptionalInstant(row, "confirmed_at"),
    expires_at: readOptionalInstant(row, "expires_at"),
  };
}

export function mapTombstoneRow(row: Row): SuppressionTombstone {
  return {
    tombstone_id: readString(row, "tombstone_id") as SuppressionTombstone["tombstone_id"],
    target_kind: readEnum(row, "target_kind", TOMBSTONE_TARGET_KINDS),
    target_id: readString(row, "target_id"),
    target_generation: readNumber(row, "target_generation"),
    minimum_source_revision: readNumber(row, "minimum_source_revision"),
    consent_version: readNumber(row, "consent_version"),
    mode: readEnum(row, "mode", TOMBSTONE_MODES),
    created_at: readString(row, "created_at"),
  };
}

export function mapActivityRow(row: Row): ActivityRecord {
  return {
    event_id: readString(row, "event_id") as ActivityRecord["event_id"],
    occurred_at: readString(row, "occurred_at"),
    event_code: readEnum(row, "event_code", ACTIVITY_EVENT_CODES),
    target_kind: readEnum(row, "target_kind", ACTIVITY_TARGET_KINDS),
    target_id: readString(row, "target_id"),
    revision: readNumber(row, "revision"),
    generation: readNumber(row, "generation"),
  };
}

export function mapSearchDocRow(row: Row): SearchDoc {
  return {
    entity_kind: readEnum(row, "entity_kind", SEARCH_ENTITY_KINDS),
    entity_id: readString(row, "entity_id"),
    revision: readNumber(row, "revision"),
    generation: readNumber(row, "generation"),
    text: readString(row, "text"),
  };
}

export function mapAccountRow(row: Row): AccountConnection {
  return {
    account_id: readString(row, "account_id"),
    revision: readNumber(row, "revision"),
    generation: readNumber(row, "generation"),
    service: readEnum(row, "service", [
      "email",
      "course",
      "social",
      "message",
    ] as const),
    connector_id: readString(row, "connector_id"),
    subject_ref: readJsonField(row, "subject_ref_json", objectRefJsonSchema),
    subject_fingerprint_ref: readJsonField(
      row,
      "subject_fingerprint_ref_json",
      objectRefJsonSchema,
    ),
    state: readEnum(row, "state", ACCOUNT_STATES),
    scopes: readJsonField(row, "scopes_json", z.array(scopeJsonSchema)),
    consent_version: readNumber(row, "consent_version"),
    last_verified_at: readOptionalInstant(row, "last_verified_at"),
    health: readEnum(row, "health", ACCOUNT_HEALTH_STATES),
    created_at: readString(row, "created_at"),
    updated_at: readString(row, "updated_at"),
  };
}

export function mapCredentialRow(row: Row): CredentialMetadata {
  return {
    credential_id: readString(row, "credential_id") as CredentialMetadata["credential_id"],
    account_id: readString(row, "account_id"),
    connector_id: readString(row, "connector_id"),
    kind: readEnum(row, "kind", CREDENTIAL_KINDS),
    scopes: readJsonField(row, "scopes_json", z.array(z.string())),
    created_at: readString(row, "created_at"),
    updated_at: readString(row, "updated_at"),
    expires_at: readOptionalInstant(row, "expires_at"),
  };
}

function readDraftBinding(row: Row): ActionDraftBinding | undefined {
  const draftId = readNullableString(row, "draft_id");
  if (draftId === undefined) {
    return undefined;
  }
  const revision = readOptionalNumber(row, "draft_revision");
  const digest = readNullableString(row, "draft_payload_digest");
  if (
    revision === undefined ||
    !Number.isInteger(revision) ||
    revision < 1 ||
    digest === undefined ||
    !/^[0-9a-f]{64}$/u.test(digest)
  ) {
    throw new AppError("internal_error", "草稿绑定记录不完整");
  }
  return {
    draft_id: draftId as unknown as ActionDraftBinding["draft_id"],
    draft_revision: revision,
    draft_payload_digest: digest,
  };
}

export function mapActionPlanRow(row: Row): ActionPlan {
  return {
    plan_id: readString(row, "plan_id") as ActionPlan["plan_id"],
    revision: readNumber(row, "revision"),
    operation_id: readString(row, "operation_id"),
    safe_ref: readString(row, "safe_ref") as ActionPlan["safe_ref"],
    action_type: readEnum(row, "action_type", ACTION_TYPES),
    account_id: readString(row, "account_id"),
    account_subject_ref: readJsonField(
      row,
      "account_subject_ref_json",
      objectRefJsonSchema,
    ),
    target: readJsonField(row, "target_json", emailTargetJsonSchema),
    visibility: readEnum(row, "visibility", EMAIL_VISIBILITIES),
    payload_ref: readJsonField(row, "payload_ref_json", objectRefJsonSchema),
    payload_digest_ref: readJsonField(
      row,
      "payload_digest_ref_json",
      objectRefJsonSchema,
    ),
    canonicalization_version: readEnum(row, "canonicalization_version", [
      ACTION_CANONICALIZATION_VERSION,
    ]),
    attachments: readJsonField(
      row,
      "attachments_json",
      z.array(approvedAttachmentJsonSchema),
    ) as unknown as readonly ApprovedAttachment[],
    object_version: readString(row, "object_version"),
    preconditions: readJsonField(
      row,
      "preconditions_json",
      z.array(actionPreconditionJsonSchema),
    ),
    policy_version: readNumber(row, "policy_version"),
    consent_version: readNumber(row, "consent_version"),
    execution_state: readEnum(row, "execution_state", ACTION_EXECUTION_STATES),
    not_before: readString(row, "not_before"),
    expires_at: readString(row, "expires_at"),
    approval_nonce_ref: readJsonField(
      row,
      "approval_nonce_ref_json",
      objectRefJsonSchema,
    ),
    approval_id: readNullableString(row, "approval_id") as
      | ActionPlan["approval_id"]
      | undefined,
    draft_binding: readDraftBinding(row),
    commitment_id: readNullableString(row, "commitment_id"),
    commitment_revision: readOptionalNumber(row, "commitment_revision"),
    created_at: readString(row, "created_at"),
    updated_at: readString(row, "updated_at"),
  };
}

export function mapEmailDraftRow(row: Row): EmailDraft {
  return {
    draft_id: readString(row, "draft_id") as EmailDraft["draft_id"],
    revision: readNumber(row, "revision"),
    account_id: readString(row, "account_id"),
    account_subject_ref: readJsonField(
      row,
      "account_subject_ref_json",
      objectRefJsonSchema,
    ),
    target: readJsonField(row, "target_json", emailTargetJsonSchema),
    visibility: readEnum(row, "visibility", EMAIL_VISIBILITIES),
    payload_ref: readJsonField(row, "payload_ref_json", objectRefJsonSchema),
    payload_digest: readString(row, "payload_digest"),
    canonicalization_version: readEnum(row, "canonicalization_version", [
      ACTION_CANONICALIZATION_VERSION,
    ]),
    attachments: readJsonField(
      row,
      "attachments_json",
      z.array(emailDraftAttachmentJsonSchema),
    ) as unknown as readonly EmailDraftAttachment[],
    object_version: readString(row, "object_version"),
    consent_version: readNumber(row, "consent_version"),
    preflight: readJsonField(row, "preflight_json", emailDraftPreflightJsonSchema),
    ...(readNullableString(row, "commitment_id") === undefined
      ? {}
      : {
          commitment_id: readString(row, "commitment_id"),
          commitment_revision: readNumber(row, "commitment_revision"),
        }),
    created_at: readString(row, "created_at"),
    updated_at: readString(row, "updated_at"),
  };
}

export function mapCloudDraftRow(row: Row): CloudDraft {
  return readJsonField(row, "record_json", cloudDraftSchema);
}

export function mapCloudDraftCreatePlanRow(
  row: Row,
): CloudDraftCreateRecord {
  return readJsonField(row, "record_json", cloudDraftCreateRecordSchema);
}

export function mapCourseUploadPlanRow(row: Row): CourseUploadPlan {
  const approval = readOptionalJsonField(
    row,
    "approval_json",
    courseUploadApprovalJsonSchema,
  );
  const safeRef = readNullableString(row, "safe_ref");
  return {
    plan_id: readString(row, "plan_id") as CourseUploadPlan["plan_id"],
    revision: readNumber(row, "revision"),
    ...(safeRef === undefined
      ? {}
      : { safe_ref: safeRef as CourseUploadPlan["safe_ref"] }),
    account_id: readString(row, "account_id"),
    remote_course_id: readString(row, "remote_course_id"),
    remote_assignment_id: readString(row, "remote_assignment_id"),
    assignment: readJsonField(
      row,
      "assignment_json",
      courseUploadAssignmentJsonSchema,
    ),
    files: readJsonField(
      row,
      "files_json",
      z.array(courseFileSnapshotJsonSchema),
    ),
    total_bytes: readNumber(row, "total_bytes"),
    snapshot_digest: readString(row, "snapshot_digest"),
    plan_digest: readString(row, "plan_digest"),
    state: readEnum(row, "state", COURSE_UPLOAD_PLAN_STATES),
    ...(approval === undefined ? {} : { approval }),
    created_at: readString(row, "created_at"),
    updated_at: readString(row, "updated_at"),
  };
}

export function mapCourseUploadDispatchRow(row: Row): CourseUploadDispatch {
  const remoteFileId = readNullableString(row, "remote_file_id");
  const errorCode = parseErrorCode(readNullableString(row, "error_code"));
  const settledAt = readOptionalInstant(row, "settled_at");
  return {
    dispatch_id: readString(
      row,
      "dispatch_id",
    ) as CourseUploadDispatch["dispatch_id"],
    revision: readNumber(row, "revision"),
    plan_id: readString(row, "plan_id"),
    plan_revision: readNumber(row, "plan_revision"),
    file_index: readNumber(row, "file_index"),
    file: readJsonField(row, "file_json", courseFileSnapshotJsonSchema),
    account_id: readString(row, "account_id"),
    remote_course_id: readString(row, "remote_course_id"),
    remote_assignment_id: readString(row, "remote_assignment_id"),
    plan_digest: readString(row, "plan_digest"),
    snapshot_digest: readString(row, "snapshot_digest"),
    approval_expires_at: assertInstant(
      readString(row, "approval_expires_at"),
      "internal_error",
    ),
    state: readEnum(row, "state", COURSE_UPLOAD_DISPATCH_STATES),
    ...(remoteFileId === undefined ? {} : { remote_file_id: remoteFileId }),
    ...(errorCode === undefined ? {} : { error_code: errorCode }),
    recorded_at: readString(row, "recorded_at"),
    updated_at: readString(row, "updated_at"),
    ...(settledAt === undefined ? {} : { settled_at: settledAt }),
  };
}

export function mapCourseSubmissionPlanRow(row: Row): CourseSubmissionPlan {
  const approval = readOptionalJsonField(
    row,
    "approval_json",
    courseSubmissionApprovalJsonSchema,
  );
  const supersedes = readOptionalJsonField(
    row,
    "supersedes_json",
    courseSubmissionBaselineJsonSchema,
  );
  const safeRef = readNullableString(row, "safe_ref");
  return {
    plan_id: readString(
      row,
      "plan_id",
    ) as CourseSubmissionPlan["plan_id"],
    revision: readNumber(row, "revision"),
    ...(safeRef === undefined
      ? {}
      : { safe_ref: safeRef as CourseSubmissionPlan["safe_ref"] }),
    mode: readEnum(row, "mode", COURSE_SUBMISSION_MODES),
    account_id: readString(row, "account_id"),
    remote_course_id: readString(row, "remote_course_id"),
    remote_assignment_id: readString(row, "remote_assignment_id"),
    assignment: readJsonField(
      row,
      "assignment_json",
      courseUploadAssignmentJsonSchema,
    ),
    baseline: readJsonField(
      row,
      "baseline_json",
      courseSubmissionBaselineJsonSchema,
    ),
    ...(supersedes === undefined ? {} : { supersedes }),
    files: readJsonField(
      row,
      "files_json",
      courseSubmissionFilesJsonSchema,
    ),
    plan_digest: readString(row, "plan_digest"),
    state: readEnum(row, "state", COURSE_SUBMISSION_PLAN_STATES),
    ...(approval === undefined ? {} : { approval }),
    created_at: readString(row, "created_at"),
    updated_at: readString(row, "updated_at"),
  };
}

export function mapCourseSubmissionDispatchRow(
  row: Row,
): CourseSubmissionDispatch {
  const remoteSubmissionId = readNullableString(row, "remote_submission_id");
  const attempt = readOptionalNumber(row, "attempt");
  const workflowState = readNullableString(row, "workflow_state");
  const submittedAt = readOptionalInstant(row, "submitted_at");
  const errorCode = parseErrorCode(readNullableString(row, "error_code"));
  const settledAt = readOptionalInstant(row, "settled_at");
  const supersedes = readOptionalJsonField(
    row,
    "supersedes_json",
    courseSubmissionBaselineJsonSchema,
  );
  return {
    dispatch_id: readString(
      row,
      "dispatch_id",
    ) as CourseSubmissionDispatch["dispatch_id"],
    revision: readNumber(row, "revision"),
    plan_id: readString(
      row,
      "plan_id",
    ) as CourseSubmissionDispatch["plan_id"],
    plan_revision: readNumber(row, "plan_revision"),
    mode: readEnum(row, "mode", COURSE_SUBMISSION_MODES),
    account_id: readString(row, "account_id"),
    remote_course_id: readString(row, "remote_course_id"),
    remote_assignment_id: readString(row, "remote_assignment_id"),
    plan_digest: readString(row, "plan_digest"),
    approval_expires_at: assertInstant(
      readString(row, "approval_expires_at"),
      "internal_error",
    ),
    ...(supersedes === undefined ? {} : { supersedes }),
    files: readJsonField(
      row,
      "files_json",
      courseSubmissionFilesJsonSchema,
    ),
    state: readEnum(row, "state", COURSE_SUBMISSION_DISPATCH_STATES),
    ...(remoteSubmissionId === undefined
      ? {}
      : { remote_submission_id: remoteSubmissionId }),
    ...(attempt === undefined ? {} : { attempt }),
    ...(workflowState === undefined ? {} : { workflow_state: workflowState }),
    ...(submittedAt === undefined ? {} : { submitted_at: submittedAt }),
    ...(errorCode === undefined ? {} : { error_code: errorCode }),
    recorded_at: readString(row, "recorded_at"),
    updated_at: readString(row, "updated_at"),
    ...(settledAt === undefined ? {} : { settled_at: settledAt }),
  };
}

export function mapSocialReactPlanRow(row: Row): SocialReactPlan {
  const approval = readOptionalJsonField(
    row,
    "approval_json",
    socialReactApprovalJsonSchema,
  );
  return {
    plan_id: readString(row, "plan_id") as SocialReactPlan["plan_id"],
    revision: readNumber(row, "revision"),
    safe_ref: readString(row, "safe_ref") as SocialReactPlan["safe_ref"],
    operation_id: readString(row, "operation_id"),
    account_id: readString(row, "account_id"),
    account_subject_ref: readJsonField(
      row,
      "account_subject_ref_json",
      objectRefJsonSchema,
    ),
    platform: readEnum(row, "platform", SOCIAL_PLATFORMS),
    target: readJsonField(row, "target_json", socialTargetJsonSchema),
    visibility: readEnum(row, "visibility", SOCIAL_VISIBILITIES),
    payload: readJsonField(row, "payload_json", socialPayloadJsonSchema),
    payload_digest: readString(row, "payload_digest"),
    canonicalization_version: readEnum(row, "canonicalization_version", [
      SOCIAL_REACT_CANONICALIZATION_VERSION,
    ]),
    consent_version: readNumber(row, "consent_version"),
    state: readEnum(row, "state", SOCIAL_REACT_PLAN_STATES),
    ...(approval === undefined ? {} : { approval }),
    expires_at: assertInstant(readString(row, "expires_at"), "internal_error"),
    created_at: readString(row, "created_at"),
    updated_at: readString(row, "updated_at"),
  };
}

export function mapSocialReactDispatchRow(row: Row): SocialReactDispatch {
  const remoteObjectVersion = readNullableString(
    row,
    "remote_object_version",
  );
  const observed = readNullableString(row, "observed_state");
  let observedState: SocialReactDispatch["observed_state"];
  if (observed !== undefined) {
    if (!(SOCIAL_REACTION_STATES as readonly string[]).includes(observed)) {
      throw new AppError("internal_error", "互动观测状态无效");
    }
    observedState = observed as NonNullable<SocialReactDispatch["observed_state"]>;
  }
  return {
    dispatch_id: readString(
      row,
      "dispatch_id",
    ) as SocialReactDispatch["dispatch_id"],
    revision: readNumber(row, "revision"),
    plan_id: readString(row, "plan_id") as SocialReactDispatch["plan_id"],
    plan_revision: readNumber(row, "plan_revision"),
    operation_id: readString(row, "operation_id"),
    account_id: readString(row, "account_id"),
    payload_digest: readString(row, "payload_digest"),
    target: readJsonField(row, "target_json", socialTargetJsonSchema),
    payload: readJsonField(row, "payload_json", socialPayloadJsonSchema),
    state: readEnum(row, "state", SOCIAL_REACT_DISPATCH_STATES),
    execution_code: readString(row, "execution_code"),
    verification: readEnum(row, "verification", ACTION_VERIFICATION_STATES),
    ...(remoteObjectVersion === undefined
      ? {}
      : { remote_object_version: remoteObjectVersion }),
    ...(observedState === undefined ? {} : { observed_state: observedState }),
    created_at: readString(row, "created_at"),
    updated_at: readString(row, "updated_at"),
  };
}

export function mapMessageSendPlanRow(row: Row): MessageSendPlan {
  const approval = readOptionalJsonField(
    row,
    "approval_json",
    messageSendApprovalJsonSchema,
  );
  return {
    plan_id: readString(row, "plan_id") as MessageSendPlan["plan_id"],
    revision: readNumber(row, "revision"),
    safe_ref: readString(row, "safe_ref") as MessageSendPlan["safe_ref"],
    operation_id: readString(row, "operation_id"),
    account_id: readString(row, "account_id"),
    account_subject_ref: readJsonField(
      row,
      "account_subject_ref_json",
      objectRefJsonSchema,
    ),
    platform: readEnum(row, "platform", MESSAGE_PLATFORMS),
    target: readJsonField(row, "target_json", messageTargetJsonSchema),
    visibility: readEnum(row, "visibility", MESSAGE_VISIBILITIES),
    payload_ref: readJsonField(row, "payload_ref_json", objectRefJsonSchema),
    payload_digest: readString(row, "payload_digest"),
    canonicalization_version: readEnum(row, "canonicalization_version", MESSAGE_CANONICALIZATION_VERSIONS),
    consent_version: readNumber(row, "consent_version"),
    state: readEnum(row, "state", MESSAGE_SEND_PLAN_STATES),
    ...(approval === undefined ? {} : { approval }),
    expires_at: assertInstant(readString(row, "expires_at"), "internal_error"),
    created_at: readString(row, "created_at"),
    updated_at: readString(row, "updated_at"),
  };
}

export function mapMessageSendDispatchRow(row: Row): MessageSendDispatch {
  const remoteMessageId = readNullableString(row, "remote_message_id");
  return {
    dispatch_id: readString(
      row,
      "dispatch_id",
    ) as MessageSendDispatch["dispatch_id"],
    revision: readNumber(row, "revision"),
    plan_id: readString(row, "plan_id") as MessageSendDispatch["plan_id"],
    plan_revision: readNumber(row, "plan_revision"),
    operation_id: readString(row, "operation_id"),
    account_id: readString(row, "account_id"),
    payload_digest: readString(row, "payload_digest"),
    target: readJsonField(row, "target_json", messageTargetJsonSchema),
    payload_ref: readJsonField(row, "payload_ref_json", objectRefJsonSchema),
    state: readEnum(row, "state", MESSAGE_SEND_DISPATCH_STATES),
    execution_code: readString(row, "execution_code"),
    verification: readEnum(row, "verification", ACTION_VERIFICATION_STATES),
    ...(remoteMessageId === undefined
      ? {}
      : { remote_message_id: remoteMessageId }),
    created_at: readString(row, "created_at"),
    updated_at: readString(row, "updated_at"),
  };
}

export function mapApprovalRow(row: Row): ActionApproval {
  return {
    approval_id: readString(row, "approval_id") as ActionApproval["approval_id"],
    plan_id: readString(row, "plan_id") as ActionApproval["plan_id"],
    plan_revision: readNumber(row, "plan_revision"),
    account_subject_ref: readJsonField(
      row,
      "account_subject_ref_json",
      objectRefJsonSchema,
    ),
    canonicalization_version: readEnum(row, "canonicalization_version", [
      ACTION_CANONICALIZATION_VERSION,
    ]),
    payload_digest_ref: readJsonField(
      row,
      "payload_digest_ref_json",
      objectRefJsonSchema,
    ),
    policy_version: readNumber(row, "policy_version"),
    consent_version: readNumber(row, "consent_version"),
    approver: readJsonField(
      row,
      "approver_json",
      actorJsonSchema,
    ) as ApprovalApprover,
    device_id: readNullableString(row, "device_id") as
      | ActionApproval["device_id"]
      | undefined,
    user_verification_ref: readJsonField(
      row,
      "user_verification_ref_json",
      objectRefJsonSchema,
    ),
    challenge_binding_ref: readJsonField(
      row,
      "challenge_binding_ref_json",
      objectRefJsonSchema,
    ),
    nonce_ref: readJsonField(row, "nonce_ref_json", objectRefJsonSchema),
    state: readEnum(row, "state", APPROVAL_STATES),
    issued_at: readString(row, "issued_at"),
    expires_at: readString(row, "expires_at"),
    consumed_at: readOptionalInstant(row, "consumed_at"),
  };
}

export function mapIntentRow(row: Row): DispatchIntent {
  return {
    intent_id: readString(row, "intent_id") as DispatchIntent["intent_id"],
    operation_id: readString(row, "operation_id"),
    plan_id: readString(row, "plan_id") as DispatchIntent["plan_id"],
    plan_revision: readNumber(row, "plan_revision"),
    approval_id: readString(row, "approval_id") as DispatchIntent["approval_id"],
    payload_digest_ref: readJsonField(
      row,
      "payload_digest_ref_json",
      objectRefJsonSchema,
    ),
    account_id: readString(row, "account_id"),
    object_version: readString(row, "object_version"),
    recorded_at: readString(row, "recorded_at"),
  };
}

export function mapReceiptRow(row: Row): ActionReceipt {
  return {
    receipt_id: readString(row, "receipt_id") as ActionReceipt["receipt_id"],
    plan_id: readString(row, "plan_id") as ActionReceipt["plan_id"],
    operation_id: readString(row, "operation_id"),
    execution_state: readEnum(row, "execution_state", [
      "dispatched",
      "succeeded",
      "failed",
      "unknown",
    ] as const),
    execution_code: readString(row, "execution_code"),
    remote_receipt_ref: readOptionalJsonField(
      row,
      "remote_receipt_ref_json",
      objectRefJsonSchema,
    ),
    executed_at: readOptionalInstant(row, "executed_at"),
    verification: readEnum(row, "verification", ACTION_VERIFICATION_STATES),
    verification_method: readOptionalEnum(row, "verification_method", VERIFICATION_METHODS),
    verified_object_version: readNullableString(row, "verified_object_version"),
    last_observed_at: readOptionalInstant(row, "last_observed_at"),
    reconcile_attempts: readNumber(row, "reconcile_attempts"),
    next_reconcile_at: readOptionalInstant(row, "next_reconcile_at"),
    revision: readNumber(row, "revision"),
    created_at: readString(row, "created_at"),
    updated_at: readString(row, "updated_at"),
  };
}

export function mapOutboxRow(row: Row): NotificationOutboxEntry {
  return {
    outbox_id: readString(row, "outbox_id") as NotificationOutboxEntry["outbox_id"],
    delivery_id: readString(row, "delivery_id") as NotificationOutboxEntry["delivery_id"],
    source_kind: readEnum(row, "source_kind", NOTIFICATION_SOURCE_KINDS),
    source_id: readString(row, "source_id"),
    source_revision: readNumber(row, "source_revision"),
    recipient: readString(row, "recipient"),
    template_id: readString(row, "template_id"),
    safe_args: readJsonField(row, "safe_args_json", safeTemplateArgsJsonSchema),
    state: readEnum(row, "state", OUTBOX_STATES),
    control_persisted_at: readOptionalInstant(row, "control_persisted_at"),
    expires_at: readString(row, "expires_at"),
    created_at: readString(row, "created_at"),
  };
}

export function mapDeliveryRow(row: Row): DeliveryRecord {
  return {
    delivery_id: readString(row, "delivery_id") as DeliveryRecord["delivery_id"],
    source_kind: readEnum(row, "source_kind", NOTIFICATION_SOURCE_KINDS),
    source_id: readString(row, "source_id"),
    source_revision: readNumber(row, "source_revision"),
    recipient: readString(row, "recipient"),
    template_id: readString(row, "template_id"),
    safe_args: readJsonField(row, "safe_args_json", safeTemplateArgsJsonSchema),
    state: readEnum(row, "state", DELIVERY_STATES),
    attempts: readNumber(row, "attempts"),
    next_retry_at: readOptionalInstant(row, "next_retry_at"),
    expires_at: readString(row, "expires_at"),
    last_error_code: parseErrorCode(readNullableString(row, "last_error_code")),
    supersedes_delivery_id: readNullableString(row, "supersedes_delivery_id") as
      | DeliveryRecord["supersedes_delivery_id"]
      | undefined,
    created_at: readString(row, "created_at"),
    updated_at: readString(row, "updated_at"),
  };
}

export function mapDeviceRow(row: Row): DeviceRegistration {
  return {
    device_id: readString(row, "device_id") as DeviceRegistration["device_id"],
    revision: readNumber(row, "revision"),
    state: readEnum(row, "state", DEVICE_STATES),
    label: readString(row, "label"),
    credential_ref: readOptionalJsonField(
      row,
      "credential_ref_json",
      objectRefJsonSchema,
    ),
    node_id: readNullableString(row, "node_id"),
    paired_by: readEnum(row, "paired_by", ["local_workbench"] as const),
    paired_at: readString(row, "paired_at"),
    last_verified_at: readOptionalInstant(row, "last_verified_at"),
    frozen_at: readOptionalInstant(row, "frozen_at"),
    revoked_at: readOptionalInstant(row, "revoked_at"),
    created_at: readString(row, "created_at"),
    updated_at: readString(row, "updated_at"),
  };
}

export function mapPairingRow(row: Row): DevicePairing {
  return {
    pairing_id: readString(row, "pairing_id") as DevicePairing["pairing_id"],
    revision: readNumber(row, "revision"),
    device_id: readString(row, "device_id") as DevicePairing["device_id"],
    code_digest_ref: readJsonField(
      row,
      "code_digest_ref_json",
      objectRefJsonSchema,
    ),
    code_expires_at: readString(row, "code_expires_at"),
    attempts: readNumber(row, "attempts"),
    max_attempts: readNumber(row, "max_attempts"),
    state: readEnum(row, "state", PAIRING_STATES),
    consumed_at: readOptionalInstant(row, "consumed_at"),
    created_at: readString(row, "created_at"),
    updated_at: readString(row, "updated_at"),
  };
}

export function mapApprovalChallengeRow(row: Row): ApprovalChallenge {  return {
    challenge_id: readString(
      row,
      "challenge_id",
    ) as ApprovalChallenge["challenge_id"],
    revision: readNumber(row, "revision"),
    subject_kind: readEnum(row, "subject_kind", APPROVAL_SUBJECT_KINDS),
    device_id: readString(row, "device_id") as ApprovalChallenge["device_id"],
    plan_id: readString(row, "plan_id") as ApprovalChallenge["plan_id"],
    plan_revision: readNumber(row, "plan_revision"),
    account_subject_ref: readJsonField(
      row,
      "account_subject_ref_json",
      objectRefJsonSchema,
    ),
    payload_digest_ref: readJsonField(
      row,
      "payload_digest_ref_json",
      objectRefJsonSchema,
    ),
    nonce_ref: readJsonField(row, "nonce_ref_json", objectRefJsonSchema),
    challenge_digest_ref: readJsonField(
      row,
      "challenge_digest_ref_json",
      objectRefJsonSchema,
    ),
    state: readEnum(row, "state", APPROVAL_CHALLENGE_STATES),
    issued_at: readString(row, "issued_at"),
    expires_at: readString(row, "expires_at"),
    consumed_at: readOptionalInstant(row, "consumed_at"),
    invalidated_at: readOptionalInstant(row, "invalidated_at"),
    assertion_id: readNullableString(row, "assertion_id"),
  };
}

export function mapWebAuthnRegistrationChallengeRow(
  row: Row,
): WebAuthnRegistrationChallenge {
  return {
    challenge_id: readString(
      row,
      "challenge_id",
    ) as WebAuthnRegistrationChallenge["challenge_id"],
    revision: readNumber(row, "revision"),
    device_id: readString(
      row,
      "device_id",
    ) as WebAuthnRegistrationChallenge["device_id"],
    challenge: readString(row, "challenge"),
    origin: readString(row, "origin"),
    rp_id: readString(row, "rp_id"),
    state: readEnum(row, "state", WEBAUTHN_REGISTRATION_CHALLENGE_STATES),
    issued_at: readString(row, "issued_at"),
    expires_at: readString(row, "expires_at"),
    consumed_at: readOptionalInstant(row, "consumed_at"),
  };
}

export function mapWebAuthnLoginChallengeRow(
  row: Row,
): WebAuthnLoginChallenge {
  return {
    challenge_id: readString(
      row,
      "challenge_id",
    ) as WebAuthnLoginChallenge["challenge_id"],
    revision: readNumber(row, "revision"),
    device_id: readString(
      row,
      "device_id",
    ) as WebAuthnLoginChallenge["device_id"],
    challenge: readString(row, "challenge"),
    origin: readString(row, "origin"),
    rp_id: readString(row, "rp_id"),
    state: readEnum(row, "state", WEBAUTHN_LOGIN_CHALLENGE_STATES),
    issued_at: readString(row, "issued_at"),
    expires_at: readString(row, "expires_at"),
    consumed_at: readOptionalInstant(row, "consumed_at"),
  };
}

function readOptionalApprovedBy(
  row: Row,
): ProjectionGrant["approved_by"] {
  const raw = readNullableString(row, "approved_by_json");
  if (raw === undefined) {
    return undefined;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw corrupt();
  }
  const result = localWorkbenchActorJsonSchema.safeParse(parsed);
  if (!result.success) {
    throw corrupt();
  }
  return result.data;
}

export function mapProjectionGrantRow(row: Row): ProjectionGrantRecord {
  const snapshot = readJsonField(
    row,
    "snapshot_json",
    projectionSnapshotJsonSchema,
  );
  const version = readString(row, "canonicalization_version");
  if (version !== PROJECTION_CANONICALIZATION_VERSION) {
    throw corrupt();
  }
  const grant: ProjectionGrant = {
    projection_id: readString(
      row,
      "projection_id",
    ) as ProjectionGrant["projection_id"],
    revision: readNumber(row, "revision"),
    source_refs: readJsonField(
      row,
      "source_refs_json",
      z.array(objectRefJsonSchema),
    ),
    field_policy: readJsonField(
      row,
      "field_policy_json",
      fieldProjectionJsonSchema,
    ),
    projected_payload_ref: readJsonField(
      row,
      "payload_ref_json",
      objectRefJsonSchema,
    ),
    payload_digest_ref: readJsonField(
      row,
      "digest_ref_json",
      objectRefJsonSchema,
    ),
    canonicalization_version: PROJECTION_CANONICALIZATION_VERSION,
    purpose: readEnum(row, "purpose", PURPOSES),
    target_provider_id: readString(row, "target_provider_id"),
    target_session_id: readNullableString(row, "target_session_id"),
    approved_by: readOptionalApprovedBy(row),
    state: readEnum(row, "state", PROJECTION_STATES),
    expires_at: readString(row, "expires_at"),
    created_at: readString(row, "created_at"),
    updated_at: readString(row, "updated_at"),
  };
  return {
    grant,
    source_commitment_id:
      snapshot.commitment_id as ProjectionGrantRecord["source_commitment_id"],
    source_commitment_revision: snapshot.commitment_revision,
    source_object_refs: snapshot.source_object_refs,
  };
}

export function mapResourceActivationRow(row: Row): ResourceActivationRecord {
  return {
    kind: readEnum(row, "kind", RESOURCE_ACTIVATION_KINDS),
    resource_id: readString(row, "resource_id"),
    version: readString(row, "version"),
    content_digest: readString(row, "content_digest"),
    state: readEnum(row, "state", RESOURCE_ACTIVATION_STATES),
    generation: readNumber(row, "generation"),
    approved_by: readString(row, "approved_by"),
    approved_at: readString(row, "approved_at"),
    updated_at: readString(row, "updated_at"),
  };
}

export function mapAutomationPolicyRow(row: Row): AutomationPolicy {
  return {
    policy_id: readString(row, "policy_id") as AutomationPolicy["policy_id"],
    revision: readNumber(row, "revision"),
    template_id: readString(row, "template_id"),
    state: readEnum(row, "state", AUTOMATION_STATES),
    account_ids: readJsonField(row, "account_ids_json", stringArrayJsonSchema),
    schedule: readAutomationSchedule(row),
    paused_at: readOptionalInstant(row, "paused_at"),
    created_at: readString(row, "created_at"),
    updated_at: readString(row, "updated_at"),
  };
}

export function mapAutomationOccurrenceRow(row: Row): AutomationOccurrence {
  return {
    occurrence_id: readString(
      row,
      "occurrence_id",
    ) as AutomationOccurrence["occurrence_id"],
    policy_id: readString(row, "policy_id") as AutomationOccurrence["policy_id"],
    occurrence_start: readString(row, "occurrence_start"),
    status: readEnum(row, "status", AUTOMATION_OCCURRENCE_STATUSES),
    suggestion_count: readNumber(row, "suggestion_count"),
    created_at: readString(row, "created_at"),
  };
}

export function mapSuggestionRow(row: Row): Suggestion {
  return {
    suggestion_id: readString(row, "suggestion_id") as Suggestion["suggestion_id"],
    revision: readNumber(row, "revision"),
    policy_id: readString(row, "policy_id") as Suggestion["policy_id"],
    kind: readEnum(row, "kind", SUGGESTION_KINDS),
    subject_kind: readEnum(row, "subject_kind", SUGGESTION_SUBJECT_KINDS),
    subject_id: readString(row, "subject_id"),
    subject_revision: readNumber(row, "subject_revision"),
    dedupe_key: readString(row, "dedupe_key"),
    status: readEnum(row, "status", SUGGESTION_STATUSES),
    snooze_until: readOptionalInstant(row, "snooze_until"),
    proposed_at: readString(row, "proposed_at"),
    updated_at: readString(row, "updated_at"),
  };
}

export function mapSuggestionPromptRow(row: Row): SuggestionPrompt {
  const facts = readJsonField(
    row,
    "facts_json",
    z.array(z.string().min(1)).min(1).max(3),
  );
  const actionSteps = readJsonField(
    row,
    "action_steps_json",
    z.array(z.string().min(1)).min(1).max(4),
  );
  return {
    prompt_id: readString(row, "prompt_id"),
    suggestion_id: readString(row, "suggestion_id") as SuggestionPrompt["suggestion_id"],
    suggestion_revision: readNumber(row, "suggestion_revision"),
    kind: readString(row, "kind") as SuggestionPrompt["kind"],
    time_bucket: readString(
      row,
      "time_bucket",
    ) as SuggestionPrompt["time_bucket"],
    ordinal: readNumber(row, "ordinal"),
    title: readString(row, "title"),
    overview: readString(row, "overview"),
    facts,
    action_steps: actionSteps,
    ...(row.preparation_step_states_json == null ? {} : {
      preparation_step_states: readJsonField(row, "preparation_step_states_json", z.array(z.enum(PROPOSAL_STEP_STATES)).length(actionSteps.length)),
    }),
    prompt: readString(row, "prompt"),
    ...(row.revision_feedback_json == null ? {} : {
      revision_feedback: readJsonField(row, "revision_feedback_json", z.array(z.string())),
    }),
    request_id: readString(row, "request_id"),
    status: readString(row, "status") as SuggestionPrompt["status"],
    created_at: readString(row, "created_at"),
    ...(row.snoozed_until == null ? {} : { snoozed_until: readString(row, "snoozed_until") }),
    ...(row.dismissed_at == null ? {} : { dismissed_at: readString(row, "dismissed_at") }),
    ...(row.approved_at === null || row.approved_at === undefined
      ? {}
      : { approved_at: readString(row, "approved_at") }),
  };
}

export function mapSuggestionPromptRunRow(row: Row): SuggestionPromptRun {
  return {
    suggestion_id: readString(
      row,
      "suggestion_id",
    ) as SuggestionPromptRun["suggestion_id"],
    suggestion_revision: readNumber(row, "suggestion_revision"),
    status: readString(row, "status") as SuggestionPromptRun["status"],
    prompt_count: readNumber(row, "prompt_count"),
    created_at: readString(row, "created_at"),
  };
}

export function mapFeishuReceiptRow(row: Row): FeishuReceipt {
  const duplicate = readNumber(row, "duplicate");
  if (duplicate !== 0 && duplicate !== 1) {
    throw corrupt();
  }
  return {
    message_id: readString(row, "message_id"),
    disposition: readEnum(row, "disposition", FEISHU_DISPOSITIONS),
    command: readOptionalEnum(row, "command", FEISHU_COMMANDS),
    safe_code: parseErrorCode(readNullableString(row, "safe_code")),
    result_ref: readNullableString(row, "result_ref"),
    duplicate: duplicate === 1,
    created_at: readString(row, "created_at"),
  };
}

export function mapFeishuEventRow(row: Row): FeishuEventReceipt {
  const duplicate = readNumber(row, "duplicate");
  if (duplicate !== 0 && duplicate !== 1) {
    throw corrupt();
  }
  const messageId = readNullableString(row, "message_id");
  return {
    event_id: readString(row, "event_id"),
    event_type: readString(row, "event_type"),
    ...(messageId === undefined ? {} : { message_id: messageId }),
    disposition: readEnum(row, "disposition", FEISHU_DISPOSITIONS),
    safe_code: parseErrorCode(readNullableString(row, "safe_code")),
    result_ref: readNullableString(row, "result_ref"),
    duplicate: duplicate === 1,
    created_at: readString(row, "created_at"),
  };
}

export function mapObservationReceiptRow(row: Row): ObservationReceipt {
  return {
    connector_id: readString(row, "connector_id"),
    source_kind: readEnum(row, "source_kind", OBSERVATION_SOURCE_KINDS),
    scope_kind: readEnum(row, "scope_kind", OBSERVATION_SCOPE_KINDS),
    scope_id: readString(row, "scope_id"),
    event_id: readString(row, "event_id"),
    event_type: readString(row, "event_type"),
    object_id: readString(row, "object_id"),
    object_revision: readNumber(row, "object_revision"),
    observed_at: readString(row, "observed_at"),
    payload_digest: readString(row, "payload_digest"),
    body_ref: readJsonField(row, "body_ref_json", objectRefJsonSchema),
    inbox_item_id: readString(row, "inbox_item_id") as InboxItemId,
    sensitivity: readEnum(row, "sensitivity", SENSITIVITIES),
    source_trust: readEnum(row, "source_trust", SOURCE_TRUST_LEVELS),
    received_at: readString(row, "received_at"),
  };
}

export function mapObservationFailureRow(
  row: Row,
): ObservationFailureRecord {
  const code = parseErrorCode(readString(row, "code"));
  if (code === undefined) {
    throw corrupt();
  }
  const deadLetteredAt = readNullableString(row, "dead_lettered_at");
  return {
    binding_id: readString(row, "binding_id"),
    connector_id: readString(row, "connector_id"),
    source_kind: readEnum(row, "source_kind", OBSERVATION_SOURCE_KINDS),
    scope_kind: readEnum(row, "scope_kind", OBSERVATION_SCOPE_KINDS),
    scope_id: readString(row, "scope_id"),
    event_id: readString(row, "event_id"),
    event_type: readString(row, "event_type"),
    object_id: readString(row, "object_id"),
    code,
    attempts: readNumber(row, "attempts"),
    state: readEnum(row, "state", OBSERVATION_FAILURE_STATES),
    first_failed_at: readString(row, "first_failed_at"),
    last_failed_at: readString(row, "last_failed_at"),
    ...(deadLetteredAt === undefined
      ? {}
      : { dead_lettered_at: deadLetteredAt }),
  };
}
