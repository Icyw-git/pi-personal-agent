/**
 * S1 首轮任务切片 2：合成第二课程平台适配器候选的纯规则。
 *
 * 只比较声明与摘要：不生成代码、不构建、不运行、不注册连接器、不发网络。
 */

import {
  COURSE_READ_ALLOWED_CAPABILITIES,
  COURSE_READ_FORBIDDEN_CAPABILITIES,
  COURSE_READ_PROTOCOL_METHODS,
  COURSE_READ_REQUIRED_EVIDENCE,
  type CourseReadAdapterCandidate,
  type CourseReadCandidateRegistration,
  type CourseReadCandidateRejectionReason,
  type CourseReadCandidateSummary,
  type CourseReadEvidenceKind,
  type CourseReadProtocolMethod,
} from "../contracts/courseReadAdapterCandidate.js";

const FORBIDDEN = new Set<string>(COURSE_READ_FORBIDDEN_CAPABILITIES);

export type CourseReadCandidateValidation =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: CourseReadCandidateRejectionReason };

function rejected(
  reason: CourseReadCandidateRejectionReason,
): CourseReadCandidateValidation {
  return { ok: false, reason };
}

function missingMethods(
  candidate: CourseReadAdapterCandidate,
): readonly CourseReadProtocolMethod[] {
  const implemented = new Set(candidate.methods);
  return COURSE_READ_PROTOCOL_METHODS.filter(
    (method) => !implemented.has(method),
  );
}

/**
 * 校验候选声明。
 *
 * 固定顺序：重复方法 → 重复证据 → 协议外方法 → 禁止能力 → 白名单外能力 →
 * 缺只读能力 → 缺方法 → 缺证据。只有五类方法与十类证据齐全才视为协议完整；
 * 仍不注册运行。
 *
 * 能力同时校验禁止清单与白名单：只看禁止清单会让任意未列出的标识通过。
 */
export function validateCourseReadCandidate(
  candidate: CourseReadAdapterCandidate,
): CourseReadCandidateValidation {
  if (new Set(candidate.methods).size !== candidate.methods.length) {
    return rejected("duplicate_method");
  }
  const kinds = candidate.evidence.map((item) => item.kind);
  if (new Set(kinds).size !== kinds.length) {
    return rejected("duplicate_evidence");
  }
  const allowed = new Set<string>(COURSE_READ_PROTOCOL_METHODS);
  if (candidate.methods.some((method) => !allowed.has(method))) {
    return rejected("method_not_in_protocol");
  }
  if (candidate.capabilities.some((capability) => FORBIDDEN.has(capability))) {
    return rejected("capability_forbidden");
  }
  const permitted = new Set<string>(COURSE_READ_ALLOWED_CAPABILITIES);
  if (candidate.capabilities.some((capability) => !permitted.has(capability))) {
    return rejected("capability_not_allowed");
  }
  if (!candidate.capabilities.includes("course.read")) {
    return rejected("read_capability_missing");
  }
  if (missingMethods(candidate).length > 0) {
    return rejected("method_missing");
  }
  const present = new Set<CourseReadEvidenceKind>(kinds);
  if (COURSE_READ_REQUIRED_EVIDENCE.some((kind) => !present.has(kind))) {
    return rejected("evidence_missing");
  }
  return { ok: true };
}

/** 登记结果只到“声明自洽”；连接器不注册、不运行。 */
export function registerCourseReadCandidate(
  candidate: CourseReadAdapterCandidate,
): CourseReadCandidateRegistration {
  const validation = validateCourseReadCandidate(candidate);
  if (!validation.ok) {
    return Object.freeze({
      outcome: "rejected" as const,
      candidate_id: candidate.candidate_id,
      reason: validation.reason,
    });
  }
  return Object.freeze({
    outcome: "accepted" as const,
    candidate_id: candidate.candidate_id,
    platform_id: candidate.platform_id,
    methods: candidate.methods.length,
    evidence: candidate.evidence.length,
    runtime: "not_registered" as const,
    grants: "none" as const,
    execution: "not_run" as const,
    synthetic: true as const,
  });
}

/** 只读摘要；`protocol_complete` 只表示可进入隔离验收。 */
export function describeCourseReadCandidate(
  candidate: CourseReadAdapterCandidate,
): CourseReadCandidateSummary {
  const missing = missingMethods(candidate);
  return Object.freeze({
    candidate_id: candidate.candidate_id,
    platform_id: candidate.platform_id,
    protocol: "course.read.v1" as const,
    methods: Object.freeze([...candidate.methods]),
    missing_methods: Object.freeze([...missing]),
    evidence_kinds: Object.freeze(candidate.evidence.map((item) => item.kind)),
    capabilities: Object.freeze([...candidate.capabilities]),
    protocol_complete:
      missing.length === 0 && validateCourseReadCandidate(candidate).ok,
    runtime: "not_registered" as const,
    grants: "none" as const,
    execution: "not_run" as const,
    synthetic: true as const,
  });
}
