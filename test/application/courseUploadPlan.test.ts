/**
 * 课程上传计划 L0：本地计划、远端作业读取与批准绑定。
 *
 * 所有用例使用合成账户、合成连接器与合成文件快照，不访问网络；
 * 连接器端口没有写方法，因此本用例只能证明“读取并绑定”，不能证明上传。
 */

import { afterEach, describe, expect, it } from "vitest";
import {
  CourseUploadPlanService,
  discardCourseUploadPlan,
} from "../../src/application/courseUploadPlanService.js";
import { CourseFilePreflightService } from "../../src/application/courseFilePreflightService.js";
import { CourseReadService } from "../../src/application/courseReadService.js";
import { ConnectorAccountService } from "../../src/application/connectorAccountService.js";
import { ConnectorRegistry } from "../../src/application/connectorRegistry.js";
import { EMBEDDED_APPROVAL_POLICY_VERSION } from "../../src/contracts/action.js";
import type { CourseFileSnapshot } from "../../src/contracts/course.js";
import { AppError } from "../../src/contracts/errors.js";
import { makeUploadPlanId } from "../../src/contracts/ids.js";
import type {
  AssignmentDetail,
  CourseReadConnector,
} from "../../src/ports/courseReadConnector.js";
import type { LocalFileSource } from "../../src/ports/localFileSource.js";
import {
  createHarness,
  TEST_ACTOR,
  type Harness,
} from "../support/harness.js";

const ACCOUNT_ID = "canvas-test-account";
const MANIFEST = {
  connector_id: "fake-course",
  service: "course",
  display_name: "合成课程平台",
  auth_kind: "personal_access_token",
  capabilities: ["course.read"],
  allowed_hosts: ["courses.example.test"],
  receipt_query: false,
};

class FakeLocalFileSource implements LocalFileSource {
  readonly calls: string[] = [];
  readonly entries = new Map<string, CourseFileSnapshot>();

  snapshot(path: string): CourseFileSnapshot {
    this.calls.push(path);
    const entry = this.entries.get(path);
    if (entry === undefined) {
      throw new AppError("precondition_failed", "文件不可读");
    }
    return entry;
  }
}

class FakeCourseConnector implements CourseReadConnector {
  readonly connector_id = "fake-course";
  subject = "synthetic-user";
  detail: AssignmentDetail = {
    remote_assignment_id: "7",
    remote_course_id: "1001",
    name: "Synthetic Assignment",
    due_at: "2026-11-20T15:59:00Z",
    updated_at: "2026-11-01T00:00:00Z",
    submission_types: ["online_upload"],
    allowed_extensions: ["pdf", "txt"],
    published: true,
  };
  readonly calls: string[] = [];

  async readSubject() {
    this.calls.push("readSubject");
    return { remote_user_id: this.subject };
  }

  async listCourses(): Promise<never> {
    throw new Error("unused");
  }

  async listAssignments(): Promise<never> {
    throw new Error("unused");
  }

  async readAssignment(request: {
    readonly remote_course_id: string;
    readonly remote_assignment_id: string;
  }) {
    this.calls.push("readAssignment");
    return {
      ...this.detail,
      remote_course_id: request.remote_course_id,
      remote_assignment_id: request.remote_assignment_id,
    };
  }

  async readSubmission(): Promise<never> {
    throw new Error("unused");
  }
}

const harnesses: Harness[] = [];

afterEach(() => {
  while (harnesses.length > 0) {
    harnesses.pop()?.cleanup();
  }
});

function snapshot(
  name: string,
  byteLength: number,
  digest: string,
): CourseFileSnapshot {
  return { name, byte_length: byteLength, digest_sha256: digest };
}

function setup(options: { approvalTtlMs?: number } = {}) {
  const h = createHarness();
  harnesses.push(h);
  const accounts = new ConnectorAccountService(
    h.deps,
    new ConnectorRegistry([MANIFEST]),
  );
  accounts.connect(TEST_ACTOR, {
    account_id: ACCOUNT_ID,
    connector_id: "fake-course",
    subject: "synthetic-user",
  });
  const files = new FakeLocalFileSource();
  files.entries.set(
    "/synthetic/report.pdf",
    snapshot("report.pdf", 42, "a".repeat(64)),
  );
  files.entries.set(
    "/synthetic/notes.txt",
    snapshot("notes.txt", 17, "b".repeat(64)),
  );
  const connector = new FakeCourseConnector();
  const courseRead = new CourseReadService({ deps: h.deps, connector });
  const preflight = new CourseFilePreflightService({
    deps: h.deps,
    files,
  });
  const service = new CourseUploadPlanService({
    deps: h.deps,
    preflight,
    courseRead,
    ...(options.approvalTtlMs === undefined
      ? {}
      : { approvalTtlMs: options.approvalTtlMs }),
  });
  return { h, accounts, files, connector, service };
}

async function expectCode(
  action: () => unknown,
  code: string,
): Promise<AppError> {
  try {
    await action();
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).code).toBe(code);
    return error as AppError;
  }
  throw new Error(`expected ${code}`);
}

