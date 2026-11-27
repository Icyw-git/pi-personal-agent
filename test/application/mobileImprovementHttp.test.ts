/**
 * LATER-01：已配对手机的合成改进候选只读路由。
 *
 * 只使用临时私有库、合成候选与 fake WebAuthn；不启动监听、不访问网络，
 * 不批准、不决定、不激活。
 */

import { afterEach, describe, expect, it } from "vitest";
import type { DevicePairingCompletion } from "../../src/contracts/device.js";
import {
  DEFAULT_IMPROVEMENT_CHECKLIST,
} from "../../src/contracts/improvementEvaluation.js";
import { ImprovementCandidateService } from "../../src/application/improvementCandidateService.js";
import {
  createMobileHttpHandler,
  createMobileServices,
} from "../../src/application/services.js";
import { Es256WebAuthnVerifier } from "../../src/adapters/webauthn/webAuthnVerifier.js";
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
const BASELINE = "a".repeat(64);
const FILE_PATH = "src/adapters/fake/fakeCourseNoticeMapper.ts";
const DIFF_CANARY = "CANARY-LATER01-MOBILE-DIFF";

const harnesses: Harness[] = [];

afterEach(() => {
  while (harnesses.length > 0) {
    harnesses.pop()?.cleanup();
  }
});

function request(): Record<string, unknown> {
  return {
    request_id: "synthetic-mobile-request",
    goal: "合成字段映射",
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

function candidate(): Record<string, unknown> {
  return {
    candidate_id: "candidate-mobile",
    request_id: "synthetic-mobile-request",
    revision: 1,
    base_digest: BASELINE,
    status: "candidate",
    files: [
      { path: FILE_PATH, byte_length: 120, digest_sha256: "b".repeat(64) },
    ],
    diff: `--- a/${FILE_PATH}\n+++ b/${FILE_PATH}\n+// ${DIFF_CANARY}\n`,
    permission_delta: { added: [], removed: [] },
    new_dependencies: [],
    synthetic: true,
  };
}

function setup(evaluation: "passed" | "failed" = "passed") {
  const h = createHarness({ webauthnVerifier: new Es256WebAuthnVerifier() });
  harnesses.push(h);
  h.workbench.workbench.openSession(TEST_ACTOR, { code: TEST_UNLOCK_CODE });
  const pairing = h.workbench.workbench.beginDevicePairing(TEST_ACTOR, {
    label: "改进候选手机测试设备",
  });
  const completion: DevicePairingCompletion =
    h.workbench.workbench.completeDevicePairing(TEST_ACTOR, {
      pairing_id: pairing.pairing_id,
      code: pairing.pairing_code,
      node_id: "node-improvement-http",
    });
  const fixture = createKeyFixture();
  const registration = h.workbench.workbench.beginWebAuthnRegistration(
    TEST_ACTOR,
    { device_id: completion.device_id },
  );
  h.workbench.workbench.completeWebAuthnRegistration(TEST_ACTOR, {
    challenge_id: registration.challenge_id,
    ...registrationResponse(fixture, {
      challenge: registration.challenge,
      origin: registration.origin,
      rpId: registration.rp_id,
    }),
  });

  const improvement = new ImprovementCandidateService(h.deps, request());
  const accepted = improvement.register(h.actor, candidate());
  if (accepted.outcome !== "accepted") {
    throw new Error("expected accepted");
  }
  improvement.recordEvaluation(h.actor, {
    evidence_id: "evidence-mobile",
    candidate_id: "candidate-mobile",
    candidate_digest: accepted.candidate_digest,
    checklist_id: DEFAULT_IMPROVEMENT_CHECKLIST.checklist_id,
    checklist_version: DEFAULT_IMPROVEMENT_CHECKLIST.checklist_version,
    toolchain_digest: "c".repeat(64),
    fixture_digest: "d".repeat(64),
    executed_at: "2026-11-16T00:00:00.000Z",
    synthetic: true,
    checks: DEFAULT_IMPROVEMENT_CHECKLIST.checks.map((check, index) => ({
      check_id: check.check_id,
      outcome:
        evaluation === "failed" && index === 0
          ? ("failed" as const)
          : ("passed" as const),
      evidence_digest: "e".repeat(64),
    })),
  });
  // §9.1：批准还要求隔离证据；手机批准测试需要一份完整证据。
  improvement.recordIsolation(h.actor, {
    evidence_id: "isolation-mobile",
    candidate_id: "candidate-mobile",
    candidate_digest: accepted.candidate_digest,
    isolation_kind: "container",
    artifact_digest: accepted.candidate_digest,
    toolchain_digest: "c".repeat(64),
    fixture_digest: "d".repeat(64),
    measured_at: "2026-11-16T00:00:00.000Z",
    synthetic: true,
    areas: (["filesystem", "network", "credentials", "process"] as const).map(
      (area) => ({
        area,
        level: "verified_isolated" as const,
        evidence_digest: "e".repeat(64),
        denials: [
          {
            surface:
              area === "network"
                ? ("connect" as const)
                : area === "process"
                  ? ("spawn" as const)
                  : ("read" as const),
            allowed: false as const,
            evidence_digest: "f".repeat(64),
          },
        ],
      }),
    ),
  });

  const services = createMobileServices({
    deps: h.deps,
    verifier: new Es256WebAuthnVerifier(),
    origin: ORIGIN,
    rpId: RP_ID,
  });
  const handler = createMobileHttpHandler({
    services,
    deviceApprovals: h.workbench.deviceApprovals,
    drafts: h.actionCenter.drafts,
    ledger: h.workbench.mobileLedger,
    review: h.services.review,
    improvementCandidates: improvement,
  });
  return {
    h,
    completion,
    fixture,
    handler,
    candidateDigest: accepted.candidate_digest,
  };
}

function requestFor(
  path: string,
  init: { readonly cookie?: string | undefined } = {},
): Request {
  const headers = new Headers();
  if (init.cookie !== undefined) {
    headers.set("cookie", init.cookie);
  }
  return new Request(`${ORIGIN}${path}`, { method: "GET", headers });
}

function postFor(
  path: string,
  session: { readonly cookie: string; readonly csrf: string },
  body: unknown,
): Request {
  return new Request(`${ORIGIN}${path}`, {
    method: "POST",
    headers: {
      cookie: session.cookie,
      origin: ORIGIN,
      "x-pi-csrf": session.csrf,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });
}

function cookieOf(response: Response): string {
  return (response.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
}

async function login(
  context: ReturnType<typeof setup>,
): Promise<{ readonly cookie: string; readonly csrf: string }> {
  const begin = await context.handler.handle(
    new Request(`${ORIGIN}/mobile/login/begin`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: ORIGIN,
      },
      body: JSON.stringify({ device_id: context.completion.device_id }),
    }),
  );
  expect(begin.status).toBe(200);
  const ticket = (await begin.json()) as Record<string, unknown>;
  const complete = await context.handler.handle(
    new Request(`${ORIGIN}/mobile/login/complete`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: ORIGIN,
      },
      body: JSON.stringify({
        challenge_id: ticket.challenge_id,
        ...assertionForChallenge(context.fixture, {
          challenge: String(ticket.challenge),
          origin: String(ticket.origin),
          rpId: String(ticket.rp_id),
          signCount: 1,
        }),
      }),
    }),
  );
  expect(complete.status).toBe(200);
  const session = (await complete.json()) as { readonly csrf_token: string };
  return { cookie: cookieOf(complete), csrf: session.csrf_token };
}

