import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { isIP } from "node:net";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { performance } from "node:perf_hooks";
import { createInterface } from "node:readline";
import { FakeEmailConnector, FAKE_EMAIL_MANIFEST } from "../adapters/fake/fakeEmailConnector.js";
import { FakeCloudDraftCreateConnector, FAKE_CLOUD_DRAFT_MANIFEST } from "../adapters/fake/fakeCloudDraftCreateConnector.js";
import { localCalendar } from "../adapters/documents/localCalendar.js";
import { privatePdfPreview, readPrivatePdfPage } from "../adapters/documents/pdfDocument.js";
import { renderPrivatePdfReport } from "../adapters/documents/pdfReport.js";
import { renderPrivateDocxReport } from "../adapters/documents/docxReport.js";
import { readPrivateOfficeSection, readPrivateWorkbookWindow } from "../adapters/documents/officeText.js";
import { readPrivateArchive } from "../adapters/documents/zipArchive.js";
import type { PrivateAudioTranscriber } from "../ports/privateAudioTranscriber.js";
import type { RenderPrivateSpeech } from "../ports/privateSpeechRenderer.js";
import { renderPrivateChart } from "../adapters/documents/chartPng.js";
import { renderPrivateWorkbook } from "../adapters/documents/xlsxWorkbook.js";
import { renderPrivatePresentation } from "../adapters/documents/pptxPresentation.js";
import { createPrivateChartAgentTools } from "../application/privateChartAgentTools.js";
import { createPrivateSpeechAgentTools } from "../application/privateSpeechAgentTools.js";
import { createPrivateWorkbookAgentTools } from "../application/privateWorkbookAgentTools.js";
import { createPrivatePresentationAgentTools } from "../application/privatePresentationAgentTools.js";
import { createPrivatePcFileTools } from "../application/privatePcFileAgentTools.js";
import { FakeNotificationChannel } from "../adapters/fake/fakeNotificationChannel.js";
import { FakePasskeyAuthenticator } from "../adapters/fake/fakePasskeyAuthenticator.js";
import { Gate03BindError, preflightGate03Bind } from "../adapters/http/gate03BindPreflight.js";
import {
  createGate03HttpsServer, Gate03TlsError, loadGate03TlsMaterial, preflightGate03Tls,
} from "../adapters/http/gate03Https.js";
import { Es256WebAuthnVerifier } from "../adapters/webauthn/webAuthnVerifier.js";
import { ConnectorRegistry } from "../application/connectorRegistry.js";
import { CloudDraftCreateService } from "../application/cloudDraftCreateService.js";
import { createPrivateCloudDraftCreateTool } from "../application/privateCloudDraftCreateAgentService.js";
import { KeyedLock } from "../application/keyedLock.js";
import { AutomationService } from "../application/automationService.js";
import { createCalendarSuggestionSource } from "../application/calendarSuggestionSource.js";
import { createPrivateCalendarTools } from "../application/privateCalendarAgentTools.js";
import { createPrivateCourseTools } from "../application/privateCourseAgentTools.js";
import { applyControlCommand } from "../application/controlPlane.js";
import { CloudDocumentService } from "../application/cloudDocumentService.js";
import { CloudDocumentAgentService } from "../application/cloudDocumentAgentService.js";
import { ConversationReadService } from "../application/conversationReadService.js";
import { ConversationSearchService } from "../application/conversationSearchService.js";
import { LocalWorkbenchAgentService } from "../application/localWorkbenchAgentService.js";
import { PrivateCommitmentAgentService } from "../application/privateCommitmentAgentService.js";
import { PrivateEmailDraftAgentService } from "../application/privateEmailDraftAgentService.js";
import { PrivateEmailForwardAgentService } from "../application/privateEmailForwardAgentService.js";
import { PrivateEmailReplyAgentService } from "../application/privateEmailReplyAgentService.js";
import { PrivateFactAgentService } from "../application/privateFactAgentService.js";
import { PrivateInboxAgentService } from "../application/privateInboxAgentService.js";
import { PrivateRequestHistoryAgentService } from "../application/privateRequestHistoryAgentService.js";
import { PrivateProposalsAgentService } from "../application/privateProposalsAgentService.js";
import { PrivateReviewAgentService } from "../application/privateReviewAgentService.js";
import {
  createPersonalAgentCapabilities,
  PersonalAgentCapabilitiesService,
} from "../application/personalAgentCapabilitiesService.js";
import { actorKey, type PrivateLaneToolProvider } from "../application/mobileAgentRequestService.js";
import type { MobileHttpHandlerOptions } from "../application/mobileHttpHandler.js";
import { AgentDelegationService } from "../application/agentDelegationService.js";
import type { DelegationSnapshot } from "../application/privateDelegationAgentTools.js";
import type { AgentDelegationRunner, OpenDelegationSource, SearchCodexSessions } from "../ports/agentDelegationRunner.js";
import { MOBILE_WEB_APP_ICON_PATH, MOBILE_WEB_APP_MANIFEST_PATH } from "../application/mobileWebApp.js";
import { ProactiveSuggestionService } from "../application/proactiveSuggestionService.js";
import { createGate03Enrollment } from "../application/gate03Enrollment.js";
import { createGate03PasswordLogin } from "../application/gate03PasswordLogin.js";
import { assertMobileTlsConfig } from "../application/mobileTlsConfig.js";
import { SchedulerService } from "../application/schedulerService.js";
import { tailscalePeerSchema, type TailscalePeer } from "../application/tailscaleDeviceCredential.js";
import { TailscaleMobileAccess } from "../application/tailscaleMobileAccess.js";
import {
  createActionCenter, createMobileHttpHandler, createMobileServices,
  createMobileAgentRequestService, createRuntimeServices, createServices,
  createWorkbenchServices, type AgentRuntimeServices,
} from "../application/services.js";
import { DEFAULT_STORE_LIMITS, type LocalWorkbenchActor } from "../contracts/common.js";
import { makeOperationId } from "../contracts/ids.js";
import { MOBILE_SECURITY_HEADERS, matchMobileCloudDraftCreatePath, matchMobileFactPath, mobileEmailLedgerPagePath } from "../contracts/mobileHttp.js";
import { pairedDeviceActor } from "../application/support.js";
import { CryptoIdGenerator } from "../infrastructure/cryptoIds.js";
import { openPrivateDomainStore } from "../infrastructure/sqlite/domainStore.js";
import { SystemClock } from "../infrastructure/systemClock.js";
import type { Clock } from "../ports/clock.js";
import type { CloudDocumentReader } from "../ports/cloudDocumentReader.js";
import type { ConversationReader } from "../ports/conversationReader.js";
import { NullSafeLogger } from "../ports/logger.js";
import type { LaneSessionFactory } from "../ports/laneRunner.js";
import { ffmpegVideoReaders } from "../adapters/documents/ffmpegVideo.js";
import {
  createGate03RehearsalFixtures,
  seedGate03RehearsalMemory,
  writeGate03RehearsalCalendar,
} from "./gate03RehearsalFixtures.js";

