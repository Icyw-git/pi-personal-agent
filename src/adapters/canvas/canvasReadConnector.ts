/**
 * 上海交通大学 Canvas 只读连接器。
 *
 * 通过 GET 读取用户、课程、作业、提交记录与个人 Planner；
 * 不下载文件、不提交作业、不修改任何远端状态。个人访问令牌只从内存回调取得，
 * 仅放入 Authorization 头，不进入 URL、日志或返回值。
 *
 * 默认读取一页。显式指定预算时只跟随同一列表的 Canvas 分页链接。
 */

import { createHash } from "node:crypto";
import { DOMParser, Node, ParseError } from "@xmldom/xmldom";
import { Temporal } from "temporal-polyfill";
import { z } from "zod";
import { DEFAULT_COURSE_FILE_LIMITS } from "../../contracts/course.js";
import { AppError } from "../../contracts/errors.js";
import type { PrivateCalendarOccurrence, PrivateCalendarResult, PrivateCalendarWindow } from "../../ports/privateCalendar.js";
import { COURSE_READ_MAX_PAGES } from "../../ports/courseReadConnector.js";
import type {
  AssignmentDetail,
  AssignmentListRequest,
  AssignmentListResult,
  AssignmentRequest,
  AssignmentSummary,
  CourseListRequest,
  CourseListResult,
  CourseReadConnector,
  CourseReadSubject,
  CourseUploadedFileRead,
  CourseUploadedFileEvidence,
  CourseSummary,
  SubmissionRequest,
  SubmissionSummary,
} from "../../ports/courseReadConnector.js";
import {
  CANVAS_CONNECTOR_ID,
  canvasBaseUrl,
  canvasManifest,
} from "./manifest.js";

const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const DEFAULT_RETRY_COUNT = 1;
const DEFAULT_RETRY_DELAY_MS = 500;
const MAX_PAGE_SIZE = 100;

export type CanvasFetch = (input: string, init?: RequestInit) => Promise<Response>;

export interface CanvasReadConnectorOptions {
  /** 只从保险库回调读取；返回空串表示已撤销或过期。 */
  readonly accessToken: () => string | Promise<string>;
  readonly fetchImpl?: CanvasFetch | undefined;
  readonly baseUrl?: string | undefined;
  readonly timeoutMs?: number | undefined;
  readonly maxResponseBytes?: number | undefined;
  readonly retryCount?: number | undefined;
  readonly retryDelayMs?: number | undefined;
  readonly sleep?: ((milliseconds: number) => Promise<void>) | undefined;
}

const remoteIdSchema = z.union([z.number().int().nonnegative(), z.string().min(1).max(128)]);

const subjectSchema = z.object({
  id: remoteIdSchema,
});

const uploadedFileSchema = z.object({
  id: remoteIdSchema,
  size: z.number().int().nonnegative(),
  url: z.string().min(1).max(8192),
});

const courseSchema = z.object({
  id: remoteIdSchema,
  name: z.string().min(1).max(512),
  course_code: z.string().max(256).optional(),
  workflow_state: z.string().max(64).optional(),
});

const courseListSchema = z.array(courseSchema);

const plannerListSchema = z.array(z.object({
  course_id: remoteIdSchema.nullish(),
  plannable_type: z.string(),
  plannable_date: z.iso.datetime({ offset: true }),
  plannable: z.object({
    id: remoteIdSchema,
    title: z.string().min(1),
    end_at: z.iso.datetime({ offset: true }).nullish(),
  }),
}).transform((item) => ({
  ...item, id: JSON.stringify([item.plannable_type, item.course_id ?? null, String(item.plannable.id)]),
})));

const assignmentSchema = z.object({
  id: remoteIdSchema,
  course_id: remoteIdSchema,
  name: z.string().min(1).max(1024),
  due_at: z.string().max(64).nullable().optional(),
  points_possible: z.number().finite().nonnegative().nullable().optional(),
  submission_types: z.array(z.string().max(64)).max(16).optional(),
  published: z.boolean().optional(),
});

