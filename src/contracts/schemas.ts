/**
 * R1/R2 输入契约。
 *
 * 所有跨边界输入先按 unknown 接收，由本文件做 strict object 校验：
 * 额外字段、错类型、非法枚举和超长标识都被拒绝。
 * 校验错误只返回字段路径，不回显用户输入。
 */

import { z } from "zod";
import { AppError } from "./errors.js";
import { MOBILE_UPLOAD_MAX_BYTES } from "./mobileUploads.js";
import {
  OBJECT_KINDS,
  OBJECT_OWNER,
  SENSITIVITIES,
  COMMITMENT_KINDS,
  EXTERNAL_SOURCE_KINDS,
  FACT_KINDS,
  SOURCE_KINDS,
  TOMBSTONE_MODES,
  TOMBSTONE_TARGET_KINDS,
  isInstant,
} from "./common.js";
import { cloudDocumentUrlSchema } from "./cloudDocument.js";
import {
  PROJECTION_FIELDS,
  REQUEST_ORIGINS,
} from "./lane.js";
import { ACTION_LEDGER_KINDS } from "./maintenance.js";
import {
  EMAIL_VISIBILITIES,
  ATTACHMENT_CONTENT_ENCODINGS,
  MAX_ATTACHMENT_CONTENT_CHARS,
  MAX_EMAIL_ADDRESS_CHARS,
  MAX_EMAIL_ATTACHMENTS,
  MAX_EMAIL_RECIPIENTS,
  MAX_EMAIL_SUBJECT_CHARS,
  MAX_ATTACHMENT_CONTENT_TYPE_CHARS,
  MAX_ATTACHMENT_FILE_NAME_CHARS,
  MAX_THREAD_ID_CHARS,
  SYNTHETIC_ACCOUNT_PREFIX,
} from "./action.js";
import {
  FEISHU_CARD_ACTIONS,
  FEISHU_COMMANDS,
  FEISHU_MESSAGE_KINDS,
  FEISHU_TARGET_KINDS,
} from "./feishu.js";
import {
  CONNECTOR_AUTH_KINDS,
  CONNECTOR_CAPABILITIES,
  CONNECTOR_SERVICES,
  capabilityService,
} from "./connector.js";
import { CREDENTIAL_KINDS, CREDENTIAL_PURPOSES } from "./credential.js";
import {
  INBOUND_FAILURE_BULK_RECOVERY_LIMIT,
  OBSERVATION_SCOPE_KINDS,
  OBSERVATION_SOURCE_KINDS,
} from "./observation.js";
import { AUTH_SESSION_PURPOSES } from "./auth.js";
import {
  MOBILE_AGENT_MAX_ENCODED_FILE_CHARS,
  MOBILE_AGENT_MAX_FILE_BYTES,
  MOBILE_AGENT_MAX_FILE_NAME_CHARS,
  MOBILE_AGENT_MAX_FILES,
  MOBILE_AGENT_MAX_OUTPUT_BYTES,
  MOBILE_AGENT_MAX_OUTPUTS,
  MOBILE_AGENT_MAX_TOTAL_FILE_BYTES,
  MOBILE_AGENT_IMAGE_MIME_TYPES,
  MOBILE_AGENT_MAX_ENCODED_IMAGE_CHARS,
  MOBILE_AGENT_MAX_IMAGES,
  MOBILE_AGENT_MAX_TOTAL_IMAGE_BYTES,
  MOBILE_AGENT_REQUEST_MAX_CHARS,
  MOBILE_AGENT_THINKING_LEVELS,
  MOBILE_PENDING_LEDGERS,
  MOBILE_RETURN_REASONS,
} from "./mobile.js";
import {
  LOCAL_REVIEW_ACTION_TYPES,
  LOCAL_REVIEW_MAX_LIMIT,
  LOCAL_REVIEW_PERIODS,
  LOCAL_REVIEW_PURPOSES,
  LOCAL_REVIEW_SOURCES,
  MAX_LOCAL_REVIEW_SPAN_MS,
} from "./review.js";
import { isEntityId, isRequestId } from "./ids.js";

export const entityIdSchema = (
  prefix: Parameters<typeof isEntityId>[1],
): z.ZodString =>
  z
    .string()
    .max(128)
    .refine((value) => isEntityId(value, prefix), "invalid_entity_id");

export const requestIdSchema = z
  .string()
  .max(128)
  .refine((value) => isRequestId(value), "invalid_request_id");

const objectRefSchema = z.strictObject({
  object_id: z.string().min(1).max(128),
  owner: z.literal(OBJECT_OWNER),
  object_kind: z.enum(OBJECT_KINDS),
  generation: z.number().int().min(1),
  object_revision: z.number().int().min(1),
  sensitivity: z.enum(SENSITIVITIES),
});

export const mobileAgentImageSchema = z.strictObject({
  mime_type: z.enum(MOBILE_AGENT_IMAGE_MIME_TYPES),
  data: z
    .string()
    .min(4)
    .max(MOBILE_AGENT_MAX_ENCODED_IMAGE_CHARS)
    .regex(/^[A-Za-z0-9+/]*={0,2}$/u),
});

function base64ByteLength(value: string): number {
  const padding = value.endsWith("==") ? 2 : value.endsWith("=") ? 1 : 0;
  return Math.floor((value.length * 3) / 4) - padding;
}

export const mobileAgentImagesSchema = z
  .array(mobileAgentImageSchema)
  .max(MOBILE_AGENT_MAX_IMAGES)
  .refine(
    (images) =>
      images.reduce(
        (total, image) => total + base64ByteLength(image.data),
        0,
      ) <= MOBILE_AGENT_MAX_TOTAL_IMAGE_BYTES,
    "images_total_too_large",
  );

export const mobileAgentStoredImageRefsSchema = z
  .array(
    z.strictObject({
      mime_type: z.enum(MOBILE_AGENT_IMAGE_MIME_TYPES),
      object_ref: objectRefSchema,
    }),
  )
  .min(1)
  .max(MOBILE_AGENT_MAX_IMAGES);

const mobileAgentFileNameSchema = z
  .string()
  .min(1)
  .max(MOBILE_AGENT_MAX_FILE_NAME_CHARS)
  .refine(
    (value) =>
      value.trim() === value &&
      !/[\\/\u0000-\u001f\u007f]/u.test(value) &&
      value !== "." &&
      value !== "..",
    "invalid_file_name",
  );

export const mobileAgentMimeTypeSchema = z
  .string()
  .min(1)
  .max(160)
  .regex(
    /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/u,
    "invalid_mime_type",
  );

const mobileAgentFileSchema = z.strictObject({
  name: mobileAgentFileNameSchema,
  mime_type: mobileAgentMimeTypeSchema,
  data: z
    .string()
    .min(4)
    .max(MOBILE_AGENT_MAX_ENCODED_FILE_CHARS)
    .regex(/^[A-Za-z0-9+/]*={0,2}$/u),
});

