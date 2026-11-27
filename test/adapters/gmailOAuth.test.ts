/**
 * Gmail OAuth 桌面流程的离线契约测试。
 *
 * 使用 fake 回调接收器、deterministic 随机源与 fake fetch；
 * 不打开浏览器、不连接 Google、不持有任何真实凭据。
 */

import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { AppError } from "../../src/contracts/errors.js";
import {
  GMAIL_READONLY_SCOPE,
  authorizeGmailReadOnly,
  buildGmailAuthUrl,
  createPkce,
  type OAuthCallback,
  type OAuthCallbackReceiver,
} from "../../src/adapters/gmail/gmailOAuth.js";
import type { GmailFetch } from "../../src/adapters/gmail/gmailReadConnector.js";

interface ReceiverProbe {
  readonly receiver: OAuthCallbackReceiver;
  closedCount(): number;
}

function makeReceiver(callback: OAuthCallback): ReceiverProbe {
  let closed = 0;
  return {
    receiver: {
      redirect_uri: "http://127.0.0.1:54321",
      wait: async () => callback,
      close: async () => {
        closed += 1;
      },
    },
    closedCount: () => closed,
  };
}

interface FetchCall {
  readonly url: string;
  readonly body: string;
}

function tokenFetch(
  response: unknown,
  status = 200,
): { fetchImpl: GmailFetch; calls: FetchCall[] } {
  const calls: FetchCall[] = [];
  return {
    calls,
    fetchImpl: async (input, init) => {
      calls.push({ url: input, body: String(init?.body ?? "") });
      return new Response(JSON.stringify(response), {
        status,
        headers: { "content-type": "application/json" },
      });
    },
  };
}

function successBody(overrides: Record<string, unknown> = {}): unknown {
  return {
    access_token: "synthetic-access",
    expires_in: 3600,
    token_type: "Bearer",
    scope: GMAIL_READONLY_SCOPE,
    refresh_token: "must-be-dropped",
    ...overrides,
  };
}

const RANDOM = Buffer.alloc(32, 7);
const RANDOM_B64 = RANDOM.toString("base64url");

function expectCode(promise: Promise<unknown>, code: string): Promise<void> {
  return promise.then(
    () => {
      throw new Error(`expected ${code}`);
    },
    (error: unknown) => {
      expect(error).toBeInstanceOf(AppError);
      expect((error as AppError).code).toBe(code);
    },
  );
}

describe("PKCE 与授权 URL", () => {
  it("生成 S256 challenge", () => {
    const pair = createPkce(() => RANDOM);
    expect(pair.verifier).toBe(RANDOM_B64);
    expect(pair.challenge).toBe(
      createHash("sha256").update(RANDOM_B64, "ascii").digest("base64url"),
    );
    expect(pair.verifier).toMatch(/^[A-Za-z0-9_-]{43}$/u);
    expect(pair.challenge).toMatch(/^[A-Za-z0-9_-]{43}$/u);
  });

  it("只请求 gmail.readonly，且不请求离线访问", () => {
    const url = new URL(
      buildGmailAuthUrl({
        client_id: "client-123.apps.googleusercontent.com",
        redirect_uri: "http://127.0.0.1:54321",
        state: "state-1",
        code_challenge: "challenge-1",
      }),
    );
    expect(url.origin).toBe("https://accounts.google.com");
    expect(url.searchParams.get("scope")).toBe(GMAIL_READONLY_SCOPE);
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("access_type")).toBe("online");
    expect(url.searchParams.get("include_granted_scopes")).toBe("false");
    expect(url.searchParams.has("client_secret")).toBe(false);
  });
});

