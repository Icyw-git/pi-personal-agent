/**
 * R8 课程提交的最终预览与本机批准。
 *
 * 本切片只生成/批准本地提交计划，不执行任何远端写：
 * - prepare 只引用同一作业下已成功上传的文件，并读取一次作业与当前提交状态；
 * - 首次提交要求 `unsubmitted`；重交必须走 prepareResubmit，并显式声明被替代
 *   提交的 id 与 attempt，两者不共用计划或批准；
 * - approve 复读作业、提交状态与本地上传记录，任一漂移即拒绝；
 * - discard 只改本地状态，不提交、不撤回任何远端内容。
 */

import { z } from "zod";
import {
  EMBEDDED_APPROVAL_POLICY_VERSION,
  type ApprovalApprover,
} from "../contracts/action.js";
import type { ObjectRef } from "../contracts/common.js";
import {
  DEFAULT_COURSE_FILE_LIMITS,
  type CourseSubmissionBaseline,
  type CourseSubmissionDispatch,
  type CourseSubmissionFile,
  type CourseSubmissionMode,
  type CourseSubmissionPlan,
} from "../contracts/course.js";
import { AppError } from "../contracts/errors.js";
import {
  makeActionRefId,
  makeSubmissionPlanId,
  type SubmissionPlanId,
} from "../contracts/ids.js";
import { accountIdSchema, parseInput } from "../contracts/schemas.js";
import type { DomainTransaction } from "../ports/domainStore.js";
import {
  hasRaisedEmbeddedApproval,
  isEmbeddedApprovalPolicyCurrent,
} from "../domain/embeddedApprovalBinding.js";
import {
  isEmbeddedApprovalNonceAvailable,
  issueEmbeddedApprovalNonce,
} from "./approvalNonce.js";
import {
  assertResubmitTarget,
  assertSubmissionFilesCurrent,
  assertSubmissionOpen,
  computeSubmissionPlanDigest,
  resolveSubmissionFiles,
  sameSubmissionBaseline,
  toSubmissionBaseline,
  type SubmissionFileBinding,
} from "./courseSubmissionBinding.js";
import {
  assertUploadable,
  toAssignmentSnapshot,
} from "./courseUploadBinding.js";
import type { CourseReadService } from "./courseReadService.js";
import type { AssignmentDetail } from "../ports/courseReadConnector.js";
import {
  requireActor,
  runCommand,
  runCommandAsync,
  type ApplicationDeps,
} from "./support.js";

const DEFAULT_APPROVAL_TTL_MS = 15 * 60 * 1000;

const remoteIdSchema = z
  .string()
  .min(1)
  .max(128)
  .refine((value) => !/[\u0000-\u001f\u007f]/u.test(value), "invalid_remote_id");

const prepareSchema = z.strictObject({
  account_id: accountIdSchema,
  remote_course_id: remoteIdSchema,
  remote_assignment_id: remoteIdSchema,
  upload_dispatch_ids: z
    .array(z.string().min(1).max(160))
    .min(1)
    .max(DEFAULT_COURSE_FILE_LIMITS.max_files),
});

const approveSchema = z.strictObject({
  plan_id: z.string().min(1).max(160),
  expected_revision: z.number().int().min(1),
});

const resubmitPrepareSchema = z.strictObject({
  account_id: accountIdSchema,
  remote_course_id: remoteIdSchema,
  remote_assignment_id: remoteIdSchema,
  superseded_submission_id: remoteIdSchema,
  superseded_attempt: z.number().int().min(0).max(1_000),
  upload_dispatch_ids: z
    .array(z.string().min(1).max(160))
    .min(1)
    .max(DEFAULT_COURSE_FILE_LIMITS.max_files),
});

const discardSchema = z.strictObject({
  plan_id: z.string().min(1).max(160),
  expected_revision: z.number().int().min(1),
});

export interface CourseSubmissionPlanServiceOptions {
  readonly deps: ApplicationDeps;
  readonly courseRead: CourseReadService;
  /** 批准有效期，只影响本地计划，不延长远端作业窗口。 */
  readonly approvalTtlMs?: number | undefined;
}

/**
 * NEXT-03：在既有事务内签发课程提交批准。
 *
 * 调用方必须已校验设备/本机 actor；这里只执行计划状态、摘要、文件与账户
 * 检查。`nonceRef` 由设备挑战绑定，缺省时才签发新的本机 nonce。
 */
export interface CourseSubmissionApproveBinding {
  readonly planId: SubmissionPlanId;
  readonly expectedRevision: number;
  readonly approver: ApprovalApprover;
  readonly now: string;
  readonly nonceRef?: ObjectRef | undefined;
}

