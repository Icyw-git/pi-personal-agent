/**
 * NEXT-11 切片3：消息发送台账的手机 HTTP 页面、挑战、批准与独立派发。
 *
 * 页面只在已配对设备的私密会话内展示最终正文、目标会话与摘要；JSON 不含
 * 批准 nonce 或账户主体引用。批准不调用消息连接器，派发是另一个明确请求；
 * 计划漂移或重放都必须零发送。
 *
 * 全程使用合成消息账户、fake 消息连接器、fake passkey/WebAuthn 与临时数据根。
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { ConnectorRegistry } from "../../src/application/connectorRegistry.js";
import { KeyedLock } from "../../src/application/keyedLock.js";
import { createMessageActionCenter } from "../../src/application/messageServices.js";
import { TailscaleMobileAccess } from "../../src/application/tailscaleMobileAccess.js";
import {
  createMobileHttpHandler,
  createMobileServices,
  createObservationIngestService,
  createWorkbenchServices,
} from "../../src/application/services.js";
import { Es256WebAuthnVerifier } from "../../src/adapters/webauthn/webAuthnVerifier.js";
import {
  FAKE_MESSAGE_MANIFEST,
  FAKE_MESSAGE_REPLY_MANIFEST,
  FakeMessageConnector,
} from "../../src/adapters/fake/fakeMessageConnector.js";
import {
  FAKE_MESSAGE_INBOUND_MANIFEST,
  fakeMessageInboundBinding,
} from "../../src/adapters/fake/fakeMessageInboundSource.js";
import { FakeNotificationChannel } from "../../src/adapters/fake/fakeNotificationChannel.js";
import type { DevicePairingCompletion, MessageDeviceApprovalPreview } from "../../src/contracts/device.js";
import { makeDeviceId, makePlanId } from "../../src/contracts/ids.js";
import { MOBILE_CSRF_HEADER } from "../../src/contracts/mobileHttp.js";
import { freezeDevice } from "../../src/domain/device.js";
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
const ACCOUNT_ID = "synthetic_message_mobile";
const BODY = "CANARY-NEXT11-MOBILE-BODY：周五下午在图书馆集合。";
const CONVERSATION_ID = "conversation_0001";
const CONVERSATION_VERSION = "conversation.v1";
const ORIGINAL_ID = "synthetic-mobile-original-message";
const ORIGINAL_BODY = "CANARY-NEXT11-MOBILE-ORIGINAL";
const REPLY_BODY = "收到。\n  周五见。";

const harnesses: Harness[] = [];

afterEach(() => {
  while (harnesses.length > 0) {
    harnesses.pop()?.cleanup();
  }
});

/**
 * 通过组合根把设备批准和只读核对接到同一个合成消息中心。
 */
function setup({ replyEnabled = false, tailscale = false } = {}) {
  const verifier = new Es256WebAuthnVerifier();
  const h = createHarness({ webauthnVerifier: verifier });
  harnesses.push(h);
  const registry = new ConnectorRegistry([
    FAKE_MESSAGE_INBOUND_MANIFEST,
    replyEnabled ? FAKE_MESSAGE_REPLY_MANIFEST : FAKE_MESSAGE_MANIFEST,
  ]);
  const connector = new FakeMessageConnector();
  const channel = new FakeNotificationChannel();
  const lock = new KeyedLock();
  const center = createMessageActionCenter({
    deps: h.deps,
    connector,
    registry,
    channel,
    lock,
  });
  center.accounts.connectSynthetic(TEST_ACTOR, {
    account_id: ACCOUNT_ID,
    subject: "message-mobile@example.test",
    connector_id: "fake-message",
  });
  const workbench = createWorkbenchServices({
    deps: h.deps,
    services: h.services,
    actionCenter: h.actionCenter,
    scheduler: h.scheduler,
    passkeyAuthenticator: h.authenticator,
    unlockCode: TEST_UNLOCK_CODE,
    webauthnVerifier: verifier,
    message: center.messages,
  });

  workbench.workbench.openSession(TEST_ACTOR, { code: TEST_UNLOCK_CODE });
  const pairing = workbench.workbench.beginDevicePairing(TEST_ACTOR, {
    label: "消息手机 HTTP 测试设备",
  });
  const pairingInput = { pairing_id: pairing.pairing_id, code: pairing.pairing_code, node_id: "node-message-http" };
  const peer = tailscale ? { node_id: pairingInput.node_id, user_id: "9123" } : undefined;
  const completion: DevicePairingCompletion = peer === undefined
    ? workbench.workbench.completeDevicePairing(TEST_ACTOR, pairingInput)
    : workbench.workbench.completeTailscalePairing(TEST_ACTOR, pairingInput, peer);
  const fixture = createKeyFixture();
  if (peer === undefined) {
    const registration = workbench.workbench.beginWebAuthnRegistration(TEST_ACTOR, { device_id: completion.device_id });
    workbench.workbench.completeWebAuthnRegistration(TEST_ACTOR, {
      challenge_id: registration.challenge_id,
      ...registrationResponse(fixture, {
        challenge: registration.challenge, origin: registration.origin, rpId: registration.rp_id,
      }),
    });
  }

  const services = createMobileServices({
    deps: h.deps,
    verifier,
    origin: ORIGIN,
    rpId: RP_ID,
  });
  const http = createMobileHttpHandler({
    services,
    tailscale: peer === undefined ? undefined : new TailscaleMobileAccess(h.deps, services.http, ORIGIN, completion.device_id, peer),
    deviceApprovals: workbench.deviceApprovals,
    drafts: h.actionCenter.drafts,
    ledger: workbench.mobileLedger,
    review: h.services.review,
  });
  const handler = { handle: (req: Request) => http.handle(req, peer) };
  return { h, center, connector, completion, fixture, handler, registry, channel, lock, tailscale };
}