const HOST_TTL_MS = 10 * 60_000;
const ENROLLMENT_TTL_MS = 5 * 60_000;
const REHEARSAL_WATCH_INTERVAL_MS = 5_000;
const REHEARSAL_TIME_ZONE = "Asia/Shanghai";
const REHEARSAL_WATCH_PROFILE = {
  templateId: "personal_watch",
  cadenceMs: REHEARSAL_WATCH_INTERVAL_MS,
  lookaheadMs: 24 * 60 * 60_000,
  waitingFollowUpMs: 24 * 60 * 60_000,
  misfireGraceMs: REHEARSAL_WATCH_INTERVAL_MS,
  dailySuggestionBudget: 6,
};
const ROOT_PREFIX = "pi-gate03-host-";
const ACTOR: LocalWorkbenchActor = { actor_id: "gate03-host", surface: "local_workbench", verified: true };
const GET_ROUTES = ["/mobile", "/mobile/app.js", "/mobile/login", "/mobile/pending", "/mobile/ledger"];
const POST_ROUTES = ["/mobile/login/begin", "/mobile/login/complete", "/mobile/logout", "/mobile/ledger/reconcile"];

function rejected(status: number, code: string): Response {
  return Response.json({ error: { code } }, { status, headers: MOBILE_SECURITY_HEADERS });
}

function assertGate03Config(input: unknown) {
  const config = assertMobileTlsConfig(input);
  if (Number(new URL(config.origin).port || 443) !== config.port) {
    throw new Error("The origin must use the configured HTTPS port");
  }
  if (isIP(config.rp_id.replace(/^\[|\]$/gu, "")) !== 0) {
    throw new Error("GATE-03 requires a hostname for the Passkey RP ID");
  }
  return config;
}

