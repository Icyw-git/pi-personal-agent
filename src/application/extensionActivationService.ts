/**
 * LATER-03 / S1-c 切片 1：A 级扩展槽位激活的离线台账。
 *
 * 只维护持久快照（generation + 已选工件）与有界意图历史：激活在同一事务内
 * 落 intent 并按 generation 做 CAS 切换；结算只读取快照与调用方报告的实例
 * 装载情况。本服务不安装工件、不启动或重启实例、不执行扩展、不迁移数据，
 * 也不接触 B/C 级扩展或真实批准。
 */

import { AppError } from "../contracts/errors.js";
import {
  EXTENSION_MAX_RECORDS,
  EXTENSION_MAX_TASK_PINS,
  extensionActivationIntentSchema,
  extensionDisableInputSchema,
  extensionPinTaskInputSchema,
  extensionReleaseTaskInputSchema,
  extensionRollbackIntentSchema,
  extensionSettlementInputSchema,
  extensionSlotRefSchema,
  extensionSlotStateSchema,
  extensionSlotTargetsSchema,
  type ExtensionActivationListView,
  type ExtensionActivationRecord,
  type ExtensionActivationResult,
  type ExtensionActivationState,
  type ExtensionActivationView,
  type ExtensionDisableResult,
  type ExtensionPinResult,
  type ExtensionPinnedTaskListView,
  type ExtensionPinnedTaskView,
  type ExtensionRecoveryFinding,
  type ExtensionRetentionSlot,
  type ExtensionRetentionView,
  type ExtensionRecoveryView,
  type ExtensionReleaseResult,
  type ExtensionResumeResult,
  type ExtensionTaskPin,
  type ExtensionRollbackResult,
  type ExtensionSettlementResult,
  type ExtensionSlotDeclaration,
  type ExtensionSlotState,
  type ExtensionSlotTarget,
} from "../contracts/extensionActivation.js";
import { parseInput } from "../contracts/schemas.js";
import {
  assessExtensionRecovery,
  auditExtensionTasks,
  summarizeExtensionRetention,
  planExtensionActivation,
  planExtensionTaskPin,
  planExtensionRollback,
  settleExtensionActivation,
} from "../domain/extensionActivation.js";
import {
  requireActor,
  requirePairedDeviceActor,
  runCommand,
  type ApplicationDeps,
} from "./support.js";

const PENDING_STATES = new Set<ExtensionActivationState>([
  "intent_recorded",
  "switched",
]);

/** 槽位是否还有未结算意图；未结算时不得再切版本（§10.1 先停新接单）。 */
function hasPendingIntent(state: ExtensionSlotState): boolean {
  return state.records.some((entry) => PENDING_STATES.has(entry.state));
}

function emptyState(target: ExtensionSlotTarget): ExtensionSlotState {
  return {
    slot_id: target.slot_id,
    level: target.level,
    generation: 0,
    revision: 0,
    records: [],
    tasks: [],
  };
}

/** 冻结槽位状态与两份历史，避免调用方改写持久记录。 */
function freezeState(state: ExtensionSlotState): ExtensionSlotState {
  return Object.freeze({
    ...state,
    records: Object.freeze(
      state.records.map((entry) => Object.freeze({ ...entry })),
    ),
    tasks: Object.freeze(state.tasks.map((task) => Object.freeze({ ...task }))),
  });
}

/** 组合已批准目标与持久快照，得到纯规则需要的槽位声明。 */
function declarationOf(
  target: ExtensionSlotTarget,
  state: ExtensionSlotState,
): ExtensionSlotDeclaration {
  return {
    slot_id: target.slot_id,
    level: target.level,
    generation: state.generation,
    ...(state.artifact_id === undefined
      ? {}
      : {
          current_artifact_id: state.artifact_id,
          current_artifact_digest: state.artifact_digest as string,
        }),
    approved_artifact_id: target.approved_artifact_id,
    approved_artifact_digest: target.approved_artifact_digest,
    approval_digest: target.approval_digest,
  };
}

/**
 * 宿主显式选项：开放 B 级必须同时提供验收就绪查询。
 *
 * 查询同时收到槽位与目标工件摘要，宿主可据此要求“验收记录的工件与本次
 * 激活目标一致”，避免用另一个工件的验收解锁激活。
 */
