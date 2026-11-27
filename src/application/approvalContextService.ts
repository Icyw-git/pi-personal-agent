/**
 * E1-d-8：统一批准上下文的只读投影。
 *
 * 本服务只读取既有计划与批准记录，回答“批准绑定了哪些字段、是否仍与
 * 当前计划一致”。它不创建批准、不消费 nonce、不派发、不重发，也不把
 * 缺失字段从计划或账户猜测补齐。
 *
 * 因此本切片没有改变任何批准规则：邮件仍走 `ActionApproval`，
 * 课程与 social 仍走各自的 `local_user` 简化为；差异只会被如实报告。
 *
 * E1-d-26 起，内嵌批准在派发意图写入时被消费；投影据 `consumed_at`
 * 报告 `consumed`（verdict 为 `unavailable`），但仍不修改记录。
 *
 * E1-d-28 起，内嵌批准在签发时绑定私有 nonce 对象；投影据引用与对象
 * 可用性如实报告 `nonce` 绑定，不读取 nonce 明文。
 */

import type {
  ActionApproval,
  ActionPlan,
} from "../contracts/action.js";
import type {
  ApprovalBindingField,
  ApprovalBindingState,
  ApprovalContext,
  ApprovalContextState,
  ApprovalContextVerdict,
} from "../contracts/approvalContext.js";
import type {
  CourseSubmissionApproval,
  CourseSubmissionPlan,
  CourseUploadApproval,
  CourseUploadPlan,
} from "../contracts/course.js";
import { AppError } from "../contracts/errors.js";
import {
  makeApprovalId,
  makePlanId,
  makeSubmissionPlanId,
  makeUploadPlanId,
} from "../contracts/ids.js";
import { EMBEDDED_APPROVAL_POLICY_VERSION } from "../contracts/action.js";
import type {
  SocialReactApproval,
  SocialReactPlan,
} from "../contracts/social.js";
import {
  messageActionType,
  type MessageSendApproval,
  type MessageSendPlan,
} from "../contracts/message.js";
import {
  parseInput,
  workbenchApprovalContextInputSchema,
} from "../contracts/schemas.js";
import { objectRefsEqual } from "../domain/approvalBinding.js";
import type { DomainTransaction } from "../ports/domainStore.js";
import { isEmbeddedApprovalNonceAvailable } from "./approvalNonce.js";
import {
  requireLedgerReadActor,
  runCommand,
  type ApplicationDeps,
} from "./support.js";

const MISSING_FIELDS: readonly ApprovalBindingField[] = [
  "actor",
  "account_subject",
  "object_version",
  "payload",
  "policy_consent",
  "revision",
  "expiry",
  "nonce",
];

function binding(
  field: ApprovalBindingField,
  source: ApprovalBindingState["source"],
  matched: boolean,
): ApprovalBindingState {
  return { field, source, matched };
}

function missingBindings(): readonly ApprovalBindingState[] {
  return MISSING_FIELDS.map((field) => binding(field, "none", false));
}

/**
 * E1-d-27：内嵌批准缺少提升字段时如实报告 `none`，不从计划或账户猜测
 * 补齐；字段存在时按实际比较结果报告 `approval` 来源。
 */
function embeddedBinding(
  field: ApprovalBindingField,
  present: boolean,
  matched: boolean,
): ApprovalBindingState {
  return present
    ? binding(field, "approval", matched)
    : binding(field, "none", false);
}

/**
 * E1-d-29：内嵌批准的 policy/consent 字段同时要求策略版本与同意版本存在
 * 且一致。缺少策略版本的旧批准仍按 `none` 报告，不从 host 常量猜测补齐。
 */
function policyConsentBinding(
  approval: {
    readonly consent_version?: number | undefined;
    readonly policy_version?: number | undefined;
  },
  currentConsentVersion: number | undefined,
): ApprovalBindingState {
  return embeddedBinding(
    "policy_consent",
    approval.consent_version !== undefined &&
      approval.policy_version !== undefined,
    approval.consent_version === currentConsentVersion &&
      approval.policy_version === EMBEDDED_APPROVAL_POLICY_VERSION,
  );
}

