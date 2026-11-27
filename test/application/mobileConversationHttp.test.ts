/**
 * 指定会话的读取、分页和显式收集，全程使用合成阅读器与临时私有库。
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { FakeConversationReader } from "../../src/adapters/fake/fakeConversationReader.js";
import { Es256WebAuthnVerifier } from "../../src/adapters/webauthn/webAuthnVerifier.js";
import {
  ConversationReadService,
  type ConversationReplyPlannerInput,
} from "../../src/application/conversationReadService.js";
import {
  createMobileHttpHandler,
  createMobileServices,
} from "../../src/application/services.js";
import { pairedDeviceActor } from "../../src/application/support.js";
import { TailscaleMobileAccess } from "../../src/application/tailscaleMobileAccess.js";
import { makeDeviceId, makeInboxItemId } from "../../src/contracts/ids.js";
import { MOBILE_CSRF_HEADER } from "../../src/contracts/mobileHttp.js";
import type {
  ConversationReader,
  ConversationReaderMessageRequest,
  ConversationReaderReadRequest,
  ConversationReaderResourceRequest,
} from "../../src/ports/conversationReader.js";
import {
  createHarness,
  TEST_ACTOR,
  TEST_UNLOCK_CODE,
  type Harness,
} from "../support/harness.js";

const ORIGIN = "https://workbench.pi.local";
const RP_ID = "workbench.pi.local";
const PEER = { node_id: "SYNTHETIC-CONVERSATION-PHONE", user_id: "9126" };
const CONVERSATION_ID = "oc_synthetic_conversation";
const CONVERSATION_URL =
  "https://chat.example.test/messages/synthetic-conversation?thread=1#section";
const TITLE = "GATE-04 合成项目会话";
const START_AT = "2026-11-20T09:00:00.000Z";
const END_AT = "2026-11-20T13:00:00.000Z";
const BODY_CANARY = "CANARY-CONVERSATION-BODY-51f9";

interface Session {
  readonly cookie: string;
  readonly csrf: string;
}

interface Fixture {
  readonly harness: Harness;
  readonly reader: FakeConversationReader;
  readonly deviceId: string;
  readonly conversations?: ConversationReadService | undefined;
  readonly handler: {
    handle(request: Request): Promise<Response>;
  };
  readonly replyCalls: ConversationReplyPlannerInput[];
}

const fixtures: Fixture[] = [];

afterEach(() => {
  while (fixtures.length > 0) {
    fixtures.pop()?.harness.cleanup();
  }
});

function messages() {
  return [
    {
      conversation_id: CONVERSATION_ID,
      message_id: "om_synthetic_old",
      sent_at: "2026-11-20T09:30:00.000Z",
      sender_label: "合成同事甲",
      content: "最早一条合成消息。",
    },
    {
      conversation_id: CONVERSATION_ID,
      message_id: "om_synthetic_middle",
      sent_at: "2026-11-20T10:30:00.000Z",
      sender_label: "合成同事乙",
      content: `${BODY_CANARY}\n请核对提交范围。`,
    },
    {
      conversation_id: CONVERSATION_ID,
      message_id: "om_synthetic_newest",
      sent_at: "2026-11-20T11:30:00.000Z",
      sender_label: "合成同事甲",
      content: "[图片]",
      resources: [{
        kind: "image",
        name: "图片",
        mime_type: "image/png",
        data: Uint8Array.from([0x89, 0x50, 0x4e, 0x47]),
      }],
    },
    {
      conversation_id: CONVERSATION_ID,
      message_id: "om_synthetic_outside",
      sent_at: "2026-11-20T14:00:00.000Z",
      sender_label: "合成同事乙",
      content: "不在本时间窗。",
    },
  ] as const;
}

class DuplicatePageReader implements ConversationReader {
  constructor(private readonly reader: ConversationReader) {}

  get provider_id() {
    return this.reader.provider_id;
  }

  get provider_label() {
    return this.reader.provider_label;
  }

  listConversations() {
    return this.reader.listConversations();
  }

  async readConversation(request: ConversationReaderReadRequest) {
    const page = await this.reader.readConversation(request);
    return {
      ...page,
      messages:
        page.messages.length === 0
          ? page.messages
          : [page.messages[0]!, ...page.messages],
    };
  }

  readMessage(request: ConversationReaderMessageRequest) {
    return this.reader.readMessage(request);
  }

  readMessageResource(request: ConversationReaderResourceRequest) {
    return this.reader.readMessageResource(request);
  }
}

function setup(options: {
  readonly injected?: boolean | undefined;
  readonly duplicatePage?: boolean | undefined;
  readonly replies?: boolean | undefined;
} = {}): Fixture {
  const harness = createHarness({
    webauthnVerifier: new Es256WebAuthnVerifier(),
  });
  const reader = new FakeConversationReader({
    account_id: "synthetic-feishu-user",
    account_label: "合成飞书账户",
    conversations: [
      {
        conversation_id: CONVERSATION_ID,
        title: TITLE,
        kind: "group",
        updated_at: "2026-11-20T11:30:00.000Z",
        source_url: CONVERSATION_URL,
      },
    ],
    messages: messages(),
  });
  const workbench = harness.workbench.workbench;
  workbench.openSession(TEST_ACTOR, { code: TEST_UNLOCK_CODE });
  const pairing = workbench.beginDevicePairing(TEST_ACTOR, {
    label: "会话测试手机",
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
  const replyCalls: ConversationReplyPlannerInput[] = [];
  const conversations =
    options.injected === false
      ? undefined
      : new ConversationReadService(
          harness.deps,
          options.duplicatePage === true
            ? new DuplicatePageReader(reader)
            : reader,
          harness.services.inbox,
          options.replies === true
            ? {
                source_account_id: "synthetic-feishu-user",
                message_account_id: "synthetic_message_reply",
                planner: {
                  prepareVerifiedReply: (_actor, input) => {
                    replyCalls.push(input);
                    return {
                      plan_id: "plan_00000000000000000000000000000001",
                      revision: 1,
                    };
                  },
                },
              }
            : undefined,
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
    ...(conversations === undefined ? {} : { conversations }),
  });
  const fixture: Fixture = {
    harness,
    reader,
    deviceId: completion.device_id,
    ...(conversations === undefined ? {} : { conversations }),
    handler: {
      handle: (request: Request) => handler.handle(request, PEER),
    },
    replyCalls,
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

async function jsonBody(response: Response): Promise<Record<string, unknown>> {
  return await response.json() as Record<string, unknown>;
}

async function login(fixture: Fixture): Promise<Session> {
  const response = await fixture.handler.handle(
    request("/mobile/tailscale/session", {
      method: "POST",
      origin: ORIGIN,
    }),
  );
  expect(response.status).toBe(200);
  const cookie = response.headers.get("set-cookie")?.split(";", 1)[0] ?? "";
  const home = await fixture.handler.handle(request("/mobile", { cookie }));
  expect(home.status).toBe(200);
  const html = await home.text();
  const csrf = html.match(/name="pi-csrf" content="([^"]+)"/u)?.[1];
  if (csrf === undefined) throw new Error("missing mobile CSRF token");
  return { cookie, csrf };
}

function post(
  path: string,
  body: unknown,
  session: Session,
): Request {
  return request(path, {
    method: "POST",
    body,
    cookie: session.cookie,
    csrf: session.csrf,
    origin: ORIGIN,
  });
}

async function readPage(
  fixture: Fixture,
  session: Session,
  options: {
    readonly limit?: number | undefined;
    readonly cursor?: string | undefined;
  } = {},
): Promise<Record<string, unknown>> {
  const response = await fixture.handler.handle(
    post(
      "/mobile/conversations/read",
      {
        conversation_id: CONVERSATION_ID,
        start_at: START_AT,
        end_at: END_AT,
        limit: options.limit ?? 20,
        ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
      },
      session,
    ),
  );
  expect(response.status).toBe(200);
  return (await jsonBody(response)).page as Record<string, unknown>;
}

function inboxCount(fixture: Fixture): number {
  return fixture.harness.store.read((tx) => tx.countInboxItems());
}

describe("手机指定会话读取与显式收集", () => {
  it("只有宿主注入阅读器时才显示会话入口", async () => {
    const fixture = setup({ injected: false });
    const session = await login(fixture);
    const home = await fixture.handler.handle(
      request("/mobile", { cookie: session.cookie }),
    );
    expect(await home.text()).not.toContain('href="/mobile/conversations/page"');
    expect((await fixture.handler.handle(
      request("/mobile/conversations/page", { cookie: session.cookie }),
    )).status).toBe(404);
  });

  it("按指定会话和时间窗稳定分页", async () => {
    const fixture = setup();
    const session = await login(fixture);
    const home = await fixture.handler.handle(
      request("/mobile", { cookie: session.cookie }),
    );
    expect(await home.text()).toContain(
      'href="/mobile/conversations/page"',
    );

    const pageHtml = await (await fixture.handler.handle(
      request("/mobile/conversations/page", { cookie: session.cookie }),
    )).text();
    expect(pageHtml).toContain('id="pi-conversation-id"');
    expect(pageHtml).toContain('id="pi-conversation-open"');
    expect(pageHtml).not.toContain(BODY_CANARY);

    const available = await fixture.handler.handle(
      request("/mobile/conversations/available", { cookie: session.cookie }),
    );
    expect(await jsonBody(available)).toMatchObject({
      provider: "合成飞书会话",
      account_label: "合成飞书账户",
      conversations: [
        {
          conversation_id: CONVERSATION_ID,
          title: TITLE,
          kind: "group",
          source_url: CONVERSATION_URL.replace("#section", ""),
        },
      ],
    });

    const first = await readPage(fixture, session, { limit: 2 });
    expect(first.messages).toEqual([
      expect.objectContaining({ message_id: "om_synthetic_newest" }),
      expect.objectContaining({ message_id: "om_synthetic_middle" }),
    ]);
    expect(first.source_url).toBe(CONVERSATION_URL.replace("#section", ""));
    expect(typeof first.next_cursor).toBe("string");
    expect(inboxCount(fixture)).toBe(0);

    const second = await readPage(fixture, session, {
      limit: 2,
      cursor: String(first.next_cursor),
    });
    expect(second.messages).toEqual([
      expect.objectContaining({ message_id: "om_synthetic_old" }),
    ]);
    expect(second.next_cursor).toBeUndefined();
    expect(fixture.reader.reads).toHaveLength(2);
  });

  it("阅读器返回重复消息时只保留一条", async () => {
    const fixture = setup({ duplicatePage: true });
    const session = await login(fixture);
    const page = await readPage(fixture, session, { limit: 4 });
    expect(page.messages).toEqual([
      expect.objectContaining({ message_id: "om_synthetic_newest" }),
      expect.objectContaining({ message_id: "om_synthetic_middle" }),
      expect.objectContaining({ message_id: "om_synthetic_old" }),
    ]);
  });

  it("消息只在明确加入时写入收集箱，同一预览重复加入复用原项", async () => {
    const fixture = setup();
    const session = await login(fixture);
    const page = await readPage(fixture, session);
    const middle = (page.messages as Array<Record<string, unknown>>)[1]!;
    const addBody = {
      conversation_id: CONVERSATION_ID,
      message_id: middle.message_id,
      start_at: START_AT,
      end_at: END_AT,
      expected_sent_at: middle.sent_at,
      expected_content_digest: middle.content_digest,
    };

    const first = await fixture.handler.handle(
      post("/mobile/conversations/add", addBody, session),
    );
    expect(first.status).toBe(200);
    const firstInbox = (await jsonBody(first)).inbox as Record<string, unknown>;
    expect(firstInbox.revision).toBe(1);
    expect(inboxCount(fixture)).toBe(1);

    const second = await fixture.handler.handle(
      post("/mobile/conversations/add", addBody, session),
    );
    expect(second.status).toBe(200);
    expect((await jsonBody(second)).inbox).toMatchObject({
      inbox_item_id: firstInbox.inbox_item_id,
    });
    expect(inboxCount(fixture)).toBe(1);

    const stored = fixture.harness.store.read((tx) =>
      tx.findInboxItem(makeInboxItemId(String(firstInbox.inbox_item_id))),
    );
    expect(stored).toMatchObject({
      source: {
        source_kind: "message",
        source_id: "om_synthetic_middle",
        source_url: CONVERSATION_URL.replace("#section", ""),
        connector_id: "fake-conversation-readonly",
      },
      content_revision: 1,
    });
    const detailPage = await fixture.handler.handle(
      request(`/mobile/inbox/${String(firstInbox.inbox_item_id)}/page`, {
        cookie: session.cookie,
      }),
    );
    expect(detailPage.status).toBe(200);
    const detailHtml = await detailPage.text();
    expect(detailHtml).toContain("查看消息");
    expect(detailHtml).toContain("打开原文");
    expect(detailHtml).toContain(BODY_CANARY);
    expect(fixture.harness.logLines.join("\n")).not.toContain(BODY_CANARY);

    fixture.harness.reopen();
    expect(inboxCount(fixture)).toBe(1);
  });

  it("旧消息预览在正文变化后不能写入", async () => {
    const fixture = setup();
    const session = await login(fixture);
    const page = await readPage(fixture, session);
    const middle = (page.messages as Array<Record<string, unknown>>)[1]!;
    fixture.reader.updateMessage(String(middle.message_id), {
      content: "CANARY-CONVERSATION-UPDATED-4f8a",
    });

    const stale = await fixture.handler.handle(
      post(
        "/mobile/conversations/add",
        {
          conversation_id: CONVERSATION_ID,
          message_id: middle.message_id,
          start_at: START_AT,
          end_at: END_AT,
          expected_sent_at: middle.sent_at,
          expected_content_digest: middle.content_digest,
        },
        session,
      ),
    );
    expect(stale.status).toBe(409);
    expect((await jsonBody(stale)).error).toMatchObject({
      code: "object_version_conflict",
    });
    expect(inboxCount(fixture)).toBe(0);
  });

  it("旧消息快照不能继续读取已经变化的图片资源", async () => {
    const fixture = setup();
    const session = await login(fixture);
    const page = await readPage(fixture, session);
    const message = (page.messages as Array<Record<string, unknown>>)[0]!;
    if (fixture.conversations === undefined) {
      throw new Error("missing conversation service");
    }
    const actor = pairedDeviceActor(makeDeviceId(fixture.deviceId));
    const source = {
      conversation_id: CONVERSATION_ID,
      message_id: String(message.message_id),
      start_at: START_AT,
      end_at: END_AT,
      expected_sent_at: String(message.sent_at),
      expected_content_digest: String(message.content_digest),
    };
    const resource = await fixture.conversations.readMessageResource(
      actor,
      source,
      0,
    );
    expect(
      [...new Uint8Array(await new Response(resource.body).arrayBuffer())],
    ).toEqual([0x89, 0x50, 0x4e, 0x47]);

    fixture.reader.updateMessage(String(message.message_id), {
      content: "CANARY-CONVERSATION-RESOURCE-UPDATED",
    });
    await expect(
      fixture.conversations.readMessageResource(actor, source, 0),
    ).rejects.toMatchObject({ code: "object_version_conflict" });
  });

  it("旧来源仍能显示原文，但打开附件要求当前版本与已登记的版本一致", async () => {
    const fixture = setup();
    const session = await login(fixture);
    const page = await readPage(fixture, session);
    const message = (page.messages as Array<Record<string, unknown>>)[0]!;
    const service = fixture.conversations!;
    const actor = pairedDeviceActor(makeDeviceId(fixture.deviceId));
    const source = {
      conversation_id: CONVERSATION_ID, message_id: String(message.message_id), start_at: START_AT, end_at: END_AT,
      expected_sent_at: String(message.sent_at), expected_content_digest: String(message.content_digest),
    };
    const originalVersion = "a".repeat(64);
    let resourceVersion = originalVersion;
    const readMessage = fixture.reader.readMessage.bind(fixture.reader);
    vi.spyOn(fixture.reader, "readMessage").mockImplementation(async (request) => ({
      ...await readMessage(request), resource_version: resourceVersion,
    }));
    const downloads = vi.spyOn(fixture.reader, "readMessageResource");

    const legacy = await service.readMessageSource(actor, source);
    expect(legacy).toMatchObject({ resources_require_refresh: true });
    expect(legacy.resources).toBeUndefined();
    await expect(service.readMessageResource(actor, source, 0)).rejects.toMatchObject({ code: "object_version_conflict" });
    resourceVersion = "b".repeat(64);
    await expect(service.readMessageResource(actor, source, 0, originalVersion)).rejects.toMatchObject({ code: "object_version_conflict" });
    expect(downloads).not.toHaveBeenCalled();

    const preview = await service.readMessageSource(actor, source, resourceVersion);
    expect(preview.resources).toEqual([expect.objectContaining({ index: 0, name: "图片" })]);
    expect(JSON.stringify(preview)).not.toContain(resourceVersion);
    const resource = await service.readMessageResource(actor, source, 0, resourceVersion);
    expect(await new Response(resource.body).arrayBuffer()).toEqual(Uint8Array.from([0x89, 0x50, 0x4e, 0x47]).buffer);
    expect(downloads).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ expected_resource_version: resourceVersion }));
  });

  it.each([
    ["forbidden", "scope_denied", 403],
    ["reauth_required", "reauth_required", 401],
    ["revoked", "account_revoked", 409],
    ["unavailable", "connector_unavailable", 503],
  ] as const)(
    "授权状态 %s 不返回正文，并可在恢复后继续读取",
    async (access, code, status) => {
      const fixture = setup();
      const session = await login(fixture);
      fixture.reader.setAccess(access);

      const denied = await fixture.handler.handle(
        post(
          "/mobile/conversations/read",
          {
            conversation_id: CONVERSATION_ID,
            start_at: START_AT,
            end_at: END_AT,
          },
          session,
        ),
      );
      expect(denied.status).toBe(status);
      const deniedBody = await denied.text();
      expect(deniedBody).toContain(code);
      expect(deniedBody).not.toContain(BODY_CANARY);
      expect(inboxCount(fixture)).toBe(0);

      fixture.reader.setAccess("readable");
      const recovered = await readPage(fixture, session);
      expect(recovered.messages).toHaveLength(3);
    },
  );

  it("缺少 CSRF 或范围无效时不会调用会话读取器", async () => {
    const fixture = setup();
    const session = await login(fixture);
    const noCsrf = await fixture.handler.handle(
      request("/mobile/conversations/read", {
        method: "POST",
        body: {
          conversation_id: CONVERSATION_ID,
          start_at: START_AT,
          end_at: END_AT,
        },
        cookie: session.cookie,
        origin: ORIGIN,
      }),
    );
    expect(noCsrf.status).toBe(403);

    const tooWide = await fixture.handler.handle(
      post(
        "/mobile/conversations/read",
        {
          conversation_id: CONVERSATION_ID,
          start_at: "2026-10-01T00:00:00.000Z",
          end_at: END_AT,
        },
        session,
      ),
    );
    expect(tooWide.status).toBe(400);
    expect(fixture.reader.reads).toHaveLength(0);
  });

  it("群消息只从重新读取的精确快照创建独立回复计划", async () => {
    const fixture = setup({ replies: true });
    const session = await login(fixture);
    const pageHtml = await (await fixture.handler.handle(
      request("/mobile/conversations/page", { cookie: session.cookie }),
    )).text();
    expect(pageHtml).toContain('name="pi-conversation-reply" content="1"');

    const page = await readPage(fixture, session);
    const middle = (page.messages as Array<Record<string, unknown>>)[1]!;
    const response = await fixture.handler.handle(
      post(
        "/mobile/conversations/reply",
        {
          conversation_id: CONVERSATION_ID,
          message_id: middle.message_id,
          start_at: START_AT,
          end_at: END_AT,
          expected_sent_at: middle.sent_at,
          expected_content_digest: middle.content_digest,
          body: "合成群聊回复",
          expires_in_ms: 600_000,
        },
        session,
      ),
    );
    expect(response.status).toBe(200);
    expect(await jsonBody(response)).toMatchObject({
      plan: {
        plan_id: "plan_00000000000000000000000000000001",
        revision: 1,
      },
    });
    expect(fixture.replyCalls).toEqual([{
      account_id: "synthetic_message_reply",
      conversation_id: CONVERSATION_ID,
      conversation_version: middle.content_digest,
      in_reply_to_message_id: middle.message_id,
      body: "合成群聊回复",
      expires_in_ms: 600_000,
    }]);

    const stale = await fixture.handler.handle(
      post(
        "/mobile/conversations/reply",
        {
          conversation_id: CONVERSATION_ID,
          message_id: middle.message_id,
          start_at: START_AT,
          end_at: END_AT,
          expected_sent_at: middle.sent_at,
          expected_content_digest: "0".repeat(64),
          body: "不应生成的回复",
          expires_in_ms: 600_000,
        },
        session,
      ),
    );
    expect(stale.status).toBe(409);
    expect((await jsonBody(stale)).error).toMatchObject({
      code: "object_version_conflict",
    });
    expect(fixture.replyCalls).toHaveLength(1);
  });

  it("未启用写回复时不显示入口且不会接受回复请求", async () => {
    const fixture = setup();
    const session = await login(fixture);
    const pageHtml = await (await fixture.handler.handle(
      request("/mobile/conversations/page", { cookie: session.cookie }),
    )).text();
    expect(pageHtml).toContain('name="pi-conversation-reply" content="0"');
    const page = await readPage(fixture, session);
    const message = (page.messages as Array<Record<string, unknown>>)[0]!;
    const response = await fixture.handler.handle(
      post(
        "/mobile/conversations/reply",
        {
          conversation_id: CONVERSATION_ID,
          message_id: message.message_id,
          start_at: START_AT,
          end_at: END_AT,
          expected_sent_at: message.sent_at,
          expected_content_digest: message.content_digest,
          body: "未启用的回复",
        },
        session,
      ),
    );
    expect(response.status).toBe(409);
    expect((await jsonBody(response)).error).toMatchObject({
      code: "precondition_failed",
    });
  });
});
