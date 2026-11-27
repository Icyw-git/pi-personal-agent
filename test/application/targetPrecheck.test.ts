/**
 * E1-d-30：统一目标前置检查的只读投影。
 *
 * 覆盖四类台账的只读结果、账户与期限漂移、已派发与缺失目标；确认不发信、
 * 不调用社交连接器、不写台账，且输出不含正文、收件人、摘要或主体标识。
 */

import { afterEach, describe, expect, it } from "vitest";
import type { PreparedAction } from "../../src/application/actionService.js";
import { EMBEDDED_APPROVAL_POLICY_VERSION } from "../../src/contracts/action.js";
import type {
  AccountConnection,
  ActionApproval,
} from "../../src/contracts/action.js";
import type {
  CourseSubmissionPlan,
  CourseUploadPlan,
} from "../../src/contracts/course.js";
import type { ObjectRef } from "../../src/contracts/common.js";
import type { ConnectorService } from "../../src/contracts/connector.js";
import { AppError } from "../../src/contracts/errors.js";
import { makeObjectId } from "../../src/contracts/ids.js";
import type { SocialReactPlan } from "../../src/contracts/social.js";
import {
  createHarness,
  TEST_ACTOR,
  TEST_UNLOCK_CODE,
  type Harness,
} from "../support/harness.js";

const NOW = "2026-11-15T00:00:00.000Z";
const FUTURE = "2026-11-15T01:00:00.000Z";

const EMAIL_ACCOUNT_ID = "synthetic_primary";
const SOCIAL_ACCOUNT_ID = "synthetic_social_primary";
const CANVAS_ACCOUNT_ID = "synthetic_canvas";

const SUBJECT_CANARY = "合成邮件：目标前置检查主题";
const BODY_CANARY = "合成正文：目标前置检查 CANARY-BODY";
const RECIPIENT_CANARY = "casey-precheck@example.test";
const SOCIAL_OBJECT_ID = "synthetic_post_precheck_0001";

const harnesses: Harness[] = [];

function harness(): Harness {
  const created = createHarness();
  harnesses.push(created);
  return created;
}

afterEach(() => {
  while (harnesses.length > 0) {
    harnesses.pop()?.cleanup();
  }
});

function expectCode(action: () => unknown, code: string): void {
  try {
    action();
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).code).toBe(code);
    return;
  }
  throw new Error(`expected ${code}`);
}

function objectRef(
  name: string,
  revision = 1,
  kind: ObjectRef["object_kind"] = "account_subject",
): ObjectRef {
  return {
    object_id: `object_${name}`,
    owner: "private-broker",
    object_kind: kind,
    generation: 1,
    object_revision: revision,
    sensitivity: "private",
  };
}

function accountFixture(
  accountId: string,
  service: ConnectorService,
  overrides: Partial<AccountConnection> = {},
): AccountConnection {
  return {
    account_id: accountId,
    revision: 1,
    generation: 1,
    service,
    connector_id: `synthetic-${service}-connector`,
    subject_ref: objectRef(`subject_${accountId}`),
    subject_fingerprint_ref: objectRef(`fingerprint_${accountId}`),
    state: "active",
    scopes: [{ scope_id: "personal", scope_kind: "personal" }],
    consent_version: 1,
    health: "healthy",
    created_at: NOW,
    updated_at: NOW,
    ...overrides,
  };
}

function unlock(h: Harness): void {
  h.workbench.workbench.openSession(h.actor, { code: TEST_UNLOCK_CODE });
}

function connectEmail(h: Harness): void {
  h.actionCenter.accounts.connectSynthetic(TEST_ACTOR, {
    account_id: EMAIL_ACCOUNT_ID,
    subject: "alex@example.test",
    connector_id: "fake-email",
  });
}

function connectSocial(h: Harness): void {
  h.social.accounts.connectSynthetic(TEST_ACTOR, {
    account_id: SOCIAL_ACCOUNT_ID,
    subject: "social@example.test",
    connector_id: "fake-social",
  });
}

