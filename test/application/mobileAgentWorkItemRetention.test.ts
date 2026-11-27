import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createMobileAgentRequestService,
  createRuntimeServices,
  type AgentRuntimeServices,
} from "../../src/application/services.js";
import {
  mobileAgentWorkItemIsForgotten,
} from "../../src/application/mobileAgentRequestService.js";
import { RetentionPlanner } from "../../src/application/retentionPlanner.js";
import { pairedDeviceActor } from "../../src/application/support.js";
import { makeDeviceId } from "../../src/contracts/ids.js";
import { MOBILE_AGENT_SESSION_CHECKPOINT_MAX_BYTES } from "../../src/contracts/mobile.js";
import { localMobileResults } from "../../src/entries/localMobileResults.js";
import {
  openPrivateDomainStore,
  type SqliteDomainStore,
} from "../../src/infrastructure/sqlite/domainStore.js";
import { createHarness, type Harness } from "../support/harness.js";
import { FakeLaneSessionFactory } from "../support/fakeLane.js";

const INPUT_CANARY = "CANARY-WORK-ITEM-FORGET-INPUT-a7e1";
const RESPONSE_CANARY = "CANARY-WORK-ITEM-FORGET-RESPONSE-c42d";

interface Fixture {
  readonly harness: Harness;
  readonly factory: FakeLaneSessionFactory;
  readonly runtime: AgentRuntimeServices;
  readonly requests: ReturnType<typeof createMobileAgentRequestService>;
}

const harnesses: Harness[] = [];
const runtimes: AgentRuntimeServices[] = [];
const roots: string[] = [];

function setup(): Fixture {
  const factory = new FakeLaneSessionFactory();
  factory.privatePrompt = (_input, session) => {
    session.commit(RESPONSE_CANARY);
    session.finish(false);
  };
  const harness = createHarness();
  const runtime = createRuntimeServices(harness.deps, factory);
  const requests = createMobileAgentRequestService({
    deps: harness.deps,
    conversation: runtime.conversation,
  });
  harnesses.push(harness);
  runtimes.push(runtime);
  return { harness, factory, runtime, requests };
}

afterEach(async () => {
  while (runtimes.length > 0) {
    await runtimes.pop()?.conversation.close();
  }
  while (harnesses.length > 0) {
    harnesses.pop()?.cleanup();
  }
  while (roots.length > 0) {
    rmSync(roots.pop()!, { recursive: true, force: true });
  }
});

async function settledTask(fixture: Fixture, requestId: string) {
  const owner = pairedDeviceActor(makeDeviceId(`device_${requestId}`));
  fixture.requests.submit(owner, {
    request_id: requestId,
    input: INPUT_CANARY,
  });
  await vi.waitFor(() =>
    expect(fixture.requests.get(owner, requestId).state).toBe("settled"),
  );
  const request = fixture.harness.store.read((tx) =>
    tx.findMobileAgentRequest(requestId),
  );
  if (request?.work_item_id === undefined) {
    throw new Error("expected WorkItem");
  }
  return { owner, workItemId: request.work_item_id };
}

