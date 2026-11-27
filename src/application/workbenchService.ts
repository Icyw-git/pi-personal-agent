/**
 * R4-a 本机私密工作台。
 *
 * 会话默认锁定，只能由合成本机解锁码打开，绑定单一 actor 并短期过期。
 * 锁定、过期或 actor 不匹配时，所有私密读取都返回稳定错误，不返回任何快照字段。
 * 批准、纠正与派发都委托既有用例服务，工作台本身不重写行动语义。
 */

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type {
  CommitmentState,
  LocalWorkbenchActor,
} from "../contracts/common.js";
import { AppError } from "../contracts/errors.js";
import type {
  ActionApproval,
  ActionDispatchOutcome,
  ActionPlan,
  PrivateActionMaintenanceView,
} from "../contracts/action.js";
import type {
  ActivityRecord,
  AutomationPolicy,
  Commitment,
  DeviceRegistration,
  InboxItem,
  PersonalFact,
  Suggestion,
} from "../contracts/entities.js";
import { makeFactId, makeInboxItemId } from "../contracts/ids.js";
import {
  parseInput,
  workbenchActionInputSchema,
  workbenchDeepLinkInputSchema,
  workbenchFactActionInputSchema,
  workbenchInboxDetailInputSchema,
  workbenchSuggestionActionInputSchema,
  workbenchUnlockInputSchema,
} from "../contracts/schemas.js";
import type {
  PrivateWorkbenchSnapshot,
  WorkbenchActionDetail,
  WorkbenchActionSummary,
  WorkbenchActivitySummary,
  WorkbenchAutomationSummary,
  WorkbenchCommitmentSummary,
  WorkbenchContextSummary,
  WorkbenchDeviceSummary,
  WorkbenchFactActionResult,
  WorkbenchFactSource,
  WorkbenchInboxDetail,
  WorkbenchInboxSummary,
  WorkbenchPageResponse,
  WorkbenchSessionState,
  WorkbenchSessionStatus,
  WorkbenchSuggestionActionResult,
  WorkbenchSuggestionSummary,
} from "../contracts/workbench.js";
import type {
  CrossLedgerMaintenanceView,
  LedgerLinkResult,
  LedgerReconcileResult,
} from "../contracts/maintenance.js";
import type { ApprovalContext } from "../contracts/approvalContext.js";
import type { TargetPrecheck } from "../contracts/targetPrecheck.js";
import type { FinalPreview } from "../contracts/finalPreview.js";
import type {
  InboundFailureProjection,
  InboundFailureBulkRecoveryResult,
  InboundFailureRecoveryResult,
} from "../contracts/observation.js";
import type { InboundFailurePort } from "../ports/inboundFailure.js";
import {
  resourceVersionDiffInputSchema,
  type CatalogResourceSummary,
  type PublicMcpToolResult,
  type ResourceActivationRecord,
  type ResourceActivationView,
  type ResourceDiagnostics,
  type ResourceRuntimeSummary,
  type ResourceVersionDiff,
  type SkillLoadResult,
} from "../contracts/resources.js";
import type {
  PrivateSkillBoundaryView,
  PrivateSkillVerifyResult,
} from "../contracts/privateSkill.js";
import type { PublicProviderReadinessView } from "../contracts/providerProfile.js";
import type { PrivateSkillBoundaryService } from "./privateSkillBoundary.js";
import type { PublicProviderReadinessService } from "./publicProviderReadiness.js";
import type { ImprovementCandidateService } from "./improvementCandidateService.js";
import type { ExtensionActivationService } from "./extensionActivationService.js";
import type { ExtensionAcceptanceService } from "./extensionAcceptanceService.js";
import type { ExtensionChangeService } from "./extensionChangeService.js";
import type { EmailVariantService } from "./emailVariantService.js";
import type { CloudDraftService } from "./cloudDraftService.js";
import type { DeclarativeMappingService } from "./declarativeMappingService.js";
import type { CourseReadAdapterCandidateService } from "./courseReadAdapterCandidateService.js";
import type { WorkspacePatchService } from "./workspacePatchService.js";
import type { ExtensionAcceptanceListView } from "../contracts/extensionAcceptance.js";
import type {
  ExtensionChangeDetail,
  ExtensionChangeListView,
} from "../contracts/extensionChange.js";
import type { ImprovementRetentionView } from "../contracts/improvement.js";
import type { EmailVariantListView } from "../contracts/emailVariant.js";
import type { CloudDraftListView } from "../contracts/cloudDraft.js";
import type { DeclarativeMappingListView } from "../contracts/declarativeMapping.js";
import type { CourseReadCandidateListView } from "../contracts/courseReadAdapterCandidate.js";
import type {
  WorkspacePatchBatchView,
  WorkspacePatchListView,
} from "../contracts/workspacePatch.js";
import type {
  ExtensionActivationListView,
  ExtensionPinnedTaskListView,
  ExtensionRecoveryView,
  ExtensionRetentionView,
} from "../contracts/extensionActivation.js";
import type { ResourceCatalog } from "./resourceCatalog.js";
import type { ResourceActivationService } from "./resourceActivation.js";
import type { ResourceRuntime } from "./resourceRuntime.js";
import type {
  DevicePairingCompletion,
  DevicePairingTicket,
  WebAuthnRegistrationCompletion,
  WebAuthnRegistrationTicket,
} from "../contracts/device.js";
import type { DomainTransaction } from "../ports/domainStore.js";
import { actionNeedsAttention, notificationStateOf } from "./notificationService.js";
import {
  firstLine,
  readObjectText,
  requireActor,
  runCommand,
  runCommandAsync,
  type ApplicationDeps,
} from "./support.js";
import type { ActionService } from "./actionService.js";
import type { ActionMaintenanceService } from "./actionMaintenanceService.js";
import type { LedgerReconcileService } from "./ledgerReconcileService.js";
import type { LedgerLinkService } from "./ledgerLinkService.js";
import type { ApprovalContextService } from "./approvalContextService.js";
import type { TargetPrecheckService } from "./targetPrecheckService.js";
import type { FinalPreviewService } from "./finalPreviewService.js";
import type {
  SchedulerService,
  SuggestionAcceptance,
} from "./schedulerService.js";
import type { AutomationService } from "./automationService.js";
import type { CommitmentService } from "./commitmentService.js";
import type { DeviceService } from "./deviceService.js";
import type { FactService } from "./factService.js";
import { factStateAt } from "../domain/fact.js";
import type { ForgetService } from "./forgetService.js";
import type { TodayService } from "./todayService.js";
import type { ReviewService } from "./reviewService.js";
import type { LocalReviewView } from "../contracts/review.js";
import {
  renderActionPage,
  renderInboundFailuresPage,
  renderLedgerLinkPage,
  renderLockedPage,
  renderResourceComparisonPage,
  renderResourceDiagnosticsPage,
  renderResourceActivationPage,
  renderPrivateSkillBoundaryPage,
  renderPublicProviderReadinessPage,
  renderExtensionActivationPage,
  renderExtensionRecoveryPage,
  renderExtensionTaskPage,
  renderExtensionRetentionPage,
  renderExtensionAcceptancePage,
  renderExtensionChangeListPage,
  renderExtensionChangePage,
  renderImprovementCandidatePage,
  renderImprovementRetentionPage,
  renderEmailVariantPage,
  renderCloudDraftPage,
  renderDeclarativeMappingPage,
  renderCourseReadCandidatePage,
  renderWorkspacePatchPage,
  renderWorkspacePatchDetailPage,
  renderResourcesPage,
  renderReviewPage,
  renderSnapshotPage,
} from "./workbenchPage.js";

const DEFAULT_SESSION_TTL_MS = 5 * 60 * 1000;
const DEFAULT_ACTIVITY_LIMIT = 50;
const SUGGESTION_LIMIT = 50;
const PREVIEW_CHARS = 80;
const UNAVAILABLE = "（内容已不可用）";

const OVERDUE_STATES: ReadonlySet<CommitmentState> = new Set<CommitmentState>([
  "candidate",
  "confirmed",
  "active",
  "waiting",
]);

/**
 * 未装配 private Skill 边界时的固定视图。
 *
 * 不伪造快照，也不因为“没有配置”暗示可以加载；loader 仍为 `empty`。
 */
const EMPTY_PRIVATE_SKILL_BOUNDARY: PrivateSkillBoundaryView = Object.freeze({
  configured: false,
  loader: "empty" as const,
  secret_import: "none" as const,
  desktop_discovery: "none" as const,
  catalog_bound: false,
  snapshot_count: 0,
  snapshots: Object.freeze([]),
});

