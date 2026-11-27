import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { localCalendar } from "../../src/adapters/documents/localCalendar.js";
import { Es256WebAuthnVerifier } from "../../src/adapters/webauthn/webAuthnVerifier.js";
import { AutomationService } from "../../src/application/automationService.js";
import { createCalendarSuggestionSource } from "../../src/application/calendarSuggestionSource.js";
import { ProactiveSuggestionService } from "../../src/application/proactiveSuggestionService.js";
import { SchedulerService } from "../../src/application/schedulerService.js";
import { pairedDeviceActor } from "../../src/application/support.js";
import {
  createMobileAgentRequestService,
  createMobileHttpHandler,
  createMobileServices,
  createRuntimeServices,
} from "../../src/application/services.js";
import { TailscaleMobileAccess } from "../../src/application/tailscaleMobileAccess.js";
import { makeSuggestionId } from "../../src/contracts/ids.js";
import { MOBILE_CSRF_HEADER } from "../../src/contracts/mobileHttp.js";
import {
  createHarness,
  TEST_ACTOR,
  TEST_SCHEDULER_PROFILE,
  TEST_UNLOCK_CODE,
  type Harness,
} from "../support/harness.js";
import { FakeLaneSessionFactory } from "../support/fakeLane.js";

const ORIGIN = "https://workbench.pi.local";
const RP_ID = "workbench.pi.local";
const PEER = {
  node_id: "SYNTHETIC-PROACTIVE-PHONE",
  user_id: "8124",
};

type Fixture = ReturnType<typeof setup>;

const fixtures: { close(): Promise<void> }[] = [];

afterEach(async () => {
  while (fixtures.length > 0) {
    await fixtures.pop()?.close();
  }
});

function request(
  path: string,
  init: {
    readonly method?: string | undefined;
    readonly body?: unknown;
    readonly cookie?: string | undefined;
    readonly csrf?: string | undefined;
  } = {},
): Request {
  const headers = new Headers();
  if (init.cookie !== undefined) headers.set("cookie", init.cookie);
  if (init.csrf !== undefined) headers.set(MOBILE_CSRF_HEADER, init.csrf);
  if (init.method === "POST") headers.set("origin", ORIGIN);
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
  const response = await fixture.handler.handle(
    request("/mobile/tailscale/session", { method: "POST" }),
  );
  expect(response.status).toBe(200);
  const cookie = cookieOf(response);
  const home = await fixture.handler.handle(request("/mobile", { cookie }));
  const csrf = (await home.text()).match(
    /name="pi-csrf" content="([^"]+)"/u,
  )?.[1];
  if (csrf === undefined) throw new Error("missing mobile CSRF token");
  return { cookie, csrf };
}

function seedInboxProposal(harness: Harness) {
  const source = harness.services.inbox.capturePrivate(TEST_ACTOR, {
    request_id: "proactive-http-source",
    content: "合成项目来源：周五提交，需要先核对日期。",
  });
  new AutomationService(harness.deps).register(TEST_ACTOR, {
    template_id: "synthetic_watch",
    account_ids: [],
  });
  harness.clock.advanceMs(60 * 60 * 1000);
  harness.scheduler.tick(TEST_ACTOR);
  const suggestion = harness.store.read((tx) => tx.listSuggestions(10))[0];
  if (suggestion === undefined) throw new Error("missing suggestion");
  const promptId = "suggestion_prompt_proactive_http_1";
  const requestId = "request_proactive_http_1";
  harness.store.transaction((tx) => {
    tx.insertSuggestionPrompt({
      prompt_id: promptId,
      suggestion_id: suggestion.suggestion_id,
      suggestion_revision: suggestion.revision,
      kind: suggestion.kind,
      time_bucket: "attention",
      ordinal: 1,
      title: "核对合成项目提交日期",
      overview: "来源写周五提交，草稿日期仍需核对。",
      facts: ["来源消息写周五提交。", "本地草稿日期尚未确认。"],
      action_steps: [
        "核对来源消息和本地草稿。",
        "修改草稿并生成待批准预览。",
        "发送前由我在最终预览中确认。",
      ],
      prompt: "核对合成项目来源，修改草稿后准备发送预览。",
      request_id: requestId,
      status: "proposed",
      created_at: harness.clock.now(),
    });
  });
  expect(source.revision).toBe(1);
  return { promptId, requestId };
}

