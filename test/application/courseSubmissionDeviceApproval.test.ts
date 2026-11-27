/**
 * NEXT-03 切片2：课程提交台账的设备批准接缝。
 *
 * 复用已配对设备、用户验证与一次性挑战：挑战绑定 `course_submission`
 * 台账、计划 revision、账户主体、计划摘要、nonce、期限与来源。逐动作证明
 * 漂移后零派发，且不从邮件设备批准推导课程已经支持。
 *
 * 本切片只覆盖提交计划：课程上传的设备批准仍需宿主提供本地文件路径，
 * Canvas 也只声明 `course.read`，故不在本批开放。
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
import { DeviceApprovalService } from "../../src/application/deviceApprovalService.js";
import { KeyedLock } from "../../src/application/keyedLock.js";
import { pairedDeviceActor } from "../../src/application/support.js";
import { Es256WebAuthnVerifier } from "../../src/adapters/webauthn/webAuthnVerifier.js";
import type { AccountConnection } from "../../src/contracts/action.js";
import type { CourseUploadDispatch } from "../../src/contracts/course.js";
import type {
  CourseSubmissionDeviceApprovalPreview,
  DevicePairingCompletion,
  SyntheticPasskeyAssertionInput,
} from "../../src/contracts/device.js";
import { AppError } from "../../src/contracts/errors.js";
import {
  makeApprovalChallengeId,
  makeSubmissionPlanId,
} from "../../src/contracts/ids.js";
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
import { makeObjectRef } from "../support/factories.js";
import {
  assertionForChallenge,
  createKeyFixture,
  registrationResponse,
} from "../support/webAuthnTestKit.js";

const ACCOUNT_ID = "canvas-device-account";
const EMAIL_ACCOUNT_ID = "synthetic_email_device";
const COURSE_ID = "1001";
const ASSIGNMENT_ID = "7";

const MANIFEST = {
  connector_id: "fake-course",
  service: "course",
  display_name: "合成课程平台",
  auth_kind: "personal_access_token",
  capabilities: ["course.read", "course.submit"],
  allowed_hosts: ["courses.example.test"],
  receipt_query: false,
};

class FakeCourseConnector implements CourseReadConnector {
  readonly connector_id = "fake-course";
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
 * 组合根在真实装配时把课程计划/派发服务收敛成 `courseSubmission` 接缝；
 * 测试直接装配同一形状，避免把连接器、注册表或锁暴露给设备批准服务。
 */
function setup(withWebAuthn = false) {
  const h = createHarness(
    withWebAuthn ? { webauthnVerifier: new Es256WebAuthnVerifier() } : {},
  );
  harnesses.push(h);
  const registry = new ConnectorRegistry([{ ...MANIFEST }]);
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
    approveInTransaction: (tx, binding) => plans.approveInTransaction(tx, binding),
    dispatch: (actor, input) => dispatch.dispatch(actor, input),
  };
  const deviceApprovals = new DeviceApprovalService({
    deps: h.deps,
    actions: h.actionCenter.actions,
    authenticator: h.authenticator,
    ...(withWebAuthn
      ? { webauthnVerifier: new Es256WebAuthnVerifier() }
      : {}),
    courseSubmission,
  });
  return {
    h,
    registry,
    accounts,
    connector,
    plans,
    submitConnector,
    dispatch,
    deviceApprovals,
  };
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

async function preparedPlan(h: Harness, plans: CourseSubmissionPlanService) {
  const upload = insertUpload(h);
  return plans.prepare(TEST_ACTOR, {
    account_id: ACCOUNT_ID,
    remote_course_id: COURSE_ID,
    remote_assignment_id: ASSIGNMENT_ID,
    upload_dispatch_ids: [upload.dispatch_id],
  });
}

function unlock(h: Harness): void {
  h.workbench.workbench.openSession(h.actor, { code: TEST_UNLOCK_CODE });
}

