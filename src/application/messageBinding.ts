/**
 * NEXT-11：本地消息载荷校验。
 *
 * 预览、批准与派发必须使用同一份校验逻辑：只要载荷对象的摘要、账户、
 * 平台、目标会话快照或正文与计划记录不一致就拒绝。校验只读 private 对象，
 * 不联系连接器，也不把正文写入日志或安全状态。
 */

import { AppError } from "../contracts/errors.js";
import {
  FAKE_MESSAGE_INBOUND_CONNECTOR_ID,
  FAKE_MESSAGE_RECEIVED_EVENT,
  messageActionType,
  type MessageSendPlan,
  type MessageTarget,
} from "../contracts/message.js";
import { actionDigest } from "../domain/action.js";
import {
  parseMessageCanonicalText,
  type ParsedMessageCanonical,
} from "../domain/message.js";
import type { DomainTransaction } from "../ports/domainStore.js";

export interface VerifiedMessagePayload {
  readonly payload_text: string;
  readonly parsed: ParsedMessageCanonical;
}

function invalidMessagePayload(): never {
  throw new AppError("payload_digest_mismatch", "消息载荷与摘要不匹配");
}

function refEqual(
  left: { readonly object_id: string; readonly object_revision: number },
  right: { readonly object_id: string; readonly object_revision: number },
): boolean {
  return (
    left.object_id === right.object_id &&
    left.object_revision === right.object_revision
  );
}

export function resolveMessageReplyTarget(
  tx: DomainTransaction,
  accountId: string,
  messageId: string,
): MessageTarget {
  const receipt = tx.findObservationReceipt(
    FAKE_MESSAGE_INBOUND_CONNECTOR_ID, "account", accountId, messageId,
  );
  if (
    receipt?.source_kind !== "message" ||
    receipt.event_type !== FAKE_MESSAGE_RECEIVED_EVENT ||
    tx.findInboxItem(receipt.inbox_item_id) === undefined ||
    tx.listTombstonesFor("inbox_item", receipt.inbox_item_id).length > 0
  ) {
    throw new AppError("precondition_failed", "账户中没有可回复的入站消息");
  }
  const latest = tx.findLatestObservationReceiptForObject(
    receipt.connector_id, "account", accountId, receipt.object_id,
  );
  return {
    conversation_kind: "conversation",
    conversation_id: receipt.object_id,
    conversation_version: String((latest ?? receipt).object_revision),
  };
}

export function assertMessageReplyCurrent(
  tx: DomainTransaction,
  plan: MessageSendPlan,
  messageId: string,
): void {
  // 飞书群消息由只读服务在计划创建时重新读取并摘要绑定；后续远端
  // 消息状态由平台在回复时判定，不伪造本地入站回执。
  if (plan.platform === "feishu-im") {
    return;
  }
  const current = resolveMessageReplyTarget(tx, plan.account_id, messageId);
  if (
    current.conversation_id !== plan.target.conversation_id ||
    current.conversation_version !== plan.target.conversation_version
  ) {
    throw new AppError("payload_digest_mismatch", "回复会话已变化，请重新预览和批准");
  }
}

/** 读取并逐项校验计划指向的 canonical 载荷对象。 */
export function verifyMessagePayloadTx(
  tx: DomainTransaction,
  plan: MessageSendPlan,
): VerifiedMessagePayload {
  let payloadText: string;
  try {
    payloadText = tx.getObject(plan.payload_ref).content;
  } catch {
    return invalidMessagePayload();
  }
  if (actionDigest(payloadText) !== plan.payload_digest) {
    return invalidMessagePayload();
  }
  const parsed = parseMessageCanonicalText(payloadText);
  if (
    parsed.payload.kind !== messageActionType(plan.canonicalization_version) ||
    parsed.account_id !== plan.account_id ||
    !refEqual(parsed.account_subject_ref, plan.account_subject_ref) ||
    parsed.platform !== plan.platform ||
    parsed.visibility !== plan.visibility ||
    parsed.target.conversation_kind !== plan.target.conversation_kind ||
    parsed.target.conversation_id !== plan.target.conversation_id ||
    parsed.target.conversation_version !== plan.target.conversation_version
  ) {
    return invalidMessagePayload();
  }
  return { payload_text: payloadText, parsed };
}
