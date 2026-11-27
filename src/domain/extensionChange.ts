/**
 * LATER-04：C 级人工变更审查的纯规则。
 *
 * 只比较声明与摘要：不构建、不部署、不启用、不改权限、不读凭据。
 * C 级一律要求本机独立审查；批准只表示“转人工部署”，不部署、不激活。
 */

import { createHash } from "node:crypto";
import type {
  ExtensionChange,
  ExtensionChangeDecisionInput,
  ExtensionChangeReviewView,
} from "../contracts/extensionChange.js";

/** 变更摘要：绑定标识、类别、标题、差异/构建/回退摘要、条目、能力与部署要求。 */
export function extensionChangeDigest(change: ExtensionChange): string {
  const parts = [
    change.change_id,
    change.kind,
    change.title,
    change.diff_digest,
    change.build_input_digest,
    change.rollback_digest,
    change.items.map((item) => [
      item.path,
      item.operation,
      item.before_digest ?? null,
      item.after_digest ?? null,
    ]),
    change.capabilities,
    change.requires_host_restart,
    change.requires_migration,
    change.requested_at,
    change.synthetic,
  ];
  return createHash("sha256")
    .update(JSON.stringify(parts), "utf8")
    .digest("hex");
}

export type ExtensionChangeDecisionValidation =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly reason:
        | "change_digest_mismatch"
        | "reason_required"
        | "reason_not_allowed";
    };

/**
 * 校验审查决定输入。
 *
 * 决定必须绑定当前变更摘要；拒绝或需补充必须给出固定原因，批准时不得附带
 * 拒绝原因，避免“批准但记录拒绝原因”这类自相矛盾的状态。
 */
export function validateExtensionChangeDecision(
  change: ExtensionChange,
  input: ExtensionChangeDecisionInput,
): ExtensionChangeDecisionValidation {
  if (input.expected_change_digest !== extensionChangeDigest(change)) {
    return { ok: false, reason: "change_digest_mismatch" };
  }
  if (input.decision === "approve_for_manual_deploy") {
    return input.reason === undefined
      ? { ok: true }
      : { ok: false, reason: "reason_not_allowed" };
  }
  return input.reason === undefined
    ? { ok: false, reason: "reason_required" }
    : { ok: true };
}

/** 只读审查视图；`deploy` 恒为人工部署，`grants` 恒为 none。 */
export function describeExtensionChangeReview(
  decision: ExtensionChangeReviewView["status"],
  reason?: ExtensionChangeReviewView["reason"],
  decidedBy?: string,
  decidedAt?: string,
): ExtensionChangeReviewView {
  return Object.freeze({
    status: decision,
    ...(reason === undefined ? {} : { reason }),
    ...(decidedBy === undefined ? {} : { decided_by: decidedBy }),
    ...(decidedAt === undefined ? {} : { decided_at: decidedAt }),
    deploy: "manual_required" as const,
    grants: "none" as const,
  });
}
