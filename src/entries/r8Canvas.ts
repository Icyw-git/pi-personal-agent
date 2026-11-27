/**
 * R8 Canvas 本地只读入口。
 *
 * 使用方式（先 npm run build）：
 *   node dist/entries/r8Canvas.js check
 *   node dist/entries/r8Canvas.js setup
 *   node dist/entries/r8Canvas.js status
 *   node dist/entries/r8Canvas.js platforms
 *   node dist/entries/r8Canvas.js courses [max]
 *   node dist/entries/r8Canvas.js assignments <course_id> [max]
 *   node dist/entries/r8Canvas.js assignment <course_id> <assignment_id>
 *   node dist/entries/r8Canvas.js submission <course_id> <assignment_id>
 *   node dist/entries/r8Canvas.js preflight <course_id> <assignment_id> <file...>
 *   node dist/entries/r8Canvas.js plan <course_id> <assignment_id> <file...>
 *   node dist/entries/r8Canvas.js approve <plan_id> <revision> <file...>
 *   node dist/entries/r8Canvas.js discard <plan_id> <revision>
 *   node dist/entries/r8Canvas.js plans
 *   node dist/entries/r8Canvas.js upload <plan_id> <revision> <file_index> <path>
 *   node dist/entries/r8Canvas.js dispatches
 *   node dist/entries/r8Canvas.js verify-upload <upload_dispatch_id>
 *   node dist/entries/r8Canvas.js submit-plan <course_id> <assignment_id> <upload_dispatch_id...>
 *   node dist/entries/r8Canvas.js submit-approve <plan_id> <revision>
 *   node dist/entries/r8Canvas.js submit-discard <plan_id> <revision>
 *   node dist/entries/r8Canvas.js submit-plans
 *   node dist/entries/r8Canvas.js submission-scope <plan_id> [<revision> <plan_digest>]
 *   node dist/entries/r8Canvas.js submit <plan_id> <revision>
 *   node dist/entries/r8Canvas.js resubmit-plan <course_id> <assignment_id> <superseded_submission_id> <superseded_attempt> <upload_dispatch_id...>
 *   node dist/entries/r8Canvas.js resubmit <plan_id> <revision>
 *   node dist/entries/r8Canvas.js submissions
 *   node dist/entries/r8Canvas.js verify-submission-files <submit_dispatch_id>
 *   node dist/entries/r8Canvas.js remove-credential
 *   node dist/entries/r8Canvas.js pause|resume|revoke
 *
 * setup 只在本机 TTY 中隐藏读取 Canvas 个人访问令牌；令牌先经 users/self
 * 验证，再写入 Windows 凭据管理器，绝不写入配置、日志、argv、环境变量或
 * 私有库。读取命令只在保险库回调作用域内持有令牌。
 *
 * stdout 只输出 JSON 摘要；课程名、作业名与成绩属于私密数据，只在本机终端
 * 显示，不进入安全日志。
 */

