/**
 * NEXT-12：public provider 工具 profile 纯策略。
 *
 * 只验证声明的形状与固定策略；不读取 auth/models 文件、不探测工作区、
 * 不调用 provider，也不把路径写进结果。
 */

import { describe, expect, it } from "vitest";
import type { PublicProviderDeclaration } from "../../src/contracts/providerProfile.js";
import {
  PUBLIC_TOOL_PROFILE_POLICIES,
  evaluatePublicProviderProfile,
  isAbsoluteConfigPath,
} from "../../src/domain/providerProfile.js";

const AUTH_PATH = "C:/CANARY-PROVIDER-AUTH/auth.json";
const MODELS_PATH = "C:/CANARY-PROVIDER-MODELS/models.json";
const WORKSPACE = "C:/CANARY-PROVIDER-WORKSPACE";

function declaration(
  overrides: Partial<PublicProviderDeclaration> = {},
): PublicProviderDeclaration {
  return {
    profile_id: "public-dev",
    provider: "synthetic-public",
    model_id: "synthetic-model",
    auth_path: AUTH_PATH,
    models_path: MODELS_PATH,
    tool_profile: "workspace-write",
    workspace_root: WORKSPACE,
    ...overrides,
  };
}

function codes(profile: ReturnType<typeof evaluatePublicProviderProfile>) {
  return [...profile.blockers];
}

describe("public provider 工具 profile 策略", () => {
  it("chat-only 禁止工作区且不开放工具", () => {
    const policy = PUBLIC_TOOL_PROFILE_POLICIES["chat-only"];
    expect(policy.workspace).toBe("forbidden");
    expect(policy.tools).toEqual([]);

    const ready = evaluatePublicProviderProfile(
      declaration({
        tool_profile: "chat-only",
        workspace_root: undefined,
      }),
    );
    expect(ready.status).toBe("ready");
    expect(ready.tools).toEqual([]);
    expect(ready.workspace_scoped).toBe(false);
  });

  it("read-only 必须带工作区，只开放 read/search", () => {
    const policy = PUBLIC_TOOL_PROFILE_POLICIES["read-only"];
    expect(policy.tools).toEqual(["read", "search"]);

    const missing = evaluatePublicProviderProfile(
      declaration({ tool_profile: "read-only", workspace_root: undefined }),
    );
    expect(missing.status).toBe("blocked");
    expect(codes(missing)).toEqual(["workspace_required"]);

    const ready = evaluatePublicProviderProfile(
      declaration({ tool_profile: "read-only" }),
    );
    expect(ready.status).toBe("ready");
    expect(ready.tools).toEqual(["read", "search"]);
    expect(ready.workspace_scoped).toBe(true);
  });

  it("workspace-write 必须带工作区，开放 read/search/write", () => {
    const ready = evaluatePublicProviderProfile(declaration());
    expect(ready.status).toBe("ready");
    expect(ready.tools).toEqual(["read", "search", "write"]);
    expect(ready.workspace_scoped).toBe(true);
    expect(ready.private_tools).toBe("none");
    expect(ready.config_read).toBe("none");
    expect(ready.credential_access).toBe("none");
    expect(ready.real_execution).toBe("not_run");
  });

  it("chat-only 携带工作区按固定 blocker 拒绝", () => {
    const profile = evaluatePublicProviderProfile(
      declaration({ tool_profile: "chat-only" }),
    );
    expect(profile.status).toBe("blocked");
    expect(codes(profile)).toEqual(["workspace_not_allowed"]);
  });

  it("null 模型目录沿用 Pi 自带目录，不误报路径错误", () => {
    const profile = evaluatePublicProviderProfile(
      declaration({
        tool_profile: "chat-only",
        models_path: null,
        workspace_root: undefined,
      }),
    );
    expect(profile.status).toBe("ready");
    expect(codes(profile)).toEqual([]);
  });

  it("相对路径按固定顺序报告，不访问文件系统", () => {
    expect(isAbsoluteConfigPath("C:/x/y")).toBe(true);
    expect(isAbsoluteConfigPath("C:\\x\\y")).toBe(true);
    expect(isAbsoluteConfigPath("\\\\server\\share\\x")).toBe(true);
    expect(isAbsoluteConfigPath("/tmp/x")).toBe(true);
    expect(isAbsoluteConfigPath("x/y")).toBe(false);
    expect(isAbsoluteConfigPath("./x")).toBe(false);
    expect(isAbsoluteConfigPath("")).toBe(false);

    const profile = evaluatePublicProviderProfile(
      declaration({
        auth_path: "relative/auth.json",
        models_path: "relative/models.json",
        tool_profile: "read-only",
        workspace_root: "relative/workspace",
      }),
    );
    expect(profile.status).toBe("blocked");
    expect(codes(profile)).toEqual([
      "auth_path_not_absolute",
      "models_path_not_absolute",
      "workspace_not_absolute",
    ]);
  });

  it("结果不回显配置路径或工作区", () => {
    const serialized = JSON.stringify(
      evaluatePublicProviderProfile(declaration()),
    );
    expect(serialized).not.toContain(AUTH_PATH);
    expect(serialized).not.toContain(MODELS_PATH);
    expect(serialized).not.toContain(WORKSPACE);
  });
});