/** 未装配 C 级变更台账时的固定视图；不伪造变更。 */
const EMPTY_EXTENSION_CHANGE_LIST: ExtensionChangeListView = Object.freeze({
  changes: Object.freeze([]),
  total: 0,
  approved_for_manual_deploy: 0,
  rejected: 0,
  needs_more_info: 0,
  pending: 0,
  approval_surface: "local_only" as const,
  real_execution: "not_run" as const,
  synthetic: true as const,
});

/** 未装配扩展验收台账时的固定视图；不伪造验收结论。 */
const EMPTY_EXTENSION_ACCEPTANCE_LIST: ExtensionAcceptanceListView =
  Object.freeze({
    slots: Object.freeze([]),
    ready: 0,
    pending: 0,
    requires_host_review: 0,
    real_execution: "not_run" as const,
    synthetic: true as const,
  });

/** 未装配扩展激活台账时的固定保留视图；不伪造结论。 */
const EMPTY_EXTENSION_RETENTION: ExtensionRetentionView = Object.freeze({
  slots: Object.freeze([]),
  intents: 0,
  unsettled_intents: 0,
  tasks_in_flight: 0,
  policy: "manual_only" as const,
  auto_deleted: 0 as const,
  real_execution: "not_run" as const,
  synthetic: true as const,
});

/** 未装配扩展激活台账时的固定任务视图；不伪造任务。 */
const EMPTY_EXTENSION_TASK_LIST: ExtensionPinnedTaskListView = Object.freeze({
  tasks: Object.freeze([]),
  in_flight: 0,
  manual_review: 0,
  real_execution: "not_run" as const,
  synthetic: true as const,
});

/** 未装配扩展激活台账时的固定恢复视图；不伪造结论。 */
const EMPTY_EXTENSION_RECOVERY: ExtensionRecoveryView = Object.freeze({
  findings: Object.freeze([]),
  waiting: 0,
  manual_review: 0,
  real_execution: "not_run" as const,
  synthetic: true as const,
});

/** 未装配工作区补丁日志时的固定视图；不伪造批次。 */
const EMPTY_WORKSPACE_PATCHES: WorkspacePatchListView = Object.freeze({
  batches: Object.freeze([]),
  total: 0,
  applied: 0,
  interrupted: 0,
  real_execution: "not_run" as const,
  synthetic: true as const,
});

/** 未装配声明式映射解释器时的固定视图；不伪造计数。 */
const EMPTY_DECLARATIVE_MAPPINGS: DeclarativeMappingListView = Object.freeze({
  mappings: Object.freeze([]),
  total: 0,
  drafts: 0,
  duplicates: 0,
  rejected: 0,
  business_writes: "none" as const,
  real_execution: "not_run" as const,
  synthetic: true as const,
});

/** 未装配课程适配器候选时的固定视图；不伪造候选。 */
const EMPTY_COURSE_READ_CANDIDATES: CourseReadCandidateListView = Object.freeze({
  candidates: Object.freeze([]),
  total: 0,
  protocol_complete: 0,
  incomplete: 0,
  runtime: "not_registered" as const,
  real_execution: "not_run" as const,
  synthetic: true as const,
});

/** 未装配云草稿台账时的固定视图；不伪造映射。 */
const EMPTY_CLOUD_DRAFTS: CloudDraftListView = Object.freeze({
  drafts: Object.freeze([]),
  total: 0,
  confirmed: 0,
  unknown: 0,
  drifted: 0,
  capabilities: Object.freeze({
    create: false,
    update: false,
    delete: false,
  }),
  remote_write_supported: false as const,
  real_execution: "not_run" as const,
  synthetic: true as const,
});

/** 未装配邮件变体台账时的固定视图；不伪造变体。 */
const EMPTY_EMAIL_VARIANTS: EmailVariantListView = Object.freeze({
  variants: Object.freeze([]),
  total: 0,
  capabilities: Object.freeze({
    reply: false,
    reply_all: false,
    forward: false,
  }),
  dispatch_supported: false as const,
  real_execution: "not_run" as const,
  synthetic: true as const,
});

/** 未装配改进候选服务时的固定保留视图；不伪造候选。 */
const EMPTY_IMPROVEMENT_RETENTION: ImprovementRetentionView = Object.freeze({
  request_id: "",
  candidates: Object.freeze([]),
  total: 0,
  awaiting_review: 0,
  approved: 0,
  rejected: 0,
  not_evaluated: 0,
  failed: 0,
  policy: "manual_only" as const,
  auto_deleted: 0 as const,
  real_execution: "not_run" as const,
  synthetic: true as const,
});

/** 未装配扩展激活台账时的固定视图；不伪造槽位。 */
const EMPTY_EXTENSION_ACTIVATION_LIST: ExtensionActivationListView = Object.freeze({
  slots: Object.freeze([]),
  active: 0,
  pending: 0,
  manual_review: 0,
  pinned_tasks: 0,
  disabled: 0,
  real_execution: "not_run" as const,
  synthetic: true as const,
});

/** 未装配 public provider 声明时的固定视图；不伪造就绪 profile。 */
const EMPTY_PUBLIC_PROVIDER_READINESS: PublicProviderReadinessView = Object.freeze({
  declared: 0,
  ready: 0,
  blocked: 0,
  profiles: Object.freeze([]),
  config_read: "none" as const,
  credential_access: "none" as const,
  real_execution: "not_run" as const,
  quota_source: "none" as const,
});

export interface WorkbenchServiceOptions {
  readonly deps: ApplicationDeps;
  readonly today: TodayService;
  readonly review: ReviewService;
  readonly commitments: CommitmentService;
  readonly facts: FactService;
  readonly forget: ForgetService;
  readonly actions: ActionService;
  readonly ledgerMaintenance: ActionMaintenanceService;
  readonly ledgerReconcile: LedgerReconcileService;
  readonly ledgerLink: LedgerLinkService;
  readonly approvalContext: ApprovalContextService;
  readonly targetPrecheck: TargetPrecheckService;
  readonly finalPreview: FinalPreviewService;
  readonly resourceCatalog: ResourceCatalog;
  readonly resourceActivations: ResourceActivationService;
  readonly resourceRuntime: ResourceRuntime;
  readonly devices: DeviceService;
  readonly automations: AutomationService;
  readonly scheduler: SchedulerService;
  /**
   * 可选：宿主装配的入站失败台账（NEXT-07）。
   * 缺省时不开放失败页与手动恢复，读取投影返回 `configured=false`。
   */
  readonly inboundFailures?: InboundFailurePort | undefined;
  /**
   * 可选：宿主装配的 private Skill 快照边界（NEXT-10）。
   * 缺省时不显示快照，校验请求明确失败关闭。
   */
  readonly privateSkills?: PrivateSkillBoundaryService | undefined;
  /**
   * 可选：宿主显式登记的 public provider 声明（NEXT-12）。
   * 缺省时不显示 profile，也不伪造就绪状态。
   */
  readonly publicProviders?: PublicProviderReadinessService | undefined;
  /**
   * 可选：宿主装配的合成改进候选服务（LATER-01）。
   * 缺省时不开放候选审查页。
   */
  readonly improvementCandidates?: ImprovementCandidateService | undefined;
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
   * 缺省时不开放映射视图；不授予业务写。
   */
  readonly declarativeMappings?: DeclarativeMappingService | undefined;
  /**
   * 可选：宿主登记的课程适配器候选（S1 首轮任务）。
   * 缺省时不开放候选视图；不注册连接器。
   */
  readonly courseReadCandidates?: CourseReadAdapterCandidateService | undefined;
  /**
   * 可选：宿主装配的工作区补丁日志（S1）。
   * 缺省时不开放日志视图；不提供替换或回退执行入口。
   */
  readonly workspacePatches?: WorkspacePatchService | undefined;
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
  readonly unlockCode: string;
  readonly sessionTtlMs?: number | undefined;
  readonly activityLimit?: number | undefined;
}

interface WorkbenchSession {
  readonly state: WorkbenchSessionState;
  readonly actor_id?: string | undefined;
  readonly expires_at?: string | undefined;
  /** 表单 CSRF 令牌：只在已解锁页面的 HTML 中渲染，不进入快照或日志。 */
  readonly csrf_token?: string | undefined;
}

