/**
 * 私有领域存储端口。
 *
 * 事务内的读-写-提交由适配器保证原子性；application 不直接拼接 SQL。
 * 对象正文只在这一端口内以 string 出现，调用方必须留在 private lane。
 */

import type { ObjectRef, TombstoneTargetKind } from "../contracts/common.js";
import type { AgentDelegationRecord } from "../contracts/agentDelegation.js";
import type { MobileUploadDraftFile, MobileUploadDraftText, MobileUploadRecord } from "../contracts/mobileUploads.js";
import type {
  AccountConnection,
  ActionApproval,
  ActionPlan,
  ActionReceipt,
  DeliveryAck,
  DeliveryRecord,
  DeliveryState,
  DispatchIntent,
  EmailDraft,
  NotificationOutboxEntry,
  NotificationSourceKind,
  OutboxState,
} from "../contracts/action.js";
import type {
  ApprovalChallenge,
  DevicePairing,
  WebAuthnLoginChallenge,
  WebAuthnRegistrationChallenge,
} from "../contracts/device.js";
import type { CredentialMetadata } from "../contracts/credential.js";
import type {
  ActivityRecord,
  AutomationOccurrence,
  AutomationPolicy,
  CaptureRequestRecord,
  Commitment,
  DeviceRegistration,
  NewObject,
  PersonalFact,
  SearchDoc,
  SearchEntityKind,
  StoredObject,
  Suggestion,
  SuggestionPrompt,
  ProposalStepState,
  SuggestionPromptRun,
  SuppressionTombstone,
  InboxItem,
} from "../contracts/entities.js";
import type { FeishuReceipt } from "../contracts/feishu.js";
import type { FeishuEventReceipt } from "../contracts/feishuEvent.js";
import type {
  MobileAgentArtifactRecord,
  MobileAgentHandoffRecord,
  MobileAgentRequestRecord,
  MobileAgentSessionCheckpointRecord,
  MobileAgentWorkItemRecord,
} from "../contracts/mobile.js";
import type {
  ObservationFailureRecord,
  ObservationReceipt,
  ObservationScopeKind,
} from "../contracts/observation.js";
import type { ProjectionGrantRecord } from "../contracts/lane.js";
import type { ResourceActivationRecord } from "../contracts/resources.js";
import type { CloudDraft } from "../contracts/cloudDraft.js";
import type {
  CloudDraftCreateRecord,
} from "../contracts/cloudDraftCreate.js";
import type {
  CourseSubmissionDispatch,
  CourseSubmissionAcknowledgment,
  CourseSubmissionPlan,
  CourseUploadDispatch,
  CourseUploadPlan,
} from "../contracts/course.js";
import type {
  SocialReactDispatch,
  SocialReactPlan,
} from "../contracts/social.js";
import type {
  MessageSendDispatch,
  MessageSendPlan,
} from "../contracts/message.js";
import type {
  ApprovalChallengeId,
  ApprovalId,
  AutomationId,
  CommitmentId,
  CourseSubmissionDispatchId,
  CourseUploadDispatchId,
  CredentialId,
  DeliveryId,
  DeviceId,
  DraftId,
  FactId,
  InboxItemId,
  IntentId,
  OutboxId,
  PairingId,
  PlanId,
  ProjectionId,
  SubmissionPlanId,
  SuggestionId,
  UploadPlanId,
  WorkItemId,
} from "../contracts/ids.js";

export interface DomainTransaction {
  insertObject(
    object: NewObject,
    now: string,
    maxContentBytes?: number | undefined,
  ): StoredObject;
  getObject(ref: ObjectRef): StoredObject;
  replaceObject(ref: ObjectRef, content: string, now: string): StoredObject;
  deleteObject(ref: ObjectRef): "deleted" | "absent";
  countObjects(): number;
  totalObjectBytes(): number;

  findInboxItem(inboxItemId: InboxItemId): InboxItem | undefined;
  /**
   * 按外部键查找收集项。`connectorId` 参与键命名空间；缺省时只匹配
   * 不含连接器的旧键（本地/历史写入），不会误命中其他连接器的项目。
   */
  findInboxItemByExternalKey(
    accountId: string,
    sourceId: string,
    connectorId?: string | undefined,
  ): InboxItem | undefined;
  listInboxItems(): readonly InboxItem[];
  insertInboxItem(item: InboxItem): void;
  updateInboxItem(item: InboxItem, expectedRevision: number): void;
  deleteInboxItem(inboxItemId: InboxItemId): void;
  countInboxItems(): number;