export const mobileAgentFilesSchema = z
  .array(mobileAgentFileSchema)
  .max(MOBILE_AGENT_MAX_FILES)
  .refine(
    (files) =>
      files.every(
        (file) => base64ByteLength(file.data) <= MOBILE_AGENT_MAX_FILE_BYTES,
      ) &&
      files.reduce(
        (total, file) => total + base64ByteLength(file.data),
        0,
      ) <= MOBILE_AGENT_MAX_TOTAL_FILE_BYTES,
    "files_too_large",
  );

export const mobileAgentStoredFileRefsSchema = z
  .array(
    z.strictObject({
      name: mobileAgentFileNameSchema,
      mime_type: mobileAgentMimeTypeSchema,
      byte_length: z.number().int().min(1).max(MOBILE_AGENT_MAX_FILE_BYTES),
      object_ref: objectRefSchema,
    }),
  )
  .min(1)
  .max(MOBILE_AGENT_MAX_FILES);

const mobileAgentOutputMetadata = z.strictObject({
  kind: z.enum(["file", "image"]),
  name: mobileAgentFileNameSchema,
  mime_type: mobileAgentMimeTypeSchema,
});
export const mobileAgentStoredOutputRefsSchema = z
  .array(z.union([
    mobileAgentOutputMetadata.extend({
      byte_length: z.number().int().min(1).max(MOBILE_AGENT_MAX_OUTPUT_BYTES), object_ref: objectRefSchema,
    }),
    mobileAgentOutputMetadata.extend({
      byte_length: z.number().int().min(1).max(MOBILE_UPLOAD_MAX_BYTES), chunk_id: z.uuid(),
    }),
  ]))
  .min(1)
  .max(MOBILE_AGENT_MAX_OUTPUTS);

export const externalIdentifierSchema = z
  .string()
  .min(1)
  .max(256)
  .refine((value) => !/[\u0000-\u001f\u007f]/u.test(value), "invalid_identifier");

export const instantSchema = z.string().refine(isInstant, "invalid_instant");
export const revisionSchema = z.number().int().min(1);

const inboxItemIdSchema = entityIdSchema("inbox");
const commitmentIdSchema = entityIdSchema("commitment");
const factIdSchema = entityIdSchema("fact");

export const sourceInputSchema = z.strictObject({
  source_id: externalIdentifierSchema,
  source_kind: z.enum(SOURCE_KINDS),
  account_id: externalIdentifierSchema.optional(),
  observed_at: instantSchema.optional(),
});

export const capturePrivateInputSchema = z.strictObject({
  request_id: requestIdSchema,
  content: z.string().min(1),
  client_source_id: externalIdentifierSchema.optional(),
});

export const captureSystemInputSchema = z.strictObject({
  request_id: requestIdSchema,
  content: z.string().min(1),
  source_id: externalIdentifierSchema.optional(),
});

export const captureExternalInputSchema = z.strictObject({
  request_id: requestIdSchema,
  content: z.string().min(1),
  account_id: externalIdentifierSchema,
  source_kind: z.enum(EXTERNAL_SOURCE_KINDS),
  source_id: externalIdentifierSchema,
  source_url: cloudDocumentUrlSchema.optional(),
  content_revision: revisionSchema,
  observed_at: instantSchema.optional(),
}).superRefine((value, context) => {
  if (value.source_kind === "document" && value.source_url === undefined) {
    context.addIssue({
      code: "custom",
      path: ["source_url"],
      message: "cloud_document_url_required",
    });
  }
  if (value.source_kind !== "document" && value.source_url !== undefined) {
    context.addIssue({
      code: "custom",
      path: ["source_url"],
      message: "cloud_document_url_unexpected",
    });
  }
});

const observationEventTypeSchema = z
  .string()
  .min(1)
  .max(64)
  .refine(
    (value) => !/[\u0000-\u001f\u007f]/u.test(value),
    "invalid_event_type",
  );

/** 宿主登记的入站来源绑定；范围与事件类型白名单在构造时冻结。 */
export const observationSourceBindingSchema = z.strictObject({
  binding_id: externalIdentifierSchema,
  connector_id: externalIdentifierSchema,
  source_kind: z.enum(OBSERVATION_SOURCE_KINDS),
  scope_kind: z.enum(OBSERVATION_SCOPE_KINDS),
  scope_id: externalIdentifierSchema,
  event_types: z.array(observationEventTypeSchema).min(1).max(32),
});

/** 入站观察信封；不含连接器、账户/租户或授权字段。 */
export const observationEnvelopeSchema = z.strictObject({
  event_id: externalIdentifierSchema,
  event_type: observationEventTypeSchema,
  object_id: externalIdentifierSchema,
  object_revision: revisionSchema,
  observed_at: instantSchema,
  body: z.string().min(1),
});

/** 轮询器返回的一页；硬上限 50，实际单次上限由宿主配置进一步收紧。 */
export const observationPollBatchSchema = z.strictObject({
  envelopes: z.array(observationEnvelopeSchema).max(50),
  next_cursor: externalIdentifierSchema.optional(),
});

/** 手动恢复死信：只接受失败台账的完整事件键，不能按来源批量恢复。 */
export const observationFailureRefSchema = z.strictObject({
  connector_id: externalIdentifierSchema,
  scope_kind: z.enum(OBSERVATION_SCOPE_KINDS),
  scope_id: externalIdentifierSchema,
  event_id: externalIdentifierSchema,
});

/**
 * 按来源批量恢复死信（NEXT-07 切片 6）。
 *
 * 只接受连接器 + 范围种类 + 范围标识 + 显式条数上限；事件键、`binding_id`、
 * 前缀或通配符都属于额外字段，会被拒绝。`limit` 与端口硬上限一致。
 */
export const observationFailureSourceSchema = z.strictObject({
  connector_id: externalIdentifierSchema,
  scope_kind: z.enum(OBSERVATION_SCOPE_KINDS),
  scope_id: externalIdentifierSchema,
  limit: z.number().int().min(1).max(INBOUND_FAILURE_BULK_RECOVERY_LIMIT),
});

/** R6 一次性只读窗口的硬上限；与授权清单一致。 */
export const EMAIL_READ_MAX_MESSAGES = 20;

export const readEmailWindowInputSchema = z.strictObject({
  account_id: externalIdentifierSchema.refine(
    (value) => !value.includes("@"),
    "invalid_account_id",
  ),
  expected_subject: z
    .string()
    .min(3)
    .max(320)
    .refine(
      (value) => /^[^\s@]+@[^\s@]+$/u.test(value.trim()),
      "invalid_subject",
    ),
  after_epoch_seconds: z.number().int().positive(),
  before_epoch_seconds: z.number().int().positive(),
  max_messages: z.number().int().min(1).max(EMAIL_READ_MAX_MESSAGES),
  label_ids: z.array(z.string().min(1).max(64)).length(1),
});

export const triageInboxInputSchema = z.strictObject({
  inbox_item_id: inboxItemIdSchema,
  expected_revision: revisionSchema,
});

/** 已配对设备确认来源候选时，同时绑定原收集项与该事务。 */
export const mobileInboxCommitmentConfirmInputSchema = z.strictObject({
  inbox_item_id: inboxItemIdSchema,
  commitment_id: commitmentIdSchema,
  expected_revision: revisionSchema,
});

export const inboxMutationInputSchema = z.strictObject({
  inbox_item_id: inboxItemIdSchema,
  expected_revision: revisionSchema,
});