function matchesCsrfToken(candidate: string, expected: string): boolean {
  const left = Buffer.from(candidate, "utf8");
  const right = Buffer.from(expected, "utf8");
  return left.length === right.length && timingSafeEqual(left, right);
}

function truncatePreview(text: string): string {
  const line = firstLine(text);
  const chars = Array.from(line);
  return chars.length <= PREVIEW_CHARS
    ? line
    : `${chars.slice(0, PREVIEW_CHARS).join("")}…`;
}

function countUnknownActions(plans: readonly ActionPlan[]): number {
  let count = 0;
  for (const plan of plans) {
    if (plan.execution_state === "unknown") {
      count += 1;
    }
  }
  return count;
}

export class WorkbenchService {
  private readonly deps: ApplicationDeps;
  private readonly today: TodayService;
  private readonly review: ReviewService;
  private readonly commitments: CommitmentService;
  private readonly facts: FactService;
  private readonly forget: ForgetService;
  private readonly actions: ActionService;
  private readonly ledgerMaintenance: ActionMaintenanceService;
  private readonly ledgerReconcile: LedgerReconcileService;
  private readonly ledgerLink: LedgerLinkService;
  private readonly approvalContext: ApprovalContextService;
  private readonly targetPrecheck: TargetPrecheckService;
  private readonly finalPreview: FinalPreviewService;
  private readonly resourceCatalog: ResourceCatalog;
  private readonly resourceActivations: ResourceActivationService;
  private readonly resourceRuntime: ResourceRuntime;
  private readonly devices: DeviceService;
  private readonly automations: AutomationService;
  private readonly scheduler: SchedulerService;
  private readonly inboundFailures: InboundFailurePort | undefined;
  private readonly privateSkills: PrivateSkillBoundaryService | undefined;
  private readonly publicProviders: PublicProviderReadinessService | undefined;
  private readonly improvementCandidates: ImprovementCandidateService | undefined;
  private readonly emailVariants: EmailVariantService | undefined;
  private readonly cloudDrafts: CloudDraftService | undefined;
  private readonly declarativeMappings: DeclarativeMappingService | undefined;
  private readonly courseReadCandidates:
    | CourseReadAdapterCandidateService
    | undefined;
  private readonly workspacePatches: WorkspacePatchService | undefined;
  private readonly extensionActivations: ExtensionActivationService | undefined;
  private readonly extensionAcceptances: ExtensionAcceptanceService | undefined;
  private readonly extensionChanges: ExtensionChangeService | undefined;
  private readonly codeDigest: Buffer;
  private readonly sessionTtlMs: number;
  private readonly activityLimit: number;
  private session: WorkbenchSession = { state: "locked" };

  constructor(options: WorkbenchServiceOptions) {
    if (options.unlockCode.trim().length === 0) {
      throw new AppError("invalid_request", "工作台解锁码不能为空");
    }
    const ttl = options.sessionTtlMs ?? DEFAULT_SESSION_TTL_MS;
    if (!Number.isInteger(ttl) || ttl < 1_000) {
      throw new AppError("internal_error", "工作台会话期限无效");
    }
    const activityLimit = options.activityLimit ?? DEFAULT_ACTIVITY_LIMIT;
    if (!Number.isInteger(activityLimit) || activityLimit < 1) {
      throw new AppError("internal_error", "工作台活动条数无效");
    }
    this.deps = options.deps;
    this.today = options.today;
    this.review = options.review;
    this.commitments = options.commitments;
    this.facts = options.facts;
    this.forget = options.forget;
    this.actions = options.actions;
    this.ledgerMaintenance = options.ledgerMaintenance;
    this.ledgerReconcile = options.ledgerReconcile;
    this.ledgerLink = options.ledgerLink;
    this.approvalContext = options.approvalContext;
    this.targetPrecheck = options.targetPrecheck;
    this.finalPreview = options.finalPreview;
    this.resourceCatalog = options.resourceCatalog;
    this.resourceActivations = options.resourceActivations;
    this.resourceRuntime = options.resourceRuntime;
    this.devices = options.devices;
    this.automations = options.automations;
    this.scheduler = options.scheduler;
    this.inboundFailures = options.inboundFailures;
    this.privateSkills = options.privateSkills;
    this.publicProviders = options.publicProviders;
    this.improvementCandidates = options.improvementCandidates;
    this.emailVariants = options.emailVariants;
    this.cloudDrafts = options.cloudDrafts;
    this.declarativeMappings = options.declarativeMappings;
    this.courseReadCandidates = options.courseReadCandidates;
    this.workspacePatches = options.workspacePatches;
    this.extensionActivations = options.extensionActivations;
    this.extensionAcceptances = options.extensionAcceptances;
    this.extensionChanges = options.extensionChanges;
    this.codeDigest = createHash("sha256")
      .update(options.unlockCode, "utf8")
      .digest();
    this.sessionTtlMs = ttl;
    this.activityLimit = Math.min(activityLimit, 200);
  }

  getSessionStatus(): WorkbenchSessionStatus {
    const now = this.deps.clock.now();
    this.refreshSession(now);
    return {
      state: this.session.state,
      unlock_method: "synthetic_local",
      ...(this.session.expires_at === undefined
        ? {}
        : { expires_at: this.session.expires_at }),
    };
  }

  openSession(actor: unknown, input: unknown): WorkbenchSessionStatus {
    const verified = requireActor(actor);
    const parsed = parseInput(workbenchUnlockInputSchema, input);
    return runCommand(this.deps, "openWorkbenchSession", () => {
      if (!this.verifyCode(parsed.code)) {
        this.deps.logger.warn("workbench.denied");
        throw new AppError("unauthenticated");
      }
      const now = this.deps.clock.now();
      this.session = {
        state: "unlocked",
        actor_id: verified.actor_id,
        expires_at: new Date(Date.parse(now) + this.sessionTtlMs).toISOString(),
        csrf_token: randomBytes(32).toString("base64url"),
      };
      this.deps.logger.info("workbench.opened");
      return this.getSessionStatus();
    });
  }

  lockSession(actor: unknown): WorkbenchSessionStatus {
    const verified = requireActor(actor);
    return runCommand(this.deps, "lockWorkbenchSession", () => {
      this.refreshSession(this.deps.clock.now());
      if (
        this.session.state === "unlocked" &&
        this.session.actor_id !== verified.actor_id
      ) {
        throw new AppError("actor_mismatch");
      }
      this.session = { state: "locked" };
      this.deps.logger.info("workbench.locked");
      return this.getSessionStatus();
    });
  }

  getSnapshot(actor: unknown): PrivateWorkbenchSnapshot {
    const verified = this.requireUnlocked(actor);
    return runCommand(this.deps, "getWorkbenchSnapshot", () => {
      const now = this.deps.clock.now();
      const today = this.today.getToday(verified);
      const plans = this.deps.store.read((tx) => tx.listActionPlans());
      return this.deps.store.read((tx) => {
        const inbox = [...tx.listInboxItems()]
          .reverse()
          .map((item) => this.inboxSummary(tx, item));
        const commitments = tx
          .listCommitments()
          .map((commitment) => this.commitmentSummary(tx, commitment, now));
        const context = tx.listFacts().map((fact) => this.contextSummary(tx, fact, now));
        const actions = plans.map((plan) => this.actionSummary(tx, plan));
        const suggestions = tx
          .listSuggestions(SUGGESTION_LIMIT)
          .filter((suggestion) => suggestion.subject_kind !== "calendar_event")
          .map((suggestion) => this.suggestionSummary(suggestion));
        const activity = [...tx.listActivity(this.activityLimit)]
          .reverse()
          .map((record) => this.activitySummary(record));
        const actionsNeedingAttention = actions.filter(
          (action) => action.needs_attention,
        ).length;
        return {
          generated_at: now,
          session_expires_at: this.session.expires_at ?? now,
          today,
          inbox,
          commitments,
          context,
          actions,
          maintenance: this.actions.maintenanceViewInTransaction(tx, now),
          ledger_maintenance: this.ledgerMaintenance.viewInTransaction(tx, now),
          suggestions,
          activity,
          counts: {
            inbox_items: inbox.length,
            commitments: commitments.length,
            facts: context.length,
            action_plans: actions.length,
            actions_needing_attention: actionsNeedingAttention,
            unknown_actions: countUnknownActions(plans),
            suggestions_open: suggestions.filter(
              (item) => item.status === "proposed" || item.status === "snoozed",
            ).length,
            activity_rows: activity.length,
          },
        };
      });
    });
  }

