/**
 * S1：课程映射候选的宿主评估与审查批准绑定。
 *
 * 只用临时私有库和合成映射文件；不读取工作区文件、不执行候选、不激活。
 */

import { createHash } from "node:crypto";
import { join } from "node:path";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { fauxProvider } from "@earendil-works/pi-ai/compat";
import { afterEach, describe, expect, it } from "vitest";
import { ImprovementCandidateService } from "../../src/application/improvementCandidateService.js";
import { renderMobileImprovementPage } from "../../src/application/mobilePage.js";
import { AppError } from "../../src/contracts/errors.js";
import { DEFAULT_IMPROVEMENT_CHECKLIST } from "../../src/contracts/improvementEvaluation.js";
import { MOBILE_CSRF_HEADER } from "../../src/contracts/mobileHttp.js";
import { parsePersonalAgentHostConfig, type PersonalAgentHostConfig } from "../../src/contracts/personalAgentHost.js";
import {
  createPersonalAgentHost, recordConfiguredCourseMappingCheck, stageConfiguredCourseMapping,
} from "../../src/entries/personalAgentHost.js";
import { createHarness, type Harness } from "../support/harness.js";

const BASELINE = "a".repeat(64);
const FILE_PATH = "config/course-notice.json";

function mapping(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    mapping_id: "course-notice",
    channel: "synthetic",
    model_egress: "none",
    source_ref: "source-one",
    source_digest: "9".repeat(64),
    fields: [
      { target: "title", source: "assignment_title", transform: "trim" },
      { target: "course_id", source: "course_code", transform: "trim" },
      { target: "due_at", source: "due_at", transform: "iso_date" },
    ],
    synthetic: true,
    ...overrides,
  };
}

function mappingBytes(value: Record<string, unknown> = mapping()): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(value));
}

function request(): Record<string, unknown> {
  return {
    request_id: "synthetic-course-mapping-review",
    goal: "合成课程通知映射",
    baseline_digest: BASELINE,
    allowed_files: [FILE_PATH],
    forbidden_files: [],
    allowed_new_capabilities: [],
    budget: {
      max_rounds: 3,
      max_minutes: 20,
      max_tokens: 30_000,
      test_timeout_seconds: 60,
    },
    checklist_id: DEFAULT_IMPROVEMENT_CHECKLIST.checklist_id,
    toolchain_digest: "c".repeat(64),
    fixture_digest: "d".repeat(64),
    channel: "synthetic",
    model_egress: "none",
  };
}

function candidate(bytes = mappingBytes()): Record<string, unknown> {
  return {
    candidate_id: "candidate-mapping",
    request_id: "synthetic-course-mapping-review",
    revision: 1,
    base_digest: BASELINE,
    status: "candidate",
    files: [{
      path: FILE_PATH,
      byte_length: bytes.byteLength,
      digest_sha256: createHash("sha256").update(bytes).digest("hex"),
    }],
    diff: `--- /dev/null\n+++ b/${FILE_PATH}\n+${new TextDecoder().decode(bytes)}\n`,
    permission_delta: { added: [], removed: [] },
    new_dependencies: [],
    evaluation_kind: "course_mapping",
    synthetic: true,
  };
}

function evaluation(candidateId: string, candidateDigest: string): Record<string, unknown> {
  return {
    evidence_id: "evidence-mapping",
    candidate_id: candidateId,
    candidate_digest: candidateDigest,
    checklist_id: DEFAULT_IMPROVEMENT_CHECKLIST.checklist_id,
    checklist_version: DEFAULT_IMPROVEMENT_CHECKLIST.checklist_version,
    toolchain_digest: "c".repeat(64),
    fixture_digest: "d".repeat(64),
    executed_at: "2026-11-16T00:00:00.000Z",
    synthetic: true,
    checks: DEFAULT_IMPROVEMENT_CHECKLIST.checks.map((check) => ({
      check_id: check.check_id,
      outcome: "passed" as const,
      evidence_digest: "e".repeat(64),
    })),
  };
}

