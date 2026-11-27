/**
 * 安全日志端口。
 *
 * 日志只接受固定事件名和受限字段；没有 free-form message，也不接受正文、标题、
 * 收件人、URL、路径或异常原文。需要诊断时只记录稳定 code 与数值。
 */

import type {
  CommitmentState,
  FactState,
  InboxState,
} from "../contracts/common.js";
import type { AutomationState, DeviceState } from "../contracts/entities.js";
import type { ApprovalChallengeState, DeviceHostState } from "../contracts/device.js";
import type { ErrorCode } from "../contracts/errors.js";
import type { Lane, RunState } from "../contracts/lane.js";
import type { IpcChannel, IpcMethod, IpcSurface } from "../contracts/ipc.js";
import type {
  AccountState,
  ActionExecutionState,
  ActionVerificationState,
  DeliveryState,
} from "../contracts/action.js";
import type { AuthSessionState } from "../contracts/auth.js";

export const COMMAND_NAMES = [
  "capturePrivate",
  "captureExternal",
  "captureSystem",
  "readCloudDocument",
  "addCloudDocumentToInbox",
  "listConversations",
  "readConversation",
  "addConversationMessageToInbox",
  "prepareConversationReply",
  "prepareConversationMessage",
  "readEmailWindow",
  "readStoredEmailAttachment",
  "listCourses",
  "listAssignments",
  "readAssignment",
  "readSubmission",
  "preflightCourseFiles",
  "prepareUploadPlan",
  "approveUploadPlan",
  "discardUploadPlan",
  "dispatchCourseUpload",
  "prepareSubmissionPlan",
  "prepareResubmitPlan",
  "approveSubmissionPlan",
  "discardSubmissionPlan",
  "dispatchCourseSubmit",
  "reconcileCourseSubmission",
  "connectSyntheticSocialAccount",
  "prepareSocialReactPlan",
  "approveSocialReactPlan",
  "dispatchSocialReact",
  "reconcileSocialReact",
  "getSocialReactStatus",
  "getSocialReactPlan",
  "listSocialReactPlans",
  "connectSyntheticMessageAccount",
  "connectVerifiedMessageAccount",
  "prepareMessageSendPlan",
  "approveMessageSendPlan",
  "dispatchMessageSend",
  "reconcileMessageSend",
  "previewMessageSendPlan",
  "getMessageSendStatus",
  "getMessageSendPlan",
  "listMessageSendPlans",
  "triageInbox",
  "listDeviceInbox",
  "getDeviceInboxDetail",
  "acceptInbox",
  "dismissInbox",
  "deferInbox",
  "resumeInbox",
  "archiveInbox",
  "confirmCommitment",
  "startCommitment",
  "updateCommitment",
  "waitCommitment",
  "resumeCommitment",
  "completeCommitment",
  "cancelCommitment",
  "dismissCommitment",
  "proposeFact",
  "confirmFact",
  "rejectFact",
  "correctFact",
  "forget",
  "getToday",
  "getSafeTodaySummary",
  "getLocalReview",
  "getDeviceLocalReview",
  "runScheduledReview",
  "runScheduledReviewTick",
  "rebuildSearchIndex",
  "search",
  "submitLaneRequest",
  "steerRun",
  "abortRun",
  "getSafeRunStatus",
  "prepareProjection",
  "approveProjection",
  "consumeProjection",
  "revokeProjection",
  "getSafeProjectionStatus",
  "connectSyntheticAccount",
  "connectDeclaredEmailAccount",
  "connectConnectorAccount",
  "pauseAccount",
  "resumeAccount",
  "expireAccount",
  "revokeAccount",
  "putCredential",
  "removeCredential",
  "grantCredentialScopes",
  "prepareAction",
  "prepareActionFromDraft",
  "prepareEmailDraft",
  "findDeviceEmailDrafts",
  "reviseEmailDraft",
  "getEmailDraftPreview",
  "listEmailDrafts",
  "discardEmailDraft",
  "getActionPreview",
  "approveAction",
  "dispatchAction",
  "cancelAction",
  "reconcileAction",
  "recoverPendingActions",
  "getActionMaintenanceView",
  "getLedgerMaintenance",
  "reconcileLedgerItem",
  "retryLedgerNotification",
  "getActionReceipt",
  "getSafeActionStatus",
  "relayNotifications",
  "retryNotification",
  "applyControlCommand",
  "getSafeDeliveryStatus",
  "acknowledgeDelivery",
  "openWorkbenchSession",
  "lockWorkbenchSession",
  "getWorkbenchSnapshot",
  "getWorkbenchInboxDetail",
  "getWorkbenchActionPreview",
  "correctWorkbenchCommitment",
  "updateWorkbenchFact",
  "approveWorkbenchAction",
  "dispatchWorkbenchAction",
  "resolveWorkbenchDeepLink",
  "resolveWorkbenchLedgerLink",
  "getApprovalContext",
  "getTargetPrecheck",
  "getFinalPreview",
  "getWorkbenchResources",
  "callPublicMcpTool",
  "loadSkillSnapshot",
  "compareResourceVersions",
  "diagnoseResources",
  "activateResource",
  "disableResource",
  "listResourceActivations",
  "startMcpTransport",
  "stopMcpTransport",
  "callMcpTransportTool",
  "listMcpTransportTools",
  "getMcpTransportStatus",
  "listMcpTransports",
  "listWorkbenchDevices",
  "listWorkbenchAutomations",
  "runAutomationTick",
  "listSuggestions",
  "snoozeSuggestion",
  "dismissSuggestion",
  "acceptSuggestion",
  "registerDevice",
  "registerAutomation",
  "beginDevicePairing",
  "completeDevicePairing",
  "beginWebAuthnRegistration",
  "completeWebAuthnRegistration",
  "beginWebAuthnLogin",
  "completeWebAuthnLogin",
  "requestDeviceApprovalChallenge",
  "approveDeviceAction",
  "approveDeviceActionWithWebAuthn",
  "dispatchDeviceApprovedPlan",
  "requestSocialDeviceApprovalChallenge",
  "approveDeviceSocialPlan",
  "approveDeviceSocialPlanWithWebAuthn",
  "dispatchDeviceApprovedSocialPlan",
  "requestCourseSubmissionDeviceApprovalChallenge",
  "approveDeviceCourseSubmissionPlan",
  "approveDeviceCourseSubmissionPlanWithWebAuthn",
  "dispatchDeviceApprovedCourseSubmissionPlan",
  "requestMessageDeviceApprovalChallenge",
  "approveDeviceMessagePlan",
  "approveDeviceMessagePlanWithWebAuthn",
  "dispatchDeviceApprovedMessagePlan",
  "listDevicePending",
  "getDevicePlanPreview",
  "getDeviceSocialPlanPreview",
  "getDeviceCourseSubmissionPlanPreview",
  "getDeviceMessagePlanPreview",
  "getDeviceDraftPreview",
  "reviseDeviceDraft",
  "listMobileCommitmentCandidates",
  "bindDeviceDraftCommitment",
  "returnDeviceActionForRevision",
  "dispatchDeviceAction",
  "getDeviceActionPage",
  "downloadDeviceAttachment",
  "getDeviceHostStatus",
  "handleFeishuMessage",
  "getFeishuInboundReceipt",
  "handleFeishuEvent",
  "getFeishuEventReceipt",
  "ingestObservation",
  "getObservationReceipt",
  "pollObservations",
  "listObservationFailures",
  "getInboundFailureProjection",
  "recoverInboundFailure",
  "recoverInboundFailures",
  "runScheduledSources",
  "getFeishuDeepLinkStatus",
  "beginAccountAuth",
  "completeAccountAuth",
  "verifyAccountAuthSubject",
  "refreshAccountAuth",
  "revokeAccountAuth",
  "getAccountAuthStatus",
  "getAccountAuthMaintenance",
  "getAuthAdapterReadiness",
  "getPublicProviderReadiness",
  "getMobilePublicModelCatalog",
  "registerImprovementCandidate",
  "recordImprovementEvaluation",
  "recordCourseMappingCheck",
  "recordImprovementIsolation",
  "rejectImprovementCandidate",
  "approveImprovementCandidate",
  "consumeImprovementApproval",
  "getImprovementCandidateReview",
  "listImprovementCandidates",
  "getPrivateSkillBoundary",
  "verifyPrivateSkillSnapshot",
  "requestPrivateSkillLoad",
  "activateExtensionSlot",
  "rollbackExtensionSlot",
  "settleExtensionActivation",
  "listExtensionActivations",
  "getExtensionRecovery",
  "pinExtensionTask",
  "releaseExtensionTask",
  "disableExtensionSlot",
  "resumeExtensionSlot",
  "listExtensionTasks",
  "getExtensionRetention",
  "recordExtensionAcceptance",
  "listExtensionAcceptances",
  "decideExtensionChange",
  "listExtensionChanges",
  "getExtensionChangeReview",
  "stopImprovementRequest",
  "getImprovementBudget",
  "getImprovementRetention",
  "registerEmailVariant",
  "listEmailVariants",
  "registerCloudDraft",
  "listCloudDrafts",
  "prepareCloudDraftCreate",
  "prepareCloudDraftUpdate",
  "prepareCloudDraftDelete",
  "approveCloudDraftCreate",
  "dispatchCloudDraftCreate",
  "dispatchCloudDraftUpdate",
  "dispatchCloudDraftDelete",
  "reconcileCloudDraftCreate",
  "reconcileCloudDraftUpdate",
  "reconcileCloudDraftDelete",
  "observeCloudDraft",
  "applyDeclarativeMapping",
  "listDeclarativeMappings",
  "registerCourseReadCandidate",
  "listCourseReadCandidates",
  "stageWorkspacePatchFile",
  "recoverWorkspacePatch",
  "rollbackWorkspacePatch",
  "listWorkspacePatches",
  "preflightWorkspacePatch",
  "prepareWorkspacePatch",
  "interruptWorkspacePatch",
  "resolveWorkspacePatch",
  "saveWorkspacePatchLog",
] as const;