export const commitmentRefInputSchema = z.strictObject({
  commitment_id: commitmentIdSchema,
  expected_revision: revisionSchema,
});

const commitmentProposalLineSchema = z
  .string()
  .trim()
  .min(1)
  .max(500)
  .refine(
    (value) => !/[\r\n]/u.test(value),
    "invalid_commitment_proposal_line",
  );

export const proposeInferredCommitmentForDeviceInputSchema = z
  .strictObject({
    request_id: requestIdSchema,
    source_id: externalIdentifierSchema,
    title: commitmentProposalLineSchema,
    kind: z.enum(COMMITMENT_KINDS),
    due_at: instantSchema.optional(),
    due_timezone: z.string().trim().min(1).max(64).optional(),
    next_action_text: commitmentProposalLineSchema.optional(),
    project_name: commitmentProposalLineSchema.optional(),
    waiting_for_text: commitmentProposalLineSchema.optional(),
  })
  .refine(
    (value) => value.due_at === undefined || value.due_timezone !== undefined,
    {
      message: "due_at_requires_timezone",
      path: ["due_timezone"],
    },
  )
  .refine(
    (value) => value.due_at !== undefined || value.due_timezone === undefined,
    {
      message: "due_timezone_requires_due_at",
      path: ["due_timezone"],
    },
  );

export const startCommitmentInputSchema = z.strictObject({
  commitment_id: commitmentIdSchema,
  expected_revision: revisionSchema,
  explicit_start: z.boolean().default(false),
});

export const updateCommitmentInputSchema = z
  .strictObject({
    commitment_id: commitmentIdSchema,
    expected_revision: revisionSchema,
    title: z.string().min(1).max(500).optional(),
    kind: z.enum(COMMITMENT_KINDS).optional(),
    due_at: instantSchema.optional(),
    due_timezone: z.string().min(1).max(64).optional(),
    clear_due: z.boolean().optional(),
    next_action_text: z.string().min(1).max(500).optional(),
    waiting_for_text: z.string().min(1).max(500).optional(),
  })
  .refine(
    (value) => !(value.due_at !== undefined && value.due_timezone === undefined),
    { message: "due_at_requires_timezone", path: ["due_timezone"] },
  )
  .refine(
    (value) => !(value.clear_due === true && (value.due_at !== undefined || value.due_timezone !== undefined)),
    { message: "clear_due_conflicts_with_due", path: ["clear_due"] },
  );

export const waitCommitmentInputSchema = z.strictObject({
  commitment_id: commitmentIdSchema,
  expected_revision: revisionSchema,
  waiting_for_text: z.string().min(1).max(500).optional(),
});

export const completeCommitmentInputSchema = z.strictObject({
  commitment_id: commitmentIdSchema,
  expected_revision: revisionSchema,
});

export const proposeFactInputSchema = z
  .strictObject({
    fact_id: factIdSchema.optional(),
    kind: z.enum(FACT_KINDS),
    value: z.string().min(1),
    source_trust: z.enum(["inferred", "external_untrusted"]),
    source_revision: revisionSchema,
    generation: revisionSchema,
    source: sourceInputSchema,
    account_id: externalIdentifierSchema.optional(),
    scope: z
      .strictObject({
        scope_id: externalIdentifierSchema,
        scope_kind: z.enum(["personal", "account", "project"]),
      })
      .optional(),
    expires_at: instantSchema.optional(),
  })
  .refine(
    (value) =>
      value.source_trust !== "inferred" ||
      value.source.source_kind === "model_inferred" ||
      value.source.source_kind === "system",
    { message: "inferred_source_kind_mismatch", path: ["source", "source_kind"] },
  )
  .refine(
    (value) =>
      value.source_trust !== "external_untrusted" ||
      value.source.source_kind === "email" ||
      value.source.source_kind === "course" ||
      value.source.source_kind === "message" ||
      value.source.source_kind === "social",
    { message: "external_source_kind_mismatch", path: ["source", "source_kind"] },
  );

export const proposeInferredFactForDeviceInputSchema = z.strictObject({
  fact_id: factIdSchema,
  kind: z.enum(FACT_KINDS),
  value: z.string().min(1).max(4_000),
  source_id: externalIdentifierSchema,
});

export const confirmFactInputSchema = z.strictObject({
  fact_id: factIdSchema,
  expected_revision: revisionSchema,
});

export const rejectFactInputSchema = z.strictObject({
  fact_id: factIdSchema,
  expected_revision: revisionSchema,
});

export const correctFactInputSchema = z.strictObject({
  fact_id: factIdSchema,
  expected_revision: revisionSchema,
  expected_generation: revisionSchema,
  value: z.string().min(1),
});

export const forgetInputSchema = z.strictObject({
  target_kind: z.enum(TOMBSTONE_TARGET_KINDS),
  target_id: z.string().min(1).max(256),
  expected_revision: revisionSchema,
  expected_generation: revisionSchema.optional(),
  mode: z.enum(TOMBSTONE_MODES),
});

export const searchInputSchema = z.strictObject({
  query: z.string().min(1).max(200),
});

const lanePurposeSchema = z.enum([
  "capture",
  "triage",
  "semantic_summary",
  "commitment_tracking",
  "context_use",
  "diagnostics",
]);

export const laneInputSchema = z.strictObject({
  request_id: requestIdSchema,
  lane: z.enum(["public", "private"]),
  origin: z.enum(REQUEST_ORIGINS),
  purpose: lanePurposeSchema,
  input: z.string().min(1).max(32_000),
  images: mobileAgentImagesSchema.optional(),
  session_id: externalIdentifierSchema.optional(),
});

export const mobileAgentHandoffRefSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("commitment_candidate"),
    object_id: commitmentIdSchema,
    revision: revisionSchema,
  }),
  z.strictObject({
    kind: z.literal("email_draft"),
    object_id: entityIdSchema("draft"),
    revision: revisionSchema,
  }),
  z.strictObject({
    kind: z.literal("action_preview"),
    ledger: z.enum(MOBILE_PENDING_LEDGERS),
    object_id: externalIdentifierSchema,
    revision: revisionSchema,
  }),
]);

/**
 * 手机首批不支持客户端指定 lane、origin、用途或会话。
 * 宿主固定为 paired_device + private + semantic_summary。
 */
