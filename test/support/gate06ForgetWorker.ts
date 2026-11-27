/** Drives the real forget transaction in a disposable child, with no recovery code. */
import { realpathSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname } from "node:path";

const [dataRoot, pending, factId, revision, generation, now] = process.argv.slice(2);
const send = process.send?.bind(process);
if (
  send === undefined || dataRoot === undefined || pending === undefined ||
  factId !== "fact_gate06_interrupted" || now === undefined ||
  realpathSync(dataRoot) !== dataRoot || dirname(dataRoot) !== realpathSync(tmpdir()) ||
  !basename(dataRoot).startsWith("pi-personal-agent-test-")
) {
  throw new Error("expected the GATE-06 temporary fixture and an IPC parent");
}

// Run the repo's TypeScript sources without a separate build or dependency.
registerHooks({
  resolve(specifier, context, nextResolve) {
    const useSource = context.parentURL?.endsWith(".ts") &&
      specifier.startsWith(".") && specifier.endsWith(".js");
    return nextResolve(useSource ? specifier.slice(0, -3) + ".ts" : specifier, context);
  },
});

const { ForgetService } = await import("../../src/application/forgetService.js");
const { DEFAULT_STORE_LIMITS } = await import("../../src/contracts/common.js");
const { CryptoIdGenerator } = await import("../../src/infrastructure/cryptoIds.js");
const { openPrivateDomainStore } = await import("../../src/infrastructure/sqlite/domainStore.js");
const { JsonLineSafeLogger } = await import("../../src/ports/logger.js");

const clock = { now: () => now };
const logger = new JsonLineSafeLogger({ sink: () => undefined });
const store = openPrivateDomainStore({ dataRoot, clock, logger });
try {
  const ids = new CryptoIdGenerator();
  const forget = new ForgetService({
    store, clock, logger, limits: DEFAULT_STORE_LIMITS,
    ids: { next: (kind) => kind === "tombstone" ? pending : ids.next(kind) },
  });
  const result = forget.forget(
    { actor_id: "test-local-workbench", surface: "local_workbench", verified: true },
    {
      target_kind: "fact",
      target_id: factId,
      expected_revision: Number(revision),
      expected_generation: Number(generation),
      mode: "delete_local",
    },
  );
  // Leave SQLite open after COMMIT. Only the test parent decides when to terminate us.
  const disconnected = new Promise<void>((resolve) => process.once("disconnect", resolve));
  send(result.tombstone.tombstone_id);
  await disconnected;
} finally {
  store.close();
}