  findCaptureRequest(requestId: string): CaptureRequestRecord | undefined;
  insertCaptureRequest(record: CaptureRequestRecord): void;

  findCommitment(commitmentId: CommitmentId): Commitment | undefined;
  listCommitments(): readonly Commitment[];
  insertCommitment(commitment: Commitment): void;
  updateCommitment(commitment: Commitment, expectedRevision: number): void;
  deleteCommitment(commitmentId: CommitmentId): void;
  countCommitments(): number;

  findFact(factId: FactId): PersonalFact | undefined;
  listFacts(): readonly PersonalFact[];
  insertFact(fact: PersonalFact): void;
  updateFact(fact: PersonalFact, expectedRevision: number): void;
  countFacts(): number;

  insertTombstone(tombstone: SuppressionTombstone): void;
  listTombstonesFor(
    targetKind: TombstoneTargetKind,
    targetId: string,
  ): readonly SuppressionTombstone[];
  listTombstones(): readonly SuppressionTombstone[];

  replaceSearchIndex(docs: readonly SearchDoc[]): void;
  searchDocs(query: string, limit: number, excludedFacts?: readonly string[]): readonly SearchDoc[];
  deleteSearchDoc(entityKind: SearchEntityKind, entityId: string): void;

  findAccount(accountId: string): AccountConnection | undefined;
  listAccounts(): readonly AccountConnection[];
  insertAccount(account: AccountConnection): void;
  updateAccount(account: AccountConnection, expectedRevision: number): void;

  findActionPlan(planId: PlanId): ActionPlan | undefined;
  findActionPlanByOperation(operationId: string): ActionPlan | undefined;
  findActionPlanBySafeRef(safeRef: string): ActionPlan | undefined;
  listActionPlans(): readonly ActionPlan[];
  listActionPlansByDraft(draftId: DraftId): readonly ActionPlan[];
  insertActionPlan(plan: ActionPlan): void;
  updateActionPlan(plan: ActionPlan, expectedRevision: number): void;
  countActionPlans(): number;

  findEmailDraft(draftId: DraftId): EmailDraft | undefined;
  listEmailDrafts(): readonly EmailDraft[];
  insertEmailDraft(draft: EmailDraft): void;
  updateEmailDraft(draft: EmailDraft, expectedRevision: number): void;
  deleteEmailDraft(draftId: DraftId): void;
  countEmailDrafts(): number;

  listCloudDrafts(): readonly CloudDraft[];
  insertCloudDraft(draft: CloudDraft, now: string): void;
  findCloudDraftCreatePlan(planId: PlanId): CloudDraftCreateRecord | undefined;
  findCloudDraftCreatePlanByOperation(
    operationId: string,
  ): CloudDraftCreateRecord | undefined;
  findCloudDraftCreateEffect(draftId: DraftId): CloudDraftCreateRecord | undefined;
  listCloudDraftCreatePlans(): readonly CloudDraftCreateRecord[];
  insertCloudDraftCreatePlan(
    plan: CloudDraftCreateRecord,
    now: string,
  ): void;
  updateCloudDraftCreatePlan(
    plan: CloudDraftCreateRecord,
    expectedRevision: number,
  ): void;

  findCourseUploadPlan(planId: UploadPlanId): CourseUploadPlan | undefined;
  findCourseUploadPlanBySafeRef(safeRef: string): CourseUploadPlan | undefined;
  listCourseUploadPlans(): readonly CourseUploadPlan[];
  insertCourseUploadPlan(plan: CourseUploadPlan): void;
  updateCourseUploadPlan(plan: CourseUploadPlan, expectedRevision: number): void;
  countCourseUploadPlans(): number;