/**
 * E1-d-26：内嵌批准已消费时如实报告 `consumed`，不再宣称仍可派发。
 * 绑定字段列表保持不变，消费只影响状态与 verdict（unavailable）。
 */
function localApprovalState(
  approval: { readonly consumed_at?: string | undefined },
): ApprovalContextState {
  return approval.consumed_at === undefined ? "local_approved" : "consumed";
}

function isUnexpired(expiresAt: string, now: string): boolean {
  const expiresMs = Date.parse(expiresAt);
  const nowMs = Date.parse(now);
  return !Number.isNaN(expiresMs) && !Number.isNaN(nowMs) && nowMs < expiresMs;
}

function collect(bindings: readonly ApprovalBindingState[]): {
  readonly missing_fields: readonly ApprovalBindingField[];
  readonly drifted_fields: readonly ApprovalBindingField[];
} {
  const missing: ApprovalBindingField[] = [];
  const drifted: ApprovalBindingField[] = [];
  for (const entry of bindings) {
    if (entry.source === "none") {
      missing.push(entry.field);
    } else if (!entry.matched) {
      drifted.push(entry.field);
    }
  }
  return { missing_fields: missing, drifted_fields: drifted };
}

function verdictOf(
  approvalState: ApprovalContextState,
  bindings: readonly ApprovalBindingState[],
): ApprovalContextVerdict {
  if (
    approvalState === "absent" ||
    approvalState === "consumed" ||
    approvalState === "invalidated"
  ) {
    return "unavailable";
  }
  if (approvalState === "expired") {
    return "expired";
  }
  const expiry = bindings.find((entry) => entry.field === "expiry");
  if (expiry !== undefined && expiry.source !== "none" && !expiry.matched) {
    return "expired";
  }
  const { missing_fields, drifted_fields } = collect(bindings);
  if (drifted_fields.length > 0) {
    return "drifted";
  }
  return missing_fields.length > 0 ? "incomplete" : "bound";
}

export class ApprovalContextService {
  private readonly deps: ApplicationDeps;

  constructor(deps: ApplicationDeps) {
    this.deps = deps;
  }

  resolve(actor: unknown, input: unknown): ApprovalContext {
    requireLedgerReadActor(actor);
    const parsed = parseInput(workbenchApprovalContextInputSchema, input);
    return runCommand(this.deps, "getApprovalContext", () => {
      const now = this.deps.clock.now();
      return this.deps.store.read((tx) => {
        switch (parsed.ledger) {
          case "email_action":
            return this.emailContext(tx, parsed.record_id, now);
          case "course_upload":
            return this.courseUploadContext(tx, parsed.record_id, now);
          case "course_submission":
            return this.courseSubmissionContext(tx, parsed.record_id, now);
          case "social_react":
            return this.socialContext(tx, parsed.record_id, now);
          case "message_send":
            return this.messageContext(tx, parsed.record_id, now);
          default:
            throw new AppError("internal_error", "未知台账类型");
        }
      });
    });
  }

  private emailContext(
    tx: DomainTransaction,
    recordId: string,
    now: string,
  ): ApprovalContext {
    const plan = tx.findActionPlan(makePlanId(recordId));
    if (plan === undefined) {
      throw new AppError("precondition_failed", "批准上下文目标不存在");
    }
    const approval =
      plan.approval_id === undefined
        ? undefined
        : tx.findApproval(makeApprovalId(plan.approval_id));
    if (approval === undefined) {
      return this.emptyContext("email_action", plan, plan.action_type, now);
    }
    return this.emailApprovalContext(plan, approval, now);
  }

