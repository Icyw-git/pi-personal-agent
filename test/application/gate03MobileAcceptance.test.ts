import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, rmdirSync } from "node:fs";
import { IncomingMessage } from "node:http";
import { Socket } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Script } from "node:vm";
import { expect, it, vi } from "vitest";
import { FakeCloudDocumentReader } from "../../src/adapters/fake/fakeCloudDocumentReader.js";
import { FakeConversationReader } from "../../src/adapters/fake/fakeConversationReader.js";
import { gate03Request } from "../../src/adapters/http/gate03Https.js";
import { MOBILE_APP_SCRIPT } from "../../src/application/mobileAppScript.js";
import { applyControlCommand } from "../../src/application/controlPlane.js";
import { MobileHttpBoundary } from "../../src/application/mobileHttpBoundary.js";
import { TailscaleMobileAccess } from "../../src/application/tailscaleMobileAccess.js";
import { MOBILE_CSRF_HEADER } from "../../src/contracts/mobileHttp.js";
import { createSyntheticMobileHost } from "../../src/entries/gate03MobileHost.js";
import { FakeLaneSessionFactory } from "../support/fakeLane.js";
import { createHarness, FixedClock, TEST_ACTOR, TEST_UNLOCK_CODE } from "../support/harness.js";
import { assertionForChallenge, createKeyFixture, registrationResponse } from "../support/webAuthnTestKit.js";

const tls = {
  origin: "https://workbench.example.test:8443",
  rp_id: "workbench.example.test",
  bind_host: "192.168.50.10",
  port: 8443,
  cert_path: resolve("gate03-example", "cert.pem"),
  key_path: resolve("gate03-example", "key.pem"),
};

const backupPreview = "/mobile/backup/preview";
const backupLogout = "/mobile/backup/logout";

function backupForm(path: string, body: Record<string, string>, headers: Record<string, string> = {}) {
  return new Request(`${tls.origin}${path}`, {
    method: "POST", headers: { origin: tls.origin, "sec-fetch-site": "same-origin", ...headers },
    body: new URLSearchParams(body),
  });
}

type BrowserFetch = (path: string, init: RequestInit) => Promise<Response>;

function runDispatchPage(app: string, metas: Record<string, string>, fetch: BrowserFetch) {
  let click: (() => void) | undefined;
  const links: { textContent?: string; href?: string }[] = [];
  const status = {
    textContent: "",
    appendChild: (link: { textContent?: string; href?: string }) => links.push({
      ...(link.textContent === undefined ? {} : { textContent: link.textContent }),
      ...(link.href === undefined ? {} : { href: link.href }),
    }),
  };
  const button = {
    disabled: false,
    textContent: "发送邮件",
    ariaBusy: null as string | null,
    addEventListener: (_: string, listener: () => void) => { click = listener; },
  };
  const reload = vi.fn();
  new Script(app).runInNewContext({
    document: {
      body: { getAttribute: () => "plan" },
      getElementById: (id: string) => id === "pi-dispatch" ? button : id === "pi-status" ? status : null,
      querySelectorAll: () => [],
      querySelector: (selector: string) => {
        const name = selector.match(/^meta\[name="([^"]+)"\]$/u)?.[1] ?? "";
        return metas[name] === undefined ? null : { getAttribute: () => metas[name] };
      },
      createElement: () => ({ addEventListener: () => undefined }),
    },
    fetch, window: { location: { reload } },
  });
  expect(click).toBeDefined();
  return { click: () => click?.(), button, status, links, reload };
}

