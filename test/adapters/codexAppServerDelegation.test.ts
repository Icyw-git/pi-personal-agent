import { createInterface } from "node:readline";
import { resolve } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, expect, it, vi } from "vitest";
import { CodexAppServerConnection } from "../../src/adapters/codex/appServerConnection.js";
import { createCodexAppServerDelegation } from "../../src/adapters/codex/appServerDelegation.js";

interface Packet {
  id?: number;
  method?: string;
  params?: Record<string, unknown>;
  error?: { code: number; message: string };
}

const disposers: (() => void)[] = [];
afterEach(() => {
  while (disposers.length) disposers.pop()?.();
  vi.restoreAllMocks();
});
const cwd = resolve("synthetic-codex-snapshot");
const model = { id: "synthetic-preset", model: "synthetic-model", supportedReasoningEfforts: [{ reasoningEffort: "high" }] };
const permissionProfile = "pi-delegation-read";
const profiles = { data: [{ id: permissionProfile, allowed: true }], nextCursor: null };
const opened = (id: string) => ({
  thread: { id, status: { type: "idle" } }, model: model.model, activePermissionProfile: { id: permissionProfile },
  runtimeWorkspaceRoots: [cwd], approvalPolicy: "never",
});

function wire(reply: (request: Packet, send: (message: unknown) => void) => unknown) {
  const stdout = new PassThrough();
  const stdin = new PassThrough();
  const received: Packet[] = [];
  const connection = new CodexAppServerConnection(stdout, stdin, 2_000);
  const client = createInterface({ input: stdin, crlfDelay: Infinity });
  const send = (message: unknown) => stdout.write(`${JSON.stringify(message)}\n`);
  client.on("line", (line) => {
    const request = JSON.parse(line) as Packet;
    received.push(request);
    if (request.id === undefined || request.method === undefined) return;
    const result = reply(request, send);
    if (result !== undefined) send({ id: request.id, result });
  });
  disposers.push(() => { connection.close(); client.close(); stdout.destroy(); stdin.destroy(); });
  return { connection, received, send, stdout };
}

it("opens a bounded read-only turn with exact settings, then restores the answer by thread and turn", async () => {
  const now = vi.spyOn(performance, "now").mockReturnValue(1);
  const { connection, received } = wire((request) => {
    switch (request.method) {
      case "initialize": return { userAgent: "synthetic-server" };
      case "permissionProfile/list": return profiles;
      case "model/list": return request.params?.cursor === undefined
        ? { data: [{ ...model, id: "hidden-model", hidden: true }], nextCursor: "more-models" }
        : { data: [model], nextCursor: null };
      case "thread/start": return opened("thread-report");
      case "turn/start": return { turn: { id: "turn-report", status: "inProgress" } };
      case "thread/turns/list":
        if (request.params?.cursor === undefined) return { data: [{ id: "turn-neighbor", status: "completed" }], nextCursor: "more-turns" };
        return { data: [{ id: "turn-report", status: "completed" }], nextCursor: null };
      case "thread/items/list": return request.params?.cursor === undefined
        ? { data: [{ turnId: "turn-report", item: { type: "agentMessage", phase: "commentary", text: "定位中" } }], nextCursor: "older-items" }
        : { data: [{ turnId: "turn-report", item: { type: "agentMessage", phase: "final_answer", text: JSON.stringify({ answer: "合成结果", sources: [{ path: "report.ts", line: 3 }] }) } }], nextCursor: null };
      default: throw new Error(`Unexpected method ${request.method}`);
    }
  });
  const runner = await createCodexAppServerDelegation({
    rpc: connection, profileId: "synthetic-profile", permissionProfile, snapshotRoots: new Map([["snapshot-report", cwd]]),
  });
  expect([...runner.models]).toEqual([[model.model, ["high"]]]);
  await expect(runner.start({ delegation_id: "not-visible", brief: "分析合成报表", model: model.model, effort: "low", snapshot_id: "snapshot-report" }))
    .rejects.toMatchObject({ code: "precondition_failed" });
  await expect(runner.start({ delegation_id: "not-visible", brief: "分析合成报表", model: model.model, effort: "high", snapshot_id: "missing" }))
    .rejects.toMatchObject({ code: "scope_denied" });
  expect(received.map(({ method }) => method)).toEqual(["initialize", "initialized", "permissionProfile/list", "model/list", "model/list"]);

  const run = await runner.start({ delegation_id: "not-visible", brief: "分析合成报表", model: model.model, effort: "high", snapshot_id: "snapshot-report" });
  expect(run).toEqual({ session_ref: "thread-report", run_ref: "turn-report" });
  expect(received.find(({ method }) => method === "thread/start")?.params).toMatchObject({ historyMode: "paginated" });
  expect(received.find(({ method }) => method === "turn/start")?.params).toMatchObject({
    threadId: "thread-report", cwd, model: model.model, effort: "high", approvalPolicy: "never",
    permissions: permissionProfile, runtimeWorkspaceRoots: [cwd],
  });
  expect(received.find(({ method }) => method === "turn/start")?.params).not.toHaveProperty("sandboxPolicy");
  expect(JSON.stringify(received)).not.toContain("not-visible");
  await expect(runner.lookup(run)).resolves.toBeUndefined();
  expect(received.some(({ method }) => method === "thread/turns/list")).toBe(false);
  now.mockReturnValue(6_002);
  await expect(runner.lookup(run)).resolves.toEqual({
    state: "completed", run, answer: "合成结果", sources: [{ path: "report.ts", line: 3 }],
  });
  expect(received.filter(({ method }) => method === "turn/start")).toHaveLength(1);
  expect(received.filter(({ method }) => method === "thread/items/list").every(({ params }) =>
    params?.threadId === run.session_ref && params.turnId === run.run_ref)).toBe(true);
});

