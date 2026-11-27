import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { InMemoryCredentialStore } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/compat";
import { openCodexAppServerProcess } from "../../src/adapters/codex/appServerProcess.js";
import { SUGGEST_AGENT_DELEGATION } from "../../src/application/privateDelegationAgentTools.js";
import { MOBILE_CSRF_HEADER } from "../../src/contracts/mobileHttp.js";
import { parsePersonalAgentRehearsalConfig } from "../../src/contracts/personalAgentHost.js";
import { checkPersonalAgentRehearsalCodex, createPersonalAgentRehearsal } from "../../src/entries/personalAgentHost.js";

const roots: string[] = [];
const parent = realpathSync(tmpdir());
afterEach(() => {
  for (const root of roots.splice(0)) {
    if (dirname(realpathSync(root)) !== parent || !basename(root).startsWith("pi-codex-process-")) throw new Error("Unexpected fixture directory");
    rmSync(root, { recursive: true, force: true });
  }
});

function fixture(allowed: boolean, staysOpen = false, threadRefused = false) {
  const root = mkdtempSync(join(parent, "pi-codex-process-"));
  roots.push(root);
  const profileDirectory = join(root, "profile");
  const snapshotDirectory = join(root, "repo");
  mkdirSync(profileDirectory);
  mkdirSync(snapshotDirectory);
  writeFileSync(join(snapshotDirectory, "report.txt"), "合成报告\n");
  const permissionProfile = "pi-read-snapshot";
  const completedTurn = { id: "synthetic-worker-turn", status: "completed" };
  const responses = {
    initialize: {},
    "permissionProfile/list": { data: [{ id: permissionProfile, allowed }] },
    "model/list": { data: [{ id: "test-preset", model: "test-model", supportedReasoningEfforts: [{ reasoningEffort: "medium" }] }] },
    "thread/start": {
      thread: { id: "synthetic-worker-thread" },
      model: "test-model",
      activePermissionProfile: { id: permissionProfile },
      runtimeWorkspaceRoots: [snapshotDirectory],
      approvalPolicy: "never",
    },
    "turn/start": { turn: completedTurn },
    "thread/turns/list": { data: [completedTurn] },
    "thread/items/list": { data: [{ turnId: completedTurn.id, item: {
      type: "agentMessage", phase: "final_answer", text: JSON.stringify({
        answer: "合成 Codex 答复", sources: [{ path: "report.txt", line: 1 }],
      }),
    } }] },
  };
  writeFileSync(join(root, "app-server"), `
const { createInterface } = require('node:readline');
const { appendFileSync, writeFileSync } = require('node:fs');
const expected = ${JSON.stringify(profileDirectory)};
if (process.env.CODEX_HOME !== expected || process.argv[2] !== '--listen' || process.argv[3] !== 'stdio://') process.exit(2);
process.on('exit', () => writeFileSync(${JSON.stringify(join(root, "worker-exit"))}, 'closed'));
const responses = ${JSON.stringify(responses)};
const client = createInterface({ input: process.stdin });
client.on('line', (line) => {
  const packet = JSON.parse(line);
  if (packet.id === undefined) return;
  if (packet.method === 'thread/start' || packet.method === 'turn/start') {
    appendFileSync(${JSON.stringify(join(root, "worker-requests"))}, JSON.stringify(packet) + '\\n');
  }
  if (${threadRefused} && packet.method === 'thread/start') {
    process.stdout.write(JSON.stringify({ id: packet.id, error: {
      code: -32603, message: 'windows unelevated restricted-token sandbox cannot enforce split filesystem read restrictions'
    } }) + '\\n');
    return;
  }
  process.stdout.write(JSON.stringify({ id: packet.id, result: responses[packet.method] }) + '\\n');
});
${staysOpen ? "setInterval(() => {}, 1000);" : ""}
`, { encoding: "utf8" });
  return {
    executable: process.execPath, workingDirectory: root, profileDirectory, permissionProfile,
    profileId: "synthetic-profile", snapshotRoots: new Map([["synthetic-repo", snapshotDirectory]]),
  };
}

