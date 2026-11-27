/**
 * NEXT-06 回顾中的跨台账动作回执。
 *
 * 五类动作共用一个只读状态投影；回顾只显示动作类型、状态与安全引用，
 * 不读取正文、会话、课程文件或目标对象。
 */

import { afterEach, describe, expect, it } from "vitest";
import type { AccountConnection } from "../../src/contracts/action.js";
import type { ObjectRef } from "../../src/contracts/common.js";
import type { ConnectorService } from "../../src/contracts/connector.js";
import type {
  CourseAssignmentSnapshot,
  CourseSubmissionPlan,
  CourseUploadPlan,
} from "../../src/contracts/course.js";
import {
  MESSAGE_REPLY_CANONICALIZATION_VERSION,
  MESSAGE_SEND_CANONICALIZATION_VERSION,
  type MessageSendPlan,
} from "../../src/contracts/message.js";
import {
  makeActionRefId,
  makePlanId,
} from "../../src/contracts/ids.js";
import {
  createHarness,
  TEST_ACTOR,
  type Harness,
} from "../support/harness.js";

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

function insertAccount(
  h: Harness,
  accountId: string,
  service: ConnectorService,
): void {
  const now = h.clock.now();
  const account: AccountConnection = {
    account_id: accountId,
    revision: 1,
    generation: 1,
    service,
    connector_id: `synthetic-${service}-review`,
    subject_ref: objectRef(`subject_${accountId}`),
    subject_fingerprint_ref: objectRef(`fingerprint_${accountId}`),
    state: "active",
    scopes: [{ scope_id: "personal", scope_kind: "personal" }],
    consent_version: 1,
    health: "healthy",
    created_at: now,
    updated_at: now,
  };
  h.store.transaction((tx) => tx.insertAccount(account));
}

function assignment(): CourseAssignmentSnapshot {
  return {
    name: "SYNTHETIC-COURSE-ASSIGNMENT",
    submission_types: ["online_upload"],
    allowed_extensions: ["pdf"],
    published: true,
  };
}

function insertCoursePlans(
  h: Harness,
  accountId: string,
): readonly string[] {
  const now = h.clock.now();
  const uploadRef = makeActionRefId("action_ref_review_upload");
  const submissionRef = makeActionRefId("action_ref_review_submit");
  const file = {
    name: "SYNTHETIC-COURSE-FILE.pdf",
    byte_length: 42,
    digest_sha256: "a".repeat(64),
  };
  const upload: CourseUploadPlan = {
    plan_id: "upload_review_01",
    revision: 1,
    safe_ref: uploadRef,
    account_id: accountId,
    remote_course_id: "course-review",
    remote_assignment_id: "assignment-review",
    assignment: assignment(),
    files: [file],
    total_bytes: file.byte_length,
    snapshot_digest: "b".repeat(64),
    plan_digest: "c".repeat(64),
    state: "prepared",
    created_at: now,
    updated_at: now,
  };
  const submission: CourseSubmissionPlan = {
    plan_id: "submit_plan_review_01",
    revision: 1,
    safe_ref: submissionRef,
    mode: "first_submission",
    account_id: accountId,
    remote_course_id: upload.remote_course_id,
    remote_assignment_id: upload.remote_assignment_id,
    assignment: assignment(),
    baseline: {
      remote_submission_id: "submission-review",
      workflow_state: "unsubmitted",
    },
    files: [
      {
        dispatch_id: "dispatch-review",
        remote_file_id: "remote-file-review",
        file,
      },
    ],
    plan_digest: "d".repeat(64),
    state: "prepared",
    created_at: now,
    updated_at: now,
  };
  h.store.transaction((tx) => {
    tx.insertCourseUploadPlan(upload);
    tx.insertCourseSubmissionPlan(submission);
  });
  return [uploadRef, submissionRef];
}

function insertMessagePlans(
  h: Harness,
  accountId: string,
): readonly string[] {
  const now = h.clock.now();
  const create = (
    suffix: string,
    version:
      | typeof MESSAGE_SEND_CANONICALIZATION_VERSION
      | typeof MESSAGE_REPLY_CANONICALIZATION_VERSION,
  ): MessageSendPlan => ({
    plan_id: makePlanId(`plan_review_${suffix}`),
    revision: 1,
    safe_ref: makeActionRefId(`action_ref_review_${suffix}`),
    operation_id: `operation-review-${suffix}`,
    account_id: accountId,
    account_subject_ref: objectRef(`subject_${suffix}`),
    platform: "fake-message",
    target: {
      conversation_kind: "conversation",
      conversation_id: "SYNTHETIC-CONVERSATION",
      conversation_version: "conversation.v1",
    },
    visibility: "private",
    payload_ref: objectRef(`payload_${suffix}`),
    payload_digest: "e".repeat(64),
    canonicalization_version: version,
    consent_version: 1,
    state: "prepared",
    expires_at: "2026-11-14T12:00:00.000Z",
    created_at: now,
    updated_at: now,
  });
  const send = create("message_send", MESSAGE_SEND_CANONICALIZATION_VERSION);
  const reply = create("message_reply", MESSAGE_REPLY_CANONICALIZATION_VERSION);
  h.store.transaction((tx) => {
    tx.insertMessageSendPlan(send);
    tx.insertMessageSendPlan(reply);
  });
  return [send.safe_ref, reply.safe_ref];
}

