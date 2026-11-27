import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  ModelRuntime,
} from "@earendil-works/pi-coding-agent";
import { InMemoryCredentialStore, type TranscriptContext } from "@earendil-works/pi-ai";
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
  type Model,
} from "@earendil-works/pi-ai/compat";
import { expect, it, vi } from "vitest";
import { FakeCloudDocumentReader } from "../../src/adapters/fake/fakeCloudDocumentReader.js";
import { FakeConversationReader } from "../../src/adapters/fake/fakeConversationReader.js";
import { PiLaneSessionFactory } from "../../src/adapters/pi/factory.js";
import { MOBILE_CSRF_HEADER } from "../../src/contracts/mobileHttp.js";
import { parsePersonalAgentRehearsalConfig } from "../../src/contracts/personalAgentHost.js";
import { createSyntheticMobileHost } from "../../src/entries/gate03MobileHost.js";
import { createPersonalAgentRehearsal } from "../../src/entries/personalAgentHost.js";
import { SystemClock } from "../../src/infrastructure/systemClock.js";

const ORIGIN = "https://workbench.example.test:8443";
const PEER = {
  node_id: "SYNTHETIC-GATE03-PI-PHONE",
  user_id: "7201",
};
const DOCUMENT_URL = "https://docs.example.test/docx/gate03_project_plan";
const DRAFT_RECIPIENT = "draft.recipient@example.test";
const DRAFT_SUBJECT = "GATE03-PI-DRAFT：周五提交项目说明";
const DRAFT_BODY = "GATE03-PI-DRAFT-BODY：请查收合成项目材料。";
const REVISED_DRAFT_SUBJECT = "GATE03-PI-DRAFT：改到周六提交项目说明";
const REVISED_DRAFT_BODY = "GATE03-PI-DRAFT-BODY：请查收改期后的合成项目材料。";

it("opens a Pi-prepared cloud draft from the request and verifies one synthetic create", async () => {
  const runtime = await ModelRuntime.create({
    modelsPath: null, refreshOnCreate: false, credentials: new InMemoryCredentialStore(),
  });
  const local = fauxProvider({
    api: "faux-gate03-cloud-draft", provider: "gate03-cloud-draft", models: [{ id: "rehearsal-draft" }],
  });
  runtime.registerNativeProvider(local.provider);
  const target = { match_text: "GATE-03 合成项目说明" };
  local.setResponses([
    fauxAssistantMessage([
      fauxToolCall("prepare_private_cloud_draft", { target }, { id: "prepare-cloud-1" }),
      fauxToolCall("prepare_private_cloud_draft", { target }, { id: "prepare-cloud-2" }),
    ], { stopReason: "toolUse" }),
    (context) => {
      const results = context.messages.filter((message) => message.role === "toolResult");
      expect(results).toHaveLength(2);
      for (const result of results) {
        const rendered = JSON.stringify(result.content);
        expect(rendered).toContain("cloud_draft_preview_prepared");
        expect(rendered).not.toMatch(/plan_|nonce|recipient@example\.test|计划周五提交/u);
      }
      return fauxAssistantMessage("合成云草稿预览已准备。");
    },
  ]);
  const host = await createPersonalAgentRehearsal(parsePersonalAgentRehearsalConfig({
    mobile: {
      origin: ORIGIN, rp_id: "workbench.example.test", bind_host: "100.70.1.10", port: 8443,
      cert_path: resolve("unused-cert.pem"), key_path: resolve("unused-key.pem"),
    },
    tailscale: { executable: resolve("unused-tailscale.exe"), peer: PEER },
    pi: { private: {
      profile_id: "cloud-draft-rehearsal", provider: "gate03-cloud-draft", model: "rehearsal-draft",
      auth_path: resolve("unused-auth.json"), models_path: null,
    } },
  }), { runtime });
  try {
    const login = await host.handle(new Request(ORIGIN + "/mobile/tailscale/session", {
      method: "POST", headers: { origin: ORIGIN },
    }), PEER);
    expect(login.status).toBe(200);
    const cookie = login.headers.get("set-cookie")!.split(";", 1)[0]!;
    const { csrf_token: csrf } = await login.json() as { csrf_token: string };
    const otherPeer = { ...PEER, node_id: "other-phone" };
    const get = (path: string, peer = PEER) =>
      host.handle(new Request(ORIGIN + path, { headers: { cookie } }), peer);
    const post = (path: string, payload: object, token = csrf, peer = PEER) =>
      host.handle(new Request(ORIGIN + path, {
        method: "POST",
        headers: { cookie, origin: ORIGIN, "content-type": "application/json", [MOBILE_CSRF_HEADER]: token },
        body: JSON.stringify(payload),
      }), peer);

    const requestId = "request_rehearsal_cloud_draft";
    const requestPath = `/mobile/agent/${requestId}`;
    expect((await post("/mobile/agent", {
      request_id: requestId, input: "把合成项目说明的本地草稿存到邮箱草稿箱。",
    })).status).toBe(200);
    expect(await (await get(`${requestPath}/events`)).text()).toContain("合成云草稿预览已准备");
    const { request } = await (await get(requestPath)).json() as {
      request: { artifacts: { kind: string; href: string; link_state: string }[] };
    };
    expect(request.artifacts).toEqual([expect.objectContaining({
      kind: "cloud_draft_create", link_state: "current",
    })]);
    const href = request.artifacts[0]!.href;
    const compose = await (await get("/mobile/agent/page")).text();
    const draftOption = compose.match(/<option value="([^"]+)">邮件草稿：GATE-03 合成项目说明<\/option>/u);
    if (draftOption === null) throw new Error("missing local draft option");
    const { object_id: draftId } = JSON.parse(decodeURIComponent(draftOption[1]!)) as { object_id: string };
    const draftPagePath = `/mobile/drafts/${encodeURIComponent(draftId)}/page`;
    const planPath = href.replace(/\/page$/u, "");
    expect(await (await get(`${requestPath}/page`)).text()).toContain(`href="${href}"`);
    expect(await (await get(href)).text()).toContain("批准此版本");
    const draftJson = await (await get(planPath)).text();
    expect(JSON.parse(draftJson)).toMatchObject({ plan: {
      revision: 1, state: "awaiting_approval", next_action: "approve",
      mailbox: "sender@example.test",
      payload: { subject: target.match_text, to: ["recipient@example.test"], body: "计划周五提交项目说明。" },
    } });
    expect(draftJson).not.toMatch(/nonce|payload_digest|account_subject_ref|remote_reference/u);
    expect((await get(href, otherPeer)).status).toBe(403);
    expect((await post(`${planPath}/observe`, {})).status).toBe(409);
    expect((await post(`${planPath}/dispatch`, {
      expected_revision: 1, approval_id: "approval_000000",
    })).status).toBe(409);
    expect((await post(`${planPath}/approve`, { expected_revision: 1 }, "bad-token")).status).toBe(403);
    expect((await post(`${planPath}/approve`, { expected_revision: 1 }, csrf, otherPeer)).status).toBe(403);
    expect(host.status().cloudDraftCreates).toBe(0);

    const approval = await post(`${planPath}/approve`, { expected_revision: 1 });
    expect(approval.status).toBe(200);
    const { result } = await approval.json() as { result: { plan_revision: number; approval_id: string } };
    expect(await (await get(href)).text()).toContain("创建云草稿");
    expect(host.status().cloudDraftCreates).toBe(0);
    const dispatch = { expected_revision: result.plan_revision, approval_id: result.approval_id };
    expect(await (await post(`${planPath}/dispatch`, dispatch)).json()).toMatchObject({ result: { state: "unknown" } });
    expect(await (await get(href)).text()).toContain("查询创建结果");
    expect((await post(`${planPath}/dispatch`, dispatch)).status).toBe(409);
    const draftPage = await (await get(draftPagePath)).text();
    expect(draftPage).toContain("创建结果待核对");
    expect(draftPage).toContain(`href="${href}">查看创建记录`);
    const requestAgain = async (id: string, toolStatus: string) => {
      local.setResponses([
        fauxAssistantMessage([fauxToolCall("prepare_private_cloud_draft", { target })], { stopReason: "toolUse" }),
        (context) => {
          const reply = context.messages.findLast((message) => message.role === "toolResult");
          expect(JSON.stringify(reply?.content)).toContain(toolStatus);
          return fauxAssistantMessage("请打开现有的云草稿记录。");
        },
      ]);
      expect((await post("/mobile/agent", {
        request_id: id, input: "再把合成项目说明存到邮箱草稿箱。",
      })).status).toBe(200);
      expect(await (await get(`/mobile/agent/${id}/events`)).text()).toContain("请打开现有的云草稿记录");
      expect(await (await get(`/mobile/agent/${id}`)).json()).toMatchObject({
        request: { artifacts: [{ kind: "cloud_draft_create", href, link_state: "current" }] },
      });
    };
    await requestAgain("request_cloud_draft_pending", "cloud_draft_result_pending");
    expect(host.status()).toMatchObject({ cloudDraftCreates: 1, cloudDraftQueries: 0 });
    expect(await (await post(`${planPath}/reconcile`, {})).json()).toEqual({
      result: { state: "succeeded", verification: "verified" },
    });
    expect(await (await get(href)).text()).toContain("已核实创建");
    expect(await (await get(draftPagePath)).text()).toContain("已保存到云端");
    expect(await (await get(href)).text()).toContain("核对云端副本");
    expect(host.status().cloudDraftReads).toBe(0);
    expect((await post(`${planPath}/observe`, {}, "bad-token")).status).toBe(403);
    const observation = await (await post(`${planPath}/observe`, {})).json();
    expect(observation).toEqual({
      observation: { state: "unchanged", checked_at: expect.any(String) },
    });
    const checked = await (await get(href)).text();
    expect(checked).toContain("已核实创建");
    expect(checked).toContain("云端副本与已创建版本一致");
    expect(await (await get(draftPagePath)).text()).toContain("云端副本与已创建版本一致");
    await requestAgain("request_cloud_draft_confirmed", "cloud_draft_already_created");
    expect(await (await get(`${requestPath}/page`)).text()).toContain(`href="${href}"`);
    expect(host.status()).toMatchObject({ sends: 0, cloudDraftCreates: 1, cloudDraftQueries: 1, cloudDraftReads: 1 });

    const revisedBody = "计划周六提交项目说明。";
    const revisePath = "/mobile/agent/request_cloud_draft_revised";
    local.setResponses([
      fauxAssistantMessage([fauxToolCall("manage_private_email_draft", {
        operation: "revise", target, changes: { body: revisedBody },
      })], { stopReason: "toolUse" }),
      fauxAssistantMessage([fauxToolCall("prepare_private_cloud_draft_update", { target })], { stopReason: "toolUse" }),
      (context) => {
        const result = context.messages.findLast((message) => message.role === "toolResult");
        const toolOutput = JSON.stringify(result?.content);
        expect(toolOutput).toContain("cloud_draft_update_preview_prepared");
        expect(toolOutput).not.toMatch(/remote_draft|recipient@example\.test|计划周六提交/u);
        return fauxAssistantMessage("更新预览已准备。");
      },
    ]);
    expect((await post("/mobile/agent", {
      request_id: "request_cloud_draft_revised",
      input: "把合成项目说明改成周六提交，再准备更新之前保存的云草稿。",
    })).status).toBe(200);
    expect(await (await get(`${revisePath}/events`)).text()).toContain("更新预览已准备");
    const updatedRequest = await (await get(revisePath)).json() as {
      request: { artifacts: { kind: string; href: string }[] };
    };
    const updateHref = updatedRequest.request.artifacts.find((item) => item.kind === "cloud_draft_create")?.href;
    if (updateHref === undefined) throw new Error("missing cloud draft update artifact");
    expect(updateHref).not.toBe(href);
    const updatePath = updateHref.replace(/\/page$/u, "");
    const updatePage = await (await get(updateHref)).text();
    expect(updatePage).toContain("上次确认的云端版本");
    expect(updatePage).toContain("计划周五提交项目说明。");
    expect(updatePage).toContain(revisedBody);
    expect(host.status().cloudDraftUpdates).toBe(0);
    const { result: updateApproval } = await (await post(`${updatePath}/approve`, { expected_revision: 1 })).json() as {
      result: { plan_revision: number; approval_id: string };
    };
    expect(host.status().cloudDraftUpdates).toBe(0);
    expect(await (await post(`${updatePath}/dispatch`, {
      expected_revision: updateApproval.plan_revision, approval_id: updateApproval.approval_id,
    })).json()).toEqual({ result: { state: "succeeded", verification: "verified" } });
    expect(await (await get(updateHref)).text()).toContain("已核实更新");
    expect(await (await get(draftPagePath)).text()).toContain(`href="${updateHref}">查看更新记录`);
    expect(host.status()).toMatchObject({ sends: 0, cloudDraftCreates: 1, cloudDraftUpdates: 1 });
    expect((await post(`${planPath}/prepare-delete`, {})).status).toBe(409);
    expect(await (await get(updateHref)).text()).toContain("准备删除云草稿");
    const { href: deleteHref } = await (await post(`${updatePath}/prepare-delete`, {})).json() as { href: string };
    const deletePath = deleteHref.replace(/\/page$/u, "");
    const deletePage = await (await get(deleteHref)).text();
    expect(deletePage).toContain("本地草稿会保留");
    expect(deletePage).toContain(revisedBody);
    expect(deletePage).toContain("批准删除");
    local.setResponses([
      fauxAssistantMessage([fauxToolCall("prepare_private_cloud_draft_delete", { target })], { stopReason: "toolUse" }),
      (context) => {
        const tool = context.messages.findLast((message) => message.role === "toolResult");
        expect(JSON.stringify(tool?.content)).toContain("cloud_draft_delete_preview_prepared");
        return fauxAssistantMessage("仅准备了云端删除预览。");
      },
    ]);
    const deletionRequestId = "request_cloud_draft_deletion";
    expect((await post("/mobile/agent", {
      request_id: deletionRequestId, input: "删除合成项目说明的云草稿，保留本地草稿。",
    })).status).toBe(200);
    const deletionRequestPath = `/mobile/agent/${deletionRequestId}`;
    expect(await (await get(`${deletionRequestPath}/events`)).text()).toContain("仅准备了云端删除预览");
    const deletionRequestHtml = await (await get(`${deletionRequestPath}/page`)).text();
    const piDeletePath = deletionRequestHtml.match(/href="(\/mobile\/cloud-draft\/create\/[^"/]+)\/page"/u)?.[1];
    if (piDeletePath === undefined) throw new Error("missing Pi deletion preview");
    expect(await (await get(`${piDeletePath}/page`)).text()).toContain("批准删除");
    const { result: deleteApproval } = await (await post(`${deletePath}/approve`, { expected_revision: 1 })).json() as {
      result: { plan_revision: number; approval_id: string };
    };
    expect(host.status().cloudDraftDeletes).toBe(0);
    expect(await (await post(`${deletePath}/dispatch`, {
      expected_revision: deleteApproval.plan_revision, approval_id: deleteApproval.approval_id,
    })).json()).toEqual({ result: { state: "succeeded", verification: "verified" } });
    expect(await (await get(deleteHref)).text()).toContain("已核实删除");
    expect((await post(`${piDeletePath}/approve`, { expected_revision: 1 })).status).toBe(409);
    const localAfterDelete = await (await get(draftPagePath)).text();
    expect(localAfterDelete).toContain("云端副本已删除");
    expect(localAfterDelete).toContain(revisedBody);
    expect(host.status()).toMatchObject({ sends: 0, cloudDraftCreates: 1, cloudDraftUpdates: 1, cloudDraftDeletes: 1 });
  } finally {
    await host.close();
  }
});

