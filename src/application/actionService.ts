/**
 * 外部写行动中心：prepare / approve / dispatch / cancel / reconcile / recover。
 *
 * 顺序约束：
 * 1. 预览与派发读取同一 canonical 载荷对象；
 * 2. 批准绑定计划 revision、载荷摘要、账户主体、同意与策略版本、nonce 和期限；
 * 3. 派发前先在账户锁内完成全部原子检查并持久化 intent，提交成功后才调用连接器；
 * 4. 连接器返回后只在“结果已知”时落回执；异常、超时、EOF 或回执丢失一律 unknown；
 * 5. unknown 只能通过 reconcile 查询，不自动重发、不换通道。
 */

import { AppError, ERROR_CODES, isAppError, type ErrorCode } from "../contracts/errors.js";
import {
  ACTION_CANONICALIZATION_VERSION,
  EMAIL_OBJECT_VERSION,
  MAX_ATTACHMENT_CONTENT_CHARS,
  type ActionMaintenanceAction,
  type ActionMaintenanceEntry,
  type PrivateActionMaintenanceView,
  type AccountConnection,
  type ActionApproval,
  type ActionDispatchOutcome,
  type ActionPlan,
  type ActionReceipt,
  type ActionVerificationState,
  type DispatchIntent,
  type ApprovalApprover,
  type ApprovedAttachment,
  type EmailDraft,
  type EmailSendPayload,
  type EmailTarget,
  type EmailVisibility,
  type PrivateActionView,
  type SafeActionStatus,
} from "../contracts/action.js";
import type { Commitment } from "../contracts/entities.js";
import {
  makeActionRefId,
  makeApprovalId,
  makeAttachmentId,
  makeCommitmentId,
  makeDraftId,
  makeIntentId,
  makeOperationId,
  makePlanId,
  makeReceiptId,
  type AttachmentId,
  type DeviceId,
  type DraftId,
  type PlanId,
} from "../contracts/ids.js";
import {
  actionDigest,
  assertAccountUsable,
  assertActionTransition,
  assertCommitmentBinding,
  assertPlanUsableNow,
  assertPreconditions,
  attachmentContentDigest,
  buildPreconditions,
  canonicalActionText,
  decodeAttachmentContent,
  normalizeEmailAttachments,
  normalizeEmailPayload,
  normalizeEmailTarget,
  parseCanonicalActionText,
  type NormalizedAttachment,
  type ParsedCanonicalAction,
} from "../domain/action.js";
import {
  assertApprovalApprovedBy,
  assertApprovalDigestMatches,
  assertApprovalMatchesPlan,
  assertApprovalNonceMatches,
  assertApprovalUnexpired,
  assertApprovalUsableState,
  objectRefsEqual,
} from "../domain/approvalBinding.js";
import { consumeIssuedApproval } from "../domain/approvalConsumption.js";
import { assertIntentRecordedBeforeCall } from "../domain/dispatchIntent.js";
import {
  classifyDispatchResult,
  type DispatchSendOutcome,
} from "../domain/dispatchOutcome.js";
import { advanceRevision, expectRevision } from "../domain/invariants.js";
import {
  actionApproveInputSchema,
  actionDispatchInputSchema,
  actionPrepareFromDraftInputSchema,
  actionPrepareInputSchema,
  actionRefInputSchema,
  actionStatusInputSchema,
  parseInput,
} from "../contracts/schemas.js";
import type { ActionHandler, TrackConnectorWrite } from "../contracts/actionHandler.js";
import type { DomainTransaction } from "../ports/domainStore.js";
import type {
  EmailConnector,
  EmailQueryResult,
  EmailSendRequest,
  EmailSendResult,
} from "../ports/emailConnector.js";
import type { KeyedLock } from "./keyedLock.js";
import { ActionDispatchHost } from "./actionDispatchHost.js";
import { verifyDraftTx } from "./emailDraftBinding.js";
import type { ConnectorRegistry } from "./connectorRegistry.js";
import {
  actionNeedsAttention,
  notificationStateOf,
  type NotificationService,
} from "./notificationService.js";
import {
  appendActivity,
  assertContentSize,
  digestParts,
  insertBrokerObject,
  insertPrivateObject,
  readObjectText,
  requireActionActor,
  requireActor,
  runCommand,
  runCommandAsync,
  withTimeout,
  type ActionActor,
  type ApplicationDeps,
} from "./support.js";
import type { DispatchReadiness } from "./dispatchReadiness.js";

const DEFAULT_APPROVAL_TTL_MS = 15 * 60 * 1000;
const DEFAULT_RECONCILE_DELAY_MS = 30 * 1000;
const DEFAULT_CONNECTOR_TIMEOUT_MS = 5_000;
const DEFAULT_POLICY_VERSION = 1;

export interface PreparedAction {
  readonly view: PrivateActionView;
  /** 只返回给本机已解锁工作台，用于批准时的挑战绑定。 */
  readonly approval_nonce: string;
}

/** 可选的宿主放行范围，用于单封邮件验收。业务批准仍由既有流程签发。 */
export interface EmailDispatchScope {
  readonly plan_id: string;
  readonly payload_digest: string;
}

export interface ActionServiceOptions {
  readonly deps: ApplicationDeps;
  readonly connector: EmailConnector;
  /** 能力声明来自宿主注册表；发信前必须声明 `email.send`。 */
  readonly registry: ConnectorRegistry;
  readonly notifications: NotificationService;
  readonly lock: KeyedLock;
  readonly approvalTtlMs?: number | undefined;
  readonly reconcileDelayMs?: number | undefined;
  readonly connectorTimeoutMs?: number | undefined;
  readonly dispatchScope?: EmailDispatchScope | undefined;
  /**
   * NEXT-02：宿主注入的统一派发前复核。
   *
   * 在既有预检之后、写意图之前运行；实现应读取同一目标前置检查与最终
   * 预览，并在未就绪、已开始派发或载荷摘要不一致时抛错。缺省不启用，
   * 但组合根默认注入。
   */
  readonly dispatchReadiness?: DispatchReadiness | undefined;
}

interface DispatchPreflight {
  readonly plan: ActionPlan;
  readonly approval: ActionApproval;
  readonly request: EmailSendRequest;
  readonly digestText: string;
  /** 手机批准时带上，供持久化 intent 的同一事务内复查设备状态。 */
  readonly device_id?: DeviceId | undefined;
}

interface VerificationOutcome {
  readonly verification: ActionVerificationState;
  readonly method: "api_query" | "none";
  readonly verifiedObjectVersion?: string | undefined;
  readonly code?: ErrorCode | undefined;
}

/** 邮件派发命令：actor 已在锁外校验，载荷只含计划引用与批准凭据。 */
interface EmailDispatchCommand {
  readonly actor: ActionActor;
  readonly plan_id: string;
  readonly expected_revision: number;
  readonly approval_id: string;
  readonly nonce: string;
}

/** 核对命令：只含计划引用，不携带任何派发或批准参数。 */
interface EmailReconcileCommand {
  readonly actor: ActionActor;
  readonly plan_id: string;
}

function isErrorCode(value: unknown): value is ErrorCode {
  return (
    typeof value === "string" &&
    (ERROR_CODES as readonly string[]).includes(value)
  );
}

function isSendResult(value: unknown): value is EmailSendResult {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const record = value as Record<string, unknown>;
  if (record.kind === "accepted") {
    return (
      typeof record.remote_receipt_id === "string" &&
      record.remote_receipt_id.length > 0 &&
      typeof record.remote_object_version === "string" &&
      record.remote_object_version.length > 0
    );
  }
  if (record.kind === "rejected") {
    return isErrorCode(record.code);
  }
  return false;
}

function isQueryResult(value: unknown): value is EmailQueryResult {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const record = value as Record<string, unknown>;
  if (record.kind === "found") {
    return (
      typeof record.remote_receipt_id === "string" &&
      record.remote_receipt_id.length > 0 &&
      typeof record.remote_object_version === "string" &&
      record.remote_object_version.length > 0
    );
  }
  if (record.kind === "not_found") {
    return true;
  }
  if (record.kind === "failed") {
    return isErrorCode(record.code);
  }
  return false;
}

function newReceipt(
  deps: ApplicationDeps,
  plan: ActionPlan,
  now: string,
  executionState: ActionReceipt["execution_state"],
  executionCode: string,
  verification: ActionVerificationState,
  options: {
    readonly remoteReceiptRef?: ActionReceipt["remote_receipt_ref"] | undefined;
    readonly executedAt?: string | undefined;
    readonly verificationMethod?: ActionReceipt["verification_method"] | undefined;
    readonly verifiedObjectVersion?: string | undefined;
    readonly nextReconcileAt?: string | undefined;
  } = {},
): ActionReceipt {
  const hasObservation =
    options.executedAt !== undefined || options.verifiedObjectVersion !== undefined;
  return {
    receipt_id: makeReceiptId(deps.ids.next("receipt")),
    plan_id: plan.plan_id,
    operation_id: plan.operation_id,
    execution_state: executionState,
    execution_code: executionCode,
    ...(options.remoteReceiptRef === undefined
      ? {}
      : { remote_receipt_ref: options.remoteReceiptRef }),
    ...(options.executedAt === undefined ? {} : { executed_at: options.executedAt }),
    verification,
    verification_method: options.verificationMethod ?? "none",
    ...(options.verifiedObjectVersion === undefined
      ? {}
      : { verified_object_version: options.verifiedObjectVersion }),
    ...(hasObservation ? { last_observed_at: now } : {}),
    reconcile_attempts: 0,
    ...(options.nextReconcileAt === undefined
      ? {}
      : { next_reconcile_at: options.nextReconcileAt }),
    revision: 1,
    created_at: now,
    updated_at: now,
  };
}

