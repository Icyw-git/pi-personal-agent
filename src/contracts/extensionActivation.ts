/**
 * LATER-03 / S1-c 切片 1：A 级扩展槽位激活的离线契约。
 *
 * 本切片只定义激活意图、槽位快照切换与崩溃窗口结算的声明与纯规则：
 * - 槽位由宿主显式登记目标工件与批准摘要；持久快照是版本选择的权威状态；
 * - 意图由调用方声明，目标 generation 由规则派生（旧 +1），不接受客户端指定；
 * - 结算以持久快照为准，调用方只能报告实例装载情况。
 *
 * 不安装工件、不启动实例、不执行任务，也不接触 B/C 级扩展。
 */

import { z } from "zod";
import {
  resourceDigestSchema,
  resourceIdentifierSchema,
} from "./resources.js";

const CONTROL_CHARACTER_PATTERN = /[\u0000-\u001f\u007f]/u;
const INTENT_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/u;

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

/** A 级为声明式扩展；B/C 级在本切片只登记等级，不允许激活。 */
export const EXTENSION_LEVELS = ["A", "B", "C"] as const;
export type ExtensionLevel = (typeof EXTENSION_LEVELS)[number];

/** 首版只开放 A 级；B/C 级必须留在本机人工审查。 */
export const EXTENSION_ACTIVATION_ALLOWED_LEVELS = ["A"] as const;

export const EXTENSION_MAX_GENERATION = 1_000_000;

/** 停用原因：健康失败或人工停用；都只停新接单，不改快照。 */
export const EXTENSION_DISABLE_REASONS = ["health_failure", "manual"] as const;
export type ExtensionDisableReason =
  (typeof EXTENSION_DISABLE_REASONS)[number];

export const extensionDisableInputSchema = z.strictObject({
  slot_id: resourceIdentifierSchema,
  reason: z.enum(EXTENSION_DISABLE_REASONS),
});
export type ExtensionDisableInput = z.infer<
  typeof extensionDisableInputSchema
>;

/** 停用结果只记录新接单已停；不停止实例、不改快照、不回滚任务。 */
export type ExtensionDisableResult =
  | {
      readonly outcome: "disabled";
      readonly slot_id: string;
      readonly generation: number;
      readonly reason: ExtensionDisableReason;
      readonly disabled_at: string;
      readonly execution: "not_run";
      readonly synthetic: true;
    }
  | {
      readonly outcome: "rejected";
      readonly slot_id: string;
      readonly reason: "not_active" | "already_disabled";
    };

/** 恢复接单：只清除停用标记，不重新切换版本、不恢复权限。 */
export type ExtensionResumeResult =
  | {
      readonly outcome: "resumed";
      readonly slot_id: string;
      readonly generation: number;
      readonly execution: "not_run";
      readonly synthetic: true;
    }
  | {
      readonly outcome: "rejected";
      readonly slot_id: string;
      readonly reason: "not_disabled";
    };

/** 宿主可登记的槽位上限。 */
export const EXTENSION_MAX_SLOTS = 16;
/** 每个槽位保留的有界意图历史；超限拒绝新意图，不淘汰未结算记录。 */
export const EXTENSION_MAX_RECORDS = 32;

/**
 * 宿主登记的槽位目标：激活只能命中 `approved_*` 描述的已批准工件。
 *
 * `generation` 与当前工件不在这里登记，而是来自持久快照；登记表只描述
 * “可以切到哪个已批准版本”。`permission_digest` 固定该工件的权限快照，
 * 回退时只允许切回权限集合未扩大的旧工件。
 *
 * `rollback_*` 为可选：宿主显式重新登记一个可回退的历史工件。未登记时
 * 该槽位不可回退，避免把任意旧摘要当成回退目标。权限兼容与依赖有效必须
 * 由宿主显式声明为 true；缺省或 false 都失败关闭，不自动恢复旧权限。
 */
