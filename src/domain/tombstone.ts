/**
 * 遗忘抑制规则。
 *
 * tombstone 先于删除写入；后台候选必须同时满足 generation 与来源版本要求，
 * 才能写入同一目标。tombstone 不因对象被删除而消失。
 */

import { AppError } from "../contracts/errors.js";
import type {
  TombstoneMode,
  TombstoneTargetKind,
} from "../contracts/common.js";
import type { SuppressionTombstone } from "../contracts/entities.js";

export function tombstoneBlocks(
  tombstones: readonly SuppressionTombstone[],
  targetKind: TombstoneTargetKind,
  targetId: string,
  generation: number,
  sourceRevision: number,
): boolean {
  for (const tombstone of tombstones) {
    if (tombstone.target_kind !== targetKind || tombstone.target_id !== targetId) {
      continue;
    }
    if (generation <= tombstone.target_generation) {
      return true;
    }
    if (sourceRevision < tombstone.minimum_source_revision) {
      return true;
    }
  }
  return false;
}

export function assertForgetModeAllowed(
  targetKind: TombstoneTargetKind,
  mode: TombstoneMode,
): void {
  if (mode === "revoke_connection" && targetKind !== "account") {
    throw new AppError("precondition_failed", "revoke_connection 只适用于账户");
  }
  if (targetKind === "work_item" && mode !== "delete_local") {
    throw new AppError("precondition_failed", "对话任务只支持 delete_local");
  }
}
