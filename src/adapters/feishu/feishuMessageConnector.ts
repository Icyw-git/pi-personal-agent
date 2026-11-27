/**
 * Feishu IM 的单条纯文本发送与回复适配器。
 *
 * 写操作每次先核对 user access token 对应的 `open_id`，普通消息只发送到
 * 宿主已核验的群聊，回复只针对已核验的原消息。回读只使用消息详情 GET。
 */

import { createHash } from "node:crypto";
import { z } from "zod";
import type { ConnectorManifest } from "../../contracts/connector.js";
import { AppError, type ErrorCode } from "../../contracts/errors.js";
import type {
  MessageQueryRequest,
  MessageQueryResult,
  MessageReplyRequest,
  MessageSendConnector,
  MessageSendRequest,
  MessageSendResult,
} from "../../ports/messageSendConnector.js";
import type { FeishuFetch } from "./feishuReadConnector.js";

const FEISHU_BASE_URL = "https://open.feishu.cn";
const USER_INFO_PATH = "/open-apis/authen/v1/user_info";
const MESSAGES_PATH = "/open-apis/im/v1/messages";
const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_MAX_RESPONSE_BYTES = 1024 * 1024;
const MAX_TEXT_BYTES = 150 * 1024;
const MAX_IDENTIFIER_CHARS = 256;

export const FEISHU_MESSAGE_CONNECTOR_ID = "feishu-im";
export const FEISHU_MESSAGE_ACCOUNT_ID = "feishu_im";

export const FEISHU_MESSAGE_REPLY_MANIFEST: ConnectorManifest = {
  connector_id: FEISHU_MESSAGE_CONNECTOR_ID,
  service: "message",
  display_name: "飞书群聊回复",
  auth_kind: "oauth2",
  capabilities: ["message.reply"],
  allowed_hosts: ["open.feishu.cn"],
  receipt_query: true,
};

export const FEISHU_MESSAGE_SEND_MANIFEST: ConnectorManifest = {
  connector_id: FEISHU_MESSAGE_CONNECTOR_ID,
  service: "message",
  display_name: "飞书群聊消息",
  auth_kind: "oauth2",
  capabilities: ["message.send"],
  allowed_hosts: ["open.feishu.cn"],
  receipt_query: true,
};

export const FEISHU_MESSAGE_FULL_MANIFEST: ConnectorManifest = {
  ...FEISHU_MESSAGE_SEND_MANIFEST,
  display_name: "飞书群聊消息",
  capabilities: ["message.send", "message.reply"],
};

export interface FeishuMessageConnectorOptions {
  /** 用户授权时绑定的飞书 open_id。 */
  readonly expectedAccountId: string;
  /** 由组合根的秘密存储或 OAuth 刷新层提供 user access token。 */
  readonly accessToken: () => string | Promise<string>;
  readonly fetchImpl?: FeishuFetch | undefined;
  readonly timeoutMs?: number | undefined;
  readonly maxResponseBytes?: number | undefined;
}

const envelopeSchema = z.object({
  code: z.number().int(),
  data: z.unknown(),
});

const identitySchema = z.object({
  open_id: z.string(),
});

const messageSchema = z.object({
  message_id: z.string(),
  chat_id: z.string(),
  msg_type: z.string(),
  deleted: z.boolean().optional(),
  parent_id: z.string().optional(),
  root_id: z.string().optional(),
  body: z.object({
    content: z.string(),
  }),
});

const messageDetailSchema = z.object({
  items: z.array(messageSchema),
});

const replyResultSchema = z.object({
  message_id: z.string(),
  chat_id: z.string(),
});

function validIdentifier(value: string): boolean {
  return (
    value.length > 0 &&
    value.length <= MAX_IDENTIFIER_CHARS &&
    !/[\u0000-\u001f\u007f]|\s/u.test(value)
  );
}

function parseResponse<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    throw new AppError("connector_response_invalid");
  }
  return parsed.data;
}

function operationUuid(operationId: string): string {
  return `pi-${createHash("sha256")
    .update(operationId, "utf8")
    .digest("hex")
    .slice(0, 47)}`;
}

function bodyDigest(body: string): string {
  return createHash("sha256").update(body, "utf8").digest("hex");
}

function encodeText(
  body: string,
): { readonly kind: "ok"; readonly content: string } | {
  readonly kind: "rejected";
  readonly code: ErrorCode;
} {
  if (body.length === 0) {
    return { kind: "rejected", code: "invalid_request" };
  }
  const content = JSON.stringify({ text: body });
  return Buffer.byteLength(content, "utf8") > MAX_TEXT_BYTES
    ? { kind: "rejected", code: "payload_too_large" }
    : { kind: "ok", content };
}

