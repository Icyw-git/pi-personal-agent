import { Script } from "node:vm";
import { expect, it, vi } from "vitest";
import { FeishuSimulatorChannel } from "../../src/adapters/fake/feishuSimulatorChannel.js";
import { Es256WebAuthnVerifier } from "../../src/adapters/webauthn/webAuthnVerifier.js";
import { applyControlCommand } from "../../src/application/controlPlane.js";
import {
  createFeishuHttpEdge,
  createFeishuInboundService,
  createMobileHttpHandler,
  createMobileServices,
} from "../../src/application/services.js";
import { TailscaleMobileAccess } from "../../src/application/tailscaleMobileAccess.js";
import { FEISHU_EDGE_PATH } from "../../src/contracts/feishuEdge.js";
import type { FeishuChannelConfig } from "../../src/contracts/feishuEvent.js";
import type { SafeNotification } from "../../src/ports/notificationChannel.js";
import {
  cardActionEvent,
  encryptedEnvelope,
  FEISHU_ENCRYPT_KEY,
  FEISHU_TEST_CONFIG,
  FEISHU_VERIFICATION_TOKEN,
  feishuSigningHeaders,
  openWorkbenchValue,
  urlVerificationBody,
} from "../support/feishuEventKit.js";
import { createHarness, TEST_UNLOCK_CODE } from "../support/harness.js";
import { assertionForChallenge, createKeyFixture, registrationResponse } from "../support/webAuthnTestKit.js";

const SENDER = "gate02-sender@example.test";
const RECIPIENT = "gate02-recipient@example.test";
const SUBJECT = "gate02-private-subject";
const BODY = "gate02-private-body";
const ACK = { code: 0, msg: "success" };
const MOBILE_ORIGIN = "https://workbench.example.test:8443";
const MOBILE_RP_ID = "workbench.example.test";

