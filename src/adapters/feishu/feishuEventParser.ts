/**
 * 飞书 v2 回调纯解析器（M1-c）。
 *
 * 只做本地信封校验与解密：字节上限、JSON、验证 token、应用/租户、
 * 发送者/会话白名单、卡片值结构。不建立网络、不读取证书、不调用飞书接口，
 * 也不会把消息正文放进解析结果。缺少解密密钥时加密回调直接拒绝。
 */

import { createDecipheriv, createHash, timingSafeEqual } from "node:crypto";
import { AppError } from "../../contracts/errors.js";
import {
  FEISHU_TARGET_KINDS,
  type FeishuTarget,
  type FeishuTargetKind,
} from "../../contracts/feishu.js";
import {
  MAX_FEISHU_CALLBACK_BYTES,
  type FeishuChannelConfig,
  type FeishuEventDecision,
  type FeishuParsedCallback,
} from "../../contracts/feishuEvent.js";

const MESSAGE_EVENT_TYPE = "im.message.receive_v1";
const CARD_ACTION_EVENT_TYPE = "card.action.trigger";
const MAX_EVENT_TYPE_LENGTH = 128;
const MAX_CHALLENGE_LENGTH = 512;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isExternalId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length >= 1 &&
    value.length <= 256 &&
    !/[\u0000-\u001f\u007f]/u.test(value)
  );
}

function isTargetKind(value: unknown): value is FeishuTargetKind {
  return (
    typeof value === "string" &&
    (FEISHU_TARGET_KINDS as readonly string[]).includes(value)
  );
}

function sameSecret(actual: string, expected: string): boolean {
  const actualBytes = Buffer.from(actual, "utf8");
  const expectedBytes = Buffer.from(expected, "utf8");
  return (
    actualBytes.length === expectedBytes.length &&
    timingSafeEqual(actualBytes, expectedBytes)
  );
}

function invalid(message: string): AppError {
  return new AppError("invalid_request", message);
}

/** 宿主启动时校验配置；空白名单表示不收任何事件，而不是放行。 */
export function assertFeishuChannelConfig(config: FeishuChannelConfig): void {
  for (const value of [
    config.app_id,
    config.tenant_key,
    config.verification_token,
  ]) {
    if (!isExternalId(value)) {
      throw invalid("飞书通道配置无效");
    }
  }
  if (config.encrypt_key !== undefined && !isExternalId(config.encrypt_key)) {
    throw invalid("飞书通道配置无效");
  }
  if (config.allowed_chat_ids.length === 0) {
    throw invalid("飞书通道未配置允许会话");
  }
  if (config.allowed_sender_open_ids.length === 0) {
    throw invalid("飞书通道未配置允许发送者");
  }
  for (const value of [
    ...config.allowed_chat_ids,
    ...config.allowed_sender_open_ids,
  ]) {
    if (!isExternalId(value)) {
      throw invalid("飞书通道配置无效");
    }
  }
}

export function decryptFeishuEnvelope(encrypt: string, encryptKey: string): string {
  const key = createHash("sha256").update(encryptKey, "utf8").digest();
  if (!/^[A-Za-z0-9+/]+={0,2}$/u.test(encrypt) || encrypt.length % 4 !== 0) {
    throw invalid("飞书回调解密失败");
  }
  const ciphertext = Buffer.from(encrypt, "base64");
  if (ciphertext.length <= 16 || ciphertext.length % 16 !== 0) {
    throw invalid("飞书回调解密失败");
  }
  try {
    const decipher = createDecipheriv(
      "aes-256-cbc",
      key,
      ciphertext.subarray(0, 16),
    );
    const plain = Buffer.concat([
      decipher.update(ciphertext.subarray(16)),
      decipher.final(),
    ]);
    if (plain.byteLength > MAX_FEISHU_CALLBACK_BYTES) {
      throw new AppError("payload_too_large");
    }
    return plain.toString("utf8");
  } catch (error) {
    if (error instanceof AppError) {
      throw error;
    }
    throw invalid("飞书回调解密失败");
  }
}

export class FeishuEventParser {
  private readonly config: FeishuChannelConfig;

  constructor(config: FeishuChannelConfig) {
    assertFeishuChannelConfig(config);
    this.config = config;
  }