export interface ExtensionActivationOptions {
  readonly allow_level_b?: boolean | undefined;
  readonly acceptanceReady?:
    | ((slotId: string, artifactDigest: string) => boolean)
    | undefined;
  /**
   * §10：激活器重算并验证批准仍绑定该工件，而不是只比较摘要字符串。
   *
   * 注入后，激活与回退都必须由宿主确认批准对新旧工件仍然有效（例如审查
   * 批准未过期、未被新版本取代）；未通过返回 `approval_unverified` 且零写入。
   * 缺省时不额外校验，保持既有组合根行为。
   */
  readonly approvalVerified?:
    | ((
        slotId: string,
        artifactDigest: string,
        approvalDigest: string,
      ) => boolean)
    | undefined;
  /**
   * §9.1：激活/回退成功后消费审查批准（单次授权）。
   *
   * 在写入意图之前调用：批准先被标记消费，再切换快照。若随后的写入失败，
   * 批准已烧毁，用户必须重新审查——宁可多审一次，也不允许同一批准授权
   * 两次切换。缺省不注入时保持既有行为。
   */
  readonly consumeApproval?:
    | ((
        slotId: string,
        artifactDigest: string,
        approvalDigest: string,
      ) => void)
    | undefined;
}

function readSlotRecord(record: string): ExtensionSlotState {
  try {
    return parseInput(extensionSlotStateSchema, JSON.parse(record));
  } catch {
    throw new AppError("internal_error", "扩展槽位记录无效");
  }
}

function assertUnusedIntent(records: readonly string[], intentId: string): void {
  if (records.some((record) =>
    readSlotRecord(record).records.some((entry) => entry.intent_id === intentId),
  )) {
    throw new AppError("precondition_failed", "激活意图标识重复");
  }
}

export class ExtensionActivationService {
  private readonly targets: ReadonlyMap<string, ExtensionSlotTarget>;
  /** 默认只开放 A 级；宿主显式开放 B 级时必须同时注入验收门。 */
  private allowedLevels: ReadonlySet<string> = new Set(["A"]);
  private readonly acceptanceReady:
    | ((slotId: string, artifactDigest: string) => boolean)
    | undefined;
  /** §10：可选批准复核；注入后激活与回退都必须通过。 */
  private readonly approvalVerified:
    | ((
        slotId: string,
        artifactDigest: string,
        approvalDigest: string,
      ) => boolean)
    | undefined;
  /** §9.1：可选批准消费；注入后一次批准只能授权一次切换。 */
  private readonly consumeApproval:
    | ((
        slotId: string,
        artifactDigest: string,
        approvalDigest: string,
      ) => void)
    | undefined;
  /** 持久快照与意图历史；构造期从存储加载并重新校验。 */
  private states: ReadonlyMap<string, ExtensionSlotState>;

  /**
   * @param options 可选：显式开放 B 级时必须注入验收门，否则构造期失败关闭。
   */
  constructor(
    private readonly deps: ApplicationDeps,
    targets: unknown,
    options: ExtensionActivationOptions = {},
  ) {
    const parsed = parseInput(extensionSlotTargetsSchema, targets);
    const map = new Map<string, ExtensionSlotTarget>();
    for (const target of parsed) {
      if (map.has(target.slot_id)) {
        throw new AppError("invalid_request", "扩展槽位重复登记");
      }
      map.set(target.slot_id, Object.freeze({ ...target }));
    }
    this.targets = map;
    if (options.allow_level_b === true) {
      if (options.acceptanceReady === undefined) {
        // §8：B 级“无验收则不能激活”，不允许只靠开关绕过验收。
        throw new AppError("invalid_request", "开放 B 级必须注入验收门");
      }
      this.allowedLevels = new Set(["A", "B"]);
    }
    this.acceptanceReady = options.acceptanceReady;
    this.approvalVerified = options.approvalVerified;
    this.consumeApproval = options.consumeApproval;
    this.states = this.load();
  }

