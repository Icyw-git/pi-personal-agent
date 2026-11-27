import { afterEach, describe, expect, it, vi } from "vitest";
import {
  PRIVATE_REQUEST_HISTORY_TOOL_NAME,
  PRIVATE_REQUEST_READ_TURN_TOOL_NAME,
  PrivateRequestHistoryAgentService,
} from "../../src/application/privateRequestHistoryAgentService.js";
import { resolveMobileAgentArtifact } from "../../src/application/mobileAgentHandoff.js";
import { renderMobileAgentRequestPage } from "../../src/application/mobilePage.js";
import {
  createMobileAgentRequestService,
  createRuntimeServices,
  type AgentRuntimeServices,
} from "../../src/application/services.js";
import { pairedDeviceActor } from "../../src/application/support.js";
import { makeDeviceId } from "../../src/contracts/ids.js";
import type { MobileAgentArtifactRef } from "../../src/contracts/mobile.js";
import { revokeDevice } from "../../src/domain/device.js";
import {
  createHarness,
  TEST_ACTOR,
  TEST_UNLOCK_CODE,
  type Harness,
} from "../support/harness.js";
import { FakeLaneSessionFactory } from "../support/fakeLane.js";

const harnesses: Harness[] = [];
const runtimes: AgentRuntimeServices[] = [];

afterEach(async () => {
  while (runtimes.length > 0) {
    await runtimes.pop()?.conversation.close();
  }
  while (harnesses.length > 0) {
    harnesses.pop()?.cleanup();
  }
});

async function settled(
  requests: ReturnType<typeof createMobileAgentRequestService>,
  actor: ReturnType<typeof pairedDeviceActor>,
  requestId: string,
  input: string,
): Promise<void> {
  requests.submit(actor, { request_id: requestId, input });
  await vi.waitFor(() =>
    expect(requests.get(actor, requestId).state).toBe("settled")
  );
}

