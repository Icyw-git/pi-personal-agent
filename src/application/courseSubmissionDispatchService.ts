/**
 * R8 单次作业提交派发（离线核心）。
 *
 * 顺序固定：账户锁 → 计划读取与模式校验 → 能力门 → 计划/批准复核 → 上传引用
 * 与账户绑定 → 本地提交基线 → 远端作业/提交复核 → 意图先写 → 调用连接器 →
 * 只读核验 → 结算。
 *
 * 关键边界：
 * - 派发经类型化 `ActionHandler` 交给 host 宿主：锁在锁外准备之后按账户
 *   获取；同账户的并发派发不会在各自事务前同时通过“尚未派发”检查；
 * - Canvas 目前只声明 course.read；提交/重交命令在能力门即失败，不会进入
 *   保险库、网络或存储写入；
 * - 首次提交与重交使用不同能力（course.submit / course.resubmit）与不同摘要
 *   前缀；重交还必须读回 attempt 严格增加且出现新的提交时间；
 * - 每个计划最多派发一次；失败或未知都只能新开计划，不在原记录上重发；
 * - 连接器返回成功后仍必须只读核验提交号、attempt 与已提交状态；无法确认
 *   时记为 unknown，不宣称已提交；
 * - 不保存请求正文、响应原文、令牌、Cookie 或本地路径。
 */

import { z } from "zod";
import type { ActionHandler } from "../contracts/actionHandler.js";
import {
  COURSE_SUBMISSION_MODES,
  type CourseSubmissionDispatch,
  type CourseSubmissionPlan,
} from "../contracts/course.js";
import { AppError } from "../contracts/errors.js";
import {
  makeCourseSubmissionDispatchId,
  makeSubmissionPlanId,
  type SubmissionPlanId,
} from "../contracts/ids.js";
import { parseInput } from "../contracts/schemas.js";
import {
  assertCourseApprovalUnexpired,
  assertCourseSubmissionApprovalBinding,
} from "../domain/courseApprovalBinding.js";
import { consumeApprovalOnce } from "../domain/approvalConsumption.js";
import { assertAccountUsable } from "../domain/action.js";
import { requireActivePairedDevice } from "../domain/device.js";
import { assertCourseSubmissionIntentRecordedBeforeCall } from "../domain/courseDispatchIntent.js";
import {
  classifyCourseSubmissionSend,
  classifyCourseSubmissionVerification,
  courseSubmissionNeedsReconcile,
  type ClassifiedCourseSubmissionSend,
} from "../domain/courseSubmissionOutcome.js";
import type {
  CourseSubmitConnector,
  CourseSubmitOutcome,
} from "../ports/courseSubmitConnector.js";
import type { SubmissionSummary } from "../ports/courseReadConnector.js";
import type { DomainTransaction } from "../ports/domainStore.js";
import { ActionDispatchHost } from "./actionDispatchHost.js";
import type { ConnectorRegistry } from "./connectorRegistry.js";
import { assertCourseDispatchAccountCurrent } from "./courseDispatchAccountGuard.js";
import type { CourseReadService } from "./courseReadService.js";
import {
  assertResubmitTarget,
  assertSubmissionOpen,
  computeSubmissionPlanDigest,
  isNewSubmissionAttempt,
  requireLocalSubmissionDispatch,
  sameSubmissionBaseline,
  toSubmissionBaseline,
} from "./courseSubmissionBinding.js";
import { assertUploadable } from "./courseUploadBinding.js";
import type { KeyedLock } from "./keyedLock.js";
import {
  requireActionActor,
  runCommandAsync,
  type ActionActor,
  type ApplicationDeps,
} from "./support.js";
import type { DispatchReadiness } from "./dispatchReadiness.js";

const submitSchema = z.strictObject({
  plan_id: z.string().min(1).max(160),
  expected_revision: z.number().int().min(1),
  /** 调用方可声明期望模式，防止用首次提交命令派发重交计划（反之亦然）。 */
  expected_mode: z.enum(COURSE_SUBMISSION_MODES).optional(),
});

