/**
 * E1-d-21：课程提交/重交派发 intent-before-call 纯检查。
 *
 * 只验证回读意图与计划快照的比较和既有错误码；不经过存储、时钟或连接器。
 */

import { describe, expect, it } from "vitest";
import type {
  CourseSubmissionDispatch,
  CourseSubmissionPlan,
} from "../../src/contracts/course.js";
import {
  makeCourseSubmissionDispatchId,
  makeSubmissionPlanId,
} from "../../src/contracts/ids.js";
import { assertCourseSubmissionIntentRecordedBeforeCall } from "../../src/domain/courseDispatchIntent.js";

const NOW = "2026-11-14T00:00:00.000Z";
const EXPIRES_AT = "2026-11-14T00:15:00.000Z";
const PLAN_DIGEST = "plan-digest-0001";

const FILE = {
  name: "essay.pdf",
  byte_length: 1_200,
  digest_sha256: "a".repeat(64),
} as const;

const SUBMISSION_FILE = {
  dispatch_id: "upload_dispatch_0001",
  remote_file_id: "remote-file-0001",
  file: FILE,
} as const;

const BASELINE = {
  remote_submission_id: "sub-0001",
  workflow_state: "unsubmitted",
} as const;

const SUPERSEDES = {
  remote_submission_id: "sub-0001",
  workflow_state: "submitted",
  attempt: 1,
  submitted_at: "2026-11-10T00:00:00.000Z",
} as const;

function submissionPlan(
  overrides: Partial<CourseSubmissionPlan> = {},
): CourseSubmissionPlan {
  return {
    plan_id: makeSubmissionPlanId("submit_plan_0001"),
    revision: 2,
    mode: "first_submission",
    account_id: "account_0001",
    remote_course_id: "course_0001",
    remote_assignment_id: "assignment_0001",
    assignment: {
      name: "Homework 1",
      submission_types: ["online_upload"],
      allowed_extensions: ["pdf"],
      published: true,
    },
    baseline: BASELINE,
    files: [SUBMISSION_FILE],
    plan_digest: PLAN_DIGEST,
    state: "approved",
    approval: {
      approved_by: "local_user",
      approved_at: NOW,
      expires_at: EXPIRES_AT,
      plan_revision: 1,
      plan_digest: PLAN_DIGEST,
    },
    created_at: NOW,
    updated_at: NOW,
    ...overrides,
  };
}

function resubmitPlan(
  overrides: Partial<CourseSubmissionPlan> = {},
): CourseSubmissionPlan {
  return submissionPlan({ mode: "resubmit", supersedes: SUPERSEDES, ...overrides });
}

function submissionDispatch(
  overrides: Partial<CourseSubmissionDispatch> = {},
): CourseSubmissionDispatch {
  return {
    dispatch_id: makeCourseSubmissionDispatchId("submit_dispatch_0001"),
    revision: 1,
    plan_id: makeSubmissionPlanId("submit_plan_0001"),
    plan_revision: 2,
    mode: "first_submission",
    account_id: "account_0001",
    remote_course_id: "course_0001",
    remote_assignment_id: "assignment_0001",
    plan_digest: PLAN_DIGEST,
    approval_expires_at: EXPIRES_AT,
    files: [SUBMISSION_FILE],
    state: "intent_recorded",
    recorded_at: NOW,
    updated_at: NOW,
    ...overrides,
  };
}

function codeOf(run: () => void): string {
  try {
    run();
  } catch (error) {
    return (error as { code?: string }).code ?? "no-code";
  }
  return "no-error";
}

