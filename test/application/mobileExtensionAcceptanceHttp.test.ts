/**
 * LATER-04：已配对手机的 B 级验收只读路由。
 *
 * 只使用临时私有库、合成验收与 fake WebAuthn；手机不能记录验收或自授扩权。
 */

import { afterEach, describe, expect, it } from "vitest";
import type { DevicePairingCompletion } from "../../src/contracts/device.js";
import { ExtensionAcceptanceService } from "../../src/application/extensionAcceptanceService.js";
import {
  createMobileHttpHandler,
  createMobileServices,
} from "../../src/application/services.js";
import { Es256WebAuthnVerifier } from "../../src/adapters/webauthn/webAuthnVerifier.js";
import { EXTENSION_ACCEPTANCE_AREAS } from "../../src/contracts/extensionAcceptance.js";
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
const DIGEST = "a".repeat(64);

const harnesses: Harness[] = [];

afterEach(() => {
  while (harnesses.length > 0) {
    harnesses.pop()?.cleanup();
  }
});

function setup() {
  const h = createHarness({ webauthnVerifier: new Es256WebAuthnVerifier() });
  harnesses.push(h);
  h.workbench.workbench.openSession(TEST_ACTOR, { code: TEST_UNLOCK_CODE });
  const pairing = h.workbench.workbench.beginDevicePairing(TEST_ACTOR, {
    label: "扩展验收手机测试设备",
  });
  const completion: DevicePairingCompletion =
    h.workbench.workbench.completeDevicePairing(TEST_ACTOR, {
      pairing_id: pairing.pairing_id,
      code: pairing.pairing_code,
      node_id: "node-acceptance-http",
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

  const acceptance = new ExtensionAcceptanceService(h.deps, [
    {
      target: {
        slot_id: "code.notice",
        level: "B",
        artifact_id: "notice.plugin",
        artifact_digest: DIGEST,
      },
    },
  ]);
  acceptance.record(h.actor, {
    acceptance_id: "acceptance-mobile",
    slot_id: "code.notice",
    level: "B",
    artifact_id: "notice.plugin",
    artifact_digest: DIGEST,
    private_egress: "none",
    areas: EXTENSION_ACCEPTANCE_AREAS.map((area) => ({
      area,
      level: "verified",
      evidence_digest: "c".repeat(64),
    })),
    permissions: [
      { capability: "notice.map", accepted: true, evidence_digest: "d".repeat(64) },
    ],
    recorded_at: "2026-11-17T00:00:00.000Z",
    synthetic: true,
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
    extensionAcceptances: acceptance,
  });
  return { h, completion, fixture, handler };
}

function requestFor(path: string, cookie?: string): Request {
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
      body: JSON.stringify({ challenge_id: ticket.challenge_id, ...assertion }),
    }),
  );
  expect(complete.status).toBe(200);
  const body = (await complete.json()) as { readonly csrf_token: string };
  const cookie = (complete.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  return { cookie, csrf: body.csrf_token };
}

describe("手机扩展验收只读路由", () => {
  it("无会话 401；登录后只读展示验收结论，不含证据摘要与写入口", async () => {
    const context = setup();
    expect(
      (await context.handler.handle(requestFor("/mobile/extension/acceptance")))
        .status,
    ).toBe(401);
    const session = await login(context);

    const list = await context.handler.handle(
      requestFor("/mobile/extension/acceptance", session.cookie),
    );
    expect(list.status).toBe(200);
    const body = (await list.json()) as {
      readonly acceptance: {
        readonly ready: number;
        readonly slots: readonly { readonly slot_id: string }[];
      };
    };
    expect(body.acceptance.ready).toBe(1);
    expect(body.acceptance.slots[0]?.slot_id).toBe("code.notice");
    expect(JSON.stringify(body)).not.toContain("c".repeat(64));

    const page = await context.handler.handle(
      requestFor("/mobile/extension/acceptance/page", session.cookie),
    );
    const pageBody = await page.text();
    expect(pageBody).toContain("code.notice");
    expect(pageBody).toContain("可进入本机启用审查");
    expect(pageBody).toContain("手机不能记录验收");
    expect(pageBody).not.toContain("<form");
  });

  it("未装配验收台账时登录后 409", async () => {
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
    const session = await login({ ...context, handler });
    expect(
      (await handler.handle(requestFor("/mobile/extension/acceptance", session.cookie)))
        .status,
    ).toBe(409);
  });
});
