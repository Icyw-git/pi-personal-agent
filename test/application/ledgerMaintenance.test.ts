import { describe, expect, it } from "vitest";
import { ActionMaintenanceService } from "../../src/application/actionMaintenanceService.js";
import type {
  AccountConnection,
  ActionPlan,
  ActionReceipt,
  ActionExecutionState,
  ActionVerificationState,
  DeliveryRecord,
} from "../../src/contracts/action.js";
import type { ConnectorService } from "../../src/contracts/connector.js";
import type {
  CourseSubmissionDispatch,
  CourseSubmissionFile,
  CourseSubmissionPlan,
  CourseUploadDispatch,
  CourseUploadDispatchState,
  CourseUploadPlan,
} from "../../src/contracts/course.js";
import type {
  SocialReactDispatch,
  SocialReactPlan,
  SocialReactPlanState,
} from "../../src/contracts/social.js";
import {
  makeActionRefId,
  makeDeliveryId,
  makeIntentId,
  makeObjectId,
  makePlanId,
  makeReceiptId,
} from "../../src/contracts/ids.js";
import type { ObjectRef } from "../../src/contracts/common.js";
import { createHarness, TEST_ACTOR, TEST_UNLOCK_CODE } from "../support/harness.js";

const NOW = "2026-11-15T00:00:00.000Z";
const LATER = "2026-11-15T01:00:00.000Z";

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
    subject_ref: objectRef(`account_subject_${accountId}`),
    subject_fingerprint_ref: objectRef(`account_fingerprint_${accountId}`),
    state: "active",
    scopes: [{ scope_id: "personal", scope_kind: "personal" }],
    consent_version: 1,
    health: "healthy",
    created_at: NOW,
    updated_at: NOW,
  };
}

function submissionFile(name: string): CourseSubmissionFile {
  return {
    dispatch_id: `upload_dispatch_${name}`,
    remote_file_id: `remote_file_${name}`,
    file: {
      name: `synthetic-${name}.pdf`,
      byte_length: 32,
      digest_sha256: "a".repeat(64),
    },
  };
}

function emailPlan(
  id: string,
  executionState: ActionExecutionState,
): ActionPlan {
  return {
    plan_id: makePlanId(`plan_${id}`),
    revision: 1,
    operation_id: `op_${id}`,
    safe_ref: makeActionRefId(`action_ref_${id}`),
    action_type: "email.send",
    account_id: "synthetic_mail",
    account_subject_ref: objectRef(`subject_${id}`),
    target: { kind: "email" },
    visibility: "private",
    payload_ref: objectRef(`payload_${id}`),
    payload_digest_ref: objectRef(`digest_${id}`),
    canonicalization_version: "email.send.v1",
    attachments: [],
    object_version: "email.object.v1",
    preconditions: [],
    policy_version: 1,
    consent_version: 1,
    execution_state: executionState,
    not_before: NOW,
    expires_at: LATER,
    approval_nonce_ref: objectRef(`nonce_${id}`),
    created_at: NOW,
    updated_at: NOW,
  };
}

function emailReceipt(
  plan: ActionPlan,
  verification: ActionVerificationState,
  executionState: ActionReceipt["execution_state"] = "succeeded",
): ActionReceipt {
  return {
    receipt_id: makeReceiptId(`receipt_${plan.plan_id}`),
    plan_id: plan.plan_id,
    operation_id: plan.operation_id,
    execution_state: executionState,
    execution_code: "synthetic",
    verification,
    reconcile_attempts: 0,
    revision: 1,
    created_at: NOW,
    updated_at: NOW,
  };
}

function actionDelivery(
  sourceId: string,
  state: DeliveryRecord["state"],
): DeliveryRecord {
  return {
    delivery_id: makeDeliveryId(`delivery_${sourceId}`),
    source_kind: "action",
    source_id: sourceId,
    source_revision: 1,
    recipient: "local_workbench",
    template_id: "action_result",
    safe_args: {
      action_ref: `action_ref_${sourceId}`,
      execution_state: "unknown",
      verification: "inconclusive",
      needs_attention: true,
    },
    state,
    attempts: 1,
    expires_at: LATER,
    created_at: NOW,
    updated_at: NOW,
  };
}

function uploadPlan(id: string): CourseUploadPlan {
  const file = {
    name: `synthetic-${id}.pdf`,
    byte_length: 32,
    digest_sha256: "a".repeat(64),
  };
  return {
    plan_id: `upload_${id}`,
    revision: 1,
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
    created_at: NOW,
    updated_at: NOW,
  };
}

