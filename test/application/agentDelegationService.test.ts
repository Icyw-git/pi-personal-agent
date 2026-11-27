import { afterEach, expect, it, vi } from "vitest";
import { AgentDelegationService, agentDelegationView } from "../../src/application/agentDelegationService.js";
import { renderMobileAgentResults, renderMobileDelegationCards } from "../../src/application/mobilePage.js";
import { createMobileAgentRequestService, createRuntimeServices } from "../../src/application/services.js";
import { actorKey, insertPrivateObject, pairedDeviceActor } from "../../src/application/support.js";
import type { DelegationOutcome, DelegationSelection } from "../../src/contracts/agentDelegation.js";
import { AppError } from "../../src/contracts/errors.js";
import { makeWorkItemId } from "../../src/contracts/ids.js";
import { DelegationNotStartedError, type AgentDelegationRunner } from "../../src/ports/agentDelegationRunner.js";
import { FakeLaneSessionFactory } from "../support/fakeLane.js";
import { createHarness, TEST_ACTOR, TEST_UNLOCK_CODE, type Harness } from "../support/harness.js";

const task = {
  brief: "定位合成报表的求和逻辑",
  snapshot_id: "sample-repo-v1",
  files: [{ path: "src/report.ts", lines: 22 }],
};
const selection: DelegationSelection = { executor: "codex", model: "test-model", effort: "high", session: { mode: "new" } };
const start = { session_ref: "thread-a", run_ref: "turn-a" };
const finish: DelegationOutcome = {
  state: "completed", run: start, answer: "汇总位于 src/report.ts。",
  sources: [{ path: "src/report.ts", line: 12 }, { path: "src/report.ts", line: 81 }, { path: "../report.ts", line: 12 }],
  reported_model: "test-model", reported_effort: "high",
};

let harness: Harness | undefined;
afterEach(() => { harness?.cleanup(); harness = undefined; });

function setup() {
  const test = createHarness();
  harness = test;
  const workbench = test.workbench.workbench;
  workbench.openSession(TEST_ACTOR, { code: TEST_UNLOCK_CODE });

  function pair(nodeId: string) {
    const { pairing_id, pairing_code } = workbench.beginDevicePairing(TEST_ACTOR, { label: nodeId });
    return pairedDeviceActor(workbench.completeDevicePairing(TEST_ACTOR, {
      pairing_id, code: pairing_code, node_id: nodeId,
    }).device_id);
  }

  const owner = pair("synthetic-owner");
  const other = pair("synthetic-other");
  function createRequest(name: string, actor = owner, workItemId = makeWorkItemId(`work_item_case_${name}`)) {
    const requestId = `request_case_${name}`;
    const now = test.clock.now();
    test.store.transaction((tx) => {
      if (tx.findMobileAgentWorkItem(workItemId) === undefined) {
        tx.insertMobileAgentWorkItem({
          work_item_id: workItemId, actor_key: actorKey(actor), state: "open",
          revision: 1, created_at: now, updated_at: now,
        });
      }
      tx.insertMobileAgentRequest({
        request_id: requestId, work_item_id: workItemId, actor_key: actorKey(actor), state: "settled",
        input_ref: insertPrivateObject(test.deps, tx, "mobile_agent_input", "ORIGINAL-CONVERSATION-CANARY", now),
        created_at: now, updated_at: now,
      });
    });
    return requestId;
  }

  let turns = 0;
  const runner = {
    executor: "codex", profile_id: "synthetic-codex", models: new Map([["test-model", ["high", "low"]]]),
    start: vi.fn<AgentDelegationRunner["start"]>().mockImplementation(async ({ session_ref }) => {
      turns += 1;
      return turns === 1 ? start : { session_ref: session_ref ?? `thread-${turns}`, run_ref: `turn-${turns}` };
    }),
    lookup: vi.fn<AgentDelegationRunner["lookup"]>().mockImplementation(async (run) => ({ ...finish, run })),
    cancel: vi.fn<NonNullable<AgentDelegationRunner["cancel"]>>().mockResolvedValue(undefined),
    steer: vi.fn<NonNullable<AgentDelegationRunner["steer"]>>().mockResolvedValue(undefined),
  } satisfies AgentDelegationRunner;
  const open = () => new AgentDelegationService(test.deps, [runner]);
  return { test, owner, other, createRequest, runner, open, service: open() };
}