/** 设备批准接缝：不暴露连接器、注册表或锁。 */
export interface CourseSubmissionDeviceApprovalPort {
  approveInTransaction(
    tx: DomainTransaction,
    binding: CourseSubmissionApproveBinding,
  ): CourseSubmissionPlan;
  dispatch(
    actor: unknown,
    input: unknown,
  ): Promise<CourseSubmissionDispatch>;
  reconcile?(actor: unknown, input: unknown): Promise<CourseSubmissionDispatch | undefined>;
}

export class CourseSubmissionPlanService {
  private readonly approvalTtlMs: number;

  constructor(private readonly options: CourseSubmissionPlanServiceOptions) {
    this.approvalTtlMs = options.approvalTtlMs ?? DEFAULT_APPROVAL_TTL_MS;
    if (!Number.isInteger(this.approvalTtlMs) || this.approvalTtlMs < 1) {
      throw new AppError("internal_error", "批准有效期无效");
    }
  }

  async prepare(actor: unknown, input: unknown): Promise<CourseSubmissionPlan> {
    requireActor(actor);
    const parsed = parseInput(prepareSchema, input);
    return runCommandAsync(
      this.options.deps,
      "prepareSubmissionPlan",
      async () => {
        const binding = this.binding(parsed);
        const files = this.options.deps.store.read((tx) =>
          resolveSubmissionFiles(tx, parsed.upload_dispatch_ids, binding),
        );

        const assignment = await this.options.courseRead.readAssignment(actor, binding);
        const submission = await this.options.courseRead.readSubmission(
          actor,
          binding,
        );
        const now = this.options.deps.clock.now();
        assertUploadable(
          assignment,
          files.map((file) => file.file),
          now,
        );
        assertSubmissionOpen(submission);
        return this.persistPlan(
          "first_submission",
          binding,
          assignment,
          toSubmissionBaseline(submission),
          undefined,
          files,
          now,
        );
      },
    );
  }

  /**
   * 重交计划必须显式给出被替代提交的 id 与 attempt；远端当前提交必须与其
   * 完全一致，否则不生成计划。重交使用独立能力与独立批准。
   */
  async prepareResubmit(
    actor: unknown,
    input: unknown,
  ): Promise<CourseSubmissionPlan> {
    requireActor(actor);
    const parsed = parseInput(resubmitPrepareSchema, input);
    return runCommandAsync(
      this.options.deps,
      "prepareResubmitPlan",
      async () => {
        const binding = this.binding(parsed);
        const files = this.options.deps.store.read((tx) =>
          resolveSubmissionFiles(tx, parsed.upload_dispatch_ids, binding),
        );

        const assignment = await this.options.courseRead.readAssignment(actor, binding);
        const submission = await this.options.courseRead.readSubmission(
          actor,
          binding,
        );
        const now = this.options.deps.clock.now();
        assertUploadable(
          assignment,
          files.map((file) => file.file),
          now,
        );
        assertResubmitTarget(submission, {
          remote_submission_id: parsed.superseded_submission_id,
          workflow_state: submission.workflow_state,
          attempt: parsed.superseded_attempt,
          ...(submission.submitted_at === undefined
            ? {}
            : { submitted_at: submission.submitted_at }),
        });
        const baseline = toSubmissionBaseline(submission);
        return this.persistPlan(
          "resubmit",
          binding,
          assignment,
          baseline,
          baseline,
          files,
          now,
        );
      },
    );
  }

  private binding(parsed: {
    readonly account_id: string;
    readonly remote_course_id: string;
    readonly remote_assignment_id: string;
  }): SubmissionFileBinding {
    return {
      account_id: parsed.account_id,
      remote_course_id: parsed.remote_course_id,
      remote_assignment_id: parsed.remote_assignment_id,
    };
  }

  private persistPlan(
    mode: CourseSubmissionMode,
    binding: SubmissionFileBinding,
    assignment: AssignmentDetail,
    baseline: CourseSubmissionBaseline,
    supersedes: CourseSubmissionBaseline | undefined,
    files: readonly CourseSubmissionFile[],
    now: string,
  ): CourseSubmissionPlan {
    const plan: CourseSubmissionPlan = {
      plan_id: makeSubmissionPlanId(this.options.deps.ids.next("submit_plan")),
      revision: 1,
      // E1-d-33：深链与手机行动卡只持有这个不透明引用，真实计划 id 不出链接。
      safe_ref: makeActionRefId(this.options.deps.ids.next("action_ref")),
      mode,
      account_id: binding.account_id,
      remote_course_id: binding.remote_course_id,
      remote_assignment_id: binding.remote_assignment_id,
      assignment: toAssignmentSnapshot(assignment),
      baseline,
      ...(supersedes === undefined ? {} : { supersedes }),
      files,
      plan_digest: computeSubmissionPlanDigest(
        mode,
        binding.account_id,
        binding.remote_course_id,
        binding.remote_assignment_id,
        assignment,
        baseline,
        supersedes,
        files,
      ),
      state: "prepared",
      created_at: now,
      updated_at: now,
    };
    this.options.deps.store.transaction((tx) => {
      tx.insertCourseSubmissionPlan(plan);
    });
    return plan;
  }

