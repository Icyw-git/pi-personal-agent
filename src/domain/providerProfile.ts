/**
 * NEXT-12：public provider 工具 profile 的纯策略与就绪评估。
 *
 * 只检查声明本身的形状与固定策略，不读取 auth/models 文件、不探测工作区、
 * 不调用 provider、不访问网络。路径只参与“是否绝对”的判断，不进入结果。
 */

import type {
  PublicProviderBlocker,
  PublicProviderDeclaration,
  PublicProviderProfileReadiness,
  PublicToolCapability,
  PublicToolProfile,
} from "../contracts/providerProfile.js";

export interface PublicToolProfilePolicy {
  readonly workspace: "required" | "forbidden";
  readonly tools: readonly PublicToolCapability[];
}

export const PUBLIC_TOOL_PROFILE_POLICIES: Readonly<
  Record<PublicToolProfile, PublicToolProfilePolicy>
> = Object.freeze({
  "chat-only": Object.freeze({
    workspace: "forbidden" as const,
    tools: Object.freeze([] as const),
  }),
  "read-only": Object.freeze({
    workspace: "required" as const,
    tools: Object.freeze(["read", "search"] as const),
  }),
  "workspace-write": Object.freeze({
    workspace: "required" as const,
    tools: Object.freeze(["read", "search", "write"] as const),
  }),
});

/**
 * 显式配置路径必须是绝对路径；只做语法判断，不访问文件系统。
 *
 * 接受 Windows 盘符、UNC 与 POSIX 形式；控制字符或空白边界由上层 schema
 * 处理，这里只拒绝相对路径与空串。
 */
export function isAbsoluteConfigPath(value: string): boolean {
  if (value.length === 0 || value.length > 4096) {
    return false;
  }
  return (
    /^[A-Za-z]:[\\/]/u.test(value) ||
    value.startsWith("\\\\") ||
    value.startsWith("/")
  );
}

export function evaluatePublicProviderProfile(
  declaration: PublicProviderDeclaration,
): PublicProviderProfileReadiness {
  const policy = PUBLIC_TOOL_PROFILE_POLICIES[declaration.tool_profile];
  const blockers: PublicProviderBlocker[] = [];

  if (!isAbsoluteConfigPath(declaration.auth_path)) {
    blockers.push("auth_path_not_absolute");
  }
  if (declaration.models_path !== null &&
      !isAbsoluteConfigPath(declaration.models_path)) {
    blockers.push("models_path_not_absolute");
  }
  if (policy.workspace === "required" && declaration.workspace_root === undefined) {
    blockers.push("workspace_required");
  }
  if (policy.workspace === "forbidden" && declaration.workspace_root !== undefined) {
    blockers.push("workspace_not_allowed");
  }
  if (
    declaration.workspace_root !== undefined &&
    !isAbsoluteConfigPath(declaration.workspace_root)
  ) {
    blockers.push("workspace_not_absolute");
  }

  return Object.freeze({
    profile_id: declaration.profile_id,
    provider: declaration.provider,
    model_id: declaration.model_id,
    tool_profile: declaration.tool_profile,
    status: blockers.length === 0 ? ("ready" as const) : ("blocked" as const),
    blockers: Object.freeze(blockers),
    tools: policy.tools,
    workspace_scoped: policy.workspace !== "forbidden",
    private_tools: "none" as const,
    config_read: "none" as const,
    credential_access: "none" as const,
    real_execution: "not_run" as const,
  });
}
