import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { getSystemMessageText } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxProvider, type Model } from "@earendil-works/pi-ai/compat";
import { expect, it, vi } from "vitest";
import { PiLaneSessionFactory } from "../../src/adapters/pi/factory.js";
import { renderMobileAgentRequestPage } from "../../src/application/mobilePage.js";
import { createMobileAgentRequestService, createRuntimeServices } from "../../src/application/services.js";
import { pairedDeviceActor } from "../../src/application/support.js";
import { makeDeviceId } from "../../src/contracts/ids.js";
import type { MobileAgentRequestStreamEvent } from "../../src/ports/mobileAgentRequest.js";
import { createHarness, TEST_ACTOR, TEST_UNLOCK_CODE } from "../support/harness.js";

it.each(["threshold", "failure", "overflow", "manual", "manual_failure", "manual_forget"] as const)(
  "reports Pi context compaction (%s), reconnects, and restores only the authorized conversation",
  async (scenario) => {
    const fixture = createHarness();
    const manual = scenario.startsWith("manual");
    const other = pairedDeviceActor(makeDeviceId("device_context_other_phone"));
    const summary = "HIDDEN-COMPACTION-SUMMARY";
    const summaryError = "HIDDEN-COMPACTION-FAILURE";
    const earlyEvidence = "SYNTHETIC-OLD-CONTEXT";
    const overflowTrigger = "SYNTHETIC-OVERFLOW-TURN";
    const overflowError = "Input exceeds maximum context length of 8192 tokens";
    const outcome = scenario === "failure" || scenario === "manual_failure" ? "failed" : "compacted";
    let releaseSummary!: () => void;
    const waitForSummary = new Promise<void>((resolve) => { releaseSummary = resolve; });
    let activeRuntime: ReturnType<typeof createRuntimeServices> | undefined;
    try {
      const workbench = fixture.workbench.workbench;
      workbench.openSession(TEST_ACTOR, { code: TEST_UNLOCK_CODE });
      const pairing = workbench.beginDevicePairing(TEST_ACTOR, { label: "合成上下文测试" });
      const peer = { node_id: "SYNTHETIC-CONTEXT-PHONE", user_id: "4321" };
      const { device_id } = workbench.completeTailscalePairing(TEST_ACTOR, {
        pairing_id: pairing.pairing_id,
        code: pairing.pairing_code,
        node_id: peer.node_id,
      }, peer);
      const owner = pairedDeviceActor(device_id);
      const runtime = await ModelRuntime.create({
        authPath: join(fixture.root, "test-auth.json"),
        modelsPath: null,
        refreshOnCreate: false,
      });
      const local = fauxProvider({
        api: "faux-phone-context",
        provider: "phone-context-local",
        models: [{ id: "small-window", contextWindow: manual ? 16_384 : 8_192, maxTokens: 1_024 }],
      });
      const cloud = fauxProvider({ api: "faux-context-cloud", provider: "phone-context-cloud" });
      runtime.registerNativeProvider(local.provider);
      runtime.registerNativeProvider(cloud.provider);
      let summaryCalls = 0;
      let overflowAttempts = 0;
      let latestPrompt = "";
      local.setResponses(Array.from({ length: 16 }, () => async (context, _options, _state, model) => {
        expect(model.provider).toBe(local.provider.id);
        const system = context.messages.find((message) => message.role === "system");
        if (system !== undefined && getSystemMessageText(system).startsWith("You are a context summarization assistant.")) {
          summaryCalls++;
          expect(system.toolsAdded ?? []).toHaveLength(0);
          await waitForSummary;
          return outcome === "compacted"
            ? fauxAssistantMessage(summary)
            : fauxAssistantMessage("", { stopReason: "error", errorMessage: summaryError });
        }
        latestPrompt = JSON.stringify(context.messages);
        if (scenario === "overflow" && latestPrompt.includes(overflowTrigger) && ++overflowAttempts === 1) {
          return fauxAssistantMessage("", { stopReason: "error", errorMessage: overflowError });
        }
        return fauxAssistantMessage("已阅读合成资料。");
      }));
      const cwd = join(fixture.root, "context-cwd");
      const agent_dir = join(fixture.root, "context-agent");
      mkdirSync(cwd);
      mkdirSync(agent_dir);
      const sessions = new PiLaneSessionFactory({
        public: {
          profile_id: "context-public", cwd, agent_dir, runtime,
          model: cloud.getModel() as unknown as Model<never>,
          session_dir: join(fixture.root, "context-public-sessions"),
        },
        private: {
          profile_id: "context-private", cwd, agent_dir, runtime,
          local_provider_id: local.provider.id,
          model: local.getModel() as unknown as Model<never>,
        },
      });
      const openRequests = () => {
        activeRuntime = createRuntimeServices(fixture.deps, sessions);
        return createMobileAgentRequestService({ deps: fixture.deps, conversation: activeRuntime.conversation });
      };
      let requests = openRequests();
      let parent: string | undefined;
      let lastId = "";
      const events: MobileAgentRequestStreamEvent[] = [];
      for (let turn = 1; turn <= (manual ? 9 : 7); turn++) {
        lastId = `request_context_turn_${turn}`;
        requests.submit(owner, {
          request_id: lastId,
          ...(parent === undefined ? {} : { parent_request_id: parent }),
          input: `${turn === 1 ? earlyEvidence : turn === 3 ? overflowTrigger : "合成续问"} ${"abcd ".repeat(manual ? 600 : 1_400)}`,
        });
        const close = requests.subscribe(owner, lastId, (event) => events.push(event));
        await vi.waitFor(() => {
          const view = requests.get(owner, lastId);
          expect(
            (!manual && view.context?.compaction === "running") || view.state === "settled",
            `turn ${turn}, state ${view.state}, compaction ${view.context?.compaction ?? "idle"}`,
          ).toBe(true);
        });
        close();
        if (requests.get(owner, lastId).context?.compaction === "running") break;
        if (manual && turn === 1) {
          await expect(requests.compactContext(owner, lastId, {})).rejects.toMatchObject({ code: "precondition_failed" });
        }
        parent = lastId;
      }
      if (manual) {
        expect(summaryCalls).toBe(0);
        const before = requests.get(owner, lastId);
        expect(before.can_compact_context).toBe(true);
        expect(renderMobileAgentRequestPage(before, "retry", "synthetic-csrf")).toContain("整理上下文");
        expect(requests.get(owner, "request_context_turn_1").can_compact_context).toBeUndefined();
        await expect(requests.compactContext(other, lastId, {})).rejects.toMatchObject({ code: "device_unpaired" });
        await expect(requests.compactContext(owner, "request_context_turn_1", {})).rejects.toMatchObject({ code: "precondition_failed" });
        const compacting = requests.compactContext(owner, lastId, {}).then(
          (view) => ({ view }),
          (error: unknown) => ({ error }),
        );
        await vi.waitFor(() => expect(summaryCalls).toBe(1));
        await expect(requests.compactContext(owner, lastId, {})).rejects.toMatchObject({ code: "precondition_failed" });
        expect(() => requests.submit(owner, {
          request_id: "request_context_concurrent", parent_request_id: lastId, input: "重叠的续问",
        })).toThrow(expect.objectContaining({ code: "run_already_active" }));
        if (scenario === "manual_forget") requests.forget(owner, { request_id: lastId });
        releaseSummary();
        const result = await compacting;
        if (scenario === "manual_forget") {
          expect(result).toMatchObject({ error: { code: "revision_conflict" } });
          expect(requests.get(owner, lastId)).toMatchObject({ forgotten: true });
        } else if (scenario === "manual_failure") {
          expect(result).toMatchObject({ error: { code: "local_model_unavailable" } });
          expect(requests.get(owner, lastId)).toEqual(before);
        } else {
          expect(result).toMatchObject({ view: {
            state: "settled", context: { compaction: "compacted" }, response: before.response,
          } });
        }
        expect(JSON.stringify(result)).not.toContain(summary);
        expect(JSON.stringify(result)).not.toContain(summaryError);
        await activeRuntime?.conversation.close();
        fixture.reopen();
        requests = openRequests();
        if (scenario === "manual_forget") {
          expect(requests.get(owner, lastId).forgotten).toBe(true);
        } else {
          expect(requests.get(owner, lastId).response).toBe(before.response);
          requests.submit(owner, {
            request_id: "request_context_resumed", parent_request_id: lastId, input: "继续刚才的内容。",
          });
          await vi.waitFor(() => expect(requests.get(owner, "request_context_resumed").state).toBe("settled"));
          if (outcome === "compacted") {
            expect(latestPrompt).toContain(summary);
            expect(latestPrompt).not.toContain(earlyEvidence);
          } else {
            expect(latestPrompt).toContain(earlyEvidence);
            expect(latestPrompt).not.toContain(summary);
          }
        }
        expect(summaryCalls).toBe(1);
        expect(fixture.store.read((tx) => tx.listActionPlans())).toEqual([]);
        expect(fixture.store.read((tx) => tx.listPendingOutbox(20))).toEqual([]);
        expect(cloud.state.callCount).toBe(0);
        expect(fixture.logLines.join("\n")).not.toMatch(/HIDDEN-COMPACTION-|SYNTHETIC-OLD-CONTEXT/u);
        return;
      }
      expect(requests.get(owner, lastId).context?.compaction).toBe("running");
      expect(() => requests.subscribe(other, lastId, () => undefined))
        .toThrow(expect.objectContaining({ code: "actor_mismatch" }));
      const reconnected: MobileAgentRequestStreamEvent[] = [];
      const close = requests.subscribe(owner, lastId, (event) => reconnected.push(event));
      expect(reconnected[0]).toMatchObject({ type: "snapshot", context: { compaction: "running" } });
      releaseSummary();
      await vi.waitFor(() => expect(reconnected.at(-1)).toMatchObject({
        type: "done",
        request: { state: "settled", context: { compaction: outcome }, response: "已阅读合成资料。" },
      }));
      close();
      const summaryText = JSON.stringify([...events, ...reconnected]);
      expect(summaryText).not.toContain(summary);
      expect(summaryText).not.toContain(summaryError);
      expect(summaryText).not.toContain(overflowError);
      expect(summaryCalls).toBe(1);
      if (scenario === "overflow") expect(overflowAttempts).toBe(2);
      expect(cloud.state.callCount).toBe(0);

      await activeRuntime?.conversation.close();
      fixture.reopen();
      requests = openRequests();
      const restored = requests.continuation(owner, lastId);
      expect(restored.context?.compaction).toBe(outcome);
      if (scenario === "threshold") expect(restored.context?.percent).toBeUndefined();
      if (scenario === "overflow") expect(restored.context?.percent).toEqual(expect.any(Number));
      const html = renderMobileAgentRequestPage(restored, "unused_retry", "synthetic-csrf");
      expect(html).toContain(outcome === "compacted" ? "已整理较早内容" : "上下文整理未完成");
      expect(html).not.toContain(summary);
      expect(html).not.toContain(summaryError);

      if (outcome === "compacted") {
        requests.submit(owner, { request_id: "request_context_resumed", parent_request_id: lastId, input: "继续刚才的内容。" });
        await vi.waitFor(() => expect(requests.get(owner, "request_context_resumed").state).toBe("settled"));
        expect(latestPrompt).toContain(summary);
        expect(latestPrompt).not.toContain(earlyEvidence);
      }
      expect(fixture.store.read((tx) => tx.listActionPlans())).toEqual([]);
      expect(fixture.store.read((tx) => tx.listPendingOutbox(20))).toEqual([]);

      requests.forget(owner, { request_id: lastId });
      expect(requests.get(owner, lastId)).toMatchObject({ forgotten: true });
      expect(requests.get(owner, lastId).context).toBeUndefined();
      expect(() => requests.continuation(owner, lastId)).toThrow(expect.objectContaining({ code: "precondition_failed" }));
      expect(cloud.state.callCount).toBe(0);
      expect(fixture.logLines.join("\n")).not.toMatch(/HIDDEN-COMPACTION-|SYNTHETIC-OLD-CONTEXT|maximum context length/u);
    } finally {
      releaseSummary();
      await activeRuntime?.conversation.close();
      fixture.cleanup();
    }
  },
);