  private load(): ReadonlyMap<string, ExtensionSlotState> {
    const stored = this.deps.store.read((tx) => tx.listExtensionSlots());
    const states = new Map<string, ExtensionSlotState>();
    const intentIds = new Set<string>();
    for (const record of stored) {
      const state = readSlotRecord(record);
      if (!this.targets.has(state.slot_id) || states.has(state.slot_id)) {
        throw new AppError("internal_error", "扩展槽位记录与登记不一致");
      }
      let previousTarget = 0;
      for (const entry of state.records) {
        // §10.1：意图历史必须逐级衔接（0→1→2…），否则中间版本被删除或伪造，
        // 结算与回退会以不存在的版本为基准。
        if (
          entry.slot_id !== state.slot_id ||
          entry.expected_generation !== previousTarget ||
          entry.target_generation !== entry.expected_generation + 1 ||
          intentIds.has(entry.intent_id)
        ) {
          throw new AppError("internal_error", "扩展激活记录无效");
        }
        // 已结算阶段必须同时带结算时间；缺时间的 `active` 会让恢复核对
        // 把未完成的切换当成已完成。
        if (
          (entry.state === "active" ||
            entry.state === "not_switched" ||
            entry.state === "superseded" ||
            entry.state === "manual_review") &&
          entry.settled_at === undefined
        ) {
          throw new AppError("internal_error", "扩展激活记录无效");
        }
        previousTarget = entry.target_generation;
        intentIds.add(entry.intent_id);
      }
      const taskIds = new Set<string>();
      for (const task of state.tasks) {
        // §10.1：在途任务固定的是“那次切换的实际工件”。加载期要求固定
        // 记录与对应 generation 的意图一致，篡改的版本引用不得继续生效。
        const pinnedRecord = state.records.find(
          (entry) => entry.target_generation === task.generation,
        );
        if (
          task.generation > state.generation ||
          taskIds.has(task.task_id) ||
          pinnedRecord === undefined ||
          pinnedRecord.artifact_id !== task.artifact_id ||
          pinnedRecord.artifact_digest !== task.artifact_digest
        ) {
          throw new AppError("internal_error", "扩展在途任务记录无效");
        }
        taskIds.add(task.task_id);
      }
      // 快照与意图历史必须自洽：generation ≥ 1 时，快照只能是最新一条意图
      // 切换出的工件，且带同一条意图的批准摘要；否则台账会把另一个批准
      // 显示成当前工件的授权依据，结算与回退也会建立在不存在的版本上。
      const last = state.records[state.records.length - 1];
      if (
        state.generation === 0
          ? state.records.length !== 0
          : last === undefined ||
            last.target_generation !== state.generation ||
            last.artifact_id !== state.artifact_id ||
            last.artifact_digest !== state.artifact_digest ||
            (state.approval_digest !== undefined &&
              last.approval_digest !== state.approval_digest)
      ) {
        throw new AppError("internal_error", "扩展快照与意图历史不一致");
      }
      states.set(state.slot_id, freezeState(state));
    }
    return states;
  }

  private stateOf(slotId: string): ExtensionSlotState {
    const target = this.targets.get(slotId);
    if (target === undefined) {
      throw new AppError("precondition_failed", "扩展槽位未登记");
    }
    return this.states.get(slotId) ?? emptyState(target);
  }

  /**
   * 写入槽位状态。
   *
   * `expectedRevision` 是状态并发控制：停用、结算、任务固定不改变工件
   * generation，只用 generation 做 CAS 会让旧实例用同一 generation 覆盖整行。
   * 每次写入 revision +1。
   */
  private persist(
    state: ExtensionSlotState,
    expectedRevision: number,
    newIntentId?: string,
  ): void {
    const frozen = freezeState({ ...state, revision: expectedRevision + 1 });
    this.deps.store.transaction((tx) => {
      // 预检与写入之间可能有其他槽位提交同一意图。
      if (newIntentId !== undefined) {
        assertUnusedIntent(tx.listExtensionSlots(), newIntentId);
      }
      tx.saveExtensionSlot(
        frozen.slot_id,
        JSON.stringify(frozen),
        frozen.generation,
        expectedRevision,
        this.deps.clock.now(),
      );
    });
    const next = new Map(this.states);
    next.set(frozen.slot_id, frozen);
    this.states = next;
  }

  private assertIntentAvailable(intentId: string): void {
    this.deps.store.read((tx) => assertUnusedIntent(tx.listExtensionSlots(), intentId));
  }