it("keeps the approved settings and result attached to the originating request across reopen", async () => {
  const { test, owner, other, service, runner, open, createRequest } = setup();
  const origin = createRequest("original");
  const neighbor = createRequest("neighbor", owner, makeWorkItemId("work_item_case_original"));
  const proposal = service.propose(owner, origin, task);
  expect(runner.start).not.toHaveBeenCalled();
  await expect(service.start(other, proposal.id, selection)).rejects.toMatchObject({ code: "precondition_failed" });
  const calls = await Promise.all([service.start(owner, proposal.id, selection), service.start(owner, proposal.id, selection)]);
  expect(calls.map((call) => call.state)).toContain("running");
  expect(runner.start).toHaveBeenCalledExactlyOnceWith({
    delegation_id: proposal.id, brief: task.brief, snapshot_id: task.snapshot_id,
    model: "test-model", effort: "high",
  });
  await expect(service.start(owner, proposal.id, { ...selection, effort: "low" }))
    .rejects.toMatchObject({ code: "request_id_conflict" });

  test.reopen();
  const restored = open();
  expect(restored.list(owner, neighbor)).toEqual([]);
  expect(() => restored.list(other, origin)).toThrow();
  const completed = await restored.reconcile(owner, proposal.id);
  expect(completed).toMatchObject({
    state: "completed", request_id: origin, selection, run: start,
    result: {
      answer: finish.answer, sources: [{ path: "src/report.ts", line: 12 }], unverified_source_count: 2,
      reported_model: "test-model", reported_effort: "high",
    },
  });
  expect(runner.lookup).toHaveBeenCalledExactlyOnceWith(start);
  await expect(restored.reconcile(owner, proposal.id)).resolves.toEqual(completed);
  expect(runner.lookup).toHaveBeenCalledTimes(1);
  expect(restored.list(owner, origin)).toEqual([completed]);
  const runtime = createRuntimeServices(test.deps, new FakeLaneSessionFactory());
  try {
    const requests = createMobileAgentRequestService({ deps: test.deps, conversation: runtime.conversation });
    const original = requests.get(owner, origin);
    expect(original.delegations).toMatchObject([{
      state: "completed", settings: { model: "test-model", effort: "high", session_mode: "new" },
      result: { sources: [{ path: "src/report.ts", line: 12 }] },
    }]);
    const page = renderMobileAgentResults(original);
    expect(page).toContain("Codex 的委派结果");
    expect(page).toContain("src/report.ts · 第 12 行");
    expect(page).not.toContain("../report.ts");
    expect(JSON.stringify(original)).not.toMatch(/thread-a|turn-a|synthetic-codex/u);
    expect(requests.get(owner, neighbor).delegations).toBeUndefined();
  } finally {
    await runtime.conversation.close();
  }
  expect(test.logLines.join("\n")).not.toMatch(/ORIGINAL-CONVERSATION-CANARY|定位合成报表|src\/report\.ts/u);
});

it("validates and exposes Pi-recommended dispatch settings", () => {
  const { test, owner, service, createRequest } = setup();
  const recommendationTask = {
    ...task,
    recommendation: {
      executor: "codex" as const, model: "test-model", effort: "low", reason: "先使用较低强度完成合成核对",
    },
  };
  const recommended = service.propose(owner, createRequest("recommended-settings"), recommendationTask);
  expect(agentDelegationView(recommended)).toMatchObject({
    state: "proposed",
    recommendation: { executor: "codex", model: "test-model", effort: "low" },
  });
  expect(test.store.read((tx) => service.confirmationOptions(tx, recommended))).toMatchObject([{
    executor: "codex", models: [{ id: "test-model", efforts: ["high", "low"] }],
  }]);
  expect(() => service.propose(owner, createRequest("bad-recommended-settings"), {
    ...task,
    recommendation: {
      executor: "codex", model: "test-model", effort: "max", reason: "使用不可用组合",
    },
  })).toThrow(AppError);
  expect(() => service.propose(owner, createRequest("partial-recommended-settings"), {
    ...task,
    recommendation: { executor: "codex", model: "test-model", reason: "缺少思考强度" },
  })).toThrow();
});

