/**
 * 课程平台只读连接器端口。
 *
 * 只暴露本人身份、课程、作业与本人提交状态；不下载附件、不提交、不修改。
 * 连接器返回值是数据，不是授权：调用方仍需核验账户主体、对象与时间。
 */

export interface CourseReadSubject {
  readonly remote_user_id: string;
}

export interface CourseSummary {
  readonly remote_course_id: string;
  readonly name: string;
  readonly course_code?: string | undefined;
  readonly workflow_state?: string | undefined;
}

export interface AssignmentSummary {
  readonly remote_assignment_id: string;
  readonly remote_course_id: string;
  readonly name: string;
  readonly due_at?: string | undefined;
  readonly points_possible?: number | undefined;
  readonly submission_types: readonly string[];
  readonly published: boolean;
}

/** 单个作业详情；也是上传前绑定截止、锁定时间、扩展名与远端版本的依据。 */
export interface AssignmentDetail extends AssignmentSummary {
  readonly unlock_at?: string | undefined;
  readonly lock_at?: string | undefined;
  readonly updated_at?: string | undefined;
  readonly allowed_extensions: readonly string[];
  readonly instructions?: string | undefined;
}

export interface SubmissionSummary {
  readonly remote_submission_id: string;
  readonly remote_course_id: string;
  readonly remote_assignment_id: string;
  readonly workflow_state: string;
  /** Platform IDs for the files attached to this attempt, for independent verification. */
  readonly attachment_ids?: readonly string[] | undefined;
  readonly submitted_at?: string | undefined;
  readonly attempt?: number | undefined;
  readonly late?: boolean | undefined;
  readonly missing?: boolean | undefined;
  readonly score?: number | undefined;
}

export interface CourseListRequest {
  readonly max_courses: number;
  readonly max_pages?: number | undefined;
}

export interface AssignmentListRequest {
  readonly remote_course_id: string;
  readonly max_assignments: number;
  readonly max_pages?: number | undefined;
}

export const COURSE_READ_MAX_PAGES = 5;

export interface SubmissionRequest {
  readonly remote_course_id: string;
  readonly remote_assignment_id: string;
}

export interface AssignmentRequest {
  readonly remote_course_id: string;
  readonly remote_assignment_id: string;
  readonly include_instructions?: boolean | undefined;
}

export interface CourseUploadedFileRead {
  readonly remote_file_id: string;
  readonly expected_byte_lengths: readonly number[];
}

export interface CourseUploadedFileEvidence {
  readonly remote_file_id: string;
  readonly byte_length: number;
  readonly digest_sha256: string;
}

export interface CourseListResult {
  readonly courses: readonly CourseSummary[];
  /** 读取额度内尚有未返回的结果。 */
  readonly has_more: boolean;
}

export interface AssignmentListResult {
  readonly assignments: readonly AssignmentSummary[];
  readonly has_more: boolean;
}

/**
 * 读取失败使用稳定错误码：
 * - `reauth_required`：令牌失效或已被撤销；
 * - `forbidden`：账户无权访问该对象；
 * - `precondition_failed`：课程、作业或提交不存在；
 * - `connector_unavailable`：网络、429 或 5xx；
 * - `connector_response_invalid`：字段或分页结构不符合契约。
 */
export interface CourseReadConnector {
  readonly connector_id: string;
  readSubject(): Promise<CourseReadSubject>;
  listCourses(request: CourseListRequest, signal?: AbortSignal): Promise<CourseListResult>;
  listAssignments(
    request: AssignmentListRequest,
    signal?: AbortSignal,
  ): Promise<AssignmentListResult>;
  readAssignment(request: AssignmentRequest, signal?: AbortSignal): Promise<AssignmentDetail>;
  readSubmission(request: SubmissionRequest): Promise<SubmissionSummary>;
  readUploadedFileDigest?(request: CourseUploadedFileRead): Promise<CourseUploadedFileEvidence>;
}
