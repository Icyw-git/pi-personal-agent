/**
 * E1-d-30：统一目标前置检查的只读服务。
 *
 * 只读取本地计划、账户、批准上下文与派发记录，逐项回答“如果现在尝试派发，
 * 本地可验证的前置条件是否仍然成立”。不访问远端、不调用连接器、不创建批准、
 * 不消费 nonce、不写派发意图，也不修改任何台账。
 *
 * 批准绑定的逐字段细节仍由 E1-d-8 的批准上下文提供；本服务只把它概括为
 * 一项，并补齐计划状态、时间窗、账户可用性与“是否已经派发过”。结果不是
 * 授权：派发仍在账户锁内重跑既有检查。
 */

import type { ApprovalContext } from "../contracts/approvalContext.js";
import type { AccountConnection } from "../contracts/action.js";
import type { ObjectRef } from "../contracts/common.js";
import type { ConnectorService } from "../contracts/connector.js";
import {
  makePlanId,
  makeSubmissionPlanId,
  makeUploadPlanId,
} from "../contracts/ids.js";
import type { ActionLedgerKind } from "../contracts/maintenance.js";
import { messageActionType } from "../contracts/message.js";
import type { TargetPrecheck } from "../contracts/targetPrecheck.js";
import {
  parseInput,
  workbenchTargetPrecheckInputSchema,
} from "../contracts/schemas.js";
import { AppError } from "../contracts/errors.js";
import {
  evaluateTargetPrecheck,
  type TargetPrecheckFacts,
} from "../domain/targetPrecheck.js";
import type { DomainTransaction } from "../ports/domainStore.js";
import type { ApprovalContextService } from "./approvalContextService.js";
import {
  requireLedgerReadActor,
  runCommand,
  type ApplicationDeps,
} from "./support.js";

interface PlanSnapshot {
  readonly record_id: string;
  readonly action_type: string;
  readonly plan_state: string;
  readonly plan_dispatchable: boolean;
  readonly not_before?: string | undefined;
  readonly expires_at?: string | undefined;
  readonly account: AccountConnection | undefined;
  readonly expected_service: ConnectorService;
  readonly expected_subject_ref?: ObjectRef | undefined;
  readonly expected_consent_version?: number | undefined;
  readonly dispatch_exists: boolean;
  readonly updated_at: string;
}

const MISSING_TARGET = "目标前置检查目标不存在";

/** 计划只有 `approved` 才允许派发；其余状态区分“尚未批准”和“已开始/终态”。 */
function approvedOnly(state: string): boolean {
  return state === "approved";
}

/** 邮件已写意图、已派发或结果未知都视为已经尝试过；不得再次派发。 */
function emailDispatchStarted(state: string): boolean {
  return (
    state === "dispatch_intent" ||
    state === "dispatched" ||
    state === "succeeded" ||
    state === "unknown"
  );
}

export class TargetPrecheckService {
  private readonly deps: ApplicationDeps;
  private readonly approvalContext: ApprovalContextService;

  constructor(deps: ApplicationDeps, approvalContext: ApprovalContextService) {
    this.deps = deps;
    this.approvalContext = approvalContext;
  }

  resolve(actor: unknown, input: unknown, fileIndex?: number): TargetPrecheck {
    requireLedgerReadActor(actor);
    const parsed = parseInput(workbenchTargetPrecheckInputSchema, input);
    return runCommand(this.deps, "getTargetPrecheck", () => {
      const now = this.deps.clock.now();
      const snapshot = this.deps.store.read((tx) =>
        this.snapshotFor(tx, parsed.ledger, parsed.record_id, fileIndex),
      );
      // 批准上下文只读且不持锁；在事务外调用，避免把它的读取嵌进本事务。
      const approval: ApprovalContext = this.approvalContext.resolve(
        actor,
        parsed,
      );
      const facts: TargetPrecheckFacts = {
        planState: snapshot.plan_state,
        planDispatchable: snapshot.plan_dispatchable,
        ...(snapshot.not_before === undefined
          ? {}
          : { notBefore: snapshot.not_before }),
        ...(snapshot.expires_at === undefined
          ? {}
          : { expiresAt: snapshot.expires_at }),
        account: snapshot.account,
        expectedService: snapshot.expected_service,
        ...(snapshot.expected_subject_ref === undefined
          ? {}
          : { expectedSubjectRef: snapshot.expected_subject_ref }),
        ...(snapshot.expected_consent_version === undefined
          ? {}
          : { expectedConsentVersion: snapshot.expected_consent_version }),
        approvalVerdict: approval.verdict,
        dispatchExists: snapshot.dispatch_exists,
        now,
      };
      const evaluation = evaluateTargetPrecheck(facts);
      return {
        ledger: parsed.ledger,
        record_id: snapshot.record_id,
        action_type: snapshot.action_type,
        plan_state: snapshot.plan_state,
        checks: evaluation.checks,
        blockers: evaluation.blockers,
        verdict: evaluation.blockers.length === 0 ? "ready" : "blocked",
        approval: {
          state: approval.approval_state,
          verdict: approval.verdict,
        },
        external_write_attempted: false,
        automatic_retry_supported: false,
        resend_supported: false,
        evaluated_at: now,
        updated_at: snapshot.updated_at,
      };
    });
  }

