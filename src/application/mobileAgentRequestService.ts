/**
 * 已配对手机的私密 Pi 请求。
 *
 * 手机请求固定进入 private lane。原文、附带图片和权威答复只保存在
 * 私密对象中，不进入日志、摘要或普通表列。
 */

import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { z } from "zod";
import { AppError, isAppError } from "../contracts/errors.js";
import type { ErrorCode } from "../contracts/errors.js";
import {
  R1_CONSENT_VERSION,
  nextCounter,
  type PairedDeviceActor,
} from "../contracts/common.js";
import {
  MOBILE_AGENT_MAX_DOCUMENT_SOURCES,
  mobileAgentDocumentSourcesSchema,
  type MobileAgentDocumentSource,
} from "../contracts/cloudDocument.js";
import {
  MOBILE_AGENT_MAX_GROUP_MESSAGE_SOURCES,
  mobileAgentGroupMessageSourcesSchema,
  type MobileAgentGroupMessageSource,
} from "../contracts/conversation.js";
import type {
  InputQueueSnapshot,
  RequestState,
  ToolStage,
} from "../contracts/lane.js";
import {
  canRetryMobileAgentRequest,
  MOBILE_AGENT_CONTINUATION_MAX_CHARS,
  MOBILE_AGENT_CONTINUATION_MAX_TURNS,
  MOBILE_AGENT_MAX_ENCODED_IMAGE_CHARS,
  MOBILE_AGENT_MAX_EMAIL_SOURCES,
  MOBILE_AGENT_MAX_OUTPUTS,
  MOBILE_AGENT_REQUEST_MAX_CHARS,
  MOBILE_AGENT_SESSION_CHECKPOINT_MAX_BYTES,
  MOBILE_AGENT_THREAD_MAX_TURNS,
  type MobileAgentFileInput,
  type MobileAgentFileView,
  type MobileAgentImageInput,
  type MobileAgentImageView,
  type MobileAgentModelOption,
  type MobileAgentModelSettings,
  type MobileAgentOutputView,
  type MobileAgentThreadView,
} from "../contracts/mobile.js";
import type {
  MobileAgentArtifactRef,
  MobileAgentArtifactView,
  MobileAgentHandoffOption,
  MobileAgentHandoffRef,
  MobileAgentHandoffView,
  MobileAgentRequestRecord,
  MobileAgentConversationSummary,
  MobileAgentRequestSummary,
  MobileAgentRequestView,
  MobileAgentSessionCheckpointRecord,
  MobileAgentContext,
  MobileAgentWorkItemRecord,
  MobileAttachmentSavePreview,
  MobilePublicQueryPreview,
  MobileProposalStep,
} from "../contracts/mobile.js";
import {
  renderMobileMarkdown,
  renderMobileMarkdownStreaming,
} from "./mobileMarkdown.js";
import {
  makeTombstoneId,
  makeWorkItemId,
  type WorkItemId,
} from "../contracts/ids.js";
import {
  mobileAgentForgetInputSchema,
  mobileAgentModelSettingsInputSchema,
  mobileAgentRequestInputSchema,
  mobileAgentImagesSchema,
  mobileAgentStopInputSchema,
  mobileAgentSupplementInputSchema,
  parseInput,
} from "../contracts/schemas.js";
import type { SuppressionTombstone } from "../contracts/entities.js";
import { requireActivePairedDevice } from "../domain/device.js";
import type {
  MobileAgentRequestAccess,
  MobileAgentRangedFile,
  MobileAgentRequestStreamEvent,
  SaveLocalAttachment,
} from "../ports/mobileAgentRequest.js";
import type { DomainTransaction } from "../ports/domainStore.js";
import type {
  LaneToolDefinition,
  LaneRuntimeEvent,
  PrivateLaneToolContext,
  PrivateLaneSessionCheckpoint,
  RetryProgress,
} from "../ports/laneRunner.js";
import {
  actorKey,
  insertPrivateObject,
  requirePairedDeviceActor,
  type ApplicationDeps,
} from "./support.js";
import type { ConversationService } from "./conversationService.js";
import { KeyedLock } from "./keyedLock.js";
import { mobileAgentWorkItemIsForgotten } from "./mobileAgentWorkItem.js";
import { proposalPreparationSteps } from "./proactivePreparation.js";
import { truncateDisplayText } from "./displayText.js";
import {
  listMobileAgentHandoffOptions,
  mobileAgentHandoffMatches,
  resolveMobileAgentArtifact,
  resolveMobileAgentHandoff,
} from "./mobileAgentHandoff.js";
import {
  createMobileAgentFilesRef,
  mobileAgentAttachmentTools,
  mobileAgentFileViews,
  mobileAgentImageViews,
  mobileAgentOutputViews,
  readMobileAgentFile,
  readMobileAgentFiles,
  readMobileAgentImage,
  readMobileAgentOutput,
  readOfficeAttachment,
  readEmailRequestAttachments,
  recordMobileAgentOutput,
  recordMobileAgentFileOutput,
  officeFormat,
  storedMobileAgentImages,
  withMobileAgentFileManifest,
} from "./mobileAgentAttachments.js";
import type { PrivateImageGenerator } from "../ports/privateImageGenerator.js";
import type { PrivateArchiveReader } from "../ports/privateArchiveReader.js";
import type { PrivateAudioTranscriber } from "../ports/privateAudioTranscriber.js";
import type { ReadPrivateVideoAudio, ReadPrivateVideoFrame } from "../ports/privateVideo.js";
import type {
  PrivatePcFileReference,
  PrivatePcPdfReference,
  PrivatePcWorkbookReference,
} from "../ports/privatePcFiles.js";
import {
  findLocalPcFileHistory,
  findPcFileHistory,
  pcFileObject,
  readPcFileReference,
  readPcPdfReference,
  readPcWorkbookReference,
} from "./mobilePcFileReference.js";
import { bindMobileUploads, createMobileUploadService, pruneMobileUploads } from "./mobileUploadService.js";
import { boundMobileFileUploads, boundMobileImageUploads, findBoundMobileImage, uploadRange } from "./mobileUploadSource.js";
import { MOBILE_UPLOAD_IMAGE_INDEX_BASE } from "../contracts/mobileUploads.js";
import type { PrivatePdfPreview, ReadPrivatePdfPage } from "../ports/privatePdfReader.js";
import type { RenderPrivateReport } from "../ports/privateReportWriter.js";
import type { OfficeSectionInput, ReadPrivateOfficeSection, ReadPrivateWorkbookWindow } from "../ports/privateOfficeReader.js";
import { agentDelegationView, type AgentDelegationService } from "./agentDelegationService.js";
import { delegationProposalIdSchema, delegationStartSchema, delegationSteerSchema } from "../contracts/agentDelegation.js";
import type { OpenDelegationSource } from "../ports/agentDelegationRunner.js";
import { privateDelegationResultTool, privateDelegationTools, type DelegationSnapshot } from "./privateDelegationAgentTools.js";

interface LoadedRequest {
  readonly record: MobileAgentRequestRecord;
  readonly input: string;
  readonly images: readonly MobileAgentImageView[];
  readonly files: readonly MobileAgentFileView[];
  readonly outputs: readonly MobileAgentOutputView[];
  readonly response?: string | undefined;
  readonly handoff?: MobileAgentHandoffView | undefined;
  readonly artifacts: readonly MobileAgentArtifactView[];
  readonly delegations?: MobileAgentRequestView["delegations"];
  readonly documentSources: readonly MobileAgentDocumentSource[];
  readonly groupMessageSources: readonly MobileAgentGroupMessageSource[];
  readonly forgotten: boolean;
  readonly context?: MobileAgentContext | undefined;
  readonly canCompactContext?: true;
  readonly proposalSteps?: readonly MobileProposalStep[] | undefined;
}

const MAX_LIVE_RESPONSE_CHARS = 64 * 1024;
const STREAM_MARKDOWN_RENDER_INTERVAL_MS = 120;
const STREAM_MARKDOWN_RENDER_CHARS = 2_048;
const MAX_REQUEST_LABEL_CHARS = 64;
const DEFAULT_ACTIVITY_ITEMS = 8;
const MAX_ACTIVITY_ITEMS = 20;
const DEFAULT_PRIVATE_WORKSPACE_ID = "private_default";
const proposalStepReportSchema = z.strictObject({
  step: z.number().int().min(1).max(4),
  state: z.enum(["running", "completed", "blocked"]),
});
export const MOBILE_PI_ACTIVITY_TOOL_NAME = "get_my_pi_activity";

function mobileResponseFields(response: string | undefined) {
  return response === undefined
    ? {}
    : {
        response,
        response_html: renderMobileMarkdown(response),
      };
}

const activityInputSchema = z.strictObject({
  include_recent: z.boolean().optional(),
  limit: z.number().int().min(1).max(MAX_ACTIVITY_ITEMS).optional(),
});

const TOOL_CONFIRMATION_MS = 90_000;
const toolDecisionSchema = z.strictObject({
  confirmation_id: z.string().min(1).max(128),
  approve: z.boolean(),
});

type ToolConfirmation =
  | { readonly kind: "public_query"; readonly preview: Omit<MobilePublicQueryPreview, "confirmation_id"> }
  | { readonly kind: "attachment_save"; readonly preview: Omit<MobileAttachmentSavePreview, "confirmation_id"> };

interface PendingToolConfirmation {
  readonly confirmation: ToolConfirmation;
  readonly id: string;
  readonly expiresAtMs: number;
  readonly finish: (assertSessionCurrent?: () => void) => void;
}

interface LiveRequest {
  sequence: number;
  text: string;
  hasUsedTools: boolean;
  lastProgressAtMs: number;
  markdownHtml: string;
  lastMarkdownRenderAtMs: number;
  lastRenderedMarkdownText: string;
  retryProgress?: RetryProgress | undefined;
  context?: MobileAgentContext | undefined;
  modelSettings?: MobileAgentModelSettings;
  pendingConfirmation?: PendingToolConfirmation | undefined;
  proposalSteps?: readonly MobileProposalStep[] | undefined;
  inputQueue: InputQueueSnapshot;
  readonly supplements: Map<string, {
    readonly digest: string;
    readonly delivery: ReturnType<ConversationService["steer"]>;
  }>;
  readonly tools: Map<string, ToolStage>;
  readonly completedStages: ToolStage[];
  readonly listeners: Set<
    (event: MobileAgentRequestStreamEvent) => void
  >;
}

export interface MobileAgentRequestServiceOptions {
  readonly deps: ApplicationDeps;
  readonly conversation: ConversationService;
  readonly delegation?: {
    readonly service: AgentDelegationService;
    readonly snapshots: readonly DelegationSnapshot[];
    readonly openSource?: OpenDelegationSource;
  };
  /**
   * Opaque identity of the host-approved private workspace. New WorkItems bind
   * to it, and continuations remain on the same bound workspace.
   */
  readonly workspace_id?: string | undefined;
  /** 为本设备当前 private run 汇总宿主登记的可用工具面。 */
  readonly privateToolProviders?:
    | readonly PrivateLaneToolProvider[]
    | undefined;
  readonly privateImageGenerator?: PrivateImageGenerator | undefined;
  readonly readPrivatePdfPage?: ReadPrivatePdfPage | undefined;
  readonly renderPrivatePdfPage?: PrivatePdfPreview["render"] | undefined;
  readonly renderPrivatePdfReport?: RenderPrivateReport | undefined;
  readonly renderPrivateDocxReport?: RenderPrivateReport | undefined;
  readonly readPrivateOfficeSection?: ReadPrivateOfficeSection | undefined;
  readonly readPrivateWorkbookWindow?: ReadPrivateWorkbookWindow;
  readonly readPrivateArchive?: PrivateArchiveReader;
  readonly saveLocalAttachment?: SaveLocalAttachment;
  readonly transcribePrivateAudio?: PrivateAudioTranscriber | undefined;
  readonly readPrivateVideoFrame?: ReadPrivateVideoFrame | undefined;
  readonly readPrivateVideoAudio?: ReadPrivateVideoAudio | undefined;
}

export interface PrivateLaneToolProvider {
  toolsFor(
    actor: PairedDeviceActor,
    context: PrivateLaneToolContext,
  ): readonly LaneToolDefinition[];
}

export { actorKey } from "./support.js";

export { mobileAgentWorkItemIsForgotten } from "./mobileAgentWorkItem.js";

/**
 * 从可信墓碑账本重建旧备份中的 WorkItem 边界。
 *
 * 备份恢复只复制当前 checkpoint；恢复后先应用可信墓碑，再供应用读取。
 * 该函数幂等，撤销 open/forgotten 标记并移除旧快照。
 */
