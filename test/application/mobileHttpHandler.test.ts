/**
 * M1-b-6 手机 HTTP 路由核心 L0：登录、待处理、预览、批准、退回、执行、登出。
 * 不启动监听、不读取证书、不访问真实手机或网络。
 */
import { afterEach, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import type {
  AccountConnection,
  ActionPlan,
  ActionReceipt,
  DeliveryRecord,
} from "../../src/contracts/action.js";
import type { ObjectRef } from "../../src/contracts/common.js";
import type {
  CourseAssignmentSnapshot,
  CourseSubmissionPlan,
  CourseUploadPlan,
} from "../../src/contracts/course.js";
import type { DevicePairingCompletion } from "../../src/contracts/device.js";
import type { SocialReactPlan } from "../../src/contracts/social.js";
import {
  makeActionRefId,
  makeApprovalChallengeId,
  makeDeliveryId,
  makeDraftId,
  makeDeviceId,
  makeReceiptId,
  makeSubmissionPlanId,
  makeUploadPlanId,
} from "../../src/contracts/ids.js";
import { AppError } from "../../src/contracts/errors.js";
import {
  MOBILE_CSRF_HEADER,
  MOBILE_SESSION_TTL_MS,
} from "../../src/contracts/mobileHttp.js";
import {
  createMobileHttpHandler,
  createMobileServices,
} from "../../src/application/services.js";
import {
  MOBILE_APP_SCRIPT,
  MOBILE_APP_SCRIPT_ETAG,
  MOBILE_APP_SCRIPT_SRI,
  MOBILE_INLINE_PLAN_VIEWS,
  MOBILE_VIEW_HEADER,
} from "../../src/application/mobileAppScript.js";
import { MOBILE_WORKSPACE_STYLE } from "../../src/application/mobileWorkspaceStyle.js";
import {
  MOBILE_WEB_APP_ICON_PATH,
  MOBILE_WEB_APP_ICON_SVG,
  MOBILE_WEB_APP_MANIFEST_JSON,
  MOBILE_WEB_APP_MANIFEST_PATH,
  MOBILE_WEB_APP_NAME,
} from "../../src/application/mobileWebApp.js";
import { pairedDeviceActor } from "../../src/application/support.js";
import { TailscaleMobileAccess } from "../../src/application/tailscaleMobileAccess.js";
import { Es256WebAuthnVerifier } from "../../src/adapters/webauthn/webAuthnVerifier.js";
import { makePlanId } from "../../src/contracts/ids.js";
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
const ACCOUNT_ID = "synthetic_handler";
const BODY_CANARY = "CANARY-M1B6-BODY-3f81";

const harnesses: Harness[] = [];
afterEach(() => {
  while (harnesses.length > 0) {
    harnesses.pop()?.cleanup();
  }
});

function setup(options: { readonly jsonReadDeadlineMs?: number; readonly tailscale?: boolean } = {}) {
  const h = createHarness({
    webauthnVerifier: new Es256WebAuthnVerifier(),
  });
  harnesses.push(h);
  h.actionCenter.accounts.connectSynthetic(TEST_ACTOR, {
    account_id: ACCOUNT_ID,
    subject: "synthetic-handler@example.test",
    connector_id: "fake-email",
  });
  const prepared = h.actionCenter.actions.prepare(TEST_ACTOR, {
    account_id: ACCOUNT_ID,
    to: ["casey@example.test"],
    subject: "HTTP 路由批准",
    body: BODY_CANARY,
    visibility: "private",
    expires_in_ms: 3_600_000,
  });
  h.workbench.workbench.openSession(TEST_ACTOR, { code: TEST_UNLOCK_CODE });
  const pairing = h.workbench.workbench.beginDevicePairing(TEST_ACTOR, {
    label: "HTTP 测试设备",
  });
  const pairingInput = { pairing_id: pairing.pairing_id, code: pairing.pairing_code, node_id: "node-http" };
  const peer = options.tailscale ? { node_id: pairingInput.node_id, user_id: "9123" } : undefined;
  const completion: DevicePairingCompletion = peer === undefined
    ? h.workbench.workbench.completeDevicePairing(TEST_ACTOR, pairingInput)
    : h.workbench.workbench.completeTailscalePairing(TEST_ACTOR, pairingInput, peer);
  const fixture = peer === undefined ? registerWebAuthn(h, completion.device_id) : createKeyFixture();
  const services = createMobileServices({
    deps: h.deps,
    verifier: new Es256WebAuthnVerifier(),
    origin: ORIGIN,
    rpId: RP_ID,
  });
  const http = createMobileHttpHandler({
    services,
    tailscale: peer === undefined ? undefined : new TailscaleMobileAccess(h.deps, services.http, ORIGIN, completion.device_id, peer),
    deviceApprovals: h.workbench.deviceApprovals,
    drafts: h.actionCenter.drafts,
    ledger: h.workbench.mobileLedger,
    review: h.services.review,
    ...(options.jsonReadDeadlineMs === undefined
      ? {}
      : { jsonReadDeadlineMs: options.jsonReadDeadlineMs }),
  });
  const handler = { handle: (req: Request) => http.handle(req, peer) };
  return { h, completion, prepared, fixture, services, handler, tailscale: options.tailscale };
}

function registerWebAuthn(h: Harness, deviceId: string) {
  const fixture = createKeyFixture();
  const registration = h.workbench.workbench.beginWebAuthnRegistration(
    TEST_ACTOR,
    { device_id: deviceId },
  );
  h.workbench.workbench.completeWebAuthnRegistration(TEST_ACTOR, {
    challenge_id: registration.challenge_id,
    ...registrationResponse(fixture, {
      challenge: registration.challenge,
      origin: registration.origin,
      rpId: registration.rp_id,
    }),
  });
  return fixture;
}

const COURSE_ACCOUNT_ID = "synthetic_course_handler";
const COURSE_UPLOAD_REF = makeActionRefId("action_ref_mobile_upload_01");
const COURSE_SUBMISSION_REF = makeActionRefId("action_ref_mobile_submit_01");
const COURSE_FILE_CANARY = "mobile-course-canary.pdf";
const COURSE_REMOTE_COURSE_ID = "mobile_course_901";
const COURSE_REMOTE_ASSIGNMENT_ID = "mobile_assignment_902";

function objectRef(name: string): ObjectRef {
  return {
    object_id: `object_${name}`,
    owner: "private-broker",
    object_kind: "account_subject",
    generation: 1,
    object_revision: 1,
    sensitivity: "private",
  };
}

function seedUnknownEmailPlan(h: Harness): { readonly plan_id: string } {
  const now = h.clock.now();
  const plan: ActionPlan = {
    plan_id: makePlanId("plan_mobile_unknown"),
    revision: 1,
    operation_id: "op_mobile_unknown",
    safe_ref: makeActionRefId("action_ref_mobile_unknown"),
    action_type: "email.send",
    account_id: ACCOUNT_ID,
    account_subject_ref: objectRef("subject_mobile_unknown"),
    target: { kind: "email" },
    visibility: "private",
    payload_ref: objectRef("payload_mobile_unknown"),
    payload_digest_ref: objectRef("digest_mobile_unknown"),
    canonicalization_version: "email.send.v1",
    attachments: [],
    object_version: "email.object.v1",
    preconditions: [],
    policy_version: 1,
    consent_version: 1,
    execution_state: "unknown",
    not_before: now,
    expires_at: new Date(Date.parse(now) + 3_600_000).toISOString(),
    approval_nonce_ref: objectRef("nonce_mobile_unknown"),
    created_at: now,
    updated_at: now,
  };
  const receipt: ActionReceipt = {
    receipt_id: makeReceiptId("receipt_mobile_unknown"),
    plan_id: plan.plan_id,
    operation_id: plan.operation_id,
    execution_state: "unknown",
    execution_code: "synthetic",
    verification: "inconclusive",
    reconcile_attempts: 0,
    revision: 1,
    created_at: now,
    updated_at: now,
  };
  h.deps.store.transaction((tx) => {
    tx.insertActionPlan(plan);
    tx.insertReceipt(receipt);
  });
  return { plan_id: plan.plan_id };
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
      subject_ref: objectRef("subject_course_handler"),
      subject_fingerprint_ref: objectRef("fingerprint_course_handler"),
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

function courseAssignment(): CourseAssignmentSnapshot {
  return {
    name: "Synthetic Mobile Assignment",
    updated_at: "2026-11-01T00:00:00Z",
    submission_types: ["online_upload"],
    allowed_extensions: ["pdf"],
    published: true,
  };
}

function insertCourseUploadPlan(
  h: Harness,
  options: {
    readonly safe_ref?: CourseUploadPlan["safe_ref"];
    readonly plan_id?: CourseUploadPlan["plan_id"];
  } = {},
): CourseUploadPlan {
  const now = h.clock.now();
  const plan: CourseUploadPlan = {
    plan_id: options.plan_id ?? makeUploadPlanId("upload_mobile_0001"),
    revision: 1,
    ...("safe_ref" in options
      ? { safe_ref: options.safe_ref }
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

function insertCourseSubmissionPlan(
  h: Harness,
  options: {
    readonly safe_ref?: CourseSubmissionPlan["safe_ref"];
    readonly plan_id?: CourseSubmissionPlan["plan_id"];
  } = {},
): CourseSubmissionPlan {
  const now = h.clock.now();
  const plan: CourseSubmissionPlan = {
    plan_id: options.plan_id ?? makeSubmissionPlanId("submit_plan_mobile_01"),
    revision: 1,
    ...("safe_ref" in options
      ? { safe_ref: options.safe_ref }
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
        dispatch_id: "upload_dispatch_mobile_01",
        remote_file_id: "remote_file_mobile_01",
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

const SOCIAL_ACCOUNT_ID = "synthetic_handler_social";
const SOCIAL_OBJECT_ID = "synthetic_handler_post_0001";
const SOCIAL_OBJECT_VERSION = "post.object.v1";

function connectSocialAccount(h: Harness): void {
  h.social.accounts.connectSynthetic(TEST_ACTOR, {
    account_id: SOCIAL_ACCOUNT_ID,
    subject: "synthetic-handler-social@example.test",
    connector_id: "fake-social",
  });
}

function prepareSocialPlan(h: Harness): SocialReactPlan {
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

function request(
  path: string,
  init: {
    readonly method?: string | undefined;
    readonly body?: unknown;
    readonly cookie?: string | undefined;
    readonly csrf?: string | undefined;
    readonly origin?: string | undefined;
    readonly contentType?: string | undefined;
  } = {},
): Request {
  const headers = new Headers();
  if (init.cookie !== undefined) headers.set("cookie", init.cookie);
  if (init.csrf !== undefined) headers.set(MOBILE_CSRF_HEADER, init.csrf);
  if (init.origin !== undefined) headers.set("origin", init.origin);
  if (init.body !== undefined) {
    headers.set("content-type", init.contentType ?? "application/json");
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
  signCount = 1,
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
          signCount,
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

/** NEXT-01 切片 5：草稿绑定计划；普通 prepare 不产生草稿绑定。 */
function prepareBoundPlan(context: ReturnType<typeof setup>): {
  readonly planId: string;
  readonly draftId: string;
  readonly approvalNonce: string;
} {
  const draft = context.h.actionCenter.drafts.prepare(TEST_ACTOR, {
    account_id: ACCOUNT_ID,
    to: ["casey@example.test"],
    subject: "HTTP 路由批准",
    body: BODY_CANARY,
    visibility: "private",
  });
  const prepared = context.h.actionCenter.actions.prepareFromDraft(TEST_ACTOR, {
    draft_id: draft.draft.draft_id,
    expected_revision: draft.draft.revision,
    expires_in_ms: 3_600_000,
  });
  return {
    planId: prepared.view.plan.plan_id,
    draftId: draft.draft.draft_id,
    approvalNonce: prepared.approval_nonce,
  };
}

describe("mobile HTTP routes", () => {
  it.each(["email", "social"] as const)(
    "AUDIT-15: %s approval binds the URL plan without consuming another plan's assertion",
    async (kind) => {
      const context = setup();
      const { h } = context;
      const planIds = kind === "email"
        ? [context.prepared.view.plan.plan_id, prepareBoundPlan(context).planId]
        : (() => {
            connectSocialAccount(h);
            return [prepareSocialPlan(h).plan_id, prepareSocialPlan(h).plan_id];
          })();
      const [planA, planB] = planIds;
      if (planA === undefined || planB === undefined) throw new Error("missing plans");
      expect(planA).not.toBe(planB);
      const session = await login(context);
      const base = kind === "email" ? "/mobile/plans" : "/mobile/social/plans";
      const post = (planId: string, action: string, body: unknown) =>
        context.handler.handle(request(`${base}/${planId}/${action}`, {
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
      const assertionA = await assertion(planA, 3);
      const assertionB = await assertion(planB, 2);
      const snapshot = () => h.store.read((tx) => {
        const device = tx.findDevice(makeDeviceId(context.completion.device_id));
        if (device?.credential_ref === undefined) throw new Error("missing credential");
        const credential = tx.getObject(device.credential_ref);
        return {
          plans: planIds.map((id) => kind === "email"
            ? tx.findActionPlan(makePlanId(id))
            : tx.findSocialReactPlan(makePlanId(id))),
          approvals: planIds.map((id) => tx.findApprovalByPlan(makePlanId(id))),
          challenges: tx.listApprovalChallengesForDevice(device.device_id).map((challenge) => ({
            challenge,
            digest: tx.getObject(challenge.challenge_digest_ref),
            payloadDigest: tx.getObject(challenge.payload_digest_ref),
            nonce: tx.getObject(challenge.nonce_ref),
          })),
          device,
          credential,
          signCount: (JSON.parse(credential.content) as { readonly sign_count: number }).sign_count,
          approvalCount: tx.countApprovals(),
          objectCount: tx.countObjects(),
        };
      });
      const assertNoDispatch = () => {
        expect(h.connector.sendCount).toBe(0);
        expect(h.connector.queryCount).toBe(0);
        expect(h.socialConnector.reactCount).toBe(0);
        expect(h.socialConnector.queryCount).toBe(0);
      };
      const before = snapshot();
      expect(before.signCount).toBe(1);
      expect(before.challenges).toHaveLength(2);
      const crossed = await post(planA, "approve", assertionB);
      expect.soft(crossed.status).toBe(409);
      expect.soft((await jsonBody(crossed)).error).toMatchObject({ code: "precondition_failed" });
      expect.soft(snapshot()).toStrictEqual(before);
      assertNoDispatch();

      // 同一断言仍能批准 B；A 的原挑战也未被消费，计数依次为 1 → 2 → 3。
      const approvedB = await post(planB, "approve", assertionB);
      expect(approvedB.status).toBe(200);
      expect((await jsonBody(approvedB)).approval).toMatchObject({ plan_id: planB });
      const afterB = snapshot();
      expect(afterB.signCount).toBe(2);
      expect(afterB.plans[0]).toStrictEqual(before.plans[0]);
      const approvedA = await post(planA, "approve", assertionA);
      expect(approvedA.status).toBe(200);
      expect((await jsonBody(approvedA)).approval).toMatchObject({ plan_id: planA });
      expect(snapshot().signCount).toBe(3);
      assertNoDispatch();
    },
  );

  it("logs in, lists pending, previews, approves, dispatches and logs out", async () => {
    const context = setup();
    const session = await login(context);

    const pending = await context.handler.handle(
      request("/mobile/pending", { cookie: session.cookie }),
    );
    expect(pending.status).toBe(200);
    const pendingBody = await jsonBody(pending);
    expect(JSON.stringify(pendingBody)).not.toContain(BODY_CANARY);
    expect(
      (pendingBody.pending as { items: readonly unknown[] }).items,
    ).toHaveLength(1);

    const planId = context.prepared.view.plan.plan_id;
    const preview = await context.handler.handle(
      request(`/mobile/plans/${planId}`, { cookie: session.cookie }),
    );
    expect(preview.status).toBe(200);
    const previewBody = await jsonBody(preview);
    expect(JSON.stringify(previewBody)).toContain(BODY_CANARY);

    const challenge = await context.handler.handle(
      request(`/mobile/plans/${planId}/challenge`, {
        method: "POST",
        cookie: session.cookie,
        csrf: session.csrf,
        origin: ORIGIN,
      }),
    );
    expect(challenge.status).toBe(200);
    const challengeBody = await jsonBody(challenge);
    const challengePreview = challengeBody.preview as {
      readonly challenge_id: string;
      readonly plan_revision: number;
      readonly challenge_digest: string;
    };
    expect(challengePreview.challenge_id).toBeTruthy();
    expect(challengePreview.challenge_digest).toHaveLength(64);

    const approve = await context.handler.handle(
      request(`/mobile/plans/${planId}/approve`, {
        method: "POST",
        cookie: session.cookie,
        csrf: session.csrf,
        origin: ORIGIN,
        body: {
          challenge_id: challengePreview.challenge_id,
          expected_revision: challengePreview.plan_revision,
          ...assertionForChallenge(context.fixture, {
            challenge: Buffer.from(
              challengePreview.challenge_digest,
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
    const approvalBody = await jsonBody(approve);
    const approval = approvalBody.approval as {
      readonly approval_id: string;
    };
    expect(approval.approval_id).toBeTruthy();
    expect(context.h.connector.sendCount).toBe(0);

    const approvedPlan = context.h.store.read((tx) =>
      tx.findActionPlan(makePlanId(planId)),
    );
    if (approvedPlan === undefined) throw new Error("missing approved plan");
    const dispatch = await context.handler.handle(
      request(`/mobile/plans/${planId}/dispatch`, {
        method: "POST",
        cookie: session.cookie,
        csrf: session.csrf,
        origin: ORIGIN,
        body: {
          expected_revision: approvedPlan.revision,
          approval_id: approval.approval_id,
        },
      }),
    );
    expect(dispatch.status).toBe(200);
    expect(context.h.connector.sendCount).toBe(1);

    const logout = await context.handler.handle(
      request("/mobile/logout", {
        method: "POST",
        cookie: session.cookie,
        csrf: session.csrf,
        origin: ORIGIN,
      }),
    );
    expect(logout.status).toBe(200);
    expect((await jsonBody(logout)).logged_out).toBe(true);
    const afterLogout = await context.handler.handle(
      request("/mobile/pending", { cookie: session.cookie }),
    );
    expect(afterLogout.status).toBe(401);
  });

  it("serves read-only ledger maintenance and safe link resolution", async () => {
    const context = setup();
    const session = await login(context);
    const planId = context.prepared.view.plan.plan_id;
    const plan = context.h.store.read((tx) =>
      tx.findActionPlan(makePlanId(planId)),
    );
    if (plan === undefined) throw new Error("missing plan");
    context.h.store.transaction((tx) =>
      tx.updateActionPlan(
        {
          ...plan,
          revision: plan.revision + 1,
          execution_state: "dispatch_intent",
          updated_at: context.h.clock.now(),
        },
        plan.revision,
      ),
    );

    const maintenance = await context.handler.handle(
      request("/mobile/ledger/maintenance", { cookie: session.cookie }),
    );
    expect(maintenance.status).toBe(200);
    const maintenanceBody = await jsonBody(maintenance);
    const view = maintenanceBody.maintenance as {
      readonly entries: readonly Record<string, unknown>[];
      readonly total: number;
      readonly resend_supported: boolean;
      readonly automatic_retry_supported: boolean;
    };
    expect(view.total).toBe(1);
    expect(view.entries[0]).toMatchObject({
      ledger: "email_action",
      record_id: planId,
      safe_ref: plan.safe_ref,
      plan_state: "dispatch_intent",
      reasons: ["intent_unsettled"],
    });
    expect(view.resend_supported).toBe(false);
    expect(view.automatic_retry_supported).toBe(false);
    expect(JSON.stringify(maintenanceBody)).not.toContain(BODY_CANARY);

    const linkRef = encodeURIComponent(plan.safe_ref);
    const link = await context.handler.handle(
      request(`/mobile/ledger/email_action/${linkRef}`, {
        cookie: session.cookie,
      }),
    );
    expect(link.status).toBe(200);
    const linkBody = await jsonBody(link);
    expect(linkBody.link).toMatchObject({
      outcome: "resolved",
      detail: {
        ledger: "email_action",
        link_ref: plan.safe_ref,
        record_id: planId,
        plan_state: "dispatch_intent",
      },
    });
    expect(JSON.stringify(linkBody)).not.toContain(BODY_CANARY);

    const crossed = await context.handler.handle(
      request(`/mobile/ledger/social_react/${linkRef}`, {
        cookie: session.cookie,
      }),
    );
    expect(crossed.status).toBe(409);
    expect((await jsonBody(crossed)).error).toMatchObject({
      code: "precondition_failed",
    });

    const course = await context.handler.handle(
      request("/mobile/ledger/course_upload/unknown-ref", {
        cookie: session.cookie,
      }),
    );
    expect(course.status).toBe(409);
    expect((await jsonBody(course)).error).toMatchObject({
      code: "precondition_failed",
    });

    const unknownLedger = await context.handler.handle(
      request("/mobile/ledger/unknown/ref", { cookie: session.cookie }),
    );
    expect(unknownLedger.status).toBe(400);

    const badPath = await context.handler.handle(
      request("/mobile/ledger/%E0%A4%A", { cookie: session.cookie }),
    );
    expect(badPath.status).toBe(404);

    expect(
      (
        await context.handler.handle(
          request("/mobile/ledger/maintenance"),
        )
      ).status,
    ).toBe(401);
    expect(
      (
        await context.handler.handle(
          request(`/mobile/ledger/email_action/${linkRef}`),
        )
      ).status,
    ).toBe(401);

    const noCsrf = await context.handler.handle(
      request("/mobile/ledger/reconcile", {
        method: "POST",
        cookie: session.cookie,
        origin: ORIGIN,
        body: { ledger: "email_action", record_id: planId },
      }),
    );
    expect(noCsrf.status).toBe(403);

    const reconciled = await context.handler.handle(
      request("/mobile/ledger/reconcile", {
        method: "POST",
        cookie: session.cookie,
        csrf: session.csrf,
        origin: ORIGIN,
        body: { ledger: "email_action", record_id: planId },
      }),
    );
    expect(reconciled.status).toBe(200);
    const reconciledBody = await jsonBody(reconciled);
    expect(reconciledBody.result).toMatchObject({
      outcome: "reconciled",
      ledger: "email_action",
      record_id: planId,
      state: "unknown",
      verification: "unverified",
    });
    expect(JSON.stringify(reconciledBody)).not.toContain(BODY_CANARY);
    expect(context.h.connector.queryCount).toBe(1);
    expect(context.h.connector.sendCount).toBe(0);

    const crossReconcile = await context.handler.handle(
      request("/mobile/ledger/reconcile", {
        method: "POST",
        cookie: session.cookie,
        csrf: session.csrf,
        origin: ORIGIN,
        body: { ledger: "social_react", record_id: planId },
      }),
    );
    expect(crossReconcile.status).toBe(409);
    expect((await jsonBody(crossReconcile)).error).toMatchObject({
      code: "precondition_failed",
    });
    expect(context.h.socialConnector.queryCount).toBe(0);
    expect(context.h.socialConnector.reactCount).toBe(0);

    const courseReconcile = await context.handler.handle(
      request("/mobile/ledger/reconcile", {
        method: "POST",
        cookie: session.cookie,
        csrf: session.csrf,
        origin: ORIGIN,
        body: { ledger: "course_upload", record_id: "plan_000001" },
      }),
    );
    expect(courseReconcile.status).toBe(200);
    expect((await jsonBody(courseReconcile)).result).toMatchObject({
      outcome: "unsupported",
      reason: "no_unified_reconcile",
    });

    const unknownReconcile = await context.handler.handle(
      request("/mobile/ledger/reconcile", {
        method: "POST",
        cookie: session.cookie,
        csrf: session.csrf,
        origin: ORIGIN,
        body: { ledger: "unknown", record_id: planId },
      }),
    );
    expect(unknownReconcile.status).toBe(400);

    expect(
      (
        await context.handler.handle(
          request("/mobile/ledger/reconcile", {
            method: "POST",
            csrf: "irrelevant",
            origin: ORIGIN,
            body: { ledger: "email_action", record_id: planId },
          }),
        )
      ).status,
    ).toBe(401);

    expect(context.h.connector.sendCount).toBe(0);
    expect(context.h.connector.queryCount).toBe(1);
    expect(context.h.socialConnector.reactCount).toBe(0);
    expect(context.h.socialConnector.queryCount).toBe(0);
  });

  it("retries only the notification from the ledger page without re-executing", async () => {
    const context = setup();
    const session = await login(context);
    const planId = context.prepared.view.plan.plan_id;
    const plan = context.h.store.read((tx) =>
      tx.findActionPlan(makePlanId(planId)),
    );
    if (plan === undefined) throw new Error("missing plan");
    const now = context.h.clock.now();

    // 没有投递时明确 unsupported，不猜一个 delivery_id。
    const noDelivery = await context.handler.handle(
      request("/mobile/ledger/notification/retry", {
        method: "POST",
        cookie: session.cookie,
        csrf: session.csrf,
        origin: ORIGIN,
        body: { ledger: "email_action", record_id: planId },
      }),
    );
    expect(noDelivery.status).toBe(200);
    expect((await jsonBody(noDelivery)).result).toMatchObject({
      outcome: "unsupported",
      ledger: "email_action",
      record_id: planId,
      reason: "no_delivery",
    });
    expect(context.h.channel.attempts).toBe(0);

    const delivery: DeliveryRecord = {
      delivery_id: makeDeliveryId("delivery_mobile_retry_01"),
      source_kind: "action",
      source_id: plan.plan_id,
      source_revision: plan.revision,
      recipient: "local_workbench",
      template_id: "action_result",
      safe_args: {
        action_ref: plan.safe_ref,
        execution_state: plan.execution_state,
        verification: "pending",
        needs_attention: false,
      },
      state: "failed",
      attempts: 3,
      last_error_code: "delivery_unavailable",
      expires_at: new Date(Date.parse(now) + 3_600_000).toISOString(),
      created_at: now,
      updated_at: now,
    };
    context.h.store.transaction((tx) => tx.insertDelivery(delivery));

    const page = await context.handler.handle(
      request("/mobile/ledger", { cookie: session.cookie }),
    );
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain("data-retry-notification");
    expect(html).toContain("重发通知");
    expect(html).not.toContain(delivery.delivery_id);
    expect(html).not.toContain(BODY_CANARY);

    const noCsrf = await context.handler.handle(
      request("/mobile/ledger/notification/retry", {
        method: "POST",
        cookie: session.cookie,
        origin: ORIGIN,
        body: { ledger: "email_action", record_id: planId },
      }),
    );
    expect(noCsrf.status).toBe(403);

    const retried = await context.handler.handle(
      request("/mobile/ledger/notification/retry", {
        method: "POST",
        cookie: session.cookie,
        csrf: session.csrf,
        origin: ORIGIN,
        body: { ledger: "email_action", record_id: planId },
      }),
    );
    expect(retried.status).toBe(200);
    const retriedBody = await jsonBody(retried);
    expect(retriedBody.result).toMatchObject({
      outcome: "retried",
      ledger: "email_action",
      record_id: planId,
      notification: "delivered",
      delivery_state: "delivered",
      attempts: 4,
      reexecuted: false,
    });
    const serialized = JSON.stringify(retriedBody);
    expect(serialized).not.toContain(delivery.delivery_id);
    expect(serialized).not.toContain(BODY_CANARY);
    expect(context.h.channel.attempts).toBe(1);
    expect(context.h.connector.sendCount).toBe(0);
    expect(context.h.connector.queryCount).toBe(0);
    expect(context.h.socialConnector.reactCount).toBe(0);
    expect(context.h.socialConnector.queryCount).toBe(0);

    const stored = context.h.store.read((tx) =>
      tx.findDelivery(delivery.delivery_id),
    );
    expect(stored).toMatchObject({ state: "delivered", attempts: 4 });

    // 已送达的通知再次重试是幂等的：不重复投递，也不重做业务动作。
    const repeated = await context.handler.handle(
      request("/mobile/ledger/notification/retry", {
        method: "POST",
        cookie: session.cookie,
        csrf: session.csrf,
        origin: ORIGIN,
        body: { ledger: "email_action", record_id: planId },
      }),
    );
    expect(repeated.status).toBe(200);
    expect((await jsonBody(repeated)).result).toMatchObject({
      outcome: "retried",
      notification: "delivered",
      delivery_state: "delivered",
      attempts: 4,
      reexecuted: false,
    });
    expect(context.h.channel.attempts).toBe(1);
    expect(context.h.connector.sendCount).toBe(0);

    const crossed = await context.handler.handle(
      request("/mobile/ledger/notification/retry", {
        method: "POST",
        cookie: session.cookie,
        csrf: session.csrf,
        origin: ORIGIN,
        body: { ledger: "social_react", record_id: planId },
      }),
    );
    expect(crossed.status).toBe(409);
    expect((await jsonBody(crossed)).error).toMatchObject({
      code: "precondition_failed",
    });
    expect(context.h.socialConnector.reactCount).toBe(0);
    expect(context.h.socialConnector.queryCount).toBe(0);

    const missing = await context.handler.handle(
      request("/mobile/ledger/notification/retry", {
        method: "POST",
        cookie: session.cookie,
        csrf: session.csrf,
        origin: ORIGIN,
        body: { ledger: "email_action", record_id: "plan_missing_retry" },
      }),
    );
    expect(missing.status).toBe(409);
    expect((await jsonBody(missing)).error).toMatchObject({
      code: "precondition_failed",
    });

    const course = await context.handler.handle(
      request("/mobile/ledger/notification/retry", {
        method: "POST",
        cookie: session.cookie,
        csrf: session.csrf,
        origin: ORIGIN,
        body: { ledger: "course_submission", record_id: "submit_plan_000001" },
      }),
    );
    expect(course.status).toBe(200);
    expect((await jsonBody(course)).result).toMatchObject({
      outcome: "unsupported",
      ledger: "course_submission",
      reason: "no_notification_retry",
    });

    const unknownLedger = await context.handler.handle(
      request("/mobile/ledger/notification/retry", {
        method: "POST",
        cookie: session.cookie,
        csrf: session.csrf,
        origin: ORIGIN,
        body: { ledger: "unknown", record_id: planId },
      }),
    );
    expect(unknownLedger.status).toBe(400);

    expect(
      (
        await context.handler.handle(
          request("/mobile/ledger/notification/retry", {
            method: "POST",
            csrf: "irrelevant",
            origin: ORIGIN,
            body: { ledger: "email_action", record_id: planId },
          }),
        )
      ).status,
    ).toBe(401);

    expect(context.h.channel.attempts).toBe(1);
    expect(context.h.connector.sendCount).toBe(0);
    expect(context.h.connector.queryCount).toBe(0);
  });

  it("retries social notifications and rejects expired deliveries", async () => {
    const context = setup();
    connectSocialAccount(context.h);
    const socialPlan = prepareSocialPlan(context.h);
    const session = await login(context);
    const planId = context.prepared.view.plan.plan_id;
    const plan = context.h.store.read((tx) =>
      tx.findActionPlan(makePlanId(planId)),
    );
    if (plan === undefined) throw new Error("missing plan");
    const now = context.h.clock.now();

    const expired: DeliveryRecord = {
      delivery_id: makeDeliveryId("delivery_mobile_retry_expired"),
      source_kind: "action",
      source_id: plan.plan_id,
      source_revision: plan.revision,
      recipient: "local_workbench",
      template_id: "action_result",
      safe_args: {
        action_ref: plan.safe_ref,
        execution_state: plan.execution_state,
        verification: "pending",
        needs_attention: false,
      },
      state: "failed",
      attempts: 3,
      last_error_code: "delivery_unavailable",
      expires_at: new Date(Date.parse(now) - 1_000).toISOString(),
      created_at: now,
      updated_at: now,
    };
    context.h.store.transaction((tx) => tx.insertDelivery(expired));

    const expiredRetry = await context.handler.handle(
      request("/mobile/ledger/notification/retry", {
        method: "POST",
        cookie: session.cookie,
        csrf: session.csrf,
        origin: ORIGIN,
        body: { ledger: "email_action", record_id: planId },
      }),
    );
    expect(expiredRetry.status).toBe(410);
    expect((await jsonBody(expiredRetry)).error).toMatchObject({
      code: "delivery_expired",
    });
    expect(
      context.h.store.read((tx) => tx.findDelivery(expired.delivery_id)),
    ).toMatchObject({ state: "abandoned" });
    expect(context.h.channel.attempts).toBe(0);
    expect(context.h.connector.sendCount).toBe(0);

    const socialDelivery: DeliveryRecord = {
      delivery_id: makeDeliveryId("delivery_mobile_retry_social"),
      source_kind: "action",
      source_id: socialPlan.plan_id,
      source_revision: socialPlan.revision,
      recipient: "local_workbench",
      template_id: "action_result",
      safe_args: {
        action_ref: socialPlan.safe_ref,
        execution_state: socialPlan.state,
        verification: "pending",
        needs_attention: false,
      },
      state: "failed",
      attempts: 1,
      last_error_code: "delivery_unavailable",
      expires_at: new Date(Date.parse(now) + 3_600_000).toISOString(),
      created_at: now,
      updated_at: now,
    };
    context.h.store.transaction((tx) => tx.insertDelivery(socialDelivery));

    const socialPage = await context.handler.handle(
      request("/mobile/ledger", { cookie: session.cookie }),
    );
    expect(socialPage.status).toBe(200);
    const socialHtml = await socialPage.text();
    expect(socialHtml).toContain("social_react");
    expect(socialHtml).toContain("data-retry-notification");

    const socialRetry = await context.handler.handle(
      request("/mobile/ledger/notification/retry", {
        method: "POST",
        cookie: session.cookie,
        csrf: session.csrf,
        origin: ORIGIN,
        body: { ledger: "social_react", record_id: socialPlan.plan_id },
      }),
    );
    expect(socialRetry.status).toBe(200);
    expect((await jsonBody(socialRetry)).result).toMatchObject({
      outcome: "retried",
      ledger: "social_react",
      record_id: socialPlan.plan_id,
      notification: "delivered",
      delivery_state: "delivered",
      attempts: 2,
      reexecuted: false,
    });
    expect(context.h.channel.attempts).toBe(1);
    expect(context.h.socialConnector.reactCount).toBe(0);
    expect(context.h.socialConnector.queryCount).toBe(0);
    expect(context.h.connector.sendCount).toBe(0);
    expect(context.h.connector.queryCount).toBe(0);
  });

  it("serves a read-only action card through a safe ledger link", async () => {
    const context = setup();
    const session = await login(context);
    const planId = context.prepared.view.plan.plan_id;
    const plan = context.h.store.read((tx) =>
      tx.findActionPlan(makePlanId(planId)),
    );
    if (plan === undefined) throw new Error("missing plan");
    const linkRef = encodeURIComponent(plan.safe_ref);

    const card = await context.handler.handle(
      request(`/mobile/ledger/email_action/${linkRef}/preview`, {
        cookie: session.cookie,
      }),
    );
    expect(card.status).toBe(200);
    const cardBody = await jsonBody(card);
    expect(cardBody.preview).toMatchObject({
      ledger: "email_action",
      record_id: planId,
      action_type: "email.send",
      plan_state: "awaiting_approval",
      canonicalization_version: "email.send.v1",
      content: {
        kind: "email",
        visibility: "private",
        payload: { kind: "email.send", body: BODY_CANARY },
      },
      approval: { approval_state: "absent", verdict: "unavailable" },
      execution: {
        plan_state: "awaiting_approval",
        dispatch_started: false,
        verification: "pending",
      },
      external_write_attempted: false,
    });
    const serialized = JSON.stringify(cardBody);
    expect(serialized).toContain(BODY_CANARY);
    expect(serialized).not.toContain(context.prepared.approval_nonce);
    expect(serialized).not.toContain(plan.account_subject_ref.object_id);
    expect(serialized).not.toContain(plan.payload_ref.object_id);
    expect(serialized).not.toContain(plan.payload_digest_ref.object_id);
    expect(context.h.connector.sendCount).toBe(0);
    expect(context.h.connector.queryCount).toBe(0);

    const course = await context.handler.handle(
      request("/mobile/ledger/course_upload/unknown-ref/preview", {
        cookie: session.cookie,
      }),
    );
    expect(course.status).toBe(409);
    expect((await jsonBody(course)).error).toMatchObject({
      code: "precondition_failed",
    });

    const crossed = await context.handler.handle(
      request(`/mobile/ledger/social_react/${linkRef}/preview`, {
        cookie: session.cookie,
      }),
    );
    expect(crossed.status).toBe(409);
    expect((await jsonBody(crossed)).error).toMatchObject({
      code: "precondition_failed",
    });

    const missing = await context.handler.handle(
      request("/mobile/ledger/email_action/missing-ref/preview", {
        cookie: session.cookie,
      }),
    );
    expect(missing.status).toBe(409);
    expect((await jsonBody(missing)).error).toMatchObject({
      code: "precondition_failed",
    });

    const unknownLedger = await context.handler.handle(
      request(`/mobile/ledger/unknown/${linkRef}/preview`, {
        cookie: session.cookie,
      }),
    );
    expect(unknownLedger.status).toBe(400);

    const badPath = await context.handler.handle(
      request("/mobile/ledger/%E0%A4%A/preview", { cookie: session.cookie }),
    );
    expect(badPath.status).toBe(404);

    expect(
      (
        await context.handler.handle(
          request(`/mobile/ledger/email_action/${linkRef}/preview`),
        )
      ).status,
    ).toBe(401);

    expect(context.h.connector.sendCount).toBe(0);
    expect(context.h.connector.queryCount).toBe(0);
    expect(context.h.socialConnector.reactCount).toBe(0);
    expect(context.h.socialConnector.queryCount).toBe(0);
  });

  it("换钥只使旧凭据签发的会话失效", async () => {
    const context = setup();
    const oldSession = await login(context);
    const path = `/mobile/plans/${context.prepared.view.plan.plan_id}`;
    const preview = (cookie: string) =>
      context.handler.handle(request(path, { cookie }));

    // 第二次登录推进签名计数，先前会话仍可读。
    await login(context, 2);
    expect((await preview(oldSession.cookie)).status).toBe(200);

    const fixture = registerWebAuthn(context.h, context.completion.device_id);
    const rejected = await preview(oldSession.cookie);
    expect(rejected.status).toBe(401);
    expect(await jsonBody(rejected)).toEqual({
      error: { code: "unauthenticated" },
    });

    const newSession = await login({ ...context, fixture });
    const accepted = await preview(newSession.cookie);
    expect(accepted.status).toBe(200);
    expect(await accepted.text()).toContain(BODY_CANARY);
  });

  it("rejects private reads from a frozen device's old session", async () => {
    const context = setup();
    const session = await login(context);
    const planId = context.prepared.view.plan.plan_id;
    const plan = context.h.store.read((tx) =>
      tx.findActionPlan(makePlanId(planId)),
    );
    if (plan === undefined) throw new Error("missing plan");
    const linkRef = encodeURIComponent(plan.safe_ref);

    const before = await context.handler.handle(
      request("/mobile/ledger/maintenance", { cookie: session.cookie }),
    );
    expect(before.status).toBe(200);

    const device = context.h.store.read((tx) =>
      tx.findDevice(makeDeviceId(context.completion.device_id)),
    );
    if (device === undefined) throw new Error("missing device");
    expect(
      context.h.workbench.feishu.handleInbound(context.h.controlActor, {
        message_id: "msg-audit01-freeze",
        kind: "command",
        command: "device.freeze",
        target: {
          kind: "device",
          id: context.completion.device_id,
          expected_revision: device.revision,
        },
      }).disposition,
    ).toBe("applied");

    for (const path of [
      "/mobile/ledger/maintenance",
      `/mobile/ledger/email_action/${linkRef}`,
      `/mobile/ledger/email_action/${linkRef}/preview`,
    ]) {
      const response = await context.handler.handle(
        request(path, { cookie: session.cookie }),
      );
      expect(response.status).toBe(403);
      const body = await jsonBody(response);
      expect(body.error).toMatchObject({ code: "device_frozen" });
      expect(JSON.stringify(body)).not.toContain(BODY_CANARY);
    }

    // 设备冻结后仍允许登出并清除旧 Cookie。
    const logout = await context.handler.handle(
      request("/mobile/logout", {
        method: "POST",
        cookie: session.cookie,
        csrf: session.csrf,
        origin: ORIGIN,
      }),
    );
    expect(logout.status).toBe(200);
    expect(
      (
        await context.handler.handle(
          request("/mobile/ledger/maintenance", { cookie: session.cookie }),
        )
      ).status,
    ).toBe(401);
  });

  it("rejects private reads after the device is revoked", async () => {
    const context = setup();
    const session = await login(context);

    const device = context.h.store.read((tx) =>
      tx.findDevice(makeDeviceId(context.completion.device_id)),
    );
    if (device === undefined) throw new Error("missing device");
    expect(
      context.h.workbench.feishu.handleInbound(context.h.controlActor, {
        message_id: "msg-audit01-revoke",
        kind: "command",
        command: "device.revoke",
        target: {
          kind: "device",
          id: context.completion.device_id,
          expected_revision: device.revision,
        },
      }).disposition,
    ).toBe("applied");

    const response = await context.handler.handle(
      request("/mobile/pending", { cookie: session.cookie }),
    );
    expect(response.status).toBe(403);
    const body = await jsonBody(response);
    expect(body.error).toMatchObject({ code: "device_revoked" });
    expect(JSON.stringify(body)).not.toContain(BODY_CANARY);
    expect(context.h.connector.sendCount).toBe(0);
  });

  it("serves read-only course action cards through course safe links", async () => {
    const context = setup();
    const upload = insertCourseUploadPlan(context.h);
    const submission = insertCourseSubmissionPlan(context.h);
    insertCourseUploadPlan(context.h, {
      plan_id: makeUploadPlanId("upload_mobile_legacy_01"),
      safe_ref: undefined,
    });
    const session = await login(context);

    const uploadCard = await context.handler.handle(
      request(
        `/mobile/ledger/course_upload/${encodeURIComponent(COURSE_UPLOAD_REF)}/preview`,
        { cookie: session.cookie },
      ),
    );
    expect(uploadCard.status).toBe(200);
    expect((await jsonBody(uploadCard)).preview).toMatchObject({
      ledger: "course_upload",
      record_id: upload.plan_id,
      action_type: "course.upload",
      plan_state: "prepared",
      content: {
        kind: "course_upload",
        remote_course_id: COURSE_REMOTE_COURSE_ID,
        remote_assignment_id: COURSE_REMOTE_ASSIGNMENT_ID,
        files: [{ name: COURSE_FILE_CANARY }],
      },
      execution: {
        plan_state: "prepared",
        dispatch_started: false,
        verification: "pending",
        notification: "not_applicable",
      },
      external_write_attempted: false,
    });

    const submissionCard = await context.handler.handle(
      request(
        `/mobile/ledger/course_submission/${encodeURIComponent(COURSE_SUBMISSION_REF)}/preview`,
        { cookie: session.cookie },
      ),
    );
    expect(submissionCard.status).toBe(200);
    expect((await jsonBody(submissionCard)).preview).toMatchObject({
      ledger: "course_submission",
      record_id: submission.plan_id,
      action_type: "course.submit",
      plan_state: "prepared",
      content: {
        kind: "course_submission",
        mode: "first_submission",
        baseline: { workflow_state: "unsubmitted" },
      },
      execution: {
        dispatch_started: false,
        verification: "pending",
        notification: "not_applicable",
      },
      external_write_attempted: false,
    });

    const legacy = await context.handler.handle(
      request(
        "/mobile/ledger/course_upload/action_ref_mobile_legacy_01/preview",
        { cookie: session.cookie },
      ),
    );
    expect(legacy.status).toBe(409);
    expect((await jsonBody(legacy)).error).toMatchObject({
      code: "precondition_failed",
    });

    expect(context.h.connector.sendCount).toBe(0);
    expect(context.h.connector.queryCount).toBe(0);
    expect(context.h.socialConnector.reactCount).toBe(0);
    expect(context.h.socialConnector.queryCount).toBe(0);
  });

  it("returns a plan with its updated view through the authenticated route", async () => {
    const context = setup();
    const session = await login(context);
    const planId = context.prepared.view.plan.plan_id;
    const submission = request(`/mobile/plans/${planId}/return`, {
      method: "POST",
      cookie: session.cookie,
      csrf: session.csrf,
      origin: ORIGIN,
      body: {
        expected_revision: context.prepared.view.plan.revision,
        reason: "content",
      },
    });
    submission.headers.set(MOBILE_VIEW_HEADER, MOBILE_INLINE_PLAN_VIEWS.plan.view);
    const returned = await context.handler.handle(submission);
    expect(returned.status).toBe(200);
    const body = await jsonBody(returned);
    expect(body.result).toMatchObject({ state: "cancelled", dispatch_calls: 0 });
    expect(body.plan_html).toContain('id="pi-email-plan-state" class="mobile-state">已取消');
    expect(body.plan_html).not.toContain('id="pi-dispatch"');
    expect(context.h.connector.sendCount).toBe(0);
  });

  it("rejects unauthenticated, cross-origin, bad CSRF and malformed requests", async () => {
    const context = setup();
    expect(
      (await context.handler.handle(request("/mobile/pending"))).status,
    ).toBe(401);

    const noOrigin = await context.handler.handle(
      request("/mobile/login/begin", {
        method: "POST",
        body: { device_id: context.completion.device_id },
      }),
    );
    expect(noOrigin.status).toBe(403);
    expect((await jsonBody(noOrigin)).error).toMatchObject({
      code: "origin_mismatch",
    });

    const session = await login(context);
    const planId = context.prepared.view.plan.plan_id;
    const noCsrf = await context.handler.handle(
      request(`/mobile/plans/${planId}/return`, {
        method: "POST",
        cookie: session.cookie,
        origin: ORIGIN,
        body: {
          expected_revision: context.prepared.view.plan.revision,
          reason: "content",
        },
      }),
    );
    expect(noCsrf.status).toBe(403);

    const wrongType = await context.handler.handle(
      request(`/mobile/plans/${planId}/return`, {
        method: "POST",
        cookie: session.cookie,
        csrf: session.csrf,
        origin: ORIGIN,
        body: { reason: "content" },
        contentType: "text/plain",
      }),
    );
    expect(wrongType.status).toBe(400);
    expect((await jsonBody(wrongType)).error).toMatchObject({
      code: "invalid_request",
    });

    expect(
      (await context.handler.handle(request("/mobile/unknown"))).status,
    ).toBe(404);
  });

  it("rejects oversized JSON and invalid plan paths", async () => {
    const context = setup();
    const session = await login(context);
    const oversized = await context.handler.handle(
      new Request(`${ORIGIN}/mobile/plans/${context.prepared.view.plan.plan_id}/return`, {
        method: "POST",
        headers: {
          cookie: session.cookie,
          [MOBILE_CSRF_HEADER]: session.csrf,
          origin: ORIGIN,
          "content-type": "application/json",
        },
        body: JSON.stringify({ reason: "x".repeat(300_000) }),
      }),
    );
    expect(oversized.status).toBe(413);

    const badPath = await context.handler.handle(
      request("/mobile/plans/%E0%A4%A", { cookie: session.cookie }),
    );
    expect(badPath.status).toBe(404);
  });

  it("serves read-only mobile HTML home and action page", async () => {
    const context = setup();
    const session = await login(context);
    const planId = context.prepared.view.plan.plan_id;

    const home = await context.handler.handle(
      request("/mobile", { cookie: session.cookie }),
    );
    expect(home.status).toBe(200);
    expect(home.headers.get("content-type")).toContain("text/html");
    expect(home.headers.get("content-security-policy")).toContain(
      "default-src 'none'",
    );
    const homeHtml = await home.text();
    expect(homeHtml).toContain(planId);
    expect(homeHtml).toContain("待批准");
    expect(homeHtml).toContain("现在要做什么？");
    expect(homeHtml).toContain('class="mobile-group-heading"');
    expect(homeHtml).not.toContain("approve_plan_only");
    expect(homeHtml).toContain('name="pi-csrf"');
    expect(homeHtml).not.toContain(BODY_CANARY);

    const page = await context.handler.handle(
      request(`/mobile/plans/${planId}/page`, { cookie: session.cookie }),
    );
    expect(page.status).toBe(200);
    const pageHtml = await page.text();
    expect(pageHtml).toContain(BODY_CANARY);
    expect(pageHtml).toContain("批准确认当前版本。之后点「执行方案」才会发送邮件。");
    expect(pageHtml).toContain('aria-label="发送步骤"');
    expect(pageHtml).toContain(
      '<li class="mobile-stage is-complete"><span>1</span>检查内容</li>',
    );
    expect(pageHtml).toContain(
      '<li class="mobile-stage is-current" aria-current="step"><span>2</span>批准版本</li>',
    );
    expect(pageHtml).toContain(
      '<li class="mobile-stage"><span>3</span>单独发送</li>',
    );
    expect(MOBILE_WORKSPACE_STYLE).toContain("@media (max-width: 360px)");
    expect(MOBILE_WORKSPACE_STYLE).toContain("@media (prefers-contrast: more)");
    expect(MOBILE_WORKSPACE_STYLE).toContain("--accent: #6d3455");
    expect(MOBILE_WORKSPACE_STYLE).toContain("@keyframes mobile-rise-in");
    expect(MOBILE_WORKSPACE_STYLE).toContain(
      ".mobile-workspace .mobile-actions { display: grid; grid-template-columns: minmax(0,1fr); }",
    );
    expect(MOBILE_WORKSPACE_STYLE).toContain(
      ".mobile-item-link,.mobile-artifact-link,.mobile-back):active { transform: none; }",
    );
    expect(pageHtml).toContain(
      `<script src="/mobile/app.js" integrity="${MOBILE_APP_SCRIPT_SRI}" defer></script>`,
    );
    expect(pageHtml).not.toContain("<script>");
    expect(pageHtml).toContain('name="pi-plan-id"');
    expect(pageHtml).toContain('name="pi-plan-revision"');
    expect(context.h.connector.sent).toHaveLength(0);

    expect((await context.handler.handle(request("/mobile"))).status).toBe(401);
  });

  it("serves the public login page and same-origin script without secrets", async () => {
    const context = setup();
    const loginPage = await context.handler.handle(request("/mobile/login"));
    expect(loginPage.status).toBe(200);
    expect(loginPage.headers.get("content-type")).toContain("text/html");
    const loginCsp = loginPage.headers.get("content-security-policy") ?? "";
    expect(loginCsp).toContain("default-src 'none'");
    expect(loginCsp).toContain("script-src 'self'");
    expect(loginCsp).toContain("manifest-src 'self'");
    const loginHtml = await loginPage.text();
    expect(loginHtml).toContain('id="pi-device-id"');
    expect(loginHtml).toContain("连接 Pi 工作台");
    expect(loginHtml).toContain("还没有配对？");
    expect(loginHtml).toContain("自动识别这台手机");
    expect(loginHtml).toContain('name="mobile-web-app-capable" content="yes"');
    expect(loginHtml).toContain(`<link rel="manifest" href="${MOBILE_WEB_APP_MANIFEST_PATH}">`);
    expect(loginHtml).toContain(`content="${MOBILE_WEB_APP_NAME}"`);
    expect(loginHtml).toContain(
      `<script src="/mobile/app.js" integrity="${MOBILE_APP_SCRIPT_SRI}" defer></script>`,
    );
    expect(loginHtml).not.toContain(BODY_CANARY);

    const manifest = await context.handler.handle(request(MOBILE_WEB_APP_MANIFEST_PATH));
    expect(manifest.status).toBe(200);
    expect(manifest.headers.get("content-type")).toBe("application/manifest+json; charset=utf-8");
    expect(manifest.headers.get("cache-control")).toContain("no-store");
    const manifestBody = await manifest.text();
    expect(manifestBody).toBe(MOBILE_WEB_APP_MANIFEST_JSON);
    expect(JSON.parse(manifestBody)).toMatchObject({
      name: MOBILE_WEB_APP_NAME,
      start_url: "/mobile",
      scope: "/mobile/",
      display: "standalone",
      icons: [{
        src: MOBILE_WEB_APP_ICON_PATH,
        type: "image/svg+xml",
      }],
    });

    const icon = await context.handler.handle(request(MOBILE_WEB_APP_ICON_PATH));
    expect(icon.status).toBe(200);
    expect(icon.headers.get("content-type")).toBe("image/svg+xml; charset=utf-8");
    expect(await icon.text()).toBe(MOBILE_WEB_APP_ICON_SVG);

    const script = await context.handler.handle(request("/mobile/app.js"));
    expect(script.status).toBe(200);
    expect(script.headers.get("content-type")).toContain("text/javascript");
    expect(script.headers.get("cache-control")).toBe("no-cache");
    const scriptText = await script.text();
    expect(scriptText).toContain("/mobile/login/begin");
    expect(scriptText).toContain("pi-login-device-state");
    expect(scriptText).toContain("这台手机尚未获准进入");
    expect(scriptText).toContain("DELEGATION_PROGRESS_PHASES");
    expect(scriptText).toContain("step.dataset.stepState = stepState");
    expect(scriptText).toContain("/challenge");
    expect(scriptText).toContain("/approve");
    expect(scriptText).toContain("/dispatch");
    expect(scriptText).toContain("/return");
    expect(scriptText).toContain("/mobile/ledger/reconcile");
    expect(scriptText).toContain("内容或批准已变化");
    expect(scriptText).toContain("重新加载");
    expect(scriptText).not.toContain("eval(");
    expect(scriptText).not.toContain("new Function");
    expect(scriptText).not.toContain(BODY_CANARY);
  });

  it("serves the mobile script with an integrity digest and revalidating cache", async () => {
    const context = setup();
    const script = await context.handler.handle(request("/mobile/app.js"));
    expect(script.status).toBe(200);
    const body = await script.text();
    expect(body).toBe(MOBILE_APP_SCRIPT);

    // 摘要由实际返回的字节计算，而不是独立配置；改脚本必然改摘要。
    const digest = createHash("sha256").update(body, "utf8").digest("base64");
    expect(MOBILE_APP_SCRIPT_SRI).toBe(`sha256-${digest}`);
    expect(MOBILE_APP_SCRIPT_ETAG).toBe(`"${MOBILE_APP_SCRIPT_SRI}"`);
    expect(script.headers.get("etag")).toBe(MOBILE_APP_SCRIPT_ETAG);
    expect(script.headers.get("cache-control")).toBe("no-cache");
    expect(script.headers.get("x-content-type-options")).toBe("nosniff");

    const conditional = (ifNoneMatch: string): Promise<Response> =>
      context.handler.handle(
        new Request(`${ORIGIN}/mobile/app.js`, {
          headers: { "if-none-match": ifNoneMatch },
        }),
      );
    // 强/弱标签、列表与 `*` 均按 RFC 9110 弱比较命中 304，且不重发正文。
    for (const tag of [
      MOBILE_APP_SCRIPT_ETAG,
      `W/${MOBILE_APP_SCRIPT_ETAG}`,
      `"stale-tag", ${MOBILE_APP_SCRIPT_ETAG}`,
      "*",
    ]) {
      const revalidated = await conditional(tag);
      expect(revalidated.status).toBe(304);
      expect(await revalidated.text()).toBe("");
      expect(revalidated.headers.get("etag")).toBe(MOBILE_APP_SCRIPT_ETAG);
      expect(revalidated.headers.get("cache-control")).toBe("no-cache");
    }

    const stale = await conditional('"stale-tag"');
    expect(stale.status).toBe(200);
    expect(await stale.text()).toBe(MOBILE_APP_SCRIPT);
  });

  it("references only the same-origin script with the served integrity digest", async () => {
    const context = setup();
    const session = await login(context);
    const planId = context.prepared.view.plan.plan_id;
    const responses = [
      await context.handler.handle(request("/mobile/login")),
      await context.handler.handle(request("/mobile", { cookie: session.cookie })),
      await context.handler.handle(
        request(`/mobile/plans/${planId}/page`, { cookie: session.cookie }),
      ),
    ];
    const expected = `<script src="/mobile/app.js" integrity="${MOBILE_APP_SCRIPT_SRI}" defer></script>`;
    for (const response of responses) {
      expect(response.status).toBe(200);
      const html = await response.text();
      expect(html).toContain(expected);
      expect(html.match(/<script/g)).toHaveLength(1);
      expect(html).not.toContain("<script>");
      expect(html).not.toMatch(/<script[^>]+src="(?:https?:)?\/\//);
      // 页面本身仍不得进入缓存；只有公开脚本允许保存后回源校验。
      expect(response.headers.get("cache-control")).toContain("no-store");
      expect(response.headers.get("content-security-policy")).toContain(
        "script-src 'self'",
      );
    }
    expect(context.h.connector.sent).toHaveLength(0);
  });

  it("shows the current device approval without executing", async () => {
    const context = setup();
    const session = await login(context);
    const planId = context.prepared.view.plan.plan_id;
    const device = pairedDeviceActor(
      makeDeviceId(context.completion.device_id),
    );
    const challenge =
      context.h.workbench.deviceApprovals.requestApprovalChallenge(device, {
        plan_id: planId,
      });
    context.h.workbench.deviceApprovals.approveActionWithWebAuthn(device, {
      challenge_id: challenge.challenge_id,
      expected_revision: challenge.plan_revision,
      ...assertionForChallenge(context.fixture, {
        challenge: Buffer.from(challenge.challenge_digest, "hex").toString(
          "base64url",
        ),
        origin: challenge.origin,
        rpId: RP_ID,
        signCount: 2,
      }),
    });

    const page = await context.handler.handle(
      request(`/mobile/plans/${planId}/page`, { cookie: session.cookie }),
    );
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain('name="pi-approval-id"');
    expect(html).toContain("执行方案");
    expect(html).toContain("内容已批准，尚未发送");
    expect(html).toContain(
      '<li class="mobile-stage is-complete"><span>1</span>检查内容</li>',
    );
    expect(html).toContain(
      '<li class="mobile-stage is-complete"><span>2</span>批准版本</li>',
    );
    expect(html).toContain(
      '<li class="mobile-stage is-current" aria-current="step"><span>3</span>单独发送</li>',
    );
    expect(context.h.connector.sent).toHaveLength(0);
  });

  it.each([false, true])("serves social preview, challenge, approval and separate dispatch (Tailscale %s)", async (tailscale) => {
    const context = setup({ tailscale });
    connectSocialAccount(context.h);
    const socialPlan = prepareSocialPlan(context.h);
    const session = await login(context);
    const planId = socialPlan.plan_id;
    const base = `/mobile/social/plans/${encodeURIComponent(planId)}`;

    const page = await context.handler.handle(
      request(`${base}/page`, { cookie: session.cookie }),
    );
    expect(page.status).toBe(200);
    const pageHtml = await page.text();
    expect(pageHtml).toContain('data-page="social-plan"');
    expect(pageHtml).toContain(SOCIAL_OBJECT_ID);
    expect(pageHtml).toContain(socialPlan.safe_ref);
    expect(pageHtml).toContain(`name="pi-plan-path" content="${base}"`);
    expect(pageHtml).toContain('name="pi-dispatch-ready" content="0"');
    expect(pageHtml).toContain("批准只确认这版互动，不执行");
    expect(pageHtml).toContain("执行需要另一次明确请求");
    expect(pageHtml).not.toContain("<script>");
    expect(pageHtml).not.toContain(socialPlan.account_subject_ref.object_id);
    expect(context.h.socialConnector.reactCount).toBe(0);

    const detail = await context.handler.handle(
      request(base, { cookie: session.cookie }),
    );
    expect(detail.status).toBe(200);
    const detailBody = await jsonBody(detail);
    expect(detailBody.plan).toMatchObject({
      ledger: "social_react",
      plan_id: planId,
      action_type: "social.react",
      state: "prepared",
      view: {
        target: {
          object_id: SOCIAL_OBJECT_ID,
          object_version: SOCIAL_OBJECT_VERSION,
        },
        payload: { reaction: "like", desired_state: "present" },
      },
    });
    const detailText = JSON.stringify(detailBody);
    expect(detailText).not.toContain(socialPlan.account_subject_ref.object_id);
    expect(detailText).not.toContain("nonce");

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
    expect(preview.ledger).toBe("social_react");
    expect(preview.subject_kind).toBe("social_react");
    expect(preview.plan_revision).toBe(1);
    expect(preview.challenge_digest).toHaveLength(64);
    expect(JSON.stringify(challengeBody)).not.toContain(
      socialPlan.account_subject_ref.object_id,
    );

    const approve = await context.handler.handle(
      request(`${base}/approve`, {
        method: "POST",
        cookie: session.cookie,
        csrf: session.csrf,
        origin: ORIGIN,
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
    expect((await jsonBody(approve)).approval).toMatchObject({
      ledger: "social_react",
      plan_id: planId,
      revision: 2,
      approver_device_id: context.completion.device_id,
    });
    expect(context.h.socialConnector.reactCount).toBe(0);

    const approvedPage = await context.handler.handle(
      request(`${base}/page`, { cookie: session.cookie }),
    );
    const approvedHtml = await approvedPage.text();
    expect(approvedHtml).toContain('name="pi-dispatch-ready" content="1"');
    // 内嵌批准没有独立 approval_id；页面不伪造一个。
    expect(approvedHtml).not.toContain('name="pi-approval-id"');
    const approvedPlan = context.h.store.read((tx) =>
      tx.findSocialReactPlan(makePlanId(planId)),
    );
    if (approvedPlan?.approval?.nonce_ref === undefined) {
      throw new Error("missing social approval nonce");
    }
    expect(approvedHtml).not.toContain(
      approvedPlan.approval.nonce_ref.object_id,
    );

    const dispatch = await context.handler.handle(
      request(`${base}/dispatch`, {
        method: "POST",
        cookie: session.cookie,
        csrf: session.csrf,
        origin: ORIGIN,
        body: { expected_revision: 2 },
      }),
    );
    expect(dispatch.status).toBe(200);
    const dispatchBody = await jsonBody(dispatch);
    expect(dispatchBody.dispatch).toMatchObject({
      ledger: "social_react",
      plan_id: planId,
      state: "succeeded",
    });
    expect(JSON.stringify(dispatchBody)).not.toContain(SOCIAL_OBJECT_ID);
    expect(context.h.socialConnector.reactCount).toBe(1);

    // 派发成功后计划 revision 前进；旧 revision 先被 CAS 拒绝。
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
    expect((await jsonBody(staleReplay)).error).toMatchObject({
      code: "revision_conflict",
    });

    // 用当前 revision 重放时由批准绑定拒绝，连接器调用次数保持 1。
    const currentRevision = context.h.store.read(
      (tx) => tx.findSocialReactPlan(makePlanId(planId))?.revision,
    );
    if (currentRevision === undefined) {
      throw new Error("missing social plan after dispatch");
    }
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
      code: "action_already_dispatched",
    });
    expect(context.h.socialConnector.reactCount).toBe(1);
  });

  it("opens ledger-wrapped social detail and fails closed without course assembly", async () => {
    const context = setup();
    connectSocialAccount(context.h);
    const plan = prepareSocialPlan(context.h);
    context.h.store.transaction((tx) => {
      const current = tx.findSocialReactPlan(makePlanId(plan.plan_id));
      if (current === undefined) throw new Error("missing social plan");
      tx.updateSocialReactPlan(
        {
          ...current,
          revision: current.revision + 1,
          state: "unknown",
          updated_at: context.h.clock.now(),
        },
        current.revision,
      );
    });
    const session = await login(context);

    const ledger = await context.handler.handle(
      request("/mobile/ledger", { cookie: session.cookie }),
    );
    expect(ledger.status).toBe(200);
    const ledgerHtml = await ledger.text();
    expect(ledgerHtml).toContain("social_react");
    expect(ledgerHtml).toContain("查看原详情");
    expect(ledgerHtml).toContain(
      `/mobile/ledger/social_react/${encodeURIComponent(plan.safe_ref)}/page`,
    );

    const detailPage = await context.handler.handle(
      request(
        `/mobile/ledger/social_react/${encodeURIComponent(plan.safe_ref)}/page`,
        { cookie: session.cookie },
      ),
    );
    expect(detailPage.status).toBe(200);
    const detailHtml = await detailPage.text();
    expect(detailHtml).toContain('data-page="social-plan"');
    expect(detailHtml).toContain(plan.plan_id);
    expect(detailHtml).toContain(SOCIAL_OBJECT_ID);

    // 本测试的 harness 未注入课程提交接缝：路由必须失败关闭，而不是假装可用。
    const course = await context.handler.handle(
      request("/mobile/course-submission/plans/submit_plan_missing/page", {
        cookie: session.cookie,
      }),
    );
    expect(course.status).toBe(503);
    expect((await jsonBody(course)).error).toMatchObject({
      code: "connector_unavailable",
    });

    const badPath = await context.handler.handle(
      request("/mobile/social/plans/%E0%A4%A/page", {
        cookie: session.cookie,
      }),
    );
    expect(badPath.status).toBe(404);

    expect(
      (
        await context.handler.handle(
          request(`/mobile/social/plans/${encodeURIComponent(plan.plan_id)}/page`),
        )
      ).status,
    ).toBe(401);

    const noCsrf = await context.handler.handle(
      request(`/mobile/social/plans/${encodeURIComponent(plan.plan_id)}/challenge`, {
        method: "POST",
        cookie: session.cookie,
        origin: ORIGIN,
      }),
    );
    expect(noCsrf.status).toBe(403);
    expect(context.h.socialConnector.reactCount).toBe(0);
  });

  it("serves the mobile ledger page with query-only reconcile", async () => {
    const context = setup();
    const session = await login(context);
    const empty = await context.handler.handle(
      request("/mobile/ledger", { cookie: session.cookie }),
    );
    expect(empty.status).toBe(200);
    expect(await empty.text()).toContain("当前没有需要关注的记录");

    const seeded = seedUnknownEmailPlan(context.h);
    const page = await context.handler.handle(
      request("/mobile/ledger", { cookie: session.cookie }),
    );
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain("执行结果尚未确认");
    expect(html).toContain("data-reconcile");
    expect(html).toContain('data-ledger="email_action"');
    expect(html).toContain(`data-record="${seeded.plan_id}"`);
    expect(html).toContain("只查询这次操作的结果");
    expect(context.h.connector.sent).toHaveLength(0);

    expect(
      (await context.handler.handle(request("/mobile/ledger"))).status,
    ).toBe(401);
  });

  it("revises a bound draft from the phone and invalidates open challenges", async () => {
    const context = setup();
    const session = await login(context);
    const { planId, draftId } = prepareBoundPlan(context);

    const planPreview = await context.handler.handle(
      request(`/mobile/plans/${planId}`, { cookie: session.cookie }),
    );
    expect(planPreview.status).toBe(200);
    const planPreviewBody = await jsonBody(planPreview);
    expect(planPreviewBody.plan).toMatchObject({
      draft: {
        draft_id: draftId,
        plan_draft_revision: 1,
        current_revision: 1,
        state: "current",
      },
    });

    const draftPage = await context.handler.handle(
      request(`/mobile/drafts/${draftId}/page`, { cookie: session.cookie }),
    );
    expect(draftPage.status).toBe(200);
    const draftHtml = await draftPage.text();
    expect(draftHtml).toContain(BODY_CANARY);
    expect(draftHtml).toContain(`name="pi-draft-id" content="${draftId}"`);
    expect(draftHtml).toContain('name="pi-draft-revision" content="1"');
    expect(draftHtml).toContain("casey@example.test");
    expect(draftHtml).toContain("保存后草稿会成为新版本");
    expect(draftHtml).toContain("<summary>技术信息</summary>");
    expect(draftHtml.indexOf(`草稿 ${draftId}`)).toBeGreaterThan(
      draftHtml.indexOf("<summary>技术信息</summary>"),
    );

    const draftDetail = await context.handler.handle(
      request(`/mobile/drafts/${draftId}`, { cookie: session.cookie }),
    );
    expect(draftDetail.status).toBe(200);
    const draftBody = await jsonBody(draftDetail);
    expect(draftBody.draft).toMatchObject({
      draft_id: draftId,
      revision: 1,
      account_id: ACCOUNT_ID,
      visibility: "private",
      recipients: { to: ["casey@example.test"], cc: [], bcc: [] },
      subject: "HTTP 路由批准",
      body: BODY_CANARY,
      dispatch_calls: 0,
      remote_effects: "none",
    });

    const challenge = await context.handler.handle(
      request(`/mobile/plans/${planId}/challenge`, {
        method: "POST",
        cookie: session.cookie,
        csrf: session.csrf,
        origin: ORIGIN,
      }),
    );
    expect(challenge.status).toBe(200);
    const challengePreview = (await jsonBody(challenge)).preview as {
      readonly challenge_id: string;
      readonly plan_revision: number;
      readonly challenge_digest: string;
    };

    const revise = await context.handler.handle(
      request("/mobile/drafts/revise", {
        method: "POST",
        cookie: session.cookie,
        csrf: session.csrf,
        origin: ORIGIN,
        body: {
          draft_id: draftId,
          expected_revision: 1,
          subject: "HTTP 路由批准（修订）",
          body: "修订后的合成正文",
        },
      }),
    );
    expect(revise.status).toBe(200);
    const revised = (await jsonBody(revise)).result as {
      readonly revision: number;
      readonly bound_plans: number;
      readonly invalidated: {
        readonly approvals: number;
        readonly challenges: number;
      };
      readonly dispatch_calls: number;
      readonly remote_effects: string;
    };
    expect(revised).toMatchObject({
      revision: 2,
      bound_plans: 1,
      invalidated: { approvals: 0, challenges: 1 },
      dispatch_calls: 0,
      remote_effects: "none",
    });
    expect(context.h.connector.sendCount).toBe(0);

    const revisedDraft = await context.handler.handle(
      request(`/mobile/drafts/${draftId}`, { cookie: session.cookie }),
    );
    expect(revisedDraft.status).toBe(200);
    expect((await jsonBody(revisedDraft)).draft).toMatchObject({
      revision: 2,
      subject: "HTTP 路由批准（修订）",
      body: "修订后的合成正文",
      recipients: { to: ["casey@example.test"], cc: [], bcc: [] },
      visibility: "private",
      preflight: { checked_revision: 2 },
    });

    const stale = await context.handler.handle(
      request(`/mobile/plans/${planId}`, { cookie: session.cookie }),
    );
    expect(stale.status).toBe(200);
    expect((await jsonBody(stale)).plan).toMatchObject({
      draft: {
        draft_id: draftId,
        plan_draft_revision: 1,
        current_revision: 2,
        state: "stale",
      },
    });

    const stalePage = await context.handler.handle(
      request(`/mobile/plans/${planId}/page`, { cookie: session.cookie }),
    );
    expect(stalePage.status).toBe(200);
    const staleHtml = await stalePage.text();
    expect(staleHtml).toContain('name="pi-draft-state" content="stale"');
    expect(staleHtml).toContain("内容已变化");
    expect(staleHtml).toMatch(
      /<button id="pi-approve" type="button" disabled>/,
    );
    expect(staleHtml).toMatch(
      /<button id="pi-dispatch" type="button" disabled>/,
    );

    const blocked = await context.handler.handle(
      request(`/mobile/plans/${planId}/challenge`, {
        method: "POST",
        cookie: session.cookie,
        csrf: session.csrf,
        origin: ORIGIN,
      }),
    );
    expect(blocked.status).toBe(409);
    expect(await jsonBody(blocked)).toMatchObject({
      error: { code: "payload_digest_mismatch" },
    });

    const approve = await context.handler.handle(
      request(`/mobile/plans/${planId}/approve`, {
        method: "POST",
        cookie: session.cookie,
        csrf: session.csrf,
        origin: ORIGIN,
        body: {
          challenge_id: challengePreview.challenge_id,
          expected_revision: challengePreview.plan_revision,
          ...assertionForChallenge(context.fixture, {
            challenge: Buffer.from(
              challengePreview.challenge_digest,
              "hex",
            ).toString("base64url"),
            origin: ORIGIN,
            rpId: RP_ID,
            signCount: 2,
          }),
        },
      }),
    );
    expect(approve.status).toBe(409);
    expect(await jsonBody(approve)).toMatchObject({
      error: { code: "challenge_invalidated" },
    });
    expect(context.h.connector.sendCount).toBe(0);

    const challengeState = context.h.store.read((tx) =>
      tx.findApprovalChallenge(
        makeApprovalChallengeId(challengePreview.challenge_id),
      ),
    );
    expect(challengeState?.state).toBe("invalidated");
    const activity = context.h.store.read((tx) =>
      tx.listActivity(30).map((record) => record.event_code),
    );
    expect(activity).toContain("draft.bindings_invalidated");
    const logs = context.h.logLines.join("\n");
    expect(logs).toContain("draft.bindings_invalidated");
    expect(logs).not.toContain("修订后的合成正文");
    expect(logs).not.toContain("HTTP 路由批准（修订）");
  });

  it("binds an unbound draft to a confirmed commitment without creating plans", async () => {
    const context = setup();
    const session = await login(context);

    const captured = context.h.services.inbox.capturePrivate(TEST_ACTOR, {
      request_id: "capture.mobile.bind.1",
      content: "title: 手机绑定事务",
    });
    const triaged = context.h.services.inbox.triage(TEST_ACTOR, {
      inbox_item_id: captured.inbox_item_id,
      expected_revision: captured.revision,
    });
    if (triaged.candidate === undefined) {
      throw new Error("expected candidate commitment");
    }
    const confirmed = context.h.services.commitments.confirm(TEST_ACTOR, {
      commitment_id: triaged.candidate.commitment_id,
      expected_revision: triaged.candidate.revision,
    });
    const draft = context.h.actionCenter.drafts.prepare(TEST_ACTOR, {
      account_id: ACCOUNT_ID,
      to: ["casey@example.test"],
      subject: "手机绑定草稿",
      body: BODY_CANARY,
      visibility: "private",
    });

    const list = await context.handler.handle(
      request("/mobile/commitments", { cookie: session.cookie }),
    );
    expect(list.status).toBe(200);
    const candidates = (await jsonBody(list)).commitments as readonly {
      readonly commitment_id: string;
      readonly revision: number;
      readonly title: string;
    }[];
    expect(candidates).toHaveLength(1);
    expect(candidates[0]).toMatchObject({
      commitment_id: confirmed.commitment_id,
      revision: confirmed.revision,
      title: "手机绑定事务",
    });

    const page = await context.handler.handle(
      request(`/mobile/drafts/${draft.draft.draft_id}/page`, {
        cookie: session.cookie,
      }),
    );
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain('id="pi-draft-commitment"');
    expect(html).toContain('id="pi-draft-bind"');
    expect(html).toContain("手机绑定事务");
    expect(html).toContain("待办事务 · 已确认");
    expect(html).toContain("不创建方案或批准");

    const bindBody = {
      draft_id: draft.draft.draft_id,
      expected_revision: 1,
      commitment_id: confirmed.commitment_id,
      expected_commitment_revision: confirmed.revision,
    };
    const noCsrf = await context.handler.handle(
      request("/mobile/drafts/bind", {
        method: "POST",
        cookie: session.cookie,
        origin: ORIGIN,
        body: bindBody,
      }),
    );
    expect(noCsrf.status).toBe(403);

    const bind = await context.handler.handle(
      request("/mobile/drafts/bind", {
        method: "POST",
        cookie: session.cookie,
        csrf: session.csrf,
        origin: ORIGIN,
        body: bindBody,
      }),
    );
    expect(bind.status).toBe(200);
    expect((await jsonBody(bind)).result).toMatchObject({
      draft_id: draft.draft.draft_id,
      revision: 1,
      commitment: {
        commitment_id: confirmed.commitment_id,
        bound_revision: confirmed.revision,
        link_state: "current",
      },
      dispatch_calls: 0,
      remote_effects: "none",
    });

    const boundPage = await context.handler.handle(
      request(`/mobile/drafts/${draft.draft.draft_id}/page`, {
        cookie: session.cookie,
      }),
    );
    const boundHtml = await boundPage.text();
    expect(boundHtml).not.toContain('id="pi-draft-bind"');
    expect(boundHtml).toContain("手机绑定事务 · 待办事务 · 已确认");
    expect(boundHtml).toContain("绑定版本与当前事务一致");
    expect(boundHtml).toContain("绑定不是批准");

    const second = await context.handler.handle(
      request("/mobile/drafts/bind", {
        method: "POST",
        cookie: session.cookie,
        csrf: session.csrf,
        origin: ORIGIN,
        body: bindBody,
      }),
    );
    expect(second.status).toBe(409);
    expect(await jsonBody(second)).toMatchObject({
      error: { code: "precondition_failed" },
    });
    expect(context.h.connector.sendCount).toBe(0);
    expect(
      context.h.store.read((tx) => ({
        drafts: tx.countEmailDrafts(),
        plans: tx.countActionPlans(),
        approvals: tx.countApprovals(),
      })),
    ).toMatchObject({ drafts: 1, plans: 1, approvals: 0 });
    expect(context.h.logLines.join("\n")).not.toContain("手机绑定事务");
    expect(context.h.logLines.join("\n")).not.toContain(BODY_CANARY);
  });

  it.each([false, true])("invalidates an issued approval on draft revision and refuses stale dispatch (Tailscale %s)", async (tailscale) => {
    const context = setup({ tailscale });
    const session = await login(context);
    const { planId, draftId, approvalNonce } = prepareBoundPlan(context);

    const challenge = await context.handler.handle(
      request(`/mobile/plans/${planId}/challenge`, {
        method: "POST",
        cookie: session.cookie,
        csrf: session.csrf,
        origin: ORIGIN,
      }),
    );
    expect(challenge.status).toBe(200);
    const challengePreview = (await jsonBody(challenge)).preview as {
      readonly challenge_id: string;
      readonly plan_revision: number;
      readonly challenge_digest: string;
      readonly confirmation?: string;
    };
    const approve = await context.handler.handle(
      request(`/mobile/plans/${planId}/approve`, {
        method: "POST",
        cookie: session.cookie,
        csrf: session.csrf,
        origin: ORIGIN,
        body: {
          challenge_id: challengePreview.challenge_id,
          expected_revision: challengePreview.plan_revision,
          ...(tailscale ? { confirmation: challengePreview.confirmation } : assertionForChallenge(context.fixture, {
            challenge: Buffer.from(
              challengePreview.challenge_digest,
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
    const approvalId = (
      (await jsonBody(approve)).approval as { readonly approval_id: string }
    ).approval_id;
    const approvedPlan = context.h.store.read((tx) =>
      tx.findActionPlan(makePlanId(planId)),
    );
    if (approvedPlan === undefined) throw new Error("missing approved plan");

    const revise = await context.handler.handle(
      request("/mobile/drafts/revise", {
        method: "POST",
        cookie: session.cookie,
        csrf: session.csrf,
        origin: ORIGIN,
        body: {
          draft_id: draftId,
          expected_revision: 1,
          subject: "批准之后修订",
          body: "旧批准不应再能派发",
        },
      }),
    );
    expect(revise.status).toBe(200);
    expect((await jsonBody(revise)).result).toMatchObject({
      revision: 2,
      invalidated: { approvals: 1, challenges: 0 },
    });
    expect(
      context.h.store.read(
        (tx) => tx.findApprovalByPlan(makePlanId(planId))?.state,
      ),
    ).toBe("invalidated");

    const dispatch = await context.handler.handle(
      request(`/mobile/plans/${planId}/dispatch`, {
        method: "POST",
        cookie: session.cookie,
        csrf: session.csrf,
        origin: ORIGIN,
        body: {
          expected_revision: approvedPlan.revision,
          approval_id: approvalId,
        },
      }),
    );
    expect(dispatch.status).toBe(409);
    // 设备派发先看到批准已被失效；即使绕过该检查，派发前置仍会核对草稿绑定。
    expect(await jsonBody(dispatch)).toMatchObject({
      error: { code: "approval_invalidated" },
    });
    expect(context.h.connector.sendCount).toBe(0);
    let draftGateCode: string | undefined;
    try {
      await context.h.actionCenter.actions.dispatch(
        pairedDeviceActor(makeDeviceId(context.completion.device_id)),
        {
          plan_id: planId,
          expected_revision: approvedPlan.revision,
          approval_id: approvalId,
          nonce: approvalNonce,
        },
      );
    } catch (error) {
      draftGateCode = (error as AppError).code;
    }
    expect(draftGateCode).toBe("payload_digest_mismatch");
    expect(context.h.connector.sendCount).toBe(0);

    const conflicting = await context.handler.handle(
      request("/mobile/drafts/revise", {
        method: "POST",
        cookie: session.cookie,
        csrf: session.csrf,
        origin: ORIGIN,
        body: {
          draft_id: draftId,
          expected_revision: 1,
          subject: "过期修订",
          body: "不应写入",
        },
      }),
    );
    expect(conflicting.status).toBe(409);
    expect(await jsonBody(conflicting)).toMatchObject({
      error: { code: "revision_conflict" },
    });
  });

  it("rejects draft preview and revision for a non-device actor", async () => {
    const context = setup();
    const { draftId } = prepareBoundPlan(context);
    for (const call of [
      () =>
        context.h.actionCenter.drafts.getDevicePreview(TEST_ACTOR, {
          draft_id: draftId,
        }),
      () =>
        context.h.actionCenter.drafts.reviseFromDevice(TEST_ACTOR, {
          draft_id: draftId,
          expected_revision: 1,
          subject: "不应生效",
          body: "本地 actor 不能走设备修订",
        }),
    ]) {
      let caught: unknown;
      try {
        call();
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(AppError);
      expect((caught as AppError).code).toBe("forbidden");
    }
    expect(
      context.h.store.read((tx) =>
        tx.findEmailDraft(makeDraftId(draftId))?.revision,
      ),
    ).toBe(1);
  });

  it("escapes private text in the mobile action page", async () => {
    const context = setup();
    const session = await login(context);
    const prepared = context.h.actionCenter.actions.prepare(TEST_ACTOR, {
      account_id: ACCOUNT_ID,
      to: ["x@example.test"],
      subject: "<script>alert(1)</script>",
      body: "<b>bold</b>",
      visibility: "private",
      expires_in_ms: 3_600_000,
    });
    const response = await context.handler.handle(
      request(`/mobile/plans/${prepared.view.plan.plan_id}/page`, {
        cookie: session.cookie,
      }),
    );
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).toContain("&lt;b&gt;bold&lt;/b&gt;");
    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).not.toContain("<b>bold</b>");
  });
});

describe("AUDIT-58 手机写入前复核会话", () => {
  it.each([
    { condition: "有效", status: 200, code: undefined },
    { condition: "冻结", status: 403, code: "device_frozen" },
    { condition: "到期", status: 401, code: "unauthenticated" },
  ])("流式草稿请求读完时会话$condition", async ({ condition, status, code }) => {
    const context = setup();
    const session = await login(context);
    const { draftId } = prepareBoundPlan(context);
    const draftBefore = context.h.store.read((tx) =>
      tx.findEmailDraft(makeDraftId(draftId)),
    );
    if (draftBefore === undefined) throw new Error("missing draft");

    let signalRead!: (controller: ReadableStreamDefaultController<Uint8Array>) => void;
    const reading = new Promise<ReadableStreamDefaultController<Uint8Array>>(
      (resolve) => {
        signalRead = resolve;
      },
    );
    const body = new ReadableStream<Uint8Array>(
      { pull: signalRead },
      { highWaterMark: 0 },
    );
    const pending = context.handler.handle(
      new Request(`${ORIGIN}/mobile/drafts/revise`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: ORIGIN,
          cookie: session.cookie,
          [MOBILE_CSRF_HEADER]: session.csrf,
        },
        body,
        duplex: "half",
      } as RequestInit),
    );

    const controller = await reading;
    if (condition === "冻结") {
      const device = context.h.store.read((tx) =>
        tx.findDevice(context.completion.device_id),
      );
      if (device === undefined) throw new Error("missing device");
      const result = context.h.workbench.feishu.handleInbound(context.h.controlActor, {
        message_id: "msg-audit58-freeze",
        kind: "command",
        command: "device.freeze",
        target: {
          kind: "device",
          id: device.device_id,
          expected_revision: device.revision,
        },
      });
      expect(result.disposition).toBe("applied");
    } else if (condition === "到期") {
      context.h.clock.advanceMs(MOBILE_SESSION_TTL_MS);
    }
    const revision = JSON.stringify({
      draft_id: draftId,
      expected_revision: draftBefore.revision,
      subject: "更新草稿",
      body: "合成修订正文",
    });
    controller.enqueue(new TextEncoder().encode(revision));
    controller.close();

    const response = await pending;
    expect(response.status).toBe(status);
    const draftAfter = context.h.store.read((tx) =>
      tx.findEmailDraft(makeDraftId(draftId)),
    );
    if (code === undefined) {
      expect(draftAfter?.revision).toBe(draftBefore.revision + 1);
    } else {
      expect(await jsonBody(response)).toEqual({ error: { code } });
      expect(draftAfter).toEqual(draftBefore);
    }
  });
});

describe("AUDIT-05 手机 HTTP 流式读取限额", () => {
  const CHUNK = new Uint8Array(1024).fill(0x61);

  function streamedRequest(
    chunks: number,
    options: { readonly close: boolean },
  ): {
    readonly request: Request;
    readonly produced: () => number;
    readonly cancelled: () => boolean;
  } {
    let produced = 0;
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (produced >= chunks) {
          if (options.close) {
            controller.close();
          }
          return;
        }
        produced += 1;
        controller.enqueue(CHUNK);
      },
      cancel() {
        cancelled = true;
      },
    });
    return {
      request: new Request(`${ORIGIN}/mobile/login/begin`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: ORIGIN },
        body,
        duplex: "half",
      } as RequestInit),
      produced: () => produced,
      cancelled: () => cancelled,
    };
  }

  it("无 Content-Length 的分块正文超限时提前停止并取消读取", async () => {
    const context = setup();
    const streamed = streamedRequest(512, { close: true });
    expect(streamed.request.headers.get("content-length")).toBeNull();

    const response = await context.handler.handle(streamed.request);
    expect(response.status).toBe(413);
    expect((await jsonBody(response)).error).toMatchObject({
      code: "payload_too_large",
    });
    // 512 KiB 可用、256 KiB 上限：除读取器少量预取外应在远未读完时停止。
    expect(streamed.produced()).toBeLessThan(300);
    expect(streamed.cancelled()).toBe(true);
  });

  it("不结束的正文流按读取期限超时，后续正常请求不受影响", async () => {
    const context = setup({ jsonReadDeadlineMs: 50 });
    const stalled = streamedRequest(1, { close: false });

    const response = await context.handler.handle(stalled.request);
    expect(response.status).toBe(408);
    expect((await jsonBody(response)).error).toMatchObject({
      code: "deadline_exceeded",
    });
    expect(stalled.cancelled()).toBe(true);

    const normal = await context.handler.handle(
      request("/mobile/login/begin", {
        method: "POST",
        body: { device_id: context.completion.device_id },
        origin: ORIGIN,
      }),
    );
    expect(normal.status).toBe(200);
  });

});

describe("NEXT-03 待处理列表跨台账合并", () => {
  it("待处理合并邮件与 social 计划，并按台账生成详情链接", async () => {
    const context = setup();
    connectSocialAccount(context.h);
    const social = prepareSocialPlan(context.h);
    const session = await login(context);

    const pending = await context.handler.handle(
      request("/mobile/pending", { cookie: session.cookie }),
    );
    expect(pending.status).toBe(200);
    const body = await jsonBody(pending);
    const items = (
      body.pending as { items: readonly Record<string, unknown>[] }
    ).items;
    expect(items).toHaveLength(2);
    expect(items.find((item) => item.ledger === "email_action")).toMatchObject({
      action_type: "email.send",
      pending_kind: "approval",
      effect: "approve_plan_only",
    });
    expect(items.find((item) => item.ledger === "social_react")).toMatchObject({
      plan_id: social.plan_id,
      action_type: "social.react",
      pending_kind: "approval",
      effect: "approve_plan_only",
      expires_at: social.expires_at,
    });
    // 邮件正文与 social 目标对象 id 都不进入待处理 JSON。
    expect(JSON.stringify(body)).not.toContain(BODY_CANARY);
    expect(JSON.stringify(body)).not.toContain(SOCIAL_OBJECT_ID);

    const home = await context.handler.handle(
      request("/mobile", { cookie: session.cookie }),
    );
    expect(home.status).toBe(200);
    const html = await home.text();
    expect(html).toContain(
      `/mobile/plans/${encodeURIComponent(context.prepared.view.plan.plan_id)}/page`,
    );
    expect(html).toContain(
      `/mobile/social/plans/${encodeURIComponent(social.plan_id)}/page`,
    );
    expect(html).not.toContain(BODY_CANARY);
    expect(html).not.toContain(SOCIAL_OBJECT_ID);
    expect(context.h.connector.sendCount).toBe(0);
    expect(context.h.socialConnector.reactCount).toBe(0);
  });
});
