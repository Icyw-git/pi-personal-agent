/**
 * 外部写计划的规范化、摘要与状态机。
 *
 * 预览、批准和派发共享同一 canonical 文本：先规范化收件人、主题、正文与附件，
 * 再按固定字段顺序生成摘要。任何字段在批准后变化都会使摘要不匹配，从而使批准
 * 失效；这里不做“自动修复”，只拒绝。
 */

import { createHash } from "node:crypto";
import { AppError } from "../contracts/errors.js";
import type { ObjectRef } from "../contracts/common.js";
import {
  ACTION_CANONICALIZATION_VERSION,
  EMAIL_OBJECT_VERSION,
  MAX_ATTACHMENT_CONTENT_TYPE_CHARS,
  MAX_ATTACHMENT_FILE_NAME_CHARS,
  MAX_EMAIL_ATTACHMENT_BYTES,
  MAX_EMAIL_ATTACHMENT_TOTAL_BYTES,
  MAX_EMAIL_ADDRESS_CHARS,
  MAX_EMAIL_RECIPIENTS,
  MAX_EMAIL_SUBJECT_CHARS,
  MAX_THREAD_ID_CHARS,
  type AccountConnection,
  type ActionExecutionState,
  type ActionPlan,
  type ActionPrecondition,
  type ActionPreconditionKind,
  type ApprovedAttachment,
  type AttachmentContentEncoding,
  type EmailSendPayload,
  type EmailTarget,
  type EmailVisibility,
} from "../contracts/action.js";
import type { Commitment } from "../contracts/entities.js";

const ACTION_TRANSITIONS: Readonly<
  Record<ActionExecutionState, readonly ActionExecutionState[]>
> = {
  prepared: ["awaiting_approval", "cancelled", "expired"],
  awaiting_approval: ["approved", "cancelled", "expired"],
  approved: ["dispatch_intent", "cancelled", "expired"],
  dispatch_intent: ["dispatched", "succeeded", "failed", "unknown"],
  dispatched: ["succeeded", "failed", "unknown"],
  unknown: ["succeeded", "failed", "unknown"],
  succeeded: [],
  failed: [],
  cancelled: [],
  expired: [],
};

const TERMINAL_ACTION_STATES = new Set<ActionExecutionState>([
  "succeeded",
  "failed",
  "cancelled",
  "expired",
]);

const HEADER_SAFE_PATTERN = /^[\u0021-\u007e]+$/u;
const CONTROL_CHARACTER_PATTERN = /[\u0000-\u001f\u007f]/u;
const CONTENT_TYPE_PATTERN = /^[a-z0-9][a-z0-9.+-]*\/[a-z0-9][a-z0-9.+-]*$/u;

/** 摘要绑定规范化版本；版本升级后旧批准自然失效。 */
export function actionDigest(canonicalText: string): string {
  return createHash("sha256").update(canonicalText, "utf8").digest("hex");
}

export function contentDigest(content: string): string {
  return createHash("sha256").update(content, "utf8").digest("hex");
}

export function attachmentContentDigest(content: string, encoding: AttachmentContentEncoding = "utf8"): string {
  return createHash("sha256")
    .update(decodeAttachmentContent(content, encoding))
    .digest("hex");
}

export function decodeAttachmentContent(
  content: string,
  encoding: AttachmentContentEncoding = "utf8",
): Buffer {
  if (encoding === "utf8") return Buffer.from(content, "utf8");
  if (
    content.length === 0 ||
    content.length % 4 !== 0 ||
    !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u.test(content)
  ) {
    throw new AppError("invalid_request", "附件内容编码无效");
  }
  return Buffer.from(content, "base64");
}

/**
 * 邮箱地址规范化（email.send.v1 固定规则）：
 * 去掉首尾空白、统一小写、要求单一 @ 与合法域名，拒绝控制字符。
 *
 * 大小写折叠对本地部分不是 RFC 完美语义，但本版本以显式版本号固定该行为，
 * 保证同一输入永远得到同一摘要。
 */
