/**
 * 课程提交计划与派发 L0：基线绑定、批准、能力门、意图先写与只读核验。
 *
 * 全部使用合成账户、合成连接器与内存存储；fake 提交连接器只记录请求，
 * 不产生真实远端提交。提交成功必须读回同一提交号/attempt 才算成功。
 */

import { afterEach, describe, expect, it } from "vitest";
import { CanvasSubmissionConnector } from "../../src/adapters/canvas/canvasSubmissionConnector.js";
import { CANVAS_HOST } from "../../src/adapters/canvas/manifest.js";
import { CourseReadService } from "../../src/application/courseReadService.js";
import { ConnectorAccountService } from "../../src/application/connectorAccountService.js";
import { ConnectorRegistry } from "../../src/application/connectorRegistry.js";
import { CourseSubmissionDispatchService } from "../../src/application/courseSubmissionDispatchService.js";
import type { DispatchReadiness } from "../../src/application/dispatchReadiness.js";
import { KeyedLock } from "../../src/application/keyedLock.js";
import {
  CourseSubmissionPlanService,
  discardCourseSubmissionPlan,
} from "../../src/application/courseSubmissionPlanService.js";
import type { CourseUploadDispatch } from "../../src/contracts/course.js";
import { EMBEDDED_APPROVAL_POLICY_VERSION } from "../../src/contracts/action.js";
import { AppError } from "../../src/contracts/errors.js";
import {
  makeCourseSubmissionDispatchId,
  makeSubmissionPlanId,
} from "../../src/contracts/ids.js";
import { readCanvasSubmissionScope } from "../../src/entries/r8CanvasSubmissionScope.js";
import { openPrivateDomainStoreReadOnly } from "../../src/infrastructure/sqlite/domainStore.js";
import { NullSafeLogger } from "../../src/ports/logger.js";
import type {
  CourseSubmitConnector,
  CourseSubmitOutcome,
  CourseSubmitRequest,
} from "../../src/ports/courseSubmitConnector.js";
import type {
  AssignmentDetail,
  CourseReadConnector,
  SubmissionSummary,
} from "../../src/ports/courseReadConnector.js";
import {
  createHarness,
  TEST_ACTOR,
  type Harness,
} from "../support/harness.js";
import { makeObjectRef } from "../support/factories.js";
import type { AccountConnection } from "../../src/contracts/action.js";
import type { LocalWorkbenchActor } from "../../src/contracts/common.js";

const ACCOUNT_ID = "canvas-test-account";
const COURSE_ID = "1001";
const ASSIGNMENT_ID = "7";

const MANIFEST = {
  connector_id: "fake-course",
  service: "course",
  display_name: "合成课程平台",
  auth_kind: "personal_access_token",
  capabilities: ["course.read", "course.upload", "course.submit"],
  allowed_hosts: ["courses.example.test"],
  receipt_query: false,
};

class FakeCourseConnector implements CourseReadConnector {
  constructor(readonly connector_id = "fake-course") {}
  subject = "synthetic-user";
  detail: AssignmentDetail = {
    remote_assignment_id: ASSIGNMENT_ID,
    remote_course_id: COURSE_ID,
    name: "Synthetic Submission Assignment",
    due_at: "2026-11-20T15:59:00Z",
    unlock_at: "2026-11-01T00:00:00Z",
    lock_at: "2026-11-20T15:59:00Z",
    updated_at: "2026-11-01T00:00:00Z",
    submission_types: ["online_upload"],
    allowed_extensions: ["pdf", "txt"],
    published: true,
  };
  submission: SubmissionSummary = {
    remote_submission_id: "sub-unsubmitted",
    remote_course_id: COURSE_ID,
    remote_assignment_id: ASSIGNMENT_ID,
    workflow_state: "unsubmitted",
  };
  submissionReads = 0;
  failSubmissionReads = false;

  async readSubject() {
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
    return {
      ...this.detail,
      remote_course_id: request.remote_course_id,
      remote_assignment_id: request.remote_assignment_id,
    };
  }

  async readSubmission(): Promise<SubmissionSummary> {
    this.submissionReads += 1;
    if (this.failSubmissionReads) {
      throw new AppError("connector_unavailable", "合成读回失败");
    }
    return this.submission;
  }
}

type SubmitProducer =
  | CourseSubmitOutcome
  | (() => Promise<CourseSubmitOutcome>);

class FakeSubmitConnector implements CourseSubmitConnector {
  readonly connector_id = "fake-course";
  readonly calls: CourseSubmitRequest[] = [];
  outcome: SubmitProducer = {
    kind: "succeeded",
    remote_submission_id: "sub-42",
    attempt: 1,
  };
  onCall: ((request: CourseSubmitRequest) => void) | undefined;

  async submit(request: CourseSubmitRequest): Promise<CourseSubmitOutcome> {
    this.calls.push(request);
    this.onCall?.(request);
    return typeof this.outcome === "function"
      ? this.outcome()
      : this.outcome;
  }
}

const harnesses: Harness[] = [];

afterEach(() => {
  while (harnesses.length > 0) {
    harnesses.pop()?.cleanup();
  }
});

function setup(
  options: {
    readonly capabilities?: readonly string[];
    readonly readiness?: DispatchReadiness;
    readonly transport?: CourseSubmitConnector;
  } = {},
) {
  const h = createHarness();
  harnesses.push(h);
  const connectorId = options.transport?.connector_id ?? MANIFEST.connector_id;
  const registry = new ConnectorRegistry([
    {
      ...MANIFEST,
      connector_id: connectorId,
      allowed_hosts: options.transport === undefined ? MANIFEST.allowed_hosts : [CANVAS_HOST],
      capabilities: options.capabilities ?? [...MANIFEST.capabilities],
    },
  ]);
  const accounts = new ConnectorAccountService(h.deps, registry);
  const subject = options.transport === undefined ? "synthetic-user" : "42";
  accounts.connect(TEST_ACTOR, {
    account_id: ACCOUNT_ID,
    connector_id: connectorId,
    subject,
  });

  const connector = new FakeCourseConnector(connectorId);
  connector.subject = subject;
  const courseRead = new CourseReadService({ deps: h.deps, connector });
  const plans = new CourseSubmissionPlanService({
    deps: h.deps,
    courseRead,
    approvalTtlMs: 60_000,
  });
  const submitConnector = new FakeSubmitConnector();
  const dispatch = new CourseSubmissionDispatchService({
    deps: h.deps,
    registry,
    connector: options.transport ?? submitConnector,
    courseRead,
    lock: new KeyedLock(),
    ...(options.readiness === undefined
      ? {}
      : { dispatchReadiness: options.readiness }),
  });
  return { h, registry, accounts, connector, plans, submitConnector, dispatch };
}

let uploadCounter = 0;

