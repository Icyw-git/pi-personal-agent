/**
 * LATER-04：C 级变更审查台账。
 *
 * 只使用临时私有库与合成声明；不构建、不部署、不启用。
 */

import { afterEach, describe, expect, it } from "vitest";
import { ExtensionChangeService } from "../../src/application/extensionChangeService.js";
import { AppError } from "../../src/contracts/errors.js";
import { extensionChangeDigest } from "../../src/domain/extensionChange.js";
import {
  createHarness,
  type Harness,
} from "../support/harness.js";

const DIGEST = "a".repeat(64);

function change(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    change_id: "host-connector-pack",
    kind: "host_code",
    title: "宿主连接器包更新",
    diff_digest: DIGEST,
    build_input_digest: "b".repeat(64),
    rollback_digest: "c".repeat(64),
    items: [
      {
        path: "connector.pack",
        operation: "modified",
        before_digest: "d".repeat(64),
        after_digest: "e".repeat(64),
      },
    ],
    capabilities: ["connector.read"],
    requires_host_restart: true,
    requires_migration: false,
    requested_at: "2026-11-17T00:00:00.000Z",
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

describe("C 级变更审查台账", () => {
  let harness: Harness | undefined;

  afterEach(() => {
    harness?.cleanup();
    harness = undefined;
  });

  it("本机记录批准只表示转人工部署，并在重启后保留", () => {
    const h = createHarness();
    harness = h;
    const service = new ExtensionChangeService(h.deps, [change()]);
    expect(service.list(h.actor)).toMatchObject({
      total: 1,
      pending: 1,
      approval_surface: "local_only",
      real_execution: "not_run",
    });

    const digest = extensionChangeDigest(change() as never);
    const result = service.decide(h.actor, {
      change_id: "host-connector-pack",
      expected_change_digest: digest,
      decision: "approve_for_manual_deploy",
    });
    expect(result).toMatchObject({
      outcome: "recorded",
      decision: "approve_for_manual_deploy",
      deploy: "manual_required",
      grants: "none",
      execution: "not_run",
    });

    const view = service.list(h.actor);
    expect(view.approved_for_manual_deploy).toBe(1);
    expect(view.pending).toBe(0);
    const detail = service.review(h.actor, {
      change_id: "host-connector-pack",
    });
    expect(detail).toMatchObject({
      kind: "host_code",
      requires_host_restart: true,
      deploy: "manual_required",
      grants: "none",
    });
    expect(detail.review).toMatchObject({
      status: "approve_for_manual_deploy",
      deploy: "manual_required",
    });

    h.reopen();
    const reloaded = new ExtensionChangeService(h.deps, [change()]);
    expect(reloaded.list(h.actor).approved_for_manual_deploy).toBe(1);
  });

  it("摘要漂移、重复决定与不自洽决定失败关闭", () => {
    const h = createHarness();
    harness = h;
    const service = new ExtensionChangeService(h.deps, [change()]);
    const digest = extensionChangeDigest(change() as never);

    expect(
      service.decide(h.actor, {
        change_id: "host-connector-pack",
        expected_change_digest: "9".repeat(64),
        decision: "approve_for_manual_deploy",
      }),
    ).toMatchObject({ outcome: "rejected", reason: "change_digest_mismatch" });
    expect(
      codeOf(() =>
        service.decide(h.actor, {
          change_id: "host-connector-pack",
          expected_change_digest: digest,
          decision: "reject",
        }),
      ),
    ).toBe("invalid_request");
    expect(
      codeOf(() =>
        service.decide(h.actor, {
          change_id: "host-connector-pack",
          expected_change_digest: digest,
          decision: "approve_for_manual_deploy",
          reason: "manual_reject",
        }),
      ),
    ).toBe("invalid_request");
    expect(
      service.decide(h.actor, {
        change_id: "missing",
        expected_change_digest: digest,
        decision: "approve_for_manual_deploy",
      }),
    ).toMatchObject({ outcome: "rejected", reason: "change_not_found" });

    service.decide(h.actor, {
      change_id: "host-connector-pack",
      expected_change_digest: digest,
      decision: "needs_more_info",
      reason: "insufficient_evidence",
    });
    expect(
      service.decide(h.actor, {
        change_id: "host-connector-pack",
        expected_change_digest: digest,
        decision: "approve_for_manual_deploy",
      }),
    ).toMatchObject({ outcome: "rejected", reason: "already_decided" });
  });

  it("持久审查记录不自洽时构造期失败关闭", () => {
    const h = createHarness();
    harness = h;
    const service = new ExtensionChangeService(h.deps, [change()]);
    const digest = extensionChangeDigest(change() as never);
    service.decide(h.actor, {
      change_id: "host-connector-pack",
      expected_change_digest: digest,
      decision: "reject",
      reason: "manual_reject",
    });

    // 篡改为“批准但带拒绝原因”，写入期不允许的状态。
    h.deps.store.transaction((tx) =>
      tx.saveExtensionChange(
        "host-connector-pack",
        JSON.stringify({
          change: change(),
          review: {
            change_digest: digest,
            decision: "approve_for_manual_deploy",
            reason: "manual_reject",
            decided_by: "tampered",
            decided_at: "2026-11-17T00:00:00.000Z",
          },
        }),
        h.clock.now(),
      ),
    );
    expect(
      codeOf(() => new ExtensionChangeService(h.deps, [change()])),
    ).toBe("internal_error");
  });

  it("手机只读拒绝本机 actor；工作台未装配返回空视图", () => {
    const h = createHarness();
    harness = h;
    const service = new ExtensionChangeService(h.deps, [change()]);
    expect(codeOf(() => service.listForDevice(h.actor))).toBe("forbidden");
    expect(codeOf(() => service.reviewForDevice(h.actor, { change_id: "host-connector-pack" }))).toBe(
      "forbidden",
    );
    expect(codeOf(() => service.review(h.actor, { change_id: "missing" }))).toBe(
      "precondition_failed",
    );

    h.workbench.workbench.openSession(h.actor, {
      code: h.workbenchOptions.unlockCode,
    });
    expect(h.workbench.workbench.listExtensionChanges(h.actor)).toEqual({
      changes: [],
      total: 0,
      approved_for_manual_deploy: 0,
      rejected: 0,
      needs_more_info: 0,
      pending: 0,
      approval_surface: "local_only",
      real_execution: "not_run",
      synthetic: true,
    });
  });
});


describe("C 级变更工作台只读页", () => {
  let harness: Harness | undefined;

  afterEach(() => {
    harness?.cleanup();
    harness = undefined;
  });

  it("列表页与审查包页只读，不含差异正文与部署入口", () => {
    const h = createHarness();
    harness = h;
    const service = new ExtensionChangeService(h.deps, [change()]);
    const digest = extensionChangeDigest(change() as never);
    service.decide(h.actor, {
      change_id: "host-connector-pack",
      expected_change_digest: digest,
      decision: "approve_for_manual_deploy",
    });
    h.applyExtensionChanges(service);
    h.workbench.workbench.openSession(h.actor, {
      code: h.workbenchOptions.unlockCode,
    });

    const listPage = h.workbench.workbench.getExtensionChangeListPage(h.actor);
    expect(listPage.status).toBe(200);
    expect(listPage.body).toContain("host-connector-pack");
    expect(listPage.body).toContain("approve_for_manual_deploy");
    expect(listPage.body).toContain("manual_required");
    expect(listPage.body).not.toContain("<form");
    expect(listPage.body).not.toContain(DIGEST);

    const detailPage = h.workbench.workbench.getExtensionChangePage(h.actor, {
      change_id: "host-connector-pack",
    });
    expect(detailPage.body).toContain("connector.pack");
    expect(detailPage.body).toContain("manual_required");
    expect(detailPage.body).toContain("授权 none");
    expect(detailPage.body).not.toContain("<form");
    expect(detailPage.body).not.toContain("<script");
  });

  it("未装配失败关闭，锁定页不含变更标识", () => {
    const h = createHarness();
    harness = h;
    const locked = h.workbench.workbench.getExtensionChangeListPage(h.actor);
    expect(locked.body).not.toContain("host-connector-pack");

    h.workbench.workbench.openSession(h.actor, {
      code: h.workbenchOptions.unlockCode,
    });
    expect(
      codeOf(() =>
        h.workbench.workbench.getExtensionChangePage(h.actor, {
          change_id: "host-connector-pack",
        }),
      ),
    ).toBe("precondition_failed");
  });
});
