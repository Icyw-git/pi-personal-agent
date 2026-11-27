/**
 * R9 L0 互动反应用例：prepare → approve → dispatch → reconcile。
 *
 * 只使用合成社交连接器；`react` 设置明确目标状态，不发送 toggle。
 * unreact 是另一条 `desired_state=absent` 的新计划。
 *
 * 顺序约束：
 * 1. 计划绑定公开范围、目标对象 id/版本与目标状态；
 * 2. 批准绑定计划 revision 与载荷摘要；
 * 3. 派发前先持久化 dispatching 记录，提交成功后才调用连接器一次；
 * 4. 超时、抛错或响应异常一律 unknown，只允许独立查询核对，不自动重发。
 */

import { z } from "zod";
import {
  EMBEDDED_APPROVAL_POLICY_VERSION,
  type ApprovalApprover,
} from "../contracts/action.js";
import type { ObjectRef } from "../contracts/common.js";
import { AppError, ERROR_CODES, isAppError, type ErrorCode } from "../contracts/errors.js";
import {
  SOCIAL_PLATFORMS,
  SOCIAL_REACTIONS,
  SOCIAL_REACTION_STATES,
  SOCIAL_REACT_CANONICALIZATION_VERSION,
  SOCIAL_VISIBILITIES,
  type SocialReactApproval,
  type SocialReactDispatch,
  type SocialReactPlan,
  type SocialReactSafeStatus,
} from "../contracts/social.js";
import {
  isEntityId,
  makeActionRefId,
  makeIntentId,
  makePlanId,
  type PlanId,
} from "../contracts/ids.js";
import { parseInput } from "../contracts/schemas.js";
import { assertAccountUsable } from "../domain/action.js";
import { advanceRevision, expectRevision } from "../domain/invariants.js";
import {
  assertSocialPlanTransition,
  reactionStateSatisfied,
  socialNeedsAttention,
  socialReactDigest,
} from "../domain/social.js";
import {
  assertSocialApprovalBinding,
  assertSocialApprovalUnexpired,
} from "../domain/socialApproval.js";
import { consumeApprovalOnce } from "../domain/approvalConsumption.js";
import {
  hasRaisedEmbeddedApproval,
  isEmbeddedApprovalPolicyCurrent,
} from "../domain/embeddedApprovalBinding.js";
import { assertSocialIntentRecordedBeforeCall } from "../domain/socialDispatchIntent.js";
import {
  classifySocialDispatchResult,
  type SocialDispatchSendOutcome,
  type SocialDispatchVerificationOutcome,
} from "../domain/socialDispatchOutcome.js";
import type { ActionHandler, TrackConnectorWrite } from "../contracts/actionHandler.js";
import type {
  SocialQueryResult,
  SocialReactConnector,
  SocialReactResult,
} from "../ports/socialReactConnector.js";
import { ActionDispatchHost } from "./actionDispatchHost.js";
import {
  assertIssuedEmbeddedApprovalNonce,
  isEmbeddedApprovalNonceAvailable,
  issueEmbeddedApprovalNonce,
} from "./approvalNonce.js";
import type { ConnectorRegistry } from "./connectorRegistry.js";
import type { KeyedLock } from "./keyedLock.js";
import {
  notificationStateOf,
  type NotificationService,
} from "./notificationService.js";
import {
  appendActivity,
  requireActionActor,
  requireActor,
  runCommand,
  runCommandAsync,
  withTimeout,
  type ActionActor,
  type ApplicationDeps,
} from "./support.js";
import type { DomainTransaction } from "../ports/domainStore.js";
import type { DispatchReadiness } from "./dispatchReadiness.js";

const DEFAULT_CONNECTOR_TIMEOUT_MS = 5_000;
/** E1-d-27：本机批准最长有效期；实际期限取计划期限与它的较小值。 */
const DEFAULT_APPROVAL_TTL_MS = 15 * 60 * 1000;

const planIdSchema = z
  .string()
  .min(1)
  .max(128)
  .refine((value) => isEntityId(value, "plan"), "invalid_plan_id");

