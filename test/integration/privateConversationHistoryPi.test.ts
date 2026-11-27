import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
  type Model,
} from "@earendil-works/pi-ai/compat";
import { expect, it, vi } from "vitest";
import { PiLaneSessionFactory } from "../../src/adapters/pi/factory.js";
import { createMobileAgentFilesRef } from "../../src/application/mobileAgentAttachments.js";
import { PrivateRequestHistoryAgentService } from "../../src/application/privateRequestHistoryAgentService.js";
import {
  createMobileAgentRequestService,
  createRuntimeServices,
} from "../../src/application/services.js";
import {
  insertPrivateObject,
  pairedDeviceActor,
} from "../../src/application/support.js";
import {
  createHarness,
  TEST_ACTOR,
  TEST_UNLOCK_CODE,
} from "../support/harness.js";

const PREVIOUS_INPUT =
  "PREVIOUS-QUESTION：帮我记一下 CANARY-HISTORY-PI 周五提交材料。";
const PREVIOUS_CONCLUSION = "最终交稿时间是周五 18:00。";
const PREVIOUS_RESPONSE =
  `PREVIOUS-ANSWER：已经找到 CANARY-HISTORY-PI 的周五安排。${"合成材料用于演练。".repeat(40)}\n${PREVIOUS_CONCLUSION}`;
const ATTACHMENT_NAME = "安排.csv";
const ORIGINAL_ATTACHMENT = Buffer.from("事项,时间\r\n周五交稿,18:00\r\n");
const DECOY_ATTACHMENT = Buffer.from("事项,时间\r\n周六会议,09:00\r\n");

