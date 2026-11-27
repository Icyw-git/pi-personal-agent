/**
 * E1-d-31：多文件上传派发状态的纯聚合。
 *
 * 一个上传计划可能有多条文件派发记录。聚合优先级保持 E1-d-2 维护投影的
 * 既有规则：unknown > intent_recorded > failed > succeeded。它只回答
 * “这组记录里最需要关注的状态是什么”，不代表可以重试。
 */

import type { CourseUploadDispatchState } from "../contracts/course.js";

export function aggregateCourseUploadDispatchState(
  dispatches: readonly { readonly state: CourseUploadDispatchState }[],
): CourseUploadDispatchState | undefined {
  if (dispatches.length === 0) {
    return undefined;
  }
  const states = new Set(dispatches.map((dispatch) => dispatch.state));
  if (states.has("unknown")) {
    return "unknown";
  }
  if (states.has("intent_recorded")) {
    return "intent_recorded";
  }
  if (states.has("failed")) {
    return "failed";
  }
  return "succeeded";
}
