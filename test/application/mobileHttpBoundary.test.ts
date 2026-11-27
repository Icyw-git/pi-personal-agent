/** M1-b-4 手机 HTTP 会话/CSRF/origin 边界 L0；不启动监听或 TLS。 */
import { describe, expect, it } from "vitest";
import { AppError } from "../../src/contracts/errors.js";
import {
  MOBILE_CSRF_HEADER,
  MOBILE_SESSION_COOKIE,
} from "../../src/contracts/mobileHttp.js";
import { MobileHttpBoundary } from "../../src/application/mobileHttpBoundary.js";
import { FixedClock } from "../support/harness.js";

const ORIGIN = "https://workbench.pi.local";

function boundary(options: {
  readonly clock?: FixedClock | undefined;
  readonly maxSessions?: number | undefined;
  readonly ttlMs?: number | undefined;
} = {}) {
  const clock = options.clock ?? new FixedClock("2026-11-14T00:00:00.000Z");
  return {
    clock,
    mobile: new MobileHttpBoundary({
      policy: {
        origin: ORIGIN,
        rp_id: "workbench.pi.local",
        ...(options.maxSessions === undefined
          ? {}
          : { max_sessions: options.maxSessions }),
        ...(options.ttlMs === undefined
          ? {}
          : { session_ttl_ms: options.ttlMs }),
      },
      clock,
    }),
  };
}

function expectCode(action: () => unknown, code: string): AppError {
  try {
    action();
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).code).toBe(code);
    return error as AppError;
  }
  throw new Error(`expected ${code}`);
}

function cookieOf(setCookie: string): string {
  return setCookie.split(";")[0] ?? "";
}

function request(
  path: string,
  init: {
    readonly method?: string | undefined;
    readonly cookie?: string | undefined;
    readonly origin?: string | undefined;
    readonly csrf?: string | undefined;
    readonly fetchSite?: string | undefined;
  } = {},
): Request {
  const headers = new Headers();
  if (init.cookie !== undefined) headers.set("cookie", init.cookie);
  if (init.origin !== undefined) headers.set("origin", init.origin);
  if (init.csrf !== undefined) headers.set(MOBILE_CSRF_HEADER, init.csrf);
  if (init.fetchSite !== undefined) headers.set("sec-fetch-site", init.fetchSite);
  return new Request(`${ORIGIN}${path}`, {
    method: init.method ?? "GET",
    headers,
  });
}