it("checks the model and effort before dispatch and resumes the selected verified session", async () => {
  const { owner, service, runner, createRequest } = setup();
  const initial = service.propose(owner, createRequest("initial"), task);
  await expect(service.start(owner, initial.id, { ...selection, effort: "max" }))
    .rejects.toMatchObject({ code: "precondition_failed" });
  expect(runner.start).not.toHaveBeenCalled();
  await service.start(owner, initial.id, selection);
  await service.reconcile(owner, initial.id);
  const next = service.propose(owner, createRequest("next"), task);
  const resume = { ...selection, session: { mode: "resume", delegation_id: initial.id } };
  await expect(service.start(owner, next.id, resume)).resolves.toMatchObject({ state: "running" });
  expect(runner.start).toHaveBeenLastCalledWith(expect.objectContaining({ session_ref: start.session_ref }));
  await service.reconcile(owner, next.id);
  expect(service.summary()).toEqual([
    { state: "completed", executor: "codex", session_mode: "new", source_count: 1 },
    { state: "completed", executor: "codex", session_mode: "resume", reused_session: true, source_count: 1 },
  ]);
  expect(JSON.stringify(service.summary())).not.toMatch(/thread-a|turn-|定位合成报表|src\/report/u);

  const different = service.propose(owner, createRequest("other-snapshot"), { ...task, snapshot_id: "sample-repo-v2" });
  await expect(service.start(owner, different.id, resume)).rejects.toMatchObject({ code: "precondition_failed" });
  const revised = service.propose(owner, createRequest("revised-file"), {
    ...task, files: task.files.map((file) => ({ ...file, version: "revised-file-version" })),
  });
  await expect(service.start(owner, revised.id, resume)).rejects.toMatchObject({ code: "precondition_failed" });
  expect(runner.start).toHaveBeenCalledTimes(2);
});

it("filters Magpie matches by owner and snapshot revision and keeps local candidates available", async () => {
  const { test, owner, other, runner, createRequest } = setup();
  const search = vi.fn().mockResolvedValue(["outside-workbench", "thread-3", "thread-4", "thread-a"]);
  const service = new AgentDelegationService(test.deps, [runner], search);
  const origin = createRequest("search-origin");
  const current = { ...task, files: [{ ...task.files[0]!, version: "file-v1" }] };
  expect(await service.findCodexSessions(owner, origin, current, "报表")).toEqual([]);
  expect(search).not.toHaveBeenCalled();

  async function complete(name: string, actor: typeof owner, snapshot: typeof current) {
    const record = service.propose(actor, createRequest(name, actor), snapshot);
    await service.start(actor, record.id, selection);
    return service.reconcile(actor, record.id);
  }
  const match = await complete("search-match", owner, current);
  const local = await complete("search-local", owner, { ...current, brief: "另一个合成报表任务" });
  const differentVersion = await complete("search-revised", owner, {
    ...current, files: [{ ...current.files[0]!, version: "file-v2" }],
  });
  const differentOwner = await complete("search-other", other, current);
  expect(await service.findCodexSessions(owner, origin, current, " 另一个   报表 ")).toEqual([
    { id: local.id, label: "另一个合成报表任务", matched_by: "workbench" },
    { id: match.id, label: current.brief, matched_by: "workbench" },
  ]);
  expect(search).not.toHaveBeenCalled();

  const rankedByHistory = [
    { id: match.id, label: current.brief, matched_by: "magpie" },
    { id: local.id, label: "另一个合成报表任务", matched_by: "workbench" },
  ];
  expect(await service.findCodexSessions(owner, origin, current, "报表 轮次细节")).toEqual(rankedByHistory);
  expect(search).toHaveBeenCalledExactlyOnceWith("报表 轮次细节", undefined, 12);
  expect(await service.findCodexSessions(owner, origin, current, "报表", { includeHistory: true })).toEqual(rankedByHistory);
  expect(search).toHaveBeenLastCalledWith("报表", undefined, 12);
  expect(await service.findCodexSessions(owner, origin, current, "报表", {
    includeHistory: true, maxSessions: 20,
  })).toEqual(rankedByHistory);
  expect(search).toHaveBeenLastCalledWith("报表", undefined, 20);
  expect(runner.start).toHaveBeenCalledTimes(4);

  for (const id of [differentVersion.id, differentOwner.id, "thread-a"]) {
    expect(() => service.propose(owner, origin, {
      ...current, recommendation: { executor: "codex", reason: "使用相关上下文", resume_delegation_id: id },
    })).toThrow(AppError);
  }
  search.mockRejectedValueOnce(new Error("index unavailable"));
  expect(await service.findCodexSessions(owner, origin, current, "另一个 轮次细节")).toEqual([
    { id: local.id, label: "另一个合成报表任务", matched_by: "workbench" },
    { id: match.id, label: current.brief, matched_by: "workbench" },
  ]);
});