export function normalizeEmailAddress(raw: string): string {
  if (typeof raw !== "string") {
    throw new AppError("invalid_request", "邮箱地址无效");
  }
  const trimmed = raw.trim();
  if (
    trimmed.length < 3 ||
    trimmed.length > MAX_EMAIL_ADDRESS_CHARS ||
    CONTROL_CHARACTER_PATTERN.test(trimmed) ||
    /\s/u.test(trimmed)
  ) {
    throw new AppError("invalid_request", "邮箱地址无效");
  }
  const at = trimmed.indexOf("@");
  if (at <= 0 || at !== trimmed.lastIndexOf("@")) {
    throw new AppError("invalid_request", "邮箱地址无效");
  }
  const local = trimmed.slice(0, at);
  const domain = trimmed.slice(at + 1).toLowerCase();
  if (
    local.length === 0 ||
    local.startsWith(".") ||
    local.endsWith(".") ||
    local.includes("..") ||
    domain.length < 3 ||
    !domain.includes(".") ||
    domain.startsWith(".") ||
    domain.endsWith(".") ||
    domain.includes("..")
  ) {
    throw new AppError("invalid_request", "邮箱地址无效");
  }
  return `${local.toLowerCase()}@${domain}`;
}

function normalizeRecipients(
  field: "to" | "cc" | "bcc",
  values: readonly string[],
): readonly string[] {
  if (values.length > MAX_EMAIL_RECIPIENTS) {
    throw new AppError("invalid_request", `${field} 收件人过多`);
  }
  const seen = new Set<string>();
  const normalized: string[] = [];
  for (const value of values) {
    const address = normalizeEmailAddress(value);
    if (seen.has(address)) {
      throw new AppError("invalid_request", `${field} 收件人重复`);
    }
    seen.add(address);
    normalized.push(address);
  }
  return normalized;
}

function assertHeaderSafe(value: string, field: string): string {
  if (
    value.length > MAX_THREAD_ID_CHARS ||
    !HEADER_SAFE_PATTERN.test(value)
  ) {
    throw new AppError("invalid_request", `${field} 无效`);
  }
  return value;
}

export interface EmailPayloadInput {
  readonly to: readonly string[];
  readonly cc?: readonly string[] | undefined;
  readonly bcc?: readonly string[] | undefined;
  readonly subject: string;
  readonly body: string;
}

/**
 * 规范化邮件载荷：至少一个收件人、跨字段不得重复、主题不得含换行，
 * 正文保持原样（不做自动裁剪或脱敏猜测）。
 */
export function normalizeEmailPayload(input: EmailPayloadInput): EmailSendPayload {
  const to = normalizeRecipients("to", input.to);
  const cc = normalizeRecipients("cc", input.cc ?? []);
  const bcc = normalizeRecipients("bcc", input.bcc ?? []);

  const all = new Set<string>();
  for (const address of [...to, ...cc, ...bcc]) {
    if (all.has(address)) {
      throw new AppError("invalid_request", "收件人不能跨字段重复");
    }
    all.add(address);
  }
  if (all.size === 0) {
    throw new AppError("invalid_request", "至少需要一个收件人");
  }

  const subject = input.subject;
  if (
    subject.length === 0 ||
    subject.length > MAX_EMAIL_SUBJECT_CHARS ||
    /[\r\n\u0000]/u.test(subject)
  ) {
    throw new AppError("invalid_request", "邮件主题无效");
  }
  if (input.body.length === 0) {
    throw new AppError("invalid_request", "邮件正文不能为空");
  }

  return {
    kind: "email.send",
    to,
    cc,
    bcc,
    subject,
    body: input.body,
  };
}

export function normalizeEmailTarget(input: {
  readonly thread_id?: string | undefined;
  readonly in_reply_to?: string | undefined;
}): EmailTarget {
  const target: EmailTarget = {
    kind: "email",
    ...(input.thread_id === undefined
      ? {}
      : { thread_id: assertHeaderSafe(input.thread_id, "thread_id") }),
    ...(input.in_reply_to === undefined
      ? {}
      : { in_reply_to: assertHeaderSafe(input.in_reply_to, "in_reply_to") }),
  };
  return target;
}