const assignmentListSchema = z.array(assignmentSchema);

const assignmentDetailSchema = assignmentSchema.extend({
  description: z.unknown().optional(),
  unlock_at: z.string().max(64).nullable().optional(),
  lock_at: z.string().max(64).nullable().optional(),
  updated_at: z.string().max(64).nullable().optional(),
  allowed_extensions: z.array(z.string().max(64)).max(32).optional(),
});

type CanvasAssignment = z.infer<typeof assignmentSchema>;
type CanvasAssignmentDetail = z.infer<typeof assignmentDetailSchema>;

const submissionSchema = z.object({
  id: remoteIdSchema,
  course_id: remoteIdSchema.optional(),
  assignment_id: remoteIdSchema.optional(),
  attachments: z.array(z.object({ id: remoteIdSchema })).nullable().optional(),
  workflow_state: z.string().min(1).max(64),
  submitted_at: z.string().max(64).nullable().optional(),
  attempt: z.number().int().nonnegative().nullable().optional(),
  late: z.boolean().optional(),
  missing: z.boolean().optional(),
  score: z.number().finite().nullable().optional(),
});

export class CanvasReadConnector implements CourseReadConnector {
  readonly connector_id = CANVAS_CONNECTOR_ID;

  private readonly accessToken: () => string | Promise<string>;
  private readonly fetchImpl: CanvasFetch;
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly maxResponseBytes: number;
  private readonly retryCount: number;
  private readonly retryDelayMs: number;
  private readonly sleep: (milliseconds: number) => Promise<void>;

  constructor(options: CanvasReadConnectorOptions) {
    this.accessToken = options.accessToken;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.baseUrl = options.baseUrl ?? canvasBaseUrl();
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.maxResponseBytes =
      options.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES;
    this.retryCount = options.retryCount ?? DEFAULT_RETRY_COUNT;
    this.retryDelayMs = options.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS;
    this.sleep =
      options.sleep ??
      ((milliseconds) =>
        new Promise<void>((resolve) => {
          setTimeout(resolve, milliseconds);
        }));
  }

  async readSubject(): Promise<CourseReadSubject> {
    const page = await this.requestJson("/api/v1/users/self");
    const subject = parseSchema(subjectSchema, page.value);
    return { remote_user_id: remoteId(subject.id) };
  }

  async listCourses(request: CourseListRequest, signal?: AbortSignal): Promise<CourseListResult> {
    const params = new URLSearchParams();
    params.set("enrollment_state", "active");
    const page = await this.readList("/api/v1/courses", params, request.max_courses,
      request.max_pages, courseListSchema, signal);
    const courses = page.items.map(
      (course): CourseSummary => ({
        remote_course_id: remoteId(course.id),
        name: oneLine(course.name, 512),
        ...(course.course_code === undefined
          ? {}
          : { course_code: oneLine(course.course_code, 256) }),
        ...(course.workflow_state === undefined
          ? {}
          : { workflow_state: course.workflow_state.slice(0, 64) }),
      }),
    );
    return { courses, has_more: page.hasMore };
  }