function prepare(context: ReturnType<typeof setup>) {
  return context.center.messages.prepare(TEST_ACTOR, {
    account_id: ACCOUNT_ID,
    platform: "fake-message",
    conversation_id: CONVERSATION_ID,
    conversation_version: CONVERSATION_VERSION,
    visibility: "private",
    body: BODY,
    expires_in_ms: 600_000,
  });
}

function request(
  path: string,
  init: {
    readonly method?: string | undefined;
    readonly body?: unknown;
    readonly cookie?: string | undefined;
    readonly csrf?: string | undefined;
    readonly origin?: string | undefined;
    readonly view?: string | undefined;
  } = {},
): Request {
  const headers = new Headers();
  if (init.cookie !== undefined) headers.set("cookie", init.cookie);
  if (init.csrf !== undefined) headers.set(MOBILE_CSRF_HEADER, init.csrf);
  if (init.origin !== undefined) headers.set("origin", init.origin);
  if (init.view !== undefined) headers.set("x-pi-view", init.view);
  if (init.body !== undefined) {
    headers.set("content-type", "application/json");
  }
  return new Request(`${ORIGIN}${path}`, {
    method: init.method ?? "GET",
    headers,
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  });
}

async function jsonBody(response: Response): Promise<Record<string, unknown>> {
  return (await response.json()) as Record<string, unknown>;
}

function cookieOf(response: Response): string {
  return (response.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
}

async function login(
  context: ReturnType<typeof setup>,
): Promise<{ readonly cookie: string; readonly csrf: string }> {
  if (context.tailscale) {
    const loggedIn = await context.handler.handle(request("/mobile/tailscale/session", { method: "POST", origin: ORIGIN }));
    expect(loggedIn.status).toBe(200);
    const cookie = cookieOf(loggedIn);
    const home = await context.handler.handle(request("/mobile", { cookie }));
    const csrf = (await home.text()).match(/name="pi-csrf" content="([^"]+)"/u)?.[1];
    if (csrf === undefined) throw new Error("Missing Tailscale session CSRF token");
    return { cookie, csrf };
  }
  const begin = await context.handler.handle(
    request("/mobile/login/begin", {
      method: "POST",
      body: { device_id: context.completion.device_id },
      origin: ORIGIN,
    }),
  );
  expect(begin.status).toBe(200);
  const ticket = await jsonBody(begin);
  const complete = await context.handler.handle(
    request("/mobile/login/complete", {
      method: "POST",
      origin: ORIGIN,
      body: {
        challenge_id: ticket.challenge_id,
        ...assertionForChallenge(context.fixture, {
          challenge: String(ticket.challenge),
          origin: String(ticket.origin),
          rpId: String(ticket.rp_id),
          signCount: 1,
        }),
      },
    }),
  );
  expect(complete.status).toBe(200);
  const session = await jsonBody(complete);
  return {
    cookie: cookieOf(complete),
    csrf: String(session.csrf_token),
  };
}

function currentPlan(context: ReturnType<typeof setup>, planId: string) {
  const plan = context.h.deps.store.read((tx) =>
    tx.findMessageSendPlan(makePlanId(planId)),
  );
  if (plan === undefined) {
    throw new Error("missing message plan");
  }
  return plan;
}

function dispatchCount(context: ReturnType<typeof setup>): number {
  return context.h.deps.store.read((tx) => tx.countMessageSendDispatches());
}

