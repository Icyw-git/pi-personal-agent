/**
 * S1 切片 4：工作区补丁应用日志台账（设计 §6.3）。
 *
 * 只登记批次、逐文件阶段与恢复/回退判定：不替换真实文件、不操作 git、
 * 不读写用户工作区。
 */

import { AppError } from "../contracts/errors.js";
import {
  workspacePatchAssessInputSchema,
  workspacePatchInterruptInputSchema,
  workspacePatchPrepareInputSchema,
  workspacePatchPreflightInputSchema,
  workspacePatchResolutionInputSchema,
  workspacePatchBatchRefSchema,
  workspacePatchBatchSchema,
  workspacePatchFileStageInputSchema,
  WORKSPACE_PATCH_MAX_BATCHES,
  type WorkspacePatchBatch,
  type WorkspacePatchBatchView,
  type WorkspacePatchFile,
  type WorkspacePatchPreflightFinding,
  type WorkspacePatchListView,
  type WorkspacePatchPrepareResult,
  type WorkspaceInterruptResult,
  type WorkspaceResolutionResult,
  type WorkspacePatchStageResult,
  type WorkspaceRollbackResult,
  type WorkspaceRecoveryFinding,
} from "../contracts/workspacePatch.js";
import { parseInput } from "../contracts/schemas.js";
import {
  assessWorkspaceRecovery,
  assessWorkspaceRollback,
  isWorkspacePatchConsistent,
  preflightWorkspacePatch,
} from "../domain/workspacePatch.js";
import {
  requireActor,
  runCommand,
  type ApplicationDeps,
} from "./support.js";

/** 单批次持久化上限；超限失败关闭，不截断日志。 */
const MAX_BATCH_RECORD_BYTES = 256 * 1024;

/** 冻结批次与逐文件记录，避免调用方改写持久日志。 */
function freezeBatch(batch: WorkspacePatchBatch): WorkspacePatchBatch {
  return Object.freeze({
    ...batch,
    files: Object.freeze(batch.files.map((file) => Object.freeze({ ...file }))),
    ...(batch.rollback === undefined
      ? {}
      : { rollback: Object.freeze({ ...batch.rollback }) }),
    ...(batch.resolution === undefined
      ? {}
      : { resolution: Object.freeze({ ...batch.resolution }) }),
  });
}

export class WorkspacePatchService {
  private batches = new Map<string, WorkspacePatchBatch>();

  constructor(
    private readonly deps: ApplicationDeps,
    batches: unknown,
  ) {
    const parsed = parseInput(workspacePatchBatchSchema.array(), batches);
    for (const batch of parsed) {
      if (this.batches.has(batch.batch_id)) {
        throw new AppError("invalid_request", "补丁批次标识重复");
      }
      // §6.3：状态与逐文件阶段必须自洽；宿主声明的批次同样不例外。
      if (!isWorkspacePatchConsistent(batch)) {
        throw new AppError("invalid_request", "补丁批次状态与文件阶段不一致");
      }
      this.batches.set(batch.batch_id, freezeBatch(batch));
    }
    // 首次写入缺失批次，再以持久日志为准加载（日志权威，保留既有进度）。
    this.persistAll();
    this.loadStored();
  }

  /** 从持久存储加载批次记录并重新校验；不存在时保持构造期声明。 */
  private loadStored(): void {
    const stored = this.deps.store.read((tx) => tx.listWorkspacePatches());
    if (stored.length === 0) {
      return;
    }
    const loaded = new Map<string, WorkspacePatchBatch>();
    for (const record of stored) {
      let parsed: WorkspacePatchBatch;
      try {
        parsed = parseInput(
          workspacePatchBatchSchema,
          JSON.parse(record),
        ) as WorkspacePatchBatch;
      } catch {
        throw new AppError("internal_error", "补丁批次记录无效");
      }
      if (loaded.has(parsed.batch_id)) {
        throw new AppError("internal_error", "补丁批次记录重复");
      }
      // §6.3：加载期重跑状态/阶段自洽校验；篡改记录不得改变预检与回退结论。
      if (!isWorkspacePatchConsistent(parsed)) {
        throw new AppError("internal_error", "补丁批次记录状态与文件阶段不一致");
      }
      loaded.set(parsed.batch_id, freezeBatch(parsed));
    }
    this.batches.clear();
    for (const [batchId, batch] of loaded) {
      this.batches.set(batchId, batch);
    }
  }