type SubmitInput = z.infer<typeof submitSchema>;

/** 派发命令：解析、actor 校验与计划 id 规范化已在锁外完成。 */
interface SubmitCommand {
  readonly actor: ActionActor;
  readonly parsed: SubmitInput;
  readonly plan_id: SubmissionPlanId;
}

interface SubmissionQuery {
  readonly actor: ActionActor;
  readonly plan_id: SubmissionPlanId;
}

const reconcileSchema = z.strictObject({ plan_id: submitSchema.shape.plan_id });

export interface CourseSubmissionDispatchServiceOptions {
  readonly deps: ApplicationDeps;
  readonly registry: ConnectorRegistry;
  readonly connector: CourseSubmitConnector;
  readonly courseRead: CourseReadService;
  /** host 持有的账户级锁；同账户跨 handler 共享同一实例。 */
  readonly lock: KeyedLock;
  /** NEXT-02：统一目标前置检查与最终预览复核；缺省不启用。 */
  readonly dispatchReadiness?: DispatchReadiness | undefined;
}

export class CourseSubmissionDispatchService {
  private readonly host: ActionDispatchHost;
  private readonly handler: ActionHandler<SubmitCommand, CourseSubmissionDispatch>;
  private readonly reconcileHandler: ActionHandler<SubmissionQuery, CourseSubmissionDispatch | undefined>;

  constructor(private readonly options: CourseSubmissionDispatchServiceOptions) {
    this.host = new ActionDispatchHost(options.lock);
    this.handler = {
      action_kind: "course.submit",
      capability: "course.submit",
      parse: (actor, input) => {
        const verifiedActor = requireActionActor(actor);
        const parsed = parseInput(submitSchema, input);
        return {
          actor: verifiedActor,
          parsed,
          plan_id: makeSubmissionPlanId(parsed.plan_id),
        };
      },
      // 锁外只读取账户键；模式相关能力门仍在锁内 revision 校验之后执行。
      prepare: async (command) => this.accountLockKey(command.plan_id),
      execute: (command) =>
        this.dispatchLocked(command.actor, command.parsed, command.plan_id),
    };
    this.reconcileHandler = {
      action_kind: "course.submit",
      capability: "course.read",
      parse: (actor, input) => ({
        actor: requireActionActor(actor),
        plan_id: makeSubmissionPlanId(parseInput(reconcileSchema, input).plan_id),
      }),
      prepare: async (command) => this.accountLockKey(command.plan_id),
      query: (command) => this.reconcileLocked(command),
    };
  }

  private accountLockKey(planId: SubmissionPlanId): string {
    return this.options.deps.store.read((tx) => {
      const plan = tx.findCourseSubmissionPlan(planId);
      if (plan === undefined) throw new AppError("precondition_failed", "提交计划不存在");
      return plan.account_id;
    });
  }

  async submit(actor: unknown, input: unknown): Promise<CourseSubmissionDispatch> {
    const command = this.handler.parse(actor, input);
    return runCommandAsync(this.options.deps, "dispatchCourseSubmit", () =>
      this.host.dispatch(this.handler, command),
    );
  }

  /**
   * NEXT-03：设备批准接缝。与 `submit` 共用同一能力门、账户锁与
   * intent-before-call 顺序；actor 仍由调用方在验签后构造。
   */
  async dispatch(
    actor: unknown,
    input: unknown,
  ): Promise<CourseSubmissionDispatch> {
    return this.submit(actor, input);
  }

  async reconcile(actor: unknown, input: unknown): Promise<CourseSubmissionDispatch | undefined> {
    const command = this.reconcileHandler.parse(actor, input);
    return runCommandAsync(this.options.deps, "reconcileCourseSubmission", () =>
      this.host.query(this.reconcileHandler, command),
    );
  }

