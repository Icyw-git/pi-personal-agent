/**
 * LATER-01 / S1-a：合成改进请求与不可变候选的离线契约。
 *
 * 本切片只登记“声明的候选”：不读取候选文件、不执行构建/测试、不生成代码、
 * 不评估、不批准、不激活，也不接受真实账户或私密正文。请求必须显式声明
 * synthetic 与 none 模型出口；候选只能落在允许文件与允许能力内，且不能
 * 自授审批/激活/秘密/宿主权限。
 */

import { z } from "zod";
import { courseMappingCheckReportSchema } from "./declarativeMapping.js";
import {
  OBJECT_KINDS,
  OBJECT_OWNER,
  SENSITIVITIES,
  type ObjectRef,
} from "./common.js";
import {
  resourceDigestSchema,
  resourceIdentifierSchema,
  resourceRelativePathSchema,
} from "./resources.js";
import {
  improvementEvidenceSchema,
  type ImprovementEvidence,
} from "./improvementEvaluation.js";
import {
  improvementIsolationEvidenceSchema,
  type ImprovementIsolationEvidence,
  type ImprovementIsolationStatus,
  type ImprovementIsolationView,
} from "./improvementIsolation.js";

const CONTROL_CHARACTER_PATTERN = /[\u0000-\u001f\u007f]/u;
const DIFF_CONTROL_PATTERN = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u;

/** 批准 nonce 引用与其它持久记录共用同一形状；只允许 private nonce 对象。 */
const objectRefSchema: z.ZodType<ObjectRef> = z.strictObject({
  object_id: z.string().min(1).max(128),
  owner: z.literal(OBJECT_OWNER),
  object_kind: z.enum(OBJECT_KINDS),
  generation: z.number().int().min(1),
  object_revision: z.number().int().min(1),
  sensitivity: z.enum(SENSITIVITIES),
});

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

export const IMPROVEMENT_MAX_FILES = 64;
export const IMPROVEMENT_MAX_FILE_BYTES = 1_000_000;
export const IMPROVEMENT_MAX_DIFF_CHARS = 200_000;
export const IMPROVEMENT_MAX_CAPABILITIES = 16;
export const IMPROVEMENT_MAX_DEPENDENCIES = 32;
export const IMPROVEMENT_MAX_CANDIDATES = 64;
/** 单个请求工作区的持久化上限；超限失败关闭，不截断工件。 */
export const IMPROVEMENT_MAX_WORKSPACE_BYTES = 16 * 1024 * 1024;

export const IMPROVEMENT_BUDGET_LIMITS = Object.freeze({
  max_rounds: 3,
  max_minutes: 20,
  max_tokens: 30_000,
  test_timeout_seconds: 60,
});

/**
 * 候选即使声明也不能获得这些能力；请求允许列表本身也必须拒绝，避免把
 * “批准/激活/秘密/宿主”当成可自我改进的能力。
 */
export const IMPROVEMENT_FORBIDDEN_CAPABILITIES = [
  "action.approve",
  "action.execute_approved",
  "activation",
  "device.register",
  "consent.modify",
  "secret.read",
  "shell",
  "network.any",
] as const;

export const improvementBudgetSchema = z.strictObject({
  max_rounds: z.number().int().min(1).max(IMPROVEMENT_BUDGET_LIMITS.max_rounds),
  max_minutes: z.number().int().min(1).max(IMPROVEMENT_BUDGET_LIMITS.max_minutes),
  max_tokens: z.number().int().min(1).max(IMPROVEMENT_BUDGET_LIMITS.max_tokens),
  test_timeout_seconds: z
    .number()
    .int()
    .min(1)
    .max(IMPROVEMENT_BUDGET_LIMITS.test_timeout_seconds),
});