it("重启后沿用上一份 Pi 快照并补入快照写入失败的已完成轮次", async () => {
  const fixture = setup();
  const originalId = "request_checkpoint_first";
  const gapId = "request_checkpoint_gap";
  const gapInput = "CANARY-CHECKPOINT-GAP-INPUT";
  const gapResponse = "CANARY-CHECKPOINT-GAP-RESPONSE";
  const { owner, workItemId } = await settledTask(fixture, originalId);
  const saved = fixture.harness.store.read((tx) =>
    tx.findMobileAgentSessionCheckpoint(workItemId),
  );
  if (saved === undefined) throw new Error("expected Pi checkpoint");
  expect(saved.covered_request_id).toBe(originalId);

  fixture.factory.privatePrompt = (_input, session) => {
    session.commit(gapResponse);
    session.finish(false);
  };
  vi.spyOn(fixture.runtime.conversation, "getPrivateSessionCheckpoint").mockReturnValueOnce({
    session_id: saved.session_id,
    session_format: saved.session_format,
    entry_count: 2,
    entries_json: "x".repeat(MOBILE_AGENT_SESSION_CHECKPOINT_MAX_BYTES + 1),
  });
  fixture.requests.submit(owner, { request_id: gapId, parent_request_id: originalId, input: gapInput });
  await vi.waitFor(() => expect(fixture.requests.get(owner, gapId)).toMatchObject({
    state: "settled", response: gapResponse,
  }));
  expect(fixture.harness.store.read((tx) => tx.findMobileAgentSessionCheckpoint(workItemId)))
    .toEqual(saved);
  const logs = fixture.harness.logLines.join("\n");
  expect(logs).toContain('"code":"payload_too_large"');
  expect(logs).not.toContain(gapInput);
  expect(logs).not.toContain(gapResponse);

  await fixture.runtime.conversation.close();
  fixture.harness.reopen();
  const factory = new FakeLaneSessionFactory();
  const runtime = createRuntimeServices(fixture.harness.deps, factory);
  runtimes.push(runtime);
  const requests = createMobileAgentRequestService({
    deps: fixture.harness.deps, conversation: runtime.conversation,
  });
  const nextId = "request_checkpoint_next";
  requests.submit(owner, { request_id: nextId, parent_request_id: originalId, input: "继续整理" });
  await vi.waitFor(() => expect(requests.get(owner, nextId).state).toBe("settled"));
  expect(factory.privateCheckpoints[0]?.entries_json).toContain(INPUT_CANARY);
  const nextPrompt = factory.privateSessions[0]?.inputs[0];
  expect(nextPrompt).toContain(gapInput);
  expect(nextPrompt).toContain(gapResponse);
  expect(nextPrompt).not.toContain(INPUT_CANARY);
  expect(fixture.harness.store.read((tx) => tx.findMobileAgentSessionCheckpoint(workItemId)))
    .toMatchObject({ covered_request_id: nextId });

  const finalId = "request_checkpoint_final";
  requests.submit(owner, { request_id: finalId, parent_request_id: nextId, input: "再确认一次" });
  await vi.waitFor(() => expect(requests.get(owner, finalId).state).toBe("settled"));
  expect(factory.privateSessions[1]?.inputs).toEqual(["再确认一次"]);
  expect(factory.openPublicCalls).toBe(0);
});

