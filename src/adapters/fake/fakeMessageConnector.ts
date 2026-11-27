/**
 * 合成消息连接器（L0）。
 *
 * 只在内存中保存“账号 + 会话 + operation_id”对应的消息；不连接任何真实
 * 消息平台。`send` 每次调用都会记录，重复 operation_id 返回同一合成消息，
 * 便于验证“查询不重发”与“重启后由持久意图决定”。
 */

import { createHash } from "node:crypto";
import { AppError, type ErrorCode } from "../../contracts/errors.js";
import type { ConnectorManifest } from "../../contracts/connector.js";
import type {
  MessageQueryRequest,
  MessageQueryResult,
  MessageReplyRequest,
  MessageSendConnector,
  MessageSendRequest,
  MessageSendResult,
} from "../../ports/messageSendConnector.js";

export type FakeMessageSendStep =
  | { readonly kind: "accepted"; readonly message_id?: string | undefined }
  | { readonly kind: "rejected"; readonly code: ErrorCode }
  | { readonly kind: "throw" }
  | { readonly kind: "hang" }
  | { readonly kind: "invalid" };

export type FakeMessageQueryStep =
  | {
      readonly kind: "found";
      readonly body_digest?: string | undefined;
      readonly conversation_id?: string | undefined;
      readonly conversation_version?: string | undefined;
      readonly in_reply_to_message_id?: string | undefined;
    }
  | { readonly kind: "not_found" }
  | { readonly kind: "failed"; readonly code: ErrorCode }
  | { readonly kind: "throw" }
  | { readonly kind: "hang" }
  | { readonly kind: "invalid" };

/** 合成连接器 manifest：声明消息发送与回执查询，仅用于 L0。 */
export const FAKE_MESSAGE_MANIFEST: ConnectorManifest = {
  connector_id: "fake-message",
  service: "message",
  display_name: "合成消息连接器",
  auth_kind: "password",
  capabilities: ["message.send"],
  allowed_hosts: ["fake-message.test"],
  receipt_query: true,
};

export const FAKE_MESSAGE_REPLY_MANIFEST: ConnectorManifest = {
  ...FAKE_MESSAGE_MANIFEST,
  capabilities: [...FAKE_MESSAGE_MANIFEST.capabilities, "message.reply"],
};

interface StoredMessage {
  readonly message_id: string;
  readonly account_id: string;
  readonly conversation_id: string;
  readonly conversation_version: string;
  readonly body_digest: string;
  readonly in_reply_to_message_id?: string | undefined;
}

function bodyDigest(body: string): string {
  return createHash("sha256").update(body, "utf8").digest("hex");
}

export class FakeMessageConnector implements MessageSendConnector {
  readonly connector_id = FAKE_MESSAGE_MANIFEST.connector_id;
  readonly sent: MessageSendRequest[] = [];
  readonly replies: MessageReplyRequest[] = [];
  readonly queries: MessageQueryRequest[] = [];
  maxConcurrentSends = 0;

  private readonly sendSteps: FakeMessageSendStep[];
  private readonly querySteps: FakeMessageQueryStep[];
  private readonly messages = new Map<string, StoredMessage>();
  private activeSends = 0;
  private nextMessageNumber = 1;

  constructor(options: {
    readonly sendSteps?: readonly FakeMessageSendStep[] | undefined;
    readonly querySteps?: readonly FakeMessageQueryStep[] | undefined;
  } = {}) {
    this.sendSteps = [...(options.sendSteps ?? [])];
    this.querySteps = [...(options.querySteps ?? [])];
  }

  get sendCount(): number {
    return this.sent.length;
  }

  get queryCount(): number {
    return this.queries.length;
  }

  get messageCount(): number {
    return this.messages.size;
  }

  queueSend(step: FakeMessageSendStep): void {
    this.sendSteps.push(step);
  }

  queueQuery(step: FakeMessageQueryStep): void {
    this.querySteps.push(step);
  }

  /** 测试辅助：读取合成远端消息，不产生调用计数。 */
  messageOf(operationId: string): StoredMessage | undefined {
    return this.messages.get(operationId);
  }

