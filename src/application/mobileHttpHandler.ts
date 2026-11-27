/**
 * 手机私密工作台 HTTP 路由核心（M1-b-6）。
 *
 * 只处理标准 Request/Response，不创建监听或 TLS。所有认证、CSRF 与
 * 私密载荷访问都经 MobileHttpBoundary / 既有设备服务；这里不复制规则。
 */

import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { AppError, isAppError, safeErrorView } from "../contracts/errors.js";
import type { FinalPreview } from "../contracts/finalPreview.js";
import { isEntityId, isRequestId, makeDeviceId } from "../contracts/ids.js";
import type {
  ActionLedgerKind,
  CrossLedgerMaintenanceView,
  LedgerLinkResult,
  LedgerNotificationRetryResult,
  LedgerReconcileResult,
} from "../contracts/maintenance.js";
import type { MobileSessionContext } from "../contracts/mobileHttp.js";
import {
  MOBILE_AGENT_IMAGE_MIME_TYPES,
  MOBILE_AGENT_MAX_FILE_BYTES,
  MOBILE_AGENT_MAX_FILES,
  MOBILE_AGENT_MAX_IMAGES,
  MOBILE_AGENT_MAX_IMAGE_BYTES,
  MOBILE_AGENT_MAX_OUTPUTS,
  MOBILE_AGENT_MAX_TOTAL_FILE_BYTES,
  MOBILE_AGENT_MAX_TOTAL_IMAGE_BYTES,
  MOBILE_AGENT_REQUEST_MAX_CHARS,
  type MobileAgentFileInput,
  type MobileAgentImageInput,
  type MobileAgentImageMimeType,
  type MobileAgentRequestView,
} from "../contracts/mobile.js";
import { MOBILE_SECURITY_HEADERS, MOBILE_SPEECH_NEXT_HEADER, MOBILE_VOICE_TRANSCRIPTION_PATH, matchMobileCloudDraftCreatePath, matchMobileFactPath, mobileCloudDraftCreatePath, mobileEmailLedgerPagePath } from "../contracts/mobileHttp.js";
import { MOBILE_VOICE_DURATION_MS } from "../contracts/privateAudio.js";
import {
  LOCAL_REVIEW_PERIODS,
  LOCAL_REVIEW_PURPOSES,
  type LocalReviewPeriod,
  type LocalReviewPurpose,
  type LocalReviewView,
} from "../contracts/review.js";
import { localReviewWindow } from "../domain/reviewSchedule.js";
import { pairedDeviceActor, type ApplicationDeps } from "./support.js";
import { MOBILE_COURSE_UPLOAD_PATH, type CourseUploadDeviceService } from "./courseUploadDeviceService.js";
import type { CloudDocumentService } from "./cloudDocumentService.js";
import type { ConversationReadService } from "./conversationReadService.js";
import type { DeviceApprovalService } from "./deviceApprovalService.js";
import type { EmailDraftService } from "./emailDraftService.js";
import type { StoredEmailAttachmentService } from "./storedEmailAttachmentService.js";
import type { FactService } from "./factService.js";
import type { InboxService } from "./inboxService.js";
import type { CommitmentService } from "./commitmentService.js";
import type { MobileHttpBoundary } from "./mobileHttpBoundary.js";
import {
  MOBILE_WEB_APP_ICON_PATH,
  MOBILE_WEB_APP_ICON_SVG,
  MOBILE_WEB_APP_MANIFEST_JSON,
  MOBILE_WEB_APP_MANIFEST_PATH,
} from "./mobileWebApp.js";
import type { ReviewService } from "./reviewService.js";
import type { ImprovementCandidateService } from "./improvementCandidateService.js";
import type { ExtensionActivationService } from "./extensionActivationService.js";
import type { ExtensionAcceptanceService } from "./extensionAcceptanceService.js";
import type { ExtensionChangeService } from "./extensionChangeService.js";
import type { EmailVariantService } from "./emailVariantService.js";
import type { CloudDraftService } from "./cloudDraftService.js";
import type { CloudDraftCreateService } from "./cloudDraftCreateService.js";
import type { WebAuthnLoginService } from "./webAuthnLoginService.js";
import type { TailscalePeer } from "./tailscaleDeviceCredential.js";
import type { TailscaleMobileAccess } from "./tailscaleMobileAccess.js";
import { pageSuggestionPrompts, suggestionPromptQuerySchema, type ProactiveSuggestionService } from "./proactiveSuggestionService.js";
import type {
  MobileAgentRequestAccess,
  MobileAgentRequestStreamEvent,
} from "../ports/mobileAgentRequest.js";
import type { MobilePublicModelAccess } from "../ports/mobilePublicModels.js";
import type { PrivatePdfInput, PrivatePdfPreview, PrivatePdfRangeSource } from "../ports/privatePdfReader.js";
import type { PrivatePcFileRange, PrivatePcFileSource } from "../ports/privatePcFiles.js";
import type { PrivateAudioTranscriber } from "../ports/privateAudioTranscriber.js";
import type { RenderPrivateSpeech } from "../ports/privateSpeechRenderer.js";
import { mobileSpeechSegments } from "./mobileSpeechSegments.js";
import type { MobileAgentRangedFile } from "../ports/mobileAgentRequest.js";
import type {
  PrivateArchiveInput,
  PrivateArchiveReader,
} from "../ports/privateArchiveReader.js";
import { MOBILE_UPLOAD_CHUNK_BYTES } from "../contracts/mobileUploads.js";
import { z } from "zod";
import type { ReadPrivateWorkbookWindow } from "../ports/privateOfficeReader.js";
import {
  MOBILE_FILE_PREVIEW_HEADERS,
  agentModelSettingsControl,
  mobileHtmlResponse,
  renderMobileCourseSubmissionPlanPage,
  renderMobileCourseUploadPage,
  renderMobileConversationsPage,
  renderMobileDocumentsPage,
  renderMobileAgentPage,
  renderMobileAgentRetryPage,
  renderMobileAgentContinuationPage,
  renderMobileAgentHistoryPage,
  renderMobileAgentGroupMessagePage,
  renderMobileAgentRequestPage,
  renderMobileAgentResults,
  renderMobileDelegationCards,
  renderMobileDelegationSourcePage,
  renderMobileProposalsPage,
  renderMobileProactiveProposalPage,
  renderMobileProactiveUnavailablePage,
  renderMobilePublicModelQuota,
  renderMobileAgentThreadPage,
  renderMobileAgentOutputImagePreview,
  renderMobileArchivePreview,
  renderMobileMarkdownPreview,
  renderMobileOfficePreview,
  renderMobilePcFileUnavailablePage,
  renderMobilePdfPreview,
  renderMobileTextPreview,
  renderMobileDelimitedPreview,
  renderMobileDraftPage,
  renderMobileHomePage,
  renderMobileInboxDetailPage,
  renderMobileLedgerPage,
  renderMobileLoginPage,
  renderMobileMessagePlanPage,
  renderMobilePlanPage,
  renderMobilePlanUpdate,
  renderMobileExtensionPage,
  renderMobileExtensionTaskPage,
  renderMobileExtensionAcceptancePage,
  renderMobileExtensionChangeListPage,
  renderMobileExtensionChangePage,
  renderMobileEmailVariantPage,
  renderMobileFactPage,
  renderMobileCloudDraftPage,
  renderMobileCloudDraftCreatePage,
  renderMobileExtensionRecoveryPage,
  renderMobileImprovementListPage,
  renderMobileImprovementPage,
  renderMobileReviewPage,
  renderMobileSocialPlanPage,
  renderMobileSettingsPage,
} from "./mobilePage.js";
import type { PersonalAgentCapabilitiesService } from "./personalAgentCapabilitiesService.js";
import {
  isMobileMarkdownFile,
  renderMobileMarkdown,
  renderMobileMarkdownStreaming,
} from "./mobileMarkdown.js";
import {
  MOBILE_APP_CACHE_CONTROL,
  MOBILE_APP_SCRIPT,
  MOBILE_APP_SCRIPT_ETAG,
  MOBILE_AGENT_REQUEST_VIEW_VALUE,
  MOBILE_INLINE_PLAN_VIEWS,
  MOBILE_VIEW_HEADER,
} from "./mobileAppScript.js";
import {
  mobileAgentFileMimeType,
  mobileAgentAudioFormat,
  mobileAgentOfficeMimeType,
  mobileAgentPreviewKind,
  canPreviewMobileArchiveEntry,
  officeFormat,
  sanitizeMobileAgentFileName,
} from "./mobileAgentAttachments.js";
import { delimitedPreviewPosition, delimitedSeparator, readDelimitedPreview } from "./mobileDelimitedPreview.js";
import { readTextPreviewPrefix } from "./privateTextWindow.js";

const MAX_JSON_BYTES = 256 * 1024;
const MAX_AGENT_FORM_BYTES =
  MOBILE_AGENT_MAX_TOTAL_IMAGE_BYTES +
  MOBILE_AGENT_MAX_TOTAL_FILE_BYTES +
  512 * 1024;
const MOBILE_TEXT_PREVIEW_MAX_BYTES = 64 * 1024;

function rangedTextPrefix(
  file: MobileAgentRangedFile,
  requestedEnd: number,
) {
  const end = Math.min(file.byte_length, requestedEnd);
  const readEnd = Math.min(file.byte_length, end + 3);
  const bytes = Buffer.allocUnsafe(readEnd);
  for (let offset = 0; offset < readEnd; offset += 256 * 1024) {
    const next = Math.min(offset + 256 * 1024, readEnd);
    const chunk = file.read(offset, next);
    if (chunk.byteLength !== next - offset) {
      throw new AppError("precondition_failed");
    }
    bytes.set(chunk, offset);
  }
  return readTextPreviewPrefix(bytes, end);
}

function markdownPreviewOffset(query: URLSearchParams, totalBytes: number): number {
  if (query.size !== 1 || !query.has("offset")) throw new AppError("invalid_request");
  const value = query.get("offset");
  const offset = value === null ? Number.NaN : Number(value);
  if (!Number.isSafeInteger(offset) || offset < 1 || offset >= totalBytes) {
    throw new AppError("invalid_request");
  }
  return offset;
}
const DEFAULT_JSON_READ_DEADLINE_MS = 5_000;
const MAX_JSON_READ_DEADLINE_MS = 30_000;

export interface MobileHttpHandlerOptions {
  readonly http: MobileHttpBoundary;
  readonly login: WebAuthnLoginService;
  readonly tailscale?: TailscaleMobileAccess | undefined;
  /** NEXT-06 切片 3：回顾窗口由注入时钟派生，不依赖墙钟。 */
  readonly clock: ApplicationDeps["clock"];
  readonly deviceApprovals: DeviceApprovalService;
  readonly emailPreviewOnly?: boolean | undefined;
  readonly courseUpload?: CourseUploadDeviceService | undefined;
  /** NEXT-01 切片 5：已配对设备的草稿文本修订；不产生远端效果。 */
  readonly drafts: EmailDraftService;
  /** 日常事务整理：已配对设备读取来源并在本机确认候选。 */
  readonly inbox?: InboxService | undefined;
  readonly emailAttachments?: StoredEmailAttachmentService | undefined;
  readonly commitments?: CommitmentService | undefined;
  /** 已配对手机读取并确认或忽略 Pi 提出的事实候选。 */
  readonly facts?: FactService | undefined;
  /** 手机台账访问：只读投影、深链与查询式核对；不授予批准或派发。 */
  readonly ledger: MobileLedgerAccess;
  /** NEXT-06 切片 3：确定性回顾读取；手机端不新增写入口。 */
  readonly review: ReviewService;
  /** 统一的「问 Pi」入口。 */
  readonly agentRequests?: MobileAgentRequestAccess | undefined;
  readonly observeAgentStream?: ((requestId: string, phase: "open" | MobileAgentRequestStreamEvent["type"]) => void) | undefined;
  /** Read-only diagnostics for the separate public model runtime. */
  readonly publicModels?: MobilePublicModelAccess | undefined;
  readonly pdfPreview?: PrivatePdfPreview | undefined;
  readonly privatePcFiles?: PrivatePcFileSource | undefined;
  readonly openLocalPcFile?: ((path: string, version: string) => PrivatePcFileRange) | undefined;
  readonly privateWorkbookPreview?: ReadPrivateWorkbookWindow | undefined;
  readonly privateArchive?: PrivateArchiveReader | undefined;
  readonly transcribeVoice?: PrivateAudioTranscriber | undefined;
  readonly renderReplySpeech?: RenderPrivateSpeech | undefined;
  /** Pi 调研具体事项后产生的待批准提案；缺省时不显示主动入口。 */
  readonly proactiveSuggestions?: ProactiveSuggestionService | undefined;
  /** LATER-01：已配对手机的合成改进候选只读查看；不授予批准/决定权。 */
  readonly improvementCandidates?: ImprovementCandidateService | undefined;
  readonly improvementReview?: Pick<ImprovementCandidateService, "listForDevice" | "reviewForDevice"> | undefined;
  /** LATER-03 切片 5：已配对手机的扩展槽位与恢复核对只读查看。 */
  readonly extensionActivations?: ExtensionActivationService | undefined;
  /** LATER-04：已配对手机的 B 级验收只读查看；手机不能记录验收。 */
  readonly extensionAcceptances?: ExtensionAcceptanceService | undefined;
  /** LATER-04：已配对手机的 C 级变更只读预览；手机不能批准或部署。 */
  readonly extensionChanges?: ExtensionChangeService | undefined;
  /** LATER-05：已配对手机的邮件变体只读查看；手机不能创建或派发。 */
  readonly emailVariants?: EmailVariantService | undefined;
  /** LATER-05 切片 5：已配对手机的云草稿映射只读查看；手机不能写远端。 */
  readonly cloudDrafts?: CloudDraftService | undefined;
  readonly cloudDraftCreate?: CloudDraftCreateService | undefined;
  /** 单篇云文档预览与显式加入收集箱；缺省时不显示入口。 */
  readonly cloudDocuments?: CloudDocumentService | undefined;
  /** 指定会话与时间窗的只读预览；缺省时不显示入口。 */
  readonly conversations?: ConversationReadService | undefined;
  /** 已配对设备可读取本机装配状态；不含端点、账户或凭据。 */
  readonly capabilities?: Pick<PersonalAgentCapabilitiesService, "snapshotForDevice"> | undefined;
  /** 请求体读取期限；默认 5 秒，允许 1 毫秒–30 秒。 */
  readonly jsonReadDeadlineMs?: number | undefined;
}

/** 手机端台账窄接口，由宿主组合根注入。 */
export interface MobileLedgerAccess {
  view(actor: unknown): CrossLedgerMaintenanceView;
  resolve(actor: unknown, input: unknown): LedgerLinkResult;
  reconcile(actor: unknown, input: unknown): Promise<LedgerReconcileResult>;
  /** 只重送同一低敏通知；服务端按台账主键定位 Delivery，不改业务动作。 */
  retryNotification(
    actor: unknown,
    input: unknown,
  ): Promise<LedgerNotificationRetryResult>;
  /** 按真实台账主键读取只读行动卡；深链引用先经 `resolve` 映射。 */
  preview(actor: unknown, input: unknown): FinalPreview;
}

/**
 * 将同一私有运行的即时事件编码为同源 SSE。
 *
 * 设备与请求归属在开始响应前由 `subscribe` 同步核对；增量文本不缓存到
 * HTTP 层。连接结束时只取消订阅，不停止 Pi。浏览器重连会重新取得内存
 * 快照，宿主重启后则由持久请求视图直接给出终态。
 */
function mobileAgentEventResponse(
  request: Request,
  agentRequests: Pick<MobileAgentRequestAccess, "subscribe">,
  actor: unknown,
  requestId: string,
  authorize: () => void,
  doneResultsHtml: (request: Extract<
    MobileAgentRequestStreamEvent,
    { type: "done" }
  >["request"]) => string,
  observe: MobileHttpHandlerOptions["observeAgentStream"],
): Response {
  const encoder = new TextEncoder();
  const keepalive = encoder.encode(": keepalive\n\n");
  let dispose: () => void = () => undefined;

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let unsubscribe: () => void = () => undefined;
      let heartbeat: ReturnType<typeof setInterval> | undefined;
      let closed = false;
      let sentFirstEvent = false;
      let sentText = false;

      const abort = (): void => {
        dispose();
        controller.error(new Error("agent_stream_closed"));
      };
      dispose = () => {
        if (closed) return;
        closed = true;
        clearInterval(heartbeat);
        request.signal.removeEventListener("abort", abort);
        unsubscribe();
      };
      const stillAuthorized = (): boolean => {
        try {
          authorize();
          return true;
        } catch {
          abort();
          return false;
        }
      };
      const send = (event: MobileAgentRequestStreamEvent): void => {
        if (closed || (sentFirstEvent && !stillAuthorized())) return;
        // A stalled reader can reconnect for the latest snapshot.
        if ((controller.desiredSize ?? 0) <= 0) {
          abort();
          return;
        }
        const payload = event.type === "done" &&
            event.request.state === "settled" &&
            event.request.forgotten !== true
          ? { ...event, results_html: doneResultsHtml(event.request) }
          : event;
        controller.enqueue(encoder.encode(
          `id: ${event.sequence}\ndata: ${JSON.stringify(payload)}\n\n`,
        ));
        if (observe !== undefined) {
          if (!sentFirstEvent) observe(requestId, "open");
          if (!sentText) {
            const text = event.type === "delta" ? event.delta : event.type === "snapshot" ? event.text : event.request.response;
            if (text?.trim()) {
              sentText = true;
              observe(requestId, event.type);
            }
          }
        }
        sentFirstEvent = true;
        if (event.type === "done") {
          dispose();
          controller.close();
        }
      };
      unsubscribe = agentRequests.subscribe(actor, requestId, send);
      if (closed) {
        unsubscribe();
        return;
      }
      if (request.signal.aborted) {
        abort();
        return;
      }
      request.signal.addEventListener("abort", abort, { once: true });
      // The HTTPS socket's idle deadline is 10 seconds.
      heartbeat = setInterval(() => {
        if (stillAuthorized() && (controller.desiredSize ?? 0) > 0) {
          controller.enqueue(keepalive);
        }
      }, 5_000);
      heartbeat.unref();
    },
    cancel() {
      dispose();
    },
  }, new ByteLengthQueuingStrategy({ highWaterMark: 256 * 1024 }));

  const headers = new Headers(MOBILE_SECURITY_HEADERS);
  headers.set("Content-Type", "text/event-stream; charset=utf-8");
  headers.set("X-Accel-Buffering", "no");
  return new Response(stream, { status: 200, headers });
}

function json(
  body: unknown,
  status = 200,
  setCookie?: string | undefined,
): Response {
  const headers = new Headers(MOBILE_SECURITY_HEADERS);
  headers.set("Content-Type", "application/json; charset=utf-8");
  if (setCookie !== undefined) {
    headers.append("Set-Cookie", setCookie);
  }
  return new Response(JSON.stringify(body), { status, headers });
}