const objectValueSchema = z
  .string()
  .min(1)
  .max(256)
  .refine(
    (value) => !/[\u0000-\u001f\u007f]|\s/u.test(value),
    "invalid_object_value",
  );

const prepareSchema = z.strictObject({
  account_id: z.string().min(1).max(256),
  platform: z.enum(SOCIAL_PLATFORMS),
  object_kind: z.literal("post"),
  object_id: objectValueSchema,
  object_version: objectValueSchema,
  visibility: z.enum(SOCIAL_VISIBILITIES),
  reaction: z.enum(SOCIAL_REACTIONS),
  desired_state: z.enum(SOCIAL_REACTION_STATES),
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

export interface SocialReactServiceOptions {
  readonly deps: ApplicationDeps;
  readonly connector: SocialReactConnector;
  readonly registry: ConnectorRegistry;
  readonly notifications: NotificationService;
  /** host 持有的账户级锁；同账户跨 handler 共享同一实例。 */
  readonly lock: KeyedLock;
  readonly connectorTimeoutMs?: number | undefined;
  /** E1-d-27：批准有效期上限，默认 15 分钟；不延长计划期限。 */
  readonly approvalTtlMs?: number | undefined;
  /** NEXT-02：统一目标前置检查与最终预览复核；缺省不启用。 */
  readonly dispatchReadiness?: DispatchReadiness | undefined;
}

export interface SocialReactDispatchOutcome {
  readonly plan: SocialReactPlan;
  readonly dispatch: SocialReactDispatch;
  readonly connector_called: boolean;
}

/**
 * NEXT-03：在既有事务内签发 social 批准。
 *
 * 调用方必须已校验设备/本机 actor；这里只执行计划状态、摘要、账户与
 * 期限检查。`nonceRef` 由设备挑战绑定，缺省时才签发新的本机 nonce。
 */
export interface SocialApproveBinding {
  readonly planId: PlanId;
  readonly expectedRevision: number;
  readonly approver: ApprovalApprover;
  readonly now: string;
  readonly nonceRef?: ObjectRef | undefined;
}

/** 设备批准接缝：不暴露连接器、注册表或锁。 */
export interface SocialDeviceApprovalPort {
  approveInTransaction(
    tx: DomainTransaction,
    binding: SocialApproveBinding,
  ): SocialReactPlan | "expired";
  dispatch(actor: unknown, input: unknown): Promise<SocialReactDispatchOutcome>;
}

/** 派发命令：解析与标识规范化已在锁外完成。 */
interface SocialDispatchCommand {
  readonly actor: ActionActor;
  readonly plan_id: string;
  readonly expected_revision: number;
}

/** 核对命令：只含计划引用，不携带任何派发参数。 */
interface SocialReconcileCommand {
  readonly actor: unknown;
  readonly plan_id: string;
}

type SendOutcome = SocialDispatchSendOutcome;
type VerificationOutcome = SocialDispatchVerificationOutcome;

function isErrorCode(value: unknown): value is ErrorCode {
  return (
    typeof value === "string" &&
    (ERROR_CODES as readonly string[]).includes(value)
  );
}

function isSocialReactResult(value: unknown): value is SocialReactResult {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const record = value as Record<string, unknown>;
  if (record.kind === "accepted") {
    return (
      typeof record.changed === "boolean" &&
      (record.state === "present" || record.state === "absent") &&
      typeof record.remote_object_version === "string" &&
      record.remote_object_version.length > 0
    );
  }
  if (record.kind === "rejected") {
    return isErrorCode(record.code);
  }
  return false;
}

function isSocialQueryResult(value: unknown): value is SocialQueryResult {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const record = value as Record<string, unknown>;
  if (record.kind === "found") {
    return (
      (record.state === "present" || record.state === "absent") &&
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

export class SocialReactService {
  private readonly deps: ApplicationDeps;
  private readonly connector: SocialReactConnector;
  private readonly registry: ConnectorRegistry;
  private readonly notifications: NotificationService;
  private readonly host: ActionDispatchHost;
  private readonly dispatchHandler: ActionHandler<
    SocialDispatchCommand,
    SocialReactDispatchOutcome
  >;
  private readonly reconcileHandler: ActionHandler<
    SocialReconcileCommand,
    SocialReactDispatch
  >;
  private readonly connectorTimeoutMs: number;
  private readonly approvalTtlMs: number;
  private readonly dispatchReadiness: DispatchReadiness | undefined;

  constructor(options: SocialReactServiceOptions) {
    this.deps = options.deps;
    this.connector = options.connector;
    this.registry = options.registry;
    this.notifications = options.notifications;
    this.connectorTimeoutMs =
      options.connectorTimeoutMs ?? DEFAULT_CONNECTOR_TIMEOUT_MS;
    this.approvalTtlMs = options.approvalTtlMs ?? DEFAULT_APPROVAL_TTL_MS;
    this.dispatchReadiness = options.dispatchReadiness;
    if (!Number.isInteger(this.approvalTtlMs) || this.approvalTtlMs < 1) {
      throw new Error("approvalTtlMs 必须是正整数");
    }
    this.host = new ActionDispatchHost(options.lock);
    this.dispatchHandler = {
      action_kind: "social.react",
      capability: "social.react",
      canonicalization_version: SOCIAL_REACT_CANONICALIZATION_VERSION,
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
          tx.findSocialReactPlan(makePlanId(command.plan_id)),
        );
        if (initial === undefined) {
          throw new AppError("precondition_failed", "互动计划不存在");
        }
        this.registry.assertCapability(
          this.connector.connector_id,
          "social.react",
        );
        return initial.account_id;
      },
      execute: (command, trackWrite) => this.dispatchLocked(command, trackWrite),
    };
    this.reconcileHandler = {
      action_kind: "social.react",
      capability: "social.react",
      canonicalization_version: SOCIAL_REACT_CANONICALIZATION_VERSION,
      parse: (actor, input) => {
        requireActionActor(actor);
        const parsed = parseInput(planRefSchema, input);
        return { actor, plan_id: parsed.plan_id };
      },
      prepare: async (command) => {
        const initial = this.deps.store.read((tx) =>
          tx.findSocialReactPlan(makePlanId(command.plan_id)),
        );
        if (initial === undefined) {
          throw new AppError("precondition_failed", "互动计划不存在");
        }
        return initial.account_id;
      },
      query: (command) => this.reconcileLocked(command),
    };
  }

  /** 生成互动计划；只读本地账户，不联系连接器。 */
  prepare(actor: unknown, input: unknown): SocialReactPlan {
    requireActor(actor);
    const parsed = parseInput(prepareSchema, input);
    return runCommand(this.deps, "prepareSocialReactPlan", () => {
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
          account.service !== "social" ||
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
        const target = {
          object_kind: parsed.object_kind,
          object_id: parsed.object_id,
          object_version: parsed.object_version,
        } as const;
        const payload = {
          kind: "social.react",
          reaction: parsed.reaction,
          desired_state: parsed.desired_state,
        } as const;
        const digest = socialReactDigest({
          account_id: usable.account_id,
          account_subject_ref: usable.subject_ref,
          platform: parsed.platform,
          target,
          visibility: parsed.visibility,
          payload,
        });
        const plan: SocialReactPlan = {
          plan_id: planId,
          revision: 1,
          safe_ref: makeActionRefId(this.deps.ids.next("action_ref")),
          operation_id: planId,
          account_id: usable.account_id,
          account_subject_ref: usable.subject_ref,
          platform: parsed.platform,
          target,
          visibility: parsed.visibility,
          payload,
          payload_digest: digest,
          canonicalization_version: SOCIAL_REACT_CANONICALIZATION_VERSION,
          consent_version: usable.consent_version,
          state: "prepared",
          expires_at: expiresAt,
          created_at: now,
          updated_at: now,
        };
        tx.insertSocialReactPlan(plan);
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
          action_type: "social.react",
          state: plan.state,
          revision: plan.revision,
        });
        return plan;
      });
    });
  }

  /** 本机批准：固定计划 revision、载荷摘要、账户主体与同意版本。 */
  approve(actor: unknown, input: unknown): SocialReactPlan {
    const verifiedActor = requireActor(actor);
    const parsed = parseInput(approveSchema, input);
    return runCommand(this.deps, "approveSocialReactPlan", () => {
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
   * NEXT-03：在调用方事务内签发批准，本机与已配对设备共用。
   *
   * 只执行计划状态、摘要、账户与期限检查；不消费挑战、不调用连接器。
   * `nonceRef` 存在时直接绑定设备挑战签发的 nonce，否则签发本机 nonce。
   */
  approveInTransaction(
    tx: DomainTransaction,
    binding: SocialApproveBinding,
  ): SocialReactPlan | "expired" {
    const now = binding.now;
    const plan = tx.findSocialReactPlan(binding.planId);
    if (plan === undefined) {
      throw new AppError("precondition_failed", "互动计划不存在");
    }
    expectRevision(plan.revision, binding.expectedRevision);
    // 意图提交后只能按执行事实收尾，期限不能把在途计划改为未执行终态。
    if (tx.findSocialReactDispatchByPlan(plan.plan_id) !== undefined) {
      throw new AppError("action_already_dispatched");
    }
    if (Date.parse(now) >= Date.parse(plan.expires_at)) {
      const expired: SocialReactPlan = {
        ...plan,
        state: "expired",
        revision: advanceRevision(plan.revision),
        updated_at: now,
      };
      assertSocialPlanTransition(plan.state, "expired");
      tx.updateSocialReactPlan(expired, plan.revision);
      return "expired";
    }
    if (
      plan.state === "approved" &&
      plan.approval !== undefined &&
      hasRaisedEmbeddedApproval(plan.approval) &&
      // E1-d-29：策略版本漂移的批准不能沿用幂等短路，必须重新批准。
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
      throw new AppError("precondition_failed", "互动计划状态不允许批准");
    }
    this.assertDigestCurrent(plan);
    // E1-d-27：批准必须绑定当前仍可用的账户主体与同意版本；
    // 账户在批准后漂移会在派发前再次失败关闭。
    const account = tx.findAccount(plan.account_id);
    assertAccountUsable(
      account,
      plan.account_subject_ref,
      plan.consent_version,
    );
    const approval: SocialReactApproval = {
      approved_by: "local_user",
      approved_at: now,
      approver: binding.approver,
      account_subject_ref: plan.account_subject_ref,
      consent_version: plan.consent_version,
      // E1-d-29：记录签发时的 host 外部写安全策略版本。
      policy_version: EMBEDDED_APPROVAL_POLICY_VERSION,
      // E1-d-28：每次批准（含原地续签）都签发新的 private nonce；
      // 设备挑战已绑定 nonce 时直接复用该引用。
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
    const approved: SocialReactPlan = {
      ...plan,
      revision: advanceRevision(plan.revision),
      state: "approved",
      approval,
      updated_at: now,
    };
    // 已批准但缺少提升字段的旧记录原地重新批准，状态不变。
    if (plan.state === "prepared") {
      assertSocialPlanTransition(plan.state, "approved");
    }
    tx.updateSocialReactPlan(approved, plan.revision);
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
      action_type: "social.react",
      state: approved.state,
      revision: approved.revision,
    });
    return approved;
  }

  /** 单次派发；能力门先于任何写入或网络调用。 */
  async dispatch(
    actor: unknown,
    input: unknown,
  ): Promise<SocialReactDispatchOutcome> {
    const command = this.dispatchHandler.parse(actor, input);
    return runCommandAsync(this.deps, "dispatchSocialReact", () =>
      this.host.dispatch(this.dispatchHandler, command),
    );
  }

  /** 账户锁内执行：重读计划、重跑检查、写入意图后仅调用一次连接器。 */
  private async dispatchLocked(
    command: SocialDispatchCommand,
    trackWrite: TrackConnectorWrite,
  ): Promise<SocialReactDispatchOutcome> {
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
    // NEXT-02：统一复核在意图事务之前运行；失败时不消费批准、不写派发记录。
    this.dispatchReadiness?.assertReady(
      command.actor,
      initial.plan.plan_id,
      initial.plan.payload_digest,
      initial.plan.account_id,
    );
    const recorded = this.deps.store.transaction(
      (
        tx,
      ):
        | {
            readonly kind: "ok";
            readonly plan: SocialReactPlan;
            readonly dispatch: SocialReactDispatch;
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
        const dispatch: SocialReactDispatch = {
          dispatch_id: makeIntentId(this.deps.ids.next("intent")),
          revision: 1,
          plan_id: plan.plan_id,
          plan_revision: plan.revision,
          operation_id: plan.operation_id,
          account_id: plan.account_id,
          payload_digest: plan.payload_digest,
          target: plan.target,
          payload: plan.payload,
          state: "dispatching",
          execution_code: "pending",
          verification: "pending",
          created_at: now,
          updated_at: now,
        };
        // E1-d-26：批准与派发意图同事务消费；消费不改变计划 revision，
        // 因此既有 approval.plan_revision + 1 === plan.revision 绑定仍然成立。
        const consumedPlan: SocialReactPlan = {
          ...plan,
          approval: consumeApprovalOnce(approval, now),
        };
        tx.updateSocialReactPlan(consumedPlan, plan.revision);
        tx.insertSocialReactDispatch(dispatch);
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
          action_type: "social.react",
          intent_id: dispatch.dispatch_id,
          revision: plan.revision,
        });
        return { kind: "ok", plan: consumedPlan, dispatch };
      },
    );
    if (recorded.kind === "expired") {
      throw new AppError("action_expired");
    }

    assertSocialIntentRecordedBeforeCall(recorded.plan, recorded.dispatch);
    const send = await this.callConnector(recorded.plan, trackWrite);
    const verification =
      send.kind === "accepted"
        ? await this.verifyRemote(recorded.plan)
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
        readonly plan: SocialReactPlan;
        readonly approval: SocialReactApproval;
      }
    | { readonly kind: "expired" } {
    const plan = tx.findSocialReactPlan(planId);
    if (plan === undefined) {
      throw new AppError("precondition_failed", "互动计划不存在");
    }
    expectRevision(plan.revision, expectedRevision);
    const approval = assertSocialApprovalBinding(plan, actor);
    const now = this.deps.clock.now();
    if (Date.parse(now) >= Date.parse(plan.expires_at)) {
      const expired: SocialReactPlan = {
        ...plan,
        state: "expired",
        revision: advanceRevision(plan.revision),
        updated_at: now,
      };
      assertSocialPlanTransition(plan.state, "expired");
      tx.updateSocialReactPlan(expired, plan.revision);
      return { kind: "expired" };
    }
    // E1-d-27：批准自身期限与计划期限相互独立；先判计划过期，
    // 再看批准是否已过期，顺序与既有错误码保持一致。
    assertSocialApprovalUnexpired(approval, now);
    // E1-d-28：旧批准缺少 nonce 或 nonce 对象不可用时零调用失败关闭。
    assertIssuedEmbeddedApprovalNonce(tx, approval);
    const account = tx.findAccount(plan.account_id);
    const usable = assertAccountUsable(
      account,
      plan.account_subject_ref,
      plan.consent_version,
    );
    if (
      usable.service !== "social" ||
      usable.connector_id !== this.connector.connector_id
    ) {
      throw new AppError("precondition_failed", "账户连接器不匹配");
    }
    this.assertDigestCurrent(plan);
    return { kind: "ok", plan, approval };
  }

  /** 独立只读核对：本机或已配对设备只查询目标状态，不重复 react。 */
  async reconcile(actor: unknown, input: unknown): Promise<SocialReactDispatch> {
    const command = this.reconcileHandler.parse(actor, input);
    return runCommandAsync(this.deps, "reconcileSocialReact", () =>
      this.host.query(this.reconcileHandler, command),
    );
  }

  /** 账户锁内只读核对：不派发、不重发。 */
  private async reconcileLocked(
    command: SocialReconcileCommand,
  ): Promise<SocialReactDispatch> {
    const planId = makePlanId(command.plan_id);
    let state = this.deps.store.read((tx) => ({
      plan: tx.findSocialReactPlan(planId),
      dispatch: tx.findSocialReactDispatchByPlan(planId),
    }));
    if (state.plan === undefined || state.dispatch === undefined) {
      throw new AppError("precondition_failed", "没有可核对的互动派发");
    }
    if (state.dispatch.state === "dispatching") {
      // 调用前后崩溃：先保守落为 unknown，再只读查询目标状态。
      this.markDispatchUnknown(planId);
      state = this.deps.store.read((tx) => ({
        plan: tx.findSocialReactPlan(planId),
        dispatch: tx.findSocialReactDispatchByPlan(planId),
      }));
    }
    if (state.plan === undefined || state.dispatch === undefined) {
      throw new AppError("precondition_failed", "没有可核对的互动派发");
    }
    if (state.dispatch.state === "failed") {
      return state.dispatch;
    }
    if (state.dispatch.verification === "mismatch") {
      // 已观测到的目标状态不匹配不会被“再次查询”自动修正。
      return state.dispatch;
    }
    if (
      state.dispatch.state === "succeeded" &&
      state.dispatch.verification === "verified"
    ) {
      return state.dispatch;
    }
    const manifest = this.registry.require(this.connector.connector_id);
    if (!manifest.receipt_query) {
      return state.dispatch;
    }
    const verification = await this.verifyRemote(state.plan);
    return this.applyReconcile(state.plan, state.dispatch, verification);
  }

  getPlan(actor: unknown, input: unknown): SocialReactPlan {
    requireActor(actor);
    const parsed = parseInput(planRefSchema, input);
    return runCommand(this.deps, "getSocialReactPlan", () => {
      const plan = this.deps.store.read((tx) =>
        tx.findSocialReactPlan(makePlanId(parsed.plan_id)),
      );
      if (plan === undefined) {
        throw new AppError("precondition_failed", "互动计划不存在");
      }
      return plan;
    });
  }

  list(actor: unknown): readonly SocialReactPlan[] {
    requireActor(actor);
    return runCommand(this.deps, "listSocialReactPlans", () =>
      this.deps.store.read((tx) => tx.listSocialReactPlans()),
    );
  }

  getStatus(actor: unknown, input: unknown): SocialReactSafeStatus {
    requireActor(actor);
    const parsed = parseInput(planRefSchema, input);
    return runCommand(this.deps, "getSocialReactStatus", () => {
      const planId = makePlanId(parsed.plan_id);
      return this.deps.store.read((tx) => {
        const plan = tx.findSocialReactPlan(planId);
        if (plan === undefined) {
          throw new AppError("precondition_failed", "互动计划不存在");
        }
        const dispatch = tx.findSocialReactDispatchByPlan(planId);
        const delivery = tx.findLatestDeliveryBySource("action", plan.plan_id);
        const verification = dispatch?.verification ?? "pending";
        const notification = notificationStateOf(delivery);
        return {
          plan_id: plan.plan_id,
          revision: plan.revision,
          action_type: "social.react",
          state: plan.state,
          verification,
          notification,
          ...(dispatch === undefined ? {} : { dispatch_id: dispatch.dispatch_id }),
          ...(delivery === undefined ? {} : { delivery_id: delivery.delivery_id }),
          needs_attention:
            dispatch?.state === "dispatching" ||
            notification === "failed" ||
            socialNeedsAttention(plan.state, verification),
          updated_at: plan.updated_at,
        } as const;
      });
    });
  }

  private assertDigestCurrent(plan: SocialReactPlan): void {
    const digest = socialReactDigest({
      account_id: plan.account_id,
      account_subject_ref: plan.account_subject_ref,
      platform: plan.platform,
      target: plan.target,
      visibility: plan.visibility,
      payload: plan.payload,
    });
    if (digest !== plan.payload_digest) {
      throw new AppError("payload_digest_mismatch");
    }
  }

  private async callConnector(
    plan: SocialReactPlan,
    trackWrite: TrackConnectorWrite,
  ): Promise<SendOutcome> {
    let raw: unknown;
    try {
      const pending = trackWrite(this.connector.react({
        operation_id: plan.operation_id,
        account_id: plan.account_id,
        target: plan.target,
        payload: plan.payload,
      }));
      raw = await withTimeout(pending, this.connectorTimeoutMs);
    } catch (error) {
      const code: ErrorCode = isAppError(error)
        ? error.code
        : "connector_unavailable";
      this.deps.logger.warn("action.unknown", {
        action_type: "social.react",
        code,
      });
      return { kind: "unknown", code };
    }
    if (!isSocialReactResult(raw)) {
      return { kind: "unknown", code: "connector_response_invalid" };
    }
    if (raw.kind === "accepted") {
      return {
        kind: "accepted",
        code: "precondition_failed",
        remoteObjectVersion: raw.remote_object_version,
      };
    }
    return { kind: "rejected", code: raw.code };
  }

  private async verifyRemote(plan: SocialReactPlan): Promise<VerificationOutcome> {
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
          reaction: plan.payload.reaction,
        }),
        this.connectorTimeoutMs,
      );
    } catch (error) {
      return {
        verification: "unverified",
        code: isAppError(error) ? error.code : "verification_unavailable",
      };
    }
    if (!isSocialQueryResult(raw)) {
      return { verification: "unverified", code: "connector_response_invalid" };
    }
    if (raw.kind === "found") {
      const observedState = raw.state;
      if (
        reactionStateSatisfied(observedState, plan.payload.desired_state) &&
        raw.remote_object_version === plan.target.object_version
      ) {
        return {
          verification: "verified",
          code: "ok",
          observedState,
          remoteObjectVersion: raw.remote_object_version,
        };
      }
      return {
        verification: "mismatch",
        code: "verification_mismatch",
        observedState,
        remoteObjectVersion: raw.remote_object_version,
      };
    }
    if (raw.kind === "failed") {
      return { verification: "unverified", code: raw.code };
    }
    return { verification: "unverified", code: "verification_unavailable" };
  }

  private finalize(
    plan: SocialReactPlan,
    dispatch: SocialReactDispatch,
    send: SendOutcome,
    verification: VerificationOutcome | undefined,
  ): SocialReactDispatchOutcome {
    const now = this.deps.clock.now();
    try {
      return this.deps.store.transaction((tx) => {
        const currentPlan = tx.findSocialReactPlan(plan.plan_id);
        const currentDispatch = tx.findSocialReactDispatch(dispatch.dispatch_id);
        if (currentPlan === undefined || currentDispatch === undefined) {
          throw new AppError("precondition_failed", "互动派发记录不存在");
        }
        expectRevision(currentPlan.revision, plan.revision);
        expectRevision(currentDispatch.revision, dispatch.revision);

        const classification = classifySocialDispatchResult(send, verification);
        const nextState = classification.nextState;
        const executionCode = classification.executionCode;
        const verificationState = classification.verification;
        const observedState = classification.observedState;
        const remoteObjectVersion = classification.remoteObjectVersion;

        assertSocialPlanTransition(plan.state, nextState);
        const nextDispatch: SocialReactDispatch = {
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
          ...(observedState === undefined ? {} : { observed_state: observedState }),
          ...(remoteObjectVersion === undefined
            ? {}
            : { remote_object_version: remoteObjectVersion }),
          updated_at: now,
        };
        tx.updateSocialReactDispatch(nextDispatch, currentDispatch.revision);
        const nextPlan: SocialReactPlan = {
          ...currentPlan,
          state: nextState,
          revision: advanceRevision(currentPlan.revision),
          updated_at: now,
        };
        tx.updateSocialReactPlan(nextPlan, currentPlan.revision);
        this.notifications.queueSocial(tx, nextPlan, nextDispatch, now);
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
            action_type: "social.react",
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
        action_type: "social.react",
        plan_id: plan.plan_id,
        code: "interrupted_needs_review",
      });
      throw new AppError("action_result_unknown");
    }
  }

  private markDispatchUnknown(planId: PlanId): void {
    const now = this.deps.clock.now();
    this.deps.store.transaction((tx) => {
      const plan = tx.findSocialReactPlan(planId);
      const dispatch = tx.findSocialReactDispatchByPlan(planId);
      if (
        plan === undefined ||
        dispatch === undefined ||
        dispatch.state !== "dispatching"
      ) {
        return;
      }
      const nextDispatch: SocialReactDispatch = {
        ...dispatch,
        revision: advanceRevision(dispatch.revision),
        state: "unknown",
        verification: "inconclusive",
        execution_code: "interrupted_needs_review",
        updated_at: now,
      };
      tx.updateSocialReactDispatch(nextDispatch, dispatch.revision);
      let nextPlan = plan;
      if (plan.state === "approved") {
        nextPlan = {
          ...plan,
          state: "unknown",
          revision: advanceRevision(plan.revision),
          updated_at: now,
        };
        assertSocialPlanTransition(plan.state, "unknown");
        tx.updateSocialReactPlan(nextPlan, plan.revision);
      }
      this.notifications.queueSocial(tx, nextPlan, nextDispatch, now);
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
        action_type: "social.react",
        code: "interrupted_needs_review",
      });
    });
  }

  private applyReconcile(
    plan: SocialReactPlan,
    dispatch: SocialReactDispatch,
    verification: VerificationOutcome,
  ): SocialReactDispatch {
    const now = this.deps.clock.now();
    return this.deps.store.transaction((tx) => {
      const currentPlan = tx.findSocialReactPlan(plan.plan_id);
      const currentDispatch = tx.findSocialReactDispatch(dispatch.dispatch_id);
      if (currentPlan === undefined || currentDispatch === undefined) {
        throw new AppError("precondition_failed", "互动派发记录不存在");
      }
      expectRevision(currentPlan.revision, plan.revision);
      expectRevision(currentDispatch.revision, dispatch.revision);
      const nextPlanState: SocialReactPlan["state"] =
        verification.verification === "verified" && currentPlan.state === "unknown"
          ? "succeeded"
          : currentPlan.state;
      if (nextPlanState !== currentPlan.state) {
        assertSocialPlanTransition(currentPlan.state, nextPlanState);
      }
      // 计划已确认成功时派发记录也必须离开 unknown，避免两个台账结论相反。
      const nextDispatchState: SocialReactDispatch["state"] =
        verification.verification === "verified" && nextPlanState === "succeeded"
          ? "succeeded"
          : currentDispatch.state;
      const nextDispatch: SocialReactDispatch = {
        ...currentDispatch,
        revision: advanceRevision(currentDispatch.revision),
        state: nextDispatchState,
        verification: verification.verification,
        execution_code: verification.code,
        ...(verification.observedState === undefined
          ? {}
          : { observed_state: verification.observedState }),
        ...(verification.remoteObjectVersion === undefined
          ? {}
          : { remote_object_version: verification.remoteObjectVersion }),
        updated_at: now,
      };
      tx.updateSocialReactDispatch(nextDispatch, currentDispatch.revision);
      const nextPlan: SocialReactPlan = {
        ...currentPlan,
        state: nextPlanState,
        revision: advanceRevision(currentPlan.revision),
        updated_at: now,
      };
      tx.updateSocialReactPlan(nextPlan, currentPlan.revision);
      this.notifications.queueSocial(tx, nextPlan, nextDispatch, now);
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
        action_type: "social.react",
        state: nextPlanState,
        verification: verification.verification,
        revision: nextPlan.revision,
      });
      return nextDispatch;
    });
  }
}