import { mkdirSync, statSync } from "node:fs";
import { basename, resolve } from "node:path";
import {
  DEFAULT_STORE_LIMITS,
  type LocalWorkbenchActor,
} from "../contracts/common.js";
import { AppError, safeErrorView, toAppError } from "../contracts/errors.js";
import type { CredentialMetadata } from "../contracts/credential.js";
import { CredentialVaultService } from "../application/credentialVault.js";
import { ConnectorAccountService } from "../application/connectorAccountService.js";
import { PlatformPackRegistry } from "../application/platformPackRegistry.js";
import { PlatformStatusService } from "../application/platformStatusService.js";
import { CourseFilePreflightService } from "../application/courseFilePreflightService.js";
import { CourseReadService } from "../application/courseReadService.js";
import {
  CourseUploadPlanService,
  discardCourseUploadPlan,
} from "../application/courseUploadPlanService.js";
import { CourseUploadDispatchService } from "../application/courseUploadDispatchService.js";
import {
  CourseSubmissionPlanService,
  discardCourseSubmissionPlan,
} from "../application/courseSubmissionPlanService.js";
import { CourseSubmissionDispatchService } from "../application/courseSubmissionDispatchService.js";
import { readCanvasSubmissionScope } from "./r8CanvasSubmissionScope.js";
import { createLedgerDispatchReadiness } from "../application/dispatchReadiness.js";
import { KeyedLock } from "../application/keyedLock.js";
import type {
  CourseSubmitConnector,
  CourseSubmitOutcome,
  CourseSubmitRequest,
} from "../ports/courseSubmitConnector.js";
import { canvasPlatformPack } from "../adapters/canvas/platformPack.js";
import {
  CANVAS_CONNECTOR_ID,
  canvasBaseUrl,
  canvasManifest,
} from "../adapters/canvas/manifest.js";
import { WindowsCredentialManagerSecretStore } from "../infrastructure/credentials/windowsCredentialManagerSecretStore.js";
import { CryptoIdGenerator } from "../infrastructure/cryptoIds.js";
import { NodeLocalFileSource } from "../infrastructure/files/nodeLocalFileSource.js";
import { openPrivateDomainStore, openPrivateDomainStoreReadOnly } from "../infrastructure/sqlite/domainStore.js";
import { SystemClock } from "../infrastructure/systemClock.js";
import { JsonLineSafeLogger } from "../ports/logger.js";
import { REPO_ROOT, assertPrivateLocation, printSummary } from "./r6Shared.js";
import { readPasswordHidden } from "./ttyPassword.js";

const DATA_ROOT = assertPrivateLocation(
  resolve(REPO_ROOT, ".private-data", "r8", "store"),
);
const ACCOUNT_ID = "canvas-oc-sjtu";
const platforms = new PlatformPackRegistry([canvasPlatformPack]);
/**
 * host 持有的账户级派发锁：上传与提交/重交共享同一实例，
 * 同一 Canvas 账户的外部写不会并行。锁不跨进程，也不替代事务。
 */
const ACCOUNT_LOCK = new KeyedLock();
const ACTOR: LocalWorkbenchActor = {
  actor_id: "r8-local-workbench",
  surface: "local_workbench",
  verified: true,
};

/**
 * 上传已有独立适配器；提交与重交仍未声明能力，保留明确失败实现。
 * 提交命令先经能力门拒绝；即使未来误改声明，这里也不会静默假提交。
 */
const unavailableSubmitConnector: CourseSubmitConnector = {
  connector_id: CANVAS_CONNECTOR_ID,
  async submit(_request: CourseSubmitRequest): Promise<CourseSubmitOutcome> {
    throw new AppError("internal_error", "真实提交适配器尚未启用");
  },
};

function composition() {
  mkdirSync(DATA_ROOT, { recursive: true });
  const logger = new JsonLineSafeLogger();
  const clock = new SystemClock();
  const store = openPrivateDomainStore({
    dataRoot: DATA_ROOT,
    clock,
    logger,
    limits: DEFAULT_STORE_LIMITS,
  });
  const deps = {
    store,
    clock,
    ids: new CryptoIdGenerator(),
    logger,
    limits: DEFAULT_STORE_LIMITS,
  };
  const registry = platforms.connectors;
  const secrets = new WindowsCredentialManagerSecretStore();
  const accounts = new ConnectorAccountService(deps, registry);
  const vault = new CredentialVaultService(deps, secrets);
  return { store, deps, registry, accounts, vault };
}

function existingSubject(
  store: ReturnType<typeof composition>["store"],
): string | undefined {
  return store.read((tx) => {
    const account = tx.findAccount(ACCOUNT_ID);
    return account === undefined
      ? undefined
      : tx.getObject(account.subject_ref).content;
  });
}

function credentialFor(
  vault: CredentialVaultService,
): CredentialMetadata | undefined {
  return vault
    .list(ACTOR, ACCOUNT_ID)
    .find(
      (entry) =>
        entry.connector_id === CANVAS_CONNECTOR_ID &&
        entry.kind === "personal_access_token",
    );
}