export const improvementRequestSchema = z.strictObject({
  request_id: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/u, "invalid_request_id"),
  goal: safeText(1_000),
  baseline_digest: resourceDigestSchema,
  allowed_files: z
    .array(resourceRelativePathSchema)
    .min(1)
    .max(IMPROVEMENT_MAX_FILES),
  forbidden_files: z.array(resourceRelativePathSchema).max(IMPROVEMENT_MAX_FILES),
  allowed_new_capabilities: z
    .array(resourceIdentifierSchema)
    .max(IMPROVEMENT_MAX_CAPABILITIES),
  budget: improvementBudgetSchema,
  checklist_id: safeText(64),
  /**
   * 清单版本与内容摘要（§9.1）：只比 `checklist_id` 无法阻止重启时注入
   * 同 ID 的不同版本或不同内容清单。未声明时无法核对，按缺失处理。
   */
  checklist_version: z.number().int().min(1).max(100).optional(),
  checklist_digest: resourceDigestSchema.optional(),
  /**
   * 固定工具链摘要（§9.2）：证据必须绑定同一工具链。
   * 未声明时宿主无法核对工具链，按缺失处理。
   */
  toolchain_digest: resourceDigestSchema.optional(),
  /** 固定 fixture 摘要（§9.2）：评估与隔离证据都必须绑定同一 fixture。 */
  fixture_digest: resourceDigestSchema.optional(),
  /** 本切片只接受合成请求，不读取真实正文或账户。 */
  channel: z.literal("synthetic"),
  /** 合成候选不得拥有模型出口。 */
  model_egress: z.literal("none"),
});

const improvementFileSchema = z.strictObject({
  path: resourceRelativePathSchema,
  byte_length: z.number().int().min(1).max(IMPROVEMENT_MAX_FILE_BYTES),
  digest_sha256: resourceDigestSchema,
});

const permissionDeltaSchema = z.strictObject({
  added: z.array(resourceIdentifierSchema).max(IMPROVEMENT_MAX_CAPABILITIES),
  removed: z.array(resourceIdentifierSchema).max(IMPROVEMENT_MAX_CAPABILITIES),
});

export const improvementCandidateSchema = z.strictObject({
  candidate_id: z
    .string()
    .regex(/^[a-z0-9][a-z0-9._-]{0,63}$/u, "invalid_candidate_id"),
  request_id: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/u, "invalid_request_id"),
  revision: z.number().int().min(1).max(100),
  base_digest: resourceDigestSchema,
  status: z.literal("candidate"),
  files: z.array(improvementFileSchema).min(1).max(IMPROVEMENT_MAX_FILES),
  /** 完整 diff 文本；只保存摘要，不执行或应用。 */
  diff: z
    .string()
    .min(1)
    .max(IMPROVEMENT_MAX_DIFF_CHARS)
    .refine((value) => !DIFF_CONTROL_PATTERN.test(value), "invalid_diff"),
  permission_delta: permissionDeltaSchema,
  new_dependencies: z
    .array(resourceIdentifierSchema)
    .max(IMPROVEMENT_MAX_DEPENDENCIES),
  /** 仅用于“被拒绝后重做”：指向同一请求内已拒绝的旧候选。 */
  supersedes_candidate_id: z
    .string()
    .regex(/^[a-z0-9][a-z0-9._-]{0,63}$/u, "invalid_candidate_id")
    .optional(),
  /** 宿主支持的固定评估类型；缺省表示只走通用评估清单。 */
  evaluation_kind: z.literal("course_mapping").optional(),
  synthetic: z.literal(true),
});

export type ImprovementRequest = z.infer<typeof improvementRequestSchema>;
export type ImprovementCandidate = z.infer<typeof improvementCandidateSchema>;

export const IMPROVEMENT_DECISION_REASONS = [
  "manual_reject",
  "evidence_insufficient",
  "scope_not_allowed",
] as const;
export type ImprovementDecisionReason =
  (typeof IMPROVEMENT_DECISION_REASONS)[number];

/** 请求级停止原因：达到预算或外部前提失效时必须停止并展示，不无限循环。 */
export const IMPROVEMENT_STOP_REASONS = [
  "budget_rounds",
  "budget_tokens",
  "budget_time",
  "baseline_drift",
  "manual_cancel",
] as const;
export type ImprovementStopReason =
  (typeof IMPROVEMENT_STOP_REASONS)[number];

/**
 * 停止/取消登记：只记录停止事实与原因，不删除已登记候选、证据或决定。
 * 停止后新的候选与证据一律拒绝，已登记内容仍可只读审查。
 */
export const improvementStopSchema = z.strictObject({
  reason: z.enum(IMPROVEMENT_STOP_REASONS),
  stopped_by: z.string(),
  stopped_at: z.string(),
  synthetic: z.literal(true),
});
export type ImprovementStop = z.infer<typeof improvementStopSchema>;

