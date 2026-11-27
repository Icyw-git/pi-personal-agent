/**
 * S1 首轮任务（§9.3 声明式扩展）：A 级声明式字段映射的离线契约。
 *
 * 设计约束（§8 等级表 A 级）：
 * - 只允许有限 schema 的解析映射与只读组合；
 * - 不允许 JS、模板执行、shell、路径表达式或隐式网络；
 * - host 解释器只暴露已批准窄语义，映射不能新增能力或真实轮询账户。
 *
 * 本切片只把合成课程通知的字段归一成“候选截止草稿”：不创建 Commitment、
 * 不写业务表、不调用连接器、不访问网络、不读取真实邮件正文。
 */

import { z } from "zod";
import {
  resourceDigestSchema,
  resourceIdentifierSchema,
} from "./resources.js";

export const COURSE_MAPPING_CHECKLIST = "synthetic-course-notice-v1";
export const COURSE_MAPPING_CHECK_IDS = [
  "expected_fields",
  "required_fields",
  "valid_deadline",
  "equivalent_deadline_deduplication",
  "source_binding",
  "instruction_as_text",
  "input_bounds",
] as const;

export const courseMappingCheckReportSchema = z.strictObject({
  mapping_id: z.string().min(1).max(64),
  mapping_digest: resourceDigestSchema,
  checklist: z.literal(COURSE_MAPPING_CHECKLIST),
  status: z.enum(["passed", "failed"]),
  checks: z.array(z.strictObject({ id: z.enum(COURSE_MAPPING_CHECK_IDS), passed: z.boolean() }))
    .length(COURSE_MAPPING_CHECK_IDS.length)
    .refine((checks) => checks.every(({ id }, index) => id === COURSE_MAPPING_CHECK_IDS[index]), "invalid_check_order"),
});
export type CourseMappingCheckReport = z.infer<typeof courseMappingCheckReportSchema>;

const CONTROL_CHARACTER_PATTERN = /[\u0000-\u001f\u007f]/u;
const MAPPING_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/u;

function safeText(max: number): z.ZodString {
  return z
    .string()
    .min(1)
    .max(max)
    .refine(
      (value) => !CONTROL_CHARACTER_PATTERN.test(value),
      "invalid_text",
    );
}

/** 允许的来源字段；固定白名单，不接受任意键名。 */
export const DECLARATIVE_SOURCE_FIELDS = [
  "course_name",
  "assignment_title",
  "due_at",
  "course_code",
] as const;
export type DeclarativeSourceField =
  (typeof DECLARATIVE_SOURCE_FIELDS)[number];

/** 允许的目标字段；与来源字段分开，避免透传未声明字段。 */
export const DECLARATIVE_TARGET_FIELDS = [
  "title",
  "course_id",
  "due_at",
] as const;
export type DeclarativeTargetField =
  (typeof DECLARATIVE_TARGET_FIELDS)[number];

/**
 * 允许的变换：只做字符串归一与时间解析，不执行任意表达式。
 * `iso_date` 只接受带时区偏移或 `Z` 的 ISO 8601；缺失偏移即视为时区错误。
 */
export const DECLARATIVE_TRANSFORMS = [
  "identity",
  "trim",
  "iso_date",
] as const;
export type DeclarativeTransform = (typeof DECLARATIVE_TRANSFORMS)[number];

export const DECLARATIVE_MAX_MAPPINGS = 32;
export const DECLARATIVE_MAX_FIELDS = 8;
/**
 * 每个映射的去重缓存上限（AUDIT-44）。
 *
 * 缓存只用于识别重复草稿；满额后新草稿不再进入缓存，但**不淘汰**旧摘要——
 * 淘汰会让已识别的重复草稿再次被接受。
 */
export const DECLARATIVE_MAX_DRAFT_CACHE = 256;

const fieldMappingSchema = z.strictObject({
  target: z.enum(DECLARATIVE_TARGET_FIELDS),
  source: z.enum(DECLARATIVE_SOURCE_FIELDS),
  transform: z.enum(DECLARATIVE_TRANSFORMS),
});

export const declarativeMappingSchema = z
  .strictObject({
    mapping_id: z.string().regex(MAPPING_ID_PATTERN, "invalid_mapping_id"),
    /** 只允许合成来源；真实轮询账户必须另批点名。 */
    channel: z.literal("synthetic"),
    model_egress: z.literal("none"),
    /** 来源标识只作内部引用，不承载账户或邮箱。 */
    source_ref: resourceIdentifierSchema,
    source_digest: resourceDigestSchema,
    fields: z.array(fieldMappingSchema).min(1).max(DECLARATIVE_MAX_FIELDS),
    synthetic: z.literal(true),
  })
  .refine(
    (mapping) =>
      new Set(mapping.fields.map((field) => field.target)).size ===
      mapping.fields.length,
    "duplicate_target",
  )
  /**
   * 三个目标字段必须全部覆盖：草稿要求三者齐全，缺任一项的映射永远无法
   * 产出草稿，登记时应直接拒绝，而不是让每次 apply 都以“缺来源字段”失败。
   */
  .refine(
    (mapping) => {
      const targets = new Set(mapping.fields.map((field) => field.target));
      return DECLARATIVE_TARGET_FIELDS.every((target) => targets.has(target));
    },
    "target_missing",
  );
