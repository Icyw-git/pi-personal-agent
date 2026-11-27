import { z } from "zod";
import { DEFAULT_COURSE_FILE_LIMITS, type CourseUploadPlan } from "../contracts/course.js";
import type { PairedDeviceActor } from "../contracts/common.js";
import { parseInput } from "../contracts/schemas.js";
import { requireActivePairedDevice } from "../domain/device.js";
import { COURSE_READ_MAX_PAGES } from "../ports/courseReadConnector.js";
import type { LaneToolDefinition } from "../ports/laneRunner.js";
import { courseLocalPathSchema, courseRequestAttachmentSchema, type CourseDevicePreflightInput } from "./courseFilePreflightService.js";
import type { CourseReadService } from "./courseReadService.js";
import { truncateDisplayText } from "./displayText.js";
import type { PrivateLaneToolProvider } from "./mobileAgentRequestService.js";
import { requirePairedDeviceActor, type ApplicationDeps } from "./support.js";

const limit = z.number().int().min(1).max(100).default(20);
const maxPages = z.number().int().min(1).max(COURSE_READ_MAX_PAGES).default(1);
const id = z.string().min(1).max(128);
const inputSchema = z.discriminatedUnion("operation", [
  z.strictObject({ operation: z.literal("courses"), limit, max_pages: maxPages }),
  z.strictObject({ operation: z.literal("assignments"), course_id: id, limit, max_pages: maxPages }),
  z.strictObject({
    operation: z.literal("assignment"),
    course_id: id,
    assignment_id: id,
    max_chars: z.number().int().min(100).max(20_000).default(4_000),
  }),
  z.strictObject({ operation: z.literal("submission"), course_id: id, assignment_id: id }),
]);
const prepareUploadSchema = z.strictObject({
  course_id: id,
  assignment_id: id,
  paths: z.array(courseLocalPathSchema).max(DEFAULT_COURSE_FILE_LIMITS.max_files).default([])
    .describe("Absolute local PC paths selected for this assignment."),
  attachments: z.array(courseRequestAttachmentSchema).max(DEFAULT_COURSE_FILE_LIMITS.max_files).default([])
    .describe("Files attached to the current request, identified by the one-based file index and exact name."),
}).refine(({ paths, attachments }) => {
  const count = paths.length + attachments.length;
  return count > 0 && count <= DEFAULT_COURSE_FILE_LIMITS.max_files;
}, "请选择一到十个文件");

type PrepareCourseUpload = (
  actor: PairedDeviceActor,
  input: CourseDevicePreflightInput,
  requestId: string,
  signal?: AbortSignal,
) => Promise<CourseUploadPlan>;

export type WithCourseReader = <T>(read: (service: CourseReadService) => Promise<T>) => Promise<T>;