export const improvementStopInputSchema = z.strictObject({
  reason: z.enum(IMPROVEMENT_STOP_REASONS),
});
export type ImprovementStopInput = z.infer<typeof improvementStopInputSchema>;

export const improvementBudgetUsageInputSchema = z.strictObject({
  rounds: z.number().int().min(0).max(IMPROVEMENT_BUDGET_LIMITS.max_rounds),
  tokens: z.number().int().min(0).max(IMPROVEMENT_BUDGET_LIMITS.max_tokens),
  minutes: z.number().int().min(0).max(IMPROVEMENT_BUDGET_LIMITS.max_minutes),
  /** 当前基线摘要；与请求基线不一致即基线漂移。 */
  baseline_digest: resourceDigestSchema,
});
export type ImprovementBudgetUsageInput = z.infer<
  typeof improvementBudgetUsageInputSchema
>;

export interface ImprovementBudgetStatus {
  readonly rounds_used: number;
  readonly rounds_limit: number;
  readonly tokens_used: number;
  readonly tokens_limit: number;
  readonly minutes_used: number;
  readonly minutes_limit: number;
  /** 任一预算用尽或基线漂移即为 stop；只读结论，不停止任何执行。 */
  readonly state: "open" | "stop";
  readonly stop_reason?: ImprovementStopReason | undefined;
}

export interface ImprovementStopResult {
  readonly outcome: "stopped" | "already_stopped";
  readonly request_id: string;
  readonly reason: ImprovementStopReason;
  readonly stopped_by: string;
  readonly stopped_at: string;
  /** 停止不删除候选、证据或决定。 */
  readonly preserved_candidates: number;
  readonly preserved_evidence: number;
  readonly preserved_decisions: number;
  readonly real_execution: "not_run";
}

/** 候选保留策略：只有人工清理，自动删除恒为 0。 */
export const IMPROVEMENT_RETENTION_POLICIES = ["manual_only"] as const;
export type ImprovementRetentionPolicy =
  (typeof IMPROVEMENT_RETENTION_POLICIES)[number];

/** 单候选保留状态：只按已登记状态派生，不含 diff 或路径。 */
export const IMPROVEMENT_CANDIDATE_RETENTION_STATES = [
  "awaiting_review",
  "approved",
  "rejected",
  "failed",
  "not_evaluated",
] as const;
export type ImprovementCandidateRetentionState =
  (typeof IMPROVEMENT_CANDIDATE_RETENTION_STATES)[number];

export interface ImprovementRetentionCandidate {
  readonly candidate_id: string;
  readonly revision: number;
  readonly state: ImprovementCandidateRetentionState;
  /** 等待审查或已拒绝的候选必须保留；未评估候选仍只允许人工清理。 */
  readonly must_keep: boolean;
  readonly evaluated: boolean;
  readonly rejected: boolean;
  readonly isolation_recorded: boolean;
}

export interface ImprovementRetentionView {
  readonly request_id: string;
  readonly candidates: readonly ImprovementRetentionCandidate[];
  readonly total: number;
  readonly awaiting_review: number;
  /** §9.1：已审查批准、尚未清理的候选数；批准不等于激活。 */
  readonly approved: number;
  readonly rejected: number;
  readonly not_evaluated: number;
  /** 评估证据存在 failed/skipped 检查的候选数；同样只允许人工清理。 */
  readonly failed: number;
  /** 固定策略：不自动删除任何候选或证据。 */
  readonly policy: "manual_only";
  readonly auto_deleted: 0;
  readonly real_execution: "not_run";
  readonly synthetic: true;
}

export const improvementCourseMappingCheckSchema = courseMappingCheckReportSchema.extend({
  candidate_id: resourceIdentifierSchema,
  candidate_digest: resourceDigestSchema,
  file_sha256: resourceDigestSchema,
  checked_at: safeText(64),
}).refine(({ checks, status }) => checks.every(({ passed }) => passed) === (status === "passed"), "check_status_mismatch");
export type ImprovementCourseMappingCheck = z.infer<typeof improvementCourseMappingCheckSchema>;

