/**
 * NEXT-11 消息发送的规范化、摘要与状态规则。
 *
 * 固定字段顺序，不依赖对象键顺序或区域设置；账户、平台、目标会话 id/版本、
 * 公开范围与最终正文全部进入摘要。派发前用同一函数重算摘要，任何字段漂移
 * 都拒绝。正文只存在于 private 载荷对象，本模块不写日志、不读存储。
 */

import { createHash } from "node:crypto";
import { AppError } from "../contracts/errors.js";
import type { ObjectRef } from "../contracts/common.js";
import type { ActionVerificationState } from "../contracts/action.js";
import {
  MESSAGE_SEND_CANONICALIZATION_VERSION,
  MESSAGE_REPLY_CANONICALIZATION_VERSION,
  type MessagePlatform,
  type MessagePayload,
  type MessageSendPlanState,
  type MessageTarget,
  type MessageVisibility,
} from "../contracts/message.js";
import { actionDigest } from "./action.js";
import { noticeNeedsAttention } from "./actionNotification.js";

const CONTROL_CHARACTER_PATTERN = /[\u0000-\u001f\u007f]/u;

export interface MessageCanonicalInput {
  readonly account_id: string;
  readonly account_subject_ref: ObjectRef;
  readonly platform: MessagePlatform;
  readonly target: MessageTarget;
  readonly visibility: MessageVisibility;
  readonly payload: MessagePayload;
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

/** 固定字段顺序的 canonical JSON；正文原样进入摘要，不做裁剪或转义改写。 */
export function canonicalMessageSendText(input: MessageCanonicalInput): string {
  const payload = input.payload;
  return JSON.stringify({
    version: payload.kind === "message.reply"
      ? MESSAGE_REPLY_CANONICALIZATION_VERSION
      : MESSAGE_SEND_CANONICALIZATION_VERSION,
    action_type: payload.kind,
    account_id: input.account_id,
    account_subject_ref: objectRefJson(input.account_subject_ref),
    platform: input.platform,
    target: {
      conversation_kind: input.target.conversation_kind,
      conversation_id: input.target.conversation_id,
      conversation_version: input.target.conversation_version,
    },
    visibility: input.visibility,
    payload: {
      kind: payload.kind,
      body: payload.body,
      ...(payload.kind === "message.reply"
        ? { in_reply_to_message_id: payload.in_reply_to_message_id }
        : {}),
    },
  });
}

export function messageSendDigest(input: MessageCanonicalInput): string {
  return actionDigest(canonicalMessageSendText(input));
}

/** 远端正文摘要：只覆盖正文字节，用于核对远端保存内容。 */
export function messageBodyDigest(body: string): string {
  return createHash("sha256").update(body, "utf8").digest("hex");
}

/** 会话 id/版本只接受可打印、无空白、无控制字符的短标识。 */
export function assertMessageIdentifier(value: string, field: string): string {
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

export interface ParsedMessageCanonical {
  readonly account_id: string;
  readonly account_subject_ref: ObjectRef;
  readonly platform: MessagePlatform;
  readonly target: MessageTarget;
  readonly visibility: MessageVisibility;
  readonly payload: MessagePayload;
}

function invalidCanonical(): never {
  throw new AppError("payload_digest_mismatch", "消息载荷与批准摘要不匹配");
}

function readRecord(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return invalidCanonical();
  }
  return value as Record<string, unknown>;
}

function readNonEmptyString(value: unknown): string {
  if (typeof value !== "string" || value.length === 0) {
    return invalidCanonical();
  }
  return value;
}

function readObjectRef(value: unknown): ObjectRef {
  const record = readRecord(value);
  const objectId = readNonEmptyString(record.object_id);
  const objectKind = readNonEmptyString(record.object_kind);
  const generation = record.generation;
  const revision = record.object_revision;
  const sensitivity = readNonEmptyString(record.sensitivity);
  if (
    record.owner !== "private-broker" ||
    typeof generation !== "number" ||
    !Number.isInteger(generation) ||
    generation < 1 ||
    typeof revision !== "number" ||
    !Number.isInteger(revision) ||
    revision < 1
  ) {
    return invalidCanonical();
  }
  return {
    object_id: objectId,
    owner: "private-broker",
    object_kind: objectKind as ObjectRef["object_kind"],
    generation,
    object_revision: revision,
    sensitivity: sensitivity as ObjectRef["sensitivity"],
  };
}

/** 严格解析 canonical 文本；缺字段、错类型或版本漂移都拒绝。 */
export function parseMessageCanonicalText(
  text: string,
): ParsedMessageCanonical {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return invalidCanonical();
  }
  const root = readRecord(parsed);
  const isReply = root.version === MESSAGE_REPLY_CANONICALIZATION_VERSION;
  const actionType = isReply ? "message.reply" : "message.send";
  if (
    (!isReply && root.version !== MESSAGE_SEND_CANONICALIZATION_VERSION) ||
    root.action_type !== actionType
  ) {
    return invalidCanonical();
  }
  const targetRecord = readRecord(root.target);
  if (targetRecord.conversation_kind !== "conversation") {
    return invalidCanonical();
  }
  const payloadRecord = readRecord(root.payload);
  if (payloadRecord.kind !== actionType) {
    return invalidCanonical();
  }
  return {
    account_id: readNonEmptyString(root.account_id),
    account_subject_ref: readObjectRef(root.account_subject_ref),
    platform: readNonEmptyString(root.platform) as MessagePlatform,
    target: {
      conversation_kind: "conversation",
      conversation_id: readNonEmptyString(targetRecord.conversation_id),
      conversation_version: readNonEmptyString(
        targetRecord.conversation_version,
      ),
    },
    visibility: readNonEmptyString(root.visibility) as MessageVisibility,
    payload: isReply
      ? {
          kind: "message.reply",
          body: readNonEmptyString(payloadRecord.body),
          in_reply_to_message_id: readNonEmptyString(payloadRecord.in_reply_to_message_id),
        }
      : { kind: "message.send", body: readNonEmptyString(payloadRecord.body) },
  };
}

const MESSAGE_PLAN_TRANSITIONS: Readonly<
  Record<MessageSendPlanState, readonly MessageSendPlanState[]>
> = {
  prepared: ["approved", "cancelled", "expired"],
  approved: ["succeeded", "failed", "unknown", "cancelled", "expired"],
  unknown: ["succeeded", "failed", "unknown"],
  succeeded: [],
  failed: [],
  cancelled: [],
  expired: [],
};

export function assertMessagePlanTransition(
  from: MessageSendPlanState,
  to: MessageSendPlanState,
): void {
  if (!MESSAGE_PLAN_TRANSITIONS[from].includes(to)) {
    throw new AppError(
      "internal_error",
      `非法消息计划状态转移：${from} -> ${to}`,
    );
  }
}

/** 消息计划状态是 `ActionExecutionState` 的子集，关注判断与邮件共用真值表。 */
export function messageNeedsAttention(
  state: MessageSendPlanState,
  verification: ActionVerificationState,
): boolean {
  return noticeNeedsAttention(state, verification);
}
