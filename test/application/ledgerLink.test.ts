/**
 * E1-d-4：台账深链与维护页。
 *
 * 深链只携带台账类型与不透明安全引用；解锁后按台账各自的 safe_ref 映射到
 * 真实记录，只返回安全状态。E1-d-33 起课程台账同样按 safe_ref 解析；
 * 旧行缺少引用时失败关闭。不跨台账借引用查询，不重发、不核对、不写新表。
 */

import { afterEach, describe, expect, it } from "vitest";
import type { AccountConnection } from "../../src/contracts/action.js";
import type { LocalWorkbenchActor, ObjectRef } from "../../src/contracts/common.js";
import { AppError } from "../../src/contracts/errors.js";
import type { PreparedAction } from "../../src/application/actionService.js";
import type {
  CourseAssignmentSnapshot,
  CourseSubmissionPlan,
  CourseUploadDispatch,
  CourseUploadPlan,
} from "../../src/contracts/course.js";
import {
  makeActionRefId,
  makeCourseUploadDispatchId,
  makeSubmissionPlanId,
  makeUploadPlanId,
} from "../../src/contracts/ids.js";
import type { SocialReactPlan } from "../../src/contracts/social.js";
import {
  createHarness,
  TEST_ACTOR,
  TEST_UNLOCK_CODE,
  type Harness,
  type HarnessOptions,
} from "../support/harness.js";

const EMAIL_ACCOUNT_ID = "synthetic_primary";
const SOCIAL_ACCOUNT_ID = "synthetic_social_primary";
const SOCIAL_OBJECT_ID = "synthetic_post_deeplink_0001";
const SOCIAL_OBJECT_VERSION = "post.object.v1";

const SUBJECT_CANARY = "合成邮件：深链主题";
const BODY_CANARY = "合成正文：深链正文 CANARY-BODY";
const RECIPIENT_CANARY = "casey-deeplink@example.test";