export const mobileAgentRequestInputSchema = z.strictObject({
  request_id: requestIdSchema,
  parent_request_id: requestIdSchema.optional(),
  branch_from_request_id: requestIdSchema.optional(),
  reuse_attachments_from: requestIdSchema.optional(),
  model_config_revision: z.string().regex(/^[a-f0-9]{32}$/u).optional(),
  model_id: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/u).optional(),
  thinking_level: z.enum(MOBILE_AGENT_THINKING_LEVELS).optional(),
  input: z
    .string()
    .min(1)
    .max(MOBILE_AGENT_REQUEST_MAX_CHARS)
    .refine((value) => value.trim().length > 0, "blank_input"),
  images: mobileAgentImagesSchema.optional(),
  files: mobileAgentFilesSchema.optional(),
  upload_ids: z.array(z.uuid()).max(MOBILE_AGENT_MAX_FILES).optional(),
  image_upload_ids: z.array(z.uuid()).max(MOBILE_AGENT_MAX_IMAGES).optional(),
  handoff: mobileAgentHandoffRefSchema.optional(),
}).superRefine((value, context) => {
  if (value.reuse_attachments_from !== undefined &&
      (value.images?.length || value.files?.length || value.upload_ids?.length || value.image_upload_ids?.length)) {
    context.addIssue({ code: "custom", path: ["reuse_attachments_from"], message: "cannot_mix_reused_and_new_attachments" });
  }
  if (value.branch_from_request_id !== undefined &&
      value.reuse_attachments_from !== undefined &&
      value.branch_from_request_id !== value.reuse_attachments_from) {
    context.addIssue({
      code: "custom",
      path: ["reuse_attachments_from"],
      message: "branch_retry_attachment_source_mismatch",
    });
  }
  if ((value.model_id === undefined) !== (value.thinking_level === undefined)) {
    context.addIssue({
      code: "custom",
      path: [value.model_id === undefined ? "model_id" : "thinking_level"],
      message: "model_and_thinking_level_required_together",
    });
  }
});

export const mobileAgentModelSettingsInputSchema = z.strictObject({
  model_id: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/u),
  thinking_level: z.enum(MOBILE_AGENT_THINKING_LEVELS),
  model_config_revision: z.string().regex(/^[a-f0-9]{32}$/u).optional(),
});

export const mobileUploadDraftOptionsSchema = z.strictObject({
  model_settings: mobileAgentModelSettingsInputSchema.optional(),
  handoff: mobileAgentHandoffRefSchema.optional(),
});

export const mobileAgentSupplementInputSchema = z.strictObject({
  supplement_id: z.uuid().optional(),
  text: z
    .string()
    .min(1)
    .max(MOBILE_AGENT_REQUEST_MAX_CHARS)
    .refine((value) => value.trim().length > 0, "blank_input"),
});

export const mobileAgentStopInputSchema = z.strictObject({});

/** 手机从原请求遗忘整个 WorkItem；不接受客户端自报内部工作项标识。 */
export const mobileAgentForgetInputSchema = z.strictObject({
  request_id: requestIdSchema,
});

const projectionIdSchema = entityIdSchema("projection");

const projectionFieldPolicySchema = z.strictObject({
  field: z.enum(PROJECTION_FIELDS),
  max_chars: z.number().int().min(1).max(2_000),
});

export const projectionPrepareInputSchema = z
  .strictObject({
    source_commitment_id: commitmentIdSchema,
    field_policy: z.array(projectionFieldPolicySchema).min(1).max(PROJECTION_FIELDS.length),
    target_provider_id: externalIdentifierSchema,
    expires_in_ms: z.number().int().min(60_000).max(86_400_000),
  })
  .refine(
    (value) =>
      new Set(value.field_policy.map((entry) => entry.field)).size ===
      value.field_policy.length,
    { message: "projection_field_duplicated", path: ["field_policy"] },
  );

export const projectionRefInputSchema = z.strictObject({
  projection_id: projectionIdSchema,
  expected_revision: revisionSchema,
});

export const projectionStatusInputSchema = z.strictObject({
  projection_id: projectionIdSchema,
});

export const projectionConsumeInputSchema = z.strictObject({
  projection_id: projectionIdSchema,
  expected_revision: revisionSchema,
  target_provider_id: externalIdentifierSchema,
});

export const laneSteerInputSchema = z.strictObject({
  request_id: requestIdSchema,
  text: z.string().min(1).max(8_000),
});

export const laneAbortInputSchema = z.strictObject({
  request_id: requestIdSchema,
});

export const laneStatusInputSchema = z.strictObject({
  request_id: requestIdSchema,
});

const planIdSchema = entityIdSchema("plan");
const draftIdSchema = entityIdSchema("draft");
const operationIdSchema = entityIdSchema("operation");
const approvalIdSchema = entityIdSchema("approval");
const deliveryIdSchema = entityIdSchema("delivery");

const syntheticAccountIdSchema = z
  .string()
  .min(SYNTHETIC_ACCOUNT_PREFIX.length + 1)
  .max(128)
  .refine(
    (value) =>
      value.startsWith(SYNTHETIC_ACCOUNT_PREFIX) &&
      /^[a-z0-9_-]+$/u.test(value.slice(SYNTHETIC_ACCOUNT_PREFIX.length)),
    "invalid_synthetic_account_id",
  );

const emailAddressSchema = z
  .string()
  .min(3)
  .max(MAX_EMAIL_ADDRESS_CHARS)
  .refine((value) => !/[\u0000-\u0020\u007f]/u.test(value), "invalid_email_address");

const attachmentInputSchema = z.strictObject({
  file_name: z.string().min(1).max(MAX_ATTACHMENT_FILE_NAME_CHARS),
  content_type: z.string().min(3).max(MAX_ATTACHMENT_CONTENT_TYPE_CHARS),
  content: z.string().min(1).max(MAX_ATTACHMENT_CONTENT_CHARS),
  content_encoding: z.enum(ATTACHMENT_CONTENT_ENCODINGS).optional(),
});

/** 草稿与最终计划共享同一组字段；草稿阶段不包含期限或策略，事务绑定可选。 */
const emailDraftContentShape = {
  to: z.array(emailAddressSchema).max(MAX_EMAIL_RECIPIENTS),
  cc: z.array(emailAddressSchema).max(MAX_EMAIL_RECIPIENTS).optional(),
  bcc: z.array(emailAddressSchema).max(MAX_EMAIL_RECIPIENTS).optional(),
  subject: z.string().min(1).max(MAX_EMAIL_SUBJECT_CHARS),
  body: z.string().min(1).max(1_000_000),
  thread_id: z.string().min(1).max(MAX_THREAD_ID_CHARS).optional(),
  in_reply_to: z.string().min(1).max(MAX_THREAD_ID_CHARS).optional(),
  visibility: z.enum(EMAIL_VISIBILITIES),
  attachments: z.array(attachmentInputSchema).max(MAX_EMAIL_ATTACHMENTS).optional(),
};

export const accountConnectSyntheticInputSchema = z.strictObject({
  account_id: syntheticAccountIdSchema,
  subject: z.string().min(1).max(MAX_EMAIL_ADDRESS_CHARS),
  connector_id: z.literal("fake-email"),
});

/**
 * 真实邮箱账户声明：由用户在本机确认“这是我的账户”，
 * 不获取 OAuth/Cookie，也不把密码写入账户记录。
 */
export const accountConnectDeclaredInputSchema = z.strictObject({
  account_id: externalIdentifierSchema.refine(
    (value) => !value.includes("@"),
    "invalid_account_id",
  ),
  subject: z.string().min(3).max(MAX_EMAIL_ADDRESS_CHARS),
  connector_id: z.string().min(1).max(128),
  confirmation: z.literal("CONFIRM_MY_ACCOUNT"),
});

export const accountRefInputSchema = z.strictObject({
  account_id: syntheticAccountIdSchema,
  expected_revision: revisionSchema,
});