  async readPlannerCalendar(
    window: PrivateCalendarWindow,
    incompleteOnly: boolean,
  ): Promise<PrivateCalendarResult<PrivateCalendarOccurrence>> {
    const start = Temporal.PlainDate.from(window.start_date).toZonedDateTime(window.time_zone).toInstant();
    const end = Temporal.PlainDate.from(window.end_date).toZonedDateTime(window.time_zone).toInstant();
    const filters = new URLSearchParams({ start_date: start.toString(), end_date: end.toString() });
    if (incompleteOnly) filters.set("filter", "incomplete_items");
    const page = await this.readList("/api/v1/planner/items", filters, Math.min(window.limit, MAX_PAGE_SIZE),
      COURSE_READ_MAX_PAGES, plannerListSchema);
    const events = page.items.flatMap((item): PrivateCalendarOccurrence[] => {
      if (item.plannable_type === "announcement") return [];
      const at = Temporal.Instant.from(item.plannable_date);
      if (at.epochMilliseconds < start.epochMilliseconds || at.epochMilliseconds >= end.epochMilliseconds) return [];
      const until = item.plannable.end_at == null ? at : Temporal.Instant.from(item.plannable.end_at);
      const eventEnd = until.epochMilliseconds > at.epochMilliseconds ? until : at;
      return [{ uid: item.id, event: {
        title: oneLine(item.plannable.title, 512),
        start: at.toString(),
        end: eventEnd.toString(),
        all_day: false,
      } }];
    }).sort((a, b) => Date.parse(a.event.start) - Date.parse(b.event.start));
    return { status: "ok", events, partial: page.hasMore };
  }

  async listAssignments(
    request: AssignmentListRequest,
    signal?: AbortSignal,
  ): Promise<AssignmentListResult> {
    const courseId = assertRemoteId(request.remote_course_id);
    const params = new URLSearchParams();
    params.set("order_by", "due_at");
    const page = await this.readList(
      `/api/v1/courses/${encodeURIComponent(courseId)}/assignments`,
      params, request.max_assignments, request.max_pages, assignmentListSchema, signal,
    );
    const assignments = page.items.map(
      (assignment): AssignmentSummary => mapAssignment(assignment),
    );
    return { assignments, has_more: page.hasMore };
  }

  async readAssignment(request: AssignmentRequest, signal?: AbortSignal): Promise<AssignmentDetail> {
    const courseId = assertRemoteId(request.remote_course_id);
    const assignmentId = assertRemoteId(request.remote_assignment_id);
    const page = await this.requestJson(
      `/api/v1/courses/${encodeURIComponent(courseId)}/assignments/${encodeURIComponent(assignmentId)}`,
      signal,
    );
    const assignment = parseSchema(assignmentDetailSchema, page.value);
    const instructions = request.include_instructions && typeof assignment.description === "string"
      ? assignmentInstructions(assignment.description)
      : undefined;
    return {
      ...mapAssignmentDetail(assignment),
      ...(instructions ? { instructions } : {}),
    };
  }

  async readSubmission(
    request: SubmissionRequest,
  ): Promise<SubmissionSummary> {
    const courseId = assertRemoteId(request.remote_course_id);
    const assignmentId = assertRemoteId(request.remote_assignment_id);
    const page = await this.requestJson(
      `/api/v1/courses/${encodeURIComponent(courseId)}/assignments/${encodeURIComponent(assignmentId)}/submissions/self`,
    );
    const submission = parseSchema(submissionSchema, page.value);
    return {
      remote_submission_id: remoteId(submission.id),
      remote_course_id: remoteId(submission.course_id ?? courseId),
      remote_assignment_id: remoteId(submission.assignment_id ?? assignmentId),
      workflow_state: submission.workflow_state.slice(0, 64),
      ...(submission.attachments == null ? {} : {
        attachment_ids: submission.attachments.map(({ id }) => remoteId(id)),
      }),
      ...(submission.submitted_at === null ||
      submission.submitted_at === undefined
        ? {}
        : { submitted_at: submission.submitted_at.slice(0, 64) }),
      ...(submission.attempt === null || submission.attempt === undefined
        ? {}
        : { attempt: submission.attempt }),
      ...(submission.late === undefined ? {} : { late: submission.late }),
      ...(submission.missing === undefined
        ? {}
        : { missing: submission.missing }),
      ...(submission.score === null || submission.score === undefined
        ? {}
        : { score: submission.score }),
    };
  }