  findCourseUploadDispatch(
    dispatchId: CourseUploadDispatchId,
  ): CourseUploadDispatch | undefined;
  findCourseUploadDispatchByPlanFile(
    planId: UploadPlanId,
    fileIndex: number,
  ): CourseUploadDispatch | undefined;
  listCourseUploadDispatches(): readonly CourseUploadDispatch[];
  insertCourseUploadDispatch(dispatch: CourseUploadDispatch): void;
  updateCourseUploadDispatch(
    dispatch: CourseUploadDispatch,
    expectedRevision: number,
  ): void;
  countCourseUploadDispatches(): number;

  findCourseSubmissionPlan(
    planId: SubmissionPlanId,
  ): CourseSubmissionPlan | undefined;
  findCourseSubmissionPlanBySafeRef(
    safeRef: string,
  ): CourseSubmissionPlan | undefined;
  listCourseSubmissionPlans(): readonly CourseSubmissionPlan[];
  insertCourseSubmissionPlan(plan: CourseSubmissionPlan): void;
  updateCourseSubmissionPlan(
    plan: CourseSubmissionPlan,
    expectedRevision: number,
  ): void;
  countCourseSubmissionPlans(): number;

  findCourseSubmissionDispatch(
    dispatchId: CourseSubmissionDispatchId,
  ): CourseSubmissionDispatch | undefined;
  findCourseSubmissionDispatchByPlan(
    planId: SubmissionPlanId,
  ): CourseSubmissionDispatch | undefined;
  listCourseSubmissionDispatches(): readonly CourseSubmissionDispatch[];
  insertCourseSubmissionDispatch(dispatch: CourseSubmissionDispatch): void;
  updateCourseSubmissionDispatch(
    dispatch: CourseSubmissionDispatch,
    expectedRevision: number,
  ): void;
  countCourseSubmissionDispatches(): number;
  findCourseSubmissionAcknowledgment(dispatchId: CourseSubmissionDispatchId): CourseSubmissionAcknowledgment | undefined;
  insertCourseSubmissionAcknowledgment(dispatchId: CourseSubmissionDispatchId, receipt: CourseSubmissionAcknowledgment): void;

  findSocialReactPlan(planId: PlanId): SocialReactPlan | undefined;
  findSocialReactPlanBySafeRef(safeRef: string): SocialReactPlan | undefined;
  listSocialReactPlans(): readonly SocialReactPlan[];
  insertSocialReactPlan(plan: SocialReactPlan): void;
  updateSocialReactPlan(
    plan: SocialReactPlan,
    expectedRevision: number,
  ): void;
  countSocialReactPlans(): number;

  findSocialReactDispatch(
    dispatchId: IntentId,
  ): SocialReactDispatch | undefined;
  findSocialReactDispatchByPlan(
    planId: PlanId,
  ): SocialReactDispatch | undefined;
  listSocialReactDispatches(): readonly SocialReactDispatch[];
  insertSocialReactDispatch(dispatch: SocialReactDispatch): void;
  updateSocialReactDispatch(
    dispatch: SocialReactDispatch,
    expectedRevision: number,
  ): void;
  countSocialReactDispatches(): number;

  findMessageSendPlan(planId: PlanId): MessageSendPlan | undefined;
  findMessageSendPlanBySafeRef(safeRef: string): MessageSendPlan | undefined;
  listMessageSendPlans(): readonly MessageSendPlan[];
  insertMessageSendPlan(plan: MessageSendPlan): void;
  updateMessageSendPlan(
    plan: MessageSendPlan,
    expectedRevision: number,
  ): void;
  countMessageSendPlans(): number;

  findMessageSendDispatch(
    dispatchId: IntentId,
  ): MessageSendDispatch | undefined;
  findMessageSendDispatchByPlan(
    planId: PlanId,
  ): MessageSendDispatch | undefined;
  listMessageSendDispatches(): readonly MessageSendDispatch[];
  insertMessageSendDispatch(dispatch: MessageSendDispatch): void;
  updateMessageSendDispatch(
    dispatch: MessageSendDispatch,
    expectedRevision: number,
  ): void;
  countMessageSendDispatches(): number;

  findCredential(credentialId: CredentialId): CredentialMetadata | undefined;
  findCredentialByBinding(
    accountId: string,
    connectorId: string,
    kind: string,
  ): CredentialMetadata | undefined;
  listCredentials(accountId?: string): readonly CredentialMetadata[];
  insertCredential(metadata: CredentialMetadata): void;
  updateCredential(metadata: CredentialMetadata): void;
  deleteCredential(credentialId: CredentialId): void;
  countCredentials(): number;