function uploadDispatch(
  plan: CourseUploadPlan,
  fileIndex: number,
  state: CourseUploadDispatchState,
): CourseUploadDispatch {
  return {
    dispatch_id: `upload_dispatch_${plan.plan_id}_${fileIndex}`,
    revision: 1,
    plan_id: plan.plan_id,
    plan_revision: plan.revision,
    file_index: fileIndex,
    file: {
      name: `synthetic-${fileIndex}.pdf`,
      byte_length: 32,
      digest_sha256: "d".repeat(64),
    },
    account_id: plan.account_id,
    remote_course_id: plan.remote_course_id,
    remote_assignment_id: plan.remote_assignment_id,
    plan_digest: plan.plan_digest,
    snapshot_digest: plan.snapshot_digest,
    approval_expires_at: LATER,
    state,
    recorded_at: NOW,
    updated_at: NOW,
  };
}

function submissionPlan(id: string): CourseSubmissionPlan {
  return {
    plan_id: `submit_plan_${id}`,
    revision: 1,
    mode: "first_submission",
    account_id: "synthetic_canvas",
    remote_course_id: "course-1",
    remote_assignment_id: "assignment-1",
    assignment: {
      name: "Synthetic Assignment",
      submission_types: ["online_upload"],
      allowed_extensions: ["pdf"],
      published: true,
    },
    baseline: { remote_submission_id: "none", workflow_state: "unsubmitted" },
    files: [submissionFile(id)],
    plan_digest: "e".repeat(64),
    state: "approved",
    created_at: NOW,
    updated_at: NOW,
  };
}

function submissionDispatch(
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
    approval_expires_at: LATER,
    files: plan.files,
    state,
    recorded_at: NOW,
    updated_at: NOW,
  };
}

function socialPlan(id: string, state: SocialReactPlanState): SocialReactPlan {
  return {
    plan_id: makePlanId(`plan_social_${id}`),
    revision: 1,
    safe_ref: makeActionRefId(`action_ref_social_${id}`),
    operation_id: `op_social_${id}`,
    account_id: "synthetic_social",
    account_subject_ref: objectRef(`social_subject_${id}`),
    platform: "fake-social",
    target: {
      object_kind: "post",
      object_id: `post_${id}`,
      object_version: "post.v1",
    },
    visibility: "private",
    payload: { kind: "social.react", reaction: "like", desired_state: "present" },
    payload_digest: "f".repeat(64),
    canonicalization_version: "social.react.v1",
    consent_version: 1,
    state,
    expires_at: LATER,
    created_at: NOW,
    updated_at: NOW,
  };
}

function socialDispatch(
  plan: SocialReactPlan,
  state: SocialReactDispatch["state"],
  verification: ActionVerificationState,
): SocialReactDispatch {
  return {
    dispatch_id: makeIntentId(`intent_social_${plan.plan_id}`),
    revision: 1,
    plan_id: plan.plan_id,
    plan_revision: plan.revision,
    operation_id: plan.operation_id,
    account_id: plan.account_id,
    payload_digest: plan.payload_digest,
    target: plan.target,
    payload: plan.payload,
    state,
    execution_code: "synthetic",
    verification,
    created_at: NOW,
    updated_at: NOW,
  };
}

