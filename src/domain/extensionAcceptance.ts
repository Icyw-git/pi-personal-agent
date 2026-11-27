/**
 * LATER-04：B 级扩展验收与就绪门的纯规则。
 *
 * 只比较声明与摘要：不构建、不运行、不启动进程、不探测网络、不读凭据。
 * C 级一律转宿主审查；A 级不走本验收；B 级必须七类边界齐全且全部
 * `verified`，权限逐项显式通过，private 出口固定为 `none`。
 */

import {
  EXTENSION_ACCEPTANCE_AREAS,
  type ExtensionAcceptance,
  type ExtensionAcceptanceArea,
  type ExtensionAcceptanceBlocker,
  type ExtensionAcceptanceRejectionReason,
  type ExtensionAcceptanceRegistration,
  type ExtensionAcceptanceTarget,
  type ExtensionAcceptanceView,
} from "../contracts/extensionAcceptance.js";

export type ExtensionAcceptanceValidation =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: ExtensionAcceptanceRejectionReason };

function rejected(
  reason: ExtensionAcceptanceRejectionReason,
): ExtensionAcceptanceValidation {
  return { ok: false, reason };
}

/**
 * 校验一份 B 级验收记录。
 *
 * 固定顺序：槽位 → 等级 → 工件 → 重复边界 → 缺项 → 等级不足 → 重复权限 →
 * 权限未通过。任何一项不满足都失败关闭。
 */
export function validateExtensionAcceptance(
  target: ExtensionAcceptanceTarget,
  acceptance: ExtensionAcceptance,
): ExtensionAcceptanceValidation {
  if (
    acceptance.slot_id !== target.slot_id ||
    acceptance.level !== target.level
  ) {
    return rejected("slot_mismatch");
  }
  if (acceptance.level === "C") {
    return rejected("level_requires_host_review");
  }
  if (acceptance.level !== "B") {
    return rejected("level_not_applicable");
  }
  if (
    acceptance.artifact_id !== target.artifact_id ||
    acceptance.artifact_digest !== target.artifact_digest
  ) {
    return rejected("artifact_mismatch");
  }
  const seen = new Set<ExtensionAcceptanceArea>();
  for (const area of acceptance.areas) {
    if (seen.has(area.area)) {
      return rejected("duplicate_area");
    }
    seen.add(area.area);
  }
  for (const area of EXTENSION_ACCEPTANCE_AREAS) {
    if (!seen.has(area)) {
      return rejected("area_missing");
    }
  }
  for (const area of acceptance.areas) {
    if (area.level !== "verified") {
      return rejected("level_insufficient");
    }
  }
  const capabilities = new Set<string>();
  for (const permission of acceptance.permissions) {
    if (capabilities.has(permission.capability)) {
      return rejected("duplicate_permission");
    }
    capabilities.add(permission.capability);
  }
  for (const permission of acceptance.permissions) {
    if (permission.accepted !== true) {
      return rejected("permission_not_accepted");
    }
  }
  return { ok: true };
}

/** 验收登记结果；只到“可进入本机启用审查”，不启用、不激活。 */
export function acceptExtension(
  target: ExtensionAcceptanceTarget,
  acceptance: ExtensionAcceptance,
): ExtensionAcceptanceRegistration {
  const validation = validateExtensionAcceptance(target, acceptance);
  if (!validation.ok) {
    return Object.freeze({
      outcome: "rejected" as const,
      acceptance_id: acceptance.acceptance_id,
      slot_id: acceptance.slot_id,
      reason: validation.reason,
    });
  }
  return Object.freeze({
    outcome: "accepted" as const,
    acceptance_id: acceptance.acceptance_id,
    slot_id: acceptance.slot_id,
    level: "B" as const,
    artifact_id: acceptance.artifact_id,
    artifact_digest: acceptance.artifact_digest,
    verified_areas: acceptance.areas.length,
    accepted_permissions: acceptance.permissions.length,
    private_egress: "none" as const,
    approval_surface: "local_only" as const,
    grants: "none" as const,
    execution: "not_run" as const,
    synthetic: true as const,
  });
}

/** 只读就绪视图；`ready` 只表示可进入本机启用审查。 */
export function describeExtensionAcceptance(
  target: ExtensionAcceptanceTarget,
  acceptance: ExtensionAcceptance | undefined,
): ExtensionAcceptanceView {
  const base = {
    slot_id: target.slot_id,
    level: target.level,
    artifact_id: target.artifact_id,
    private_egress: "none" as const,
    approval_surface: "local_only" as const,
    grants: "none" as const,
  };
  if (target.level === "C") {
    return Object.freeze({
      ...base,
      recorded: false,
      accepted_areas: Object.freeze([]),
      pending_areas: Object.freeze([...EXTENSION_ACCEPTANCE_AREAS]),
      permissions: Object.freeze([]),
      ready: false,
      blockers: Object.freeze([
        "level_requires_host_review" as const,
      ]),
    });
  }
  if (target.level !== "B" || acceptance === undefined) {
    return Object.freeze({
      ...base,
      recorded: false,
      accepted_areas: Object.freeze([]),
      pending_areas: Object.freeze([...EXTENSION_ACCEPTANCE_AREAS]),
      permissions: Object.freeze([]),
      ready: false,
      blockers: Object.freeze(["not_recorded" as const]),
    });
  }
  const verified = new Set<ExtensionAcceptanceArea>();
  const declared = new Set<ExtensionAcceptanceArea>();
  for (const area of acceptance.areas) {
    declared.add(area.area);
    if (area.level === "verified") {
      verified.add(area.area);
    }
  }
  const acceptedAreas = EXTENSION_ACCEPTANCE_AREAS.filter((area) =>
    verified.has(area),
  );
  const pendingAreas = EXTENSION_ACCEPTANCE_AREAS.filter(
    (area) => !verified.has(area),
  );
  // 两类待办要分开：完全没声明是 `area_missing`，声明了但只有 `declared`
  // 等级是 `level_insufficient`。混报会让读者不知道该补证据还是补声明。
  const blockers: ExtensionAcceptanceBlocker[] = [];
  if (pendingAreas.some((area) => !declared.has(area))) {
    blockers.push("area_missing");
  }
  if (pendingAreas.some((area) => declared.has(area))) {
    blockers.push("level_insufficient");
  }
  if (acceptance.permissions.some((permission) => !permission.accepted)) {
    blockers.push("permission_pending");
  }
  return Object.freeze({
    ...base,
    recorded: true,
    accepted_areas: Object.freeze(acceptedAreas),
    pending_areas: Object.freeze(pendingAreas),
    permissions: Object.freeze(
      acceptance.permissions.map((permission) =>
        Object.freeze({
          capability: permission.capability,
          accepted: permission.accepted,
        }),
      ),
    ),
    ready: blockers.length === 0,
    blockers: Object.freeze(blockers),
  });
}
