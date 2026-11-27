/**
 * 课程重交 L0：显式覆盖关系、独立能力门、重交摘要与读回新 attempt。
 *
 * 全部使用合成账户、合成连接器与内存存储；fake 连接器只记录请求，不产生
 * 真实远端提交。重交计划必须声明被替代提交的 id 与 attempt，成功判据是
 * attempt 严格增加且出现新的提交时间。
 */

import { afterEach, describe, expect, it } from "vitest";
import { CanvasSubmissionConnector } from "../../src/adapters/canvas/canvasSubmissionConnector.js";
import { CANVAS_HOST } from "../../src/adapters/canvas/manifest.js";
import { FakeAuthStrategy } from "../../src/adapters/fake/fakeAuthStrategy.js";
import { AccountAuthService } from "../../src/application/accountAuthService.js";
import { CourseReadService } from "../../src/application/courseReadService.js";
import { ConnectorAccountService } from "../../src/application/connectorAccountService.js";
import { ConnectorRegistry } from "../../src/application/connectorRegistry.js";
import { CourseSubmissionDispatchService } from "../../src/application/courseSubmissionDispatchService.js";
import { createDispatchAuthGate } from "../../src/application/dispatchAuthGate.js";
import { createLedgerDispatchReadiness } from "../../src/application/dispatchReadiness.js";
import { KeyedLock } from "../../src/application/keyedLock.js";
import { CourseSubmissionPlanService } from "../../src/application/courseSubmissionPlanService.js";
import type { CourseUploadDispatch } from "../../src/contracts/course.js";
import { AppError } from "../../src/contracts/errors.js";
import {
  makeCourseSubmissionDispatchId,
  makeSubmissionPlanId,
} from "../../src/contracts/ids.js";
import { readCanvasSubmissionScope } from "../../src/entries/r8CanvasSubmissionScope.js";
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

const ACCOUNT_ID = "canvas-resubmit-account";
const ACCOUNT_SUBJECT = "synthetic-user";
const COURSE_ID = "2002";
const ASSIGNMENT_ID = "9";

const MANIFEST = {
  connector_id: "fake-resubmit",
  service: "course",
  display_name: "合成重交平台",
  auth_kind: "personal_access_token",
  capabilities: ["course.read", "course.resubmit"],
  allowed_hosts: ["courses.example.test"],
  receipt_query: false,
};

const ORIGINAL_SUBMISSION: SubmissionSummary = {
  remote_submission_id: "sub-original",
  remote_course_id: COURSE_ID,
  remote_assignment_id: ASSIGNMENT_ID,
  workflow_state: "submitted",
  submitted_at: "2026-11-10T00:00:00.000Z",
  attempt: 1,
};