it("keeps a mismatched turn out of the original request and accepts the correct turn later", async () => {
  const { owner, service, runner, createRequest } = setup();
  const origin = createRequest("origin");
  const record = service.propose(owner, origin, task);
  await service.start(owner, record.id, selection);
  runner.lookup.mockResolvedValueOnce({ ...finish, run: { ...start, run_ref: "another-turn" } });
  await expect(service.reconcile(owner, record.id)).rejects.toMatchObject({ code: "verification_mismatch" });
  expect(service.list(owner, origin)).toEqual([expect.objectContaining({ state: "running" })]);
  await expect(service.reconcile(owner, record.id)).resolves.toMatchObject({ state: "completed" });
});

it("keeps an occupied Codex session out of suggestions and holds it until its original run settles", async () => {
  const { test, owner, runner, createRequest } = setup();
  const resumedRun = { session_ref: start.session_ref, run_ref: "resumed-turn" };
  const findStartedRun = vi.fn<NonNullable<AgentDelegationRunner["findStartedRun"]>>().mockResolvedValue(resumedRun);
  const open = () => new AgentDelegationService(test.deps, [{ ...runner, findStartedRun }]);
  const service = open();
  runner.start.mockImplementationOnce(async (_task, bind) => {
    bind?.(start.session_ref);
    return start;
  });
  const initial = service.propose(owner, createRequest("busy-original"), task);
  await service.start(owner, initial.id, selection);
  await service.reconcile(owner, initial.id);

  const second = service.propose(owner, createRequest("busy-second"), task);
  const thirdRequest = createRequest("busy-third");
  const third = service.propose(owner, thirdRequest, task);
  const resume = { ...selection, session: { mode: "resume", delegation_id: initial.id } };
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  runner.start.mockImplementationOnce(async (_task, bind) => {
    await held;
    bind?.(start.session_ref);
    throw new Error("lost launch receipt");
  });
  const pending = service.start(owner, second.id, resume);
  try {
    await expect(service.start(owner, third.id, resume)).rejects.toMatchObject({ code: "run_already_active" });
    expect(await service.findCodexSessions(owner, thirdRequest, task, "报表")).toEqual([]);
    expect(test.store.read((tx) => service.confirmationOptions(tx, third)?.[0]?.sessions)).toEqual([]);
  } finally {
    release();
  }
  await expect(pending).resolves.toMatchObject({ state: "unknown", start_session_ref: start.session_ref });
  test.reopen();
  const reopened = open();
  await expect(reopened.start(owner, third.id, resume)).rejects.toMatchObject({ code: "run_already_active" });
  expect(runner.start).toHaveBeenCalledTimes(2);

  await expect(reopened.reconcile(owner, second.id)).resolves.toMatchObject({ state: "completed", run: resumedRun });
  expect(await reopened.findCodexSessions(owner, thirdRequest, task, "报表"))
    .toEqual([expect.objectContaining({ matched_by: "workbench" })]);
  runner.start.mockRejectedValueOnce(new DelegationNotStartedError("session_unavailable", "run_already_active"));
  await expect(reopened.start(owner, third.id, resume)).rejects.toMatchObject({ code: "run_already_active" });
  expect(reopened.list(owner, thirdRequest)[0]).toMatchObject({ state: "proposed" });
  runner.start.mockImplementationOnce(async (_task, bind) => {
    bind?.(start.session_ref);
    return { session_ref: start.session_ref, run_ref: "third-turn" };
  });
  await expect(reopened.start(owner, third.id, resume)).resolves.toMatchObject({ state: "running" });
  expect(runner.start).toHaveBeenCalledTimes(4);
});