  parse(raw: unknown): FeishuParsedCallback {
    const document = this.decode(raw);

    // 订阅地址配置是 v1 形状：{ type: "url_verification", token, challenge }。
    if (document.type === "url_verification") {
      return this.readUrlVerification(document);
    }

    if (document.schema !== "2.0") {
      throw invalid("飞书回调格式无效");
    }
    const header = document.header;
    if (!isRecord(header)) {
      throw invalid("飞书回调格式无效");
    }
    const eventId = header.event_id;
    const eventType = header.event_type;
    if (!isExternalId(eventId) || typeof eventType !== "string") {
      throw invalid("飞书回调格式无效");
    }
    if (eventType.length < 1 || eventType.length > MAX_EVENT_TYPE_LENGTH) {
      throw invalid("飞书回调格式无效");
    }
    const token = header.token;
    if (typeof token !== "string" || !sameSecret(token, this.config.verification_token)) {
      throw new AppError("forbidden", "飞书回调校验失败");
    }
    if (
      header.app_id !== this.config.app_id ||
      header.tenant_key !== this.config.tenant_key
    ) {
      throw new AppError("forbidden", "飞书回调校验失败");
    }
    const event = document.event;
    if (!isRecord(event)) {
      throw invalid("飞书回调格式无效");
    }

    switch (eventType) {
      case MESSAGE_EVENT_TYPE:
        return this.parseMessage(eventId, eventType, event);
      case CARD_ACTION_EVENT_TYPE:
        return this.parseCardAction(eventId, eventType, event);
      default:
        return { kind: "ignored", event_id: eventId, event_type: eventType, reason: "unsupported_event" };
    }
  }

  /** 地址校验可无签名头，但启用加密时必须从加密信封验证 token。 */
  parseEncryptedUrlVerification(raw: string): string | undefined {
    const document = this.decodeEncrypted(raw);
    return document?.type === "url_verification" ? this.readUrlVerification(document).challenge : undefined;
  }

  /** 只在原始请求签名通过后读取新版卡片信封的创建时间。 */
  parseEncryptedCardCreatedAtMs(raw: string): number | undefined {
    const document = this.decodeEncrypted(raw);
    const header = document?.header;
    if (document?.schema !== "2.0" || !isRecord(header) || header.event_type !== CARD_ACTION_EVENT_TYPE) {
      return undefined;
    }
    const createdAt = header.create_time;
    if (typeof createdAt !== "string" || !/^(?:[0-9]{13}|[0-9]{16})$/u.test(createdAt)) return undefined;
    const value = Number(createdAt);
    if (!Number.isSafeInteger(value)) return undefined;
    return createdAt.length === 16 ? Math.floor(value / 1000) : value;
  }

  private decodeEncrypted(raw: string): Record<string, unknown> | undefined {
    const envelope = this.parseJson(raw);
    const key = this.config.encrypt_key;
    if (key === undefined || typeof envelope.encrypt !== "string") return undefined;
    return this.parseJson(decryptFeishuEnvelope(envelope.encrypt, key));
  }

  private readUrlVerification(
    document: Record<string, unknown>,
  ): Extract<FeishuParsedCallback, { kind: "url_verification" }> {
    const { token, challenge } = document;
    if (typeof token !== "string" || !sameSecret(token, this.config.verification_token)) {
      throw new AppError("forbidden", "飞书回调校验失败");
    }
    if (typeof challenge !== "string" || challenge.length === 0 || challenge.length > MAX_CHALLENGE_LENGTH) {
      throw invalid("飞书回调格式无效");
    }
    return { kind: "url_verification", challenge };
  }

  /** 仅供使用应用凭据连接飞书的 SDK 宿主调用。SDK 将 v2 header 和 event 展平。 */
  parseSocketMessage(data: unknown): FeishuParsedCallback {
    if (!isRecord(data) || !isExternalId(data.event_id) || data.event_type !== MESSAGE_EVENT_TYPE) {
      throw invalid("飞书长连接消息格式无效");
    }
    if (data.app_id !== this.config.app_id || data.tenant_key !== this.config.tenant_key) {
      throw new AppError("forbidden", "飞书长连接消息范围不匹配");
    }
    if (!isRecord(data.sender) || data.sender.tenant_key !== this.config.tenant_key ||
        !isRecord(data.message) || data.message.chat_type !== "p2p") {
      return {
        kind: "ignored", event_id: data.event_id, event_type: MESSAGE_EVENT_TYPE, reason: "scope_mismatch",
      };
    }
    return this.parseMessage(data.event_id, MESSAGE_EVENT_TYPE, data);
  }