it("GATE-02 opens a synthetic result card, deduplicates redelivery and respects revoked chat access", async () => {
  const channel = new FeishuSimulatorChannel([], { mobileOrigin: MOBILE_ORIGIN });
  const verifier = new Es256WebAuthnVerifier();
  const h = createHarness({
    channel, webauthnVerifier: verifier, webauthnOrigin: MOBILE_ORIGIN, webauthnRpId: MOBILE_RP_ID,
  });
  const callbackBodies: unknown[] = [];
  const remainingChat = "oc_gate02_remaining";
  const initialConfig = {
    ...FEISHU_TEST_CONFIG,
    allowed_chat_ids: [...FEISHU_TEST_CONFIG.allowed_chat_ids, remainingChat],
  };
  const makeEdge = (config: FeishuChannelConfig = initialConfig) =>
    createFeishuHttpEdge({
      deps: h.deps,
      config,
      inbound: createFeishuInboundService(h.deps, config),
    });
  const eventReceipt = (eventId: string) =>
    h.store.read((tx) => tx.findFeishuEvent(eventId));

  async function post(
    edge: ReturnType<typeof makeEdge>,
    body: string,
    nonce: string,
    expectedStatus = 200,
  ): Promise<unknown> {
    const response = await edge.handle(new Request(`https://edge.example.test${FEISHU_EDGE_PATH}`, {
      method: "POST",
      headers: feishuSigningHeaders(body, {
        timestamp: Math.floor(Date.parse(h.clock.now()) / 1_000),
        nonce,
      }),
      body,
    }));
    expect(response.status).toBe(expectedStatus);
    const result: unknown = await response.json();
    callbackBodies.push(result);
    return result;
  }

  try {
    const { accounts, actions, notifications } = h.actionCenter;
    const account = accounts.connectSynthetic(h.actor, {
      account_id: "synthetic_gate02",
      subject: SENDER,
      connector_id: "fake-email",
    });
    const { view, approval_nonce } = actions.prepare(h.actor, {
      account_id: account.account_id,
      to: [RECIPIENT],
      subject: SUBJECT,
      body: BODY,
      visibility: "private",
      expires_in_ms: 600_000,
    });
    const planId = view.plan.plan_id;
    const approval = actions.approve(h.actor, {
      plan_id: planId,
      expected_revision: view.plan.revision,
      nonce: approval_nonce,
    });
    expect(h.connector.sendCount).toBe(0);
    await actions.dispatch(h.actor, {
      plan_id: planId,
      expected_revision: approval.plan_revision + 1,
      approval_id: approval.approval_id,
      nonce: approval_nonce,
    });
    expect(h.connector.sendCount).toBe(1);
    expect(await notifications.relay(h.actor, {})).toMatchObject({ delivered: 1 });
    const safeRef = view.plan.safe_ref;
    expect(channel.cards).toEqual([expect.objectContaining({
      template_id: "action_result",
      action_ref: safeRef,
      deep_link: `${MOBILE_ORIGIN}/mobile/ledger/email_action/${encodeURIComponent(safeRef)}/page`,
      available_actions: ["private_workbench.open"],
    })]);
    const afterDispatch = actions.getSafeStatus({ plan_id: planId });
    const approvals = h.store.read((tx) => tx.countApprovals());

    const edge = makeEdge();
    const challenge = "gate02-synthetic-challenge";
    expect(await post(edge, JSON.stringify(urlVerificationBody(challenge)), "gate02-challenge"))
      .toEqual({ challenge });

    const openEventId = "evt_gate02_card_open";
    const cardButton = openWorkbenchValue(safeRef);
    const open = encryptedEnvelope(cardActionEvent({
      header: { event_id: openEventId },
      value: cardButton,
    }));
    expect(await post(edge, open, "gate02-open")).toEqual(ACK);
    const firstReceipt = eventReceipt(openEventId);
    expect(firstReceipt).toMatchObject({
      disposition: "open_workbench",
      result_ref: safeRef,
    });
    expect(h.store.read((tx) => tx.countFeishuEvents())).toBe(1);

    h.clock.set(new Date(Date.parse(h.clock.now()) + 1_000).toISOString());
    h.reopen();
    const restarted = makeEdge();
    expect(await post(restarted, open, "gate02-redelivery")).toEqual(ACK);
    expect(eventReceipt(openEventId)).toEqual(firstReceipt);
    expect(h.store.read((tx) => tx.countFeishuEvents())).toBe(1);
    expect(await h.actionCenter.notifications.relay(h.actor, {}))
      .toMatchObject({ delivered: 0 });

    const link = { ledger: "email_action", link_ref: safeRef };
    expect(() => h.workbench.workbench.resolveLedgerLink(h.actor, link))
      .toThrow(expect.objectContaining({ code: "unauthenticated" }));
    h.workbench.workbench.openSession(h.actor, { code: TEST_UNLOCK_CODE });
    expect(h.workbench.workbench.resolveLedgerLink(h.actor, link)).toMatchObject({
      outcome: "resolved",
      detail: { record_id: planId, notification: "delivered" },
    });

    const mobile = createMobileServices({ deps: h.deps, verifier, origin: MOBILE_ORIGIN, rpId: MOBILE_RP_ID });
    const mobileHandler = createMobileHttpHandler({
      services: mobile, deviceApprovals: h.workbench.deviceApprovals, drafts: h.actionCenter.drafts,
      ledger: h.workbench.mobileLedger, review: h.services.review,
    });
    const cardUrl = channel.cards[0]?.deep_link;
    if (cardUrl === undefined) throw new Error("synthetic card did not provide a mobile link");
    const lockedPage = await mobileHandler.handle(new Request(cardUrl));
    expect(lockedPage.status).toBe(401);
    const lockedReply = await lockedPage.text();
    expect(lockedReply).not.toContain(planId);
    const pairing = h.workbench.workbench.beginDevicePairing(h.actor, { label: "GATE-02 synthetic phone" });
    const device = h.workbench.workbench.completeDevicePairing(h.actor, {
      pairing_id: pairing.pairing_id, code: pairing.pairing_code, node_id: "synthetic-gate02-phone",
    });
    const credential = createKeyFixture();
    const registration = h.workbench.workbench.beginWebAuthnRegistration(h.actor, { device_id: device.device_id });
    h.workbench.workbench.completeWebAuthnRegistration(h.actor, {
      challenge_id: registration.challenge_id,
      ...registrationResponse(credential, {
        challenge: registration.challenge, origin: MOBILE_ORIGIN, rpId: MOBILE_RP_ID,
      }),
    });
    const mobilePost = (path: string, body: object) => mobileHandler.handle(new Request(`${MOBILE_ORIGIN}${path}`, {
      method: "POST", headers: { origin: MOBILE_ORIGIN, "content-type": "application/json" },
      body: JSON.stringify(body),
    }));
    const begin = await mobilePost("/mobile/login/begin", { device_id: device.device_id });
    expect(begin.status).toBe(200);
    const ticket = await begin.json() as { challenge: string; challenge_id: string };
    const loggedIn = await mobilePost("/mobile/login/complete", {
      challenge_id: ticket.challenge_id,
      ...assertionForChallenge(credential, {
        challenge: ticket.challenge, origin: MOBILE_ORIGIN, rpId: MOBILE_RP_ID, signCount: 1,
      }),
    });
    expect(loggedIn.status).toBe(200);
    const setCookie = loggedIn.headers.get("set-cookie") ?? "";
    expect(setCookie).toMatch(/; Secure\b/u);
    const cookie = setCookie.split(";", 1)[0] ?? "";
    const openOnMobile = () => mobileHandler.handle(new Request(cardUrl, { headers: { cookie } }));
    const privatePage = await openOnMobile();
    expect(privatePage.status).toBe(200);
    expect(privatePage.headers.get("cache-control")).toContain("no-store");
    const privateHtml = await privatePage.text();
    expect(privateHtml).toContain(`name="pi-plan-id" content="${planId}"`);
    expect(privateHtml).toContain(BODY);
    const revokedPhone = h.store.transaction((tx) => applyControlCommand(
      h.deps, tx, "device.revoke", { kind: "device", id: device.device_id }, h.clock.now(),
    ));
    expect(revokedPhone.kind).toBe("applied");
    const revokedPage = await openOnMobile();
    expect(revokedPage.status).toBe(403);
    const revokedReply = await revokedPage.text();
    expect(JSON.parse(revokedReply)).toEqual({ error: { code: "device_revoked" } });
    expect(revokedReply).not.toContain(planId);

    const peer = { node_id: "gate02-tailscale-phone", user_id: "1234" };
    const phonePairing = h.workbench.workbench.beginDevicePairing(h.actor, { label: "GATE-02 Tailscale phone" });
    const phone = h.workbench.workbench.completeTailscalePairing(h.actor, {
      pairing_id: phonePairing.pairing_id, code: phonePairing.pairing_code, node_id: peer.node_id,
    }, peer);
    const tailnet = createMobileServices({ deps: h.deps, verifier, origin: MOBILE_ORIGIN, rpId: MOBILE_RP_ID });
    const tailnetHandler = createMobileHttpHandler({
      services: tailnet, tailscale: new TailscaleMobileAccess(h.deps, tailnet.http, MOBILE_ORIGIN, phone.device_id, peer),
      deviceApprovals: h.workbench.deviceApprovals, drafts: h.actionCenter.drafts,
      ledger: h.workbench.mobileLedger, review: h.services.review,
    });
    const navigation = {
      accept: "text/html", "sec-fetch-site": "cross-site", "sec-fetch-mode": "navigate", "sec-fetch-dest": "document",
    };
    const navigateFromCard = (headers: Record<string, string>) =>
      new Request(cardUrl, { headers: { ...navigation, ...headers } });
    expect((await tailnetHandler.handle(navigateFromCard({}))).status).toBe(401);
    expect((await tailnetHandler.handle(navigateFromCard({}), { ...peer, node_id: "another-phone" })).status).toBe(403);
    expect((await tailnetHandler.handle(navigateFromCard({ "sec-fetch-dest": "iframe" }), peer)).status).toBe(403);
    expect((await tailnetHandler.handle(navigateFromCard({ "sec-fetch-mode": "cors" }), peer)).status).toBe(403);
    expect((await tailnetHandler.handle(new Request(`${cardUrl}?next=https://other.example.test`, {
      headers: navigation,
    }), peer)).status).toBe(403);
    expect((await tailnetHandler.handle(new Request(`${MOBILE_ORIGIN}/mobile/tailscale/session`, {
      method: "POST", headers: { origin: "https://feishu.example.test", "sec-fetch-site": "cross-site" },
    }), peer)).status).toBe(403);
    const handoff = await tailnetHandler.handle(navigateFromCard({}), peer);
    expect(handoff.status).toBe(200);
    expect(handoff.headers.get("set-cookie")).toBeNull();
    expect(handoff.headers.get("cache-control")).toContain("no-store");
    const landingHtml = await handoff.text();
    const returnPath = new URL(cardUrl).pathname;
    expect(landingHtml).toContain(`name="pi-tailscale-return" content="${returnPath}"`);
    expect(landingHtml).not.toContain(planId);
    expect(landingHtml).not.toContain(BODY);
    expect(landingHtml).not.toContain("pi-csrf");
    const directLanding = await tailnetHandler.handle(new Request(cardUrl, { headers: { accept: "text/html" } }), peer);
    expect(await directLanding.text()).toContain(`name="pi-tailscale-return" content="${returnPath}"`);

    let phoneCookie = "";
    const browserFetch = vi.fn(async (path: string, init: RequestInit) => {
      const headers = new Headers(init.headers);
      headers.set("origin", MOBILE_ORIGIN);
      headers.set("sec-fetch-site", "same-origin");
      const response = await tailnetHandler.handle(new Request(`${MOBILE_ORIGIN}${path}`, { ...init, headers }), peer);
      phoneCookie = response.headers.get("set-cookie")?.split(";", 1)[0] ?? "";
      return response;
    });
    const replace = vi.fn();
    const js = await tailnetHandler.handle(new Request(`${MOBILE_ORIGIN}/mobile/app.js`), peer);
    expect(js.status).toBe(200);
    new Script(await js.text()).runInNewContext({
      document: {
        body: { getAttribute: () => "login" }, getElementById: () => null, querySelectorAll: () => [],
        querySelector: (query: string) => {
          const name = query.match(/^meta\[name="([\w-]+)"\]$/u)?.[1];
          const content = name === undefined ? undefined : landingHtml.match(new RegExp(`name="${name}" content="([^"]+)"`, "u"))?.[1];
          return content === undefined ? null : { getAttribute: () => content };
        },
      },
      fetch: browserFetch, window: { location: { replace } },
    });
    await vi.waitFor(() => expect(replace).toHaveBeenCalledExactlyOnceWith(returnPath));
    expect(browserFetch).toHaveBeenCalledTimes(1);
    expect(phoneCookie).toMatch(/^__Host-pi_mobile=/u);
    const returned = await tailnetHandler.handle(new Request(cardUrl, {
      headers: { cookie: phoneCookie, "sec-fetch-site": "same-origin" },
    }), peer);
    expect(returned.status).toBe(200);
    const returnedHtml = await returned.text();
    expect(returnedHtml).toContain(`name="pi-plan-id" content="${planId}"`);
    expect(returnedHtml).toContain(BODY);
    const crossOriginWithCookie = await tailnetHandler.handle(navigateFromCard({ cookie: phoneCookie }), peer);
    expect(await crossOriginWithCookie.text()).not.toContain(BODY);
    const revokedTailnet = h.store.transaction((tx) => applyControlCommand(
      h.deps, tx, "device.revoke", { kind: "device", id: phone.device_id }, h.clock.now(),
    ));
    expect(revokedTailnet.kind).toBe("applied");
    expect((await tailnetHandler.handle(navigateFromCard({ cookie: phoneCookie }), peer)).status).toBe(403);

    const approveEventId = "evt_gate02_card_approve";
    const attemptedApproval = encryptedEnvelope(cardActionEvent({
      header: { event_id: approveEventId },
      value: { ...cardButton, action: "action.approve" },
    }));
    expect(await post(restarted, attemptedApproval, "gate02-approval")).toEqual(ACK);
    expect(eventReceipt(approveEventId)).toMatchObject({
      disposition: "rejected",
      safe_code: "forbidden",
    });

    const revokedEventId = "evt_gate02_card_revoked";
    const revokedEdge = makeEdge({ ...initialConfig, allowed_chat_ids: [remainingChat] });
    const revoked = encryptedEnvelope(cardActionEvent({
      header: { event_id: revokedEventId },
      value: cardButton,
    }));
    expect(await post(revokedEdge, revoked, "gate02-revoked")).toEqual(ACK);
    expect(eventReceipt(revokedEventId)).toBeUndefined();
    expect(h.store.read((tx) => tx.countFeishuEvents())).toBe(2);

    restarted.stop();
    const stoppedEventId = "evt_gate02_stopped";
    const afterStop = encryptedEnvelope(cardActionEvent({
      header: { event_id: stoppedEventId }, value: cardButton,
    }));
    expect(await post(restarted, afterStop, "gate02-stopped-event", 404))
      .toEqual({ code: 404, msg: "not_found" });
    expect(await post(restarted, JSON.stringify(urlVerificationBody(challenge)), "gate02-stopped-challenge", 404))
      .toEqual({ code: 404, msg: "not_found" });
    expect(eventReceipt(stoppedEventId)).toBeUndefined();
    expect(eventReceipt(openEventId)).toEqual(firstReceipt);
    expect(h.store.read((tx) => tx.countFeishuEvents())).toBe(2);
    expect(h.store.read((tx) => tx.countApprovals())).toBe(approvals);
    expect(h.actionCenter.actions.getSafeStatus({ plan_id: planId })).toEqual(afterDispatch);
    expect(h.connector.sendCount).toBe(1);
    expect(channel.attempts).toBe(1);

    const outputs = JSON.stringify({
      callbacks: callbackBodies,
      denied_mobile_replies: [lockedReply, revokedReply],
      cards: channel.cards,
      deliveries: channel.delivered,
      events: [firstReceipt, eventReceipt(approveEventId)],
      activities: h.store.read((tx) => tx.listActivity(100)),
      logs: h.logLines,
    });
    for (const value of [SENDER, RECIPIENT, SUBJECT, BODY, FEISHU_VERIFICATION_TOKEN, FEISHU_ENCRYPT_KEY]) {
      expect(outputs).not.toContain(value);
    }
  } finally {
    h.cleanup();
  }
});

it("keeps configured result-card links on a fixed HTTPS origin and rejects non-opaque references", async () => {
  for (const mobileOrigin of [
    "http://workbench.example.test", "https://workbench.example.test/redirect",
    "https://actor@workbench.example.test", "https://workbench.example.test?next=elsewhere",
  ]) {
    expect(() => new FeishuSimulatorChannel([], { mobileOrigin })).toThrow("Invalid mobile workbench origin");
  }
  const channel = new FeishuSimulatorChannel([], { mobileOrigin: MOBILE_ORIGIN });
  const event: SafeNotification = {
    delivery_id: "delivery_gate02_fixture",
    recipient: "local_workbench",
    template_id: "action_result",
    safe_args: {
      ledger: "email_action", action_ref: "..", execution_state: "succeeded",
      verification: "verified", needs_attention: false,
    },
  };
  expect(await channel.deliver(event)).toEqual({ kind: "failed", code: "sink_denied" });
  expect(channel.attempts).toBe(0);
  expect(channel.cards).toEqual([]);
});