function prepareReply(context: ReturnType<typeof setup>) {
  const binding = fakeMessageInboundBinding({ binding_id: "mobile-reply-inbound", scope_id: ACCOUNT_ID });
  const ingest = createObservationIngestService(context.h.deps, context.registry, [binding]);
  const receive = (eventId: string, revision: number) => ingest.ingest(binding.binding_id, {
    event_id: eventId,
    event_type: "message.received",
    object_id: CONVERSATION_ID,
    object_revision: revision,
    observed_at: context.h.clock.now(),
    body: ORIGINAL_BODY,
  });
  const original = receive(ORIGINAL_ID, 1);
  const plan = context.center.messages.prepareReply(TEST_ACTOR, {
    account_id: ACCOUNT_ID,
    in_reply_to_message_id: ORIGINAL_ID,
    body: REPLY_BODY,
    expires_in_ms: 600_000,
  });
  return { original, plan, receive };
}

async function openReply(context: ReturnType<typeof setup>, planId: string) {
  const session = await login(context);
  const base = `/mobile/message/plans/${encodeURIComponent(planId)}`;
  const get = (path: string) => context.handler.handle(request(path, session));
  const post = (path: string, body: unknown, view?: string) => context.handler.handle(request(path, {
    method: "POST", ...session, origin: ORIGIN, body, view,
  }));
  const challenge = async (path = base) => {
    const response = await post(`${path}/challenge`, {});
    expect(response.status).toBe(200);
    const { preview } = (await jsonBody(response)) as {
      preview: MessageDeviceApprovalPreview & { readonly confirmation?: string };
    };
    return { preview, input: {
      challenge_id: preview.challenge_id,
      expected_revision: preview.plan_revision,
      ...(context.tailscale ? { confirmation: preview.confirmation } : assertionForChallenge(context.fixture, {
        challenge: Buffer.from(preview.challenge_digest, "hex").toString("base64url"),
        origin: ORIGIN,
        rpId: RP_ID,
        signCount: 2,
      })),
    } };
  };
  return { base, get, post, challenge };
}

