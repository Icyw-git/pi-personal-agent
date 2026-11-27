/**
 * NEXT-11 L0：消息平台、`message.send` 与单条回复的类型化契约。
 *
 * 消息发送与低敏通知是两条不同链路：通知复用 NotificationChannel 与 Delivery，
 * 只携带安全模板参数；消息发送绑定真实账户、目标会话、最终正文与批准，
 * 二者不能互相代表授权。合成平台保持 `fake-message`，飞书群聊回复
 * 使用独立的 `feishu-im` 连接器与显式能力；最终正文只落 private 对象，
 * 安全状态与日志不含正文或会话标识。
 */

import type { ObjectRef } from "./common.js";
import type {
  ActionNotificationState,
  ActionVerificationState,
  ApprovalApprover,
} from "./action.js";
import type { ActionRefId, IntentId, PlanId } from "./ids.js";

/** 规范化版本变化会使旧批准与旧摘要不再匹配。 */
export const MESSAGE_SEND_CANONICALIZATION_VERSION = "message.send.v1" as const;
export const MESSAGE_REPLY_CANONICALIZATION_VERSION = "message.reply.v1" as const;
export const MESSAGE_CANONICALIZATION_VERSIONS = [
  MESSAGE_SEND_CANONICALIZATION_VERSION, MESSAGE_REPLY_CANONICALIZATION_VERSION,
] as const;
export type MessageCanonicalizationVersion = (typeof MESSAGE_CANONICALIZATION_VERSIONS)[number];
export type MessageActionType = "message.send" | "message.reply";

export function messageActionType(version: MessageCanonicalizationVersion): MessageActionType {
  return version === MESSAGE_REPLY_CANONICALIZATION_VERSION ? "message.reply" : "message.send";
}

export const FAKE_MESSAGE_INBOUND_CONNECTOR_ID = "fake-message-inbound";
export const FAKE_MESSAGE_RECEIVED_EVENT = "message.received";

/** 每个平台独立登记 connector、账户、能力与验收证据。 */
export const MESSAGE_PLATFORMS = ["fake-message", "feishu-im"] as const;
export type MessagePlatform = (typeof MESSAGE_PLATFORMS)[number];

export function messagePlatformForConnector(
  connectorId: string,
): MessagePlatform | undefined {
  return MESSAGE_PLATFORMS.find((platform) => platform === connectorId);
}

/** L0 只允许私密会话；公开频道与群发不在本切片。 */
export const MESSAGE_VISIBILITIES = ["private"] as const;
export type MessageVisibility = (typeof MESSAGE_VISIBILITIES)[number];

export const MESSAGE_SEND_PLAN_STATES = [
  "prepared",
  "approved",
  "succeeded",
  "failed",
  "unknown",
  "cancelled",
  "expired",
] as const;
export type MessageSendPlanState = (typeof MESSAGE_SEND_PLAN_STATES)[number];

export const MESSAGE_SEND_DISPATCH_STATES = [
  "dispatching",
  "succeeded",
  "failed",
  "unknown",
] as const;
export type MessageSendDispatchState =
  (typeof MESSAGE_SEND_DISPATCH_STATES)[number];

/** 目标会话快照：会话 id 与版本同时绑定，任一漂移都使批准失效。 */
export interface MessageTarget {
  readonly conversation_kind: "conversation";
  readonly conversation_id: string;
  readonly conversation_version: string;
}

/** 最终正文快照；计划创建后不再从草稿或来源自动更新。 */
export interface MessageSendPayload {
  readonly kind: "message.send";
  readonly body: string;
}

export interface MessageReplyPayload {
  readonly kind: "message.reply";
  readonly body: string;
  readonly in_reply_to_message_id: string;
}

export type MessagePayload = MessageSendPayload | MessageReplyPayload;