describe("assertCourseSubmissionIntentRecordedBeforeCall", () => {
  it("accepts a first-submission intent recorded from the same plan", () => {
    expect(
      codeOf(() =>
        assertCourseSubmissionIntentRecordedBeforeCall(
          submissionPlan(),
          submissionDispatch(),
        ),
      ),
    ).toBe("no-error");
  });

  it("accepts a resubmit intent carrying the same supersedes baseline", () => {
    expect(
      codeOf(() =>
        assertCourseSubmissionIntentRecordedBeforeCall(
          resubmitPlan(),
          submissionDispatch({ mode: "resubmit", supersedes: SUPERSEDES }),
        ),
      ),
    ).toBe("no-error");
  });

  it("rejects plans that are not approved or lack an approval record", () => {
    for (const plan of [
      submissionPlan({ state: "prepared" }),
      submissionPlan({ state: "discarded" }),
      submissionPlan({ approval: undefined }),
    ]) {
      expect(
        codeOf(() =>
          assertCourseSubmissionIntentRecordedBeforeCall(
            plan,
            submissionDispatch(),
          ),
        ),
      ).toBe("precondition_failed");
    }
  });

  it("rejects dispatch records that are not intent_recorded", () => {
    for (const state of ["succeeded", "failed", "unknown"] as const) {
      expect(
        codeOf(() =>
          assertCourseSubmissionIntentRecordedBeforeCall(
            submissionPlan(),
            submissionDispatch({ state }),
          ),
        ),
      ).toBe("precondition_failed");
    }
  });

  it("rejects mode, plan, revision, account, course or assignment drift", () => {
    const cases: readonly Partial<CourseSubmissionDispatch>[] = [
      { mode: "resubmit", supersedes: SUPERSEDES },
      { plan_id: makeSubmissionPlanId("submit_plan_0002") },
      { plan_revision: 1 },
      { plan_revision: 3 },
      { account_id: "account_0002" },
      { remote_course_id: "course_0002" },
      { remote_assignment_id: "assignment_0002" },
    ];
    for (const drift of cases) {
      expect(
        codeOf(() =>
          assertCourseSubmissionIntentRecordedBeforeCall(
            submissionPlan(),
            submissionDispatch(drift),
          ),
        ),
      ).toBe("precondition_failed");
    }
  });

  it("rejects digest and approval expiry drift", () => {
    for (const drift of [
      { plan_digest: "other-plan-digest" },
      { approval_expires_at: "2026-11-14T00:30:00.000Z" },
    ] as const) {
      expect(
        codeOf(() =>
          assertCourseSubmissionIntentRecordedBeforeCall(
            submissionPlan(),
            submissionDispatch(drift),
          ),
        ),
      ).toBe("precondition_failed");
    }
  });

  it("requires the supersedes relation to match exactly in both directions", () => {
    const cases: readonly [CourseSubmissionPlan, CourseSubmissionDispatch][] = [
      // 重交计划缺少覆盖关系，或声明与本机记录不同。
      [resubmitPlan(), submissionDispatch({ mode: "resubmit" })],
      [
        resubmitPlan(),
        submissionDispatch({
          mode: "resubmit",
          supersedes: { ...SUPERSEDES, attempt: 2 },
        }),
      ],
      [
        resubmitPlan(),
        submissionDispatch({
          mode: "resubmit",
          supersedes: { ...SUPERSEDES, remote_submission_id: "sub-0002" },
        }),
      ],
      [
        resubmitPlan(),
        submissionDispatch({
          mode: "resubmit",
          supersedes: { ...SUPERSEDES, submitted_at: "2026-11-11T00:00:00.000Z" },
        }),
      ],
      // 首次提交计划不应携带覆盖关系。
      [submissionPlan(), submissionDispatch({ supersedes: SUPERSEDES })],
    ];
    for (const [plan, dispatch] of cases) {
      expect(
        codeOf(() => assertCourseSubmissionIntentRecordedBeforeCall(plan, dispatch)),
      ).toBe("precondition_failed");
    }
  });

  it("rejects changed, reordered or missing remote file references", () => {
    const cases: readonly Partial<CourseSubmissionDispatch>[] = [
      { files: [] },
      {
        files: [
          { ...SUBMISSION_FILE, dispatch_id: "upload_dispatch_0002" },
        ],
      },
      {
        files: [
          { ...SUBMISSION_FILE, remote_file_id: "remote-file-0002" },
        ],
      },
      {
        files: [{ ...SUBMISSION_FILE, file: { ...FILE, name: "other.pdf" } }],
      },
      {
        files: [
          { ...SUBMISSION_FILE, file: { ...FILE, digest_sha256: "b".repeat(64) } },
        ],
      },
      {
        files: [
          { ...SUBMISSION_FILE, file: { ...FILE, byte_length: FILE.byte_length + 1 } },
        ],
      },
      { files: [SUBMISSION_FILE, SUBMISSION_FILE] },
    ];
    for (const drift of cases) {
      expect(
        codeOf(() =>
          assertCourseSubmissionIntentRecordedBeforeCall(
            submissionPlan(),
            submissionDispatch(drift),
          ),
        ),
      ).toBe("precondition_failed");
    }
  });

  it("rejects a reordered file list when the order is swapped", () => {
    const second = {
      dispatch_id: "upload_dispatch_0002",
      remote_file_id: "remote-file-0002",
      file: { ...FILE, name: "second.pdf" },
    } as const;
    expect(
      codeOf(() =>
        assertCourseSubmissionIntentRecordedBeforeCall(
          submissionPlan({ files: [SUBMISSION_FILE, second] }),
          submissionDispatch({ files: [second, SUBMISSION_FILE] }),
        ),
      ),
    ).toBe("precondition_failed");
  });

  it("does not mutate the plan or dispatch it receives", () => {
    const plan = resubmitPlan();
    const dispatch = submissionDispatch({
      mode: "resubmit",
      supersedes: SUPERSEDES,
    });
    const planSnapshot = JSON.stringify(plan);
    const dispatchSnapshot = JSON.stringify(dispatch);
    assertCourseSubmissionIntentRecordedBeforeCall(plan, dispatch);
    expect(JSON.stringify(plan)).toBe(planSnapshot);
    expect(JSON.stringify(dispatch)).toBe(dispatchSnapshot);
  });
});
