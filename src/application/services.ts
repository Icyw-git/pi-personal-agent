/**
 * 用例组合根。
 *
 * 只接受显式注入的存储、时钟、id 与日志；不读取全局单例或环境变量。
 */

import { AccountService } from "./accountService.js";
import { AccountAuthService } from "./accountAuthService.js";
import { AuthAdapterReadinessService } from "./authAdapterReadinessService.js";
import { ActionMaintenanceService } from "./actionMaintenanceService.js";
import { ActionService, type EmailDispatchScope } from "./actionService.js";
import { createLedgerDispatchReadiness } from "./dispatchReadiness.js";
import {
  createDispatchAuthGate as buildDispatchAuthGate,
  type DispatchAuthGate,
  type DispatchAuthGateOptions,
} from "./dispatchAuthGate.js";
import { ApprovalContextService } from "./approvalContextService.js";
import { FinalPreviewService } from "./finalPreviewService.js";
import { TargetPrecheckService } from "./targetPrecheckService.js";
import { AutomationService } from "./automationService.js";
import { CommitmentService } from "./commitmentService.js";
import { ConversationService } from "./conversationService.js";
import { DeviceService } from "./deviceService.js";
import { DeviceApprovalService } from "./deviceApprovalService.js";
import { EmailDraftService } from "./emailDraftService.js";
import { FactService } from "./factService.js";
import { FeishuHttpEdge, type FeishuHttpEdgeOptions } from "./feishuHttpEdge.js";
import { FeishuInboundService } from "./feishuInboundService.js";
import { FeishuSimulatorService } from "./feishuSimulatorService.js";
import { ForgetService } from "./forgetService.js";
import { InboxService } from "./inboxService.js";
import { KeyedLock } from "./keyedLock.js";
import { LedgerLinkService } from "./ledgerLinkService.js";
import { ResourceActivationService } from "./resourceActivation.js";
import { ResourceCatalog } from "./resourceCatalog.js";
import { ResourceRuntime } from "./resourceRuntime.js";
import { McpTransportService } from "./mcpTransportService.js";
import {
  LedgerReconcileService,
  type MessageLedgerReconciler,
  type SocialLedgerReconciler,
} from "./ledgerReconcileService.js";
import { LedgerNotificationRetryService } from "./ledgerNotificationRetryService.js";
import type { SocialDeviceApprovalPort } from "./socialReactService.js";
import type { CourseSubmissionDeviceApprovalPort } from "./courseSubmissionPlanService.js";
import type { MessageDeviceApprovalPort } from "./messageSendService.js";
import { NotificationService } from "./notificationService.js";
import { ObservationIngestService } from "./observationIngestService.js";
import { ObservationPollingService } from "./observationPollingService.js";
import type { ObservationReadAuthGate } from "./observationReadAuthGate.js";
import {
  ScheduledSourceRunner,
  type ScheduledSourceRunnerOptions,
} from "./scheduledSourceRunner.js";
import { ProjectionService } from "./projectionService.js";
import { ReviewService } from "./reviewService.js";
import { SearchService } from "./searchService.js";
import { TodayService } from "./todayService.js";
import { WorkbenchService } from "./workbenchService.js";
import type { PrivateSkillBoundaryService } from "./privateSkillBoundary.js";
import type { PublicProviderReadinessService } from "./publicProviderReadiness.js";
import type { MobilePublicModelAccess } from "../ports/mobilePublicModels.js";
import type { ImprovementCandidateService } from "./improvementCandidateService.js";
import type { ExtensionActivationService } from "./extensionActivationService.js";
import type { ExtensionAcceptanceService } from "./extensionAcceptanceService.js";
import type { ExtensionChangeService } from "./extensionChangeService.js";
import type { EmailVariantService } from "./emailVariantService.js";
import type { CloudDraftService } from "./cloudDraftService.js";
import type { CloudDocumentService } from "./cloudDocumentService.js";
import type { ConversationReadService } from "./conversationReadService.js";
import type { DeclarativeMappingService } from "./declarativeMappingService.js";
import type { CourseReadAdapterCandidateService } from "./courseReadAdapterCandidateService.js";
import type { WorkspacePatchService } from "./workspacePatchService.js";
import type { SchedulerService } from "./schedulerService.js";
import type { ProactiveSuggestionService } from "./proactiveSuggestionService.js";
import type { ApplicationDeps } from "./support.js";
import type { DeepLinkState } from "../contracts/feishu.js";
import type { FeishuChannelConfig } from "../contracts/feishuEvent.js";
import type { DeviceHostState } from "../contracts/device.js";
import type { EmailConnector } from "../ports/emailConnector.js";
import type { EmailAttachmentReader } from "../ports/emailReadConnector.js";
import type { ConnectorRegistry } from "./connectorRegistry.js";
import type { NotificationChannel } from "../ports/notificationChannel.js";
import type { LaneSessionFactory } from "../ports/laneRunner.js";
import type { AuthStrategy } from "../ports/authStrategy.js";
import type { PasskeyAuthenticator } from "../ports/passkey.js";
import type { ResourceRuntimePorts } from "../ports/resourceRuntime.js";
import type { McpTransportHosts } from "../ports/mcpTransport.js";
import type { ObservationPollerBinding } from "../ports/observationPoller.js";
import type { InboundFailurePort } from "../ports/inboundFailure.js";
import type { InboundFailureNotificationPolicy } from "../contracts/observation.js";
import type { WebAuthnVerifier } from "../ports/webauthnVerifier.js";
import { PAIRED_DEVICE_ORIGIN, PAIRED_DEVICE_RP_ID } from "../contracts/device.js";
import { MobileHttpBoundary } from "./mobileHttpBoundary.js";
import type { CourseUploadDeviceService } from "./courseUploadDeviceService.js";
import { MobileHttpHandler, type MobileHttpHandlerOptions, type MobileLedgerAccess } from "./mobileHttpHandler.js";
import {
  MobileAgentRequestService,
  type MobileAgentRequestServiceOptions,
} from "./mobileAgentRequestService.js";
import type { MobileAgentRequestAccess } from "../ports/mobileAgentRequest.js";
import { WebAuthnLoginService } from "./webAuthnLoginService.js";
import type { SafeRunEventSink } from "../contracts/lane.js";