export interface MessageSendApproval {
  readonly approved_by: "local_user";
  readonly approved_at: string;
  /** 签发批准的 actor 与 surface；派发只接受同一 actor。 */
  readonly approver?: ApprovalApprover | undefined;
  /** 批准绑定的账户主体；必须与计划主体一致。 */
  readonly account_subject_ref?: ObjectRef | undefined;
  /** 批准绑定的账户同意版本；必须与计划同意版本一致。 */
  readonly consent_version?: number | undefined;
  /** 签发时的 host 外部写安全策略版本；旧批准不能授权派发。 */
  readonly policy_version?: number | undefined;
  /** 签发时由 host 生成的一次性 nonce 引用；明文不进入日志或投影。 */
  readonly nonce_ref?: ObjectRef | undefined;
  /** 批准时的计划 revision；派发前必须与当前计划一致。 */
  readonly plan_revision: number;
  readonly payload_digest: string;
  /** 批准自身期限，取计划期限与签发 TTL 的较小值。 */
  readonly expires_at?: string | undefined;
  /** 派发意图写入时标记；已消费的批准不能再次授权派发。 */
  readonly consumed_at?: string | undefined;
}

/**
 * 本地消息发送计划。
 *
 * `payload_ref` 指向 private canonical 载荷对象（含最终正文）；
 * `payload_digest` 覆盖账户、平台、目标会话、公开范围与正文，
 * 任何字段漂移都会使批准失效。
 */
export interface MessageSendPlan {
  readonly plan_id: PlanId;
  readonly revision: number;
  /** 低敏引用：工作台与通知只使用它，不暴露会话 id 或正文。 */
  readonly safe_ref: ActionRefId;
  /** 与连接器调用共用；本地计划 id 不创造远端 exactly-once。 */
  readonly operation_id: string;
  readonly account_id: string;
  readonly account_subject_ref: ObjectRef;
  readonly platform: MessagePlatform;
  readonly target: MessageTarget;
  readonly visibility: MessageVisibility;
  readonly payload_ref: ObjectRef;
  readonly payload_digest: string;
  readonly canonicalization_version: MessageCanonicalizationVersion;
  readonly consent_version: number;
  readonly state: MessageSendPlanState;
  readonly approval?: MessageSendApproval | undefined;
  readonly expires_at: string;
  readonly created_at: string;
  readonly updated_at: string;
}

/** 派发记录与回执：只允许核对远端消息，不提供自动重发入口。 */
export interface MessageSendDispatch {
  readonly dispatch_id: IntentId;
  readonly revision: number;
  readonly plan_id: PlanId;
  readonly plan_revision: number;
  readonly operation_id: string;
  readonly account_id: string;
  readonly payload_digest: string;
  readonly target: MessageTarget;
  readonly payload_ref: ObjectRef;
  readonly state: MessageSendDispatchState;
  readonly execution_code: string;
  readonly verification: ActionVerificationState;
  readonly remote_message_id?: string | undefined;
  readonly created_at: string;
  readonly updated_at: string;
}

/** 低敏状态：用于工作台/演示，不含会话 id、正文或远端消息 id。 */
export interface MessageSendSafeStatus {
  readonly plan_id: PlanId;
  readonly revision: number;
  readonly action_type: MessageActionType;
  readonly state: MessageSendPlanState;
  readonly verification: ActionVerificationState;
  /** NEXT-11 切片 2：结果通知的 Delivery 聚合状态；不含 Delivery 标识。 */
  readonly notification: ActionNotificationState;
  readonly dispatch_id?: IntentId | undefined;
  readonly needs_attention: boolean;
  readonly updated_at: string;
}

/**
 * 最终预览：只经已解锁本机工作台读取，返回最终正文与会话快照。
 *
 * 这是“批准的就是将要发送的内容”的只读依据；预览本身不创建批准、
 * 不消费 nonce、不写意图、不调用连接器。
 */
export interface MessageSendPreview {
  readonly plan_id: PlanId;
  readonly revision: number;
  readonly action_type: MessageActionType;
  readonly in_reply_to_message_id?: string | undefined;
  readonly platform: MessagePlatform;
  readonly target: MessageTarget;
  readonly visibility: MessageVisibility;
  readonly body: string;
  readonly payload_digest: string;
  readonly state: MessageSendPlanState;
  readonly approval?: MessageSendApproval | undefined;
  readonly dispatch_started: boolean;
  readonly expires_at: string;
  readonly updated_at: string;
}
