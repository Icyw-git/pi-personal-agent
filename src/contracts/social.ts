/**
 * R9 L0：单一互动平台、单一动作 `social.react` 的类型化契约。
 *
 * 本切片只使用合成平台 `fake-social`：计划绑定目标对象、对象版本、公开范围与
 * 目标反应状态，不接触真实社交平台。`react` 设置明确目标状态（present/absent），
 * 不发送盲 toggle；unreact 是另一条新计划。
 */

import type { ObjectRef } from "./common.js";
import type {
  ActionNotificationState,
  ActionVerificationState,
  ApprovalApprover,
} from "./action.js";
import type { ActionRefId, IntentId, PlanId } from "./ids.js";

/** 规范化版本变化会使旧批准与旧摘要不再匹配。 */
export const SOCIAL_REACT_CANONICALIZATION_VERSION = "social.react.v1" as const;

/** L0 合成目标没有真实远端对象，使用固定版本表示计划绑定的目标快照。 */
export const SOCIAL_REACT_OBJECT_VERSION = "social.react.object.v1" as const;

/** L0 只登记合成平台；真实平台必须另行增加 manifest、适配器与授权。 */
export const SOCIAL_PLATFORMS = ["fake-social"] as const;
export type SocialPlatform = (typeof SOCIAL_PLATFORMS)[number];

export const SOCIAL_REACTIONS = ["like"] as const;
export type SocialReaction = (typeof SOCIAL_REACTIONS)[number];

/** 目标状态而不是 toggle：present=已表达，absent=未表达。 */
export const SOCIAL_REACTION_STATES = ["present", "absent"] as const;
export type SocialReactionState = (typeof SOCIAL_REACTION_STATES)[number];

export const SOCIAL_VISIBILITIES = ["private", "restricted", "public"] as const;
export type SocialVisibility = (typeof SOCIAL_VISIBILITIES)[number];

export const SOCIAL_REACT_PLAN_STATES = [
  "prepared",
  "approved",
  "succeeded",
  "failed",
  "unknown",
  "cancelled",
  "expired",
] as const;
export type SocialReactPlanState = (typeof SOCIAL_REACT_PLAN_STATES)[number];

export const SOCIAL_REACT_DISPATCH_STATES = [
  "dispatching",
  "succeeded",
  "failed",
  "unknown",
] as const;
export type SocialReactDispatchState =
  (typeof SOCIAL_REACT_DISPATCH_STATES)[number];

/** 目标对象快照：对象 id 与版本必须同时绑定，任一漂移都使批准失效。 */
export interface SocialTarget {
  readonly object_kind: "post";
  readonly object_id: string;
  readonly object_version: string;
}

/** 明确的目标状态；不支持未指定状态的 toggle。 */
export interface SocialReactPayload {
  readonly kind: "social.react";
  readonly reaction: SocialReaction;
  readonly desired_state: SocialReactionState;
}

export interface SocialReactApproval {
  readonly approved_by: "local_user";
  readonly approved_at: string;
  /**
   * E1-d-27：签发批准的 actor 与 surface。派发只接受同一 actor。
   * 旧行可能缺少该字段；缺少提升字段的批准不能授权派发。
   */
  readonly approver?: ApprovalApprover | undefined;
  /** E1-d-27：批准绑定的账户主体；必须与计划主体一致。 */
  readonly account_subject_ref?: ObjectRef | undefined;
  /** E1-d-27：批准绑定的账户同意版本；必须与计划同意版本一致。 */
  readonly consent_version?: number | undefined;
  /**
   * E1-d-29：批准签发时的 host 外部写安全策略版本。
   * 旧行缺少时不能授权派发；策略升级后旧批准需重新批准。
   */
  readonly policy_version?: number | undefined;
  /**
   * E1-d-28：批准签发时由 host 生成的一次性 nonce 引用。
   * 旧行或旧批准缺少时不能授权派发；重新批准会签发新的 nonce。
   * nonce 明文只存在于私有对象中，不进入日志、通知或投影输出。
   */
  readonly nonce_ref?: ObjectRef | undefined;
  /** 批准时的计划 revision；派发前必须与当前计划一致。 */
  readonly plan_revision: number;
  readonly payload_digest: string;
  /**
   * E1-d-27：批准自身期限，取计划期限与签发 TTL 的较小值；
   * `now >= expires_at` 即过期。旧行缺少时不能授权派发。
   */
  readonly expires_at?: string | undefined;
  /** 派发意图写入时标记；已消费的批准不能再次授权派发。 */
  readonly consumed_at?: string | undefined;
}

/**
 * 本地互动计划。
 *
 * 这是 L0 合成计划，不是真实平台的远端操作；`payload_digest` 由目标、公开范围、
 * 反应与目标状态共同计算，任何字段漂移都会使批准失效。
 */
export interface SocialReactPlan {
  readonly plan_id: PlanId;
  readonly revision: number;
  /** 低敏引用：通知与工作台只使用它，不暴露目标对象 id。 */
  readonly safe_ref: ActionRefId;
  /** 与连接器调用共用；本地计划 id 不创造远端 exactly-once。 */
  readonly operation_id: string;
  readonly account_id: string;
  readonly account_subject_ref: ObjectRef;
  readonly platform: SocialPlatform;
  readonly target: SocialTarget;
  readonly visibility: SocialVisibility;
  readonly payload: SocialReactPayload;
  readonly payload_digest: string;
  readonly canonicalization_version: typeof SOCIAL_REACT_CANONICALIZATION_VERSION;
  readonly consent_version: number;
  readonly state: SocialReactPlanState;
  readonly approval?: SocialReactApproval | undefined;
  readonly expires_at: string;
  readonly created_at: string;
  readonly updated_at: string;
}

/** 派发记录与回执：只允许核对目标状态，不提供自动重发入口。 */
export interface SocialReactDispatch {
  readonly dispatch_id: IntentId;
  readonly revision: number;
  readonly plan_id: PlanId;
  readonly plan_revision: number;
  readonly operation_id: string;
  readonly account_id: string;
  readonly payload_digest: string;
  readonly target: SocialTarget;
  readonly payload: SocialReactPayload;
  readonly state: SocialReactDispatchState;
  readonly execution_code: string;
  readonly verification: ActionVerificationState;
  readonly remote_object_version?: string | undefined;
  readonly observed_state?: SocialReactionState | undefined;
  readonly created_at: string;
  readonly updated_at: string;
}

/** 低敏状态：用于工作台/演示，不含对象 id、反应目标或正文。 */
export interface SocialReactSafeStatus {
  readonly plan_id: PlanId;
  readonly revision: number;
  readonly action_type: "social.react";
  readonly state: SocialReactPlanState;
  readonly verification: ActionVerificationState;
  readonly notification: ActionNotificationState;
  readonly dispatch_id?: IntentId | undefined;
  readonly delivery_id?: string | undefined;
  readonly needs_attention: boolean;
  readonly updated_at: string;
}