export const extensionSlotTargetSchema = z
  .strictObject({
    slot_id: resourceIdentifierSchema,
    level: z.enum(EXTENSION_LEVELS),
    approved_artifact_id: resourceIdentifierSchema,
    approved_artifact_digest: resourceDigestSchema,
    /** 该批准记录自身的摘要；批准不随版本转移。 */
    approval_digest: resourceDigestSchema,
    rollback_artifact_id: resourceIdentifierSchema.optional(),
    rollback_artifact_digest: resourceDigestSchema.optional(),
    rollback_approval_digest: resourceDigestSchema.optional(),
    rollback_permissions_compatible: z.boolean().optional(),
    rollback_dependencies_valid: z.boolean().optional(),
  })
  .refine(
    (target) => {
      const fields = [
        target.rollback_artifact_id,
        target.rollback_artifact_digest,
        target.rollback_approval_digest,
        target.rollback_permissions_compatible,
        target.rollback_dependencies_valid,
      ];
      const present = fields.filter((value) => value !== undefined).length;
      return present === 0 || present === fields.length;
    },
    "invalid_rollback_binding",
  );
export type ExtensionSlotTarget = z.infer<typeof extensionSlotTargetSchema>;

export const extensionSlotTargetsSchema = z
  .array(extensionSlotTargetSchema)
  .max(EXTENSION_MAX_SLOTS);

/** 组合后的槽位声明：持久快照 + 已批准目标；只用于纯规则校验。 */
export const extensionSlotSchema = z
  .strictObject({
    slot_id: resourceIdentifierSchema,
    level: z.enum(EXTENSION_LEVELS),
    generation: z.number().int().min(0).max(EXTENSION_MAX_GENERATION),
    current_artifact_id: resourceIdentifierSchema.optional(),
    current_artifact_digest: resourceDigestSchema.optional(),
    approved_artifact_id: resourceIdentifierSchema,
    approved_artifact_digest: resourceDigestSchema,
    approval_digest: resourceDigestSchema,
  })
  .refine(
    (slot) =>
      slot.generation === 0
        ? slot.current_artifact_id === undefined &&
          slot.current_artifact_digest === undefined
        : slot.current_artifact_id !== undefined &&
          slot.current_artifact_digest !== undefined,
    "invalid_slot_binding",
  );
export type ExtensionSlotDeclaration = z.infer<typeof extensionSlotSchema>;

export const extensionActivationIntentSchema = z.strictObject({
  intent_id: z.string().regex(INTENT_ID_PATTERN, "invalid_intent_id"),
  slot_id: resourceIdentifierSchema,
  level: z.enum(EXTENSION_LEVELS),
  artifact_id: resourceIdentifierSchema,
  artifact_digest: resourceDigestSchema,
  approval_digest: resourceDigestSchema,
  /** 调用方看到的旧 generation；与持久快照不符即 CAS 失败。 */
  expected_generation: z.number().int().min(0).max(EXTENSION_MAX_GENERATION),
  requested_at: safeText(64),
  synthetic: z.literal(true),
});
export type ExtensionActivationIntent = z.infer<
  typeof extensionActivationIntentSchema
>;

export const EXTENSION_ACTIVATION_REJECTION_REASONS = [
  "slot_mismatch",
  "level_not_allowed",
  "artifact_mismatch",
  "approval_mismatch",
  "approval_unverified",
  "generation_conflict",
  "already_current",
  "pending_intent",
  "slot_disabled",
  "acceptance_required",
] as const;
export type ExtensionActivationRejectionReason =
  (typeof EXTENSION_ACTIVATION_REJECTION_REASONS)[number];

/**
 * 意图被接受只表示“允许在同一事务内落 intent 并 CAS 切换快照”，
 * 不表示实例已装载或已运行。
 */
export type ExtensionActivationPlan =
  | {
      readonly outcome: "accepted";
      readonly intent_id: string;
      readonly slot_id: string;
      readonly level: ExtensionLevel;
      readonly artifact_id: string;
      readonly artifact_digest: string;
      readonly approval_digest: string;
      readonly expected_generation: number;
      readonly target_generation: number;
      /** 计划阶段；落库并切换后记录为 `switched`。 */
      readonly state: "intent_recorded";
      readonly grants: "switch_snapshot";
      readonly execution: "not_run";
      readonly synthetic: true;
    }
  | {
      readonly outcome: "rejected";
      readonly intent_id: string;
      readonly slot_id: string;
      readonly reason: ExtensionActivationRejectionReason;
    };