function insertUpload(
  h: Harness,
  overrides: Partial<CourseUploadDispatch> = {},
): CourseUploadDispatch {
  uploadCounter += 1;
  const dispatch: CourseUploadDispatch = {
    dispatch_id: `upload_dispatch_${String(uploadCounter).padStart(6, "0")}`,
    revision: 2,
    plan_id: `upload_plan_${String(uploadCounter).padStart(6, "0")}`,
    plan_revision: 2,
    file_index: 0,
    file: {
      name: `synthetic-${uploadCounter}.pdf`,
      byte_length: 32 + uploadCounter,
      digest_sha256: "a".repeat(64),
    },
    account_id: ACCOUNT_ID,
    remote_course_id: COURSE_ID,
    remote_assignment_id: ASSIGNMENT_ID,
    plan_digest: "b".repeat(64),
    snapshot_digest: "c".repeat(64),
    approval_expires_at: "2026-11-14T00:30:00.000Z",
    state: "succeeded",
    remote_file_id: `remote-file-${uploadCounter}`,
    recorded_at: "2026-11-14T00:00:00.000Z",
    updated_at: "2026-11-14T00:00:00.000Z",
    settled_at: "2026-11-14T00:00:00.000Z",
    ...overrides,
  };
  h.deps.store.transaction((tx) => {
    // 上传派发表对上传计划有外键；先写入父计划，再写已成功的派发。
    tx.insertCourseUploadPlan({
      plan_id: dispatch.plan_id,
      revision: dispatch.plan_revision,
      account_id: dispatch.account_id,
      remote_course_id: dispatch.remote_course_id,
      remote_assignment_id: dispatch.remote_assignment_id,
      assignment: {
        name: "Synthetic Upload Assignment",
        submission_types: ["online_upload"],
        allowed_extensions: ["pdf", "txt"],
        published: true,
      },
      files: [dispatch.file],
      total_bytes: dispatch.file.byte_length,
      snapshot_digest: dispatch.snapshot_digest,
      plan_digest: dispatch.plan_digest,
      state: "approved",
      created_at: dispatch.recorded_at,
      updated_at: dispatch.updated_at,
    });
    tx.insertCourseUploadDispatch(dispatch);
  });
  return dispatch;
}

function prepareInput(dispatchIds: readonly string[]) {
  return {
    account_id: ACCOUNT_ID,
    remote_course_id: COURSE_ID,
    remote_assignment_id: ASSIGNMENT_ID,
    upload_dispatch_ids: [...dispatchIds],
  };
}

async function approvedPlan(
  service: CourseSubmissionPlanService,
  dispatchIds: readonly string[],
) {
  const plan = await service.prepare(TEST_ACTOR, prepareInput(dispatchIds));
  return service.approve(TEST_ACTOR, {
    plan_id: plan.plan_id,
    expected_revision: plan.revision,
  });
}