  findResourceActivation(
    kind: ResourceActivationRecord["kind"],
    resourceId: string,
  ): ResourceActivationRecord | undefined;
  listResourceActivations(): readonly ResourceActivationRecord[];
  /** CAS：expectedGeneration 必须等于当前 generation（无记录时为 0）。 */
  saveResourceActivation(
    record: ResourceActivationRecord,
    expectedGeneration: number,
  ): void;

  findApproval(approvalId: ApprovalId): ActionApproval | undefined;
  findApprovalByPlan(planId: PlanId): ActionApproval | undefined;
  insertApproval(approval: ActionApproval): void;
  updateApproval(approval: ActionApproval): void;
  countApprovals(): number;

  findIntentByOperation(operationId: string): DispatchIntent | undefined;
  insertIntent(intent: DispatchIntent): void;

  findReceiptByPlan(planId: PlanId): ActionReceipt | undefined;
  findReceiptByOperation(operationId: string): ActionReceipt | undefined;
  insertReceipt(receipt: ActionReceipt): void;
  updateReceipt(receipt: ActionReceipt, expectedRevision: number): void;
  countReceipts(): number;

  findOutbox(outboxId: OutboxId): NotificationOutboxEntry | undefined;
  findOutboxByDelivery(deliveryId: DeliveryId): NotificationOutboxEntry | undefined;
  listPendingOutbox(limit: number): readonly NotificationOutboxEntry[];
  /**
   * AUDIT-39：列出当前可处理的待发通知。
   *
   * 在限量**之前**排除未到 `next_retry_at` 的投递，避免队首被一批未来通知
   * 长期占住、后续就绪项无法推进；`now` 由调用方传入。
   */
  listRelayableOutbox(
    limit: number,
    now: string,
  ): readonly NotificationOutboxEntry[];
  insertOutbox(entry: NotificationOutboxEntry): void;
  updateOutbox(entry: NotificationOutboxEntry): void;
  countOutbox(): number;
  /**
   * AUDIT-56：按状态计数。
   *
   * 列表接口有 100 条上限，用 `list(...).length` 报告总数会在超过上限时
   * 严重少报；健康与收尾报告必须使用真实计数。
   */
  countOutboxByState(state: OutboxState): number;

  findDelivery(deliveryId: DeliveryId): DeliveryRecord | undefined;
  findLatestDeliveryBySource(
    sourceKind: NotificationSourceKind,
    sourceId: string,
  ): DeliveryRecord | undefined;
  /** 最近一条指定模板的 Delivery；用于工作台只读状态，不读取载荷。 */
  findLatestDeliveryByTemplate(templateId: string): DeliveryRecord | undefined;
  listDeliveries(limit: number): readonly DeliveryRecord[];
  /**
   * AUDIT-40：按状态分页列出投递。
   *
   * 崩溃恢复不能用“最早 N 条历史记录”代替未决查询：更早的已完成记录会
   * 挤占窗口，第 101 条之后的在途记录永远不被恢复。用 `(updated_at, id)`
   * 游标有界推进。
   */
  listDeliveriesByState(
    state: DeliveryState,
    limit: number,
    cursor?: { readonly updated_at: string; readonly delivery_id: string } | undefined,
  ): readonly DeliveryRecord[];
  insertDelivery(delivery: DeliveryRecord): void;
  updateDelivery(delivery: DeliveryRecord, expectedAttempts: number): void;
  countDeliveries(): number;
  /**
   * 统计某个终态、且 `updated_at` 早于截止时刻的 Delivery 条数。
   *
   * 保留期计划需要真实计数：`listDeliveries` 有 100 条上限，用列表长度
   * 会把超过上限的候选少报成 100。这里只做计数，不读取载荷或收件人。
   */
  countTerminalDeliveriesBefore(state: DeliveryState, cutoff: string): number;
  /** 同一口径下最老的 `updated_at`；没有匹配行时返回 `undefined`。 */
  oldestTerminalDeliveryAt(
    state: DeliveryState,
    cutoff: string,
  ): string | undefined;
  /**
   * 按计划投递日统计指定模板的 Delivery 条数。
   *
   * 未送达行使用 `next_retry_at`（缺失回退 `created_at`），已送达行使用
   * `updated_at`；用于死信提醒的每日预算，不读取载荷。窗口为 `[from, to)`。
   */
  countDeliveriesByTemplate(
    templateId: string,
    from: string,
    to: string,
  ): number;

