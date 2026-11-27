/**
 * E1-d-31：跨台账共用的只读最终预览。
 *
 * 只读取本地计划、批准上下文与既有派发/通知记录，组装一张类型化行动卡：
 * 固定头部 + 动作族判别内容 + 执行/核验/通知状态。不访问远端、不调用连接器、
 * 不创建批准、不消费 nonce、不写派发意图，也不改变任何审批或派发规则。
 *
 * 入口与只读台账投影同级（本机或已配对设备）；工作台入口仍要求本机解锁，
 * 手机入口由宿主在会话认证后构造 paired_device actor（E1-d-32）。
 */

import type { AccountConnection } from "../contracts/action.js";
import type { ApprovalContext } from "../contracts/approvalContext.js";
import type { ObjectRef } from "../contracts/common.js";
import type { CourseUploadDispatch } from "../contracts/course.js";
import { AppError } from "../contracts/errors.js";
import type {
  FinalPreview,
  FinalPreviewAccount,
  FinalPreviewAttachment,
  FinalPreviewContent,
  FinalPreviewExecution,
} from "../contracts/finalPreview.js";
import {
  makePlanId,
  makeSubmissionPlanId,
  makeUploadPlanId,
} from "../contracts/ids.js";
import type { ActionLedgerKind } from "../contracts/maintenance.js";
import { messageActionType } from "../contracts/message.js";
import {
  parseInput,
  workbenchFinalPreviewInputSchema,
} from "../contracts/schemas.js";
import {
  actionDigest,
  parseCanonicalActionText,
} from "../domain/action.js";
import { aggregateCourseUploadDispatchState } from "../domain/courseDispatchAggregate.js";
import { summarizeFinalPreviewExecution } from "../domain/finalPreview.js";
import type { DomainTransaction } from "../ports/domainStore.js";
import type { ApprovalContextService } from "./approvalContextService.js";
import { verifyMessagePayloadTx } from "./messageBinding.js";
import { notificationStateOf } from "./notificationService.js";
import {
  requireLedgerReadActor,
  runCommand,
  type ApplicationDeps,
} from "./support.js";

const MISSING_TARGET = "最终预览目标不存在";

interface PreviewSnapshot {
  readonly action_type: string;
  readonly plan_revision: number;
  readonly plan_state: string;
  readonly plan_digest: string;
  readonly canonicalization_version?: string | undefined;
  readonly account?: FinalPreviewAccount | undefined;
  readonly expires_at?: string | undefined;
  readonly content: FinalPreviewContent;
  readonly execution: FinalPreviewExecution;
  readonly updated_at: string;
}

function latestTimestamp(left: string, right: string): string {
  return Date.parse(right) > Date.parse(left) ? right : left;
}

function accountSummary(
  account: AccountConnection | undefined,
): FinalPreviewAccount | undefined {
  if (account === undefined) {
    return undefined;
  }
  return {
    account_id: account.account_id,
    connector_id: account.connector_id,
    service: account.service,
    state: account.state,
    consent_version: account.consent_version,
  };
}

export class FinalPreviewService {
  private readonly deps: ApplicationDeps;
  private readonly approvalContext: ApprovalContextService;

  constructor(deps: ApplicationDeps, approvalContext: ApprovalContextService) {
    this.deps = deps;
    this.approvalContext = approvalContext;
  }

  /**
   * 只读最终预览：本机解锁工作台与已认证手机共用。
   *
   * 服务只接受本机或已配对设备 actor；工作台入口另校验解锁会话，
   * 手机入口由宿主在会话认证后构造 actor，不接受客户端自报身份。
   */
  resolve(actor: unknown, input: unknown): FinalPreview {
    requireLedgerReadActor(actor);
    const parsed = parseInput(workbenchFinalPreviewInputSchema, input);
    return runCommand(this.deps, "getFinalPreview", () => {
      const now = this.deps.clock.now();
      const snapshot = this.deps.store.read((tx) =>
        this.snapshotFor(tx, parsed.ledger, parsed.record_id),
      );
      // 批准上下文只读且不持锁；在事务外调用，避免嵌套读取。
      const approval: ApprovalContext = this.approvalContext.resolve(
        actor,
        parsed,
      );
      return {
        ledger: parsed.ledger,
        record_id: parsed.record_id,
        action_type: snapshot.action_type,
        plan_revision: snapshot.plan_revision,
        plan_state: snapshot.plan_state,
        plan_digest: snapshot.plan_digest,
        ...(snapshot.canonicalization_version === undefined
          ? {}
          : { canonicalization_version: snapshot.canonicalization_version }),
        ...(snapshot.account === undefined
          ? {}
          : { account: snapshot.account }),
        ...(snapshot.expires_at === undefined
          ? {}
          : { expires_at: snapshot.expires_at }),
        content: snapshot.content,
        approval,
        execution: snapshot.execution,
        evaluated_at: now,
        updated_at: snapshot.updated_at,
        external_write_attempted: false,
      };
    });
  }