const authStrategyIdSchema = z
  .string()
  .min(3)
  .max(64)
  .refine(
    (value) => /^[a-z][a-z0-9-]{2,63}$/u.test(value),
    "invalid_strategy_id",
  );

export const accountAuthBeginInputSchema = z.strictObject({
  account_id: externalIdentifierSchema,
  strategy_id: authStrategyIdSchema,
  purpose: z.enum(AUTH_SESSION_PURPOSES),
});

export const accountAuthCompleteInputSchema = z.strictObject({
  session_id: entityIdSchema("auth_session"),
  challenge_id: entityIdSchema("challenge"),
});

export const accountAuthSessionInputSchema = z.strictObject({
  session_id: entityIdSchema("auth_session"),
});

export const actionPrepareInputSchema = z
  .strictObject({
    account_id: syntheticAccountIdSchema,
    operation_id: operationIdSchema.optional(),
    commitment_id: commitmentIdSchema.optional(),
    expected_commitment_revision: revisionSchema.optional(),
    to: z.array(emailAddressSchema).max(MAX_EMAIL_RECIPIENTS),
    cc: z.array(emailAddressSchema).max(MAX_EMAIL_RECIPIENTS).optional(),
    bcc: z.array(emailAddressSchema).max(MAX_EMAIL_RECIPIENTS).optional(),
    subject: z.string().min(1).max(MAX_EMAIL_SUBJECT_CHARS),
    body: z.string().min(1).max(1_000_000),
    thread_id: z.string().min(1).max(MAX_THREAD_ID_CHARS).optional(),
    in_reply_to: z.string().min(1).max(MAX_THREAD_ID_CHARS).optional(),
    visibility: z.enum(EMAIL_VISIBILITIES),
    attachments: z.array(attachmentInputSchema).max(MAX_EMAIL_ATTACHMENTS).optional(),
    not_before: instantSchema.optional(),
    expires_in_ms: z.number().int().min(60_000).max(86_400_000),
    policy_version: revisionSchema.optional(),
  })
  .refine(
    (value) =>
      (value.commitment_id === undefined) ===
      (value.expected_commitment_revision === undefined),
    {
      message: "commitment_binding_incomplete",
      path: ["expected_commitment_revision"],
    },
  );

/** 本地草稿只接受合成账户；真实账户接入前不扩大该边界。 */
export const emailDraftPrepareInputSchema = z
  .strictObject({
    // 真实账户由宿主声明；合成路径仍使用 synthetic_ 前缀，但不再由 schema 强制。
    account_id: externalIdentifierSchema.refine(
      (value) => !value.includes("@"),
      "invalid_account_id",
    ),
    /** 可选：把草稿绑定到已确认的事务，保留来源可追溯。 */
    commitment_id: commitmentIdSchema.optional(),
    expected_commitment_revision: revisionSchema.optional(),
    ...emailDraftContentShape,
  })
  .refine(
    (value) =>
      (value.commitment_id === undefined) ===
      (value.expected_commitment_revision === undefined),
    {
      message: "commitment_binding_incomplete",
      path: ["expected_commitment_revision"],
    },
  );

/**
 * private Pi 从自然语言提出的本地邮件草稿。
 *
 * 账户、可见范围、事务绑定与线程目标由宿主管理。
 * 附件只允许引用当前请求中的材料，字节由宿主解析。
 */
export const privateEmailRequestAttachmentSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("image"), index: z.number().int().positive() }),
  z.strictObject({
    kind: z.enum(["file", "output"]), index: z.number().int().positive(),
    name: z.string().min(1).max(MAX_ATTACHMENT_FILE_NAME_CHARS),
  }),
]);
export type PrivateEmailRequestAttachment = z.output<typeof privateEmailRequestAttachmentSchema>;
const requestAttachmentsSchema = z.array(privateEmailRequestAttachmentSchema).min(1).max(MAX_EMAIL_ATTACHMENTS)
  .refine((items) => new Set(items.map(({ kind, index }) => `${kind}:${index}`)).size === items.length,
    "duplicate_request_attachment_index")
  .optional();

export const privateEmailDraftProposalInputSchema = z.strictObject({
  to: emailDraftContentShape.to,
  cc: emailDraftContentShape.cc,
  bcc: emailDraftContentShape.bcc,
  subject: emailDraftContentShape.subject,
  body: emailDraftContentShape.body,
  request_attachments: requestAttachmentsSchema,
});

/** private Pi 用可辨认文本定位一封既有本地草稿。 */
export const privateEmailDraftTargetInputSchema = z.strictObject({
  match_text: z.string().trim().min(1).max(500),
});

const sourceAttachmentChoice = {
  include_source_attachments: z.boolean().optional(),
  source_attachments: z.array(z.strictObject({
    index: z.number().int().positive(),
    name: z.string().min(1).max(MAX_ATTACHMENT_FILE_NAME_CHARS),
  })).min(1).max(MAX_EMAIL_ATTACHMENTS).refine(
    (files) => new Set(files.map(({ index }) => index)).size === files.length,
    "duplicate_source_attachment_index",
  ).optional(),
};

function oneSourceAttachmentChoice(input: {
  include_source_attachments?: boolean | undefined;
  source_attachments?: readonly unknown[] | undefined;
}): boolean {
  return input.include_source_attachments !== true || input.source_attachments === undefined;
}

/** private Pi 从一封本地已收集邮件准备回复；收件人与线程由宿主确定。 */
export const privateEmailReplyProposalInputSchema = z.strictObject({
  target: privateEmailDraftTargetInputSchema,
  body: z.string().min(1).max(1_000_000),
  audience: z.enum(["sender", "all"]).optional(),
  quote_source: z.boolean().optional(),
  ...sourceAttachmentChoice,
  request_attachments: requestAttachmentsSchema,
}).refine(oneSourceAttachmentChoice, { path: ["source_attachments"], message: "choose_all_or_selected_attachments" });

/** private Pi 把一封本地已收集邮件转给用户明确指定的新收件人。 */
export const privateEmailForwardProposalInputSchema = z.strictObject({
  target: privateEmailDraftTargetInputSchema,
  to: emailDraftContentShape.to,
  cc: emailDraftContentShape.cc,
  bcc: emailDraftContentShape.bcc,
  note: z.string().trim().min(1).max(100_000).optional(),
  ...sourceAttachmentChoice,
  request_attachments: requestAttachmentsSchema,
}).refine(oneSourceAttachmentChoice, { path: ["source_attachments"], message: "choose_all_or_selected_attachments" });

export const privateEmailActionInputSchema = z.union([
  privateEmailDraftProposalInputSchema,
  z.strictObject({ target: privateEmailDraftTargetInputSchema }),
]);

/**
 * private Pi 修改既有本地草稿的主题或正文。
 *
 * 收件人、线程、可见范围和附件沿用当前草稿，避免模型用局部修改覆盖
 * 用户没有要求改变的字段。
 */
export const privateEmailDraftManagementInputSchema = z.strictObject({
  operation: z.literal("revise"),
  target: privateEmailDraftTargetInputSchema,
  changes: z
    .strictObject({
      subject: z.string().min(1).max(MAX_EMAIL_SUBJECT_CHARS).optional(),
      body: z.string().min(1).max(1_000_000).optional(),
    })
    .refine(
      (value) => value.subject !== undefined || value.body !== undefined,
      {
        message: "email_draft_change_required",
        path: ["subject"],
      },
    ),
});

