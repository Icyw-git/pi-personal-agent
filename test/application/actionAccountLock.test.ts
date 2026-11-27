/**
 * E1-d-22 L0：host 账户锁与跨 handler 共享。
 *
 * 锁由 host 创建并按账户注入；邮件、社交与课程派发不各自新建互不相识的锁。
 * 本文件只验证进程内串行语义与注入接线，全部使用合成账户、合成计划与
 * 失败即抛错的连接器，不产生任何远端调用。
 */

import { afterEach, describe, expect, it } from "vitest";
import { ConnectorRegistry } from "../../src/application/connectorRegistry.js";
import { ConnectorAccountService } from "../../src/application/connectorAccountService.js";
import { ActionService } from "../../src/application/actionService.js";
import { CourseFilePreflightService } from "../../src/application/courseFilePreflightService.js";
import { CourseReadService } from "../../src/application/courseReadService.js";
import { CourseSubmissionDispatchService } from "../../src/application/courseSubmissionDispatchService.js";
import { CourseUploadDispatchService } from "../../src/application/courseUploadDispatchService.js";
import { KeyedLock } from "../../src/application/keyedLock.js";
import { createSocialActionCenter } from "../../src/application/socialServices.js";
import type {
  CourseSubmissionPlan,
  CourseUploadPlan,
} from "../../src/contracts/course.js";
import { AppError } from "../../src/contracts/errors.js";
import {
  makePlanId,
  makeSubmissionPlanId,
  makeUploadPlanId,
} from "../../src/contracts/ids.js";
import type {
  AssignmentDetail,
  CourseReadConnector,
} from "../../src/ports/courseReadConnector.js";
import type { CourseSubmitConnector } from "../../src/ports/courseSubmitConnector.js";
import type { CourseUploadConnector } from "../../src/ports/courseUploadConnector.js";
import type {
  CourseFilePayloadSource,
  LocalFileSource,
} from "../../src/ports/localFileSource.js";
import {
  FAKE_SOCIAL_MANIFEST,
  FakeSocialReactConnector,
} from "../../src/adapters/fake/fakeSocialReactConnector.js";
import { FAKE_EMAIL_MANIFEST } from "../../src/adapters/fake/fakeEmailConnector.js";
import { FakeNotificationChannel } from "../../src/adapters/fake/fakeNotificationChannel.js";
import { createHarness, TEST_ACTOR, type Harness } from "../support/harness.js";

const COURSE_ACCOUNT = "canvas-lock-account";
const SOCIAL_ACCOUNT = "synthetic_social_lock";
const EMAIL_ACCOUNT = "synthetic_email_lock";
const NOW = "2026-11-15T00:00:00.000Z";

const COURSE_MANIFEST = {
  connector_id: "fake-course",
  service: "course",
  display_name: "合成课程平台",
  auth_kind: "personal_access_token",
  capabilities: [
    "course.read",
    "course.upload",
    "course.submit",
    "course.resubmit",
  ],
  allowed_hosts: ["courses.example.test"],
  receipt_query: false,
};

/** 记录真正进入临界区的键与并发峰值；包装动作而不是排队时刻。 */
class RecordingLock extends KeyedLock {
  readonly keys: string[] = [];
  private active = 0;
  maxActive = 0;

  override async run<T>(key: string, action: () => Promise<T>): Promise<T> {
    return super.run(key, async () => {
      this.keys.push(key);
      this.active += 1;
      this.maxActive = Math.max(this.maxActive, this.active);
      try {
        return await action();
      } finally {
        this.active -= 1;
      }
    });
  }
}

const harnesses: Harness[] = [];

afterEach(() => {
  while (harnesses.length > 0) {
    harnesses.pop()?.cleanup();
  }
});

