import type {
  ConversationKind,
  ConversationMessageResource,
} from "../contracts/conversation.js";

export interface ConversationReaderReadRequest {
  readonly conversation_id: string;
  readonly start_at: string;
  readonly end_at: string;
  readonly cursor?: string | undefined;
  readonly limit: number;
}

export interface ConversationReaderMessageRequest {
  readonly conversation_id: string;
  readonly message_id: string;
  readonly start_at: string;
  readonly end_at: string;
}

export interface ConversationReaderResourceRequest
  extends ConversationReaderMessageRequest {
  readonly resource_index: number;
  readonly expected_resource_version?: string | undefined;
}

export interface ConversationReaderResource {
  readonly kind: "image" | "file";
  readonly name: string;
  readonly mime_type: string;
  readonly byte_length?: number | undefined;
  readonly body: ReadableStream<Uint8Array>;
}

export interface ConversationReaderSummary {
  readonly conversation_id: string;
  readonly title: string;
  readonly kind: ConversationKind;
  readonly updated_at: string;
  readonly source_url?: string | undefined;
}

export interface ConversationReaderMessage {
  readonly account_id: string;
  readonly account_label: string;
  readonly conversation_id: string;
  readonly title: string;
  readonly kind: ConversationKind;
  readonly message_id: string;
  readonly sent_at: string;
  readonly sender_label: string;
  readonly content: string;
  readonly document_urls?: readonly string[] | undefined;
  readonly resources?: readonly ConversationMessageResource[] | undefined;
  /** Connector-owned fingerprint of resource identities, kept out of previews and model results. */
  readonly resource_version?: string | undefined;
  readonly source_url?: string | undefined;
}

export interface ConversationReaderListing {
  readonly account_id: string;
  readonly account_label: string;
  readonly conversations: readonly ConversationReaderSummary[];
}

export interface ConversationReaderPage {
  readonly account_id: string;
  readonly account_label: string;
  readonly conversation_id: string;
  readonly title: string;
  readonly kind: ConversationKind;
  readonly start_at: string;
  readonly end_at: string;
  readonly messages: readonly ConversationReaderMessage[];
  readonly source_url?: string | undefined;
  readonly next_cursor?: string | undefined;
}

/**
 * 只读会话端口。实现负责用户身份、会话可见性、时间范围与游标范围核验；
 * 这里不提供发送、回复或远端写能力。资源读取只接受已重新核验的精确消息。
 */
export interface ConversationReader {
  readonly provider_id: string;
  readonly provider_label: string;
  listConversations(): Promise<ConversationReaderListing>;
  readConversation(
    request: ConversationReaderReadRequest,
  ): Promise<ConversationReaderPage>;
  readMessage(
    request: ConversationReaderMessageRequest,
  ): Promise<ConversationReaderMessage>;
  readMessageResource(
    request: ConversationReaderResourceRequest,
  ): Promise<ConversationReaderResource>;
}
