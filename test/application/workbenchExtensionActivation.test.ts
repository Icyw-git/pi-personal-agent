/**
 * LATER-03 切片 1：工作台 A 级扩展槽位只读页。
 *
 * 只使用临时私有库与合成槽位；页面只读，不安装、不启动、不执行。
 */

import { afterEach, describe, expect, it } from "vitest";
import { ExtensionActivationService } from "../../src/application/extensionActivationService.js";
import {
  createHarness,
  type Harness,
} from "../support/harness.js";

const ARTIFACT = "course.notice.mapper";
const DIGEST = "a".repeat(64);
const APPROVAL = "c".repeat(64);

function targets(): unknown {
  return [
    {
      slot_id: "declarative.notice",
      level: "A",
      approved_artifact_id: ARTIFACT,
      approved_artifact_digest: DIGEST,
      approval_digest: APPROVAL,
    },
  ];
}

function intent(): Record<string, unknown> {
  return {
    intent_id: "intent-one",
    slot_id: "declarative.notice",
    level: "A",
    artifact_id: ARTIFACT,
    artifact_digest: DIGEST,
    approval_digest: APPROVAL,
    expected_generation: 0,
    requested_at: "2026-11-17T00:00:00.000Z",
    synthetic: true,
  };
}

function unlock(h: Harness): void {
  h.workbench.workbench.openSession(h.actor, {
    code: h.workbenchOptions.unlockCode,
  });
}

describe("工作台扩展槽位激活页", () => {
  let harness: Harness | undefined;

  afterEach(() => {
    harness?.cleanup();
    harness = undefined;
  });

  it("未装配时返回空视图，锁定页不含槽位或工件", () => {
    harness = createHarness();
    const h = harness;

    const locked = h.workbench.workbench.getExtensionActivationPage(h.actor);
    expect(locked.body).not.toContain("declarative.notice");
    expect(locked.body).not.toContain(ARTIFACT);

    unlock(h);
    expect(h.workbench.workbench.listExtensionActivations(h.actor)).toEqual({
      slots: [],
      active: 0,
      pending: 0,
      manual_review: 0,
      pinned_tasks: 0,
      disabled: 0,
      real_execution: "not_run",
      synthetic: true,
    });
  });

  it("展示槽位、generation 与阶段，不提供激活/结算/执行入口", () => {
    const h = createHarness();
    harness = h;
    const service = new ExtensionActivationService(h.deps, targets());
    service.activate(h.actor, intent());
    h.applyExtensionActivations(service);
    unlock(h);

    const page = h.workbench.workbench.getExtensionActivationPage(h.actor);
    expect(page.status).toBe(200);
    expect(page.body).toContain("declarative.notice");
    expect(page.body).toContain("generation 1");
    expect(page.body).toContain("switched");
    expect(page.body).toContain(ARTIFACT);
    expect(page.body).toContain("待结算意图 intent-one");
    expect(page.body).toContain("操作 activate");
    expect(page.body).not.toContain("<form");
    expect(page.body).not.toContain("<script");
    expect(page.body).not.toContain(APPROVAL);
  });
});

describe("工作台扩展恢复核对页", () => {
  let harness: Harness | undefined;

  afterEach(() => {
    harness?.cleanup();
    harness = undefined;
  });

  it("未装配时返回空视图，锁定页不含槽位", () => {
    harness = createHarness();
    const h = harness;
    const locked = h.workbench.workbench.getExtensionRecoveryPage(h.actor);
    expect(locked.body).not.toContain("declarative.notice");

    unlock(h);
    expect(h.workbench.workbench.getExtensionRecovery(h.actor)).toEqual({
      findings: [],
      waiting: 0,
      manual_review: 0,
      real_execution: "not_run",
      synthetic: true,
    });
  });

  it("显示等待结算建议，且无停止/重试/切换入口", () => {
    const h = createHarness();
    harness = h;
    const service = new ExtensionActivationService(h.deps, targets());
    service.activate(h.actor, intent());
    h.applyExtensionActivations(service);
    unlock(h);

    const page = h.workbench.workbench.getExtensionRecoveryPage(h.actor);
    expect(page.status).toBe(200);
    expect(page.body).toContain("declarative.notice");
    expect(page.body).toContain("resume_waiting_settlement");
    expect(page.body).toContain("waiting_instance");
    expect(page.body).toContain("generation 1");
    expect(page.body).not.toContain("<form");
    expect(page.body).not.toContain("<script");
    expect(page.body).not.toContain(APPROVAL);
  });
});
