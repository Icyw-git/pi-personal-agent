import { Script } from "node:vm";
import { describe, expect, it, vi } from "vitest";
import { MOBILE_APP_SCRIPT } from "../../src/application/mobileAppScript.js";

describe("mobile long text preview", () => {
  it.each([
    { label: "utf-8", encoding: "utf8", tail: "ZZZZ" },
    { label: "utf-16le", encoding: "utf16le", tail: "中文" },
  ] as const)("loads the next $label range without duplicating in-flight reads", async ({ label, encoding, tail }) => {
    const attributes = new Map<string, string>([
      ["data-preview-href", "/mobile/agent/request_log/output/1"],
      ["data-preview-offset", "8"],
      ["data-preview-total", "16"],
      ["data-preview-chunk-bytes", "4"],
      ["data-preview-encoding", label],
    ]);
    const appended: string[] = [];
    const container = {
      hidden: false,
      getAttribute: (name: string) => attributes.get(name) ?? null,
      setAttribute: (name: string, value: string) => attributes.set(name, value),
    };
    const preview = {
      appendChild: (node: { readonly text: string }) => appended.push(node.text),
    };
    let click: (() => void) | undefined;
    const button = {
      hidden: false,
      disabled: false,
      addEventListener: (event: string, listener: () => void) => {
        if (event === "click") click = listener;
      },
    };
    const progress = { textContent: "", className: "" };
    let observe: ((entries: readonly { readonly isIntersecting: boolean }[]) => void) | undefined;

    class FakeIntersectionObserver {
      constructor(callback: typeof observe) {
        observe = callback;
      }

      observe() {
        return undefined;
      }
    }

    let resolveFirst: ((response: FakeResponse) => void) | undefined;
    const fetch = vi
      .fn()
      .mockImplementationOnce(
        () => new Promise<FakeResponse>((resolve) => {
          resolveFirst = resolve;
        }),
      )
      .mockResolvedValueOnce(
        new FakeResponse(12, 15, 16, Buffer.from(tail, encoding)),
      );

    new Script(MOBILE_APP_SCRIPT).runInNewContext({
      Buffer,
      TextDecoder,
      document: {
        body: { getAttribute: () => "agent" },
        querySelector: () => null,
        querySelectorAll: () => [],
        createTextNode: (text: string) => ({ text }),
        getElementById: (id: string) => {
          switch (id) {
            case "pi-text-continuation":
              return container;
            case "pi-text-preview":
              return preview;
            case "pi-text-more":
              return button;
            case "pi-text-progress":
              return progress;
            default:
              return null;
          }
        },
      },
      fetch,
      window: {
        IntersectionObserver: FakeIntersectionObserver,
        location: { pathname: "/mobile/agent/request_log/output/1/preview" },
        addEventListener: () => undefined,
      },
    });

    expect(fetch).not.toHaveBeenCalled();
    observe?.([{ isIntersecting: true }]);
    expect(fetch).toHaveBeenCalledOnce();
    observe?.([{ isIntersecting: true }]);
    expect(fetch).toHaveBeenCalledOnce();
    expect(resolveFirst).toBeTypeOf("function");
    resolveFirst?.(
      new FakeResponse(8, 11, 16, Buffer.from("🙂", encoding)),
    );
    await vi.waitFor(() => expect(appended.join("")).toBe("🙂"));
    expect(attributes.get("data-preview-offset")).toBe("12");
    expect(button.disabled).toBe(false);

    observe?.([{ isIntersecting: true }]);
    await vi.waitFor(() => expect(button.hidden).toBe(true));
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch).toHaveBeenNthCalledWith(1, "/mobile/agent/request_log/output/1", {
      method: "GET",
      credentials: "same-origin",
      cache: "no-store",
      headers: { range: "bytes=8-11" },
    });
    expect(fetch).toHaveBeenNthCalledWith(2, "/mobile/agent/request_log/output/1", {
      method: "GET",
      credentials: "same-origin",
      cache: "no-store",
      headers: { range: "bytes=12-15" },
    });
    expect(appended.join("")).toBe(`🙂${tail}`);
    expect(progress.textContent).toBe("已显示完整文件。");

    observe?.([{ isIntersecting: true }]);
    click?.();
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("replaces a large Markdown preview with the next safely rendered cumulative window", async () => {
    const attributes = new Map<string, string>([
      ["data-preview-href", "/mobile/agent/request_md/output/1/preview"],
      ["data-preview-offset", "65536"],
      ["data-preview-total", "131072"],
      ["data-preview-chunk-bytes", "65536"],
    ]);
    const container = {
      hidden: false,
      getAttribute: (name: string) => attributes.get(name) ?? null,
      setAttribute: (name: string, value: string) => attributes.set(name, value),
    };
    const preview = { innerHTML: "<h1>开头</h1>" };
    const button = {
      hidden: false,
      disabled: false,
      addEventListener: (_event: string, _listener: () => void) => undefined,
    };
    const progress = { textContent: "", className: "" };
    let observe: ((entries: readonly { readonly isIntersecting: boolean }[]) => void) | undefined;

    class FakeIntersectionObserver {
      constructor(callback: typeof observe) {
        observe = callback;
      }

      observe() {
        return undefined;
      }
    }

    let resolveResponse: ((response: FakeResponse) => void) | undefined;
    const fetch = vi.fn().mockImplementationOnce(
      () => new Promise<FakeResponse>((resolve) => {
        resolveResponse = resolve;
      }),
    );
    new Script(MOBILE_APP_SCRIPT).runInNewContext({
      Buffer,
      TextDecoder,
      document: {
        body: { getAttribute: () => "agent" },
        querySelector: () => null,
        querySelectorAll: () => [],
        getElementById: (id: string) => {
          switch (id) {
            case "pi-markdown-continuation":
              return container;
            case "pi-markdown-preview":
              return preview;
            case "pi-markdown-more":
              return button;
            case "pi-markdown-progress":
              return progress;
            default:
              return null;
          }
        },
      },
      fetch,
      window: {
        IntersectionObserver: FakeIntersectionObserver,
        location: { pathname: "/mobile/agent/request_md/output/1/preview" },
        addEventListener: () => undefined,
      },
    });

    expect(fetch).not.toHaveBeenCalled();
    observe?.([{ isIntersecting: true }]);
    observe?.([{ isIntersecting: true }]);
    expect(fetch).toHaveBeenCalledOnce();
    resolveResponse?.(
      new FakeResponse(0, 0, 0, Buffer.alloc(0), {
        html: "<h1>开头</h1><h2>第二段</h2>",
        offset: 131072,
        total_bytes: 131072,
      }),
    );
    await vi.waitFor(() => {
      expect(preview.innerHTML).toBe("<h1>开头</h1><h2>第二段</h2>");
    });
    expect(fetch).toHaveBeenCalledWith(
      "/mobile/agent/request_md/output/1/preview?offset=65536",
      {
        method: "GET",
        credentials: "same-origin",
        headers: {},
      },
    );
    expect(button.hidden).toBe(true);
    expect(progress.textContent).toBe("已显示完整文件。");
    expect(attributes.get("data-preview-offset")).toBe("131072");
  });
});

class FakeResponse {
  readonly status = 206;
  readonly ok = true;
  readonly headers = {
    get: (name: string) =>
      name === "content-range" ? `bytes ${this.start}-${this.end}/${this.total}` : null,
  };

  constructor(
    private readonly start: number,
    private readonly end: number,
    private readonly total: number,
    private readonly bytes: Buffer,
    private readonly payload: unknown = null,
  ) {}

  async arrayBuffer(): Promise<ArrayBuffer> {
    return this.bytes.buffer.slice(
      this.bytes.byteOffset,
      this.bytes.byteOffset + this.bytes.byteLength,
    ) as ArrayBuffer;
  }

  async json(): Promise<unknown> {
    return this.payload;
  }
}
