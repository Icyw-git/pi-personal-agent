/**
 * 收集箱状态机。
 *
 * accepted 只表示允许后续领域处理，不代表事实确认、外部写或业务完成。
 */

import { AppError } from "../contracts/errors.js";
import type { InboxState } from "../contracts/common.js";
import type { InboxItem } from "../contracts/entities.js";
import type { CommitmentId } from "../contracts/ids.js";
import { advanceRevision, expectRevision } from "./invariants.js";
import type { ErrorCode } from "../contracts/errors.js";

const ALLOWED_TRANSITIONS: Readonly<Record<InboxState, readonly InboxState[]>> = {
  received: ["triaging"],
  triaging: ["needs_review", "deferred", "dismissed", "failed"],
  needs_review: ["accepted", "dismissed"],
  accepted: ["converted", "archived"],
  converted: ["archived"],
  deferred: ["triaging"],
  dismissed: ["archived"],
  failed: ["triaging"],
  archived: [],
};

export function assertInboxTransition(from: InboxState, to: InboxState): void {
  if (!ALLOWED_TRANSITIONS[from].includes(to)) {
    throw new AppError("precondition_failed", `收集项不能从 ${from} 变为 ${to}`);
  }
}

function updateInbox(
  item: InboxItem,
  expectedRevision: number,
  now: string,
  patch: Partial<InboxItem>,
): InboxItem {
  expectRevision(item.revision, expectedRevision);
  return {
    ...item,
    ...patch,
    revision: advanceRevision(item.revision),
    updated_at: now,
  };
}

export function beginInboxTriage(
  item: InboxItem,
  expectedRevision: number,
  now: string,
): InboxItem {
  expectRevision(item.revision, expectedRevision);
  assertInboxTransition(item.state, "triaging");
  const next: InboxItem = {
    ...item,
    state: "triaging",
    revision: advanceRevision(item.revision),
    updated_at: now,
  };
  if (item.parse_error_code !== undefined) {
    const { parse_error_code: _removed, ...rest } = next;
    return rest;
  }
  return next;
}

function addLinkedCommitment(
  linked: readonly CommitmentId[],
  commitmentId: CommitmentId,
): readonly CommitmentId[] {
  return linked.includes(commitmentId) ? linked : [...linked, commitmentId];
}

export function finishInboxTriage(
  item: InboxItem,
  expectedRevision: number,
  now: string,
  commitmentId: CommitmentId,
): InboxItem {
  expectRevision(item.revision, expectedRevision);
  assertInboxTransition(item.state, "needs_review");
  return {
    ...item,
    state: "needs_review",
    linked_commitment_ids: addLinkedCommitment(item.linked_commitment_ids, commitmentId),
    revision: advanceRevision(item.revision),
    updated_at: now,
  };
}

export function failInboxTriage(
  item: InboxItem,
  expectedRevision: number,
  now: string,
  parseErrorCode: ErrorCode,
): InboxItem {
  expectRevision(item.revision, expectedRevision);
  assertInboxTransition(item.state, "failed");
  return {
    ...item,
    state: "failed",
    parse_error_code: parseErrorCode,
    revision: advanceRevision(item.revision),
    updated_at: now,
  };
}

export function acceptInbox(
  item: InboxItem,
  expectedRevision: number,
  now: string,
): InboxItem {
  expectRevision(item.revision, expectedRevision);
  assertInboxTransition(item.state, "accepted");
  return updateInbox(item, expectedRevision, now, { state: "accepted" });
}

export function convertInbox(
  item: InboxItem,
  expectedRevision: number,
  now: string,
  commitmentId: CommitmentId,
): InboxItem {
  expectRevision(item.revision, expectedRevision);
  assertInboxTransition(item.state, "converted");
  return {
    ...item,
    state: "converted",
    linked_commitment_ids: addLinkedCommitment(item.linked_commitment_ids, commitmentId),
    revision: advanceRevision(item.revision),
    updated_at: now,
  };
}

/**
 * 确认候选事务时把来源收集项推进到 converted。
 * needs_review → accepted → converted 是两条合法转移，因此可能增加两个 revision。
 */
export function advanceInboxToConverted(
  item: InboxItem,
  now: string,
  commitmentId: CommitmentId,
): InboxItem {
  if (item.state === "converted") {
    return {
      ...item,
      linked_commitment_ids: addLinkedCommitment(item.linked_commitment_ids, commitmentId),
    };
  }
  let current = item;
  if (current.state === "needs_review") {
    current = acceptInbox(current, current.revision, now);
  }
  if (current.state !== "accepted") {
    throw new AppError("precondition_failed", "来源收集项当前不可转换");
  }
  return convertInbox(current, current.revision, now, commitmentId);
}

export function dismissInbox(
  item: InboxItem,
  expectedRevision: number,
  now: string,
): InboxItem {
  expectRevision(item.revision, expectedRevision);
  assertInboxTransition(item.state, "dismissed");
  return updateInbox(item, expectedRevision, now, { state: "dismissed" });
}

export function deferInbox(
  item: InboxItem,
  expectedRevision: number,
  now: string,
): InboxItem {
  expectRevision(item.revision, expectedRevision);
  assertInboxTransition(item.state, "deferred");
  return updateInbox(item, expectedRevision, now, { state: "deferred" });
}

export function resumeInbox(
  item: InboxItem,
  expectedRevision: number,
  now: string,
): InboxItem {
  expectRevision(item.revision, expectedRevision);
  assertInboxTransition(item.state, "triaging");
  return updateInbox(item, expectedRevision, now, { state: "triaging" });
}

export function archiveInbox(
  item: InboxItem,
  expectedRevision: number,
  now: string,
): InboxItem {
  expectRevision(item.revision, expectedRevision);
  assertInboxTransition(item.state, "archived");
  return updateInbox(item, expectedRevision, now, { state: "archived" });
}

/**
 * 遗忘专用：停止使用收集项时直接进入 archived 保留状态。
 * 这是抑制路径，不经过普通用户操作的状态链，但同样保留 tombstone 与 revision。
 */
export function archiveInboxForForget(
  item: InboxItem,
  expectedRevision: number,
  now: string,
): InboxItem {
  expectRevision(item.revision, expectedRevision);
  if (item.state === "archived") {
    return item;
  }
  return updateInbox(item, expectedRevision, now, { state: "archived" });
}