  /**
   * 记录激活意图并按 generation 做 CAS 切换快照。
   *
   * 接受只表示“快照已选择目标版本”；实例是否装载仍需另一次结算，
   * 本方法不安装、不启动、不执行。
   */
  activate(actor: unknown, input: unknown): ExtensionActivationResult {
    requireActor(actor);
    const intent = parseInput(extensionActivationIntentSchema, input);
    return runCommand(this.deps, "activateExtensionSlot", () => {
      const state = this.stateOf(intent.slot_id);
      const target = this.targets.get(intent.slot_id) as ExtensionSlotTarget;
      // 同一意图重试先按重复拒绝，避免被 generation 漂移掩盖成 CAS 冲突。
      this.assertIntentAvailable(intent.intent_id);
      if (state.records.length >= EXTENSION_MAX_RECORDS) {
        throw new AppError("capacity_exceeded", "槽位意图历史已满");
      }
      // §10：健康失败停用后只停新接单，不再切换版本。
      if (state.disabled_reason !== undefined) {
        return Object.freeze({
          outcome: "rejected" as const,
          intent_id: intent.intent_id,
          slot_id: intent.slot_id,
          reason: "slot_disabled" as const,
        });
      }
      // §10.1：仍有未结算意图时先停新接单，避免同一槽位重叠切换。
      if (hasPendingIntent(state)) {
        return Object.freeze({
          outcome: "rejected" as const,
          intent_id: intent.intent_id,
          slot_id: intent.slot_id,
          reason: "pending_intent" as const,
        });
      }
      const plan = planExtensionActivation(
        declarationOf(target, state),
        intent,
        this.allowedLevels,
      );
      if (plan.outcome === "rejected") {
        return plan;
      }
      // §10：批准必须仍绑定该工件；只在宿主注入复核时执行，未通过零写入。
      if (
        this.approvalVerified !== undefined &&
        !this.approvalVerified(
          plan.slot_id,
          plan.artifact_digest,
          plan.approval_digest,
        )
      ) {
        return Object.freeze({
          outcome: "rejected" as const,
          intent_id: plan.intent_id,
          slot_id: plan.slot_id,
          reason: "approval_unverified" as const,
        });
      }
      // §8：B 级“无验收则不能激活”；验收门只接受宿主已登记的就绪结论。
      if (
        plan.level === "B" &&
        this.acceptanceReady?.(plan.slot_id, plan.artifact_digest) !== true
      ) {
        return Object.freeze({
          outcome: "rejected" as const,
          intent_id: plan.intent_id,
          slot_id: plan.slot_id,
          reason: "acceptance_required" as const,
        });
      }
      // §9.1：单次授权——先烧毁批准再切换快照；后续写入失败时批准已不可用，
      // 宁可要求重新审查，也不允许同一批准授权两次切换。
      this.consumeApproval?.(
        plan.slot_id,
        plan.artifact_digest,
        plan.approval_digest,
      );
      const now = this.deps.clock.now();
      const record: ExtensionActivationRecord = Object.freeze({
        intent_id: plan.intent_id,
        slot_id: plan.slot_id,
        level: plan.level,
        artifact_id: plan.artifact_id,
        artifact_digest: plan.artifact_digest,
        approval_digest: plan.approval_digest,
        expected_generation: plan.expected_generation,
        target_generation: plan.target_generation,
        state: "switched" as const,
        recorded_at: now,
        operation: "activate" as const,
      });
      const nextState: ExtensionSlotState = {
        slot_id: state.slot_id,
        level: state.level,
        generation: plan.target_generation,
        revision: state.revision,
        artifact_id: plan.artifact_id,
        artifact_digest: plan.artifact_digest,
        approval_digest: plan.approval_digest,
        records: [...state.records, record],
        tasks: state.tasks,
      };
      this.persist(nextState, state.revision, record.intent_id);
      return Object.freeze({
        outcome: "switched" as const,
        intent_id: record.intent_id,
        slot_id: record.slot_id,
        artifact_id: record.artifact_id,
        artifact_digest: record.artifact_digest,
        previous_generation: record.expected_generation,
        generation: record.target_generation,
        state: "switched" as const,
        grants: "switch_snapshot" as const,
        execution: "not_run" as const,
        synthetic: true as const,
      });
    });
  }