it("GATE-03: recovers a lost dispatch response through the original ledger entry and revokes the device", async () => {
  const host = createSyntheticMobileHost(tls, new FixedClock(), { passwordPreview: true });
  try {
    const to = ["recipient@example.test"];
    const subject = "GATE-03 合成邮件";
    const body = "GATE03-SYNTHETIC-BODY";
    const key = createKeyFixture();
    const headers = new Headers({ origin: tls.origin, "content-type": "application/json" });
    const get = (path: string) => host.handle(new Request(`${tls.origin}${path}`, { headers }));
    const post = (path: string, value: object, extra: Record<string, string> = {}) => {
      const sent = new Headers(headers);
      for (const [name, value] of Object.entries(extra)) sent.set(name, value);
      return host.handle(new Request(`${tls.origin}${path}`, { method: "POST", headers: sent, body: JSON.stringify(value) }));
    };
    const page = await get("/mobile/enroll");
    expect(page.status).toBe(200);
    expect(page.headers.get("cache-control")).toContain("no-store");
    const html = await page.text();
    const js = await (await get("/mobile/enroll.js")).text();
    expect(() => new Script(js)).not.toThrow();
    expect(html).toContain(`integrity="sha256-${createHash("sha256").update(js).digest("base64")}"`);
    expect(html + js).not.toContain(host.enrollment.code);
    expect((await post("/mobile/login/begin", { device_id: host.enrollment.deviceId })).status).toBe(403);
    expect((await post("/mobile/drafts/revise", {})).status).toBe(404);
    expect((await post("/mobile/enroll/begin", {}, { "x-pi-enrollment": "a".repeat(43) })).status).toBe(403);
    const grant = { "x-pi-enrollment": host.enrollment.code };
    expect((await post("/mobile/enroll/begin", {}, { ...grant, origin: "https://other.example.test" })).status).toBe(403);
    expect((await post("/mobile/enroll/begin", {}, { ...grant, "sec-fetch-site": "cross-site" })).status).toBe(403);
    const start = await post("/mobile/enroll/begin", {}, grant);
    expect(start.status).toBe(200);
    const ticket = (await start.json()) as { challenge: string; rp_id: string; device_id: string };
    expect(ticket).toMatchObject({ rp_id: tls.rp_id, device_id: host.enrollment.deviceId });
    const proof = registrationResponse(key, { challenge: ticket.challenge, origin: tls.origin, rpId: tls.rp_id });
    expect((await post("/mobile/enroll/complete", { ...proof, challenge_id: "injected" }, grant)).status).toBe(400);
    let enrollmentSubmit: (() => Promise<void>) | undefined;
    let complete: Response | undefined;
    const form = { hidden: false, querySelector: () => ({ disabled: false }), addEventListener: (_: string, callback: (event: object) => Promise<void>) => {
      enrollmentSubmit = () => callback({ preventDefault() {} });
    } };
    const enrollmentNodes = {
      "enrollment-code": { value: host.enrollment.code },
      "status": { textContent: "" },
      "device-id": { textContent: "" },
      "login": { hidden: true },
    };
    const bytes = (value: string, encoding: BufferEncoding = "base64url") => Uint8Array.from(Buffer.from(value, encoding));
    const browserFetch = async (path: string, init: RequestInit): Promise<Response> => {
      const requestHeaders = new Headers(init.headers);
      requestHeaders.set("origin", tls.origin);
      requestHeaders.set("sec-fetch-site", "same-origin");
      const cookie = headers.get("cookie");
      if (init.credentials === "same-origin" && cookie !== null) requestHeaders.set("cookie", cookie);
      return host.handle(new Request(`${tls.origin}${path}`, { ...init, headers: requestHeaders }));
    };
    new Script(js).runInNewContext({
      TextEncoder, TextDecoder, atob, btoa,
      document: { querySelector: () => form, getElementById: (id: keyof typeof enrollmentNodes) => enrollmentNodes[id] },
      navigator: { credentials: { create: async (input: { publicKey: { challenge: Uint8Array } }) => {
        expect(input.publicKey).toMatchObject({
          rp: { id: tls.rp_id },
          authenticatorSelection: {
            authenticatorAttachment: "platform",
            residentKey: "required",
            requireResidentKey: true,
            userVerification: "required",
          },
          attestation: "none",
        });
        expect(Buffer.from(input.publicKey.challenge).toString("base64url")).toBe(ticket.challenge);
        return { rawId: bytes(proof.credential_id), response: {
          clientDataJSON: bytes(proof.client_data_json, "utf8"), attestationObject: bytes(proof.attestation_object),
        } };
      } } },
      fetch: async (path: string, init: RequestInit) => {
        const response = await browserFetch(path, init);
        if (path.endsWith("/complete")) complete = response.clone();
        return response;
      },
    });
    await enrollmentSubmit?.();
    expect(complete?.status).toBe(200);
    expect(complete?.headers.has("set-cookie")).toBe(false);
    expect(enrollmentNodes["device-id"].textContent).toBe(host.enrollment.deviceId);
    expect(enrollmentNodes.login.hidden).toBe(false);
    expect((await post("/mobile/enroll/complete", proof, grant)).status).toBe(403);
    expect((await get("/mobile/login")).status).toBe(200);
    expect((await get("/mobile/pending")).status).toBe(401);

    let clickLogin: (() => void) | undefined;
    let destination = "";
    let login: Response | undefined;
    const app = await (await get("/mobile/app.js")).text();
    const loginNodes = {
      "pi-login": { addEventListener: (_: string, callback: () => void) => { clickLogin = callback; } },
      "pi-device-id": { value: host.enrollment.deviceId },
      "pi-status": { textContent: "" },
    };
    const authenticator = (signCount: number) => ({ credentials: { get: async (input: { publicKey: { challenge: Uint8Array; rpId: string } }) => {
      expect(input.publicKey.rpId).toBe(tls.rp_id);
      const assertion = assertionForChallenge(key, {
        challenge: Buffer.from(input.publicKey.challenge).toString("base64url"),
        origin: tls.origin, rpId: tls.rp_id, signCount,
      });
      return { id: assertion.credential_id, response: {
        clientDataJSON: bytes(assertion.client_data_json, "utf8"),
        authenticatorData: bytes(assertion.authenticator_data), signature: bytes(assertion.signature),
      } };
    } } });
    new Script(app).runInNewContext({
      TextDecoder, atob, btoa, navigator: authenticator(1),
      document: {
        body: { getAttribute: () => "login" }, querySelector: () => null, querySelectorAll: () => [],
        getElementById: (id: keyof typeof loginNodes) => loginNodes[id] ?? null,
      },
      fetch: async (path: string, init: RequestInit) => {
        const response = await browserFetch(path, init);
        if (path.endsWith("/complete")) login = response.clone();
        return response;
      },
      window: { location: { hostname: tls.rp_id, assign: (path: string) => { destination = path; } } },
    });
    clickLogin?.();
    await vi.waitFor(() => expect(login?.status, loginNodes["pi-status"].textContent).toBe(200));
    expect(destination).toBe("/mobile");
    const setCookie = login?.headers.get("set-cookie") ?? "";
    expect(setCookie).toMatch(/; Secure\b/u);
    headers.set("cookie", setCookie.split(";", 1)[0] ?? "");
    const session = (await login?.json()) as { csrf_token: string };
    headers.set(MOBILE_CSRF_HEADER, session.csrf_token);

    const pending = await get("/mobile/pending");
    expect(pending.status).toBe(200);
    const pendingText = await pending.text();
    const { pending: { items } } = JSON.parse(pendingText) as { pending: { items: { plan_id: string }[] } };
    expect(items).toHaveLength(1);
    const planId = items[0]?.plan_id;
    expect(planId).toBeDefined();
    const planPath = `/mobile/plans/${planId}`;
    const backup = host.backupLogin!;
    const backupLogin = await host.handle(backupForm(backup.loginPath, {
      username: backup.username, password: backup.password,
    }));
    expect(backupLogin.status).toBe(303);
    const backupCookie = backupLogin.headers.get("set-cookie")!.split(";", 1)[0]!;
    const backupGet = (path: string) =>
      host.handle(new Request(`${tls.origin}${path}`, { headers: { cookie: backupCookie } }));
    const backupHtml = await (await backupGet(backupPreview)).text();
    const backupCsrf = backupHtml.match(/name="csrf" value="([^"]+)"/u)?.[1];
    expect(backupCsrf).toBeDefined();
    const backupHeaders = { cookie: backupCookie, [MOBILE_CSRF_HEADER]: backupCsrf! };
    expect((await backupGet(`${planPath}/page`)).status).toBe(401);
    expect((await backupGet("/mobile/pending")).status).toBe(401);
    for (const step of ["challenge", "approve"]) {
      expect((await post(`${planPath}/${step}`, {}, backupHeaders)).status).toBe(401);
    }
    expect(pendingText).not.toContain(body);
    const previewPage = await get(`${planPath}/page`);
    expect(previewPage.status).toBe(200);
    expect(previewPage.headers.get("cache-control")).toMatch(/\bno-store\b/u);
    const previewHtml = await previewPage.text();
    for (const value of [...to, subject, body]) expect(previewHtml).toContain(value);

    let clickApprove: (() => void) | undefined;
    let approved: Response | undefined;
    let reloaded = false;
    const approvalNodes = {
      "pi-approve": { addEventListener: (_: string, callback: () => void) => { clickApprove = callback; } },
      "pi-status": { textContent: "" },
    };
    new Script(app).runInNewContext({
      TextDecoder, atob, btoa, navigator: authenticator(2),
      document: {
        body: { getAttribute: () => "plan" }, querySelectorAll: () => [],
        querySelector: (query: string) => {
          const content = query === 'meta[name="pi-csrf"]' ? session.csrf_token : query === 'meta[name="pi-plan-id"]' ? planId : undefined;
          return content === undefined ? null : { getAttribute: () => content };
        },
        getElementById: (id: keyof typeof approvalNodes) => approvalNodes[id] ?? null,
      },
      fetch: async (path: string, init: RequestInit) => {
        const response = await browserFetch(path, init);
        if (path.endsWith("/approve")) approved = response.clone();
        return response;
      },
      window: { location: { hostname: tls.rp_id, reload: () => { reloaded = true; } } },
    });
    clickApprove?.();
    await vi.waitFor(() => expect(approved?.status, approvalNodes["pi-status"].textContent).toBe(200));
    expect(reloaded).toBe(true);
    expect(host.status()).toMatchObject({ sends: 0, queries: 0 });
    const { approval } = (await approved?.json()) as { approval: { approval_id: string } };
    const approvedPage = await get(`${planPath}/page`);
    expect(approvedPage.status).toBe(200);
    const revision = (await approvedPage.text()).match(/name="pi-plan-revision" content="(\d+)"/u)?.[1];
    expect(revision).toBeDefined();
    const dispatchInput = { expected_revision: Number(revision), approval_id: approval.approval_id };
    expect((await post(`${planPath}/dispatch`, dispatchInput, backupHeaders)).status).toBe(401);
    expect(host.status()).toMatchObject({ sends: 0, queries: 0, execution: null });

    let dispatch: Response | undefined;
    const send = vi.fn(async (path: string, init: RequestInit) => {
      dispatch = await browserFetch(path, init);
      throw new TypeError("SYNTHETIC-CONNECTION-DROP");
    });
    const browser = runDispatchPage(app, {
      "pi-csrf": session.csrf_token,
      "pi-plan-id": planId ?? "",
      "pi-plan-revision": revision ?? "",
      "pi-approval-id": approval.approval_id,
    }, send);
    browser.click();
    expect(browser.button.disabled).toBe(true);
    expect(browser.button.ariaBusy).toBe("true");
    expect(browser.button.textContent).toBe("正在执行…");
    browser.click();
    await vi.waitFor(() => expect(browser.status.textContent).toContain("执行结果尚未确认"));
    expect(browser.button.ariaBusy).toBeNull();
    expect(browser.button.disabled).toBe(true);
    browser.click();
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(`${planPath}/dispatch`, expect.objectContaining({
      method: "POST", body: JSON.stringify(dispatchInput),
    }));
    expect(browser.links).toEqual([]);
    expect(browser.reload).toHaveBeenCalledOnce();
    expect(browser.status.textContent).not.toContain("SYNTHETIC-CONNECTION-DROP");
    expect(dispatch?.status).toBe(200);
    expect(await dispatch?.json()).toMatchObject({
      dispatch: { plan_id: planId, execution_state: "succeeded", verification: "unverified" },
    });
    expect(host.status()).toEqual({ sends: 1, queries: 1, execution: "succeeded", verification: "unverified", queriesMatchSend: true });

    const ledger = await get("/mobile/ledger");
    expect(ledger.status).toBe(200);
    const ledgerHtml = await ledger.text();
    expect(ledgerHtml).toContain(`data-record="${planId}"`);
    expect(ledgerHtml).toContain("核验结果");
    expect(ledgerHtml).not.toContain(body);
    const detailPath = ledgerHtml.match(/href="(\/mobile\/ledger\/email_action\/[^"]+\/page)"/u)?.[1];
    if (detailPath === undefined) throw new Error("synthetic ledger link missing");
    expect((await host.handle(new Request(`${tls.origin}${detailPath}`))).status).toBe(401);
    expect((await get("/mobile/ledger/email_action/action_ref_other_fixture/page")).status).toBe(404);
    const linkedPlan = await get(detailPath);
    expect(linkedPlan.status).toBe(200);
    expect(await linkedPlan.text()).toContain(`name="pi-plan-id" content="${planId}"`);
    let clickReconcile: (() => void) | undefined;
    let reconciled: Response | undefined;
    const reconcile = vi.fn(async (path: string, init: RequestInit) => {
      const response = await browserFetch(path, init);
      reconciled = response.clone();
      return response;
    });
    const ledgerButton = {
      addEventListener: (_: string, listener: () => void) => { clickReconcile = listener; },
      getAttribute: (name: string) => ledgerHtml.match(new RegExp(` ${name}="([^"]+)"`, "u"))?.[1] ?? null,
    };
    const openReceipt = vi.fn();
    new Script(app).runInNewContext({
      document: {
        body: { getAttribute: () => "ledger" },
        querySelector: (selector: string) => selector === 'meta[name="pi-csrf"]'
          ? { getAttribute: () => session.csrf_token } : null,
        querySelectorAll: (selector: string) => selector === "button[data-reconcile]" ? [ledgerButton] : [],
        getElementById: () => null,
      },
      fetch: reconcile,
      window: { location: { reload: vi.fn(), assign: openReceipt } },
    });
    expect(reconcile).not.toHaveBeenCalled();
    clickReconcile?.();
    await vi.waitFor(() => expect(reconciled?.status).toBe(200));
    expect(reconcile).toHaveBeenCalledTimes(1);
    expect(reconcile).toHaveBeenCalledWith("/mobile/ledger/reconcile", expect.objectContaining({
      method: "POST", body: JSON.stringify({ ledger: "email_action", record_id: planId }),
    }));
    expect(await reconciled?.json()).toMatchObject({
      result: { record_id: planId, outcome: "reconciled", state: "succeeded", verification: "verified" },
    });
    await vi.waitFor(() => expect(openReceipt).toHaveBeenCalledExactlyOnceWith(detailPath));
    const verifiedReceipt = await (await get(detailPath)).text();
    expect(verifiedReceipt).toContain("已核验");
    expect(verifiedReceipt).not.toMatch(/id="pi-(?:approve|dispatch|return)"/u);
    expect(host.status()).toEqual({ sends: 1, queries: 2, execution: "succeeded", verification: "verified", queriesMatchSend: true });
    expect((await post(`${planPath}/dispatch`, dispatchInput)).status).toBe(409);
    expect(host.status().sends).toBe(1);

    expect(host.revoke()).toBe(true);
    expect((await get(planPath)).status).toBe(401);
    expect((await post(`${planPath}/dispatch`, dispatchInput)).status).toBe(401);
    expect(host.status().sends).toBe(1);
    host.stopAccepting();
    expect((await get(planPath)).status).toBe(503);
    expect((await post(`${planPath}/dispatch`, dispatchInput)).status).toBe(503);
    expect(host.status().sends).toBe(1);
  } finally {
    await host.close();
  }
});