describe("NEXT-11 手机单条纯文本回复", () => {
  it.each([
    { verification: "verified", tailscale: false },
    { verification: "mismatch", tailscale: false },
    { verification: "verified", tailscale: true },
  ] as const)("回执丢失后只读核对为 $verification（Tailscale $tailscale）", async ({ verification, tailscale }) => {
    const context = setup({ replyEnabled: true, tailscale });
    const { plan } = prepareReply(context);
    const { base, get, post, challenge } = await openReply(context, plan.plan_id);
    const { h, connector } = context;
    const expectedView = {
      in_reply_to_message_id: ORIGINAL_ID,
      target: { conversation_id: CONVERSATION_ID, conversation_version: "1" },
      body: REPLY_BODY,
    };

    const anonymous = await context.handler.handle(request(`${base}/page`));
    expect(anonymous.status).toBe(401);
    expect(await anonymous.text()).not.toContain(ORIGINAL_ID);
    const page = await get(`${base}/page`);
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain("message.reply");
    expect(html).toContain(ORIGINAL_ID);
    expect(html).toContain(CONVERSATION_ID);
    expect(html).toContain(`<pre>\n${REPLY_BODY}</pre>`);
    expect(html).not.toContain(ORIGINAL_BODY);
    expect((await jsonBody(await get(base))).plan).toMatchObject({
      action_type: "message.reply", view: expectedView,
    });
    const pending = JSON.stringify(await jsonBody(await get("/mobile/pending")));
    expect(pending).toContain('"action_type":"message.reply"');
    expect((await post(`${base}/dispatch`, { expected_revision: plan.revision })).status).toBe(409);

    const send = prepare(context);
    const sendPath = `/mobile/message/plans/${encodeURIComponent(send.plan_id)}`;
    const sendChallenge = await challenge(sendPath);
    expect((await post(`${base}/approve`, sendChallenge.input)).status).toBe(409);
    const replyChallenge = await challenge();
    expect(replyChallenge.preview.view).toMatchObject(expectedView);
    const approval = await post(`${base}/approve`, replyChallenge.input, "message-plan");
    expect(approval.status).toBe(200);
    const approvalHtml = (await jsonBody(approval)).plan_html;
    expect(approvalHtml).toEqual(expect.stringContaining('name="pi-dispatch-ready" content="1"'));
    expect(approvalHtml).toEqual(expect.stringContaining(`name="pi-plan-id" content="${plan.plan_id}"`));
    const approved = currentPlan(context, plan.plan_id);
    expect(currentPlan(context, send.plan_id).state).toBe("prepared");
    expect(dispatchCount(context)).toBe(0);
    expect(connector.replies).toHaveLength(0);
    expect(connector.queryCount).toBe(0);

    const reply = connector.reply.bind(connector);
    vi.spyOn(connector, "reply").mockImplementationOnce(async (input) => {
      expect(h.store.read((tx) => tx.findMessageSendDispatchByPlan(plan.plan_id)?.state)).toBe("dispatching");
      expect(currentPlan(context, plan.plan_id).approval?.consumed_at).toBeDefined();
      await reply(input);
      throw new Error("synthetic reply response lost");
    });
    const dispatch = await post(`${base}/dispatch`, { expected_revision: approved.revision }, "message-plan");
    expect(dispatch.status).toBe(200);
    const dispatchBody = await jsonBody(dispatch);
    expect(dispatchBody.dispatch).toMatchObject({ state: "unknown" });
    expect(dispatchBody.plan_html).toEqual(expect.stringContaining('id="pi-plan-receipt"'));
    expect(dispatchBody.plan_html).not.toEqual(expect.stringContaining('id="pi-dispatch"'));
    expect(connector.replies).toEqual([expect.objectContaining({
      target: plan.target,
      payload: { kind: "message.reply", in_reply_to_message_id: ORIGINAL_ID, body: REPLY_BODY },
    })]);
    expect(connector.queryCount).toBe(0);

    const receiptPage = await get(`${base}/page`);
    expect(receiptPage.status).toBe(200);
    const receiptHtml = await receiptPage.text();
    expect(receiptHtml).toContain("执行回执");
    expect(receiptHtml).toContain("发送结果待核验");
    expect(receiptHtml).toContain("暂无法核验");
    expect(receiptHtml).toContain(
      `data-reconcile data-ledger="message_send" data-record="${plan.plan_id}"`,
    );
    expect(receiptHtml).not.toContain('id="pi-dispatch"');
    expect(receiptHtml).not.toContain("当前没有本设备可用的批准");
    expect((await jsonBody(await get(base))).plan).toMatchObject({
      receipt: {
        dispatch_state: "unknown",
        verification: "inconclusive",
        needs_attention: true,
      },
    });

    const ledgerHtml = await (await get("/mobile/ledger")).text();
    expect(ledgerHtml).toContain(`data-reconcile data-ledger="message_send" data-record="${plan.plan_id}"`);
    const ledgerPath = `/mobile/ledger/message_send/${encodeURIComponent(plan.safe_ref)}/page`;
    expect(await (await get(ledgerPath)).text()).toContain(ORIGINAL_ID);
    if (verification === "mismatch") {
      connector.queueQuery({ kind: "found", in_reply_to_message_id: "different-original" });
    }
    const reconciled = await post("/mobile/ledger/reconcile", {
      ledger: "message_send", record_id: plan.plan_id,
    }, "message-plan");
    expect(reconciled.status).toBe(200);
    const reconcileBody = await jsonBody(reconciled);
    expect(reconcileBody.result).toMatchObject({ outcome: "reconciled", verification });
    expect(reconcileBody.plan_html).toEqual(expect.stringContaining(
      verification === "verified" ? "已核验" : "核验结果不一致",
    ));
    expect(reconcileBody.plan_html).not.toEqual(expect.stringContaining(ORIGINAL_BODY));
    expect(connector.queries).toEqual([expect.objectContaining({ operation_id: plan.operation_id, target: plan.target })]);
    expect((await post(`${base}/dispatch`, { expected_revision: currentPlan(context, plan.plan_id).revision })).status)
      .toBe(409);
    expect(connector.replies).toHaveLength(1);
    expect(connector.sendCount).toBe(0);
    expect(dispatchCount(context)).toBe(1);

    const reconciledPage = await get(`${base}/page`);
    expect(reconciledPage.status).toBe(200);
    const reconciledHtml = await reconciledPage.text();
    expect(reconciledHtml).toContain(
      verification === "verified" ? "已核验" : "核验结果不一致",
    );
    expect(reconciledHtml.includes('data-reconcile data-ledger="message_send"')).toBe(
      verification === "mismatch",
    );
    expect(reconciledHtml).not.toContain('id="pi-dispatch"');

    await context.center.notifications.relay(TEST_ACTOR, {});
    expect(context.channel.delivered.length).toBeGreaterThan(0);
    const safe = [pending, ledgerHtml, ...h.logLines, JSON.stringify({
      dispatch: dispatchBody.dispatch, result: reconcileBody.result, delivered: context.channel.delivered,
    })].join("\n");
    for (const value of [ORIGINAL_ID, ORIGINAL_BODY, CONVERSATION_ID, "周五见。"]) {
      expect(safe).not.toContain(value);
    }
  });

  it.each(["approve", "dispatch"] as const)("原消息或会话变化后在 %s 阶段零派发", async (stage) => {
    const context = setup({ replyEnabled: true });
    const { original, plan, receive } = prepareReply(context);
    const { base, post, challenge } = await openReply(context, plan.plan_id);
    const { input } = await challenge();
    if (stage === "dispatch") {
      expect((await post(`${base}/approve`, input)).status).toBe(200);
      receive("synthetic-new-conversation-revision", 2);
    } else {
      context.h.services.forget.forget(TEST_ACTOR, {
        target_kind: "inbox_item", target_id: original.inbox_item_id,
        expected_revision: 1, mode: "stop_use",
      });
    }
    const before = currentPlan(context, plan.plan_id);
    const response = await post(`${base}/${stage}`, stage === "approve"
      ? input : { expected_revision: before.revision });
    expect(response.status).toBe(409);
    expect((await jsonBody(response)).error).toMatchObject({
      code: stage === "approve" ? "precondition_failed" : "payload_digest_mismatch",
    });
    expect(currentPlan(context, plan.plan_id)).toStrictEqual(before);
    expect(dispatchCount(context)).toBe(0);
    expect(context.connector.replies).toHaveLength(0);
    expect(context.connector.sendCount).toBe(0);
  });

  it("HTTP 已受理派发，设备在账户锁内被冻结时仍不写意图", async () => {
    const context = setup({ replyEnabled: true });
    const { h, lock, completion, connector } = context;
    const { plan } = prepareReply(context);
    const { base, post, challenge } = await openReply(context, plan.plan_id);
    const { input } = await challenge();
    expect((await post(`${base}/approve`, input)).status).toBe(200);
    const approved = currentPlan(context, plan.plan_id);

    const run = lock.run.bind(lock);
    vi.spyOn(lock, "run").mockImplementationOnce((key, action) => run(key, async () => {
      h.store.transaction((tx) => {
        const device = tx.findDevice(completion.device_id);
        if (device === undefined) throw new Error("missing paired device");
        tx.updateDevice(freezeDevice(device, device.revision, h.clock.now()), device.revision);
      });
      return action();
    }));
    const response = await post(`${base}/dispatch`, { expected_revision: approved.revision });
    expect(response.status).toBe(403);
    expect((await jsonBody(response)).error).toMatchObject({ code: "device_frozen" });
    expect(currentPlan(context, plan.plan_id)).toStrictEqual(approved);
    expect(dispatchCount(context)).toBe(0);
    expect(connector.replies).toHaveLength(0);
  });
});

