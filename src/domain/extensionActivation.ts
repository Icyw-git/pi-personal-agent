/**
 * LATER-03 / S1-c 切片 1：A 级扩展激活的纯规则。
 *
 * 只比较声明、摘要与持久快照，不安装工件、不切换真实指针、不启动实例：
 * - `planExtensionActivation` 校验等级、槽位、已批准工件与批准摘要，并按
 *   快照 generation 派生目标 generation；
 * - `settleExtensionActivation` 按持久记录、权威快照与实例装载情况结算
 *   崩溃窗口，只有快照为目标版本且实例确认装载同一工件才补写 active。
 */

import {
  EXTENSION_ACTIVATION_ALLOWED_LEVELS,
  type ExtensionActivationIntent,
  type ExtensionActivationPlan,
  type ExtensionActivationRecord,
  type ExtensionActivationRejectionReason,
  type ExtensionRecoveryFinding,
  type ExtensionRetentionSlot,
  type ExtensionInstanceState,
  type ExtensionPinRejectionReason,
  type ExtensionPinResult,
  type ExtensionPinnedTaskView,
  type ExtensionPinTaskInput,
  type ExtensionRollbackIntent,
  type ExtensionRollbackRejectionReason,
  type ExtensionRollbackResult,
  type ExtensionSettlement,
  type ExtensionSlotDeclaration,
  type ExtensionTaskPin,
  type ExtensionSnapshot,
} from "../contracts/extensionActivation.js";

const ALLOWED_LEVELS = new Set<string>(EXTENSION_ACTIVATION_ALLOWED_LEVELS);

/** 已结算、不再接受观察覆盖的阶段；`switched` 仍可补结算为 active。 */
const TERMINAL_STATES = new Set<string>([
  "active",
  "not_switched",
  "superseded",
  "manual_review",
]);

function rejectedPlan(
  intent: ExtensionActivationIntent,
  reason: ExtensionActivationRejectionReason,
): ExtensionActivationPlan {
  return Object.freeze({
    outcome: "rejected" as const,
    intent_id: intent.intent_id,
    slot_id: intent.slot_id,
    reason,
  });
}

/**
 * 校验激活意图并派生目标 generation。
 *
 * 固定顺序：槽位/等级 → 等级是否开放 → 工件绑定 → 批准绑定 → CAS → 是否已启用。
 * 目标 generation 恒为 `expected_generation + 1`，不接受调用方指定。
 */
export function planExtensionActivation(
  slot: ExtensionSlotDeclaration,
  intent: ExtensionActivationIntent,
  allowedLevels: ReadonlySet<string> = ALLOWED_LEVELS,
): ExtensionActivationPlan {
  if (intent.slot_id !== slot.slot_id || intent.level !== slot.level) {
    return rejectedPlan(intent, "slot_mismatch");
  }
  if (!allowedLevels.has(intent.level)) {
    return rejectedPlan(intent, "level_not_allowed");
  }
  if (
    intent.artifact_id !== slot.approved_artifact_id ||
    intent.artifact_digest !== slot.approved_artifact_digest
  ) {
    return rejectedPlan(intent, "artifact_mismatch");
  }
  if (intent.approval_digest !== slot.approval_digest) {
    return rejectedPlan(intent, "approval_mismatch");
  }
  if (intent.expected_generation !== slot.generation) {
    return rejectedPlan(intent, "generation_conflict");
  }
  // 已批准工件就是当前已装载工件时不做无意义的 CAS 切换。
  if (
    slot.generation >= 1 &&
    slot.current_artifact_id === slot.approved_artifact_id &&
    slot.current_artifact_digest === slot.approved_artifact_digest
  ) {
    return rejectedPlan(intent, "already_current");
  }
  return Object.freeze({
    outcome: "accepted" as const,
    intent_id: intent.intent_id,
    slot_id: slot.slot_id,
    level: slot.level,
    artifact_id: slot.approved_artifact_id,
    artifact_digest: slot.approved_artifact_digest,
    approval_digest: slot.approval_digest,
    expected_generation: intent.expected_generation,
    target_generation: intent.expected_generation + 1,
    state: "intent_recorded" as const,
    grants: "switch_snapshot" as const,
    execution: "not_run" as const,
    synthetic: true as const,
  });
}

/**
 * 结算一个已落盘的激活意图。
 *
 * 只按持久快照与实例报告判定，不重放批准、不重启实例、不重派业务请求：
 * - 快照仍是旧 generation：未切换；
 * - 快照已是目标 generation 且工件一致：已切换，实例就绪才 active；
 * - 快照是其他 generation：被后续操作取代，不回写；
 * - 工件缺失/不一致或实例版本无法确认：转人工。
 */