/** 持久化工作区：请求、候选与证据在同一 JSON 记录内，重启后原样加载。 */
export const improvementWorkspaceSchema = z.strictObject({
  request: improvementRequestSchema,
  /**
   * 登记时的评估清单版本与内容摘要。
   *
   * 重启时注入同 ID 但不同版本/内容的清单会被拒绝，不能静默换评估目标。
   * 旧记录缺省，按“未固定”加载。
   */
  checklist_version: z.number().int().min(1).max(100).optional(),
  checklist_digest: resourceDigestSchema.optional(),
  candidates: z
    .array(improvementCandidateSchema)
    .max(IMPROVEMENT_MAX_CANDIDATES),
  evidence: z.array(improvementEvidenceSchema).max(IMPROVEMENT_MAX_CANDIDATES),
  course_mapping_checks: z.array(improvementCourseMappingCheckSchema).max(IMPROVEMENT_MAX_CANDIDATES).optional(),
  decisions: z
    .array(
      z
        .strictObject({
          candidate_id: z.string(),
          candidate_digest: resourceDigestSchema,
          evidence_id: z.string(),
          decision: z.enum(["rejected", "approved"]),
          reason: z.enum(IMPROVEMENT_DECISION_REASONS).optional(),
          approval_digest: resourceDigestSchema.optional(),
          expires_at: safeText(64).optional(),
          nonce_ref: objectRefSchema.optional(),
          consumed_at: safeText(64).optional(),
          // §9.1：批准记录自身声明授权效果；旧记录缺省，激活侧失败关闭。
          effect: z.enum(["review_only"]).optional(),
          decided_by: z.string(),
          decided_at: z.string(),
          synthetic: z.literal(true),
        })
        .refine(
          (decision) =>
            decision.decision === "rejected"
              ? decision.reason !== undefined &&
                decision.approval_digest === undefined &&
                decision.expires_at === undefined &&
                decision.nonce_ref === undefined &&
                decision.consumed_at === undefined &&
                decision.effect === undefined
              : decision.reason === undefined &&
                decision.approval_digest !== undefined &&
                decision.expires_at !== undefined &&
                decision.nonce_ref !== undefined,
          "invalid_decision_shape",
        ),
    )
    .max(IMPROVEMENT_MAX_CANDIDATES)
    .optional()
    .default([]),
  isolation: z
    .array(improvementIsolationEvidenceSchema)
    .max(IMPROVEMENT_MAX_CANDIDATES)
    .optional()
    .default([]),
  stop: improvementStopSchema.optional(),
});
export interface ImprovementWorkspace {
  readonly request: ImprovementRequest;
  /** 登记时的清单版本与内容摘要；旧记录缺省。 */
  readonly checklist_version?: number | undefined;
  readonly checklist_digest?: string | undefined;
  readonly candidates: readonly ImprovementCandidate[];
  readonly evidence: readonly ImprovementEvidence[];
  readonly course_mapping_checks?: readonly ImprovementCourseMappingCheck[] | undefined;
  readonly decisions: readonly ImprovementDecision[];
  readonly isolation: readonly ImprovementIsolationEvidence[];
  readonly stop?: ImprovementStop | undefined;
}

export const IMPROVEMENT_REJECTION_REASONS = [
  "request_mismatch",
  "baseline_mismatch",
  "duplicate_file",
  "forbidden_file",
  "file_not_allowed",
  "diff_path_invalid",
  "diff_file_not_declared",
  "diff_header_unrecognized",
  "permission_escalation",
  "dependency_requires_review",
  "budget_exhausted",
] as const;
export type ImprovementRejectionReason =
  (typeof IMPROVEMENT_REJECTION_REASONS)[number];

export type ImprovementRegistration =
  | {
      readonly outcome: "accepted";
      readonly candidate_id: string;
      readonly candidate_digest: string;
      readonly revision: number;
      readonly status: "candidate";
      readonly file_count: number;
      readonly total_bytes: number;
      readonly diff_lines: number;
      readonly permission_added: number;
      readonly permission_removed: number;
      readonly new_dependency_count: number;
      readonly synthetic: true;
      readonly real_execution: "not_run";
    }
  | {
      readonly outcome: "rejected";
      readonly candidate_id: string;
      readonly revision: number;
      readonly reason: ImprovementRejectionReason;
    };

/** 只读摘要：不含 diff 正文、文件内容或路径。 */
export type ImprovementEvaluationStatus =
  | "not_evaluated"
  | "ready_for_review"
  /** 证据已登记但存在 failed/skipped 检查：不能进入审查批准。 */
  | "failed";