export interface PersonalAgentServices {
  readonly inbox: InboxService;
  readonly commitments: CommitmentService;
  readonly facts: FactService;
  readonly forget: ForgetService;
  readonly review: ReviewService;
  readonly today: TodayService;
  readonly search: SearchService;
}

export interface AgentRuntimeServices {
  readonly conversation: ConversationService;
  readonly projections: ProjectionService;
}

export function createServices(deps: ApplicationDeps): PersonalAgentServices {
  const forget = new ForgetService(deps);
  return {
    inbox: new InboxService(deps),
    commitments: new CommitmentService(deps),
    facts: new FactService(deps, forget),
    forget,
    review: new ReviewService(deps),
    today: new TodayService(deps),
    search: new SearchService(deps),
  };
}

export interface ActionCenterServices {
  readonly accounts: AccountService;
  readonly drafts: EmailDraftService;
  readonly actions: ActionService;
  readonly notifications: NotificationService;
}

export interface ActionCenterOptions {
  readonly deps: ApplicationDeps;
  readonly connector: EmailConnector;
  /** 用户明确要求回复/转发原附件时的单附件只读端口。 */
  readonly sourceAttachmentReader?: EmailAttachmentReader | undefined;
  /** 宿主显式登记的能力声明；发信前必须声明 email.send。 */
  readonly registry: ConnectorRegistry;
  readonly channel: NotificationChannel;
  readonly approvalTtlMs?: number | undefined;
  readonly reconcileDelayMs?: number | undefined;
  readonly connectorTimeoutMs?: number | undefined;
  readonly dispatchScope?: EmailDispatchScope | undefined;
  readonly notificationMaxAttempts?: number | undefined;
  readonly notificationRetryDelayMs?: number | undefined;
  /** 可选：host 级账户锁；同一实例应传给同账户的全部派发 handler。 */
  readonly lock?: KeyedLock | undefined;
}

