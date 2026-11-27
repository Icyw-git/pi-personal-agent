/**
 * LATER-04 切片 2 L0 演示：C 级人工变更审查。
 *
 * 只使用临时私有库与合成变更；不构建、不部署、不启用、不改权限。
 * 批准只表示“转人工部署”，手机只能预览。
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DEFAULT_STORE_LIMITS,
  type LocalWorkbenchActor,
} from "../contracts/common.js";
import { isAppError } from "../contracts/errors.js";
import { ExtensionChangeService } from "../application/extensionChangeService.js";
import { extensionChangeDigest } from "../domain/extensionChange.js";
import { CryptoIdGenerator } from "../infrastructure/cryptoIds.js";
import { openPrivateDomainStore } from "../infrastructure/sqlite/domainStore.js";
import { JsonLineSafeLogger } from "../ports/logger.js";

const ACTOR: LocalWorkbenchActor = {
  actor_id: "demo-later04-change-workbench",
  surface: "local_workbench",
  verified: true,
};

const CHANGES = [
  {
    change_id: "host-connector-pack",
    kind: "host_code",
    title: "宿主连接器包更新",
    diff_digest: "a".repeat(64),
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
    requested_at: "2026-11-17T10:00:00.000Z",
    synthetic: true,
  },
  {
    change_id: "kernel-policy-update",
    kind: "security_kernel",
    title: "安全内核策略更新",
    diff_digest: "f".repeat(64),
    build_input_digest: "1".repeat(64),
    rollback_digest: "2".repeat(64),
    items: [
      {
        path: "policy.kernel",
        operation: "modified",
        before_digest: "3".repeat(64),
        after_digest: "4".repeat(64),
      },
    ],
    capabilities: [],
    requires_host_restart: true,
    requires_migration: true,
    requested_at: "2026-11-17T10:00:00.000Z",
    synthetic: true,
  },
];

class DemoClock {
  now(): string {
    return "2026-11-17T10:00:00.000Z";
  }
}

function line(step: string, detail: string): void {
  process.stdout.write(`${step}: ${detail}\n`);
}

function main(): void {
  const root = mkdtempSync(join(tmpdir(), "pi-personal-agent-later04-change-"));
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
    const service = new ExtensionChangeService(
      {
        store,
        clock: new DemoClock(),
        ids: new CryptoIdGenerator(),
        logger,
        limits: DEFAULT_STORE_LIMITS,
      },
      CHANGES,
    );

    const first = CHANGES[0]!;
    const decided = service.decide(ACTOR, {
      change_id: first.change_id,
      expected_change_digest: extensionChangeDigest(first as never),
      decision: "approve_for_manual_deploy",
    });
    line(
      "approved",
      decided.outcome === "recorded"
        ? `change=${decided.change_id} decision=${decided.decision} deploy=${decided.deploy} grants=${decided.grants} execution=${decided.execution}`
        : `rejected reason=${decided.reason}`,
    );

    const second = CHANGES[1]!;
    const needsInfo = service.decide(ACTOR, {
      change_id: second.change_id,
      expected_change_digest: extensionChangeDigest(second as never),
      decision: "needs_more_info",
      reason: "insufficient_evidence",
    });
    line(
      "needs-info",
      needsInfo.outcome === "recorded"
        ? `change=${needsInfo.change_id} decision=${needsInfo.decision} reason=${needsInfo.reason ?? "none"} deploy=${needsInfo.deploy}`
        : `rejected reason=${needsInfo.reason}`,
    );

    const stale = service.decide(ACTOR, {
      change_id: first.change_id,
      expected_change_digest: extensionChangeDigest(first as never),
      decision: "approve_for_manual_deploy",
    });
    line(
      "duplicate-blocked",
      stale.outcome === "rejected"
        ? `reason=${stale.reason}`
        : "unexpected",
    );

    const view = service.list(ACTOR);
    line(
      "view",
      `total=${view.total} pending=${view.pending} approved=${view.approved_for_manual_deploy} rejected=${view.rejected} needs_more_info=${view.needs_more_info} approval_surface=${view.approval_surface} real_execution=${view.real_execution}`,
    );

    // 篡改为“批准但带拒绝原因”：加载期必须重跑决定自洽校验。
    store.transaction((tx) =>
      tx.saveExtensionChange(
        first.change_id,
        JSON.stringify({
          change: first,
          review: {
            change_digest: extensionChangeDigest(first as never),
            decision: "approve_for_manual_deploy",
            reason: "manual_reject",
            decided_by: "tampered",
            decided_at: "2026-11-17T00:00:00.000Z",
          },
        }),
        new DemoClock().now(),
      ),
    );
    const tamperLoad = (() => {
      try {
        new ExtensionChangeService(
          {
            store,
            clock: new DemoClock(),
            ids: new CryptoIdGenerator(),
            logger,
            limits: DEFAULT_STORE_LIMITS,
          },
          CHANGES,
        );
        return "unexpected";
      } catch (error: unknown) {
        return `code=${isAppError(error) ? error.code : "internal_error"}`;
      }
    })();
    line("tamper-blocked", tamperLoad);
    line(
      "effects",
      "builds=0 deploys=0 host_restarts=0 migrations=0 permission_changes=0",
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
  process.stderr.write(`later04_change_demo_failed: ${code}\n`);
  process.exitCode = 1;
}
