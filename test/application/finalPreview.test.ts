/**
 * E1-d-31：四类台账共用的只读最终预览。
 *
 * 覆盖计划内容、批准上下文与执行状态；确认只读、不调用连接器、不重发，
 * 输出不含 nonce 或私有对象引用，且未解锁/非本机 actor 失败关闭。
 */

import { afterEach, describe, expect, it } from "vitest";
import type { PreparedAction } from "../../src/application/actionService.js";
import { EMBEDDED_APPROVAL_POLICY_VERSION } from "../../src/contracts/action.js";
import type {
  AccountConnection,
  ActionApproval,
  ActionPlan,
} from "../../src/contracts/action.js";
import type {
  CourseSubmissionDispatch,
  CourseSubmissionPlan,
  CourseUploadDispatch,
  CourseUploadPlan,
} from "../../src/contracts/course.js";
import type { ObjectRef } from "../../src/contracts/common.js";
import type { ConnectorService } from "../../src/contracts/connector.js";
import { AppError } from "../../src/contracts/errors.js";
import {
  makeActionRefId,
  makeObjectId,
  makePlanId,
} from "../../src/contracts/ids.js";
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

const SUBJECT_CANARY = "合成邮件：最终预览主题";
const BODY_CANARY = "合成正文：最终预览 CANARY-BODY";
const RECIPIENT_CANARY = "casey-preview@example.test";
const SOCIAL_OBJECT_ID = "synthetic_post_preview_0001";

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
  planId = "upload_preview_plan",
): CourseUploadPlan {
  return {
    plan_id: planId,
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
        name: "synthetic-preview.pdf",
        byte_length: 32,
        digest_sha256: "a".repeat(64),
      },
    ],
    total_bytes: 32,
    snapshot_digest: "b".repeat(64),
    plan_digest: "c".repeat(64),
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
      plan_digest: "c".repeat(64),
      snapshot_digest: "b".repeat(64),
    },
    created_at: NOW,
    updated_at: NOW,
  };
}

function uploadDispatchFixture(
  plan: CourseUploadPlan,
  state: CourseUploadDispatch["state"],
): CourseUploadDispatch {
  return {
    dispatch_id: `upload_dispatch_${plan.plan_id}_0`,
    revision: 1,
    plan_id: plan.plan_id,
    plan_revision: plan.revision,
    file_index: 0,
    file: plan.files[0]!,
    account_id: plan.account_id,
    remote_course_id: plan.remote_course_id,
    remote_assignment_id: plan.remote_assignment_id,
    plan_digest: plan.plan_digest,
    snapshot_digest: plan.snapshot_digest,
    approval_expires_at: FUTURE,
    state,
    recorded_at: NOW,
    updated_at: NOW,
  };
}