  async readUploadedFileDigest(request: CourseUploadedFileRead): Promise<CourseUploadedFileEvidence> {
    const id = request.remote_file_id;
    const lengths = request.expected_byte_lengths;
    if (!/^[1-9][0-9]*$/u.test(id) || lengths.length === 0 ||
      lengths.some((size) => !Number.isSafeInteger(size) || size < 0 || size > DEFAULT_COURSE_FILE_LIMITS.max_file_bytes)) {
      throw new AppError("invalid_request");
    }
    const metadata = parseSchema(uploadedFileSchema, (await this.requestJson(`/api/v1/files/${id}`)).value);
    if (remoteId(metadata.id) !== id || !lengths.includes(metadata.size)) {
      throw new AppError("verification_mismatch");
    }

    const signal = AbortSignal.timeout(this.timeoutMs);
    const base = new URL(this.baseUrl);
    const fileUrl = this.approvedFileUrl(metadata.url, base, id);
    const send = async (url: URL, redirect: "manual" | "error") => {
      const token = url.origin === base.origin ? (await this.accessToken()).trim() : undefined;
      if (token === "") throw new AppError("reauth_required");
      return this.fetchImpl(url.href, {
        method: "GET",
        ...(token === undefined ? {} : { headers: { authorization: `Bearer ${token}` } }),
        redirect,
        credentials: "omit",
        signal,
      });
    };

    try {
      let download = await send(fileUrl, fileUrl.origin === base.origin ? "manual" : "error");
      if ([301, 302, 303, 307, 308].includes(download.status)) {
        const location = download.headers.get("location");
        await download.body?.cancel();
        if (fileUrl.origin !== base.origin || location === null) {
          throw new AppError("connector_response_invalid");
        }
        const redirected = this.approvedFileUrl(location, base, id);
        if (redirected.origin === base.origin) throw new AppError("scope_denied");
        download = await send(redirected, "error");
      }
      if (!download.ok) throw httpError(download.status);
      if (download.status !== 200 || download.body === null) throw new AppError("connector_response_invalid");

      const hash = createHash("sha256");
      let byteLength = 0;
      const reader = download.body.getReader();
      try {
        for (;;) {
          const chunk = await reader.read();
          if (chunk.done) break;
          byteLength += chunk.value.byteLength;
          if (byteLength > metadata.size) {
            await reader.cancel();
            throw new AppError("verification_mismatch");
          }
          hash.update(chunk.value);
        }
      } finally {
        reader.releaseLock();
      }
      if (byteLength !== metadata.size) throw new AppError("verification_mismatch");
      return { remote_file_id: id, byte_length: byteLength, digest_sha256: hash.digest("hex") };
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw new AppError(signal.aborted ? "deadline_exceeded" : "connector_unavailable", undefined, "safe_read");
    }
  }

  private approvedFileUrl(raw: string, base: URL, fileId: string): URL {
    const url = URL.parse(raw, base.href);
    if (url === null || url.protocol !== "https:" || url.username !== "" || url.password !== "" ||
      url.port !== "" || url.hash !== "" || url.searchParams.has("access_token")) {
      throw new AppError("scope_denied");
    }
    if (url.origin === base.origin) {
      if (url.pathname === `/files/${fileId}/download`) return url;
    } else if (canvasManifest.allowed_hosts.includes(url.hostname) && url.hostname !== base.hostname) {
      return url;
    }
    throw new AppError("scope_denied");
  }

