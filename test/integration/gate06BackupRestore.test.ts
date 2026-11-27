import { fork } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { expect, it, vi } from "vitest";
import { RetentionPlanner } from "../../src/application/retentionPlanner.js";
import { SchedulerService } from "../../src/application/schedulerService.js";
import { createActionCenter, createServices, createWorkbenchServices } from "../../src/application/services.js";
import { R1_CONSENT_VERSION } from "../../src/contracts/common.js";
import type { PersonalFact, SuppressionTombstone } from "../../src/contracts/entities.js";
import { AppError } from "../../src/contracts/errors.js";
import { makeFactId, makeTombstoneId, type PlanId, type TombstoneId } from "../../src/contracts/ids.js";
import { maxFactSourceRevision, suppressFact } from "../../src/domain/fact.js";
import { openPrivateDomainStore, openPrivateDomainStoreReadOnly } from "../../src/infrastructure/sqlite/domainStore.js";
import { createPrivateStoreBackup, stagePrivateStoreBackup, verifyPrivateStoreBackup } from "../../src/infrastructure/sqlite/privateStoreBackup.js";
import { createCheckpointedPrivateStoreBackup, stageCheckpointedPrivateStoreBackup } from "../../src/infrastructure/sqlite/privateStoreCheckpoint.js";
import type { DomainStore, DomainTransaction } from "../../src/ports/domainStore.js";
import { createHarness, TEST_UNLOCK_CODE, type Harness } from "../support/harness.js";

const START = "2026-09-01T00:00:00.000Z";
const PLAN_AT = "2026-12-15T00:00:00.000Z";
const DB_NAME = "private-domain.sqlite";
const SQLITE_BUSY = 5;
const CANARY = "gate06-synthetic-private-canary";
const ACCOUNT = "synthetic_gate06";

function prepare(h: Harness, label: string) {
  return h.actionCenter.actions.prepare(h.actor, {
    account_id: ACCOUNT,
    to: ["gate06@example.test"],
    cc: [],
    bcc: [],
    subject: `合成备份演练 ${label}`,
    body: CANARY,
    thread_id: `synthetic-gate06-${label}`,
    in_reply_to: `<gate06-${label}@example.test>`,
    visibility: "private",
    attachments: [],
    expires_in_ms: 600_000,
  });
}

async function dispatch(h: Harness, label: string) {
  const { view, approval_nonce: nonce } = prepare(h, label);
  const { plan_id, revision } = view.plan;
  const approval = h.actionCenter.actions.approve(h.actor, {
    plan_id,
    expected_revision: revision,
    nonce,
  });
  return h.actionCenter.actions.dispatch(h.actor, {
    plan_id,
    expected_revision: approval.plan_revision + 1,
    approval_id: approval.approval_id,
    nonce,
  });
}

async function seed(h: Harness) {
  h.actionCenter.accounts.connectSynthetic(h.actor, {
    account_id: ACCOUNT,
    subject: "sender@example.test",
    connector_id: "fake-email",
  });
  const candidate = h.services.facts.propose(h.actor, {
    fact_id: "fact_gate06",
    kind: "preference",
    value: CANARY,
    source_trust: "inferred",
    source_revision: 1,
    generation: 1,
    source: { source_id: "synthetic-gate06", source_kind: "model_inferred" },
  });
  const fact = h.services.facts.confirm(h.actor, {
    fact_id: candidate.fact_id,
    expected_revision: candidate.revision,
  });
  const forgotten = h.services.forget.forget(h.actor, {
    target_kind: "fact",
    target_id: fact.fact_id,
    expected_revision: fact.revision,
    mode: "delete_local",
  });
  expect(forgotten.deleted_local).toBe(true);

  h.connector.queueSend({ kind: "throw" });
  const unknown = await dispatch(h, "unknown");
  expect(unknown.plan.execution_state).toBe("unknown");
  expect(unknown.receipt.verification).toBe("inconclusive");

  h.clock.advanceMs(1);
  h.connector.queueSend({ kind: "accepted" });
  h.connector.queueQuery({ kind: "failed", code: "verification_unavailable" });
  const unresolved = await dispatch(h, "unverified");
  expect(unresolved.plan.execution_state).toBe("succeeded");
  expect(unresolved.receipt.verification).toBe("unverified");
  expect(unresolved.receipt.next_reconcile_at).toBeDefined();

  h.clock.advanceMs(1);
  h.connector.queueSend({ kind: "accepted" });
  h.connector.queueQuery({ kind: "found" });
  const verified = await dispatch(h, "verified");
  expect(verified.receipt.verification).toBe("verified");

  h.clock.advanceMs(1);
  h.connector.queueSend({ kind: "rejected", code: "recipient_revoked" });
  const rejected = await dispatch(h, "rejected");
  expect(rejected.receipt.execution_state).toBe("failed");

  const { view } = prepare(h, "cancelled");
  const cancelled = h.actionCenter.actions.cancel(h.actor, {
    plan_id: view.plan.plan_id,
    expected_revision: view.plan.revision,
  });
  return { fact, forgotten, unknown, unresolved, verified, cancelled };
}

async function snapshot(from: string, to: string): Promise<void> {
  const db = new DatabaseSync(from, { readOnly: true });
  try {
    expect(await backup(db, to)).toBeGreaterThan(0);
  } finally {
    db.close();
  }
}

function checkIntegrity(file: string) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    expect(db.prepare("PRAGMA integrity_check").all()).toEqual([
      { integrity_check: "ok" },
    ]);
    expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    return db.prepare("SELECT version FROM schema_migrations ORDER BY version").all();
  } finally {
    db.close();
  }
}

