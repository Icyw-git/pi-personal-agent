import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { InMemoryCredentialStore } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxProvider, fauxToolCall, type Model } from "@earendil-works/pi-ai/compat";
import { expect, it, vi } from "vitest";
import { createMagpieCodexSessionSearch } from "../../src/adapters/magpie/sessionSearch.js";
import { PiLaneSessionFactory } from "../../src/adapters/pi/factory.js";
import { FIND_CODEX_DELEGATION_SESSIONS, READ_PRIVATE_DELEGATION_RESULT, SUGGEST_AGENT_DELEGATION } from "../../src/application/privateDelegationAgentTools.js";
import { MOBILE_CSRF_HEADER } from "../../src/contracts/mobileHttp.js";
import { createSyntheticMobileHost } from "../../src/entries/gate03MobileHost.js";
import { delegationSnapshotSources } from "../../src/infrastructure/files/delegationSnapshotSource.js";
import { SystemClock } from "../../src/infrastructure/systemClock.js";
import type { AgentDelegationRunner } from "../../src/ports/agentDelegationRunner.js";

const origin = "https://workbench.example.test:8443";
const peer = { node_id: "SYNTHETIC-DELEGATION-PHONE", user_id: "7201" };

it("answers simple chat directly and returns authorized, versioned sources after a confirmed delegation", async ({ onTestFinished }) => {
  const runtime = await ModelRuntime.create({
    modelsPath: null, refreshOnCreate: false, credentials: new InMemoryCredentialStore(),
  });
  const provider = fauxProvider({ api: "faux-delegation", provider: "local-delegation", models: [{ id: "test-pi" }] });
  runtime.registerNativeProvider(provider.provider);
  const run = { session_ref: "synthetic-thread", run_ref: "synthetic-turn" };
  const call = vi.fn().mockResolvedValue({ content: [
    "1. qoder:other-agent · 不相关会话",
    "2. codex:unregistered-thread · 未登记会话",
    "3. codex:synthetic-thread · STORE-ONLY-TRANSCRIPT",
    "   D:/unrelated-path · 2026-11-26",
  ].join("\n") });
  const runner = {
    executor: "codex", profile_id: "codex-fixture", models: new Map([["selected-model", ["high"]]]),
    start: vi.fn<AgentDelegationRunner["start"]>().mockResolvedValue(run),
    lookup: vi.fn<AgentDelegationRunner["lookup"]>().mockResolvedValueOnce({
      state: "running", run, progress: { phase: "searching", sequence: 1 },
    }).mockResolvedValue({
      state: "completed", run, answer: "汇总逻辑已定位，合成测试通过。", sources: [{ path: "report.ts", line: 6 }],
    }),
    cancel: vi.fn<NonNullable<AgentDelegationRunner["cancel"]>>().mockResolvedValue(undefined),
    steer: vi.fn<NonNullable<AgentDelegationRunner["steer"]>>().mockResolvedValue(undefined),
  } satisfies AgentDelegationRunner;
  const args = {
    executor: "codex", snapshot_id: "synthetic-report",
    model: "selected-model", effort: "high",
    brief: "在合成报表仓库运行验证并注明汇总逻辑的位置", reason: "需要仓库测试输出作为证据。",
  };
  const simple = vi.fn(() => fauxAssistantMessage("你好。"));
  const suggest = vi.fn(() => fauxAssistantMessage([
    fauxToolCall(SUGGEST_AGENT_DELEGATION, args, { id: "suggest-one" }),
    fauxToolCall(SUGGEST_AGENT_DELEGATION, args, { id: "suggest-repeat" }),
  ], { stopReason: "toolUse" }));
  provider.setResponses([simple, suggest, (context) => {
    const tools = context.messages.filter((message) => message.role === "toolResult");
    expect(tools).toHaveLength(2);
    expect(JSON.stringify(tools.map(({ content }) => content))).toContain("awaiting_user_confirmation");
    return fauxAssistantMessage("可以委派验证，等待你确认。");
  }]);
  const parent = realpathSync(tmpdir());
  const repo = mkdtempSync(join(parent, "pi-delegation-source-"));
  onTestFinished(() => {
    if (dirname(realpathSync(repo)) !== parent || !basename(repo).startsWith("pi-delegation-source-")) throw new Error("Unexpected fixture directory");
    rmSync(repo, { recursive: true, force: true });
  });
  const report = join(repo, "report.ts");
  const body = Array.from({ length: 12 }, (_, index) => index === 5 ? 'const value = "<original>";' : `// line ${index + 1}`).join("\r\n");
  writeFileSync(report, body, "utf8");
  const sources = delegationSnapshotSources(new Map([[args.snapshot_id, repo]]));
  const host = createSyntheticMobileHost({
    origin, rp_id: "workbench.example.test", bind_host: "127.0.0.1", port: 8443,
    cert_path: resolve("unused-cert.pem"), key_path: resolve("unused-key.pem"),
  }, new SystemClock(), {
    tailscalePeer: peer,
    delegation: { runners: [runner], openSource: sources.openSource, searchCodexSessions: createMagpieCodexSessionSearch({ call }), snapshots: [{
      snapshot_id: args.snapshot_id, snapshot_label: "合成报表快照",
      files: sources.bindFiles(args.snapshot_id, [{ path: "report.ts", lines: 12 }]),
    }] },
    laneSessions: (root) => {
      const cwd = join(root, "pi-fixture");
      mkdirSync(cwd);
      const model = provider.getModel() as unknown as Model<never>;
      return new PiLaneSessionFactory({
        public: { profile_id: "delegation-public", cwd, agent_dir: join(cwd, "public"), session_dir: join(cwd, "sessions"), runtime, model },
        private: { profile_id: "delegation-private", cwd, agent_dir: join(cwd, "private"), runtime, model, local_provider_id: "local-delegation" },
      });
    },
  });
  try {
    const login = await host.handle(new Request(origin + "/mobile/tailscale/session", {
      method: "POST", headers: { origin },
    }), peer);
    expect(login.status).toBe(200);
    const cookie = login.headers.get("set-cookie")!.split(";", 1)[0]!;
    const { csrf_token: csrf } = await login.json() as { csrf_token: string };
    const get = (path: string) => host.handle(new Request(origin + path, { headers: { cookie } }), peer);
    const post = (path: string, body: object, token = csrf) => host.handle(new Request(origin + path, {
      method: "POST", headers: { cookie, origin, "content-type": "application/json", [MOBILE_CSRF_HEADER]: token },
      body: JSON.stringify(body),
    }), peer);
    async function submit(id: string, input: string, parent_request_id?: string) {
      expect((await post("/mobile/agent", { request_id: id, input, parent_request_id })).status).toBe(200);
      return (await get(`/mobile/agent/${id}/events`)).text();
    }
    async function delegationHtml(response: Response): Promise<string> {
      expect(response.status).toBe(200);
      const payload = await response.json() as { delegation_html: string };
      return payload.delegation_html;
    }

    const easy = "request_simple_delegation";
    const hard = "request_complex_delegation";
    expect(await submit(easy, "你好")).toContain("你好。");
    expect(call).not.toHaveBeenCalled();
    expect(suggest).not.toHaveBeenCalled();
    expect(simple).toHaveBeenCalledTimes(1);
    expect(await (await get(`/mobile/agent/${easy}/page`)).text()).not.toContain("data-delegation-card");
    const events = await submit(hard, "必要时委派，在合成仓库运行验证并给出来源。");
    expect(events).toContain("等待你确认");
    expect(events).toContain("待确认");
    expect(runner.start).not.toHaveBeenCalled();

    const path = `/mobile/agent/${hard}`;
    const { request } = await (await get(path)).json() as { request: { delegations: { id: string }[] } };
    expect(request.delegations).toHaveLength(1);
    const id = request.delegations[0]!.id;
    const selection = { executor: "codex", model: "selected-model", effort: "high", session: { mode: "new" } };
    expect((await post(path + "/delegation/start", { id, selection }, "invalid")).ok).toBe(false);
    expect((await post(`/mobile/agent/${easy}/delegation/start`, { id, selection })).ok).toBe(false);
    expect(runner.start).not.toHaveBeenCalled();

    const running = await delegationHtml(await post(path + "/delegation/start", { id, selection }));
    expect(running).toContain("执行中");
    expect(running).toContain("停止委派");
    expect(running).toContain("补充给执行 Agent");
    expect(runner.start).toHaveBeenCalledExactlyOnceWith({
      delegation_id: id, brief: args.brief, snapshot_id: args.snapshot_id, model: "selected-model", effort: "high",
    });
    expect((await post(`/mobile/agent/${easy}/delegation/steer`, {
      id, text: "越权补充", steer_id: "synthetic-other-steer",
    })).ok).toBe(false);
    expect(await delegationHtml(await post(path + "/delegation/steer", {
      id, text: "只核对负数输入，并保留原交付格式。", steer_id: "synthetic-steer-1",
    }))).toContain("执行中");
    expect(runner.steer).toHaveBeenCalledExactlyOnceWith(
      run, "只核对负数输入，并保留原交付格式。", "synthetic-steer-1",
    );
    const searching = await delegationHtml(await post(path + "/delegation/reconcile", { id }));
    expect(searching).toContain("正在查找相关内容");
    expect(searching).toContain('data-delegation-progress-step="reading" data-step-state="completed"');
    expect(searching).toContain('data-delegation-progress-step="searching" data-step-state="current" aria-current="step"');
    expect(searching).toContain('data-delegation-progress-step="using_tool" data-step-state="pending"');
    expect(await delegationHtml(await post(path + "/delegation/cancel", { id }))).toContain("正在确认停止");
    expect(runner.cancel).toHaveBeenCalledExactlyOnceWith(run);
    const completion = await delegationHtml(await post(path + "/delegation/reconcile", { id }));
    expect(completion).toContain("report.ts · 第 6 行");
    expect(completion).toContain("已完成");
    expect(completion).not.toMatch(/synthetic-thread|synthetic-turn/u);
    expect((await post(path + "/delegation/steer", {
      id, text: "已经结束后的补充", steer_id: "synthetic-steer-late",
    })).ok).toBe(false);
    const sourceSuffix = `/delegation/${id}/source/1/page`;
    const sourceLink = path + sourceSuffix;
    const original = await (await get(path + "/page")).text();
    expect(original).toContain("合成测试通过");
    expect(original).toContain(`href="${sourceLink}"`);
    expect((await get(`/mobile/agent/${easy}${sourceSuffix}`)).status).toBe(409);
    const preview = await get(sourceLink);
    expect(preview.status).toBe(200);
    const excerpt = await preview.text();
    expect(excerpt).toContain('<mark aria-current="location">6  const value = &quot;&lt;original&gt;&quot;;</mark>');
    expect(excerpt).toContain("// line 11");
    expect(excerpt).not.toContain("// line 12");
    expect(excerpt).not.toContain(repo);

    provider.setResponses([() => fauxAssistantMessage([
      fauxToolCall(READ_PRIVATE_DELEGATION_RESULT, { max_chars: 7 }, { id: "read-delegation-result" }),
    ], { stopReason: "toolUse" }), (context) => {
      const read = context.messages.findLast((message) => message.role === "toolResult");
      const output = JSON.stringify(read);
      expect(output).toContain("汇总逻辑已定位");
      expect(output).toMatch(/report\.ts.*6/u);
      expect(output).toContain("codex");
      expect(output).toMatch(/next_offset[^0-9]*7/u);
      expect(output).not.toMatch(/synthetic-thread|synthetic-turn|codex-fixture/u);
      return fauxAssistantMessage([
        fauxToolCall(READ_PRIVATE_DELEGATION_RESULT, { delegation_id: id, offset: 7 }, { id: "read-delegation-result-rest" }),
      ], { stopReason: "toolUse" });
    }, (context) => {
      const read = context.messages.findLast((message) => message.role === "toolResult");
      expect(JSON.stringify(read)).toContain("合成测试通过");
      return fauxAssistantMessage("Codex 把汇总逻辑定位到了 report.ts 第 6 行。");
    }]);
    const recap = "request_delegation_recap";
    expect(await submit(recap, "Codex 找到了什么？", hard)).toContain("Codex 把汇总逻辑定位到了");
    const recapPage = await (await get(`/mobile/agent/${recap}/page`)).text();
    expect(recapPage).toContain(`href="${path}/page"`);
    expect(runner.start).toHaveBeenCalledTimes(1);
    expect(call).not.toHaveBeenCalled();

    provider.setResponses([() => fauxAssistantMessage([
      fauxToolCall(READ_PRIVATE_DELEGATION_RESULT, { delegation_id: id }, { id: "other-work-item" }),
    ], { stopReason: "toolUse" }), (context) => {
      const read = context.messages.findLast((message) => message.role === "toolResult");
      const output = JSON.stringify(read);
      expect(output).toContain("no_completed_result");
      expect(output).not.toContain("汇总逻辑已定位");
      return fauxAssistantMessage("这条对话没有委派结果。");
    }]);
    expect(await submit("request_other_delegation_recap", "查这条对话的委派结果", easy)).toContain("没有委派结果");

    provider.setResponses([() => fauxAssistantMessage([
      fauxToolCall(FIND_CODEX_DELEGATION_SESSIONS, {
        snapshot_id: args.snapshot_id, query: "合成报表", max_sessions: 4,
      }, { id: "find-session" }),
    ], { stopReason: "toolUse" }), (context) => {
      const local = JSON.stringify(context.messages.findLast((message) => message.role === "toolResult"));
      expect(local).toContain(id);
      expect(local).toContain("workbench");
      expect(call).not.toHaveBeenCalled();
      return fauxAssistantMessage([
        fauxToolCall(FIND_CODEX_DELEGATION_SESSIONS, {
          snapshot_id: args.snapshot_id, query: "合成报表", include_history: true, max_sessions: 20,
        }, { id: "find-session-history" }),
      ], { stopReason: "toolUse" });
    }, (context) => {
      const toolOutput = JSON.stringify(context.messages.filter((message) => message.role === "toolResult"));
      expect(toolOutput).toContain(id);
      expect(toolOutput).toContain("magpie");
      expect(toolOutput).not.toMatch(/unregistered-thread|synthetic-thread|STORE-ONLY-TRANSCRIPT|unrelated-path/u);
      return fauxAssistantMessage([
        fauxToolCall(SUGGEST_AGENT_DELEGATION, { ...args, resume_delegation_id: id }, { id: "suggest-resume" }),
      ], { stopReason: "toolUse" });
    }, () => fauxAssistantMessage("找到可继续的 Codex 会话。")]);
    const continuation = "request_resume_delegation";
    expect(await submit(continuation, "让 Codex 接着上次的汇总验证继续。")).toContain("找到可继续");
    expect(call).toHaveBeenCalledExactlyOnceWith({
      tool: "search_sessions", arguments: { agent: "codex", query: "合成报表", limit: 20 },
    }, expect.any(AbortSignal));
    expect(runner.start).toHaveBeenCalledTimes(1);
    const continuationPath = `/mobile/agent/${continuation}`;
    const view = await (await get(continuationPath)).json() as { request: {
      delegations: { id: string; options: { sessions: { id: string }[] }[] }[];
    } };
    const next = view.request.delegations[0]!;
    expect(next.options[0]?.sessions).toEqual([{ id, label: args.brief }]);
    const continuationPage = await (await get(continuationPath + "/page")).text();
    expect(continuationPage).toContain(`data-recommended-session="${id}"`);
    expect(continuationPage).toContain('data-recommended-model="selected-model"');
    expect(continuationPage).toContain('data-recommended-effort="high"');
    expect(continuationPage).toContain("建议 · selected-model · high");
    const resumed = { ...run, run_ref: "synthetic-next-turn" };
    runner.start.mockResolvedValueOnce(resumed);
    const resume = { ...selection, session: { mode: "resume", delegation_id: id } };
    expect(await delegationHtml(await post(continuationPath + "/delegation/start", { id: next.id, selection: resume })))
      .toContain("执行中");
    expect(runner.start).toHaveBeenLastCalledWith(expect.objectContaining({ session_ref: run.session_ref }));
    expect(host.status().delegations).toEqual([
      { state: "running", mode: "resume", reusedSession: true },
      { state: "completed", mode: "new", sourceCount: 1 },
    ]);
    runner.lookup.mockResolvedValueOnce({
      state: "completed", run: resumed, answer: "SECOND-ANSWER-CANARY", sources: [{ path: "report.ts", line: 6 }],
    });
    expect(await delegationHtml(await post(continuationPath + "/delegation/reconcile", { id: next.id })))
      .toContain("SECOND-ANSWER-CANARY");
    const settledDelegations = await host.finalDelegationStatus?.();
    expect(settledDelegations).toEqual([
      { state: "completed", mode: "resume", reusedSession: true, sourceCount: 1 },
      { state: "completed", mode: "new", sourceCount: 1 },
    ]);
    expect(JSON.stringify(settledDelegations)).not.toContain("SECOND-ANSWER-CANARY");
    expect(runner.start).toHaveBeenCalledTimes(2);
    expect(runner.lookup).toHaveBeenCalledTimes(3);

    writeFileSync(report, body.replace("original", "changed!"), "utf8");
    const stale = await get(sourceLink);
    expect(stale.status).toBe(409);
    expect(await stale.text()).not.toContain("changed!");
    expect((await post(path + "/forget", {})).status).toBe(200);
    expect(await (await get(path + "/page")).text()).not.toContain(sourceSuffix);
    expect(await (await get(`/mobile/agent/${recap}/page`)).text()).not.toContain("Codex 把汇总逻辑定位到了");
    expect((await get(sourceLink)).ok).toBe(false);
    expect(host.status().sends).toBe(0);
  } finally {
    await host.close();
  }
});