describe("授权与 token 交换", () => {
  it("成功时丢弃 refresh_token，token 只留在闭包中", async () => {
    const probe = makeReceiver({ code: "code-1", state: RANDOM_B64 });
    const { fetchImpl, calls } = tokenFetch(successBody());
    const urls: string[] = [];

    const session = await authorizeGmailReadOnly(
      { client_id: "client-123.apps.googleusercontent.com" },
      {
        fetchImpl,
        createReceiver: async () => probe.receiver,
        randomBytes: () => RANDOM,
        nowMs: () => 1_000_000,
        onAuthUrl: (url) => urls.push(url),
      },
    );

    expect(urls).toHaveLength(1);
    expect(new URL(urls[0] ?? "").searchParams.get("scope")).toBe(
      GMAIL_READONLY_SCOPE,
    );
    expect(probe.closedCount()).toBe(1);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe("https://oauth2.googleapis.com/token");
    const form = new URLSearchParams(calls[0]?.body ?? "");
    expect(form.get("code")).toBe("code-1");
    expect(form.get("code_verifier")).toBe(RANDOM_B64);
    expect(form.get("grant_type")).toBe("authorization_code");
    expect(form.get("redirect_uri")).toBe("http://127.0.0.1:54321");
    expect(form.has("refresh_token")).toBe(false);

    expect(session.granted_scopes).toEqual([GMAIL_READONLY_SCOPE]);
    expect(session.token_provider()).toBe("synthetic-access");
    expect("refresh_token" in session).toBe(false);
    expect(JSON.stringify(session)).not.toContain("synthetic-access");
    expect(JSON.stringify(session)).not.toContain("must-be-dropped");
  });

  it("state 不匹配时拒绝且不交换 token", async () => {
    const probe = makeReceiver({ code: "code-1", state: "other-state" });
    const { fetchImpl, calls } = tokenFetch(successBody());
    await expectCode(
      authorizeGmailReadOnly(
        { client_id: "client-123.apps.googleusercontent.com" },
        {
          fetchImpl,
          createReceiver: async () => probe.receiver,
          randomBytes: () => RANDOM,
          nowMs: () => 0,
        },
      ),
      "unauthenticated",
    );
    expect(calls).toHaveLength(0);
    expect(probe.closedCount()).toBe(1);
  });

  it("用户拒绝授权时返回 consent_revoked", async () => {
    const probe = makeReceiver({ error: "access_denied" });
    const { fetchImpl, calls } = tokenFetch(successBody());
    await expectCode(
      authorizeGmailReadOnly(
        { client_id: "client-123.apps.googleusercontent.com" },
        {
          fetchImpl,
          createReceiver: async () => probe.receiver,
          randomBytes: () => RANDOM,
          nowMs: () => 0,
        },
      ),
      "consent_revoked",
    );
    expect(calls).toHaveLength(0);
    expect(probe.closedCount()).toBe(1);
  });

  it("授予范围不符时撤销 token 并拒绝", async () => {
    const probe = makeReceiver({ code: "code-1", state: RANDOM_B64 });
    const { fetchImpl, calls } = tokenFetch(
      successBody({ scope: "https://www.googleapis.com/auth/gmail.modify" }),
    );
    await expectCode(
      authorizeGmailReadOnly(
        { client_id: "client-123.apps.googleusercontent.com" },
        {
          fetchImpl,
          createReceiver: async () => probe.receiver,
          randomBytes: () => RANDOM,
          nowMs: () => 0,
        },
      ),
      "scope_denied",
    );
    expect(calls.map((call) => call.url)).toEqual([
      "https://oauth2.googleapis.com/token",
      "https://oauth2.googleapis.com/revoke",
    ]);
    expect(new URLSearchParams(calls[1]?.body ?? "").get("token")).toBe(
      "synthetic-access",
    );
  });

  it("过期后不再返回 token", async () => {
    const probe = makeReceiver({ code: "code-1", state: RANDOM_B64 });
    let now = 1_000;
    const { fetchImpl } = tokenFetch(successBody({ expires_in: 60 }));
    const session = await authorizeGmailReadOnly(
      { client_id: "client-123.apps.googleusercontent.com" },
      {
        fetchImpl,
        createReceiver: async () => probe.receiver,
        randomBytes: () => RANDOM,
        nowMs: () => now,
      },
    );
    expect(session.token_provider()).toBe("synthetic-access");
    now += 60_000;
    expect(() => session.token_provider()).toThrow(AppError);
    try {
      session.token_provider();
    } catch (error) {
      expect((error as AppError).code).toBe("reauth_required");
    }
  });

  it("revoke 清空内存 token 并撤销远端 grant", async () => {
    const probe = makeReceiver({ code: "code-1", state: RANDOM_B64 });
    const { fetchImpl, calls } = tokenFetch(successBody());
    const session = await authorizeGmailReadOnly(
      { client_id: "client-123.apps.googleusercontent.com" },
      {
        fetchImpl,
        createReceiver: async () => probe.receiver,
        randomBytes: () => RANDOM,
        nowMs: () => 0,
      },
    );

    await expect(session.revoke()).resolves.toBe(true);
    expect(calls[1]?.url).toBe("https://oauth2.googleapis.com/revoke");
    expect(new URLSearchParams(calls[1]?.body ?? "").get("token")).toBe(
      "synthetic-access",
    );
    expect(() => session.token_provider()).toThrow(AppError);
    await expect(session.revoke()).resolves.toBe(true);
    expect(calls).toHaveLength(2);
  });
});