async function setup(scopes: readonly string[] = ["read"]): Promise<void> {
  const app = composition();
  const token = await readPasswordHidden(
    "Canvas 个人访问令牌（不回显、不写入文件）: ",
  );
  if (token.trim().length === 0) {
    throw new AppError("invalid_request", "令牌不能为空");
  }

  // 先验证令牌与远端身份，再创建账户或写入保险库。
  const { read: probe } = platforms.bind(canvasPlatformPack, { accessToken: () => token });
  const subject = await probe.readSubject();
  const storedSubject = existingSubject(app.store);
  if (storedSubject !== undefined && storedSubject !== subject.remote_user_id) {
    throw new AppError("account_subject_mismatch", "令牌身份与已连接账户不一致");
  }
  if (storedSubject === undefined) {
    app.accounts.connect(ACTOR, {
      account_id: ACCOUNT_ID,
      connector_id: CANVAS_CONNECTOR_ID,
      subject: subject.remote_user_id,
    });
  }

  await app.vault.put(ACTOR, {
    account_id: ACCOUNT_ID,
    connector_id: CANVAS_CONNECTOR_ID,
    kind: "personal_access_token",
    secret: token,
    scopes: [...scopes],
  });
  printSummary({
    ok: true,
    account_connected: true,
    subject_verified: true,
    credential_stored: true,
    credential_scopes: [...scopes],
    secret_echoed: false,
  });
}

async function withCourseService<T>(
  operation: (service: CourseReadService) => Promise<T>,
): Promise<T> {
  const app = composition();
  const metadata = credentialFor(app.vault);
  if (metadata === undefined) {
    throw new AppError("reauth_required", "尚未保存 Canvas 凭据，请先运行 setup");
  }
  return app.vault.use(metadata.credential_id, "read", async (secret) => {
    const { read: connector } = platforms.bind(canvasPlatformPack, { accessToken: () => secret });
    const service = new CourseReadService({ deps: app.deps, connector });
    return operation(service);
  });
}

async function withUploadPlanService<T>(
  operation: (service: CourseUploadPlanService) => Promise<T>,
): Promise<T> {
  const app = composition();
  const metadata = credentialFor(app.vault);
  if (metadata === undefined) {
    throw new AppError("reauth_required", "尚未保存 Canvas 凭据，请先运行 setup");
  }
  return app.vault.use(metadata.credential_id, "read", async (secret) => {
    const { read: connector } = platforms.bind(canvasPlatformPack, { accessToken: () => secret });
    const courseRead = new CourseReadService({ deps: app.deps, connector });
    const preflight = new CourseFilePreflightService({
      deps: app.deps,
      files: new NodeLocalFileSource(),
    });
    const service = new CourseUploadPlanService({
      deps: app.deps,
      preflight,
      courseRead,
    });
    return operation(service);
  });
}

async function withUploadDispatchService<T>(
  operation: (service: CourseUploadDispatchService) => Promise<T>,
): Promise<T> {
  const app = composition();
  // 上传能力仍须先于保险库与网络检查，平台注册不替代用途和批准。
  app.registry.assertCapability(CANVAS_CONNECTOR_ID, "course.upload");
  const metadata = credentialFor(app.vault);
  if (metadata === undefined) {
    throw new AppError("reauth_required", "尚未保存 Canvas 凭据，请先运行 setup");
  }
  return app.vault.use(metadata.credential_id, "write", async (secret) => {
    const { read: connector, upload } = platforms.bind(canvasPlatformPack, {
      accessToken: () => secret,
    });
    const courseRead = new CourseReadService({ deps: app.deps, connector });
    const files = new NodeLocalFileSource();
    const preflight = new CourseFilePreflightService({
      deps: app.deps,
      files,
    });
    const service = new CourseUploadDispatchService({
      deps: app.deps,
      registry: app.registry,
      connector: upload,
      courseRead,
      preflight,
      payloads: files,
      lock: ACCOUNT_LOCK,
      dispatchReadiness: createLedgerDispatchReadiness(
        app.deps,
        "course_upload",
      ),
    });
    return operation(service);
  });
}

async function withSubmissionPlanService<T>(
  operation: (service: CourseSubmissionPlanService) => Promise<T>,
): Promise<T> {
  const app = composition();
  const metadata = credentialFor(app.vault);
  if (metadata === undefined) {
    throw new AppError("reauth_required", "尚未保存 Canvas 凭据，请先运行 setup");
  }
  return app.vault.use(metadata.credential_id, "read", async (secret) => {
    const { read: connector } = platforms.bind(canvasPlatformPack, { accessToken: () => secret });
    const courseRead = new CourseReadService({ deps: app.deps, connector });
    const service = new CourseSubmissionPlanService({
      deps: app.deps,
      courseRead,
    });
    return operation(service);
  });
}

