import { expect, it } from "vitest";
import {
  FeishuReadConnector,
  type FeishuFetch,
} from "../../src/adapters/feishu/feishuReadConnector.js";

const ACCOUNT_ID = "ou_synthetic_person";
const TOKEN = "u-synthetic-feishu-user-token-canary";
const DOCUMENT_ID = "doxcn1234567890123456789012";
const DOCUMENT_URL = `https://tenant.feishu.cn/docx/${DOCUMENT_ID}`;
const NOW = "2026-11-20T08:00:00.000Z";
const START = "2026-11-19T00:00:00.000Z";
const END = "2026-11-20T00:00:00.000Z";
const MESSAGE_TIME = String(Date.parse("2026-11-19T01:00:00.000Z"));

function success(data: unknown): Response {
  return Response.json({ code: 0, msg: "success", data });
}

function connector(
  fetchImpl: FeishuFetch,
  resourceAccessToken?: () => string,
): FeishuReadConnector {
  return new FeishuReadConnector({
    expectedAccountId: ACCOUNT_ID,
    accessToken: () => TOKEN,
    ...(resourceAccessToken === undefined ? {} : { resourceAccessToken }),
    fetchImpl,
    now: () => NOW,
  });
}

it("reads one explicit Feishu Docx through identity, metadata, and raw-content GETs", async () => {
  const calls: Array<{
    readonly url: URL;
    readonly authorization: string | null;
    readonly method: string;
  }> = [];
  const fetchImpl: FeishuFetch = async (input, init) => {
    const url = new URL(input);
    calls.push({
      url,
      authorization: new Headers(init?.headers).get("authorization"),
      method: init?.method ?? "GET",
    });
    if (url.pathname === "/open-apis/authen/v1/user_info") {
      return success({ open_id: ACCOUNT_ID, name: "合成用户" });
    }
    if (url.pathname === `/open-apis/docx/v1/documents/${DOCUMENT_ID}`) {
      return success({
        document: {
          document_id: DOCUMENT_ID,
          revision_id: 7,
          title: "GATE-04 合成文档",
        },
      });
    }
    if (
      url.pathname ===
        `/open-apis/docx/v1/documents/${DOCUMENT_ID}/raw_content`
    ) {
      return success({ content: "只读的合成正文" });
    }
    return Response.json({ error: "unexpected" }, { status: 500 });
  };

  const snapshot = await connector(fetchImpl).documents.readDocument({
    url: `${DOCUMENT_URL}?from=copy#section`,
  });

  expect(snapshot).toEqual({
    provider_id: "feishu-docx-readonly-v1",
    provider_label: "飞书云文档",
    account_id: ACCOUNT_ID,
    account_label: "合成用户",
    document_id: DOCUMENT_ID,
    title: "GATE-04 合成文档",
    content: "只读的合成正文",
    source_url: DOCUMENT_URL,
    revision: 7,
    observed_at: NOW,
  });
  expect(calls).toHaveLength(3);
  expect(calls.every((call) => call.method === "GET")).toBe(true);
  expect(calls.every((call) => call.authorization === `Bearer ${TOKEN}`))
    .toBe(true);
  expect(calls.map((call) => call.url.pathname)).toEqual(
    expect.arrayContaining([
      "/open-apis/authen/v1/user_info",
      `/open-apis/docx/v1/documents/${DOCUMENT_ID}`,
      `/open-apis/docx/v1/documents/${DOCUMENT_ID}/raw_content`,
    ]),
  );
  expect(JSON.stringify(snapshot)).not.toContain(TOKEN);
});

