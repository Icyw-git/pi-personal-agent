/**
 * NEXT-11 L0 消息发送用例：prepare → approve → dispatch → reconcile。
 *
 * 消息发送与低敏通知是两条链路：本服务读写消息计划/派发台账与 private
 * 载荷，只在结果落库的同一事务里排队安全通知；通知不含正文、目标会话
 * 或远端消息 id，也不代表发送授权。
 *
 * 顺序约束：
 * 1. 计划绑定账户、平台、目标会话 id/版本、公开范围与最终正文；
 * 2. 批准绑定计划 revision、载荷摘要、账户主体、同意版本、策略版本与 nonce；
 * 3. 派发前先持久化 dispatching 记录，提交成功后才调用连接器一次；
 * 4. 超时、抛错或响应异常一律 unknown，只允许独立查询核对，不自动重发。
 */

import { z } from "zod";
import {
  EMBEDDED_APPROVAL_POLICY_VERSION,
  type ApprovalApprover,
} from "../contracts/action.js";
import type { ObjectRef } from "../contracts/common.js";
import {
  AppError,
  ERROR_CODES,
  isAppError,
  type ErrorCode,
} from "../contracts/errors.js";
import {
  MESSAGE_PLATFORMS,
  MESSAGE_REPLY_CANONICALIZATION_VERSION,
  MESSAGE_SEND_CANONICALIZATION_VERSION,
  MESSAGE_VISIBILITIES,
  messageActionType,
  messagePlatformForConnector,
  type MessagePayload,
  type MessageSendApproval,
  type MessageSendDispatch,
  type MessageSendPlan,
  type MessageSendPreview,
  type MessageSendSafeStatus,
} from "../contracts/message.js";
import {
  isEntityId,
  makeActionRefId,
  makeIntentId,
  makePlanId,
  type PlanId,
} from "../contracts/ids.js";
import { parseInput } from "../contracts/schemas.js";
import { actionDigest, assertAccountUsable } from "../domain/action.js";
import { requireActivePairedDevice } from "../domain/device.js";
import { advanceRevision, expectRevision } from "../domain/invariants.js";
import {
  assertMessageIdentifier,
  assertMessagePlanTransition,
  canonicalMessageSendText,
  messageBodyDigest,
  messageNeedsAttention,
} from "../domain/message.js";
import {
  assertMessageApprovalBinding,
  assertMessageApprovalUnexpired,
} from "../domain/messageApproval.js";
import { consumeApprovalOnce } from "../domain/approvalConsumption.js";
import {
  hasRaisedEmbeddedApproval,
  isEmbeddedApprovalPolicyCurrent,
} from "../domain/embeddedApprovalBinding.js";
import { assertMessageIntentRecordedBeforeCall } from "../domain/messageDispatchIntent.js";
import {
  classifyMessageDispatchResult,
  type MessageDispatchSendOutcome,
  type MessageDispatchVerificationOutcome,
} from "../domain/messageDispatchOutcome.js";
import type { ActionHandler, TrackConnectorWrite } from "../contracts/actionHandler.js";
import type {
  MessageQueryResult,
  MessageSendConnector,
  MessageSendResult,
} from "../ports/messageSendConnector.js";
import { ActionDispatchHost } from "./actionDispatchHost.js";
import {
  assertIssuedEmbeddedApprovalNonce,
  isEmbeddedApprovalNonceAvailable,
  issueEmbeddedApprovalNonce,
} from "./approvalNonce.js";
import type { ConnectorRegistry } from "./connectorRegistry.js";
import type { DispatchAuthGate } from "./dispatchAuthGate.js";
import type { KeyedLock } from "./keyedLock.js";
import {
  notificationStateOf,
  type NotificationService,
} from "./notificationService.js";
import {
  assertMessageReplyCurrent,
  resolveMessageReplyTarget,
  verifyMessagePayloadTx,
} from "./messageBinding.js";
import {
  appendActivity,
  assertContentSize,
  insertPrivateObject,
  requireActionActor,
  requireActor,
  runCommand,
  runCommandAsync,
  withTimeout,
  type ActionActor,
  type ApplicationDeps,
} from "./support.js";
import type { DomainTransaction } from "../ports/domainStore.js";

const DEFAULT_CONNECTOR_TIMEOUT_MS = 5_000;
/** 本机批准最长有效期；实际期限取计划期限与它的较小值。 */
const DEFAULT_APPROVAL_TTL_MS = 15 * 60 * 1000;

const planIdSchema = z
  .string()
  .min(1)
  .max(128)
  .refine((value) => isEntityId(value, "plan"), "invalid_plan_id");

const conversationValueSchema = z
  .string()
  .min(1)
  .max(256)
  .refine(
    (value) => !/[\u0000-\u001f\u007f]|\s/u.test(value),
    "invalid_object_value",
  );

const prepareSchema = z.strictObject({
  account_id: z.string().min(1).max(256),
  platform: z.enum(MESSAGE_PLATFORMS),
  conversation_id: conversationValueSchema,
  conversation_version: conversationValueSchema,
  visibility: z.enum(MESSAGE_VISIBILITIES),
  body: z.string().min(1).max(4_000_000),
  expires_in_ms: z.number().int().min(60_000).max(86_400_000),
});

const prepareReplySchema = prepareSchema.pick({
  account_id: true, body: true, expires_in_ms: true,
}).extend({ in_reply_to_message_id: conversationValueSchema });

const prepareVerifiedReplySchema = z.strictObject({
  account_id: conversationValueSchema,
  conversation_id: conversationValueSchema,
  conversation_version: conversationValueSchema,
  in_reply_to_message_id: conversationValueSchema,
  body: z.string().min(1).max(4_000_000),
  expires_in_ms: z.number().int().min(60_000).max(86_400_000),
});