function submitInput(plan: { readonly plan_id: string; readonly revision: number }) {
  return { plan_id: plan.plan_id, expected_revision: plan.revision };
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

function submissionDispatchCount(h: Harness): number {
  return h.deps.store.read((tx) => tx.countCourseSubmissionDispatches());
}

describe("course submission plan", () => {
  it("prepares a local plan from succeeded uploads with an unsubmitted baseline", async () => {
    const { h, plans, connector, submitConnector } = setup();
    const upload = insertUpload(h);

    const plan = await plans.prepare(TEST_ACTOR, prepareInput([upload.dispatch_id]));

    expect(plan.state).toBe("prepared");
    expect(plan.revision).toBe(1);
    expect(plan.safe_ref).toMatch(/^action_ref_[A-Za-z0-9][A-Za-z0-9_-]{3,}$/u);
    expect(plan.baseline.workflow_state).toBe("unsubmitted");
    expect(plan.files).toHaveLength(1);
    expect(plan.files[0]?.dispatch_id).toBe(upload.dispatch_id);
    expect(plan.files[0]?.remote_file_id).toBe(upload.remote_file_id);
    expect(plan.plan_digest).toMatch(/^[0-9a-f]{64}$/u);
    expect(connector.submissionReads).toBe(1);
    expect(submitConnector.calls).toEqual([]);
    expect(h.deps.store.read((tx) => tx.countCourseSubmissionPlans())).toBe(1);
    expect(submissionDispatchCount(h)).toBe(0);
  });

  it("refuses upload references that did not succeed or lack a remote id", async () => {
    const { h, plans } = setup();
    const unfinished = insertUpload(h, {
      state: "unknown",
      remote_file_id: undefined,
    });

    await expectCode(
      () => plans.prepare(TEST_ACTOR, prepareInput([unfinished.dispatch_id])),
      "precondition_failed",
    );
    expect(h.deps.store.read((tx) => tx.countCourseSubmissionPlans())).toBe(0);
  });

  it("refuses upload references outside the target assignment", async () => {
    const { h, plans } = setup();
    const other = insertUpload(h, { remote_assignment_id: "other" });

    await expectCode(
      () => plans.prepare(TEST_ACTOR, prepareInput([other.dispatch_id])),
      "precondition_failed",
    );
  });

  it("refuses duplicate dispatch or remote file references", async () => {
    const { h, plans } = setup();
    const first = insertUpload(h);
    const second = insertUpload(h, {
      remote_file_id: first.remote_file_id,
    });

    await expectCode(
      () =>
        plans.prepare(
          TEST_ACTOR,
          prepareInput([first.dispatch_id, first.dispatch_id]),
        ),
      "invalid_request",
    );
    await expectCode(
      () =>
        plans.prepare(
          TEST_ACTOR,
          prepareInput([first.dispatch_id, second.dispatch_id]),
        ),
      "invalid_request",
    );
  });

  it("refuses plans when the assignment already has a submission", async () => {
    const { h, plans, connector } = setup();
    const upload = insertUpload(h);
    connector.submission = {
      ...connector.submission,
      workflow_state: "submitted",
      submitted_at: "2026-11-10T00:00:00.000Z",
      attempt: 1,
    };

    await expectCode(
      () => plans.prepare(TEST_ACTOR, prepareInput([upload.dispatch_id])),
      "precondition_failed",
    );
  });

  it("approves with a revision-bound digest and a bounded expiry", async () => {
    const { h, plans } = setup();
    const upload = insertUpload(h);
    const plan = await plans.prepare(TEST_ACTOR, prepareInput([upload.dispatch_id]));

    const approved = await plans.approve(TEST_ACTOR, {
      plan_id: plan.plan_id,
      expected_revision: plan.revision,
    });

    expect(approved.state).toBe("approved");
    expect(approved.revision).toBe(2);
    expect(approved.approval?.plan_revision).toBe(1);
    expect(approved.approval?.plan_digest).toBe(plan.plan_digest);
    expect(approved.approval?.approved_by).toBe("local_user");
    const ttl =
      Date.parse(approved.approval?.expires_at ?? "") -
      Date.parse(h.clock.now());
    expect(ttl).toBe(60_000);
  });

  it("refuses approval after assignment or baseline drift", async () => {
    const assignmentDrift = setup();
    const first = insertUpload(assignmentDrift.h);
    const assignmentPlan = await assignmentDrift.plans.prepare(
      TEST_ACTOR,
      prepareInput([first.dispatch_id]),
    );
    assignmentDrift.connector.detail = {
      ...assignmentDrift.connector.detail,
      updated_at: "2026-11-02T00:00:00Z",
    };
    await expectCode(
      () =>
        assignmentDrift.plans.approve(TEST_ACTOR, {
          plan_id: assignmentPlan.plan_id,
          expected_revision: assignmentPlan.revision,
        }),
      "precondition_failed",
    );

    const baselineDrift = setup();
    const second = insertUpload(baselineDrift.h);
    const baselinePlan = await baselineDrift.plans.prepare(
      TEST_ACTOR,
      prepareInput([second.dispatch_id]),
    );
    baselineDrift.connector.submission = {
      ...baselineDrift.connector.submission,
      workflow_state: "submitted",
      submitted_at: "2026-11-10T00:00:00.000Z",
      attempt: 1,
    };
    await expectCode(
      () =>
        baselineDrift.plans.approve(TEST_ACTOR, {
          plan_id: baselinePlan.plan_id,
          expected_revision: baselinePlan.revision,
        }),
      "precondition_failed",
    );
  });

  it("enforces revision and discard semantics without contacting the connector", async () => {
    const { h, plans, submitConnector } = setup();
    const upload = insertUpload(h);
    const plan = await plans.prepare(TEST_ACTOR, prepareInput([upload.dispatch_id]));

    await expectCode(
      () =>
        plans.approve(TEST_ACTOR, {
          plan_id: plan.plan_id,
          expected_revision: 9,
        }),
      "revision_conflict",
    );

    const discarded = discardCourseSubmissionPlan(h.deps, TEST_ACTOR, {
      plan_id: plan.plan_id,
      expected_revision: plan.revision,
    });
    expect(discarded.state).toBe("discarded");
    expect(discarded.revision).toBe(2);
    await expectCode(
      () =>
        discardCourseSubmissionPlan(h.deps, TEST_ACTOR, {
          plan_id: plan.plan_id,
          expected_revision: discarded.revision,
        }),
      "precondition_failed",
    );
    expect(submitConnector.calls).toEqual([]);
  });
});

describe("course submission dispatch", () => {
  it("reads the approved Canvas rehearsal scope from a read-only store without contacting Canvas", async () => {
    const noRemoteAccess = () => { throw new Error("scope must not access Canvas"); };
    const transport = new CanvasSubmissionConnector({
      mode: "first_submission",
      expectedStudentId: "42",
      accessToken: noRemoteAccess,
      fetchImpl: noRemoteAccess,
    });
    const { h, plans, connector } = setup({ transport });
    const upload = insertUpload(h, { remote_file_id: "601" });
    const plan = await approvedPlan(plans, [upload.dispatch_id]);
    const { submissionReads } = connector;
    const store = openPrivateDomainStoreReadOnly({ dataRoot: h.root, logger: new NullSafeLogger() });
    try {
      const read = (planRevision: number, planDigest: string) => readCanvasSubmissionScope(
        store, TEST_ACTOR, ACCOUNT_ID, plan.plan_id, h.clock.now(),
        { plan_revision: planRevision, plan_digest: planDigest },
      );
      expect(read(plan.revision, plan.plan_digest)).toEqual({
        plan_id: plan.plan_id,
        plan_revision: plan.revision,
        plan_digest: plan.plan_digest,
        mode: "first_submission",
        account_id: ACCOUNT_ID,
        account_subject: "42",
        remote_course_id: COURSE_ID,
        remote_assignment_id: ASSIGNMENT_ID,
        assignment_name: connector.detail.name,
        baseline: plan.baseline,
        supersedes: null,
        files: [{ ...upload.file, remote_file_id: "601" }],
        approval_expires_at: plan.approval?.expires_at,
        max_dispatches: 1,
        remote_preflight: "not_run",
      });
      await expectCode(() => read(plan.revision + 1, plan.plan_digest), "revision_conflict");
      await expectCode(() => read(plan.revision, "0".repeat(64)), "payload_digest_mismatch");
      h.clock.advanceMs(60_000);
      await expectCode(() => read(plan.revision, plan.plan_digest), "approval_expired");
      expect(connector.submissionReads).toBe(submissionReads);
      expect(store.read((tx) => tx.findCourseSubmissionPlan(makeSubmissionPlanId(plan.plan_id)))).toEqual(plan);
      expect(submissionDispatchCount(h)).toBe(0);
    } finally {
      store.close();
    }
  });

  it.each(["accepted", "response lost", "different student", "file missing", "new attempt", "readback changed"] as const)(
    "uses the Canvas first-submission wire format behind the synthetic ledger (%s)",
    async (scenario) => {
      let postCount = 0;
      let stateDuringPost: string | undefined;
      const token = "CANVAS-SYNTHETIC-SUBMIT-TOKEN";
      const transport = new CanvasSubmissionConnector({
        mode: "first_submission",
        expectedStudentId: "42",
        accessToken: () => token,
        fetchImpl: async (url, init) => {
          postCount += 1;
          expect(url).toBe(`https://${CANVAS_HOST}/api/v1/courses/${COURSE_ID}/assignments/${ASSIGNMENT_ID}/submissions`);
          expect(init?.method).toBe("POST");
          expect(init?.redirect).toBe("error");
          expect(new Headers(init?.headers).get("authorization")).toBe(`Bearer ${token}`);
          expect(Array.from(init?.body as URLSearchParams)).toEqual([
            ["submission[submission_type]", "online_upload"],
            ["submission[file_ids][]", "601"],
          ]);
          stateDuringPost = h.store.read((tx) =>
            tx.findCourseSubmissionDispatchByPlan(makeSubmissionPlanId(plan.plan_id))?.state
          );
          if (scenario === "response lost") throw new Error("synthetic socket closed");
          connector.submission = {
            remote_course_id: COURSE_ID, remote_assignment_id: ASSIGNMENT_ID,
            remote_submission_id: "412", workflow_state: "submitted", attempt: 1,
            submitted_at: "2026-11-14T00:01:00.000Z",
            attachment_ids: scenario === "readback changed" ? ["702"] : ["701"],
          };
          return Response.json({
            id: 412, assignment_id: ASSIGNMENT_ID, user_id: scenario === "different student" ? 43 : 42,
            attempt: scenario === "new attempt" ? 2 : 1, submission_type: "online_upload",
            attachments: scenario === "file missing" ? [] : [{ id: 701 }],
          }, { status: 201 });
        },
      });
      const { h, registry, plans, connector, dispatch } = setup({ transport });
      const upload = insertUpload(h, { remote_file_id: "601" });
      const plan = await approvedPlan(plans, [upload.dispatch_id]);
      expect(postCount).toBe(0);
      let dispatchService = dispatch;
      const result = await dispatchService.submit(TEST_ACTOR, submitInput(plan));
      expect(stateDuringPost).toBe("intent_recorded");
      expect(result.state).toBe(scenario === "accepted" ? "succeeded" : "unknown");
      if (scenario === "accepted") expect(result).toMatchObject({ remote_submission_id: "412", attempt: 1 });
      if (scenario === "readback changed") {
        expect(result.error_code).toBe("verification_mismatch");
        h.reopen();
        const stored = h.deps.store.read((tx) => tx.findCourseSubmissionAcknowledgment(
          makeCourseSubmissionDispatchId(result.dispatch_id),
        ));
        expect(stored).toEqual({
          remote_submission_id: "412", attempt: 1, attachment_set_digest: expect.stringMatching(/^[a-f0-9]{64}$/u),
        });
        dispatchService = new CourseSubmissionDispatchService({
          deps: h.deps, registry, connector: transport, lock: new KeyedLock(),
          courseRead: new CourseReadService({ deps: h.deps, connector }),
        });
        const input = { plan_id: plan.plan_id };
        expect(await dispatchService.reconcile(TEST_ACTOR, input)).toMatchObject({ state: "unknown" });
        connector.submission = { ...connector.submission, attachment_ids: ["701"] };
        expect(await dispatchService.reconcile(TEST_ACTOR, input)).toMatchObject({
          dispatch_id: result.dispatch_id, state: "succeeded", remote_submission_id: "412",
        });
      }
      await expectCode(() => dispatchService.submit(TEST_ACTOR, submitInput(plan)), "action_already_dispatched");
      await expectCode(
        () => readCanvasSubmissionScope(h.store, TEST_ACTOR, ACCOUNT_ID, plan.plan_id, h.clock.now()),
        "action_already_dispatched",
      );
      expect(postCount).toBe(1);
      expect(JSON.stringify(result)).not.toContain(token);
      expect(h.logLines.join("\n")).not.toContain(token);
    },
  );

  it("refuses to use the Canvas first-submission adapter for resubmission", async () => {
    const transport = new CanvasSubmissionConnector({
      mode: "first_submission",
      expectedStudentId: "42",
      accessToken: () => { throw new Error("credential access is forbidden for resubmission"); },
      fetchImpl: async () => { throw new Error("rejected requests must not reach transport"); },
    });
    await expect(transport.submit({
      mode: "resubmit", account_id: ACCOUNT_ID, remote_course_id: COURSE_ID,
      remote_assignment_id: ASSIGNMENT_ID, files: [], plan_digest: "a".repeat(64), allowed_hosts: [CANVAS_HOST],
    })).resolves.toEqual({ kind: "failed", error_code: "scope_denied" });
  });

  it("records the intent before calling and settles only after read-back", async () => {
    const { h, plans, connector, submitConnector, dispatch } = setup();
    const upload = insertUpload(h);
    const plan = await approvedPlan(plans, [upload.dispatch_id]);
    const submitted: SubmissionSummary = {
      remote_submission_id: "sub-42",
      remote_course_id: COURSE_ID,
      remote_assignment_id: ASSIGNMENT_ID,
      workflow_state: "submitted",
      submitted_at: "2026-11-14T00:01:00.000Z",
      attempt: 1,
    };
    let stateDuringCall: string | undefined;
    submitConnector.onCall = () => {
      const row = h.deps.store.read((tx) =>
        tx.findCourseSubmissionDispatchByPlan(
          makeSubmissionPlanId(plan.plan_id),
        ),
      );
      stateDuringCall = row?.state;
      connector.submission = submitted;
    };

    const result = await dispatch.submit(TEST_ACTOR, submitInput(plan));

    expect(stateDuringCall).toBe("intent_recorded");
    expect(result.state).toBe("succeeded");
    expect(result.revision).toBe(2);
    expect(result.remote_submission_id).toBe("sub-42");
    expect(result.attempt).toBe(1);
    expect(result.workflow_state).toBe("submitted");
    expect(result.submitted_at).toBe("2026-11-14T00:01:00.000Z");
    expect(result.settled_at).toBe(h.clock.now());
    expect(submitConnector.calls).toHaveLength(1);
    expect(submitConnector.calls[0]?.allowed_hosts).toEqual([
      "courses.example.test",
    ]);
    expect(submitConnector.calls[0]?.plan_digest).toBe(plan.plan_digest);
    expect(submitConnector.calls[0]?.files).toEqual(plan.files);

    const stored = h.deps.store.read((tx) =>
      tx.findCourseSubmissionDispatch(
        makeCourseSubmissionDispatchId(result.dispatch_id),
      ),
    );
    expect(stored?.state).toBe("succeeded");
    expect(stored?.remote_submission_id).toBe("sub-42");

    const logs = h.logLines.join("\n");
    expect(logs).not.toContain(plan.plan_digest);
    expect(logs).not.toContain("sub-42");
    expect(logs).not.toContain(upload.file.name);
  });

  it("fails closed on the capability gate before any read or network call", async () => {
    const { h, plans, connector, submitConnector, dispatch } = setup({
      capabilities: ["course.read"],
    });
    const upload = insertUpload(h);
    // 计划与批准走只读链路，不受提交能力门影响。
    const plan = await approvedPlan(plans, [upload.dispatch_id]);
    connector.submissionReads = 0;

    await expectCode(
      () => dispatch.submit(TEST_ACTOR, submitInput(plan)),
      "forbidden",
    );

    expect(connector.submissionReads).toBe(0);
    expect(submitConnector.calls).toEqual([]);
    expect(submissionDispatchCount(h)).toBe(0);
  });

  it("refuses unapproved, stale-revision or expired plans before contact", async () => {
    const unapproved = setup();
    const first = insertUpload(unapproved.h);
    const prepared = await unapproved.plans.prepare(
      TEST_ACTOR,
      prepareInput([first.dispatch_id]),
    );
    await expectCode(
      () => unapproved.dispatch.submit(TEST_ACTOR, submitInput(prepared)),
      "precondition_failed",
    );

    const stale = setup();
    const second = insertUpload(stale.h);
    const stalePlan = await approvedPlan(stale.plans, [second.dispatch_id]);
    await expectCode(
      () =>
        stale.dispatch.submit(TEST_ACTOR, {
          ...submitInput(stalePlan),
          expected_revision: stalePlan.revision + 1,
        }),
      "revision_conflict",
    );

    const expired = setup();
    const third = insertUpload(expired.h);
    const expiredPlan = await approvedPlan(expired.plans, [third.dispatch_id]);
    expired.h.clock.advanceMs(60_001);
    await expectCode(
      () => expired.dispatch.submit(TEST_ACTOR, submitInput(expiredPlan)),
      "approval_expired",
    );

    expect(unapproved.submitConnector.calls).toEqual([]);
    expect(stale.submitConnector.calls).toEqual([]);
    expect(expired.submitConnector.calls).toEqual([]);
    expect(submissionDispatchCount(unapproved.h)).toBe(0);
    expect(submissionDispatchCount(stale.h)).toBe(0);
    expect(submissionDispatchCount(expired.h)).toBe(0);
  });

  it("refuses assignment, baseline or upload-reference drift before the call", async () => {
    const assignmentDrift = setup();
    const first = insertUpload(assignmentDrift.h);
    const assignmentPlan = await approvedPlan(assignmentDrift.plans, [
      first.dispatch_id,
    ]);
    assignmentDrift.connector.detail = {
      ...assignmentDrift.connector.detail,
      updated_at: "2026-11-03T00:00:00Z",
    };
    await expectCode(
      () =>
        assignmentDrift.dispatch.submit(
          TEST_ACTOR,
          submitInput(assignmentPlan),
        ),
      "precondition_failed",
    );
    expect(assignmentDrift.submitConnector.calls).toEqual([]);
    expect(submissionDispatchCount(assignmentDrift.h)).toBe(0);

    const baselineDrift = setup();
    const second = insertUpload(baselineDrift.h);
    const baselinePlan = await approvedPlan(baselineDrift.plans, [
      second.dispatch_id,
    ]);
    baselineDrift.connector.submission = {
      ...baselineDrift.connector.submission,
      workflow_state: "submitted",
      submitted_at: "2026-11-10T00:00:00.000Z",
      attempt: 1,
    };
    await expectCode(
      () =>
        baselineDrift.dispatch.submit(TEST_ACTOR, submitInput(baselinePlan)),
      "precondition_failed",
    );
    expect(baselineDrift.submitConnector.calls).toEqual([]);
    expect(submissionDispatchCount(baselineDrift.h)).toBe(0);

    const uploadDrift = setup();
    const third = insertUpload(uploadDrift.h);
    const uploadPlan = await approvedPlan(uploadDrift.plans, [
      third.dispatch_id,
    ]);
    // 计划引用的上传记录若被改写，批准摘要随之失效；派发必须零调用拒绝。
    const storedPlan = uploadDrift.h.deps.store.read((tx) =>
      tx.findCourseSubmissionPlan(makeSubmissionPlanId(uploadPlan.plan_id)),
    );
    if (storedPlan === undefined) {
      throw new Error("plan missing");
    }
    uploadDrift.h.deps.store.transaction((tx) => {
      tx.updateCourseSubmissionPlan(
        {
          ...storedPlan,
          files: storedPlan.files.map((file) => ({
            ...file,
            remote_file_id: "remote-file-changed",
          })),
        },
        storedPlan.revision,
      );
    });
    await expectCode(
      () => uploadDrift.dispatch.submit(TEST_ACTOR, submitInput(uploadPlan)),
      "precondition_failed",
    );
    expect(uploadDrift.submitConnector.calls).toEqual([]);
    expect(submissionDispatchCount(uploadDrift.h)).toBe(0);
  });

  it("never dispatches the same plan twice", async () => {
    const { h, plans, connector, submitConnector, dispatch } = setup();
    const upload = insertUpload(h);
    const plan = await approvedPlan(plans, [upload.dispatch_id]);
    submitConnector.onCall = () => {
      connector.submission = {
        remote_submission_id: "sub-42",
        remote_course_id: COURSE_ID,
        remote_assignment_id: ASSIGNMENT_ID,
        workflow_state: "submitted",
        submitted_at: "2026-11-14T00:01:00.000Z",
        attempt: 1,
      };
    };

    await dispatch.submit(TEST_ACTOR, submitInput(plan));
    await expectCode(
      () => dispatch.submit(TEST_ACTOR, submitInput(plan)),
      "action_already_dispatched",
    );

    expect(submitConnector.calls).toHaveLength(1);
    expect(submissionDispatchCount(h)).toBe(1);
  });

  it("records unknown on read-back mismatch and does not retry", async () => {
    const { h, plans, connector, submitConnector, dispatch } = setup();
    const upload = insertUpload(h);
    const plan = await approvedPlan(plans, [upload.dispatch_id]);
    submitConnector.onCall = () => {
      connector.submission = {
        remote_submission_id: "sub-other",
        remote_course_id: COURSE_ID,
        remote_assignment_id: ASSIGNMENT_ID,
        workflow_state: "submitted",
        submitted_at: "2026-11-14T00:01:00.000Z",
        attempt: 1,
      };
    };

    const result = await dispatch.submit(TEST_ACTOR, submitInput(plan));

    expect(result.state).toBe("unknown");
    expect(result.error_code).toBe("verification_mismatch");
    expect(result.remote_submission_id).toBeUndefined();
    await expectCode(
      () => dispatch.submit(TEST_ACTOR, submitInput(plan)),
      "action_already_dispatched",
    );
    expect(submitConnector.calls).toHaveLength(1);
    expect(submissionDispatchCount(h)).toBe(1);
  });

  it("records unknown when read-back is unavailable", async () => {
    const { h, plans, connector, submitConnector, dispatch } = setup();
    const upload = insertUpload(h);
    const plan = await approvedPlan(plans, [upload.dispatch_id]);
    submitConnector.onCall = () => {
      connector.failSubmissionReads = true;
    };

    const result = await dispatch.submit(TEST_ACTOR, submitInput(plan));

    expect(result.state).toBe("unknown");
    expect(result.error_code).toBe("verification_unavailable");
    expect(result.remote_submission_id).toBeUndefined();
    await expectCode(
      () => dispatch.submit(TEST_ACTOR, submitInput(plan)),
      "action_already_dispatched",
    );
    expect(submitConnector.calls).toHaveLength(1);
    expect(submissionDispatchCount(h)).toBe(1);
  });

  it("treats a thrown connector error as unknown, never failed", async () => {
    const { h, plans, submitConnector, dispatch } = setup();
    const upload = insertUpload(h);
    const plan = await approvedPlan(plans, [upload.dispatch_id]);
    submitConnector.outcome = async () => {
      throw new Error("socket closed after request");
    };

    const result = await dispatch.submit(TEST_ACTOR, submitInput(plan));

    expect(result.state).toBe("unknown");
    expect(result.error_code).toBe("interrupted_needs_review");
    expect(submitConnector.calls).toHaveLength(1);
    expect(submissionDispatchCount(h)).toBe(1);
  });

  it("settles an explicit pre-send rejection as failed", async () => {
    const { h, plans, submitConnector, dispatch } = setup();
    const upload = insertUpload(h);
    const plan = await approvedPlan(plans, [upload.dispatch_id]);
    submitConnector.outcome = { kind: "failed", error_code: "forbidden" };

    const result = await dispatch.submit(TEST_ACTOR, submitInput(plan));

    expect(result.state).toBe("failed");
    expect(result.error_code).toBe("forbidden");
    expect(submissionDispatchCount(h)).toBe(1);
  });

  it("treats an invalid remote submission id as unknown", async () => {
    const { h, plans, submitConnector, dispatch } = setup();
    const upload = insertUpload(h);
    const plan = await approvedPlan(plans, [upload.dispatch_id]);
    submitConnector.outcome = {
      kind: "succeeded",
      remote_submission_id: "\u0000bad",
      attempt: 1,
    };

    const result = await dispatch.submit(TEST_ACTOR, submitInput(plan));

    expect(result.state).toBe("unknown");
    expect(result.error_code).toBe("connector_response_invalid");
    expect(result.remote_submission_id).toBeUndefined();
    expect(submissionDispatchCount(h)).toBe(1);
  });

  it("survives restart with the settled submission record", async () => {
    const { h, plans, connector, submitConnector, dispatch } = setup();
    const upload = insertUpload(h);
    const plan = await approvedPlan(plans, [upload.dispatch_id]);
    submitConnector.onCall = () => {
      connector.submission = {
        remote_submission_id: "sub-42",
        remote_course_id: COURSE_ID,
        remote_assignment_id: ASSIGNMENT_ID,
        workflow_state: "submitted",
        submitted_at: "2026-11-14T00:01:00.000Z",
        attempt: 1,
      };
    };
    const result = await dispatch.submit(TEST_ACTOR, submitInput(plan));

    h.reopen();

    const stored = h.deps.store.read((tx) =>
      tx.findCourseSubmissionDispatchByPlan(
        makeSubmissionPlanId(plan.plan_id),
      ),
    );
    expect(stored?.dispatch_id).toBe(result.dispatch_id);
    expect(stored?.state).toBe("succeeded");
    expect(stored?.remote_submission_id).toBe("sub-42");
    expect(
      h.deps.store.read((tx) => tx.listCourseSubmissionDispatches()),
    ).toHaveLength(1);
  });
});

describe("E1-d-26 课程提交：批准在意图写入时消费", () => {
  it("派发后提交计划批准带 consumed_at，批准修订不变且重启仍可读", async () => {
    const { h, plans, connector, submitConnector, dispatch } = setup();
    const upload = insertUpload(h);
    const plan = await approvedPlan(plans, [upload.dispatch_id]);
    const approval = plan.approval;
    if (approval === undefined) {
      throw new Error("missing approved plan");
    }
    submitConnector.onCall = () => {
      connector.submission = {
        remote_submission_id: "sub-42",
        remote_course_id: COURSE_ID,
        remote_assignment_id: ASSIGNMENT_ID,
        workflow_state: "submitted",
        submitted_at: "2026-11-14T00:01:00.000Z",
        attempt: 1,
      };
    };

    const result = await dispatch.submit(TEST_ACTOR, submitInput(plan));
    expect(result.state).toBe("succeeded");

    const stored = h.deps.store.read((tx) =>
      tx.findCourseSubmissionPlan(makeSubmissionPlanId(plan.plan_id)),
    );
    expect(stored?.approval?.consumed_at).toBe(h.clock.now());
    expect(stored?.approval?.plan_revision).toBe(approval.plan_revision);
    expect(stored?.approval?.plan_digest).toBe(approval.plan_digest);
    expect(stored?.approval?.expires_at).toBe(approval.expires_at);

    h.reopen();
    const reopened = h.deps.store.read((tx) =>
      tx.findCourseSubmissionPlan(makeSubmissionPlanId(plan.plan_id)),
    );
    expect(reopened?.approval?.consumed_at).toBe(h.clock.now());
  });

  it("已消费批准的计划在意图写入前被拒绝，连接器 0 次且无派发行", async () => {
    const { h, plans, submitConnector, dispatch } = setup();
    const upload = insertUpload(h);
    const plan = await approvedPlan(plans, [upload.dispatch_id]);
    const approval = plan.approval;
    if (approval === undefined) {
      throw new Error("missing approved plan");
    }
    h.deps.store.transaction((tx) => {
      tx.updateCourseSubmissionPlan(
        {
          ...plan,
          approval: { ...approval, consumed_at: h.clock.now() },
        },
        plan.revision,
      );
    });

    await expectCode(
      () => dispatch.submit(TEST_ACTOR, submitInput(plan)),
      "approval_consumed",
    );
    expect(submitConnector.calls).toEqual([]);
    expect(submissionDispatchCount(h)).toBe(0);
  });
});

const OTHER_ACTOR: LocalWorkbenchActor = {
  actor_id: "other-local-workbench",
  surface: "local_workbench",
  verified: true,
};

function readAccount(h: Harness): AccountConnection {
  const account = h.deps.store.read((tx) => tx.findAccount(ACCOUNT_ID));
  if (account === undefined) {
    throw new Error("missing synthetic account");
  }
  return account;
}

function mutateAccount(
  h: Harness,
  mutate: (account: AccountConnection) => AccountConnection,
): void {
  h.deps.store.transaction((tx) => {
    const account = tx.findAccount(ACCOUNT_ID);
    if (account === undefined) {
      throw new Error("missing synthetic account");
    }
    tx.updateAccount(
      { ...mutate(account), revision: account.revision + 1 },
      account.revision,
    );
  });
}

const SUBMITTED: SubmissionSummary = {
  remote_submission_id: "sub-42",
  remote_course_id: COURSE_ID,
  remote_assignment_id: ASSIGNMENT_ID,
  workflow_state: "submitted",
  submitted_at: "2026-11-14T00:01:00.000Z",
  attempt: 1,
};

describe("E1-d-27 课程提交：批准绑定 actor、账户主体与同意版本", () => {
  it("批准记录绑定批准人、当前账户主体与同意版本", async () => {
    const { h, plans } = setup();
    const upload = insertUpload(h);
    const plan = await approvedPlan(plans, [upload.dispatch_id]);
    const approval = plan.approval;
    if (approval === undefined) {
      throw new Error("missing approved plan");
    }
    const account = readAccount(h);

    expect(approval.approver).toEqual({
      actor_id: TEST_ACTOR.actor_id,
      surface: TEST_ACTOR.surface,
      verified: true,
    });
    expect(approval.account_subject_ref).toEqual(account.subject_ref);
    expect(approval.consent_version).toBe(account.consent_version);
    expect(Date.parse(approval.expires_at)).toBeGreaterThan(
      Date.parse(h.clock.now()),
    );
  });

  it("其他 actor 派发被拒绝，连接器 0 次且无派发行", async () => {
    const { h, plans, submitConnector, dispatch } = setup();
    const upload = insertUpload(h);
    const plan = await approvedPlan(plans, [upload.dispatch_id]);

    await expectCode(
      () => dispatch.submit(OTHER_ACTOR, submitInput(plan)),
      "actor_mismatch",
    );
    expect(submitConnector.calls).toEqual([]);
    expect(submissionDispatchCount(h)).toBe(0);
  });

  it("账户主体漂移后拒绝派发，连接器 0 次且无派发行", async () => {
    const { h, plans, submitConnector, dispatch } = setup();
    const upload = insertUpload(h);
    const plan = await approvedPlan(plans, [upload.dispatch_id]);
    mutateAccount(h, (account) => ({
      ...account,
      subject_ref: makeObjectRef("account_subject", "other-subject-object"),
    }));

    await expectCode(
      () => dispatch.submit(TEST_ACTOR, submitInput(plan)),
      "account_subject_mismatch",
    );
    expect(submitConnector.calls).toEqual([]);
    expect(submissionDispatchCount(h)).toBe(0);
  });

  it("账户同意版本漂移后拒绝派发，连接器 0 次且无派发行", async () => {
    const { h, plans, submitConnector, dispatch } = setup();
    const upload = insertUpload(h);
    const plan = await approvedPlan(plans, [upload.dispatch_id]);
    mutateAccount(h, (account) => ({
      ...account,
      consent_version: account.consent_version + 1,
    }));

    await expectCode(
      () => dispatch.submit(TEST_ACTOR, submitInput(plan)),
      "consent_missing",
    );
    expect(submitConnector.calls).toEqual([]);
    expect(submissionDispatchCount(h)).toBe(0);
  });

  it("旧格式批准拒绝派发，重新批准后仅在原记录上更新并可成功提交", async () => {
    const { h, plans, connector, submitConnector, dispatch } = setup();
    const upload = insertUpload(h);
    const plan = await approvedPlan(plans, [upload.dispatch_id]);
    const approval = plan.approval;
    if (approval === undefined) {
      throw new Error("missing approved plan");
    }
    h.deps.store.transaction((tx) => {
      tx.updateCourseSubmissionPlan(
        {
          ...plan,
          approval: {
            approved_by: "local_user",
            approved_at: approval.approved_at,
            expires_at: approval.expires_at,
            plan_revision: approval.plan_revision,
            plan_digest: approval.plan_digest,
          },
        },
        plan.revision,
      );
    });

    await expectCode(
      () => dispatch.submit(TEST_ACTOR, submitInput(plan)),
      "stale_approval",
    );
    expect(submitConnector.calls).toEqual([]);
    expect(submissionDispatchCount(h)).toBe(0);

    const reapproved = await plans.approve(TEST_ACTOR, {
      plan_id: plan.plan_id,
      expected_revision: plan.revision,
    });
    expect(reapproved.revision).toBe(plan.revision + 1);
    expect(reapproved.state).toBe("approved");
    expect(reapproved.approval?.approver?.actor_id).toBe(TEST_ACTOR.actor_id);

    submitConnector.onCall = () => {
      connector.submission = SUBMITTED;
    };
    const result = await dispatch.submit(TEST_ACTOR, submitInput(reapproved));
    expect(result.state).toBe("succeeded");
    expect(submitConnector.calls).toHaveLength(1);
    expect(submissionDispatchCount(h)).toBe(1);
  });
});

describe("E1-d-29 提交批准策略版本", () => {
  it("批准签发时绑定当前策略版本", async () => {
    const { h, plans } = setup();
    const upload = insertUpload(h);
    const plan = await approvedPlan(plans, [upload.dispatch_id]);
    expect(plan.approval?.policy_version).toBe(
      EMBEDDED_APPROVAL_POLICY_VERSION,
    );
  });

  it("策略版本漂移拒绝提交；重新批准后只提交一次", async () => {
    const { h, plans, connector, submitConnector, dispatch } = setup();
    const upload = insertUpload(h);
    const plan = await approvedPlan(plans, [upload.dispatch_id]);
    const approval = plan.approval;
    if (approval === undefined) {
      throw new Error("missing approved plan");
    }
    h.deps.store.transaction((tx) => {
      tx.updateCourseSubmissionPlan(
        {
          ...plan,
          approval: {
            ...approval,
            policy_version: EMBEDDED_APPROVAL_POLICY_VERSION + 1,
          },
        },
        plan.revision,
      );
    });

    const error = await expectCode(
      () => dispatch.submit(TEST_ACTOR, submitInput(plan)),
      "approval_invalidated",
    );
    expect(error.message).toContain("安全策略");
    expect(submitConnector.calls).toEqual([]);
    expect(submissionDispatchCount(h)).toBe(0);

    const reapproved = await plans.approve(TEST_ACTOR, {
      plan_id: plan.plan_id,
      expected_revision: plan.revision,
    });
    expect(reapproved.revision).toBe(plan.revision + 1);
    expect(reapproved.approval?.policy_version).toBe(
      EMBEDDED_APPROVAL_POLICY_VERSION,
    );

    submitConnector.onCall = () => {
      connector.submission = SUBMITTED;
    };
    const result = await dispatch.submit(TEST_ACTOR, submitInput(reapproved));
    expect(result.state).toBe("succeeded");
    expect(submitConnector.calls).toHaveLength(1);
    expect(submissionDispatchCount(h)).toBe(1);
  });

  it("缺少策略版本的旧批准以 stale_approval 拒绝，重新批准补齐后可提交", async () => {
    const { h, plans, connector, submitConnector, dispatch } = setup();
    const upload = insertUpload(h);
    const plan = await approvedPlan(plans, [upload.dispatch_id]);
    const approval = plan.approval;
    if (approval === undefined) {
      throw new Error("missing approved plan");
    }
    const { policy_version: _omitted, ...unversioned } = approval;
    h.deps.store.transaction((tx) => {
      tx.updateCourseSubmissionPlan(
        { ...plan, approval: unversioned },
        plan.revision,
      );
    });

    const error = await expectCode(
      () => dispatch.submit(TEST_ACTOR, submitInput(plan)),
      "stale_approval",
    );
    expect(error.message).toContain("策略版本");
    expect(submitConnector.calls).toEqual([]);
    expect(submissionDispatchCount(h)).toBe(0);

    const reapproved = await plans.approve(TEST_ACTOR, {
      plan_id: plan.plan_id,
      expected_revision: plan.revision,
    });
    expect(reapproved.approval?.policy_version).toBe(
      EMBEDDED_APPROVAL_POLICY_VERSION,
    );

    submitConnector.onCall = () => {
      connector.submission = SUBMITTED;
    };
    const result = await dispatch.submit(TEST_ACTOR, submitInput(reapproved));
    expect(result.state).toBe("succeeded");
    expect(submitConnector.calls).toHaveLength(1);
    expect(submissionDispatchCount(h)).toBe(1);
  });
});

describe("E1-d-28 提交批准 nonce", () => {
  it("nonce 对象缺失时零远端调用，重新批准签发新 nonce 后可提交一次", async () => {
    const { h, plans, connector, submitConnector, dispatch } = setup();
    const upload = insertUpload(h);
    const plan = await approvedPlan(plans, [upload.dispatch_id]);
    const nonce = plan.approval?.nonce_ref;
    if (nonce === undefined) {
      throw new Error("missing nonce");
    }
    expect(nonce).toMatchObject({
      object_kind: "approval_nonce",
      sensitivity: "private",
    });
    expect(h.deps.store.transaction((tx) => tx.deleteObject(nonce))).toBe(
      "deleted",
    );

    await expectCode(
      () => dispatch.submit(TEST_ACTOR, submitInput(plan)),
      "stale_approval",
    );
    expect(submitConnector.calls).toEqual([]);
    expect(submissionDispatchCount(h)).toBe(0);

    const reapproved = await plans.approve(TEST_ACTOR, {
      plan_id: plan.plan_id,
      expected_revision: plan.revision,
    });
    expect(reapproved.revision).toBe(plan.revision + 1);
    expect(reapproved.approval?.nonce_ref?.object_id).not.toBe(
      nonce.object_id,
    );

    submitConnector.onCall = () => {
      connector.submission = SUBMITTED;
    };
    const result = await dispatch.submit(TEST_ACTOR, submitInput(reapproved));
    expect(result.state).toBe("succeeded");
    expect(submitConnector.calls).toHaveLength(1);
    expect(submissionDispatchCount(h)).toBe(1);
  });
});

interface SubmissionReadGate {
  readonly entered: Promise<void>;
  readonly release: () => void;
}

/** 在远端提交状态复核处暂停，供测试在意图事务之前修改台账。 */
function gateSubmissionRead(
  connector: FakeCourseConnector,
): SubmissionReadGate {
  let release!: () => void;
  let entered!: () => void;
  const enteredPromise = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const original = connector.readSubmission.bind(connector);
  connector.readSubmission = async () => {
    entered();
    await gate;
    return original();
  };
  return { entered: enteredPromise, release };
}

async function settle<T>(
  promise: Promise<T>,
): Promise<
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: unknown }
> {
  try {
    return { ok: true, value: await promise };
  } catch (error) {
    return { ok: false, error };
  }
}

