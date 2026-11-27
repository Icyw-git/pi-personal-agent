/**
 * 日常事务整理：手机来源列表、候选整理、确认与下一动作。
 *
 * 全部使用临时库、合成邮件来源和 Tailscale 替身；不连接真实账户、
 * 不启动监听，也不产生外部写。
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { Es256WebAuthnVerifier } from "../../src/adapters/webauthn/webAuthnVerifier.js";
import {
  createMobileHttpHandler,
  createMobileServices,
} from "../../src/application/services.js";
import { pairedDeviceActor } from "../../src/application/support.js";
import { createEmailAttachmentTool } from "../../src/application/emailAttachmentTool.js";
import { PrivateFactAgentService, PRIVATE_FACT_MANAGEMENT_TOOL_NAME } from "../../src/application/privateFactAgentService.js";
import { renderEmailContent } from "../../src/application/emailReadService.js";
import { StoredEmailAttachmentService, type MobileEmailAttachmentSource } from "../../src/application/storedEmailAttachmentService.js";
import { TailscaleMobileAccess } from "../../src/application/tailscaleMobileAccess.js";
import { MOBILE_CSRF_HEADER } from "../../src/contracts/mobileHttp.js";
import { makeDeviceId } from "../../src/contracts/ids.js";
import {
  createHarness,
  TEST_ACTOR,
  TEST_UNLOCK_CODE,
  type Harness,
} from "../support/harness.js";
import { FakeEmailAttachmentReader } from "../support/fakeEmailAttachmentReader.js";

const ORIGIN = "https://workbench.pi.local";
const RP_ID = "workbench.pi.local";
const PEER = { node_id: "SYNTHETIC-MOBILE-INBOX-PHONE", user_id: "9124" };
const ACCOUNT_ID = "synthetic_mailbox";
const SOURCE_ID = "synthetic-mail-001";
const CONTENT_CANARY = "CANARY-MOBILE-INBOX-CONTENT-2f6d";

interface Fixture {
  readonly harness: Harness;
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

function setup(emailAttachments?: MobileEmailAttachmentSource): Fixture {
  const harness = createHarness({
    webauthnVerifier: new Es256WebAuthnVerifier(),
  });
  const workbench = harness.workbench.workbench;
  workbench.openSession(TEST_ACTOR, { code: TEST_UNLOCK_CODE });
  const pairing = workbench.beginDevicePairing(TEST_ACTOR, {
    label: "事务整理测试手机",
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
    emailAttachments: emailAttachments === undefined
      ? undefined : new StoredEmailAttachmentService(harness.deps, emailAttachments),
    commitments: harness.services.commitments,
    facts: harness.services.facts,
    ledger: harness.workbench.mobileLedger,
    review: harness.services.review,
  });
  const fixture = {
    harness,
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
    readonly signal?: AbortSignal | undefined;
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
    signal: init.signal ?? null,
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
  const home = await fixture.handler.handle(
    request("/mobile", { cookie }),
  );
  expect(home.status).toBe(200);
  const html = await home.text();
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

function captureEmail(
  harness: Harness,
  requestId: string,
  revision: number,
  sourceId = SOURCE_ID,
) {
  return harness.services.inbox.captureExternal(TEST_ACTOR, {
    request_id: requestId,
    account_id: ACCOUNT_ID,
    source_kind: "email",
    source_id: sourceId,
    content_revision: revision,
    content: [
      revision === 1
        ? "回复导师的课程进度邮件"
        : "回复导师的课程进度邮件（更新）",
      "kind: obligation",
      "due: 2026-11-30 18:00",
      revision === 1 ? "next: 整理最新进度" : "next: 发送最新进度",
      `body: ${CONTENT_CANARY}-${revision}`,
    ].join("\n"),
  });
}

const ATTACHMENT_NAME = "收件附件.bin";
const ATTACHMENT_BYTES = Buffer.from([0, 45, 122, 255]);
const MAILBOX = "owner@example.test";
const ATTACHMENT_REF = "synthetic-mail-part";

function captureEmailWithAttachment(harness: Harness, revision = 1, accountId = ACCOUNT_ID) {
  return harness.services.inbox.captureExternal(TEST_ACTOR, {
    request_id: `r6-attachment-${accountId}-${revision}`,
    account_id: accountId, source_kind: "email", source_id: SOURCE_ID, content_revision: revision,
    content: renderEmailContent({
      remote_message_id: SOURCE_ID, thread_id: "",
      observed_at: harness.clock.now(), from: "sender@example.test", subject: "合成邮件",
      text_plain: `正文版本 ${revision}`, html_only: false, body_not_inlined: false,
      attachments: [
        { file_name: ATTACHMENT_NAME, content_type: "application/octet-stream",
          size_bytes: ATTACHMENT_BYTES.length, source_ref: ATTACHMENT_REF },
        { file_name: "legacy.txt", content_type: "text/plain", size_bytes: 20 },
      ],
    }),
  });
}

function registerAttachmentMailbox(fixture: Fixture): void {
  fixture.harness.actionCenter.accounts.connectSynthetic(TEST_ACTOR, {
    account_id: ACCOUNT_ID, subject: MAILBOX, connector_id: "fake-email",
  });
}

function slowAttachmentSource() {
  let markStarted!: (signal: AbortSignal) => void;
  let finish!: (file: { content: Uint8Array }) => void;
  const started = new Promise<AbortSignal>((resolve) => { markStarted = resolve; });
  const late = new Promise<{ content: Uint8Array }>((resolve) => { finish = resolve; });
  const source: MobileEmailAttachmentSource = {
    accountId: ACCOUNT_ID,
    connector: {
      readSubject: async () => ({ email_address: MAILBOX }),
      readAttachment: async ({ signal }) => {
        if (signal === undefined) throw new Error("missing signal");
        markStarted(signal);
        return late;
      },
    },
  };
  return { source, started, finish: () => finish({ content: ATTACHMENT_BYTES }) };
}

describe("手机单封邮件附件下载", () => {
  it("已授权邮件才生成链接，访问时核验登录、版本、账号和附件序号", async () => {
    const reader = new FakeEmailAttachmentReader();
    reader.set({ account_id: ACCOUNT_ID, remote_message_id: SOURCE_ID, source_ref: ATTACHMENT_REF }, ATTACHMENT_BYTES);
    let readSubjectCalls = 0;
    let authenticated = MAILBOX;
    const source: MobileEmailAttachmentSource = {
      accountId: ACCOUNT_ID,
      connector: {
        readSubject: async () => { readSubjectCalls += 1; return { email_address: authenticated }; },
        readAttachment: (input) => reader.readAttachment(input),
      },
    };
    const fixture = setup(source);
    registerAttachmentMailbox(fixture);
    const item = captureEmailWithAttachment(fixture.harness);
    const other = captureEmailWithAttachment(fixture.harness, 1, "another_mailbox");
    const session = await login(fixture);
    const get = (path: string) => fixture.handler.handle(request(path, { cookie: session.cookie }));
    const detail = `/mobile/inbox/${item.inbox_item_id}`;
    const attachment = `${detail}/attachments/${item.revision}/1`;
    const html = await (await get(`${detail}/page`)).text();
    expect(html).toContain(`href="${attachment}" download`);
    expect(html).not.toContain(`/attachments/${item.revision}/2`);
    expect(html).not.toContain(ATTACHMENT_REF);
    expect(await (await get(`/mobile/inbox/${other.inbox_item_id}/page`)).text()).not.toContain(" download>");
    expect((await fixture.handler.handle(request(attachment))).status).toBe(401);
    expect((await get(`${detail}/attachments/${item.revision}/2`)).status).toBe(409);
    expect((await get(`/mobile/inbox/${other.inbox_item_id}/attachments/${other.revision}/1`)).status).toBe(409);
    expect(readSubjectCalls).toBe(0);
    expect(reader.calls).toHaveLength(0);

    authenticated = "different@example.test";
    const wrongMailbox = await get(attachment);
    expect(wrongMailbox.status).toBe(403);
    expect(await wrongMailbox.json()).toEqual({ error: { code: "account_subject_mismatch" } });
    expect(reader.calls).toHaveLength(0);

    authenticated = MAILBOX;
    const file = await get(attachment);
    expect(file.status).toBe(200);
    expect(file.headers.get("content-type")).toBe("application/octet-stream");
    expect(file.headers.get("cache-control")).toContain("no-store");
    expect(file.headers.get("content-disposition")).toContain(`filename*=UTF-8''${encodeURIComponent(ATTACHMENT_NAME)}`);
    expect(Buffer.from(await file.arrayBuffer())).toEqual(ATTACHMENT_BYTES);
    expect(reader.calls).toEqual([expect.objectContaining({ source_ref: ATTACHMENT_REF })]);

    const [device] = fixture.harness.store.read((tx) => tx.listDevices());
    if (device === undefined) throw new Error("missing paired device");
    const history = createEmailAttachmentTool(pairedDeviceActor(device.device_id), {
      list_previous_email_sources: () => [{
        kind: "email_source", object_id: item.inbox_item_id, revision: item.revision,
      }],
      record_output: () => { throw new Error("listing must not create a file"); },
    }, { source: new StoredEmailAttachmentService(fixture.harness.deps, source) });
    const listHistory = async () => JSON.parse(await history.tool.execute(
      "list-mail", { operation: "list" }, undefined, undefined,
    ));
    expect(await listHistory()).toMatchObject({
      email_attachments: [{ email_index: 1, attachments: [{ name: ATTACHMENT_NAME }] }],
    });
    captureEmailWithAttachment(fixture.harness, 2);
    expect(await listHistory()).toEqual({ email_attachments: [] });
    await expect(history.tool.execute(
      "read-old-mail", { email_index: 1, attachment_index: 1 }, undefined, undefined,
    )).rejects.toMatchObject({ code: "revision_conflict" });
    expect((await get(attachment)).status).toBe(409);
    expect(readSubjectCalls).toBe(2);
    expect(reader.calls).toHaveLength(1);
  });

  it("下载期间撤销邮箱后不返回附件字节", async () => {
    const fixture = setup({
      accountId: ACCOUNT_ID,
      connector: {
        readSubject: async () => ({ email_address: MAILBOX }),
        readAttachment: async () => {
          fixture.harness.actionCenter.accounts.revoke(TEST_ACTOR, { account_id: ACCOUNT_ID, expected_revision: 1 });
          return { content: ATTACHMENT_BYTES };
        },
      },
    });
    registerAttachmentMailbox(fixture);
    const item = captureEmailWithAttachment(fixture.harness);
    const session = await login(fixture);
    const response = await fixture.handler.handle(request(
      `/mobile/inbox/${item.inbox_item_id}/attachments/${item.revision}/1`, { cookie: session.cookie },
    ));
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: { code: "account_revoked" } });
    expect(response.headers.get("content-disposition")).toBeNull();
  });

  it.each(["disconnect", "deadline"] as const)("手机附件读取在 %s 时取消，迟到字节不进入响应", async (mode) => {
    const { source, started, finish } = slowAttachmentSource();
    const fixture = setup(source);
    registerAttachmentMailbox(fixture);
    const item = captureEmailWithAttachment(fixture.harness);
    const session = await login(fixture);
    const controller = new AbortController();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const reading = fixture.handler.handle(request(
        `/mobile/inbox/${item.inbox_item_id}/attachments/${item.revision}/1`,
        { cookie: session.cookie, signal: controller.signal },
      ));
      const signal = await started;
      if (mode === "deadline") await vi.advanceTimersByTimeAsync(15_000);
      else controller.abort();
      const response = await reading;
      expect(signal.aborted).toBe(true);
      expect(await response.json()).toEqual({
        error: { code: mode === "deadline" ? "deadline_exceeded" : "precondition_failed" },
      });
      expect(response.headers.get("content-disposition")).toBeNull();
    } finally {
      finish();
      vi.useRealTimers();
    }
  });

  it("Pi 停止读取时取消附件传输，不登记来源或结果文件", async () => {
    const { source, started, finish } = slowAttachmentSource();
    const fixture = setup(source);
    registerAttachmentMailbox(fixture);
    const item = captureEmailWithAttachment(fixture.harness);
    const [device] = fixture.harness.store.read((tx) => tx.listDevices());
    if (device === undefined) throw new Error("missing paired device");
    const record_artifact = vi.fn();
    const record_output = vi.fn();
    const tool = createEmailAttachmentTool(pairedDeviceActor(device.device_id), {
      record_artifact, record_output,
    }, { source: new StoredEmailAttachmentService(fixture.harness.deps, source) });
    tool.describe({ object_id: item.inbox_item_id, revision: item.revision });
    const controller = new AbortController();
    const reading = expect(tool.tool.execute("attach-mail", {
      operation: "attach", email_index: 1, attachment_index: 1,
    }, controller.signal, undefined)).rejects.toMatchObject({ code: "precondition_failed" });
    const signal = await started;
    controller.abort();
    try {
      await reading;
      expect(signal.aborted).toBe(true);
      expect(record_artifact).not.toHaveBeenCalled();
      expect(record_output).not.toHaveBeenCalled();
    } finally {
      finish();
    }
  });
});

describe("手机事务整理", () => {
  it("列表按用户可辨认的来源命名", async () => {
    const fixture = setup();
    fixture.harness.services.inbox.captureExternal(TEST_ACTOR, {
      request_id: "message-source-request",
      account_id: ACCOUNT_ID,
      source_kind: "message",
      source_id: "synthetic-message-source",
      content_revision: 1,
      content: "合成群聊消息\nkind: note\nbody: 仅用于来源名称回归",
    });
    const session = await login(fixture);

    const home = await fixture.handler.handle(
      request("/mobile", { cookie: session.cookie }),
    );
    expect(home.status).toBe(200);
    const html = await home.text();
    expect(html).toContain("消息整理");
    expect(html).not.toContain("来源整理");
  });

  it("列表不泄露正文，更新归到原项，确认后显示下一动作", async () => {
    const fixture = setup();
    const first = captureEmail(fixture.harness, "mail-request-1", 1);
    const session = await login(fixture);

    const home = await fixture.handler.handle(
      request("/mobile", { cookie: session.cookie }),
    );
    const homeHtml = await home.text();
    expect(homeHtml).toContain(
      `/mobile/inbox/${encodeURIComponent(first.inbox_item_id)}/page`,
    );
    expect(homeHtml).toContain("待整理");
    expect(homeHtml).not.toContain(CONTENT_CANARY);

    const detailResponse = await fixture.handler.handle(
      request(`/mobile/inbox/${first.inbox_item_id}`, {
        cookie: session.cookie,
      }),
    );
    expect(detailResponse.status).toBe(200);
    const firstDetail = await jsonBody(detailResponse);
    const firstInbox = firstDetail.inbox as Record<string, unknown>;
    expect(firstInbox.content).toContain(`${CONTENT_CANARY}-1`);
    expect(firstInbox.revision).toBe(first.revision);

    fixture.harness.clock.advanceMs(60_000);
    const updated = captureEmail(fixture.harness, "mail-request-2", 2);
    expect(updated.inbox_item_id).toBe(first.inbox_item_id);

    const triage = await fixture.handler.handle(
      writeSession(
        `/mobile/inbox/${first.inbox_item_id}/triage`,
        { expected_revision: updated.revision },
        session,
      ),
    );
    expect(triage.status).toBe(200);
    const triageBody = await jsonBody(triage);
    const result = triageBody.result as Record<string, unknown>;
    const candidate = result.candidate as Record<string, unknown>;
    expect(candidate).toMatchObject({
      state: "candidate",
      kind: "obligation",
    });

    const candidatePage = await fixture.handler.handle(
      request(`/mobile/inbox/${first.inbox_item_id}/page`, {
        cookie: session.cookie,
      }),
    );
    expect(candidatePage.status).toBe(200);
    const candidateHtml = await candidatePage.text();
    expect(candidateHtml).toContain("截止未定，待确认");
    expect(candidateHtml).toContain("发送最新进度");
    expect(candidateHtml).toContain("确认此事务");
    expect(candidateHtml).toContain("<summary>技术信息</summary>");
    expect(candidateHtml).toContain("待办事务 · 候选待确认");
    expect(candidateHtml.lastIndexOf(String(candidate.commitment_id))).toBeGreaterThan(
      candidateHtml.indexOf("<summary>技术信息</summary>"),
    );

    const confirm = await fixture.handler.handle(
      writeSession(
        `/mobile/inbox/${first.inbox_item_id}/confirm`,
        {
          commitment_id: candidate.commitment_id,
          expected_revision: candidate.revision,
        },
        session,
      ),
    );
    expect(confirm.status).toBe(200);
    expect((await jsonBody(confirm)).result).toMatchObject({
      commitment_id: candidate.commitment_id,
      state: "confirmed",
    });

    const confirmedPage = await fixture.handler.handle(
      request(`/mobile/inbox/${first.inbox_item_id}/page`, {
        cookie: session.cookie,
      }),
    );
    expect(confirmedPage.status).toBe(200);
    const confirmedHtml = await confirmedPage.text();
    expect(confirmedHtml).toContain("事务已确认");
    expect(confirmedHtml).toContain("下一动作：</strong>发送最新进度");
    expect(confirmedHtml).not.toContain('id="pi-inbox-confirm"');
    expect(confirmedHtml).toContain('href="/mobile">返回待处理</a>');

    expect(fixture.harness.logLines.join("\n")).not.toContain(
      CONTENT_CANARY,
    );
  });

  it("不能借另一条待处理来源的地址确认事务", async () => {
    const fixture = setup();
    const first = captureEmail(
      fixture.harness,
      "mail-request-first",
      1,
      "synthetic-mail-first",
    );
    const second = captureEmail(
      fixture.harness,
      "mail-request-second",
      1,
      "synthetic-mail-second",
    );
    const firstTriage = fixture.harness.services.inbox.triage(TEST_ACTOR, {
      inbox_item_id: first.inbox_item_id,
      expected_revision: first.revision,
    });
    const secondTriage = fixture.harness.services.inbox.triage(TEST_ACTOR, {
      inbox_item_id: second.inbox_item_id,
      expected_revision: second.revision,
    });
    const firstCandidate = firstTriage.candidate;
    const secondCandidate = secondTriage.candidate;
    if (firstCandidate === undefined || secondCandidate === undefined) {
      throw new Error("synthetic commitment candidate missing");
    }
    const session = await login(fixture);

    const crossed = await fixture.handler.handle(
      writeSession(
        `/mobile/inbox/${first.inbox_item_id}/confirm`,
        {
          commitment_id: secondCandidate.commitment_id,
          expected_revision: secondCandidate.revision,
        },
        session,
      ),
    );
    expect(crossed.status).toBe(409);
    expect((await jsonBody(crossed)).error).toMatchObject({
      code: "precondition_failed",
    });

    const firstPage = await fixture.handler.handle(
      request(`/mobile/inbox/${first.inbox_item_id}/page`, {
        cookie: session.cookie,
      }),
    );
    const firstHtml = await firstPage.text();
    expect(firstHtml).toContain(
      `<meta name="pi-commitment-id" content="${firstCandidate.commitment_id}">`,
    );
    expect(firstHtml).toContain('id="pi-inbox-confirm"');
    expect(firstHtml).toContain('id="pi-status"');
    expect(firstHtml.match(/id="pi-status"/gu)).toHaveLength(1);
  });

  it("事实候选可确认或忽略，旧 revision 不会覆盖新状态", async () => {
    const fixture = setup();
    const owner = pairedDeviceActor(
      makeDeviceId("device_mobile_fact_candidate"),
    );
    const first = fixture.harness.services.facts.proposeInferredForPairedDevice(
      owner,
      {
        fact_id: "fact_mobile_http_first",
        kind: "preference",
        value: "CANARY-MOBILE-FACT-周五上午整理材料",
        source_id: "private_agent_mobile_http",
      },
    );
    const second = fixture.harness.services.facts.proposeInferredForPairedDevice(
      owner,
      {
        fact_id: "fact_mobile_http_second",
        kind: "project",
        value: "CANARY-MOBILE-FACT-项目代号北辰",
        source_id: "private_agent_mobile_http_second",
      },
    );
    const session = await login(fixture);

    const detail = await fixture.handler.handle(
      request(`/mobile/facts/${first.fact_id}`, {
        cookie: session.cookie,
      }),
    );
    expect(detail.status).toBe(200);
    expect((await jsonBody(detail)).fact).toMatchObject({
      fact_id: first.fact_id,
      revision: first.revision,
      kind: "preference",
      value: "CANARY-MOBILE-FACT-周五上午整理材料",
      state: "candidate",
    });

    const page = await fixture.handler.handle(
      request(`/mobile/facts/${first.fact_id}/page`, {
        cookie: session.cookie,
      }),
    );
    expect(page.status).toBe(200);
    const pageHtml = await page.text();
    expect(pageHtml).toContain("确认记住");
    expect(pageHtml).toContain("忽略这条");
    expect(pageHtml).toContain("CANARY-MOBILE-FACT-周五上午整理材料");
    expect(pageHtml).toContain("<summary>技术信息</summary>");
    expect(pageHtml.lastIndexOf(first.fact_id)).toBeGreaterThan(
      pageHtml.indexOf("<summary>技术信息</summary>"),
    );

    const confirmed = await fixture.handler.handle(
      writeSession(
        `/mobile/facts/${first.fact_id}/confirm`,
        { expected_revision: first.revision },
        session,
      ),
    );
    expect(confirmed.status).toBe(200);
    expect((await jsonBody(confirmed)).result).toMatchObject({
      fact_id: first.fact_id,
      state: "confirmed",
      revision: first.revision + 1,
    });

    const stale = await fixture.handler.handle(
      writeSession(
        `/mobile/facts/${first.fact_id}/reject`,
        { expected_revision: first.revision },
        session,
      ),
    );
    expect(stale.status).toBe(409);
    expect((await jsonBody(stale)).error).toMatchObject({
      code: "revision_conflict",
    });
    expect(
      fixture.harness.store.read((tx) => tx.findFact(first.fact_id))?.state,
    ).toBe("confirmed");

    const rejected = await fixture.handler.handle(
      writeSession(
        `/mobile/facts/${second.fact_id}/reject`,
        { expected_revision: second.revision },
        session,
      ),
    );
    expect(rejected.status).toBe(200);
    expect((await jsonBody(rejected)).result).toMatchObject({
      fact_id: second.fact_id,
      state: "rejected",
    });
    expect(
      fixture.harness.store.read((tx) =>
        tx.findFact(second.fact_id)?.value_ref,
      ),
    ).toEqual(second.value_ref);
    expect(
      fixture.harness.store.read((tx) => tx.getObject(second.value_ref).content),
    ).toBe("CANARY-MOBILE-FACT-项目代号北辰");
    const rejectedPage = await fixture.handler.handle(
      request(`/mobile/facts/${second.fact_id}/page`, {
        cookie: session.cookie,
      }),
    );
    const rejectedHtml = await rejectedPage.text();
    expect(rejectedHtml).toContain("已忽略这条记忆");
    expect(rejectedHtml).not.toContain("CANARY-MOBILE-FACT-项目代号北辰");

    const suppressed = fixture.harness.services.facts.proposeInferredForPairedDevice(
      owner,
      {
        fact_id: "fact_mobile_http_suppressed",
        kind: "project",
        value: "CANARY-MOBILE-FACT-已停止使用的项目",
        source_id: "private_agent_mobile_http_suppressed",
      },
    );
    fixture.harness.services.forget.forget(TEST_ACTOR, {
      target_kind: "fact",
      target_id: suppressed.fact_id,
      expected_revision: suppressed.revision,
      expected_generation: suppressed.generation,
      mode: "stop_use",
    });
    const suppressedPage = await fixture.handler.handle(
      request(`/mobile/facts/${suppressed.fact_id}/page`, {
        cookie: session.cookie,
      }),
    );
    const suppressedHtml = await suppressedPage.text();
    expect(suppressedHtml).toContain("已停止使用，原值不再显示");
    expect(suppressedHtml).not.toContain("CANARY-MOBILE-FACT-已停止使用的项目");
    expect(fixture.harness.logLines.join("\n")).not.toContain(
      "CANARY-MOBILE-FACT",
    );
  });

  it("Pi 只定位待停止的记忆，手机复核当前版本后停止检索使用", async () => {
    const fixture = setup();
    const { harness } = fixture;
    const session = await login(fixture);
    const [device] = harness.store.read((tx) => tx.listDevices());
    if (device === undefined) throw new Error("missing paired device");
    const actor = pairedDeviceActor(device.device_id);
    const query = "SYNTHETIC-MEMORY-STOP";
    const candidate = harness.services.facts.proposeInferredForPairedDevice(actor, {
      fact_id: "fact_mobile_stop_use",
      kind: "preference",
      value: `${query} 周五整理清单`,
      source_id: "synthetic_mobile_stop_use",
    });
    const fact = harness.services.facts.confirmForDevice(actor, {
      fact_id: candidate.fact_id, expected_revision: candidate.revision,
    });
    const recordArtifact = vi.fn();
    const tool = new PrivateFactAgentService({
      deps: harness.deps, facts: harness.services.facts, approvals: harness.workbench.deviceApprovals,
    }).toolsFor(actor, { request_id: "request_mobile_stop_use", record_artifact: recordArtifact })
      .find(({ name }) => name === PRIVATE_FACT_MANAGEMENT_TOOL_NAME)!;
    const output = await tool.execute("prepare-stop-use", {
      operation: "prepare_stop_use", target: { fact_kind: "preference", match_text: query },
    });
    expect(JSON.parse(output)).toMatchObject({ status: "review_stop_use", state: "confirmed" });
    expect(output).not.toContain(query);
    expect(output).not.toContain(fact.fact_id);
    expect(recordArtifact).toHaveBeenCalledExactlyOnceWith({ kind: "fact", object_id: fact.fact_id, revision: fact.revision });
    const path = `/mobile/facts/${fact.fact_id}`;
    const before = await fixture.handler.handle(request(`${path}/page`, { cookie: session.cookie }));
    expect(await before.text()).toContain('id="pi-fact-stop-use"');
    const post = (body: unknown) => fixture.handler.handle(writeSession(`${path}/stop-use`, body, session));
    expect((await fixture.handler.handle(request(`${path}/stop-use`, {
      method: "POST", origin: ORIGIN, cookie: session.cookie, body: { expected_revision: fact.revision },
    }))).status).toBe(403);
    expect((await post({ expected_revision: candidate.revision })).status).toBe(409);
    expect((await post({ expected_revision: fact.revision, mode: "delete_local" })).status).toBe(400);
    expect(harness.store.read((tx) => tx.listTombstonesFor("fact", fact.fact_id))).toEqual([]);
    expect(harness.services.search.searchCurrentForPairedDevice(actor, { query }).total_matches).toBe(1);

    const stopped = await post({ expected_revision: fact.revision });
    expect(await stopped.json()).toEqual({ result: { state: "suppressed" } });
    expect((await post({ expected_revision: fact.revision })).status).toBe(409);
    expect(harness.store.read((tx) => tx.listTombstonesFor("fact", fact.fact_id))).toMatchObject([{ mode: "stop_use" }]);
    expect(harness.store.read((tx) => tx.getObject(fact.value_ref).content)).toContain(query);
    expect(harness.services.search.searchCurrentForPairedDevice(actor, { query }).total_matches).toBe(0);
    const after = await fixture.handler.handle(request(`${path}/page`, { cookie: session.cookie }));
    const html = await after.text();
    expect(html).toContain("已停止使用");
    expect(html).not.toContain(query);
    expect(html).not.toContain('id="pi-fact-stop-use"');
    expect(harness.logLines.join("\n")).not.toContain(query);
  });
});