export function settleExtensionActivation(
  record: ExtensionActivationRecord,
  snapshot: ExtensionSnapshot,
  instance: ExtensionInstanceState,
): ExtensionSettlement {
  if (TERMINAL_STATES.has(record.state)) {
    return { outcome: "rejected", reason: "already_settled" };
  }
  if (snapshot.generation === record.expected_generation) {
    return { outcome: "not_switched", reason: "snapshot_not_switched" };
  }
  if (snapshot.generation !== record.target_generation) {
    return {
      outcome: "superseded",
      reason: "superseded_by_other_generation",
    };
  }
  if (snapshot.artifact_digest === undefined) {
    return { outcome: "manual_review", reason: "artifact_missing" };
  }
  if (snapshot.artifact_digest !== record.artifact_digest) {
    return { outcome: "manual_review", reason: "artifact_mismatch" };
  }
  switch (instance) {
    case "loaded_ready":
      return { outcome: "active", reason: "instance_ready" };
    case "absent":
      return { outcome: "switched", reason: "awaiting_instance_ready" };
    case "unknown":
    case "loaded_other":
      return {
        outcome: "manual_review",
        reason: "instance_version_unknown",
      };
  }
}

/** 回退判定需要的宿主登记与当前快照；不读取真实权限或依赖状态。 */
export interface ExtensionRollbackBinding {
  readonly slot_id: string;
  readonly level: ExtensionSlotDeclaration["level"];
  readonly generation: number;
  readonly current_artifact_digest?: string | undefined;
  /** 宿主重新登记的可回退工件；缺省表示该槽位不可回退。 */
  readonly rollback_artifact_id?: string | undefined;
  readonly rollback_artifact_digest?: string | undefined;
  /** 宿主显式确认旧工件权限未扩大、依赖仍有效；缺省或 false 失败关闭。 */
  readonly rollback_permissions_compatible?: boolean | undefined;
  readonly rollback_dependencies_valid?: boolean | undefined;
}

/**
 * 校验回退意图。
 *
 * 固定顺序：槽位/等级 → 是否登记可回退工件 → 当前工件一致 → 依赖与权限 →
 * CAS。只允许切回宿主显式重新登记且权限未扩大的旧工件；不自动恢复已撤销
 * 的权限，也不猜测任意历史摘要。
 */
export function planExtensionRollback(
  binding: ExtensionRollbackBinding,
  intent: ExtensionRollbackIntent,
  allowedLevels: ReadonlySet<string> = ALLOWED_LEVELS,
): ExtensionRollbackResult {
  const reject = (
    reason: ExtensionRollbackRejectionReason,
  ): ExtensionRollbackResult =>
    Object.freeze({
      outcome: "rejected" as const,
      intent_id: intent.intent_id,
      slot_id: intent.slot_id,
      reason,
    });

  if (intent.slot_id !== binding.slot_id) {
    return reject("slot_mismatch");
  }
  if (binding.rollback_artifact_id === undefined) {
    return reject("rollback_not_registered");
  }
  if (!allowedLevels.has(binding.level)) {
    return reject("level_not_allowed");
  }
  if (
    binding.generation < 1 ||
    binding.current_artifact_digest === undefined
  ) {
    return reject("not_active");
  }
  if (binding.current_artifact_digest !== intent.current_artifact_digest) {
    return reject("current_artifact_mismatch");
  }
  if (binding.rollback_dependencies_valid !== true) {
    return reject("dependencies_invalid");
  }
  if (binding.rollback_permissions_compatible !== true) {
    return reject("permissions_incompatible");
  }
  if (intent.expected_generation !== binding.generation) {
    return reject("generation_conflict");
  }
  const artifactDigest = binding.rollback_artifact_digest;
  if (artifactDigest === undefined) {
    return reject("rollback_not_registered");
  }
  return Object.freeze({
    outcome: "switched" as const,
    intent_id: intent.intent_id,
    slot_id: intent.slot_id,
    artifact_id: binding.rollback_artifact_id,
    artifact_digest: artifactDigest,
    previous_generation: binding.generation,
    generation: binding.generation + 1,
    state: "switched" as const,
    grants: "switch_snapshot" as const,
    permissions: "unchanged" as const,
    execution: "not_run" as const,
    synthetic: true as const,
  });
}

/** 恢复核对输入：单个槽位的持久快照与意图历史；不读取实例或工件内容。 */
export interface ExtensionRecoveryInput {
  readonly slot_id: string;
  readonly level: ExtensionSlotDeclaration["level"];
  readonly generation: number;
  readonly artifact_id?: string | undefined;
  readonly artifact_digest?: string | undefined;
  readonly records: readonly ExtensionActivationRecord[];
}