describe("private request history tool", () => {
  it("lets Pi search only this device's completed conversations", async () => {
    const h = createHarness({
      start: "2026-11-21T00:00:00.000Z",
    });
    harnesses.push(h);
    h.workbench.workbench.openSession(TEST_ACTOR, {
      code: TEST_UNLOCK_CODE,
    });
    const pairing = h.workbench.workbench.beginDevicePairing(TEST_ACTOR, {
      label: "GATE-03 历史检索手机",
    });
    const paired = h.workbench.workbench.completeDevicePairing(TEST_ACTOR, {
      pairing_id: pairing.pairing_id,
      code: pairing.pairing_code,
      node_id: "private-history-phone",
    });
    const owner = pairedDeviceActor(paired.device_id);

    const factory = new FakeLaneSessionFactory();
    factory.privatePrompt = (input, session) => {
      const response = input.startsWith("FIRST-QUESTION")
        ? "FIRST-REPLY🧾\n实际结论是周五交稿。"
        : input.startsWith("SECOND-QUESTION")
          ? "SECOND-REPLY mentions CANARY-HISTORY-ALPHA"
          : input.startsWith("CURRENT-QUESTION")
            ? "CURRENT-REPLY mentions CANARY-HISTORY-ALPHA"
            : "OTHER-DEVICE-REPLY mentions CANARY-HISTORY-ALPHA";
      session.commit(response);
      session.finish(false);
    };
    const runtime = createRuntimeServices(h.deps, factory);
    runtimes.push(runtime);
    const requests = createMobileAgentRequestService({
      deps: h.deps,
      conversation: runtime.conversation,
    });

    await settled(
      requests,
      owner,
      "request_history_owner_first",
      "FIRST-QUESTION contains CANARY-HISTORY-ALPHA",
    );
    h.clock.advanceMs(1_000);
    await settled(
      requests,
      owner,
      "request_history_owner_second",
      "SECOND-QUESTION has no matching phrase",
    );
    h.clock.advanceMs(1_000);
    await settled(
      requests,
      owner,
      "request_history_current",
      "CURRENT-QUESTION contains CANARY-HISTORY-ALPHA",
    );
    h.clock.advanceMs(1_000);
    await settled(
      requests,
      pairedDeviceActor(makeDeviceId("device_history_foreign")),
      "request_history_foreign",
      "FOREIGN-QUESTION contains CANARY-HISTORY-ALPHA",
    );

    const artifacts: MobileAgentArtifactRef[] = [];
    const service = new PrivateRequestHistoryAgentService({
      deps: h.deps,
      approvals: h.workbench.deviceApprovals,
    });
    const tools = service.toolsFor(owner, {
      request_id: "request_history_current",
      record_artifact: (artifact) => artifacts.push(artifact),
    });
    const tool = tools[0]!;
    const readTurn = tools[1]!;
    expect(tool.name).toBe(PRIVATE_REQUEST_HISTORY_TOOL_NAME);
    expect(readTurn.name).toBe(PRIVATE_REQUEST_READ_TURN_TOOL_NAME);

    const result = JSON.parse(
      await tool.execute("history", {
        query: "canary-history-alpha",
        lookback_days: 30,
        limit: 10,
        excerpt_chars: 160,
      }),
    ) as {
      readonly total_matches: number;
      readonly returned: number;
      readonly truncated: boolean;
      readonly results: readonly {
        readonly speaker: string;
        readonly excerpt: string;
        readonly turn_ref: string;
      }[];
    };
    expect(result).toMatchObject({
      total_matches: 2,
      returned: 2,
      truncated: false,
    });
    expect(result.results).toEqual(expect.arrayContaining([
      expect.objectContaining({
        speaker: "user",
        excerpt: expect.stringContaining("CANARY-HISTORY-ALPHA"),
      }),
      expect.objectContaining({
        speaker: "assistant",
        excerpt: expect.stringContaining("CANARY-HISTORY-ALPHA"),
      }),
    ]));
    const output = JSON.stringify(result);
    for (const excluded of [
      "CURRENT-QUESTION",
      "FOREIGN-QUESTION",
      "request_history_owner_first",
      "request_history_owner_second",
      "request_history_current",
      "request_history_foreign",
    ]) {
      expect(output).not.toContain(excluded);
    }
    const turnRef = result.results.find((entry) => entry.speaker === "user")!.turn_ref;
    expect(output).not.toContain("周五交稿");
    const replyStart = JSON.parse(await readTurn.execute("read-reply", { turn_ref: turnRef, max_chars: 12 }));
    expect(replyStart).toMatchObject({ speaker: "assistant", content: "FIRST-REPLY🧾", offset: 0, next_offset: 12 });
    const replyEnd = JSON.parse(await readTurn.execute("read-rest", { turn_ref: turnRef, offset: replyStart.next_offset }));
    expect(replyEnd.content).toBe("\n实际结论是周五交稿。");
    expect(replyEnd).not.toHaveProperty("next_offset");
    const question = JSON.parse(await readTurn.execute("read-question", { turn_ref: turnRef, speaker: "user" }));
    expect(question.content).toBe("FIRST-QUESTION contains CANARY-HISTORY-ALPHA");
    const otherRun = service.toolsFor(owner, { request_id: "request_history_other" })[1]!;
    await expect(otherRun.execute("read-stale-reference", { turn_ref: turnRef }))
      .rejects.toMatchObject({ code: "precondition_failed" });
    expect(artifacts).toEqual([
      {
        kind: "mobile_agent_request",
        object_id: "request_history_owner_second",
        revision: 1,
      },
      {
        kind: "mobile_agent_request",
        object_id: "request_history_owner_first",
        revision: 1,
      },
    ]);
    expect(
      h.store.read((tx) =>
        resolveMobileAgentArtifact(tx, artifacts[0]!, h.clock.now())
      ),
    ).toMatchObject({
      href: "/mobile/agent/request_history_owner_second/page",
      continue_href: "/mobile/agent/request_history_owner_second/continue",
      link_state: "current",
    });

    const assistantOnly = JSON.parse(
      await tool.execute("history", {
        query: "canary-history-alpha",
        speaker: "assistant",
        lookback_days: 30,
      }),
    ) as {
      readonly total_matches: number;
      readonly results: readonly { readonly speaker: string }[];
    };
    expect(assistantOnly.total_matches).toBe(1);
    expect(assistantOnly.results).toEqual([
      expect.objectContaining({ speaker: "assistant" }),
    ]);

    const bounded = JSON.parse(
      await tool.execute("history", {
        query: "canary-history-alpha",
        lookback_days: 30,
        limit: 1,
      }),
    ) as {
      readonly total_matches: number;
      readonly returned: number;
      readonly truncated: boolean;
    };
    expect(bounded).toMatchObject({
      total_matches: 2,
      returned: 1,
      truncated: true,
    });

    h.store.transaction((tx) => {
      for (const artifact of artifacts) {
        tx.insertMobileAgentArtifact({
          request_id: "request_history_current",
          artifact,
          created_at: h.clock.now(),
        });
      }
    });
    const page = renderMobileAgentRequestPage(
      requests.get(owner, "request_history_current"),
      "request_history_retry",
      "history-csrf",
    );
    expect(page).toContain('<summary>本次依据 <span class="mobile-count">2</span></summary>');
    expect(page).toContain("过去的对话：SECOND-QUESTION");
    expect(page).toContain(
      'href="/mobile/agent/request_history_owner_first/page"',
    );
    expect(page).not.toContain("<h2>本次结果</h2>");

    requests.forget(owner, { request_id: "request_history_owner_first" });
    artifacts.length = 0;
    await expect(readTurn.execute("read-forgotten", { turn_ref: turnRef }))
      .rejects.toMatchObject({ code: "precondition_failed", message: "原对话已不可用" });
    const afterForget = await tool.execute("history-after-forget", { query: "canary-history-alpha" });
    expect(JSON.parse(afterForget)).toMatchObject({ total_matches: 1, returned: 1 });
    expect(afterForget).not.toContain("FIRST-QUESTION");
    expect(artifacts.map((entry) => entry.object_id)).toEqual(["request_history_owner_second"]);
    const reopened = renderMobileAgentRequestPage(
      requests.get(owner, "request_history_current"), "request_history_retry", "history-csrf",
    );
    expect(reopened).toContain("原对话已被清除");
    expect(reopened).not.toContain("FIRST-QUESTION");
    expect(reopened).not.toContain("request_history_owner_first/page");

    const remainingTurn = result.results.find((entry) => entry.speaker === "assistant")!.turn_ref;
    h.store.transaction((tx) => {
      const device = tx.findDevice(paired.device_id)!;
      tx.updateDevice(revokeDevice(device, device.revision, h.clock.now()), device.revision);
    });
    await expect(readTurn.execute("read-revoked", { turn_ref: remainingTurn })).rejects.toMatchObject({ code: "device_revoked" });
  });

  it("continues across tied timestamps and forgotten matches using the same search", async () => {
    const h = createHarness({ start: "2026-11-21T00:00:00.000Z" });
    harnesses.push(h);
    h.workbench.workbench.openSession(TEST_ACTOR, { code: TEST_UNLOCK_CODE });
    const pairing = h.workbench.workbench.beginDevicePairing(TEST_ACTOR, {
      label: "GATE-03 历史续查手机",
    });
    const actor = pairedDeviceActor(h.workbench.workbench.completeDevicePairing(TEST_ACTOR, {
      pairing_id: pairing.pairing_id,
      code: pairing.pairing_code,
      node_id: "history-pagination-phone",
    }).device_id);
    const factory = new FakeLaneSessionFactory();
    factory.privatePrompt = (_input, session) => {
      session.commit("Synthetic reply");
      session.finish(false);
    };
    const runtime = createRuntimeServices(h.deps, factory);
    runtimes.push(runtime);
    const requests = createMobileAgentRequestService({ deps: h.deps, conversation: runtime.conversation });
    for (const suffix of ["a", "b", "c", "d"]) {
      await settled(requests, actor, `request_history_page_${suffix}`, `Campus report ${suffix}`);
    }

    const service = new PrivateRequestHistoryAgentService({
      deps: h.deps,
      approvals: h.workbench.deviceApprovals,
    });
    const artifacts: MobileAgentArtifactRef[] = [];
    const tool = service.toolsFor(actor, {
      request_id: "request_history_search",
      record_artifact: (artifact) => artifacts.push(artifact),
    })[0]!;
    const first = JSON.parse(await tool.execute("first", { query: "campus report", limit: 1 }));
    expect(first).toMatchObject({
      total_matches: 4,
      truncated: true,
      next_cursor: expect.any(String),
      results: [expect.objectContaining({ excerpt: "Campus report a" })],
    });

    // Removing the anchor and another match must not shift the next page.
    requests.forget(actor, { request_id: "request_history_page_a" });
    requests.forget(actor, { request_id: "request_history_page_b" });
    h.clock.advanceMs(1_000);
    await settled(requests, actor, "request_history_page_e", "Campus report e");

    const otherRequestTool = service.toolsFor(actor, { request_id: "request_history_other_search" })[0]!;
    await expect(otherRequestTool.execute("other", { cursor: first.next_cursor }))
      .rejects.toMatchObject({ code: "precondition_failed" });
    const next = await tool.execute("next", { cursor: first.next_cursor, limit: 2, excerpt_chars: 120 });
    expect(JSON.parse(next)).toMatchObject({
      total_matches: 2,
      returned: 2,
      truncated: false,
      limits: { results: 2, excerpt_chars: 120 },
      results: [
        expect.objectContaining({ excerpt: "Campus report c" }),
        expect.objectContaining({ excerpt: "Campus report d" }),
      ],
    });
    expect(JSON.parse(next)).not.toHaveProperty("next_cursor");
    expect(next).not.toContain("request_history_page");
    expect(artifacts.map(({ object_id }) => object_id)).toEqual([
      "request_history_page_a", "request_history_page_c", "request_history_page_d",
    ]);
  });
});
