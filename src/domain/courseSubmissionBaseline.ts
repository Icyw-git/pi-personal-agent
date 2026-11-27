/**
 * E1-d-21：课程提交基线的纯比较。
 *
 * 首次提交与重交都把“批准时的远端提交状态”绑定进计划摘要；派发前回读
 * 远端状态后必须与计划基线完全一致，否则说明别处已提交或再次重交。
 *
 * 这里只比较字段，不读取存储、不访问网络、不改变任何记录。应用层仍保留
 * 同一函数的重导出，调用点不需要改动。
 */

import type { CourseSubmissionBaseline } from "../contracts/course.js";

export function sameSubmissionBaseline(
  left: CourseSubmissionBaseline,
  right: CourseSubmissionBaseline,
): boolean {
  return (
    left.remote_submission_id === right.remote_submission_id &&
    left.workflow_state === right.workflow_state &&
    left.attempt === right.attempt &&
    left.submitted_at === right.submitted_at
  );
}
