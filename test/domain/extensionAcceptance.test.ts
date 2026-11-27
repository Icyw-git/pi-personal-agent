/**
 * LATER-04：B 级扩展验收纯规则。
 *
 * 只比较声明与摘要；不构建、不运行、不启动进程、不探测网络、不读凭据。
 */

import { describe, expect, it } from "vitest";
import {
  acceptExtension,
  describeExtensionAcceptance,
  validateExtensionAcceptance,
} from "../../src/domain/extensionAcceptance.js";
import {
  EXTENSION_ACCEPTANCE_AREAS,
  type ExtensionAcceptance,
  type ExtensionAcceptanceTarget,
} from "../../src/contracts/extensionAcceptance.js";

const DIGEST = "a".repeat(64);
const NEXT_DIGEST = "b".repeat(64);

function target(
  overrides: Partial<ExtensionAcceptanceTarget> = {},
): ExtensionAcceptanceTarget {
  return {
    slot_id: "code.notice",
    level: "B",
    artifact_id: "notice.plugin",
    artifact_digest: DIGEST,
    ...overrides,
  };
}

function acceptance(
  overrides: Partial<ExtensionAcceptance> = {},
): ExtensionAcceptance {
  return {
    acceptance_id: "acceptance-one",
    slot_id: "code.notice",
    level: "B",
    artifact_id: "notice.plugin",
    artifact_digest: DIGEST,
    private_egress: "none",
    areas: EXTENSION_ACCEPTANCE_AREAS.map((area) => ({
      area,
      level: "verified" as const,
      evidence_digest: "c".repeat(64),
    })),
    permissions: [
      { capability: "notice.map", accepted: true, evidence_digest: "d".repeat(64) },
    ],
    recorded_at: "2026-11-17T00:00:00.000Z",
    synthetic: true,
    ...overrides,
  };
}

function reasonOf(
  result: ReturnType<typeof validateExtensionAcceptance>,
): string {
  return result.ok ? "ok" : result.reason;
}

describe("B 级扩展验收纯规则", () => {
  it("七类边界全部 verified 且权限逐项通过时接受", () => {
    const result = acceptExtension(target(), acceptance());
    expect(result).toMatchObject({
      outcome: "accepted",
      level: "B",
      verified_areas: EXTENSION_ACCEPTANCE_AREAS.length,
      accepted_permissions: 1,
      private_egress: "none",
      approval_surface: "local_only",
      grants: "none",
      execution: "not_run",
    });
  });

  it("C 级转宿主审查，A 级不走本验收", () => {
    expect(
      reasonOf(validateExtensionAcceptance(target({ level: "C" }), acceptance({ level: "C" }))),
    ).toBe("level_requires_host_review");
    expect(
      reasonOf(validateExtensionAcceptance(target({ level: "A" }), acceptance({ level: "A" }))),
    ).toBe("level_not_applicable");
  });

  it("槽位与工件必须一致", () => {
    expect(
      reasonOf(validateExtensionAcceptance(target(), acceptance({ slot_id: "other.slot" }))),
    ).toBe("slot_mismatch");
    expect(
      reasonOf(
        validateExtensionAcceptance(target(), acceptance({ artifact_digest: NEXT_DIGEST })),
      ),
    ).toBe("artifact_mismatch");
  });

  it("重复边界、缺项与等级不足都拒绝", () => {
    const duplicated = acceptance();
    duplicated.areas = [...duplicated.areas, duplicated.areas[0]!];
    expect(reasonOf(validateExtensionAcceptance(target(), duplicated))).toBe(
      "duplicate_area",
    );
    expect(
      reasonOf(
        validateExtensionAcceptance(
          target(),
          acceptance({ areas: acceptance().areas.slice(0, 3) }),
        ),
      ),
    ).toBe("area_missing");
    const declaredOnly = acceptance();
    declaredOnly.areas = declaredOnly.areas.map((area) =>
      area.area === "network" ? { ...area, level: "declared" as const } : area,
    );
    expect(reasonOf(validateExtensionAcceptance(target(), declaredOnly))).toBe(
      "level_insufficient",
    );
  });

  it("重复权限或权限未通过都拒绝", () => {
    expect(
      reasonOf(
        validateExtensionAcceptance(
          target(),
          acceptance({
            permissions: [
              { capability: "notice.map", accepted: true, evidence_digest: "d".repeat(64) },
              { capability: "notice.map", accepted: true, evidence_digest: "d".repeat(64) },
            ],
          }),
        ),
      ),
    ).toBe("duplicate_permission");
    expect(
      reasonOf(
        validateExtensionAcceptance(
          target(),
          acceptance({
            permissions: [
              { capability: "notice.map", accepted: false, evidence_digest: "d".repeat(64) },
            ],
          }),
        ),
      ),
    ).toBe("permission_not_accepted");
  });
});

describe("B 级验收只读视图", () => {
  it("未记录时标 not_recorded，C 级标宿主审查", () => {
    expect(describeExtensionAcceptance(target(), undefined)).toMatchObject({
      recorded: false,
      ready: false,
      blockers: ["not_recorded"],
      grants: "none",
    });
    expect(
      describeExtensionAcceptance(target({ level: "C" }), undefined),
    ).toMatchObject({
      ready: false,
      blockers: ["level_requires_host_review"],
      approval_surface: "local_only",
    });
  });

  it("全部通过时 ready 仍只表示可进入本机启用审查", () => {
    const view = describeExtensionAcceptance(target(), acceptance());
    expect(view).toMatchObject({
      recorded: true,
      ready: true,
      blockers: [],
      approval_surface: "local_only",
      grants: "none",
      private_egress: "none",
    });
    expect(view.pending_areas).toEqual([]);
    expect(view.accepted_areas).toHaveLength(EXTENSION_ACCEPTANCE_AREAS.length);
  });

  it("缺项与等级不足分开报告", () => {
    // 只声明前四类，其余完全缺失：只报 area_missing。
    const missing = describeExtensionAcceptance(
      target(),
      acceptance({ areas: acceptance().areas.slice(0, 4) }),
    );
    expect(missing.blockers).toEqual(["area_missing"]);

    // 七类都声明但其中一类只有 declared：只报 level_insufficient。
    const declaredOnly = describeExtensionAcceptance(
      target(),
      acceptance({
        areas: acceptance().areas.map((area) =>
          area.area === "network" ? { ...area, level: "declared" as const } : area,
        ),
      }),
    );
    expect(declaredOnly.blockers).toEqual(["level_insufficient"]);
    expect(declaredOnly.pending_areas).toEqual(["network"]);

    // 两者都有：按 area_missing → level_insufficient 顺序。
    const both = describeExtensionAcceptance(
      target(),
      acceptance({
        areas: [
          { area: "filesystem", level: "declared", evidence_digest: "d".repeat(64) },
        ],
      }),
    );
    expect(both.blockers).toEqual(["area_missing", "level_insufficient"]);
  });

  it("权限待定时给出 permission_pending 且不就绪", () => {
    const view = describeExtensionAcceptance(
      target(),
      acceptance({
        permissions: [
          { capability: "notice.map", accepted: false, evidence_digest: "d".repeat(64) },
        ],
      }),
    );
    expect(view.ready).toBe(false);
    expect(view.blockers).toContain("permission_pending");
  });
});