export function reconcileMobileAgentWorkItemTombstones(
  tx: DomainTransaction,
  tombstones: readonly SuppressionTombstone[],
): { readonly forgotten: number; readonly checkpoints_removed: number } {
  let forgotten = 0;
  let checkpointsRemoved = 0;
  for (const tombstone of tombstones) {
    if (tombstone.target_kind !== "work_item") {
      continue;
    }
    const workItem = tx.findMobileAgentWorkItem(
      makeWorkItemId(tombstone.target_id),
    );
    if (workItem === undefined) {
      continue;
    }
    const existing = tx.listTombstonesFor(
      "work_item",
      workItem.work_item_id,
    );
    if (!existing.some((entry) => entry.tombstone_id === tombstone.tombstone_id)) {
      tx.insertTombstone(tombstone);
    }
    if (tx.findMobileAgentSessionCheckpoint(workItem.work_item_id) !== undefined) {
      tx.deleteMobileAgentSessionCheckpoint(workItem.work_item_id);
      checkpointsRemoved += 1;
    }
    if (workItem.state !== "forgotten" || workItem.session_id !== undefined) {
      tx.updateMobileAgentWorkItem(
        {
          ...workItem,
          state: "forgotten",
          session_id: undefined,
          revision: workItem.revision + 1,
          updated_at: tombstone.created_at,
        },
        workItem.revision,
      );
      forgotten += 1;
    }
    tx.deleteMobileUploadsForWorkItem(workItem.work_item_id);
  }
  return { forgotten, checkpoints_removed: checkpointsRemoved };
}

export function requestLabel(
  input: string,
  imageCount: number,
  fileCount: number,
): string {
  const line = input.trim().replace(/\s+/gu, " ");
  const label = truncateDisplayText(line, MAX_REQUEST_LABEL_CHARS).text;
  const attachmentPrefix = [
    ...(imageCount === 0 ? [] : [`${imageCount} 张图片`]),
    ...(fileCount === 0 ? [] : [`${fileCount} 个文件`]),
  ].join("，");
  if (attachmentPrefix.length === 0) return label;
  return truncateDisplayText(
    `[${attachmentPrefix}] ${line}`,
    MAX_REQUEST_LABEL_CHARS,
  ).text;
}

function sameImages(
  left: readonly MobileAgentImageInput[],
  right: readonly MobileAgentImageInput[],
): boolean {
  return (
    left.length === right.length &&
    left.every(
      (image, index) =>
        image.mime_type === right[index]?.mime_type &&
        image.data === right[index]?.data,
    )
  );
}

function sameFiles(
  left: readonly MobileAgentFileInput[],
  right: readonly MobileAgentFileInput[],
): boolean {
  return (
    left.length === right.length &&
    left.every(
      (file, index) =>
        file.name === right[index]?.name &&
        file.mime_type === right[index]?.mime_type &&
        file.data === right[index]?.data,
    )
  );
}

function isInFlight(state: RequestState): boolean {
  return state === "accepted" || state === "queued" || state === "running";
}

function isTerminal(state: RequestState): boolean {
  return !isInFlight(state);
}

export class MobileAgentRequestService implements MobileAgentRequestAccess {
  private readonly delegation: MobileAgentRequestServiceOptions["delegation"];
  readonly uploads: NonNullable<MobileAgentRequestAccess["uploads"]>;
  private readonly deps: ApplicationDeps;
  private readonly conversation: ConversationService;
  private readonly workspaceId: string;
  private readonly privateToolProviders:
    | readonly PrivateLaneToolProvider[]
    | undefined;
  private readonly privateImageGenerator: PrivateImageGenerator | undefined;
  private readonly readPrivatePdfPage: ReadPrivatePdfPage | undefined;
  private readonly renderPrivatePdfPage: PrivatePdfPreview["render"] | undefined;
  private readonly renderPrivatePdfReport: RenderPrivateReport | undefined;
  private readonly renderPrivateDocxReport: RenderPrivateReport | undefined;
  private readonly readPrivateOfficeSection: ReadPrivateOfficeSection | undefined;
  private readonly readPrivateWorkbookWindow: MobileAgentRequestServiceOptions["readPrivateWorkbookWindow"];
  private readonly readPrivateArchive: PrivateArchiveReader | undefined;
  private readonly saveLocalAttachment: SaveLocalAttachment | undefined;
  private readonly transcribePrivateAudio: PrivateAudioTranscriber | undefined;
  private readonly readPrivateVideoFrame: ReadPrivateVideoFrame | undefined;
  private readonly readPrivateVideoAudio: ReadPrivateVideoAudio | undefined;
  private readonly liveRequests = new Map<string, LiveRequest>();
  private readonly modelUpdates = new KeyedLock();
  private readonly compactingWorkItems = new Set<WorkItemId>();

  constructor(options: MobileAgentRequestServiceOptions) {
    this.deps = options.deps;
    this.conversation = options.conversation;
    this.workspaceId = options.workspace_id ?? DEFAULT_PRIVATE_WORKSPACE_ID;
    this.privateToolProviders = options.privateToolProviders;
    this.delegation = options.delegation;
    this.privateImageGenerator = options.privateImageGenerator;
    this.readPrivatePdfPage = options.readPrivatePdfPage;
    this.renderPrivatePdfPage = options.renderPrivatePdfPage;
    this.renderPrivatePdfReport = options.renderPrivatePdfReport;
    this.renderPrivateDocxReport = options.renderPrivateDocxReport;
    this.readPrivateOfficeSection = options.readPrivateOfficeSection;
    this.readPrivateWorkbookWindow = options.readPrivateWorkbookWindow;
    this.readPrivateArchive = options.readPrivateArchive;
    this.saveLocalAttachment = options.saveLocalAttachment;
    this.transcribePrivateAudio = options.transcribePrivateAudio;
    this.readPrivateVideoFrame = options.readPrivateVideoFrame;
    this.readPrivateVideoAudio = options.readPrivateVideoAudio;
    this.uploads = createMobileUploadService(options.deps);
    this.recoverInterrupted();
  }

  newRequestId(): string {
    return `request_${this.deps.ids.next("request")}`;
  }

  modelOptions(): readonly MobileAgentModelOption[] {
    return this.conversation.listPrivateModelOptions();
  }

  defaultModelSettings(): MobileAgentModelSettings {
    return this.conversation.getPrivateDefaultModelSettings();
  }

  modelConfigRevision(): string {
    return this.conversation.getPrivateModelConfigRevision();
  }

  /**
   * 把上一进程遗留的在途请求标成中断。同一进程内已登记的 run 保持原状，
   * 供服务热重建时不误伤正在处理的工作。
   */
  recoverInterrupted(): void {
    const now = this.deps.clock.now();
    this.deps.store.transaction((tx) => {
      reconcileMobileAgentWorkItemTombstones(tx, tx.listTombstones());
      pruneMobileUploads(tx, now);
      for (const record of tx.listMobileAgentRequests()) {
        if (!isInFlight(record.state)) {
          continue;
        }
        try {
          this.conversation.getSafeRunStatus({
            request_id: record.request_id,
          });
          continue;
        } catch (error) {
          if (!isAppError(error) || error.code !== "precondition_failed") {
            throw error;
          }
        }
        tx.deleteIncompleteMobileOutputs(record.request_id);
        tx.updateMobileAgentRequest({
          ...record,
          state: "interrupted",
          active_input_mode: undefined,
          error_code: "interrupted_needs_review",
          updated_at: now,
        });
      }
    });
  }

  // recordAcceptance is host-only and runs inside the request transaction, including matching replays.
  submit(actor: unknown, input: unknown, recordAcceptance?: (tx: DomainTransaction) => void): MobileAgentRequestView {
    const verifiedActor = requirePairedDeviceActor(actor);
    const parsed = parseInput(mobileAgentRequestInputSchema, input);
    this.assertModelConfigRevision(parsed.model_config_revision);
    const handoff = parsed.handoff as MobileAgentHandoffRef | undefined;
    const images = parsed.images ?? [];
    const files = parsed.files ?? [];
    const uploadIds = parsed.upload_ids ?? [];
    const imageUploadIds = parsed.image_upload_ids ?? [];
    const owner = actorKey(verifiedActor);
    const requestedModelSettings = parsed.model_id === undefined
      ? undefined
      : {
          model_id: parsed.model_id,
          thinking_level: parsed.thinking_level!,
        };
    if (requestedModelSettings !== undefined) {
      this.conversation.normalizePrivateModelSettings(requestedModelSettings);
    }

    const created = this.deps.store.transaction((tx) => {
      const branchSource = parsed.branch_from_request_id === undefined
        ? undefined
        : this.requireRecord(tx, parsed.branch_from_request_id);
      const retrySource = parsed.reuse_attachments_from === undefined
        ? undefined
        : this.requireRecord(tx, parsed.reuse_attachments_from);
      if (retrySource !== undefined) {
        this.assertOwner(retrySource, owner);
        this.assertNotForgotten(tx, retrySource);
        if ((!canRetryMobileAgentRequest(retrySource.state) &&
             retrySource.state !== "settled") ||
            (parsed.parent_request_id !== undefined &&
             parsed.parent_request_id !==
               (branchSource?.request_id ?? retrySource.parent_request_id))) {
          throw new AppError("precondition_failed", "原请求的附件不可用于本次重发");
        }
      }
      if (branchSource !== undefined) {
        this.assertOwner(branchSource, owner);
        this.assertNotForgotten(tx, branchSource);
        if (
          branchSource.state !== "settled" ||
          branchSource.work_item_id === undefined ||
          branchSource.pi_user_entry_id === undefined
        ) {
          throw new AppError("precondition_failed", "这一轮暂不能重新尝试");
        }
        if (
          parsed.parent_request_id !== undefined &&
          parsed.parent_request_id !== branchSource.request_id
        ) {
          throw new AppError("precondition_failed", "重试轮次不能改接其他对话");
        }
        if (
          tx.findMobileAgentSessionCheckpoint(branchSource.work_item_id) ===
            undefined
        ) {
          throw new AppError("precondition_failed", "原对话上下文不可用");
        }
      }
      if (
        branchSource !== undefined &&
        retrySource !== undefined &&
        retrySource.request_id !== branchSource.request_id
      ) {
        throw new AppError(
          "precondition_failed",
          "原附件必须来自本次分支的同一轮",
        );
      }
      const parentRequestId = branchSource?.request_id ??
        (retrySource === undefined
          ? parsed.parent_request_id
          : retrySource.parent_request_id);
      const attachmentSourceId = retrySource === undefined ? undefined :
        tx.findMobileAgentAttachmentSource(retrySource.request_id) ?? retrySource.request_id;
      const existing = tx.findMobileAgentRequest(parsed.request_id);
      if (existing !== undefined) {
        this.assertOwner(existing, owner);
        if (tx.getObject(existing.input_ref).content !== parsed.input) {
          throw new AppError("request_id_conflict");
        }
        if (tx.findMobileAgentAttachmentSource(parsed.request_id) !== attachmentSourceId) {
          throw new AppError("request_id_conflict");
        }
        if (attachmentSourceId === undefined) {
          const existingUploads = boundMobileFileUploads(tx, parsed.request_id);
          const existingImageUploads = boundMobileImageUploads(tx, parsed.request_id);
          if (!sameImages(this.readInlineImages(tx, existing), images) ||
              !sameFiles(readMobileAgentFiles(tx, existing), files) ||
              existingUploads.length !== uploadIds.length ||
              existingUploads.some(({ upload_id }, i) => upload_id !== uploadIds[i]) ||
              existingImageUploads.length !== imageUploadIds.length ||
              existingImageUploads.some(({ upload_id }, i) => upload_id !== imageUploadIds[i])) {
            throw new AppError("request_id_conflict");
          }
        }
        const existingHandoff = tx.findMobileAgentHandoff(parsed.request_id);
        if (
          !mobileAgentHandoffMatches(
            existingHandoff?.handoff,
            handoff,
          )
        ) {
          throw new AppError("request_id_conflict");
        }
        if (
          (existing.parent_request_id ?? null) !==
          (parentRequestId ?? null)
        ) {
          throw new AppError("request_id_conflict");
        }
        if (
          (existing.branch_from_request_id ?? null) !==
          (branchSource?.request_id ?? null)
        ) {
          throw new AppError("request_id_conflict");
        }
        if (
          requestedModelSettings !== undefined &&
          JSON.stringify(this.workItemModelSettings(tx, existing.work_item_id)) !==
            JSON.stringify(requestedModelSettings)
        ) {
          throw new AppError("request_id_conflict");
        }
        recordAcceptance?.(tx);
        return undefined;
      }

      const now = this.deps.clock.now();
      if (parentRequestId !== undefined) {
        const parent = this.requireRecord(tx, parentRequestId);
        this.assertOwner(parent, owner);
        if (parent.state !== "settled") {
          throw new AppError(
            "precondition_failed",
            "只能从已完成的请求继续追问",
          );
        }
      }
      const workItemAnchor = branchSource?.request_id ??
        (retrySource?.work_item_id === undefined
          ? parentRequestId ?? retrySource?.request_id
          : retrySource.request_id);
      const workItem = this.resolveWorkItem(
        tx,
        workItemAnchor,
        owner,
        now,
        requestedModelSettings,
      );
      if (retrySource !== undefined && retrySource.work_item_id === undefined && workItemAnchor !== retrySource.request_id) {
        tx.updateMobileAgentRequest({ ...retrySource, work_item_id: workItem.work_item_id });
      }
      if (
        handoff !== undefined &&
        resolveMobileAgentHandoff(tx, handoff).link_state !== "current"
      ) {
        throw new AppError("precondition_failed", "关联对象已变化");
      }
      const inputRef = insertPrivateObject(
        this.deps,
        tx,
        "mobile_agent_input",
        parsed.input,
        now,
      );
      let imagesRef = retrySource?.images_ref;
      let filesRef = retrySource?.files_ref;
      if (retrySource === undefined) {
        if (images.length > 0) {
          imagesRef = insertPrivateObject(
            this.deps,
            tx,
            "mobile_agent_images",
            JSON.stringify(
              images.map((image) => ({
                mime_type: image.mime_type,
                object_ref: insertPrivateObject(
                  this.deps,
                  tx,
                  "mobile_agent_images",
                  image.data,
                  now,
                  MOBILE_AGENT_MAX_ENCODED_IMAGE_CHARS,
                ),
              })),
            ),
            now,
          );
        }
        filesRef = createMobileAgentFilesRef(this.deps, tx, files, now);
      }
      const record: MobileAgentRequestRecord = {
        request_id: parsed.request_id,
        ...(parentRequestId === undefined
          ? {}
          : { parent_request_id: parentRequestId }),
        ...(branchSource === undefined
          ? {}
          : {
              branch_from_request_id: branchSource.request_id,
              ...(branchSource.pi_branch_from_entry_id === undefined
                ? {}
                : {
                    pi_branch_from_entry_id:
                      branchSource.pi_branch_from_entry_id,
                  }),
            }),
        work_item_id: workItem.work_item_id,
        actor_key: owner,
        input_ref: inputRef,
        ...(imagesRef === undefined ? {} : { images_ref: imagesRef }),
        ...(filesRef === undefined ? {} : { files_ref: filesRef }),
        state: "accepted",
        created_at: now,
        updated_at: now,
      };
      tx.insertMobileAgentRequest(record);
      if (attachmentSourceId === undefined) {
        bindMobileUploads(tx, owner, parsed.request_id, {
          fileIds: uploadIds, imageIds: imageUploadIds, inlineFileCount: files.length,
          inlineImageCount: images.length,
          inlineImageBytes: images.reduce((sum, image) => sum + Buffer.byteLength(image.data, "base64"), 0),
        });
      } else {
        tx.linkMobileAgentAttachments(parsed.request_id, attachmentSourceId);
      }
      tx.deleteMobileUploadDraft(parsed.request_id, owner);
      if (handoff !== undefined) {
        tx.insertMobileAgentHandoff({
          request_id: parsed.request_id,
          handoff,
          created_at: now,
        });
      }
      recordAcceptance?.(tx);
      const original = retrySource ?? record;
      return {
        images: [
          ...(retrySource === undefined ? images : this.readInlineImages(tx, original)),
          ...boundMobileImageUploads(tx, original.request_id).map((upload) =>
            readMobileAgentImage(tx, original, upload.file_index! - MOBILE_UPLOAD_IMAGE_INDEX_BASE)),
        ],
        files: retrySource === undefined ? files : readMobileAgentFiles(tx, original),
      };
    });

    if (created) {
      this.liveRequests.set(parsed.request_id, {
        sequence: 0,
        text: "",
        hasUsedTools: false,
        lastProgressAtMs: Date.parse(this.deps.clock.now()),
        markdownHtml: "",
        lastMarkdownRenderAtMs: 0,
        lastRenderedMarkdownText: "",
        retryProgress: undefined,
        inputQueue: { steering: 0, follow_up: 0 },
        supplements: new Map(),
        tools: new Map(),
        completedStages: [],
        listeners: new Set(),
      });
      void this.execute(
        parsed.request_id,
        parsed.input,
        created.images,
        created.files,
        verifiedActor,
        handoff,
      );
    }
    return this.view(parsed.request_id, verifiedActor);
  }

