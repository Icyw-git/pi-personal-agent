/**
 * NEXT-06 切片 3：已配对手机的本机回顾只读页面与 JSON 路由。
 *
 * 覆盖显式周期/来源/用途/上限、服务端派生尾随窗口、页面与 JSON 的私密
 * 展示边界、未知/重复参数拒绝、未登录与设备冻结失败关闭。全程使用合成
 * 账户、合成文本、fake WebAuthn 与临时数据根；不启动监听、不访问网络、
 * 不调用模型或连接器。
 */

import { afterEach, describe, expect, it } from "vitest";
import type { DevicePairingCompletion } from "../../src/contracts/device.js";
import { makeDeviceId, makePlanId } from "../../src/contracts/ids.js";
import type { LocalReviewView } from "../../src/contracts/review.js";
import { renderMobileReviewPage } from "../../src/application/mobilePage.js";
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
const ACCOUNT_ID = "synthetic_review_mobile";
const ACCOUNT_SUBJECT = "review-mobile@example.test";
const COMMITMENT_CANARY = "CANARY-NEXT06-MOBILE-COMMITMENT-2f4a";
const INBOX_CANARY = "CANARY-NEXT06-MOBILE-INBOX-7c19";
const FACT_CANARY = "CANARY-NEXT06-MOBILE-FACT-5b82";
const BASE_QUERY =
  "period=daily&sources=commitments&sources=inbox&sources=facts&sources=accounts&purpose=context_use";

const harnesses: Harness[] = [];
let requestCounter = 0;

afterEach(() => {
  while (harnesses.length > 0) {
    harnesses.pop()?.cleanup();
  }
});

function seedInbox(h: Harness, firstLine: string) {
  requestCounter += 1;
  return h.services.inbox.capturePrivate(h.actor, {
    request_id: `next06-mobile-req-${requestCounter}`,
    content: `${firstLine}\nnext: 合成下一动作`,
  });
}

function seedCommitment(h: Harness, title: string) {
  const item = seedInbox(h, title);
  const triaged = h.services.inbox.triage(h.actor, {
    inbox_item_id: item.inbox_item_id,
    expected_revision: item.revision,
  });
  const candidate = triaged.candidate;
  if (candidate === undefined) {
    throw new Error("commitment candidate missing");
  }
  return h.services.commitments.confirm(h.actor, {
    commitment_id: candidate.commitment_id,
    expected_revision: candidate.revision,
  });
}

function seedFact(h: Harness) {
  return h.services.facts.propose(h.actor, {
    kind: "preference",
    value: FACT_CANARY,
    source_trust: "inferred",
    source_revision: 1,
    generation: 1,
    source: { source_id: "synthetic-model", source_kind: "model_inferred" },
  });
}

function setup() {
  const h = createHarness({ webauthnVerifier: new Es256WebAuthnVerifier() });
  harnesses.push(h);
  seedCommitment(h, COMMITMENT_CANARY);
  seedInbox(h, INBOX_CANARY);
  seedFact(h);
  h.actionCenter.accounts.connectSynthetic(TEST_ACTOR, {
    account_id: ACCOUNT_ID,
    subject: ACCOUNT_SUBJECT,
    connector_id: "fake-email",
  });

  h.workbench.workbench.openSession(TEST_ACTOR, { code: TEST_UNLOCK_CODE });
  const pairing = h.workbench.workbench.beginDevicePairing(TEST_ACTOR, {
    label: "回顾手机 HTTP 测试设备",
  });
  const completion: DevicePairingCompletion =
    h.workbench.workbench.completeDevicePairing(TEST_ACTOR, {
      pairing_id: pairing.pairing_id,
      code: pairing.pairing_code,
      node_id: "node-review-http",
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
    inbox: h.services.inbox,
    commitments: h.services.commitments,
  });

  // 回顾窗口是半开区间 [start, end)；让合成条目全部早于请求时刻。
  h.clock.advanceMs(1000);
  return { h, completion, fixture, handler };
}