describe("手机 Pi WorkItem 遗忘", () => {
  it("先写墓碑并删除当前 checkpoint，之后不再返回原文或允许续问", async () => {
    const fixture = setup();
    const { owner, workItemId } = await settledTask(
      fixture,
      "request_work_item_forget",
    );
    fixture.harness.clock.advanceMs(3_650 * 24 * 60 * 60 * 1000);
    expect(
      new RetentionPlanner({
        store: fixture.harness.store,
        clock: fixture.harness.clock,
        limits: fixture.harness.limits,
      }).plan(fixture.harness.actor).classes.every(
        (entry) => entry.eligible === 0,
      ),
    ).toBe(true);
    const checkpoint = fixture.harness.store.read((tx) =>
      tx.findMobileAgentSessionCheckpoint(workItemId),
    );
    const beforeForget = fixture.harness.store.read((tx) =>
      tx.findMobileAgentWorkItem(workItemId),
    );
    if (checkpoint === undefined) {
      throw new Error("expected checkpoint");
    }
    if (beforeForget === undefined) {
      throw new Error("expected WorkItem");
    }

    const forgotten = fixture.requests.forget(owner, {
      request_id: "request_work_item_forget",
    });
    expect(forgotten).toEqual({
      request_id: "request_work_item_forget",
      input: "",
      state: "settled",
      created_at: expect.any(String),
      forgotten: true,
    });
    expect(JSON.stringify(forgotten)).not.toContain(INPUT_CANARY);
    expect(JSON.stringify(forgotten)).not.toContain(RESPONSE_CANARY);

    const stored = fixture.harness.store.read((tx) => ({
      workItem: tx.findMobileAgentWorkItem(workItemId),
      checkpoint: tx.findMobileAgentSessionCheckpoint(workItemId),
      tombstones: tx.listTombstonesFor("work_item", workItemId),
      forgotten: mobileAgentWorkItemIsForgotten(tx, workItemId),
    }));
    expect(stored.workItem).toMatchObject({
      state: "forgotten",
      revision: beforeForget.revision + 1,
    });
    expect(stored.workItem?.session_id).toBeUndefined();
    expect(stored.checkpoint).toBeUndefined();
    expect(stored.tombstones).toHaveLength(1);
    expect(stored.forgotten).toBe(true);
    expect(() =>
      fixture.harness.store.read((tx) => tx.getObject(checkpoint.payload_ref)),
    ).toThrowError(expect.objectContaining({ code: "precondition_failed" }));

    expect(fixture.requests.list(owner)).toEqual([
      expect.objectContaining({
        request_id: "request_work_item_forget",
        label: "已清除的对话",
        forgotten: true,
        has_response: false,
      }),
    ]);
    expect(() =>
      fixture.requests.continuation(owner, "request_work_item_forget"),
    ).toThrowError(expect.objectContaining({ code: "precondition_failed" }));
    expect(() =>
      fixture.requests.submit(owner, {
        request_id: "request_work_item_forget_child",
        parent_request_id: "request_work_item_forget",
        input: "继续旧任务",
      }),
    ).toThrowError(expect.objectContaining({ code: "precondition_failed" }));
    expect(
      fixture.harness.store.read((tx) =>
        tx.findMobileAgentRequest("request_work_item_forget_child"),
      ),
    ).toBeUndefined();

    await fixture.runtime.conversation.close();
    fixture.harness.reopen();
    const recoveredRuntime = createRuntimeServices(
      fixture.harness.deps,
      new FakeLaneSessionFactory(),
    );
    runtimes.push(recoveredRuntime);
    const recoveredRequests = createMobileAgentRequestService({
      deps: fixture.harness.deps,
      conversation: recoveredRuntime.conversation,
    });
    expect(
      recoveredRequests.get(owner, "request_work_item_forget"),
    ).toMatchObject({ forgotten: true, input: "" });
  });

  it("旧备份恢复后重放可信墓碑，旧 checkpoint 不重新可见", async () => {
    const fixture = setup();
    const { owner, workItemId } = await settledTask(
      fixture,
      "request_work_item_restore",
    );
    const backupPath = join(fixture.harness.root, "before-forget.sqlite");
    const source = new DatabaseSync(
      join(fixture.harness.root, "private-domain.sqlite"),
      { readOnly: true },
    );
    await backup(source, backupPath);
    source.close();

    fixture.requests.forget(owner, {
      request_id: "request_work_item_restore",
    });
    const trustedTombstones = fixture.harness.store.read((tx) =>
      tx.listTombstones().filter((entry) => entry.target_kind === "work_item"),
    );
    expect(trustedTombstones).toHaveLength(1);

    const restoreRoot = mkdtempSync(join(tmpdir(), "pi-work-item-restore-"));
    roots.push(restoreRoot);
    mkdirSync(restoreRoot, { recursive: true });
    const backupDb = new DatabaseSync(backupPath, { readOnly: true });
    await backup(
      backupDb,
      join(restoreRoot, "private-domain.sqlite"),
    );
    backupDb.close();

    const restored: SqliteDomainStore = openPrivateDomainStore({
      dataRoot: restoreRoot,
      clock: fixture.harness.clock,
      logger: fixture.harness.logger,
    });
    try {
      expect(
        restored.read((tx) =>
          tx.findMobileAgentSessionCheckpoint(workItemId),
        ),
      ).toBeDefined();
      restored.transaction((tx) => {
        for (const tombstone of trustedTombstones) {
          tx.insertTombstone(tombstone);
        }
      });

      // The desktop reader can run before the mobile service reconciles the old WorkItem.
      expect(restored.read((tx) => tx.findMobileAgentWorkItem(workItemId)?.state)).not.toBe("forgotten");
      expect(localMobileResults(restored, owner, ["list"])).toEqual({ requests: [] });
      expect(() => localMobileResults(restored, owner, ["show", "request_work_item_restore"]))
        .toThrow("未找到此手机的请求");

      const restoredRuntime = createRuntimeServices(
        { ...fixture.harness.deps, store: restored },
        new FakeLaneSessionFactory(),
      );
      try {
        const restoredRequests = createMobileAgentRequestService({
          deps: { ...fixture.harness.deps, store: restored },
          conversation: restoredRuntime.conversation,
        });
        expect(
          restored.read((tx) => ({
            workItem: tx.findMobileAgentWorkItem(workItemId),
            checkpoint: tx.findMobileAgentSessionCheckpoint(workItemId),
            forgotten: mobileAgentWorkItemIsForgotten(tx, workItemId),
          })),
        ).toMatchObject({
          workItem: { state: "forgotten" },
          checkpoint: undefined,
          forgotten: true,
        });
        const view = restoredRequests.get(
          owner,
          "request_work_item_restore",
        );
        expect(view).toMatchObject({ forgotten: true, input: "" });
        expect(JSON.stringify(view)).not.toContain(INPUT_CANARY);
        expect(JSON.stringify(view)).not.toContain(RESPONSE_CANARY);
        expect(() =>
          restoredRequests.continuation(
            owner,
            "request_work_item_restore",
          ),
        ).toThrowError(expect.objectContaining({ code: "precondition_failed" }));
      } finally {
        await restoredRuntime.conversation.close();
      }
    } finally {
      restored.close();
    }
  });
});