export interface DeclarativeMapping {
  readonly mapping_id: string;
  readonly channel: "synthetic";
  readonly model_egress: "none";
  readonly source_ref: string;
  readonly source_digest: string;
  readonly fields: readonly DeclarativeMappingField[];
  readonly synthetic: true;
}

export interface DeclarativeMappingField {
  readonly target: DeclarativeTargetField;
  readonly source: DeclarativeSourceField;
  readonly transform: DeclarativeTransform;
}

/**
 * 合成来源记录：只接受白名单字段，键可缺省（缺字段由规则拒绝），
 * 额外键一律拒绝。值上限 500 字符，不接受嵌套结构。
 */
export const declarativeSourceRecordSchema = z
  .strictObject({
    course_name: z.string().max(500).optional(),
    assignment_title: z.string().max(500).optional(),
    due_at: z.string().max(500).optional(),
    course_code: z.string().max(500).optional(),
  })
  .refine(
    (record) => Object.values(record).every((value) => value === undefined || typeof value === "string"),
    "invalid_source_record",
  );

export const declarativeApplyInputSchema = z.strictObject({
  mapping_id: z.string().regex(MAPPING_ID_PATTERN, "invalid_mapping_id"),
  source_digest: resourceDigestSchema,
  record: declarativeSourceRecordSchema,
});
/** 来源记录按字段名取值；缺省返回 `undefined`。 */
export interface DeclarativeSourceRecord {
  readonly course_name?: string | undefined;
  readonly assignment_title?: string | undefined;
  readonly due_at?: string | undefined;
  readonly course_code?: string | undefined;
}

export interface DeclarativeApplyInput {
  readonly mapping_id: string;
  readonly source_digest: string;
  readonly record: DeclarativeSourceRecord;
}

export const DECLARATIVE_REJECTION_REASONS = [
  "mapping_mismatch",
  "source_digest_mismatch",
  "missing_source_field",
  "invalid_datetime",
  "missing_timezone",
  "control_characters",
  "duplicate_draft",
] as const;
export type DeclarativeRejectionReason =
  (typeof DECLARATIVE_REJECTION_REASONS)[number];

/** 候选截止草稿：只是待审数据，不写入 Commitment 或业务表。 */
export interface DeclarativeDraft {
  readonly mapping_id: string;
  readonly source_ref: string;
  readonly title: string;
  readonly course_id: string;
  readonly due_at: string;
  /** 去重键：来源引用 + 归一后的字段摘要，仅用于本进程内识别重复。 */
  readonly draft_digest: string;
}

export type DeclarativeApplyResult =
  | {
      readonly outcome: "draft";
      readonly draft: DeclarativeDraft;
      /** 只产出候选草稿；不创建事务、不写业务表。 */
      readonly business_writes: "none";
      readonly execution: "not_run";
      readonly synthetic: true;
    }
  | {
      readonly outcome: "rejected";
      readonly mapping_id: string;
      readonly reason: DeclarativeRejectionReason;
    };

export const declarativeMappingRefSchema = z.strictObject({
  mapping_id: z.string().regex(MAPPING_ID_PATTERN, "invalid_mapping_id"),
});
export type DeclarativeMappingRef = z.infer<
  typeof declarativeMappingRefSchema
>;

export interface DeclarativeMappingView {
  readonly mapping_id: string;
  readonly channel: "synthetic";
  readonly model_egress: "none";
  readonly source_ref: string;
  readonly targets: readonly DeclarativeTargetField[];
  readonly drafts: number;
  readonly duplicates: number;
  readonly rejected: number;
  /**
   * 去重缓存是否已达上限：满额后新草稿不再收录，既有摘要仍保留。
   * 仅用于诊断，不表示映射被停用。
   */
  readonly draft_cache_full: boolean;
  /** 只读视图；不授予业务写或连接器调用。 */
  readonly grants: "none";
}

export interface DeclarativeMappingListView {
  readonly mappings: readonly DeclarativeMappingView[];
  readonly total: number;
  readonly drafts: number;
  readonly duplicates: number;
  readonly rejected: number;
  readonly business_writes: "none";
  readonly real_execution: "not_run";
  readonly synthetic: true;
}

export const declarativeMappingIdSchema = safeText(64);
