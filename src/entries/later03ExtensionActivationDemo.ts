/**
 * LATER-03 切片 1 L0 演示：A 级扩展槽位激活与崩溃窗口结算。
 *
 * 只使用临时私有库、合成槽位与合成意图；不安装工件、不启动实例、
 * 不执行扩展。输出只含标识、generation、阶段与固定原因。
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DEFAULT_STORE_LIMITS,
  type LocalWorkbenchActor,
} from "../contracts/common.js";
import { isAppError } from "../contracts/errors.js";
import { ExtensionActivationService } from "../application/extensionActivationService.js";
import { CryptoIdGenerator } from "../infrastructure/cryptoIds.js";
import { openPrivateDomainStore } from "../infrastructure/sqlite/domainStore.js";
import { JsonLineSafeLogger } from "../ports/logger.js";

const ACTOR: LocalWorkbenchActor = {
  actor_id: "demo-later03-workbench",
  surface: "local_workbench",
  verified: true,
};

const TARGETS = [
  {
    slot_id: "declarative.notice",
    level: "A",
    approved_artifact_id: "course.notice.mapper",
    approved_artifact_digest: "a".repeat(64),
    approval_digest: "c".repeat(64),
    rollback_artifact_id: "course.notice.mapper.legacy",
    rollback_artifact_digest: "e".repeat(64),
    rollback_approval_digest: "f".repeat(64),
    rollback_permissions_compatible: true,
    rollback_dependencies_valid: true,
  },
  {
    slot_id: "declarative.calendar",
    level: "B",
    approved_artifact_id: "calendar.adapter",
    approved_artifact_digest: "b".repeat(64),
    approval_digest: "d".repeat(64),
  },
];

class DemoClock {
  now(): string {
    return "2026-11-17T09:00:00.000Z";
  }
}

function line(step: string, detail: string): void {
  process.stdout.write(`${step}: ${detail}\n`);
}

function main(): void {
  const root = mkdtempSync(join(tmpdir(), "pi-personal-agent-later03-"));
  const logger = new JsonLineSafeLogger({
    sink: (value) => process.stdout.write(`${value}\n`),
  });
  const store = openPrivateDomainStore({
    dataRoot: root,
    clock: new DemoClock(),
    logger,
    limits: DEFAULT_STORE_LIMITS,
  });
  try {
    const service = new ExtensionActivationService(
      {
        store,
        clock: new DemoClock(),
        ids: new CryptoIdGenerator(),
        logger,
        limits: DEFAULT_STORE_LIMITS,
      },
      TARGETS,
    );

    const switched = service.activate(ACTOR, {
      intent_id: "intent-notice-v1",
      slot_id: "declarative.notice",
      level: "A",
      artifact_id: "course.notice.mapper",
      artifact_digest: "a".repeat(64),
      approval_digest: "c".repeat(64),
      expected_generation: 0,
      requested_at: "2026-11-17T09:00:00.000Z",
      synthetic: true,
    });
    line(
      "switched",
      switched.outcome === "switched"
        ? `intent=${switched.intent_id} generation=${switched.previous_generation}->${switched.generation} state=${switched.state} grants=${switched.grants} execution=${switched.execution}`
        : `rejected reason=${switched.reason}`,
    );

    const levelB = service.activate(ACTOR, {
      intent_id: "intent-calendar-v1",
      slot_id: "declarative.calendar",
      level: "B",
      artifact_id: "calendar.adapter",
      artifact_digest: "b".repeat(64),
      approval_digest: "d".repeat(64),
      expected_generation: 0,
      requested_at: "2026-11-17T09:00:00.000Z",
      synthetic: true,
    });
    line(
      "level-rejected",
      levelB.outcome === "rejected"
        ? `slot=${levelB.slot_id} reason=${levelB.reason}`
        : "unexpected",
    );

    const overlap = service.activate(ACTOR, {
      intent_id: "intent-notice-overlap",
      slot_id: "declarative.notice",
      level: "A",
      artifact_id: "course.notice.mapper",
      artifact_digest: "a".repeat(64),
      approval_digest: "c".repeat(64),
      expected_generation: 0,
      requested_at: "2026-11-17T09:00:00.000Z",
      synthetic: true,
    });
    line(
      "pending-blocked",
      overlap.outcome === "rejected"
        ? `reason=${overlap.reason}`
        : "unexpected",
    );

    const absent = service.settle(ACTOR, {
      intent_id: "intent-notice-v1",
      instance: "absent",
    });
    line(
      "settle-absent",
      absent.outcome === "rejected"
        ? `reason=${absent.reason}`
        : `outcome=${absent.outcome} reason=${absent.reason} state=${absent.state}`,
    );

    const ready = service.settle(ACTOR, {
      intent_id: "intent-notice-v1",
      instance: "loaded_ready",
    });
    line(
      "settle-ready",
      ready.outcome === "rejected"
        ? `reason=${ready.reason}`
        : `outcome=${ready.outcome} reason=${ready.reason} state=${ready.state} generation=${ready.generation}`,
    );

    const rolledBack = service.rollback(ACTOR, {
      intent_id: "rollback-notice-legacy",
      slot_id: "declarative.notice",
      current_artifact_digest: "a".repeat(64),
      expected_generation: 1,
      requested_at: "2026-11-17T09:00:00.000Z",
      synthetic: true,
    });
    line(
      "rollback",
      rolledBack.outcome === "switched"
        ? `artifact=${rolledBack.artifact_id} generation=${rolledBack.previous_generation}->${rolledBack.generation} permissions=${rolledBack.permissions} grants=${rolledBack.grants} execution=${rolledBack.execution}`
        : `rejected reason=${rolledBack.reason}`,
    );

    const rollbackSettled = service.settle(ACTOR, {
      intent_id: "rollback-notice-legacy",
      instance: "loaded_ready",
    });
    line(
      "rollback-settled",
      rollbackSettled.outcome === "rejected"
        ? `reason=${rollbackSettled.reason}`
        : `outcome=${rollbackSettled.outcome} state=${rollbackSettled.state}`,
    );

    const staleRollback = service.rollback(ACTOR, {
      intent_id: "rollback-stale",
      slot_id: "declarative.notice",
      current_artifact_digest: "a".repeat(64),
      expected_generation: 2,
      requested_at: "2026-11-17T09:00:00.000Z",
      synthetic: true,
    });
    line(
      "rollback-conflict",
      staleRollback.outcome === "rejected"
        ? `reason=${staleRollback.reason}`
        : "unexpected",
    );

    const pinned = service.pinTask(ACTOR, {
      task_id: "task-notice-legacy",
      slot_id: "declarative.notice",
    });
    line(
      "pin-task",
      pinned.outcome === "pinned"
        ? `task=${pinned.task_id} generation=${pinned.generation} artifact=${pinned.artifact_id} execution=${pinned.execution}`
        : `rejected reason=${pinned.reason}`,
    );

    const released = service.releaseTask(ACTOR, {
      task_id: "task-notice-legacy",
      slot_id: "declarative.notice",
    });
    line(
      "release-task",
      released.outcome === "released"
        ? `task=${released.task_id} generation=${released.generation} execution=${released.execution}`
        : `rejected reason=${released.reason}`,
    );

    const taskView = service.tasks(ACTOR);
    const firstTask = taskView.tasks[0];
    line(
      "task-view",
      `tasks=${taskView.tasks.length} in_flight=${taskView.in_flight} manual_review=${taskView.manual_review} disposition=${firstTask?.disposition ?? "none"} reason=${firstTask?.reason ?? "none"} grants=${firstTask?.grants ?? "none"}`,
    );

    const disabled = service.disable(ACTOR, {
      slot_id: "declarative.notice",
      reason: "health_failure",
    });
    line(
      "disable",
      disabled.outcome === "disabled"
        ? `slot=${disabled.slot_id} generation=${disabled.generation} reason=${disabled.reason} execution=${disabled.execution}`
        : `rejected reason=${disabled.reason}`,
    );

    const blocked = service.pinTask(ACTOR, {
      task_id: "task-after-disable",
      slot_id: "declarative.notice",
    });
    line(
      "disabled-blocked",
      blocked.outcome === "rejected"
        ? `reason=${blocked.reason}`
        : "unexpected",
    );

    const resumed = service.resume(ACTOR, { slot_id: "declarative.notice" });
    line(
      "resume",
      resumed.outcome === "resumed"
        ? `slot=${resumed.slot_id} generation=${resumed.generation} execution=${resumed.execution}`
        : `rejected reason=${resumed.reason}`,
    );

    const retention = service.retention(ACTOR);
    const retentionSlot = retention.slots.find(
      (slot) => slot.slot_id === "declarative.notice",
    );
    line(
      "retention",
      `intents=${retention.intents} unsettled=${retention.unsettled_intents} in_flight=${retention.tasks_in_flight} must_keep=${retentionSlot?.must_keep ?? "none"} policy=${retention.policy} auto_deleted=${retention.auto_deleted}`,
    );

    const recovery = service.recovery(ACTOR);
    const finding = recovery.findings.find(
      (entry) => entry.slot_id === "declarative.notice",
    );
    line(
      "recovery",
      `waiting=${recovery.waiting} manual_review=${recovery.manual_review} action=${finding?.action ?? "none"} reason=${finding?.reason ?? "none"} grants=${finding?.grants ?? "none"}`,
    );

    const view = service.list(ACTOR);
    line(
      "view",
      `slots=${view.slots.length} active=${view.active} pending=${view.pending} manual_review=${view.manual_review} pinned_tasks=${view.pinned_tasks} disabled=${view.disabled} real_execution=${view.real_execution}`,
    );

    // B 级槽位在显式开放并注入验收门后，任务固定必须使用同一等级集合。
    // 用新实例读取最新状态：旧实例持有的 revision 已被前面的写入推进。
    const opened = new ExtensionActivationService(
      {
        store,
        clock: new DemoClock(),
        ids: new CryptoIdGenerator(),
        logger,
        limits: DEFAULT_STORE_LIMITS,
      },
      TARGETS,
      { allow_level_b: true, acceptanceReady: () => true },
    );
    const bSwitch = opened.activate(ACTOR, {
      intent_id: "intent-calendar-v2",
      slot_id: "declarative.calendar",
      level: "B",
      artifact_id: "calendar.adapter",
      artifact_digest: "b".repeat(64),
      approval_digest: "d".repeat(64),
      expected_generation: 0,
      requested_at: "2026-11-17T09:00:00.000Z",
      synthetic: true,
    });
    line(
      "level-b-switched",
      bSwitch.outcome === "switched"
        ? `generation=${bSwitch.previous_generation}->${bSwitch.generation}`
        : `reason=${bSwitch.reason}`,
    );
    opened.settle(ACTOR, {
      intent_id: "intent-calendar-v2",
      instance: "loaded_ready",
    });
    const bPin = opened.pinTask(ACTOR, {
      task_id: "task-calendar",
      slot_id: "declarative.calendar",
    });
    line(
      "level-b-pin",
      bPin.outcome === "pinned"
        ? `task=${bPin.task_id} generation=${bPin.generation}`
        : `reason=${bPin.reason}`,
    );

    const duplicateIntent = (() => {
      try {
        opened.activate(ACTOR, {
          intent_id: "intent-notice-v1",
          slot_id: "declarative.calendar",
          level: "B",
          artifact_id: "calendar.adapter",
          artifact_digest: "b".repeat(64),
          approval_digest: "d".repeat(64),
          expected_generation: 1,
          requested_at: "2026-11-17T09:00:00.000Z",
          synthetic: true,
        });
        return "unexpected";
      } catch (error: unknown) {
        return `code=${isAppError(error) ? error.code : "internal_error"}`;
      }
    })();
    line("intent-cross-slot", duplicateIntent);

    // 快照 generation 与意图历史脱节：加载期必须失败关闭。
    const slotRecord = store.read((tx) => tx.listExtensionSlots());
    const noticeRecord = slotRecord.find((record) =>
      record.includes("declarative.notice"),
    );
    if (noticeRecord === undefined) {
      throw new Error("expected slot record");
    }
    const tampered = JSON.parse(noticeRecord) as Record<string, unknown>;
    const previousGeneration = Number(tampered.generation ?? 0);
    const previousRevision = Number(tampered.revision ?? 0);
    // generation 只前进 1（满足存储的连续性检查），但历史里没有对应意图。
    tampered.generation = previousGeneration + 1;
    store.transaction((tx) =>
      tx.saveExtensionSlot(
        "declarative.notice",
        JSON.stringify(tampered),
        previousGeneration + 1,
        previousRevision,
        new DemoClock().now(),
      ),
    );
    const snapshotDrift = (() => {
      try {
        new ExtensionActivationService(
          {
            store,
            clock: new DemoClock(),
            ids: new CryptoIdGenerator(),
            logger,
            limits: DEFAULT_STORE_LIMITS,
          },
          TARGETS,
        );
        return "unexpected";
      } catch (error: unknown) {
        return `code=${isAppError(error) ? error.code : "internal_error"}`;
      }
    })();
    line("snapshot-drift-blocked", snapshotDrift);
    line(
      "effects",
      "artifacts_installed=0 instances_started=0 extensions_executed=0 permissions_restored=0 approvals=0 migrations=0",
    );
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
}

try {
  main();
} catch (error: unknown) {
  const code = isAppError(error) ? error.code : "internal_error";
  process.stderr.write(`later03_demo_failed: ${code}\n`);
  process.exitCode = 1;
}
