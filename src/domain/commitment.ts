/**
 * 事务状态机与合并规则。
 *
 * 完成必须有用户明确确认或经核验的业务回执；模型摘要、来源消失、上传成功
 * 或按钮点击都不能单独完成事务。
 */

import { AppError } from "../contracts/errors.js";
import {
  isInstant,
  type CommitmentKind,
  type CommitmentState,
  type DueConfirmation,
  type ObjectRef,
} from "../contracts/common.js";
import type { Commitment, CompletionEvidence, FieldName } from "../contracts/entities.js";
import { advanceRevision, expectGeneration, expectRevision } from "./invariants.js";
import { mergeSourceRefs } from "./sourceRefs.js";
import { isValidTimeZone } from "./time.js";

const ALLOWED_TRANSITIONS: Readonly<Record<CommitmentState, readonly CommitmentState[]>> = {
  candidate: ["confirmed", "dismissed"],
  confirmed: ["active", "cancelled"],
  active: ["waiting", "completed", "cancelled"],
  waiting: ["active", "completed", "cancelled"],
  completed: [],
  cancelled: [],
  dismissed: [],
};

const USER_AUTHORITATIVE_ORIGINS = new Set(["user_explicit", "host_verified"]);

const EDITABLE_STATES = new Set<CommitmentState>([
  "candidate",
  "confirmed",
  "active",
  "waiting",
]);

export function assertCommitmentTransition(
  from: CommitmentState,
  to: CommitmentState,
): void {
  if (!ALLOWED_TRANSITIONS[from].includes(to)) {
    throw new AppError("precondition_failed", `事务不能从 ${from} 变为 ${to}`);
  }
}

export function isTerminalCommitmentState(state: CommitmentState): boolean {
  return state === "completed" || state === "cancelled" || state === "dismissed";
}

function verifySourceRef(ref: CompletionEvidence["source_ref"]): void {
  if (
    typeof ref.source_id !== "string" ||
    ref.source_id.length === 0 ||
    !isInstant(ref.observed_at)
  ) {
    throw new AppError("precondition_failed", "完成依据来源无效");
  }
}

export function verifyCompletionEvidence(evidence: CompletionEvidence): void {
  if (evidence.kind === "user_explicit") {
    if (
      evidence.source_ref.source_kind !== "user_confirmed" ||
      evidence.source_ref.source_trust !== "user_explicit" ||
      !isInstant(evidence.confirmed_at)
    ) {
      throw new AppError("precondition_failed", "完成依据不是用户明确确认");
    }
    verifySourceRef(evidence.source_ref);
    return;
  }

  if (evidence.kind === "verified_receipt") {
    if (
      evidence.source_ref.source_trust !== "host_verified" ||
      typeof evidence.receipt_id !== "string" ||
      evidence.receipt_id.length === 0 ||
      evidence.receipt_id.length > 256 ||
      !isInstant(evidence.verified_at)
    ) {
      throw new AppError("precondition_failed", "完成依据不是已核验回执");
    }
    verifySourceRef(evidence.source_ref);
    return;
  }

  throw new AppError("precondition_failed", "完成依据无效");
}

export function confirmCommitment(
  item: Commitment,
  expectedRevision: number,
  now: string,
): Commitment {
  expectRevision(item.revision, expectedRevision);
  assertCommitmentTransition(item.state, "confirmed");
  return {
    ...item,
    state: "confirmed",
    revision: advanceRevision(item.revision),
    updated_at: now,
  };
}

export function activateCommitment(
  item: Commitment,
  expectedRevision: number,
  now: string,
  explicitStart: boolean,
): Commitment {
  expectRevision(item.revision, expectedRevision);
  assertCommitmentTransition(item.state, "active");
  if (item.next_action_ref === undefined && !explicitStart) {
    throw new AppError("precondition_failed", "开始事务需要下一动作或显式开始");
  }
  return {
    ...item,
    state: "active",
    revision: advanceRevision(item.revision),
    updated_at: now,
  };
}

export function markCommitmentWaiting(
  item: Commitment,
  expectedRevision: number,
  waitingForRef: ObjectRef,
  now: string,
): Commitment {
  expectRevision(item.revision, expectedRevision);
  assertCommitmentTransition(item.state, "waiting");
  if (waitingForRef.object_kind !== "commitment_waiting_for") {
    throw new AppError("precondition_failed", "等待对象类型无效");
  }
  return {
    ...item,
    state: "waiting",
    waiting_for_ref: waitingForRef,
    field_origins: { ...item.field_origins, waiting_for: "user_explicit" },
    revision: advanceRevision(item.revision),
    updated_at: now,
  };
}

export function resumeCommitment(
  item: Commitment,
  expectedRevision: number,
  now: string,
): Commitment {
  expectRevision(item.revision, expectedRevision);
  assertCommitmentTransition(item.state, "active");
  return {
    ...item,
    state: "active",
    revision: advanceRevision(item.revision),
    updated_at: now,
  };
}

