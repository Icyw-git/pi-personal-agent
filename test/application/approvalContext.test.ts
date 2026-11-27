/**
 * E1-d-8：统一批准上下文只读投影。
 *
 * 逐台账报告 actor、账户 subject、对象版本、最终载荷、policy/consent、
 * revision、期限与 nonce 的绑定与漂移。投影不创建批准、不派发、不重发，
 * 也不把 social/course 的 local_user 简化为补齐成邮件式批准。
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
  CourseSubmissionPlan,
  CourseUploadPlan,
} from "../../src/contracts/course.js";
import type { ObjectRef } from "../../src/contracts/common.js";
import type { ConnectorService } from "../../src/contracts/connector.js";
import type {
  SocialReactApproval,
  SocialReactPlan,
} from "../../src/contracts/social.js";
import { AppError } from "../../src/contracts/errors.js";
import {
  makeActionRefId,
  makeApprovalId,
  makePlanId,
} from "../../src/contracts/ids.js";
import {
  createHarness,
  TEST_ACTOR,
  TEST_UNLOCK_CODE,
  type Harness,
  type HarnessOptions,
} from "../support/harness.js";

const NOW = "2026-11-15T00:00:00.000Z";
const FUTURE = "2026-11-15T01:00:00.000Z";
const PAST = "2026-11-13T00:00:00.000Z";

const EMAIL_ACCOUNT_ID = "synthetic_primary";
const SOCIAL_ACCOUNT_ID = "synthetic_social_primary";

const SUBJECT_CANARY = "合成邮件：批准上下文主题";
const BODY_CANARY = "合成正文：批准上下文 CANARY-BODY";
const RECIPIENT_CANARY = "casey-approval@example.test";
const SOCIAL_OBJECT_ID = "synthetic_post_approval_0001";
const SOCIAL_OBJECT_VERSION = "post.object.v1";

const OTHER_ACTOR = {
  actor_id: "test-other-workbench",
  surface: "local_workbench" as const,
  verified: true as const,
};

const harnesses: Harness[] = [];

function harness(options: HarnessOptions = {}): Harness {
  const created = createHarness(options);
  harnesses.push(created);
  return created;
}

afterEach(() => {
  while (harnesses.length > 0) {
    harnesses.pop()?.cleanup();
  }
});

function expectCode(action: () => unknown, code: string): AppError {
  try {
    action();
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    const appError = error as AppError;
    expect(appError.code).toBe(code);
    return appError;
  }
  throw new Error(`expected ${code}`);
}

function objectRef(name: string): ObjectRef {
  return {
    object_id: `object_${name}`,
    owner: "private-broker",
    object_kind: "action_payload",
    generation: 1,
    object_revision: 1,
    sensitivity: "private",
  };
}

function accountFixture(
  accountId: string,
  service: ConnectorService,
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
  };
}

/** 直接构造一封已批准计划，`approvalRevision` 用于制造修订漂移。 */
function approvedEmailFixture(options: {
  readonly id: string;
  readonly revision: number;
  readonly approvalRevision: number;
  readonly approvalExpiresAt: string;
}): { readonly plan: ActionPlan; readonly approval: ActionApproval } {
  const subject = objectRef(`subject_${options.id}`);
  const plan: ActionPlan = {
    plan_id: makePlanId(`plan_${options.id}`),
    revision: options.revision,
    operation_id: `operation_${options.id}`,
    safe_ref: makeActionRefId(`action_ref_${options.id}`),
    action_type: "email.send",
    account_id: "synthetic_mail",
    account_subject_ref: subject,
    target: { kind: "email" },
    visibility: "private",
    payload_ref: objectRef(`payload_${options.id}`),
    payload_digest_ref: objectRef(`digest_${options.id}`),
    canonicalization_version: "email.send.v1",
    attachments: [],
    object_version: "email.object.v1",
    preconditions: [],
    policy_version: 1,
    consent_version: 1,
    execution_state: "approved",
    not_before: NOW,
    expires_at: FUTURE,
    approval_nonce_ref: objectRef(`nonce_${options.id}`),
    approval_id: makeApprovalId(`approval_${options.id}`),
    created_at: NOW,
    updated_at: NOW,
  };
  const approval: ActionApproval = {
    approval_id: makeApprovalId(`approval_${options.id}`),
    plan_id: plan.plan_id,
    plan_revision: options.approvalRevision,
    account_subject_ref: subject,
    canonicalization_version: "email.send.v1",
    payload_digest_ref: objectRef(`digest_${options.id}`),
    policy_version: 1,
    consent_version: 1,
    approver: {
      actor_id: TEST_ACTOR.actor_id,
      surface: "local_workbench",
      verified: true,
    },
    user_verification_ref: objectRef(`verification_${options.id}`),
    challenge_binding_ref: objectRef(`binding_${options.id}`),
    nonce_ref: objectRef(`nonce_${options.id}`),
    state: "issued",
    issued_at: NOW,
    expires_at: options.approvalExpiresAt,
  };
  return { plan, approval };
}