it("resumes the selected thread and treats interrupt acknowledgement separately from terminal cancellation", async () => {
  const { connection, received, send } = wire((request) => {
    switch (request.method) {
      case "initialize": return {};
      case "permissionProfile/list": return profiles;
      case "model/list": return { data: [model] };
      case "thread/read": return { thread: { id: "thread-saved", status: { type: "notLoaded" } } };
      case "thread/resume": return opened("thread-saved");
      case "turn/start": return { turn: { id: "turn-next", status: "inProgress" } };
      case "turn/steer": return { turnId: "turn-next" };
      case "turn/interrupt": return {};
      default: throw new Error(`Unexpected method ${request.method}`);
    }
  });
  const runner = await createCodexAppServerDelegation({ rpc: connection, profileId: "synthetic-profile", permissionProfile, snapshotRoots: new Map([["snapshot", cwd]]) });
  const run = await runner.start({ delegation_id: "job", brief: "继续核对", model: model.model, effort: "high", snapshot_id: "snapshot", session_ref: "thread-saved" });
  expect(received.find(({ method }) => method === "thread/resume")?.params).toMatchObject({ threadId: "thread-saved", excludeTurns: true });
  await runner.steer(run, "补充检查反向差额。", "steer-job");
  expect(received.find(({ method }) => method === "turn/steer")?.params).toMatchObject({
    threadId: "thread-saved", expectedTurnId: "turn-next",
    input: [{ type: "text", text: "补充检查反向差额。", text_elements: [] }],
  });
  expect(received.find(({ method }) => method === "turn/steer")?.params?.clientUserMessageId)
    .toMatch(/^[a-f0-9]{64}$/u);
  await runner.cancel(run);
  expect(received.find(({ method }) => method === "turn/interrupt")?.params).toEqual({ threadId: "thread-saved", turnId: "turn-next" });
  await expect(runner.lookup(run)).resolves.toBeUndefined();
  send({ method: "turn/completed", params: { threadId: run.session_ref, turn: { id: run.run_ref, status: "interrupted" } } });
  await expect(runner.lookup(run)).resolves.toEqual({ state: "cancelled", run });
});