  async supplement(
    actor: unknown,
    requestId: string,
    input: unknown,
  ): Promise<MobileAgentRequestView> {
    const verifiedActor = requirePairedDeviceActor(actor);
    const record = this.requireOwnedRequest(requestId, verifiedActor);
    if (isTerminal(record.state)) {
      throw new AppError("precondition_failed", "当前没有运行中的任务");
    }
    const parsed = parseInput(mobileAgentSupplementInputSchema, input);
    const steer = () => this.conversation.steer(
      { request_id: requestId, text: parsed.text },
      verifiedActor,
    );
    if (parsed.supplement_id === undefined) {
      await steer();
    } else {
      const live = this.liveRequests.get(requestId);
      if (live === undefined) throw new AppError("precondition_failed", "原运行不可继续引导");
      const id = parsed.supplement_id;
      const digest = createHash("sha256").update(parsed.text).digest("hex");
      const existing = live.supplements.get(id);
      if (existing !== undefined && existing.digest !== digest) {
        throw new AppError("request_id_conflict", "引导文字已变化，请重用原文字或提交新的引导");
      }
      const entry = existing ?? { digest, delivery: steer() };
      live.supplements.set(id, entry);
      await entry.delivery;
    }
    return this.view(requestId, verifiedActor);
  }

  async configureModel(
    actor: unknown,
    requestId: string,
    input: unknown,
  ): Promise<MobileAgentRequestView> {
    const verifiedActor = requirePairedDeviceActor(actor);
    const record = this.requireOwnedRequest(requestId, verifiedActor);
    if (isTerminal(record.state)) {
      throw new AppError("precondition_failed", "当前没有运行中的任务");
    }
    if (record.work_item_id === undefined) {
      throw new AppError("precondition_failed", "会话设置不可用");
    }
    const parsed = parseInput(mobileAgentModelSettingsInputSchema, input);
    this.assertModelConfigRevision(parsed.model_config_revision);
    const settings = this.conversation.normalizePrivateModelSettings({
      model_id: parsed.model_id,
      thinking_level: parsed.thinking_level,
    });
    const workItemId = record.work_item_id;
    return this.modelUpdates.run(requestId, async () => {
      const applied = await this.conversation.configurePrivateModel(requestId, settings, verifiedActor);
      this.deps.store.transaction((tx) => {
        const workItem = tx.findMobileAgentWorkItem(workItemId);
        if (workItem === undefined || workItem.state === "forgotten") {
          throw new AppError("precondition_failed", "会话设置不可用");
        }
        tx.updateMobileAgentWorkItem({
          ...workItem,
          model_option_id: applied.model_id,
          thinking_level: applied.thinking_level,
          revision: workItem.revision + 1,
          updated_at: this.deps.clock.now(),
        }, workItem.revision);
      });
      const live = this.liveRequests.get(requestId);
      if (live !== undefined &&
          (live.modelSettings?.model_id !== applied.model_id || live.modelSettings?.thinking_level !== applied.thinking_level)) {
        live.modelSettings = applied;
        this.publishSnapshot(live);
      }
      return this.view(requestId, verifiedActor);
    });
  }

  async clearQueuedInput(
    actor: unknown,
    requestId: string,
    input: unknown,
  ): Promise<MobileAgentRequestView> {
    const verifiedActor = requirePairedDeviceActor(actor);
    const record = this.requireOwnedRequest(requestId, verifiedActor);
    if (isTerminal(record.state)) {
      throw new AppError("precondition_failed", "当前没有运行中的任务");
    }
    parseInput(mobileAgentStopInputSchema, input);
    this.conversation.clearQueuedInput(
      { request_id: requestId },
      verifiedActor,
    );
    this.publishInputQueue(requestId, { steering: 0, follow_up: 0 });
    return this.view(requestId, verifiedActor);
  }

  async stop(
    actor: unknown,
    requestId: string,
    input: unknown,
  ): Promise<MobileAgentRequestView> {
    const verifiedActor = requirePairedDeviceActor(actor);
    const record = this.requireOwnedRequest(requestId, verifiedActor);
    if (isTerminal(record.state)) {
      throw new AppError("precondition_failed", "当前没有运行中的任务");
    }
    parseInput(mobileAgentStopInputSchema, input);
    await this.conversation.abort({ request_id: requestId }, verifiedActor);
    return this.view(requestId, verifiedActor);
  }

  async compactContext(
    actor: unknown,
    requestId: string,
    input: unknown,
  ): Promise<MobileAgentRequestView> {
    const verifiedActor = requirePairedDeviceActor(actor);
    parseInput(mobileAgentStopInputSchema, input);
    const base = this.deps.store.read((tx) => {
      requireActivePairedDevice(tx.findDevice(verifiedActor.device_id));
      const request = this.requireRecord(tx, requestId);
      this.assertOwner(request, actorKey(verifiedActor));
      const target = this.contextCompactionTarget(tx, request);
      if (target === undefined) {
        throw new AppError("precondition_failed", "请打开当前已完成的对话");
      }
      return { ...target, checkpoint: this.readCheckpoint(tx, target.saved) };
    });
    const workItemId = base.workItem.work_item_id;
    this.compactingWorkItems.add(workItemId);
    try {
      const checkpoint = await this.conversation.compactPrivateContext(
        base.checkpoint,
        this.normalizeStoredModelSettings(base.workItem),
      );
      this.deps.store.transaction((tx) => {
        requireActivePairedDevice(tx.findDevice(verifiedActor.device_id));
        const workItem = tx.findMobileAgentWorkItem(workItemId);
        if (
          workItem?.revision !== base.workItem.revision ||
          mobileAgentWorkItemIsForgotten(tx, workItemId) ||
          tx.findActiveMobileAgentRequestForWorkItem(workItemId) !== undefined
        ) {
          throw new AppError("revision_conflict", "对话已变更，请刷新后查看");
        }
        this.saveWorkItemCheckpoint(tx, workItem, requestId, checkpoint);
      });
    } finally {
      this.compactingWorkItems.delete(workItemId);
    }
    return this.view(requestId, verifiedActor);
  }

  private contextCompactionTarget(
    tx: DomainTransaction,
    request: MobileAgentRequestRecord,
  ): { workItem: MobileAgentWorkItemRecord; saved: MobileAgentSessionCheckpointRecord } | undefined {
    const id = request.work_item_id;
    if (
      !this.conversation.canCompactPrivateContext ||
      request.state !== "settled" || id === undefined ||
      this.compactingWorkItems.has(id) || mobileAgentWorkItemIsForgotten(tx, id)
    ) return undefined;
    const workItem = tx.findMobileAgentWorkItem(id);
    const saved = tx.findMobileAgentSessionCheckpoint(id);
    if (
      workItem?.workspace_id !== this.workspaceId ||
      workItem.actor_key !== request.actor_key ||
      saved?.covered_request_id !== request.request_id ||
      tx.findActiveMobileAgentRequestForWorkItem(id) !== undefined
    ) return undefined;
    return { workItem, saved };
  }

  forget(actor: unknown, input: unknown): MobileAgentRequestView {
    const verifiedActor = requirePairedDeviceActor(actor);
    const parsed = parseInput(mobileAgentForgetInputSchema, input);
    const now = this.deps.clock.now();
    this.deps.store.transaction((tx) => {
      const record = this.requireRecord(tx, parsed.request_id);
      this.assertOwner(record, actorKey(verifiedActor));
      if (isInFlight(record.state)) {
        throw new AppError(
          "precondition_failed",
          "请先停止当前处理，再清除这段对话",
        );
      }
      if (record.work_item_id === undefined) {
        throw new AppError(
          "precondition_failed",
          "这段旧对话不支持单独清除",
        );
      }
      const workItem = tx.findMobileAgentWorkItem(record.work_item_id);
      if (workItem === undefined) {
        throw new AppError("precondition_failed", "对话任务不存在");
      }
      if (workItem.actor_key !== actorKey(verifiedActor)) {
        throw new AppError("actor_mismatch", "任务归属不符");
      }
      if (mobileAgentWorkItemIsForgotten(tx, workItem.work_item_id)) {
        return;
      }
      reconcileMobileAgentWorkItemTombstones(tx, [{
        tombstone_id: makeTombstoneId(this.deps.ids.next("tombstone")),
        target_kind: "work_item",
        target_id: workItem.work_item_id,
        target_generation: workItem.revision,
        minimum_source_revision: nextCounter(
          workItem.revision,
          "source_revision",
        ),
        consent_version: R1_CONSENT_VERSION,
        mode: "delete_local",
        created_at: now,
      }]);
    });
    return this.view(parsed.request_id, verifiedActor);
  }

