/**
 * R7 本地邮件草稿。
 *
 * 草稿只写入私密台账：规范化载荷、附件字节摘要与本地目标预检。
 * 不调用邮件连接器、不创建 ActionPlan、不写入远端草稿；真实发送仍需
 * 单独的最终预览、批准、派发意图与回执流程。
 */

import { AppError } from "../contracts/errors.js";
import type { z } from "zod";
import {
  ACTION_CANONICALIZATION_VERSION,
  EMAIL_OBJECT_VERSION,
  MAX_ATTACHMENT_CONTENT_CHARS,
  MAX_EMAIL_ATTACHMENT_BYTES,
  MAX_EMAIL_ATTACHMENT_TOTAL_BYTES,
  MAX_EMAIL_ATTACHMENTS,
  type AccountConnection,
  type EmailDraft,
  type EmailDraftAttachment,
  type EmailDraftDiscardResult,
  type EmailDraftPreflight,
  type EmailDraftSummary,
  type EmailDraftView,
} from "../contracts/action.js";
import {
  makeAttachmentId,
  makeCommitmentId,
  makeDraftId,
  makeInboxItemId,
  type DraftId,
  type InboxItemId,
} from "../contracts/ids.js";
import type { ObjectRef } from "../contracts/common.js";
import type { Commitment } from "../contracts/entities.js";
import type {
  MobileCommitmentCandidate,
  MobileDraftBindResult,
  MobileDraftCommitmentLink,
  MobileDraftPreview,
  MobileDraftReviseResult,
} from "../contracts/mobile.js";
import type { ActionPlan } from "../contracts/action.js";
import {
  actionDigest,
  assertAccountUsable,
  assertCommitmentBinding,
  canonicalActionText,
  normalizeEmailAttachments,
  normalizeEmailPayload,
  normalizeEmailTarget,
  parseCanonicalActionText,
  type AttachmentInput,
  type NormalizedAttachment,
} from "../domain/action.js";
import { advanceRevision, expectRevision } from "../domain/invariants.js";
import { requireActivePairedDevice } from "../domain/device.js";
import {
  deviceDraftBindInputSchema,
  deviceDraftInputSchema,
  deviceDraftReviseInputSchema,
  emailDraftDiscardInputSchema,
  emailDraftPrepareInputSchema,
  emailDraftRefInputSchema,
  emailDraftReviseInputSchema,
  parseInput,
  privateEmailDraftProposalInputSchema,
  privateEmailDraftTargetInputSchema,
  privateEmailForwardProposalInputSchema,
  privateEmailReplyProposalInputSchema,
  type PrivateEmailRequestAttachment,
} from "../contracts/schemas.js";
import type { DomainTransaction } from "../ports/domainStore.js";
import type { EmailAttachmentReader } from "../ports/emailReadConnector.js";
import type { PrivateLaneToolContext } from "../ports/laneRunner.js";
import { verifyDraftTx } from "./emailDraftBinding.js";
import { readStoredEmailAttachment } from "./storedEmailAttachmentService.js";
import {
  appendActivity,
  assertContentSize,
  digestParts,
  insertPrivateObject,
  readObjectText,
  requireActor,
  requirePairedDeviceActor,
  runCommand,
  runCommandAsync,
  type ApplicationDeps,
} from "./support.js";
import {
  readStoredEmail,
  type StoredEmailContent,
  type StoredEmailAttachmentSource,
} from "./storedEmail.js";

type ParsedEmailDraftPrepareInput = z.output<
  typeof emailDraftPrepareInputSchema
>;

type SourceAttachmentRequest = Pick<z.output<typeof privateEmailReplyProposalInputSchema>,
  "include_source_attachments" | "source_attachments" | "request_attachments">;
type ReadRequestAttachments = PrivateLaneToolContext["read_current_email_attachments"];

function requestAttachmentInputs(
  tx: DomainTransaction,
  selection: readonly PrivateEmailRequestAttachment[] | undefined,
  read: ReadRequestAttachments,
): readonly AttachmentInput[] {
  if (selection === undefined) return [];
  if (read === undefined) throw new AppError("precondition_failed", "本次请求没有可用的邮件附件来源");
  return read(tx, selection);
}

function sourceAttachmentInputs(source: readonly SourceAttachment[]): AttachmentInput[] {
  return source.map((attachment) => ({
    file_name: attachment.file_name,
    content_type: attachment.content_type,
    content: Buffer.from(attachment.content).toString("base64"),
    content_encoding: "base64",
  }));
}
type SourceAttachmentFailure =
  | { readonly status: "source_attachments_unavailable" }
  | { readonly status: "source_attachment_selection_mismatch" };

export type StoredEmailReplyPreparation =
  | {
      readonly status: "prepared";
      readonly plan: ActionPlan;
      readonly attachment_count: number;
    }
  | { readonly status: "not_found" }
  | { readonly status: "ambiguous"; readonly match_count: number }
  | { readonly status: "reply_target_unavailable" }
  | SourceAttachmentFailure;

export type StoredEmailForwardPreparation =
  | {
      readonly status: "prepared";
      readonly plan: ActionPlan;
      readonly attachment_count: number;
    }
  | { readonly status: "not_found" }
  | { readonly status: "ambiguous"; readonly match_count: number }
  | SourceAttachmentFailure;

interface StoredEmailMatch {
  readonly email: StoredEmailContent;
  readonly inbox_item_id: InboxItemId;
  readonly inbox_item_revision: number;
  readonly account_id: string;
  readonly content_ref: ObjectRef;
}

