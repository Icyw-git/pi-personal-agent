/**
 * NEXT-11 消息发送连接器端口。
 *
 * 只暴露一个动作 `send` 与独立的消息查询；不接受通用
 * `action(type, payload)`。正文由计划固定，查询按 operation_id 核对，
 * 不提供自动重发或修改已发送正文的入口。
 */

import type { ErrorCode } from "../contracts/errors.js";
import type {
  MessageReplyPayload,
  MessageSendPayload,
  MessageTarget,
} from "../contracts/message.js";

export interface MessageSendRequest {
  readonly operation_id: string;
  readonly account_id: string;
  readonly target: MessageTarget;
  readonly payload: MessageSendPayload;
}

export interface MessageReplyRequest extends Omit<MessageSendRequest, "payload"> {
  readonly payload: MessageReplyPayload;
}

export interface MessageSendAccepted {
  readonly kind: "accepted";
  readonly message_id: string;
  readonly conversation_id: string;
  readonly conversation_version: string;
}

export interface MessageSendRejected {
  readonly kind: "rejected";
  readonly code: ErrorCode;
}

export type MessageSendResult = MessageSendAccepted | MessageSendRejected;

export interface MessageQueryRequest {
  readonly operation_id: string;
  readonly account_id: string;
  readonly target: MessageTarget;
  /** 发送响应已知远端消息时，只核对这一条；未知结果可不提供。 */
  readonly expected_message_id?: string | undefined;
  /** 回复核对时要求远端仍指向已批准的原消息。 */
  readonly expected_in_reply_to_message_id?: string | undefined;
}

export type MessageQueryResult =
  | {
      readonly kind: "found";
      readonly message_id: string;
      readonly conversation_id: string;
      readonly conversation_version: string;
      /** 远端保存的正文摘要；用于核对发送内容与批准快照一致。 */
      readonly body_digest: string;
      readonly in_reply_to_message_id?: string | undefined;
    }
  | { readonly kind: "not_found" }
  | { readonly kind: "failed"; readonly code: ErrorCode };

export interface MessageSendConnector {
  readonly connector_id: string;
  send(request: MessageSendRequest): Promise<MessageSendResult>;
  reply?(request: MessageReplyRequest): Promise<MessageSendResult>;
  query(request: MessageQueryRequest): Promise<MessageQueryResult>;
}