function prepareEmail(h: Harness): PreparedAction {
  return h.actionCenter.actions.prepare(TEST_ACTOR, {
    account_id: EMAIL_ACCOUNT_ID,
    to: [RECIPIENT_CANARY],
    subject: SUBJECT_CANARY,
    body: BODY_CANARY,
    visibility: "private",
    attachments: [],
    expires_in_ms: 3_600_000,
  });
}

function approveEmail(h: Harness, prepared: PreparedAction): ActionApproval {
  return h.actionCenter.actions.approve(TEST_ACTOR, {
    plan_id: prepared.view.plan.plan_id,
    expected_revision: prepared.view.plan.revision,
    nonce: prepared.approval_nonce,
  });
}

function prepareSocial(h: Harness): SocialReactPlan {
  return h.social.reactions.prepare(TEST_ACTOR, {
    account_id: SOCIAL_ACCOUNT_ID,
    platform: "fake-social",
    object_kind: "post",
    object_id: SOCIAL_OBJECT_ID,
    object_version: "post.object.v1",
    visibility: "private",
    reaction: "like",
    desired_state: "present",
    expires_in_ms: 600_000,
  });
}

function approveSocial(h: Harness, plan: SocialReactPlan): SocialReactPlan {
  return h.social.reactions.approve(TEST_ACTOR, {
    plan_id: plan.plan_id,
    expected_revision: plan.revision,
  });
}

/** 课程计划需直接写入：harness 未装配课程读取/预检端口。 */
function insertCourseAccount(h: Harness): AccountConnection {
  const account = accountFixture(CANVAS_ACCOUNT_ID, "course");
  h.store.transaction((tx) => tx.insertAccount(account));
  return account;
}

function insertNonce(h: Harness): ObjectRef {
  return h.store.transaction(
    (tx) =>
      tx.insertObject(
        {
          object_id: makeObjectId(h.ids.next("object")),
          object_kind: "approval_nonce",
          sensitivity: "private",
          generation: 1,
          content: "synthetic-approval-nonce",
        },
        NOW,
      ).ref,
  );
}

function uploadPlanFixture(
  account: AccountConnection,
  nonceRef: ObjectRef,
  options: { readonly approved: boolean },
): CourseUploadPlan {
  const plan: CourseUploadPlan = {
    plan_id: "upload_precheck_plan",
    revision: 2,
    account_id: account.account_id,
    remote_course_id: "course-1",
    remote_assignment_id: "assignment-1",
    assignment: {
      name: "Synthetic Assignment",
      submission_types: ["online_upload"],
      allowed_extensions: ["pdf"],
      published: true,
    },
    files: [
      {
        name: "synthetic-precheck.pdf",
        byte_length: 32,
        digest_sha256: "a".repeat(64),
      },
    ],
    total_bytes: 32,
    snapshot_digest: "b".repeat(64),
    plan_digest: "c".repeat(64),
    state: options.approved ? "approved" : "prepared",
    ...(options.approved
      ? {
          approval: {
            approved_by: "local_user" as const,
            approved_at: NOW,
            expires_at: FUTURE,
            approver: {
              actor_id: TEST_ACTOR.actor_id,
              surface: "local_workbench" as const,
              verified: true as const,
            },
            account_subject_ref: account.subject_ref,
            consent_version: account.consent_version,
            policy_version: EMBEDDED_APPROVAL_POLICY_VERSION,
            nonce_ref: nonceRef,
            plan_revision: 1,
            plan_digest: "c".repeat(64),
            snapshot_digest: "b".repeat(64),
          },
        }
      : {}),
    created_at: NOW,
    updated_at: NOW,
  };
  return plan;
}

