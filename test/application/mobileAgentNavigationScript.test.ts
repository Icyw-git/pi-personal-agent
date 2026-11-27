import { Script } from "node:vm";
import { describe, expect, it, vi } from "vitest";
import { MOBILE_APP_SCRIPT } from "../../src/application/mobileAppScript.js";

describe("mobile workspace navigation", () => {
  it("uses the returned page and wires its controls without a full reload", async () => {
    const documentListeners = new Map<string, Array<(event: unknown) => void>>();
    const replaceMain = vi.fn();
    const pushState = vi.fn();
    const assign = vi.fn();
    const reload = vi.fn();
    const scrollTo = vi.fn();
    let currentPage = "proposals";
    let historyState: Record<string, unknown> | null = null;
    let documentReadClick: (() => void) | undefined;
    let documentInputListener: (() => void) | undefined;
    const documentRead = {
      disabled: false,
      textContent: "读取",
      addEventListener: (event: string, listener: () => void) => {
        if (event === "click") documentReadClick = listener;
      },
    };
    const documentInput = {
      addEventListener: (event: string, listener: () => void) => {
        if (event === "input") documentInputListener = listener;
      },
    };

    const currentMain = {
      contains: () => false,
      querySelector: () => null,
      replaceWith: replaceMain,
    };
    const nextMain = {
      classList: { add: vi.fn() },
      contains: () => false,
      querySelector: () => null,
      querySelectorAll: () => [],
    };
    class DOMParser {
      parseFromString() {
        return {
          body: {
            getAttribute: (name: string) => name === "data-page" ? "documents" : null,
          },
          querySelector: (selector: string) => selector === "main" ? nextMain : null,
          title: "读取云文档",
        };
      }
    }

    const document = {
      body: {
        getAttribute: () => currentPage,
        setAttribute: (name: string, value: string) => {
          if (name === "data-page") currentPage = value;
        },
        removeAttribute: vi.fn(),
      },
      title: "",
      addEventListener: (event: string, listener: (event: unknown) => void) => {
        const listeners = documentListeners.get(event) ?? [];
        listeners.push(listener);
        documentListeners.set(event, listeners);
      },
      getElementById: (id: string) => {
        if (currentPage !== "documents") return null;
        if (id === "pi-document-read") return documentRead;
        if (id === "pi-document-url") return documentInput;
        return null;
      },
      querySelector: (selector: string) => selector === "main" ? currentMain : null,
      querySelectorAll: () => [],
    };
    const window = {
      DOMParser,
      addEventListener: vi.fn(),
      history: {
        get state() { return historyState; },
        pushState: (state: Record<string, unknown>, _unused: string, href: string) => {
          historyState = state;
          pushState(state, href);
        },
        replaceState: (state: Record<string, unknown>) => { historyState = state; },
      },
      location: {
        assign,
        hash: "",
        origin: "https://workbench.example.test",
        pathname: "/mobile/agent/proposals/page",
        reload,
        search: "",
      },
      scrollTo,
      scrollY: 0,
    };
    const fetch = vi.fn(async () => new Response(
      '<html><head><title>设置与能力 · Pi</title></head><body data-page="settings"><main></main></body></html>',
      { headers: { "content-type": "text/html" } },
    ));

    new Script(MOBILE_APP_SCRIPT).runInNewContext({
      document,
      fetch,
      Headers,
      Response,
      window,
    });

    const link = {
      addEventListener: vi.fn(),
      getAttribute: (name: string) => name === "aria-busy" ? null : null,
      hasAttribute: () => false,
      origin: "https://workbench.example.test",
      pathname: "/mobile/documents/page",
      removeAttribute: vi.fn(),
      setAttribute: vi.fn(),
      search: "",
    };
    const event = {
      altKey: false,
      button: 0,
      ctrlKey: false,
      defaultPrevented: false,
      metaKey: false,
      preventDefault: vi.fn(),
      shiftKey: false,
      target: { closest: () => link },
    };
    for (const listener of documentListeners.get("click") ?? []) listener(event);

    await vi.waitFor(() => expect(replaceMain).toHaveBeenCalledOnce());
    expect(fetch).toHaveBeenCalledWith("/mobile/documents/page", {
      credentials: "same-origin",
      redirect: "error",
    });
    expect(pushState).toHaveBeenCalledWith(
      expect.objectContaining({ from: "/mobile/agent/proposals/page", piAgentView: "documents" }),
      "/mobile/documents/page",
    );
    expect(currentPage).toBe("documents");
    expect(documentReadClick).toBeDefined();
    expect(documentInputListener).toBeDefined();
    expect(event.preventDefault).toHaveBeenCalledOnce();
    expect(assign).not.toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();
  });

  it("refreshes a record decision in place after the write succeeds", async () => {
    const documentListeners = new Map<string, Array<(event: unknown) => void>>();
    const replaceMain = vi.fn();
    const assign = vi.fn();
    const reload = vi.fn();
    const scrollTo = vi.fn();
    let currentPage = "inbox";
    let confirmClick: (() => void) | undefined;
    const confirm = {
      ariaBusy: null as string | null,
      disabled: false,
      textContent: "确认此事务",
      addEventListener: (event: string, listener: () => void) => {
        if (event === "click") confirmClick = listener;
      },
    };
    const status = { className: "", textContent: "" };
    const currentMain = {
      contains: () => false,
      querySelector: () => null,
      replaceWith: replaceMain,
    };
    const nextMain = {
      classList: { add: vi.fn() },
      querySelector: () => null,
      querySelectorAll: () => [],
    };
    class DOMParser {
      parseFromString() {
        return {
          body: { getAttribute: (name: string) => name === "data-page" ? "inbox" : null },
          querySelector: (selector: string) => {
            if (selector === "main") return nextMain;
            const name = selector.match(/^meta\[name="([^"]+)"\]$/u)?.[1] ?? "";
            return metas[name] === undefined ? null : { getAttribute: () => metas[name] };
          },
          title: "处理收集项 · Pi",
        };
      }
    }
    const metas: Record<string, string> = {
      "pi-csrf": "csrf-token",
      "pi-inbox-id": "inbox-one",
      "pi-commitment-id": "commitment-one",
      "pi-commitment-revision": "4",
    };
    const document = {
      body: {
        getAttribute: () => currentPage,
        removeAttribute: vi.fn(),
        setAttribute: (name: string, value: string) => {
          if (name === "data-page") currentPage = value;
        },
      },
      title: "",
      addEventListener: (event: string, listener: (event: unknown) => void) => {
        const listeners = documentListeners.get(event) ?? [];
        listeners.push(listener);
        documentListeners.set(event, listeners);
      },
      getElementById: (id: string) => {
        if (id === "pi-inbox-confirm") return confirm;
        if (id === "pi-status") return status;
        return null;
      },
      querySelector: (selector: string) => {
        if (selector === "main") return currentMain;
        const name = selector.match(/^meta\[name="([^"]+)"\]$/u)?.[1] ?? "";
        return metas[name] === undefined ? null : { getAttribute: () => metas[name] };
      },
      querySelectorAll: () => [],
    };
    const window = {
      DOMParser,
      addEventListener: vi.fn(),
      history: {
        state: null,
        pushState: vi.fn(),
        replaceState: vi.fn(),
      },
      location: {
        assign,
        hash: "",
        origin: "https://workbench.example.test",
        pathname: "/mobile/inbox/inbox-one/page",
        reload,
        search: "",
      },
      scrollTo,
      scrollY: 12,
    };
    const fetch = vi.fn(async (_path: string, init: RequestInit) => {
      if (init.method === "POST") return Response.json({ result: { state: "confirmed" } });
      return new Response(
        '<html><head><title>处理收集项 · Pi</title></head>' +
          '<body data-page="inbox"><main><h1>事务已确认</h1></main></body></html>',
        { headers: { "content-type": "text/html" } },
      );
    });

    new Script(MOBILE_APP_SCRIPT).runInNewContext({
      document,
      fetch,
      Headers,
      Response,
      window,
    });

    expect(confirmClick).toBeDefined();
    confirmClick?.();
    await vi.waitFor(() => expect(replaceMain).toHaveBeenCalledOnce());
    expect(fetch).toHaveBeenNthCalledWith(
      1,
      "/mobile/inbox/inbox-one/confirm",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ commitment_id: "commitment-one", expected_revision: 4 }),
      }),
    );
    expect(fetch).toHaveBeenNthCalledWith(2, "/mobile/inbox/inbox-one/page", {
      credentials: "same-origin",
      redirect: "error",
    });
    expect(status.textContent).toBe("事务已确认。");
    expect(confirm.ariaBusy).toBeNull();
    expect(assign).not.toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();
  });
});