/** An opt-in, disposable host for GATE-03 synthetic fixtures. */
export function createSyntheticMobileHost(
  input: unknown,
  clock: Clock = new SystemClock(),
  options: {
    readonly passwordPreview?: boolean;
    readonly tailscalePeer?: TailscalePeer;
    readonly scenario?: "unknown-after-send";
    readonly laneSessions?: LaneSessionFactory | ((root: string) => LaneSessionFactory);
    readonly cloudDocumentReader?: CloudDocumentReader;
    readonly conversationReader?: ConversationReader;
    readonly workspaceSearchFixture?: string;
    readonly rehearsal?: { readonly scheduleImage: Uint8Array };
    readonly calendarProposal?: boolean;
    readonly transcribePrivateAudio?: PrivateAudioTranscriber;
    readonly transcribeVoice?: PrivateAudioTranscriber;
    readonly renderPrivateSpeech?: RenderPrivateSpeech;
    readonly ffmpegPath?: string;
    readonly delegation?: {
      readonly runners: readonly AgentDelegationRunner[];
      readonly snapshots: readonly DelegationSnapshot[];
      readonly openSource?: OpenDelegationSource;
      readonly searchCodexSessions?: SearchCodexSessions;
    };
  } = {},
) {
  const peer = options.tailscalePeer === undefined ? undefined : tailscalePeerSchema.parse(options.tailscalePeer);
  if (peer !== undefined && options.passwordPreview) throw new Error("Choose one GATE-03 authentication mode");
  const config = assertGate03Config(input);
  const transcribeVoice = options.transcribeVoice ?? options.transcribePrivateAudio;
  const parent = realpathSync(tmpdir());
  const root = mkdtempSync(join(parent, ROOT_PREFIX));
  let store: ReturnType<typeof openPrivateDomainStore> | undefined;
  let agentRuntime: AgentRuntimeServices | undefined;
  function dispose(): void {
    try {
      store?.close();
    } finally {
      const actual = realpathSync(root);
      if (actual !== root || dirname(actual) !== parent || !basename(actual).startsWith(ROOT_PREFIX)) {
        throw new Error("Unexpected GATE-03 temporary directory");
      }
      rmSync(actual, { recursive: true, force: true });
    }
  }

  try {
    const logger = new NullSafeLogger();
    const db = openPrivateDomainStore({ dataRoot: root, clock, logger });
    store = db;
    const deps = { store: db, clock, ids: new CryptoIdGenerator(), logger, limits: DEFAULT_STORE_LIMITS };
    const videoReaders = options.ffmpegPath === undefined ? undefined : ffmpegVideoReaders(options.ffmpegPath, root);
    const services = createServices(deps);
    const connector = new FakeEmailConnector(options.scenario === "unknown-after-send"
      ? { sendSteps: [{ kind: "accepted_response_lost" }] }
      : { querySteps: [{ kind: "failed", code: "verification_unavailable" }] });
    const lock = new KeyedLock();
    const registry = new ConnectorRegistry(options.rehearsal !== undefined
      ? [FAKE_EMAIL_MANIFEST, FAKE_CLOUD_DRAFT_MANIFEST]
      : [FAKE_EMAIL_MANIFEST]);
    const center = createActionCenter({
      deps, connector, registry, lock, channel: new FakeNotificationChannel(),
    });
    const rehearsal = options.rehearsal === undefined ? undefined
      : createGate03RehearsalFixtures(deps, ACTOR, HOST_TTL_MS, root, options.rehearsal.scheduleImage);
    const calendarPath = options.calendarProposal === true
      ? writeGate03RehearsalCalendar(root, clock.now())
      : undefined;
    const calendarSource = calendarPath === undefined ? undefined : localCalendar(calendarPath);
    const readCalendar = calendarSource === undefined ? undefined
      : createCalendarSuggestionSource(calendarSource.readOccurrences, "gate03-rehearsal-calendar", REHEARSAL_TIME_ZONE);
    const scheduler = new SchedulerService({
      deps, inbox: services.inbox, notify: false,
      profiles: readCalendar === undefined ? [] : [REHEARSAL_WATCH_PROFILE],
      ...(readCalendar === undefined ? {} : {
        calendar: { templateId: REHEARSAL_WATCH_PROFILE.templateId, read: readCalendar },
      }),
    });
    const watch = readCalendar === undefined ? undefined : new AutomationService(deps).register(ACTOR, {
      template_id: REHEARSAL_WATCH_PROFILE.templateId,
      account_ids: [],
    });
    const unlockCode = randomBytes(32).toString("base64url");
    const verifier = new Es256WebAuthnVerifier();
    const { workbench, deviceApprovals, mobileLedger } = createWorkbenchServices({
      deps, services, actionCenter: center, unlockCode,
      scheduler,
      ...(rehearsal === undefined ? {} : {
        message: rehearsal.messages,
        courseSubmission: rehearsal.courseSubmission,
      }),
      passkeyAuthenticator: new FakePasskeyAuthenticator({ rootKey: unlockCode }),
      webauthnVerifier: verifier, webauthnOrigin: config.origin, webauthnRpId: config.rp_id,
      webauthnRegistrationTtlMs: ENROLLMENT_TTL_MS,
    });
    const accountId = "synthetic_gate03";
    center.accounts.connectSynthetic(ACTOR, {
      account_id: accountId, subject: "sender@example.test", connector_id: "fake-email",
    });
    const initialPlan = rehearsal !== undefined
      ? undefined
      : center.actions.prepare(ACTOR, {
          account_id: accountId, to: ["recipient@example.test"], subject: "GATE-03 合成邮件",
          body: "GATE03-SYNTHETIC-BODY", visibility: "private", expires_in_ms: HOST_TTL_MS,
        }).view.plan;
    if (rehearsal !== undefined) {
      seedGate03RehearsalMemory(services.facts, ACTOR, clock.now());
      center.drafts.prepare(ACTOR, {
        account_id: accountId,
        to: ["recipient@example.test"],
        subject: "GATE-03 合成项目说明",
        body: "计划周五提交项目说明。",
        visibility: "private",
      });
    }
    if (options.workspaceSearchFixture !== undefined) {
      services.inbox.capturePrivate(ACTOR, {
        request_id: "gate03-workspace-search-fixture",
        content: options.workspaceSearchFixture,
      });
    }
    workbench.openSession(ACTOR, { code: unlockCode });
    const pairing = workbench.beginDevicePairing(ACTOR, { label: "GATE-03 测试手机" });
    const pairingInput = {
      pairing_id: pairing.pairing_id, code: pairing.pairing_code, node_id: "synthetic-gate03-phone",
    };
    const device = peer === undefined
      ? workbench.completeDevicePairing(ACTOR, pairingInput)
      : workbench.completeTailscalePairing(ACTOR, pairingInput, peer);
    rehearsal?.seedCourseReceipt(device.device_id);
    const ticket = peer === undefined
      ? workbench.beginWebAuthnRegistration(ACTOR, { device_id: device.device_id })
      : undefined;
    const mobile = createMobileServices({ deps, verifier, origin: config.origin, rpId: config.rp_id });
    const tailscale = peer === undefined ? undefined
      : new TailscaleMobileAccess(deps, mobile.http, config.origin, device.device_id, peer);
    const laneSessions = typeof options.laneSessions === "function"
      ? options.laneSessions(root)
      : options.laneSessions;
    agentRuntime = laneSessions === undefined
      ? undefined
      : createRuntimeServices(deps, laneSessions);
    const conversationReader = rehearsal?.conversationReader ?? options.conversationReader;
    const conversations = conversationReader === undefined
      ? undefined
      : new ConversationReadService(deps, conversationReader, services.inbox);
    const conversationSearch = conversationReader === undefined || conversations === undefined
      ? undefined
      : new ConversationSearchService(deps, conversationReader, {
        conversations, read_pdf_page: readPrivatePdfPage, render_pdf_page: privatePdfPreview.render,
        read_office_section: readPrivateOfficeSection, read_archive: readPrivateArchive,
      });
    const cloudDocumentReader = rehearsal?.cloudDocumentReader ?? options.cloudDocumentReader;
    const cloudDocuments = cloudDocumentReader === undefined
      ? undefined
      : new CloudDocumentService(deps, cloudDocumentReader, services.inbox);
    const cloudDocumentAgent = cloudDocuments === undefined
      ? undefined
      : new CloudDocumentAgentService(cloudDocuments);
    const localWorkbenchAgent = new LocalWorkbenchAgentService({
      today: services.today,
      search: services.search,
      approvals: deviceApprovals,
    });
    const calendarTools = calendarSource === undefined ? undefined
      : createPrivateCalendarTools(calendarSource.read, clock, REHEARSAL_TIME_ZONE);
    const courseTools = rehearsal === undefined ? undefined
      : createPrivateCourseTools(db, (read) => read(rehearsal.courseRead), rehearsal.courseAccountId);
    const capabilitiesAgent = new PersonalAgentCapabilitiesService({
      approvals: deviceApprovals,
      clock,
      read: () => createPersonalAgentCapabilities({
        active_email_accounts: db.read((tx) =>
          tx.listAccounts().filter((account) =>
            account.service === "email" && account.state === "active"
          ).length
        ),
        shared_pc_folders: rehearsal === undefined ? 0 : 1,
        mobile_voice_input_configured: transcribeVoice !== undefined,
        audio_transcription_configured: options.transcribePrivateAudio !== undefined,
        audio_synthesis_configured: options.renderPrivateSpeech !== undefined,
        video_frames_configured: videoReaders !== undefined,
        connected_mcp_sources: 0,
        private_skills: 0,
        calendar_configured: calendarTools !== undefined,
        course_read_configured: courseTools !== undefined,
        feishu_group_read_configured: conversationSearch !== undefined,
        feishu_document_read_configured: cloudDocuments !== undefined,
        feishu_reply_enabled: false,
        feishu_send_enabled: false,
        smtp_single_plan_enabled: false,
        smtp_preview_only: false,
      }),
    });
    const privateInboxAgent = new PrivateInboxAgentService({
      deps,
      inbox: services.inbox,
      approvals: deviceApprovals,
    });
    const privateFactAgent = new PrivateFactAgentService({
      deps,
      facts: services.facts,
      approvals: deviceApprovals,
    });
    const privateCommitmentAgent = new PrivateCommitmentAgentService({
      deps,
      inbox: services.inbox,
      commitments: services.commitments,
      approvals: deviceApprovals,
    });
    const privateEmailDraftAgent = new PrivateEmailDraftAgentService({
      drafts: center.drafts,
      actions: center.actions,
      approvals: deviceApprovals,
    });
    const cloudDraftConnector = rehearsal === undefined ? undefined
      : new FakeCloudDraftCreateConnector({ steps: [{ kind: "response_lost" }] });
    const cloudDraftCreate = cloudDraftConnector === undefined ? undefined
      : new CloudDraftCreateService({
          deps, connector: cloudDraftConnector, registry, lock,
          sourceConnectorId: connector.connector_id,
        });
    const privateEmailReplyAgent = new PrivateEmailReplyAgentService({
      drafts: center.drafts,
      actions: center.actions,
      approvals: deviceApprovals,
    });
    const privateEmailForwardAgent = new PrivateEmailForwardAgentService({
      drafts: center.drafts,
      actions: center.actions,
      approvals: deviceApprovals,
    });
    const privateReviewAgent = new PrivateReviewAgentService({
      review: services.review,
      approvals: deviceApprovals,
      clock,
    });
    const privateRequestHistoryAgent =
      new PrivateRequestHistoryAgentService({
        deps,
        approvals: deviceApprovals,
      });
    const proactiveToolProviders: readonly PrivateLaneToolProvider[] = [
      calendarTools,
      conversationSearch,
      cloudDocumentAgent,
      capabilitiesAgent,
      localWorkbenchAgent,
      privateReviewAgent,
      privateRequestHistoryAgent,
    ].filter((provider) => provider !== undefined);
    const proactiveSuggestions = agentRuntime === undefined
      ? undefined
      : new ProactiveSuggestionService({
          deps,
          conversation: agentRuntime.conversation,
          ...(watch === undefined || readCalendar === undefined ? {} : {
            personalWatchPolicyId: watch.policy_id,
            readCalendar,
          }),
          readOnlyTools: (actor, context) =>
            proactiveToolProviders.flatMap((provider) =>
              provider.toolsFor(actor, context),
            ),
        });
    const privateProposalsAgent = proactiveSuggestions === undefined
      ? undefined
      : new PrivateProposalsAgentService({
          proposals: proactiveSuggestions,
          approvals: deviceApprovals,
        });
    const privateToolProviders = [
      calendarTools,
      courseTools,
      createPrivateChartAgentTools(renderPrivateChart),
      options.renderPrivateSpeech === undefined ? undefined : createPrivateSpeechAgentTools(options.renderPrivateSpeech),
      createPrivateWorkbookAgentTools(renderPrivateWorkbook),
      createPrivatePresentationAgentTools(renderPrivatePresentation),
      rehearsal === undefined ? undefined : createPrivatePcFileTools(rehearsal.pcFiles, {
        read_pdf_page: readPrivatePdfPage,
        render_pdf_page: privatePdfPreview.render,
        read_office_section: readPrivateOfficeSection,
        read_workbook_window: readPrivateWorkbookWindow,
        read_archive: readPrivateArchive,
        transcribe_audio: options.transcribePrivateAudio,
        read_video_frame: videoReaders?.readFrame,
        read_video_audio: videoReaders?.readAudio,
      }),
      conversationSearch,
      cloudDocumentAgent,
      capabilitiesAgent,
      localWorkbenchAgent,
      privateInboxAgent,
      privateFactAgent,
      privateCommitmentAgent,
      privateEmailDraftAgent,
      cloudDraftCreate === undefined ? undefined
        : createPrivateCloudDraftCreateTool(center.drafts, cloudDraftCreate),
      privateEmailReplyAgent,
      privateEmailForwardAgent,
      privateReviewAgent,
      privateRequestHistoryAgent,
      privateProposalsAgent,
    ].filter((provider) => provider !== undefined);
    const agentRequests = agentRuntime === undefined
      ? undefined
      : createMobileAgentRequestService({
          deps,
          conversation: agentRuntime.conversation,
          readPrivatePdfPage,
          renderPrivatePdfPage: privatePdfPreview.render,
          renderPrivatePdfReport,
          renderPrivateDocxReport,
          readPrivateOfficeSection,
          readPrivateWorkbookWindow,
          readPrivateArchive,
          transcribePrivateAudio: options.transcribePrivateAudio,
          readPrivateVideoFrame: videoReaders?.readFrame,
          readPrivateVideoAudio: videoReaders?.readAudio,
          ...(options.delegation === undefined ? {} : {
            delegation: {
              ...options.delegation,
              service: new AgentDelegationService(deps, options.delegation.runners, options.delegation.searchCodexSessions),
            },
          }),
          ...(privateToolProviders.length === 0 ? {} : { privateToolProviders }),
        });
    const observedStreams = new Map<string, {
      readonly firstOpenedAt: number;
      connections: number;
      firstText?: { readonly event: "delta" | "snapshot" | "done"; readonly elapsedMs: number };
    }>();
    const observeAgentStream: MobileHttpHandlerOptions["observeAgentStream"] = rehearsal === undefined
      ? undefined
      : (requestId, phase) => {
          const now = performance.now();
          let stream = observedStreams.get(requestId);
          if (stream === undefined) {
            stream = { firstOpenedAt: now, connections: 0 };
            observedStreams.set(requestId, stream);
          }
          if (phase === "open") stream.connections += 1;
          else stream.firstText ??= { event: phase, elapsedMs: Math.round(now - stream.firstOpenedAt) };
        };
    const handler = createMobileHttpHandler({
      services: mobile,
      tailscale,
      deviceApprovals,
      drafts: center.drafts,
      cloudDraftCreate,
      inbox: services.inbox,
      commitments: services.commitments,
      facts: services.facts,
      ledger: mobileLedger,
      review: services.review,
      ...(agentRequests === undefined ? {} : { agentRequests, pdfPreview: privatePdfPreview }),
      observeAgentStream,
      privatePcFiles: rehearsal?.pcFiles,
      privateWorkbookPreview: readPrivateWorkbookWindow,
          privateArchive: readPrivateArchive,
      transcribeVoice,
      renderReplySpeech: options.renderPrivateSpeech,
      ...(proactiveSuggestions === undefined
        ? {}
        : { proactiveSuggestions }),
      ...(cloudDocuments === undefined ? {} : { cloudDocuments }),
      ...(conversations === undefined ? {} : { conversations }),
      capabilities: capabilitiesAgent,
    });
    let registered = peer !== undefined;
    if (registered) workbench.lockSession(ACTOR);
    const code = randomBytes(32).toString("base64url");
    const enrollment = ticket === undefined ? undefined : createGate03Enrollment({
      boundary: mobile.http, clock, ticket, code, deviceId: device.device_id,
      complete: (proof) => {
        workbench.completeWebAuthnRegistration(ACTOR, proof);
        workbench.lockSession(ACTOR);
        registered = true;
      },
    });
    const backup = options.passwordPreview && initialPlan !== undefined ? createGate03PasswordLogin({
      origin: config.origin, rpId: config.rp_id, clock,
      readPreview: () => center.actions.getPreview(ACTOR, { plan_id: initialPlan.plan_id }),
    }) : undefined;
    const planPath = initialPlan === undefined ? undefined : `/mobile/plans/${initialPlan.plan_id}`;
    const messagePath = rehearsal === undefined ? undefined : `/mobile/message/plans/${rehearsal.messagePlan.plan_id}`;
    const getRoutes = new Set([
      ...GET_ROUTES,
      MOBILE_WEB_APP_MANIFEST_PATH,
      MOBILE_WEB_APP_ICON_PATH,
      "/mobile/capabilities",
      "/mobile/settings/page",
      ...(agentRequests === undefined ? [] : ["/mobile/review", "/mobile/review/page"]),
      ...(planPath === undefined || initialPlan === undefined ? [] : [
        planPath, `${planPath}/page`, mobileEmailLedgerPagePath(initialPlan.safe_ref),
      ]),
      ...(messagePath === undefined || rehearsal === undefined ? [] : [
        messagePath, `${messagePath}/page`,
        `/mobile/ledger/message_send/${rehearsal.messagePlan.safe_ref}/page`,
        `/mobile/course-submission/plans/${rehearsal.coursePlan.plan_id}/page`,
        `/mobile/ledger/course_submission/${rehearsal.coursePlan.safe_ref}/page`,
      ]),
      ...(cloudDocuments === undefined ? [] : ["/mobile/documents/page"]),
      ...(conversations === undefined ? [] : [
        "/mobile/conversations/page",
        "/mobile/conversations/available",
      ]),
    ]);
    const postRoutes = new Set([
      ...POST_ROUTES,
      ...(planPath === undefined ? [] : [`${planPath}/challenge`, `${planPath}/approve`, `${planPath}/dispatch`]),
      ...(messagePath === undefined ? [] : [
        `${messagePath}/challenge`, `${messagePath}/approve`, `${messagePath}/dispatch`,
      ]),
      ...(tailscale === undefined ? [] : ["/mobile/tailscale/session"]),
      ...(cloudDocuments === undefined ? [] : ["/mobile/documents/read", "/mobile/documents/add"]),
      ...(conversations === undefined ? [] : [
        "/mobile/conversations/read",
        "/mobile/conversations/add",
      ]),
    ]);
    // One shared budget limits anonymous challenge creation on this disposable host.
    let loginWindowStart = Date.parse(clock.now());
    let loginAttempts = 0;
    let accepting = true;
    let closing: Promise<void> | undefined;
    let proactiveWork: Promise<void> | undefined;
    const pending = new Set<Promise<Response>>();
    const runProactiveCycle = watch === undefined || proactiveSuggestions === undefined
      ? undefined
      : (): Promise<void> => {
          proactiveWork ??= Promise.resolve().then(async () => {
            if (!accepting || !registered) return;
            scheduler.tick(ACTOR);
            await proactiveSuggestions.runOnce(pairedDeviceActor(device.device_id));
          }).finally(() => { proactiveWork = undefined; });
          return proactiveWork;
        };
    async function handleAccepted(request: Request, trustedPeer?: TailscalePeer): Promise<Response> {
      const response = enrollment === undefined ? undefined : await enrollment.handle(request);
      if (response !== undefined) return response;
      if (!accepting) return rejected(503, "host_closed");
      if (backup !== undefined) {
        const response = await backup.handle(request);
        if (response !== undefined) return response;
        if (!accepting) return rejected(503, "host_closed");
      }
      const path = new URL(request.url).pathname;
      const routes = request.method === "GET" ? getRoutes : request.method === "POST" ? postRoutes : undefined;
      const inboxRoute =
        /^\/mobile\/inbox\/[a-z0-9][a-z0-9._-]{0,63}(?:\/(?:page|triage|confirm))?$/u.test(
          path,
        );
      const draftRoute = agentRequests !== undefined && request.method === "GET" &&
        /^\/mobile\/drafts\/[a-z0-9][a-z0-9._-]{0,159}(?:\/page)?$/u.test(
          path,
        );
      const factMatch = agentRequests === undefined ? null : matchMobileFactPath(path);
      const factRoute = factMatch !== null && request.method === (
        factMatch[2] === undefined || factMatch[2] === "page" ? "GET" : "POST"
      );
      const agentEmailRoute = agentRequests !== undefined && (
        (request.method === "GET" && (
          /^\/mobile\/plans\/[a-z0-9][a-z0-9._-]{0,159}(?:\/page)?$/u.test(path) ||
          /^\/mobile\/ledger\/email_action\/[a-z0-9][a-z0-9._-]{0,159}\/page$/u.test(path)
        )) ||
        (request.method === "POST" &&
          /^\/mobile\/plans\/[a-z0-9][a-z0-9._-]{0,159}\/(?:challenge|approve|dispatch)$/u.test(path))
      );
      const agentRoute =
        path === "/mobile/agent" || path.startsWith("/mobile/agent/");
      const cloudDraftRoute = cloudDraftCreate !== undefined &&
        matchMobileCloudDraftCreatePath(path) !== null;
      const proactiveRoute = proactiveSuggestions !== undefined && request.method === "POST" &&
        /^\/mobile\/proactive\/suggestion_prompt_[a-z0-9][a-z0-9._-]{0,159}\/(?:approve|snooze|dismiss|revise)$/u.test(
          path,
        );
      if (
        !routes?.has(path) &&
        !inboxRoute &&
        !draftRoute &&
        !factRoute &&
        !agentEmailRoute &&
        !cloudDraftRoute &&
        !agentRoute &&
        !proactiveRoute
      ) {
        return rejected(404, "not_found");
      }
      if (!registered && (path === "/mobile/login/begin" || path === "/mobile/login/complete")) {
        return rejected(403, "forbidden");
      }
      if (path === "/mobile/login/begin") {
        const now = Date.parse(clock.now());
        if (now - loginWindowStart >= 60_000) {
          loginWindowStart = now;
          loginAttempts = 0;
        }
        if (loginAttempts >= 24) return rejected(429, "rate_limited");
        loginAttempts += 1;
      }
      return handler.handle(request, trustedPeer);
    }
    function handle(request: Request, trustedPeer?: TailscalePeer): Promise<Response> {
      if (!accepting) return Promise.resolve(rejected(503, "host_closed"));
      const work = handleAccepted(request, trustedPeer);
      pending.add(work);
      return work.finally(() => { pending.delete(work); });
    }
    function stopAccepting(): void {
      if (!accepting) return;
      accepting = false;
      enrollment?.clear();
      backup?.revoke();
      mobile.http.revokeDevice(device.device_id);
    }
    function close(): Promise<void> {
      stopAccepting();
      // HTTP connections can close before their application work settles.
      closing ??= Promise.allSettled(pending).then(async () => {
        try {
          await agentRuntime?.conversation.close();
        } finally {
          await Promise.allSettled([proactiveWork]);
          dispose();
        }
      });
      return closing;
    }
    function revoke(): boolean {
      enrollment?.clear();
      backup?.revoke();
      registered = false;
      mobile.http.revokeDevice(device.device_id);
      return db.transaction((tx) => applyControlCommand(deps, tx, "device.revoke", {
        kind: "device", id: device.device_id,
      }, clock.now())).kind === "applied";
    }
    function delegationStatus() {
      const records = db.read((tx) =>
        tx.listMobileAgentRequests(actorKey(pairedDeviceActor(device.device_id)))
          .flatMap(({ request_id }) => tx.listAgentDelegations(request_id)));
      const byId = new Map(records.map((record) => [record.id, record]));
      return records.map((record) => {
        const session = "selection" in record ? record.selection.session : undefined;
        const original = session?.mode === "resume" ? byId.get(session.delegation_id) : undefined;
        const reused = original?.state === "completed" && "run" in record &&
          original.run.session_ref === record.run.session_ref;
        return {
          state: record.state,
          ...(session === undefined ? {} : { mode: session.mode }),
          ...(session?.mode === "resume" ? { reusedSession: reused } : {}),
          ...(record.state === "completed" ? { sourceCount: record.result.sources.length } : {}),
        };
      });
    }
    const inspectDelegations = agentRequests !== undefined && options.delegation !== undefined
      ? delegationStatus
      : undefined;
    const finalDelegationStatus = inspectDelegations === undefined ? undefined : async () => {
      await Promise.allSettled(pending);
      return inspectDelegations();
    };

    function status() {
      const receipt = db.read((tx) => {
        const latestSend = connector.sent.at(-1);
        const plan = latestSend === undefined
          ? initialPlan
          : tx.findActionPlanByOperation(makeOperationId(latestSend.operation_id));
        return plan === undefined ? undefined : tx.findReceiptByPlan(plan.plan_id);
      });
      const requests = observeAgentStream === undefined ? undefined : db.read((tx) =>
        tx.listMobileAgentRequests(actorKey(pairedDeviceActor(device.device_id))));
      return {
        sends: connector.sendCount, queries: connector.queryCount,
        execution: receipt?.execution_state ?? null, verification: receipt?.verification ?? null,
        queriesMatchSend: connector.queryCount > 0 && connector.queries.every(
          ({ operation_id }) => operation_id === connector.sent[0]?.operation_id,
        ),
        ...(requests === undefined ? {} : {
          agent: {
            requests: requests.length,
            requestsWithRun: requests.filter(({ run_id }) => run_id !== undefined).length,
            recent: requests.slice(0, 5).map(({ request_id, state }) => {
              const stream = observedStreams.get(request_id);
              return { state, streamConnections: stream?.connections ?? 0, firstText: stream?.firstText ?? null };
            }),
          },
        }),
        ...(inspectDelegations === undefined ? {} : { delegations: inspectDelegations() }),
        ...(rehearsal === undefined ? {} : {
          messageReplies: rehearsal.connector.replies.length,
          messageQueries: rehearsal.connector.queryCount,
          courseReadbacks: rehearsal.courseReadbacks(),
          cloudDraftCreates: cloudDraftConnector?.createCount,
          cloudDraftUpdates: cloudDraftConnector?.updated.length,
          cloudDraftDeletes: cloudDraftConnector?.deleted.length,
          cloudDraftQueries: cloudDraftConnector?.queryCount,
          cloudDraftReads: cloudDraftConnector?.read.length,
        }),
      };
    }
    return {
      config, enrollment: { code, deviceId: device.device_id, expiresAt: ticket?.expires_at ?? pairing.expires_at },
      backupLogin: backup?.localCredentials,
      handle, revoke, status, stopAccepting, close, runProactiveCycle, finalDelegationStatus,
    };
  } catch (error) {
    dispose();
    throw error;
  }
}

