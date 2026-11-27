import { z } from "zod";
import type { CourseSubmissionMode } from "../../contracts/course.js";
import type {
  CourseSubmitConnector,
  CourseSubmitOutcome,
  CourseSubmitRequest,
} from "../../ports/courseSubmitConnector.js";
import type { CanvasFetch } from "./canvasReadConnector.js";
import { CANVAS_CONNECTOR_ID, CANVAS_HOST, canvasBaseUrl } from "./manifest.js";

const numericId = /^[1-9][0-9]*$/u;
const responseId = z.union([
  z.number().int().positive(),
  z.string().regex(numericId),
]).transform(String);
const acknowledgmentSchema = z.object({
  id: responseId,
  assignment_id: responseId,
  course_id: responseId.optional(),
  user_id: responseId,
  attempt: z.number().int().positive(),
  submission_type: z.literal("online_upload"),
  attachments: z.array(z.object({ id: responseId })),
});

export interface CanvasSubmissionOptions {
  readonly mode: CourseSubmissionMode;
  readonly expectedStudentId: string;
  readonly accessToken: () => string | Promise<string>;
  readonly fetchImpl: CanvasFetch;
}

/** The dispatcher owns approval, the persisted intent and independent readback. */
export class CanvasSubmissionConnector implements CourseSubmitConnector {
  readonly connector_id = CANVAS_CONNECTOR_ID;

  constructor(private readonly options: CanvasSubmissionOptions) {}

  async submit(request: CourseSubmitRequest): Promise<CourseSubmitOutcome> {
    if (request.mode !== this.options.mode ||
      (request.mode === "first_submission" && request.supersedes !== undefined) ||
      !request.allowed_hosts.includes(CANVAS_HOST)) {
      return { kind: "failed", error_code: "scope_denied" };
    }
    let expectedAttempt = 1;
    if (request.mode === "resubmit") {
      const prior = request.supersedes;
      if (prior === undefined || !numericId.test(prior.remote_submission_id) ||
        prior.attempt === undefined || !Number.isSafeInteger(prior.attempt) ||
        prior.attempt < 1 || prior.attempt >= 1_000 ||
        !Number.isFinite(Date.parse(prior.submitted_at ?? "")) || prior.workflow_state === "unsubmitted") {
        return { kind: "failed", error_code: "precondition_failed" };
      }
      expectedAttempt = prior.attempt + 1;
    }
    const { remote_course_id: course, remote_assignment_id: assignment } = request;
    const fileIds = request.files.map((file) => file.remote_file_id);
    if (fileIds.length === 0 || new Set(fileIds).size !== fileIds.length ||
      ![course, assignment, this.options.expectedStudentId, ...fileIds].every((id) => numericId.test(id))) {
      return { kind: "failed", error_code: "invalid_request" };
    }

    let token: string;
    try {
      token = (await this.options.accessToken()).trim();
    } catch {
      return { kind: "failed", error_code: "reauth_required" };
    }
    if (token === "") return { kind: "failed", error_code: "reauth_required" };

    const body = new URLSearchParams({ "submission[submission_type]": "online_upload" });
    for (const id of fileIds) body.append("submission[file_ids][]", id);
    const signal = AbortSignal.timeout(15_000);
    let response: Response;
    try {
      response = await this.options.fetchImpl(
        `${canvasBaseUrl()}/api/v1/courses/${course}/assignments/${assignment}/submissions`,
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${token}`,
            accept: "application/json",
          },
          body,
          redirect: "error",
          signal,
        },
      );
    } catch {
      return { kind: "unknown", error_code: signal.aborted ? "deadline_exceeded" : "connector_unavailable" };
    }
    if (!response.ok) {
      return { kind: "unknown", error_code: response.status === 401 ? "reauth_required" : "connector_unavailable" };
    }
    let payload: unknown;
    try {
      const text = await response.text();
      if (Buffer.byteLength(text, "utf8") > 1024 * 1024) {
        return { kind: "unknown", error_code: "payload_too_large" };
      }
      payload = JSON.parse(text) as unknown;
    } catch {
      return { kind: "unknown", error_code: signal.aborted ? "deadline_exceeded" : "connector_response_invalid" };
    }
    const receipt = acknowledgmentSchema.safeParse(payload);
    if (!receipt.success) return { kind: "unknown", error_code: "connector_response_invalid" };
    if (receipt.data.user_id !== this.options.expectedStudentId ||
      receipt.data.assignment_id !== assignment ||
      (receipt.data.course_id !== undefined && receipt.data.course_id !== course) ||
      receipt.data.attempt !== expectedAttempt ||
      receipt.data.attachments.length !== fileIds.length) {
      return { kind: "unknown", error_code: "verification_mismatch" };
    }
    return {
      kind: "succeeded",
      remote_submission_id: receipt.data.id,
      attempt: receipt.data.attempt,
      attachment_ids: receipt.data.attachments.map(({ id }) => id),
    };
  }
}