  findDeliveryAck(
    deliveryId: DeliveryId,
    recipient: string,
  ): DeliveryAck | undefined;
  insertDeliveryAck(ack: DeliveryAck): void;
  countDeliveryAcks(): number;

  findDevice(deviceId: DeviceId): DeviceRegistration | undefined;
  listDevices(): readonly DeviceRegistration[];
  insertDevice(device: DeviceRegistration): void;
  updateDevice(device: DeviceRegistration, expectedRevision: number): void;
  countDevices(): number;

  findPairing(pairingId: PairingId): DevicePairing | undefined;
  findPairingByDevice(deviceId: DeviceId): DevicePairing | undefined;
  insertPairing(pairing: DevicePairing): void;
  updatePairing(pairing: DevicePairing, expectedRevision: number): void;
  countPairings(): number;

  findApprovalChallenge(
    challengeId: ApprovalChallengeId,
  ): ApprovalChallenge | undefined;
  listApprovalChallengesForDevice(
    deviceId: DeviceId,
  ): readonly ApprovalChallenge[];
  /** 退回修改需要让所有设备上的同一计划挑战失效。 */
  listApprovalChallengesForPlan(
    planId: PlanId,
  ): readonly ApprovalChallenge[];
  /** 在分配新挑战对象前，按需回收有界历史并检查容量。 */
  ensureApprovalChallengeCapacity(now: string): void;
  insertApprovalChallenge(challenge: ApprovalChallenge): void;
  updateApprovalChallenge(
    challenge: ApprovalChallenge,
    expectedRevision: number,
  ): void;
  countApprovalChallenges(): number;

  findWebAuthnRegistrationChallenge(
    challengeId: ApprovalChallengeId,
  ): WebAuthnRegistrationChallenge | undefined;
  listWebAuthnRegistrationChallengesForDevice(
    deviceId: DeviceId,
  ): readonly WebAuthnRegistrationChallenge[];
  insertWebAuthnRegistrationChallenge(
    challenge: WebAuthnRegistrationChallenge,
  ): void;
  updateWebAuthnRegistrationChallenge(
    challenge: WebAuthnRegistrationChallenge,
    expectedRevision: number,
  ): void;
  countWebAuthnRegistrationChallenges(): number;

  findWebAuthnLoginChallenge(
    challengeId: ApprovalChallengeId,
  ): WebAuthnLoginChallenge | undefined;
  listWebAuthnLoginChallengesForDevice(
    deviceId: DeviceId,
  ): readonly WebAuthnLoginChallenge[];
  insertWebAuthnLoginChallenge(challenge: WebAuthnLoginChallenge): void;
  updateWebAuthnLoginChallenge(
    challenge: WebAuthnLoginChallenge,
    expectedRevision: number,
  ): void;
  countWebAuthnLoginChallenges(): number;