export function createActionCenter(
  options: ActionCenterOptions,
): ActionCenterServices {
  const notifications = new NotificationService({
    deps: options.deps,
    channel: options.channel,
    ...(options.notificationMaxAttempts === undefined
      ? {}
      : { maxAttempts: options.notificationMaxAttempts }),
    ...(options.notificationRetryDelayMs === undefined
      ? {}
      : { retryDelayMs: options.notificationRetryDelayMs }),
    ...(options.connectorTimeoutMs === undefined
      ? {}
      : { deliverTimeoutMs: options.connectorTimeoutMs }),
  });
  const accounts = new AccountService(
    options.deps,
    options.connector.connector_id,
  );
  const drafts = new EmailDraftService(
    options.deps,
    options.connector.connector_id,
    options.sourceAttachmentReader,
  );
  // NEXT-02：邮件派发在既有预检之后复用统一目标前置检查与最终预览。
  // 复核器只读，不产生写入或外部调用。
  const dispatchReadiness = createLedgerDispatchReadiness(
    options.deps,
    "email_action",
  );
  const actions = new ActionService({
    deps: options.deps,
    connector: options.connector,
    registry: options.registry,
    notifications,
    lock: options.lock ?? new KeyedLock(),
    dispatchReadiness,
    dispatchScope: options.dispatchScope,
    ...(options.approvalTtlMs === undefined
      ? {}
      : { approvalTtlMs: options.approvalTtlMs }),
    ...(options.reconcileDelayMs === undefined
      ? {}
      : { reconcileDelayMs: options.reconcileDelayMs }),
    ...(options.connectorTimeoutMs === undefined
      ? {}
      : { connectorTimeoutMs: options.connectorTimeoutMs }),
  });
  return { accounts, drafts, actions, notifications };
}

export function createRuntimeServices(
  deps: ApplicationDeps,
  sessions: LaneSessionFactory,
  safeEvents?: SafeRunEventSink,
): AgentRuntimeServices {
  return {
    conversation: new ConversationService({
      deps,
      sessions,
      ...(safeEvents === undefined ? {} : { safeEvents }),
    }),
    projections: new ProjectionService({ deps, sessions }),
  };
}

/** 手机单条纯文本请求的首批组合根；私密 lane 由调用方显式注入。 */
export function createMobileAgentRequestService(
  options: MobileAgentRequestServiceOptions,
): MobileAgentRequestService {
  return new MobileAgentRequestService(options);
}

export interface WorkbenchServices {
  readonly workbench: WorkbenchService;
  readonly feishu: FeishuSimulatorService;
  readonly deviceApprovals: DeviceApprovalService;
  /** 手机台账窄接口：只读投影/深链与查询式核对；不授予批准或派发。 */
  readonly mobileLedger: MobileLedgerAccess;
  /** NEXT-09：当前进程内的 public MCP 传输生命周期；不持久化。 */
  readonly mcpTransports: McpTransportService;
  /** 宿主内部用于按当前公开工具面装配 Pi；不通过手机暴露。 */
  readonly resourceActivations: ResourceActivationService;
}