export function completeCommitment(
  item: Commitment,
  expectedRevision: number,
  evidence: CompletionEvidence,
  now: string,
): Commitment {
  expectRevision(item.revision, expectedRevision);
  assertCommitmentTransition(item.state, "completed");
  verifyCompletionEvidence(evidence);
  return {
    ...item,
    state: "completed",
    completion_evidence: evidence,
    revision: advanceRevision(item.revision),
    updated_at: now,
  };
}

export function cancelCommitment(
  item: Commitment,
  expectedRevision: number,
  now: string,
): Commitment {
  expectRevision(item.revision, expectedRevision);
  assertCommitmentTransition(item.state, "cancelled");
  return {
    ...item,
    state: "cancelled",
    revision: advanceRevision(item.revision),
    updated_at: now,
  };
}

export function dismissCommitment(
  item: Commitment,
  expectedRevision: number,
  now: string,
): Commitment {
  expectRevision(item.revision, expectedRevision);
  assertCommitmentTransition(item.state, "dismissed");
  return {
    ...item,
    state: "dismissed",
    revision: advanceRevision(item.revision),
    updated_at: now,
  };
}

export interface CommitmentFieldPatch {
  readonly title_ref?: ObjectRef | undefined;
  readonly kind?: CommitmentKind | undefined;
  readonly due_at?: string | undefined;
  readonly due_timezone?: string | undefined;
  readonly clear_due?: boolean | undefined;
  readonly next_action_ref?: ObjectRef | undefined;
  readonly waiting_for_ref?: ObjectRef | undefined;
}

function withOrigin(
  origins: Commitment["field_origins"],
  field: FieldName,
): Commitment["field_origins"] {
  return { ...origins, [field]: "user_explicit" };
}

export function assertCommitmentEditable(
  item: Commitment,
  expectedRevision: number,
): void {
  expectRevision(item.revision, expectedRevision);
  if (!EDITABLE_STATES.has(item.state)) {
    throw new AppError("precondition_failed", "当前事务状态不可编辑");
  }
}

export function updateCommitmentFields(
  item: Commitment,
  expectedRevision: number,
  patch: CommitmentFieldPatch,
  now: string,
): Commitment {
  assertCommitmentEditable(item, expectedRevision);

  const hasAnyField =
    patch.title_ref !== undefined ||
    patch.kind !== undefined ||
    patch.due_at !== undefined ||
    patch.clear_due === true ||
    patch.next_action_ref !== undefined ||
    patch.waiting_for_ref !== undefined;
  if (!hasAnyField) {
    throw new AppError("invalid_request", "没有需要更新的字段");
  }

  let next: Commitment = { ...item };

  if (patch.title_ref !== undefined) {
    if (patch.title_ref.object_kind !== "commitment_title") {
      throw new AppError("precondition_failed", "标题引用类型无效");
    }
    next = {
      ...next,
      title_ref: patch.title_ref,
      field_origins: withOrigin(next.field_origins, "title"),
    };
  }

  if (patch.kind !== undefined) {
    next = {
      ...next,
      kind: patch.kind,
      field_origins: withOrigin(next.field_origins, "kind"),
    };
  }

  if (patch.next_action_ref !== undefined) {
    if (patch.next_action_ref.object_kind !== "commitment_next_action") {
      throw new AppError("precondition_failed", "下一动作引用类型无效");
    }
    next = {
      ...next,
      next_action_ref: patch.next_action_ref,
      field_origins: withOrigin(next.field_origins, "next_action"),
    };
  }

  if (patch.waiting_for_ref !== undefined) {
    if (patch.waiting_for_ref.object_kind !== "commitment_waiting_for") {
      throw new AppError("precondition_failed", "等待对象引用类型无效");
    }
    next = {
      ...next,
      waiting_for_ref: patch.waiting_for_ref,
      field_origins: withOrigin(next.field_origins, "waiting_for"),
    };
  }

  if (patch.clear_due === true) {
    const { due_at: _removedAt, due_timezone: _removedZone, ...withoutDue } = next;
    next = {
      ...withoutDue,
      due_confirmation: "not_applicable" satisfies DueConfirmation,
      field_origins: withOrigin(withoutDue.field_origins, "due"),
    };
  } else if (patch.due_at !== undefined) {
    if (patch.due_timezone === undefined || !isValidTimeZone(patch.due_timezone)) {
      throw new AppError("invalid_request", "截止时间需要有效时区");
    }
    if (!isInstant(patch.due_at)) {
      throw new AppError("invalid_request", "截止时间格式无效");
    }
    next = {
      ...next,
      due_at: patch.due_at,
      due_timezone: patch.due_timezone,
      due_confirmation: "confirmed",
      field_origins: withOrigin(next.field_origins, "due"),
    };
  }

  return {
    ...next,
    revision: advanceRevision(item.revision),
    updated_at: now,
  };
}