interface SourceAttachment {
  readonly file_name: string;
  readonly content_type: string;
  readonly content: Buffer;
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

/**
 * NEXT-04：解析并复核草稿的可选事务绑定。
 *
 * 只有显式提供且当时已确认（`confirmed`/`active`/`waiting`）的事务才会写入；
 * 修订与计划生成按记录 revision 重新复核。事务变化或进入终态时失败关闭，
 * 不静默升级到新版本，也不让外部候选文本借绑定跳过确认。
 */
function boundCommitment(
  tx: DomainTransaction,
  source: {
    readonly commitment_id?: string | undefined;
    readonly commitment_revision?: number | undefined;
  },
): Commitment | undefined {
  if (source.commitment_id === undefined) {
    if (source.commitment_revision !== undefined) {
      throw new AppError("internal_error", "草稿事务绑定不完整");
    }
    return undefined;
  }
  if (source.commitment_revision === undefined) {
    throw new AppError("internal_error", "草稿事务绑定不完整");
  }
  return assertCommitmentBinding(
    tx.findCommitment(makeCommitmentId(source.commitment_id)),
    source.commitment_id,
    source.commitment_revision,
  );
}

/**
 * NEXT-04 切片 2：只读描述草稿当前绑定的事务。
 *
 * 绑定记录创建当时的 revision；事务漂移或进入终态只标记 `changed`，
 * 不自动改绑，也不把新 revision 展示成已批准来源。
 */
function commitmentLink(
  tx: DomainTransaction,
  draft: EmailDraft,
): MobileDraftCommitmentLink | undefined {
  if (draft.commitment_id === undefined) {
    if (draft.commitment_revision !== undefined) {
      throw new AppError("internal_error", "草稿事务绑定不完整");
    }
    return undefined;
  }
  if (draft.commitment_revision === undefined) {
    throw new AppError("internal_error", "草稿事务绑定不完整");
  }
  const current = tx.findCommitment(makeCommitmentId(draft.commitment_id));
  if (current === undefined) {
    return {
      commitment_id: draft.commitment_id,
      bound_revision: draft.commitment_revision,
      link_state: "missing",
    };
  }
  const stillBindable =
    current.revision === draft.commitment_revision &&
    (current.state === "confirmed" ||
      current.state === "active" ||
      current.state === "waiting");
  return {
    commitment_id: draft.commitment_id,
    bound_revision: draft.commitment_revision,
    current_revision: current.revision,
    kind: current.kind,
    state: current.state,
    title: readObjectText(tx, current.title_ref, ""),
    ...(current.due_at === undefined ? {} : { due_at: current.due_at }),
    link_state: stillBindable ? "current" : "changed",
  };
}

/** 事务候选按期限升序、无期限靠后，再按 id 稳定排序。 */
function compareCommitmentCandidates(
  left: MobileCommitmentCandidate,
  right: MobileCommitmentCandidate,
): number {
  if (left.due_at !== undefined && right.due_at !== undefined) {
    if (left.due_at !== right.due_at) {
      return left.due_at < right.due_at ? -1 : 1;
    }
  } else if (left.due_at !== undefined) {
    return -1;
  } else if (right.due_at !== undefined) {
    return 1;
  }
  return left.commitment_id < right.commitment_id
    ? -1
    : left.commitment_id > right.commitment_id
      ? 1
      : 0;
}

export class EmailDraftService {
  constructor(
    private readonly deps: ApplicationDeps,
    private readonly connectorId: string,
    private readonly sourceAttachmentReader?: EmailAttachmentReader | undefined,
  ) {}

  /** 创建本地草稿；只做本地预检，不联系连接器。 */
  prepare(actor: unknown, input: unknown): EmailDraftView {
    requireActor(actor);
    const parsed = parseInput(emailDraftPrepareInputSchema, input);
    return runCommand(this.deps, "prepareEmailDraft", () => {
      const now = this.deps.clock.now();
      return this.deps.store.transaction((tx) => {
        const account = this.requireUsableAccount(tx, parsed.account_id);
        return this.prepareDraft(
          tx,
          parsed,
          account,
          makeDraftId(this.deps.ids.next("draft")),
          now,
        );
      });
    });
  }

  /**
   * private Pi 从已配对手机的自然语言创建本地邮件草稿。
   *
   * 账户由宿主在可用邮箱中唯一选择，模型不能指定；可见范围固定为 private。
   * 同一请求重试复用确定性草稿标识，不创建计划、批准或远端草稿。
   */
  prepareProposedForPairedDevice(
    actor: unknown,
    input: unknown,
    requestId: string,
    readAttachments?: PrivateLaneToolContext["read_current_email_attachments"],
  ): EmailDraftView {
    return this.prepareProposedForPairedDeviceWithPlan(
      actor,
      input,
      requestId,
      undefined,
      readAttachments,
    );
  }

  /**
   * private Pi 一次请求生成草稿及待批准计划。
   *
   * 草稿与计划由调用方在同一事务内构造；方法只返回宿主用于登记原请求结果的
   * 对象标识。批准口令和私密载荷不返回给模型。
   */
  prepareProposedPlanForPairedDevice(
    actor: unknown,
    input: unknown,
    requestId: string,
    preparePlan: (
      tx: DomainTransaction,
      draft: EmailDraft,
    ) => ActionPlan,
    readAttachments?: PrivateLaneToolContext["read_current_email_attachments"],
  ): EmailDraftView & { readonly plan: ActionPlan } {
    const result = this.prepareProposedForPairedDeviceWithPlan(
      actor,
      input,
      requestId,
      preparePlan,
      readAttachments,
    );
    const plan = result.plan;
    if (plan === undefined) throw new AppError("internal_error", "邮件计划未生成");
    return {
      draft: result.draft,
      payload: result.payload,
      plan,
    };
  }

