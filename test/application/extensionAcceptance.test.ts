/**
 * LATER-04：B 级扩展验收台账与持久化。
 *
 * 只使用临时私有库与合成声明；不构建、不运行、不启动进程、不探测网络。
 */

import { afterEach, describe, expect, it } from "vitest";
import { ExtensionAcceptanceService } from "../../src/application/extensionAcceptanceService.js";
import { AppError } from "../../src/contracts/errors.js";
import {
  EXTENSION_ACCEPTANCE_AREAS,
} from "../../src/contracts/extensionAcceptance.js";
import {
  createHarness,
  type Harness,
} from "../support/harness.js";

const DIGEST = "a".repeat(64);
const NEXT_DIGEST = "b".repeat(64);

function targets(overrides: Record<string, unknown> = {}): unknown {
  return [
    {
      target: {
        slot_id: "code.notice",
        level: "B",
        artifact_id: "notice.plugin",
        artifact_digest: DIGEST,
        ...overrides,
      },
    },
    {
      target: {
        slot_id: "host.kernel",
        level: "C",
        artifact_id: "kernel.pack",
        artifact_digest: NEXT_DIGEST,
      },
    },
  ];
}

function acceptance(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    acceptance_id: "acceptance-one",
    slot_id: "code.notice",
    level: "B",
    artifact_id: "notice.plugin",
    artifact_digest: DIGEST,
    private_egress: "none",
    areas: EXTENSION_ACCEPTANCE_AREAS.map((area) => ({
      area,
      level: "verified",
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

function codeOf(action: () => unknown): string {
  try {
    action();
    return "unexpected_success";
  } catch (error) {
    return error instanceof AppError ? error.code : "internal_error";
  }
}

describe("B 级扩展验收台账", () => {
  let harness: Harness | undefined;

  afterEach(() => {
    harness?.cleanup();
    harness = undefined;
  });

  it("接受完整验收、更新就绪视图，并在重启后保留", () => {
    const h = createHarness();
    harness = h;
    const service = new ExtensionAcceptanceService(h.deps, targets());
    expect(service.list(h.actor).slots[0]).toMatchObject({
      recorded: false,
      ready: false,
      blockers: ["not_recorded"],
    });

    const result = service.record(h.actor, acceptance());
    expect(result).toMatchObject({
      outcome: "accepted",
      level: "B",
      verified_areas: EXTENSION_ACCEPTANCE_AREAS.length,
      private_egress: "none",
      approval_surface: "local_only",
      grants: "none",
      execution: "not_run",
    });

    const view = service.list(h.actor);
    expect(view.ready).toBe(1);
    expect(view.requires_host_review).toBe(1);
    expect(view.slots[0]).toMatchObject({
      recorded: true,
      ready: true,
      blockers: [],
    });

    h.reopen();
    const reloaded = new ExtensionAcceptanceService(h.deps, targets());
    expect(reloaded.list(h.actor).slots[0]).toMatchObject({
      recorded: true,
      ready: true,
    });
  });

  it("重启换版后只用当前工件的验收，登记新版后再次重启仍就绪", () => {
    const h = createHarness();
    harness = h;
    const slotId = "code.notice";
    const service = new ExtensionAcceptanceService(h.deps, targets());
    expect(service.record(h.actor, acceptance())).toMatchObject({ outcome: "accepted" });
    expect(service.isReadyForArtifact(slotId, DIGEST)).toBe(true);
    const before = h.deps.store.read((tx) => tx.listExtensionAcceptances());

    h.reopen();
    const nextArtifact = { artifact_id: "notice.plugin.v2", artifact_digest: NEXT_DIGEST };
    const nextTargets = targets(nextArtifact);
    const next = new ExtensionAcceptanceService(h.deps, nextTargets);
    expect(next.list(h.actor)).toMatchObject({ ready: 0, pending: 1 });
    expect(next.get(h.actor, { slot_id: slotId })).toMatchObject({
      artifact_id: nextArtifact.artifact_id,
      recorded: false,
      ready: false,
      blockers: ["not_recorded"],
    });
    expect(next.isReadyForArtifact(slotId, DIGEST)).toBe(false);
    expect(next.isReadyForArtifact(slotId, NEXT_DIGEST)).toBe(false);
    expect(next.record(h.actor, acceptance())).toMatchObject({
      outcome: "rejected",
      reason: "artifact_mismatch",
    });
    expect(h.deps.store.read((tx) => tx.listExtensionAcceptances())).toEqual(before);

    const nextEvidence = acceptance({ ...nextArtifact, acceptance_id: "acceptance-two" });
    expect(next.record(h.actor, nextEvidence)).toMatchObject({
      outcome: "accepted",
      ...nextArtifact,
    });
    expect(next.isReadyForArtifact(slotId, NEXT_DIGEST)).toBe(true);

    h.reopen();
    const reloaded = new ExtensionAcceptanceService(h.deps, nextTargets);
    expect(reloaded.list(h.actor)).toMatchObject({ ready: 1, pending: 0 });
    expect(reloaded.isReadyForArtifact(slotId, DIGEST)).toBe(false);
    expect(reloaded.isReadyForArtifact(slotId, NEXT_DIGEST)).toBe(true);
    expect(codeOf(() => reloaded.record(h.actor, nextEvidence))).toBe("precondition_failed");
  });

  it("并发换版登记保留先写入的验收", () => {
    const h = createHarness();
    harness = h;
    const service = new ExtensionAcceptanceService(h.deps, targets());
    service.record(h.actor, acceptance());

    const nextArtifact = { artifact_id: "notice.plugin.v2", artifact_digest: NEXT_DIGEST };
    const otherArtifact = { artifact_id: "notice.plugin.v3", artifact_digest: "e".repeat(64) };
    const next = new ExtensionAcceptanceService(h.deps, targets(nextArtifact));
    const stale = new ExtensionAcceptanceService(h.deps, targets(otherArtifact));
    expect(next.record(h.actor, acceptance({ ...nextArtifact, acceptance_id: "acceptance-two" })))
      .toMatchObject({ outcome: "accepted" });
    expect(codeOf(() => stale.record(h.actor, acceptance({
      ...otherArtifact,
      acceptance_id: "acceptance-three",
    })))).toBe("revision_conflict");

    h.reopen();
    const reloaded = new ExtensionAcceptanceService(h.deps, targets(nextArtifact));
    expect(reloaded.isReadyForArtifact("code.notice", NEXT_DIGEST)).toBe(true);
  });

  it("C 级不能记录验收，重复记录失败关闭", () => {
    const h = createHarness();
    harness = h;
    const service = new ExtensionAcceptanceService(h.deps, targets());
    expect(
      service.record(
        h.actor,
        acceptance({
          acceptance_id: "acceptance-c",
          slot_id: "host.kernel",
          level: "C",
          artifact_id: "kernel.pack",
          artifact_digest: NEXT_DIGEST,
        }),
      ),
    ).toMatchObject({ outcome: "rejected", reason: "level_requires_host_review" });
    expect(service.list(h.actor).slots[1]).toMatchObject({
      level: "C",
      ready: false,
      blockers: ["level_requires_host_review"],
    });

    service.record(h.actor, acceptance());
    expect(codeOf(() => service.record(h.actor, acceptance()))).toBe(
      "precondition_failed",
    );
  });

  it("工件漂移、边界不足与权限待定都拒绝且不保存", () => {
    const h = createHarness();
    harness = h;
    const service = new ExtensionAcceptanceService(h.deps, targets());
    expect(
      service.record(h.actor, acceptance({ artifact_digest: NEXT_DIGEST })),
    ).toMatchObject({ outcome: "rejected", reason: "artifact_mismatch" });
    expect(
      service.record(
        h.actor,
        acceptance({
          areas: EXTENSION_ACCEPTANCE_AREAS.slice(0, 4).map((area) => ({
            area,
            level: "verified",
            evidence_digest: "c".repeat(64),
          })),
        }),
      ),
    ).toMatchObject({ outcome: "rejected", reason: "area_missing" });
    expect(
      service.record(
        h.actor,
        acceptance({
          permissions: [
            { capability: "notice.map", accepted: false, evidence_digest: "d".repeat(64) },
          ],
        }),
      ),
    ).toMatchObject({ outcome: "rejected", reason: "permission_not_accepted" });
    expect(service.list(h.actor).slots[0]?.recorded).toBe(false);
  });

  it("持久记录未通过域校验时构造期失败关闭", () => {
    const h = createHarness();
    harness = h;
    const service = new ExtensionAcceptanceService(h.deps, targets());
    service.record(h.actor, acceptance());

    // 篡改为只剩一个边界且等级不足：加载期必须拒绝，不能直接 ready。
    const tampered = {
      target: {
        slot_id: "code.notice",
        level: "B",
        artifact_id: "notice.plugin",
        artifact_digest: DIGEST,
      },
      acceptance: {
        ...acceptance(),
        areas: [
          {
            area: "filesystem",
            level: "declared",
            evidence_digest: "c".repeat(64),
          },
        ],
        permissions: [],
      },
    };
    h.deps.store.transaction((tx) =>
      tx.saveExtensionAcceptance(
        "code.notice",
        JSON.stringify(tampered),
        h.clock.now(),
      ),
    );
    expect(
      codeOf(() => new ExtensionAcceptanceService(h.deps, targets())),
    ).toBe("internal_error");
    h.reopen();
    expect(() => new ExtensionAcceptanceService(h.deps, targets({
      artifact_digest: NEXT_DIGEST,
    }))).toThrow("扩展验收记录未通过校验");
  });

  it("手机只读视图不接受本机 actor，工作台未装配返回空视图", () => {
    const h = createHarness();
    harness = h;
    const service = new ExtensionAcceptanceService(h.deps, targets());
    expect(codeOf(() => service.listForDevice(h.actor))).toBe("forbidden");

    h.workbench.workbench.openSession(h.actor, {
      code: h.workbenchOptions.unlockCode,
    });
    expect(h.workbench.workbench.listExtensionAcceptances(h.actor)).toEqual({
      slots: [],
      ready: 0,
      pending: 0,
      requires_host_review: 0,
      real_execution: "not_run",
      synthetic: true,
    });
  });
});


describe("B 级验收工作台与手机只读入口", () => {
  let harness: Harness | undefined;

  afterEach(() => {
    harness?.cleanup();
    harness = undefined;
  });

  it("工作台展示边界与权限结论，页面无表单且不含证据摘要", () => {
    const h = createHarness();
    harness = h;
    const service = new ExtensionAcceptanceService(h.deps, targets());
    service.record(h.actor, acceptance());
    h.applyExtensionAcceptances(service);
    h.workbench.workbench.openSession(h.actor, {
      code: h.workbenchOptions.unlockCode,
    });

    const view = h.workbench.workbench.listExtensionAcceptances(h.actor);
    expect(view.ready).toBe(1);
    expect(view.requires_host_review).toBe(1);

    const page = h.workbench.workbench.getExtensionAcceptancePage(h.actor);
    expect(page.status).toBe(200);
    expect(page.body).toContain("code.notice");
    expect(page.body).toContain("可进入本机启用审查");
    expect(page.body).toContain("notice.map=通过");
    expect(page.body).toContain("需宿主审查");
    expect(page.body).not.toContain("<form");
    expect(page.body).not.toContain("c".repeat(64));
  });

  it("锁定页不含验收结论", () => {
    const h = createHarness();
    harness = h;
    const service = new ExtensionAcceptanceService(h.deps, targets());
    service.record(h.actor, acceptance());
    h.applyExtensionAcceptances(service);

    const locked = h.workbench.workbench.getExtensionAcceptancePage(h.actor);
    expect(locked.body).not.toContain("code.notice");
    expect(locked.body).not.toContain("可进入本机启用审查");
  });
});