export interface WorkbenchOptions {
  readonly deps: ApplicationDeps;
  readonly services: PersonalAgentServices;
  readonly actionCenter: ActionCenterServices;
  readonly scheduler: SchedulerService;
  /**
   * 可选：只有组合根同时装配了 social 中心时才开放 social 核对路由与
   * 设备批准/派发接缝；缺省时不假装支持。
   */
  readonly social?: (SocialLedgerReconciler & SocialDeviceApprovalPort) | undefined;
  /**
   * 可选：只有组合根同时装配了消息中心时才开放消息核对路由与设备批准/
   * 派发接缝；缺省时核对明确返回 `message_reconciler_unavailable`，手机端
   * 也不显示消息批准入口。
   */
  readonly message?:
    | (MessageLedgerReconciler & MessageDeviceApprovalPort)
    | undefined;
  /**
   * 可选：只有组合根同时装配了课程提交计划与派发服务时才开放课程提交的
   * 设备批准/派发接缝；缺省时不假装支持。
   */
  readonly courseSubmission?: CourseSubmissionDeviceApprovalPort | undefined;
  readonly unlockCode: string;
  readonly passkeyAuthenticator: PasskeyAuthenticator;
  readonly webauthnVerifier?: WebAuthnVerifier | undefined;
  readonly webauthnOrigin?: string | undefined;
  readonly webauthnRpId?: string | undefined;
  readonly webauthnRegistrationTtlMs?: number | undefined;
  readonly sessionTtlMs?: number | undefined;
  readonly activityLimit?: number | undefined;
  readonly workbenchReachability?: (() => DeepLinkState) | undefined;
  readonly approvalChallengeTtlMs?: number | undefined;
  readonly hostReachability?: (() => DeviceHostState) | undefined;
  /** 可选：离线 MCP/Skill 候选目录；缺省为空目录，不自动发现。 */
  readonly resources?: ResourceCatalog | undefined;
  /** 可选：由宿主显式注入的只读 MCP / 合成 Skill 端口；缺省不装配。 */
  readonly resourcePorts?: ResourceRuntimePorts | undefined;
  /**
   * 可选：宿主显式注入的 MCP 传输主机；缺省表示没有传输实现，
   * 启动会失败关闭（`connector_unavailable`）。
   */
  readonly mcpTransports?: McpTransportHosts | undefined;
  /**
   * 可选：MCP 传输启停等待期限（毫秒）；缺省 10 秒。
   * 只影响本进程内的启停与收尾等待，不改变目录声明的调用超时。
   */
  readonly mcpTransportTimeoutMs?: number | undefined;
  /**
   * 可选：宿主装配的 private Skill 快照边界（NEXT-10）。
   * 缺省时不显示快照，校验请求失败关闭。
   */
  readonly privateSkills?: PrivateSkillBoundaryService | undefined;
  /**
   * 可选：宿主显式登记的 public provider 声明（NEXT-12）。
   * 缺省时不显示 profile。
   */
  readonly publicProviders?: PublicProviderReadinessService | undefined;
  /**
   * 可选：宿主装配的合成改进候选服务（LATER-01）。
   * 缺省时不开放候选审查页。
   */
  readonly improvementCandidates?: ImprovementCandidateService | undefined;
  /**
   * 可选：宿主装配的 A 级扩展槽位激活台账（LATER-03）。
   * 缺省时不开放槽位视图；激活与结算均失败关闭。
   */
  readonly extensionActivations?: ExtensionActivationService | undefined;
  /**
   * 可选：宿主装配的 B 级扩展验收台账（LATER-04）。
   * 缺省时不开放验收视图；记录入口失败关闭。
   */
  readonly extensionAcceptances?: ExtensionAcceptanceService | undefined;
  /**
   * 可选：宿主登记的 C 级人工变更（LATER-04）。
   * 缺省时不开放变更视图；批准只表示转人工部署。
   */
  readonly extensionChanges?: ExtensionChangeService | undefined;
  /**
   * 可选：宿主装配的邮件变体登记台账（LATER-05）。
   * 缺省时不开放变体视图；创建、批准与派发始终不在此入口。
   */
  readonly emailVariants?: EmailVariantService | undefined;
  /**
   * 可选：宿主装配的云草稿映射台账（LATER-05）。
   * 缺省时不开放映射视图；远端写始终不在此入口。
   */
  readonly cloudDrafts?: CloudDraftService | undefined;
  /**
   * 可选：宿主装配的 A 级声明式映射解释器（S1 首轮任务）。
   * 缺省时不开放映射视图。
   */
  readonly declarativeMappings?: DeclarativeMappingService | undefined;
  /**
   * 可选：宿主登记的课程适配器候选（S1 首轮任务）。
   * 缺省时不开放候选视图。
   */
  readonly courseReadCandidates?: CourseReadAdapterCandidateService | undefined;
  /**
   * 可选：宿主装配的工作区补丁日志（S1）。
   * 缺省时不开放日志视图。
   */
  readonly workspacePatches?: WorkspacePatchService | undefined;
  /**
   * 可选：宿主装配的入站失败台账（NEXT-07）。
   * 缺省时不开放失败页与手动恢复。
   */
  readonly inboundFailures?: InboundFailurePort | undefined;
}