/**
 * 由草稿生成最终发送计划。
 *
 * 只接受草稿引用、版本和期限；收件人、主题、正文与附件字节全部来自草稿，
 * 避免“预览一份、批准另一份”。
 */
export const actionPrepareFromDraftInputSchema = z.strictObject({
  draft_id: draftIdSchema,
  expected_revision: revisionSchema,
  operation_id: operationIdSchema.optional(),
  not_before: instantSchema.optional(),
  expires_in_ms: z.number().int().min(60_000).max(86_400_000),
  policy_version: revisionSchema.optional(),
});

export const emailDraftReviseInputSchema = z.strictObject({
  draft_id: draftIdSchema,
  expected_revision: revisionSchema,
  ...emailDraftContentShape,
});

export const emailDraftRefInputSchema = z.strictObject({
  draft_id: draftIdSchema,
});

export const emailDraftDiscardInputSchema = z.strictObject({
  draft_id: draftIdSchema,
  expected_revision: revisionSchema,
});

export const actionRefInputSchema = z.strictObject({
  plan_id: planIdSchema,
  expected_revision: revisionSchema,
});

export const actionApproveInputSchema = z.strictObject({
  plan_id: planIdSchema,
  expected_revision: revisionSchema,
  nonce: z.string().min(8).max(128),
});

export const actionDispatchInputSchema = z.strictObject({
  plan_id: planIdSchema,
  expected_revision: revisionSchema,
  approval_id: approvalIdSchema,
  nonce: z.string().min(8).max(128),
});

export const actionStatusInputSchema = z.strictObject({
  plan_id: planIdSchema,
});

export const actionReconcileInputSchema = z.strictObject({
  plan_id: planIdSchema,
});

export const notificationRelayInputSchema = z.strictObject({
  limit: z.number().int().min(1).max(50).optional(),
});

export const deliveryRefInputSchema = z.strictObject({
  delivery_id: deliveryIdSchema,
});

/** 首切片只接受本地工作台接收人；外部/设备接收需要真实传输与授权。 */
export const deliveryAckInputSchema = z.strictObject({
  delivery_id: deliveryIdSchema,
  recipient: z.literal("local_workbench"),
});

const deviceIdSchema = entityIdSchema("device");
const automationIdSchema = entityIdSchema("automation");
const suggestionIdSchema = entityIdSchema("suggestion");

/** 本机合成工作台的解锁码；只用于本地会话，不是账户密码。 */
/** 工作台表单提交：CSRF 令牌 + 建议引用；不接受客户端自报状态。 */
export const workbenchSuggestionActionInputSchema = z
  .strictObject({
    csrf_token: z.string().min(16).max(256),
    action: z.enum(["accept", "snooze", "dismiss"]),
    suggestion_id: suggestionIdSchema,
    expected_revision: revisionSchema,
    until: instantSchema.optional(),
  })
  .refine(
    (value) => value.action !== "snooze" || value.until !== undefined,
    { message: "snooze_requires_until", path: ["until"] },
  );

/**
 * 工作台事实动作：纠正必须带新值，停止使用/遗忘不得夹带新值。
 * 客户端不能自报来源、用途、状态或 generation 走向。
 */
export const workbenchFactActionInputSchema = z
  .strictObject({
    csrf_token: z.string().min(16).max(256),
    action: z.enum(["correct", "stop_use", "forget"]),
    fact_id: factIdSchema,
    expected_revision: revisionSchema,
    expected_generation: revisionSchema.optional(),
    value: z.string().min(1).optional(),
  })
  .refine((value) => value.action !== "correct" || value.value !== undefined, {
    message: "correct_requires_value",
    path: ["value"],
  })
  .refine((value) => value.action === "correct" || value.value === undefined, {
    message: "value_only_for_correct",
    path: ["value"],
  });

export const workbenchUnlockInputSchema = z.strictObject({
  code: z.string().min(4).max(256),
});

export const workbenchInboxDetailInputSchema = z.strictObject({
  inbox_item_id: inboxItemIdSchema,
});

export const workbenchActionInputSchema = z.strictObject({
  plan_id: planIdSchema,
});

export const workbenchDeepLinkInputSchema = z.strictObject({
  link_ref: externalIdentifierSchema,
});

export const workbenchLedgerLinkInputSchema = z.strictObject({
  ledger: z.enum(ACTION_LEDGER_KINDS),
  link_ref: externalIdentifierSchema,
});

/** 统一批准上下文只读查询：真实台账类型与主键，不接受 safe_ref 代查。 */
export const workbenchApprovalContextInputSchema = z.strictObject({
  ledger: z.enum(ACTION_LEDGER_KINDS),
  record_id: externalIdentifierSchema,
});

/** 目标前置检查只读查询：与批准上下文同形，不使用 safe_ref 或跨台账猜测。 */
export const workbenchTargetPrecheckInputSchema = z.strictObject({
  ledger: z.enum(ACTION_LEDGER_KINDS),
  record_id: externalIdentifierSchema,
});

/** 最终预览只读查询：仍按真实台账与主键定位，不接受 safe_ref 或跨台账回退。 */
export const workbenchFinalPreviewInputSchema = z.strictObject({
  ledger: z.enum(ACTION_LEDGER_KINDS),
  record_id: externalIdentifierSchema,
});

/**
 * NEXT-06 本机回顾：显式周期、时间窗、来源与用途。
 *
 * 时间窗必须是规范 ISO instant 的半开区间；每日最多 48 小时、每周最多 8 天。
 * 来源不得重复，至少选择一个；limit 只影响条目，不影响计数。
 */
export const localReviewActionTypesSchema = z.array(z.enum(LOCAL_REVIEW_ACTION_TYPES))
  .min(1)
  .max(LOCAL_REVIEW_ACTION_TYPES.length)
  .refine((types) => new Set(types).size === types.length, "duplicate_review_action_type");

export const workbenchReviewInputSchema = z
  .strictObject({
    period: z.enum(LOCAL_REVIEW_PERIODS),
    window: z.strictObject({
      start_at: instantSchema,
      end_at: instantSchema,
    }),
    sources: z
      .array(z.enum(LOCAL_REVIEW_SOURCES))
      .min(1)
      .max(LOCAL_REVIEW_SOURCES.length),
    purpose: z.enum(LOCAL_REVIEW_PURPOSES),
    action_types: localReviewActionTypesSchema.optional(),
    limit_per_source: z
      .number()
      .int()
      .min(1)
      .max(LOCAL_REVIEW_MAX_LIMIT)
      .optional(),
  })
  .refine(
    (value) => new Set(value.sources).size === value.sources.length,
    { message: "duplicate_review_source", path: ["sources"] },
  )
  .refine((value) => value.action_types === undefined || value.sources.includes("actions"),
    { message: "review_action_types_require_actions_source", path: ["action_types"] })
  .refine(
    (value) =>
      Date.parse(value.window.end_at) > Date.parse(value.window.start_at),
    { message: "invalid_review_window", path: ["window", "end_at"] },
  )
  .refine(
    (value) =>
      Date.parse(value.window.end_at) - Date.parse(value.window.start_at) <=
      MAX_LOCAL_REVIEW_SPAN_MS[value.period],
    { message: "review_window_too_wide", path: ["window"] },
  );

