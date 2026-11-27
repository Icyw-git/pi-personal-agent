/**
 * S1 切片 4：工作区补丁应用日志与恢复/回退的纯规则（设计 §6.3）。
 *
 * 只比较摘要与阶段：不替换文件、不操作 git、不读写用户工作区。
 */

import type {
  WorkspacePatchBatch,
  WorkspacePatchObservation,
  WorkspacePatchPreflightFinding,
  WorkspacePreflightReason,
  WorkspacePatchPreflightInput,
  WorkspaceRecoveryFileFinding,
  WorkspaceRecoveryFinding,
  WorkspaceRollbackFinding,
} from "../contracts/workspacePatch.js";

/**
 * 批次状态与逐文件阶段必须自洽（加载期与构造期共用）。
 *
 * 写入路径只有三种进度形态：`prepared` 全未应用、`applying` 部分应用、
 * `applied` 全应用；中断态保持中断时的进度（不可能全应用，`interrupt`
 * 拒绝已完成批次）。处置结论只属于中断态。篡改记录若让状态与阶段脱节，
 * 预检/回退/恢复都会以不存在的进度为基准，必须失败关闭。
 */
export function isWorkspacePatchConsistent(
  batch: WorkspacePatchBatch,
): boolean {
  const applied = batch.files.filter(
    (file) => file.state === "applied",
  ).length;
  const total = batch.files.length;
  switch (batch.state) {
    case "prepared":
      if (applied !== 0) {
        return false;
      }
      break;
    case "applying":
      if (applied === 0 || applied === total) {
        return false;
      }
      break;
    case "applied":
      if (applied !== total) {
        return false;
      }
      break;
    case "interrupted":
    case "recovery_required":
      if (applied === total) {
        return false;
      }
      break;
  }
  if (
    batch.resolution !== undefined &&
    batch.state !== "interrupted" &&
    batch.state !== "recovery_required"
  ) {
    return false;
  }
  return true;
}

/**
 * 恢复判定：只读日志与观察到的当前字节。
 *
 * - 已等于 after：`applied`，包括替换后进度尚未落盘的窗口；
 * - 仍等于 before（或新增文件仍不存在）：`not_applied`；
 * - 第三种内容：`modified`，必须人工核对，不猜测意图；
 * - 没有该文件的观察：`unknown`，不能把“未提供”当作“已确认不存在”。
 *
 * 只有真正中断的批次才做恢复判定：对 `prepared`/`applying`/`applied` 批次
 * 返回 `not_interrupted`，避免把正常批次伪造成“中断待恢复”。
 */
export function assessWorkspaceRecovery(
  batch: WorkspacePatchBatch,
  observations: readonly WorkspacePatchObservation[],
): WorkspaceRecoveryFinding {
  if (batch.state !== "interrupted" && batch.state !== "recovery_required") {
    return Object.freeze({
      batch_id: batch.batch_id,
      state: "not_interrupted" as const,
      files: Object.freeze([]),
      not_applied: 0,
      applied: 0,
      modified: 0,
      unknown: 0,
      reapply: "not_run" as const,
      grants: "none" as const,
    });
  }
  const observed = new Map(
    observations.map((item) => [item.path, item.digest] as const),
  );
  const files: WorkspaceRecoveryFileFinding[] = batch.files.map((file) => {
    // 必须区分“没有观察”与“观察到不存在”：前者无法推断，后者才是 before。
    if (!observed.has(file.path)) {
      return Object.freeze({
        path: file.path,
        state: "unknown" as const,
        needs_review: true,
      });
    }
    const digest = observed.get(file.path);
    if (digest !== undefined && digest === file.after_digest) {
      return Object.freeze({
        path: file.path,
        state: "applied" as const,
        needs_review: false,
      });
    }
    const beforeMatches = file.exists_before
      ? digest === file.before_digest
      : digest === undefined;
    if (beforeMatches) {
      return Object.freeze({
        path: file.path,
        state: "not_applied" as const,
        needs_review: false,
      });
    }
    return Object.freeze({
      path: file.path,
      state: "modified" as const,
      needs_review: true,
    });
  });
  return Object.freeze({
    batch_id: batch.batch_id,
    state:
      batch.state === "recovery_required"
        ? ("recovery_required" as const)
        : ("interrupted" as const),
    files: Object.freeze(files),
    not_applied: files.filter((file) => file.state === "not_applied").length,
    applied: files.filter((file) => file.state === "applied").length,
    modified: files.filter((file) => file.state === "modified").length,
    unknown: files.filter((file) => file.state === "unknown").length,
    reapply: "not_run" as const,
    grants: "none" as const,
  });
}

