import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FakeConversationReader } from "../../src/adapters/fake/fakeConversationReader.js";
import {
  createMobileAgentRequestService,
  createRuntimeServices,
  type AgentRuntimeServices,
} from "../../src/application/services.js";
import { AutomationService } from "../../src/application/automationService.js";
import { ConversationReadService } from "../../src/application/conversationReadService.js";
import { ConversationSearchService } from "../../src/application/conversationSearchService.js";
import { createMobileAgentFilesRef, mobileAgentAttachmentTools } from "../../src/application/mobileAgentAttachments.js";
import { MOBILE_PI_ACTIVITY_TOOL_NAME } from "../../src/application/mobileAgentRequestService.js";
import { insertPrivateObject, pairedDeviceActor } from "../../src/application/support.js";
import {
  makeDeviceId,
  makeSuggestionId,
  makeWorkItemId,
} from "../../src/contracts/ids.js";
import { revokeDevice } from "../../src/domain/device.js";
import { localMobileResults } from "../../src/entries/localMobileResults.js";
import type {
  LaneToolDefinition,
  PrivateLaneToolContext,
} from "../../src/ports/laneRunner.js";
import { createHarness, TEST_ACTOR, TEST_UNLOCK_CODE, type Harness } from "../support/harness.js";
import { FakeLaneSessionFactory } from "../support/fakeLane.js";

const INPUT_CANARY = "CANARY-MOBILE-HISTORY-INPUT-621a";
const RESPONSE_CANARY = "CANARY-MOBILE-HISTORY-RESPONSE-f0e2";
const SYNTHETIC_PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const DOCUMENT_SOURCE = {
  title: "CANARY-MOBILE-HISTORY-DOCUMENT",
  source_url: "https://docs.example.test/docx/history_canary",
};
const GROUP_MESSAGE_SOURCE = {
  group_title: "CANARY-MOBILE-HISTORY-GROUP",
  resource_version: "b".repeat(64),
  message: {
    conversation_id: "oc_mobile_history",
    message_id: "om_mobile_history",
    start_at: "2026-11-20T08:00:00.000Z",
    end_at: "2026-11-20T10:00:00.000Z",
    expected_sent_at: "2026-11-20T09:00:00.000Z",
    expected_content_digest: "a".repeat(64),
  },
};

const harnesses: Harness[] = [];
const runtimes: AgentRuntimeServices[] = [];

function setup(factory = new FakeLaneSessionFactory()): {
  readonly harness: Harness;
  readonly runtime: AgentRuntimeServices;
} {
  const harness = createHarness();
  const runtime = createRuntimeServices(harness.deps, factory);
  harnesses.push(harness);
  runtimes.push(runtime);
  return { harness, runtime };
}

afterEach(async () => {
  while (runtimes.length > 0) {
    await runtimes.pop()?.conversation.close();
  }
  while (harnesses.length > 0) {
    harnesses.pop()?.cleanup();
  }
});

it("历史附件只查本设备已完成的请求，遗忘或撤销后已有引用也不能读取", async () => {
  const { harness, runtime } = setup();
  const workbench = harness.workbench.workbench;
  workbench.openSession(TEST_ACTOR, { code: TEST_UNLOCK_CODE });
  const pairing = workbench.beginDevicePairing(TEST_ACTOR, { label: "附件搜索手机" });
  const { device_id: deviceId } = workbench.completeDevicePairing(TEST_ACTOR, {
    pairing_id: pairing.pairing_id, code: pairing.pairing_code, node_id: "synthetic-attachment-search",
  });
  const owner = `paired_device:${deviceId}`;
  const now = harness.deps.clock.now();
  const workItemId = makeWorkItemId("work_item_own_archive");
  harness.store.transaction((tx) => {
    tx.insertMobileAgentWorkItem({
      work_item_id: workItemId, actor_key: owner, state: "open",
      revision: 1, created_at: now, updated_at: now,
    });
    for (const fixture of [
      { request_id: "request_own_archive", actor_key: owner, state: "settled", label: "OWN" },
      { request_id: "request_unfinished_archive", actor_key: owner, state: "interrupted", label: "PENDING" },
      { request_id: "request_other_phone_archive", actor_key: "paired_device:device_different_phone", state: "settled", label: "OTHER" },
    ] as const) {
      const { label, ...record } = fixture;
      const inputRef = insertPrivateObject(harness.deps, tx, "mobile_agent_input", `${label}-REQUEST-BODY`, now);
      const filesRef = createMobileAgentFilesRef(harness.deps, tx, [{
        name: `CANARY-${label}.txt`, mime_type: "text/plain", data: Buffer.from(`${label}-FILE-CONTENT`).toString("base64"),
      }], now);
      tx.insertMobileAgentRequest({
        ...record, input_ref: inputRef, files_ref: filesRef, created_at: now, updated_at: now,
        ...(label === "OWN" ? { work_item_id: workItemId } : {}),
      });
    }
  });
  const recordSource = vi.fn();
  const ownTurn = "00000000-0000-4000-8000-000000000001";
  const foreignTurn = "00000000-0000-4000-8000-000000000002";
  const unfinishedTurn = "00000000-0000-4000-8000-000000000003";
  const turnRefs = new Map([
    [ownTurn, "request_own_archive"],
    [foreignTurn, "request_other_phone_archive"],
    [unfinishedTurn, "request_unfinished_archive"],
  ]);
  const tools = mobileAgentAttachmentTools({
    file_count: 0,
    deps: harness.deps, actor_key: owner, device_id: deviceId, request_id: "request_current_archive",
    files: [], images: [], previous_turns: [], record_source_request: recordSource,
    find_history_turn_request_id: (turnRef) => turnRefs.get(turnRef),
  });
  const search = tools.find((tool) => tool.name === "search_private_attachments")!;
  const use = tools.find((tool) => tool.name === "use_previous_attachment")!;
  const result = await search.execute("search", { query: "ＣＡＮＡＲＹ", limit: 1 });
  expect(result).not.toMatch(/OTHER|PENDING|REQUEST-BODY|FILE-CONTENT|request_own_archive/u);
  const view = JSON.parse(result) as { partial: boolean; attachments: Array<{ attachment_id: string; name: string }> };
  expect(view).toMatchObject({ partial: false, attachments: [{ name: "CANARY-OWN.txt" }] });
  const byRequest = await search.execute("search-by-request", { request_query: "ＲＥＱＵＥＳＴ-BODY" });
  expect(byRequest).not.toMatch(/OTHER|PENDING|REQUEST-BODY|FILE-CONTENT|request_own_archive/u);
  expect(JSON.parse(byRequest)).toMatchObject({ partial: false, attachments: [{ name: "CANARY-OWN.txt", matched_by: "request_text" }] });
  const input = { attachment_id: view.attachments[0]?.attachment_id, operation: "read" };
  expect(await use.execute("use", input)).toContain("OWN-FILE-CONTENT");
  expect(recordSource).toHaveBeenCalledExactlyOnceWith("request_own_archive");
  const exact = await search.execute("exact-turn", { turn_ref: ownTurn, source: "file" });
  expect(exact).not.toMatch(/OTHER|PENDING|REQUEST-BODY|FILE-CONTENT|request_own_archive/u);
  const exactView = JSON.parse(exact) as typeof view;
  expect(exactView).toMatchObject({ partial: false, attachments: [{ name: "CANARY-OWN.txt" }] });
  expect(JSON.parse(await search.execute("exact-turn-filter", { turn_ref: ownTurn, source: "image" })))
    .toEqual({ partial: false, attachments: [] });
  for (const turn_ref of [foreignTurn, unfinishedTurn]) {
    await expect(search.execute("inaccessible-turn", { turn_ref })).rejects.toMatchObject({ code: "precondition_failed" });
  }
  const unknownTurn = "00000000-0000-4000-8000-000000000004";
  await expect(search.execute("unknown-turn", { turn_ref: unknownTurn })).rejects.toMatchObject({ code: "precondition_failed" });

  const requests = createMobileAgentRequestService({ deps: harness.deps, conversation: runtime.conversation });
  requests.forget(pairedDeviceActor(deviceId), { request_id: "request_own_archive" });
  expect(JSON.parse(await search.execute("forgotten-search", { query: "CANARY" })))
    .toMatchObject({ attachments: [] });
  await expect(search.execute("forgotten-turn", { turn_ref: ownTurn })).rejects.toMatchObject({ code: "precondition_failed" });
  await expect(use.execute("forgotten-read", input)).rejects.toMatchObject({ code: "precondition_failed" });
  await expect(use.execute("forgotten-turn-file", { ...input, attachment_id: exactView.attachments[0]?.attachment_id }))
    .rejects.toMatchObject({ code: "precondition_failed" });

  harness.store.transaction((tx) => {
    const device = tx.findDevice(deviceId)!;
    tx.updateDevice(revokeDevice(device, device.revision, now), device.revision);
  });
  await expect(search.execute("revoked-search", {})).rejects.toMatchObject({ code: "device_revoked" });
  await expect(search.execute("revoked-turn", { turn_ref: ownTurn })).rejects.toMatchObject({ code: "device_revoked" });
  await expect(use.execute("revoked-read", input)).rejects.toMatchObject({ code: "device_revoked" });
  expect(recordSource).toHaveBeenCalledTimes(1);
});