  private async readList<T extends { id: string | number }>(
    path: string,
    filters: URLSearchParams,
    limit: number,
    maxPages = 1,
    schema: z.ZodType<T[]>,
    signal?: AbortSignal,
  ): Promise<{ readonly items: T[]; readonly hasMore: boolean }> {
    assertPageSize(limit);
    if (!Number.isInteger(maxPages) || maxPages < 1 || maxPages > COURSE_READ_MAX_PAGES) {
      throw new AppError("invalid_request", "读取页数无效");
    }
    const listUrl = new URL(path, this.baseUrl);
    listUrl.search = filters.toString();
    listUrl.searchParams.set("per_page", String(limit));
    const seen = new Set<string>();
    const items = new Map<string, T>();
    let target = listUrl;
    let hasMore = false;
    for (let index = 0; index < maxPages; index += 1) {
      seen.add(target.href);
      const page = await this.requestJson(target.href, signal);
      for (const item of parseSchema(schema, page.value)) {
        const id = remoteId(item.id);
        if (!items.has(id)) items.set(id, item);
      }
      hasMore = page.next !== undefined || items.size > limit;
      if (page.next === undefined || items.size >= limit) break;
      const next = nextListPage(listUrl, filters, page.next);
      if (next === undefined || seen.has(next.href)) break;
      target = next;
    }
    return { items: [...items.values()].slice(0, limit), hasMore };
  }

  private async requestJson(
    path: string,
    signal?: AbortSignal,
  ): Promise<{ readonly value: unknown; readonly next: string | undefined }> {
    const url = new URL(path, this.baseUrl);
    for (let attempt = 0; ; attempt += 1) {
      signal?.throwIfAborted();
      const token = (await this.accessToken()).trim();
      if (token.length === 0) {
        throw new AppError("reauth_required");
      }

      signal?.throwIfAborted();
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.timeoutMs);
      try {
        const response = await this.fetchImpl(url.toString(), {
          method: "GET",
          headers: {
            authorization: `Bearer ${token}`,
            accept: "application/json",
          },
          signal: signal === undefined ? controller.signal : AbortSignal.any([signal, controller.signal]),
          redirect: "error",
        });

        if (!response.ok) {
          if (
            (response.status === 429 || response.status >= 500) &&
            attempt < this.retryCount
          ) {
            await this.sleep(this.retryDelayMs);
            continue;
          }
          throw httpError(response.status);
        }

        const text = await response.text();
        if (Buffer.byteLength(text, "utf8") > this.maxResponseBytes) {
          throw new AppError("payload_too_large");
        }
        return {
          value: parseJson(text),
          next: nextLink(response.headers.get("link")),
        };
      } catch (error) {
        if (error instanceof AppError) {
          throw error;
        }
        if (isAbortError(error)) {
          throw new AppError("deadline_exceeded");
        }
        throw new AppError("connector_unavailable", undefined, "safe_read");
      } finally {
        clearTimeout(timer);
      }
    }
  }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new AppError("connector_response_invalid");
  }
}

function parseSchema<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    throw new AppError("connector_response_invalid");
  }
  return parsed.data;
}

function remoteId(value: number | string): string {
  return typeof value === "number" ? String(value) : value;
}

function mapAssignment(assignment: CanvasAssignment): AssignmentSummary {
  return {
    remote_assignment_id: remoteId(assignment.id),
    remote_course_id: remoteId(assignment.course_id),
    name: oneLine(assignment.name, 1024),
    ...(assignment.due_at === null || assignment.due_at === undefined
      ? {}
      : { due_at: assignment.due_at.slice(0, 64) }),
    ...(assignment.points_possible === null ||
    assignment.points_possible === undefined
      ? {}
      : { points_possible: assignment.points_possible }),
    submission_types: (assignment.submission_types ?? []).map((type) =>
      type.slice(0, 64),
    ),
    published: assignment.published ?? false,
  };
}

function mapAssignmentDetail(
  assignment: CanvasAssignmentDetail,
): AssignmentDetail {
  return {
    ...mapAssignment(assignment),
    ...(assignment.unlock_at === null || assignment.unlock_at === undefined
      ? {}
      : { unlock_at: assignment.unlock_at.slice(0, 64) }),
    ...(assignment.lock_at === null || assignment.lock_at === undefined
      ? {}
      : { lock_at: assignment.lock_at.slice(0, 64) }),
    ...(assignment.updated_at === null || assignment.updated_at === undefined
      ? {}
      : { updated_at: assignment.updated_at.slice(0, 64) }),
    allowed_extensions: (assignment.allowed_extensions ?? []).map((extension) =>
      extension.slice(0, 64),
    ),
  };
}