  /**
   * 工作台表单提交：先校验会话与 CSRF 令牌，再复用调度器的状态机。
   *
   * 令牌每会话一个、只出现在已解锁页面 HTML；错误令牌返回 forbidden，
   * 不透露令牌或建议内容。表单本身不授予外部写或批准权限。
   */
  submitSuggestionAction(
    actor: unknown,
    input: unknown,
  ): WorkbenchSuggestionActionResult {
    const verified = this.requireUnlocked(actor);
    const parsed = parseInput(workbenchSuggestionActionInputSchema, input);
    const token = this.session.csrf_token;
    if (token === undefined || !matchesCsrfToken(parsed.csrf_token, token)) {
      this.deps.logger.warn("workbench.denied");
      throw new AppError("forbidden", "工作台表单令牌无效");
    }
    if (parsed.action === "accept") {
      const accepted = this.scheduler.accept(verified, {
        suggestion_id: parsed.suggestion_id,
        expected_revision: parsed.expected_revision,
      });
      return {
        action: "accept",
        suggestion: this.suggestionSummary(accepted.suggestion),
        inbox_item_id: accepted.inbox_item_id,
      };
    }
    if (parsed.action === "snooze") {
      if (parsed.until === undefined) {
        throw new AppError("invalid_request", "稍后操作缺少时间");
      }
      const snoozed = this.scheduler.snooze(verified, {
        suggestion_id: parsed.suggestion_id,
        expected_revision: parsed.expected_revision,
        until: parsed.until,
      });
      return { action: "snooze", suggestion: this.suggestionSummary(snoozed) };
    }
    const dismissed = this.scheduler.dismiss(verified, {
      suggestion_id: parsed.suggestion_id,
      expected_revision: parsed.expected_revision,
    });
    return { action: "dismiss", suggestion: this.suggestionSummary(dismissed) };
  }

  /**
   * 工作台事实表单：纠正、停止使用或本地遗忘。
   *
   * 只接受已解锁会话与同源 CSRF 令牌；纠正走 FactService（递增 generation），
   * 停止使用/遗忘走 ForgetService（先写 tombstone）。工作台不重写状态机，
   * 也不把事实写入外部系统或通知。
   */
  submitFactAction(actor: unknown, input: unknown): WorkbenchFactActionResult {
    const verified = this.requireUnlocked(actor);
    const parsed = parseInput(workbenchFactActionInputSchema, input);
    const token = this.session.csrf_token;
    if (token === undefined || !matchesCsrfToken(parsed.csrf_token, token)) {
      this.deps.logger.warn("workbench.denied");
      throw new AppError("forbidden", "工作台表单令牌无效");
    }
    if (parsed.action === "correct" && parsed.expected_generation === undefined) {
      throw new AppError("invalid_request", "纠正缺少事实 generation");
    }

    return runCommand(this.deps, "updateWorkbenchFact", () => {
      if (parsed.action === "correct") {
        if (parsed.value === undefined || parsed.expected_generation === undefined) {
          throw new AppError("invalid_request", "纠正缺少新值或 generation");
        }
        this.facts.correct(verified, {
          fact_id: parsed.fact_id,
          expected_revision: parsed.expected_revision,
          expected_generation: parsed.expected_generation,
          value: parsed.value,
        });
        return {
          action: "correct",
          fact: this.readFactSummary(parsed.fact_id),
          deleted_local: false,
          residues: [],
        };
      }
      const forgotten = this.forget.forget(verified, {
        target_kind: "fact",
        target_id: parsed.fact_id,
        expected_revision: parsed.expected_revision,
        ...(parsed.expected_generation === undefined
          ? {}
          : { expected_generation: parsed.expected_generation }),
        mode: parsed.action === "stop_use" ? "stop_use" : "delete_local",
      });
      return {
        action: parsed.action,
        fact: this.readFactSummary(parsed.fact_id),
        deleted_local: forgotten.deleted_local,
        residues: forgotten.residues,
      };
    });
  }

  private readFactSummary(factId: string): WorkbenchContextSummary {
    return this.deps.store.read((tx) => {
      const fact = tx.findFact(makeFactId(factId));
      if (fact === undefined) {
        throw new AppError("precondition_failed", "事实不存在");
      }
      return this.contextSummary(tx, fact, this.deps.clock.now());
    });
  }

  /**
   * 工作台内的建议操作：先校验本机会话，再复用调度器的状态机。
   *
   * 页面本身仍是纯只读 HTML；这些方法供宿主在会话解锁后调用，
   * 不新增网络入口，也不授予任何外部写或批准权限。
   */
  snoozeSuggestion(actor: unknown, input: unknown): Suggestion {
    this.requireUnlocked(actor);
    return this.scheduler.snooze(actor, input);
  }

  dismissSuggestion(actor: unknown, input: unknown): Suggestion {
    this.requireUnlocked(actor);
    return this.scheduler.dismiss(actor, input);
  }

  acceptSuggestion(actor: unknown, input: unknown): SuggestionAcceptance {
    this.requireUnlocked(actor);
    return this.scheduler.accept(actor, input);
  }

  /** 人工接管视图：只读核对与通知重试，没有重发入口。 */
  getMaintenanceView(actor: unknown): PrivateActionMaintenanceView {
    this.requireUnlocked(actor);
    return this.actions.getMaintenanceView(actor);
  }

  /**
   * 跨邮件/课程/social 的只读维护投影。
   *
   * 只汇总需要关注的记录；不提供统一核对或重发入口，
   * 也不把课程/social 记录伪装成邮件行动。
   */
  getLedgerMaintenance(actor: unknown): CrossLedgerMaintenanceView {
    this.requireUnlocked(actor);
    return this.ledgerMaintenance.getView(actor);
  }

  /**
   * 按真实台账类型核对 unknown/未确认记录。
   *
   * 只调用各台账已装配的查询式核对。
   */
  async reconcileLedgerItem(
    actor: unknown,
    input: unknown,
  ): Promise<LedgerReconcileResult> {
    this.requireUnlocked(actor);
    return this.ledgerReconcile.reconcile(actor, input);
  }

  getInboxDetail(actor: unknown, input: unknown): WorkbenchInboxDetail {
    this.requireUnlocked(actor);
    const parsed = parseInput(workbenchInboxDetailInputSchema, input);
    return runCommand(this.deps, "getWorkbenchInboxDetail", () =>
      this.deps.store.read((tx) => {
        const item = tx.findInboxItem(makeInboxItemId(parsed.inbox_item_id));
        if (item === undefined) {
          throw new AppError("precondition_failed", "收集项不存在");
        }
        let content: string;
        try {
          content = tx.getObject(item.content_ref).content;
        } catch {
          throw new AppError("precondition_failed", "收集项正文已不可用");
        }
        return { item: this.inboxSummary(tx, item), content };
      }),
    );
  }

  getActionPreview(actor: unknown, input: unknown): WorkbenchActionDetail {
    const verified = this.requireUnlocked(actor);
    const parsed = parseInput(workbenchActionInputSchema, input);
    return runCommand(this.deps, "getWorkbenchActionPreview", () =>
      this.actionDetail(verified, parsed.plan_id),
    );
  }

  correctCommitment(actor: unknown, input: unknown): Commitment {
    const verified = this.requireUnlocked(actor);
    return runCommand(this.deps, "correctWorkbenchCommitment", () =>
      this.commitments.update(verified, input),
    );
  }

  approveAction(actor: unknown, input: unknown): ActionApproval {
    const verified = this.requireUnlocked(actor);
    return runCommand(this.deps, "approveWorkbenchAction", () =>
      this.actions.approve(verified, input),
    );
  }

  async dispatchAction(actor: unknown, input: unknown): Promise<ActionDispatchOutcome> {
    const verified = this.requireUnlocked(actor);
    return runCommandAsync(this.deps, "dispatchWorkbenchAction", () =>
      this.actions.dispatch(verified, input),
    );
  }

  resolveDeepLink(actor: unknown, input: unknown): WorkbenchActionDetail {
    const verified = this.requireUnlocked(actor);
    const parsed = parseInput(workbenchDeepLinkInputSchema, input);
    return runCommand(this.deps, "resolveWorkbenchDeepLink", () => {
      const plan = this.deps.store.read((tx) =>
        tx.findActionPlanBySafeRef(parsed.link_ref),
      );
      if (plan === undefined) {
        throw new AppError("precondition_failed", "深链目标不存在");
      }
      return this.actionDetail(verified, plan.plan_id);
    });
  }

