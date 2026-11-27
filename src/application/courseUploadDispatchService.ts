/**
 * R8 单文件上传派发（离线核心）。
 *
 * 顺序固定：能力门 → 账户锁 → 计划/批准复核 → 账户与连接器绑定 → 本地预检 →
 * 远端作业复核 → 字节重读核对 → 先持久化意图 → 调用连接器 → 仅按结果结算。
 *
 * 关键边界：
 * - 派发经类型化 `ActionHandler` 交给 host 宿主：锁在锁外准备之后按账户
 *   获取；同账户的并发派发不会在各自事务前同时通过“尚未派发”检查；
 * - Canvas 目前只声明 course.read；上传命令在能力门即失败，不会进入保险库、
 *   网络或存储写入；
 * - 每个（计划、文件序号）最多派发一次；失败或未知都不在原记录上自动重发；
 * - 超时、连接中断、响应异常一律记为 unknown，需用户核对；
 * - 上传成功不等于已提交作业，提交/重交是后续独立切片；
 * - 上传 URL、签名参数、文件字节与摘要都不进入日志或存储。
 */

import { z } from "zod";
import type { ActionHandler } from "../contracts/actionHandler.js";
import type { LocalWorkbenchActor } from "../contracts/common.js";
import {
  DEFAULT_COURSE_FILE_LIMITS,
  type CourseUploadDispatch,
  type CourseUploadPlan,
} from "../contracts/course.js";
import { AppError } from "../contracts/errors.js";
import {
  makeCourseUploadDispatchId,
  makeUploadPlanId,
  type UploadPlanId,
} from "../contracts/ids.js";
import { parseInput } from "../contracts/schemas.js";
import {
  assertCourseApprovalAccountBinding,
  assertCourseApprovalUnexpired,
  assertCourseUploadApprovalBinding,
} from "../domain/courseApprovalBinding.js";
import { consumeApprovalOnce } from "../domain/approvalConsumption.js";
import { assertCourseUploadIntentRecordedBeforeCall } from "../domain/courseDispatchIntent.js";
import { classifyCourseUploadOutcome } from "../domain/courseUploadOutcome.js";
import type { CourseUploadConnector, CourseUploadOutcome } from "../ports/courseUploadConnector.js";
import type { CourseFilePayloadSource } from "../ports/localFileSource.js";
import type { DomainTransaction } from "../ports/domainStore.js";
import { ActionDispatchHost } from "./actionDispatchHost.js";
import { assertIssuedEmbeddedApprovalNonce } from "./approvalNonce.js";
import type { ConnectorRegistry } from "./connectorRegistry.js";
import { assertCourseDispatchAccountCurrent } from "./courseDispatchAccountGuard.js";
import type { CourseFilePreflightService } from "./courseFilePreflightService.js";
import type { CourseReadService } from "./courseReadService.js";
import {
  assertUploadable,
  computeCoursePlanDigest,
  computeCourseSnapshotDigest,
  sameCourseFile,
  SYNTHETIC_COURSE_UPLOAD_CONNECTOR_ID,
} from "./courseUploadBinding.js";
import type { KeyedLock } from "./keyedLock.js";
import {
  requireActor,
  requirePairedDeviceActor,
  type ActionActor,
  runCommandAsync,
  type ApplicationDeps,
} from "./support.js";
import type { DispatchReadiness } from "./dispatchReadiness.js";

const localPathSchema = z
  .string()
  .min(1)
  .max(4096)
  .refine((value) => !/[\u0000-\u001f\u007f]/u.test(value), "invalid_path");

const dispatchSchema = z.strictObject({
  plan_id: z.string().min(1).max(160),
  expected_revision: z.number().int().min(1),
  file_index: z.number().int().min(0).max(99),
  file: z.strictObject({ path: localPathSchema }),
});

type UploadDispatchInput = z.infer<typeof dispatchSchema>;

/** 派发命令：解析、actor 校验与计划 id 规范化已在锁外完成。 */
interface UploadDispatchCommand {
  readonly actor: ActionActor;
  readonly localActor: LocalWorkbenchActor;
  readonly assertDeviceCurrent?: ((tx: DomainTransaction) => void) | undefined;
  readonly assertSession?: (() => void) | undefined;
  readonly parsed: UploadDispatchInput;
  readonly plan_id: UploadPlanId;
}