  private decode(raw: unknown): Record<string, unknown> {
    let text: string;
    if (typeof raw === "string") {
      if (Buffer.byteLength(raw, "utf8") > MAX_FEISHU_CALLBACK_BYTES) {
        throw new AppError("payload_too_large");
      }
      text = raw;
    } else if (raw instanceof Uint8Array) {
      if (raw.byteLength > MAX_FEISHU_CALLBACK_BYTES) {
        throw new AppError("payload_too_large");
      }
      text = Buffer.from(raw).toString("utf8");
    } else {
      throw invalid("飞书回调格式无效");
    }

    let document = this.parseJson(text);
    if (Object.prototype.hasOwnProperty.call(document, "encrypt")) {
      const encrypt = document.encrypt;
      if (typeof encrypt !== "string" || encrypt.length === 0) {
        throw invalid("飞书回调解密失败");
      }
      if (this.config.encrypt_key === undefined) {
        throw new AppError("forbidden", "飞书通道未配置解密密钥");
      }
      document = this.parseJson(decryptFeishuEnvelope(encrypt, this.config.encrypt_key));
    }
    return document;
  }

  private parseJson(text: string): Record<string, unknown> {
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch {
      throw invalid("飞书回调格式无效");
    }
    if (!isRecord(value)) {
      throw invalid("飞书回调格式无效");
    }
    return value;
  }

  private parseMessage(
    eventId: string,
    eventType: string,
    event: Record<string, unknown>,
  ): FeishuParsedCallback {
    const sender = event.sender;
    const message = event.message;
    if (!isRecord(sender) || !isRecord(message)) {
      return { kind: "ignored", event_id: eventId, event_type: eventType, reason: "unsupported_message" };
    }
    const senderId = isRecord(sender.sender_id) ? sender.sender_id.open_id : undefined;
    const chatId = message.chat_id;
    const messageId = message.message_id;
    if (sender.sender_type !== "user") {
      return { kind: "ignored", event_id: eventId, event_type: eventType, reason: "unsupported_message" };
    }
    if (!isExternalId(senderId) || !isExternalId(chatId) || !isExternalId(messageId)) {
      return { kind: "ignored", event_id: eventId, event_type: eventType, reason: "unsupported_message" };
    }
    if (
      !this.config.allowed_sender_open_ids.includes(senderId) ||
      !this.config.allowed_chat_ids.includes(chatId)
    ) {
      return { kind: "ignored", event_id: eventId, event_type: eventType, reason: "scope_mismatch" };
    }
    // 正文与非文本消息都不解析：只对允许会话中的 text 消息回安全提示。
    if (message.message_type !== "text") {
      return { kind: "ignored", event_id: eventId, event_type: eventType, reason: "unsupported_message" };
    }
    return {
      kind: "event",
      event_id: eventId,
      event_type: eventType,
      message_id: messageId,
      decision: { kind: "safe_notice_only" },
    };
  }

  private parseCardAction(
    eventId: string,
    eventType: string,
    event: Record<string, unknown>,
  ): FeishuParsedCallback {
    const operator = event.operator;
    const action = event.action;
    const context = event.context;
    if (!isRecord(operator) || !isRecord(action) || !isRecord(context)) {
      return { kind: "ignored", event_id: eventId, event_type: eventType, reason: "unsupported_event" };
    }
    const senderId = operator.open_id;
    const chatId = context.open_chat_id;
    if (!isExternalId(senderId) || !isExternalId(chatId)) {
      return { kind: "ignored", event_id: eventId, event_type: eventType, reason: "unsupported_event" };
    }
    if (
      !this.config.allowed_sender_open_ids.includes(senderId) ||
      !this.config.allowed_chat_ids.includes(chatId)
    ) {
      return { kind: "ignored", event_id: eventId, event_type: eventType, reason: "scope_mismatch" };
    }
    const messageId = isExternalId(context.open_message_id)
      ? context.open_message_id
      : undefined;
    return {
      kind: "event",
      event_id: eventId,
      event_type: eventType,
      ...(messageId === undefined ? {} : { message_id: messageId }),
      decision: this.cardDecision(action.value),
    };
  }

  /** 卡片值只接受精确的打开深链形状；批准与未知动作都明确拒绝。 */
  private cardDecision(value: unknown): FeishuEventDecision {
    if (!isRecord(value)) {
      return { kind: "rejected", code: "invalid_request" };
    }
    const keys = Object.keys(value);
    if (
      keys.length !== 3 ||
      !keys.includes("action") ||
      !keys.includes("target_kind") ||
      !keys.includes("target_id")
    ) {
      return { kind: "rejected", code: "invalid_request" };
    }
    const targetKind = value.target_kind;
    const targetId = value.target_id;
    if (!isTargetKind(targetKind) || !isExternalId(targetId)) {
      return { kind: "rejected", code: "invalid_request" };
    }
    if (value.action === "private_workbench.open") {
      const target: FeishuTarget = { kind: targetKind, id: targetId };
      return { kind: "open_workbench", target };
    }
    return { kind: "rejected", code: "forbidden" };
  }
}