  /** 页面层：锁定时只返回锁定页，不含任何私密字段。 */
  getPage(actor: unknown): WorkbenchPageResponse {
    const status = this.getSessionStatus();
    if (status.state !== "unlocked") {
      return renderLockedPage(status.state);
    }
    const token = this.session.csrf_token;
    if (token === undefined) {
      throw new AppError("internal_error", "工作台会话缺少表单令牌");
    }
    return renderSnapshotPage(this.getSnapshot(actor), token);
  }

  /** 深链落地页：未解锁时只显示锁定页。 */
  getDeepLinkPage(actor: unknown, input: unknown): WorkbenchPageResponse {
    const status = this.getSessionStatus();
    if (status.state !== "unlocked") {
      return renderLockedPage(status.state);
    }
    return renderActionPage(this.resolveDeepLink(actor, input));
  }

  /**
   * 台账深链：按真实台账类型解析安全引用。
   *
   * 只读；不授予核对、批准或重发权限。课程台账没有 safe_ref，明确 unsupported。
   */
  resolveLedgerLink(actor: unknown, input: unknown): LedgerLinkResult {
    this.requireUnlocked(actor);
    return this.ledgerLink.resolve(actor, input);
  }

  /**
   * 统一批准上下文：逐字段报告是否绑定、是否仍与计划一致。
   *
   * 只读；不创建批准、不消费 nonce、不派发、不重发，也不补齐缺失字段。
   */
  getApprovalContext(actor: unknown, input: unknown): ApprovalContext {
    this.requireUnlocked(actor);
    return this.approvalContext.resolve(actor, input);
  }

  /**
   * 统一目标前置检查：逐项报告本地可验证的派发前置条件是否仍成立。
   *
   * 只读；不访问远端、不调用连接器、不创建批准、不消费 nonce、不写意图。
   * 结果不是授权，派发仍会在账户锁内重跑既有检查。
   */
  getTargetPrecheck(actor: unknown, input: unknown): TargetPrecheck {
    this.requireUnlocked(actor);
    return this.targetPrecheck.resolve(actor, input);
  }

  /**
   * 统一最终预览：返回四类台账共用的只读行动卡。
   *
   * 只读；不访问远端、不调用连接器、不创建批准、不消费 nonce、不写意图。
   * 仅供本机已解锁工作台；结果不是授权，派发仍会在账户锁内重跑既有检查。
   */
  getFinalPreview(actor: unknown, input: unknown): FinalPreview {
    this.requireUnlocked(actor);
    return this.finalPreview.resolve(actor, input);
  }

  /** 台账深链落地页：只显示安全状态，不含正文、目标对象或附件。 */
  getLedgerLinkPage(actor: unknown, input: unknown): WorkbenchPageResponse {
    const status = this.getSessionStatus();
    if (status.state !== "unlocked") {
      return renderLockedPage(status.state);
    }
    return renderLedgerLinkPage(this.resolveLedgerLink(actor, input));
  }

  /**
   * 入站失败台账（NEXT-07 切片 2，只读）。
   *
   * 未装配轮询/失败服务时返回 `configured=false` 的空投影；不读取正文、
   * 不重试、不调用连接器，也不代表任何条目已恢复。
   */
  getInboundFailures(actor: unknown): InboundFailureProjection {
    const verified = this.requireUnlocked(actor);
    if (this.inboundFailures === undefined) {
      return {
        configured: false,
        total: 0,
        dead_letter: 0,
        retrying: 0,
        limit: 0,
        failures: [],
      };
    }
    return this.inboundFailures.getFailureProjection(verified);
  }

  /** 失败台账页：锁定时只显示锁定页，不含事件标识或错误码。 */
  getInboundFailuresPage(actor: unknown): WorkbenchPageResponse {
    const status = this.getSessionStatus();
    if (status.state !== "unlocked") {
      return renderLockedPage(status.state);
    }
    return renderInboundFailuresPage(this.getInboundFailures(actor));
  }

  /**
   * NEXT-06 本机每日/每周回顾（只读）。
   *
   * 必须已解锁工作台；显式选择来源、用途与时间窗。只读本地权威对象，
   * 不调用模型或连接器，不写通知、批准或外部系统。
   */
  getReview(actor: unknown, input: unknown): LocalReviewView {
    this.requireUnlocked(actor);
    return this.review.getReview(actor, input);
  }

  /** 回顾页：锁定时只显示锁定页，不含来源计数或条目。 */
  getReviewPage(actor: unknown, input: unknown): WorkbenchPageResponse {
    const status = this.getSessionStatus();
    if (status.state !== "unlocked") {
      return renderLockedPage(status.state);
    }
    return renderReviewPage(this.getReview(actor, input));
  }

  /**
   * 手动恢复一条死信。
   *
   * 只清除本地死信标记，下一次轮询按原事件身份重新处理；不立即受理、
   * 不重放正文、不重发、不调用连接器。可重试记录与未知记录被拒绝。
   */
  recoverInboundFailure(
    actor: unknown,
    input: unknown,
  ): InboundFailureRecoveryResult {
    const verified = this.requireUnlocked(actor);
    if (this.inboundFailures === undefined) {
      throw new AppError("precondition_failed", "未装配入站失败台账");
    }
    return this.inboundFailures.recoverFailure(verified, input);
  }

  /**
   * 按来源有界批量恢复死信（NEXT-07 切片 6）。
   *
   * 只清除该来源最旧的至多 `limit` 条死信，下一次轮询重新处理；不立即受理、
   * 不重放正文、不重发、不调用连接器。页面保持只读，此入口只经工作台 API
   * 调用；未装配失败服务时拒绝。
   */
  recoverInboundFailures(
    actor: unknown,
    input: unknown,
  ): InboundFailureBulkRecoveryResult {
    const verified = this.requireUnlocked(actor);
    if (this.inboundFailures === undefined) {
      throw new AppError("precondition_failed", "未装配入站失败台账");
    }
    return this.inboundFailures.recoverFailuresBySource(verified, input);
  }

  /**
   * 离线资源目录：只列出宿主显式登记的候选清单摘要。
   *
   * 只读；不启动 MCP、不读取 Skill 文件、不执行脚本，也不代表批准启用。
   */
  listResources(actor: unknown): readonly CatalogResourceSummary[] {
    this.requireUnlocked(actor);
    return runCommand(this.deps, "getWorkbenchResources", () =>
      this.resourceCatalog.list(),
    );
  }

  /** 运行时装配诊断：只报告是否注入只读端口，不调用端口或读取内容。 */
  listResourceRuntime(actor: unknown): readonly ResourceRuntimeSummary[] {
    this.requireUnlocked(actor);
    return this.resourceRuntime.list(actor);
  }

  /**
   * 调用已登记 public MCP 的只读工具。
   *
   * 仍需解锁工作台；工具白名单、参数与响应上限由运行时接缝执行。
   */
  callPublicMcp(actor: unknown, input: unknown): Promise<PublicMcpToolResult> {
    this.requireUnlocked(actor);
    return this.resourceRuntime.callPublicMcp(actor, input);
  }

  /** 载入已登记 public Skill 的合成知识；不执行 Skill 步骤。 */
  loadSkill(actor: unknown, input: unknown): Promise<SkillLoadResult> {
    this.requireUnlocked(actor);
    return this.resourceRuntime.loadSkill(actor, input);
  }

  /**
   * 比较同一资源的两个已登记版本。
   *
   * 只读；返回稳定变更码，不复制命令、origin、用途正文、文件路径或依赖。
   */
  compareResourceVersions(
    actor: unknown,
    input: unknown,
  ): ResourceVersionDiff {
    this.requireUnlocked(actor);
    return runCommand(this.deps, "compareResourceVersions", () => {
      const parsed = parseInput(resourceVersionDiffInputSchema, input);
      return this.resourceCatalog.diff(
        parsed.kind,
        parsed.resource_id,
        parsed.from_version,
        parsed.to_version,
      );
    });
  }

  /** 版本差异页：锁定时只显示锁定页，不含资源标识或差异。 */
  getResourceComparisonPage(
    actor: unknown,
    input: unknown,
  ): WorkbenchPageResponse {
    const status = this.getSessionStatus();
    if (status.state !== "unlocked") {
      return renderLockedPage(status.state);
    }
    return renderResourceComparisonPage(
      this.compareResourceVersions(actor, input),
    );
  }

