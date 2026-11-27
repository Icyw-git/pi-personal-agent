/**
 * E1-d-18：课程提交/重交结果分类纯函数。
 *
 * 只验证连接器结果与只读核验的映射，不经过存储、连接器或课程读端口。
 */

import { describe, expect, it } from "vitest";
import type { CourseSubmissionVerificationBinding } from "../../src/domain/courseSubmissionOutcome.js";
import {
  classifyCourseSubmissionSend,
  classifyCourseSubmissionVerification,
  type ClassifiedCourseSubmissionSend,
} from "../../src/domain/courseSubmissionOutcome.js";

const NOW = "2026-11-14T00:00:00.000Z";
const SUBMISSION_ID = "submission_000001";

const SEND: Extract<ClassifiedCourseSubmissionSend, { kind: "verify" }> = {
  kind: "verify",
  remote_submission_id: SUBMISSION_ID,
  attempt: 2,
};

const OBSERVATION = {
  remote_submission_id: SUBMISSION_ID,
  attempt: 2,
  submitted_at: NOW,
  workflow_state: "submitted",
};

const FIRST: CourseSubmissionVerificationBinding = {
  mode: "first_submission",
  supersedes_declared: false,
  new_attempt: false,
};

const RESUBMIT: CourseSubmissionVerificationBinding = {
  mode: "resubmit",
  supersedes_declared: true,
  new_attempt: true,
};

describe("classifyCourseSubmissionSend", () => {
  it("verifies a succeeded response with a safe id and attempt", () => {
    expect(
      classifyCourseSubmissionSend({
        kind: "succeeded",
        remote_submission_id: SUBMISSION_ID,
        attempt: 2,
      }),
    ).toEqual(SEND);
  });

  it("rejects an unsafe id or attempt before verification", () => {
    for (const remote_submission_id of [
      undefined,
      "",
      "submission\u0000id",
      "x".repeat(257),
    ]) {
      expect(
        classifyCourseSubmissionSend({
          kind: "succeeded",
          remote_submission_id,
          attempt: 2,
        }),
      ).toEqual({
        kind: "settled",
        state: "unknown",
        error_code: "connector_response_invalid",
      });
    }
    for (const attempt of [undefined, -1, 1_001, 1.5, "2"]) {
      expect(
        classifyCourseSubmissionSend({
          kind: "succeeded",
          remote_submission_id: SUBMISSION_ID,
          attempt,
        }),
      ).toEqual({
        kind: "settled",
        state: "unknown",
        error_code: "connector_response_invalid",
      });
    }
  });

  it("keeps known error codes for failed and unknown results", () => {
    expect(
      classifyCourseSubmissionSend({
        kind: "failed",
        error_code: "connector_unavailable",
      }),
    ).toEqual({
      kind: "settled",
      state: "failed",
      error_code: "connector_unavailable",
    });
    expect(
      classifyCourseSubmissionSend({
        kind: "unknown",
        error_code: "interrupted_needs_review",
      }),
    ).toEqual({
      kind: "settled",
      state: "unknown",
      error_code: "interrupted_needs_review",
    });
  });

  it("replaces unknown error codes and unexpected kinds", () => {
    for (const error_code of [undefined, "not_a_code", 42]) {
      expect(
        classifyCourseSubmissionSend({ kind: "failed", error_code }),
      ).toEqual({
        kind: "settled",
        state: "failed",
        error_code: "connector_response_invalid",
      });
    }
    expect(classifyCourseSubmissionSend({ kind: "weird" })).toEqual({
      kind: "settled",
      state: "unknown",
      error_code: "connector_response_invalid",
    });
  });
});

describe("classifyCourseSubmissionVerification", () => {
  it("marks a matching first submission as succeeded", () => {
    expect(
      classifyCourseSubmissionVerification(SEND, FIRST, OBSERVATION),
    ).toEqual({
      kind: "succeeded",
      state: "succeeded",
      remote_submission_id: SUBMISSION_ID,
      attempt: 2,
      workflow_state: "submitted",
      submitted_at: NOW,
    });
  });

  it("treats a failed read-back as verification_unavailable", () => {
    expect(
      classifyCourseSubmissionVerification(SEND, FIRST, undefined),
    ).toEqual({
      kind: "settled",
      state: "unknown",
      error_code: "verification_unavailable",
    });
  });

  it("rejects mismatched id, attempt, time or workflow state", () => {
    for (const observation of [
      { ...OBSERVATION, remote_submission_id: "submission_000002" },
      { ...OBSERVATION, attempt: 3 },
      { ...OBSERVATION, submitted_at: undefined },
      { ...OBSERVATION, workflow_state: "unsubmitted" },
    ]) {
      expect(
        classifyCourseSubmissionVerification(SEND, FIRST, observation),
      ).toEqual({
        kind: "settled",
        state: "unknown",
        error_code: "verification_mismatch",
      });
    }
  });

  it("requires a declared supersedes and a new attempt for resubmit", () => {
    expect(
      classifyCourseSubmissionVerification(SEND, {
        ...RESUBMIT,
        supersedes_declared: false,
      }, OBSERVATION),
    ).toEqual({
      kind: "settled",
      state: "unknown",
      error_code: "verification_mismatch",
    });
    expect(
      classifyCourseSubmissionVerification(SEND, {
        ...RESUBMIT,
        new_attempt: false,
      }, OBSERVATION),
    ).toEqual({
      kind: "settled",
      state: "unknown",
      error_code: "verification_mismatch",
    });
    expect(
      classifyCourseSubmissionVerification(SEND, RESUBMIT, OBSERVATION),
    ).toMatchObject({ kind: "succeeded", state: "succeeded" });
  });

  it("does not mutate the inputs", () => {
    const send = { ...SEND };
    const binding = { ...RESUBMIT };
    const observation = { ...OBSERVATION };
    const snapshot = JSON.stringify([send, binding, observation]);
    classifyCourseSubmissionVerification(send, binding, observation);
    expect(JSON.stringify([send, binding, observation])).toBe(snapshot);
  });
});
