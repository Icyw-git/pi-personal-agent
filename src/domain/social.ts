/**
 * R9 互动目标的规范化与摘要。
 *
 * 固定字段顺序，不依赖对象键顺序或区域设置；目标对象 id、对象版本、公开范围、
 * 反应与目标状态全部进入摘要。派发前用同一函数重算摘要，任何字段漂移都拒绝。
 */

import { AppError } from "../contracts/errors.js";
import type { ObjectRef } from "../contracts/common.js";
import type { ActionVerificationState } from "../contracts/action.js";
import {
  SOCIAL_REACT_CANONICALIZATION_VERSION,
  type SocialPlatform,
  type SocialReactPayload,
  type SocialReactionState,
  type SocialReactPlanState,
  type SocialTarget,
  type SocialVisibility,
} from "../contracts/social.js";
import { actionDigest } from "./action.js";
import { noticeNeedsAttention } from "./actionNotification.js";

const CONTROL_CHARACTER_PATTERN = /[\u0000-\u001f\u007f]/u;

export interface SocialCanonicalInput {
  readonly account_id: string;
  readonly account_subject_ref: ObjectRef;
  readonly platform: SocialPlatform;
  readonly target: SocialTarget;
  readonly visibility: SocialVisibility;
  readonly payload: SocialReactPayload;
}

function objectRefJson(ref: ObjectRef): Record<string, unknown> {
  return {
    object_id: ref.object_id,
    owner: ref.owner,
    object_kind: ref.object_kind,
    generation: ref.generation,
    object_revision: ref.object_revision,
    sensitivity: ref.sensitivity,
  };
}

/** 固定字段顺序的 canonical JSON。 */
export function canonicalSocialReactText(input: SocialCanonicalInput): string {
  return JSON.stringify({
    version: SOCIAL_REACT_CANONICALIZATION_VERSION,
    action_type: "social.react",
    account_id: input.account_id,
    account_subject_ref: objectRefJson(input.account_subject_ref),
    platform: input.platform,
    target: {
      object_kind: input.target.object_kind,
      object_id: input.target.object_id,
      object_version: input.target.object_version,
    },
    visibility: input.visibility,
    payload: {
      kind: "social.react",
      reaction: input.payload.reaction,
      desired_state: input.payload.desired_state,
    },
  });
}

export function socialReactDigest(input: SocialCanonicalInput): string {
  return actionDigest(canonicalSocialReactText(input));
}

/** 外部对象 id/版本只接受可打印、无控制字符的短标识。 */
export function assertSocialIdentifier(value: string, field: string): string {
  if (
    value.length === 0 ||
    value.length > 256 ||
    CONTROL_CHARACTER_PATTERN.test(value) ||
    /\s/u.test(value)
  ) {
    throw new AppError("invalid_request", `${field} 无效`);
  }
  return value;
}

const SOCIAL_PLAN_TRANSITIONS: Readonly<
  Record<SocialReactPlanState, readonly SocialReactPlanState[]>
> = {
  prepared: ["approved", "cancelled", "expired"],
  approved: ["succeeded", "failed", "unknown", "cancelled", "expired"],
  unknown: ["succeeded", "failed", "unknown"],
  succeeded: [],
  failed: [],
  cancelled: [],
  expired: [],
};

export function assertSocialPlanTransition(
  from: SocialReactPlanState,
  to: SocialReactPlanState,
): void {
  if (!SOCIAL_PLAN_TRANSITIONS[from].includes(to)) {
    throw new AppError(
      "internal_error",
      `非法互动计划状态转移：${from} -> ${to}`,
    );
  }
}

/**
 * 社交状态下的关注判断与邮件共用同一真值表，避免两条台账对同一组合
 * 给出不同结论；社交计划状态是 `ActionExecutionState` 的子集。
 */
export function socialNeedsAttention(
  state: SocialReactPlanState,
  verification: ActionVerificationState,
): boolean {
  return noticeNeedsAttention(state, verification);
}

/** 目标状态是否满足：只有观测状态等于期望状态才算 verified。 */
export function reactionStateSatisfied(
  observed: SocialReactionState,
  desired: SocialReactionState,
): boolean {
  return observed === desired;
}