describe("mobile HTTP boundary", () => {
  it("creates a __Host- session cookie and authenticates a same-origin GET", () => {
    const { mobile } = boundary();
    const ticket = mobile.createSession("device-1");
    expect(ticket.set_cookie).toContain(`${MOBILE_SESSION_COOKIE}=`);
    expect(ticket.set_cookie).toContain("Path=/");
    expect(ticket.set_cookie).toContain("Secure");
    expect(ticket.set_cookie).toContain("HttpOnly");
    expect(ticket.set_cookie).toContain("SameSite=Strict");
    expect(ticket.set_cookie).toContain("Max-Age=900");
    expect(ticket.set_cookie).not.toContain("Domain=");
    expect(ticket.set_cookie).not.toContain(ticket.csrf_token);
    expect(ticket.csrf_token.length).toBeGreaterThan(20);

    const context = mobile.authenticate(
      request("/pending", { cookie: cookieOf(ticket.set_cookie) }),
    );
    expect(context).toMatchObject({
      session_id: ticket.session_id,
      device_id: "device-1",
      csrf_token: ticket.csrf_token,
    });
    expect(mobile.sessionCount).toBe(1);
  });

  it("rejects missing, unknown, duplicate and expired sessions", () => {
    const { mobile, clock } = boundary({ ttlMs: 60_000 });
    expectCode(() => mobile.authenticate(request("/pending")), "unauthenticated");
    expectCode(
      () =>
        mobile.authenticate(
          request("/pending", {
            cookie: `${MOBILE_SESSION_COOKIE}=unknown`,
          }),
        ),
      "unauthenticated",
    );
    expectCode(
      () =>
        mobile.authenticate(
          request("/pending", {
            cookie: `${MOBILE_SESSION_COOKIE}=one; ${MOBILE_SESSION_COOKIE}=two`,
          }),
        ),
      "unauthenticated",
    );
    const ticket = mobile.createSession("device-1");
    clock.advanceMs(60_000);
    expectCode(
      () =>
        mobile.authenticate(
          request("/pending", { cookie: cookieOf(ticket.set_cookie) }),
        ),
      "unauthenticated",
    );
    expect(mobile.sessionCount).toBe(0);
  });

  it("rejects non-HTTPS, foreign origins and mismatched Host before session lookup", () => {
    const { mobile } = boundary();
    expectCode(
      () =>
        mobile.authenticate(
          new Request("http://workbench.pi.local/pending"),
        ),
      "origin_mismatch",
    );
    expectCode(
      () =>
        mobile.authenticate(
          new Request("https://attacker.example/pending"),
        ),
      "origin_mismatch",
    );
    expectCode(
      () =>
        mobile.authenticate(
          new Request(`${ORIGIN}/pending`, {
            headers: { host: "attacker.example" },
          }),
        ),
      "origin_mismatch",
    );
  });

  it("requires same-origin Origin and CSRF for unsafe methods", () => {
    const { mobile } = boundary();
    const ticket = mobile.createSession("device-1");
    const cookie = cookieOf(ticket.set_cookie);
    expectCode(
      () => mobile.authenticate(request("/approve", { method: "POST", cookie })),
      "origin_mismatch",
    );
    expectCode(
      () =>
        mobile.authenticate(
          request("/approve", {
            method: "POST",
            cookie,
            origin: ORIGIN,
          }),
        ),
      "forbidden",
    );
    expectCode(
      () =>
        mobile.authenticate(
          request("/approve", {
            method: "POST",
            cookie,
            origin: "https://attacker.example",
            csrf: ticket.csrf_token,
          }),
        ),
      "origin_mismatch",
    );
    expectCode(
      () =>
        mobile.authenticate(
          request("/approve", {
            method: "POST",
            cookie,
            origin: ORIGIN,
            csrf: "wrong",
          }),
        ),
      "forbidden",
    );
    expect(
      mobile.authenticate(
        request("/approve", {
          method: "POST",
          cookie,
          origin: ORIGIN,
          csrf: ticket.csrf_token,
        }),
      ).device_id,
    ).toBe("device-1");
  });

  it("rejects cross-site Fetch Metadata even for reads", () => {
    const { mobile } = boundary();
    const ticket = mobile.createSession("device-1");
    expectCode(
      () =>
        mobile.authenticate(
          request("/pending", {
            cookie: cookieOf(ticket.set_cookie),
            fetchSite: "cross-site",
          }),
        ),
      "forbidden",
    );
    expectCode(
      () =>
        mobile.authenticate(
          request("/pending", {
            cookie: cookieOf(ticket.set_cookie),
            fetchSite: "same-site",
          }),
        ),
      "forbidden",
    );
  });

  it("revokes only the target device and enforces capacity", () => {
    const { mobile } = boundary({ maxSessions: 2 });
    const first = mobile.createSession("device-1");
    const second = mobile.createSession("device-2");
    expect(mobile.sessionCount).toBe(2);
    expectCode(() => mobile.createSession("device-3"), "capacity_exceeded");

    expect(mobile.revokeDevice("device-1")).toBe(1);
    expectCode(
      () =>
        mobile.authenticate(
          request("/pending", { cookie: cookieOf(first.set_cookie) }),
        ),
      "unauthenticated",
    );
    expect(
      mobile.authenticate(
        request("/pending", { cookie: cookieOf(second.set_cookie) }),
      ).device_id,
    ).toBe("device-2");
  });

  it("validates policy and exposes secure headers / clear cookie", () => {
    expectCode(
      () =>
        new MobileHttpBoundary({
          policy: { origin: "http://workbench.pi.local", rp_id: "workbench.pi.local" },
          clock: new FixedClock(),
        }),
      "invalid_request",
    );
    expectCode(
      () =>
        new MobileHttpBoundary({
          policy: { origin: ORIGIN, rp_id: "other.example" },
          clock: new FixedClock(),
        }),
      "invalid_request",
    );
    const { mobile } = boundary();
    expect(mobile.securityHeaders["Cache-Control"]).toContain("no-store");
    expect(mobile.securityHeaders["Content-Security-Policy"]).toContain(
      "default-src 'none'",
    );
    expect(mobile.clearCookie()).toContain(`${MOBILE_SESSION_COOKIE}=;`);
    expect(mobile.clearCookie()).toContain("Max-Age=0");
  });
});