const OTHER_ACTOR: LocalWorkbenchActor = {
  actor_id: "test-other-workbench",
  surface: "local_workbench",
  verified: true,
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

function expectCode(
  action: () => unknown,
  code: string,
): AppError {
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

const COURSE_ACCOUNT_ID = "synthetic_course_deeplink";
const COURSE_UPLOAD_PLAN_ID = makeUploadPlanId("upload_deeplink_0001");
const COURSE_UPLOAD_REF = makeActionRefId("action_ref_course_upload_01");
const COURSE_SUBMISSION_PLAN_ID = makeSubmissionPlanId(
  "submit_plan_deeplink_01",
);
const COURSE_SUBMISSION_REF = makeActionRefId("action_ref_course_submit_01");
const COURSE_REMOTE_COURSE_ID = "remote_course_901";
const COURSE_REMOTE_ASSIGNMENT_ID = "remote_assignment_902";
const COURSE_FILE_CANARY = "private-answer-canary.pdf";

function courseAssignment(): CourseAssignmentSnapshot {
  return {
    name: "Synthetic Assignment",
    updated_at: "2026-11-01T00:00:00Z",
    submission_types: ["online_upload"],
    allowed_extensions: ["pdf"],
    published: true,
  };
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

function ensureCourseAccount(h: Harness): void {
  h.deps.store.transaction((tx) => {
    if (tx.findAccount(COURSE_ACCOUNT_ID) !== undefined) {
      return;
    }
    const account: AccountConnection = {
      account_id: COURSE_ACCOUNT_ID,
      revision: 1,
      generation: 1,
      service: "course",
      connector_id: "synthetic-course-connector",
      subject_ref: objectRef("subject_course_deeplink"),
      subject_fingerprint_ref: objectRef("fingerprint_course_deeplink"),
      state: "active",
      scopes: [{ scope_id: "personal", scope_kind: "personal" }],
      consent_version: 1,
      health: "healthy",
      created_at: h.clock.now(),
      updated_at: h.clock.now(),
    };
    tx.insertAccount(account);
  });
}

function insertUploadPlan(
  h: Harness,
  overrides: { readonly safe_ref?: CourseUploadPlan["safe_ref"] } = {},
): CourseUploadPlan {
  const now = h.clock.now();
  const plan: CourseUploadPlan = {
    plan_id: COURSE_UPLOAD_PLAN_ID,
    revision: 1,
    ...("safe_ref" in overrides
      ? { safe_ref: overrides.safe_ref }
      : { safe_ref: COURSE_UPLOAD_REF }),
    account_id: COURSE_ACCOUNT_ID,
    remote_course_id: COURSE_REMOTE_COURSE_ID,
    remote_assignment_id: COURSE_REMOTE_ASSIGNMENT_ID,
    assignment: courseAssignment(),
    files: [
      {
        name: COURSE_FILE_CANARY,
        byte_length: 42,
        digest_sha256: "a".repeat(64),
      },
    ],
    total_bytes: 42,
    snapshot_digest: "b".repeat(64),
    plan_digest: "c".repeat(64),
    state: "prepared",
    created_at: now,
    updated_at: now,
  };
  ensureCourseAccount(h);
  h.deps.store.transaction((tx) => tx.insertCourseUploadPlan(plan));
  return plan;
}

function insertSubmissionPlan(
  h: Harness,
  overrides: { readonly safe_ref?: CourseSubmissionPlan["safe_ref"] } = {},
): CourseSubmissionPlan {
  const now = h.clock.now();
  const plan: CourseSubmissionPlan = {
    plan_id: COURSE_SUBMISSION_PLAN_ID,
    revision: 1,
    ...("safe_ref" in overrides
      ? { safe_ref: overrides.safe_ref }
      : { safe_ref: COURSE_SUBMISSION_REF }),
    mode: "first_submission",
    account_id: COURSE_ACCOUNT_ID,
    remote_course_id: COURSE_REMOTE_COURSE_ID,
    remote_assignment_id: COURSE_REMOTE_ASSIGNMENT_ID,
    assignment: courseAssignment(),
    baseline: {
      remote_submission_id: "sub-unsubmitted",
      workflow_state: "unsubmitted",
    },
    files: [
      {
        dispatch_id: "upload_dispatch_remote_01",
        remote_file_id: "remote_file_canary_01",
        file: {
          name: COURSE_FILE_CANARY,
          byte_length: 42,
          digest_sha256: "a".repeat(64),
        },
      },
    ],
    plan_digest: "d".repeat(64),
    state: "prepared",
    created_at: now,
    updated_at: now,
  };
  ensureCourseAccount(h);
  h.deps.store.transaction((tx) => tx.insertCourseSubmissionPlan(plan));
  return plan;
}

function insertUnknownUploadDispatch(
  h: Harness,
  plan: CourseUploadPlan,
): CourseUploadDispatch {
  const now = h.clock.now();
  const file = plan.files[0];
  if (file === undefined) throw new Error("missing course file fixture");
  const dispatch: CourseUploadDispatch = {
    dispatch_id: makeCourseUploadDispatchId("upload_dispatch_deeplink_01"),
    revision: 1,
    plan_id: plan.plan_id,
    plan_revision: plan.revision,
    file_index: 0,
    file,
    account_id: plan.account_id,
    remote_course_id: plan.remote_course_id,
    remote_assignment_id: plan.remote_assignment_id,
    plan_digest: plan.plan_digest,
    snapshot_digest: plan.snapshot_digest,
    approval_expires_at: now,
    state: "unknown",
    recorded_at: now,
    updated_at: now,
  };
  h.deps.store.transaction((tx) => tx.insertCourseUploadDispatch(dispatch));
  return dispatch;
}

describe("E1-d-4 台账深链：邮件与 social", () => {
  it("邮件安全引用映射到真实计划，摘要不含正文、收件人或附件", () => {
    const h = harness();
    connectEmail(h);
    const prepared = prepareEmail(h);
    unlock(h);

    const result = h.workbench.workbench.resolveLedgerLink(TEST_ACTOR, {
      ledger: "email_action",
      link_ref: prepared.view.plan.safe_ref,
    });

    expect(result.outcome).toBe("resolved");
    if (result.outcome !== "resolved") {
      throw new Error("expected resolved result");
    }
    expect(result.detail).toMatchObject({
      ledger: "email_action",
      link_ref: prepared.view.plan.safe_ref,
      record_id: prepared.view.plan.plan_id,
      action_type: "email.send",
      plan_state: "awaiting_approval",
      verification: "pending",
      notification: "pending",
      needs_attention: false,
    });
    expect(result.detail.dispatch_state).toBeUndefined();

    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain(SUBJECT_CANARY);
    expect(serialized).not.toContain(BODY_CANARY);
    expect(serialized).not.toContain(RECIPIENT_CANARY);
    expect(Object.keys(result.detail).sort()).toEqual(
      [
        "action_type",
        "ledger",
        "link_ref",
        "needs_attention",
        "notification",
        "plan_state",
        "record_id",
        "updated_at",
        "verification",
      ].sort(),
    );
    expect(h.connector.sendCount).toBe(0);
    expect(h.connector.queryCount).toBe(0);
  });

  it("social 安全引用映射到互动计划，摘要不含目标对象或反应载荷", () => {
    const h = harness();
    connectSocial(h);
    const plan = prepareSocial(h);
    unlock(h);

    const result = h.workbench.workbench.resolveLedgerLink(TEST_ACTOR, {
      ledger: "social_react",
      link_ref: plan.safe_ref,
    });

    expect(result.outcome).toBe("resolved");
    if (result.outcome !== "resolved") {
      throw new Error("expected resolved result");
    }
    expect(result.detail).toMatchObject({
      ledger: "social_react",
      link_ref: plan.safe_ref,
      record_id: plan.plan_id,
      action_type: "social.react",
      plan_state: "prepared",
      verification: "pending",
      notification: "pending",
      needs_attention: false,
    });
    expect(result.detail.dispatch_state).toBeUndefined();

    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain(SOCIAL_OBJECT_ID);
    expect(serialized).not.toContain(SOCIAL_OBJECT_VERSION);
    expect(serialized).not.toContain('"like"');
    expect(serialized).not.toContain('"present"');
    expect(h.socialConnector.reactCount).toBe(0);
    expect(h.socialConnector.queryCount).toBe(0);
  });
});

describe("E1-d-33 台账深链：课程安全引用", () => {
  it("课程上传安全引用映射到真实计划，摘要不含文件名或远端作业标识", () => {
    const h = harness();
    const plan = insertUploadPlan(h);
    unlock(h);

    const result = h.workbench.workbench.resolveLedgerLink(TEST_ACTOR, {
      ledger: "course_upload",
      link_ref: COURSE_UPLOAD_REF,
    });

    expect(result.outcome).toBe("resolved");
    expect(result.detail).toMatchObject({
      ledger: "course_upload",
      link_ref: COURSE_UPLOAD_REF,
      record_id: plan.plan_id,
      action_type: "course.upload",
      plan_state: "prepared",
      verification: "pending",
      notification: "not_applicable",
      needs_attention: false,
    });
    expect(result.detail.dispatch_state).toBeUndefined();

    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain(COURSE_FILE_CANARY);
    expect(serialized).not.toContain(COURSE_REMOTE_COURSE_ID);
    expect(serialized).not.toContain(COURSE_REMOTE_ASSIGNMENT_ID);
    expect(h.connector.sendCount).toBe(0);
    expect(h.connector.queryCount).toBe(0);
  });

  it("课程提交安全引用映射到提交计划，摘要不含基线或远端文件标识", () => {
    const h = harness();
    const plan = insertSubmissionPlan(h);
    unlock(h);

    const result = h.workbench.workbench.resolveLedgerLink(TEST_ACTOR, {
      ledger: "course_submission",
      link_ref: COURSE_SUBMISSION_REF,
    });

    expect(result.detail).toMatchObject({
      ledger: "course_submission",
      link_ref: COURSE_SUBMISSION_REF,
      record_id: plan.plan_id,
      action_type: "course.submit",
      plan_state: "prepared",
      verification: "pending",
      notification: "not_applicable",
      needs_attention: false,
    });
    expect(result.detail.dispatch_state).toBeUndefined();

    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain(COURSE_FILE_CANARY);
    expect(serialized).not.toContain("remote_file_canary_01");
    expect(serialized).not.toContain(COURSE_REMOTE_ASSIGNMENT_ID);
  });

  it("未知上传派发进入关注状态，并出现在带安全引用的维护投影里", () => {
    const h = harness();
    const plan = insertUploadPlan(h);
    insertUnknownUploadDispatch(h, plan);
    unlock(h);

    const result = h.workbench.workbench.resolveLedgerLink(TEST_ACTOR, {
      ledger: "course_upload",
      link_ref: COURSE_UPLOAD_REF,
    });
    expect(result.detail).toMatchObject({
      dispatch_state: "unknown",
      verification: "inconclusive",
      needs_attention: true,
    });

    const snapshot = h.workbench.workbench.getSnapshot(TEST_ACTOR);
    expect(snapshot.ledger_maintenance.entries).toHaveLength(1);
    expect(snapshot.ledger_maintenance.entries[0]).toMatchObject({
      ledger: "course_upload",
      safe_ref: COURSE_UPLOAD_REF,
      notification: "not_applicable",
      reasons: ["unknown_result"],
    });
  });

  it("旧课程行缺少安全引用时失败关闭，不回填猜测值", () => {
    const h = harness();
    insertUploadPlan(h, { safe_ref: undefined });
    insertSubmissionPlan(h, { safe_ref: undefined });
    unlock(h);

    for (const ledger of ["course_upload", "course_submission"] as const) {
      expectCode(
        () =>
          h.workbench.workbench.resolveLedgerLink(TEST_ACTOR, {
            ledger,
            link_ref: "action_ref_course_legacy_01",
          }),
        "precondition_failed",
      );
    }

    expect(h.connector.queryCount).toBe(0);
    expect(h.socialConnector.queryCount).toBe(0);
  });
});

describe("E1-d-4 台账深链：跨台账引用", () => {

  it("把邮件引用交给 social 台账或反向查询都拒绝，不跨台账查询", () => {
    const h = harness();
    connectEmail(h);
    connectSocial(h);
    const email = prepareEmail(h);
    const social = prepareSocial(h);
    unlock(h);

    expectCode(
      () =>
        h.workbench.workbench.resolveLedgerLink(TEST_ACTOR, {
          ledger: "social_react",
          link_ref: email.view.plan.safe_ref,
        }),
      "precondition_failed",
    );
    expectCode(
      () =>
        h.workbench.workbench.resolveLedgerLink(TEST_ACTOR, {
          ledger: "email_action",
          link_ref: social.safe_ref,
        }),
      "precondition_failed",
    );

    expect(h.connector.queryCount).toBe(0);
    expect(h.socialConnector.queryCount).toBe(0);
  });
});

describe("E1-d-4 台账深链：输入与身份边界", () => {
  it("不存在的引用返回 precondition_failed，非法台账或控制字符返回 invalid_request", () => {
    const h = harness();
    unlock(h);

    expectCode(
      () =>
        h.workbench.workbench.resolveLedgerLink(TEST_ACTOR, {
          ledger: "email_action",
          link_ref: "action_ref_missing1",
        }),
      "precondition_failed",
    );
    expectCode(
      () =>
        h.workbench.workbench.resolveLedgerLink(TEST_ACTOR, {
          ledger: "unknown_ledger",
          link_ref: "action_ref_000001",
        }),
      "invalid_request",
    );
    expectCode(
      () =>
        h.workbench.workbench.resolveLedgerLink(TEST_ACTOR, {
          ledger: "email_action",
          link_ref: "action_ref\u0000_000001",
        }),
      "invalid_request",
    );
  });

  it("未解锁返回 unauthenticated，其他 actor 返回 actor_mismatch", () => {
    const h = harness();
    connectEmail(h);
    const prepared = prepareEmail(h);
    const input = {
      ledger: "email_action" as const,
      link_ref: prepared.view.plan.safe_ref,
    };

    expectCode(
      () => h.workbench.workbench.resolveLedgerLink(TEST_ACTOR, input),
      "unauthenticated",
    );

    unlock(h);
    expectCode(
      () => h.workbench.workbench.resolveLedgerLink(OTHER_ACTOR, input),
      "actor_mismatch",
    );
  });
});

describe("E1-d-4 台账深链页面与维护页", () => {
  it("锁定页不含私密字段；解锁后邮件页只显示安全状态", () => {
    const h = harness();
    connectEmail(h);
    const prepared = prepareEmail(h);
    const input = {
      ledger: "email_action" as const,
      link_ref: prepared.view.plan.safe_ref,
    };

    const locked = h.workbench.workbench.getLedgerLinkPage(TEST_ACTOR, input);
    expect(locked.status).toBe(401);
    expect(locked.body).not.toContain(prepared.view.plan.safe_ref);
    expect(locked.body).not.toContain(SUBJECT_CANARY);
    expect(locked.body).not.toContain(BODY_CANARY);
    expect(locked.body).not.toContain(RECIPIENT_CANARY);

    unlock(h);
    const page = h.workbench.workbench.getLedgerLinkPage(TEST_ACTOR, input);
    expect(page.status).toBe(200);
    expect(page.body).toContain(prepared.view.plan.safe_ref);
    expect(page.body).toContain("email.send");
    expect(page.body).toContain("awaiting_approval");
    expect(page.body).not.toContain(prepared.view.plan.plan_id);
    expect(page.body).not.toContain(SUBJECT_CANARY);
    expect(page.body).not.toContain(BODY_CANARY);
    expect(page.body).not.toContain(RECIPIENT_CANARY);
    expect(page.body).not.toContain("<script");
    expect(page.body).not.toContain("http://");
    expect(page.body).not.toContain("https://");
  });

  it("课程台账页面只显示安全状态，不含真实主键或文件名", () => {
    const h = harness();
    const plan = insertUploadPlan(h);
    unlock(h);

    const page = h.workbench.workbench.getLedgerLinkPage(TEST_ACTOR, {
      ledger: "course_upload",
      link_ref: COURSE_UPLOAD_REF,
    });
    expect(page.status).toBe(200);
    expect(page.body).toContain(COURSE_UPLOAD_REF);
    expect(page.body).toContain("course.upload");
    expect(page.body).toContain("prepared");
    expect(page.body).not.toContain(plan.plan_id);
    expect(page.body).not.toContain(COURSE_FILE_CANARY);
    expect(page.body).not.toContain("<script");
    expect(page.body).not.toContain("https://");
  });

  it("快照包含跨台账维护投影，页面渲染 Ledger Maintenance", async () => {
    const h = harness({ connectorTimeoutMs: 25 });
    connectEmail(h);
    h.connector.queueSend({ kind: "hang" });
    const prepared = prepareEmail(h);
    const approval = h.actionCenter.actions.approve(TEST_ACTOR, {
      plan_id: prepared.view.plan.plan_id,
      expected_revision: prepared.view.plan.revision,
      nonce: prepared.approval_nonce,
    });
    const outcome = await h.actionCenter.actions.dispatch(TEST_ACTOR, {
      plan_id: prepared.view.plan.plan_id,
      expected_revision: approval.plan_revision + 1,
      approval_id: approval.approval_id,
      nonce: prepared.approval_nonce,
    });
    expect(outcome.plan.execution_state).toBe("unknown");
    unlock(h);

    const snapshot = h.workbench.workbench.getSnapshot(TEST_ACTOR);
    expect(snapshot.ledger_maintenance.total).toBe(1);
    const [entry] = snapshot.ledger_maintenance.entries;
    expect(entry).toMatchObject({
      ledger: "email_action",
      safe_ref: prepared.view.plan.safe_ref,
      plan_state: "unknown",
      reasons: ["unknown_result"],
    });

    const page = h.workbench.workbench.getPage(TEST_ACTOR);
    expect(page.status).toBe(200);
    expect(page.body).toContain("Ledger Maintenance");
    expect(page.body).toContain(prepared.view.plan.safe_ref);
    expect(page.body).not.toContain(SUBJECT_CANARY);
    expect(page.body).not.toContain(BODY_CANARY);
  });
});