it("does not attach an already claimed external turn to a second request", async () => {
  const { owner, service, runner, createRequest } = setup();
  const initial = service.propose(owner, createRequest("claim"), task);
  await service.start(owner, initial.id, selection);
  const next = service.propose(owner, createRequest("duplicate-turn"), task);
  runner.start.mockResolvedValueOnce(start);
  await expect(service.start(owner, next.id, selection)).resolves.toMatchObject({ state: "unknown" });
  await expect(service.reconcile(owner, next.id)).resolves.toMatchObject({ state: "unknown" });
  expect(runner.lookup).not.toHaveBeenCalled();
  await expect(service.reconcile(owner, initial.id)).resolves.toMatchObject({ state: "completed" });
});

it("does not replay an unacknowledged start after reopening the same database", async () => {
  const { test, open, owner, service, runner, createRequest } = setup();
  const record = service.propose(owner, createRequest("unknown"), task);
  runner.start.mockRejectedValueOnce(new Error("simulated lost acknowledgement"));
  await expect(service.start(owner, record.id, selection)).resolves.toMatchObject({ state: "unknown" });
  test.reopen();
  const restored = open();
  await expect(restored.start(owner, record.id, selection)).resolves.toMatchObject({ state: "unknown" });
  expect(runner.start).toHaveBeenCalledTimes(1);
});

it("keeps a proposal undispatched if the approved file version changed before confirmation", async () => {
  const { owner, service, runner, createRequest } = setup();
  const request = createRequest("changed-before-confirming");
  const proposal = service.propose(owner, request, {
    ...task, files: [{ path: "src/report.ts", lines: 22, version: "approved-version" }],
  });
  const openSource = vi.fn(() => { throw new AppError("precondition_failed"); });
  await expect(service.start(owner, proposal.id, selection, request, openSource)).rejects.toMatchObject({ code: "precondition_failed" });
  expect(openSource).toHaveBeenCalledExactlyOnceWith(task.snapshot_id, "src/report.ts", "approved-version");
  expect(runner.start).not.toHaveBeenCalled();
  expect(service.list(owner, request)[0]?.state).toBe("proposed");
});

it("remembers a confirmed failure before dispatch and renders it without an unknown result", async () => {
  const { test, owner, service, runner, open, createRequest } = setup();
  const request = createRequest("before-dispatch");
  const record = service.propose(owner, request, task);
  runner.start.mockRejectedValueOnce(new DelegationNotStartedError("windows_file_scope_unavailable"));
  await expect(service.start(owner, record.id, selection)).resolves.toMatchObject({
    state: "not_started", reason: "windows_file_scope_unavailable",
  });
  test.reopen();
  const restored = open();
  const saved = await restored.start(owner, record.id, selection);
  const view = agentDelegationView(saved);
  expect(view).toMatchObject({ state: "not_started", start_failure: "windows_file_scope_unavailable" });
  const html = renderMobileDelegationCards({ request_id: request, delegations: [view] });
  expect(html).toContain("未启动");
  expect(html).toContain("当前 Windows 环境无法为这次任务限制 Codex 的文件读取范围");
  expect(html).not.toContain("待核对");
  expect(runner.start).toHaveBeenCalledTimes(1);
  expect(runner.lookup).not.toHaveBeenCalled();
});