async function main(): Promise<void> {
  const [mode, file, option, ...extra] = process.argv.slice(2);
  const passwordPreview = option === "--password-preview" && (mode === "--check" || mode === "--listen");
  if ((mode !== "--check" && mode !== "--check-tls" && mode !== "--check-bind" && mode !== "--check-tailscale" && mode !== "--listen") ||
      file === undefined || extra.length !== 0 || (option !== undefined && !passwordPreview)) {
    throw new Error("Usage: gate03MobileHost.js (--check | --check-tls | --check-bind | --check-tailscale | --listen) <config.json> [--password-preview]");
  }
  if (mode === "--listen" && (!process.stdin.isTTY || !process.stdout.isTTY)) {
    throw new Error("An interactive local terminal is required");
  }
  const config = assertGate03Config(JSON.parse(readFileSync(file, "utf8")) as unknown);
  if (mode === "--check-tls") {
    preflightGate03Tls(config);
    console.log("GATE-03 TLS preflight: local material valid; no socket bound");
    return;
  }
  if (mode === "--check-bind") {
    preflightGate03Bind(config);
    console.log("GATE-03 bind preflight: address assigned; no TCP listener observed on this port; no socket bound");
    return;
  }
  const credentials = mode === "--listen" ? loadGate03TlsMaterial(config) : undefined;
  const peer = mode === "--check-tailscale" ? { node_id: "synthetic-gate03-phone", user_id: "1" } : undefined;
  const host = createSyntheticMobileHost(config, new SystemClock(), {
    passwordPreview, ...(peer === undefined ? {} : { tailscalePeer: peer }),
  });
  try {
    if (peer !== undefined) {
      const login = await host.handle(new Request(`${host.config.origin}/mobile/tailscale/session`, {
        method: "POST", headers: { origin: host.config.origin },
      }), peer);
      const cookie = login.headers.get("set-cookie")?.split(";", 1)[0];
      if (login.status !== 200 || cookie === undefined) throw new Error("GATE-03 offline Tailscale login check failed");
      const pending = await host.handle(new Request(`${host.config.origin}/mobile/pending`, { headers: { cookie } }), peer);
      if (pending.status !== 200) throw new Error("GATE-03 offline Tailscale preview check failed");
      console.log("GATE-03 offline: Tailscale fixture login and pending view ready; no TLS files read; no socket bound");
      return;
    }
    if (credentials === undefined) {
      const page = await host.handle(new Request(`${host.config.origin}/mobile/enroll`));
      if (page.status !== 200) throw new Error("GATE-03 offline enrollment page check failed");
      if (host.backupLogin !== undefined) {
        const login = await host.handle(new Request(`${host.config.origin}${host.backupLogin.loginPath}`));
        if (login.status !== 200) throw new Error("GATE-03 offline password login page check failed");
        console.log("GATE-03 offline: backup login route ready");
      }
      console.log("GATE-03 offline: enrollment route ready; no TLS files read; no socket bound");
      return;
    }
    await listenGate03MobileHost(host, credentials);
  } finally {
    await host.close();
  }
}