  /**
   * 资源就绪诊断：汇总待审查、端口缺失、private 不加载与多版本选择问题。
   *
   * 只读；不调用端口、不读取内容，也不提供启用/禁用。
   */
  diagnoseResources(actor: unknown): ResourceDiagnostics {
    this.requireUnlocked(actor);
    return runCommand(this.deps, "diagnoseResources", () =>
      this.resourceRuntime.diagnose(actor),
    );
  }

  /** 诊断页：锁定时只显示锁定页，不含资源标识或问题。 */
  getResourceDiagnosticsPage(actor: unknown): WorkbenchPageResponse {
    const status = this.getSessionStatus();
    if (status.state !== "unlocked") {
      return renderLockedPage(status.state);
    }
    return renderResourceDiagnosticsPage(this.diagnoseResources(actor));
  }

  /**
   * 批准启用一个 public 资源（MCP server 或 Skill）的指定版本。
   *
   * 批准绑定目录 content_digest；private Skill 仍禁止加载，MCP 启用不建立
   * 真实进程或网络传输。
   */
  activateResource(actor: unknown, input: unknown): ResourceActivationRecord {
    this.requireUnlocked(actor);
    return runCommand(this.deps, "activateResource", () =>
      this.resourceActivations.activate(actor, input),
    );
  }

  /** 停用当前 active 版本；只影响后续加载，不撤回已产生的效果。 */
  disableResource(actor: unknown, input: unknown): ResourceActivationRecord {
    this.requireUnlocked(actor);
    return runCommand(this.deps, "disableResource", () =>
      this.resourceActivations.disable(actor, input),
    );
  }

  /** 只读激活视图：每个已登记资源一行，不含摘要或内容。 */
  listResourceActivations(actor: unknown): readonly ResourceActivationView[] {
    this.requireUnlocked(actor);
    return runCommand(this.deps, "listResourceActivations", () =>
      this.resourceActivations.list(actor),
    );
  }

  /** 激活页：锁定时只显示锁定页，不含资源标识或状态。 */
  getResourceActivationsPage(actor: unknown): WorkbenchPageResponse {
    const status = this.getSessionStatus();
    if (status.state !== "unlocked") {
      return renderLockedPage(status.state);
    }
    return renderResourceActivationPage(this.listResourceActivations(actor));
  }

  /** 资源目录页：锁定时只显示锁定页，不含资源标识或计数。 */
  getResourcesPage(actor: unknown): WorkbenchPageResponse {
    const status = this.getSessionStatus();
    if (status.state !== "unlocked") {
      return renderLockedPage(status.state);
    }
    return renderResourcesPage(
      this.listResources(actor),
      this.listResourceRuntime(actor),
    );
  }

  /**
   * private Skill 边界只读视图：只返回计数与固定出口语义。
   *
   * 未装配时返回固定空视图，不伪造快照；任何路径都不读取目录或内容。
   */
  getPrivateSkillBoundary(actor: unknown): PrivateSkillBoundaryView {
    this.requireUnlocked(actor);
    return runCommand(this.deps, "getPrivateSkillBoundary", () =>
      this.privateSkills === undefined
        ? EMPTY_PRIVATE_SKILL_BOUNDARY
        : this.privateSkills.describe(actor),
    );
  }

  /** 页面：锁定时只显示锁定页，不含快照标识或计数。 */
  getPrivateSkillBoundaryPage(actor: unknown): WorkbenchPageResponse {
    const status = this.getSessionStatus();
    if (status.state !== "unlocked") {
      return renderLockedPage(status.state);
    }
    return renderPrivateSkillBoundaryPage(
      this.getPrivateSkillBoundary(actor),
    );
  }

  /**
   * 显式核验一份已登记 private Skill 快照。
   *
   * 只在本机已解锁工作台内委托边界服务；结果只含计数或稳定拒绝原因，
   * 未装配时明确 `precondition_failed`，不会退化成“空通过”。
   */
  async verifyPrivateSkillSnapshot(
    actor: unknown,
    input: unknown,
  ): Promise<PrivateSkillVerifyResult> {
    this.requireUnlocked(actor);
    const service = this.privateSkills;
    if (service === undefined) {
      throw new AppError("precondition_failed", "private Skill 边界未装配");
    }
    return service.verify(actor, input);
  }

  /**
   * public provider 就绪只读视图：只含 profile 标识、状态与固定 blocker。
   *
   * 未装配时返回固定空视图；不读取 auth/models 文件、不调用 provider。
   */
  getPublicProviderReadiness(actor: unknown): PublicProviderReadinessView {
    this.requireUnlocked(actor);
    const service = this.publicProviders;
    return service === undefined
      ? EMPTY_PUBLIC_PROVIDER_READINESS
      : service.inspect(actor);
  }

  /** Refresh the configured public quota snapshot; failures stay advisory. */
  async refreshPublicProviderQuota(): Promise<void> {
    await this.publicProviders?.refreshQuota();
  }

  /** 页面：锁定时只显示锁定页，不含 profile 或 blocker。 */
  getPublicProviderReadinessPage(actor: unknown): WorkbenchPageResponse {
    const status = this.getSessionStatus();
    if (status.state !== "unlocked") {
      return renderLockedPage(status.state);
    }
    return renderPublicProviderReadinessPage(
      this.getPublicProviderReadiness(actor),
    );
  }

  /**
   * 本地合成改进候选审查页：完整 diff 只在本机解锁页展示。
   *
   * 未装配 `precondition_failed`；页面无批准/激活/执行入口。
   */
  /**
   * 改进候选保留摘要（LATER-01）。
   *
   * 未装配返回固定空视图；只读计数与保留结论，不清理、不删除。
   */
  getImprovementRetention(actor: unknown): ImprovementRetentionView {
    this.requireUnlocked(actor);
    const service = this.improvementCandidates;
    return service === undefined
      ? EMPTY_IMPROVEMENT_RETENTION
      : service.retention(actor);
  }

  /**
   * 邮件变体登记只读视图（LATER-05）。
   *
   * 未装配返回固定空视图；只读计数与能力开关，不创建计划、不批准、不派发。
   */
  listEmailVariants(actor: unknown): EmailVariantListView {
    this.requireUnlocked(actor);
    const service = this.emailVariants;
    return service === undefined ? EMPTY_EMAIL_VARIANTS : service.list(actor);
  }

  /**
   * 云草稿映射只读视图（LATER-05）。
   *
   * 未装配返回固定空视图；只读映射与能力开关，不调用远端 API。
   */
  listCloudDrafts(actor: unknown): CloudDraftListView {
    this.requireUnlocked(actor);
    const service = this.cloudDrafts;
    return service === undefined ? EMPTY_CLOUD_DRAFTS : service.list(actor);
  }

  /** 声明式映射只读视图（S1 首轮任务）；未装配返回空视图。 */
  listDeclarativeMappings(actor: unknown): DeclarativeMappingListView {
    this.requireUnlocked(actor);
    const service = this.declarativeMappings;
    return service === undefined
      ? EMPTY_DECLARATIVE_MAPPINGS
      : service.list(actor);
  }

  /** 页面：锁定时只显示锁定页，不含映射计数。 */
  getDeclarativeMappingPage(actor: unknown): WorkbenchPageResponse {
    const status = this.getSessionStatus();
    if (status.state !== "unlocked") {
      return renderLockedPage(status.state);
    }
    return renderDeclarativeMappingPage(this.listDeclarativeMappings(actor));
  }

  /** 工作区补丁日志只读视图（S1）；未装配返回空视图。 */
  listWorkspacePatches(actor: unknown): WorkspacePatchListView {
    this.requireUnlocked(actor);
    const service = this.workspacePatches;
    return service === undefined
      ? EMPTY_WORKSPACE_PATCHES
      : service.list(actor);
  }

  /** 页面：锁定时只显示锁定页，不含批次。 */
  getWorkspacePatchPage(actor: unknown): WorkbenchPageResponse {
    const status = this.getSessionStatus();
    if (status.state !== "unlocked") {
      return renderLockedPage(status.state);
    }
    return renderWorkspacePatchPage(this.listWorkspacePatches(actor));
  }

