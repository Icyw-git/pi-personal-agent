/**
 * E1-d-4：台账深链解析。
 *
 * 深链只携带台账类型和不透明安全引用；工作台解锁后，本服务才把引用映射到
 * 真实台账主键，并返回不含正文、目标对象、附件或批准材料的安全摘要。
 *
 * E1-d-33：课程上传与提交也按各自的 `safe_ref` 解析。旧课程行没有该字段，
 * 查不到即失败关闭；不跨台账借引用查询，不猜测其他台账。
 */

import type {
  ActionNotificationState,
  ActionVerificationState,
  DeliveryRecord,
} from "../contracts/action.js";
import type { CourseUploadDispatch } from "../contracts/course.js";
import { AppError } from "../contracts/errors.js";
import { makeSubmissionPlanId, makeUploadPlanId } from "../contracts/ids.js";
import type {
  LedgerDispatchState,
  LedgerLinkResult,
  LedgerLinkSummary,
} from "../contracts/maintenance.js";
import {
  parseInput,
  workbenchLedgerLinkInputSchema,
} from "../contracts/schemas.js";
import type {
  SocialReactDispatch,
  SocialReactPlan,
} from "../contracts/social.js";
import {
  messageActionType,
  type MessageSendDispatch,
  type MessageSendPlan,
} from "../contracts/message.js";
import { aggregateCourseUploadDispatchState } from "../domain/courseDispatchAggregate.js";
import { summarizeFinalPreviewExecution } from "../domain/finalPreview.js";
import type { DomainTransaction } from "../ports/domainStore.js";
import {
  requireLedgerReadActor,
  runCommand,
  type ApplicationDeps,
} from "./support.js";
import {
  actionNeedsAttention,
  notificationStateOf,
} from "./notificationService.js";

function latestTimestamp(left: string, right: string): string {
  return Date.parse(right) > Date.parse(left) ? right : left;
}

/**
 * 课程台账没有独立核验记录：派发后固定为 `inconclusive`，因此不能用它判断
 * 是否需要关注。只有未知、失败或未结算的意图才进入关注状态。
 */
function courseNeedsAttention(
  dispatchState: LedgerDispatchState | undefined,
): boolean {
  return (
    dispatchState === "unknown" ||
    dispatchState === "failed" ||
    dispatchState === "intent_recorded"
  );
}

function verificationNeedsAttention(
  verification: ActionVerificationState,
): boolean {
  return (
    verification === "mismatch" ||
    verification === "unverified" ||
    verification === "inconclusive"
  );
}

function notificationNeedsAttention(
  notification: ActionNotificationState,
): boolean {
  return notification === "failed" || notification === "abandoned";
}

export class LedgerLinkService {
  private readonly deps: ApplicationDeps;

  constructor(deps: ApplicationDeps) {
    this.deps = deps;
  }

  resolve(actor: unknown, input: unknown): LedgerLinkResult {
    requireLedgerReadActor(actor);
    const parsed = parseInput(workbenchLedgerLinkInputSchema, input);
    return runCommand(this.deps, "resolveWorkbenchLedgerLink", () =>
      this.deps.store.read((tx) => {
        switch (parsed.ledger) {
          case "email_action":
            return this.resolveEmail(tx, parsed.link_ref);
          case "social_react":
            return this.resolveSocial(tx, parsed.link_ref);
          case "message_send":
            return this.resolveMessage(tx, parsed.link_ref);
          case "course_upload":
            return this.resolveCourseUpload(tx, parsed.link_ref);
          case "course_submission":
            return this.resolveCourseSubmission(tx, parsed.link_ref);
        }
      }),
    );
  }

  private resolveEmail(tx: DomainTransaction, linkRef: string): LedgerLinkResult {
    const plan = tx.findActionPlanBySafeRef(linkRef);
    if (plan === undefined) {
      throw new AppError("precondition_failed", "深链目标不存在");
    }
    const receipt = tx.findReceiptByPlan(plan.plan_id);
    const delivery = tx.findLatestDeliveryBySource("action", plan.plan_id);
    const notification = notificationStateOf(delivery);
    const verification =
      receipt?.verification ??
      (plan.execution_state === "dispatch_intent" ? "inconclusive" : "pending");
    return {
      outcome: "resolved",
      detail: {
        ledger: "email_action",
        link_ref: linkRef,
        record_id: plan.plan_id,
        action_type: plan.action_type,
        plan_state: plan.execution_state,
        verification,
        notification,
        needs_attention:
          plan.execution_state === "dispatch_intent" ||
          actionNeedsAttention(plan.execution_state, receipt) ||
          verificationNeedsAttention(verification) ||
          notificationNeedsAttention(notification),
        updated_at: plan.updated_at,
      },
    };
  }

  private resolveSocial(tx: DomainTransaction, linkRef: string): LedgerLinkResult {
    const plan = tx.findSocialReactPlanBySafeRef(linkRef);
    if (plan === undefined) {
      throw new AppError("precondition_failed", "深链目标不存在");
    }
    const dispatch = tx.findSocialReactDispatchByPlan(plan.plan_id);
    const delivery = tx.findLatestDeliveryBySource("action", plan.plan_id);
    return {
      outcome: "resolved",
      detail: this.socialSummary(plan, dispatch, delivery, linkRef),
    };
  }