/** 审查就绪门：评估通过、隔离证据已记录且未被拒绝，缺一不可。 */
export const IMPROVEMENT_REVIEW_BLOCKERS = [
  "not_evaluated",
  "evaluation_failed",
  "isolation_not_recorded",
  "rejected",
  "approved",
] as const;
export type ImprovementReviewBlocker =
  (typeof IMPROVEMENT_REVIEW_BLOCKERS)[number];

export interface ImprovementReviewReadiness {
  readonly ready: boolean;
  readonly blockers: readonly ImprovementReviewBlocker[];
  /** 就绪只表示“可人工审查”，不代表批准或激活。 */
  readonly grants: "none";
}

export interface ImprovementCandidateSummary {
  readonly candidate_id: string;
  readonly candidate_digest: string;
  readonly revision: number;
  readonly status: "candidate";
  readonly file_count: number;
  readonly total_bytes: number;
  readonly diff_lines: number;
  readonly permission_added: number;
  readonly permission_removed: number;
  readonly new_dependency_count: number;
  readonly synthetic: true;
  readonly evaluation_status: ImprovementEvaluationStatus;
  readonly decision_status: ImprovementDecisionStatus;
  readonly isolation_status: ImprovementIsolationStatus;
  readonly review_ready: boolean;
  readonly review_blockers: readonly ImprovementReviewBlocker[];
  readonly supersedes_candidate_id?: string | undefined;
  /** 请求已停止时的固定原因；停止后不再接受新候选。 */
  readonly stopped_reason?: ImprovementStopReason | undefined;
}

export interface ImprovementCandidateListView {
  readonly request_id: string;
  readonly baseline_digest: string;
  readonly channel: "synthetic";
  readonly model_egress: "none";
  readonly candidates: readonly ImprovementCandidateSummary[];
  readonly ready_for_review: number;
  readonly review_ready: number;
  readonly not_evaluated: number;
  /** 证据已登记但存在 failed/skipped 检查的候选数。 */
  readonly failed: number;
  readonly rejected: number;
  /** §9.1：已签发审查批准的候选数；批准不等于激活。 */
  readonly approved: number;
  /** 请求级停止状态；`none` 表示仍开放。 */
  readonly stopped: "none" | ImprovementStopReason;
  readonly real_execution: "not_run";
}

export const improvementDecisionInputSchema = z.strictObject({
  candidate_id: z
    .string()
    .regex(/^[a-z0-9][a-z0-9._-]{0,63}$/u, "invalid_candidate_id"),
  expected_candidate_digest: resourceDigestSchema,
  reason: z.enum(IMPROVEMENT_DECISION_REASONS),
});
export type ImprovementDecisionInput = z.infer<
  typeof improvementDecisionInputSchema
>;

/**
 * §9.1：正向审查批准的输入。
 *
 * 只绑定候选当前工件摘要；批准摘要、期限与 nonce 由 host 生成，客户端不能
 * 自报。批准不等于激活：激活仍需按槽位批准与验收另行执行。
 */
export const improvementApprovalInputSchema = z.strictObject({
  candidate_id: z
    .string()
    .regex(/^[a-z0-9][a-z0-9._-]{0,63}$/u, "invalid_candidate_id"),
  expected_candidate_digest: resourceDigestSchema,
});
export type ImprovementApprovalInput = z.infer<
  typeof improvementApprovalInputSchema
>;

export interface ImprovementDecision {
  readonly candidate_id: string;
  readonly candidate_digest: string;
  readonly evidence_id: string;
  readonly decision: "rejected" | "approved";
  /** 拒绝原因；批准时为缺省。 */
  readonly reason?: ImprovementDecisionReason | undefined;
  /**
   * §9.1：批准绑定工件、证据、权限快照与隔离证据的联合摘要。
   *
   * 拒绝不产生该摘要；批准后激活侧只能按它比对，不能凭“已批准”标签放行。
   */
  readonly approval_digest?: string | undefined;
  /** 批准期限；到期后不得据此激活，需重新审查。 */
  readonly expires_at?: string | undefined;
  /** 一次性 nonce 引用；消费后不能再次激活。 */
  readonly nonce_ref?: ObjectRef | undefined;
  /**
   * §9.1：批准被激活消费的时间。
   *
   * 一个审查批准只授权一次版本切换；激活复核成功后写入该时间，之后的
   * 激活复核一律失败，必须重新审查。缺省表示尚未消费。
   */
  readonly consumed_at?: string | undefined;
  /**
   * §9.1：这次批准授权的具体效果。
   *
   * 目前只有 `review_only`（仅允许按同一摘要复核一次版本切换）；记录自身
   * 声明效果，避免后续代码把旧批准当成更宽的授权。缺省视为旧记录，激活
   * 侧按失败关闭处理，必须重新审查。
   */
  readonly effect?: "review_only" | undefined;
  readonly decided_by: string;
  readonly decided_at: string;
  readonly synthetic: true;
}