export function createWorkbenchServices(
  options: WorkbenchOptions,
): WorkbenchServices {
  const resourceCatalog = options.resources ?? new ResourceCatalog([]);
  const resourceActivations = new ResourceActivationService(
    options.deps,
    resourceCatalog,
  );
  const mcpTransports = new McpTransportService(
    options.deps,
    resourceCatalog,
    options.mcpTransports ?? {},
    resourceActivations,
    {
      lane: "public",
      ...(options.mcpTransportTimeoutMs === undefined
        ? {}
        : { timeoutMs: options.mcpTransportTimeoutMs }),
    },
  );
  const ledgerMaintenance = new ActionMaintenanceService(options.deps, options.courseSubmission?.reconcile !== undefined);
  const ledgerLink = new LedgerLinkService(options.deps);
  const approvalContext = new ApprovalContextService(options.deps);
  const targetPrecheck = new TargetPrecheckService(
    options.deps,
    approvalContext,
  );
  const finalPreview = new FinalPreviewService(options.deps, approvalContext);
  const ledgerReconcile = new LedgerReconcileService(
    options.deps,
    options.actionCenter.actions,
    options.social,
    options.message,
    options.courseSubmission,
  );
  const ledgerNotificationRetry = new LedgerNotificationRetryService(
    options.deps,
    options.actionCenter.notifications,
  );
  const workbench = new WorkbenchService({
    deps: options.deps,
    today: options.services.today,
    review: options.services.review,
    commitments: options.services.commitments,
    facts: options.services.facts,
    forget: options.services.forget,
    actions: options.actionCenter.actions,
    ledgerMaintenance,
    ledgerReconcile,
    ledgerLink,
    approvalContext,
    targetPrecheck,
    finalPreview,
    resourceCatalog,
    resourceActivations,
    resourceRuntime: new ResourceRuntime(
      options.deps,
      resourceCatalog,
      options.resourcePorts ?? {},
      resourceActivations,
    ),
    devices: new DeviceService(options.deps, options.passkeyAuthenticator, {
      ...(options.webauthnVerifier === undefined
        ? {}
        : { webauthnVerifier: options.webauthnVerifier }),
      ...(options.webauthnOrigin === undefined
        ? {}
        : { webauthnOrigin: options.webauthnOrigin }),
      ...(options.webauthnRpId === undefined
        ? {}
        : { webauthnRpId: options.webauthnRpId }),
      webauthnRegistrationTtlMs: options.webauthnRegistrationTtlMs,
    }),
    automations: new AutomationService(options.deps),
    scheduler: options.scheduler,
    ...(options.inboundFailures === undefined
      ? {}
      : { inboundFailures: options.inboundFailures }),
    ...(options.privateSkills === undefined
      ? {}
      : { privateSkills: options.privateSkills }),
    ...(options.publicProviders === undefined
      ? {}
      : { publicProviders: options.publicProviders }),
    ...(options.improvementCandidates === undefined
      ? {}
      : { improvementCandidates: options.improvementCandidates }),
    ...(options.extensionActivations === undefined
      ? {}
      : { extensionActivations: options.extensionActivations }),
    ...(options.extensionAcceptances === undefined
      ? {}
      : { extensionAcceptances: options.extensionAcceptances }),
    ...(options.extensionChanges === undefined
      ? {}
      : { extensionChanges: options.extensionChanges }),
    ...(options.emailVariants === undefined
      ? {}
      : { emailVariants: options.emailVariants }),
    ...(options.cloudDrafts === undefined
      ? {}
      : { cloudDrafts: options.cloudDrafts }),
    ...(options.declarativeMappings === undefined
      ? {}
      : { declarativeMappings: options.declarativeMappings }),
    ...(options.courseReadCandidates === undefined
      ? {}
      : { courseReadCandidates: options.courseReadCandidates }),
    ...(options.workspacePatches === undefined
      ? {}
      : { workspacePatches: options.workspacePatches }),
    unlockCode: options.unlockCode,
    ...(options.sessionTtlMs === undefined
      ? {}
      : { sessionTtlMs: options.sessionTtlMs }),
    ...(options.activityLimit === undefined
      ? {}
      : { activityLimit: options.activityLimit }),
  });
  return {
    workbench,
    feishu: new FeishuSimulatorService({
      deps: options.deps,
      ...(options.workbenchReachability === undefined
        ? {}
        : { workbenchReachability: options.workbenchReachability }),
    }),
    deviceApprovals: new DeviceApprovalService({
      deps: options.deps,
      actions: options.actionCenter.actions,
      authenticator: options.passkeyAuthenticator,
      ...(options.webauthnVerifier === undefined
        ? {}
        : { webauthnVerifier: options.webauthnVerifier }),
      ...(options.webauthnOrigin === undefined
        ? {}
        : { webauthnOrigin: options.webauthnOrigin }),
      ...(options.webauthnRpId === undefined
        ? {}
        : { webauthnRpId: options.webauthnRpId }),
      ...(options.approvalChallengeTtlMs === undefined
        ? {}
        : { approvalChallengeTtlMs: options.approvalChallengeTtlMs }),
      ...(options.social === undefined ? {} : { social: options.social }),
      ...(options.message === undefined ? {} : { message: options.message }),
      ...(options.courseSubmission === undefined
        ? {}
        : { courseSubmission: options.courseSubmission }),
      ...(options.hostReachability === undefined
        ? {}
        : { hostReachability: options.hostReachability }),
    }),
    mobileLedger: {
      view: (actor) => ledgerMaintenance.getView(actor),
      resolve: (actor, input) => ledgerLink.resolve(actor, input),
      reconcile: (actor, input) => ledgerReconcile.reconcile(actor, input),
      retryNotification: (actor, input) =>
        ledgerNotificationRetry.retry(actor, input),
      preview: (actor, input) => finalPreview.resolve(actor, input),
    },
    mcpTransports,
    resourceActivations,
  };
}

