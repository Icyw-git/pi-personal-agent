/**
 * 课程平台只读用例。
 *
 * 每个操作在读取前确认：账户存在且为 active、远端身份与账户主体一致。
 * 连接器只返回本人可见的课程、作业与本人提交；用例不下载附件、不提交、
 * 不修改远端状态，也不把课程名或成绩写入日志。
 */

import { AppError } from "../contracts/errors.js";
import { z } from "zod";
import { accountIdSchema, parseInput } from "../contracts/schemas.js";
import { makeCourseSubmissionDispatchId, makeCourseUploadDispatchId, makeSubmissionPlanId } from "../contracts/ids.js";
import { assertAccountUsable } from "../domain/action.js";
import { requireActivePairedDevice } from "../domain/device.js";
import { classifyCourseSubmissionVerification } from "../domain/courseSubmissionOutcome.js";
import { COURSE_READ_MAX_PAGES } from "../ports/courseReadConnector.js";
import type {
  AssignmentDetail,
  AssignmentListResult,
  CourseListResult,
  CourseReadConnector,
  SubmissionSummary,
} from "../ports/courseReadConnector.js";
import { isNewSubmissionAttempt } from "./courseSubmissionBinding.js";
import {
  requireActionActor,
  requireActor,
  runCommandAsync,
  type ApplicationDeps,
} from "./support.js";

const remoteIdSchema = z
  .string()
  .min(1)
  .max(128)
  .refine((value) => !/[\u0000-\u001f\u007f]/u.test(value), "invalid_remote_id");

const maxPages = z.number().int().min(1).max(COURSE_READ_MAX_PAGES).optional();
const readCoursesSchema = z.strictObject({
  account_id: accountIdSchema,
  max_courses: z.number().int().min(1).max(100),
  max_pages: maxPages,
});

const readAssignmentsSchema = z.strictObject({
  account_id: accountIdSchema,
  remote_course_id: remoteIdSchema,
  max_assignments: z.number().int().min(1).max(100),
  max_pages: maxPages,
});

const readSubmissionSchema = z.strictObject({
  account_id: accountIdSchema,
  remote_course_id: remoteIdSchema,
  remote_assignment_id: remoteIdSchema,
});

const readAssignmentSchema = readSubmissionSchema.extend({
  include_instructions: z.boolean().optional(),
});

const verifyUploadSchema = z.strictObject({
  account_id: accountIdSchema,
  dispatch_id: z.string().transform(makeCourseUploadDispatchId),
});

const verifySubmissionFilesSchema = verifyUploadSchema.extend({
  dispatch_id: z.string().transform(makeCourseSubmissionDispatchId),
});

export interface CourseReadServiceOptions {
  readonly deps: ApplicationDeps;
  readonly connector: CourseReadConnector;
}

export class CourseReadService {
  constructor(private readonly options: CourseReadServiceOptions) {}

  async listCourses(actor: unknown, input: unknown, signal?: AbortSignal): Promise<CourseListResult> {
    this.requireReadActor(actor);
    const parsed = parseInput(readCoursesSchema, input);
    return runCommandAsync(this.options.deps, "listCourses", async () => {
      signal?.throwIfAborted();
      await this.verifySubject(parsed.account_id);
      return this.options.connector.listCourses({
        max_courses: parsed.max_courses,
        max_pages: parsed.max_pages,
      }, signal);
    });
  }

  async listAssignments(
    actor: unknown,
    input: unknown,
    signal?: AbortSignal,
  ): Promise<AssignmentListResult> {
    this.requireReadActor(actor);
    const parsed = parseInput(readAssignmentsSchema, input);
    return runCommandAsync(this.options.deps, "listAssignments", async () => {
      signal?.throwIfAborted();
      await this.verifySubject(parsed.account_id);
      return this.options.connector.listAssignments({
        remote_course_id: parsed.remote_course_id,
        max_assignments: parsed.max_assignments,
        max_pages: parsed.max_pages,
      }, signal);
    });
  }

  async readSubmission(
    actor: unknown,
    input: unknown,
  ): Promise<SubmissionSummary> {
    this.requireReadActor(actor);
    return this.readSubmissionChecked(input);
  }

  async readAssignment(
    actor: unknown,
    input: unknown,
    signal?: AbortSignal,
  ): Promise<AssignmentDetail> {
    this.requireReadActor(actor);
    return this.readAssignmentChecked(input, signal);
  }