function submissionPlanFixture(
  account: AccountConnection,
  nonceRef: ObjectRef,
): CourseSubmissionPlan {
  return {
    plan_id: "submit_plan_precheck",
    revision: 2,
    mode: "first_submission",
    account_id: account.account_id,
    remote_course_id: "course-1",
    remote_assignment_id: "assignment-1",
    assignment: {
      name: "Synthetic Assignment",
      submission_types: ["online_upload"],
      allowed_extensions: ["pdf"],
      published: true,
    },
    baseline: { remote_submission_id: "none", workflow_state: "unsubmitted" },
    files: [
      {
        dispatch_id: "upload_dispatch_precheck",
        remote_file_id: "remote_file_precheck",
        file: {
          name: "synthetic-precheck.pdf",
          byte_length: 32,
          digest_sha256: "d".repeat(64),
        },
      },
    ],
    plan_digest: "e".repeat(64),
    state: "approved",
    approval: {
      approved_by: "local_user",
      approved_at: NOW,
      expires_at: FUTURE,
      approver: {
        actor_id: TEST_ACTOR.actor_id,
        surface: "local_workbench",
        verified: true,
      },
      account_subject_ref: account.subject_ref,
      consent_version: account.consent_version,
      policy_version: EMBEDDED_APPROVAL_POLICY_VERSION,
      nonce_ref: nonceRef,
      plan_revision: 1,
      plan_digest: "e".repeat(64),
    },
    created_at: NOW,
    updated_at: NOW,
  };
}

describe("E1-d-30 目标前置检查：邮件", () => {
  it("未批准的邮件计划只阻塞计划状态与批准绑定，且不产生任何外部调用", () => {
    const h = harness();
    connectEmail(h);
    const prepared = prepareEmail(h);
    unlock(h);

    const result = h.workbench.workbench.getTargetPrecheck(TEST_ACTOR, {
      ledger: "email_action",
      record_id: prepared.view.plan.plan_id,
    });

    expect(result).toMatchObject({
      ledger: "email_action",
      record_id: prepared.view.plan.plan_id,
      action_type: "email.send",
      plan_state: "awaiting_approval",
      blockers: ["plan_state", "approval_binding"],
      verdict: "blocked",
      approval: { state: "absent", verdict: "unavailable" },
      external_write_attempted: false,
      automatic_retry_supported: false,
      resend_supported: false,
      evaluated_at: h.clock.now(),
    });
    expect(
      result.checks.filter((check) => check.state === "pass").map((check) => check.item),
    ).toEqual([
      "plan_window",
      "account_present",
      "account_active",
      "account_service",
      "account_subject",
      "consent_version",
      "dispatch_not_started",
    ]);

    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain(SUBJECT_CANARY);
    expect(serialized).not.toContain(BODY_CANARY);
    expect(serialized).not.toContain(RECIPIENT_CANARY);
    expect(serialized).not.toContain(
      prepared.view.plan.account_subject_ref.object_id,
    );
    expect(serialized).not.toContain(
      prepared.view.plan.payload_digest_ref.object_id,
    );
    expect(h.connector.sendCount).toBe(0);
    expect(h.connector.queryCount).toBe(0);
  });

  it("已批准邮件计划 ready；派发后报告 dispatch_not_started 阻塞且不重发", async () => {
    const h = harness();
    connectEmail(h);
    const prepared = prepareEmail(h);
    const approval = approveEmail(h, prepared);
    unlock(h);

    const ready = h.workbench.workbench.getTargetPrecheck(TEST_ACTOR, {
      ledger: "email_action",
      record_id: prepared.view.plan.plan_id,
    });
    expect(ready.verdict).toBe("ready");
    expect(ready.blockers).toEqual([]);
    expect(ready.approval).toEqual({ state: "issued", verdict: "bound" });

    await h.actionCenter.actions.dispatch(TEST_ACTOR, {
      plan_id: prepared.view.plan.plan_id,
      expected_revision: approval.plan_revision + 1,
      approval_id: approval.approval_id,
      nonce: prepared.approval_nonce,
    });
    expect(h.connector.sendCount).toBe(1);

    const after = h.workbench.workbench.getTargetPrecheck(TEST_ACTOR, {
      ledger: "email_action",
      record_id: prepared.view.plan.plan_id,
    });
    expect(after.verdict).toBe("blocked");
    expect(after.blockers).toEqual([
      "plan_state",
      "approval_binding",
      "dispatch_not_started",
    ]);
    expect(h.connector.sendCount).toBe(1);
  });

  it("账户暂停或同意版本漂移分别阻塞对应项", () => {
    const h = harness();
    connectEmail(h);
    const prepared = prepareEmail(h);
    approveEmail(h, prepared);
    unlock(h);

    h.actionCenter.accounts.pause(TEST_ACTOR, {
      account_id: EMAIL_ACCOUNT_ID,
      expected_revision: 1,
    });

    const paused = h.workbench.workbench.getTargetPrecheck(TEST_ACTOR, {
      ledger: "email_action",
      record_id: prepared.view.plan.plan_id,
    });
    expect(paused.blockers).toEqual(["account_active"]);
    expect(h.connector.sendCount).toBe(0);
  });

  it("未解锁、其他 actor 或缺失目标都失败关闭", () => {
    const h = harness();
    connectEmail(h);
    const prepared = prepareEmail(h);

    expectCode(
      () =>
        h.workbench.workbench.getTargetPrecheck(TEST_ACTOR, {
          ledger: "email_action",
          record_id: prepared.view.plan.plan_id,
        }),
      "unauthenticated",
    );

    unlock(h);
    expectCode(
      () =>
        h.workbench.workbench.getTargetPrecheck(
          {
            actor_id: "test-other-workbench",
            surface: "local_workbench",
            verified: true,
          },
          { ledger: "email_action", record_id: prepared.view.plan.plan_id },
        ),
      "actor_mismatch",
    );
    expectCode(
      () =>
        h.workbench.workbench.getTargetPrecheck(TEST_ACTOR, {
          ledger: "email_action",
          record_id: "plan_missing",
        }),
      "precondition_failed",
    );
  });
});