it("searches visible documents with one fixed read-only POST and accepts a searched id for reading", async () => {
  const calls: Array<{
    readonly url: URL;
    readonly method: string;
    readonly body: string | undefined;
  }> = [];
  const fetchImpl: FeishuFetch = async (input, init) => {
    const url = new URL(input);
    calls.push({
      url,
      method: init?.method ?? "GET",
      body: typeof init?.body === "string" ? init.body : undefined,
    });
    if (url.pathname === "/open-apis/authen/v1/user_info") {
      return success({ open_id: ACCOUNT_ID, name: "合成用户" });
    }
    if (url.pathname === "/open-apis/suite/docs-api/search/object") {
      expect(url.search).toBe("");
      return success({
        docs_entities: [{
          docs_token: DOCUMENT_ID,
          docs_type: "doc",
          owner_id: "ou_synthetic_owner_must_not_leak",
          title: "GATE-04 合成项目资料",
        }],
        has_more: false,
        total: 1,
      });
    }
    if (url.pathname === `/open-apis/docx/v1/documents/${DOCUMENT_ID}`) {
      return success({
        document: {
          document_id: DOCUMENT_ID,
          revision_id: 8,
          title: "GATE-04 合成项目资料",
        },
      });
    }
    if (
      url.pathname ===
        `/open-apis/docx/v1/documents/${DOCUMENT_ID}/raw_content`
    ) {
      return success({ content: "通过搜索标识读取的合成正文" });
    }
    return Response.json({ error: "unexpected" }, { status: 500 });
  };
  const read = connector(fetchImpl);

  await expect(read.documents.searchDocuments({
    query: "项目资料",
    limit: 5,
  })).resolves.toEqual({
    provider_id: "feishu-docx-readonly-v1",
    provider_label: "飞书云文档",
    account_id: ACCOUNT_ID,
    account_label: "合成用户",
    query: "项目资料",
    results: [{
      document_id: DOCUMENT_ID,
      document_type: "doc",
      title: "GATE-04 合成项目资料",
    }],
    truncated: false,
    limits: { results: 5 },
  });
  expect(calls[1]).toMatchObject({
    method: "POST",
    body: JSON.stringify({
      search_key: "项目资料",
      count: 5,
      offset: 0,
      owner_ids: [],
      chat_ids: [],
      docs_types: [
        "doc",
        "sheet",
        "slides",
        "bitable",
        "mindnote",
        "file",
      ],
    }),
  });

  await expect(
    read.documents.readDocument({ document_id: DOCUMENT_ID }),
  ).resolves.toMatchObject({
    document_id: DOCUMENT_ID,
    title: "GATE-04 合成项目资料",
    content: "通过搜索标识读取的合成正文",
    source_url: `https://www.feishu.cn/docx/${DOCUMENT_ID}`,
  });
  expect(calls.filter((call) =>
    call.url.pathname === "/open-apis/suite/docs-api/search/object"
  )).toHaveLength(1);
});

it("pages a broader document search with bounded read-only queries", async () => {
  const searchBodies: string[] = [];
  const fetchImpl: FeishuFetch = async (input, init) => {
    const url = new URL(input);
    if (url.pathname === "/open-apis/authen/v1/user_info") {
      return success({ open_id: ACCOUNT_ID, name: "合成用户" });
    }
    if (url.pathname === "/open-apis/suite/docs-api/search/object") {
      const body = typeof init?.body === "string" ? init.body : "";
      searchBodies.push(body);
      const parsed = JSON.parse(body) as {
        readonly count: number;
        readonly offset: number;
      };
      return success({
        docs_entities: Array.from(
          { length: parsed.count },
          (_, index) => {
            const position = parsed.offset + index;
            return {
              docs_token: `doc_page_${position}`,
              docs_type: "doc",
              title: `GATE-04 合成分页资料 ${position}`,
            };
          },
        ),
        has_more: parsed.offset === 0,
      });
    }
    return Response.json({ error: "unexpected" }, { status: 500 });
  };

  const result = await connector(fetchImpl).documents.searchDocuments({
    query: "合成分页资料",
    limit: 25,
  });

  expect(result.results).toHaveLength(25);
  expect(result.truncated).toBe(false);
  expect(result.limits.results).toBe(25);
  expect(searchBodies.map((body) => JSON.parse(body))).toMatchObject([
    { count: 20, offset: 0 },
    { count: 5, offset: 20 },
  ]);
});

it("rejects a token whose verified subject differs from the bound account", async () => {
  const paths: string[] = [];
  const fetchImpl: FeishuFetch = async (input) => {
    paths.push(new URL(input).pathname);
    return success({ open_id: "ou_other_person", name: "其他用户" });
  };

  await expect(
    connector(fetchImpl).documents.readDocument({ url: DOCUMENT_URL }),
  ).rejects.toMatchObject({ code: "account_subject_mismatch" });
  expect(paths).toEqual(["/open-apis/authen/v1/user_info"]);
});

it("rejects unsupported links before reading a token or contacting Feishu", async () => {
  let calls = 0;
  const reader = connector(async () => {
    calls += 1;
    return success({ open_id: ACCOUNT_ID, name: "合成用户" });
  });

  await expect(
    reader.documents.readDocument({
      url: "https://tenant.feishu.cn/wiki/wiki-token",
    }),
  ).rejects.toMatchObject({ code: "invalid_request" });
  expect(calls).toBe(0);
});