  /** Read only the file named by an existing completed upload in this account. */
  async verifyUploadedFile(actor: unknown, input: unknown) {
    requireActor(actor);
    const { account_id, dispatch_id } = parseInput(verifyUploadSchema, input);
    const dispatch = this.options.deps.store.read((tx) => tx.findCourseUploadDispatch(dispatch_id));
    if (dispatch === undefined || dispatch.account_id !== account_id ||
      dispatch.state !== "succeeded" || dispatch.remote_file_id === undefined) {
      throw new AppError("precondition_failed", "未找到该账户下已成功上传的文件");
    }
    const connector = this.options.connector;
    if (connector.readUploadedFileDigest === undefined) throw new AppError("connector_unavailable");

    const target = {
      account_id,
      remote_course_id: dispatch.remote_course_id,
      remote_assignment_id: dispatch.remote_assignment_id,
    };
    await this.readAssignmentChecked(target);
    const evidence = await connector.readUploadedFileDigest({
      remote_file_id: dispatch.remote_file_id,
      expected_byte_lengths: [dispatch.file.byte_length],
    });
    if (evidence.remote_file_id !== dispatch.remote_file_id ||
      evidence.byte_length !== dispatch.file.byte_length || evidence.digest_sha256 !== dispatch.file.digest_sha256) {
      throw new AppError("verification_mismatch", "远端文件与上传时的本地文件快照不一致");
    }
    return {
      dispatch_id, ...target, ...evidence,
      remote_write: false as const,
      verification: "verified" as const,
    };
  }

  /** Confirm the contents of an independently verified submission without changing its receipt. */
  async verifySubmittedFiles(actor: unknown, input: unknown) {
    requireActor(actor);
    const { account_id, dispatch_id } = parseInput(verifySubmissionFilesSchema, input);
    const { dispatch, acknowledgment } = this.options.deps.store.read((tx) => {
      const dispatch = tx.findCourseSubmissionDispatch(dispatch_id);
      const acknowledgment = tx.findCourseSubmissionAcknowledgment(dispatch_id);
      if (dispatch?.state !== "succeeded" || dispatch.account_id !== account_id ||
        acknowledgment?.attachment_set_digest === undefined ||
        acknowledgment.remote_submission_id !== dispatch.remote_submission_id || acknowledgment.attempt !== dispatch.attempt) {
        throw new AppError("precondition_failed", "未找到带附件证据的已核验提交");
      }
      const plan = tx.findCourseSubmissionPlan(makeSubmissionPlanId(dispatch.plan_id));
      const approvedSubject = plan?.approval?.account_subject_ref;
      const account = tx.findAccount(account_id);
      if (account === undefined || approvedSubject === undefined) {
        throw new AppError("precondition_failed", "无法确认原提交的账户主体");
      }
      assertAccountUsable(account, approvedSubject, account.consent_version);
      return { dispatch, acknowledgment };
    });
    const connector = this.options.connector;
    if (connector.readUploadedFileDigest === undefined) throw new AppError("connector_unavailable");

    const target = {
      account_id,
      remote_course_id: dispatch.remote_course_id,
      remote_assignment_id: dispatch.remote_assignment_id,
    };
    const current = await this.readSubmissionChecked(target);
    const prior = dispatch.supersedes;
    const verification = classifyCourseSubmissionVerification(
      { kind: "verify", ...acknowledgment },
      { mode: dispatch.mode, supersedes_declared: prior !== undefined, new_attempt: prior !== undefined && isNewSubmissionAttempt(current, prior) },
      current,
    );
    if (verification.kind !== "succeeded" ||
      Date.parse(verification.submitted_at) !== Date.parse(dispatch.submitted_at ?? "") ||
      current.attachment_ids === undefined || current.attachment_ids.length !== dispatch.files.length) {
      throw new AppError("verification_mismatch", "当前提交与原回执不一致");
    }

    const unmatched = dispatch.files.map(({ file }) => file);
    for (const id of current.attachment_ids) {
      const evidence = await connector.readUploadedFileDigest({
        remote_file_id: id,
        expected_byte_lengths: unmatched.map(({ byte_length }) => byte_length),
      });
      const match = unmatched.findIndex(({ byte_length, digest_sha256 }) =>
        byte_length === evidence.byte_length && digest_sha256 === evidence.digest_sha256
      );
      if (evidence.remote_file_id !== id || match === -1) {
        throw new AppError("verification_mismatch", "提交附件与批准的文件快照不一致");
      }
      unmatched.splice(match, 1);
    }
    return {
      dispatch_id, ...target,
      remote_submission_id: acknowledgment.remote_submission_id, attempt: acknowledgment.attempt,
      file_count: dispatch.files.length, remote_write: false as const, verification: "verified" as const,
    };
  }

