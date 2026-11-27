/**
 * Pi personal-agent 的手机工作台宿主。
 *
 * 持久私密库、Pi public/private profile、Tailscale 设备身份和手机 HTTPS
 * 路由在这里组成一个进程。网络监听由显式启动命令创建；默认不发现
 * 全局 Pi 配置、不连接平台账户，也不执行外部写。
 */

import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import type { Model } from "@earendil-works/pi-ai/compat";
import { z, ZodError } from "zod";
import { localMobileResults } from "./localMobileResults.js";
import { bindPersonalAgentCanvas, bindPersonalAgentCanvasCalendar, connectPersonalAgentCanvas, type PersonalAgentCanvasOptions } from "./personalAgentCanvas.js";
import { openPersonalAgentConnectionSettings } from "./personalAgentConnectionSettings.js";
import { inspectPersonalAgentReadSources } from "./personalAgentReadSourceCheck.js";
import { evaluateRehearsalDelegationRouting } from "./rehearsalDelegationRouting.js";
import { openCodexAppServerProcess, resolveCodexAppServerPaths, type CodexAppServerProcessOptions } from "../adapters/codex/appServerProcess.js";
import { localMagpieCodexSessionSearch } from "../adapters/magpie/sessionSearch.js";
import type { DelegationSnapshot } from "../application/privateDelegationAgentTools.js";
import { delegationSnapshotSources } from "../infrastructure/files/delegationSnapshotSource.js";
import { privatePdfPreview, readPrivatePdfPage } from "../adapters/documents/pdfDocument.js";
import { renderPrivatePdfReport } from "../adapters/documents/pdfReport.js";
import { renderPrivateDocxReport } from "../adapters/documents/docxReport.js";
import { readPrivateOfficeSection, readPrivateWorkbookWindow } from "../adapters/documents/officeText.js";
import { readPrivateArchive } from "../adapters/documents/zipArchive.js";
import {
  localWhisperTranscriber,
  openAiTranscriptionTranscriber,
  type LocalWhisperTransport,
} from "../adapters/http/localWhisper.js";
import { localSpeechRenderer, type LocalSpeechTransport } from "../adapters/http/localSpeech.js";
import { windowsSpeechRenderer } from "../adapters/audio/windowsSpeech.js";
import type { PrivateSpeechConfig } from "../contracts/privateAudio.js";
import { ffmpegVideoReaders } from "../adapters/documents/ffmpegVideo.js";
import type { ReadPrivateVideoAudio, ReadPrivateVideoFrame } from "../ports/privateVideo.js";
import { renderPrivateChart } from "../adapters/documents/chartPng.js";
import { renderPrivateWorkbook } from "../adapters/documents/xlsxWorkbook.js";
import { renderPrivatePresentation } from "../adapters/documents/pptxPresentation.js";
import { createPrivateChartAgentTools } from "../application/privateChartAgentTools.js";
import { createPrivateSpeechAgentTools } from "../application/privateSpeechAgentTools.js";
import { createPrivateWorkbookAgentTools } from "../application/privateWorkbookAgentTools.js";
import { createPrivatePresentationAgentTools } from "../application/privatePresentationAgentTools.js";
import { localCalendar } from "../adapters/documents/localCalendar.js";
import { calendarSuggestionWindow, createCalendarSuggestionSource, type ReadCalendarSuggestions } from "../application/calendarSuggestionSource.js";
import { evaluateDeclarativeCourseMapping } from "../application/declarativeMappingEvaluation.js";
import { createPrivateCalendarTools } from "../application/privateCalendarAgentTools.js";
import { createLocalPcFileAttachmentTools } from "../application/localPcFileAttachmentTools.js";
import { openLocalPcFile, privatePcFileSource } from "../infrastructure/files/privatePcFileSource.js";
import { saveRangedLocalOriginal } from "../infrastructure/files/saveLocalOriginal.js";
import type { McpFetch } from "@earendil-works/pi-mcp";
import { FakeEmailConnector } from "../adapters/fake/fakeEmailConnector.js";
import { FakeNotificationChannel } from "../adapters/fake/fakeNotificationChannel.js";
import { FakePasskeyAuthenticator } from "../adapters/fake/fakePasskeyAuthenticator.js";
import {
  FeishuReadConnector,
  type FeishuFetch,
} from "../adapters/feishu/feishuReadConnector.js";
import {
  authorizeFeishuReadOnly,
  restoreFeishuReadOnly,
  type FeishuOAuthSession,
} from "../adapters/feishu/feishuOAuth.js";
import { FeishuOAuthVault } from "../adapters/feishu/feishuOAuthVault.js";
import {
  FEISHU_MESSAGE_ACCOUNT_ID,
  FEISHU_MESSAGE_CONNECTOR_ID,
  FEISHU_MESSAGE_FULL_MANIFEST,
  FEISHU_MESSAGE_REPLY_MANIFEST,
  FEISHU_MESSAGE_SEND_MANIFEST,
  FeishuMessageConnector,
} from "../adapters/feishu/feishuMessageConnector.js";
import {
  createGate03HttpsServer,
  Gate03TlsError,
  loadGate03TlsMaterial,
  preflightGate03Tls,
} from "../adapters/http/gate03Https.js";
import { MagpiePublicQuota } from "../adapters/http/magpiePublicQuota.js";
import { MobilePublicModelCatalog } from "../application/mobilePublicModels.js";
import { Gate03BindError, preflightGate03Bind } from "../adapters/http/gate03BindPreflight.js";
import { Gate03TailscaleStatusError, checkGate03TailscaleStatus } from "../adapters/http/gate03TailscaleStatus.js";
import {
  createExplicitModelRuntime,
  openPiPublicSession,
  PiLaneSessionFactory,
  type PiPublicProfileOptions,
} from "../adapters/pi/factory.js";
import {
  mobileModelOptions,
  createModelDefinitionRuntime,
  supportedThinkingLevels,
  type PiPrivateModelOption,
} from "../adapters/pi/modelSettings.js";
import type { ActivatedPrivateSkills } from "../adapters/pi/privateSkills.js";
import { SMTP_SJTU_MANIFEST } from "../adapters/smtp/smtpSendConnector.js";
import { Es256WebAuthnVerifier } from "../adapters/webauthn/webAuthnVerifier.js";
import { ConnectorRegistry } from "../application/connectorRegistry.js";
import { CloudDocumentService } from "../application/cloudDocumentService.js";
import { CloudDocumentAgentService } from "../application/cloudDocumentAgentService.js";
import { ConversationReadService } from "../application/conversationReadService.js";
import { ConversationSearchService } from "../application/conversationSearchService.js";
import { AgentDelegationService } from "../application/agentDelegationService.js";
import { McpTransportService } from "../application/mcpTransportService.js";
import { LocalWorkbenchAgentService } from "../application/localWorkbenchAgentService.js";
import { PublicProviderReadinessService } from "../application/publicProviderReadiness.js";
import { buildResourceInventory } from "../application/resourceInventory.js";
import { personalAgentVoicePreflightLines } from "../application/personalAgentVoicePreflight.js";
import { PrivateCommitmentAgentService } from "../application/privateCommitmentAgentService.js";
import { PrivateConversationReplyAgentService } from "../application/privateConversationReplyAgentService.js";
import { PrivateEmailDraftAgentService } from "../application/privateEmailDraftAgentService.js";
import { PrivateEmailForwardAgentService } from "../application/privateEmailForwardAgentService.js";
import { PrivateEmailReplyAgentService } from "../application/privateEmailReplyAgentService.js";
import { PrivateFactAgentService } from "../application/privateFactAgentService.js";
import { PrivateFeishuMessageAgentService } from "../application/privateFeishuMessageAgentService.js";
import { PrivateInboxAgentService } from "../application/privateInboxAgentService.js";
import { PrivateRequestHistoryAgentService } from "../application/privateRequestHistoryAgentService.js";
import { PrivateProposalsAgentService } from "../application/privateProposalsAgentService.js";
import { PrivateReviewAgentService } from "../application/privateReviewAgentService.js";
import {
  createPersonalAgentCapabilities,
  PersonalAgentCapabilitiesService,
} from "../application/personalAgentCapabilitiesService.js";
import {
  inspectPersonalAgentSetup,
  renderPersonalAgentSetupReport,
  summarizePersonalAgentSetup,
  type PersonalAgentSetupReport,
} from "../application/personalAgentSetupReport.js";
import type { PrivateLaneToolProvider } from "../application/mobileAgentRequestService.js";
import { ProactiveSuggestionService } from "../application/proactiveSuggestionService.js";
import { pairedDeviceActor } from "../application/support.js";
import { createMessageActionCenter } from "../application/messageServices.js";
import { assertMobileTlsConfig } from "../application/mobileTlsConfig.js";
import { createPublicMcpAgentTools, createWorkbenchMcpAgentTools } from "../application/publicMcpAgentTools.js";
import { mcpTransportKey } from "../ports/mcpTransport.js";
import { ResourceActivationService } from "../application/resourceActivation.js";
import { SchedulerService } from "../application/schedulerService.js";
import { HealthImprovementService } from "../application/healthImprovementService.js";
import { AutomationService } from "../application/automationService.js";
import { ImprovementCandidateService } from "../application/improvementCandidateService.js";
import {
  createActionCenter,
  createMobileAgentRequestService,
  createMobileHttpHandler,
  createMobileServices,
  createRuntimeServices,
  createServices,
  createWorkbenchServices,
  type AgentRuntimeServices,
} from "../application/services.js";
import {
  assertTailscaleCredential,
  type TailscalePeer,
} from "../application/tailscaleDeviceCredential.js";
import { TailscaleMobileAccess } from "../application/tailscaleMobileAccess.js";
import type { AgentDelegationSafeSummary } from "../contracts/agentDelegation.js";
import {
  DEFAULT_STORE_LIMITS,
  type LocalWorkbenchActor,
} from "../contracts/common.js";
import type { DeviceRegistration } from "../contracts/entities.js";
import { AppError } from "../contracts/errors.js";
import { makeDeviceId, type DeviceId } from "../contracts/ids.js";
import { MOBILE_SECURITY_HEADERS } from "../contracts/mobileHttp.js";
import { MOBILE_AGENT_THINKING_LEVELS, type MobileAgentThinkingLevel } from "../contracts/mobile.js";
import type { ImprovementCourseMappingCheck } from "../contracts/improvement.js";
import {
  parsePersonalAgentHostConfig,
  parsePersonalAgentRehearsalConfig,
  type PersonalAgentHostConfig,
  type PersonalAgentRehearsalCodexConfig,
  type PersonalAgentRehearsalConfig,
} from "../contracts/personalAgentHost.js";
import { laneInputSchema, parseInput } from "../contracts/schemas.js";
import { requireActivePairedDevice } from "../domain/device.js";
import type { SchedulerProfile } from "../domain/scheduler.js";
import { CryptoIdGenerator } from "../infrastructure/cryptoIds.js";
import { WindowsCredentialManagerSecretStore } from "../infrastructure/credentials/windowsCredentialManagerSecretStore.js";
import {
  openPrivateDomainStore,
  openPrivateDomainStoreReadOnly,
  type SqliteDomainStore,
} from "../infrastructure/sqlite/domainStore.js";
import { SystemClock } from "../infrastructure/systemClock.js";
import {
  DelegationNotStartedError,
  type AgentDelegationRunner,
  type OpenDelegationSource,
  type SearchCodexSessions,
} from "../ports/agentDelegationRunner.js";
import type { Clock } from "../ports/clock.js";
import type { LaneRuntimeEvent, LaneToolDefinition } from "../ports/laneRunner.js";
import type { EmailAttachmentReader } from "../ports/emailReadConnector.js";
import { StoredEmailAttachmentService, type MobileEmailAttachmentSource } from "../application/storedEmailAttachmentService.js";
import { NullSafeLogger, type SafeLogger } from "../ports/logger.js";
import { createSyntheticMobileHost, listenGate03MobileHost } from "./gate03MobileHost.js";
import { createGate03VisionProbe } from "./gate03RehearsalFixtures.js";
import {
  bindPrivateMcp,
  bindPublicMcp,
  describeProjectMcpBindings,
  inventoryMcpEntries,
  LOCAL_PUBLIC_MCP_ACTOR,
  runPublicMcpCommand,
  withLocalPublicMcp,
} from "./personalAgentPublicMcp.js";
import { bindPrivateSkillFiles, describePrivateSkillFile, HostSkillError } from "./personalAgentSkillFiles.js";
import {
  readSjtuImapLaunchOptions,
  startSjtuImapRead,
  type HostSjtuImapRead,
  type SjtuImapLaunchOptions,
} from "./personalAgentImap.js";
import {
  bindSmtpAcceptance,
  readSmtpAcceptanceOptions,
  readSmtpPlanScope,
  smtpPreviewConnector,
  type SmtpAcceptanceOptions,
} from "./personalAgentSmtp.js";
import { readPasswordHidden, type HiddenInput, type HiddenOutput } from "./ttyPassword.js";