it("lists visible groups and reads one bounded text-message page with an opaque cursor", async () => {
  const fetchImpl: FeishuFetch = async (input) => {
    const url = new URL(input);
    if (url.pathname === "/open-apis/authen/v1/user_info") {
      return success({ open_id: ACCOUNT_ID, name: "合成用户" });
    }
    if (url.pathname === "/open-apis/im/v1/chats") {
      return success({
        items: [
          {
            chat_id: "oc_group",
            name: "项目群",
            chat_mode: "group",
            chat_status: "normal",
          },
          {
            chat_id: "oc_direct",
            chat_mode: "p2p",
          },
        ],
        has_more: false,
      });
    }
    if (url.pathname === "/open-apis/im/v1/chats/oc_group") {
      return success({
        chat_id: "oc_group",
        name: "项目群",
        chat_mode: "group",
      });
    }
    if (url.pathname === "/open-apis/im/v1/messages") {
      expect(url.searchParams.get("container_id")).toBe("oc_group");
      expect(url.searchParams.get("container_id_type")).toBe("chat");
      expect(url.searchParams.get("sort_type")).toBe("ByCreateTimeAsc");
      expect(url.searchParams.get("page_size")).toBe("20");
      expect(url.searchParams.get("start_time")).toBe(
        String(Math.floor(Date.parse(START) / 1_000)),
      );
      expect(url.searchParams.get("end_time")).toBe(
        String(Math.ceil(Date.parse(END) / 1_000)),
      );
      if (url.searchParams.get("page_token") === "feishu-page-token-canary") {
        return success({
          items: [{
            message_id: "om_second_page",
            chat_id: "oc_group",
            msg_type: "text",
            create_time: String(Date.parse("2026-11-19T03:00:00.000Z")),
            deleted: false,
            sender: { sender_type: "app" },
            body: { content: JSON.stringify({ text: "第二页正文" }) },
          }],
          has_more: false,
        });
      }
      return success({
        items: [
          {
            message_id: "om_text",
            chat_id: "oc_group",
            msg_type: "text",
            create_time: MESSAGE_TIME,
            deleted: false,
            sender: { sender_type: "user" },
            body: { content: JSON.stringify({ text: "合成聊天正文" }) },
          },
          {
            message_id: "om_image",
            chat_id: "oc_group",
            msg_type: "image",
            create_time: String(Date.parse("2026-11-19T02:00:00.000Z")),
            deleted: false,
            sender: { sender_type: "user" },
            body: { content: JSON.stringify({ image_key: "img_synthetic" }) },
          },
        ],
        has_more: true,
        page_token: "feishu-page-token-canary",
      });
    }
    return Response.json({ error: "unexpected" }, { status: 500 });
  };
  const read = connector(fetchImpl);

  await expect(read.conversations.listConversations()).resolves.toEqual({
    account_id: ACCOUNT_ID,
    account_label: "合成用户",
    conversations: [
      {
        conversation_id: "oc_group",
        title: "项目群",
        kind: "group",
        updated_at: NOW,
      },
    ],
  });

  const page = await read.conversations.readConversation({
    conversation_id: "oc_group",
    start_at: START,
    end_at: END,
    limit: 20,
  });
  expect(page).toMatchObject({
    conversation_id: "oc_group",
    title: "项目群",
    kind: "group",
    messages: [
      {
        message_id: "om_text",
        sender_label: "飞书用户",
        content: "合成聊天正文",
      },
      {
        message_id: "om_image",
        sender_label: "飞书用户",
        content: "[图片]",
        resources: [{
          index: 0,
          kind: "image",
          name: "图片",
        }],
      },
    ],
  });
  expect(page.next_cursor).toBeTypeOf("string");
  expect(page.next_cursor).not.toBe("feishu-page-token-canary");
  if (page.next_cursor === undefined) throw new Error("missing conversation cursor");
  await expect(read.conversations.readConversation({
    conversation_id: "oc_group",
    start_at: START,
    end_at: END,
    cursor: page.next_cursor,
    limit: 20,
  })).resolves.toMatchObject({
    messages: [{
      message_id: "om_second_page",
      sender_label: "飞书应用",
      content: "第二页正文",
    }],
  });
});