export interface CourseUploadDispatchServiceOptions {
  readonly deps: ApplicationDeps;
  readonly registry: ConnectorRegistry;
  readonly connector: CourseUploadConnector;
  readonly courseRead: CourseReadService;
  readonly preflight: CourseFilePreflightService;
  readonly payloads: CourseFilePayloadSource;
  /** host 持有的账户级锁；同账户跨 handler 共享同一实例。 */
  readonly lock: KeyedLock;
  /** NEXT-02：统一目标前置检查与最终预览复核；缺省不启用。 */
  readonly dispatchReadiness?: DispatchReadiness | undefined;
  /** 与预检一致的单文件上限；默认 25 MiB。 */
  readonly maxFileBytes?: number | undefined;
}

export class CourseUploadDispatchService {
  private readonly maxFileBytes: number;
  private readonly host: ActionDispatchHost;
  private readonly handler: ActionHandler<
    UploadDispatchCommand,
    CourseUploadDispatch
  >;

  constructor(private readonly options: CourseUploadDispatchServiceOptions) {
    const maxFileBytes =
      options.maxFileBytes ?? DEFAULT_COURSE_FILE_LIMITS.max_file_bytes;
    if (!Number.isInteger(maxFileBytes) || maxFileBytes < 1) {
      throw new AppError("internal_error", "上传文件上限无效");
    }
    this.maxFileBytes = maxFileBytes;
    this.host = new ActionDispatchHost(options.lock);
    this.handler = {
      action_kind: "course.upload",
      capability: "course.upload",
      parse: (actor, input) => {
        const verifiedActor = requireActor(actor);
        const parsed = parseInput(dispatchSchema, input);
        return {
          actor: verifiedActor,
          localActor: verifiedActor,
          parsed,
          plan_id: makeUploadPlanId(parsed.plan_id),
        };
      },
      // 能力门先于一切读取、保险库和网络调用；Canvas 未声明上传能力时在此失败。
      prepare: async (command) => {
        this.options.registry.assertCapability(
          this.options.connector.connector_id,
          "course.upload",
        );
        const initial = this.options.deps.store.read((tx) =>
          tx.findCourseUploadPlan(command.plan_id),
        );
        if (initial === undefined) {
          throw new AppError("precondition_failed", "上传计划不存在");
        }
        return initial.account_id;
      },
      execute: (command) =>
        this.dispatchLocked(command),
    };
  }

  async dispatch(actor: unknown, input: unknown): Promise<CourseUploadDispatch> {
    const command = this.handler.parse(actor, input);
    return runCommandAsync(this.options.deps, "dispatchCourseUpload", () =>
      this.host.dispatch(this.handler, command),
    );
  }

  assertSyntheticDeviceUploadAvailable(): void {
    const connectorId = this.options.connector.connector_id;
    if (connectorId !== SYNTHETIC_COURSE_UPLOAD_CONNECTOR_ID) throw new AppError("connector_unavailable");
    this.options.courseRead.assertConnectorBinding(connectorId);
    this.options.registry.assertCapability(connectorId, "course.upload");
  }

  /** Only the opt-in mobile upload service supplies this host-local binding. */
  async dispatchFileFromDevice(actor: unknown, binding: {
    readonly planId: UploadPlanId;
    readonly fileIndex: number;
    readonly expectedRevision: number;
    readonly localPath: string;
    readonly localActor: LocalWorkbenchActor;
    readonly assertSession: () => void;
    readonly assertDeviceCurrent: (tx: DomainTransaction) => void;
  }): Promise<CourseUploadDispatch> {
    const verified = requirePairedDeviceActor(actor);
    this.assertSyntheticDeviceUploadAvailable();
    const parsed = parseInput(dispatchSchema, {
      plan_id: binding.planId, expected_revision: binding.expectedRevision,
      file_index: binding.fileIndex, file: { path: binding.localPath },
    });
    return runCommandAsync(this.options.deps, "dispatchCourseUpload", () => this.host.dispatch(this.handler, {
      actor: verified, localActor: requireActor(binding.localActor), parsed, plan_id: binding.planId,
      assertSession: binding.assertSession, assertDeviceCurrent: binding.assertDeviceCurrent,
    }));
  }

