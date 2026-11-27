/**
 * LATER-05 切片 4 L0 演示：云草稿映射登记。
 *
 * 只使用合成绑定与声明；不调用远端 API、不创建/更新/删除远端草稿、
 * 不读取正文、不接触凭据。
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DEFAULT_STORE_LIMITS,
  type LocalWorkbenchActor,
} from "../contracts/common.js";
import { isAppError } from "../contracts/errors.js";
import {
  CloudDraftService,
  type CloudDraftBindingSource,
} from "../application/cloudDraftService.js";
import { CryptoIdGenerator } from "../infrastructure/cryptoIds.js";
import { openPrivateDomainStore } from "../infrastructure/sqlite/domainStore.js";
import { JsonLineSafeLogger } from "../ports/logger.js";

const ACTOR: LocalWorkbenchActor = {
  actor_id: "demo-later05-cloud-workbench",
  surface: "local_workbench",
  verified: true,
};

const LOCAL = "a".repeat(64);
const REMOTE_REF = "b".repeat(64);

const BINDINGS = [
  {
    local_draft_id: "draft-one",
    account_ref: "account-one",
    local_revision: 2,
    local_content_digest: LOCAL,
  },
];

const BINDING_SOURCE: CloudDraftBindingSource = {
  get: (localDraftId) =>
    BINDINGS.find((binding) => binding.local_draft_id === localDraftId),
};

class DemoClock {
  now(): string {
    return "2026-11-17T11:30:00.000Z";
  }
}

function line(step: string, detail: string): void {
  process.stdout.write(`${step}: ${detail}\n`);
}

function main(): void {
  const root = mkdtempSync(join(tmpdir(), "pi-personal-agent-later05-cloud-"));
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
    const deps = {
      store,
      clock: new DemoClock(),
      ids: new CryptoIdGenerator(),
      logger,
      limits: DEFAULT_STORE_LIMITS,
    };

    const disabled = new CloudDraftService(deps, BINDING_SOURCE);
    const blocked = disabled.register(ACTOR, {
      cloud_draft_id: "cloud-one",
      local_draft_id: "draft-one",
      account_ref: "account-one",
      remote_ref_digest: REMOTE_REF,
      local_revision: 2,
      local_content_digest: LOCAL,
      state: "declared",
      operations: ["create"],
      synthetic: true,
    });
    line(
      "default-disabled",
      blocked.outcome === "rejected"
        ? `reason=${blocked.reason}`
        : "unexpected",
    );

    const service = new CloudDraftService(deps, BINDING_SOURCE, {
      create: true,
      update: false,
      delete: false,
    });
    const accepted = service.register(ACTOR, {
      cloud_draft_id: "cloud-one",
      local_draft_id: "draft-one",
      account_ref: "account-one",
      remote_ref_digest: REMOTE_REF,
      local_revision: 2,
      local_content_digest: LOCAL,
      remote_content_digest: LOCAL,
      state: "confirmed",
      operations: ["create"],
      synthetic: true,
    });
    line(
      "accepted",
      accepted.outcome === "accepted"
        ? `draft=${accepted.cloud_draft_id} local=${accepted.local_draft_id} operations=${accepted.operations.join(",")} remote_writes=${accepted.remote_writes} grants=${accepted.grants} execution=${accepted.execution}`
        : `rejected reason=${accepted.reason}`,
    );

    const deleteBlocked = service.register(ACTOR, {
      cloud_draft_id: "cloud-delete",
      local_draft_id: "draft-one",
      account_ref: "account-one",
      remote_ref_digest: "c".repeat(64),
      local_revision: 2,
      local_content_digest: LOCAL,
      state: "confirmed",
      operations: ["delete"],
      synthetic: true,
    });
    line(
      "delete-blocked",
      deleteBlocked.outcome === "rejected"
        ? `reason=${deleteBlocked.reason}`
        : "unexpected",
    );

    // 开放 update 能力后，未确认的远端草稿仍不能修改。
    const updater = new CloudDraftService(
      deps,
      BINDING_SOURCE,
      { create: true, update: true, delete: false },
    );
    const updateBlocked = updater.register(ACTOR, {
      cloud_draft_id: "cloud-update",
      local_draft_id: "draft-one",
      account_ref: "account-one",
      remote_ref_digest: "5".repeat(64),
      local_revision: 2,
      local_content_digest: LOCAL,
      state: "declared",
      operations: ["update"],
      synthetic: true,
    });
    line(
      "update-blocked",
      updateBlocked.outcome === "rejected"
        ? `reason=${updateBlocked.reason}`
        : "unexpected",
    );

    const drift = service.register(ACTOR, {
      cloud_draft_id: "cloud-drift",
      local_draft_id: "draft-one",
      account_ref: "account-one",
      remote_ref_digest: "d".repeat(64),
      local_revision: 2,
      local_content_digest: LOCAL,
      remote_content_digest: "e".repeat(64),
      state: "confirmed",
      operations: ["create"],
      synthetic: true,
    });
    line(
      "drift-blocked",
      drift.outcome === "rejected" ? `reason=${drift.reason}` : "unexpected",
    );

    const stale = service.register(ACTOR, {
      cloud_draft_id: "cloud-stale",
      local_draft_id: "draft-one",
      account_ref: "account-one",
      remote_ref_digest: "f".repeat(64),
      local_revision: 3,
      local_content_digest: LOCAL,
      state: "declared",
      operations: ["create"],
      synthetic: true,
    });
    line(
      "revision-stale",
      stale.outcome === "rejected" ? `reason=${stale.reason}` : "unexpected",
    );

    // 自报本地摘要等于远端摘要不能绕过漂移判定。
    const selfReported = service.register(ACTOR, {
      cloud_draft_id: "cloud-self",
      local_draft_id: "draft-one",
      account_ref: "account-one",
      remote_ref_digest: "1".repeat(64),
      local_revision: 2,
      local_content_digest: "2".repeat(64),
      remote_content_digest: "2".repeat(64),
      state: "declared",
      operations: ["create"],
      synthetic: true,
    });
    line(
      "local-digest-mismatch",
      selfReported.outcome === "rejected"
        ? `reason=${selfReported.reason}`
        : "unexpected",
    );

    const view = service.list(ACTOR);
    line(
      "view",
      `total=${view.total} confirmed=${view.confirmed} unknown=${view.unknown} drifted=${view.drifted} create=${view.capabilities.create} update=${view.capabilities.update} delete=${view.capabilities.delete} remote_write_supported=${view.remote_write_supported} real_execution=${view.real_execution}`,
    );
    line(
      "effects",
      "remote_calls=0 remote_creates=0 remote_updates=0 remote_deletes=0 body_reads=0 credential_reads=0",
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
  process.stderr.write(`later05_cloud_draft_demo_failed: ${code}\n`);
  process.exitCode = 1;
}