it("uses matching stdio activity before the start reply and waits for a delayed final item", async () => {
  const event = (turnId: string, item: object, threadId = "thread-events") => ({
    method: "item/started", params: { threadId, turnId, item },
  });
  const turnId = "turn-events";
  let paged = 0;
  const { connection, received, send } = wire((request, emit) => {
    switch (request.method) {
      case "initialize": return {};
      case "permissionProfile/list": return profiles;
      case "model/list": return { data: [model] };
      case "thread/start": return opened("thread-events");
      case "turn/start":
        emit(event(turnId, { type: "commandExecution", command: "synthetic-private-command", commandActions: [{ type: "read", path: "private-file.ts" }] }));
        return { turn: { id: turnId, status: "inProgress" } };
      case "thread/items/list": return paged++ === 0 ? { data: [] } : { data: [{
        turnId, item: { type: "agentMessage", phase: "final_answer", text: '{"answer":"核对完成","sources":[]}' },
      }] };
      default: throw new Error(`Unexpected method ${request.method}`);
    }
  });
  const runner = await createCodexAppServerDelegation({ rpc: connection, profileId: "synthetic-profile", permissionProfile, snapshotRoots: new Map([["snapshot", cwd]]) });
  const run = await runner.start({ delegation_id: "job", brief: "核对", model: model.model, effort: "high", snapshot_id: "snapshot" });
  const first = await runner.lookup(run);
  expect(first).toEqual({ state: "running", run, progress: { phase: "reading", sequence: 1 } });
  expect(JSON.stringify(first)).not.toMatch(/synthetic-private-command|private-file\.ts/u);

  send(event("neighbor-turn", { type: "agentMessage", phase: "final_answer" }));
  send(event(turnId, { type: "agentMessage", phase: "final_answer" }, "neighbor-thread"));
  await expect(runner.lookup(run)).resolves.toEqual(first);
  send(event(turnId, { type: "commandExecution", commandActions: [{ type: "search" }] }));
  await expect(runner.lookup(run)).resolves.toEqual({ state: "running", run, progress: { phase: "searching", sequence: 2 } });
  send(event(turnId, { type: "agentMessage", phase: "final_answer", text: "未定稿" }));
  await expect(runner.lookup(run)).resolves.toEqual({ state: "running", run, progress: { phase: "composing", sequence: 3 } });

  send({ method: "turn/completed", params: { threadId: run.session_ref, turn: { id: run.run_ref, status: "completed" } } });
  await expect(runner.lookup(run)).resolves.toBeUndefined();
  await expect(runner.lookup(run)).resolves.toEqual({ state: "completed", run, answer: "核对完成", sources: [] });
  expect(received.some(({ method }) => method === "thread/turns/list")).toBe(false);
});

it("requires the named profile before advertising models and refuses a thread using a wider scope", async () => {
  let allowed = false;
  const decide = (request: Packet) => {
    switch (request.method) {
      case "initialize": return {};
      case "permissionProfile/list": return { data: [{ id: permissionProfile, allowed }] };
      case "model/list": return { data: [model] };
      case "thread/start": return { ...opened("thread-scope"), runtimeWorkspaceRoots: [cwd, resolve("unapproved")] };
      default: throw new Error(`Unexpected method ${request.method}`);
    }
  };
  const denied = wire(decide);
  const options = { profileId: "synthetic-profile", permissionProfile, snapshotRoots: new Map([["snapshot", cwd]]) };
  await expect(createCodexAppServerDelegation({ ...options, rpc: denied.connection })).rejects.toMatchObject({ code: "precondition_failed" });
  expect(denied.received.some(({ method }) => method === "model/list")).toBe(false);
  allowed = true;
  const wider = wire(decide);
  const runner = await createCodexAppServerDelegation({ ...options, rpc: wider.connection });
  await expect(runner.start({ delegation_id: "job", brief: "核对", model: model.model, effort: "high", snapshot_id: "snapshot" }))
    .rejects.toMatchObject({ code: "precondition_failed" });
  expect(wider.received.some(({ method }) => method === "turn/start")).toBe(false);
});

it("refuses an unsolicited approval and settles outstanding requests on disconnect", async () => {
  const { connection, received, send, stdout } = wire(() => undefined);
  const pending = connection.request("thread/start", {});
  const rejected = expect(pending).rejects.toMatchObject({ code: "connector_unavailable" });
  send({ id: 1, method: "item/commandExecution/requestApproval", params: { command: "unused-synthetic-command" } });
  await new Promise<void>((resolveQueued) => setImmediate(resolveQueued));
  expect(received[1]).toEqual({ id: 1, error: { code: -32601, message: "Interactive request is not available" } });
  stdout.end();
  await rejected;
  await expect(connection.request("turn/start", {})).rejects.toMatchObject({ code: "connector_unavailable" });
});