  /**
   * 回退到宿主重新登记的旧工件（LATER-03 切片 2）。
   *
   * 只允许切回显式登记、权限未扩大且依赖仍有效的旧工件；同一事务内按
   * generation CAS 切换快照。不恢复已撤销权限、不迁移数据、不启动实例。
   */
  rollback(actor: unknown, input: unknown): ExtensionRollbackResult {
    requireActor(actor);
    const intent = parseInput(extensionRollbackIntentSchema, input);
    return runCommand(this.deps, "rollbackExtensionSlot", () => {
      const state = this.stateOf(intent.slot_id);
      const target = this.targets.get(intent.slot_id) as ExtensionSlotTarget;
      if (state.disabled_reason !== undefined) {
        return Object.freeze({
          outcome: "rejected" as const,
          intent_id: intent.intent_id,
          slot_id: intent.slot_id,
          reason: "slot_disabled" as const,
        });
      }
      // 未结算意图存在时同样停新接单；回退也必须等上一意图结算。
      if (hasPendingIntent(state)) {
        return Object.freeze({
          outcome: "rejected" as const,
          intent_id: intent.intent_id,
          slot_id: intent.slot_id,
          reason: "pending_intent" as const,
        });
      }
      const result = planExtensionRollback(
        {
          slot_id: target.slot_id,
          level: target.level,
          generation: state.generation,
          ...(state.artifact_digest === undefined
            ? {}
            : { current_artifact_digest: state.artifact_digest }),
          ...(target.rollback_artifact_id === undefined
            ? {}
            : { rollback_artifact_id: target.rollback_artifact_id }),
          ...(target.rollback_artifact_digest === undefined
            ? {}
            : { rollback_artifact_digest: target.rollback_artifact_digest }),
          ...(target.rollback_permissions_compatible === undefined
            ? {}
            : {
                rollback_permissions_compatible:
                  target.rollback_permissions_compatible,
              }),
          ...(target.rollback_dependencies_valid === undefined
            ? {}
            : {
                rollback_dependencies_valid:
                  target.rollback_dependencies_valid,
              }),
        },
        intent,
        // 与激活/固定任务共用宿主声明的等级集合；漏传会让已开放 B 级的
        // 槽位回退被默认 A 级规则拒绝。
        this.allowedLevels,
      );
      if (result.outcome === "rejected") {
        return result;
      }
      // §10：回退批准同样必须仍绑定旧工件；注入复核时未通过零写入。
      if (
        this.approvalVerified !== undefined &&
        target.rollback_approval_digest !== undefined &&
        !this.approvalVerified(
          result.slot_id,
          result.artifact_digest,
          target.rollback_approval_digest,
        )
      ) {
        return Object.freeze({
          outcome: "rejected" as const,
          intent_id: result.intent_id,
          slot_id: result.slot_id,
          reason: "approval_unverified" as const,
        });
      }
      this.assertIntentAvailable(intent.intent_id);
      if (state.records.length >= EXTENSION_MAX_RECORDS) {
        throw new AppError("capacity_exceeded", "槽位意图历史已满");
      }
      // §9.1：回退批准同样单次授权，先烧毁再切换。
      this.consumeApproval?.(
        result.slot_id,
        result.artifact_digest,
        target.rollback_approval_digest as string,
      );
      const now = this.deps.clock.now();
      const record: ExtensionActivationRecord = Object.freeze({
        intent_id: result.intent_id,
        slot_id: result.slot_id,
        level: target.level,
        artifact_id: result.artifact_id,
        artifact_digest: result.artifact_digest,
        approval_digest: target.rollback_approval_digest as string,
        expected_generation: result.previous_generation,
        target_generation: result.generation,
        state: "switched" as const,
        recorded_at: now,
        operation: "rollback" as const,
      });
      this.persist(
        {
          slot_id: state.slot_id,
          level: state.level,
          generation: result.generation,
          revision: state.revision,
          artifact_id: result.artifact_id,
          artifact_digest: result.artifact_digest,
          approval_digest: record.approval_digest,
          records: [...state.records, record],
          tasks: state.tasks,
        },
        state.revision,
        record.intent_id,
      );
      return result;
    });
  }

  /**
   * 按持久快照与实例报告结算一个意图。
   *
   * 只有快照为目标 generation、工件一致且实例确认装载同一工件才补写
   * `active`；实例缺失保持 `switched` 待恢复，不重启第二实例。
   */
  settle(actor: unknown, input: unknown): ExtensionSettlementResult {
    requireActor(actor);
    const parsed = parseInput(extensionSettlementInputSchema, input);
    return runCommand(this.deps, "settleExtensionActivation", () => {
      for (const state of this.states.values()) {
        const index = state.records.findIndex(
          (entry) => entry.intent_id === parsed.intent_id,
        );
        if (index < 0) {
          continue;
        }
        const record = state.records[index] as ExtensionActivationRecord;
        const outcome = settleExtensionActivation(
          record,
          {
            generation: state.generation,
            ...(state.artifact_id === undefined
              ? {}
              : {
                  artifact_id: state.artifact_id,
                  artifact_digest: state.artifact_digest as string,
                }),
          },
          parsed.instance,
        );
        if (outcome.outcome === "rejected") {
          return Object.freeze({
            outcome: "rejected" as const,
            intent_id: record.intent_id,
            slot_id: record.slot_id,
            reason: "already_settled" as const,
          });
        }
        const now = this.deps.clock.now();
        const settled = outcome.outcome !== "switched";
        const updated: ExtensionActivationRecord = Object.freeze({
          ...record,
          state: outcome.outcome === "active" ? "active" : outcome.outcome,
          // §9.1：结算理由与时间一起持久化，重启后仍可审计。
          settlement_reason: outcome.reason,
          ...(settled ? { settled_at: now } : {}),
        });
        const records = [...state.records];
        records[index] = updated;
        this.persist(
          { ...state, records },
          state.revision,
        );
        return Object.freeze({
          outcome: outcome.outcome,
          intent_id: updated.intent_id,
          slot_id: updated.slot_id,
          generation: state.generation,
          state: updated.state,
          reason: outcome.reason,
          ...(updated.settled_at === undefined
            ? {}
            : { settled_at: updated.settled_at }),
          execution: "not_run" as const,
          synthetic: true as const,
        });
      }
      throw new AppError("precondition_failed", "激活意图不存在");
    });
  }