it("opts in to native password login and keeps the synthetic preview behind a separate session", async () => {
  const defaultHost = createSyntheticMobileHost(tls, new FixedClock());
  try {
    const response = await defaultHost.handle(new Request(`${tls.origin}/mobile/backup/login`));
    expect(response.status).toBe(404);
    expect(defaultHost.backupLogin).toBeUndefined();
  } finally {
    await defaultHost.close();
  }

  const host = createSyntheticMobileHost(tls, new FixedClock(), { passwordPreview: true });
  try {
    const { username, password, loginPath } = host.backupLogin!;
    const get = (path: string, cookie = "") =>
      host.handle(new Request(`${tls.origin}${path}`, { headers: { cookie } }));
    const page = await get(loginPath);
    expect(page.status).toBe(200);
    expect(page.headers.get("content-security-policy")).toContain("form-action 'self'");
    expect(page.headers.get("referrer-policy")).toBe("same-origin");
    const loginHtml = await page.text();
    expect(loginHtml).toContain('name="username" autocomplete="username"');
    expect(loginHtml).toContain('type="password" autocomplete="current-password"');
    const anonymous = await get(backupPreview);
    expect(anonymous.status).toBe(401);
    const wrong = "SYNTHETIC-WRONG-WORKBENCH-PASSWORD";
    const denied = await host.handle(backupForm(loginPath, { username, password: wrong }));
    expect(denied.status).toBe(401);
    expect(denied.headers.has("set-cookie")).toBe(false);
    for (const html of [loginHtml, await anonymous.text(), await denied.text()]) {
      for (const canary of [password, wrong, "GATE03-SYNTHETIC-BODY", host.enrollment.code]) {
        expect(html.includes(canary)).toBe(false);
      }
    }

    const loggedIn = await host.handle(backupForm(loginPath, { username, password }));
    expect(loggedIn.status).toBe(303);
    expect(loggedIn.headers.get("location")).toBe(backupPreview);
    expect(await loggedIn.text()).toBe("");
    const cookie = loggedIn.headers.get("set-cookie")!;
    expect(cookie).toMatch(/^__Host-pi_gate03_preview=[\w-]+; Path=\/; Secure; HttpOnly; SameSite=Strict; Max-Age=300$/u);
    expect(cookie.includes(password)).toBe(false);
    const cookiePair = cookie.split(";", 1)[0]!;
    const preview = await get(backupPreview, cookiePair);
    expect(preview.status).toBe(200);
    expect(preview.headers.get("cache-control")).toContain("no-store");
    const html = await preview.text();
    for (const value of ["recipient@example.test", "GATE-03 合成邮件", "GATE03-SYNTHETIC-BODY"]) {
      expect(html).toContain(value);
    }
    expect(html).not.toMatch(/\/(?:approve|dispatch)\b|<script\b/u);
    expect(html.includes(password)).toBe(false);
    expect(html.includes(host.enrollment.code)).toBe(false);

    const headers = { cookie: cookiePair };
    expect((await host.handle(backupForm(backupLogout, { csrf: "invalid" }, headers))).status).toBe(403);
    const csrf = html.match(/name="csrf" value="([^"]+)"/u)?.[1];
    expect(csrf).toBeDefined();
    const logout = await host.handle(backupForm(backupLogout, { csrf: csrf! }, headers));
    expect(logout.status).toBe(303);
    expect(logout.headers.get("location")).toBe(loginPath);
    expect(logout.headers.get("set-cookie")).toContain("Max-Age=0");
    expect((await get(backupPreview, cookiePair)).status).toBe(401);
    expect(host.status()).toMatchObject({ sends: 0, queries: 0, execution: null });
  } finally {
    await host.close();
  }
});