  /**
   * Prepare a reply to one unique local email already collected for this device.
   *
   * The model supplies a source phrase and final body. The host resolves the
   * sender, RFC Message-ID, thread, reply subject and source mailbox account.
   */
  async prepareStoredReplyPlanForPairedDevice(
    actor: unknown,
    input: unknown,
    requestId: string,
    preparePlan: (
      tx: DomainTransaction,
      draft: EmailDraft,
    ) => ActionPlan,
    signal?: AbortSignal,
    readAttachments?: ReadRequestAttachments,
  ): Promise<StoredEmailReplyPreparation> {
    const verifiedActor = requirePairedDeviceActor(actor);
    const parsed = parseInput(privateEmailReplyProposalInputSchema, input);
    const needle = normalizedDraftSearchText(parsed.target.match_text);
    return runCommandAsync(this.deps, "prepareEmailDraft", async () => {
      const snapshot = this.deps.store.read((tx) => {
        requireActivePairedDevice(tx.findDevice(verifiedActor.device_id));
        const matches = storedEmailMatches(tx, needle, this.connectorId);
        if (matches.length === 0) return { status: "not_found" as const };
        if (matches.length > 1) {
          return {
            status: "ambiguous" as const,
            match_count: matches.length,
          };
        }

        const source = matches[0]!;
        const recipient = replySenderAddress(source.email.from);
        if (
          recipient === undefined ||
          source.email.rfc_message_id === undefined ||
          (parsed.audience === "all" &&
            source.email.to.length === 0 &&
            source.email.cc.length === 0)
        ) {
          return { status: "reply_target_unavailable" as const };
        }
        return {
          status: "source" as const,
          source,
          account: this.requireUsableAccount(tx, source.account_id),
        };
      });
      if (snapshot.status !== "source") return snapshot;

      const loaded = await this.loadSourceAttachments(snapshot.source, parsed, signal);
      if (loaded.status !== "ok") return loaded;
      const sourceAttachments = loaded.files;
      signal?.throwIfAborted();

      const now = this.deps.clock.now();
      return this.deps.store.transaction((tx) => {
        requireActivePairedDevice(tx.findDevice(verifiedActor.device_id));
        const current = tx.findInboxItem(
          makeInboxItemId(snapshot.source.inbox_item_id),
        );
        if (
          current === undefined ||
          current.revision !== snapshot.source.inbox_item_revision ||
          !refEqual(current.content_ref, snapshot.source.content_ref)
        ) {
          return { status: "not_found" as const };
        }

        const source = snapshot.source.email;
        const account = this.requireUsableAccount(tx, snapshot.account.account_id);
        const recipients = replyRecipients(
          source,
          parsed.audience ?? "sender",
          tx.getObject(account.subject_ref).content,
        );
        const attachments = [
          ...sourceAttachmentInputs(sourceAttachments),
          ...requestAttachmentInputs(tx, parsed.request_attachments, readAttachments),
        ];
        const draftInput: ParsedEmailDraftPrepareInput = {
          account_id: account.account_id,
          to: recipients.to,
          cc: recipients.cc,
          subject: replySubject(source.subject),
          body: parsed.quote_source === true
            ? quotedReplyBody(
                source,
                parsed.body,
                sourceAttachments.length,
              )
            : parsed.body,
          ...(attachments.length === 0 ? {} : { attachments }),
          ...(source.thread_id === undefined || source.thread_id.length === 0
            ? {}
            : { thread_id: source.thread_id }),
          in_reply_to: source.rfc_message_id,
          visibility: "private",
        };
        const draftId = makeDraftId(
          `draft_agent_${digestParts([
            "private-email-reply",
            verifiedActor.device_id,
            requestId,
            account.account_id,
            JSON.stringify(draftInput),
          ]).slice(0, 96)}`,
        );
        const view = this.prepareDraft(
          tx,
          draftInput,
          account,
          draftId,
          now,
        );
        return {
          status: "prepared" as const,
          plan: preparePlan(tx, view.draft),
          attachment_count: attachments.length,
        };
      });
    });
  }

  /**
   * Prepare a forward of one unique local email to explicit recipients.
   *
   * The model supplies only the source phrase and recipients named by the user.
   * The host quotes the stored source and uses the sole active draft account.
   */
  async prepareStoredForwardPlanForPairedDevice(
    actor: unknown,
    input: unknown,
    requestId: string,
    preparePlan: (
      tx: DomainTransaction,
      draft: EmailDraft,
    ) => ActionPlan,
    signal?: AbortSignal,
    readAttachments?: ReadRequestAttachments,
  ): Promise<StoredEmailForwardPreparation> {
    const verifiedActor = requirePairedDeviceActor(actor);
    const parsed = parseInput(privateEmailForwardProposalInputSchema, input);
    const needle = normalizedDraftSearchText(parsed.target.match_text);
    return runCommandAsync(this.deps, "prepareEmailDraft", async () => {
      const snapshot = this.deps.store.read((tx) => {
        requireActivePairedDevice(tx.findDevice(verifiedActor.device_id));
        const matches = storedEmailMatches(tx, needle, this.connectorId);
        if (matches.length === 0) return { status: "not_found" as const };
        if (matches.length > 1) {
          return {
            status: "ambiguous" as const,
            match_count: matches.length,
          };
        }
        return {
          status: "source" as const,
          source: matches[0]!,
          account: this.requireUsableAccount(tx, matches[0]!.account_id),
        };
      });
      if (snapshot.status !== "source") return snapshot;

      const loaded = await this.loadSourceAttachments(snapshot.source, parsed, signal);
      if (loaded.status !== "ok") return loaded;
      const sourceAttachments = loaded.files;
      signal?.throwIfAborted();

      const now = this.deps.clock.now();
      return this.deps.store.transaction((tx) => {
        requireActivePairedDevice(tx.findDevice(verifiedActor.device_id));
        const current = tx.findInboxItem(
          makeInboxItemId(snapshot.source.inbox_item_id),
        );
        if (
          current === undefined ||
          current.revision !== snapshot.source.inbox_item_revision ||
          !refEqual(current.content_ref, snapshot.source.content_ref)
        ) {
          return { status: "not_found" as const };
        }

        const source = snapshot.source.email;
        const account = this.requireUsableAccount(tx, snapshot.account.account_id);
        const attachments = [
          ...sourceAttachmentInputs(sourceAttachments),
          ...requestAttachmentInputs(tx, parsed.request_attachments, readAttachments),
        ];
        const draftInput: ParsedEmailDraftPrepareInput = {
          account_id: account.account_id,
          to: parsed.to,
          ...(parsed.cc === undefined ? {} : { cc: parsed.cc }),
          ...(parsed.bcc === undefined ? {} : { bcc: parsed.bcc }),
          subject: forwardSubject(source.subject),
          body: forwardedEmailBody(
            source,
            parsed.note,
            sourceAttachments.length,
          ),
          ...(attachments.length === 0 ? {} : { attachments }),
          visibility: "private",
        };
        const draftId = makeDraftId(
          `draft_agent_${digestParts([
            "private-email-forward",
            verifiedActor.device_id,
            requestId,
            account.account_id,
            JSON.stringify(draftInput),
          ]).slice(0, 96)}`,
        );
        const view = this.prepareDraft(
          tx,
          draftInput,
          account,
          draftId,
          now,
        );
        return {
          status: "prepared" as const,
          plan: preparePlan(tx, view.draft),
          attachment_count: attachments.length,
        };
      });
    });
  }