  async approve(actor: unknown, input: unknown): Promise<CourseSubmissionPlan> {
    const verifiedActor = requireActor(actor);
    const parsed = parseInput(approveSchema, input);
    return runCommandAsync(
      this.options.deps,
      "approveSubmissionPlan",
      async () => {
        const planId = makeSubmissionPlanId(parsed.plan_id);
        const now = this.options.deps.clock.now();
        await this.precheckApproval(
          verifiedActor,
          planId,
          parsed.expected_revision,
          now,
        );
        return this.options.deps.store.transaction((tx) =>
          this.approveInTransaction(tx, {
            planId,
            expectedRevision: parsed.expected_revision,
            approver: {
              actor_id: verifiedActor.actor_id,
              surface: verifiedActor.surface,
              verified: true,
            },
            now,
          }),
        );
      },
    );
  }

  /**
   * NEXT-03：在调用方事务内签发课程提交批准，本机与已配对设备共用。
   *
   * 只执行本地计划 revision、状态、摘要、文件与账户检查；远端复核由调用方
   * 在事务外完成。`nonceRef` 存在时直接绑定设备挑战签发的 nonce。
   */
  approveInTransaction(
    tx: DomainTransaction,
    binding: CourseSubmissionApproveBinding,
  ): CourseSubmissionPlan {
    const plan = tx.findCourseSubmissionPlan(binding.planId);
    if (plan === undefined) {
      throw new AppError("precondition_failed", "提交计划不存在");
    }
    if (plan.revision !== binding.expectedRevision) {
      throw new AppError("revision_conflict", "提交计划已变化，请重新读取");
    }
    if (plan.state === "discarded") {
      throw new AppError("precondition_failed", "提交计划已丢弃");
    }
    if (
      plan.state === "approved" &&
      plan.approval !== undefined &&
      // E1-d-28：nonce 对象不可用或批准过期时不能沿用短路径，必须重新批准。
      Date.parse(plan.approval.expires_at) > Date.parse(binding.now) &&
      hasRaisedEmbeddedApproval(plan.approval) &&
      // E1-d-29：策略版本漂移的批准不能沿用幂等短路，必须重新批准。
      isEmbeddedApprovalPolicyCurrent(
        plan.approval,
        EMBEDDED_APPROVAL_POLICY_VERSION,
      ) &&
      isEmbeddedApprovalNonceAvailable(tx, plan.approval)
    ) {
      // 有效批准原样返回；设备调用方必须另行核对批准人身份，不能冒领。
      return plan;
    }
    if (plan.state !== "prepared" && plan.state !== "approved") {
      throw new AppError("precondition_failed", "提交计划状态不允许批准");
    }
    assertSubmissionFilesCurrent(tx, plan.files);
    // 设备批准没有远端复核；按计划快照再检查发布、开放窗口与文件类型，
    // 远端漂移仍由派发前的整批复核失败关闭。
    assertUploadable(
      plan.assignment,
      plan.files.map((file) => file.file),
      binding.now,
    );
    // 存储被篡改或迁移错误时计划必须自洽，否则不签发批准。
    if (
      computeSubmissionPlanDigest(
        plan.mode,
        plan.account_id,
        plan.remote_course_id,
        plan.remote_assignment_id,
        plan.assignment,
        plan.baseline,
        plan.supersedes,
        plan.files,
      ) !== plan.plan_digest
    ) {
      throw new AppError("precondition_failed", "提交计划内容不一致");
    }

    // E1-d-27：批准绑定当前账户主体与同意版本；派发前仍会与账户逐项复核。
    const account = tx.findAccount(plan.account_id);
    if (account === undefined) {
      throw new AppError("precondition_failed", "账户连接不存在");
    }

    const approved: CourseSubmissionPlan = {
      ...plan,
      revision: plan.revision + 1,
      state: "approved",
      approval: {
        approved_by: "local_user",
        approved_at: binding.now,
        approver: binding.approver,
        account_subject_ref: account.subject_ref,
        consent_version: account.consent_version,
        // E1-d-29：记录签发时的 host 外部写安全策略版本。
        policy_version: EMBEDDED_APPROVAL_POLICY_VERSION,
        // E1-d-28：批准与 nonce 对象在同一事务内签发；设备挑战已绑定
        // nonce 时直接复用该引用。
        nonce_ref:
          binding.nonceRef ??
          issueEmbeddedApprovalNonce(this.options.deps, tx, binding.now),
        expires_at: new Date(
          Date.parse(binding.now) + this.approvalTtlMs,
        ).toISOString(),
        plan_revision: plan.revision,
        plan_digest: plan.plan_digest,
      },
      updated_at: binding.now,
    };
    tx.updateCourseSubmissionPlan(approved, plan.revision);
    return approved;
  }