const ACTOR: LocalWorkbenchActor = {
  actor_id: "personal-agent-host",
  surface: "local_workbench",
  verified: true,
};
const LOCAL_PRIVATE_MCP_ACTOR: LocalWorkbenchActor = {
  actor_id: "personal-agent-private-mcp",
  surface: "local_workbench",
  verified: true,
};
const PROACTIVE_TICK_INTERVAL_MS = 60_000;
const PERSONAL_WATCH_PROFILE: SchedulerProfile = {
  templateId: "personal_watch",
  cadenceMs: 30 * 60_000,
  lookaheadMs: 24 * 60 * 60_000,
  waitingFollowUpMs: 24 * 60 * 60_000,
  misfireGraceMs: 15 * 60_000,
  dailySuggestionBudget: 6,
};

function privateWorkspaceId(cwd: string): string {
  const digest = createHash("sha256")
    .update(resolve(cwd), "utf8")
    .digest("hex");
  return `workspace_${digest.slice(0, 32)}`;
}

function rejected(status: number, code: string): Response {
  return Response.json(
    { error: { code } },
    { status, headers: MOBILE_SECURITY_HEADERS },
  );
}

type HostLane = "public" | "private";
type HostModelDefinition = Pick<PersonalAgentHostConfig["pi"][HostLane],
  "provider" | "model" | "models_path">;
type HostModelIssue =
  | "model_config_invalid"
  | "model_not_found"
  | "private_model_requires_loopback";
type HostPrivateModelProfile = Pick<
  PersonalAgentHostConfig["pi"]["private"],
  "provider" | "model" | "models_path" | "models" | "default_model_id"
>;

class HostModelError extends Error {
  constructor(readonly lane: HostLane, readonly code: HostModelIssue) {
    super(code);
  }
}

const publicPiSettingsSchema = z.object({
  defaultProvider: z.string().min(1).max(64).optional(),
  defaultModel: z.string().min(1).max(128).optional(),
  defaultThinkingLevel: z.enum(MOBILE_AGENT_THINKING_LEVELS).optional(),
});

