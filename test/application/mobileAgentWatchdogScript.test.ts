import { Script } from "node:vm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MOBILE_APP_SCRIPT } from "../../src/application/mobileAppScript.js";
import { MOBILE_AGENT_NO_PROGRESS_AFTER_MS } from "../../src/contracts/mobile.js";

afterEach(() => {
  vi.useRealTimers();
});

describe("mobile agent no-progress status", () => {
  it("uses the host progress age and clears the warning on a new delta", () => {
    vi.useFakeTimers();
    const classes = new Set<string>();
    const output = {
      textContent: "",
      getBoundingClientRect: () => ({ bottom: 0 }),
      classList: {
        add: (value: string) => classes.add(value),
        remove: (value: string) => classes.delete(value),
        contains: (value: string) => classes.has(value),
      },
    };
    const liveStatus = { textContent: "" };
    const liveHistory = { textContent: "", hidden: true };
    const liveQueue = { textContent: "", hidden: true };
    let source: FakeEventSource | undefined;

    class FakeEventSource {
      readyState = 1;
      onopen: (() => void) | undefined;
      onmessage: ((message: { readonly data: string }) => void) | undefined;
      onerror: (() => void) | undefined;
      close = vi.fn(() => {
        this.readyState = 2;
      });

      constructor(_url: string) {
        source = this;
      }
    }

    new Script(MOBILE_APP_SCRIPT).runInNewContext({
      document: {
        body: { getAttribute: () => "agent" },
        addEventListener: vi.fn(),
        querySelector: () => null,
        querySelectorAll: () => [],
        getElementById: (id: string) => {
          switch (id) {
            case "pi-agent-active-request-id":
              return { value: "request_watchdog_script" };
            case "pi-agent-live-response":
              return {};
            case "pi-agent-live-title":
              return { textContent: "处理进度" };
            case "pi-agent-live-status":
              return liveStatus;
            case "pi-agent-live-history":
              return liveHistory;
            case "pi-agent-live-queue":
              return liveQueue;
            case "pi-agent-live-text":
              return output;
            default:
              return null;
          }
        },
      },
      window: {
        EventSource: FakeEventSource,
        location: { pathname: "/mobile/agent/request_watchdog_script/page" },
        addEventListener: vi.fn(),
        setTimeout,
        clearTimeout,
      },
    });
    if (source === undefined) throw new Error("missing event source");

    source.onmessage?.({
      data: JSON.stringify({
        type: "snapshot",
        sequence: 1,
        state: "running",
        text: "",
        activity: "conversation",
        progress_age_ms: 60_000,
      }),
    });
    expect(liveStatus.textContent).toBe("正在查阅群聊");

    vi.advanceTimersByTime(
      MOBILE_AGENT_NO_PROGRESS_AFTER_MS - 60_000,
    );
    expect(liveStatus.textContent).toContain("较久没有新进展");

    source.onmessage?.({
      data: JSON.stringify({
        type: "delta",
        sequence: 2,
        delta: "新的答复",
      }),
    });
    expect(liveStatus.textContent).not.toContain("较久没有新进展");

    vi.advanceTimersByTime(MOBILE_AGENT_NO_PROGRESS_AFTER_MS - 1);
    expect(liveStatus.textContent).not.toContain("较久没有新进展");
    vi.advanceTimersByTime(1);
    expect(liveStatus.textContent).toContain("较久没有新进展");
  });
});
