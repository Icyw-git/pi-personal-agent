/**
 * 课程文件上传连接器端口。
 *
 * 端口只描述一次单文件上传；调用方已在调用前持久化派发意图。实现必须：
 * - 只向 manifest 声明的精确主机发起请求；响应给出的上传 URL 主机不在
 *   白名单时立即拒绝，绝不把令牌或文件字节发往未声明主机；
 * - 不对上传请求自动重试或换通道；没有幂等键，重复 POST 可能产生重复文件；
 * - 只有明确证明字节尚未发出时才返回 `failed`；超时、连接中断、回执丢失
 *   或响应结构异常一律返回 `unknown`，由用户核对，不自动重发；
 * - 不把上传 URL、签名参数、响应正文、文件字节或文件摘要写入日志/存储。
 */

import type { CourseFileSnapshot } from "../contracts/course.js";
import type { ErrorCode } from "../contracts/errors.js";

export interface CourseUploadRequest {
  readonly account_id: string;
  readonly remote_course_id: string;
  readonly remote_assignment_id: string;
  readonly file: CourseFileSnapshot;
  readonly content: Uint8Array;
  readonly plan_digest: string;
  readonly snapshot_digest: string;
  /** 宿主 manifest 的精确主机白名单，供适配器校验响应提供的上传 URL。 */
  readonly allowed_hosts: readonly string[];
}

export type CourseUploadOutcome =
  | { readonly kind: "succeeded"; readonly remote_file_id: string }
  | { readonly kind: "failed"; readonly error_code: ErrorCode }
  | { readonly kind: "unknown"; readonly error_code: ErrorCode };

export interface CourseUploadConnector {
  readonly connector_id: string;
  upload(request: CourseUploadRequest): Promise<CourseUploadOutcome>;
}