function agentAcceptanceResponse(
  request: Request,
  view: MobileAgentRequestView,
  csrfToken: string,
  agentRequests: MobileAgentRequestAccess,
  speechEnabled: boolean,
): Response {
  if (request.headers.get(MOBILE_VIEW_HEADER) !== MOBILE_AGENT_REQUEST_VIEW_VALUE) {
    return json({ request: view });
  }
  return json({
    request: view,
    request_html: renderMobileAgentRequestPage(
      view,
      agentRequests.newRequestId(),
      csrfToken,
      agentRequests.modelOptions(),
      agentRequests.modelConfigRevision(),
      "fragment",
      "",
      speechEnabled,
    ),
  });
}

function imageResponse(image: MobileAgentImageInput, head: boolean): Response {
  const headers = new Headers(MOBILE_SECURITY_HEADERS);
  headers.set("Content-Type", image.mime_type);
  headers.set("Content-Length", String(Buffer.byteLength(image.data, "base64")));
  return new Response(head ? null : Buffer.from(image.data, "base64"), {
    status: 200,
    headers,
  });
}

function contentDisposition(
  disposition: "inline" | "attachment",
  name: string,
): string {
  const encoded = encodeURIComponent(name).replace(
    /['()*]/gu,
    (character) =>
      `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `${disposition}; filename="download"; filename*=UTF-8''${encoded}`;
}

interface SingleByteRange {
  readonly start: number;
  readonly end: number;
}

function singleByteRange(
  header: string | null,
  byteLength: number,
): SingleByteRange | "unsatisfiable" | undefined {
  if (header === null) return undefined;
  const match = header.match(/^bytes=(\d*)-(\d*)$/u);
  if (match === null || (match[1] === "" && match[2] === "")) {
    return undefined;
  }
  if (byteLength === 0) return "unsatisfiable";
  if (match[1] === "") {
    const suffixLength = Number(match[2]);
    if (!Number.isSafeInteger(suffixLength) || suffixLength <= 0) return undefined;
    return {
      start: Math.max(0, byteLength - suffixLength),
      end: byteLength - 1,
    };
  }
  const start = Number(match[1]);
  const requestedEnd = match[2] === "" ? undefined : Number(match[2]);
  if (
    !Number.isSafeInteger(start) ||
    (requestedEnd !== undefined && (!Number.isSafeInteger(requestedEnd) || requestedEnd < start))
  ) {
    return undefined;
  }
  if (start >= byteLength) return "unsatisfiable";
  return { start, end: Math.min(requestedEnd ?? byteLength - 1, byteLength - 1) };
}

function mobileFileResponse(
  request: Request,
  file: MobileAgentFileInput & { readonly kind?: "file" | "image" },
  verifySession: () => void,
): Response {
  const previewKind = mobileAgentPreviewKind(file.name, file.mime_type);
  const inline = previewKind !== "download" && previewKind !== "office" &&
    previewKind !== "archive";
  const contentType =
    previewKind === "text"
      ? "text/plain; charset=utf-8"
      : previewKind === "pdf"
        ? "application/pdf"
        : previewKind === "image"
          ? file.mime_type
          : previewKind === "audio" || previewKind === "video"
            ? file.mime_type
            : previewKind === "archive"
              ? "application/zip"
              : mobileAgentOfficeMimeType(file.name, file.mime_type) ?? "application/octet-stream";
  const bytes = Buffer.from(file.data, "base64");
  return rangeFileResponse(request, {
    byte_length: bytes.byteLength,
    read: (start, end) => bytes.subarray(start, end),
  }, file.name, contentType, verifySession, inline ? "inline" : "attachment", createHash("sha256").update(bytes).digest("hex"));
}

function rangeFileResponse(
  request: Request, file: PrivatePdfRangeSource & { verify?(): void; close?(): void },
  name: string, mimeType: string, verifySession: () => void, disposition: "attachment" | "inline",
  representationVersion?: string,
): Response {
  const headers = new Headers(MOBILE_SECURITY_HEADERS);
  headers.set("Content-Type", mimeType);
  headers.set("Content-Disposition", contentDisposition(disposition, name));
  headers.set("Accept-Ranges", "bytes");
  const length = file.byte_length;
  const etag = representationVersion === undefined ? undefined : `"${createHash("sha256").update(JSON.stringify([
    new URL(request.url).pathname, name, mimeType, length, representationVersion,
  ])).digest("base64url")}"`;
  if (etag !== undefined) headers.set("ETag", etag);
  if (request.method === "HEAD") {
    file.close?.();
    headers.set("Content-Length", String(length));
    return new Response(null, { status: 200, headers });
  }
  const ifRange = request.headers.get("if-range");
  const range = ifRange === null || ifRange === etag ? singleByteRange(request.headers.get("range"), length) : undefined;
  if (range === "unsatisfiable") {
    file.close?.();
    headers.set("Content-Range", `bytes */${length}`);
    headers.set("Content-Length", "0");
    return new Response(null, { status: 416, headers });
  }
  if (length === 0) {
    file.close?.();
    headers.set("Content-Length", "0");
    return new Response(null, { status: 200, headers });
  }
  let offset = range?.start ?? 0;
  const end = range === undefined ? length : range.end + 1;
  headers.set("Content-Length", String(end - offset));
  if (range !== undefined) headers.set("Content-Range", `bytes ${range.start}-${range.end}/${length}`);
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      try {
        verifySession();
        file.verify?.();
        const next = Math.min(offset + 256 * 1024, end);
        const bytes = file.read(offset, next);
        file.verify?.();
        controller.enqueue(bytes);
        offset = next;
      } catch (error) {
        file.close?.();
        controller.error(error);
        return;
      }
      if (offset === end) {
        file.close?.();
        controller.close();
      }
    },
    cancel() { file.close?.(); },
  });
  return new Response(body, { status: range === undefined ? 200 : 206, headers });
}

/**
 * NEXT-01 切片 6：`If-None-Match` 弱比较（RFC 9110 §13.1.2）。
 *
 * 只支持 GET 路由；`*`、弱标签 `W/` 与逗号列表都按同一条目处理。
 * 解析失败或格式异常只是不命中，仍返回完整脚本，不报错。
 */
function ifNoneMatchHits(header: string | null, etag: string): boolean {
  if (header === null) {
    return false;
  }
  return header.split(",").some((entry) => {
    const tag = entry.trim();
    if (tag === "*") {
      return true;
    }
    const opaque = tag.startsWith("W/") ? tag.slice(2) : tag;
    return opaque === etag;
  });
}

/** 公开静态脚本：允许缓存但必须回源校验，且内容摘要进入 SRI。 */
function mobileAppScriptResponse(request: Request): Response {
  const headers = new Headers({
    "Content-Type": "text/javascript; charset=utf-8",
    "Cache-Control": MOBILE_APP_CACHE_CONTROL,
    ETag: MOBILE_APP_SCRIPT_ETAG,
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
  });
  if (ifNoneMatchHits(request.headers.get("if-none-match"), MOBILE_APP_SCRIPT_ETAG)) {
    return new Response(null, { status: 304, headers });
  }
  return new Response(MOBILE_APP_SCRIPT, { status: 200, headers });
}

function statusFor(code: string): number {
  switch (code) {
    case "unauthenticated":
      return 401;
    case "forbidden":
    case "actor_mismatch":
    case "origin_mismatch":
    case "account_subject_mismatch":
    case "device_unpaired":
    case "device_frozen":
    case "device_revoked":
    case "device_key_missing":
    case "scope_denied":
      return 403;
    case "reauth_required":
    case "account_expired":
      return 401;
    case "invalid_request":
      return 400;
    case "payload_too_large":
      return 413;
    case "deadline_exceeded":
      return 408;
    case "revision_conflict":
    case "request_id_conflict":
    case "precondition_failed":
    case "semantic_output_invalid":
    case "challenge_consumed":
    case "challenge_invalidated":
    case "action_already_dispatched":
    case "stale_assertion":
    case "stale_approval":
    case "approval_consumed":
    case "approval_invalidated":
    case "payload_digest_mismatch":
    case "object_version_conflict":
    case "account_revoked":
      return 409;
    case "challenge_expired":
    case "action_expired":
    case "approval_expired":
    case "delivery_expired":
      return 410;
    case "capacity_exceeded":
      return 429;
    case "connector_response_invalid":
      return 502;
    case "connector_unavailable":
      return 503;
    default:
      return 500;
  }
}

/**
 * 按块累计读取正文，超过上限立即取消；同时施加读取期限，避免不结束的
 * 流长期占用请求。声明长度只用于快速拒绝，不作为已读字节的信任来源。
 */
async function readBodyCapped(
  request: Request,
  deadlineMs: number,
  maxBytes: number,
): Promise<Uint8Array> {
  const stream = request.body;
  if (stream === null) {
    return new Uint8Array(0);
  }
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new AppError("deadline_exceeded", "请求正文读取超时")),
      deadlineMs,
    );
  });
  try {
    for (;;) {
      const { done, value } = await Promise.race([reader.read(), expired]);
      if (done) {
        break;
      }
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new AppError("payload_too_large");
      }
      chunks.push(value);
    }
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    if (error instanceof AppError) {
      throw error;
    }
    throw new AppError("invalid_request", "请求正文读取失败");
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
    reader.releaseLock();
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

async function readJson(request: Request, deadlineMs: number): Promise<unknown> {
  const contentType = request.headers.get("content-type");
  if (
    contentType === null ||
    contentType.split(";")[0]?.trim().toLowerCase() !== "application/json"
  ) {
    throw new AppError("invalid_request", "请求必须是 application/json");
  }
  const declared = request.headers.get("content-length");
  if (declared !== null) {
    const length = Number(declared);
    if (!Number.isSafeInteger(length) || length < 0) {
      throw new AppError("invalid_request", "Content-Length 无效");
    }
    if (length > MAX_JSON_BYTES) {
      throw new AppError("payload_too_large");
    }
  }
  const bytes = await readBodyCapped(request, deadlineMs, MAX_JSON_BYTES);
  if (bytes.byteLength > MAX_JSON_BYTES) {
    throw new AppError("payload_too_large");
  }
  const text = new TextDecoder("utf-8").decode(bytes);
  try {
    return JSON.parse(text);
  } catch {
    throw new AppError("invalid_request", "请求 JSON 无效");
  }
}

function assertFormLength(request: Request): void {
  const declared = request.headers.get("content-length");
  if (declared === null) return;
  const length = Number(declared);
  if (!Number.isSafeInteger(length) || length < 0) {
    throw new AppError("invalid_request", "Content-Length 无效");
  }
  if (length > MAX_AGENT_FORM_BYTES) {
    throw new AppError("payload_too_large");
  }
}

async function readAgentFormData(
  request: Request,
  deadlineMs: number,
): Promise<unknown> {
  const contentType = request.headers.get("content-type");
  if (
    contentType === null ||
    contentType.split(";")[0]?.trim().toLowerCase() !== "multipart/form-data"
  ) {
    return readJson(request, deadlineMs);
  }
  assertFormLength(request);
  const bytes = await readBodyCapped(
    request,
    deadlineMs,
    MAX_AGENT_FORM_BYTES,
  );
  let form: FormData;
  try {
    form = await new Response(bytes, {
      headers: { "content-type": contentType },
    }).formData();
  } catch {
    throw new AppError("invalid_request", "请求表单无效");
  }
  const requestId = form.get("request_id");
  const input = form.get("input");
  const parentRequestId = form.get("parent_request_id");
  const branchFromRequestId = form.get("branch_from_request_id");
  const reuseAttachmentsFrom = form.get("reuse_attachments_from");
  const modelId = form.get("model_id");
  const thinkingLevel = form.get("thinking_level");
  const modelConfigRevision = form.get("model_config_revision");
  if (typeof requestId !== "string" || typeof input !== "string") {
    throw new AppError("invalid_request", "请求字段不完整");
  }
  if (reuseAttachmentsFrom !== null && typeof reuseAttachmentsFrom !== "string") {
    throw new AppError("invalid_request", "原附件引用无效");
  }
  if (
    branchFromRequestId !== null &&
    typeof branchFromRequestId !== "string"
  ) {
    throw new AppError("invalid_request", "重试轮次无效");
  }
  if (
    (modelId !== null && typeof modelId !== "string") ||
    (thinkingLevel !== null && typeof thinkingLevel !== "string") ||
    (modelConfigRevision !== null && typeof modelConfigRevision !== "string")
  ) {
    throw new AppError("invalid_request", "模型设置字段无效");
  }
  const imageEntries = form.getAll("images");
  if (imageEntries.length > MOBILE_AGENT_MAX_IMAGES) {
    throw new AppError("payload_too_large", "图片数量超过上限");
  }
  const images: MobileAgentImageInput[] = [];
  let totalBytes = 0;
  for (const entry of imageEntries) {
    if (typeof entry === "string") {
      throw new AppError("invalid_request", "图片字段无效");
    }
    if (
      !MOBILE_AGENT_IMAGE_MIME_TYPES.includes(
        entry.type as MobileAgentImageMimeType,
      )
    ) {
      throw new AppError("invalid_request", "图片格式不受支持");
    }
    if (entry.size < 1 || entry.size > MOBILE_AGENT_MAX_IMAGE_BYTES) {
      throw new AppError("payload_too_large", "单张图片超过上限");
    }
    totalBytes += entry.size;
    if (totalBytes > MOBILE_AGENT_MAX_TOTAL_IMAGE_BYTES) {
      throw new AppError("payload_too_large", "图片总量超过上限");
    }
    images.push({
      mime_type: entry.type as MobileAgentImageMimeType,
      data: Buffer.from(await entry.arrayBuffer()).toString("base64"),
    });
  }
  const fileEntries = form.getAll("files");
  if (fileEntries.length > MOBILE_AGENT_MAX_FILES) {
    throw new AppError("payload_too_large", "文件数量超过上限");
  }
  const files: MobileAgentFileInput[] = [];
  let totalFileBytes = 0;
  for (const entry of fileEntries) {
    if (typeof entry === "string") {
      throw new AppError("invalid_request", "文件字段无效");
    }
    const name = sanitizeMobileAgentFileName(entry.name);
    const declaredMimeType = entry.type.toLowerCase();
    const mimeType = declaredMimeType.length === 0 ||
        declaredMimeType === "application/octet-stream"
      ? mobileAgentFileMimeType(name)
      : declaredMimeType;
    if (
      MOBILE_AGENT_IMAGE_MIME_TYPES.includes(
        mimeType as MobileAgentImageMimeType,
      )
    ) {
      throw new AppError("invalid_request", "图片请使用图片选择器");
    }
    if (entry.size < 1 || entry.size > MOBILE_AGENT_MAX_FILE_BYTES) {
      throw new AppError("payload_too_large", "单个文件超过上限");
    }
    totalFileBytes += entry.size;
    if (totalFileBytes > MOBILE_AGENT_MAX_TOTAL_FILE_BYTES) {
      throw new AppError("payload_too_large", "文件总量超过上限");
    }
    files.push({
      name,
      mime_type: mimeType,
      data: Buffer.from(await entry.arrayBuffer()).toString("base64"),
    });
  }
  let handoff: unknown;
  const handoffText = form.get("handoff");
  if (typeof handoffText === "string" && handoffText.length > 0) {
    try {
      handoff = JSON.parse(handoffText);
    } catch {
      throw new AppError("invalid_request", "关联对象无效");
    }
  }
  const uploadIds = form.getAll("upload_ids");
  const imageUploadIds = form.getAll("image_upload_ids");
  return {
    request_id: requestId,
    input,
    ...(typeof parentRequestId === "string" && parentRequestId.length > 0
      ? { parent_request_id: parentRequestId }
      : {}),
    ...(typeof branchFromRequestId === "string" &&
        branchFromRequestId.length > 0
      ? { branch_from_request_id: branchFromRequestId }
      : {}),
    ...(reuseAttachmentsFrom === null ? {} : { reuse_attachments_from: reuseAttachmentsFrom }),
    ...(typeof modelId === "string" && modelId.length > 0
      ? { model_id: modelId }
      : {}),
    ...(typeof thinkingLevel === "string" && thinkingLevel.length > 0
      ? { thinking_level: thinkingLevel }
      : {}),
    ...(typeof modelConfigRevision === "string" && modelConfigRevision.length > 0
      ? { model_config_revision: modelConfigRevision }
      : {}),
    ...(handoff === undefined ? {} : { handoff }),
    ...(images.length === 0 ? {} : { images }),
    ...(files.length === 0 ? {} : { files }),
    ...(uploadIds.length === 0 ? {} : { upload_ids: uploadIds }),
    ...(imageUploadIds.length === 0 ? {} : { image_upload_ids: imageUploadIds }),
  };
}

interface LedgerPath {
  readonly ledger: string;
  readonly linkRef: string;
}

function ledgerPath(path: string): LedgerPath | undefined {
  const prefix = "/mobile/ledger/";
  if (!path.startsWith(prefix)) {
    return undefined;
  }
  const rest = path.slice(prefix.length);
  if (rest === "maintenance") {
    return undefined;
  }
  const parts = rest.split("/");
  if (parts.length !== 2) {
    return undefined;
  }
  const ledger = parts[0];
  const linkRef = parts[1];
  if (
    ledger === undefined ||
    linkRef === undefined ||
    ledger.length === 0 ||
    linkRef.length === 0
  ) {
    return undefined;
  }
  try {
    return {
      ledger: decodeURIComponent(ledger),
      linkRef: decodeURIComponent(linkRef),
    };
  } catch {
    return undefined;
  }
}

/**
 * 手机行动卡路径：`/mobile/ledger/{ledger}/{link_ref}/preview`。
 *
 * 与两段式深链路由分开解析，避免把 `preview` 当成安全引用的一部分。
 */
function ledgerPreviewPath(path: string): LedgerPath | undefined {
  const prefix = "/mobile/ledger/";
  if (!path.startsWith(prefix)) {
    return undefined;
  }
  const parts = path.slice(prefix.length).split("/");
  if (parts.length !== 3 || parts[2] !== "preview") {
    return undefined;
  }
  const ledger = parts[0];
  const linkRef = parts[1];
  if (
    ledger === undefined ||
    linkRef === undefined ||
    ledger.length === 0 ||
    linkRef.length === 0
  ) {
    return undefined;
  }
  try {
    return {
      ledger: decodeURIComponent(ledger),
      linkRef: decodeURIComponent(linkRef),
    };
  } catch {
    return undefined;
  }
}

function planPath(path: string, suffix = ""): string | undefined {
  const prefix = "/mobile/plans/";
  if (!path.startsWith(prefix)) {
    return undefined;
  }
  const rest = path.slice(prefix.length);
  try {
    if (suffix.length > 0) {
      if (!rest.endsWith(suffix)) {
        return undefined;
      }
      const id = rest.slice(0, -suffix.length);
      return id.length === 0 ? undefined : decodeURIComponent(id);
    }
    return rest.length === 0 || rest.includes("/")
      ? undefined
      : decodeURIComponent(rest);
  } catch {
    return undefined;
  }
}

function mobileAgentRequestPath(
  path: string,
  suffix = "",
): string | undefined {
  const prefix = "/mobile/agent/";
  if (!path.startsWith(prefix)) {
    return undefined;
  }
  const rest = path.slice(prefix.length);
  const encoded = suffix.length === 0
    ? rest
    : rest.endsWith(suffix)
      ? rest.slice(0, -suffix.length)
      : undefined;
  if (encoded === undefined || encoded.length === 0 || encoded.includes("/")) {
    return undefined;
  }
  try {
    const requestId = decodeURIComponent(encoded);
    return isRequestId(requestId) ? requestId : undefined;
  } catch {
    return undefined;
  }
}