it("历史附件连续翻页覆盖同一时间的请求，并跳过已经遗忘的候选", async () => {
  const { harness, runtime } = setup();
  const workbench = harness.workbench.workbench;
  workbench.openSession(TEST_ACTOR, { code: TEST_UNLOCK_CODE });
  const pairing = workbench.beginDevicePairing(TEST_ACTOR, { label: "附件分页手机" });
  const { device_id: deviceId } = workbench.completeDevicePairing(TEST_ACTOR, {
    pairing_id: pairing.pairing_id, code: pairing.pairing_code, node_id: "synthetic-attachment-pages",
  });
  const owner = `paired_device:${deviceId}`;
  const workItemId = makeWorkItemId("work_item_attachment_history_paged");
  const now = harness.clock.now();
  harness.store.transaction((tx) => {
    tx.insertMobileAgentWorkItem({ work_item_id: workItemId, actor_key: owner, state: "open",
      revision: 1, created_at: now, updated_at: now });
    for (let index = 0; index < 258; index++) {
      const suffix = String(index).padStart(3, "0");
      const inputRef = insertPrivateObject(harness.deps, tx, "mobile_agent_input", `SYNTHETIC-HISTORY-INPUT-${suffix}`, now);
      const name = index === 0 ? "较早原件.txt" : `普通文件-${suffix}.txt`;
      const filesRef = createMobileAgentFilesRef(harness.deps, tx, [{ name, mime_type: "text/plain",
        data: Buffer.from(`synthetic-file-${suffix}`).toString("base64") }], now);
      tx.insertMobileAgentRequest({
        request_id: `request_paged_${suffix}`, actor_key: owner, state: "settled", input_ref: inputRef,
        files_ref: filesRef, created_at: now, updated_at: now, ...(index === 256 ? { work_item_id: workItemId } : {}),
      });
    }
  });
  const options = { file_count: 0, deps: harness.deps, actor_key: owner, device_id: deviceId,
    request_id: "request_current_attachments_page", files: [], images: [], previous_turns: [], record_source_request: vi.fn() };
  const tools = mobileAgentAttachmentTools(options);
  const search = tools.find((tool) => tool.name === "search_private_attachments")!;
  const use = tools.find((tool) => tool.name === "use_previous_attachment")!;
  const page = async (args: unknown) => JSON.parse(await search.execute("search", args)) as {
    next_cursor?: string; partial: boolean; attachments: { name: string; attachment_id: string }[];
  };

  const initial = await page({ query: "较早原件", request_query: "synthetic-history-input-000", lookback_days: 1 });
  expect(initial).toMatchObject({ partial: true, attachments: [], oldest_scanned_at: now, next_cursor: expect.any(String) });
  harness.clock.advanceMs(2 * 24 * 60 * 60 * 1000);
  const older = await page({ cursor: initial.next_cursor });
  expect(older).toMatchObject({ partial: false, attachments: [{ name: "较早原件.txt" }] });
  expect(older.next_cursor).toBeUndefined();
  expect(await use.execute("read-oldest", { attachment_id: older.attachments[0]!.attachment_id, operation: "read" }))
    .toContain("synthetic-file-000");

  const firstMatch = await page({ query: "普通文件", limit: 1 });
  expect(firstMatch).toMatchObject({ partial: true, attachments: [{ name: "普通文件-257.txt" }] });
  const requests = createMobileAgentRequestService({ deps: harness.deps, conversation: runtime.conversation });
  requests.forget(pairedDeviceActor(deviceId), { request_id: "request_paged_256" });
  const nextMatch = await page({ cursor: firstMatch.next_cursor });
  expect(nextMatch).toMatchObject({ partial: true, attachments: [{ name: "普通文件-255.txt" }] });
  const otherSearch = mobileAgentAttachmentTools({ ...options, request_id: "request_different_attachment_run" })
    .find((tool) => tool.name === "search_private_attachments")!;
  await expect(otherSearch.execute("cross-run", { cursor: nextMatch.next_cursor }))
    .rejects.toMatchObject({ code: "precondition_failed" });

  const local = (query: string, source = "file") =>
    localMobileResults(harness.store, pairedDeviceActor(deviceId), ["find", query, source]);
  const earliest = local("较早原件");
  expect(earliest).toMatchObject({ truncated: false, matches: [{
    request_id: "request_paged_000", source: "file", index: 1,
    name: "较早原件.txt", mime_type: "text/plain", requested_at: now, matched_by: "file_name",
  }] });
  expect(local("synthetic-history-input-000")).toMatchObject({
    truncated: false, matches: [{ request_id: "request_paged_000", matched_by: "request_text" }],
  });
  expect(JSON.stringify(earliest)).not.toMatch(/SYNTHETIC-HISTORY-INPUT|synthetic-file-000|object_ref/u);
  const common = local("普通文件") as { truncated: boolean; matches: { request_id: string }[] };
  expect(common.truncated).toBe(true);
  expect(common.matches).toHaveLength(30);
  expect(common.matches.some(({ request_id }) => request_id === "request_paged_256")).toBe(false);
  expect(local("普通文件-256")).toEqual({ truncated: false, matches: [] });
  expect(local("较早原件", "output")).toEqual({ truncated: false, matches: [] });
  expect(localMobileResults(harness.store, pairedDeviceActor(makeDeviceId("device_other_paged_history")), ["find", "较早原件"]))
    .toEqual({ truncated: false, matches: [] });

  const recentTime = harness.clock.now();
  harness.store.transaction((tx) => {
    for (let index = 0; index < 35; index++) {
      const name = index === 0 ? "附注-较早原件.txt" : `讨论记录-${index}.txt`;
      const inputRef = insertPrivateObject(harness.deps, tx, "mobile_agent_input", "提到较早原件.txt 的新讨论", recentTime);
      const filesRef = createMobileAgentFilesRef(harness.deps, tx, [{
        name, mime_type: "text/plain", data: Buffer.from(`synthetic-decoy-${index}`).toString("base64"),
      }], recentTime);
      tx.insertMobileAgentRequest({
        request_id: `request_recent_filename_${index}`, actor_key: owner, state: "settled", input_ref: inputRef,
        files_ref: filesRef, created_at: recentTime, updated_at: recentTime,
      });
    }
  });
  const ranked = local("较早原件.txt") as { truncated: boolean; matches: { matched_by: string }[] };
  expect(ranked.truncated).toBe(true);
  expect(ranked.matches).toHaveLength(30);
  expect(ranked.matches.slice(0, 3)).toMatchObject([
    { request_id: "request_paged_000", name: "较早原件.txt", matched_by: "exact_name" },
    { request_id: "request_recent_filename_0", name: "附注-较早原件.txt", matched_by: "file_name" },
    { matched_by: "request_text" },
  ]);
});