export type CommandName = (typeof COMMAND_NAMES)[number];

export type EntityKind =
  | "inbox_item"
  | "commitment"
  | "fact"
  | "tombstone"
  | "search"
  | "run"
  | "projection"
  | "account"
  | "credential"
  | "email_draft"
  | "action_plan"
  | "action_receipt"
  | "delivery"
  | "device"
  | "approval_challenge"
  | "automation"
  | "feishu_message"
  | "auth_session";

export type SafeLogState =
  | InboxState
  | CommitmentState
  | FactState
  | RunState
  | AccountState
  | ActionExecutionState
  | ActionVerificationState
  | DeliveryState
  | DeviceState
  | ApprovalChallengeState
  | DeviceHostState
  | AutomationState
  | AuthSessionState;

export type SafeLogEvent =
  | "command.succeeded"
  | "command.failed"
  | "store.opened"
  | "store.closed"
  | "soak.gap"
  | "soak.persist_failed"
  | "source.run"
  | "source.poll_failed"
  | "search.rebuilt"
  | "run.started"
  | "run.settled"
  | "run.failed"
  | "mobile_agent.persistence_failed"
  | "projection.prepared"
  | "projection.approved"
  | "projection.consumed"
  | "projection.revoked"
  | "account.connected"
  | "account.paused"
  | "account.resumed"
  | "account.expired"
  | "account.revoked"
  | "credential.added"
  | "credential.rotated"
  | "credential.removed"
  | "draft.prepared"
  | "draft.revised"
  | "draft.commitment_bound"
  | "draft.bindings_invalidated"
  | "draft.discarded"
  | "action.prepared"
  | "action.approved"
  | "action.cancelled"
  | "action.expired"
  | "action.dispatch_intent"
  | "action.dispatched"
  | "action.succeeded"
  | "action.failed"
  | "action.unknown"
  | "action.verified"
  | "action.mismatch"
  | "action.reconciled"
  | "action.recovery_unknown"
  | "notification.queued"
  | "notification.deferred"
  | "notification.delivered"
  | "notification.retry_wait"
  | "notification.failed"
  | "notification.acked"
  | "workbench.opened"
  | "workbench.locked"
  | "workbench.denied"
  | "device.registered"
  | "device.pairing_started"
  | "device.paired"
  | "device.pairing_rejected"
  | "device.challenge_issued"
  | "device.challenge_invalidated"
  | "device.approved"
  | "device.returned_for_revision"
  | "device.webauthn_registration_started"
  | "device.webauthn_registered"
  | "device.webauthn_registration_rejected"
  | "device.webauthn_approved"
  | "device.webauthn_login_started"
  | "device.webauthn_logged_in"
  | "device.webauthn_login_rejected"
  | "device.attachment_exported"
  | "device.host_status"
  | "device.frozen"
  | "device.revoked"
  | "automation.registered"
  | "automation.paused"
  | "automation.tick"
  | "review.tick"
  | "suggestion.proposed"
  | "suggestion.snoozed"
  | "suggestion.dismissed"
  | "suggestion.accepted"
  | "suggestion.expired"
  | "proactive.cycle_failed"
  | "proactive.revision_failed"
  | "calendar.canvas_read_failed"
  | "control.command_applied"
  | "control.command_rejected"
  | "feishu.command_rejected"
  | "feishu.safe_notice"
  | "feishu.edge_rejected"
  | "auth.challenge_issued"
  | "auth.session_started"
  | "auth.session_ready"
  | "auth.refreshed"
  | "auth.revoked"
  | "auth.subject_changed"
  | "email.read"
  | "resource.transport_started"
  | "resource.transport_failed"
  | "resource.transport_stopped"
  | "observation.polled"
  | "observation.poll_failed"
  | "observation.dead_lettered"
  | "observation.failure_record_failed"
  | "observation.failure_clear_failed"
  | "observation.failure_notify_failed"
  | "observation.failure_recovered"
  | "observation.failures_recovered"
  | "ipc.started"
  | "ipc.stopped"
  | "ipc.rejected"
  | "ipc.replayed";