/**
 * 回退判定：只还原当前仍精确等于 after 的文件。
 *
 * 其余文件分三种，不能混为一谈：
 * - 仍为 before（或新增文件仍不存在）：本批从未应用到该文件，无需还原；
 * - 第三种内容：用户已修改，保留并计入 `keep_modified`，整体 `rollback_blocked`；
 * - 没有该文件的观察：`unknown`，无法确认是否仍为 after，必须人工补齐观察，
 *   不能默认“可还原”或“未应用”。
 *
 * 不操作 git、不撤回远端效果、不恢复已撤销权限。
 */
export function assessWorkspaceRollback(
  batch: WorkspacePatchBatch,
  observations: readonly WorkspacePatchObservation[],
): WorkspaceRollbackFinding {
  const observed = new Map(
    observations.map((item) => [item.path, item.digest] as const),
  );
  const restore: string[] = [];
  const keep: string[] = [];
  const untouched: string[] = [];
  const unknown: string[] = [];
  for (const file of batch.files) {
    if (!observed.has(file.path)) {
      unknown.push(file.path);
      continue;
    }
    const digest = observed.get(file.path);
    if (digest !== undefined && digest === file.after_digest) {
      restore.push(file.path);
      continue;
    }
    const beforeMatches = file.exists_before
      ? digest === file.before_digest
      : digest === undefined;
    if (beforeMatches) {
      untouched.push(file.path);
    } else {
      keep.push(file.path);
    }
  }
  return Object.freeze({
    batch_id: batch.batch_id,
    state:
      keep.length === 0 && unknown.length === 0
        ? ("rolled_back" as const)
        : ("rollback_blocked" as const),
    restore: Object.freeze(restore),
    keep_modified: Object.freeze(keep),
    not_applied: Object.freeze(untouched),
    unknown: Object.freeze(unknown),
    git_operations: "none" as const,
    grants: "none" as const,
  });
}

/**
 * 应用前预检（§6.3 第 1–2 点）。
 *
 * 固定顺序：批次状态 → 基线 → 批准 → 策略 → 逐文件当前字节。
 * 任一路径缺少观察或与 before 不符，整批零写入。新增文件必须明确观察为不存在。
 * 预检通过也只表示“可以尝试替换”，不代表已写入。
 */
export function preflightWorkspacePatch(
  batch: WorkspacePatchBatch,
  input: WorkspacePatchPreflightInput,
): WorkspacePatchPreflightFinding {
  const blocked = (
    reason: WorkspacePreflightReason,
    conflicts: readonly string[] = [],
  ): WorkspacePatchPreflightFinding =>
    Object.freeze({
      batch_id: batch.batch_id,
      outcome: "blocked" as const,
      reason,
      conflicts: Object.freeze([...conflicts]),
      writes: "none" as const,
      grants: "none" as const,
      real_execution: "not_run" as const,
    });

  if (batch.state !== "prepared") {
    return blocked("batch_not_prepared");
  }
  // 已登记回退结论的批次不再进入替换阶段（崩溃窗口内可能在 prepared 就回退）。
  if (batch.rollback !== undefined) {
    return blocked("already_rolled_back");
  }
  if (input.baseline_digest !== batch.baseline_digest) {
    return blocked("baseline_mismatch");
  }
  if (input.approval_digest !== batch.approval_digest) {
    return blocked("approval_mismatch");
  }
  if (input.policy_digest !== batch.policy_digest) {
    return blocked("policy_mismatch");
  }

  const observed = new Map(
    input.observations.map((item) => [item.path, item.digest] as const),
  );
  const conflicts: string[] = [];
  for (const file of batch.files) {
    if (!observed.has(file.path)) {
      conflicts.push(file.path);
      continue;
    }
    const digest = observed.get(file.path);
    if (file.exists_before) {
      if (digest !== file.before_digest) {
        conflicts.push(file.path);
      }
    } else if (digest !== undefined) {
      // 新增文件在预检时必须不存在；已存在即外部创建。
      conflicts.push(file.path);
    }
  }
  if (conflicts.length > 0) {
    return blocked("external_edit", conflicts);
  }
  return Object.freeze({
    batch_id: batch.batch_id,
    outcome: "ready" as const,
    conflicts: Object.freeze([]),
    writes: "none" as const,
    grants: "none" as const,
    real_execution: "not_run" as const,
  });
}
