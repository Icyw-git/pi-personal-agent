/**
 * E1-d-28：内嵌批准的一次性 nonce 签发与核验。
 *
 * host 在批准事务内生成 nonce 并写入 private `approval_nonce` 对象，批准记录
 * 只保存对象引用。派发前要求引用存在且对象仍可读；缺少 nonce 的旧批准与
 * 对象已不可用的批准都以 `stale_approval` 失败关闭，并要求重新批准。
 *
 * nonce 不单独记账：它的单次性由批准的一次性消费（`consumed_at`）与派发
 * 意图唯一键共同保证。重新批准会签发新的 nonce；旧 nonce 不再被任何批准引用。
 * nonce 明文只留在私有对象中，不写日志、通知或投影输出。
 */

import type { ObjectRef } from "../contracts/common.js";
import { AppError } from "../contracts/errors.js";
import {
  assertEmbeddedApprovalNonce,
  type EmbeddedApprovalNonceFields,
} from "../domain/embeddedApprovalBinding.js";
import type { DomainTransaction } from "../ports/domainStore.js";
import { insertPrivateObject, type ApplicationDeps } from "./support.js";

/** 在批准写入的同一事务内签发 nonce 对象。 */
export function issueEmbeddedApprovalNonce(
  deps: ApplicationDeps,
  tx: DomainTransaction,
  now: string,
): ObjectRef {
  return insertPrivateObject(
    deps,
    tx,
    "approval_nonce",
    deps.ids.next("nonce"),
    now,
  );
}

/**
 * 派发前核验批准 nonce 引用与对象存在性。不消费 nonce、不写状态；
 * 对象缺失、版本不符或内容为空都返回 `stale_approval`。
 */
export function assertIssuedEmbeddedApprovalNonce(
  tx: DomainTransaction,
  approval: EmbeddedApprovalNonceFields,
): ObjectRef {
  const ref = assertEmbeddedApprovalNonce(approval);
  let content: string;
  try {
    content = tx.getObject(ref).content;
  } catch {
    throw new AppError("stale_approval", "批准 nonce 已不可用，请重新批准");
  }
  if (content.length === 0) {
    throw new AppError("stale_approval", "批准 nonce 引用无效，请重新批准");
  }
  return ref;
}

/**
 * 只读投影使用：nonce 引用存在、批准未消费且对象仍可用时为 true。
 * 不抛错、不补齐字段，也不读取 nonce 明文。
 */
export function isEmbeddedApprovalNonceAvailable(
  tx: DomainTransaction,
  approval: EmbeddedApprovalNonceFields & {
    readonly consumed_at?: string | undefined;
  },
): boolean {
  if (approval.nonce_ref === undefined || approval.consumed_at !== undefined) {
    return false;
  }
  try {
    assertIssuedEmbeddedApprovalNonce(tx, approval);
    return true;
  } catch {
    return false;
  }
}