  private emailApprovalContext(
    plan: ActionPlan,
    approval: ActionApproval,
    now: string,
  ): ApprovalContext {
    const revisionMatched = approval.plan_revision + 1 === plan.revision;
    const bindings: readonly ApprovalBindingState[] = [
      binding("actor", "approval", approval.approver.verified),
      binding(
        "account_subject",
        "approval",
        objectRefsEqual(approval.account_subject_ref, plan.account_subject_ref),
      ),
      binding("object_version", "plan_snapshot", revisionMatched),
      binding(
        "payload",
        "approval",
        objectRefsEqual(approval.payload_digest_ref, plan.payload_digest_ref),
      ),
      binding(
        "policy_consent",
        "approval",
        approval.policy_version === plan.policy_version &&
          approval.consent_version === plan.consent_version,
      ),
      binding("revision", "approval", revisionMatched),
      binding("expiry", "approval", isUnexpired(approval.expires_at, now)),
      binding(
        "nonce",
        "approval",
        approval.state === "issued" &&
          objectRefsEqual(approval.nonce_ref, plan.approval_nonce_ref),
      ),
    ];
    return this.finalize({
      ledger: "email_action",
      record_id: plan.plan_id,
      action_type: plan.action_type,
      approval_state: approval.state,
      approver_surface: approval.approver.surface,
      approval_expires_at: approval.expires_at,
      bindings,
      now,
      updated_at: plan.updated_at,
    });
  }

  private socialContext(
    tx: DomainTransaction,
    recordId: string,
    now: string,
  ): ApprovalContext {
    const plan = tx.findSocialReactPlan(makePlanId(recordId));
    if (plan === undefined) {
      throw new AppError("precondition_failed", "批准上下文目标不存在");
    }
    if (plan.approval === undefined) {
      return this.emptyContext("social_react", plan, "social.react", now);
    }
    return this.socialApprovalContext(tx, plan, plan.approval, now);
  }

  private socialApprovalContext(
    tx: DomainTransaction,
    plan: SocialReactPlan,
    approval: SocialReactApproval,
    now: string,
  ): ApprovalContext {
    const revisionMatched = approval.plan_revision + 1 === plan.revision;
    // social 的载荷摘要包含目标对象 id 与版本，因此对象版本由批准直接覆盖。
    const objectVersionMatched = approval.payload_digest === plan.payload_digest;
    const bindings: readonly ApprovalBindingState[] = [
      embeddedBinding(
        "actor",
        approval.approver !== undefined,
        approval.approver?.verified === true,
      ),
      embeddedBinding(
        "account_subject",
        approval.account_subject_ref !== undefined,
        approval.account_subject_ref !== undefined &&
          objectRefsEqual(
            approval.account_subject_ref,
            plan.account_subject_ref,
          ),
      ),
      binding("object_version", "approval", objectVersionMatched),
      binding("payload", "approval", objectVersionMatched),
      policyConsentBinding(approval, plan.consent_version),
      binding("revision", "approval", revisionMatched),
      embeddedBinding(
        "expiry",
        approval.expires_at !== undefined,
        approval.expires_at !== undefined &&
          isUnexpired(approval.expires_at, now),
      ),
      embeddedBinding(
        "nonce",
        approval.nonce_ref !== undefined,
        isEmbeddedApprovalNonceAvailable(tx, approval),
      ),
    ];
    return this.finalize({
      ledger: "social_react",
      record_id: plan.plan_id,
      action_type: "social.react",
      approval_state: localApprovalState(approval),
      ...(approval.approver === undefined
        ? {}
        : { approver_surface: approval.approver.surface }),
      approval_expires_at: approval.expires_at,
      bindings,
      now,
      updated_at: plan.updated_at,
    });
  }

  private messageContext(
    tx: DomainTransaction,
    recordId: string,
    now: string,
  ): ApprovalContext {
    const plan = tx.findMessageSendPlan(makePlanId(recordId));
    if (plan === undefined) {
      throw new AppError("precondition_failed", "批准上下文目标不存在");
    }
    const actionType = messageActionType(plan.canonicalization_version);
    if (plan.approval === undefined) {
      return this.emptyContext("message_send", plan, actionType, now);
    }
    return this.messageApprovalContext(
      tx,
      plan,
      plan.approval,
      actionType,
      now,
    );
  }

