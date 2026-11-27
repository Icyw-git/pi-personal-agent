/**
 * LATER-04 切片 1 L0 演示：B 级扩展逐项验收与就绪视图。
 *
 * 只使用临时私有库、合成槽位与合成验收；不构建、不运行、不启动进程、
 * 不探测网络、不读凭据。C 级只显示宿主审查，不进入验收。
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DEFAULT_STORE_LIMITS,
  type LocalWorkbenchActor,
} from "../contracts/common.js";
import { isAppError } from "../contracts/errors.js";
import { ExtensionAcceptanceService } from "../application/extensionAcceptanceService.js";
import { EXTENSION_ACCEPTANCE_AREAS } from "../contracts/extensionAcceptance.js";
import { describeExtensionAcceptance } from "../domain/extensionAcceptance.js";
import { CryptoIdGenerator } from "../infrastructure/cryptoIds.js";
import { openPrivateDomainStore } from "../infrastructure/sqlite/domainStore.js";
import { JsonLineSafeLogger } from "../ports/logger.js";

const ACTOR: LocalWorkbenchActor = {
  actor_id: "demo-later04-workbench",
  surface: "local_workbench",
  verified: true,
};

const B_DIGEST = "a".repeat(64);
const C_DIGEST = "b".repeat(64);

const TARGETS = [
  {
    target: {
      slot_id: "code.notice",
      level: "B",
      artifact_id: "notice.plugin",
      artifact_digest: B_DIGEST,
    },
  },
  {
    target: {
      slot_id: "host.kernel",
      level: "C",
      artifact_id: "kernel.pack",
      artifact_digest: C_DIGEST,
    },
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
  const root = mkdtempSync(join(tmpdir(), "pi-personal-agent-later04-"));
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
    const service = new ExtensionAcceptanceService(
      {
        store,
        clock: new DemoClock(),
        ids: new CryptoIdGenerator(),
        logger,
        limits: DEFAULT_STORE_LIMITS,
      },
      TARGETS,
    );

    const accepted = service.record(ACTOR, {
      acceptance_id: "acceptance-notice",
      slot_id: "code.notice",
      level: "B",
      artifact_id: "notice.plugin",
      artifact_digest: B_DIGEST,
      private_egress: "none",
      areas: EXTENSION_ACCEPTANCE_AREAS.map((area) => ({
        area,
        level: "verified" as const,
        evidence_digest: "c".repeat(64),
      })),
      permissions: [
        {
          capability: "notice.map",
          accepted: true,
          evidence_digest: "d".repeat(64),
        },
      ],
      recorded_at: "2026-11-17T10:00:00.000Z",
      synthetic: true,
    });
    line(
      "accepted",
      accepted.outcome === "accepted"
        ? `acceptance=${accepted.acceptance_id} level=${accepted.level} areas=${accepted.verified_areas} permissions=${accepted.accepted_permissions} egress=${accepted.private_egress} approval_surface=${accepted.approval_surface} grants=${accepted.grants} execution=${accepted.execution}`
        : `rejected reason=${accepted.reason}`,
    );

    const hostReview = service.record(ACTOR, {
      acceptance_id: "acceptance-kernel",
      slot_id: "host.kernel",
      level: "C",
      artifact_id: "kernel.pack",
      artifact_digest: C_DIGEST,
      private_egress: "none",
      areas: EXTENSION_ACCEPTANCE_AREAS.map((area) => ({
        area,
        level: "verified" as const,
        evidence_digest: "c".repeat(64),
      })),
      permissions: [],
      recorded_at: "2026-11-17T10:00:00.000Z",
      synthetic: true,
    });
    line(
      "host-review",
      hostReview.outcome === "rejected"
        ? `slot=${hostReview.slot_id} reason=${hostReview.reason}`
        : "unexpected",
    );

    const pendingPermission = service.record(ACTOR, {
      acceptance_id: "acceptance-pending",
      slot_id: "code.notice",
      level: "B",
      artifact_id: "notice.plugin",
      artifact_digest: B_DIGEST,
      private_egress: "none",
      areas: EXTENSION_ACCEPTANCE_AREAS.map((area) => ({
        area,
        level: "verified" as const,
        evidence_digest: "c".repeat(64),
      })),
      permissions: [
        {
          capability: "notice.map",
          accepted: false,
          evidence_digest: "d".repeat(64),
        },
      ],
      recorded_at: "2026-11-17T10:00:00.000Z",
      synthetic: true,
    });
    line(
      "duplicate-blocked",
      pendingPermission.outcome === "rejected"
        ? `reason=${pendingPermission.reason}`
        : "unexpected",
    );

    const view = service.list(ACTOR);
    const bSlot = view.slots.find((slot) => slot.slot_id === "code.notice");
    const cSlot = view.slots.find((slot) => slot.slot_id === "host.kernel");
    line(
      "view",
      `slots=${view.slots.length} ready=${view.ready} pending=${view.pending} host_review=${view.requires_host_review} b_ready=${bSlot?.ready} b_blockers=${(bSlot?.blockers ?? []).join(",") || "none"} c_blockers=${(cSlot?.blockers ?? []).join(",")} approval_surface=${bSlot?.approval_surface} real_execution=${view.real_execution}`,
    );

    // 缺项与等级不足必须分开：只声明一类且等级不足时两种原因都出现，
    // 只缺项时不应误报等级不足。
    const missingOnly = describeExtensionAcceptance(
      TARGETS[0]!.target as never,
      {
        acceptance_id: "acceptance-partial",
        slot_id: "code.notice",
        level: "B",
        artifact_id: "notice.plugin",
        artifact_digest: B_DIGEST,
        private_egress: "none",
        areas: [
          {
            area: "filesystem",
            level: "verified",
            evidence_digest: "c".repeat(64),
          },
        ],
        permissions: [],
        recorded_at: "2026-11-17T10:00:00.000Z",
        synthetic: true,
      } as never,
    );
    line(
      "blockers-split",
      `missing_only=${missingOnly.blockers.join(",") || "none"}`,
    );

    // 篡改持久记录：加载期必须重跑域校验，不能直接把就绪视图变成 true。
    store.transaction((tx) =>
      tx.saveExtensionAcceptance(
        "code.notice",
        JSON.stringify({
          target: {
            slot_id: "code.notice",
            level: "B",
            artifact_id: "notice.plugin",
            artifact_digest: B_DIGEST,
          },
          acceptance: {
            acceptance_id: "acceptance-notice",
            slot_id: "code.notice",
            level: "B",
            artifact_id: "notice.plugin",
            artifact_digest: B_DIGEST,
            private_egress: "none",
            areas: [
              {
                area: "filesystem",
                level: "declared",
                evidence_digest: "c".repeat(64),
              },
            ],
            permissions: [],
            recorded_at: "2026-11-17T10:00:00.000Z",
            synthetic: true,
          },
        }),
        new DemoClock().now(),
      ),
    );
    const tamperLoad = (() => {
      try {
        new ExtensionAcceptanceService(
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
    line("tamper-blocked", tamperLoad);
    line(
      "effects",
      "builds=0 processes_started=0 network_probes=0 credentials_read=0 activations=0 approvals=0",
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
  process.stderr.write(`later04_demo_failed: ${code}\n`);
  process.exitCode = 1;
}