/**
 * 在既有事务内取消尚未派发的计划。
 *
 * 供本机 ActionService 与低敏控制面共用：只接受意图前的状态，
 * 取消已签发的批准，但绝不修改 already-dispatched/unknown 计划。
 */
export function cancelPlanInTransaction(
  deps: ApplicationDeps,
  tx: DomainTransaction,
  plan: ActionPlan,
  expectedRevision: number,
  now: string,
): ActionPlan {
  expectRevision(plan.revision, expectedRevision);
  if (
    plan.execution_state !== "prepared" &&
    plan.execution_state !== "awaiting_approval" &&
    plan.execution_state !== "approved"
  ) {
    throw new AppError("precondition_failed", "行动计划当前不可取消");
  }
  const approval = tx.findApprovalByPlan(plan.plan_id);
  if (approval !== undefined && approval.state === "issued") {
    tx.updateApproval({ ...approval, state: "invalidated" });
  }
  const nextPlan: ActionPlan = {
    ...plan,
    execution_state: "cancelled",
    revision: advanceRevision(plan.revision),
    updated_at: now,
  };
  assertActionTransition(plan.execution_state, "cancelled");
  tx.updateActionPlan(nextPlan, plan.revision);
  appendActivity(
    deps,
    tx,
    now,
    "action.cancelled",
    "action_plan",
    nextPlan.plan_id,
    nextPlan.revision,
    1,
  );
  return nextPlan;
}

export function expirePlanInTransaction(
  deps: ApplicationDeps,
  tx: DomainTransaction,
  plan: ActionPlan,
  now: string,
): void {
  assertActionTransition(plan.execution_state, "expired");
  const approval = tx.findApprovalByPlan(plan.plan_id);
  if (approval !== undefined && approval.state === "issued") {
    tx.updateApproval({ ...approval, state: "invalidated" });
  }
  const nextPlan: ActionPlan = {
    ...plan,
    execution_state: "expired",
    revision: advanceRevision(plan.revision),
    updated_at: now,
  };
  tx.updateActionPlan(nextPlan, plan.revision);
  appendActivity(
    deps,
    tx,
    now,
    "action.expired",
    "action_plan",
    nextPlan.plan_id,
    nextPlan.revision,
    1,
  );
  deps.logger.info("action.expired", {
    entity_kind: "action_plan",
    plan_id: nextPlan.plan_id,
    revision: nextPlan.revision,
  });
}

export function loadCommitmentForPlanTx(
  tx: DomainTransaction,
  plan: ActionPlan,
): Commitment | undefined {
  if (plan.commitment_id === undefined) {
    return undefined;
  }
  if (plan.commitment_revision === undefined) {
    throw new AppError("precondition_failed", "关联事务版本缺失");
  }
  return assertCommitmentBinding(
    tx.findCommitment(makeCommitmentId(plan.commitment_id)),
    plan.commitment_id,
    plan.commitment_revision,
  );
}

/**
 * NEXT-04：读取草稿创建时绑定的事务，并复核其仍未变化。
 *
 * 由草稿生成的计划继承同一事务与 revision 前提；候选或已结束的事务不能
 * 提供草稿来源，事务 revision 漂移时失败关闭，要求重新起草。
 */
export function loadDraftCommitmentTx(
  tx: DomainTransaction,
  draft: EmailDraft,
): Commitment | undefined {
  if (draft.commitment_id === undefined) {
    if (draft.commitment_revision !== undefined) {
      throw new AppError("internal_error", "草稿事务绑定不完整");
    }
    return undefined;
  }
  if (draft.commitment_revision === undefined) {
    throw new AppError("internal_error", "草稿事务绑定不完整");
  }
  return assertCommitmentBinding(
    tx.findCommitment(makeCommitmentId(draft.commitment_id)),
    draft.commitment_id,
    draft.commitment_revision,
  );
}

export interface ApproveInTransactionOptions {
  readonly planId: PlanId;
  readonly expectedRevision: number;
  readonly approver: ApprovalApprover;
  readonly deviceId?: DeviceId | undefined;
  /** 设备批准为 challenge 绑定的 nonce；本机批准为输入中的 nonce。 */
  readonly nonce: string;
  readonly challengeDigest?: string | undefined;
  readonly now: string;
  readonly approvalTtlMs: number;
}

/**
 * 在既有事务内签发批准。
 *
 * 本机批准与已配对设备批准共用这段逻辑；设备侧另有挑战绑定复查，
 * 但 revision、账户、前置条件、nonce 与载荷摘要都必须在同一处校验。
 */
export function approveActionInTransaction(
  deps: ApplicationDeps,
  tx: DomainTransaction,
  options: ApproveInTransactionOptions,
): ActionApproval | "expired" {
  const plan = tx.findActionPlan(options.planId);
  if (plan === undefined) {
    throw new AppError("precondition_failed", "行动计划不存在");
  }
  expectRevision(plan.revision, options.expectedRevision);

  if (Date.parse(options.now) >= Date.parse(plan.expires_at)) {
    // 过期状态必须在提交事务内落盘，因此先返回标记、提交后再抛错。
    if (
      plan.execution_state === "prepared" ||
      plan.execution_state === "awaiting_approval" ||
      plan.execution_state === "approved"
    ) {
      expirePlanInTransaction(deps, tx, plan, options.now);
    }
    return "expired";
  }
  if (
    plan.execution_state === "dispatch_intent" ||
    plan.execution_state === "dispatched"
  ) {
    throw new AppError("action_already_dispatched");
  }
  if (
    plan.execution_state !== "awaiting_approval" &&
    plan.execution_state !== "prepared" &&
    plan.execution_state !== "approved"
  ) {
    throw new AppError("precondition_failed", "行动计划当前不可批准");
  }

  const existing = tx.findApprovalByPlan(plan.plan_id);
  if (existing !== undefined) {
    if (existing.state === "consumed") {
      throw new AppError("approval_consumed");
    }
    if (
      existing.state === "issued" &&
      Date.parse(options.now) < Date.parse(existing.expires_at)
    ) {
      throw new AppError("precondition_failed", "计划已批准");
    }
  }

  const account = tx.findAccount(plan.account_id);
  assertAccountUsable(account, plan.account_subject_ref, plan.consent_version);
  const commitment = loadCommitmentForPlanTx(tx, plan);
  assertPreconditions(plan, account as AccountConnection, commitment);

  const nonce = tx.getObject(plan.approval_nonce_ref).content;
  if (options.nonce !== nonce) {
    throw new AppError("approval_invalidated", "挑战绑定不匹配");
  }

  const digestText = tx.getObject(plan.payload_digest_ref).content;
  const approvalExpiresAt = new Date(
    Math.min(
      Date.parse(plan.expires_at),
      Date.parse(options.now) + options.approvalTtlMs,
    ),
  ).toISOString();

  const verificationRef = insertPrivateObject(
    deps,
    tx,
    "approval_evidence",
    JSON.stringify({
      actor_id: options.approver.actor_id,
      surface: options.approver.surface,
      ...(options.deviceId === undefined
        ? {}
        : { device_id: options.deviceId }),
      verified: true,
      plan_id: plan.plan_id,
      plan_revision: plan.revision,
      issued_at: options.now,
    }),
    options.now,
  );
  const bindingRef = insertBrokerObject(
    deps,
    tx,
    "approval_evidence",
    digestParts([
      nonce,
      plan.plan_id,
      String(plan.revision),
      digestText,
      ...(options.challengeDigest === undefined
        ? []
        : [options.challengeDigest]),
    ]),
    "derived-restricted",
    options.now,
  );

  const approval: ActionApproval = {
    // 一个计划只有一条批准记录；过期或失效后重新批准时原地续签。
    approval_id:
      existing?.approval_id ?? makeApprovalId(deps.ids.next("approval")),
    plan_id: plan.plan_id,
    plan_revision: plan.revision,
    account_subject_ref: plan.account_subject_ref,
    canonicalization_version: plan.canonicalization_version,
    payload_digest_ref: plan.payload_digest_ref,
    policy_version: plan.policy_version,
    consent_version: plan.consent_version,
    approver: options.approver,
    ...(options.deviceId === undefined ? {} : { device_id: options.deviceId }),
    user_verification_ref: verificationRef,
    challenge_binding_ref: bindingRef,
    nonce_ref: plan.approval_nonce_ref,
    state: "issued",
    issued_at: options.now,
    expires_at: approvalExpiresAt,
  };
  if (existing === undefined) {
    tx.insertApproval(approval);
  } else {
    tx.updateApproval(approval);
  }

  const nextPlan: ActionPlan = {
    ...plan,
    execution_state: "approved",
    approval_id: approval.approval_id,
    revision: advanceRevision(plan.revision),
    updated_at: options.now,
  };
  // 批准过期后重新签发会停留在 approved，同一状态不是非法转移。
  if (plan.execution_state !== "approved") {
    assertActionTransition(plan.execution_state, "approved");
  }
  tx.updateActionPlan(nextPlan, plan.revision);
  appendActivity(
    deps,
    tx,
    options.now,
    "action.approved",
    "action_plan",
    nextPlan.plan_id,
    nextPlan.revision,
    1,
  );
  deps.logger.info("action.approved", {
    entity_kind: "action_plan",
    plan_id: nextPlan.plan_id,
    approval_id: approval.approval_id,
    revision: nextPlan.revision,
    ...(options.deviceId === undefined
      ? {}
      : { device_id: options.deviceId }),
  });
  return approval;
}

