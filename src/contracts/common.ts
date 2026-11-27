/**
 * R1 公共契约中的基础枚举、引用与限制。
 *
 * 长期实体只保存 ObjectRef；ObjectRef 是身份，不是访问许可。
 * 短期 DataRef、同意与投影批准属于后续阶段，本阶段不伪造这些能力。
 */

import { AppError, type ErrorCode } from "./errors.js";
import type { DeviceId } from "./ids.js";

export const SCHEMA_VERSION = "r4.1";
export const DOMAIN_DB_SCHEMA_VERSION = 69;
export const OBJECT_OWNER = "private-broker" as const;

/** R1 尚无账户/同意存储；所有遗忘记录使用固定聚合版本，后续阶段替换为真实版本。 */
export const R1_CONSENT_VERSION = 1;

export const SENSITIVITIES = [
  "public",
  "derived-restricted",
  "private",
  "credential",
] as const;
export type Sensitivity = (typeof SENSITIVITIES)[number];

export const SOURCE_TRUST_LEVELS = [
  "user_explicit",
  "host_verified",
  "external_untrusted",
  "inferred",
  "unknown",
] as const;
export type SourceTrust = (typeof SOURCE_TRUST_LEVELS)[number];

export const SOURCE_KINDS = [
  "local_input",
  "email",
  "document",
  "course",
  "message",
  "social",
  "user_confirmed",
  "system",
  "model_inferred",
] as const;
export type SourceKind = (typeof SOURCE_KINDS)[number];

export const EXTERNAL_SOURCE_KINDS = [
  "email",
  "document",
  "course",
  "message",
  "social",
  "system",
] as const;
export type ExternalSourceKind = (typeof EXTERNAL_SOURCE_KINDS)[number];

export const PURPOSES = [
  "authentication",
  "source_read",
  "capture",
  "triage",
  "semantic_summary",
  "commitment_tracking",
  "context_use",
  "context_retain",
  "projection",
  "action_prepare",
  "business_disclosure",
  "external_write",
  "reconcile",
  "notification",
  "diagnostics",
] as const;
export type Purpose = (typeof PURPOSES)[number];

export const INBOX_STATES = [
  "received",
  "triaging",
  "needs_review",
  "accepted",
  "converted",
  "deferred",
  "dismissed",
  "failed",
  "archived",
] as const;
export type InboxState = (typeof INBOX_STATES)[number];

export const COMMITMENT_STATES = [
  "candidate",
  "confirmed",
  "active",
  "waiting",
  "completed",
  "cancelled",
  "dismissed",
] as const;
export type CommitmentState = (typeof COMMITMENT_STATES)[number];

export const COMMITMENT_KINDS = [
  "obligation",
  "coursework",
  "project",
  "waiting_for",
  "personal",
] as const;
export type CommitmentKind = (typeof COMMITMENT_KINDS)[number];

export const FACT_STATES = [
  "candidate",
  "confirmed",
  "rejected",
  "suppressed",
  "expired",
] as const;
export type FactState = (typeof FACT_STATES)[number];

export const FACT_KINDS = [
  "identity_alias",
  "course",
  "project",
  "contact",
  "preference",
  "availability",
] as const;
export type FactKind = (typeof FACT_KINDS)[number];

export const TOMBSTONE_TARGET_KINDS = [
  "fact",
  "inbox_item",
  "commitment",
  "work_item",
  "source",
  "account",
] as const;
export type TombstoneTargetKind = (typeof TOMBSTONE_TARGET_KINDS)[number];

export const TOMBSTONE_MODES = [
  "stop_use",
  "delete_local",
  "revoke_connection",
] as const;
export type TombstoneMode = (typeof TOMBSTONE_MODES)[number];

export const DUE_CONFIRMATIONS = ["unconfirmed", "confirmed", "not_applicable"] as const;
export type DueConfirmation = (typeof DUE_CONFIRMATIONS)[number];

export const OBJECT_KINDS = [
  "inbox_content",
  "commitment_title",
  "commitment_next_action",
  "commitment_waiting_for",
  "commitment_project",
  "fact_value",
  "projection_payload",
  "projection_digest",
  "action_payload",
  "action_digest",
  "draft_payload",
  "message_payload",
  "attachment_content",
  "account_subject",
  "account_subject_fingerprint",
  "approval_nonce",
  "approval_evidence",
  "approval_challenge",
  "pairing_code_digest",
  "device_credential",
  "remote_receipt",
  "mobile_agent_input",
  "mobile_agent_images",
  "mobile_agent_files",
  "mobile_agent_outputs",
  "mobile_agent_response",
  "mobile_agent_session_checkpoint",
  "mobile_agent_document_sources",
  "mobile_agent_group_message_sources",
  "mobile_agent_pc_pdf_reference",
  "mobile_agent_pc_workbook_reference",
  "mobile_agent_pc_file_reference",
] as const;
export type ObjectKind = (typeof OBJECT_KINDS)[number];

