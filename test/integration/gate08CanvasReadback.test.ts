import { expect, it, vi } from "vitest";
import {
  CanvasReadConnector,
  type CanvasFetch,
} from "../../src/adapters/canvas/canvasReadConnector.js";
import {
  isNewSubmissionAttempt,
  toSubmissionBaseline,
} from "../../src/application/courseSubmissionBinding.js";
import {
  classifyCourseSubmissionSend,
  classifyCourseSubmissionVerification,
} from "../../src/domain/courseSubmissionOutcome.js";

const TARGET = { remote_course_id: "1001", remote_assignment_id: "23" };
const OLD_SUBMISSION = {
  id: 412,
  assignment_id: 23,
  workflow_state: "submitted",
  attempt: 1,
  submitted_at: "2026-11-14T00:00:00Z",
};
const NEW_TIME = "2026-11-14T00:05:00Z";

const scenarios = [
  {
    label: "首次提交",
    mode: "first_submission",
    before: { ...OLD_SUBMISSION, workflow_state: "unsubmitted", attempt: null, submitted_at: null },
    after: { ...OLD_SUBMISSION, submitted_at: NEW_TIME },
    acceptedAttempt: 1,
    expected: "succeeded",
  },
  {
    label: "重交沿用提交 ID，读回新 attempt 和提交时间",
    mode: "resubmit",
    before: OLD_SUBMISSION,
    after: { ...OLD_SUBMISSION, attempt: 2, submitted_at: NEW_TIME },
    acceptedAttempt: 2,
    expected: "succeeded",
  },
  {
    label: "重交后只读回旧 attempt",
    mode: "resubmit",
    before: OLD_SUBMISSION,
    after: OLD_SUBMISSION,
    acceptedAttempt: 2,
    expected: "unknown",
  },
] as const;

it.each(scenarios)("GATE-08 Canvas 合成读回：$label", async (scenario) => {
  const fetchImpl = vi.fn<CanvasFetch>()
    .mockResolvedValueOnce(Response.json(scenario.before))
    .mockResolvedValueOnce(Response.json(scenario.mode === "resubmit" ? scenario.after : {
      ...scenario.after,
      attachments: [{ id: 702, url: "https://download.example.test/synthetic" }, { id: 701 }],
    }));
  const canvas = new CanvasReadConnector({
    baseUrl: "https://canvas.example.test",
    accessToken: () => "synthetic-canvas-token",
    fetchImpl,
  });
  const before = await canvas.readSubmission(TARGET);
  const observed = await canvas.readSubmission(TARGET);
  const resubmit = scenario.mode === "resubmit";
  const sent = classifyCourseSubmissionSend({
    kind: "succeeded", remote_submission_id: "412", attempt: scenario.acceptedAttempt,
    ...(resubmit ? {} : { attachment_ids: ["701", "702"] }),
  });
  if (sent.kind !== "verify") throw new Error("missing synthetic acknowledgment");
  if (!resubmit) {
    expect(observed.attachment_ids).toEqual(["702", "701"]);
    expect(JSON.stringify(observed)).not.toContain("download.example.test");
  }
  const result = classifyCourseSubmissionVerification(
    sent,
    {
      mode: scenario.mode,
      supersedes_declared: resubmit,
      new_attempt: resubmit && isNewSubmissionAttempt(observed, toSubmissionBaseline(before)),
    },
    observed,
  );

  expect(before.attempt).toBe(scenario.before.attempt ?? undefined);
  expect(observed).toMatchObject({ ...TARGET, remote_submission_id: "412" });
  expect(result).toEqual(scenario.expected === "succeeded"
    ? {
      kind: "succeeded", state: "succeeded", remote_submission_id: "412",
      attempt: scenario.acceptedAttempt, workflow_state: "submitted", submitted_at: NEW_TIME,
    }
    : { kind: "settled", state: "unknown", error_code: "verification_mismatch" });
  expect(fetchImpl).toHaveBeenCalledTimes(2);
  for (const [url, options] of fetchImpl.mock.calls) {
    expect(url).toBe("https://canvas.example.test/api/v1/courses/1001/assignments/23/submissions/self");
    expect(options?.method).toBe("GET");
  }
});