it("shows the synthetic cloud document reader only when the GATE-03 host receives one", async () => {
  const peer = { node_id: "synthetic-cloud-document-phone", user_id: "7123" };
  const reader = new FakeCloudDocumentReader({
    origin: "https://docs.example.test",
    documents: [{
      document_id: "synthetic-gate04-document",
      url: "https://docs.example.test/doc/synthetic",
      title: "GATE-04 合成文档",
      content: "只在显式注入合成读取器时返回。",
      revision: 1,
      observed_at: "2026-11-20T10:00:00.000Z",
    }],
  });
  const defaultHost = createSyntheticMobileHost(tls, new FixedClock(), { tailscalePeer: peer });
  const host = createSyntheticMobileHost(tls, new FixedClock(), {
    tailscalePeer: peer,
    cloudDocumentReader: reader,
  });
  const login = async (target: typeof host) => {
    const response = await target.handle(new Request(`${tls.origin}/mobile/tailscale/session`, {
      method: "POST",
      headers: { origin: tls.origin },
    }), peer);
    expect(response.status).toBe(200);
    return response.headers.get("set-cookie")!.split(";", 1)[0]!;
  };
  try {
    const defaultCookie = await login(defaultHost);
    const defaultHome = await defaultHost.handle(new Request(`${tls.origin}/mobile`, {
      headers: { cookie: defaultCookie },
    }), peer);
    expect(await defaultHome.text()).not.toContain('href="/mobile/documents/page"');
    expect((await defaultHost.handle(new Request(`${tls.origin}/mobile/documents/page`, {
      headers: { cookie: defaultCookie },
    }), peer)).status).toBe(404);

    const cookie = await login(host);
    const home = await host.handle(new Request(`${tls.origin}/mobile`, {
      headers: { cookie },
    }), peer);
    const html = await home.text();
    expect(html).toContain('href="/mobile/documents/page"');
    const csrf = html.match(/name="pi-csrf" content="([^"]+)"/u)?.[1];
    expect(csrf).toBeDefined();
    expect((await host.handle(new Request(`${tls.origin}/mobile/documents/page`, {
      headers: { cookie },
    }), peer)).status).toBe(200);
    const read = await host.handle(new Request(`${tls.origin}/mobile/documents/read`, {
      method: "POST",
      headers: {
        origin: tls.origin,
        cookie,
        "content-type": "application/json",
        [MOBILE_CSRF_HEADER]: csrf!,
      },
      body: JSON.stringify({ url: "https://docs.example.test/doc/synthetic" }),
    }), peer);
    expect(read.status).toBe(200);
    expect((await read.json()) as object).toMatchObject({
      preview: {
        document_id: "synthetic-gate04-document",
        title: "GATE-04 合成文档",
      },
    });
    expect(reader.readCount).toBe(1);
  } finally {
    await Promise.all([defaultHost.close(), host.close()]);
  }
});

it("shows the paired phone a read-only settings and capability snapshot", async () => {
  const peer = { node_id: "synthetic-settings-phone", user_id: "7123" };
  const factory = new FakeLaneSessionFactory();
  const host = createSyntheticMobileHost(tls, new FixedClock(), {
    tailscalePeer: peer,
    laneSessions: factory,
  });
  try {
    const settingsWithoutSession = await host.handle(new Request(
      `${tls.origin}/mobile/settings/page`,
    ), peer);
    expect(settingsWithoutSession.status).toBe(401);
    const capabilitiesWithoutSession = await host.handle(new Request(
      `${tls.origin}/mobile/capabilities`,
    ), peer);
    expect(capabilitiesWithoutSession.status).toBe(401);

    const login = await host.handle(new Request(`${tls.origin}/mobile/tailscale/session`, {
      method: "POST",
      headers: { origin: tls.origin },
    }), peer);
    expect(login.status).toBe(200);
    const cookie = login.headers.get("set-cookie")!.split(";", 1)[0]!;

    const home = await (await host.handle(new Request(`${tls.origin}/mobile`, {
      headers: { cookie },
    }), peer)).text();
    expect(home).toContain(
      'data-agent-navigation data-workbench-page="settings" href="/mobile/settings/page"',
    );

    const response = await host.handle(new Request(
      `${tls.origin}/mobile/settings/page`,
      { headers: { cookie } },
    ), peer);
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain("设置与能力");
    expect(html).toContain("新对话默认");
    expect(html).toContain("合成均衡");
    expect(html).toContain("2 个模型");
    expect(html).toContain("<span>推理 中</span>");
    expect(html).toMatch(/\d+<\/strong> 项能力可用/u);
    expect(html).toContain("可选能力未启用");
    expect(html).toContain("语音输入");
    expect(html).toContain('<details class="mobile-capability-category">');
    expect(html).toContain("<summary><strong>个人资料</strong>");
    expect(html).toContain("电脑文件");
    expect(html).toContain("电脑在启动时自动检查配置");
    expect(html).toContain("手机不会自行探测账号或读取未登记资源");
    expect(html).toContain("工作台已连接");
    expect(html).not.toContain(peer.node_id);
    expect(html).not.toMatch(/fake-balanced|fake-private-profile|fake-private|password|secret|token|D:\\|C:\\/iu);

    const snapshot = await host.handle(new Request(
      `${tls.origin}/mobile/capabilities`,
      { headers: { cookie } },
    ), peer);
    expect(snapshot.status).toBe(200);
    const snapshotText = await snapshot.text();
    expect(JSON.parse(snapshotText)).toMatchObject({
      view: {
        live_probe: false,
        external_effects: "none",
        counts: { total: expect.any(Number) },
        conversation_preferences: {
          default_model_label: "合成均衡",
          default_thinking_level: "medium",
          model_count: 2,
        },
      },
    });
    expect(snapshotText).not.toMatch(/fake-balanced|fake-private-profile|fake-private|D:\\|C:\\/iu);
  } finally {
    await host.close();
  }
});

