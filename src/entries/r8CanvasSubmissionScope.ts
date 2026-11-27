import { CANVAS_CONNECTOR_ID } from "../adapters/canvas/manifest.js";
import { requireLocalSubmissionDispatch } from "../application/courseSubmissionBinding.js";
import { requireActor } from "../application/support.js";
import { AppError } from "../contracts/errors.js";
import { makeSubmissionPlanId } from "../contracts/ids.js";
import { assertAccountUsable } from "../domain/action.js";
import { assertApprovalNotConsumed } from "../domain/approvalConsumption.js";
import type { DomainStore } from "../ports/domainStore.js";

export interface CourseSubmissionScopeSelection {
  readonly plan_revision: number;
  readonly plan_digest: string;
}

/** A local acceptance report, not a grant to dispatch. */
export function readCanvasSubmissionScope(
  store: Pick<DomainStore, "read">,
  actor: unknown,
  accountId: string,
  planId: string,
  now: string,
  selection?: CourseSubmissionScopeSelection,
) {
  const verifiedActor = requireActor(actor);
  return store.read((tx) => {
    const plan = tx.findCourseSubmissionPlan(makeSubmissionPlanId(planId));
    if (plan === undefined || plan.account_id !== accountId) {
      throw new AppError("precondition_failed", "未找到该 Canvas 账户下的提交计划");
    }
    if (selection !== undefined) {
      if (plan.revision !== selection.plan_revision) throw new AppError("revision_conflict");
      if (plan.plan_digest !== selection.plan_digest) throw new AppError("payload_digest_mismatch");
    }
    const { approval, account } = requireLocalSubmissionDispatch(tx, plan, verifiedActor, CANVAS_CONNECTOR_ID, now);
    assertApprovalNotConsumed(approval);
    assertAccountUsable(account, account.subject_ref, account.consent_version);
    return {
      plan_id: plan.plan_id,
      plan_revision: plan.revision,
      plan_digest: plan.plan_digest,
      mode: plan.mode,
      account_id: plan.account_id,
      account_subject: tx.getObject(account.subject_ref).content,
      remote_course_id: plan.remote_course_id,
      remote_assignment_id: plan.remote_assignment_id,
      assignment_name: plan.assignment.name,
      baseline: plan.baseline,
      supersedes: plan.supersedes ?? null,
      files: plan.files.map(({ remote_file_id, file }) => ({ remote_file_id, ...file })),
      approval_expires_at: approval.expires_at,
      max_dispatches: 1 as const,
      remote_preflight: "not_run" as const,
    };
  });
}
