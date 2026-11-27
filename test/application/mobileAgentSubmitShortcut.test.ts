import { Script } from "node:vm";
import { expect, it, vi } from "vitest";
import { MOBILE_APP_SCRIPT } from "../../src/application/mobileAppScript.js";

it("电脑键盘用 Ctrl/⌘ + Enter 发送，普通 Enter 保留换行", async () => {
  let keydown: ((event: Record<string, unknown>) => void) | undefined;
  let click: (() => void) | undefined;
  const preventDefault = vi.fn();
  const assign = vi.fn();
  const fetch = vi.fn(async () => Response.json({
    request: { request_id: "request_shortcut" },
  }));
  const input = {
    value: "检查今天的事项",
    addEventListener: (event: string, listener: (event: Record<string, unknown>) => void) => {
      if (event === "keydown") keydown = listener;
    },
  };
  const button = {
    disabled: false,
    textContent: "发给 Pi",
    addEventListener: (event: string, listener: () => void) => {
      if (event === "click") click = listener;
    },
    click: () => click?.(),
  };

  new Script(MOBILE_APP_SCRIPT).runInNewContext({
    document: {
      body: { getAttribute: () => "agent" },
      querySelector: () => null,
      querySelectorAll: () => [],
      getElementById: (id: string) => {
        if (id === "pi-agent-input") return input;
        if (id === "pi-agent-request-id") return { value: "request_shortcut" };
        if (id === "pi-agent-send") return button;
        if (id === "pi-status") return { textContent: "", className: "" };
        return null;
      },
    },
    fetch,
    window: { location: { assign } },
  });

  keydown?.({ key: "Enter", ctrlKey: false, metaKey: false, isComposing: false, preventDefault });
  expect(fetch).not.toHaveBeenCalled();
  expect(preventDefault).not.toHaveBeenCalled();

  keydown?.({ key: "Enter", ctrlKey: true, metaKey: false, isComposing: false, preventDefault });
  await vi.waitFor(() => expect(assign).toHaveBeenCalledWith(
    "/mobile/agent/request_shortcut/page",
  ));
  expect(preventDefault).toHaveBeenCalledOnce();
  expect(fetch).toHaveBeenCalledOnce();
});