function sameRef(left: ObjectRef | undefined, right: ObjectRef | undefined): boolean {
  if (left === undefined || right === undefined) {
    return left === right;
  }
  return left.object_id === right.object_id && left.object_revision === right.object_revision;
}

function mergeUniqueStrings(
  left: readonly string[],
  right: readonly string[],
): readonly string[] {
  return [...new Set([...left, ...right])];
}

/**
 * 把同一来源的新候选合并进既有 candidate。
 *
 * 用户手改或宿主核验过的字段优先；非 candidate 状态不会被来源候选重写。
 * 来源版本、generation 和 tombstone 校验由调用方在同一事务内完成。
 */
export function mergeCandidateFields(
  existing: Commitment,
  incoming: Commitment,
  now: string,
): { readonly commitment: Commitment; readonly changed: boolean } {
  expectGeneration(existing.generation, incoming.generation);
  if (existing.state !== "candidate") {
    return { commitment: existing, changed: false };
  }

  let next: Commitment = { ...existing };
  let changed = false;

  const origins = existing.field_origins;
  const protectedOrigin = (field: FieldName): boolean => {
    const origin = origins[field];
    return origin !== undefined && USER_AUTHORITATIVE_ORIGINS.has(origin);
  };

  if (!protectedOrigin("title") && !sameRef(existing.title_ref, incoming.title_ref)) {
    next = {
      ...next,
      title_ref: incoming.title_ref,
      field_origins: {
        ...next.field_origins,
        title: incoming.field_origins.title ?? "inferred",
      },
    };
    changed = true;
  }

  if (!protectedOrigin("kind") && existing.kind !== incoming.kind) {
    next = {
      ...next,
      kind: incoming.kind,
      field_origins: {
        ...next.field_origins,
        kind: incoming.field_origins.kind ?? "inferred",
      },
    };
    changed = true;
  }

  if (
    !protectedOrigin("due") &&
    (existing.due_at !== incoming.due_at ||
      existing.due_timezone !== incoming.due_timezone ||
      existing.due_confirmation !== incoming.due_confirmation)
  ) {
    next = {
      ...next,
      due_at: incoming.due_at,
      due_timezone: incoming.due_timezone,
      due_confirmation: incoming.due_confirmation,
      field_origins: {
        ...next.field_origins,
        due: incoming.field_origins.due ?? "inferred",
      },
    };
    changed = true;
  }

  if (
    !protectedOrigin("next_action") &&
    !sameRef(existing.next_action_ref, incoming.next_action_ref)
  ) {
    next = {
      ...next,
      next_action_ref: incoming.next_action_ref,
      field_origins: {
        ...next.field_origins,
        next_action: incoming.field_origins.next_action ?? "inferred",
      },
    };
    changed = true;
  }

  if (
    !protectedOrigin("waiting_for") &&
    !sameRef(existing.waiting_for_ref, incoming.waiting_for_ref)
  ) {
    next = {
      ...next,
      waiting_for_ref: incoming.waiting_for_ref,
      field_origins: {
        ...next.field_origins,
        waiting_for: incoming.field_origins.waiting_for ?? "inferred",
      },
    };
    changed = true;
  }

  if (!protectedOrigin("project") && !sameRef(existing.project_or_course_ref, incoming.project_or_course_ref)) {
    next = {
      ...next,
      project_or_course_ref: incoming.project_or_course_ref,
      field_origins: {
        ...next.field_origins,
        project: incoming.field_origins.project ?? "inferred",
      },
    };
    changed = true;
  }

  const mergedSourceRefs = mergeSourceRefs(existing.source_refs, incoming.source_refs);
  const mergedInboxIds = mergeUniqueStrings(
    existing.linked_inbox_item_ids,
    incoming.linked_inbox_item_ids,
  ) as unknown as Commitment["linked_inbox_item_ids"];
  const mergedAccountIds = mergeUniqueStrings(existing.account_ids, incoming.account_ids);

  if (
    mergedSourceRefs.length !== existing.source_refs.length ||
    mergedInboxIds.length !== existing.linked_inbox_item_ids.length ||
    mergedAccountIds.length !== existing.account_ids.length
  ) {
    changed = true;
  }

  next = {
    ...next,
    source_refs: mergedSourceRefs,
    linked_inbox_item_ids: mergedInboxIds,
    account_ids: mergedAccountIds,
  };

  if (!changed) {
    return { commitment: existing, changed: false };
  }

  return {
    commitment: {
      ...next,
      revision: advanceRevision(existing.revision),
      updated_at: now,
    },
    changed: true,
  };
}