export interface MobileServices {
  readonly http: MobileHttpBoundary;
  readonly login: WebAuthnLoginService;
  /** NEXT-06 切片 3：手机回顾窗口以注入时钟为准，测试不能依赖墙钟。 */
  readonly clock: ApplicationDeps["clock"];
}

export interface MobileServicesOptions {
  readonly deps: ApplicationDeps;
  readonly verifier: WebAuthnVerifier;
  readonly origin?: string | undefined;
  readonly rpId?: string | undefined;
  readonly sessionTtlMs?: number | undefined;
  readonly maxSessions?: number | undefined;
}

/**
 * 手机 HTTP 组合根：只创建认证核心和登录服务，不监听端口。
 * 真实 listener/TLS/证书由部署批次单独提供并授权。
 */
export function createMobileServices(
  options: MobileServicesOptions,
): MobileServices {
  const origin = options.origin ?? PAIRED_DEVICE_ORIGIN;
  const rpId = options.rpId ?? PAIRED_DEVICE_RP_ID;
  const http = new MobileHttpBoundary({
    policy: {
      origin,
      rp_id: rpId,
      ...(options.sessionTtlMs === undefined
        ? {}
        : { session_ttl_ms: options.sessionTtlMs }),
      ...(options.maxSessions === undefined
        ? {}
        : { max_sessions: options.maxSessions }),
    },
    clock: options.deps.clock,
  });
  return {
    http,
    clock: options.deps.clock,
    login: new WebAuthnLoginService({
      deps: options.deps,
      verifier: options.verifier,
      sessions: http,
      origin,
      rpId,
    }),
  };
}