it("rehearses a scheduled synthetic calendar proposal, revises it and prepares one draft", async () => {
  const runtime = await ModelRuntime.create({ modelsPath: null, refreshOnCreate: false, credentials: new InMemoryCredentialStore() });
  const local = fauxProvider({
    api: "faux-gate03-calendar", provider: "gate03-calendar", models: [{ id: "rehearsal-calendar" }],
  });
  runtime.registerNativeProvider(local.provider);
  const fixtureCanary = "GATE03-REHEARSAL-CALENDAR-NOTE";
  const title = "合成评审准备";
  const feedback = "只写时间和一个议题";
  const body = "评审在 09:30 开始。议题：检查合成材料。";
  const preferenceQuery = "合成评审偏好";
  const confirmedPreference = "提前准备一页摘要";
  const pendingPreference = "准备逐字稿";
  const expiredPreference = "打印两份摘要";
  const searchPreferences = (byKind = false) => fauxAssistantMessage([
    fauxToolCall("search_private_workspace", byKind ? { fact_kind: "preference", limit: 3 } : { query: preferenceQuery }),
  ], { stopReason: "toolUse" });
  const respond = (context: TranscriptContext) => {
    const transcript = JSON.stringify(context.messages);
    expect(transcript).not.toContain(fixtureCanary);
    const last = context.messages.at(-1);
    if (last?.role === "toolResult" && last.toolName === "search_private_workspace") {
      const content = JSON.stringify(last.content);
      expect(content).not.toContain(pendingPreference);
      expect(content).not.toContain(expiredPreference);
      if (transcript.includes(feedback)) {
        expect(content).not.toContain(confirmedPreference);
      } else {
        expect(content).toContain(confirmedPreference);
      }
      return fauxAssistantMessage([fauxToolCall("read_private_calendar", {})], { stopReason: "toolUse" });
    }
    if (last?.role === "toolResult" && last.toolName === "read_private_calendar") {
      expect(JSON.stringify(last.content)).toContain("GATE-03 合成评审");
      const action = transcript.includes(feedback) ? feedback : "拟一封评审邮件草稿";
      return fauxAssistantMessage([fauxToolCall("record_proactive_prompts", { proposal: {
        title, overview: "评审临近，可以先准备邮件草稿。",
        facts: ["合成评审安排在 09:30。"], action_steps: [action],
        prompt: `给 reviewer@example.test 拟一封评审邮件草稿。要求：${action}。`,
      } })], { stopReason: "toolUse" });
    }
    if (last?.role !== "user" || !transcript.includes("GATE-03 合成评审")) {
      return fauxAssistantMessage("已处理。");
    }
    if (transcript.includes("record_proactive_prompts")) {
      expect(transcript).not.toContain("prepare_private_email_draft");
      return searchPreferences(true);
    }
    expect(transcript).toContain(feedback);
    return fauxAssistantMessage([fauxToolCall("prepare_private_email_draft", {
      to: ["reviewer@example.test"], subject: title, body,
    })], { stopReason: "toolUse" });
  };
  local.setResponses(Array.from({ length: 20 }, () => respond));
  let time = Date.parse("2026-11-24T00:00:00Z");
  const host = await createPersonalAgentRehearsal(parsePersonalAgentRehearsalConfig({
    mobile: {
      origin: ORIGIN, rp_id: "workbench.example.test", bind_host: "100.70.1.10", port: 8443,
      cert_path: resolve("unused-cert.pem"), key_path: resolve("unused-key.pem"),
    },
    tailscale: { executable: resolve("unused-tailscale.exe"), peer: PEER },
    pi: { private: {
      profile_id: "calendar-rehearsal", provider: "gate03-calendar", model: "rehearsal-calendar",
      auth_path: resolve("unused-auth.json"), models_path: null,
    } },
  }), { runtime, clock: { now: () => new Date(time).toISOString() }, calendarProposal: true });
  try {
    expect(local.state.callCount).toBe(0);
    const login = await host.handle(new Request(ORIGIN + "/mobile/tailscale/session", {
      method: "POST", headers: { origin: ORIGIN },
    }), PEER);
    expect(login.status).toBe(200);
    const cookie = login.headers.get("set-cookie")?.split(";", 1)[0] ?? "";
    const get = (path: string) => host.handle(new Request(ORIGIN + path, { headers: { cookie } }), PEER);
    const runCycle = host.runProactiveCycle;
    if (runCycle === undefined) throw new Error("missing rehearsal scheduler");
    await runCycle();
    expect(local.state.callCount).toBe(0);
    for (let tick = 0; tick < 5; tick += 1) {
      time += 5_000;
      await runCycle();
    }
    const home = await (await get("/mobile")).text();
    const proposals = [...home.matchAll(/href="(\/mobile\/agent\/page\?prompt_id=([^"]+))"/gu)];
    expect(proposals).toHaveLength(1);
    const [, originalHref, originalId] = proposals[0]!;
    const original = await (await get(originalHref!)).text();
    expect(original).toContain("2026-11-24 09:30 至 10:00");
    expect(original).not.toContain(fixtureCanary);
    expect(await (await get("/mobile/agent/history")).json()).toEqual({ requests: [] });
    const csrf = original.match(/name="pi-csrf" content="([^"]+)"/u)?.[1] ?? "";
    const postJson = (path: string, payload: object) => host.handle(
      new Request(`${ORIGIN}${path}`, {
        method: "POST",
        headers: { cookie, origin: ORIGIN, "content-type": "application/json", [MOBILE_CSRF_HEADER]: csrf },
        body: JSON.stringify(payload),
      }), PEER,
    );
    const post = (promptId: string, action: string, payload: object = {}) =>
      postJson(`/mobile/proactive/${promptId}/${action}`, payload);
    local.setResponses([
      searchPreferences(),
      ({ messages }) => {
        const result = messages.at(-1);
        expect(result).toMatchObject({ role: "toolResult", toolName: "search_private_workspace", isError: false });
        expect(JSON.stringify(result)).toContain(confirmedPreference);
        expect(JSON.stringify(result)).toContain(pendingPreference);
        expect(JSON.stringify(result)).not.toContain(expiredPreference);
        return fauxAssistantMessage([fauxToolCall("manage_private_fact", {
          operation: "prepare_stop_use", target: { fact_kind: "preference", match_text: confirmedPreference },
        })], { stopReason: "toolUse" });
      },
      fauxAssistantMessage("已找到要停用的评审偏好。"),
      ({ messages }) => {
        expect(messages.some((message) => message.role === "toolResult" &&
          message.toolName === "search_private_workspace" && JSON.stringify(message.content).includes(confirmedPreference)))
          .toBe(true);
        return searchPreferences(true);
      },
      ({ messages }) => {
        const result = messages.at(-1);
        expect(result).toMatchObject({ role: "toolResult", toolName: "search_private_workspace", isError: false });
        expect(JSON.stringify(result)).not.toContain(confirmedPreference);
        expect(JSON.stringify(result)).not.toContain(pendingPreference);
        return fauxAssistantMessage("当前没有可用的已确认评审偏好。");
      },
    ]);
    const memoryRequest = "request_rehearsal_memory_stop";
    expect((await postJson("/mobile/agent", {
      request_id: memoryRequest, input: "停止使用我已确认的合成评审偏好。",
    })).status).toBe(200);
    expect(await (await get(`/mobile/agent/${memoryRequest}/events`)).text()).toContain("已找到要停用的评审偏好。");
    const memoryResult = await (await get(`/mobile/agent/${memoryRequest}/page`)).text();
    const memoryHref = memoryResult.match(/href="(\/mobile\/facts\/[^"/]+\/page)"/u)?.[1];
    if (memoryHref === undefined) throw new Error("missing rehearsal memory review link");
    const memoryPage = await (await get(memoryHref)).text();
    expect(memoryPage).toContain(confirmedPreference);
    const memoryRevision = memoryPage.match(/name="pi-fact-revision" content="(\d+)"/u)?.[1];
    expect(memoryRevision).toBeDefined();
    expect(await (await postJson(memoryHref.replace(/\/page$/u, "/stop-use"), {
      expected_revision: Number(memoryRevision),
    })).json()).toEqual({ result: { state: "suppressed" } });
    const oldMemoryPage = await (await get(memoryHref)).text();
    expect(oldMemoryPage).toContain("已停止使用");
    expect(oldMemoryPage).not.toContain(confirmedPreference);
    const checkRequest = "request_rehearsal_memory_check";
    expect((await postJson("/mobile/agent", {
      request_id: checkRequest, parent_request_id: memoryRequest, input: "我现在有哪些已经确认的偏好？",
    })).status).toBe(200);
    expect(await (await get(`/mobile/agent/${checkRequest}/events`)).text()).toContain("当前没有可用的已确认评审偏好。");

    local.setResponses(Array.from({ length: 10 }, () => respond));
    const revision = await post(originalId!, "revise", { feedback });
    expect(revision.status).toBe(200);
    const { href } = await revision.json() as { href: string };
    expect((await (await get(href)).text())).toContain(feedback);
    expect((await post(originalId!, "approve")).status).toBe(409);
    const revisedId = new URL(href, ORIGIN).searchParams.get("prompt_id")!;
    const approval = await post(revisedId, "approve");
    expect(approval.status).toBe(200);
    const { request } = await approval.json() as { request: { request_id: string } };
    const base = `/mobile/agent/${request.request_id}`;
    expect(await (await get(`${base}/events`)).text()).toContain("已处理。");
    const page = await (await get(`${base}/page`)).text();
    const draftPath = page.match(/href="(\/mobile\/drafts\/[^"]+\/page)"/u)?.[1];
    if (draftPath === undefined) throw new Error("missing synthetic draft");
    expect(await (await get(draftPath)).text()).toContain(body);
    const calls = local.state.callCount;
    expect(await (await post(revisedId, "approve")).json()).toMatchObject({ request: { request_id: request.request_id } });
    expect(local.state.callCount).toBe(calls);
    expect(host.status()).toMatchObject({ sends: 0, queries: 0, messageReplies: 0 });
  } finally {
    await host.close();
  }
});