describe("手机 Pi 请求重启恢复", () => {
  it.each(["legacy", "work_item"] as const)("任务对话可按 %s 继续查看 50 轮之前的记录", async (mode) => {
    const factory = new FakeLaneSessionFactory();
    const { harness, runtime } = setup(factory);
    const owner = pairedDeviceActor(
      makeDeviceId("device_phone_thread_limit_owner"),
    );
    const actor = `paired_device:${owner.device_id}`;
    const workItemId = makeWorkItemId("work_item_thread_pages");
    const now = harness.deps.clock.now();
    harness.store.transaction((tx) => {
      if (mode === "work_item") tx.insertMobileAgentWorkItem({
        work_item_id: workItemId, actor_key: actor, state: "open",
        revision: 1, created_at: now, updated_at: now,
      });
      for (let index = 0; index <= 51; index += 1) {
        const requestId = `request_thread_${index.toString().padStart(2, "0")}`;
        const parentIndex = mode === "work_item" ? 0 : index - 1;
        const parentRequestId =
          index === 0
            ? undefined
            : `request_thread_${parentIndex.toString().padStart(2, "0")}`;
        tx.insertMobileAgentRequest({
          request_id: requestId,
          ...(parentRequestId === undefined
            ? {}
            : { parent_request_id: parentRequestId }),
          ...(mode === "work_item" ? { work_item_id: workItemId } : {}),
          actor_key: actor,
          input_ref: insertPrivateObject(
            harness.deps,
            tx,
            "mobile_agent_input",
            `THREAD-INPUT-${index}`,
            now,
          ),
          state: index === 1 ? "failed" : index === 49 ? "interrupted" : "settled",
          created_at: now,
          updated_at: now,
        });
      }
    });
    const requests = createMobileAgentRequestService({
      deps: harness.deps,
      conversation: runtime.conversation,
    });

    const thread = requests.thread(owner, "request_thread_51");
    expect(thread).toMatchObject({
      current_request_id: "request_thread_51",
      truncated: true,
      older_request_id: "request_thread_01",
    });
    expect(thread.turns).toHaveLength(50);
    expect(thread.turns[0]).toMatchObject({
      request_id: "request_thread_02",
      input: "THREAD-INPUT-2",
    });
    expect(thread.turns.at(-1)).toMatchObject({
      request_id: "request_thread_51",
      input: "THREAD-INPUT-51",
    });
    expect(thread.turns[47]).toMatchObject({ request_id: "request_thread_49", state: "interrupted" });

    const older = requests.thread(owner, thread.older_request_id!);
    expect(older.turns.map(({ request_id, state }) => [request_id, state])).toEqual([
      ["request_thread_00", "settled"], ["request_thread_01", "failed"],
    ]);
    expect(older.older_request_id).toBeUndefined();
    const other = pairedDeviceActor(makeDeviceId("device_phone_other_thread_page"));
    expect(() => requests.thread(other, thread.older_request_id!)).toThrowError(expect.objectContaining({ code: "actor_mismatch" }));
    expect(factory.openPrivateCalls).toBe(0);

    if (mode === "work_item") {
      factory.privatePrompt = (_input, session) => {
        session.commit("续问已回复");
        session.finish(false);
      };
      const continuationId = "request_thread_continue_from_earliest";
      requests.submit(owner, { request_id: continuationId, parent_request_id: "request_thread_00", input: "继续同一任务" });
      await vi.waitFor(() => expect(requests.get(owner, continuationId).state).toBe("settled"));
      expect(factory.lastPrivate.inputs[0]).toContain("THREAD-INPUT-51");
      expect(factory.lastPrivate.inputs[0]).not.toContain("THREAD-INPUT-49");
      requests.forget(owner, { request_id: "request_thread_51" });
      for (const id of [thread.current_request_id, older.current_request_id]) {
        expect(requests.thread(owner, id)).toEqual({ current_request_id: id, forgotten: true, turns: [] });
      }
    }
  });

  it("完成答复、运行关联和归属可跨存储重开读取", async () => {
    const factory = new FakeLaneSessionFactory();
    factory.privatePrompt = (_input, session) => {
      session.commit(RESPONSE_CANARY);
      session.finish(false);
    };
    const first = setup(factory);
    const owner = pairedDeviceActor(makeDeviceId("device_phone_history_owner"));
    const other = pairedDeviceActor(makeDeviceId("device_phone_history_other"));
    const requestId = "request_history_completed";
    const requests = createMobileAgentRequestService({
      deps: first.harness.deps,
      conversation: first.runtime.conversation,
      privateToolProviders: [{
        toolsFor(_actor, context) {
          context.record_document_source?.(DOCUMENT_SOURCE);
          context.record_document_source?.(DOCUMENT_SOURCE);
          context.record_group_message_source?.(GROUP_MESSAGE_SOURCE);
          context.record_group_message_source?.(GROUP_MESSAGE_SOURCE);
          return [];
        },
      }],
    });
    first.harness.actionCenter.accounts.connectSynthetic(TEST_ACTOR, {
      account_id: "synthetic_history_mail",
      subject: "history@example.test",
      connector_id: "fake-email",
    });
    const draft = first.harness.actionCenter.drafts.prepare(TEST_ACTOR, {
      account_id: "synthetic_history_mail",
      to: ["recipient@example.test"],
      subject: "GATE-03 合成历史草稿",
      body: "CANARY-HISTORY-DRAFT-BODY",
      visibility: "private",
      attachments: [],
    });

    requests.submit(owner, {
      request_id: requestId,
      input: INPUT_CANARY,
      model_id: "fake-deep",
      thinking_level: "max",
      handoff: {
        kind: "email_draft",
        object_id: draft.draft.draft_id,
        revision: draft.draft.revision,
      },
    });
    await vi.waitFor(() => {
      const record = first.harness.store.read((tx) =>
        tx.findMobileAgentRequest(requestId),
      );
      expect(record).toMatchObject({
        state: "settled",
        run_id: expect.stringMatching(/^run_/u),
        response_ref: expect.objectContaining({
          object_kind: "mobile_agent_response",
        }),
      });
    });
    first.harness.store.transaction((tx) => {
      tx.insertMobileAgentArtifact({
        request_id: requestId,
        artifact: {
          kind: "email_draft",
          object_id: draft.draft.draft_id,
          revision: draft.draft.revision,
        },
        created_at: first.harness.clock.now(),
      });
    });

    await first.runtime.conversation.close();
    first.harness.reopen();

    const recoveredFactory = new FakeLaneSessionFactory();
    const recoveredRuntime = createRuntimeServices(
      first.harness.deps,
      recoveredFactory,
    );
    runtimes.push(recoveredRuntime);
    const recovered = createMobileAgentRequestService({
      deps: first.harness.deps,
      conversation: recoveredRuntime.conversation,
    });

    expect(recovered.get(owner, requestId)).toEqual({
      request_id: requestId,
      input: INPUT_CANARY,
      state: "settled",
      created_at: expect.any(String),
      can_retry_from_turn: true,
      response: RESPONSE_CANARY,
      response_html: expect.stringContaining(RESPONSE_CANARY),
      model_settings: {
        model_id: "fake-deep",
        thinking_level: "max",
      },
      document_sources: [DOCUMENT_SOURCE],
      group_message_sources: [{
        group_title: GROUP_MESSAGE_SOURCE.group_title,
        sent_at: GROUP_MESSAGE_SOURCE.message.expected_sent_at,
        href: `/mobile/agent/${requestId}/group-message/1`,
      }],
      handoff: {
        kind: "email_draft",
        object_id: draft.draft.draft_id,
        revision: draft.draft.revision,
        label: "邮件草稿：GATE-03 合成历史草稿",
        href: `/mobile/drafts/${draft.draft.draft_id}/page`,
        link_state: "current",
      },
      artifacts: [
        {
          kind: "email_draft",
          object_id: draft.draft.draft_id,
          revision: draft.draft.revision,
          label: "邮件草稿：GATE-03 合成历史草稿",
          href: `/mobile/drafts/${draft.draft.draft_id}/page`,
          link_state: "current",
        },
      ],
    });
    expect(recovered.list(owner)).toEqual([
      {
        request_id: requestId,
        label: INPUT_CANARY,
        state: "settled",
        created_at: expect.any(String),
        has_response: true,
      },
    ]);
    expect(() => recovered.get(other, requestId)).toThrow(
      expect.objectContaining({ code: "actor_mismatch" }),
    );
    expect(recovered.list(other)).toEqual([]);
    expect(recovered.getGroupMessageSource(owner, requestId, 1)).toEqual(GROUP_MESSAGE_SOURCE);
    expect(() => recovered.getGroupMessageSource(other, requestId, 1)).toThrow(
      expect.objectContaining({ code: "actor_mismatch" }),
    );
    expect(() => recovered.getGroupMessageSource(owner, requestId, 2)).toThrow(
      expect.objectContaining({ code: "precondition_failed" }),
    );

    const db = new DatabaseSync(
      join(first.harness.root, "private-domain.sqlite"),
      { readOnly: true },
    );
    const metadata = JSON.stringify(
      {
        requests: db.prepare("SELECT * FROM mobile_agent_requests").all(),
        handoffs: db.prepare("SELECT * FROM mobile_agent_handoffs").all(),
        artifacts: db.prepare("SELECT * FROM mobile_agent_artifacts").all(),
      },
    );
    db.close();
    expect(metadata).not.toContain(INPUT_CANARY);
    expect(metadata).not.toContain(RESPONSE_CANARY);
    expect(metadata).not.toContain("GATE-03 合成历史草稿");
    expect(metadata).not.toContain("CANARY-HISTORY-DRAFT-BODY");
    expect(metadata).not.toContain(DOCUMENT_SOURCE.title);
    expect(metadata).not.toContain(DOCUMENT_SOURCE.source_url);
    expect(metadata).not.toContain(GROUP_MESSAGE_SOURCE.group_title);
    expect(metadata).not.toContain(GROUP_MESSAGE_SOURCE.message.message_id);
    expect(JSON.stringify(first.harness.logLines)).not.toContain(GROUP_MESSAGE_SOURCE.group_title);
    expect(JSON.stringify(first.harness.logLines)).not.toContain(DOCUMENT_SOURCE.title);
    expect(JSON.stringify(first.harness.logLines)).not.toContain(INPUT_CANARY);
    expect(JSON.stringify(first.harness.logLines)).not.toContain(
      RESPONSE_CANARY,
    );
    expect(recoveredFactory.openPrivateCalls).toBe(0);

    const revised = first.harness.actionCenter.drafts.revise(TEST_ACTOR, {
      draft_id: draft.draft.draft_id,
      expected_revision: draft.draft.revision,
      to: ["recipient@example.test"],
      subject: "GATE-03 合成历史草稿（修订）",
      body: "CANARY-HISTORY-DRAFT-REVISED",
      visibility: "private",
      attachments: [],
    });
    expect(recovered.get(owner, requestId).artifacts).toEqual([
      {
        kind: "email_draft",
        object_id: draft.draft.draft_id,
        revision: draft.draft.revision,
        label: `邮件草稿：${revised.payload.subject}`,
        href: `/mobile/drafts/${draft.draft.draft_id}/page`,
        link_state: "stale",
        current_revision: revised.draft.revision,
      },
    ]);

    first.harness.actionCenter.drafts.discard(TEST_ACTOR, {
      draft_id: revised.draft.draft_id,
      expected_revision: revised.draft.revision,
    });
    expect(recovered.get(owner, requestId).artifacts).toEqual([
      {
        kind: "email_draft",
        object_id: draft.draft.draft_id,
        revision: draft.draft.revision,
        label: "邮件草稿",
        href: `/mobile/drafts/${draft.draft.draft_id}/page`,
        link_state: "missing",
      },
    ]);
  });

  it("附带图片跨重启仍由原设备读取，请求元数据不保存图片内容", async () => {
    const factory = new FakeLaneSessionFactory();
    const first = setup(factory);
    const owner = pairedDeviceActor(makeDeviceId("device_phone_image_owner"));
    const other = pairedDeviceActor(makeDeviceId("device_phone_image_foreign"));
    const requestId = "request_history_image";
    const requests = createMobileAgentRequestService({
      deps: first.harness.deps,
      conversation: first.runtime.conversation,
    });
    const images = [{
      mime_type: "image/png" as const,
      data: SYNTHETIC_PNG,
    }];

    requests.submit(owner, {
      request_id: requestId,
      input: "看看这张合成图片",
      images,
    });
    await vi.waitFor(() =>
      expect(requests.get(owner, requestId).state).toBe("settled")
    );
    expect(factory.lastPrivate.images).toEqual([images]);
    expect(requests.get(owner, requestId).images).toEqual([{
      index: 1,
      mime_type: "image/png",
      byte_length: Buffer.from(SYNTHETIC_PNG, "base64").byteLength,
    }]);

    await first.runtime.conversation.close();
    first.harness.reopen();
    const recoveredFactory = new FakeLaneSessionFactory();
    const recoveredRuntime = createRuntimeServices(
      first.harness.deps,
      recoveredFactory,
    );
    runtimes.push(recoveredRuntime);
    const recovered = createMobileAgentRequestService({
      deps: first.harness.deps,
      conversation: recoveredRuntime.conversation,
    });

    expect(recovered.getImage(owner, requestId, 1)).toEqual(images[0]);
    expect(() => recovered.getImage(other, requestId, 1)).toThrow(
      expect.objectContaining({ code: "actor_mismatch" }),
    );
    expect(recovered.list(owner)).toEqual([{
      request_id: requestId,
      label: "[1 张图片] 看看这张合成图片",
      state: "settled",
      created_at: expect.any(String),
      has_response: true,
    }]);

    const db = new DatabaseSync(
      join(first.harness.root, "private-domain.sqlite"),
      { readOnly: true },
    );
    const metadata = JSON.stringify(
      db.prepare("SELECT * FROM mobile_agent_requests").all(),
    );
    db.close();
    expect(metadata).not.toContain(SYNTHETIC_PNG);
    expect(JSON.stringify(first.harness.logLines)).not.toContain(SYNTHETIC_PNG);
  });

  it("新运行视图把遗留请求标成中断，旧请求不能再控制或越权读取", async () => {
    const factory = new FakeLaneSessionFactory();
    factory.privatePrompt = () => new Promise<void>(() => undefined);
    const first = setup(factory);
    const owner = pairedDeviceActor(
      makeDeviceId("device_phone_history_interrupted"),
    );
    const other = pairedDeviceActor(
      makeDeviceId("device_phone_history_foreign"),
    );
    const requestId = "request_history_interrupted";
    const requests = createMobileAgentRequestService({
      deps: first.harness.deps,
      conversation: first.runtime.conversation,
    });

    requests.submit(owner, { request_id: requestId, input: INPUT_CANARY });
    await vi.waitFor(() =>
      expect(requests.get(owner, requestId).state).toBe("running"),
    );
    const unfinishedOutputId = "15efe1c3-7a43-4748-8afc-a1422e7d5657";
    const now = first.harness.clock.now();
    first.harness.deps.store.transaction((tx) => {
      tx.insertMobileUpload({ upload_id: unfinishedOutputId, request_id: requestId,
        actor_key: `paired_device:${owner.device_id}`, output_state: "writing", received_bytes: 0,
        byte_length: 8 * 1024 * 1024 + 1, chunks: [], updated_at: now,
        name: "unfinished.bin", mime_type: "application/octet-stream" });
      tx.appendMobileUploadChunk(unfinishedOutputId, 0, new Uint8Array(1024 * 1024), now);
    });

    const restartedFactory = new FakeLaneSessionFactory();
    const restartedRuntime = createRuntimeServices(
      first.harness.deps,
      restartedFactory,
    );
    runtimes.push(restartedRuntime);
    const restarted = createMobileAgentRequestService({
      deps: first.harness.deps,
      conversation: restartedRuntime.conversation,
    });

    expect(restarted.get(owner, requestId)).toMatchObject({
      request_id: requestId,
      input: INPUT_CANARY,
      state: "interrupted",
      error_code: "interrupted_needs_review",
    });
    expect(first.harness.deps.store.read((tx) => tx.findMobileUpload(unfinishedOutputId))).toBeUndefined();
    await expect(
      restarted.supplement(owner, requestId, { text: "不应送达" }),
    ).rejects.toMatchObject({ code: "precondition_failed" });
    await expect(
      restarted.stop(owner, requestId, {}),
    ).rejects.toMatchObject({ code: "precondition_failed" });
    expect(() => restarted.get(other, requestId)).toThrow(
      expect.objectContaining({ code: "actor_mismatch" }),
    );
    expect(restarted.list(other)).toEqual([]);
    expect(restartedFactory.openPrivateCalls).toBe(0);
    expect(JSON.stringify(first.harness.logLines)).not.toContain(INPUT_CANARY);
  });

  it("本次待整理事项跨重启保留，并在整理后显示已更新", async () => {
    const factory = new FakeLaneSessionFactory();
    factory.privatePrompt = (_input, session) => {
      session.commit("已替你记下。");
      session.finish(false);
    };
    const first = setup(factory);
    const owner = pairedDeviceActor(
      makeDeviceId("device_phone_history_inbox_artifact"),
    );
    const item = first.harness.services.inbox.captureInferredForPairedDevice(
      owner,
      {
        request_id: "capture_agent_inbox_artifact",
        content: "CANARY-INBOX-ARTIFACT-周五前整理合成材料",
      },
    );
    const requestId = "request_history_inbox_artifact";
    const requests = createMobileAgentRequestService({
      deps: first.harness.deps,
      conversation: first.runtime.conversation,
    });

    requests.submit(owner, { request_id: requestId, input: INPUT_CANARY });
    await vi.waitFor(() =>
      expect(requests.get(owner, requestId).state).toBe("settled"),
    );
    first.harness.store.transaction((tx) => {
      tx.insertMobileAgentArtifact({
        request_id: requestId,
        artifact: {
          kind: "inbox_item",
          object_id: item.inbox_item_id,
          revision: item.revision,
        },
        created_at: first.harness.clock.now(),
      });
    });

    await first.runtime.conversation.close();
    first.harness.reopen();
    const recoveredFactory = new FakeLaneSessionFactory();
    const recoveredRuntime = createRuntimeServices(
      first.harness.deps,
      recoveredFactory,
    );
    runtimes.push(recoveredRuntime);
    const recovered = createMobileAgentRequestService({
      deps: first.harness.deps,
      conversation: recoveredRuntime.conversation,
    });

    expect(recovered.get(owner, requestId).artifacts).toEqual([
      {
        kind: "inbox_item",
        object_id: item.inbox_item_id,
        revision: item.revision,
        label: "待整理事项",
        href: `/mobile/inbox/${item.inbox_item_id}/page`,
        link_state: "current",
      },
    ]);

    first.harness.services.inbox.triageForDevice(owner, {
      inbox_item_id: item.inbox_item_id,
      expected_revision: item.revision,
    });
    const current = first.harness.store.read((tx) =>
      tx.findInboxItem(item.inbox_item_id),
    );
    if (current === undefined) throw new Error("missing inbox item");
    expect(recovered.get(owner, requestId).artifacts).toEqual([
      {
        kind: "inbox_item",
        object_id: item.inbox_item_id,
        revision: item.revision,
        label: "待整理事项",
        href: `/mobile/inbox/${item.inbox_item_id}/page`,
        link_state: "stale",
        current_revision: current.revision,
      },
    ]);
  });

  it("本次参考邮件跨重启保留，并在来源更新或移除后停止提供旧链接", async () => {
    const factory = new FakeLaneSessionFactory();
    factory.privatePrompt = (_input, session) => {
      session.commit("找到一封相关邮件。");
      session.finish(false);
    };
    const first = setup(factory);
    const owner = pairedDeviceActor(
      makeDeviceId("device_phone_history_email_source"),
    );
    const item = first.harness.services.inbox.captureExternal(TEST_ACTOR, {
      request_id: "capture_agent_email_source",
      account_id: "synthetic_read",
      source_kind: "email",
      source_id: "synthetic-email-source",
      content_revision: 1,
      content: [
        "[email]",
        "message_id: synthetic-email-source",
        "thread_id: (none)",
        "date: 2026-11-21T00:00:00.000Z",
        "from: sender@example.test",
        "subject: 合成邮件 <来源>",
        "attachments: 0",
        "html_only: false",
        "body_not_inlined: false",
        "---",
        "CANARY-EMAIL-SOURCE-BODY",
      ].join("\n"),
    });
    const requestId = "request_history_email_source";
    const emailSourceTool: LaneToolDefinition = {
      name: "synthetic_email_source",
      label: "Synthetic email source",
      description: "Records a synthetic email source for this test.",
      parameters: { type: "object", properties: {} },
      async execute(
        _id: string,
        _args: unknown,
        _signal?: AbortSignal,
      ) {
        return "ok";
      },
    };
    const requests = createMobileAgentRequestService({
      deps: first.harness.deps,
      conversation: first.runtime.conversation,
      privateToolProviders: [{
        toolsFor(_actor, context: PrivateLaneToolContext) {
          context.record_artifact?.({
            kind: "email_source",
            object_id: item.inbox_item_id,
            revision: item.revision,
          });
          return [emailSourceTool];
        },
      }],
    });

    requests.submit(owner, { request_id: requestId, input: INPUT_CANARY });
    await vi.waitFor(() =>
      expect(requests.get(owner, requestId).state).toBe("settled"),
    );

    await first.runtime.conversation.close();
    first.harness.reopen();
    const recoveredRuntime = createRuntimeServices(
      first.harness.deps,
      new FakeLaneSessionFactory(),
    );
    runtimes.push(recoveredRuntime);
    const recovered = createMobileAgentRequestService({
      deps: first.harness.deps,
      conversation: recoveredRuntime.conversation,
    });
    const emailPath = `/mobile/inbox/${item.inbox_item_id}/page`;
    expect(recovered.get(owner, requestId).artifacts).toEqual([{
      kind: "email_source",
      object_id: item.inbox_item_id,
      revision: item.revision,
      label: "合成邮件 <来源>",
      href: emailPath,
      link_state: "current",
    }]);

    first.harness.store.transaction((tx) => {
      const current = tx.findInboxItem(item.inbox_item_id);
      if (current === undefined) throw new Error("missing email source");
      tx.updateInboxItem(
        { ...current, revision: current.revision + 1 },
        current.revision,
      );
    });
    expect(recovered.get(owner, requestId).artifacts).toEqual([{
      kind: "email_source",
      object_id: item.inbox_item_id,
      revision: item.revision,
      label: "本地邮件",
      href: "",
      link_state: "stale",
      current_revision: item.revision + 1,
    }]);

    first.harness.store.transaction((tx) => {
      tx.deleteInboxItem(item.inbox_item_id);
    });
    expect(recovered.get(owner, requestId).artifacts).toEqual([{
      kind: "email_source",
      object_id: item.inbox_item_id,
      revision: item.revision,
      label: "本地邮件",
      href: "",
      link_state: "missing",
    }]);
  });

  it("本次事实候选跨重启保留，确认后显示已更新且不暴露值", async () => {
    const factory = new FakeLaneSessionFactory();
    factory.privatePrompt = (_input, session) => {
      session.commit("已记录为待确认记忆。");
      session.finish(false);
    };
    const first = setup(factory);
    const owner = pairedDeviceActor(
      makeDeviceId("device_phone_history_fact_artifact"),
    );
    const fact = first.harness.services.facts.proposeInferredForPairedDevice(
      owner,
      {
        fact_id: "fact_agent_mobile_history",
        kind: "preference",
        value: "CANARY-FACT-ARTIFACT-周五上午整理材料",
        source_id: "private_agent_history",
      },
    );
    const requestId = "request_history_fact_artifact";
    const requests = createMobileAgentRequestService({
      deps: first.harness.deps,
      conversation: first.runtime.conversation,
    });

    requests.submit(owner, { request_id: requestId, input: INPUT_CANARY });
    await vi.waitFor(() =>
      expect(requests.get(owner, requestId).state).toBe("settled"),
    );
    first.harness.store.transaction((tx) => {
      tx.insertMobileAgentArtifact({
        request_id: requestId,
        artifact: {
          kind: "fact",
          object_id: fact.fact_id,
          revision: fact.revision,
        },
        created_at: first.harness.clock.now(),
      });
    });

    await first.runtime.conversation.close();
    first.harness.reopen();
    const recoveredFactory = new FakeLaneSessionFactory();
    const recoveredRuntime = createRuntimeServices(
      first.harness.deps,
      recoveredFactory,
    );
    runtimes.push(recoveredRuntime);
    const recovered = createMobileAgentRequestService({
      deps: first.harness.deps,
      conversation: recoveredRuntime.conversation,
    });

    expect(recovered.get(owner, requestId).artifacts).toEqual([
      {
        kind: "fact",
        object_id: fact.fact_id,
        revision: fact.revision,
        label: "个人事实候选",
        href: `/mobile/facts/${fact.fact_id}/page`,
        link_state: "current",
      },
    ]);
    expect(JSON.stringify(recovered.get(owner, requestId))).not.toContain(
      "CANARY-FACT-ARTIFACT",
    );

    const confirmed = first.harness.services.facts.confirmForDevice(owner, {
      fact_id: fact.fact_id,
      expected_revision: fact.revision,
    });
    expect(confirmed.source_refs.at(-1)).toMatchObject({
      source_kind: "user_confirmed",
      source_trust: "user_explicit",
      source_id: `paired-device:${owner.device_id}`,
    });
    expect(recovered.get(owner, requestId).artifacts).toEqual([
      {
        kind: "fact",
        object_id: fact.fact_id,
        revision: fact.revision,
        label: "个人记忆",
        href: `/mobile/facts/${fact.fact_id}/page`,
        link_state: "stale",
        current_revision: confirmed.revision,
      },
    ]);
  });

  it("本次读取的提案跨重启保留，稍后或批准后不再打开旧批准页", async () => {
    const factory = new FakeLaneSessionFactory();
    factory.privatePrompt = (_input, session) => {
      session.commit("找到了两条当前提案。");
      session.finish(false);
    };
    const first = setup(factory);
    const owner = pairedDeviceActor(
      makeDeviceId("device_phone_history_proposal_artifact"),
    );
    const source = first.harness.services.inbox.capturePrivate(TEST_ACTOR, {
      request_id: "proposal_artifact_source",
      content: "合成提案来源",
    });
    const now = first.harness.clock.now();
    const firstPromptId = "suggestion_prompt_artifact_current";
    const secondPromptId = "suggestion_prompt_artifact_changed";
    const policy = new AutomationService(first.harness.deps).register(
      TEST_ACTOR,
      {
        template_id: "synthetic_watch",
        account_ids: [],
      },
    );
    first.harness.store.transaction((tx) => {
      for (const [promptId, suggestionId, revision] of [
        [firstPromptId, "suggestion_artifact_current", 1],
        [secondPromptId, "suggestion_artifact_changed", 1],
      ] as const) {
        const suggestion = {
          suggestion_id: makeSuggestionId(suggestionId),
          revision,
          policy_id: policy.policy_id,
          kind: "inbox_review" as const,
          subject_kind: "inbox_item" as const,
          subject_id: source.inbox_item_id,
          subject_revision: source.revision,
          dedupe_key: `${suggestionId}:${revision}`,
          status: "proposed" as const,
          proposed_at: now,
          updated_at: now,
        };
        tx.insertSuggestion(suggestion);
        tx.insertSuggestionPrompt({
          prompt_id: promptId,
          suggestion_id: suggestion.suggestion_id,
          suggestion_revision: suggestion.revision,
          kind: "inbox_review",
          time_bucket: "attention",
          ordinal: 1,
          title: `CANARY-PROPOSAL-${promptId}`,
          overview: "合成提案概览",
          facts: ["合成事实"],
          action_steps: ["合成准备步骤"],
          prompt: "CANARY-PROPOSAL-INTERNAL-REQUEST",
          request_id: `request_${promptId}`,
          status: "proposed",
          created_at: now,
        });
      }
    });
    const requestId = "request_history_proposal_artifact";
    const requests = createMobileAgentRequestService({
      deps: first.harness.deps,
      conversation: first.runtime.conversation,
    });

    requests.submit(owner, { request_id: requestId, input: INPUT_CANARY });
    await vi.waitFor(() =>
      expect(requests.get(owner, requestId).state).toBe("settled"),
    );
    first.harness.store.transaction((tx) => {
      tx.insertMobileAgentArtifact({
        request_id: requestId,
        artifact: {
          kind: "proposal",
          object_id: firstPromptId,
          revision: 1,
        },
        created_at: now,
      });
      tx.insertMobileAgentArtifact({
        request_id: requestId,
        artifact: {
          kind: "proposal",
          object_id: secondPromptId,
          revision: 1,
        },
        created_at: now,
      });
    });

    await first.runtime.conversation.close();
    first.harness.reopen();
    const recoveredRuntime = createRuntimeServices(
      first.harness.deps,
      new FakeLaneSessionFactory(),
    );
    runtimes.push(recoveredRuntime);
    const recovered = createMobileAgentRequestService({
      deps: first.harness.deps,
      conversation: recoveredRuntime.conversation,
    });

    const artifacts = recovered.get(owner, requestId).artifacts;
    expect(artifacts).toHaveLength(2);
    expect(artifacts).toEqual(expect.arrayContaining([
      {
        kind: "proposal",
        object_id: firstPromptId,
        revision: 1,
        label: `提案：CANARY-PROPOSAL-${firstPromptId}`,
        href: `/mobile/agent/page?prompt_id=${firstPromptId}`,
        link_state: "current",
      },
      {
        kind: "proposal",
        object_id: secondPromptId,
        revision: 1,
        label: `提案：CANARY-PROPOSAL-${secondPromptId}`,
        href: `/mobile/agent/page?prompt_id=${secondPromptId}`,
        link_state: "current",
      },
    ]));
    expect(JSON.stringify(recovered.get(owner, requestId))).not.toContain(
      "CANARY-PROPOSAL-INTERNAL-REQUEST",
    );

    first.harness.store.transaction((tx) => {
      tx.markSuggestionPromptApproved(firstPromptId, now);
      tx.setSuggestionPromptDisposition(secondPromptId, {
        snoozed_until: "2099-11-22T01:00:00.000Z",
      });
    });
    expect(recovered.get(owner, requestId).artifacts).toEqual(expect.arrayContaining([
      expect.objectContaining({
        object_id: firstPromptId,
        href: "",
        link_state: "stale",
      }),
      expect.objectContaining({
        object_id: secondPromptId,
        href: "",
        link_state: "stale",
      }),
    ]));
  });

  it("本次事务候选跨重启保留并直达可确认的原详情", async () => {
    const factory = new FakeLaneSessionFactory();
    factory.privatePrompt = (_input, session) => {
      session.commit("已整理为待确认事务。");
      session.finish(false);
    };
    const first = setup(factory);
    const owner = pairedDeviceActor(
      makeDeviceId("device_phone_history_commitment_artifact"),
    );
    const commitment =
      first.harness.services.inbox.proposeInferredCommitmentForPairedDevice(
        owner,
        {
          request_id: "agent_commitment_mobile_history",
          source_id: "private_agent_commitment_history",
          title: "CANARY-COMMITMENT-ARTIFACT-周五提交合成报告",
          kind: "coursework",
          due_at: "2026-11-27T10:00:00.000Z",
          due_timezone: "Asia/Shanghai",
          next_action_text: "CANARY-COMMITMENT-ARTIFACT-打开提纲",
        },
      );
    const requestId = "request_history_commitment_artifact";
    const requests = createMobileAgentRequestService({
      deps: first.harness.deps,
      conversation: first.runtime.conversation,
    });

    requests.submit(owner, { request_id: requestId, input: INPUT_CANARY });
    await vi.waitFor(() =>
      expect(requests.get(owner, requestId).state).toBe("settled"),
    );
    first.harness.store.transaction((tx) => {
      tx.insertMobileAgentArtifact({
        request_id: requestId,
        artifact: {
          kind: "commitment",
          object_id: commitment.commitment_id,
          revision: commitment.revision,
        },
        created_at: first.harness.clock.now(),
      });
    });

    await first.runtime.conversation.close();
    first.harness.reopen();
    const recoveredFactory = new FakeLaneSessionFactory();
    const recoveredRuntime = createRuntimeServices(
      first.harness.deps,
      recoveredFactory,
    );
    runtimes.push(recoveredRuntime);
    const recovered = createMobileAgentRequestService({
      deps: first.harness.deps,
      conversation: recoveredRuntime.conversation,
    });
    const inboxItemId = commitment.linked_inbox_item_ids[0];
    if (inboxItemId === undefined) throw new Error("missing inbox item");

    expect(recovered.get(owner, requestId).artifacts).toEqual([
      {
        kind: "commitment",
        object_id: commitment.commitment_id,
        revision: commitment.revision,
        label: "事务候选：CANARY-COMMITMENT-ARTIFACT-周五提交合成报告",
        href: `/mobile/inbox/${inboxItemId}/page`,
        link_state: "current",
      },
    ]);
    expect(JSON.stringify(recovered.get(owner, requestId))).not.toContain(
      "CANARY-COMMITMENT-ARTIFACT-打开提纲",
    );

    const confirmed = first.harness.services.commitments.confirmForDevice(
      owner,
      {
        inbox_item_id: inboxItemId,
        commitment_id: commitment.commitment_id,
        expected_revision: commitment.revision,
      },
    );
    expect(recovered.get(owner, requestId).artifacts).toEqual([
      {
        kind: "commitment",
        object_id: commitment.commitment_id,
        revision: commitment.revision,
        label: "事务候选：CANARY-COMMITMENT-ARTIFACT-周五提交合成报告",
        href: `/mobile/inbox/${inboxItemId}/page`,
        link_state: "stale",
        current_revision: confirmed.revision,
      },
    ]);
  });

  it("本次邮件动作预览跨重启保留，批准后显示已更新且不回传口令", async () => {
    const factory = new FakeLaneSessionFactory();
    factory.privatePrompt = (_input, session) => {
      session.commit("已准备邮件发送预览，尚未批准或发送。");
      session.finish(false);
    };
    const first = setup(factory);
    const owner = pairedDeviceActor(
      makeDeviceId("device_phone_history_email_action_artifact"),
    );
    first.harness.actionCenter.accounts.connectSynthetic(TEST_ACTOR, {
      account_id: "synthetic_history_action_mail",
      subject: "history-action@example.test",
      connector_id: "fake-email",
    });
    const draft = first.harness.actionCenter.drafts.prepare(TEST_ACTOR, {
      account_id: "synthetic_history_action_mail",
      to: ["recipient@example.test"],
      subject: "CANARY-HISTORY-ACTION-SUBJECT",
      body: "CANARY-HISTORY-ACTION-BODY",
      visibility: "private",
      attachments: [],
    });
    const prepared = first.harness.actionCenter.actions.prepareFromDraft(
      TEST_ACTOR,
      {
        draft_id: draft.draft.draft_id,
        expected_revision: draft.draft.revision,
        expires_in_ms: 600_000,
      },
    );
    const requestId = "request_history_email_action_artifact";
    const requests = createMobileAgentRequestService({
      deps: first.harness.deps,
      conversation: first.runtime.conversation,
    });

    requests.submit(owner, { request_id: requestId, input: INPUT_CANARY });
    await vi.waitFor(() =>
      expect(requests.get(owner, requestId).state).toBe("settled"),
    );
    first.harness.store.transaction((tx) => {
      tx.insertMobileAgentArtifact({
        request_id: requestId,
        artifact: {
          kind: "action_preview",
          ledger: "email_action",
          object_id: prepared.view.plan.plan_id,
          revision: prepared.view.plan.revision,
        },
        created_at: first.harness.clock.now(),
      });
    });

    await first.runtime.conversation.close();
    first.harness.reopen();
    const recoveredFactory = new FakeLaneSessionFactory();
    const recoveredRuntime = createRuntimeServices(
      first.harness.deps,
      recoveredFactory,
    );
    runtimes.push(recoveredRuntime);
    const recovered = createMobileAgentRequestService({
      deps: first.harness.deps,
      conversation: recoveredRuntime.conversation,
    });

    expect(recovered.get(owner, requestId).artifacts).toEqual([
      {
        kind: "action_preview",
        ledger: "email_action",
        object_id: prepared.view.plan.plan_id,
        revision: prepared.view.plan.revision,
        label: "邮件行动：CANARY-HISTORY-ACTION-SUBJECT",
        href: `/mobile/plans/${prepared.view.plan.plan_id}/page`,
        link_state: "current",
      },
    ]);
    expect(JSON.stringify(recovered.get(owner, requestId))).not.toContain(
      prepared.approval_nonce,
    );

    const approval = first.harness.actionCenter.actions.approve(TEST_ACTOR, {
      plan_id: prepared.view.plan.plan_id,
      expected_revision: prepared.view.plan.revision,
      nonce: prepared.approval_nonce,
    });
    const approvedPlan = first.harness.store.read((tx) =>
      tx.findActionPlan(approval.plan_id)
    );
    if (approvedPlan === undefined) throw new Error("missing approved plan");
    expect(recovered.get(owner, requestId).artifacts).toEqual([
      {
        kind: "action_preview",
        ledger: "email_action",
        object_id: prepared.view.plan.plan_id,
        revision: prepared.view.plan.revision,
        label: "邮件行动：CANARY-HISTORY-ACTION-SUBJECT",
        href: `/mobile/plans/${prepared.view.plan.plan_id}/page`,
        link_state: "stale",
        current_revision: approvedPlan.revision,
      },
    ]);
    expect(first.harness.connector.sendCount).toBe(0);
    expect(first.harness.connector.queryCount).toBe(0);

    const retryId = "request_history_email_action_retry";
    recovered.submit(owner, {
      request_id: retryId,
      branch_from_request_id: requestId,
      input: "只修改说明文字，不重放已经批准的动作。",
    });
    await vi.waitFor(() =>
      expect(recovered.get(owner, retryId).state).toBe("settled"),
    );
    expect(recoveredFactory.lastPrivate.inputs).toEqual([
      "只修改说明文字，不重放已经批准的动作。",
    ]);
    expect(recoveredFactory.privateBranchFromEntryIds.at(-1)).toBeNull();
    expect(first.harness.connector.sendCount).toBe(0);
    expect(first.harness.connector.queryCount).toBe(0);
  });

  it("本次邮件动作预览被取消后显示已更新，删除后显示不存在", async () => {
    const first = setup();
    const owner = pairedDeviceActor(
      makeDeviceId("device_phone_history_email_action_missing"),
    );
    first.harness.actionCenter.accounts.connectSynthetic(TEST_ACTOR, {
      account_id: "synthetic_history_action_missing_mail",
      subject: "history-action-missing@example.test",
      connector_id: "fake-email",
    });
    const draft = first.harness.actionCenter.drafts.prepare(TEST_ACTOR, {
      account_id: "synthetic_history_action_missing_mail",
      to: ["recipient@example.test"],
      subject: "CANARY-HISTORY-ACTION-MISSING",
      body: "CANARY-HISTORY-ACTION-MISSING-BODY",
      visibility: "private",
      attachments: [],
    });
    const prepared = first.harness.actionCenter.actions.prepareFromDraft(
      TEST_ACTOR,
      {
        draft_id: draft.draft.draft_id,
        expected_revision: draft.draft.revision,
        expires_in_ms: 600_000,
      },
    );
    const requestId = "request_history_email_action_missing";
    const requests = createMobileAgentRequestService({
      deps: first.harness.deps,
      conversation: first.runtime.conversation,
    });
    requests.submit(owner, { request_id: requestId, input: INPUT_CANARY });
    await vi.waitFor(() =>
      expect(requests.get(owner, requestId).state).toBe("settled"),
    );
    first.harness.store.transaction((tx) => {
      tx.insertMobileAgentArtifact({
        request_id: requestId,
        artifact: {
          kind: "action_preview",
          ledger: "email_action",
          object_id: prepared.view.plan.plan_id,
          revision: prepared.view.plan.revision,
        },
        created_at: first.harness.clock.now(),
      });
    });

    const cancelled = first.harness.actionCenter.actions.cancel(TEST_ACTOR, {
      plan_id: prepared.view.plan.plan_id,
      expected_revision: prepared.view.plan.revision,
    });
    expect(requests.get(owner, requestId).artifacts).toEqual([
      {
        kind: "action_preview",
        ledger: "email_action",
        object_id: prepared.view.plan.plan_id,
        revision: prepared.view.plan.revision,
        label: "邮件行动：CANARY-HISTORY-ACTION-MISSING",
        href: `/mobile/plans/${prepared.view.plan.plan_id}/page`,
        link_state: "stale",
        current_revision: cancelled.revision,
      },
    ]);

    const db = new DatabaseSync(
      join(first.harness.root, "private-domain.sqlite"),
    );
    db.prepare("DELETE FROM action_plans WHERE plan_id = ?").run(
      prepared.view.plan.plan_id,
    );
    db.close();
    expect(requests.get(owner, requestId).artifacts).toEqual([
      {
        kind: "action_preview",
        ledger: "email_action",
        object_id: prepared.view.plan.plan_id,
        revision: prepared.view.plan.revision,
        label: "行动预览",
        href: `/mobile/plans/${prepared.view.plan.plan_id}/page`,
        link_state: "missing",
      },
    ]);
    expect(first.harness.connector.sendCount).toBe(0);
    expect(first.harness.connector.queryCount).toBe(0);
  });

  it("已完成请求可用有界前文继续追问并跨重启保留关联", async () => {
    const factory = new FakeLaneSessionFactory();
    factory.privatePrompt = (input, session) => {
      session.commit(
        input.includes("CHILD-QUESTION")
          ? "CHILD-ANSWER"
          : input.includes("GRANDCHILD-QUESTION")
            ? "GRANDCHILD-ANSWER"
            : "PARENT-ANSWER",
      );
      session.finish(false);
    };
    const first = setup(factory);
    const owner = pairedDeviceActor(
      makeDeviceId("device_phone_history_continuation_owner"),
    );
    const other = pairedDeviceActor(
      makeDeviceId("device_phone_history_continuation_other"),
    );
    const parentId = "request_history_continuation_parent";
    const childId = "request_history_continuation_child";
    const parentAttachment = "PARENT-ATTACHMENT-CANARY";
    const requests = createMobileAgentRequestService({
      deps: first.harness.deps,
      conversation: first.runtime.conversation,
    });

    requests.submit(owner, {
      request_id: parentId,
      input: "PARENT-QUESTION",
      files: [{ name: "source.txt", mime_type: "text/plain", data: Buffer.from(parentAttachment).toString("base64") }],
    });
    await vi.waitFor(() =>
      expect(requests.get(owner, parentId).state).toBe("settled"),
    );
    expect(requests.continuation(owner, parentId).request_id).toBe(parentId);
    expect(() =>
      requests.submit(other, {
        request_id: "request_history_continuation_foreign",
        parent_request_id: parentId,
        input: "不应执行",
      }),
    ).toThrowError(expect.objectContaining({ code: "actor_mismatch" }));

    requests.submit(owner, {
      request_id: childId,
      parent_request_id: parentId,
      input: "CHILD-QUESTION",
    });
    await vi.waitFor(() =>
      expect(requests.get(owner, childId).state).toBe("settled"),
    );
    expect(requests.get(owner, childId).parent_request_id).toBe(parentId);
    expect(factory.privateSessions[1]?.inputs[0]).toBe("CHILD-QUESTION");
    expect(factory.privateNativeFileTools).toEqual([true, true]);
    expect(factory.privateCheckpoints[1]?.entries_json).toContain(
      "PARENT-QUESTION",
    );
    expect(factory.privateCheckpoints[1]?.entries_json).toContain(
      "PARENT-ANSWER",
    );
    expect(factory.privateSessions[1]?.inputs[0]).not.toContain(parentId);
    expect(factory.privateSessions[1]?.inputs[0]).not.toContain(parentAttachment);
    expect(requests.thread(owner, childId)).toMatchObject({
      current_request_id: childId,
      turns: [
        {
          request_id: parentId,
          input: "PARENT-QUESTION",
          state: "settled",
          response: "PARENT-ANSWER",
        },
        {
          request_id: childId,
          input: "CHILD-QUESTION",
          state: "settled",
          response: "CHILD-ANSWER",
        },
      ],
    });
    expect(() => requests.thread(other, childId)).toThrowError(
      expect.objectContaining({ code: "actor_mismatch" }),
    );

    await first.runtime.conversation.close();
    first.harness.reopen();
    const recoveredFactory = new FakeLaneSessionFactory();
    let restoredAttachment: unknown;
    recoveredFactory.privatePrompt = async (input, session) => {
      const use = session.tools.find((tool) => tool.name === "use_previous_attachment");
      if (use === undefined) throw new Error("missing previous attachment tool after restart");
      restoredAttachment = JSON.parse(await use.execute("read-restored-parent-file", {
        turn: 2, source: "file", index: 1, operation: "read",
      }));
      session.commit(
        input.includes("GRANDCHILD-QUESTION")
          ? "GRANDCHILD-ANSWER"
          : "UNEXPECTED-ANSWER",
      );
      session.finish(false);
    };
    const recoveredRuntime = createRuntimeServices(
      first.harness.deps,
      recoveredFactory,
    );
    runtimes.push(recoveredRuntime);
    const recovered = createMobileAgentRequestService({
      deps: first.harness.deps,
      conversation: recoveredRuntime.conversation,
    });
    expect(recovered.get(owner, childId)).toMatchObject({
      request_id: childId,
      parent_request_id: parentId,
      input: "CHILD-QUESTION",
      state: "settled",
      response: "CHILD-ANSWER",
    });

    const grandchildId = "request_history_continuation_grandchild";
    recovered.submit(owner, {
      request_id: grandchildId,
      parent_request_id: childId,
      input: "GRANDCHILD-QUESTION",
    });
    await vi.waitFor(() =>
      expect(recovered.get(owner, grandchildId).state).toBe("settled"),
    );
    const continuedPrompt = recoveredFactory.lastPrivate.inputs[0] ?? "";
    expect(continuedPrompt).toBe("GRANDCHILD-QUESTION");
    expect(
      recoveredFactory.privateCheckpoints[0]?.entries_json,
    ).toContain("CHILD-QUESTION");
    expect(continuedPrompt).not.toContain(parentId);
    expect(continuedPrompt).not.toContain(childId);
    expect(continuedPrompt).not.toContain(parentAttachment);
    expect(restoredAttachment).toMatchObject({ status: "ok", name: "source.txt", content: parentAttachment });
  });

  it("重启后续问可使用同一任务的群附件，换版后须重新查阅", async () => {
    const factory = new FakeLaneSessionFactory();
    const { harness, runtime } = setup(factory);
    const workbench = harness.workbench.workbench;
    workbench.openSession(TEST_ACTOR, { code: TEST_UNLOCK_CODE });
    const pairing = workbench.beginDevicePairing(TEST_ACTOR, { label: "群附件续问手机" });
    const { device_id: deviceId } = workbench.completeDevicePairing(TEST_ACTOR, {
      pairing_id: pairing.pairing_id, code: pairing.pairing_code, node_id: "synthetic-group-continuation",
    });
    const owner = pairedDeviceActor(deviceId);
    const parentId = "request_group_attachment_parent";
    const attachment = { group_id: "oc_project", message_id: "om_report", resource_index: 0 };
    const sentAt = "2026-11-13T12:00:00.000Z";
    const reader = new FakeConversationReader({
      conversations: [{ conversation_id: attachment.group_id, title: "项目群", kind: "group", updated_at: sentAt }],
      messages: [{ conversation_id: attachment.group_id, message_id: attachment.message_id, sent_at: sentAt,
        sender_label: "合成联系人", content: "本周报告", resources: [{
          kind: "file", name: "报告.txt", mime_type: "text/plain", data: Buffer.from("原版内容"),
        }] }],
    });
    let version = "a".repeat(64);
    let fileContent = "原版内容";
    const readConversation = reader.readConversation.bind(reader);
    vi.spyOn(reader, "readConversation").mockImplementation(async (input) => {
      const page = await readConversation(input);
      return { ...page, messages: page.messages.map((message) => ({ ...message, resource_version: version })) };
    });
    const readMessage = reader.readMessage.bind(reader);
    const messageReads = vi.spyOn(reader, "readMessage").mockImplementation(async (input) => ({
      ...await readMessage(input), resource_version: version,
    }));
    const downloads = vi.spyOn(reader, "readMessageResource").mockImplementation(async () => ({
      kind: "file", name: "报告.txt", mime_type: "text/plain", body: new Response(fileContent).body!,
    }));
    const createRequests = (activeRuntime: AgentRuntimeServices) => createMobileAgentRequestService({
      deps: harness.deps, conversation: activeRuntime.conversation,
      privateToolProviders: [new ConversationSearchService(harness.deps, reader, {
        conversations: new ConversationReadService(harness.deps, reader, harness.services.inbox),
      })],
    });
    const searchName = "search_feishu_group_messages";
    const attachmentName = "read_feishu_group_attachment";
    const query = { query: "本周报告" };
    factory.privatePrompt = async (_input, session) => {
      await session.tools.find(({ name }) => name === searchName)!.execute("search", query);
      session.commit("找到原群报告");
      session.finish(false);
    };
    const first = createRequests(runtime);
    first.submit(owner, { request_id: parentId, input: "找项目群的本周报告" });
    await vi.waitFor(() => expect(first.get(owner, parentId).state).toBe("settled"));
    expect(downloads).not.toHaveBeenCalled();

    await runtime.conversation.close();
    harness.reopen();
    const resumedFactory = new FakeLaneSessionFactory();
    const resumedRuntime = createRuntimeServices(harness.deps, resumedFactory);
    runtimes.push(resumedRuntime);
    const resumed = createRequests(resumedRuntime);
    const run = async (id: string, follow: boolean, prompt: NonNullable<typeof resumedFactory.privatePrompt>) => {
      resumedFactory.privatePrompt = async (input, session) => {
        await prompt(input, session);
        session.commit("已检查附件");
        session.finish(false);
      };
      resumed.submit(owner, { request_id: id, input: "读取报告附件", ...(follow ? { parent_request_id: parentId } : {}) });
      await vi.waitFor(() => expect(resumed.get(owner, id).state).toBe("settled"));
    };
    const readAttachment = (tools: readonly LaneToolDefinition[]) => tools.find(({ name }) => name === attachmentName)!;

    const childId = "request_group_attachment_child";
    await run(childId, true, async (_input, { tools }) => {
      expect(await readAttachment(tools).execute("reuse", attachment)).toContain(fileContent);
    });
    expect(reader.reads).toHaveLength(1);
    expect(resumedFactory.privateCheckpoints[0]?.entries_json).toContain("找到原群报告");
    expect(downloads).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ expected_resource_version: version }));
    expect(resumed.getGroupMessageSource(owner, childId, 1)).toEqual(resumed.getGroupMessageSource(owner, parentId, 1));
    expect(JSON.stringify(resumed.get(owner, childId))).not.toContain(version);

    await run("request_group_attachment_unrelated", false, async (_input, { tools }) => {
      await expect(readAttachment(tools).execute("unrelated", attachment)).rejects.toMatchObject({ code: "precondition_failed" });
    });
    expect(messageReads).toHaveBeenCalledTimes(1);
    version = "b".repeat(64);
    fileContent = "同名新版内容";
    const refreshedId = "request_group_attachment_refreshed";
    await run(refreshedId, true, async (_input, { tools }) => {
      await expect(readAttachment(tools).execute("old-version", attachment)).rejects.toMatchObject({ code: "object_version_conflict" });
      expect(downloads).toHaveBeenCalledTimes(1);
      await tools.find(({ name }) => name === searchName)!.execute("refresh", query);
      expect(await readAttachment(tools).execute("new-version", attachment)).toContain(fileContent);
    });
    expect(reader.reads).toHaveLength(2);
    expect(downloads).toHaveBeenCalledTimes(2);
    expect(resumed.getGroupMessageSource(owner, refreshedId, 1).resource_version).toBe(version);
    resumed.forget(owner, { request_id: parentId });
    expect(() => resumed.getGroupMessageSource(owner, refreshedId, 1)).toThrow(expect.objectContaining({ code: "precondition_failed" }));
  });

  it("独立任务使用不同 WorkItem，续问只加载所属任务快照", async () => {
    const factory = new FakeLaneSessionFactory();
    factory.privatePrompt = (input, session) => {
      session.commit(`ANSWER:${input}`);
      session.finish(false);
    };
    const first = setup(factory);
    const owner = pairedDeviceActor(
      makeDeviceId("device_phone_history_work_item_isolation"),
    );
    const requests = createMobileAgentRequestService({
      deps: first.harness.deps,
      conversation: first.runtime.conversation,
    });

    requests.submit(owner, {
      request_id: "request_work_item_alpha",
      input: "ALPHA-QUESTION",
    });
    await vi.waitFor(() =>
      expect(requests.get(owner, "request_work_item_alpha").state).toBe("settled"),
    );
    requests.submit(owner, {
      request_id: "request_work_item_beta",
      input: "BETA-QUESTION",
    });
    await vi.waitFor(() =>
      expect(requests.get(owner, "request_work_item_beta").state).toBe("settled"),
    );

    const workItems = first.harness.store.read((tx) => ({
      alpha: tx.findMobileAgentRequest("request_work_item_alpha")?.work_item_id,
      beta: tx.findMobileAgentRequest("request_work_item_beta")?.work_item_id,
    }));
    expect(workItems.alpha).toBeDefined();
    expect(workItems.beta).toBeDefined();
    expect(workItems.alpha).not.toBe(workItems.beta);

    requests.submit(owner, {
      request_id: "request_work_item_alpha_child",
      parent_request_id: "request_work_item_alpha",
      input: "ALPHA-FOLLOW-UP",
    });
    await vi.waitFor(() =>
      expect(
        requests.get(owner, "request_work_item_alpha_child").state,
      ).toBe("settled"),
    );
    expect(factory.privateSessions[2]?.inputs[0]).toBe("ALPHA-FOLLOW-UP");
    expect(factory.privateCheckpoints[2]?.entries_json).toContain(
      "ALPHA-QUESTION",
    );
    expect(factory.privateCheckpoints[2]?.entries_json).not.toContain(
      "BETA-QUESTION",
    );
    expect(
      first.harness.store.read((tx) =>
        tx.findMobileAgentRequest("request_work_item_alpha_child"),
      )?.work_item_id,
    ).toBe(workItems.alpha);
    const db = new DatabaseSync(
      join(first.harness.root, "private-domain.sqlite"),
      { readOnly: true },
    );
    expect(
      db.prepare(
        `SELECT COUNT(*) AS count FROM objects
         WHERE object_kind = 'mobile_agent_session_checkpoint'`,
      ).get(),
    ).toEqual({ count: 2 });
    db.close();
  });

  it("只从所选已完成轮次的 Pi 用户入口建立新分支并显式重新发送", async () => {
    const factory = new FakeLaneSessionFactory();
    factory.privatePrompt = (input, session) => {
      session.commit(`ANSWER:${input}`);
      session.finish(false);
    };
    const { harness, runtime } = setup(factory);
    const owner = pairedDeviceActor(
      makeDeviceId("device_phone_history_branch_retry"),
    );
    const requests = createMobileAgentRequestService({
      deps: harness.deps,
      conversation: runtime.conversation,
    });

    requests.submit(owner, {
      request_id: "request_branch_source",
      input: "BRANCH-SOURCE",
    });
    await vi.waitFor(() =>
      expect(harness.store.read((tx) =>
        tx.findMobileAgentRequest("request_branch_source")?.pi_user_entry_id,
      )).toBe("user_entry_1"),
    );
    requests.submit(owner, {
      request_id: "request_branch_later",
      parent_request_id: "request_branch_source",
      input: "LATER-TURN",
    });
    await vi.waitFor(() =>
      expect(requests.get(owner, "request_branch_later").state).toBe("settled"),
    );

    expect(requests.get(owner, "request_branch_source")).toMatchObject({
      can_retry_from_turn: true,
    });
    expect(requests.get(owner, "request_branch_source")).not.toHaveProperty(
      "parent_request_id",
    );
    requests.submit(owner, {
      request_id: "request_branch_retry",
      branch_from_request_id: "request_branch_source",
      input: "BRANCH-EDITED-TEXT",
    });
    await vi.waitFor(() =>
      expect(requests.get(owner, "request_branch_retry").state).toBe("settled"),
    );

    const records = harness.store.read((tx) => ({
      source: tx.findMobileAgentRequest("request_branch_source"),
      later: tx.findMobileAgentRequest("request_branch_later"),
      retry: tx.findMobileAgentRequest("request_branch_retry"),
    }));
    expect(records.retry).toMatchObject({
      parent_request_id: "request_branch_source",
      branch_from_request_id: "request_branch_source",
      work_item_id: records.source?.work_item_id,
      pi_user_entry_id: "user_entry_1",
    });
    expect(records.later?.work_item_id).toBe(records.source?.work_item_id);
    expect(factory.privateSessions.at(-1)?.inputs).toEqual(["BRANCH-EDITED-TEXT"]);
    expect(factory.privateCheckpoints.at(-1)?.session_id).toBe(
      factory.privateCheckpoints.at(-2)?.session_id,
    );
    expect(factory.privateBranchFromEntryIds.at(-1)).toBeNull();
  });

  it("同一 WorkItem 的运行中请求阻止第二个续问", async () => {
    const factory = new FakeLaneSessionFactory();
    factory.privatePrompt = (_input, session) => {
      session.commit("PARENT-DONE");
      session.finish(false);
    };
    const first = setup(factory);
    const owner = pairedDeviceActor(
      makeDeviceId("device_phone_history_work_item_busy"),
    );
    const requests = createMobileAgentRequestService({
      deps: first.harness.deps,
      conversation: first.runtime.conversation,
    });
    requests.submit(owner, {
      request_id: "request_work_item_busy_parent",
      input: "PARENT",
    });
    await vi.waitFor(() =>
      expect(requests.get(owner, "request_work_item_busy_parent").state).toBe(
        "settled",
      ),
    );

    let release: (() => void) | undefined;
    factory.privatePrompt = (_input, session) =>
      new Promise<void>((resolve) => {
        release = () => {
          session.commit("CHILD-DONE");
          session.finish(false);
          resolve();
        };
      });
    requests.submit(owner, {
      request_id: "request_work_item_busy_child_one",
      parent_request_id: "request_work_item_busy_parent",
      input: "CHILD-ONE",
    });
    await vi.waitFor(() => expect(release).toBeTypeOf("function"));
    expect(() =>
      requests.submit(owner, {
        request_id: "request_work_item_busy_child_two",
        parent_request_id: "request_work_item_busy_parent",
        input: "CHILD-TWO",
      }),
    ).toThrowError(expect.objectContaining({ code: "run_already_active" }));
    release?.();
    await vi.waitFor(() =>
      expect(
        requests.get(owner, "request_work_item_busy_child_one").state,
      ).toBe("settled"),
    );
  });

  it("WorkItem 固定工作区，切换工作区只能创建新任务", async () => {
    const factory = new FakeLaneSessionFactory();
    factory.privatePrompt = (input, session) => {
      session.commit(`ANSWER:${input}`);
      session.finish(false);
    };
    const first = setup(factory);
    const owner = pairedDeviceActor(
      makeDeviceId("device_phone_history_workspace_affinity"),
    );
    const workspaceA = createMobileAgentRequestService({
      deps: first.harness.deps,
      conversation: first.runtime.conversation,
      workspace_id: "workspace_a",
    });
    workspaceA.submit(owner, {
      request_id: "request_workspace_a_parent",
      input: "WORKSPACE-A",
    });
    await vi.waitFor(() =>
      expect(workspaceA.get(owner, "request_workspace_a_parent").state).toBe(
        "settled",
      ),
    );
    const parentWorkItemId = first.harness.store.read((tx) =>
      tx.findMobileAgentRequest("request_workspace_a_parent")?.work_item_id,
    );
    expect(first.harness.store.read((tx) =>
      parentWorkItemId === undefined
        ? undefined
        : tx.findMobileAgentWorkItem(parentWorkItemId),
    )).toMatchObject({ workspace_id: "workspace_a" });

    const workspaceB = createMobileAgentRequestService({
      deps: first.harness.deps,
      conversation: first.runtime.conversation,
      workspace_id: "workspace_b",
    });
    expect(() => workspaceB.submit(owner, {
      request_id: "request_workspace_b_wrong_continuation",
      parent_request_id: "request_workspace_a_parent",
      input: "CONTINUE-IN-A",
    })).toThrowError(expect.objectContaining({ code: "precondition_failed" }));
    expect(first.harness.store.read((tx) =>
      tx.findMobileAgentRequest("request_workspace_b_wrong_continuation"),
    )).toBeUndefined();

    workspaceB.submit(owner, {
      request_id: "request_workspace_b_new",
      input: "NEW-TASK-IN-B",
    });
    await vi.waitFor(() =>
      expect(workspaceB.get(owner, "request_workspace_b_new").state).toBe(
        "settled",
      ),
    );
    const newWorkItemId = first.harness.store.read((tx) =>
      tx.findMobileAgentRequest("request_workspace_b_new")?.work_item_id,
    );
    expect(newWorkItemId).not.toBe(parentWorkItemId);
    expect(first.harness.store.read((tx) =>
      newWorkItemId === undefined
        ? undefined
        : tx.findMobileAgentWorkItem(newWorkItemId),
    )).toMatchObject({ workspace_id: "workspace_b" });
  });

  it("失败的续问不覆盖最近一次已结算的 Pi 快照", async () => {
    const factory = new FakeLaneSessionFactory();
    factory.privatePrompt = (input, session) => {
      if (input === "FAILED-FOLLOW-UP") {
        throw new Error("synthetic local failure");
      }
      session.commit(`ANSWER:${input}`);
      session.finish(false);
    };
    const first = setup(factory);
    const owner = pairedDeviceActor(
      makeDeviceId("device_phone_history_failed_checkpoint"),
    );
    const requests = createMobileAgentRequestService({
      deps: first.harness.deps,
      conversation: first.runtime.conversation,
    });
    requests.submit(owner, {
      request_id: "request_checkpoint_parent",
      input: "STABLE-QUESTION",
    });
    await vi.waitFor(() =>
      expect(requests.get(owner, "request_checkpoint_parent").state).toBe(
        "settled",
      ),
    );
    const original = first.harness.store.read((tx) => {
      const parent = tx.findMobileAgentRequest("request_checkpoint_parent");
      if (parent?.work_item_id === undefined) return undefined;
      return tx.findMobileAgentSessionCheckpoint(parent.work_item_id);
    });
    expect(original).toBeDefined();

    requests.submit(owner, {
      request_id: "request_checkpoint_failed_child",
      parent_request_id: "request_checkpoint_parent",
      input: "FAILED-FOLLOW-UP",
    });
    await vi.waitFor(() =>
      expect(
        requests.get(owner, "request_checkpoint_failed_child").state,
      ).toBe("needs_review"),
    );
    expect(
      first.harness.store.read((tx) => {
        const parent = tx.findMobileAgentRequest("request_checkpoint_parent");
        return parent?.work_item_id === undefined
          ? undefined
          : tx.findMobileAgentSessionCheckpoint(parent.work_item_id);
      }),
    ).toEqual(original);

    requests.submit(owner, {
      request_id: "request_checkpoint_recovered_child",
      parent_request_id: "request_checkpoint_parent",
      input: "RECOVERED-FOLLOW-UP",
    });
    await vi.waitFor(() =>
      expect(
        requests.get(owner, "request_checkpoint_recovered_child").state,
      ).toBe("settled"),
    );
    expect(factory.privateCheckpoints[2]?.session_id).toBe(
      original?.session_id,
    );
    expect(factory.privateCheckpoints[2]?.entries_json).toContain(
      "STABLE-QUESTION",
    );
    expect(factory.privateCheckpoints[2]?.entries_json).not.toContain(
      "FAILED-FOLLOW-UP",
    );
  });

  it("旧请求首次续问惰性建立 WorkItem，并用文字前文完成一次迁移", async () => {
    const factory = new FakeLaneSessionFactory();
    factory.privatePrompt = (input, session) => {
      session.commit(`MIGRATED-ANSWER:${input}`);
      session.finish(false);
    };
    const first = setup(factory);
    const owner = pairedDeviceActor(
      makeDeviceId("device_phone_history_legacy_work_item"),
    );
    const inputRef = first.harness.store.transaction((tx) => {
      const ref = insertPrivateObject(
        first.harness.deps,
        tx,
        "mobile_agent_input",
        "LEGACY-QUESTION",
        first.harness.clock.now(),
      );
      tx.insertMobileAgentRequest({
        request_id: "request_work_item_legacy_parent",
        actor_key: `paired_device:${owner.device_id}`,
        input_ref: ref,
        state: "settled",
        response_ref: insertPrivateObject(
          first.harness.deps,
          tx,
          "mobile_agent_response",
          "LEGACY-ANSWER",
          first.harness.clock.now(),
        ),
        created_at: first.harness.clock.now(),
        updated_at: first.harness.clock.now(),
      });
      return ref;
    });
    expect(inputRef).toBeDefined();
    const requests = createMobileAgentRequestService({
      deps: first.harness.deps,
      conversation: first.runtime.conversation,
    });

    requests.submit(owner, {
      request_id: "request_work_item_legacy_child",
      parent_request_id: "request_work_item_legacy_parent",
      input: "LEGACY-FOLLOW-UP",
    });
    await vi.waitFor(() =>
      expect(
        requests.get(owner, "request_work_item_legacy_child").state,
      ).toBe("settled"),
    );
    expect(factory.privateSessions[0]?.inputs[0]).toContain("LEGACY-QUESTION");
    expect(factory.privateSessions[0]?.inputs[0]).toContain("LEGACY-ANSWER");
    expect(factory.privateSessions[0]?.inputs[0]).toContain("LEGACY-FOLLOW-UP");
    const records = first.harness.store.read((tx) => ({
      parent: tx.findMobileAgentRequest("request_work_item_legacy_parent"),
      child: tx.findMobileAgentRequest("request_work_item_legacy_child"),
    }));
    expect(records.parent?.work_item_id).toBeDefined();
    expect(records.child?.work_item_id).toBe(records.parent?.work_item_id);
    expect(requests.listConversations(owner)).toMatchObject([
      { request_id: "request_work_item_legacy_child", label: "LEGACY-QUESTION", turn_count: 2 },
    ]);
  });

  it("处理中请求不能开出续问", async () => {
    const factory = new FakeLaneSessionFactory();
    let release: (() => void) | undefined;
    factory.privatePrompt = (_input, session) =>
      new Promise<void>((resolve) => {
        release = () => {
          session.commit("PARENT-IN-FLIGHT-ANSWER");
          session.finish(false);
          resolve();
        };
      });
    const first = setup(factory);
    const owner = pairedDeviceActor(
      makeDeviceId("device_phone_history_continuation_active"),
    );
    const parentId = "request_history_continuation_active_parent";
    const childId = "request_history_continuation_active_child";
    const requests = createMobileAgentRequestService({
      deps: first.harness.deps,
      conversation: first.runtime.conversation,
    });
    requests.submit(owner, {
      request_id: parentId,
      input: "PARENT-IN-FLIGHT-QUESTION",
    });
    await vi.waitFor(() => expect(release).toBeTypeOf("function"));
    expect(() => requests.continuation(owner, parentId)).toThrowError(
      expect.objectContaining({ code: "precondition_failed" }),
    );
    expect(() =>
      requests.submit(owner, {
        request_id: childId,
        parent_request_id: parentId,
        input: "不能提前继续",
      }),
    ).toThrowError(
      expect.objectContaining({ code: "precondition_failed" }),
    );
    expect(
      first.harness.store.read((tx) => tx.findMobileAgentRequest(childId)),
    ).toBeUndefined();
    release?.();
    await vi.waitFor(() =>
      expect(requests.get(owner, parentId).state).toBe("settled"),
    );
  });

  it("附件可被 Pi 按需读取，文件和图片输出跨重启只由原设备读取", async () => {
    const factory = new FakeLaneSessionFactory();
    const file = {
      name: "课程要求.md",
      mime_type: "text/markdown",
      data: Buffer.from("第一行\n第二行\n第三行", "utf8").toString("base64"),
    };
    factory.privatePrompt = async (_input, session) => {
      const read = session.tools.find(
        (tool) => tool.name === "read_private_attachment",
      );
      const write = session.tools.find(
        (tool) => tool.name === "write_private_output",
      );
      const image = session.tools.find(
        (tool) => tool.name === "generate_private_image",
      );
      expect(read).toBeDefined();
      expect(write).toBeDefined();
      expect(image).toBeDefined();
      expect(JSON.parse(await read!.execute("read", {
        index: 1,
        max_chars: 5,
      }))).toMatchObject({
        status: "ok",
        name: file.name,
        content: "第一行\n第",
        truncated: true,
      });
      await write!.execute("write", {
        name: "整理结果.md",
        mime_type: "text/markdown",
        content: "# 合成整理结果",
      });
      await image!.execute("image", {
        prompt: "生成一张合成示意图",
        name: "示意图.png",
      });
      session.commit("文件与图片已生成");
      session.finish(false);
    };
    const first = setup(factory);
    const owner = pairedDeviceActor(
      makeDeviceId("device_phone_attachment_owner"),
    );
    const other = pairedDeviceActor(
      makeDeviceId("device_phone_attachment_other"),
    );
    const requestId = "request_history_attachments";
    const requests = createMobileAgentRequestService({
      deps: first.harness.deps,
      conversation: first.runtime.conversation,
      privateImageGenerator: {
        generate: async () => ({
          mime_type: "image/png",
          data: SYNTHETIC_PNG,
        }),
      },
    });

    requests.submit(owner, {
      request_id: requestId,
      input: "读取合成要求并生成整理结果",
      files: [file],
    });
    await vi.waitFor(() =>
      expect(requests.get(owner, requestId).state).toBe("settled"),
    );
    expect(factory.lastPrivate.inputs[0]).toContain(file.name);
    expect(factory.lastPrivate.inputs[0]).not.toContain(file.data);
    expect(requests.get(owner, requestId)).toMatchObject({
      files: [{
        index: 1,
        name: file.name,
        mime_type: "text/markdown",
        preview_kind: "text",
        href: `/mobile/agent/${requestId}/file/1`,
      }],
      outputs: [
        {
          kind: "file",
          index: 1,
          name: "整理结果.md",
          mime_type: "text/markdown",
          preview_kind: "text",
          href: `/mobile/agent/${requestId}/output/1`,
        },
        {
          kind: "image",
          index: 2,
          name: "示意图.png",
          mime_type: "image/png",
          preview_kind: "image",
          href: `/mobile/agent/${requestId}/output/2`,
        },
      ],
    });
    expect(requests.getFile(owner, requestId, 1)).toEqual(file);
    expect(requests.getOutput(owner, requestId, 1)).toMatchObject({
      kind: "file",
      name: "整理结果.md",
      data: Buffer.from("# 合成整理结果", "utf8").toString("base64"),
    });
    expect(requests.getOutput(owner, requestId, 2)).toMatchObject({
      kind: "image",
      name: "示意图.png",
      data: SYNTHETIC_PNG,
    });
    expect(() => requests.getFile(other, requestId, 1)).toThrow(
      expect.objectContaining({ code: "actor_mismatch" }),
    );

    await first.runtime.conversation.close();
    first.harness.reopen();
    const recoveredRuntime = createRuntimeServices(
      first.harness.deps,
      new FakeLaneSessionFactory(),
    );
    runtimes.push(recoveredRuntime);
    const recovered = createMobileAgentRequestService({
      deps: first.harness.deps,
      conversation: recoveredRuntime.conversation,
    });
    expect(recovered.getFile(owner, requestId, 1)).toEqual(file);
    expect(recovered.getOutput(owner, requestId, 2)).toMatchObject({
      kind: "image",
      data: SYNTHETIC_PNG,
    });

    const db = new DatabaseSync(
      join(first.harness.root, "private-domain.sqlite"),
      { readOnly: true },
    );
    const metadata = JSON.stringify(
      db.prepare("SELECT * FROM mobile_agent_requests").all(),
    );
    db.close();
    expect(metadata).not.toContain(file.data);
    expect(metadata).not.toContain(file.name);
    expect(metadata).not.toContain(SYNTHETIC_PNG);
  });

  it("任务工具可直接回传已有图片和文件作为本次结果", async () => {
    const factory = new FakeLaneSessionFactory();
    factory.privatePrompt = (_input, session) => {
      session.commit("调研结果已附在下方");
      session.finish(false);
    };
    const first = setup(factory);
    const owner = pairedDeviceActor(
      makeDeviceId("device_phone_tool_outputs"),
    );
    const requestId = "request_history_tool_outputs";
    const json = Buffer.from('{"synthetic":true}', "utf8").toString("base64");
    const requests = createMobileAgentRequestService({
      deps: first.harness.deps,
      conversation: first.runtime.conversation,
      privateToolProviders: [{
        toolsFor(_actor, context) {
          context.record_output?.({
            kind: "image",
            name: "调研图表.png",
            mime_type: "image/png",
            data: SYNTHETIC_PNG,
          });
          context.record_output?.({
            kind: "file",
            name: "调研结果.json",
            mime_type: "application/json",
            data: json,
          });
          return [];
        },
      }],
    });

    requests.submit(owner, {
      request_id: requestId,
      input: "调研后把图表和结果一起给我",
    });
    await vi.waitFor(() =>
      expect(requests.get(owner, requestId).state).toBe("settled"),
    );
    expect(requests.get(owner, requestId).outputs).toMatchObject([
      {
        kind: "image",
        name: "调研图表.png",
        preview_kind: "image",
      },
      {
        kind: "file",
        name: "调研结果.json",
        preview_kind: "text",
      },
    ]);
    expect(requests.getOutput(owner, requestId, 2)).toMatchObject({
      kind: "file",
      data: json,
    });
  });

  it("Pi 可只读查看当前和最近任务，结果不含内部标识或工具载荷", async () => {
    const factory = new FakeLaneSessionFactory();
    let releaseLongRun: (() => void) | undefined;
    let activityTool: LaneToolDefinition | undefined;
    factory.privatePrompt = async (input, session) => {
      if (input.startsWith("PREVIOUS-TASK")) {
        session.commit("PREVIOUS-REPLY");
        session.finish(false);
        return;
      }
      if (input.startsWith("LONG-TASK")) {
        session.emit({
          type: "tool_started",
          tool_call_id: "status-canary-tool-call",
          stage: "conversation",
        });
        await new Promise<void>((resolve) => {
          releaseLongRun = () => {
            session.commit("LONG-REPLY");
            session.finish(false);
            resolve();
          };
        });
        return;
      }
      if (input.startsWith("STATUS-QUESTION")) {
        const tool = session.tools.find(
          (candidate) => candidate.name === MOBILE_PI_ACTIVITY_TOOL_NAME,
        );
        expect(tool).toBeDefined();
        activityTool = tool;
        session.commit(
          await tool!.execute("activity", {
            include_recent: true,
            limit: 4,
          }),
        );
        session.finish(false);
      }
    };
    const { harness, runtime } = setup(factory);
    harness.workbench.workbench.openSession(TEST_ACTOR, {
      code: TEST_UNLOCK_CODE,
    });
    const pairing = harness.workbench.workbench.beginDevicePairing(
      TEST_ACTOR,
      { label: "Pi 活动状态手机" },
    );
    const paired = harness.workbench.workbench.completeDevicePairing(
      TEST_ACTOR,
      {
        pairing_id: pairing.pairing_id,
        code: pairing.pairing_code,
        node_id: "private-activity-phone",
      },
    );
    const owner = pairedDeviceActor(paired.device_id);
    const requests = createMobileAgentRequestService({
      deps: harness.deps,
      conversation: runtime.conversation,
    });

    requests.submit(owner, {
      request_id: "request_activity_previous",
      input: "PREVIOUS-TASK finished request",
    });
    await vi.waitFor(() =>
      expect(requests.get(owner, "request_activity_previous").state)
        .toBe("settled")
    );

    const longInput = `LONG-TASK ${"x".repeat(70)}-PROMPT-CANARY`;
    requests.submit(owner, {
      request_id: "request_activity_long",
      input: longInput,
    });
    await vi.waitFor(() => expect(releaseLongRun).toBeTypeOf("function"));
    harness.clock.advanceMs(95_000);

    requests.submit(owner, {
      request_id: "request_activity_current",
      input: "STATUS-QUESTION what is still running",
    });
    await vi.waitFor(() =>
      expect(requests.get(owner, "request_activity_current").state)
        .toBe("settled")
    );

    const result = JSON.parse(
      requests.get(owner, "request_activity_current").response ?? "",
    ) as {
      readonly counts: { readonly active: number; readonly recent: number };
      readonly tasks: readonly {
        readonly summary: string;
        readonly state: string;
        readonly activity?: string;
        readonly progress_age_seconds?: number;
      }[];
    };
    expect(result.counts).toEqual({ active: 1, recent: 1 });
    expect(result.tasks[0]).toMatchObject({
      summary: expect.stringContaining("LONG-TASK"),
      state: "running",
      activity: "conversation",
      progress_age_seconds: 95,
    });
    expect(result.tasks[1]).toMatchObject({
      summary: "PREVIOUS-TASK finished request",
      state: "settled",
    });
    const serialized = JSON.stringify(result);
    for (const excluded of [
      "request_activity_previous",
      "request_activity_long",
      "request_activity_current",
      "status-canary-tool-call",
      "PROMPT-CANARY",
    ]) {
      expect(serialized).not.toContain(excluded);
    }
    expect(
      requests.get(owner, "request_activity_current").artifacts,
    ).toEqual(expect.arrayContaining([
      expect.objectContaining({
        object_id: "request_activity_long",
        label: expect.stringContaining("LONG-TASK"),
      }),
      expect.objectContaining({
        object_id: "request_activity_previous",
        label: expect.stringContaining("PREVIOUS-TASK"),
      }),
    ]));

    harness.store.transaction((tx) => {
      const device = tx.findDevice(paired.device_id)!;
      tx.updateDevice(
        revokeDevice(device, device.revision, harness.clock.now()),
        device.revision,
      );
    });
    await expect(
      activityTool!.execute("revoked-activity", {}),
    ).rejects.toMatchObject({ code: "device_revoked" });

    releaseLongRun?.();
    await vi.waitFor(() =>
      expect(requests.get(owner, "request_activity_long").state)
        .toBe("settled")
    );
  });
});