  private async loadSourceAttachments(
    source: StoredEmailMatch,
    selection: SourceAttachmentRequest,
    signal?: AbortSignal,
  ): Promise<{ readonly status: "ok"; readonly files: readonly SourceAttachment[] } | SourceAttachmentFailure> {
    const selected = selection.source_attachments;
    if (selected === undefined && (!selection.include_source_attachments || source.email.attachments.length === 0)) {
      return { status: "ok", files: [] };
    }
    const unavailable = { status: "source_attachments_unavailable" } as const;
    const available = source.email.attachment_sources;
    if (
      this.sourceAttachmentReader === undefined ||
      available.length !== source.email.attachments.length
    ) {
      return unavailable;
    }

    let requested: readonly StoredEmailAttachmentSource[] = available;
    if (selected !== undefined) {
      const ordered = [...selected].sort((left, right) => left.index - right.index);
      const matched: StoredEmailAttachmentSource[] = [];
      for (const { index, name } of ordered) {
        const attachment = available[index - 1];
        if (attachment?.file_name !== name) return { status: "source_attachment_selection_mismatch" };
        matched.push(attachment);
      }
      requested = matched;
    }
    if (requested.length > MAX_EMAIL_ATTACHMENTS || requested.some(({ source_ref }) => source_ref === undefined)) {
      return unavailable;
    }
    if (requested.length + (selection.request_attachments?.length ?? 0) > MAX_EMAIL_ATTACHMENTS) {
      throw new AppError("payload_too_large", "邮件附件总数超过上限");
    }

    const attachments: SourceAttachment[] = [];
    let totalBytes = 0;
    for (const metadata of requested) {
      signal?.throwIfAborted();
      if (
        this.sourceAttachmentReader.attachmentSizeKind !== "transfer" &&
          (metadata.size_bytes > MAX_EMAIL_ATTACHMENT_BYTES ||
            totalBytes + metadata.size_bytes > MAX_EMAIL_ATTACHMENT_TOTAL_BYTES)
      ) {
        return unavailable;
      }
      let content: Buffer;
      try {
        content = await readStoredEmailAttachment(
          this.sourceAttachmentReader, source.account_id, source.email.remote_message_id, metadata, signal,
        );
      } catch {
        signal?.throwIfAborted();
        return unavailable;
      }
      if (
        content.length === 0 ||
        totalBytes + content.length > MAX_EMAIL_ATTACHMENT_TOTAL_BYTES
      ) {
        return unavailable;
      }
      totalBytes += content.length;
      attachments.push({
        file_name: metadata.file_name,
        content_type: metadata.content_type,
        content,
      });
    }
    return { status: "ok", files: attachments };
  }

  private prepareProposedForPairedDeviceWithPlan(
    actor: unknown,
    input: unknown,
    requestId: string,
    preparePlan?: (
      tx: DomainTransaction,
      draft: EmailDraft,
    ) => ActionPlan,
    readAttachments?: PrivateLaneToolContext["read_current_email_attachments"],
  ): EmailDraftView & { readonly plan?: ActionPlan } {
    const verifiedActor = requirePairedDeviceActor(actor);
    const parsed = parseInput(privateEmailDraftProposalInputSchema, input);
    const { request_attachments, ...mail } = parsed;
    return runCommand(this.deps, "prepareEmailDraft", () => {
      const now = this.deps.clock.now();
      return this.deps.store.transaction((tx) => {
        requireActivePairedDevice(tx.findDevice(verifiedActor.device_id));
        const account = this.soleActiveDraftAccount(tx);
        const attachments = requestAttachmentInputs(tx, request_attachments, readAttachments);
        const draftInput: ParsedEmailDraftPrepareInput = {
          account_id: account.account_id,
          ...mail,
          ...(attachments.length === 0 ? {} : { attachments: [...attachments] }),
          visibility: "private",
        };
        const draftId = makeDraftId(
          `draft_agent_${digestParts([
            "private-email-draft",
            verifiedActor.device_id,
            requestId,
            account.account_id,
            JSON.stringify(parsed),
          ]).slice(0, 96)}`,
        );
        const view = this.prepareDraft(
          tx,
          draftInput,
          account,
          draftId,
          now,
        );
        return {
          draft: view.draft,
          payload: view.payload,
          ...(preparePlan === undefined
            ? {}
            : { plan: preparePlan(tx, view.draft) }),
        };
      });
    });
  }

  /**
   * private Pi 按主题或正文片段定位当前连接器下的既有本地草稿。
   *
   * 结果只在本机进程内交给管理工具；模型不会收到草稿标识或正文。
   */
  findProposedForPairedDevice(
    actor: unknown,
    input: unknown,
  ): readonly EmailDraftView[] {
    const verifiedActor = requirePairedDeviceActor(actor);
    const parsed = parseInput(privateEmailDraftTargetInputSchema, input);
    const needle = normalizedDraftSearchText(parsed.match_text);
    return runCommand(this.deps, "findDeviceEmailDrafts", () =>
      this.deps.store.read((tx) => {
        requireActivePairedDevice(tx.findDevice(verifiedActor.device_id));
        return this.findDraftMatches(tx, needle);
      }),
    );
  }

  prepareExistingPlanForPairedDevice(
    actor: unknown,
    input: unknown,
    preparePlan: (tx: DomainTransaction, draft: EmailDraft) => ActionPlan,
  ):
    | { readonly status: "not_found" }
    | { readonly status: "ambiguous"; readonly match_count: number }
    | { readonly status: "prepared"; readonly plan: ActionPlan } {
    const verifiedActor = requirePairedDeviceActor(actor);
    const { match_text } = parseInput(privateEmailDraftTargetInputSchema, input);
    const needle = normalizedDraftSearchText(match_text);
    return runCommand(this.deps, "prepareActionFromDraft", () =>
      this.deps.store.transaction((tx) => {
        requireActivePairedDevice(tx.findDevice(verifiedActor.device_id));
        const [match, ...otherMatches] = this.findDraftMatches(tx, needle);
        if (match === undefined) return { status: "not_found" };
        if (otherMatches.length > 0) {
          return { status: "ambiguous", match_count: otherMatches.length + 1 };
        }
        return { status: "prepared", plan: preparePlan(tx, match.draft) };
      }),
    );
  }

  private findDraftMatches(
    tx: DomainTransaction,
    needle: string,
  ): readonly EmailDraftView[] {
    return tx.listEmailDrafts().flatMap((draft) => {
      if (draft.preflight.connector_id !== this.connectorId) return [];
      const view = this.viewOf(tx, draft);
      const searchable = normalizedDraftSearchText(
        [view.payload.subject, view.payload.body].join(" "),
      );
      return searchable.includes(needle) ? [view] : [];
    });
  }

