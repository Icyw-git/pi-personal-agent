/**
 * E1-d-27：社交与课程内嵌批准的提升绑定规则。
 *
 * 旧内嵌批准只有 `local_user` 标记、计划 revision 与摘要；本模块把
 * 批准人、账户主体与同意版本纳入派发前检查，并给出统一的稳定错误码。
 *
 * 兼容策略：缺少提升字段的旧批准仍可读取与投影，但不能授权新的派发；
 * 派发前返回 `stale_approval` 并要求用户重新批准。读取兼容不等于放宽
 * 写权限，也不把缺失字段从计划或账户猜测补齐。
 *
 * 纯函数：不读存储、不消费批准、不写状态、不联系连接器。课时/计划摘要、
 * 期限边界（`now >= expires_at`）与账户状态仍由各服务在事务内负责。
 *
 * E1-d-28 起，批准还必须引用 host 在签发时生成的一次性 nonce 对象；缺少
 * 引用的旧批准与 E1-d-27 之前的批准一样以 `stale_approval` 拒绝派发。
 * nonce 的对象存在性与单次性由批准消费和调用方事务保证，本模块只检查引用形状。
 *
 * E1-d-29 起，批准还要记录签发时的 host 外部写安全策略版本。缺少版本的旧
 * 批准以 `stale_approval` 拒绝；版本不等于当前策略以 `approval_invalidated`
 * 拒绝。策略版本是 host 常量，不来自计划、账户或模型。
 */

import type { ApprovalApprover } from "../contracts/action.js";
import type { ObjectRef } from "../contracts/common.js";
import { AppError } from "../contracts/errors.js";
import { objectRefsEqual } from "./approvalBinding.js";

/** 内嵌批准中可能缺失的提升字段（旧行没有这些字段）。 */
export interface EmbeddedApprovalFields {
  readonly approver?: ApprovalApprover | undefined;
  readonly account_subject_ref?: ObjectRef | undefined;
  readonly consent_version?: number | undefined;
  /** E1-d-29：签发时的 host 外部写安全策略版本；旧行缺失。 */
  readonly policy_version?: number | undefined;
}

/** 已补齐提升字段的批准；只有这种批准可以授权派发。 */
export interface RaisedEmbeddedApproval {
  readonly approver: ApprovalApprover;
  readonly account_subject_ref: ObjectRef;
  readonly consent_version: number;
}

export function hasRaisedEmbeddedApproval(
  approval: EmbeddedApprovalFields,
): approval is EmbeddedApprovalFields & RaisedEmbeddedApproval {
  return (
    approval.approver !== undefined &&
    approval.account_subject_ref !== undefined &&
    approval.consent_version !== undefined
  );
}

/**
 * 缺少批准人、账户主体或同意版本的旧批准不能授权新派发。
 * 返回已窄化的批准，调用方无需再次判断字段是否存在。
 */
export function assertRaisedEmbeddedApproval(
  approval: EmbeddedApprovalFields,
): EmbeddedApprovalFields & RaisedEmbeddedApproval {
  if (!hasRaisedEmbeddedApproval(approval)) {
    throw new AppError(
      "stale_approval",
      "批准缺少账户绑定字段，请重新批准",
    );
  }
  return approval;
}

/** 批准人必须与派发 actor 的 id、surface 与已验证状态同时一致。 */
export function assertEmbeddedApprovalApprover(
  approval: RaisedEmbeddedApproval,
  actor: { readonly actor_id: string; readonly surface: string },
): void {
  if (
    approval.approver.verified !== true ||
    approval.approver.actor_id !== actor.actor_id ||
    approval.approver.surface !== actor.surface
  ) {
    throw new AppError("actor_mismatch");
  }
}

/**
 * 批准记录的账户主体与同意版本必须与计划快照一致。
 * social 计划在准备时固定这两项，因此不一致即为旧批准。
 */
export function assertEmbeddedApprovalMatchesPlan(
  approval: RaisedEmbeddedApproval,
  plan: {
    readonly account_subject_ref: ObjectRef;
    readonly consent_version: number;
  },
): void {
  if (
    !objectRefsEqual(approval.account_subject_ref, plan.account_subject_ref) ||
    approval.consent_version !== plan.consent_version
  ) {
    throw new AppError("stale_approval", "批准与当前账户绑定不一致");
  }
}

