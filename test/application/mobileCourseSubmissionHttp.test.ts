/**
 * NEXT-03 切片3：课程提交台账的手机 HTTP 页面、挑战、批准与独立派发。
 *
 * 路由只暴露安全字段：文件名、字节数、摘要与作业元数据；本地路径、账户
 * 主体引用与 nonce 不进入页面或 JSON。批准不调用提交连接器，派发是另一个
 * 明确请求；计划漂移或重放都必须零派发。
 *
 * 全程使用合成账户、fake 课程/提交连接器、fake passkey/WebAuthn 与临时数据根。
 */

import { afterEach, describe, expect, it } from "vitest";
import { ConnectorAccountService } from "../../src/application/connectorAccountService.js";
import { ConnectorRegistry } from "../../src/application/connectorRegistry.js";
import { CourseReadService } from "../../src/application/courseReadService.js";
import { CourseSubmissionDispatchService } from "../../src/application/courseSubmissionDispatchService.js";
import {
  CourseSubmissionPlanService,
  type CourseSubmissionDeviceApprovalPort,
} from "../../src/application/courseSubmissionPlanService.js";
import { KeyedLock } from "../../src/application/keyedLock.js";
import { TailscaleMobileAccess } from "../../src/application/tailscaleMobileAccess.js";
import {
  createMobileHttpHandler,
  createMobileServices,
  createWorkbenchServices,
} from "../../src/application/services.js";
import { Es256WebAuthnVerifier } from "../../src/adapters/webauthn/webAuthnVerifier.js";
import type { CourseUploadDispatch } from "../../src/contracts/course.js";
import type { DevicePairingCompletion } from "../../src/contracts/device.js";
import { makeCourseSubmissionDispatchId, makeDeviceId, makeSubmissionPlanId } from "../../src/contracts/ids.js";
import { MOBILE_CSRF_HEADER } from "../../src/contracts/mobileHttp.js";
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
  TEST_UNLOCK_CODE,
  type Harness,
} from "../support/harness.js";
import {
  assertionForChallenge,
  createKeyFixture,
  registrationResponse,
} from "../support/webAuthnTestKit.js";

const ORIGIN = "https://workbench.pi.local";
const RP_ID = "workbench.pi.local";
const ACCOUNT_ID = "canvas-mobile-account";
const COURSE_ID = "1001";
const ASSIGNMENT_ID = "7";
const FILE_CANARY = "synthetic-mobile-submit.pdf";
const SUBMITTED: SubmissionSummary = {
  remote_submission_id: "sub-42",
  remote_course_id: COURSE_ID,
  remote_assignment_id: ASSIGNMENT_ID,
  workflow_state: "submitted",
  submitted_at: "2026-11-14T00:01:00.000Z",
  attempt: 1,
};

const MANIFEST = {
  connector_id: "fake-course",
  service: "course",
  display_name: "合成课程平台",
  auth_kind: "personal_access_token",
  allowed_hosts: ["courses.example.test"],
  receipt_query: false,
};

class FakeCourseConnector implements CourseReadConnector {
  readonly connector_id = "fake-course";
  subject = "synthetic-user";
  submissionReads = 0;
  onReadSubmission?: () => void;
  detail: AssignmentDetail = {
    remote_assignment_id: ASSIGNMENT_ID,
    remote_course_id: COURSE_ID,
    name: "Synthetic Mobile Submission Assignment",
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
    this.onReadSubmission?.();
    return this.submission;
  }
}

class FakeSubmitConnector implements CourseSubmitConnector {
  readonly connector_id = "fake-course";
  readonly calls: CourseSubmitRequest[] = [];
  outcome: CourseSubmitOutcome = {
    kind: "succeeded",
    remote_submission_id: "sub-42",
    attempt: 1,
  };
  onCall: ((request: CourseSubmitRequest) => void) | undefined;

  async submit(request: CourseSubmitRequest): Promise<CourseSubmitOutcome> {
    this.calls.push(request);
    this.onCall?.(request);
    return this.outcome;
  }
}

const harnesses: Harness[] = [];

afterEach(() => {
  while (harnesses.length > 0) {
    harnesses.pop()?.cleanup();
  }
});

/**
 * 组合根在真实装配时把课程提交计划/派发收敛成 `courseSubmission` 接缝；
 * 测试直接装配同一形状，并把手机会话与台账访问接到同一临时存储。
 */