function setup(withWatch = false) {
  const harness = createHarness({
    start: "2026-11-22T02:00:00.000Z",
    webauthnVerifier: new Es256WebAuthnVerifier(),
  });
  const calendarPath = join(harness.root, "synthetic.ics");
  const readCalendar = createCalendarSuggestionSource(localCalendar(calendarPath).readOccurrences, calendarPath, "Asia/Shanghai");
  const factory = new FakeLaneSessionFactory();
  const runtime = createRuntimeServices(harness.deps, factory);
  harness.workbench.workbench.openSession(TEST_ACTOR, {
    code: TEST_UNLOCK_CODE,
  });
  const pairing = harness.workbench.workbench.beginDevicePairing(TEST_ACTOR, {
    label: "主动提案 HTTP 手机",
  });
  const completed = harness.workbench.workbench.completeTailscalePairing(
    TEST_ACTOR,
    {
      pairing_id: pairing.pairing_id,
      code: pairing.pairing_code,
      node_id: PEER.node_id,
    },
    PEER,
  );
  const mobile = createMobileServices({
    deps: harness.deps,
    verifier: new Es256WebAuthnVerifier(),
    origin: ORIGIN,
    rpId: RP_ID,
  });
  const tailscale = new TailscaleMobileAccess(
    harness.deps,
    mobile.http,
    ORIGIN,
    completed.device_id,
    PEER,
  );
  const agentRequests = createMobileAgentRequestService({
    deps: harness.deps,
    conversation: runtime.conversation,
  });
  const personalWatch = withWatch ? new AutomationService(harness.deps).register(TEST_ACTOR, {
    template_id: TEST_SCHEDULER_PROFILE.templateId,
    account_ids: [],
    schedule: {
      cadence_ms: 30 * 60_000,
      lookahead_ms: 24 * 60 * 60_000,
      waiting_follow_up_ms: 24 * 60 * 60_000,
      misfire_grace_ms: 15 * 60_000,
      daily_suggestion_budget: 6,
      quiet_hours: { start_minute: 151, end_minute: 165, time_zone: "UTC" },
    },
  }) : undefined;
  const proactiveSuggestions = new ProactiveSuggestionService({
    deps: harness.deps,
    conversation: runtime.conversation,
    readOnlyTools: () => [],
    readCalendar,
    personalWatchPolicyId: personalWatch?.policy_id,
  });
  const handler = createMobileHttpHandler({
    services: mobile,
    tailscale,
    deviceApprovals: harness.workbench.deviceApprovals,
    drafts: harness.actionCenter.drafts,
    ledger: harness.workbench.mobileLedger,
    review: harness.services.review,
    agentRequests,
    proactiveSuggestions,
  });
  const fixture = {
    harness,
    factory,
    actor: pairedDeviceActor(completed.device_id),
    calendarPath,
    readCalendar,
    proactiveSuggestions,
    closeRuntime: () => runtime.conversation.close(),
    handler: {
      handle: (input: Request) => handler.handle(input, PEER),
    },
    close: async () => {
      await runtime.conversation.close();
      harness.cleanup();
    },
  };
  fixtures.push(fixture);
  return fixture;
}

