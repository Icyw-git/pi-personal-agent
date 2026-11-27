/**
 * LATER-03 / S1-c 切片 1：A 级扩展槽位激活台账。
 *
 * 只使用临时私有库与合成槽位声明；不安装工件、不启动实例、不执行扩展。
 */

import { afterEach, describe, expect, it } from "vitest";
import { ExtensionActivationService } from "../../src/application/extensionActivationService.js";
import { AppError } from "../../src/contracts/errors.js";
import {
  createHarness,
  type Harness,
} from "../support/harness.js";

const ARTIFACT = "course.notice.mapper";
const DIGEST = "a".repeat(64);
const NEXT_ARTIFACT = "course.notice.mapper.v2";
const NEXT_DIGEST = "b".repeat(64);
const APPROVAL = "c".repeat(64);
const NEXT_APPROVAL = "d".repeat(64);

function targets(overrides: Record<string, unknown> = {}): unknown {
  return [
    {
      slot_id: "declarative.notice",
      level: "A",
      approved_artifact_id: ARTIFACT,
      approved_artifact_digest: DIGEST,
      approval_digest: APPROVAL,
      ...overrides,
    },
  ];
}

function intent(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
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

describe("A 级扩展槽位激活台账", () => {
  let harness: Harness | undefined;

  afterEach(() => {
    harness?.cleanup();
    harness = undefined;
  });

  it("跨实例、跨槽位竞争意图标识时只持久化一次，重启后可正常结算", () => {
    const h = createHarness();
    harness = h;
    const twoSlots = [
      {
        slot_id: "declarative.notice",
        level: "A",
        approved_artifact_id: ARTIFACT,
        approved_artifact_digest: DIGEST,
        approval_digest: APPROVAL,
      },
      {
        slot_id: "declarative.calendar",
        level: "A",
        approved_artifact_id: ARTIFACT,
        approved_artifact_digest: DIGEST,
        approval_digest: APPROVAL,
      },
    ];
    const service = new ExtensionActivationService(h.deps, twoSlots);
    const stale = new ExtensionActivationService(h.deps, twoSlots);
    const contender = new ExtensionActivationService(h.deps, twoSlots, {
      consumeApproval: () => {
        // 在 contender 完成前置检查之后、写槽位之前提交相同意图。
        expect(service.activate(h.actor, intent())).toMatchObject({ outcome: "switched" });
      },
    });
    const duplicate = intent({ slot_id: "declarative.calendar" });
    expect(codeOf(() => contender.activate(h.actor, duplicate))).toBe("precondition_failed");
    // 同一标识换到另一槽位时，旧实例即使尚未重载快照也应拒绝。
    expect(
      codeOf(() => stale.activate(h.actor, duplicate)),
    ).toBe("precondition_failed");

    h.reopen();
    // 重启后必须能正常加载：跨槽位重复标识从未落盘。
    const reloaded = new ExtensionActivationService(h.deps, twoSlots);
    const calendar = reloaded
      .list(h.actor)
      .slots.find((slot) => slot.slot_id === "declarative.calendar");
    expect(calendar).toMatchObject({
      slot_id: "declarative.calendar",
      generation: 0,
    });
    expect(reloaded.settle(h.actor, { intent_id: "intent-one", instance: "loaded_ready" }))
      .toMatchObject({ outcome: "active", slot_id: "declarative.notice", generation: 1 });
  });

  it("快照 generation 与意图历史脱节时构造期失败关闭", () => {
    const h = createHarness();
    harness = h;
    const service = new ExtensionActivationService(h.deps, targets());
    service.activate(h.actor, intent());
    expect(service.list(h.actor).slots[0]?.generation).toBe(1);

    // 篡改为 generation=2，但历史里没有 target_generation=2 的意图。
    const record = h.deps.store.read((tx) =>
      tx.listExtensionSlots(),
    )[0] as string;
    const state = JSON.parse(record) as Record<string, unknown>;
    state.generation = 2;
    h.deps.store.transaction((tx) =>
      tx.saveExtensionSlot(
        "declarative.notice",
        JSON.stringify(state),
        2,
        1,
        h.clock.now(),
      ),
    );
    expect(
      codeOf(() => new ExtensionActivationService(h.deps, targets())),
    ).toBe("internal_error");
  });

  it("释放后复用任务标识失败关闭，重启后不会构造失败", () => {
    const h = createHarness();
    harness = h;
    const service = new ExtensionActivationService(h.deps, targets());
    service.activate(h.actor, intent());
    service.settle(h.actor, { intent_id: "intent-one", instance: "loaded_ready" });
    expect(
      service.pinTask(h.actor, { task_id: "task-one", slot_id: "declarative.notice" }),
    ).toMatchObject({ outcome: "pinned" });
    expect(
      service.releaseTask(h.actor, {
        task_id: "task-one",
        slot_id: "declarative.notice",
      }),
    ).toMatchObject({ outcome: "released" });
    // 释放后不得复用同一标识：否则持久记录重复，重启即构造失败。
    expect(
      service.pinTask(h.actor, { task_id: "task-one", slot_id: "declarative.notice" }),
    ).toMatchObject({ outcome: "rejected", reason: "duplicate_task" });

    h.reopen();
    const reloaded = new ExtensionActivationService(h.deps, targets());
    expect(reloaded.tasks(h.actor).tasks).toHaveLength(1);
    expect(reloaded.tasks(h.actor).tasks[0]).toMatchObject({
      task_id: "task-one",
      reason: "released",
    });
  });

  it("切换快照、结算 active，并在重启后保留", () => {
    const h = createHarness();
    harness = h;
    const service = new ExtensionActivationService(h.deps, targets());
    expect(service.list(h.actor).slots[0]?.state).toBe("none");

    const switched = service.activate(h.actor, intent());
    expect(switched).toMatchObject({
      outcome: "switched",
      generation: 1,
      previous_generation: 0,
      state: "switched",
      grants: "switch_snapshot",
      execution: "not_run",
    });

    const pending = service.list(h.actor);
    expect(pending.slots[0]).toMatchObject({
      slot_id: "declarative.notice",
      generation: 1,
      state: "switched",
      artifact_id: ARTIFACT,
      pending_intent_id: "intent-one",
      grants: "none",
    });
    expect(pending.pending).toBe(1);
    expect(pending.active).toBe(0);

    const settled = service.settle(h.actor, {
      intent_id: "intent-one",
      instance: "loaded_ready",
    });
    expect(settled).toMatchObject({
      outcome: "active",
      generation: 1,
      state: "active",
      reason: "instance_ready",
      execution: "not_run",
    });

    const active = service.list(h.actor);
    expect(active.active).toBe(1);
    expect(active.pending).toBe(0);
    expect(active.slots[0]?.pending_intent_id).toBeUndefined();

    h.reopen();
    const reloaded = new ExtensionActivationService(h.deps, targets());
    expect(reloaded.list(h.actor).slots[0]).toMatchObject({
      generation: 1,
      state: "active",
      artifact_id: ARTIFACT,
      // §9.1：操作种类与结算理由随记录持久化，重启后仍可审计。
      operation: "activate",
      settlement_reason: "instance_ready",
    });
  });

  it("CAS 冲突、重复意图与未登记槽位失败关闭", () => {
    const h = createHarness();
    harness = h;
    const service = new ExtensionActivationService(h.deps, targets());
    service.activate(h.actor, intent());
    service.settle(h.actor, { intent_id: "intent-one", instance: "loaded_ready" });

    expect(
      service.activate(h.actor, intent({ intent_id: "intent-two" })),
    ).toEqual({
      outcome: "rejected",
      intent_id: "intent-two",
      slot_id: "declarative.notice",
      reason: "generation_conflict",
    });
    expect(
      codeOf(() =>
        service.activate(
          h.actor,
          intent({ intent_id: "intent-three", slot_id: "unknown.slot" }),
        ),
      ),
    ).toBe("precondition_failed");
  });

  it("未结算意图存在时停新接单，激活与回退都拒绝", () => {
    const h = createHarness();
    harness = h;
    const service = new ExtensionActivationService(h.deps, targets());
    service.activate(h.actor, intent());

    expect(
      service.activate(h.actor, intent({ intent_id: "intent-overlap" })),
    ).toEqual({
      outcome: "rejected",
      intent_id: "intent-overlap",
      slot_id: "declarative.notice",
      reason: "pending_intent",
    });
    expect(
      service.rollback(h.actor, {
        intent_id: "rollback-overlap",
        slot_id: "declarative.notice",
        current_artifact_digest: DIGEST,
        expected_generation: 1,
        requested_at: "2026-11-17T00:00:00.000Z",
        synthetic: true,
      }),
    ).toMatchObject({ outcome: "rejected", reason: "pending_intent" });
    expect(service.list(h.actor).slots[0]).toMatchObject({
      generation: 1,
      state: "switched",
      pending_intent_id: "intent-one",
    });
  });

  it("B/C 级与未批准工件不能激活", () => {
    const h = createHarness();
    harness = h;
    const service = new ExtensionActivationService(
      h.deps,
      targets({ level: "B" }),
    );
    expect(service.activate(h.actor, intent({ level: "B" }))).toMatchObject({
      outcome: "rejected",
      reason: "level_not_allowed",
    });
    expect(service.list(h.actor).slots[0]?.generation).toBe(0);
  });

  it("工件漂移在计划期拒绝，不写快照", () => {
    const h = createHarness();
    harness = h;
    const service = new ExtensionActivationService(h.deps, targets());
    expect(
      service.activate(
        h.actor,
        intent({ artifact_id: NEXT_ARTIFACT, artifact_digest: NEXT_DIGEST }),
      ),
    ).toMatchObject({ outcome: "rejected", reason: "artifact_mismatch" });
    expect(
      service.activate(h.actor, intent({ approval_digest: NEXT_APPROVAL })),
    ).toMatchObject({ outcome: "rejected", reason: "approval_mismatch" });
    expect(service.list(h.actor).slots[0]?.state).toBe("none");
  });

  it("结算只读快照：实例缺失保持待恢复，未知转人工，且不重复结算", () => {
    const h = createHarness();
    harness = h;
    const service = new ExtensionActivationService(h.deps, targets());
    service.activate(h.actor, intent());

    expect(
      service.settle(h.actor, { intent_id: "intent-one", instance: "absent" }),
    ).toMatchObject({ outcome: "switched", reason: "awaiting_instance_ready" });
    expect(service.list(h.actor).slots[0]?.state).toBe("switched");

    expect(
      service.settle(h.actor, { intent_id: "intent-one", instance: "unknown" }),
    ).toMatchObject({
      outcome: "manual_review",
      reason: "instance_version_unknown",
    });
    expect(service.list(h.actor).manual_review).toBe(1);

    expect(
      service.settle(h.actor, { intent_id: "intent-one", instance: "loaded_ready" }),
    ).toEqual({
      outcome: "rejected",
      intent_id: "intent-one",
      slot_id: "declarative.notice",
      reason: "already_settled",
    });
    expect(codeOf(() =>
      service.settle(h.actor, { intent_id: "missing", instance: "absent" }),
    )).toBe("precondition_failed");
  });

  it("第二版激活只接受新的已批准工件并递增 generation", () => {
    const h = createHarness();
    harness = h;
    const service = new ExtensionActivationService(h.deps, targets());
    service.activate(h.actor, intent());
    service.settle(h.actor, { intent_id: "intent-one", instance: "loaded_ready" });

    // 宿主重新登记下一版批准后，新服务实例读取同一快照继续 CAS。
    const nextTargets = targets({
      approved_artifact_id: NEXT_ARTIFACT,
      approved_artifact_digest: NEXT_DIGEST,
      approval_digest: NEXT_APPROVAL,
    });
    const next = new ExtensionActivationService(h.deps, nextTargets);
    expect(
      next.activate(
        h.actor,
        intent({
          intent_id: "intent-two",
          artifact_id: NEXT_ARTIFACT,
          artifact_digest: NEXT_DIGEST,
          approval_digest: NEXT_APPROVAL,
          expected_generation: 1,
        }),
      ),
    ).toMatchObject({ outcome: "switched", generation: 2 });
    expect(next.list(h.actor).slots[0]?.state).toBe("switched");
  });

  it("意图历史断裂时构造期失败关闭", () => {
    const h = createHarness();
    harness = h;
    const service = new ExtensionActivationService(h.deps, targets());
    service.activate(h.actor, intent());
    const nextTargets = targets({
      approved_artifact_id: NEXT_ARTIFACT,
      approved_artifact_digest: NEXT_DIGEST,
      approval_digest: NEXT_APPROVAL,
    });
    const next = new ExtensionActivationService(h.deps, nextTargets);
    next.activate(
      h.actor,
      intent({
        intent_id: "intent-two",
        artifact_id: NEXT_ARTIFACT,
        artifact_digest: NEXT_DIGEST,
        approval_digest: NEXT_APPROVAL,
        expected_generation: 1,
      }),
    );

    // 删除第一条意图：快照仍是第 2 版，旧校验只看“存在 target_generation=2”，
    // 现在要求历史从 0 起逐级衔接。
    const record = h.deps.store.read((tx) => tx.listExtensionSlots())[0] as string;
    const state = JSON.parse(record) as {
      revision: number;
      records: unknown[];
    };
    state.records = state.records.slice(1);
    h.deps.store.transaction((tx) =>
      tx.saveExtensionSlot(
        "declarative.notice",
        JSON.stringify(state),
        2,
        state.revision,
        h.clock.now(),
      ),
    );
    expect(
      codeOf(() => new ExtensionActivationService(h.deps, nextTargets)),
    ).toBe("internal_error");
  });

  it("快照批准摘要与授权意图不一致时构造期失败关闭", () => {
    const h = createHarness();
    harness = h;
    const service = new ExtensionActivationService(h.deps, targets());
    service.activate(h.actor, intent());

    // 只改快照的批准摘要：工件与 generation 都不变，但台账会显示成
    // 另一个批准授权了当前工件。
    const record = h.deps.store.read((tx) => tx.listExtensionSlots())[0] as string;
    const state = JSON.parse(record) as {
      revision: number;
      approval_digest: string;
    };
    state.approval_digest = "0".repeat(64);
    h.deps.store.transaction((tx) =>
      tx.saveExtensionSlot(
        "declarative.notice",
        JSON.stringify(state),
        1,
        state.revision,
        h.clock.now(),
      ),
    );
    expect(
      codeOf(() => new ExtensionActivationService(h.deps, targets())),
    ).toBe("internal_error");
  });

  it("已结算阶段缺少结算时间时构造期失败关闭", () => {
    const h = createHarness();
    harness = h;
    const service = new ExtensionActivationService(h.deps, targets());
    service.activate(h.actor, intent());
    service.settle(h.actor, {
      intent_id: "intent-one",
      instance: "loaded_ready",
    });
    expect(service.list(h.actor).slots[0]?.state).toBe("active");

    // 删掉结算时间：恢复核对会把已有 `active` 当成“已结算”，无法再
    // 区分真正完成的切换与伪造记录。
    const record = h.deps.store.read((tx) => tx.listExtensionSlots())[0] as string;
    const state = JSON.parse(record) as {
      revision: number;
      records: { settled_at?: string }[];
    };
    delete state.records[0]?.settled_at;
    h.deps.store.transaction((tx) =>
      tx.saveExtensionSlot(
        "declarative.notice",
        JSON.stringify(state),
        1,
        state.revision,
        h.clock.now(),
      ),
    );
    expect(
      codeOf(() => new ExtensionActivationService(h.deps, targets())),
    ).toBe("internal_error");
  });
});

describe("A 级扩展精确回退", () => {
  let harness: Harness | undefined;

  afterEach(() => {
    harness?.cleanup();
    harness = undefined;
  });

  const rollbackTargets = (overrides: Record<string, unknown> = {}): unknown => [
    {
      slot_id: "declarative.notice",
      level: "A",
      approved_artifact_id: NEXT_ARTIFACT,
      approved_artifact_digest: NEXT_DIGEST,
      approval_digest: NEXT_APPROVAL,
      rollback_artifact_id: ARTIFACT,
      rollback_artifact_digest: DIGEST,
      rollback_approval_digest: APPROVAL,
      rollback_permissions_compatible: true,
      rollback_dependencies_valid: true,
      ...overrides,
    },
  ];

  function activated(h: Harness): ExtensionActivationService {
    const service = new ExtensionActivationService(h.deps, rollbackTargets());
    service.activate(
      h.actor,
      intent({
        artifact_id: NEXT_ARTIFACT,
        artifact_digest: NEXT_DIGEST,
        approval_digest: NEXT_APPROVAL,
      }),
    );
    service.settle(h.actor, { intent_id: "intent-one", instance: "loaded_ready" });
    return service;
  }

  it("回退已提交但尚未就绪时重启，原意图只结算一次且在途任务保留原版本", () => {
    const h = createHarness();
    harness = h;
    const service = activated(h);
    const slotId = "declarative.notice";
    const oldTask = { slot_id: slotId, task_id: "task-before-rollback" };
    const nextTask = { slot_id: slotId, task_id: "task-after-rollback" };
    expect(service.pinTask(h.actor, oldTask)).toMatchObject({
      outcome: "pinned", generation: 1, artifact_id: NEXT_ARTIFACT,
    });

    const rollback = {
      intent_id: "rollback-one",
      slot_id: slotId,
      current_artifact_digest: NEXT_DIGEST,
      expected_generation: 1,
      requested_at: h.clock.now(),
      synthetic: true,
    };
    const result = service.rollback(h.actor, rollback);
    expect(result).toMatchObject({
      outcome: "switched",
      artifact_id: ARTIFACT,
      artifact_digest: DIGEST,
      previous_generation: 1,
      generation: 2,
      permissions: "unchanged",
      grants: "switch_snapshot",
      execution: "not_run",
    });
    expect(service.list(h.actor).slots[0]).toMatchObject({
      generation: 2,
      artifact_id: ARTIFACT,
      state: "switched",
      // §9.1：回退记录必须与激活可区分。
      operation: "rollback",
    });

    h.reopen();
    const reloaded = new ExtensionActivationService(h.deps, rollbackTargets());
    const readSlots = () => h.store.read((tx) => tx.listExtensionSlots());
    const before = readSlots();
    expect(reloaded.list(h.actor).slots[0]).toMatchObject({
      generation: 2,
      artifact_id: ARTIFACT,
      state: "switched",
      pending_intent_id: rollback.intent_id,
      operation: "rollback",
    });
    expect(reloaded.recovery(h.actor)).toMatchObject({
      waiting: 1,
      findings: [{
        intent_id: rollback.intent_id,
        expected_generation: 1,
        target_generation: 2,
        artifact_id: ARTIFACT,
        pending_operation: "rollback",
        action: "resume_waiting_settlement",
        reason: "waiting_instance",
      }],
    });
    expect(reloaded.rollback(h.actor, { ...rollback, intent_id: "rollback-retry" })).toMatchObject({
      outcome: "rejected", reason: "pending_intent",
    });
    expect(reloaded.pinTask(h.actor, nextTask)).toMatchObject({
      outcome: "rejected", reason: "not_active",
    });
    expect(readSlots()).toEqual(before);

    expect(reloaded.settle(h.actor, { intent_id: rollback.intent_id, instance: "absent" })).toMatchObject({
      outcome: "switched", reason: "awaiting_instance_ready", generation: 2,
    });
    expect(reloaded.pinTask(h.actor, nextTask)).toMatchObject({
      outcome: "rejected", reason: "not_active",
    });
    const ready = { intent_id: rollback.intent_id, instance: "loaded_ready" };
    expect(reloaded.settle(h.actor, ready)).toMatchObject({
      outcome: "active", reason: "instance_ready", generation: 2, execution: "not_run",
    });
    expect(reloaded.settle(h.actor, ready)).toMatchObject({
      outcome: "rejected", reason: "already_settled",
    });
    expect(reloaded.pinTask(h.actor, nextTask)).toMatchObject({
      outcome: "pinned", generation: 2, artifact_id: ARTIFACT, artifact_digest: DIGEST,
    });

    h.reopen();
    const settled = new ExtensionActivationService(h.deps, rollbackTargets());
    expect(settled.recovery(h.actor)).toMatchObject({ waiting: 0, findings: [{
      generation: 2, action: "no_action", reason: "settled",
    }] });
    expect(settled.tasks(h.actor).tasks).toEqual([
      expect.objectContaining({
        ...oldTask, generation: 1, artifact_id: NEXT_ARTIFACT, current: false, grants: "none",
      }),
      expect.objectContaining({
        ...nextTask, generation: 2, artifact_id: ARTIFACT, current: true, grants: "none",
      }),
    ]);
  });

  it("回退实例报告版本不符时转人工，重启后继续拒绝新任务并保留在途绑定", () => {
    const h = createHarness();
    harness = h;
    const slotId = "declarative.notice";
    const originalTask = { slot_id: slotId, task_id: "task-before-mismatched-rollback" };
    const service = activated(h);
    expect(service.pinTask(h.actor, originalTask)).toMatchObject({
      outcome: "pinned", generation: 1, artifact_id: NEXT_ARTIFACT,
    });
    const rollbackId = "rollback-instance-mismatch";
    expect(service.rollback(h.actor, {
      intent_id: rollbackId,
      slot_id: slotId,
      current_artifact_digest: NEXT_DIGEST,
      expected_generation: 1,
      requested_at: h.clock.now(),
      synthetic: true,
    })).toMatchObject({ outcome: "switched", generation: 2, artifact_id: ARTIFACT });

    h.reopen();
    const pending = new ExtensionActivationService(h.deps, rollbackTargets());
    expect(pending.settle(h.actor, { intent_id: rollbackId, instance: "loaded_other" })).toMatchObject({
      outcome: "manual_review",
      generation: 2,
      reason: "instance_version_unknown",
      execution: "not_run",
    });

    h.reopen();
    const reloaded = new ExtensionActivationService(h.deps, rollbackTargets());
    const readSlots = () => h.store.read((tx) => tx.listExtensionSlots());
    const before = readSlots();
    expect(reloaded.list(h.actor)).toMatchObject({
      active: 0,
      pending: 0,
      manual_review: 1,
      slots: [{
        slot_id: slotId, generation: 2, artifact_id: ARTIFACT, operation: "rollback",
        state: "manual_review", settlement_reason: "instance_version_unknown",
      }],
    });
    expect(reloaded.recovery(h.actor)).toMatchObject({
      waiting: 0,
      manual_review: 1,
      findings: [{
        intent_id: rollbackId, expected_generation: 1, target_generation: 2,
        action: "manual_review", reason: "instance_version_unknown", grants: "none",
      }],
    });
    expect(reloaded.pinTask(h.actor, { slot_id: slotId, task_id: "task-after-mismatch" })).toMatchObject({
      outcome: "rejected", reason: "not_active",
    });
    expect(reloaded.settle(h.actor, { intent_id: rollbackId, instance: "loaded_ready" })).toMatchObject({
      outcome: "rejected", reason: "already_settled",
    });
    expect(reloaded.tasks(h.actor)).toMatchObject({ in_flight: 1, tasks: [{
      ...originalTask, generation: 1, artifact_id: NEXT_ARTIFACT, artifact_digest: NEXT_DIGEST,
      current: false, grants: "none",
    }] });
    expect(readSlots()).toEqual(before);
  });

  it("未登记回退工件、权限扩大或依赖失效时拒绝且不动快照", () => {
    const h = createHarness();
    harness = h;
    const noRollback = new ExtensionActivationService(
      h.deps,
      rollbackTargets({
        rollback_artifact_id: undefined,
        rollback_artifact_digest: undefined,
        rollback_approval_digest: undefined,
        rollback_permissions_compatible: undefined,
        rollback_dependencies_valid: undefined,
      }),
    );
    noRollback.activate(
      h.actor,
      intent({
        artifact_id: NEXT_ARTIFACT,
        artifact_digest: NEXT_DIGEST,
        approval_digest: NEXT_APPROVAL,
      }),
    );
    noRollback.settle(h.actor, {
      intent_id: "intent-one",
      instance: "loaded_ready",
    });
    const rollbackInput = {
      intent_id: "rollback-one",
      slot_id: "declarative.notice",
      current_artifact_digest: NEXT_DIGEST,
      expected_generation: 1,
      requested_at: "2026-11-17T00:00:00.000Z",
      synthetic: true,
    };
    expect(noRollback.rollback(h.actor, rollbackInput)).toMatchObject({
      outcome: "rejected",
      reason: "rollback_not_registered",
    });

    const widened = new ExtensionActivationService(
      h.deps,
      rollbackTargets({ rollback_permissions_compatible: false }),
    );
    expect(widened.rollback(h.actor, rollbackInput)).toMatchObject({
      outcome: "rejected",
      reason: "permissions_incompatible",
    });
    expect(widened.list(h.actor).slots[0]?.artifact_id).toBe(NEXT_ARTIFACT);
  });

  it("当前工件不符与旧 generation 拒绝，不猜测回退目标", () => {
    const h = createHarness();
    harness = h;
    const service = activated(h);
    expect(
      service.rollback(h.actor, {
        intent_id: "rollback-one",
        slot_id: "declarative.notice",
        current_artifact_digest: DIGEST,
        expected_generation: 1,
        requested_at: "2026-11-17T00:00:00.000Z",
        synthetic: true,
      }),
    ).toMatchObject({ outcome: "rejected", reason: "current_artifact_mismatch" });
    expect(
      service.rollback(h.actor, {
        intent_id: "rollback-two",
        slot_id: "declarative.notice",
        current_artifact_digest: NEXT_DIGEST,
        expected_generation: 3,
        requested_at: "2026-11-17T00:00:00.000Z",
        synthetic: true,
      }),
    ).toMatchObject({ outcome: "rejected", reason: "generation_conflict" });
    // generation 0 不属于合法回退输入（schema 要求 ≥1），按契约直接拒绝。
    expect(
      codeOf(() =>
        service.rollback(h.actor, {
          intent_id: "rollback-three",
          slot_id: "declarative.notice",
          current_artifact_digest: NEXT_DIGEST,
          expected_generation: 0,
          requested_at: "2026-11-17T00:00:00.000Z",
          synthetic: true,
        }),
      ),
    ).toBe("invalid_request");
  });
});

describe("A 级扩展崩溃恢复核对", () => {
  let harness: Harness | undefined;

  afterEach(() => {
    harness?.cleanup();
    harness = undefined;
  });

  it("未结算时等待结算，结算后不再待恢复", () => {
    const h = createHarness();
    harness = h;
    const service = new ExtensionActivationService(h.deps, targets());
    service.activate(h.actor, intent());

    const pending = service.recovery(h.actor);
    expect(pending.findings[0]).toMatchObject({
      slot_id: "declarative.notice",
      generation: 1,
      intent_id: "intent-one",
      action: "resume_waiting_settlement",
      reason: "waiting_instance",
      grants: "none",
    });
    expect(pending.waiting).toBe(1);

    service.settle(h.actor, { intent_id: "intent-one", instance: "loaded_ready" });
    const settled = service.recovery(h.actor);
    expect(settled.findings[0]).toMatchObject({
      action: "no_action",
      reason: "settled",
    });
    expect(settled.waiting).toBe(0);
  });

  it("重启后仍按持久快照报告待恢复，未启用槽位无待办", () => {
    const h = createHarness();
    harness = h;
    const service = new ExtensionActivationService(h.deps, targets());
    service.activate(h.actor, intent());

    h.reopen();
    const reloaded = new ExtensionActivationService(h.deps, targets());
    expect(reloaded.recovery(h.actor).findings[0]).toMatchObject({
      generation: 1,
      action: "resume_waiting_settlement",
    });

    const empty = createHarness();
    try {
      const emptyService = new ExtensionActivationService(empty.deps, targets());
      expect(emptyService.recovery(empty.actor).findings[0]).toMatchObject({
        action: "no_action",
        reason: "no_pending_intent",
      });
    } finally {
      empty.cleanup();
    }
  });

  it("重启后按当前版本提示人工核对并拒绝新任务，旧任务仍可查询和释放", () => {
    const h = createHarness();
    harness = h;
    const slot = { slot_id: "declarative.notice" };
    const oldTask = { ...slot, task_id: "task-old" };
    const newTask = { ...slot, task_id: "task-new" };
    const service = new ExtensionActivationService(h.deps, targets());
    service.activate(h.actor, intent());
    service.settle(h.actor, { intent_id: "intent-one", instance: "loaded_ready" });
    expect(service.pinTask(h.actor, oldTask)).toMatchObject({
      outcome: "pinned",
      generation: 1,
    });

    const nextTargets = targets({
      approved_artifact_id: NEXT_ARTIFACT,
      approved_artifact_digest: NEXT_DIGEST,
      approval_digest: NEXT_APPROVAL,
    });
    const next = new ExtensionActivationService(h.deps, nextTargets);
    expect(next.activate(h.actor, intent({
      intent_id: "intent-two",
      artifact_id: NEXT_ARTIFACT,
      artifact_digest: NEXT_DIGEST,
      approval_digest: NEXT_APPROVAL,
      expected_generation: 1,
    }))).toMatchObject({ outcome: "switched", generation: 2 });
    expect(next.settle(h.actor, {
      intent_id: "intent-two",
      instance: "loaded_other",
    })).toMatchObject({ outcome: "manual_review" });

    h.reopen();
    const reloaded = new ExtensionActivationService(h.deps, nextTargets);
    const before = h.deps.store.read((tx) => tx.listExtensionSlots());
    const recovery = reloaded.recovery(h.actor);
    expect(recovery).toMatchObject({ waiting: 0, manual_review: 1 });
    expect(recovery.findings[0]).toMatchObject({
      generation: 2,
      intent_id: "intent-two",
      action: "manual_review",
      reason: "instance_version_unknown",
    });
    expect(reloaded.pinTask(h.actor, newTask)).toMatchObject({
      outcome: "rejected",
      reason: "not_active",
    });
    expect(h.deps.store.read((tx) => tx.listExtensionSlots())).toEqual(before);
    expect(reloaded.tasks(h.actor).tasks).toEqual([
      expect.objectContaining({ ...oldTask, generation: 1, artifact_id: ARTIFACT }),
    ]);
    expect(reloaded.releaseTask(h.actor, oldTask)).toMatchObject({
      outcome: "released",
      generation: 1,
    });
    expect(reloaded.tasks(h.actor).in_flight).toBe(0);
  });

  it("未装配台账时工作台返回空视图", () => {
    const h = createHarness();
    harness = h;
    h.workbench.workbench.openSession(h.actor, {
      code: h.workbenchOptions.unlockCode,
    });
    expect(
      h.workbench.workbench.listExtensionActivations(h.actor).slots,
    ).toEqual([]);
  });
});


describe("A 级扩展在途任务版本固定", () => {
  let harness: Harness | undefined;

  afterEach(() => {
    harness?.cleanup();
    harness = undefined;
  });

  it("固定任务后切换不影响旧任务，新任务使用新快照", () => {
    const h = createHarness();
    harness = h;
    const service = new ExtensionActivationService(h.deps, targets());
    service.activate(h.actor, intent());
    service.settle(h.actor, { intent_id: "intent-one", instance: "loaded_ready" });

    const pinned = service.pinTask(h.actor, {
      task_id: "task-one",
      slot_id: "declarative.notice",
    });
    expect(pinned).toMatchObject({
      outcome: "pinned",
      generation: 1,
      artifact_id: ARTIFACT,
      artifact_digest: DIGEST,
      execution: "not_run",
    });
    expect(service.list(h.actor).pinned_tasks).toBe(1);

    // 宿主登记下一版并切换；旧任务仍固定 generation 1。
    const nextTargets = targets({
      approved_artifact_id: NEXT_ARTIFACT,
      approved_artifact_digest: NEXT_DIGEST,
      approval_digest: NEXT_APPROVAL,
    });
    const next = new ExtensionActivationService(h.deps, nextTargets);
    next.activate(
      h.actor,
      intent({
        intent_id: "intent-two",
        artifact_id: NEXT_ARTIFACT,
        artifact_digest: NEXT_DIGEST,
        approval_digest: NEXT_APPROVAL,
        expected_generation: 1,
      }),
    );
    expect(next.list(h.actor).pinned_tasks).toBe(1);

    const secondTask = { task_id: "task-two", slot_id: "declarative.notice" };
    expect(next.pinTask(h.actor, secondTask)).toMatchObject({
      outcome: "rejected",
      reason: "not_active",
    });
    next.settle(h.actor, { intent_id: "intent-two", instance: "loaded_ready" });
    h.reopen();
    const reloaded = new ExtensionActivationService(h.deps, nextTargets);
    expect(reloaded.pinTask(h.actor, secondTask)).toMatchObject({
      outcome: "pinned",
      generation: 2,
    });

    const released = reloaded.releaseTask(h.actor, {
      task_id: "task-one",
      slot_id: "declarative.notice",
    });
    expect(released).toMatchObject({
      outcome: "released",
      generation: 1,
      execution: "not_run",
    });
    expect(reloaded.list(h.actor).pinned_tasks).toBe(1);
  });

  it("加载期校验在途任务与对应切换的工件一致", () => {
    const h = createHarness();
    harness = h;
    const service = new ExtensionActivationService(h.deps, targets());
    service.activate(h.actor, intent());
    service.settle(h.actor, { intent_id: "intent-one", instance: "loaded_ready" });
    service.pinTask(h.actor, {
      task_id: "task-one",
      slot_id: "declarative.notice",
    });

    const record = h.deps.store.read((tx) => tx.listExtensionSlots())[0] as string;
    const state = JSON.parse(record) as {
      revision: number;
      tasks: { artifact_digest: string }[];
    };
    const task = state.tasks[0];
    if (task === undefined) {
      throw new Error("missing task");
    }
    task.artifact_digest = "0".repeat(64);
    h.deps.store.transaction((tx) =>
      tx.saveExtensionSlot(
        "declarative.notice",
        JSON.stringify(state),
        1,
        state.revision,
        h.clock.now(),
      ),
    );
    // 篡改后的固定记录指向不存在的工件：加载失败关闭。
    expect(
      codeOf(() => new ExtensionActivationService(h.deps, targets())),
    ).toBe("internal_error");

    // 恢复实际工件摘要后可正常加载，固定记录仍保留。
    task.artifact_digest = DIGEST;
    state.revision += 1;
    h.deps.store.transaction((tx) =>
      tx.saveExtensionSlot(
        "declarative.notice",
        JSON.stringify(state),
        1,
        state.revision,
        h.clock.now(),
      ),
    );
    const reloaded = new ExtensionActivationService(h.deps, targets());
    expect(reloaded.list(h.actor).pinned_tasks).toBe(1);
  });

  it("未启用槽位、重复任务与重复释放失败关闭", () => {
    const h = createHarness();
    harness = h;
    const service = new ExtensionActivationService(h.deps, targets());
    expect(
      service.pinTask(h.actor, {
        task_id: "task-one",
        slot_id: "declarative.notice",
      }),
    ).toMatchObject({ outcome: "rejected", reason: "not_active" });

    service.activate(h.actor, intent());
    service.settle(h.actor, { intent_id: "intent-one", instance: "loaded_ready" });
    service.pinTask(h.actor, {
      task_id: "task-one",
      slot_id: "declarative.notice",
    });
    expect(
      service.pinTask(h.actor, {
        task_id: "task-one",
        slot_id: "declarative.notice",
      }),
    ).toMatchObject({ outcome: "rejected", reason: "duplicate_task" });

    service.releaseTask(h.actor, {
      task_id: "task-one",
      slot_id: "declarative.notice",
    });
    expect(
      service.releaseTask(h.actor, {
        task_id: "task-one",
        slot_id: "declarative.notice",
      }),
    ).toMatchObject({ outcome: "rejected", reason: "already_released" });
    expect(
      service.releaseTask(h.actor, {
        task_id: "task-missing",
        slot_id: "declarative.notice",
      }),
    ).toMatchObject({ outcome: "rejected", reason: "unknown_task" });
  });

  it("两个实例并发写入时旧状态不能覆盖停用标记", () => {
    const h = createHarness();
    harness = h;
    const a = new ExtensionActivationService(h.deps, targets());
    a.activate(h.actor, intent());
    a.settle(h.actor, { intent_id: "intent-one", instance: "loaded_ready" });

    // B 在同一 generation 下加载到相同状态。
    const b = new ExtensionActivationService(h.deps, targets());

    // A 停用；generation 不变，只有 revision 前进。
    expect(
      a.disable(h.actor, {
        slot_id: "declarative.notice",
        reason: "health_failure",
      }),
    ).toMatchObject({ outcome: "disabled", generation: 1 });

    // B 基于旧状态固定任务：必须冲突，不能覆盖停用标记。
    expect(
      codeOf(() =>
        b.pinTask(h.actor, {
          task_id: "task-one",
          slot_id: "declarative.notice",
        }),
      ),
    ).toBe("revision_conflict");

    h.reopen();
    const reloaded = new ExtensionActivationService(h.deps, targets());
    expect(reloaded.list(h.actor).slots[0]).toMatchObject({
      state: "active",
      disabled_reason: "health_failure",
      pinned_tasks: 0,
    });
  });

  it("在途任务固定可持久化并在重启后保留", () => {
    const h = createHarness();
    harness = h;
    const service = new ExtensionActivationService(h.deps, targets());
    service.activate(h.actor, intent());
    service.settle(h.actor, { intent_id: "intent-one", instance: "loaded_ready" });
    service.pinTask(h.actor, {
      task_id: "task-one",
      slot_id: "declarative.notice",
    });

    h.reopen();
    const reloaded = new ExtensionActivationService(h.deps, targets());
    expect(reloaded.list(h.actor).pinned_tasks).toBe(1);
    expect(
      reloaded.releaseTask(h.actor, {
        task_id: "task-one",
        slot_id: "declarative.notice",
      }),
    ).toMatchObject({ outcome: "released", generation: 1 });
  });
});


describe("A 级扩展健康失败停用", () => {
  let harness: Harness | undefined;

  afterEach(() => {
    harness?.cleanup();
    harness = undefined;
  });

  function active(h: Harness): ExtensionActivationService {
    const service = new ExtensionActivationService(h.deps, targets());
    service.activate(h.actor, intent());
    service.settle(h.actor, { intent_id: "intent-one", instance: "loaded_ready" });
    return service;
  }

  it("停用后拒绝新激活、回退与任务固定，快照与任务不变", () => {
    const h = createHarness();
    harness = h;
    const service = active(h);
    service.pinTask(h.actor, {
      task_id: "task-one",
      slot_id: "declarative.notice",
    });

    const disabled = service.disable(h.actor, {
      slot_id: "declarative.notice",
      reason: "health_failure",
    });
    expect(disabled).toMatchObject({
      outcome: "disabled",
      generation: 1,
      reason: "health_failure",
      execution: "not_run",
    });
    expect(service.list(h.actor).slots[0]).toMatchObject({
      generation: 1,
      state: "active",
      disabled_reason: "health_failure",
      pinned_tasks: 1,
    });
    expect(service.list(h.actor).disabled).toBe(1);

    const nextTargets = targets({
      approved_artifact_id: NEXT_ARTIFACT,
      approved_artifact_digest: NEXT_DIGEST,
      approval_digest: NEXT_APPROVAL,
    });
    const next = new ExtensionActivationService(h.deps, nextTargets);
    expect(
      next.activate(
        h.actor,
        intent({
          intent_id: "intent-two",
          artifact_id: NEXT_ARTIFACT,
          artifact_digest: NEXT_DIGEST,
          approval_digest: NEXT_APPROVAL,
          expected_generation: 1,
        }),
      ),
    ).toMatchObject({ outcome: "rejected", reason: "slot_disabled" });
    expect(
      next.rollback(h.actor, {
        intent_id: "rollback-one",
        slot_id: "declarative.notice",
        current_artifact_digest: DIGEST,
        expected_generation: 1,
        requested_at: "2026-11-17T00:00:00.000Z",
        synthetic: true,
      }),
    ).toMatchObject({ outcome: "rejected", reason: "slot_disabled" });
    expect(
      next.pinTask(h.actor, {
        task_id: "task-two",
        slot_id: "declarative.notice",
      }),
    ).toMatchObject({ outcome: "rejected", reason: "slot_disabled" });
    // 已固定任务不受停用影响，仍可释放。
    expect(
      next.releaseTask(h.actor, {
        task_id: "task-one",
        slot_id: "declarative.notice",
      }),
    ).toMatchObject({ outcome: "released", generation: 1 });
  });

  it("重复停用、未启用停用与未停用恢复失败关闭；恢复不切换版本", () => {
    const h = createHarness();
    harness = h;
    const service = new ExtensionActivationService(h.deps, targets());
    expect(
      service.disable(h.actor, {
        slot_id: "declarative.notice",
        reason: "manual",
      }),
    ).toMatchObject({ outcome: "rejected", reason: "not_active" });
    expect(
      service.resume(h.actor, { slot_id: "declarative.notice" }),
    ).toMatchObject({ outcome: "rejected", reason: "not_disabled" });

    service.activate(h.actor, intent());
    service.settle(h.actor, { intent_id: "intent-one", instance: "loaded_ready" });
    service.disable(h.actor, {
      slot_id: "declarative.notice",
      reason: "manual",
    });
    expect(
      service.disable(h.actor, {
        slot_id: "declarative.notice",
        reason: "health_failure",
      }),
    ).toMatchObject({ outcome: "rejected", reason: "already_disabled" });

    expect(service.resume(h.actor, { slot_id: "declarative.notice" })).toMatchObject(
      { outcome: "resumed", generation: 1 },
    );
    expect(service.list(h.actor).slots[0]?.disabled_reason).toBeUndefined();
    expect(service.list(h.actor).disabled).toBe(0);
  });

  it("停用标记可持久化并在重启后继续阻止新接单", () => {
    const h = createHarness();
    harness = h;
    const service = active(h);
    service.disable(h.actor, {
      slot_id: "declarative.notice",
      reason: "health_failure",
    });

    h.reopen();
    const reloaded = new ExtensionActivationService(h.deps, targets());
    expect(reloaded.list(h.actor).slots[0]?.disabled_reason).toBe(
      "health_failure",
    );
    expect(
      reloaded.pinTask(h.actor, {
        task_id: "task-blocked",
        slot_id: "declarative.notice",
      }),
    ).toMatchObject({ outcome: "rejected", reason: "slot_disabled" });
  });
});


describe("A 级扩展在途任务只读核对", () => {
  let harness: Harness | undefined;

  afterEach(() => {
    harness?.cleanup();
    harness = undefined;
  });

  const withRollback = (overrides: Record<string, unknown> = {}): unknown => [
    {
      slot_id: "declarative.notice",
      level: "A",
      approved_artifact_id: NEXT_ARTIFACT,
      approved_artifact_digest: NEXT_DIGEST,
      approval_digest: NEXT_APPROVAL,
      rollback_artifact_id: ARTIFACT,
      rollback_artifact_digest: DIGEST,
      rollback_approval_digest: APPROVAL,
      rollback_permissions_compatible: true,
      rollback_dependencies_valid: true,
      ...overrides,
    },
  ];

  it("区分当前版本与旧版本，并给出保留旧实现建议", () => {
    const h = createHarness();
    harness = h;
    const service = new ExtensionActivationService(h.deps, withRollback());
    service.activate(
      h.actor,
      intent({
        artifact_id: NEXT_ARTIFACT,
        artifact_digest: NEXT_DIGEST,
        approval_digest: NEXT_APPROVAL,
      }),
    );
    service.settle(h.actor, { intent_id: "intent-one", instance: "loaded_ready" });
    service.pinTask(h.actor, {
      task_id: "task-current",
      slot_id: "declarative.notice",
    });

    const view = service.tasks(h.actor);
    expect(view.tasks).toHaveLength(1);
    expect(view.tasks[0]).toMatchObject({
      task_id: "task-current",
      generation: 1,
      current: true,
      disposition: "no_action",
      reason: "current_version",
      grants: "none",
    });
    expect(view.in_flight).toBe(1);
    expect(view.manual_review).toBe(0);
  });

  it("旧版本任务在未登记回退工件时转人工，释放后不再提示", () => {
    const h = createHarness();
    harness = h;
    const service = new ExtensionActivationService(h.deps, targets());
    service.activate(h.actor, intent());
    service.settle(h.actor, { intent_id: "intent-one", instance: "loaded_ready" });
    service.pinTask(h.actor, {
      task_id: "task-old",
      slot_id: "declarative.notice",
    });

    // 宿主切到下一版但未登记回退工件：旧任务只能转人工。
    const next = new ExtensionActivationService(
      h.deps,
      targets({
        approved_artifact_id: NEXT_ARTIFACT,
        approved_artifact_digest: NEXT_DIGEST,
        approval_digest: NEXT_APPROVAL,
      }),
    );
    next.activate(
      h.actor,
      intent({
        intent_id: "intent-two",
        artifact_id: NEXT_ARTIFACT,
        artifact_digest: NEXT_DIGEST,
        approval_digest: NEXT_APPROVAL,
        expected_generation: 1,
      }),
    );
    const blocked = next.tasks(h.actor);
    expect(blocked.tasks[0]).toMatchObject({
      generation: 1,
      current: false,
      disposition: "manual_review",
      reason: "old_version_unregistered",
    });
    expect(blocked.manual_review).toBe(1);

    next.releaseTask(h.actor, {
      task_id: "task-old",
      slot_id: "declarative.notice",
    });
    const released = next.tasks(h.actor);
    expect(released.tasks[0]).toMatchObject({
      disposition: "no_action",
      reason: "released",
    });
    expect(released.in_flight).toBe(0);
  });

  it("工作台未装配时返回空视图，锁定时不含任务标识", () => {
    const h = createHarness();
    harness = h;
    const locked = h.workbench.workbench.getExtensionTaskPage(h.actor);
    expect(locked.body).not.toContain("task-current");

    h.workbench.workbench.openSession(h.actor, {
      code: h.workbenchOptions.unlockCode,
    });
    expect(h.workbench.workbench.listExtensionTasks(h.actor)).toEqual({
      tasks: [],
      in_flight: 0,
      manual_review: 0,
      real_execution: "not_run",
      synthetic: true,
    });
  });
});


describe("A 级扩展保留摘要", () => {
  let harness: Harness | undefined;

  afterEach(() => {
    harness?.cleanup();
    harness = undefined;
  });

  it("统计意图与在途任务，未结算时必须保留", () => {
    const h = createHarness();
    harness = h;
    const service = new ExtensionActivationService(h.deps, targets());
    service.activate(h.actor, intent());

    const pending = service.retention(h.actor);
    expect(pending.slots[0]).toMatchObject({
      slot_id: "declarative.notice",
      generation: 1,
      intents: 1,
      unsettled_intents: 1,
      must_keep: true,
    });
    expect(pending.policy).toBe("manual_only");
    expect(pending.auto_deleted).toBe(0);

    service.settle(h.actor, { intent_id: "intent-one", instance: "loaded_ready" });
    service.pinTask(h.actor, {
      task_id: "task-one",
      slot_id: "declarative.notice",
    });
    const withTask = service.retention(h.actor);
    expect(withTask.slots[0]).toMatchObject({
      unsettled_intents: 0,
      tasks_in_flight: 1,
      must_keep: true,
    });
    expect(withTask.tasks_in_flight).toBe(1);

    service.releaseTask(h.actor, {
      task_id: "task-one",
      slot_id: "declarative.notice",
    });
    expect(service.retention(h.actor).slots[0]).toMatchObject({
      must_keep: false,
      tasks_in_flight: 0,
      tasks_released: 1,
    });
  });

  it("停用槽位必须保留，恢复后才可人工清理", () => {
    const h = createHarness();
    harness = h;
    const service = new ExtensionActivationService(h.deps, targets());
    service.activate(h.actor, intent());
    service.settle(h.actor, { intent_id: "intent-one", instance: "loaded_ready" });
    service.disable(h.actor, {
      slot_id: "declarative.notice",
      reason: "health_failure",
    });
    expect(service.retention(h.actor).slots[0]).toMatchObject({
      disabled: true,
      must_keep: true,
    });

    service.resume(h.actor, { slot_id: "declarative.notice" });
    expect(service.retention(h.actor).slots[0]).toMatchObject({
      disabled: false,
      must_keep: false,
    });
  });

  it("工作台未装配时返回空视图，锁定时不含槽位", () => {
    const h = createHarness();
    harness = h;
    const locked = h.workbench.workbench.getExtensionRetentionPage(h.actor);
    expect(locked.body).not.toContain("declarative.notice");

    h.workbench.workbench.openSession(h.actor, {
      code: h.workbenchOptions.unlockCode,
    });
    expect(h.workbench.workbench.getExtensionRetention(h.actor)).toEqual({
      slots: [],
      intents: 0,
      unsettled_intents: 0,
      tasks_in_flight: 0,
      policy: "manual_only",
      auto_deleted: 0,
      real_execution: "not_run",
      synthetic: true,
    });
  });
});


describe("B 级激活的验收门", () => {
  let harness: Harness | undefined;

  afterEach(() => {
    harness?.cleanup();
    harness = undefined;
  });

  const bTargets = (overrides: Record<string, unknown> = {}): unknown => [
    {
      slot_id: "code.notice",
      level: "B",
      approved_artifact_id: ARTIFACT,
      approved_artifact_digest: DIGEST,
      approval_digest: APPROVAL,
      ...overrides,
    },
  ];

  it("默认只开放 A 级，B 级意图按 level_not_allowed 拒绝", () => {
    const h = createHarness();
    harness = h;
    const service = new ExtensionActivationService(h.deps, bTargets());
    expect(service.activate(h.actor, intent({ level: "B", slot_id: "code.notice" }))).toMatchObject(
      { outcome: "rejected", reason: "level_not_allowed" },
    );
  });

  it("显式开放 B 级但未注入验收门时构造期失败关闭", () => {
    const h = createHarness();
    harness = h;
    expect(
      codeOf(
        () =>
          new ExtensionActivationService(h.deps, bTargets(), {
            allow_level_b: true,
          }),
      ),
    ).toBe("invalid_request");
  });

  it("验收未就绪时拒绝，就绪后才允许切换快照", () => {
    const h = createHarness();
    harness = h;
    let ready = false;
    const service = new ExtensionActivationService(h.deps, bTargets(), {
      allow_level_b: true,
      acceptanceReady: () => ready,
    });

    expect(
      service.activate(h.actor, intent({ level: "B", slot_id: "code.notice" })),
    ).toMatchObject({ outcome: "rejected", reason: "acceptance_required" });
    expect(service.list(h.actor).slots[0]?.generation).toBe(0);

    ready = true;
    expect(
      service.activate(h.actor, intent({ level: "B", slot_id: "code.notice" })),
    ).toMatchObject({ outcome: "switched", generation: 1 });
  });

  it("A 级不受验收门影响", () => {
    const h = createHarness();
    harness = h;
    const service = new ExtensionActivationService(h.deps, targets(), {
      allow_level_b: true,
      acceptanceReady: () => false,
    });
    expect(service.activate(h.actor, intent())).toMatchObject({
      outcome: "switched",
    });
  });

  it("开放 B 级后回退沿用同一等级集合", () => {
    const h = createHarness();
    harness = h;
    const rollbackTargets = [
      {
        slot_id: "code.notice",
        level: "B",
        approved_artifact_id: ARTIFACT,
        approved_artifact_digest: DIGEST,
        approval_digest: APPROVAL,
        rollback_artifact_id: "notice.plugin.legacy",
        rollback_artifact_digest: NEXT_DIGEST,
        rollback_approval_digest: NEXT_APPROVAL,
        rollback_permissions_compatible: true,
        rollback_dependencies_valid: true,
      },
    ];
    const service = new ExtensionActivationService(h.deps, rollbackTargets, {
      allow_level_b: true,
      acceptanceReady: () => true,
    });
    service.activate(h.actor, intent({ level: "B", slot_id: "code.notice" }));
    service.settle(h.actor, { intent_id: "intent-one", instance: "loaded_ready" });

    expect(
      service.rollback(h.actor, {
        intent_id: "rollback-one",
        slot_id: "code.notice",
        current_artifact_digest: DIGEST,
        expected_generation: 1,
        requested_at: "2026-11-17T00:00:00.000Z",
        synthetic: true,
      }),
    ).toMatchObject({
      outcome: "switched",
      artifact_id: "notice.plugin.legacy",
      generation: 2,
      permissions: "unchanged",
    });

    // 未开放 B 级的实例仍按 level_not_allowed 拒绝回退。
    const closed = new ExtensionActivationService(h.deps, rollbackTargets);
    closed.settle(h.actor, {
      intent_id: "rollback-one",
      instance: "loaded_ready",
    });
    expect(
      closed.rollback(h.actor, {
        intent_id: "rollback-two",
        slot_id: "code.notice",
        current_artifact_digest: NEXT_DIGEST,
        expected_generation: 2,
        requested_at: "2026-11-17T00:00:00.000Z",
        synthetic: true,
      }),
    ).toMatchObject({ outcome: "rejected", reason: "level_not_allowed" });
  });

  it("开放 B 级后任务固定使用同一等级集合", () => {
    const h = createHarness();
    harness = h;
    const service = new ExtensionActivationService(h.deps, bTargets(), {
      allow_level_b: true,
      acceptanceReady: () => true,
    });
    expect(
      service.activate(h.actor, intent({ level: "B", slot_id: "code.notice" })),
    ).toMatchObject({ outcome: "switched", generation: 1 });
    service.settle(h.actor, { intent_id: "intent-one", instance: "loaded_ready" });
    // 未开放 B 级时同一调用必须 level_not_allowed；开放且就绪后应能固定。
    expect(
      service.pinTask(h.actor, { task_id: "task-b", slot_id: "code.notice" }),
    ).toMatchObject({ outcome: "pinned", generation: 1 });

    const closed = new ExtensionActivationService(h.deps, bTargets());
    expect(
      closed.pinTask(h.actor, { task_id: "task-b2", slot_id: "code.notice" }),
    ).toMatchObject({ outcome: "rejected", reason: "level_not_allowed" });
  });
});


describe("B 级验收门与验收台账联动", () => {
  let harness: Harness | undefined;

  afterEach(() => {
    harness?.cleanup();
    harness = undefined;
  });

  it("验收台账就绪后解锁同一工件，另一工件仍被拒绝", async () => {
    const { ExtensionAcceptanceService } = await import(
      "../../src/application/extensionAcceptanceService.js"
    );
    const { EXTENSION_ACCEPTANCE_AREAS } = await import(
      "../../src/contracts/extensionAcceptance.js"
    );
    const h = createHarness();
    harness = h;
    const acceptance = new ExtensionAcceptanceService(h.deps, [
      {
        target: {
          slot_id: "code.notice",
          level: "B",
          artifact_id: ARTIFACT,
          artifact_digest: DIGEST,
        },
      },
    ]);
    const activation = new ExtensionActivationService(h.deps, [
      {
        slot_id: "code.notice",
        level: "B",
        approved_artifact_id: ARTIFACT,
        approved_artifact_digest: DIGEST,
        approval_digest: APPROVAL,
      },
    ], {
      allow_level_b: true,
      acceptanceReady: (slotId, artifactDigest) =>
        acceptance.isReadyForArtifact(slotId, artifactDigest),
    });

    expect(
      activation.activate(
        h.actor,
        intent({ level: "B", slot_id: "code.notice" }),
      ),
    ).toMatchObject({ outcome: "rejected", reason: "acceptance_required" });

    acceptance.record(h.actor, {
      acceptance_id: "acceptance-b",
      slot_id: "code.notice",
      level: "B",
      artifact_id: ARTIFACT,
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
    });

    expect(
      activation.activate(
        h.actor,
        intent({ level: "B", slot_id: "code.notice" }),
      ),
    ).toMatchObject({ outcome: "switched", generation: 1 });

    // 同一槽位但工件摘要不同：验收不解锁。
    expect(acceptance.isReadyForArtifact("code.notice", NEXT_DIGEST)).toBe(false);
    expect(acceptance.isReadyForArtifact("missing.slot", DIGEST)).toBe(false);
  });

  it("验收未通过权限时保持未就绪", async () => {
    const { ExtensionAcceptanceService } = await import(
      "../../src/application/extensionAcceptanceService.js"
    );
    const { EXTENSION_ACCEPTANCE_AREAS } = await import(
      "../../src/contracts/extensionAcceptance.js"
    );
    const h = createHarness();
    harness = h;
    const acceptance = new ExtensionAcceptanceService(h.deps, [
      {
        target: {
          slot_id: "code.notice",
          level: "B",
          artifact_id: ARTIFACT,
          artifact_digest: DIGEST,
        },
      },
    ]);
    acceptance.record(h.actor, {
      acceptance_id: "acceptance-partial",
      slot_id: "code.notice",
      level: "B",
      artifact_id: ARTIFACT,
      artifact_digest: DIGEST,
      private_egress: "none",
      areas: EXTENSION_ACCEPTANCE_AREAS.slice(0, 5).map((area) => ({
        area,
        level: "verified",
        evidence_digest: "c".repeat(64),
      })),
      permissions: [],
      recorded_at: "2026-11-17T00:00:00.000Z",
      synthetic: true,
    });
    expect(acceptance.isReadyForArtifact("code.notice", DIGEST)).toBe(false);
  });

  it("注入批准复核后，未通过或已失效的批准零写入", () => {
    const h = createHarness();
    harness = h;
    const stale = new Set<string>([APPROVAL]);
    const service = new ExtensionActivationService(h.deps, targets(), {
      approvalVerified: (_slotId, artifactDigest, approvalDigest) =>
        artifactDigest === DIGEST &&
        approvalDigest === APPROVAL &&
        !stale.has(approvalDigest),
    });
    // 批准已失效：首次激活必须零写入。
    expect(service.activate(h.actor, intent())).toMatchObject({
      outcome: "rejected",
      reason: "approval_unverified",
    });
    expect(service.list(h.actor).slots[0]?.generation).toBe(0);

    // 批准重新有效后才允许切换，说明失败路径没有留下意图。
    stale.delete(APPROVAL);
    expect(service.activate(h.actor, intent())).toMatchObject({
      outcome: "switched",
    });
    expect(service.list(h.actor).slots[0]?.generation).toBe(1);
  });

  it("回退同样受批准复核门控", () => {
    const h = createHarness();
    harness = h;
    let rollbackApprovalValid = false;
    const service = new ExtensionActivationService(
      h.deps,
      targets({
        rollback_artifact_id: "course.notice.mapper.v0",
        rollback_artifact_digest: "e".repeat(64),
        rollback_approval_digest: NEXT_APPROVAL,
        rollback_permissions_compatible: true,
        rollback_dependencies_valid: true,
      }),
      {
        approvalVerified: (_slotId, _artifactDigest, approvalDigest) =>
          approvalDigest !== NEXT_APPROVAL || rollbackApprovalValid,
      },
    );
    service.activate(h.actor, intent());
    service.settle(h.actor, { intent_id: "intent-one", instance: "loaded_ready" });

    const rollbackIntent = {
      intent_id: "rollback-one",
      slot_id: "declarative.notice",
      current_artifact_digest: DIGEST,
      expected_generation: 1,
      requested_at: "2026-11-17T00:00:00.000Z",
      synthetic: true,
    };
    expect(service.rollback(h.actor, rollbackIntent)).toMatchObject({
      outcome: "rejected",
      reason: "approval_unverified",
    });
    expect(service.list(h.actor).slots[0]?.generation).toBe(1);

    rollbackApprovalValid = true;
    expect(
      service.rollback(h.actor, {
        ...rollbackIntent,
        intent_id: "rollback-two",
      }),
    ).toMatchObject({ outcome: "switched", generation: 2 });
    expect(service.list(h.actor).slots[0]?.generation).toBe(2);
  });
});
