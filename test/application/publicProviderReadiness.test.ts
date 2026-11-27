/**
 * NEXT-12：public provider 声明就绪服务。
 *
 * 只使用临时私有库与合成声明；不读取 auth/models 文件、不访问保险库或
 * 网络。结果与日志只含 profile 标识、状态、工具类别与 blocker。
 */

import { afterEach, describe, expect, it } from "vitest";
import { PublicProviderReadinessService } from "../../src/application/publicProviderReadiness.js";
import { AppError } from "../../src/contracts/errors.js";
import {
  createHarness,
  TEST_ACTOR,
  type Harness,
} from "../support/harness.js";

const AUTH_CANARY = "C:/CANARY-PROVIDER-AUTH/auth.json";
const MODELS_CANARY = "C:/CANARY-PROVIDER-MODELS/models.json";
const WORKSPACE_CANARY = "C:/CANARY-PROVIDER-WORKSPACE";

function declaration(
  profile_id: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    profile_id,
    provider: "synthetic-public",
    model_id: "synthetic-model",
    auth_path: AUTH_CANARY,
    models_path: MODELS_CANARY,
    tool_profile: "workspace-write",
    workspace_root: WORKSPACE_CANARY,
    ...overrides,
  };
}

function codeOf(action: () => unknown): string {
  try {
    action();
    return "unexpected_success";
  } catch (error) {
    return error instanceof AppError ? error.code : "internal_error";
  }
}

const harnesses: Harness[] = [];

function harness(): Harness {
  const created = createHarness();
  harnesses.push(created);
  return created;
}

afterEach(() => {
  while (harnesses.length > 0) {
    harnesses.pop()?.cleanup();
  }
});

describe("public provider 就绪服务", () => {
  it("拒绝重复 profile，并要求已验证本机 actor", () => {
    const h = harness();
    expect(
      codeOf(
        () =>
          new PublicProviderReadinessService(h.deps, [
            declaration("same-profile"),
            declaration("same-profile"),
          ]),
      ),
    ).toBe("invalid_request");

    const service = new PublicProviderReadinessService(h.deps, [
      declaration("public-ok"),
    ]);
    expect(codeOf(() => service.inspect({}))).toBe("forbidden");
  });

  it("按 profile 排序并汇总 ready/blocked，不泄露路径", () => {
    const h = harness();
    const service = new PublicProviderReadinessService(h.deps, [
      declaration("public-ready"),
      declaration("public-relative", {
        auth_path: "relative/auth.json",
        tool_profile: "chat-only",
        workspace_root: undefined,
      }),
      declaration("public-no-workspace", {
        tool_profile: "read-only",
        workspace_root: undefined,
      }),
      declaration("public-chat-workspace", {
        tool_profile: "chat-only",
      }),
    ]);

    const view = service.inspect(TEST_ACTOR);
    expect(view.declared).toBe(4);
    expect(view.ready).toBe(1);
    expect(view.blocked).toBe(3);
    expect(view.config_read).toBe("none");
    expect(view.credential_access).toBe("none");
    expect(view.real_execution).toBe("not_run");
    expect(view.profiles.map((profile) => profile.profile_id)).toEqual([
      "public-chat-workspace",
      "public-no-workspace",
      "public-ready",
      "public-relative",
    ]);
    expect(
      view.profiles.find((profile) => profile.profile_id === "public-ready"),
    ).toMatchObject({
      status: "ready",
      tool_profile: "workspace-write",
      tools: ["read", "search", "write"],
      private_tools: "none",
    });

    const serialized = JSON.stringify(view);
    expect(serialized).not.toContain(AUTH_CANARY);
    expect(serialized).not.toContain(MODELS_CANARY);
    expect(serialized).not.toContain(WORKSPACE_CANARY);
    expect(h.logLines.join("\n")).not.toContain(AUTH_CANARY);
    expect(h.logLines.join("\n")).not.toContain(WORKSPACE_CANARY);
  });

  it("空声明可用且不虚构 profile", () => {
    const h = harness();
    const service = new PublicProviderReadinessService(h.deps, []);
    const view = service.inspect(TEST_ACTOR);
    expect(view.declared).toBe(0);
    expect(view.ready).toBe(0);
    expect(view.blocked).toBe(0);
    expect(view.profiles).toEqual([]);
  });
});
