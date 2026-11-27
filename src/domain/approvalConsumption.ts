/**
 * E1-d-26：批准一次性消费的共享纯规则。
 *
 * 三类动作的批准载体不同：邮件有独立的 `ActionApproval` 记录与
 * `issued/consumed/invalidated/expired` 状态机；社交与课程把 `local_user`
 * 批准内嵌在计划里，用可选的 `consumed_at` 标记已使用。这里只提供两组
 * 纯函数共享“每份批准最多使用一次”的规则：
 *
 * - 内嵌批准：`assertApprovalNotConsumed` / `consumeApprovalOnce`；
 * - 邮件批准：`consumeIssuedApproval`（只有 `issued` 可消费）。
 *
 * 函数只比较和复制传入值，不读取存储、不写状态、不消费 nonce、不派发，
 * 也不改变各动作族已有的错误码优先级与事务顺序。
 */

import type { ActionApproval } from "../contracts/action.js";
import { AppError } from "../contracts/errors.js";

/** 只需消费标记的批准子集；与计划内嵌批准结构兼容。 */
export interface ConsumableApproval {
  readonly consumed_at?: string | undefined;
}

/** 已消费的批准不能再次授权任何外部写。 */
export function isApprovalConsumed(approval: ConsumableApproval): boolean {
  return approval.consumed_at !== undefined;
}

export function assertApprovalNotConsumed(approval: ConsumableApproval): void {
  if (isApprovalConsumed(approval)) {
    throw new AppError("approval_consumed");
  }
}

/**
 * 返回带消费时刻的副本；已消费时抛既有 `approval_consumed`。
 * 不改动入参，也不改变计划 revision（消费不是新的计划修订）。
 */
export function consumeApprovalOnce<T extends ConsumableApproval>(
  approval: T,
  now: string,
): T & { readonly consumed_at: string } {
  assertApprovalNotConsumed(approval);
  return { ...approval, consumed_at: now };
}

/**
 * 邮件批准只有在 `issued` 时可消费；其余状态沿用既有错误码
 * `approval_consumed`（失效与过期在预检阶段已分别报告）。
 */
export function consumeIssuedApproval(
  approval: ActionApproval,
  now: string,
): ActionApproval {
  if (approval.state !== "issued") {
    throw new AppError("approval_consumed");
  }
  return { ...approval, state: "consumed", consumed_at: now };
}