/**
 * 回退意图：只声明“切回宿主已重新登记的旧工件”，不接受任意摘要。
 * `expected_generation` 仍是当前快照 generation，目标同样为旧值 +1。
 */
export const extensionRollbackIntentSchema = z.strictObject({
  intent_id: z.string().regex(INTENT_ID_PATTERN, "invalid_intent_id"),
  slot_id: resourceIdentifierSchema,
  /** 调用方认为当前在用的工件；必须与快照一致，避免回退错版本。 */
  current_artifact_digest: resourceDigestSchema,
  expected_generation: z.number().int().min(1).max(EXTENSION_MAX_GENERATION),
  requested_at: safeText(64),
  synthetic: z.literal(true),
});
export type ExtensionRollbackIntent = z.infer<
  typeof extensionRollbackIntentSchema
>;

export const EXTENSION_ROLLBACK_REJECTION_REASONS = [
  "slot_mismatch",
  "level_not_allowed",
  "rollback_not_registered",
  "current_artifact_mismatch",
  "generation_conflict",
  "permissions_incompatible",
  "dependencies_invalid",
  "not_active",
  "pending_intent",
  "slot_disabled",
  "approval_unverified",
] as const;
export type ExtensionRollbackRejectionReason =
  (typeof EXTENSION_ROLLBACK_REJECTION_REASONS)[number];

/** 回退接受只表示“快照已切回旧工件”，不表示实例已装载或权限已恢复。 */
export type ExtensionRollbackResult =
  | {
      readonly outcome: "switched";
      readonly intent_id: string;
      readonly slot_id: string;
      readonly artifact_id: string;
      readonly artifact_digest: string;
      readonly previous_generation: number;
      readonly generation: number;
      readonly state: "switched";
      readonly grants: "switch_snapshot";
      readonly permissions: "unchanged";
      readonly execution: "not_run";
      readonly synthetic: true;
    }
  | {
      readonly outcome: "rejected";
      readonly intent_id: string;
      readonly slot_id: string;
      readonly reason: ExtensionRollbackRejectionReason;
    };

/** 激活记录阶段；`switched` 之后仍等待实例就绪，`active` 才完成结算。 */
export const EXTENSION_ACTIVATION_STATES = [
  "intent_recorded",
  "switched",
  "active",
  "not_switched",
  "superseded",
  "manual_review",
] as const;
export type ExtensionActivationState =
  (typeof EXTENSION_ACTIVATION_STATES)[number];

/** 每个槽位保留的在途任务固定记录上限；超限拒绝新任务。 */
export const EXTENSION_MAX_TASK_PINS = 64;

/**
 * 在途任务固定：任务开始时绑定当时快照的 generation 与工件。
 *
 * 切换后新任务使用新快照，旧任务继续按固定版本运行；旧批准不转移到新版本。
 */
export const extensionTaskPinSchema = z.strictObject({
  task_id: z.string().regex(INTENT_ID_PATTERN, "invalid_task_id"),
  generation: z.number().int().min(1).max(EXTENSION_MAX_GENERATION),
  artifact_id: resourceIdentifierSchema,
  artifact_digest: resourceDigestSchema,
  pinned_at: safeText(64),
  /** 只在任务结束后填写；未填写即为在途。 */
  released_at: safeText(64).optional(),
});
export type ExtensionTaskPin = z.infer<typeof extensionTaskPinSchema>;

export const extensionPinTaskInputSchema = z.strictObject({
  task_id: z.string().regex(INTENT_ID_PATTERN, "invalid_task_id"),
  slot_id: resourceIdentifierSchema,
});
export type ExtensionPinTaskInput = z.infer<typeof extensionPinTaskInputSchema>;

