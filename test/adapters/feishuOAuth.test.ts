import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { AppError } from "../../src/contracts/errors.js";
import {
  authorizeFeishuReadOnly,
  buildFeishuAuthUrl,
  type FeishuOAuthConfig,
} from "../../src/adapters/feishu/feishuOAuth.js";
import type { FeishuFetch } from "../../src/adapters/feishu/feishuReadConnector.js";
import type {
  OAuthCallback,
  OAuthCallbackReceiver,
} from "../../src/adapters/oauth/loopback.js";

const ACCOUNT_ID = "ou_synthetic_oauth_user";
const CLIENT_ID = "cli_syntheticoauthapp";
const CLIENT_SECRET = "synthetic-client-secret-canary";
const SCOPES = [
  "offline_access",
  "im:message:readonly",
  "docx:document:readonly",
] as const;
const RANDOM = Buffer.alloc(32, 7);
const STATE = RANDOM.toString("base64url");
const VERIFIER = RANDOM.toString("base64url");
const CHALLENGE = createHash("sha256")
  .update(VERIFIER, "ascii")
  .digest("base64url");

interface FetchCall {
  readonly url: string;
  readonly method: string;
  readonly authorization: string | null;
  readonly body: URLSearchParams | undefined;
}

function receiver(callback: OAuthCallback): {
  readonly receiver: OAuthCallbackReceiver;
  closed(): number;
} {
  let closes = 0;
  return {
    receiver: {
      redirect_uri: "http://127.0.0.1:54321/oauth2callback",
      wait: async () => callback,
      close: async () => {
        closes += 1;
      },
    },
    closed: () => closes,
  };
}

function tokenBody(
  accessToken: string,
  refreshToken: string,
  expiresIn = 7_200,
): Record<string, unknown> {
  return {
    code: 0,
    access_token: accessToken,
    expires_in: expiresIn,
    refresh_token: refreshToken,
    refresh_token_expires_in: 604_800,
    token_type: "Bearer",
    // offline_access requests refresh-token issuance but is not an API scope.
    scope: SCOPES.filter((scope) => scope !== "offline_access").join(" "),
  };
}

function fauxFetch(identity = ACCOUNT_ID): {
  readonly fetchImpl: FeishuFetch;
  readonly calls: FetchCall[];
  readonly setIdentity: (value: string) => void;
  readonly queueTokenFailure: (status: number) => void;
} {
  const calls: FetchCall[] = [];
  let currentIdentity = identity;
  const tokenFailures: number[] = [];
  let issued = 0;
  return {
    calls,
    setIdentity: (value) => {
      currentIdentity = value;
    },
    queueTokenFailure: (status) => {
      tokenFailures.push(status);
    },
    fetchImpl: async (input, init) => {
      const url = new URL(input);
      calls.push({
        url: url.toString(),
        method: init?.method ?? "GET",
        authorization: new Headers(init?.headers).get("authorization"),
        body:
          typeof init?.body === "string"
            ? new URLSearchParams(init.body)
            : undefined,
      });
      if (url.pathname === "/oauth/v3/token") {
        const failure = tokenFailures.shift();
        if (failure !== undefined) {
          return Response.json(
            { code: 20050, error: "server_error" },
            { status: failure },
          );
        }
        issued += 1;
        return Response.json(
          tokenBody(
            `synthetic-access-${issued}`,
            `synthetic-refresh-${issued}`,
          ),
        );
      }
      if (url.pathname === "/open-apis/authen/v1/user_info") {
        return Response.json({
          code: 0,
          data: { open_id: currentIdentity, name: "合成 OAuth 用户" },
        });
      }
      if (url.pathname === "/oauth/v1/revoke") {
        return new Response(null, { status: 200 });
      }
      return Response.json({ error: "unexpected" }, { status: 500 });
    },
  };
}

function config(): FeishuOAuthConfig {
  return {
    client_id: CLIENT_ID,
    client_secret: CLIENT_SECRET,
    expected_account_id: ACCOUNT_ID,
    scopes: SCOPES,
    token_timeout_ms: 1_000,
  };
}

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

describe("飞书授权 URL", () => {
  it("固定授权端点并带上 PKCE、state 与 offline_access", () => {
    const url = new URL(buildFeishuAuthUrl({
      client_id: CLIENT_ID,
      redirect_uri: "http://127.0.0.1:54321/oauth2callback",
      state: STATE,
      code_challenge: CHALLENGE,
      scopes: SCOPES,
    }));
    expect(url.origin).toBe("https://accounts.feishu.cn");
    expect(url.pathname).toBe("/open-apis/authen/v1/authorize");
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("scope")?.split(" ")).toContain(
      "offline_access",
    );
    expect(url.searchParams.has("client_secret")).toBe(false);
  });
});