it("lets a failed session selection be replaced before starting again", async () => {
  const { test, owner, service, runner, createRequest } = setup();
  const request = createRequest("retry-failed-session");
  const record = service.propose(owner, request, task);
  runner.start.mockRejectedValueOnce(new DelegationNotStartedError("session_unavailable"));

  const failed = await service.start(owner, record.id, selection);
  expect(failed).toMatchObject({ state: "not_started", reason: "session_unavailable" });
  const options = test.store.read((tx) => service.confirmationOptions(tx, failed));
  expect(options).toMatchObject([{
    executor: "codex",
    models: [{ id: "test-model", efforts: ["high", "low"] }],
  }]);
  const retryHtml = renderMobileDelegationCards({
    request_id: request,
    delegations: [{ ...agentDelegationView(failed), options }],
  });
  expect(retryHtml).toContain("执行器无法打开原会话");
  expect(retryHtml).toContain("重新确认委派");

  await expect(service.start(owner, record.id, selection)).resolves.toEqual(failed);
  expect(runner.start).toHaveBeenCalledTimes(1);
  runner.start.mockResolvedValueOnce({ session_ref: "thread-b", run_ref: "turn-b" });
  await expect(service.start(owner, record.id, { ...selection, effort: "low" }))
    .resolves.toMatchObject({
      state: "running",
      selection: { ...selection, effort: "low" },
      run: { session_ref: "thread-b", run_ref: "turn-b" },
    });
  expect(runner.start).toHaveBeenLastCalledWith(expect.objectContaining({
    delegation_id: record.id,
    model: "test-model",
    effort: "low",
  }));
  expect(runner.start).toHaveBeenCalledTimes(2);
});

it.each(["dispatching", "unknown"])("recovers the same turn from a saved %s record after re-opening the store", async (state) => {
  const { test, owner, runner, createRequest } = setup();
  const request = createRequest("recover-start");
  let loseReceipt!: (error: Error) => void;
  const receipt = new Promise<never>((_resolve, reject) => { loseReceipt = reject; });
  let markStarted!: () => void;
  const started = new Promise<void>((resolve) => { markStarted = resolve; });
  const startTurn = vi.fn<AgentDelegationRunner["start"]>(async (_input, bindSession) => {
    bindSession?.(start.session_ref);
    markStarted();
    return receipt;
  });
  const findStartedRun = vi.fn<NonNullable<AgentDelegationRunner["findStartedRun"]>>()
    .mockResolvedValueOnce(undefined)
    .mockResolvedValueOnce({ ...start, session_ref: "other-session" })
    .mockResolvedValue(start);
  const open = () => new AgentDelegationService(test.deps, [{ ...runner, start: startTurn, findStartedRun }]);
  const service = open();
  const proposal = service.propose(owner, request, task);
  const dispatch = service.start(owner, proposal.id, selection);
  await started;
  const pending = service.list(owner, request)[0]!;
  expect(pending).toMatchObject({ state: "dispatching", start_session_ref: start.session_ref });
  expect(agentDelegationView(pending)).toMatchObject({ can_check_start: true });
  expect(JSON.stringify(agentDelegationView(pending))).not.toContain(start.session_ref);
  expect(renderMobileDelegationCards({ request_id: request, delegations: [agentDelegationView(pending)] }))
    .toContain("查询启动结果");

  if (state === "unknown") {
    loseReceipt(new Error("lost acknowledgement"));
    await expect(dispatch).resolves.toMatchObject({ state: "unknown", start_session_ref: start.session_ref });
  }
  test.reopen();
  const reopened = open();
  try {
    await expect(reopened.reconcile(owner, proposal.id)).resolves.toMatchObject({ state });
    await expect(reopened.reconcile(owner, proposal.id)).rejects.toMatchObject({ code: "verification_mismatch" });
    expect(runner.lookup).not.toHaveBeenCalled();
    await expect(reopened.reconcile(owner, proposal.id)).resolves.toMatchObject({ state: "completed", run: start });
    await expect(reopened.start(owner, proposal.id, selection)).resolves.toMatchObject({ state: "completed" });
    expect(findStartedRun.mock.calls).toEqual(Array.from({ length: 3 }, () => [start.session_ref, proposal.id]));
    expect(startTurn).toHaveBeenCalledTimes(1);
    expect(runner.lookup).toHaveBeenCalledExactlyOnceWith(start);
  } finally {
    loseReceipt(new Error("fixture finished"));
    await dispatch.catch(() => undefined);
  }
});

