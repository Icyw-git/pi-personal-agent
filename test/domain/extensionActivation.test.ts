/**
 * LATER-03 / S1-c 切片 1：A 级扩展激活纯规则。
 *
 * 只比较声明、摘要与快照，不安装工件、不启动实例、不执行扩展。
 */

import { describe, expect, it } from "vitest";
import {
  assessExtensionRecovery,
  auditExtensionTasks,
  summarizeExtensionRetention,
  planExtensionActivation,
  planExtensionRollback,
  planExtensionTaskPin,
  settleExtensionActivation,
} from "../../src/domain/extensionActivation.js";
import type {
  ExtensionActivationIntent,
  ExtensionActivationPlan,
  ExtensionActivationRecord,
  ExtensionSlotDeclaration,
} from "../../src/contracts/extensionActivation.js";

const ARTIFACT = "course.notice.mapper";
const NEXT_ARTIFACT = "course.notice.mapper.v2";
const DIGEST = "a".repeat(64);
const NEXT_DIGEST = "b".repeat(64);
const APPROVAL = "c".repeat(64);

function slot(
  overrides: Partial<ExtensionSlotDeclaration> = {},
): ExtensionSlotDeclaration {
  return {
    slot_id: "declarative.notice",
    level: "A",
    generation: 0,
    approved_artifact_id: ARTIFACT,
    approved_artifact_digest: DIGEST,
    approval_digest: APPROVAL,
    ...overrides,
  };
}