function submissionPlanFixture(
  account: AccountConnection,
  nonceRef: ObjectRef,
  mode: CourseSubmissionPlan["mode"] = "first_submission",
  planId = "submit_plan_preview",
): CourseSubmissionPlan {
  const baseline =
    mode === "resubmit"
      ? {
          remote_submission_id: "submission-1",
          workflow_state: "submitted",
          attempt: 1,
        }
      : { remote_submission_id: "none", workflow_state: "unsubmitted" };
  return {
    plan_id: planId,
    revision: 2,
    mode,
    account_id: account.account_id,
    remote_course_id: "course-1",
    remote_assignment_id: "assignment-1",
    assignment: {
      name: "Synthetic Assignment",
      submission_types: ["online_upload"],
      allowed_extensions: ["pdf"],
      published: true,
    },
    baseline,
    ...(mode === "resubmit" ? { supersedes: baseline } : {}),
    files: [
      {
        dispatch_id: "upload_dispatch_preview",
        remote_file_id: "remote_file_preview",
        file: {
          name: "synthetic-preview.pdf",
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

function submissionDispatchFixture(
  plan: CourseSubmissionPlan,
  state: CourseSubmissionDispatch["state"],
): CourseSubmissionDispatch {
  return {
    dispatch_id: `submit_dispatch_${plan.plan_id}`,
    revision: 1,
    plan_id: plan.plan_id,
    plan_revision: plan.revision,
    mode: plan.mode,
    account_id: plan.account_id,
    remote_course_id: plan.remote_course_id,
    remote_assignment_id: plan.remote_assignment_id,
    plan_digest: plan.plan_digest,
    approval_expires_at: FUTURE,
    files: plan.files,
    state,
    recorded_at: NOW,
    updated_at: NOW,
  };
}

describe("E1-d-31 最终预览：邮件", () => {
  it("未批准计划返回完整内容与 pending 执行状态，且不调用连接器", () => {
    const h = harness();
    connectEmail(h);
    const prepared = prepareEmail(h);
    unlock(h);

    const preview = h.workbench.workbench.getFinalPreview(TEST_ACTOR, {
      ledger: "email_action",
      record_id: prepared.view.plan.plan_id,
    });

    expect(preview).toMatchObject({
      ledger: "email_action",
      record_id: prepared.view.plan.plan_id,
      action_type: "email.send",
      plan_revision: prepared.view.plan.revision,
      plan_state: "awaiting_approval",
      canonicalization_version: "email.send.v1",
      account: {
        account_id: EMAIL_ACCOUNT_ID,
        connector_id: "fake-email",
        service: "email",
        state: "active",
        consent_version: 1,
      },
      expires_at: prepared.view.plan.expires_at,
      content: {
        kind: "email",
        target: { kind: "email" },
        visibility: "private",
        payload: {
          kind: "email.send",
          to: [RECIPIENT_CANARY],
          subject: SUBJECT_CANARY,
          body: BODY_CANARY,
        },
        attachments: [],
        not_before: prepared.view.plan.not_before,
        expires_at: prepared.view.plan.expires_at,
      },
      approval: { approval_state: "absent", verdict: "unavailable" },
      execution: {
        plan_state: "awaiting_approval",
        dispatch_started: false,
        verification: "pending",
      },
      evaluated_at: h.clock.now(),
      external_write_attempted: false,
    });
    expect(preview.plan_digest).toMatch(/^[0-9a-f]{64}$/);
    expect(
      preview.content.kind === "email" ? preview.content.preconditions : undefined,
    ).toEqual([
      { kind: "account_active", value: "active" },
      { kind: "subject_matches", value: "matched" },
      { kind: "consent_version", value: "1" },
    ]);
    expect(h.connector.sendCount).toBe(0);
    expect(h.connector.queryCount).toBe(0);
  });

  it("批准与派发后的执行/核验/通知状态来自既有记录，且不会重发", async () => {
    const h = harness();
    connectEmail(h);
    const prepared = prepareEmail(h);
    const approval = approveEmail(h, prepared);
    unlock(h);

    const approved = h.workbench.workbench.getFinalPreview(TEST_ACTOR, {
      ledger: "email_action",
      record_id: prepared.view.plan.plan_id,
    });
    expect(approved.plan_state).toBe("approved");
    expect(approved.approval).toMatchObject({
      approval_state: "issued",
      verdict: "bound",
    });

    await h.actionCenter.actions.dispatch(TEST_ACTOR, {
      plan_id: prepared.view.plan.plan_id,
      expected_revision: approval.plan_revision + 1,
      approval_id: approval.approval_id,
      nonce: prepared.approval_nonce,
    });
    expect(h.connector.sendCount).toBe(1);

    const after = h.workbench.workbench.getFinalPreview(TEST_ACTOR, {
      ledger: "email_action",
      record_id: prepared.view.plan.plan_id,
    });
    expect(after.plan_state).toBe("succeeded");
    expect(after.execution).toMatchObject({
      plan_state: "succeeded",
      dispatch_started: true,
      verification: "verified",
    });
    expect(["pending", "delivered"]).toContain(after.execution.notification);
    expect(after.approval.approval_state).toBe("consumed");
    expect(h.connector.sendCount).toBe(1);
  });

  it("批准上下文与输出不包含 nonce、主体引用或摘要对象标识", () => {
    const h = harness();
    connectEmail(h);
    const prepared = prepareEmail(h);
    approveEmail(h, prepared);
    unlock(h);

    const preview = h.workbench.workbench.getFinalPreview(TEST_ACTOR, {
      ledger: "email_action",
      record_id: prepared.view.plan.plan_id,
    });

    const serialized = JSON.stringify(preview);
    expect(serialized).not.toContain(prepared.approval_nonce);
    expect(serialized).not.toContain(
      prepared.view.plan.account_subject_ref.object_id,
    );
    expect(serialized).not.toContain(
      prepared.view.plan.payload_digest_ref.object_id,
    );
    expect(serialized).not.toContain(
      prepared.view.plan.payload_ref.object_id,
    );
    expect(serialized).not.toContain(
      prepared.view.plan.approval_nonce_ref.object_id,
    );
    expect(h.connector.sendCount).toBe(0);
    expect(h.connector.queryCount).toBe(0);
  });

  it("载荷与计划摘要不一致时失败关闭", () => {
    const h = harness();
    connectEmail(h);
    const prepared = prepareEmail(h);
    const account = h.store.read((tx) =>
      tx.findAccount(EMAIL_ACCOUNT_ID),
    );
    expect(account).toBeDefined();
    const digestRef = h.store.transaction(
      (tx) =>
        tx.insertObject(
          {
            object_id: makeObjectId(h.ids.next("object")),
            object_kind: "action_digest",
            sensitivity: "private",
            generation: 1,
            content: "0".repeat(64),
          },
          NOW,
        ).ref,
    );
    const mismatched: ActionPlan = {
      ...prepared.view.plan,
      plan_id: makePlanId("plan_preview_mismatch"),
      operation_id: "op_preview_mismatch",
      safe_ref: makeActionRefId("action_ref_preview_mismatch"),
      payload_digest_ref: digestRef,
    };
    h.store.transaction((tx) => tx.insertActionPlan(mismatched));
    unlock(h);

    expectCode(
      () =>
        h.workbench.workbench.getFinalPreview(TEST_ACTOR, {
          ledger: "email_action",
          record_id: mismatched.plan_id,
        }),
      "payload_digest_mismatch",
    );
    expect(h.connector.sendCount).toBe(0);
    expect(h.connector.queryCount).toBe(0);
  });
});

describe("E1-d-31 最终预览：社交", () => {
  it("返回平台、目标、可见范围与载荷摘要；执行状态来自派发记录", async () => {
    const h = harness();
    connectSocial(h);
    const prepared = prepareSocial(h);
    unlock(h);

    const pending = h.workbench.workbench.getFinalPreview(TEST_ACTOR, {
      ledger: "social_react",
      record_id: prepared.plan_id,
    });
    expect(pending).toMatchObject({
      ledger: "social_react",
      action_type: "social.react",
      plan_state: "prepared",
      plan_digest: prepared.payload_digest,
      canonicalization_version: "social.react.v1",
      expires_at: prepared.expires_at,
      content: {
        kind: "social",
        platform: "fake-social",
        target: { object_kind: "post", object_id: SOCIAL_OBJECT_ID },
        visibility: "private",
        payload: {
          kind: "social.react",
          reaction: "like",
          desired_state: "present",
        },
      },
      approval: { approval_state: "absent", verdict: "unavailable" },
      execution: {
        plan_state: "prepared",
        dispatch_started: false,
        verification: "pending",
      },
    });

    const approved = h.social.reactions.approve(TEST_ACTOR, {
      plan_id: prepared.plan_id,
      expected_revision: prepared.revision,
    });
    const preparedView = h.workbench.workbench.getFinalPreview(TEST_ACTOR, {
      ledger: "social_react",
      record_id: prepared.plan_id,
    });
    expect(preparedView.approval).toMatchObject({
      approval_state: "local_approved",
      verdict: "bound",
    });
    const outcome = await h.social.reactions.dispatch(TEST_ACTOR, {
      plan_id: approved.plan_id,
      expected_revision: approved.revision,
    });
    expect(outcome.dispatch.state).toBe("succeeded");
    expect(h.socialConnector.reactCount).toBe(1);

    const after = h.workbench.workbench.getFinalPreview(TEST_ACTOR, {
      ledger: "social_react",
      record_id: prepared.plan_id,
    });
    expect(after.plan_state).toBe("succeeded");
    expect(after.approval).toMatchObject({
      approval_state: "consumed",
      verdict: "unavailable",
    });
    expect(after.execution).toEqual({
      plan_state: "succeeded",
      dispatch_state: "succeeded",
      dispatch_started: true,
      verification: outcome.dispatch.verification,
      notification: "pending",
    });
    expect(h.socialConnector.reactCount).toBe(1);
  });
});

describe("E1-d-31 最终预览：课程", () => {
  it("上传计划返回文件快照与批准期限，派发意图据此报告 inconclusive", () => {
    const h = harness();
    const account = insertCourseAccount(h);
    const nonceRef = insertNonce(h);
    const plan = uploadPlanFixture(account, nonceRef);
    h.store.transaction((tx) => {
      tx.insertCourseUploadPlan(plan);
      tx.insertCourseUploadDispatch(
        uploadDispatchFixture(plan, "intent_recorded"),
      );
    });
    unlock(h);

    const preview = h.workbench.workbench.getFinalPreview(TEST_ACTOR, {
      ledger: "course_upload",
      record_id: plan.plan_id,
    });
    expect(preview).toMatchObject({
      ledger: "course_upload",
      action_type: "course.upload",
      plan_state: "approved",
      plan_digest: plan.plan_digest,
      expires_at: FUTURE,
      account: {
        account_id: CANVAS_ACCOUNT_ID,
        service: "course",
        state: "active",
      },
      content: {
        kind: "course_upload",
        remote_course_id: "course-1",
        remote_assignment_id: "assignment-1",
        files: plan.files,
        total_bytes: 32,
        snapshot_digest: plan.snapshot_digest,
      },
      approval: { approval_state: "local_approved", verdict: "bound" },
      execution: {
        plan_state: "approved",
        dispatch_state: "intent_recorded",
        dispatch_started: true,
        verification: "inconclusive",
        notification: "not_applicable",
      },
    });
    expect(
      preview.content.kind === "course_upload"
        ? preview.content.assignment.name
        : undefined,
    ).toBe("Synthetic Assignment");
  });

  it("首次提交与重交使用各自动作名，重交保留被替代的远端基线", () => {
    const h = harness();
    const account = insertCourseAccount(h);
    const nonceRef = insertNonce(h);
    const submit = submissionPlanFixture(account, nonceRef);
    const resubmit = submissionPlanFixture(
      account,
      nonceRef,
      "resubmit",
      "submit_plan_preview_resubmit",
    );
    h.store.transaction((tx) => {
      tx.insertCourseSubmissionPlan(submit);
      tx.insertCourseSubmissionPlan(resubmit);
    });
    unlock(h);

    const first = h.workbench.workbench.getFinalPreview(TEST_ACTOR, {
      ledger: "course_submission",
      record_id: submit.plan_id,
    });
    expect(first.action_type).toBe("course.submit");
    expect(first.content).toMatchObject({
      kind: "course_submission",
      mode: "first_submission",
      baseline: { remote_submission_id: "none" },
      files: submit.files,
    });
    expect(
      first.content.kind === "course_submission"
        ? first.content.supersedes
        : undefined,
    ).toBeUndefined();

    const second = h.workbench.workbench.getFinalPreview(TEST_ACTOR, {
      ledger: "course_submission",
      record_id: resubmit.plan_id,
    });
    expect(second.action_type).toBe("course.resubmit");
    expect(second.content).toMatchObject({
      kind: "course_submission",
      mode: "resubmit",
      supersedes: {
        remote_submission_id: "submission-1",
        workflow_state: "submitted",
        attempt: 1,
      },
    });
  });

  it("提交派发记录未结算时报告 intent 且不产生外部写入", () => {
    const h = harness();
    const account = insertCourseAccount(h);
    const nonceRef = insertNonce(h);
    const plan = submissionPlanFixture(account, nonceRef);
    h.store.transaction((tx) => {
      tx.insertCourseSubmissionPlan(plan);
      tx.insertCourseSubmissionDispatch(
        submissionDispatchFixture(plan, "intent_recorded"),
      );
    });
    unlock(h);

    const preview = h.workbench.workbench.getFinalPreview(TEST_ACTOR, {
      ledger: "course_submission",
      record_id: plan.plan_id,
    });
    expect(preview.execution).toEqual({
      plan_state: "approved",
      dispatch_state: "intent_recorded",
      dispatch_started: true,
      verification: "inconclusive",
      notification: "not_applicable",
    });
    expect(preview.external_write_attempted).toBe(false);
    expect(h.connector.sendCount).toBe(0);
  });
});

describe("E1-d-31 最终预览：入口边界", () => {
  it("未解锁、其他 actor 或缺失目标都失败关闭", () => {
    const h = harness();
    connectEmail(h);
    const prepared = prepareEmail(h);

    expectCode(
      () =>
        h.workbench.workbench.getFinalPreview(TEST_ACTOR, {
          ledger: "email_action",
          record_id: prepared.view.plan.plan_id,
        }),
      "unauthenticated",
    );

    unlock(h);
    expectCode(
      () =>
        h.workbench.workbench.getFinalPreview(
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
        h.workbench.workbench.getFinalPreview(
          {
            actor_id: "test-paired-device",
            surface: "paired_device",
            verified: true,
          },
          { ledger: "email_action", record_id: prepared.view.plan.plan_id },
        ),
      "forbidden",
    );
    expectCode(
      () =>
        h.workbench.workbench.getFinalPreview(TEST_ACTOR, {
          ledger: "email_action",
          record_id: "plan_missing",
        }),
      "precondition_failed",
    );
    expect(h.connector.sendCount).toBe(0);
    expect(h.connector.queryCount).toBe(0);
  });

  it("拒绝非严格输入，避免 safe_ref 或跨台账代查", () => {
    const h = harness();
    connectEmail(h);
    const prepared = prepareEmail(h);
    approveEmail(h, prepared);
    unlock(h);

    expectCode(
      () =>
        h.workbench.workbench.getFinalPreview(TEST_ACTOR, {
          ledger: "social_react",
          record_id: prepared.view.plan.plan_id,
        }),
      "precondition_failed",
    );
    expectCode(
      () =>
        h.workbench.workbench.getFinalPreview(TEST_ACTOR, {
          ledger: "email_action",
          record_id: prepared.view.plan.safe_ref,
        }),
      "invalid_request",
    );
    expectCode(
      () =>
        h.workbench.workbench.getFinalPreview(TEST_ACTOR, {
          ledger: "email_action",
          record_id: prepared.view.plan.plan_id,
          extra: true,
        }),
      "invalid_request",
    );
  });
});