export class ActionService {
  private readonly deps: ApplicationDeps;
  private readonly connector: EmailConnector;
  private readonly registry: ConnectorRegistry;
  private readonly notifications: NotificationService;
  private readonly host: ActionDispatchHost;
  private readonly dispatchHandler: ActionHandler<
    EmailDispatchCommand,
    ActionDispatchOutcome
  >;
  private readonly reconcileHandler: ActionHandler<
    EmailReconcileCommand,
    ActionReceipt
  >;
  private readonly approvalTtlMs: number;
  private readonly reconcileDelayMs: number;
  private readonly connectorTimeoutMs: number;
  private readonly dispatchReadiness: DispatchReadiness | undefined;
  private readonly dispatchScope: EmailDispatchScope | undefined;

  constructor(options: ActionServiceOptions) {
    this.deps = options.deps;
    this.connector = options.connector;
    this.registry = options.registry;
    this.notifications = options.notifications;
    this.approvalTtlMs = options.approvalTtlMs ?? DEFAULT_APPROVAL_TTL_MS;
    this.reconcileDelayMs = options.reconcileDelayMs ?? DEFAULT_RECONCILE_DELAY_MS;
    this.connectorTimeoutMs =
      options.connectorTimeoutMs ?? DEFAULT_CONNECTOR_TIMEOUT_MS;
    this.dispatchReadiness = options.dispatchReadiness;
    this.dispatchScope = options.dispatchScope === undefined
      ? undefined
      : { ...options.dispatchScope };
    this.host = new ActionDispatchHost(options.lock);
    this.dispatchHandler = {
      action_kind: "email.send",
      capability: "email.send",
      canonicalization_version: ACTION_CANONICALIZATION_VERSION,
      parse: (actor, input) => {
        const verifiedActor = requireActionActor(actor);
        const parsed = parseInput(actionDispatchInputSchema, input);
        return {
          actor: verifiedActor,
          plan_id: parsed.plan_id,
          expected_revision: parsed.expected_revision,
          approval_id: parsed.approval_id,
          nonce: parsed.nonce,
        };
      },
      // 锁外只取账户键并通过能力门；锁内仍会重新读取计划并重跑全部检查。
      prepare: async (command) => {
        const initial = this.deps.store.read((tx) =>
          tx.findActionPlan(makePlanId(command.plan_id)),
        );
        if (initial === undefined) {
          throw new AppError("precondition_failed", "行动计划不存在");
        }
        // 能力门先于保险库、网络与任何写入；未声明 email.send 时零调用。
        this.registry.assertCapability(this.connector.connector_id, "email.send");
        return initial.account_id;
      },
      execute: (command, trackWrite) => this.dispatchLocked(command, trackWrite),
    };
    this.reconcileHandler = {
      action_kind: "email.send",
      capability: "email.send",
      canonicalization_version: ACTION_CANONICALIZATION_VERSION,
      parse: (actor, input) => {
        const verifiedActor = requireActionActor(actor);
        const parsed = parseInput(actionStatusInputSchema, input);
        return { actor: verifiedActor, plan_id: parsed.plan_id };
      },
      // 核对不经过 email.send 能力门：它只查询既有回执，不产生新外部写。
      prepare: async (command) => {
        const initial = this.deps.store.read((tx) =>
          tx.findActionPlan(makePlanId(command.plan_id)),
        );
        if (initial === undefined) {
          throw new AppError("precondition_failed", "行动计划不存在");
        }
        return initial.account_id;
      },
      query: (command) => this.reconcileLocked(command),
    };
  }

  /** 设备批准沿用与本机相同的批准期限。 */
  get approvalTtl(): number {
    return this.approvalTtlMs;
  }

  /**
   * 在调用方事务内构造私密预览。
   *
   * 只供已通过设备验证的 host 服务读取；不会自行提交事务或触发连接器。
   */
  previewInTransaction(
    tx: DomainTransaction,
    plan: ActionPlan,
  ): PrivateActionView {
    return this.privateViewTx(tx, plan);
  }

  prepare(actor: unknown, input: unknown): PreparedAction {
    requireActor(actor);
    const parsed = parseInput(actionPrepareInputSchema, input);
    return runCommand(this.deps, "prepareAction", () => {
      const now = this.deps.clock.now();
      assertContentSize(parsed.body, this.deps.limits);
      const payload = normalizeEmailPayload(parsed);
      const target = normalizeEmailTarget(parsed);
      const attachments = normalizeEmailAttachments(parsed.attachments ?? []);
      if (
        parsed.not_before !== undefined &&
        Date.parse(parsed.not_before) >=
          Date.parse(now) + parsed.expires_in_ms
      ) {
        throw new AppError("invalid_request", "生效时间晚于计划期限");
      }
      const expiresAt = new Date(
        Date.parse(now) + parsed.expires_in_ms,
      ).toISOString();
      const notBefore = parsed.not_before ?? now;
      const operationId = makeOperationId(
        parsed.operation_id ?? this.deps.ids.next("operation"),
      );

      const prepared = this.deps.store.transaction((tx) => {
        const account = tx.findAccount(parsed.account_id);
        if (account === undefined) {
          throw new AppError("precondition_failed", "账户连接不存在");
        }
        if (account.connector_id !== this.connector.connector_id) {
          throw new AppError("precondition_failed", "账户连接器不匹配");
        }
        assertAccountUsable(
          account,
          account.subject_ref,
          account.consent_version,
        );

        let commitment: Commitment | undefined;
        if (
          parsed.commitment_id !== undefined &&
          parsed.expected_commitment_revision !== undefined
        ) {
          commitment = assertCommitmentBinding(
            tx.findCommitment(makeCommitmentId(parsed.commitment_id)),
            parsed.commitment_id,
            parsed.expected_commitment_revision,
          );
        }

        const existing = tx.findActionPlanByOperation(operationId);
        if (existing !== undefined) {
          this.assertSamePreparedInput(
            tx,
            existing,
            account,
            payload,
            target,
            parsed.visibility,
            attachments,
          );
          return {
            view: this.privateViewTx(tx, existing),
            approval_nonce: tx.getObject(existing.approval_nonce_ref).content,
          };
        }

        const approvedAttachments = attachments.map((attachment) => {
          const contentRef = insertPrivateObject(
            this.deps,
            tx,
            "attachment_content",
            attachment.content,
            now,
            MAX_ATTACHMENT_CONTENT_CHARS,
          );
          return {
            attachment_id: makeAttachmentId(this.deps.ids.next("attachment")),
            file_name: attachment.file_name,
            content_type: attachment.content_type,
            byte_length: attachment.byte_length,
            content_digest: attachment.content_digest,
            content_encoding: attachment.content_encoding,
            content_ref: contentRef,
          };
        });

        const canonicalText = canonicalActionText({
          account_id: account.account_id,
          account_subject_ref: account.subject_ref,
          target,
          visibility: parsed.visibility,
          payload,
          attachments: approvedAttachments,
        });
        const digestText = actionDigest(canonicalText);

        const payloadRef = insertPrivateObject(
          this.deps,
          tx,
          "action_payload",
          canonicalText,
          now,
        );
        const digestRef = insertBrokerObject(
          this.deps,
          tx,
          "action_digest",
          digestText,
          "derived-restricted",
          now,
        );
        const nonce = this.deps.ids.next("nonce");
        const nonceRef = insertPrivateObject(
          this.deps,
          tx,
          "approval_nonce",
          nonce,
          now,
        );

        const plan: ActionPlan = {
          plan_id: makePlanId(this.deps.ids.next("plan")),
          revision: 1,
          operation_id: operationId,
          safe_ref: makeActionRefId(this.deps.ids.next("action_ref")),
          action_type: "email.send",
          account_id: account.account_id,
          account_subject_ref: account.subject_ref,
          target,
          visibility: parsed.visibility,
          payload_ref: payloadRef,
          payload_digest_ref: digestRef,
          canonicalization_version: ACTION_CANONICALIZATION_VERSION,
          attachments: approvedAttachments,
          object_version: EMAIL_OBJECT_VERSION,
          preconditions: buildPreconditions(account, commitment),
          policy_version: parsed.policy_version ?? DEFAULT_POLICY_VERSION,
          consent_version: account.consent_version,
          execution_state: "awaiting_approval",
          not_before: notBefore,
          expires_at: expiresAt,
          approval_nonce_ref: nonceRef,
          ...(commitment === undefined
            ? {}
            : {
                commitment_id: commitment.commitment_id,
                commitment_revision: commitment.revision,
              }),
          created_at: now,
          updated_at: now,
        };
        tx.insertActionPlan(plan);
        appendActivity(
          this.deps,
          tx,
          now,
          "action.prepared",
          "action_plan",
          plan.plan_id,
          plan.revision,
          1,
        );
        this.deps.logger.info("action.prepared", {
          entity_kind: "action_plan",
          plan_id: plan.plan_id,
          action_type: plan.action_type,
          attachment_count: plan.attachments.length,
        });
        return {
          view: this.privateViewTx(tx, plan),
          approval_nonce: nonce,
        };
      });

      return prepared;
    });
  }