export const extensionReleaseTaskInputSchema = z.strictObject({
  task_id: z.string().regex(INTENT_ID_PATTERN, "invalid_task_id"),
  slot_id: resourceIdentifierSchema,
});
export type ExtensionReleaseTaskInput = z.infer<
  typeof extensionReleaseTaskInputSchema
>;

export const EXTENSION_PIN_REJECTION_REASONS = [
  "slot_mismatch",
  "level_not_allowed",
  "not_active",
  "duplicate_task",
  "capacity_exceeded",
  "slot_disabled",
] as const;
export type ExtensionPinRejectionReason =
  (typeof EXTENSION_PIN_REJECTION_REASONS)[number];

/** 固定结果只记录版本绑定；不启动任务、不执行扩展。 */
export type ExtensionPinResult =
  | {
      readonly outcome: "pinned";
      readonly task_id: string;
      readonly slot_id: string;
      readonly generation: number;
      readonly artifact_id: string;
      readonly artifact_digest: string;
      readonly execution: "not_run";
      readonly synthetic: true;
    }
  | {
      readonly outcome: "rejected";
      readonly task_id: string;
      readonly slot_id: string;
      readonly reason: ExtensionPinRejectionReason;
    };

/** 释放只标记任务结束；不核对任务结果，也不改变快照。 */
export type ExtensionReleaseResult =
  | {
      readonly outcome: "released";
      readonly task_id: string;
      readonly slot_id: string;
      readonly generation: number;
      readonly execution: "not_run";
      readonly synthetic: true;
    }
  | {
      readonly outcome: "rejected";
      readonly task_id: string;
      readonly slot_id: string;
      readonly reason: "unknown_task" | "already_released";
    };

export const EXTENSION_SETTLEMENT_REASONS = [
  "snapshot_not_switched",
  "awaiting_instance_ready",
  "instance_ready",
  "superseded_by_other_generation",
  "artifact_mismatch",
  "artifact_missing",
  "instance_version_unknown",
  "already_settled",
] as const;
export type ExtensionSettlementReason =
  (typeof EXTENSION_SETTLEMENT_REASONS)[number];

/**
 * 记录的操作种类：激活与回退都会切换快照，但审计上必须可区分。
 * 旧行缺省按 `activate` 读取。
 */
export const EXTENSION_RECORD_OPERATIONS = ["activate", "rollback"] as const;
export type ExtensionRecordOperation =
  (typeof EXTENSION_RECORD_OPERATIONS)[number];

/** 已落盘的激活记录；槽位快照才是版本选择的权威状态。 */
export interface ExtensionActivationRecord {
  readonly intent_id: string;
  readonly slot_id: string;
  readonly level: ExtensionLevel;
  readonly artifact_id: string;
  readonly artifact_digest: string;
  readonly approval_digest: string;
  readonly expected_generation: number;
  readonly target_generation: number;
  readonly state: ExtensionActivationState;
  readonly recorded_at: string;
  readonly settled_at?: string | undefined;
  /** §9.1 ActivationRecord：本次是激活还是精确回退。 */
  readonly operation?: ExtensionRecordOperation | undefined;
  /** §9.1 ActivationRecord：结算结论的固定原因；未结算或缺省。 */
  readonly settlement_reason?: ExtensionSettlementReason | undefined;
}

export const extensionActivationRecordSchema = z.strictObject({
  intent_id: z.string().regex(INTENT_ID_PATTERN, "invalid_intent_id"),
  slot_id: resourceIdentifierSchema,
  level: z.enum(EXTENSION_LEVELS),
  artifact_id: resourceIdentifierSchema,
  artifact_digest: resourceDigestSchema,
  approval_digest: resourceDigestSchema,
  expected_generation: z.number().int().min(0).max(EXTENSION_MAX_GENERATION),
  target_generation: z.number().int().min(1).max(EXTENSION_MAX_GENERATION),
  state: z.enum(EXTENSION_ACTIVATION_STATES),
  recorded_at: safeText(64),
  settled_at: safeText(64).optional(),
  operation: z.enum(EXTENSION_RECORD_OPERATIONS).optional(),
  settlement_reason: z.enum(EXTENSION_SETTLEMENT_REASONS).optional(),
});

