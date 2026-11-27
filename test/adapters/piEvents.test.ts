import { describe, expect, it } from "vitest";
import type { AgentSessionEvent } from "@earendil-works/pi-coding-agent";
import { createPiEventState, reducePiEvent } from "../../src/adapters/pi/events.js";

function piEvent(value: unknown): AgentSessionEvent {
  return value as AgentSessionEvent;
}

function assistantMessageEnd(
  text: string,
  extra: Record<string, unknown> = {},
): AgentSessionEvent {
  return piEvent({
    type: "message_end",
    message: {
      role: "assistant",
      content: [{ type: "text", text }],
      usage: { input: 3, output: 2, totalTokens: 5 },
      ...extra,
    },
  });
}

describe("Pi event reduction", () => {
  it("delta 只累积即时文本，message_end 生成权威文本", () => {
    const state = createPiEventState();
    reducePiEvent(state, piEvent({ type: "agent_start" }));
    expect(
      reducePiEvent(state, piEvent({ type: "message_start", message: {} })),
    ).toEqual([{ type: "message_started" }]);

    expect(
      reducePiEvent(
        state,
        piEvent({
          type: "message_update",
          assistantMessageEvent: { type: "text_delta", delta: "he" },
        }),
      ),
    ).toEqual([{ type: "delta", delta: "he" }]);
    reducePiEvent(
      state,
      piEvent({
        type: "message_update",
        assistantMessageEvent: { type: "text_delta", delta: "llo" },
      }),
    );
    expect(state.live_text).toBe("hello");

    expect(reducePiEvent(state, assistantMessageEnd("hello"))).toEqual([
      { type: "message_committed" },
      {
        type: "usage",
        usage: { input_tokens: 3, output_tokens: 2, total_tokens: 5 },
      },
    ]);
    expect(state.committed_text).toBe("hello");
    expect(state.live_text).toBe("");
  });

  it("agent_end 不结束 run；retry 计数后仍等 agent_settled", () => {
    const state = createPiEventState();
    reducePiEvent(state, piEvent({ type: "agent_start" }));

    expect(
      reducePiEvent(state, piEvent({ type: "agent_end", willRetry: true })),
    ).toEqual([{ type: "agent_ended", will_retry: true }]);
    expect(state.active).toBe(true);

    const retry = reducePiEvent(
      state,
      piEvent({
        type: "auto_retry_start",
        attempt: 1,
        maxAttempts: 3,
        delayMs: 10,
        errorMessage: "CANARY-RETRY-ERROR",
      }),
    );
    expect(retry).toEqual([{
      type: "retry",
      retry: { attempt: 1, max_attempts: 3, delay_ms: 10 },
    }]);
    const nextRetry = reducePiEvent(
      state,
      piEvent({
        type: "auto_retry_start",
        attempt: 2,
        maxAttempts: 3,
        delayMs: 20,
        errorMessage: "CANARY-RETRY-ERROR",
      }),
    );
    expect(JSON.stringify([retry, nextRetry])).not.toContain(
      "CANARY-RETRY-ERROR",
    );
    expect(state.retry_count).toBe(2);
    expect(state.active).toBe(true);

    expect(
      reducePiEvent(state, piEvent({ type: "agent_settled", aborted: false })),
    ).toEqual([{ type: "settled", aborted: false }]);
    expect(state.active).toBe(false);
  });

  it("丢弃 errorMessage 与非 assistant 消息，不把原文带出", () => {
    const state = createPiEventState();
    reducePiEvent(state, piEvent({ type: "agent_start" }));

    const events = reducePiEvent(
      state,
      assistantMessageEnd("", { errorMessage: "CANARY-ERROR-BODY" }),
    );
    expect(events).toEqual([
      { type: "message_committed" },
      {
        type: "usage",
        usage: { input_tokens: 3, output_tokens: 2, total_tokens: 5 },
      },
    ]);
    expect(JSON.stringify(events)).not.toContain("CANARY-ERROR-BODY");
    expect(state.committed_text).toBe("");

    expect(
      reducePiEvent(
        state,
        piEvent({
          type: "message_end",
          message: { role: "user", content: [{ type: "text", text: "private" }] },
        }),
      ),
    ).toEqual([]);
    expect(state.committed_text).toBe("");
  });

  it("provider 错误消息不产生权威文本，agent_settled 时归为 failed", () => {
    const state = createPiEventState("local_model_unavailable");
    reducePiEvent(state, piEvent({ type: "agent_start" }));
    reducePiEvent(
      state,
      piEvent({
        type: "message_end",
        message: {
          role: "assistant",
          content: [],
          stopReason: "error",
          errorMessage: "CANARY-ERROR-BODY",
          usage: { input: 1, output: 0, totalTokens: 1 },
        },
      }),
    );
    expect(state.committed_text).toBeUndefined();

    const events = reducePiEvent(
      state,
      piEvent({ type: "agent_settled", aborted: false }),
    );
    expect(events).toEqual([
      { type: "failed", code: "local_model_unavailable" },
    ]);
    expect(state.last_failure_code).toBe("local_model_unavailable");
    expect(JSON.stringify(events)).not.toContain("CANARY-ERROR-BODY");
  });

  it("工具事件只保留受控阶段，丢弃参数、增量与结果", () => {
    const state = createPiEventState();
    const started = reducePiEvent(
      state,
      piEvent({
        type: "tool_execution_start",
        toolCallId: "call-conversation",
        toolName: "search_feishu_group_messages",
        args: { query: "CANARY-TOOL-ARGS" },
      }),
    );
    expect(started).toEqual([{
      type: "tool_started",
      tool_call_id: "call-conversation",
      stage: "conversation",
    }]);

    const updated = reducePiEvent(
      state,
      piEvent({
        type: "tool_execution_update",
        toolCallId: "call-conversation",
        toolName: "search_feishu_group_messages",
        args: { query: "CANARY-TOOL-ARGS" },
        partialResult: { content: "CANARY-TOOL-PARTIAL" },
      }),
    );
    expect(updated).toEqual([]);

    const finished = reducePiEvent(
      state,
      piEvent({
        type: "tool_execution_end",
        toolCallId: "call-conversation",
        toolName: "search_feishu_group_messages",
        result: { content: "CANARY-TOOL-RESULT" },
        isError: false,
      }),
    );
    expect(finished).toEqual([{
      type: "tool_finished",
      tool_call_id: "call-conversation",
      stage: "conversation",
    }]);
    expect(JSON.stringify([...started, ...updated, ...finished])).not.toMatch(
      /CANARY-TOOL|search_feishu/u,
    );
  });

  it("排队输入只保留数量，不把补充正文带出 Pi 适配器", () => {
    const state = createPiEventState();
    const events = reducePiEvent(
      state,
      piEvent({
        type: "queue_update",
        steering: ["CANARY-STEERING-TEXT"],
        followUp: ["CANARY-FOLLOW-UP-TEXT", "CANARY-SECOND-FOLLOW-UP"],
      }),
    );

    expect(events).toEqual([{
      type: "input_queue",
      queue: { steering: 1, follow_up: 2 },
    }]);
    expect(JSON.stringify(events)).not.toMatch(/CANARY/u);
  });

  it("宿主登记的 private MCP 显示为资料阶段", () => {
    const state = createPiEventState();
    expect(
      reducePiEvent(
        state,
        piEvent({
          type: "tool_execution_start",
          toolCallId: "call-private-mcp",
          toolName: "read_mcp_tool",
          args: {
            tool: "magpie.private/search_group_messages",
            arguments: { query: "CANARY-PRIVATE-MCP" },
          },
        }),
      ),
    ).toEqual([{
      type: "tool_started",
      tool_call_id: "call-private-mcp",
      stage: "workbench",
    }]);
  });

  it("新增的私密工具使用准确进度阶段", () => {
    const cases = [
      ["get_my_pi_activity", "workbench"],
      ["read_private_calendar", "review"],
      ["read_private_attachment", "history"],
      ["read_private_conversation_turn", "history"],
      ["search_private_pc_files", "workspace"],
      ["render_private_chart", "drafting"],
      ["manage_private_fact", "drafting"],
    ] as const;
    for (const [toolName, stage] of cases) {
      const events = reducePiEvent(
        createPiEventState(),
        piEvent({
          type: "tool_execution_start",
          toolCallId: `call-${toolName}`,
          toolName,
          args: {},
        }),
      );
      expect(events).toEqual([{
        type: "tool_started",
        tool_call_id: `call-${toolName}`,
        stage,
      }]);
    }
  });

  it("未来或宿主外工具只报告通用阶段", () => {
    const state = createPiEventState();
    expect(
      reducePiEvent(
        state,
        piEvent({
          type: "tool_execution_start",
          toolCallId: "call-unknown",
          toolName: "future_private_tool",
          args: { canary: "CANARY-FUTURE-ARGS" },
        }),
      ),
    ).toEqual([{
      type: "tool_started",
      tool_call_id: "call-unknown",
      stage: "other",
    }]);
  });

  it("abort 导致的错误按 cancelled 收口，不记为 provider 失败", () => {
    const state = createPiEventState("local_model_unavailable");
    reducePiEvent(state, piEvent({ type: "agent_start" }));
    reducePiEvent(
      state,
      piEvent({
        type: "message_end",
        message: {
          role: "assistant",
          content: [],
          stopReason: "error",
          errorMessage: "aborted",
        },
      }),
    );
    expect(
      reducePiEvent(state, piEvent({ type: "agent_settled", aborted: true })),
    ).toEqual([{ type: "settled", aborted: true }]);
    expect(state.last_failure_code).toBeUndefined();
  });

  it("未知事件被忽略", () => {
    const state = createPiEventState();
    expect(
      reducePiEvent(state, piEvent({ type: "some_future_event", payload: "x" })),
    ).toEqual([]);
  });
});
