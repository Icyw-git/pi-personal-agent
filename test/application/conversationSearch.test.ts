import { afterEach, describe, expect, it, vi } from "vitest";
import { FakeConversationReader } from "../../src/adapters/fake/fakeConversationReader.js";
import { pairedDeviceActor } from "../../src/application/support.js";
import {
  CONVERSATION_SEARCH_TOOL_NAMES,
  ConversationSearchService,
} from "../../src/application/conversationSearchService.js";
import { makeDeviceId } from "../../src/contracts/ids.js";
import { MOBILE_AGENT_MAX_FILE_BYTES } from "../../src/contracts/mobile.js";
import { createHarness, TEST_ACTOR, TEST_UNLOCK_CODE, type Harness } from "../support/harness.js";

const ACTOR = pairedDeviceActor(makeDeviceId("device_conversation_search"));

describe("private conversation search tools", () => {
  let harness: Harness | undefined;

  afterEach(() => {
    harness?.cleanup();
    harness = undefined;
  });

  function reader(): FakeConversationReader {
    return new FakeConversationReader({
      account_label: "合成飞书账户",
      conversations: [
        {
          conversation_id: "oc_project",
          title: "项目讨论群",
          kind: "group",
          updated_at: "2026-11-13T11:00:00.000Z",
          source_url: "https://chat.example.test/groups/oc_project",
        },
        {
          conversation_id: "oc_course",
          title: "课程通知群",
          kind: "group",
          updated_at: "2026-11-12T11:00:00.000Z",
        },
        {
          conversation_id: "oc_direct",
          title: "合成单聊",
          kind: "direct",
          updated_at: "2026-11-13T12:00:00.000Z",
        },
      ],
      messages: [
        {
          conversation_id: "oc_project",
          message_id: "om_project_submit",
          sent_at: "2026-11-13T10:00:00.000Z",
          sender_label: "项目同学",
          content: "提交日期改到周五下午。",
          resources: [{
            kind: "file",
            name: "提交说明.pdf",
            mime_type: "application/pdf",
            data: new TextEncoder().encode("RESOURCE-SECRET"),
          }],
        },
        {
          conversation_id: "oc_project",
          message_id: "om_project_other",
          sent_at: "2026-11-13T09:00:00.000Z",
          sender_label: "项目同学",
          content: "明天下午开会。",
        },
        {
          conversation_id: "oc_course",
          message_id: "om_course_submit",
          sent_at: "2026-11-12T08:00:00.000Z",
          sender_label: "助教",
          content: "作业提交入口已经开放。",
        },
        {
          conversation_id: "oc_direct",
          message_id: "om_direct_submit",
          sent_at: "2026-11-13T12:00:00.000Z",
          sender_label: "合成联系人",
          content: "单聊里的提交日期不应自动出现。",
        },
      ],
    });
  }

  it("只在交互请求读取已查阅的附件，并取消超过上限的未知长度响应", async () => {
    harness = createHarness({ start: "2026-11-14T00:00:00.000Z" });
    const workbench = harness.workbench.workbench;
    workbench.openSession(TEST_ACTOR, { code: TEST_UNLOCK_CODE });
    const pairing = workbench.beginDevicePairing(TEST_ACTOR, { label: "合成群附件手机" });
    const device = workbench.completeDevicePairing(TEST_ACTOR, {
      pairing_id: pairing.pairing_id, code: pairing.pairing_code, node_id: "synthetic-group-attachments",
    });
    const actor = pairedDeviceActor(device.device_id);
    const cancel = vi.fn();
    const readMessageResource = vi.fn(async () => ({
      kind: "file" as const, name: "提交说明.pdf", mime_type: "application/pdf",
      body: new ReadableStream<Uint8Array>({
        start(controller) { controller.enqueue(new Uint8Array(MOBILE_AGENT_MAX_FILE_BYTES + 1)); },
        cancel,
      }),
    }));
    const source = reader();
    const resourceVersion = "c".repeat(64);
    const readConversation = source.readConversation.bind(source);
    vi.spyOn(source, "readConversation").mockImplementation(async (request) => {
      const page = await readConversation(request);
      return { ...page, messages: page.messages.map((message) => ({
        ...message, ...(message.resources === undefined ? {} : { resource_version: resourceVersion }),
      })) };
    });
    const service = new ConversationSearchService(harness.deps, source, { conversations: { readMessageResource } });
    const context = { request_id: "request_group_file_bound" };
    expect(service.toolsFor(actor, context).map(({ name }) => name)).toEqual(CONVERSATION_SEARCH_TOOL_NAMES);
    const record_output = vi.fn();
    const tools = service.toolsFor(actor, { ...context, record_output });
    const attachment = tools.find((tool) => tool.name === "read_feishu_group_attachment")!;
    const input = { group_id: "oc_project", message_id: "om_project_submit", resource_index: 0, operation: "attach" };
    await expect(attachment.execute("before-search", input)).rejects.toMatchObject({ code: "precondition_failed" });
    expect(readMessageResource).not.toHaveBeenCalled();
    const results = await tools[1]!.execute("find-message", { query: "提交", groups: ["项目"] });
    expect(results).not.toContain(resourceVersion);
    await expect(attachment.execute("read-large-file", input)).rejects.toMatchObject({ code: "payload_too_large" });
    expect(readMessageResource).toHaveBeenCalledExactlyOnceWith(
      actor, expect.objectContaining({ message_id: input.message_id }), input.resource_index, resourceVersion,
    );
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(record_output).not.toHaveBeenCalled();
  });

  it("exposes group discovery, bounded search and one-page context reads", async () => {
    harness = createHarness({ start: "2026-11-14T00:00:00.000Z" });
    const source = reader();
    const service = new ConversationSearchService(harness.deps, source);
    const tools = service.toolsFor(ACTOR);

    expect(tools.map((tool) => tool.name)).toEqual(
      CONVERSATION_SEARCH_TOOL_NAMES,
    );
    const list = JSON.parse(
      await tools[0]!.execute("list", { query: "项目" }),
    ) as {
      readonly groups: readonly { readonly id: string; readonly title: string }[];
    };
    expect(list.groups).toEqual([
      { id: "oc_project", title: "项目讨论群", updated_at: "2026-11-13T11:00:00.000Z" },
    ]);

    const search = JSON.parse(
      await tools[1]!.execute("search", {
        query: "提交",
        groups: ["项目"],
        lookback_days: 7,
        limit: 5,
      }),
    ) as {
      readonly results: readonly {
        readonly group_id: string;
        readonly message_id: string;
        readonly text: string;
      }[];
      readonly range: { readonly start_at: string; readonly end_at: string };
      readonly truncated: boolean;
    };
    expect(search.range).toEqual({
      start_at: "2026-11-07T00:00:00.000Z",
      end_at: "2026-11-14T00:00:00.000Z",
    });
    expect(search.results).toEqual([
      expect.objectContaining({
        group_id: "oc_project",
        message_id: "om_project_submit",
        text: "提交日期改到周五下午。",
      }),
    ]);
    expect(search.truncated).toBe(false);
    expect(search.results[0]).toMatchObject({
      resources: [{
        index: 0,
        kind: "file",
        name: "提交说明.pdf",
        mime_type: "application/pdf",
      }],
    });
    expect(JSON.stringify(search)).not.toContain("RESOURCE-SECRET");

    const context = JSON.parse(
      await tools[2]!.execute("read", {
        group_id: "oc_project",
        lookback_days: 7,
        limit: 20,
      }),
    ) as {
      readonly group: { readonly id: string; readonly title: string };
      readonly messages: readonly {
        readonly message_id: string;
        readonly text: string;
        readonly resources?: readonly {
          readonly name: string;
        }[];
      }[];
      readonly truncated: boolean;
    };
    expect(context.group).toEqual({
      id: "oc_project",
      title: "项目讨论群",
    });
    expect(context.messages.map((message) => message.text)).toEqual([
      "提交日期改到周五下午。",
      "明天下午开会。",
    ]);
    expect(context.messages[0]?.resources).toEqual([
      expect.objectContaining({ name: "提交说明.pdf" }),
    ]);
    expect(JSON.stringify(context)).not.toContain("RESOURCE-SECRET");
    expect(context.truncated).toBe(false);
    expect(source.reads.at(-1)).toMatchObject({
      conversation_id: "oc_project",
      limit: 20,
    });
  });

  it("searches all visible groups only within fixed count and page limits", async () => {
    const conversations = Array.from({ length: 21 }, (_, index) => ({
      conversation_id: `oc_${index}`,
      title: `合成群 ${index}`,
      kind: "group" as const,
      updated_at: `2026-11-13T${String(20 - index).padStart(2, "0")}:00:00.000Z`,
    }));
    const messages = Array.from({ length: 55 }, (_, index) => ({
      conversation_id: "oc_0",
      message_id: `om_${index}`,
      sent_at: `2026-11-13T${String(23 - Math.floor(index / 60)).padStart(2, "0")}:${String(
        59 - (index % 60),
      ).padStart(2, "0")}:00.000Z`,
      sender_label: "合成成员",
      content: `第 ${index} 条提交说明`,
    }));
    const source = new FakeConversationReader({ conversations, messages });
    harness = createHarness({ start: "2026-11-14T00:00:00.000Z" });
    const tool = new ConversationSearchService(harness.deps, source)
      .toolsFor(ACTOR)[1]!;

    const result = JSON.parse(
      await tool.execute("search", {
        query: "提交",
        lookback_days: 7,
        limit: 20,
      }),
    ) as {
      readonly scanned_groups: number;
      readonly scanned_messages: number;
      readonly results: readonly unknown[];
      readonly truncated: boolean;
    };
    expect(result.scanned_groups).toBe(20);
    expect(result.scanned_messages).toBe(50);
    expect(result.results).toHaveLength(20);
    expect(result.truncated).toBe(true);
    expect(source.reads).toHaveLength(20);
    expect(source.reads.every((read) => read.limit === 50)).toBe(true);
  });

  it("marks an empty first page match as partial when older messages remain", async () => {
    const source = new FakeConversationReader({
      conversations: [{
        conversation_id: "oc_project",
        title: "项目讨论群",
        kind: "group",
        updated_at: "2026-11-13T11:00:00.000Z",
      }],
      messages: Array.from({ length: 51 }, (_, index) => ({
        conversation_id: "oc_project",
        message_id: `om_${index}`,
        sent_at: `2026-11-13T10:${String(50 - index).padStart(2, "0")}:00.000Z`,
        sender_label: "合成成员",
        content: index === 50 ? "提交日期改到周五。" : "合成日常讨论。",
      })),
    });
    harness = createHarness({ start: "2026-11-14T00:00:00.000Z" });
    const tool = new ConversationSearchService(harness.deps, source)
      .toolsFor(ACTOR)[1]!;

    expect(JSON.parse(await tool.execute("search", { query: "提交日期" })))
      .toMatchObject({ scanned_groups: 1, scanned_messages: 50, results: [], truncated: true });
    expect(source.reads).toHaveLength(1);
  });

  it("lets Pi choose search depth, group count and result budget", async () => {
    const source = new FakeConversationReader({
      conversations: [
        {
          conversation_id: "oc_project",
          title: "项目讨论群",
          kind: "group",
          updated_at: "2026-11-13T11:00:00.000Z",
        },
        {
          conversation_id: "oc_course",
          title: "课程通知群",
          kind: "group",
          updated_at: "2026-11-12T11:00:00.000Z",
        },
      ],
      messages: [
        ...Array.from({ length: 55 }, (_, index) => ({
          conversation_id: "oc_project",
          message_id: `om_search_${index}`,
          sent_at: `2026-11-13T10:00:${String(54 - index).padStart(2, "0")}.000Z`,
          sender_label: "合成成员",
          content: `第 ${index} 条提交说明 ${"x".repeat(1_000)}`,
        })),
        {
          conversation_id: "oc_course",
          message_id: "om_course_search",
          sent_at: "2026-11-12T10:00:00.000Z",
          sender_label: "助教",
          content: "课程提交说明",
        },
      ],
    });
    harness = createHarness({ start: "2026-11-14T00:00:00.000Z" });
    const tool = new ConversationSearchService(harness.deps, source)
      .toolsFor(ACTOR)[1]!;

    const result = JSON.parse(
      await tool.execute("search", {
        query: "提交说明",
        max_groups: 1,
        max_pages_per_group: 2,
        limit: 4,
      }),
    ) as {
      readonly scanned_groups: number;
      readonly scanned_messages: number;
      readonly pages_read: number;
      readonly results: readonly unknown[];
      readonly truncated: boolean;
    };
    expect(result).toMatchObject({
      scanned_groups: 1,
      scanned_messages: 55,
      pages_read: 2,
      truncated: true,
    });
    expect(result.results).toHaveLength(4);
    expect(source.reads).toHaveLength(2);
    expect(source.reads[0]?.cursor).toBeUndefined();
    expect(source.reads[1]?.cursor).toBeTypeOf("string");

    const cappedRaw = await tool.execute("search", {
      query: "提交说明",
      max_groups: 1,
      max_pages_per_group: 1,
      limit: 20,
      max_result_bytes: 8 * 1_024,
    });
    const capped = JSON.parse(cappedRaw) as {
      readonly results: readonly unknown[];
      readonly truncated: boolean;
      readonly limits: { readonly result_bytes: number };
    };
    expect(Buffer.byteLength(cappedRaw, "utf8")).toBeLessThanOrEqual(
      8 * 1_024,
    );
    expect(capped.results.length).toBeLessThan(20);
    expect(capped.truncated).toBe(true);
    expect(capped.limits.result_bytes).toBe(8 * 1_024);
  });

  it("requires a paired actor and returns no chat content after revocation", async () => {
    harness = createHarness({ start: "2026-11-14T00:00:00.000Z" });
    const source = reader();
    const service = new ConversationSearchService(harness.deps, source);
    expect(() => service.toolsFor(harness!.actor)).toThrow(
      expect.objectContaining({ code: "forbidden" }),
    );

    const search = service.toolsFor(ACTOR)[1]!;
    source.setAccess("revoked");
    await expect(
      search.execute("search", { query: "提交", lookback_days: 7 }),
    ).rejects.toMatchObject({ code: "account_revoked" });
  });

  it("reads only exact visible groups and automatically combines bounded pages", async () => {
    const source = new FakeConversationReader({
      conversations: [{
        conversation_id: "oc_project",
        title: "项目讨论群",
        kind: "group",
        updated_at: "2026-11-13T11:00:00.000Z",
      }],
      messages: Array.from({ length: 55 }, (_, index) => ({
        conversation_id: "oc_project",
        message_id: `om_context_${String(index).padStart(2, "0")}`,
        sent_at: `2026-11-13T10:00:${String(index).padStart(2, "0")}.000Z`,
        sender_label: "合成成员",
        content: `上下文消息 ${index}`,
      })),
    });
    harness = createHarness({ start: "2026-11-14T00:00:00.000Z" });
    const read = new ConversationSearchService(harness.deps, source)
      .toolsFor(ACTOR)[2]!;

    await expect(
      read.execute("read", { group_id: "oc_direct", lookback_days: 7 }),
    ).rejects.toMatchObject({
      code: "invalid_request",
      message: "conversation_not_found",
    });
    const result = JSON.parse(
      await read.execute("read", {
        group_id: "oc_project",
        lookback_days: 7,
        limit: 55,
        max_pages: 2,
        max_result_bytes: 64 * 1_024,
      }),
    ) as {
      readonly messages: readonly { readonly message_id: string }[];
      readonly pages_read: number;
      readonly truncated: boolean;
      readonly limits: {
        readonly pages: number;
        readonly result_bytes: number;
      };
    };
    expect(result.messages).toHaveLength(55);
    expect(result.messages[0]?.message_id).toBe("om_context_54");
    expect(result.pages_read).toBe(2);
    expect(result.truncated).toBe(false);
    expect(result.limits).toMatchObject({
      pages: 2,
      result_bytes: 64 * 1_024,
    });
    expect(source.reads.slice(-2).map((request) => request.limit)).toEqual([
      50,
      5,
    ]);
    expect(source.reads.at(-1)?.cursor).toBeTypeOf("string");

    const capped = JSON.parse(
      await read.execute("read", {
        group_id: "oc_project",
        lookback_days: 7,
        limit: 55,
        max_pages: 1,
      }),
    ) as {
      readonly messages: readonly unknown[];
      readonly pages_read: number;
      readonly truncated: boolean;
    };
    expect(capped.messages).toHaveLength(50);
    expect(capped.pages_read).toBe(1);
    expect(capped.truncated).toBe(true);
  });

  it("honors a lower model-selected result budget", async () => {
    const source = new FakeConversationReader({
      conversations: [{
        conversation_id: "oc_project",
        title: "项目讨论群",
        kind: "group",
        updated_at: "2026-11-13T11:00:00.000Z",
      }],
      messages: Array.from({ length: 20 }, (_, index) => ({
        conversation_id: "oc_project",
        message_id: `om_large_${index}`,
        sent_at: `2026-11-13T10:00:${String(index).padStart(2, "0")}.000Z`,
        sender_label: "合成成员",
        content: `${index}:${"x".repeat(1_000)}`,
      })),
    });
    harness = createHarness({ start: "2026-11-14T00:00:00.000Z" });
    const read = new ConversationSearchService(harness.deps, source)
      .toolsFor(ACTOR)[2]!;

    const raw = await read.execute("read", {
      group_id: "oc_project",
      lookback_days: 7,
      limit: 20,
      max_pages: 1,
      max_result_bytes: 8 * 1_024,
    });
    const result = JSON.parse(raw) as {
      readonly messages: readonly unknown[];
      readonly truncated: boolean;
      readonly limits: { readonly result_bytes: number };
    };
    expect(Buffer.byteLength(raw, "utf8")).toBeLessThanOrEqual(8 * 1_024);
    expect(result.messages.length).toBeLessThan(20);
    expect(result.truncated).toBe(true);
    expect(result.limits.result_bytes).toBe(8 * 1_024);
  });
});
