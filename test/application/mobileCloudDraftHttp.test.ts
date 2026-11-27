/**
 * LATER-05 切片 5：已配对手机的云草稿映射只读路由。
 *
 * 只使用合成绑定与 fake WebAuthn；手机不能创建、修改或删除远端草稿。
 */

import { afterEach, describe, expect, it } from "vitest";
import type { DevicePairingCompletion } from "../../src/contracts/device.js";
import type { CloudDraftLocalBinding } from "../../src/domain/cloudDraft.js";
import {
  CloudDraftService,
  type CloudDraftBindingSource,
} from "../../src/application/cloudDraftService.js";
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
const LOCAL = "a".repeat(64);
const REMOTE_REF = "b".repeat(64);

const harnesses: Harness[] = [];

afterEach(() => {
  while (harnesses.length > 0) {
    harnesses.pop()?.cleanup();
  }
});

function bindings(): readonly CloudDraftLocalBinding[] {
  return [
    {
      local_draft_id: "draft-one",
      account_ref: "account-one",
      local_revision: 2,
      local_content_digest: LOCAL,
    },
  ];
}

function bindingSource(): CloudDraftBindingSource {
  const binding = bindings()[0]!;
  return {
    get: (localDraftId) =>
      localDraftId === binding.local_draft_id ? binding : undefined,
  };
}

function setup() {
  const h = createHarness({ webauthnVerifier: new Es256WebAuthnVerifier() });
  harnesses.push(h);
  h.workbench.workbench.openSession(TEST_ACTOR, { code: TEST_UNLOCK_CODE });
  const pairing = h.workbench.workbench.beginDevicePairing(TEST_ACTOR, {
    label: "云草稿手机测试设备",
  });
  const completion: DevicePairingCompletion =
    h.workbench.workbench.completeDevicePairing(TEST_ACTOR, {
      pairing_id: pairing.pairing_id,
      code: pairing.pairing_code,
      node_id: "node-cloud-draft-http",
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

  const cloudDrafts = new CloudDraftService(h.deps, bindingSource(), {
    create: true,
    update: false,
    delete: false,
  });
  cloudDrafts.register(h.actor, {
    cloud_draft_id: "cloud-one",
    local_draft_id: "draft-one",
    account_ref: "account-one",
    remote_ref_digest: REMOTE_REF,
    local_revision: 2,
    local_content_digest: LOCAL,
    remote_content_digest: LOCAL,
    state: "confirmed",
    operations: ["create"],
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
    cloudDrafts,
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

describe("手机云草稿只读路由", () => {
  it("无会话 401；登录后只读展示映射，无远端写入口", async () => {
    const context = setup();
    expect(
      (await context.handler.handle(requestFor("/mobile/cloud-draft"))).status,
    ).toBe(401);
    const session = await login(context);

    const list = await context.handler.handle(
      requestFor("/mobile/cloud-draft", session.cookie),
    );
    expect(list.status).toBe(200);
    const body = (await list.json()) as {
      readonly cloudDrafts: {
        readonly total: number;
        readonly remote_write_supported: boolean;
      };
    };
    expect(body.cloudDrafts.total).toBe(1);
    expect(body.cloudDrafts.remote_write_supported).toBe(false);

    const page = await context.handler.handle(
      requestFor("/mobile/cloud-draft/page", session.cookie),
    );
    const pageBody = await page.text();
    expect(pageBody).toContain("cloud-one");
    expect(pageBody).toContain("已确认");
    expect(pageBody).toContain("内容一致");
    expect(pageBody).toContain("已登记创建");
    expect(pageBody).toContain("手机不能创建、修改或删除远端草稿");
    expect(pageBody).not.toContain("<form");

    const one = await context.handler.handle(
      requestFor("/mobile/cloud-draft/cloud-one", session.cookie),
    );
    expect(one.status).toBe(200);
    const oneBody = (await one.json()) as {
      readonly cloudDraft: { readonly grants: string; readonly content_match: string };
    };
    expect(oneBody.cloudDraft.grants).toBe("none");
    expect(oneBody.cloudDraft.content_match).toBe("match");
  });

  it("未装配台账时登录后 409", async () => {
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
      (await handler.handle(requestFor("/mobile/cloud-draft", session.cookie)))
        .status,
    ).toBe(409);
  });
});