  /**
   * 固定一个新任务到当前快照（§10：只有新任务使用新快照）。
   *
   * 只记录版本绑定；不启动任务、不执行扩展。切换与回退不影响已固定任务。
   */
  pinTask(actor: unknown, input: unknown): ExtensionPinResult {
    requireActor(actor);
    const parsed = parseInput(extensionPinTaskInputSchema, input);
    return runCommand(this.deps, "pinExtensionTask", () => {
      const state = this.stateOf(parsed.slot_id);
      if (state.tasks.length >= EXTENSION_MAX_TASK_PINS) {
        // 上限按槽位全部固定记录计（含已释放），与标识跨历史唯一一致。
        throw new AppError("capacity_exceeded", "槽位任务固定记录已满");
      }
      if (state.disabled_reason !== undefined) {
        return Object.freeze({
          outcome: "rejected" as const,
          task_id: parsed.task_id,
          slot_id: parsed.slot_id,
          reason: "slot_disabled" as const,
        });
      }
      const result = planExtensionTaskPin(
        {
          slot_id: state.slot_id,
          level: state.level,
          generation: state.generation,
          ...(state.artifact_id === undefined
            ? {}
            : {
                artifact_id: state.artifact_id,
                artifact_digest: state.artifact_digest as string,
              }),
          records: state.records,
          // 任务标识在槽位内跨全部历史唯一：已释放记录仍是证据，不能被复用。
          // 只查未释放任务会让 pin→release→pin 写入重复标识，重启即失败。
          pinned_task_ids: state.tasks.map((task) => task.task_id),
        },
        parsed,
        this.allowedLevels,
      );
      if (result.outcome === "rejected") {
        return result;
      }
      const pin: ExtensionTaskPin = Object.freeze({
        task_id: result.task_id,
        generation: result.generation,
        artifact_id: result.artifact_id,
        artifact_digest: result.artifact_digest,
        pinned_at: this.deps.clock.now(),
      });
      this.persist(
        { ...state, tasks: [...state.tasks, pin] },
        state.revision,
      );
      return result;
    });
  }

  /** 标记任务结束；只改固定记录，不核对任务结果、不改快照。 */
  releaseTask(actor: unknown, input: unknown): ExtensionReleaseResult {
    requireActor(actor);
    const parsed = parseInput(extensionReleaseTaskInputSchema, input);
    return runCommand(this.deps, "releaseExtensionTask", () => {
      const state = this.stateOf(parsed.slot_id);
      const index = state.tasks.findIndex(
        (task) => task.task_id === parsed.task_id,
      );
      if (index < 0) {
        return Object.freeze({
          outcome: "rejected" as const,
          task_id: parsed.task_id,
          slot_id: parsed.slot_id,
          reason: "unknown_task" as const,
        });
      }
      const task = state.tasks[index] as ExtensionTaskPin;
      if (task.released_at !== undefined) {
        return Object.freeze({
          outcome: "rejected" as const,
          task_id: parsed.task_id,
          slot_id: parsed.slot_id,
          reason: "already_released" as const,
        });
      }
      const tasks = [...state.tasks];
      tasks[index] = Object.freeze({
        ...task,
        released_at: this.deps.clock.now(),
      });
      this.persist({ ...state, tasks }, state.revision);
      return Object.freeze({
        outcome: "released" as const,
        task_id: task.task_id,
        slot_id: state.slot_id,
        generation: task.generation,
        execution: "not_run" as const,
        synthetic: true as const,
      });
    });
  }


  /**
   * 停用槽位的新接单（§10：健康失败只停用新接单并提示）。
   *
   * 只写停用标记；不改快照、不停止实例、不撤回已固定任务，也不恢复权限。
   */
  disable(actor: unknown, input: unknown): ExtensionDisableResult {
    requireActor(actor);
    const parsed = parseInput(extensionDisableInputSchema, input);
    return runCommand(this.deps, "disableExtensionSlot", () => {
      const state = this.stateOf(parsed.slot_id);
      if (state.generation < 1) {
        return Object.freeze({
          outcome: "rejected" as const,
          slot_id: parsed.slot_id,
          reason: "not_active" as const,
        });
      }
      if (state.disabled_reason !== undefined) {
        return Object.freeze({
          outcome: "rejected" as const,
          slot_id: parsed.slot_id,
          reason: "already_disabled" as const,
        });
      }
      const disabledAt = this.deps.clock.now();
      this.persist(
        {
          ...state,
          disabled_reason: parsed.reason,
          disabled_at: disabledAt,
        },
        state.revision,
      );
      return Object.freeze({
        outcome: "disabled" as const,
        slot_id: state.slot_id,
        generation: state.generation,
        reason: parsed.reason,
        disabled_at: disabledAt,
        execution: "not_run" as const,
        synthetic: true as const,
      });
    });
  }