describe("NEXT-06 跨台账动作回顾", () => {
  it("汇总所有动作台账，只暴露安全状态与可跳转引用", () => {
    const h = harness();
    const emailAccount = "synthetic_review_email";
    const socialAccount = "synthetic_review_social";
    const courseAccount = "synthetic_review_course";
    const messageAccount = "synthetic_review_message";

    h.actionCenter.accounts.connectSynthetic(TEST_ACTOR, {
      account_id: emailAccount,
      subject: "review-email@example.test",
      connector_id: "fake-email",
    });
    const email = h.actionCenter.actions.prepare(TEST_ACTOR, {
      account_id: emailAccount,
      to: ["SYNTHETIC-RECIPIENT@example.test"],
      subject: "SYNTHETIC-REVIEW-SUBJECT",
      body: "SYNTHETIC-REVIEW-BODY",
      visibility: "private",
      attachments: [],
      expires_in_ms: 3_600_000,
    }).view.plan;

    h.social.accounts.connectSynthetic(TEST_ACTOR, {
      account_id: socialAccount,
      subject: "review-social@example.test",
      connector_id: "fake-social",
    });
    const social = h.social.reactions.prepare(TEST_ACTOR, {
      account_id: socialAccount,
      platform: "fake-social",
      object_kind: "post",
      object_id: "SYNTHETIC-SOCIAL-OBJECT",
      object_version: "post.object.v1",
      visibility: "private",
      reaction: "like",
      desired_state: "present",
      expires_in_ms: 600_000,
    });

    insertAccount(h, courseAccount, "course");
    insertAccount(h, messageAccount, "message");
    const courseRefs = insertCoursePlans(h, courseAccount);
    const messageRefs = insertMessagePlans(h, messageAccount);

    const now = h.clock.now();
    const view = h.services.review.getReview(h.actor, {
      period: "daily",
      window: {
        start_at: new Date(Date.parse(now) - 60_000).toISOString(),
        end_at: new Date(Date.parse(now) + 60_000).toISOString(),
      },
      sources: ["actions"],
      purpose: "reconcile",
      limit_per_source: 20,
    });

    const actions = view.sources[0];
    expect(actions?.source).toBe("actions");
    expect(actions?.total).toBe(6);
    expect(actions?.truncated).toBe(false);
    expect(
      actions?.entries.map((entry) =>
        entry.kind === "actions" ? entry.action_type : undefined,
      ),
    ).toEqual(
      expect.arrayContaining([
        "email.send",
        "social.react",
        "course.upload",
        "course.submit",
        "message.send",
        "message.reply",
      ]),
    );
    expect(
      actions?.entries.filter(
        (entry) =>
          entry.kind !== "actions" ||
          (entry.execution_state !== "prepared" &&
            entry.execution_state !== "awaiting_approval") ||
          entry.verification !== "pending" ||
          entry.needs_attention,
      ),
    ).toEqual([]);
    expect(
      new Set(
        actions?.entries.flatMap((entry) =>
          entry.kind === "actions" && entry.safe_ref !== undefined
            ? [entry.safe_ref]
            : [],
        ),
      ),
    ).toEqual(
      new Set([
        email.safe_ref,
        social.safe_ref,
        ...courseRefs,
        ...messageRefs,
      ]),
    );

    const serialized = JSON.stringify(view);
    expect(serialized).not.toContain("SYNTHETIC-REVIEW-SUBJECT");
    expect(serialized).not.toContain("SYNTHETIC-REVIEW-BODY");
    expect(serialized).not.toContain("SYNTHETIC-RECIPIENT");
    expect(serialized).not.toContain("SYNTHETIC-SOCIAL-OBJECT");
    expect(serialized).not.toContain("SYNTHETIC-COURSE-FILE");
    expect(serialized).not.toContain("SYNTHETIC-CONVERSATION");
    expect(h.connector.sendCount).toBe(0);
    expect(h.connector.queryCount).toBe(0);
  });
});