  get(actor: unknown, requestId: string): MobileAgentRequestView {
    const verifiedActor = requirePairedDeviceActor(actor);
    return this.view(requestId, verifiedActor);
  }

  async startDelegation(actor: unknown, requestId: string, input: unknown): Promise<MobileAgentRequestView> {
    const verified = requirePairedDeviceActor(actor);
    const { id, selection } = parseInput(delegationStartSchema, input);
    if (this.delegation === undefined) throw new AppError("precondition_failed", "委派功能未启用");
    await this.delegation.service.start(verified, id, selection, requestId, this.delegation.openSource);
    return this.view(requestId, verified);
  }

  async reconcileDelegation(actor: unknown, requestId: string, input: unknown): Promise<MobileAgentRequestView> {
    const verified = requirePairedDeviceActor(actor);
    const { id } = parseInput(delegationProposalIdSchema, input);
    if (this.delegation === undefined) throw new AppError("precondition_failed", "委派功能未启用");
    await this.delegation.service.reconcile(verified, id, requestId);
    return this.view(requestId, verified);
  }

  async cancelDelegation(actor: unknown, requestId: string, input: unknown): Promise<MobileAgentRequestView> {
    const verified = requirePairedDeviceActor(actor);
    const { id } = parseInput(delegationProposalIdSchema, input);
    if (this.delegation === undefined) throw new AppError("precondition_failed", "委派功能未启用");
    await this.delegation.service.cancel(verified, id, requestId);
    return this.view(requestId, verified);
  }

  async steerDelegation(actor: unknown, requestId: string, input: unknown): Promise<MobileAgentRequestView> {
    const verified = requirePairedDeviceActor(actor);
    const { id, text, steer_id } = parseInput(delegationSteerSchema, input);
    if (this.delegation === undefined) throw new AppError("precondition_failed", "委派功能未启用");
    await this.delegation.service.steer(verified, id, text, steer_id, requestId);
    return this.view(requestId, verified);
  }

  getDelegationSource(actor: unknown, requestId: string, id: string, index: number, signal?: AbortSignal) {
    const verified = requirePairedDeviceActor(actor);
    const delegation = this.delegation;
    if (delegation?.openSource === undefined) throw new AppError("precondition_failed", "委派来源预览未启用");
    return delegation.service.readSource(verified, requestId, id, index, delegation.openSource, signal);
  }

  decidePublicQuery(
    actor: unknown, requestId: string, input: unknown, assertSessionCurrent: () => void,
  ): void {
    this.decideToolConfirmation("public_query", actor, requestId, input, assertSessionCurrent);
  }

  decideAttachmentSave(
    actor: unknown, requestId: string, input: unknown, assertSessionCurrent: () => void,
  ): void {
    this.decideToolConfirmation("attachment_save", actor, requestId, input, assertSessionCurrent);
  }

  private decideToolConfirmation(
    kind: ToolConfirmation["kind"], actor: unknown, requestId: string, input: unknown, assertSessionCurrent: () => void,
  ): void {
    const device = requirePairedDeviceActor(actor);
    const decision = parseInput(toolDecisionSchema, input);
    const state = this.deps.store.read((tx) => {
      const record = this.requireRecord(tx, requestId);
      this.assertOwner(record, actorKey(device));
      return record.state;
    });
    const pending = this.liveRequests.get(requestId)?.pendingConfirmation;
    if (!isInFlight(state) || pending?.confirmation.kind !== kind || pending.id !== decision.confirmation_id ||
        Date.parse(this.deps.clock.now()) >= pending.expiresAtMs) {
      throw new AppError("precondition_failed", "这次操作已结束或需要重新确认");
    }
    pending.finish(decision.approve ? assertSessionCurrent : undefined);
  }

  private async confirmToolAction(
    requestId: string,
    confirmation: ToolConfirmation,
    signal?: AbortSignal,
  ): Promise<(() => void) | undefined> {
    signal?.throwIfAborted();
    const live = this.liveRequests.get(requestId);
    if (live === undefined || live.pendingConfirmation !== undefined) {
      throw new AppError("precondition_failed", "当前已有操作等待确认");
    }
    const confirmationId = this.deps.ids.next("request");
    return new Promise((resolve) => {
      const finish = (assertSessionCurrent?: () => void) => {
        if (live.pendingConfirmation?.id !== confirmationId) return;
        live.pendingConfirmation = undefined;
        clearTimeout(timer);
        signal?.removeEventListener("abort", cancel);
        resolve(assertSessionCurrent);
        this.markProgress(live);
        this.publishSnapshot(live);
      };
      const cancel = () => finish();
      const timer = setTimeout(cancel, TOOL_CONFIRMATION_MS);
      signal?.addEventListener("abort", cancel, { once: true });
      live.pendingConfirmation = {
        confirmation,
        id: confirmationId,
        expiresAtMs: Date.parse(this.deps.clock.now()) + TOOL_CONFIRMATION_MS,
        finish,
      };
      this.markProgress(live);
      this.publishSnapshot(live);
    });
  }

  thread(actor: unknown, requestId: string, limit = MOBILE_AGENT_THREAD_MAX_TURNS): MobileAgentThreadView {
    const verifiedActor = requirePairedDeviceActor(actor);
    const owner = actorKey(verifiedActor);
    return this.deps.store.read((tx) => {
      const request = this.requireRecord(tx, requestId);
      this.assertOwner(request, owner);
      const previous = this.previousTurns(
        tx,
        request,
        limit,
        "any",
      );
      const chain = [request, ...previous.slice(0, limit - 1)];
      const older = previous[limit - 1];

      if (
        chain.some(
          (record) =>
            record.work_item_id !== undefined &&
            mobileAgentWorkItemIsForgotten(tx, record.work_item_id),
        )
      ) {
        return {
          current_request_id: requestId,
          turns: [],
          forgotten: true,
        };
      }

      return {
        current_request_id: requestId,
        turns: chain.reverse().map((record) => ({
          request_id: record.request_id,
          input: tx.getObject(record.input_ref).content,
          state: record.state,
          created_at: record.created_at,
          ...(record.response_ref === undefined
            ? {}
            : { response: tx.getObject(record.response_ref).content }),
          ...(record.error_code === undefined
            ? {}
            : { error_code: record.error_code }),
        })),
        ...(older !== undefined
          ? { truncated: true, older_request_id: older.request_id }
          : {}),
      };
    });
  }

  isAccepted(actor: unknown, requestId: string): boolean {
    const owner = actorKey(requirePairedDeviceActor(actor));
    return this.deps.store.read((tx) => {
      const record = tx.findMobileAgentRequest(requestId);
      if (record === undefined) return false;
      this.assertOwner(record, owner);
      return !(
        record.work_item_id !== undefined &&
        mobileAgentWorkItemIsForgotten(tx, record.work_item_id)
      );
    });
  }

  getGroupMessageSource(
    actor: unknown,
    requestId: string,
    index: number,
  ): MobileAgentGroupMessageSource {
    const owner = requirePairedDeviceActor(actor);
    return this.deps.store.read((tx) => {
      const record = this.requireRecord(tx, requestId);
      this.assertOwner(record, actorKey(owner));
      this.assertNotForgotten(tx, record);
      const source = record.state === "settled"
        ? this.readGroupMessageSources(tx, record)[index - 1]
        : undefined;
      if (source === undefined) {
        throw new AppError("precondition_failed", "未找到群消息来源");
      }
      return source;
    });
  }

  continuation(
    actor: unknown,
    requestId: string,
  ): MobileAgentRequestView {
    const verifiedActor = requirePairedDeviceActor(actor);
    const owner = actorKey(verifiedActor);
    const latestId = this.deps.store.read((tx) => {
      const record = this.requireRecord(tx, requestId);
      this.assertOwner(record, owner);
      this.assertNotForgotten(tx, record);
      if (record.state !== "settled") {
        throw new AppError("precondition_failed", "当前请求尚不能继续追问");
      }
      return record.work_item_id === undefined
        ? requestId
        : tx.findLatestSettledMobileAgentRequest(record.work_item_id, owner)?.request_id ?? requestId;
    });
    return this.view(latestId, verifiedActor);
  }

  listConversations(actor: unknown): readonly MobileAgentConversationSummary[] {
    const owner = actorKey(requirePairedDeviceActor(actor));
    return this.deps.store.read((tx) => {
      type Conversation = {
        first: MobileAgentRequestRecord;
        latest: MobileAgentRequestRecord;
        turnCount: number;
        workItemId?: WorkItemId | undefined;
      };
      const byRequest = new Map<string, Conversation>();
      const byWorkItem = new Map<WorkItemId, Conversation>();
      const conversations = new Set<Conversation>();
      for (const record of [...tx.listMobileAgentRequests(owner)].reverse()) {
        const workItemId = record.work_item_id;
        const parent = record.parent_request_id === undefined ? undefined : byRequest.get(record.parent_request_id);
        const conversation: Conversation = (workItemId === undefined ? parent : byWorkItem.get(workItemId) ??
          (parent?.workItemId === undefined ? parent : undefined)) ?? { first: record, latest: record, turnCount: 0 };
        if (workItemId !== undefined) {
          conversation.workItemId = workItemId;
          byWorkItem.set(workItemId, conversation);
        }
        byRequest.set(record.request_id, conversation);
        conversation.latest = record;
        conversation.turnCount += 1;
        conversations.delete(conversation);
        conversations.add(conversation);
      }
      return [...conversations].reverse().map(({ first, latest, turnCount, workItemId }) => {
        const forgotten = mobileAgentWorkItemIsForgotten(tx, workItemId);
        const label = forgotten ? "已清除的对话" : requestLabel(tx.getObject(first.input_ref).content, 0, 0) || "附件对话";
        return {
          request_id: latest.request_id,
          label,
          state: latest.state,
          created_at: latest.created_at,
          turn_count: turnCount,
          ...(forgotten ? { forgotten: true as const } : {}),
        };
      });
    });
  }

  list(actor: unknown): readonly MobileAgentRequestSummary[] {
    const verifiedActor = requirePairedDeviceActor(actor);
    const owner = actorKey(verifiedActor);
    return this.deps.store
      .read((tx) => tx.listMobileAgentRequests(owner))
      .map((record) => {
        const view = this.view(record.request_id, verifiedActor);
        return {
          request_id: view.request_id,
          ...(view.parent_request_id === undefined
            ? {}
            : { parent_request_id: view.parent_request_id }),
          label: view.forgotten === true
            ? "已清除的对话"
            : requestLabel(
                view.input,
                view.images?.length ?? 0,
                view.files?.length ?? 0,
              ),
          state: view.state,
          created_at: record.created_at,
          has_response: view.response !== undefined,
          ...(view.error_code === undefined
            ? {}
            : { error_code: view.error_code }),
          ...(view.forgotten === true ? { forgotten: true as const } : {}),
        };
      });
  }

  listHandoffOptions(actor: unknown): readonly MobileAgentHandoffOption[] {
    requirePairedDeviceActor(actor);
    return this.deps.store.read((tx) => listMobileAgentHandoffOptions(tx));
  }

  getImage(
    actor: unknown,
    requestId: string,
    index: number,
  ): MobileAgentImageInput {
    const verifiedActor = requirePairedDeviceActor(actor);
    return this.deps.store.read((tx) => {
      const record = this.requireRecord(tx, requestId);
      this.assertOwner(record, actorKey(verifiedActor));
      this.assertNotForgotten(tx, record);
      return readMobileAgentImage(tx, record, index);
    });
  }

  getImageResource(actor: unknown, requestId: string, index: number): MobileAgentImageInput | MobileAgentRangedFile {
    const verified = requirePairedDeviceActor(actor);
    return this.deps.store.read((tx) => {
      const record = this.requireRecord(tx, requestId);
      this.assertOwner(record, actorKey(verified));
      this.assertNotForgotten(tx, record);
      const upload = findBoundMobileImage(tx, requestId, index);
      return upload === undefined ? readMobileAgentImage(tx, record, index) : {
        ...uploadRange(this.deps.store, upload), name: upload.name, mime_type: upload.mime_type,
      };
    });
  }

  getFile(
    actor: unknown,
    requestId: string,
    index: number,
  ): MobileAgentFileInput {
    const verifiedActor = requirePairedDeviceActor(actor);
    return this.deps.store.read((tx) => {
      const record = this.requireRecord(tx, requestId);
      this.assertOwner(record, actorKey(verifiedActor));
      this.assertNotForgotten(tx, record);
      return readMobileAgentFile(tx, record, index);
    });
  }

