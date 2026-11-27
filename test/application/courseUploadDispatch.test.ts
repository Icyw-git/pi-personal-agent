/**
 * 课程上传派发 L0：能力门、批准绑定、文件字节复核、意图先写与结果结算。
 *
 * 所有用例使用合成账户、合成连接器与内存文件源，不访问网络；fake 上传连接器
 * 只在被调用时记录请求，不产生真实远端对象。
 */

import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { FakeAuthStrategy } from "../../src/adapters/fake/fakeAuthStrategy.js";
import { Es256WebAuthnVerifier } from "../../src/adapters/webauthn/webAuthnVerifier.js";
import { AccountAuthService } from "../../src/application/accountAuthService.js";
import { CourseUploadDeviceService, MOBILE_COURSE_UPLOAD_PATH } from "../../src/application/courseUploadDeviceService.js";
import { createMobileHttpHandler, createMobileServices } from "../../src/application/services.js";
import type { TailscalePeer } from "../../src/application/tailscaleDeviceCredential.js";
import { TailscaleMobileAccess } from "../../src/application/tailscaleMobileAccess.js";
import { MOBILE_CSRF_HEADER } from "../../src/contracts/mobileHttp.js";
import { assertionForChallenge, createKeyFixture, registrationResponse } from "../support/webAuthnTestKit.js";
import { CourseUploadDispatchService } from "../../src/application/courseUploadDispatchService.js";
import { createDispatchAuthGate } from "../../src/application/dispatchAuthGate.js";
import type { DispatchReadiness } from "../../src/application/dispatchReadiness.js";
import { createLedgerDispatchReadiness } from "../../src/application/dispatchReadiness.js";
import { CourseUploadPlanService } from "../../src/application/courseUploadPlanService.js";
import { CourseFilePreflightService } from "../../src/application/courseFilePreflightService.js";
import { CourseReadService } from "../../src/application/courseReadService.js";
import { ConnectorAccountService } from "../../src/application/connectorAccountService.js";
import { ConnectorRegistry } from "../../src/application/connectorRegistry.js";
import { KeyedLock } from "../../src/application/keyedLock.js";
import { pairedDeviceActor } from "../../src/application/support.js";
import type { CourseFileSnapshot } from "../../src/contracts/course.js";
import { AppError } from "../../src/contracts/errors.js";
import {
  makeCourseUploadDispatchId,
  makeUploadPlanId,
} from "../../src/contracts/ids.js";
import type {
  CourseUploadConnector,
  CourseUploadOutcome,
  CourseUploadRequest,
} from "../../src/ports/courseUploadConnector.js";
import type {
  CourseFilePayloadSource,
  LocalFileSource,
} from "../../src/ports/localFileSource.js";
import type {
  AssignmentDetail,
  CourseReadConnector,
} from "../../src/ports/courseReadConnector.js";
import {
  createHarness,
  TEST_ACTOR,
  TEST_UNLOCK_CODE,
  type Harness,
} from "../support/harness.js";
import { makeObjectRef } from "../support/factories.js";
import { EMBEDDED_APPROVAL_POLICY_VERSION } from "../../src/contracts/action.js";
import type { AccountConnection } from "../../src/contracts/action.js";
import type { LocalWorkbenchActor } from "../../src/contracts/common.js";
import { NodeLocalFileSource } from "../../src/infrastructure/files/nodeLocalFileSource.js";

const ORIGIN = "https://upload.example.test";
const RP_ID = "upload.example.test";
const ACCOUNT_ID = "canvas-test-account";
const REPORT_PATH = "/synthetic/report.pdf";
const NOTES_PATH = "/synthetic/notes.txt";
const REPORT_BYTES = "synthetic-pdf-bytes";
const NOTES_BYTES = "synthetic notes";

const MANIFEST = {
  connector_id: "fake-course",
  service: "course",
  display_name: "合成课程平台",
  auth_kind: "personal_access_token",
  capabilities: ["course.read", "course.upload"],
  allowed_hosts: ["courses.example.test"],
  receipt_query: false,
};

interface FileEntry {
  readonly snapshot: CourseFileSnapshot;
  readonly content: Uint8Array;
}

class FakeFiles implements LocalFileSource, CourseFilePayloadSource {
  readonly snapshotCalls: string[] = [];
  readonly readCalls: string[] = [];
  readonly entries = new Map<string, FileEntry>();
  failRead = false;

  snapshot(path: string): CourseFileSnapshot {
    this.snapshotCalls.push(path);
    const entry = this.entries.get(path);
    if (entry === undefined) {
      throw new AppError("precondition_failed", "文件不可读");
    }
    return entry.snapshot;
  }