  /**
   * 由本地草稿生成最终发送计划。
   *
   * 计划复制草稿当前的 canonical 载荷与附件字节，并绑定草稿修订与摘要。
   * 草稿之后被修订或丢弃时，旧计划在派发前即失败，必须重新生成最终预览。
   * 本方法只读本地草稿与账户记录，不联系连接器。
   */
  prepareFromDraft(actor: unknown, input: unknown): PreparedAction {
    requireActor(actor);
    const parsed = parseInput(actionPrepareFromDraftInputSchema, input);
    return runCommand(this.deps, "prepareActionFromDraft", () => {
      return this.deps.store.transaction((tx) => {
        const draft = tx.findEmailDraft(makeDraftId(parsed.draft_id));
        if (draft === undefined) {
          throw new AppError("precondition_failed", "草稿不存在");
        }
        expectRevision(draft.revision, parsed.expected_revision);
        const plan = this.prepareDraftPlanTx(tx, draft, {
          operationId:
            parsed.operation_id ?? this.deps.ids.next("operation"),
          notBefore: parsed.not_before,
          expiresInMs: parsed.expires_in_ms,
          policyVersion: parsed.policy_version,
        });
        return {
          view: this.privateViewTx(tx, plan),
          approval_nonce: tx.getObject(plan.approval_nonce_ref).content,
        };
      });
    });
  }

  /**
   * 在本机组合根事务内为已写入草稿构造待批准计划。
   *
   * 调用方负责草稿写入、设备核验与结果登记。返回的批准口令仅供宿主
   * 后续设备挑战使用；不得进入 Pi 工具结果或普通日志。
   */
  prepareFromDraftInTransaction(
    tx: DomainTransaction,
    draft: EmailDraft,
    options: {
      readonly operationId: string;
      readonly expiresInMs: number;
      readonly policyVersion?: number | undefined;
    },
  ): ActionPlan {
    return this.prepareDraftPlanTx(tx, draft, {
      operationId: options.operationId,
      expiresInMs: options.expiresInMs,
      policyVersion: options.policyVersion,
    });
  }

  private prepareDraftPlanTx(
    tx: DomainTransaction,
    draft: EmailDraft,
    options: {
      readonly operationId: string;
      readonly expiresInMs: number;
      readonly notBefore?: string | undefined;
      readonly policyVersion?: number | undefined;
    },
  ): ActionPlan {
    const now = this.deps.clock.now();
    if (
      options.notBefore !== undefined &&
      Date.parse(options.notBefore) >=
        Date.parse(now) + options.expiresInMs
    ) {
      throw new AppError("invalid_request", "生效时间晚于计划期限");
    }
    const expiresAt = new Date(
      Date.parse(now) + options.expiresInMs,
    ).toISOString();
    const notBefore = options.notBefore ?? now;
    const operationId = makeOperationId(options.operationId);
    const account = tx.findAccount(draft.account_id);
    if (account === undefined) {
      throw new AppError("precondition_failed", "账户连接不存在");
    }
    if (account.connector_id !== this.connector.connector_id) {
      throw new AppError("precondition_failed", "账户连接器不匹配");
    }
    const usableAccount = assertAccountUsable(
      account,
      draft.account_subject_ref,
      draft.consent_version,
    );
    const verified = verifyDraftTx(
      tx,
      draft,
      this.connector.connector_id,
    );
    const commitment = loadDraftCommitmentTx(tx, draft);

    const existing = tx.findActionPlanByOperation(operationId);
    if (existing !== undefined) {
      this.assertSameDraftPlan(existing, draft);
      return existing;
    }

    this.assertNoLivePlanForDraftRevision(tx, draft.draft_id, draft.revision);

    const approvedAttachments = draft.attachments.map(
      (attachment, index) => {
        const content = verified.attachment_contents[index];
        if (content === undefined) {
          throw new AppError("internal_error", "草稿附件字节缺失");
        }
        return {
          attachment_id: attachment.attachment_id,
          file_name: attachment.file_name,
          content_type: attachment.content_type,
          byte_length: attachment.byte_length,
          content_digest: attachment.content_digest,
          content_ref: insertPrivateObject(
            this.deps,
            tx,
            "attachment_content",
            content.content,
            now,
            MAX_ATTACHMENT_CONTENT_CHARS,
          ),
          content_encoding: content.content_encoding,
        };
      },
    );

    const payloadRef = insertPrivateObject(
      this.deps,
      tx,
      "action_payload",
      verified.payload_text,
      now,
    );
    const digestRef = insertBrokerObject(
      this.deps,
      tx,
      "action_digest",
      draft.payload_digest,
      "derived-restricted",
      now,
    );
    const nonce = this.deps.ids.next("nonce");
    const nonceRef = insertPrivateObject(
      this.deps,
      tx,
      "approval_nonce",
      nonce,
      now,
    );

    const plan: ActionPlan = {
      plan_id: makePlanId(this.deps.ids.next("plan")),
      revision: 1,
      operation_id: operationId,
      safe_ref: makeActionRefId(this.deps.ids.next("action_ref")),
      action_type: "email.send",
      account_id: usableAccount.account_id,
      account_subject_ref: draft.account_subject_ref,
      target: draft.target,
      visibility: draft.visibility,
      payload_ref: payloadRef,
      payload_digest_ref: digestRef,
      canonicalization_version: ACTION_CANONICALIZATION_VERSION,
      attachments: approvedAttachments,
      object_version: EMAIL_OBJECT_VERSION,
      preconditions: buildPreconditions(usableAccount, commitment),
      policy_version: options.policyVersion ?? DEFAULT_POLICY_VERSION,
      consent_version: draft.consent_version,
      execution_state: "awaiting_approval",
      not_before: notBefore,
      expires_at: expiresAt,
      approval_nonce_ref: nonceRef,
      draft_binding: {
        draft_id: draft.draft_id,
        draft_revision: draft.revision,
        draft_payload_digest: draft.payload_digest,
      },
      ...(commitment === undefined
        ? {}
        : {
            commitment_id: commitment.commitment_id,
            commitment_revision: commitment.revision,
          }),
      created_at: now,
      updated_at: now,
    };
    tx.insertActionPlan(plan);
    appendActivity(
      this.deps,
      tx,
      now,
      "action.prepared",
      "action_plan",
      plan.plan_id,
      plan.revision,
      1,
    );
    this.deps.logger.info("action.prepared", {
      entity_kind: "action_plan",
      plan_id: plan.plan_id,
      action_type: plan.action_type,
      draft_revision: draft.revision,
      attachment_count: plan.attachments.length,
    });
    return plan;
  }

  approve(actor: unknown, input: unknown): ActionApproval {
    const verifiedActor = requireActor(actor);
    const parsed = parseInput(actionApproveInputSchema, input);
    return runCommand(this.deps, "approveAction", () => {
      const now = this.deps.clock.now();
      const result = this.deps.store.transaction(
        (tx): ActionApproval | "expired" =>
          approveActionInTransaction(this.deps, tx, {
            planId: makePlanId(parsed.plan_id),
            expectedRevision: parsed.expected_revision,
            approver: verifiedActor,
            nonce: parsed.nonce,
            now,
            approvalTtlMs: this.approvalTtlMs,
          }),
      );
      if (result === "expired") {
        throw new AppError("action_expired");
      }
      return result;
    });
  }

  async dispatch(actor: unknown, input: unknown): Promise<ActionDispatchOutcome> {
    const command = this.dispatchHandler.parse(actor, input);
    return runCommandAsync(this.deps, "dispatchAction", () =>
      this.host.dispatch(this.dispatchHandler, command),
    );
  }

