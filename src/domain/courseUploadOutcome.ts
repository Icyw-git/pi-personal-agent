/**
 * E1-d-17：课程上传派发结果的纯分类。
 *
 * 连接器返回后，上传服务只按结果结算派发记录。这里把“成功 / 失败 / 未知”
 * 映射为派发状态、稳定错误码与远端文件标识，并复核不可信响应：
 * 成功但缺少合法远端文件标识时按 unknown 处理；错误码不在既有枚举内时
 * 落 `connector_response_invalid`。
 *
 * 只做映射，不读取存储、不调用连接器、不写状态，也不改变
 * “失败或未知不在原记录上自动重发”的既有约束。
 */

import type { CourseUploadDispatchState } from "../contracts/course.js";
import { ERROR_CODES, type ErrorCode } from "../contracts/errors.js";

const CONTROL_CHARACTER_PATTERN = /[\u0000-\u001f\u007f]/u;

/** 连接器结果的运行时形状；字段按不可信输入复核。 */
export interface CourseUploadSendOutcome {
  readonly kind: string;
  readonly remote_file_id?: unknown;
  readonly error_code?: unknown;
}

export interface ClassifiedCourseUploadOutcome {
  readonly state: Extract<
    CourseUploadDispatchState,
    "succeeded" | "failed" | "unknown"
  >;
  readonly error_code?: ErrorCode | undefined;
  readonly remote_file_id?: string | undefined;
}

/** 成功时只接受可安全持久化的短标识，不保存上传 URL 或响应正文。 */
function isSafeRemoteFileId(value: unknown): value is string {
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

export function classifyCourseUploadOutcome(
  outcome: CourseUploadSendOutcome,
): ClassifiedCourseUploadOutcome {
  if (outcome.kind === "succeeded") {
    if (!isSafeRemoteFileId(outcome.remote_file_id)) {
      return {
        state: "unknown",
        error_code: "connector_response_invalid",
      };
    }
    return { state: "succeeded", remote_file_id: outcome.remote_file_id };
  }
  if (outcome.kind === "failed") {
    return { state: "failed", error_code: readErrorCode(outcome.error_code) };
  }
  if (outcome.kind === "unknown") {
    return { state: "unknown", error_code: readErrorCode(outcome.error_code) };
  }
  return { state: "unknown", error_code: "connector_response_invalid" };
}