it("rehearses Pi streaming, group sources, draft preparation, message and course under one phone session", async () => {
  const root = mkdtempSync(join(tmpdir(), "pi-gate03-launch-"));
  let releaseProvider: () => void = () => undefined;
  const providerCanReply = new Promise<void>((resolve) => { releaseProvider = resolve; });
  let markProviderStarted: () => void = () => undefined;
  const providerStarted = new Promise<void>((resolve) => { markProviderStarted = resolve; });
  let releasePreview: () => void = () => undefined;
  const previewCanContinue = new Promise<void>((resolve) => { releasePreview = resolve; });
  let markPreviewStarted: () => void = () => undefined;
  const previewStarted = new Promise<void>((resolve) => { markPreviewStarted = resolve; });
  const withdrawnText = "GATE03-STEERING-WITHDRAWN，请取消这条修改。";
  const steeringText = "GATE03-STEERING-APPLIED，请在答复中说明从哪里打开最终预览。";
  try {
    const runtime = await ModelRuntime.create({
      authPath: join(root, "test-auth.json"),
      modelsPath: null,
      refreshOnCreate: false,
    });
    const local = fauxProvider({
      api: "faux-rehearsal",
      provider: "gate03-local",
      models: [
        { id: "rehearsal-model", input: ["text", "image"] },
        { id: "rehearsal-reasoning", reasoning: true, input: ["text", "image"] },
      ],
    });
    runtime.registerNativeProvider(local.provider);
    local.setResponses([
      async (_context, _options, _state, model) => {
        expect(model.id).toBe("rehearsal-model");
        markProviderStarted();
        await providerCanReply;
        return fauxAssistantMessage([
          fauxToolCall("search_private_workspace", { query: "联合验收记录" }),
          fauxToolCall("search_feishu_group_messages", {
            query: "提交时间", groups: ["GATE-03 联合验收群"],
          }, { id: "rehearsal-schedule-source" }),
        ], { stopReason: "toolUse" });
      },
      (context, options, _state, model) => {
        expect(model.id).toBe("rehearsal-reasoning");
        expect(options?.reasoning).toBe("high");
        const search = context.messages.find((entry) => entry.role === "toolResult" && entry.toolCallId === "rehearsal-schedule-source");
        const result = search?.role === "toolResult" ? search.content.find(({ type }) => type === "text") : undefined;
        if (result?.type !== "text") throw new Error("missing rehearsal schedule");
        const { results: [message] } = JSON.parse(result.text) as {
          results: { group_id: string; message_id: string; text: string; document_urls: string[]; resources: { index: number; name: string }[] }[];
        };
        const url = message?.document_urls[0];
        const image = message?.resources.find(({ name }) => name === "排期图.png");
        if (message === undefined || url === undefined || image === undefined) throw new Error("missing linked rehearsal sources");
        expect(message.text).toContain("请按新日期更新草稿。");
        expect(message.text).not.toContain("18:00");
        return fauxAssistantMessage([
          fauxToolCall("read_feishu_document", { url }, { id: "rehearsal-schedule-document" }),
          fauxToolCall("read_feishu_group_attachment", {
            group_id: message.group_id, message_id: message.message_id, resource_index: image.index, operation: "attach",
          }, { id: "rehearsal-schedule-image" }),
        ], { stopReason: "toolUse" });
      },
      (context) => {
        expect(context.messages.find((entry) => entry.role === "toolResult" && entry.toolCallId === "rehearsal-schedule-document"))
          .toMatchObject({ isError: false, content: [{ type: "text", text: expect.stringContaining("北京时间 18:00") }] });
        expect(context.messages.find((entry) => entry.role === "toolResult" && entry.toolCallId === "rehearsal-schedule-image"))
          .toMatchObject({ isError: false, content: [{ type: "text", text: expect.stringContaining('"status":"attached"') }] });
        return fauxAssistantMessage([
          fauxToolCall("manage_private_email_draft", {
            operation: "revise",
            target: { match_text: "GATE-03 合成项目说明" },
            changes: { body: "按合成排期说明，周六北京时间 18:00 前提交项目说明。" },
          }),
        ], { stopReason: "toolUse" });
      },
      async () => {
        markPreviewStarted();
        await previewCanContinue;
        return fauxAssistantMessage([
          fauxToolCall("prepare_private_email_action", {
            target: { match_text: "GATE-03 合成项目说明" },
          }),
        ], { stopReason: "toolUse" });
      },
      ({ messages }) => {
        const userMessages = messages.filter(({ role }) => role === "user");
        expect(userMessages.filter((message) => JSON.stringify(message).includes(steeringText))).toHaveLength(1);
        expect(JSON.stringify(userMessages)).not.toContain(withdrawnText);
        return fauxAssistantMessage("合成邮件预览已准备。请从下方结果打开最终预览。");
      },
    ]);
    const profile = {
      profile_id: "gate03-private",
      provider: "gate03-local",
      model: "rehearsal-model",
      default_model_id: "rehearsal-default",
      models: [
        { id: "rehearsal-default", label: "合成快速模型", model: "rehearsal-model", default_thinking_level: "off" },
        { id: "rehearsal-deep", label: "合成推理模型", model: "rehearsal-reasoning", default_thinking_level: "medium" },
      ],
      auth_path: join(root, "private-auth.json"),
      models_path: null,
    };
    const ffmpegPath = process.env.PI_TEST_FFMPEG_PATH;
    const config = parsePersonalAgentRehearsalConfig({
      mobile: {
        origin: ORIGIN, rp_id: "workbench.example.test", bind_host: "100.70.1.10", port: 8443,
        cert_path: join(root, "not-installed.pem"), key_path: join(root, "not-installed-key.pem"),
      },
      tailscale: { executable: join(root, "tailscale.exe"), peer: PEER },
      private_video: { ffmpeg_path: ffmpegPath ?? join(root, "uninstalled-ffmpeg.exe") },
      pi: { private: profile },
    });
    const host = await createPersonalAgentRehearsal(config, { runtime });
    try {
      expect(local.state.callCount).toBe(0);
      expect(host.runProactiveCycle).toBeUndefined();
      const manifest = await host.handle(new Request(ORIGIN + "/mobile/manifest.webmanifest"), PEER);
      expect(manifest.status).toBe(200);
      const app = await manifest.json() as { start_url: string; icons: { src: string }[] };
      expect(app.start_url).toBe("/mobile");
      const icon = await host.handle(new Request(ORIGIN + app.icons[0]!.src), PEER);
      expect(icon.headers.get("content-type")).toContain("image/svg+xml");
      const login = (peer: typeof PEER) => host.handle(new Request(ORIGIN + "/mobile/tailscale/session", {
        method: "POST", headers: { origin: ORIGIN },
      }), peer);
      expect((await login({ ...PEER, node_id: "other-phone" })).status).toBe(403);
      const session = await login(PEER);
      expect(session.status).toBe(200);
      const cookie = session.headers.get("set-cookie")?.split(";", 1)[0] ?? "";
      const page = await host.handle(new Request(ORIGIN + "/mobile/agent/page", {
        headers: { cookie },
      }), PEER);
      const html = await page.text();
      expect(html).toContain("GATE-03 合成项目说明");
      expect(html).toContain("合成快速模型");
      expect(html).toContain("合成推理模型");
      const csrf = html.match(/name="pi-csrf" content="([^"]+)"/u)?.[1] ?? "";
      const get = (path: string) =>
        host.handle(new Request(ORIGIN + path, { headers: { cookie } }), PEER);
      const post = (path: string, body: object, view?: string) => host.handle(new Request(ORIGIN + path, {
        method: "POST",
        headers: {
          cookie, origin: ORIGIN, "content-type": "application/json", [MOBILE_CSRF_HEADER]: csrf,
          ...(view === undefined ? {} : { "x-pi-view": view }),
        },
        body: JSON.stringify(body),
      }), PEER);
      const requestId = html.match(/id="pi-agent-request-id" type="hidden" value="([^"]+)"/u)?.[1];
      if (requestId === undefined) throw new Error("missing rehearsal request id");
      const requestPath = `/mobile/agent/${requestId}`;
      const response = await post("/mobile/agent", {
        request_id: requestId,
        input: "查一下联合验收群里的提交时间，到群公告链接的文档核对具体时间。附上群里的排期图，修改合成项目说明草稿并准备发送预览。",
      }, "agent-request");
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        request: { request_id: requestId },
        request_html: expect.stringContaining(`id="pi-agent-active-request-id" type="hidden" value="${requestId}"`),
      });
      const connect = () => get(`${requestPath}/events`);
      const initial = (await connect()).body?.getReader();
      if (initial === undefined) throw new Error("missing rehearsal event stream");
      const snapshot = await initial.read();
      expect(new TextDecoder().decode(snapshot.value)).toContain('"type":"snapshot"');
      await initial.cancel();
      expect((await host.handle(new Request(ORIGIN + `${requestPath}/events`), PEER)).status).toBe(401);
      expect(host.status().agent).toMatchObject({
        requests: 1, recent: [{ streamConnections: 1, firstText: null }],
      });

      await providerStarted;
      const settings = { model_id: "rehearsal-deep", thinking_level: "high" };
      const switched = await post(`${requestPath}/settings`, settings);
      expect(switched.status).toBe(200);
      expect(await switched.json()).toMatchObject({ request: { model_settings: settings } });
      expect(local.state.callCount).toBe(1);
      const reconnect = await connect();
      expect(reconnect.headers.get("content-type")).toContain("text/event-stream");
      const reader = reconnect.body!.getReader();
      const updatedSnapshot = new TextDecoder().decode((await reader.read()).value);
      expect(updatedSnapshot).toContain('"model_settings":{"model_id":"rehearsal-deep","thinking_level":"high"}');
      await reader.cancel();
      const pendingStream = (await connect()).text();
      releaseProvider();
      await Promise.race([previewStarted, pendingStream.then(() => { throw new Error("request ended before preview preparation"); })]);
      const readQueueSnapshot = async () => {
        const stream = (await connect()).body!.getReader();
        try {
          return new TextDecoder().decode((await stream.read()).value);
        } finally {
          await stream.cancel();
        }
      };
      const withdraw = await post(`${requestPath}/supplement`, { supplement_id: randomUUID(), text: withdrawnText });
      expect(withdraw.status).toBe(200);
      expect(await readQueueSnapshot()).toContain('"input_queue":{"steering":1,"follow_up":0}');
      expect((await post(`${requestPath}/queue/clear`, {})).status).toBe(200);
      expect(await readQueueSnapshot()).not.toContain('"input_queue"');
      const input = { supplement_id: randomUUID(), text: steeringText };
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const submitted = await post(`${requestPath}/supplement`, input);
        expect(submitted.status).toBe(200);
        expect(await submitted.json()).toMatchObject({ request: { request_id: requestId, state: "running" } });
      }
      expect(await readQueueSnapshot()).toContain('"input_queue":{"steering":1,"follow_up":0}');
      expect(local.state.callCount).toBe(4);
      releasePreview();
      const stream = await pendingStream;
      expect(stream).toContain('"activity":"conversation"');
      expect(stream).toContain('"activity":"documents"');
      expect(stream).toContain('"type":"delta"');
      expect(stream).toContain('"type":"done"');
      expect(stream).not.toContain("om_gate03_rehearsal_schedule");
      expect(stream).not.toContain("GATE03-STEERING-");
      expect(await (await connect()).text()).toContain("合成邮件预览已准备。请从下方结果打开最终预览。");
      expect(local.state.callCount).toBe(5);
      const agentStatus = host.status().agent;
      expect(agentStatus).toEqual({
        requests: 1,
        requestsWithRun: 1,
        recent: [{ state: "settled", streamConnections: 7, firstText: { event: "delta", elapsedMs: expect.any(Number) } }],
      });
      expect(JSON.stringify(agentStatus)).not.toMatch(/GATE03-STEERING-|合成邮件预览已准备|request_/u);

      const sourcePath = `${requestPath}/group-message/1`;
      expect(await (await get(requestPath)).json()).toMatchObject({
        request: {
          state: "settled",
          model_settings: settings,
          group_message_sources: [{ group_title: "GATE-03 联合验收群", href: sourcePath }],
          document_sources: [{ title: "GATE-03 合成排期说明" }],
          artifacts: expect.arrayContaining([
            expect.objectContaining({ kind: "email_draft", revision: 2 }),
            expect.objectContaining({ kind: "action_preview" }),
          ]),
        },
      });
      const detailHtml = await (await get(`${requestPath}/page`)).text();
      expect(detailHtml).toContain(`href="${sourcePath}"`);
      const completed = stream.split("\n")
        .filter((line) => line.startsWith("data: "))
        .map((line) => JSON.parse(line.slice(6)) as { type: string; results_html?: string })
        .find((event) => event.type === "done");
      expect(completed?.results_html).toContain(`href="${sourcePath}"`);
      expect(completed?.results_html).toContain("打开最终预览");
      expect(completed?.results_html).not.toContain("请按新日期更新草稿");
      expect(detailHtml).toContain(`<div id="pi-agent-results">${completed?.results_html}</div>`);
      const source = await get(sourcePath);
      expect(source.status).toBe(200);
      const sourceHtml = await source.text();
      expect(sourceHtml).toContain("项目说明的提交时间从周五改到周六，请按新日期更新草稿。");
      expect(sourceHtml).toContain(`href="${requestPath}/page"`);
      expect(sourceHtml).toContain("提交说明.txt");
      const resourcePath = `${sourcePath}/resources/0`;
      expect(sourceHtml).toContain(`href="${resourcePath}"`);
      const resource = await get(resourcePath);
      expect(resource.status).toBe(200);
      expect(resource.headers.get("content-type")).toBe("text/plain; charset=utf-8");
      expect(resource.headers.get("content-disposition")).toContain(
        "inline",
      );
      expect(await resource.text()).toBe("GATE03-GROUP-RESOURCE-CONTENT");
      const image = await get(`${sourcePath}/resources/1`);
      expect(image.headers.get("content-type")).toBe("image/png");
      const png = Buffer.from(await image.arrayBuffer());
      expect(png.readUInt32BE(16)).toBeGreaterThan(320);
      const output = await get(`${requestPath}/output/1`);
      expect(output.headers.get("content-type")).toBe("image/png");
      expect(Buffer.from(await output.arrayBuffer())).toEqual(png);
      const emailPage = detailHtml.match(/href="(\/mobile\/plans\/[^"/]+\/page)"/u)?.[1];
      if (emailPage === undefined) throw new Error("missing rehearsal email preview");
      const emailPreview = await (await get(emailPage)).text();
      expect(emailPreview).toContain("recipient@example.test");
      expect(emailPreview).toContain("周六北京时间 18:00 前提交项目说明。");

      const steeringFollowup = "request_rehearsal_steering_followup";
      local.setResponses([({ messages }) => {
        const userMessages = messages.filter(({ role }) => role === "user");
        expect(userMessages.filter((message) => JSON.stringify(message).includes(steeringText))).toHaveLength(1);
        expect(JSON.stringify(userMessages)).not.toContain(withdrawnText);
        return fauxAssistantMessage("最终预览可以从上一轮结果打开。");
      }]);
      expect((await post("/mobile/agent", {
        request_id: steeringFollowup, parent_request_id: requestId, input: "接着说说怎么进入预览。",
      })).status).toBe(200);
      expect(await (await get(`/mobile/agent/${steeringFollowup}/events`)).text())
        .toContain("最终预览可以从上一轮结果打开。");

      const budgetPath = "/mobile/agent/request_rehearsal_budget";
      const csv = "事项,金额\n收入,150\n支出,-25\n";
      let budgetFile: string;
      local.setResponses([
        fauxAssistantMessage([fauxToolCall("search_private_pc_files", {
          relative_path: "财务/合成预算.csv",
        })], { stopReason: "toolUse" }),
        (context) => {
          const tool = context.messages.findLast((message) => message.role === "toolResult");
          const result = tool?.content.find((item) => item.type === "text");
          if (result?.type !== "text") throw new Error("missing synthetic budget search result");
          const { matches } = JSON.parse(result.text) as { matches: { name: string; file_id: string }[] };
          expect(matches.map((file) => file.name)).toEqual(["合成预算.csv"]);
          budgetFile = matches[0]!.file_id;
          return fauxAssistantMessage([fauxToolCall("use_private_pc_file", {
            operation: "read", file_id: budgetFile,
          })], { stopReason: "toolUse" });
        },
        (context) => {
          expect(JSON.stringify(context.messages)).toContain("支出,-25");
          return fauxAssistantMessage([fauxToolCall("use_private_pc_file", {
            operation: "attach", file_id: budgetFile,
          })], { stopReason: "toolUse" });
        },
        fauxAssistantMessage([fauxToolCall("render_private_chart", {
          title: "合成预算图", unit: "元", points: [{ label: "收入", value: 150 }, { label: "支出", value: -25 }],
        })], { stopReason: "toolUse" }),
        fauxAssistantMessage([fauxToolCall("write_private_workbook", {
          name: "合成预算汇总.xlsx", sheets: [
            { name: "预算", rows: [["事项", "金额"], ["收入", 150], ["支出", -25]], header_row: true },
            { name: "备注", rows: [["合成数据"]] },
          ],
        })], { stopReason: "toolUse" }),
        fauxAssistantMessage([fauxToolCall("prepare_private_email_action", {
          to: ["recipient@example.test"],
          subject: "GATE-03 合成预算附件预览",
          body: "附上这次整理的工作簿和手机上传的原件。",
          request_attachments: [
            { kind: "file", index: 1, name: "手机预算备注.txt" },
            { kind: "file", index: 2, name: "续传原件.txt" },
            { kind: "image", index: 1 },
            { kind: "output", index: 3, name: "合成预算汇总.xlsx" },
          ],
        })], { stopReason: "toolUse" }),
        fauxAssistantMessage("预算余额为 **125 元**，原件和汇总已附上。"),
      ]);
      const mobileNote = "SYNTHETIC-PHONE-NOTE-DATA";
      const chunk = "SYNTHETIC-MAIL-CHUNK";
      const uploadId = randomUUID();
      const uploadPath = `${budgetPath}/uploads/${uploadId}`;
      expect((await post(uploadPath, {
        name: "续传原件.txt", mime_type: "text/plain", byte_length: Buffer.byteLength(chunk),
        chunks: [createHash("sha256").update(chunk).digest("hex")],
      })).status).toBe(200);
      expect((await host.handle(new Request(ORIGIN + uploadPath + "?offset=0", {
        method: "PUT", headers: { cookie, origin: ORIGIN, [MOBILE_CSRF_HEADER]: csrf, "content-type": "application/octet-stream" },
        body: chunk,
      }), PEER)).status).toBe(200);
      const form = new FormData();
      form.set("request_id", "request_rehearsal_budget");
      form.set("input", "查找演练资料里的合成预算，制作图表和工作簿。准备发给 recipient@example.test 的邮件预览，附上新工作簿、手机上传的备注、续传原件和图片。");
      form.append("files", new Blob([mobileNote], { type: "text/plain" }), "手机预算备注.txt");
      form.append("images", new Blob([Uint8Array.from(png)], { type: "image/png" }), "预算示意.png");
      form.append("upload_ids", uploadId);
      expect((await host.handle(new Request(ORIGIN + "/mobile/agent", {
        method: "POST", headers: { cookie, origin: ORIGIN, [MOBILE_CSRF_HEADER]: csrf }, body: form,
      }), PEER)).status).toBe(200);
      const budgetStream = await (await get(`${budgetPath}/events`)).text();
      expect(budgetStream).toContain("<strong>125 元</strong>");
      expect(budgetStream).toContain('"results_html"');
      expect(budgetStream).not.toContain("支出,-25");
      expect(budgetStream).not.toContain(mobileNote);
      const budgetPreviewLink = budgetStream.match(/href=\\"(\/mobile\/plans\/[^\\"/]+\/page)\\"/u)?.[1];
      if (budgetPreviewLink === undefined) throw new Error("missing attachment send preview");
      const budgetPreview = await (await get(budgetPreviewLink)).text();
      expect(budgetPreview).toContain("GATE-03 合成预算附件预览");
      expect(budgetPreview).toContain("手机预算备注.txt");
      expect(budgetPreview).toContain("续传原件.txt");
      expect(budgetPreview).toContain("原图-1.png");
      expect(budgetPreview).toContain("合成预算汇总.xlsx");
      expect(budgetPreview).not.toContain(mobileNote);
      expect(budgetPreview).not.toContain(chunk);
      expect(host.status().sends).toBe(0);
      expect(await (await get(`${budgetPath}/output/1`)).text()).toBe(csv);
      const csvPreview = await get(`${budgetPath}/output/1/preview?header=1&row=3&column=2`);
      expect(csvPreview.status).toBe(200);
      expect(csvPreview.headers.get("content-security-policy")).toContain("form-action 'self'");
      const csvHtml = await csvPreview.text();
      expect(csvHtml).toContain('name="header" value="1"');
      expect(csvHtml).toContain('name="row" value="3"');
      expect(csvHtml).toContain('<th scope="row">3</th><td>-25</td>');
      expect((await get(`${budgetPath}/output/2`)).headers.get("content-type")).toBe("image/png");
      const worksheet = await get(`${budgetPath}/output/3/preview?section=2`);
      expect(worksheet.status).toBe(200);
      expect(await worksheet.text()).toContain("合成数据");
      expect((await get(`${budgetPath}/continue`)).status).toBe(200);

      const budgetNote = "合成预算复核：保留支出记录。";
      local.setResponses([
        (context) => {
          expect(JSON.stringify(context.messages)).toContain("支出,-25");
          return fauxAssistantMessage([fauxToolCall("use_previous_attachment", {
            turn: 1, source: "output", index: 1, operation: "attach",
          })], { stopReason: "toolUse" });
        },
        fauxAssistantMessage([fauxToolCall("write_private_output", {
          name: "复核备注.txt", content: budgetNote,
        })], { stopReason: "toolUse" }),
        fauxAssistantMessage("已从同一任务附回原预算。"),
      ]);
      const followPath = "/mobile/agent/request_rehearsal_budget_follow";
      expect((await post("/mobile/agent", {
        request_id: "request_rehearsal_budget_follow", parent_request_id: "request_rehearsal_budget",
        input: "接着刚才的预算，再附一次原件。",
      })).status).toBe(200);
      expect(await (await get(`${followPath}/events`)).text()).toContain("已从同一任务附回原预算");
      expect(await (await get(`${followPath}/output/1`)).text()).toBe(csv);

      local.setResponses([
        (context) => {
          const messages = JSON.stringify(context.messages);
          expect(messages).toContain("已从同一任务附回原预算");
          expect(messages).not.toContain("请按新日期更新草稿");
          return fauxAssistantMessage([fauxToolCall("use_previous_attachment", {
            turn: 1, source: "output", index: 2, operation: "attach",
          })], { stopReason: "toolUse" });
        },
        fauxAssistantMessage("已附上预算复核备注。"),
      ]);
      const revisitBody = {
        request_id: "request_rehearsal_budget_revisit",
        parent_request_id: "request_rehearsal_budget",
        input: "接着处理预算，附上最新的复核备注。",
      };
      const revisitPath = `/mobile/agent/${revisitBody.request_id}`;
      expect((await post("/mobile/agent", revisitBody)).status).toBe(200);
      await vi.waitFor(async () => {
        expect(await (await get(revisitPath)).json()).toMatchObject({ request: { state: "settled" } });
      }, { timeout: 5_000 });
      const lateStream = await (await get(`${revisitPath}/events`)).text();
      expect(lateStream).toContain("已附上预算复核备注");
      expect(lateStream).not.toContain('"type":"delta"');
      expect(host.status().agent).toMatchObject({
        requests: 5,
        requestsWithRun: 5,
        recent: expect.arrayContaining([{
          state: "settled", streamConnections: 1, firstText: { event: "done", elapsedMs: expect.any(Number) },
        }]),
      });
      expect(await (await get(`${revisitPath}/output/1`)).text()).toBe(budgetNote);
      const revisitThread = await get(`${revisitPath}/thread`);
      expect(revisitThread.status).toBe(200);
      expect(await revisitThread.json()).toMatchObject({ thread: { turns: [
        { request_id: "request_rehearsal_budget" },
        { request_id: "request_rehearsal_budget_follow" },
        { request_id: revisitBody.request_id },
      ] } });
      expect((await post("/mobile/agent", revisitBody)).status).toBe(200);
      const originalThread = await get(`${budgetPath}/thread`);
      expect(originalThread.status).toBe(200);
      expect(await originalThread.json()).toMatchObject({ thread: {
        turns: [{ request_id: "request_rehearsal_budget" }],
      } });
      expect(host.status()).toMatchObject({
        sends: 0, queries: 0, messageReplies: 0, agent: { requests: 5, requestsWithRun: 5 },
      });

      const home = await (await get("/mobile")).text();
      const messagePage = home.match(/href="(\/mobile\/message\/plans\/[^"/]+\/page)"/u)?.[1];
      const coursePage = home.match(/href="(\/mobile\/course-submission\/plans\/[^"/]+\/page)"/u)?.[1];
      if (messagePage === undefined || coursePage === undefined) {
        throw new Error("missing rehearsal pages on the workbench");
      }
      expect((await host.handle(new Request(ORIGIN + coursePage), PEER)).status).toBe(401);
      const message = await (await get(messagePage)).text();
      expect(message).toContain("gate03-original-message");
      expect(message).toContain("收到，周六提交合成项目说明。");
      const course = await (await get(coursePage)).text();
      expect(course).toContain("GATE-03 合成课程作业");
      expect(course).toContain("rehearsal-course.txt");
      expect(course).toContain("提交回执");
      expect(course).toContain("提交结果待核验");
      expect(course).toContain('data-reconcile data-ledger="course_submission"');
      expect(course).not.toMatch(/id="pi-(?:approve|dispatch)"/u);
      expect((await post(coursePage.replace(/\/page$/u, "/dispatch"), {})).status).toBe(404);
      const ledger = await (await get("/mobile/ledger")).text();
      const courseReceiptLink = ledger.match(/href="(\/mobile\/ledger\/course_submission\/[^"/]+\/page)"/u)?.[1];
      if (courseReceiptLink === undefined) throw new Error("missing course receipt link");
      expect(await (await get(courseReceiptLink)).text()).toContain("GATE-03 合成课程作业");
      const reviewQuery = "period=weekly&purpose=context_use&limit_per_source=1&sources=actions&action_types=course.submit&action_types=course.resubmit";
      const reviewApi = `/mobile/review?${reviewQuery}`;
      const reviewPage = `/mobile/review/page?${reviewQuery}`;
      expect(await (await get(reviewApi)).json()).toMatchObject({ review: { sources: [{
        source: "actions", total: 1, entries: [{ action_type: "course.submit", execution_state: "unknown",
          verification: "inconclusive", needs_attention: true }],
      }] } });
      expect(host.status().courseReadbacks).toBe(0);
      const courseRecord = coursePage.split("/").at(-2);
      const query = { ledger: "course_submission", record_id: courseRecord };
      const courseCheck = await post("/mobile/ledger/reconcile", query, "course-submission-plan");
      expect(courseCheck.status).toBe(200);
      const courseResult = await courseCheck.json() as { result: unknown; plan_html: string };
      expect(courseResult).toMatchObject({ result: {
        ledger: "course_submission", record_id: courseRecord, state: "succeeded", verification: "verified",
      } });
      expect(JSON.stringify(courseResult)).not.toContain("gate03-synthetic-course-submission");
      expect(courseResult.plan_html).toContain("提交已核验");
      expect(courseResult.plan_html).not.toContain('data-reconcile data-ledger="course_submission"');
      expect(await (await get(courseReceiptLink)).text()).toContain("提交已核验");
      expect(await (await get("/mobile/ledger")).text()).not.toContain(courseReceiptLink);
      expect(await (await post("/mobile/ledger/reconcile", query)).json()).toEqual({ result: courseResult.result });

      local.setResponses([
        fauxAssistantMessage([fauxToolCall("get_private_review", {
          period: "weekly", action_types: ["course.submit", "course.resubmit"], limit_per_source: 1,
        }, { id: "course-review" })], { stopReason: "toolUse" }),
        (context) => {
          const receipt = context.messages.find((message) => message.role === "toolResult" && message.toolCallId === "course-review");
          const result = receipt?.role === "toolResult"
            ? receipt.content.find((content) => content.type === "text")?.text
            : undefined;
          if (result === undefined) throw new Error("missing course review tool result");
          expect(JSON.parse(result)).toMatchObject({
            sources: [{ source: "actions", total: 1, entries: [{ action_type: "course.submit",
              execution_state: "succeeded", verification: "verified", needs_attention: false }] }],
            open_path: reviewPage,
          });
          expect(result).not.toContain(courseRecord);
          expect(result).not.toContain("gate03-synthetic-course-submission");
          return fauxAssistantMessage(`这次提交已核验。[查看提交回顾](${reviewPage})`);
        },
      ]);
      const reviewRequest = "request_rehearsal_course_review";
      expect((await post("/mobile/agent", {
        request_id: reviewRequest, input: "最近一次作业提交核验了吗？",
      })).status).toBe(200);
      expect(await (await get(`/mobile/agent/${reviewRequest}/events`)).text()).toContain("这次提交已核验");
      const answer = await (await get(`/mobile/agent/${reviewRequest}/page`)).text();
      expect(answer).toContain(`href="${reviewPage.replaceAll("&", "&amp;")}">查看提交回顾`);
      const filteredReview = await (await get(reviewPage)).text();
      expect(filteredReview).toContain(`href="${courseReceiptLink}"`);
      expect(filteredReview).not.toContain('href="/mobile/ledger/message_send/');
      expect(host.status()).toMatchObject({ sends: 0, messageReplies: 0, courseReadbacks: 1 });

      let chosenCourseId: string;
      local.setResponses([
        fauxAssistantMessage([fauxToolCall("read_private_courses", { operation: "courses", limit: 5 })],
          { stopReason: "toolUse" }),
        (context) => {
          const text = context.messages.findLast((entry) => entry.role === "toolResult")
            ?.content.find((part) => part.type === "text")?.text;
          const page = JSON.parse(text ?? "null") as { courses: { course_id: string; name: string }[] };
          expect(page.courses[0]?.name).toBe("GATE-03 合成课程");
          chosenCourseId = page.courses[0]!.course_id;
          return fauxAssistantMessage([fauxToolCall("read_private_courses", {
            operation: "assignments", course_id: chosenCourseId, limit: 3,
          })], { stopReason: "toolUse" });
        },
        (context) => {
          const text = context.messages.findLast((entry) => entry.role === "toolResult")
            ?.content.find((part) => part.type === "text")?.text;
          const page = JSON.parse(text ?? "null") as {
            assignments: { assignment_id: string; name: string; due_at: string }[];
          };
          expect(page.assignments[0]).toMatchObject({ name: "GATE-03 合成课程作业", due_at: expect.any(String) });
          return fauxAssistantMessage([fauxToolCall("read_private_courses", {
            operation: "submission", course_id: chosenCourseId, assignment_id: page.assignments[0]!.assignment_id,
          })], { stopReason: "toolUse" });
        },
        (context) => {
          const text = context.messages.findLast((entry) => entry.role === "toolResult")
            ?.content.find((part) => part.type === "text")?.text;
          expect(JSON.parse(text ?? "null")).toMatchObject({ workflow_state: "submitted" });
          expect(text).not.toContain("gate03-synthetic-course-submission");
          return fauxAssistantMessage("已查到作业截止时间，平台显示已提交。");
        },
      ]);
      const courseRequest = "request_rehearsal_course_lookup";
      expect((await post("/mobile/agent", {
        request_id: courseRequest, input: "查一下合成课程作业什么时候截止，我交了吗？",
      })).status).toBe(200);
      expect(await (await get(`/mobile/agent/${courseRequest}/events`)).text()).toContain("平台显示已提交");
      expect(host.status()).toMatchObject({ sends: 0, messageReplies: 0, courseReadbacks: 2 });

      const sample = join(root, "rehearsal-video.mp4");
      if (ffmpegPath !== undefined) {
        execFileSync(ffmpegPath, [
          "-v", "error", "-f", "lavfi", "-i", "color=blue:s=96x48:d=1:r=10",
          "-c:v", "mpeg4", "-f", "mp4", sample,
        ], { env: {}, windowsHide: true, timeout: 10_000 });
      }
      const clip = ffmpegPath === undefined ? Buffer.from("SYNTHETIC-VIDEO") : readFileSync(sample);
      const videoRequest = "request_rehearsal_video";
      const videoPath = `/mobile/agent/${videoRequest}`;
      local.setResponses([
        fauxAssistantMessage([fauxToolCall("read_private_attachment", { index: 1, video_time_ms: 300, attach_frame: true })],
          { stopReason: "toolUse" }),
        (context) => {
          const result = context.messages.findLast((entry) => entry.role === "toolResult");
          const text = result?.content.find((part) => part.type === "text");
          expect(JSON.parse(text?.text ?? "null")).toMatchObject({
            status: ffmpegPath === undefined ? "decoder_unavailable" : "attached",
          });
          return fauxAssistantMessage(ffmpegPath === undefined ? "本机视频解码程序暂不可用。" : "已附上视频画面。");
        },
      ]);
      expect((await post("/mobile/agent", {
        request_id: videoRequest, input: "附上演练视频 0.3 秒的画面。",
        files: [{ name: "合成视频.mp4", mime_type: "video/mp4", data: clip.toString("base64") }],
      })).status).toBe(200);
      const videoEvents = await (await get(`${videoPath}/events`)).text();
      expect(videoEvents).toContain(ffmpegPath === undefined ? "本机视频解码程序暂不可用" : "已附上视频画面");
      if (ffmpegPath !== undefined) {
        expect((await get(`${videoPath}/output/1`)).headers.get("content-type")).toBe("image/png");
        expect(await (await get(`${videoPath}/page`)).text()).toContain("合成视频.mp4 · 0.3 秒.png");
      }

      const messagePath = messagePage.replace(/\/page$/u, "");
      const challenge = await post(messagePath + "/challenge", {});
      expect(challenge.status).toBe(200);
      const { preview } = await challenge.json() as {
        preview: { challenge_id: string; plan_revision: number; confirmation: string };
      };
      const approved = await post(messagePath + "/approve", {
        challenge_id: preview.challenge_id,
        expected_revision: preview.plan_revision,
        confirmation: preview.confirmation,
      }, "message-plan");
      expect(approved.status).toBe(200);
      const messageApproval = await approved.json() as {
        approval: { plan_id: string; revision: number }; plan_html: string;
      };
      expect(messageApproval).toMatchObject({
        approval: { plan_id: expect.any(String), revision: 2 },
        plan_html: expect.stringContaining('id="pi-dispatch"'),
      });
      expect(host.status()).toMatchObject({ sends: 0, messageReplies: 0 });
      const dispatchInput = {
        expected_revision: messageApproval.approval.revision,
      };
      const dispatched = await post(messagePath + "/dispatch", dispatchInput, "message-plan");
      expect({ status: dispatched.status, result: await dispatched.json() }).toMatchObject({
        status: 200,
        result: {
          dispatch: { state: "succeeded", verification: "unverified" },
          plan_html: expect.stringContaining('data-reconcile data-ledger="message_send"'),
        },
      });
      expect((await post(messagePath + "/dispatch", dispatchInput)).status).toBe(409);
      expect(host.status()).toMatchObject({ sends: 0, queries: 0, messageReplies: 1, messageQueries: 1 });
      const messageCheck = await post("/mobile/ledger/reconcile", {
        ledger: "message_send", record_id: messageApproval.approval.plan_id,
      }, "message-plan");
      expect(messageCheck.status).toBe(200);
      expect(await messageCheck.json()).toMatchObject({
        result: { state: "succeeded", verification: "verified" },
        plan_html: expect.stringContaining("已核验"),
      });
      expect(host.status()).toMatchObject({ messageReplies: 1, messageQueries: 2 });

      const emailPath = emailPage.replace(/\/page$/u, "");
      const emailChallenge = await post(`${emailPath}/challenge`, {});
      expect(emailChallenge.status).toBe(200);
      const { preview: emailApprovalPreview } = await emailChallenge.json() as {
        preview: { challenge_id: string; plan_revision: number; confirmation: string };
      };
      const emailApproval = await post(`${emailPath}/approve`, {
        challenge_id: emailApprovalPreview.challenge_id,
        expected_revision: emailApprovalPreview.plan_revision,
        confirmation: emailApprovalPreview.confirmation,
      }, "email-plan");
      expect(emailApproval.status).toBe(200);
      const { approval: emailApproved, plan_html: approvedEmailPage } = await emailApproval.json() as {
        approval: { approval_id: string; plan_id: string }; plan_html: string;
      };
      expect(approvedEmailPage).toContain('id="pi-dispatch"');
      expect(host.status()).toMatchObject({ sends: 0, queries: 0 });
      const emailDispatchInput = {
        approval_id: emailApproved.approval_id,
        expected_revision: Number(approvedEmailPage.match(/name="pi-plan-revision" content="(\d+)"/u)?.[1]),
      };
      const emailDispatch = await post(`${emailPath}/dispatch`, emailDispatchInput, "email-plan");
      expect({ status: emailDispatch.status, body: await emailDispatch.json() }).toMatchObject({
        status: 200, body: {
          dispatch: { receipt_state: "unknown" },
          plan_html: expect.stringContaining('id="pi-email-receipt"'),
        },
      });
      expect((await post(`${emailPath}/dispatch`, emailDispatchInput)).status).toBe(409);
      const emailCheck = await post("/mobile/ledger/reconcile", {
        ledger: "email_action", record_id: emailApproved.plan_id,
      }, "email-plan");
      expect(emailCheck.status).toBe(200);
      expect(await emailCheck.json()).toMatchObject({
        result: { state: "succeeded", verification: "verified" },
        plan_html: expect.stringContaining('id="pi-email-plan-state" class="mobile-state">已核验'),
      });
      expect(host.status()).toMatchObject({ sends: 1, queries: 1, execution: "succeeded", verification: "verified", queriesMatchSend: true });
      expect(host.revoke()).toBe(true);
      expect((await login(PEER)).status).toBe(403);
      const revokedSource = await get(sourcePath);
      expect(revokedSource.status).toBe(403);
      expect(await revokedSource.text()).not.toContain("请按新日期更新草稿。");
      expect((await get(`${requestPath}/output/1`)).status).toBe(403);
      expect((await get(`${followPath}/output/1`)).status).toBe(403);
      expect((await get(messagePage)).status).toBe(403);
      expect((await get(coursePage)).status).toBe(403);
    } finally {
      releaseProvider();
      releasePreview();
      await host.close();
    }
    expect(existsSync(profile.auth_path)).toBe(false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("GATE-03 phone request streams Pi results and sends its revised synthetic draft once", async () => {
  const root = mkdtempSync(join(tmpdir(), "pi-gate03-mobile-pi-"));
  try {
    const publicCwd = join(root, "public-cwd");
    const privateCwd = join(root, "private-cwd");
    const publicSessions = join(root, "public-sessions");
    const publicAgent = join(root, "public-agent");
    const privateAgent = join(root, "private-agent");
    for (const directory of [
      publicCwd,
      privateCwd,
      publicSessions,
      publicAgent,
      privateAgent,
    ]) {
      mkdirSync(directory, { recursive: true });
    }

    const runtime = await ModelRuntime.create({
      authPath: join(root, "auth.json"),
      modelsPath: null,
      refreshOnCreate: false,
    });
    const cloud = fauxProvider({
      api: "faux-cloud",
      provider: "gate03-cloud",
      models: [{ id: "gate03-cloud-model" }],
    });
    const local = fauxProvider({
      api: "faux-local",
      provider: "gate03-local",
      models: [{ id: "gate03-local-model", input: ["text", "image"] }],
    });
    runtime.registerNativeProvider(cloud.provider);
    runtime.registerNativeProvider(local.provider);
    const screenshot = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
    const conversationReader = new FakeConversationReader({
      conversations: [{
        conversation_id: "oc_gate03_project",
        title: "GATE-03 项目群",
        kind: "group",
        updated_at: "2026-11-20T09:30:00.000Z",
      }],
      messages: [{
        conversation_id: "oc_gate03_project",
        message_id: "om_gate03_submit",
        sent_at: "2026-11-20T09:00:00.000Z",
        sender_label: "合成同学",
        content: "提交日期改到周五下午。",
        resources: [
          { kind: "file", name: "提交说明.txt", mime_type: "text/plain",
            data: new TextEncoder().encode("GATE03-GROUP-RESOURCE-CONTENT") },
          { kind: "image", name: "排期截屏.png", mime_type: "image/png", data: Buffer.from(screenshot, "base64") },
        ],
      }],
    });
    const resourceReads = vi.spyOn(conversationReader, "readMessageResource");
    const readGroup = conversationReader.readConversation.bind(conversationReader);
    vi.spyOn(conversationReader, "readConversation").mockImplementation(async (input) => {
      const page = await readGroup(input);
      return { ...page, messages: page.messages.map((message) => ({ ...message, document_urls: [DOCUMENT_URL] })) };
    });
    let releaseStream: () => void = () => undefined;
    const streamReady = new Promise<void>((resolve) => {
      releaseStream = resolve;
    });
    const listConversations = conversationReader.listConversations.bind(conversationReader);
    vi.spyOn(conversationReader, "listConversations").mockImplementationOnce(async () => {
      await streamReady;
      return listConversations();
    });
    const cloudDocumentReader = new FakeCloudDocumentReader({
      origin: "https://docs.example.test",
      documents: [{
        document_id: "gate03_project_plan",
        url: DOCUMENT_URL,
        title: "GATE-03 合成项目资料",
        content: "项目资料：周五下午提交，负责人是合成同学。",
        revision: 1,
        observed_at: "2026-11-20T09:30:00.000Z",
      }],
    });
    const toolResults: string[] = [];
    local.setResponses([
      fauxAssistantMessage(
        [
          fauxToolCall(
            "list_feishu_groups",
            { query: "GATE-03" },
            { id: "gate03-groups" },
          ),
          fauxToolCall(
            "search_feishu_group_messages",
            {
              query: "提交",
              groups: ["GATE-03 项目群"],
              start_at: "2026-11-20T00:00:00.000Z",
              end_at: "2026-11-20T10:00:00.000Z",
            },
            { id: "gate03-messages" },
          ),
          fauxToolCall(
            "read_feishu_group_messages",
            {
              group_id: "oc_gate03_project",
              start_at: "2026-11-20T00:00:00.000Z",
              end_at: "2026-11-20T10:00:00.000Z",
              limit: 20,
            },
            { id: "gate03-group-context" },
          ),
          fauxToolCall(
            "search_feishu_documents",
            { query: "GATE-03", limit: 5 },
            { id: "gate03-document-search" },
          ),
          fauxToolCall(
            "read_feishu_document",
            { document_id: "gate03_project_plan" },
            { id: "gate03-document" },
          ),
          fauxToolCall(
            "get_my_workbench",
            {},
            { id: "gate03-workbench" },
          ),
          fauxToolCall(
            "get_my_pi_activity",
            { include_recent: true, limit: 5 },
            { id: "gate03-pi-activity" },
          ),
          fauxToolCall(
            "search_private_workspace",
            { query: "课程提交", limit: 5 },
            { id: "gate03-private-search" },
          ),
          fauxToolCall(
            "capture_private_inbox_item",
            {
              content:
                "GATE03-PI-CAPTURE：周五前整理合成项目材料并确认提交。",
            },
            { id: "gate03-private-inbox" },
          ),
          fauxToolCall(
            "propose_private_fact",
            {
              kind: "preference",
              value: "GATE03-PI-FACT：偏好周五上午整理项目材料。",
            },
            { id: "gate03-private-fact" },
          ),
          fauxToolCall(
            "search_private_workspace",
            { query: "GATE03-PI-FACT", limit: 5 },
            { id: "gate03-private-fact-search" },
          ),
          fauxToolCall(
            "manage_private_fact",
            {
              operation: "confirm",
              target: {
                fact_kind: "preference",
                match_text: "GATE03-PI-FACT",
              },
            },
            { id: "gate03-private-fact-manage" },
          ),
          fauxToolCall(
            "propose_private_commitment",
            {
              title: "GATE03-PI-COMMITMENT：周五提交项目报告",
              kind: "coursework",
              due_at: "2026-11-27T10:00:00.000Z",
              due_timezone: "Asia/Shanghai",
              next_action_text: "GATE03-PI-COMMITMENT-NEXT：完成最终检查",
              project_name: "GATE03-PI-COMMITMENT-PROJECT：合成课程",
            },
            { id: "gate03-private-commitment" },
          ),
          fauxToolCall(
            "search_private_workspace",
            { query: "GATE03-PI-COMMITMENT", limit: 5 },
            { id: "gate03-private-commitment-search" },
          ),
          fauxToolCall(
            "manage_private_commitment",
            {
              operation: "confirm",
              target: {
                title: "GATE03-PI-COMMITMENT：周五提交项目报告",
                due_at: "2026-11-27T10:00:00.000Z",
              },
            },
            { id: "gate03-private-commitment-manage" },
          ),
          fauxToolCall(
            "prepare_private_email_draft",
            {
              to: [DRAFT_RECIPIENT],
              subject: DRAFT_SUBJECT,
              body: DRAFT_BODY,
            },
            { id: "gate03-private-email-draft" },
          ),
          fauxToolCall(
            "manage_private_email_draft",
            {
              operation: "revise",
              target: { match_text: "周五提交项目说明" },
              changes: {
                subject: REVISED_DRAFT_SUBJECT,
                body: REVISED_DRAFT_BODY,
              },
            },
            { id: "gate03-private-email-draft-revise" },
          ),
          fauxToolCall(
            "prepare_private_email_action",
            {
              target: { match_text: "改到周六提交项目说明" },
            },
            { id: "gate03-private-email-action" },
          ),
          fauxToolCall(
            "get_private_review",
            {
              period: "daily",
              sources: ["commitments", "inbox", "actions", "facts"],
              limit_per_source: 5,
            },
            { id: "gate03-private-review" },
          ),
        ],
        { stopReason: "toolUse" },
      ),
      (context) => {
        for (const message of context.messages) {
          if (message.role !== "toolResult") continue;
          toolResults.push(
            message.content
              .flatMap((block) => block.type === "text" ? [block.text] : [])
              .join("\n"),
          );
        }
        expect(resourceReads).not.toHaveBeenCalled();
        expect(toolResults.join("\n")).not.toContain("GATE03-GROUP-RESOURCE-CONTENT");
        const source = { group_id: "oc_gate03_project", message_id: "om_gate03_submit" };
        return fauxAssistantMessage([
          fauxToolCall("read_feishu_group_attachment", { ...source, message_id: "om_unseen", resource_index: 0 }, { id: "unseen-group-file" }),
          fauxToolCall("read_feishu_group_attachment", { ...source, resource_index: 0 }, { id: "read-group-file" }),
          fauxToolCall("read_feishu_group_attachment", { ...source, resource_index: 1 }, { id: "read-group-image" }),
          fauxToolCall("read_feishu_group_attachment", { ...source, resource_index: 1, operation: "attach" }, { id: "attach-group-image" }),
        ], { stopReason: "toolUse" });
      },
      (context) => {
        const results = context.messages.filter((message) => message.role === "toolResult");
        expect(results.find(({ toolCallId }) => toolCallId === "unseen-group-file")).toMatchObject({ isError: true });
        expect(results.find(({ toolCallId }) => toolCallId === "read-group-file")?.content)
          .toContainEqual({ type: "text", text: expect.stringContaining("GATE03-GROUP-RESOURCE-CONTENT") });
        expect(results.find(({ toolCallId }) => toolCallId === "read-group-image")?.content)
          .toContainEqual({ type: "image", data: screenshot, mimeType: "image/png" });
        expect(resourceReads).toHaveBeenCalledTimes(3);
        return fauxAssistantMessage(
          "GATE03-PI-PHONE-RESPONSE：项目群和资料都确认周五下午提交，另有一封邮件草稿和发送预览待批准。",
        );
      },
    ]);

    const laneSessions = new PiLaneSessionFactory({
      public: {
        profile_id: "gate03-public-profile",
        cwd: publicCwd,
        agent_dir: publicAgent,
        session_dir: publicSessions,
        runtime,
        model: cloud.getModel() as unknown as Model<never>,
      },
      private: {
        profile_id: "gate03-private-profile",
        cwd: privateCwd,
        agent_dir: privateAgent,
        runtime,
        model: local.getModel() as unknown as Model<never>,
        local_provider_id: "gate03-local",
      },
    });
    const host = createSyntheticMobileHost(
      {
        origin: ORIGIN,
        rp_id: "workbench.example.test",
        bind_host: "127.0.0.1",
        port: 8443,
        cert_path: resolve(root, "cert.pem"),
        key_path: resolve(root, "key.pem"),
      },
      new SystemClock(),
      {
        tailscalePeer: PEER,
        scenario: "unknown-after-send",
        laneSessions,
        conversationReader,
        cloudDocumentReader,
        workspaceSearchFixture:
          "GATE-03 课程提交记录：周五下午提交项目报告。",
      },
    );

    try {
      const login = await host.handle(
        new Request(`${ORIGIN}/mobile/tailscale/session`, {
          method: "POST",
          headers: { origin: ORIGIN },
        }),
        PEER,
      );
      expect(login.status).toBe(200);
      const cookie = login.headers.get("set-cookie")?.split(";", 1)[0];
      if (cookie === undefined) throw new Error("missing mobile session cookie");

      const home = await host.handle(
        new Request(`${ORIGIN}/mobile`, { headers: { cookie } }),
        PEER,
      );
      const homeHtml = await home.text();
      expect(homeHtml).toContain("开始对话");
      const csrf = homeHtml.match(
        /name="pi-csrf" content="([^"]+)"/u,
      )?.[1];
      if (csrf === undefined) throw new Error("missing mobile CSRF token");

      const form = await host.handle(
        new Request(`${ORIGIN}/mobile/agent/page`, {
          headers: { cookie },
        }),
        PEER,
      );
      const formHtml = await form.text();
      const requestId = formHtml.match(
        /id="pi-agent-request-id" type="hidden" value="([^"]+)"/u,
      )?.[1];
      if (requestId === undefined) throw new Error("missing Pi request id");

      const submitted = await host.handle(
        new Request(`${ORIGIN}/mobile/agent`, {
          method: "POST",
          headers: {
            cookie,
            origin: ORIGIN,
            "content-type": "application/json",
            [MOBILE_CSRF_HEADER]: csrf,
          },
          body: JSON.stringify({
            request_id: requestId,
            input:
              `查一下 GATE-03 项目群今天关于提交日期的讨论，找一下 GATE-03 项目资料并总结提交安排，再看看我现在有什么需要处理的，看看当前还有没有 Pi 任务在运行，找找我记录的课程提交安排，替我记一下周五前整理合成项目材料，并记住我偏好周五上午整理项目材料，再替我建一个周五提交项目报告的任务，并起草一封发给 ${DRAFT_RECIPIENT} 的邮件，主题是${DRAFT_SUBJECT}，然后把草稿改到周六提交，并用修改后的草稿准备发送预览，最后回顾一下今天的待办和邮件回执。`,
          }),
        }),
        PEER,
      );
      expect(submitted.status).toBe(200);

      const events = await host.handle(
        new Request(`${ORIGIN}/mobile/agent/${requestId}/events`, {
          headers: { cookie },
        }),
        PEER,
      );
      releaseStream();
      const stream = await events.text();
      expect(stream).toContain('"activity":"conversation"');
      expect(stream).toContain('"activity":"documents"');
      expect(stream).toContain('"activity":"workspace"');
      expect(stream).toContain('"type":"done"');
      expect(stream).toContain('"document_sources":[{"title":"GATE-03 合成项目资料"');
      expect(stream).toContain('"group_message_sources":[{"group_title":"GATE-03 项目群"');
      expect(stream).not.toMatch(/gate03-group-context|search_feishu_group_messages|om_gate03_submit/u);

      await expect.poll(async () => {
        const response = await host.handle(
          new Request(`${ORIGIN}/mobile/agent/${requestId}`, {
            headers: { cookie },
          }),
          PEER,
        );
        return response.clone().json();
      }).toMatchObject({
        request: {
          request_id: requestId,
          state: "settled",
          input:
            `查一下 GATE-03 项目群今天关于提交日期的讨论，找一下 GATE-03 项目资料并总结提交安排，再看看我现在有什么需要处理的，看看当前还有没有 Pi 任务在运行，找找我记录的课程提交安排，替我记一下周五前整理合成项目材料，并记住我偏好周五上午整理项目材料，再替我建一个周五提交项目报告的任务，并起草一封发给 ${DRAFT_RECIPIENT} 的邮件，主题是${DRAFT_SUBJECT}，然后把草稿改到周六提交，并用修改后的草稿准备发送预览，最后回顾一下今天的待办和邮件回执。`,
          response:
            "GATE03-PI-PHONE-RESPONSE：项目群和资料都确认周五下午提交，另有一封邮件草稿和发送预览待批准。",
        },
      });
      const artifactsResponse = await host.handle(
        new Request(`${ORIGIN}/mobile/agent/${requestId}`, {
          headers: { cookie },
        }),
        PEER,
      );
      const artifactsBody = await artifactsResponse.json() as {
        readonly request: {
          readonly artifacts: readonly unknown[];
        };
      };
      expect(artifactsBody.request.artifacts).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            kind: "email_draft",
            revision: 2,
            label: `邮件草稿：${REVISED_DRAFT_SUBJECT}`,
            href: expect.stringMatching(/^\/mobile\/drafts\/.+\/page$/u),
            link_state: "current",
          }),
          expect.objectContaining({
            kind: "action_preview",
            ledger: "email_action",
            label: `邮件行动：${REVISED_DRAFT_SUBJECT}`,
            href: expect.stringMatching(/^\/mobile\/plans\/.+\/page$/u),
            link_state: "current",
          }),
          expect.objectContaining({
            kind: "inbox_item",
            label: "待整理事项",
            href: expect.stringMatching(/^\/mobile\/inbox\/.+\/page$/u),
            link_state: "current",
          }),
        ]),
      );
      const revisedDraftArtifact = artifactsBody.request.artifacts.find(
        (artifact) =>
          typeof artifact === "object" &&
          artifact !== null &&
          "kind" in artifact &&
          artifact.kind === "email_draft",
      ) as { readonly href: string } | undefined;
      if (revisedDraftArtifact === undefined) {
        throw new Error("missing revised email draft artifact");
      }
      const revisedDraftPage = await host.handle(
        new Request(`${ORIGIN}${revisedDraftArtifact.href}`, {
          headers: { cookie },
        }),
        PEER,
      );
      expect(revisedDraftPage.status).toBe(200);
      expect(await revisedDraftPage.text()).toContain(REVISED_DRAFT_SUBJECT);

      const planArtifact = artifactsBody.request.artifacts.find(
        (artifact) =>
          typeof artifact === "object" &&
          artifact !== null &&
          "kind" in artifact &&
          artifact.kind === "action_preview",
      ) as { readonly href: string };
      const finalPreview = await host.handle(
        new Request(`${ORIGIN}${planArtifact.href}`, { headers: { cookie } }),
        PEER,
      );
      expect(finalPreview.status).toBe(200);
      const finalPreviewHtml = await finalPreview.text();
      expect(finalPreviewHtml).toContain(DRAFT_RECIPIENT);
      expect(finalPreviewHtml).toContain(REVISED_DRAFT_SUBJECT);
      expect(finalPreviewHtml).toContain(REVISED_DRAFT_BODY);

      const requestPage = await host.handle(
        new Request(`${ORIGIN}/mobile/agent/${requestId}/page`, {
          headers: { cookie },
        }),
        PEER,
      );
      expect(requestPage.status).toBe(200);
      const requestPageHtml = await requestPage.text();
      const reply = requestPageHtml.indexOf("<h2>答复</h2>");
      const results = requestPageHtml.indexOf("<h2>本次结果</h2>");
      const original = requestPageHtml.indexOf(
        '<details class="mobile-card mobile-agent-original"><summary>查看原请求</summary>',
      );
      expect(reply).toBeGreaterThan(-1);
      expect(results).toBeGreaterThan(reply);
      expect(original).toBeGreaterThan(results);
      expect(requestPageHtml).toContain(
        "最终内容已准备，尚未批准或执行。",
      );
      expect(requestPageHtml).toContain("打开最终预览");
      expect(requestPageHtml).toContain(
        `邮件草稿：${REVISED_DRAFT_SUBJECT}`,
      );
      expect(requestPageHtml).toContain('href="/mobile/drafts/');
      expect(requestPageHtml).toContain(`邮件行动：${REVISED_DRAFT_SUBJECT}`);
      expect(requestPageHtml).toContain('href="/mobile/plans/');
      expect(requestPageHtml).toContain("待整理事项");
      expect(requestPageHtml).toContain('href="/mobile/inbox/');
      expect(requestPageHtml).toContain("本次依据");
      expect(requestPageHtml).toContain(`href="${DOCUMENT_URL}" rel="noopener noreferrer"`);
      const sourcePath = `/mobile/agent/${requestId}/group-message/1`;
      expect(requestPageHtml).toContain("群消息");
      expect(requestPageHtml).toContain(`href="${sourcePath}"`);
      expect(requestPageHtml).not.toContain("om_gate03_submit");
      const imageOutput = await host.handle(new Request(`${ORIGIN}/mobile/agent/${requestId}/output/1`, {
        headers: { cookie },
      }), PEER);
      expect(imageOutput.status).toBe(200);
      expect(Buffer.from(await imageOutput.arrayBuffer()).toString("base64")).toBe(screenshot);
      const sourceUrl = ORIGIN + sourcePath;
      const readMessage = conversationReader.readMessage.bind(conversationReader);
      const readMessageSpy = vi.spyOn(conversationReader, "readMessage");
      const unauthenticated = await host.handle(new Request(sourceUrl), PEER);
      expect(unauthenticated.status).toBe(401);
      expect(readMessageSpy).not.toHaveBeenCalled();

      const openSource = () => host.handle(new Request(sourceUrl, { headers: { cookie } }), PEER);
      const messageSource = await openSource();
      expect(messageSource.status).toBe(200);
      const messageSourceHtml = await messageSource.text();
      expect(messageSourceHtml).toContain("合成同学 ·");
      expect(messageSourceHtml).toContain("提交日期改到周五下午。");
      expect(readMessageSpy).toHaveBeenCalledTimes(1);
      expect(readMessageSpy).toHaveBeenCalledWith(expect.objectContaining({
        conversation_id: "oc_gate03_project",
        message_id: "om_gate03_submit",
      }));

      readMessageSpy.mockImplementationOnce(async (request) => ({
        ...await readMessage(request),
        content: "没有用于原答复的新版内容",
      }));
      const editedMessage = await openSource();
      expect(editedMessage.status).toBe(409);
      const editedMessageHtml = await editedMessage.text();
      expect(editedMessageHtml).toContain("消息内容已变化");
      expect(editedMessageHtml).not.toContain("没有用于原答复的新版内容");

      conversationReader.setAccess("forbidden");
      const forbidden = await openSource();
      expect(forbidden.status).toBe(403);
      expect(await forbidden.text()).not.toContain("提交日期改到周五下午。");
      conversationReader.setAccess("readable");

      expect(toolResults).toHaveLength(19);
      expect(toolResults.join("\n")).toContain("om_gate03_submit");
      expect(toolResults.join("\n")).toContain("提交日期改到周五下午");
      expect(toolResults.join("\n")).toContain("项目资料：周五下午提交");
      expect(toolResults.join("\n")).toContain("GATE-03 合成项目资料");
      expect(toolResults.join("\n")).toContain("email.send");
      expect(toolResults.join("\n")).toContain("approval");
      expect(toolResults.join("\n")).toContain("GATE-03 课程提交记录");
      expect(toolResults.join("\n")).toContain("saved_for_review");
      expect(toolResults.join("\n")).toContain("/mobile/pending");
      expect(toolResults.join("\n")).toContain(
        '"external_effects":"none"',
      );
      expect(toolResults.join("\n")).toContain("candidate_for_review");
      expect(toolResults.join("\n")).toContain("GATE03-PI-FACT");
      expect(toolResults.join("\n")).toContain(
        '"operation":"confirm","state":"confirmed"',
      );
      expect(toolResults.join("\n")).toContain("GATE03-PI-COMMITMENT");
      expect(toolResults.join("\n")).toContain("coursework");
      expect(toolResults.join("\n")).toContain(
        '"status":"updated","kind":"commitment","operation":"confirm"',
      );
      expect(toolResults.join("\n")).toContain('"state":"confirmed"');
      expect(toolResults.join("\n")).toContain("draft_created");
      expect(toolResults.join("\n")).toContain("approval_preview_created");
      expect(toolResults.join("\n")).toContain('"source":"actions"');
      expect(toolResults.join("\n")).toContain('"fact_kind":"preference"');
      expect(toolResults.join("\n")).toContain('"open_path":"/mobile/review/page?');
      expect(toolResults.join("\n")).toContain("/mobile/agent/page");
      expect(toolResults.join("\n")).not.toContain("inbox_item_");
      expect(toolResults.join("\n")).not.toContain("fact_agent_");
      expect(toolResults.join("\n")).not.toContain("agent_commitment_");
      expect(toolResults.join("\n")).not.toContain(DRAFT_RECIPIENT);
      expect(toolResults.join("\n")).not.toContain(DRAFT_SUBJECT);
      expect(toolResults.join("\n")).not.toContain(DRAFT_BODY);
      expect(toolResults.join("\n")).not.toContain(REVISED_DRAFT_SUBJECT);
      expect(toolResults.join("\n")).not.toContain(REVISED_DRAFT_BODY);
      expect(toolResults.at(-1)).not.toContain(
        "GATE03-PI-FACT：偏好周五上午整理项目材料。",
      );
      expect(toolResults.join("\n")).not.toContain("nonce_");
      expect(host.status()).toMatchObject({
        sends: 0,
        queries: 0,
        execution: null,
        verification: null,
      });
      const inboxHome = await host.handle(
        new Request(`${ORIGIN}/mobile`, {
          headers: { cookie },
        }),
        PEER,
      );
      const inboxHomeHtml = await inboxHome.text();
      expect(inboxHome.status).toBe(200);
      expect(inboxHomeHtml).toContain("整理来源");
      expect(inboxHomeHtml).toContain(
        '整理来源<span class="mobile-count">2</span>',
      );
      expect(inboxHomeHtml).not.toContain("GATE03-PI-CAPTURE");
      const draftHandoff = await host.handle(
        new Request(`${ORIGIN}/mobile/agent/page`, {
          headers: { cookie },
        }),
        PEER,
      );
      const draftHandoffHtml = await draftHandoff.text();
      expect(draftHandoff.status).toBe(200);
      expect(draftHandoffHtml).toContain(REVISED_DRAFT_SUBJECT);
      expect(draftHandoffHtml).toContain(`邮件行动：${REVISED_DRAFT_SUBJECT}`);
      expect(conversationReader.reads).toHaveLength(2);
      expect(toolResults.join("\n")).toContain("提交日期改到周五下午。");
      expect(toolResults.filter((result) => result.includes(`"document_urls":["${DOCUMENT_URL}"]`))).toHaveLength(2);
      expect(cloudDocumentReader.readCount).toBe(1);
      expect(cloudDocumentReader.searchCount).toBe(1);
      expect(local.state.callCount).toBe(3);
      expect(cloud.state.callCount).toBe(0);

      const planPath = planArtifact.href.replace(/\/page$/u, "");
      const post = (path: string, body: object) => host.handle(
        new Request(ORIGIN + path, {
          method: "POST",
          headers: { cookie, origin: ORIGIN, "content-type": "application/json", [MOBILE_CSRF_HEADER]: csrf },
          body: JSON.stringify(body),
        }),
        PEER,
      );
      const get = (path: string) =>
        host.handle(new Request(ORIGIN + path, { headers: { cookie } }), PEER);
      const challenge = await post(planPath + "/challenge", {});
      expect(challenge.status).toBe(200);
      const { preview } = await challenge.json() as {
        preview: { challenge_id: string; plan_revision: number; confirmation: string };
      };
      const approved = await post(planPath + "/approve", {
        challenge_id: preview.challenge_id,
        expected_revision: preview.plan_revision,
        confirmation: preview.confirmation,
      });
      expect(approved.status).toBe(200);
      expect(host.status()).toMatchObject({ sends: 0, queries: 0 });
      const { approval } = await approved.json() as {
        approval: { approval_id: string; plan_id: string };
      };
      const approvedHtml = await (await get(planArtifact.href)).text();
      const approvedRevision = approvedHtml.match(/name="pi-plan-revision" content="(\d+)"/u)?.[1];
      expect(approvedRevision).toBeDefined();
      const dispatchInput = {
        approval_id: approval.approval_id,
        expected_revision: Number(approvedRevision),
      };
      const sent = await post(planPath + "/dispatch", dispatchInput);
      expect({ status: sent.status, result: await sent.json() }).toMatchObject({
        status: 200,
        result: { dispatch: { receipt_state: "unknown" } },
      });
      expect(host.status()).toMatchObject({ sends: 1, queries: 0 });

      const unknown = await get(planArtifact.href);
      expect(unknown.status).toBe(200);
      const unknownHtml = await unknown.text();
      expect(unknownHtml).toContain("核验结果");
      expect(unknownHtml).not.toContain('id="pi-dispatch"');
      expect((await post(planPath + "/dispatch", dispatchInput)).status).toBe(409);
      const ledger = await (await get("/mobile/ledger")).text();
      const detailPath = ledger.match(/href="(\/mobile\/ledger\/email_action\/[^"]+\/page)"/u)?.[1];
      if (detailPath === undefined) throw new Error("missing synthetic receipt link");
      expect(await (await get(detailPath)).text()).toContain(REVISED_DRAFT_BODY);

      const checked = await post("/mobile/ledger/reconcile", {
        ledger: "email_action",
        record_id: approval.plan_id,
      });
      expect(checked.status).toBe(200);
      expect(await (await get(planPath)).json()).toMatchObject({
        plan: { plan_id: approval.plan_id, view: {
          receipt: { execution_state: "succeeded", verification: "verified" },
        } },
      });
      expect(host.status()).toEqual({
        sends: 1, queries: 1, queriesMatchSend: true,
        execution: "succeeded", verification: "verified",
      });

      local.setResponses([
        (context) => {
          const search = context.messages.find((entry) => entry.role === "toolResult" && entry.toolCallId === "gate03-messages");
          const result = search?.role === "toolResult" ? search.content.find(({ type }) => type === "text") : undefined;
          if (result?.type !== "text") throw new Error("missing saved group search result");
          const { results: [message] } = JSON.parse(result.text) as {
            results: { group_id: string; message_id: string; document_urls: string[] }[];
          };
          const linkedDocument = message?.document_urls[0];
          if (message === undefined || linkedDocument === undefined) throw new Error("missing linked document");
          expect(linkedDocument).toBe(DOCUMENT_URL);
          return fauxAssistantMessage([fauxToolCall("read_feishu_group_attachment", {
            group_id: message.group_id, message_id: message.message_id, resource_index: 0,
            operation: "attach",
          }, { id: "attach-group-file-follow-up" }), fauxToolCall("read_feishu_document", {
            url: linkedDocument,
          }, { id: "read-linked-group-document" })], { stopReason: "toolUse" });
        },
        (context) => {
          expect(context.messages.find((entry) => entry.role === "toolResult" && entry.toolCallId === "attach-group-file-follow-up"))
            .toMatchObject({ isError: false, content: [{ type: "text", text: expect.stringContaining('"status":"attached"') }] });
          expect(context.messages.find((entry) => entry.role === "toolResult" && entry.toolCallId === "read-linked-group-document"))
            .toMatchObject({ isError: false, content: [{ type: "text", text: expect.stringContaining("负责人是合成同学") }] });
          return fauxAssistantMessage("已附上群消息里的原报告。");
        },
      ]);
      const followId = "request_gate03_feishu_attachment_follow_up";
      const follow = await post("/mobile/agent", {
        request_id: followId, parent_request_id: requestId, input: "附上刚才群里的提交说明原件，再读一下消息里链接的文档。",
      });
      expect(follow.status).toBe(200);
      const followEvents = await (await get(`/mobile/agent/${followId}/events`)).text();
      expect(followEvents).toContain("已附上群消息里的原报告。");
      expect(followEvents).not.toMatch(/om_gate03_submit|GATE03-GROUP-RESOURCE-CONTENT/u);
      const followFile = await get(`/mobile/agent/${followId}/output/1`);
      expect(followFile.status).toBe(200);
      expect(await followFile.text()).toBe("GATE03-GROUP-RESOURCE-CONTENT");
      expect(conversationReader.reads).toHaveLength(2);
      expect(resourceReads).toHaveBeenCalledTimes(4);
      expect(cloudDocumentReader.readCount).toBe(2);

      local.setResponses([
        fauxAssistantMessage([fauxToolCall("manage_private_fact", {
          operation: "prepare_stop_use",
          target: { fact_kind: "preference", match_text: "GATE03-PI-FACT" },
        }, { id: "review-stop-memory" })], { stopReason: "toolUse" }),
        (context) => {
          expect(context.messages.find((entry) => entry.role === "toolResult" && entry.toolCallId === "review-stop-memory"))
            .toMatchObject({ isError: false, content: [{ type: "text", text: expect.stringContaining('"status":"review_stop_use"') }] });
          return fauxAssistantMessage("找到这条记忆，请核对后决定是否停止使用。");
        },
      ]);
      const stopRequestPath = "/mobile/agent/request_gate03_stop_memory";
      expect((await post("/mobile/agent", {
        request_id: "request_gate03_stop_memory", input: "以后别再用我周五上午整理项目材料的偏好。",
      })).status).toBe(200);
      expect(await (await get(`${stopRequestPath}/events`)).text()).toContain("核对后决定是否停止使用");
      const stopPage = await (await get(`${stopRequestPath}/page`)).text();
      const memoryHref = stopPage.match(/href="(\/mobile\/facts\/[^"/]+\/page)"/u)?.[1];
      if (memoryHref === undefined) throw new Error("missing memory review link");
      const memoryPage = await (await get(memoryHref)).text();
      expect(memoryPage).toContain("GATE03-PI-FACT");
      expect(memoryPage).toContain('id="pi-fact-stop-use"');
      const memoryRevision = memoryPage.match(/name="pi-fact-revision" content="(\d+)"/u)?.[1];
      expect(memoryRevision).toBeDefined();
      const stopped = await post(memoryHref.replace(/\/page$/u, "/stop-use"), {
        expected_revision: Number(memoryRevision),
      });
      expect(await stopped.json()).toEqual({ result: { state: "suppressed" } });
      expect(await (await get(memoryHref)).text()).not.toContain("GATE03-PI-FACT");
      expect(host.status()).toMatchObject({ sends: 1, queries: 1 });
      expect(cloud.state.callCount).toBe(0);
    } finally {
      releaseStream();
      await host.close();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