function textContent(message: z.infer<typeof messageSchema>): string | undefined {
  if (message.msg_type !== "text") {
    return undefined;
  }
  let content: unknown;
  try {
    content = JSON.parse(message.body.content) as unknown;
  } catch {
    throw new AppError("connector_response_invalid");
  }
  if (
    typeof content !== "object" ||
    content === null ||
    !("text" in content) ||
    typeof content.text !== "string" ||
    content.text.length === 0
  ) {
    throw new AppError("connector_response_invalid");
  }
  return content.text;
}

function httpError(status: number): AppError {
  if (status === 401) return new AppError("reauth_required");
  if (status === 403) return new AppError("scope_denied");
  if (status === 404) return new AppError("precondition_failed", "飞书消息不存在");
  if (status === 429 || status >= 500) {
    return new AppError("connector_unavailable", undefined, "reconcile_only");
  }
  return new AppError("invalid_request", "飞书请求被拒绝");
}

function apiError(code: number): AppError {
  if (code === 20005 || code === 99991661 || code === 99991663) {
    return new AppError("reauth_required");
  }
  if (
    code === 230002 ||
    code === 230006 ||
    code === 230013 ||
    code === 230018 ||
    code === 230027 ||
    code === 230035 ||
    code === 230038 ||
    code === 230050
  ) {
    return new AppError("scope_denied");
  }
  if (code === 230011 || code === 230110) {
    return new AppError("precondition_failed", "原消息已不可回复");
  }
  if (code === 230020 || code === 230049) {
    return new AppError("connector_unavailable", undefined, "reconcile_only");
  }
  return new AppError("invalid_request", "飞书消息请求无效");
}

export class FeishuMessageConnector implements MessageSendConnector {
  readonly connector_id = FEISHU_MESSAGE_CONNECTOR_ID;

  private readonly expectedAccountId: string;
  private readonly accessToken: () => string | Promise<string>;
  private readonly fetchImpl: FeishuFetch;
  private readonly timeoutMs: number;
  private readonly maxResponseBytes: number;

  constructor(options: FeishuMessageConnectorOptions) {
    if (!validIdentifier(options.expectedAccountId)) {
      throw new AppError("invalid_request", "飞书账户标识无效");
    }
    this.expectedAccountId = options.expectedAccountId;
    this.accessToken = options.accessToken;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.maxResponseBytes =
      options.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES;
  }

  async send(request: MessageSendRequest): Promise<MessageSendResult> {
    const encoded = encodeText(request.payload.body);
    if (encoded.kind === "rejected") {
      return encoded;
    }
    if (!validIdentifier(request.target.conversation_id)) {
      return { kind: "rejected", code: "invalid_request" };
    }
    const token = await this.verifiedToken();
    const result = parseResponse(
      replyResultSchema,
      await this.requestJson(
        token,
        MESSAGES_PATH,
        {
          method: "POST",
          params: new URLSearchParams([["receive_id_type", "chat_id"]]),
          body: {
            receive_id: request.target.conversation_id,
            content: encoded.content,
            msg_type: "text",
            uuid: operationUuid(request.operation_id),
          },
        },
      ),
    );
    if (
      !validIdentifier(result.message_id) ||
      result.chat_id !== request.target.conversation_id
    ) {
      throw new AppError("connector_response_invalid");
    }
    return {
      kind: "accepted",
      message_id: result.message_id,
      conversation_id: result.chat_id,
      conversation_version: request.target.conversation_version,
    };
  }

  async reply(request: MessageReplyRequest): Promise<MessageSendResult> {
    const encoded = encodeText(request.payload.body);
    if (encoded.kind === "rejected") {
      return encoded;
    }
    if (
      !validIdentifier(request.target.conversation_id) ||
      !validIdentifier(request.payload.in_reply_to_message_id)
    ) {
      return { kind: "rejected", code: "invalid_request" };
    }
    const token = await this.verifiedToken();
    const result = parseResponse(
      replyResultSchema,
      await this.requestJson(
        token,
        `${MESSAGES_PATH}/${encodeURIComponent(
          request.payload.in_reply_to_message_id,
        )}/reply`,
        {
          method: "POST",
          body: {
            content: encoded.content,
            msg_type: "text",
            uuid: operationUuid(request.operation_id),
          },
        },
      ),
    );
    if (
      !validIdentifier(result.message_id) ||
      result.chat_id !== request.target.conversation_id
    ) {
      throw new AppError("connector_response_invalid");
    }
    return {
      kind: "accepted",
      message_id: result.message_id,
      conversation_id: result.chat_id,
      conversation_version: request.target.conversation_version,
    };
  }