  /** 账户锁内执行：重读计划、重跑全部检查、写入意图后仅调用一次连接器。 */
  private async dispatchLocked(
    command: EmailDispatchCommand,
    trackWrite: TrackConnectorWrite,
  ): Promise<ActionDispatchOutcome> {
    const planId = makePlanId(command.plan_id);
    const preflight = this.deps.store.read((tx) =>
      this.preflightDispatch(
        tx,
        planId,
        command.expected_revision,
        command.approval_id,
        command.nonce,
        command.actor,
      ),
    );
    // NEXT-02：在既有预检之后、写意图之前，用统一目标前置检查与最终预览
    // 复核同一计划；未就绪或摘要不一致时不写意图、不消费批准。事务内仍会
    // 重新读取计划与批准，因此这里的投影检查不替代原子 CAS。
    this.dispatchReadiness?.assertReady(
      command.actor,
      preflight.plan.plan_id,
      preflight.digestText,
      preflight.plan.account_id,
    );
    const recorded = this.persistIntent(preflight);
    // 意图已提交且与计划快照一致时才允许产生外部副作用。
    assertIntentRecordedBeforeCall(recorded.plan, recorded.intent);
    const send = await this.callConnector(preflight.request, trackWrite);
    const receipt = await this.finalizeDispatch(recorded.plan, send);
    return {
      plan: receipt.plan,
      receipt: receipt.receipt,
      connector_called: true,
    };
  }

  cancel(actor: unknown, input: unknown): ActionPlan {
    requireActor(actor);
    const parsed = parseInput(actionRefInputSchema, input);
    return runCommand(this.deps, "cancelAction", () => {
      const now = this.deps.clock.now();
      return this.deps.store.transaction((tx) => {
        const planId = makePlanId(parsed.plan_id);
        const plan = tx.findActionPlan(planId);
        if (plan === undefined) {
          throw new AppError("precondition_failed", "行动计划不存在");
        }
        const nextPlan = cancelPlanInTransaction(
          this.deps,
          tx,
          plan,
          parsed.expected_revision,
          now,
        );
        this.deps.logger.info("action.cancelled", {
          entity_kind: "action_plan",
          plan_id: nextPlan.plan_id,
          revision: nextPlan.revision,
        });
        return nextPlan;
      });
    });
  }

  /** 查询式核对允许本机或已配对设备；仍只查询，不重发、不换通道。 */
  async reconcile(actor: unknown, input: unknown): Promise<ActionReceipt> {
    const command = this.reconcileHandler.parse(actor, input);
    return runCommandAsync(this.deps, "reconcileAction", () =>
      this.host.query(this.reconcileHandler, command),
    );
  }

  /** 账户锁内只读核对：允许把已提交但无回执的派发落为 unknown。 */
  private async reconcileLocked(
    command: EmailReconcileCommand,
  ): Promise<ActionReceipt> {
    const planId = makePlanId(command.plan_id);
    let state = this.deps.store.read((tx) => {
      const plan = tx.findActionPlan(planId);
      const receipt = tx.findReceiptByPlan(planId);
      return { plan, receipt };
    });
    if (state.plan === undefined) {
      throw new AppError("precondition_failed", "行动计划不存在");
    }
    if (
      state.receipt === undefined &&
      (state.plan.execution_state === "dispatch_intent" ||
        state.plan.execution_state === "dispatched")
    ) {
      this.recordUnknownReceipt(state.plan);
      state = this.deps.store.read((tx) => {
        const plan = tx.findActionPlan(planId);
        const receipt = tx.findReceiptByPlan(planId);
        return { plan, receipt };
      });
    }
    const plan = state.plan;
    if (plan === undefined) {
      throw new AppError("precondition_failed", "行动计划不存在");
    }
    const receipt = state.receipt;
    if (receipt === undefined) {
      throw new AppError("precondition_failed", "没有可核对的回执");
    }
    if (receipt.execution_state === "succeeded" &&
        receipt.verification !== "unverified") {
      return receipt;
    }
    if (receipt.execution_state === "failed") {
      return receipt;
    }
    if (receipt.verification === "mismatch") {
      return receipt;
    }
    const remoteReceiptId = this.deps.store.read((tx) => {
      this.assertCurrentConnector(tx.findAccount(plan.account_id));
      if (receipt.remote_receipt_ref === undefined) {
        return undefined;
      }
      // 本地对象引用不是远端 ID；已有证据不可读时禁止退回 operation 查询。
      const text = readObjectText(tx, receipt.remote_receipt_ref, "");
      if (text.length === 0) {
        throw new AppError("precondition_failed", "远端回执内容不可用");
      }
      return text;
    });
    const query = await this.callQuery(
      plan.operation_id,
      plan.account_id,
      remoteReceiptId,
      plan.object_version,
    );
    return this.applyReconcileResult(plan, receipt, query);
  }

  /**
   * 启动恢复：intent/dispatched 但没有回执的计划一律落为 unknown，
   * 未确认的 delivering 退回 retry_wait。两者都不自动重发业务。
   */
  recoverPendingActions(actor: unknown): {
    readonly unknown_actions: number;
    readonly retry_deliveries: number;
  } {
    requireActor(actor);
    return runCommand(this.deps, "recoverPendingActions", () => {
      const plans = this.deps.store.read((tx) => tx.listActionPlans());
      let unknownActions = 0;
      for (const plan of plans) {
        if (
          plan.execution_state !== "dispatch_intent" &&
          plan.execution_state !== "dispatched"
        ) {
          continue;
        }
        try {
          if (this.recordUnknownReceipt(plan)) {
            unknownActions += 1;
          }
        } catch (error) {
          // 容量满时保留未决 intent，待容量释放后再次恢复；不丢状态。
          if (isAppError(error) && error.code === "capacity_exceeded") {
            this.deps.logger.warn("action.recovery_unknown", {
              entity_kind: "action_plan",
              plan_id: plan.plan_id,
              code: error.code,
            });
            continue;
          }
          throw error;
        }
      }
      const retryDeliveries = this.notifications.recoverDeliveries(actor);
      return { unknown_actions: unknownActions, retry_deliveries: retryDeliveries };
    });
  }

  /**
   * 人工接管视图：列出需要关注的计划，只暴露只读核对与通知重试。
   *
   * 不返回正文、收件人或远端回执详情；不提供重发入口。
   */
  getMaintenanceView(actor: unknown): PrivateActionMaintenanceView {
    requireActor(actor);
    return runCommand(this.deps, "getActionMaintenanceView", () => {
      const now = this.deps.clock.now();
      return this.deps.store.read((tx) =>
        this.maintenanceViewInTransaction(tx, now),
      );
    });
  }

  /** 供工作台快照在同一只读事务内复用，避免嵌套事务。 */
  maintenanceViewInTransaction(
    tx: DomainTransaction,
    now: string,
  ): PrivateActionMaintenanceView {
    const entries: ActionMaintenanceEntry[] = [];
    for (const plan of tx.listActionPlans()) {
      const receipt = tx.findReceiptByPlan(plan.plan_id);
      const delivery = tx.findLatestDeliveryBySource("action", plan.plan_id);
      if (!actionNeedsAttention(plan.execution_state, receipt)) {
        continue;
      }
      const notification = notificationStateOf(delivery);
      const allowed: ActionMaintenanceAction[] = [];
      if (
        plan.execution_state === "unknown" ||
        plan.execution_state === "failed"
      ) {
        allowed.push("reconcile");
      }
      if (
        delivery !== undefined &&
        delivery.state !== "delivered" &&
        delivery.state !== "abandoned"
      ) {
        allowed.push("retry_notification");
      }
      entries.push({
        plan_id: plan.plan_id,
        safe_ref: plan.safe_ref,
        execution_state: plan.execution_state,
        verification: receipt?.verification ?? "inconclusive",
        notification,
        allowed_actions: allowed,
        updated_at: plan.updated_at,
      });
    }
    return {
      generated_at: now,
      entries,
      resend_supported: false,
    };
  }

  getPreview(actor: unknown, input: unknown): PrivateActionView {
    requireActor(actor);
    const parsed = parseInput(actionStatusInputSchema, input);
    return runCommand(this.deps, "getActionPreview", () =>
      this.deps.store.read((tx) => {
        const plan = tx.findActionPlan(makePlanId(parsed.plan_id));
        if (plan === undefined) {
          throw new AppError("precondition_failed", "行动计划不存在");
        }
        return this.privateViewTx(tx, plan);
      }),
    );
  }

  /**
   * 供已配对设备的附件导出使用。
   *
   * 摘要与字节长度不符时拒绝，避免把与批准载荷不一致的字节交给设备。
   */
  readAttachmentForExport(
    tx: DomainTransaction,
    plan: ActionPlan,
    attachmentId: AttachmentId,
  ): {
    readonly attachment: ApprovedAttachment;
    readonly content: string;
    readonly content_encoding: "utf8" | "base64";
  } {
    const attachment = plan.attachments.find(
      (candidate) => candidate.attachment_id === attachmentId,
    );
    if (attachment === undefined) {
      throw new AppError("precondition_failed", "附件不存在");
    }
    const stored = this.readAttachment(
        tx,
        attachment.content_ref,
        attachment.content_digest,
        attachment.byte_length,
        attachment.content_encoding ?? "utf8",
      );
    return { attachment, ...stored };
  }