  /** 修订草稿：固定账户，按 expected_revision 更新并重新执行本地预检。 */
  revise(actor: unknown, input: unknown): EmailDraftView {
    requireActor(actor);
    const parsed = parseInput(emailDraftReviseInputSchema, input);
    return runCommand(this.deps, "reviseEmailDraft", () => {
      const now = this.deps.clock.now();
      assertContentSize(parsed.body, this.deps.limits);
      const payload = normalizeEmailPayload(parsed);
      const target = normalizeEmailTarget(parsed);
      const attachments = normalizeEmailAttachments(
        parsed.attachments ?? [],
      );

      return this.deps.store.transaction((tx) => {
        const existing = tx.findEmailDraft(makeDraftId(parsed.draft_id));
        if (existing === undefined) {
          throw new AppError("precondition_failed", "草稿不存在");
        }
        expectRevision(existing.revision, parsed.expected_revision);
        boundCommitment(tx, existing);
        const account = this.requireUsableAccount(tx, existing.account_id);
        if (
          !refEqual(account.subject_ref, existing.account_subject_ref) ||
          account.consent_version !== existing.consent_version
        ) {
          throw new AppError(
            "account_subject_mismatch",
            "账户主体或同意版本已变化，请新建草稿",
          );
        }

        const storedAttachments = this.storeAttachments(tx, attachments, now);
        const canonicalText = canonicalActionText({
          account_id: existing.account_id,
          account_subject_ref: existing.account_subject_ref,
          target,
          visibility: parsed.visibility,
          payload,
          attachments: storedAttachments,
        });
        const payloadRef = tx.replaceObject(
          existing.payload_ref,
          canonicalText,
          now,
        ).ref;
        for (const attachment of existing.attachments) {
          tx.deleteObject(attachment.content_ref);
        }

        const revision = advanceRevision(existing.revision);
        const next: EmailDraft = {
          ...existing,
          revision,
          target,
          visibility: parsed.visibility,
          payload_ref: payloadRef,
          payload_digest: actionDigest(canonicalText),
          attachments: storedAttachments,
          preflight: this.preflightFor(account, revision, now),
          updated_at: now,
        };
        tx.updateEmailDraft(next, existing.revision);
        appendActivity(
          this.deps,
          tx,
          now,
          "draft.revised",
          "email_draft",
          next.draft_id,
          next.revision,
          1,
        );
        this.deps.logger.info("draft.revised", {
          entity_kind: "email_draft",
          draft_id: next.draft_id,
          revision: next.revision,
          attachment_count: next.attachments.length,
        });
        this.invalidateBoundPlans(tx, next.draft_id, next.revision, now);
        return {
          draft: next,
          payload: parseCanonicalActionText(canonicalText).payload,
        };
      });
    });
  }

  /**
   * NEXT-01 切片 5：已配对设备读取草稿私密预览。
   *
   * 返回收件人、主题、正文与附件摘要；不返回账户主体引用、载荷摘要对象
   * 或附件字节。只读本地，不联系连接器。
   */
  getDevicePreview(actor: unknown, input: unknown): MobileDraftPreview {
    requirePairedDeviceActor(actor);
    const parsed = parseInput(deviceDraftInputSchema, input);
    return runCommand(this.deps, "getDeviceDraftPreview", () =>
      this.deps.store.read((tx) => {
        const draft = tx.findEmailDraft(makeDraftId(parsed.draft_id));
        if (draft === undefined) {
          throw new AppError("precondition_failed", "草稿不存在");
        }
        const verified = verifyDraftTx(tx, draft, this.connectorId);
        const payload = verified.parsed.payload;
        const boundPlans = tx.listActionPlansByDraft(draft.draft_id);
        const link = commitmentLink(tx, draft);
        return {
          draft_id: draft.draft_id,
          revision: draft.revision,
          account_id: draft.account_id,
          recipients: {
            to: payload.to,
            cc: payload.cc,
            bcc: payload.bcc,
          },
          subject: payload.subject,
          body: payload.body,
          visibility: draft.visibility,
          ...(draft.target.thread_id === undefined
            ? {}
            : { thread_id: draft.target.thread_id }),
          ...(draft.target.in_reply_to === undefined
            ? {}
            : { in_reply_to: draft.target.in_reply_to }),
          attachment_summaries: draft.attachments.map((attachment) => ({
            attachment_id: attachment.attachment_id,
            file_name: attachment.file_name,
            content_type: attachment.content_type,
            byte_length: attachment.byte_length,
            content_digest: attachment.content_digest,
          })),
          preflight: {
            checked_at: draft.preflight.checked_at,
            checked_revision: draft.preflight.checked_revision,
            account_state: draft.preflight.account_state,
            account_health: draft.preflight.account_health,
            remote_contacted: false,
          },
          bound_plans: boundPlans.map((plan) => ({
            plan_id: plan.plan_id,
            plan_revision: plan.revision,
            draft_revision: plan.draft_binding?.draft_revision ?? draft.revision,
            state: plan.execution_state,
          })),
          ...(link === undefined ? {} : { commitment: link }),
          can_bind_commitment:
            draft.commitment_id === undefined && boundPlans.length === 0,
          editable_fields: ["subject", "body"] as const,
          dispatch_calls: 0 as const,
          remote_effects: "none" as const,
        };
      }),
    );
  }

  /**
   * NEXT-04 切片 2：已配对设备读取可绑定事务候选。
   *
   * 只返回 `confirmed` / `active` / `waiting`，候选与终态事务不会出现；
   * 标题只经设备通道返回，不进入日志或普通通知。只读本地，不联系连接器。
   */
  listBindableCommitments(actor: unknown): readonly MobileCommitmentCandidate[] {
    requirePairedDeviceActor(actor);
    return runCommand(this.deps, "listMobileCommitmentCandidates", () =>
      this.deps.store.read((tx) => {
        const candidates: MobileCommitmentCandidate[] = [];
        for (const commitment of tx.listCommitments()) {
          if (
            commitment.state !== "confirmed" &&
            commitment.state !== "active" &&
            commitment.state !== "waiting"
          ) {
            continue;
          }
          candidates.push({
            commitment_id: commitment.commitment_id,
            revision: commitment.revision,
            kind: commitment.kind,
            state: commitment.state,
            title: readObjectText(tx, commitment.title_ref, ""),
            ...(commitment.due_at === undefined
              ? {}
              : { due_at: commitment.due_at }),
            updated_at: commitment.updated_at,
          });
        }
        return candidates.sort(compareCommitmentCandidates);
      }),
    );
  }