function currentActivation(
  input: Pick<ExtensionRecoveryInput, "generation" | "records">,
): ExtensionActivationRecord | undefined {
  return input.records.find((entry) => entry.target_generation === input.generation);
}

/**
 * 崩溃后的只读恢复核对（§10.1）。
 *
 * 按当前 generation 的记录给出处置建议；尚未切换时核对未结算意图。
 * 实例是否装载仍需由宿主报告后走结算。
 */
export function assessExtensionRecovery(
  input: ExtensionRecoveryInput,
): ExtensionRecoveryFinding {
  const current = currentActivation(input);
  const base = {
    slot_id: input.slot_id,
    level: input.level,
    generation: input.generation,
    ...(input.artifact_id === undefined
      ? {}
      : { artifact_id: input.artifact_id }),
    grants: "none" as const,
  };

  if (current?.state === "manual_review") {
    const reason = current.settlement_reason;
    return Object.freeze({
      ...base,
      intent_id: current.intent_id,
      expected_generation: current.expected_generation,
      target_generation: current.target_generation,
      action: "manual_review" as const,
      reason: reason === "artifact_missing" || reason === "artifact_mismatch"
        ? reason
        : ("instance_version_unknown" as const),
    });
  }

  const pending = current ?? input.records.findLast(
    (entry) => entry.state === "intent_recorded" || entry.state === "switched",
  );
  if (pending?.state !== "intent_recorded" && pending?.state !== "switched") {
    return Object.freeze({
      ...base,
      action: "no_action" as const,
      reason: current?.state === "active" ? ("settled" as const) : ("no_pending_intent" as const),
    });
  }

  const pendingFields = {
    intent_id: pending.intent_id,
    expected_generation: pending.expected_generation,
    target_generation: pending.target_generation,
    // §10.1：核对方向取决于未结算意图是激活还是精确回退。
    ...(pending.operation === undefined
      ? {}
      : { pending_operation: pending.operation }),
  };
  if (input.generation === pending.expected_generation) {
    return Object.freeze({
      ...base,
      ...pendingFields,
      action: "stop_new_work" as const,
      reason: "not_switched" as const,
    });
  }
  if (input.generation !== pending.target_generation) {
    return Object.freeze({
      ...base,
      ...pendingFields,
      action: "manual_review" as const,
      reason: "superseded" as const,
    });
  }
  if (input.artifact_digest === undefined) {
    return Object.freeze({
      ...base,
      ...pendingFields,
      action: "manual_review" as const,
      reason: "artifact_missing" as const,
    });
  }
  if (input.artifact_digest !== pending.artifact_digest) {
    return Object.freeze({
      ...base,
      ...pendingFields,
      action: "manual_review" as const,
      reason: "artifact_mismatch" as const,
    });
  }
  return Object.freeze({
    ...base,
    ...pendingFields,
    action: "resume_waiting_settlement" as const,
    reason: "waiting_instance" as const,
  });
}

/** 任务固定判定输入：槽位快照、结算记录与已固定任务标识。 */
export interface ExtensionTaskPinBinding extends ExtensionRecoveryInput {
  readonly pinned_task_ids: readonly string[];
}

/**
 * 固定一个新任务到当前快照（§10：只有新任务使用新快照，旧任务固定旧版本）。
 *
 * 只记录版本绑定；当前 generation 必须已结算为 `active`，否则返回
 * `not_active`。重复任务 `duplicate_task`，等级未开放 `level_not_allowed`。
 *
 * `pinned_task_ids` 必须是槽位内**全部历史**任务标识（含已释放）：已释放记录
 * 仍是证据，复用标识会让释放命中旧记录、重启被唯一性检查拒绝。等级集合必须
 * 与激活/回退共用同一份宿主声明，否则开放 B 级后激活成功却无法固定任务。
 */