  private async dispatchLocked(command: UploadDispatchCommand): Promise<CourseUploadDispatch> {
    const { actor, localActor, parsed, plan_id: planId, assertDeviceCurrent, assertSession } = command;
    assertSession?.();
    // 能力门在锁外准备阶段已先执行；这里重新取冻结的 manifest 供出口校验，
    // 注册表不可变，因此两次结果一致，也不改变任何外部调用次数。
    const manifest = this.options.registry.assertCapability(
      this.options.connector.connector_id,
      "course.upload",
    );
    const plan = this.options.deps.store.read((tx) =>
      tx.findCourseUploadPlan(planId),
    );
    if (plan === undefined) {
      throw new AppError("precondition_failed", "上传计划不存在");
    }
    if (plan.revision !== parsed.expected_revision) {
      throw new AppError("revision_conflict", "上传计划已变化，请重新读取");
    }
    const approval = assertCourseUploadApprovalBinding(plan, actor, parsed.file_index);

    const now = this.options.deps.clock.now();
    assertCourseApprovalUnexpired(approval.expires_at, now, "上传");
    // E1-d-28：旧批准缺少 nonce 或 nonce 对象不可用时零远端请求。
    this.options.deps.store.read((tx) =>
      assertIssuedEmbeddedApprovalNonce(tx, approval),
    );

    if (parsed.file_index >= plan.files.length) {
      throw new AppError("precondition_failed", "文件序号超出计划范围");
    }
    const expectedFile = plan.files[parsed.file_index];
    if (expectedFile === undefined) {
      throw new AppError("precondition_failed", "文件序号超出计划范围");
    }

    // 计划自身必须自洽；存储被篡改或迁移错误时不派发。
    if (
      computeCourseSnapshotDigest(
        plan.account_id,
        plan.remote_course_id,
        plan.remote_assignment_id,
        plan.files,
      ) !== plan.snapshot_digest
    ) {
      throw new AppError("precondition_failed", "上传计划文件快照不一致");
    }

    const account = this.options.deps.store.read((tx) =>
      tx.findAccount(plan.account_id),
    );
    if (account === undefined) {
      throw new AppError("precondition_failed", "账户连接不存在");
    }
    if (account.connector_id !== this.options.connector.connector_id) {
      throw new AppError("precondition_failed", "上传计划与连接器不匹配");
    }

    const existing = this.options.deps.store.read((tx) =>
      tx.findCourseUploadDispatchByPlanFile(planId, parsed.file_index),
    );
    if (existing !== undefined) {
      throw new AppError("action_already_dispatched", "该文件已经派发过");
    }

    // E1-d-27：重复派发优先于账户绑定漂移返回，保持既有错误码顺序。
    // 课程计划不保存账户主体快照，因此批准记录与当前账户逐项比较。
    assertCourseApprovalAccountBinding(approval, account);

    // 本地预检先于网络：文件漂移时零远端请求、零派发记录。
    const preflight = this.options.preflight.preflight(localActor, {
      account_id: plan.account_id,
      remote_course_id: plan.remote_course_id,
      remote_assignment_id: plan.remote_assignment_id,
      files: [{ path: parsed.file.path }],
    });
    const currentFile = preflight.files[0];
    if (
      preflight.files.length !== 1 ||
      currentFile === undefined ||
      !sameCourseFile(currentFile, expectedFile)
    ) {
      throw new AppError("precondition_failed", "文件已变化，请重新预检");
    }

    // 这里同时核验账户 active、主体一致；远端作业字段变化会使计划摘要失配。
    const assignment = await this.options.courseRead.readAssignment(localActor, {
      account_id: plan.account_id,
      remote_course_id: plan.remote_course_id,
      remote_assignment_id: plan.remote_assignment_id,
    });
    assertUploadable(assignment, [expectedFile], now);
    const currentPlanDigest = computeCoursePlanDigest(
      plan.account_id,
      plan.remote_course_id,
      plan.remote_assignment_id,
      assignment,
      plan.snapshot_digest,
    );
    if (currentPlanDigest !== plan.plan_digest) {
      throw new AppError("precondition_failed", "作业或文件已变化，请重新预检");
    }

    // 最后一次字节核对；任何漂移都在意图写入前拒绝。
    const content = this.options.payloads.read(
      parsed.file.path,
      expectedFile,
      this.maxFileBytes,
    );

    // 远端读取和文件重读都可能耗时；写意图前重新检查批准期限与作业窗口。
    const intentNow = this.options.deps.clock.now();
    assertCourseApprovalUnexpired(approval.expires_at, intentNow, "上传");
    assertUploadable(assignment, [expectedFile], intentNow);
    // NEXT-02：在远端复核与字节重读之后、写意图之前，用统一目标前置检查
    // 与最终预览复核同一计划；失败时不写意图、不消费批准、不调用连接器。
    this.options.dispatchReadiness?.assertReady(
      actor,
      plan.plan_id,
      plan.plan_digest,
      plan.account_id,
      // AUDIT-53：逐文件台账只判断本次文件，不把其他文件已派发当成整计划已开始。
      parsed.file_index,
    );

    const intent: CourseUploadDispatch = {
      dispatch_id: makeCourseUploadDispatchId(
        this.options.deps.ids.next("upload_dispatch"),
      ),
      revision: 1,
      plan_id: plan.plan_id,
      plan_revision: plan.revision,
      file_index: parsed.file_index,
      file: expectedFile,
      account_id: plan.account_id,
      remote_course_id: plan.remote_course_id,
      remote_assignment_id: plan.remote_assignment_id,
      plan_digest: plan.plan_digest,
      snapshot_digest: plan.snapshot_digest,
      approval_expires_at: approval.expires_at,
      state: "intent_recorded",
      recorded_at: intentNow,
      updated_at: intentNow,
    };
    assertSession?.();
    const recorded = this.options.deps.store.transaction((tx) => {
      assertDeviceCurrent?.(tx);
      // AUDIT-02：远端复核与文件重读期间账户可能被暂停、撤销或改绑。
      // 批准消费与意图写入必须在同一事务内基于当前台账重新确认。
      const currentPlan = tx.findCourseUploadPlan(planId);
      if (currentPlan === undefined) {
        throw new AppError("precondition_failed", "上传计划不存在");
      }
      if (currentPlan.revision !== plan.revision) {
        throw new AppError("revision_conflict", "上传计划已变化，请重新读取");
      }
      const currentApproval = assertCourseUploadApprovalBinding(
        currentPlan,
        actor,
        parsed.file_index,
      );
      assertCourseDispatchAccountCurrent(tx, {
        account_id: currentPlan.account_id,
        connector_id: this.options.connector.connector_id,
        connector_mismatch_message: "上传计划与连接器不匹配",
        approval: currentApproval,
      });
      // E1-d-26：批准与派发意图同事务消费；消费不改变计划 revision，
      // 因此批准仍按“落后一版”绑定当前计划，重复派发由意图唯一键先行拒绝。
      const consumedPlan: CourseUploadPlan = {
        ...currentPlan,
        approval: consumeApprovalOnce(currentApproval, intentNow),
        updated_at: intentNow,
      };
      tx.updateCourseUploadPlan(consumedPlan, currentPlan.revision);
      tx.insertCourseUploadDispatch(intent);
      return tx.findCourseUploadDispatch(
        makeCourseUploadDispatchId(intent.dispatch_id),
      );
    });
    if (recorded === undefined) {
      throw new AppError("internal_error", "上传派发意图未持久化");
    }
    // 意图已提交且与计划快照一致时才允许产生外部副作用。
    assertCourseUploadIntentRecordedBeforeCall(plan, recorded);

    let outcome: CourseUploadOutcome;
    try {
      outcome = await this.options.connector.upload({
        account_id: plan.account_id,
        remote_course_id: plan.remote_course_id,
        remote_assignment_id: plan.remote_assignment_id,
        file: expectedFile,
        content,
        plan_digest: plan.plan_digest,
        snapshot_digest: plan.snapshot_digest,
        allowed_hosts: manifest.allowed_hosts,
      });
    } catch {
      // 调用后抛错无法证明字节未发出；保守记为 unknown，绝不自动重发。
      outcome = {
        kind: "unknown",
        error_code: "interrupted_needs_review",
      };
    }

    const settled = this.settle(recorded, outcome);
    this.options.deps.store.transaction((tx) => {
      tx.updateCourseUploadDispatch(settled, recorded.revision);
    });
    return settled;
  }

  private settle(
    intent: CourseUploadDispatch,
    outcome: CourseUploadOutcome,
  ): CourseUploadDispatch {
    const now = this.options.deps.clock.now();
    const classification = classifyCourseUploadOutcome(outcome);
    return {
      ...intent,
      revision: intent.revision + 1,
      updated_at: now,
      settled_at: now,
      state: classification.state,
      ...(classification.remote_file_id === undefined
        ? {}
        : { remote_file_id: classification.remote_file_id }),
      ...(classification.error_code === undefined
        ? {}
        : { error_code: classification.error_code }),
    };
  }
}
