/**
 * E1-d-18：课程提交/重交结果的纯分类。
 *
 * 提交服务在连接器返回后分两步结算：先判断调用结果是否可进入只读核验，
 * 再用读回的提交号、attempt、提交时间与 workflow_state 确认是否真的成功。
 * 这里只做这两步映射，不读取存储、不调用连接器或课程读端口、不写状态，
 * 也不改变“失败或未知只能新开计划、不在原记录上重发”的既有约束。
 */

import {
  DEFAULT_COURSE_FILE_LIMITS,
  type CourseSubmissionAcknowledgment,
  type CourseSubmissionDispatchState,
  type CourseSubmissionMode,
} from "../contracts/course.js";
import { ERROR_CODES, type ErrorCode } from "../contracts/errors.js";
import { contentDigest } from "./action.js";

const CONTROL_CHARACTER_PATTERN = /[\u0000-\u001f\u007f]/u;

function isSafeRemoteId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length >= 1 &&
    value.length <= 256 &&
    !CONTROL_CHARACTER_PATTERN.test(value)
  );
}

function readErrorCode(value: unknown): ErrorCode {
  return typeof value === "string" &&
    (ERROR_CODES as readonly string[]).includes(value)
    ? (value as ErrorCode)
    : "connector_response_invalid";
}

function attachmentSetDigest(ids: unknown): string | undefined {
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > DEFAULT_COURSE_FILE_LIMITS.max_files ||
    !ids.every(isSafeRemoteId) || new Set(ids).size !== ids.length) return undefined;
  return contentDigest(JSON.stringify([...ids].sort()));
}

/** 连接器结果的运行时形状；字段按不可信输入复核。 */
export interface CourseSubmissionSendOutcome {
  readonly kind: string;
  readonly remote_submission_id?: unknown;
  readonly attempt?: unknown;
  readonly attachment_ids?: unknown;
  readonly error_code?: unknown;
}

export type ClassifiedCourseSubmissionSend =
  | ({ readonly kind: "verify" } & CourseSubmissionAcknowledgment)
  | {
      readonly kind: "settled";
      readonly state: Extract<
        CourseSubmissionDispatchState,
        "failed" | "unknown"
      >;
      readonly error_code: ErrorCode;
    };

export function courseSubmissionNeedsReconcile(state: CourseSubmissionDispatchState): boolean {
  return state === "intent_recorded" || state === "unknown";
}

/**
 * 成功响应只有在提交号为安全短标识且 attempt 为 0–1000 的整数时才进入
 * 只读核验；其余一律按不可信响应记为 unknown。
 */
export function classifyCourseSubmissionSend(
  outcome: CourseSubmissionSendOutcome,
): ClassifiedCourseSubmissionSend {
  if (outcome.kind === "succeeded") {
    const attempt = outcome.attempt;
    const attachmentDigest = attachmentSetDigest(outcome.attachment_ids);
    if (
      !isSafeRemoteId(outcome.remote_submission_id) ||
      typeof attempt !== "number" ||
      !Number.isInteger(attempt) ||
      attempt < 0 ||
      attempt > 1_000 ||
      (outcome.attachment_ids !== undefined && attachmentDigest === undefined)
    ) {
      return {
        kind: "settled",
        state: "unknown",
        error_code: "connector_response_invalid",
      };
    }
    return {
      kind: "verify",
      remote_submission_id: outcome.remote_submission_id,
      attempt,
      ...(attachmentDigest === undefined ? {} : { attachment_set_digest: attachmentDigest }),
    };
  }
  if (outcome.kind === "failed") {
    return {
      kind: "settled",
      state: "failed",
      error_code: readErrorCode(outcome.error_code),
    };
  }
  if (outcome.kind === "unknown") {
    return {
      kind: "settled",
      state: "unknown",
      error_code: readErrorCode(outcome.error_code),
    };
  }
  return {
    kind: "settled",
    state: "unknown",
    error_code: "connector_response_invalid",
  };
}

/** 只读核验所需的提交摘要子集；与 `SubmissionSummary` 结构兼容。 */
export interface CourseSubmissionObservation {
  readonly remote_submission_id: string;
  readonly attempt?: number | undefined;
  readonly submitted_at?: string | undefined;
  readonly workflow_state: string;
  readonly attachment_ids?: readonly string[] | undefined;
}

export interface CourseSubmissionVerificationBinding {
  readonly mode: CourseSubmissionMode;
  /** 重交计划必须显式声明被替代的提交。 */
  readonly supersedes_declared: boolean;
  /** 读回是否证明 attempt 严格增加且提交时间更新；由调用方按同一规则计算。 */
  readonly new_attempt: boolean;
}

export type ClassifiedCourseSubmissionVerification =
  | {
      readonly kind: "succeeded";
      readonly state: "succeeded";
      readonly remote_submission_id: string;
      readonly attempt: number;
      readonly workflow_state: string;
      readonly submitted_at: string;
    }
  | {
      readonly kind: "settled";
      readonly state: "unknown";
      readonly error_code: ErrorCode;
    };

/**
 * 核验规则：
 * - 读回失败 → `verification_unavailable`；
 * - 提交号/attempt 不一致、缺少提交时间或仍未提交 → `verification_mismatch`；
 * - 重交还必须声明覆盖关系并证明这是新的一次提交 → 否则同样 mismatch；
 * - 全部满足才按读回值记为 succeeded，避免把“调用成功”当成“已提交”。
 */
export function classifyCourseSubmissionVerification(
  send: Extract<ClassifiedCourseSubmissionSend, { kind: "verify" }>,
  binding: CourseSubmissionVerificationBinding,
  observation: CourseSubmissionObservation | undefined,
): ClassifiedCourseSubmissionVerification {
  if (observation === undefined) {
    return {
      kind: "settled",
      state: "unknown",
      error_code: "verification_unavailable",
    };
  }
  const submittedAt = observation.submitted_at;
  if (
    observation.remote_submission_id !== send.remote_submission_id ||
    observation.attempt !== send.attempt ||
    submittedAt === undefined ||
    observation.workflow_state === "unsubmitted" ||
    (send.attachment_set_digest !== undefined &&
      attachmentSetDigest(observation.attachment_ids) !== send.attachment_set_digest)
  ) {
    return {
      kind: "settled",
      state: "unknown",
      error_code: "verification_mismatch",
    };
  }
  if (
    binding.mode === "resubmit" &&
    (!binding.supersedes_declared || !binding.new_attempt)
  ) {
    return {
      kind: "settled",
      state: "unknown",
      error_code: "verification_mismatch",
    };
  }
  return {
    kind: "succeeded",
    state: "succeeded",
    remote_submission_id: observation.remote_submission_id,
    attempt: send.attempt,
    workflow_state: observation.workflow_state,
    submitted_at: submittedAt,
  };
}