  /** 保存单个批次；保存成功后才替换内存状态。 */
  private persistBatch(batch: WorkspacePatchBatch): void {
    const json = JSON.stringify(batch);
    if (Buffer.byteLength(json, "utf8") > MAX_BATCH_RECORD_BYTES) {
      throw new AppError("payload_too_large", "补丁批次记录超过允许大小");
    }
    this.deps.store.transaction((tx) =>
      tx.saveWorkspacePatch(batch.batch_id, json, this.deps.clock.now()),
    );
    this.batches.set(batch.batch_id, freezeBatch(batch));
  }

  /** 构造期写入所有声明的批次（仅首次或缺失记录时）。 */
  private persistAll(): void {
    const stored = new Set<string>();
    for (const record of this.deps.store.read((tx) =>
      tx.listWorkspacePatches(),
    )) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(record);
      } catch {
        // 已存日志损坏：构造期失败关闭，不能按“无记录”覆盖写入。
        throw new AppError("internal_error", "补丁批次记录无效");
      }
      const batchId =
        typeof parsed === "object" && parsed !== null
          ? (parsed as { batch_id?: unknown }).batch_id
          : undefined;
      stored.add(typeof batchId === "string" ? batchId : "");
    }
    for (const batch of this.batches.values()) {
      if (stored.has(batch.batch_id)) {
        continue;
      }
      this.deps.store.transaction((tx) =>
        tx.saveWorkspacePatch(
          batch.batch_id,
          JSON.stringify(batch),
          this.deps.clock.now(),
        ),
      );
    }
  }

  /**
   * 准备批次（§6.3 第 1 点）：先把本批意图持久登记，再允许进入替换阶段。
   *
   * 只登记路径、存在性与前后摘要：不接收字节、不写暂存区、不替换文件。
   * 登记失败即抛错，调用方不得继续替换——保证“持久意图写入失败时目标
   * 工作区零写入”。
   */
  prepare(actor: unknown, input: unknown): WorkspacePatchPrepareResult {
    requireActor(actor);
    const parsed = parseInput(workspacePatchPrepareInputSchema, input);
    return runCommand(this.deps, "prepareWorkspacePatch", () => {
      if (this.batches.has(parsed.batch_id)) {
        return Object.freeze({
          outcome: "rejected" as const,
          batch_id: parsed.batch_id,
          reason: "batch_exists" as const,
        });
      }
      if (this.batches.size >= WORKSPACE_PATCH_MAX_BATCHES) {
        return Object.freeze({
          outcome: "rejected" as const,
          batch_id: parsed.batch_id,
          reason: "capacity_exceeded" as const,
        });
      }
      const batch: WorkspacePatchBatch = Object.freeze({
        batch_id: parsed.batch_id,
        approval_digest: parsed.approval_digest,
        policy_digest: parsed.policy_digest,
        baseline_digest: parsed.baseline_digest,
        state: "prepared" as const,
        files: Object.freeze(
          parsed.files.map((file) =>
            Object.freeze({ ...file, state: "pending" as const }),
          ),
        ),
        recorded_at: this.deps.clock.now(),
        synthetic: true as const,
      });
      // 保存失败直接抛出：不进入内存，也不得开始替换。
      this.persistBatch(batch);
      return Object.freeze({
        outcome: "prepared" as const,
        batch_id: batch.batch_id,
        file_count: batch.files.length,
        writes: "none" as const,
        grants: "none" as const,
        real_execution: "not_run" as const,
      });
    });
  }

  private batchOf(batchId: string): WorkspacePatchBatch {
    const batch = this.batches.get(batchId);
    if (batch === undefined) {
      throw new AppError("precondition_failed", "补丁批次未登记");
    }
    return batch;
  }

  /**
   * 推进单个文件的阶段：只允许 `pending → applied`，不回退阶段。
   *
   * §6.3 第 2 点要求“每个文件提交前复核当前字节与预期，持久记录逐文件阶段”。
   * 调用方必须报告提交后实际字节摘要；不等于本批 after 即拒绝推进，
   * 避免未替换就标记 `applied`，让日志失去可信度。
   *
   * 批次状态随进度更新：全部 applied 记 `applied`，否则记 `applying`。
   */
  stageFile(actor: unknown, input: unknown): WorkspacePatchStageResult {
    requireActor(actor);
    const parsed = parseInput(workspacePatchFileStageInputSchema, input);
    return runCommand(this.deps, "stageWorkspacePatchFile", () => {
      const batch = this.batchOf(parsed.batch_id);
      const index = batch.files.findIndex((file) => file.path === parsed.path);
      if (index < 0) {
        return Object.freeze({
          outcome: "rejected" as const,
          batch_id: batch.batch_id,
          reason: "file_not_in_batch" as const,
        });
      }
      // 已登记回退结论的批次不得再推进，避免回退后又重新应用。
      if (batch.rollback !== undefined) {
        return Object.freeze({
          outcome: "rejected" as const,
          batch_id: batch.batch_id,
          reason: "already_rolled_back" as const,
        });
      }
      // §6.3：prepared 首次推进即进入 applying；中断或已完成后不得继续替换。
      if (batch.state !== "prepared" && batch.state !== "applying") {
        return Object.freeze({
          outcome: "rejected" as const,
          batch_id: batch.batch_id,
          reason:
            batch.state === "interrupted" ||
            batch.state === "recovery_required"
              ? ("batch_already_interrupted" as const)
              : ("batch_not_applying" as const),
        });
      }
      const file = batch.files[index] as WorkspacePatchFile;
      if (file.state === "applied") {
        return Object.freeze({
          outcome: "rejected" as const,
          batch_id: batch.batch_id,
          reason: "stage_regression" as const,
        });
      }
      // 提交后字节必须等于本批 after；否则说明未替换或已被再次修改。
      if (parsed.observed_digest !== file.after_digest) {
        return Object.freeze({
          outcome: "rejected" as const,
          batch_id: batch.batch_id,
          reason: "stage_digest_mismatch" as const,
        });
      }
      const files = [...batch.files];
      files[index] = Object.freeze({ ...file, state: "applied" as const });
      const appliedFiles = files.filter((item) => item.state === "applied").length;
      const next: WorkspacePatchBatch = Object.freeze({
        ...batch,
        files: Object.freeze(files),
        state:
          appliedFiles === files.length
            ? ("applied" as const)
            : ("applying" as const),
      });
      this.persistBatch(next);
      return Object.freeze({
        outcome: next.state === "applied" ? ("applied" as const) : ("applying" as const),
        batch_id: next.batch_id,
        path: parsed.path,
        applied_files: appliedFiles,
        pending_files: files.length - appliedFiles,
        real_execution: "not_run" as const,
      });
    });
  }

  /**
   * 登记中断（§6.3：中断进入 interrupted / recovery_required）。
   *
   * 外部编辑与写入失败标 recovery_required，其余标 interrupted。
   * 只改状态：不恢复、不回退、不重放补丁，已应用文件保持原状。
   */
  interrupt(actor: unknown, input: unknown): WorkspaceInterruptResult {
    requireActor(actor);
    const parsed = parseInput(workspacePatchInterruptInputSchema, input);
    return runCommand(this.deps, "interruptWorkspacePatch", () => {
      const batch = this.batches.get(parsed.batch_id);
      if (batch === undefined) {
        return Object.freeze({
          outcome: "rejected" as const,
          batch_id: parsed.batch_id,
          reason: "unknown_batch" as const,
        });
      }
      if (
        batch.state === "interrupted" ||
        batch.state === "recovery_required"
      ) {
        return Object.freeze({
          outcome: "rejected" as const,
          batch_id: batch.batch_id,
          reason: "batch_already_interrupted" as const,
        });
      }
      // §6.3：已完成批次不是中断，标成中断会把正常完成伪造成待恢复。
      if (batch.state === "applied") {
        return Object.freeze({
          outcome: "rejected" as const,
          batch_id: batch.batch_id,
          reason: "batch_already_applied" as const,
        });
      }
      // 已登记回退结论的批次同理：回退后不再“中断待恢复”。
      if (batch.rollback !== undefined) {
        return Object.freeze({
          outcome: "rejected" as const,
          batch_id: batch.batch_id,
          reason: "already_rolled_back" as const,
        });
      }
      const needsRecovery =
        parsed.reason === "external_edit" || parsed.reason === "write_failed";
      const state = needsRecovery
        ? ("recovery_required" as const)
        : ("interrupted" as const);
      const next: WorkspacePatchBatch = Object.freeze({ ...batch, state });
      this.persistBatch(next);
      const applied = next.files.filter((file) => file.state === "applied").length;
      return Object.freeze({
        outcome: state,
        batch_id: next.batch_id,
        reason: parsed.reason,
        applied_files: applied,
        pending_files: next.files.length - applied,
        reapply: "not_run" as const,
        grants: "none" as const,
        real_execution: "not_run" as const,
      });
    });
  }

  /**
   * 登记恢复处置（§6.3 第 3–4 点）。
   *
   * 只记录结论：放弃 / 需要重新批准 / 转人工。原批准或策略已变化时
   * `reapproval_required=true`，任何继续推进都必须重新批准；这里不重放
   * 失效批准、不重执行补丁、不改写原批准或策略摘要。
   *
   * 同一批次只登记一次处置，避免后续结论覆盖已定的事实。
   */
  resolve(actor: unknown, input: unknown): WorkspaceResolutionResult {
    requireActor(actor);
    const parsed = parseInput(workspacePatchResolutionInputSchema, input);
    return runCommand(this.deps, "resolveWorkspacePatch", () => {
      const batch = this.batches.get(parsed.batch_id);
      if (batch === undefined) {
        return Object.freeze({
          outcome: "rejected" as const,
          batch_id: parsed.batch_id,
          reason: "unknown_batch" as const,
        });
      }
      // 已回退是终态：不能再补登记“接下来怎么办”的处置结论。放在状态门
      // 之前，否则崩溃窗口（回退后仍为 prepared）会先报 batch_not_interrupted。
      if (batch.rollback !== undefined) {
        return Object.freeze({
          outcome: "rejected" as const,
          batch_id: batch.batch_id,
          reason: "already_rolled_back" as const,
        });
      }
      if (
        batch.state !== "interrupted" &&
        batch.state !== "recovery_required"
      ) {
        return Object.freeze({
          outcome: "rejected" as const,
          batch_id: batch.batch_id,
          reason: "batch_not_interrupted" as const,
        });
      }
      if (batch.resolution !== undefined) {
        return Object.freeze({
          outcome: "rejected" as const,
          batch_id: batch.batch_id,
          reason: "already_resolved" as const,
        });
      }
      const stale =
        parsed.approval_digest !== batch.approval_digest ||
        parsed.policy_digest !== batch.policy_digest;
      // 放弃表示不再推进，无需重新批准；其余处置在批准/策略变化时必须重批。
      const reapprovalRequired = stale && parsed.action !== "abandon";
      const next: WorkspacePatchBatch = Object.freeze({
        ...batch,
        resolution: Object.freeze({
          action: parsed.action,
          reapproval_required: reapprovalRequired,
          recorded_at: this.deps.clock.now(),
        }),
      });
      this.persistBatch(next);
      return Object.freeze({
        outcome: "recorded" as const,
        batch_id: next.batch_id,
        action: parsed.action,
        reapproval_required: reapprovalRequired,
        grants: "none" as const,
        real_execution: "not_run" as const,
      });
    });
  }

  /**
   * 应用前预检：任一冲突整批零写入，预检本身不写任何字节。
   *
   * 写锁只能约束合作写者；预检通过后替换阶段仍须逐文件复核。
   */
  preflight(actor: unknown, input: unknown): WorkspacePatchPreflightFinding {
    requireActor(actor);
    const parsed = parseInput(workspacePatchPreflightInputSchema, input);
    return runCommand(this.deps, "preflightWorkspacePatch", () =>
      preflightWorkspacePatch(this.batchOf(parsed.batch_id), parsed),
    );
  }

  /** 恢复判定：只读日志与调用方报告的观察，不重新执行补丁。 */
  recovery(actor: unknown, input: unknown): WorkspaceRecoveryFinding {
    requireActor(actor);
    const parsed = parseInput(workspacePatchAssessInputSchema, input);
    return runCommand(this.deps, "recoverWorkspacePatch", () =>
      assessWorkspaceRecovery(
        this.batchOf(parsed.batch_id),
        parsed.observations,
      ),
    );
  }

  /**
   * 回退判定并登记结论（§6.3 第 4 点）。
   *
   * 只还原仍为 after 的文件；其余保留并报告。回退结论写入批次日志，
   * 同一批次只登记一次，重复回退 `already_rolled_back`，避免用过期观察
   * 覆盖上一次结论。不操作 git、不撤回远端效果、不恢复已撤销权限。
   */
  rollback(actor: unknown, input: unknown): WorkspaceRollbackResult {
    requireActor(actor);
    const parsed = parseInput(workspacePatchAssessInputSchema, input);
    return runCommand(this.deps, "rollbackWorkspacePatch", () => {
      const batch = this.batchOf(parsed.batch_id);
      if (batch.rollback !== undefined) {
        return Object.freeze({
          outcome: "rejected" as const,
          batch_id: batch.batch_id,
          reason: "already_rolled_back" as const,
        });
      }
      const finding = assessWorkspaceRollback(batch, parsed.observations);
      // 观察不完整时不能登记结论：缺少观察的文件既不能确认可还原，也不能
      // 断言未应用，写入结论会让后续判定建立在“未确认即不存在”上。
      if (finding.unknown.length > 0) {
        return Object.freeze({
          outcome: "rejected" as const,
          batch_id: batch.batch_id,
          reason: "incomplete_observation" as const,
        });
      }
      // 日志无已应用文件、观察也没有任何 after 字节，且没有用户修改：
      // 本批从未写入，回退无从谈起，不能报成“回退受阻”。
      const loggedApplied = batch.files.some((file) => file.state === "applied");
      if (
        !loggedApplied &&
        finding.restore.length === 0 &&
        finding.keep_modified.length === 0
      ) {
        return Object.freeze({
          outcome: "rejected" as const,
          batch_id: batch.batch_id,
          reason: "nothing_applied" as const,
        });
      }
      this.persistBatch(
        Object.freeze({
          ...batch,
          rollback: Object.freeze({
            state: finding.state,
            restore_count: finding.restore.length,
            keep_count: finding.keep_modified.length,
            not_applied_count: finding.not_applied.length,
            recorded_at: this.deps.clock.now(),
          }),
        }),
      );
      return Object.freeze({
        outcome: finding.state,
        batch_id: finding.batch_id,
        restore: finding.restore,
        keep_modified: finding.keep_modified,
        not_applied: finding.not_applied,
        unknown: finding.unknown,
        git_operations: "none" as const,
        real_execution: "not_run" as const,
      });
    });
  }

  /** 只读列表：批次状态与文件计数。 */
  list(actor: unknown): WorkspacePatchListView {
    requireActor(actor);
    return runCommand(this.deps, "listWorkspacePatches", () => {
      const batches: WorkspacePatchBatchView[] = [...this.batches.values()]
        .sort((left, right) => left.batch_id.localeCompare(right.batch_id))
        .map((batch) => this.view(batch));
      return Object.freeze({
        batches: Object.freeze(batches),
        total: batches.length,
        applied: batches.filter((item) => item.state === "applied").length,
        interrupted: batches.filter(
          (item) => item.state === "interrupted" || item.state === "recovery_required",
        ).length,
        real_execution: "not_run" as const,
        synthetic: true as const,
      });
    });
  }

  /** 单批次只读视图；未登记 `precondition_failed`。 */
  get(actor: unknown, input: unknown): WorkspacePatchBatchView {
    requireActor(actor);
    const parsed = parseInput(workspacePatchBatchRefSchema, input);
    return runCommand(this.deps, "listWorkspacePatches", () =>
      this.view(this.batchOf(parsed.batch_id)),
    );
  }

  private view(batch: WorkspacePatchBatch): WorkspacePatchBatchView {
    const applied = batch.files.filter((file) => file.state === "applied").length;
    return Object.freeze({
      batch_id: batch.batch_id,
      state: batch.state,
      file_count: batch.files.length,
      applied_files: applied,
      pending_files: batch.files.length - applied,
      ...(batch.rollback === undefined
        ? {}
        : {
            rollback_state: batch.rollback.state,
            rollback_restore: batch.rollback.restore_count,
            rollback_keep: batch.rollback.keep_count,
            rollback_not_applied: batch.rollback.not_applied_count,
          }),
      ...(batch.resolution === undefined
        ? {}
        : {
            resolution_action: batch.resolution.action,
            reapproval_required: batch.resolution.reapproval_required,
          }),
      grants: "none" as const,
      real_execution: "not_run" as const,
    });
  }
}