it("reports Windows file restrictions before dispatch without exposing the server error", async () => {
  const { connection, received } = wire((request, send) => {
    switch (request.method) {
      case "initialize": return {};
      case "permissionProfile/list": return profiles;
      case "model/list": return { data: [model] };
      case "thread/start":
        send({ id: request.id, error: {
          code: -32603,
          message: "fixture path canary: windows unelevated restricted-token sandbox cannot enforce split filesystem read restrictions directly; refusing to run unsandboxed",
        } });
        return undefined;
      default: throw new Error(`Unexpected method ${request.method}`);
    }
  });
  const runner = await createCodexAppServerDelegation({
    rpc: connection, profileId: "synthetic", permissionProfile, snapshotRoots: new Map([["snapshot", cwd]]),
  });
  const start = runner.start({
    delegation_id: "job", brief: "核对合成文件", model: model.model, effort: "high", snapshot_id: "snapshot",
  });
  await expect(start).rejects.toMatchObject({ reason: "windows_file_scope_unavailable" });
  await expect(start).rejects.not.toThrow(/fixture path canary/u);
  expect(received.some(({ method }) => method === "turn/start")).toBe(false);
});

it("binds the session before dispatch and recovers only a matching Codex user message", async () => {
  let boundSession: string | undefined;
  let clientId: unknown;
  const { connection, received } = wire((request, send) => {
    switch (request.method) {
      case "initialize": return {};
      case "permissionProfile/list": return profiles;
      case "model/list": return { data: [model] };
      case "thread/start": return opened("recovery-thread");
      case "turn/start":
        expect(boundSession).toBe("recovery-thread");
        clientId = request.params?.clientUserMessageId;
        expect(clientId).toMatch(/^[a-f0-9]{64}$/u);
        send({ id: request.id, error: { code: -32603, message: "Simulated lost receipt" } });
        return undefined;
      case "thread/items/list":
        expect(request.params?.threadId).toBe("recovery-thread");
        expect(request.params).not.toHaveProperty("turnId");
        return request.params?.cursor === undefined ? {
          data: [
            { turnId: "neighbor", item: { type: "userMessage", clientId: "another-job" } },
            { turnId: "generated", item: { type: "agentMessage", clientId } },
          ],
          nextCursor: "recover-page",
        } : {
          data: [{ turnId: "original-run", item: { type: "userMessage", clientId } }],
        };
      default: throw new Error(`Unexpected method ${request.method}`);
    }
  });
  const runner = await createCodexAppServerDelegation({
    rpc: connection, profileId: "synthetic", permissionProfile, snapshotRoots: new Map([["snapshot", cwd]]),
  });
  await expect(runner.start({
    delegation_id: "recovery-case", brief: "核对合成文件", model: model.model, effort: "high", snapshot_id: "snapshot",
  }, (session) => { boundSession = session; })).rejects.toMatchObject({ code: "connector_response_invalid" });
  await expect(runner.findStartedRun("recovery-thread", "unmatched")).resolves.toBeUndefined();
  await expect(runner.findStartedRun("recovery-thread", "recovery-case"))
    .resolves.toEqual({ session_ref: "recovery-thread", run_ref: "original-run" });
  expect(received.filter(({ method }) => method === "turn/start")).toHaveLength(1);
});

it("leaves an active Codex session untouched when starting a separate delegation", async () => {
  const { connection, received } = wire(({ method }) => {
    switch (method) {
      case "initialize": return {};
      case "permissionProfile/list": return profiles;
      case "model/list": return { data: [model] };
      case "thread/read": return {
        thread: { id: "thread-in-use", status: { type: "active", activeFlags: ["waitingOnUserInput"] } },
      };
      default: throw new Error(`Unexpected method ${method}`);
    }
  });
  const runner = await createCodexAppServerDelegation({
    rpc: connection, profileId: "synthetic", permissionProfile, snapshotRoots: new Map([["snapshot", cwd]]),
  });
  await expect(runner.start({
    delegation_id: "another-job", brief: "核对合成文件", model: model.model, effort: "high",
    snapshot_id: "snapshot", session_ref: "thread-in-use",
  })).rejects.toMatchObject({ code: "run_already_active", reason: "session_unavailable" });
  expect(received.some(({ method }) => method === "thread/resume" || method === "turn/start" || method === "turn/steer")).toBe(false);
});