async function withSubmissionDispatchService<T>(
  capability: "course.submit" | "course.resubmit",
  operation: (service: CourseSubmissionDispatchService) => Promise<T>,
): Promise<T> {
  const app = composition();
  // 能力门先于保险库与网络：Canvas 当前只声明 course.read，提交/重交不可用。
  app.registry.assertCapability(CANVAS_CONNECTOR_ID, capability);
  const metadata = credentialFor(app.vault);
  if (metadata === undefined) {
    throw new AppError("reauth_required", "尚未保存 Canvas 凭据，请先运行 setup");
  }
  return app.vault.use(metadata.credential_id, "write", async (secret) => {
    const { read: connector } = platforms.bind(canvasPlatformPack, { accessToken: () => secret });
    const courseRead = new CourseReadService({ deps: app.deps, connector });
    const service = new CourseSubmissionDispatchService({
      deps: app.deps,
      registry: app.registry,
      connector: unavailableSubmitConnector,
      courseRead,
      lock: ACCOUNT_LOCK,
      dispatchReadiness: createLedgerDispatchReadiness(
        app.deps,
        "course_submission",
      ),
    });
    return operation(service);
  });
}

function positiveInt(value: string | undefined, fallback: number, max: number): number {
  if (value === undefined) {
    return fallback;
  }
  if (!/^\d+$/u.test(value)) {
    throw new AppError("invalid_request", "条数必须是正整数");
  }
  const parsed = Number(value);
  if (parsed < 1 || parsed > max) {
    throw new AppError("invalid_request", "条数超过允许范围");
  }
  return parsed;
}

function positiveIntegerText(value: string, label: string): number {
  if (!/^\d+$/u.test(value)) {
    throw new AppError("invalid_request", `${label} 必须是正整数`);
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw new AppError("invalid_request", `${label} 超出允许范围`);
  }
  return parsed;
}

function nonNegativeIntegerText(value: string, label: string): number {
  if (!/^\d+$/u.test(value)) {
    throw new AppError("invalid_request", `${label} 必须是非负整数`);
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw new AppError("invalid_request", `${label} 超出允许范围`);
  }
  return parsed;
}

function status(): void {
  const app = composition();
  const account = app.store.read((tx) => tx.findAccount(ACCOUNT_ID));
  const credentials = app.vault.list(ACTOR, ACCOUNT_ID);
  printSummary({
    account_connected: account !== undefined,
    account_state: account?.state ?? null,
    service: account?.service ?? null,
    credential_count: credentials.length,
    credential_kinds: credentials.map((entry) => entry.kind),
    credential_scopes: credentials.flatMap((entry) => entry.scopes),
  });
}

