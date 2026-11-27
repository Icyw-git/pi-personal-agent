/**
 * Pi 事件到安全 lane 事件的归约。
 *
 * 规则：
 * - text_delta 只用于同 lane 即时视图；
 * - message_end 产生权威消息，替换 delta 累积；
 * - agent_end 不结束 run，自动 retry 仍可能继续；
 * - 只有 agent_settled 让 runner 进入 idle。
 * 原始 errorMessage 一律丢弃，只保留稳定状态。
 */

import type { AgentSessionEvent } from "@earendil-works/pi-coding-agent";
import type { ErrorCode } from "../../contracts/errors.js";
import type { SafeUsage, ToolStage } from "../../contracts/lane.js";
import type { LaneRuntimeEvent } from "../../ports/laneRunner.js";

function toolStage(toolName: string): ToolStage {
  switch (toolName) {
    case "list_feishu_groups":
    case "search_feishu_group_messages":
    case "read_feishu_group_messages":
    case "read_feishu_group_attachment":
      return "conversation";
    case "search_feishu_documents":
    case "read_feishu_document":
      return "documents";
    case "get_my_workbench":
    case "get_my_pi_activity":
    case "get_personal_agent_capabilities":
    case "get_private_proposals":
    case "revise_private_proposal":
    case "discover_mcp_tools":
    case "read_mcp_tool":
    case "discover_public_mcp_tools":
    case "read_public_mcp":
      return "workbench";
    case "get_private_review":
    case "read_private_calendar":
      return "review";
    case "search_private_conversations":
    case "read_private_conversation_turn":
    case "read_private_delegation_result":
    case "find_codex_delegation_sessions":
    case "search_private_attachments":
    case "list_previous_attachments":
    case "use_previous_attachment":
    case "read_private_attachment":
    case "attach_private_input":
      return "history";
    case "prepare_private_email_draft":
    case "prepare_private_cloud_draft":
    case "prepare_private_cloud_draft_update":
    case "prepare_private_cloud_draft_delete":
    case "manage_private_email_draft":
    case "prepare_private_email_action":
    case "prepare_private_feishu_message":
    case "prepare_private_feishu_reply":
    case "prepare_private_course_upload":
    case "capture_private_inbox_item":
    case "manage_private_inbox":
    case "propose_private_fact":
    case "manage_private_fact":
    case "propose_private_commitment":
    case "manage_private_commitment":
    case "write_private_output":
    case "write_private_workbook":
    case "write_private_presentation":
    case "render_private_chart":
    case "render_private_speech":
    case "generate_private_image":
      return "drafting";
    case "read":
    case "ls":
    case "find":
    case "list_pc_search_roots":
    case "grep":
    case "search":
    case "write":
    case "edit":
    case "search_private_workspace":
    case "use_private_email_attachment":
    case "search_private_pc_files":
    case "search_indexed_pc_files":
    case "read_local_pc_pdf":
    case "read_local_pc_office":
    case "read_local_pc_media":
    case "inspect_current_output":
    case "attach_local_pc_file":
    case "save_private_attachment_to_pc":
    case "use_private_pc_file":
    case "refresh_private_pc_file":
      return "workspace";
    default:
      return "other";
  }
}

export interface PiEventState {
  active: boolean;
  live_text: string;
  committed_text?: string | undefined;
  retry_count: number;
  usage?: SafeUsage | undefined;
  /** 最近一条 assistant 消息是否为 provider 错误；retry 开始前保留。 */
  last_failed: boolean;
  /** 已发出 failed 事件、等待 session.prompt 抛出稳定 code。 */
  last_failure_code?: ErrorCode | undefined;
  /** provider 错误在 private/public 折叠成的稳定 code。 */
  readonly failure_code: ErrorCode;
}

export function createPiEventState(
  failureCode: ErrorCode = "internal_error",
): PiEventState {
  return {
    active: false,
    live_text: "",
    retry_count: 0,
    last_failed: false,
    failure_code: failureCode,
  };
}