describe("手机改进候选只读路由", () => {
  it("无会话拒绝读取列表与详情", async () => {
    const context = setup();
    for (const path of [
      "/mobile/improvement",
      "/mobile/improvement/page",
      "/mobile/improvement/candidate-mobile",
      "/mobile/improvement/candidate-mobile/page",
    ]) {
      const response = await context.handler.handle(requestFor(path));
      expect(response.status).toBe(401);
    }
  });

  it("已配对会话可读列表与完整 diff 页，不提供批准/激活入口", async () => {
    const context = setup();
    const session = await login(context);

    const list = await context.handler.handle(
      requestFor("/mobile/improvement", { cookie: session.cookie }),
    );
    expect(list.status).toBe(200);
    const listBody = (await list.json()) as {
      readonly view: { readonly candidates: readonly unknown[] };
    };
    expect(listBody.view.candidates).toHaveLength(1);
    expect(JSON.stringify(listBody)).not.toContain(DIFF_CANARY);
    expect(JSON.stringify(listBody)).not.toContain(FILE_PATH);

    const listPage = await context.handler.handle(
      requestFor("/mobile/improvement/page", { cookie: session.cookie }),
    );
    expect(listPage.status).toBe(200);
    const listHtml = await listPage.text();
    expect(listHtml).toContain("candidate-mobile");
    expect(listHtml).toContain("/mobile/improvement/candidate-mobile/page");
    expect(listHtml).toContain("评估通过，可审查");
    expect(listHtml).not.toContain("ready_for_review");
    expect(listHtml).not.toContain(DIFF_CANARY);
    expect(listHtml).not.toContain("<form");

    const detail = await context.handler.handle(
      requestFor("/mobile/improvement/candidate-mobile", { cookie: session.cookie }),
    );
    expect(detail.status).toBe(200);
    const detailBody = (await detail.json()) as {
      readonly candidate: { readonly diff: string };
    };
    expect(detailBody.candidate.diff).toContain(DIFF_CANARY);

    const page = await context.handler.handle(
      requestFor("/mobile/improvement/candidate-mobile/page", { cookie: session.cookie }),
    );
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain(DIFF_CANARY);
    expect(html).toContain("批准不激活、不部署、不执行");
    expect(html).toContain('id="pi-improvement-reject"');
    expect(html).toContain('id="pi-improvement-approve"');
    expect(html).toContain('name="pi-csrf"');
    expect(html).toContain('/mobile/app.js');
    expect(html).not.toContain("<form");
    expect(html).not.toContain("action.approve");
  });

  it("评估失败的候选页隐藏批准按钮，列表计入失败", async () => {
    const context = setup("failed");
    const session = await login(context);

    const list = await context.handler.handle(
      requestFor("/mobile/improvement", { cookie: session.cookie }),
    );
    expect(list.status).toBe(200);
    const listBody = (await list.json()) as {
      readonly view: {
        readonly failed: number;
        readonly ready_for_review: number;
      };
    };
    expect(listBody.view).toMatchObject({ failed: 1, ready_for_review: 0 });

    const page = await context.handler.handle(
      requestFor("/mobile/improvement/candidate-mobile/page", {
        cookie: session.cookie,
      }),
    );
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain("评估未通过");
    expect(html).not.toContain("状态 failed");
    expect(html).toContain('id="pi-improvement-reject"');
    expect(html).not.toContain('id="pi-improvement-approve"');

    // 批准接口自身也失败关闭：失败证据不能签发审查批准。
    const approve = await context.handler.handle(
      postFor("/mobile/improvement/candidate-mobile/approve", session, {
        expected_candidate_digest: context.candidateDigest,
      }),
    );
    expect(approve.status).toBe(409);
  });

  it("非法候选路径 404，未知候选失败关闭", async () => {
    const context = setup();
    const session = await login(context);
    const invalid = await context.handler.handle(
      requestFor("/mobile/improvement/Bad!Id", { cookie: session.cookie }),
    );
    expect(invalid.status).toBe(404);
    const missing = await context.handler.handle(
      requestFor("/mobile/improvement/candidate-missing", { cookie: session.cookie }),
    );
    expect(missing.status).toBe(409);
  });

  it("手机可在已配对会话内拒绝候选，摘要漂移与重复拒绝失败关闭", async () => {
    const context = setup();
    const session = await login(context);

    const rejected = await context.handler.handle(
      postFor("/mobile/improvement/candidate-mobile/reject", session, {
        expected_candidate_digest: context.candidateDigest,
        reason: "manual_reject",
      }),
    );
    expect(rejected.status).toBe(200);
    const body = (await rejected.json()) as {
      readonly result: { readonly outcome: string; readonly decided_by: string };
    };
    expect(body.result.outcome).toBe("rejected");
    expect(body.result.decided_by).toMatch(/^paired-device:/u);

    const list = await context.handler.handle(
      requestFor("/mobile/improvement", { cookie: session.cookie }),
    );
    const listBody = (await list.json()) as {
      readonly view: {
        readonly ready_for_review: number;
        readonly rejected: number;
      };
    };
    expect(listBody.view).toMatchObject({ ready_for_review: 0, rejected: 1 });

    const duplicate = await context.handler.handle(
      postFor("/mobile/improvement/candidate-mobile/reject", session, {
        expected_candidate_digest: context.candidateDigest,
        reason: "manual_reject",
      }),
    );
    expect(duplicate.status).toBe(409);

    const drifted = await context.handler.handle(
      postFor("/mobile/improvement/candidate-mobile/reject", session, {
        expected_candidate_digest: "f".repeat(64),
        reason: "manual_reject",
      }),
    );
    expect(drifted.status).toBe(409);
  });

  it("手机可签发审查批准，重复批准与摘要漂移失败关闭", async () => {
    const context = setup();
    const session = await login(context);

    const approved = await context.handler.handle(
      postFor("/mobile/improvement/candidate-mobile/approve", session, {
        expected_candidate_digest: context.candidateDigest,
      }),
    );
    expect(approved.status).toBe(200);
    const body = (await approved.json()) as {
      readonly result: {
        readonly outcome: string;
        readonly grants: string;
        readonly activation: string;
        readonly approval_digest: string;
      };
    };
    expect(body.result).toMatchObject({
      outcome: "approved",
      grants: "review_only",
      activation: "not_run",
    });
    expect(body.result.approval_digest).toMatch(/^[0-9a-f]{64}$/u);

    const list = await context.handler.handle(
      requestFor("/mobile/improvement", { cookie: session.cookie }),
    );
    const listBody = (await list.json()) as {
      readonly view: { readonly approved: number };
    };
    expect(listBody.view.approved).toBe(1);

    // 列表页摘要必须体现“已批准”，不能只显示已拒绝。
    const listPage = await context.handler.handle(
      requestFor("/mobile/improvement/page", { cookie: session.cookie }),
    );
    expect(await listPage.text()).toContain("已批准 1");

    // 详情页显示批准记录自身声明的授权效果。
    const detailPage = await context.handler.handle(
      requestFor("/mobile/improvement/candidate-mobile/page", {
        cookie: session.cookie,
      }),
    );
    expect(await detailPage.text()).toContain("授权效果 review_only");

    const duplicate = await context.handler.handle(
      postFor("/mobile/improvement/candidate-mobile/approve", session, {
        expected_candidate_digest: context.candidateDigest,
      }),
    );
    expect(duplicate.status).toBe(409);

    const drifted = await context.handler.handle(
      postFor("/mobile/improvement/candidate-mobile/approve", session, {
        expected_candidate_digest: "f".repeat(64),
      }),
    );
    expect(drifted.status).toBe(409);
  });
});