function pairDevice(
  h: Harness,
  nodeId = "node-course-alpha",
): DevicePairingCompletion {
  unlock(h);
  const ticket = h.workbench.workbench.beginDevicePairing(h.actor, {
    label: "合成手机",
  });
  return h.workbench.workbench.completeDevicePairing(h.actor, {
    pairing_id: ticket.pairing_id,
    code: ticket.pairing_code,
    node_id: nodeId,
  });
}

function assertionFor(
  h: Harness,
  completion: DevicePairingCompletion,
  challengeDigest: string,
  options: {
    readonly assertion_id?: string | undefined;
  } = {},
): SyntheticPasskeyAssertionInput {
  const credential = h.authenticator.registerDevice(
    completion.device_id,
    completion.node_id,
    h.clock.now(),
  );
  return h.authenticator.signAssertion(credential, challengeDigest, options);
}

function approveInput(
  preview: CourseSubmissionDeviceApprovalPreview,
  assertion: SyntheticPasskeyAssertionInput,
  expectedRevision = preview.plan_revision,
) {
  return {
    challenge_id: preview.challenge_id,
    expected_revision: expectedRevision,
    ...assertion,
  };
}

function challengeState(h: Harness, challengeId: string) {
  return h.store.read((tx) =>
    tx.findApprovalChallenge(makeApprovalChallengeId(challengeId)),
  );
}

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

async function expectAsyncCode(
  action: () => Promise<unknown>,
  code: string,
): Promise<AppError> {
  try {
    await action();
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    const appError = error as AppError;
    expect(appError.code).toBe(code);
    return appError;
  }
  throw new Error(`expected ${code}`);
}

function submissionDispatchCount(h: Harness): number {
  return h.deps.store.read((tx) => tx.countCourseSubmissionDispatches());
}

function currentPlan(h: Harness, planId: string) {
  const plan = h.store.read((tx) =>
    tx.findCourseSubmissionPlan(makeSubmissionPlanId(planId)),
  );
  if (plan === undefined) {
    throw new Error("missing course submission plan");
  }
  return plan;
}