  private readReconcilePlan(tx: DomainTransaction, command: SubmissionQuery): CourseSubmissionPlan {
    const plan = tx.findCourseSubmissionPlan(command.plan_id);
    if (plan === undefined) throw new AppError("precondition_failed", "提交计划不存在");
    if (command.actor.surface === "paired_device") {
      requireActivePairedDevice(tx.findDevice(command.actor.device_id));
      if (plan.approval?.approver?.device_id !== command.actor.device_id) throw new AppError("actor_mismatch");
    }
    return plan;
  }

  private checkReconcileAccount(tx: DomainTransaction, plan: CourseSubmissionPlan): void {
    const account = tx.findAccount(plan.account_id);
    const subject = plan.approval?.account_subject_ref;
    if (account === undefined || subject === undefined) throw new AppError("precondition_failed", "提交账户不可核对");
    // 核验使用当前读权限，仍须匹配原提交所绑定的主体。
    assertAccountUsable(account, subject, account.consent_version);
    this.options.courseRead.assertConnectorBinding(account.connector_id);
    this.options.registry.assertCapability(account.connector_id, "course.read");
  }

  private async reconcileLocked(command: SubmissionQuery): Promise<CourseSubmissionDispatch | undefined> {
    const { dispatch, acknowledgment } = this.options.deps.store.read((tx) => {
      const plan = this.readReconcilePlan(tx, command);
      const dispatch = tx.findCourseSubmissionDispatchByPlan(command.plan_id);
      const acknowledgment = dispatch !== undefined && courseSubmissionNeedsReconcile(dispatch.state)
        ? tx.findCourseSubmissionAcknowledgment(makeCourseSubmissionDispatchId(dispatch.dispatch_id))
        : undefined;
      if (acknowledgment !== undefined) this.checkReconcileAccount(tx, plan);
      return { dispatch, acknowledgment };
    });
    if (dispatch === undefined || dispatch.state === "succeeded") return dispatch;
    if (acknowledgment === undefined) return undefined;
    const now = this.options.deps.clock.now();
    const { error_code: _unconfirmed, ...previous } = dispatch;
    const verified = await this.verifySucceeded({
      ...previous, revision: dispatch.revision + 1, updated_at: now, settled_at: dispatch.settled_at ?? now,
    }, { kind: "verify", ...acknowledgment }, command.actor);
    if (verified.state !== "succeeded") return dispatch;
    return this.options.deps.store.transaction((tx) => {
      this.checkReconcileAccount(tx, this.readReconcilePlan(tx, command));
      tx.updateCourseSubmissionDispatch(verified, dispatch.revision);
      return verified;
    });
  }