function digest(file: string): string {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

function inspect(h: Harness, dataRoot: string, fixture: Awaited<ReturnType<typeof seed>>) {
  const store = openPrivateDomainStoreReadOnly({ dataRoot, logger: h.logger });
  try {
    const { fact, forgotten, unknown, unresolved, verified } = fixture;
    const retention = new RetentionPlanner({ store, clock: h.clock, limits: h.limits });
    const plan = retention.plan(h.actor);
    expect(plan.delete_supported).toBe(false);
    expect(plan.classes.map(({ class: name, eligible }) => [name, eligible])).toEqual([
      ["inbox_items", 0],
      ["suggestions", 0],
      ["projection_grants", 0],
      ["deliveries", 0],
      ["action_plans", 3],
    ]);
    expect(plan.classes.find((row) => row.class === "action_plans")).toMatchObject({
      retention_days: 90,
      oldest_at: verified.plan.updated_at,
    });
    const output = JSON.stringify(plan);
    for (const value of [
      CANARY,
      ACCOUNT,
      "gate06@example.test",
      fact.fact_id,
      forgotten.tombstone.tombstone_id,
      unknown.plan.plan_id,
      unresolved.receipt.receipt_id,
    ]) {
      expect(output).not.toContain(value);
    }
    const evidence = store.read((tx) => {
      expect(tx.findFact(fact.fact_id)?.state).toBe("suppressed");
      expect(() => tx.getObject(fact.value_ref)).toThrow();
      const tombstones = tx.listTombstonesFor("fact", fact.fact_id);
      expect(tombstones).toEqual([forgotten.tombstone]);
      const actions = [unknown, unresolved].map(({ plan, receipt }) => {
        const storedPlan = tx.findActionPlan(plan.plan_id);
        const storedReceipt = tx.findReceiptByPlan(plan.plan_id);
        const intent = tx.findIntentByOperation(plan.operation_id);
        const delivery = tx.findLatestDeliveryBySource("action", plan.plan_id);
        expect(storedPlan).toEqual(plan);
        expect(storedReceipt).toEqual(receipt);
        expect(intent).toMatchObject({ plan_id: plan.plan_id, operation_id: plan.operation_id });
        expect(delivery?.state).toBe("pending");
        return { storedPlan, storedReceipt, intent, delivery };
      });
      expect(tx.countActionPlans()).toBe(5);
      return { tombstones, actions };
    });
    return { plan, evidence };
  } finally {
    store.close();
  }
}

it("GATE-06：从临时 WAL 库备份并恢复，未决动作、证据和遗忘墓碑不进候选", async () => {
  const temp = realpathSync(tmpdir());
  const h = createHarness({ start: START });
  const root = realpathSync(h.root);
  const artifacts = mkdtempSync(join(temp, "pi-gate06-backup-"));
  function assertTemporaryRoot() {
    if (realpathSync(h.root) !== root || dirname(root) !== temp ||
        !basename(root).startsWith("pi-personal-agent-test-")) {
      throw new Error("unexpected synthetic backup test root");
    }
  }
  try {
    assertTemporaryRoot();
    const source = join(h.root, DB_NAME);
    const backupRoot = join(artifacts, "backup");
    const backupFile = join(backupRoot, DB_NAME);
    const restoreRoot = join(artifacts, "restored");
    const restored = join(restoreRoot, DB_NAME);

    const fixture = await seed(h);
    // 源写连接仍开着，WAL 中有页。只用 SQLite 的备份接口，不复制主库文件。
    expect(statSync(`${source}-wal`).size).toBeGreaterThan(32);
    const manifest = await createPrivateStoreBackup(root, backupRoot);
    expect(manifest.sha256).toBe(digest(backupFile));
    expect(await verifyPrivateStoreBackup(backupRoot)).toEqual(manifest);
    await expect(createPrivateStoreBackup(root, backupRoot)).rejects.toMatchObject({ code: "EEXIST" });
    await expect(createPrivateStoreBackup(root, join(root, "nested"))).rejects.toMatchObject({ code: "invalid_request" });
    h.store.close();
    const sourceBefore = digest(source);
    const snapshotBefore = digest(backupFile);
    expect(await stagePrivateStoreBackup(backupRoot, restoreRoot)).toEqual(manifest);
    const restoredBefore = digest(restored);

    const corruptedRoot = join(artifacts, "corrupted");
    mkdirSync(corruptedRoot);
    writeFileSync(join(corruptedRoot, "manifest.json"), JSON.stringify(manifest));
    const altered = readFileSync(backupFile);
    altered[100] = altered[100]! ^ 1;
    writeFileSync(join(corruptedRoot, DB_NAME), altered);
    const rejectedRoot = join(artifacts, "rejected");
    await expect(stagePrivateStoreBackup(corruptedRoot, rejectedRoot)).rejects.toMatchObject({ code: "precondition_failed" });
    expect(existsSync(rejectedRoot)).toBe(false);

    const migrations = checkIntegrity(source);
    expect(migrations.length).toBeGreaterThan(0);
    expect(checkIntegrity(backupFile)).toEqual(migrations);
    expect(checkIntegrity(restored)).toEqual(migrations);
    h.clock.set(PLAN_AT);
    const before = inspect(h, h.root, fixture);
    expect(inspect(h, restoreRoot, fixture)).toEqual(before);
    expect(digest(source)).toBe(sourceBefore);
    expect(digest(backupFile)).toBe(snapshotBefore);
    expect(digest(restored)).toBe(restoredBefore);
    expect(h.connector.sendCount).toBe(4);
    expect(h.connector.queryCount).toBe(2);
    expect(h.logLines.join("\n")).not.toContain(CANARY);
    expect(h.logLines.join("\n")).not.toContain("gate06@example.test");
  } finally {
    assertTemporaryRoot();
    h.cleanup();
    rmSync(artifacts, { recursive: true, force: true });
  }
});

it("恢复检查点拒绝旧备份，即使旧包的完整性清单仍有效", async () => {
  const h = createHarness({ start: START });
  const artifacts = mkdtempSync(join(realpathSync(tmpdir()), "pi-gate06-checkpoint-"));
  const control = join(artifacts, "control");
  mkdirSync(control);
  const checkpoint = join(control, "trusted.sqlite");
  const oldBackup = join(artifacts, "old");
  const latestBackup = join(artifacts, "latest");
  const restored = join(artifacts, "restored");
  try {
    const previous = await createCheckpointedPrivateStoreBackup(h.root, oldBackup, checkpoint);
    expect(previous.revision).toBe(1);
    const fixture = await seed(h);
    const candidate = h.services.facts.propose(h.actor, {
      fact_id: "fact_gate06_changes_after_backup",
      kind: "preference",
      value: "gate06-synthetic-change",
      source_trust: "inferred",
      source_revision: 1,
      generation: 1,
      source: { source_id: "synthetic-after-backup", source_kind: "model_inferred" },
    });
    const fact = h.services.facts.confirm(h.actor, {
      fact_id: candidate.fact_id,
      expected_revision: candidate.revision,
    });
    const latest = await createCheckpointedPrivateStoreBackup(h.root, latestBackup, checkpoint);
    expect(latest.revision).toBe(2);
    expect(latest.manifest.sha256).not.toBe(previous.manifest.sha256);

    await expect(createCheckpointedPrivateStoreBackup(h.root, oldBackup, checkpoint)).rejects.toMatchObject({ code: "EEXIST" });
    expect(await verifyPrivateStoreBackup(oldBackup)).toEqual(previous.manifest);
    await expect(stageCheckpointedPrivateStoreBackup(oldBackup, restored, checkpoint))
      .rejects.toMatchObject({ code: "precondition_failed" });
    expect(existsSync(restored)).toBe(false);
    await expect(stageCheckpointedPrivateStoreBackup(latestBackup, restored, join(latestBackup, "checkpoint.sqlite")))
      .rejects.toMatchObject({ code: "invalid_request" });

    expect(await stageCheckpointedPrivateStoreBackup(latestBackup, restored, checkpoint, true)).toEqual(latest);
    h.clock.set(PLAN_AT);
    expect(inspect(h, restored, fixture)).toEqual(inspect(h, h.root, fixture));
    h.services.forget.forget(h.actor, {
      target_kind: "fact", target_id: fact.fact_id, expected_revision: fact.revision, mode: "delete_local",
    });
    const stale = join(artifacts, "stale");
    await expect(stageCheckpointedPrivateStoreBackup(latestBackup, stale, checkpoint, true))
      .rejects.toMatchObject({ code: "precondition_failed" });
    expect(existsSync(stale)).toBe(false);
    expect(await verifyPrivateStoreBackup(latestBackup)).toEqual(latest.manifest);
  } finally {
    h.cleanup();
    rmSync(artifacts, { recursive: true, force: true });
  }
});

interface CleanupSelection {
  readonly dataRoot: string;
  readonly planId: PlanId;
  readonly revision: number;
  readonly cutoff: string;
}

interface CleanupApproval {
  readonly selection: CleanupSelection;
  readonly actorId: string;
  readonly expiresAt: string;
}

function previewCancelledCleanup(
  tx: DomainTransaction,
  dataRoot: string,
  planId: PlanId,
  cutoff: string,
): CleanupSelection | undefined {
  const plan = tx.findActionPlan(planId);
  if (
    plan?.execution_state !== "cancelled" ||
    Date.parse(plan.updated_at) >= Date.parse(cutoff) ||
    tx.findIntentByOperation(plan.operation_id) !== undefined ||
    tx.findReceiptByPlan(planId) !== undefined
  ) {
    return undefined;
  }
  return { dataRoot, planId, revision: plan.revision, cutoff };
}

function rehearseApprovedCleanup(
  h: Harness,
  selection: CleanupSelection,
  approval: CleanupApproval | undefined,
  executor: (planId: PlanId) => void,
): void {
  if (
    approval === undefined ||
    approval.actorId !== h.actor.actor_id ||
    Date.parse(h.clock.now()) >= Date.parse(approval.expiresAt) ||
    !isDeepStrictEqual(selection, approval.selection)
  ) {
    throw new AppError("precondition_failed", "cleanup approval does not match");
  }
  h.store.transaction((tx) => {
    const current = previewCancelledCleanup(tx, h.root, selection.planId, selection.cutoff);
    if (!isDeepStrictEqual(current, selection)) {
      throw new AppError("revision_conflict", "cleanup selection changed");
    }
    executor(selection.planId);
  });
}

it("GATE-06：只把批准的到期合成计划交给清理替身", async () => {
  const h = createHarness({ start: START });
  const root = realpathSync(h.root);
  try {
    const { cancelled, unknown, unresolved, forgotten } = await seed(h);
    const { view } = prepare(h, "cancelled-alternative");
    const alternative = h.actionCenter.actions.cancel(h.actor, {
      plan_id: view.plan.plan_id,
      expected_revision: view.plan.revision,
    });
    h.clock.set(PLAN_AT);
    const retention = new RetentionPlanner({ store: h.store, clock: h.clock, limits: h.limits });
    const actionClass = retention.plan(h.actor).classes.find((entry) => entry.class === "action_plans");
    if (actionClass === undefined) throw new Error("missing action retention preview");
    const preview = (id: PlanId) =>
      h.store.read((tx) => previewCancelledCleanup(tx, h.root, id, actionClass.cutoff));
    const selection = preview(cancelled.plan_id);
    const otherSelection = preview(alternative.plan_id);
    if (selection === undefined || otherSelection === undefined) {
      throw new Error("missing synthetic cleanup candidates");
    }
    expect(preview(unknown.plan.plan_id)).toBeUndefined();
    expect(preview(unresolved.plan.plan_id)).toBeUndefined();
    const approval: CleanupApproval = {
      selection,
      actorId: h.actor.actor_id,
      expiresAt: new Date(Date.parse(PLAN_AT) + 5 * 60_000).toISOString(),
    };
    const executor = vi.fn<(planId: PlanId) => void>();
    expect(() => rehearseApprovedCleanup(h, selection, undefined, executor)).toThrow("approval");
    expect(() => rehearseApprovedCleanup(h, otherSelection, approval, executor)).toThrow("approval");
    expect(() => rehearseApprovedCleanup(h, { ...selection, cutoff: PLAN_AT }, approval, executor))
      .toThrow("approval");
    const otherRoot = { ...selection, dataRoot: join(root, "another-fixture") };
    expect(() => rehearseApprovedCleanup(h, otherRoot, { ...approval, selection: otherRoot }, executor))
      .toThrow("cleanup selection changed");
    expect(() => rehearseApprovedCleanup(h, selection, { ...approval, actorId: "other" }, executor))
      .toThrow("approval");
    expect(() => rehearseApprovedCleanup(h, selection, { ...approval, expiresAt: PLAN_AT }, executor))
      .toThrow("approval");
    expect(executor).not.toHaveBeenCalled();

    rehearseApprovedCleanup(h, selection, approval, executor);
    expect(executor.mock.calls).toEqual([[cancelled.plan_id]]);
    h.store.transaction((tx) => {
      tx.updateActionPlan({ ...cancelled, revision: cancelled.revision + 1 }, cancelled.revision);
    });
    expect(() => rehearseApprovedCleanup(h, selection, approval, executor))
      .toThrow("cleanup selection changed");
    expect(executor).toHaveBeenCalledTimes(1);
    h.store.read((tx) => {
      expect(tx.countActionPlans()).toBe(6);
      expect(tx.findReceiptByPlan(unknown.plan.plan_id)).toEqual(unknown.receipt);
      expect(tx.findReceiptByPlan(unresolved.plan.plan_id)).toEqual(unresolved.receipt);
      expect(tx.listTombstonesFor("fact", forgotten.tombstone.target_id)).toEqual([forgotten.tombstone]);
    });
  } finally {
    if (realpathSync(h.root) !== root || dirname(root) !== realpathSync(tmpdir()) ||
        !basename(root).startsWith("pi-personal-agent-test-")) {
      throw new Error("unexpected synthetic cleanup test root");
    }
    h.cleanup();
  }
});

interface LedgerVersion {
  readonly lineage: string;
  readonly revision: number;
}

interface TombstoneLedger extends LedgerVersion {
  readonly entries: readonly SuppressionTombstone[];
}

interface TombstoneCheckpoint extends LedgerVersion {
  readonly digest: string;
}

/** 用固定字段顺序绑定完整台账，保留存储端按创建时间和 ID 给出的顺序。 */
function checkpointFor({ lineage, revision, entries }: TombstoneLedger): TombstoneCheckpoint {
  const records = entries.map((entry) => [
    entry.tombstone_id,
    entry.target_kind,
    entry.target_id,
    entry.target_generation,
    entry.minimum_source_revision,
    entry.consent_version,
    entry.mode,
    entry.created_at,
  ]);
  const digest = createHash("sha256")
    .update(JSON.stringify(["gate06-tombstone-ledger-v1", lineage, revision, records]))
    .digest("hex");
  return { lineage, revision, digest };
}

/** 仅供演练。latest 由恢复宿主独立持有，不能由待恢复文件提供。 */
function verifyAndReconcile(
  staging: DomainStore,
  candidate: TombstoneLedger,
  latest: TombstoneCheckpoint,
): void {
  if (candidate.lineage !== latest.lineage) {
    throw new AppError("precondition_failed", "tombstone ledger belongs to another lineage");
  }
  if (candidate.revision !== latest.revision) {
    throw new AppError("precondition_failed", "tombstone ledger is not at the trusted revision");
  }
  if (checkpointFor(candidate).digest !== latest.digest) {
    throw new AppError("precondition_failed", "tombstone ledger does not match the trusted digest");
  }
  reconcileForgottenFacts(staging, candidate.entries);
}

interface CheckpointState extends TombstoneCheckpoint {
  readonly pending: TombstoneId | null;
}

/** 合成演练专用：库外单行台账；每次打开连接都从磁盘读取状态。 */
function withCheckpointDb<T>(path: string, use: (db: DatabaseSync) => T, readOnly = false): T {
  const db = new DatabaseSync(path, { readOnly });
  try {
    if (!readOnly) db.exec("PRAGMA synchronous = FULL");
    return use(db);
  } finally {
    db.close();
  }
}

function loadCheckpoint(db: DatabaseSync): CheckpointState {
  const row = db.prepare("SELECT lineage, revision, digest, pending FROM checkpoint").get();
  if (row === undefined) throw new AppError("precondition_failed", "checkpoint unavailable");
  return row as unknown as CheckpointState;
}

function stageRegisteredBackup(
  checkpointPath: string,
  lineage: string,
  backupPath: string,
  restorePath: string,
): void {
  const bytes = readFileSync(backupPath);
  const backupDigest = createHash("sha256").update(bytes).digest("hex");
  const registered = withCheckpointDb(checkpointPath, (db) => db.prepare(
    "SELECT 1 FROM checkpoint WHERE lineage = ? AND backup_digest = ?",
  ).get(lineage, backupDigest), true);
  if (registered === undefined) {
    throw new AppError("precondition_failed", "backup does not match the registered lineage and digest");
  }
  writeFileSync(restorePath, bytes, { flag: "wx" });
}

function beginForget(path: string, tombstoneId: TombstoneId): void {
  withCheckpointDb(path, (db) => {
    const result = db.prepare("UPDATE checkpoint SET pending = ? WHERE pending IS NULL")
      .run(tombstoneId);
    if (result.changes !== 1) throw new AppError("revision_conflict", "checkpoint already pending");
  });
}

function settledCheckpoint(db: DatabaseSync): TombstoneCheckpoint {
  const state = loadCheckpoint(db);
  if (state.pending !== null) {
    throw new AppError("precondition_failed", "forget checkpoint pending");
  }
  return state;
}

function reconcileAndPublishBackup(
  checkpointPath: string,
  staging: DomainStore,
  candidate: TombstoneLedger,
  publish: () => void,
): void {
  withCheckpointDb(checkpointPath, (db) => {
    db.exec("BEGIN IMMEDIATE");
    try {
      verifyAndReconcile(staging, candidate, settledCheckpoint(db));
      publish();
    } finally {
      db.exec("ROLLBACK");
    }
  });
}

function publishFromSource(
  path: string,
  entries: readonly SuppressionTombstone[],
): void {
  withCheckpointDb(path, (db) => {
    const state = loadCheckpoint(db);
    const { pending } = state;
    const prior = entries.filter((entry) => entry.tombstone_id !== pending);
    if (
      pending === null ||
      prior.length + 1 !== entries.length ||
      checkpointFor({ ...state, entries: prior }).digest !== state.digest
    ) {
      throw new AppError("precondition_failed", "source does not prove the pending forget");
    }
    const next = checkpointFor({ ...state, revision: state.revision + 1, entries });
    const result = db.prepare(`
      UPDATE checkpoint SET revision = ?, digest = ?, pending = NULL
      WHERE revision = ? AND pending = ?
    `).run(next.revision, next.digest, state.revision, pending);
    if (result.changes !== 1) throw new AppError("revision_conflict", "checkpoint changed");
  });
}

function reconcileForgottenFacts(
  staging: DomainStore,
  ledger: readonly SuppressionTombstone[],
): void {
  const byId = new Map(ledger.map((entry) => [entry.tombstone_id, entry]));
  if (byId.size !== ledger.length) {
    throw new AppError("precondition_failed", "duplicate tombstone in recovery ledger");
  }
  staging.transaction((tx) => {
    const restored = tx.listTombstones();
    if (restored.some((entry) => !isDeepStrictEqual(entry, byId.get(entry.tombstone_id)))) {
      throw new AppError("precondition_failed", "tombstone history conflict");
    }
    const present = new Set(restored.map((entry) => entry.tombstone_id));
    for (const entry of ledger) {
      if (present.has(entry.tombstone_id)) continue;
      if (entry.target_kind !== "fact" || entry.mode !== "delete_local" ||
          entry.consent_version !== R1_CONSENT_VERSION) {
        throw new AppError("precondition_failed", "unsupported tombstone in recovery ledger");
      }
      tx.insertTombstone(entry);
      const fact = tx.findFact(makeFactId(entry.target_id));
      if (fact === undefined) continue;
      if (
        fact.generation > entry.target_generation ||
        maxFactSourceRevision(fact) >= entry.minimum_source_revision
      ) {
        throw new AppError("precondition_failed", "restored fact version conflicts with tombstone");
      }
      const suppressed = suppressFact(fact, fact.revision);
      if (suppressed !== fact) tx.updateFact(suppressed, fact.revision);
      tx.deleteSearchDoc("fact", fact.fact_id);
      tx.deleteObject(fact.value_ref);
    }
  });
}

function factInput(id: string, value: string, generation = 1, sourceRevision = 1) {
  return {
    fact_id: id,
    kind: "preference",
    value,
    source_trust: "inferred",
    source_revision: sourceRevision,
    generation,
    source: { source_id: "synthetic-gate06-restore", source_kind: "model_inferred" },
  };
}

function confirmFixtureFact(h: Harness, id: string, value: string): PersonalFact {
  const candidate = h.services.facts.propose(h.actor, factInput(id, value));
  return h.services.facts.confirm(h.actor, {
    fact_id: candidate.fact_id,
    expected_revision: candidate.revision,
  });
}

function forgetFixtureFact(h: Harness, fact: PersonalFact): SuppressionTombstone {
  return h.services.forget.forget(h.actor, {
    target_kind: "fact",
    target_id: fact.fact_id,
    expected_revision: fact.revision,
    expected_generation: fact.generation,
    mode: "delete_local",
  }).tombstone;
}

it("GATE-06B：遗忘后单独核验活动库、备份、缓存和已清理的 HTML 副本", async () => {
  const h = createHarness({ start: START });
  const root = realpathSync(h.root);
  const assertTemporaryRoot = () => {
    if (realpathSync(h.root) !== root || dirname(root) !== realpathSync(tmpdir()) ||
        !basename(root).startsWith("pi-personal-agent-test-")) {
      throw new Error("unexpected synthetic copy cleanup root");
    }
  };
  try {
    assertTemporaryRoot();
    const value = "gate06b-synthetic-copy-canary";
    const fact = confirmFixtureFact(h, "fact_gate06b_copy_inventory", value);
    h.services.search.rebuild(h.actor);
    expect(h.store.read((tx) => tx.searchDocs(value, 5))).toHaveLength(1);

    const main = join(root, DB_NAME);
    const wal = `${main}-wal`;
    const shm = `${main}-shm`;
    const backupPath = join(root, "before-copy-cleanup.sqlite");
    const cachePath = join(root, "synthetic-view-cache.txt");
    const htmlPath = join(root, "synthetic-export.html");
    await snapshot(main, backupPath);
    writeFileSync(cachePath, value, { flag: "wx" });
    writeFileSync(htmlPath, `<pre>${value}</pre>`, { flag: "wx" });
    const containsValue = (path: string) => readFileSync(path).includes(value);
    const retainedCopies = [wal, backupPath, cachePath];
    const expectValueIn = (paths: readonly string[]) => {
      for (const path of paths) expect(containsValue(path), basename(path)).toBe(true);
    };
    expectValueIn([...retainedCopies, htmlPath]);

    const tombstone = forgetFixtureFact(h, fact);
    h.services.search.rebuild(h.actor);
    const assertLogicalRemoval = () => h.store.read((tx) => {
      expect(tx.findFact(fact.fact_id)?.state).toBe("suppressed");
      expect(() => tx.getObject(fact.value_ref)).toThrow();
      expect(tx.searchDocs(value, 5)).toEqual([]);
      expect(tx.listTombstonesFor("fact", fact.fact_id)).toEqual([tombstone]);
    });
    assertLogicalRemoval();
    expectValueIn([...retainedCopies, htmlPath]);

    // 这次批准范围只有刚生成的 HTML，其他副本与活动库只核对。
    const retained = [main, wal, shm, backupPath, cachePath];
    const before = retained.map(digest);
    assertTemporaryRoot();
    unlinkSync(htmlPath);
    expect(() => statSync(htmlPath)).toThrow(expect.objectContaining({ code: "ENOENT" }));
    expect(retained.map(digest)).toEqual(before);
    expectValueIn(retainedCopies);
    assertLogicalRemoval();
    expect(h.logLines.join("\n")).not.toContain(value);
    expect(h.connector.sendCount + h.connector.queryCount).toBe(0);
  } finally {
    assertTemporaryRoot();
    h.cleanup();
  }
});

it("GATE-06A：损坏备份无法切换合成活动库，健康副本核对后才开放", async () => {
  const h = createHarness({ start: START });
  const root = realpathSync(h.root);
  const temp = realpathSync(tmpdir());
  const controlRoot = mkdtempSync(join(temp, "pi-gate06-switch-control-"));
  function assertTemporaryRoot() {
    if (realpathSync(h.root) !== root || dirname(root) !== temp ||
        !basename(root).startsWith("pi-personal-agent-test-")) {
      throw new Error("unexpected synthetic restore test root");
    }
  }

  try {
    assertTemporaryRoot();
    const fact = confirmFixtureFact(h, "fact_gate06_active_fixture", CANARY);
    const forgotten = forgetFixtureFact(h, confirmFixtureFact(h, "fact_gate06_restore_deleted", "gate06-forgotten-fixture"));
    const source = join(root, DB_NAME);
    const healthyBackup = join(root, "healthy-switch-backup.sqlite");
    const truncatedBackup = join(root, "truncated-switch-backup.sqlite");
    const corruptBackup = join(root, "registered-corrupt-backup.sqlite");
    await snapshot(source, healthyBackup);
    h.store.close();
    const sourceDigest = digest(source);
    const healthyDigest = digest(healthyBackup);
    writeFileSync(truncatedBackup, readFileSync(healthyBackup).subarray(0, 100), { flag: "wx" });
    writeFileSync(corruptBackup, "synthetic bytes, not a SQLite database", { flag: "wx" });

    // 用例专有的活动指针与备份登记，独立于源库和候选库文件。
    const control = join(controlRoot, "restore-switch-control.sqlite");
    const lineage = "synthetic-gate06-switch";
    const corruptDigest = digest(corruptBackup);
    withCheckpointDb(control, (db) => {
      db.exec(`
        CREATE TABLE checkpoint (
          lineage TEXT NOT NULL, backup_digest TEXT NOT NULL,
          PRIMARY KEY (lineage, backup_digest)
        ) STRICT;
        CREATE TABLE active_store (
          singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
          data_root TEXT NOT NULL, generation INTEGER NOT NULL
        ) STRICT;
      `);
      const register = db.prepare("INSERT INTO checkpoint VALUES (?, ?)");
      register.run(lineage, healthyDigest);
      register.run(lineage, corruptDigest);
      db.prepare("INSERT INTO active_store VALUES (1, ?, 1)").run(root);
    });
    const activeRecord = () => withCheckpointDb(control, (db) =>
      db.prepare("SELECT data_root, generation FROM active_store").get(), true);
    const initial = { data_root: root, generation: 1 };
    const controlDigest = digest(control);
    const migrations = checkIntegrity(source);
    const readProtectedState = (dataRoot: string) => {
      const store = openPrivateDomainStoreReadOnly({ dataRoot, logger: h.logger });
      try {
        return store.read((tx) => ({
          fact: tx.findFact(fact.fact_id),
          value: tx.getObject(fact.value_ref).content,
          tombstones: tx.listTombstones(),
        }));
      } finally {
        store.close();
      }
    };
    const original = readProtectedState(root);
    expect(original).toEqual({ fact, value: CANARY, tombstones: [forgotten] });

    function switchFixture(backupPath: string, candidateRoot: string): void {
      const candidate = join(candidateRoot, DB_NAME);
      stageRegisteredBackup(control, lineage, backupPath, candidate);
      try {
        if (!isDeepStrictEqual(checkIntegrity(candidate), migrations) ||
            !isDeepStrictEqual(readProtectedState(candidateRoot), original)) {
          throw new Error("synthetic readback mismatch");
        }
      } catch {
        throw new AppError("precondition_failed", "staged backup failed read-only verification");
      }
      withCheckpointDb(control, (db) => {
        const updated = db.prepare(`
          UPDATE active_store SET data_root = ?, generation = generation + 1
          WHERE singleton = 1 AND data_root = ? AND generation = 1
        `).run(candidateRoot, root);
        if (updated.changes !== 1) throw new AppError("revision_conflict", "synthetic active pointer changed");
      });
    }

    // 只有活动指针指向的库才由这个合成宿主开放写连接。
    function openForFixtureWrite(dataRoot: string) {
      if (activeRecord()?.data_root !== dataRoot) {
        throw new AppError("precondition_failed", "staging store is not active");
      }
      return openPrivateDomainStore({ dataRoot, clock: h.clock, logger: h.logger });
    }

    const incompleteRoot = join(root, "staged-incomplete");
    const corruptRoot = join(root, "staged-corrupt");
    const healthyRoot = join(root, "staged-healthy");
    for (const stage of [incompleteRoot, corruptRoot, healthyRoot]) mkdirSync(stage);

    expect(() => switchFixture(truncatedBackup, incompleteRoot))
      .toThrow("backup does not match the registered lineage and digest");
    expect(existsSync(join(incompleteRoot, DB_NAME))).toBe(false);
    expect(activeRecord()).toEqual(initial);
    expect(() => openForFixtureWrite(incompleteRoot)).toThrow("staging store is not active");

    expect(() => switchFixture(corruptBackup, corruptRoot)).toThrow("staged backup failed read-only verification");
    const corruptStage = join(corruptRoot, DB_NAME);
    expect(digest(corruptStage)).toBe(corruptDigest);
    expect(existsSync(`${corruptStage}-wal`)).toBe(false);
    expect(existsSync(`${corruptStage}-shm`)).toBe(false);
    expect(activeRecord()).toEqual(initial);
    expect(() => openForFixtureWrite(corruptRoot)).toThrow("staging store is not active");
    expect(readProtectedState(root)).toEqual(original);
    expect(digest(source)).toBe(sourceDigest);
    expect(digest(control)).toBe(controlDigest);

    expect(() => openForFixtureWrite(healthyRoot)).toThrow("staging store is not active");
    switchFixture(healthyBackup, healthyRoot);
    expect(activeRecord()).toEqual({ data_root: healthyRoot, generation: 2 });
    const reopened = openForFixtureWrite(healthyRoot);
    try {
      expect(reopened.read((tx) => tx.getObject(fact.value_ref).content)).toBe(CANARY);
      expect(reopened.read((tx) => tx.listTombstones())).toEqual([forgotten]);
    } finally {
      reopened.close();
    }
    expect(digest(source)).toBe(sourceDigest);
    expect(digest(healthyBackup)).toBe(healthyDigest);
    expect(h.connector.sendCount + h.connector.queryCount).toBe(0);
    expect(h.logLines.join("\n")).not.toContain(CANARY);
  } finally {
    assertTemporaryRoot();
    if (realpathSync(controlRoot) !== controlRoot || dirname(controlRoot) !== temp ||
        !basename(controlRoot).startsWith("pi-gate06-switch-control-")) {
      throw new Error("unexpected synthetic restore control root");
    }
    rmSync(controlRoot, { recursive: true, force: true });
    h.cleanup();
  }
});

async function killAfterForgetCommit(sourceRoot: string, fact: PersonalFact, pending: TombstoneId) {
  const worker = fileURLToPath(new URL("../support/gate06ForgetWorker.ts", import.meta.url));
  const child = fork(worker, [
    sourceRoot, pending, fact.fact_id, String(fact.revision), String(fact.generation), START,
  ], {
    execArgv: ["--experimental-transform-types"],
    stdio: ["ignore", "ignore", "inherit", "ipc"],
    timeout: 5_000,
    killSignal: "SIGKILL",
    windowsHide: true,
  });
  let terminatedAfterCommit = false;
  child.once("message", (message) => {
    if (message === pending) terminatedAfterCommit = child.kill("SIGKILL");
  });
  const [code, signal] = await once(child, "close");
  expect(terminatedAfterCommit).toBe(true);
  expect(code).toBeNull();
  expect(signal).toBe("SIGKILL");
}

it("GATE-06A：独立检查点拒绝回滚，活动库切换中断或遇到并发写入时保持一致", async () => {
  const h = createHarness({ start: START });
  const dataRoot = realpathSync(h.root);
  const temp = realpathSync(tmpdir());
  const controlRoot = realpathSync(mkdtempSync(join(temp, "pi-gate06-switch-authority-")));
  try {
    const source = join(dataRoot, DB_NAME);
    const oldBackup = join(dataRoot, "before-delete.sqlite");
    const newBackup = join(dataRoot, "after-delete.sqlite");
    const queuedId = makeFactId("fact_gate06_switch_queued");
    const forgottenValue = "gate06-switch-forgotten-synthetic";
    const forgotten = confirmFixtureFact(h, "fact_gate06_switch_removed", forgottenValue);
    const kept = confirmFixtureFact(h, "fact_gate06_switch_kept", CANARY);
    await snapshot(source, oldBackup);
    const tombstone = forgetFixtureFact(h, forgotten);
    await snapshot(source, newBackup);
    h.store.close();
    const sourceDigest = digest(source);
    expect(checkIntegrity(oldBackup)).toEqual(checkIntegrity(newBackup));

    const lineage = "synthetic-gate06-switch-authority";
    const older = { lineage, revision: 1, snapshot_digest: digest(oldBackup) };
    const current = { lineage, revision: 2, snapshot_digest: digest(newBackup) };
    const control = join(controlRoot, "switch.sqlite");
    withCheckpointDb(control, (db) => {
      db.exec(`
        PRAGMA journal_mode = WAL;
        CREATE TABLE restore_authority (
          singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
          lineage TEXT NOT NULL, revision INTEGER NOT NULL, snapshot_digest TEXT NOT NULL,
          active_slot TEXT NOT NULL
        ) STRICT;
      `);
      db.prepare("INSERT INTO restore_authority VALUES (1, ?, ?, ?, 'source')")
        .run(current.lineage, current.revision, current.snapshot_digest);
    });
    const readAuthority = () => withCheckpointDb(control, (db) =>
      db.prepare("SELECT lineage, revision, snapshot_digest, active_slot FROM restore_authority").get(), true);
    const initial = { ...current, active_slot: "source" };
    const bundle = join(dataRoot, "restore-bundle");
    mkdirSync(bundle);
    const stageOffer = (file: string, offered: typeof current) => {
      writeFileSync(join(bundle, "snapshot.sqlite"), readFileSync(file));
      writeFileSync(join(bundle, "checkpoint.json"), JSON.stringify(offered));
    };

    const worker = fileURLToPath(new URL("../support/gate06SwitchWorker.ts", import.meta.url));
    const startWorker = (mode: "interrupt" | "publish" | "hold" | "write") =>
      fork(worker, [dataRoot, controlRoot, mode], {
        execArgv: ["--experimental-transform-types"],
        stdio: ["ignore", "ignore", "inherit", "ipc"],
        timeout: 5_000,
        killSignal: "SIGKILL",
        windowsHide: true,
      });
    const runRecovery = async (mode: "interrupt" | "publish") => {
      const child = startWorker(mode);
      let result: unknown;
      let beforeCommit: ReturnType<typeof readAuthority>;
      let observationError: unknown;
      child.once("message", (message) => {
        result = message;
        if (message === "pointer_updated_before_commit") {
          try { beforeCommit = readAuthority(); }
          catch (error) { observationError = error; }
          finally { child.kill("SIGKILL"); }
        }
      });
      const [exitCode, signal] = await once(child, "close");
      if (observationError !== undefined) throw observationError;
      return { result, beforeCommit, exitCode, signal };
    };
    const openSelected = (slot: "source" | "uncommitted" | "restored") => {
      if (readAuthority()?.active_slot !== slot) {
        throw new AppError("precondition_failed", "candidate is not active");
      }
      return openPrivateDomainStore({
        dataRoot: slot === "source" ? dataRoot : join(dataRoot, slot), clock: h.clock, logger: h.logger,
      });
    };

    // Replace both files of a previously registered bundle together, then start a fresh recovery process.
    stageOffer(newBackup, current);
    stageOffer(oldBackup, older);
    expect(digest(join(bundle, "snapshot.sqlite"))).toBe(older.snapshot_digest);
    expect(await runRecovery("publish")).toMatchObject({ result: "checkpoint_rejected", exitCode: 0 });
    expect(readAuthority()).toEqual(initial);
    expect(existsSync(join(dataRoot, "restored"))).toBe(false);

    stageOffer(oldBackup, current);
    expect(await runRecovery("publish")).toMatchObject({ result: "snapshot_rejected", exitCode: 0 });
    expect(readAuthority()).toEqual(initial);

    stageOffer(newBackup, current);
    expect(await runRecovery("interrupt")).toEqual({
      result: "pointer_updated_before_commit", beforeCommit: initial, exitCode: null, signal: "SIGKILL",
    });
    expect(existsSync(join(dataRoot, "uncommitted", DB_NAME))).toBe(true);
    expect(readAuthority()).toEqual(initial);
    expect(() => openSelected("uncommitted")).toThrow("candidate is not active");

    const runHeldWorker = (mode: "hold" | "write") => {
      const child = startWorker(mode);
      const closed = once(child, "close");
      const receive = () => Promise.race([
        once(child, "message").then(([message]) => message),
        closed.then(([exitCode, signal]) => { throw new Error(`${mode} exited: ${exitCode ?? signal}`); }),
      ]);
      return { child, closed, receive };
    };
    const switcher = runHeldWorker("hold");
    try {
      expect(await switcher.receive()).toBe("pointer_updated_before_commit");
      const writer = runHeldWorker("write");
      try {
        expect(await writer.receive()).toBe("write_blocked:source");
        expect(readAuthority()).toEqual(initial);
        expect(digest(source)).toBe(sourceDigest);
        expect(digest(join(dataRoot, "restored", DB_NAME))).toBe(current.snapshot_digest);

        const published = switcher.receive();
        switcher.child.send("commit");
        expect(await published).toBe("published");
        expect(await switcher.closed).toEqual([0, null]);
        const written = writer.receive();
        writer.child.send("retry");
        expect(await written).toBe("written:restored");
        expect(await writer.closed).toEqual([0, null]);
      } finally {
        writer.child.kill();
        await writer.closed;
      }
    } finally {
      switcher.child.kill();
      await switcher.closed;
    }
    expect(readAuthority()).toEqual({ ...current, active_slot: "restored" });
    const restored = openSelected("restored");
    try {
      restored.read((tx) => {
        expect(tx.findFact(forgotten.fact_id)?.state).toBe("suppressed");
        expect(() => tx.getObject(forgotten.value_ref)).toThrow();
        expect(tx.listTombstones()).toEqual([tombstone]);
        expect(tx.getObject(kept.value_ref).content).toBe(CANARY);
        const queued = tx.findFact(queuedId);
        expect(queued?.revision).toBe(1);
        expect(queued && tx.getObject(queued.value_ref).content).toBe("gate06-synthetic-queued-write");
      });
      const services = createServices({ ...h.deps, store: restored });
      expect(services.search.search(h.actor, { query: forgottenValue })).toEqual([]);
      expect(() => services.facts.propose(h.actor, factInput(forgotten.fact_id, forgottenValue)))
        .toThrow(expect.objectContaining({ code: "revision_conflict" }));
      const next = services.facts.propose(h.actor, factInput("fact_gate06_switch_after", "gate06-synthetic-new-active-write"));
      expect(restored.read((tx) => tx.findFact(next.fact_id))).toBeDefined();
    } finally {
      restored.close();
    }

    stageOffer(oldBackup, older);
    expect(await runRecovery("publish")).toMatchObject({ result: "checkpoint_rejected", exitCode: 0 });
    expect(readAuthority()).toEqual({ ...current, active_slot: "restored" });
    expect(() => openSelected("source")).toThrow("candidate is not active");
    const original = openPrivateDomainStoreReadOnly({ dataRoot, logger: h.logger });
    try {
      expect(original.read((tx) => tx.findFact(queuedId))).toBeUndefined();
    } finally {
      original.close();
    }
    expect(digest(source)).toBe(sourceDigest);
    expect(digest(newBackup)).toBe(current.snapshot_digest);
  } finally {
    if (realpathSync(controlRoot) !== controlRoot || dirname(controlRoot) !== temp ||
        !basename(controlRoot).startsWith("pi-gate06-switch-authority-")) {
      throw new Error("unexpected restore authority test root");
    }
    if (realpathSync(dataRoot) !== dataRoot || dirname(dataRoot) !== temp ||
        !basename(dataRoot).startsWith("pi-personal-agent-test-")) {
      throw new Error("unexpected restore data test root");
    }
    rmSync(controlRoot, { recursive: true, force: true });
    h.cleanup();
  }
});

it("GATE-06：提交墓碑后强杀子进程，恢复副本仍等待检查点", async () => {
  const temp = realpathSync(tmpdir());
  const h = createHarness({ start: START });
  const sourceRoot = realpathSync(h.root);
  const controlRoot = mkdtempSync(join(temp, "pi-gate06-control-"));
  try {
    const checkpointPath = join(controlRoot, "checkpoint.sqlite");
    const oldValue = "gate06-interrupted-forget-synthetic";
    const source = join(sourceRoot, DB_NAME);
    const unregisteredBackup = join(h.root, "unregistered.sqlite");
    await snapshot(source, unregisteredBackup);
    const fact = confirmFixtureFact(h, "fact_gate06_interrupted", oldValue);
    const backupFile = join(h.root, "before-interrupted-forget.sqlite");
    await snapshot(source, backupFile);
    const backupDigest = digest(backupFile);
    const before: TombstoneLedger = {
      lineage: "synthetic-gate06-interruption",
      revision: 1,
      entries: h.store.read((tx) => tx.listTombstones()),
    };
    const oldCheckpoint = checkpointFor(before);
    withCheckpointDb(checkpointPath, (db) => {
      db.exec(`
        CREATE TABLE checkpoint (
          singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
          lineage TEXT NOT NULL,
          revision INTEGER NOT NULL,
          digest TEXT NOT NULL,
          backup_digest TEXT NOT NULL,
          pending TEXT
        ) STRICT
      `);
      db.prepare("INSERT INTO checkpoint VALUES (1, ?, ?, ?, ?, NULL)")
        .run(oldCheckpoint.lineage, oldCheckpoint.revision, oldCheckpoint.digest, backupDigest);
    });
    const readSettled = () => withCheckpointDb(checkpointPath, settledCheckpoint, true);
    expect(readSettled()).toMatchObject(oldCheckpoint);

    // 宿主先持久登记下一条墓碑 ID，再允许实际遗忘事务提交。
    const pending = makeTombstoneId(h.ids.next("tombstone"));
    beginForget(checkpointPath, pending);
    expect(readSettled).toThrow("forget checkpoint pending");
    h.store.close();
    await killAfterForgetCommit(sourceRoot, fact, pending);
    // 子进程未执行 SQLite 正常关闭，已提交的 WAL 必须仍可供恢复读取。
    expect(statSync(`${join(sourceRoot, DB_NAME)}-wal`).size).toBeGreaterThan(32);
    const donor = openPrivateDomainStoreReadOnly({ dataRoot: h.root, logger: h.logger });
    let current: TombstoneLedger;
    try {
      const entries = donor.read((tx) => {
        expect(tx.findFact(fact.fact_id)?.state).toBe("suppressed");
        expect(() => tx.getObject(fact.value_ref))
          .toThrow(expect.objectContaining({ code: "precondition_failed" }));
        return tx.listTombstones();
      });
      expect(entries.map((entry) => entry.tombstone_id)).toEqual([pending]);
      current = { lineage: before.lineage, revision: before.revision + 1, entries };
    } finally {
      donor.close();
    }

    const restoreRoot = join(h.root, "staged-interrupted-forget");
    mkdirSync(restoreRoot);
    const restored = join(restoreRoot, DB_NAME);
    expect(() => stageRegisteredBackup(checkpointPath, "other-lineage", backupFile, restored))
      .toThrow("backup does not match the registered lineage and digest");
    expect(() => stageRegisteredBackup(checkpointPath, before.lineage, unregisteredBackup, restored))
      .toThrow("backup does not match the registered lineage and digest");
    expect(existsSync(restored)).toBe(false);
    stageRegisteredBackup(checkpointPath, before.lineage, backupFile, restored);
    expect(digest(restored)).toBe(backupDigest);

    const staging = openPrivateDomainStore({
      dataRoot: restoreRoot, clock: h.clock, logger: h.logger,
    });
    try {
      let published = false;
      const nextForget = makeTombstoneId(h.ids.next("tombstone"));
      const restore = (candidate: TombstoneLedger) =>
        reconcileAndPublishBackup(checkpointPath, staging, candidate, () => {
          expect(() => beginForget(checkpointPath, nextForget))
            .toThrow(expect.objectContaining({ errcode: SQLITE_BUSY }));
          published = true;
        });
      const oldCandidate = { ...before, entries: staging.read((tx) => tx.listTombstones()) };
      expect(checkpointFor(oldCandidate)).toEqual(oldCheckpoint);
      expect(() => restore(oldCandidate)).toThrow("forget checkpoint pending");
      expect(() => restore(current)).toThrow("forget checkpoint pending");
      // 恢复副本里没有预登记的墓碑，不允许拿它推进检查点。
      expect(() => publishFromSource(checkpointPath, oldCandidate.entries))
        .toThrow("source does not prove the pending forget");
      expect(() => restore(oldCandidate)).toThrow("forget checkpoint pending");
      expect(staging.read((tx) => tx.getObject(fact.value_ref).content)).toBe(oldValue);
      expect(staging.read((tx) => tx.listTombstones())).toEqual(before.entries);

      publishFromSource(checkpointPath, current.entries);
      expect(readSettled()).toMatchObject(checkpointFor(current));
      expect(() => restore(oldCandidate)).toThrow("not at the trusted revision");
      expect(published).toBe(false);
      restore(current);
      expect(published).toBe(true);
      staging.read((tx) => {
        expect(tx.findFact(fact.fact_id)?.state).toBe("suppressed");
        expect(() => tx.getObject(fact.value_ref))
          .toThrow(expect.objectContaining({ code: "precondition_failed" }));
        expect(tx.listTombstones()).toEqual(current.entries);
      });
      beginForget(checkpointPath, nextForget);
      expect(withCheckpointDb(checkpointPath, loadCheckpoint, true).pending).toBe(nextForget);
    } finally {
      staging.close();
    }
    expect(digest(backupFile)).toBe(backupDigest);
  } finally {
    if (realpathSync(controlRoot) !== controlRoot || dirname(controlRoot) !== temp ||
        !basename(controlRoot).startsWith("pi-gate06-control-")) {
      throw new Error("unexpected checkpoint test root");
    }
    if (realpathSync(h.root) !== sourceRoot || dirname(sourceRoot) !== temp ||
        !basename(sourceRoot).startsWith("pi-personal-agent-test-")) {
      throw new Error("unexpected source test root");
    }
    rmSync(controlRoot, { recursive: true, force: true });
    h.cleanup();
  }
});

it("GATE-06：遗忘前快照先对账再开放，旧事实值不会重新可见或写回", async () => {
  const h = createHarness({ start: START });
  const root = realpathSync(h.root);
  const temp = realpathSync(tmpdir());
  const assertTemporaryRoot = () => {
    if (realpathSync(h.root) !== root || dirname(root) !== temp ||
        !basename(root).startsWith("pi-personal-agent-test-")) {
      throw new Error("unexpected synthetic restore test root");
    }
  };
  try {
    assertTemporaryRoot();
    const oldValue = "gate06-forgotten-old-synthetic";
    const correctedValue = "gate06-forgotten-corrected-synthetic";
    const keptValue = "gate06-keep-synthetic";
    const oldFact = confirmFixtureFact(h, "fact_gate06_old", oldValue);
    const kept = confirmFixtureFact(h, "fact_gate06_keep", keptValue);
    const alreadyDeleted = forgetFixtureFact(h, confirmFixtureFact(h, "fact_gate06_prior", CANARY));
    h.services.search.rebuild(h.actor);
    const source = join(root, DB_NAME);
    const oldSnapshot = join(root, "before-forget.sqlite");
    const earlierLedger: TombstoneLedger = {
      lineage: "synthetic-gate06-source",
      revision: 1,
      entries: h.store.read((tx) => tx.listTombstones()),
    };
    const earlierCheckpoint = checkpointFor(earlierLedger);
    await snapshot(source, oldSnapshot);
    const snapshotBefore = digest(oldSnapshot);

    h.clock.advanceMs(1);
    const corrected = h.services.facts.correct(h.actor, {
      fact_id: oldFact.fact_id,
      expected_revision: oldFact.revision,
      expected_generation: oldFact.generation,
      value: correctedValue,
    });
    expect(corrected.value_ref).not.toEqual(oldFact.value_ref);
    const deleted = forgetFixtureFact(h, corrected);
    h.clock.advanceMs(1);
    const laterFact = confirmFixtureFact(h, "fact_gate06_after_backup", CANARY);
    const laterDeleted = forgetFixtureFact(h, laterFact);
    const currentVersion = {
      lineage: earlierCheckpoint.lineage,
      revision: earlierCheckpoint.revision + 1,
    };
    // 模拟宿主在遗忘完成后独立留存检查点，不从后来打开的捐赠库或备份取得预期摘要。
    const latest = checkpointFor({
      ...currentVersion,
      entries: h.store.read((tx) => tx.listTombstones()),
    });
    h.store.close();
    const sourceBefore = digest(source);
    const donor = openPrivateDomainStoreReadOnly({ dataRoot: root, logger: h.logger });
    let ledger: readonly SuppressionTombstone[];
    try {
      ledger = donor.read((tx) => tx.listTombstones());
      expect(ledger).toEqual([alreadyDeleted, deleted, laterDeleted]);
    } finally {
      donor.close();
    }
    const current: TombstoneLedger = { ...currentVersion, entries: ledger };

    const restoreRoot = join(root, "staged-before-forget");
    mkdirSync(restoreRoot);
    await snapshot(oldSnapshot, join(restoreRoot, DB_NAME));
    const stagingOptions = { dataRoot: restoreRoot, clock: h.clock, logger: h.logger };
    const staging = openPrivateDomainStore(stagingOptions);
    try {
      // 负向对照只在合成测试底层读取；此时还没有组装工作台和搜索服务。
      const readUnreconciled = () => staging.read((tx) => ({
        fact: tx.findFact(oldFact.fact_id),
        value: tx.getObject(oldFact.value_ref).content,
        index: tx.searchDocs(oldValue, 5),
        tombstones: tx.listTombstones(),
      }));
      const before = readUnreconciled();
      expect(before.fact?.state).toBe("confirmed");
      expect(before.value).toBe(oldValue);
      expect(before.index.map((hit) => hit.entity_id)).toEqual([oldFact.fact_id]);
      expect(before.tombstones).toEqual([alreadyDeleted]);

      // 从旧库得到的台账仍能匹配当时的检查点；文件附带旧摘要不能替换宿主基准。
      const rolledBack = { ...earlierCheckpoint, entries: before.tombstones };
      expect(checkpointFor(rolledBack)).toEqual(earlierCheckpoint);
      const invalidCandidates = [
        [rolledBack, "not at the trusted revision"],
        [{ ...current, revision: current.revision + 1 }, "not at the trusted revision"],
        [{ ...current, lineage: "other-synthetic-source" }, "another lineage"],
        [{ ...current, entries: rolledBack.entries }, "does not match the trusted digest"],
        [{ ...current, entries: [alreadyDeleted, deleted] }, "does not match the trusted digest"],
        [{
          ...current,
          entries: [
            alreadyDeleted,
            { ...deleted, minimum_source_revision: deleted.minimum_source_revision + 1 },
            laterDeleted,
          ],
        }, "does not match the trusted digest"],
      ] as const;
      for (const [candidate, reason] of invalidCandidates) {
        expect(() => verifyAndReconcile(staging, candidate, latest)).toThrow(reason);
        expect(readUnreconciled()).toEqual(before);
      }

      // 独立检查点验证后，仍须确保台账能安全应用到当前暂存副本。
      const conflicting = {
        ...current,
        entries: [
          { ...alreadyDeleted, minimum_source_revision: alreadyDeleted.minimum_source_revision + 1 },
          deleted,
          laterDeleted,
        ],
      };
      expect(() => verifyAndReconcile(staging, conflicting, checkpointFor(conflicting)))
        .toThrow("tombstone history conflict");
      // 第二条新增记录不受支持：第一条已在事务内应用，失败后必须整笔撤销。
      const unsupported: TombstoneLedger = {
        ...current,
        entries: [alreadyDeleted, deleted, { ...laterDeleted, mode: "stop_use" }],
      };
      expect(() => verifyAndReconcile(staging, unsupported, checkpointFor(unsupported)))
        .toThrow("unsupported tombstone");
      expect(readUnreconciled()).toEqual(before);
      verifyAndReconcile(staging, current, latest);
      const firstPass = staging.read((tx) => tx.findFact(oldFact.fact_id));
      verifyAndReconcile(staging, current, latest);
      expect(staging.read((tx) => tx.findFact(oldFact.fact_id))).toEqual(firstPass);
    } finally {
      staging.close();
    }

    const active = openPrivateDomainStore(stagingOptions);
    try {
      const deps = { ...h.deps, store: active };
      const services = createServices(deps);
      const workbench = createWorkbenchServices({
        deps, services,
        actionCenter: createActionCenter({ deps, connector: h.connector, registry: h.registry, channel: h.channel }),
        scheduler: new SchedulerService({ deps, inbox: services.inbox, profiles: [] }),
        unlockCode: TEST_UNLOCK_CODE,
        passkeyAuthenticator: h.authenticator,
      }).workbench;
      workbench.openSession(h.actor, { code: TEST_UNLOCK_CODE });
      const context = workbench.getSnapshot(h.actor).context;
      expect(context.find((fact) => fact.fact_id === oldFact.fact_id)).toMatchObject({
        state: "suppressed",
        value: "（内容已不可用）",
      });
      expect(context.find((fact) => fact.fact_id === kept.fact_id)?.value).toBe(keptValue);
      const page = workbench.getPage(h.actor).body;
      expect(page).not.toContain(oldValue);
      expect(page).not.toContain(correctedValue);
      expect(page).toContain(keptValue);
      for (const rebuild of [false, true]) {
        if (rebuild) services.search.rebuild(h.actor);
        expect(services.search.search(h.actor, { query: oldValue })).toEqual([]);
        expect(services.search.search(h.actor, { query: keptValue })).toHaveLength(1);
      }

      const counts = () => active.read((tx) => [tx.countFacts(), tx.countObjects()]);
      const beforeWriteback = counts();
      for (const input of [
        factInput(oldFact.fact_id, oldValue),
        // 快照里没有该事实行：分别只使用旧 generation 或旧来源版本。
        factInput(laterFact.fact_id, CANARY, laterDeleted.target_generation, laterDeleted.minimum_source_revision),
        factInput(laterFact.fact_id, CANARY, laterDeleted.target_generation + 1, laterDeleted.minimum_source_revision - 1),
      ]) {
        expect(() => services.facts.propose(h.actor, input)).toThrow(expect.objectContaining({ code: "revision_conflict" }));
      }
      expect(counts()).toEqual(beforeWriteback);
      active.read((tx) => {
        expect(() => tx.getObject(oldFact.value_ref)).toThrow(expect.objectContaining({ code: "precondition_failed" }));
        expect(tx.findFact(laterFact.fact_id)).toBeUndefined();
        expect(tx.listTombstones()).toEqual(ledger);
      });
    } finally {
      active.close();
    }
    expect(checkIntegrity(join(restoreRoot, DB_NAME))).toEqual(checkIntegrity(source));
    expect(digest(source)).toBe(sourceBefore);
    expect(digest(oldSnapshot)).toBe(snapshotBefore);
    expect(h.connector.sendCount).toBe(0);
    expect(h.connector.queryCount).toBe(0);
    expect(h.logLines.join("\n")).not.toContain(oldValue);
    expect(h.logLines.join("\n")).not.toContain(correctedValue);
  } finally {
    assertTemporaryRoot();
    h.cleanup();
  }
});