  private snapshotFor(
    tx: DomainTransaction,
    ledger: ActionLedgerKind,
    recordId: string,
  ): PreviewSnapshot {
    switch (ledger) {
      case "email_action":
        return this.emailSnapshot(tx, recordId);
      case "social_react":
        return this.socialSnapshot(tx, recordId);
      case "course_upload":
        return this.uploadSnapshot(tx, recordId);
      case "course_submission":
        return this.submissionSnapshot(tx, recordId);
      case "message_send":
        return this.messageSnapshot(tx, recordId);
      default:
        throw new AppError("internal_error", "未知台账类型");
    }
  }

  private emailSnapshot(
    tx: DomainTransaction,
    recordId: string,
  ): PreviewSnapshot {
    const plan = tx.findActionPlan(makePlanId(recordId));
    if (plan === undefined) {
      throw new AppError("precondition_failed", MISSING_TARGET);
    }
    const payloadText = this.readPayload(tx, plan.payload_ref);
    const parsed = parseCanonicalActionText(payloadText);
    const digestText = this.readPayload(tx, plan.payload_digest_ref);
    if (actionDigest(payloadText) !== digestText) {
      throw new AppError(
        "payload_digest_mismatch",
        "最终预览载荷与计划摘要不一致",
      );
    }
    const attachments: readonly FinalPreviewAttachment[] =
      parsed.attachments.map((attachment) => ({
        attachment_id: attachment.attachment_id,
        file_name: attachment.file_name,
        content_type: attachment.content_type,
        byte_length: attachment.byte_length,
        content_digest: attachment.content_digest,
      }));
    const receipt = tx.findReceiptByPlan(plan.plan_id);
    const delivery = tx.findLatestDeliveryBySource("action", plan.plan_id);
    const account = accountSummary(tx.findAccount(plan.account_id));
    return {
      action_type: plan.action_type,
      plan_revision: plan.revision,
      plan_state: plan.execution_state,
      plan_digest: digestText,
      canonicalization_version: plan.canonicalization_version,
      ...(account === undefined ? {} : { account }),
      expires_at: plan.expires_at,
      content: {
        kind: "email",
        target: parsed.target,
        visibility: parsed.visibility,
        payload: parsed.payload,
        attachments,
        not_before: plan.not_before,
        expires_at: plan.expires_at,
        preconditions: plan.preconditions.map((precondition) =>
          precondition.kind === "subject_matches"
            ? { ...precondition, value: "matched" }
            : precondition,
        ),
      },
      execution: summarizeFinalPreviewExecution({
        kind: "email",
        planState: plan.execution_state,
        ...(receipt === undefined
          ? {}
          : { receiptVerification: receipt.verification }),
        notification: notificationStateOf(delivery),
      }),
      updated_at: plan.updated_at,
    };
  }

  private socialSnapshot(
    tx: DomainTransaction,
    recordId: string,
  ): PreviewSnapshot {
    const plan = tx.findSocialReactPlan(makePlanId(recordId));
    if (plan === undefined) {
      throw new AppError("precondition_failed", MISSING_TARGET);
    }
    const dispatch = tx.findSocialReactDispatchByPlan(plan.plan_id);
    const delivery = tx.findLatestDeliveryBySource("action", plan.plan_id);
    const account = accountSummary(tx.findAccount(plan.account_id));
    return {
      action_type: plan.payload.kind,
      plan_revision: plan.revision,
      plan_state: plan.state,
      plan_digest: plan.payload_digest,
      canonicalization_version: plan.canonicalization_version,
      ...(account === undefined ? {} : { account }),
      expires_at: plan.expires_at,
      content: {
        kind: "social",
        platform: plan.platform,
        target: plan.target,
        visibility: plan.visibility,
        payload: plan.payload,
        expires_at: plan.expires_at,
      },
      execution: summarizeFinalPreviewExecution({
        kind: "social",
        planState: plan.state,
        ...(dispatch === undefined
          ? {}
          : {
              dispatchState: dispatch.state,
              dispatchVerification: dispatch.verification,
            }),
        notification: notificationStateOf(delivery),
      }),
      updated_at:
        dispatch === undefined
          ? plan.updated_at
          : latestTimestamp(plan.updated_at, dispatch.updated_at),
    };
  }