export function createMobileHttpHandler(options: {
  readonly services: MobileServices;
  readonly tailscale?: MobileHttpHandlerOptions["tailscale"];
  readonly deviceApprovals: DeviceApprovalService;
  readonly emailPreviewOnly?: boolean | undefined;
  /** NEXT-01 切片 5：草稿读取与文本修订；缺省时组合根不能伪造入口。 */
  readonly drafts: EmailDraftService;
  /** 日常事务整理：来源读取、候选整理与已配对设备确认。 */
  readonly inbox?: InboxService | undefined;
  readonly emailAttachments?: MobileHttpHandlerOptions["emailAttachments"];
  readonly commitments?: CommitmentService | undefined;
  /** 已配对手机读取并确认或忽略事实候选；缺省时不开放入口。 */
  readonly facts?: FactService | undefined;
  readonly courseUpload?: CourseUploadDeviceService | undefined;
  readonly ledger: MobileLedgerAccess;
  /** NEXT-06 切片 3：手机回顾只复用确定性读取，不新增写入口。 */
  readonly review: ReviewService;
  /** 统一的「问 Pi」入口。 */
  readonly agentRequests?: MobileAgentRequestAccess | undefined;
  readonly observeAgentStream?: MobileHttpHandlerOptions["observeAgentStream"];
  /** Read-only diagnostics for the separate public model runtime. */
  readonly publicModels?: MobilePublicModelAccess | undefined;
  readonly pdfPreview?: MobileHttpHandlerOptions["pdfPreview"];
  readonly privatePcFiles?: MobileHttpHandlerOptions["privatePcFiles"];
  readonly openLocalPcFile?: MobileHttpHandlerOptions["openLocalPcFile"];
  readonly privateWorkbookPreview?: MobileHttpHandlerOptions["privateWorkbookPreview"];
  readonly privateArchive?: MobileHttpHandlerOptions["privateArchive"];
  readonly transcribeVoice?: MobileHttpHandlerOptions["transcribeVoice"];
  readonly renderReplySpeech?: MobileHttpHandlerOptions["renderReplySpeech"];
  /** Pi 调研具体事项后产生的待批准提案。 */
  readonly proactiveSuggestions?: ProactiveSuggestionService | undefined;
  /** LATER-01：已配对手机的合成改进候选只读查看。 */
  readonly improvementCandidates?: ImprovementCandidateService | undefined;
  readonly improvementReview?: MobileHttpHandlerOptions["improvementReview"];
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
  readonly cloudDraftCreate?: MobileHttpHandlerOptions["cloudDraftCreate"];
  /** 单篇云文档预览与显式加入收集箱；由宿主显式注入 provider。 */
  readonly cloudDocuments?: CloudDocumentService | undefined;
  /** 指定会话与时间窗的只读预览；由宿主显式注入 provider。 */
  readonly conversations?: ConversationReadService | undefined;
  /** 已配对设备查看宿主装配状态；不含端点、账户或凭据。 */
  readonly capabilities?: MobileHttpHandlerOptions["capabilities"];
  readonly jsonReadDeadlineMs?: number | undefined;
}): MobileHttpHandler {
  return new MobileHttpHandler({
    http: options.services.http,
    cloudDraftCreate: options.cloudDraftCreate,
    emailAttachments: options.emailAttachments,
    login: options.services.login,
    tailscale: options.tailscale,
    clock: options.services.clock,
    deviceApprovals: options.deviceApprovals,
    emailPreviewOnly: options.emailPreviewOnly,
    courseUpload: options.courseUpload,
    drafts: options.drafts,
    ...(options.inbox === undefined ? {} : { inbox: options.inbox }),
    ...(options.commitments === undefined
      ? {}
      : { commitments: options.commitments }),
    ...(options.facts === undefined ? {} : { facts: options.facts }),
    ledger: options.ledger,
    review: options.review,
    ...(options.agentRequests === undefined
      ? {}
      : { agentRequests: options.agentRequests }),
    observeAgentStream: options.observeAgentStream,
    ...(options.publicModels === undefined
      ? {}
      : { publicModels: options.publicModels }),
    pdfPreview: options.pdfPreview,
    privatePcFiles: options.privatePcFiles,
    openLocalPcFile: options.openLocalPcFile,
    privateWorkbookPreview: options.privateWorkbookPreview,
    privateArchive: options.privateArchive,
    transcribeVoice: options.transcribeVoice,
    renderReplySpeech: options.renderReplySpeech,
    improvementReview: options.improvementReview,
    ...(options.proactiveSuggestions === undefined
      ? {}
      : { proactiveSuggestions: options.proactiveSuggestions }),
    ...(options.improvementCandidates === undefined
      ? {}
      : { improvementCandidates: options.improvementCandidates }),
    ...(options.extensionActivations === undefined
      ? {}
      : { extensionActivations: options.extensionActivations }),
    ...(options.extensionAcceptances === undefined
      ? {}
      : { extensionAcceptances: options.extensionAcceptances }),
    ...(options.extensionChanges === undefined
      ? {}
      : { extensionChanges: options.extensionChanges }),
    ...(options.emailVariants === undefined
      ? {}
      : { emailVariants: options.emailVariants }),
    ...(options.cloudDrafts === undefined
      ? {}
      : { cloudDrafts: options.cloudDrafts }),
    ...(options.cloudDocuments === undefined
      ? {}
      : { cloudDocuments: options.cloudDocuments }),
    ...(options.conversations === undefined
      ? {}
      : { conversations: options.conversations }),
    ...(options.capabilities === undefined
      ? {}
      : { capabilities: options.capabilities }),
    ...(options.jsonReadDeadlineMs === undefined
      ? {}
      : { jsonReadDeadlineMs: options.jsonReadDeadlineMs }),
  });
}