it("reads one explicit direct-chat text message and checks its conversation and window", async () => {
  const fetchImpl: FeishuFetch = async (input) => {
    const url = new URL(input);
    if (url.pathname === "/open-apis/authen/v1/user_info") {
      return success({ open_id: ACCOUNT_ID, name: "合成用户" });
    }
    if (url.pathname === "/open-apis/im/v1/chats/oc_direct") {
      return success({ chat_id: "oc_direct", chat_mode: "p2p" });
    }
    if (url.pathname === "/open-apis/im/v1/messages/om_direct") {
      expect(url.searchParams.get("user_id_type")).toBe("open_id");
      return success({
        items: [
          {
            message_id: "om_direct",
            chat_id: "oc_direct",
            msg_type: "post",
            create_time: MESSAGE_TIME,
            deleted: false,
            sender: { sender_type: "app" },
            body: {
              content: JSON.stringify({
                zh_cn: {
                  title: "标题",
                  content: [[
                    { tag: "text", text: "富文本正文" },
                  ]],
                },
              }),
            },
          },
        ],
      });
    }
    return Response.json({ error: "unexpected" }, { status: 500 });
  };

  await expect(
    connector(fetchImpl).conversations.readMessage({
      conversation_id: "oc_direct",
      message_id: "om_direct",
      start_at: START,
      end_at: END,
    }),
  ).resolves.toMatchObject({
    conversation_id: "oc_direct",
    title: "单聊",
    kind: "direct",
    message_id: "om_direct",
    sender_label: "飞书应用",
    content: "标题富文本正文",
  });
});