it("shows the synthetic conversation reader only when the GATE-03 host receives one", async () => {
  const peer = { node_id: "synthetic-conversation-phone", user_id: "7123" };
  const reader = new FakeConversationReader({
    conversations: [{
      conversation_id: "oc_synthetic_gate04",
      title: "GATE-04 合成会话",
      kind: "direct",
      updated_at: "2026-11-20T10:30:00.000Z",
      source_url: "https://chat.example.test/messages/oc_synthetic_gate04",
    }],
    messages: [{
      conversation_id: "oc_synthetic_gate04",
      message_id: "om_synthetic_gate04",
      sent_at: "2026-11-20T10:30:00.000Z",
      sender_label: "合成同事",
      content: "GATE04-SYNTHETIC-MESSAGE",
    }],
  });
  const defaultHost = createSyntheticMobileHost(tls, new FixedClock(), {
    tailscalePeer: peer,
  });
  const host = createSyntheticMobileHost(tls, new FixedClock(), {
    tailscalePeer: peer,
    conversationReader: reader,
  });
  const login = async (target: typeof host) => {
    const response = await target.handle(new Request(
      `${tls.origin}/mobile/tailscale/session`,
      {
        method: "POST",
        headers: { origin: tls.origin },
      },
    ), peer);
    expect(response.status).toBe(200);
    return response.headers.get("set-cookie")!.split(";", 1)[0]!;
  };
  try {
    const defaultCookie = await login(defaultHost);
    const defaultHome = await defaultHost.handle(new Request(
      `${tls.origin}/mobile`,
      { headers: { cookie: defaultCookie } },
    ), peer);
    expect(await defaultHome.text()).not.toContain(
      'href="/mobile/conversations/page"',
    );
    expect((await defaultHost.handle(new Request(
      `${tls.origin}/mobile/conversations/page`,
      { headers: { cookie: defaultCookie } },
    ), peer)).status).toBe(404);

    const cookie = await login(host);
    const home = await host.handle(new Request(`${tls.origin}/mobile`, {
      headers: { cookie },
    }), peer);
    const html = await home.text();
    expect(html).toContain('href="/mobile/conversations/page"');
    const csrf = html.match(/name="pi-csrf" content="([^"]+)"/u)?.[1];
    expect(csrf).toBeDefined();
    expect((await host.handle(new Request(
      `${tls.origin}/mobile/conversations/page`,
      { headers: { cookie } },
    ), peer)).status).toBe(200);
    const read = await host.handle(new Request(
      `${tls.origin}/mobile/conversations/read`,
      {
        method: "POST",
        headers: {
          origin: tls.origin,
          cookie,
          "content-type": "application/json",
          [MOBILE_CSRF_HEADER]: csrf!,
        },
        body: JSON.stringify({
          conversation_id: "oc_synthetic_gate04",
          start_at: "2026-11-20T09:00:00.000Z",
          end_at: "2026-11-20T11:00:00.000Z",
        }),
      },
    ), peer);
    expect(read.status).toBe(200);
    expect((await read.json()) as object).toMatchObject({
      page: {
        conversation_id: "oc_synthetic_gate04",
        title: "GATE-04 合成会话",
        messages: [{
          message_id: "om_synthetic_gate04",
          content: "GATE04-SYNTHETIC-MESSAGE",
        }],
      },
    });
    expect(reader.reads).toHaveLength(1);
  } finally {
    await Promise.all([defaultHost.close(), host.close()]);
  }
});