function mobileAgentImagePath(
  path: string,
): { readonly requestId: string; readonly index: number } | undefined {
  const match = /^\/mobile\/agent\/([^/]+)\/image\/([1-9][0-9]*)$/u.exec(path);
  if (match === null) return undefined;
  try {
    const requestId = decodeURIComponent(match[1] ?? "");
    const index = Number(match[2]);
    if (
      !isRequestId(requestId) ||
      !Number.isSafeInteger(index) ||
      index < 1 ||
      index > MOBILE_AGENT_MAX_IMAGES
    ) {
      return undefined;
    }
    return { requestId, index };
  } catch {
    return undefined;
  }
}

interface MobileFileView {
  readonly preview: "page" | "image" | undefined;
  readonly archiveIndex?: number;
}

function mobileFileView(suffix: string): MobileFileView | undefined {
  if (suffix === "") return { preview: undefined };
  if (suffix === "/preview") return { preview: "page" };
  if (suffix === "/preview/image") return { preview: "image" };
  const entry = /^\/preview\/archive\/([1-9][0-9]*)(\/preview(?:\/image)?)?$/u.exec(suffix);
  if (entry === null) return undefined;
  const archiveIndex = Number(entry[1]);
  if (!Number.isSafeInteger(archiveIndex)) return undefined;
  return {
    archiveIndex,
    preview: entry[2] === undefined ? undefined : entry[2] === "/preview" ? "page" : "image",
  };
}

function mobileAgentFileResourcePath(
  path: string,
): {
  requestId: string;
  index: number;
  resource: "file" | "output";
  view: MobileFileView;
} | undefined {
  const match = /^\/mobile\/agent\/([^/]+)\/(file|output)\/([1-9][0-9]*)(.*)$/u.exec(path);
  if (match === null) return undefined;
  try {
    const requestId = decodeURIComponent(match[1] ?? "");
    const resource = match[2] === "file" ? "file" : "output";
    const index = Number(match[3]);
    const limit = resource === "file"
      ? MOBILE_AGENT_MAX_FILES
      : MOBILE_AGENT_MAX_OUTPUTS;
    if (
      !isRequestId(requestId) ||
      !Number.isSafeInteger(index) ||
      index < 1 ||
      index > limit
    ) {
      return undefined;
    }
    const view = mobileFileView(match[4] ?? "");
    return view === undefined ? undefined : { requestId, index, resource, view };
  } catch {
    return undefined;
  }
}

function openPcPreviewRange(
  request: Request,
  requestId: string,
  openRange: () => PrivatePcFileRange,
): PrivatePcFileRange | Response {
  try {
    return openRange();
  } catch (error) {
    if (isAppError(error) && error.code === "precondition_failed" && request.headers.get("accept")?.includes("text/html")) {
      return mobileHtmlResponse(renderMobilePcFileUnavailablePage(requestId), undefined, 409);
    }
    throw error;
  }
}

function pdfPreviewPage(query: URLSearchParams): number {
  if (query.size === 0) return 1;
  const value = query.get("page");
  const page = Number(value);
  if (query.size !== 1 || value === null || !/^[1-9][0-9]*$/u.test(value) || !Number.isSafeInteger(page)) {
    throw new AppError("invalid_request");
  }
  return page;
}

function previewPosition(query: URLSearchParams, worksheet: boolean) {
  const position = { section: 1, offset: 0, row: 1, column: 1 };
  for (const [key, value] of query) {
    if (key !== "section" && key !== "offset" && key !== "row" && key !== "column") {
      throw new AppError("invalid_request");
    }
    const wrongMode = worksheet ? key === "offset" : key === "row" || key === "column";
    if (wrongMode || query.getAll(key).length !== 1) {
      throw new AppError("invalid_request");
    }
    if (key === "column" && /^[a-z]{1,3}$/iu.test(value)) {
      position.column = Array.from(value.toUpperCase()).reduce(
        (column, letter) => column * 26 + letter.charCodeAt(0) - 64,
        0,
      );
      continue;
    }
    if (!/^\d+$/u.test(value)) throw new AppError("invalid_request");
    const number = Number(value);
    if (!Number.isSafeInteger(number) || (key !== "offset" && number < 1)) throw new AppError("invalid_request");
    position[key] = number;
  }
  return {
    section: position.section,
    offset: position.offset,
    ...(worksheet ? { worksheet: { row: position.row, column: position.column } } : {}),
  };
}

type ProactiveDecision = "approve" | "snooze" | "dismiss" | "revise";

const mobileProposalQuerySchema = suggestionPromptQuerySchema.pick({ time_bucket: true, kind: true, page: true });

function mobileProposalQuery(search: URLSearchParams) {
  const values = Object.fromEntries(search);
  const page = values.page;
  const parsed = mobileProposalQuerySchema.safeParse({
    ...values,
    ...(page !== undefined && /^[1-9][0-9]*$/u.test(page) ? { page: Number(page) } : {}),
  });
  if (!parsed.success || search.size !== Object.keys(values).length) throw new AppError("invalid_request");
  return { ...parsed.data, limit: 20 };
}