const nonContentTags = new Set(["head", "script", "style", "template", "noscript", "iframe"]);
const sectionTags = new Set([
  "p", "div", "section", "h1", "h2", "h3", "h4", "h5", "h6", "li", "br", "hr",
  "blockquote", "pre", "tr", "td", "th",
]);

function assignmentInstructions(html: string): string | undefined {
  let root;
  try {
    root = new DOMParser({ onError: () => {} })
      .parseFromString(`<html><body>${html}</body></html>`, "text/html").documentElement;
  } catch (error) {
    if (error instanceof ParseError) return undefined;
    throw error;
  }

  const pending: (Node | "\n")[] = root === null ? [] : [root];
  const parts: string[] = [];
  while (pending.length > 0) {
    const node = pending.pop()!;
    if (node === "\n") {
      parts.push(node);
    } else if (node.nodeType === Node.TEXT_NODE) {
      parts.push(node.nodeValue ?? "");
    } else if (node.nodeType === Node.ELEMENT_NODE) {
      const tag = node.nodeName.toLowerCase();
      if (nonContentTags.has(tag)) continue;
      if (sectionTags.has(tag)) {
        parts.push("\n");
        pending.push("\n");
      }
      for (let child = node.lastChild; child !== null; child = child.previousSibling) {
        pending.push(child);
      }
    }
  }
  return parts.join("").replace(/[^\S\n]+/gu, " ").replace(/ *\n[\n ]*/gu, "\n").trim();
}

function assertRemoteId(value: string): string {
  if (value.length === 0 || value.length > 128 || value === "." || value === ".." ||
    /[\u0000-\u001f\u007f]/u.test(value)) {
    throw new AppError("invalid_request", "课程或作业标识无效");
  }
  return value;
}

function assertPageSize(value: number): void {
  if (!Number.isInteger(value) || value < 1 || value > MAX_PAGE_SIZE) {
    throw new AppError("invalid_request", "读取条数无效");
  }
}

function oneLine(value: string, maxChars: number): string {
  return value.replace(/[\r\n]+/gu, " ").trim().slice(0, maxChars);
}

/** 只识别 rel="next"，其余 Link 值一律忽略。 */
function nextLink(header: string | null): string | undefined {
  return header?.match(/<([^>]+)>\s*;\s*rel=(?:"next"|next)(?=\s*(?:[;,]|$))/u)?.[1];
}

function nextListPage(listUrl: URL, filters: URLSearchParams, link: string): URL | undefined {
  const next = URL.parse(link);
  if (next === null || next.origin !== listUrl.origin || next.pathname !== listUrl.pathname ||
    next.username !== "" || next.password !== "" || next.hash !== "") {
    return undefined;
  }
  for (const name of next.searchParams.keys()) {
    if (name !== "page" && name !== "per_page" && !filters.has(name)) return undefined;
  }
  for (const [name, value] of filters) {
    const candidate = next.searchParams.getAll(name);
    if (candidate.length !== 1 || candidate[0] !== value) return undefined;
  }
  return next;
}

function httpError(status: number): AppError {
  if (status === 401) {
    return new AppError("reauth_required");
  }
  if (status === 403) {
    return new AppError("forbidden");
  }
  if (status === 404) {
    return new AppError("precondition_failed", "课程、作业或提交不存在");
  }
  if (status === 429) {
    return new AppError("connector_unavailable", undefined, "safe_read");
  }
  if (status >= 500) {
    return new AppError("connector_unavailable", undefined, "safe_read");
  }
  return new AppError("connector_unavailable");
}

function isAbortError(value: unknown): boolean {
  return (
    value instanceof Error &&
    (value.name === "AbortError" || value.name === "TimeoutError")
  );
}