describe("飞书 OAuth 会话", () => {
  it("换取令牌后核对主体，并在到期前轮换访问与刷新令牌", async () => {
    const callback = receiver({ code: "synthetic-code", state: STATE });
    const faux = fauxFetch();
    let now = Date.parse("2026-11-24T00:00:00.000Z");
    const urls: string[] = [];
    const session = await authorizeFeishuReadOnly(config(), {
      fetchImpl: faux.fetchImpl,
      createReceiver: async () => callback.receiver,
      randomBytes: () => RANDOM,
      nowMs: () => now,
      onAuthUrl: (url) => urls.push(url),
    });

    expect(callback.closed()).toBe(1);
    expect(urls).toHaveLength(1);
    expect(urls[0]).not.toContain(CLIENT_SECRET);
    expect(await session.accessToken()).toBe("synthetic-access-1");
    expect(session.expires_at).toBe("2026-11-24T02:00:00.000Z");
    expect(faux.calls.map((call) => `${call.method} ${new URL(call.url).pathname}`))
      .toEqual([
        "POST /oauth/v3/token",
        "GET /open-apis/authen/v1/user_info",
      ]);
    expect(faux.calls[0]?.body?.get("code_verifier")).toBe(VERIFIER);
    expect(faux.calls[0]?.body?.get("redirect_uri")).toBe(
      callback.receiver.redirect_uri,
    );

    now += 2 * 60 * 60 * 1000 + 1;
    expect(await session.accessToken()).toBe("synthetic-access-2");
    expect(session.expires_at).toBe("2026-11-24T04:00:00.001Z");
    expect(faux.calls.map((call) => new URL(call.url).pathname)).toEqual([
      "/oauth/v3/token",
      "/open-apis/authen/v1/user_info",
      "/oauth/v3/token",
      "/open-apis/authen/v1/user_info",
    ]);
    expect(faux.calls[2]?.body?.get("grant_type")).toBe("refresh_token");
    expect(faux.calls[2]?.body?.get("refresh_token")).toBe(
      "synthetic-refresh-1",
    );
    expect(JSON.stringify(session)).not.toContain("synthetic-access");
    expect(JSON.stringify(session)).not.toContain("synthetic-refresh");
    expect(JSON.stringify(session)).not.toContain(CLIENT_SECRET);
  });

  it("并发到期读取只刷新一次", async () => {
    const callback = receiver({ code: "synthetic-code", state: STATE });
    const faux = fauxFetch();
    let now = Date.parse("2026-11-24T00:00:00.000Z");
    const session = await authorizeFeishuReadOnly(config(), {
      fetchImpl: faux.fetchImpl,
      createReceiver: async () => callback.receiver,
      randomBytes: () => RANDOM,
      nowMs: () => now,
    });
    now += 2 * 60 * 60 * 1000;
    const tokens = await Promise.all([
      session.accessToken(),
      session.accessToken(),
      session.accessToken(),
    ]);
    expect(tokens).toEqual([
      "synthetic-access-2",
      "synthetic-access-2",
      "synthetic-access-2",
    ]);
    expect(
      faux.calls.filter(
        (call) => call.body?.get("grant_type") === "refresh_token",
      ),
    ).toHaveLength(1);
  });

  it("刷新后主体变化时停止使用整段授权", async () => {
    const callback = receiver({ code: "synthetic-code", state: STATE });
    const faux = fauxFetch();
    let now = Date.parse("2026-11-24T00:00:00.000Z");
    let invalidations = 0;
    const session = await authorizeFeishuReadOnly(config(), {
      fetchImpl: faux.fetchImpl,
      createReceiver: async () => callback.receiver,
      randomBytes: () => RANDOM,
      nowMs: () => now,
      onTokenInvalid: () => {
        invalidations += 1;
      },
    });
    faux.setIdentity("ou_synthetic_other");
    now += 2 * 60 * 60 * 1000;
    await expectCode(session.accessToken(), "account_subject_mismatch");
    await expectCode(session.accessToken(), "reauth_required");
    expect(invalidations).toBe(1);
  });

  it("刷新结果未知时不重试一次性刷新令牌", async () => {
    const callback = receiver({ code: "synthetic-code", state: STATE });
    const faux = fauxFetch();
    let now = Date.parse("2026-11-24T00:00:00.000Z");
    const session = await authorizeFeishuReadOnly(config(), {
      fetchImpl: faux.fetchImpl,
      createReceiver: async () => callback.receiver,
      randomBytes: () => RANDOM,
      nowMs: () => now,
    });
    faux.queueTokenFailure(500);
    now += 2 * 60 * 60 * 1000;
    await expectCode(session.accessToken(), "reauth_required");
    await expectCode(session.accessToken(), "reauth_required");
    expect(
      faux.calls.filter((call) => call.body?.get("grant_type") === "refresh_token"),
    ).toHaveLength(1);
  });

  it("撤销使用最新 refresh token，成功后本地不再提供访问令牌", async () => {
    const callback = receiver({ code: "synthetic-code", state: STATE });
    const faux = fauxFetch();
    let now = Date.parse("2026-11-24T00:00:00.000Z");
    const session = await authorizeFeishuReadOnly(config(), {
      fetchImpl: faux.fetchImpl,
      createReceiver: async () => callback.receiver,
      randomBytes: () => RANDOM,
      nowMs: () => now,
    });
    now += 2 * 60 * 60 * 1000;
    await session.refresh();
    await expect(session.revoke()).resolves.toBe(true);
    await expectCode(session.accessToken(), "reauth_required");
    const revoke = faux.calls.find(
      (call) => new URL(call.url).pathname === "/oauth/v1/revoke",
    );
    expect(revoke?.body?.get("token")).toBe("synthetic-refresh-2");
    expect(revoke?.body?.get("token_type_hint")).toBe("refresh_token");
    expect(revoke?.body?.get("client_secret")).toBe(CLIENT_SECRET);
    await expect(session.revoke()).resolves.toBe(true);
    expect(
      faux.calls.filter((call) => new URL(call.url).pathname === "/oauth/v1/revoke"),
    ).toHaveLength(1);
  });

  it.each(["request", "save"])("刷新处于 %s 时撤销，轮换令牌不会留在保管库", async (phase) => {
    const callback = receiver({ code: "synthetic-code", state: STATE });
    const faux = fauxFetch();
    let entered!: () => void;
    let release!: () => void;
    const reached = new Promise<void>((resolve) => { entered = resolve; });
    const held = new Promise<void>((resolve) => { release = resolve; });
    const saved: (string | null)[] = [];
    const session = await authorizeFeishuReadOnly(config(), {
      createReceiver: async () => callback.receiver,
      randomBytes: () => RANDOM,
      fetchImpl: async (input, init) => {
        if (phase === "request" && typeof init?.body === "string" &&
            new URLSearchParams(init.body).get("grant_type") === "refresh_token") {
          entered();
          await held;
        }
        return faux.fetchImpl(input, init);
      },
      onToken: async ({ refresh_token }) => {
        if (phase === "save" && refresh_token === "synthetic-refresh-2") {
          entered();
          await held;
        }
        saved.push(refresh_token);
      },
      onTokenInvalid: () => { saved.push(null); },
    });

    expect(session.requires_reauthorization).toBe(false);
    const refresh = expectCode(session.refresh(), "reauth_required");
    await reached;
    const revoke = session.revoke();
    try {
      expect(session.requires_reauthorization).toBe(true);
      await expectCode(session.accessToken(), "reauth_required");
    } finally {
      release();
      await Promise.all([refresh, expect(revoke).resolves.toBe(true)]);
    }
    expect(saved).toEqual(phase === "save"
      ? ["synthetic-refresh-1", "synthetic-refresh-2", null]
      : ["synthetic-refresh-1", null]);
    expect(faux.calls.filter((call) => new URL(call.url).pathname === "/oauth/v1/revoke")
      .map((call) => call.body?.get("token"))).toEqual(["synthetic-refresh-2"]);
  });

  it("缺少 offline_access、错误 state 或主体不符时失败关闭", async () => {
    await expectCode(
      authorizeFeishuReadOnly(
        { ...config(), scopes: ["im:message:readonly"] },
        {
          fetchImpl: fauxFetch().fetchImpl,
          createReceiver: async () => receiver({}).receiver,
          randomBytes: () => RANDOM,
        },
      ),
      "invalid_request",
    );

    const wrongStateFetch = fauxFetch();
    await expectCode(
      authorizeFeishuReadOnly(config(), {
        fetchImpl: wrongStateFetch.fetchImpl,
        createReceiver: async () => receiver({
          code: "synthetic-code",
          state: "wrong-state",
        }).receiver,
        randomBytes: () => RANDOM,
      }),
      "unauthenticated",
    );
    expect(wrongStateFetch.calls).toEqual([]);

    const wrongSubjectFetch = fauxFetch("ou_synthetic_other");
    await expectCode(
      authorizeFeishuReadOnly(config(), {
        fetchImpl: wrongSubjectFetch.fetchImpl,
        createReceiver: async () => receiver({
          code: "synthetic-code",
          state: STATE,
        }).receiver,
        randomBytes: () => RANDOM,
      }),
      "account_subject_mismatch",
    );
    expect(
      wrongSubjectFetch.calls.some(
        (call) => new URL(call.url).pathname === "/oauth/v1/revoke",
      ),
    ).toBe(true);
  });
});