  getOutput(
    actor: unknown,
    requestId: string,
    index: number,
  ) {
    const verifiedActor = requirePairedDeviceActor(actor);
    return this.deps.store.read((tx) => {
      const record = this.requireRecord(tx, requestId);
      this.assertOwner(record, actorKey(verifiedActor));
      this.assertNotForgotten(tx, record);
      const file = readMobileAgentOutput(tx, record, index);
      return "upload_id" in file ? {
        ...uploadRange(this.deps.store, file), kind: file.kind, name: file.name, mime_type: file.mime_type,
      } : file;
    });
  }

  getFileResource(actor: unknown, requestId: string, index: number) {
    const owner = actorKey(requirePairedDeviceActor(actor));
    return this.deps.store.read((tx) => {
      const record = this.requireRecord(tx, requestId);
      this.assertOwner(record, owner);
      this.assertNotForgotten(tx, record);
      const upload = boundMobileFileUploads(tx, requestId).find(({ file_index }) => file_index === index);
      return upload === undefined ? readMobileAgentFile(tx, record, index) : {
        ...uploadRange(this.deps.store, upload), name: upload.name, mime_type: upload.mime_type,
      };
    });
  }

  previewOfficeAttachment(file: MobileAgentFileInput, input: OfficeSectionInput) {
    return readOfficeAttachment(file, input, this.readPrivateOfficeSection);
  }

  previewRangedOffice(file: MobileAgentRangedFile, input: OfficeSectionInput, signal?: AbortSignal) {
    const format = officeFormat(file.name, file.mime_type);
    return format === undefined ? undefined : this.readPrivateOfficeSection?.(file, format, input, signal);
  }

  getPcPdf(actor: unknown, requestId: string, referenceId: string): PrivatePcPdfReference {
    return this.getPcFileReference(actor, requestId, referenceId, "pc_pdf", readPcPdfReference);
  }

  getPcWorkbook(actor: unknown, requestId: string, referenceId: string): PrivatePcWorkbookReference {
    return this.getPcFileReference(actor, requestId, referenceId, "pc_workbook", readPcWorkbookReference);
  }

  getPcFile(actor: unknown, requestId: string, referenceId: string): PrivatePcFileReference {
    return this.getPcFileReference(actor, requestId, referenceId, "pc_file", readPcFileReference);
  }

  private getPcFileReference<T>(actor: unknown, requestId: string, referenceId: string,
    kind: "pc_pdf" | "pc_workbook" | "pc_file",
    read: (tx: DomainTransaction, id: string) => T): T {
    const owner = actorKey(requirePairedDeviceActor(actor));
    return this.deps.store.read((tx) => {
      const request = this.requireRecord(tx, requestId);
      this.assertOwner(request, owner);
      this.assertNotForgotten(tx, request);
      if (!tx.listMobileAgentArtifacts(requestId).some(({ artifact }) =>
        artifact.kind === kind && artifact.object_id === referenceId)) {
        throw new AppError("precondition_failed", "未找到此电脑文件");
      }
      return read(tx, referenceId);
    });
  }

  subscribe(
    actor: unknown,
    requestId: string,
    listener: (event: MobileAgentRequestStreamEvent) => void,
  ): () => void {
    const verifiedActor = requirePairedDeviceActor(actor);
    const current = this.view(requestId, verifiedActor);
    const live = this.liveRequests.get(requestId);
    if (live !== undefined) {
      if (live.text !== live.lastRenderedMarkdownText) {
        this.refreshStreamMarkdown(live, true);
      }
      live.listeners.add(listener);
      if (
        !this.deliver(listener, this.snapshot(live, current.state))
      ) {
        live.listeners.delete(listener);
        return () => undefined;
      }
      return () => {
        live.listeners.delete(listener);
      };
    }
    this.deliver(
      listener,
      isTerminal(current.state)
        ? { type: "done", sequence: 0, request: current }
        : {
            type: "snapshot",
            sequence: 0,
            state: current.state,
            text: "",
          },
    );
    return () => undefined;
  }

  private async execute(
    requestId: string,
    input: string,
    images: readonly MobileAgentImageInput[],
    files: readonly MobileAgentFileInput[],
    actor: PairedDeviceActor,
    handoff: MobileAgentHandoffRef | undefined,
  ): Promise<void> {
    const documentSources = new Map<string, MobileAgentDocumentSource>();
    const groupMessageSources = new Map<string, MobileAgentGroupMessageSource>();
    try {
      const {
        prompt,
        previousTurns,
        checkpoint,
        modelSettings,
        fileViews,
        proposalSteps,
        workItemId,
        branchFromEntryId,
      } = this.deps.store.read((tx) => {
        const linked =
          handoff === undefined
            ? undefined
            : resolveMobileAgentHandoff(tx, handoff);
        const current =
          linked?.link_state === "current"
            ? [
                input,
                "",
                "<workbench-linked-preview>",
                `label: ${linked.label}`,
                `kind: ${linked.kind}`,
                `object_id: ${linked.object_id}`,
                `revision: ${linked.revision}`,
                "</workbench-linked-preview>",
              ].join("\n")
            : input;
        const request = this.requireRecord(tx, requestId);
        const fileViews = mobileAgentFileViews(tx, request);
        const withAttachments = withMobileAgentFileManifest(current, fileViews);
        const proposalSteps = proposalPreparationSteps(tx.findApprovedSuggestionPromptForRequest(requestId));
        const branchFromEntryId = request.branch_from_request_id === undefined
          ? undefined
          : request.pi_branch_from_entry_id ?? null;
        const previousTurns = branchFromEntryId === undefined
          ? this.previousTurns(
              tx,
              request,
              MOBILE_AGENT_CONTINUATION_MAX_TURNS,
            )
          : [];
        const { checkpoint, uncoveredTurns: loadedUncoveredTurns } =
          this.loadWorkItemCheckpoint(
          tx,
          request.work_item_id,
          previousTurns,
          );
        const uncoveredTurns = branchFromEntryId === undefined
          ? loadedUncoveredTurns
          : [];
        return {
          prompt: uncoveredTurns.length > 0
            ? this.withPriorTurnText(tx, uncoveredTurns, withAttachments)
            : withAttachments,
          previousTurns,
          checkpoint,
          modelSettings: this.workItemModelSettings(
            tx,
            request.work_item_id,
          ),
          fileViews,
          proposalSteps,
          workItemId: request.work_item_id,
          branchFromEntryId,
        };
      });
      const live = this.liveRequests.get(requestId);
      if (live !== undefined) live.proposalSteps = proposalSteps;
      const historyTurnRefs = new Map<string, string>();
      const attachmentTools = mobileAgentAttachmentTools({
        deps: this.deps,
        actor_key: actorKey(actor),
        device_id: actor.device_id,
        request_id: requestId,
        files,
        file_count: fileViews.length,
        read_uploaded_workbook: this.readPrivateWorkbookWindow,
        images,
        previous_turns: previousTurns,
        find_history_turn_request_id: (turnRef) => historyTurnRefs.get(turnRef),
        record_source_request: (sourceRequestId) => this.recordArtifact(actor, requestId, {
          kind: "mobile_agent_request", object_id: sourceRequestId, revision: 1,
        }),
        image_generator: this.privateImageGenerator,
        read_pdf_page: this.readPrivatePdfPage,
        render_pdf_page: this.renderPrivatePdfPage,
        render_pdf_report: this.renderPrivatePdfReport,
        render_docx_report: this.renderPrivateDocxReport,
        read_office_section: this.readPrivateOfficeSection,
        read_archive: this.readPrivateArchive,
        save_local_attachment: this.saveLocalAttachment,
        confirm_attachment_save: (preview, signal) => this.confirmToolAction(requestId, { kind: "attachment_save", preview }, signal),
        transcribe_audio: this.transcribePrivateAudio,
        read_video_frame: this.readPrivateVideoFrame,
        read_video_audio: this.readPrivateVideoAudio,
      });
      const activityTools = this.activityTools(actor, requestId);
      const privateTools = this.privateToolProviders?.flatMap((provider) =>
        provider.toolsFor(actor, {
          request_id: requestId,
          history_turn_refs: historyTurnRefs,
          workspace_id: this.workspaceId,
          read_current_email_attachments: (tx, selections) => {
            const record = this.requireRecord(tx, requestId);
            this.assertOwner(record, actorKey(actor));
            this.assertNotForgotten(tx, record);
            return readEmailRequestAttachments(tx, record, selections);
          },
          confirm_public_query: (preview, signal) => this.confirmToolAction(requestId, { kind: "public_query", preview }, signal),
          record_artifact: (artifact) => {
            this.recordArtifact(actor, requestId, artifact);
          },
          record_pc_file: (reference) => this.recordPcFile(actor, requestId, reference),
          find_pc_file_history: (query) => findPcFileHistory(this.deps.store, actor.device_id, actorKey(actor), query),
          find_local_pc_file_history: (query) => findLocalPcFileHistory(this.deps.store, actor.device_id, actorKey(actor), query, workItemId),
          record_output: (output) => {
            recordMobileAgentOutput(
              this.deps,
              actorKey(actor),
              requestId,
              output,
            );
          },
          record_file_output: async (source, signal) => {
            await recordMobileAgentFileOutput(this.deps, actorKey(actor), requestId, source, signal);
          },
          record_document_source: (source) => {
            if (documentSources.size < MOBILE_AGENT_MAX_DOCUMENT_SOURCES) {
              documentSources.set(source.source_url, source);
            }
          },
          record_group_message_source: (source) => {
            const key = JSON.stringify([source.message.conversation_id, source.message.message_id]);
            if (
              groupMessageSources.has(key) ||
              groupMessageSources.size < MOBILE_AGENT_MAX_GROUP_MESSAGE_SOURCES
            ) {
              groupMessageSources.set(key, source);
            }
          },
          list_previous_email_sources: () => this.deps.store.read((tx) => {
            this.assertNotForgotten(tx, this.requireRecord(tx, requestId));
            return previousTurns.flatMap((turn) => turn.state !== "settled" ? [] :
              tx.listMobileAgentArtifacts(turn.request_id).flatMap(({ artifact }) =>
                artifact.kind === "email_source" ? [artifact] : [],
              ),
            );
          }),
          find_previous_group_message_source: (groupId, messageId) => this.deps.store.read((tx) => {
            this.assertNotForgotten(tx, this.requireRecord(tx, requestId));
            for (const turn of previousTurns) {
              if (turn.state !== "settled") continue;
              const source = this.readGroupMessageSources(tx, turn).find(({ message }) =>
                message.conversation_id === groupId && message.message_id === messageId,
              );
              if (source !== undefined) return source;
            }
            return undefined;
          }),
        }),
      ) ?? [];
      await this.conversation.submit(
        {
          request_id: requestId,
          lane: "private",
          origin: "paired_device",
          purpose: "semantic_summary",
          input: prompt,
          ...(images.length === 0 ? {} : { images }),
        },
        {
          actor,
          onResponseReset: () => {
            this.publishReset(requestId);
          },
          onDelta: (delta) => {
            this.publishDelta(requestId, delta);
          },
          onResponseCommitted: (text) => {
            this.publishCommitted(requestId, text);
          },
          onInputQueue: (queue) => {
            this.publishInputQueue(requestId, queue);
          },
          onToolProgress: (event) => {
            this.publishToolProgress(requestId, event);
          },
          onRetry: (retry) => {
            this.publishRetry(requestId, retry);
          },
          onContextProgress: (context) => {
            this.publishContext(requestId, context);
          },
          private_native_file_tools: true,
          private_tools: [
            ...(proposalSteps === undefined ? [] : [this.proposalStepTool(actor, requestId, proposalSteps.length)]),
            ...activityTools,
            ...attachmentTools,
            ...privateTools,
            ...(proposalSteps !== undefined || workItemId === undefined || previousTurns.length === 0 ? [] : [
              privateDelegationResultTool(
                () => this.deps.store.read((tx) => {
                  requireActivePairedDevice(tx.findDevice(actor.device_id));
                  const request = this.requireRecord(tx, requestId);
                  this.assertOwner(request, actorKey(actor));
                  this.assertNotForgotten(tx, request);
                  return tx.listAgentDelegationsForWorkItem(workItemId)
                    .filter((record) => record.request_id !== requestId);
                }),
                (sourceRequestId) => this.recordArtifact(actor, requestId, {
                  kind: "mobile_agent_request", object_id: sourceRequestId, revision: 1,
                }),
              ),
            ]),
            ...(this.delegation === undefined || proposalSteps !== undefined ? [] : privateDelegationTools(
              this.delegation.service, actor, requestId, this.delegation.snapshots,
            )),
          ],
          ...(checkpoint === undefined
            ? {}
            : { private_checkpoint: checkpoint }),
          ...(branchFromEntryId === undefined
            ? {}
            : { private_branch_from_entry_id: branchFromEntryId }),
          private_model_settings: modelSettings,
        },
      );
      const settled = this.persistCompletion(
        requestId,
        actor,
        [...documentSources.values()],
        [...groupMessageSources.values()],
      );
      if (settled) this.persistSessionCheckpoint(requestId, actor);
    } catch (error) {
      this.persistFailure(requestId, error);
    } finally {
      this.publishDone(requestId, actor);
    }
  }