export const deviceRegisterInputSchema = z.strictObject({
  label: z.string().min(1).max(64),
});

const pairingIdSchema = entityIdSchema("pairing");
const challengeIdSchema = entityIdSchema("challenge");

/** 本机已解锁工作台发起配对；配对码明文只返回一次。 */
export const devicePairingBeginInputSchema = z.strictObject({
  label: z.string().min(1).max(64),
});

export const devicePairingCompleteInputSchema = z.strictObject({
  pairing_id: pairingIdSchema,
  code: z
    .string()
    .min(4)
    .max(128)
    .refine((value) => !/[\u0000-\u001f\u007f]/u.test(value), "invalid_pairing_code"),
  node_id: externalIdentifierSchema,
});

export const deviceApprovalChallengeInputSchema = z.strictObject({
  plan_id: planIdSchema,
});

/** 合成 assertion 形状；真实 WebAuthn 响应在独立批次替换。 */
export const deviceApproveInputSchema = z.strictObject({
  challenge_id: challengeIdSchema,
  expected_revision: revisionSchema,
  credential_id: externalIdentifierSchema,
  origin: externalIdentifierSchema,
  node_id: externalIdentifierSchema,
  user_verification: z.boolean(),
  assertion_id: externalIdentifierSchema,
  signature: z.string().min(1).max(512),
});

export const deviceActionPageInputSchema = z.strictObject({
  plan_id: planIdSchema,
});

/** 退回只记录固定原因；计划作废、开放挑战失效，不产生远端效果。 */
export const deviceReturnForRevisionInputSchema = z.strictObject({
  plan_id: planIdSchema,
  expected_revision: revisionSchema,
  reason: z.enum(MOBILE_RETURN_REASONS),
});

/**
 * NEXT-01 切片 5：手机草稿读取与文本修订。
 *
 * 修订只接受主题与正文；收件人、目标、可见性与附件字节必须沿用台账中的
 * 当前修订，避免手机端以不完整载荷覆盖既有草稿。
 */
export const deviceDraftInputSchema = z.strictObject({
  draft_id: draftIdSchema,
});

export const deviceDraftReviseInputSchema = z.strictObject({
  draft_id: draftIdSchema,
  expected_revision: revisionSchema,
  subject: z.string().min(1).max(MAX_EMAIL_SUBJECT_CHARS),
  body: z.string().min(1).max(1_000_000),
});

/**
 * NEXT-04 切片 2：手机端把既有草稿绑定到已确认事务。
 *
 * 只接受草稿与事务引用；绑定版本必须由客户端显式提交并与台账一致，
 * 服务端不接受“绑定最新版本”的隐式升级。绑定不可解绑、不可改绑。
 */
export const deviceDraftBindInputSchema = z.strictObject({
  draft_id: draftIdSchema,
  expected_revision: revisionSchema,
  commitment_id: commitmentIdSchema,
  expected_commitment_revision: revisionSchema,
});

/** 设备执行已批准计划：nonce 由 host 从计划取用，不要求客户端持有秘密。 */
export const deviceDispatchApprovedInputSchema = z.strictObject({
  plan_id: planIdSchema,
  expected_revision: revisionSchema,
  approval_id: approvalIdSchema,
});

/**
 * NEXT-03：social 计划没有独立 approval_id，设备只提交计划与修订；
 * 批准人、nonce 与载荷摘要仍由 host 在台账内复查。
 */
export const deviceSocialDispatchInputSchema = z.strictObject({
  plan_id: planIdSchema,
  expected_revision: revisionSchema,
});

/**
 * NEXT-11 切片 3：消息计划复用 `plan_` 命名空间，但挑战与派发单独定义，
 * 避免邮件 `approval_id` 字段被误用；批准与派发仍是两次独立请求。
 */
export const deviceMessageChallengeInputSchema = z.strictObject({
  plan_id: planIdSchema,
});

export const deviceMessageDispatchInputSchema = z.strictObject({
  plan_id: planIdSchema,
  expected_revision: revisionSchema,
});

/**
 * NEXT-03：课程提交计划使用 `submit_plan_` 命名空间，不能复用地邮件
 * `plan_` schema；挑战与派发都只接受计划引用与修订。
 */
export const deviceCourseSubmissionChallengeInputSchema = z.strictObject({
  plan_id: entityIdSchema("submit_plan"),
});

export const deviceCourseSubmissionDispatchInputSchema = z.strictObject({
  plan_id: entityIdSchema("submit_plan"),
  expected_revision: revisionSchema,
});

export const deviceWebAuthnRegistrationBeginInputSchema = z.strictObject({
  device_id: deviceIdSchema,
});

/** 注册响应只接受 WebAuthn 标准字段；CBOR/密码学校验在适配器内完成。 */
export const deviceWebAuthnRegistrationCompleteInputSchema = z.strictObject({
  challenge_id: challengeIdSchema,
  credential_id: z.string().min(1).max(1_500),
  client_data_json: z.string().min(1).max(8_192),
  attestation_object: z.string().min(1).max(200_000),
});

export const deviceWebAuthnApproveInputSchema = z.strictObject({
  challenge_id: challengeIdSchema,
  expected_revision: revisionSchema,
  credential_id: z.string().min(1).max(1_500),
  client_data_json: z.string().min(1).max(8_192),
  authenticator_data: z.string().min(1).max(16_384),
  signature: z.string().min(1).max(1_024),
});

export const deviceWebAuthnLoginBeginInputSchema = z.strictObject({
  device_id: deviceIdSchema,
});

export const deviceWebAuthnLoginCompleteInputSchema = z.strictObject({
  challenge_id: challengeIdSchema,
  credential_id: z.string().min(1).max(1_500),
  client_data_json: z.string().min(1).max(8_192),
  authenticator_data: z.string().min(1).max(16_384),
  signature: z.string().min(1).max(1_024),
});

/** 附件下载必须显式确认；确认只针对本次附件字节，不扩大其他权限。 */
export const deviceAttachmentInputSchema = z.strictObject({
  plan_id: planIdSchema,
  attachment_id: entityIdSchema("attachment"),
  confirm: z.boolean(),
});

export const deviceRefInputSchema = z.strictObject({
  device_id: deviceIdSchema,
  expected_revision: revisionSchema,
});

const quietHoursSpecSchema = z.strictObject({
  start_minute: z.number().int().min(0).max(1_439),
  end_minute: z.number().int().min(0).max(1_439),
  time_zone: z.string().min(1).max(64),
});

/** NEXT-06 切片 2：策略级回顾选择；与手动回顾请求共享枚举边界。 */
const localReviewPolicyConfigSchema = z
  .strictObject({
    period: z.enum(LOCAL_REVIEW_PERIODS),
    sources: z
      .array(z.enum(LOCAL_REVIEW_SOURCES))
      .min(1)
      .max(LOCAL_REVIEW_SOURCES.length),
    purpose: z.enum(LOCAL_REVIEW_PURPOSES),
    limit_per_source: z.number().int().min(1).max(LOCAL_REVIEW_MAX_LIMIT),
  })
  .refine(
    (value) => new Set(value.sources).size === value.sources.length,
    { message: "duplicate_review_source", path: ["sources"] },
  );

