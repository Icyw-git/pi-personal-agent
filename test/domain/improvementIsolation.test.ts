/**
 * LATER-02：隔离边界证据纯规则。
 *
 * 只比较声明与摘要；不执行测试、不启动进程、不探测网络。
 */

import { describe, expect, it } from "vitest";
import type { ImprovementCandidate } from "../../src/contracts/improvement.js";
import type {
  ImprovementBoundaryArea,
  ImprovementIsolationEvidence,
} from "../../src/contracts/improvementIsolation.js";
import { candidateArtifactDigest } from "../../src/domain/improvementEvaluation.js";
import { evaluateImprovementIsolation } from "../../src/domain/improvementIsolation.js";

const BASELINE = "a".repeat(64);
const FILE_PATH = "src/adapters/fake/fakeCourseNoticeMapper.ts";

function candidate(): ImprovementCandidate {
  return {
    candidate_id: "candidate-one",
    request_id: "synthetic-request",
    revision: 1,
    base_digest: BASELINE,
    status: "candidate",
    files: [
      { path: FILE_PATH, byte_length: 120, digest_sha256: "b".repeat(64) },
    ],
    diff: `--- a/${FILE_PATH}\n+++ b/${FILE_PATH}\n+export const field = 1;\n`,
    permission_delta: { added: [], removed: [] },
    new_dependencies: [],
    synthetic: true,
  };
}

const DENIALS: Readonly<Record<ImprovementBoundaryArea, readonly string[]>> = {
  filesystem: ["read"],
  network: ["connect"],
  credentials: ["read"],
  process: ["spawn"],
};

function area(
  name: ImprovementBoundaryArea,
  overrides: Partial<{
    level: "declared" | "measured" | "verified_isolated";
    denials: readonly {
      surface: "read" | "write" | "connect" | "spawn";
      allowed: boolean;
      evidence_digest: string;
    }[];
  }> = {},
) {
  return {
    area: name,
    level: overrides.level ?? ("verified_isolated" as const),
    evidence_digest: "e".repeat(64),
    denials:
      overrides.denials ??
      DENIALS[name].map((surface) => ({
        surface: surface as "read" | "write" | "connect" | "spawn",
        allowed: false,
        evidence_digest: "f".repeat(64),
      })),
  };
}

function evidence(
  value: ImprovementCandidate,
  overrides: Partial<ImprovementIsolationEvidence> = {},
): ImprovementIsolationEvidence {
  return {
    evidence_id: "isolation-one",
    candidate_id: value.candidate_id,
    candidate_digest: candidateArtifactDigest(value),
    isolation_kind: "container",
    artifact_digest: candidateArtifactDigest(value),
    toolchain_digest: "c".repeat(64),
    fixture_digest: "d".repeat(64),
    measured_at: "2026-11-16T00:00:00.000Z",
    synthetic: true,
    areas: [
      area("filesystem"),
      area("network"),
      area("credentials"),
      area("process"),
    ],
    ...overrides,
  };
}

function reasonOf(
  value: ImprovementCandidate,
  evidenceValue: ImprovementIsolationEvidence,
): string {
  const result = evaluateImprovementIsolation(
    value,
    evidenceValue,
    "d".repeat(64),
    "c".repeat(64),
  );
  return result.ok ? "verified" : result.reason;
}

describe("隔离边界证据纯规则", () => {
  it("四类边界齐全且均 verified_isolated 时通过", () => {
    expect(reasonOf(candidate(), evidence(candidate()))).toBe("verified");
  });

  it("候选或工件摘要漂移拒绝", () => {
    const base = candidate();
    expect(
      reasonOf(base, evidence(base, { candidate_id: "other-candidate" })),
    ).toBe("candidate_mismatch");
    expect(
      reasonOf(base, evidence(base, { artifact_digest: "9".repeat(64) })),
    ).toBe("artifact_mismatch");
  });

  it("重复、缺失与等级不足按固定顺序拒绝", () => {
    const base = candidate();
    const duplicated = evidence(base);
    expect(
      reasonOf(
        base,
        evidence(base, {
          areas: [...duplicated.areas, duplicated.areas[0]!],
        }),
      ),
    ).toBe("duplicate_area");
    expect(
      reasonOf(base, evidence(base, { areas: duplicated.areas.slice(1) })),
    ).toBe("area_missing");
    expect(
      reasonOf(
        base,
        evidence(base, {
          areas: duplicated.areas.map((item, index) =>
            index === 0 ? area(item.area, { level: "measured" }) : item,
          ),
        }),
      ),
    ).toBe("level_insufficient");
  });

  it("网络与凭据缺少实际拒绝项时拒绝", () => {
    const base = candidate();
    const areas = evidence(base).areas;
    expect(
      reasonOf(
        base,
        evidence(base, {
          areas: areas.map((item) =>
            item.area === "network"
              ? area("network", {
                  denials: [
                    { surface: "connect", allowed: true, evidence_digest: "f".repeat(64) },
                  ],
                })
              : item,
          ),
        }),
      ),
    ).toBe("denial_missing");
    expect(
      reasonOf(
        base,
        evidence(base, {
          areas: areas.map((item) =>
            item.area === "credentials"
              ? area("credentials", { denials: [] })
              : item,
          ),
        }),
      ),
    ).toBe("denial_missing");
  });

  it("载体名称不参与判定：worker 与 vm 名称不能替代边界证据", () => {
    const base = candidate();
    expect(
      reasonOf(
        base,
        evidence(base, {
          isolation_kind: "worker",
          areas: evidence(base).areas.map((item) =>
            item.area === "process"
              ? area("process", { level: "declared" })
              : item,
          ),
        }),
      ),
    ).toBe("level_insufficient");
    expect(
      reasonOf(base, evidence(base, { isolation_kind: "vm" })),
    ).toBe("verified");
  });
});

describe("隔离证据必须绑定固定工具链与 fixture", () => {
  it("工具链或 fixture 不一致、未声明时拒绝", () => {
    const subject = candidate();
    const record = evidence(subject);
    expect(
      evaluateImprovementIsolation(
        subject,
        record,
        "d".repeat(64),
        "9".repeat(64),
      ),
    ).toEqual({ ok: false, reason: "toolchain_mismatch" });
    expect(
      evaluateImprovementIsolation(subject, record, "9".repeat(64), "c".repeat(64)),
    ).toEqual({ ok: false, reason: "fixture_mismatch" });
    // 请求未声明工具链时同样失败关闭。
    expect(
      evaluateImprovementIsolation(subject, record, "d".repeat(64)),
    ).toEqual({ ok: false, reason: "toolchain_mismatch" });
    expect(evaluateImprovementIsolation(subject, record)).toEqual({
      ok: false,
      reason: "toolchain_mismatch",
    });
  });

  it("同一出口既允许又拒绝时视为冲突证据", () => {
    const subject = candidate();
    const record = evidence(subject);
    const conflicted = evidence(subject, {
      areas: record.areas.map((item) =>
        item.area === "network"
          ? area("network", {
              denials: [
                { surface: "connect", allowed: false, evidence_digest: "f".repeat(64) },
                { surface: "connect", allowed: true, evidence_digest: "f".repeat(64) },
              ],
            })
          : item,
      ),
    });
    expect(
      evaluateImprovementIsolation(subject, conflicted, "d".repeat(64), "c".repeat(64)),
    ).toEqual({ ok: false, reason: "denial_conflict" });
  });
});
