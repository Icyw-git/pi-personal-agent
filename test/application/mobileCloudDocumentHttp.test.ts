/**
 * 云文档按链接读取与显式加入收集箱。
 *
 * 使用固定合成的 HTTPS origin、内存文档与临时私有库；不联网，也不读取真实
 * 飞书账户或文档。
 */

import { afterEach, describe, expect, it } from "vitest";
import { FakeCloudDocumentReader } from "../../src/adapters/fake/fakeCloudDocumentReader.js";
import { CloudDocumentService } from "../../src/application/cloudDocumentService.js";
import {
  createMobileHttpHandler,
  createMobileServices,
} from "../../src/application/services.js";
import { TailscaleMobileAccess } from "../../src/application/tailscaleMobileAccess.js";
import { makeInboxItemId } from "../../src/contracts/ids.js";
import { MOBILE_CSRF_HEADER } from "../../src/contracts/mobileHttp.js";
import { Es256WebAuthnVerifier } from "../../src/adapters/webauthn/webAuthnVerifier.js";
import {
  createHarness,
  TEST_ACTOR,
  TEST_UNLOCK_CODE,
  type Harness,
} from "../support/harness.js";

const ORIGIN = "https://workbench.pi.local";
const RP_ID = "workbench.pi.local";
const PEER = { node_id: "SYNTHETIC-CLOUD-DOCUMENT-PHONE", user_id: "9125" };
const DOCUMENT_ORIGIN = "https://docs.example.test";
const DOCUMENT_URL = `${DOCUMENT_ORIGIN}/doc/synthetic-plan`;
const DOCUMENT_ID = "synthetic-doc-plan";
const TITLE = "GATE-04 合成项目资料";
const CONTENT_CANARY = "CANARY-CLOUD-DOCUMENT-BODY-7b2e";

interface Fixture {
  readonly harness: Harness;
  readonly reader: FakeCloudDocumentReader;
  readonly handler: {
    handle(request: Request): Promise<Response>;
  };
}

const fixtures: Fixture[] = [];

afterEach(() => {
  while (fixtures.length > 0) {
    fixtures.pop()?.harness.cleanup();
  }
});

function setup(): Fixture {
  const harness = createHarness({
    webauthnVerifier: new Es256WebAuthnVerifier(),
  });
  const reader = new FakeCloudDocumentReader({
    origin: DOCUMENT_ORIGIN,
    account_id: "synthetic-feishu-user",
    account_label: "合成飞书账户",
    documents: [
      {
        document_id: DOCUMENT_ID,
        url: DOCUMENT_URL,
        title: TITLE,
        content: `${CONTENT_CANARY}\n下一步：核对文档中的提交范围。`,
        revision: 1,
        observed_at: "2026-11-20T10:00:00.000Z",
      },
    ],
  });
  const cloudDocuments = new CloudDocumentService(
    harness.deps,
    reader,
    harness.services.inbox,
  );
  const workbench = harness.workbench.workbench;
  workbench.openSession(TEST_ACTOR, { code: TEST_UNLOCK_CODE });
  const pairing = workbench.beginDevicePairing(TEST_ACTOR, {
    label: "云文档测试手机",
  });
  const completion = workbench.completeTailscalePairing(
    TEST_ACTOR,
    {
      pairing_id: pairing.pairing_id,
      code: pairing.pairing_code,
      node_id: PEER.node_id,
    },
    PEER,
  );
  const services = createMobileServices({
    deps: harness.deps,
    verifier: new Es256WebAuthnVerifier(),
    origin: ORIGIN,
    rpId: RP_ID,
  });
  const tailscale = new TailscaleMobileAccess(
    harness.deps,
    services.http,
    ORIGIN,
    completion.device_id,
    PEER,
  );
  const handler = createMobileHttpHandler({
    services,
    tailscale,
    deviceApprovals: harness.workbench.deviceApprovals,
    drafts: harness.actionCenter.drafts,
    inbox: harness.services.inbox,
    commitments: harness.services.commitments,
    ledger: harness.workbench.mobileLedger,
    review: harness.services.review,
    cloudDocuments,
  });
  const fixture = {
    harness,
    reader,
    handler: {
      handle: (request: Request) => handler.handle(request, PEER),
    },
  };
  fixtures.push(fixture);
  return fixture;
}