  /** 恢复接单：只清除停用标记，不重新切换版本、不恢复权限、不重启实例。 */
  resume(actor: unknown, input: unknown): ExtensionResumeResult {
    requireActor(actor);
    const parsed = parseInput(extensionSlotRefSchema, input);
    return runCommand(this.deps, "resumeExtensionSlot", () => {
      const state = this.stateOf(parsed.slot_id);
      if (state.disabled_reason === undefined) {
        return Object.freeze({
          outcome: "rejected" as const,
          slot_id: parsed.slot_id,
          reason: "not_disabled" as const,
        });
      }
      const { disabled_reason: _reason, disabled_at: _at, ...rest } = state;
      this.persist({ ...rest, tasks: state.tasks, records: state.records }, state.revision);
      return Object.freeze({
        outcome: "resumed" as const,
        slot_id: state.slot_id,
        generation: state.generation,
        execution: "not_run" as const,
        synthetic: true as const,
      });
    });
  }

  /**
   * 在途任务只读核对（§10：旧在途动作的只读核对保留）。
   *
   * 只比较固定记录与当前快照；不读取任务内容、不调用连接器、不重发。
   */
  tasks(actor: unknown): ExtensionPinnedTaskListView {
    requireActor(actor);
    return this.tasksView();
  }

  /** 已配对手机的只读在途任务核对；不授予重发或核对写权限。 */
  tasksForDevice(actor: unknown): ExtensionPinnedTaskListView {
    requirePairedDeviceActor(actor);
    return this.tasksView();
  }

  private tasksView(): ExtensionPinnedTaskListView {
    return runCommand(this.deps, "listExtensionTasks", () => {
      const tasks: ExtensionPinnedTaskView[] = [];
      for (const slotId of [...this.targets.keys()].sort()) {
        const state = this.stateOf(slotId);
        const target = this.targets.get(slotId) as ExtensionSlotTarget;
        tasks.push(
          ...auditExtensionTasks({
            slot_id: state.slot_id,
            generation: state.generation,
            ...(state.artifact_id === undefined
              ? {}
              : {
                  artifact_id: state.artifact_id,
                  artifact_digest: state.artifact_digest as string,
                }),
            ...(target.rollback_artifact_id === undefined ||
            target.rollback_artifact_digest === undefined
              ? {}
              : {
                  rollback_artifact_id: target.rollback_artifact_id,
                  rollback_artifact_digest: target.rollback_artifact_digest,
                }),
            tasks: state.tasks,
          }),
        );
      }
      return Object.freeze({
        tasks: Object.freeze(tasks),
        in_flight: tasks.filter((task) => task.released_at === undefined).length,
        manual_review: tasks.filter(
          (task) => task.disposition === "manual_review",
        ).length,
        real_execution: "not_run" as const,
        synthetic: true as const,
      });
    });
  }

  /**
   * 保留摘要（§10：保留最小证据与未决记录，不因试验失败删除）。
   *
   * 只统计意图、在途任务与停用标记；不判断工件内容、不执行清理。
   */
  retention(actor: unknown): ExtensionRetentionView {
    requireActor(actor);
    return this.retentionView();
  }

  /** 已配对手机的只读保留摘要；不授予清理权限。 */
  retentionForDevice(actor: unknown): ExtensionRetentionView {
    requirePairedDeviceActor(actor);
    return this.retentionView();
  }

  private retentionView(): ExtensionRetentionView {
    return runCommand(this.deps, "getExtensionRetention", () => {
      const slots: ExtensionRetentionSlot[] = [];
      for (const slotId of [...this.targets.keys()].sort()) {
        const state = this.stateOf(slotId);
        slots.push(
          summarizeExtensionRetention(
            {
              slot_id: state.slot_id,
              level: state.level,
              generation: state.generation,
              ...(state.artifact_id === undefined
                ? {}
                : {
                    artifact_id: state.artifact_id,
                    artifact_digest: state.artifact_digest as string,
                  }),
              records: state.records,
              tasks: state.tasks,
            },
            state.disabled_reason !== undefined,
          ),
        );
      }
      return Object.freeze({
        slots: Object.freeze(slots),
        intents: slots.reduce((total, slot) => total + slot.intents, 0),
        unsettled_intents: slots.reduce(
          (total, slot) => total + slot.unsettled_intents,
          0,
        ),
        tasks_in_flight: slots.reduce(
          (total, slot) => total + slot.tasks_in_flight,
          0,
        ),
        policy: "manual_only" as const,
        auto_deleted: 0 as const,
        real_execution: "not_run" as const,
        synthetic: true as const,
      });
    });
  }