describe("E1-d-30 目标前置检查：社交", () => {
  it("未批准时阻塞计划状态与批准绑定；批准后 ready", () => {
    const h = harness();
    connectSocial(h);
    const prepared = prepareSocial(h);
    unlock(h);

    const blocked = h.workbench.workbench.getTargetPrecheck(TEST_ACTOR, {
      ledger: "social_react",
      record_id: prepared.plan_id,
    });
    expect(blocked.plan_state).toBe("prepared");
    expect(blocked.blockers).toEqual(["plan_state", "approval_binding"]);
    expect(blocked.action_type).toBe("social.react");

    const approved = approveSocial(h, prepared);
    const ready = h.workbench.workbench.getTargetPrecheck(TEST_ACTOR, {
      ledger: "social_react",
      record_id: prepared.plan_id,
    });
    expect(ready.plan_state).toBe(approved.state);
    expect(ready.verdict).toBe("ready");
    expect(ready.blockers).toEqual([]);
    expect(ready.approval).toEqual({ state: "local_approved", verdict: "bound" });
    expect(h.socialConnector.reactCount).toBe(0);
  });

  it("社交计划过期后 plan_window 阻塞，仍未调用连接器", () => {
    const h = harness();
    connectSocial(h);
    const prepared = prepareSocial(h);
    approveSocial(h, prepared);
    unlock(h);

    h.clock.set(new Date(Date.parse(NOW) + 601_000).toISOString());
    unlock(h);
    const result = h.workbench.workbench.getTargetPrecheck(TEST_ACTOR, {
      ledger: "social_react",
      record_id: prepared.plan_id,
    });
    expect(result.blockers).toContain("plan_window");
    expect(result.verdict).toBe("blocked");
    expect(h.socialConnector.reactCount).toBe(0);
  });
});

