/**
 * LATER-05：云草稿映射的纯规则。
 *
 * 只比较声明与摘要：不调用远端 API、不创建/更新/删除远端草稿、不读正文。
 */

import type {
  CloudDraft,
  CloudDraftCapabilities,
  CloudDraftRegistration,
  CloudDraftRejectionReason,
  CloudDraftSummary,
} from "../contracts/cloudDraft.js";

/** 宿主登记的本地草稿与账户绑定；云草稿必须命中同一本地草稿与账户。 */
export interface CloudDraftLocalBinding {
  readonly local_draft_id: string;
  readonly account_ref: string;
  readonly local_revision: number;
  readonly local_content_digest: string;
}

export type CloudDraftValidation =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: CloudDraftRejectionReason };

function rejected(reason: CloudDraftRejectionReason): CloudDraftValidation {
  return { ok: false, reason };
}

/**
 * 校验云草稿映射。
 *
 * 固定顺序：本地草稿存在 → 账户一致 → 本地 revision 一致 → 本地内容摘要
 * 一致 → 操作被开放 → 远端标识未被复用 → 删除/修改需显式确认 → 远端内容未漂移。
 *
 * 本地 revision 与内容摘要必须与宿主登记的绑定一致：否则调用方可以自报
 * 摘要等于远端摘要，从而绕过 `remote_drift`。远端漂移只在远端摘要已声明
 * 时判定；未知状态不算漂移，但也不等于一致。
 */
export function validateCloudDraft(
  binding: CloudDraftLocalBinding | undefined,
  draft: CloudDraft,
  capabilities: CloudDraftCapabilities | undefined,
  usedRemoteRefs: ReadonlySet<string>,
): CloudDraftValidation {
  if (
    binding === undefined ||
    binding.local_draft_id !== draft.local_draft_id
  ) {
    return rejected("local_draft_missing");
  }
  if (binding.account_ref !== draft.account_ref) {
    return rejected("account_mismatch");
  }
  if (binding.local_revision !== draft.local_revision) {
    return rejected("local_revision_stale");
  }
  if (binding.local_content_digest !== draft.local_content_digest) {
    return rejected("local_content_mismatch");
  }
  for (const operation of draft.operations) {
    if (capabilities?.[operation] !== true) {
      return rejected("operation_not_allowed");
    }
  }
  if (usedRemoteRefs.has(draft.remote_ref_digest)) {
    return rejected("remote_ref_reused");
  }
  if (
    draft.operations.includes("delete") &&
    draft.state !== "confirmed"
  ) {
    // 删除远端草稿必须建立在远端确认之上，不接受“声明即删除”。
    return rejected("delete_requires_confirmation");
  }
  if (
    draft.operations.includes("update") &&
    draft.state !== "confirmed"
  ) {
    // 修改远端草稿同样要求远端已确认；未确认时远端可能根本不存在。
    return rejected("update_requires_confirmation");
  }
  if (
    draft.remote_content_digest !== undefined &&
    draft.remote_content_digest !== draft.local_content_digest
  ) {
    return rejected("remote_drift");
  }
  return { ok: true };
}

/** 登记结果只到“声明自洽”；远端写始终 `not_permitted`。 */
export function registerCloudDraft(
  binding: CloudDraftLocalBinding | undefined,
  draft: CloudDraft,
  capabilities: CloudDraftCapabilities | undefined,
  usedRemoteRefs: ReadonlySet<string>,
): CloudDraftRegistration {
  const validation = validateCloudDraft(
    binding,
    draft,
    capabilities,
    usedRemoteRefs,
  );
  if (!validation.ok) {
    return Object.freeze({
      outcome: "rejected" as const,
      cloud_draft_id: draft.cloud_draft_id,
      reason: validation.reason,
    });
  }
  return Object.freeze({
    outcome: "accepted" as const,
    cloud_draft_id: draft.cloud_draft_id,
    local_draft_id: draft.local_draft_id,
    operations: Object.freeze([...draft.operations]),
    remote_writes: "not_permitted" as const,
    grants: "none" as const,
    execution: "not_run" as const,
    synthetic: true as const,
  });
}

/** 只读摘要；远端未知不算一致。 */
export function describeCloudDraft(draft: CloudDraft): CloudDraftSummary {
  const contentMatch =
    draft.remote_content_digest === undefined
      ? ("unknown" as const)
      : draft.remote_content_digest === draft.local_content_digest
        ? ("match" as const)
        : ("drift" as const);
  return Object.freeze({
    cloud_draft_id: draft.cloud_draft_id,
    local_draft_id: draft.local_draft_id,
    state: draft.state,
    local_revision: draft.local_revision,
    operations: Object.freeze([...draft.operations]),
    content_match: contentMatch,
    remote_writes: "not_permitted" as const,
    grants: "none" as const,
  });
}