export function planExtensionTaskPin(
  binding: ExtensionTaskPinBinding,
  input: ExtensionPinTaskInput,
  allowedLevels: ReadonlySet<string> = ALLOWED_LEVELS,
): ExtensionPinResult {
  const reject = (reason: ExtensionPinRejectionReason): ExtensionPinResult =>
    Object.freeze({
      outcome: "rejected" as const,
      task_id: input.task_id,
      slot_id: input.slot_id,
      reason,
    });

  if (input.slot_id !== binding.slot_id) {
    return reject("slot_mismatch");
  }
  if (!allowedLevels.has(binding.level)) {
    return reject("level_not_allowed");
  }
  if (
    binding.generation < 1 ||
    binding.artifact_id === undefined ||
    binding.artifact_digest === undefined ||
    currentActivation(binding)?.state !== "active"
  ) {
    return reject("not_active");
  }
  if (binding.pinned_task_ids.includes(input.task_id)) {
    return reject("duplicate_task");
  }
  return Object.freeze({
    outcome: "pinned" as const,
    task_id: input.task_id,
    slot_id: binding.slot_id,
    generation: binding.generation,
    artifact_id: binding.artifact_id,
    artifact_digest: binding.artifact_digest,
    execution: "not_run" as const,
    synthetic: true as const,
  });
}

/** 在途任务只读核对输入：固定记录、当前快照与宿主登记的可回退旧工件。 */
export interface ExtensionTaskAuditInput {
  readonly slot_id: string;
  readonly generation: number;
  readonly artifact_id?: string | undefined;
  readonly artifact_digest?: string | undefined;
  readonly rollback_artifact_id?: string | undefined;
  readonly rollback_artifact_digest?: string | undefined;
  readonly tasks: readonly ExtensionTaskPin[];
}

/**
 * 只读核对在途任务（§10：旧在途动作的只读核对保留）。
 *
 * 只比较固定记录与当前快照：仍固定当前版本则继续；固定旧版本且该版本仍由
 * 宿主登记为可回退工件时提示保留旧实现；否则转人工。不读取任务内容、
 * 不调用连接器、不重发、不改固定记录。
 */
export function auditExtensionTasks(
  input: ExtensionTaskAuditInput,
): readonly ExtensionPinnedTaskView[] {
  return Object.freeze(
    input.tasks.map((task) => {
      const current =
        task.generation === input.generation &&
        task.artifact_digest === input.artifact_digest;
      const base = {
        task_id: task.task_id,
        slot_id: input.slot_id,
        generation: task.generation,
        artifact_id: task.artifact_id,
        artifact_digest: task.artifact_digest,
        pinned_at: task.pinned_at,
        ...(task.released_at === undefined
          ? {}
          : { released_at: task.released_at }),
        current,
        grants: "none" as const,
      };
      if (task.released_at !== undefined) {
        return Object.freeze({
          ...base,
          disposition: "no_action" as const,
          reason: "released" as const,
        });
      }
      if (current) {
        return Object.freeze({
          ...base,
          disposition: "no_action" as const,
          reason: "current_version" as const,
        });
      }
      if (
        input.rollback_artifact_id !== undefined &&
        input.rollback_artifact_digest !== undefined &&
        task.artifact_id === input.rollback_artifact_id &&
        task.artifact_digest === input.rollback_artifact_digest
      ) {
        return Object.freeze({
          ...base,
          disposition: "keep_old_version" as const,
          reason: "old_version_available" as const,
        });
      }
      return Object.freeze({
        ...base,
        disposition: "manual_review" as const,
        reason: "old_version_unregistered" as const,
      });
    }),
  );
}

/** 保留摘要输入：只含快照、意图历史与固定记录。 */
export interface ExtensionRetentionInput extends ExtensionRecoveryInput {
  readonly tasks: readonly ExtensionTaskPin[];
}

/**
 * 保留摘要的纯规则（§10：保留最小工件/评估/审批/激活证据及未决记录）。
 *
 * 只按持久记录计数：存在未结算意图、在途任务或停用标记时必须保留；
 * 不判断工件内容、不执行清理、不删除任何记录。
 */
export function summarizeExtensionRetention(
  input: ExtensionRetentionInput,
  disabled: boolean,
): ExtensionRetentionSlot {
  const unsettled = input.records.filter(
    (entry) => entry.state === "intent_recorded" || entry.state === "switched",
  ).length;
  const inFlight = input.tasks.filter(
    (task) => task.released_at === undefined,
  ).length;
  const times = [
    ...input.records.map((entry) => entry.recorded_at),
    ...input.tasks.map((task) => task.pinned_at),
  ].sort();
  return Object.freeze({
    slot_id: input.slot_id,
    generation: input.generation,
    intents: input.records.length,
    unsettled_intents: unsettled,
    tasks_in_flight: inFlight,
    tasks_released: input.tasks.length - inFlight,
    disabled,
    must_keep: unsettled > 0 || inFlight > 0 || disabled,
    ...(times[0] === undefined ? {} : { oldest_record_at: times[0] }),
    ...(times[times.length - 1] === undefined
      ? {}
      : { newest_record_at: times[times.length - 1] }),
  });
}