  /** 单批次详情页：锁定时只显示锁定页，不含批次标识。 */
  getWorkspacePatchDetailPage(
    actor: unknown,
    input: unknown,
  ): WorkbenchPageResponse {
    const status = this.getSessionStatus();
    if (status.state !== "unlocked") {
      return renderLockedPage(status.state);
    }
    const service = this.workspacePatches;
    if (service === undefined) {
      throw new AppError("precondition_failed", "补丁日志未装配");
    }
    const batch: WorkspacePatchBatchView = service.get(actor, input);
    return renderWorkspacePatchDetailPage(batch);
  }

  /** 课程适配器候选只读视图（S1 首轮任务）；未装配返回空视图。 */
  listCourseReadCandidates(actor: unknown): CourseReadCandidateListView {
    this.requireUnlocked(actor);
    const service = this.courseReadCandidates;
    return service === undefined
      ? EMPTY_COURSE_READ_CANDIDATES
      : service.list(actor);
  }

  /** 页面：锁定时只显示锁定页，不含候选。 */
  getCourseReadCandidatePage(actor: unknown): WorkbenchPageResponse {
    const status = this.getSessionStatus();
    if (status.state !== "unlocked") {
      return renderLockedPage(status.state);
    }
    return renderCourseReadCandidatePage(this.listCourseReadCandidates(actor));
  }

  /** 页面：锁定时只显示锁定页，不含映射。 */
  getCloudDraftPage(actor: unknown): WorkbenchPageResponse {
    const status = this.getSessionStatus();
    if (status.state !== "unlocked") {
      return renderLockedPage(status.state);
    }
    return renderCloudDraftPage(this.listCloudDrafts(actor));
  }

  /** 页面：锁定时只显示锁定页，不含变体。 */
  getEmailVariantPage(actor: unknown): WorkbenchPageResponse {
    const status = this.getSessionStatus();
    if (status.state !== "unlocked") {
      return renderLockedPage(status.state);
    }
    return renderEmailVariantPage(this.listEmailVariants(actor));
  }

  /** 页面：锁定时只显示锁定页，不含候选或保留结论。 */
  getImprovementRetentionPage(actor: unknown): WorkbenchPageResponse {
    const status = this.getSessionStatus();
    if (status.state !== "unlocked") {
      return renderLockedPage(status.state);
    }
    return renderImprovementRetentionPage(this.getImprovementRetention(actor));
  }

  getImprovementCandidatePage(
    actor: unknown,
    input: unknown,
  ): WorkbenchPageResponse {
    const status = this.getSessionStatus();
    if (status.state !== "unlocked") {
      return renderLockedPage(status.state);
    }
    const service = this.improvementCandidates;
    if (service === undefined) {
      throw new AppError("precondition_failed", "改进候选未装配");
    }
    return renderImprovementCandidatePage(service.review(actor, input));
  }

  /**
   * A 级扩展槽位只读视图（LATER-03 切片 1）。
   *
   * 未装配时返回固定空视图；只读快照与最近意图阶段，不提供激活或结算入口。
   */
  listExtensionActivations(actor: unknown): ExtensionActivationListView {
    this.requireUnlocked(actor);
    const service = this.extensionActivations;
    return service === undefined
      ? EMPTY_EXTENSION_ACTIVATION_LIST
      : service.list(actor);
  }

  /**
   * 崩溃恢复只读核对（LATER-03 切片 4）。
   *
   * 未装配返回固定空视图；只读快照与处置建议，不停止实例、不重试。
   */
  getExtensionRecovery(actor: unknown): ExtensionRecoveryView {
    this.requireUnlocked(actor);
    const service = this.extensionActivations;
    return service === undefined
      ? EMPTY_EXTENSION_RECOVERY
      : service.recovery(actor);
  }

  /**
   * 在途任务只读核对（LATER-03 切片 8）。
   *
   * 未装配返回固定空视图；只读固定记录与处置建议，不重发、不调用连接器。
   */
  listExtensionTasks(actor: unknown): ExtensionPinnedTaskListView {
    this.requireUnlocked(actor);
    const service = this.extensionActivations;
    return service === undefined
      ? EMPTY_EXTENSION_TASK_LIST
      : service.tasks(actor);
  }

  /**
   * 扩展保留摘要（LATER-03 切片 9）。
   *
   * 未装配返回固定空视图；只读计数与保留结论，不清理、不删除。
   */
  getExtensionRetention(actor: unknown): ExtensionRetentionView {
    this.requireUnlocked(actor);
    const service = this.extensionActivations;
    return service === undefined
      ? EMPTY_EXTENSION_RETENTION
      : service.retention(actor);
  }

  /**
   * B 级扩展验收只读视图（LATER-04）。
   *
   * 未装配返回固定空视图；只读边界与权限结论，不启用、不激活。
   */
  listExtensionAcceptances(actor: unknown): ExtensionAcceptanceListView {
    this.requireUnlocked(actor);
    const service = this.extensionAcceptances;
    return service === undefined
      ? EMPTY_EXTENSION_ACCEPTANCE_LIST
      : service.list(actor);
  }

  /**
   * C 级人工变更只读列表（LATER-04）。
   *
   * 未装配返回固定空视图；不构建、不部署、不启用。
   */
  listExtensionChanges(actor: unknown): ExtensionChangeListView {
    this.requireUnlocked(actor);
    const service = this.extensionChanges;
    return service === undefined
      ? EMPTY_EXTENSION_CHANGE_LIST
      : service.list(actor);
  }

  /** 页面：锁定时只显示锁定页，不含变更。 */
  getExtensionChangeListPage(actor: unknown): WorkbenchPageResponse {
    const status = this.getSessionStatus();
    if (status.state !== "unlocked") {
      return renderLockedPage(status.state);
    }
    return renderExtensionChangeListPage(this.listExtensionChanges(actor));
  }

  /** 本机审查包页：锁定时只显示锁定页，不含路径或摘要。 */
  getExtensionChangePage(
    actor: unknown,
    input: unknown,
  ): WorkbenchPageResponse {
    const status = this.getSessionStatus();
    if (status.state !== "unlocked") {
      return renderLockedPage(status.state);
    }
    const service = this.extensionChanges;
    if (service === undefined) {
      throw new AppError("precondition_failed", "C 级变更未装配");
    }
    const detail: ExtensionChangeDetail = service.review(actor, input);
    return renderExtensionChangePage(detail);
  }

  /** 页面：锁定时只显示锁定页，不含验收结论。 */
  getExtensionAcceptancePage(actor: unknown): WorkbenchPageResponse {
    const status = this.getSessionStatus();
    if (status.state !== "unlocked") {
      return renderLockedPage(status.state);
    }
    return renderExtensionAcceptancePage(
      this.listExtensionAcceptances(actor),
    );
  }

  /** 页面：锁定时只显示锁定页，不含保留结论。 */
  getExtensionRetentionPage(actor: unknown): WorkbenchPageResponse {
    const status = this.getSessionStatus();
    if (status.state !== "unlocked") {
      return renderLockedPage(status.state);
    }
    return renderExtensionRetentionPage(this.getExtensionRetention(actor));
  }

  /** 页面：锁定时只显示锁定页，不含任务标识。 */
  getExtensionTaskPage(actor: unknown): WorkbenchPageResponse {
    const status = this.getSessionStatus();
    if (status.state !== "unlocked") {
      return renderLockedPage(status.state);
    }
    return renderExtensionTaskPage(this.listExtensionTasks(actor));
  }

  /** 页面：锁定时只显示锁定页，不含恢复结论。 */
  getExtensionRecoveryPage(actor: unknown): WorkbenchPageResponse {
    const status = this.getSessionStatus();
    if (status.state !== "unlocked") {
      return renderLockedPage(status.state);
    }
    return renderExtensionRecoveryPage(this.getExtensionRecovery(actor));
  }

  /** 页面：锁定时只显示锁定页，不含槽位、工件或 generation。 */
  getExtensionActivationPage(actor: unknown): WorkbenchPageResponse {
    const status = this.getSessionStatus();
    if (status.state !== "unlocked") {
      return renderLockedPage(status.state);
    }
    return renderExtensionActivationPage(
      this.listExtensionActivations(actor),
    );
  }

  listDevices(actor: unknown): readonly WorkbenchDeviceSummary[] {
    this.requireUnlocked(actor);
    return runCommand(this.deps, "listWorkbenchDevices", () =>
      this.deps.store.read((tx) =>
        tx.listDevices().map((device) => this.deviceSummary(device)),
      ),
    );
  }

  listAutomations(actor: unknown): readonly WorkbenchAutomationSummary[] {
    this.requireUnlocked(actor);
    return runCommand(this.deps, "listWorkbenchAutomations", () =>
      this.deps.store.read((tx) =>
        tx.listAutomationPolicies().map((policy) => this.automationSummary(policy)),
      ),
    );
  }