/**
 * 课程计划不保存账户主体快照；批准记录与当前账户逐项比较。
 * 主体漂移与同意版本漂移沿用现有账户错误码，避免与载荷漂移混淆。
 */
export function assertEmbeddedApprovalMatchesAccount(
  approval: RaisedEmbeddedApproval,
  account: {
    readonly subject_ref: ObjectRef;
    readonly consent_version: number;
  },
): void {
  if (!objectRefsEqual(approval.account_subject_ref, account.subject_ref)) {
    throw new AppError("account_subject_mismatch");
  }
  if (approval.consent_version !== account.consent_version) {
    throw new AppError("consent_missing");
  }
}

/** 内嵌批准中可能缺失的策略版本（E1-d-29 之前的旧行）。 */
export interface EmbeddedApprovalPolicyFields {
  readonly policy_version?: number | undefined;
}

/** 已绑定当前策略版本的批准。 */
export interface PolicyBoundEmbeddedApproval {
  readonly policy_version: number;
}

/** 旧行缺少策略版本时不算“当前”；调用方据此决定是否允许幂等短路径。 */
export function isEmbeddedApprovalPolicyCurrent(
  approval: EmbeddedApprovalPolicyFields,
  current: number,
): approval is EmbeddedApprovalPolicyFields & PolicyBoundEmbeddedApproval {
  return (
    approval.policy_version !== undefined && approval.policy_version === current
  );
}

/**
 * 缺少策略版本的旧批准以 `stale_approval` 拒绝；版本不同说明 host 已升级
 * 外部写安全策略，以 `approval_invalidated` 要求用户重新批准。
 * 返回批准记录的策略版本，调用方无需再次判断字段存在。
 */
export function assertEmbeddedApprovalPolicyVersion(
  approval: EmbeddedApprovalPolicyFields,
  current: number,
): number {
  if (approval.policy_version === undefined) {
    throw new AppError("stale_approval", "批准缺少策略版本，请重新批准");
  }
  if (approval.policy_version !== current) {
    throw new AppError("approval_invalidated", "安全策略已更新，请重新批准");
  }
  return approval.policy_version;
}

/**
 * 批准自身期限：`now >= expires_at` 即过期。无效期限或时钟同样失败关闭。
 * 只比较传入值，不读取计划期限，也不延长期限。
 */
export function assertEmbeddedApprovalUnexpired(
  expiresAt: string,
  now: string,
): void {
  const expires = Date.parse(expiresAt);
  const nowMs = Date.parse(now);
  if (Number.isNaN(expires) || Number.isNaN(nowMs) || nowMs >= expires) {
    throw new AppError("approval_expired");
  }
}

/** 内嵌批准中可能缺失的 nonce 引用（E1-d-28 之前的旧行）。 */
export interface EmbeddedApprovalNonceFields {
  readonly nonce_ref?: ObjectRef | undefined;
}

/** 已引用 host 签发 nonce 的批准。 */
export interface NoncedEmbeddedApproval {
  readonly nonce_ref: ObjectRef;
}

export function hasEmbeddedApprovalNonce(
  approval: EmbeddedApprovalNonceFields,
): approval is EmbeddedApprovalNonceFields & NoncedEmbeddedApproval {
  return approval.nonce_ref !== undefined;
}

/**
 * 缺少 nonce 引用的旧批准不能授权派发；引用必须是 private `approval_nonce`
 * 对象。对象是否存在由调用方在事务内读取，避免纯函数依赖存储。
 */
export function assertEmbeddedApprovalNonce(
  approval: EmbeddedApprovalNonceFields,
): ObjectRef {
  if (!hasEmbeddedApprovalNonce(approval)) {
    throw new AppError("stale_approval", "批准缺少单次 nonce，请重新批准");
  }
  if (
    approval.nonce_ref.object_kind !== "approval_nonce" ||
    approval.nonce_ref.sensitivity !== "private"
  ) {
    throw new AppError("stale_approval", "批准 nonce 引用无效，请重新批准");
  }
  return approval.nonce_ref;
}
