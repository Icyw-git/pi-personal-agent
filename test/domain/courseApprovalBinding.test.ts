/**
 * E1-d-19 / E1-d-27 / E1-d-29：课程上传/提交批准绑定、账户绑定与期限纯检查。
 *
 * 只验证传入计划/批准值的映射与既有错误码；不经过存储、时钟服务或连接器。
 */

import { describe, expect, it } from "vitest";
import { EMBEDDED_APPROVAL_POLICY_VERSION } from "../../src/contracts/action.js";
import type {
  CourseSubmissionApproval,
  CourseSubmissionPlan,
  CourseUploadApproval,
  CourseUploadPlan,
} from "../../src/contracts/course.js";
import {
  makeSubmissionPlanId,
  makeUploadPlanId,
} from "../../src/contracts/ids.js";
import {
  assertCourseApprovalAccountBinding,
  assertCourseApprovalUnexpired,
  assertCourseSubmissionApprovalBinding,
  assertCourseUploadApprovalBinding,
} from "../../src/domain/courseApprovalBinding.js";
import { makeObjectRef } from "../support/factories.js";

const NOW = "2026-11-14T00:00:00.000Z";
const EXPIRES_AT = "2026-11-14T00:15:00.000Z";
const PLAN_DIGEST = "plan-digest-0001";
const SNAPSHOT_DIGEST = "snapshot-digest-0001";
const SUBJECT = makeObjectRef("account_subject");
const ACTOR = { actor_id: "actor_0001", surface: "local_workbench" } as const;

const ASSIGNMENT = {
  name: "Homework 1",
  submission_types: ["online_upload"],
  allowed_extensions: ["pdf"],
  published: true,
} as const;

const UPLOAD_APPROVAL: CourseUploadApproval = {
  approved_by: "local_user",
  approved_at: NOW,
  approver: {
    actor_id: ACTOR.actor_id,
    surface: ACTOR.surface,
    verified: true,
  },
  account_subject_ref: SUBJECT,
  consent_version: 1,
  policy_version: EMBEDDED_APPROVAL_POLICY_VERSION,
  expires_at: EXPIRES_AT,
  plan_revision: 1,
  plan_digest: PLAN_DIGEST,
  snapshot_digest: SNAPSHOT_DIGEST,
};

/** E1-d-27 之前的旧批准：只有 local_user、revision 与摘要。 */
const OLD_UPLOAD_APPROVAL: CourseUploadApproval = {
  approved_by: "local_user",
  approved_at: NOW,
  expires_at: EXPIRES_AT,
  plan_revision: 1,
  plan_digest: PLAN_DIGEST,
  snapshot_digest: SNAPSHOT_DIGEST,
};

function uploadPlan(
  overrides: Partial<CourseUploadPlan> = {},
): CourseUploadPlan {
  return {
    plan_id: makeUploadPlanId("upload_0001"),
    revision: 2,
    account_id: "account_0001",
    remote_course_id: "course_0001",
    remote_assignment_id: "assignment_0001",
    assignment: ASSIGNMENT,
    files: [],
    total_bytes: 0,
    snapshot_digest: SNAPSHOT_DIGEST,
    plan_digest: PLAN_DIGEST,
    state: "approved",
    approval: UPLOAD_APPROVAL,
    created_at: NOW,
    updated_at: NOW,
    ...overrides,
  };
}

const SUBMISSION_APPROVAL: CourseSubmissionApproval = {
  approved_by: "local_user",
  approved_at: NOW,
  approver: {
    actor_id: ACTOR.actor_id,
    surface: ACTOR.surface,
    verified: true,
  },
  account_subject_ref: SUBJECT,
  consent_version: 1,
  policy_version: EMBEDDED_APPROVAL_POLICY_VERSION,
  expires_at: EXPIRES_AT,
  plan_revision: 1,
  plan_digest: PLAN_DIGEST,
};

const OLD_SUBMISSION_APPROVAL: CourseSubmissionApproval = {
  approved_by: "local_user",
  approved_at: NOW,
  expires_at: EXPIRES_AT,
  plan_revision: 1,
  plan_digest: PLAN_DIGEST,
};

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
    assignment: ASSIGNMENT,
    baseline: {
      remote_submission_id: "submission_0001",
      workflow_state: "unsubmitted",
    },
    files: [],
    plan_digest: PLAN_DIGEST,
    state: "approved",
    approval: SUBMISSION_APPROVAL,
    created_at: NOW,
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

function messageOf(run: () => void): string {
  try {
    run();
  } catch (error) {
    return (error as { message?: string }).message ?? "no-message";
  }
  return "no-error";
}