function intent(
  overrides: Partial<ExtensionActivationIntent> = {},
): ExtensionActivationIntent {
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

function record(
  overrides: Partial<ExtensionActivationRecord> = {},
): ExtensionActivationRecord {
  return {
    intent_id: "intent-one",
    slot_id: "declarative.notice",
    level: "A",
    artifact_id: ARTIFACT,
    artifact_digest: DIGEST,
    approval_digest: APPROVAL,
    expected_generation: 1,
    target_generation: 2,
    state: "switched",
    recorded_at: "2026-11-17T00:00:00.000Z",
    ...overrides,
  };
}

describe("扩展激活意图纯规则", () => {
  it("接受 A 级意图并派生目标 generation", () => {
    const plan = planExtensionActivation(slot(), intent());
    expect(plan).toMatchObject({
      outcome: "accepted",
      level: "A",
      expected_generation: 0,
      target_generation: 1,
      state: "intent_recorded",
      grants: "switch_snapshot",
      execution: "not_run",
      synthetic: true,
    });
  });

  it("按固定顺序拒绝：槽位→等级→工件→批准→CAS", () => {
    const code = (result: ExtensionActivationPlan): string =>
      result.outcome === "rejected" ? result.reason : "accepted";

    expect(code(planExtensionActivation(slot(), intent({ slot_id: "other" })))).toBe(
      "slot_mismatch",
    );
    expect(
      code(planExtensionActivation(slot({ level: "B" }), intent({ level: "B" }))),
    ).toBe("level_not_allowed");
    expect(
      code(
        planExtensionActivation(
          slot(),
          intent({ artifact_digest: NEXT_DIGEST }),
        ),
      ),
    ).toBe("artifact_mismatch");
    expect(
      code(
        planExtensionActivation(
          slot(),
          intent({ approval_digest: NEXT_DIGEST }),
        ),
      ),
    ).toBe("approval_mismatch");
    expect(
      code(planExtensionActivation(slot(), intent({ expected_generation: 3 }))),
    ).toBe("generation_conflict");
  });

  it("已批准工件已是当前版本时不做无意义切换", () => {
    const current = slot({
      generation: 1,
      current_artifact_id: ARTIFACT,
      current_artifact_digest: DIGEST,
    });
    expect(
      planExtensionActivation(current, intent({ expected_generation: 1 })),
    ).toMatchObject({ outcome: "rejected", reason: "already_current" });
  });

  it("C 级槽位即使声明完整也不开放激活", () => {
    const levelC = slot({ level: "C" });
    expect(
      planExtensionActivation(levelC, intent({ level: "C" })),
    ).toMatchObject({ outcome: "rejected", reason: "level_not_allowed" });
  });
});

describe("扩展激活崩溃窗口结算", () => {
  it("快照未切换时不标 active", () => {
    expect(
      settleExtensionActivation(
        record(),
        { generation: 1, artifact_id: ARTIFACT, artifact_digest: DIGEST },
        "loaded_ready",
      ),
    ).toEqual({ outcome: "not_switched", reason: "snapshot_not_switched" });
  });

  it("快照已切换但实例缺失时保持待恢复", () => {
    expect(
      settleExtensionActivation(
        record(),
        { generation: 2, artifact_id: ARTIFACT, artifact_digest: DIGEST },
        "absent",
      ),
    ).toEqual({ outcome: "switched", reason: "awaiting_instance_ready" });
  });

  it("快照与实例都确认目标工件时才 active", () => {
    expect(
      settleExtensionActivation(
        record(),
        { generation: 2, artifact_id: ARTIFACT, artifact_digest: DIGEST },
        "loaded_ready",
      ),
    ).toEqual({ outcome: "active", reason: "instance_ready" });
  });

  it("其他 generation 视为被取代，不回写旧版本", () => {
    expect(
      settleExtensionActivation(
        record(),
        { generation: 5, artifact_id: ARTIFACT, artifact_digest: DIGEST },
        "loaded_ready",
      ),
    ).toEqual({
      outcome: "superseded",
      reason: "superseded_by_other_generation",
    });
  });

  it("工件缺失/漂移或实例版本无法确认时转人工", () => {
    expect(
      settleExtensionActivation(record(), { generation: 2 }, "loaded_ready"),
    ).toEqual({ outcome: "manual_review", reason: "artifact_missing" });
    expect(
      settleExtensionActivation(
        record(),
        { generation: 2, artifact_id: ARTIFACT, artifact_digest: NEXT_DIGEST },
        "loaded_ready",
      ),
    ).toEqual({ outcome: "manual_review", reason: "artifact_mismatch" });
    expect(
      settleExtensionActivation(
        record(),
        { generation: 2, artifact_id: ARTIFACT, artifact_digest: DIGEST },
        "unknown",
      ),
    ).toEqual({
      outcome: "manual_review",
      reason: "instance_version_unknown",
    });
    expect(
      settleExtensionActivation(
        record(),
        { generation: 2, artifact_id: ARTIFACT, artifact_digest: DIGEST },
        "loaded_other",
      ),
    ).toEqual({
      outcome: "manual_review",
      reason: "instance_version_unknown",
    });
  });

  it("已结算记录不再接受覆盖", () => {
    expect(
      settleExtensionActivation(
        record({ state: "active" }),
        { generation: 2, artifact_id: ARTIFACT, artifact_digest: DIGEST },
        "loaded_ready",
      ),
    ).toEqual({ outcome: "rejected", reason: "already_settled" });
  });
});

describe("扩展精确回退纯规则", () => {
  const binding = {
    slot_id: "declarative.notice",
    level: "A" as const,
    generation: 2,
    current_artifact_digest: NEXT_DIGEST,
    rollback_artifact_id: ARTIFACT,
    rollback_artifact_digest: DIGEST,
    rollback_permissions_compatible: true,
    rollback_dependencies_valid: true,
  };
  const rollbackIntent = {
    intent_id: "rollback-one",
    slot_id: "declarative.notice",
    current_artifact_digest: NEXT_DIGEST,
    expected_generation: 2,
    requested_at: "2026-11-17T00:00:00.000Z",
    synthetic: true as const,
  };

  it("只切回宿主重新登记且权限兼容的旧工件", () => {
    expect(planExtensionRollback(binding, rollbackIntent)).toMatchObject({
      outcome: "switched",
      artifact_id: ARTIFACT,
      artifact_digest: DIGEST,
      previous_generation: 2,
      generation: 3,
      grants: "switch_snapshot",
      permissions: "unchanged",
      execution: "not_run",
    });
  });

  it("未登记回退工件、当前工件不符或未启用时拒绝", () => {
    expect(
      planExtensionRollback(
        { ...binding, rollback_artifact_id: undefined, rollback_artifact_digest: undefined },
        rollbackIntent,
      ),
    ).toMatchObject({ outcome: "rejected", reason: "rollback_not_registered" });
    expect(
      planExtensionRollback(
        { ...binding, current_artifact_digest: DIGEST },
        rollbackIntent,
      ),
    ).toMatchObject({ outcome: "rejected", reason: "current_artifact_mismatch" });
    expect(
      planExtensionRollback(
        { ...binding, generation: 0, current_artifact_digest: undefined },
        rollbackIntent,
      ),
    ).toMatchObject({ outcome: "rejected", reason: "not_active" });
  });

  it("依赖失效或权限扩大时保持禁用，不自动恢复旧权限", () => {
    expect(
      planExtensionRollback(
        { ...binding, rollback_dependencies_valid: false },
        rollbackIntent,
      ),
    ).toMatchObject({ outcome: "rejected", reason: "dependencies_invalid" });
    expect(
      planExtensionRollback(
        { ...binding, rollback_permissions_compatible: false },
        rollbackIntent,
      ),
    ).toMatchObject({ outcome: "rejected", reason: "permissions_incompatible" });
    expect(
      planExtensionRollback(
        { ...binding, rollback_permissions_compatible: undefined },
        rollbackIntent,
      ),
    ).toMatchObject({ outcome: "rejected", reason: "permissions_incompatible" });
  });

  it("B/C 级与 CAS 漂移拒绝", () => {
    expect(
      planExtensionRollback({ ...binding, level: "B" }, rollbackIntent),
    ).toMatchObject({ outcome: "rejected", reason: "level_not_allowed" });
    expect(
      planExtensionRollback(
        { ...binding, generation: 4 },
        rollbackIntent,
      ),
    ).toMatchObject({ outcome: "rejected", reason: "generation_conflict" });
    expect(
      planExtensionRollback(
        { ...binding, slot_id: "other.slot" },
        rollbackIntent,
      ),
    ).toMatchObject({ outcome: "rejected", reason: "slot_mismatch" });
  });
});

describe("扩展崩溃恢复只读核对", () => {
  const base = {
    slot_id: "declarative.notice",
    level: "A" as const,
    generation: 2,
    artifact_id: ARTIFACT,
    artifact_digest: DIGEST,
  };
  const pending = record({
    state: "switched",
    expected_generation: 1,
    target_generation: 2,
  });

  it("无未结算意图时给出 settled 或 no_pending_intent", () => {
    expect(
      assessExtensionRecovery({
        ...base,
        records: [{ ...pending, state: "active" }],
      }),
    ).toMatchObject({ action: "no_action", reason: "settled", grants: "none" });
    expect(assessExtensionRecovery({ ...base, records: [] })).toMatchObject({
      action: "no_action",
      reason: "no_pending_intent",
    });
  });

  it("快照仍为旧 generation 时建议停止新接单", () => {
    expect(
      assessExtensionRecovery({
        ...base,
        generation: 1,
        records: [pending],
      }),
    ).toMatchObject({
      action: "stop_new_work",
      reason: "not_switched",
      intent_id: pending.intent_id,
      expected_generation: 1,
      target_generation: 2,
    });
  });

  it("快照为目标且工件一致时等待结算，其他 generation 转人工", () => {
    expect(assessExtensionRecovery({ ...base, records: [pending] })).toMatchObject(
      { action: "resume_waiting_settlement", reason: "waiting_instance" },
    );
    expect(
      assessExtensionRecovery({ ...base, generation: 5, records: [pending] }),
    ).toMatchObject({ action: "manual_review", reason: "superseded" });
  });

  it("工件缺失或漂移时转人工，不猜测恢复", () => {
    expect(
      assessExtensionRecovery({
        ...base,
        artifact_digest: undefined,
        records: [pending],
      }),
    ).toMatchObject({ action: "manual_review", reason: "artifact_missing" });
    expect(
      assessExtensionRecovery({
        ...base,
        artifact_digest: NEXT_DIGEST,
        records: [pending],
      }),
    ).toMatchObject({ action: "manual_review", reason: "artifact_mismatch" });
  });

  it("§10.1：未结算意图的操作种类随核对结果给出", () => {
    expect(
      assessExtensionRecovery({
        ...base,
        records: [{ ...pending, operation: "rollback" }],
      }),
    ).toMatchObject({
      action: "resume_waiting_settlement",
      pending_operation: "rollback",
    });
    // 旧记录缺省 operation 时不伪造种类。
    expect(
      assessExtensionRecovery({ ...base, records: [pending] }),
    ).not.toHaveProperty("pending_operation");
    // 无未结算意图时不带该字段。
    expect(
      assessExtensionRecovery({
        ...base,
        records: [{ ...pending, state: "active" }],
      }),
    ).not.toHaveProperty("pending_operation");
  });
});

describe("扩展在途任务版本固定", () => {
  const binding = {
    slot_id: "declarative.notice",
    level: "A" as const,
    generation: 2,
    artifact_id: ARTIFACT,
    artifact_digest: DIGEST,
    records: [record({ state: "active", expected_generation: 1, target_generation: 2 })],
    pinned_task_ids: [] as readonly string[],
  };

  it("新任务固定到当前快照", () => {
    expect(
      planExtensionTaskPin(binding, {
        task_id: "task-one",
        slot_id: "declarative.notice",
      }),
    ).toMatchObject({
      outcome: "pinned",
      generation: 2,
      artifact_id: ARTIFACT,
      artifact_digest: DIGEST,
      execution: "not_run",
    });
  });

  it("未启用、重复任务、B/C 级与槽位不符拒绝", () => {
    const pin = (overrides: Record<string, unknown>) => ({
      task_id: "task-one",
      slot_id: "declarative.notice",
      ...overrides,
    });
    expect(
      planExtensionTaskPin(
        { ...binding, generation: 0, artifact_id: undefined, artifact_digest: undefined },
        pin({}),
      ),
    ).toMatchObject({ outcome: "rejected", reason: "not_active" });
    expect(
      planExtensionTaskPin({ ...binding, pinned_task_ids: ["task-one"] }, pin({})),
    ).toMatchObject({ outcome: "rejected", reason: "duplicate_task" });
    expect(
      planExtensionTaskPin({ ...binding, level: "B" }, pin({})),
    ).toMatchObject({ outcome: "rejected", reason: "level_not_allowed" });
    expect(
      planExtensionTaskPin(binding, pin({ slot_id: "other.slot" })),
    ).toMatchObject({ outcome: "rejected", reason: "slot_mismatch" });
  });
});


describe("在途任务只读核对", () => {
  const base = {
    slot_id: "declarative.notice",
    generation: 2,
    artifact_id: NEXT_ARTIFACT,
    artifact_digest: NEXT_DIGEST,
    rollback_artifact_id: ARTIFACT,
    rollback_artifact_digest: DIGEST,
  };
  const currentTask = {
    task_id: "task-current",
    generation: 2,
    artifact_id: NEXT_ARTIFACT,
    artifact_digest: NEXT_DIGEST,
    pinned_at: "2026-11-17T00:00:00.000Z",
  };
  const oldTask = {
    task_id: "task-old",
    generation: 1,
    artifact_id: ARTIFACT,
    artifact_digest: DIGEST,
    pinned_at: "2026-11-17T00:00:00.000Z",
  };

  it("当前版本任务无需处置，已释放任务不再提示", () => {
    const [current, released] = auditExtensionTasks({
      ...base,
      tasks: [
        currentTask,
        { ...oldTask, released_at: "2026-11-17T01:00:00.000Z" },
      ],
    });
    expect(current).toMatchObject({
      current: true,
      disposition: "no_action",
      reason: "current_version",
      grants: "none",
    });
    expect(released).toMatchObject({
      disposition: "no_action",
      reason: "released",
    });
  });

  it("旧版本仍登记为可回退工件时保留旧实现", () => {
    const [task] = auditExtensionTasks({ ...base, tasks: [oldTask] });
    expect(task).toMatchObject({
      current: false,
      generation: 1,
      disposition: "keep_old_version",
      reason: "old_version_available",
    });
  });

  it("旧版本未登记时转人工，不猜测可用性", () => {
    const [unregistered] = auditExtensionTasks({
      ...base,
      rollback_artifact_id: undefined,
      rollback_artifact_digest: undefined,
      tasks: [oldTask],
    });
    expect(unregistered).toMatchObject({
      disposition: "manual_review",
      reason: "old_version_unregistered",
    });
    const [drifted] = auditExtensionTasks({
      ...base,
      tasks: [{ ...oldTask, artifact_digest: "9".repeat(64) }],
    });
    expect(drifted).toMatchObject({
      disposition: "manual_review",
      reason: "old_version_unregistered",
    });
  });
});


describe("扩展保留摘要纯规则", () => {
  const input = {
    slot_id: "declarative.notice",
    level: "A" as const,
    generation: 2,
    artifact_id: NEXT_ARTIFACT,
    artifact_digest: NEXT_DIGEST,
    records: [
      record({ intent_id: "intent-a", state: "active", settled_at: "2026-11-17T01:00:00.000Z" }),
    ],
    tasks: [
      {
        task_id: "task-open",
        generation: 2,
        artifact_id: NEXT_ARTIFACT,
        artifact_digest: NEXT_DIGEST,
        pinned_at: "2026-11-17T02:00:00.000Z",
      },
    ],
  };

  it("在途任务要求必须保留，并给出时间范围", () => {
    const slot = summarizeExtensionRetention(input, false);
    expect(slot).toMatchObject({
      intents: 1,
      unsettled_intents: 0,
      tasks_in_flight: 1,
      tasks_released: 0,
      disabled: false,
      must_keep: true,
      oldest_record_at: "2026-11-17T00:00:00.000Z",
      newest_record_at: "2026-11-17T02:00:00.000Z",
    });
  });

  it("未结算意图与停用标记同样要求保留", () => {
    expect(
      summarizeExtensionRetention(
        { ...input, records: [record({ state: "switched" })], tasks: [] },
        false,
      ),
    ).toMatchObject({ unsettled_intents: 1, must_keep: true });
    expect(
      summarizeExtensionRetention({ ...input, records: [], tasks: [] }, true),
    ).toMatchObject({ disabled: true, must_keep: true });
  });

  it("全部结算且未停用时只标可人工清理，仍不自动删除", () => {
    const slot = summarizeExtensionRetention(
      {
        ...input,
        records: [record({ state: "active", settled_at: "2026-11-17T01:00:00.000Z" })],
        tasks: [
          {
            task_id: "task-done",
            generation: 2,
            artifact_id: NEXT_ARTIFACT,
            artifact_digest: NEXT_DIGEST,
            pinned_at: "2026-11-17T02:00:00.000Z",
            released_at: "2026-11-17T03:00:00.000Z",
          },
        ],
      },
      false,
    );
    expect(slot).toMatchObject({
      must_keep: false,
      tasks_in_flight: 0,
      tasks_released: 1,
    });
  });
});


describe("B 级激活的验收门", () => {
  const slotB = slot({
    slot_id: "code.notice",
    level: "B",
    generation: 1,
    current_artifact_id: "notice.plugin.v0",
    current_artifact_digest: "9".repeat(64),
  });
  const intentB = intent({
    intent_id: "intent-b",
    slot_id: "code.notice",
    level: "B",
    expected_generation: 1,
  });

  it("默认只开放 A 级，B 级 level_not_allowed", () => {
    expect(planExtensionActivation(slotB, intentB)).toMatchObject({
      outcome: "rejected",
      reason: "level_not_allowed",
    });
  });

  it("显式开放 B 级后计划接受并保留 B 级", () => {
    const plan = planExtensionActivation(
      slotB,
      intentB,
      new Set(["A", "B"]),
    );
    expect(plan).toMatchObject({ outcome: "accepted", level: "B" });
  });

  it("回退同样受开放等级约束", () => {
    const binding = {
      slot_id: "code.notice",
      level: "B" as const,
      generation: 2,
      current_artifact_digest: NEXT_DIGEST,
      rollback_artifact_id: ARTIFACT,
      rollback_artifact_digest: DIGEST,
      rollback_permissions_compatible: true,
      rollback_dependencies_valid: true,
    };
    const rollbackIntent = {
      intent_id: "rollback-b",
      slot_id: "code.notice",
      current_artifact_digest: NEXT_DIGEST,
      expected_generation: 2,
      requested_at: "2026-11-17T00:00:00.000Z",
      synthetic: true as const,
    };
    expect(planExtensionRollback(binding, rollbackIntent)).toMatchObject({
      outcome: "rejected",
      reason: "level_not_allowed",
    });
    expect(
      planExtensionRollback(binding, rollbackIntent, new Set(["A", "B"])),
    ).toMatchObject({ outcome: "switched" });
  });
});