it("projects Docx links and inline images from a rich group message without fetching either automatically", async () => {
  const paths: string[] = [];
  let imageKey = "img_rich_synthetic";
  const richMessage = () => ({
    message_id: "om_rich_post", chat_id: "oc_group", msg_type: "post",
    create_time: MESSAGE_TIME, deleted: false, sender: { sender_type: "user" },
    body: { content: JSON.stringify({ zh_cn: { title: "项目公告", content: [
      [{ tag: "text", text: "安排见：" },
        { tag: "a", text: "项目说明", href: `${DOCUMENT_URL}?secret=ignore#heading` },
        { tag: "a", text: "补充", href: DOCUMENT_URL },
        { tag: "a", text: "其他", href: "https://example.test/docx/elsewhere" },
        { tag: "a", text: "旧链接", href: "https://tenant.feishu.cn/wiki/legacy" }],
      [{ tag: "img", image_key: imageKey }],
      [{ tag: "img", image_key: imageKey }],
      [{ tag: "img", image_key: "img_other_synthetic" }],
    ] } }) },
  });
  const read = connector(async (input, init) => {
    const url = new URL(input);
    expect(url.origin).toBe("https://open.feishu.cn");
    paths.push(url.pathname);
    switch (url.pathname) {
      case "/open-apis/authen/v1/user_info": return success({ open_id: ACCOUNT_ID, name: "合成用户" });
      case "/open-apis/im/v1/chats/oc_group": return success({ chat_id: "oc_group", name: "项目群", chat_mode: "group" });
      case "/open-apis/im/v1/messages": return success({ items: [richMessage()], has_more: false });
      case "/open-apis/im/v1/messages/om_rich_post": return success({ items: [richMessage()] });
      case "/open-apis/im/v1/messages/om_rich_post/resources/img_rich_synthetic":
        expect(url.searchParams.get("type")).toBe("image");
        expect(new Headers(init?.headers).get("authorization")).toBe("Bearer t-synthetic");
        return new Response("ORIGINAL-IMAGE", { headers: { "content-type": "image/png" } });
      case `/open-apis/docx/v1/documents/${DOCUMENT_ID}`:
        return success({ document: { document_id: DOCUMENT_ID, revision_id: 1, title: "项目说明" } });
      case `/open-apis/docx/v1/documents/${DOCUMENT_ID}/raw_content`:
        return success({ content: "合成说明正文" });
      default: throw new Error(`Unexpected synthetic API path: ${url.pathname}`);
    }
  }, () => "t-synthetic");
  const range = { conversation_id: "oc_group", start_at: START, end_at: END };
  const { messages: [message] } = await read.conversations.readConversation({ ...range, limit: 10 });
  const detail = { ...range, message_id: "om_rich_post" };
  expect(await read.conversations.readMessage(detail)).toEqual(message);
  expect(message).toMatchObject({
    content: "项目公告安排见：项目说明补充其他旧链接", document_urls: [DOCUMENT_URL],
    resources: [{ index: 0, kind: "image", name: "图片 1" }, { index: 1, kind: "image", name: "图片 2" }],
    resource_version: expect.stringMatching(/^[a-f0-9]{64}$/u),
  });
  expect(JSON.stringify(message)).not.toMatch(/secret=|elsewhere|wiki\/legacy|img_.*synthetic/u);
  expect(paths.some((path) => /\/resources\/|\/docx\//u.test(path))).toBe(false);

  const resource = { ...detail, resource_index: 0, expected_resource_version: message!.resource_version };
  imageKey = "img_replacement_synthetic";
  await expect(read.conversations.readMessageResource(resource)).rejects.toMatchObject({ code: "object_version_conflict" });
  expect(paths.some((path) => path.includes("/resources/"))).toBe(false);
  imageKey = "img_rich_synthetic";
  const image = await read.conversations.readMessageResource(resource);
  expect(await new Response(image.body).text()).toBe("ORIGINAL-IMAGE");
  await expect(read.documents.readDocument({ url: message!.document_urls![0]! }))
    .resolves.toMatchObject({ document_id: DOCUMENT_ID, content: "合成说明正文" });
});

it("reads an image with metadata first and fetches its bytes from the fixed message resource endpoint", async () => {
  const resourceToken = "t-synthetic-tenant-token-canary";
  const calls: Array<{
    readonly url: URL;
    readonly authorization: string | null;
  }> = [];
  const fetchImpl: FeishuFetch = async (input, init) => {
    const url = new URL(input);
    calls.push({
      url,
      authorization: new Headers(init?.headers).get("authorization"),
    });
    if (url.pathname === "/open-apis/authen/v1/user_info") {
      return success({ open_id: ACCOUNT_ID, name: "合成用户" });
    }
    if (url.pathname === "/open-apis/im/v1/chats/oc_group") {
      return success({
        chat_id: "oc_group",
        name: "项目群",
        chat_mode: "group",
      });
    }
    if (url.pathname === "/open-apis/im/v1/messages/om_image") {
      return success({
        items: [{
          message_id: "om_image",
          chat_id: "oc_group",
          msg_type: "image",
          create_time: MESSAGE_TIME,
          deleted: false,
          sender: { sender_type: "user" },
          body: {
            content: JSON.stringify({ image_key: "img_synthetic" }),
          },
        }],
      });
    }
    if (
      url.pathname ===
        "/open-apis/im/v1/messages/om_image/resources/img_synthetic"
    ) {
      expect(url.searchParams.get("type")).toBe("image");
      return new Response(Uint8Array.from([0x89, 0x50, 0x4e, 0x47]), {
        headers: {
          "content-type": "image/png",
          "content-length": "4",
        },
      });
    }
    return Response.json({ error: "unexpected" }, { status: 500 });
  };
  const read = connector(fetchImpl, () => resourceToken);

  const snapshot = await read.conversations.readMessage({
    conversation_id: "oc_group",
    message_id: "om_image",
    start_at: START,
    end_at: END,
  });
  expect(snapshot).toMatchObject({
    message_id: "om_image",
    content: "[图片]",
    resources: [{ index: 0, kind: "image", name: "图片" }],
    resource_version: expect.stringMatching(/^[a-f0-9]{64}$/u),
  });

  const resource = await read.conversations.readMessageResource({
    conversation_id: "oc_group",
    message_id: "om_image",
    start_at: START,
    end_at: END,
    resource_index: 0,
    expected_resource_version: snapshot.resource_version,
  });
  expect(resource).toMatchObject({
    kind: "image",
    name: "图片",
    mime_type: "image/png",
    byte_length: 4,
  });
  expect(
    [...new Uint8Array(await new Response(resource.body).arrayBuffer())],
  ).toEqual([0x89, 0x50, 0x4e, 0x47]);
  expect(calls.slice(0, 3).every((call) =>
    call.authorization === `Bearer ${TOKEN}`
  )).toBe(true);
  expect(calls.at(-1)).toMatchObject({
    authorization: `Bearer ${resourceToken}`,
  });
});

it("keeps file downloads bound to the original resource even when a replacement has the same name", async () => {
  let fileKey = "file_synthetic";
  const downloads: string[] = [];
  const fetchImpl: FeishuFetch = async (input) => {
    const url = new URL(input);
    if (url.pathname === "/open-apis/authen/v1/user_info") {
      return success({ open_id: ACCOUNT_ID, name: "合成用户" });
    }
    if (url.pathname === "/open-apis/im/v1/chats/oc_group") {
      return success({
        chat_id: "oc_group",
        name: "项目群",
        chat_mode: "group",
      });
    }
    if (url.pathname === "/open-apis/im/v1/messages/om_file") {
      return success({
        items: [{
          message_id: "om_file",
          chat_id: "oc_group",
          msg_type: "file",
          create_time: MESSAGE_TIME,
          deleted: false,
          sender: { sender_type: "user" },
          body: {
            content: JSON.stringify({
              file_key: fileKey,
              file_name: "合成说明.pdf",
            }),
          },
        }],
      });
    }
    if (url.pathname.startsWith("/open-apis/im/v1/messages/om_file/resources/")) {
      downloads.push(url.pathname);
      expect(url.searchParams.get("type")).toBe("file");
      return new Response("%P", {
        headers: { "content-type": "application/pdf" },
      });
    }
    return Response.json({ error: "unexpected" }, { status: 500 });
  };
  const read = connector(fetchImpl, () => "t-synthetic-tenant-token-canary");

  const message = {
    conversation_id: "oc_group",
    message_id: "om_file",
    start_at: START,
    end_at: END,
  };
  const snapshot = await read.conversations.readMessage(message);
  expect(snapshot).toMatchObject({
    content: "[文件] 合成说明.pdf",
    resources: [{
      index: 0,
      kind: "file",
      name: "合成说明.pdf",
    }],
  });
  expect(snapshot.resource_version).toMatch(/^[a-f0-9]{64}$/u);
  const request = { ...message, resource_index: 0, expected_resource_version: snapshot.resource_version };
  await expect(read.conversations.readMessageResource({ ...message, resource_index: 0 }))
    .rejects.toMatchObject({ code: "object_version_conflict" });
  fileKey = "file_replacement";
  await expect(read.conversations.readMessageResource(request)).rejects.toMatchObject({ code: "object_version_conflict" });
  expect(downloads).toHaveLength(0);

  fileKey = "file_synthetic";
  const resource = await read.conversations.readMessageResource(request);
  expect(resource.mime_type).toBe("application/pdf");
  expect(await new Response(resource.body).text()).toBe("%P");
  expect(downloads).toEqual(["/open-apis/im/v1/messages/om_file/resources/file_synthetic"]);
});

it("keeps message resource metadata visible and rejects bytes when the tenant token provider is absent", async () => {
  const calls: string[] = [];
  const fetchImpl: FeishuFetch = async (input) => {
    const url = new URL(input);
    calls.push(url.pathname);
    if (url.pathname === "/open-apis/authen/v1/user_info") {
      return success({ open_id: ACCOUNT_ID, name: "合成用户" });
    }
    if (url.pathname === "/open-apis/im/v1/chats/oc_group") {
      return success({
        chat_id: "oc_group",
        name: "项目群",
        chat_mode: "group",
      });
    }
    if (url.pathname === "/open-apis/im/v1/messages/om_image") {
      return success({
        items: [{
          message_id: "om_image",
          chat_id: "oc_group",
          msg_type: "image",
          create_time: MESSAGE_TIME,
          deleted: false,
          sender: { sender_type: "user" },
          body: {
            content: JSON.stringify({ image_key: "img_synthetic" }),
          },
        }],
      });
    }
    return Response.json({ error: "unexpected" }, { status: 500 });
  };
  const read = connector(fetchImpl);

  await expect(read.conversations.readMessage({
    conversation_id: "oc_group",
    message_id: "om_image",
    start_at: START,
    end_at: END,
  })).resolves.toMatchObject({
    content: "[图片]",
    resources: [{ index: 0, kind: "image", name: "图片" }],
  });
  const before = calls.length;
  await expect(read.conversations.readMessageResource({
    conversation_id: "oc_group",
    message_id: "om_image",
    start_at: START,
    end_at: END,
    resource_index: 0,
  })).rejects.toMatchObject({ code: "precondition_failed" });
  expect(calls).toHaveLength(before);
});

it("maps an invalid Feishu token to reauthentication without exposing token text", async () => {
  const fetchImpl: FeishuFetch = async () =>
    Response.json({ code: 20005, msg: "invalid token", data: null });
  let caught: unknown;
  try {
    await connector(fetchImpl).conversations.listConversations();
  } catch (error) {
    caught = error;
  }
  expect(caught).toMatchObject({ code: "reauth_required" });
  expect(String(caught)).not.toContain(TOKEN);
});
