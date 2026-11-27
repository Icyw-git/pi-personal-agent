/**
 * M1-c-2 L0：飞书回调 HTTP 边缘。
 *
 * 覆盖签名（SHA-256 拼接）、时间窗、nonce 重放、大小/方法/路径/媒体类型、
 * challenge 回显、加密事件受理与 event_id 去重、非法 UTF-8、未配置
 * Encrypt Key 时回退 Verification Token，以及正文 canary 不入应答/日志。
 * 全部使用合成配置，不建监听、不访问网络、不读证书。
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import type { FeishuHttpEdge } from "../../src/application/feishuHttpEdge.js";
import {
  createFeishuHttpEdge,
  createFeishuInboundService,
} from "../../src/application/services.js";
import { FEISHU_EDGE_PATH } from "../../src/contracts/feishuEdge.js";
import {
  FEISHU_TEST_CONFIG,
  FEISHU_TEXT_CANARY,
  FEISHU_APP_ID,
  FEISHU_TENANT_KEY,
  FEISHU_VERIFICATION_TOKEN,
  FEISHU_CHAT_ID,
  FEISHU_SENDER_OPEN_ID,
  cardActionEvent,
  encryptedEnvelope,
  feishuSigningHeaders,
  textEvent,
  urlVerificationBody,
} from "../support/feishuEventKit.js";
import { createHarness, type Harness } from "../support/harness.js";

const harnesses: Harness[] = [];

function harness(): Harness {
  const created = createHarness();
  harnesses.push(created);
  return created;
}

afterEach(() => {
  while (harnesses.length > 0) {
    harnesses.pop()?.cleanup();
  }
});

const UNSIGNED_CONFIG = {
  app_id: FEISHU_APP_ID,
  tenant_key: FEISHU_TENANT_KEY,
  verification_token: FEISHU_VERIFICATION_TOKEN,
  allowed_chat_ids: [FEISHU_CHAT_ID],
  allowed_sender_open_ids: [FEISHU_SENDER_OPEN_ID],
};

function edge(h: Harness): FeishuHttpEdge {
  return createFeishuHttpEdge({
    deps: h.deps,
    config: FEISHU_TEST_CONFIG,
    inbound: createFeishuInboundService(h.deps, FEISHU_TEST_CONFIG),
  });
}

function unsignedEdge(h: Harness): FeishuHttpEdge {
  return createFeishuHttpEdge({
    deps: h.deps,
    config: UNSIGNED_CONFIG,
    inbound: createFeishuInboundService(h.deps, UNSIGNED_CONFIG),
  });
}

/** 固定时钟的 Unix 秒；测试只用自己的合成时间。 */
function nowSeconds(h: Harness): number {
  return Math.floor(Date.parse(h.clock.now()) / 1000);
}

function post(
  body: string | Uint8Array,
  headers: Record<string, string>,
): Request {
  return new Request(`https://edge.example.test${FEISHU_EDGE_PATH}`, {
    method: "POST",
    headers,
    body,
  });
}

function signed(
  h: Harness,
  body: string,
  options: { readonly nonce?: string | undefined; readonly timestamp?: number | undefined } = {},
): Record<string, string> {
  return feishuSigningHeaders(body, {
    timestamp: options.timestamp ?? nowSeconds(h),
    ...(options.nonce === undefined ? {} : { nonce: options.nonce }),
  });
}

function receiptCount(h: Harness): number {
  return h.deps.store.read((tx) => tx.countFeishuEvents());
}

