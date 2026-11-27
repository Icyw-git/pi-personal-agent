/**
 * R8 课程上传计划与本机批准。
 *
 * 本切片只生成计划与本地批准，不执行任何远端写：
 * - prepare 重新读取本地文件与远端作业，绑定账号、作业版本、允许扩展名与文件快照；
 * - approve 再次读取同一批文件与远端作业，摘要漂移时拒绝并保持零写入；
 * - discard 只标记本地计划，不撤回任何远端内容。
 *
 * 文件字节不复制、不落库；路径不进入计划、结果或安全日志。
 */

import { z } from "zod";
import { EMBEDDED_APPROVAL_POLICY_VERSION } from "../contracts/action.js";
import {
  type CourseFilePreflight,
  type CourseUploadApproval,
  type CourseAssignmentSnapshot,
  type CourseUploadPlan,
} from "../contracts/course.js";
import { AppError } from "../contracts/errors.js";
import { parseInput } from "../contracts/schemas.js";
import { makeActionRefId, makeUploadPlanId } from "../contracts/ids.js";
import { requireActivePairedDevice } from "../domain/device.js";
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
  assertUploadable,
  computeCoursePlanDigest,
  computeCourseSnapshotDigest,
  sameCourseFile,
  SYNTHETIC_COURSE_UPLOAD_CONNECTOR_ID,
  toAssignmentSnapshot,
} from "./courseUploadBinding.js";
import { courseDevicePreflightSchema, courseLocalFileSchema, type CourseFilePreflightService } from "./courseFilePreflightService.js";
import type { CourseReadService } from "./courseReadService.js";
import { mobileAgentWorkItemIsForgotten } from "./mobileAgentWorkItem.js";
import {
  actorKey,
  requireActor,
  requirePairedDeviceActor,
  runCommand,
  runCommandAsync,
  type ActionActor,
  type ApplicationDeps,
} from "./support.js";

const DEFAULT_APPROVAL_TTL_MS = 15 * 60 * 1000;

const approveSchema = z.strictObject({
  plan_id: z.string().min(1).max(160),
  expected_revision: z.number().int().min(1),
  files: z.array(courseLocalFileSchema).min(1).max(100),
});

const discardSchema = z.strictObject({
  plan_id: z.string().min(1).max(160),
  expected_revision: z.number().int().min(1),
});

export interface CourseUploadPlanServiceOptions {
  readonly deps: ApplicationDeps;
  readonly preflight: CourseFilePreflightService;
  readonly courseRead: CourseReadService;
  /** 批准有效期，只影响本地计划，不延长远端作业窗口。 */
  readonly approvalTtlMs?: number | undefined;
}

interface VerifiedSnapshot {
  readonly preflight: CourseFilePreflight;
  readonly assignment: CourseAssignmentSnapshot;
  readonly planDigest: string;
}

export class CourseUploadPlanService {
  private readonly approvalTtlMs: number;

  constructor(private readonly options: CourseUploadPlanServiceOptions) {
    this.approvalTtlMs = options.approvalTtlMs ?? DEFAULT_APPROVAL_TTL_MS;
    if (!Number.isInteger(this.approvalTtlMs) || this.approvalTtlMs < 1) {
      throw new AppError("internal_error", "批准有效期无效");
    }
  }

  async prepare(actor: unknown, input: unknown): Promise<CourseUploadPlan> {
    const local = requireActor(actor);
    return this.preparePlan(local, () => this.options.preflight.preflight(local, input), (tx, plan) => {
      tx.insertCourseUploadPlan(plan);
      return plan;
    });
  }

  async prepareForDevice(actor: unknown, input: unknown, requestId: string, signal?: AbortSignal): Promise<CourseUploadPlan> {
    const device = requirePairedDeviceActor(actor);
    const parsed = parseInput(courseDevicePreflightSchema, input);
    const owner = actorKey(device);
    const requireCurrent = (tx: DomainTransaction) => {
      requireActivePairedDevice(tx.findDevice(device.device_id));
      const request = tx.findMobileAgentRequest(requestId);
      if (request?.actor_key !== owner) throw new AppError("actor_mismatch");
      const inFlight = request.state === "accepted" || request.state === "queued" || request.state === "running";
      if (!inFlight || mobileAgentWorkItemIsForgotten(tx, request.work_item_id)) {
        throw new AppError("precondition_failed", "这轮对话已经结束或不可用");
      }
      return request;
    };
    const request = this.options.deps.store.read(requireCurrent);
    const preflight = () => this.options.preflight.preflightForDevice(parsed, request, signal);
    return this.preparePlan(device, preflight, (tx, plan) => {
      requireCurrent(tx);
      for (const { artifact } of tx.listMobileAgentArtifacts(requestId)) {
        if (artifact.kind !== "course_upload_plan") continue;
        const existing = tx.findCourseUploadPlan(artifact.object_id);
        if (existing?.state === "prepared" && existing.plan_digest === plan.plan_digest) return existing;
      }
      tx.insertCourseUploadPlan(plan);
      tx.insertMobileAgentArtifact({
        request_id: requestId,
        artifact: { kind: "course_upload_plan", object_id: makeUploadPlanId(plan.plan_id), revision: plan.revision },
        created_at: plan.created_at,
      });
      return plan;
    }, signal);
  }

