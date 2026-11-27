/**
 * AUDIT-02：课程派发写意图事务内的账户与批准复查。
 *
 * 远端作业/提交复核与本地文件重读都可能耗时；账户可能在预检等待期间被
 * 暂停、撤销、过期或改绑主体/同意版本。派发前的读事务只能证明“当时”
 * 可用，因此批准消费与意图写入必须在同一写事务里基于当前台账再确认一次。
 *
 * 只读规则：不消费批准、不写状态、不联系连接器；任何不一致都以既有稳定
 * 错误码失败关闭，由调用方事务整体回滚（不留下意图或已消费批准）。
 */

import type {
  CourseSubmissionApproval,
  CourseUploadApproval,
} from "../contracts/course.js";
import { AppError } from "../contracts/errors.js";
import { assertAccountUsable } from "../domain/action.js";
import { assertRaisedEmbeddedApproval } from "../domain/embeddedApprovalBinding.js";
import type { DomainTransaction } from "../ports/domainStore.js";
import { assertIssuedEmbeddedApprovalNonce } from "./approvalNonce.js";

export interface CourseDispatchAccountCheck {
  readonly account_id: string;
  readonly connector_id: string;
  /** 上传与提交的失败文案不同，保持既有对外措辞。 */
  readonly connector_mismatch_message: string;
  readonly approval: CourseUploadApproval | CourseSubmissionApproval;
}

/**
 * 在批准消费与意图写入的同一事务内顺序复查：
 * 账户存在 → 状态 active → 主体与同意版本匹配批准 → 连接器匹配 →
 * 批准 nonce 对象仍可用。
 *
 * 账户缺失、暂停、过期、撤销与非 active 默认状态沿用 `assertAccountUsable`
 * 的既有错误码；主体漂移为 `account_subject_mismatch`，同意版本漂移为
 * `consent_missing`；nonce 不可用为 `stale_approval`。
 */
export function assertCourseDispatchAccountCurrent(
  tx: DomainTransaction,
  check: CourseDispatchAccountCheck,
): void {
  const raised = assertRaisedEmbeddedApproval(check.approval);
  const account = assertAccountUsable(
    tx.findAccount(check.account_id),
    raised.account_subject_ref,
    raised.consent_version,
  );
  if (account.connector_id !== check.connector_id) {
    throw new AppError(
      "precondition_failed",
      check.connector_mismatch_message,
    );
  }
  assertIssuedEmbeddedApprovalNonce(tx, check.approval);
}