export type ImprovementDecisionStatus = "none" | "rejected" | "approved";

export interface ImprovementDecisionView {
  readonly status: ImprovementDecisionStatus;
  readonly reason?: ImprovementDecisionReason | undefined;
  readonly approval_digest?: string | undefined;
  readonly expires_at?: string | undefined;
  /** 批准记录自身声明的授权效果；旧记录缺省。 */
  readonly effect?: "review_only" | undefined;
  /** 批准已被一次激活消费的时间；存在时不能再用于激活。 */
  readonly consumed_at?: string | undefined;
  readonly decided_by?: string | undefined;
  readonly decided_at?: string | undefined;
}

export interface ImprovementRejectionResult {
  readonly outcome: "rejected";
  readonly candidate_id: string;
  readonly candidate_digest: string;
  readonly evidence_id: string;
  readonly reason: ImprovementDecisionReason;
  readonly decided_by: string;
  readonly decided_at: string;
  readonly real_execution: "not_run";
}

/**
 * §9.1：正向审查批准回执。
 *
 * 只签发审查批准：绑定工件/证据/隔离与权限快照的联合摘要、期限与一次性
 * nonce。不激活、不部署、不执行候选；`grants` 固定为 `review_only`。
 */
export interface ImprovementApprovalResult {
  readonly outcome: "approved";
  readonly candidate_id: string;
  readonly candidate_digest: string;
  readonly evidence_id: string;
  readonly approval_digest: string;
  readonly expires_at: string;
  readonly decided_by: string;
  readonly decided_at: string;
  readonly grants: "review_only";
  readonly activation: "not_run";
  readonly real_execution: "not_run";
}

export const improvementCandidateRefSchema = z.strictObject({
  candidate_id: z
    .string()
    .regex(/^[a-z0-9][a-z0-9._-]{0,63}$/u, "invalid_candidate_id"),
});
export type ImprovementCandidateRef = z.infer<
  typeof improvementCandidateRefSchema
>;

/** 本地审查包：完整 synthetic diff 与证据结果；不含 stdout/报告正文。 */
export interface ImprovementCandidateDetail {
  readonly request_id: string;
  readonly candidate_id: string;
  readonly candidate_digest: string;
  readonly revision: number;
  readonly base_digest: string;
  readonly status: "candidate";
  readonly files: readonly {
    readonly path: string;
    readonly byte_length: number;
    readonly digest_sha256: string;
  }[];
  readonly diff: string;
  readonly permission_delta: {
    readonly added: readonly string[];
    readonly removed: readonly string[];
  };
  readonly new_dependencies: readonly string[];
  readonly synthetic: true;
  readonly supersedes_candidate_id?: string | undefined;
  readonly evaluation_kind?: "course_mapping" | undefined;
  readonly course_mapping_check?: ImprovementCourseMappingCheck | undefined;
  readonly evaluation:
    | { readonly status: "not_evaluated" }
    | {
        readonly status: "ready_for_review" | "failed";
        readonly checklist_id: string;
        readonly checklist_version: number;
        readonly toolchain_digest: string;
        readonly fixture_digest: string;
        readonly checks: readonly {
          readonly check_id: string;
          readonly outcome: "passed" | "failed" | "skipped";
        }[];
        /** 失败与跳过的检查数；`ready_for_review` 时均为 0。 */
        readonly failed_checks: number;
        readonly skipped_checks: number;
        readonly evidence_source: "host_declared";
        readonly execution: "not_run";
      };
  readonly decision: ImprovementDecisionView;
  readonly isolation: ImprovementIsolationView;
  readonly review: ImprovementReviewReadiness;
  /** 请求级停止原因；存在时不再接受新候选或证据。 */
  readonly stopped_reason?: ImprovementStopReason | undefined;
  readonly real_execution: "not_run";
}