function mutateAccount(
  h: Harness,
  mutate: (account: AccountConnection) => AccountConnection,
): void {
  h.store.transaction((tx) => {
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

describe("NEXT-03 course submission 设备批准：挑战绑定与独立派发", () => {
  it("挑战绑定课程提交台账与计划摘要；批准后设备独立派发只调用连接器一次", async () => {
    const { h, plans, connector, submitConnector, deviceApprovals } = setup();
    const plan = await preparedPlan(h, plans);
    const completion = pairDevice(h);
    const device = pairedDeviceActor(completion.device_id);

    const preview =
      deviceApprovals.requestCourseSubmissionApprovalChallenge(device, {
        plan_id: plan.plan_id,
      });
    expect(preview.subject_kind).toBe("course_submission");
    expect(preview.plan_revision).toBe(1);
    expect(preview.challenge_digest).toHaveLength(64);
    expect(preview.effect).toBe("approve_plan_only");
    expect(preview.dispatch_requires_separate_request).toBe(true);
    expect(preview.view).toMatchObject({
      plan_id: plan.plan_id,
      revision: 1,
      mode: "first_submission",
      account_id: ACCOUNT_ID,
      remote_course_id: COURSE_ID,
      remote_assignment_id: ASSIGNMENT_ID,
      plan_digest: plan.plan_digest,
    });
    // 手机预览只含文件名、字节数与摘要，不含本地路径或远端上传 URL。
    expect(preview.view.files[0]).toEqual(plan.files[0]?.file);
    expect(preview.view.files[0]).not.toHaveProperty("path");
    expect(challengeState(h, preview.challenge_id)?.subject_kind).toBe(
      "course_submission",
    );

    // 刷新/重复点按复用同一挑战，不换掉刚看到的签名目标。
    const repeated =
      deviceApprovals.requestCourseSubmissionApprovalChallenge(device, {
        plan_id: plan.plan_id,
      });
    expect(repeated.challenge_id).toBe(preview.challenge_id);
    expect(repeated.challenge_digest).toBe(preview.challenge_digest);

    const assertion = assertionFor(h, completion, preview.challenge_digest);
    const approved = deviceApprovals.approveCourseSubmissionPlan(
      device,
      approveInput(preview, assertion),
    );
    expect(approved.plan_id).toBe(plan.plan_id);
    expect(approved.revision).toBe(2);
    expect(approved.approver_device_id).toBe(completion.device_id);
    expect(challengeState(h, preview.challenge_id)?.state).toBe("consumed");

    const stored = currentPlan(h, plan.plan_id);
    expect(stored.state).toBe("approved");
    expect(stored.approval?.approver).toMatchObject({
      surface: "paired_device",
      device_id: completion.device_id,
    });
    expect(stored.approval?.nonce_ref).toBeDefined();
    expect(submitConnector.calls).toEqual([]);
    expect(submissionDispatchCount(h)).toBe(0);

    submitConnector.onCall = () => {
      connector.submission = SUBMITTED;
    };
    const outcome =
      await deviceApprovals.dispatchApprovedCourseSubmissionPlan(device, {
        plan_id: plan.plan_id,
        expected_revision: stored.revision,
      });
    expect(outcome.state).toBe("succeeded");
    expect(outcome.remote_submission_id).toBe("sub-42");
    expect(submitConnector.calls).toHaveLength(1);
    expect(submissionDispatchCount(h)).toBe(1);
  });

  it("挑战签发后本机批准：设备批准与派发都以 revision_conflict 零调用失败", async () => {
    const { h, plans, submitConnector, deviceApprovals } = setup();
    const plan = await preparedPlan(h, plans);
    const completion = pairDevice(h);
    const device = pairedDeviceActor(completion.device_id);

    const preview =
      deviceApprovals.requestCourseSubmissionApprovalChallenge(device, {
        plan_id: plan.plan_id,
      });
    const assertion = assertionFor(h, completion, preview.challenge_digest);

    // 本机先批准，计划 revision 从 1 漂移到 2。
    const locallyApproved = await plans.approve(TEST_ACTOR, {
      plan_id: plan.plan_id,
      expected_revision: 1,
    });
    expect(locallyApproved.revision).toBe(2);

    expectCode(
      () =>
        deviceApprovals.approveCourseSubmissionPlan(
          device,
          approveInput(preview, assertion),
        ),
      "revision_conflict",
    );
    await expectAsyncCode(
      () =>
        deviceApprovals.dispatchApprovedCourseSubmissionPlan(device, {
          plan_id: plan.plan_id,
          expected_revision: 1,
        }),
      "revision_conflict",
    );
    expect(submitConnector.calls).toEqual([]);
    expect(submissionDispatchCount(h)).toBe(0);
    expect(currentPlan(h, plan.plan_id).state).toBe("approved");
  });

  it("载荷摘要漂移：挑战绑定失效，批准零调用", async () => {
    const { h, plans, submitConnector, deviceApprovals } = setup();
    const plan = await preparedPlan(h, plans);
    const completion = pairDevice(h);
    const device = pairedDeviceActor(completion.device_id);

    const preview =
      deviceApprovals.requestCourseSubmissionApprovalChallenge(device, {
        plan_id: plan.plan_id,
      });
    const assertion = assertionFor(h, completion, preview.challenge_digest);

    // 模拟挑战签发后计划内容被替换但 revision 未变：摘要与作业快照同时漂移。
    h.store.transaction((tx) => {
      const current = tx.findCourseSubmissionPlan(
        makeSubmissionPlanId(plan.plan_id),
      );
      if (current === undefined) {
        throw new Error("missing course submission plan");
      }
      tx.updateCourseSubmissionPlan(
        {
          ...current,
          assignment: { ...current.assignment, name: "Changed Assignment" },
          plan_digest: "f".repeat(64),
          updated_at: h.clock.now(),
        },
        current.revision,
      );
    });

    expectCode(
      () =>
        deviceApprovals.approveCourseSubmissionPlan(
          device,
          approveInput(preview, assertion),
        ),
      "challenge_invalidated",
    );
    expect(submitConnector.calls).toEqual([]);
    expect(submissionDispatchCount(h)).toBe(0);
    expect(currentPlan(h, plan.plan_id).state).toBe("prepared");
  });

  it("账户主体漂移：课程挑战绑定失效，批准零调用", async () => {
    const { h, plans, submitConnector, deviceApprovals } = setup();
    const plan = await preparedPlan(h, plans);
    const completion = pairDevice(h);
    const device = pairedDeviceActor(completion.device_id);

    const preview =
      deviceApprovals.requestCourseSubmissionApprovalChallenge(device, {
        plan_id: plan.plan_id,
      });
    const assertion = assertionFor(h, completion, preview.challenge_digest);

    mutateAccount(h, (account) => ({
      ...account,
      subject_ref: makeObjectRef("account_subject", "other-subject-object"),
    }));

    expectCode(
      () =>
        deviceApprovals.approveCourseSubmissionPlan(
          device,
          approveInput(preview, assertion),
        ),
      "challenge_invalidated",
    );
    expect(submitConnector.calls).toEqual([]);
    expect(submissionDispatchCount(h)).toBe(0);
    expect(currentPlan(h, plan.plan_id).state).toBe("prepared");
  });

  it("同意版本漂移：设备批准后派发以 consent_missing 零调用失败", async () => {
    const { h, plans, submitConnector, deviceApprovals } = setup();
    const plan = await preparedPlan(h, plans);
    const completion = pairDevice(h);
    const device = pairedDeviceActor(completion.device_id);

    const preview =
      deviceApprovals.requestCourseSubmissionApprovalChallenge(device, {
        plan_id: plan.plan_id,
      });
    const approved = deviceApprovals.approveCourseSubmissionPlan(
      device,
      approveInput(
        preview,
        assertionFor(h, completion, preview.challenge_digest),
      ),
    );
    expect(approved.revision).toBe(2);

    mutateAccount(h, (account) => ({
      ...account,
      consent_version: account.consent_version + 1,
    }));

    await expectAsyncCode(
      () =>
        deviceApprovals.dispatchApprovedCourseSubmissionPlan(device, {
          plan_id: plan.plan_id,
          expected_revision: approved.revision,
        }),
      "consent_missing",
    );
    expect(submitConnector.calls).toEqual([]);
    expect(submissionDispatchCount(h)).toBe(0);
  });

  it("挑战重放：同一 assertion 第二次批准被拒绝，派发仍是一次", async () => {
    const { h, plans, submitConnector, deviceApprovals } = setup();
    const plan = await preparedPlan(h, plans);
    const completion = pairDevice(h);
    const device = pairedDeviceActor(completion.device_id);

    const preview =
      deviceApprovals.requestCourseSubmissionApprovalChallenge(device, {
        plan_id: plan.plan_id,
      });
    const input = approveInput(
      preview,
      assertionFor(h, completion, preview.challenge_digest, {
        assertion_id: "assertion-course-0001",
      }),
    );
    const approved = deviceApprovals.approveCourseSubmissionPlan(device, input);
    expect(approved.revision).toBe(2);

    expectCode(
      () => deviceApprovals.approveCourseSubmissionPlan(device, input),
      "assertion_replayed",
    );
    expect(submitConnector.calls).toEqual([]);
    expect(submissionDispatchCount(h)).toBe(0);
  });

  it("其他设备：不能使用为另一设备签发的挑战", async () => {
    const { h, plans, submitConnector, deviceApprovals } = setup();
    const plan = await preparedPlan(h, plans);
    const first = pairDevice(h, "node-course-alpha");
    const second = pairDevice(h, "node-course-beta");
    const firstDevice = pairedDeviceActor(first.device_id);
    const secondDevice = pairedDeviceActor(second.device_id);

    const preview =
      deviceApprovals.requestCourseSubmissionApprovalChallenge(firstDevice, {
        plan_id: plan.plan_id,
      });
    const assertion = assertionFor(h, first, preview.challenge_digest);

    expectCode(
      () =>
        deviceApprovals.approveCourseSubmissionPlan(
          secondDevice,
          approveInput(preview, assertion),
        ),
      "actor_mismatch",
    );
    // 合法设备仍可使用自己的挑战；证明失败来自 actor 而非挑战本身。
    const approved = deviceApprovals.approveCourseSubmissionPlan(
      firstDevice,
      approveInput(preview, assertion),
    );
    expect(approved.approver_device_id).toBe(first.device_id);
    expect(submitConnector.calls).toEqual([]);
  });

  it("已由本机批准的计划：设备签名挑战不能冒领批准", async () => {
    const { h, plans, submitConnector, deviceApprovals } = setup();
    const plan = await preparedPlan(h, plans);
    const locallyApproved = await plans.approve(TEST_ACTOR, {
      plan_id: plan.plan_id,
      expected_revision: plan.revision,
    });
    expect(locallyApproved.revision).toBe(2);
    const completion = pairDevice(h);
    const device = pairedDeviceActor(completion.device_id);

    // 已批准计划允许签发挑战（供手机查看/重新批准），但幂等短路径返回
    // 原批准记录；设备不能把本机批准改写成自己的批准。
    const preview =
      deviceApprovals.requestCourseSubmissionApprovalChallenge(device, {
        plan_id: plan.plan_id,
      });
    const assertion = assertionFor(h, completion, preview.challenge_digest);
    expectCode(
      () =>
        deviceApprovals.approveCourseSubmissionPlan(
          device,
          approveInput(preview, assertion),
        ),
      "actor_mismatch",
    );
    expect(currentPlan(h, plan.plan_id).approval?.approver?.surface).toBe(
      "local_workbench",
    );
    expect(submitConnector.calls).toEqual([]);
    expect(submissionDispatchCount(h)).toBe(0);
  });

  it("台账隔离：邮件设备挑战不能用于课程提交批准", () => {
    const { h, deviceApprovals } = setup();
    h.actionCenter.accounts.connectSynthetic(TEST_ACTOR, {
      account_id: EMAIL_ACCOUNT_ID,
      subject: "email-device@example.test",
      connector_id: "fake-email",
    });
    const emailPlan = h.actionCenter.actions.prepare(TEST_ACTOR, {
      account_id: EMAIL_ACCOUNT_ID,
      to: ["casey@example.test"],
      subject: "CANARY-NEXT03-EMAIL-SUBJECT",
      body: "CANARY-NEXT03-EMAIL-BODY",
      visibility: "private",
      attachments: [],
      expires_in_ms: 3_600_000,
    });
    const completion = pairDevice(h);
    const device = pairedDeviceActor(completion.device_id);

    const emailPreview = deviceApprovals.requestApprovalChallenge(device, {
      plan_id: emailPlan.view.plan.plan_id,
    });
    expect(challengeState(h, emailPreview.challenge_id)?.subject_kind).toBe(
      "email_action",
    );
    const assertion = assertionFor(h, completion, emailPreview.challenge_digest);

    expectCode(
      () =>
        deviceApprovals.approveCourseSubmissionPlan(device, {
          challenge_id: emailPreview.challenge_id,
          expected_revision: emailPreview.plan_revision,
          ...assertion,
        }),
      "challenge_invalidated",
    );
  });
});

describe("NEXT-03 course submission 设备批准：真实 WebAuthn 断言", () => {
  it("WebAuthn 批准课程提交计划后设备派发一次，并推进签名计数", async () => {
    const { h, plans, connector, submitConnector, deviceApprovals } =
      setup(true);
    const plan = await preparedPlan(h, plans);
    const completion = pairDevice(h);
    const device = pairedDeviceActor(completion.device_id);
    const fixture = createKeyFixture();

    const ticket = h.workbench.workbench.beginWebAuthnRegistration(TEST_ACTOR, {
      device_id: completion.device_id,
    });
    h.workbench.workbench.completeWebAuthnRegistration(TEST_ACTOR, {
      challenge_id: ticket.challenge_id,
      ...registrationResponse(fixture, {
        challenge: ticket.challenge,
        origin: ticket.origin,
        rpId: ticket.rp_id,
      }),
    });

    const preview =
      deviceApprovals.requestCourseSubmissionApprovalChallenge(device, {
        plan_id: plan.plan_id,
      });
    const assertion = assertionForChallenge(fixture, {
      challenge: Buffer.from(preview.challenge_digest, "hex").toString(
        "base64url",
      ),
      origin: preview.origin,
      rpId: "workbench.pi.local",
      signCount: 1,
    });
    const approved = deviceApprovals.approveCourseSubmissionPlanWithWebAuthn(
      device,
      {
        challenge_id: preview.challenge_id,
        expected_revision: preview.plan_revision,
        ...assertion,
      },
    );
    expect(approved.revision).toBe(2);
    expect(approved.approver_device_id).toBe(completion.device_id);

    submitConnector.onCall = () => {
      connector.submission = SUBMITTED;
    };
    const outcome = await deviceApprovals.dispatchApprovedCourseSubmissionPlan(
      device,
      {
        plan_id: plan.plan_id,
        expected_revision: approved.revision,
      },
    );
    expect(outcome.state).toBe("succeeded");
    expect(submitConnector.calls).toHaveLength(1);
    expect(currentPlan(h, plan.plan_id).state).toBe("approved");
  });
});

describe("NEXT-03 课程提交待处理列表合并", () => {
  it("合并课程提交计划；批准后显示独立派发，派发完成后不再出现", async () => {
    const { h, plans, connector, submitConnector, deviceApprovals } = setup();
    const plan = await preparedPlan(h, plans);
    const completion = pairDevice(h);
    const device = pairedDeviceActor(completion.device_id);

    const pending = deviceApprovals.listPending(device);
    expect(pending.items).toHaveLength(1);
    expect(pending.items[0]).toMatchObject({
      ledger: "course_submission",
      plan_id: plan.plan_id,
      action_type: "course.submit",
      revision: plan.revision,
      state: "prepared",
      pending_kind: "approval",
      effect: "approve_plan_only",
      needs_attention: false,
    });
    // 课程计划没有独立期限；尚未批准时不伪造一个到期时间。
    expect(pending.items[0]?.expires_at).toBeUndefined();
    const projection = JSON.stringify(pending);
    expect(projection).not.toContain(plan.assignment.name);
    expect(projection).not.toContain(plan.plan_digest);
    expect(projection).not.toContain(plan.files[0]?.file.name ?? "");

    const preview =
      deviceApprovals.requestCourseSubmissionApprovalChallenge(device, {
        plan_id: plan.plan_id,
      });
    const approved = deviceApprovals.approveCourseSubmissionPlan(
      device,
      approveInput(
        preview,
        assertionFor(h, completion, preview.challenge_digest),
      ),
    );
    expect(approved.revision).toBe(2);

    const dispatchPending = deviceApprovals.listPending(device).items[0];
    expect(dispatchPending).toMatchObject({
      ledger: "course_submission",
      pending_kind: "dispatch",
      effect: "dispatch_separately",
      needs_attention: false,
    });
    // 批准后才有期限；此处的到期时间来自内嵌批准而不是计划。
    expect(dispatchPending?.expires_at).toBeDefined();
    expect(submitConnector.calls).toEqual([]);
    expect(submissionDispatchCount(h)).toBe(0);

    const observer = pairDevice(h, "node-course-observer");
    expect(
      deviceApprovals.listPending(
        pairedDeviceActor(observer.device_id),
      ).items[0],
    ).toMatchObject({
      pending_kind: "dispatch",
      effect: "none",
      needs_attention: true,
    });

    submitConnector.onCall = () => {
      connector.submission = SUBMITTED;
    };
    const outcome = await deviceApprovals.dispatchApprovedCourseSubmissionPlan(
      device,
      {
        plan_id: plan.plan_id,
        expected_revision: approved.revision,
      },
    );
    expect(outcome.state).toBe("succeeded");
    expect(submitConnector.calls).toHaveLength(1);
    expect(deviceApprovals.listPending(device).items).toHaveLength(0);
  });
});
