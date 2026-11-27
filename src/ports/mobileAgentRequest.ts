import type {
  MobileAgentContext,
  MobileAttachmentSavePreview,
  MobileAgentFileInput,
  MobileAgentImageInput,
  MobileAgentHandoffOption,
  MobileAgentModelOption,
  MobileAgentModelSettings,
  MobileAgentRequestSummary,
  MobileAgentConversationSummary,
  MobileAgentRequestView,
  MobileAgentThreadView,
  MobilePublicQueryPreview,
  MobileProposalStep,
} from "../contracts/mobile.js";
import type {
  InputQueueSnapshot,
  RequestState,
  ToolStage,
} from "../contracts/lane.js";
import type { RetryProgress } from "./laneRunner.js";
import type { MobileAgentGroupMessageSource } from "../contracts/conversation.js";
import type { OfficeSection, OfficeSectionInput } from "./privateOfficeReader.js";
import type {
  PrivatePcFileReference,
  PrivatePcPdfReference,
  PrivatePcWorkbookReference,
} from "./privatePcFiles.js";
import type { MobileUploadDraftFile, MobileUploadDraftText, MobileUploadProgress } from "../contracts/mobileUploads.js";
import type { PrivatePdfRangeSource } from "./privatePdfReader.js";
import type { DelegationSourcePreview } from "../contracts/agentDelegation.js";

export interface MobileAgentUploadAccess {
  list(actor: unknown, requestId: string): readonly MobileUploadDraftFile[];
  draft(actor: unknown, requestId: string): MobileUploadDraftText | undefined;
  saveDraft(actor: unknown, requestId: string, input: unknown): void;
  begin(actor: unknown, requestId: string, uploadId: string, input: unknown): MobileUploadProgress;
  status(actor: unknown, requestId: string, uploadId: string): MobileUploadProgress;
  append(actor: unknown, requestId: string, uploadId: string, offset: number, bytes: Uint8Array): MobileUploadProgress;
  remove(actor: unknown, requestId: string, uploadId: string): void;
}

export interface MobileAgentRangedFile extends PrivatePdfRangeSource {
  readonly name: string;
  readonly mime_type: string;
  readonly representation_version?: string | undefined;
  verify?(): void;
  close?(): void;
}

export interface MobileAgentFileOutputSource extends MobileAgentRangedFile {
  readonly kind: "file" | "image";
  verify?(): void;
}

export type SaveLocalAttachment = (
  destination: string,
  source: PrivatePdfRangeSource & { verify(): void },
  signal?: AbortSignal,
) => Promise<void>;

/**
 * 同一私有运行的即时事件。
 *
 * `snapshot` 用于晚连接或重连时替换浏览器中的临时文本；`delta` 只继续
 * 追加尚未观察到的片段。`done` 才携带已经持久化的原请求视图。增量文本
 * 不落盘，也不进入安全事件或日志。
 */
export type MobileAgentRequestStreamEvent =
  | {
      readonly type: "snapshot";
      readonly sequence: number;
      readonly state: RequestState;
      readonly text: string;
      /** Safe server-rendered HTML for the current partial Markdown. */
      readonly html?: string;
      readonly activity?: ToolStage | "composing";
      readonly completed_activities?: readonly ToolStage[];
      /** 距最近一次模型或工具进展的时间；只用于无进展提示，不是心跳。 */
      readonly progress_age_ms?: number;
      readonly retry?: RetryProgress;
      readonly input_queue?: InputQueueSnapshot;
      readonly model_settings?: MobileAgentModelSettings;
      readonly context?: MobileAgentContext;
      readonly public_query?: MobilePublicQueryPreview;
      readonly attachment_save?: MobileAttachmentSavePreview;
      readonly proposal_steps?: readonly MobileProposalStep[];
    }
  | {
      readonly type: "delta";
      readonly sequence: number;
      readonly delta: string;
      /** Safe cumulative HTML, emitted at a bounded streaming cadence. */
      readonly html?: string;
    }
  | {
      readonly type: "done";
      readonly sequence: number;
      readonly request: MobileAgentRequestView;
    };

/**
 * 手机私密请求的窄端口。
 *
 * 路由只提交当前已认证设备 actor、固定请求标识和纯文本；lane、用途、
 * origin、run 归属和私密文本读取都由实现绑定。
 */