async function main(): Promise<void> {
  const [command, first, second, third, fourth] = process.argv.slice(2);
  if (command === "check") {
    printSummary({
      ok: true,
      data_root_private: true,
      connector_id: CANVAS_CONNECTOR_ID,
      base_url: canvasBaseUrl(),
      allowed_hosts: canvasManifest.allowed_hosts,
      capabilities: canvasManifest.capabilities,
      upload_enabled: canvasManifest.capabilities.includes("course.upload"),
      submit_enabled: canvasManifest.capabilities.includes("course.submit"),
      resubmit_enabled: canvasManifest.capabilities.includes("course.resubmit"),
      network_contacted: false,
      secret_prompted: false,
    });
    return;
  }
  if (command === "platforms") {
    const app = composition();
    try {
      const statuses = new PlatformStatusService({
        store: app.store,
        clock: app.deps.clock,
        platforms,
      }).list(ACTOR);
      printSummary({ platforms: statuses, network_contacted: false, secrets_accessed: false });
    } finally {
      app.store.close();
    }
    return;
  }
  if (command === "setup") {
    await setup();
    return;
  }
  if (command === "setup-write") {
    await setup(["read", "write"]);
    return;
  }
  if (command === "authorize-write") {
    const app = composition();
    const metadata = credentialFor(app.vault);
    if (metadata === undefined) {
      throw new AppError("reauth_required", "尚未保存 Canvas 凭据");
    }
    const updated = app.vault.grantScopes(ACTOR, {
      account_id: metadata.account_id,
      connector_id: metadata.connector_id,
      kind: metadata.kind,
      scopes: ["read", "write"],
    });
    printSummary({ ok: true, credential_scopes: updated.scopes });
    return;
  }
  if (command === "status") {
    status();
    return;
  }
  if (command === "courses") {
    const max = positiveInt(first, 20, 100);
    const result = await withCourseService((service) =>
      service.listCourses(ACTOR, { account_id: ACCOUNT_ID, max_courses: max }),
    );
    printSummary({ ok: true, ...result });
    return;
  }
  if (command === "assignments" && first !== undefined) {
    const max = positiveInt(second, 20, 100);
    const result = await withCourseService((service) =>
      service.listAssignments(ACTOR, {
        account_id: ACCOUNT_ID,
        remote_course_id: first,
        max_assignments: max,
      }),
    );
    printSummary({ ok: true, ...result });
    return;
  }
  if (command === "assignment" && first !== undefined && second !== undefined) {
    const result = await withCourseService((service) =>
      service.readAssignment(ACTOR, {
        account_id: ACCOUNT_ID,
        remote_course_id: first,
        remote_assignment_id: second,
      }),
    );
    printSummary({ ok: true, ...result });
    return;
  }
  if (command === "submission" && first !== undefined && second !== undefined) {
    const result = await withCourseService((service) =>
      service.readSubmission(ACTOR, {
        account_id: ACCOUNT_ID,
        remote_course_id: first,
        remote_assignment_id: second,
      }),
    );
    printSummary({ ok: true, ...result });
    return;
  }
  if (command === "preflight") {
    const paths = process.argv.slice(5);
    if (first === undefined || second === undefined || paths.length === 0) {
      throw new AppError(
        "invalid_request",
        "用法：preflight <course_id> <assignment_id> <file...>",
      );
    }
    const app = composition();
    const service = new CourseFilePreflightService({
      deps: app.deps,
      files: new NodeLocalFileSource(),
    });
    const result = service.preflight(ACTOR, {
      account_id: ACCOUNT_ID,
      remote_course_id: first,
      remote_assignment_id: second,
      files: paths.map((path) => ({ path })),
    });
    printSummary({ ok: true, ...result });
    return;
  }
  if (command === "plan") {
    const paths = process.argv.slice(5);
    if (first === undefined || second === undefined || paths.length === 0) {
      throw new AppError(
        "invalid_request",
        "用法：plan <course_id> <assignment_id> <file...>",
      );
    }
    const plan = await withUploadPlanService((service) =>
      service.prepare(ACTOR, {
        account_id: ACCOUNT_ID,
        remote_course_id: first,
        remote_assignment_id: second,
        files: paths.map((path) => ({ path })),
      }),
    );
    printSummary({ ok: true, remote_writes: false, ...plan });
    return;
  }
  if (command === "approve") {
    const paths = process.argv.slice(5);
    if (
      first === undefined ||
      second === undefined ||
      paths.length === 0
    ) {
      throw new AppError(
        "invalid_request",
        "用法：approve <plan_id> <revision> <file...>",
      );
    }
    const revision = positiveIntegerText(second, "revision");
    const plan = await withUploadPlanService((service) =>
      service.approve(ACTOR, {
        plan_id: first,
        expected_revision: revision,
        files: paths.map((path) => ({ path })),
      }),
    );
    printSummary({ ok: true, remote_writes: false, ...plan });
    return;
  }
  if (command === "discard" && first !== undefined && second !== undefined) {
    const revision = positiveIntegerText(second, "revision");
    const app = composition();
    const plan = discardCourseUploadPlan(app.deps, ACTOR, {
      plan_id: first,
      expected_revision: revision,
    });
    printSummary({ ok: true, remote_writes: false, ...plan });
    return;
  }
  if (command === "plans") {
    const app = composition();
    const plans = app.store
      .read((tx) => tx.listCourseUploadPlans())
      .map((plan) => ({
        plan_id: plan.plan_id,
        revision: plan.revision,
        state: plan.state,
        remote_course_id: plan.remote_course_id,
        remote_assignment_id: plan.remote_assignment_id,
        assignment_name: plan.assignment.name,
        file_count: plan.files.length,
        total_bytes: plan.total_bytes,
        expires_at: plan.approval?.expires_at ?? null,
        updated_at: plan.updated_at,
      }));
    printSummary({ ok: true, remote_writes: false, plans });
    return;
  }
  if (command === "probe-upload") {
    if (first === undefined || second === undefined || third === undefined) {
      throw new AppError("invalid_request", "用法：probe-upload <course_id> <assignment_id> <file>");
    }
    const app = composition();
    const metadata = credentialFor(app.vault);
    if (metadata === undefined) {
      throw new AppError("reauth_required", "尚未保存 Canvas 凭据");
    }
    const resolved = resolve(third);
    const stat = statSync(resolved);
    const result = await app.vault.use(metadata.credential_id, "read", async (secret) => {
      const { upload: connector } = platforms.bind(canvasPlatformPack, {
        accessToken: () => secret,
      });
      return connector.probeSlot({
        account_id: metadata.account_id,
        remote_course_id: first,
        remote_assignment_id: second,
        file: { name: basename(resolved), byte_length: stat.size, digest_sha256: "0".repeat(64) },
        content: new Uint8Array(),
        plan_digest: "0".repeat(64),
        snapshot_digest: "0".repeat(64),
        allowed_hosts: canvasManifest.allowed_hosts,
      });
    });
    printSummary({ ok: true, probe: result });
    return;
  }
  if (command === "upload") {
    if (
      first === undefined ||
      second === undefined ||
      third === undefined ||
      fourth === undefined
    ) {
      throw new AppError(
        "invalid_request",
        "用法：upload <plan_id> <revision> <file_index> <path>",
      );
    }
    const revision = positiveIntegerText(second, "revision");
    const fileIndex = nonNegativeIntegerText(third, "file_index");
    const result = await withUploadDispatchService((service) =>
      service.dispatch(ACTOR, {
        plan_id: first,
        expected_revision: revision,
        file_index: fileIndex,
        file: { path: fourth },
      }),
    );
    printSummary({
      ok: true,
      remote_write_succeeded: result.state === "succeeded",
      ...result,
    });
    return;
  }
  if (command === "dispatches") {
    const app = composition();
    const dispatches = app.store
      .read((tx) => tx.listCourseUploadDispatches())
      .map((dispatch) => ({
        dispatch_id: dispatch.dispatch_id,
        plan_id: dispatch.plan_id,
        plan_revision: dispatch.plan_revision,
        file_index: dispatch.file_index,
        file_name: dispatch.file.name,
        state: dispatch.state,
        remote_file_id: dispatch.remote_file_id ?? null,
        error_code: dispatch.error_code ?? null,
        needs_review:
          dispatch.state === "intent_recorded" ||
          dispatch.state === "unknown",
        recorded_at: dispatch.recorded_at,
        settled_at: dispatch.settled_at ?? null,
      }));
    printSummary({
      ok: true,
      remote_contacted: false,
      dispatches,
    });
    return;
  }
  if (command === "verify-upload") {
    if (first === undefined || second !== undefined) {
      throw new AppError("invalid_request", "用法：verify-upload <upload_dispatch_id>");
    }
    const report = await withCourseService((service) =>
      service.verifyUploadedFile(ACTOR, { account_id: ACCOUNT_ID, dispatch_id: first })
    );
    printSummary({ ok: true, ...report });
    return;
  }
  if (command === "submit-plan") {
    const dispatchIds = process.argv.slice(5);
    if (
      first === undefined ||
      second === undefined ||
      dispatchIds.length === 0
    ) {
      throw new AppError(
        "invalid_request",
        "用法：submit-plan <course_id> <assignment_id> <upload_dispatch_id...>",
      );
    }
    const plan = await withSubmissionPlanService((service) =>
      service.prepare(ACTOR, {
        account_id: ACCOUNT_ID,
        remote_course_id: first,
        remote_assignment_id: second,
        upload_dispatch_ids: dispatchIds,
      }),
    );
    printSummary({ ok: true, remote_writes: false, ...plan });
    return;
  }
  if (command === "resubmit-plan") {
    const dispatchIds = process.argv.slice(7);
    if (
      first === undefined ||
      second === undefined ||
      third === undefined ||
      fourth === undefined ||
      dispatchIds.length === 0
    ) {
      throw new AppError(
        "invalid_request",
        "用法：resubmit-plan <course_id> <assignment_id> <superseded_submission_id> <superseded_attempt> <upload_dispatch_id...>",
      );
    }
    const supersededAttempt = nonNegativeIntegerText(
      fourth,
      "superseded_attempt",
    );
    const plan = await withSubmissionPlanService((service) =>
      service.prepareResubmit(ACTOR, {
        account_id: ACCOUNT_ID,
        remote_course_id: first,
        remote_assignment_id: second,
        superseded_submission_id: third,
        superseded_attempt: supersededAttempt,
        upload_dispatch_ids: dispatchIds,
      }),
    );
    printSummary({ ok: true, remote_writes: false, ...plan });
    return;
  }
  if (command === "submit-approve" && first !== undefined && second !== undefined) {
    const revision = positiveIntegerText(second, "revision");
    const plan = await withSubmissionPlanService((service) =>
      service.approve(ACTOR, {
        plan_id: first,
        expected_revision: revision,
      }),
    );
    printSummary({ ok: true, remote_writes: false, ...plan });
    return;
  }
  if (command === "submit-discard" && first !== undefined && second !== undefined) {
    const revision = positiveIntegerText(second, "revision");
    const app = composition();
    const plan = discardCourseSubmissionPlan(app.deps, ACTOR, {
      plan_id: first,
      expected_revision: revision,
    });
    printSummary({ ok: true, remote_writes: false, ...plan });
    return;
  }
  if (command === "submit-plans") {
    const app = composition();
    const plans = app.store
      .read((tx) => tx.listCourseSubmissionPlans())
      .map((plan) => ({
        plan_id: plan.plan_id,
        revision: plan.revision,
        mode: plan.mode,
        state: plan.state,
        remote_course_id: plan.remote_course_id,
        remote_assignment_id: plan.remote_assignment_id,
        assignment_name: plan.assignment.name,
        baseline_workflow_state: plan.baseline.workflow_state,
        superseded_submission_id: plan.supersedes?.remote_submission_id ?? null,
        superseded_attempt: plan.supersedes?.attempt ?? null,
        files: plan.files.map((file) => ({
          dispatch_id: file.dispatch_id,
          name: file.file.name,
          byte_length: file.file.byte_length,
        })),
        expires_at: plan.approval?.expires_at ?? null,
        updated_at: plan.updated_at,
      }));
    printSummary({ ok: true, remote_writes: false, plans });
    return;
  }
  if (command === "submission-scope") {
    if (first === undefined || fourth !== undefined || (second === undefined) !== (third === undefined) ||
      (third !== undefined && !/^[a-f0-9]{64}$/u.test(third))) {
      throw new AppError("invalid_request", "用法：submission-scope <plan_id> [<revision> <plan_digest>]");
    }
    const selection = second === undefined || third === undefined ? undefined : {
      plan_revision: positiveIntegerText(second, "revision"),
      plan_digest: third,
    };
    const store = openPrivateDomainStoreReadOnly({ dataRoot: DATA_ROOT, logger: new JsonLineSafeLogger() });
    try {
      const scope = readCanvasSubmissionScope(store, ACTOR, ACCOUNT_ID, first, new SystemClock().now(), selection);
      printSummary({ ok: true, remote_writes: false, ...scope });
    } finally {
      store.close();
    }
    return;
  }
  if (command === "submit" && first !== undefined && second !== undefined) {
    const revision = positiveIntegerText(second, "revision");
    const result = await withSubmissionDispatchService("course.submit", (service) =>
      service.submit(ACTOR, {
        plan_id: first,
        expected_revision: revision,
        expected_mode: "first_submission",
      }),
    );
    printSummary({
      ok: true,
      remote_write_succeeded: result.state === "succeeded",
      ...result,
    });
    return;
  }
  if (command === "resubmit" && first !== undefined && second !== undefined) {
    const revision = positiveIntegerText(second, "revision");
    const result = await withSubmissionDispatchService(
      "course.resubmit",
      (service) =>
        service.submit(ACTOR, {
          plan_id: first,
          expected_revision: revision,
          expected_mode: "resubmit",
        }),
    );
    printSummary({
      ok: true,
      remote_write_succeeded: result.state === "succeeded",
      ...result,
    });
    return;
  }
  if (command === "submissions") {
    const app = composition();
    const submissions = app.store
      .read((tx) => tx.listCourseSubmissionDispatches())
      .map((dispatch) => ({
        dispatch_id: dispatch.dispatch_id,
        plan_id: dispatch.plan_id,
        plan_revision: dispatch.plan_revision,
        mode: dispatch.mode,
        superseded_submission_id:
          dispatch.supersedes?.remote_submission_id ?? null,
        file_count: dispatch.files.length,
        state: dispatch.state,
        remote_submission_id: dispatch.remote_submission_id ?? null,
        attempt: dispatch.attempt ?? null,
        workflow_state: dispatch.workflow_state ?? null,
        submitted_at: dispatch.submitted_at ?? null,
        error_code: dispatch.error_code ?? null,
        needs_review:
          dispatch.state === "intent_recorded" ||
          dispatch.state === "unknown",
        recorded_at: dispatch.recorded_at,
        settled_at: dispatch.settled_at ?? null,
      }));
    printSummary({
      ok: true,
      remote_contacted: false,
      submissions,
    });
    return;
  }
  if (command === "verify-submission-files") {
    if (first === undefined || second !== undefined) {
      throw new AppError("invalid_request", "用法：verify-submission-files <submit_dispatch_id>");
    }
    const report = await withCourseService((service) =>
      service.verifySubmittedFiles(ACTOR, { account_id: ACCOUNT_ID, dispatch_id: first })
    );
    printSummary({ ok: true, ...report });
    return;
  }
  if (command === "remove-credential") {
    const app = composition();
    const metadata = credentialFor(app.vault);
    if (metadata === undefined) {
      printSummary({ ok: true, removed: false });
      return;
    }
    await app.vault.remove(ACTOR, {
      credential_id: metadata.credential_id,
    });
    printSummary({ ok: true, removed: true });
    return;
  }
  if (command === "pause" || command === "resume" || command === "revoke") {
    const app = composition();
    const account = app.store.read((tx) => tx.findAccount(ACCOUNT_ID));
    if (account === undefined) {
      throw new AppError("precondition_failed", "账户连接不存在");
    }
    const updated =
      command === "pause"
        ? app.accounts.pause(ACTOR, {
            account_id: ACCOUNT_ID,
            expected_revision: account.revision,
          })
        : command === "resume"
          ? app.accounts.resume(ACTOR, {
              account_id: ACCOUNT_ID,
              expected_revision: account.revision,
            })
          : app.accounts.revoke(ACTOR, {
              account_id: ACCOUNT_ID,
              expected_revision: account.revision,
            });
    printSummary({ ok: true, account_state: updated.state });
    return;
  }
  throw new AppError(
    "invalid_request",
    "用法：check | setup | status | courses [max] | assignments <course> [max] | assignment <course> <assignment> | submission <course> <assignment> | preflight <course> <assignment> <file...> | plan <course> <assignment> <file...> | approve <plan_id> <revision> <file...> | discard <plan_id> <revision> | plans | upload <plan_id> <revision> <file_index> <path> | dispatches | submit-plan <course> <assignment> <upload_dispatch_id...> | submit-approve <plan_id> <revision> | submit-discard <plan_id> <revision> | submit-plans | submit <plan_id> <revision> | resubmit-plan <course> <assignment> <superseded_submission_id> <superseded_attempt> <upload_dispatch_id...> | resubmit <plan_id> <revision> | submissions | remove-credential | pause | resume | revoke",
  );
}

main().catch((error: unknown) => {
  const view = safeErrorView(toAppError(error));
  process.stderr.write(`${JSON.stringify({ ok: false, error: view })}\n`);
  process.exitCode = 1;
});