it("real Pi follows a history cursor and returns the original attachment from the matched turn", async () => {
  const root = mkdtempSync(join(tmpdir(), "pi-private-history-"));
  const harness = createHarness({
    start: "2026-11-21T00:00:00.000Z",
  });
  let runtime: ReturnType<typeof createRuntimeServices> | undefined;
  try {
    const privateCwd = join(root, "private-cwd");
    const privateAgent = join(root, "private-agent");
    const publicSessions = join(root, "public-sessions");
    mkdirSync(privateCwd, { recursive: true });
    mkdirSync(privateAgent, { recursive: true });
    mkdirSync(publicSessions, { recursive: true });
    const modelRuntime = await ModelRuntime.create({
      authPath: join(root, "auth.json"),
      modelsPath: null,
      refreshOnCreate: false,
    });
    const local = fauxProvider({
      api: "faux-local",
      provider: "history-local",
      models: [{ id: "history-local-model" }],
    });
    modelRuntime.registerNativeProvider(local.provider);

    harness.workbench.workbench.openSession(TEST_ACTOR, {
      code: TEST_UNLOCK_CODE,
    });
    const pairing = harness.workbench.workbench.beginDevicePairing(
      TEST_ACTOR,
      { label: "Huawei history phone" },
    );
    const paired = harness.workbench.workbench.completeDevicePairing(
      TEST_ACTOR,
      {
        pairing_id: pairing.pairing_id,
        code: pairing.pairing_code,
        node_id: "private-history-integration-phone",
      },
    );
    const owner = pairedDeviceActor(paired.device_id);
    harness.store.transaction((tx) => {
      const inputRef = insertPrivateObject(
        harness.deps,
        tx,
        "mobile_agent_input",
        PREVIOUS_INPUT,
        "2026-11-20T23:00:00.000Z",
      );
      const responseRef = insertPrivateObject(
        harness.deps,
        tx,
        "mobile_agent_response",
        PREVIOUS_RESPONSE,
        "2026-11-20T23:00:01.000Z",
      );
      tx.insertMobileAgentRequest({
        request_id: "request_previous_private_history",
        actor_key: `paired_device:${paired.device_id}`,
        input_ref: inputRef,
        response_ref: responseRef,
        files_ref: createMobileAgentFilesRef(harness.deps, tx, [{
          name: ATTACHMENT_NAME, mime_type: "text/csv", data: ORIGINAL_ATTACHMENT.toString("base64"),
        }], "2026-11-20T23:00:00.000Z"),
        state: "settled",
        created_at: "2026-11-20T23:00:00.000Z",
        updated_at: "2026-11-20T23:00:01.000Z",
      });
      const decoyTime = "2026-11-20T23:30:00.000Z";
      tx.insertMobileAgentRequest({
        request_id: "request_same_filename_different_turn",
        actor_key: `paired_device:${paired.device_id}`,
        input_ref: insertPrivateObject(harness.deps, tx, "mobile_agent_input", "另一项合成会议", decoyTime),
        files_ref: createMobileAgentFilesRef(harness.deps, tx, [{
          name: ATTACHMENT_NAME, mime_type: "text/csv", data: DECOY_ATTACHMENT.toString("base64"),
        }], decoyTime),
        state: "settled",
        created_at: decoyTime,
        updated_at: decoyTime,
      });
    });

    const toolResults: string[] = [];
    let matchedTurn: string;
    local.setResponses([
      fauxAssistantMessage([
        fauxToolCall(
          "search_private_conversations",
          {
            query: "CANARY-HISTORY-PI",
            lookback_days: 7,
            speaker: "both",
            limit: 1,
          },
          { id: "private-history-search" },
        ),
      ], { stopReason: "toolUse" }),
      (context) => {
        const firstPage = context.messages.find((message) => message.role === "toolResult");
        const part = firstPage?.content.find((content) => content.type === "text");
        expect(part?.type).toBe("text");
        const { next_cursor: cursor } = JSON.parse(part!.text) as { next_cursor: string };
        expect(cursor).toEqual(expect.any(String));
        return fauxAssistantMessage([
          fauxToolCall("search_private_conversations", { cursor }, { id: "private-history-next" }),
        ], { stopReason: "toolUse" });
      },
      (context) => {
        const page = context.messages.filter((message) => message.role === "toolResult").at(-1);
        const part = page?.content.find((content) => content.type === "text");
        expect(part?.type).toBe("text");
        const { results: [match] } = JSON.parse(part!.text) as { results: { turn_ref: string; speaker: string }[] };
        expect(match).toMatchObject({ speaker: "user", turn_ref: expect.any(String) });
        matchedTurn = match!.turn_ref;
        return fauxAssistantMessage([
          fauxToolCall(
            "read_private_conversation_turn",
            { turn_ref: matchedTurn, speaker: "assistant" },
            { id: "private-history-read" },
          ),
        ], { stopReason: "toolUse" });
      },
      () => fauxAssistantMessage([
        fauxToolCall("search_private_attachments", { turn_ref: matchedTurn, source: "file" }, { id: "private-history-files" }),
        fauxToolCall("search_private_attachments", {
          query: ATTACHMENT_NAME, request_query: "周五提交材料", source: "file", limit: 1,
        }, { id: "private-history-file-and-request" }),
      ], { stopReason: "toolUse" }),
      (context) => {
        const results = context.messages.filter((message) => message.role === "toolResult");
        const byTurn = results.find((message) => message.toolCallId === "private-history-files");
        expect(byTurn?.content[0]).toMatchObject({ type: "text", text: expect.stringContaining(ATTACHMENT_NAME) });
        const listing = results.find((message) => message.toolCallId === "private-history-file-and-request");
        const part = listing?.content.find((content) => content.type === "text");
        if (part?.type !== "text") throw new Error("missing attachment listing by request cue");
        const search = JSON.parse(part.text) as { attachments: { attachment_id: string; name: string }[] };
        expect(search).toMatchObject({ partial: false, attachments: [{ name: ATTACHMENT_NAME, matched_by: "exact_name",
          requested_at: "2026-11-20T23:00:00.000Z", attachment_id: expect.any(String) }] });
        expect(part.text).not.toContain(PREVIOUS_INPUT);
        return fauxAssistantMessage([
          fauxToolCall("use_previous_attachment", { attachment_id: search.attachments[0]!.attachment_id, operation: "attach" }, { id: "private-history-attach" }),
        ], { stopReason: "toolUse" });
      },
      (context) => {
        for (const message of context.messages) {
          if (message.role !== "toolResult") continue;
          toolResults.push(
            message.content
              .flatMap((part) =>
                part.type === "text" ? [part.text] : []
              )
              .join("\n"),
          );
        }
        return fauxAssistantMessage(
          "PRIVATE-HISTORY-PI-FINAL：找到了之前的周五安排。",
        );
      },
    ]);
    const laneSessions = new PiLaneSessionFactory({
      private: {
        profile_id: "private-history-profile",
        cwd: privateCwd,
        agent_dir: privateAgent,
        runtime: modelRuntime,
        model: local.getModel() as unknown as Model<never>,
        local_provider_id: "history-local",
      },
      public: {
        profile_id: "public-history-profile",
        cwd: privateCwd,
        agent_dir: privateAgent,
        session_dir: publicSessions,
        runtime: modelRuntime,
        model: local.getModel() as unknown as Model<never>,
        tool_profile: "chat-only",
      },
    });
    runtime = createRuntimeServices(harness.deps, laneSessions);
    const requests = createMobileAgentRequestService({
      deps: harness.deps,
      conversation: runtime.conversation,
      privateToolProviders: [
        new PrivateRequestHistoryAgentService({
          deps: harness.deps,
          approvals: harness.workbench.deviceApprovals,
        }),
      ],
    });
    const currentRequestId = "request_current_private_history";
    requests.submit(owner, {
      request_id: currentRequestId,
      input: "之前关于周五提交材料，我们说过什么？附上那一轮的原文件。",
    });
    const events: string[] = [];
    const unsubscribe = requests.subscribe(owner, currentRequestId, (event) => events.push(JSON.stringify(event)));
    try {
      await vi.waitFor(() =>
        expect(requests.get(owner, currentRequestId).state).toBe("settled")
      );
    } finally {
      unsubscribe();
    }

    expect(toolResults).toHaveLength(6);
    expect(toolResults[0]).toContain("PREVIOUS-ANSWER");
    expect(toolResults[0]).not.toContain(PREVIOUS_CONCLUSION);
    expect(toolResults[1]).toContain(PREVIOUS_INPUT);
    expect(JSON.parse(toolResults[2]!)).toMatchObject({ speaker: "assistant", content: PREVIOUS_RESPONSE });
    expect(toolResults.join("\n")).not.toMatch(/request_previous_private_history|request_same_filename_different_turn/u);
    expect(events.join("\n")).toContain('"activity":"history"');
    expect(events.join("\n")).not.toContain(PREVIOUS_CONCLUSION);
    expect(events.join("\n")).not.toContain(ORIGINAL_ATTACHMENT.toString("base64"));
    expect(harness.logLines.join("\n")).not.toContain(PREVIOUS_CONCLUSION);
    expect(harness.connector.sendCount).toBe(0);
    expect(harness.connector.queryCount).toBe(0);
    expect(requests.get(owner, currentRequestId)).toMatchObject({
      state: "settled",
      response: "PRIVATE-HISTORY-PI-FINAL：找到了之前的周五安排。",
      outputs: [expect.objectContaining({ name: ATTACHMENT_NAME })],
      artifacts: [
        {
          kind: "mobile_agent_request",
          object_id: "request_previous_private_history",
          revision: 1,
          label: expect.stringContaining("PREVIOUS-QUESTION"),
          href:
            "/mobile/agent/request_previous_private_history/page",
          link_state: "current",
        },
      ],
    });
    const attachment = requests.getOutput(owner, currentRequestId, 1);
    expect(attachment.name).toBe(ATTACHMENT_NAME);
    expect("data" in attachment && Buffer.from(attachment.data, "base64")).toEqual(ORIGINAL_ATTACHMENT);
    expect(local.state.callCount).toBe(6);
  } finally {
    await runtime?.conversation.close();
    harness.cleanup();
    rmSync(root, { recursive: true, force: true });
  }
});