describe("assertCourseUploadApprovalBinding", () => {
  it("accepts an approval exactly one revision behind and returns it", () => {
    const plan = uploadPlan();
    const approval = assertCourseUploadApprovalBinding(plan, ACTOR);
    expect(approval).toBe(plan.approval);
  });

  it("accepts a legacy device approval only for the sole file of a single-file plan", () => {
    const device = { actor_id: "device:synthetic", surface: "paired_device", verified: true } as const;
    const approval = { ...UPLOAD_APPROVAL, approver: device };
    const report = { name: "report.pdf", byte_length: 12, digest_sha256: "a".repeat(64) };
    const notes = { name: "notes.txt", byte_length: 9, digest_sha256: "b".repeat(64) };
    const single = uploadPlan({ files: [report], approval });
    const multi = uploadPlan({ files: [report, notes], approval });

    expect(assertCourseUploadApprovalBinding(single, device, 0)).toBe(approval);
    expect(codeOf(() => assertCourseUploadApprovalBinding(single, device, 1))).toBe("stale_approval");
    expect(codeOf(() => assertCourseUploadApprovalBinding(multi, device, 0))).toBe("stale_approval");
  });

  it("rejects plans that are not approved or lack an approval record", () => {
    for (const state of ["prepared", "discarded"] as const) {
      expect(
        codeOf(() =>
          assertCourseUploadApprovalBinding(uploadPlan({ state }), ACTOR),
        ),
      ).toBe("precondition_failed");
    }
    const missing = uploadPlan({ approval: undefined });
    expect(codeOf(() => assertCourseUploadApprovalBinding(missing, ACTOR))).toBe(
      "precondition_failed",
    );
    expect(
      messageOf(() => assertCourseUploadApprovalBinding(missing, ACTOR)),
    ).toBe("上传计划尚未批准");
  });

  it("rejects approval revisions that are not exactly one behind", () => {
    for (const revision of [1, 3]) {
      expect(
        codeOf(() =>
          assertCourseUploadApprovalBinding(uploadPlan({ revision }), ACTOR),
        ),
      ).toBe("stale_approval");
    }
  });

  it("rejects plan digest or snapshot digest drift", () => {
    expect(
      codeOf(() =>
        assertCourseUploadApprovalBinding(
          uploadPlan({ plan_digest: "other-plan-digest" }),
          ACTOR,
        ),
      ),
    ).toBe("stale_approval");
    expect(
      codeOf(() =>
        assertCourseUploadApprovalBinding(
          uploadPlan({ snapshot_digest: "other-snapshot-digest" }),
          ACTOR,
        ),
      ),
    ).toBe("stale_approval");
    expect(
      codeOf(() =>
        assertCourseUploadApprovalBinding(
          uploadPlan({
            approval: { ...UPLOAD_APPROVAL, snapshot_digest: "other" },
          }),
          ACTOR,
        ),
      ),
    ).toBe("stale_approval");
  });

  it("rejects old approvals lacking raised fields and wrong actors", () => {
    expect(
      codeOf(() =>
        assertCourseUploadApprovalBinding(
          uploadPlan({ approval: OLD_UPLOAD_APPROVAL }),
          ACTOR,
        ),
      ),
    ).toBe("stale_approval");
    expect(
      codeOf(() =>
        assertCourseUploadApprovalBinding(uploadPlan(), {
          actor_id: "actor_0002",
          surface: "local_workbench",
        }),
      ),
    ).toBe("actor_mismatch");
  });

  it("rejects approvals without a policy version as stale", () => {
    const { policy_version: _omitted, ...unversioned } = UPLOAD_APPROVAL;
    expect(
      codeOf(() =>
        assertCourseUploadApprovalBinding(
          uploadPlan({ approval: unversioned }),
          ACTOR,
        ),
      ),
    ).toBe("stale_approval");
  });

  it("rejects approvals bound to a different policy version", () => {
    expect(
      codeOf(() =>
        assertCourseUploadApprovalBinding(
          uploadPlan({
            approval: {
              ...UPLOAD_APPROVAL,
              policy_version: EMBEDDED_APPROVAL_POLICY_VERSION + 1,
            },
          }),
          ACTOR,
        ),
      ),
    ).toBe("approval_invalidated");
  });

  it("does not mutate the plan it receives", () => {
    const plan = uploadPlan();
    const snapshot = JSON.stringify(plan);
    assertCourseUploadApprovalBinding(plan, ACTOR);
    expect(JSON.stringify(plan)).toBe(snapshot);
  });
});