function prepareInput() {
  return {
    account_id: ACCOUNT_ID,
    remote_course_id: "1001",
    remote_assignment_id: "7",
    files: [
      { path: "/synthetic/report.pdf" },
      { path: "/synthetic/notes.txt" },
    ],
  };
}

describe("course upload plan", () => {
  it("prepares a plan bound to the assignment and file snapshot", async () => {
    const { h, files, connector, service } = setup();

    const plan = await service.prepare(TEST_ACTOR, prepareInput());

    expect(plan.plan_id).toMatch(/^upload_[A-Za-z0-9_-]{4,}$/u);
    expect(plan.revision).toBe(1);
    expect(plan.safe_ref).toMatch(/^action_ref_[A-Za-z0-9][A-Za-z0-9_-]{3,}$/u);
    expect(plan.state).toBe("prepared");
    expect(plan.approval).toBeUndefined();
    expect(plan.assignment).toEqual({
      name: "Synthetic Assignment",
      due_at: "2026-11-20T15:59:00Z",
      updated_at: "2026-11-01T00:00:00Z",
      submission_types: ["online_upload"],
      allowed_extensions: ["pdf", "txt"],
      published: true,
    });
    expect(plan.files.map((file) => file.name)).toEqual([
      "report.pdf",
      "notes.txt",
    ]);
    expect(plan.total_bytes).toBe(59);
    expect(plan.snapshot_digest).toMatch(/^[0-9a-f]{64}$/u);
    expect(plan.plan_digest).toMatch(/^[0-9a-f]{64}$/u);
    expect(plan.created_at).toBe(h.clock.now());
    expect(files.calls).toEqual([
      "/synthetic/report.pdf",
      "/synthetic/notes.txt",
    ]);
    expect(connector.calls).toEqual(["readSubject", "readAssignment"]);

    const stored = h.deps.store.read((tx) =>
      tx.findCourseUploadPlan(makeUploadPlanId(plan.plan_id)),
    );
    expect(stored?.plan_digest).toBe(plan.plan_digest);

    const logs = h.logLines.join("\n");
    expect(logs).not.toContain("Synthetic Assignment");
    expect(logs).not.toContain("report.pdf");
    expect(logs).not.toContain("/synthetic");
    expect(logs).not.toContain(plan.plan_digest);
  });

  it("approves only after re-reading the same files and assignment", async () => {
    const { h, files, connector, service } = setup();

    const plan = await service.prepare(TEST_ACTOR, prepareInput());
    const approved = await service.approve(TEST_ACTOR, {
      plan_id: plan.plan_id,
      expected_revision: plan.revision,
      files: prepareInput().files,
    });

    const account = h.deps.store.read((tx) => tx.findAccount(ACCOUNT_ID));
    if (account === undefined) {
      throw new Error("missing synthetic account");
    }

    expect(approved.state).toBe("approved");
    expect(approved.revision).toBe(2);
    if (approved.approval === undefined) {
      throw new Error("missing approval");
    }
    const { nonce_ref, ...approvalRest } = approved.approval;
    expect(approvalRest).toEqual({
      approved_by: "local_user",
      approved_at: h.clock.now(),
      approver: {
        actor_id: TEST_ACTOR.actor_id,
        surface: TEST_ACTOR.surface,
        verified: true,
      },
      account_subject_ref: account.subject_ref,
      consent_version: account.consent_version,
      policy_version: EMBEDDED_APPROVAL_POLICY_VERSION,
      expires_at: "2026-11-14T00:15:00.000Z",
      plan_revision: 1,
      plan_digest: plan.plan_digest,
      snapshot_digest: plan.snapshot_digest,
    });
    expect(nonce_ref).toMatchObject({
      object_kind: "approval_nonce",
      sensitivity: "private",
      generation: 1,
      object_revision: 1,
    });
    expect(approved.plan_digest).toBe(plan.plan_digest);
    expect(files.calls).toEqual([
      "/synthetic/report.pdf",
      "/synthetic/notes.txt",
      "/synthetic/report.pdf",
      "/synthetic/notes.txt",
    ]);
    expect(connector.calls).toEqual([
      "readSubject",
      "readAssignment",
      "readSubject",
      "readAssignment",
    ]);
  });

  it("refuses approval when a file version changed and keeps zero writes", async () => {
    const { h, files, service } = setup();

    const plan = await service.prepare(TEST_ACTOR, prepareInput());
    files.entries.set(
      "/synthetic/report.pdf",
      snapshot("report.pdf", 43, "c".repeat(64)),
    );

    await expectCode(
      () =>
        service.approve(TEST_ACTOR, {
          plan_id: plan.plan_id,
          expected_revision: plan.revision,
          files: prepareInput().files,
        }),
      "precondition_failed",
    );

    const stored = h.deps.store.read((tx) =>
      tx.findCourseUploadPlan(makeUploadPlanId(plan.plan_id)),
    );
    expect(stored?.state).toBe("prepared");
    expect(stored?.revision).toBe(1);
    expect(stored?.approval).toBeUndefined();
  });

  it("refuses approval when the remote assignment changed", async () => {
    const { connector, service } = setup();

    const plan = await service.prepare(TEST_ACTOR, prepareInput());
    connector.detail = {
      ...connector.detail,
      updated_at: "2026-11-03T00:00:00Z",
    };

    await expectCode(
      () =>
        service.approve(TEST_ACTOR, {
          plan_id: plan.plan_id,
          expected_revision: plan.revision,
          files: prepareInput().files,
        }),
      "precondition_failed",
    );
  });

  it("rejects closed, unpublished and non-upload assignments before writing", async () => {
    for (const [change, code] of [
      [{ lock_at: "2026-11-13T00:00:00Z" }, "precondition_failed"],
      [{ published: false }, "precondition_failed"],
      [{ submission_types: ["online_text_entry"] }, "precondition_failed"],
      [{ allowed_extensions: ["docx"] }, "precondition_failed"],
    ] as const) {
      const { h, connector, service } = setup();
      connector.detail = { ...connector.detail, ...change };
      await expectCode(
        () => service.prepare(TEST_ACTOR, prepareInput()),
        code,
      );
      expect(h.deps.store.read((tx) => tx.countCourseUploadPlans())).toBe(0);
    }
  });

  it("allows re-approval after the local approval expired", async () => {
    const { h, service } = setup({ approvalTtlMs: 1_000 });

    const plan = await service.prepare(TEST_ACTOR, prepareInput());
    const first = await service.approve(TEST_ACTOR, {
      plan_id: plan.plan_id,
      expected_revision: plan.revision,
      files: prepareInput().files,
    });
    await expectCode(
      () =>
        service.approve(TEST_ACTOR, {
          plan_id: first.plan_id,
          expected_revision: first.revision,
          files: prepareInput().files,
        }),
      "precondition_failed",
    );

    h.clock.advanceMs(1_001);
    const renewed = await service.approve(TEST_ACTOR, {
      plan_id: first.plan_id,
      expected_revision: first.revision,
      files: prepareInput().files,
    });
    expect(renewed.state).toBe("approved");
    expect(renewed.revision).toBe(3);
    expect(renewed.approval?.approved_at).toBe("2026-11-14T00:00:01.001Z");
  });

  it("discards locally without reading files, network or remote state", async () => {
    const { h, files, connector, service } = setup();

    const plan = await service.prepare(TEST_ACTOR, prepareInput());
    files.calls.length = 0;
    connector.calls.length = 0;

    const discarded = discardCourseUploadPlan(h.deps, TEST_ACTOR, {
      plan_id: plan.plan_id,
      expected_revision: plan.revision,
    });

    expect(discarded.state).toBe("discarded");
    expect(discarded.revision).toBe(2);
    expect(files.calls).toEqual([]);
    expect(connector.calls).toEqual([]);
    await expectCode(
      () =>
        service.approve(TEST_ACTOR, {
          plan_id: plan.plan_id,
          expected_revision: discarded.revision,
          files: prepareInput().files,
        }),
      "precondition_failed",
    );
  });

  it("enforces actor, revision and plan existence", async () => {
    const { h, service } = setup();
    const plan = await service.prepare(TEST_ACTOR, prepareInput());

    await expectCode(
      () =>
        service.prepare(
          { actor_id: "x", surface: "control_plane", verified: true },
          prepareInput(),
        ),
      "forbidden",
    );
    await expectCode(
      () =>
        service.approve(TEST_ACTOR, {
          plan_id: plan.plan_id,
          expected_revision: 99,
          files: prepareInput().files,
        }),
      "revision_conflict",
    );
    await expectCode(
      () =>
        service.approve(TEST_ACTOR, {
          plan_id: "upload_missing0001",
          expected_revision: 1,
          files: prepareInput().files,
        }),
      "precondition_failed",
    );
    await expectCode(
      () =>
        service.prepare(TEST_ACTOR, {
          ...prepareInput(),
          files: [{ path: "/synthetic/a\u0000b" }],
        }),
      "invalid_request",
    );
    expect(h.deps.store.read((tx) => tx.countCourseUploadPlans())).toBe(1);
  });

  it("rejects paused and mismatched accounts before planning", async () => {
    const paused = setup();
    paused.accounts.pause(TEST_ACTOR, {
      account_id: ACCOUNT_ID,
      expected_revision: 1,
    });
    await expectCode(
      () => paused.service.prepare(TEST_ACTOR, prepareInput()),
      "account_paused",
    );
    expect(paused.files.calls).toEqual([]);

    const mismatched = setup();
    mismatched.connector.subject = "another-user";
    await expectCode(
      () => mismatched.service.prepare(TEST_ACTOR, prepareInput()),
      "account_subject_mismatch",
    );
    expect(mismatched.h.deps.store.read((tx) => tx.countCourseUploadPlans())).toBe(0);
  });
});