  findMobileAgentRequest(
    requestId: string,
  ): MobileAgentRequestRecord | undefined;
  findAgentDelegation(id: string): AgentDelegationRecord | undefined;
  hasAgentDelegationRun(key: string): boolean;
  listAgentDelegations(requestId: string): readonly AgentDelegationRecord[];
  listAgentDelegationsForWorkItem(workItemId: string): readonly AgentDelegationRecord[];
  listOpenAgentDelegationSessions(executor: string, profileId: string): readonly string[];
  listCompletedCodexDelegations(actorKey: string, snapshotId: string, profileId: string): readonly AgentDelegationRecord[];
  insertAgentDelegation(record: AgentDelegationRecord): void;
  updateAgentDelegation(record: AgentDelegationRecord): void;
  listMobileAgentRequests(
    actorKey?: string | undefined,
  ): readonly MobileAgentRequestRecord[];
  findLatestSettledMobileAgentRequest(workItemId: WorkItemId, actorKey: string): MobileAgentRequestRecord | undefined;
  listSettledMobileAgentRequestsWithAttachments(
    actorKey: string, from: string, before: string, limit: number,
    after?: Pick<MobileAgentRequestRecord, "created_at" | "request_id">,
  ): readonly MobileAgentRequestRecord[];
  listSettledMobileAgentRequestsWithPcFiles(actorKey: string, limit: number, workItemId?: WorkItemId): readonly MobileAgentRequestRecord[];
  listPreviousMobileAgentWorkItemRequests(
    workItemId: WorkItemId,
    requestId: string,
    actorKey: string,
    limit: number,
    states: "settled" | "any",
  ): readonly MobileAgentRequestRecord[];
  insertMobileAgentRequest(record: MobileAgentRequestRecord): void;
  findMobileUpload(id: string): MobileUploadRecord | undefined;
  listBoundMobileUploads(requestId: string): readonly MobileUploadRecord[];
  findMobileUploadDraft(requestId: string, actorKey: string, updatedSince: string): MobileUploadDraftText | undefined;
  saveMobileUploadDraft(requestId: string, actorKey: string, now: string, draft: MobileUploadDraftText): void;
  deleteMobileUploadDraft(requestId: string, actorKey: string): void;
  findMobileAgentAttachmentSource(requestId: string): string | undefined;
  linkMobileAgentAttachments(requestId: string, sourceRequestId: string): void;
  listPendingMobileUploads(requestId: string, actorKey: string, updatedSince: string): readonly MobileUploadDraftFile[];
  insertMobileUpload(record: MobileUploadRecord): void;
  reservedMobileUploadBytes(): number;
  appendMobileUploadChunk(id: string, index: number, bytes: Uint8Array, now: string): void;
  readMobileUploadChunk(id: string, index: number, start: number, length: number): Uint8Array | undefined;
  bindMobileUpload(id: string, fileIndex: number): void;
  completeMobileUploadOutput(id: string): void;
  deleteIncompleteMobileOutputs(requestId: string): void;
  deleteMobileUpload(id: string): void;
  pruneMobileUploads(before: string): void;
  deleteMobileUploadsForWorkItem(workItemId: WorkItemId): void;
  updateMobileAgentRequest(record: MobileAgentRequestRecord): void;
  findMobileAgentWorkItem(
    workItemId: WorkItemId,
  ): MobileAgentWorkItemRecord | undefined;
  findActiveMobileAgentRequestForWorkItem(
    workItemId: WorkItemId,
  ): MobileAgentRequestRecord | undefined;
  insertMobileAgentWorkItem(record: MobileAgentWorkItemRecord): void;
  updateMobileAgentWorkItem(
    record: MobileAgentWorkItemRecord,
    expectedRevision: number,
  ): void;
  findMobileAgentSessionCheckpoint(
    workItemId: WorkItemId,
  ): MobileAgentSessionCheckpointRecord | undefined;
  saveMobileAgentSessionCheckpoint(
    record: MobileAgentSessionCheckpointRecord,
  ): void;
  deleteMobileAgentSessionCheckpoint(workItemId: WorkItemId): void;
  findMobileAgentHandoff(
    requestId: string,
  ): MobileAgentHandoffRecord | undefined;
  insertMobileAgentHandoff(record: MobileAgentHandoffRecord): void;
  listMobileAgentArtifacts(
    requestId: string,
  ): readonly MobileAgentArtifactRecord[];
  insertMobileAgentArtifact(record: MobileAgentArtifactRecord): void;

  findAutomationPolicy(policyId: AutomationId): AutomationPolicy | undefined;
  listAutomationPolicies(): readonly AutomationPolicy[];
  insertAutomationPolicy(policy: AutomationPolicy): void;
  updateAutomationPolicy(policy: AutomationPolicy, expectedRevision: number): void;
  countAutomationPolicies(): number;

  findAutomationOccurrence(
    policyId: AutomationId,
    occurrenceStart: string,
  ): AutomationOccurrence | undefined;
  countProducedOccurrences(
    policyId: AutomationId,
    fromInstant: string,
    toInstant: string,
  ): number;
  listAutomationOccurrences(limit: number): readonly AutomationOccurrence[];
  insertAutomationOccurrence(occurrence: AutomationOccurrence): void;
  countAutomationOccurrences(): number;