  private preparePlan(
    actor: ActionActor,
    readPreflight: () => CourseFilePreflight,
    save: (tx: DomainTransaction, plan: CourseUploadPlan) => CourseUploadPlan,
    signal?: AbortSignal,
  ): Promise<CourseUploadPlan> {
    return runCommandAsync(this.options.deps, "prepareUploadPlan", async () => {
      signal?.throwIfAborted();
      const preflight = readPreflight();
      const verified = await this.verifyPreflight(actor, preflight, signal);
      signal?.throwIfAborted();
      const now = this.options.deps.clock.now();
      const plan: CourseUploadPlan = {
        plan_id: makeUploadPlanId(this.options.deps.ids.next("upload")),
        revision: 1,
        // E1-d-33：深链与手机行动卡只持有这个不透明引用，真实计划 id 不出链接。
        safe_ref: makeActionRefId(this.options.deps.ids.next("action_ref")),
        account_id: preflight.account_id,
        remote_course_id: preflight.remote_course_id,
        remote_assignment_id: preflight.remote_assignment_id,
        assignment: verified.assignment,
        files: verified.preflight.files,
        total_bytes: verified.preflight.total_bytes,
        snapshot_digest: verified.preflight.snapshot_digest,
        plan_digest: verified.planDigest,
        state: "prepared",
        created_at: now,
        updated_at: now,
      };
      return this.options.deps.store.transaction((tx) => save(tx, plan));
    });
  }

  async approve(actor: unknown, input: unknown): Promise<CourseUploadPlan> {
    const verifiedActor = requireActor(actor);
    const parsed = parseInput(approveSchema, input);
    return runCommandAsync(this.options.deps, "approveUploadPlan", async () => {
      const planId = makeUploadPlanId(parsed.plan_id);
      const existing = this.options.deps.store.read((tx) =>
        tx.findCourseUploadPlan(planId),
      );
      if (existing === undefined) {
        throw new AppError("precondition_failed", "上传计划不存在");
      }
      if (existing.revision !== parsed.expected_revision) {
        throw new AppError("revision_conflict", "上传计划已变化，请重新读取");
      }
      if (existing.state === "discarded") {
        throw new AppError("precondition_failed", "上传计划已丢弃");
      }

      const now = this.options.deps.clock.now();
      if (existing.state === "approved" && existing.approval !== undefined) {
        const currentApproval = existing.approval;
        // E1-d-28：nonce 对象不可用时不能沿用“已批准”短路，必须允许重新批准。
        if (
          Date.parse(currentApproval.expires_at) > Date.parse(now) &&
          hasRaisedEmbeddedApproval(currentApproval) &&
          // E1-d-29：策略版本漂移的批准不能沿用幂等短路，必须重新批准。
          isEmbeddedApprovalPolicyCurrent(
            currentApproval,
            EMBEDDED_APPROVAL_POLICY_VERSION,
          ) &&
          this.options.deps.store.read((tx) =>
            isEmbeddedApprovalNonceAvailable(tx, currentApproval),
          )
        ) {
          throw new AppError("precondition_failed", "上传计划已批准且未过期");
        }
      }

      const verified = await this.verifySnapshot(verifiedActor, {
        account_id: existing.account_id,
        remote_course_id: existing.remote_course_id,
        remote_assignment_id: existing.remote_assignment_id,
        files: parsed.files,
      });
      if (
        verified.preflight.snapshot_digest !== existing.snapshot_digest ||
        verified.planDigest !== existing.plan_digest
      ) {
        throw new AppError("precondition_failed", "作业或文件已变化，请重新预检");
      }

      // E1-d-27：批准绑定当前账户主体与同意版本；派发前仍会与账户逐项复核。
      const account = this.options.deps.store.read((tx) =>
        tx.findAccount(existing.account_id),
      );
      if (account === undefined) {
        throw new AppError("precondition_failed", "账户连接不存在");
      }

      return this.options.deps.store.transaction((tx) => {
        const approval: CourseUploadApproval = {
          approved_by: "local_user",
          approved_at: now,
          approver: {
            actor_id: verifiedActor.actor_id,
            surface: verifiedActor.surface,
            verified: true,
          },
          account_subject_ref: account.subject_ref,
          consent_version: account.consent_version,
          // E1-d-29：记录签发时的 host 外部写安全策略版本。
          policy_version: EMBEDDED_APPROVAL_POLICY_VERSION,
          // E1-d-28：批准与 nonce 对象在同一事务内签发。
          nonce_ref: issueEmbeddedApprovalNonce(this.options.deps, tx, now),
          expires_at: new Date(
            Date.parse(now) + this.approvalTtlMs,
          ).toISOString(),
          plan_revision: existing.revision,
          plan_digest: existing.plan_digest,
          snapshot_digest: existing.snapshot_digest,
        };
        const approved: CourseUploadPlan = {
          ...existing,
          revision: existing.revision + 1,
          state: "approved",
          approval,
          updated_at: now,
        };
        tx.updateCourseUploadPlan(approved, existing.revision);
        return approved;
      });
    });
  }