  /**
   * 批准前的本地与远端复核，必须在打开事务之前运行。
   *
   * 已存在有效批准时直接拒绝重复批准；事务内仍按 expectedRevision 重查，
   * 防止复核期间的本地漂移。
   */
  private async precheckApproval(
    actor: unknown,
    planId: SubmissionPlanId,
    expectedRevision: number,
    now: string,
  ): Promise<void> {
    const existing = this.options.deps.store.read((tx) =>
      tx.findCourseSubmissionPlan(planId),
    );
    if (existing === undefined) {
      throw new AppError("precondition_failed", "提交计划不存在");
    }
    if (existing.revision !== expectedRevision) {
      throw new AppError("revision_conflict", "提交计划已变化，请重新读取");
    }
    if (existing.state === "discarded") {
      throw new AppError("precondition_failed", "提交计划已丢弃");
    }
    if (existing.state === "approved" && existing.approval !== undefined) {
      const currentApproval = existing.approval;
      if (
        Date.parse(currentApproval.expires_at) > Date.parse(now) &&
        hasRaisedEmbeddedApproval(currentApproval) &&
        isEmbeddedApprovalPolicyCurrent(
          currentApproval,
          EMBEDDED_APPROVAL_POLICY_VERSION,
        ) &&
        this.options.deps.store.read((tx) =>
          isEmbeddedApprovalNonceAvailable(tx, currentApproval),
        )
      ) {
        throw new AppError("precondition_failed", "提交计划已批准且未过期");
      }
    }

    this.options.deps.store.read((tx) =>
      assertSubmissionFilesCurrent(tx, existing.files),
    );
    const binding = {
      account_id: existing.account_id,
      remote_course_id: existing.remote_course_id,
      remote_assignment_id: existing.remote_assignment_id,
    };
    // 已配对设备与工作台共用同一只读复核；账户主体仍由课程读取服务校验。
    const assignment = await this.options.courseRead.readAssignmentForAction(
      actor,
      binding,
    );
    assertUploadable(
      assignment,
      existing.files.map((file) => file.file),
      now,
    );
    const submission = await this.options.courseRead.readSubmissionForAction(
      actor,
      binding,
    );
    if (existing.mode === "resubmit") {
      if (existing.supersedes === undefined) {
        throw new AppError("internal_error", "重交计划缺少覆盖关系");
      }
      assertResubmitTarget(submission, existing.supersedes);
    } else {
      assertSubmissionOpen(submission);
    }
    const baseline = toSubmissionBaseline(submission);
    if (!sameSubmissionBaseline(existing.baseline, baseline)) {
      throw new AppError(
        "precondition_failed",
        "远端提交状态已变化，请重新生成计划",
      );
    }
    if (
      computeSubmissionPlanDigest(
        existing.mode,
        existing.account_id,
        existing.remote_course_id,
        existing.remote_assignment_id,
        assignment,
        baseline,
        existing.supersedes,
        existing.files,
      ) !== existing.plan_digest
    ) {
      throw new AppError("precondition_failed", "作业已变化，请重新生成计划");
    }
  }

  discard(actor: unknown, input: unknown): CourseSubmissionPlan {
    return discardCourseSubmissionPlan(this.options.deps, actor, input);
  }
}

/** 丢弃只改本地状态，不联系连接器，也不撤回任何远端提交。 */
export function discardCourseSubmissionPlan(
  deps: ApplicationDeps,
  actor: unknown,
  input: unknown,
): CourseSubmissionPlan {
  requireActor(actor);
  const parsed = parseInput(discardSchema, input);
  return runCommand(deps, "discardSubmissionPlan", () => {
    const planId = makeSubmissionPlanId(parsed.plan_id);
    const existing = deps.store.read((tx) =>
      tx.findCourseSubmissionPlan(planId),
    );
    if (existing === undefined) {
      throw new AppError("precondition_failed", "提交计划不存在");
    }
    if (existing.revision !== parsed.expected_revision) {
      throw new AppError("revision_conflict", "提交计划已变化，请重新读取");
    }
    if (existing.state === "discarded") {
      throw new AppError("precondition_failed", "提交计划已丢弃");
    }
    const discarded: CourseSubmissionPlan = {
      ...existing,
      revision: existing.revision + 1,
      state: "discarded",
      updated_at: deps.clock.now(),
    };
    deps.store.transaction((tx) => {
      tx.updateCourseSubmissionPlan(discarded, existing.revision);
    });
    return discarded;
  });
}