  private socialSummary(
    plan: SocialReactPlan,
    dispatch: SocialReactDispatch | undefined,
    delivery: DeliveryRecord | undefined,
    linkRef: string,
  ): LedgerLinkSummary {
    const notification = notificationStateOf(delivery);
    const verification = dispatch?.verification ?? "pending";
    const updatedAt =
      dispatch === undefined ||
      Date.parse(dispatch.updated_at) <= Date.parse(plan.updated_at)
        ? plan.updated_at
        : dispatch.updated_at;
    return {
      ledger: "social_react",
      link_ref: linkRef,
      record_id: plan.plan_id,
      action_type: "social.react",
      plan_state: plan.state,
      ...(dispatch === undefined ? {} : { dispatch_state: dispatch.state }),
      verification,
      notification,
      needs_attention:
        plan.state === "unknown" ||
        plan.state === "failed" ||
        dispatch?.state === "unknown" ||
        dispatch?.state === "failed" ||
        dispatch?.state === "dispatching" ||
        verificationNeedsAttention(verification) ||
        notificationNeedsAttention(notification),
      updated_at: updatedAt,
    };
  }

  /**
   * NEXT-11 切片 2：消息发送深链。
   *
   * 只返回安全摘要；正文、目标会话 id、版本与远端消息 id 均不进入投影。
   */
  private resolveMessage(
    tx: DomainTransaction,
    linkRef: string,
  ): LedgerLinkResult {
    const plan = tx.findMessageSendPlanBySafeRef(linkRef);
    if (plan === undefined) {
      throw new AppError("precondition_failed", "深链目标不存在");
    }
    const dispatch = tx.findMessageSendDispatchByPlan(plan.plan_id);
    const delivery = tx.findLatestDeliveryBySource("action", plan.plan_id);
    return {
      outcome: "resolved",
      detail: this.messageSummary(plan, dispatch, delivery, linkRef),
    };
  }

  private messageSummary(
    plan: MessageSendPlan,
    dispatch: MessageSendDispatch | undefined,
    delivery: DeliveryRecord | undefined,
    linkRef: string,
  ): LedgerLinkSummary {
    const notification = notificationStateOf(delivery);
    const verification = dispatch?.verification ?? "pending";
    const updatedAt =
      dispatch === undefined ||
      Date.parse(dispatch.updated_at) <= Date.parse(plan.updated_at)
        ? plan.updated_at
        : dispatch.updated_at;
    return {
      ledger: "message_send",
      link_ref: linkRef,
      record_id: plan.plan_id,
      action_type: messageActionType(plan.canonicalization_version),
      plan_state: plan.state,
      ...(dispatch === undefined ? {} : { dispatch_state: dispatch.state }),
      verification,
      notification,
      needs_attention:
        plan.state === "unknown" ||
        plan.state === "failed" ||
        dispatch?.state === "unknown" ||
        dispatch?.state === "failed" ||
        dispatch?.state === "dispatching" ||
        verificationNeedsAttention(verification) ||
        notificationNeedsAttention(notification),
      updated_at: updatedAt,
    };
  }

  /**
   * 课程上传深链：按安全引用找到计划，再按计划的文件序号读取已有派发记录。
   * 只返回聚合状态，不复制文件名、远端作业标识或批准材料。
   */
  private resolveCourseUpload(
    tx: DomainTransaction,
    linkRef: string,
  ): LedgerLinkResult {
    const plan = tx.findCourseUploadPlanBySafeRef(linkRef);
    if (plan === undefined) {
      throw new AppError("precondition_failed", "深链目标不存在");
    }
    const planKey = makeUploadPlanId(plan.plan_id);
    const dispatches: CourseUploadDispatch[] = [];
    let updatedAt = plan.updated_at;
    for (let index = 0; index < plan.files.length; index += 1) {
      const dispatch = tx.findCourseUploadDispatchByPlanFile(planKey, index);
      if (dispatch !== undefined) {
        dispatches.push(dispatch);
        updatedAt = latestTimestamp(updatedAt, dispatch.updated_at);
      }
    }
    const dispatchState = aggregateCourseUploadDispatchState(dispatches);
    const execution = summarizeFinalPreviewExecution({
      kind: "course_upload",
      planState: plan.state,
      ...(dispatchState === undefined ? {} : { dispatchState }),
      notification: "not_applicable",
    });
    return {
      outcome: "resolved",
      detail: {
        ledger: "course_upload",
        link_ref: linkRef,
        record_id: plan.plan_id,
        action_type: "course.upload",
        plan_state: plan.state,
        ...(dispatchState === undefined
          ? {}
          : { dispatch_state: dispatchState }),
        verification: execution.verification,
        notification: "not_applicable",
        needs_attention: courseNeedsAttention(dispatchState),
        updated_at: updatedAt,
      },
    };
  }

  /** 课程提交/重交深链：每个计划最多一条派发记录。 */
  private resolveCourseSubmission(
    tx: DomainTransaction,
    linkRef: string,
  ): LedgerLinkResult {
    const plan = tx.findCourseSubmissionPlanBySafeRef(linkRef);
    if (plan === undefined) {
      throw new AppError("precondition_failed", "深链目标不存在");
    }
    const dispatch = tx.findCourseSubmissionDispatchByPlan(
      makeSubmissionPlanId(plan.plan_id),
    );
    const execution = summarizeFinalPreviewExecution({
      kind: "course_submission",
      planState: plan.state,
      ...(dispatch === undefined ? {} : { dispatchState: dispatch.state }),
      notification: "not_applicable",
    });
    return {
      outcome: "resolved",
      detail: {
        ledger: "course_submission",
        link_ref: linkRef,
        record_id: plan.plan_id,
        action_type:
          plan.mode === "resubmit" ? "course.resubmit" : "course.submit",
        plan_state: plan.state,
        ...(dispatch === undefined
          ? {}
          : { dispatch_state: dispatch.state }),
        verification: execution.verification,
        notification: "not_applicable",
        needs_attention: courseNeedsAttention(dispatch?.state),
        updated_at:
          dispatch === undefined
            ? plan.updated_at
            : latestTimestamp(plan.updated_at, dispatch.updated_at),
      },
    };
  }
}