it.each([false, true])("uses Tailscale login and separates approval, dispatch and recovery (response lost %s)", async (responseLost) => {
  const peer = { node_id: "synthetic-phone", user_id: "7123" };
  const clock = new FixedClock();
  const host = createSyntheticMobileHost(tls, clock, {
    tailscalePeer: peer, ...(responseLost ? { scenario: "unknown-after-send" } : {}),
  });
  const loginPath = "/mobile/tailscale/session";
  const browserHeaders = new Headers({ origin: tls.origin, "content-type": "application/json", "sec-fetch-site": "same-origin" });
  const send = (path: string, init: RequestInit = {}, trusted = peer) => {
    const headers = new Headers(browserHeaders);
    new Headers(init.headers).forEach((value, key) => headers.set(key, value));
    return host.handle(new Request(`${tls.origin}${path}`, { ...init, headers }), trusted);
  };
  const post = (path: string, body: object, headers?: Record<string, string>) =>
    send(path, { method: "POST", body: JSON.stringify(body), ...(headers === undefined ? {} : { headers }) });
  try {
    const forged = await host.handle(new Request(`${tls.origin}${loginPath}`, {
      method: "POST", headers: { origin: tls.origin, "Tailscale-User-Login": "fake@example.test", "X-Forwarded-For": "100.70.1.2" },
    }));
    expect(forged.status).toBe(401);
    expect(forged.headers.has("set-cookie")).toBe(false);
    for (const identity of [{ ...peer, node_id: "other-node" }, { ...peer, user_id: "7124" }]) {
      const refused = await send(loginPath, { method: "POST" }, identity);
      expect(refused.status).toBe(403);
      expect(refused.headers.has("set-cookie")).toBe(false);
    }
    expect((await post(loginPath, {}, { origin: "https://wrong.example.test" })).status).toBe(403);
    expect((await send("/mobile/enroll")).status).toBe(404);
    expect((await post("/mobile/login/begin", {})).status).toBe(404);
    const pendingWithoutSession = await send("/mobile", { headers: { accept: "text/html" } });
    expect(pendingWithoutSession.status).toBe(303);
    expect(pendingWithoutSession.headers.get("location")).toBe("/mobile/login");
    const loginHtml = await (await send("/mobile/login")).text();
    expect(loginHtml).toContain('name="pi-tailscale-login" content="auto"');
    expect(loginHtml).toContain("连接到你的电脑");
    expect(loginHtml).toContain("私网入口");
    expect(loginHtml).toContain("正在检查");
    expect(loginHtml).toContain("无需在手机上输入账号、密码或模型配置");
    expect(loginHtml).toContain('class="mobile-primary mobile-login-primary"');
    expect(loginHtml).not.toContain("pi-device-id");
    expect(loginHtml).not.toContain("GATE03-SYNTHETIC-BODY");
    expect((await (await send("/mobile/login?signed_out=1")).text()).includes('content="manual"')).toBe(true);

    let destination: string | undefined;
    const browserFetch = vi.fn<BrowserFetch>(async (path, init) => {
      const response = await send(path, init);
      const cookie = response.headers.get("set-cookie");
      if (cookie !== null) browserHeaders.set("cookie", cookie.split(";", 1)[0]!);
      return response;
    });
    const app = await (await send("/mobile/app.js")).text();
    new Script(app).runInNewContext({
      document: {
        body: { getAttribute: () => "login" }, getElementById: () => null, querySelectorAll: () => [],
        querySelector: (query: string) => query === 'meta[name="pi-tailscale-login"]'
          ? { getAttribute: () => "auto" } : null,
      },
      fetch: browserFetch, window: { location: { assign: (path: string) => { destination = path; } } },
    });
    await vi.waitFor(() => expect(destination).toBe("/mobile"));
    expect(browserFetch).toHaveBeenCalledTimes(1);
    expect(browserHeaders.get("cookie")).toMatch(/^__Host-pi_mobile=/u);
    const home = await (await send("/mobile")).text();
    expect(home).toContain('<meta name="viewport" content="width=device-width, initial-scale=1">');
    expect(home).toContain("待批准 1 项");
    expect(home).toContain("发送邮件");
    expect(home).not.toContain("recipient@example.test");
    expect(home).not.toContain("GATE03-SYNTHETIC-BODY");
    const { pending: { items } } = await (await send("/mobile/pending")).json() as {
      pending: { items: { plan_id: string }[] };
    };
    expect(items).toHaveLength(1);
    const planId = items[0]!.plan_id;
    const planPath = `/mobile/plans/${planId}`;
    const preview = await send(`${planPath}/page`);
    expect(preview.status).toBe(200);
    const page = await preview.text();
    for (const part of ["recipient@example.test", "GATE-03 合成邮件", "GATE03-SYNTHETIC-BODY"]) expect(page).toContain(part);
    expect(page).toContain("批准方案");
    expect(page).not.toContain('id="pi-dispatch"');
    const getMeta = (name: string) => page.match(new RegExp(`name="${name}" content="([^"]+)"`, "u"))?.[1];
    browserHeaders.set(MOBILE_CSRF_HEADER, getMeta("pi-csrf")!);
    const denied = await host.handle(new Request(`${tls.origin}${planPath}/page`, { headers: browserHeaders }));
    expect(denied.status).toBe(401);
    expect(await denied.text()).not.toContain("GATE03-SYNTHETIC-BODY");
    expect((await post(`${planPath}/challenge`, {}, { [MOBILE_CSRF_HEADER]: "wrong" })).status).toBe(403);
    const { preview: challenge } = await (await post(`${planPath}/challenge`, {})).json() as {
      preview: { challenge_id: string; plan_revision: number; confirmation: string };
    };
    const approvalInput = {
      challenge_id: challenge.challenge_id, expected_revision: challenge.plan_revision, confirmation: challenge.confirmation,
    };
    const refreshed = await post(loginPath, {});
    const otherCookie = refreshed.headers.get("set-cookie")!.split(";", 1)[0]!;
    const other = await send(`${planPath}/page`, { headers: { cookie: otherCookie } });
    const otherCsrf = (await other.text()).match(/name="pi-csrf" content="([^"]+)"/u)?.[1];
    const deniedApproval = await post(`${planPath}/approve`, approvalInput, {
      cookie: otherCookie, [MOBILE_CSRF_HEADER]: otherCsrf!, "x-pi-view": "email-plan",
    });
    expect(deniedApproval.status).toBe(403);
    expect(await deniedApproval.json()).not.toHaveProperty("plan_html");
    expect((await post(`${planPath}/approve`, { ...approvalInput, expected_revision: challenge.plan_revision + 1 })).status).toBe(403);
    expect(host.status()).toMatchObject({ sends: 0, queries: 0, execution: null });

    let clickApprove: (() => void) | undefined;
    const reload = vi.fn();
    let approvedUpdate: string | undefined;
    const approveFetch = vi.fn<BrowserFetch>(async (path, init) => {
      if (!path.endsWith("/approve")) return send(path, init);
      const headers = new Headers(init.headers);
      headers.set("x-pi-view", "email-plan");
      const res = await send(path, { ...init, headers });
      approvedUpdate = (await res.clone().json() as { readonly plan_html?: string }).plan_html;
      return res;
    });
    new Script(app).runInNewContext({
      document: {
        body: { getAttribute: () => "plan" },
        querySelectorAll: () => [],
        querySelector: (query: string) => {
          const name = query.match(/^meta\[name="([^"]+)"\]$/u)?.[1];
          const value = name === undefined ? undefined : getMeta(name);
          return value === undefined ? null : { getAttribute: () => value };
        },
        getElementById: (id: string) => id === "pi-approve"
          ? { addEventListener: (_: string, callback: () => void) => { clickApprove = callback; } }
          : null,
      },
      fetch: approveFetch, window: { location: { reload } },
    });
    expect(approveFetch).not.toHaveBeenCalled();
    clickApprove?.();
    await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
    expect(approveFetch.mock.calls.map(([path]) => path)).toEqual([`${planPath}/challenge`, `${planPath}/approve`]);
    expect(host.status()).toMatchObject({ sends: 0, queries: 0 });
    expect(approvedUpdate).toContain(`name="pi-plan-id" content="${planId}"`);
    expect(approvedUpdate).toContain('id="pi-dispatch"');
    expect(approvedUpdate).not.toMatch(/<style|<script/u);
    expect((await post(`${planPath}/approve`, approvalInput)).status).toBe(409);

    const approved = await (await send(`${planPath}/page`)).text();
    expect(approved).toMatch(
      /<button id="pi-dispatch" type="button">执行方案<\/button>/u,
    );
    expect(approved).not.toContain('id="pi-approve"');
    const dispatchInput = {
      expected_revision: Number(approved.match(/name="pi-plan-revision" content="(\d+)"/u)?.[1]),
      approval_id: approved.match(/name="pi-approval-id" content="([^"]+)"/u)?.[1],
    };
    expect(dispatchInput.approval_id).toBeDefined();
    const dispatched = await post(`${planPath}/dispatch`, dispatchInput, { "x-pi-view": "email-plan" });
    expect(dispatched.status).toBe(200);
    const { plan_html: dispatchUpdate } = await dispatched.json() as { readonly plan_html: string };
    expect(dispatchUpdate).toContain('id="pi-email-receipt"');
    expect(dispatchUpdate).not.toContain('id="pi-dispatch"');
    const readReceipt = async () => {
      const result = await send(planPath);
      expect(result.status).toBe(200);
      const { plan } = await result.json() as {
        plan: { plan_id: string; view: { receipt: {
          receipt_id: string; operation_id: string; execution_state: string; verification: string;
        } } };
      };
      expect(plan.plan_id).toBe(planId);
      expect(plan.view.receipt.receipt_id).toBeTruthy();
      return plan.view.receipt;
    };
    const firstReceipt = await readReceipt();
    if (responseLost) {
      expect(firstReceipt.execution_state).toBe("unknown");
      expect(host.status()).toMatchObject({ sends: 1, queries: 0 });
      const recoveryPage = await (await send(`${planPath}/page`)).text();
      expect(recoveryPage).toContain("执行结果尚未确认");
      expect(recoveryPage).toContain("执行回执");
      expect(recoveryPage).toContain('href="/mobile/ledger"');
      expect(recoveryPage).not.toMatch(/id="pi-(?:approve|dispatch|return)"/u);
      const ledger = await (await send("/mobile/ledger")).text();
      const link = ledger.match(/href="(\/mobile\/ledger\/email_action\/[^"]+\/page)"/u)?.[1];
      expect(link).toBeDefined();
      expect(await (await send(link!)).text()).toContain(`name="pi-plan-id" content="${planId}"`);
      clock.advanceMs(30_000);
      expect(await readReceipt()).toEqual(firstReceipt);
    }
    expect((await post(`${planPath}/dispatch`, dispatchInput)).status).toBe(409);
    const receiptPage = await (await send(`${planPath}/page`)).text();
    expect(receiptPage).toContain(`data-record="${planId}"`);
    expect(receiptPage).toContain("核验结果");
    let clickDirectReconcile: (() => void) | undefined;
    let directReconciled: Response | undefined;
    const directReconcileButton = {
      disabled: false,
      ariaBusy: null as string | null,
      textContent: "核验结果",
      addEventListener: (_: string, listener: () => void) => { clickDirectReconcile = listener; },
      getAttribute: (name: string) => name === "data-ledger"
        ? "email_action"
        : name === "data-record" ? planId : null,
    };
    const directStatus = { textContent: "", className: "", appendChild: () => undefined };
    const directReconcile = vi.fn(async (path: string, init: RequestInit) => {
      const headers = new Headers(init.headers);
      headers.set("x-pi-view", "email-plan");
      const response = await browserFetch(path, { ...init, headers });
      directReconciled = response.clone();
      return response;
    });
    new Script(app).runInNewContext({
      document: {
        body: { getAttribute: () => "plan" },
        querySelector: (selector: string) => selector === 'meta[name="pi-csrf"]'
          ? { getAttribute: () => browserHeaders.get(MOBILE_CSRF_HEADER) ?? "" } : null,
        querySelectorAll: (selector: string) => selector === "button[data-reconcile]"
          ? [directReconcileButton] : [],
        getElementById: (id: string) => id === "pi-status" ? directStatus : null,
      },
      fetch: directReconcile,
      window: { location: { reload: vi.fn() } },
    });
    expect(directReconcile).not.toHaveBeenCalled();
    clickDirectReconcile?.();
    await vi.waitFor(() => expect(directReconciled?.status).toBe(200));
    expect(directReconcile).toHaveBeenCalledOnce();
    expect(directReconcile).toHaveBeenCalledWith("/mobile/ledger/reconcile", expect.objectContaining({
      method: "POST", body: JSON.stringify({ ledger: "email_action", record_id: planId }),
    }));
    const checked = directReconciled!;
    expect(checked.status).toBe(200);
    const { plan_html: checkedUpdate } = await checked.json() as { readonly plan_html: string };
    expect(checkedUpdate).toContain('id="pi-email-plan-state" class="mobile-state">已核验');
    expect(checkedUpdate).not.toContain("data-reconcile");
    expect(await readReceipt()).toMatchObject({
      receipt_id: firstReceipt.receipt_id, operation_id: firstReceipt.operation_id,
      execution_state: "succeeded", verification: "verified",
    });
    expect(host.status()).toEqual({
      sends: 1, queries: responseLost ? 1 : 2, execution: "succeeded", verification: "verified", queriesMatchSend: true,
    });

    expect((await post("/mobile/logout", {})).status).toBe(200);
    expect((await send(`${planPath}/page`)).status).toBe(401);
    expect((await post(loginPath, {})).status).toBe(200);
    browserHeaders.set("cookie", otherCookie);
    clock.advanceMs(15 * 60_000);
    expect((await send(`${planPath}/page`)).status).toBe(401);
    expect(host.revoke()).toBe(true);
    expect((await post(loginPath, {})).status).toBe(403);
    expect((await post(`${planPath}/dispatch`, dispatchInput)).status).toBe(403);
    expect(host.status().sends).toBe(1);
  } finally {
    await host.close();
  }
});