export interface AttachmentInput {
  readonly file_name: string;
  readonly content_type: string;
  readonly content: string;
  readonly content_encoding?: AttachmentContentEncoding | undefined;
}

export interface NormalizedAttachment {
  readonly file_name: string;
  readonly content_type: string;
  readonly content: string;
  readonly content_encoding: AttachmentContentEncoding;
  readonly byte_length: number;
  readonly content_digest: string;
}

export function normalizeAttachment(input: AttachmentInput): NormalizedAttachment {
  const fileName = input.file_name;
  if (
    fileName.length === 0 ||
    fileName.length > MAX_ATTACHMENT_FILE_NAME_CHARS ||
    CONTROL_CHARACTER_PATTERN.test(fileName) ||
    fileName.includes("/") ||
    fileName.includes("\\") ||
    fileName === "." ||
    fileName === ".."
  ) {
    throw new AppError("invalid_request", "附件文件名无效");
  }
  const contentType = input.content_type.trim().toLowerCase();
  if (
    contentType.length === 0 ||
    contentType.length > MAX_ATTACHMENT_CONTENT_TYPE_CHARS ||
    !CONTENT_TYPE_PATTERN.test(contentType)
  ) {
    throw new AppError("invalid_request", "附件类型无效");
  }
  if (input.content.length === 0) {
    throw new AppError("invalid_request", "附件内容不能为空");
  }
  const contentEncoding = input.content_encoding ?? "utf8";
  const bytes = decodeAttachmentContent(input.content, contentEncoding);
  if (bytes.length === 0) {
    throw new AppError("invalid_request", "附件内容不能为空");
  }
  if (bytes.length > MAX_EMAIL_ATTACHMENT_BYTES) {
    throw new AppError("payload_too_large", "单个附件超过允许大小");
  }
  return {
    file_name: fileName,
    content_type: contentType,
    content: input.content,
    content_encoding: contentEncoding,
    byte_length: bytes.length,
    content_digest: createHash("sha256").update(bytes).digest("hex"),
  };
}

export function normalizeEmailAttachments(
  inputs: readonly AttachmentInput[],
): readonly NormalizedAttachment[] {
  let totalBytes = 0;
  const attachments = inputs.map((input) => {
    const attachment = normalizeAttachment(input);
    totalBytes += attachment.byte_length;
    if (totalBytes > MAX_EMAIL_ATTACHMENT_TOTAL_BYTES) {
      throw new AppError("payload_too_large", "附件总量超过允许大小");
    }
    return attachment;
  });
  return attachments;
}