  getReceipt(actor: unknown, input: unknown): ActionReceipt {
    requireActor(actor);
    const parsed = parseInput(actionStatusInputSchema, input);
    return runCommand(this.deps, "getActionReceipt", () => {
      const receipt = this.deps.store.read((tx) =>
        tx.findReceiptByPlan(makePlanId(parsed.plan_id)),
      );
      if (receipt === undefined) {
        throw new AppError("precondition_failed", "行动回执不存在");
      }
      return receipt;
    });
  }

  getSafeStatus(input: unknown): SafeActionStatus {
    const parsed = parseInput(actionStatusInputSchema, input);
    return runCommand(this.deps, "getSafeActionStatus", () => {
      const planId = makePlanId(parsed.plan_id);
      return this.deps.store.read((tx) => {
        const plan = tx.findActionPlan(planId);
        if (plan === undefined) {
          throw new AppError("precondition_failed", "行动计划不存在");
        }
        const receipt = tx.findReceiptByPlan(planId);
        const delivery = tx.findLatestDeliveryBySource("action", plan.plan_id);
        const notification = notificationStateOf(delivery);
        const needsAttention =
          actionNeedsAttention(plan.execution_state, receipt) ||
          notification === "failed";
        return {
          action_ref: plan.safe_ref,
          execution_state: plan.execution_state,
          verification: receipt?.verification ?? "pending",
          notification,
          ...(delivery === undefined ? {} : { delivery_id: delivery.delivery_id }),
          needs_attention: needsAttention,
          ...(receipt === undefined || !isErrorCode(receipt.execution_code)
            ? {}
            : { safe_error_code: receipt.execution_code }),
          updated_at: plan.updated_at,
        };
      });
    });
  }

  private preflightDispatch(
    tx: DomainTransaction,
    planId: ReturnType<typeof makePlanId>,
    expectedRevision: number,
    approvalIdInput: string,
    nonce: string,
    actor: ActionActor,
  ): DispatchPreflight {
    const plan = tx.findActionPlan(planId);
    if (plan === undefined) {
      throw new AppError("precondition_failed", "行动计划不存在");
    }
    expectRevision(plan.revision, expectedRevision);
    if (
      plan.execution_state === "dispatch_intent" ||
      plan.execution_state === "dispatched" ||
      plan.execution_state === "succeeded" ||
      plan.execution_state === "unknown"
    ) {
      throw new AppError("action_already_dispatched");
    }
    if (plan.execution_state !== "approved") {
      throw new AppError("precondition_failed", "行动计划尚未批准");
    }
    if (plan.draft_binding !== undefined) {
      this.assertDraftStillCurrent(tx, plan);
    }

    const approval = tx.findApproval(makeApprovalId(approvalIdInput));
    if (
      approval === undefined ||
      approval.plan_id !== plan.plan_id ||
      plan.approval_id !== approval.approval_id
    ) {
      throw new AppError("stale_approval");
    }
    assertApprovalUsableState(approval.state);
    assertApprovalMatchesPlan(approval, plan);
    assertApprovalApprovedBy(approval, actor);
    if (actor.surface === "paired_device") {
      this.assertPairedDeviceDispatchable(tx, approval, actor.device_id);
    }

    const now = this.deps.clock.now();
    assertPlanUsableNow(plan, now);
    assertApprovalUnexpired(approval, now);

    const nonceText = tx.getObject(plan.approval_nonce_ref).content;
    assertApprovalNonceMatches(nonce, nonceText);

    const account = tx.findAccount(plan.account_id);
    const usableAccount = assertAccountUsable(
      account,
      plan.account_subject_ref,
      plan.consent_version,
    );
    this.assertCurrentConnector(usableAccount);
    const commitment = loadCommitmentForPlanTx(tx, plan);
    assertPreconditions(plan, usableAccount, commitment);

    const payloadText = this.readPayload(tx, plan);
    const parsedCanonical = parseCanonicalActionText(payloadText);
    this.assertCanonicalMatchesPlan(plan, parsedCanonical, payloadText);

    const digestText = tx.getObject(plan.payload_digest_ref).content;
    if (actionDigest(payloadText) !== digestText) {
      throw new AppError("payload_digest_mismatch");
    }
    const approvalDigest = tx.getObject(approval.payload_digest_ref).content;
    assertApprovalDigestMatches(approvalDigest, digestText);
    if (this.dispatchScope !== undefined) {
      if (plan.plan_id !== this.dispatchScope.plan_id) {
        throw new AppError("scope_denied");
      }
      if (digestText !== this.dispatchScope.payload_digest) {
        throw new AppError("payload_digest_mismatch");
      }
    }

    const request: EmailSendRequest = {
      operation_id: plan.operation_id,
      account_id: plan.account_id,
      to: parsedCanonical.payload.to,
      cc: parsedCanonical.payload.cc,
      bcc: parsedCanonical.payload.bcc,
      subject: parsedCanonical.payload.subject,
      body: parsedCanonical.payload.body,
      ...(parsedCanonical.target.thread_id === undefined
        ? {}
        : { thread_id: parsedCanonical.target.thread_id }),
      ...(parsedCanonical.target.in_reply_to === undefined
        ? {}
        : { in_reply_to: parsedCanonical.target.in_reply_to }),
      attachments: plan.attachments.map((attachment) => {
        const stored = this.readAttachment(
          tx,
          attachment.content_ref,
          attachment.content_digest,
          attachment.byte_length,
          attachment.content_encoding ?? "utf8",
        );
        return {
          file_name: attachment.file_name,
          content_type: attachment.content_type,
          content: stored.content,
          content_encoding: stored.content_encoding,
        };
      }),
    };

    return { plan, approval, request, digestText, ...(actor.surface === "paired_device" ? { device_id: actor.device_id } : {}) };
  }

  private assertCurrentConnector(account: AccountConnection | undefined): void {
    if (account?.connector_id !== this.connector.connector_id) {
      throw new AppError("connector_unavailable", "原邮件连接器未装配");
    }
  }

  /**
   * 派发前重新核对设备：批准时有效不代表现在有效。
   * 冻结、吊销或凭据缺失都在连接器调用前拒绝。
   */
  private assertPairedDeviceDispatchable(
    tx: DomainTransaction,
    approval: ActionApproval,
    deviceId: DeviceId,
  ): void {
    if (
      approval.device_id === undefined ||
      approval.device_id !== deviceId ||
      approval.approver.device_id !== deviceId
    ) {
      throw new AppError("actor_mismatch");
    }
    const device = tx.findDevice(deviceId);
    if (device === undefined || device.state === "pairing") {
      throw new AppError("device_unpaired");
    }
    switch (device.state) {
      case "frozen":
        throw new AppError("device_frozen");
      case "revoked":
        throw new AppError("device_revoked");
      case "active":
        break;
    }
    if (device.credential_ref === undefined) {
      throw new AppError("device_key_missing");
    }
  }

  private persistIntent(preflight: DispatchPreflight): {
    readonly plan: ActionPlan;
    readonly intent: DispatchIntent;
  } {
    const now = this.deps.clock.now();
    try {
      return this.deps.store.transaction((tx) => {
        const plan = tx.findActionPlan(preflight.plan.plan_id);
        if (plan === undefined) {
          throw new AppError("precondition_failed", "行动计划不存在");
        }
        expectRevision(plan.revision, preflight.plan.revision);
        if (plan.execution_state !== "approved") {
          throw new AppError("action_already_dispatched");
        }
        const approval = tx.findApproval(preflight.approval.approval_id);
        if (approval === undefined || approval.state !== "issued") {
          throw new AppError("approval_consumed");
        }
        if (preflight.device_id !== undefined) {
          // 预检到 intent 落盘之间可能收到冻结/吊销，写入前再核对一次。
          this.assertPairedDeviceDispatchable(
            tx,
            approval,
            preflight.device_id,
          );
        }
        if (tx.findIntentByOperation(plan.operation_id) !== undefined) {
          throw new AppError("action_already_dispatched");
        }

        // E1-d-26：状态检查保留在原位置，消费记录改由共享规则构造，
        // 与社交/课程内嵌批准使用同一条“每份批准最多一次”的语义。
        const consumed = consumeIssuedApproval(approval, now);
        tx.updateApproval(consumed);
        const intent: DispatchIntent = {
          intent_id: makeIntentId(this.deps.ids.next("intent")),
          operation_id: plan.operation_id,
          plan_id: plan.plan_id,
          plan_revision: plan.revision,
          approval_id: approval.approval_id,
          payload_digest_ref: plan.payload_digest_ref,
          account_id: plan.account_id,
          object_version: plan.object_version,
          recorded_at: now,
        };
        tx.insertIntent(intent);
        const nextPlan: ActionPlan = {
          ...plan,
          execution_state: "dispatch_intent",
          revision: advanceRevision(plan.revision),
          updated_at: now,
        };
        assertActionTransition(plan.execution_state, "dispatch_intent");
        tx.updateActionPlan(nextPlan, plan.revision);
        appendActivity(
          this.deps,
          tx,
          now,
          "action.dispatch_intent",
          "action_plan",
          nextPlan.plan_id,
          nextPlan.revision,
          1,
        );
        this.deps.logger.info("action.dispatch_intent", {
          entity_kind: "action_plan",
          plan_id: nextPlan.plan_id,
          approval_id: approval.approval_id,
          revision: nextPlan.revision,
        });
        return { plan: nextPlan, intent };
      });
    } catch (error) {
      // 业务前置错误原样透传；写入或未知故障统一表示 intent 未落盘。
      if (
        isAppError(error) &&
        (error.code === "revision_conflict" ||
          error.code === "action_already_dispatched" ||
          error.code === "approval_consumed" ||
          error.code === "precondition_failed")
      ) {
        throw error;
      }
      throw new AppError("dispatch_intent_persist_failed");
    }
  }