  findSuggestion(suggestionId: SuggestionId): Suggestion | undefined;
  findSuggestionByDedupe(dedupeKey: string): Suggestion | undefined;
  listSuggestionsByPolicy(policyId: AutomationId): readonly Suggestion[];
  listSuggestions(limit: number): readonly Suggestion[];
  insertSuggestion(suggestion: Suggestion): void;
  updateSuggestion(suggestion: Suggestion, expectedRevision: number): void;
  countSuggestions(): number;
  listSuggestionPrompts(
    suggestionId?: SuggestionId | undefined,
  ): readonly SuggestionPrompt[];
  findSuggestionPrompt(promptId: string): SuggestionPrompt | undefined;
  findApprovedSuggestionPromptForRequest(requestId: string): SuggestionPrompt | undefined;
  updateSuggestionPreparationSteps(requestId: string, states: readonly ProposalStepState[]): void;
  findSuggestionPromptReplacement(previousId: string): SuggestionPrompt | undefined;
  findRevisedSuggestionPrompt(previousId: string, digest: string): SuggestionPrompt | undefined;
  insertSuggestionPrompt(prompt: SuggestionPrompt): void;
  replaceSuggestionPrompt(previousId: string, digest: string, prompt: SuggestionPrompt): void;
  markSuggestionPromptApproved(promptId: string, approvedAt: string): void;
  setSuggestionPromptDisposition(
    promptId: string,
    disposition: { snoozed_until: string } | { dismissed_at: string },
  ): void;
  findSuggestionPromptRun(
    suggestionId: SuggestionId,
    suggestionRevision: number,
  ): SuggestionPromptRun | undefined;
  insertSuggestionPromptRun(run: SuggestionPromptRun): void;
  updateSuggestionPromptRun(run: SuggestionPromptRun): void;

  findProjectionGrant(
    projectionId: ProjectionId,
  ): ProjectionGrantRecord | undefined;
  listProjectionGrants(limit: number): readonly ProjectionGrantRecord[];
  insertProjectionGrant(record: ProjectionGrantRecord): void;
  updateProjectionGrant(
    record: ProjectionGrantRecord,
    expectedRevision: number,
  ): void;
  countProjectionGrants(): number;

  findFeishuReceipt(messageId: string): FeishuReceipt | undefined;
  insertFeishuReceipt(receipt: FeishuReceipt): void;
  countFeishuReceipts(): number;

  findFeishuEvent(eventId: string): FeishuEventReceipt | undefined;
  insertFeishuEvent(receipt: FeishuEventReceipt): void;
  countFeishuEvents(): number;

  findObservationReceipt(
    connectorId: string,
    scopeKind: ObservationScopeKind,
    scopeId: string,
    eventId: string,
  ): ObservationReceipt | undefined;
  findLatestObservationReceiptForObject(
    connectorId: string,
    scopeKind: ObservationScopeKind,
    scopeId: string,
    objectId: string,
  ): ObservationReceipt | undefined;
  findTenantObservationScopeForInboxItem(inboxItemId: InboxItemId): string | undefined;
  insertObservationReceipt(receipt: ObservationReceipt): void;
  countObservationReceipts(): number;

  findObservationFailure(
    connectorId: string,
    scopeKind: ObservationScopeKind,
    scopeId: string,
    eventId: string,
  ): ObservationFailureRecord | undefined;
  listObservationFailures(limit: number): readonly ObservationFailureRecord[];
  insertObservationFailure(record: ObservationFailureRecord): void;
  updateObservationFailure(
    record: ObservationFailureRecord,
    expectedAttempts: number,
  ): void;
  deleteObservationFailure(
    connectorId: string,
    scopeKind: ObservationScopeKind,
    scopeId: string,
    eventId: string,
  ): void;
  /**
   * 删除一个来源内最旧的至多 `limit` 条死信，返回实际删除条数。
   *
   * 只匹配 `state = 'dead_letter'`；可重试记录与其它来源不受影响。
   */
  deleteDeadLettersBySource(
    connectorId: string,
    scopeKind: ObservationScopeKind,
    scopeId: string,
    limit: number,
  ): number;
  /**
   * 只读一个来源内最旧的至多 `limit` 条死信，排序与批量恢复一致。
   *
   * 只匹配 `state = 'dead_letter'`；不修改台账，不返回正文。
   */
  listDeadLettersBySource(
    connectorId: string,
    scopeKind: ObservationScopeKind,
    scopeId: string,
    limit: number,
  ): readonly ObservationFailureRecord[];
  /** 不传状态时统计整表；传入时只统计该状态，供工作台分状态投影。 */
  countObservationFailures(state?: ObservationFailureRecord["state"]): number;
  /** 按来源统计；不做前缀或通配匹配，`scope_id` 必须完全相等。 */
  countObservationFailuresBySource(
    connectorId: string,
    scopeKind: ObservationScopeKind,
    scopeId: string,
    state?: ObservationFailureRecord["state"],
  ): number;