  read(path: string, expected: CourseFileSnapshot): Uint8Array {
    this.readCalls.push(path);
    if (this.failRead) {
      throw new AppError("precondition_failed", "文件内容与批准计划不一致");
    }
    const entry = this.entries.get(path);
    if (entry === undefined) {
      throw new AppError("precondition_failed", "文件不可读");
    }
    if (
      entry.snapshot.name !== expected.name ||
      entry.snapshot.byte_length !== expected.byte_length ||
      entry.snapshot.digest_sha256 !== expected.digest_sha256
    ) {
      throw new AppError("precondition_failed", "文件内容与批准计划不一致");
    }
    return entry.content;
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

type OutcomeProducer =
  | CourseUploadOutcome
  | (() => Promise<CourseUploadOutcome>);

class FakeUploadConnector implements CourseUploadConnector {
  readonly connector_id = "fake-course";
  readonly calls: CourseUploadRequest[] = [];
  outcome: OutcomeProducer = {
    kind: "succeeded",
    remote_file_id: "file-900",
  };
  onUpload: ((request: CourseUploadRequest) => void) | undefined;

  async upload(request: CourseUploadRequest): Promise<CourseUploadOutcome> {
    this.calls.push(request);
    this.onUpload?.(request);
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

function fileEntry(name: string, content: string): FileEntry {
  return {
    snapshot: {
      name,
      byte_length: Buffer.byteLength(content),
      digest_sha256: createHash("sha256").update(content).digest("hex"),
    },
    content: new TextEncoder().encode(content),
  };
}

function prepareInput() {
  return {
    account_id: ACCOUNT_ID,
    remote_course_id: "1001",
    remote_assignment_id: "7",
    files: [{ path: REPORT_PATH }, { path: NOTES_PATH }],
  };
}

function setup(
  options: {
    readonly capabilities?: readonly string[];
    readonly approvalTtlMs?: number;
    /** 传入 true 时装配真实统一复核器（需要本 harness 的 deps）。 */
    readonly realReadiness?: boolean;
    readonly webauthnVerifier?: Es256WebAuthnVerifier;
    readonly readiness?: DispatchReadiness;
  } = {},
) {
  const h = createHarness(options.webauthnVerifier === undefined ? {} : {
    webauthnVerifier: options.webauthnVerifier, webauthnOrigin: ORIGIN, webauthnRpId: RP_ID,
  });
  harnesses.push(h);
  const registry = new ConnectorRegistry([
    {
      ...MANIFEST,
      capabilities: options.capabilities ?? [...MANIFEST.capabilities],
    },
  ]);
  const accounts = new ConnectorAccountService(h.deps, registry);
  accounts.connect(TEST_ACTOR, {
    account_id: ACCOUNT_ID,
    connector_id: "fake-course",
    subject: "synthetic-user",
  });

  const files = new FakeFiles();
  files.entries.set(REPORT_PATH, fileEntry("report.pdf", REPORT_BYTES));
  files.entries.set(NOTES_PATH, fileEntry("notes.txt", NOTES_BYTES));

  const connector = new FakeCourseConnector();
  const courseRead = new CourseReadService({ deps: h.deps, connector });
  const preflight = new CourseFilePreflightService({
    deps: h.deps,
    files,
  });
  const plans = new CourseUploadPlanService({
    deps: h.deps,
    preflight,
    courseRead,
    ...(options.approvalTtlMs === undefined
      ? {}
      : { approvalTtlMs: options.approvalTtlMs }),
  });
  const upload = new FakeUploadConnector();
  const dispatch = new CourseUploadDispatchService({
    deps: h.deps,
    registry,
    connector: upload,
    courseRead,
    preflight,
    payloads: files,
    lock: new KeyedLock(),
    ...(options.readiness === undefined ? {} : { dispatchReadiness: options.readiness }),
    ...(options.realReadiness === true
      ? { dispatchReadiness: createLedgerDispatchReadiness(h.deps, "course_upload") }
      : {}),
  });
  return { h, registry, accounts, files, connector, courseRead, plans, upload, dispatch };
}

async function approvedPlan(
  service: CourseUploadPlanService,
): Promise<Awaited<ReturnType<CourseUploadPlanService["prepare"]>>> {
  const plan = await service.prepare(TEST_ACTOR, prepareInput());
  return service.approve(TEST_ACTOR, {
    plan_id: plan.plan_id,
    expected_revision: plan.revision,
    files: prepareInput().files,
  });
}

function dispatchInput(
  plan: { readonly plan_id: string; readonly revision: number },
  fileIndex = 0,
  path = REPORT_PATH,
) {
  return {
    plan_id: plan.plan_id,
    expected_revision: plan.revision,
    file_index: fileIndex,
    file: { path },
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

function dispatchCount(h: Harness): number {
  return h.deps.store.read((tx) => tx.countCourseUploadDispatches());
}

it("NEXT-08：单文件上传需要当前主体的有效写会话，恢复后只上传一次", async () => {
  const { h, registry, connector, courseRead, upload } = setup();
  const contents = "SYNTHETIC-NEXT08-APPROVED-COURSE-FILE";
  const path = join(h.root, "approved-course-upload.txt");
  writeFileSync(path, contents, { flag: "wx" });
  const files = new NodeLocalFileSource();
  const preflight = new CourseFilePreflightService({ deps: h.deps, files });
  const plans = new CourseUploadPlanService({ deps: h.deps, courseRead, preflight });

  const sessionTtlMs = 10_000;
  const subject = connector.subject;
  const strategy = new FakeAuthStrategy({
    strategy_id: "upload-write-auth-test",
    auth_kind: "personal_access_token",
    // 进程内策略只投影写门所需的传输类型，不发起网络请求。
    transport: "network",
    subject,
    session_ttl_ms: sessionTtlMs,
    capabilities: ["begin", "complete", "verify_subject", "refresh", "revoke"],
    token_prefix: "upload-auth-canary",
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
  const dispatch = new CourseUploadDispatchService({
    deps: h.deps,
    registry,
    connector: upload,
    courseRead,
    preflight,
    payloads: files,
    lock: new KeyedLock(),
    dispatchReadiness: createLedgerDispatchReadiness(h.deps, "course_upload", { authGate: gate }),
  });
  const completeAuth = (purpose: "read" | "write") => {
    const { session_id, challenge_id } = auth.begin(TEST_ACTOR, {
      account_id: ACCOUNT_ID, strategy_id: strategy.descriptor.strategy_id, purpose,
    });
    expect(auth.complete(TEST_ACTOR, { session_id, challenge_id }).state).toBe("pending_verification");
    return { session_id };
  };

  const selectedFiles = [{ path }];
  const prepared = await plans.prepare(TEST_ACTOR, { ...prepareInput(), files: selectedFiles });
  const planId = makeUploadPlanId(prepared.plan_id);
  const readPlan = () => h.store.read((tx) => tx.findCourseUploadPlan(planId));
  const approved = await plans.approve(TEST_ACTOR, {
    plan_id: planId, expected_revision: prepared.revision, files: selectedFiles,
  });
  const submit = () => dispatch.dispatch(TEST_ACTOR, dispatchInput(approved, 0, path));
  const expectBlocked = async () => {
    await expect(submit()).rejects.toMatchObject({ code: "reauth_required" });
    expect(readPlan()).toEqual(approved);
    expect(dispatchCount(h)).toBe(0);
    expect(upload.calls).toHaveLength(0);
  };

  const read = completeAuth("read");
  expect(auth.verifySubject(TEST_ACTOR, read).state).toBe("ready");
  expect(gate.check(ACCOUNT_ID).blockers).toContain("write_session_missing");
  await expectBlocked();

  const write = completeAuth("write");
  expect(auth.verifySubject(TEST_ACTOR, write)).toMatchObject({ state: "ready", subject_state: "verified" });
  h.clock.advanceMs(sessionTtlMs);
  expect(gate.check(ACCOUNT_ID).blockers).toContain("token_expired");
  await expectBlocked();

  strategy.rotateSubject("synthetic-other-upload-user");
  expect(auth.refresh(TEST_ACTOR, write)).toMatchObject({ state: "reauth_required", subject_state: "changed" });
  await expectBlocked();

  strategy.rotateSubject(subject);
  const revoked = completeAuth("write");
  expect(auth.verifySubject(TEST_ACTOR, revoked).state).toBe("ready");
  expect(auth.revoke(TEST_ACTOR, revoked).state).toBe("revoked");
  await expectBlocked();

  const restored = completeAuth("write");
  await expectBlocked();
  expect(auth.verifySubject(TEST_ACTOR, restored)).toMatchObject({ state: "ready", subject_state: "verified" });
  expect(gate.check(ACCOUNT_ID)).toEqual({ authorized: true, blockers: [] });

  let intentAtUpload: string | undefined;
  let consumedAtUpload: string | undefined;
  upload.onUpload = () => {
    intentAtUpload = h.store.read((tx) => tx.findCourseUploadDispatchByPlanFile(planId, 0)?.state);
    consumedAtUpload = readPlan()?.approval?.consumed_at;
  };
  const result = await submit();
  expect(result).toMatchObject({ state: "succeeded", file_index: 0, remote_file_id: "file-900" });
  expect(intentAtUpload).toBe("intent_recorded");
  expect(consumedAtUpload).toBeDefined();
  await expect(submit()).rejects.toMatchObject({ code: "action_already_dispatched" });
  expect(dispatchCount(h)).toBe(1);
  expect(upload.calls).toHaveLength(1);
  expect(upload.calls[0]?.file).toEqual(approved.files[0]);
  expect(Buffer.from(upload.calls[0]?.content ?? new Uint8Array())).toEqual(Buffer.from(contents, "utf8"));
  expect(JSON.stringify(upload.calls)).not.toContain("upload-auth-canary");
  const logs = h.logLines.join("\n");
  for (const value of [path, contents, "upload-auth-canary"]) expect(logs).not.toContain(value);
});

describe("course upload dispatch", () => {
  it("persists the intent before calling and settles the remote file id", async () => {
    const { h, plans, files, upload, dispatch } = setup();
    const plan = await approvedPlan(plans);

    let stateDuringCall: string | undefined;
    upload.onUpload = () => {
      const row = h.deps.store.read((tx) =>
        tx.findCourseUploadDispatchByPlanFile(
          makeUploadPlanId(plan.plan_id),
          0,
        ),
      );
      stateDuringCall = row?.state;
    };

    const result = await dispatch.dispatch(
      TEST_ACTOR,
      dispatchInput(plan, 0),
    );

    expect(stateDuringCall).toBe("intent_recorded");
    expect(result.state).toBe("succeeded");
    expect(result.remote_file_id).toBe("file-900");
    expect(result.revision).toBe(2);
    expect(result.settled_at).toBe(h.clock.now());
    expect(result.file).toEqual(plan.files[0]);
    expect(upload.calls).toHaveLength(1);
    expect(upload.calls[0]?.allowed_hosts).toEqual([
      "courses.example.test",
    ]);
    const sentContent = upload.calls[0]?.content;
    expect(sentContent).toBeDefined();
    expect(
      Buffer.from(sentContent ?? new Uint8Array()).toString("utf8"),
    ).toBe(REPORT_BYTES);
    expect(files.readCalls).toEqual([REPORT_PATH]);

    const stored = h.deps.store.read((tx) =>
      tx.findCourseUploadDispatch(
        makeCourseUploadDispatchId(result.dispatch_id),
      ),
    );
    expect(stored?.state).toBe("succeeded");
    expect(stored?.remote_file_id).toBe("file-900");

    const logs = h.logLines.join("\n");
    expect(logs).not.toContain("report.pdf");
    expect(logs).not.toContain("/synthetic");
    expect(logs).not.toContain(plan.plan_digest);
    expect(logs).not.toContain(REPORT_BYTES);
  });

  it("统一复核允许重新批准后派发第二个文件，拒绝重复派发首文件", async () => {
    const { h, plans, dispatch, upload } = setup({ realReadiness: true });
    const plan = await approvedPlan(plans);
    const first = await dispatch.dispatch(TEST_ACTOR, dispatchInput(plan));
    expect(first.state).toBe("succeeded");

    const current = h.store.read((tx) =>
      tx.findCourseUploadPlan(makeUploadPlanId(plan.plan_id)),
    );
    if (current === undefined) throw new Error("missing upload plan");
    const approved = await plans.approve(TEST_ACTOR, {
      plan_id: current.plan_id,
      expected_revision: current.revision,
      files: prepareInput().files,
    });
    await expectCode(
      () => dispatch.dispatch(TEST_ACTOR, dispatchInput(approved)),
      "action_already_dispatched",
    );
    expect(upload.calls).toHaveLength(1);
    const second = await dispatch.dispatch(
      TEST_ACTOR,
      dispatchInput(approved, 1, NOTES_PATH),
    );
    expect(second.state).toBe("succeeded");
    expect(second.file).toEqual(approved.files[1]);
    expect(upload.calls).toHaveLength(2);
  });

  it("refuses local file drift before any network call or dispatch row", async () => {
    const { h, plans, files, upload, dispatch } = setup();
    const plan = await approvedPlan(plans);
    files.entries.set(
      REPORT_PATH,
      fileEntry("report.pdf", "changed-synthetic-pdf-bytes"),
    );

    await expectCode(
      () => dispatch.dispatch(TEST_ACTOR, dispatchInput(plan, 0)),
      "precondition_failed",
    );

    expect(upload.calls).toEqual([]);
    expect(files.readCalls).toEqual([]);
    expect(dispatchCount(h)).toBe(0);
  });

  it("refuses assignment drift before reading bytes or writing a dispatch row", async () => {
    const { h, plans, files, connector, upload, dispatch } = setup();
    const plan = await approvedPlan(plans);
    connector.detail = {
      ...connector.detail,
      updated_at: "2026-11-03T00:00:00Z",
    };

    await expectCode(
      () => dispatch.dispatch(TEST_ACTOR, dispatchInput(plan, 0)),
      "precondition_failed",
    );

    expect(upload.calls).toEqual([]);
    expect(files.readCalls).toEqual([]);
    expect(dispatchCount(h)).toBe(0);
  });

  it("refuses an expired local approval before preflight or network", async () => {
    const { h, plans, files, upload, dispatch } = setup({
      approvalTtlMs: 1_000,
    });
    const plan = await approvedPlan(plans);
    files.snapshotCalls.length = 0;
    files.readCalls.length = 0;
    h.clock.advanceMs(1_001);

    await expectCode(
      () => dispatch.dispatch(TEST_ACTOR, dispatchInput(plan, 0)),
      "approval_expired",
    );

    expect(files.snapshotCalls).toEqual([]);
    expect(upload.calls).toEqual([]);
    expect(dispatchCount(h)).toBe(0);
  });

  it("refuses a plan that is not approved", async () => {
    const { h, plans, files, upload, dispatch } = setup();
    const plan = await plans.prepare(TEST_ACTOR, prepareInput());
    files.snapshotCalls.length = 0;

    await expectCode(
      () => dispatch.dispatch(TEST_ACTOR, dispatchInput(plan, 0)),
      "precondition_failed",
    );

    expect(files.snapshotCalls).toEqual([]);
    expect(upload.calls).toEqual([]);
    expect(dispatchCount(h)).toBe(0);
  });

  it("never dispatches the same plan file twice", async () => {
    const { h, plans, upload, dispatch } = setup();
    const plan = await approvedPlan(plans);

    await dispatch.dispatch(TEST_ACTOR, dispatchInput(plan, 0));
    await expectCode(
      () => dispatch.dispatch(TEST_ACTOR, dispatchInput(plan, 0)),
      "action_already_dispatched",
    );

    expect(upload.calls).toHaveLength(1);
    expect(dispatchCount(h)).toBe(1);
  });

  it("records unknown on connector timeout without retrying", async () => {
    const { h, plans, upload, dispatch } = setup();
    const plan = await approvedPlan(plans);
    upload.outcome = {
      kind: "unknown",
      error_code: "deadline_exceeded",
    };

    const result = await dispatch.dispatch(
      TEST_ACTOR,
      dispatchInput(plan, 0),
    );

    expect(result.state).toBe("unknown");
    expect(result.error_code).toBe("deadline_exceeded");
    expect(result.remote_file_id).toBeUndefined();
    await expectCode(
      () => dispatch.dispatch(TEST_ACTOR, dispatchInput(plan, 0)),
      "action_already_dispatched",
    );
    expect(upload.calls).toHaveLength(1);
    expect(dispatchCount(h)).toBe(1);
  });

  it("treats a thrown connector error as unknown, not failed", async () => {
    const { plans, upload, dispatch } = setup();
    const plan = await approvedPlan(plans);
    upload.outcome = async () => {
      throw new Error("socket closed after request");
    };

    const result = await dispatch.dispatch(
      TEST_ACTOR,
      dispatchInput(plan, 0),
    );

    expect(result.state).toBe("unknown");
    expect(result.error_code).toBe("interrupted_needs_review");
  });

  it("settles an explicit pre-send rejection as failed", async () => {
    const { plans, upload, dispatch } = setup();
    const plan = await approvedPlan(plans);
    upload.outcome = { kind: "failed", error_code: "forbidden" };

    const result = await dispatch.dispatch(
      TEST_ACTOR,
      dispatchInput(plan, 0),
    );

    expect(result.state).toBe("failed");
    expect(result.error_code).toBe("forbidden");
  });

  it("treats an invalid remote file id as unknown", async () => {
    const { plans, upload, dispatch } = setup();
    const plan = await approvedPlan(plans);
    upload.outcome = { kind: "succeeded", remote_file_id: "\u0000bad" };

    const result = await dispatch.dispatch(
      TEST_ACTOR,
      dispatchInput(plan, 0),
    );

    expect(result.state).toBe("unknown");
    expect(result.error_code).toBe("connector_response_invalid");
    expect(result.remote_file_id).toBeUndefined();
  });

  it("fails closed before the vault or network when capability is missing", async () => {
    const { h, plans, files, upload, dispatch } = setup({
      capabilities: ["course.read"],
    });
    const plan = await approvedPlan(plans);
    files.snapshotCalls.length = 0;
    files.readCalls.length = 0;

    await expectCode(
      () => dispatch.dispatch(TEST_ACTOR, dispatchInput(plan, 0)),
      "forbidden",
    );

    expect(files.snapshotCalls).toEqual([]);
    expect(files.readCalls).toEqual([]);
    expect(upload.calls).toEqual([]);
    expect(dispatchCount(h)).toBe(0);
  });

  it("enforces revision, file index and plan existence", async () => {
    const { h, plans, upload, dispatch } = setup();
    const plan = await approvedPlan(plans);

    await expectCode(
      () =>
        dispatch.dispatch(TEST_ACTOR, {
          ...dispatchInput(plan, 0),
          expected_revision: 1,
        }),
      "revision_conflict",
    );
    await expectCode(
      () => dispatch.dispatch(TEST_ACTOR, dispatchInput(plan, 9)),
      "precondition_failed",
    );
    await expectCode(
      () =>
        dispatch.dispatch(TEST_ACTOR, {
          ...dispatchInput(plan, 0),
          plan_id: "upload_missing0001",
        }),
      "precondition_failed",
    );

    expect(upload.calls).toEqual([]);
    expect(dispatchCount(h)).toBe(0);
  });

  it("refuses a tampered plan snapshot before contact", async () => {
    const { h, plans, upload, dispatch } = setup();
    const plan = await approvedPlan(plans);
    const stored = h.deps.store.read((tx) =>
      tx.findCourseUploadPlan(makeUploadPlanId(plan.plan_id)),
    );
    if (stored === undefined) {
      throw new Error("plan missing");
    }
    const tamperedFiles = stored.files.map((file, index) =>
      index === 0
        ? { ...file, digest_sha256: "f".repeat(64) }
        : file,
    );
    h.deps.store.transaction((tx) => {
      tx.updateCourseUploadPlan(
        { ...stored, files: tamperedFiles },
        stored.revision,
      );
    });

    await expectCode(
      () => dispatch.dispatch(TEST_ACTOR, dispatchInput(plan, 0)),
      "precondition_failed",
    );
    expect(upload.calls).toEqual([]);
    expect(dispatchCount(h)).toBe(0);
  });

  it("refuses paused accounts and subject mismatch with zero dispatch rows", async () => {
    const paused = setup();
    const pausedPlan = await approvedPlan(paused.plans);
    paused.accounts.pause(TEST_ACTOR, {
      account_id: ACCOUNT_ID,
      expected_revision: 1,
    });
    await expectCode(
      () => paused.dispatch.dispatch(TEST_ACTOR, dispatchInput(pausedPlan, 0)),
      "account_paused",
    );
    expect(paused.upload.calls).toEqual([]);
    expect(dispatchCount(paused.h)).toBe(0);

    const mismatched = setup();
    const mismatchedPlan = await approvedPlan(mismatched.plans);
    mismatched.connector.subject = "another-user";
    await expectCode(
      () =>
        mismatched.dispatch.dispatch(
          TEST_ACTOR,
          dispatchInput(mismatchedPlan, 0),
        ),
      "account_subject_mismatch",
    );
    expect(mismatched.upload.calls).toEqual([]);
    expect(dispatchCount(mismatched.h)).toBe(0);
  });

  it("refuses a byte read that no longer matches the approved snapshot", async () => {
    const { h, plans, files, upload, dispatch } = setup();
    const plan = await approvedPlan(plans);
    files.failRead = true;

    await expectCode(
      () => dispatch.dispatch(TEST_ACTOR, dispatchInput(plan, 0)),
      "precondition_failed",
    );
    expect(upload.calls).toEqual([]);
    expect(dispatchCount(h)).toBe(0);
  });

  it("survives restart with the settled dispatch record", async () => {
    const { h, plans, dispatch } = setup();
    const plan = await approvedPlan(plans);
    const result = await dispatch.dispatch(
      TEST_ACTOR,
      dispatchInput(plan, 0),
    );

    h.reopen();

    const stored = h.deps.store.read((tx) =>
      tx.findCourseUploadDispatchByPlanFile(
        makeUploadPlanId(plan.plan_id),
        0,
      ),
    );
    expect(stored?.dispatch_id).toBe(result.dispatch_id);
    expect(stored?.state).toBe("succeeded");
    expect(h.deps.store.read((tx) => tx.listCourseUploadDispatches())).toHaveLength(
      1,
    );
  });
});

describe("E1-d-26 课程上传：批准在意图写入时消费", () => {
  it("派发后计划批准带 consumed_at，批准修订不变且重启仍可读", async () => {
    const { h, plans, dispatch } = setup();
    const plan = await approvedPlan(plans);
    const approval = plan.approval;
    if (approval === undefined) {
      throw new Error("missing approved plan");
    }

    await dispatch.dispatch(TEST_ACTOR, dispatchInput(plan, 0));

    const stored = h.deps.store.read((tx) =>
      tx.findCourseUploadPlan(makeUploadPlanId(plan.plan_id)),
    );
    expect(stored?.approval?.consumed_at).toBe(h.clock.now());
    expect(stored?.approval?.plan_revision).toBe(approval.plan_revision);
    expect(stored?.approval?.plan_digest).toBe(approval.plan_digest);
    expect(stored?.approval?.snapshot_digest).toBe(approval.snapshot_digest);
    expect(stored?.approval?.expires_at).toBe(approval.expires_at);

    h.reopen();
    const reopened = h.deps.store.read((tx) =>
      tx.findCourseUploadPlan(makeUploadPlanId(plan.plan_id)),
    );
    expect(reopened?.approval?.consumed_at).toBe(h.clock.now());
  });

  it("已消费批准的计划在意图写入前被拒绝，连接器 0 次且无派发行", async () => {
    const { h, plans, upload, dispatch } = setup();
    const plan = await approvedPlan(plans);
    const approval = plan.approval;
    if (approval === undefined) {
      throw new Error("missing approved plan");
    }
    h.deps.store.transaction((tx) => {
      tx.updateCourseUploadPlan(
        {
          ...plan,
          approval: { ...approval, consumed_at: h.clock.now() },
        },
        plan.revision,
      );
    });

    await expectCode(
      () => dispatch.dispatch(TEST_ACTOR, dispatchInput(plan, 0)),
      "approval_consumed",
    );
    expect(upload.calls).toEqual([]);
    expect(dispatchCount(h)).toBe(0);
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

describe("E1-d-27 课程上传：批准绑定 actor、账户主体与同意版本", () => {
  it("批准记录绑定批准人、当前账户主体、同意版本与自身期限", async () => {
    const { h, plans } = setup();
    const plan = await approvedPlan(plans);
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
    const ttl = Date.parse(approval.expires_at) - Date.parse(h.clock.now());
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(15 * 60 * 1000);
  });

  it("其他 actor 派发被拒绝，连接器 0 次且无派发行", async () => {
    const { h, plans, upload, dispatch } = setup();
    const plan = await approvedPlan(plans);

    await expectCode(
      () => dispatch.dispatch(OTHER_ACTOR, dispatchInput(plan, 0)),
      "actor_mismatch",
    );
    expect(upload.calls).toEqual([]);
    expect(dispatchCount(h)).toBe(0);
  });

  it("账户主体漂移后拒绝派发，连接器 0 次且无派发行", async () => {
    const { h, plans, upload, dispatch } = setup();
    const plan = await approvedPlan(plans);
    mutateAccount(h, (account) => ({
      ...account,
      subject_ref: makeObjectRef("account_subject", "other-subject-object"),
    }));

    await expectCode(
      () => dispatch.dispatch(TEST_ACTOR, dispatchInput(plan, 0)),
      "account_subject_mismatch",
    );
    expect(upload.calls).toEqual([]);
    expect(dispatchCount(h)).toBe(0);
  });

  it("账户同意版本漂移后拒绝派发，连接器 0 次且无派发行", async () => {
    const { h, plans, upload, dispatch } = setup();
    const plan = await approvedPlan(plans);
    mutateAccount(h, (account) => ({
      ...account,
      consent_version: account.consent_version + 1,
    }));

    await expectCode(
      () => dispatch.dispatch(TEST_ACTOR, dispatchInput(plan, 0)),
      "consent_missing",
    );
    expect(upload.calls).toEqual([]);
    expect(dispatchCount(h)).toBe(0);
  });

  it("批准自身期限已到时拒绝派发，计划仍为 approved", async () => {
    const { h, plans, upload, dispatch } = setup();
    const plan = await approvedPlan(plans);
    const approval = plan.approval;
    if (approval === undefined) {
      throw new Error("missing approved plan");
    }
    h.deps.store.transaction((tx) => {
      tx.updateCourseUploadPlan(
        {
          ...plan,
          approval: { ...approval, expires_at: h.clock.now() },
        },
        plan.revision,
      );
    });

    await expectCode(
      () => dispatch.dispatch(TEST_ACTOR, dispatchInput(plan, 0)),
      "approval_expired",
    );
    const stored = h.deps.store.read((tx) =>
      tx.findCourseUploadPlan(makeUploadPlanId(plan.plan_id)),
    );
    expect(stored?.state).toBe("approved");
    expect(upload.calls).toEqual([]);
    expect(dispatchCount(h)).toBe(0);
  });

  it("旧格式批准拒绝派发，重新批准后仅在原记录上更新并可成功派发", async () => {
    const { h, plans, upload, dispatch } = setup();
    const plan = await approvedPlan(plans);
    const approval = plan.approval;
    if (approval === undefined) {
      throw new Error("missing approved plan");
    }
    // 旧行只有 local_user 标记与摘要，没有批准人/账户主体/同意版本。
    h.deps.store.transaction((tx) => {
      tx.updateCourseUploadPlan(
        {
          ...plan,
          approval: {
            approved_by: "local_user",
            approved_at: approval.approved_at,
            expires_at: approval.expires_at,
            plan_revision: approval.plan_revision,
            plan_digest: approval.plan_digest,
            snapshot_digest: approval.snapshot_digest,
          },
        },
        plan.revision,
      );
    });

    await expectCode(
      () => dispatch.dispatch(TEST_ACTOR, dispatchInput(plan, 0)),
      "stale_approval",
    );
    expect(upload.calls).toEqual([]);
    expect(dispatchCount(h)).toBe(0);

    const reapproved = await plans.approve(TEST_ACTOR, {
      plan_id: plan.plan_id,
      expected_revision: plan.revision,
      files: prepareInput().files,
    });
    expect(reapproved.revision).toBe(plan.revision + 1);
    expect(reapproved.state).toBe("approved");
    expect(reapproved.approval?.approver?.actor_id).toBe(TEST_ACTOR.actor_id);

    const result = await dispatch.dispatch(
      TEST_ACTOR,
      dispatchInput(reapproved, 0),
    );
    expect(result.state).toBe("succeeded");
    expect(upload.calls).toHaveLength(1);
    expect(dispatchCount(h)).toBe(1);
  });
});

describe("E1-d-29 上传批准策略版本", () => {
  it("批准签发时绑定当前策略版本", async () => {
    const { plans } = setup();
    const plan = await approvedPlan(plans);
    expect(plan.approval?.policy_version).toBe(
      EMBEDDED_APPROVAL_POLICY_VERSION,
    );
  });

  it("策略版本漂移拒绝派发；重新批准后只上传一次", async () => {
    const { h, plans, upload, dispatch } = setup();
    const plan = await approvedPlan(plans);
    const approval = plan.approval;
    if (approval === undefined) {
      throw new Error("missing approved plan");
    }
    h.deps.store.transaction((tx) => {
      tx.updateCourseUploadPlan(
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
      () => dispatch.dispatch(TEST_ACTOR, dispatchInput(plan, 0)),
      "approval_invalidated",
    );
    expect(error.message).toContain("安全策略");
    expect(upload.calls).toEqual([]);
    expect(dispatchCount(h)).toBe(0);

    const reapproved = await plans.approve(TEST_ACTOR, {
      plan_id: plan.plan_id,
      expected_revision: plan.revision,
      files: prepareInput().files,
    });
    expect(reapproved.revision).toBe(plan.revision + 1);
    expect(reapproved.approval?.policy_version).toBe(
      EMBEDDED_APPROVAL_POLICY_VERSION,
    );

    const result = await dispatch.dispatch(
      TEST_ACTOR,
      dispatchInput(reapproved, 0),
    );
    expect(result.state).toBe("succeeded");
    expect(upload.calls).toHaveLength(1);
    expect(dispatchCount(h)).toBe(1);
  });

  it("缺少策略版本的旧批准以 stale_approval 拒绝，重新批准补齐后可上传", async () => {
    const { h, plans, upload, dispatch } = setup();
    const plan = await approvedPlan(plans);
    const approval = plan.approval;
    if (approval === undefined) {
      throw new Error("missing approved plan");
    }
    const { policy_version: _omitted, ...unversioned } = approval;
    h.deps.store.transaction((tx) => {
      tx.updateCourseUploadPlan(
        { ...plan, approval: unversioned },
        plan.revision,
      );
    });

    const error = await expectCode(
      () => dispatch.dispatch(TEST_ACTOR, dispatchInput(plan, 0)),
      "stale_approval",
    );
    expect(error.message).toContain("策略版本");
    expect(upload.calls).toEqual([]);
    expect(dispatchCount(h)).toBe(0);

    const reapproved = await plans.approve(TEST_ACTOR, {
      plan_id: plan.plan_id,
      expected_revision: plan.revision,
      files: prepareInput().files,
    });
    expect(reapproved.approval?.policy_version).toBe(
      EMBEDDED_APPROVAL_POLICY_VERSION,
    );

    const result = await dispatch.dispatch(
      TEST_ACTOR,
      dispatchInput(reapproved, 0),
    );
    expect(result.state).toBe("succeeded");
    expect(upload.calls).toHaveLength(1);
    expect(dispatchCount(h)).toBe(1);
  });
});

describe("E1-d-28 上传批准 nonce", () => {
  it("nonce 对象缺失时零远端调用，重新批准签发新 nonce 后可上传一次", async () => {
    const { h, plans, upload, dispatch } = setup();
    const plan = await approvedPlan(plans);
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
      () => dispatch.dispatch(TEST_ACTOR, dispatchInput(plan, 0)),
      "stale_approval",
    );
    expect(upload.calls).toHaveLength(0);
    expect(dispatchCount(h)).toBe(0);

    const reapproved = await plans.approve(TEST_ACTOR, {
      plan_id: plan.plan_id,
      expected_revision: plan.revision,
      files: prepareInput().files,
    });
    expect(reapproved.revision).toBe(plan.revision + 1);
    expect(reapproved.approval?.nonce_ref?.object_id).not.toBe(
      nonce.object_id,
    );

    const result = await dispatch.dispatch(
      TEST_ACTOR,
      dispatchInput(reapproved, 0),
    );
    expect(result.state).toBe("succeeded");
    expect(upload.calls).toHaveLength(1);
    expect(dispatchCount(h)).toBe(1);
  });
});

interface RemoteReadGate {
  readonly entered: Promise<void>;
  readonly release: () => void;
}

/** 在远端作业复核处暂停，供测试在意图事务之前修改台账。 */
function gateRemoteRead(connector: FakeCourseConnector): RemoteReadGate {
  let release!: () => void;
  let entered!: () => void;
  const enteredPromise = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const original = connector.readAssignment.bind(connector);
  connector.readAssignment = async (request) => {
    entered();
    await gate;
    return original(request);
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

describe("AUDIT-02 上传派发：意图事务内复查账户与批准", () => {
  it("远端复核期间暂停账户：零上传、无派发行、批准未消费", async () => {
    const { h, accounts, plans, connector, upload, dispatch } = setup();
    const plan = await approvedPlan(plans);
    const gate = gateRemoteRead(connector);

    const pending = settle(
      dispatch.dispatch(TEST_ACTOR, dispatchInput(plan, 0)),
    );
    await gate.entered;
    const account = readAccount(h);
    accounts.pause(TEST_ACTOR, {
      account_id: ACCOUNT_ID,
      expected_revision: account.revision,
    });
    gate.release();

    expectRejectionCode(await pending, "account_paused");
    expect(upload.calls).toEqual([]);
    expect(dispatchCount(h)).toBe(0);
    const stored = h.deps.store.read((tx) =>
      tx.findCourseUploadPlan(makeUploadPlanId(plan.plan_id)),
    );
    expect(stored?.approval?.consumed_at).toBeUndefined();
  });

  it("远端复核期间撤销账户：零上传、无派发行、批准未消费", async () => {
    const { h, accounts, plans, connector, upload, dispatch } = setup();
    const plan = await approvedPlan(plans);
    const gate = gateRemoteRead(connector);

    const pending = settle(
      dispatch.dispatch(TEST_ACTOR, dispatchInput(plan, 0)),
    );
    await gate.entered;
    const account = readAccount(h);
    accounts.revoke(TEST_ACTOR, {
      account_id: ACCOUNT_ID,
      expected_revision: account.revision,
    });
    gate.release();

    expectRejectionCode(await pending, "account_revoked");
    expect(upload.calls).toEqual([]);
    expect(dispatchCount(h)).toBe(0);
    const stored = h.deps.store.read((tx) =>
      tx.findCourseUploadPlan(makeUploadPlanId(plan.plan_id)),
    );
    expect(stored?.approval?.consumed_at).toBeUndefined();
  });

  it("远端复核期间主体改绑或 nonce 删除：失败关闭且零写入", async () => {
    const drifted = setup();
    const driftedPlan = await approvedPlan(drifted.plans);
    const driftGate = gateRemoteRead(drifted.connector);
    const driftPending = settle(
      drifted.dispatch.dispatch(TEST_ACTOR, dispatchInput(driftedPlan, 0)),
    );
    await driftGate.entered;
    mutateAccount(drifted.h, (account) => ({
      ...account,
      subject_ref: makeObjectRef("account_subject", "other-subject-object"),
    }));
    driftGate.release();

    expectRejectionCode(await driftPending, "account_subject_mismatch");
    expect(drifted.upload.calls).toEqual([]);
    expect(dispatchCount(drifted.h)).toBe(0);

    const nonceLoss = setup();
    const noncePlan = await approvedPlan(nonceLoss.plans);
    const nonce = noncePlan.approval?.nonce_ref;
    if (nonce === undefined) {
      throw new Error("missing nonce");
    }
    const nonceGate = gateRemoteRead(nonceLoss.connector);
    const noncePending = settle(
      nonceLoss.dispatch.dispatch(TEST_ACTOR, dispatchInput(noncePlan, 0)),
    );
    await nonceGate.entered;
    expect(nonceLoss.h.deps.store.transaction((tx) => tx.deleteObject(nonce))).toBe(
      "deleted",
    );
    nonceGate.release();

    expectRejectionCode(await noncePending, "stale_approval");
    expect(nonceLoss.upload.calls).toEqual([]);
    expect(dispatchCount(nonceLoss.h)).toBe(0);
    const stored = nonceLoss.h.deps.store.read((tx) =>
      tx.findCourseUploadPlan(makeUploadPlanId(noncePlan.plan_id)),
    );
    expect(stored?.approval?.consumed_at).toBeUndefined();
  });

  it("远端复核期间计划被丢弃：以 revision_conflict 拒绝且零写入", async () => {
    const { h, plans, connector, upload, dispatch } = setup();
    const plan = await approvedPlan(plans);
    const gate = gateRemoteRead(connector);

    const pending = settle(
      dispatch.dispatch(TEST_ACTOR, dispatchInput(plan, 0)),
    );
    await gate.entered;
    plans.discard(TEST_ACTOR, {
      plan_id: plan.plan_id,
      expected_revision: plan.revision,
    });
    gate.release();

    expectRejectionCode(await pending, "revision_conflict");
    expect(upload.calls).toEqual([]);
    expect(dispatchCount(h)).toBe(0);
  });

  it("NEXT-02 统一复核失败时零上传、无派发行、批准未消费", async () => {
    const seen: { readonly planId: string; readonly digest: string }[] = [];
    const { h, plans, upload, dispatch } = setup({
      readiness: {
        assertReady(_actor, planId, digest) {
          seen.push({ planId, digest });
          throw new AppError("precondition_failed", "统一前置检查未通过");
        },
      },
    });
    const plan = await approvedPlan(plans);

    await expect(
      dispatch.dispatch(TEST_ACTOR, dispatchInput(plan)),
    ).rejects.toMatchObject({ code: "precondition_failed" });
    expect(seen).toEqual([
      { planId: plan.plan_id, digest: plan.plan_digest },
    ]);
    expect(upload.calls).toEqual([]);
    expect(dispatchCount(h)).toBe(0);
    const stored = h.deps.store.read((tx) =>
      tx.findCourseUploadPlan(makeUploadPlanId(plan.plan_id)),
    );
    expect(stored?.approval?.consumed_at).toBeUndefined();
  });
});

async function mobileUploadFixture(multiFile = false, capabilities?: readonly string[], tailscalePeer?: TailscalePeer) {
  const verifier = new Es256WebAuthnVerifier();
  const fixture = setup({ realReadiness: true, webauthnVerifier: verifier, ...(capabilities === undefined ? {} : { capabilities }) });
  const { h, plans, dispatch } = fixture;
  const workbench = h.workbench.workbench;
  workbench.openSession(TEST_ACTOR, { code: TEST_UNLOCK_CODE });
  function enroll(label: string, peer?: TailscalePeer) {
    const paired = workbench.beginDevicePairing(TEST_ACTOR, { label });
    const pairingInput = {
      pairing_id: paired.pairing_id, code: paired.pairing_code, node_id: label,
    };
    const device = peer === undefined ? workbench.completeDevicePairing(TEST_ACTOR, pairingInput)
      : workbench.completeTailscalePairing(TEST_ACTOR, pairingInput, peer);
    const key = createKeyFixture();
    const credentialId = Buffer.from(`synthetic-${label}`, "utf8");
    if (peer === undefined) {
      const ticket = workbench.beginWebAuthnRegistration(TEST_ACTOR, { device_id: device.device_id });
      workbench.completeWebAuthnRegistration(TEST_ACTOR, {
        challenge_id: ticket.challenge_id,
        ...registrationResponse(key, { challenge: ticket.challenge, origin: ORIGIN, rpId: RP_ID, credentialId }),
      });
    }
    return { device, key, credentialId };
  }
  const target = enroll("upload-test-phone", tailscalePeer);
  const plan = await plans.prepare(TEST_ACTOR, {
    ...prepareInput(), files: multiFile ? prepareInput().files : [{ path: REPORT_PATH }],
  });
  const config = { deps: h.deps, plans, dispatch, verifier, origin: ORIGIN, rpId: RP_ID, tailscalePeer };
  const stage = (selection: Partial<{
    fileIndex: number;
    expectedRevision: number;
    localPath: string;
  }> = {}) => new CourseUploadDeviceService(config, TEST_ACTOR, {
    planId: plan.plan_id, expectedRevision: plan.revision,
    deviceId: target.device.device_id, localPath: REPORT_PATH, ...selection,
  });
  return { ...fixture, target, plan, enroll, stage, verifier, tailscalePeer };
}

type MobileUploadFixture = Awaited<ReturnType<typeof mobileUploadFixture>>;
type UploadRequest = (suffix: string, value?: object, options?: Record<string, string>) => Promise<Response>;

async function mobileUploadSession(fixture: MobileUploadFixture, mounted: boolean | CourseUploadDeviceService = true) {
  const { h, verifier, stage, target, tailscalePeer } = fixture;
  const mobile = createMobileServices({ deps: h.deps, verifier, origin: ORIGIN, rpId: RP_ID });
  const handler = createMobileHttpHandler({
    services: mobile, deviceApprovals: h.workbench.deviceApprovals, drafts: h.actionCenter.drafts,
    tailscale: tailscalePeer === undefined ? undefined
      : new TailscaleMobileAccess(h.deps, mobile.http, ORIGIN, target.device.device_id, tailscalePeer),
    ledger: h.workbench.mobileLedger, review: h.services.review,
    courseUpload: typeof mounted === "boolean" ? (mounted ? stage() : undefined) : mounted,
  });
  const makeRequest = (path: string, value?: object, extra: Record<string, string> = {}) => handler.handle(new Request(`${ORIGIN}${path}`, {
    method: value === undefined ? "GET" : "POST", headers: { origin: ORIGIN, "content-type": "application/json", ...extra },
    ...(value === undefined ? {} : { body: JSON.stringify(value) }),
  }), tailscalePeer);
  async function login(identity = target, signCount = 1): Promise<UploadRequest> {
    const challenge = await makeRequest("/mobile/login/begin", { device_id: identity.device.device_id });
    expect(challenge.status).toBe(200);
    const ticket = await challenge.json() as { challenge_id: string; challenge: string };
    const response = await makeRequest("/mobile/login/complete", {
      challenge_id: ticket.challenge_id,
      ...assertionForChallenge(identity.key, { challenge: ticket.challenge, origin: ORIGIN, rpId: RP_ID, signCount, credentialId: identity.credentialId }),
    });
    expect(response.status).toBe(200);
    const { csrf_token } = await response.json() as { csrf_token: string };
    const headers = { cookie: response.headers.get("set-cookie")?.split(";", 1)[0] ?? "", [MOBILE_CSRF_HEADER]: csrf_token };
    return (suffix: string, value?: object, options: Record<string, string> = {}) => makeRequest(`${MOBILE_COURSE_UPLOAD_PATH}${suffix}`, value, { ...headers, ...options });
  }
  return { mobile, makeRequest, login };
}

async function uploadProof(
  request: UploadRequest,
  identity: MobileUploadFixture["target"],
  signCount = 2,
) {
  const response = await request("/challenge", {});
  expect(response.status).toBe(200);
  const { preview } = await response.json() as { preview: { challenge_id: string; challenge_digest: string; plan_revision: number } };
  return {
    challenge_id: preview.challenge_id, expected_revision: preview.plan_revision,
    ...assertionForChallenge(identity.key, {
      challenge: Buffer.from(preview.challenge_digest, "hex").toString("base64url"), origin: ORIGIN, rpId: RP_ID,
      signCount, credentialId: identity.credentialId,
    }),
  };
}

async function approveMobileUpload(fixture: MobileUploadFixture, request: UploadRequest, signCount = 2) {
  const proof = await uploadProof(request, fixture.target, signCount);
  const result = await request("/approve", proof);
  expect(result.status, await result.clone().text()).toBe(200);
  const { approval } = await result.json() as { approval: { revision: number } };
  return { proof, input: { expected_revision: approval.revision } };
}

describe("NEXT-03 mobile course upload, one approved file at a time (L0)", () => {
  it("lets the authorized Tailscale device approve the preselected file and upload it once", async () => {
    const fixture = await mobileUploadFixture(false, undefined, { node_id: "synthetic-course-phone", user_id: "7123" });
    const { makeRequest } = await mobileUploadSession(fixture);
    const login = await makeRequest("/mobile/tailscale/session", {});
    expect(login.status).toBe(200);
    const cookie = login.headers.get("set-cookie")!.split(";", 1)[0]!;
    const page = await makeRequest(`${MOBILE_COURSE_UPLOAD_PATH}/page`, undefined, { cookie });
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain("report.pdf");
    expect(html).not.toContain(REPORT_PATH);
    const csrf = html.match(/name="pi-csrf" content="([^"]+)"/u)?.[1];
    expect(csrf).toBeDefined();
    const headers = { cookie, [MOBILE_CSRF_HEADER]: csrf! };
    const response = await makeRequest(`${MOBILE_COURSE_UPLOAD_PATH}/challenge`, {}, headers);
    expect(response.status).toBe(200);
    const { preview } = await response.json() as {
      preview: { challenge_id: string; plan_revision: number; confirmation: string };
    };
    const approved = await makeRequest(`${MOBILE_COURSE_UPLOAD_PATH}/approve`, {
      challenge_id: preview.challenge_id, expected_revision: preview.plan_revision, confirmation: preview.confirmation,
    }, headers);
    expect(approved.status).toBe(200);
    expect(fixture.upload.calls).toHaveLength(0);
    const { approval } = await approved.json() as { approval: { revision: number } };
    const input = { expected_revision: approval.revision };
    expect((await makeRequest(`${MOBILE_COURSE_UPLOAD_PATH}/dispatch`, input, headers)).status).toBe(200);
    expect((await makeRequest(`${MOBILE_COURSE_UPLOAD_PATH}/dispatch`, input, headers)).status).toBe(409);
    expect(fixture.upload.calls).toHaveLength(1);
    expect(Buffer.from(fixture.upload.calls[0]?.content ?? []).toString()).toBe(REPORT_BYTES);
  });

  it("previews only the staged file, approves separately, then records one intent and uploads once under concurrent replay", async () => {
    const fixture = await mobileUploadFixture();
    const { h, plan, upload, files, target } = fixture;
    const { login, makeRequest } = await mobileUploadSession(fixture);
    expect((await makeRequest(`${MOBILE_COURSE_UPLOAD_PATH}/page`)).status).toBe(401);
    const request = await login();
    const page = await request("/page");
    expect(page.headers.get("cache-control")).toContain("no-store");
    const html = await page.text();
    expect(html).toContain("report.pdf");
    expect(html).toContain("Synthetic Assignment");
    expect(html).toContain("批准方案");
    expect(html).toContain("<summary>技术信息</summary>");
    expect(html.indexOf(plan.account_id)).toBeGreaterThan(
      html.indexOf("<summary>技术信息</summary>"),
    );
    expect(html).toContain('name="pi-plan-path" content="/mobile/course-upload"');
    expect(html).not.toContain('id="pi-dispatch"');
    for (const value of [REPORT_PATH, NOTES_PATH, REPORT_BYTES]) expect(html).not.toContain(value);
    expect((await request("/dispatch", { expected_revision: plan.revision })).status).toBe(409);
    expect((await request("/challenge", {}, { [MOBILE_CSRF_HEADER]: "invalid" })).status).toBe(403);
    expect((await request("/challenge", {}, { origin: "https://other.example.test" })).status).toBe(403);
    expect((await request("/challenge", { file: { path: NOTES_PATH } })).status).toBe(400);
    const badProof = await uploadProof(request, target);
    const corruptedSignature = Buffer.from(badProof.signature, "base64url");
    const lastByte = corruptedSignature.length - 1;
    corruptedSignature[lastByte] = (corruptedSignature[lastByte] ?? 0) ^ 1;
    expect((await request("/approve", { ...badProof, signature: corruptedSignature.toString("base64url") })).status).toBe(403);
    const { proof, input } = await approveMobileUpload(fixture, request);
    expect((await request("/approve", proof)).status).toBe(409);
    const approvedPage = await (await request("/page")).text();
    expect(approvedPage).toContain('<button id="pi-dispatch" type="button">执行方案</button>');
    expect(approvedPage).toContain('name="pi-dispatch-ready" content="1"');
    expect(upload.calls).toHaveLength(0);
    expect(dispatchCount(h)).toBe(0);
    expect((await request("/dispatch", { ...input, file_index: 1 })).status).toBe(400);
    expect((await request("/dispatch", { ...input, file: { path: NOTES_PATH } })).status).toBe(400);
    upload.onUpload = () => {
      expect(h.store.read((tx) => tx.findCourseUploadDispatchByPlanFile(makeUploadPlanId(plan.plan_id), 0)?.state)).toBe("intent_recorded");
    };
    const responses = await Promise.all([request("/dispatch", input), request("/dispatch", input)]);
    expect(responses.map(({ status }) => status).sort()).toEqual([200, 409]);
    expect(await responses.find((response) => response.ok)?.json()).toEqual({ dispatch: { state: "succeeded" } });
    expect(upload.calls).toHaveLength(1);
    expect(Buffer.from(upload.calls[0]?.content ?? []).toString()).toBe(REPORT_BYTES);
    expect(files.readCalls).toEqual([REPORT_PATH]);
    expect(h.store.read((tx) => tx.findCourseUploadPlan(makeUploadPlanId(plan.plan_id))?.approval)).toMatchObject({
      approver: { surface: "paired_device", device_id: target.device.device_id }, consumed_at: h.clock.now(),
    });
  });

  it.each(["file", "assignment", "revision", "session"] as const)("leaves no intent or connector call on %s drift after approval", async (drift) => {
    const fixture = await mobileUploadFixture();
    const { h, plan, upload, files, connector, plans } = fixture;
    const { login, mobile } = await mobileUploadSession(fixture);
    const request = await login();
    const { input } = await approveMobileUpload(fixture, request);
    if (drift === "file") files.entries.set(REPORT_PATH, fileEntry("report.pdf", "changed-bytes"));
    if (drift === "assignment") connector.detail = { ...connector.detail, updated_at: "2026-11-03T00:00:00Z" };
    if (drift === "revision") plans.discard(TEST_ACTOR, { plan_id: plan.plan_id, expected_revision: input.expected_revision });
    if (drift === "session") {
      const read = connector.readAssignment.bind(connector);
      connector.readAssignment = async (arg) => {
        const detail = await read(arg);
        mobile.http.revokeDevice(fixture.target.device.device_id);
        return detail;
      };
    }
    expect((await request("/dispatch", input)).status).toBe(drift === "session" ? 401 : 409);
    expect(upload.calls).toHaveLength(0);
    expect(dispatchCount(h)).toBe(0);
    expect(h.store.read((tx) => tx.findCourseUploadPlan(makeUploadPlanId(plan.plan_id))?.approval?.consumed_at)).toBeUndefined();
  });

  it("keeps the route opt-in, rejects another device and rejects expired proof", async () => {
    const fixture = await mobileUploadFixture();
    const other = fixture.enroll("another-test-phone");
    const off = await mobileUploadSession(fixture, false);
    expect((await (await off.login())("/page")).status).toBe(404);
    const { login } = await mobileUploadSession(fixture);
    const otherRequest = await login(other);
    expect((await otherRequest("/page")).status).toBe(403);
    expect((await otherRequest("/challenge", {})).status).toBe(403);
    // The first login already advanced the same credential to 1. Use a fresh fixture for the expiry path.
    const expiryFixture = await mobileUploadFixture();
    const request = await (await mobileUploadSession(expiryFixture)).login();
    const proof = await uploadProof(request, expiryFixture.target);
    expiryFixture.h.clock.advanceMs(120_000);
    expect((await request("/approve", proof)).status).toBe(410);
    expect(dispatchCount(expiryFixture.h)).toBe(0);
  });

  it("cannot use the old slot or approval after device key rotation", async () => {
    const fixture = await mobileUploadFixture();
    const { h, target, upload } = fixture;
    const { login } = await mobileUploadSession(fixture);
    const request = await login();
    const { input } = await approveMobileUpload(fixture, request);
    const workbench = h.workbench.workbench;
    const ticket = workbench.beginWebAuthnRegistration(TEST_ACTOR, { device_id: target.device.device_id });
    const key = createKeyFixture();
    const credentialId = Buffer.from("synthetic-rotated-upload-phone");
    workbench.completeWebAuthnRegistration(TEST_ACTOR, {
      challenge_id: ticket.challenge_id,
      ...registrationResponse(key, { challenge: ticket.challenge, origin: ORIGIN, rpId: RP_ID, credentialId }),
    });
    expect((await request("/dispatch", input)).status).toBe(401);
    const rotated = await login({ device: target.device, key, credentialId });
    expect((await rotated("/dispatch", input)).status).toBe(403);
    expect(upload.calls).toHaveLength(0);
    expect(dispatchCount(h)).toBe(0);
  });

  it("refuses changed file bytes during approval and keeps paths and bytes out of the ledger and logs", async () => {
    const fixture = await mobileUploadFixture();
    const { h, files, plan, upload } = fixture;
    const request = await (await mobileUploadSession(fixture)).login();
    const proof = await uploadProof(request, fixture.target);
    files.entries.set(REPORT_PATH, fileEntry("report.pdf", "approval-drift-canary"));
    expect((await request("/approve", proof)).status).toBe(409);
    const saved = h.store.read((tx) => tx.findCourseUploadPlan(makeUploadPlanId(plan.plan_id)));
    expect(saved?.approval).toBeUndefined();
    expect(upload.calls).toHaveLength(0);
    expect(dispatchCount(h)).toBe(0);
    for (const value of [REPORT_PATH, REPORT_BYTES, "approval-drift-canary"]) {
      expect(JSON.stringify(saved)).not.toContain(value);
      expect(h.logLines.join("\n")).not.toContain(value);
    }
  });

  it("requires a host file selection for a multi-file plan and cannot retry an unknown result", async () => {
    const readOnly = await mobileUploadFixture(false, ["course.read"]);
    expect(readOnly.stage).toThrow(AppError);
    const multi = await mobileUploadFixture(true);
    expect(multi.stage).toThrow(AppError);
    const fixture = await mobileUploadFixture();
    fixture.upload.outcome = { kind: "unknown", error_code: "deadline_exceeded" };
    const request = await (await mobileUploadSession(fixture)).login();
    const { input } = await approveMobileUpload(fixture, request);
    const result = await request("/dispatch", input);
    expect(await result.json()).toEqual({ dispatch: { state: "unknown" } });
    expect(await (await request("/page")).text()).toContain("勿再次上传");
    expect((await request("/dispatch", input)).status).toBe(409);
    expect(fixture.upload.calls).toHaveLength(1);
  });

  it("binds each approval to a host-selected file from the same plan", async () => {
    const fixture = await mobileUploadFixture(true);
    const { h, plan, target, upload, dispatch, stage, files } = fixture;
    const planId = makeUploadPlanId(plan.plan_id);
    const notesSlot = stage({ fileIndex: 1, localPath: NOTES_PATH });
    const request = await (await mobileUploadSession(fixture, notesSlot)).login();
    const notesPage = await (await request("/page")).text();
    expect(notesPage).toContain("notes.txt");
    expect(notesPage).not.toContain("report.pdf");
    expect(notesPage).not.toContain(NOTES_PATH);
    expect(notesPage).not.toContain(NOTES_BYTES);

    const { input } = await approveMobileUpload(fixture, request);
    expect(upload.calls).toHaveLength(0);
    const approval = h.store.read((tx) => tx.findCourseUploadPlan(planId)?.approval);
    expect(approval?.file_index).toBe(1);
    expect(approval?.consumed_at).toBeUndefined();
    await expect(dispatch.dispatchFileFromDevice(pairedDeviceActor(target.device.device_id), {
      planId, fileIndex: 0, expectedRevision: input.expected_revision, localPath: REPORT_PATH,
      localActor: TEST_ACTOR, assertSession: () => {}, assertDeviceCurrent: () => {},
    })).rejects.toMatchObject({ code: "stale_approval" });
    expect(dispatchCount(h)).toBe(0);
    expect(upload.calls).toHaveLength(0);
    expect(() => stage({ fileIndex: 0, expectedRevision: input.expected_revision })).toThrow(AppError);
    expect((await request("/dispatch", { ...input, file_index: 0 })).status).toBe(400);

    expect(await (await request("/dispatch", input)).json()).toEqual({ dispatch: { state: "succeeded" } });
    expect(h.store.read((tx) => tx.findCourseUploadDispatchByPlanFile(planId, 0))).toBeUndefined();
    expect(() => stage({ fileIndex: 1, expectedRevision: input.expected_revision, localPath: NOTES_PATH }))
      .toThrow(expect.objectContaining({ code: "action_already_dispatched" }));

    const reportSlot = stage({ fileIndex: 0, expectedRevision: input.expected_revision });
    const report = await (await mobileUploadSession(fixture, reportSlot)).login(target, 3);
    expect((await report("/dispatch", input)).status).toBe(409);
    const reportApproval = await approveMobileUpload(fixture, report, 4);
    expect((await request("/dispatch", reportApproval.input)).status).toBe(409);
    expect(await (await report("/dispatch", reportApproval.input)).json()).toEqual({ dispatch: { state: "succeeded" } });
    expect((await report("/dispatch", reportApproval.input)).status).toBe(409);
    expect(upload.calls.map((call) => Buffer.from(call.content).toString())).toEqual([NOTES_BYTES, REPORT_BYTES]);
    expect(files.readCalls).toEqual([NOTES_PATH, REPORT_PATH]);
    expect(dispatchCount(h)).toBe(2);
  });
});