export interface ObjectRef {
  readonly object_id: string;
  readonly owner: typeof OBJECT_OWNER;
  readonly object_kind: ObjectKind;
  readonly generation: number;
  readonly object_revision: number;
  readonly sensitivity: Sensitivity;
}

export interface SourceRef {
  readonly source_id: string;
  readonly source_kind: SourceKind;
  readonly account_id?: string | undefined;
  /** 用户可打开的原对象地址；只由宿主校验后的来源适配器填写。 */
  readonly source_url?: string | undefined;
  /**
   * 产生该来源的连接器。入站观察填写它，使同一账户下不同连接器的
   * 同名对象不会在 Inbox 外部键上互相覆盖；旧记录与本地录入保持缺省。
   */
  readonly connector_id?: string | undefined;
  readonly inbox_item_id?: string | undefined;
  readonly object_revision?: number | undefined;
  readonly observed_at: string;
  readonly source_trust: SourceTrust;
}

export interface Scope {
  readonly scope_id: string;
  readonly scope_kind: "personal" | "account" | "project";
}

export const PERSONAL_SCOPE: Scope = Object.freeze({
  scope_id: "personal",
  scope_kind: "personal",
});

export interface LocalWorkbenchActor {
  readonly actor_id: string;
  readonly surface: "local_workbench";
  readonly verified: true;
}

/**
 * 低敏控制面的接入通道；都只能提交降权命令。
 *
 * feishu_app 表示经官方回调信封校验的真实应用事件，由 HTTP 边缘构造，
 * 不接受客户端自报；它与模拟器通道分开，便于独立拒绝和审计。
 */
export const CONTROL_PLANE_CHANNELS = [
  "feishu_simulator",
  "feishu_app",
  "broker_ipc",
] as const;
export type ControlPlaneChannel = (typeof CONTROL_PLANE_CHANNELS)[number];

export function isControlPlaneChannel(
  value: unknown,
): value is ControlPlaneChannel {
  return (
    typeof value === "string" &&
    (CONTROL_PLANE_CHANNELS as readonly string[]).includes(value)
  );
}

/**
 * 低敏控制面。
 *
 * 它不是私密工作台：只能提交降权命令，永远不能签发 private Approval。
 * R4-a 在进程内构造飞书 actor；R5-a 起，broker_ipc 通道的 actor 只能由
 * 传输层认证后的 peer 身份构造，不接受客户端自报。
 */
export interface ControlPlaneActor {
  readonly actor_id: string;
  readonly surface: "control_plane";
  readonly verified: true;
  readonly channel: ControlPlaneChannel;
}

/**
 * 已配对手机 actor。
 *
 * 由宿主在 passkey assertion 验签成功后构造，不接受客户端自报；
 * 手机可查看私密原文、批准普通 private 行动，但不能配对/解冻设备、
 * 恢复账户、降敏或扩权。
 */
export interface PairedDeviceActor {
  readonly actor_id: string;
  readonly surface: "paired_device";
  readonly device_id: DeviceId;
  readonly verified: true;
  readonly user_verification: "passkey";
}

export interface StoreLimits {
  readonly maxContentBytes: number;
  readonly maxInboxItems: number;
  readonly maxCommitments: number;
  readonly maxFacts: number;
  readonly maxObjects: number;
  readonly maxObjectTotalBytes: number;
  readonly maxSearchResults: number;
  readonly maxActivityRows: number;
  readonly maxActionPlans: number;
  readonly maxEmailDrafts: number;
  readonly maxCourseUploadPlans: number;
  readonly maxCourseUploadDispatches: number;
  readonly maxCourseSubmissionPlans: number;
  readonly maxCourseSubmissionDispatches: number;
  readonly maxSocialReactPlans: number;
  readonly maxSocialReactDispatches: number;
  readonly maxMessageSendPlans: number;
  readonly maxMessageSendDispatches: number;
  readonly maxCredentials: number;
  readonly maxApprovals: number;
  readonly maxActionReceipts: number;
  readonly maxOutboxEntries: number;
  readonly maxDeliveries: number;
  readonly maxDeliveryAcks: number;
  readonly maxDevices: number;
  readonly maxDevicePairings: number;
  readonly maxApprovalChallenges: number;
  readonly maxWebAuthnRegistrationChallenges: number;
  readonly maxWebAuthnLoginChallenges: number;
  readonly maxAutomationPolicies: number;
  readonly maxAutomationOccurrences: number;
  readonly maxSuggestions: number;
  readonly maxProjectionGrants: number;
  readonly maxFeishuMessages: number;
  readonly maxFeishuEvents: number;
  readonly maxObservationReceipts: number;
  readonly maxObservationFailures: number;
}

