/**
 * S1 切片 4 L0 演示：工作区补丁应用日志与恢复/回退判定。
 *
 * 只使用合成批次与摘要；不替换文件、不操作 git、不读写用户工作区。
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DEFAULT_STORE_LIMITS,
  type LocalWorkbenchActor,
} from "../contracts/common.js";
import { isAppError } from "../contracts/errors.js";
import { WorkspacePatchService } from "../application/workspacePatchService.js";
import { CryptoIdGenerator } from "../infrastructure/cryptoIds.js";
import { openPrivateDomainStore } from "../infrastructure/sqlite/domainStore.js";
import { JsonLineSafeLogger } from "../ports/logger.js";

const ACTOR: LocalWorkbenchActor = {
  actor_id: "demo-s1-patch-workbench",
  surface: "local_workbench",
  verified: true,
};

const BEFORE = "a".repeat(64);
const AFTER = "b".repeat(64);
const OTHER = "c".repeat(64);

const BATCHES = [
  {
    batch_id: "batch-ready",
    approval_digest: "d".repeat(64),
    policy_digest: "e".repeat(64),
    baseline_digest: "f".repeat(64),
    state: "prepared",
    files: [
      {
        path: "src/a.ts",
        exists_before: true,
        before_digest: BEFORE,
        after_digest: AFTER,
        state: "pending",
      },
    ],
    recorded_at: "2026-11-17T12:00:00.000Z",
    synthetic: true,
  },

  {
    batch_id: "batch-one",
    approval_digest: "d".repeat(64),
    policy_digest: "e".repeat(64),
    baseline_digest: "f".repeat(64),
    state: "prepared",
    files: [
      {
        path: "src/a.ts",
        exists_before: true,
        before_digest: BEFORE,
        after_digest: AFTER,
        state: "pending",
      },
      {
        path: "src/new.ts",
        exists_before: false,
        after_digest: AFTER,
        state: "pending",
      },
    ],
    recorded_at: "2026-11-17T12:00:00.000Z",
    synthetic: true,
  },
  {
    batch_id: "batch-stale",
    approval_digest: "d".repeat(64),
    policy_digest: "e".repeat(64),
    baseline_digest: "f".repeat(64),
    state: "interrupted",
    files: [
      {
        path: "src/a.ts",
        exists_before: true,
        before_digest: BEFORE,
        after_digest: AFTER,
        state: "pending",
      },
    ],
    recorded_at: "2026-11-17T12:00:00.000Z",
    synthetic: true,
  },
  {
    batch_id: "batch-done",
    approval_digest: "d".repeat(64),
    policy_digest: "e".repeat(64),
    baseline_digest: "f".repeat(64),
    state: "applied",
    files: [
      {
        path: "src/a.ts",
        exists_before: true,
        before_digest: BEFORE,
        after_digest: AFTER,
        state: "applied",
      },
    ],
    recorded_at: "2026-11-17T12:00:00.000Z",
    synthetic: true,
  },
];

class DemoClock {
  now(): string {
    return "2026-11-17T12:00:00.000Z";
  }
}

function line(step: string, detail: string): void {
  process.stdout.write(`${step}: ${detail}\n`);
}

function main(): void {
  const root = mkdtempSync(join(tmpdir(), "pi-personal-agent-s1-patch-"));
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
    const service = new WorkspacePatchService(
      {
        store,
        clock: new DemoClock(),
        ids: new CryptoIdGenerator(),
        logger,
        limits: DEFAULT_STORE_LIMITS,
      },
      BATCHES,
    );

    const prepared = service.prepare(ACTOR, {
      batch_id: "batch-prepared",
      approval_digest: "d".repeat(64),
      policy_digest: "e".repeat(64),
      baseline_digest: "f".repeat(64),
      files: [
        {
          path: "src/a.ts",
          exists_before: true,
          before_digest: BEFORE,
          after_digest: AFTER,
        },
      ],
    });
    line(
      "prepare",
      prepared.outcome === "rejected"
        ? `reason=${prepared.reason}`
        : `outcome=${prepared.outcome} batch=${prepared.batch_id} files=${prepared.file_count} writes=${prepared.writes} grants=${prepared.grants}`,
    );
    const prepareAgain = service.prepare(ACTOR, {
      batch_id: "batch-prepared",
      approval_digest: "d".repeat(64),
      policy_digest: "e".repeat(64),
      baseline_digest: "f".repeat(64),
      files: [
        {
          path: "src/a.ts",
          exists_before: true,
          before_digest: BEFORE,
          after_digest: AFTER,
        },
      ],
    });
    line(
      "prepare-again",
      prepareAgain.outcome === "rejected"
        ? `reason=${prepareAgain.reason}`
        : "unexpected",
    );

    const notInterrupted = service.recovery(ACTOR, {
      batch_id: "batch-prepared",
      observations: [{ path: "src/a.ts", digest: BEFORE }],
    });
    line(
      "recovery-not-interrupted",
      `state=${notInterrupted.state} files=${notInterrupted.files.length} reapply=${notInterrupted.reapply}`,
    );

    const duplicateObservation = (() => {
      try {
        service.recovery(ACTOR, {
          batch_id: "batch-one",
          observations: [
            { path: "src/a.ts", digest: BEFORE },
            { path: "src/a.ts", digest: AFTER },
          ],
        });
        return "unexpected";
      } catch (error: unknown) {
        return `code=${isAppError(error) ? error.code : "internal_error"}`;
      }
    })();
    line("observation-duplicate", duplicateObservation);

    const preflight = service.preflight(ACTOR, {
      batch_id: "batch-ready",
      approval_digest: "d".repeat(64),
      policy_digest: "e".repeat(64),
      baseline_digest: "f".repeat(64),
      observations: [
        { path: "src/a.ts", digest: OTHER },
      ],
    });
    line(
      "preflight",
      `outcome=${preflight.outcome} reason=${preflight.reason ?? "none"} conflicts=${preflight.conflicts.join(",") || "none"} writes=${preflight.writes} grants=${preflight.grants}`,
    );

    const preflightReady = service.preflight(ACTOR, {
      batch_id: "batch-ready",
      approval_digest: "d".repeat(64),
      policy_digest: "e".repeat(64),
      baseline_digest: "f".repeat(64),
      observations: [{ path: "src/a.ts", digest: BEFORE }],
    });
    line(
      "preflight-ready",
      `outcome=${preflightReady.outcome} conflicts=${preflightReady.conflicts.join(",") || "none"} writes=${preflightReady.writes} grants=${preflightReady.grants}`,
    );

    const mismatched = service.stageFile(ACTOR, {
      batch_id: "batch-prepared",
      path: "src/a.ts",
      observed_digest: BEFORE,
    });
    line(
      "stage-mismatch",
      mismatched.outcome === "rejected"
        ? `reason=${mismatched.reason}`
        : "unexpected",
    );

    const staged = service.stageFile(ACTOR, {
      batch_id: "batch-one",
      path: "src/a.ts",
      observed_digest: AFTER,
    });
    line(
      "stage",
      staged.outcome === "rejected"
        ? `reason=${staged.reason}`
        : `outcome=${staged.outcome} applied=${staged.applied_files} pending=${staged.pending_files} real_execution=${staged.real_execution}`,
    );

    const regression = service.stageFile(ACTOR, {
      batch_id: "batch-one",
      path: "src/a.ts",
      observed_digest: AFTER,
    });
    line(
      "stage-regression",
      regression.outcome === "rejected"
        ? `reason=${regression.reason}`
        : "unexpected",
    );

    const interrupted = service.interrupt(ACTOR, {
      batch_id: "batch-one",
      reason: "external_edit",
    });
    line(
      "interrupt",
      interrupted.outcome === "rejected"
        ? `reason=${interrupted.reason}`
        : `outcome=${interrupted.outcome} reason=${interrupted.reason} applied=${interrupted.applied_files} pending=${interrupted.pending_files} reapply=${interrupted.reapply}`,
    );

    const blockedAfterInterrupt = service.stageFile(ACTOR, {
      batch_id: "batch-one",
      path: "src/new.ts",
      observed_digest: AFTER,
    });
    line(
      "interrupt-blocked",
      blockedAfterInterrupt.outcome === "rejected"
        ? `reason=${blockedAfterInterrupt.reason}`
        : "unexpected",
    );

    const recovery = service.recovery(ACTOR, {
      batch_id: "batch-one",
      observations: [
        { path: "src/a.ts", digest: AFTER },
        { path: "src/new.ts", digest: OTHER },
      ],
    });
    line(
      "recovery",
      `state=${recovery.state} applied=${recovery.applied} not_applied=${recovery.not_applied} modified=${recovery.modified} unknown=${recovery.unknown} reapply=${recovery.reapply} grants=${recovery.grants}`,
    );

    const partialRecovery = service.recovery(ACTOR, {
      batch_id: "batch-one",
      observations: [{ path: "src/a.ts", digest: AFTER }],
    });
    line(
      "recovery-incomplete",
      `applied=${partialRecovery.applied} unknown=${partialRecovery.unknown} states=${partialRecovery.files.map((file) => file.state).join(",")}`,
    );
    const incompleteRollback = service.rollback(ACTOR, {
      batch_id: "batch-one",
      observations: [{ path: "src/a.ts", digest: AFTER }],
    });
    line(
      "rollback-incomplete",
      incompleteRollback.outcome === "rejected"
        ? `reason=${incompleteRollback.reason}`
        : "unexpected",
    );

    const appliedInterrupt = service.interrupt(ACTOR, {
      batch_id: "batch-done",
      reason: "host_shutdown",
    });
    line(
      "interrupt-applied-blocked",
      appliedInterrupt.outcome === "rejected"
        ? `reason=${appliedInterrupt.reason}`
        : "unexpected",
    );

    const interruptAfterRollback = (() => {
      // 先回退 batch-prepared，再尝试标成中断：回退结论应阻止后者。
      service.rollback(ACTOR, {
        batch_id: "batch-prepared",
        observations: [{ path: "src/a.ts", digest: AFTER }],
      });
      const result = service.interrupt(ACTOR, {
        batch_id: "batch-prepared",
        reason: "host_shutdown",
      });
      return result.outcome === "rejected"
        ? `reason=${result.reason}`
        : "unexpected";
    })();
    line("interrupt-after-rollback", interruptAfterRollback);

    const resolveAfterRollback = (() => {
      const result = service.resolve(ACTOR, {
        batch_id: "batch-prepared",
        action: "abandon",
        approval_digest: "d".repeat(64),
        policy_digest: "e".repeat(64),
      });
      return result.outcome === "rejected"
        ? `reason=${result.reason}`
        : "unexpected";
    })();
    line("resolve-after-rollback", resolveAfterRollback);

    const resolved = service.resolve(ACTOR, {
      batch_id: "batch-one",
      action: "manual_review",
      approval_digest: "d".repeat(64),
      policy_digest: "e".repeat(64),
    });
    line(
      "resolve",
      resolved.outcome === "rejected"
        ? `reason=${resolved.reason}`
        : `action=${resolved.action} reapproval_required=${resolved.reapproval_required} grants=${resolved.grants} real_execution=${resolved.real_execution}`,
    );

    const staleResolve = service.resolve(ACTOR, {
      batch_id: "batch-one",
      action: "require_reapproval",
      approval_digest: "9".repeat(64),
      policy_digest: "e".repeat(64),
    });
    line(
      "resolve-again",
      staleResolve.outcome === "rejected"
        ? `reason=${staleResolve.reason}`
        : "unexpected",
    );

    const resolvedView = service.get(ACTOR, { batch_id: "batch-one" });
    line(
      "resolve-view",
      `action=${resolvedView.resolution_action ?? "none"} reapproval_required=${resolvedView.reapproval_required ?? false}`,
    );

    const stale = service.resolve(ACTOR, {
      batch_id: "batch-stale",
      action: "require_reapproval",
      approval_digest: "9".repeat(64),
      policy_digest: "e".repeat(64),
    });
    line(
      "resolve-stale",
      stale.outcome === "rejected"
        ? `reason=${stale.reason}`
        : `action=${stale.action} reapproval_required=${stale.reapproval_required}`,
    );

    const rollback = service.rollback(ACTOR, {
      batch_id: "batch-one",
      observations: [
        { path: "src/a.ts", digest: OTHER },
        { path: "src/new.ts", digest: AFTER },
      ],
    });
    line(
      "rollback",
      rollback.outcome === "rejected"
        ? `reason=${rollback.reason}`
        : `outcome=${rollback.outcome} restore=${rollback.restore.join(",")} keep=${rollback.keep_modified.join(",")} not_applied=${rollback.not_applied.join(",") || "none"} git=${rollback.git_operations}`,
    );

    const rollbackAgain = service.rollback(ACTOR, {
      batch_id: "batch-one",
      observations: [
        { path: "src/a.ts", digest: OTHER },
        { path: "src/new.ts", digest: AFTER },
      ],
    });
    line(
      "rollback-again",
      rollbackAgain.outcome === "rejected"
        ? `reason=${rollbackAgain.reason}`
        : "unexpected",
    );

    const rollbackView = service.get(ACTOR, { batch_id: "batch-one" });
    line(
      "rollback-view",
      `state=${rollbackView.rollback_state ?? "none"} restore=${rollbackView.rollback_restore ?? 0} keep=${rollbackView.rollback_keep ?? 0} not_applied=${rollbackView.rollback_not_applied ?? 0} git_operations=0`,
    );

    const stageAfterRollback = service.stageFile(ACTOR, {
      batch_id: "batch-one",
      path: "src/new.ts",
      observed_digest: AFTER,
    });
    line(
      "stage-after-rollback",
      stageAfterRollback.outcome === "rejected"
        ? `reason=${stageAfterRollback.reason}`
        : "unexpected",
    );

    const view = service.list(ACTOR);
    line(
      "view",
      `total=${view.total} applied=${view.applied} interrupted=${view.interrupted} real_execution=${view.real_execution}`,
    );
    line(
      "effects",
      "files_replaced=0 bytes_written=0 git_operations=0 index_touched=0 preflight_writes=0",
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
  process.stderr.write(`s1_patch_demo_failed: ${code}\n`);
  process.exitCode = 1;
}