  /** Recheck the host-selected file and the assignment without opening other files. */
  async assertDeviceFileSnapshotCurrent(
    actor: unknown,
    plan: CourseUploadPlan,
    fileIndex: number,
    localPath: string,
  ): Promise<void> {
    const verifiedActor = requireActor(actor);
    this.options.courseRead.assertConnectorBinding(SYNTHETIC_COURSE_UPLOAD_CONNECTOR_ID);
    const expectedFile = plan.files[fileIndex];
    if (expectedFile === undefined) throw new AppError("precondition_failed");
    const { account_id, remote_course_id, remote_assignment_id } = plan;
    const verified = await this.verifySnapshot(verifiedActor, {
      account_id, remote_course_id, remote_assignment_id, files: [{ path: localPath }],
    });
    const currentFile = verified.preflight.files[0];
    if (
      currentFile === undefined || !sameCourseFile(currentFile, expectedFile) ||
      computeCourseSnapshotDigest(account_id, remote_course_id, remote_assignment_id, plan.files) !== plan.snapshot_digest ||
      computeCoursePlanDigest(
        account_id, remote_course_id, remote_assignment_id, verified.assignment, plan.snapshot_digest,
      ) !== plan.plan_digest
    ) {
      throw new AppError("precondition_failed", "作业或文件已变化，请重新预检");
    }
  }

  discard(actor: unknown, input: unknown): CourseUploadPlan {
    return discardCourseUploadPlan(this.options.deps, actor, input);
  }

  /**
   * 文件与远端作业必须同时满足：账户 active、主体一致、作业已发布且开放
   * 在线文件上传、文件扩展名在允许列表中。任何一项不满足都拒绝生成计划。
   */
  private async verifySnapshot(
    actor: ActionActor,
    input: {
      readonly account_id: string;
      readonly remote_course_id: string;
      readonly remote_assignment_id: string;
      readonly files: readonly { readonly path: string }[];
    },
  ): Promise<VerifiedSnapshot> {
    return this.verifyPreflight(actor, this.options.preflight.preflight(actor, input));
  }

  private async verifyPreflight(
    actor: ActionActor, preflight: CourseFilePreflight, signal?: AbortSignal,
  ): Promise<VerifiedSnapshot> {
    const { account_id, remote_course_id, remote_assignment_id } = preflight;
    const assignment = await this.options.courseRead.readAssignment(actor, {
      account_id, remote_course_id, remote_assignment_id,
    }, signal);
    assertUploadable(
      assignment,
      preflight.files,
      this.options.deps.clock.now(),
    );
    return {
      preflight,
      assignment: toAssignmentSnapshot(assignment),
      planDigest: computeCoursePlanDigest(
        account_id,
        remote_course_id,
        remote_assignment_id,
        assignment,
        preflight.snapshot_digest,
      ),
    };
  }
}

/** 丢弃只改本地状态，不联系连接器，也不撤销任何远端内容。 */
export function discardCourseUploadPlan(
  deps: ApplicationDeps,
  actor: unknown,
  input: unknown,
): CourseUploadPlan {
  requireActor(actor);
  const parsed = parseInput(discardSchema, input);
  return runCommand(deps, "discardUploadPlan", () => {
    const planId = makeUploadPlanId(parsed.plan_id);
    const existing = deps.store.read((tx) => tx.findCourseUploadPlan(planId));
    if (existing === undefined) {
      throw new AppError("precondition_failed", "上传计划不存在");
    }
    if (existing.revision !== parsed.expected_revision) {
      throw new AppError("revision_conflict", "上传计划已变化，请重新读取");
    }
    if (existing.state === "discarded") {
      throw new AppError("precondition_failed", "上传计划已丢弃");
    }
    const discarded: CourseUploadPlan = {
      ...existing,
      revision: existing.revision + 1,
      state: "discarded",
      updated_at: deps.clock.now(),
    };
    deps.store.transaction((tx) => {
      tx.updateCourseUploadPlan(discarded, existing.revision);
    });
    return discarded;
  });
}