  private async dispatchLocked(
    verifiedActor: ActionActor,
    parsed: SubmitInput,
    planId: SubmissionPlanId,
  ): Promise<CourseSubmissionDispatch> {
    const plan = this.options.deps.store.read((tx) =>
      tx.findCourseSubmissionPlan(planId),
    );
    if (plan === undefined) {
      throw new AppError("precondition_failed", "提交计划不存在");
    }
    if (plan.revision !== parsed.expected_revision) {
      throw new AppError("revision_conflict", "提交计划已变化，请重新读取");
    }
    if (
      parsed.expected_mode !== undefined &&
      parsed.expected_mode !== plan.mode
    ) {
      throw new AppError("precondition_failed", "提交计划模式与命令不匹配");
    }
    // 能力门先于保险库、网络与任何写入；模式决定所需能力。
    const manifest = this.options.registry.assertCapability(
      this.options.connector.connector_id,
      plan.mode === "resubmit" ? "course.resubmit" : "course.submit",
    );
    const now = this.options.deps.clock.now();
    const { approval } = this.options.deps.store.read((tx) =>
      requireLocalSubmissionDispatch(tx, plan, verifiedActor, this.options.connector.connector_id, now)
    );

    // 作业、当前提交状态与账户主体都必须与批准时一致。
    const assignment = await this.options.courseRead.readAssignmentForAction(
      verifiedActor,
      {
        account_id: plan.account_id,
        remote_course_id: plan.remote_course_id,
        remote_assignment_id: plan.remote_assignment_id,
      },
    );
    assertUploadable(
      assignment,
      plan.files.map((file) => file.file),
      now,
    );
    const submission = await this.options.courseRead.readSubmissionForAction(
      verifiedActor,
      {
        account_id: plan.account_id,
        remote_course_id: plan.remote_course_id,
        remote_assignment_id: plan.remote_assignment_id,
      },
    );
    if (plan.mode === "resubmit") {
      if (plan.supersedes === undefined) {
        throw new AppError("precondition_failed", "重交计划缺少覆盖关系");
      }
      assertResubmitTarget(submission, plan.supersedes);
    } else {
      assertSubmissionOpen(submission);
    }
    const baseline = toSubmissionBaseline(submission);
    if (!sameSubmissionBaseline(plan.baseline, baseline)) {
      throw new AppError(
        "precondition_failed",
        "远端提交状态已变化，请重新生成计划",
      );
    }
    if (
      computeSubmissionPlanDigest(
        plan.mode,
        plan.account_id,
        plan.remote_course_id,
        plan.remote_assignment_id,
        assignment,
        baseline,
        plan.supersedes,
        plan.files,
      ) !== plan.plan_digest
    ) {
      throw new AppError("precondition_failed", "作业或提交状态已变化");
    }

    // 远端读取可能耗时；写意图前重新检查批准期限与作业窗口。
    const intentNow = this.options.deps.clock.now();
    assertCourseApprovalUnexpired(approval.expires_at, intentNow, "提交");
    assertUploadable(
      assignment,
      plan.files.map((file) => file.file),
      intentNow,
    );
    // NEXT-02：远端作业/提交复核之后、写意图之前，用统一目标前置检查与
    // 最终预览复核同一计划；失败时不写意图、不消费批准、不调用连接器。
    this.options.dispatchReadiness?.assertReady(
      verifiedActor,
      plan.plan_id,
      plan.plan_digest,
      plan.account_id,
    );

    const intent: CourseSubmissionDispatch = {
      dispatch_id: makeCourseSubmissionDispatchId(
        this.options.deps.ids.next("submit_dispatch"),
      ),
      revision: 1,
      plan_id: plan.plan_id,
      plan_revision: plan.revision,
      mode: plan.mode,
      account_id: plan.account_id,
      remote_course_id: plan.remote_course_id,
      remote_assignment_id: plan.remote_assignment_id,
      plan_digest: plan.plan_digest,
      approval_expires_at: approval.expires_at,
      files: plan.files,
      ...(plan.supersedes === undefined
        ? {}
        : { supersedes: plan.supersedes }),
      state: "intent_recorded",
      recorded_at: intentNow,
      updated_at: intentNow,
    };
    const recorded = this.options.deps.store.transaction((tx) => {
      // AUDIT-02：远端作业/提交复核期间账户可能被暂停、撤销或改绑。
      // 批准消费与意图写入必须在同一事务内基于当前台账重新确认。
      const currentPlan = tx.findCourseSubmissionPlan(planId);
      if (currentPlan === undefined) {
        throw new AppError("precondition_failed", "提交计划不存在");
      }
      if (currentPlan.revision !== plan.revision) {
        throw new AppError("revision_conflict", "提交计划已变化，请重新读取");
      }
      const currentApproval = assertCourseSubmissionApprovalBinding(
        currentPlan,
        verifiedActor,
      );
      assertCourseDispatchAccountCurrent(tx, {
        account_id: currentPlan.account_id,
        connector_id: this.options.connector.connector_id,
        connector_mismatch_message: "提交计划与连接器不匹配",
        approval: currentApproval,
      });
      // E1-d-26：批准与派发意图同事务消费；消费不改变计划 revision，
      // 因此批准仍按“落后一版”绑定当前计划，重复派发由意图唯一键先行拒绝。
      const consumedPlan: CourseSubmissionPlan = {
        ...currentPlan,
        approval: consumeApprovalOnce(currentApproval, intentNow),
        updated_at: intentNow,
      };
      tx.updateCourseSubmissionPlan(consumedPlan, currentPlan.revision);
      tx.insertCourseSubmissionDispatch(intent);
      return tx.findCourseSubmissionDispatch(
        makeCourseSubmissionDispatchId(intent.dispatch_id),
      );
    });
    if (recorded === undefined) {
      throw new AppError("internal_error", "提交派发意图未持久化");
    }
    // 意图已提交且与计划快照一致时才允许产生外部副作用。
    assertCourseSubmissionIntentRecordedBeforeCall(plan, recorded);

    let outcome: CourseSubmitOutcome;
    try {
      outcome = await this.options.connector.submit({
        mode: plan.mode,
        account_id: plan.account_id,
        remote_course_id: plan.remote_course_id,
        remote_assignment_id: plan.remote_assignment_id,
        files: plan.files,
        plan_digest: plan.plan_digest,
        ...(plan.supersedes === undefined
          ? {}
          : { supersedes: plan.supersedes }),
        allowed_hosts: manifest.allowed_hosts,
      });
    } catch {
      // 调用后抛错无法证明提交未发出；保守记为 unknown，绝不自动重发。
      outcome = {
        kind: "unknown",
        error_code: "interrupted_needs_review",
      };
    }

    const classification = classifyCourseSubmissionSend(outcome);
    if (classification.kind === "verify") {
      this.options.deps.store.transaction((tx) =>
        tx.insertCourseSubmissionAcknowledgment(makeCourseSubmissionDispatchId(recorded.dispatch_id), classification),
      );
    }
    const settled = await this.settle(recorded, classification, verifiedActor);
    this.options.deps.store.transaction((tx) => {
      tx.updateCourseSubmissionDispatch(settled, recorded.revision);
    });
    return settled;
  }

