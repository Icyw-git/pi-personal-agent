/**
 * Lane runner 端口。
 *
 * application 只依赖本接口；适配器负责把 Pi 事件折叠成这些安全事件。
 * 事件不携带完整消息文本：live delta 仅供同 lane 的即时视图，
 * 权威文本由 getCommittedText() 单独读取。
 */

import type { ErrorCode } from "../contracts/errors.js";
import type {
  InputQueueSnapshot,
  Lane,
  ProjectedPayload,
  SafeUsage,
  ToolStage,
} from "../contracts/lane.js";
import type {
  MobileAgentArtifactRef,
  MobileAgentEmailSourceRef,
  MobileAgentImageInput,
  MobileAgentModelOption,
  MobileAgentModelSettings,
  MobileAgentContext,
  MobileAgentOutputInput,
  MobileAgentThinkingLevel,
  MobilePublicQueryPreview,
} from "../contracts/mobile.js";
import type { MobileAgentDocumentSource } from "../contracts/cloudDocument.js";
import type { MobileAgentGroupMessageSource } from "../contracts/conversation.js";
import type { PrivateEmailRequestAttachment } from "../contracts/schemas.js";
import type { AttachmentInput } from "../domain/action.js";
import type { DomainTransaction } from "./domainStore.js";
import type {
  PrivateLocalPcHistoryQuery,
  PrivatePcFileReference,
  PrivatePcHistoryQuery,
  PrivatePcHistoryResult,
  PrivatePcLocalFileReference,
  PrivatePcPdfReference,
  PrivatePcWorkbookReference,
} from "./privatePcFiles.js";
import type { MobileAgentFileOutputSource } from "./mobileAgentRequest.js";

export type InputDisposition = "queued" | "handled";

/** Pi 自动恢复的稳定进度；不包含 provider 错误正文。 */
export interface RetryProgress {
  readonly attempt: number;
  readonly max_attempts?: number | undefined;
  readonly delay_ms?: number | undefined;
}

export type LaneRuntimeEvent =
  | { readonly type: "message_started" }
  | { readonly type: "delta"; readonly delta: string }
  | {
      readonly type: "tool_started";
      readonly tool_call_id: string;
      readonly stage: ToolStage;
    }
  | {
      readonly type: "tool_finished";
      readonly tool_call_id: string;
      readonly stage: ToolStage;
    }
  | {
      readonly type: "input_queue";
      readonly queue: InputQueueSnapshot;
    }
  | { readonly type: "message_committed" }
  | { readonly type: "agent_ended"; readonly will_retry: boolean }
  | { readonly type: "retry"; readonly retry: RetryProgress }
  | { readonly type: "context_compaction"; readonly state: MobileAgentContext["compaction"] }
  | { readonly type: "settled"; readonly aborted: boolean }
  | { readonly type: "failed"; readonly code: ErrorCode }
  | { readonly type: "usage"; readonly usage: SafeUsage };

/** 运行期诊断只含结构信息，不含 prompt、响应或资源路径。 */
export interface LaneSessionDiagnostics {
  readonly lane: Lane;
  readonly session_ref: string;
  readonly persisted: boolean;
  readonly tool_names: readonly string[];
  readonly provider_id: string;
  readonly model_id: string;
  readonly model_option_id?: string | undefined;
  readonly thinking_level?: MobileAgentThinkingLevel | undefined;
}

/** Pi-owned session history passed through the host as an opaque private value. */
export interface PrivateLaneSessionCheckpoint {
  readonly session_id: string;
  readonly session_format: "pi-session-v3";
  readonly entries_json: string;
  readonly entry_count: number;
  readonly leaf_entry_id?: string | undefined;
  /** The user-message entry appended for the current host request. */
  readonly last_user_entry_id?: string | undefined;
  /** Its parent; retrying restores this point before appending new input. */
  readonly last_user_branch_from_entry_id?: string | undefined;
  readonly context?: MobileAgentContext | undefined;
}

export interface LaneSession {
  readonly lane: Lane;
  readonly session_ref: string;
  isActive(): boolean;
  hasAuthoritativeText(): boolean;
  getCommittedText(): string | undefined;
  getContextProgress?(): MobileAgentContext | undefined;
  capturePrivateCheckpoint(): PrivateLaneSessionCheckpoint | undefined;
  diagnostics(): LaneSessionDiagnostics;
  configurePrivateModel(
    modelId: string,
    thinkingLevel: MobileAgentThinkingLevel,
  ): Promise<MobileAgentModelSettings>;
  prompt(
    input: string,
    images?: readonly MobileAgentImageInput[] | undefined,
  ): Promise<void>;
  steer(text: string): Promise<InputDisposition>;
  followUp(text: string): Promise<InputDisposition>;
  clearQueuedInput(): InputQueueSnapshot;
  abort(): Promise<void>;
  waitForIdle(): Promise<void>;
  dispose(): Promise<void>;
  subscribe(listener: (event: LaneRuntimeEvent) => void): () => void;
}