function setup(mode: "submit" | "resubmit" = "submit", tailscale = false) {
  const h = createHarness({ webauthnVerifier: new Es256WebAuthnVerifier() });
  harnesses.push(h);
  const registry = new ConnectorRegistry([
    { ...MANIFEST, capabilities: ["course.read", `course.${mode}`] },
  ]);
  const accounts = new ConnectorAccountService(h.deps, registry);
  accounts.connect(TEST_ACTOR, {
    account_id: ACCOUNT_ID,
    connector_id: "fake-course",
    subject: "synthetic-user",
  });
  const connector = new FakeCourseConnector();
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
    connector: submitConnector,
    courseRead,
    lock: new KeyedLock(),
  });
  const courseSubmission: CourseSubmissionDeviceApprovalPort = {
    approveInTransaction: (tx, binding) =>
      plans.approveInTransaction(tx, binding),
    dispatch: (actor, input) => dispatch.dispatch(actor, input),
    reconcile: (actor, input) => dispatch.reconcile(actor, input),
  };
  const { deviceApprovals, mobileLedger } = createWorkbenchServices({
    deps: h.deps,
    services: h.services,
    actionCenter: h.actionCenter,
    scheduler: h.scheduler,
    unlockCode: TEST_UNLOCK_CODE,
    passkeyAuthenticator: h.authenticator,
    webauthnVerifier: new Es256WebAuthnVerifier(),
    courseSubmission,
  });

  h.workbench.workbench.openSession(TEST_ACTOR, { code: TEST_UNLOCK_CODE });
  const pairing = h.workbench.workbench.beginDevicePairing(TEST_ACTOR, {
    label: "课程提交 HTTP 测试设备",
  });
  const pairingInput = { pairing_id: pairing.pairing_id, code: pairing.pairing_code, node_id: "node-course-http" };
  const peer = tailscale ? { node_id: pairingInput.node_id, user_id: "9123" } : undefined;
  const completion: DevicePairingCompletion = peer === undefined
    ? h.workbench.workbench.completeDevicePairing(TEST_ACTOR, pairingInput)
    : h.workbench.workbench.completeTailscalePairing(TEST_ACTOR, pairingInput, peer);
  const fixture = createKeyFixture();
  if (peer === undefined) {
    const registration = h.workbench.workbench.beginWebAuthnRegistration(TEST_ACTOR, { device_id: completion.device_id });
    h.workbench.workbench.completeWebAuthnRegistration(TEST_ACTOR, {
      challenge_id: registration.challenge_id,
      ...registrationResponse(fixture, {
        challenge: registration.challenge, origin: registration.origin, rpId: registration.rp_id,
      }),
    });
  }

  const services = createMobileServices({
    deps: h.deps,
    verifier: new Es256WebAuthnVerifier(),
    origin: ORIGIN,
    rpId: RP_ID,
  });
  const http = createMobileHttpHandler({
    services,
    tailscale: peer === undefined ? undefined : new TailscaleMobileAccess(h.deps, services.http, ORIGIN, completion.device_id, peer),
    deviceApprovals,
    drafts: h.actionCenter.drafts,
    ledger: mobileLedger,
    review: h.services.review,
  });
  return {
    h,
    plans,
    connector,
    submitConnector,
    completion,
    fixture,
    handler: { handle: (req: Request) => http.handle(req, peer) },
    tailscale,
  };
}

let uploadCounter = 0;

