/**
 * R2 lane、run 与投影契约。
 *
 * 受理记录只关联工作，不代表外部业务结果；RunRecord 不保存 private
 * prompt/response 文本。ProjectionGrant 的正文与摘要都是派生受限对象，
 * 安全视图只暴露状态、字段数和期限。
 */

import type {
  LocalWorkbenchActor,
  ObjectRef,
  PairedDeviceActor,
  Purpose,
} from "./common.js";
import type { ErrorCode } from "./errors.js";
import type { CommitmentId, ProjectionId, RunId } from "./ids.js";

export const LANES = ["public", "private", "projection"] as const;
export type Lane = (typeof LANES)[number];

export const REQUEST_ORIGINS = [
  "workbench",
  "paired_device",
  "feishu",
  "scheduler",
  "recovery",
  "public_client",
] as const;
export type RequestOrigin = (typeof REQUEST_ORIGINS)[number];

export const REQUEST_STATES = [
  "accepted",
  "queued",
  "running",
  "settled",
  "failed",
  "cancelled",
  "interrupted",
  "needs_review",
] as const;
export type RequestState = (typeof REQUEST_STATES)[number];

export const RUN_STATES = [
  "queued",
  "active",
  "settled",
  "failed",
  "cancelled",
  "interrupted",
  "needs_review",
] as const;
export type RunState = (typeof RUN_STATES)[number];

export const RUNNER_KINDS = [
  "public-pi",
  "private-pi",
  "projection-pi",
  "deterministic",
] as const;
export type RunnerKind = (typeof RUNNER_KINDS)[number];

export const ACTIVE_INPUT_MODES = ["steer", "follow_up"] as const;
export type ActiveInputMode = (typeof ACTIVE_INPUT_MODES)[number];

/**
 * Pi 当前排队中的用户输入数量。
 *
 * 队列原文只存在于 Pi 内存，手机只显示是否仍有补充等待交接。
 */
export interface InputQueueSnapshot {
  readonly steering: number;
  readonly follow_up: number;
}

/**
 * 手机可显示的受控工具阶段。
 *
 * 只表达用户能理解的工作类别；具体工具名、参数、中间结果和对象标识
 * 都不进入 lane 事件或手机事件流。
 */
export const TOOL_STAGES = [
  "conversation",
  "documents",
  "workbench",
  "history",
  "review",
  "drafting",
  "workspace",
  "other",
] as const;
export type ToolStage = (typeof TOOL_STAGES)[number];

export const PROJECTION_STATES = [
  "prepared",
  "approved",
  "consumed",
  "expired",
  "revoked",
] as const;
export type ProjectionState = (typeof PROJECTION_STATES)[number];

export const PROJECTION_CANONICALIZATION_VERSION = "projection.v1" as const;

/** Request 与派生批准只记录宿主已验证的本机或已配对设备 actor。 */
export type VerifiedActorRef = LocalWorkbenchActor | PairedDeviceActor;

/** 可跨到 control-plane 的关联引用：只含随机 id 和类型。 */
export interface SafeRef {
  readonly kind: "request" | "run" | "projection";
  readonly id: string;
}

export interface RequestRecord {
  readonly request_id: string;
  readonly origin: RequestOrigin;
  readonly lane: Lane;
  readonly actor: VerifiedActorRef;
  readonly purpose: Purpose;
  readonly state: RequestState;
  readonly correlation_refs: readonly SafeRef[];
  readonly created_at: string;
  readonly updated_at: string;
  readonly error_code?: ErrorCode | undefined;
}

export interface SafeUsage {
  readonly input_tokens: number;
  readonly output_tokens: number;
  readonly total_tokens: number;
}

export interface RunRecord {
  readonly run_id: RunId;
  readonly request_id: string;
  readonly runner_kind: RunnerKind;
  readonly session_ref?: string | undefined;
  readonly profile_id: string;
  readonly state: RunState;
  readonly active_input_mode?: ActiveInputMode | undefined;
  readonly started_at: string;
  readonly settled_at?: string | undefined;
  readonly model_config_id?: string | undefined;
  readonly retry_count: number;
  readonly usage?: SafeUsage | undefined;
  readonly error_code?: ErrorCode | undefined;
}

/** 公共安全状态：不含 prompt、response、标题、字段值或摘要。 */
export interface SafeRunStatus {
  readonly request_id: string;
  readonly run_id: RunId;
  readonly lane: Lane;
  readonly runner_kind: RunnerKind;
  readonly state: RunState;
  readonly request_state: RequestState;
  readonly retry_count: number;
  readonly has_authoritative_text: boolean;
  readonly active_input_mode?: ActiveInputMode | undefined;
  readonly usage?: SafeUsage | undefined;
  readonly error_code?: ErrorCode | undefined;
}

/** 可跨到 control-plane 的 run 状态事件。 */
export interface SafeRunEvent {
  readonly type: "run.state";
  readonly run_id: RunId;
  readonly request_id: string;
  readonly lane: Lane;
  readonly state: RunState;
  readonly retry_count: number;
  readonly error_code?: ErrorCode | undefined;
}

export interface SafeRunEventSink {
  emit(event: SafeRunEvent): void;
}

export const PROJECTION_FIELDS = [
  "title",
  "kind",
  "due_at",
  "due_timezone",
  "next_action",
  "waiting_for",
] as const;
export type ProjectionField = (typeof PROJECTION_FIELDS)[number];

export interface FieldProjection {
  readonly field: ProjectionField;
  readonly max_chars: number;
}

export interface ProjectedField {
  readonly field: ProjectionField;
  readonly value: string;
}

/**
 * 投影正文。fields 按 PROJECTION_FIELDS 的固定顺序排列，
 * 因此同一字段集与值产生相同 canonical 文本与摘要。
 */
export interface ProjectedPayload {
  readonly canonicalization_version: typeof PROJECTION_CANONICALIZATION_VERSION;
  readonly sensitivity: "derived-restricted";
  readonly fields: readonly ProjectedField[];
}

export interface ProjectionGrant {
  readonly projection_id: ProjectionId;
  readonly revision: number;
  readonly source_refs: readonly ObjectRef[];
  readonly field_policy: readonly FieldProjection[];
  readonly projected_payload_ref: ObjectRef;
  readonly payload_digest_ref: ObjectRef;
  readonly canonicalization_version: typeof PROJECTION_CANONICALIZATION_VERSION;
  readonly purpose: Purpose;
  readonly target_provider_id: string;
  readonly target_session_id?: string | undefined;
  readonly approved_by?: VerifiedActorRef | undefined;
  readonly state: ProjectionState;
  readonly expires_at: string;
  readonly created_at: string;
  readonly updated_at: string;
}

/** 持久化记录：grant 与其准备时的来源快照一起保存，用于重启后复核。 */
export interface ProjectionGrantRecord {
  readonly grant: ProjectionGrant;
  readonly source_commitment_id: CommitmentId;
  readonly source_commitment_revision: number;
  readonly source_object_refs: readonly ObjectRef[];
}

/** 只允许本机私密工作台读取的投影预览。 */
export interface PrivateProjectionView {
  readonly grant: ProjectionGrant;
  readonly payload: ProjectedPayload;
}

/** 公共安全状态：只含计数、状态、目的地和期限。 */
export interface SafeProjectionStatus {
  readonly projection_id: ProjectionId;
  readonly revision: number;
  readonly state: ProjectionState;
  readonly field_count: number;
  readonly source_count: number;
  readonly target_provider_id: string;
  readonly expires_at: string;
  readonly approval_required: boolean;
}