/** 与 domain/scheduler 的 assertSchedulerProfile 共同校验；这里先约束数值范围。 */
export const automationScheduleSchema = z.strictObject({
  cadence_ms: z.number().int().min(1_000).max(2_592_000_000),
  lookahead_ms: z.number().int().min(0),
  waiting_follow_up_ms: z.number().int().min(0),
  misfire_grace_ms: z.number().int().min(0),
  daily_suggestion_budget: z.number().int().min(1).max(100),
  quiet_hours: quietHoursSpecSchema.optional(),
  notification: z
    .strictObject({
      mode: z.enum(["immediate", "digest", "off"]),
      time_zone: z.string().min(1).max(64).optional(),
    })
    .optional(),
  local_review: localReviewPolicyConfigSchema.optional(),
});

export const automationRegisterInputSchema = z.strictObject({
  template_id: externalIdentifierSchema,
  account_ids: z.array(externalIdentifierSchema).max(20),
  schedule: automationScheduleSchema.optional(),
});

export const automationRefInputSchema = z.strictObject({
  policy_id: automationIdSchema,
  expected_revision: revisionSchema,
});

/** R10：建议只允许稍后/忽略；不接受客户端自报建议内容或状态。 */
export const suggestionRefInputSchema = z.strictObject({
  suggestion_id: suggestionIdSchema,
  expected_revision: revisionSchema,
});

export const snoozeSuggestionInputSchema = z.strictObject({
  suggestion_id: suggestionIdSchema,
  expected_revision: revisionSchema,
  until: instantSchema,
});

const feishuTargetInputSchema = z.strictObject({
  kind: z.enum(FEISHU_TARGET_KINDS),
  id: externalIdentifierSchema,
  expected_revision: revisionSchema.optional(),
});

export const feishuInboundInputSchema = z
  .strictObject({
    message_id: externalIdentifierSchema,
    kind: z.enum(FEISHU_MESSAGE_KINDS),
    command: z.enum(FEISHU_COMMANDS).optional(),
    target: feishuTargetInputSchema.optional(),
    text: z.string().max(8_000).optional(),
    button_action: z.enum(FEISHU_CARD_ACTIONS).optional(),
  })
  .refine(
    (value) =>
      value.kind !== "command" ||
      (value.command !== undefined && value.target !== undefined),
    { message: "command_requires_target", path: ["target"] },
  )
  .refine(
    (value) => value.kind !== "text" || value.text !== undefined,
    { message: "text_required", path: ["text"] },
  )
  .refine(
    (value) =>
      value.kind !== "card_action" ||
      (value.button_action !== undefined && value.target !== undefined),
    { message: "card_action_requires_target", path: ["button_action"] },
  );

export const feishuMessageRefInputSchema = z.strictObject({
  message_id: externalIdentifierSchema,
});

export const feishuEventRefInputSchema = z.strictObject({
  event_id: externalIdentifierSchema,
});

export const feishuDeepLinkInputSchema = z.strictObject({
  link_ref: externalIdentifierSchema,
});

/** 真实账户标识只用于本地关联；不接受邮箱地址或控制字符。 */
export const accountIdSchema = z
  .string()
  .min(1)
  .max(256)
  .refine(
    (value) =>
      !value.includes("@") && !/[\u0000-\u001f\u007f]/u.test(value),
    "invalid_account_id",
  );

const connectorIdSchema = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[a-z][a-z0-9-]*$/u, "invalid_connector_id");

const connectorHostSchema = z
  .string()
  .min(1)
  .max(253)
  .refine(
    (value) =>
      /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/u.test(
        value,
      ),
    "invalid_host",
  );

export const connectorManifestSchema = z
  .strictObject({
    connector_id: connectorIdSchema,
    service: z.enum(CONNECTOR_SERVICES),
    display_name: z.string().min(1).max(128),
    auth_kind: z.enum(CONNECTOR_AUTH_KINDS),
    capabilities: z.array(z.enum(CONNECTOR_CAPABILITIES)).min(1).max(8),
    allowed_hosts: z.array(connectorHostSchema).min(1).max(8),
    receipt_query: z.boolean(),
    max_read_items: z.number().int().min(1).max(500).optional(),
  })
  .superRefine((value, ctx) => {
    if (new Set(value.capabilities).size !== value.capabilities.length) {
      ctx.addIssue({
        code: "custom",
        message: "duplicate_capability",
        path: ["capabilities"],
      });
    }
    if (new Set(value.allowed_hosts).size !== value.allowed_hosts.length) {
      ctx.addIssue({
        code: "custom",
        message: "duplicate_host",
        path: ["allowed_hosts"],
      });
    }
    for (const capability of value.capabilities) {
      if (capabilityService(capability) !== value.service) {
        ctx.addIssue({
          code: "custom",
          message: "capability_service_mismatch",
          path: ["capabilities"],
        });
        break;
      }
    }
  });

export const credentialIdSchema = entityIdSchema("credential");
export const credentialKindSchema = z.enum(CREDENTIAL_KINDS);
export const credentialPurposeSchema = z.enum(CREDENTIAL_PURPOSES);

export const credentialPutInputSchema = z.strictObject({
  account_id: accountIdSchema,
  connector_id: connectorIdSchema,
  kind: credentialKindSchema,
  secret: z
    .string()
    .min(1)
    .max(8192)
    .refine((value) => !/[\u0000-\u001f\u007f]/u.test(value), "invalid_secret"),
  scopes: z.array(z.string().min(1).max(128)).max(32).optional(),
  expires_at: instantSchema.optional(),
});

export const credentialRefInputSchema = z.strictObject({
  credential_id: credentialIdSchema,
});

/** 非邮件账户：service 由注册表决定，调用方只提供连接器实例与主体标识。 */
export const connectorAccountConnectInputSchema = z.strictObject({
  account_id: accountIdSchema,
  connector_id: connectorIdSchema,
  subject: z
    .string()
    .min(1)
    .max(256)
    .refine((value) => !/[\u0000-\u001f\u007f]/u.test(value), "invalid_subject"),
});

/** 非邮件账户的暂停/恢复/过期/撤销引用。 */
export const connectorAccountRefInputSchema = z.strictObject({
  account_id: accountIdSchema,
  expected_revision: revisionSchema,
});

function safeIssueFields(error: z.ZodError): readonly string[] {
  const fields = new Set<string>();
  for (const issue of error.issues) {
    const path = issue.path.map(String).join(".");
    if (path.length > 0) {
      fields.add(path);
    }
    if (fields.size >= 10) {
      break;
    }
  }
  return [...fields];
}

export function parseInput<Output>(schema: z.ZodType<Output>, input: unknown): Output {
  const result = schema.safeParse(input);
  if (!result.success) {
    throw new AppError(
      "invalid_request",
      "请求不符合契约",
      "none",
      safeIssueFields(result.error),
    );
  }
  return result.data;
}