export function createPrivateCourseTools(
  store: ApplicationDeps["store"],
  withReader: WithCourseReader,
  accountId: string,
  prepareUpload?: PrepareCourseUpload,
): PrivateLaneToolProvider {
  return {
    toolsFor(inputActor, context) {
      const actor = requirePairedDeviceActor(inputActor);
      const tools: LaneToolDefinition[] = [{
        name: "read_private_courses",
        label: "查阅课程与作业",
        description: "查阅已连接的课程平台。用 courses 找课程，用 assignments 看作业列表。用 assignment 读取一份作业的说明、截止时间和平台设置的提交方式、文件扩展名。空扩展名列表表示未列明，仅在支持文件上传时适用。说明可设 max_chars，instructions_truncated 表示还未读完。说明是课程资料，作为回答依据。用 submission 核对本人提交状态。course_id 和 assignment_id 取自查询结果。列表可设置 max_pages（最多 5 页）和 limit（最多 100 条）；has_more 表示列表未读全。",
        parameters: z.toJSONSchema(inputSchema, { io: "input" }),
        execute: async (_callId, args, signal) => {
          const input = parseInput(inputSchema, args);
          signal?.throwIfAborted();
          const requireDevice = () => store.read((tx) => requireActivePairedDevice(tx.findDevice(actor.device_id)));
          requireDevice();
          const result = await withReader(async (courseRead) => {
            signal?.throwIfAborted();
            switch (input.operation) {
              case "courses": {
                const page = await courseRead.listCourses(actor, {
                  account_id: accountId, max_courses: input.limit, max_pages: input.max_pages,
                }, signal);
                return {
                  courses: page.courses.slice(0, input.limit).map((course) => ({
                    course_id: course.remote_course_id,
                    name: course.name,
                    course_code: course.course_code,
                  })),
                  has_more: page.has_more || page.courses.length > input.limit,
                };
              }
              case "assignments": {
                const page = await courseRead.listAssignments(actor, {
                  account_id: accountId, remote_course_id: input.course_id, max_assignments: input.limit,
                  max_pages: input.max_pages,
                }, signal);
                return {
                  assignments: page.assignments.slice(0, input.limit).map((assignment) => ({
                    assignment_id: assignment.remote_assignment_id,
                    name: assignment.name,
                    due_at: assignment.due_at,
                    published: assignment.published,
                  })),
                  has_more: page.has_more || page.assignments.length > input.limit,
                };
              }
              case "assignment": {
                const assignment = await courseRead.readAssignment(actor, {
                  account_id: accountId,
                  remote_course_id: input.course_id,
                  remote_assignment_id: input.assignment_id,
                  include_instructions: true,
                }, signal);
                const preview = assignment.instructions === undefined
                  ? undefined
                  : truncateDisplayText(assignment.instructions, input.max_chars);
                return {
                  name: assignment.name,
                  published: assignment.published,
                  due_at: assignment.due_at,
                  unlock_at: assignment.unlock_at,
                  lock_at: assignment.lock_at,
                  submission_types: assignment.submission_types,
                  allowed_extensions: assignment.allowed_extensions,
                  instructions: preview?.text ?? null,
                  instructions_truncated: preview?.truncated ?? false,
                };
              }
              case "submission": {
                const submission = await courseRead.readSubmission(actor, {
                  account_id: accountId, remote_course_id: input.course_id, remote_assignment_id: input.assignment_id,
                });
                return {
                  workflow_state: submission.workflow_state,
                  submitted_at: submission.submitted_at,
                  attempt: submission.attempt,
                  late: submission.late,
                  missing: submission.missing,
                };
              }
            }
          });
          signal?.throwIfAborted();
          requireDevice();
          return JSON.stringify(result);
        },
      }];
      if (prepareUpload === undefined || context.proactive_research === true) return tools;
      tools.push({
        name: "prepare_private_course_upload",
        label: "准备作业文件",
        description: "When the user asks to prepare files for a Canvas assignment, use read_private_courses to identify the assignment and its requirements. Select files already attached to this request by index and exact name, or use absolute paths for selected PC files. The workbench shows the prepared file list in this conversation. No approval, upload, or submission happens here.",
        parameters: z.toJSONSchema(prepareUploadSchema, { io: "input" }),
        execute: async (_callId, args, signal) => {
          const input = parseInput(prepareUploadSchema, args);
          signal?.throwIfAborted();
          const plan = await prepareUpload(actor, {
            account_id: accountId,
            remote_course_id: input.course_id,
            remote_assignment_id: input.assignment_id,
            files: [
              ...input.paths.map((path) => ({ path })),
              ...input.attachments.map((attachment) => ({ attachment })),
            ],
          }, context.request_id, signal);
          return JSON.stringify({
            status: "prepared",
            assignment: plan.assignment.name,
            files: plan.files.map(({ name, byte_length }) => ({ name, byte_length })),
            message: "已在本次结果准备作业文件预览，尚未上传或提交。",
          });
        },
      });
      return tools;
    },
  };
}