const prepareVerifiedMessageSchema = z.strictObject({
  account_id: conversationValueSchema,
  conversation_id: conversationValueSchema,
  conversation_version: conversationValueSchema,
  body: z.string().min(1).max(4_000_000),
  expires_in_ms: z.number().int().min(60_000).max(86_400_000),
});

const approveSchema = z.strictObject({
  plan_id: planIdSchema,
  expected_revision: z.number().int().min(1),
});

const dispatchSchema = z.strictObject({
  plan_id: planIdSchema,
  expected_revision: z.number().int().min(1),
});

const planRefSchema = z.strictObject({ plan_id: planIdSchema });

export interface MessageSendServiceOptions {
  readonly deps: ApplicationDeps;
  readonly connector: MessageSendConnector;
  readonly registry: ConnectorRegistry;
  /** 结果通知与 Delivery；只携带安全模板参数。 */
  readonly notifications: NotificationService;
  /** host 持有的账户级锁；同账户跨 handler 共享同一实例。 */
  readonly lock: KeyedLock;
  readonly connectorTimeoutMs?: number | undefined;
  /** 批准有效期上限，默认 15 分钟；不延长计划期限。 */
  readonly approvalTtlMs?: number | undefined;
  /**
   * 可选：NEXT-08 写派发认证门。缺省时不检查认证会话，保持既有
   * 组合根与派发语义。
   */
  readonly authGate?: DispatchAuthGate | undefined;
}

export interface MessageSendDispatchOutcome {
  readonly plan: MessageSendPlan;
  readonly dispatch: MessageSendDispatch;
  readonly connector_called: boolean;
}

/** 在既有事务内签发消息批准；本机与已配对设备共用。 */
export interface MessageApproveBinding {
  readonly planId: PlanId;
  readonly expectedRevision: number;
  readonly approver: ApprovalApprover;
  readonly now: string;
  readonly nonceRef?: ObjectRef | undefined;
}

/** 设备批准接缝：不暴露连接器、注册表或锁。 */
export interface MessageDeviceApprovalPort {
  approveInTransaction(
    tx: DomainTransaction,
    binding: MessageApproveBinding,
  ): MessageSendPlan | "expired";
  dispatch(actor: unknown, input: unknown): Promise<MessageSendDispatchOutcome>;
}

/** 已核验会话消息的回复目标；只由可信读取服务生成。 */
export interface VerifiedMessageReplyTarget {
  readonly conversation_id: string;
  readonly conversation_version: string;
  readonly in_reply_to_message_id: string;
}

/** 宿主已核验可见群的普通消息目标；平台与可见范围由组合根固定。 */
export interface VerifiedMessageSendTarget {
  readonly account_id: string;
  readonly conversation_id: string;
  readonly conversation_version: string;
  readonly body: string;
  readonly expires_in_ms: number;
}

interface MessageDispatchCommand {
  readonly actor: ActionActor;
  readonly plan_id: string;
  readonly expected_revision: number;
}

interface MessageReconcileCommand {
  readonly plan_id: string;
}

type SendOutcome = MessageDispatchSendOutcome;
type VerificationOutcome = MessageDispatchVerificationOutcome;

function isErrorCode(value: unknown): value is ErrorCode {
  return (
    typeof value === "string" &&
    (ERROR_CODES as readonly string[]).includes(value)
  );
}

function isMessageSendResult(value: unknown): value is MessageSendResult {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const record = value as Record<string, unknown>;
  if (record.kind === "accepted") {
    return (
      typeof record.message_id === "string" &&
      record.message_id.length > 0 &&
      typeof record.conversation_id === "string" &&
      record.conversation_id.length > 0 &&
      typeof record.conversation_version === "string" &&
      record.conversation_version.length > 0
    );
  }
  if (record.kind === "rejected") {
    return isErrorCode(record.code);
  }
  return false;
}