  async send(request: MessageSendRequest): Promise<MessageSendResult> {
    this.sent.push(request);
    return this.write(request);
  }

  async reply(request: MessageReplyRequest): Promise<MessageSendResult> {
    this.replies.push(request);
    return this.write(request);
  }

  private async write(request: MessageSendRequest | MessageReplyRequest): Promise<MessageSendResult> {
    this.activeSends += 1;
    this.maxConcurrentSends = Math.max(
      this.maxConcurrentSends,
      this.activeSends,
    );
    try {
      return this.handleSend(request);
    } finally {
      this.activeSends -= 1;
    }
  }

  private handleSend(
    request: MessageSendRequest | MessageReplyRequest,
  ): Promise<MessageSendResult> | MessageSendResult {
    const step = this.sendSteps.shift() ?? { kind: "accepted" };
    switch (step.kind) {
      case "accepted": {
        const existing = this.messages.get(request.operation_id);
        if (existing !== undefined) {
          return {
            kind: "accepted",
            message_id: existing.message_id,
            conversation_id: existing.conversation_id,
            conversation_version: existing.conversation_version,
          };
        }
        const message: StoredMessage = {
          message_id:
            step.message_id ??
            `fake_message_${String(this.nextMessageNumber).padStart(6, "0")}`,
          account_id: request.account_id,
          conversation_id: request.target.conversation_id,
          conversation_version: request.target.conversation_version,
          body_digest: bodyDigest(request.payload.body),
          ...(request.payload.kind === "message.reply"
            ? { in_reply_to_message_id: request.payload.in_reply_to_message_id }
            : {}),
        };
        this.nextMessageNumber += 1;
        this.messages.set(request.operation_id, message);
        return {
          kind: "accepted",
          message_id: message.message_id,
          conversation_id: message.conversation_id,
          conversation_version: message.conversation_version,
        };
      }
      case "rejected":
        return { kind: "rejected", code: step.code };
      case "throw":
        throw new AppError("connector_unavailable");
      case "hang":
        return new Promise<MessageSendResult>(() => {
          // 永不完成：由调用方超时，结果是 unknown。
        });
      case "invalid":
        return { kind: "accepted" } as unknown as MessageSendResult;
    }
  }

  async query(request: MessageQueryRequest): Promise<MessageQueryResult> {
    this.queries.push(request);
    const step = this.querySteps.shift();
    if (step === undefined) {
      return this.foundFor(request.operation_id);
    }
    switch (step.kind) {
      case "found": {
        const stored = this.messages.get(request.operation_id);
        const replyTo = step.in_reply_to_message_id ?? stored?.in_reply_to_message_id;
        return {
          kind: "found",
          message_id: stored?.message_id ?? "fake_message_missing",
          conversation_id:
            step.conversation_id ??
            stored?.conversation_id ??
            request.target.conversation_id,
          conversation_version:
            step.conversation_version ??
            stored?.conversation_version ??
            request.target.conversation_version,
          body_digest: step.body_digest ?? stored?.body_digest ?? "",
          ...(replyTo === undefined ? {} : { in_reply_to_message_id: replyTo }),
        };
      }
      case "not_found":
        return { kind: "not_found" };
      case "failed":
        return { kind: "failed", code: step.code };
      case "throw":
        throw new AppError("verification_unavailable");
      case "hang":
        return new Promise<MessageQueryResult>(() => {
          // 永不完成：由调用方超时，结果为 unverified。
        });
      case "invalid":
        return { kind: "found" } as unknown as MessageQueryResult;
    }
  }

  private foundFor(operationId: string): MessageQueryResult {
    const stored = this.messages.get(operationId);
    if (stored === undefined) {
      return { kind: "not_found" };
    }
    return {
      kind: "found",
      message_id: stored.message_id,
      conversation_id: stored.conversation_id,
      conversation_version: stored.conversation_version,
      body_digest: stored.body_digest,
      ...(stored.in_reply_to_message_id === undefined
        ? {}
        : { in_reply_to_message_id: stored.in_reply_to_message_id }),
    };
  }
}