function publicProfileFromSettings(profile: PersonalAgentHostConfig["pi"]["public"]): PersonalAgentHostConfig["pi"]["public"] {
  const magpieDir = profile.magpie_config_dir;
  const settingsPath = magpieDir === undefined ? profile.settings_path : join(magpieDir, "settings.json");
  if (settingsPath === undefined) return profile;
  let contents: string;
  try {
    contents = readFileSync(settingsPath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return profile;
    throw new HostModelError("public", "model_config_invalid");
  }
  try {
    const settings = publicPiSettingsSchema.parse(JSON.parse(contents));
    const { defaultProvider: provider, defaultModel: model } = settings;
    if (provider === undefined && model === undefined) return profile;
    if (provider !== undefined && model !== undefined) {
      if (magpieDir === undefined) {
        return { ...profile, provider, model, thinking_level: settings.defaultThinkingLevel ?? profile.thinking_level };
      }
      if (provider !== "magpie-personal-agent") return profile;
      return {
        ...profile,
        provider,
        model,
        thinking_level: settings.defaultThinkingLevel ?? profile.thinking_level,
        models_path: join(magpieDir, "models.json"),
        auth_path: join(magpieDir, "auth.json"),
      };
    }
  } catch {
    throw new HostModelError("public", "model_config_invalid");
  }
  throw new HostModelError("public", "model_config_invalid");
}

function privateModelDefinitions(
  profile: HostPrivateModelProfile,
): readonly {
  readonly id: string;
  readonly label: string;
  readonly model: string;
  readonly default_thinking_level: MobileAgentThinkingLevel;
}[] {
  return profile.models ?? [{
    id: "local_default",
    label: "本地默认",
    model: profile.model,
    default_thinking_level: "off",
  }];
}

function privateModelOptions(
  profile: HostPrivateModelProfile,
  runtime: ModelRuntime,
): readonly PiPrivateModelOption[] {
  return privateModelDefinitions(profile).map((definition) => {
    const model = requireModel(
      runtime,
      "private",
      { provider: profile.provider, model: definition.model, models_path: profile.models_path },
      true,
    );
    const option: PiPrivateModelOption = {
      id: definition.id,
      label: definition.label,
      model,
      default_thinking_level: definition.default_thinking_level,
    };
    if (!supportedThinkingLevels(option).includes(definition.default_thinking_level)) {
      throw new HostModelError("private", "model_config_invalid");
    }
    return option;
  });
}

function requireModel(
  runtime: ModelRuntime,
  lane: HostLane,
  profile: HostModelDefinition,
  requireLoopback: boolean,
): Model<never> {
  if (runtime.getError() !== undefined) {
    throw new HostModelError(lane, "model_config_invalid");
  }
  const model = runtime.getModel(profile.provider, profile.model);
  if (model === undefined) {
    throw new HostModelError(lane, "model_not_found");
  }
  if (requireLoopback) {
    const url = URL.parse(model.baseUrl);
    if (
      url === null ||
      (url.protocol !== "http:" && url.protocol !== "https:") ||
      !["127.0.0.1", "[::1]", "localhost"].includes(url.hostname) ||
      url.username !== "" || url.password !== ""
    ) {
      throw new HostModelError(lane, "private_model_requires_loopback");
    }
  }
  return model as unknown as Model<never>;
}

async function preflightPrivateModels(profile: HostPrivateModelProfile): Promise<void> {
  privateModelOptions(profile, await createModelDefinitionRuntime(profile.models_path));
}

/** Check the SDK's static model registry with a blank credential store. */
export async function preflightPersonalAgentModels(config: PersonalAgentHostConfig): Promise<void> {
  const profile = publicProfileFromSettings(config.pi.public);
  requireModel(await createModelDefinitionRuntime(profile.models_path), "public", profile, false);
  await preflightPrivateModels(config.pi.private);
}

/**
 * Describe the resources a host restart would assemble. This reads only host
 * config and named MCP project entries; it does not read Skill text, secrets,
 * private data or probe a connection.
 */
export function inspectConfiguredResourceInventory(input: unknown) {
  const config = parsePersonalAgentHostConfig(input);
  const publicProfile = publicProfileFromSettings(config.pi.public);
  const publicMcp = bindPublicMcp(config);
  const privateMcp = bindPrivateMcp(
    config,
    undefined,
    () => "inventory",
  );
  const privateDefault = config.pi.private.default_model_id ??
    config.pi.private.models?.[0]?.id ??
    "local_default";
  return buildResourceInventory({
    models: [
      {
        lane: "public",
        model_id: config.pi.public.profile_id,
        label: config.pi.public.label,
        provider: publicProfile.provider,
        default: true,
        default_thinking_level: publicProfile.thinking_level,
      },
      ...(config.pi.private.models ?? [{
        id: "local_default",
        label: "本地默认",
        model: config.pi.private.model,
        default_thinking_level: "off" as const,
      }]).map((model) => ({
        lane: "private" as const,
        model_id: model.id,
        label: model.label,
        provider: config.pi.private.provider,
        default: model.id === privateDefault,
        default_thinking_level: model.default_thinking_level,
      })),
    ],
    ...(config.public_quota === undefined
      ? {}
      : { quota: { provider: config.public_quota.provider } }),
    mcp: inventoryMcpEntries(publicMcp, privateMcp),
    private_skills: (config.private_skill_files ?? []).map((entry) => ({
      resource_id: entry.resource_id,
      version: entry.version,
      file_count: 1,
    })),
  });
}

export async function preflightPersonalAgentRehearsal(
  config: PersonalAgentRehearsalConfig,
  options: {
    readonly readBindSnapshot?: Parameters<typeof preflightGate03Bind>[1];
    readonly readTailscaleStatus?: Parameters<typeof checkGate03TailscaleStatus>[2];
  } = {},
): Promise<{ readonly phone_online: boolean }> {
  const mobile = assertMobileTlsConfig(config.mobile);
  preflightGate03Bind(mobile, options.readBindSnapshot);
  preflightGate03Tls(mobile);
  if (config.codex_delegation !== undefined) {
    const delegation = bindRehearsalCodex(config.codex_delegation);
    await resolveCodexAppServerPaths(delegation.processOptions);
  }
  await preflightPrivateModels(config.pi.private);
  return checkGate03TailscaleStatus(mobile, config.tailscale, options.readTailscaleStatus);
}

function configuredSpeechRenderer(config: PrivateSpeechConfig | undefined, transport?: LocalSpeechTransport) {
  if (config === undefined) return undefined;
  return "engine" in config ? windowsSpeechRenderer(config) : localSpeechRenderer(config, transport);
}

function bindRehearsalCodex(config: PersonalAgentRehearsalCodexConfig) {
  const snapshotRoots = new Map(config.snapshots.map(({ snapshot_id, root }) => [snapshot_id, root]));
  const sources = delegationSnapshotSources(snapshotRoots);
  const snapshots: readonly DelegationSnapshot[] = config.snapshots.map(({ snapshot_id, snapshot_label, files }) => ({
    snapshot_id, snapshot_label, files: sources.bindFiles(snapshot_id, files),
  }));
  const processOptions: CodexAppServerProcessOptions = {
    executable: config.executable,
    profileDirectory: config.profile_directory,
    workingDirectory: config.working_directory,
    profileId: config.profile_id,
    permissionProfile: config.permission_profile,
    snapshotRoots,
  };
  const searchCodexSessions = config.magpie_sessions_endpoint === undefined ? undefined
    : localMagpieCodexSessionSearch(config.magpie_sessions_endpoint, config.magpie_sessions_timeout_ms);
  return {
    processOptions, snapshots, openSource: sources.openSource,
    ...(searchCodexSessions === undefined ? {} : { searchCodexSessions }),
  };
}

export async function checkPersonalAgentRehearsalCodex(
  config: Pick<PersonalAgentRehearsalConfig, "codex_delegation">, snapshotId: string, model: string,
): Promise<void> {
  if (config.codex_delegation === undefined) throw new AppError("invalid_request");
  const { processOptions } = bindRehearsalCodex(config.codex_delegation);
  if (!processOptions.snapshotRoots.has(snapshotId)) throw new AppError("scope_denied");
  const worker = await openCodexAppServerProcess(processOptions);
  try {
    await worker.runner.checkSnapshot(snapshotId, model);
  } finally {
    await worker.close();
  }
}

export async function createPersonalAgentRehearsal(
  config: PersonalAgentRehearsalConfig,
  options: {
    readonly runtime?: ModelRuntime;
    readonly clock?: Clock;
    readonly calendarProposal?: boolean;
  } = {},
): Promise<ReturnType<typeof createSyntheticMobileHost>> {
  const codex = config.codex_delegation === undefined ? undefined : bindRehearsalCodex(config.codex_delegation);
  const profile = config.pi.private;
  const runtime = options.runtime ?? await createExplicitModelRuntime(profile);
  const modelOptions = privateModelOptions(profile, runtime);
  const transcribeVoice = config.private_voice_transcription === undefined
    ? config.private_audio === undefined ? undefined : localWhisperTranscriber(config.private_audio.endpoint)
    : openAiTranscriptionTranscriber(config.private_voice_transcription);
  const renderPrivateSpeech = configuredSpeechRenderer(config.private_speech);
  const rehearsal = { scheduleImage: await renderPrivateChart({
    title: "GATE-03 合成排期", unit: "北京时间（时）",
    points: [{ label: "周五（原）", value: 16 }, { label: "周六（新）", value: 18 }],
  }) };
  const worker = codex === undefined ? undefined : await openCodexAppServerProcess(codex.processOptions);
  try {
    const host = createSyntheticMobileHost(config.mobile, options.clock ?? new SystemClock(), {
      tailscalePeer: config.tailscale.peer,
      ...(config.private_audio === undefined ? {} : {
        transcribePrivateAudio: localWhisperTranscriber(config.private_audio.endpoint),
      }),
      ...(transcribeVoice === undefined ? {} : { transcribeVoice }),
      ...(renderPrivateSpeech === undefined ? {} : { renderPrivateSpeech }),
      ...(config.private_video === undefined ? {} : { ffmpegPath: config.private_video.ffmpeg_path }),
      workspaceSearchFixture: "GATE-03 联合验收记录：项目说明的提交时间从周五改到周六。",
      rehearsal,
      calendarProposal: options.calendarProposal === true,
      scenario: "unknown-after-send",
      laneSessions: (root) => createRehearsalPiSessions(root, profile, runtime, modelOptions),
      ...(codex === undefined || worker === undefined ? {} : {
        delegation: {
          runners: [worker.runner],
          snapshots: codex.snapshots,
          openSource: codex.openSource,
          ...(codex.searchCodexSessions === undefined ? {} : { searchCodexSessions: codex.searchCodexSessions }),
        },
      }),
    });
    if (worker === undefined) return host;
    let closing: Promise<void> | undefined;
    return {
      ...host,
      close: () => closing ??= (async () => {
        host.stopAccepting();
        try { await worker.close(); }
        finally { await host.close(); }
      })(),
    };
  } catch (error) {
    await worker?.close();
    throw error;
  }
}

function createRehearsalPiSessions(
  root: string, profile: PersonalAgentRehearsalConfig["pi"]["private"],
  runtime: ModelRuntime, modelOptions: readonly PiPrivateModelOption[],
): PiLaneSessionFactory {
  const defaultModelId = profile.default_model_id ?? modelOptions[0]?.id;
  const model = modelOptions.find(({ id }) => id === defaultModelId)?.model;
  if (model === undefined) throw new HostModelError("private", "model_config_invalid");
  const agentDir = join(root, "agent");
  mkdirSync(agentDir);
  return new PiLaneSessionFactory({
    public: {
      profile_id: "gate03-rehearsal-public", cwd: root, agent_dir: agentDir,
      session_dir: join(root, "sessions"), runtime, model, tool_profile: "chat-only",
    },
    private: {
      profile_id: profile.profile_id, cwd: root, agent_dir: agentDir,
      runtime, model, model_options: modelOptions, default_model_id: defaultModelId,
      local_provider_id: profile.provider,
    },
  });
}

function selectRehearsalModel(
  profile: PersonalAgentRehearsalConfig["pi"]["private"],
  models: readonly PiPrivateModelOption[],
  requestedId?: string,
): PiPrivateModelOption {
  const id = requestedId ?? profile.default_model_id ?? models[0]?.id;
  const selected = models.find(({ id: modelId }) => modelId === id);
  if (selected === undefined) throw new AppError("invalid_request", "请选择演练配置中登记的模型选项。");
  return selected;
}

export async function verifyPersonalAgentRehearsalRouting(
  config: PersonalAgentRehearsalConfig,
  options: {
    readonly modelId?: string | undefined;
    readonly thinkingLevel?: MobileAgentThinkingLevel | undefined;
    readonly caseIds?: readonly string[];
    readonly runtime?: ModelRuntime;
  } = {},
) {
  const profile = config.pi.private;
  const runtime = options.runtime ?? await createExplicitModelRuntime(profile);
  const modelOptions = privateModelOptions(profile, runtime);
  const selected = selectRehearsalModel(profile, modelOptions, options.modelId);
  const thinkingLevel = options.thinkingLevel ?? selected.default_thinking_level;
  if (!supportedThinkingLevels(selected).includes(thinkingLevel)) {
    throw new AppError("invalid_request", "所选模型不支持这个推理强度。");
  }
  const parent = realpathSync(tmpdir());
  const prefix = "pi-routing-rehearsal-";
  const root = mkdtempSync(join(parent, prefix));
  try {
    const sessionFactory = createRehearsalPiSessions(root, profile, runtime, modelOptions);
    return await evaluateRehearsalDelegationRouting(sessionFactory, {
      model_id: selected.id, thinking_level: thinkingLevel,
    }, options.caseIds);
  } finally {
    const actual = realpathSync(root);
    if (dirname(actual) !== parent || !basename(actual).startsWith(prefix) || actual !== root) {
      throw new Error("Unexpected routing rehearsal directory");
    }
    rmSync(actual, { recursive: true, force: true });
  }
}

/** Run only when explicitly selected for a synthetic model verification. */
export async function verifyPersonalAgentRehearsalModel(
  config: PersonalAgentRehearsalConfig,
  options: {
    readonly modelId?: string | undefined;
    readonly runtime?: ModelRuntime;
    readonly signal?: AbortSignal;
    readonly verifyImage?: boolean;
  } = {},
) {
  const profile = config.pi.private;
  const runtime = options.runtime ?? await createExplicitModelRuntime(profile);
  const modelOptions = privateModelOptions(profile, runtime);
  const selected = selectRehearsalModel(profile, modelOptions, options.modelId);
  if (options.verifyImage && !selected.model.input.includes("image")) {
    throw new AppError("invalid_request", "请选择支持图片输入的演练模型。");
  }
  const vision = options.verifyImage ? await createGate03VisionProbe() : undefined;
  const prompt = vision === undefined
    ? "This is a synthetic connectivity check. Reply with GATE03-PI-OK."
    : "Read the eight squares from left to right. Write 1 for blue and 0 for yellow. Reply with only the eight digits, without spaces.";
  const settings = { model_id: selected.id, thinking_level: selected.default_thinking_level };
  const root = mkdtempSync(join(tmpdir(), "pi-gate03-model-"));
  try {
    const session = await createRehearsalPiSessions(root, profile, runtime, modelOptions).openPrivate({ model_settings: settings });
    const signal = options.signal ?? AbortSignal.timeout(60_000);
    let aborting: Promise<void> | undefined;
    const stop = () => { aborting = session.abort().catch(() => undefined); };
    signal.addEventListener("abort", stop, { once: true });
    let firstDeltaMs: number | undefined;
    const started = performance.now();
    const unsubscribe = session.subscribe((event) => {
      if (event.type === "delta" && event.delta.trim() !== "") firstDeltaMs ??= Math.round(performance.now() - started);
    });
    try {
      if (signal.aborted) throw new AppError("deadline_exceeded");
      try {
        await session.prompt(prompt, vision === undefined ? undefined : [vision.image]);
      } catch (error) {
        if (!signal.aborted) throw error;
      }
      if (signal.aborted) throw new AppError("deadline_exceeded");
      const response = session.getCommittedText();
      const matched = vision === undefined ? response?.includes("GATE03-PI-OK") : response?.trim() === vision.answer;
      if (firstDeltaMs === undefined || !matched) {
        throw new AppError("local_model_unavailable", "Pi 未返回完整的合成验证答复。");
      }
      return {
        ...settings, first_delta_ms: firstDeltaMs, total_ms: Math.round(performance.now() - started),
        ...(vision === undefined ? {} : { image_verified: true as const }),
      };
    } finally {
      unsubscribe();
      signal.removeEventListener("abort", stop);
      await aborting;
      await session.dispose();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function publicProfileOptions(
  profile: PersonalAgentHostConfig["pi"]["public"],
  runtime: ModelRuntime,
  model: Model<never>,
): PiPublicProfileOptions {
  const {
    profile_id,
    cwd,
    agent_dir,
    session_dir,
    tool_profile,
    workspace_root,
    thinking_level,
  } = profile;
  const base = {
    profile_id,
    cwd,
    agent_dir,
    session_dir,
    runtime,
    model,
    thinking_level,
  };
  if (tool_profile === "chat-only") return { ...base, tool_profile };
  if (workspace_root === undefined) throw new Error("public workspace is required");
  return { ...base, tool_profile, workspace_root };
}

/** Run an explicitly public request without constructing the private or mobile Pi runtime. */
export async function runPublicChat(
  config: PersonalAgentHostConfig,
  input: string,
  options: {
    readonly sessionId?: string | undefined;
    readonly runtime?: ModelRuntime | undefined;
    readonly fetch?: McpFetch | undefined;
    readonly onEvent?: ((event: Extract<LaneRuntimeEvent, { type: "delta" | "usage" }>) => void) | undefined;
  } = {},
) {
  const parsed = parseInput(laneInputSchema.pick({ input: true, session_id: true }), {
    input,
    ...(options.sessionId === undefined ? {} : { session_id: options.sessionId }),
  });
  const profile = publicProfileFromSettings(config.pi.public);
  const runtime = options.runtime ?? await createExplicitModelRuntime(profile);
  const model = requireModel(runtime, "public", profile, false);
  for (const directory of [profile.cwd, profile.agent_dir, profile.session_dir]) {
    mkdirSync(directory, { recursive: true });
  }
  const run = async (tools: readonly LaneToolDefinition[]) => {
    const session = await openPiPublicSession(publicProfileOptions(profile, runtime, model), parsed, tools);
    const onEvent = options.onEvent;
    const unsubscribe = onEvent === undefined ? undefined : session.subscribe((event) => {
      if (event.type === "delta" || event.type === "usage") onEvent(event);
    });
    try {
      await session.prompt(parsed.input);
      return { session_id: session.session_ref, text: session.getCommittedText() ?? "" };
    } finally {
      unsubscribe?.();
      await session.dispose();
    }
  };
  if (!config.public_mcp?.length) return run([]);
  return withLocalPublicMcp(config, options.fetch, ({ resources, activations, transports }) =>
    run(createPublicMcpAgentTools(LOCAL_PUBLIC_MCP_ACTOR, resources, activations, transports)),
  );
}

function createProfileDirectories(config: PersonalAgentHostConfig): void {
  for (const directory of [
    config.data_root,
    config.pi.public.cwd,
    config.pi.public.agent_dir,
    config.pi.public.session_dir,
    config.pi.private.cwd,
    config.pi.private.agent_dir,
  ]) {
    mkdirSync(directory, { recursive: true });
  }
}

function matchingActiveDevice(
  store: SqliteDomainStore,
  origin: string,
  peer: TailscalePeer,
  requestedDeviceId?: DeviceId,
): DeviceRegistration | undefined {
  return store.read((tx) => {
    if (requestedDeviceId !== undefined) {
      const device = requireActivePairedDevice(tx.findDevice(requestedDeviceId));
      assertTailscaleCredential(tx, device, origin, peer);
      return device;
    }
    const matches = tx.listDevices().filter((device) => {
      try {
        requireActivePairedDevice(device);
        assertTailscaleCredential(tx, device, origin, peer);
        return true;
      } catch {
        return false;
      }
    });
    if (matches.length > 1) {
      throw new Error("Multiple Tailscale devices match; set tailscale.device_id");
    }
    return matches[0];
  });
}

export function runMobileResultsCommand(config: PersonalAgentHostConfig, args: readonly string[]): unknown {
  const store = openPrivateDomainStoreReadOnly({ dataRoot: config.data_root, logger: new NullSafeLogger() });
  try {
    const device = matchingActiveDevice(
      store,
      config.mobile.origin,
      config.tailscale.peer,
      config.tailscale.device_id === undefined ? undefined : makeDeviceId(config.tailscale.device_id),
    );
    if (device === undefined) throw new AppError("precondition_failed", "工作台尚未找到配对手机");
    return localMobileResults(store, pairedDeviceActor(device.device_id), args);
  } finally {
    store.close();
  }
}

function withConfiguredImprovementWorkspace<T>(
  config: PersonalAgentHostConfig,
  request: unknown,
  clock: Clock,
  use: (service: ImprovementCandidateService) => T,
): T {
  const logger = new NullSafeLogger();
  const store = openPrivateDomainStore({
    dataRoot: config.data_root,
    clock,
    logger,
    limits: DEFAULT_STORE_LIMITS,
  });
  try {
    const service = new ImprovementCandidateService({
      store,
      clock,
      ids: new CryptoIdGenerator(),
      logger,
      limits: DEFAULT_STORE_LIMITS,
    }, request);
    return use(service);
  } finally {
    store.close();
  }
}

export function recordConfiguredCourseMappingCheck(
  config: PersonalAgentHostConfig,
  request: unknown,
  candidateId: string,
  bytes: Uint8Array,
  clock: Clock = new SystemClock(),
): ImprovementCourseMappingCheck {
  return withConfiguredImprovementWorkspace(config, request, clock,
    (service) => service.recordCourseMappingCheck(ACTOR, { candidate_id: candidateId }, bytes));
}

export function stageConfiguredCourseMapping(
  config: PersonalAgentHostConfig,
  request: unknown,
  candidateId: string,
  revision: number,
  bytes: Uint8Array,
  clock: Clock = new SystemClock(),
) {
  return withConfiguredImprovementWorkspace(config, request, clock,
    (service) => service.stageCourseMapping(ACTOR, { candidate_id: candidateId, revision }, bytes));
}

export interface PersonalAgentHostOptions {
  readonly clock?: Clock | undefined;
  readonly logger?: SafeLogger | undefined;
  /** 启动前已经完成的只读检查；只向已配对手机投影安全摘要。 */
  readonly setupReport?: PersonalAgentSetupReport | undefined;
  /** Substitute the local credential store and fixed Canvas transport for synthetic tests. */
  readonly canvas?: PersonalAgentCanvasOptions | undefined;
  /** 测试注入真实 Pi SDK runtime 与 faux provider；缺省按配置创建。 */
  readonly runtimes?: {
    readonly public: ModelRuntime;
    readonly private: ModelRuntime;
  } | undefined;
  /** Inject a verified executor in synthetic tests; normal startup uses codex_delegation. */
  readonly delegation?: {
    readonly runners: readonly AgentDelegationRunner[];
    readonly snapshots: readonly DelegationSnapshot[];
    readonly openSource: OpenDelegationSource;
    readonly searchCodexSessions?: SearchCodexSessions | undefined;
  } | undefined;
  /** Additional private tools supplied by an embedding host or synthetic test. */
  readonly privateToolProviders?: readonly PrivateLaneToolProvider[] | undefined;
  /** Synthetic HTTP transport for the configured public quota snapshot. */
  readonly publicQuotaFetch?: typeof fetch | undefined;
  readonly localWhisperTransport?: LocalWhisperTransport | undefined;
  readonly openAiTranscriptionTransport?: LocalWhisperTransport | undefined;
  readonly localSpeechTransport?: LocalSpeechTransport | undefined;
  readonly readPrivateVideoFrame?: ReadPrivateVideoFrame | undefined;
  readonly readPrivateVideoAudio?: ReadPrivateVideoAudio | undefined;
  /** Synthetic or explicitly selected fetch for host-configured public MCP. */
  readonly publicMcp?: {
    readonly fetch?: McpFetch | undefined;
  } | undefined;
  /** Resolve only the explicitly configured quota token variable. */
  readonly readEnvironment?: ((name: string) => string | undefined) | undefined;
  /** Synthetic or explicitly selected fetch for host-configured private MCP. */
  readonly privateMcp?: {
    readonly fetch?: McpFetch | undefined;
    /** Resolve only explicitly named secret variables; tests inject a synthetic map. */
    readonly readSecret?: ((name: string) => string | undefined) | undefined;
  } | undefined;
  /** 只开放已经由本机点名的单封 SMTP 预览。日常宿主缺省不启用。 */
  readonly smtpAcceptance?: SmtpAcceptanceOptions | undefined;
  readonly smtpPreview?: boolean | undefined;
  /** 仅用于用户明确要求随回复或转发原附件的单附件读取。 */
  readonly sourceAttachmentReader?: EmailAttachmentReader | undefined;
  /** 单独启用一份已授权邮箱的手机原附件下载。 */
  readonly mobileEmailAttachmentSource?: MobileEmailAttachmentSource | undefined;
  /** 前台会话中导入一个指定的 SJTU IMAP 窗口并按需下载原附件。 */
  readonly sjtuImapRead?: SjtuImapLaunchOptions | undefined;
  /** 宿主已核验并显式启用的 private Skill；缺省保持空资源面。 */
  readonly privateSkills?: ActivatedPrivateSkills | undefined;
  /** 只在调用方显式提供已授权飞书账户时开放资料读取入口。 */
  readonly feishu?: {
    readonly expected_account_id: string;
    readonly access_token?: (() => string | Promise<string>) | undefined;
    /**
     * 已完成的 OAuth 会话；访问令牌每次按需读取，刷新后两个连接器都会
     * 自动使用新值。会话与直接 token provider 二选一。
     */
    readonly oauth?: FeishuOAuthSession | undefined;
    /**
     * 可选的应用 tenant token；只用于按需读取指定消息图片或文件。
     * 缺省时消息元数据仍可读，原件入口失败关闭。
     */
    readonly resource_access_token?: (() => string | Promise<string>) | undefined;
    readonly fetchImpl?: FeishuFetch | undefined;
    /** 显式开放已批准的单条飞书群聊文本回复；默认关闭。 */
    readonly message_reply?: boolean | undefined;
    /** 显式开放已批准的飞书群聊普通文本发送；默认关闭。 */
    readonly message_send?: boolean | undefined;
  } | undefined;
}

export interface PersonalAgentHost {
  readonly config: PersonalAgentHostConfig;
  readonly deviceId: DeviceId;
  readonly handle: (
    request: Request,
    peer?: TailscalePeer,
  ) => Promise<Response>;
  readonly runProactiveCycle: () => Promise<void>;
  /** Host-only acceptance receipt; never exposed through the mobile HTTP handler. */
  readonly delegationSummary: () => readonly AgentDelegationSafeSummary[];
  readonly start: () => Promise<{ readonly origin: string }>;
  readonly close: () => Promise<void>;
}

export async function createPersonalAgentHost(
  input: unknown,
  options: PersonalAgentHostOptions = {},
): Promise<PersonalAgentHost> {
  if (options.smtpPreview && options.smtpAcceptance !== undefined) {
    throw new AppError("invalid_request", "请选择 SMTP 预览或单封验收模式");
  }
  if (options.sjtuImapRead !== undefined && options.mobileEmailAttachmentSource !== undefined) {
    throw new AppError("invalid_request", "请选择一个工作台原邮件附件来源");
  }
  if (options.sjtuImapRead !== undefined && options.smtpAcceptance !== undefined) {
    throw new AppError("invalid_request", "单封 SMTP 验收使用已准备的预览");
  }
  const parsed = parsePersonalAgentHostConfig(input);
  const config: PersonalAgentHostConfig = Object.freeze({
    ...parsed,
    mobile: assertMobileTlsConfig(parsed.mobile),
    pi: { ...parsed.pi, public: publicProfileFromSettings(parsed.pi.public) },
  });
  const configuredCodex = options.delegation === undefined && config.codex_delegation !== undefined
    ? bindRehearsalCodex(config.codex_delegation)
    : undefined;
  const publicMcp = bindPublicMcp(config, options.publicMcp?.fetch);
  const privateMcp = bindPrivateMcp(
    config,
    options.privateMcp?.fetch,
    options.privateMcp?.readSecret,
  );
  if (options.privateSkills !== undefined && config.private_skill_files?.length) {
    throw new HostSkillError("invalid_request", "只可通过一种宿主配置入口启用私密 Skill");
  }
  const privateSkills = options.privateSkills ?? await bindPrivateSkillFiles(config.private_skill_files);
  const publicQuota = config.public_quota === undefined
    ? undefined
    : new MagpiePublicQuota({
        gatewayOrigin: config.public_quota.gateway_origin,
        provider: config.public_quota.provider,
        profileProvider: config.pi.public.provider,
        ...(options.publicQuotaFetch === undefined
          ? {}
          : { fetchImpl: options.publicQuotaFetch }),
        ...(config.public_quota.token_env === undefined
          ? {}
          : {
              secretRequired: true,
              readSecret: () => (
                options.readEnvironment ?? ((name: string) => process.env[name])
              )(config.public_quota!.token_env!),
            }),
        now: () => new Date((options.clock ?? new SystemClock()).now()),
      });
  const runtimes = options.runtimes ?? {
    public: await createExplicitModelRuntime(config.pi.public),
    private: await createExplicitModelRuntime(config.pi.private),
  };
  const publicModel = requireModel(runtimes.public, "public", config.pi.public, false);
  const publicModelOption = {
    id: "public_default",
    label: config.pi.public.label,
    model: publicModel,
    default_thinking_level: config.pi.public.thinking_level,
  };
  if (!supportedThinkingLevels(publicModelOption).includes(
    config.pi.public.thinking_level,
  )) {
    throw new HostModelError("public", "model_config_invalid");
  }
  const publicMobileModels = mobileModelOptions([publicModelOption])[0];
  if (publicMobileModels === undefined) {
    throw new HostModelError("public", "model_config_invalid");
  }
  const modelOptions = privateModelOptions(config.pi.private, runtimes.private);
  const privateDefaultModelId =
    config.pi.private.default_model_id ?? modelOptions[0]?.id;
  const privateModel = modelOptions.find(
    ({ id }) => id === privateDefaultModelId,
  )?.model;
  if (privateModel === undefined) {
    throw new HostModelError("private", "model_config_invalid");
  }
  createProfileDirectories(config);

  const clock = options.clock ?? new SystemClock();
  const logger = options.logger ?? new NullSafeLogger();
  const store = openPrivateDomainStore({
    dataRoot: config.data_root,
    clock,
    logger,
  });
  let agentRuntime: AgentRuntimeServices | undefined;
  let codexWorker: Awaited<ReturnType<typeof openCodexAppServerProcess>> | undefined;
  let imapRead: HostSjtuImapRead | undefined;
  let server: ReturnType<typeof createGate03HttpsServer> | undefined;
  let accepting = true;
  let closing: Promise<void> | undefined;
  let proactiveTimer: NodeJS.Timeout | undefined;
  let proactiveTick: Promise<void> | undefined;
  let proactiveWork: Promise<void> | undefined;
  const pending = new Set<Promise<Response>>();

  try {
    const deps = {
      store,
      clock,
      ids: new CryptoIdGenerator(),
      logger,
      limits: DEFAULT_STORE_LIMITS,
    };
    if (configuredCodex !== undefined) {
      codexWorker = await openCodexAppServerProcess(configuredCodex.processOptions);
    }
    const delegationBinding = options.delegation ??
      (configuredCodex === undefined || codexWorker === undefined
        ? undefined
        : {
            runners: [codexWorker.runner],
            snapshots: configuredCodex.snapshots,
            openSource: configuredCodex.openSource,
            ...(configuredCodex.searchCodexSessions === undefined
              ? {}
              : { searchCodexSessions: configuredCodex.searchCodexSessions }),
          });
    const delegation = delegationBinding === undefined
      ? undefined
      : {
          service: new AgentDelegationService(
            deps,
            delegationBinding.runners,
            delegationBinding.searchCodexSessions,
          ),
          snapshots: delegationBinding.snapshots,
          openSource: delegationBinding.openSource,
        };
    const canvas = config.canvas_read === true
      ? options.canvas ?? { secrets: new WindowsCredentialManagerSecretStore() }
      : undefined;
    const courseTools = canvas === undefined ? undefined : bindPersonalAgentCanvas(deps, canvas);
    const privateMcpActivations = new ResourceActivationService(
      deps,
      privateMcp.resources,
      "private",
    );
    const privateMcpTransports = new McpTransportService(
      deps,
      privateMcp.resources,
      privateMcp.mcpTransports,
      privateMcpActivations,
      { lane: "private" },
    );
    for (const { entry } of privateMcp.bindings) {
      const current = privateMcpActivations.findCurrent(
        "mcp_server",
        entry.resource_id,
      );
      privateMcpActivations.activate(LOCAL_PRIVATE_MCP_ACTOR, {
        kind: "mcp_server",
        resource_id: entry.resource_id,
        version: entry.version,
        content_digest: entry.content_digest,
        expected_generation: current?.generation ?? 0,
      });
    }
    const services = createServices(deps);
    if (options.sjtuImapRead !== undefined) {
      imapRead = await startSjtuImapRead(deps, services.inbox, ACTOR, config.data_root, options.sjtuImapRead, options.smtpPreview);
    }
    const sourceAttachmentReader = options.smtpPreview && imapRead !== undefined
      ? imapRead.attachmentSource.connector
      : options.sourceAttachmentReader;
    const smtp = options.smtpAcceptance;
    const email = smtp === undefined ? undefined : await bindSmtpAcceptance(store, smtp, clock.now());
    const actionCenter = createActionCenter({
      deps,
      connector: email ?? (options.smtpPreview ? smtpPreviewConnector : new FakeEmailConnector()),
      ...(sourceAttachmentReader === undefined ? {} : { sourceAttachmentReader }),
      registry: new ConnectorRegistry(email === undefined ? [] : [SMTP_SJTU_MANIFEST]),
      channel: new FakeNotificationChannel(),
      ...(smtp === undefined ? {} : {
        dispatchScope: { plan_id: smtp.plan_id, payload_digest: smtp.payload_digest },
        connectorTimeoutMs: 90_000,
      }),
    });
    const feishu = options.feishu === undefined
      ? undefined
      : new FeishuReadConnector({
          expectedAccountId: options.feishu.expected_account_id,
          accessToken: feishuAccessToken(options.feishu),
          ...(options.feishu.resource_access_token === undefined
            ? {}
            : { resourceAccessToken: options.feishu.resource_access_token }),
          ...(options.feishu.fetchImpl === undefined
            ? {}
            : { fetchImpl: options.feishu.fetchImpl }),
          now: () => clock.now(),
        });
    const feishuMessageSendEnabled = options.feishu?.message_send === true;
    const feishuMessageReplyEnabled = options.feishu?.message_reply === true;
    const feishuMessageManifest = feishuMessageSendEnabled &&
        feishuMessageReplyEnabled
      ? FEISHU_MESSAGE_FULL_MANIFEST
      : feishuMessageSendEnabled
        ? FEISHU_MESSAGE_SEND_MANIFEST
        : FEISHU_MESSAGE_REPLY_MANIFEST;
    const feishuMessages = feishuMessageSendEnabled || feishuMessageReplyEnabled
      ? createMessageActionCenter({
          deps,
          connector: new FeishuMessageConnector({
            expectedAccountId: options.feishu.expected_account_id,
            accessToken: feishuAccessToken(options.feishu),
            ...(options.feishu.fetchImpl === undefined
              ? {}
              : { fetchImpl: options.feishu.fetchImpl }),
          }),
          registry: new ConnectorRegistry([feishuMessageManifest]),
          channel: new FakeNotificationChannel(),
        })
      : undefined;
    if (feishuMessages !== undefined && options.feishu !== undefined) {
      feishuMessages.accounts.ensureVerified(ACTOR, {
        account_id: FEISHU_MESSAGE_ACCOUNT_ID,
        subject: options.feishu.expected_account_id,
        connector_id: FEISHU_MESSAGE_CONNECTOR_ID,
      });
    }
    const unlockCode = randomBytes(32).toString("base64url");
    const calendarConfig = config.private_calendar;
    const calendarOnlyResearch = config.proactive_research_scope === "calendar_only";
    const canvasCalendar = canvas !== undefined && calendarConfig !== undefined && "source" in calendarConfig
      ? bindPersonalAgentCanvasCalendar(deps, canvas)
      : undefined;
    const calendarSource = calendarConfig !== undefined && "path" in calendarConfig
      ? localCalendar(calendarConfig.path)
      : canvasCalendar;
    const calendarLookaheadDays = calendarConfig !== undefined && "lookahead_days" in calendarConfig
      ? calendarConfig.lookahead_days
      : 1;
    const readCalendarSuggestions = calendarConfig?.suggest_upcoming && calendarSource !== undefined
      ? createCalendarSuggestionSource(
          calendarSource.readOccurrences,
          "path" in calendarConfig ? calendarConfig.path : "canvas-oc-sjtu",
          calendarConfig.time_zone,
          calendarLookaheadDays,
        )
      : undefined;
    const calendarSuggestions: ReadCalendarSuggestions | undefined = readCalendarSuggestions === undefined
      ? undefined
      : (now, tx) => canvasCalendar?.canUseSnapshot(tx) === false ? undefined : readCalendarSuggestions(now);
    const scheduler = new SchedulerService({
      deps,
      inbox: services.inbox,
      profiles: [PERSONAL_WATCH_PROFILE],
      ...(calendarSuggestions === undefined ? {} : {
        calendar: { templateId: PERSONAL_WATCH_PROFILE.templateId, read: calendarSuggestions, only: calendarOnlyResearch },
      }),
    });
    const personalWatch = store.read((tx) => tx.listAutomationPolicies().find(
      (policy) => policy.template_id === PERSONAL_WATCH_PROFILE.templateId,
    )) ?? new AutomationService(deps).register(ACTOR, {
      template_id: PERSONAL_WATCH_PROFILE.templateId,
      account_ids: [],
    });
    const healthImprovements = new HealthImprovementService({
      deps,
      policyId: personalWatch.policy_id,
    });
    const workbenchServices = createWorkbenchServices({
      deps,
      services,
      actionCenter,
      resources: publicMcp.resources,
      mcpTransports: publicMcp.mcpTransports,
      ...(feishuMessages === undefined
        ? {}
        : { message: feishuMessages.messages }),
      unlockCode,
      scheduler,
      publicProviders: new PublicProviderReadinessService(
        deps,
        [{
          profile_id: config.pi.public.profile_id,
          provider: config.pi.public.provider,
          model_id: config.pi.public.model,
          auth_path: config.pi.public.auth_path,
          models_path: config.pi.public.models_path,
          tool_profile: config.pi.public.tool_profile,
          ...(config.pi.public.workspace_root === undefined
            ? {}
            : { workspace_root: config.pi.public.workspace_root }),
        }],
        publicQuota,
      ),
      passkeyAuthenticator: new FakePasskeyAuthenticator({ rootKey: unlockCode }),
      webauthnVerifier: new Es256WebAuthnVerifier(),
      webauthnOrigin: config.mobile.origin,
      webauthnRpId: config.mobile.rp_id,
    });
    await workbenchServices.workbench.refreshPublicProviderQuota();
    const cloudDocuments = feishu === undefined
      ? undefined
      : new CloudDocumentService(
          deps,
          feishu.documents,
          services.inbox,
        );
    const conversationReplyBinding =
      feishuMessages === undefined ||
        options.feishu === undefined ||
        !feishuMessageReplyEnabled
        ? undefined
        : {
            source_account_id: options.feishu.expected_account_id,
            message_account_id: FEISHU_MESSAGE_ACCOUNT_ID,
            planner: feishuMessages.messages,
          };
    const conversationMessageBinding =
      feishuMessages === undefined ||
        options.feishu === undefined ||
        !feishuMessageSendEnabled
        ? undefined
        : {
            source_account_id: options.feishu.expected_account_id,
            message_account_id: FEISHU_MESSAGE_ACCOUNT_ID,
            planner: feishuMessages.messages,
          };
    const conversations = feishu === undefined
      ? undefined
      : new ConversationReadService(
          deps,
          feishu.conversations,
          services.inbox,
          conversationReplyBinding,
          conversationMessageBinding,
        );
    const conversationSearch = feishu === undefined || conversations === undefined
      ? undefined
      : new ConversationSearchService(deps, feishu.conversations,
        options.feishu?.resource_access_token === undefined ? undefined : {
          conversations, read_pdf_page: readPrivatePdfPage, render_pdf_page: privatePdfPreview.render,
          read_office_section: readPrivateOfficeSection, read_archive: readPrivateArchive,
        });
    const feishuDocumentSearchEnabled = options.feishu?.oauth?.granted_scopes.includes("search:docs:read") ?? true;
    const cloudDocumentAgent = cloudDocuments === undefined
      ? undefined
      : new CloudDocumentAgentService(cloudDocuments, feishuDocumentSearchEnabled);
    const emailAttachmentSource = imapRead?.attachmentSource ?? options.mobileEmailAttachmentSource;
    const emailAttachments = emailAttachmentSource === undefined ? undefined
      : new StoredEmailAttachmentService(deps, emailAttachmentSource);
    const transcribePrivateAudio = config.private_audio === undefined ? undefined
      : localWhisperTranscriber(config.private_audio.endpoint, options.localWhisperTransport);
    const transcribePrivateVoice = config.private_voice_transcription !== undefined
      ? openAiTranscriptionTranscriber(config.private_voice_transcription, options.openAiTranscriptionTransport)
      : transcribePrivateAudio;
    const renderPrivateSpeech = configuredSpeechRenderer(config.private_speech, options.localSpeechTransport);
    const videoReaders = config.private_video === undefined ? undefined
      : ffmpegVideoReaders(config.private_video.ffmpeg_path, config.data_root);
    const readPrivateVideoFrame = videoReaders === undefined ? undefined
      : options.readPrivateVideoFrame ?? videoReaders.readFrame;
    const readPrivateVideoAudio = videoReaders === undefined || transcribePrivateAudio === undefined ? undefined
      : options.readPrivateVideoAudio ?? videoReaders.readAudio;
    const localWorkbenchAgent = new LocalWorkbenchAgentService({
      today: services.today,
      search: services.search,
      approvals: workbenchServices.deviceApprovals,
      emailAttachments: emailAttachments === undefined ? undefined : {
        source: emailAttachments,
        read_pdf_page: readPrivatePdfPage,
        render_pdf_page: privatePdfPreview.render,
        read_office_section: readPrivateOfficeSection,
        read_archive: readPrivateArchive,
        transcribe_audio: transcribePrivateAudio,
        read_video_frame: readPrivateVideoFrame,
        read_video_audio: readPrivateVideoAudio,
      },
    });
    const setupReport = options.setupReport;
    const capabilitiesAgent = new PersonalAgentCapabilitiesService({
      approvals: workbenchServices.deviceApprovals,
      clock,
      ...(setupReport === undefined
        ? {}
        : { readSetup: () => summarizePersonalAgentSetup(setupReport) }),
      readConnectedMcpSources: () => privateMcp.bindings.length + publicMcp.bindings.length,
      read: (connectedMcpSources) => createPersonalAgentCapabilities({
        active_email_accounts: store.read((tx) =>
          tx.listAccounts().filter((account) =>
            account.service === "email" && account.state === "active"
          ).length
        ),
        shared_pc_folders: config.private_pc_folders?.length ?? 0,
        mobile_voice_input_configured: transcribePrivateVoice !== undefined,
        audio_transcription_configured: transcribePrivateAudio !== undefined,
        audio_synthesis_configured: renderPrivateSpeech !== undefined,
        video_frames_configured: config.private_video !== undefined,
        connected_mcp_sources: connectedMcpSources,
        private_skills: privateSkills?.descriptors().length ?? 0,
        calendar_configured: calendarSource !== undefined,
        course_read_configured: courseTools !== undefined,
        feishu_group_read_configured: feishu !== undefined,
        feishu_document_read_configured: feishu !== undefined,
        feishu_document_search_enabled: feishuDocumentSearchEnabled,
        feishu_requires_reauthorization: options.feishu?.oauth?.requires_reauthorization === true,
        feishu_reply_enabled: feishuMessageReplyEnabled,
        feishu_send_enabled: feishuMessageSendEnabled,
        smtp_single_plan_enabled: smtp !== undefined,
        smtp_preview_only: options.smtpPreview === true,
      }),
    });
    const privateInboxAgent = new PrivateInboxAgentService({
      deps,
      inbox: services.inbox,
      approvals: workbenchServices.deviceApprovals,
    });
    const privateFactAgent = new PrivateFactAgentService({
      deps,
      facts: services.facts,
      approvals: workbenchServices.deviceApprovals,
    });
    const privateCommitmentAgent = new PrivateCommitmentAgentService({
      deps,
      inbox: services.inbox,
      commitments: services.commitments,
      approvals: workbenchServices.deviceApprovals,
    });
    const privateConversationReplyAgent = conversations === undefined
      ? undefined
      : new PrivateConversationReplyAgentService(conversations);
    const privateFeishuMessageAgent = conversations === undefined
      ? undefined
      : new PrivateFeishuMessageAgentService(conversations);
    const privateEmailDraftAgent = new PrivateEmailDraftAgentService({
      drafts: actionCenter.drafts,
      actions: actionCenter.actions,
      approvals: workbenchServices.deviceApprovals,
    });
    const privateEmailReplyAgent = new PrivateEmailReplyAgentService({
      drafts: actionCenter.drafts,
      actions: actionCenter.actions,
      approvals: workbenchServices.deviceApprovals,
    });
    const privateEmailForwardAgent = new PrivateEmailForwardAgentService({
      drafts: actionCenter.drafts,
      actions: actionCenter.actions,
      approvals: workbenchServices.deviceApprovals,
    });
    const privateReviewAgent = new PrivateReviewAgentService({
      review: services.review,
      approvals: workbenchServices.deviceApprovals,
      clock: deps.clock,
    });

    const laneSessions = new PiLaneSessionFactory({
      public: publicProfileOptions(config.pi.public, runtimes.public, publicModel),
      private: {
        profile_id: config.pi.private.profile_id,
        cwd: config.pi.private.cwd,
        agent_dir: config.pi.private.agent_dir,
        runtime: runtimes.private,
        model: privateModel,
        model_options: modelOptions,
        default_model_id: privateDefaultModelId,
        local_provider_id: config.pi.private.provider,
        ...(privateSkills === undefined
          ? {}
          : { private_skills: privateSkills }),
      },
    });
    const peer = config.tailscale.peer;
    const requestedDeviceId = config.tailscale.device_id === undefined
      ? undefined
      : makeDeviceId(config.tailscale.device_id);
    let device = matchingActiveDevice(
      store,
      config.mobile.origin,
      peer,
      requestedDeviceId,
    );
    if (device === undefined) {
      workbenchServices.workbench.openSession(ACTOR, { code: unlockCode });
      try {
        const pairing = workbenchServices.workbench.beginDevicePairing(
          ACTOR,
          { label: config.tailscale.device_label },
        );
        const completed = workbenchServices.workbench.completeTailscalePairing(
          ACTOR,
          {
            pairing_id: pairing.pairing_id,
            code: pairing.pairing_code,
            node_id: peer.node_id,
          },
          peer,
        );
        device = store.read((tx) =>
          requireActivePairedDevice(tx.findDevice(completed.device_id)),
        );
      } finally {
        workbenchServices.workbench.lockSession(ACTOR);
      }
    }

    agentRuntime = createRuntimeServices(deps, laneSessions);
    const privateRequestHistoryAgent =
      new PrivateRequestHistoryAgentService({
        deps,
        approvals: workbenchServices.deviceApprovals,
      });
    const calendar = calendarSource === undefined || calendarConfig === undefined ? undefined :
      createPrivateCalendarTools(calendarSource.read, clock, calendarConfig.time_zone);
    const proactiveToolProviders: readonly PrivateLaneToolProvider[] = [
      ...(config.private_calendar?.allow_proactive_context ? [calendar] : []),
      ...(calendarOnlyResearch ? [] : [
        conversationSearch, cloudDocumentAgent, capabilitiesAgent, localWorkbenchAgent,
        privateReviewAgent, privateRequestHistoryAgent,
      ]),
    ].filter((provider) => provider !== undefined);
    const proactiveSuggestions = new ProactiveSuggestionService({
      deps,
      conversation: agentRuntime.conversation,
      personalWatchPolicyId: personalWatch.policy_id,
      ...(calendarOnlyResearch ? { onlyResearchSubjectKind: "calendar_event" as const } : {}),
      ...(calendarSuggestions === undefined ? {} : { readCalendar: calendarSuggestions }),
      readOnlyTools: (actor, context) =>
        proactiveToolProviders.flatMap((provider) =>
          provider.toolsFor(actor, context),
        ),
    });
    const privateProposalsAgent = new PrivateProposalsAgentService({
      proposals: proactiveSuggestions,
      approvals: workbenchServices.deviceApprovals,
    });
    const pcFiles = config.private_pc_folders?.length ? privatePcFileSource(config.private_pc_folders) : undefined;
    const publicEndpoints = new Map(publicMcp.bindings.map(({ entry, endpoint }) =>
      [mcpTransportKey(entry), endpoint],
    ));
    const privateToolProviders: PrivateLaneToolProvider[] = [
      calendar,
      courseTools,
      createPrivateChartAgentTools(renderPrivateChart),
      renderPrivateSpeech === undefined ? undefined : createPrivateSpeechAgentTools(renderPrivateSpeech),
      createPrivateWorkbookAgentTools(renderPrivateWorkbook),
      createPrivatePresentationAgentTools(renderPrivatePresentation),
      createLocalPcFileAttachmentTools(openLocalPcFile, {
        read_pdf_page: readPrivatePdfPage, render_pdf_page: privatePdfPreview.render,
        read_office_section: readPrivateOfficeSection, read_workbook_window: readPrivateWorkbookWindow,
        transcribe_audio: transcribePrivateAudio,
        read_video_frame: readPrivateVideoFrame,
        read_video_audio: readPrivateVideoAudio,
      }),
      ...(options.privateToolProviders ?? []),
      conversationSearch,
      cloudDocumentAgent,
      localWorkbenchAgent,
      privateInboxAgent,
      privateFactAgent,
      privateCommitmentAgent,
      privateConversationReplyAgent,
      privateFeishuMessageAgent,
      privateEmailDraftAgent,
      privateEmailReplyAgent,
      privateEmailForwardAgent,
      privateReviewAgent,
      privateRequestHistoryAgent,
      privateProposalsAgent,
      {
        toolsFor: (actor, context) => {
          const mcp = createWorkbenchMcpAgentTools(
            {
              actor: LOCAL_PRIVATE_MCP_ACTOR,
              catalog: privateMcp.resources,
              activations: privateMcpActivations,
              transports: privateMcpTransports,
            },
            {
              actor: LOCAL_PUBLIC_MCP_ACTOR,
              catalog: publicMcp.resources,
              activations: workbenchServices.resourceActivations,
              transports: workbenchServices.mcpTransports,
              fixedArguments: publicMcp.workbenchArguments,
              endpoints: publicEndpoints,
            },
            context.confirm_public_query,
          );
          return [...capabilitiesAgent.toolsFor(actor, context, mcp.sourceCount), ...mcp.tools];
        },
      } satisfies PrivateLaneToolProvider,
    ].filter((provider) => provider !== undefined);
    const agentRequests = createMobileAgentRequestService({
      deps,
      conversation: agentRuntime.conversation,
      workspace_id: privateWorkspaceId(config.pi.private.cwd),
      readPrivatePdfPage,
      renderPrivatePdfPage: privatePdfPreview.render,
      renderPrivatePdfReport,
      renderPrivateDocxReport,
      readPrivateOfficeSection,
      readPrivateWorkbookWindow,
      readPrivateArchive,
      saveLocalAttachment: saveRangedLocalOriginal,
      transcribePrivateAudio,
      readPrivateVideoFrame,
      readPrivateVideoAudio,
      ...(privateToolProviders.length === 0 ? {} : { privateToolProviders }),
      ...(delegation === undefined ? {} : { delegation }),
    });
    const publicModels = new MobilePublicModelCatalog(deps, {
      option: publicMobileModels,
      provider: config.pi.public.provider,
      model_id: config.pi.public.model,
      ...(publicQuota === undefined ? {} : { quotaSource: publicQuota }),
    });
    const mobile = createMobileServices({
      deps,
      verifier: new Es256WebAuthnVerifier(),
      origin: config.mobile.origin,
      rpId: config.mobile.rp_id,
    });
    const tailscale = new TailscaleMobileAccess(
      deps,
      mobile.http,
      config.mobile.origin,
      device.device_id,
      peer,
    );
    const handler = createMobileHttpHandler({
      services: mobile,
      tailscale,
      deviceApprovals: workbenchServices.deviceApprovals,
      emailPreviewOnly: options.smtpPreview,
      drafts: actionCenter.drafts,
      emailAttachments,
      inbox: services.inbox,
      commitments: services.commitments,
      facts: services.facts,
      ledger: workbenchServices.mobileLedger,
      review: services.review,
      agentRequests,
      publicModels,
      ...(config.improvement_review_request_id === undefined ? {} : {
        improvementReview: ImprovementCandidateService.reviewWorkspace(deps, config.improvement_review_request_id),
      }),
      pdfPreview: privatePdfPreview,
      privatePcFiles: pcFiles,
      openLocalPcFile,
      privateWorkbookPreview: readPrivateWorkbookWindow,
      privateArchive: readPrivateArchive,
      transcribeVoice: transcribePrivateVoice,
      renderReplySpeech: renderPrivateSpeech,
      proactiveSuggestions,
      ...(cloudDocuments === undefined ? {} : { cloudDocuments }),
      ...(conversations === undefined ? {} : { conversations }),
      capabilities: capabilitiesAgent,
    });
    const reportProactiveFailure = (error: unknown): void => {
      logger.warn("proactive.cycle_failed", {
        code: error instanceof AppError ? error.code : "internal_error",
      });
    };
    const runProactiveCycle = (): Promise<void> => {
      if (!accepting) return Promise.resolve();
      proactiveTick ??= (async () => {
        await workbenchServices.workbench.refreshPublicProviderQuota();
        if (canvasCalendar !== undefined && calendarConfig?.suggest_upcoming) {
          await canvasCalendar.refresh(calendarSuggestionWindow(clock.now(), calendarConfig.time_zone, calendarLookaheadDays));
        }
        if (!accepting) return;
        scheduler.tick(ACTOR);
        healthImprovements.tick(ACTOR);
        // The next tick can refresh the calendar while this model run is still working.
        proactiveWork ??= (async () => {
          await proactiveSuggestions.runOnce(pairedDeviceActor(device.device_id));
        })().catch(reportProactiveFailure).finally(() => { proactiveWork = undefined; });
      })().catch(reportProactiveFailure).finally(() => { proactiveTick = undefined; });
      return proactiveTick.then(() => proactiveWork);
    };

    const handle = (
      request: Request,
      trustedPeer?: TailscalePeer,
    ): Promise<Response> => {
      if (!accepting) return Promise.resolve(rejected(503, "host_closed"));
      const path = new URL(request.url).pathname;
      if (path !== "/mobile" && !path.startsWith("/mobile/")) {
        return Promise.resolve(rejected(404, "not_found"));
      }
      const work = handler.handle(request, trustedPeer);
      pending.add(work);
      return work.finally(() => {
        pending.delete(work);
      });
    };

    let finalDelegationSummary: readonly AgentDelegationSafeSummary[] | undefined;
    const delegationSummary = (): readonly AgentDelegationSafeSummary[] => finalDelegationSummary ??
      delegation?.service.summary() ?? [];

    const closeHost = (): Promise<void> => {
      accepting = false;
      if (proactiveTimer !== undefined) {
        clearInterval(proactiveTimer);
        proactiveTimer = undefined;
      }
      closing ??= (async () => {
        try {
          if (server?.listening === true) {
            await new Promise<void>((resolve, reject) => {
              server?.close((error) => {
                if (error === undefined) resolve();
                else reject(error);
              });
              server?.closeEventStreams();
            });
          }
        } finally {
          await Promise.allSettled(pending);
          await proactiveTick;
          await proactiveWork;
          try {
            await agentRuntime?.conversation.close();
          } finally {
            try {
              const outcomes = await Promise.allSettled([
                privateMcpTransports.stopAll(LOCAL_PRIVATE_MCP_ACTOR),
                workbenchServices.mcpTransports.stopAll(LOCAL_PUBLIC_MCP_ACTOR),
                imapRead?.close(),
                codexWorker?.close(),
              ]);
              if (outcomes.some((outcome) => outcome.status === "rejected")) {
                throw new AppError("shutdown_degraded");
              }
            } finally {
              finalDelegationSummary = delegationSummary();
              store.close();
            }
          }
        }
      })();
      return closing;
    };

    return {
      config,
      deviceId: device.device_id,
      handle,
      runProactiveCycle,
      delegationSummary,
      start: async () => {
        if (server !== undefined) throw new Error("Host is already listening");
        const credentials = loadGate03TlsMaterial(config.mobile);
        server = createGate03HttpsServer(
          config.mobile,
          credentials,
          handle,
          { tailscaleExecutable: config.tailscale.executable },
        );
        await new Promise<void>((resolve, reject) => {
          server?.once("error", reject);
          server?.listen(config.mobile.port, config.mobile.bind_host, () => {
            server?.removeAllListeners("error");
            resolve();
          });
        });
        void runProactiveCycle();
        proactiveTimer = setInterval(() => {
          void runProactiveCycle();
        }, PROACTIVE_TICK_INTERVAL_MS);
        proactiveTimer.unref();
        return { origin: config.mobile.origin };
      },
      close: closeHost,
    };
  } catch (error) {
    await imapRead?.close().catch(() => {});
    await codexWorker?.close().catch(() => {});
    await agentRuntime?.conversation.close().catch(() => {});
    store.close();
    throw error;
  }
}

/** 只读验收使用本轮凭据，停机即丢弃，不改变日常配置。 */
export async function readFeishuLaunchOptions(
  args: readonly string[],
  terminal?: { readonly input: HiddenInput; readonly output: HiddenOutput },
): Promise<PersonalAgentHostOptions["feishu"]> {
  if (args.length === 0) return undefined;
  const [flag, accountId, ...extra] = args;
  if (
    flag !== "--feishu-read-only" ||
    accountId === undefined ||
    !/^ou_[A-Za-z0-9_-]{1,252}$/u.test(accountId) ||
    extra.length !== 0
  ) {
    throw new Error("Expected --feishu-read-only <open_id>");
  }
  const token = await readPasswordHidden(
    "飞书用户访问凭据（隐藏输入，按回车继续）：",
    terminal?.input,
    terminal?.output,
    8_192,
  );
  if (token.trim() === "") throw new Error("A Feishu user access token is required");
  const resourceToken = await readPasswordHidden(
    "飞书应用 tenant access token（可选，用于读取消息图片和文件；直接回车跳过）：",
    terminal?.input,
    terminal?.output,
    8_192,
  );
  return {
    expected_account_id: accountId,
    access_token: () => token,
    ...(resourceToken.trim() === ""
      ? {}
      : { resource_access_token: () => resourceToken }),
  };
}

function openInBrowser(url: string): void {
  const [command, args] =
    process.platform === "win32"
      ? ["rundll32.exe", ["url.dll,FileProtocolHandler", url]]
      : process.platform === "darwin"
        ? ["open", [url]]
        : ["xdg-open", [url]];
  try {
    const child = spawn(command, args, { detached: true, stdio: "ignore" });
    child.on("error", () => {
      // 打开失败时用户仍可从 stderr 的授权 URL 手动继续。
    });
    child.unref();
  } catch {
    // 同上。
  }
}

export async function readConfiguredFeishuOAuth(
  config: PersonalAgentHostConfig,
  terminal: {
    readonly input: HiddenInput;
    readonly output: HiddenOutput;
    readonly readSecret?:
      | ((input: HiddenInput, output: HiddenOutput) => Promise<string>)
      | undefined;
  } = { input: process.stdin, output: process.stderr },
  deps: {
    readonly onAuthUrl?: ((url: string) => void) | undefined;
    readonly openUrl?: ((url: string) => void | Promise<void>) | undefined;
    readonly fetchImpl?: FeishuFetch | undefined;
    readonly vault?: FeishuOAuthVault | undefined;
  } = {},
): Promise<PersonalAgentHostOptions["feishu"]> {
  if (config.feishu_oauth === undefined) return undefined;
  const vault = deps.vault ?? new FeishuOAuthVault(
    new WindowsCredentialManagerSecretStore(),
  );
  const savedSecret = await vault.loadAppSecret(config.feishu_oauth.client_id);
  const stored = await vault.loadSession(
    config.feishu_oauth.client_id,
    config.feishu_oauth.expected_account_id,
  );
  if (stored !== null && savedSecret !== null) {
    const oauthConfig = {
      client_id: config.feishu_oauth.client_id,
      client_secret: savedSecret,
      expected_account_id: config.feishu_oauth.expected_account_id,
      scopes: config.feishu_oauth.scopes,
    };
    try {
      const oauth = await restoreFeishuReadOnly(
        oauthConfig,
        stored,
        {
          ...(deps.fetchImpl === undefined ? {} : { fetchImpl: deps.fetchImpl }),
          onToken: (token) => vault.saveSession(token),
          onTokenInvalid: () => vault.clearSession(
            config.feishu_oauth!.client_id,
            config.feishu_oauth!.expected_account_id,
          ),
        },
      );
      if (!oauth.requires_reauthorization) {
        return { expected_account_id: config.feishu_oauth.expected_account_id, oauth };
      }
    } catch (error) {
      if (!(error instanceof AppError) || error.code !== "reauth_required") {
        throw error;
      }
    }
  }
  if (stored !== null) {
    await vault.clearSession(
      config.feishu_oauth.client_id,
      config.feishu_oauth.expected_account_id,
    );
  }
  const clientSecret = (savedSecret ??
    await (terminal.readSecret ?? ((input, output) => readPasswordHidden(
      "飞书应用 App Secret（隐藏输入，按回车继续）：",
      input,
      output,
      512,
    )))(terminal.input, terminal.output)).trim();
  if (clientSecret.trim() === "") {
    throw new Error("A Feishu app secret is required");
  }
  await vault.saveAppSecret(config.feishu_oauth.client_id, clientSecret);
  let snapshotSaved = false;
  const oauth = await authorizeFeishuReadOnly(
    {
      client_id: config.feishu_oauth.client_id,
      client_secret: clientSecret,
      expected_account_id: config.feishu_oauth.expected_account_id,
      scopes: config.feishu_oauth.scopes,
    },
    {
      onAuthUrl: deps.onAuthUrl ?? ((url) => {
        process.stderr.write(`authorization_url: ${url}\n`);
      }),
      openUrl: deps.openUrl ?? openInBrowser,
      ...(deps.fetchImpl === undefined ? {} : { fetchImpl: deps.fetchImpl }),
      onToken: async (token) => {
        await vault.saveSession(token);
        snapshotSaved = true;
      },
      onTokenInvalid: () => vault.clearSession(
        config.feishu_oauth!.client_id,
        config.feishu_oauth!.expected_account_id,
      ),
    },
  );
  if (!snapshotSaved) {
    throw new Error("Feishu OAuth did not persist its token snapshot");
  }
  return {
    expected_account_id: config.feishu_oauth.expected_account_id,
    oauth,
  };
}

export async function disconnectConfiguredFeishuOAuth(
  config: PersonalAgentHostConfig,
  deps: {
    readonly fetchImpl?: FeishuFetch | undefined;
    readonly vault?: FeishuOAuthVault | undefined;
  } = {},
): Promise<{ readonly cleared: boolean }> {
  if (config.feishu_oauth === undefined) return { cleared: false };
  const vault = deps.vault ?? new FeishuOAuthVault(
    new WindowsCredentialManagerSecretStore(),
  );
  const stored = await vault.loadSession(
    config.feishu_oauth.client_id,
    config.feishu_oauth.expected_account_id,
  );
  const clientSecret = await vault.loadAppSecret(
    config.feishu_oauth.client_id,
  );
  if (stored !== null && clientSecret !== null) {
    try {
      const oauth = await restoreFeishuReadOnly(
        {
          client_id: config.feishu_oauth.client_id,
          client_secret: clientSecret,
          expected_account_id: config.feishu_oauth.expected_account_id,
          scopes: config.feishu_oauth.scopes,
        },
        stored,
        {
          ...(deps.fetchImpl === undefined ? {} : { fetchImpl: deps.fetchImpl }),
        },
      );
      await oauth.revoke();
    } catch {
      // 本地删除仍须继续；无效快照无法用于远端撤销。
    }
  }
  await vault.clearSession(
    config.feishu_oauth.client_id,
    config.feishu_oauth.expected_account_id,
  );
  await vault.clearAppSecret(config.feishu_oauth.client_id);
  return { cleared: stored !== null || clientSecret !== null };
}

function feishuAccessToken(
  options: NonNullable<PersonalAgentHostOptions["feishu"]>,
): () => string | Promise<string> {
  if ((options.access_token === undefined) === (options.oauth === undefined)) {
    throw new AppError(
      "invalid_request",
      "飞书连接需要且只能提供一个访问令牌来源",
    );
  }
  if (options.oauth !== undefined) {
    if (options.oauth.account_id !== options.expected_account_id) {
      throw new AppError("account_subject_mismatch");
    }
    return options.oauth.accessToken;
  }
  return options.access_token!;
}

export function splitFeishuOAuthFlag(args: readonly string[]): {
  readonly useOAuth: boolean;
  readonly sourceArgs: readonly string[];
} {
  if (!args.includes("--feishu-oauth")) return { useOAuth: false, sourceArgs: args };
  const sourceArgs = args.filter((arg) => arg !== "--feishu-oauth");
  const [source, profile] = sourceArgs;
  if (sourceArgs.length !== args.length - 1 || (sourceArgs.length !== 0 &&
      (sourceArgs.length !== 2 || source !== "--sjtu-imap-read" || profile?.startsWith("-")))) {
    throw new AppError("invalid_request", "飞书 OAuth 可单独启用，也可与 --sjtu-imap-read <r6-profile.json> 一起启用");
  }
  return { useOAuth: true, sourceArgs };
}

async function enrollCanvasFromTerminal(config: PersonalAgentHostConfig): Promise<void> {
  if (config.canvas_read !== true) throw new AppError("invalid_request", "请先在工作台配置中启用 canvas_read");
  const token = await readPasswordHidden("Canvas 个人访问令牌（隐藏输入）：");
  const clock = new SystemClock();
  const logger = new NullSafeLogger();
  const store = openPrivateDomainStore({ dataRoot: config.data_root, clock, logger });
  try {
    await connectPersonalAgentCanvas(
      { store, clock, logger, ids: new CryptoIdGenerator(), limits: DEFAULT_STORE_LIMITS },
      ACTOR,
      token,
      { secrets: new WindowsCredentialManagerSecretStore() },
    );
  } finally {
    store.close();
  }
  process.stdout.write("Canvas 只读账户已登记。下次启动工作台后可以在手机查询课程。\n");
}

async function signInToFeishuFromTerminal(config: PersonalAgentHostConfig): Promise<void> {
  if (config.feishu_oauth === undefined) {
    throw new AppError("invalid_request", "请先从连接设置填写飞书 App ID 和用户 Open ID");
  }
  await readConfiguredFeishuOAuth(config);
  process.stdout.write("飞书账号已登录。下次启动工作台后可以在手机查资料。\n");
}

async function main(): Promise<void> {
  const [mode, file, ...extra] = process.argv.slice(2);
  if (mode === "--skill-entry") {
    const entry = describePrivateSkillFile(file === undefined ? [] : [file, ...extra]);
    process.stdout.write(`${JSON.stringify(entry, null, 2)}\n`);
    return;
  }
  if (mode === "--canvas-connect" || mode === "--feishu-connect") {
    if (file === undefined || extra.length !== 0) {
      throw new AppError("invalid_request", `用法为 ${mode} <config.json>`);
    }
    const config = parsePersonalAgentHostConfig(JSON.parse(readFileSync(file, "utf8")));
    if (mode === "--feishu-connect") await signInToFeishuFromTerminal(config);
    else await enrollCanvasFromTerminal(config);
    return;
  }
  if (mode === "--connection-settings") {
    if (file === undefined || extra.length > 1) {
      throw new AppError("invalid_request", "用法为 --connection-settings <config.json> [<r6-profile.json>]");
    }
    const config = parsePersonalAgentHostConfig(JSON.parse(readFileSync(file, "utf8")));
    await openPersonalAgentConnectionSettings(file, config, extra[0], {
      feishu: signInToFeishuFromTerminal,
      canvas: enrollCanvasFromTerminal,
      mailSecrets: new WindowsCredentialManagerSecretStore(),
    });
    return;
  }
  if (mode === "--record-course-mapping-check" || mode === "--stage-course-mapping") {
    const stage = mode === "--stage-course-mapping";
    if (file === undefined || extra.length !== (stage ? 4 : 3)) throw new AppError("invalid_request");
    const requestFile = extra[0]!;
    const candidateId = extra[1]!;
    const mappingFile = extra[stage ? 3 : 2]!;
    const source = readFileSync(file);
    const config = parsePersonalAgentHostConfig(JSON.parse(source.toString("utf8").replace(/^\uFEFF/u, "")) as unknown);
    const requestRecord = JSON.parse(readFileSync(requestFile, "utf8").replace(/^\uFEFF/u, "")) as unknown;
    const bytes = readFileSync(mappingFile);
    if (stage) {
      const result = stageConfiguredCourseMapping(config, requestRecord, candidateId, Number(extra[2]), bytes);
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
      if (result.outcome === "rejected" || result.check.status === "failed") process.exitCode = 1;
      return;
    }
    const check = recordConfiguredCourseMappingCheck(config, requestRecord, candidateId, bytes);
    process.stdout.write(`${JSON.stringify(check, null, 2)}\n`);
    if (check.status === "failed") process.exitCode = 1;
    return;
  }
  if (mode === "--check-course-mapping") {
    if (file === undefined || extra.length !== 0) throw new AppError("invalid_request");
    const source = readFileSync(file);
    const result = evaluateDeclarativeCourseMapping(JSON.parse(source.toString("utf8").replace(/^\uFEFF/u, "")));
    process.stdout.write(`${JSON.stringify({ ...result, file_sha256: createHash("sha256").update(source).digest("hex") }, null, 2)}\n`);
    if (result.status === "failed") process.exitCode = 1;
    return;
  }
  const rehearsalCheck = mode === "--gate03-rehearsal" && extra.length === 1 && extra[0] === "--check";
  const rehearsalCodexCheck = mode === "--gate03-rehearsal" && extra.length === 3 && extra[0] === "--check-codex";
  const rehearsalCalendar = mode === "--gate03-rehearsal" && extra.length === 1 && extra[0] === "--calendar-proposal";
  const rehearsalModelRun = mode === "--gate03-rehearsal" &&
    (extra[0] === "--verify-model" || extra[0] === "--verify-image") && extra.length <= 2;
  const rehearsalRouting = mode === "--gate03-rehearsal" && extra[0] === "--verify-routing";
  if (
    (mode !== "--config-check" && mode !== "--model-check" && mode !== "--setup-check" && mode !== "--start" && mode !== "--read-sources-check" && mode !== "--resource-inventory" && mode !== "--listen" &&
      mode !== "--public-mcp" && mode !== "--public-chat" && mode !== "--smtp-scope" && mode !== "--mobile-results" &&
      mode !== "--gate03-rehearsal") ||
    file === undefined ||
    ((mode === "--setup-check" || mode === "--read-sources-check") && extra.length > 1) ||
    (mode === "--start" && extra.length !== 0) ||
    ((mode === "--config-check" || mode === "--model-check" ||
      mode === "--resource-inventory" || mode === "--gate03-rehearsal") &&
      extra.length !== 0 && !rehearsalCheck && !rehearsalCodexCheck && !rehearsalCalendar && !rehearsalModelRun && !rehearsalRouting)
  ) {
    throw new Error(
      "Usage: personalAgentHost.js --config-check <config.json> | --model-check <config.json> | --setup-check <config.json> [<r6-profile.json>] | --start <config.json> | --resource-inventory <config.json> | " +
      "--read-sources-check <config.json> [<r6-profile.json>] | --connection-settings <config.json> [<r6-profile.json>] | " +
      "--gate03-rehearsal <config.json> [--check | --check-codex <snapshot-id> <model-id> | --verify-model [<model-id>] | --verify-image [<model-id>] | --verify-routing [<model-id> [<case-id>]] [--thinking <level>] | --calendar-proposal] | " +
      "--listen <config.json> [--feishu-oauth [--sjtu-imap-read <r6-profile.json>] | --feishu-disconnect | --feishu-read-only <open_id> | " +
      "--smtp-preview [--sjtu-imap-read <r6-profile.json>] | --smtp-acceptance <scope.json> | --sjtu-imap-read <r6-profile.json>] | " +
      "--smtp-scope <config.json> <plan_id> | --public-mcp <config.json> <list|enable|disable|call> [...args] | " +
      "--public-chat <config.json> <prompt> [--session <id>] [--stream] | --mobile-results <config.json> <list|show|save> [...args] | " +
      "--skill-entry <SKILL.md> <resource_id> <version> <purpose> | --check-course-mapping <mapping.json> | " +
      "--record-course-mapping-check <config.json> <request.json> <candidate_id> <mapping.json>",
    );
  }
  const input: unknown = JSON.parse(readFileSync(file, "utf8"));
  if (mode === "--gate03-rehearsal") {
    const rehearsal = parsePersonalAgentRehearsalConfig(input);
    if (rehearsalCodexCheck) {
      await checkPersonalAgentRehearsalCodex(rehearsal, extra[1]!, extra[2]!);
      process.stdout.write("Codex 已按演练快照、模型和权限配置创建临时会话。模型调用与实际文件隔离仍待验收。\n");
      return;
    }
    if (rehearsalRouting) {
      const args = extra.slice(1);
      const thinkingFlag = args.indexOf("--thinking");
      const positional = thinkingFlag === -1 ? args : args.slice(0, thinkingFlag);
      if (positional.length > 2 || (thinkingFlag !== -1 && thinkingFlag + 2 !== args.length)) {
        throw new AppError("invalid_request");
      }
      const [modelId, caseId] = positional;
      const thinkingLevel = thinkingFlag === -1 ? undefined : z.enum(MOBILE_AGENT_THINKING_LEVELS).parse(args[thinkingFlag + 1]);
      const result = await verifyPersonalAgentRehearsalRouting(rehearsal, {
        modelId, thinkingLevel, ...(caseId === undefined ? {} : { caseIds: [caseId] }),
      });
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
      if (result.matched !== result.cases) process.exitCode = 1;
      return;
    }
    if (rehearsalModelRun) {
      const result = await verifyPersonalAgentRehearsalModel(rehearsal, {
        modelId: extra[1], verifyImage: extra[0] === "--verify-image",
      });
      process.stdout.write(`${JSON.stringify(result)}\n`);
      return;
    }
    if (rehearsalCheck) {
      const status = await preflightPersonalAgentRehearsal(rehearsal);
      process.stdout.write(`GATE-03 地址、证书、设备配置和 Pi 模型定义已核对。手机 ${status.phone_online ? "在线" : "暂离线"}。\n`);
      for (const line of personalAgentVoicePreflightLines(rehearsal)) {
        process.stdout.write(`${line}\n`);
      }
      if (rehearsal.codex_delegation !== undefined) {
        process.stdout.write("Codex 程序、配置目录和资料清单已核对。执行器尚未启动。\n");
      }
      return;
    }
    if (!process.stdin.isTTY || !process.stdout.isTTY) {
      throw new AppError("invalid_request", "An interactive local terminal is required");
    }
    const mobile = assertMobileTlsConfig(rehearsal.mobile);
    preflightGate03Bind(mobile);
    const credentials = loadGate03TlsMaterial(mobile);
    const status = checkGate03TailscaleStatus(mobile, rehearsal.tailscale);
    if (!status.phone_online) process.stdout.write("手机当前离线。连接 Tailscale 后即可继续验收。\n");
    const host = await createPersonalAgentRehearsal(rehearsal, { calendarProposal: rehearsalCalendar });
    try {
      await listenGate03MobileHost(host, credentials, rehearsal.tailscale.executable);
    } finally {
      await host.close();
    }
    return;
  }
  const parsed = parsePersonalAgentHostConfig(input);
  let startupSetupReport: PersonalAgentSetupReport | undefined;
  if (mode === "--read-sources-check") {
    process.stdout.write(`${JSON.stringify(inspectPersonalAgentReadSources(parsed, extra[0]), null, 2)}\n`);
    return;
  }
  if (mode === "--mobile-results") {
    process.stdout.write(`${JSON.stringify(runMobileResultsCommand(parsed, extra), null, 2)}\n`);
    return;
  }
  if (mode === "--config-check") {
    const publicMcp = bindPublicMcp(parsed);
    const privateMcp = bindPrivateMcp(parsed);
    const privateSkills = await bindPrivateSkillFiles(parsed.private_skill_files);
    if (parsed.codex_delegation !== undefined) {
      await resolveCodexAppServerPaths(bindRehearsalCodex(parsed.codex_delegation).processOptions);
    }
    preflightGate03Tls(assertMobileTlsConfig(parsed.mobile));
    process.stdout.write("Configuration and TLS material are valid.\n");
    for (const line of personalAgentVoicePreflightLines(parsed)) {
      process.stdout.write(`${line}\n`);
    }
    if (privateSkills !== undefined) {
      process.stdout.write(`已核验 ${privateSkills.descriptors().length} 个私密 Skill。\n`);
    }
    if (parsed.codex_delegation !== undefined) {
      process.stdout.write(
        `已核验 Codex 程序、专用配置和 ${parsed.codex_delegation.snapshots.length} 个资料快照；执行器未启动。\n`,
      );
    }
    for (const line of describeProjectMcpBindings(publicMcp, privateMcp)) {
      process.stdout.write(`${line}\n`);
    }
    const inventory = inspectConfiguredResourceInventory(parsed);
    process.stdout.write(
      `下次启动资源：模型 ${inventory.counts.models} · MCP ${inventory.counts.public_mcp + inventory.counts.private_mcp} · Skill ${inventory.counts.private_skills} · 额度来源 ${inventory.counts.quota_sources}\n`,
    );
    if (inventory.counts.unavailable > 0) {
      process.stdout.write(
        `其中 ${inventory.counts.unavailable} 项项目资源当前不可用；运行 personal-agent:resources 查看安全原因。\n`,
      );
    }
    return;
  }
  if (mode === "--setup-check" || mode === "--start") {
    const codexDelegation = parsed.codex_delegation;
    const report = await inspectPersonalAgentSetup({
      models: () => preflightPersonalAgentModels(parsed),
      https: () => preflightGate03Tls(assertMobileTlsConfig(parsed.mobile)),
      bind: () => preflightGate03Bind(parsed.mobile),
      tailscale: () => checkGate03TailscaleStatus(parsed.mobile, parsed.tailscale),
      readSources: () => inspectPersonalAgentReadSources(parsed, extra[0]),
      resources: async () => {
        bindPublicMcp(parsed);
        bindPrivateMcp(parsed);
        await bindPrivateSkillFiles(parsed.private_skill_files);
        return inspectConfiguredResourceInventory(parsed);
      },
      ...(codexDelegation === undefined
        ? {}
        : {
            delegation: () => resolveCodexAppServerPaths(
              bindRehearsalCodex(codexDelegation).processOptions,
            ),
          }),
    });
    process.stdout.write(renderPersonalAgentSetupReport(report));
    if (!report.core_ready) {
      process.exitCode = 1;
      return;
    }
    startupSetupReport = report;
    if (mode === "--setup-check") return;
  }
  if (mode === "--model-check") {
    await preflightPersonalAgentModels(parsed);
    process.stdout.write("Both Pi model definitions resolve. Model connections were not tested.\n");
    return;
  }
  if (mode === "--resource-inventory") {
    process.stdout.write(
      `${JSON.stringify(inspectConfiguredResourceInventory(parsed), null, 2)}\n`,
    );
    return;
  }
  if (mode === "--smtp-scope") {
    const [planId] = extra;
    if (extra.length !== 1 || planId === undefined) {
      throw new AppError("invalid_request", "请指定一封邮件的计划标识");
    }
    const store = openPrivateDomainStoreReadOnly({
      dataRoot: parsed.data_root,
      logger: new NullSafeLogger(),
    });
    try {
      const scope = readSmtpPlanScope(store, planId, new SystemClock().now());
      process.stdout.write(`${JSON.stringify(scope, null, 2)}\n`);
    } finally {
      store.close();
    }
    return;
  }
  if (mode === "--public-mcp") {
    const result = await runPublicMcpCommand(parsed, extra);
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return;
  }
  if (mode === "--public-chat") {
    const stream = extra.length > 1 && extra.at(-1) === "--stream";
    const args = stream ? extra.slice(0, -1) : extra;
    const [input, option, sessionId] = args;
    if (input === undefined || (args.length !== 1 &&
      (args.length !== 3 || option !== "--session" || sessionId === undefined))) {
      throw new AppError("invalid_request", "用法为 <prompt> [--session <id>] [--stream]");
    }
    const result = await runPublicChat(parsed, input, {
      sessionId,
      ...(stream ? { onEvent: (event) => { process.stdout.write(`${JSON.stringify(event)}\n`); } } : {}),
    });
    process.stdout.write(stream
      ? `${JSON.stringify({ type: "done", ...result })}\n`
      : `${JSON.stringify(result, null, 2)}\n`);
    return;
  }

  if (extra.length === 1 && extra[0] === "--feishu-disconnect") {
    if (parsed.feishu_oauth === undefined) {
      throw new AppError("invalid_request", "配置中没有飞书 OAuth 声明");
    }
    const result = await disconnectConfiguredFeishuOAuth(parsed);
    process.stdout.write(result.cleared
      ? "飞书授权已撤销，本机保存的应用 Secret 和令牌已删除。\n"
      : "本机没有保存的飞书授权。\n");
    return;
  }
  const { useOAuth, sourceArgs } = splitFeishuOAuthFlag(extra);
  if (useOAuth) {
    if (parsed.feishu_oauth === undefined) {
      throw new AppError("invalid_request", "配置中没有飞书 OAuth 声明");
    }
    if (!process.stdin.isTTY) {
      throw new AppError("invalid_request", "飞书 OAuth 需要本机交互终端");
    }
  }
  const smtpPreview = sourceArgs[0] === "--smtp-preview";
  const imapArgs = smtpPreview ? sourceArgs.slice(1) : sourceArgs;
  const sjtuImapRead = imapArgs[0] === "--sjtu-imap-read"
    ? readSjtuImapLaunchOptions(imapArgs.slice(1), parsed.data_root, undefined, new WindowsCredentialManagerSecretStore())
    : undefined;
  if (sjtuImapRead !== undefined || useOAuth) preflightGate03Tls(assertMobileTlsConfig(parsed.mobile));
  const feishu = useOAuth ? await readConfiguredFeishuOAuth(parsed) : undefined;
  const launchOptions: PersonalAgentHostOptions = sjtuImapRead !== undefined
    ? { sjtuImapRead, smtpPreview, feishu }
    : extra.length === 1 && smtpPreview
    ? { smtpPreview: true }
    : extra[0] === "--smtp-acceptance"
    ? { smtpAcceptance: await readSmtpAcceptanceOptions(extra.slice(1)) }
    : useOAuth
    ? { feishu }
    : { feishu: await readFeishuLaunchOptions(extra) };
  const options: PersonalAgentHostOptions = startupSetupReport === undefined
    ? launchOptions
    : { ...launchOptions, setupReport: startupSetupReport };
  const host = await createPersonalAgentHost(parsed, options);
  try {
    const { origin } = await host.start();
    process.stdout.write(`Pi workbench: ${origin}/mobile\n`);
    await new Promise<void>((resolve) => {
      const terminal = process.stdin.isTTY
        ? createInterface({ input: process.stdin, output: process.stdout })
        : undefined;
      let stopping = false;
      const stop = (): void => {
        if (stopping) return;
        stopping = true;
        terminal?.close();
        process.off("SIGINT", stop);
        process.off("SIGTERM", stop);
        resolve();
      };
      terminal?.on("SIGINT", stop);
      process.once("SIGINT", stop);
      process.once("SIGTERM", stop);
    });
  } finally {
    await host.close();
    host.delegationSummary().forEach((summary, index) => {
      const session = summary.session_mode === undefined ? "" :
        summary.session_mode === "new" ? "；新建会话" :
        summary.reused_session ? "；续用并复用原会话" : "；续用未确认复用";
      const sources = summary.source_count === undefined ? "" : `；引用 ${summary.source_count}`;
      process.stdout.write(`委派 ${index + 1}：${summary.state}${session}${sources}\n`);
    });
  }
}

function hostStartupFailureLine(error: unknown, mode: string | undefined, options: readonly string[]): string {
  if (mode === "--gate03-rehearsal" && options[0] === "--check-codex") {
    if (error instanceof DelegationNotStartedError && error.reason === "windows_file_scope_unavailable") {
      return "Codex 会话检查失败，当前 Windows 沙箱无法实施所选的文件读取范围。";
    }
    if (error instanceof AppError) return `Codex 会话检查失败（${error.code}）。`;
  }
  if (mode === "--record-course-mapping-check") {
    if (error instanceof SyntaxError) return "课程映射检查失败，配置或映射不是有效 JSON。";
    if (error instanceof AppError) return error.message;
    return "课程映射检查失败，无法读取候选文件或私有库。";
  }
  if (mode === "--check-course-mapping") {
    if (error instanceof SyntaxError) return "课程映射检查失败，文件须为有效 JSON。";
    if (error instanceof AppError) return "课程映射检查失败，请提供一份符合声明式映射规范的 JSON 文件。";
    return "课程映射检查失败，无法读取候选文件。";
  }
  if (error instanceof Gate03TlsError) {
    return `TLS preflight failed: ${error.code}`;
  }
  if (error instanceof Gate03BindError) {
    return `GATE-03 bind preflight failed: ${error.code}`;
  }
  if (error instanceof Gate03TailscaleStatusError) {
    return `GATE-03 Tailscale 预检失败（${error.code}）。${error.message}`;
  }
  if (error instanceof HostModelError) {
    return `Pi model check failed: ${error.lane}/${error.code}`;
  }
  if (error instanceof HostSkillError) {
    return `私密 Skill 配置失败：${error.message}`;
  }
  if (mode === "--config-check" || mode === "--model-check" || mode === "--setup-check" || mode === "--start" || mode === "--read-sources-check" ||
      mode === "--resource-inventory" ||
      mode === "--gate03-rehearsal") {
    const target = mode === "--model-check"
      ? "Pi model configuration"
      : mode === "--setup-check"
        ? "Personal Agent setup"
      : mode === "--start"
        ? "Personal Agent startup"
      : mode === "--resource-inventory"
        ? "Resource inventory"
        : "Host configuration";
    if (error instanceof ZodError) {
      const issue = error.issues[0];
      const path = issue === undefined || issue.path.length === 0
        ? "root"
        : issue.path.join(".");
      return `${target} check failed: ${path} (${issue?.message ?? "invalid_request"})`;
    }
    if (error instanceof SyntaxError) {
      return `${target} check failed: file is not valid JSON`;
    }
    if (error instanceof AppError) {
      return `${target} check failed: ${error.code}`;
    }
  }
  if (mode === "--public-mcp" && error instanceof AppError) {
    return `Public MCP command failed: ${error.code}`;
  }
  if (mode === "--public-chat" && error instanceof AppError) {
    return `Public Pi conversation failed: ${error.code}`;
  }
  if (mode === "--smtp-scope" && error instanceof AppError) {
    return `SMTP scope is unavailable: ${error.code}`;
  }
  if (mode === "--mobile-results") {
    return error instanceof AppError ? error.message : "无法读取或保存所选手机结果";
  }
  if (mode === "--canvas-connect") {
    return error instanceof AppError ? `Canvas 只读账户登记失败（${error.code}）` : "无法完成 Canvas 只读账户登记";
  }
  if (mode === "--connection-settings") {
    if (error instanceof AppError) return `连接设置未完成（${error.code}）`;
    if (error instanceof ZodError) return "应用标识或工作台配置格式无效，请检查后再试。";
    return "未完成连接，请检查飞书授权或本机配置后再试。";
  }
  if (mode === "--feishu-connect") {
    if (error instanceof AppError && error.code === "deadline_exceeded") {
      return "等待飞书授权已超时。请确认所需权限已开通，然后重新登录。";
    }
    return error instanceof AppError ? `飞书登录未完成（${error.code}）` : "飞书登录未完成，请检查应用配置。";
  }
  if ((mode === "--listen" || mode === "--start") && options.includes("--sjtu-imap-read") && error instanceof AppError) {
    if (options.includes("--feishu-oauth")) return `联合只读工作台未能完成启动或关停（${error.code}）`;
    return `SJTU IMAP 工作台未能完成启动或关停（${error.code}）`;
  }
  return "Personal agent host failed to start.";
}

if (import.meta.main) {
  void main().catch((error: unknown) => {
    process.stderr.write(`${hostStartupFailureLine(error, process.argv[2], process.argv.slice(4))}\n`);
    process.exitCode = 1;
  });
}
