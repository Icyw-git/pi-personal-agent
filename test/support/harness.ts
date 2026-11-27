/**
 * R1 测试夹具：临时数据根、真实 SQLite 存储、固定时钟、确定性 id。
 *
 * 测试不使用真实账户、用户主目录或系统剪贴板；所有内容都是合成文本。
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DEFAULT_STORE_LIMITS,
  type ControlPlaneActor,
  type LocalWorkbenchActor,
  type StoreLimits,
} from "../../src/contracts/common.js";
import {
  createActionCenter,
  createServices,
  createWorkbenchServices,
  type ActionCenterServices,
  type PersonalAgentServices,
  type WorkbenchServices,
} from "../../src/application/services.js";
import type { DeepLinkState } from "../../src/contracts/feishu.js";
import type { DeviceHostState } from "../../src/contracts/device.js";
import {
  FAKE_EMAIL_MANIFEST,
  FakeEmailConnector,
  type FakeEmailConnectorOptions,
} from "../../src/adapters/fake/fakeEmailConnector.js";
import {
  FAKE_SOCIAL_MANIFEST,
  FakeSocialReactConnector,
} from "../../src/adapters/fake/fakeSocialReactConnector.js";
import {
  createSocialActionCenter,
  type SocialActionCenterServices,
} from "../../src/application/socialServices.js";
import { ConnectorRegistry } from "../../src/application/connectorRegistry.js";
import type { ResourceCatalog } from "../../src/application/resourceCatalog.js";
import type { PrivateSkillBoundaryService } from "../../src/application/privateSkillBoundary.js";
import type { PublicProviderReadinessService } from "../../src/application/publicProviderReadiness.js";
import type { ImprovementCandidateService } from "../../src/application/improvementCandidateService.js";
import type { ExtensionActivationService } from "../../src/application/extensionActivationService.js";
import type { ExtensionAcceptanceService } from "../../src/application/extensionAcceptanceService.js";
import type { ExtensionChangeService } from "../../src/application/extensionChangeService.js";
import type { EmailVariantService } from "../../src/application/emailVariantService.js";
import type { CloudDraftService } from "../../src/application/cloudDraftService.js";
import type { DeclarativeMappingService } from "../../src/application/declarativeMappingService.js";
import type { CourseReadAdapterCandidateService } from "../../src/application/courseReadAdapterCandidateService.js";
import type { WorkspacePatchService } from "../../src/application/workspacePatchService.js";
import type { ResourceRuntimePorts } from "../../src/ports/resourceRuntime.js";
import type { McpTransportHosts } from "../../src/ports/mcpTransport.js";
import type { EmailAttachmentReader } from "../../src/ports/emailReadConnector.js";
import { SchedulerService } from "../../src/application/schedulerService.js";
import type { SchedulerProfile } from "../../src/domain/scheduler.js";
import { FakeNotificationChannel } from "../../src/adapters/fake/fakeNotificationChannel.js";
import { FakePasskeyAuthenticator } from "../../src/adapters/fake/fakePasskeyAuthenticator.js";
import {
  openPrivateDomainStore,
  type SqliteDomainStore,
} from "../../src/infrastructure/sqlite/domainStore.js";
import type { Clock } from "../../src/ports/clock.js";
import type { WebAuthnVerifier } from "../../src/ports/webauthnVerifier.js";
import type { IdGenerator, IdKind } from "../../src/ports/idGenerator.js";
import { JsonLineSafeLogger } from "../../src/ports/logger.js";

export const TEST_ACTOR: LocalWorkbenchActor = {
  actor_id: "test-local-workbench",
  surface: "local_workbench",
  verified: true,
};

export const TEST_CONTROL_ACTOR: ControlPlaneActor = {
  actor_id: "test-feishu-control",
  surface: "control_plane",
  verified: true,
  channel: "feishu_simulator",
};

export const TEST_UNLOCK_CODE = "synthetic-local-unlock";

export const TEST_SCHEDULER_PROFILE: SchedulerProfile = {
  templateId: "synthetic_watch",
  cadenceMs: 60 * 60 * 1000,
  lookaheadMs: 24 * 60 * 60 * 1000,
  waitingFollowUpMs: 24 * 60 * 60 * 1000,
  misfireGraceMs: 15 * 60 * 1000,
  dailySuggestionBudget: 6,
};

export class FixedClock implements Clock {
  private current: string;

  constructor(start = "2026-11-14T00:00:00.000Z") {
    this.current = start;
  }

  now(): string {
    return this.current;
  }

  set(value: string): void {
    this.current = value;
  }

  advanceMs(delta: number): void {
    this.current = new Date(Date.parse(this.current) + delta).toISOString();
  }
}

export class SequentialIdGenerator implements IdGenerator {
  private readonly counters = new Map<IdKind, number>();

  next(kind: IdKind): string {
    const next = (this.counters.get(kind) ?? 0) + 1;
    this.counters.set(kind, next);
    return `${kind}_${String(next).padStart(6, "0")}`;
  }
}

export interface HarnessOptions {
  readonly limits?: StoreLimits | undefined;
  readonly start?: string | undefined;
  readonly connector?: FakeEmailConnector | undefined;
  readonly sourceAttachmentReader?: EmailAttachmentReader | undefined;
  readonly connectorOptions?: FakeEmailConnectorOptions | undefined;
  readonly socialConnector?: FakeSocialReactConnector | undefined;
  readonly registry?: ConnectorRegistry | undefined;
  readonly channel?: FakeNotificationChannel | undefined;
  readonly approvalTtlMs?: number | undefined;
  readonly reconcileDelayMs?: number | undefined;
  readonly connectorTimeoutMs?: number | undefined;
  readonly notificationMaxAttempts?: number | undefined;
  readonly notificationRetryDelayMs?: number | undefined;
  readonly unlockCode?: string | undefined;
  readonly sessionTtlMs?: number | undefined;
  readonly activityLimit?: number | undefined;
  readonly workbenchReachability?: (() => DeepLinkState) | undefined;
  readonly approvalChallengeTtlMs?: number | undefined;
  readonly hostReachability?: (() => DeviceHostState) | undefined;
  readonly resources?: ResourceCatalog | undefined;
  readonly resourcePorts?: ResourceRuntimePorts | undefined;
  readonly mcpTransports?: McpTransportHosts | undefined;
  readonly privateSkills?: PrivateSkillBoundaryService | undefined;
  readonly publicProviders?: PublicProviderReadinessService | undefined;
  readonly improvementCandidates?: ImprovementCandidateService | undefined;
  readonly extensionActivations?: ExtensionActivationService | undefined;
  readonly extensionAcceptances?: ExtensionAcceptanceService | undefined;
  readonly extensionChanges?: ExtensionChangeService | undefined;
  readonly emailVariants?: EmailVariantService | undefined;
  readonly cloudDrafts?: CloudDraftService | undefined;
  readonly declarativeMappings?: DeclarativeMappingService | undefined;
  readonly courseReadCandidates?: CourseReadAdapterCandidateService | undefined;
  readonly workspacePatches?: WorkspacePatchService | undefined;
  readonly mcpTransportTimeoutMs?: number | undefined;
  readonly webauthnVerifier?: WebAuthnVerifier | undefined;
  readonly webauthnOrigin?: string | undefined;
  readonly webauthnRpId?: string | undefined;
  readonly schedulerProfiles?: readonly SchedulerProfile[] | undefined;
  readonly maxOccurrencesPerTick?: number | undefined;
  readonly maxSuggestionsPerOccurrence?: number | undefined;
  readonly maxSuggestionsPerTick?: number | undefined;
  readonly maxCandidatesPerKind?: number | undefined;
  readonly suggestionTtlMs?: number | undefined;
}

export class Harness {
  readonly root: string;
  readonly clock: FixedClock;
  readonly ids: SequentialIdGenerator;
  readonly logLines: string[];
  readonly logger: JsonLineSafeLogger;
  readonly limits: StoreLimits;
  readonly connector: FakeEmailConnector;
  readonly sourceAttachmentReader?: EmailAttachmentReader | undefined;
  readonly socialConnector: FakeSocialReactConnector;
  readonly registry: ConnectorRegistry;
  readonly channel: FakeNotificationChannel;
  readonly authenticator: FakePasskeyAuthenticator;
  readonly actionOptions: {
    readonly approvalTtlMs?: number | undefined;
    readonly reconcileDelayMs?: number | undefined;
    readonly connectorTimeoutMs?: number | undefined;
    readonly notificationMaxAttempts?: number | undefined;
    readonly notificationRetryDelayMs?: number | undefined;
  };
  readonly workbenchOptions: {
    readonly unlockCode: string;
    readonly sessionTtlMs?: number | undefined;
    readonly activityLimit?: number | undefined;
    readonly workbenchReachability?: (() => DeepLinkState) | undefined;
    readonly approvalChallengeTtlMs?: number | undefined;
    readonly hostReachability?: (() => DeviceHostState) | undefined;
    readonly resources?: ResourceCatalog | undefined;
    readonly resourcePorts?: ResourceRuntimePorts | undefined;
    readonly mcpTransports?: McpTransportHosts | undefined;
    privateSkills?: PrivateSkillBoundaryService | undefined;
    publicProviders?: PublicProviderReadinessService | undefined;
    improvementCandidates?: ImprovementCandidateService | undefined;
    extensionActivations?: ExtensionActivationService | undefined;
    extensionAcceptances?: ExtensionAcceptanceService | undefined;
    extensionChanges?: ExtensionChangeService | undefined;
    emailVariants?: EmailVariantService | undefined;
    cloudDrafts?: CloudDraftService | undefined;
    declarativeMappings?: DeclarativeMappingService | undefined;
    courseReadCandidates?: CourseReadAdapterCandidateService | undefined;
    workspacePatches?: WorkspacePatchService | undefined;
    readonly mcpTransportTimeoutMs?: number | undefined;
    readonly webauthnVerifier?: WebAuthnVerifier | undefined;
    readonly webauthnOrigin?: string | undefined;
    readonly webauthnRpId?: string | undefined;
  };
  readonly schedulerOptions: {
    readonly profiles: readonly SchedulerProfile[];
    readonly maxOccurrencesPerTick?: number | undefined;
    readonly maxSuggestionsPerOccurrence?: number | undefined;
    readonly maxSuggestionsPerTick?: number | undefined;
    readonly maxCandidatesPerKind?: number | undefined;
    readonly suggestionTtlMs?: number | undefined;
  };
  store: SqliteDomainStore;
  services: PersonalAgentServices;
  actionCenter: ActionCenterServices;
  social: SocialActionCenterServices;
  workbench: WorkbenchServices;
  scheduler: SchedulerService;

  constructor(options: HarnessOptions = {}) {
    this.root = mkdtempSync(join(tmpdir(), "pi-personal-agent-test-"));
    this.clock = new FixedClock(options.start);
    this.ids = new SequentialIdGenerator();
    this.limits = options.limits ?? DEFAULT_STORE_LIMITS;
    this.connector =
      options.connector ?? new FakeEmailConnector(options.connectorOptions ?? {});
    this.sourceAttachmentReader = options.sourceAttachmentReader;
    this.socialConnector =
      options.socialConnector ?? new FakeSocialReactConnector();
    this.registry =
      options.registry ??
      new ConnectorRegistry([
        { ...FAKE_EMAIL_MANIFEST, connector_id: this.connector.connector_id },
        {
          ...FAKE_SOCIAL_MANIFEST,
          connector_id: this.socialConnector.connector_id,
        },
      ]);
    this.channel = options.channel ?? new FakeNotificationChannel();
    this.authenticator = new FakePasskeyAuthenticator({
      rootKey: "pi-test-passkey-root",
    });
    this.actionOptions = {
      approvalTtlMs: options.approvalTtlMs,
      reconcileDelayMs: options.reconcileDelayMs,
      connectorTimeoutMs: options.connectorTimeoutMs,
      notificationMaxAttempts: options.notificationMaxAttempts,
      notificationRetryDelayMs: options.notificationRetryDelayMs,
    };
    this.workbenchOptions = {
      unlockCode: options.unlockCode ?? TEST_UNLOCK_CODE,
      sessionTtlMs: options.sessionTtlMs,
      activityLimit: options.activityLimit,
      workbenchReachability: options.workbenchReachability,
      approvalChallengeTtlMs: options.approvalChallengeTtlMs,
      hostReachability: options.hostReachability,
      resources: options.resources,
      resourcePorts: options.resourcePorts,
      mcpTransports: options.mcpTransports,
      privateSkills: options.privateSkills,
      publicProviders: options.publicProviders,
      improvementCandidates: options.improvementCandidates,
      extensionActivations: options.extensionActivations,
      extensionAcceptances: options.extensionAcceptances,
      extensionChanges: options.extensionChanges,
      emailVariants: options.emailVariants,
      cloudDrafts: options.cloudDrafts,
      declarativeMappings: options.declarativeMappings,
      courseReadCandidates: options.courseReadCandidates,
      workspacePatches: options.workspacePatches,
      mcpTransportTimeoutMs: options.mcpTransportTimeoutMs,
      webauthnVerifier: options.webauthnVerifier,
      webauthnOrigin: options.webauthnOrigin,
      webauthnRpId: options.webauthnRpId,
    };
    this.schedulerOptions = {
      profiles: options.schedulerProfiles ?? [TEST_SCHEDULER_PROFILE],
      maxOccurrencesPerTick: options.maxOccurrencesPerTick,
      maxSuggestionsPerOccurrence: options.maxSuggestionsPerOccurrence,
      maxSuggestionsPerTick: options.maxSuggestionsPerTick,
      maxCandidatesPerKind: options.maxCandidatesPerKind,
      suggestionTtlMs: options.suggestionTtlMs,
    };
    this.logLines = [];
    this.logger = new JsonLineSafeLogger({
      sink: (value) => {
        this.logLines.push(value);
      },
      now: () => this.clock.now(),
    });
    this.store = openPrivateDomainStore({
      dataRoot: this.root,
      clock: this.clock,
      logger: this.logger,
      limits: this.limits,
    });
    this.services = this.buildServices();
    this.actionCenter = this.buildActionCenter();
    this.social = this.buildSocial();
    this.scheduler = this.buildScheduler();
    this.workbench = this.buildWorkbench();
  }

  get actor(): LocalWorkbenchActor {
    return TEST_ACTOR;
  }

  get controlActor(): ControlPlaneActor {
    return TEST_CONTROL_ACTOR;
  }

  get deps() {
    return {
      store: this.store,
      clock: this.clock,
      ids: this.ids,
      logger: this.logger,
      limits: this.limits,
    };
  }

  /** 模拟进程重启：关闭并重新打开同一数据根，服务实例全部重建。 */
  reopen(): void {
    this.store.close();
    this.store = openPrivateDomainStore({
      dataRoot: this.root,
      clock: this.clock,
      logger: this.logger,
      limits: this.limits,
    });
    this.services = this.buildServices();
    this.actionCenter = this.buildActionCenter();
    this.social = this.buildSocial();
    this.scheduler = this.buildScheduler();
    this.workbench = this.buildWorkbench();
  }

  cleanup(): void {
    try {
      this.store.close();
    } catch {
      // 清理阶段不掩盖用例本身的失败。
    }
    rmSync(this.root, { recursive: true, force: true });
  }

  private buildServices(): PersonalAgentServices {
    return createServices(this.deps);
  }

  private buildScheduler(): SchedulerService {
    const options = this.schedulerOptions;
    return new SchedulerService({
      deps: this.deps,
      inbox: this.services.inbox,
      profiles: options.profiles,
      ...(options.maxOccurrencesPerTick === undefined
        ? {}
        : { maxOccurrencesPerTick: options.maxOccurrencesPerTick }),
      ...(options.maxSuggestionsPerOccurrence === undefined
        ? {}
        : { maxSuggestionsPerOccurrence: options.maxSuggestionsPerOccurrence }),
      ...(options.maxSuggestionsPerTick === undefined
        ? {}
        : { maxSuggestionsPerTick: options.maxSuggestionsPerTick }),
      ...(options.maxCandidatesPerKind === undefined
        ? {}
        : { maxCandidatesPerKind: options.maxCandidatesPerKind }),
      ...(options.suggestionTtlMs === undefined
        ? {}
        : { suggestionTtlMs: options.suggestionTtlMs }),
    });
  }

  private buildActionCenter(): ActionCenterServices {
    const options = this.actionOptions;
    return createActionCenter({
      deps: this.deps,
      connector: this.connector,
      registry: this.registry,
      channel: this.channel,
      ...(this.sourceAttachmentReader === undefined
        ? {}
        : { sourceAttachmentReader: this.sourceAttachmentReader }),
      ...(options.approvalTtlMs === undefined
        ? {}
        : { approvalTtlMs: options.approvalTtlMs }),
      ...(options.reconcileDelayMs === undefined
        ? {}
        : { reconcileDelayMs: options.reconcileDelayMs }),
      ...(options.connectorTimeoutMs === undefined
        ? {}
        : { connectorTimeoutMs: options.connectorTimeoutMs }),
      ...(options.notificationMaxAttempts === undefined
        ? {}
        : { notificationMaxAttempts: options.notificationMaxAttempts }),
      ...(options.notificationRetryDelayMs === undefined
        ? {}
        : { notificationRetryDelayMs: options.notificationRetryDelayMs }),
    });
  }

  private buildSocial(): SocialActionCenterServices {
    const options = this.actionOptions;
    return createSocialActionCenter({
      deps: this.deps,
      connector: this.socialConnector,
      registry: this.registry,
      channel: this.channel,
      ...(options.connectorTimeoutMs === undefined
        ? {}
        : { connectorTimeoutMs: options.connectorTimeoutMs }),
      ...(options.notificationMaxAttempts === undefined
        ? {}
        : { notificationMaxAttempts: options.notificationMaxAttempts }),
      ...(options.notificationRetryDelayMs === undefined
        ? {}
        : { notificationRetryDelayMs: options.notificationRetryDelayMs }),
    });
  }

  /** 测试用：替换 private Skill 边界并重建工作台，保留同一私有库与服务。 */
  applyPrivateSkills(privateSkills: PrivateSkillBoundaryService): void {
    this.workbenchOptions.privateSkills = privateSkills;
    this.workbench = this.buildWorkbench();
  }

  /** 测试用：替换 public provider 就绪声明并重建工作台。 */
  applyPublicProviders(publicProviders: PublicProviderReadinessService): void {
    this.workbenchOptions.publicProviders = publicProviders;
    this.workbench = this.buildWorkbench();
  }

  /** 测试用：替换工作区补丁日志并重建工作台。 */
  applyWorkspacePatches(workspacePatches: WorkspacePatchService): void {
    this.workbenchOptions.workspacePatches = workspacePatches;
    this.workbench = this.buildWorkbench();
  }

  /** 测试用：替换声明式映射解释器并重建工作台。 */
  applyDeclarativeMappings(declarativeMappings: DeclarativeMappingService): void {
    this.workbenchOptions.declarativeMappings = declarativeMappings;
    this.workbench = this.buildWorkbench();
  }

  /** 测试用：替换课程适配器候选台账并重建工作台。 */
  applyCourseReadCandidates(
    courseReadCandidates: CourseReadAdapterCandidateService,
  ): void {
    this.workbenchOptions.courseReadCandidates = courseReadCandidates;
    this.workbench = this.buildWorkbench();
  }

  /** 测试用：替换云草稿台账并重建工作台。 */
  applyCloudDrafts(cloudDrafts: CloudDraftService): void {
    this.workbenchOptions.cloudDrafts = cloudDrafts;
    this.workbench = this.buildWorkbench();
  }

  /** 测试用：替换邮件变体台账并重建工作台。 */
  applyEmailVariants(emailVariants: EmailVariantService): void {
    this.workbenchOptions.emailVariants = emailVariants;
    this.workbench = this.buildWorkbench();
  }

  /** 测试用：替换 C 级变更台账并重建工作台。 */
  applyExtensionChanges(extensionChanges: ExtensionChangeService): void {
    this.workbenchOptions.extensionChanges = extensionChanges;
    this.workbench = this.buildWorkbench();
  }

  /** 测试用：替换 B 级扩展验收台账并重建工作台。 */
  applyExtensionAcceptances(
    extensionAcceptances: ExtensionAcceptanceService,
  ): void {
    this.workbenchOptions.extensionAcceptances = extensionAcceptances;
    this.workbench = this.buildWorkbench();
  }

  /** 测试用：替换 A 级扩展激活台账并重建工作台。 */
  applyExtensionActivations(
    extensionActivations: ExtensionActivationService,
  ): void {
    this.workbenchOptions.extensionActivations = extensionActivations;
    this.workbench = this.buildWorkbench();
  }

  /** 测试用：替换合成改进候选服务并重建工作台。 */
  applyImprovementCandidates(
    improvementCandidates: ImprovementCandidateService,
  ): void {
    this.workbenchOptions.improvementCandidates = improvementCandidates;
    this.workbench = this.buildWorkbench();
  }

  private buildWorkbench(): WorkbenchServices {
    const options = this.workbenchOptions;
    return createWorkbenchServices({
      deps: this.deps,
      services: this.services,
      actionCenter: this.actionCenter,
      social: this.social.reactions,
      scheduler: this.scheduler,
      unlockCode: options.unlockCode,
      passkeyAuthenticator: this.authenticator,
      ...(options.sessionTtlMs === undefined
        ? {}
        : { sessionTtlMs: options.sessionTtlMs }),
      ...(options.activityLimit === undefined
        ? {}
        : { activityLimit: options.activityLimit }),
      ...(options.workbenchReachability === undefined
        ? {}
        : { workbenchReachability: options.workbenchReachability }),
      ...(options.approvalChallengeTtlMs === undefined
        ? {}
        : { approvalChallengeTtlMs: options.approvalChallengeTtlMs }),
      ...(options.hostReachability === undefined
        ? {}
        : { hostReachability: options.hostReachability }),
      ...(options.resources === undefined ? {} : { resources: options.resources }),
      ...(options.resourcePorts === undefined
        ? {}
        : { resourcePorts: options.resourcePorts }),
      ...(options.mcpTransports === undefined
        ? {}
        : { mcpTransports: options.mcpTransports }),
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
      ...(options.mcpTransportTimeoutMs === undefined
        ? {}
        : { mcpTransportTimeoutMs: options.mcpTransportTimeoutMs }),
      ...(options.webauthnVerifier === undefined
        ? {}
        : { webauthnVerifier: options.webauthnVerifier }),
      ...(options.webauthnOrigin === undefined
        ? {}
        : { webauthnOrigin: options.webauthnOrigin }),
      ...(options.webauthnRpId === undefined
        ? {}
        : { webauthnRpId: options.webauthnRpId }),
    });
  }
}

export function createHarness(options: HarnessOptions = {}): Harness {
  return new Harness(options);
}