  private messageApprovalContext(
    tx: DomainTransaction,
    plan: MessageSendPlan,
    approval: MessageSendApproval,
    actionType: ApprovalContext["action_type"],
    now: string,
  ): ApprovalContext {
    const revisionMatched = approval.plan_revision + 1 === plan.revision;
    const payloadMatched = approval.payload_digest === plan.payload_digest;
    const bindings: readonly ApprovalBindingState[] = [
      embeddedBinding(
        "actor",
        approval.approver !== undefined,
        approval.approver?.verified === true,
      ),
      embeddedBinding(
        "account_subject",
        approval.account_subject_ref !== undefined,
        approval.account_subject_ref !== undefined &&
          objectRefsEqual(
            approval.account_subject_ref,
            plan.account_subject_ref,
          ),
      ),
      binding("object_version", "approval", payloadMatched),
      binding("payload", "approval", payloadMatched),
      policyConsentBinding(approval, plan.consent_version),
      binding("revision", "approval", revisionMatched),
      embeddedBinding(
        "expiry",
        approval.expires_at !== undefined,
        approval.expires_at !== undefined &&
          isUnexpired(approval.expires_at, now),
      ),
      embeddedBinding(
        "nonce",
        approval.nonce_ref !== undefined,
        isEmbeddedApprovalNonceAvailable(tx, approval),
      ),
    ];
    return this.finalize({
      ledger: "message_send",
      record_id: plan.plan_id,
      action_type: actionType,
      approval_state: localApprovalState(approval),
      ...(approval.approver === undefined
        ? {}
        : { approver_surface: approval.approver.surface }),
      approval_expires_at: approval.expires_at,
      bindings,
      now,
      updated_at: plan.updated_at,
    });
  }

  private courseUploadContext(
    tx: DomainTransaction,
    recordId: string,
    now: string,
  ): ApprovalContext {
    const plan = tx.findCourseUploadPlan(makeUploadPlanId(recordId));
    if (plan === undefined) {
      throw new AppError("precondition_failed", "批准上下文目标不存在");
    }
    if (plan.approval === undefined) {
      return this.emptyContext("course_upload", plan, "course.upload", now);
    }
    return this.courseUploadApprovalContext(tx, plan, plan.approval, now);
  }

  private courseUploadApprovalContext(
    tx: DomainTransaction,
    plan: CourseUploadPlan,
    approval: CourseUploadApproval,
    now: string,
  ): ApprovalContext {
    const revisionMatched = approval.plan_revision + 1 === plan.revision;
    // 快照摘要包含账户、课程、作业与文件版本；对象版本由批准直接覆盖。
    const payloadMatched =
      approval.plan_digest === plan.plan_digest &&
      approval.snapshot_digest === plan.snapshot_digest;
    // 课程计划不保存账户主体快照；提升字段与当前账户逐项比较。
    const account = tx.findAccount(plan.account_id);
    const bindings: readonly ApprovalBindingState[] = [
      embeddedBinding(
        "actor",
        approval.approver !== undefined,
        approval.approver?.verified === true,
      ),
      embeddedBinding(
        "account_subject",
        approval.account_subject_ref !== undefined,
        approval.account_subject_ref !== undefined &&
          account !== undefined &&
          objectRefsEqual(approval.account_subject_ref, account.subject_ref),
      ),
      binding("object_version", "approval", payloadMatched),
      binding("payload", "approval", payloadMatched),
      policyConsentBinding(approval, account?.consent_version),
      binding("revision", "approval", revisionMatched),
      embeddedBinding(
        "expiry",
        approval.expires_at !== undefined,
        isUnexpired(approval.expires_at, now),
      ),
      embeddedBinding(
        "nonce",
        approval.nonce_ref !== undefined,
        isEmbeddedApprovalNonceAvailable(tx, approval),
      ),
    ];
    return this.finalize({
      ledger: "course_upload",
      record_id: plan.plan_id,
      action_type: "course.upload",
      approval_state: localApprovalState(approval),
      ...(approval.approver === undefined
        ? {}
        : { approver_surface: approval.approver.surface }),
      approval_expires_at: approval.expires_at,
      bindings,
      now,
      updated_at: plan.updated_at,
    });
  }