export async function listenGate03MobileHost(
  host: ReturnType<typeof createSyntheticMobileHost>,
  credentials: ReturnType<typeof loadGate03TlsMaterial>,
  tailscaleExecutable?: string,
): Promise<void> {
  const server = createGate03HttpsServer(
    host.config, credentials, host.handle,
    tailscaleExecutable === undefined ? undefined : { tailscaleExecutable },
  );
  await new Promise<void>((ready, failed) => {
    server.once("error", failed);
    server.listen(host.config.port, host.config.bind_host, () => {
      server.removeListener("error", failed);
      ready();
    });
  });
  await new Promise<void>((done, failed) => {
    const terminal = createInterface({ input: process.stdin, output: process.stdout });
    let stopping = false;
    const stop = (): void => {
      if (stopping) return;
      stopping = true;
      host.stopAccepting();
      clearTimeout(deadline);
      clearInterval(proactiveTimer);
      process.off("SIGINT", stop);
      process.off("SIGTERM", stop);
      terminal.close();
      server.close((error) => {
        if (error !== undefined) failed(error);
        else done();
      });
      server.closeEventStreams();
    };
    const deadline = setTimeout(stop, HOST_TTL_MS);
    const proactiveTimer = host.runProactiveCycle === undefined ? undefined : setInterval(() => {
      void host.runProactiveCycle?.().catch(() => {
        console.error("GATE-03 synthetic proposal cycle failed");
      });
    }, REHEARSAL_WATCH_INTERVAL_MS);
    terminal.on("close", stop);
    terminal.on("SIGINT", stop);
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    terminal.on("line", (line) => {
      switch (line.trim()) {
        case "status": console.log(JSON.stringify(host.status())); break;
        case "revoke": console.log(host.revoke() ? "Test device revoked" : "No change to device state"); break;
        case "stop": stop(); break;
        default: console.log("Local commands: status, revoke, stop");
      }
    });
    if (tailscaleExecutable === undefined) {
      console.log(`${host.config.origin}/mobile/enroll`);
      console.log(`One-time enrollment code (until ${host.enrollment.expiresAt}): ${host.enrollment.code}`);
    } else {
      console.log(`${host.config.origin}/mobile`);
    }
    console.log(`Test device: ${host.enrollment.deviceId}`);
    if (host.backupLogin !== undefined) {
      const { loginPath, username, password } = host.backupLogin;
      console.log(`Read-only backup login: ${host.config.origin}${loginPath}`);
      console.log(`Synthetic backup account: ${username}`);
      console.log(`Synthetic backup password: ${password}`);
    }
    console.log("Local commands: status, revoke, stop");
  });
  if (host.finalDelegationStatus !== undefined) {
    console.log(JSON.stringify({ finalDelegations: await host.finalDelegationStatus() }));
  }
}

if (import.meta.main) {
  void main().catch((error: unknown) => {
    if (error instanceof Gate03TlsError) console.error(`GATE-03 TLS preflight failed: ${error.code}`);
    else if (error instanceof Gate03BindError) console.error(`GATE-03 bind preflight failed: ${error.code}`);
    else console.error("GATE-03 failed. Check the mode, local TLS configuration and terminal.");
    process.exitCode = 1;
  });
}
