/**
 * LATER-03 切片 5：已配对手机的扩展槽位与恢复核对只读路由。
 *
 * 只使用临时私有库、合成槽位与 fake WebAuthn；不启动监听、不访问网络，
 * 不激活、不结算、不回退、不停止实例。
 */

import { afterEach, describe, expect, it } from "vitest";
import type { DevicePairingCompletion } from "../../src/contracts/device.js";
import { ExtensionActivationService } from "../../src/application/extensionActivationService.js";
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
const ARTIFACT = "course.notice.mapper";
const DIGEST = "a".repeat(64);
const APPROVAL = "c".repeat(64);

const harnesses: Harness[] = [];

afterEach(() => {
  while (harnesses.length > 0) {
    harnesses.pop()?.cleanup();
  }
});

function targets(): unknown {
  return [
    {
      slot_id: "declarative.notice",
      level: "A",
      approved_artifact_id: ARTIFACT,
      approved_artifact_digest: DIGEST,
      approval_digest: APPROVAL,
    },
  ];
}

function intent(): Record<string, unknown> {
  return {
    intent_id: "intent-mobile",
    slot_id: "declarative.notice",
    level: "A",
    artifact_id: ARTIFACT,
    artifact_digest: DIGEST,
    approval_digest: APPROVAL,
    expected_generation: 0,
    requested_at: "2026-11-17T00:00:00.000Z",
    synthetic: true,
  };
}

function setup() {
  const h = createHarness({ webauthnVerifier: new Es256WebAuthnVerifier() });
  harnesses.push(h);
  h.workbench.workbench.openSession(TEST_ACTOR, { code: TEST_UNLOCK_CODE });
  const pairing = h.workbench.workbench.beginDevicePairing(TEST_ACTOR, {
    label: "扩展槽位手机测试设备",
  });
  const completion: DevicePairingCompletion =
    h.workbench.workbench.completeDevicePairing(TEST_ACTOR, {
      pairing_id: pairing.pairing_id,
      code: pairing.pairing_code,
      node_id: "node-extension-http",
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

  const extension = new ExtensionActivationService(h.deps, targets());
  extension.activate(h.actor, intent());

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
    extensionActivations: extension,
  });
  return { h, completion, fixture, handler, extension };
}

function requestFor(
  path: string,
  cookie?: string,
): Request {
  const headers = new Headers();
  if (cookie !== undefined) {
    headers.set("cookie", cookie);
  }
  return new Request(`${ORIGIN}${path}`, { method: "GET", headers });
}

async function login(
  context: ReturnType<typeof setup>,
): Promise<{ readonly cookie: string; readonly csrf: string }> {
  const begin = await context.handler.handle(
    new Request(`${ORIGIN}/mobile/login/begin`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: ORIGIN },
      body: JSON.stringify({ device_id: context.completion.device_id }),
    }),
  );
  expect(begin.status).toBe(200);
  const ticket = (await begin.json()) as Record<string, unknown>;
  const assertion = assertionForChallenge(context.fixture, {
    challenge: String(ticket.challenge),
    origin: String(ticket.origin),
    rpId: String(ticket.rp_id),
    signCount: 1,
  });
  const complete = await context.handler.handle(
    new Request(`${ORIGIN}/mobile/login/complete`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: ORIGIN },
      body: JSON.stringify({
        challenge_id: ticket.challenge_id,
        ...assertion,
      }),
    }),
  );
  expect(complete.status).toBe(200);
  const body = (await complete.json()) as { readonly csrf_token: string };
  const cookie = (complete.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  return { cookie, csrf: body.csrf_token };
}

describe("手机扩展槽位只读路由", () => {
  it("无会话 401；登录后返回槽位与恢复核对，不含批准摘要", async () => {
    const context = setup();
    expect((await context.handler.handle(requestFor("/mobile/extension"))).status).toBe(
      401,
    );
    const session = await login(context);

    const list = await context.handler.handle(
      requestFor("/mobile/extension", session.cookie),
    );
    expect(list.status).toBe(200);
    const listBody = (await list.json()) as {
      readonly view: { readonly slots: readonly { readonly slot_id: string }[] };
    };
    expect(listBody.view.slots[0]?.slot_id).toBe("declarative.notice");
    expect(JSON.stringify(listBody)).not.toContain(APPROVAL);

    const page = await context.handler.handle(
      requestFor("/mobile/extension/page", session.cookie),
    );
    const pageBody = await page.text();
    expect(pageBody).toContain("declarative.notice");
    expect(pageBody).toContain("generation 1");
    expect(pageBody).toContain("已切换，等待实例就绪");
    expect(pageBody).toContain("最近激活");
    expect(pageBody).toContain("恢复核对");
    expect(pageBody).not.toContain("<form");
    expect(pageBody).not.toContain(APPROVAL);

    const recovery = await context.handler.handle(
      requestFor("/mobile/extension/recovery", session.cookie),
    );
    const recoveryBody = (await recovery.json()) as {
      readonly recovery: {
        readonly findings: readonly { readonly action: string }[];
        readonly waiting: number;
      };
    };
    expect(recoveryBody.recovery.findings[0]?.action).toBe(
      "resume_waiting_settlement",
    );
    expect(recoveryBody.recovery.waiting).toBe(1);

    const recoveryPage = await context.handler.handle(
      requestFor("/mobile/extension/recovery/page", session.cookie),
    );
    const recoveryPageBody = await recoveryPage.text();
    expect(recoveryPageBody).toContain("等待实例结算");
    expect(recoveryPageBody).toContain("等待实例报告装载结果");
    expect(recoveryPageBody).not.toContain("<form");

    const tasks = await context.handler.handle(
      requestFor("/mobile/extension/tasks", session.cookie),
    );
    expect(tasks.status).toBe(200);
    const tasksBody = (await tasks.json()) as {
      readonly tasks: { readonly tasks: readonly unknown[] };
    };
    expect(tasksBody.tasks.tasks).toEqual([]);

    const tasksPage = await context.handler.handle(
      requestFor("/mobile/extension/tasks/page", session.cookie),
    );
    const tasksPageBody = await tasksPage.text();
    expect(tasksPageBody).toContain("在途任务核对");
    expect(tasksPageBody).not.toContain("<form");
  });

  it("未装配台账时登录后返回 precondition_failed", async () => {
    const context = setup();
    const services = createMobileServices({
      deps: context.h.deps,
      verifier: new Es256WebAuthnVerifier(),
      origin: ORIGIN,
      rpId: RP_ID,
    });
    const handler = createMobileHttpHandler({
      services,
      deviceApprovals: context.h.workbench.deviceApprovals,
      drafts: context.h.actionCenter.drafts,
      ledger: context.h.workbench.mobileLedger,
      review: context.h.services.review,
    });
    const withHandler = { ...context, handler };
    const session = await login(withHandler);
    const response = await handler.handle(
      requestFor("/mobile/extension", session.cookie),
    );
    expect(response.status).toBe(409);
  });
});
