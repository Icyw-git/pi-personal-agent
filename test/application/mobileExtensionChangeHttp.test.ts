/**
 * LATER-04：已配对手机的 C 级变更只读路由。
 *
 * 只使用临时私有库、合成变更与 fake WebAuthn；手机只能预览，不能批准或部署。
 */

import { afterEach, describe, expect, it } from "vitest";
import type { DevicePairingCompletion } from "../../src/contracts/device.js";
import { ExtensionChangeService } from "../../src/application/extensionChangeService.js";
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
const DIFF = "a".repeat(64);

const harnesses: Harness[] = [];

afterEach(() => {
  while (harnesses.length > 0) {
    harnesses.pop()?.cleanup();
  }
});

function change(): Record<string, unknown> {
  return {
    change_id: "host-connector-pack",
    kind: "host_code",
    title: "宿主连接器包更新",
    diff_digest: DIFF,
    build_input_digest: "b".repeat(64),
    rollback_digest: "c".repeat(64),
    items: [
      {
        path: "connector.pack",
        operation: "modified",
        before_digest: "d".repeat(64),
        after_digest: "e".repeat(64),
      },
    ],
    capabilities: ["connector.read"],
    requires_host_restart: true,
    requires_migration: false,
    requested_at: "2026-11-17T00:00:00.000Z",
    synthetic: true,
  };
}

function setup() {
  const h = createHarness({ webauthnVerifier: new Es256WebAuthnVerifier() });
  harnesses.push(h);
  h.workbench.workbench.openSession(TEST_ACTOR, { code: TEST_UNLOCK_CODE });
  const pairing = h.workbench.workbench.beginDevicePairing(TEST_ACTOR, {
    label: "C 级变更手机测试设备",
  });
  const completion: DevicePairingCompletion =
    h.workbench.workbench.completeDevicePairing(TEST_ACTOR, {
      pairing_id: pairing.pairing_id,
      code: pairing.pairing_code,
      node_id: "node-change-http",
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

  const changes = new ExtensionChangeService(h.deps, [change()]);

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
    extensionChanges: changes,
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

describe("手机 C 级变更只读路由", () => {
  it("无会话 401；登录后只读预览，无批准或部署入口", async () => {
    const context = setup();
    expect(
      (await context.handler.handle(requestFor("/mobile/extension/change")))
        .status,
    ).toBe(401);
    const session = await login(context);

    const list = await context.handler.handle(
      requestFor("/mobile/extension/change", session.cookie),
    );
    expect(list.status).toBe(200);
    const body = (await list.json()) as {
      readonly changes: {
        readonly total: number;
        readonly approval_surface: string;
      };
    };
    expect(body.changes.total).toBe(1);
    expect(body.changes.approval_surface).toBe("local_only");

    const listPage = await context.handler.handle(
      requestFor("/mobile/extension/change/page", session.cookie),
    );
    const listBody = await listPage.text();
    expect(listBody).toContain("host-connector-pack");
    expect(listBody).toContain("宿主代码");
    expect(listBody).toContain("等待审查");
    expect(listBody).toContain("手机不能批准、部署或启用");
    expect(listBody).not.toContain("<form");

    const detail = await context.handler.handle(
      requestFor("/mobile/extension/change/host-connector-pack", session.cookie),
    );
    expect(detail.status).toBe(200);
    const detailBody = (await detail.json()) as {
      readonly change: { readonly deploy: string; readonly grants: string };
    };
    expect(detailBody.change.deploy).toBe("manual_required");
    expect(detailBody.change.grants).toBe("none");

    const detailPage = await context.handler.handle(
      requestFor(
        "/mobile/extension/change/host-connector-pack/page",
        session.cookie,
      ),
    );
    const detailPageBody = await detailPage.text();
    expect(detailPageBody).toContain("connector.pack");
    expect(detailPageBody).toContain("修改");
    expect(detailPageBody).toContain("等待审查");
    expect(detailPageBody).not.toContain("<form");
  });

  it("未装配变更台账时登录后 409", async () => {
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
      (await handler.handle(requestFor("/mobile/extension/change", session.cookie)))
        .status,
    ).toBe(409);
  });
});