describe("跨台账维护投影", () => {
  it("空库返回零项，且没有重发或自动重试入口", () => {
    const h = createHarness();
    try {
      const view = new ActionMaintenanceService(h.deps).getView(TEST_ACTOR);
      expect(view.total).toBe(0);
      expect(view.entries).toEqual([]);
      expect(view.counts).toEqual({
        email_action: 0,
        course_upload: 0,
        course_submission: 0,
        social_react: 0,
        message_send: 0,
      });
      expect(view.resend_supported).toBe(false);
      expect(view.automatic_retry_supported).toBe(false);
      expect(view.generated_at).toBe(h.clock.now());
    } finally {
      h.cleanup();
    }
  });

  it("邮件 unknown 与通知失败分列，并且只给出已有能力", () => {
    const h = createHarness();
    try {
      const plan = emailPlan("mail_unknown", "unknown");
      h.store.transaction((tx) => {
        tx.insertAccount(accountFixture("synthetic_mail", "email"));
        tx.insertActionPlan(plan);
        tx.insertReceipt(emailReceipt(plan, "inconclusive", "unknown"));
        tx.insertDelivery(actionDelivery(plan.plan_id, "failed"));
      });

      const view = new ActionMaintenanceService(h.deps).getView(TEST_ACTOR);
      expect(view.total).toBe(1);
      const [entry] = view.entries;
      expect(entry).toMatchObject({
        ledger: "email_action",
        record_id: plan.plan_id,
        action_type: "email.send",
        safe_ref: plan.safe_ref,
        plan_state: "unknown",
        verification: "inconclusive",
        notification: "failed",
        reasons: ["unknown_result", "notification_failed"],
        allowed_actions: ["reconcile", "retry_notification"],
      });
      expect(entry?.dispatch_state).toBeUndefined();
    } finally {
      h.cleanup();
    }
  });

  it("已成功但核验未确认的邮件仍进入维护视图", () => {
    const h = createHarness();
    try {
      const plan = emailPlan("mail_unverified", "succeeded");
      h.store.transaction((tx) => {
        tx.insertAccount(accountFixture("synthetic_mail", "email"));
        tx.insertActionPlan(plan);
        tx.insertReceipt(emailReceipt(plan, "unverified"));
        tx.insertDelivery(actionDelivery(plan.plan_id, "delivered"));
      });

      const view = new ActionMaintenanceService(h.deps).getView(TEST_ACTOR);
      expect(view.total).toBe(1);
      expect(view.entries[0]).toMatchObject({
        plan_state: "succeeded",
        verification: "unverified",
        notification: "delivered",
        reasons: ["verification_unverified"],
        allowed_actions: ["reconcile"],
      });
    } finally {
      h.cleanup();
    }
  });

  it("课程上传按多文件最严重状态聚合，全部成功时不出现", () => {
    const h = createHarness();
    try {
      const affected = uploadPlan("affected");
      const healthy = uploadPlan("healthy");
      h.store.transaction((tx) => {
        tx.insertAccount(accountFixture("synthetic_canvas", "course"));
        tx.insertCourseUploadPlan(affected);
        tx.insertCourseUploadDispatch(uploadDispatch(affected, 0, "unknown"));
        tx.insertCourseUploadDispatch(uploadDispatch(affected, 1, "succeeded"));
        tx.insertCourseUploadDispatch(uploadDispatch(affected, 2, "failed"));
        tx.insertCourseUploadPlan(healthy);
        tx.insertCourseUploadDispatch(uploadDispatch(healthy, 0, "succeeded"));
      });

      const view = new ActionMaintenanceService(h.deps).getView(TEST_ACTOR);
      expect(view.total).toBe(1);
      expect(view.counts.course_upload).toBe(1);
      expect(view.entries[0]).toMatchObject({
        ledger: "course_upload",
        record_id: affected.plan_id,
        action_type: "course.upload",
        plan_state: "approved",
        dispatch_state: "unknown",
        verification: "inconclusive",
        notification: "not_applicable",
        reasons: ["unknown_result", "failed_result"],
        allowed_actions: [],
      });
    } finally {
      h.cleanup();
    }
  });

  it("课程提交 intent_recorded 作为未结算意图报告", () => {
    const h = createHarness();
    try {
      const plan = submissionPlan("intent");
      h.store.transaction((tx) => {
        tx.insertAccount(accountFixture("synthetic_canvas", "course"));
        tx.insertCourseSubmissionPlan(plan);
        tx.insertCourseSubmissionDispatch(
          submissionDispatch(plan, "intent_recorded"),
        );
      });

      const view = new ActionMaintenanceService(h.deps).getView(TEST_ACTOR);
      expect(view.total).toBe(1);
      expect(view.entries[0]).toMatchObject({
        ledger: "course_submission",
        record_id: plan.plan_id,
        action_type: "course.submit",
        plan_state: "approved",
        dispatch_state: "intent_recorded",
        verification: "inconclusive",
        notification: "not_applicable",
        reasons: ["intent_unsettled"],
        allowed_actions: [],
      });
    } finally {
      h.cleanup();
    }
  });

  it("social unknown 与未核验分别报告，且不冒充邮件台账", () => {
    const h = createHarness();
    try {
      const unknownPlan = socialPlan("unknown", "unknown");
      const unverifiedPlan = socialPlan("unverified", "succeeded");
      h.store.transaction((tx) => {
        tx.insertAccount(accountFixture("synthetic_social", "social"));
        tx.insertSocialReactPlan(unknownPlan);
        tx.insertSocialReactDispatch(
          socialDispatch(unknownPlan, "unknown", "inconclusive"),
        );
        tx.insertDelivery(actionDelivery(unknownPlan.plan_id, "failed"));
        tx.insertSocialReactPlan(unverifiedPlan);
        tx.insertSocialReactDispatch(
          socialDispatch(unverifiedPlan, "succeeded", "unverified"),
        );
        tx.insertDelivery(actionDelivery(unverifiedPlan.plan_id, "delivered"));
      });

      const view = new ActionMaintenanceService(h.deps).getView(TEST_ACTOR);
      expect(view.total).toBe(2);
      expect(view.counts.social_react).toBe(2);
      const byRef = new Map(
        view.entries.map((entry) => [entry.safe_ref, entry] as const),
      );
      expect(byRef.get(unknownPlan.safe_ref)).toMatchObject({
        ledger: "social_react",
        action_type: "social.react",
        plan_state: "unknown",
        dispatch_state: "unknown",
        verification: "inconclusive",
        notification: "failed",
        reasons: ["unknown_result", "notification_failed"],
        allowed_actions: ["reconcile", "retry_notification"],
      });
      expect(byRef.get(unverifiedPlan.safe_ref)).toMatchObject({
        ledger: "social_react",
        plan_state: "succeeded",
        dispatch_state: "succeeded",
        verification: "unverified",
        notification: "delivered",
        reasons: ["verification_unverified"],
        allowed_actions: ["reconcile"],
      });
    } finally {
      h.cleanup();
    }
  });

  it("只读投影不写台账、不调用连接器、不输出正文 canary", () => {
    const h = createHarness();
    try {
      const plan = emailPlan("canary", "unknown");
      h.store.transaction((tx) => {
        tx.insertAccount(accountFixture("synthetic_mail", "email"));
        const stored = tx.insertObject(
          {
            object_id: makeObjectId(plan.payload_ref.object_id),
            object_kind: plan.payload_ref.object_kind,
            sensitivity: "private",
            generation: 1,
            content: "synthetic-canary-ledger-body",
          },
          NOW,
        );
        tx.insertActionPlan({
          ...plan,
          payload_ref: stored.ref,
        });
        tx.insertReceipt(emailReceipt(plan, "inconclusive", "unknown"));
      });
      const before = {
        plans: h.store.read((tx) => tx.countActionPlans()),
        uploads: h.store.read((tx) => tx.countCourseUploadPlans()),
        social: h.store.read((tx) => tx.countSocialReactPlans()),
        deliveries: h.store.read((tx) => tx.listDeliveries(500).length),
        activity: h.store.read((tx) => tx.listActivity(500).length),
        sends: h.connector.sendCount,
        queries: h.connector.queryCount,
      };

      const view = new ActionMaintenanceService(h.deps).getView(TEST_ACTOR);
      expect(JSON.stringify(view)).not.toContain("synthetic-canary-ledger-body");
      expect(h.logLines.join("\n")).not.toContain("synthetic-canary-ledger-body");
      const after = {
        plans: h.store.read((tx) => tx.countActionPlans()),
        uploads: h.store.read((tx) => tx.countCourseUploadPlans()),
        social: h.store.read((tx) => tx.countSocialReactPlans()),
        deliveries: h.store.read((tx) => tx.listDeliveries(500).length),
        activity: h.store.read((tx) => tx.listActivity(500).length),
        sends: h.connector.sendCount,
        queries: h.connector.queryCount,
      };
      expect(after).toEqual(before);
    } finally {
      h.cleanup();
    }
  });

  it("未解锁工作台不能读取；解锁后读取，其他 actor 被拒绝", () => {
    const h = createHarness();
    try {
      const workbench = h.workbench.workbench;
      expect(() => workbench.getLedgerMaintenance(h.actor)).toThrowError(
        /未通过身份认证/,
      );
      workbench.openSession(h.actor, { code: TEST_UNLOCK_CODE });
      expect(workbench.getLedgerMaintenance(h.actor).total).toBe(0);
      expect(() =>
        workbench.getLedgerMaintenance({
          ...h.actor,
          actor_id: "other-local-workbench",
        }),
      ).toThrowError(/身份与目标不匹配/);
    } finally {
      h.cleanup();
    }
  });
});