function textOfMessage(message: unknown): string | undefined {
  if (typeof message !== "object" || message === null) {
    return undefined;
  }
  const role = (message as { role?: unknown }).role;
  if (role !== "assistant") {
    return undefined;
  }
  const content = (message as { content?: unknown }).content;
  if (!Array.isArray(content)) {
    return undefined;
  }
  const parts: string[] = [];
  for (const block of content) {
    if (
      typeof block === "object" &&
      block !== null &&
      (block as { type?: unknown }).type === "text" &&
      typeof (block as { text?: unknown }).text === "string"
    ) {
      parts.push((block as { text: string }).text);
    }
  }
  return parts.join("");
}

function safeNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : undefined;
}

function usageOfMessage(message: unknown): SafeUsage | undefined {
  if (typeof message !== "object" || message === null) {
    return undefined;
  }
  const usage = (message as { usage?: unknown }).usage;
  if (typeof usage !== "object" || usage === null) {
    return undefined;
  }
  const input = safeNumber((usage as { input?: unknown }).input);
  const output = safeNumber((usage as { output?: unknown }).output);
  const total = safeNumber((usage as { totalTokens?: unknown }).totalTokens);
  if (input === undefined || output === undefined || total === undefined) {
    return undefined;
  }
  return {
    input_tokens: input,
    output_tokens: output,
    total_tokens: total,
  };
}

export function reducePiEvent(
  state: PiEventState,
  event: AgentSessionEvent,
): readonly LaneRuntimeEvent[] {
  switch (event.type) {
    case "agent_start":
      state.active = true;
      return [];
    case "message_start":
      state.live_text = "";
      return [{ type: "message_started" }];
    case "message_update": {
      const update = event.assistantMessageEvent;
      if (update.type === "text_delta") {
        state.live_text = `${state.live_text}${update.delta}`;
        return [{ type: "delta", delta: update.delta }];
      }
      return [];
    }
    case "tool_execution_start":
      return [{
        type: "tool_started",
        tool_call_id: event.toolCallId,
        stage: toolStage(event.toolName),
      }];
    case "tool_execution_update":
      return [];
    case "tool_execution_end":
      return [{
        type: "tool_finished",
        tool_call_id: event.toolCallId,
        stage: toolStage(event.toolName),
      }];
    case "queue_update":
      return [{
        type: "input_queue",
        queue: {
          steering: event.steering.length,
          follow_up: event.followUp.length,
        },
      }];
    case "message_end": {
      if ((event.message as { role?: unknown }).role !== "assistant") {
        return [];
      }
      const stopReason = (event.message as { stopReason?: unknown }).stopReason;
      const failed = stopReason === "error";
      state.last_failed = failed;
      state.live_text = "";
      const usage = usageOfMessage(event.message);
      const events: LaneRuntimeEvent[] = [];
      if (failed) {
        // provider 错误正文一律丢弃；只保留稳定 code，由 agent_settled 收口。
        if (usage !== undefined) {
          state.usage = usage;
          events.push({ type: "usage", usage });
        }
        return events;
      }
      const text = textOfMessage(event.message);
      if (text !== undefined) {
        state.committed_text = text;
      }
      events.push({ type: "message_committed" });
      if (usage !== undefined) {
        state.usage = usage;
        events.push({ type: "usage", usage });
      }
      return events;
    }
    case "agent_end":
      return [{ type: "agent_ended", will_retry: event.willRetry }];
    case "compaction_start":
      return [{ type: "context_compaction", state: "running" }];
    case "compaction_end":
      return [{
        type: "context_compaction",
        state: event.aborted ? undefined : event.result === undefined ? "failed" : "compacted",
      }];
    case "agent_settled": {
      state.active = false;
      if (state.last_failed && !event.aborted) {
        state.last_failed = false;
        state.last_failure_code = state.failure_code;
        return [{ type: "failed", code: state.failure_code }];
      }
      state.last_failed = false;
      return [{ type: "settled", aborted: event.aborted }];
    }
    case "auto_retry_start":
      state.retry_count += 1;
      return [{
        type: "retry",
        retry: {
          attempt: event.attempt,
          max_attempts: event.maxAttempts,
          delay_ms: event.delayMs,
        },
      }];
    default:
      return [];
  }
}