  private async settle(
    intent: CourseSubmissionDispatch,
    classification: ClassifiedCourseSubmissionSend,
    actor: ActionActor,
  ): Promise<CourseSubmissionDispatch> {
    const now = this.options.deps.clock.now();
    const base = {
      ...intent,
      revision: intent.revision + 1,
      updated_at: now,
      settled_at: now,
    };
    if (classification.kind === "verify") {
      return this.verifySucceeded(base, classification, actor);
    }
    return {
      ...base,
      state: classification.state,
      error_code: classification.error_code,
    };
  }

  /**
   * 连接器成功不等于提交已确认：必须读回同一提交号/attempt 且看到已提交
   * 时间。读回失败或字段不一致时记为 unknown，保留核对入口。
   */
  private async verifySucceeded(
    base: CourseSubmissionDispatch,
    send: Extract<ClassifiedCourseSubmissionSend, { kind: "verify" }>,
    actor: ActionActor,
  ): Promise<CourseSubmissionDispatch> {
    let submission: SubmissionSummary | undefined;
    try {
      submission = await this.options.courseRead.readSubmissionForAction(
        actor,
        {
          account_id: base.account_id,
          remote_course_id: base.remote_course_id,
          remote_assignment_id: base.remote_assignment_id,
        },
      );
    } catch {
      submission = undefined;
    }

    const classification = classifyCourseSubmissionVerification(
      send,
      {
        mode: base.mode,
        supersedes_declared: base.supersedes !== undefined,
        new_attempt:
          base.mode === "resubmit" &&
          base.supersedes !== undefined &&
          submission !== undefined &&
          isNewSubmissionAttempt(submission, base.supersedes),
      },
      submission,
    );
    if (classification.kind === "settled") {
      return {
        ...base,
        state: classification.state,
        error_code: classification.error_code,
      };
    }
    return {
      ...base,
      state: classification.state,
      remote_submission_id: classification.remote_submission_id,
      attempt: classification.attempt,
      workflow_state: classification.workflow_state,
      submitted_at: classification.submitted_at,
    };
  }
}
