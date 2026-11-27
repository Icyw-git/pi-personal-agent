/**
 * S1 切片 4：工作区补丁应用日志契约（设计 §6.3）。
 *
 * 只定义批次、逐文件阶段与恢复/回退判定所需的声明与摘要：
 * - 应用状态 `prepared → applying → applied`，中断进入 `interrupted`/`recovery_required`；
 * - 回退另记 `rolled_back`/`rollback_blocked`，不把异常统一报成“未修改”；
 * - 恢复只按日志与实际字节判定，不猜测用户意图；
 * - 回退只还原当前仍精确等于本批 after 字节的文件，发现用户修改即保留并报告。
 *
 * 本切片不替换真实文件、不操作 git、不读写用户工作区：真实应用与回退须由
 * 用户点名工作区与批次后另批进行。
 */

import { z } from "zod";
import {
  resourceDigestSchema,
  resourceRelativePathSchema,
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

export const WORKSPACE_PATCH_STATES = [
  "prepared",
  "applying",
  "applied",
  "interrupted",
  "recovery_required",
] as const;
export type WorkspacePatchState = (typeof WORKSPACE_PATCH_STATES)[number];

export const WORKSPACE_PATCH_FILE_STATES = ["pending", "applied"] as const;
export type WorkspacePatchFileState =
  (typeof WORKSPACE_PATCH_FILE_STATES)[number];

/** 回退结论：只有全部文件仍为 after 才算 `rolled_back`。 */
export const WORKSPACE_ROLLBACK_STATES = [
  "rolled_back",
  "rollback_blocked",
] as const;
export type WorkspaceRollbackState =
  (typeof WORKSPACE_ROLLBACK_STATES)[number];

export const WORKSPACE_PATCH_MAX_FILES = 64;
/** 服务内可登记的批次上限；超限失败关闭，不淘汰既有批次。 */
export const WORKSPACE_PATCH_MAX_BATCHES = 64;

const patchFileSchema = z.strictObject({
  path: resourceRelativePathSchema,
  /** 新增文件没有 before 摘要；`exists_before=false` 时必须缺省。 */
  exists_before: z.boolean(),
  before_digest: resourceDigestSchema.optional(),
  after_digest: resourceDigestSchema,
  state: z.enum(WORKSPACE_PATCH_FILE_STATES),
});

/** 恢复处置：只登记“接下来怎么办”的结论，不执行任何动作。 */
export const WORKSPACE_RESOLUTION_ACTIONS = [
  "abandon",
  "require_reapproval",
  "manual_review",
] as const;
export type WorkspaceResolutionAction =
  (typeof WORKSPACE_RESOLUTION_ACTIONS)[number];

/**
 * 回退记录（§6.3 第 4 点）：回退另记结论，不把异常统一报成“未修改”。
 *
 * 只存结论与计数，不存路径、字节或用户内容；回退本身仍由宿主执行。
 */
const patchRollbackSchema = z.strictObject({
  state: z.enum(WORKSPACE_ROLLBACK_STATES),
  restore_count: z.number().int().min(0).max(WORKSPACE_PATCH_MAX_FILES),
  keep_count: z.number().int().min(0).max(WORKSPACE_PATCH_MAX_FILES),
  /** 本批从未应用的文件数：无需还原，也不算“被阻止”。 */
  not_applied_count: z.number().int().min(0).max(WORKSPACE_PATCH_MAX_FILES),
  recorded_at: safeText(64),
});

/**
 * 恢复处置记录（§6.3 第 3–4 点）：结论写入批次日志，不只返回给调用方。
 *
 * `reapproval_required` 由原批准/当前策略摘要派生，记录事实而不改写批准。
 */
const patchResolutionSchema = z.strictObject({
  action: z.enum(WORKSPACE_RESOLUTION_ACTIONS),
  reapproval_required: z.boolean(),
  recorded_at: safeText(64),
});

export const workspacePatchBatchSchema = z
  .strictObject({
    batch_id: z
      .string()
      .regex(/^[a-z0-9][a-z0-9._-]{0,63}$/u, "invalid_batch_id"),
    /** 绑定原批准与策略：恢复/回退必须沿用同一批准，不重放失效批准。 */
    approval_digest: resourceDigestSchema,
    policy_digest: resourceDigestSchema,
    baseline_digest: resourceDigestSchema,
    state: z.enum(WORKSPACE_PATCH_STATES),
    files: z.array(patchFileSchema).min(1).max(WORKSPACE_PATCH_MAX_FILES),
    /** 宿主执行回退后登记的结论；未回退时缺省。 */
    rollback: patchRollbackSchema.optional(),
    /** 中断后的处置结论；未处置时缺省。 */
    resolution: patchResolutionSchema.optional(),
    recorded_at: safeText(64),
    synthetic: z.literal(true),
  })
  .refine(
    (batch) =>
      new Set(batch.files.map((file) => file.path)).size === batch.files.length,
    "duplicate_path",
  )
  .refine(
    (batch) =>
      batch.files.every((file) =>
        file.exists_before
          ? file.before_digest !== undefined
          : file.before_digest === undefined,
      ),
    "invalid_before_digest",
  )
  .refine(
    (batch) =>
      batch.rollback === undefined ||
      batch.rollback.restore_count +
        batch.rollback.keep_count +
        batch.rollback.not_applied_count ===
        batch.files.length,
    "invalid_rollback_count",
  )
  .refine(
    (batch) =>
      batch.rollback === undefined ||
      (batch.rollback.state === "rolled_back"
        ? batch.rollback.keep_count === 0
        : batch.rollback.keep_count > 0),
    "invalid_rollback_state",
  );
export interface WorkspacePatchFile {
  readonly path: string;
  readonly exists_before: boolean;
  readonly before_digest?: string | undefined;
  readonly after_digest: string;
  readonly state: WorkspacePatchFileState;
}

/** 准备阶段的逐文件声明：只有路径、存在性与前后摘要，没有阶段。 */
export const workspacePatchPrepareFileSchema = z.strictObject({
  path: resourceRelativePathSchema,
  exists_before: z.boolean(),
  before_digest: resourceDigestSchema.optional(),
  after_digest: resourceDigestSchema,
});
export type WorkspacePatchPrepareFile = z.infer<
  typeof workspacePatchPrepareFileSchema
>;

/**
 * 准备批次（§6.3 第 1 点）：宿主已在独立暂存区生成完整目标字节后，
 * 先持久登记本批意图，再进入替换阶段。
 *
 * 登记失败时目标工作区零写入；这里不接收字节，也不写暂存区。
 */
export const workspacePatchPrepareInputSchema = z
  .strictObject({
    batch_id: z
      .string()
      .regex(/^[a-z0-9][a-z0-9._-]{0,63}$/u, "invalid_batch_id"),
    approval_digest: resourceDigestSchema,
    policy_digest: resourceDigestSchema,
    baseline_digest: resourceDigestSchema,
    files: z
      .array(workspacePatchPrepareFileSchema)
      .min(1)
      .max(WORKSPACE_PATCH_MAX_FILES),
  })
  .refine(
    (input) =>
      new Set(input.files.map((file) => file.path)).size === input.files.length,
    "duplicate_path",
  )
  .refine(
    (input) =>
      input.files.every((file) =>
        file.exists_before
          ? file.before_digest !== undefined
          : file.before_digest === undefined,
      ),
    "invalid_before_digest",
  );
export type WorkspacePatchPrepareInput = z.infer<
  typeof workspacePatchPrepareInputSchema
>;

export type WorkspacePatchPrepareResult =
  | {
      readonly outcome: "prepared";
      readonly batch_id: string;
      readonly file_count: number;
      /** 准备只登记意图：不替换文件、不写暂存区。 */
      readonly writes: "none";
      readonly grants: "none";
      readonly real_execution: "not_run";
    }
  | {
      readonly outcome: "rejected";
      readonly batch_id: string;
      readonly reason: "batch_exists" | "capacity_exceeded";
    };

export interface WorkspacePatchRollback {
  readonly state: WorkspaceRollbackState;
  readonly restore_count: number;
  readonly keep_count: number;
  readonly not_applied_count: number;
  readonly recorded_at: string;
}

export interface WorkspacePatchResolution {
  readonly action: WorkspaceResolutionAction;
  readonly reapproval_required: boolean;
  readonly recorded_at: string;
}

export interface WorkspacePatchBatch {
  readonly batch_id: string;
  readonly approval_digest: string;
  readonly policy_digest: string;
  readonly baseline_digest: string;
  readonly state: WorkspacePatchState;
  readonly files: readonly WorkspacePatchFile[];
  readonly rollback?: WorkspacePatchRollback | undefined;
  readonly resolution?: WorkspacePatchResolution | undefined;
  readonly recorded_at: string;
  readonly synthetic: true;
}

/**
 * 逐文件阶段登记（§6.3 第 2 点）：只允许按顺序推进，不回退阶段。
 *
 * 必须携带宿主在提交该文件后观察到的当前字节摘要：服务据此核对确实等于
 * 本批 after 字节，避免未替换就标记 `applied`。
 */
export const workspacePatchFileStageInputSchema = z.strictObject({
  batch_id: z
    .string()
    .regex(/^[a-z0-9][a-z0-9._-]{0,63}$/u, "invalid_batch_id"),
  path: resourceRelativePathSchema,
  /** 提交后实际字节摘要；缺失即视为无法确认，拒绝推进。 */
  observed_digest: resourceDigestSchema,
});
export type WorkspacePatchFileStageInput = z.infer<
  typeof workspacePatchFileStageInputSchema
>;

/** 观察到的当前字节摘要；`absent` 表示文件不存在。 */
export const workspacePatchObservationSchema = z.strictObject({
  path: resourceRelativePathSchema,
  digest: resourceDigestSchema.optional(),
});
export type WorkspacePatchObservation = z.infer<
  typeof workspacePatchObservationSchema
>;

/**
 * 观察清单：同一路径不得出现两次。
 *
 * 重复路径会让判定按数组顺序取最后一条，等于用顺序悄悄消解冲突证据；
 * 这里直接拒绝，要求宿主给出唯一观察。
 */
const workspacePatchObservationsSchema = z
  .array(workspacePatchObservationSchema)
  .max(WORKSPACE_PATCH_MAX_FILES)
  .refine(
    (observations) =>
      new Set(observations.map((item) => item.path)).size ===
      observations.length,
    "duplicate_observation",
  );

/** 中断原因：只有外部编辑/写入失败需要人工恢复，其余按普通中断处理。 */
export const WORKSPACE_INTERRUPT_REASONS = [
  "external_edit",
  "write_failed",
  "host_shutdown",
] as const;
export type WorkspaceInterruptReason =
  (typeof WORKSPACE_INTERRUPT_REASONS)[number];

export const workspacePatchInterruptInputSchema = z.strictObject({
  batch_id: z
    .string()
    .regex(/^[a-z0-9][a-z0-9._-]{0,63}$/u, "invalid_batch_id"),
  reason: z.enum(WORKSPACE_INTERRUPT_REASONS),
});
export type WorkspacePatchInterruptInput = z.infer<
  typeof workspacePatchInterruptInputSchema
>;

/** 中断结果：只记录中断状态，不执行恢复、回退或重放。 */
export type WorkspaceInterruptResult =
  | {
      readonly outcome: "interrupted" | "recovery_required";
      readonly batch_id: string;
      readonly reason: WorkspaceInterruptReason;
      readonly applied_files: number;
      readonly pending_files: number;
      readonly reapply: "not_run";
      readonly grants: "none";
      readonly real_execution: "not_run";
    }
  | {
      readonly outcome: "rejected";
      readonly batch_id: string;
      readonly reason:
        | "unknown_batch"
        | "batch_already_interrupted"
        | "batch_already_applied"
        | "already_rolled_back";
    };

export const workspacePatchBatchRefSchema = z.strictObject({
  batch_id: z
    .string()
    .regex(/^[a-z0-9][a-z0-9._-]{0,63}$/u, "invalid_batch_id"),
});

/** 恢复/回退输入：批次标识 + 宿主观察到的当前字节摘要。 */
export const workspacePatchAssessInputSchema = z.strictObject({
  batch_id: z
    .string()
    .regex(/^[a-z0-9][a-z0-9._-]{0,63}$/u, "invalid_batch_id"),
  observations: workspacePatchObservationsSchema,
});
export type WorkspacePatchAssessInput = z.infer<
  typeof workspacePatchAssessInputSchema
>;
export type WorkspacePatchBatchRef = z.infer<
  typeof workspacePatchBatchRefSchema
>;

export const workspacePatchResolutionInputSchema = z.strictObject({
  batch_id: z
    .string()
    .regex(/^[a-z0-9][a-z0-9._-]{0,63}$/u, "invalid_batch_id"),
  action: z.enum(WORKSPACE_RESOLUTION_ACTIONS),
  /** 当前批准与策略：与原批次不一致即派生 `reapproval_required`。 */
  approval_digest: resourceDigestSchema,
  policy_digest: resourceDigestSchema,
});
export type WorkspacePatchResolutionInput = z.infer<
  typeof workspacePatchResolutionInputSchema
>;

export interface WorkspaceResolutionFinding {
  readonly batch_id: string;
  readonly action: WorkspaceResolutionAction;
  /** 原批准或策略已变化时，任何继续推进都必须重新批准。 */
  readonly reapproval_required: boolean;
  /** 处置只登记结论：不重放补丁、不写入文件。 */
  readonly reapply: "not_run";
  readonly grants: "none";
  readonly real_execution: "not_run";
}

export type WorkspaceResolutionResult =
  | {
      readonly outcome: "recorded";
      readonly batch_id: string;
      readonly action: WorkspaceResolutionAction;
      /** 由原批准/当前策略摘要派生；记录事实，不改写批准。 */
      readonly reapproval_required: boolean;
      readonly grants: "none";
      readonly real_execution: "not_run";
    }
  | {
      readonly outcome: "rejected";
      readonly batch_id: string;
      readonly reason:
        | "unknown_batch"
        | "batch_not_interrupted"
        | "already_resolved"
        | "already_rolled_back";
    };

/** 预检输入：批次标识、当前批准/策略/基线与宿主观察的当前字节。 */
export const workspacePatchPreflightInputSchema = z.strictObject({
  batch_id: z
    .string()
    .regex(/^[a-z0-9][a-z0-9._-]{0,63}$/u, "invalid_batch_id"),
  approval_digest: resourceDigestSchema,
  policy_digest: resourceDigestSchema,
  baseline_digest: resourceDigestSchema,
  observations: workspacePatchObservationsSchema,
});
export type WorkspacePatchPreflightInput = z.infer<
  typeof workspacePatchPreflightInputSchema
>;

export const WORKSPACE_PREFLIGHT_REASONS = [
  "baseline_mismatch",
  "approval_mismatch",
  "policy_mismatch",
  "external_edit",
  "batch_not_prepared",
  "already_rolled_back",
] as const;
export type WorkspacePreflightReason =
  (typeof WORKSPACE_PREFLIGHT_REASONS)[number];

/**
 * 预检结论：任一冲突即整批零写入。
 *
 * 写锁只能约束合作写者、不能阻止用户编辑器，因此预检通过也不代表之后
 * 不会被外部修改；替换阶段仍须逐文件复核。
 */
export interface WorkspacePatchPreflightFinding {
  readonly batch_id: string;
  readonly outcome: "ready" | "blocked";
  readonly reason?: WorkspacePreflightReason | undefined;
  /** 冲突文件清单：仅 external_edit 时非空。 */
  readonly conflicts: readonly string[];
  /** 预检不写入任何字节；通过也只授予“可以尝试替换”。 */
  readonly writes: "none";
  readonly grants: "none";
  readonly real_execution: "not_run";
}

/** 恢复判定：每个文件只可能是未应用、已应用、后续修改或无法确认。 */
export const WORKSPACE_RECOVERY_FILE_STATES = [
  "not_applied",
  "applied",
  "modified",
  /** 缺少该文件的观察：不能推断任何状态，必须人工核对。 */
  "unknown",
] as const;
export type WorkspaceRecoveryFileState =
  (typeof WORKSPACE_RECOVERY_FILE_STATES)[number];

export interface WorkspaceRecoveryFileFinding {
  readonly path: string;
  readonly state: WorkspaceRecoveryFileState;
  /** `modified` 或 `unknown` 时必须人工核对，不猜测用户意图。 */
  readonly needs_review: boolean;
}

export interface WorkspaceRecoveryFinding {
  readonly batch_id: string;
  /** `not_interrupted` 表示该批次并非中断态，不做恢复判定。 */
  readonly state: "interrupted" | "recovery_required" | "not_interrupted";
  readonly files: readonly WorkspaceRecoveryFileFinding[];
  readonly not_applied: number;
  readonly applied: number;
  readonly modified: number;
  /** 缺少观察、无法确认的文件数；非零即需人工补齐观察。 */
  readonly unknown: number;
  /** 恢复不重新执行补丁；这里恒为 `not_run`。 */
  readonly reapply: "not_run";
  readonly grants: "none";
}

/** 回退判定：只有仍为 after 的文件可还原。 */
export interface WorkspaceRollbackFinding {
  readonly batch_id: string;
  readonly state: WorkspaceRollbackState;
  readonly restore: readonly string[];
  /** 用户已修改：保留并报告，不猜测意图。 */
  readonly keep_modified: readonly string[];
  /** 本批从未应用：仍为 before，无需还原，也不算“被阻止”。 */
  readonly not_applied: readonly string[];
  /** 缺少观察、无法确认：必须人工补齐，不能默认可还原或未应用。 */
  readonly unknown: readonly string[];
  /** 回退不操作 git，也不撤回远端效果。 */
  readonly git_operations: "none";
  readonly grants: "none";
}

export interface WorkspacePatchBatchView {
  readonly batch_id: string;
  readonly state: WorkspacePatchState;
  readonly file_count: number;
  readonly applied_files: number;
  readonly pending_files: number;
  readonly rollback_state?: WorkspaceRollbackState | undefined;
  readonly rollback_restore?: number | undefined;
  readonly rollback_keep?: number | undefined;
  readonly rollback_not_applied?: number | undefined;
  readonly resolution_action?: WorkspaceResolutionAction | undefined;
  readonly reapproval_required?: boolean | undefined;
  readonly grants: "none";
  readonly real_execution: "not_run";
}

export interface WorkspacePatchListView {
  readonly batches: readonly WorkspacePatchBatchView[];
  readonly total: number;
  readonly applied: number;
  readonly interrupted: number;
  readonly real_execution: "not_run";
  readonly synthetic: true;
}

export const WORKSPACE_PATCH_REJECTION_REASONS = [
  "batch_mismatch",
  "duplicate_path",
  "invalid_before_digest",
  "unknown_batch",
  "file_not_in_batch",
  "stage_regression",
  "already_rolled_back",
  "nothing_applied",
  "incomplete_observation",
  "batch_not_applying",
  "batch_already_interrupted",
  "stage_digest_mismatch",
] as const;
export type WorkspacePatchRejectionReason =
  (typeof WORKSPACE_PATCH_REJECTION_REASONS)[number];

export type WorkspacePatchStageResult =
  | {
      readonly outcome: "applying" | "applied";
      readonly batch_id: string;
      readonly path: string;
      readonly applied_files: number;
      readonly pending_files: number;
      readonly real_execution: "not_run";
    }
  | {
      readonly outcome: "rejected";
      readonly batch_id: string;
      readonly reason: WorkspacePatchRejectionReason;
    };

export type WorkspaceRollbackResult =
  | {
      readonly outcome: WorkspaceRollbackState;
      readonly batch_id: string;
      readonly restore: readonly string[];
      readonly keep_modified: readonly string[];
      /** 本批从未应用的文件：无需还原，不计入“被阻止”。 */
      readonly not_applied: readonly string[];
      /** 缺少观察、无法确认的文件：需人工补齐后再判定。 */
      readonly unknown: readonly string[];
      readonly git_operations: "none";
      readonly real_execution: "not_run";
    }
  | {
      readonly outcome: "rejected";
      readonly batch_id: string;
      readonly reason: WorkspacePatchRejectionReason;
    };