  private async callConnector(
    request: EmailSendRequest,
    trackWrite: TrackConnectorWrite,
  ): Promise<DispatchSendOutcome> {
    let raw: unknown;
    try {
      const pending = trackWrite(this.connector.send(request));
      raw = await withTimeout(pending, this.connectorTimeoutMs);
    } catch (error) {
      const code: ErrorCode = isAppError(error)
        ? error.code
        : "connector_unavailable";
      this.deps.logger.warn("action.unknown", {
        code,
      });
      return { kind: "unknown", code };
    }
    if (!isSendResult(raw)) {
      return { kind: "unknown", code: "connector_response_invalid" };
    }
    if (raw.kind === "accepted") {
      return {
        kind: "accepted",
        code: "precondition_failed",
        remoteReceiptId: raw.remote_receipt_id,
        remoteObjectVersion: raw.remote_object_version,
      };
    }
    return { kind: "rejected", code: raw.code };
  }

  private async finalizeDispatch(
    planAfterIntent: ActionPlan,
    outcome: DispatchSendOutcome,
  ): Promise<{ readonly plan: ActionPlan; readonly receipt: ActionReceipt }> {
    const now = this.deps.clock.now();
    let verification: VerificationOutcome = {
      verification: "pending",
      method: "none",
    };

    if (outcome.kind === "accepted") {
      verification = await this.verifyRemote(
        planAfterIntent.operation_id,
        planAfterIntent.account_id,
        outcome.remoteReceiptId,
        planAfterIntent.object_version,
      );
    }

    try {
      return this.deps.store.transaction((tx) => {
        const plan = tx.findActionPlan(planAfterIntent.plan_id);
        if (plan === undefined) {
          throw new AppError("precondition_failed", "行动计划不存在");
        }
        expectRevision(plan.revision, planAfterIntent.revision);
        if (tx.findReceiptByPlan(plan.plan_id) !== undefined) {
          throw new AppError("action_already_dispatched");
        }

        const classification = classifyDispatchResult(
          outcome,
          verification,
          now,
          this.reconcileDelayMs,
        );
        const nextState = classification.nextState;
        const receiptBase = newReceipt(
          this.deps,
          plan,
          now,
          nextState,
          classification.executionCode,
          classification.verification,
          {
            ...(classification.executedAt === undefined
              ? {}
              : { executedAt: classification.executedAt }),
            verificationMethod: classification.verificationMethod,
            ...(classification.verifiedObjectVersion === undefined
              ? {}
              : { verifiedObjectVersion: classification.verifiedObjectVersion }),
            ...(classification.nextReconcileAt === undefined
              ? {}
              : { nextReconcileAt: classification.nextReconcileAt }),
          },
        );
        const receipt: ActionReceipt =
          outcome.kind === "accepted" && outcome.remoteReceiptId !== undefined
            ? {
                ...receiptBase,
                remote_receipt_ref: insertBrokerObject(
                  this.deps,
                  tx,
                  "remote_receipt",
                  outcome.remoteReceiptId,
                  "derived-restricted",
                  now,
                ),
              }
            : receiptBase;

        tx.insertReceipt(receipt);
        const nextPlan: ActionPlan = {
          ...plan,
          execution_state: nextState,
          revision: advanceRevision(plan.revision),
          updated_at: now,
        };
        assertActionTransition(plan.execution_state, nextState);
        tx.updateActionPlan(nextPlan, plan.revision);
        this.notifications.queue(tx, nextPlan, receipt, now);

        appendActivity(
          this.deps,
          tx,
          now,
          classification.activityCode,
          "action_plan",
          nextPlan.plan_id,
          nextPlan.revision,
          1,
        );
        if (classification.verificationActivityCode !== undefined) {
          appendActivity(
            this.deps,
            tx,
            now,
            classification.verificationActivityCode,
            "action_receipt",
            receipt.receipt_id,
            receipt.revision,
            1,
          );
        }
        this.deps.logger.info(
          classification.activityCode,
          {
            entity_kind: "action_plan",
            plan_id: nextPlan.plan_id,
            receipt_id: receipt.receipt_id,
            state: nextState,
            verification: receipt.verification,
          },
        );
        return { plan: nextPlan, receipt };
      });
    } catch (error) {
      if (isAppError(error) && error.code === "action_already_dispatched") {
        const existing = this.deps.store.read((tx) =>
          tx.findReceiptByPlan(planAfterIntent.plan_id),
        );
        if (existing !== undefined) {
          const plan = this.deps.store.read((tx) =>
            tx.findActionPlan(planAfterIntent.plan_id),
          );
          if (plan !== undefined) {
            return { plan, receipt: existing };
          }
        }
      }
      this.deps.logger.error("action.unknown", {
        plan_id: planAfterIntent.plan_id,
        code: "interrupted_needs_review",
      });
      throw new AppError("action_result_unknown");
    }
  }

  private async verifyRemote(
    operationId: string,
    accountId: string,
    remoteReceiptId: string | undefined,
    expectedObjectVersion: string,
  ): Promise<VerificationOutcome> {
    const manifest = this.registry.require(this.connector.connector_id);
    if (!manifest.receipt_query) {
      // 连接器未声明回执查询能力：保留“已操作，未核验”，不假装查到远端对象。
      return {
        verification: "unverified",
        method: "none",
        code: "verification_unavailable",
      };
    }
    let raw: unknown;
    try {
      raw = await withTimeout(
        this.connector.query({
          operation_id: operationId,
          account_id: accountId,
          ...(remoteReceiptId === undefined
            ? {}
            : { remote_receipt_id: remoteReceiptId }),
        }),
        this.connectorTimeoutMs,
      );
    } catch (error) {
      return {
        verification: "unverified",
        method: "api_query",
        code: isAppError(error) ? error.code : "verification_unavailable",
      };
    }
    if (!isQueryResult(raw)) {
      return {
        verification: "unverified",
        method: "api_query",
        code: "connector_response_invalid",
      };
    }
    if (raw.kind === "found") {
      if (
        raw.remote_object_version === expectedObjectVersion &&
        (remoteReceiptId === undefined || raw.remote_receipt_id === remoteReceiptId)
      ) {
        return {
          verification: "verified",
          method: "api_query",
          verifiedObjectVersion: raw.remote_object_version,
        };
      }
      return {
        verification: "mismatch",
        method: "api_query",
        verifiedObjectVersion: raw.remote_object_version,
        code: "verification_mismatch",
      };
    }
    if (raw.kind === "failed") {
      return { verification: "unverified", method: "api_query", code: raw.code };
    }
    return {
      verification: "unverified",
      method: "api_query",
      code: "verification_unavailable",
    };
  }

  private async callQuery(
    operationId: string,
    accountId: string,
    remoteReceiptId: string | undefined,
    expectedObjectVersion: string,
  ): Promise<VerificationOutcome> {
    return this.verifyRemote(
      operationId,
      accountId,
      remoteReceiptId,
      expectedObjectVersion,
    );
  }

  private applyReconcileResult(
    plan: ActionPlan,
    receipt: ActionReceipt,
    query: VerificationOutcome,
  ): ActionReceipt {
    const now = this.deps.clock.now();
    return this.deps.store.transaction((tx) => {
      const currentPlan = tx.findActionPlan(plan.plan_id);
      const currentReceipt = tx.findReceiptByPlan(plan.plan_id);
      if (currentPlan === undefined || currentReceipt === undefined) {
        throw new AppError("precondition_failed", "行动记录不存在");
      }
      expectRevision(currentReceipt.revision, receipt.revision);

      let nextState = currentPlan.execution_state;
      if (query.verification === "verified") {
        nextState = "succeeded";
      } else if (query.verification === "mismatch") {
        nextState = "succeeded";
      }

      const nextReceipt: ActionReceipt = {
        ...currentReceipt,
        execution_state:
          nextState === "succeeded" ? "succeeded" : currentReceipt.execution_state,
        execution_code:
          query.verification === "verified"
            ? "ok"
            : query.code ?? currentReceipt.execution_code,
        verification: query.verification,
        verification_method: query.method,
        ...(query.verifiedObjectVersion === undefined
          ? {}
          : { verified_object_version: query.verifiedObjectVersion }),
        last_observed_at: now,
        reconcile_attempts: currentReceipt.reconcile_attempts + 1,
        next_reconcile_at: new Date(
          Date.parse(now) + this.reconcileDelayMs,
        ).toISOString(),
        revision: advanceRevision(currentReceipt.revision),
        updated_at: now,
      };
      tx.updateReceipt(nextReceipt, currentReceipt.revision);

      const nextPlan: ActionPlan = {
        ...currentPlan,
        execution_state: nextState,
        revision: advanceRevision(currentPlan.revision),
        updated_at: now,
      };
      if (nextState !== currentPlan.execution_state) {
        assertActionTransition(currentPlan.execution_state, nextState);
      }
      tx.updateActionPlan(nextPlan, currentPlan.revision);
      this.notifications.queue(tx, nextPlan, nextReceipt, now);
      appendActivity(
        this.deps,
        tx,
        now,
        "action.reconciled",
        "action_plan",
        nextPlan.plan_id,
        nextPlan.revision,
        1,
      );
      this.deps.logger.info("action.reconciled", {
        entity_kind: "action_plan",
        plan_id: nextPlan.plan_id,
        receipt_id: nextReceipt.receipt_id,
        state: nextPlan.execution_state,
        verification: nextReceipt.verification,
      });
      return nextReceipt;
    });
  }

