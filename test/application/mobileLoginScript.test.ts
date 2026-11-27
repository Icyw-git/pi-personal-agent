import { Script } from "node:vm";
import { describe, expect, it, vi } from "vitest";
import { MOBILE_APP_SCRIPT } from "../../src/application/mobileAppScript.js";

function loginScriptHarness(options: {
  readonly response: Response;
  readonly returnPath?: string;
  readonly hash?: string;
}) {
  const classes = new Map<string, Set<string>>([
    ["pi-login-device-state", new Set(["is-checking"])],
    ["pi-login-workspace-state", new Set()],
  ]);
  const values = new Map<string, string>([
    ["pi-login-device-state", "正在检查"],
    ["pi-login-workspace-state", "等待授权"],
    ["pi-login-help", "正在识别这台已授权的手机。"],
  ]);
  const attributes = new Map<string, string>();
  const button = {
    disabled: true,
    isConnected: true,
    textContent: "正在进入…",
    addEventListener: vi.fn(),
    getAttribute: (name: string) => attributes.get(name) ?? null,
    removeAttribute: vi.fn(() => {
      button.disabled = false;
    }),
    setAttribute: vi.fn((name: string, value: string) => {
      attributes.set(name, value);
    }),
  };
  const element = (id: string) => {
    const rowClasses = classes.get(id);
    return {
      className: id === "pi-login-help" ? "meta" : "",
      disabled: id === "pi-tailscale-login" ? button.disabled : undefined,
      parentElement: rowClasses === undefined ? null : {
        classList: {
          add: (name: string) => rowClasses.add(name),
          remove: (...names: string[]) => {
            for (const name of names) rowClasses.delete(name);
          },
        },
      },
      textContent: values.get(id) ?? "",
    };
  };
  const document = {
    body: { getAttribute: () => "login" },
    addEventListener: vi.fn(),
    getElementById: (id: string) => {
      if (id === "pi-tailscale-login") return button;
      if (id === "pi-login-device-state" || id === "pi-login-workspace-state" || id === "pi-login-help") {
        return element(id);
      }
      return null;
    },
    querySelector: (selector: string) => {
      const name = selector.match(/^meta\[name="([^"]+)"\]$/u)?.[1];
      if (name === "pi-tailscale-login") return { getAttribute: () => "auto" };
      if (name === "pi-tailscale-return" && options.returnPath !== undefined) {
        return { getAttribute: () => options.returnPath };
      }
      return null;
    },
    querySelectorAll: () => [],
  };
  const replace = vi.fn();
  const assign = vi.fn();
  const fetch = vi.fn(async () => options.response);
  new Script(MOBILE_APP_SCRIPT).runInNewContext({
    document,
    fetch,
    Response,
    window: {
      addEventListener: vi.fn(),
      location: {
        assign,
        hash: options.hash ?? "",
        pathname: options.returnPath ?? "/mobile/login",
        replace,
      },
    },
  });
  return { assign, button, classes, fetch, replace, values };
}

describe("手机私网自动登录", () => {
  it("设备未获准时恢复按钮，并明确停在电脑配对步骤", async () => {
    const harness = loginScriptHarness({
      response: Response.json({ error: { code: "device_unpaired" } }, { status: 403 }),
    });

    await vi.waitFor(() => expect(harness.button.disabled).toBe(false));

    expect(harness.fetch).toHaveBeenCalledExactlyOnceWith("/mobile/tailscale/session", expect.objectContaining({
      method: "POST",
    }));
    expect(harness.button.textContent).toBe("重新识别这台手机");
    expect(harness.button.removeAttribute).toHaveBeenCalledWith("data-running");
    expect(harness.classes.get("pi-login-device-state")).toEqual(new Set(["is-blocked"]));
    expect(harness.classes.get("pi-login-workspace-state")).toEqual(new Set(["is-blocked"]));
  });

  it("核验成功后返回原请求并保留可恢复标记", async () => {
    const returnPath = "/mobile/agent/request_synthetic/page";
    const harness = loginScriptHarness({
      response: Response.json({ csrf_token: "synthetic-csrf" }),
      returnPath,
      hash: "#request-check=synthetic",
    });

    await vi.waitFor(() => expect(harness.replace).toHaveBeenCalledOnce());

    expect(harness.replace).toHaveBeenCalledWith(`${returnPath}#request-check=synthetic`);
    expect(harness.assign).not.toHaveBeenCalled();
    expect(harness.button.disabled).toBe(true);
  });
});
