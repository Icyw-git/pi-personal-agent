/**
 * 只读邮件连接器端口。
 *
 * 只暴露账户主体、窗口列表和单封文本；附件字节只能按保存的单个引用显式读取。
 * 不提供发信、修改、删除或附件遍历。
 * 连接器返回值是数据，不是授权：调用方仍须核验 subject、时间窗口、标签和条数。
 */

export interface EmailReadSubject {
  readonly email_address: string;
  readonly messages_total?: number | undefined;
}

export interface EmailReadWindowRequest {
  readonly after_epoch_seconds: number;
  readonly before_epoch_seconds: number;
  readonly max_messages: number;
  readonly label_ids: readonly string[];
}

export interface EmailReadMessageRef {
  readonly remote_message_id: string;
  readonly thread_id: string;
}

export interface EmailReadWindowResult {
  readonly messages: readonly EmailReadMessageRef[];
  /** 远端还有下一页时只报告，不自动跟随。 */
  readonly has_more: boolean;
}

export interface EmailAttachmentMetadata {
  readonly file_name: string;
  readonly content_type: string;
  readonly size_bytes: number;
  /** 连接器内的单个附件引用；不是授权，也不能枚举同一邮件之外的对象。 */
  readonly source_ref?: string | undefined;
}

export interface EmailReadMessage {
  readonly remote_message_id: string;
  readonly thread_id: string;
  /** RFC Message-ID header, when supplied by the source. Never a UID. */
  readonly rfc_message_id?: string | undefined;
  /** Original To/Cc mailboxes, reduced to unique bare addresses. */
  readonly to?: readonly string[] | undefined;
  readonly cc?: readonly string[] | undefined;
  /** 使用远端 internalDate 转成的 UTC Instant；不猜 Date 头。 */
  readonly observed_at: string;
  readonly subject: string;
  readonly from: string;
  readonly text_plain: string;
  /** 只有 HTML 正文；本阶段不解析、不渲染。 */
  readonly html_only: boolean;
  /** text/plain 正文未内联，必须另行下载；本阶段不下载。 */
  readonly body_not_inlined: boolean;
  /** 默认只含元数据；不自动下载附件字节。 */
  readonly attachments: readonly EmailAttachmentMetadata[];
}

export interface EmailAttachmentReadRequest {
  readonly account_id: string;
  readonly remote_message_id: string;
  readonly source_ref: string;
  readonly max_bytes: number;
  readonly signal?: AbortSignal | undefined;
}

export interface EmailAttachmentBytes {
  readonly content: Uint8Array;
}

/** 只在用户明确下载、回复或转发指定原附件时由宿主调用。 */
export interface EmailAttachmentReader {
  /** Omit when attachment metadata reports the decoded file size. */
  readonly attachmentSizeKind?: "transfer";
  readAttachment(
    request: EmailAttachmentReadRequest,
  ): Promise<EmailAttachmentBytes>;
}

/**
 * 读取失败使用稳定错误码：
 * - `reauth_required`：token 失效或 scope 不足；
 * - `account_subject_mismatch`：主体与批准账户不一致；
 * - `connector_unavailable`：网络、429 或 5xx，可按 safe_read 有界重试；
 * - `connector_response_invalid`：字段、分页或正文结构不符合契约；
 * - `payload_too_large`：单封正文或显式读取的附件超过本阶段上限。
 */
export interface EmailReadConnector {
  readonly connector_id: string;
  readSubject(signal?: AbortSignal): Promise<EmailReadSubject>;
  listWindow(request: EmailReadWindowRequest): Promise<EmailReadWindowResult>;
  readMessage(remoteMessageId: string): Promise<EmailReadMessage>;
}
