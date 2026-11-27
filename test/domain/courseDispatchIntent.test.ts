/**
 * E1-d-20：课程上传派发 intent-before-call 纯检查。
 *
 * 只验证回读意图与计划快照的比较和既有错误码；不经过存储、时钟或连接器。
 */

import { describe, expect, it } from "vitest";
import type {
  CourseUploadDispatch,
  CourseUploadPlan,
} from "../../src/contracts/course.js";
import {
  makeCourseUploadDispatchId,
  makeUploadPlanId,
} from "../../src/contracts/ids.js";
import { assertCourseUploadIntentRecordedBeforeCall } from "../../src/domain/courseDispatchIntent.js";

const NOW = "2026-11-14T00:00:00.000Z";
const EXPIRES_AT = "2026-11-14T00:15:00.000Z";
const PLAN_DIGEST = "plan-digest-0001";
const SNAPSHOT_DIGEST = "snapshot-digest-0001";

const FILE = {
  name: "essay.pdf",
  byte_length: 1_200,
  digest_sha256: "a".repeat(64),
} as const;

function uploadPlan(
  overrides: Partial<CourseUploadPlan> = {},
): CourseUploadPlan {
  return {
    plan_id: makeUploadPlanId("upload_0001"),
    revision: 2,
    account_id: "account_0001",
    remote_course_id: "course_0001",
    remote_assignment_id: "assignment_0001",
    assignment: {
      name: "Homework 1",
      submission_types: ["online_upload"],
      allowed_extensions: ["pdf"],
      published: true,
    },
    files: [FILE],
    total_bytes: FILE.byte_length,
    snapshot_digest: SNAPSHOT_DIGEST,
    plan_digest: PLAN_DIGEST,
    state: "approved",
    approval: {
      approved_by: "local_user",
      approved_at: NOW,
      expires_at: EXPIRES_AT,
      plan_revision: 1,
      plan_digest: PLAN_DIGEST,
      snapshot_digest: SNAPSHOT_DIGEST,
    },
    created_at: NOW,
    updated_at: NOW,
    ...overrides,
  };
}

function uploadDispatch(
  overrides: Partial<CourseUploadDispatch> = {},
): CourseUploadDispatch {
  return {
    dispatch_id: makeCourseUploadDispatchId("upload_dispatch_0001"),
    revision: 1,
    plan_id: makeUploadPlanId("upload_0001"),
    plan_revision: 2,
    file_index: 0,
    file: FILE,
    account_id: "account_0001",
    remote_course_id: "course_0001",
    remote_assignment_id: "assignment_0001",
    plan_digest: PLAN_DIGEST,
    snapshot_digest: SNAPSHOT_DIGEST,
    approval_expires_at: EXPIRES_AT,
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

describe("assertCourseUploadIntentRecordedBeforeCall", () => {
  it("accepts an intent recorded from the same approved plan snapshot", () => {
    expect(
      codeOf(() =>
        assertCourseUploadIntentRecordedBeforeCall(uploadPlan(), uploadDispatch()),
      ),
    ).toBe("no-error");
  });

  it("rejects plans that are not approved or lack an approval record", () => {
    for (const plan of [
      uploadPlan({ state: "prepared" }),
      uploadPlan({ state: "discarded" }),
      uploadPlan({ approval: undefined }),
    ]) {
      expect(
        codeOf(() => assertCourseUploadIntentRecordedBeforeCall(plan, uploadDispatch())),
      ).toBe("precondition_failed");
    }
  });

  it("rejects dispatch records that are not intent_recorded", () => {
    for (const state of ["succeeded", "failed", "unknown"] as const) {
      expect(
        codeOf(() =>
          assertCourseUploadIntentRecordedBeforeCall(
            uploadPlan(),
            uploadDispatch({ state }),
          ),
        ),
      ).toBe("precondition_failed");
    }
  });

  it("rejects plan, revision, account, course or assignment drift", () => {
    const cases: readonly Partial<CourseUploadDispatch>[] = [
      { plan_id: makeUploadPlanId("upload_0002") },
      { plan_revision: 1 },
      { plan_revision: 3 },
      { account_id: "account_0002" },
      { remote_course_id: "course_0002" },
      { remote_assignment_id: "assignment_0002" },
    ];
    for (const drift of cases) {
      expect(
        codeOf(() =>
          assertCourseUploadIntentRecordedBeforeCall(
            uploadPlan(),
            uploadDispatch(drift),
          ),
        ),
      ).toBe("precondition_failed");
    }
  });

  it("rejects digest, snapshot and approval expiry drift", () => {
    for (const drift of [
      { plan_digest: "other-plan-digest" },
      { snapshot_digest: "other-snapshot-digest" },
      { approval_expires_at: "2026-11-14T00:30:00.000Z" },
    ] as const) {
      expect(
        codeOf(() =>
          assertCourseUploadIntentRecordedBeforeCall(
            uploadPlan(),
            uploadDispatch(drift),
          ),
        ),
      ).toBe("precondition_failed");
    }
  });

  it("rejects an out-of-range file index or a changed file snapshot", () => {
    expect(
      codeOf(() =>
        assertCourseUploadIntentRecordedBeforeCall(
          uploadPlan(),
          uploadDispatch({ file_index: 1 }),
        ),
      ),
    ).toBe("precondition_failed");
    for (const file of [
      { ...FILE, name: "other.pdf" },
      { ...FILE, byte_length: FILE.byte_length + 1 },
      { ...FILE, digest_sha256: "b".repeat(64) },
    ]) {
      expect(
        codeOf(() =>
          assertCourseUploadIntentRecordedBeforeCall(
            uploadPlan(),
            uploadDispatch({ file }),
          ),
        ),
      ).toBe("precondition_failed");
    }
  });

  it("does not mutate the plan or dispatch it receives", () => {
    const plan = uploadPlan();
    const dispatch = uploadDispatch();
    const planSnapshot = JSON.stringify(plan);
    const dispatchSnapshot = JSON.stringify(dispatch);
    assertCourseUploadIntentRecordedBeforeCall(plan, dispatch);
    expect(JSON.stringify(plan)).toBe(planSnapshot);
    expect(JSON.stringify(dispatch)).toBe(dispatchSnapshot);
  });
});