  private snapshotFor(
    tx: DomainTransaction,
    ledger: ActionLedgerKind,
    recordId: string,
    fileIndex?: number,
  ): PlanSnapshot {
    switch (ledger) {
      case "email_action":
        return this.emailSnapshot(tx, recordId);
      case "social_react":
        return this.socialSnapshot(tx, recordId);
      case "course_upload":
        return this.uploadSnapshot(tx, recordId, fileIndex);
      case "course_submission":
        return this.submissionSnapshot(tx, recordId);
      case "message_send":
        return this.messageSnapshot(tx, recordId);
      default:
        throw new AppError("internal_error", "未知台账类型");
    }
  }

  private emailSnapshot(tx: DomainTransaction, recordId: string): PlanSnapshot {
    const plan = tx.findActionPlan(makePlanId(recordId));
    if (plan === undefined) {
      throw new AppError("precondition_failed", MISSING_TARGET);
    }
    const receipt = tx.findReceiptByPlan(plan.plan_id);
    return {
      record_id: plan.plan_id,
      action_type: plan.action_type,
      plan_state: plan.execution_state,
      plan_dispatchable: approvedOnly(plan.execution_state),
      not_before: plan.not_before,
      expires_at: plan.expires_at,
      account: tx.findAccount(plan.account_id),
      expected_service: "email",
      expected_subject_ref: plan.account_subject_ref,
      expected_consent_version: plan.consent_version,
      dispatch_exists:
        receipt !== undefined || emailDispatchStarted(plan.execution_state),
      updated_at: plan.updated_at,
    };
  }

  private socialSnapshot(tx: DomainTransaction, recordId: string): PlanSnapshot {
    const plan = tx.findSocialReactPlan(makePlanId(recordId));
    if (plan === undefined) {
      throw new AppError("precondition_failed", MISSING_TARGET);
    }
    return {
      record_id: plan.plan_id,
      action_type: "social.react",
      plan_state: plan.state,
      plan_dispatchable: approvedOnly(plan.state),
      expires_at: plan.expires_at,
      account: tx.findAccount(plan.account_id),
      expected_service: "social",
      expected_subject_ref: plan.account_subject_ref,
      expected_consent_version: plan.consent_version,
      dispatch_exists:
        tx.findSocialReactDispatchByPlan(plan.plan_id) !== undefined,
      updated_at: plan.updated_at,
    };
  }

  private uploadSnapshot(
    tx: DomainTransaction,
    recordId: string,
    fileIndex?: number,
  ): PlanSnapshot {
    const planId = makeUploadPlanId(recordId);
    const plan = tx.findCourseUploadPlan(planId);
    if (plan === undefined) {
      throw new AppError("precondition_failed", MISSING_TARGET);
    }
    // 课程计划不保存账户主体与同意版本；有批准时以批准绑定为准，
    // 没有批准时该项为 not_applicable，不从账户猜测补齐。
    const approval = plan.approval;
    const hasDispatch = (index: number): boolean =>
      tx.findCourseUploadDispatchByPlanFile(planId, index) !== undefined;
    const dispatchExists =
      fileIndex === undefined
        ? plan.files.some((_, index) => hasDispatch(index))
        : hasDispatch(fileIndex);
    return {
      record_id: plan.plan_id,
      action_type: "course.upload",
      plan_state: plan.state,
      plan_dispatchable: approvedOnly(plan.state),
      account: tx.findAccount(plan.account_id),
      expected_service: "course",
      ...(approval?.account_subject_ref === undefined
        ? {}
        : { expected_subject_ref: approval.account_subject_ref }),
      ...(approval?.consent_version === undefined
        ? {}
        : { expected_consent_version: approval.consent_version }),
      dispatch_exists: dispatchExists,
      updated_at: plan.updated_at,
    };
  }

  private submissionSnapshot(
    tx: DomainTransaction,
    recordId: string,
  ): PlanSnapshot {
    const plan = tx.findCourseSubmissionPlan(makeSubmissionPlanId(recordId));
    if (plan === undefined) {
      throw new AppError("precondition_failed", MISSING_TARGET);
    }
    const approval = plan.approval;
    return {
      record_id: plan.plan_id,
      action_type: plan.mode === "resubmit" ? "course.resubmit" : "course.submit",
      plan_state: plan.state,
      plan_dispatchable: approvedOnly(plan.state),
      account: tx.findAccount(plan.account_id),
      expected_service: "course",
      ...(approval?.account_subject_ref === undefined
        ? {}
        : { expected_subject_ref: approval.account_subject_ref }),
      ...(approval?.consent_version === undefined
        ? {}
        : { expected_consent_version: approval.consent_version }),
      dispatch_exists:
        tx.findCourseSubmissionDispatchByPlan(
          makeSubmissionPlanId(plan.plan_id),
        ) !== undefined,
      updated_at: plan.updated_at,
    };
  }

  private messageSnapshot(
    tx: DomainTransaction,
    recordId: string,
  ): PlanSnapshot {
    const plan = tx.findMessageSendPlan(makePlanId(recordId));
    if (plan === undefined) {
      throw new AppError("precondition_failed", MISSING_TARGET);
    }
    const dispatch = tx.findMessageSendDispatchByPlan(plan.plan_id);
    return {
      record_id: plan.plan_id,
      action_type: messageActionType(plan.canonicalization_version),
      plan_state: plan.state,
      plan_dispatchable: approvedOnly(plan.state),
      expires_at: plan.expires_at,
      account: tx.findAccount(plan.account_id),
      expected_service: "message",
      expected_subject_ref: plan.account_subject_ref,
      expected_consent_version: plan.consent_version,
      dispatch_exists: dispatch !== undefined,
      updated_at:
        dispatch === undefined ||
        Date.parse(plan.updated_at) >= Date.parse(dispatch.updated_at)
          ? plan.updated_at
          : dispatch.updated_at,
    };
  }
}