it("records a stop once and waits for the same turn to confirm cancellation", async () => {
  const { owner, service, runner, createRequest } = setup();
  const request = createRequest("stop");
  const record = service.propose(owner, request, task);
  await service.start(owner, record.id, selection);
  await Promise.all([service.cancel(owner, record.id), service.cancel(owner, record.id)]);
  expect(runner.cancel).toHaveBeenCalledExactlyOnceWith(start);
  expect(service.list(owner, request)[0]?.state).toBe("cancel_requested");
  runner.lookup.mockResolvedValueOnce(undefined).mockResolvedValueOnce({ state: "cancelled", run: start });
  await expect(service.reconcile(owner, record.id)).resolves.toMatchObject({ state: "cancel_requested" });
  await expect(service.reconcile(owner, record.id)).resolves.toMatchObject({ state: "cancelled", run: start });
});

it("adds a supplementary instruction only to the owned active turn", async () => {
  const { owner, other, service, runner, createRequest } = setup();
  const request = createRequest("steer");
  const record = service.propose(owner, request, task);
  await service.start(owner, record.id, selection);
  expect(service.canSteer(service.list(owner, request)[0]!)).toBe(true);
  await service.steer(owner, record.id, "补充检查负数输入。", "steer-synthetic-1", request);
  expect(runner.steer).toHaveBeenCalledExactlyOnceWith(start, "补充检查负数输入。", "steer-synthetic-1");
  await expect(service.steer(other, record.id, "越权补充", "steer-synthetic-2", request))
    .rejects.toMatchObject({ code: "precondition_failed" });
  await expect(service.steer(owner, record.id, "补充检查负数输入。", "steer-synthetic-3", "request_other"))
    .rejects.toMatchObject({ code: "precondition_failed" });
  expect(runner.steer).toHaveBeenCalledTimes(1);
  await service.cancel(owner, record.id);
  expect(service.canSteer(service.list(owner, request)[0]!)).toBe(false);
});

it("keeps the latest recorded phase when an older reconciliation response arrives later", async () => {
  const { owner, service, runner, createRequest } = setup();
  const record = service.propose(owner, createRequest("progress-order"), task);
  await service.start(owner, record.id, selection);
  runner.lookup.mockResolvedValueOnce({ state: "running", run: start, progress: { sequence: 2, phase: "composing" } })
    .mockResolvedValueOnce({ state: "running", run: start, progress: { sequence: 1, phase: "reading" } });
  const later = await service.reconcile(owner, record.id);
  expect(later).toMatchObject({ state: "running", progress: { phase: "composing", sequence: 2 } });
  await expect(service.reconcile(owner, record.id)).resolves.toEqual(later);
});

it("does not accept a substituted model or imply model verification when the runner did not report it", async () => {
  const { owner, service, runner, createRequest } = setup();
  const first = service.propose(owner, createRequest("substitution"), task);
  await service.start(owner, first.id, selection);
  runner.lookup.mockResolvedValueOnce({ ...finish, reported_model: "a-different-model" });
  await expect(service.reconcile(owner, first.id)).resolves.toMatchObject({ state: "failed" });
  const second = service.propose(owner, createRequest("unreported"), task);
  await service.start(owner, second.id, selection);
  runner.lookup.mockImplementationOnce(async (run) => ({ ...finish, run, reported_model: undefined, reported_effort: undefined }));
  const received = await service.reconcile(owner, second.id);
  expect(received.state).toBe("completed");
  if (received.state === "completed") expect(received.result.reported_model).toBeUndefined();
});

it("forgets the local result and prevents an in-flight return from restoring a forgotten delegation", async () => {
  const { test, owner, service, runner, createRequest } = setup();
  const request = createRequest("forgotten");
  const first = service.propose(owner, request, task);
  await service.start(owner, first.id, selection);
  await service.reconcile(owner, first.id);
  const second = service.propose(owner, request, { ...task, brief: "核对迟到回执" });
  await service.start(owner, second.id, selection);
  const runtime = createRuntimeServices(test.deps, new FakeLaneSessionFactory());
  try {
    const requests = createMobileAgentRequestService({ deps: test.deps, conversation: runtime.conversation });
    runner.lookup.mockImplementationOnce(async (run) => {
      requests.forget(owner, { request_id: request });
      return { ...finish, run };
    });
    await expect(service.reconcile(owner, second.id)).rejects.toMatchObject({ code: "precondition_failed" });
    expect(test.store.read((tx) => tx.listAgentDelegations(request))).toEqual([]);
    expect(() => service.list(owner, request)).toThrow();
  } finally {
    await runtime.conversation.close();
  }
});