function deferred(): { readonly promise: Promise<void>; readonly resolve: () => void } {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function courseHarness(): Harness {
  const h = createHarness();
  harnesses.push(h);
  return h;
}

function courseReadFor(h: Harness): CourseReadService {
  return new CourseReadService({ deps: h.deps, connector: unusedReadConnector });
}

const unusedReadConnector: CourseReadConnector = {
  connector_id: "fake-course",
  async readSubject() {
    throw new Error("不应读取远端身份");
  },
  async listCourses() {
    throw new Error("不应列出课程");
  },
  async listAssignments() {
    throw new Error("不应列出作业");
  },
  async readAssignment(): Promise<AssignmentDetail> {
    throw new Error("不应读取作业详情");
  },
  async readSubmission() {
    throw new Error("不应读取提交");
  },
};

const unusedFiles: LocalFileSource & CourseFilePayloadSource = {
  snapshot() {
    throw new Error("不应读取本地文件");
  },
  read() {
    throw new Error("不应读取文件字节");
  },
};

const unusedUploadConnector: CourseUploadConnector = {
  connector_id: "fake-course",
  async upload() {
    throw new Error("不应调用上传连接器");
  },
};

const unusedSubmitConnector: CourseSubmitConnector = {
  connector_id: "fake-course",
  async submit() {
    throw new Error("不应调用提交连接器");
  },
};

function uploadPlan(): CourseUploadPlan {
  return {
    plan_id: makeUploadPlanId("upload_0001"),
    revision: 2,
    account_id: COURSE_ACCOUNT,
    remote_course_id: "1001",
    remote_assignment_id: "7",
    assignment: {
      name: "合成作业",
      submission_types: ["online_upload"],
      allowed_extensions: ["pdf"],
      published: true,
    },
    files: [],
    total_bytes: 0,
    snapshot_digest: "snapshot-digest",
    plan_digest: "plan-digest",
    state: "approved",
    created_at: NOW,
    updated_at: NOW,
  };
}

function submissionPlan(): CourseSubmissionPlan {
  return {
    plan_id: makeSubmissionPlanId("submit_plan_0001"),
    revision: 2,
    mode: "first_submission",
    account_id: COURSE_ACCOUNT,
    remote_course_id: "1001",
    remote_assignment_id: "7",
    assignment: {
      name: "合成作业",
      submission_types: ["online_upload"],
      allowed_extensions: ["pdf"],
      published: true,
    },
    baseline: {
      remote_submission_id: "submission-1",
      workflow_state: "unsubmitted",
    },
    files: [
      {
        dispatch_id: "upload_dispatch_0001",
        remote_file_id: "remote-file-1",
        file: {
          name: "essay.pdf",
          byte_length: 4,
          digest_sha256: "a".repeat(64),
        },
      },
    ],
    plan_digest: "plan-digest",
    state: "approved",
    created_at: NOW,
    updated_at: NOW,
  };
}

describe("KeyedLock", () => {
  it("同一键按到达顺序串行", async () => {
    const lock = new KeyedLock();
    const order: string[] = [];
    const gate = deferred();

    const first = lock.run("account", async () => {
      order.push("first-start");
      await gate.promise;
      order.push("first-end");
    });
    const second = lock.run("account", async () => {
      order.push("second-start");
    });

    await flush();
    expect(order).toEqual(["first-start"]);
    gate.resolve();
    await Promise.all([first, second]);
    expect(order).toEqual(["first-start", "first-end", "second-start"]);
  });

  it("不同键并行推进且互不等待", async () => {
    const lock = new KeyedLock();
    const entered: string[] = [];
    const gate = deferred();

    const held = lock.run("account-a", async () => {
      entered.push("a-start");
      await gate.promise;
      entered.push("a-end");
    });
    const other = lock.run("account-b", async () => {
      entered.push("b-start");
    });

    await other;
    expect(entered).toEqual(["a-start", "b-start"]);
    gate.resolve();
    await held;
    expect(entered).toEqual(["a-start", "b-start", "a-end"]);
  });

  it("动作失败也会释放队列", async () => {
    const lock = new KeyedLock();
    await expect(
      lock.run("account", async () => {
        throw new Error("synthetic-failure");
      }),
    ).rejects.toThrow("synthetic-failure");

    await expect(lock.run("account", async () => "after-failure")).resolves.toBe(
      "after-failure",
    );
    await flush();
    expect(lock.pendingKeys).toBe(0);
  });
});

describe("课程派发使用 host 注入的账户锁", () => {
  it("上传与提交共享同一把锁，同账户不会并行进入派发", async () => {
    const h = courseHarness();
    const registry = new ConnectorRegistry([COURSE_MANIFEST]);
    const lock = new RecordingLock();

    const courseRead = courseReadFor(h);
    const preflight = new CourseFilePreflightService({
      deps: h.deps,
      files: unusedFiles,
    });
    const upload = new CourseUploadDispatchService({
      deps: h.deps,
      registry,
      connector: unusedUploadConnector,
      courseRead,
      preflight,
      payloads: unusedFiles,
      lock,
    });
    const submission = new CourseSubmissionDispatchService({
      deps: h.deps,
      registry,
      connector: unusedSubmitConnector,
      courseRead,
      lock,
    });

    const accounts = new ConnectorAccountService(h.deps, registry);
    accounts.connect(TEST_ACTOR, {
      account_id: COURSE_ACCOUNT,
      connector_id: "fake-course",
      subject: "synthetic-user",
    });
    h.deps.store.transaction((tx) => {
      tx.insertCourseUploadPlan(uploadPlan());
      tx.insertCourseSubmissionPlan(submissionPlan());
    });

    const held = deferred();
    const holder = lock.run(COURSE_ACCOUNT, async () => {
      await held.promise;
    });

    // 两次派发都会在锁内重新读取计划；revision 过期让它们在锁内立即失败，
    // 从而只验证排队与共享键，不触发预检、远端读取或连接器调用。
    const uploading = upload
      .dispatch(TEST_ACTOR, {
        plan_id: "upload_0001",
        expected_revision: 1,
        file_index: 0,
        file: { path: "/synthetic/lock.txt" },
      })
      .catch((error: unknown) => error);
    const submitting = submission
      .submit(TEST_ACTOR, {
        plan_id: "submit_plan_0001",
        expected_revision: 1,
      })
      .catch((error: unknown) => error);

    await flush();
    expect(lock.keys).toEqual([COURSE_ACCOUNT]);
    expect(lock.maxActive).toBe(1);

    held.resolve();
    const results = await Promise.all([holder, uploading, submitting]);
    expect(results[1]).toBeInstanceOf(AppError);
    expect((results[1] as AppError).code).toBe("revision_conflict");
    expect(results[2]).toBeInstanceOf(AppError);
    expect((results[2] as AppError).code).toBe("revision_conflict");

    expect(lock.keys).toEqual([
      COURSE_ACCOUNT,
      COURSE_ACCOUNT,
      COURSE_ACCOUNT,
    ]);
    expect(lock.maxActive).toBe(1);
  });

  it("能力门先于锁：未声明上传能力时不入队", async () => {
    const h = courseHarness();
    const readOnlyRegistry = new ConnectorRegistry([
      { ...COURSE_MANIFEST, capabilities: ["course.read"] },
    ]);
    const lock = new RecordingLock();
    const courseRead = courseReadFor(h);
    const preflight = new CourseFilePreflightService({
      deps: h.deps,
      files: unusedFiles,
    });
    const upload = new CourseUploadDispatchService({
      deps: h.deps,
      registry: readOnlyRegistry,
      connector: unusedUploadConnector,
      courseRead,
      preflight,
      payloads: unusedFiles,
      lock,
    });

    await expect(
      upload.dispatch(TEST_ACTOR, {
        plan_id: "upload_0001",
        expected_revision: 1,
        file_index: 0,
        file: { path: "/synthetic/lock.txt" },
      }),
    ).rejects.toMatchObject({ code: "forbidden" });
    expect(lock.keys).toEqual([]);
  });

  it("提交能力门仍在锁内：按账户入队后拒绝，不产生连接器调用", async () => {
    const h = courseHarness();
    const readOnlyRegistry = new ConnectorRegistry([
      { ...COURSE_MANIFEST, capabilities: ["course.read"] },
    ]);
    const lock = new RecordingLock();
    const submission = new CourseSubmissionDispatchService({
      deps: h.deps,
      registry: readOnlyRegistry,
      connector: unusedSubmitConnector,
      courseRead: courseReadFor(h),
      lock,
    });
    const accounts = new ConnectorAccountService(h.deps, readOnlyRegistry);
    accounts.connect(TEST_ACTOR, {
      account_id: COURSE_ACCOUNT,
      connector_id: "fake-course",
      subject: "synthetic-user",
    });
    h.deps.store.transaction((tx) => {
      tx.insertCourseSubmissionPlan(submissionPlan());
    });

    // revision 与模式检查在锁内先于能力门；拒绝仍按账户串行且零远端调用。
    await expect(
      submission.submit(TEST_ACTOR, {
        plan_id: "submit_plan_0001",
        expected_revision: 2,
        expected_mode: "first_submission",
      }),
    ).rejects.toMatchObject({ code: "forbidden" });
    expect(lock.keys).toEqual([COURSE_ACCOUNT]);
    expect(lock.maxActive).toBe(1);
  });
});

describe("社交派发使用 host 注入的账户锁", () => {
  it("组合根传入的锁按计划账户入队", async () => {
    const h = courseHarness();
    const lock = new RecordingLock();
    const center = createSocialActionCenter({
      deps: h.deps,
      connector: new FakeSocialReactConnector(),
      registry: new ConnectorRegistry([FAKE_SOCIAL_MANIFEST]),
      channel: new FakeNotificationChannel(),
      lock,
    });
    center.accounts.connectSynthetic(TEST_ACTOR, {
      account_id: SOCIAL_ACCOUNT,
      subject: "social@example.test",
      connector_id: FAKE_SOCIAL_MANIFEST.connector_id,
    });
    const plan = center.reactions.prepare(TEST_ACTOR, {
      account_id: SOCIAL_ACCOUNT,
      platform: "fake-social",
      object_kind: "post",
      object_id: "synthetic_post_0001",
      object_version: "post.object.v1",
      visibility: "private",
      reaction: "like",
      desired_state: "present",
      expires_in_ms: 600_000,
    });

    await expect(
      center.reactions.dispatch(TEST_ACTOR, {
        plan_id: makePlanId(plan.plan_id),
        expected_revision: plan.revision + 1,
      }),
    ).rejects.toMatchObject({ code: "revision_conflict" });

    expect(lock.keys).toEqual([SOCIAL_ACCOUNT]);
    expect(lock.maxActive).toBe(1);
  });
});

describe("邮件派发使用 host 注入的账户锁", () => {
  function approvedEmail(h: Harness): {
    readonly planId: string;
    readonly expectedRevision: number;
    readonly approvalId: string;
    readonly nonce: string;
  } {
    h.actionCenter.accounts.connectSynthetic(TEST_ACTOR, {
      account_id: EMAIL_ACCOUNT,
      subject: "email-lock@example.test",
      connector_id: FAKE_EMAIL_MANIFEST.connector_id,
    });
    const prepared = h.actionCenter.actions.prepare(TEST_ACTOR, {
      account_id: EMAIL_ACCOUNT,
      to: ["casey@example.test"],
      subject: "合成邮件：锁接线",
      body: "合成正文，不含真实个人信息。",
      visibility: "private",
      expires_in_ms: 600_000,
    });
    const approval = h.actionCenter.actions.approve(TEST_ACTOR, {
      plan_id: prepared.view.plan.plan_id,
      expected_revision: prepared.view.plan.revision,
      nonce: prepared.approval_nonce,
    });
    return {
      planId: prepared.view.plan.plan_id,
      expectedRevision: approval.plan_revision + 1,
      approvalId: approval.approval_id,
      nonce: prepared.approval_nonce,
    };
  }

  it("派发与核对都按计划账户进入注入的锁", async () => {
    const h = courseHarness();
    const target = approvedEmail(h);
    const lock = new RecordingLock();
    const actions = new ActionService({
      deps: h.deps,
      connector: h.connector,
      registry: h.registry,
      notifications: h.actionCenter.notifications,
      lock,
    });

    const outcome = await actions.dispatch(TEST_ACTOR, {
      plan_id: target.planId,
      expected_revision: target.expectedRevision,
      approval_id: target.approvalId,
      nonce: target.nonce,
    });
    expect(outcome.connector_called).toBe(true);
    expect(h.connector.sendCount).toBe(1);
    expect(lock.keys).toEqual([EMAIL_ACCOUNT]);
    expect(lock.maxActive).toBe(1);

    await actions.reconcile(TEST_ACTOR, { plan_id: target.planId });
    expect(lock.keys).toEqual([EMAIL_ACCOUNT, EMAIL_ACCOUNT]);
    expect(lock.maxActive).toBe(1);
  });

  it("能力门先于锁：未声明 email.send 时不入队且零调用", async () => {
    const h = courseHarness();
    const target = approvedEmail(h);
    const readOnlyRegistry = new ConnectorRegistry([
      { ...FAKE_EMAIL_MANIFEST, capabilities: ["email.read"] },
    ]);
    const lock = new RecordingLock();
    const actions = new ActionService({
      deps: h.deps,
      connector: h.connector,
      registry: readOnlyRegistry,
      notifications: h.actionCenter.notifications,
      lock,
    });

    await expect(
      actions.dispatch(TEST_ACTOR, {
        plan_id: target.planId,
        expected_revision: target.expectedRevision,
        approval_id: target.approvalId,
        nonce: target.nonce,
      }),
    ).rejects.toMatchObject({ code: "forbidden" });
    expect(lock.keys).toEqual([]);
    expect(h.connector.sendCount).toBe(0);
  });
});