/** 持久化槽位状态：权威快照 + 有界意图历史。 */
export const extensionSlotStateSchema = z
  .strictObject({
    slot_id: resourceIdentifierSchema,
    level: z.enum(EXTENSION_LEVELS),
    generation: z.number().int().min(0).max(EXTENSION_MAX_GENERATION),
    /**
     * 状态并发控制版本：每次写入 +1，与 `generation`（版本选择）独立。
     *
     * 停用、结算、任务固定不改变工件 generation，若只用 generation 做 CAS，
     * 旧实例可用同一 generation 覆盖整行；旧记录缺省为 0。
     */
    revision: z.number().int().min(0).max(EXTENSION_MAX_GENERATION).optional().default(0),
    artifact_id: resourceIdentifierSchema.optional(),
    artifact_digest: resourceDigestSchema.optional(),
    approval_digest: resourceDigestSchema.optional(),
    records: z.array(extensionActivationRecordSchema).max(EXTENSION_MAX_RECORDS),
    /** 停用标记：只停新接单，快照与意图历史不变。 */
    disabled_reason: z.enum(EXTENSION_DISABLE_REASONS).optional(),
    disabled_at: safeText(64).optional(),
    /** 在途任务固定；旧记录缺省按空列表加载。 */
    tasks: z
      .array(extensionTaskPinSchema)
      .max(EXTENSION_MAX_TASK_PINS)
      .optional()
      .default([]),
  })
  .refine(
    (state) =>
      state.generation === 0
        ? state.artifact_id === undefined &&
          state.artifact_digest === undefined
        : state.artifact_id !== undefined &&
          state.artifact_digest !== undefined,
    "invalid_slot_binding",
  );

/** 持久槽位状态（只读视图）；`records` 按时间顺序保留有界意图历史。 */
export interface ExtensionSlotState {
  readonly slot_id: string;
  readonly level: ExtensionLevel;
  readonly generation: number;
  /** 状态并发控制版本；与 `generation` 独立，每次写入 +1。 */
  readonly revision: number;
  readonly artifact_id?: string | undefined;
  readonly artifact_digest?: string | undefined;
  readonly approval_digest?: string | undefined;
  readonly records: readonly ExtensionActivationRecord[];
  readonly disabled_reason?: ExtensionDisableReason | undefined;
  readonly disabled_at?: string | undefined;
  readonly tasks: readonly ExtensionTaskPin[];
}

/** 持久快照：只含版本选择，不含实例状态。 */
export interface ExtensionSnapshot {
  readonly generation: number;
  readonly artifact_id?: string | undefined;
  readonly artifact_digest?: string | undefined;
}

/**
 * 调用方只能报告实例装载情况；快照 generation 与工件摘要由持久存储提供，
 * 不接受客户端自报“已切换”。
 */
export const EXTENSION_INSTANCE_STATES = [
  "absent",
  "unknown",
  "loaded_ready",
  "loaded_other",
] as const;
export type ExtensionInstanceState =
  (typeof EXTENSION_INSTANCE_STATES)[number];

export const extensionSettlementInputSchema = z.strictObject({
  intent_id: z.string().regex(INTENT_ID_PATTERN, "invalid_intent_id"),
  instance: z.enum(EXTENSION_INSTANCE_STATES),
});
export type ExtensionSettlementInput = z.infer<
  typeof extensionSettlementInputSchema
>;

export const extensionSlotRefSchema = z.strictObject({
  slot_id: resourceIdentifierSchema,
});
export type ExtensionSlotRef = z.infer<typeof extensionSlotRefSchema>;

/**
 * 结算结果：只有 `active` 表示目标版本已就绪。
 * `switched` 表示快照已切换但实例未确认，必须先核对在途请求。
 */
