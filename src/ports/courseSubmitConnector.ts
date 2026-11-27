/**
 * 课程提交写连接器端口（当前仅离线合成使用）。
 *
 * 约束：
 * - 一次调用只提交一个已批准计划；请求只含已成功上传的远端文件引用，
 *   不含本地路径、文件字节、Cookie 或令牌；
 * - 调用方必须先持久化派发意图；本端口不重试、不换主机、不自动跟随重定向；
 * - `failed` 只用于已证明请求未发出的情形；超时、断连或响应无法确认时返回
 *   `unknown`，由只读核验判断，不得自动重发；
 * - 成功返回的提交号/attempt 仍需调用方只读核验后才能记为成功。
 */

import type {
  CourseSubmissionBaseline,
  CourseSubmissionFile,
  CourseSubmissionMode,
} from "../contracts/course.js";
import type { ErrorCode } from "../contracts/errors.js";

export interface CourseSubmitRequest {
  /** 首次提交与重交必须由实现分别处理；重交不得退化为普通提交。 */
  readonly mode: CourseSubmissionMode;
  readonly account_id: string;
  readonly remote_course_id: string;
  readonly remote_assignment_id: string;
  /** 仅重交请求存在：明确要被替代的远端提交。 */
  readonly supersedes?: CourseSubmissionBaseline | undefined;
  readonly files: readonly CourseSubmissionFile[];
  readonly plan_digest: string;
  readonly allowed_hosts: readonly string[];
}

export type CourseSubmitOutcome =
  | {
      readonly kind: "succeeded";
      readonly remote_submission_id: string;
      readonly attempt: number;
      readonly attachment_ids?: readonly string[] | undefined;
    }
  | { readonly kind: "failed"; readonly error_code: ErrorCode }
  | { readonly kind: "unknown"; readonly error_code: ErrorCode };

export interface CourseSubmitConnector {
  readonly connector_id: string;
  submit(request: CourseSubmitRequest): Promise<CourseSubmitOutcome>;
}