export interface OpenPublicSessionInput {
  readonly session_id?: string | undefined;
  readonly model_settings?: MobileAgentModelSettings | undefined;
  readonly tools?: readonly LaneToolDefinition[] | undefined;
}

/**
 * 由宿主装配并决定在哪次会话中可见的工具。
 *
 * application 不依赖 Pi 的 ToolDefinition。支持视觉的 private 会话可以接收
 * 内存中的原生工具图片；其他会话只接收文本结果。
 */
export interface LaneToolDefinition {
  readonly name: string;
  readonly label: string;
  readonly description: string;
  readonly parameters: Record<string, unknown>;
  execute(
    id: string,
    args: unknown,
    signal?: AbortSignal,
    addImage?: LaneToolImageReceiver,
  ): Promise<string>;
}

export type LaneToolImageReceiver = (image: MobileAgentImageInput) => void;

/** Host-owned context fixed for one private run; tools cannot widen it. */
export interface PrivateLaneToolContext {
  readonly request_id: string;
  readonly proactive_research?: true;
  /** Opaque references valid only for this run, shared with its attachment tools. */
  readonly history_turn_refs?: Pick<Map<string, string>, "get" | "set">;
  readonly read_current_email_attachments?: (
    tx: DomainTransaction, selections: readonly PrivateEmailRequestAttachment[],
  ) => readonly AttachmentInput[];
  readonly confirm_public_query?: (
    preview: Omit<MobilePublicQueryPreview, "confirmation_id">,
    signal?: AbortSignal,
  ) => Promise<(() => void) | undefined>;
  /** Opaque host-approved workspace identity; tools must not derive paths from it. */
  readonly workspace_id?: string | undefined;
  /**
   * 工具把宿主读取或写入的私密对象登记到本次请求。
   *
   * 该回调只供宿主装配的工具使用，工具结果无需向模型返回对象标识。
   */
  readonly record_artifact?: (
    artifact: Exclude<MobileAgentArtifactRef, { kind: "pc_pdf" | "pc_workbook" | "pc_file" }>,
  ) => void;
  readonly record_pc_file?: (
    reference: PrivatePcPdfReference | PrivatePcWorkbookReference | PrivatePcFileReference,
  ) => void;
  readonly find_pc_file_history?: (query: PrivatePcHistoryQuery) => PrivatePcHistoryResult;
  readonly find_local_pc_file_history?: (query: PrivateLocalPcHistoryQuery) => PrivatePcHistoryResult<PrivatePcLocalFileReference>;
  /**
   * Attach a file or image produced by a trusted task tool to this request.
   * The callback stores bytes privately and does not expose an object reference
   * to the model.
   */
  readonly record_output?: (output: MobileAgentOutputInput) => void;
  readonly record_file_output?: (source: MobileAgentFileOutputSource, signal?: AbortSignal) => Promise<void>;
  readonly record_document_source?: (source: MobileAgentDocumentSource) => void;
  readonly record_group_message_source?: (source: MobileAgentGroupMessageSource) => void;
  readonly list_previous_email_sources?: () => readonly MobileAgentEmailSourceRef[];
  readonly find_previous_group_message_source?: (
    groupId: string,
    messageId: string,
  ) => MobileAgentGroupMessageSource | undefined;
}

export interface OpenPrivateSessionInput {
  readonly tools?: readonly LaneToolDefinition[] | undefined;
  /** The host has granted Pi's native whole-computer file tools. */
  readonly native_file_tools?: true | undefined;
  readonly checkpoint?: PrivateLaneSessionCheckpoint | undefined;
  /** Restore a checkpoint, then move Pi's leaf before this native branch point. */
  readonly branch_from_entry_id?: string | null | undefined;
  readonly model_settings?: MobileAgentModelSettings | undefined;
  readonly manage_context?: true;
}

export interface OpenProjectionSessionInput {
  readonly projection: ProjectedPayload;
}

export interface LaneSessionFactory {
  readonly public_profile_id: string;
  readonly private_profile_id: string;
  /** projection 只能发往该 provider；与批准目的地不一致时拒绝消费。 */
  readonly public_provider_id: string;
  readonly private_model_options: readonly MobileAgentModelOption[];
  readonly private_default_model_settings: MobileAgentModelSettings;
  readonly private_model_config_revision: string;
  openPublic(input: OpenPublicSessionInput): Promise<LaneSession>;
  openPrivate(input?: OpenPrivateSessionInput): Promise<LaneSession>;
  compactPrivateContext?(
    checkpoint: PrivateLaneSessionCheckpoint,
    settings: MobileAgentModelSettings,
    signal: AbortSignal,
  ): Promise<PrivateLaneSessionCheckpoint>;
  openProjection(input: OpenProjectionSessionInput): Promise<LaneSession>;
}