export type ExtensionSettlement =
  | {
      readonly outcome: "not_switched";
      readonly reason: "snapshot_not_switched";
    }
  | {
      readonly outcome: "switched";
      readonly reason: "awaiting_instance_ready";
    }
  | { readonly outcome: "active"; readonly reason: "instance_ready" }
  | {
      readonly outcome: "superseded";
      readonly reason: "superseded_by_other_generation";
    }
  | {
      readonly outcome: "manual_review";
      readonly reason:
        | "artifact_mismatch"
        | "artifact_missing"
        | "instance_version_unknown";
    }
  | { readonly outcome: "rejected"; readonly reason: "already_settled" };

export type ExtensionActivationResult =
  | {
      readonly outcome: "switched";
      readonly intent_id: string;
      readonly slot_id: string;
      readonly artifact_id: string;
      readonly artifact_digest: string;
      readonly previous_generation: number;
      readonly generation: number;
      readonly state: "switched";
      readonly grants: "switch_snapshot";
      readonly execution: "not_run";
      readonly synthetic: true;
    }
  | {
      readonly outcome: "rejected";
      readonly intent_id: string;
      readonly slot_id: string;
      readonly reason: ExtensionActivationRejectionReason;
    };

export type ExtensionSettlementResult =
  | {
      readonly outcome: Exclude<ExtensionSettlement["outcome"], "rejected">;
      readonly intent_id: string;
      readonly slot_id: string;
      readonly generation: number;
      readonly state: ExtensionActivationState;
      readonly reason: Exclude<ExtensionSettlementReason, "already_settled">;
      readonly settled_at?: string | undefined;
      readonly execution: "not_run";
      readonly synthetic: true;
    }
  | {
      readonly outcome: "rejected";
      readonly intent_id: string;
      readonly slot_id: string;
      readonly reason: "already_settled";
    };

export interface ExtensionActivationView {
  readonly slot_id: string;
  readonly level: ExtensionLevel;
  readonly generation: number;
  readonly artifact_id?: string | undefined;
  /** `none` 表示槽位尚未启用任何工件。 */
  readonly state:
    | "none"
    | "active"
    | "intent_recorded"
    | "switched"
    | "not_switched"
    | "superseded"
    | "manual_review";
  readonly pending_intent_id?: string | undefined;
  readonly settled_at?: string | undefined;
  /** §9.1：最近一次记录是激活还是精确回退；旧记录缺省按 `activate`。 */
  readonly operation?: ExtensionRecordOperation | undefined;
  /** §9.1：最近一次结算结论的固定原因。 */
  readonly settlement_reason?: ExtensionSettlementReason | undefined;
  /** 在途任务数：这些任务固定当前 generation，切换不影响它们。 */
  readonly pinned_tasks: number;
  /** 停用标记：存在时新任务与切换都被拒绝。 */
  readonly disabled_reason?: ExtensionDisableReason | undefined;
  /** 只读视图；不授予切换、安装或执行。 */
  readonly grants: "none";
}

/**
 * 保留策略：只有人工清理，自动删除恒为 0。
 * 未决意图、在途任务与停用记录必须保留，避免崩溃后无法核对。
 */
export const EXTENSION_RETENTION_POLICIES = ["manual_only"] as const;
export type ExtensionRetentionPolicy =
  (typeof EXTENSION_RETENTION_POLICIES)[number];

/** 单槽位保留摘要：只含计数与时间，不含任务内容或工件正文。 */
export interface ExtensionRetentionSlot {
  readonly slot_id: string;
  readonly generation: number;
  readonly intents: number;
  readonly unsettled_intents: number;
  readonly tasks_in_flight: number;
  readonly tasks_released: number;
  readonly disabled: boolean;
  /** 存在未决意图、在途任务或停用标记时必须保留。 */
  readonly must_keep: boolean;
  readonly oldest_record_at?: string | undefined;
  readonly newest_record_at?: string | undefined;
}

export interface ExtensionRetentionView {
  readonly slots: readonly ExtensionRetentionSlot[];
  readonly intents: number;
  readonly unsettled_intents: number;
  readonly tasks_in_flight: number;
  /** 固定策略：不自动删除任何记录。 */
  readonly policy: "manual_only";
  readonly auto_deleted: 0;
  readonly real_execution: "not_run";
  readonly synthetic: true;
}