class FakeCourseConnector implements CourseReadConnector {
  constructor(readonly connector_id = "fake-resubmit") {}
  subject = ACCOUNT_SUBJECT;
  detail: AssignmentDetail = {
    remote_assignment_id: ASSIGNMENT_ID,
    remote_course_id: COURSE_ID,
    name: "Synthetic Resubmit Assignment",
    due_at: "2026-11-20T15:59:00Z",
    unlock_at: "2026-11-01T00:00:00Z",
    lock_at: "2026-11-20T15:59:00Z",
    updated_at: "2026-11-01T00:00:00Z",
    submission_types: ["online_upload"],
    allowed_extensions: ["pdf", "txt"],
    published: true,
  };
  submission: SubmissionSummary = { ...ORIGINAL_SUBMISSION };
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
  readonly connector_id = "fake-resubmit";
  readonly calls: CourseSubmitRequest[] = [];
  outcome: SubmitProducer = {
    kind: "succeeded",
    remote_submission_id: "sub-retry",
    attempt: 2,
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
  options: { readonly capabilities?: readonly string[]; readonly transport?: CourseSubmitConnector } = {},
) {
  const h = createHarness();
  harnesses.push(h);
  const connectorId = options.transport?.connector_id ?? MANIFEST.connector_id;
  const subject = options.transport === undefined ? ACCOUNT_SUBJECT : "42";
  const registry = new ConnectorRegistry([
    {
      ...MANIFEST,
      connector_id: connectorId,
      allowed_hosts: options.transport === undefined ? MANIFEST.allowed_hosts : [CANVAS_HOST],
      capabilities: options.capabilities ?? [...MANIFEST.capabilities],
    },
  ]);
  const accounts = new ConnectorAccountService(h.deps, registry);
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
  });
  return { h, registry, connector, courseRead, plans, submitConnector, dispatch };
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
      name: `resubmit-${uploadCounter}.pdf`,
      byte_length: 40 + uploadCounter,
      digest_sha256: "d".repeat(64),
    },
    account_id: ACCOUNT_ID,
    remote_course_id: COURSE_ID,
    remote_assignment_id: ASSIGNMENT_ID,
    plan_digest: "e".repeat(64),
    snapshot_digest: "f".repeat(64),
    approval_expires_at: "2026-11-14T00:30:00.000Z",
    state: "succeeded",
    remote_file_id: `remote-resubmit-file-${uploadCounter}`,
    recorded_at: "2026-11-14T00:00:00.000Z",
    updated_at: "2026-11-14T00:00:00.000Z",
    settled_at: "2026-11-14T00:00:00.000Z",
    ...overrides,
  };
  h.deps.store.transaction((tx) => {
    tx.insertCourseUploadPlan({
      plan_id: dispatch.plan_id,
      revision: dispatch.plan_revision,
      account_id: dispatch.account_id,
      remote_course_id: dispatch.remote_course_id,
      remote_assignment_id: dispatch.remote_assignment_id,
      assignment: {
        name: "Synthetic Resubmit Upload Assignment",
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

function resubmitInput(
  dispatchIds: readonly string[],
  overrides: {
    readonly superseded_submission_id?: string;
    readonly superseded_attempt?: number;
  } = {},
) {
  return {
    account_id: ACCOUNT_ID,
    remote_course_id: COURSE_ID,
    remote_assignment_id: ASSIGNMENT_ID,
    superseded_submission_id:
      overrides.superseded_submission_id ?? ORIGINAL_SUBMISSION.remote_submission_id,
    superseded_attempt: overrides.superseded_attempt ?? 1,
    upload_dispatch_ids: [...dispatchIds],
  };
}

async function approvedResubmit(
  service: CourseSubmissionPlanService,
  dispatchIds: readonly string[],
) {
  const plan = await service.prepareResubmit(
    TEST_ACTOR,
    resubmitInput(dispatchIds),
  );
  return service.approve(TEST_ACTOR, {
    plan_id: plan.plan_id,
    expected_revision: plan.revision,
  });
}

function resubmitCommandInput(plan: {
  readonly plan_id: string;
  readonly revision: number;
}) {
  return {
    plan_id: plan.plan_id,
    expected_revision: plan.revision,
    expected_mode: "resubmit" as const,
  };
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

describe("NEXT-08 课程写认证", () => {
  it.each(["first_submission", "resubmit"] as const)("%s 要求当前主体的写会话及独立批准", async (mode) => {
    const capability = mode === "resubmit" ? "course.resubmit" : "course.submit";
    const { h, registry, connector, courseRead, plans, submitConnector } = setup({
      capabilities: ["course.read", capability],
    });
    const sessionTtlMs = 10_000;
    const strategy = new FakeAuthStrategy({
      strategy_id: "course-write-auth-test",
      auth_kind: "personal_access_token",
      // 进程内替身按生产写门认可的传输类型投影，不打开网络。
      transport: "network",
      subject: ACCOUNT_SUBJECT,
      session_ttl_ms: sessionTtlMs,
      capabilities: ["begin", "complete", "verify_subject", "refresh", "revoke"],
      token_prefix: "course-auth-canary",
    });
    const auth = new AccountAuthService({
      deps: h.deps,
      strategies: [strategy],
      strategyScopes: [{
        strategy_id: strategy.descriptor.strategy_id,
        services: ["course"],
        connector_ids: [connector.connector_id],
        purposes: ["read", "write"],
      }],
    });
    const gate = createDispatchAuthGate({ deps: h.deps, registry, auth });
    const dispatch = new CourseSubmissionDispatchService({
      deps: h.deps, registry, connector: submitConnector, courseRead, lock: new KeyedLock(),
      dispatchReadiness: createLedgerDispatchReadiness(h.deps, "course_submission", { authGate: gate }),
    });

    if (mode === "first_submission") {
      connector.submission = {
        remote_course_id: COURSE_ID, remote_assignment_id: ASSIGNMENT_ID,
        remote_submission_id: "sub-unsubmitted", workflow_state: "unsubmitted",
      };
    }
    const prepare = () => {
      const uploadDispatchIds = [insertUpload(h).dispatch_id];
      return mode === "resubmit"
        ? plans.prepareResubmit(TEST_ACTOR, resubmitInput(uploadDispatchIds))
        : plans.prepare(TEST_ACTOR, {
          account_id: ACCOUNT_ID,
          remote_course_id: COURSE_ID,
          remote_assignment_id: ASSIGNMENT_ID,
          upload_dispatch_ids: uploadDispatchIds,
        });
    };
    const prepared = await prepare();
    const planId = makeSubmissionPlanId(prepared.plan_id);
    const readPlan = () => h.store.read((tx) => tx.findCourseSubmissionPlan(planId));
    const submit = (plan: { readonly plan_id: string; readonly revision: number }) => dispatch.submit(TEST_ACTOR, {
      plan_id: plan.plan_id, expected_revision: plan.revision, expected_mode: mode,
    });
    const completeAuth = (purpose: "read" | "write") => {
      const { session_id, challenge_id } = auth.begin(TEST_ACTOR, {
        account_id: ACCOUNT_ID, strategy_id: strategy.descriptor.strategy_id, purpose,
      });
      expect(auth.complete(TEST_ACTOR, { session_id, challenge_id }).state).toBe("pending_verification");
      return { session_id };
    };

    const read = completeAuth("read");
    expect(auth.verifySubject(TEST_ACTOR, read).state).toBe("ready");
    expect(gate.check(ACCOUNT_ID).blockers).toContain("write_session_missing");
    const approved = await plans.approve(TEST_ACTOR, {
      plan_id: planId, expected_revision: prepared.revision,
    });
    const expectBlocked = async () => {
      await expect(submit(approved)).rejects.toMatchObject({ code: "reauth_required" });
      expect(readPlan()).toEqual(approved);
      expect(submissionDispatchCount(h)).toBe(0);
      expect(submitConnector.calls).toHaveLength(0);
    };
    await expectBlocked();

    const write = completeAuth("write");
    await expectBlocked();
    expect(auth.verifySubject(TEST_ACTOR, write)).toMatchObject({ state: "ready", subject_state: "verified" });
    h.clock.advanceMs(sessionTtlMs);
    expect(gate.check(ACCOUNT_ID).blockers).toContain("token_expired");
    await expectBlocked();

    strategy.rotateSubject("synthetic-different-course-user");
    expect(auth.refresh(TEST_ACTOR, write)).toMatchObject({ state: "reauth_required", subject_state: "changed" });
    await expectBlocked();

    strategy.rotateSubject(ACCOUNT_SUBJECT);
    const restored = completeAuth("write");
    expect(auth.verifySubject(TEST_ACTOR, restored).state).toBe("ready");
    expect(auth.revoke(TEST_ACTOR, restored).state).toBe("revoked");
    await expectBlocked();

    const current = completeAuth("write");
    expect(auth.verifySubject(TEST_ACTOR, current).state).toBe("ready");
    expect(gate.check(ACCOUNT_ID)).toEqual({ authorized: true, blockers: [] });
    const unapproved = await prepare();
    await expect(submit(unapproved)).rejects.toMatchObject({ code: "precondition_failed" });
    expect(submissionDispatchCount(h)).toBe(0);
    expect(submitConnector.calls).toHaveLength(0);

    const attempt = mode === "resubmit" ? 2 : 1;
    submitConnector.outcome = { kind: "succeeded", remote_submission_id: "sub-authorized", attempt };
    submitConnector.onCall = () => {
      expect(readPlan()?.approval?.consumed_at).toBeDefined();
      expect(h.store.read((tx) => tx.findCourseSubmissionDispatchByPlan(planId)?.state)).toBe("intent_recorded");
      connector.submission = {
        remote_course_id: COURSE_ID, remote_assignment_id: ASSIGNMENT_ID,
        remote_submission_id: "sub-authorized", workflow_state: "submitted",
        submitted_at: h.clock.now(), attempt,
      };
    };
    expect(await submit(approved)).toMatchObject({ state: "succeeded", mode, attempt });
    await expect(submit(approved)).rejects.toMatchObject({ code: "action_already_dispatched" });
    expect(submissionDispatchCount(h)).toBe(1);
    expect(submitConnector.calls).toEqual([expect.objectContaining({ mode, plan_digest: approved.plan_digest })]);
    expect(JSON.stringify(submitConnector.calls) + h.logLines.join("\n")).not.toContain("course-auth-canary");
  });
});

describe("course resubmit plan", () => {
  it("prepares a resubmit plan with an explicit superseded submission", async () => {
    const { h, plans, connector, submitConnector } = setup();
    const upload = insertUpload(h);

    const plan = await plans.prepareResubmit(
      TEST_ACTOR,
      resubmitInput([upload.dispatch_id]),
    );

    expect(plan.mode).toBe("resubmit");
    expect(plan.state).toBe("prepared");
    expect(plan.baseline.workflow_state).toBe("submitted");
    expect(plan.baseline.attempt).toBe(1);
    expect(plan.supersedes?.remote_submission_id).toBe("sub-original");
    expect(plan.supersedes?.attempt).toBe(1);
    expect(plan.supersedes?.submitted_at).toBe("2026-11-10T00:00:00.000Z");
    expect(plan.plan_digest).toMatch(/^[0-9a-f]{64}$/u);
    expect(connector.submissionReads).toBe(1);
    expect(submitConnector.calls).toEqual([]);
    expect(submissionDispatchCount(h)).toBe(0);
  });

  it("refuses a declared covering relationship that does not match the remote", async () => {
    const { h, plans } = setup();
    const upload = insertUpload(h);

    await expectCode(
      () =>
        plans.prepareResubmit(
          TEST_ACTOR,
          resubmitInput([upload.dispatch_id], {
            superseded_submission_id: "sub-other",
          }),
        ),
      "precondition_failed",
    );
    await expectCode(
      () =>
        plans.prepareResubmit(
          TEST_ACTOR,
          resubmitInput([upload.dispatch_id], { superseded_attempt: 2 }),
        ),
      "precondition_failed",
    );
    expect(h.deps.store.read((tx) => tx.countCourseSubmissionPlans())).toBe(0);
  });

  it("refuses resubmit when the remote assignment is still unsubmitted", async () => {
    const { h, plans, connector } = setup();
    const upload = insertUpload(h);
    connector.submission = {
      remote_submission_id: "sub-unsubmitted",
      remote_course_id: COURSE_ID,
      remote_assignment_id: ASSIGNMENT_ID,
      workflow_state: "unsubmitted",
    };

    await expectCode(
      () =>
        plans.prepareResubmit(TEST_ACTOR, resubmitInput([upload.dispatch_id])),
      "precondition_failed",
    );
  });

  it("refuses a resubmit plan whose superseded submission changed before approval", async () => {
    const { h, plans, connector } = setup();
    const upload = insertUpload(h);
    const plan = await plans.prepareResubmit(
      TEST_ACTOR,
      resubmitInput([upload.dispatch_id]),
    );
    connector.submission = {
      ...connector.submission,
      remote_submission_id: "sub-replaced",
      submitted_at: "2026-11-11T00:00:00.000Z",
      attempt: 2,
    };

    await expectCode(
      () =>
        plans.approve(TEST_ACTOR, {
          plan_id: plan.plan_id,
          expected_revision: plan.revision,
        }),
      "precondition_failed",
    );
  });
});

describe("course resubmit dispatch", () => {
  it.each(["accepted", "old readback", "same instant", "unexpected attempt", "prior changed"] as const)(
    "binds each synthetic Canvas resubmit to one approved attempt (%s)",
    async (scenario) => {
      const original = { ...ORIGINAL_SUBMISSION, remote_submission_id: "412" };
      const updated = {
        ...original, attempt: 2, submitted_at: "2026-11-14T00:05:00.000Z", attachment_ids: ["701"],
      };
      let postCount = 0;
      const transport = new CanvasSubmissionConnector({
        mode: "resubmit",
        expectedStudentId: "42",
        accessToken: () => "SYNTHETIC-CANVAS-RESUBMIT-TOKEN",
        fetchImpl: async (url, init) => {
          postCount += 1;
          expect(url).toBe(`https://${CANVAS_HOST}/api/v1/courses/${COURSE_ID}/assignments/${ASSIGNMENT_ID}/submissions`);
          expect(init?.method).toBe("POST");
          expect(init?.redirect).toBe("error");
          expect(Array.from(init?.body as URLSearchParams)).toEqual([
            ["submission[submission_type]", "online_upload"],
            ["submission[file_ids][]", "601"],
          ]);
          const stored = h.store.read((tx) =>
            tx.findCourseSubmissionDispatchByPlan(makeSubmissionPlanId(plan.plan_id))
          );
          expect(stored).toMatchObject({
            state: "intent_recorded", mode: "resubmit", supersedes: { remote_submission_id: "412", attempt: 1 },
          });
          connector.submission = scenario === "old readback" ? original : {
            ...updated,
            submitted_at: scenario === "same instant" ? "2026-11-10T08:00:00+08:00" : updated.submitted_at,
          };
          return Response.json({
            id: 412, assignment_id: ASSIGNMENT_ID, user_id: 42, submission_type: "online_upload",
            attempt: scenario === "unexpected attempt" ? 3 : 2, attachments: [{ id: 701 }],
          }, { status: 201 });
        },
      });
      const { h, plans, connector, dispatch } = setup({ transport });
      connector.submission = original;
      const upload = insertUpload(h, { remote_file_id: "601" });
      const prepared = await plans.prepareResubmit(TEST_ACTOR,
        resubmitInput([upload.dispatch_id], { superseded_submission_id: "412" }));
      const plan = await plans.approve(TEST_ACTOR, { plan_id: prepared.plan_id, expected_revision: prepared.revision });
      if (scenario === "accepted") {
        const { submissionReads } = connector;
        expect(readCanvasSubmissionScope(h.store, TEST_ACTOR, ACCOUNT_ID, plan.plan_id, h.clock.now())).toMatchObject({
          mode: "resubmit",
          supersedes: {
            remote_submission_id: original.remote_submission_id,
            attempt: original.attempt,
            submitted_at: original.submitted_at,
          },
          files: [{ ...upload.file, remote_file_id: "601" }],
          remote_preflight: "not_run",
        });
        expect(connector.submissionReads).toBe(submissionReads);
        expect(submissionDispatchCount(h)).toBe(0);
      }
      expect(postCount).toBe(0);
      const input = resubmitCommandInput(plan);
      if (scenario === "prior changed") {
        connector.submission = updated;
        await expectCode(() => dispatch.submit(TEST_ACTOR, input), "precondition_failed");
        expect(postCount).toBe(0);
        expect(submissionDispatchCount(h)).toBe(0);
        return;
      }
      const result = await dispatch.submit(TEST_ACTOR, input);
      if (scenario === "accepted") {
        expect(result).toMatchObject({ state: "succeeded", remote_submission_id: "412", attempt: 2 });
      } else {
        expect(result).toMatchObject({ state: "unknown", error_code: "verification_mismatch" });
      }
      if (scenario === "old readback") {
        connector.submission = updated;
        expect(await dispatch.reconcile(TEST_ACTOR, { plan_id: plan.plan_id })).toMatchObject({
          state: "succeeded", dispatch_id: result.dispatch_id, remote_submission_id: "412", attempt: 2,
        });
      }
      await expectCode(() => dispatch.submit(TEST_ACTOR, input), "action_already_dispatched");
      expect(postCount).toBe(1);
    },
  );

  it.each([
    undefined,
    { ...ORIGINAL_SUBMISSION, remote_submission_id: "412", attempt: 1_000 },
  ])("rejects a resubmit without a verifiable next attempt before transport access", async (supersedes) => {
    const transport = new CanvasSubmissionConnector({
      mode: "resubmit",
      expectedStudentId: "42",
      accessToken: () => { throw new Error("unbound resubmit cannot read a credential"); },
      fetchImpl: async () => { throw new Error("unbound resubmit cannot use a transport"); },
    });
    await expect(transport.submit({
      mode: "resubmit", account_id: ACCOUNT_ID, remote_course_id: COURSE_ID,
      remote_assignment_id: ASSIGNMENT_ID, supersedes, files: [], plan_digest: "a".repeat(64), allowed_hosts: [CANVAS_HOST],
    })).resolves.toEqual({ kind: "failed", error_code: "precondition_failed" });
  });

  it("fails closed on the resubmit capability before reads or calls", async () => {
    const { h, plans, connector, submitConnector, dispatch } = setup({
      capabilities: ["course.read", "course.submit"],
    });
    const upload = insertUpload(h);
    const plan = await approvedResubmit(plans, [upload.dispatch_id]);
    connector.submissionReads = 0;

    await expectCode(
      () => dispatch.submit(TEST_ACTOR, resubmitCommandInput(plan)),
      "forbidden",
    );

    expect(connector.submissionReads).toBe(0);
    expect(submitConnector.calls).toEqual([]);
    expect(submissionDispatchCount(h)).toBe(0);
  });

  it("does not accept a first-submission command for a resubmit plan", async () => {
    const { h, plans, submitConnector, dispatch } = setup();
    const upload = insertUpload(h);
    const plan = await approvedResubmit(plans, [upload.dispatch_id]);

    await expectCode(
      () =>
        dispatch.submit(TEST_ACTOR, {
          plan_id: plan.plan_id,
          expected_revision: plan.revision,
          expected_mode: "first_submission",
        }),
      "precondition_failed",
    );
    expect(submitConnector.calls).toEqual([]);
    expect(submissionDispatchCount(h)).toBe(0);
  });

  it("records intent with mode and supersedes, then verifies a new attempt", async () => {
    const { h, plans, connector, submitConnector, dispatch } = setup();
    const upload = insertUpload(h);
    const plan = await approvedResubmit(plans, [upload.dispatch_id]);
    let stateDuringCall: string | undefined;
    submitConnector.onCall = (request) => {
      expect(request.mode).toBe("resubmit");
      expect(request.supersedes?.remote_submission_id).toBe("sub-original");
      expect(request.supersedes?.attempt).toBe(1);
      const row = h.deps.store.read((tx) =>
        tx.findCourseSubmissionDispatchByPlan(
          makeSubmissionPlanId(plan.plan_id),
        ),
      );
      stateDuringCall = row?.state;
      connector.submission = {
        remote_submission_id: "sub-retry",
        remote_course_id: COURSE_ID,
        remote_assignment_id: ASSIGNMENT_ID,
        workflow_state: "submitted",
        submitted_at: "2026-11-14T00:05:00.000Z",
        attempt: 2,
      };
    };

    const result = await dispatch.submit(TEST_ACTOR, resubmitCommandInput(plan));

    expect(stateDuringCall).toBe("intent_recorded");
    expect(result.state).toBe("succeeded");
    expect(result.mode).toBe("resubmit");
    expect(result.supersedes?.remote_submission_id).toBe("sub-original");
    expect(result.remote_submission_id).toBe("sub-retry");
    expect(result.attempt).toBe(2);
    expect(result.submitted_at).toBe("2026-11-14T00:05:00.000Z");
    expect(submitConnector.calls).toHaveLength(1);

    const logs = h.logLines.join("\n");
    expect(logs).not.toContain(plan.plan_digest);
    expect(logs).not.toContain("sub-retry");
    expect(logs).not.toContain("sub-original");
  });

  it("records unknown when read-back still shows the superseded attempt", async () => {
    const { h, plans, submitConnector, dispatch } = setup();
    const upload = insertUpload(h);
    const plan = await approvedResubmit(plans, [upload.dispatch_id]);
    // 读回仍是原提交；连接器却声称成功返回了新提交号。
    submitConnector.outcome = {
      kind: "succeeded",
      remote_submission_id: "sub-original",
      attempt: 1,
    };

    const result = await dispatch.submit(TEST_ACTOR, resubmitCommandInput(plan));

    expect(result.state).toBe("unknown");
    expect(result.error_code).toBe("verification_mismatch");
    expect(result.remote_submission_id).toBeUndefined();
    await expectCode(
      () => dispatch.submit(TEST_ACTOR, resubmitCommandInput(plan)),
      "action_already_dispatched",
    );
    expect(submitConnector.calls).toHaveLength(1);
    expect(submissionDispatchCount(h)).toBe(1);
  });

  it("records unknown when attempt grows but the submission time did not change", async () => {
    const { h, plans, connector, submitConnector, dispatch } = setup();
    const upload = insertUpload(h);
    const plan = await approvedResubmit(plans, [upload.dispatch_id]);
    submitConnector.onCall = () => {
      connector.submission = {
        ...ORIGINAL_SUBMISSION,
        attempt: 2,
      };
    };
    submitConnector.outcome = {
      kind: "succeeded",
      remote_submission_id: "sub-original",
      attempt: 2,
    };

    const result = await dispatch.submit(TEST_ACTOR, resubmitCommandInput(plan));

    expect(result.state).toBe("unknown");
    expect(result.error_code).toBe("verification_mismatch");
    expect(submissionDispatchCount(h)).toBe(1);
  });

  it("refuses dispatch when the superseded submission drifted after approval", async () => {
    const { h, plans, connector, submitConnector, dispatch } = setup();
    const upload = insertUpload(h);
    const plan = await approvedResubmit(plans, [upload.dispatch_id]);
    connector.submission = {
      ...connector.submission,
      remote_submission_id: "sub-someone-else",
      submitted_at: "2026-11-12T00:00:00.000Z",
      attempt: 3,
    };

    await expectCode(
      () => dispatch.submit(TEST_ACTOR, resubmitCommandInput(plan)),
      "precondition_failed",
    );
    expect(submitConnector.calls).toEqual([]);
    expect(submissionDispatchCount(h)).toBe(0);
  });

  it("settles an explicit pre-send rejection as failed without retry", async () => {
    const { h, plans, submitConnector, dispatch } = setup();
    const upload = insertUpload(h);
    const plan = await approvedResubmit(plans, [upload.dispatch_id]);
    submitConnector.outcome = { kind: "failed", error_code: "forbidden" };

    const result = await dispatch.submit(TEST_ACTOR, resubmitCommandInput(plan));

    expect(result.state).toBe("failed");
    expect(result.error_code).toBe("forbidden");
    expect(submitConnector.calls).toHaveLength(1);
    await expectCode(
      () => dispatch.submit(TEST_ACTOR, resubmitCommandInput(plan)),
      "action_already_dispatched",
    );
    expect(submissionDispatchCount(h)).toBe(1);
  });

  it("survives restart with the resubmit mode and covering relationship", async () => {
    const { h, plans, connector, submitConnector, dispatch } = setup();
    const upload = insertUpload(h);
    const plan = await approvedResubmit(plans, [upload.dispatch_id]);
    submitConnector.onCall = () => {
      connector.submission = {
        remote_submission_id: "sub-retry",
        remote_course_id: COURSE_ID,
        remote_assignment_id: ASSIGNMENT_ID,
        workflow_state: "submitted",
        submitted_at: "2026-11-14T00:05:00.000Z",
        attempt: 2,
      };
    };
    const result = await dispatch.submit(TEST_ACTOR, resubmitCommandInput(plan));

    h.reopen();

    const storedPlan = h.deps.store.read((tx) =>
      tx.findCourseSubmissionPlan(makeSubmissionPlanId(plan.plan_id)),
    );
    expect(storedPlan?.mode).toBe("resubmit");
    expect(storedPlan?.supersedes?.remote_submission_id).toBe("sub-original");
    const stored = h.deps.store.read((tx) =>
      tx.findCourseSubmissionDispatch(
        makeCourseSubmissionDispatchId(result.dispatch_id),
      ),
    );
    expect(stored?.mode).toBe("resubmit");
    expect(stored?.supersedes?.attempt).toBe(1);
    expect(stored?.state).toBe("succeeded");
    expect(stored?.attempt).toBe(2);
  });
});