describe("assertCourseSubmissionApprovalBinding", () => {
  it("accepts an approval exactly one revision behind", () => {
    expect(
      codeOf(() =>
        assertCourseSubmissionApprovalBinding(submissionPlan(), ACTOR),
      ),
    ).toBe("no-error");
  });

  it("rejects plans that are not approved or lack an approval record", () => {
    for (const state of ["prepared", "discarded"] as const) {
      expect(
        codeOf(() =>
          assertCourseSubmissionApprovalBinding(
            submissionPlan({ state }),
            ACTOR,
          ),
        ),
      ).toBe("precondition_failed");
    }
    const missing = submissionPlan({ approval: undefined });
    expect(
      codeOf(() => assertCourseSubmissionApprovalBinding(missing, ACTOR)),
    ).toBe("precondition_failed");
    expect(
      messageOf(() => assertCourseSubmissionApprovalBinding(missing, ACTOR)),
    ).toBe("提交计划尚未批准");
  });

  it("rejects revision or plan digest drift", () => {
    for (const revision of [1, 3]) {
      expect(
        codeOf(() =>
          assertCourseSubmissionApprovalBinding(
            submissionPlan({ revision }),
            ACTOR,
          ),
        ),
      ).toBe("stale_approval");
    }
    expect(
      codeOf(() =>
        assertCourseSubmissionApprovalBinding(
          submissionPlan({ plan_digest: "other-plan-digest" }),
          ACTOR,
        ),
      ),
    ).toBe("stale_approval");
  });

  it("rejects old approvals lacking raised fields and wrong actors", () => {
    expect(
      codeOf(() =>
        assertCourseSubmissionApprovalBinding(
          submissionPlan({ approval: OLD_SUBMISSION_APPROVAL }),
          ACTOR,
        ),
      ),
    ).toBe("stale_approval");
    expect(
      codeOf(() =>
        assertCourseSubmissionApprovalBinding(submissionPlan(), {
          actor_id: ACTOR.actor_id,
          surface: "paired_device",
        }),
      ),
    ).toBe("actor_mismatch");
  });

  it("rejects approvals without a policy version as stale", () => {
    const { policy_version: _omitted, ...unversioned } = SUBMISSION_APPROVAL;
    expect(
      codeOf(() =>
        assertCourseSubmissionApprovalBinding(
          submissionPlan({ approval: unversioned }),
          ACTOR,
        ),
      ),
    ).toBe("stale_approval");
  });

  it("rejects approvals bound to a different policy version", () => {
    expect(
      codeOf(() =>
        assertCourseSubmissionApprovalBinding(
          submissionPlan({
            approval: {
              ...SUBMISSION_APPROVAL,
              policy_version: EMBEDDED_APPROVAL_POLICY_VERSION + 1,
            },
          }),
          ACTOR,
        ),
      ),
    ).toBe("approval_invalidated");
  });
});

describe("assertCourseApprovalAccountBinding", () => {
  const account = { subject_ref: SUBJECT, consent_version: 1 };

  it("accepts matching subject and consent", () => {
    expect(
      codeOf(() =>
        assertCourseApprovalAccountBinding(UPLOAD_APPROVAL, account),
      ),
    ).toBe("no-error");
    expect(
      codeOf(() =>
        assertCourseApprovalAccountBinding(SUBMISSION_APPROVAL, account),
      ),
    ).toBe("no-error");
  });

  it("reports subject drift and consent drift with distinct codes", () => {
    expect(
      codeOf(() =>
        assertCourseApprovalAccountBinding(UPLOAD_APPROVAL, {
          ...account,
          subject_ref: makeObjectRef("account_subject", "object_2"),
        }),
      ),
    ).toBe("account_subject_mismatch");
    expect(
      codeOf(() =>
        assertCourseApprovalAccountBinding(UPLOAD_APPROVAL, {
          ...account,
          consent_version: 2,
        }),
      ),
    ).toBe("consent_missing");
  });

  it("rejects old approvals that lack raised fields", () => {
    expect(
      codeOf(() =>
        assertCourseApprovalAccountBinding(OLD_UPLOAD_APPROVAL, account),
      ),
    ).toBe("stale_approval");
  });
});

describe("assertCourseApprovalUnexpired", () => {
  it("accepts a future deadline", () => {
    expect(
      codeOf(() => assertCourseApprovalUnexpired(EXPIRES_AT, NOW, "上传")),
    ).toBe("no-error");
  });

  it("treats the exact deadline as expired", () => {
    expect(
      codeOf(() =>
        assertCourseApprovalUnexpired(EXPIRES_AT, EXPIRES_AT, "上传"),
      ),
    ).toBe("approval_expired");
    expect(
      messageOf(() =>
        assertCourseApprovalUnexpired(EXPIRES_AT, EXPIRES_AT, "上传"),
      ),
    ).toBe("上传批准已过期，请重新批准");
  });

  it("keeps the subject-specific message and fails closed on invalid times", () => {
    expect(
      messageOf(() =>
        assertCourseApprovalUnexpired("2026-11-13T00:00:00.000Z", NOW, "提交"),
      ),
    ).toBe("提交批准已过期，请重新批准");
    expect(
      codeOf(() => assertCourseApprovalUnexpired("not-a-date", NOW, "上传")),
    ).toBe("approval_expired");
    expect(
      codeOf(() => assertCourseApprovalUnexpired(EXPIRES_AT, "not-a-date", "提交")),
    ).toBe("approval_expired");
  });
});