export interface SafeLogFields {
  readonly command?: CommandName | undefined;
  readonly code?: ErrorCode | undefined;
  readonly entity_kind?: EntityKind | undefined;
  readonly state?: SafeLogState | undefined;
  readonly revision?: number | undefined;
  readonly generation?: number | undefined;
  readonly count?: number | undefined;
  readonly duration_ms?: number | undefined;
  readonly run_id?: string | undefined;
  readonly phase?: "complete" | "fail" | undefined;
  readonly projection_id?: string | undefined;
  readonly lane?: Lane | undefined;
  readonly retry_count?: number | undefined;
  readonly input_tokens?: number | undefined;
  readonly output_tokens?: number | undefined;
  readonly total_tokens?: number | undefined;
  readonly plan_id?: string | undefined;
  readonly draft_id?: string | undefined;
  readonly draft_revision?: number | undefined;
  readonly approval_id?: string | undefined;
  readonly intent_id?: string | undefined;
  readonly receipt_id?: string | undefined;
  readonly delivery_id?: string | undefined;
  readonly action_type?: string | undefined;
  readonly verification?: ActionVerificationState | undefined;
  readonly attachment_count?: number | undefined;
  readonly device_id?: string | undefined;
  readonly automation_id?: string | undefined;
  readonly account_id?: string | undefined;
  readonly suggestion_id?: string | undefined;
  readonly pairing_id?: string | undefined;
  readonly challenge_id?: string | undefined;
  readonly resource_id?: string | undefined;
  readonly channel?: IpcChannel | undefined;
  readonly peer_surface?: IpcSurface | undefined;
  readonly method?: IpcMethod | undefined;
}