it("persists only the local Tailscale pairing and keeps a revoked device blocked after opening the same store again", () => {
  const peer = { node_id: "SYNTHETIC-PRIVATE-TAILSCALE-NODE", user_id: "7123" };
  const env = createHarness({ webauthnOrigin: tls.origin, webauthnRpId: tls.rp_id });
  try {
    const request = new Request(`${tls.origin}/mobile/tailscale/session`, {
      method: "POST", headers: { origin: tls.origin },
    });
    const workbench = env.workbench.workbench;
    workbench.openSession(TEST_ACTOR, { code: TEST_UNLOCK_CODE });
    const ticket = workbench.beginDevicePairing(TEST_ACTOR, { label: "synthetic phone" });
    const authorize = {
      pairing_id: ticket.pairing_id, code: ticket.pairing_code, node_id: peer.node_id,
    };
    expect(() => workbench.completeTailscalePairing(env.controlActor, authorize, peer)).toThrow();
    const device = workbench.completeTailscalePairing(TEST_ACTOR, authorize, peer);
    expect(() => workbench.completeTailscalePairing(TEST_ACTOR, authorize, peer)).toThrow(expect.objectContaining({
      code: "pairing_consumed",
    }));
    const connect = () => {
      const sessions = new MobileHttpBoundary({
        policy: { origin: tls.origin, rp_id: tls.rp_id }, clock: env.clock,
      });
      return { sessions, access: new TailscaleMobileAccess(env.deps, sessions, tls.origin, device.device_id, peer) };
    };
    const first = connect();
    const session = first.access.login(request, peer);
    env.reopen();
    const reopened = connect();
    expect(reopened.access.requirePeer(request, peer).device_id).toBe(device.device_id);
    const oldCookie = session.set_cookie.split(";", 1)[0]!;
    expect(() => reopened.sessions.authenticate(new Request(`${tls.origin}/mobile/pending`, {
      headers: { cookie: oldCookie },
    }))).toThrow(expect.objectContaining({ code: "unauthenticated" }));
    expect(env.store.transaction((tx) => applyControlCommand(env.deps, tx, "device.revoke", {
      kind: "device", id: device.device_id,
    }, env.clock.now())).kind).toBe("applied");
    env.reopen();
    expect(() => connect().access.requirePeer(request, peer)).toThrow(expect.objectContaining({ code: "device_revoked" }));
    expect(env.logLines.join("\n")).not.toContain(peer.node_id);
    expect(env.logLines.join("\n").includes(ticket.pairing_code)).toBe(false);
    expect(env.logLines.join("\n").includes(oldCookie)).toBe(false);
  } finally {
    env.cleanup();
  }
});

it("limits backup password attempts and invalidates the session on expiry or revocation", async () => {
  const clock = new FixedClock();
  const host = createSyntheticMobileHost(tls, clock, { passwordPreview: true });
  try {
    const { username, password, loginPath } = host.backupLogin!;
    const login = (candidate = password, headers?: Record<string, string>) =>
      host.handle(backupForm(loginPath, { username, password: candidate }, headers));
    expect((await login(password, { origin: "https://other.example.test" })).status).toBe(403);
    expect((await login(password, { origin: "null" })).status).toBe(403);
    expect((await login(password, { "sec-fetch-site": "cross-site" })).status).toBe(403);
    expect((await login("x".repeat(1024))).status).toBe(413);
    for (let attempt = 0; attempt < 4; attempt += 1) {
      expect((await login("wrong")).status).toBe(401);
    }
    expect((await login()).status).toBe(429);
    clock.advanceMs(60_000);
    const first = await login();
    const second = await login();
    const preview = (session: Response) => host.handle(new Request(`${tls.origin}${backupPreview}`, {
      headers: { cookie: session.headers.get("set-cookie")!.split(";", 1)[0]! },
    }));
    expect(first.status).toBe(303);
    expect(second.status).toBe(303);
    expect((await preview(first)).status).toBe(401);
    expect((await preview(second)).status).toBe(200);
    clock.advanceMs(5 * 60_000);
    expect((await preview(second)).status).toBe(401);

    const active = await login();
    expect((await preview(active)).status).toBe(200);
    expect(host.revoke()).toBe(true);
    expect((await preview(active)).status).toBe(403);
    const revoked = await login();
    expect(revoked.status).toBe(403);
    expect(revoked.headers.has("set-cookie")).toBe(false);
    host.stopAccepting();
    expect((await login()).status).toBe(503);
    expect(host.status()).toMatchObject({ sends: 0, queries: 0, execution: null });
  } finally {
    await host.close();
  }
});