function isolation(candidateId: string, candidateDigest: string): Record<string, unknown> {
  const surfaces = {
    filesystem: "read",
    network: "connect",
    credentials: "read",
    process: "spawn",
  } as const;
  return {
    evidence_id: "isolation-mapping",
    candidate_id: candidateId,
    candidate_digest: candidateDigest,
    isolation_kind: "container",
    artifact_digest: candidateDigest,
    toolchain_digest: "c".repeat(64),
    fixture_digest: "d".repeat(64),
    measured_at: "2026-11-16T00:00:00.000Z",
    synthetic: true,
    areas: (["filesystem", "network", "credentials", "process"] as const).map(
      (area) => ({
        area,
        level: "verified_isolated" as const,
        evidence_digest: "e".repeat(64),
        denials: [{
          surface: surfaces[area],
          allowed: false as const,
          evidence_digest: "f".repeat(64),
        }],
      }),
    ),
  };
}

function codeOf(action: () => unknown): string {
  try {
    action();
    return "unexpected_success";
  } catch (error) {
    return error instanceof AppError ? error.code : "internal_error";
  }
}

describe("课程映射候选审查", () => {
  let harness: Harness | undefined;

  afterEach(() => {
    harness?.cleanup();
    harness = undefined;
  });

  it("检查持久化，未检查或检查失败时不能批准，检查通过后批准摘要绑定报告", () => {
    const h = createHarness();
    harness = h;
    const service = new ImprovementCandidateService(h.deps, request());
    const accepted = service.register(h.actor, candidate());
    if (accepted.outcome !== "accepted") {
      throw new Error("expected accepted");
    }
    service.recordEvaluation(
      h.actor,
      evaluation("candidate-mapping", accepted.candidate_digest),
    );
    service.recordIsolation(
      h.actor,
      isolation("candidate-mapping", accepted.candidate_digest),
    );

    expect(
      codeOf(() =>
        service.approveCandidate(h.actor, {
          candidate_id: "candidate-mapping",
          expected_candidate_digest: accepted.candidate_digest,
        }),
      ),
    ).toBe("precondition_failed");
    expect(service.review(h.actor, { candidate_id: "candidate-mapping" })).toMatchObject({
      evaluation: { status: "not_evaluated" },
      review: { ready: false, blockers: ["not_evaluated"] },
    });

    expect(
      codeOf(() =>
        service.recordCourseMappingCheck(
          h.actor,
          { candidate_id: "candidate-mapping" },
          new TextEncoder().encode("{}"),
        ),
      ),
    ).toBe("object_version_conflict");
    expect(service.list(h.actor).candidates[0]).toMatchObject({
      evaluation_status: "not_evaluated",
      review_ready: false,
      review_blockers: ["not_evaluated"],
    });

    const check = service.recordCourseMappingCheck(
      h.actor,
      { candidate_id: "candidate-mapping" },
      mappingBytes(),
    );
    expect(check).toMatchObject({
      candidate_id: "candidate-mapping",
      status: "passed",
      file_sha256: createHash("sha256").update(mappingBytes()).digest("hex"),
    });
    expect(service.review(h.actor, { candidate_id: "candidate-mapping" })).toMatchObject({
      course_mapping_check: { status: "passed" },
      evaluation: { status: "ready_for_review" },
      review: { ready: true, blockers: [] },
    });

    h.reopen();
    const reloaded = new ImprovementCandidateService(h.deps, request());
    expect(reloaded.review(h.actor, { candidate_id: "candidate-mapping" })).toMatchObject({
      course_mapping_check: { status: "passed" },
    });
    const approval = reloaded.approveCandidate(h.actor, {
      candidate_id: "candidate-mapping",
      expected_candidate_digest: accepted.candidate_digest,
    });
    expect(approval.approval_digest).toMatch(/^[0-9a-f]{64}$/u);

    const changedBytes = mappingBytes(mapping({ source_ref: "source-two" }));
    expect(
      codeOf(() =>
        reloaded.recordCourseMappingCheck(
          h.actor,
          { candidate_id: "candidate-mapping" },
          changedBytes,
        ),
      ),
    ).toBe("object_version_conflict");
  });

  it("失败报告持久化并阻断批准，普通非映射候选保持原有流程", () => {
    const h = createHarness();
    harness = h;
    const service = new ImprovementCandidateService(h.deps, request());
    const failedBytes = mappingBytes(mapping({
      fields: [
        { target: "title", source: "assignment_title", transform: "trim" },
        { target: "course_id", source: "course_name", transform: "trim" },
        { target: "due_at", source: "due_at", transform: "iso_date" },
      ],
    }));
    const failed = service.register(h.actor, candidate(failedBytes));
    if (failed.outcome !== "accepted") {
      throw new Error("expected accepted");
    }
    service.recordEvaluation(
      h.actor,
      evaluation("candidate-mapping", failed.candidate_digest),
    );
    service.recordIsolation(
      h.actor,
      isolation("candidate-mapping", failed.candidate_digest),
    );
    service.recordCourseMappingCheck(
      h.actor,
      { candidate_id: "candidate-mapping" },
      failedBytes,
    );
    expect(service.list(h.actor).candidates[0]).toMatchObject({
      evaluation_status: "failed",
      review_ready: false,
      review_blockers: ["evaluation_failed"],
    });
    expect(service.review(h.actor, { candidate_id: "candidate-mapping" })).toMatchObject({
      course_mapping_check: { status: "failed" },
      review: { ready: false, blockers: ["evaluation_failed"] },
    });
    expect(
      codeOf(() =>
        service.approveCandidate(h.actor, {
          candidate_id: "candidate-mapping",
          expected_candidate_digest: failed.candidate_digest,
        }),
      ),
    ).toBe("precondition_failed");

    h.reopen();
    const reloaded = new ImprovementCandidateService(h.deps, request());
    expect(reloaded.review(h.actor, { candidate_id: "candidate-mapping" })).toMatchObject({
      course_mapping_check: { status: "failed" },
      review: { ready: false, blockers: ["evaluation_failed"] },
    });
    expect(
      codeOf(() =>
        reloaded.approveCandidate(h.actor, {
          candidate_id: "candidate-mapping",
          expected_candidate_digest: failed.candidate_digest,
        }),
      ),
    ).toBe("precondition_failed");

    const sourcePath = "src/adapters/fake/fakeCourseNoticeMapper.ts";
    const sourceRequest = {
      ...request(),
      request_id: "synthetic-ordinary-review",
      allowed_files: [sourcePath],
    };
    const ordinary = new ImprovementCandidateService(h.deps, sourceRequest);
    const ordinaryBytes = new TextEncoder().encode("export const field = 1;\n");
    const acceptedOrdinary = ordinary.register(h.actor, {
      candidate_id: "candidate-ordinary",
      request_id: "synthetic-ordinary-review",
      revision: 1,
      base_digest: BASELINE,
      status: "candidate",
      files: [{
        path: sourcePath,
        byte_length: ordinaryBytes.byteLength,
        digest_sha256: createHash("sha256").update(ordinaryBytes).digest("hex"),
      }],
      diff: `--- /dev/null\n+++ b/${sourcePath}\n+export const field = 1;\n`,
      permission_delta: { added: [], removed: [] },
      new_dependencies: [],
      synthetic: true,
    });
    if (acceptedOrdinary.outcome !== "accepted") {
      throw new Error("expected ordinary candidate accepted");
    }
    ordinary.recordEvaluation(
      h.actor,
      {
        ...evaluation("candidate-ordinary", acceptedOrdinary.candidate_digest),
        evidence_id: "evidence-ordinary",
      },
    );
    ordinary.recordIsolation(
      h.actor,
      {
        ...isolation("candidate-ordinary", acceptedOrdinary.candidate_digest),
        evidence_id: "isolation-ordinary",
      },
    );
    expect(
      ordinary.approveCandidate(h.actor, {
        candidate_id: "candidate-ordinary",
        expected_candidate_digest: acceptedOrdinary.candidate_digest,
      }),
    ).toMatchObject({ outcome: "approved" });
  });

  it("普通单文件 JSON 候选仍走通用评估，不要求课程映射检查", () => {
    const h = createHarness();
    harness = h;
    const jsonPath = "config/ordinary.json";
    const service = new ImprovementCandidateService(h.deps, {
      ...request(),
      request_id: "synthetic-ordinary-json",
      allowed_files: [jsonPath],
    });
    const bytes = new TextEncoder().encode('{"enabled":true}');
    const accepted = service.register(h.actor, {
      candidate_id: "candidate-ordinary-json",
      request_id: "synthetic-ordinary-json",
      revision: 1,
      base_digest: BASELINE,
      status: "candidate",
      files: [{
        path: jsonPath,
        byte_length: bytes.byteLength,
        digest_sha256: createHash("sha256").update(bytes).digest("hex"),
      }],
      diff: `--- /dev/null\n+++ b/${jsonPath}\n+{"enabled":true}\n`,
      permission_delta: { added: [], removed: [] },
      new_dependencies: [],
      synthetic: true,
    });
    if (accepted.outcome !== "accepted") {
      throw new Error("expected ordinary JSON candidate accepted");
    }
    service.recordEvaluation(
      h.actor,
      evaluation("candidate-ordinary-json", accepted.candidate_digest),
    );
    service.recordIsolation(
      h.actor,
      isolation("candidate-ordinary-json", accepted.candidate_digest),
    );
    expect(service.review(h.actor, { candidate_id: "candidate-ordinary-json" })).toMatchObject({
      evaluation: { status: "ready_for_review" },
      review: { ready: true, blockers: [] },
    });
    expect(service.approveCandidate(h.actor, {
      candidate_id: "candidate-ordinary-json",
      expected_candidate_digest: accepted.candidate_digest,
    })).toMatchObject({ outcome: "approved" });
  });

  it("宿主一次登记输入文件、完整新增差异和固定检查，重开后按原版本复用", () => {
    const h = createHarness();
    harness = h;
    const config = { data_root: h.root } as PersonalAgentHostConfig;
    const json = JSON.stringify(mapping(), null, 2);
    const bytes = new TextEncoder().encode(json);
    const staged = stageConfiguredCourseMapping(config, request(), "staged-mapping", 1, bytes, h.clock);
    expect(staged).toMatchObject({
      outcome: "registered",
      check: { status: "passed", file_sha256: createHash("sha256").update(bytes).digest("hex") },
    });
    const read = new ImprovementCandidateService(h.deps, request());
    const detail = read.review(h.actor, { candidate_id: "staged-mapping" });
    expect(detail.diff).toBe([
      "--- /dev/null", `+++ b/${FILE_PATH}`, `@@ -0,0 +1,${json.split("\n").length} @@`,
      ...json.split("\n").map((line) => "+" + line), "\\ No newline at end of file", "",
    ].join("\n"));
    expect(detail).toMatchObject({ review: { ready: false }, decision: { status: "none" } });
    expect(stageConfiguredCourseMapping(config, request(), "staged-mapping", 1, bytes, h.clock))
      .toEqual({ ...staged, outcome: "reused" });

    const changed = mappingBytes(mapping({ mapping_id: "another-name" }));
    expect(() => stageConfiguredCourseMapping(config, request(), "staged-mapping", 1, changed, h.clock))
      .toThrow(expect.objectContaining({ code: "object_version_conflict" }));
    const failedBytes = mappingBytes(mapping({
      fields: [
        { target: "title", source: "assignment_title", transform: "trim" },
        { target: "course_id", source: "course_name", transform: "trim" },
        { target: "due_at", source: "due_at", transform: "iso_date" },
      ],
    }));
    expect(stageConfiguredCourseMapping(config, request(), "staged-failing-mapping", 2, failedBytes, h.clock))
      .toMatchObject({ outcome: "registered", check: { status: "failed" } });
    expect(new ImprovementCandidateService(h.deps, request()).list(h.actor).candidates).toHaveLength(2);
  });

  it("宿主入口按显式配置把检查写回原候选台账", () => {
    const h = createHarness();
    harness = h;
    const service = new ImprovementCandidateService(h.deps, request());
    const accepted = service.register(h.actor, candidate());
    if (accepted.outcome !== "accepted") throw new Error("expected accepted");
    service.recordEvaluation(h.actor, evaluation("candidate-mapping", accepted.candidate_digest));

    const check = recordConfiguredCourseMappingCheck(
      { data_root: h.root } as PersonalAgentHostConfig,
      request(),
      "candidate-mapping",
      mappingBytes(),
      h.clock,
    );
    expect(check).toMatchObject({ candidate_id: "candidate-mapping", status: "passed" });

    const reloaded = new ImprovementCandidateService(h.deps, request());
    expect(reloaded.review(h.actor, { candidate_id: "candidate-mapping" })).toMatchObject({
      course_mapping_check: { status: "passed" },
      evaluation: { status: "ready_for_review" },
    });
  });

  it("常驻宿主的配对手机只读审阅配置指定的合成工作区", async () => {
    const h = createHarness();
    harness = h;
    const workspace = new ImprovementCandidateService(h.deps, request());
    const saved = workspace.register(h.actor, candidate());
    if (saved.outcome !== "accepted") throw new Error("expected candidate");
    workspace.recordEvaluation(h.actor, evaluation("candidate-mapping", saved.candidate_digest));
    workspace.recordIsolation(h.actor, isolation("candidate-mapping", saved.candidate_digest));
    const other = new ImprovementCandidateService(h.deps, { ...request(), request_id: "another-synthetic-review" });
    expect(other.register(h.actor, {
      ...candidate(), request_id: "another-synthetic-review", candidate_id: "other-mapping",
    })).toMatchObject({ outcome: "accepted" });

    const origin = "https://workbench.example.test:8443";
    const peer = { node_id: "synthetic-improvement-phone", user_id: "7210" };
    const profile = (id: string) => ({
      profile_id: id, provider: id, model: "synthetic-model",
      cwd: join(h.root, id, "cwd"), agent_dir: join(h.root, id, "agent"),
      auth_path: join(h.root, id, "auth.json"), models_path: null,
    });
    const config = parsePersonalAgentHostConfig({
      data_root: h.root,
      mobile: {
        origin, rp_id: "workbench.example.test", bind_host: "100.70.1.10", port: 8443,
        cert_path: join(h.root, "cert.pem"), key_path: join(h.root, "key.pem"),
      },
      tailscale: { executable: join(h.root, "tailscale.exe"), peer },
      improvement_review_request_id: request().request_id,
      pi: {
        private: profile("review-local"),
        public: { ...profile("review-cloud"), session_dir: join(h.root, "public-sessions"), tool_profile: "chat-only" },
      },
    });
    const local = fauxProvider({ api: "synthetic-review-local", provider: "review-local", models: [{ id: "synthetic-model" }] });
    const cloud = fauxProvider({ api: "synthetic-review-cloud", provider: "review-cloud", models: [{ id: "synthetic-model" }] });
    const runtimes = {
      private: await ModelRuntime.create({ authPath: config.pi.private.auth_path, modelsPath: null, refreshOnCreate: false }),
      public: await ModelRuntime.create({ authPath: config.pi.public.auth_path, modelsPath: null, refreshOnCreate: false }),
    };
    runtimes.private.registerNativeProvider(local.provider);
    runtimes.public.registerNativeProvider(cloud.provider);
    const host = await createPersonalAgentHost(config, { runtimes, clock: h.clock });
    try {
      expect((await host.handle(new Request(origin + "/mobile/improvement"), peer)).status).toBe(401);
      const login = await host.handle(new Request(origin + "/mobile/tailscale/session", { method: "POST", headers: { origin } }), peer);
      expect(login.status).toBe(200);
      const cookie = login.headers.get("set-cookie")!.split(";", 1)[0]!;
      const get = (path: string) => host.handle(new Request(origin + path, { headers: { cookie } }), peer);
      const home = await (await get("/mobile")).text();
      expect(home).toContain('href="/mobile/improvement/page"');
      const csrf = home.match(/name="pi-csrf" content="([^"]+)"/u)![1]!;
      const candidatePath = "/mobile/improvement/candidate-mapping";
      expect(await (await get("/mobile/improvement")).json()).toMatchObject({
        view: { candidates: [{ candidate_id: "candidate-mapping" }] },
      });
      expect((await get("/mobile/improvement/other-mapping")).status).toBe(409);
      expect(await (await get(candidatePath)).json()).toMatchObject({
        candidate: { evaluation: { status: "not_evaluated" } },
      });

      workspace.recordCourseMappingCheck(h.actor, { candidate_id: "candidate-mapping" }, mappingBytes());
      const rawBefore = h.store.read((tx) => tx.findImprovementWorkspace("synthetic-course-mapping-review"));
      const detail = await (await get(candidatePath + "/page")).text();
      expect(detail).toContain("课程映射");
      expect(detail).toContain("expected_fields");
      expect(detail).toContain("代码差异");
      expect(detail).not.toContain("pi-improvement-approve");
      expect(detail).not.toContain("pi-improvement-reject");
      expect(detail).not.toContain("pi-csrf");
      for (const action of ["approve", "reject"]) {
        expect((await host.handle(new Request(origin + candidatePath + "/" + action, {
          method: "POST",
          headers: { origin, cookie, "content-type": "application/json", [MOBILE_CSRF_HEADER]: csrf },
          body: JSON.stringify({ expected_candidate_digest: saved.candidate_digest }),
        }), peer)).status).toBe(409);
      }
      expect(h.store.read((tx) => tx.findImprovementWorkspace("synthetic-course-mapping-review"))).toBe(rawBefore);
      expect(local.state.callCount).toBe(0);
      expect(cloud.state.callCount).toBe(0);
    } finally {
      await host.close();
    }
  });

  it("工作台与手机页展示映射摘要，手机只在审查就绪时提供批准", () => {
    const h = createHarness();
    harness = h;
    const service = new ImprovementCandidateService(h.deps, request());
    const accepted = service.register(h.actor, candidate());
    if (accepted.outcome !== "accepted") {
      throw new Error("expected accepted");
    }
    service.recordEvaluation(
      h.actor,
      evaluation("candidate-mapping", accepted.candidate_digest),
    );
    service.recordIsolation(
      h.actor,
      isolation("candidate-mapping", accepted.candidate_digest),
    );
    service.recordCourseMappingCheck(
      h.actor,
      { candidate_id: "candidate-mapping" },
      mappingBytes(),
    );
    h.applyImprovementCandidates(service);
    h.workbench.workbench.openSession(h.actor, {
      code: h.workbenchOptions.unlockCode,
    });
    const page = h.workbench.workbench.getImprovementCandidatePage(h.actor, {
      candidate_id: "candidate-mapping",
    });
    expect(page.body).toContain("Course mapping");
    expect(page.body).toContain("expected_fields");
    expect(page.body).toContain(accepted.candidate_digest);

    const detail = service.review(h.actor, { candidate_id: "candidate-mapping" });
    const mobile = renderMobileImprovementPage(detail, "synthetic-csrf");
    expect(mobile).toContain("课程映射");
    expect(mobile).toContain("expected_fields");
    expect(mobile).toContain("pi-improvement-approve");
  });
});
