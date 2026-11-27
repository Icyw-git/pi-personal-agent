/**
 * 个人事实状态机与后台写回规则。
 *
 * 用户纠正递增 generation，使仍持有旧 generation 的后台候选不能复活旧值。
 * 已确认事实不会被新的推断值覆盖；无法确定性合并时返回冲突。
 */

import { AppError } from "../contracts/errors.js";
import { isInstant, type FactState, type ObjectRef, type SourceRef } from "../contracts/common.js";
import type { PersonalFact, SuppressionTombstone } from "../contracts/entities.js";
import { advanceGeneration, advanceRevision, expectGeneration, expectRevision } from "./invariants.js";
import { tombstoneBlocks } from "./tombstone.js";

const ALLOWED_TRANSITIONS: Readonly<Record<FactState, readonly FactState[]>> = {
  candidate: ["confirmed", "rejected", "suppressed"],
  confirmed: ["suppressed", "expired"],
  rejected: [],
  suppressed: [],
  expired: [],
};

export function assertFactTransition(from: FactState, to: FactState): void {
  if (!ALLOWED_TRANSITIONS[from].includes(to)) {
    throw new AppError("precondition_failed", `事实不能从 ${from} 变为 ${to}`);
  }
}

export function factStateAt(item: PersonalFact, now: string): FactState {
  return (item.state === "candidate" || item.state === "confirmed") &&
    item.expires_at !== undefined && Date.parse(item.expires_at) <= Date.parse(now)
    ? "expired"
    : item.state;
}

export function maxFactSourceRevision(item: PersonalFact): number {
  let maximum = 0;
  for (const ref of item.source_refs) {
    if (ref.object_revision !== undefined && ref.object_revision > maximum) {
      maximum = ref.object_revision;
    }
  }
  return maximum;
}

function verifyConfirmationSource(sourceRef: SourceRef): void {
  if (
    sourceRef.source_kind !== "user_confirmed" ||
    sourceRef.source_trust !== "user_explicit" ||
    !isInstant(sourceRef.observed_at)
  ) {
    throw new AppError("precondition_failed", "事实确认来源无效");
  }
}

export function confirmFact(
  item: PersonalFact,
  expectedRevision: number,
  confirmationSource: SourceRef,
  now: string,
): PersonalFact {
  expectRevision(item.revision, expectedRevision);
  assertFactTransition(factStateAt(item, now), "confirmed");
  verifyConfirmationSource(confirmationSource);
  return {
    ...item,
    state: "confirmed",
    explicitness: "explicit",
    confirmed_at: now,
    source_refs: [...item.source_refs, confirmationSource],
    revision: advanceRevision(item.revision),
  };
}

export function rejectFact(
  item: PersonalFact,
  expectedRevision: number,
): PersonalFact {
  expectRevision(item.revision, expectedRevision);
  assertFactTransition(item.state, "rejected");
  return {
    ...item,
    state: "rejected",
    revision: advanceRevision(item.revision),
  };
}

export function correctFact(
  item: PersonalFact,
  expectedRevision: number,
  expectedGeneration: number,
  valueRef: ObjectRef,
  confirmationSource: SourceRef,
  now: string,
): PersonalFact {
  expectRevision(item.revision, expectedRevision);
  expectGeneration(item.generation, expectedGeneration);
  const state = factStateAt(item, now);
  if (state !== "candidate" && state !== "confirmed") {
    throw new AppError("precondition_failed", "当前事实状态不可纠正");
  }
  if (valueRef.object_kind !== "fact_value") {
    throw new AppError("precondition_failed", "事实值引用类型无效");
  }
  verifyConfirmationSource(confirmationSource);
  return {
    ...item,
    state: "confirmed",
    value_ref: valueRef,
    explicitness: "explicit",
    source_trust: "user_explicit",
    confirmed_at: now,
    observed_at: now,
    source_refs: [...item.source_refs, confirmationSource],
    generation: advanceGeneration(item.generation),
    revision: advanceRevision(item.revision),
  };
}

export function suppressFact(
  item: PersonalFact,
  expectedRevision: number,
): PersonalFact {
  expectRevision(item.revision, expectedRevision);
  // AUDIT-50：已抑制的事实再次执行“停止使用”是幂等操作，不再推进版本；
  // 这样 `stop_use → delete_local` 串联不会在第二步被状态机拒绝。
  if (item.state === "suppressed") {
    return item;
  }
  assertFactTransition(item.state, "suppressed");
  return {
    ...item,
    state: "suppressed",
    generation: advanceGeneration(item.generation),
    revision: advanceRevision(item.revision),
  };
}

export function expireFact(
  item: PersonalFact,
  expectedRevision: number,
): PersonalFact {
  expectRevision(item.revision, expectedRevision);
  assertFactTransition(item.state, "expired");
  return {
    ...item,
    state: "expired",
    revision: advanceRevision(item.revision),
  };
}

export interface CandidateWriteCheck {
  readonly existing: PersonalFact | undefined;
  readonly targetId: string;
  readonly generation: number;
  readonly sourceRevision: number;
  readonly tombstones: readonly SuppressionTombstone[];
  readonly contentDiffers: boolean;
}

/**
 * 后台候选写回前的统一校验。
 * 返回 true 表示同版本同内容，可视为幂等读取；其余情况要么允许继续，要么抛冲突。
 */
export function assertFactCandidateWritable(check: CandidateWriteCheck): boolean {
  if (
    tombstoneBlocks(
      check.tombstones,
      "fact",
      check.targetId,
      check.generation,
      check.sourceRevision,
    )
  ) {
    throw new AppError("revision_conflict", "目标事实已被抑制，旧候选不能写回");
  }

  const existing = check.existing;
  if (existing === undefined) {
    return false;
  }

  expectGeneration(existing.generation, check.generation);

  if (
    existing.state === "suppressed" ||
    existing.state === "rejected" ||
    existing.state === "expired"
  ) {
    throw new AppError("revision_conflict", "目标事实当前状态不接受新候选");
  }

  if (existing.state === "confirmed") {
    if (check.contentDiffers) {
      throw new AppError("revision_conflict", "已确认事实不会被推断值覆盖");
    }
    return true;
  }

  const currentSourceRevision = maxFactSourceRevision(existing);
  if (check.sourceRevision < currentSourceRevision) {
    throw new AppError("revision_conflict", "旧来源版本不能覆盖新事实");
  }
  if (check.sourceRevision === currentSourceRevision && check.contentDiffers) {
    throw new AppError("revision_conflict", "同来源版本对应了不同内容");
  }
  return !check.contentDiffers && check.sourceRevision === currentSourceRevision;
}