  /**
   * NEXT-04 切片 2：已配对设备把既有草稿绑定到已确认事务。
   *
   * 只允许未绑定且尚未生成任何计划（任何修订）的草稿；否则旧计划缺少
   * `commitment_unchanged` 前提，会形成绕过来源复核的路径。绑定只写来源
   * 引用，不提升 revision、不创建计划/批准/挑战，也不联系连接器。
   */
  bindCommitmentFromDevice(
    actor: unknown,
    input: unknown,
  ): MobileDraftBindResult {
    const verifiedActor = requirePairedDeviceActor(actor);
    const parsed = parseInput(deviceDraftBindInputSchema, input);
    return runCommand(this.deps, "bindDeviceDraftCommitment", () => {
      const now = this.deps.clock.now();
      return this.deps.store.transaction((tx) => {
        const existing = tx.findEmailDraft(makeDraftId(parsed.draft_id));
        if (existing === undefined) {
          throw new AppError("precondition_failed", "草稿不存在");
        }
        expectRevision(existing.revision, parsed.expected_revision);
        if (
          existing.commitment_id !== undefined ||
          existing.commitment_revision !== undefined
        ) {
          throw new AppError("precondition_failed", "草稿已绑定事务，不能改绑");
        }
        if (tx.listActionPlansByDraft(existing.draft_id).length > 0) {
          throw new AppError(
            "precondition_failed",
            "草稿已生成计划，不能补绑事务；请新建草稿",
          );
        }
        const commitment = assertCommitmentBinding(
          tx.findCommitment(makeCommitmentId(parsed.commitment_id)),
          parsed.commitment_id,
          parsed.expected_commitment_revision,
        );
        const next: EmailDraft = {
          ...existing,
          commitment_id: commitment.commitment_id,
          commitment_revision: commitment.revision,
          updated_at: now,
        };
        tx.updateEmailDraft(next, existing.revision);
        appendActivity(
          this.deps,
          tx,
          now,
          "draft.commitment_bound",
          "email_draft",
          next.draft_id,
          next.revision,
          1,
        );
        this.deps.logger.info("draft.commitment_bound", {
          entity_kind: "email_draft",
          draft_id: next.draft_id,
          revision: next.revision,
          device_id: verifiedActor.device_id,
        });
        const link = commitmentLink(tx, next);
        if (link === undefined) {
          throw new AppError("internal_error", "草稿事务绑定不完整");
        }
        return {
          draft_id: next.draft_id,
          revision: next.revision,
          commitment: link,
          dispatch_calls: 0 as const,
          remote_effects: "none" as const,
        };
      });
    });
  }

  /**
   * NEXT-01 切片 5：已配对设备修订草稿文本。
   *
   * 只替换主题与正文；收件人、目标、可见性与附件字节从台账当前修订继承。
   * 新 revision 写入后，所有绑定该草稿计划的 `issued` 批准与开放挑战在同一
   * 事务内失效；旧计划保留但派发会因来源草稿变化失败关闭。
   */
  reviseFromDevice(actor: unknown, input: unknown): MobileDraftReviseResult {
    const verifiedActor = requirePairedDeviceActor(actor);
    const parsed = parseInput(deviceDraftReviseInputSchema, input);
    return runCommand(this.deps, "reviseDeviceDraft", () => {
      const now = this.deps.clock.now();
      assertContentSize(parsed.body, this.deps.limits);
      return this.deps.store.transaction((tx) => {
        const existing = tx.findEmailDraft(makeDraftId(parsed.draft_id));
        if (existing === undefined) {
          throw new AppError("precondition_failed", "草稿不存在");
        }
        expectRevision(existing.revision, parsed.expected_revision);
        boundCommitment(tx, existing);
        const account = this.requireUsableAccount(tx, existing.account_id);
        if (
          !refEqual(account.subject_ref, existing.account_subject_ref) ||
          account.consent_version !== existing.consent_version
        ) {
          throw new AppError(
            "account_subject_mismatch",
            "账户主体或同意版本已变化，请新建草稿",
          );
        }

        // 先验证当前修订的载荷、目标与附件字节，再从已验证内容继承。
        const verified = verifyDraftTx(tx, existing, this.connectorId);
        const payload = normalizeEmailPayload({
          to: verified.parsed.payload.to,
          cc: verified.parsed.payload.cc,
          bcc: verified.parsed.payload.bcc,
          subject: parsed.subject,
          body: parsed.body,
        });
        const canonicalText = canonicalActionText({
          account_id: existing.account_id,
          account_subject_ref: existing.account_subject_ref,
          target: existing.target,
          visibility: existing.visibility,
          payload,
          attachments: existing.attachments,
        });
        const payloadRef = tx.replaceObject(
          existing.payload_ref,
          canonicalText,
          now,
        ).ref;

        const revision = advanceRevision(existing.revision);
        const next: EmailDraft = {
          ...existing,
          revision,
          payload_ref: payloadRef,
          payload_digest: actionDigest(canonicalText),
          preflight: this.preflightFor(account, revision, now),
          updated_at: now,
        };
        tx.updateEmailDraft(next, existing.revision);
        appendActivity(
          this.deps,
          tx,
          now,
          "draft.revised",
          "email_draft",
          next.draft_id,
          next.revision,
          1,
        );
        this.deps.logger.info("draft.revised", {
          entity_kind: "email_draft",
          draft_id: next.draft_id,
          revision: next.revision,
          attachment_count: next.attachments.length,
          device_id: verifiedActor.device_id,
        });
        const invalidated = this.invalidateBoundPlans(
          tx,
          next.draft_id,
          next.revision,
          now,
        );
        return {
          draft_id: next.draft_id,
          revision: next.revision,
          bound_plans: invalidated.plans,
          invalidated: {
            approvals: invalidated.approvals,
            challenges: invalidated.challenges,
          },
          dispatch_calls: 0 as const,
          remote_effects: "none" as const,
        };
      });
    });
  }

  /** 私密预览；只读本地载荷并校验摘要与附件字节，不重新联系账户。 */
  getPreview(actor: unknown, input: unknown): EmailDraftView {
    requireActor(actor);
    const parsed = parseInput(emailDraftRefInputSchema, input);
    return runCommand(this.deps, "getEmailDraftPreview", () =>
      this.deps.store.read((tx) => {
        const draft = tx.findEmailDraft(makeDraftId(parsed.draft_id));
        if (draft === undefined) {
          throw new AppError("precondition_failed", "草稿不存在");
        }
        return this.viewOf(tx, draft);
      }),
    );
  }

  /** 列表只返回计数、时间与引用；不返回主题、收件人或正文。 */
  list(actor: unknown): readonly EmailDraftSummary[] {
    requireActor(actor);
    return runCommand(this.deps, "listEmailDrafts", () =>
      this.deps.store.read((tx) =>
        tx.listEmailDrafts().map((draft) => ({
          draft_id: draft.draft_id,
          revision: draft.revision,
          account_id: draft.account_id,
          attachment_count: draft.attachments.length,
          preflight_checked_at: draft.preflight.checked_at,
          updated_at: draft.updated_at,
        })),
      ),
    );
  }