function insertUpload(h: Harness): CourseUploadDispatch {
  uploadCounter += 1;
  const dispatch: CourseUploadDispatch = {
    dispatch_id: `upload_dispatch_${String(uploadCounter).padStart(6, "0")}`,
    revision: 2,
    plan_id: `upload_plan_${String(uploadCounter).padStart(6, "0")}`,
    plan_revision: 2,
    file_index: 0,
    file: {
      name: FILE_CANARY,
      byte_length: 48,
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
  };
  h.deps.store.transaction((tx) => {
    tx.insertCourseUploadPlan({
      plan_id: dispatch.plan_id,
      revision: dispatch.plan_revision,
      account_id: dispatch.account_id,
      remote_course_id: dispatch.remote_course_id,
      remote_assignment_id: dispatch.remote_assignment_id,
      assignment: {
        name: "Synthetic Mobile Upload Assignment",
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

async function preparedPlan(h: Harness, plans: CourseSubmissionPlanService) {
  const upload = insertUpload(h);
  return plans.prepare(TEST_ACTOR, {
    account_id: ACCOUNT_ID,
    remote_course_id: COURSE_ID,
    remote_assignment_id: ASSIGNMENT_ID,
    upload_dispatch_ids: [upload.dispatch_id],
  });
}

function request(
  path: string,
  init: {
    readonly method?: string | undefined;
    readonly body?: unknown;
    readonly cookie?: string | undefined;
    readonly csrf?: string | undefined;
    readonly origin?: string | undefined;
    readonly view?: string | undefined;
  } = {},
): Request {
  const headers = new Headers();
  if (init.cookie !== undefined) headers.set("cookie", init.cookie);
  if (init.csrf !== undefined) headers.set(MOBILE_CSRF_HEADER, init.csrf);
  if (init.origin !== undefined) headers.set("origin", init.origin);
  if (init.view !== undefined) headers.set("x-pi-view", init.view);
  if (init.body !== undefined) {
    headers.set("content-type", "application/json");
  }
  return new Request(`${ORIGIN}${path}`, {
    method: init.method ?? "GET",
    headers,
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  });
}

async function jsonBody(response: Response): Promise<Record<string, unknown>> {
  return (await response.json()) as Record<string, unknown>;
}

function cookieOf(response: Response): string {
  return (response.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
}

async function login(
  context: ReturnType<typeof setup>,
): Promise<{ readonly cookie: string; readonly csrf: string }> {
  if (context.tailscale) {
    const loggedIn = await context.handler.handle(request("/mobile/tailscale/session", { method: "POST", origin: ORIGIN }));
    expect(loggedIn.status).toBe(200);
    const cookie = cookieOf(loggedIn);
    const home = await context.handler.handle(request("/mobile", { cookie }));
    const csrf = (await home.text()).match(/name="pi-csrf" content="([^"]+)"/u)?.[1];
    if (csrf === undefined) throw new Error("Missing Tailscale session CSRF token");
    return { cookie, csrf };
  }
  const begin = await context.handler.handle(
    request("/mobile/login/begin", {
      method: "POST",
      body: { device_id: context.completion.device_id },
      origin: ORIGIN,
    }),
  );
  expect(begin.status).toBe(200);
  const ticket = await jsonBody(begin);
  const complete = await context.handler.handle(
    request("/mobile/login/complete", {
      method: "POST",
      origin: ORIGIN,
      body: {
        challenge_id: ticket.challenge_id,
        ...assertionForChallenge(context.fixture, {
          challenge: String(ticket.challenge),
          origin: String(ticket.origin),
          rpId: String(ticket.rp_id),
          signCount: 1,
        }),
      },
    }),
  );
  expect(complete.status).toBe(200);
  const session = await jsonBody(complete);
  return {
    cookie: cookieOf(complete),
    csrf: String(session.csrf_token),
  };
}

function submissionDispatchCount(h: Harness): number {
  return h.deps.store.read((tx) => tx.countCourseSubmissionDispatches());
}

function currentPlan(h: Harness, planId: string) {
  const plan = h.deps.store.read((tx) =>
    tx.findCourseSubmissionPlan(makeSubmissionPlanId(planId)),
  );
  if (plan === undefined) {
    throw new Error("missing course submission plan");
  }
  return plan;
}

describe("NEXT-03 课程提交手机 HTTP 路由", () => {
  it("AUDIT-15: course approval binds the URL plan without consuming another plan's assertion", async () => {
    const context = setup();
    const { h } = context;
    const planA = await preparedPlan(h, context.plans);
    const planB = await preparedPlan(h, context.plans);
    expect(planA.plan_id).not.toBe(planB.plan_id);
    const session = await login(context);
    const post = (planId: string, action: string, body: unknown) =>
      context.handler.handle(request(`/mobile/course-submission/plans/${planId}/${action}`, {
        method: "POST",
        ...session,
        origin: ORIGIN,
        body,
      }));
    const assertion = async (planId: string, signCount: number) => {
      const response = await post(planId, "challenge", {});
      expect(response.status).toBe(200);
      const preview = (await jsonBody(response)).preview as {
        readonly challenge_id: string;
        readonly plan_revision: number;
        readonly challenge_digest: string;
      };
      return {
        challenge_id: preview.challenge_id,
        expected_revision: preview.plan_revision,
        ...assertionForChallenge(context.fixture, {
          challenge: Buffer.from(preview.challenge_digest, "hex").toString("base64url"),
          origin: ORIGIN,
          rpId: RP_ID,
          signCount,
        }),
      };
    };
    const assertionA = await assertion(planA.plan_id, 3);
    const assertionB = await assertion(planB.plan_id, 2);
    const snapshot = () => h.store.read((tx) => {
      const device = tx.findDevice(makeDeviceId(context.completion.device_id));
      if (device?.credential_ref === undefined) throw new Error("missing credential");
      const credential = tx.getObject(device.credential_ref);
      return {
        plans: [planA, planB].map((plan) =>
          tx.findCourseSubmissionPlan(makeSubmissionPlanId(plan.plan_id))),
        challenges: tx.listApprovalChallengesForDevice(device.device_id).map((challenge) => ({
          challenge,
          digest: tx.getObject(challenge.challenge_digest_ref),
          payloadDigest: tx.getObject(challenge.payload_digest_ref),
          nonce: tx.getObject(challenge.nonce_ref),
        })),
        device,
        credential,
        signCount: (JSON.parse(credential.content) as { readonly sign_count: number }).sign_count,
        objectCount: tx.countObjects(),
      };
    });
    const assertNoDispatch = () => {
      expect(context.submitConnector.calls).toHaveLength(0);
      expect(submissionDispatchCount(h)).toBe(0);
    };
    const before = snapshot();
    expect(before.signCount).toBe(1);
    expect(before.challenges).toHaveLength(2);
    const crossed = await post(planA.plan_id, "approve", assertionB);
    expect.soft(crossed.status).toBe(409);
    expect.soft((await jsonBody(crossed)).error).toMatchObject({ code: "precondition_failed" });
    expect.soft(snapshot()).toStrictEqual(before);
    assertNoDispatch();

    const approvedB = await post(planB.plan_id, "approve", assertionB);
    expect(approvedB.status).toBe(200);
    expect((await jsonBody(approvedB)).approval).toMatchObject({ plan_id: planB.plan_id });
    const afterB = snapshot();
    expect(afterB.signCount).toBe(2);
    expect(afterB.plans[0]).toStrictEqual(before.plans[0]);
    const approvedA = await post(planA.plan_id, "approve", assertionA);
    expect(approvedA.status).toBe(200);
    expect((await jsonBody(approvedA)).approval).toMatchObject({ plan_id: planA.plan_id });
    expect(snapshot().signCount).toBe(3);
    assertNoDispatch();
  });

  it.each([false, true])("页面与 JSON 只含安全字段，批准后独立派发只提交一次（Tailscale %s）", async (tailscale) => {
    const context = setup("submit", tailscale);
    const plan = await preparedPlan(context.h, context.plans);
    const session = await login(context);
    const base = `/mobile/course-submission/plans/${encodeURIComponent(
      plan.plan_id,
    )}`;
    const account = context.h.deps.store.read((tx) =>
      tx.findAccount(ACCOUNT_ID),
    );
    if (account === undefined) {
      throw new Error("missing synthetic course account");
    }
    const subjectObjectId = account.subject_ref.object_id;

    const page = await context.handler.handle(
      request(`${base}/page`, { cookie: session.cookie }),
    );
    expect(page.status).toBe(200);
    const pageHtml = await page.text();
    expect(pageHtml).toContain('data-page="course-submission-plan"');
    expect(pageHtml).toContain(plan.plan_id);
    expect(pageHtml).toContain(FILE_CANARY);
    expect(pageHtml).toContain(
      `name="pi-plan-path" content="${base}"`,
    );
    expect(pageHtml).toContain('name="pi-dispatch-ready" content="0"');
    expect(pageHtml).toContain("批准只签发计划批准");
    expect(pageHtml).toContain("<summary>技术信息</summary>");
    expect(pageHtml).not.toContain("C:\\");
    expect(pageHtml).not.toContain("<script>");
    expect(pageHtml).not.toContain(subjectObjectId);
    expect(context.submitConnector.calls).toHaveLength(0);

    const detail = await context.handler.handle(
      request(base, { cookie: session.cookie }),
    );
    expect(detail.status).toBe(200);
    const detailBody = await jsonBody(detail);
    expect(detailBody.plan).toMatchObject({
      ledger: "course_submission",
      plan_id: plan.plan_id,
      revision: 1,
      action_type: "course.submit",
      state: "prepared",
      dispatch_requires_separate_request: true,
      view: {
        plan_id: plan.plan_id,
        remote_course_id: COURSE_ID,
        remote_assignment_id: ASSIGNMENT_ID,
        files: [
          {
            name: FILE_CANARY,
            byte_length: 48,
            digest_sha256: "a".repeat(64),
          },
        ],
      },
    });
    const detailText = JSON.stringify(detailBody);
    expect(detailText).not.toContain(subjectObjectId);
    expect(detailText).not.toContain("nonce");
    expect(detailText).not.toContain("local_path");

    const challenge = await context.handler.handle(
      request(`${base}/challenge`, {
        method: "POST",
        cookie: session.cookie,
        csrf: session.csrf,
        origin: ORIGIN,
        body: {},
      }),
    );
    expect(challenge.status).toBe(200);
    const challengeBody = await jsonBody(challenge);
    const preview = challengeBody.preview as {
      readonly ledger: string;
      readonly subject_kind: string;
      readonly challenge_id: string;
      readonly plan_revision: number;
      readonly challenge_digest: string;
      readonly confirmation?: string;
    };
    expect(preview.ledger).toBe("course_submission");
    expect(preview.subject_kind).toBe("course_submission");
    expect(preview.plan_revision).toBe(1);
    expect(preview.challenge_digest).toHaveLength(64);
    expect(JSON.stringify(challengeBody)).not.toContain(subjectObjectId);

    const approve = await context.handler.handle(
      request(`${base}/approve`, {
        method: "POST",
        cookie: session.cookie,
        csrf: session.csrf,
        origin: ORIGIN,
        view: "course-submission-plan",
        body: {
          challenge_id: preview.challenge_id,
          expected_revision: preview.plan_revision,
          ...(tailscale ? { confirmation: preview.confirmation } : assertionForChallenge(context.fixture, {
            challenge: Buffer.from(
              preview.challenge_digest,
              "hex",
            ).toString("base64url"),
            origin: ORIGIN,
            rpId: RP_ID,
            signCount: 2,
          })),
        },
      }),
    );
    expect(approve.status).toBe(200);
    const approvalBody = await jsonBody(approve);
    expect(approvalBody.approval).toMatchObject({
      ledger: "course_submission",
      plan_id: plan.plan_id,
      revision: 2,
      approver_device_id: context.completion.device_id,
    });
    expect(approvalBody.plan_html).toEqual(expect.stringContaining('name="pi-dispatch-ready" content="1"'));
    expect(approvalBody.plan_html).not.toMatch(/<(?:script|style)\b/iu);
    // 批准只签发计划；连接器调用与派发记录都必须为零。
    expect(context.submitConnector.calls).toHaveLength(0);
    expect(submissionDispatchCount(context.h)).toBe(0);

    const approvedPage = await context.handler.handle(
      request(`${base}/page`, { cookie: session.cookie }),
    );
    expect(approvedPage.status).toBe(200);
    const approvedHtml = await approvedPage.text();
    expect(approvedHtml).toContain('name="pi-dispatch-ready" content="1"');
    // 内嵌批准没有独立 approval_id；页面不伪造一个。
    expect(approvedHtml).not.toContain('name="pi-approval-id"');
    const approvedPlan = currentPlan(context.h, plan.plan_id);
    if (approvedPlan.approval?.nonce_ref === undefined) {
      throw new Error("missing course submission approval nonce");
    }
    expect(approvedHtml).not.toContain(
      approvedPlan.approval.nonce_ref.object_id,
    );

    // 派发前远端仍是未提交；提交成功后读回同一提交号与提交时间。
    context.submitConnector.onCall = () => {
      context.connector.submission = SUBMITTED;
    };
    const dispatch = await context.handler.handle(
      request(`${base}/dispatch`, {
        method: "POST",
        cookie: session.cookie,
        csrf: session.csrf,
        origin: ORIGIN,
        view: "course-submission-plan",
        body: { expected_revision: 2 },
      }),
    );
    const dispatchBody = await jsonBody(dispatch);
    expect(dispatch.status).toBe(200);
    expect(dispatchBody.dispatch).toMatchObject({
      ledger: "course_submission",
      plan_id: plan.plan_id,
      state: "succeeded",
      workflow_state: "submitted",
    });
    expect(dispatchBody.plan_html).toEqual(expect.stringContaining('id="pi-plan-receipt"'));
    expect(dispatchBody.plan_html).not.toEqual(expect.stringContaining('id="pi-dispatch"'));
    expect(context.submitConnector.calls).toHaveLength(1);
    expect(submissionDispatchCount(context.h)).toBe(1);

    const resultPage = await context.handler.handle(
      request(`${base}/page`, { cookie: session.cookie }),
    );
    expect(resultPage.status).toBe(200);
    const resultHtml = await resultPage.text();
    expect(resultHtml).toContain("提交回执");
    expect(resultHtml).toContain("提交已核验");
    expect(resultHtml).toContain('href="/mobile/ledger"');
    expect(resultHtml).not.toContain('id="pi-dispatch"');
    const resultDetail = await context.handler.handle(
      request(base, { cookie: session.cookie }),
    );
    const resultBody = await jsonBody(resultDetail);
    expect(resultBody.plan).toMatchObject({
      receipt: {
        dispatch_state: "succeeded",
        needs_attention: false,
      },
    });
    expect(JSON.stringify(resultBody)).not.toContain(SUBMITTED.remote_submission_id);

    // 旧 revision 先被 CAS 拒绝。
    const staleReplay = await context.handler.handle(
      request(`${base}/dispatch`, {
        method: "POST",
        cookie: session.cookie,
        csrf: session.csrf,
        origin: ORIGIN,
        body: { expected_revision: 2 },
      }),
    );
    expect(staleReplay.status).toBe(409);

    // 当前 revision 重放时批准已被消费，仍不得再次提交。
    const currentRevision = currentPlan(context.h, plan.plan_id).revision;
    const replay = await context.handler.handle(
      request(`${base}/dispatch`, {
        method: "POST",
        cookie: session.cookie,
        csrf: session.csrf,
        origin: ORIGIN,
        body: { expected_revision: currentRevision },
      }),
    );
    expect(replay.status).toBe(409);
    expect((await jsonBody(replay)).error).toMatchObject({
      code: "approval_consumed",
    });
    expect(context.submitConnector.calls).toHaveLength(1);
    expect(submissionDispatchCount(context.h)).toBe(1);
  });

  it.each([
    { scenario: "读回新一轮提交", outcome: "succeeded" },
    { scenario: "批准后远端已被其他提交推进", outcome: "blocked" },
    { scenario: "连接器返回成功但只读回原提交", outcome: "unknown" },
    { scenario: "连接器超时且未返回可关联回执", outcome: "unbound" },
  ])("手机重交：$scenario", async ({ outcome }) => {
    const context = setup("resubmit");
    const { h, connector, submitConnector } = context;
    connector.submission = SUBMITTED;
    const supersedes = {
      remote_submission_id: SUBMITTED.remote_submission_id,
      workflow_state: SUBMITTED.workflow_state,
      submitted_at: SUBMITTED.submitted_at,
      attempt: SUBMITTED.attempt,
    };
    const newSubmission = {
      ...SUBMITTED,
      attempt: 2,
      submitted_at: "2026-11-14T00:05:00.000Z",
    };
    const upload = insertUpload(h);
    const plan = await context.plans.prepareResubmit(TEST_ACTOR, {
      account_id: ACCOUNT_ID,
      remote_course_id: COURSE_ID,
      remote_assignment_id: ASSIGNMENT_ID,
      superseded_submission_id: SUBMITTED.remote_submission_id,
      superseded_attempt: SUBMITTED.attempt,
      upload_dispatch_ids: [upload.dispatch_id],
    });
    const session = await login(context);
    const base = `/mobile/course-submission/plans/${plan.plan_id}`;
    const post = (action: string, body: unknown) => context.handler.handle(
      request(`${base}/${action}`, { method: "POST", ...session, origin: ORIGIN, body }),
    );
    const storedDispatch = () => h.store.read((tx) =>
      tx.findCourseSubmissionDispatchByPlan(makeSubmissionPlanId(plan.plan_id)),
    );

    const page = await context.handler.handle(request(`${base}/page`, session));
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain("course.resubmit");
    expect(html).toContain("<h1>确认重新提交作业</h1>");
    expect(html).toContain("提交方式 文件上传");
    expect(html).toContain("替代：已提交 · 第 1 次");
    expect(html).toContain(SUBMITTED.submitted_at);
    expect(html).toContain("<summary>技术信息</summary>");
    expect(html.lastIndexOf(SUBMITTED.remote_submission_id)).toBeGreaterThan(
      html.indexOf("<summary>技术信息</summary>"),
    );
    expect(html).toContain(FILE_CANARY);
    expect(html).toContain(upload.file.digest_sha256);

    const challenge = await post("challenge", {});
    expect(challenge.status).toBe(200);
    const { preview } = (await challenge.json()) as {
      preview: { challenge_id: string; plan_revision: number; challenge_digest: string };
    };
    expect(preview).toMatchObject({
      plan_revision: plan.revision,
      view: { mode: "resubmit", supersedes, files: [upload.file] },
    });
    const approve = await post("approve", {
      challenge_id: preview.challenge_id,
      expected_revision: preview.plan_revision,
      ...assertionForChallenge(context.fixture, {
        challenge: Buffer.from(preview.challenge_digest, "hex").toString("base64url"),
        origin: ORIGIN,
        rpId: RP_ID,
        signCount: 2,
      }),
    });
    expect(approve.status).toBe(200);
    expect((await jsonBody(approve)).approval).toMatchObject({
      approver_device_id: context.completion.device_id,
    });
    const approved = currentPlan(h, plan.plan_id);
    expect(submitConnector.calls).toHaveLength(0);
    expect(submissionDispatchCount(h)).toBe(0);

    if (outcome === "blocked") connector.submission = newSubmission;
    submitConnector.outcome = outcome === "unbound" ? { kind: "unknown", error_code: "deadline_exceeded" } : {
      kind: "succeeded",
      remote_submission_id: newSubmission.remote_submission_id,
      attempt: newSubmission.attempt,
    };
    let stateDuringSubmit: string | undefined;
    let acknowledgmentStoredBeforeRead = false;
    connector.onReadSubmission = () => {
      const inProgress = storedDispatch();
      if (inProgress?.state !== "intent_recorded") return;
      const acknowledgment = h.store.read((tx) =>
        tx.findCourseSubmissionAcknowledgment(makeCourseSubmissionDispatchId(inProgress.dispatch_id)));
      acknowledgmentStoredBeforeRead = acknowledgment?.remote_submission_id === newSubmission.remote_submission_id &&
        acknowledgment.attempt === newSubmission.attempt;
    };
    submitConnector.onCall = () => {
      stateDuringSubmit = storedDispatch()?.state;
      if (outcome === "succeeded") connector.submission = newSubmission;
    };

    const dispatch = await post("dispatch", { expected_revision: approved.revision });
    const body = await jsonBody(dispatch);
    if (outcome === "blocked") {
      expect(dispatch.status).toBe(409);
      expect(body.error).toMatchObject({ code: "precondition_failed" });
      expect(currentPlan(h, plan.plan_id)).toStrictEqual(approved);
      expect(submitConnector.calls).toHaveLength(0);
      expect(submissionDispatchCount(h)).toBe(0);
    } else {
      expect(dispatch.status).toBe(200);
      expect(body.dispatch).toMatchObject({ state: outcome === "unbound" ? "unknown" : outcome });
      expect(JSON.stringify(body)).not.toContain(SUBMITTED.remote_submission_id);
      expect(stateDuringSubmit).toBe("intent_recorded");
      expect(acknowledgmentStoredBeforeRead).toBe(outcome !== "unbound");
      expect(submitConnector.calls).toHaveLength(1);
      expect(submitConnector.calls[0]).toMatchObject({
        mode: "resubmit",
        supersedes,
        files: plan.files,
      });
      if (outcome === "succeeded") {
        expect(storedDispatch()).toMatchObject({
          remote_submission_id: newSubmission.remote_submission_id,
          attempt: newSubmission.attempt,
          submitted_at: newSubmission.submitted_at,
        });
      } else if (outcome === "unknown") {
        expect(body.dispatch).toMatchObject({ error_code: "verification_mismatch" });
        expect(storedDispatch()?.remote_submission_id).toBeUndefined();
      } else {
        expect(body.dispatch).toMatchObject({ error_code: "deadline_exceeded" });
      }

      const replay = await post("dispatch", { expected_revision: currentPlan(h, plan.plan_id).revision });
      expect(replay.status).toBe(409);
      expect(submitConnector.calls).toHaveLength(1);
      expect(submissionDispatchCount(h)).toBe(1);

      const receiptPage = await context.handler.handle(
        request(`${base}/page`, session),
      );
      expect(receiptPage.status).toBe(200);
      const receiptHtml = await receiptPage.text();
      expect(receiptHtml).toContain("提交回执");
      expect(receiptHtml).toContain(
        outcome === "succeeded" ? "提交已核验" : "提交结果待核验",
      );
      expect(receiptHtml).toContain('href="/mobile/ledger"');
      expect(receiptHtml).not.toContain('id="pi-dispatch"');
      expect(receiptHtml).not.toContain(newSubmission.submitted_at);
      const canReconcile = 'data-reconcile data-ledger="course_submission"';
      const maintenance = await context.handler.handle(request("/mobile/ledger", session));
      const maintenanceHtml = await maintenance.text();
      if (outcome === "unknown") {
        expect(receiptHtml).toContain(canReconcile);
        expect(maintenanceHtml).toContain(canReconcile);
      } else {
        expect(receiptHtml).not.toContain(canReconcile);
        expect(maintenanceHtml).not.toContain(canReconcile);
      }
      const reconcile = (view?: string) => context.handler.handle(request("/mobile/ledger/reconcile", {
        method: "POST", ...session, origin: ORIGIN, view, body: { ledger: "course_submission", record_id: plan.plan_id },
      }));
      if (outcome === "unknown" || outcome === "unbound") {
        const original = storedDispatch();
        const initialReads = connector.submissionReads;
        connector.submission = { ...newSubmission, attempt: 3 };
        const stillUnknown = await reconcile();
        expect(stillUnknown.status).toBe(200);
        expect((await jsonBody(stillUnknown)).result).toMatchObject(outcome === "unbound"
          ? { outcome: "unsupported", reason: "course_submission_receipt_unconfirmed" }
          : { outcome: "reconciled", state: "unknown", verification: "inconclusive" });
        expect(storedDispatch()).toEqual(original);
        expect(connector.submissionReads).toBe(initialReads + (outcome === "unbound" ? 0 : 1));
      }
      if (outcome === "unknown") {
        connector.submission = newSubmission;
        connector.subject = "other-synthetic-user";
        const readsBeforeMismatch = connector.submissionReads;
        const wrongSubject = await reconcile();
        expect((await jsonBody(wrongSubject)).result).toMatchObject({ state: "unknown" });
        expect(connector.submissionReads).toBe(readsBeforeMismatch);
        connector.subject = "synthetic-user";
        const confirmed = await reconcile("course-submission-plan");
        expect(confirmed.status).toBe(200);
        const result = await jsonBody(confirmed);
        expect(result.result).toMatchObject({ outcome: "reconciled", state: "succeeded", verification: "verified" });
        expect(result.plan_html).toEqual(expect.stringContaining("提交已核验"));
        expect(JSON.stringify(result.result)).not.toContain(newSubmission.remote_submission_id);
        expect(storedDispatch()).toMatchObject({
          state: "succeeded", remote_submission_id: newSubmission.remote_submission_id, attempt: 2,
        });
        const finalReads = connector.submissionReads;
        expect(await jsonBody(await reconcile())).toEqual({ result: result.result });
        expect(connector.submissionReads).toBe(finalReads);
        expect(await (await context.handler.handle(request(`${base}/page`, session))).text()).toContain("提交已核验");
        expect(submitConnector.calls).toHaveLength(1);
        expect(submissionDispatchCount(h)).toBe(1);
      }
    }
    expect(h.store.read((tx) => tx.countDeliveries())).toBe(0);
    expect(h.logLines.join("\n")).not.toContain(SUBMITTED.remote_submission_id);
  });

  it("批准后计划内容漂移时零派发，并可从台账安全引用打开详情", async () => {
    const context = setup();
    const plan = await preparedPlan(context.h, context.plans);
    const session = await login(context);
    const base = `/mobile/course-submission/plans/${encodeURIComponent(
      plan.plan_id,
    )}`;

    const challenge = await context.handler.handle(
      request(`${base}/challenge`, {
        method: "POST",
        cookie: session.cookie,
        csrf: session.csrf,
        origin: ORIGIN,
        body: {},
      }),
    );
    const preview = (await jsonBody(challenge)).preview as {
      readonly challenge_id: string;
      readonly plan_revision: number;
      readonly challenge_digest: string;
    };
    const approve = await context.handler.handle(
      request(`${base}/approve`, {
        method: "POST",
        cookie: session.cookie,
        csrf: session.csrf,
        origin: ORIGIN,
        body: {
          challenge_id: preview.challenge_id,
          expected_revision: preview.plan_revision,
          ...assertionForChallenge(context.fixture, {
            challenge: Buffer.from(
              preview.challenge_digest,
              "hex",
            ).toString("base64url"),
            origin: ORIGIN,
            rpId: RP_ID,
            signCount: 2,
          }),
        },
      }),
    );
    expect(approve.status).toBe(200);

    // 模拟存储被篡改/迁移错误：计划摘要与批准记录不再一致。
    const approved = currentPlan(context.h, plan.plan_id);
    context.h.deps.store.transaction((tx) => {
      tx.updateCourseSubmissionPlan(
        {
          ...approved,
          plan_digest: "e".repeat(64),
        },
        approved.revision,
      );
    });

    const dispatch = await context.handler.handle(
      request(`${base}/dispatch`, {
        method: "POST",
        cookie: session.cookie,
        csrf: session.csrf,
        origin: ORIGIN,
        body: { expected_revision: approved.revision },
      }),
    );
    expect(dispatch.status).toBe(409);
    expect((await jsonBody(dispatch)).error).toMatchObject({
      code: "stale_approval",
    });
    expect(context.submitConnector.calls).toHaveLength(0);
    expect(submissionDispatchCount(context.h)).toBe(0);

    const safeRef = plan.safe_ref;
    if (safeRef === undefined) {
      throw new Error("missing course submission safe ref");
    }
    const ledgerPage = await context.handler.handle(
      request(
        `/mobile/ledger/course_submission/${encodeURIComponent(safeRef)}/page`,
        { cookie: session.cookie },
      ),
    );
    expect(ledgerPage.status).toBe(200);
    const ledgerHtml = await ledgerPage.text();
    expect(ledgerHtml).toContain('data-page="course-submission-plan"');
    expect(ledgerHtml).toContain(plan.plan_id);
    expect(context.submitConnector.calls).toHaveLength(0);
  });

  it("未登录返回 401，缺少 CSRF 的挑战返回 403", async () => {
    const context = setup();
    const plan = await preparedPlan(context.h, context.plans);
    const base = `/mobile/course-submission/plans/${encodeURIComponent(
      plan.plan_id,
    )}`;

    const anonymous = await context.handler.handle(request(`${base}/page`));
    expect(anonymous.status).toBe(401);

    const session = await login(context);
    const noCsrf = await context.handler.handle(
      request(`${base}/challenge`, {
        method: "POST",
        cookie: session.cookie,
        origin: ORIGIN,
        body: {},
      }),
    );
    expect(noCsrf.status).toBe(403);
    expect(context.submitConnector.calls).toHaveLength(0);
  });

  it("待处理合并课程提交计划，并在首页生成课程提交详情链接", async () => {
    const context = setup();
    const plan = await preparedPlan(context.h, context.plans);
    const session = await login(context);

    const pending = await context.handler.handle(
      request("/mobile/pending", { cookie: session.cookie }),
    );
    expect(pending.status).toBe(200);
    const body = await jsonBody(pending);
    const items = (body.pending as { items: readonly Record<string, unknown>[] })
      .items;
    expect(items.find((item) => item.ledger === "course_submission"))
      .toMatchObject({
        plan_id: plan.plan_id,
        action_type: "course.submit",
        pending_kind: "approval",
        effect: "approve_plan_only",
        needs_attention: false,
      });
    // 课程提交计划没有独立期限，待处理项也不能凭空造一个。
    expect(
      items.find((item) => item.ledger === "course_submission"),
    ).not.toHaveProperty("expires_at");
    const pendingJson = JSON.stringify(body);
    expect(pendingJson).not.toContain(plan.assignment.name);
    expect(pendingJson).not.toContain(FILE_CANARY);
    expect(pendingJson).not.toContain(plan.plan_digest);

    const home = await context.handler.handle(
      request("/mobile", { cookie: session.cookie }),
    );
    expect(home.status).toBe(200);
    const html = await home.text();
    expect(html).toContain(
      `/mobile/course-submission/plans/${encodeURIComponent(plan.plan_id)}/page`,
    );
    expect(html).toContain("提交作业");
    expect(html).not.toContain("<time");
    expect(html).not.toContain(plan.assignment.name);
    expect(html).not.toContain(FILE_CANARY);
    expect(context.submitConnector.calls).toHaveLength(0);
  });
});