it.each([
  ["an unreadable receipt", () => new Response("<html>synthetic gateway response</html>")],
  ["a different action", () => Response.json({ dispatch: { plan_id: "other-plan" } })],
  ["a conflict response", () => Response.json({ error: { code: "approval_consumed" } }, { status: 409 })],
] as const)("does not reopen the execute button after %s", async (_name, response) => {
  const send = vi.fn(async () => response());
  const page = runDispatchPage(MOBILE_APP_SCRIPT, {
    "pi-plan-id": "approved-plan", "pi-plan-revision": "2", "pi-approval-id": "approved-once",
  }, send);
  page.click();
  await vi.waitFor(() => expect(page.status.textContent).toContain("执行结果尚未确认"));
  page.click();
  expect(send).toHaveBeenCalledOnce();
  expect(page.button.disabled).toBe(true);
  expect(page.links).toEqual([]);
  expect(page.reload).toHaveBeenCalledOnce();
});

it("refreshes the plan page after receiving the current action's execution response", async () => {
  const send = vi.fn(async () => Response.json({ dispatch: { plan_id: "approved-plan" } }));
  const page = runDispatchPage(MOBILE_APP_SCRIPT, {
    "pi-plan-id": "approved-plan", "pi-plan-revision": "2", "pi-approval-id": "approved-once",
  }, send);
  page.click();
  await vi.waitFor(() => expect(page.reload).toHaveBeenCalledOnce());
  expect(send).toHaveBeenCalledOnce();
  expect(page.links).toEqual([]);
});

it("allows five minutes for first enrollment on the synthetic host, then expires the grant", async () => {
  const clock = new FixedClock();
  const issuedAt = Date.parse(clock.now());
  const host = createSyntheticMobileHost(tls, clock);
  try {
    const begin = () => host.handle(new Request(`${tls.origin}/mobile/enroll/begin`, {
      method: "POST", headers: { origin: tls.origin, "x-pi-enrollment": host.enrollment.code },
    }));
    expect(Date.parse(host.enrollment.expiresAt) - issuedAt).toBe(5 * 60_000);
    clock.advanceMs(5 * 60_000 - 1);
    expect((await begin()).status).toBe(200);
    clock.advanceMs(1);
    expect((await begin()).status).toBe(403);
    expect(host.status().sends).toBe(0);
  } finally {
    await host.close();
  }
});

it("stops new requests immediately, waits for pending work and removes only this host's temporary store", async () => {
  const parent = tmpdir();
  const sibling = mkdtempSync(join(parent, "pi-gate03-unrelated-test-"));
  const before = new Set(readdirSync(parent));
  const host = createSyntheticMobileHost(tls, new FixedClock());
  let finishBody: () => void = () => undefined;
  try {
    const created = readdirSync(parent).filter((entry) => entry.startsWith("pi-gate03-host-") && !before.has(entry));
    expect(created).toHaveLength(1);
    const root = join(parent, created[0] ?? "");
    const headers = {
      origin: tls.origin, "content-type": "application/json", "x-pi-enrollment": host.enrollment.code,
    };
    const start = await host.handle(new Request(`${tls.origin}/mobile/enroll/begin`, { method: "POST", headers }));
    expect(start.status).toBe(200);
    const { challenge } = await start.json() as { challenge: string };
    const proof = registrationResponse(createKeyFixture(), { challenge, origin: tls.origin, rpId: tls.rp_id });
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(JSON.stringify(proof)));
        finishBody = () => {
          controller.close();
          finishBody = () => undefined;
        };
      },
    });
    const init: RequestInit & { duplex: "half" } = { method: "POST", headers, body, duplex: "half" };
    const request = new Request(`${tls.origin}/mobile/enroll/complete`, init);
    const pending = host.handle(request);
    expect(request.body?.locked).toBe(true);

    const closing = host.close();
    expect(host.close()).toBe(closing);
    const blocked = await host.handle(new Request(`${tls.origin}/mobile/enroll/begin`, { method: "POST", headers }));
    expect(blocked.status).toBe(503);
    expect(blocked.headers.get("cache-control")).toContain("no-store");
    expect(await blocked.json()).toEqual({ error: { code: "host_closed" } });
    expect(existsSync(root)).toBe(true);
    expect(host.status()).toMatchObject({ sends: 0, queries: 0 });

    finishBody();
    const abandoned = await pending;
    expect(abandoned.status).toBe(403);
    expect(abandoned.headers.has("set-cookie")).toBe(false);
    await closing;
    expect(existsSync(root)).toBe(false);
    expect(existsSync(sibling)).toBe(true);
  } finally {
    finishBody();
    await host.close();
    rmdirSync(sibling);
  }
});

it("adapts relative HTTPS requests only for the configured authority", async () => {
  const socket = new Socket(); // No socket is connected or bound.
  try {
    const authority = new URL(tls.origin).host;
    const incoming = (host: string[], path: string, method = "GET") => {
      const message = new IncomingMessage(socket);
      message.url = path;
      message.method = method;
      Object.defineProperty(message, "headersDistinct", { value: {
        host, origin: [tls.origin], "x-forwarded-host": [authority], "content-type": ["application/json"],
        "sec-fetch-mode": ["navigate"], "sec-fetch-dest": ["document"],
      } });
      return message;
    };
    expect(gate03Request(tls.origin, incoming(["other.example.test"], "/mobile"))).toBeUndefined();
    expect(gate03Request(tls.origin, incoming([authority, authority], "/mobile"))).toBeUndefined();
    expect(gate03Request(tls.origin, incoming([authority], `${tls.origin}/mobile`))).toBeUndefined();
    expect(gate03Request(tls.origin, incoming([authority], "//other.example.test/mobile"))).toBeUndefined();
    const message = incoming([authority], "/mobile/login/begin", "POST");
    message.push(Buffer.from('{"device_id":"test"}'));
    message.push(null);
    const request = gate03Request(tls.origin, message);
    expect(request?.url).toBe(`${tls.origin}/mobile/login/begin`);
    expect(request?.headers.has("x-forwarded-host")).toBe(false);
    expect(request?.headers.get("sec-fetch-mode")).toBe("navigate");
    expect(request?.headers.get("sec-fetch-dest")).toBe("document");
    expect(await request?.json()).toEqual({ device_id: "test" });
  } finally {
    socket.destroy();
  }
});