function isMessageQueryResult(value: unknown): value is MessageQueryResult {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const record = value as Record<string, unknown>;
  if (record.kind === "found") {
    return (
      typeof record.message_id === "string" &&
      record.message_id.length > 0 &&
      typeof record.conversation_id === "string" &&
      typeof record.conversation_version === "string" &&
      typeof record.body_digest === "string"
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

export class MessageSendService {
  private readonly deps: ApplicationDeps;
  private readonly connector: MessageSendConnector;
  private readonly registry: ConnectorRegistry;
  private readonly notifications: NotificationService;
  private readonly host: ActionDispatchHost;
  private readonly dispatchHandler: ActionHandler<
    MessageDispatchCommand,
    MessageSendDispatchOutcome
  >;
  private readonly reconcileHandler: ActionHandler<
    MessageReconcileCommand,
    MessageSendDispatch
  >;
  private readonly connectorTimeoutMs: number;
  private readonly approvalTtlMs: number;
  private readonly authGate: DispatchAuthGate | undefined;

  constructor(options: MessageSendServiceOptions) {
    this.deps = options.deps;
    this.connector = options.connector;
    this.registry = options.registry;
    this.notifications = options.notifications;
    this.authGate = options.authGate;
    this.connectorTimeoutMs =
      options.connectorTimeoutMs ?? DEFAULT_CONNECTOR_TIMEOUT_MS;
    this.approvalTtlMs = options.approvalTtlMs ?? DEFAULT_APPROVAL_TTL_MS;
    if (!Number.isInteger(this.approvalTtlMs) || this.approvalTtlMs < 1) {
      throw new Error("approvalTtlMs 必须是正整数");
    }
    this.host = new ActionDispatchHost(options.lock);
    this.dispatchHandler = {
      action_kind: "message.send",
      capability: "message.send",
      canonicalization_version: MESSAGE_SEND_CANONICALIZATION_VERSION,
      parse: (actor, input) => {
        const verified = requireActionActor(actor);
        const parsed = parseInput(dispatchSchema, input);
        return {
          actor: verified,
          plan_id: parsed.plan_id,
          expected_revision: parsed.expected_revision,
        };
      },
      // 锁外只取账户键并通过能力门；锁内仍会重新读取计划并重跑全部检查。
      prepare: async (command) => {
        const initial = this.deps.store.read((tx) =>
          tx.findMessageSendPlan(makePlanId(command.plan_id)),
        );
        if (initial === undefined) {
          throw new AppError("precondition_failed", "消息计划不存在");
        }
        this.assertWriteCapability(initial);
        return initial.account_id;
      },
      execute: (command, trackWrite) => this.dispatchLocked(command, trackWrite),
    };
    this.reconcileHandler = {
      action_kind: "message.send",
      capability: "message.send",
      canonicalization_version: MESSAGE_SEND_CANONICALIZATION_VERSION,
      parse: (actor, input) => {
        requireActionActor(actor);
        return parseInput(planRefSchema, input);
      },
      prepare: async (command) => {
        const initial = this.deps.store.read((tx) =>
          tx.findMessageSendPlan(makePlanId(command.plan_id)),
        );
        if (initial === undefined) {
          throw new AppError("precondition_failed", "消息计划不存在");
        }
        return initial.account_id;
      },
      query: (command) => this.reconcileLocked(command),
    };
  }

  /** 生成消息计划；正文只写入 private 对象，不联系连接器。 */
  prepare(actor: unknown, input: unknown): MessageSendPlan {
    requireActor(actor);
    const parsed = parseInput(prepareSchema, input);
    assertMessageIdentifier(parsed.conversation_id, "conversation_id");
    assertMessageIdentifier(parsed.conversation_version, "conversation_version");
    return this.preparePlan(parsed);
  }

  prepareReply(actor: unknown, input: unknown): MessageSendPlan {
    requireActor(actor);
    return this.preparePlan(parseInput(prepareReplySchema, input));
  }

  /**
   * 为宿主已重新核验过的远端消息创建回复计划。
   *
   * 目标会话、版本和原消息都来自可信读取服务；本方法仍复用同一账户、
   * 载荷、期限与后续批准/派发校验。
   */
  prepareVerifiedReply(actor: unknown, input: unknown): MessageSendPlan {
    requireActionActor(actor);
    const parsed = parseInput(prepareVerifiedReplySchema, input);
    assertMessageIdentifier(parsed.conversation_id, "conversation_id");
    assertMessageIdentifier(parsed.conversation_version, "conversation_version");
    assertMessageIdentifier(
      parsed.in_reply_to_message_id,
      "in_reply_to_message_id",
    );
    return this.preparePlan(parsed, {
      conversation_id: parsed.conversation_id,
      conversation_version: parsed.conversation_version,
      in_reply_to_message_id: parsed.in_reply_to_message_id,
    });
  }

  /** 为宿主已核验的群聊创建普通文本计划；工具不能声明账户或可见范围。 */
  prepareVerifiedMessage(actor: unknown, input: unknown): MessageSendPlan {
    requireActionActor(actor);
    const parsed = parseInput(prepareVerifiedMessageSchema, input);
    assertMessageIdentifier(parsed.conversation_id, "conversation_id");
    assertMessageIdentifier(parsed.conversation_version, "conversation_version");
    const platform = messagePlatformForConnector(this.connector.connector_id);
    if (platform === undefined) {
      throw new AppError("precondition_failed", "消息连接器未登记平台");
    }
    const target: VerifiedMessageSendTarget = parsed;
    return this.preparePlan({
      account_id: target.account_id,
      platform,
      conversation_id: target.conversation_id,
      conversation_version: target.conversation_version,
      visibility: "private",
      body: target.body,
      expires_in_ms: target.expires_in_ms,
    });
  }

  private preparePlan(
    parsed: z.infer<typeof prepareSchema> | z.infer<typeof prepareReplySchema>,
    verifiedReply?: VerifiedMessageReplyTarget | undefined,
  ): MessageSendPlan {
    assertContentSize(parsed.body, this.deps.limits);
    return runCommand(this.deps, "prepareMessageSendPlan", () => {
      const now = this.deps.clock.now();
      const expiresAt = new Date(
        Date.parse(now) + parsed.expires_in_ms,
      ).toISOString();
      return this.deps.store.transaction((tx) => {
        const account = tx.findAccount(parsed.account_id);
        if (account === undefined) {
          throw new AppError("precondition_failed", "账户连接不存在");
        }
        if (
          account.service !== "message" ||
          account.connector_id !== this.connector.connector_id
        ) {
          throw new AppError("precondition_failed", "账户连接器不匹配");
        }
        const usable = assertAccountUsable(
          account,
          account.subject_ref,
          account.consent_version,
        );
        const planId = makePlanId(this.deps.ids.next("plan"));
        const replyId = "in_reply_to_message_id" in parsed ? parsed.in_reply_to_message_id : undefined;
        const target = verifiedReply === undefined
          ? "conversation_id" in parsed
            ? {
                conversation_kind: "conversation" as const,
                conversation_id: parsed.conversation_id,
                conversation_version: parsed.conversation_version,
              }
            : resolveMessageReplyTarget(tx, usable.account_id, parsed.in_reply_to_message_id)
          : {
              conversation_kind: "conversation" as const,
              conversation_id: verifiedReply.conversation_id,
              conversation_version: verifiedReply.conversation_version,
            };
        const payload: MessagePayload = replyId === undefined
          ? { kind: "message.send", body: parsed.body }
          : { kind: "message.reply", body: parsed.body, in_reply_to_message_id: replyId };
        const connectorPlatform = messagePlatformForConnector(
          this.connector.connector_id,
        );
        if (connectorPlatform === undefined) {
          throw new AppError("precondition_failed", "消息连接器未登记平台");
        }
        if ("platform" in parsed && parsed.platform !== connectorPlatform) {
          throw new AppError("precondition_failed", "消息平台与连接器不匹配");
        }
        const platform = "platform" in parsed ? parsed.platform : connectorPlatform;
        const visibility = "visibility" in parsed ? parsed.visibility : "private";
        const canonicalText = canonicalMessageSendText({
          account_id: usable.account_id,
          account_subject_ref: usable.subject_ref,
          platform,
          target,
          visibility,
          payload,
        });
        const plan: MessageSendPlan = {
          plan_id: planId,
          revision: 1,
          safe_ref: makeActionRefId(this.deps.ids.next("action_ref")),
          operation_id: planId,
          account_id: usable.account_id,
          account_subject_ref: usable.subject_ref,
          platform,
          target,
          visibility,
          payload_ref: insertPrivateObject(
            this.deps,
            tx,
            "message_payload",
            canonicalText,
            now,
          ),
          payload_digest: actionDigest(canonicalText),
          canonicalization_version: payload.kind === "message.reply"
            ? MESSAGE_REPLY_CANONICALIZATION_VERSION
            : MESSAGE_SEND_CANONICALIZATION_VERSION,
          consent_version: usable.consent_version,
          state: "prepared",
          expires_at: expiresAt,
          created_at: now,
          updated_at: now,
        };
        tx.insertMessageSendPlan(plan);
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
          action_type: payload.kind,
          state: plan.state,
          revision: plan.revision,
        });
        return plan;
      });
    });
  }

  private assertWriteCapability(plan: MessageSendPlan): void {
    const action = messageActionType(plan.canonicalization_version);
    this.registry.assertCapability(this.connector.connector_id, action);
    if (action === "message.reply" && this.connector.reply === undefined) {
      throw new AppError("connector_unavailable", "连接器未装配回复");
    }
  }

  /** 本机批准：固定计划 revision、载荷摘要、账户主体与同意版本。 */
  approve(actor: unknown, input: unknown): MessageSendPlan {
    const verifiedActor = requireActor(actor);
    const parsed = parseInput(approveSchema, input);
    return runCommand(this.deps, "approveMessageSendPlan", () => {
      const now = this.deps.clock.now();
      const result = this.deps.store.transaction((tx) =>
        this.approveInTransaction(tx, {
          planId: makePlanId(parsed.plan_id),
          expectedRevision: parsed.expected_revision,
          approver: {
            actor_id: verifiedActor.actor_id,
            surface: verifiedActor.surface,
            verified: true,
          },
          now,
        }),
      );
      if (result === "expired") {
        throw new AppError("action_expired");
      }
      return result;
    });
  }

  /**
   * 在调用方事务内签发批准，本机与已配对设备共用。
   *
   * 只执行计划状态、载荷摘要、账户与期限检查；不消费挑战、不调用连接器。
   * `nonceRef` 存在时直接绑定设备挑战签发的 nonce，否则签发本机 nonce。
   */
  approveInTransaction(
    tx: DomainTransaction,
    binding: MessageApproveBinding,
  ): MessageSendPlan | "expired" {
    const now = binding.now;
    const plan = tx.findMessageSendPlan(binding.planId);
    if (plan === undefined) {
      throw new AppError("precondition_failed", "消息计划不存在");
    }
    expectRevision(plan.revision, binding.expectedRevision);
    // 意图提交后只能按执行事实收尾，期限不能把在途计划改为未执行终态。
    if (tx.findMessageSendDispatchByPlan(plan.plan_id) !== undefined) {
      throw new AppError("action_already_dispatched");
    }
    if (Date.parse(now) >= Date.parse(plan.expires_at)) {
      const expired: MessageSendPlan = {
        ...plan,
        state: "expired",
        revision: advanceRevision(plan.revision),
        updated_at: now,
      };
      assertMessagePlanTransition(plan.state, "expired");
      tx.updateMessageSendPlan(expired, plan.revision);
      return "expired";
    }
    const isReply = messageActionType(plan.canonicalization_version) === "message.reply";
    if (isReply) {
      const { parsed: { payload } } = verifyMessagePayloadTx(tx, plan);
      if (payload.kind === "message.reply") assertMessageReplyCurrent(tx, plan, payload.in_reply_to_message_id);
    }
    if (
      plan.state === "approved" &&
      plan.approval !== undefined &&
      hasRaisedEmbeddedApproval(plan.approval) &&
      isEmbeddedApprovalPolicyCurrent(
        plan.approval,
        EMBEDDED_APPROVAL_POLICY_VERSION,
      ) &&
      isEmbeddedApprovalNonceAvailable(tx, plan.approval) &&
      // AUDIT-48：幂等短路只在旧批准仍有效时成立；批准期限已过或未声明
      // 期限时必须沿既有签发路径重新批准，而不是把过期批准原样返回。
      plan.approval.expires_at !== undefined &&
      Date.parse(plan.approval.expires_at) > Date.parse(now)
    ) {
      return plan;
    }
    if (plan.state !== "prepared" && plan.state !== "approved") {
      throw new AppError("precondition_failed", "消息计划状态不允许批准");
    }
    // 批准前重读 private 载荷并重算摘要；对象缺失或漂移都拒绝。
    if (!isReply) verifyMessagePayloadTx(tx, plan);
    const account = tx.findAccount(plan.account_id);
    assertAccountUsable(
      account,
      plan.account_subject_ref,
      plan.consent_version,
    );
    const approval: MessageSendApproval = {
      approved_by: "local_user",
      approved_at: now,
      approver: binding.approver,
      account_subject_ref: plan.account_subject_ref,
      consent_version: plan.consent_version,
      policy_version: EMBEDDED_APPROVAL_POLICY_VERSION,
      nonce_ref:
        binding.nonceRef ?? issueEmbeddedApprovalNonce(this.deps, tx, now),
      plan_revision: plan.revision,
      payload_digest: plan.payload_digest,
      expires_at: new Date(
        Math.min(
          Date.parse(plan.expires_at),
          Date.parse(now) + this.approvalTtlMs,
        ),
      ).toISOString(),
    };
    const approved: MessageSendPlan = {
      ...plan,
      revision: advanceRevision(plan.revision),
      state: "approved",
      approval,
      updated_at: now,
    };
    if (plan.state === "prepared") {
      assertMessagePlanTransition(plan.state, "approved");
    }
    tx.updateMessageSendPlan(approved, plan.revision);
    appendActivity(
      this.deps,
      tx,
      now,
      "action.approved",
      "action_plan",
      approved.plan_id,
      approved.revision,
      1,
    );
    this.deps.logger.info("action.approved", {
      entity_kind: "action_plan",
      plan_id: approved.plan_id,
      action_type: messageActionType(approved.canonicalization_version),
      state: approved.state,
      revision: approved.revision,
    });
    return approved;
  }

  /** 单次派发；能力门先于任何写入或网络调用。 */
  async dispatch(
    actor: unknown,
    input: unknown,
  ): Promise<MessageSendDispatchOutcome> {
    const command = this.dispatchHandler.parse(actor, input);
    return runCommandAsync(this.deps, "dispatchMessageSend", () =>
      this.host.dispatch(this.dispatchHandler, command),
    );
  }

  /** 账户锁内执行：重读计划、重跑检查、写入意图后仅调用一次连接器。 */
  private async dispatchLocked(
    command: MessageDispatchCommand,
    trackWrite: TrackConnectorWrite,
  ): Promise<MessageSendDispatchOutcome> {
    const planId = makePlanId(command.plan_id);
    const initial = this.deps.store.transaction((tx) =>
      this.validateDispatchInTransaction(
        tx,
        planId,
        command.expected_revision,
        command.actor,
      ),
    );
    if (initial.kind === "expired") {
      throw new AppError("action_expired");
    }
    // NEXT-08 切片 3：认证门在只读校验之后、意图事务之前运行；失败时
    // 不消费批准、不写派发记录、不调用连接器。事务内仍会重读计划与批准。
    this.authGate?.assertWriteAuthorized(initial.plan.account_id);
    const recorded = this.deps.store.transaction(
      (
        tx,
      ):
        | {
            readonly kind: "ok";
            readonly plan: MessageSendPlan;
            readonly dispatch: MessageSendDispatch;
            readonly payload: MessagePayload;
          }
        | { readonly kind: "expired" } => {
        const current = this.validateDispatchInTransaction(
          tx,
          planId,
          command.expected_revision,
          command.actor,
        );
        if (current.kind === "expired") {
          return { kind: "expired" };
        }
        const plan = current.plan;
        const approval = current.approval;
        const now = this.deps.clock.now();
        const dispatch: MessageSendDispatch = {
          dispatch_id: makeIntentId(this.deps.ids.next("intent")),
          revision: 1,
          plan_id: plan.plan_id,
          plan_revision: plan.revision,
          operation_id: plan.operation_id,
          account_id: plan.account_id,
          payload_digest: plan.payload_digest,
          target: plan.target,
          payload_ref: plan.payload_ref,
          state: "dispatching",
          execution_code: "pending",
          verification: "pending",
          created_at: now,
          updated_at: now,
        };
        // 批准与派发意图同事务消费；消费不改变计划 revision，
        // 因此既有 approval.plan_revision + 1 === plan.revision 绑定仍然成立。
        const consumedPlan: MessageSendPlan = {
          ...plan,
          approval: consumeApprovalOnce(approval, now),
        };
        tx.updateMessageSendPlan(consumedPlan, plan.revision);
        tx.insertMessageSendDispatch(dispatch);
        appendActivity(
          this.deps,
          tx,
          now,
          "action.dispatch_intent",
          "action_plan",
          plan.plan_id,
          plan.revision,
          1,
        );
        this.deps.logger.info("action.dispatch_intent", {
          entity_kind: "action_plan",
          plan_id: plan.plan_id,
          action_type: current.payload.kind,
          intent_id: dispatch.dispatch_id,
          revision: plan.revision,
        });
        return {
          kind: "ok",
          plan: consumedPlan,
          dispatch,
          payload: current.payload,
        };
      },
    );
    if (recorded.kind === "expired") {
      throw new AppError("action_expired");
    }

    assertMessageIntentRecordedBeforeCall(recorded.plan, recorded.dispatch);
    const send = await this.callConnector(recorded.plan, recorded.payload, trackWrite);
    const verification =
      send.kind === "accepted"
        ? await this.verifyRemote(recorded.plan, recorded.payload, send.remoteMessageId)
        : undefined;
    return this.finalize(
      recorded.plan,
      recorded.dispatch,
      send,
      verification,
    );
  }

  /**
   * 派发前的只读/到期校验；仅在计划过期时写一次 `expired`。
   *
   * 同样的检查在意图事务内再次执行，确保复核与写入之间没有新的漂移。
   */
  private validateDispatchInTransaction(
    tx: DomainTransaction,
    planId: PlanId,
    expectedRevision: number,
    actor: ActionActor,
  ):
    | {
        readonly kind: "ok";
        readonly plan: MessageSendPlan;
        readonly approval: MessageSendApproval;
        readonly payload: MessagePayload;
      }
    | { readonly kind: "expired" } {
    const plan = tx.findMessageSendPlan(planId);
    if (plan === undefined) {
      throw new AppError("precondition_failed", "消息计划不存在");
    }
    this.assertWriteCapability(plan);
    expectRevision(plan.revision, expectedRevision);
    const approval = assertMessageApprovalBinding(plan, actor);
    if (actor.surface === "paired_device") {
      requireActivePairedDevice(tx.findDevice(actor.device_id));
    }
    const now = this.deps.clock.now();
    if (Date.parse(now) >= Date.parse(plan.expires_at)) {
      const expired: MessageSendPlan = {
        ...plan,
        state: "expired",
        revision: advanceRevision(plan.revision),
        updated_at: now,
      };
      assertMessagePlanTransition(plan.state, "expired");
      tx.updateMessageSendPlan(expired, plan.revision);
      return { kind: "expired" };
    }
    assertMessageApprovalUnexpired(approval, now);
    assertIssuedEmbeddedApprovalNonce(tx, approval);
    const account = tx.findAccount(plan.account_id);
    const usable = assertAccountUsable(
      account,
      plan.account_subject_ref,
      plan.consent_version,
    );
    if (
      usable.service !== "message" ||
      usable.connector_id !== this.connector.connector_id
    ) {
      throw new AppError("precondition_failed", "账户连接器不匹配");
    }
    const { parsed: { payload } } = verifyMessagePayloadTx(tx, plan);
    if (payload.kind === "message.reply") assertMessageReplyCurrent(tx, plan, payload.in_reply_to_message_id);
    return {
      kind: "ok",
      plan,
      approval,
      payload,
    };
  }

  /** 独立只读核对：本机或已配对设备只查询远端消息，不重复发送。 */
  async reconcile(
    actor: unknown,
    input: unknown,
  ): Promise<MessageSendDispatch> {
    const command = this.reconcileHandler.parse(actor, input);
    return runCommandAsync(this.deps, "reconcileMessageSend", () =>
      this.host.query(this.reconcileHandler, command),
    );
  }

  /** 账户锁内只读核对：不派发、不重发。 */
  private async reconcileLocked(
    command: MessageReconcileCommand,
  ): Promise<MessageSendDispatch> {
    const planId = makePlanId(command.plan_id);
    let state = this.deps.store.read((tx) => ({
      plan: tx.findMessageSendPlan(planId),
      dispatch: tx.findMessageSendDispatchByPlan(planId),
    }));
    if (state.plan === undefined || state.dispatch === undefined) {
      throw new AppError("precondition_failed", "没有可核对的消息派发");
    }
    if (state.dispatch.state === "dispatching") {
      // 调用前后崩溃：先保守落为 unknown，再只读查询远端消息。
      this.markDispatchUnknown(planId);
      state = this.deps.store.read((tx) => ({
        plan: tx.findMessageSendPlan(planId),
        dispatch: tx.findMessageSendDispatchByPlan(planId),
      }));
    }
    if (state.plan === undefined || state.dispatch === undefined) {
      throw new AppError("precondition_failed", "没有可核对的消息派发");
    }
    const plan = state.plan;
    const dispatch = state.dispatch;
    if (dispatch.state === "failed") {
      return dispatch;
    }
    if (dispatch.verification === "mismatch") {
      // 已观测到的目标不一致不会被“再次查询”自动修正。
      return dispatch;
    }
    if (dispatch.state === "succeeded" && dispatch.verification === "verified") {
      return dispatch;
    }
    const manifest = this.registry.require(this.connector.connector_id);
    if (!manifest.receipt_query) {
      return dispatch;
    }
    const payload = this.deps.store.read(
      (tx) => verifyMessagePayloadTx(tx, plan).parsed.payload,
    );
    const verification = await this.verifyRemote(plan, payload, dispatch.remote_message_id);
    return this.applyReconcile(plan, dispatch, verification);
  }

  /** 最终预览：只读返回正文与会话快照；不批准、不消费、不调用连接器。 */
  preview(actor: unknown, input: unknown): MessageSendPreview {
    requireActor(actor);
    const parsed = parseInput(planRefSchema, input);
    return runCommand(this.deps, "previewMessageSendPlan", () => {
      const planId = makePlanId(parsed.plan_id);
      return this.deps.store.read((tx) => {
        const plan = tx.findMessageSendPlan(planId);
        if (plan === undefined) {
          throw new AppError("precondition_failed", "消息计划不存在");
        }
        const verified = verifyMessagePayloadTx(tx, plan);
        const dispatch = tx.findMessageSendDispatchByPlan(planId);
        return {
          plan_id: plan.plan_id,
          revision: plan.revision,
          action_type: verified.parsed.payload.kind,
          ...(verified.parsed.payload.kind === "message.reply"
            ? { in_reply_to_message_id: verified.parsed.payload.in_reply_to_message_id }
            : {}),
          platform: plan.platform,
          target: plan.target,
          visibility: plan.visibility,
          body: verified.parsed.payload.body,
          payload_digest: plan.payload_digest,
          state: plan.state,
          ...(plan.approval === undefined ? {} : { approval: plan.approval }),
          dispatch_started: dispatch !== undefined,
          expires_at: plan.expires_at,
          updated_at: plan.updated_at,
        } as const;
      });
    });
  }

  getPlan(actor: unknown, input: unknown): MessageSendPlan {
    requireActor(actor);
    const parsed = parseInput(planRefSchema, input);
    return runCommand(this.deps, "getMessageSendPlan", () => {
      const plan = this.deps.store.read((tx) =>
        tx.findMessageSendPlan(makePlanId(parsed.plan_id)),
      );
      if (plan === undefined) {
        throw new AppError("precondition_failed", "消息计划不存在");
      }
      return plan;
    });
  }

  list(actor: unknown): readonly MessageSendPlan[] {
    requireActor(actor);
    return runCommand(this.deps, "listMessageSendPlans", () =>
      this.deps.store.read((tx) => tx.listMessageSendPlans()),
    );
  }

  getStatus(actor: unknown, input: unknown): MessageSendSafeStatus {
    requireActor(actor);
    const parsed = parseInput(planRefSchema, input);
    return runCommand(this.deps, "getMessageSendStatus", () => {
      const planId = makePlanId(parsed.plan_id);
      return this.deps.store.read((tx) => {
        const plan = tx.findMessageSendPlan(planId);
        if (plan === undefined) {
          throw new AppError("precondition_failed", "消息计划不存在");
        }
        const dispatch = tx.findMessageSendDispatchByPlan(planId);
        const verification = dispatch?.verification ?? "pending";
        const notification = notificationStateOf(
          tx.findLatestDeliveryBySource("action", plan.plan_id),
        );
        return {
          plan_id: plan.plan_id,
          revision: plan.revision,
          action_type: messageActionType(plan.canonicalization_version),
          state: plan.state,
          verification,
          notification,
          ...(dispatch === undefined
            ? {}
            : { dispatch_id: dispatch.dispatch_id }),
          needs_attention:
            dispatch?.state === "dispatching" ||
            messageNeedsAttention(plan.state, verification),
          updated_at: plan.updated_at,
        } as const;
      });
    });
  }

  private async callConnector(
    plan: MessageSendPlan,
    payload: MessagePayload,
    trackWrite: TrackConnectorWrite,
  ): Promise<SendOutcome> {
    let raw: unknown;
    try {
      const request = {
        operation_id: plan.operation_id,
        account_id: plan.account_id,
        target: plan.target,
      };
      const pending = trackWrite(payload.kind === "message.reply"
        ? this.connector.reply!({ ...request, payload })
        : this.connector.send({ ...request, payload }));
      raw = await withTimeout(pending, this.connectorTimeoutMs);
    } catch (error) {
      const code: ErrorCode = isAppError(error)
        ? error.code
        : "connector_unavailable";
      this.deps.logger.warn("action.unknown", {
        action_type: payload.kind,
        code,
      });
      return { kind: "unknown", code };
    }
    if (!isMessageSendResult(raw)) {
      return { kind: "unknown", code: "connector_response_invalid" };
    }
    if (raw.kind === "accepted") {
      return {
        kind: "accepted",
        code: "precondition_failed",
        remoteMessageId: raw.message_id,
      };
    }
    return { kind: "rejected", code: raw.code };
  }

  private async verifyRemote(
    plan: MessageSendPlan,
    payload: MessagePayload,
    expectedMessageId?: string,
  ): Promise<VerificationOutcome> {
    const manifest = this.registry.require(this.connector.connector_id);
    if (!manifest.receipt_query) {
      return { verification: "unverified", code: "verification_unavailable" };
    }
    let raw: unknown;
    try {
      raw = await withTimeout(
        this.connector.query({
          operation_id: plan.operation_id,
          account_id: plan.account_id,
          target: plan.target,
          ...(expectedMessageId === undefined
            ? {}
            : { expected_message_id: expectedMessageId }),
          ...(payload.kind === "message.reply"
            ? { expected_in_reply_to_message_id: payload.in_reply_to_message_id }
            : {}),
        }),
        this.connectorTimeoutMs,
      );
    } catch (error) {
      return {
        verification: "unverified",
        code: isAppError(error) ? error.code : "verification_unavailable",
      };
    }
    if (!isMessageQueryResult(raw)) {
      return { verification: "unverified", code: "connector_response_invalid" };
    }
    if (raw.kind === "found") {
      const sameConversation =
        raw.conversation_id === plan.target.conversation_id &&
        raw.conversation_version === plan.target.conversation_version;
      const sameBody = raw.body_digest === messageBodyDigest(payload.body);
      const sameReplyTarget = payload.kind !== "message.reply" ||
        raw.in_reply_to_message_id === payload.in_reply_to_message_id;
      // 已知回执必须绑定消息身份；仅在回执丢失时按 operation 查询恢复。
      const sameMessage = expectedMessageId === undefined || raw.message_id === expectedMessageId;
      if (sameMessage && sameConversation && sameBody && sameReplyTarget) {
        return {
          verification: "verified",
          code: "ok",
          remoteMessageId: raw.message_id,
        };
      }
      return {
        verification: "mismatch",
        code: "verification_mismatch",
      };
    }
    if (raw.kind === "failed") {
      return { verification: "unverified", code: raw.code };
    }
    return { verification: "unverified", code: "verification_unavailable" };
  }

  private finalize(
    plan: MessageSendPlan,
    dispatch: MessageSendDispatch,
    send: SendOutcome,
    verification: VerificationOutcome | undefined,
  ): MessageSendDispatchOutcome {
    const now = this.deps.clock.now();
    try {
      return this.deps.store.transaction((tx) => {
        const currentPlan = tx.findMessageSendPlan(plan.plan_id);
        const currentDispatch = tx.findMessageSendDispatch(dispatch.dispatch_id);
        if (currentPlan === undefined || currentDispatch === undefined) {
          throw new AppError("precondition_failed", "消息派发记录不存在");
        }
        expectRevision(currentPlan.revision, plan.revision);
        expectRevision(currentDispatch.revision, dispatch.revision);

        const classification = classifyMessageDispatchResult(send, verification);
        const nextState = classification.nextState;
        const executionCode = classification.executionCode;
        const verificationState = classification.verification;
        const remoteMessageId = classification.remoteMessageId;

        assertMessagePlanTransition(plan.state, nextState);
        const nextDispatch: MessageSendDispatch = {
          ...currentDispatch,
          revision: advanceRevision(currentDispatch.revision),
          state:
            nextState === "succeeded"
              ? "succeeded"
              : nextState === "failed"
                ? "failed"
                : "unknown",
          execution_code: executionCode,
          verification: verificationState,
          ...(remoteMessageId === undefined
            ? {}
            : { remote_message_id: remoteMessageId }),
          updated_at: now,
        };
        tx.updateMessageSendDispatch(nextDispatch, currentDispatch.revision);
        const nextPlan: MessageSendPlan = {
          ...currentPlan,
          state: nextState,
          revision: advanceRevision(currentPlan.revision),
          updated_at: now,
        };
        tx.updateMessageSendPlan(nextPlan, currentPlan.revision);
        this.notifications.queueMessage(tx, nextPlan, nextDispatch, now);
        appendActivity(
          this.deps,
          tx,
          now,
          nextState === "succeeded"
            ? "action.succeeded"
            : nextState === "failed"
              ? "action.failed"
              : "action.unknown",
          "action_plan",
          nextPlan.plan_id,
          nextPlan.revision,
          1,
        );
        this.deps.logger.info(
          nextState === "succeeded"
            ? "action.succeeded"
            : nextState === "failed"
              ? "action.failed"
              : "action.unknown",
          {
            entity_kind: "action_plan",
            plan_id: nextPlan.plan_id,
            action_type: messageActionType(nextPlan.canonicalization_version),
            state: nextState,
            verification: verificationState,
            revision: nextPlan.revision,
          },
        );
        return {
          plan: nextPlan,
          dispatch: nextDispatch,
          connector_called: true,
        };
      });
    } catch (error) {
      if (isAppError(error) && error.code === "action_already_dispatched") {
        throw error;
      }
      this.deps.logger.error("action.unknown", {
        action_type: messageActionType(plan.canonicalization_version),
        plan_id: plan.plan_id,
        code: "interrupted_needs_review",
      });
      throw new AppError("action_result_unknown");
    }
  }

  private markDispatchUnknown(planId: PlanId): void {
    const now = this.deps.clock.now();
    this.deps.store.transaction((tx) => {
      const plan = tx.findMessageSendPlan(planId);
      const dispatch = tx.findMessageSendDispatchByPlan(planId);
      if (
        plan === undefined ||
        dispatch === undefined ||
        dispatch.state !== "dispatching"
      ) {
        return;
      }
      const nextDispatch: MessageSendDispatch = {
        ...dispatch,
        revision: advanceRevision(dispatch.revision),
        state: "unknown",
        verification: "inconclusive",
        execution_code: "interrupted_needs_review",
        updated_at: now,
      };
      tx.updateMessageSendDispatch(nextDispatch, dispatch.revision);
      let nextPlan = plan;
      if (plan.state === "approved") {
        nextPlan = {
          ...plan,
          state: "unknown",
          revision: advanceRevision(plan.revision),
          updated_at: now,
        };
        assertMessagePlanTransition(plan.state, "unknown");
        tx.updateMessageSendPlan(nextPlan, plan.revision);
      }
      this.notifications.queueMessage(tx, nextPlan, nextDispatch, now);
      appendActivity(
        this.deps,
        tx,
        now,
        "action.unknown",
        "action_plan",
        plan.plan_id,
        nextPlan.revision,
        1,
      );
      this.deps.logger.warn("action.unknown", {
        entity_kind: "action_plan",
        plan_id: plan.plan_id,
        action_type: messageActionType(plan.canonicalization_version),
        code: "interrupted_needs_review",
      });
    });
  }

  private applyReconcile(
    plan: MessageSendPlan,
    dispatch: MessageSendDispatch,
    verification: VerificationOutcome,
  ): MessageSendDispatch {
    const now = this.deps.clock.now();
    return this.deps.store.transaction((tx) => {
      const currentPlan = tx.findMessageSendPlan(plan.plan_id);
      const currentDispatch = tx.findMessageSendDispatch(dispatch.dispatch_id);
      if (currentPlan === undefined || currentDispatch === undefined) {
        throw new AppError("precondition_failed", "消息派发记录不存在");
      }
      expectRevision(currentPlan.revision, plan.revision);
      expectRevision(currentDispatch.revision, dispatch.revision);
      const nextPlanState: MessageSendPlan["state"] =
        verification.verification === "verified" &&
        currentPlan.state === "unknown"
          ? "succeeded"
          : currentPlan.state;
      if (nextPlanState !== currentPlan.state) {
        assertMessagePlanTransition(currentPlan.state, nextPlanState);
      }
      // 计划已确认成功时派发记录也必须离开 unknown，避免两个台账结论相反。
      const nextDispatchState: MessageSendDispatch["state"] =
        verification.verification === "verified" &&
        nextPlanState === "succeeded"
          ? "succeeded"
          : currentDispatch.state;
      const nextDispatch: MessageSendDispatch = {
        ...currentDispatch,
        revision: advanceRevision(currentDispatch.revision),
        state: nextDispatchState,
        verification: verification.verification,
        execution_code: verification.code,
        ...(verification.remoteMessageId === undefined
          ? {}
          : { remote_message_id: verification.remoteMessageId }),
        updated_at: now,
      };
      tx.updateMessageSendDispatch(nextDispatch, currentDispatch.revision);
      const nextPlan: MessageSendPlan = {
        ...currentPlan,
        state: nextPlanState,
        revision: advanceRevision(currentPlan.revision),
        updated_at: now,
      };
      tx.updateMessageSendPlan(nextPlan, currentPlan.revision);
      this.notifications.queueMessage(tx, nextPlan, nextDispatch, now);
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
        action_type: messageActionType(nextPlan.canonicalization_version),
        state: nextPlanState,
        verification: verification.verification,
        revision: nextPlan.revision,
      });
      return nextDispatch;
    });
  }
}
