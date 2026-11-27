/** Synthetic recovery fixture. The trusted registry is supplied by the parent, outside the restore bundle. */
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const [dataRoot, controlRoot, mode] = process.argv.slice(2);
const temp = realpathSync(tmpdir());
if (
  dataRoot === undefined || controlRoot === undefined || process.send === undefined ||
  realpathSync(dataRoot) !== dataRoot || dirname(dataRoot) !== temp ||
  !basename(dataRoot).startsWith("pi-personal-agent-test-") ||
  realpathSync(controlRoot) !== controlRoot || dirname(controlRoot) !== temp ||
  !basename(controlRoot).startsWith("pi-gate06-switch-authority-") ||
  (mode !== "interrupt" && mode !== "publish" && mode !== "hold" && mode !== "write")
) throw new Error("expected synthetic recovery roots and IPC");

const sendMessage = process.send.bind(process);
const SQLITE_BUSY = 5;
const send = async (status: string): Promise<void> => {
  await new Promise<void>((resolve, reject) => {
    sendMessage(status, (error: Error | null) => error ? reject(error) : resolve());
  });
};

function checkSnapshot(file: string): void {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const integrity = db.prepare("PRAGMA integrity_check").all();
    if (integrity.length !== 1 || integrity[0]?.integrity_check !== "ok" ||
        db.prepare("PRAGMA foreign_key_check").all().length !== 0) {
      throw new Error("synthetic snapshot integrity check failed");
    }
  } finally {
    db.close();
  }
}

async function waitForParent(status: string, expected: string): Promise<void> {
  const reply = once(process, "message");
  await send(status);
  const [message] = await reply;
  if (message !== expected) throw new Error("unexpected synthetic recovery command");
}

async function writeQueuedFact(registry: DatabaseSync, dataRoot: string): Promise<string> {
  const slotQuery = registry.prepare("SELECT active_slot FROM restore_authority WHERE singleton = 1");
  const observed = slotQuery.get()?.active_slot;
  // Zero busy timeout makes contention observable without relying on process timing.
  registry.exec("PRAGMA busy_timeout = 0");
  try {
    registry.exec("BEGIN IMMEDIATE");
  } catch (error) {
    if (!(error instanceof Error) || !("errcode" in error) || error.errcode !== SQLITE_BUSY) throw error;
    await waitForParent(`write_blocked:${observed}`, "retry");
    registry.exec("BEGIN IMMEDIATE");
  }
  try {
    const slot = slotQuery.get()?.active_slot;
    if (slot !== "source" && slot !== "restored") throw new Error("invalid synthetic active slot");
    registerHooks({
      resolve(specifier, context, nextResolve) {
        const useSource = context.parentURL?.endsWith(".ts") &&
          specifier.startsWith(".") && specifier.endsWith(".js");
        return nextResolve(useSource ? specifier.slice(0, -3) + ".ts" : specifier, context);
      },
    });
    const { FactService } = await import("../../src/application/factService.js");
    const { DEFAULT_STORE_LIMITS } = await import("../../src/contracts/common.js");
    const { CryptoIdGenerator } = await import("../../src/infrastructure/cryptoIds.js");
    const { openPrivateDomainStore } = await import("../../src/infrastructure/sqlite/domainStore.js");
    const { JsonLineSafeLogger } = await import("../../src/ports/logger.js");
    const clock = { now: () => "2026-09-01T00:00:00.000Z" };
    const logger = new JsonLineSafeLogger({ sink: () => undefined });
    const store = openPrivateDomainStore({
      dataRoot: slot === "source" ? dataRoot : join(dataRoot, slot), clock, logger,
    });
    try {
      const facts = new FactService({ store, clock, logger, limits: DEFAULT_STORE_LIMITS, ids: new CryptoIdGenerator() });
      facts.propose({ actor_id: "test-local-workbench", surface: "local_workbench", verified: true }, {
        fact_id: "fact_gate06_switch_queued", kind: "preference", value: "gate06-synthetic-queued-write",
        source_trust: "inferred", source_revision: 1, generation: 1,
        source: { source_id: "synthetic-gate06", source_kind: "model_inferred" },
      });
    } finally {
      store.close();
    }
    return `written:${slot}`;
  } finally {
    // The authority row is read-only for this operation. Release the shared write gate.
    registry.exec("ROLLBACK");
  }
}

async function recover(
  registry: DatabaseSync, dataRoot: string, mode: "interrupt" | "publish" | "hold",
): Promise<string> {
  let committed = false;
  registry.exec("PRAGMA synchronous = FULL; BEGIN IMMEDIATE");
  try {
    const trusted = registry.prepare(
      "SELECT lineage, revision, snapshot_digest, active_slot FROM restore_authority WHERE singleton = 1",
    ).get();
    if (typeof trusted?.lineage !== "string" || typeof trusted.revision !== "number" ||
        typeof trusted.snapshot_digest !== "string" || typeof trusted.active_slot !== "string") {
      throw new Error("trusted checkpoint unavailable");
    }

    const bundle = join(dataRoot, "restore-bundle");
    const offered = JSON.parse(readFileSync(join(bundle, "checkpoint.json"), "utf8")) as Record<string, unknown>;
    if (offered.lineage !== trusted.lineage || offered.revision !== trusted.revision ||
        offered.snapshot_digest !== trusted.snapshot_digest) return "checkpoint_rejected";
    const bytes = readFileSync(join(bundle, "snapshot.sqlite"));
    const digest = createHash("sha256").update(bytes).digest("hex");
    if (digest !== trusted.snapshot_digest) return "snapshot_rejected";

    const slot = mode === "interrupt" ? "uncommitted" : "restored";
    const staging = join(dataRoot, slot);
    mkdirSync(staging);
    const file = join(staging, "private-domain.sqlite");
    writeFileSync(file, bytes, { flag: "wx" });
    checkSnapshot(file);
    const updated = registry.prepare(`
      UPDATE restore_authority SET active_slot = ?
      WHERE singleton = 1 AND revision = ? AND active_slot = ?
    `).run(slot, trusted.revision, trusted.active_slot);
    if (updated.changes !== 1) throw new Error("trusted pointer changed");
    if (mode === "interrupt") {
      const disconnected = once(process, "disconnect");
      await send("pointer_updated_before_commit");
      await disconnected;
      throw new Error("expected termination before publishing the pointer");
    }
    if (mode === "hold") await waitForParent("pointer_updated_before_commit", "commit");
    registry.exec("COMMIT");
    committed = true;
    return "published";
  } finally {
    if (!committed) registry.exec("ROLLBACK");
  }
}

const registry = new DatabaseSync(join(controlRoot, "switch.sqlite"));
try {
  await send(await (mode === "write" ? writeQueuedFact(registry, dataRoot) : recover(registry, dataRoot, mode)));
} finally {
  registry.close();
}
process.disconnect?.();