  private proposalStepTool(actor: PairedDeviceActor, requestId: string, stepCount: number): LaneToolDefinition {
    return {
      name: "report_proposal_step",
      label: "更新提案步骤",
      description: "Report progress as you work through the numbered proposal preparation steps. Call this when you start each step (running), when its preparation result is ready (completed), or when blocked. Use the original step number. This reports preparation only and does not approve or execute any action.",
      parameters: z.toJSONSchema(proposalStepReportSchema.extend({ step: z.number().int().min(1).max(stepCount) })),
      execute: async (_id, input, signal) => {
        signal?.throwIfAborted();
        const { step, state } = parseInput(proposalStepReportSchema, input);
        const steps = this.deps.store.transaction((tx) => {
          const request = this.requireRecord(tx, requestId);
          this.assertOwner(request, actorKey(actor));
          this.assertNotForgotten(tx, request);
          requireActivePairedDevice(tx.findDevice(actor.device_id));
          const current = proposalPreparationSteps(tx.findApprovedSuggestionPromptForRequest(requestId));
          const previous = current?.[step - 1];
          if (current === undefined || previous === undefined || isTerminal(request.state)) {
            throw new AppError("invalid_request", "无法更新这条提案步骤");
          }
          if (previous.state === "completed" || previous.state === state) return undefined;
          const updated = current.map((item, index) => index === step - 1 ? { ...item, state } : item);
          tx.updateSuggestionPreparationSteps(requestId, updated.map((item) => item.state));
          return updated;
        });
        const live = this.liveRequests.get(requestId);
        if (live !== undefined && steps !== undefined) {
          live.proposalSteps = steps;
          this.markProgress(live);
          this.publishSnapshot(live);
        }
        return JSON.stringify({ status: "recorded" });
      },
    };
  }

  private activityTools(
    actor: PairedDeviceActor,
    currentRequestId: string,
  ): readonly LaneToolDefinition[] {
    return [{
      name: MOBILE_PI_ACTIVITY_TOOL_NAME,
      label: "Read my Pi task activity",
      description:
        "Read this paired phone's current and optionally recent Pi requests. Use it when the user asks what is still running, how a task is progressing, whether Pi appears stuck, or what happened to the previous request. The model may choose include_recent and a result limit. Results contain a short task summary, public request state, safe work activity, progress age, queued follow-up counts, and final error code when present. They exclude prompts beyond the short summary, tool arguments or results, internal identifiers, workspace paths, and model output. This tool is read-only and cannot stop, retry, approve, execute, reconcile, or call a connector.",
      parameters: z.toJSONSchema(activityInputSchema),
      execute: async (_id, args, signal) => {
        const verifiedActor = requirePairedDeviceActor(actor);
        const parsed = parseInput(activityInputSchema, args);
        signal?.throwIfAborted();

        const nowMs = Date.parse(this.deps.clock.now());
        const limit = parsed.limit ?? DEFAULT_ACTIVITY_ITEMS;
        const includeRecent = parsed.include_recent === true;
        const { active, recent, selected } = this.deps.store.read((tx) => {
          requireActivePairedDevice(
            tx.findDevice(verifiedActor.device_id),
          );
          const records = tx
            .listMobileAgentRequests(actorKey(verifiedActor))
            .filter((record) =>
              record.request_id !== currentRequestId &&
              (includeRecent || isInFlight(record.state)) &&
              !mobileAgentWorkItemIsForgotten(tx, record.work_item_id)
            );
          const active = records.filter((record) => isInFlight(record.state));
          const recent = records.filter((record) => isTerminal(record.state))
            .sort((left, right) => right.updated_at.localeCompare(left.updated_at));
          const selected = [...active, ...recent].slice(0, limit)
            .map((record) => ({
              record,
              summary: requestLabel(
                tx.getObject(record.input_ref).content,
                0,
                0,
              ) || "未命名请求",
            }));
          return { active: active.length, recent: recent.length, selected };
        });
        signal?.throwIfAborted();

        for (const { record } of selected) {
          this.recordArtifact(verifiedActor, currentRequestId, {
            kind: "mobile_agent_request",
            object_id: record.request_id,
            revision: 1,
          });
        }
        signal?.throwIfAborted();

        return JSON.stringify({
          generated_at: this.deps.clock.now(),
          counts: { active, recent },
          returned: selected.length,
          truncated: active + recent > selected.length,
          limits: {
            results: limit,
            include_recent: includeRecent,
          },
          tasks: selected.map(({ record, summary }) => {
            const live = this.liveRequests.get(record.request_id);
            let state = record.state;
            if (live !== undefined) {
              try {
                state = this.conversation.getSafeRunStatus({ request_id: record.request_id }).request_state;
              } catch (error) {
                if (!isAppError(error) || error.code !== "precondition_failed") throw error;
              }
            }
            const activity = live === undefined
              ? undefined
              : [...live.tools.values()].at(-1) ??
                (live.hasUsedTools ? "composing" : undefined);
            const progressAgeMs = live === undefined
              ? undefined
              : Math.max(0, nowMs - live.lastProgressAtMs);
            const queue = live?.inputQueue;
            return {
              summary,
              state,
              created_at: record.created_at,
              updated_at: record.updated_at,
              ...(activity === undefined ? {} : { activity }),
              ...(progressAgeMs === undefined
                ? {}
                : {
                    progress_age_seconds: Math.floor(
                      progressAgeMs / 1_000,
                    ),
                  }),
              ...(queue === undefined ||
                (queue.steering === 0 && queue.follow_up === 0)
                ? {}
                : { queued_input: queue }),
              ...(live?.retryProgress === undefined
                ? {}
                : { retry: live.retryProgress }),
              ...(record.error_code === undefined
                ? {}
                : { error_code: record.error_code }),
            };
          }),
          external_effects: "none",
        });
      },
    }];
  }

  private persistCompletion(
    requestId: string,
    actor: PairedDeviceActor,
    documentSources: readonly MobileAgentDocumentSource[],
    groupMessageSources: readonly MobileAgentGroupMessageSource[],
  ): boolean {
    try {
      const status = this.conversation.getSafeRunStatus({
        request_id: requestId,
      });
      const privateText = this.conversation.getPrivateRunText(actor, requestId);
      const now = this.deps.clock.now();
      this.deps.store.transaction((tx) => {
        const existing = tx.findMobileAgentRequest(requestId);
        if (existing === undefined) {
          throw new AppError("internal_error", "手机 Pi 请求记录缺失");
        }
        const responseRef =
          existing.response_ref ??
          (privateText.text === undefined
            ? undefined
            : insertPrivateObject(
                this.deps,
                tx,
                "mobile_agent_response",
                privateText.text,
                now,
              ));
        tx.updateMobileAgentRequest({
          ...existing,
          state: status.request_state,
          run_id: status.run_id,
          response_ref: responseRef,
          document_sources_ref:
            status.request_state === "settled" && documentSources.length > 0
              ? insertPrivateObject(
                  this.deps, tx, "mobile_agent_document_sources",
                  JSON.stringify(documentSources), now,
                )
              : undefined,
          group_message_sources_ref:
            status.request_state === "settled" && groupMessageSources.length > 0
              ? insertPrivateObject(
                  this.deps, tx, "mobile_agent_group_message_sources",
                  JSON.stringify(groupMessageSources), now,
                )
              : undefined,
          active_input_mode: status.active_input_mode,
          error_code: status.error_code,
          updated_at: now,
        });
      });
      return status.request_state === "settled";
    } catch (error) {
      this.logPersistenceFailure("complete", error);
      return false;
    }
  }

  private persistFailure(requestId: string, error: unknown): void {
    try {
      const code: ErrorCode = isAppError(error)
        ? error.code
        : "local_model_unavailable";
      let status:
        | ReturnType<ConversationService["getSafeRunStatus"]>
        | undefined;
      try {
        status = this.conversation.getSafeRunStatus({
          request_id: requestId,
        });
      } catch (statusError) {
        if (
          !isAppError(statusError) ||
          statusError.code !== "precondition_failed"
        ) {
          throw statusError;
        }
      }
      const now = this.deps.clock.now();
      this.deps.store.transaction((tx) => {
        const existing = tx.findMobileAgentRequest(requestId);
        if (existing === undefined) {
          throw new AppError("internal_error", "手机 Pi 请求记录缺失");
        }
        tx.updateMobileAgentRequest({
          ...existing,
          state:
            status?.request_state ??
            (code === "local_model_unavailable"
              ? "needs_review"
              : "failed"),
          run_id: status?.run_id ?? existing.run_id,
          active_input_mode: undefined,
          error_code: status?.error_code ?? code,
          updated_at: now,
        });
      });
    } catch (persistenceError) {
      this.logPersistenceFailure("fail", persistenceError);
    }
  }

  private persistSessionCheckpoint(
    requestId: string,
    actor: PairedDeviceActor,
  ): void {
    try {
      const checkpoint = this.conversation.getPrivateSessionCheckpoint(
        actor, requestId,
      );
      if (checkpoint === undefined) return;
      this.deps.store.transaction((tx) => {
        const request = this.requireRecord(tx, requestId);
        this.assertOwner(request, actorKey(actor));
        if (request.work_item_id === undefined) {
          throw new AppError("internal_error", "手机 Pi 工作项关联缺失");
        }
        const workItem = tx.findMobileAgentWorkItem(request.work_item_id);
        if (workItem === undefined || workItem.state === "forgotten") {
          throw new AppError("precondition_failed", "手机 Pi 工作项不可用");
        }
        this.saveWorkItemCheckpoint(tx, workItem, requestId, checkpoint);
      });
    } catch (error) {
      this.logPersistenceFailure("complete", error);
    }
  }

  private saveWorkItemCheckpoint(
    tx: DomainTransaction,
    workItem: MobileAgentWorkItemRecord,
    requestId: string,
    checkpoint: PrivateLaneSessionCheckpoint,
  ): void {
    if (workItem.session_id !== undefined && workItem.session_id !== checkpoint.session_id) {
      throw new AppError("lane_mismatch", "Pi 会话身份发生变化");
    }
    const now = this.deps.clock.now();
    const previous = tx.findMobileAgentSessionCheckpoint(workItem.work_item_id);
    const payloadRef = insertPrivateObject(
      this.deps, tx, "mobile_agent_session_checkpoint", checkpoint.entries_json,
      now, MOBILE_AGENT_SESSION_CHECKPOINT_MAX_BYTES,
    );
    tx.saveMobileAgentSessionCheckpoint({
      work_item_id: workItem.work_item_id,
      covered_request_id: requestId,
      session_id: checkpoint.session_id,
      session_format: checkpoint.session_format,
      payload_ref: payloadRef,
      entry_count: checkpoint.entry_count,
      context: checkpoint.context,
      leaf_entry_id: checkpoint.leaf_entry_id,
      created_at: previous?.created_at ?? now,
      updated_at: now,
    });
    const request = tx.findMobileAgentRequest(requestId);
    if (request === undefined) {
      throw new AppError("internal_error", "手机 Pi 请求记录缺失");
    }
    tx.updateMobileAgentRequest({
      ...request,
      pi_user_entry_id: checkpoint.last_user_entry_id,
      pi_branch_from_entry_id: checkpoint.last_user_branch_from_entry_id,
      updated_at: now,
    });
    tx.updateMobileAgentWorkItem({
      ...workItem,
      state: "open",
      session_id: checkpoint.session_id,
      revision: workItem.revision + 1,
      updated_at: now,
    }, workItem.revision);
  }

