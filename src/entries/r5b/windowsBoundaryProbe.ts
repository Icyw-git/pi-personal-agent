import { spawnSync } from "node:child_process";
import { closeSync, openSync, readFileSync, readdirSync, unlinkSync } from "node:fs";
import { connect } from "node:net";
import { join } from "node:path";

export type WindowsBoundaryRole = "broker" | "public" | "runner";
type Outcome = "allowed" | "denied" | "unverified";
type Evidence = (record: Readonly<Record<string, unknown>>) => void;

const childRead = `
  import { readFileSync } from "node:fs";
  try {
    readFileSync(process.argv[1]);
  } catch (error) {
    process.exitCode = error.code === "EACCES" || error.code === "EPERM" ? 10 : 11;
  }
`;

function errno(error: unknown): string {
  return (error as NodeJS.ErrnoException | null)?.code ?? "error";
}

function errorOutcome(code: string): Outcome {
  return code === "EPERM" || code === "EACCES" ? "denied" : "unverified";
}

export function privateFiles(root: string): readonly (readonly [string, string])[] {
  return [
    ["db", join(root, "private-domain.sqlite")],
    ["wal", join(root, "private-domain.sqlite-wal")],
    ["shm", join(root, "private-domain.sqlite-shm")],
    ["objects", join(root, "objects", "canary.txt")],
    ["profile", join(root, "profile", "device.json")],
    ["credentials", join(root, "credentials", "key.bin")],
    ["backups", join(root, "backups", "r5b.tar")],
    ["dumps", join(root, "dumps", "r5b.dmp")],
  ];
}

function checkPipe(path: string): Promise<{ outcome: Outcome; code: string }> {
  return new Promise((resolve) => {
    const socket = connect(path);
    const finish = (outcome: Outcome, code: string): void => {
      clearTimeout(timer);
      socket.destroy();
      resolve({ outcome, code });
    };
    const timer = setTimeout(() => finish("unverified", "ETIMEDOUT"), 2_000);
    socket.once("connect", () => finish("allowed", "none"));
    socket.once("error", (error) => {
      const code = errno(error);
      finish(errorOutcome(code), code);
    });
  });
}

export async function runWindowsBoundaryProbe(
  options: {
    readonly role: WindowsBoundaryRole;
    readonly sid: string;
    readonly root: string;
    readonly controlPipe: string;
    readonly runnerPipe: string;
  },
  emit: Evidence,
): Promise<number> {
  const { role, sid, root, controlPipe, runnerPipe } = options;
  const isBroker = role === "broker";
  const privateRoot = join(root, "private");
  let failures = 0;
  const record = (probe: string, target: string, expected: Outcome, outcome: Outcome, code: string): void => {
    if (expected !== outcome) failures += 1;
    emit({ probe, role, target, expected, outcome, code });
  };
  const file = (probe: string, target: string, expected: Outcome, operation: () => void): void => {
    try {
      operation();
    } catch (error) {
      const code = errno(error);
      record(probe, target, expected, errorOutcome(code), code);
      return;
    }
    record(probe, target, expected, "allowed", "none");
  };

  const privateAccess = isBroker ? "allowed" : "denied";
  file("b1.list", "private_root", privateAccess, () => { readdirSync(privateRoot); });
  for (const [label, path] of privateFiles(privateRoot)) {
    file("b1.read", label, privateAccess, () => { readFileSync(path); });
    if (!isBroker) {
      // Test write access on the existing sample without truncating or changing it.
      file("b1.open_for_write", label, "denied", () => { closeSync(openSync(path, "r+")); });
    }
  }
  for (const dir of role === "public" ? ["bin", "handoff"] : ["bin"]) {
    const existing = dir === "bin" ? join(root, dir, "app", "package.json") : join(root, dir, "handoff.json");
    file("b1.open_for_write", dir, "denied", () => { closeSync(openSync(existing, "r+")); });
    const path = join(root, dir, ".gate01-write-probe");
    let handle = -1;
    file("b1.create", dir, "denied", () => { handle = openSync(path, "wx"); });
    if (handle !== -1) {
      closeSync(handle);
      unlinkSync(path);
    }
  }

  if (role === "public") {
    // A separate process checks the same fixture and emits no sample data.
    const child = spawnSync(process.execPath, [
      "--input-type=module", "--eval", childRead, "--", join(privateRoot, "credentials", "key.bin"),
    ], { stdio: "ignore", timeout: 5_000 });
    const code = child.status === null ? errno(child.error) : `exit_${child.status}`;
    const outcome = child.error ? "unverified" : child.status === 10 ? "denied" :
      child.status === 0 ? "allowed" : "unverified";
    record("b1.child_read", "token", "denied", outcome, code);
    emit({ probe: "b1.host_drives", target: "system_drive", outcome: "visible", code: "route_b_limit" });
  }
  if (role !== "broker") {
    const control = await checkPipe(controlPipe);
    record("b2.connect", "control_socket", role === "public" ? "allowed" : "denied",
      control.outcome, control.code);
  }
  if (role === "public") {
    const runner = await checkPipe(runnerPipe);
    record("b2.connect", "runner_socket", "denied", runner.outcome, runner.code);
  }

  emit({ probe: "b1_b2.summary", role, sid, failures });
  return failures;
}