function rehearsalCodexConfig(options: ReturnType<typeof fixture>) {
  return {
    executable: options.executable,
    profile_directory: options.profileDirectory,
    working_directory: options.workingDirectory,
    profile_id: options.profileId,
    permission_profile: options.permissionProfile,
    snapshots: [{
      snapshot_id: "synthetic-repo", snapshot_label: "合成目录",
      root: options.snapshotRoots.get("synthetic-repo")!, files: [{ path: "report.txt", lines: 1 }],
    }],
  };
}

it("starts one actual local stdio replacement with its dedicated child environment and closes it", async () => {
  const options = fixture(true);
  const launch = vi.fn<NonNullable<Parameters<typeof openCodexAppServerProcess>[1]>>((file, args, settings) => spawn(file, args, settings));
  const worker = await openCodexAppServerProcess(options, launch);
  try {
    expect(worker.runner.models.get("test-model")).toEqual(["medium"]);
    expect(launch).toHaveBeenCalledExactlyOnceWith(process.execPath, ["app-server", "--listen", "stdio://"], expect.objectContaining({
      cwd: options.workingDirectory, shell: false, stdio: ["pipe", "pipe", "ignore"],
    }));
    const env = launch.mock.calls[0]?.[2].env;
    expect(env?.CODEX_HOME).toBe(options.profileDirectory);
    expect(env).toEqual({
      CODEX_HOME: options.profileDirectory,
      ...(process.env.SystemRoot === undefined ? {} : { SystemRoot: process.env.SystemRoot }),
      ...(process.platform !== "win32" || process.env.LOCALAPPDATA === undefined
        ? {} : { LOCALAPPDATA: process.env.LOCALAPPDATA }),
    });
    const closing = worker.close();
    expect(worker.close()).toBe(closing);
    await closing;
    expect(launch.mock.results[0]?.value.exitCode).toBe(0);
  } finally {
    await worker.close();
  }
});

it("reaps the child that refuses to exit after a rejected profile preflight", async () => {
  const launch = vi.fn<NonNullable<Parameters<typeof openCodexAppServerProcess>[1]>>((file, args, settings) => spawn(file, args, settings));
  await expect(openCodexAppServerProcess(fixture(false, true), launch)).rejects.toMatchObject({ code: "precondition_failed" });
  const child = launch.mock.results[0]?.value;
  expect(child?.pid).toBeDefined();
  expect(child?.signalCode !== null || child?.exitCode !== null).toBe(true);
});

it("rejects a worker profile inside the readable snapshot before launching", async () => {
  const options = fixture(true);
  const launch = vi.fn<NonNullable<Parameters<typeof openCodexAppServerProcess>[1]>>();
  await expect(openCodexAppServerProcess({
    ...options, snapshotRoots: new Map([["synthetic-root", options.workingDirectory]]),
  }, launch)).rejects.toMatchObject({ code: "scope_denied" });
  expect(launch).not.toHaveBeenCalled();
});

it.each([false, true])("checks an ephemeral snapshot session without dispatching a turn (refused=%s)", async (refused) => {
  const options = fixture(true, false, refused);
  const check = checkPersonalAgentRehearsalCodex(
    { codex_delegation: rehearsalCodexConfig(options) }, "synthetic-repo", "test-model",
  );
  if (refused) await expect(check).rejects.toMatchObject({ reason: "windows_file_scope_unavailable" });
  else await expect(check).resolves.toBeUndefined();
  const packets = readFileSync(join(options.workingDirectory, "worker-requests"), "utf8").trim().split("\n");
  expect(packets).toHaveLength(1);
  expect(JSON.parse(packets[0]!)).toMatchObject({
    method: "thread/start",
    params: {
      ephemeral: true, allowProviderModelFallback: false, model: "test-model",
      permissions: options.permissionProfile, approvalPolicy: "never",
      runtimeWorkspaceRoots: [options.snapshotRoots.get("synthetic-repo")],
    },
  });
  expect(readFileSync(join(options.workingDirectory, "worker-exit"), "utf8")).toBe("closed");
});