export const DEFAULT_STORE_LIMITS: StoreLimits = Object.freeze({
  maxContentBytes: 256 * 1024,
  maxInboxItems: 1_000,
  maxCommitments: 5_000,
  maxFacts: 2_000,
  maxObjects: 10_000,
  maxObjectTotalBytes: 64 * 1024 * 1024,
  maxSearchResults: 50,
  maxActivityRows: 5_000,
  maxActionPlans: 1_000,
  maxEmailDrafts: 1_000,
  maxCourseUploadPlans: 200,
  maxCourseUploadDispatches: 200,
  maxCourseSubmissionPlans: 200,
  maxCourseSubmissionDispatches: 200,
  maxSocialReactPlans: 500,
  maxSocialReactDispatches: 500,
  maxMessageSendPlans: 500,
  maxMessageSendDispatches: 500,
  maxCredentials: 100,
  maxApprovals: 1_000,
  maxActionReceipts: 1_000,
  maxOutboxEntries: 1_000,
  maxDeliveries: 2_000,
  maxDeliveryAcks: 5_000,
  maxDevices: 32,
  maxDevicePairings: 128,
  maxApprovalChallenges: 1_000,
  maxWebAuthnRegistrationChallenges: 128,
  maxWebAuthnLoginChallenges: 256,
  maxAutomationPolicies: 128,
  maxAutomationOccurrences: 10_000,
  maxSuggestions: 2_000,
  maxProjectionGrants: 500,
  maxFeishuMessages: 1_000,
  maxFeishuEvents: 1_000,
  maxObservationReceipts: 2_000,
  maxObservationFailures: 500,
});

export const MAX_ID_BYTES = 256;

const INSTANT_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

export function isInstant(value: unknown): value is string {
  if (typeof value !== "string" || !INSTANT_PATTERN.test(value)) {
    return false;
  }
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString() === value;
}

export function assertInstant(
  value: unknown,
  code: ErrorCode = "invalid_request",
): string {
  if (!isInstant(value)) {
    throw new AppError(code, "时间格式无效");
  }
  return value;
}

export function assertLocalWorkbenchActor(
  value: unknown,
  code: ErrorCode = "forbidden",
): LocalWorkbenchActor {
  if (
    typeof value !== "object" ||
    value === null ||
    !("actor_id" in value) ||
    !("surface" in value) ||
    !("verified" in value)
  ) {
    throw new AppError(code, "仅允许本机已解锁工作台执行");
  }
  const actor = value as Record<string, unknown>;
  if (
    typeof actor.actor_id !== "string" ||
    actor.actor_id.length < 1 ||
    actor.actor_id.length > MAX_ID_BYTES ||
    actor.surface !== "local_workbench" ||
    actor.verified !== true
  ) {
    throw new AppError(code, "仅允许本机已解锁工作台执行");
  }
  return {
    actor_id: actor.actor_id,
    surface: "local_workbench",
    verified: true,
  };
}

export function assertControlPlaneActor(
  value: unknown,
  code: ErrorCode = "forbidden",
): ControlPlaneActor {
  if (
    typeof value !== "object" ||
    value === null ||
    !("actor_id" in value) ||
    !("surface" in value) ||
    !("verified" in value) ||
    !("channel" in value)
  ) {
    throw new AppError(code, "仅允许已认证低敏控制面执行");
  }
  const actor = value as Record<string, unknown>;
  if (
    typeof actor.actor_id !== "string" ||
    actor.actor_id.length < 1 ||
    actor.actor_id.length > MAX_ID_BYTES ||
    actor.surface !== "control_plane" ||
    actor.verified !== true ||
    !isControlPlaneChannel(actor.channel)
  ) {
    throw new AppError(code, "仅允许已认证低敏控制面执行");
  }
  return {
    actor_id: actor.actor_id,
    surface: "control_plane",
    verified: true,
    channel: actor.channel,
  };
}

export function assertPairedDeviceActor(
  value: unknown,
  code: ErrorCode = "forbidden",
): PairedDeviceActor {
  if (
    typeof value !== "object" ||
    value === null ||
    !("actor_id" in value) ||
    !("surface" in value) ||
    !("device_id" in value) ||
    !("verified" in value) ||
    !("user_verification" in value)
  ) {
    throw new AppError(code, "仅允许已配对设备执行");
  }
  const actor = value as Record<string, unknown>;
  if (
    typeof actor.actor_id !== "string" ||
    actor.actor_id.length < 1 ||
    actor.actor_id.length > MAX_ID_BYTES ||
    actor.surface !== "paired_device" ||
    typeof actor.device_id !== "string" ||
    actor.device_id.length < 1 ||
    actor.device_id.length > MAX_ID_BYTES ||
    actor.verified !== true ||
    actor.user_verification !== "passkey"
  ) {
    throw new AppError(code, "仅允许已配对设备执行");
  }
  return {
    actor_id: actor.actor_id,
    surface: "paired_device",
    device_id: actor.device_id as DeviceId,
    verified: true,
    user_verification: "passkey",
  };
}

export function nextCounter(
  current: number,
  field: string,
): number {
  if (!Number.isInteger(current) || current < 0) {
    throw new AppError("internal_error", `${field} 状态损坏`);
  }
  if (current >= Number.MAX_SAFE_INTEGER) {
    throw new AppError("capacity_exceeded", `${field} 已达到上限`);
  }
  return current + 1;
}