function compareAttachments(left: ApprovedAttachment, right: ApprovedAttachment): number {
  if (left.file_name !== right.file_name) {
    return left.file_name < right.file_name ? -1 : 1;
  }
  if (left.content_digest !== right.content_digest) {
    return left.content_digest < right.content_digest ? -1 : 1;
  }
  if (left.attachment_id !== right.attachment_id) {
    return left.attachment_id < right.attachment_id ? -1 : 1;
  }
  return 0;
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

export interface CanonicalActionInput {
  readonly account_id: string;
  readonly account_subject_ref: ObjectRef;
  readonly target: EmailTarget;
  readonly visibility: EmailVisibility;
  readonly payload: EmailSendPayload;
  readonly attachments: readonly ApprovedAttachment[];
}

/**
 * 固定字段顺序的 canonical JSON。附件按文件名、内容摘要和 id 稳定排序，
 * 不使用 localeCompare，避免不同机器的区域设置改变摘要。
 */
export function canonicalActionText(input: CanonicalActionInput): string {
  const attachments = [...input.attachments].sort(compareAttachments);
  return JSON.stringify({
    version: ACTION_CANONICALIZATION_VERSION,
    action_type: "email.send",
    account_id: input.account_id,
    account_subject_ref: objectRefJson(input.account_subject_ref),
    target: {
      kind: "email",
      thread_id: input.target.thread_id ?? null,
      in_reply_to: input.target.in_reply_to ?? null,
    },
    visibility: input.visibility,
    payload: {
      kind: "email.send",
      to: input.payload.to,
      cc: input.payload.cc,
      bcc: input.payload.bcc,
      subject: input.payload.subject,
      body: input.payload.body,
    },
    attachments: attachments.map((attachment) => ({
      attachment_id: attachment.attachment_id,
      file_name: attachment.file_name,
      content_type: attachment.content_type,
      byte_length: attachment.byte_length,
      content_digest: attachment.content_digest,
    })),
  });
}

export interface ParsedCanonicalAction {
  readonly account_id: string;
  readonly account_subject_ref: ObjectRef;
  readonly target: EmailTarget;
  readonly visibility: EmailVisibility;
  readonly payload: EmailSendPayload;
  readonly attachments: readonly {
    readonly attachment_id: string;
    readonly file_name: string;
    readonly content_type: string;
    readonly byte_length: number;
    readonly content_digest: string;
  }[];
}

function invalidCanonical(): never {
  throw new AppError("payload_digest_mismatch", "行动载荷与批准摘要不匹配");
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

function readStringArray(value: unknown): readonly string[] {
  if (!Array.isArray(value)) {
    return invalidCanonical();
  }
  return value.map((entry) => readNonEmptyString(entry));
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

/** 严格解析 canonical 文本；任何缺字段、错类型或版本漂移都拒绝。 */
export function parseCanonicalActionText(text: string): ParsedCanonicalAction {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return invalidCanonical();
  }
  const root = readRecord(parsed);
  if (
    root.version !== ACTION_CANONICALIZATION_VERSION ||
    root.action_type !== "email.send"
  ) {
    return invalidCanonical();
  }
  const targetRecord = readRecord(root.target);
  if (targetRecord.kind !== "email") {
    return invalidCanonical();
  }
  const threadId = targetRecord.thread_id;
  const inReplyTo = targetRecord.in_reply_to;
  if (
    (threadId !== null && typeof threadId !== "string") ||
    (inReplyTo !== null && typeof inReplyTo !== "string")
  ) {
    return invalidCanonical();
  }
  const payloadRecord = readRecord(root.payload);
  if (payloadRecord.kind !== "email.send") {
    return invalidCanonical();
  }
  const subject = readNonEmptyString(payloadRecord.subject);
  const body = readNonEmptyString(payloadRecord.body);
  const visibility = readNonEmptyString(root.visibility);
  if (visibility !== "private" && visibility !== "restricted" && visibility !== "public") {
    return invalidCanonical();
  }
  if (!Array.isArray(root.attachments)) {
    return invalidCanonical();
  }
  const attachments = root.attachments.map((entry) => {
    const record = readRecord(entry);
    const byteLength = record.byte_length;
    if (
      typeof byteLength !== "number" ||
      !Number.isInteger(byteLength) ||
      byteLength < 1
    ) {
      return invalidCanonical();
    }
    return {
      attachment_id: readNonEmptyString(record.attachment_id),
      file_name: readNonEmptyString(record.file_name),
      content_type: readNonEmptyString(record.content_type),
      byte_length: byteLength,
      content_digest: readNonEmptyString(record.content_digest),
    };
  });

  return {
    account_id: readNonEmptyString(root.account_id),
    account_subject_ref: readObjectRef(root.account_subject_ref),
    target: {
      kind: "email",
      ...(typeof threadId === "string" ? { thread_id: threadId } : {}),
      ...(typeof inReplyTo === "string" ? { in_reply_to: inReplyTo } : {}),
    },
    visibility,
    payload: {
      kind: "email.send",
      to: readStringArray(payloadRecord.to),
      cc: readStringArray(payloadRecord.cc),
      bcc: readStringArray(payloadRecord.bcc),
      subject,
      body,
    },
    attachments,
  };
}

export function assertActionTransition(
  from: ActionExecutionState,
  to: ActionExecutionState,
): void {
  if (!ACTION_TRANSITIONS[from].includes(to)) {
    throw new AppError("precondition_failed", `行动不能从 ${from} 变为 ${to}`);
  }
}

export function isTerminalActionState(state: ActionExecutionState): boolean {
  return TERMINAL_ACTION_STATES.has(state);
}

export function assertPlanUsableNow(plan: ActionPlan, now: string): void {
  if (Date.parse(now) >= Date.parse(plan.expires_at)) {
    throw new AppError("action_expired");
  }
  if (Date.parse(now) < Date.parse(plan.not_before)) {
    throw new AppError("precondition_failed", "尚未到允许执行的时间");
  }
}

/**
 * 账户主体检：缺失、暂停、过期、撤销、主体漂移或同意版本变化都拒绝执行。
 * 调用方必须把 expectedSubjectRef 与账户当前 subject_ref 的 id 和 revision 一起比对。
 */
export function assertAccountUsable(
  account: AccountConnection | undefined,
  expectedSubjectRef: ObjectRef,
  expectedConsentVersion: number,
): AccountConnection {
  if (account === undefined) {
    throw new AppError("precondition_failed", "账户连接不存在");
  }
  switch (account.state) {
    case "paused":
      throw new AppError("account_paused");
    case "expired":
      throw new AppError("account_expired");
    case "revoked":
      throw new AppError("account_revoked");
    case "active":
      break;
    default:
      throw new AppError("precondition_failed", "账户尚未完成连接");
  }
  if (
    account.subject_ref.object_id !== expectedSubjectRef.object_id ||
    account.subject_ref.object_revision !== expectedSubjectRef.object_revision
  ) {
    throw new AppError("account_subject_mismatch");
  }
  if (account.consent_version !== expectedConsentVersion) {
    throw new AppError("consent_missing");
  }
  return account;
}

export function assertCommitmentBinding(
  commitment: Commitment | undefined,
  commitmentId: string,
  expectedRevision: number,
): Commitment {
  if (commitment === undefined) {
    throw new AppError("precondition_failed", "关联事务不存在");
  }
  if (commitment.revision !== expectedRevision) {
    throw new AppError("precondition_failed", "关联事务已变化，请重新预览");
  }
  if (
    commitment.state !== "confirmed" &&
    commitment.state !== "active" &&
    commitment.state !== "waiting"
  ) {
    throw new AppError("precondition_failed", "关联事务当前不可生成外部写");
  }
  if (commitment.commitment_id !== commitmentId) {
    throw new AppError("precondition_failed", "关联事务不匹配");
  }
  return commitment;
}

export function buildPreconditions(
  account: AccountConnection,
  commitment?: Commitment | undefined,
): readonly ActionPrecondition[] {
  const preconditions: ActionPrecondition[] = [
    { kind: "account_active", value: account.state },
    {
      kind: "subject_matches",
      value: `${account.subject_ref.object_id}:${account.subject_ref.object_revision}`,
    },
    { kind: "consent_version", value: String(account.consent_version) },
  ];
  if (commitment !== undefined) {
    preconditions.push({
      kind: "commitment_unchanged",
      value: `${commitment.commitment_id}:${commitment.revision}`,
    });
  }
  return preconditions;
}

function preconditionValue(
  preconditions: readonly ActionPrecondition[],
  kind: ActionPreconditionKind,
): string | undefined {
  return preconditions.find((entry) => entry.kind === kind)?.value;
}

/**
 * 在派发前逐项重查计划记录的前提。前提列表本身也来自批准时的快照，
 * 因此这里同时拒绝“前提列表被改写”的情况。
 */
export function assertPreconditions(
  plan: ActionPlan,
  account: AccountConnection,
  commitment: Commitment | undefined,
): void {
  const expected = buildPreconditions(account, commitment);
  if (expected.length !== plan.preconditions.length) {
    throw new AppError("precondition_failed", "行动前提已变化");
  }
  for (const entry of expected) {
    if (preconditionValue(plan.preconditions, entry.kind) !== entry.value) {
      throw new AppError("precondition_failed", "行动前提已变化");
    }
  }
}

export const DEFAULT_ACTION_OBJECT_VERSION = EMAIL_OBJECT_VERSION;