  private view(
    requestId: string,
    actor: PairedDeviceActor,
  ): MobileAgentRequestView {
    const loaded = this.loadOwnedRequest(requestId, actor);
    if (loaded.forgotten) {
      return {
        request_id: requestId,
        input: "",
        state: loaded.record.state,
        created_at: loaded.record.created_at,
        forgotten: true,
      };
    }
    const sources = loaded.documentSources.length === 0
      ? {}
      : { document_sources: loaded.documentSources };
    const groupSources = loaded.groupMessageSources.length === 0
      ? {}
      : { group_message_sources: loaded.groupMessageSources.map((source, index) => ({
          group_title: source.group_title,
          sent_at: source.message.expected_sent_at,
          href: `/mobile/agent/${encodeURIComponent(requestId)}/group-message/${index + 1}`,
        })) };
    const live = this.liveRequests.get(requestId);
    const context = live === undefined ? loaded.context : live.context;
    const contextFields = {
      ...(context === undefined ? {} : { context }),
      ...(loaded.canCompactContext ? { can_compact_context: true as const } : {}),
      ...(loaded.proposalSteps === undefined ? {} : { proposal_steps: loaded.proposalSteps }),
    };
    const retryFromTurn =
      loaded.record.state === "settled" &&
      loaded.record.pi_user_entry_id !== undefined;
    const delegations = loaded.delegations?.length ? { delegations: loaded.delegations } : {};
    try {
      const status = this.conversation.getSafeRunStatus({
        request_id: requestId,
      });
      const privateText = this.conversation.getPrivateRunText(actor, requestId);
      return {
        request_id: requestId,
        ...contextFields,
        ...sources,
        ...groupSources,
        ...delegations,
        ...this.imageViewFields(loaded.images),
        ...this.fileViewFields(loaded.files),
        ...this.outputViewFields(loaded.outputs),
        ...(loaded.record.parent_request_id === undefined
          ? {}
          : { parent_request_id: loaded.record.parent_request_id }),
        ...(retryFromTurn ? { can_retry_from_turn: true as const } : {}),
        input: loaded.input,
        state: status.request_state,
        created_at: loaded.record.created_at,
        model_settings: this.workItemModelSettingsFromStore(
          loaded.record.work_item_id,
        ),
        ...(status.active_input_mode === undefined
          ? {}
          : { active_input_mode: status.active_input_mode }),
        ...mobileResponseFields(privateText.text),
        ...(loaded.handoff === undefined ? {} : { handoff: loaded.handoff }),
        ...(loaded.artifacts.length === 0
          ? {}
          : { artifacts: loaded.artifacts }),
        ...(status.error_code === undefined
          ? {}
          : { error_code: status.error_code }),
      };
    } catch (error) {
      if (!isAppError(error) || error.code !== "precondition_failed") {
        throw error;
      }
    }

    return {
      request_id: requestId,
      ...contextFields,
      ...sources,
      ...groupSources,
      ...delegations,
      ...this.imageViewFields(loaded.images),
      ...this.fileViewFields(loaded.files),
      ...this.outputViewFields(loaded.outputs),
      ...(loaded.record.parent_request_id === undefined
        ? {}
        : { parent_request_id: loaded.record.parent_request_id }),
      ...(retryFromTurn ? { can_retry_from_turn: true as const } : {}),
      input: loaded.input,
      state: loaded.record.state,
      created_at: loaded.record.created_at,
      model_settings: this.workItemModelSettingsFromStore(
        loaded.record.work_item_id,
      ),
      ...(loaded.record.active_input_mode === undefined
        ? {}
        : { active_input_mode: loaded.record.active_input_mode }),
      ...mobileResponseFields(loaded.response),
      ...(loaded.handoff === undefined ? {} : { handoff: loaded.handoff }),
      ...(loaded.artifacts.length === 0
        ? {}
        : { artifacts: loaded.artifacts }),
      ...(loaded.record.error_code === undefined
        ? {}
        : { error_code: loaded.record.error_code }),
    };
  }

  private loadOwnedRequest(
    requestId: string,
    actor: PairedDeviceActor,
  ): LoadedRequest {
    return this.deps.store.read((tx) => {
      const record = this.requireRecord(tx, requestId);
      this.assertOwner(record, actorKey(actor));
      const forgotten =
        record.work_item_id !== undefined &&
        mobileAgentWorkItemIsForgotten(tx, record.work_item_id);
      if (forgotten) {
        return {
          record,
          input: "",
          images: [],
          files: [],
          outputs: [],
          artifacts: [],
          documentSources: [],
          groupMessageSources: [],
          forgotten: true,
        };
      }
      const response =
        record.response_ref === undefined
          ? undefined
          : tx.getObject(record.response_ref).content;
      const handoffRecord = tx.findMobileAgentHandoff(requestId);
      const artifacts = tx
        .listMobileAgentArtifacts(requestId)
        .map(({ artifact }) => resolveMobileAgentArtifact(
            tx,
            artifact,
            this.deps.clock.now(),
            requestId,
          ));
      return {
        record,
        input: tx.getObject(record.input_ref).content,
        proposalSteps: proposalPreparationSteps(tx.findApprovedSuggestionPromptForRequest(requestId)),
        context: record.work_item_id === undefined
          ? undefined
          : tx.findMobileAgentSessionCheckpoint(record.work_item_id)?.context,
        ...(this.contextCompactionTarget(tx, record) === undefined
          ? {}
          : { canCompactContext: true }),
        images: mobileAgentImageViews(tx, record),
        files: mobileAgentFileViews(tx, record),
        outputs: mobileAgentOutputViews(tx, record),
        documentSources: record.document_sources_ref === undefined
          ? []
          : mobileAgentDocumentSourcesSchema.parse(
              JSON.parse(tx.getObject(record.document_sources_ref).content),
            ),
        groupMessageSources: this.readGroupMessageSources(tx, record),
        ...(response === undefined ? {} : { response }),
        artifacts,
        delegations: tx.listAgentDelegations(requestId).map((delegation) => {
          const view = agentDelegationView(delegation, this.delegation?.openSource !== undefined);
          const options = this.delegation?.service.confirmationOptions(tx, delegation);
          return {
            ...view, ...(options === undefined ? {} : { options }),
            ...(this.delegation?.service.canCancel(delegation) ? { can_cancel: true as const } : {}),
          ...(this.delegation?.service.canSteer(delegation) ? { can_steer: true as const } : {}),
          };
        }),
        forgotten: false,
        ...(handoffRecord === undefined
          ? {}
          : {
              handoff: resolveMobileAgentHandoff(
                tx,
                handoffRecord.handoff,
              ),
            }),
      };
    });
  }

  private readGroupMessageSources(
    tx: DomainTransaction,
    record: MobileAgentRequestRecord,
  ): readonly MobileAgentGroupMessageSource[] {
    const ref = record.group_message_sources_ref;
    return ref === undefined
      ? []
      : mobileAgentGroupMessageSourcesSchema.parse(JSON.parse(tx.getObject(ref).content));
  }

  private readInlineImages(
    tx: DomainTransaction,
    record: MobileAgentRequestRecord,
  ): readonly MobileAgentImageInput[] {
    const refs = storedMobileAgentImages(tx, record);
    return mobileAgentImagesSchema.parse(
      refs.map(({ mime_type, object_ref }) => ({
        mime_type,
        data: tx.getObject(object_ref).content,
      })),
    );
  }

  private imageViewFields(
    images: readonly MobileAgentImageView[],
  ): { readonly images?: readonly MobileAgentImageView[] | undefined } {
    return images.length === 0 ? {} : { images };
  }

  private fileViewFields(
    files: readonly MobileAgentFileView[],
  ): { readonly files?: readonly MobileAgentFileView[] | undefined } {
    return files.length === 0 ? {} : { files };
  }

  private outputViewFields(
    outputs: readonly MobileAgentOutputView[],
  ): { readonly outputs?: readonly MobileAgentOutputView[] | undefined } {
    return outputs.length === 0 ? {} : { outputs };
  }

  private recordArtifact(
    actor: PairedDeviceActor,
    requestId: string,
    artifact: Exclude<MobileAgentArtifactRef, { kind: "pc_pdf" | "pc_workbook" | "pc_file" }>,
  ): void {
    const now = this.deps.clock.now();
    this.deps.store.transaction((tx) => {
      const record = this.requireRecord(tx, requestId);
      this.assertOwner(record, actorKey(actor));
      if (
        artifact.kind === "email_source" &&
        tx.listMobileAgentArtifacts(requestId)
          .filter((entry) => entry.artifact.kind === "email_source").length >=
          MOBILE_AGENT_MAX_EMAIL_SOURCES
      ) {
        return;
      }
      if (
        resolveMobileAgentArtifact(tx, artifact, now).link_state !== "current"
      ) {
        return;
      }
      tx.insertMobileAgentArtifact({
        request_id: requestId,
        artifact,
        created_at: now,
      });
    });
  }

  private recordPcFile(
    actor: PairedDeviceActor,
    requestId: string,
    reference: PrivatePcPdfReference | PrivatePcWorkbookReference | PrivatePcFileReference,
  ): void {
    const now = this.deps.clock.now();
    this.deps.store.transaction((tx) => {
      const request = this.requireRecord(tx, requestId);
      this.assertOwner(request, actorKey(actor));
      this.assertNotForgotten(tx, request);
      const object = pcFileObject(requestId, reference);
      const links = tx.listMobileAgentArtifacts(requestId)
        .filter(({ artifact }) =>
          artifact.kind === "pc_pdf" || artifact.kind === "pc_workbook" || artifact.kind === "pc_file");
      if (links.some(({ artifact }) => artifact.object_id === object.object_id)) return;
      if (links.length >= MOBILE_AGENT_MAX_OUTPUTS) throw new AppError("payload_too_large", "电脑文件链接数量超过上限");
      tx.insertObject(object, now);
      const kind = "page" in reference ? "pc_pdf" : "section" in reference ? "pc_workbook" : "pc_file";
      tx.insertMobileAgentArtifact({
        request_id: requestId,
        artifact: { kind, object_id: object.object_id, revision: 1 },
        created_at: now,
      });
    });
  }

  private resolveWorkItem(
    tx: DomainTransaction,
    parentRequestId: string | undefined,
    owner: string,
    now: string,
    requestedModelSettings: MobileAgentModelSettings | undefined,
  ): MobileAgentWorkItemRecord {
    if (parentRequestId !== undefined) {
      const parent = this.requireRecord(tx, parentRequestId);
      if (parent.work_item_id !== undefined) {
        const existing = tx.findMobileAgentWorkItem(parent.work_item_id);
        if (existing === undefined || existing.state === "forgotten") {
          throw new AppError("precondition_failed", "原任务已不可继续");
        }
        if (mobileAgentWorkItemIsForgotten(tx, existing.work_item_id)) {
          throw new AppError("precondition_failed", "原对话已清除");
        }
        if (existing.actor_key !== owner) {
          throw new AppError("actor_mismatch", "任务归属不符");
        }
        if (
          existing.workspace_id !== undefined &&
          existing.workspace_id !== this.workspaceId
        ) {
          throw new AppError(
            "precondition_failed",
            "原任务绑定的是另一个工作区，请另开任务",
          );
        }
        const settings = requestedModelSettings ??
          this.normalizeStoredModelSettings(existing);
        const changed =
          existing.workspace_id !== this.workspaceId ||
          existing.model_option_id !== settings.model_id ||
          existing.thinking_level !== settings.thinking_level;
        const bound: MobileAgentWorkItemRecord = changed
          ? {
              ...existing,
              workspace_id: this.workspaceId,
              model_option_id: settings.model_id,
              thinking_level: settings.thinking_level,
              revision: existing.revision + 1,
              updated_at: now,
            }
          : existing;
        if (changed) {
          tx.updateMobileAgentWorkItem(bound, existing.revision);
        }
        if (
          this.compactingWorkItems.has(bound.work_item_id) ||
          tx.findActiveMobileAgentRequestForWorkItem(bound.work_item_id) !==
          undefined
        ) {
          throw new AppError("run_already_active", "原任务仍在执行");
        }
        return bound;
      }
    }

    const workItem: MobileAgentWorkItemRecord = {
      work_item_id: makeWorkItemId(this.deps.ids.next("work_item")),
      actor_key: owner,
      state: "active",
      workspace_id: this.workspaceId,
      model_option_id:
        requestedModelSettings?.model_id ??
        this.defaultModelSettings().model_id,
      thinking_level:
        requestedModelSettings?.thinking_level ??
        this.defaultModelSettings().thinking_level,
      revision: 1,
      created_at: now,
      updated_at: now,
    };
    tx.insertMobileAgentWorkItem(workItem);
    if (parentRequestId !== undefined) {
      const parent = this.requireRecord(tx, parentRequestId);
      tx.updateMobileAgentRequest({
        ...parent,
        work_item_id: workItem.work_item_id,
        updated_at: now,
      });
    }
    return workItem;
  }

  private workItemModelSettings(
    tx: DomainTransaction,
    workItemId: WorkItemId | undefined,
  ): MobileAgentModelSettings {
    const workItem = workItemId === undefined
      ? undefined
      : tx.findMobileAgentWorkItem(workItemId);
    return this.normalizeStoredModelSettings(workItem);
  }

  private workItemModelSettingsFromStore(
    workItemId: WorkItemId | undefined,
  ): MobileAgentModelSettings {
    return this.deps.store.read((tx) =>
      this.workItemModelSettings(tx, workItemId)
    );
  }

  private normalizeStoredModelSettings(
    workItem: MobileAgentWorkItemRecord | undefined,
  ): MobileAgentModelSettings {
    const fallback = this.defaultModelSettings();
    try {
      return this.conversation.normalizePrivateModelSettings({
        model_id: workItem?.model_option_id ?? fallback.model_id,
        thinking_level: workItem?.thinking_level ?? fallback.thinking_level,
      });
    } catch {
      return fallback;
    }
  }

