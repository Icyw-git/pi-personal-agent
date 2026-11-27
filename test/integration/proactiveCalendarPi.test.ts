import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/compat";
import { expect, it, vi } from "vitest";
import type { MobileAgentRequestView } from "../../src/contracts/mobile.js";
import { MOBILE_CSRF_HEADER } from "../../src/contracts/mobileHttp.js";
import { createPersonalAgentHost } from "../../src/entries/personalAgentHost.js";
import { createHarness } from "../support/harness.js";

it("revises a calendar proposal from Ask Pi and prepares only the approved draft", async () => {
  const fixture = createHarness({ start: "2026-11-23T00:00:00.000Z" });
  const root = fixture.root;
  const origin = "https://workbench.example.test:8443";
  const peer = { node_id: "calendar-pi-test-phone", user_id: "7201" };
  const recipient = "reviewer@example.test";
  const eventTitle = `与 ${recipient} 进行合成评审`;
  const draftSubject = "合成评审材料";
  const draftBody = "评审安排在今天 10:00，拟讨论合成材料。";
  const privateNote = "CALENDAR-PRIVATE-NOTE-CANARY";
  const inboxNote = "INBOX-OUTSIDE-CALENDAR-RESEARCH-CANARY";
  const feedback = "请只在邮件里保留开始时间和一个议题。";
  const revisedStep = "准备一封只含开始时间和一个议题的草稿。";
  const calendarPath = join(root, "calendar.ics");
  let releasePreparation!: () => void;
  const preparationMayContinue = new Promise<void>((resolve) => { releasePreparation = resolve; });
  let host: Awaited<ReturnType<typeof createPersonalAgentHost>> | undefined;
  try {
    fixture.actionCenter.accounts.connectSynthetic(fixture.actor, {
      account_id: "synthetic_calendar_email",
      subject: "sender@example.test",
      connector_id: fixture.connector.connector_id,
    });
    fixture.services.inbox.capturePrivate(fixture.actor, {
      request_id: "request_unrelated_inbox_item",
      content: inboxNote,
    });
    fixture.store.close();
    writeFileSync(calendarPath, [
      "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Pi//Synthetic//EN", "BEGIN:VEVENT",
      "UID:gate03-calendar-event", "DTSTART:20261123T020000Z", "DTEND:20261123T023000Z",
      `SUMMARY:${eventTitle}`, `DESCRIPTION:${privateNote}`,
      "END:VEVENT", "END:VCALENDAR", "",
    ].join("\r\n"));

    async function lane(name: string) {
      const authPath = join(root, `${name}-auth.json`);
      const runtime = await ModelRuntime.create({ authPath, modelsPath: null, refreshOnCreate: false });
      const provider = fauxProvider({
        api: `faux-calendar-${name}`, provider: `calendar-${name}`, models: [{ id: "rehearsal" }],
      });
      runtime.registerNativeProvider(provider.provider);
      return { runtime, provider, config: {
        profile_id: name, provider: `calendar-${name}`, model: "rehearsal",
        cwd: join(root, `${name}-cwd`), agent_dir: join(root, `${name}-agent`),
        auth_path: authPath, models_path: null,
      } };
    }
    const local = await lane("private");
    const cloud = await lane("public");
    let researchTranscript = "";
    let researchTools: string[] = [];
    local.provider.setResponses([
      (context) => {
        const transcript = JSON.stringify(context.messages);
        expect(transcript).toContain("read_private_calendar");
        expect(transcript).not.toContain("prepare_private_email_draft");
        researchTranscript = transcript;
        researchTools = context.messages.flatMap((message) =>
          message.role === "system" ? (message.toolsAdded ?? []).map(({ name }) => name) : []);
        return fauxAssistantMessage([fauxToolCall("read_private_calendar", {})], { stopReason: "toolUse" });
      },
      (context) => {
        const toolResult = JSON.stringify(context.messages.findLast((message) => message.role === "toolResult"));
        expect(toolResult).toContain(eventTitle);
        expect(toolResult).not.toContain(privateNote);
        return fauxAssistantMessage([fauxToolCall("record_proactive_prompts", { proposal: {
          title: draftSubject,
          overview: "评审临近，先准备草稿供核对。",
          facts: ["日程已安排今天 10:00 的评审。"],
          action_steps: [`给 ${recipient} 准备一封邮件草稿。`],
          prompt: `按评审日程给 ${recipient} 拟一封邮件草稿。`,
        } })], { stopReason: "toolUse" });
      },
      fauxAssistantMessage("评审提案已记录。"),
      fauxAssistantMessage([fauxToolCall("get_private_proposals", { title_query: "合成评审材料" })],
        { stopReason: "toolUse" }),
      (context) => {
        const result = context.messages.findLast((message) => message.role === "toolResult");
        const content = result?.content.find((part) => part.type === "text");
        if (content === undefined) throw new Error("missing proposal lookup");
        expect(content.text).not.toMatch(/suggestion_prompt_|request_|preparation_request/u);
        const { proposals } = JSON.parse(content.text) as { proposals: { title: string; proposal_ref: string }[] };
        expect(proposals).toMatchObject([{ title: draftSubject, proposal_ref: expect.any(String) }]);
        return fauxAssistantMessage([fauxToolCall("revise_private_proposal", {
          proposal_ref: proposals[0]!.proposal_ref, feedback,
        })], { stopReason: "toolUse" });
      },
      (context) => {
        const tools = context.messages.flatMap((message) =>
          message.role === "system" ? (message.toolsAdded ?? []).map(({ name }) => name) : []);
        expect(tools).toContain("record_proactive_prompts");
        expect(tools.filter((name) => ["edit", "find", "grep", "ls", "read", "write"].includes(name))).toEqual([]);
        const transcript = JSON.stringify(context.messages);
        expect(transcript).toContain(feedback);
        expect(transcript).toContain("2026-11-23T10:00:00+08:00");
        expect(transcript).not.toContain(privateNote);
        expect(transcript).not.toContain("prepare_private_email_draft");
        return fauxAssistantMessage([fauxToolCall("read_private_calendar", {})], { stopReason: "toolUse" });
      },
      (context) => {
        expect(JSON.stringify(context.messages.findLast((message) => message.role === "toolResult"))).toContain(eventTitle);
        return fauxAssistantMessage([fauxToolCall("record_proactive_prompts", { proposal: {
          title: draftSubject,
          overview: "准备一封只含时间和议题的简短草稿。",
          facts: ["日程已安排今天 10:00 的评审。"],
          action_steps: [revisedStep],
          prompt: `给 ${recipient} 拟一封简短的评审邮件草稿，只写开始时间和一个议题。`,
        } })], { stopReason: "toolUse" });
      },
      fauxAssistantMessage("新版提案已准备好。"),
      (context) => {
        const result = JSON.stringify(context.messages.findLast((message) => message.role === "toolResult"));
        expect(result).toContain("ready_for_review");
        expect(result).toContain(revisedStep);
        expect(result).not.toMatch(/suggestion_prompt_|request_/u);
        return fauxAssistantMessage("已修改评审提案，请查看新版。");
      },
      (context) => {
        const transcript = JSON.stringify(context.messages);
        expect(transcript).toContain(`来源日程：${eventTitle}，2026-11-23 10:00 至 10:30（UTC+08:00）`);
        expect(transcript).toContain("日程已安排今天 10:00 的评审。");
        expect(transcript).toContain(revisedStep);
        expect(transcript).toContain(feedback);
        expect(transcript).not.toContain(privateNote);
        return fauxAssistantMessage([fauxToolCall("report_proposal_step", { step: 1, state: "running" })],
          { stopReason: "toolUse" });
      },
      async (context) => {
        expect(JSON.stringify(context.messages.findLast((message) => message.role === "toolResult"))).toContain("recorded");
        await preparationMayContinue;
        return fauxAssistantMessage([fauxToolCall("prepare_private_email_draft", {
          to: [recipient], subject: draftSubject, body: draftBody,
        })], { stopReason: "toolUse" });
      },
      (context) => {
        expect(JSON.stringify(context.messages.findLast((message) => message.role === "toolResult")))
          .toContain("draft_created");
        return fauxAssistantMessage([fauxToolCall("report_proposal_step", { step: 1, state: "completed" })],
          { stopReason: "toolUse" });
      },
      fauxAssistantMessage("评审草稿已准备好，请查看。"),
    ]);

    const openHost = () => createPersonalAgentHost({
      data_root: root,
      mobile: {
        origin, rp_id: "workbench.example.test", bind_host: "100.75.0.25", port: 8443,
        cert_path: join(root, "unused.pem"), key_path: join(root, "unused-key.pem"),
      },
      tailscale: { executable: join(root, "unused.exe"), peer },
      private_calendar: {
        path: calendarPath, time_zone: "Asia/Shanghai", suggest_upcoming: true, allow_proactive_context: true,
      },
      proactive_research_scope: "calendar_only",
      pi: {
        private: local.config,
        public: { ...cloud.config, session_dir: join(root, "public-sessions") },
      },
    }, { clock: fixture.clock, runtimes: { public: cloud.runtime, private: local.runtime } });
    host = await openHost();
    fixture.clock.advanceMs(30 * 60 * 1_000);
    await host.runProactiveCycle();
    await host.runProactiveCycle();
    expect(researchTranscript).not.toContain(inboxNote);
    expect(researchTools).not.toContain("search_private_workspace");
    expect(researchTools.filter((name) => ["edit", "find", "grep", "ls", "read", "write"].includes(name))).toEqual([]);
    expect(local.provider.state.callCount).toBe(3);

    async function connectPhone(activeHost: Awaited<ReturnType<typeof openHost>>) {
      const login = await activeHost.handle(new Request(`${origin}/mobile/tailscale/session`, {
        method: "POST", headers: { origin },
      }), peer);
      expect(login.status).toBe(200);
      const cookie = login.headers.get("set-cookie")?.split(";", 1)[0];
      if (cookie === undefined) throw new Error("missing test phone session");
      return {
        get: (path: string) => activeHost.handle(new Request(origin + path, { headers: { cookie } }), peer),
        submit: (csrf: string, body: unknown) => activeHost.handle(new Request(`${origin}/mobile/agent`, {
          method: "POST", headers: { cookie, origin, "content-type": "application/json", [MOBILE_CSRF_HEADER]: csrf },
          body: JSON.stringify(body),
        }), peer),
        decide: (promptId: string, csrf: string, action = "approve", body: unknown = {}) => activeHost.handle(new Request(`${origin}/mobile/proactive/${promptId}/${action}`, {
          method: "POST", headers: { cookie, origin, "content-type": "application/json", [MOBILE_CSRF_HEADER]: csrf },
          body: JSON.stringify(body),
        }), peer),
        setWatch: (paused: boolean, expected_revision: number, csrf: string) => activeHost.handle(new Request(`${origin}/mobile/agent/proposals/settings`, {
          method: "POST", headers: { cookie, origin, "content-type": "application/json", [MOBILE_CSRF_HEADER]: csrf },
          body: JSON.stringify({ paused, expected_revision }),
        }), peer),
      };
    }
    const { get, decide, submit } = await connectPhone(host);

    const home = await (await get("/mobile")).text();
    const proposalPath = home.match(/href="(\/mobile\/agent\/page\?prompt_id=([^"/]+))"/u);
    const [, proposalHref, promptId] = proposalPath ?? [];
    if (proposalHref === undefined || promptId === undefined) throw new Error("missing calendar proposal");
    const approvalPage = await get(proposalHref);
    expect(approvalPage.status).toBe(200);
    const approvalHtml = await approvalPage.text();
    expect(approvalHtml).toContain(draftSubject);
    expect(approvalHtml).toContain("2026-11-23 10:00 至 10:30（UTC+08:00）");
    expect(approvalHtml).not.toContain(privateNote);
    const history = await get("/mobile/agent/history");
    expect(history.status).toBe(200);
    expect(await history.json()).toEqual({ requests: [] });
    const csrf = approvalHtml.match(/name="pi-csrf" content="([^"]+)"/u)?.[1];
    if (csrf === undefined) throw new Error("missing phone CSRF token");
    const revisionRequest = "request_revise_calendar_proposal";
    const revision = await submit(csrf, {
      request_id: revisionRequest, input: `把「${draftSubject}」这条提案改一下。${feedback}`,
    });
    expect(revision.status).toBe(200);
    const revisionBase = `/mobile/agent/${revisionRequest}`;
    expect(await (await get(`${revisionBase}/events`)).text()).toContain("已修改评审提案，请查看新版。");
    const revisionHtml = await (await get(`${revisionBase}/page`)).text();
    const revisedHref = revisionHtml.match(/href="(\/mobile\/agent\/page\?prompt_id=[^"/]+)"/u)?.[1];
    if (revisedHref === undefined) throw new Error("missing revised proposal link");
    expect(revisionHtml).not.toContain(proposalHref);
    const revisedId = new URL(revisedHref, origin).searchParams.get("prompt_id")!;
    expect(revisedId).not.toBe(promptId);
    expect((await (await get(revisedHref)).text())).toContain(revisedStep);
    const oldProposal = await get(proposalHref);
    expect(oldProposal.status).toBe(303);
    expect(oldProposal.headers.get("location")).toBe(revisedHref);
    expect(await (await get(`/mobile/proactive/${promptId}/revise`)).json()).toEqual({ phase: "saved", href: revisedHref });
    expect((await decide(promptId, csrf)).status).toBe(409);
    expect(await (await decide(promptId, csrf, "revise", { feedback })).json()).toEqual({ href: revisedHref });
    expect(local.provider.state.callCount).toBe(9);
    expect(await (await get("/mobile/agent/history")).json()).toMatchObject({
      requests: [{ request_id: revisionRequest }],
    });
    await host.close();
    host = await openHost();
    const resumed = await connectPhone(host);
    const resumedHtml = await (await resumed.get(revisedHref)).text();
    expect(resumedHtml).toContain(revisedStep);
    expect(resumedHtml).toContain(`本版修改要求<br>${feedback}`);
    const resumedCsrf = resumedHtml.match(/name="pi-csrf" content="([^"]+)"/u)?.[1];
    if (resumedCsrf === undefined) throw new Error("missing CSRF token for the restored proposal");
    const approved = await resumed.decide(revisedId, resumedCsrf);
    expect(approved.status).toBe(200);
    const { request: preparation } = await approved.json() as { request: MobileAgentRequestView };
    expect(preparation.input).toContain(`本版修改要求\n${feedback}`);
    expect(resumedHtml).toContain(`<p>${preparation.input.replaceAll("\n", "<br>")}</p>`);
    expect(preparation.proposal_steps).toEqual([{ text: revisedStep, state: "pending" }]);
    const replay = await resumed.decide(revisedId, resumedCsrf);
    expect(replay.status).toBe(200);
    expect(await replay.json()).toMatchObject({ request: { request_id: preparation.request_id } });
    const resultPath = `/mobile/agent/${preparation.request_id}`;
    const events = resumed.get(`${resultPath}/events`).then((response) => response.text());
    await vi.waitFor(async () => {
      const runningHtml = await (await resumed.get(`${resultPath}/page`)).text();
      expect(runningHtml).toContain('id="pi-proposal-step-1" data-step-state="running"');
      expect(runningHtml).toContain(revisedStep);
    });
    releasePreparation();
    const streamed = await events;
    expect(streamed).toContain(`"proposal_steps":[{"text":"${revisedStep}","state":"running"}]`);
    expect(streamed).toContain(`"proposal_steps":[{"text":"${revisedStep}","state":"completed"}]`);
    expect(streamed).toContain("评审草稿已准备好，请查看。");
    const resultHtml = await (await resumed.get(`${resultPath}/page`)).text();
    expect(resultHtml).toContain("已完成 1 / 1 步");
    const draftPath = resultHtml.match(/href="(\/mobile\/drafts\/[^"/]+\/page)"/u)?.[1];
    if (draftPath === undefined) throw new Error("missing local draft preview");
    const draftHtml = await (await resumed.get(draftPath)).text();
    expect(draftHtml).toContain(draftSubject);
    expect(draftHtml).toContain(recipient);
    expect(draftHtml).toContain(draftBody);
    expect(local.provider.state.callCount).toBe(13);
    expect(cloud.provider.state.callCount).toBe(0);
    expect(await (await resumed.setWatch(true, 1, resumedCsrf)).json()).toMatchObject({ watch: { state: "paused", revision: 2 } });

    await host.close();
    fixture.clock.advanceMs(3 * 60 * 60 * 1_000);
    host = await openHost();
    await host.runProactiveCycle();
    const restoredPhone = await connectPhone(host);
    expect(await (await restoredPhone.get("/mobile/agent/proposals/page")).text()).toContain("主动调研 · 已暂停");
    const oldLinkAfterRestart = await restoredPhone.get(proposalHref);
    expect(oldLinkAfterRestart.status).toBe(303);
    expect(oldLinkAfterRestart.headers.get("location")).toBe(revisedHref);
    expect(await (await restoredPhone.get(`/mobile/proactive/${promptId}/revise`)).json()).toEqual({ phase: "saved", href: revisedHref });
    const restoredProposal = await restoredPhone.get(revisedHref);
    expect(restoredProposal.status).toBe(303);
    expect(restoredProposal.headers.get("location")).toBe(`${resultPath}/page`);
    const restoredPage = await restoredPhone.get(`${resultPath}/page`);
    expect(restoredPage.status).toBe(200);
    const restoredHtml = await restoredPage.text();
    expect(restoredHtml).toContain(draftPath);
    expect(restoredHtml).toContain('id="pi-proposal-step-1" data-step-state="completed"');
    const restoredCsrf = restoredHtml.match(/name="pi-csrf" content="([^"]+)"/u)?.[1];
    if (restoredCsrf === undefined) throw new Error("missing CSRF token after restart");
    expect(await (await restoredPhone.setWatch(false, 2, restoredCsrf)).json()).toMatchObject({ watch: { state: "enabled", revision: 3 } });
    const restoredReplay = await restoredPhone.decide(revisedId, restoredCsrf);
    expect(restoredReplay.status).toBe(200);
    expect(await restoredReplay.json()).toMatchObject({ request: { request_id: preparation.request_id } });
    expect(await (await restoredPhone.decide(promptId, restoredCsrf, "revise", { feedback })).json()).toEqual({ href: revisedHref });
    expect(await (await restoredPhone.get(draftPath)).text()).toContain(draftBody);
    expect(local.provider.state.callCount).toBe(13);
    expect(cloud.provider.state.callCount).toBe(0);
    await host.close();
    fixture.reopen();
    expect(fixture.store.read((tx) => tx.listEmailDrafts())).toHaveLength(1);
    expect(fixture.store.read((tx) => tx.listActionPlans())).toEqual([]);
    fixture.store.read((tx) => {
      expect(tx.listSuggestions(20).map(({ kind }) => kind)).toEqual(["calendar_upcoming"]);
      expect(tx.listPendingOutbox(20)).toEqual([]);
    });
  } finally {
    releasePreparation();
    await host?.close();
    fixture.cleanup();
  }
});