  /**
   * 崩溃后的只读恢复核对（§10.1）：按持久快照与最近未结算意图给出处置建议。
   *
   * 只读；不停止实例、不重试、不重放批准、不重写快照。实例装载仍需宿主报告后走 `settle`。
   */
  recovery(actor: unknown): ExtensionRecoveryView {
    requireActor(actor);
    return this.recoveryView();
  }

  private recoveryView(): ExtensionRecoveryView {
    return runCommand(this.deps, "getExtensionRecovery", () => {
      const findings: ExtensionRecoveryFinding[] = [];
      for (const slotId of [...this.targets.keys()].sort()) {
        const state = this.stateOf(slotId);
        findings.push(
          assessExtensionRecovery({
            slot_id: state.slot_id,
            level: state.level,
            generation: state.generation,
            ...(state.artifact_id === undefined
              ? {}
              : {
                  artifact_id: state.artifact_id,
                  artifact_digest: state.artifact_digest as string,
                }),
            records: state.records,
          }),
        );
      }
      const waiting = findings.filter(
        (finding) => finding.action === "resume_waiting_settlement",
      ).length;
      const manualReview = findings.filter(
        (finding) => finding.action === "manual_review",
      ).length;
      return Object.freeze({
        findings: Object.freeze(findings),
        waiting,
        manual_review: manualReview,
        real_execution: "not_run" as const,
        synthetic: true as const,
      });
    });
  }

  /** 已配对手机的只读槽位视图；不授予切换、结算或回退。 */
  listForDevice(actor: unknown): ExtensionActivationListView {
    requirePairedDeviceActor(actor);
    return this.listView();
  }

  /** 已配对手机的只读恢复核对；不授予停止或重试。 */
  recoveryForDevice(actor: unknown): ExtensionRecoveryView {
    requirePairedDeviceActor(actor);
    return this.recoveryView();
  }

  /** 只读视图：槽位当前快照与最近一次意图阶段；不授予切换或执行。 */
  list(actor: unknown): ExtensionActivationListView {
    requireActor(actor);
    return this.listView();
  }

  private listView(): ExtensionActivationListView {
    return runCommand(this.deps, "listExtensionActivations", () => {
      const slots: ExtensionActivationView[] = [];
      for (const slotId of [...this.targets.keys()].sort()) {
        const state = this.stateOf(slotId);
        const pending = [...state.records]
          .reverse()
          .find((entry) => PENDING_STATES.has(entry.state));
        const latest = state.records[state.records.length - 1];
        const visible = pending ?? latest;
        slots.push(
          Object.freeze({
            slot_id: state.slot_id,
            level: state.level,
            generation: state.generation,
            ...(state.artifact_id === undefined
              ? {}
              : { artifact_id: state.artifact_id }),
            state:
              state.generation === 0 && visible === undefined
                ? ("none" as const)
                : (visible?.state ?? ("none" as const)),
            ...(pending === undefined
              ? {}
              : { pending_intent_id: pending.intent_id }),
            ...(visible?.settled_at === undefined
              ? {}
              : { settled_at: visible.settled_at }),
            ...(visible?.operation === undefined
              ? {}
              : { operation: visible.operation }),
            ...(visible?.settlement_reason === undefined
              ? {}
              : { settlement_reason: visible.settlement_reason }),
            pinned_tasks: state.tasks.filter(
              (task) => task.released_at === undefined,
            ).length,
            ...(state.disabled_reason === undefined
              ? {}
              : { disabled_reason: state.disabled_reason }),
            grants: "none" as const,
          }),
        );
      }
      const active = slots.filter(
        (slot) => slot.state === "active",
      ).length;
      const pending = slots.filter(
        (slot) =>
          slot.state === "intent_recorded" || slot.state === "switched",
      ).length;
      const manualReview = slots.filter(
        (slot) => slot.state === "manual_review",
      ).length;
      return Object.freeze({
        slots: Object.freeze(slots),
        active,
        pending,
        manual_review: manualReview,
        pinned_tasks: slots.reduce(
          (total, slot) => total + slot.pinned_tasks,
          0,
        ),
        disabled: slots.filter(
          (slot) => slot.disabled_reason !== undefined,
        ).length,
        real_execution: "not_run" as const,
        synthetic: true as const,
      });
    });
  }

  /** 单槽位只读视图；未登记槽位 `precondition_failed`。 */
  get(actor: unknown, input: unknown): ExtensionActivationView {
    requireActor(actor);
    const parsed = parseInput(extensionSlotRefSchema, input);
    return runCommand(this.deps, "listExtensionActivations", () => {
      const view = this.list(actor).slots.find(
        (slot) => slot.slot_id === parsed.slot_id,
      );
      if (view === undefined) {
        throw new AppError("precondition_failed", "扩展槽位未登记");
      }
      return view;
    });
  }
}