export interface MobileAgentRequestAccess {
  readonly uploads?: MobileAgentUploadAccess;
  newRequestId(): string;
  modelOptions(): readonly MobileAgentModelOption[];
  defaultModelSettings(): MobileAgentModelSettings;
  modelConfigRevision(): string;
  submit(actor: unknown, input: unknown): MobileAgentRequestView;
  configureModel(
    actor: unknown,
    requestId: string,
    input: unknown,
  ): Promise<MobileAgentRequestView>;
  supplement(
    actor: unknown,
    requestId: string,
    input: unknown,
  ): Promise<MobileAgentRequestView>;
  clearQueuedInput(
    actor: unknown,
    requestId: string,
    input: unknown,
  ): Promise<MobileAgentRequestView>;
  stop(actor: unknown, requestId: string, input: unknown): Promise<MobileAgentRequestView>;
  decidePublicQuery?(
    actor: unknown, requestId: string, input: unknown, assertSessionCurrent: () => void,
  ): void;
  decideAttachmentSave?(
    actor: unknown, requestId: string, input: unknown, assertSessionCurrent: () => void,
  ): void;
  startDelegation?(actor: unknown, requestId: string, input: unknown): Promise<MobileAgentRequestView>;
  reconcileDelegation?(actor: unknown, requestId: string, input: unknown): Promise<MobileAgentRequestView>;
  cancelDelegation?(actor: unknown, requestId: string, input: unknown): Promise<MobileAgentRequestView>;
  steerDelegation?(actor: unknown, requestId: string, input: unknown): Promise<MobileAgentRequestView>;
  getDelegationSource?(actor: unknown, requestId: string, id: string, index: number, signal?: AbortSignal): Promise<DelegationSourcePreview>;
  compactContext(actor: unknown, requestId: string, input: unknown): Promise<MobileAgentRequestView>;
  /** 标记整个对话任务已遗忘，并删除当前 Pi checkpoint 私密对象。 */
  forget(actor: unknown, input: unknown): MobileAgentRequestView;
  get(actor: unknown, requestId: string): MobileAgentRequestView;
  thread(actor: unknown, requestId: string, limit?: number): MobileAgentThreadView;
  isAccepted(actor: unknown, requestId: string): boolean;
  getImage?(
    actor: unknown,
    requestId: string,
    index: number,
  ): MobileAgentImageInput;
  getImageResource?(actor: unknown, requestId: string, index: number): MobileAgentImageInput | MobileAgentRangedFile;
  getFile?(
    actor: unknown,
    requestId: string,
    index: number,
  ): MobileAgentFileInput;
  getFileResource?(actor: unknown, requestId: string, index: number): MobileAgentFileInput | MobileAgentRangedFile;
  getOutput?(
    actor: unknown,
    requestId: string,
    index: number,
  ): (MobileAgentFileInput | MobileAgentRangedFile) & { readonly kind: "file" | "image" };
  previewOfficeAttachment?(file: MobileAgentFileInput, input: OfficeSectionInput): Promise<OfficeSection> | undefined;
  previewRangedOffice?(file: MobileAgentRangedFile, input: OfficeSectionInput, signal?: AbortSignal): Promise<OfficeSection> | undefined;
  getPcPdf?(actor: unknown, requestId: string, referenceId: string): PrivatePcPdfReference;
  getPcWorkbook?(actor: unknown, requestId: string, referenceId: string): PrivatePcWorkbookReference;
  getPcFile?(actor: unknown, requestId: string, referenceId: string): PrivatePcFileReference;
  getGroupMessageSource?(
    actor: unknown, requestId: string, index: number,
  ): MobileAgentGroupMessageSource;
  /** 返回已结束且可承接的新一轮上下文，不创建运行。 */
  continuation(actor: unknown, requestId: string): MobileAgentRequestView;
  list(actor: unknown): readonly MobileAgentRequestSummary[];
  listConversations(actor: unknown): readonly MobileAgentConversationSummary[];
  listHandoffOptions(actor: unknown): readonly MobileAgentHandoffOption[];
  /** 只订阅本设备拥有的请求；返回取消函数，不创建第二次 Pi 运行。 */
  subscribe(
    actor: unknown,
    requestId: string,
    listener: (event: MobileAgentRequestStreamEvent) => void,
  ): () => void;
}