function mobileProactiveDecisionPath(path: string): { promptId: string; action: ProactiveDecision } | undefined {
  const match = /^\/mobile\/proactive\/([^/]+)\/(approve|snooze|dismiss|revise)$/u.exec(path);
  if (match === null) return undefined;
  try {
    const promptId = decodeURIComponent(match[1] ?? "");
    return /^suggestion_prompt_[a-z0-9][a-z0-9._-]{0,159}$/u.test(promptId)
      ? { promptId, action: match[2] as ProactiveDecision }
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * NEXT-01 切片 5：草稿路径 `/mobile/drafts/{draft_id}` 与页面后缀。
 *
 * 修订入口是固定 POST 路径，不接受草稿 id 之外的客户端字段改写目标。
 */
function draftPath(path: string, suffix = ""): string | undefined {
  const prefix = "/mobile/drafts/";
  if (!path.startsWith(prefix)) {
    return undefined;
  }
  const rest = path.slice(prefix.length);
  try {
    if (suffix.length > 0) {
      if (!rest.endsWith(suffix)) {
        return undefined;
      }
      const id = rest.slice(0, -suffix.length);
      return id.length === 0 || id.includes("/")
        ? undefined
        : decodeURIComponent(id);
    }
    return rest.length === 0 || rest.includes("/")
      ? undefined
      : decodeURIComponent(rest);
  } catch {
    return undefined;
  }
}

/**
 * NEXT-06 切片 3：手机回顾查询参数。
 *
 * 只接受周期、来源、用途与可选每来源上限；时间窗由注入时钟派生为
 * 尾随窗口，客户端不能指定任意起止时间。未知或重复参数一律拒绝。
 */
const REVIEW_QUERY_KEYS = new Set([
  "period",
  "sources",
  "purpose",
  "limit_per_source",
  "action_types",
]);

function isReviewPeriod(value: string): value is LocalReviewPeriod {
  return (LOCAL_REVIEW_PERIODS as readonly string[]).includes(value);
}

function isReviewPurpose(value: string): value is LocalReviewPurpose {
  return (LOCAL_REVIEW_PURPOSES as readonly string[]).includes(value);
}

function singleReviewQueryValue(
  params: URLSearchParams,
  key: string,
): string {
  const values = params.getAll(key);
  if (values.length !== 1) {
    throw new AppError("invalid_request", `回顾查询参数 ${key} 必须且只能出现一次`);
  }
  const value = values[0];
  if (value === undefined || value.length === 0) {
    throw new AppError("invalid_request", `回顾查询参数 ${key} 不能为空`);
  }
  return value;
}

function parseReviewQuery(url: URL, now: string): unknown {
  if (url.search === "") {
    return {
      period: "daily",
      window: localReviewWindow("daily", now),
      sources: ["commitments", "inbox"],
      purpose: "triage",
    };
  }
  for (const key of url.searchParams.keys()) {
    if (!REVIEW_QUERY_KEYS.has(key)) {
      throw new AppError("invalid_request", "回顾查询包含未知参数");
    }
  }
  const period = singleReviewQueryValue(url.searchParams, "period");
  if (!isReviewPeriod(period)) {
    throw new AppError("invalid_request", "回顾周期无效");
  }
  const purpose = singleReviewQueryValue(url.searchParams, "purpose");
  if (!isReviewPurpose(purpose)) {
    throw new AppError("invalid_request", "回顾用途无效");
  }
  const sources = url.searchParams.getAll("sources");
  if (sources.length === 0) {
    throw new AppError("invalid_request", "回顾查询缺少来源");
  }
  const limits = url.searchParams.getAll("limit_per_source");
  if (limits.length > 1) {
    throw new AppError("invalid_request", "每来源上限只能出现一次");
  }
  const limit = limits[0];
  const actionTypes = url.searchParams.getAll("action_types");
  if (limit !== undefined && !/^[1-9][0-9]*$/.test(limit)) {
    throw new AppError("invalid_request", "每来源上限必须是正整数");
  }
  return {
    period,
    window: localReviewWindow(period, now),
    sources,
    purpose,
    ...(actionTypes.length === 0 ? {} : { action_types: actionTypes }),
    ...(limit === undefined ? {} : { limit_per_source: Number(limit) }),
  };
}

/**
 * NEXT-03 / NEXT-11：social、课程提交与消息计划的独立路径前缀。
 *
 * 三者使用各自的计划命名空间（`plan_` / `submit_plan_` / `plan_`），不复用
 * 邮件的 `/mobile/plans/`，避免把其他台账的计划 id 混入邮件路由。
 */
const SCOPED_PLAN_ROUTES = [
  ["social", "/mobile/social/plans/"],
  ["course-submission", "/mobile/course-submission/plans/"],
  ["message", "/mobile/message/plans/"],
] as const;

type ScopedLedger = (typeof SCOPED_PLAN_ROUTES)[number][0];

interface ScopedPlanPath {
  readonly scope: ScopedLedger;
  readonly planId: string;
}

function scopedPlanPath(
  path: string,
  suffix = "",
): ScopedPlanPath | undefined {
  for (const [scope, prefix] of SCOPED_PLAN_ROUTES) {
    if (!path.startsWith(prefix)) {
      continue;
    }
    const rest = path.slice(prefix.length);
    try {
      if (suffix.length > 0) {
        if (!rest.endsWith(suffix)) {
          continue;
        }
        const id = rest.slice(0, -suffix.length);
        if (id.length === 0 || id.includes("/")) {
          continue;
        }
        return { scope, planId: decodeURIComponent(id) };
      }
      if (rest.length === 0 || rest.includes("/")) {
        continue;
      }
      return { scope, planId: decodeURIComponent(rest) };
    } catch {
      continue;
    }
  }
  return undefined;
}

/**
 * 手机台账详情页路径：`/mobile/ledger/{ledger}/{link_ref}/page`。
 *
 * 与 JSON 深链、行动卡路由分开解析；只接受不透明安全引用。
 */
function ledgerPagePath(path: string): LedgerPath | undefined {
  const prefix = "/mobile/ledger/";
  if (!path.startsWith(prefix)) {
    return undefined;
  }
  const parts = path.slice(prefix.length).split("/");
  if (parts.length !== 3 || parts[2] !== "page") {
    return undefined;
  }
  const ledger = parts[0];
  const linkRef = parts[1];
  if (
    ledger === undefined ||
    linkRef === undefined ||
    ledger.length === 0 ||
    linkRef.length === 0
  ) {
    return undefined;
  }
  try {
    return {
      ledger: decodeURIComponent(ledger),
      linkRef: decodeURIComponent(linkRef),
    };
  } catch {
    return undefined;
  }
}

/** Preserve only canonical email-result links. Never accept a client-supplied return URL. */
function mobileResultLink(request: Request, url: URL): string | undefined {
  if (request.method !== "GET" || url.search !== "" || url.hash !== "" ||
      !request.headers.get("accept")?.includes("text/html")) return undefined;
  const link = ledgerPagePath(url.pathname);
  if (link?.ledger !== "email_action" || !isEntityId(link.linkRef, "action_ref")) return undefined;
  return mobileEmailLedgerPagePath(link.linkRef) === url.pathname ? url.pathname : undefined;
}

function proactivePromptIdFromQuery(url: URL): string | undefined {
  if (url.search === "") return undefined;
  const keys = [...url.searchParams.keys()];
  const values = url.searchParams.getAll("prompt_id");
  if (
    keys.length !== 1 ||
    keys[0] !== "prompt_id" ||
    values.length !== 1 ||
    !/^suggestion_prompt_[a-z0-9][a-z0-9._-]{0,159}$/u.test(values[0] ?? "")
  ) {
    throw new AppError("invalid_request");
  }
  return values[0];
}

export class MobileHttpHandler {
  private readonly http: MobileHttpBoundary;
  private readonly login: WebAuthnLoginService;
  private readonly tailscale: TailscaleMobileAccess | undefined;
  private readonly clock: ApplicationDeps["clock"];
  private readonly deviceApprovals: DeviceApprovalService;
  private readonly emailPreviewOnly: boolean;
  private readonly courseUpload: CourseUploadDeviceService | undefined;
  private readonly drafts: EmailDraftService;
  private readonly inbox: InboxService | undefined;
  private readonly emailAttachments: StoredEmailAttachmentService | undefined;
  private readonly commitments: CommitmentService | undefined;
  private readonly facts: FactService | undefined;
  private readonly ledger: MobileLedgerAccess;
  private readonly review: ReviewService;
  private readonly agentRequests: MobileAgentRequestAccess | undefined;
  private readonly observeAgentStream: MobileHttpHandlerOptions["observeAgentStream"];
  private readonly publicModels: MobilePublicModelAccess | undefined;
  private readonly pdfPreview: PrivatePdfPreview | undefined;
  private readonly privatePcFiles: PrivatePcFileSource | undefined;
  private readonly openLocalPcFile: MobileHttpHandlerOptions["openLocalPcFile"];
  private readonly privateWorkbookPreview: ReadPrivateWorkbookWindow | undefined;
  private readonly privateArchive: PrivateArchiveReader | undefined;
  private readonly transcribeVoice: PrivateAudioTranscriber | undefined;
  private readonly renderReplySpeech: RenderPrivateSpeech | undefined;
  private readonly proactiveSuggestions: ProactiveSuggestionService | undefined;
  private readonly improvementCandidates: ImprovementCandidateService | undefined;
  private readonly improvementReview: MobileHttpHandlerOptions["improvementReview"];
  private readonly extensionActivations: ExtensionActivationService | undefined;
  private readonly extensionAcceptances: ExtensionAcceptanceService | undefined;
  private readonly extensionChanges: ExtensionChangeService | undefined;
  private readonly emailVariants: EmailVariantService | undefined;
  private readonly cloudDrafts: CloudDraftService | undefined;
  private readonly cloudDraftCreate: CloudDraftCreateService | undefined;
  private readonly cloudDocuments: CloudDocumentService | undefined;
  private readonly conversations: ConversationReadService | undefined;
  private readonly capabilities: Pick<PersonalAgentCapabilitiesService, "snapshotForDevice"> | undefined;
  private readonly jsonReadDeadlineMs: number;

  constructor(options: MobileHttpHandlerOptions) {
    const deadline = options.jsonReadDeadlineMs ?? DEFAULT_JSON_READ_DEADLINE_MS;
    if (
      !Number.isSafeInteger(deadline) ||
      deadline < 1 ||
      deadline > MAX_JSON_READ_DEADLINE_MS
    ) {
      throw new AppError("precondition_failed", "手机 HTTP 读取期限无效");
    }
    this.http = options.http;
    this.login = options.login;
    this.tailscale = options.tailscale;
    this.clock = options.clock;
    this.deviceApprovals = options.deviceApprovals;
    this.emailPreviewOnly = options.emailPreviewOnly ?? false;
    this.courseUpload = options.courseUpload;
    this.drafts = options.drafts;
    this.inbox = options.inbox;
    this.emailAttachments = options.emailAttachments;
    this.commitments = options.commitments;
    this.facts = options.facts;
    this.ledger = options.ledger;
    this.review = options.review;
    this.agentRequests = options.agentRequests;
    this.observeAgentStream = options.observeAgentStream;
    this.publicModels = options.publicModels;
    this.pdfPreview = options.pdfPreview;
    this.privatePcFiles = options.privatePcFiles;
    this.openLocalPcFile = options.openLocalPcFile;
    this.privateWorkbookPreview = options.privateWorkbookPreview;
    this.privateArchive = options.privateArchive;
    this.transcribeVoice = options.transcribeVoice;
    this.renderReplySpeech = options.renderReplySpeech;
    this.proactiveSuggestions = options.proactiveSuggestions;
    this.improvementCandidates = options.improvementCandidates;
    this.improvementReview = this.improvementCandidates ?? options.improvementReview;
    this.extensionActivations = options.extensionActivations;
    this.extensionAcceptances = options.extensionAcceptances;
    this.extensionChanges = options.extensionChanges;
    this.emailVariants = options.emailVariants;
    this.cloudDrafts = options.cloudDrafts;
    this.cloudDraftCreate = options.cloudDraftCreate;
    this.cloudDocuments = options.cloudDocuments;
    this.conversations = options.conversations;
    this.capabilities = options.capabilities;
    this.jsonReadDeadlineMs = deadline;
  }

  private readJson(request: Request): Promise<unknown> {
    return readJson(request, this.jsonReadDeadlineMs);
  }

  async handle(request: Request, peer?: TailscalePeer): Promise<Response> {
    try {
      if (this.tailscale !== undefined) {
        const url = new URL(request.url);
        if (url.pathname === "/mobile/tailscale/session" && request.method === "POST") {
          const session = this.tailscale.login(request, peer);
          return json({ expires_at: session.expires_at, csrf_token: session.csrf_token }, 200, session.set_cookie);
        }
        const resultLink = mobileResultLink(request, url);
        const fetchSite = request.headers.get("sec-fetch-site");
        if (resultLink !== undefined && (fetchSite === "cross-site" || fetchSite === "same-site")) {
          this.tailscale.requirePeer(request, peer, "external");
          return mobileHtmlResponse(renderMobileLoginPage({ auto: true, returnPath: resultLink }));
        }
        this.tailscale.requirePeer(request, peer);
        try {
          return await this.workbenchResponse(request);
        } catch (error) {
          if (isAppError(error) && error.code === "unauthenticated" && request.method === "GET" &&
              request.headers.get("accept")?.includes("text/html")) {
            const agentPath = url.search === "" ? url.pathname : "";
            const canReturnToAgent = agentPath === "/mobile/agent/page" || ["/page", "/continue"].some((suffix) => {
              const requestId = mobileAgentRequestPath(agentPath, suffix);
              return requestId !== undefined && agentPath === `/mobile/agent/${encodeURIComponent(requestId)}${suffix}`;
            });
            const returnPath = resultLink ?? (canReturnToAgent ? agentPath : undefined);
            if (returnPath !== undefined) {
              return mobileHtmlResponse(renderMobileLoginPage({ auto: true, returnPath }));
            }
            return new Response(null, { status: 303, headers: { ...MOBILE_SECURITY_HEADERS, Location: "/mobile/login" } });
          }
          throw error;
        }
      }
      return await this.workbenchResponse(request);
    } catch (error) {
      const code = isAppError(error) ? error.code : "internal_error";
      return json({ error: { code } }, statusFor(code));
    }
  }

  private async workbenchResponse(request: Request): Promise<Response> {
    const response = await this.route(request);
    const policy = response.headers.get("Content-Security-Policy");
    if (new URL(request.url).pathname !== "/mobile/login" &&
        response.headers.get("Content-Type")?.startsWith("text/html") && policy?.includes("script-src 'self'")) {
      // In-place navigation keeps the initial workbench document's permission policy.
      if (this.transcribeVoice !== undefined) {
        response.headers.set("Permissions-Policy", "camera=(), microphone=(self), geolocation=()");
      }
      if (this.renderReplySpeech !== undefined) {
        response.headers.set("Content-Security-Policy", policy.replace("media-src 'self';", "media-src 'self' blob:;"));
      }
    }
    return response;
  }

  private async replySpeechPart(request: Request, requestId: string, requests: MobileAgentRequestAccess): Promise<Response> {
    const parsed = z.strictObject({ part: z.number().int().nonnegative() }).safeParse(await this.readSessionJson(request));
    if (!parsed.success) throw new AppError("invalid_request");
    const render = this.renderReplySpeech;
    if (render === undefined) throw new AppError("precondition_failed", "本机语音合成未配置");
    const actor = pairedDeviceActor(makeDeviceId(this.requireSession(request).device_id));
    const view = requests.get(actor, requestId);
    if (view.state !== "settled" || view.forgotten || view.response === undefined) {
      throw new AppError("precondition_failed", "答复暂不可朗读");
    }
    const segments = mobileSpeechSegments(view.response);
    const text = segments[parsed.data.part];
    if (text === undefined) throw new AppError("invalid_request");
    const wave = await render(text, request.signal);
    this.requireSession(request);
    if (requests.get(actor, requestId).forgotten) throw new AppError("precondition_failed", "对话已清除");
    const headers = new Headers(MOBILE_SECURITY_HEADERS);
    headers.set("Content-Type", "audio/wav");
    headers.set("Content-Length", String(wave.byteLength));
    if (parsed.data.part + 1 < segments.length) {
      headers.set(MOBILE_SPEECH_NEXT_HEADER, String(parsed.data.part + 1));
    }
    return new Response(Buffer.from(wave), { headers });
  }

  private async voiceTranscript(request: Request): Promise<Response> {
    this.requireSession(request);
    const transcribe = this.transcribeVoice;
    if (transcribe === undefined) throw new AppError("precondition_failed", "本机录音转写未配置");
    const format = mobileAgentAudioFormat(request.headers.get("content-type") ?? "");
    if (format === undefined) throw new AppError("invalid_request", "不支持此录音格式");
    const bytes = await readBodyCapped(request, this.jsonReadDeadlineMs, MOBILE_AGENT_MAX_FILE_BYTES);
    if (bytes.byteLength === 0) throw new AppError("invalid_request", "录音为空");
    this.requireSession(request);
    request.signal.throwIfAborted();
    const text = (await transcribe({
      bytes: Uint8Array.from(bytes), format, start_ms: 0, duration_ms: MOBILE_VOICE_DURATION_MS,
    }, request.signal)).trim();
    this.requireSession(request);
    return json({ text: text.slice(0, MOBILE_AGENT_REQUEST_MAX_CHARS), truncated: text.length > MOBILE_AGENT_REQUEST_MAX_CHARS });
  }

  private async handlePdfPreview(
    request: Request,
    query: URLSearchParams,
    name: string,
    bytes: PrivatePdfInput,
    fileHref: string,
    requestId: string,
    preview: "page" | "image",
    archiveHref?: string,
  ): Promise<Response> {
    const page = pdfPreviewPage(query);
    if (this.pdfPreview === undefined) {
      if (preview === "image") throw new AppError("precondition_failed");
      return new Response(null, { status: 303, headers: { ...MOBILE_SECURITY_HEADERS, Location: fileHref } });
    }
    if (preview === "image") {
      const image = await this.pdfPreview.render(bytes, page);
      this.requireSession(request);
      if (image.status !== "ok") throw new AppError("precondition_failed");
      const headers = new Headers(MOBILE_SECURITY_HEADERS);
      headers.set("Content-Type", "image/png");
      return new Response(Buffer.from(image.png), { headers });
    }
    const result = await this.pdfPreview.inspect(bytes, page);
    this.requireSession(request);
    return mobileHtmlResponse(renderMobilePdfPreview(name, fileHref, requestId, page, result, archiveHref), MOBILE_FILE_PREVIEW_HEADERS);
  }

  private async handlePcPdf(request: Request, url: URL, requestId: string, referenceId: string, view: string | undefined): Promise<Response> {
    const context = this.requireSession(request);
    const actor = pairedDeviceActor(makeDeviceId(context.device_id));
    const reference = this.agentRequests?.getPcPdf?.(actor, requestId, referenceId);
    const source = this.privatePcFiles;
    if (reference === undefined || source === undefined || this.pdfPreview === undefined) {
      throw new AppError("precondition_failed");
    }
    const openRange = () => source.openRange(reference.file, reference.version);
    if (view === undefined) {
      if (url.search !== "") throw new AppError("invalid_request");
      const file = openRange();
      return rangeFileResponse(request, file, reference.file.name, "application/pdf",
        () => { this.requireSession(request); }, "attachment", file.version);
    }
    const page = url.search === "" ? reference.page : pdfPreviewPage(url.searchParams);
    const fileHref = `/mobile/agent/${encodeURIComponent(requestId)}/pc-pdf/${encodeURIComponent(referenceId)}`;
    const file = view === "/preview" ? openPcPreviewRange(request, requestId, openRange) : openRange();
    if (file instanceof Response) return file;
    try {
      if (view === "/preview/image") {
        const image = await this.pdfPreview.render(file, page);
        this.requireSession(request);
        file.verify();
        if (image.status !== "ok") throw new AppError("precondition_failed");
        const headers = new Headers(MOBILE_SECURITY_HEADERS);
        headers.set("Content-Type", "image/png");
        return new Response(Buffer.from(image.png), { headers });
      }
      const result = await this.pdfPreview.inspect(file, page);
      this.requireSession(request);
      file.verify();
      return mobileHtmlResponse(renderMobilePdfPreview(reference.file.name, fileHref, requestId, page, result), MOBILE_FILE_PREVIEW_HEADERS);
    } finally {
      file.close();
    }
  }

  private async handlePcWorkbook(request: Request, url: URL, requestId: string, referenceId: string, preview: boolean): Promise<Response> {
    const context = this.requireSession(request);
    const actor = pairedDeviceActor(makeDeviceId(context.device_id));
    const reference = this.agentRequests?.getPcWorkbook?.(actor, requestId, referenceId);
    const source = this.privatePcFiles;
    if (reference === undefined || source === undefined || this.privateWorkbookPreview === undefined) {
      throw new AppError("precondition_failed");
    }
    const openRange = () => source.openRange(reference.file, reference.version);
    if (!preview) {
      if (url.search !== "") throw new AppError("invalid_request");
      const file = openRange();
      return rangeFileResponse(request, file, reference.file.name, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        () => { this.requireSession(request); }, "attachment", file.version);
    }
    const position = url.search === "" ? { section: reference.section, offset: 0,
      worksheet: { row: reference.row, column: reference.column } } : previewPosition(url.searchParams, true);
    const fileHref = `/mobile/agent/${encodeURIComponent(requestId)}/pc-workbook/${encodeURIComponent(referenceId)}`;
    const file = openPcPreviewRange(request, requestId, openRange);
    if (file instanceof Response) return file;
    try {
      const result = await this.privateWorkbookPreview(file, position.section, position.worksheet!, request.signal);
      this.requireSession(request);
      file.verify();
      return mobileHtmlResponse(renderMobileOfficePreview(reference.file.name, fileHref, requestId, position, result), MOBILE_FILE_PREVIEW_HEADERS);
    } finally {
      file.close();
    }
  }

  private async handlePcFile(
    request: Request,
    url: URL,
    requestId: string,
    referenceId: string,
    view: MobileFileView,
  ): Promise<Response> {
    const context = this.requireSession(request);
    const actor = pairedDeviceActor(makeDeviceId(context.device_id));
    const reference = this.agentRequests?.getPcFile?.(actor, requestId, referenceId);
    if (reference === undefined) {
      throw new AppError("precondition_failed");
    }
    const openRange = () => {
      const range = "local_path" in reference
        ? this.openLocalPcFile?.(reference.local_path, reference.version)
        : this.privatePcFiles?.openRange(reference.file, reference.version);
      if (range === undefined) throw new AppError("precondition_failed");
      return range;
    };
    const range = view.preview === "page" ? openPcPreviewRange(request, requestId, openRange) : openRange();
    if (range instanceof Response) return range;
    const file: MobileAgentRangedFile = {
      name: reference.file.name,
      mime_type: mobileAgentFileMimeType(reference.file.name),
      representation_version: range.version,
      get byte_length() { return range.byte_length; },
      read: (begin, end) => range.read(begin, end),
      verify: () => { range.verify(); },
      close: () => { range.close(); },
    };
    const fileHref = `/mobile/agent/${encodeURIComponent(requestId)}/pc-file/${referenceId}`;
    if (view.preview === undefined && view.archiveIndex === undefined) {
      return this.handleRangeFile(request, url, file, fileHref, requestId, view);
    }
    try {
      const response = await this.handleRangeFile(request, url, file, fileHref, requestId, view);
      range.verify();
      return response;
    } finally {
      range.close();
    }
  }

  private async handleArchivePreview(
    request: Request,
    url: URL,
    file: PrivateArchiveInput,
    fileName: string,
    mimeType: string,
    fileHref: string,
    requestId: string,
    { archiveIndex, preview }: MobileFileView,
  ): Promise<Response> {
    if (mobileAgentPreviewKind(fileName, mimeType) !== "archive") {
      throw new AppError("precondition_failed");
    }
    if (this.privateArchive === undefined) throw new AppError("precondition_failed");
    if (archiveIndex === undefined || preview === undefined) {
      if (url.search !== "") throw new AppError("invalid_request");
    }
    if (archiveIndex === undefined) {
      const listing = await this.privateArchive.list(file, request.signal);
      this.requireSession(request);
      return mobileHtmlResponse(
        renderMobileArchivePreview(fileName, fileHref, requestId, listing),
        MOBILE_FILE_PREVIEW_HEADERS,
      );
    }
    const entry = await this.privateArchive.readEntry(file, archiveIndex, request.signal);
    this.requireSession(request);
    const name = entry.path.split("/").at(-1) ?? "archive-entry";
    const entryMime = mobileAgentFileMimeType(name);
    if (preview !== undefined) {
      const entryHref = `${fileHref}/preview/archive/${archiveIndex}`;
      const archiveHref = `${fileHref}/preview`;
      const kind = mobileAgentPreviewKind(name, entryMime);
      if (!canPreviewMobileArchiveEntry(kind)) throw new AppError("precondition_failed");
      const entryFile = { name, mime_type: entryMime, byte_length: entry.data.byteLength,
        read: (begin: number, end: number) => entry.data.subarray(begin, end) };
      return this.handleRangeFile(request, url, entryFile, entryHref, requestId, { preview }, archiveHref);
    }
    return mobileFileResponse(
      request,
      {
        name,
        mime_type: entryMime,
        data: Buffer.from(entry.data).toString("base64"),
      },
      () => { this.requireSession(request); },
    );
  }

  private async handleRangedOfficePreview(
    request: Request, query: URLSearchParams, file: MobileAgentRangedFile, fileHref: string, requestId: string,
    archiveHref?: string,
  ): Promise<Response | undefined> {
    const readWorkbook = officeFormat(file.name, file.mime_type) === "xlsx" ? this.privateWorkbookPreview : undefined;
    const position = previewPosition(query, readWorkbook !== undefined);
    const result = readWorkbook === undefined
      ? await this.agentRequests?.previewRangedOffice?.(file, { ...position, max_chars: 20_000 }, request.signal)
      : await readWorkbook(file, position.section, position.worksheet!, request.signal);
    this.requireSession(request);
    if (result === undefined) return undefined;
    return mobileHtmlResponse(
      renderMobileOfficePreview(file.name, fileHref, requestId, position, result, archiveHref),
      readWorkbook === undefined ? undefined : MOBILE_FILE_PREVIEW_HEADERS,
    );
  }

  private async handleRangeFile(request: Request, url: URL, file: MobileAgentRangedFile, fileHref: string,
    requestId: string, view: MobileFileView, archiveHref?: string): Promise<Response> {
    const { preview, archiveIndex } = view;
    const kind = mobileAgentPreviewKind(file.name, file.mime_type);
    const officeMimeType = mobileAgentOfficeMimeType(file.name, file.mime_type);
    if (archiveIndex !== undefined || (kind === "archive" && preview === "page")) {
      return this.handleArchivePreview(request, url, file, file.name, file.mime_type, fileHref, requestId, view);
    }
    if (preview === undefined) {
      const media = kind === "audio" || kind === "video" || kind === "image";
      const type = kind === "text" ? "text/plain; charset=utf-8" : kind === "pdf" ? "application/pdf" :
        media ? file.mime_type : officeMimeType ?? "application/octet-stream";
      return rangeFileResponse(request, file, file.name, type, () => { this.requireSession(request); },
        media ? "inline" : "attachment", file.representation_version);
    }
    if (kind === "pdf") return this.handlePdfPreview(request, url.searchParams, file.name, file, fileHref, requestId, preview, archiveHref);
    if (preview === "image") throw new AppError("precondition_failed");
    if (kind === "office") {
      const response = await this.handleRangedOfficePreview(request, url.searchParams, file, fileHref, requestId, archiveHref);
      if (response !== undefined) return response;
    }
    if (kind === "text" && isMobileMarkdownFile(file.name, file.mime_type)) {
      const offset = url.search === ""
        ? 0
        : markdownPreviewOffset(url.searchParams, file.byte_length);
      const requestedEnd = url.search === ""
        ? MOBILE_TEXT_PREVIEW_MAX_BYTES
        : Math.min(file.byte_length, offset + MOBILE_TEXT_PREVIEW_MAX_BYTES);
      const prefix = rangedTextPrefix(file, requestedEnd);
      this.requireSession(request);
      if (url.search === "") {
        return mobileHtmlResponse(renderMobileMarkdownPreview(
          file.name,
          fileHref,
          requestId,
          prefix.source,
          prefix.offset < file.byte_length
            ? {
                offset: prefix.offset,
                totalBytes: file.byte_length,
                chunkBytes: MOBILE_TEXT_PREVIEW_MAX_BYTES,
              }
            : undefined,
          archiveHref,
        ));
      }
      return json({
        html: prefix.offset < file.byte_length
          ? renderMobileMarkdownStreaming(prefix.source)
          : renderMobileMarkdown(prefix.source),
        offset: prefix.offset,
        total_bytes: file.byte_length,
      });
    }
    const separator = kind === "text" ? delimitedSeparator(file.name, file.mime_type) : undefined;
    if (separator !== undefined) {
      const position = delimitedPreviewPosition(url.searchParams);
      const table = await readDelimitedPreview(file, separator, position, request.signal);
      this.requireSession(request);
      return mobileHtmlResponse(renderMobileDelimitedPreview(file.name, fileHref, requestId, position, table, archiveHref), MOBILE_FILE_PREVIEW_HEADERS);
    }
    if (url.search !== "") throw new AppError("invalid_request");
    if (kind === "image") return mobileHtmlResponse(renderMobileAgentOutputImagePreview(file.name, fileHref, requestId, archiveHref));
    if (kind === "text") {
      const window = file.read(
        0,
        Math.min(file.byte_length, MOBILE_TEXT_PREVIEW_MAX_BYTES + 3),
      );
      const { offset, source, encoding } = readTextPreviewPrefix(window, MOBILE_TEXT_PREVIEW_MAX_BYTES);
      return mobileHtmlResponse(renderMobileTextPreview(
        file.name,
        fileHref,
        requestId,
        source,
        offset < file.byte_length,
        offset < file.byte_length
          ? { offset, encoding, totalBytes: file.byte_length, chunkBytes: MOBILE_TEXT_PREVIEW_MAX_BYTES }
          : undefined,
        archiveHref,
      ));
    }
    return new Response(null, { status: 303, headers: { ...MOBILE_SECURITY_HEADERS, Location: fileHref } });
  }

  private async handleMobileUpload(request: Request, url: URL, requestId: string, id: string): Promise<Response> {
    const uploads = this.agentRequests?.uploads;
    if (uploads === undefined) throw new AppError("precondition_failed");
    const actor = () => pairedDeviceActor(makeDeviceId(this.requireSession(request).device_id));
    if (request.method === "PUT") {
      const offset = url.searchParams.get("offset");
      if (offset === null || !/^\d+$/u.test(offset) || !Number.isSafeInteger(Number(offset)) ||
          Array.from(url.searchParams).length !== 1 || request.headers.get("content-type") !== "application/octet-stream") {
        throw new AppError("invalid_request");
      }
      actor();
      const bytes = await readBodyCapped(request, this.jsonReadDeadlineMs, MOBILE_UPLOAD_CHUNK_BYTES);
      return json(uploads.append(actor(), requestId, id, Number(offset), bytes));
    }
    if (url.search !== "") throw new AppError("invalid_request");
    if (request.method === "POST") {
      actor();
      const body = await this.readJson(request);
      return json(uploads.begin(actor(), requestId, id, body));
    }
    if (request.method === "GET") return json(uploads.status(actor(), requestId, id));
    uploads.remove(actor(), requestId, id);
    return json({ removed: true });
  }

  private requireSession(request: Request): MobileSessionContext {
    const context = this.http.authenticate(request);
    this.tailscale?.assertSession(context);
    // AUDIT-01：Cookie 未过期不代表设备仍可用；私密路由每次复查台账状态。
    this.deviceApprovals.assertSessionDeviceActive(context.device_id);
    // AUDIT-45：设备换钥后旧会话必须失效，不能只凭设备 ID 继续读私密内容。
    this.deviceApprovals.assertSessionCredential(
      context.device_id,
      context.credential_ref,
    );
    return context;
  }

  private modelQuotaHtml(actor: ReturnType<typeof pairedDeviceActor>): string {
    return renderMobilePublicModelQuota(this.publicModels?.inspect(actor).models[0], this.clock.now());
  }

  private inlinePlanPage(
    request: Request,
    ledger: "email_action" | "message_send" | "course_submission",
    planId: string,
    fragment = false,
  ): string {
    const context = this.requireSession(request);
    const actor = pairedDeviceActor(makeDeviceId(context.device_id));
    const target = { plan_id: planId };
    switch (ledger) {
      case "email_action": {
        const render = fragment ? renderMobilePlanUpdate : renderMobilePlanPage;
        return render(this.deviceApprovals.getPlanPreview(actor, target), context.csrf_token, this.emailPreviewOnly);
      }
      case "message_send":
        return renderMobileMessagePlanPage(this.deviceApprovals.getMessagePlanPreview(actor, target), context.csrf_token, fragment);
      case "course_submission":
        return renderMobileCourseSubmissionPlanPage(this.deviceApprovals.getCourseSubmissionPlanPreview(actor, target), context.csrf_token, fragment);
    }
  }

  private inlinePlanUpdate(request: Request, ledger: ActionLedgerKind, planId: string): { readonly plan_html?: string } {
    if (ledger === "course_upload" || ledger === "social_react") return {};
    const view = Object.values(MOBILE_INLINE_PLAN_VIEWS).find((entry) => entry.ledger === ledger);
    if (view === undefined || request.headers.get(MOBILE_VIEW_HEADER) !== view.view) return {};
    try {
      return { plan_html: this.inlinePlanPage(request, ledger, planId, true) };
    } catch (error) {
      if (!(error instanceof AppError)) throw error;
      return {};
    }
  }

  /** 读正文前先认证。调用方在流读取结束后重新获取会话，再进入业务用例。 */
  private readSessionJson(request: Request): Promise<unknown> {
    this.requireSession(request);
    return this.readJson(request);
  }

  private readSessionAgentRequest(request: Request): Promise<unknown> {
    this.requireSession(request);
    return readAgentFormData(request, this.jsonReadDeadlineMs);
  }

  private confirmation(
    context: MobileSessionContext,
    preview: { challenge_id: string; plan_revision: number },
  ): { confirmation?: string } {
    return this.tailscale === undefined ? {} : {
      confirmation: this.tailscale.confirmation(context, preview),
    };
  }

  /**
   * NEXT-06 切片 3：按显式查询读取回顾。
   *
   * 只复用确定性 `ReviewService.getReview`；不写通知、不调用模型或连接器。
   */
  private readReview(
    context: MobileSessionContext,
    url: URL,
  ): LocalReviewView {
    const input = parseReviewQuery(url, this.clock.now());
    return this.review.getDeviceReview(
      pairedDeviceActor(makeDeviceId(context.device_id)),
      input,
    );
  }

  private requireImprovementCandidates(): ImprovementCandidateService {
    if (this.improvementCandidates === undefined) {
      throw new AppError("precondition_failed", "改进候选未装配");
    }
    return this.improvementCandidates;
  }

  private requireImprovementReview(): NonNullable<MobileHttpHandlerOptions["improvementReview"]> {
    if (this.improvementReview === undefined) {
      throw new AppError("precondition_failed", "改进候选未装配");
    }
    return this.improvementReview;
  }

  private settingsView(actor: ReturnType<typeof pairedDeviceActor>) {
    const capabilities = this.capabilities;
    if (capabilities === undefined) throw new AppError("precondition_failed");
    const view = capabilities.snapshotForDevice(actor);
    if (this.agentRequests === undefined) return view;
    const models = this.agentRequests.modelOptions();
    const defaults = this.agentRequests.defaultModelSettings();
    const defaultModel = models.find(({ id }) => id === defaults.model_id);
    if (defaultModel === undefined) return view;
    return {
      ...view,
      conversation_preferences: {
        default_model_label: defaultModel.label,
        default_thinking_level: defaults.thinking_level,
        model_count: models.length,
      },
    };
  }

  private requireCloudDrafts(): CloudDraftService {
    if (this.cloudDrafts === undefined) {
      throw new AppError("precondition_failed", "云草稿台账未装配");
    }
    return this.cloudDrafts;
  }

  private requireEmailVariants(): EmailVariantService {
    if (this.emailVariants === undefined) {
      throw new AppError("precondition_failed", "邮件变体台账未装配");
    }
    return this.emailVariants;
  }

  private requireExtensionChanges(): ExtensionChangeService {
    if (this.extensionChanges === undefined) {
      throw new AppError("precondition_failed", "C 级变更未装配");
    }
    return this.extensionChanges;
  }

  private requireExtensionAcceptances(): ExtensionAcceptanceService {
    if (this.extensionAcceptances === undefined) {
      throw new AppError("precondition_failed", "扩展验收台账未装配");
    }
    return this.extensionAcceptances;
  }

  private requireExtensionActivations(): ExtensionActivationService {
    if (this.extensionActivations === undefined) {
      throw new AppError("precondition_failed", "扩展槽位台账未装配");
    }
    return this.extensionActivations;
  }

  private async route(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const method = request.method.toUpperCase();

    const upload = this.courseUpload;
    if (upload !== undefined) {
      if (method === "GET" && (url.pathname === MOBILE_COURSE_UPLOAD_PATH || url.pathname === `${MOBILE_COURSE_UPLOAD_PATH}/page`)) {
        const context = this.requireSession(request);
        if (url.search !== "") throw new AppError("invalid_request");
        const preview = upload.preview(context);
        return url.pathname.endsWith("/page")
          ? mobileHtmlResponse(renderMobileCourseUploadPage(preview, context.csrf_token))
          : json({ preview });
      }
      if (method === "POST" && (url.pathname === `${MOBILE_COURSE_UPLOAD_PATH}/challenge` ||
          url.pathname === `${MOBILE_COURSE_UPLOAD_PATH}/approve` || url.pathname === `${MOBILE_COURSE_UPLOAD_PATH}/dispatch`)) {
        const input = await this.readSessionJson(request);
        const context = this.requireSession(request);
        if (url.search !== "") throw new AppError("invalid_request");
        const assertSessionCurrent = () => { this.requireSession(request); };
        if (url.pathname.endsWith("/challenge")) {
          const preview = upload.challenge(context, input);
          return json({ preview: { ...preview, ...this.confirmation(context, preview) } });
        }
        if (url.pathname.endsWith("/approve")) {
          try {
            return json({
              approval: await upload.approve(context, input, assertSessionCurrent, this.tailscale?.approve(context, input)),
            });
          } catch (error) {
            if (isAppError(error) && error.code === "assertion_invalid") return json({ error: { code: error.code } }, 403);
            throw error;
          }
        }
        return json({ dispatch: await upload.dispatch(context, input, assertSessionCurrent) });
      }
    }

    // NEXT-01：登录页与同源脚本是唯一无需会话的手机页面/资源。
    if (url.pathname === "/mobile/login" && method === "GET") {
      return mobileHtmlResponse(renderMobileLoginPage(this.tailscale === undefined ? undefined : {
        auto: url.searchParams.get("signed_out") !== "1",
      }));
    }
    if (url.pathname === "/mobile/app.js" && method === "GET") {
      return mobileAppScriptResponse(request);
    }
    if (url.pathname === MOBILE_WEB_APP_MANIFEST_PATH && method === "GET") {
      const headers = new Headers(MOBILE_SECURITY_HEADERS);
      headers.set("Content-Type", "application/manifest+json; charset=utf-8");
      return new Response(MOBILE_WEB_APP_MANIFEST_JSON, { status: 200, headers });
    }
    if (url.pathname === MOBILE_WEB_APP_ICON_PATH && method === "GET") {
      const headers = new Headers(MOBILE_SECURITY_HEADERS);
      headers.set("Content-Type", "image/svg+xml; charset=utf-8");
      return new Response(MOBILE_WEB_APP_ICON_SVG, { status: 200, headers });
    }

    if (url.pathname === "/mobile/login/begin" && method === "POST") {
      if (this.tailscale !== undefined) return json({ error: { code: "not_found" } }, 404);
      this.http.assertPublicRequest(request);
      const ticket = this.login.begin(await this.readJson(request));
      return json({
        challenge_id: ticket.challenge_id,
        challenge: ticket.challenge,
        expires_at: ticket.expires_at,
        origin: ticket.origin,
        rp_id: ticket.rp_id,
      });
    }
    if (url.pathname === "/mobile/login/complete" && method === "POST") {
      if (this.tailscale !== undefined) return json({ error: { code: "not_found" } }, 404);
      this.http.assertPublicRequest(request);
      const completed = this.login.complete(await this.readJson(request));
      return json(
        {
          device_id: completed.device_id,
          session_id: completed.session.session_id,
          csrf_token: completed.session.csrf_token,
          expires_at: completed.session.expires_at,
        },
        200,
        completed.session.set_cookie,
      );
    }
    if (url.pathname === "/mobile/pending" && method === "GET") {
      const context = this.requireSession(request);
      return json({
        pending: this.deviceApprovals.listPending(
          pairedDeviceActor(makeDeviceId(context.device_id)),
        ),
      });
    }
    if (url.pathname === "/mobile" && method === "GET") {
      const context = this.requireSession(request);
      const actor = pairedDeviceActor(makeDeviceId(context.device_id));
      const proposals = this.proactiveSuggestions?.queryPrompts(actor);
      return mobileHtmlResponse(
        renderMobileHomePage(
          this.deviceApprovals.listPending(actor),
          context.csrf_token,
          {
            courseUpload: this.courseUpload?.visibleTo(context) ?? false,
            agentRequest: this.agentRequests !== undefined,
            proposalControls: this.agentRequests !== undefined && this.proactiveSuggestions?.watchStatus(actor) !== undefined,
            documents: this.cloudDocuments !== undefined,
            conversations: this.conversations !== undefined,
            improvementReview: this.improvementReview !== undefined,
            settings: this.capabilities !== undefined,
          },
          this.agentRequests?.listConversations(actor) ?? [],
          this.inbox?.listForDevice(actor) ?? [],
          proposals?.proposals ?? [],
          proposals?.available_total,
        ),
      );
    }
    if (url.pathname === "/mobile/capabilities" && method === "GET") {
      if (url.search !== "") throw new AppError("invalid_request");
      const context = this.requireSession(request);
      return json({
        view: this.settingsView(
          pairedDeviceActor(makeDeviceId(context.device_id)),
        ),
      });
    }
    if (url.pathname === "/mobile/settings/page" && method === "GET") {
      if (url.search !== "") throw new AppError("invalid_request");
      const context = this.requireSession(request);
      return mobileHtmlResponse(
        renderMobileSettingsPage(this.settingsView(
          pairedDeviceActor(makeDeviceId(context.device_id)),
        )),
      );
    }
    if (this.cloudDocuments !== undefined) {
      if (url.pathname === "/mobile/documents/page" && method === "GET") {
        if (url.search !== "") throw new AppError("invalid_request");
        const context = this.requireSession(request);
        return mobileHtmlResponse(
          renderMobileDocumentsPage(context.csrf_token),
        );
      }
      if (url.pathname === "/mobile/documents/read" && method === "POST") {
        if (url.search !== "") throw new AppError("invalid_request");
        const body = await this.readSessionJson(request);
        const context = this.requireSession(request);
        return json({
          preview: await this.cloudDocuments.read(
            pairedDeviceActor(makeDeviceId(context.device_id)),
            body,
          ),
        });
      }
      if (url.pathname === "/mobile/documents/add" && method === "POST") {
        if (url.search !== "") throw new AppError("invalid_request");
        const body = await this.readSessionJson(request);
        const context = this.requireSession(request);
        return json({
          inbox: await this.cloudDocuments.addToInbox(
            pairedDeviceActor(makeDeviceId(context.device_id)),
            body,
          ),
        });
      }
    }
    if (this.conversations !== undefined) {
      if (url.pathname === "/mobile/conversations/page" && method === "GET") {
        if (url.search !== "") throw new AppError("invalid_request");
        const context = this.requireSession(request);
        return mobileHtmlResponse(
          renderMobileConversationsPage(
            context.csrf_token,
            this.conversations.repliesEnabled,
          ),
        );
      }
      if (url.pathname === "/mobile/conversations/available" && method === "GET") {
        if (url.search !== "") throw new AppError("invalid_request");
        const context = this.requireSession(request);
        return json(await this.conversations.listAvailable(
          pairedDeviceActor(makeDeviceId(context.device_id)),
        ));
      }
      if (url.pathname === "/mobile/conversations/read" && method === "POST") {
        if (url.search !== "") throw new AppError("invalid_request");
        const body = await this.readSessionJson(request);
        const context = this.requireSession(request);
        return json({
          page: await this.conversations.read(
            pairedDeviceActor(makeDeviceId(context.device_id)),
            body,
          ),
        });
      }
      if (url.pathname === "/mobile/conversations/add" && method === "POST") {
        if (url.search !== "") throw new AppError("invalid_request");
        const body = await this.readSessionJson(request);
        const context = this.requireSession(request);
        return json({
          inbox: await this.conversations.addMessageToInbox(
            pairedDeviceActor(makeDeviceId(context.device_id)),
            body,
          ),
        });
      }
      if (url.pathname === "/mobile/conversations/reply" && method === "POST") {
        if (url.search !== "") throw new AppError("invalid_request");
        const body = await this.readSessionJson(request);
        const context = this.requireSession(request);
        return json({
          plan: await this.conversations.prepareReply(
            pairedDeviceActor(makeDeviceId(context.device_id)),
            body,
          ),
        });
      }
    }
    // 日常事务整理：来源原文与确认只在已配对设备会话中读取和提交。
    const emailAttachment = /^\/mobile\/inbox\/(inbox_[A-Za-z0-9][A-Za-z0-9_-]{3,127})\/attachments\/([1-9][0-9]{0,9})\/([1-9][0-9]{0,3})$/u.exec(url.pathname);
    if (emailAttachment !== null && method === "GET" && this.emailAttachments !== undefined) {
      if (url.search !== "") throw new AppError("invalid_request");
      const context = this.requireSession(request);
      const file = await this.emailAttachments.downloadForDevice(
        pairedDeviceActor(makeDeviceId(context.device_id)), emailAttachment[1]!,
        Number(emailAttachment[2]), Number(emailAttachment[3]), request.signal,
      );
      this.requireSession(request);
      const headers = new Headers(MOBILE_SECURITY_HEADERS);
      headers.set("Content-Type", "application/octet-stream");
      headers.set("Content-Disposition", contentDisposition("attachment", file.name));
      headers.set("Content-Length", String(file.content.byteLength));
      return new Response(Uint8Array.from(file.content), { headers });
    }
    const inboxMatch =
      /^\/mobile\/inbox\/([a-z0-9][a-z0-9._-]{0,63})(?:\/(page|triage|confirm))?$/u.exec(
        url.pathname,
      );
    if (inboxMatch !== null) {
      const inboxId = inboxMatch[1]!;
      const action = inboxMatch[2];
      if (action === "triage" && method === "POST") {
        const body = await this.readSessionJson(request);
        const context = this.requireSession(request);
        const inbox = this.inbox;
        if (inbox === undefined) {
          throw new AppError("precondition_failed", "事务整理入口未装配");
        }
        return json({
          result: inbox.triageForDevice(
            pairedDeviceActor(makeDeviceId(context.device_id)),
            {
              ...(typeof body === "object" && body !== null
                ? (body as Record<string, unknown>)
                : {}),
              inbox_item_id: inboxId,
            },
          ),
        });
      }
      if (action === "confirm" && method === "POST") {
        const body = await this.readSessionJson(request);
        const context = this.requireSession(request);
        const commitments = this.commitments;
        if (commitments === undefined) {
          throw new AppError("precondition_failed", "事务确认入口未装配");
        }
        return json({
          result: commitments.confirmForDevice(
            pairedDeviceActor(makeDeviceId(context.device_id)),
            {
              ...(typeof body === "object" && body !== null
                ? (body as Record<string, unknown>)
                : {}),
              inbox_item_id: inboxId,
            },
          ),
        });
      }
      if ((action === undefined || action === "page") && method === "GET") {
        const context = this.requireSession(request);
        const inbox = this.inbox;
        if (inbox === undefined) {
          throw new AppError("precondition_failed", "事务整理入口未装配");
        }
        const actor = pairedDeviceActor(makeDeviceId(context.device_id));
        const detail = inbox.getForDevice(actor, { inbox_item_id: inboxId });
        return action === "page"
          ? mobileHtmlResponse(
              renderMobileInboxDetailPage(detail, context.csrf_token,
                detail.source_kind === "email" ? this.emailAttachments?.listForDevice(actor, inboxId) : undefined),
            )
          : json({ inbox: detail });
      }
    }
    const factMatch = matchMobileFactPath(url.pathname);
    if (factMatch !== null) {
      const factId = factMatch[1]!;
      const action = factMatch[2];
      const facts = this.facts;
      if (facts === undefined) {
        throw new AppError("precondition_failed", "个人事实入口未装配");
      }
      if ((action === "confirm" || action === "reject" || action === "stop-use") && method === "POST") {
        const body = await this.readSessionJson(request);
        const context = this.requireSession(request);
        const actor = pairedDeviceActor(makeDeviceId(context.device_id));
        const bodyRecord =
          typeof body === "object" && body !== null
            ? (body as Record<string, unknown>)
            : {};
        const expectedRevision = bodyRecord.expected_revision;
        if (typeof expectedRevision !== "number") {
          throw new AppError("invalid_request", "缺少事实 revision");
        }
        const input = {
          ...bodyRecord,
          fact_id: factId,
          expected_revision: expectedRevision,
        };
        if (action === "stop-use") {
          if (url.search !== "") throw new AppError("invalid_request");
          facts.stopUseForDevice(actor, input);
          return json({ result: { state: "suppressed" } });
        }
        facts.getForDevice(
          actor,
          factId,
          expectedRevision,
        );
        return json({
          result:
            action === "confirm"
              ? facts.confirmForDevice(actor, input)
              : facts.rejectForDevice(actor, input),
        });
      }
      if ((action === undefined || action === "page") && method === "GET") {
        const context = this.requireSession(request);
        const detail = facts.getForDevice(
          pairedDeviceActor(makeDeviceId(context.device_id)),
          factId,
        );
        return action === "page"
          ? mobileHtmlResponse(
              renderMobileFactPage(detail, context.csrf_token),
            )
          : json({ fact: detail });
      }
    }
    if (url.pathname === "/mobile/public-chat/page" && method === "GET") {
      this.requireSession(request);
      return new Response(null, {
        status: 303,
        headers: {
          ...MOBILE_SECURITY_HEADERS,
          Location: this.agentRequests === undefined ? "/mobile" : "/mobile/agent/page",
        },
      });
    }
    if (this.agentRequests !== undefined) {
      const imagePath = mobileAgentImagePath(url.pathname);
      if (imagePath !== undefined && (method === "GET" || method === "HEAD")) {
        if (url.search !== "") throw new AppError("invalid_request");
        const context = this.requireSession(request);
        const actor = pairedDeviceActor(makeDeviceId(context.device_id));
        const { requestId, index } = imagePath;
        const image = this.agentRequests.getImageResource?.(actor, requestId, index) ??
          this.agentRequests.getImage?.(actor, requestId, index);
        if (image === undefined) throw new AppError("precondition_failed");
        if ("data" in image) {
          return imageResponse(image, method === "HEAD");
        }
        return rangeFileResponse(request, image, image.name, image.mime_type,
          () => { this.requireSession(request); }, "inline", image.representation_version);
      }
      const pcPdfPath = /\/pc-pdf\/([^/]+)(\/preview(?:\/image)?)?$/u.exec(url.pathname);
      if (pcPdfPath !== null && (method === "GET" || (method === "HEAD" && pcPdfPath[2] === undefined))) {
        const requestId = mobileAgentRequestPath(url.pathname, pcPdfPath[0]);
        const referenceId = pcPdfPath[1];
        if (requestId !== undefined && isEntityId(referenceId, "object")) {
          return await this.handlePcPdf(request, url, requestId, referenceId, pcPdfPath[2]);
        }
      }
      const pcWorkbookPath = /\/pc-workbook\/([^/]+)(\/preview)?$/u.exec(url.pathname);
      if (pcWorkbookPath !== null && (method === "GET" || (method === "HEAD" && pcWorkbookPath[2] === undefined))) {
        const requestId = mobileAgentRequestPath(url.pathname, pcWorkbookPath[0]);
        const referenceId = pcWorkbookPath[1];
        if (requestId !== undefined && isEntityId(referenceId, "object")) {
          return await this.handlePcWorkbook(request, url, requestId, referenceId, pcWorkbookPath[2] !== undefined);
        }
      }
      const pcFilePath = /\/pc-file\/([^/]+)(.*)$/u.exec(url.pathname);
      if (pcFilePath !== null && (method === "GET" || (method === "HEAD" && pcFilePath[2] === ""))) {
        const requestId = mobileAgentRequestPath(url.pathname, pcFilePath[0]);
        const referenceId = pcFilePath[1];
        const view = mobileFileView(pcFilePath[2] ?? "");
        if (requestId !== undefined && isEntityId(referenceId, "object") && view !== undefined) {
          return await this.handlePcFile(request, url, requestId, referenceId, view);
        }
      }
      const filePath = mobileAgentFileResourcePath(url.pathname);
      if (filePath !== undefined && (method === "GET" ||
          (method === "HEAD" && filePath.view.preview === undefined && filePath.view.archiveIndex === undefined))) {
        const context = this.requireSession(request);
        const actor = pairedDeviceActor(makeDeviceId(context.device_id));
        const { requestId, resource, index, view } = filePath;
        const { preview, archiveIndex } = view;
        if (preview === undefined && archiveIndex === undefined && url.search !== "") throw new AppError("invalid_request");
        const file = resource === "file"
          ? this.agentRequests.getFileResource?.(actor, requestId, index) ?? this.agentRequests.getFile?.(actor, requestId, index)
          : this.agentRequests.getOutput?.(actor, requestId, index);
        if (file === undefined) throw new AppError("precondition_failed");
        const fileHref = `/mobile/agent/${encodeURIComponent(requestId)}/${resource}/${index}`;
        if ("read" in file) return this.handleRangeFile(request, url, file, fileHref, requestId, view);
        const kind = mobileAgentPreviewKind(file.name, file.mime_type);
        if (archiveIndex !== undefined || (kind === "archive" && preview === "page")) {
          return this.handleArchivePreview(request, url, Buffer.from(file.data, "base64"),
            file.name, file.mime_type, fileHref, requestId, view);
        }
        if (preview === undefined) {
          return mobileFileResponse(request, file, () => { this.requireSession(request); });
        }
        if (kind === "pdf") {
          const bytes = Uint8Array.from(Buffer.from(file.data, "base64"));
          return await this.handlePdfPreview(request, url.searchParams, file.name, bytes, fileHref, requestId, preview);
        }
        if (preview === "image") throw new AppError("precondition_failed");
        if (kind === "text" && isMobileMarkdownFile(file.name, file.mime_type)) {
          const bytes = Buffer.from(file.data, "base64");
          const offset = url.search === ""
            ? 0
            : markdownPreviewOffset(url.searchParams, bytes.byteLength);
          const requestedEnd = url.search === ""
            ? MOBILE_TEXT_PREVIEW_MAX_BYTES
            : Math.min(bytes.byteLength, offset + MOBILE_TEXT_PREVIEW_MAX_BYTES);
          const { offset: end, source } = readTextPreviewPrefix(bytes, requestedEnd);
          if (url.search === "") {
            return mobileHtmlResponse(
              renderMobileMarkdownPreview(
                file.name,
                fileHref,
                requestId,
                source,
                end < bytes.byteLength
                  ? {
                      offset: end,
                      totalBytes: bytes.byteLength,
                      chunkBytes: MOBILE_TEXT_PREVIEW_MAX_BYTES,
                    }
                  : undefined,
              ),
            );
          }
          return json({
            html: end < bytes.byteLength
              ? renderMobileMarkdownStreaming(source)
              : renderMobileMarkdown(source),
            offset: end,
            total_bytes: bytes.byteLength,
          });
        }
        const separator = kind === "text" ? delimitedSeparator(file.name, file.mime_type) : undefined;
        if (separator !== undefined) {
          const position = delimitedPreviewPosition(url.searchParams);
          const table = await readDelimitedPreview(Buffer.from(file.data, "base64"), separator, position, request.signal);
          this.requireSession(request);
          return mobileHtmlResponse(renderMobileDelimitedPreview(file.name, fileHref, requestId, position, table), MOBILE_FILE_PREVIEW_HEADERS);
        }
        if (kind === "text") {
          if (url.search !== "") throw new AppError("invalid_request");
          const bytes = Buffer.from(file.data, "base64");
          const { offset, source, encoding } = readTextPreviewPrefix(bytes, MOBILE_TEXT_PREVIEW_MAX_BYTES);
          return mobileHtmlResponse(
            renderMobileTextPreview(
              file.name,
              fileHref,
              requestId,
              source,
              offset < bytes.byteLength,
              offset < bytes.byteLength
                ? { offset, encoding, totalBytes: bytes.byteLength, chunkBytes: MOBILE_TEXT_PREVIEW_MAX_BYTES }
                : undefined,
            ),
          );
        }
        if (resource === "output" && kind === "image") {
          if (url.search !== "") throw new AppError("invalid_request");
          return mobileHtmlResponse(renderMobileAgentOutputImagePreview(file.name, fileHref, requestId));
        }

        const worksheet = officeFormat(file.name, file.mime_type) === "xlsx" && !url.searchParams.has("offset");
        const position = previewPosition(url.searchParams, worksheet);
        const result = await this.agentRequests.previewOfficeAttachment?.(file, { ...position, max_chars: 20_000 });
        this.requireSession(request);
        if (result === undefined) throw new AppError("precondition_failed");
        return mobileHtmlResponse(
          renderMobileOfficePreview(file.name, fileHref, requestId, position, result),
          worksheet ? MOBILE_FILE_PREVIEW_HEADERS : undefined,
        );
      }
      if (url.pathname === "/mobile/agent/history" && method === "GET") {
        if (url.search !== "") throw new AppError("invalid_request");
        const context = this.requireSession(request);
        return json({
          requests: this.agentRequests.list(
            pairedDeviceActor(makeDeviceId(context.device_id)),
          ),
        });
      }
      if (url.pathname === "/mobile/agent/history/page" && method === "GET") {
        if (url.search !== "") throw new AppError("invalid_request");
        const context = this.requireSession(request);
        return mobileHtmlResponse(
          renderMobileAgentHistoryPage(
            this.agentRequests.listConversations(
              pairedDeviceActor(makeDeviceId(context.device_id)),
            ),
          ),
        );
      }
      if (url.pathname === "/mobile/agent/public-models" && method === "GET") {
        if (url.search !== "") throw new AppError("invalid_request");
        const context = this.requireSession(request);
        if (this.publicModels === undefined) {
          throw new AppError("precondition_failed", "公开模型未配置");
        }
        return json({
          catalog: this.publicModels.inspect(
            pairedDeviceActor(makeDeviceId(context.device_id)),
          ),
        });
      }
      if (url.pathname === "/mobile/agent/models" && method === "GET") {
        if (url.search !== "") throw new AppError("invalid_request");
        const context = this.requireSession(request);
        const actor = pairedDeviceActor(makeDeviceId(context.device_id));
        return json({
          config_revision: this.agentRequests.modelConfigRevision(),
          csrf_token: context.csrf_token,
          settings_html: agentModelSettingsControl(
            this.agentRequests.modelOptions(),
            this.agentRequests.defaultModelSettings(),
            "compose",
            this.modelQuotaHtml(actor),
          ),
        });
      }
      if (url.pathname === MOBILE_VOICE_TRANSCRIPTION_PATH && method === "POST") {
        if (url.search !== "") throw new AppError("invalid_request");
        return this.voiceTranscript(request);
      }
      if (url.pathname === "/mobile/agent/page" && method === "GET") {
        const context = this.requireSession(request);
        const actor = pairedDeviceActor(makeDeviceId(context.device_id));
        const promptId = proactivePromptIdFromQuery(url);
        if (promptId !== undefined) {
          const proactive = this.proactiveSuggestions;
          if (proactive === undefined) throw new AppError("precondition_failed");
          try {
            const revision = proactive.revisionStatus(actor, promptId);
            if (revision.phase === "saved") {
              return new Response(null, { status: 303, headers: { ...MOBILE_SECURITY_HEADERS, Location: revision.href } });
            }
            const proposal = proactive.getPrompt(actor, promptId);
            if (proposal.status === "approved") {
              if (!this.agentRequests.isAccepted(actor, proposal.request_id)) {
                throw new AppError("precondition_failed");
              }
              return new Response(null, {
                status: 303,
                headers: {
                  ...MOBILE_SECURITY_HEADERS,
                  Location: `/mobile/agent/${encodeURIComponent(proposal.request_id)}/page`,
                },
              });
            }
            return mobileHtmlResponse(renderMobileProactiveProposalPage(proposal, context.csrf_token,
              revision.phase === "idle" ? undefined : revision.phase));
          } catch (error) {
            if (!isAppError(error) || error.code !== "precondition_failed") throw error;
            const retryHref = error.retryClass === "safe_read" ? url.pathname + url.search : undefined;
            return mobileHtmlResponse(renderMobileProactiveUnavailablePage(retryHref), undefined, 409);
          }
        }
        return mobileHtmlResponse(
          renderMobileAgentPage(
            this.agentRequests.newRequestId(),
            context.csrf_token,
            this.agentRequests.listHandoffOptions(actor),
            this.agentRequests.modelOptions(),
            this.agentRequests.defaultModelSettings(),
            this.agentRequests.modelConfigRevision(),
            this.modelQuotaHtml(actor),
            this.transcribeVoice !== undefined,
          ),
        );
      }
      if (method === "GET" && (url.pathname === "/mobile/agent/proposals" || url.pathname === "/mobile/agent/proposals/page")) {
        const context = this.requireSession(request);
        const actor = pairedDeviceActor(makeDeviceId(context.device_id));
        const query = mobileProposalQuery(url.searchParams);
        const page = this.proactiveSuggestions?.queryPrompts(actor, query) ?? pageSuggestionPrompts([], query, this.clock.now());
        if (url.pathname === "/mobile/agent/proposals") return json(page);
        return mobileHtmlResponse(
          renderMobileProposalsPage(
            page,
            query,
            this.proactiveSuggestions?.watchStatus(actor),
            context.csrf_token,
          ),
        );
      }
      if (url.pathname === "/mobile/agent/proposals/settings" && method === "POST") {
        if (url.search !== "") throw new AppError("invalid_request");
        const body = await this.readSessionJson(request);
        const context = this.requireSession(request);
        if (this.proactiveSuggestions === undefined) throw new AppError("precondition_failed");
        const actor = pairedDeviceActor(makeDeviceId(context.device_id));
        return json({ watch: this.proactiveSuggestions.setWatchPaused(actor, body) });
      }
      const proactiveDecision = mobileProactiveDecisionPath(url.pathname);
      if (proactiveDecision?.action === "revise" && method === "GET") {
        if (url.search !== "") throw new AppError("invalid_request");
        const context = this.requireSession(request);
        const actor = pairedDeviceActor(makeDeviceId(context.device_id));
        if (this.proactiveSuggestions === undefined) throw new AppError("precondition_failed");
        return json(this.proactiveSuggestions.revisionStatus(actor, proactiveDecision.promptId));
      }
      if (proactiveDecision !== undefined && method === "POST") {
        if (url.search !== "") throw new AppError("invalid_request");
        const body = await this.readSessionJson(request);
        const context = this.requireSession(request);
        const actor = pairedDeviceActor(makeDeviceId(context.device_id));
        const { promptId, action } = proactiveDecision;
        const proactive = this.proactiveSuggestions;
        if (proactive === undefined) throw new AppError("precondition_failed");
        if (action === "revise") return json(await proactive.revisePrompt(actor, promptId, body));
        if (
          typeof body !== "object" ||
          body === null ||
          Array.isArray(body) ||
          Object.keys(body).length !== 0
        ) {
          throw new AppError("invalid_request");
        }
        if (action !== "approve") return json(proactive.decidePrompt(actor, promptId, action));
        const requestView = proactive.approvePrompt(actor, promptId, this.agentRequests);
        return agentAcceptanceResponse(request, requestView, context.csrf_token, this.agentRequests, this.renderReplySpeech !== undefined);
      }
      const uploadDraftId = mobileAgentRequestPath(url.pathname, "/uploads");
      if (uploadDraftId !== undefined && (method === "GET" || method === "POST")) {
        if (url.search !== "") throw new AppError("invalid_request");
        const body = method === "POST" ? await this.readSessionJson(request) : undefined;
        const context = this.requireSession(request);
        const actor = pairedDeviceActor(makeDeviceId(context.device_id));
        const uploads = this.agentRequests.uploads;
        if (uploads === undefined) throw new AppError("precondition_failed");
        if (method === "POST") {
          uploads.saveDraft(actor, uploadDraftId, body);
          return json({ saved: true });
        }
        const accepted = this.agentRequests.isAccepted(actor, uploadDraftId);
        return accepted
          ? json({ accepted, uploads: [] })
          : json({ accepted, uploads: uploads.list(actor, uploadDraftId), draft: uploads.draft(actor, uploadDraftId) });
      }
      const uploadPath = /\/uploads\/([^/]+)$/u.exec(url.pathname);
      if (uploadPath !== null && ["POST", "PUT", "GET", "DELETE"].includes(method)) {
        const requestId = mobileAgentRequestPath(url.pathname, uploadPath[0]);
        const uploadId = z.uuid().safeParse(uploadPath[1]);
        if (requestId !== undefined && uploadId.success) return this.handleMobileUpload(request, url, requestId, uploadId.data);
      }
      if (url.pathname === "/mobile/agent" && method === "POST") {
        if (url.search !== "") throw new AppError("invalid_request");
        const body = await this.readSessionAgentRequest(request);
        const context = this.requireSession(request);
        const requestView = this.agentRequests.submit(
          pairedDeviceActor(makeDeviceId(context.device_id)),
          body,
        );
        return agentAcceptanceResponse(request, requestView, context.csrf_token, this.agentRequests, this.renderReplySpeech !== undefined);
      }
      const agentSettingsId = mobileAgentRequestPath(
        url.pathname,
        "/settings",
      );
      if (agentSettingsId !== undefined && method === "POST") {
        if (url.search !== "") throw new AppError("invalid_request");
        const body = await this.readSessionJson(request);
        const context = this.requireSession(request);
        return json({
          request: await this.agentRequests.configureModel(
            pairedDeviceActor(makeDeviceId(context.device_id)),
            agentSettingsId,
            body,
          ),
        });
      }
      const agentSupplementId = mobileAgentRequestPath(
        url.pathname,
        "/supplement",
      );
      if (agentSupplementId !== undefined && method === "POST") {
        if (url.search !== "") throw new AppError("invalid_request");
        const body = await this.readSessionJson(request);
        const context = this.requireSession(request);
        return json({
          request: await this.agentRequests.supplement(
            pairedDeviceActor(makeDeviceId(context.device_id)),
            agentSupplementId,
            body,
          ),
        });
      }
      const agentClearQueueId = mobileAgentRequestPath(
        url.pathname,
        "/queue/clear",
      );
      if (agentClearQueueId !== undefined && method === "POST") {
        if (url.search !== "") throw new AppError("invalid_request");
        const body = await this.readSessionJson(request);
        const context = this.requireSession(request);
        return json({
          request: await this.agentRequests.clearQueuedInput(
            pairedDeviceActor(makeDeviceId(context.device_id)),
            agentClearQueueId,
            body,
          ),
        });
      }
      const agentStopId = mobileAgentRequestPath(url.pathname, "/stop");
      if (agentStopId !== undefined && method === "POST") {
        if (url.search !== "") throw new AppError("invalid_request");
        const body = await this.readSessionJson(request);
        const context = this.requireSession(request);
        return json({
          request: await this.agentRequests.stop(
            pairedDeviceActor(makeDeviceId(context.device_id)),
            agentStopId,
            body,
          ),
        });
      }
      const delegationStartId = mobileAgentRequestPath(url.pathname, "/delegation/start");
      const delegationCancelId = mobileAgentRequestPath(url.pathname, "/delegation/cancel");
      const delegationSteerId = mobileAgentRequestPath(url.pathname, "/delegation/steer");
      const delegationRequestId = delegationStartId ?? delegationCancelId ?? delegationSteerId ??
        mobileAgentRequestPath(url.pathname, "/delegation/reconcile");
      const delegationAction = delegationStartId !== undefined ? this.agentRequests.startDelegation
        : delegationCancelId !== undefined ? this.agentRequests.cancelDelegation
          : delegationSteerId !== undefined ? this.agentRequests.steerDelegation
            : this.agentRequests.reconcileDelegation;
      if (delegationRequestId !== undefined && method === "POST" && delegationAction !== undefined) {
        if (url.search !== "") throw new AppError("invalid_request");
        const body = await this.readSessionJson(request);
        const context = this.requireSession(request);
        const view = await delegationAction.call(
          this.agentRequests, pairedDeviceActor(makeDeviceId(context.device_id)), delegationRequestId, body,
        );
        return json({ delegations: view.delegations ?? [], delegation_html: renderMobileDelegationCards(view) });
      }
      const delegationSource = /\/delegation\/([^/]+)\/source\/([1-9][0-9]{0,2})\/page$/u.exec(url.pathname);
      if (delegationSource !== null && method === "GET" && this.agentRequests.getDelegationSource !== undefined) {
        const requestId = mobileAgentRequestPath(url.pathname, delegationSource[0]);
        const [, delegationId, sourceIndex] = delegationSource;
        if (requestId === undefined || !isEntityId(delegationId, "operation") || url.search !== "") throw new AppError("invalid_request");
        const context = this.requireSession(request);
        const actor = pairedDeviceActor(makeDeviceId(context.device_id));
        try {
          const source = await this.agentRequests.getDelegationSource(actor, requestId, delegationId, Number(sourceIndex), request.signal);
          this.requireSession(request);
          return mobileHtmlResponse(renderMobileDelegationSourcePage(requestId, source));
        } catch (error) {
          if (!(error instanceof AppError) || error.code !== "precondition_failed") throw error;
          this.requireSession(request);
          return mobileHtmlResponse(renderMobilePcFileUnavailablePage(requestId), undefined, 409);
        }
      }
      const attachmentSaveRequest = mobileAgentRequestPath(url.pathname, "/attachment-save/decision");
      const decisionRequest = attachmentSaveRequest ?? mobileAgentRequestPath(url.pathname, "/public-query/decision");
      const decide = attachmentSaveRequest === undefined
        ? this.agentRequests.decidePublicQuery
        : this.agentRequests.decideAttachmentSave;
      if (decisionRequest !== undefined && method === "POST" && decide !== undefined) {
        if (url.search !== "") throw new AppError("invalid_request");
        const body = await this.readSessionJson(request);
        const context = this.requireSession(request);
        decide.call(
          this.agentRequests,
          pairedDeviceActor(makeDeviceId(context.device_id)),
          decisionRequest,
          body,
          () => { this.requireSession(request); },
        );
        return json({ accepted: true });
      }
      const agentCompactId = mobileAgentRequestPath(url.pathname, "/context/compact");
      if (agentCompactId !== undefined && method === "POST") {
        if (url.search !== "") throw new AppError("invalid_request");
        const body = await this.readSessionJson(request);
        const context = this.requireSession(request);
        return json({
          request: await this.agentRequests.compactContext(
            pairedDeviceActor(makeDeviceId(context.device_id)),
            agentCompactId,
            body,
          ),
        });
      }
      const agentForgetId = mobileAgentRequestPath(url.pathname, "/forget");
      if (agentForgetId !== undefined && method === "POST") {
        if (url.search !== "") throw new AppError("invalid_request");
        const body = await this.readSessionJson(request);
        const context = this.requireSession(request);
        return json({
          request: this.agentRequests.forget(
            pairedDeviceActor(makeDeviceId(context.device_id)),
            { ...body as Record<string, unknown>, request_id: agentForgetId },
          ),
        });
      }
      const agentEventsId = mobileAgentRequestPath(
        url.pathname,
        "/events",
      );
      if (agentEventsId !== undefined && method === "GET") {
        if (url.search !== "") throw new AppError("invalid_request");
        const context = this.requireSession(request);
        return mobileAgentEventResponse(
          request,
          this.agentRequests,
          pairedDeviceActor(makeDeviceId(context.device_id)),
          agentEventsId,
          () => { this.requireSession(request); },
          (view) => renderMobileAgentResults(view, this.renderReplySpeech !== undefined),
          this.observeAgentStream,
        );
      }
      const agentSpeechId = mobileAgentRequestPath(url.pathname, "/speech");
      if (agentSpeechId !== undefined && method === "POST") {
        if (url.search !== "") throw new AppError("invalid_request");
        return this.replySpeechPart(request, agentSpeechId, this.agentRequests);
      }
      const agentContinuationId = mobileAgentRequestPath(
        url.pathname,
        "/continue",
      );
      if (agentContinuationId !== undefined && method === "GET") {
        if (url.search !== "") throw new AppError("invalid_request");
        const context = this.requireSession(request);
        const actor = pairedDeviceActor(makeDeviceId(context.device_id));
        const parent = this.agentRequests.continuation(actor, agentContinuationId);
        return mobileHtmlResponse(
          renderMobileAgentContinuationPage(
            parent,
            this.agentRequests.thread(actor, parent.request_id, 3),
            this.agentRequests.newRequestId(),
            context.csrf_token,
            this.agentRequests.listHandoffOptions(actor),
            this.agentRequests.modelOptions(),
            this.agentRequests.defaultModelSettings(),
            this.agentRequests.modelConfigRevision(),
            this.modelQuotaHtml(actor),
            this.transcribeVoice !== undefined,
          ),
        );
      }
      const agentThreadPageId = mobileAgentRequestPath(
        url.pathname,
        "/thread/page",
      );
      if (agentThreadPageId !== undefined && method === "GET") {
        if (url.search !== "") throw new AppError("invalid_request");
        const context = this.requireSession(request);
        return mobileHtmlResponse(
          renderMobileAgentThreadPage(
            this.agentRequests.thread(
              pairedDeviceActor(makeDeviceId(context.device_id)),
              agentThreadPageId,
            ),
          ),
        );
      }
      const agentThreadId = mobileAgentRequestPath(url.pathname, "/thread");
      if (agentThreadId !== undefined && method === "GET") {
        if (url.search !== "") throw new AppError("invalid_request");
        const context = this.requireSession(request);
        return json({
          thread: this.agentRequests.thread(
            pairedDeviceActor(makeDeviceId(context.device_id)),
            agentThreadId,
          ),
        });
      }
      const groupResourceMatch =
        /\/group-message\/([1-9][0-9]?)\/resources\/([0-9]{1,2})$/u.exec(
          url.pathname,
        );
      const groupResourceRequestId = groupResourceMatch === null
        ? undefined
        : mobileAgentRequestPath(url.pathname, groupResourceMatch[0]);
      if (
        groupResourceRequestId !== undefined &&
        groupResourceMatch !== null &&
        method === "GET"
      ) {
        if (url.search !== "") throw new AppError("invalid_request");
        const context = this.requireSession(request);
        const actor = pairedDeviceActor(makeDeviceId(context.device_id));
        const source = this.agentRequests.getGroupMessageSource?.(
          actor,
          groupResourceRequestId,
          Number(groupResourceMatch[1]),
        );
        if (this.conversations === undefined || source === undefined) {
          throw new AppError("precondition_failed");
        }
        const resource = await this.conversations.readMessageResource(
          actor,
          source.message,
          Number(groupResourceMatch[2]),
          source.resource_version,
        );
        this.requireSession(request);
        const headers = new Headers(MOBILE_SECURITY_HEADERS);
        const previewKind = mobileAgentPreviewKind(
          resource.name,
          resource.mime_type,
        );
        headers.set(
          "Content-Type",
          previewKind === "text"
            ? "text/plain; charset=utf-8"
            : previewKind === "pdf"
              ? "application/pdf"
              : resource.mime_type,
        );
        headers.set(
          "Content-Disposition",
          contentDisposition(
            previewKind !== "download" &&
              previewKind !== "office" &&
              previewKind !== "archive"
              ? "inline"
              : "attachment",
            resource.name,
          ),
        );
        if (resource.byte_length !== undefined) {
          headers.set("Content-Length", String(resource.byte_length));
        }
        return new Response(resource.body, { status: 200, headers });
      }
      const groupMessageMatch = /\/group-message\/([1-9][0-9]?)$/u.exec(url.pathname);
      const groupMessageRequestId = groupMessageMatch === null
        ? undefined
        : mobileAgentRequestPath(url.pathname, groupMessageMatch[0]);
      if (groupMessageRequestId !== undefined && groupMessageMatch !== null && method === "GET") {
        if (url.search !== "") throw new AppError("invalid_request");
        const context = this.requireSession(request);
        const actor = pairedDeviceActor(makeDeviceId(context.device_id));
        const source = this.agentRequests.getGroupMessageSource?.(
          actor, groupMessageRequestId, Number(groupMessageMatch[1]),
        );
        if (this.conversations === undefined || source === undefined) {
          throw new AppError("precondition_failed");
        }
        const result = await this.conversations.readMessageSource(actor, source.message, source.resource_version).then(
          (message) => ({ message, status: 200 }),
          (error: unknown) => {
            const safe = safeErrorView(error);
            return { message: safe.message, status: statusFor(safe.code) };
          },
        );
        this.requireSession(request);
        return mobileHtmlResponse(
          renderMobileAgentGroupMessagePage(
            groupMessageRequestId,
            result.message,
            Number(groupMessageMatch[1]),
          ),
          undefined,
          result.status,
        );
      }
      const agentPageId = mobileAgentRequestPath(url.pathname, "/page");
      const agentRetryPageId = mobileAgentRequestPath(
        url.pathname,
        "/retry/page",
      );
      if (agentRetryPageId !== undefined && method === "GET") {
        if (url.search !== "") throw new AppError("invalid_request");
        const context = this.requireSession(request);
        const actor = pairedDeviceActor(makeDeviceId(context.device_id));
        const source = this.agentRequests.get(actor, agentRetryPageId);
        if (source.can_retry_from_turn !== true) {
          throw new AppError("precondition_failed", "这一轮暂不能重新尝试");
        }
        return mobileHtmlResponse(
          renderMobileAgentRetryPage(
            source,
            this.agentRequests.newRequestId(),
            context.csrf_token,
            this.agentRequests.modelOptions(),
            source.model_settings ?? this.agentRequests.defaultModelSettings(),
            this.agentRequests.modelConfigRevision(),
            this.modelQuotaHtml(actor),
          ),
        );
      }
      if (agentPageId !== undefined && method === "GET") {
        if (url.search !== "") throw new AppError("invalid_request");
        const context = this.requireSession(request);
        const actor = pairedDeviceActor(makeDeviceId(context.device_id));
        return mobileHtmlResponse(
          renderMobileAgentRequestPage(
            this.agentRequests.get(actor, agentPageId),
            this.agentRequests.newRequestId(),
            context.csrf_token,
            this.agentRequests.modelOptions(),
            this.agentRequests.modelConfigRevision(),
            "document",
            this.modelQuotaHtml(actor),
            this.renderReplySpeech !== undefined,
          ),
        );
      }
      const agentRequestId = mobileAgentRequestPath(url.pathname);
      if (agentRequestId !== undefined && method === "GET") {
        const checkAcceptance = url.search === "?accepted=1";
        if (url.search !== "" && !checkAcceptance) throw new AppError("invalid_request");
        const context = this.requireSession(request);
        const actor = pairedDeviceActor(makeDeviceId(context.device_id));
        if (checkAcceptance) {
          return json({ accepted: this.agentRequests.isAccepted(actor, agentRequestId) });
        }
        return json({
          request: this.agentRequests.get(actor, agentRequestId),
        });
      }
    }
    // NEXT-06 切片 3：已配对手机的只读回顾；窗口由服务端时钟派生。
    if (url.pathname === "/mobile/review" && method === "GET") {
      const context = this.requireSession(request);
      return json({ review: this.readReview(context, url) });
    }
    if (url.pathname === "/mobile/review/page" && method === "GET") {
      const context = this.requireSession(request);
      return mobileHtmlResponse(
        renderMobileReviewPage(this.readReview(context, url)),
      );
    }
    // LATER-01：已配对手机只读查看合成改进候选；不批准、不决定、不激活。
    if (url.pathname === "/mobile/improvement" && method === "GET") {
      const context = this.requireSession(request);
      const view = this.requireImprovementReview().listForDevice(
        pairedDeviceActor(makeDeviceId(context.device_id)),
      );
      return json({ view });
    }
    if (url.pathname === "/mobile/improvement/page" && method === "GET") {
      const context = this.requireSession(request);
      const view = this.requireImprovementReview().listForDevice(
        pairedDeviceActor(makeDeviceId(context.device_id)),
      );
      return mobileHtmlResponse(renderMobileImprovementListPage(view, this.improvementCandidates !== undefined));
    }
    // LATER-03 切片 5：已配对手机的扩展槽位与恢复核对只读查看。
    if (url.pathname === "/mobile/extension" && method === "GET") {
      const context = this.requireSession(request);
      const view = this.requireExtensionActivations().listForDevice(
        pairedDeviceActor(makeDeviceId(context.device_id)),
      );
      return json({ view });
    }
    if (url.pathname === "/mobile/extension/page" && method === "GET") {
      const context = this.requireSession(request);
      const view = this.requireExtensionActivations().listForDevice(
        pairedDeviceActor(makeDeviceId(context.device_id)),
      );
      return mobileHtmlResponse(renderMobileExtensionPage(view));
    }
    if (url.pathname === "/mobile/extension/recovery" && method === "GET") {
      const context = this.requireSession(request);
      const view = this.requireExtensionActivations().recoveryForDevice(
        pairedDeviceActor(makeDeviceId(context.device_id)),
      );
      return json({ recovery: view });
    }
    if (url.pathname === "/mobile/cloud-draft" && method === "GET") {
      const context = this.requireSession(request);
      const view = this.requireCloudDrafts().listForDevice(
        pairedDeviceActor(makeDeviceId(context.device_id)),
      );
      return json({ cloudDrafts: view });
    }
    if (url.pathname === "/mobile/cloud-draft/page" && method === "GET") {
      const context = this.requireSession(request);
      const view = this.requireCloudDrafts().listForDevice(
        pairedDeviceActor(makeDeviceId(context.device_id)),
      );
      return mobileHtmlResponse(renderMobileCloudDraftPage(view));
    }
    const cloudDraftCreate = matchMobileCloudDraftCreatePath(url.pathname);
    if (cloudDraftCreate !== null && this.cloudDraftCreate !== undefined) {
      const [, planId, action] = cloudDraftCreate;
      const reference = { plan_id: planId };
      if (method === "GET" && (action === undefined || action === "page")) {
        const context = this.requireSession(request);
        const view = this.cloudDraftCreate.getForDevice(
          pairedDeviceActor(makeDeviceId(context.device_id)), reference,
        );
        return action === "page"
          ? mobileHtmlResponse(renderMobileCloudDraftCreatePage(view, context.csrf_token))
          : json({ plan: view });
      }
      if (method === "POST" && (action === "approve" || action === "dispatch" || action === "reconcile" ||
          action === "observe" || action === "prepare-delete")) {
        const body = await this.readSessionJson(request);
        const context = this.requireSession(request);
        const actor = pairedDeviceActor(makeDeviceId(context.device_id));
        if (typeof body !== "object" || body === null || Array.isArray(body)) {
          throw new AppError("invalid_request");
        }
        const input = { ...body, ...reference };
        if (action === "approve") {
          return json({ result: this.cloudDraftCreate.approveForDevice(actor, input) });
        }
        if (action === "observe") {
          return json({ observation: await this.cloudDraftCreate.observe(actor, input) });
        }
        if (action === "prepare-delete") {
          const { preview } = this.cloudDraftCreate.prepareDeleteFromPlan(actor, input);
          return json({ href: `${mobileCloudDraftCreatePath(preview.plan_id)}/page` });
        }
        const result = action === "dispatch"
          ? await this.cloudDraftCreate.dispatchForDevice(actor, input)
          : await this.cloudDraftCreate.reconcile(actor, input);
        return json({ result: { state: result.state, verification: result.receipt?.verification } });
      }
    }
    const cloudDraftMatch =
      /^\/mobile\/cloud-draft\/([a-z0-9][a-z0-9._-]{0,63})$/u.exec(url.pathname);
    if (cloudDraftMatch !== null && method === "GET") {
      const context = this.requireSession(request);
      const summary = this.requireCloudDrafts().getForDevice(
        pairedDeviceActor(makeDeviceId(context.device_id)),
        { cloud_draft_id: cloudDraftMatch[1]! },
      );
      return json({ cloudDraft: summary });
    }
    if (url.pathname === "/mobile/email-variant" && method === "GET") {
      const context = this.requireSession(request);
      const view = this.requireEmailVariants().listForDevice(
        pairedDeviceActor(makeDeviceId(context.device_id)),
      );
      return json({ variants: view });
    }
    if (url.pathname === "/mobile/email-variant/page" && method === "GET") {
      const context = this.requireSession(request);
      const view = this.requireEmailVariants().listForDevice(
        pairedDeviceActor(makeDeviceId(context.device_id)),
      );
      return mobileHtmlResponse(renderMobileEmailVariantPage(view));
    }
    const emailVariantMatch =
      /^\/mobile\/email-variant\/([a-z0-9][a-z0-9._-]{0,63})$/u.exec(
        url.pathname,
      );
    if (emailVariantMatch !== null && method === "GET") {
      const context = this.requireSession(request);
      const summary = this.requireEmailVariants().getForDevice(
        pairedDeviceActor(makeDeviceId(context.device_id)),
        { variant_id: emailVariantMatch[1]! },
      );
      return json({ variant: summary });
    }
    if (url.pathname === "/mobile/extension/change" && method === "GET") {
      const context = this.requireSession(request);
      const view = this.requireExtensionChanges().listForDevice(
        pairedDeviceActor(makeDeviceId(context.device_id)),
      );
      return json({ changes: view });
    }
    if (url.pathname === "/mobile/extension/change/page" && method === "GET") {
      const context = this.requireSession(request);
      const view = this.requireExtensionChanges().listForDevice(
        pairedDeviceActor(makeDeviceId(context.device_id)),
      );
      return mobileHtmlResponse(renderMobileExtensionChangeListPage(view));
    }
    const extensionChangeMatch =
      /^\/mobile\/extension\/change\/([a-z0-9][a-z0-9._-]{0,63})(\/page)?$/u.exec(
        url.pathname,
      );
    if (extensionChangeMatch !== null && method === "GET") {
      const context = this.requireSession(request);
      const detail = this.requireExtensionChanges().reviewForDevice(
        pairedDeviceActor(makeDeviceId(context.device_id)),
        { change_id: extensionChangeMatch[1]! },
      );
      return extensionChangeMatch[2] === undefined
        ? json({ change: detail })
        : mobileHtmlResponse(renderMobileExtensionChangePage(detail));
    }
    if (url.pathname === "/mobile/extension/acceptance" && method === "GET") {
      const context = this.requireSession(request);
      const view = this.requireExtensionAcceptances().listForDevice(
        pairedDeviceActor(makeDeviceId(context.device_id)),
      );
      return json({ acceptance: view });
    }
    if (
      url.pathname === "/mobile/extension/acceptance/page" &&
      method === "GET"
    ) {
      const context = this.requireSession(request);
      const view = this.requireExtensionAcceptances().listForDevice(
        pairedDeviceActor(makeDeviceId(context.device_id)),
      );
      return mobileHtmlResponse(renderMobileExtensionAcceptancePage(view));
    }
    if (url.pathname === "/mobile/extension/tasks" && method === "GET") {
      const context = this.requireSession(request);
      const view = this.requireExtensionActivations().tasksForDevice(
        pairedDeviceActor(makeDeviceId(context.device_id)),
      );
      return json({ tasks: view });
    }
    if (url.pathname === "/mobile/extension/tasks/page" && method === "GET") {
      const context = this.requireSession(request);
      const view = this.requireExtensionActivations().tasksForDevice(
        pairedDeviceActor(makeDeviceId(context.device_id)),
      );
      return mobileHtmlResponse(renderMobileExtensionTaskPage(view));
    }
    if (
      url.pathname === "/mobile/extension/recovery/page" &&
      method === "GET"
    ) {
      const context = this.requireSession(request);
      const view = this.requireExtensionActivations().recoveryForDevice(
        pairedDeviceActor(makeDeviceId(context.device_id)),
      );
      return mobileHtmlResponse(renderMobileExtensionRecoveryPage(view));
    }
    const improvementMatch =
      /^\/mobile\/improvement\/([a-z0-9][a-z0-9._-]{0,63})(\/page)?$/u.exec(
        url.pathname,
      );
    if (improvementMatch !== null && method === "GET") {
      const context = this.requireSession(request);
      const detail = this.requireImprovementReview().reviewForDevice(
        pairedDeviceActor(makeDeviceId(context.device_id)),
        { candidate_id: improvementMatch[1]! },
      );
      return improvementMatch[2] === undefined
        ? json({ candidate: detail })
        : mobileHtmlResponse(renderMobileImprovementPage(
          detail, this.improvementCandidates === undefined ? undefined : context.csrf_token,
        ));
    }
    const improvementRejectMatch =
      /^\/mobile\/improvement\/([a-z0-9][a-z0-9._-]{0,63})\/reject$/u.exec(
        url.pathname,
      );
    if (improvementRejectMatch !== null && method === "POST") {
      const body = await this.readSessionJson(request);
      const context = this.requireSession(request);
      const result = this.requireImprovementCandidates().rejectForDevice(
        pairedDeviceActor(makeDeviceId(context.device_id)),
        {
          ...(typeof body === "object" && body !== null
            ? (body as Record<string, unknown>)
            : {}),
          candidate_id: improvementRejectMatch[1]!,
        },
      );
      return json({ result });
    }
    // §9.1：手机可签发审查批准，但仍不激活或部署候选。
    const improvementApproveMatch =
      /^\/mobile\/improvement\/([a-z0-9][a-z0-9._-]{0,63})\/approve$/u.exec(
        url.pathname,
      );
    if (improvementApproveMatch !== null && method === "POST") {
      const body = await this.readSessionJson(request);
      const context = this.requireSession(request);
      const result = this.requireImprovementCandidates().approveForDevice(
        pairedDeviceActor(makeDeviceId(context.device_id)),
        {
          ...(typeof body === "object" && body !== null
            ? (body as Record<string, unknown>)
            : {}),
          candidate_id: improvementApproveMatch[1]!,
        },
      );
      return json({ result });
    }
    const planPageId = planPath(url.pathname, "/page");
    if (planPageId !== undefined && method === "GET") {
      return mobileHtmlResponse(this.inlinePlanPage(request, "email_action", planPageId));
    }
    // NEXT-01 切片 5：草稿文本修订页面与 JSON 入口；修订不产生远端效果。
    const draftPageId = draftPath(url.pathname, "/page");
    if (draftPageId !== undefined && method === "GET") {
      const context = this.requireSession(request);
      const actor = pairedDeviceActor(makeDeviceId(context.device_id));
      const preview = this.drafts.getDevicePreview(actor, {
        draft_id: draftPageId,
      });
      // 只有可补绑的草稿才读取候选标题，避免无关页面读取其他私密标题。
      const commitmentCandidates = preview.can_bind_commitment
        ? this.drafts.listBindableCommitments(actor)
        : [];
      return mobileHtmlResponse(
        renderMobileDraftPage(
          preview,
          context.csrf_token,
          commitmentCandidates,
          this.cloudDraftCreate?.findEffectForDevice(actor, preview.draft_id),
        ),
      );
    }
    if (url.pathname === "/mobile/commitments" && method === "GET") {
      const context = this.requireSession(request);
      return json({
        commitments: this.drafts.listBindableCommitments(
          pairedDeviceActor(makeDeviceId(context.device_id)),
        ),
      });
    }
    // NEXT-04 切片 2：只补绑来源事务；不改变 revision、不生成计划或批准。
    if (url.pathname === "/mobile/drafts/bind" && method === "POST") {
      const body = await this.readSessionJson(request);
      const context = this.requireSession(request);
      return json({
        result: this.drafts.bindCommitmentFromDevice(
          pairedDeviceActor(makeDeviceId(context.device_id)),
          body,
        ),
      });
    }
    if (url.pathname === "/mobile/drafts/revise" && method === "POST") {
      const body = await this.readSessionJson(request);
      const context = this.requireSession(request);
      return json({
        result: this.drafts.reviseFromDevice(
          pairedDeviceActor(makeDeviceId(context.device_id)),
          body,
        ),
      });
    }
    const draftDetailId = draftPath(url.pathname);
    if (draftDetailId !== undefined && method === "GET") {
      const context = this.requireSession(request);
      return json({
        draft: this.drafts.getDevicePreview(
          pairedDeviceActor(makeDeviceId(context.device_id)),
          { draft_id: draftDetailId },
        ),
      });
    }
    // NEXT-03：按台账安全引用打开已认证的详情页；课程上传暂不开放手机批准。
    const ledgerPage = ledgerPagePath(url.pathname);
    if (ledgerPage !== undefined && method === "GET") {
      const context = this.requireSession(request);
      const actor = pairedDeviceActor(makeDeviceId(context.device_id));
      const link = this.ledger.resolve(actor, {
        ledger: ledgerPage.ledger,
        link_ref: ledgerPage.linkRef,
      });
      switch (link.detail.ledger) {
        case "email_action":
          return mobileHtmlResponse(
            renderMobilePlanPage(
              this.deviceApprovals.getPlanPreview(actor, {
                plan_id: link.detail.record_id,
              }),
              context.csrf_token,
              this.emailPreviewOnly,
            ),
          );
        case "social_react":
          return mobileHtmlResponse(
            renderMobileSocialPlanPage(
              this.deviceApprovals.getSocialPlanPreview(actor, {
                plan_id: link.detail.record_id,
              }),
              context.csrf_token,
            ),
          );
        case "course_submission":
          return mobileHtmlResponse(
            renderMobileCourseSubmissionPlanPage(
              this.deviceApprovals.getCourseSubmissionPlanPreview(actor, {
                plan_id: link.detail.record_id,
              }),
              context.csrf_token,
            ),
          );
        case "course_upload":
          throw new AppError(
            "precondition_failed",
            "课程上传尚未提供手机批准",
          );
        case "message_send":
          return mobileHtmlResponse(
            renderMobileMessagePlanPage(
              this.deviceApprovals.getMessagePlanPreview(actor, {
                plan_id: link.detail.record_id,
              }),
              context.csrf_token,
            ),
          );
      }
    }
    if (url.pathname === "/mobile/ledger" && method === "GET") {
      const context = this.requireSession(request);
      return mobileHtmlResponse(
        renderMobileLedgerPage(
          this.ledger.view(
            pairedDeviceActor(makeDeviceId(context.device_id)),
          ),
          context.csrf_token,
        ),
      );
    }
    if (url.pathname === "/mobile/ledger/maintenance" && method === "GET") {
      const context = this.requireSession(request);
      return json({
        maintenance: this.ledger.view(
          pairedDeviceActor(makeDeviceId(context.device_id)),
        ),
      });
    }
    if (url.pathname === "/mobile/ledger/reconcile" && method === "POST") {
      const body = await this.readSessionJson(request);
      const context = this.requireSession(request);
      const result = await this.ledger.reconcile(
        pairedDeviceActor(makeDeviceId(context.device_id)),
        body,
      );
      return json({
        result,
        ...(result.outcome === "reconciled"
          ? this.inlinePlanUpdate(request, result.ledger, result.record_id)
          : {}),
      });
    }
    // NEXT-01：只重送同一低敏通知；服务端按台账主键定位 Delivery。
    if (
      url.pathname === "/mobile/ledger/notification/retry" &&
      method === "POST"
    ) {
      const body = await this.readSessionJson(request);
      const context = this.requireSession(request);
      return json({
        result: await this.ledger.retryNotification(
          pairedDeviceActor(makeDeviceId(context.device_id)),
          body,
        ),
      });
    }
    const ledgerCard = ledgerPreviewPath(url.pathname);
    if (ledgerCard !== undefined && method === "GET") {
      const context = this.requireSession(request);
      const actor = pairedDeviceActor(makeDeviceId(context.device_id));
      const link = this.ledger.resolve(actor, {
        ledger: ledgerCard.ledger,
        link_ref: ledgerCard.linkRef,
      });
      return json({
        preview: this.ledger.preview(actor, {
          ledger: link.detail.ledger,
          record_id: link.detail.record_id,
        }),
      });
    }
    const ledgerLink = ledgerPath(url.pathname);
    if (ledgerLink !== undefined && method === "GET") {
      const context = this.requireSession(request);
      return json({
        link: this.ledger.resolve(
          pairedDeviceActor(makeDeviceId(context.device_id)),
          { ledger: ledgerLink.ledger, link_ref: ledgerLink.linkRef },
        ),
      });
    }
    const detailId = planPath(url.pathname);
    if (detailId !== undefined && method === "GET") {
      const context = this.requireSession(request);
      return json({
        plan: this.deviceApprovals.getPlanPreview(
          pairedDeviceActor(makeDeviceId(context.device_id)),
          { plan_id: detailId },
        ),
      });
    }
    const challengePlanId = planPath(url.pathname, "/challenge");
    if (challengePlanId !== undefined && method === "POST") {
      const context = this.requireSession(request);
      if (this.emailPreviewOnly) throw new AppError("scope_denied");
      const preview = this.deviceApprovals.requestApprovalChallenge(
        pairedDeviceActor(makeDeviceId(context.device_id)),
        { plan_id: challengePlanId },
      );
      return json({
        preview: {
          ...this.confirmation(context, preview),
          challenge_id: preview.challenge_id,
          plan_id: preview.plan_id,
          plan_revision: preview.plan_revision,
          challenge_digest: preview.challenge_digest,
          expires_at: preview.expires_at,
          origin: preview.origin,
          effect: preview.effect,
          dispatch_requires_separate_request:
            preview.dispatch_requires_separate_request,
          view: preview.view,
          attachment_summaries: preview.attachment_summaries,
        },
      });
    }
    const approveId = planPath(url.pathname, "/approve");
    if (approveId !== undefined && method === "POST") {
      const body = await this.readSessionJson(request);
      const context = this.requireSession(request);
      if (this.emailPreviewOnly) throw new AppError("scope_denied");
      const approval = this.deviceApprovals.approveActionWithWebAuthn(
        pairedDeviceActor(makeDeviceId(context.device_id)),
        body,
        approveId,
        this.tailscale?.approve(context, body),
      );
      return json({
        approval: {
          approval_id: approval.approval_id,
          plan_id: approval.plan_id,
          plan_revision: approval.plan_revision,
          state: approval.state,
          expires_at: approval.expires_at,
          surface: approval.approver.surface,
        },
        ...this.inlinePlanUpdate(request, "email_action", approveId),
      });
    }
    const returnId = planPath(url.pathname, "/return");
    if (returnId !== undefined && method === "POST") {
      const body = await this.readSessionJson(request);
      const context = this.requireSession(request);
      return json({
        result: this.deviceApprovals.returnForRevision(
          pairedDeviceActor(makeDeviceId(context.device_id)),
          { ...(body as Record<string, unknown>), plan_id: returnId },
        ),
        ...this.inlinePlanUpdate(request, "email_action", returnId),
      });
    }
    const dispatchId = planPath(url.pathname, "/dispatch");
    if (dispatchId !== undefined && method === "POST") {
      const body = await this.readSessionJson(request);
      const context = this.requireSession(request);
      if (this.emailPreviewOnly) throw new AppError("scope_denied");
      const outcome = await this.deviceApprovals.dispatchApprovedPlan(
        pairedDeviceActor(makeDeviceId(context.device_id)),
        { ...(body as Record<string, unknown>), plan_id: dispatchId },
      );
      return json({
        dispatch: {
          plan_id: outcome.plan.plan_id,
          revision: outcome.plan.revision,
          execution_state: outcome.plan.execution_state,
          receipt_state: outcome.receipt.execution_state,
          verification: outcome.receipt.verification,
        },
        ...this.inlinePlanUpdate(request, "email_action", dispatchId),
      });
    }
    // NEXT-03：social 与课程提交的页面、预览、挑战、批准与独立派发。
    // 批准只签发各自计划；派发是另一个请求，客户端不能合并两步。
    const scopedPage = scopedPlanPath(url.pathname, "/page");
    if (scopedPage !== undefined && method === "GET") {
      if (scopedPage.scope !== "social") {
        const ledger = scopedPage.scope === "message" ? "message_send" : "course_submission";
        return mobileHtmlResponse(this.inlinePlanPage(request, ledger, scopedPage.planId));
      }
      const context = this.requireSession(request);
      const actor = pairedDeviceActor(makeDeviceId(context.device_id));
      return mobileHtmlResponse(
        renderMobileSocialPlanPage(
          this.deviceApprovals.getSocialPlanPreview(actor, {
            plan_id: scopedPage.planId,
          }),
          context.csrf_token,
        ),
      );
    }
    const scopedDetail = scopedPlanPath(url.pathname);
    if (scopedDetail !== undefined && method === "GET") {
      const context = this.requireSession(request);
      const actor = pairedDeviceActor(makeDeviceId(context.device_id));
      return json({
        plan:
          scopedDetail.scope === "social"
            ? this.deviceApprovals.getSocialPlanPreview(actor, {
                plan_id: scopedDetail.planId,
              })
            : scopedDetail.scope === "message"
              ? this.deviceApprovals.getMessagePlanPreview(actor, {
                  plan_id: scopedDetail.planId,
                })
              : this.deviceApprovals.getCourseSubmissionPlanPreview(actor, {
                  plan_id: scopedDetail.planId,
                }),
      });
    }
    const scopedChallenge = scopedPlanPath(url.pathname, "/challenge");
    if (scopedChallenge !== undefined && method === "POST") {
      const context = this.requireSession(request);
      const actor = pairedDeviceActor(makeDeviceId(context.device_id));
      if (scopedChallenge.scope === "social") {
        const preview =
          this.deviceApprovals.requestSocialApprovalChallenge(actor, {
            plan_id: scopedChallenge.planId,
          });
        return json({
          preview: {
            ledger: "social_react",
            ...this.confirmation(context, preview),
            challenge_id: preview.challenge_id,
            subject_kind: preview.subject_kind,
            plan_id: preview.plan_id,
            plan_revision: preview.plan_revision,
            challenge_digest: preview.challenge_digest,
            expires_at: preview.expires_at,
            origin: preview.origin,
            effect: preview.effect,
            dispatch_requires_separate_request:
              preview.dispatch_requires_separate_request,
            view: preview.view,
          },
        });
      }
      if (scopedChallenge.scope === "message") {
        const preview =
          this.deviceApprovals.requestMessageApprovalChallenge(actor, {
            plan_id: scopedChallenge.planId,
          });
        return json({
          preview: {
            ledger: "message_send",
            ...this.confirmation(context, preview),
            challenge_id: preview.challenge_id,
            subject_kind: preview.subject_kind,
            plan_id: preview.plan_id,
            plan_revision: preview.plan_revision,
            challenge_digest: preview.challenge_digest,
            expires_at: preview.expires_at,
            origin: preview.origin,
            effect: preview.effect,
            dispatch_requires_separate_request:
              preview.dispatch_requires_separate_request,
            view: preview.view,
          },
        });
      }
      const preview =
        this.deviceApprovals.requestCourseSubmissionApprovalChallenge(actor, {
          plan_id: scopedChallenge.planId,
        });
      return json({
        preview: {
          ledger: "course_submission",
          ...this.confirmation(context, preview),
          challenge_id: preview.challenge_id,
          subject_kind: preview.subject_kind,
          plan_id: preview.plan_id,
          plan_revision: preview.plan_revision,
          challenge_digest: preview.challenge_digest,
          expires_at: preview.expires_at,
          origin: preview.origin,
          effect: preview.effect,
          dispatch_requires_separate_request:
            preview.dispatch_requires_separate_request,
          view: preview.view,
        },
      });
    }
    const scopedApprove = scopedPlanPath(url.pathname, "/approve");
    if (scopedApprove !== undefined && method === "POST") {
      const body = await this.readSessionJson(request);
      const context = this.requireSession(request);
      const actor = pairedDeviceActor(makeDeviceId(context.device_id));
      const trusted = this.tailscale?.approve(context, body);
      if (scopedApprove.scope === "social") {
        const approval =
          this.deviceApprovals.approveSocialPlanWithWebAuthn(
            actor,
            body,
            scopedApprove.planId,
            trusted,
          );
        return json({
          approval: {
            ledger: "social_react",
            plan_id: approval.plan_id,
            revision: approval.revision,
            approved_at: approval.approved_at,
            expires_at: approval.expires_at,
            approver_device_id: approval.approver_device_id,
          },
        });
      }
      if (scopedApprove.scope === "message") {
        const approval =
          this.deviceApprovals.approveMessagePlanWithWebAuthn(
            actor,
            body,
            scopedApprove.planId,
            trusted,
          );
        return json({
          approval: {
            ledger: "message_send",
            plan_id: approval.plan_id,
            revision: approval.revision,
            approved_at: approval.approved_at,
            expires_at: approval.expires_at,
            approver_device_id: approval.approver_device_id,
          },
          ...this.inlinePlanUpdate(request, "message_send", approval.plan_id),
        });
      }
      const approval =
        this.deviceApprovals.approveCourseSubmissionPlanWithWebAuthn(
          actor,
          body,
          scopedApprove.planId,
          trusted,
        );
      return json({
        approval: {
          ledger: "course_submission",
          plan_id: approval.plan_id,
          revision: approval.revision,
          approved_at: approval.approved_at,
          expires_at: approval.expires_at,
          approver_device_id: approval.approver_device_id,
        },
        ...this.inlinePlanUpdate(request, "course_submission", approval.plan_id),
      });
    }
    const scopedDispatch = scopedPlanPath(url.pathname, "/dispatch");
    if (scopedDispatch !== undefined && method === "POST") {
      const body = await this.readSessionJson(request);
      const context = this.requireSession(request);
      const actor = pairedDeviceActor(makeDeviceId(context.device_id));
      if (scopedDispatch.scope === "social") {
        const outcome = await this.deviceApprovals.dispatchApprovedSocialPlan(
          actor,
          { ...(body as Record<string, unknown>), plan_id: scopedDispatch.planId },
        );
        return json({
          dispatch: {
            ledger: "social_react",
            plan_id: outcome.plan.plan_id,
            plan_revision: outcome.plan.revision,
            state: outcome.plan.state,
            execution_code: outcome.dispatch.execution_code,
            verification: outcome.dispatch.verification,
            ...(outcome.dispatch.observed_state === undefined
              ? {}
              : { observed_state: outcome.dispatch.observed_state }),
          },
        });
      }
      if (scopedDispatch.scope === "message") {
        const outcome = await this.deviceApprovals.dispatchApprovedMessagePlan(
          actor,
          { ...(body as Record<string, unknown>), plan_id: scopedDispatch.planId },
        );
        return json({
          dispatch: {
            ledger: "message_send",
            plan_id: outcome.plan.plan_id,
            plan_revision: outcome.plan.revision,
            state: outcome.plan.state,
            execution_code: outcome.dispatch.execution_code,
            verification: outcome.dispatch.verification,
          },
          ...this.inlinePlanUpdate(request, "message_send", outcome.plan.plan_id),
        });
      }
      const dispatch =
        await this.deviceApprovals.dispatchApprovedCourseSubmissionPlan(
          actor,
          { ...(body as Record<string, unknown>), plan_id: scopedDispatch.planId },
        );
      return json({
        dispatch: {
          ledger: "course_submission",
          plan_id: dispatch.plan_id,
          plan_revision: dispatch.plan_revision,
          state: dispatch.state,
          ...(dispatch.workflow_state === undefined
            ? {}
            : { workflow_state: dispatch.workflow_state }),
          ...(dispatch.error_code === undefined
            ? {}
            : { error_code: dispatch.error_code }),
        },
        ...this.inlinePlanUpdate(request, "course_submission", dispatch.plan_id),
      });
    }
    if (url.pathname === "/mobile/logout" && method === "POST") {
      // 登出仍只校验会话本身：设备冻结后仍应能清除旧 Cookie。
      const context = this.http.authenticate(request);
      this.http.revokeSession(context.session_id);
      return json({ logged_out: true }, 200, this.http.clearCookie());
    }
    return json({ error: { code: "not_found" } }, 404);
  }
}