  /** 登记属于本机增权操作：必须已解锁工作台，飞书无法发起。 */
  registerDevice(actor: unknown, input: unknown): DeviceRegistration {
    const verified = this.requireUnlocked(actor);
    return this.devices.register(verified, input);
  }

  /** 配对同样只在本机已解锁工作台发起；配对码只在返回值中出现一次。 */
  beginDevicePairing(actor: unknown, input: unknown): DevicePairingTicket {
    const verified = this.requireUnlocked(actor);
    return this.devices.beginPairing(verified, input);
  }

  completeDevicePairing(
    actor: unknown,
    input: unknown,
  ): DevicePairingCompletion {
    const verified = this.requireUnlocked(actor);
    return this.devices.completePairing(verified, input);
  }

  completeTailscalePairing(actor: unknown, input: unknown, identity: unknown): DevicePairingCompletion {
    return this.devices.completeTailscalePairing(this.requireUnlocked(actor), input, identity);
  }

  /** WebAuthn 注册只在本机已解锁工作台发起，手机不能自助更换凭据。 */
  beginWebAuthnRegistration(
    actor: unknown,
    input: unknown,
  ): WebAuthnRegistrationTicket {
    const verified = this.requireUnlocked(actor);
    return this.devices.beginWebAuthnRegistration(verified, input);
  }

  completeWebAuthnRegistration(
    actor: unknown,
    input: unknown,
  ): WebAuthnRegistrationCompletion {
    const verified = this.requireUnlocked(actor);
    return this.devices.completeWebAuthnRegistration(verified, input);
  }

  registerAutomation(actor: unknown, input: unknown): AutomationPolicy {
    const verified = this.requireUnlocked(actor);
    return this.automations.register(verified, input);
  }

  private verifyCode(code: string): boolean {
    const candidate = createHash("sha256").update(code, "utf8").digest();
    return timingSafeEqual(candidate, this.codeDigest);
  }

  private refreshSession(now: string): void {
    if (
      this.session.state === "unlocked" &&
      this.session.expires_at !== undefined &&
      Date.parse(now) >= Date.parse(this.session.expires_at)
    ) {
      this.session = { state: "expired" };
      this.deps.logger.info("workbench.locked");
    }
  }

  private requireUnlocked(actor: unknown): LocalWorkbenchActor {
    const verified = requireActor(actor);
    this.refreshSession(this.deps.clock.now());
    if (this.session.state !== "unlocked") {
      throw new AppError("unauthenticated");
    }
    if (this.session.actor_id !== verified.actor_id) {
      throw new AppError("actor_mismatch");
    }
    return verified;
  }

  private actionDetail(
    actor: LocalWorkbenchActor,
    planId: string,
  ): WorkbenchActionDetail {
    const view = this.actions.getPreview(actor, { plan_id: planId });
    const nonce = this.deps.store.read((tx) =>
      tx.getObject(view.plan.approval_nonce_ref).content,
    );
    return { view, approval_nonce: nonce };
  }

  private inboxSummary(
    tx: DomainTransaction,
    item: InboxItem,
  ): WorkbenchInboxSummary {
    return {
      inbox_item_id: item.inbox_item_id,
      revision: item.revision,
      state: item.state,
      ...(item.account_id === undefined ? {} : { account_id: item.account_id }),
      source_kind: item.source.source_kind,
      source_trust: item.source_trust,
      sensitivity: item.sensitivity,
      received_at: item.received_at,
      preview: truncatePreview(readObjectText(tx, item.content_ref, "")),
      ...(item.parse_error_code === undefined
        ? {}
        : { parse_error_code: item.parse_error_code }),
      linked_commitment_ids: item.linked_commitment_ids,
    };
  }

  private commitmentSummary(
    tx: DomainTransaction,
    commitment: Commitment,
    now: string,
  ): WorkbenchCommitmentSummary {
    const overdue =
      commitment.due_at !== undefined &&
      OVERDUE_STATES.has(commitment.state) &&
      Date.parse(commitment.due_at) < Date.parse(now);
    return {
      commitment_id: commitment.commitment_id,
      revision: commitment.revision,
      title: readObjectText(tx, commitment.title_ref, UNAVAILABLE),
      kind: commitment.kind,
      state: commitment.state,
      ...(commitment.due_at === undefined ? {} : { due_at: commitment.due_at }),
      ...(commitment.due_timezone === undefined
        ? {}
        : { due_timezone: commitment.due_timezone }),
      due_confirmation: commitment.due_confirmation,
      overdue,
      ...(commitment.project_or_course_ref === undefined
        ? {}
        : {
            project: readObjectText(tx, commitment.project_or_course_ref, UNAVAILABLE),
          }),
      ...(commitment.next_action_ref === undefined
        ? {}
        : { next_action: readObjectText(tx, commitment.next_action_ref, UNAVAILABLE) }),
      ...(commitment.waiting_for_ref === undefined
        ? {}
        : { waiting_for: readObjectText(tx, commitment.waiting_for_ref, UNAVAILABLE) }),
      updated_at: commitment.updated_at,
    };
  }

  private contextSummary(
    tx: DomainTransaction,
    fact: PersonalFact,
    now: string,
  ): WorkbenchContextSummary {
    return {
      fact_id: fact.fact_id,
      revision: fact.revision,
      generation: fact.generation,
      kind: fact.kind,
      state: factStateAt(fact, now),
      explicitness: fact.explicitness,
      sensitivity: fact.sensitivity,
      source_trust: fact.source_trust,
      value: readObjectText(tx, fact.value_ref, UNAVAILABLE),
      scope_id: fact.scope.scope_id,
      allowed_purposes: [...fact.allowed_purposes],
      sources: fact.source_refs.map((ref): WorkbenchFactSource => ({
        source_id: ref.source_id,
        source_kind: ref.source_kind,
        source_trust: ref.source_trust,
        observed_at: ref.observed_at,
        ...(ref.object_revision === undefined
          ? {}
          : { object_revision: ref.object_revision }),
      })),
      ...(fact.expires_at === undefined ? {} : { expires_at: fact.expires_at }),
    };
  }

  private actionSummary(
    tx: DomainTransaction,
    plan: ActionPlan,
  ): WorkbenchActionSummary {
    const receipt = tx.findReceiptByPlan(plan.plan_id);
    const delivery = tx.findLatestDeliveryBySource("action", plan.plan_id);
    const notification = notificationStateOf(delivery);
    return {
      plan_id: plan.plan_id,
      safe_ref: plan.safe_ref,
      revision: plan.revision,
      action_type: plan.action_type,
      account_id: plan.account_id,
      execution_state: plan.execution_state,
      verification: receipt?.verification ?? "pending",
      notification,
      needs_attention:
        actionNeedsAttention(plan.execution_state, receipt) || notification === "failed",
      expires_at: plan.expires_at,
      updated_at: plan.updated_at,
    };
  }

  private suggestionSummary(suggestion: Suggestion): WorkbenchSuggestionSummary {
    return {
      suggestion_id: suggestion.suggestion_id,
      revision: suggestion.revision,
      kind: suggestion.kind,
      status: suggestion.status,
      subject_kind: suggestion.subject_kind,
      subject_id: suggestion.subject_id,
      subject_revision: suggestion.subject_revision,
      snooze_until: suggestion.snooze_until,
      proposed_at: suggestion.proposed_at,
      updated_at: suggestion.updated_at,
    };
  }

  private activitySummary(record: ActivityRecord): WorkbenchActivitySummary {
    return {
      event_id: record.event_id,
      occurred_at: record.occurred_at,
      event_code: record.event_code,
      target_kind: record.target_kind,
      target_id: record.target_id,
      revision: record.revision,
      generation: record.generation,
    };
  }

  private deviceSummary(device: DeviceRegistration): WorkbenchDeviceSummary {
    return {
      device_id: device.device_id,
      revision: device.revision,
      state: device.state,
      label: device.label,
      created_at: device.created_at,
      updated_at: device.updated_at,
    };
  }

  private automationSummary(policy: AutomationPolicy): WorkbenchAutomationSummary {
    return {
      policy_id: policy.policy_id,
      revision: policy.revision,
      template_id: policy.template_id,
      state: policy.state,
      account_ids: policy.account_ids,
      updated_at: policy.updated_at,
    };
  }

}