  /** 把无回执的 intent/dispatched 计划落为 unknown；返回是否发生写入。 */
  private recordUnknownReceipt(plan: ActionPlan): boolean {
    const now = this.deps.clock.now();
    return this.deps.store.transaction((tx) => {
      const current = tx.findActionPlan(plan.plan_id);
      if (
        current === undefined ||
        (current.execution_state !== "dispatch_intent" &&
          current.execution_state !== "dispatched")
      ) {
        return false;
      }
      if (tx.findReceiptByPlan(current.plan_id) !== undefined) {
        return false;
      }
      const receipt = newReceipt(
        this.deps,
        current,
        now,
        "unknown",
        "interrupted_needs_review",
        "inconclusive",
        {
          verificationMethod: "none",
          nextReconcileAt: new Date(
            Date.parse(now) + this.reconcileDelayMs,
          ).toISOString(),
        },
      );
      tx.insertReceipt(receipt);
      const nextPlan: ActionPlan = {
        ...current,
        execution_state: "unknown",
        revision: advanceRevision(current.revision),
        updated_at: now,
      };
      assertActionTransition(current.execution_state, "unknown");
      tx.updateActionPlan(nextPlan, current.revision);
      this.notifications.queue(tx, nextPlan, receipt, now);
      appendActivity(
        this.deps,
        tx,
        now,
        "action.recovery_unknown",
        "action_plan",
        nextPlan.plan_id,
        nextPlan.revision,
        1,
      );
      this.deps.logger.warn("action.recovery_unknown", {
        entity_kind: "action_plan",
        plan_id: nextPlan.plan_id,
        receipt_id: receipt.receipt_id,
      });
      return true;
    });
  }

  private readPayload(tx: DomainTransaction, plan: ActionPlan): string {
    try {
      return tx.getObject(plan.payload_ref).content;
    } catch {
      throw new AppError("payload_digest_mismatch");
    }
  }

  private readAttachment(
    tx: DomainTransaction,
    ref: ActionPlan["attachments"][number]["content_ref"],
    expectedDigest: string,
    expectedBytes: number,
    encoding: "utf8" | "base64",
  ): { readonly content: string; readonly content_encoding: "utf8" | "base64" } {
    let content: string;
    try {
      content = tx.getObject(ref).content;
    } catch {
      throw new AppError("payload_digest_mismatch", "附件内容已变化");
    }
    const decoded = decodeAttachmentContent(content, encoding);
    if (
      attachmentContentDigest(content, encoding) !== expectedDigest ||
      decoded.length !== expectedBytes
    ) {
      throw new AppError("payload_digest_mismatch", "附件内容已变化");
    }
    return { content, content_encoding: encoding };
  }

  private assertCanonicalMatchesPlan(
    plan: ActionPlan,
    parsed: ParsedCanonicalAction,
    payloadText: string,
  ): void {
    if (
      parsed.account_id !== plan.account_id ||
      !objectRefsEqual(parsed.account_subject_ref, plan.account_subject_ref) ||
      canonicalActionText({
        account_id: parsed.account_id,
        account_subject_ref: parsed.account_subject_ref,
        target: parsed.target,
        visibility: parsed.visibility,
        payload: parsed.payload,
        attachments: plan.attachments,
      }) !== payloadText
    ) {
      throw new AppError("payload_digest_mismatch");
    }
  }

  private privateViewTx(tx: DomainTransaction, plan: ActionPlan): PrivateActionView {
    const payloadText = this.readPayload(tx, plan);
    const parsed = parseCanonicalActionText(payloadText);
    const approval = tx.findApprovalByPlan(plan.plan_id);
    const receipt = tx.findReceiptByPlan(plan.plan_id);
    const delivery = tx.findLatestDeliveryBySource("action", plan.plan_id);
    return {
      plan,
      payload: parsed.payload,
      ...(approval === undefined ? {} : { approval }),
      ...(receipt === undefined ? {} : { receipt }),
      notification: notificationStateOf(delivery),
    };
  }

  /**
   * 派发前确认来源草稿仍是最初生成计划的那一版。
   *
   * 修订或丢弃草稿都不会改写既有计划；旧计划在此失败关闭，
   * 需要用户重新生成最终预览并重新批准。
   */
  private assertDraftStillCurrent(tx: DomainTransaction, plan: ActionPlan): void {
    const binding = plan.draft_binding;
    if (binding === undefined) {
      return;
    }
    const draft = tx.findEmailDraft(binding.draft_id);
    if (draft === undefined) {
      throw new AppError(
        "precondition_failed",
        "来源草稿已被丢弃，请重新生成最终预览",
      );
    }
    if (
      draft.revision !== binding.draft_revision ||
      draft.payload_digest !== binding.draft_payload_digest
    ) {
      throw new AppError(
        "payload_digest_mismatch",
        "来源草稿已变化，请重新生成最终预览",
      );
    }
  }

  /** 同一 operation_id 重试时只接受同一版草稿与同一来源事务。 */
  private assertSameDraftPlan(existing: ActionPlan, draft: EmailDraft): void {
    const binding = existing.draft_binding;
    if (
      binding === undefined ||
      binding.draft_id !== draft.draft_id ||
      binding.draft_revision !== draft.revision ||
      binding.draft_payload_digest !== draft.payload_digest ||
      existing.commitment_id !== draft.commitment_id ||
      existing.commitment_revision !== draft.commitment_revision
    ) {
      throw new AppError("request_id_conflict", "该操作标识对应了不同载荷");
    }
  }

  /**
   * 同一草稿修订最多保留一条在途计划，且成功或未知后不再自动生成新计划。
   * 明确失败、取消或过期可以重新生成；真正重发需要先修订草稿。
   */
  private assertNoLivePlanForDraftRevision(
    tx: DomainTransaction,
    draftId: DraftId,
    revision: number,
  ): void {
    const plans = tx
      .listActionPlansByDraft(draftId)
      .filter((plan) => plan.draft_binding?.draft_revision === revision);
    for (const plan of plans) {
      switch (plan.execution_state) {
        case "succeeded":
        case "unknown":
          throw new AppError(
            "precondition_failed",
            "该草稿修订已经派发过，请先修订草稿",
          );
        case "prepared":
        case "awaiting_approval":
        case "approved":
        case "dispatch_intent":
        case "dispatched":
          throw new AppError(
            "precondition_failed",
            "该草稿修订已有未完成的发送计划",
          );
        case "failed":
        case "cancelled":
        case "expired":
          break;
      }
    }
  }

  private assertSamePreparedInput(
    tx: DomainTransaction,
    plan: ActionPlan,
    account: AccountConnection,
    payload: EmailSendPayload,
    target: EmailTarget,
    visibility: EmailVisibility,
    attachments: readonly NormalizedAttachment[],
  ): void {
    const parsed = parseCanonicalActionText(this.readPayload(tx, plan));
    const samePayload =
      parsed.payload.to.join("\u0000") === payload.to.join("\u0000") &&
      parsed.payload.cc.join("\u0000") === payload.cc.join("\u0000") &&
      parsed.payload.bcc.join("\u0000") === payload.bcc.join("\u0000") &&
      parsed.payload.subject === payload.subject &&
      parsed.payload.body === payload.body;
    const sameTarget =
      parsed.target.thread_id === target.thread_id &&
      parsed.target.in_reply_to === target.in_reply_to;
    const sameAttachments =
      parsed.attachments.length === attachments.length &&
      parsed.attachments.every((entry, index) => {
        const incoming = attachments[index];
        return (
          incoming !== undefined &&
          entry.file_name === incoming.file_name &&
          entry.content_type === incoming.content_type &&
          entry.byte_length === incoming.byte_length &&
          entry.content_digest === incoming.content_digest
        );
      });
    if (
      parsed.account_id !== account.account_id ||
      parsed.visibility !== visibility ||
      !samePayload ||
      !sameTarget ||
      !sameAttachments
    ) {
      throw new AppError("request_id_conflict", "该操作标识对应了不同载荷");
    }
  }
}