describe("飞书回调 HTTP 边缘", () => {
  it("带完整签名的 URL verification 只回显 challenge", async () => {
    const h = harness();
    const body = JSON.stringify(urlVerificationBody("challenge_synthetic_42"));
    const response = await edge(h).handle(
      post(body, signed(h, body, { nonce: "nonce-challenge" })),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      challenge: "challenge_synthetic_42",
    });
    expect(receiptCount(h)).toBe(0);
    expect(h.logLines.join("\n")).not.toContain("challenge_synthetic_42");
  });

  it("缺少签名头的明文 URL verification 返回 401", async () => {
    const h = harness();
    const body = JSON.stringify(urlVerificationBody());
    const response = await edge(h).handle(
      post(body, { "content-type": "application/json" }),
    );

    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toEqual({
      code: 401,
      msg: "signature_required",
    });
    expect(receiptCount(h)).toBe(0);
  });

  it("仅允许无签名头的加密 URL verification 回显已校验的 challenge", async () => {
    const h = harness();
    const handler = edge(h);
    const unsigned = { "content-type": "application/json" };
    const challenge = urlVerificationBody("challenge_encrypted");
    const encrypted = encryptedEnvelope(challenge);
    const response = await handler.handle(post(encrypted, unsigned));
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ challenge: "challenge_encrypted" });

    for (const body of [
      encryptedEnvelope({ ...challenge, token: "wrong_token" }),
      encryptedEnvelope(textEvent()),
      JSON.stringify({ encrypt: "bad ciphertext" }),
    ]) {
      const rejected = await handler.handle(post(body, unsigned));
      expect(rejected.status).toBe(401);
      await expect(rejected.json()).resolves.toEqual({ code: 401, msg: "signature_required" });
    }
    expect((await handler.handle(post(encrypted, { ...unsigned, "x-lark-request-nonce": "partial" }))).status).toBe(401);
    expect((await handler.handle(post(encrypted, {
      ...signed(h, encrypted), "x-lark-signature": "0".repeat(64),
    }))).status).toBe(401);
    expect(receiptCount(h)).toBe(0);
  });

  it("新版加密卡片的非数字时间头仍参与签名，由签名正文的创建时间校验时间窗", async () => {
    const h = harness();
    const handler = edge(h);
    const createdAtMs = Date.parse(h.clock.now());
    const timestamp = "2026-11-20 12:06:00.123456789 +0800 CST m=+12345.123456789";
    const card = cardActionEvent();
    const eventWithTime = (value: string) => ({
      ...card, header: { ...(card.header as Record<string, unknown>), create_time: value },
    });
    const send = (body: string, nonce: string) =>
      handler.handle(post(body, feishuSigningHeaders(body, { timestamp, nonce })));
    const fresh = encryptedEnvelope(eventWithTime(String(createdAtMs * 1000)));
    const stale = encryptedEnvelope(eventWithTime(String((createdAtMs - 301_000) * 1000)));
    const unsigned = { "content-type": "application/json" };
    expect((await handler.handle(post(fresh, unsigned))).status).toBe(401);
    expect((await handler.handle(post(fresh, {
      ...feishuSigningHeaders(fresh, { timestamp, nonce: "forged" }),
      "x-lark-request-timestamp": timestamp + "x",
    }))).status).toBe(401);
    expect((await send(JSON.stringify(eventWithTime(String(createdAtMs))), "plaintext")).status).toBe(401);
    expect((await send(encryptedEnvelope(textEvent()), "message")).status).toBe(401);
    expect((await send(encryptedEnvelope(eventWithTime("invalid")), "missing-time")).status).toBe(401);
    const rejected = await send(stale, "stale-card");
    expect(rejected.status).toBe(401);
    await expect(rejected.json()).resolves.toMatchObject({ msg: "stale_request" });
    expect(receiptCount(h)).toBe(0);
    expect((await send(fresh, "fresh-card")).status).toBe(200);
    expect((await send(fresh, "fresh-card")).status).toBe(401);
    expect(receiptCount(h)).toBe(1);
  });

  it("签名错误 401，且不会占用 nonce", async () => {
    const h = harness();
    const body = JSON.stringify(urlVerificationBody());
    const headers = feishuSigningHeaders(body, {
      timestamp: nowSeconds(h),
      nonce: "nonce-recover",
    });
    const bad = await edge(h).handle(
      post(body, { ...headers, "x-lark-signature": "0".repeat(64) }),
    );
    expect(bad.status).toBe(401);
    await expect(bad.json()).resolves.toEqual({
      code: 401,
      msg: "invalid_signature",
    });

    const good = await edge(h).handle(post(body, headers));
    expect(good.status).toBe(200);
  });

  it("时间戳超出窗口时 401，未来时间同样拒绝", async () => {
    const h = harness();
    const body = JSON.stringify(urlVerificationBody());
    const stale = await edge(h).handle(
      post(
        body,
        signed(h, body, {
          nonce: "nonce-stale",
          timestamp: nowSeconds(h) - 301,
        }),
      ),
    );
    expect(stale.status).toBe(401);
    await expect(stale.json()).resolves.toEqual({
      code: 401,
      msg: "stale_request",
    });

    const future = await edge(h).handle(
      post(
        body,
        signed(h, body, {
          nonce: "nonce-future",
          timestamp: nowSeconds(h) + 301,
        }),
      ),
    );
    expect(future.status).toBe(401);
    expect(receiptCount(h)).toBe(0);
  });

  it("签名头存在但格式非法时回 invalid_signature", async () => {
    const h = harness();
    const body = JSON.stringify(urlVerificationBody());
    const headers = signed(h, body, { nonce: "nonce-bad-ts" });
    const response = await edge(h).handle(
      post(body, { ...headers, "x-lark-request-timestamp": "1234567890123" }),
    );

    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toEqual({
      code: 401,
      msg: "invalid_signature",
    });
    expect(receiptCount(h)).toBe(0);
  });

  it("同一 nonce 重放 401；窗口过后可再次使用", async () => {
    const h = harness();
    const api = edge(h);
    const body = JSON.stringify(urlVerificationBody());
    const headers = signed(h, body, { nonce: "nonce-replay" });
    const first = await api.handle(post(body, headers));
    expect(first.status).toBe(200);

    const second = await api.handle(post(body, headers));
    expect(second.status).toBe(401);
    await expect(second.json()).resolves.toEqual({
      code: 401,
      msg: "replayed_request",
    });

    h.clock.advanceMs(6 * 60 * 1000);
    const later = await api.handle(
      post(
        body,
        signed(h, body, {
          nonce: "nonce-replay",
          timestamp: nowSeconds(h),
        }),
      ),
    );
    expect(later.status).toBe(200);
  });

  it("重放缓存已满时先判重，不因淘汰最旧 nonce 放行", async () => {
    const h = harness();
    const api = createFeishuHttpEdge({
      deps: h.deps,
      config: FEISHU_TEST_CONFIG,
      inbound: createFeishuInboundService(h.deps, FEISHU_TEST_CONFIG),
      maxReplayEntries: 2,
    });
    const body = JSON.stringify(urlVerificationBody());
    const first = signed(h, body, { nonce: "nonce-cap-a" });
    expect((await api.handle(post(body, first))).status).toBe(200);
    expect(
      (
        await api.handle(
          post(body, signed(h, body, { nonce: "nonce-cap-b" })),
        )
      ).status,
    ).toBe(200);

    const replay = await api.handle(post(body, first));
    expect(replay.status).toBe(401);
    await expect(replay.json()).resolves.toEqual({
      code: 401,
      msg: "replayed_request",
    });

    expect(
      (
        await api.handle(
          post(body, signed(h, body, { nonce: "nonce-cap-c" })),
        )
      ).status,
    ).toBe(200);
  });

  it("超过字节上限时 413，且发生在解析之前", async () => {
    const h = harness();
    const body = "x".repeat(256 * 1024 + 1);
    const response = await edge(h).handle(
      post(body, signed(h, body, { nonce: "nonce-large" })),
    );

    expect(response.status).toBe(413);
    await expect(response.json()).resolves.toEqual({
      code: 413,
      msg: "payload_too_large",
    });
    expect(receiptCount(h)).toBe(0);
  });

  it("分块超限正文在读取中取消并回 413", async () => {
    const h = harness();
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(200 * 1024));
        controller.enqueue(new Uint8Array(100 * 1024));
      },
      cancel() {
        cancelled = true;
      },
    });
    const request = new Request(
      `https://edge.example.test${FEISHU_EDGE_PATH}`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: stream,
        duplex: "half",
      } as RequestInit & { duplex: "half" },
    );

    const response = await edge(h).handle(request);
    expect(response.status).toBe(413);
    await expect(response.json()).resolves.toEqual({
      code: 413,
      msg: "payload_too_large",
    });
    expect(cancelled).toBe(true);
    expect(receiptCount(h)).toBe(0);
  });

  it("方法、路径与媒体类型边界不进入受理", async () => {
    const h = harness();
    const body = JSON.stringify(urlVerificationBody());

    const get = await edge(h).handle(
      new Request(`https://edge.example.test${FEISHU_EDGE_PATH}`),
    );
    expect(get.status).toBe(405);

    const wrongPath = await edge(h).handle(
      new Request("https://edge.example.test/other", {
        method: "POST",
        headers: signed(h, body, { nonce: "nonce-path" }),
        body,
      }),
    );
    expect(wrongPath.status).toBe(404);

    const wrongType = await edge(h).handle(
      post(body, {
        ...signed(h, body, { nonce: "nonce-type" }),
        "content-type": "text/plain",
      }),
    );
    expect(wrongType.status).toBe(415);
    expect(receiptCount(h)).toBe(0);
  });

  it("加密事件经签名后受理，重复 event_id 只回成功", async () => {
    const h = harness();
    const body = encryptedEnvelope(textEvent());
    const first = await edge(h).handle(
      post(body, signed(h, body, { nonce: "nonce-event-1" })),
    );
    expect(first.status).toBe(200);
    await expect(first.json()).resolves.toEqual({ code: 0, msg: "success" });

    const receipt = h.deps.store.read((tx) =>
      tx.findFeishuEvent("evt_synthetic_0001"),
    );
    expect(receipt?.disposition).toBe("safe_notice_only");
    expect(receipt?.duplicate).toBe(false);

    const second = await edge(h).handle(
      post(body, signed(h, body, { nonce: "nonce-event-2" })),
    );
    expect(second.status).toBe(200);
    // 已落库回执不因重复投递改写；去重只体现在本次应答与不新增行。
    expect(receiptCount(h)).toBe(1);

    const responseText = await second.text();
    expect(responseText).not.toContain(FEISHU_TEXT_CANARY);
    expect(h.logLines.join("\n")).not.toContain(FEISHU_TEXT_CANARY);
  });

  it("受理事务失败后同一签名请求可重投，不会永久判重放", async () => {
    const h = harness();
    const body = encryptedEnvelope(textEvent());
    const headers = signed(h, body, { nonce: "nonce-retry" });

    // 让首次持久受理失败：用代理拦截事务。
    const failingStore = new Proxy(h.deps.store, {
      get(target, property, receiver) {
        if (property === "transaction") {
          return () => {
            throw new Error("synthetic tx failure");
          };
        }
        const value = Reflect.get(target, property, receiver);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const failingDeps = { ...h.deps, store: failingStore };
    const failing = createFeishuHttpEdge({
      deps: failingDeps,
      config: FEISHU_TEST_CONFIG,
      inbound: createFeishuInboundService(failingDeps, FEISHU_TEST_CONFIG),
    });
    const failed = await failing.handle(post(body, headers));
    expect(failed.status).toBe(500);
    expect(receiptCount(h)).toBe(0);

    // 同一签名与 nonce 重投：必须能正常受理，而不是 replayed_request。
    // nonce 缓存按实例保存，因此重投与判重都必须用同一个边缘实例。
    const sameEdge = edge(h);
    const retried = await sameEdge.handle(post(body, headers));
    expect(retried.status).toBe(200);
    expect(receiptCount(h)).toBe(1);

    // 再次重投同 nonce：此时才判重放。
    const replayed = await sameEdge.handle(post(body, headers));
    expect(replayed.status).toBe(401);
  });

  it("不结束的正文流按期限失败并释放读取", async () => {
    const h = harness();
    // 永不结束的流：既不入队也不关闭。
    const stream = new ReadableStream<Uint8Array>({
      start() {
        // 故意保持挂起。
      },
    });
    const request = new Request(
      `https://edge.example.test${FEISHU_EDGE_PATH}`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: stream,
        duplex: "half",
      } as RequestInit,
    );
    const quick = createFeishuHttpEdge({
      deps: h.deps,
      config: FEISHU_TEST_CONFIG,
      inbound: createFeishuInboundService(h.deps, FEISHU_TEST_CONFIG),
      bodyTimeoutMs: 30,
    });
    const response = await quick.handle(request);
    expect(response.status).toBe(400);
    expect(receiptCount(h)).toBe(0);
  });

  it("停用会取消仍在读取的签名请求，重复停用不再取消，也不落回执", async () => {
    const h = harness();
    const api = edge(h);
    const body = encryptedEnvelope(textEvent());
    const bytes = new TextEncoder().encode(body);
    const cancel = vi.fn();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(bytes); },
      cancel,
    });
    const request = new Request(`https://edge.example.test${FEISHU_EDGE_PATH}`, {
      method: "POST", headers: signed(h, body), body: stream, duplex: "half",
    } as RequestInit & { duplex: "half" });

    const pending = api.handle(request);
    expect(request.body?.locked).toBe(true);
    api.stop();
    api.stop();

    const response = await pending;
    expect(response.status).toBe(404);
    expect(response.headers.get("cache-control")).toBe("no-store");
    await expect(response.json()).resolves.toEqual({ code: 404, msg: "not_found" });
    expect(cancel).toHaveBeenCalledOnce();
    expect(request.body?.locked).toBe(false);
    expect(receiptCount(h)).toBe(0);
  });

  it("分块读取不会延长正文总期限", async () => {
    const h = harness();
    const api = createFeishuHttpEdge({
      deps: h.deps,
      config: FEISHU_TEST_CONFIG,
      inbound: createFeishuInboundService(h.deps, FEISHU_TEST_CONFIG),
      bodyTimeoutMs: 50,
    });
    const body = encryptedEnvelope(textEvent());
    let enqueue: (() => void) | undefined;
    const cancel = vi.fn();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        enqueue = () => controller.enqueue(new TextEncoder().encode(body));
      },
      cancel,
    });
    const request = new Request(`https://edge.example.test${FEISHU_EDGE_PATH}`, {
      method: "POST", headers: signed(h, body), body: stream, duplex: "half",
    } as RequestInit & { duplex: "half" });

    vi.useFakeTimers();
    const completed = vi.fn();
    const pending = api.handle(request).then(completed);
    try {
      await vi.advanceTimersByTimeAsync(40);
      enqueue?.();
      await vi.advanceTimersByTimeAsync(11);
      expect(completed).toHaveBeenCalledWith(expect.objectContaining({ status: 400 }));
      expect(cancel).toHaveBeenCalledOnce();
      expect(receiptCount(h)).toBe(0);
    } finally {
      api.stop();
      await pending;
      vi.useRealTimers();
    }
  });

  it("签名覆盖原始 UTF-8 正文", async () => {
    const h = harness();
    const body = JSON.stringify(
      textEvent({ content: JSON.stringify({ text: "中文 canary 合成正文" }) }),
    );
    const response = await edge(h).handle(
      post(body, signed(h, body, { nonce: "nonce-utf8" })),
    );
    expect(response.status).toBe(200);
    expect(receiptCount(h)).toBe(1);
  });

  it("非法 JSON 与非法 UTF-8 都回 400", async () => {
    const h = harness();
    const invalidJson = "not-json";
    const jsonResponse = await edge(h).handle(
      post(invalidJson, signed(h, invalidJson, { nonce: "nonce-json" })),
    );
    expect(jsonResponse.status).toBe(400);
    await expect(jsonResponse.json()).resolves.toEqual({
      code: 400,
      msg: "invalid_payload",
    });

    const invalidUtf8 = new Uint8Array([0xff, 0xfe, 0xfd]);
    const utf8Response = await unsignedEdge(h).handle(
      post(invalidUtf8, { "content-type": "application/json" }),
    );
    expect(utf8Response.status).toBe(400);
    expect(receiptCount(h)).toBe(0);
  });

  it("未配置 Encrypt Key 时回退 Verification Token", async () => {
    const h = harness();
    const wrongToken = JSON.stringify({
      ...urlVerificationBody(),
      token: "verify_wrong_0001",
    });
    const rejected = await unsignedEdge(h).handle(
      post(wrongToken, { "content-type": "application/json" }),
    );
    expect(rejected.status).toBe(403);
    await expect(rejected.json()).resolves.toEqual({
      code: 403,
      msg: "forbidden",
    });

    const body = JSON.stringify(urlVerificationBody("challenge_unsigned"));
    const accepted = await unsignedEdge(h).handle(
      post(body, { "content-type": "application/json" }),
    );
    expect(accepted.status).toBe(200);
    await expect(accepted.json()).resolves.toEqual({
      challenge: "challenge_unsigned",
    });
    expect(receiptCount(h)).toBe(0);
  });

  it("白名单外事件回空成功且不落库", async () => {
    const h = harness();
    const body = JSON.stringify(textEvent({ open_id: "ou_other_sender_0001" }));
    const response = await edge(h).handle(
      post(body, signed(h, body, { nonce: "nonce-ignored" })),
    );
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ code: 0, msg: "success" });
    expect(receiptCount(h)).toBe(0);
  });

  it("本地时钟不可解析时回 500，不伪装成过期请求", async () => {
    const h = harness();
    const brokenDeps = {
      ...h.deps,
      clock: { now: (): string => "not-a-date" },
    };
    const api = createFeishuHttpEdge({
      deps: brokenDeps,
      config: FEISHU_TEST_CONFIG,
      inbound: createFeishuInboundService(brokenDeps, FEISHU_TEST_CONFIG),
    });
    const body = JSON.stringify(urlVerificationBody());
    const response = await api.handle(
      post(body, signed(h, body, { nonce: "nonce-bad-clock" })),
    );

    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toEqual({
      code: 500,
      msg: "internal_error",
    });
    expect(receiptCount(h)).toBe(0);
  });

  it("不合法的路径/时间窗/重放配置在构造期拒绝", () => {
    const h = harness();
    const inbound = createFeishuInboundService(h.deps, FEISHU_TEST_CONFIG);
    expect(() =>
      createFeishuHttpEdge({
        deps: h.deps,
        config: FEISHU_TEST_CONFIG,
        inbound,
        maxClockSkewMs: 0,
      }),
    ).toThrow();
    expect(() =>
      createFeishuHttpEdge({
        deps: h.deps,
        config: FEISHU_TEST_CONFIG,
        inbound,
        maxReplayEntries: 0,
      }),
    ).toThrow();
    expect(() =>
      createFeishuHttpEdge({
        deps: h.deps,
        config: FEISHU_TEST_CONFIG,
        inbound,
        path: "feishu/events",
      }),
    ).toThrow();
    expect(() =>
      createFeishuHttpEdge({
        deps: h.deps,
        config: FEISHU_TEST_CONFIG,
        inbound,
        path: "/feishu/events?x=1",
      }),
    ).toThrow();
  });
});