function request(
  path: string,
  init: {
    readonly method?: string | undefined;
    readonly body?: unknown;
    readonly cookie?: string | undefined;
    readonly csrf?: string | undefined;
    readonly origin?: string | undefined;
  } = {},
): Request {
  const headers = new Headers();
  if (init.cookie !== undefined) headers.set("cookie", init.cookie);
  if (init.csrf !== undefined) headers.set(MOBILE_CSRF_HEADER, init.csrf);
  if (init.origin !== undefined) headers.set("origin", init.origin);
  if (init.body !== undefined) headers.set("content-type", "application/json");
  return new Request(`${ORIGIN}${path}`, {
    method: init.method ?? "GET",
    headers,
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  });
}

function cookieOf(response: Response): string {
  return response.headers.get("set-cookie")?.split(";", 1)[0] ?? "";
}

async function login(fixture: Fixture): Promise<{
  readonly cookie: string;
  readonly csrf: string;
}> {
  const loginResponse = await fixture.handler.handle(
    request("/mobile/tailscale/session", {
      method: "POST",
      origin: ORIGIN,
    }),
  );
  expect(loginResponse.status).toBe(200);
  const cookie = cookieOf(loginResponse);
  const home = await fixture.handler.handle(request("/mobile", { cookie }));
  expect(home.status).toBe(200);
  const html = await home.text();
  expect(html).toContain('href="/mobile/documents/page"');
  const csrf = html.match(/name="pi-csrf" content="([^"]+)"/u)?.[1];
  if (csrf === undefined) throw new Error("missing mobile CSRF token");
  return { cookie, csrf };
}

function writeSession(
  path: string,
  body: unknown,
  session: { readonly cookie: string; readonly csrf: string },
): Request {
  return request(path, {
    method: "POST",
    body,
    cookie: session.cookie,
    csrf: session.csrf,
    origin: ORIGIN,
  });
}

async function jsonBody(response: Response): Promise<Record<string, unknown>> {
  return await response.json() as Record<string, unknown>;
}

function inboxCount(fixture: Fixture): number {
  return fixture.harness.store.read((tx) => tx.countInboxItems());
}

async function preview(
  fixture: Fixture,
  session: { readonly cookie: string; readonly csrf: string },
): Promise<Record<string, unknown>> {
  const response = await fixture.handler.handle(
    writeSession("/mobile/documents/read", { url: DOCUMENT_URL }, session),
  );
  expect(response.status).toBe(200);
  return (await jsonBody(response)).preview as Record<string, unknown>;
}

function addBody(document: Record<string, unknown>): Record<string, unknown> {
  return {
    url: DOCUMENT_URL,
    expected_document_id: document.document_id,
    expected_revision: document.revision,
    expected_content_digest: document.content_digest,
  };
}