/** 在途任务只读处置：旧版本可用则继续，不可用则转人工。 */
export const EXTENSION_TASK_DISPOSITIONS = [
  "no_action",
  "keep_old_version",
  "manual_review",
] as const;
export type ExtensionTaskDisposition =
  (typeof EXTENSION_TASK_DISPOSITIONS)[number];

export const EXTENSION_TASK_REASONS = [
  "released",
  "current_version",
  "old_version_available",
  "old_version_unregistered",
] as const;
export type ExtensionTaskReason =
  (typeof EXTENSION_TASK_REASONS)[number];

/**
 * 单条在途任务只读视图：绑定固定 generation 与工件，并给出处置建议。
 * 不读取任务内容、不调用连接器、不重发。
 */
export interface ExtensionPinnedTaskView {
  readonly task_id: string;
  readonly slot_id: string;
  readonly generation: number;
  readonly artifact_id: string;
  readonly artifact_digest: string;
  readonly pinned_at: string;
  readonly released_at?: string | undefined;
  /** 是否仍固定当前快照 generation 与工件。 */
  readonly current: boolean;
  readonly disposition: ExtensionTaskDisposition;
  readonly reason: ExtensionTaskReason;
  readonly grants: "none";
}

export interface ExtensionPinnedTaskListView {
  readonly tasks: readonly ExtensionPinnedTaskView[];
  readonly in_flight: number;
  readonly manual_review: number;
  readonly real_execution: "not_run";
  readonly synthetic: true;
}

export interface ExtensionActivationListView {
  readonly slots: readonly ExtensionActivationView[];
  readonly active: number;
  readonly pending: number;
  readonly manual_review: number;
  /** 所有槽位的在途任务固定总数。 */
  readonly pinned_tasks: number;
  /** 已停用（健康失败或人工）的槽位数。 */
  readonly disabled: number;
  readonly real_execution: "not_run";
  readonly synthetic: true;
}

/** 恢复核对的固定处置建议；只读结论，不执行停止、重试或切换。 */
export const EXTENSION_RECOVERY_ACTIONS = [
  "no_action",
  "resume_waiting_settlement",
  "manual_review",
  "stop_new_work",
] as const;
export type ExtensionRecoveryAction =
  (typeof EXTENSION_RECOVERY_ACTIONS)[number];

/** 单槽位恢复核对结论：按当前快照和相关激活记录给出处置建议。 */
export interface ExtensionRecoveryFinding {
  readonly slot_id: string;
  readonly level: ExtensionLevel;
  /** 当前持久快照。 */
  readonly generation: number;
  readonly artifact_id?: string | undefined;
  readonly intent_id?: string | undefined;
  /** 需等待或核对的意图所绑定的期望/目标 generation。 */
  readonly expected_generation?: number | undefined;
  readonly target_generation?: number | undefined;
  /**
   * §10.1：未结算意图是激活还是精确回退。
   *
   * 回退未结算与激活未结算的核对方向不同：前者要确认旧实例已退出、旧工件
   * 可用，后者要确认新实例装载。只读提示，不改变处置建议本身。
   */
  readonly pending_operation?: ExtensionRecordOperation | undefined;
  readonly action: ExtensionRecoveryAction;
  /** 固定原因码，便于只读核对与日志；不含路径或内容。 */
  readonly reason:
    | "no_pending_intent"
    | "settled"
    | "waiting_instance"
    | "instance_version_unknown"
    | "artifact_missing"
    | "artifact_mismatch"
    | "superseded"
    | "not_switched";
  /** 恢复核对不授予切换、安装或执行。 */
  readonly grants: "none";
}

export interface ExtensionRecoveryView {
  readonly findings: readonly ExtensionRecoveryFinding[];
  readonly waiting: number;
  readonly manual_review: number;
  readonly real_execution: "not_run";
  readonly synthetic: true;
}