  private assertModelConfigRevision(revision: string | undefined): void {
    if (revision !== undefined && revision !== this.modelConfigRevision()) {
      throw new AppError("revision_conflict", "模型配置已更新");
    }
  }

  private loadWorkItemCheckpoint(
    tx: DomainTransaction,
    workItemId: WorkItemId | undefined,
    previousTurns: readonly MobileAgentRequestRecord[],
  ): {
    checkpoint: PrivateLaneSessionCheckpoint | undefined;
    uncoveredTurns: readonly MobileAgentRequestRecord[];
  } {
    const saved = workItemId === undefined
      ? undefined
      : tx.findMobileAgentSessionCheckpoint(workItemId);
    if (saved === undefined) {
      return { checkpoint: undefined, uncoveredTurns: previousTurns };
    }

    let uncoveredTurns: readonly MobileAgentRequestRecord[];
    if (saved.covered_request_id === undefined) {
      // Older snapshots only record when they were written.
      uncoveredTurns = previousTurns.filter((turn) => turn.updated_at > saved.updated_at);
    } else {
      const covered = previousTurns.findIndex(
        (turn) => turn.request_id === saved.covered_request_id,
      );
      // If the snapshot predates the history window, every visible turn is newer.
      uncoveredTurns = covered === -1 ? previousTurns : previousTurns.slice(0, covered);
    }
    return {
      checkpoint: this.readCheckpoint(tx, saved),
      uncoveredTurns,
    };
  }

  private readCheckpoint(
    tx: DomainTransaction,
    saved: MobileAgentSessionCheckpointRecord,
  ): PrivateLaneSessionCheckpoint {
    return {
      session_id: saved.session_id,
      session_format: saved.session_format,
      entries_json: tx.getObject(saved.payload_ref).content,
      entry_count: saved.entry_count,
      leaf_entry_id: saved.leaf_entry_id,
    };
  }

  private previousTurns(
    tx: DomainTransaction,
    request: MobileAgentRequestRecord,
    limit: number,
    states: "settled" | "any" = "settled",
  ): readonly MobileAgentRequestRecord[] {
    const linkedTurns = request.work_item_id === undefined
      ? []
      : tx.listPreviousMobileAgentWorkItemRequests(
          request.work_item_id,
          request.request_id,
          request.actor_key,
          limit,
          states,
        );
    const turns = [...linkedTurns];
    // Older requests may predate WorkItems. Continue behind the earliest
    // linked turn along its original chain to include that history as well.
    let cursor = (turns.at(-1) ?? request).parent_request_id;
    while (cursor !== undefined && turns.length < limit) {
      const record = this.requireRecord(tx, cursor);
      this.assertOwner(record, request.actor_key);
      turns.push(record);
      cursor = record.parent_request_id;
    }
    return turns;
  }

  /** Adds only the text of already settled turns beyond the Pi checkpoint. */
  private withPriorTurnText(
    tx: DomainTransaction,
    previousTurns: readonly MobileAgentRequestRecord[],
    currentPrompt: string,
  ): string {
    const blocks: string[] = [];
    let remaining = MOBILE_AGENT_CONTINUATION_MAX_CHARS;
    for (const record of previousTurns) {
      if (record.state !== "settled") {
        throw new AppError(
          "precondition_failed",
          "上一轮尚未完成，不能继续追问",
        );
      }
      if (remaining === 0) break;
      const input = tx.getObject(record.input_ref).content;
      const response =
        record.response_ref === undefined
          ? undefined
          : tx.getObject(record.response_ref).content;
      const prefix = `用户：\n${input.slice(0, MOBILE_AGENT_REQUEST_MAX_CHARS)}\nPi：\n`;
      const fittedPrefix = prefix.slice(0, remaining);
      const included =
        fittedPrefix +
        (response ?? "（上一轮没有文字答复）").slice(
          0,
          remaining - fittedPrefix.length,
        );
      blocks.push(included);
      remaining -= included.length;
    }
    return [
      "<previous-private-conversation>",
      ...blocks.reverse(),
      "</previous-private-conversation>",
      "",
      "用户现在继续：",
      currentPrompt,
    ].join("\n");
  }

  private publishDelta(requestId: string, delta: string): void {
    const live = this.liveRequests.get(requestId);
    if (live === undefined || delta.length === 0) {
      return;
    }
    live.retryProgress = undefined;
    this.markProgress(live);
    live.text = `${live.text}${delta}`.slice(-MAX_LIVE_RESPONSE_CHARS);
    const html = live.listeners.size === 0
      ? undefined
      : this.refreshStreamMarkdown(live)
        ? live.markdownHtml
        : undefined;
    live.sequence += 1;
    for (const listener of [...live.listeners]) {
      if (
        !this.deliver(listener, {
          type: "delta",
          sequence: live.sequence,
          delta,
          ...(html === undefined ? {} : { html }),
        })
      ) {
        live.listeners.delete(listener);
      }
    }
  }

  private publishReset(requestId: string): void {
    const live = this.liveRequests.get(requestId);
    if (live === undefined) {
      return;
    }
    live.text = "";
    this.clearStreamMarkdown(live);
    live.retryProgress = undefined;
    this.markProgress(live);
    this.publishSnapshot(live);
  }

  private publishCommitted(requestId: string, text: string): void {
    const live = this.liveRequests.get(requestId);
    if (live === undefined) {
      return;
    }
    live.text = text;
    this.refreshStreamMarkdown(live, true);
    live.retryProgress = undefined;
    this.markProgress(live);
    this.publishSnapshot(live);
  }

  private publishRetry(requestId: string, retry: RetryProgress): void {
    const live = this.liveRequests.get(requestId);
    if (live === undefined) {
      return;
    }
    live.text = "";
    this.clearStreamMarkdown(live);
    live.retryProgress = retry;
    this.markProgress(live);
    this.publishSnapshot(live);
  }

  private publishInputQueue(
    requestId: string,
    queue: InputQueueSnapshot,
  ): void {
    const live = this.liveRequests.get(requestId);
    if (live === undefined) {
      return;
    }
    if (
      live.inputQueue.steering === queue.steering &&
      live.inputQueue.follow_up === queue.follow_up
    ) {
      return;
    }
    live.inputQueue = queue;
    this.markProgress(live);
    this.publishSnapshot(live);
  }

  private publishContext(requestId: string, context: MobileAgentContext | undefined): void {
    const live = this.liveRequests.get(requestId);
    if (live === undefined || (
      live.context?.percent === context?.percent &&
      live.context?.compaction === context?.compaction
    )) return;
    live.context = context;
    this.markProgress(live);
    this.publishSnapshot(live);
  }

  private publishToolProgress(
    requestId: string,
    event: Extract<LaneRuntimeEvent, {
      type: "tool_started" | "tool_finished";
    }>,
  ): void {
    const live = this.liveRequests.get(requestId);
    if (live === undefined) {
      return;
    }
    if (event.type === "tool_started") {
      if (live.tools.has(event.tool_call_id)) {
        return;
      }
      live.tools.set(event.tool_call_id, event.stage);
      live.hasUsedTools = true;
      live.retryProgress = undefined;
    } else if (!live.tools.delete(event.tool_call_id)) {
      return;
    } else if (!live.completedStages.includes(event.stage)) {
      live.completedStages.push(event.stage);
    }
    this.markProgress(live);
    this.publishSnapshot(live);
  }

  private publishSnapshot(live: LiveRequest): void {
    live.sequence += 1;
    const snapshot = this.snapshot(live, "running");
    for (const listener of [...live.listeners]) {
      if (!this.deliver(listener, snapshot)) {
        live.listeners.delete(listener);
      }
    }
  }

  private snapshot(
    live: LiveRequest,
    state: RequestState,
  ): Extract<MobileAgentRequestStreamEvent, { type: "snapshot" }> {
    const activity = [...live.tools.values()].at(-1) ??
      (live.hasUsedTools ? "composing" : undefined);
    const progressAgeMs = Math.max(
      0,
      Date.parse(this.deps.clock.now()) - live.lastProgressAtMs,
    );
    if (live.text !== live.lastRenderedMarkdownText) {
      this.refreshStreamMarkdown(live, true);
    }
    return {
      type: "snapshot",
      sequence: live.sequence,
      state,
      text: live.text,
      ...(live.markdownHtml === "" ? {} : { html: live.markdownHtml }),
      ...(activity === undefined ? {} : { activity }),
      ...(live.completedStages.length === 0
        ? {}
        : { completed_activities: [...live.completedStages] }),
      ...(progressAgeMs === 0 ? {} : { progress_age_ms: progressAgeMs }),
      ...(live.retryProgress === undefined
        ? {}
        : { retry: live.retryProgress }),
      ...(live.inputQueue.steering === 0 && live.inputQueue.follow_up === 0
        ? {}
        : { input_queue: live.inputQueue }),
      ...(live.modelSettings === undefined ? {} : { model_settings: live.modelSettings }),
      ...(live.context === undefined ? {} : { context: live.context }),
      ...(live.proposalSteps === undefined ? {} : { proposal_steps: live.proposalSteps }),
      ...(live.pendingConfirmation?.confirmation.kind === "public_query"
        ? { public_query: { ...live.pendingConfirmation.confirmation.preview, confirmation_id: live.pendingConfirmation.id } }
        : {}),
      ...(live.pendingConfirmation?.confirmation.kind === "attachment_save"
        ? { attachment_save: { ...live.pendingConfirmation.confirmation.preview, confirmation_id: live.pendingConfirmation.id } }
        : {}),
    };
  }

  private markProgress(live: LiveRequest): void {
    live.lastProgressAtMs = Date.parse(this.deps.clock.now());
  }

  private refreshStreamMarkdown(live: LiveRequest, force = false): boolean {
    const nowMs = Date.parse(this.deps.clock.now());
    if (
      !force &&
      live.lastMarkdownRenderAtMs !== 0 &&
      nowMs - live.lastMarkdownRenderAtMs < STREAM_MARKDOWN_RENDER_INTERVAL_MS &&
      live.text.length - live.lastRenderedMarkdownText.length < STREAM_MARKDOWN_RENDER_CHARS
    ) {
      return false;
    }
    live.markdownHtml = renderMobileMarkdownStreaming(live.text);
    live.lastMarkdownRenderAtMs = nowMs;
    live.lastRenderedMarkdownText = live.text;
    return true;
  }

  private clearStreamMarkdown(live: LiveRequest): void {
    live.markdownHtml = "";
    live.lastMarkdownRenderAtMs = 0;
    live.lastRenderedMarkdownText = "";
  }

  private publishDone(
    requestId: string,
    actor: PairedDeviceActor,
  ): void {
    const live = this.liveRequests.get(requestId);
    if (live === undefined) {
      return;
    }
    live.pendingConfirmation?.finish();
    live.sequence += 1;
    try {
      const request = this.view(requestId, actor);
      for (const listener of [...live.listeners]) {
        this.deliver(listener, {
          type: "done",
          sequence: live.sequence,
          request,
        });
      }
    } catch (error) {
      this.logPersistenceFailure("complete", error);
    } finally {
      live.listeners.clear();
      this.liveRequests.delete(requestId);
    }
  }

  private deliver(
    listener: (event: MobileAgentRequestStreamEvent) => void,
    event: MobileAgentRequestStreamEvent,
  ): boolean {
    try {
      listener(event);
      return true;
    } catch {
      return false;
    }
  }

  private requireRecord(
    tx: DomainTransaction,
    requestId: string,
  ): MobileAgentRequestRecord {
    const record = tx.findMobileAgentRequest(requestId);
    if (record === undefined) {
      throw new AppError("precondition_failed", "请求尚未被受理");
    }
    return record;
  }

  private assertOwner(record: MobileAgentRequestRecord, actual: string): void {
    if (record.actor_key !== actual) {
      throw new AppError("actor_mismatch", "请求归属不符");
    }
  }

  private assertNotForgotten(
    tx: DomainTransaction,
    record: MobileAgentRequestRecord,
  ): void {
    if (
      record.work_item_id !== undefined &&
      mobileAgentWorkItemIsForgotten(tx, record.work_item_id)
    ) {
      throw new AppError("precondition_failed", "这段对话已清除");
    }
  }

  private requireOwnedRequest(
    requestId: string,
    actor: PairedDeviceActor,
  ): MobileAgentRequestRecord {
    return this.deps.store.read((tx) => {
      const record = this.requireRecord(tx, requestId);
      this.assertOwner(record, actorKey(actor));
      return record;
    });
  }

  private logPersistenceFailure(
    phase: "complete" | "fail",
    error: unknown,
  ): void {
    this.deps.logger.error("mobile_agent.persistence_failed", {
      phase,
      code: isAppError(error) ? error.code : "internal_error",
    });
  }
}