  /**
   * NEXT-03：课程提交批准/派发的远端复核允许已配对设备。
   *
   * 台账继续通过独立接缝复核原目标，并使用其自身的设备批准。
   */
  async readSubmissionForAction(
    actor: unknown,
    input: unknown,
  ): Promise<SubmissionSummary> {
    requireActionActor(actor);
    return this.readSubmissionChecked(input);
  }

  /** 与 `readSubmissionForAction` 同一接缝，供提交计划与派发复核作业。 */
  async readAssignmentForAction(
    actor: unknown,
    input: unknown,
  ): Promise<AssignmentDetail> {
    requireActionActor(actor);
    return this.readAssignmentChecked(input);
  }

  private readSubmissionChecked(input: unknown): Promise<SubmissionSummary> {
    const parsed = parseInput(readSubmissionSchema, input);
    return runCommandAsync(this.options.deps, "readSubmission", async () => {
      await this.verifySubject(parsed.account_id);
      const summary = await this.options.connector.readSubmission({
        remote_course_id: parsed.remote_course_id,
        remote_assignment_id: parsed.remote_assignment_id,
      });
      // AUDIT-54：连接器结果只是数据；返回对象的课程/作业身份必须与请求一致，
      // 不能用另一作业的状态证明本次作业。
      if (
        summary.remote_course_id !== parsed.remote_course_id ||
        summary.remote_assignment_id !== parsed.remote_assignment_id
      ) {
        throw new AppError(
          "connector_response_invalid",
          "课程读回对象与请求不一致",
        );
      }
      return summary;
    });
  }

  private readAssignmentChecked(input: unknown, signal?: AbortSignal): Promise<AssignmentDetail> {
    const parsed = parseInput(readAssignmentSchema, input);
    return runCommandAsync(this.options.deps, "readAssignment", async () => {
      signal?.throwIfAborted();
      await this.verifySubject(parsed.account_id);
      const detail = await this.options.connector.readAssignment({
        remote_course_id: parsed.remote_course_id,
        remote_assignment_id: parsed.remote_assignment_id,
        ...(parsed.include_instructions ? { include_instructions: true } : {}),
      }, signal);
      // AUDIT-54：作业详情的身份同样必须匹配请求。
      if (
        detail.remote_course_id !== parsed.remote_course_id ||
        detail.remote_assignment_id !== parsed.remote_assignment_id
      ) {
        throw new AppError(
          "connector_response_invalid",
          "课程读回对象与请求不一致",
        );
      }
      return detail;
    });
  }

  assertConnectorBinding(connectorId: string): void {
    if (this.options.connector.connector_id !== connectorId) throw new AppError("connector_unavailable");
  }

  private requireReadActor(input: unknown): void {
    const actor = requireActionActor(input);
    if (actor.surface === "paired_device") {
      this.options.deps.store.read((tx) => requireActivePairedDevice(tx.findDevice(actor.device_id)));
    }
  }

  /** 账户主体只保存在私密对象中；远端身份不一致时整批拒绝。 */
  private async verifySubject(accountId: string): Promise<void> {
    const { account, subject } = this.options.deps.store.read((tx) => {
      const account = tx.findAccount(accountId);
      if (account === undefined) {
        throw new AppError("precondition_failed", "账户连接不存在");
      }
      return {
        account,
        subject: tx.getObject(account.subject_ref).content,
      };
    });
    if (account.state !== "active") {
      if (account.state === "revoked") {
        throw new AppError("account_revoked");
      }
      if (account.state === "expired") {
        throw new AppError("account_expired");
      }
      throw new AppError("account_paused");
    }
    if (account.service !== "course") {
      throw new AppError("precondition_failed", "账户不是课程账户");
    }
    this.assertConnectorBinding(account.connector_id);
    const remote = await this.options.connector.readSubject();
    if (remote.remote_user_id !== subject) {
      throw new AppError("account_subject_mismatch");
    }
  }
}