  async query(request: MessageQueryRequest): Promise<MessageQueryResult> {
    const messageId = request.expected_message_id;
    if (messageId === undefined) {
      return { kind: "not_found" };
    }
    if (!validIdentifier(messageId)) {
      return { kind: "failed", code: "invalid_request" };
    }
    const token = await this.verifiedToken();
    let message: z.infer<typeof messageSchema>;
    try {
      message = await this.readMessage(token, messageId);
    } catch (error) {
      if (error instanceof AppError && error.code === "precondition_failed") {
        return { kind: "not_found" };
      }
      throw error;
    }
    if (message.deleted === true || message.chat_id !== request.target.conversation_id) {
      return { kind: "failed", code: "verification_mismatch" };
    }
    const content = textContent(message);
    if (content === undefined) {
      return { kind: "failed", code: "connector_response_invalid" };
    }
    const expectedReplyTarget = request.expected_in_reply_to_message_id;
    if (expectedReplyTarget !== undefined) {
      if (
        message.parent_id !== expectedReplyTarget &&
        message.root_id !== expectedReplyTarget
      ) {
        return {
          kind: "found",
          message_id: message.message_id,
          conversation_id: message.chat_id,
          conversation_version: request.target.conversation_version,
          body_digest: bodyDigest(content),
        };
      }
    }
    return {
      kind: "found",
      message_id: message.message_id,
      conversation_id: message.chat_id,
      conversation_version: request.target.conversation_version,
      body_digest: bodyDigest(content),
      ...(expectedReplyTarget === undefined
        ? {}
        : { in_reply_to_message_id: expectedReplyTarget }),
    };
  }

  private async verifiedToken(): Promise<string> {
    const token = (await this.accessToken()).trim();
    if (
      token.length === 0 ||
      token.length > 8_192 ||
      /[\u0000-\u001f\u007f]/u.test(token)
    ) {
      throw new AppError("reauth_required");
    }
    const identity = parseResponse(
      identitySchema,
      await this.requestJson(token, USER_INFO_PATH, { method: "GET" }),
    );
    if (identity.open_id.trim() !== this.expectedAccountId) {
      throw new AppError("account_subject_mismatch");
    }
    return token;
  }

  private async readMessage(
    token: string,
    messageId: string,
  ): Promise<z.infer<typeof messageSchema>> {
    const detail = parseResponse(
      messageDetailSchema,
      await this.requestJson(
        token,
        `${MESSAGES_PATH}/${encodeURIComponent(messageId)}`,
        {
          method: "GET",
          params: new URLSearchParams([["user_id_type", "open_id"]]),
        },
      ),
    );
    const message = detail.items.find((item) => item.message_id === messageId);
    if (message === undefined) {
      throw new AppError("precondition_failed", "飞书消息不存在");
    }
    return message;
  }

  private async requestJson(
    token: string,
    path: string,
    options: {
      readonly method: "GET" | "POST";
      readonly params?: URLSearchParams | undefined;
      readonly body?: Record<string, unknown> | undefined;
    },
  ): Promise<unknown> {
    const url = new URL(path, FEISHU_BASE_URL);
    if (options.params !== undefined) url.search = options.params.toString();
    let response: Response;
    try {
      response = await this.fetchImpl(url.toString(), {
        method: options.method,
        headers: {
          authorization: `Bearer ${token}`,
          accept: "application/json; charset=utf-8",
          ...(options.body === undefined
            ? {}
            : { "content-type": "application/json; charset=utf-8" }),
        },
        redirect: "error",
        signal: AbortSignal.timeout(this.timeoutMs),
        ...(options.body === undefined
          ? {}
          : { body: JSON.stringify(options.body) }),
      });
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") {
        throw new AppError(
          "deadline_exceeded",
          undefined,
          options.method === "POST" ? "reconcile_only" : "safe_read",
        );
      }
      throw new AppError(
        "connector_unavailable",
        undefined,
        options.method === "POST" ? "reconcile_only" : "safe_read",
      );
    }
    if (!response.ok) {
      throw httpError(response.status);
    }
    let text: string;
    try {
      text = await response.text();
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") {
        throw new AppError(
          "deadline_exceeded",
          undefined,
          options.method === "POST" ? "reconcile_only" : "safe_read",
        );
      }
      throw new AppError(
        "connector_unavailable",
        undefined,
        options.method === "POST" ? "reconcile_only" : "safe_read",
      );
    }
    if (Buffer.byteLength(text, "utf8") > this.maxResponseBytes) {
      throw new AppError("payload_too_large");
    }
    let value: unknown;
    try {
      value = JSON.parse(text) as unknown;
    } catch {
      throw new AppError("connector_response_invalid");
    }
    const envelope = parseResponse(envelopeSchema, value);
    if (envelope.code !== 0) {
      throw apiError(envelope.code);
    }
    return envelope.data;
  }
}