  /** 读取一个改进请求的持久化工作区 JSON；不存在返回 `undefined`。 */
  findImprovementWorkspace(requestId: string): string | undefined;
  /** 原子插入或替换工作区 JSON；调用方负责结构校验与上限。 */
  saveImprovementWorkspace(
    requestId: string,
    recordJson: string,
    updatedAt: string,
  ): void;

  /** 返回全部健康改进事件 JSON；服务按 signal key 与 revision 重新校验。 */
  listHealthImprovementIncidents(): readonly string[];
  /** 返回某类安全故障最近一次事件 JSON；不存在时返回 `undefined`。 */
  findLatestHealthImprovementIncident(signalKey: string): string | undefined;
  /** 按时间线标识读取健康改进事件 JSON；不存在时返回 `undefined`。 */
  findHealthImprovementIncident(incidentId: string): string | undefined;
  /** 插入一次新的故障事件；同一 signal key/revision 只能出现一次。 */
  insertHealthImprovementIncident(
    incidentId: string,
    signalKey: string,
    revision: number,
    recordJson: string,
    updatedAt: string,
  ): void;
  /** 更新已存在事件的最新次数、恢复或提案关联。 */
  updateHealthImprovementIncident(
    incidentId: string,
    recordJson: string,
    expectedRevision: number,
    updatedAt: string,
  ): void;

  /** 读取所有工作区补丁批次记录 JSON（每批一行）。 */
  listWorkspacePatches(): readonly string[];
  /** 原子保存一条工作区补丁批次 JSON；调用方负责结构校验。 */
  saveWorkspacePatch(
    batchId: string,
    recordJson: string,
    updatedAt: string,
  ): void;

  /** 读取所有 C 级变更记录 JSON（每条一行）。 */
  listExtensionChanges(): readonly string[];
  /** 原子保存一条 C 级变更记录 JSON；调用方负责结构校验。 */
  saveExtensionChange(
    changeId: string,
    recordJson: string,
    updatedAt: string,
  ): void;

  /** 读取所有扩展验收记录 JSON（每槽位一行）。 */
  listExtensionAcceptances(): readonly string[];
  /** 原子保存一个槽位的验收记录 JSON；调用方负责结构校验。 */
  saveExtensionAcceptance(
    slotId: string,
    recordJson: string,
    updatedAt: string,
  ): void;

  /** 读取所有扩展槽位的持久状态 JSON（每槽位一行）。 */
  listExtensionSlots(): readonly string[];
  /**
   * 原子保存一个槽位的状态 JSON。
   *
   * `expectedRevision` 是状态并发控制版本（无记录时为 0）：停用、结算与任务
   * 固定都不改变工件 `generation`，只用 generation 做 CAS 会让旧实例覆盖整行。
   * `generation` 只表达版本选择，允许与上一值相同或前进。
   */
  saveExtensionSlot(
    slotId: string,
    recordJson: string,
    generation: number,
    expectedRevision: number,
    updatedAt: string,
  ): void;

  appendActivity(record: ActivityRecord, maxRows: number): void;
  listActivity(limit: number): readonly ActivityRecord[];
}

export interface DomainStore {
  readonly dataRoot: string;
  transaction<T>(fn: (tx: DomainTransaction) => T): T;
  read<T>(fn: (tx: DomainTransaction) => T): T;
  close(): void;
}
