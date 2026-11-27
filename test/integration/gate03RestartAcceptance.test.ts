import { fork } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it, type TestContext } from "vitest";
import type { RecoveryPhase } from "../support/gate03RestartWorker.js";

function restartFixture({ onTestFinished }: TestContext) {
  const temp = realpathSync(tmpdir());
  const root = mkdtempSync(join(temp, "pi-gate03-restart-"));
  onTestFinished(() => {
    const actual = realpathSync(root);
    if (actual !== root || dirname(actual) !== temp || !basename(actual).startsWith("pi-gate03-restart-")) {
      throw new Error("Unexpected GATE-03 restart root");
    }
    rmSync(actual, { recursive: true });
  });
  const worker = fileURLToPath(new URL("../support/gate03RestartWorker.ts", import.meta.url));
  return async function run(phase: RecoveryPhase) {
    const child = fork(worker, [root], {
      execArgv: ["--experimental-transform-types"],
      stdio: ["ignore", "pipe", "pipe", "ipc"],
      timeout: 7_000,
      killSignal: "SIGKILL",
      windowsHide: true,
    });
    let result: unknown;
    let logs = "";
    child.stdout?.on("data", (bytes: Buffer) => { logs += bytes.toString(); });
    child.stderr?.on("data", (bytes: Buffer) => { logs += bytes.toString(); });
    child.once("message", (reply: unknown) => { result = reply; });
    const closed = once(child, "close");
    child.send(phase);
    const [code, signal] = await closed;
    const secrets = ["GATE03-SYNTHETIC-PROCESS-RESTART"];
    if ("carry" in phase) secrets.push(phase.carry.session.cookie, phase.carry.session.csrf);
    if (phase.phase === "codex-reopen") secrets.push(phase.carry.clientId);
    expect(secrets.every((value) => !logs.includes(value))).toBe(true);
    if (code !== 0) throw new Error(`Synthetic restart phase ${phase.phase} failed (${code ?? signal})\n${logs}`);
    return result;
  };
}

it("GATE-03 retains one unknown dispatch and the device revocation across workbench process restarts", async (context) => {
  const run = restartFixture(context);
  const initial = await run({ phase: "initial" });
  expect(initial).toMatchObject({ sends: 1, queries: 0, carry: expect.any(Object) });
  const { carry } = initial as { carry: Extract<RecoveryPhase, { phase: "reopen" | "revoked" }>["carry"] };
  expect(await run({ phase: "reopen", carry })).toEqual({ recovered: true, sends: 0, queries: 1 });
  expect(await run({ phase: "revoked", carry })).toEqual({ revokedAfterRestart: true, sends: 0, queries: 0 });
}, 25_000);

it("recovers the accepted Codex turn in its original mobile conversation after the workbench process restarts", async (context) => {
  const run = restartFixture(context);
  const initial = await run({ phase: "codex-initial" });
  expect(initial).toMatchObject({ starts: 1, carry: expect.any(Object) });
  const { carry } = initial as { carry: Extract<RecoveryPhase, { phase: "codex-reopen" }>["carry"] };
  expect(await run({ phase: "codex-reopen", carry })).toEqual({ recovered: true, starts: 0, lookups: 3 });
}, 25_000);