  /** 丢弃草稿：删除本地载荷与附件对象，不产生任何远端变化。 */
  discard(actor: unknown, input: unknown): EmailDraftDiscardResult {
    requireActor(actor);
    const parsed = parseInput(emailDraftDiscardInputSchema, input);
    return runCommand(this.deps, "discardEmailDraft", () => {
      const now = this.deps.clock.now();
      return this.deps.store.transaction((tx) => {
        const existing = tx.findEmailDraft(makeDraftId(parsed.draft_id));
        if (existing === undefined) {
          throw new AppError("precondition_failed", "草稿不存在");
        }
        expectRevision(existing.revision, parsed.expected_revision);
        tx.deleteObject(existing.payload_ref);
        for (const attachment of existing.attachments) {
          tx.deleteObject(attachment.content_ref);
        }
        tx.deleteEmailDraft(existing.draft_id);
        appendActivity(
          this.deps,
          tx,
          now,
          "draft.discarded",
          "email_draft",
          existing.draft_id,
          existing.revision,
          1,
        );
        this.deps.logger.info("draft.discarded", {
          entity_kind: "email_draft",
          draft_id: existing.draft_id,
          revision: existing.revision,
          attachment_count: existing.attachments.length,
        });
        return { draft_id: existing.draft_id, discarded: true } as const;
      });
    });
  }

  /**
   * 在调用方已选中账户并打开事务后写入草稿。
   *
   * 不读取连接器，不创建计划或批准。确定性草稿标识已存在时只在内容与账户
   * 仍一致的情况下复用；内容已被修改则拒绝，避免一次请求重试覆盖用户编辑。
   */
  private prepareDraft(
    tx: DomainTransaction,
    parsed: ParsedEmailDraftPrepareInput,
    account: AccountConnection,
    draftId: DraftId,
    now: string,
  ): EmailDraftView {
    assertContentSize(parsed.body, this.deps.limits);
    const payload = normalizeEmailPayload(parsed);
    const target = normalizeEmailTarget(parsed);
    const attachments = normalizeEmailAttachments(parsed.attachments ?? []);
    const commitment = boundCommitment(tx, {
      commitment_id: parsed.commitment_id,
      commitment_revision: parsed.expected_commitment_revision,
    });

    const existing = tx.findEmailDraft(draftId);
    if (existing !== undefined) {
      const verified = verifyDraftTx(tx, existing, this.connectorId);
      const canonicalText = canonicalActionText({
        account_id: account.account_id,
        account_subject_ref: account.subject_ref,
        target,
        visibility: parsed.visibility,
        payload,
        attachments: existing.attachments,
      });
      const sameAttachments = attachments.length === existing.attachments.length &&
        attachments.every((input, index) => {
          const saved = existing.attachments[index]!;
          return saved.file_name === input.file_name && saved.content_type === input.content_type &&
            saved.content_digest === input.content_digest && saved.content_encoding === input.content_encoding;
        });
      if (
        !sameAttachments ||
        existing.account_id !== account.account_id ||
        existing.visibility !== parsed.visibility ||
        existing.payload_digest !== actionDigest(canonicalText) ||
        existing.commitment_id !== commitment?.commitment_id ||
        existing.commitment_revision !== commitment?.revision
      ) {
        throw new AppError("request_id_conflict", "同一请求对应了已变化的草稿");
      }
      return { draft: existing, payload: verified.parsed.payload };
    }

    const storedAttachments = this.storeAttachments(tx, attachments, now);
    const canonicalText = canonicalActionText({
      account_id: account.account_id,
      account_subject_ref: account.subject_ref,
      target,
      visibility: parsed.visibility,
      payload,
      attachments: storedAttachments,
    });
    const payloadRef = insertPrivateObject(
      this.deps,
      tx,
      "draft_payload",
      canonicalText,
      now,
    );
    const draft: EmailDraft = {
      draft_id: draftId,
      revision: 1,
      account_id: account.account_id,
      account_subject_ref: account.subject_ref,
      target,
      visibility: parsed.visibility,
      payload_ref: payloadRef,
      payload_digest: actionDigest(canonicalText),
      canonicalization_version: ACTION_CANONICALIZATION_VERSION,
      attachments: storedAttachments,
      object_version: EMAIL_OBJECT_VERSION,
      consent_version: account.consent_version,
      preflight: this.preflightFor(account, 1, now),
      ...(commitment === undefined
        ? {}
        : {
            commitment_id: commitment.commitment_id,
            commitment_revision: commitment.revision,
          }),
      created_at: now,
      updated_at: now,
    };
    tx.insertEmailDraft(draft);
    appendActivity(
      this.deps,
      tx,
      now,
      "draft.prepared",
      "email_draft",
      draft.draft_id,
      draft.revision,
      1,
    );
    this.deps.logger.info("draft.prepared", {
      entity_kind: "email_draft",
      draft_id: draft.draft_id,
      revision: draft.revision,
      attachment_count: draft.attachments.length,
    });
    return {
      draft,
      payload: parseCanonicalActionText(canonicalText).payload,
    };
  }

  /**
   * 草稿修订后让所有绑定计划的开放批准与挑战失效。
   *
   * 计划本身不删除、不取消：旧版本仍可审计，但派发会因来源草稿 revision
   * 或摘要变化失败关闭。只处理 `issued` 状态，避免覆盖已消费/已失效记录。
   */
  private invalidateBoundPlans(
    tx: DomainTransaction,
    draftId: EmailDraft["draft_id"],
    draftRevision: number,
    now: string,
  ): {
    readonly plans: number;
    readonly approvals: number;
    readonly challenges: number;
  } {
    const plans = tx.listActionPlansByDraft(draftId);
    let approvals = 0;
    let challenges = 0;
    for (const plan of plans) {
      const approval = tx.findApprovalByPlan(plan.plan_id);
      if (approval !== undefined && approval.state === "issued") {
        tx.updateApproval({ ...approval, state: "invalidated" });
        approvals += 1;
      }
      for (const challenge of tx.listApprovalChallengesForPlan(plan.plan_id)) {
        if (challenge.state !== "issued") {
          continue;
        }
        const invalidatedRevision = advanceRevision(challenge.revision);
        tx.updateApprovalChallenge(
          {
            ...challenge,
            state: "invalidated",
            invalidated_at: now,
            revision: invalidatedRevision,
          },
          challenge.revision,
        );
        appendActivity(
          this.deps,
          tx,
          now,
          "device.challenge_invalidated",
          "approval_challenge",
          challenge.challenge_id,
          invalidatedRevision,
          1,
        );
        challenges += 1;
      }
    }
    if (approvals > 0 || challenges > 0) {
      appendActivity(
        this.deps,
        tx,
        now,
        "draft.bindings_invalidated",
        "email_draft",
        draftId,
        draftRevision,
        approvals + challenges,
      );
      this.deps.logger.info("draft.bindings_invalidated", {
        entity_kind: "email_draft",
        draft_id: draftId,
        revision: draftRevision,
        count: approvals + challenges,
      });
    }
    return { plans: plans.length, approvals, challenges };
  }