it("loads the worker from rehearsal JSON and returns its result before closing it", async () => {
  const options = fixture(true);
  const runtime = await ModelRuntime.create({ modelsPath: null, refreshOnCreate: false, credentials: new InMemoryCredentialStore() });
  const pi = fauxProvider({ api: "faux-codex-launch", provider: "local-codex-launch", models: [{ id: "rehearsal" }] });
  runtime.registerNativeProvider(pi.provider);
  pi.setResponses([() => fauxAssistantMessage([
    fauxToolCall(SUGGEST_AGENT_DELEGATION, {
      executor: "codex", model: "test-model", effort: "medium",
      snapshot_id: "synthetic-repo", reason: "需要独立复核", brief: "核对合成报告",
    }, { id: "suggest-from-config" }),
  ], { stopReason: "toolUse" }), () => fauxAssistantMessage("委派待确认")]);
  const origin = "https://workbench.example.test:8443";
  const peer = { node_id: "SYNTHETIC-CODEX-PROCESS", user_id: "7102" };
  const host = await createPersonalAgentRehearsal(parsePersonalAgentRehearsalConfig({
    mobile: {
      origin, rp_id: "workbench.example.test", bind_host: "100.70.1.12", port: 8443,
      cert_path: join(options.workingDirectory, "unused-cert.pem"), key_path: join(options.workingDirectory, "unused-key.pem"),
    },
    tailscale: { executable: join(options.workingDirectory, "unused-tailscale.exe"), peer },
    pi: { private: {
      profile_id: "codex-launch-rehearsal", provider: "local-codex-launch", model: "rehearsal",
      auth_path: join(options.workingDirectory, "unused-auth.json"), models_path: null,
    } },
    codex_delegation: rehearsalCodexConfig(options),
  }), { runtime });
  try {
    const connected = await host.handle(new Request(origin + "/mobile/tailscale/session", {
      method: "POST", headers: { origin },
    }), peer);
    expect(connected.status).toBe(200);
    const cookie = connected.headers.get("set-cookie")!.split(";", 1)[0]!;
    const { csrf_token: csrf } = await connected.json() as { csrf_token: string };
    const get = (path: string) => host.handle(new Request(origin + path, { headers: { cookie } }), peer);
    const post = (path: string, payload: object) => host.handle(new Request(origin + path, {
      method: "POST",
      headers: { cookie, origin, "content-type": "application/json", [MOBILE_CSRF_HEADER]: csrf },
      body: JSON.stringify(payload),
    }), peer);
    const requestId = "request_configured_codex_worker";
    const path = `/mobile/agent/${requestId}`;
    expect((await post("/mobile/agent", { request_id: requestId, input: "请 Codex 核对合成报告" })).status).toBe(200);
    expect(await (await get(path + "/events")).text()).toContain("委派待确认");
    const { request } = await (await get(path)).json() as { request: {
      delegations: { id: string; state: string; options: unknown[] }[];
    } };
    expect(request.delegations).toMatchObject([{ state: "proposed", options: [{
      executor: "codex", models: [{ id: "test-model", efforts: ["medium"] }],
    }] }]);
    const id = request.delegations[0]!.id;
    expect((await post(path + "/delegation/start", { id, selection: {
      executor: "codex", model: "test-model", effort: "medium", session: { mode: "new" },
    } })).status).toBe(200);
    const reconciled = await post(path + "/delegation/reconcile", { id });
    expect(reconciled.status).toBe(200);
    expect(await reconciled.text()).toContain("合成 Codex 答复");
    expect(await (await get(`${path}/delegation/${id}/source/1/page`)).text()).toContain("合成报告");
  } finally {
    const closing = host.close();
    expect(host.close()).toBe(closing);
    await closing;
  }
  expect(readFileSync(join(options.workingDirectory, "worker-exit"), "utf8")).toBe("closed");
});