function uploadPlanFixture(options: {
  readonly id: string;
  readonly approvalRevision: number;
  readonly approvalExpiresAt: string;
}): CourseUploadPlan {
  const file = {
    name: `synthetic-${options.id}.pdf`,
    byte_length: 32,
    digest_sha256: "a".repeat(64),
  };
  return {
    plan_id: `upload_${options.id}`,
    revision: 2,
    account_id: "synthetic_canvas",
    remote_course_id: "course-1",
    remote_assignment_id: "assignment-1",
    assignment: {
      name: "Synthetic Assignment",
      submission_types: ["online_upload"],
      allowed_extensions: ["pdf"],
      published: true,
    },
    files: [file],
    total_bytes: file.byte_length,
    snapshot_digest: "b".repeat(64),
    plan_digest: "c".repeat(64),
    state: "approved",
    approval: {
      approved_by: "local_user",
      approved_at: NOW,
      expires_at: options.approvalExpiresAt,
      plan_revision: options.approvalRevision,
      plan_digest: "c".repeat(64),
      snapshot_digest: "b".repeat(64),
    },
    created_at: NOW,
    updated_at: NOW,
  };
}

function submissionPlanFixture(options: {
  readonly id: string;
  readonly mode: "first_submission" | "resubmit";
}): CourseSubmissionPlan {
  return {
    plan_id: `submit_plan_${options.id}`,
    revision: 2,
    mode: options.mode,
    account_id: "synthetic_canvas",
    remote_course_id: "course-1",
    remote_assignment_id: "assignment-1",
    assignment: {
      name: "Synthetic Assignment",
      submission_types: ["online_upload"],
      allowed_extensions: ["pdf"],
      published: true,
    },
    baseline:
      options.mode === "resubmit"
        ? { remote_submission_id: "submission-1", workflow_state: "submitted", attempt: 1 }
        : { remote_submission_id: "none", workflow_state: "unsubmitted" },
    files: [
      {
        dispatch_id: `upload_dispatch_${options.id}`,
        remote_file_id: `remote_file_${options.id}`,
        file: {
          name: `synthetic-${options.id}.pdf`,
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
      plan_revision: 1,
      plan_digest: "e".repeat(64),
    },
    created_at: NOW,
    updated_at: NOW,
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

function prepareSocial(h: Harness): SocialReactPlan {
  return h.social.reactions.prepare(TEST_ACTOR, {
    account_id: SOCIAL_ACCOUNT_ID,
    platform: "fake-social",
    object_kind: "post",
    object_id: SOCIAL_OBJECT_ID,
    object_version: SOCIAL_OBJECT_VERSION,
    visibility: "private",
    reaction: "like",
    desired_state: "present",
    expires_in_ms: 600_000,
  });
}

describe("E1-d-8 统一批准上下文：邮件", () => {
  it("邮件批准完整绑定八个字段，且不包含正文、收件人或对象引用", () => {
    const h = harness();
    connectEmail(h);
    const prepared = prepareEmail(h);
    h.actionCenter.actions.approve(TEST_ACTOR, {
      plan_id: prepared.view.plan.plan_id,
      expected_revision: prepared.view.plan.revision,
      nonce: prepared.approval_nonce,
    });
    unlock(h);

    const context = h.workbench.workbench.getApprovalContext(TEST_ACTOR, {
      ledger: "email_action",
      record_id: prepared.view.plan.plan_id,
    });

    expect(context).toMatchObject({
      ledger: "email_action",
      record_id: prepared.view.plan.plan_id,
      action_type: "email.send",
      approval_state: "issued",
      approver_surface: "local_workbench",
      missing_fields: [],
      drifted_fields: [],
      verdict: "bound",
      evaluated_at: h.clock.now(),
    });
    expect(context.approval_expires_at).toBeDefined();
    expect(context.bindings).toEqual([
      { field: "actor", source: "approval", matched: true },
      { field: "account_subject", source: "approval", matched: true },
      { field: "object_version", source: "plan_snapshot", matched: true },
      { field: "payload", source: "approval", matched: true },
      { field: "policy_consent", source: "approval", matched: true },
      { field: "revision", source: "approval", matched: true },
      { field: "expiry", source: "approval", matched: true },
      { field: "nonce", source: "approval", matched: true },
    ]);

    const serialized = JSON.stringify(context);
    expect(serialized).not.toContain(SUBJECT_CANARY);
    expect(serialized).not.toContain(BODY_CANARY);
    expect(serialized).not.toContain(RECIPIENT_CANARY);
    expect(serialized).not.toContain(
      prepared.view.plan.account_subject_ref.object_id,
    );
    expect(serialized).not.toContain(
      prepared.view.plan.payload_digest_ref.object_id,
    );
    expect(serialized).not.toContain(
      prepared.view.plan.approval_nonce_ref.object_id,
    );
    expect(h.connector.sendCount).toBe(0);
    expect(h.connector.queryCount).toBe(0);
  });

  it("修订或载荷摘要漂移时报告 drifted，并保留未缺失字段", () => {
    const h = harness();
    const { plan, approval } = approvedEmailFixture({
      id: "drift",
      revision: 3,
      approvalRevision: 1,
      approvalExpiresAt: FUTURE,
    });
    h.store.transaction((tx) => {
      tx.insertAccount(accountFixture("synthetic_mail", "email"));
      tx.insertActionPlan(plan);
      tx.insertApproval(approval);
    });
    unlock(h);

    const context = h.workbench.workbench.getApprovalContext(TEST_ACTOR, {
      ledger: "email_action",
      record_id: plan.plan_id,
    });

    expect(context.approval_state).toBe("issued");
    expect(context.verdict).toBe("drifted");
    expect(context.drifted_fields).toEqual(["object_version", "revision"]);
    expect(context.missing_fields).toEqual([]);
    expect(context.bindings.find((entry) => entry.field === "payload")).toEqual({
      field: "payload",
      source: "approval",
      matched: true,
    });
  });

  it("批准期限已过报告 expired；消费或作废的批准报告 unavailable", () => {
    const h = harness();
    const expired = approvedEmailFixture({
      id: "expired",
      revision: 2,
      approvalRevision: 1,
      approvalExpiresAt: PAST,
    });
    const consumed = approvedEmailFixture({
      id: "consumed",
      revision: 2,
      approvalRevision: 1,
      approvalExpiresAt: FUTURE,
    });
    h.store.transaction((tx) => {
      tx.insertAccount(accountFixture("synthetic_mail", "email"));
      tx.insertActionPlan(expired.plan);
      tx.insertApproval(expired.approval);
      tx.insertActionPlan(consumed.plan);
      tx.insertApproval({ ...consumed.approval, state: "consumed" });
    });
    unlock(h);

    const expiredContext = h.workbench.workbench.getApprovalContext(TEST_ACTOR, {
      ledger: "email_action",
      record_id: expired.plan.plan_id,
    });
    expect(expiredContext.verdict).toBe("expired");
    expect(expiredContext.drifted_fields).toEqual(["expiry"]);

    const consumedContext = h.workbench.workbench.getApprovalContext(
      TEST_ACTOR,
      { ledger: "email_action", record_id: consumed.plan.plan_id },
    );
    expect(consumedContext.approval_state).toBe("consumed");
    expect(consumedContext.verdict).toBe("unavailable");
  });
});

describe("E1-d-8 统一批准上下文：social 与课程", () => {
  it("未批准的 social 计划返回 unavailable 与全部缺失字段", () => {
    const h = harness();
    connectSocial(h);
    const plan = prepareSocial(h);
    unlock(h);

    const context = h.workbench.workbench.getApprovalContext(TEST_ACTOR, {
      ledger: "social_react",
      record_id: plan.plan_id,
    });

    expect(context.approval_state).toBe("absent");
    expect(context.verdict).toBe("unavailable");
    expect(context.missing_fields).toEqual([
      "actor",
      "account_subject",
      "object_version",
      "payload",
      "policy_consent",
      "revision",
      "expiry",
      "nonce",
    ]);
    expect(context.bindings.every((entry) => entry.source === "none")).toBe(true);
  });

  it("social 批准如实报告 actor/账户/同意、期限与 nonce，全部绑定即为 bound", () => {
    const h = harness();
    connectSocial(h);
    const plan = prepareSocial(h);
    h.social.reactions.approve(TEST_ACTOR, {
      plan_id: plan.plan_id,
      expected_revision: plan.revision,
    });
    unlock(h);

    const context = h.workbench.workbench.getApprovalContext(TEST_ACTOR, {
      ledger: "social_react",
      record_id: plan.plan_id,
    });

    expect(context.approval_state).toBe("local_approved");
    expect(context.approver_surface).toBe("local_workbench");
    expect(typeof context.approval_expires_at).toBe("string");
    expect(context.verdict).toBe("bound");
    expect(context.missing_fields).toEqual([]);
    expect(context.drifted_fields).toEqual([]);
    expect(
      context.bindings.filter((entry) => entry.source !== "none"),
    ).toEqual([
      { field: "actor", source: "approval", matched: true },
      { field: "account_subject", source: "approval", matched: true },
      { field: "object_version", source: "approval", matched: true },
      { field: "payload", source: "approval", matched: true },
      { field: "policy_consent", source: "approval", matched: true },
      { field: "revision", source: "approval", matched: true },
      { field: "expiry", source: "approval", matched: true },
      { field: "nonce", source: "approval", matched: true },
    ]);
    expect(h.socialConnector.reactCount).toBe(0);
    expect(h.socialConnector.queryCount).toBe(0);
  });

  it("E1-d-28：旧 social 批准缺少 nonce 时投影如实报告缺失而不补齐", () => {
    const h = harness();
    connectSocial(h);
    const plan = prepareSocial(h);
    const approved = h.social.reactions.approve(TEST_ACTOR, {
      plan_id: plan.plan_id,
      expected_revision: plan.revision,
    });
    if (approved.approval === undefined) {
      throw new Error("missing approval");
    }
    const approval: SocialReactApproval = {
      approved_by: approved.approval.approved_by,
      approved_at: approved.approval.approved_at,
      approver: approved.approval.approver,
      account_subject_ref: approved.approval.account_subject_ref,
      consent_version: approved.approval.consent_version,
      policy_version: EMBEDDED_APPROVAL_POLICY_VERSION,
      plan_revision: approved.approval.plan_revision,
      payload_digest: approved.approval.payload_digest,
      expires_at: approved.approval.expires_at,
    };
    h.store.transaction((tx) => {
      tx.updateSocialReactPlan(
        { ...approved, approval },
        approved.revision,
      );
    });
    unlock(h);

    const context = h.workbench.workbench.getApprovalContext(TEST_ACTOR, {
      ledger: "social_react",
      record_id: plan.plan_id,
    });
    expect(context.verdict).toBe("incomplete");
    expect(context.missing_fields).toEqual(["nonce"]);
    expect(context.bindings.find((entry) => entry.field === "nonce")).toEqual({
      field: "nonce",
      source: "none",
      matched: false,
    });
  });

  it("E1-d-29：缺少策略版本的旧 social 批准报告 policy_consent 缺失", () => {
    const h = harness();
    connectSocial(h);
    const plan = prepareSocial(h);
    const approved = h.social.reactions.approve(TEST_ACTOR, {
      plan_id: plan.plan_id,
      expected_revision: plan.revision,
    });
    if (approved.approval === undefined) {
      throw new Error("missing approval");
    }
    const { policy_version: _omitted, ...approval } = approved.approval;
    h.store.transaction((tx) => {
      tx.updateSocialReactPlan({ ...approved, approval }, approved.revision);
    });
    unlock(h);

    const context = h.workbench.workbench.getApprovalContext(TEST_ACTOR, {
      ledger: "social_react",
      record_id: plan.plan_id,
    });
    expect(context.verdict).toBe("incomplete");
    expect(context.missing_fields).toEqual(["policy_consent"]);
    expect(
      context.bindings.find((entry) => entry.field === "policy_consent"),
    ).toEqual({
      field: "policy_consent",
      source: "none",
      matched: false,
    });
  });

  it("E1-d-29：策略版本漂移报告 policy_consent 漂移", () => {
    const h = harness();
    connectSocial(h);
    const plan = prepareSocial(h);
    const approved = h.social.reactions.approve(TEST_ACTOR, {
      plan_id: plan.plan_id,
      expected_revision: plan.revision,
    });
    const approval = approved.approval;
    if (approval === undefined) {
      throw new Error("missing approval");
    }
    h.store.transaction((tx) => {
      tx.updateSocialReactPlan(
        {
          ...approved,
          approval: {
            ...approval,
            policy_version: EMBEDDED_APPROVAL_POLICY_VERSION + 1,
          },
        },
        approved.revision,
      );
    });
    unlock(h);

    const context = h.workbench.workbench.getApprovalContext(TEST_ACTOR, {
      ledger: "social_react",
      record_id: plan.plan_id,
    });
    expect(context.verdict).toBe("drifted");
    expect(context.drifted_fields).toEqual(["policy_consent"]);
    expect(
      context.bindings.find((entry) => entry.field === "policy_consent"),
    ).toEqual({
      field: "policy_consent",
      source: "approval",
      matched: false,
    });
  });

  it("课程上传批准绑定期限与摘要，但如实报告 actor/nonce 等缺失", () => {
    const h = harness();
    const plan = uploadPlanFixture({
      id: "ctx_1",
      approvalRevision: 1,
      approvalExpiresAt: FUTURE,
    });
    h.store.transaction((tx) => {
      tx.insertAccount(accountFixture("synthetic_canvas", "course"));
      tx.insertCourseUploadPlan(plan);
    });
    unlock(h);

    const context = h.workbench.workbench.getApprovalContext(TEST_ACTOR, {
      ledger: "course_upload",
      record_id: plan.plan_id,
    });

    expect(context).toMatchObject({
      ledger: "course_upload",
      record_id: plan.plan_id,
      action_type: "course.upload",
      approval_state: "local_approved",
      verdict: "incomplete",
      missing_fields: ["actor", "account_subject", "policy_consent", "nonce"],
      drifted_fields: [],
    });
    expect(context.approval_expires_at).toBe(FUTURE);
    expect(
      context.bindings.filter((entry) => entry.source !== "none"),
    ).toEqual([
      { field: "object_version", source: "approval", matched: true },
      { field: "payload", source: "approval", matched: true },
      { field: "revision", source: "approval", matched: true },
      { field: "expiry", source: "approval", matched: true },
    ]);
  });

  it("已消费的内嵌批准报告 consumed 与 unavailable", () => {
    const h = harness();
    connectSocial(h);
    const socialPlan = prepareSocial(h);
    h.social.reactions.approve(TEST_ACTOR, {
      plan_id: socialPlan.plan_id,
      expected_revision: socialPlan.revision,
    });
    h.store.transaction((tx) => {
      const current = tx.findSocialReactPlan(makePlanId(socialPlan.plan_id));
      if (current === undefined || current.approval === undefined) {
        throw new Error("missing social plan");
      }
      tx.updateSocialReactPlan(
        {
          ...current,
          approval: { ...current.approval, consumed_at: NOW },
        },
        current.revision,
      );
    });

    const upload = uploadPlanFixture({
      id: "ctx_consumed",
      approvalRevision: 1,
      approvalExpiresAt: FUTURE,
    });
    if (upload.approval === undefined) {
      throw new Error("missing upload approval");
    }
    const consumedUpload: CourseUploadPlan = {
      ...upload,
      approval: { ...upload.approval, consumed_at: NOW },
    };
    const submission = submissionPlanFixture({
      id: "ctx_consumed_submit",
      mode: "first_submission",
    });
    if (submission.approval === undefined) {
      throw new Error("missing submission approval");
    }
    const consumedSubmission: CourseSubmissionPlan = {
      ...submission,
      approval: { ...submission.approval, consumed_at: NOW },
    };
    h.store.transaction((tx) => {
      tx.insertAccount(accountFixture("synthetic_canvas", "course"));
      tx.insertCourseUploadPlan(consumedUpload);
      tx.insertCourseSubmissionPlan(consumedSubmission);
    });
    unlock(h);

    const socialContext = h.workbench.workbench.getApprovalContext(
      TEST_ACTOR,
      { ledger: "social_react", record_id: socialPlan.plan_id },
    );
    expect(socialContext.approval_state).toBe("consumed");
    expect(socialContext.verdict).toBe("unavailable");

    const uploadContext = h.workbench.workbench.getApprovalContext(TEST_ACTOR, {
      ledger: "course_upload",
      record_id: consumedUpload.plan_id,
    });
    expect(uploadContext.approval_state).toBe("consumed");
    expect(uploadContext.verdict).toBe("unavailable");

    const submissionContext = h.workbench.workbench.getApprovalContext(
      TEST_ACTOR,
      { ledger: "course_submission", record_id: consumedSubmission.plan_id },
    );
    expect(submissionContext.approval_state).toBe("consumed");
    expect(submissionContext.verdict).toBe("unavailable");
  });

  it("课程批准过期报告 expired；提交台账使用自己的动作类型", () => {
    const h = harness();
    const expired = uploadPlanFixture({
      id: "ctx_expired",
      approvalRevision: 1,
      approvalExpiresAt: PAST,
    });
    const submission = submissionPlanFixture({
      id: "ctx_submit",
      mode: "resubmit",
    });
    h.store.transaction((tx) => {
      tx.insertAccount(accountFixture("synthetic_canvas", "course"));
      tx.insertCourseUploadPlan(expired);
      tx.insertCourseSubmissionPlan(submission);
    });
    unlock(h);

    const expiredContext = h.workbench.workbench.getApprovalContext(TEST_ACTOR, {
      ledger: "course_upload",
      record_id: expired.plan_id,
    });
    expect(expiredContext.verdict).toBe("expired");
    expect(expiredContext.drifted_fields).toEqual(["expiry"]);

    const submissionContext = h.workbench.workbench.getApprovalContext(
      TEST_ACTOR,
      { ledger: "course_submission", record_id: submission.plan_id },
    );
    expect(submissionContext.action_type).toBe("course.resubmit");
    expect(submissionContext.verdict).toBe("incomplete");
    expect(submissionContext.missing_fields).toEqual([
      "actor",
      "account_subject",
      "policy_consent",
      "nonce",
    ]);
  });
});

describe("E1-d-8 统一批准上下文：输入与身份边界", () => {
  it("目标不存在返回 precondition_failed，非法台账或控制字符返回 invalid_request", () => {
    const h = harness();
    unlock(h);

    expectCode(
      () =>
        h.workbench.workbench.getApprovalContext(TEST_ACTOR, {
          ledger: "email_action",
          record_id: "plan_missing_ctx",
        }),
      "precondition_failed",
    );
    expectCode(
      () =>
        h.workbench.workbench.getApprovalContext(TEST_ACTOR, {
          ledger: "unknown_ledger",
          record_id: "plan_000001",
        }),
      "invalid_request",
    );
    expectCode(
      () =>
        h.workbench.workbench.getApprovalContext(TEST_ACTOR, {
          ledger: "email_action",
          record_id: "plan_\u0000_000001",
        }),
      "invalid_request",
    );
  });

  it("未解锁返回 unauthenticated，其他 actor 返回 actor_mismatch", () => {
    const h = harness();
    const { plan, approval } = approvedEmailFixture({
      id: "guard",
      revision: 2,
      approvalRevision: 1,
      approvalExpiresAt: FUTURE,
    });
    h.store.transaction((tx) => {
      tx.insertAccount(accountFixture("synthetic_mail", "email"));
      tx.insertActionPlan(plan);
      tx.insertApproval(approval);
    });
    const input = { ledger: "email_action" as const, record_id: plan.plan_id };

    expectCode(
      () => h.workbench.workbench.getApprovalContext(TEST_ACTOR, input),
      "unauthenticated",
    );

    unlock(h);
    expectCode(
      () => h.workbench.workbench.getApprovalContext(OTHER_ACTOR, input),
      "actor_mismatch",
    );
  });

  it("查询是只读的：重复查询不改变批准状态，也不写台账", () => {
    const h = harness();
    const { plan, approval } = approvedEmailFixture({
      id: "readonly",
      revision: 2,
      approvalRevision: 1,
      approvalExpiresAt: FUTURE,
    });
    h.store.transaction((tx) => {
      tx.insertAccount(accountFixture("synthetic_mail", "email"));
      tx.insertActionPlan(plan);
      tx.insertApproval(approval);
    });
    unlock(h);

    const before = h.store.read((tx) => tx.findApproval(approval.approval_id));
    const first = h.workbench.workbench.getApprovalContext(TEST_ACTOR, {
      ledger: "email_action",
      record_id: plan.plan_id,
    });
    const second = h.workbench.workbench.getApprovalContext(TEST_ACTOR, {
      ledger: "email_action",
      record_id: plan.plan_id,
    });
    const after = h.store.read((tx) => tx.findApproval(approval.approval_id));

    expect(second).toEqual(first);
    expect(after).toEqual(before);
    expect(h.connector.sendCount).toBe(0);
    expect(h.connector.queryCount).toBe(0);
  });
});
