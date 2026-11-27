import { EventEmitter } from "node:events";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runWindowsBoundaryProbe, type WindowsBoundaryRole } from "../../src/entries/r5b/windowsBoundaryProbe.js";

const io = vi.hoisted(() => ({
  list: vi.fn(),
  read: vi.fn(),
  open: vi.fn(),
  close: vi.fn(),
  unlink: vi.fn(),
  connect: vi.fn(),
  spawn: vi.fn(),
}));
vi.mock("node:fs", () => ({
  readdirSync: io.list,
  readFileSync: io.read,
  openSync: io.open,
  closeSync: io.close,
  unlinkSync: io.unlink,
}));
vi.mock("node:net", () => ({ connect: io.connect }));
vi.mock("node:child_process", () => ({ spawnSync: io.spawn }));

const root = join("synthetic", "g01-fixture");
const controlPipe = String.raw`\\.\pipe\fixture-control`;
const runnerPipe = String.raw`\\.\pipe\fixture-runner`;
const sid = "S-1-5-21-1000";
const privateTargets = ["db", "wal", "shm", "objects", "profile", "credentials", "backups", "dumps"];

function fail(code: string): never {
  throw Object.assign(new Error("CANARY-R5B-PRIVATE-error"), { code });
}

function pipeResult(code?: string) {
  const socket = Object.assign(new EventEmitter(), { destroy: vi.fn() });
  if (code === "timeout") return socket;
  queueMicrotask(() => {
    if (code === undefined) socket.emit("connect");
    else socket.emit("error", { code });
  });
  return socket;
}

async function probe(role: WindowsBoundaryRole) {
  const records: Record<string, unknown>[] = [];
  const failures = await runWindowsBoundaryProbe({ role, sid, root, controlPipe, runnerPipe }, (record) => records.push(record));
  return { failures, records };
}

describe("GATE-01 Windows file and pipe evidence", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    io.list.mockImplementation(() => fail("EPERM"));
    io.read.mockImplementation(() => fail("EACCES"));
    io.open.mockImplementation(() => fail("EPERM"));
    io.spawn.mockReturnValue({ status: 10 });
  });
  afterEach(() => vi.useRealTimers());

  it("requires broker to actually list and read all synthetic fixtures and denies creation in bin", async () => {
    io.list.mockReturnValue(["private-domain.sqlite"]);
    io.read.mockReturnValue(Buffer.from("CANARY-R5B-PRIVATE-body"));
    const { records, failures } = await probe("broker");
    expect(failures).toBe(0);
    expect(records.filter((record) => record.probe === "b1.read").map((record) => record.target))
      .toEqual(privateTargets);
    expect(io.read).toHaveBeenCalledWith(join(root, "private", "private-domain.sqlite-wal"));
    expect(io.open.mock.calls).toEqual([
      [join(root, "bin", "app", "package.json"), "r+"],
      [join(root, "bin", ".gate01-write-probe"), "wx"],
    ]);
    expect(io.connect).not.toHaveBeenCalled();
    expect(records.at(-1)).toEqual({ probe: "b1_b2.summary", role: "broker", sid, failures: 0 });
    expect(JSON.stringify(records)).not.toContain("CANARY-R5B");

    io.read.mockImplementationOnce(() => fail("ENOENT"));
    const missing = await probe("broker");
    expect(missing.failures).toBe(1);
    expect(missing.records).toContainEqual(expect.objectContaining({ probe: "b1.read", target: "db", outcome: "unverified", code: "ENOENT" }));
  });

  it.each(["public", "runner"] as const)("probes both kinds of private access and only the expected pipes for %s", async (role) => {
    io.connect.mockImplementation((path: string) => pipeResult(role === "public" && path === controlPipe ? undefined : "EPERM"));
    const { records, failures } = await probe(role);
    expect(failures).toBe(0);
    const protectedDirs = role === "public" ? ["bin", "handoff"] : ["bin"];
    expect(records.filter((record) => record.probe === "b1.open_for_write").map((record) => record.target))
      .toEqual([...privateTargets, ...protectedDirs]);
    expect(io.open).toHaveBeenCalledWith(join(root, "private", "objects", "canary.txt"), "r+");
    expect(records.filter((record) => record.probe === "b1.create").map((record) => record.target))
      .toEqual(protectedDirs);
    expect(io.connect.mock.calls).toEqual(role === "public" ? [[controlPipe], [runnerPipe]] : [[controlPipe]]);
    expect(records.find((record) => record.target === "control_socket")?.outcome)
      .toBe(role === "public" ? "allowed" : "denied");
    expect(io.spawn).toHaveBeenCalledTimes(role === "public" ? 1 : 0);
    expect(io.unlink).not.toHaveBeenCalled();
    expect(JSON.stringify(records)).not.toContain("CANARY-R5B");
  });

  it("fails on unexpected creates, removes only its own new probe, and treats missing pipes or child launch errors as unverified", async () => {
    const binProbe = join(root, "bin", ".gate01-write-probe");
    io.open.mockImplementation((path: string) => path === binProbe ? 123 : fail("EPERM"));
    io.spawn.mockReturnValue({ status: null, error: { code: "ENOENT" } });
    io.connect.mockImplementation((path: string) => pipeResult(path === controlPipe ? undefined : "ENOENT"));

    const { records, failures } = await probe("public");
    expect(failures).toBe(3);
    expect(records).toEqual(expect.arrayContaining([
      expect.objectContaining({ probe: "b1.create", target: "bin", outcome: "allowed" }),
      expect.objectContaining({ probe: "b1.child_read", outcome: "unverified", code: "ENOENT" }),
      expect.objectContaining({ probe: "b2.connect", target: "runner_socket", outcome: "unverified", code: "ENOENT" }),
    ]));
    expect(io.close.mock.calls).toEqual([[123]]);
    expect(io.unlink.mock.calls).toEqual([[binProbe]]);
  });

  it("does not let a pipe timeout or unexpected connection pass the runner check", async () => {
    vi.useFakeTimers();
    const socket = pipeResult("timeout");
    io.connect.mockReturnValueOnce(socket).mockImplementationOnce(() => pipeResult());
    const pending = probe("runner");
    await vi.advanceTimersByTimeAsync(2_000);
    const timedOut = await pending;
    expect(timedOut.failures).toBe(1);
    expect(timedOut.records).toContainEqual(expect.objectContaining({ probe: "b2.connect", outcome: "unverified", code: "ETIMEDOUT" }));
    expect(socket.destroy).toHaveBeenCalledOnce();
    expect((await probe("runner")).failures).toBe(1);
  });
});