export interface SafeLogger {
  info(event: SafeLogEvent, fields?: SafeLogFields): void;
  warn(event: SafeLogEvent, fields?: SafeLogFields): void;
  error(event: SafeLogEvent, fields?: SafeLogFields): void;
}

const FIELD_ALLOWLIST: Readonly<Record<keyof SafeLogFields, true>> = {
  command: true,
  code: true,
  entity_kind: true,
  state: true,
  revision: true,
  generation: true,
  count: true,
  duration_ms: true,
  run_id: true,
  phase: true,
  projection_id: true,
  lane: true,
  retry_count: true,
  input_tokens: true,
  output_tokens: true,
  total_tokens: true,
  plan_id: true,
  draft_id: true,
  draft_revision: true,
  approval_id: true,
  intent_id: true,
  receipt_id: true,
  delivery_id: true,
  action_type: true,
  verification: true,
  attachment_count: true,
  device_id: true,
  automation_id: true,
  account_id: true,
  suggestion_id: true,
  pairing_id: true,
  challenge_id: true,
  resource_id: true,
  channel: true,
  peer_surface: true,
  method: true,
};

const NUMERIC_FIELDS = new Set<keyof SafeLogFields>([
  "revision",
  "generation",
  "count",
  "duration_ms",
  "retry_count",
  "input_tokens",
  "output_tokens",
  "total_tokens",
  "attachment_count",
  "draft_revision",
]);

export interface JsonLineSafeLoggerOptions {
  readonly sink?: (line: string) => void;
  readonly now?: () => string;
}

/**
 * 兜底过滤：即使调用方传入多余字段，也只序列化白名单内的标量。
 */
export class JsonLineSafeLogger implements SafeLogger {
  private readonly sink: (line: string) => void;
  private readonly now: () => string;

  constructor(options: JsonLineSafeLoggerOptions = {}) {
    this.sink = options.sink ?? ((line) => process.stderr.write(`${line}\n`));
    this.now = options.now ?? (() => new Date().toISOString());
  }

  info(event: SafeLogEvent, fields: SafeLogFields = {}): void {
    this.write("info", event, fields);
  }

  warn(event: SafeLogEvent, fields: SafeLogFields = {}): void {
    this.write("warn", event, fields);
  }

  error(event: SafeLogEvent, fields: SafeLogFields = {}): void {
    this.write("error", event, fields);
  }

  private write(level: string, event: SafeLogEvent, fields: SafeLogFields): void {
    const record: Record<string, string | number> = {
      ts: this.now(),
      level,
      event,
    };
    for (const key of Object.keys(fields) as (keyof SafeLogFields)[]) {
      if (FIELD_ALLOWLIST[key] !== true) {
        continue;
      }
      const value = fields[key];
      if (value === undefined) {
        continue;
      }
      if (NUMERIC_FIELDS.has(key)) {
        if (typeof value === "number" && Number.isFinite(value)) {
          record[key] = value;
        }
        continue;
      }
      if (typeof value === "string") {
        record[key] = value;
      }
    }
    this.sink(JSON.stringify(record));
  }
}

export class NullSafeLogger implements SafeLogger {
  info(_event: SafeLogEvent, _fields: SafeLogFields = {}): void {}

  warn(_event: SafeLogEvent, _fields: SafeLogFields = {}): void {}

  error(_event: SafeLogEvent, _fields: SafeLogFields = {}): void {}
}