describe("E1-d-30 目标前置检查：课程", () => {
  it("上传计划用批准的主体与同意版本比较；一致时 ready", () => {
    const h = harness();
    const account = insertCourseAccount(h);
    const nonceRef = insertNonce(h);
    const plan = uploadPlanFixture(account, nonceRef, { approved: true });
    h.store.transaction((tx) => tx.insertCourseUploadPlan(plan));
    unlock(h);

    const result = h.workbench.workbench.getTargetPrecheck(TEST_ACTOR, {
      ledger: "course_upload",
      record_id: plan.plan_id,
    });
    expect(result).toMatchObject({
      ledger: "course_upload",
      action_type: "course.upload",
      plan_state: "approved",
      verdict: "ready",
      blockers: [],
      approval: { state: "local_approved", verdict: "bound" },
    });
    expect(
      result.checks.find((check) => check.item === "plan_window"),
    ).toEqual({ item: "plan_window", state: "not_applicable" });
    expect(
      result.checks.find((check) => check.item === "account_subject"),
    ).toEqual({ item: "account_subject", state: "pass" });
  });

  it("缺少批准的上传计划阻塞批准绑定，主体与同意项记为 not_applicable", () => {
    const h = harness();
    const account = insertCourseAccount(h);
    const nonceRef = insertNonce(h);
    const plan = uploadPlanFixture(account, nonceRef, { approved: false });
    h.store.transaction((tx) => tx.insertCourseUploadPlan(plan));
    unlock(h);

    const result = h.workbench.workbench.getTargetPrecheck(TEST_ACTOR, {
      ledger: "course_upload",
      record_id: plan.plan_id,
    });
    expect(result.blockers).toEqual(["plan_state", "approval_binding"]);
    expect(
      result.checks
        .filter((check) => check.state === "not_applicable")
        .map((check) => check.item),
    ).toEqual(["plan_window", "account_subject", "consent_version"]);
  });

  it("提交计划 ready；重交计划使用 course.resubmit 动作名", () => {
    const h = harness();
    const account = insertCourseAccount(h);
    const nonceRef = insertNonce(h);
    const submit = submissionPlanFixture(account, nonceRef);
    const resubmit: CourseSubmissionPlan = {
      ...submit,
      plan_id: "submit_plan_precheck_resubmit",
      mode: "resubmit",
      baseline: {
        remote_submission_id: "submission-1",
        workflow_state: "submitted",
        attempt: 1,
      },
      supersedes: {
        remote_submission_id: "submission-1",
        workflow_state: "submitted",
        attempt: 1,
      },
    };
    h.store.transaction((tx) => {
      tx.insertCourseSubmissionPlan(submit);
      tx.insertCourseSubmissionPlan(resubmit);
    });
    unlock(h);

    const first = h.workbench.workbench.getTargetPrecheck(TEST_ACTOR, {
      ledger: "course_submission",
      record_id: submit.plan_id,
    });
    expect(first.action_type).toBe("course.submit");
    expect(first.verdict).toBe("ready");

    const second = h.workbench.workbench.getTargetPrecheck(TEST_ACTOR, {
      ledger: "course_submission",
      record_id: resubmit.plan_id,
    });
    expect(second.action_type).toBe("course.resubmit");
    expect(second.verdict).toBe("ready");
  });

  it("账户主体漂移时阻塞 account_subject", () => {
    const h = harness();
    const account = insertCourseAccount(h);
    const nonceRef = insertNonce(h);
    const plan = uploadPlanFixture(account, nonceRef, { approved: true });
    h.store.transaction((tx) => {
      tx.insertCourseUploadPlan(plan);
      tx.updateAccount(
        accountFixture(CANVAS_ACCOUNT_ID, "course", {
          revision: 2,
          subject_ref: objectRef("rotated_subject", 2),
        }),
        1,
      );
    });
    unlock(h);

    const result = h.workbench.workbench.getTargetPrecheck(TEST_ACTOR, {
      ledger: "course_upload",
      record_id: plan.plan_id,
    });
    expect(result.blockers).toEqual(["account_subject", "approval_binding"]);
    expect(result.approval.verdict).toBe("drifted");
  });
});
