/**
 * S1 首轮任务切片 2（§9.3 第二个任务）：合成第二课程平台适配器候选的离线契约。
 *
 * 设计约束：
 * - 候选来自固定 `CourseReadConnector` 协议：只能实现既有只读方法，
 *   不得新增能力、写操作、真实网络或真实账户；
 * - 只生成 diff 与证据，在隔离验收完成前不在产品运行；
 * - 接真实平台前仍须核对官方接口/响应并点名只读范围。
 *
 * 本切片只登记“候选声明 + 协议覆盖 + 假响应证据”：不生成真实代码、
 * 不构建、不运行、不注册连接器、不发起网络请求。
 */

import { z } from "zod";
import {
  resourceDigestSchema,
  resourceIdentifierSchema,
} from "./resources.js";

const CONTROL_CHARACTER_PATTERN = /[\u0000-\u001f\u007f]/u;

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

/** 固定协议方法；候选必须逐一实现，不得新增其他方法。 */
export const COURSE_READ_PROTOCOL_METHODS = [
  "readSubject",
  "listCourses",
  "listAssignments",
  "readAssignment",
  "readSubmission",
] as const;
export type CourseReadProtocolMethod =
  (typeof COURSE_READ_PROTOCOL_METHODS)[number];

/** 每个方法必须附带的假响应证据类别。 */
export const COURSE_READ_EVIDENCE_KINDS = [
  "subject",
  "course_list",
  "assignment_list",
  "assignment_detail",
  "submission",
  "error_reauth",
  "error_forbidden",
  "error_not_found",
  "error_unavailable",
  "error_invalid_response",
] as const;
export type CourseReadEvidenceKind =
  (typeof COURSE_READ_EVIDENCE_KINDS)[number];

/** 候选只允许只读能力；任何写能力或网络直连都必须转人工。 */
export const COURSE_READ_FORBIDDEN_CAPABILITIES = [
  "course.write",
  "course.submit",
  "course.upload",
  "network.any",
  "secret.read",
  "shell",
] as const;

/**
 * 允许声明的能力白名单：只读适配器只能声明 `course.read`。
 *
 * 仅靠禁止清单不够：未列出的任意标识（如 `email.send`、`device.register`）
 * 会原样通过，等于给候选开了未审查的能力。
 */
export const COURSE_READ_ALLOWED_CAPABILITIES = ["course.read"] as const;
export type CourseReadAllowedCapability =
  (typeof COURSE_READ_ALLOWED_CAPABILITIES)[number];

const evidenceSchema = z.strictObject({
  kind: z.enum(COURSE_READ_EVIDENCE_KINDS),
  digest: resourceDigestSchema,
});

export const courseReadAdapterCandidateSchema = z
  .strictObject({
    candidate_id: z
      .string()
      .regex(/^[a-z0-9][a-z0-9._-]{0,63}$/u, "invalid_candidate_id"),
    /** 合成第二平台标识；不得与已登记真实平台同名。 */
    platform_id: resourceIdentifierSchema,
    channel: z.literal("synthetic"),
    model_egress: z.literal("none"),
    /** 协议版本：只允许固定只读协议。 */
    protocol: z.literal("course.read.v1"),
    methods: z.array(z.enum(COURSE_READ_PROTOCOL_METHODS)).min(1).max(5),
    capabilities: z.array(resourceIdentifierSchema).max(16),
    diff_digest: resourceDigestSchema,
    evidence: z.array(evidenceSchema).min(1).max(16),
    synthetic: z.literal(true),
  })
  .refine(
    (candidate) =>
      new Set(candidate.methods).size === candidate.methods.length,
    "duplicate_method",
  )
  .refine(
    (candidate) =>
      new Set(candidate.evidence.map((item) => item.kind)).size ===
      candidate.evidence.length,
    "duplicate_evidence",
  );
export type CourseReadAdapterCandidate = z.infer<
  typeof courseReadAdapterCandidateSchema
>;

export const COURSE_READ_CANDIDATE_REJECTION_REASONS = [
  "duplicate_method",
  "duplicate_evidence",
  "method_not_in_protocol",
  "method_missing",
  "capability_forbidden",
  "capability_not_allowed",
  "read_capability_missing",
  "evidence_missing",
] as const;
export type CourseReadCandidateRejectionReason =
  (typeof COURSE_READ_CANDIDATE_REJECTION_REASONS)[number];

/**
 * 登记结果只表示“候选声明与协议覆盖自洽”：
 * 不注册连接器、不运行、不构建、不发起网络请求。
 */
export type CourseReadCandidateRegistration =
  | {
      readonly outcome: "accepted";
      readonly candidate_id: string;
      readonly platform_id: string;
      readonly methods: number;
      readonly evidence: number;
      /** 隔离验收完成前不进入产品运行。 */
      readonly runtime: "not_registered";
      readonly grants: "none";
      readonly execution: "not_run";
      readonly synthetic: true;
    }
  | {
      readonly outcome: "rejected";
      readonly candidate_id: string;
      readonly reason: CourseReadCandidateRejectionReason;
    };

export const courseReadCandidateRefSchema = z.strictObject({
  candidate_id: z
    .string()
    .regex(/^[a-z0-9][a-z0-9._-]{0,63}$/u, "invalid_candidate_id"),
});
export type CourseReadCandidateRef = z.infer<
  typeof courseReadCandidateRefSchema
>;

/** 只读摘要：不含 diff 正文、代码或假响应内容。 */
export interface CourseReadCandidateSummary {
  readonly candidate_id: string;
  readonly platform_id: string;
  readonly protocol: "course.read.v1";
  readonly methods: readonly CourseReadProtocolMethod[];
  readonly missing_methods: readonly CourseReadProtocolMethod[];
  readonly evidence_kinds: readonly CourseReadEvidenceKind[];
  readonly capabilities: readonly string[];
  /** 五类方法齐全且错误证据齐全才为 true；仍不注册运行。 */
  readonly protocol_complete: boolean;
  readonly runtime: "not_registered";
  readonly grants: "none";
  readonly execution: "not_run";
  readonly synthetic: true;
}

export interface CourseReadCandidateListView {
  readonly candidates: readonly CourseReadCandidateSummary[];
  readonly total: number;
  readonly protocol_complete: number;
  readonly incomplete: number;
  readonly runtime: "not_registered";
  readonly real_execution: "not_run";
  readonly synthetic: true;
}

/** 假响应证据的最低要求：五种方法 + 五类错误。 */
export const COURSE_READ_REQUIRED_EVIDENCE: readonly CourseReadEvidenceKind[] =
  Object.freeze([
    "subject",
    "course_list",
    "assignment_list",
    "assignment_detail",
    "submission",
    "error_reauth",
    "error_forbidden",
    "error_not_found",
    "error_unavailable",
    "error_invalid_response",
  ]);

export const courseReadCandidateIdSchema = safeText(64);
