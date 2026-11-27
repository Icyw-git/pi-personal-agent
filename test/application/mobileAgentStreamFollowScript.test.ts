import { Script } from "node:vm";
import { describe, expect, it, vi } from "vitest";
import { MOBILE_APP_SCRIPT } from "../../src/application/mobileAppScript.js";

describe("mobile agent stream follow", () => {
  it("提案修订恢复会话后显示调研阶段，失败时保留修改意见", async () => {
    let reviseClick: (() => void) | undefined;
    const feedback = {
      value: "只准备提纲，暂不拟邮件。",
      focus: vi.fn(),
    };
    const status = { textContent: "", className: "" };
    const progress = { hidden: true, getAttribute: () => null };
    const meter = { value: 0 };
    const stage = { textContent: "" };
    const timers = new Map<number, () => void>();
    let timerId = 0;
    let phase = "researching";
    let finishRevision!: () => void;
    const revisionWaiting = new Promise<void>((resolve) => { finishRevision = resolve; });
    const button = {
      textContent: "生成新版提案",
      disabled: false,
      getAttribute: (name: string) => name === "data-proposal-id" ? "prompt_session_expired" : null,
      addEventListener: (event: string, listener: () => void) => {
        if (event === "click") reviseClick = listener;
      },
    };
    let reviseCalls = 0;
    const fetch = vi.fn(async (path: string, init: RequestInit) => {
      if (path === "/mobile/proactive/prompt_session_expired/revise") {
        if (init.method === "GET") return Response.json({ phase });
        reviseCalls += 1;
        if (reviseCalls === 1) {
          return Response.json({ error: { code: "unauthenticated" } }, { status: 401 });
        }
        expect(new Headers(init.headers).get("x-pi-csrf")).toBe("restored-csrf");
        await revisionWaiting;
        return Response.json({ error: { code: "semantic_output_invalid" } }, { status: 422 });
      }
      expect(path).toBe("/mobile/tailscale/session");
      expect(init.method).toBe("POST");
      return Response.json({ csrf_token: "restored-csrf" });
    });

    new Script(MOBILE_APP_SCRIPT).runInNewContext({
      document: {
        body: { getAttribute: () => "agent" },
        querySelector: (selector: string) => selector === 'meta[name="pi-csrf"]'
          ? { getAttribute: () => "expired-csrf" }
          : null,
        querySelectorAll: () => [],
        getElementById: (id: string) => ({
          "pi-proposal-revise": button,
          "pi-proposal-feedback": feedback,
          "pi-proposal-revision-progress": progress,
          "pi-proposal-revision-meter": meter,
          "pi-proposal-revision-stage": stage,
          "pi-status": status,
        })[id] ?? null,
      },
      fetch,
      Headers,
      Response,
      TextDecoder,
      Uint8Array,
      btoa: (value: string) => Buffer.from(value, "binary").toString("base64"),
      atob: (value: string) => Buffer.from(value, "base64").toString("binary"),
      window: {
        location: { pathname: "/mobile/agent/proposals/prompt_session_expired", search: "" },
        setTimeout(callback: () => void) { timers.set(++timerId, callback); return timerId; },
        clearTimeout(id: number) { timers.delete(id); },
      },
    });
    expect(reviseClick).toBeDefined();
    reviseClick?.();
    expect(progress.hidden).toBe(false);
    expect(stage.textContent).toBe("正在核对提案来源");
    const runPoll = () => {
      const [id, callback] = [...timers.entries()][0]!;
      timers.delete(id);
      callback();
    };
    try {
      await vi.waitFor(() => expect(reviseCalls).toBe(2));
      runPoll();
      await vi.waitFor(() => expect(stage.textContent).toBe("正在按修改意见重新调研"));
      expect(meter.value).toBe(1);
      phase = "draft_ready";
      runPoll();
      await vi.waitFor(() => expect(stage.textContent).toBe("新版草案已生成，等待核对和保存"));
      expect(meter.value).toBe(2);
    } finally {
      finishRevision();
    }
    await vi.waitFor(() => expect(status.textContent).toBe(
      "Pi 没有生成可保存的新版。原提案和修改意见已保留。",
    ));
    expect(feedback.value).toBe("只准备提纲，暂不拟邮件。");
    expect(progress.hidden).toBe(true);
    expect(timers.size).toBe(0);
    expect(reviseCalls).toBe(2);
    expect(fetch.mock.calls.map(([path, init]) => [init.method, path])).toEqual([
      ["POST", "/mobile/proactive/prompt_session_expired/revise"],
      ["POST", "/mobile/tailscale/session"],
      ["POST", "/mobile/proactive/prompt_session_expired/revise"],
      ["GET", "/mobile/proactive/prompt_session_expired/revise"],
      ["GET", "/mobile/proactive/prompt_session_expired/revise"],
    ]);
  });

  it("重新打开提案时只查询已有修订，并打开已保存的新版", async () => {
    const progress = { hidden: false, getAttribute: (key: string) => key === "data-resume-revision" ? "true" : null };
    const meter = { value: 1 };
    const stage = { textContent: "正在按修改意见重新调研" };
    const button = { disabled: false, getAttribute: () => "previous-prompt", addEventListener: vi.fn() };
    const timers: Array<() => void> = [];
    const assign = vi.fn();
    const href = "/mobile/agent/page?prompt_id=revised-prompt";
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json({ phase: "draft_ready" }))
      .mockResolvedValueOnce(Response.json({ phase: "saved", href }));
    new Script(MOBILE_APP_SCRIPT).runInNewContext({
      document: {
        body: { getAttribute: () => "agent" },
        querySelector: () => null,
        querySelectorAll: () => [],
        getElementById: (id: string) => ({
          "pi-proposal-revise": button,
          "pi-proposal-revision-progress": progress,
          "pi-proposal-revision-meter": meter,
          "pi-proposal-revision-stage": stage,
        })[id] ?? null,
      },
      fetch, Headers, Response,
      window: {
        location: { pathname: "/mobile/agent/page", search: "?prompt_id=previous-prompt", assign },
        setTimeout(callback: () => void) { return timers.push(callback); },
        clearTimeout: vi.fn(),
      },
    });
    expect(button.disabled).toBe(true);
    timers.shift()?.();
    await vi.waitFor(() => expect(meter.value).toBe(2));
    expect(stage.textContent).toBe("新版草案已生成，等待核对和保存");
    timers.shift()?.();
    await vi.waitFor(() => expect(assign).toHaveBeenCalledExactlyOnceWith(href));
    expect(fetch.mock.calls.map(([path, init]) => [init.method, path])).toEqual([
      ["GET", "/mobile/proactive/previous-prompt/revise"],
      ["GET", "/mobile/proactive/previous-prompt/revise"],
    ]);
  });

  it("follows live text and reconnect snapshots and keeps unread text available after completion", () => {
    const animationFrames: Array<() => void> = [];
    const scrollBy = vi.fn();
    let scrollHandler: (() => void) | undefined;
    let latestClick: (() => void) | undefined;
    let source: FakeEventSource | undefined;
    const classes = new Set<string>();
    const tail = { textContent: "", remove: vi.fn() };
    const appendTail = vi.fn();
    const output = {
      textContent: "",
      innerHTML: "",
      lastElementChild: { matches: (selector: string) => selector.startsWith("p,"), appendChild: appendTail },
      getBoundingClientRect: vi.fn(() => ({ bottom: 700 })),
      classList: {
        add: (value: string) => classes.add(value),
        remove: (value: string) => classes.delete(value),
        contains: (value: string) => classes.has(value),
      },
    };
    const latestButton = {
      hidden: true,
      addEventListener: (_event: string, listener: () => void) => {
        latestClick = listener;
      },
    };
    const proposalMeter = { value: 0 };
    const proposalSummary = { textContent: "" };
    const proposalStepLabels = [{ textContent: "" }, { textContent: "" }];
    const proposalStepRows = proposalStepLabels.map((label) => ({
      querySelector: () => label,
      setAttribute: vi.fn(),
    }));

    class FakeEventSource {
      readyState = 1;
      onopen: (() => void) | undefined;
      onmessage: ((message: { readonly data: string }) => void) | undefined;
      onerror: (() => void) | undefined;
      readonly close = vi.fn();

      constructor(url: string) {
        expect(url).toBe("/mobile/agent/request_stream_follow/events");
        source = this;
      }
    }

    new Script(MOBILE_APP_SCRIPT).runInNewContext({
      document: {
        body: { getAttribute: () => "agent" },
        addEventListener: () => undefined,
        querySelector: () => null,
        querySelectorAll: () => [],
        createElement: (name: string) => {
          expect(name).toBe("span");
          return tail;
        },
        getElementById: (id: string) => {
          switch (id) {
            case "pi-agent-active-request-id":
              return { value: "request_stream_follow" };
            case "pi-agent-live-response":
              return { setAttribute: vi.fn() };
            case "pi-agent-live-title":
              return { textContent: "处理进度" };
            case "pi-agent-live-status":
              return { textContent: "" };
            case "pi-agent-live-history":
              return { textContent: "", hidden: true };
            case "pi-agent-live-queue":
              return { textContent: "", hidden: true };
            case "pi-agent-live-text":
              return output;
            case "pi-agent-live-latest":
              return latestButton;
            case "pi-agent-results":
              return { innerHTML: "" };
            case "pi-proposal-preparation-meter":
              return proposalMeter;
            case "pi-proposal-preparation-summary":
              return proposalSummary;
            case "pi-proposal-step-1":
              return proposalStepRows[0];
            case "pi-proposal-step-2":
              return proposalStepRows[1];
            default:
              return null;
          }
        },
      },
      fetch: vi.fn(),
      window: {
        EventSource: FakeEventSource,
        innerHeight: 600,
        scrollBy,
        requestAnimationFrame: (callback: () => void) => {
          animationFrames.push(callback);
          return animationFrames.length;
        },
        setTimeout: () => 1,
        clearTimeout: () => undefined,
        location: { pathname: "/mobile/agent/request_stream_follow/page" },
        addEventListener: (event: string, listener: () => void) => {
          if (event === "scroll") scrollHandler = listener;
        },
      },
    });
    if (source === undefined) throw new Error("missing event source");

    source.onmessage?.({ data: JSON.stringify({
      type: "snapshot", sequence: 0, state: "running", text: "打开页面时已经有一段答复",
    }) });
    expect(latestButton.hidden).toBe(false);
    expect(scrollBy).not.toHaveBeenCalled();
    latestClick?.();
    scrollBy.mockClear();
    source.onopen?.();
    source.onmessage?.({ data: JSON.stringify({
      type: "snapshot", sequence: 0, state: "running", text: "",
    }) });

    source.onmessage?.({
      data: JSON.stringify({ type: "delta", sequence: 1, delta: "第一段" }),
    });
    animationFrames.shift()?.();
    expect(output.textContent).toBe("第一段");
    expect(scrollBy).toHaveBeenLastCalledWith(0, 124);
    expect(latestButton.hidden).toBe(true);

    output.getBoundingClientRect.mockReturnValue({ bottom: 900 });
    scrollHandler?.();
    source.onmessage?.({
      data: JSON.stringify({ type: "delta", sequence: 2, delta: "第二段" }),
    });
    animationFrames.shift()?.();
    expect(output.textContent).toBe("第一段第二段");
    expect(scrollBy).toHaveBeenCalledTimes(1);
    expect(latestButton.hidden).toBe(false);

    latestClick?.();
    expect(latestButton.hidden).toBe(true);
    expect(scrollBy).toHaveBeenLastCalledWith(0, 324);

    source.onmessage?.({ data: JSON.stringify({
      type: "delta", sequence: 3, delta: "第三段", html: "<p>第一段第二段第三段</p>",
    }) });
    source.onmessage?.({ data: JSON.stringify({ type: "delta", sequence: 4, delta: "，继续" }) });
    animationFrames.shift()?.();
    expect(output.innerHTML).toBe("<p>第一段第二段第三段</p>");
    expect(appendTail).toHaveBeenCalledExactlyOnceWith(tail);
    expect(tail.textContent).toBe("，继续");

    source.onmessage?.({ data: JSON.stringify({ type: "delta", sequence: 5, delta: "显示" }) });
    animationFrames.shift()?.();
    expect(tail.textContent).toBe("，继续显示");

    scrollBy.mockClear();
    source.onerror?.();
    expect(scrollBy).not.toHaveBeenCalled();
    source.onopen?.();
    source.onmessage?.({ data: JSON.stringify({
      type: "snapshot", sequence: 1, state: "running", text: "重连时补回一段更长的答复",
    }) });
    expect(scrollBy).toHaveBeenCalledOnce();
    expect(latestButton.hidden).toBe(true);

    scrollHandler?.();
    scrollBy.mockClear();
    source.onmessage?.({ data: JSON.stringify({
      type: "snapshot", sequence: 2, state: "running", text: "重连时补回一段更长的答复",
      proposal_steps: [{ state: "completed" }, { state: "running" }],
    }) });
    expect(latestButton.hidden).toBe(true);
    expect(proposalSummary.textContent).toBe("已完成 1 / 2 步");
    expect(proposalStepLabels.map((label) => label.textContent)).toEqual(["已完成", "处理中"]);
    source.onmessage?.({ data: JSON.stringify({
      type: "done", sequence: 3, request: {
        state: "settled", response: "最终答复", proposal_steps: [{ state: "completed" }, { state: "running" }],
      }, results_html: "",
    }) });
    expect(proposalMeter.value).toBe(1);
    expect(proposalStepLabels.map((label) => label.textContent)).toEqual(["已完成", "未完成"]);
    expect(scrollBy).not.toHaveBeenCalled();
    expect(latestButton.hidden).toBe(false);
    latestClick?.();
    expect(latestButton.hidden).toBe(true);
    expect(scrollBy).toHaveBeenCalledOnce();
  });
});