describe("NEXT-11 消息手机 HTTP 路由", () => {
  it("AUDIT-15: message approval binds the URL plan without consuming another plan's assertion", async () => {
    const context = setup();
    const { h } = context;
    const planA = prepare(context);
    const planB = prepare(context);
    expect(planA.plan_id).not.toBe(planB.plan_id);
    const session = await login(context);
    const post = (planId: string, action: string, body: unknown) =>
      context.handler.handle(request(`/mobile/message/plans/${planId}/${action}`, {
        method: "POST",
        ...session,
        origin: ORIGIN,
        body,
      }));
    const assertion = async (planId: string, signCount: number) => {
      const response = await post(planId, "challenge", {});
      expect(response.status).toBe(200);
      const preview = (await jsonBody(response)).preview as {
        readonly challenge_id: string;
        readonly plan_revision: number;
        readonly challenge_digest: string;
      };
      return {
        challenge_id: preview.challenge_id,
        expected_revision: preview.plan_revision,
        ...assertionForChallenge(context.fixture, {
          challenge: Buffer.from(preview.challenge_digest, "hex").toString("base64url"),
          origin: ORIGIN,
          rpId: RP_ID,
          signCount,
        }),
      };
    };
    const assertionA = await assertion(planA.plan_id, 3);
    const assertionB = await assertion(planB.plan_id, 2);
    const snapshot = () => h.store.read((tx) => {
      const device = tx.findDevice(makeDeviceId(context.completion.device_id));
      if (device?.credential_ref === undefined) throw new Error("missing credential");
      const credential = tx.getObject(device.credential_ref);
      return {
        plans: [planA, planB].map((plan) => tx.findMessageSendPlan(makePlanId(plan.plan_id))),
        challenges: tx.listApprovalChallengesForDevice(device.device_id).map((challenge) => ({
          challenge,
          digest: tx.getObject(challenge.challenge_digest_ref),
          payloadDigest: tx.getObject(challenge.payload_digest_ref),
          nonce: tx.getObject(challenge.nonce_ref),
        })),
        device,
        credential,
        signCount: (JSON.parse(credential.content) as { readonly sign_count: number }).sign_count,
        objectCount: tx.countObjects(),
      };
    });
    const assertNoDispatch = () => {
      expect(context.connector.sendCount).toBe(0);
      expect(context.connector.queryCount).toBe(0);
      expect(dispatchCount(context)).toBe(0);
    };
    const before = snapshot();
    expect(before.signCount).toBe(1);
    expect(before.challenges).toHaveLength(2);
    const crossed = await post(planA.plan_id, "approve", assertionB);
    expect.soft(crossed.status).toBe(409);
    expect.soft((await jsonBody(crossed)).error).toMatchObject({ code: "precondition_failed" });
    expect.soft(snapshot()).toStrictEqual(before);
    assertNoDispatch();

    const approvedB = await post(planB.plan_id, "approve", assertionB);
    expect(approvedB.status).toBe(200);
    expect((await jsonBody(approvedB)).approval).toMatchObject({ plan_id: planB.plan_id });
    const afterB = snapshot();
    expect(afterB.signCount).toBe(2);
    expect(afterB.plans[0]).toStrictEqual(before.plans[0]);
    const approvedA = await post(planA.plan_id, "approve", assertionA);
    expect(approvedA.status).toBe(200);
    expect((await jsonBody(approvedA)).approval).toMatchObject({ plan_id: planA.plan_id });
    expect(snapshot().signCount).toBe(3);
    assertNoDispatch();
  });

  it.each([false, true])("页面展示私密字段，批准后独立派发只发送一次（Tailscale %s）", async (tailscale) => {
    const context = setup({ tailscale });
    const plan = prepare(context);
    const session = await login(context);
    const base = `/mobile/message/plans/${encodeURIComponent(plan.plan_id)}`;
    const account = context.h.deps.store.read((tx) =>
      tx.findAccount(ACCOUNT_ID),
    );
    if (account === undefined) {
      throw new Error("missing synthetic message account");
    }
    const subjectObjectId = account.subject_ref.object_id;

    const page = await context.handler.handle(
      request(`${base}/page`, { cookie: session.cookie }),
    );
    expect(page.status).toBe(200);
    const pageHtml = await page.text();
    expect(pageHtml).toContain('data-page="message-plan"');
    expect(pageHtml).toContain(plan.plan_id);
    expect(pageHtml).toContain(BODY);
    expect(pageHtml).toContain(CONVERSATION_ID);
    expect(pageHtml).toContain("<h1>确认发送消息</h1>");
    expect(pageHtml).toContain(
      "合成消息平台 · 会话 · 可见范围 仅自己",
    );
    expect(pageHtml).toContain(`name="pi-plan-path" content="${base}"`);
    expect(pageHtml).toContain('name="pi-dispatch-ready" content="0"');
    expect(pageHtml).toContain("批准只签发计划批准");
    expect(pageHtml).not.toContain("<script>");
    expect(pageHtml).not.toContain(subjectObjectId);
    expect(context.connector.sendCount).toBe(0);

    const detail = await context.handler.handle(
      request(base, { cookie: session.cookie }),
    );
    expect(detail.status).toBe(200);
    const detailBody = await jsonBody(detail);
    expect(detailBody.plan).toMatchObject({
      ledger: "message_send",
      plan_id: plan.plan_id,
      revision: 1,
      action_type: "message.send",
      state: "prepared",
      dispatch_requires_separate_request: true,
      view: {
        plan_id: plan.plan_id,
        platform: "fake-message",
        target: {
          conversation_kind: "conversation",
          conversation_id: CONVERSATION_ID,
          conversation_version: CONVERSATION_VERSION,
        },
        visibility: "private",
        body: BODY,
        payload_digest: plan.payload_digest,
      },
    });
    const detailText = JSON.stringify(detailBody);
    expect(detailText).not.toContain(subjectObjectId);
    expect(detailText).not.toContain("nonce");

    const challenge = await context.handler.handle(
      request(`${base}/challenge`, {
        method: "POST",
        cookie: session.cookie,
        csrf: session.csrf,
        origin: ORIGIN,
        body: {},
      }),
    );
    expect(challenge.status).toBe(200);
    const challengeBody = await jsonBody(challenge);
    const preview = challengeBody.preview as {
      readonly ledger: string;
      readonly subject_kind: string;
      readonly challenge_id: string;
      readonly plan_revision: number;
      readonly challenge_digest: string;
      readonly confirmation?: string;
    };
    expect(preview.ledger).toBe("message_send");
    expect(preview.subject_kind).toBe("message_send");
    expect(preview.plan_revision).toBe(1);
    expect(preview.challenge_digest).toHaveLength(64);
    expect(JSON.stringify(challengeBody)).not.toContain(subjectObjectId);

    const challengedPage = await context.handler.handle(
      request(`${base}/page`, { cookie: session.cookie }),
    );
    expect(challengedPage.status).toBe(200);
    const challengedHtml = await challengedPage.text();
    const technicalStart = challengedHtml.indexOf(
      "<summary>技术信息</summary>",
    );
    expect(challengedHtml).toContain("设备确认等待中");
    expect(technicalStart).toBeGreaterThan(-1);
    expect(challengedHtml.indexOf(preview.challenge_id)).toBeGreaterThan(
      technicalStart,
    );

    const approve = await context.handler.handle(
      request(`${base}/approve`, {
        method: "POST",
        cookie: session.cookie,
        csrf: session.csrf,
        origin: ORIGIN,
        body: {
          challenge_id: preview.challenge_id,
          expected_revision: preview.plan_revision,
          ...(tailscale ? { confirmation: preview.confirmation } : assertionForChallenge(context.fixture, {
            challenge: Buffer.from(
              preview.challenge_digest,
              "hex",
            ).toString("base64url"),
            origin: ORIGIN,
            rpId: RP_ID,
            signCount: 2,
          })),
        },
      }),
    );
    expect(approve.status).toBe(200);
    const approvalBody = await jsonBody(approve);
    expect(approvalBody.approval).toMatchObject({
      ledger: "message_send",
      plan_id: plan.plan_id,
      revision: 2,
      approver_device_id: context.completion.device_id,
    });
    // 批准只签发计划；发送与派发记录都必须为零。
    expect(context.connector.sendCount).toBe(0);
    expect(context.connector.queryCount).toBe(0);
    expect(dispatchCount(context)).toBe(0);

    const approvedPage = await context.handler.handle(
      request(`${base}/page`, { cookie: session.cookie }),
    );
    expect(approvedPage.status).toBe(200);
    const approvedHtml = await approvedPage.text();
    expect(approvedHtml).toContain('name="pi-dispatch-ready" content="1"');
    expect(approvedHtml).toContain("已在本设备批准");
    expect(approvedHtml).not.toContain("已批准：revision");
    expect(approvedHtml).not.toContain('name="pi-approval-id"');
    const approvedPlan = currentPlan(context, plan.plan_id);
    if (approvedPlan.approval?.nonce_ref === undefined) {
      throw new Error("missing message approval nonce");
    }
    expect(approvedHtml).not.toContain(
      approvedPlan.approval.nonce_ref.object_id,
    );

    const dispatch = await context.handler.handle(
      request(`${base}/dispatch`, {
        method: "POST",
        cookie: session.cookie,
        csrf: session.csrf,
        origin: ORIGIN,
        body: { expected_revision: 2 },
      }),
    );
    expect(dispatch.status).toBe(200);
    const dispatchBody = await jsonBody(dispatch);
    expect(dispatchBody.dispatch).toMatchObject({
      ledger: "message_send",
      plan_id: plan.plan_id,
      state: "succeeded",
      verification: "verified",
    });
    expect(context.connector.sendCount).toBe(1);
    expect(context.connector.queryCount).toBe(1);
    expect(dispatchCount(context)).toBe(1);

    const resultPage = await context.handler.handle(
      request(`${base}/page`, { cookie: session.cookie }),
    );
    expect(resultPage.status).toBe(200);
    const resultHtml = await resultPage.text();
    expect(resultHtml).toContain("执行回执");
    expect(resultHtml).toContain("发送请求已结算 · 已核验");
    expect(resultHtml).not.toContain('id="pi-dispatch"');

    // 旧 revision 先被 CAS 拒绝。
    const staleReplay = await context.handler.handle(
      request(`${base}/dispatch`, {
        method: "POST",
        cookie: session.cookie,
        csrf: session.csrf,
        origin: ORIGIN,
        body: { expected_revision: 2 },
      }),
    );
    expect(staleReplay.status).toBe(409);

    // 当前 revision 重放时计划已收敛，仍不得再次发送。
    const replay = await context.handler.handle(
      request(`${base}/dispatch`, {
        method: "POST",
        cookie: session.cookie,
        csrf: session.csrf,
        origin: ORIGIN,
        body: { expected_revision: currentPlan(context, plan.plan_id).revision },
      }),
    );
    expect(replay.status).toBe(409);
    expect((await jsonBody(replay)).error).toMatchObject({
      code: "action_already_dispatched",
    });
    expect(context.connector.sendCount).toBe(1);
    expect(context.connector.queryCount).toBe(1);
    expect(dispatchCount(context)).toBe(1);
  });

  it("批准后目标会话漂移时零发送，并可从台账安全引用打开详情", async () => {
    const context = setup();
    const plan = prepare(context);
    const session = await login(context);
    const base = `/mobile/message/plans/${encodeURIComponent(plan.plan_id)}`;

    const challenge = await context.handler.handle(
      request(`${base}/challenge`, {
        method: "POST",
        cookie: session.cookie,
        csrf: session.csrf,
        origin: ORIGIN,
        body: {},
      }),
    );
    const preview = (await jsonBody(challenge)).preview as {
      readonly challenge_id: string;
      readonly plan_revision: number;
      readonly challenge_digest: string;
    };
    const approve = await context.handler.handle(
      request(`${base}/approve`, {
        method: "POST",
        cookie: session.cookie,
        csrf: session.csrf,
        origin: ORIGIN,
        body: {
          challenge_id: preview.challenge_id,
          expected_revision: preview.plan_revision,
          ...assertionForChallenge(context.fixture, {
            challenge: Buffer.from(
              preview.challenge_digest,
              "hex",
            ).toString("base64url"),
            origin: ORIGIN,
            rpId: RP_ID,
            signCount: 2,
          }),
        },
      }),
    );
    expect(approve.status).toBe(200);

    const safeRef = plan.safe_ref;
    if (safeRef === undefined) {
      throw new Error("missing message safe ref");
    }
    // 台账安全引用在计划仍一致时可直接打开私密详情页。
    const ledgerPage = await context.handler.handle(
      request(
        `/mobile/ledger/message_send/${encodeURIComponent(safeRef)}/page`,
        { cookie: session.cookie },
      ),
    );
    expect(ledgerPage.status).toBe(200);
    const ledgerHtml = await ledgerPage.text();
    expect(ledgerHtml).toContain('data-page="message-plan"');
    expect(ledgerHtml).toContain(plan.plan_id);
    expect(context.connector.sendCount).toBe(0);

    // 模拟存储被篡改/迁移错误：目标会话版本变了但 revision 未变。
    const approved = currentPlan(context, plan.plan_id);
    context.h.deps.store.transaction((tx) => {
      tx.updateMessageSendPlan(
        {
          ...approved,
          target: { ...approved.target, conversation_version: "conversation.v2" },
        },
        approved.revision,
      );
    });

    const dispatch = await context.handler.handle(
      request(`${base}/dispatch`, {
        method: "POST",
        cookie: session.cookie,
        csrf: session.csrf,
        origin: ORIGIN,
        body: { expected_revision: approved.revision },
      }),
    );
    expect(dispatch.status).toBe(409);
    expect((await jsonBody(dispatch)).error).toMatchObject({
      code: "payload_digest_mismatch",
    });
    expect(context.connector.sendCount).toBe(0);
    expect(context.connector.queryCount).toBe(0);
    expect(dispatchCount(context)).toBe(0);

    // 计划与载荷摘要仍不一致时，详情页也失败关闭而不是展示漂移后的正文。
    const driftedPage = await context.handler.handle(
      request(
        `/mobile/ledger/message_send/${encodeURIComponent(safeRef)}/page`,
        { cookie: session.cookie },
      ),
    );
    expect(driftedPage.status).toBe(409);
    expect((await jsonBody(driftedPage)).error).toMatchObject({
      code: "payload_digest_mismatch",
    });
  });

  it("未登录返回 401，缺少 CSRF 的挑战返回 403", async () => {
    const context = setup();
    const plan = prepare(context);
    const base = `/mobile/message/plans/${encodeURIComponent(plan.plan_id)}`;

    const anonymous = await context.handler.handle(request(`${base}/page`));
    expect(anonymous.status).toBe(401);

    const session = await login(context);
    const noCsrf = await context.handler.handle(
      request(`${base}/challenge`, {
        method: "POST",
        cookie: session.cookie,
        origin: ORIGIN,
        body: {},
      }),
    );
    expect(noCsrf.status).toBe(403);
    expect(context.connector.sendCount).toBe(0);
  });

  it("待处理合并消息计划，并在首页生成消息详情链接且不含正文", async () => {
    const context = setup();
    const plan = prepare(context);
    const session = await login(context);

    const pending = await context.handler.handle(
      request("/mobile/pending", { cookie: session.cookie }),
    );
    expect(pending.status).toBe(200);
    const body = await jsonBody(pending);
    const items = (body.pending as { items: readonly Record<string, unknown>[] })
      .items;
    expect(items.find((item) => item.ledger === "message_send")).toMatchObject({
      plan_id: plan.plan_id,
      action_type: "message.send",
      pending_kind: "approval",
      effect: "approve_plan_only",
      needs_attention: false,
    });
    const pendingJson = JSON.stringify(body);
    expect(pendingJson).not.toContain(BODY);
    expect(pendingJson).not.toContain(CONVERSATION_ID);

    const home = await context.handler.handle(
      request("/mobile", { cookie: session.cookie }),
    );
    expect(home.status).toBe(200);
    const html = await home.text();
    expect(html).toContain(
      `/mobile/message/plans/${encodeURIComponent(plan.plan_id)}/page`,
    );
    expect(html).not.toContain(BODY);
    expect(context.connector.sendCount).toBe(0);
  });
});