  private uploadSnapshot(
    tx: DomainTransaction,
    recordId: string,
  ): PreviewSnapshot {
    const plan = tx.findCourseUploadPlan(makeUploadPlanId(recordId));
    if (plan === undefined) {
      throw new AppError("precondition_failed", MISSING_TARGET);
    }
    const planKey = makeUploadPlanId(plan.plan_id);
    const dispatches: CourseUploadDispatch[] = [];
    for (let index = 0; index < plan.files.length; index += 1) {
      const dispatch = tx.findCourseUploadDispatchByPlanFile(planKey, index);
      if (dispatch !== undefined) {
        dispatches.push(dispatch);
      }
    }
    const dispatchState = aggregateCourseUploadDispatchState(dispatches);
    let updatedAt = plan.updated_at;
    for (const dispatch of dispatches) {
      updatedAt = latestTimestamp(updatedAt, dispatch.updated_at);
    }
    const approvalExpiry = plan.approval?.expires_at;
    const account = accountSummary(tx.findAccount(plan.account_id));
    return {
      action_type: "course.upload",
      plan_revision: plan.revision,
      plan_state: plan.state,
      plan_digest: plan.plan_digest,
      ...(account === undefined ? {} : { account }),
      ...(approvalExpiry === undefined ? {} : { expires_at: approvalExpiry }),
      content: {
        kind: "course_upload",
        remote_course_id: plan.remote_course_id,
        remote_assignment_id: plan.remote_assignment_id,
        assignment: plan.assignment,
        files: plan.files,
        total_bytes: plan.total_bytes,
        snapshot_digest: plan.snapshot_digest,
      },
      execution: summarizeFinalPreviewExecution({
        kind: "course_upload",
        planState: plan.state,
        ...(dispatchState === undefined
          ? {}
          : { dispatchState }),
        notification: "not_applicable",
      }),
      updated_at: updatedAt,
    };
  }

  private submissionSnapshot(
    tx: DomainTransaction,
    recordId: string,
  ): PreviewSnapshot {
    const plan = tx.findCourseSubmissionPlan(makeSubmissionPlanId(recordId));
    if (plan === undefined) {
      throw new AppError("precondition_failed", MISSING_TARGET);
    }
    const dispatch = tx.findCourseSubmissionDispatchByPlan(
      makeSubmissionPlanId(plan.plan_id),
    );
    const approvalExpiry = plan.approval?.expires_at;
    const account = accountSummary(tx.findAccount(plan.account_id));
    return {
      action_type: plan.mode === "resubmit" ? "course.resubmit" : "course.submit",
      plan_revision: plan.revision,
      plan_state: plan.state,
      plan_digest: plan.plan_digest,
      ...(account === undefined ? {} : { account }),
      ...(approvalExpiry === undefined ? {} : { expires_at: approvalExpiry }),
      content: {
        kind: "course_submission",
        mode: plan.mode,
        remote_course_id: plan.remote_course_id,
        remote_assignment_id: plan.remote_assignment_id,
        assignment: plan.assignment,
        baseline: plan.baseline,
        ...(plan.supersedes === undefined
          ? {}
          : { supersedes: plan.supersedes }),
        files: plan.files,
      },
      execution: summarizeFinalPreviewExecution({
        kind: "course_submission",
        planState: plan.state,
        ...(dispatch === undefined ? {} : { dispatchState: dispatch.state }),
        notification: "not_applicable",
      }),
      updated_at:
        dispatch === undefined
          ? plan.updated_at
          : latestTimestamp(plan.updated_at, dispatch.updated_at),
    };
  }

  private messageSnapshot(
    tx: DomainTransaction,
    recordId: string,
  ): PreviewSnapshot {
    const plan = tx.findMessageSendPlan(makePlanId(recordId));
    if (plan === undefined) {
      throw new AppError("precondition_failed", MISSING_TARGET);
    }
    const { parsed } = verifyMessagePayloadTx(tx, plan);
    const dispatch = tx.findMessageSendDispatchByPlan(plan.plan_id);
    const delivery = tx.findLatestDeliveryBySource("action", plan.plan_id);
    const account = accountSummary(tx.findAccount(plan.account_id));
    return {
      action_type: messageActionType(plan.canonicalization_version),
      plan_revision: plan.revision,
      plan_state: plan.state,
      plan_digest: plan.payload_digest,
      canonicalization_version: plan.canonicalization_version,
      ...(account === undefined ? {} : { account }),
      expires_at: plan.expires_at,
      content: {
        kind: "message",
        platform: plan.platform,
        target: plan.target,
        visibility: plan.visibility,
        payload: parsed.payload,
        expires_at: plan.expires_at,
      },
      execution: summarizeFinalPreviewExecution({
        kind: "message",
        planState: plan.state,
        ...(dispatch === undefined
          ? {}
          : {
              dispatchState: dispatch.state,
              dispatchVerification: dispatch.verification,
            }),
        notification: notificationStateOf(delivery),
      }),
      updated_at:
        dispatch === undefined
          ? plan.updated_at
          : latestTimestamp(plan.updated_at, dispatch.updated_at),
    };
  }

  private readPayload(tx: DomainTransaction, ref: ObjectRef): string {
    try {
      return tx.getObject(ref).content;
    } catch {
      throw new AppError("payload_digest_mismatch", "最终预览载荷已不可用");
    }
  }
}
