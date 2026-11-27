/**
 * LATER-05 切片 3：已配对手机的邮件变体只读路由。
 *
 * 只使用合成来源与 fake WebAuthn；手机不能创建、批准或派发。
 */

import { afterEach, describe, expect, it } from "vitest";
import type { DevicePairingCompletion } from "../../src/contracts/device.js";
import type { EmailVariantSource } from "../../src/contracts/emailVariant.js";
import { EmailVariantService } from "../../src/application/emailVariantService.js";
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
const DIGEST = "a".repeat(64);

const harnesses: Harness[] = [];

afterEach(() => {
  while (harnesses.length > 0) {
    harnesses.pop()?.cleanup();
  }
});

function sources(): readonly EmailVariantSource[] {
  return [
    {
      source_message_id: "message-one",
      source_digest: DIGEST,
      thread_digest: DIGEST,
      subject_digest: DIGEST,
      visibility: "restricted",
      sender_ref: "sender",
      recipient_refs: ["other"],
    },
  ];
}

function setup() {
  const h = createHarness({ webauthnVerifier: new Es256WebAuthnVerifier() });
  harnesses.push(h);
  h.workbench.workbench.openSession(TEST_ACTOR, { code: TEST_UNLOCK_CODE });
  const pairing = h.workbench.workbench.beginDevicePairing(TEST_ACTOR, {
    label: "邮件变体手机测试设备",
  });
  const completion: DevicePairingCompletion =
    h.workbench.workbench.completeDevicePairing(TEST_ACTOR, {
      pairing_id: pairing.pairing_id,
      code: pairing.pairing_code,
      node_id: "node-variant-http",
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

  const variants = new EmailVariantService(h.deps, sources(), {
    reply: true,
    reply_all: false,
    forward: false,
  });
  variants.register(h.actor, {
    variant_id: "variant-reply",
    kind: "reply",
    source_message_id: "message-one",
    source_digest: DIGEST,
    thread_digest: DIGEST,
    subject_digest: DIGEST,
    recipients: [{ recipient_ref: "sender", source: "source_sender" }],
    body_source: "new_only",
    body_digest: DIGEST,
    attachment_digests: [],
    visibility: "restricted",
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
    emailVariants: variants,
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

describe("手机邮件变体只读路由", () => {
  it("无会话 401；登录后只读展示变体与能力，无写入口", async () => {
    const context = setup();
    expect(
      (await context.handler.handle(requestFor("/mobile/email-variant"))).status,
    ).toBe(401);
    const session = await login(context);

    const list = await context.handler.handle(
      requestFor("/mobile/email-variant", session.cookie),
    );
    expect(list.status).toBe(200);
    const body = (await list.json()) as {
      readonly variants: {
        readonly total: number;
        readonly dispatch_supported: boolean;
        readonly capabilities: { readonly reply: boolean };
      };
    };
    expect(body.variants.total).toBe(1);
    expect(body.variants.dispatch_supported).toBe(false);
    expect(body.variants.capabilities.reply).toBe(true);

    const page = await context.handler.handle(
      requestFor("/mobile/email-variant/page", session.cookie),
    );
    const pageBody = await page.text();
    expect(pageBody).toContain("variant-reply");
    expect(pageBody).toContain("回复发件人");
    expect(pageBody).toContain("限定收件人");
    expect(pageBody).toContain("手机不能创建、批准或派发");
    expect(pageBody).not.toContain("<form");

    const one = await context.handler.handle(
      requestFor("/mobile/email-variant/variant-reply", session.cookie),
    );
    expect(one.status).toBe(200);
    const oneBody = (await one.json()) as {
      readonly variant: { readonly grants: string };
    };
    expect(oneBody.variant.grants).toBe("none");
  });

  it("未装配变体台账时登录后 409", async () => {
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
      (await handler.handle(requestFor("/mobile/email-variant", session.cookie)))
        .status,
    ).toBe(409);
  });
});