describe("手机主动提案", () => {
  it("连续修订保留早期意见，批准时使用详情页展示的同一份准备文字", async () => {
    const fixture = setup();
    const { promptId } = seedInboxProposal(fixture.harness);
    const legacyFeedback = "保留原始提交日期。";
    fixture.harness.store.transaction((tx) => {
      const prompt = tx.findSuggestionPrompt(promptId)!;
      tx.replaceSuggestionPrompt(promptId, "synthetic-legacy-feedback", {
        ...prompt,
        prompt_id: `${promptId}_legacy`,
        prompt: `${prompt.prompt}\n\n本版修改要求\n${legacyFeedback}`,
      });
    });
    const session = await login(fixture);
    const inputs: string[] = [];
    fixture.factory.privatePrompt = async (input, lane) => {
      inputs.push(input);
      const record = lane.tools.find((tool) => tool.name === "record_proactive_prompts");
      if (record !== undefined) {
        await record.execute("revise", { proposal: {
          title: "核对合成项目",
          overview: "根据项目来源准备供审阅的摘要。",
          facts: ["来源消息写周五提交。"],
          action_steps: ["准备摘要。"],
          prompt: "准备项目摘要。",
        } });
      }
      lane.commit("已完成");
      lane.finish(false);
    };
    const revise = async (id: string, feedback: string) => {
      const result = await fixture.handler.handle(request(`/mobile/proactive/${id}/revise`, {
        method: "POST", ...session, body: { feedback },
      }));
      expect(result.status).toBe(200);
      const { href } = await result.json() as { href: string };
      return new URL(href, ORIGIN).searchParams.get("prompt_id")!;
    };
    const firstFeedback = "先准备邮件草稿。";
    const lastFeedback = "改用会议提纲，保留其余要求。";
    const firstId = await revise(`${promptId}_legacy`, firstFeedback);
    const latestId = await revise(firstId, lastFeedback);
    expect(inputs[0]).toContain(`"previous_feedback":["${legacyFeedback}"]`);
    expect(inputs[1]).toContain(`"previous_feedback":["${legacyFeedback}","${firstFeedback}"]`);

    const detail = await fixture.handler.handle(request(`/mobile/agent/page?prompt_id=${latestId}`, {
      cookie: session.cookie,
    }));
    const html = await detail.text();
    const oldApproval = await fixture.handler.handle(request(`/mobile/proactive/${firstId}/approve`, {
      method: "POST", ...session, body: {},
    }));
    expect(oldApproval.status).toBe(409);
    const approved = await fixture.handler.handle(request(`/mobile/proactive/${latestId}/approve`, {
      method: "POST", ...session, body: {},
    }));
    expect(approved.status).toBe(200);
    const { request: preparation } = await approved.json() as { request: { input: string } };
    expect(preparation.input).toContain("冲突时以较新的意见为准");
    expect(preparation.input).toContain(`1. ${legacyFeedback}\n2. ${firstFeedback}\n3. ${lastFeedback}`);
    expect(html).toContain(`<p>${preparation.input.replaceAll("\n", "<br>")}</p>`);
  });

  it("未生成结构化新版时保留原提案和准备请求", async () => {
    const fixture = setup();
    const { promptId, requestId } = seedInboxProposal(fixture.harness);
    const session = await login(fixture);
    fixture.factory.privatePrompt = (_input, lane) => {
      lane.commit("没有足够资料生成新版。");
      lane.finish(false);
    };
    const revised = await fixture.handler.handle(request(`/mobile/proactive/${promptId}/revise`, {
      method: "POST", ...session, body: { feedback: "只准备会议提纲。" },
    }));
    expect(revised.status).toBe(409);
    expect(await revised.json()).toEqual({ error: { code: "semantic_output_invalid" } });
    const current = fixture.proactiveSuggestions.listPrompts(fixture.actor);
    expect(current).toHaveLength(1);
    expect(current[0]).toMatchObject({ prompt_id: promptId, request_id: requestId, status: "proposed" });
    expect(fixture.harness.store.read((tx) => tx.listMobileAgentRequests())).toEqual([]);
  });

  it("显示事项概览和行动计划，批准后只启动一次原请求", async () => {
    const fixture = setup();
    const { promptId, requestId } = seedInboxProposal(fixture.harness);
    const session = await login(fixture);

    const home = await fixture.handler.handle(
      request("/mobile", { cookie: session.cookie }),
    );
    const homeHtml = await home.text();
    expect(home.status).toBe(200);
    expect(homeHtml).toContain("提案");
    expect(homeHtml).toContain("核对合成项目提交日期");
    expect(homeHtml).toContain("来源写周五提交，草稿日期仍需核对。");
    expect(homeHtml).toContain('class="mobile-prompt-open"');
    expect(homeHtml).not.toContain("下一步：核对来源消息和本地草稿。");

    const compose = await fixture.handler.handle(request("/mobile/agent/page", { cookie: session.cookie }));
    expect(compose.status).toBe(200);
    const composeHtml = await compose.text();
    expect(composeHtml).toContain('id="pi-agent-input"');
    expect(composeHtml).not.toContain("data-agent-prompt");
    expect(composeHtml).not.toContain("核对合成项目来源，修改草稿后准备发送预览。");

    const proposalList = await fixture.handler.handle(
      request("/mobile/agent/proposals/page", {
        cookie: session.cookie,
      }),
    );
    const proposalListHtml = await proposalList.text();
    expect(proposalList.status).toBe(200);
    expect(proposalListHtml).toContain("<h1>提案</h1>");
    expect(proposalListHtml).toContain("核对合成项目提交日期");
    expect(proposalListHtml).toContain(`href="/mobile/agent/page?prompt_id=${promptId}"`);
    const proposalJson = await fixture.handler.handle(
      request("/mobile/agent/proposals", { cookie: session.cookie }),
    );
    expect(
      ((await proposalJson.json()) as {
        proposals: readonly { prompt_id: string }[];
      }).proposals[0]?.prompt_id,
    ).toBe(promptId);

    const proposalPage = await fixture.handler.handle(
      request(`/mobile/agent/page?prompt_id=${promptId}`, {
        cookie: session.cookie,
      }),
    );
    const proposalHtml = await proposalPage.text();
    expect(proposalPage.status).toBe(200);
    expect(proposalHtml).toContain("<h1>审阅提案</h1>");
    expect(proposalHtml).toContain('href="/mobile/agent/proposals/page"');
    expect(fixture.harness.store.read((tx) => tx.listMobileAgentRequests())).toHaveLength(0);
    expect(fixture.factory.openPrivateCalls).toBe(0);
    expect(proposalHtml).toContain("核对合成项目提交日期");
    expect(proposalHtml).toContain("来源写周五提交，草稿日期仍需核对。");
    expect(proposalHtml).toContain("调研结论");
    expect(proposalHtml).toContain("来源消息写周五提交。");
    expect(proposalHtml).toContain("查看后续处理内容");
    const preparationRequest = [
      "核对合成项目来源，修改草稿后准备发送预览。",
      "",
      "事项：核对合成项目提交日期",
      "概览：来源写周五提交，草稿日期仍需核对。",
      "",
      "先前调研记录，按需核对：",
      "- 来源消息写周五提交。",
      "- 本地草稿日期尚未确认。",
      "",
      "准备步骤：",
      "1. 核对来源消息和本地草稿。",
      "2. 修改草稿并生成待批准预览。",
      "3. 发送前由我在最终预览中确认。",
      "",
      "本次只调研和准备。发送、提交等外部操作仍需用户在最终预览中确认。",
    ].join("\n");
    expect(proposalHtml).toContain(`<p>${preparationRequest.replaceAll("\n", "<br>")}</p>`);
    expect(proposalHtml).toContain("行动计划");
    expect(proposalHtml).toContain("提出修改意见");
    expect(proposalHtml).toContain('id="pi-proposal-revise"');
    expect(proposalHtml).not.toContain('id="pi-agent-input"');
    expect(proposalHtml).toContain("修改草稿并生成待批准预览。");
    expect(proposalHtml).toContain("批准提案");
    expect(proposalHtml).toContain("发送、提交等外部操作仍需最终预览确认");
    expect(proposalHtml.indexOf("发送、提交等外部操作仍需最终预览确认")).toBeLessThan(
      proposalHtml.indexOf("批准提案"),
    );

    const approve = (includeView = false) => {
      const input = request(`/mobile/proactive/${promptId}/approve`, {
        method: "POST",
        body: {},
        cookie: session.cookie,
        csrf: session.csrf,
      });
      if (includeView) input.headers.set("X-Pi-View", "agent-request");
      return fixture.handler.handle(input);
    };
    const first = await approve(true);
    const firstBody = (await first.json()) as {
      request: { request_id: string };
      request_html: string;
    };
    expect(first.status).toBe(200);
    expect(firstBody.request).toMatchObject({ request_id: requestId, input: preparationRequest });
    expect(firstBody.request_html).toContain('<body data-page="agent"><main>');
    expect(firstBody.request_html).toContain(`id="pi-agent-active-request-id" type="hidden" value="${requestId}"`);
    expect(firstBody.request_html).not.toMatch(/<(?:style|script)\b/iu);
    const second = await approve();
    const secondBody = (await second.json()) as {
      request: { request_id: string };
    };
    expect(secondBody.request).toMatchObject({ request_id: requestId, input: preparationRequest });
    expect(secondBody).not.toHaveProperty("request_html");
    const decided = await fixture.handler.handle(request(`/mobile/proactive/${promptId}/dismiss`, {
      method: "POST", body: {}, ...session,
    }));
    expect(decided.status).toBe(409);
    expect(
      fixture.harness.store.read((tx) => tx.listMobileAgentRequests()),
    ).toHaveLength(1);

    const after = await fixture.handler.handle(
      request("/mobile", { cookie: session.cookie }),
    );
    expect(await after.text()).not.toContain("提案");
  });

  it("filters and pages active proposals beyond the initial twenty", async () => {
    const fixture = setup();
    const { harness } = fixture;
    const { promptId } = seedInboxProposal(harness);
    const { prompt, suggestion } = harness.store.read((tx) => {
      const prompt = tx.findSuggestionPrompt(promptId)!;
      return { prompt, suggestion: tx.findSuggestion(prompt.suggestion_id)! };
    });
    for (let index = 1; index <= 22; index += 1) {
      const source = harness.services.inbox.capturePrivate(TEST_ACTOR, {
        request_id: `proactive-page-source-${index}`,
        content: `合成来源 ${index}，需要核对时间。`,
      });
      harness.clock.advanceMs(1_000);
      harness.store.transaction((tx) => {
        const now = harness.clock.now();
        const suggestionId = makeSuggestionId(`suggestion_proactive_page_${index}`);
        tx.insertSuggestion({
          ...suggestion, suggestion_id: suggestionId, subject_id: source.inbox_item_id,
          subject_revision: source.revision, dedupe_key: `proactive-page-${index}`, proposed_at: now, updated_at: now,
        });
        tx.insertSuggestionPrompt({
          ...prompt, suggestion_id: suggestionId, prompt_id: `suggestion_prompt_proactive_page_${index}`,
          request_id: `request_proactive_page_${index}`, title: `合成提案第 ${index} 条`, created_at: now,
          ...(index === 22 ? { dismissed_at: now } : {}),
        });
      });
    }
    const session = await login(fixture);
    const get = (path: string) => fixture.handler.handle(request(path, { cookie: session.cookie }));
    const prefix = "/mobile/agent/proposals";
    const filters = "time_bucket=attention&kind=inbox_review";
    expect(await (await get("/mobile")).text()).toContain("查看全部 22 条提案");
    const first = await (await get(`${prefix}/page?${filters}`)).text();
    expect(first).toContain("筛选 · 需要跟进 · 待整理");
    expect(first).toContain("第 1 / 2 页");
    expect(first).toContain(`href="${prefix}/page?time_bucket=attention&amp;kind=inbox_review&amp;page=2"`);
    expect(first).not.toContain("核对合成项目提交日期");
    expect(first).not.toContain("合成提案第 22 条");

    const second = await (await get(`${prefix}?${filters}&page=2`)).json();
    expect(second).toMatchObject({
      page: 2, page_count: 2, matching_total: 22, available_total: 22,
      proposals: [{ title: "合成提案第 1 条" }, { prompt_id: promptId }],
    });
    const empty = await (await get(`${prefix}/page?kind=calendar_upcoming`)).text();
    expect(empty).toContain("没有符合当前筛选的提案");
    expect((await get(`${prefix}?page=1&page=2`)).status).toBe(400);
    expect((await get(`${prefix}?page=0`)).status).toBe(400);
    expect(fixture.factory.openPrivateCalls).toBe(0);
  });

  it("恢复旧版已受理的准备请求，无需再次运行 Pi", async () => {
    const fixture = setup();
    const { promptId, requestId } = seedInboxProposal(fixture.harness);
    const session = await login(fixture);
    const input = "核对合成项目来源，修改草稿后准备发送预览。";
    const existing = await fixture.handler.handle(request("/mobile/agent", {
      method: "POST", ...session, body: { request_id: requestId, input },
    }));
    expect(existing.status).toBe(200);
    const approved = await fixture.handler.handle(request(`/mobile/proactive/${promptId}/approve`, {
      method: "POST", ...session, body: {},
    }));
    expect(approved.status).toBe(200);
    expect(await approved.json()).toMatchObject({ request: { request_id: requestId, input } });
    expect(fixture.factory.openPrivateCalls).toBe(1);
    expect(fixture.harness.store.read((tx) => tx.findSuggestionPrompt(promptId))?.status).toBe("approved");
  });

  it("拒绝任意提示文本和未知提案标识", async () => {
    const fixture = setup();
    const session = await login(fixture);

    const arbitrary = await fixture.handler.handle(
      request("/mobile/agent/page?text=send-now", {
        cookie: session.cookie,
      }),
    );
    expect(arbitrary.status).toBe(400);

    const unknown = await fixture.handler.handle(
      request("/mobile/agent/page?prompt_id=suggestion_prompt_unknown_1", {
        cookie: session.cookie,
      }),
    );
    expect(unknown.status).toBe(409);
  });

  it("persists snoozing and dismissal without creating a Pi request", async () => {
    const fixture = setup();
    const { harness, factory } = fixture;
    const { promptId } = seedInboxProposal(harness);
    const detailPath = `/mobile/agent/page?prompt_id=${promptId}`;
    const decision = (session: Awaited<ReturnType<typeof login>>, action: string) =>
      fixture.handler.handle(request(`/mobile/proactive/${promptId}/${action}`, {
        method: "POST", body: {}, ...session,
      }));
    const first = await login(fixture);
    const detail = (cookie: string) => fixture.handler.handle(request(detailPath, { cookie }));
    const html = await (await detail(first.cookie)).text();
    expect(html).toContain("稍后处理");
    expect(html).toContain("关闭提案");
    expect((await decision({ cookie: first.cookie, csrf: "" }, "snooze")).status).toBe(403);
    expect(await (await decision(first, "snooze")).json()).toEqual({ status: "snoozed" });
    const snoozedUntil = harness.store.read((tx) => tx.findSuggestionPrompt(promptId))?.snoozed_until;
    const hidden = await (await detail(first.cookie)).text();
    expect(hidden).toContain("已设为稍后");
    expect(hidden).not.toContain('id="pi-proposal-approve"');
    expect((await decision(first, "approve")).status).toBe(409);

    harness.clock.advanceMs(30 * 60_000);
    const midway = await login(fixture);
    expect(await (await decision(midway, "snooze")).json()).toEqual({ status: "snoozed" });
    expect(harness.store.read((tx) => tx.findSuggestionPrompt(promptId))?.snoozed_until).toBe(snoozedUntil);
    expect(await (await fixture.handler.handle(request("/mobile", midway))).text()).not.toContain("核对合成项目提交日期");

    harness.clock.advanceMs(30 * 60_000);
    const due = await login(fixture);
    expect(await (await fixture.handler.handle(request("/mobile", due))).text()).toContain("核对合成项目提交日期");
    expect(await (await detail(due.cookie)).text()).toContain('id="pi-proposal-approve"');
    expect(await (await decision(due, "dismiss")).json()).toEqual({ status: "dismissed" });
    expect(await (await decision(due, "dismiss")).json()).toEqual({ status: "dismissed" });
    expect(await (await detail(due.cookie)).text()).toContain("已关闭这版提案");
    expect((await decision(due, "approve")).status).toBe(409);
    expect(harness.store.read((tx) => tx.listMobileAgentRequests())).toHaveLength(0);
    expect(factory.openPrivateCalls).toBe(0);

    await fixture.closeRuntime();
    harness.reopen();
    expect(harness.store.read((tx) => tx.findSuggestionPrompt(promptId))?.dismissed_at).toBe(harness.clock.now());
  });

  it("moves a snoozed calendar proposal into today when it returns after local midnight", async () => {
    const fixture = setup();
    const { harness, factory, proactiveSuggestions, actor } = fixture;
    harness.clock.set("2026-11-22T14:30:00.000Z");
    writeFileSync(fixture.calendarPath, [
      "BEGIN:VCALENDAR", "VERSION:2.0", "BEGIN:VEVENT", "UID:synthetic-midnight",
      "DTSTART:20261122T170000Z", "DTEND:20261122T173000Z", "SUMMARY:跨日合成评审",
      "END:VEVENT", "END:VCALENDAR", "",
    ].join("\r\n"));
    new AutomationService(harness.deps).register(TEST_ACTOR, { template_id: TEST_SCHEDULER_PROFILE.templateId, account_ids: [] });
    const scheduler = new SchedulerService({
      deps: harness.deps, inbox: harness.services.inbox, profiles: [TEST_SCHEDULER_PROFILE],
      calendar: { templateId: TEST_SCHEDULER_PROFILE.templateId, read: fixture.readCalendar },
    });
    harness.clock.advanceMs(60 * 60_000);
    expect(scheduler.tick(TEST_ACTOR).produced).toBe(1);
    factory.privatePrompt = async (_input, session) => {
      const record = session.tools.find(({ name }) => name === "record_proactive_prompts")!;
      await record.execute("midnight-proposal", { proposal: {
        title: "跨日评审准备", overview: "评审即将开始。", facts: ["本地日历中有评审。"],
        action_steps: ["准备评审材料。"], prompt: "列出评审材料清单。",
      } });
      session.commit("提案已准备");
      session.finish(false);
    };
    expect(await proactiveSuggestions.runOnce(actor)).toMatchObject({ status: "completed", prompt_count: 1 });
    const original = proactiveSuggestions.listPrompts(actor)[0]!;
    expect(original.time_bucket).toBe("next_3_days");
    const { cookie, csrf } = await login(fixture);
    const snooze = await fixture.handler.handle(request(`/mobile/proactive/${original.prompt_id}/snooze`, {
      method: "POST", cookie, csrf, body: {},
    }));
    expect(snooze.status).toBe(200);
    expect(proactiveSuggestions.listPrompts(actor)).toEqual([]);
    const deferred = await fixture.handler.handle(request(`/mobile/agent/page?prompt_id=${original.prompt_id}`, { cookie }));
    const deferredHtml = await deferred.text();
    expect(deferredHtml).toContain("<h1>已设为稍后</h1>");
    expect(deferredHtml).not.toContain('id="pi-proposal-approve"');

    harness.clock.advanceMs(60 * 60_000);
    const phone = await login(fixture);
    const list = await fixture.handler.handle(request("/mobile/agent/proposals", { cookie: phone.cookie }));
    expect(await list.json()).toMatchObject({ proposals: [{ prompt_id: original.prompt_id, time_bucket: "today" }] });
    const detail = await fixture.handler.handle(request(`/mobile/agent/page?prompt_id=${original.prompt_id}`, { cookie: phone.cookie }));
    const html = await detail.text();
    expect(html).toContain("临近日程 · 今天");
    expect(html).toContain("2026-11-23 01:00");
    expect(await proactiveSuggestions.runOnce(actor)).toBeUndefined();
    expect(factory.openPrivateCalls).toBe(1);
    expect(harness.store.read((tx) => tx.findSuggestionPrompt(original.prompt_id))?.time_bucket).toBe("next_3_days");
    expect(harness.store.read((tx) => tx.listMobileAgentRequests())).toEqual([]);
  });

  it("uses the current local calendar occurrence for discovery, display and approval", async () => {
    const fixture = setup();
    const { harness, proactiveSuggestions, actor, factory } = fixture;
    const now = () => harness.clock.advanceMs(60 * 60_000);
    const writeCalendar = (hour: string, status = "CONFIRMED") => writeFileSync(fixture.calendarPath, [
      "BEGIN:VCALENDAR", "VERSION:2.0", "BEGIN:VEVENT",
      "UID:SYNTHETIC-PRIVATE-UID", `DTSTART:20261122T${hour}0000Z`, `DTEND:20261122T${hour}3000Z`,
      "SUMMARY:合成评审", "DESCRIPTION:SYNTHETIC-PRIVATE-NOTES", `STATUS:${status}`,
      "END:VEVENT", "END:VCALENDAR", "",
    ].join("\r\n"));
    new AutomationService(harness.deps).register(TEST_ACTOR, {
      template_id: TEST_SCHEDULER_PROFILE.templateId,
      account_ids: [],
    });
    const newScheduler = () => new SchedulerService({
      deps: harness.deps,
      inbox: harness.services.inbox,
      profiles: [TEST_SCHEDULER_PROFILE],
      calendar: { templateId: TEST_SCHEDULER_PROFILE.templateId, read: fixture.readCalendar },
    });
    const scheduler = newScheduler();
    const inputs: string[] = [];
    let interruptCalendarRead = false;
    let waitAfterDraft: Promise<void> | undefined;
    factory.privatePrompt = async (input, lane) => {
      inputs.push(input);
      const record = lane.tools.find((tool) => tool.name === "record_proactive_prompts");
      if (record !== undefined) {
        await record.execute("calendar-proposal", { proposal: {
          title: "整理合成评审材料",
          overview: "评审临近，先整理材料供确认。",
          facts: ["日历中已有合成评审。"],
          action_steps: ["汇总评审材料。"],
          prompt: "为合成评审准备材料清单。",
        } });
        if (waitAfterDraft !== undefined) await waitAfterDraft;
        if (interruptCalendarRead) writeFileSync(fixture.calendarPath, "temporarily unreadable");
      }
      lane.commit("已完成");
      lane.finish(false);
    };
    const openPrompt = async () => {
      expect(await proactiveSuggestions.runOnce(actor)).toMatchObject({ status: "completed", prompt_count: 1 });
      return proactiveSuggestions.listPrompts(actor)[0]!;
    };
    const approve = async (id: string) => {
      const session = await login(fixture);
      return fixture.handler.handle(request(`/mobile/proactive/${id}/approve`, {
        method: "POST", cookie: session.cookie, csrf: session.csrf, body: {},
      }));
    };

    writeCalendar("08");
    now();
    expect(scheduler.tick(TEST_ACTOR).produced).toBe(1);
    interruptCalendarRead = true;
    expect(await proactiveSuggestions.runOnce(actor)).toMatchObject({ status: "completed", prompt_count: 1 });
    interruptCalendarRead = false;
    const original = harness.store.read((tx) => tx.listSuggestionPrompts())[0]!;
    expect(proactiveSuggestions.listPrompts(actor)).toHaveLength(0);
    expect((await approve(original.prompt_id)).status).toBe(409);
    expect(scheduler.tick(TEST_ACTOR).expired).toBe(0);
    expect(await proactiveSuggestions.runOnce(actor)).toBeUndefined();
    expect(harness.store.read((tx) => tx.listMobileAgentRequests())).toEqual([]);
    writeCalendar("08");
    expect(proactiveSuggestions.listPrompts(actor)).toEqual([original]);
    expect(original).toMatchObject({ kind: "calendar_upcoming", time_bucket: "today" });
    expect(inputs[0]).toContain("start=2026-11-22T16:00:00+08:00");
    expect(inputs[0]).not.toMatch(/SYNTHETIC-PRIVATE|synthetic\.ics/u);
    const session = await login(fixture);
    const page = await fixture.handler.handle(request(`/mobile/agent/page?prompt_id=${original.prompt_id}`, { cookie: session.cookie }));
    const pageHtml = await page.text();
    expect(pageHtml).toContain("临近日程");
    expect(pageHtml).toContain("<h3>来源日程</h3>");
    expect(pageHtml).toContain("<strong>合成评审</strong><br>2026-11-22 16:00 至 16:30（UTC+08:00）");
    expect(pageHtml).toContain("<h3>调研结论</h3>");
    expect(pageHtml).not.toMatch(/SYNTHETIC-PRIVATE|synthetic\.ics/u);
    expect(scheduler.tick(TEST_ACTOR).produced).toBe(0);
    expect(await proactiveSuggestions.runOnce(actor)).toBeUndefined();
    expect(factory.openPrivateCalls).toBe(1);
    expect(harness.store.read((tx) => tx.listMobileAgentRequests())).toHaveLength(0);

    writeFileSync(fixture.calendarPath, "temporarily unreadable");
    expect(proactiveSuggestions.listPrompts(actor)).toHaveLength(0);
    expect(scheduler.tick(TEST_ACTOR).expired).toBe(0);
    const reopenOriginal = () => fixture.handler.handle(request(`/mobile/agent/page?prompt_id=${original.prompt_id}`, { cookie: session.cookie }));
    const waitingForCalendar = await reopenOriginal();
    expect(waitingForCalendar.status).toBe(409);
    const waitingHtml = await waitingForCalendar.text();
    expect(waitingHtml).toContain("暂时无法核对日程");
    expect(waitingHtml).toContain(`href="/mobile/agent/page?prompt_id=${original.prompt_id}">重新核对`);
    expect(waitingHtml).not.toContain("合成评审");
    expect(waitingHtml).not.toContain('id="pi-proposal-approve"');
    writeCalendar("08");
    expect(proactiveSuggestions.listPrompts(actor)[0]?.prompt_id).toBe(original.prompt_id);
    expect((await reopenOriginal()).status).toBe(200);

    const originalPrompt = factory.privatePrompt!;
    let reachedRevision = false;
    let releaseRevision!: () => void;
    const waiting = new Promise<void>((resolve) => { releaseRevision = resolve; });
    let releaseDraft!: () => void;
    waitAfterDraft = new Promise<void>((resolve) => { releaseDraft = resolve; });
    factory.privatePrompt = async (input, lane) => {
      reachedRevision = true;
      await waiting;
      await originalPrompt(input, lane);
    };
    const revisionPath = `/mobile/proactive/${original.prompt_id}/revise`;
    const revise = (feedback: string) => fixture.handler.handle(request(revisionPath, {
      method: "POST", ...session, body: { feedback },
    }));
    const phase = async () => (await fixture.handler.handle(request(revisionPath, { cookie: session.cookie }))).json();
    expect((await revise(" ")).status).toBe(400);
    expect((await fixture.handler.handle(request(revisionPath))).status).toBe(401);
    const feedback = "请把准备范围缩小到两项。";
    const revision = revise(feedback);
    const duplicate = revise(feedback);
    try {
      await vi.waitFor(() => expect(reachedRevision).toBe(true));
      expect(await phase()).toEqual({ phase: "researching" });
      const reloaded = await fixture.handler.handle(request(`/mobile/agent/page?prompt_id=${original.prompt_id}`, { cookie: session.cookie }));
      const reloadedHtml = await reloaded.text();
      expect(reloadedHtml).toContain('data-resume-revision="true"');
      expect(reloadedHtml).toContain("正在按修改意见重新调研");
      expect(reloadedHtml).not.toContain(feedback);
      expect((await revise("改成不同的范围")).status).toBe(409);
      expect((await approve(original.prompt_id)).status).toBe(409);
      releaseRevision();
      await vi.waitFor(async () => expect(await phase()).toEqual({ phase: "draft_ready" }));
      writeCalendar("09");
    } finally {
      releaseRevision();
      releaseDraft();
      waitAfterDraft = undefined;
    }
    expect((await revision).status).toBe(409);
    expect((await duplicate).status).toBe(409);
    expect(await phase()).toEqual({ phase: "idle" });
    expect(inputs.filter((input) => input.includes(feedback))).toHaveLength(1);
    expect(harness.store.read((tx) => tx.listSuggestionPrompts())).toEqual([original]);
    factory.privatePrompt = originalPrompt;
    expect(proactiveSuggestions.listPrompts(actor)).toHaveLength(0);
    const stalePage = await reopenOriginal();
    expect(stalePage.status).toBe(409);
    const staleHtml = await stalePage.text();
    expect(staleHtml).toContain("这版提案已失效");
    expect(staleHtml).toContain('href="/mobile/agent/proposals/page">查看当前提案');
    expect(staleHtml).not.toMatch(/合成评审|pi-proposal-approve|重新核对/u);
    expect((await approve(original.prompt_id)).status).toBe(409);
    now();
    expect(scheduler.tick(TEST_ACTOR)).toMatchObject({ expired: 1, produced: 1 });
    const moved = await openPrompt();
    expect(moved.prompt_id).not.toBe(original.prompt_id);
    expect(inputs.at(-1)).toContain("start=2026-11-22T17:00:00+08:00");
    expect(proactiveSuggestions.getPrompt(actor, moved.prompt_id).calendar_event?.start).toBe("2026-11-22T17:00:00+08:00");
    const listSession = await login(fixture);
    const updatedList = await fixture.handler.handle(request("/mobile/agent/proposals/page", { cookie: listSession.cookie }));
    expect(updatedList.status).toBe(200);
    const listHtml = await updatedList.text();
    expect(listHtml).toContain(`/mobile/agent/page?prompt_id=${moved.prompt_id}`);
    expect(listHtml).not.toContain(`/mobile/agent/page?prompt_id=${original.prompt_id}`);

    writeCalendar("09", "CANCELLED");
    expect((await approve(moved.prompt_id)).status).toBe(409);
    expect(proactiveSuggestions.listPrompts(actor)).toHaveLength(0);
    expect(harness.store.read((tx) => tx.listMobileAgentRequests())).toHaveLength(0);

    writeCalendar("10");
    now();
    expect(scheduler.tick(TEST_ACTOR)).toMatchObject({ expired: 1, produced: 1 });
    const current = await openPrompt();
    const currentSession = await login(fixture);
    const currentPage = await fixture.handler.handle(request(`/mobile/agent/page?prompt_id=${current.prompt_id}`, {
      cookie: currentSession.cookie,
    }));
    expect(currentPage.status).toBe(200);
    const currentHtml = await currentPage.text();
    const sourceLine = "来源日程：合成评审，2026-11-22 18:00 至 18:30（UTC+08:00）";
    expect(currentHtml).toContain(sourceLine);
    let submittedText = "";
    for (let attempt = 0; attempt < 2; attempt++) {
      const response = await approve(current.prompt_id);
      expect(response.status).toBe(200);
      const { request: preparation } = await response.json() as { request: { request_id: string; input: string } };
      expect(preparation.request_id).toBe(current.request_id);
      expect(preparation.input).toContain(sourceLine);
      expect(preparation.input).toContain("- 日历中已有合成评审。");
      expect(preparation.input).toContain("1. 汇总评审材料。");
      expect(preparation.input).not.toMatch(/SYNTHETIC-PRIVATE|synthetic\.ics/u);
      submittedText = preparation.input;
    }
    await vi.waitFor(() => expect(inputs.filter((input) => input === submittedText)).toHaveLength(1));
    expect(harness.store.read((tx) => tx.listMobileAgentRequests())).toHaveLength(1);
    expect(harness.store.read((tx) => tx.listActionPlans())).toHaveLength(0);
    expect(harness.store.read((tx) => tx.listPendingOutbox(20))).toHaveLength(0);

    await fixture.closeRuntime();
    harness.reopen();
    const restartFactory = new FakeLaneSessionFactory();
    const restartRuntime = createRuntimeServices(harness.deps, restartFactory);
    try {
      const restarted = new ProactiveSuggestionService({
        deps: harness.deps,
        conversation: restartRuntime.conversation,
        readOnlyTools: () => [],
        readCalendar: fixture.readCalendar,
      });
      now();
      expect(newScheduler().tick(TEST_ACTOR).produced).toBe(0);
      expect(await restarted.runOnce(actor)).toBeUndefined();
      expect(restartFactory.openPrivateCalls).toBe(0);
      expect(restarted.getPrompt(actor, current.prompt_id).status).toBe("approved");
    } finally {
      await restartRuntime.conversation.close();
    }
  });

  it("holds queued research while paused or quiet and resumes it exactly once", async () => {
    const fixture = setup(true);
    const { harness, proactiveSuggestions, actor, factory } = fixture;
    harness.services.inbox.capturePrivate(TEST_ACTOR, {
      request_id: "proactive-pause-queued",
      content: "下次调研合成项目资料。",
    });
    harness.clock.advanceMs(30 * 60_000);
    expect(harness.scheduler.tick(TEST_ACTOR).produced).toBe(1);
    let { cookie, csrf } = await login(fixture);
    const settings = (paused: boolean, expected_revision: number, token?: string) =>
      fixture.handler.handle(request("/mobile/agent/proposals/settings", {
        method: "POST", cookie, csrf: token, body: { paused, expected_revision },
      }));
    const proposals = () => fixture.handler.handle(request("/mobile/agent/proposals/page", { cookie }));
    expect(await (await fixture.handler.handle(request("/mobile", { cookie }))).text())
      .toContain('href="/mobile/agent/proposals/page"');
    expect(await (await proposals()).text()).toContain("暂停调研");
    expect((await settings(true, 1)).status).toBe(403);
    expect(await (await settings(true, 1, csrf)).json()).toEqual({
      watch: { state: "paused", revision: 2, quiet_now: false },
    });
    expect(await (await proposals()).text()).toContain("恢复调研");
    expect(await proactiveSuggestions.runOnce(actor)).toBeUndefined();
    expect((await settings(false, 1, csrf)).status).toBe(409);

    harness.clock.advanceMs(60_000);
    expect(await (await settings(false, 2, csrf)).json()).toEqual({
      watch: { state: "enabled", revision: 3, quiet_now: true },
    });
    expect(await (await proposals()).text()).toContain("静默时段");
    expect(await proactiveSuggestions.runOnce(actor)).toBeUndefined();
    expect(factory.openPrivateCalls).toBe(0);

    harness.clock.advanceMs(14 * 60_000);
    ({ cookie, csrf } = await login(fixture));
    factory.privatePrompt = async (_input, lane) => {
      const record = lane.tools.find((tool) => tool.name === "record_proactive_prompts");
      await record!.execute("paused-queued-proposal", { proposal: {
        title: "合成项目资料",
        overview: "待整理一条项目记录。",
        facts: ["本地收集箱有一条合成记录。"],
        action_steps: ["整理该项目记录。"],
        prompt: "整理合成项目记录。",
      } });
      lane.commit("已记录提案");
      lane.finish(false);
    };
    expect(await proactiveSuggestions.runOnce(actor)).toMatchObject({ status: "completed", prompt_count: 1 });
    expect(await proactiveSuggestions.runOnce(actor)).toBeUndefined();
    expect(factory.openPrivateCalls).toBe(1);
    expect(await (await proposals()).text()).toContain("合成项目资料");
    expect((await settings(true, 3, csrf)).status).toBe(200);
    expect(await (await proposals()).text()).toContain("合成项目资料");
  });
});