  private courseSubmissionContext(
    tx: DomainTransaction,
    recordId: string,
    now: string,
  ): ApprovalContext {
    const plan = tx.findCourseSubmissionPlan(makeSubmissionPlanId(recordId));
    if (plan === undefined) {
      throw new AppError("precondition_failed", "批准上下文目标不存在");
    }
    if (plan.approval === undefined) {
      return this.emptyContext(
        "course_submission",
        plan,
        plan.mode === "resubmit" ? "course.resubmit" : "course.submit",
        now,
      );
    }
    return this.courseSubmissionApprovalContext(tx, plan, plan.approval, now);
  }

  private courseSubmissionApprovalContext(
    tx: DomainTransaction,
    plan: CourseSubmissionPlan,
    approval: CourseSubmissionApproval,
    now: string,
  ): ApprovalContext {
    const revisionMatched = approval.plan_revision + 1 === plan.revision;
    // 提交计划摘要包含作业、基线与文件版本；对象版本由批准直接覆盖。
    const payloadMatched = approval.plan_digest === plan.plan_digest;
    // 课程计划不保存账户主体快照；提升字段与当前账户逐项比较。
    const account = tx.findAccount(plan.account_id);
    const bindings: readonly ApprovalBindingState[] = [
      embeddedBinding(
        "actor",
        approval.approver !== undefined,
        approval.approver?.verified === true,
      ),
      embeddedBinding(
        "account_subject",
        approval.account_subject_ref !== undefined,
        approval.account_subject_ref !== undefined &&
          account !== undefined &&
          objectRefsEqual(approval.account_subject_ref, account.subject_ref),
      ),
      binding("object_version", "approval", payloadMatched),
      binding("payload", "approval", payloadMatched),
      policyConsentBinding(approval, account?.consent_version),
      binding("revision", "approval", revisionMatched),
      embeddedBinding(
        "expiry",
        approval.expires_at !== undefined,
        isUnexpired(approval.expires_at, now),
      ),
      embeddedBinding(
        "nonce",
        approval.nonce_ref !== undefined,
        isEmbeddedApprovalNonceAvailable(tx, approval),
      ),
    ];
    return this.finalize({
      ledger: "course_submission",
      record_id: plan.plan_id,
      action_type:
        plan.mode === "resubmit" ? "course.resubmit" : "course.submit",
      approval_state: localApprovalState(approval),
      ...(approval.approver === undefined
        ? {}
        : { approver_surface: approval.approver.surface }),
      approval_expires_at: approval.expires_at,
      bindings,
      now,
      updated_at: plan.updated_at,
    });
  }

  private emptyContext(
    ledger: ApprovalContext["ledger"],
    plan:
      | ActionPlan
      | SocialReactPlan
      | CourseUploadPlan
      | CourseSubmissionPlan
      | MessageSendPlan,
    actionType: string,
    now: string,
  ): ApprovalContext {
    return this.finalize({
      ledger,
      record_id: plan.plan_id,
      action_type: actionType,
      approval_state: "absent",
      bindings: missingBindings(),
      now,
      updated_at: plan.updated_at,
    });
  }

  private finalize(draft: {
    readonly ledger: ApprovalContext["ledger"];
    readonly record_id: string;
    readonly action_type: string;
    readonly approval_state: ApprovalContextState;
    readonly approver_surface?: ApprovalContext["approver_surface"];
    readonly approval_expires_at?: string | undefined;
    readonly bindings: readonly ApprovalBindingState[];
    readonly now: string;
    readonly updated_at: string;
  }): ApprovalContext {
    const { missing_fields, drifted_fields } = collect(draft.bindings);
    return {
      ledger: draft.ledger,
      record_id: draft.record_id,
      action_type: draft.action_type,
      approval_state: draft.approval_state,
      ...(draft.approver_surface === undefined
        ? {}
        : { approver_surface: draft.approver_surface }),
      ...(draft.approval_expires_at === undefined
        ? {}
        : { approval_expires_at: draft.approval_expires_at }),
      bindings: draft.bindings,
      missing_fields,
      drifted_fields,
      verdict: verdictOf(draft.approval_state, draft.bindings),
      evaluated_at: draft.now,
      updated_at: draft.updated_at,
    };
  }
}