describe("手机云文档读取与收集", () => {
  it("预览不写收集箱，显式加入后绑定来源且重复加入复用原项", async () => {
    const fixture = setup();
    const session = await login(fixture);

    const page = await fixture.handler.handle(
      request("/mobile/documents/page", { cookie: session.cookie }),
    );
    expect(page.status).toBe(200);
    const pageHtml = await page.text();
    expect(pageHtml).toContain('id="pi-document-url"');
    expect(pageHtml).toContain('id="pi-document-read"');
    expect(pageHtml).not.toContain(CONTENT_CANARY);

    const firstPreview = await preview(fixture, session);
    expect(firstPreview).toMatchObject({
      account_label: "合成飞书账户",
      document_id: DOCUMENT_ID,
      title: TITLE,
      content: expect.stringContaining(CONTENT_CANARY),
      source_url: DOCUMENT_URL,
      revision: 1,
    });
    expect(inboxCount(fixture)).toBe(0);

    const firstAdd = await fixture.handler.handle(
      writeSession("/mobile/documents/add", addBody(firstPreview), session),
    );
    expect(firstAdd.status).toBe(200);
    const firstResult = (await jsonBody(firstAdd)).inbox as Record<string, unknown>;
    expect(firstResult.revision).toBe(1);
    expect(inboxCount(fixture)).toBe(1);

    const secondAdd = await fixture.handler.handle(
      writeSession("/mobile/documents/add", addBody(firstPreview), session),
    );
    expect(secondAdd.status).toBe(200);
    expect((await jsonBody(secondAdd)).inbox).toMatchObject({
      inbox_item_id: firstResult.inbox_item_id,
    });
    expect(inboxCount(fixture)).toBe(1);

    const detail = await fixture.harness.store.read((tx) =>
      tx.findInboxItem(makeInboxItemId(String(firstResult.inbox_item_id))),
    );
    expect(detail).toMatchObject({
      source: {
        source_kind: "document",
        source_id: DOCUMENT_ID,
        source_url: DOCUMENT_URL,
        connector_id: "fake-cloud-documents",
      },
      content_revision: 1,
    });
    expect(fixture.reader.readCount).toBe(3);

    const inboxPage = await fixture.handler.handle(
      request(`/mobile/inbox/${String(firstResult.inbox_item_id)}/page`, {
        cookie: session.cookie,
      }),
    );
    expect(inboxPage.status).toBe(200);
    const inboxHtml = await inboxPage.text();
    expect(inboxHtml).toContain("查看云文档");
    expect(inboxHtml).toContain(TITLE);
    expect(inboxHtml).toContain("打开原文");
    expect(inboxHtml).toContain(CONTENT_CANARY);
    expect(fixture.harness.logLines.join("\n")).not.toContain(CONTENT_CANARY);

    fixture.harness.reopen();
    expect(inboxCount(fixture)).toBe(1);
    expect(
      fixture.harness.store.read((tx) =>
        tx.findInboxItem(makeInboxItemId(String(firstResult.inbox_item_id))),
      ),
    ).toMatchObject({
      source: {
        source_kind: "document",
        source_id: DOCUMENT_ID,
        source_url: DOCUMENT_URL,
        connector_id: "fake-cloud-documents",
      },
      content_revision: 1,
    });
  });

  it("文档更新后旧预览不能写入，重新读取会更新同一收集项", async () => {
    const fixture = setup();
    const session = await login(fixture);
    const firstPreview = await preview(fixture, session);
    const firstAdd = await fixture.handler.handle(
      writeSession("/mobile/documents/add", addBody(firstPreview), session),
    );
    const firstInbox = (await jsonBody(firstAdd)).inbox as Record<string, unknown>;

    fixture.reader.updateDocument(DOCUMENT_ID, {
      title: `${TITLE}（更新）`,
      content: "CANARY-CLOUD-DOCUMENT-UPDATED-9a1c",
    });
    const staleAdd = await fixture.handler.handle(
      writeSession("/mobile/documents/add", addBody(firstPreview), session),
    );
    expect(staleAdd.status).toBe(409);
    expect((await jsonBody(staleAdd)).error).toMatchObject({
      code: "revision_conflict",
    });
    expect(inboxCount(fixture)).toBe(1);

    const secondPreview = await preview(fixture, session);
    expect(secondPreview.revision).toBe(2);
    const secondAdd = await fixture.handler.handle(
      writeSession("/mobile/documents/add", addBody(secondPreview), session),
    );
    expect(secondAdd.status).toBe(200);
    expect((await jsonBody(secondAdd)).inbox).toMatchObject({
      inbox_item_id: firstInbox.inbox_item_id,
      revision: 2,
    });
    expect(inboxCount(fixture)).toBe(1);
  });

  it.each([
    ["forbidden", "scope_denied"],
    ["reauth_required", "reauth_required"],
    ["revoked", "account_revoked"],
  ] as const)("授权状态 %s 时不读取正文", async (access, code) => {
    const fixture = setup();
    const session = await login(fixture);
    fixture.reader.setAccess(DOCUMENT_ID, access);

    const response = await fixture.handler.handle(
      writeSession("/mobile/documents/read", { url: DOCUMENT_URL }, session),
    );
    expect(response.status).toBe(
      access === "forbidden" ? 403 : access === "reauth_required" ? 401 : 409,
    );
    const body = await response.text();
    expect(body).toContain(code);
    expect(body).not.toContain(CONTENT_CANARY);
    expect(inboxCount(fixture)).toBe(0);
    expect(fixture.harness.logLines.join("\n")).not.toContain(CONTENT_CANARY);
  });

  it("缺少写请求防护或链接不是 HTTPS 时不会调用 provider", async () => {
    const fixture = setup();
    const session = await login(fixture);
    const noCsrf = await fixture.handler.handle(
      request("/mobile/documents/read", {
        method: "POST",
        body: { url: DOCUMENT_URL },
        cookie: session.cookie,
        origin: ORIGIN,
      }),
    );
    expect(noCsrf.status).toBe(403);

    const invalidUrl = await fixture.handler.handle(
      writeSession(
        "/mobile/documents/read",
        { url: "http://docs.example.test/doc/synthetic-plan" },
        session,
      ),
    );
    expect(invalidUrl.status).toBe(400);
    expect(fixture.reader.readCount).toBe(0);
  });
});