async function seedEmailReceipt(context: ReturnType<typeof setup>) {
  const prepared = context.h.actionCenter.actions.prepare(TEST_ACTOR, {
    account_id: ACCOUNT_ID,
    to: ["recipient@example.test"],
    cc: [],
    bcc: [],
    subject: "NEXT-06 合成回顾回执",
    body: "合成正文不离开私密库。",
    visibility: "private",
    attachments: [],
    expires_in_ms: 3_600_000,
  });
  const approval = context.h.actionCenter.actions.approve(TEST_ACTOR, {
    plan_id: prepared.view.plan.plan_id,
    expected_revision: prepared.view.plan.revision,
    nonce: prepared.approval_nonce,
  });
  const outcome = await context.h.actionCenter.actions.dispatch(TEST_ACTOR, {
    plan_id: prepared.view.plan.plan_id,
    expected_revision: approval.plan_revision + 1,
    approval_id: approval.approval_id,
    nonce: prepared.approval_nonce,
  });
  expect(outcome.receipt.verification).toBe("verified");
  return outcome.plan;
}

function request(
  path: string,
  init: {
    readonly method?: string | undefined;
    readonly body?: unknown;
    readonly cookie?: string | undefined;
    readonly origin?: string | undefined;
  } = {},
): Request {
  const headers = new Headers();
  if (init.cookie !== undefined) headers.set("cookie", init.cookie);
  if (init.origin !== undefined) headers.set("origin", init.origin);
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

describe("NEXT-06 手机回顾 HTTP 路由", () => {
  it("执行回执按动作类型打开对应台账", () => {
    const view: LocalReviewView = {
      generated_at: "2026-11-14T00:00:01.000Z",
      period: "daily",
      window: {
        start_at: "2026-11-13T00:00:01.000Z",
        end_at: "2026-11-14T00:00:01.000Z",
      },
      purpose: "reconcile",
      sources: [
        {
          source: "actions",
          total: 3,
          entries: [
            {
              kind: "actions",
              plan_id: makePlanId("plan_review_email"),
              safe_ref: "email-safe",
              revision: 1,
              action_type: "email.send",
              execution_state: "succeeded",
              verification: "verified",
              needs_attention: false,
              updated_at: "2026-11-13T12:00:00.000Z",
            },
            {
              kind: "actions",
              plan_id: makePlanId("plan_review_social"),
              safe_ref: "social-safe",
              revision: 1,
              action_type: "social.react",
              execution_state: "unknown",
              verification: "inconclusive",
              needs_attention: true,
              updated_at: "2026-11-13T12:01:00.000Z",
            },
            {
              kind: "actions",
              plan_id: makePlanId("plan_review_message"),
              safe_ref: "message-safe",
              revision: 1,
              action_type: "message.reply",
              execution_state: "succeeded",
              verification: "verified",
              needs_attention: false,
              updated_at: "2026-11-13T12:02:00.000Z",
            },
          ],
          truncated: false,
          counts: [],
          excluded_by_purpose: 0,
        },
      ],
      automation: {
        configured: false,
        state: "unregistered",
        schedule: null,
      },
      model: "none",
      external_effects: "none",
      model_calls: 0,
      connector_calls: 0,
    };

    const html = renderMobileReviewPage(view);
    expect(html).toContain("/mobile/ledger/email_action/email-safe/page");
    expect(html).toContain("/mobile/ledger/social_react/social-safe/page");
    expect(html).toContain("/mobile/ledger/message_send/message-safe/page");
    expect(html).not.toContain(
      "/mobile/ledger/email_action/social-safe/page",
    );
    expect(html).not.toContain(
      "/mobile/ledger/email_action/message-safe/page",
    );
  });

  it("JSON 按显式来源读取，窗口由注入时钟派生，事实值与账户主体不泄漏", async () => {
    const context = setup();
    const session = await login(context);

    const response = await context.handler.handle(
      request(`/mobile/review?${BASE_QUERY}`, { cookie: session.cookie }),
    );
    expect(response.status).toBe(200);
    const body = await jsonBody(response);
    const review = body.review as Record<string, unknown>;

    expect(review.model).toBe("none");
    expect(review.external_effects).toBe("none");
    expect(review.model_calls).toBe(0);
    expect(review.connector_calls).toBe(0);
    expect(review.period).toBe("daily");
    expect(review.purpose).toBe("context_use");
    expect(review.window).toEqual({
      start_at: "2026-11-13T00:00:01.000Z",
      end_at: "2026-11-14T00:00:01.000Z",
    });
    expect(
      (review.sources as readonly { source: string }[]).map(
        (summary) => summary.source,
      ),
    ).toEqual(["commitments", "inbox", "facts", "accounts"]);

    const serialized = JSON.stringify(body);
    expect(serialized).toContain(COMMITMENT_CANARY);
    expect(serialized).toContain(INBOX_CANARY);
    expect(serialized).toContain(ACCOUNT_ID);
    expect(serialized).not.toContain(FACT_CANARY);
    expect(serialized).not.toContain(ACCOUNT_SUBJECT);
    expect(serialized).not.toContain("synthetic-model");
    expect(context.h.channel.delivered).toHaveLength(0);
    expect(context.h.logLines.join("\n")).toContain("getDeviceLocalReview");
    expect(context.h.logLines.join("\n")).not.toContain(COMMITMENT_CANARY);
    expect(context.h.logLines.join("\n")).not.toContain(INBOX_CANARY);
    expect(context.h.logLines.join("\n")).not.toContain(FACT_CANARY);
  });

  it("每周窗口为七天尾随窗口，页面只含固定预设与只读展示", async () => {
    const context = setup();
    const session = await login(context);

    const response = await context.handler.handle(
      request(
        "/mobile/review/page?period=weekly&sources=commitments&sources=inbox&sources=facts&sources=accounts&purpose=triage",
        { cookie: session.cookie },
      ),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("no-store");
    const html = await response.text();
    expect(html).toContain('data-page="review"');
    expect(html).toContain("2026");
    expect(html).toContain("不调用模型、连接器或外部服务");
    expect(html).toContain("整理");
    expect(html).toContain("已确认");
    expect(html).toContain("用户明确提供");
    expect(html).toContain(COMMITMENT_CANARY);
    expect(html).toContain(INBOX_CANARY);
    expect(html).toContain(ACCOUNT_ID);
    expect(html).not.toContain(FACT_CANARY);
    expect(html).not.toContain(ACCOUNT_SUBJECT);
    expect(html).not.toContain("synthetic-model");
    expect(html).not.toContain("<form");
    expect(html).not.toContain("<button");
    expect(html).toContain("预设视图");
    expect(html).toContain(
      "/mobile/review/page?period=daily&amp;sources=commitments&amp;sources=inbox&amp;purpose=triage",
    );
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("user_explicit");
    expect(context.h.channel.delivered).toHaveLength(0);
  });

  it("事务与执行回执可从回顾直达，空查询使用每日预设", async () => {
    const context = setup();
    const plan = await seedEmailReceipt(context);
    context.h.clock.advanceMs(1);
    const session = await login(context);
    const commitment = context.h.store.read(
      (tx) => tx.listCommitments()[0],
    );
    const inboxItemId = commitment?.linked_inbox_item_ids[0];
    expect(inboxItemId).toBeDefined();

    const response = await context.handler.handle(
      request(
        "/mobile/review/page?period=daily&sources=commitments&sources=inbox&sources=actions&purpose=triage",
        { cookie: session.cookie },
      ),
    );
    expect(response.status).toBe(200);
    const html = await response.text();
    const inboxPath = `/mobile/inbox/${String(inboxItemId)}/page`;
    const actionPath =
      `/mobile/ledger/email_action/${encodeURIComponent(plan.safe_ref)}/page`;
    expect(html).toContain("每日回顾");
    expect(html).toContain("事务");
    expect(html).toContain("执行回执");
    expect(html).toContain(`href="${inboxPath}"`);
    expect(html).toContain(`href="${actionPath}"`);

    expect((await context.handler.handle(
      request(inboxPath, { cookie: session.cookie }),
    )).status).toBe(200);
    expect((await context.handler.handle(
      request(actionPath, { cookie: session.cookie }),
    )).status).toBe(200);

    const defaultPage = await context.handler.handle(
      request("/mobile/review/page", { cookie: session.cookie }),
    );
    expect(defaultPage.status).toBe(200);
    const defaultHtml = await defaultPage.text();
    expect(defaultHtml).toContain("每日回顾");
    expect(defaultHtml).toContain("收集箱");
    expect(defaultHtml).not.toContain("执行回执");
  });

  it("未知、缺失、重复与非法参数一律 400，并在读取前拒绝", async () => {
    const context = setup();
    const session = await login(context);
    const invalid = [
      `/mobile/review?period=daily&sources=inbox&purpose=triage&start_at=2026-11-13T00:00:00.000Z`,
      `/mobile/review?period=daily&sources=inbox`,
      `/mobile/review?period=daily&period=weekly&sources=inbox&purpose=triage`,
      `/mobile/review?period=monthly&sources=inbox&purpose=triage`,
      `/mobile/review?period=daily&purpose=triage`,
      `/mobile/review?period=daily&sources=inbox&sources=inbox&purpose=triage`,
      `/mobile/review?period=daily&sources=inbox&purpose=triage&limit_per_source=0`,
      `/mobile/review?period=daily&sources=inbox&purpose=triage&limit_per_source=abc`,
      `/mobile/review?period=daily&sources=inbox&purpose=triage&limit_per_source=1&limit_per_source=2`,
      `/mobile/review/page?period=daily&sources=inbox&purpose=triage&limit_per_source=51`,
      `/mobile/review?period=daily&sources=inbox&purpose=triage&action_types=course.submit`,
      `/mobile/review?period=daily&sources=actions&purpose=triage&action_types=course.submit&action_types=course.submit`,
      `/mobile/review?period=daily&sources=actions&purpose=triage&action_types=unknown`,
    ];
    for (const path of invalid) {
      const response = await context.handler.handle(
        request(path, { cookie: session.cookie }),
      );
      expect(response.status).toBe(400);
      const body = await jsonBody(response);
      expect(body.error).toMatchObject({ code: "invalid_request" });
      expect(JSON.stringify(body)).not.toContain(COMMITMENT_CANARY);
    }
    expect(context.h.logLines.join("\n")).not.toContain("getDeviceLocalReview");
  });

  it("未登录返回 401；设备冻结后两条回顾路由均 403", async () => {
    const context = setup();
    const session = await login(context);

    const anonymous = await context.handler.handle(
      request(`/mobile/review?${BASE_QUERY}`),
    );
    expect(anonymous.status).toBe(401);
    const anonymousBody = await jsonBody(anonymous);
    expect(anonymousBody.error).toMatchObject({ code: "unauthenticated" });
    expect(JSON.stringify(anonymousBody)).not.toContain(COMMITMENT_CANARY);

    const device = context.h.store.read((tx) =>
      tx.findDevice(makeDeviceId(context.completion.device_id)),
    );
    if (device === undefined) throw new Error("missing device");
    expect(
      context.h.workbench.feishu.handleInbound(context.h.controlActor, {
        message_id: "msg-next06-mobile-freeze",
        kind: "command",
        command: "device.freeze",
        target: {
          kind: "device",
          id: context.completion.device_id,
          expected_revision: device.revision,
        },
      }).disposition,
    ).toBe("applied");

    for (const path of [
      `/mobile/review?${BASE_QUERY}`,
      `/mobile/review/page?${BASE_QUERY}`,
    ]) {
      const response = await context.handler.handle(
        request(path, { cookie: session.cookie }),
      );
      expect(response.status).toBe(403);
      const body = await jsonBody(response);
      expect(body.error).toMatchObject({ code: "device_frozen" });
      expect(JSON.stringify(body)).not.toContain(COMMITMENT_CANARY);
    }
    expect(context.h.channel.delivered).toHaveLength(0);
  });

  it("回顾服务只接受已配对设备 actor，本机或自报 actor 不能调用设备入口", () => {
    const context = setup();
    const input = {
      period: "daily",
      window: {
        start_at: "2026-11-13T00:00:00.000Z",
        end_at: "2026-11-14T00:00:00.000Z",
      },
      sources: ["inbox"],
      purpose: "triage",
    };
    expect(() =>
      context.h.services.review.getDeviceReview(TEST_ACTOR, input),
    ).toThrow(/仅允许|设备/u);
    expect(() =>
      context.h.services.review.getDeviceReview(
        { actor_id: "self-claimed", surface: "paired_device", verified: true },
        input,
      ),
    ).toThrow(/仅允许|设备/u);
  });
});