  private requireUsableAccount(
    tx: DomainTransaction,
    accountId: string,
  ): AccountConnection {
    const account = tx.findAccount(accountId);
    if (account === undefined) {
      throw new AppError("precondition_failed", "账户连接不存在");
    }
    if (account.connector_id !== this.connectorId) {
      throw new AppError("precondition_failed", "账户连接器不匹配");
    }
    return assertAccountUsable(account, account.subject_ref, account.consent_version);
  }

  private soleActiveDraftAccount(tx: DomainTransaction): AccountConnection {
    const accounts = tx.listAccounts().filter(
      (candidate) =>
        candidate.service === "email" &&
        candidate.connector_id === this.connectorId &&
        candidate.state === "active",
    );
    if (accounts.length === 0) {
      throw new AppError(
        "precondition_failed",
        "没有可用的邮箱账户，不能创建草稿",
      );
    }
    if (accounts.length > 1) {
      throw new AppError(
        "precondition_failed",
        "有多个可用邮箱账户，请先在工作台指定账户",
      );
    }
    return this.requireUsableAccount(tx, accounts[0]!.account_id);
  }

  private storeAttachments(
    tx: DomainTransaction,
    attachments: readonly NormalizedAttachment[],
    now: string,
  ): readonly EmailDraftAttachment[] {
    return attachments.map((attachment) => ({
      attachment_id: makeAttachmentId(this.deps.ids.next("attachment")),
      file_name: attachment.file_name,
      content_type: attachment.content_type,
      byte_length: attachment.byte_length,
      content_digest: attachment.content_digest,
      content_encoding: attachment.content_encoding,
      content_ref: insertPrivateObject(
        this.deps,
        tx,
        "attachment_content",
        attachment.content,
        now,
        MAX_ATTACHMENT_CONTENT_CHARS,
      ),
    }));
  }

  private preflightFor(
    account: AccountConnection,
    revision: number,
    now: string,
  ): EmailDraftPreflight {
    return {
      checked_at: now,
      checked_revision: revision,
      account_state: account.state,
      account_health: account.health,
      connector_id: account.connector_id,
      remote_contacted: false,
    };
  }

  private viewOf(tx: DomainTransaction, draft: EmailDraft): EmailDraftView {
    return {
      draft,
      payload: verifyDraftTx(tx, draft, this.connectorId).parsed.payload,
    };
  }
}

function normalizedDraftSearchText(value: string): string {
  return value
    .normalize("NFKC")
    .trim()
    .replace(/\s+/gu, " ")
    .toLocaleLowerCase("zh-CN");
}

function storedEmailMatches(
  tx: DomainTransaction,
  needle: string,
  connectorId: string,
): readonly StoredEmailMatch[] {
  return tx.listInboxItems().flatMap((item) => {
    if (item.state === "archived" || item.state === "dismissed") {
      return [];
    }
    if (item.source.source_kind !== "email") return [];
    const accountId = item.source.account_id ?? item.account_id;
    if (accountId === undefined) return [];
    const email = readStoredEmail(
      readObjectText(tx, item.content_ref, ""),
    );
    if (email === undefined) return [];
    const searchable = normalizedDraftSearchText(
      [email.subject, email.from, email.body].join(" "),
    );
    if (!searchable.includes(needle)) return [];
    const account = tx.findAccount(accountId);
    if (account?.service !== "email" || account.connector_id !== connectorId) return [];
    return [{
      email,
      inbox_item_id: item.inbox_item_id,
      inbox_item_revision: item.revision,
      account_id: accountId,
      content_ref: item.content_ref,
    }];
  });
}

function replySenderAddress(from: string): string | undefined {
  const trimmed = from.trim();
  const bracketed = /<([^<>]+)>/u.exec(trimmed)?.[1]?.trim();
  return normalizeMailboxAddress(bracketed ?? trimmed);
}

function normalizeMailboxAddress(value: string): string | undefined {
  const address = value.trim().toLowerCase();
  return address.includes("@") && !/[\s,;<>]/u.test(address)
    ? address
    : undefined;
}

function replyRecipients(
  source: {
    readonly from: string;
    readonly to: readonly string[];
    readonly cc: readonly string[];
  },
  audience: "sender" | "all",
  ownAddress: string,
): { readonly to: string[]; readonly cc: string[] } {
  const sender = replySenderAddress(source.from);
  if (sender === undefined) {
    throw new AppError("precondition_failed", "原邮件发件人无法解析");
  }
  if (audience === "sender") return { to: [sender], cc: [] };
  const own = replySenderAddress(ownAddress);
  const cc = [...new Set([...source.to, ...source.cc])]
    .flatMap((address) => {
      const normalized = normalizeMailboxAddress(address);
      return normalized === undefined ||
          normalized === sender ||
          normalized === own
        ? []
        : [normalized];
    })
    .slice(0, 32);
  return { to: [sender], cc };
}

function replySubject(subject: string): string {
  if (/^re\s*:/iu.test(subject)) return subject;
  const prefixed = `Re: ${subject}`;
  return prefixed.length <= 998 ? prefixed : subject;
}

function quotedReplyBody(
  source: StoredEmailContent,
  body: string,
  attachmentCount: number,
): string {
  const attribution = source.date === undefined
    ? `${source.from} wrote:`
    : `On ${source.date}, ${source.from} wrote:`;
  return [
    body,
    "",
    attribution,
    ...source.body
      .split(/\r?\n/u)
      .map((line) => `> ${line}`),
    ...(attachmentCount === source.attachments.length
      ? []
      : [attachmentCount > 0 ? "> 本次回复仅附上选中的原始附件。"
        : `> 原始附件未包含在回复中：${source.attachments.join(", ")}`]),
  ].join("\n");
}

function forwardSubject(subject: string): string {
  if (/^fwd?\s*:/iu.test(subject)) return subject;
  const prefixed = `Fwd: ${subject}`;
  return prefixed.length <= 998 ? prefixed : subject;
}

function forwardedEmailBody(
  source: StoredEmailContent,
  note: string | undefined,
  attachmentCount: number,
): string {
  return [
    ...(note === undefined ? [] : [note, ""]),
    "---------- 转发邮件 ----------",
    `From: ${source.from}`,
    ...(source.date === undefined ? [] : [`Date: ${source.date}`]),
    ...(source.to.length === 0 ? [] : [`To: ${source.to.join(", ")}`]),
    ...(source.cc.length === 0 ? [] : [`Cc: ${source.cc.join(", ")}`]),
    `Subject: ${source.subject}`,
    ...(attachmentCount === source.attachments.length
      ? []
      : [attachmentCount > 0 ? "本次转发仅附上选中的原始附件。"
        : `原始附件未随本次转发：${source.attachments.join(", ")}`]),
    "",
    source.body,
  ].join("\n");
}