/** 真实飞书回调的离线受理；listener 与部署仍由后续批次提供。 */
export function createFeishuInboundService(
  deps: ApplicationDeps,
  config: FeishuChannelConfig,
): FeishuInboundService {
  return new FeishuInboundService({ deps, config });
}

/**
 * M1-c-2 飞书回调 HTTP 边缘：签名、时间窗、重放与快速 ack 的离线核心。
 * 只处理已到达进程的 Request；不创建监听、不读证书、不访问网络。
 */
export function createFeishuHttpEdge(
  options: FeishuHttpEdgeOptions,
): FeishuHttpEdge {
  return new FeishuHttpEdge(options);
}

/**
 * E1-e-1 入站观察受理：来源绑定由宿主显式登记。
 * 不创建轮询、监听或网络适配器；只复用 Inbox 与 SQLite 事务。
 */
export function createObservationIngestService(
  deps: ApplicationDeps,
  registry: ConnectorRegistry,
  bindings: readonly unknown[],
): ObservationIngestService {
  return new ObservationIngestService({ deps, registry, bindings });
}

/**
 * E1-e-2 有界轮询受理：轮询器由宿主按来源绑定显式注入。
 * 不启动定时器、不发现来源、不重试；一次调用只轮询一个来源一次。
 */
export function createObservationPollingService(
  deps: ApplicationDeps,
  ingest: ObservationIngestService,
  pollers: readonly ObservationPollerBinding[],
  options: {
    readonly readAuth?: ObservationReadAuthGate | undefined;
    readonly maxItemsPerPoll?: number | undefined;
    readonly timeoutMs?: number | undefined;
    /** NEXT-07：可重试错误达到该次数后转死信。 */
    readonly deadLetterAfterAttempts?: number | undefined;
    /** NEXT-07 切片 5：死信提醒的静默时段与每日预算。 */
    readonly notificationPolicy?: InboundFailureNotificationPolicy | undefined;
  } = {},
): ObservationPollingService {
  return new ObservationPollingService({
    deps,
    ingest,
    pollers,
    ...options,
  });
}

/**
 * E1-g-2 来源轮询调度：宿主显式登记来源与间隔，一次调用只跑一轮。
 * 不创建 timer、不发现来源、不调用模型。
 */
export function createScheduledSourceRunner(
  options: ScheduledSourceRunnerOptions,
): ScheduledSourceRunner {
  return new ScheduledSourceRunner(options);
}

/**
 * 账户认证会话只持有进程内短期令牌；策略由宿主显式注入。
 * 不创建端口监听、不读取凭据保险库，也不触发任何外部调用。
 */
export function createAccountAuthService(
  deps: ApplicationDeps,
  strategies: readonly AuthStrategy[],
  maxSessions?: number | undefined,
): AccountAuthService {
  return new AccountAuthService({
    deps,
    strategies,
    ...(maxSessions === undefined ? {} : { maxSessions }),
  });
}

/**
 * NEXT-08 切片 1：按服务的认证适配清单只读核对。
 *
 * 清单与策略都由宿主显式注入；构造期拒绝不自洽的清单，查询期只比较
 * 声明，不调用策略方法、不读取凭据、不打开网络，也不写数据库。
 */
export function createAuthAdapterReadinessService(
  deps: ApplicationDeps,
  registry: ConnectorRegistry,
  strategies: readonly AuthStrategy[],
  profiles: readonly unknown[],
): AuthAdapterReadinessService {
  return new AuthAdapterReadinessService({
    deps,
    registry,
    strategies,
    profiles,
  });
}

/**
 * NEXT-08 切片 2：写派发认证会话门。
 *
 * 会话来源由宿主显式注入；门只读账户、连接器声明与会话投影，不持有
 * 令牌、不调用策略、不写库。缺省组合不注入，既有派发行为不变。
 */
export function createDispatchAuthGate(
  options: DispatchAuthGateOptions,
): DispatchAuthGate {
  return buildDispatchAuthGate(options);
}