function expectRejectionCode(
  outcome:
    | { readonly ok: true; readonly value: unknown }
    | { readonly ok: false; readonly error: unknown },
  code: string,
): void {
  expect(outcome.ok).toBe(false);
  if (outcome.ok) {
    throw new Error(`expected ${code}`);
  }
  expect(outcome.error).toBeInstanceOf(AppError);
  expect((outcome.error as AppError).code).toBe(code);
}

function storedPlan(h: Harness, planId: string) {
  return h.deps.store.read((tx) =>
    tx.findCourseSubmissionPlan(makeSubmissionPlanId(planId)),
  );
}

describe("AUDIT-02 提交派发：意图事务内复查账户与批准", () => {
  it("远端复核期间撤销账户：零提交、无派发行、批准未消费", async () => {
    const { h, accounts, plans, connector, submitConnector, dispatch } = setup();
    const upload = insertUpload(h);
    const plan = await approvedPlan(plans, [upload.dispatch_id]);
    const gate = gateSubmissionRead(connector);

    const pending = settle(
      dispatch.submit(TEST_ACTOR, submitInput(plan)),
    );
    await gate.entered;
    const account = readAccount(h);
    accounts.revoke(TEST_ACTOR, {
      account_id: ACCOUNT_ID,
      expected_revision: account.revision,
    });
    gate.release();

    expectRejectionCode(await pending, "account_revoked");
    expect(submitConnector.calls).toEqual([]);
    expect(submissionDispatchCount(h)).toBe(0);
    expect(storedPlan(h, plan.plan_id)?.approval?.consumed_at).toBeUndefined();
  });

  it("远端复核期间同意版本漂移：零提交且无派发行", async () => {
    const { h, plans, connector, submitConnector, dispatch } = setup();
    const upload = insertUpload(h);
    const plan = await approvedPlan(plans, [upload.dispatch_id]);
    const gate = gateSubmissionRead(connector);

    const pending = settle(
      dispatch.submit(TEST_ACTOR, submitInput(plan)),
    );
    await gate.entered;
    mutateAccount(h, (account) => ({
      ...account,
      consent_version: account.consent_version + 1,
    }));
    gate.release();

    expectRejectionCode(await pending, "consent_missing");
    expect(submitConnector.calls).toEqual([]);
    expect(submissionDispatchCount(h)).toBe(0);
  });

  it("远端复核期间 nonce 被删除：失败关闭且批准未消费", async () => {
    const { h, plans, connector, submitConnector, dispatch } = setup();
    const upload = insertUpload(h);
    const plan = await approvedPlan(plans, [upload.dispatch_id]);
    const nonce = plan.approval?.nonce_ref;
    if (nonce === undefined) {
      throw new Error("missing nonce");
    }
    const gate = gateSubmissionRead(connector);

    const pending = settle(
      dispatch.submit(TEST_ACTOR, submitInput(plan)),
    );
    await gate.entered;
    expect(h.deps.store.transaction((tx) => tx.deleteObject(nonce))).toBe(
      "deleted",
    );
    gate.release();

    expectRejectionCode(await pending, "stale_approval");
    expect(submitConnector.calls).toEqual([]);
    expect(submissionDispatchCount(h)).toBe(0);
    expect(storedPlan(h, plan.plan_id)?.approval?.consumed_at).toBeUndefined();
  });

  it("远端复核期间计划被丢弃：以 revision_conflict 拒绝且零写入", async () => {
    const { h, plans, connector, submitConnector, dispatch } = setup();
    const upload = insertUpload(h);
    const plan = await approvedPlan(plans, [upload.dispatch_id]);
    const gate = gateSubmissionRead(connector);

    const pending = settle(
      dispatch.submit(TEST_ACTOR, submitInput(plan)),
    );
    await gate.entered;
    plans.discard(TEST_ACTOR, {
      plan_id: plan.plan_id,
      expected_revision: plan.revision,
    });
    gate.release();

    expectRejectionCode(await pending, "revision_conflict");
    expect(submitConnector.calls).toEqual([]);
    expect(submissionDispatchCount(h)).toBe(0);
  });

  it("NEXT-02 统一复核失败时零提交、无派发行、批准未消费", async () => {
    const seen: { readonly planId: string; readonly digest: string }[] = [];
    const { h, plans, submitConnector, dispatch } = setup({
      readiness: {
        assertReady(_actor, planId, digest) {
          seen.push({ planId, digest });
          throw new AppError("precondition_failed", "统一前置检查未通过");
        },
      },
    });
    const upload = insertUpload(h);
    const plan = await approvedPlan(plans, [upload.dispatch_id]);

    await expect(
      dispatch.submit(TEST_ACTOR, submitInput(plan)),
    ).rejects.toMatchObject({ code: "precondition_failed" });
    expect(seen).toEqual([
      { planId: plan.plan_id, digest: plan.plan_digest },
    ]);
    expect(submitConnector.calls).toEqual([]);
    expect(submissionDispatchCount(h)).toBe(0);
    expect(storedPlan(h, plan.plan_id)?.approval?.consumed_at).toBeUndefined();
  });
});
