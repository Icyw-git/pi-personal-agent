/**
 * 课程上传绑定的纯辅助函数。
 *
 * 预检、上传计划、批准与派发必须共用同一套快照/计划摘要口径；
 * 本模块不读取文件、不访问网络、不写存储，只做规范化和校验。
 */

import type {
  CourseAssignmentSnapshot,
  CourseFileSnapshot,
} from "../contracts/course.js";
import { AppError } from "../contracts/errors.js";
import type { AssignmentDetail } from "../ports/courseReadConnector.js";
import { digestParts } from "./support.js";

/** L0 opt-in connector id; real course connectors are excluded from the device slice. */
export const SYNTHETIC_COURSE_UPLOAD_CONNECTOR_ID = "fake-course";

export function sameCourseFile(left: CourseFileSnapshot, right: CourseFileSnapshot): boolean {
  return left.name === right.name &&
    left.byte_length === right.byte_length &&
    left.digest_sha256 === right.digest_sha256;
}

/** 绑定账户、课程、作业与有序文件快照；路径不参与摘要。 */
export function computeCourseSnapshotDigest(
  accountId: string,
  courseId: string,
  assignmentId: string,
  files: readonly CourseFileSnapshot[],
): string {
  return digestParts([
    accountId,
    courseId,
    assignmentId,
    ...files.map((file) =>
      JSON.stringify([file.name, file.byte_length, file.digest_sha256]),
    ),
  ]);
}

/** 开放窗口与文件类型检查只需要这些字段；远端详情与本地快照都满足。 */
export interface UploadableAssignment {
  readonly published: boolean;
  readonly submission_types: readonly string[];
  readonly unlock_at?: string | undefined;
  readonly lock_at?: string | undefined;
  readonly allowed_extensions: readonly string[];
}

/**
 * 只允许已发布、接受在线文件上传、当前处于开放窗口且扩展名被允许的作业。
 * 传入的文件集由调用方选择：计划阶段是整批文件，派发阶段是单个文件。
 */
export function assertUploadable(
  assignment: UploadableAssignment,
  files: readonly CourseFileSnapshot[],
  now: string,
): void {
  if (!assignment.published) {
    throw new AppError("precondition_failed", "作业未发布");
  }
  if (!assignment.submission_types.includes("online_upload")) {
    throw new AppError("precondition_failed", "作业不接受文件上传");
  }

  const current = Date.parse(now);
  if (assignment.unlock_at !== undefined) {
    const unlock = Date.parse(assignment.unlock_at);
    if (Number.isNaN(unlock)) {
      throw new AppError("precondition_failed", "作业开放时间无法解析");
    }
    if (unlock > current) {
      throw new AppError("precondition_failed", "作业尚未开放");
    }
  }
  if (assignment.lock_at !== undefined) {
    const lock = Date.parse(assignment.lock_at);
    if (Number.isNaN(lock)) {
      throw new AppError("precondition_failed", "作业截止时间无法解析");
    }
    if (lock <= current) {
      throw new AppError("precondition_failed", "作业已截止");
    }
  }

  const allowed = new Set(
    assignment.allowed_extensions.map((value) => value.toLowerCase()),
  );
  if (allowed.size > 0) {
    for (const file of files) {
      const extension = fileExtension(file.name);
      if (extension === undefined || !allowed.has(extension)) {
        throw new AppError("precondition_failed", "文件类型不在作业允许范围内");
      }
    }
  }
}

/** 只取最后一个点后的扩展名，统一小写；无扩展名返回 undefined。 */
function fileExtension(name: string): string | undefined {
  const index = name.lastIndexOf(".");
  if (index <= 0 || index === name.length - 1) {
    return undefined;
  }
  return name.slice(index + 1).toLowerCase();
}

export function toAssignmentSnapshot(
  assignment: AssignmentDetail,
): CourseAssignmentSnapshot {
  return {
    name: assignment.name,
    ...(assignment.due_at === undefined ? {} : { due_at: assignment.due_at }),
    ...(assignment.unlock_at === undefined
      ? {}
      : { unlock_at: assignment.unlock_at }),
    ...(assignment.lock_at === undefined
      ? {}
      : { lock_at: assignment.lock_at }),
    ...(assignment.updated_at === undefined
      ? {}
      : { updated_at: assignment.updated_at }),
    submission_types: assignment.submission_types,
    allowed_extensions: assignment.allowed_extensions,
    published: assignment.published,
  };
}

/** 摘要覆盖账号、课程、作业和会影响上传的远端字段与文件快照。 */
export function computeCoursePlanDigest(
  accountId: string,
  courseId: string,
  assignmentId: string,
  assignment: CourseAssignmentSnapshot,
  snapshotDigest: string,
): string {
  return digestParts([
    "course.upload.v1",
    accountId,
    courseId,
    assignmentId,
    assignment.name,
    assignment.updated_at ?? "",
    assignment.unlock_at ?? "",
    assignment.lock_at ?? "",
    assignment.due_at ?? "",
    JSON.stringify(assignment.submission_types),
    JSON.stringify(assignment.allowed_extensions),
    assignment.published ? "published" : "unpublished",
    snapshotDigest,
  ]);
}
