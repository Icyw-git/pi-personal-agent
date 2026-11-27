/**
 * 已配对手机的私密预览、批准与退回修改。
 *
 * 分工：
 * 1. 宿主在验证设备 assertion 后构造 `paired_device` actor；服务不接受客户端自报身份。
 * 2. 挑战绑定设备、计划 revision、账户主体、载荷摘要、nonce、期限与来源；
 *    任一绑定变化都会在验签前以 `challenge_invalidated` 失败关闭。
 * 3. 验签成功后在**同一事务**内消费挑战并签发批准，避免“挑战已用但批准未落盘”。
 * 4. 批准只签发计划批准，不自动派发；退回只作废未派发计划并失效开放挑战。
 * 5. 配对、解冻和降权仍只在本机/飞书处理。
 */

import type {
  ActionApproval,
  ActionDispatchOutcome,
  ActionExecutionState,
  ActionPlan,
} from "../contracts/action.js";
import {
  APPROVAL_CHALLENGE_TTL_MS,
  PAIRED_DEVICE_ORIGIN,
  PAIRED_DEVICE_RP_ID,
  type ApprovalChallenge,
  type CourseSubmissionDeviceApprovalPreview,
  type CourseSubmissionDeviceApprovalResult,
  type CourseSubmissionDeviceApprovalView,
  type DeviceApprovalPreview,
  type DeviceAttachmentDownload,
  type DeviceAttachmentSummary,
  type DeviceCredential,
  type DeviceHostState,
  type DeviceHostStatus,
  type DevicePageResponse,
  type MessageDeviceApprovalPreview,
  type MessageDeviceApprovalResult,
  type MessageDeviceApprovalView,
  type SocialDeviceApprovalPreview,
  type SocialDeviceApprovalResult,
  type SocialDeviceApprovalView,
} from "../contracts/device.js";
import type { DeviceRegistration } from "../contracts/entities.js";
import { AppError } from "../contracts/errors.js";
import {
  makeApprovalChallengeId,
  makeApprovalId,
  makeAttachmentId,
  makeCourseSubmissionDispatchId,
  makeDeviceId,
  makePlanId,
  makeSubmissionPlanId,
  type ApprovalChallengeId,
  type DeviceId,
} from "../contracts/ids.js";
import {
  MOBILE_APPROVAL_EFFECT,
  MOBILE_REFRESH_HINT_MS,
  type MobileCourseSubmissionPlanPreview,
  type MobileMessagePlanPreview,
  type MobilePendingEffect,
  type MobilePendingItem,
  type MobilePendingKind,
  type MobilePendingOverview,
  type MobilePlanDraftLink,
  type MobilePlanPreview,
  type MobileReturnResult,
  type MobileSocialPlanPreview,
} from "../contracts/mobile.js";
import type {
  SocialReactDispatch,
  SocialReactPlan,
} from "../contracts/social.js";
import type {
  CourseSubmissionDispatch,
  CourseSubmissionPlan,
} from "../contracts/course.js";
import {
  messageActionType,
  type MessageSendDispatch,
  type MessageSendPlan,
} from "../contracts/message.js";
import {
  deviceActionPageInputSchema,
  deviceApprovalChallengeInputSchema,
  deviceApproveInputSchema,
  deviceAttachmentInputSchema,
  deviceCourseSubmissionChallengeInputSchema,
  deviceCourseSubmissionDispatchInputSchema,
  deviceDispatchApprovedInputSchema,
  deviceMessageChallengeInputSchema,
  deviceMessageDispatchInputSchema,
  deviceReturnForRevisionInputSchema,
  deviceSocialDispatchInputSchema,
  parseInput,
} from "../contracts/schemas.js";
import {
  approvalChallengeDigest,
  approvalChallengeProblem,
  requireActivePairedDevice,
  touchDeviceVerification,
} from "../domain/device.js";
import { advanceRevision, expectRevision } from "../domain/invariants.js";
import { courseSubmissionNeedsReconcile } from "../domain/courseSubmissionOutcome.js";
import type { DomainTransaction } from "../ports/domainStore.js";
import type { PasskeyAuthenticator } from "../ports/passkey.js";
import type { WebAuthnVerifier } from "../ports/webauthnVerifier.js";
import {
  approveActionInTransaction,
  cancelPlanInTransaction,
  type ActionService,
} from "./actionService.js";
import {
  isEmbeddedApprovalNonceAvailable,
  issueEmbeddedApprovalNonce,
} from "./approvalNonce.js";
import { notificationStateOf } from "./notificationService.js";
import { renderDeviceActionPage } from "./devicePage.js";
import { parseMobileApproval, verifyMobileApprovalCredential } from "./mobileApprovalCredential.js";
import type { TailscaleApprovalSession } from "./tailscaleMobileAccess.js";
import type {
  SocialDeviceApprovalPort,
  SocialReactDispatchOutcome,
} from "./socialReactService.js";
import type { CourseSubmissionDeviceApprovalPort } from "./courseSubmissionPlanService.js";
import { verifyMessagePayloadTx } from "./messageBinding.js";
import type {
  MessageDeviceApprovalPort,
  MessageSendDispatchOutcome,
} from "./messageSendService.js";
import {
  appendActivity,
  insertBrokerObject,
  pairedDeviceApprover,
  requirePairedDeviceActor,
  runCommand,
  runCommandAsync,
  type ApplicationDeps,
} from "./support.js";

export interface DeviceApprovalServiceOptions {
  readonly deps: ApplicationDeps;
  readonly actions: ActionService;
  readonly authenticator: PasskeyAuthenticator;
  /** 真实 WebAuthn 批准需要显式注入；缺省时合成路径保持可用。 */
  readonly webauthnVerifier?: WebAuthnVerifier | undefined;
  readonly webauthnOrigin?: string | undefined;
  readonly webauthnRpId?: string | undefined;
  readonly approvalChallengeTtlMs?: number | undefined;
  /** NEXT-03：social 台账的设备批准/派发接缝；缺省时不开放 social 设备操作。 */
  readonly social?: SocialDeviceApprovalPort | undefined;
  /** NEXT-03：课程提交台账的设备批准/派发接缝；缺省时不开放该台账操作。 */
  readonly courseSubmission?: CourseSubmissionDeviceApprovalPort | undefined;
  /** NEXT-11：消息发送台账的设备批准/派发接缝；缺省时不开放该台账操作。 */
  readonly message?: MessageDeviceApprovalPort | undefined;
  /** 宿主可达性只用于报告，不触发唤醒、电源、锁屏、防火墙或端口修改。 */
  readonly hostReachability?: (() => DeviceHostState) | undefined;
}

type ApproveDeviceResult =
  | { readonly kind: "approved"; readonly approval: ActionApproval }
  | { readonly kind: "expired" };

type ApproveSocialResult =
  | { readonly kind: "approved"; readonly result: SocialDeviceApprovalResult }
  | { readonly kind: "expired" };

type ApproveMessageResult =
  | { readonly kind: "approved"; readonly result: MessageDeviceApprovalResult }
  | { readonly kind: "expired" };

interface OpenedSocialChallenge {
  readonly challenge: ApprovalChallenge;
  readonly plan: SocialReactPlan;
  readonly storedDigest: string;
}

interface OpenedMessageChallenge {
  readonly challenge: ApprovalChallenge;
  readonly plan: MessageSendPlan;
  readonly storedDigest: string;
}

interface OpenedCourseSubmissionChallenge {
  readonly challenge: ApprovalChallenge;
  readonly plan: CourseSubmissionPlan;
  readonly storedDigest: string;
}

function refEqual(
  left: { readonly object_id: string; readonly object_revision: number },
  right: { readonly object_id: string; readonly object_revision: number },
): boolean {
  return (
    left.object_id === right.object_id &&
    left.object_revision === right.object_revision
  );
}

/** 凭据以 JSON 保存；结构不符按“凭据不可用”处理，不尝试猜测字段。 */
function parseCredential(text: string): DeviceCredential {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new AppError("device_key_missing", "设备凭据已不可用");
  }
  if (typeof value !== "object" || value === null) {
    throw new AppError("device_key_missing", "设备凭据已不可用");
  }
  const record = value as Record<string, unknown>;
  if (
    typeof record.credential_id !== "string" ||
    typeof record.device_id !== "string" ||
    typeof record.verifier !== "string" ||
    typeof record.node_id !== "string" ||
    typeof record.origin !== "string" ||
    record.algorithm !== "synthetic-hmac-sha256" ||
    typeof record.created_at !== "string"
  ) {
    throw new AppError("device_key_missing", "设备凭据已不可用");
  }
  return record as unknown as DeviceCredential;
}

/** 只有未派发前的计划可批准；已批准待派发与 unknown 使用不同手机操作。 */
function pendingKindFor(
  state: ActionExecutionState,
): MobilePendingKind | undefined {
  switch (state) {
    case "prepared":
    case "awaiting_approval":
      return "approval";
    case "approved":
      return "dispatch";
    case "dispatch_intent":
    case "dispatched":
      return "in_flight";
    case "unknown":
      return "verification";
    case "succeeded":
    case "failed":
    case "cancelled":
    case "expired":
      return undefined;
  }
}

function pendingEffectFor(kind: MobilePendingKind): MobilePendingEffect {
  switch (kind) {
    case "approval":
      return "approve_plan_only";
    case "dispatch":
      return "dispatch_separately";
    case "verification":
      return "query_only";
    case "in_flight":
      return "none";
  }
}

/**
 * social/课程提交的内嵌批准窗口。
 *
 * 只做待处理投影所需的最小判断：未消费、有签发 actor、未过期。真正的
 * 批准绑定（nonce、账户主体、摘要）仍由各自派发服务在事务内复核。
 */
interface EmbeddedApprovalWindow {
  readonly approver?: { readonly device_id?: DeviceId | undefined } | undefined;
  readonly consumed_at?: string | undefined;
  readonly expires_at?: string | undefined;
}

function embeddedApprovalUsable(
  approval: EmbeddedApprovalWindow | undefined,
  now: string,
): approval is EmbeddedApprovalWindow & {
  readonly approver: { readonly device_id?: DeviceId | undefined };
  readonly expires_at: string;
} {
  return (
    approval !== undefined &&
    approval.consumed_at === undefined &&
    approval.approver !== undefined &&
    approval.expires_at !== undefined &&
    Date.parse(approval.expires_at) > Date.parse(now)
  );
}

function buildPendingItem(input: {
  readonly pendingRef: string;
  readonly ledger: MobilePendingItem["ledger"];
  readonly planId: MobilePendingItem["plan_id"];
  readonly actionType: MobilePendingItem["action_type"];
  readonly revision: number;
  readonly state: MobilePendingItem["state"];
  readonly kind: MobilePendingKind;
  readonly effect: MobilePendingEffect;
  readonly expiresAt: string | undefined;
  readonly needsAttention: boolean;
  readonly openChallengeId: ApprovalChallengeId | undefined;
}): MobilePendingItem {
  return {
    pending_ref: input.pendingRef,
    ledger: input.ledger,
    plan_id: input.planId,
    action_type: input.actionType,
    revision: input.revision,
    state: input.state,
    pending_kind: input.kind,
    effect: input.effect,
    ...(input.expiresAt === undefined ? {} : { expires_at: input.expiresAt }),
    needs_attention: input.needsAttention,
    ...(input.openChallengeId === undefined
      ? {}
      : { open_challenge_id: input.openChallengeId }),
  };
}

/**
 * social 待处理投影：计划内嵌批准，但派发记录独立。
 *
 * - 已批准但批准缺失/过期/被另一主体消费时回到待批准；
 * - 派发意图已写入（dispatching）或结果 unknown 时只提示关注，不提供执行；
 * - 本机或其他设备签发的批准显示为 `effect: "none"`，不能由当前设备执行。
 */
function socialPendingItem(
  plan: SocialReactPlan,
  dispatch: SocialReactDispatch | undefined,
  device: DeviceRegistration,
  now: string,
  openChallengeId: ApprovalChallengeId | undefined,
): MobilePendingItem | undefined {
  let kind: MobilePendingKind;
  let effect: MobilePendingEffect | undefined;
  let needsAttention = false;
  switch (plan.state) {
    case "prepared": {
      if (Date.parse(plan.expires_at) <= Date.parse(now)) {
        return undefined;
      }
      kind = "approval";
      break;
    }
    case "approved": {
      if (dispatch !== undefined) {
        if (dispatch.state === "dispatching") {
          kind = "in_flight";
          needsAttention = true;
          break;
        }
        if (dispatch.state === "unknown") {
          kind = "verification";
          needsAttention = true;
          break;
        }
        return undefined;
      }
      if (Date.parse(plan.expires_at) <= Date.parse(now)) {
        return undefined;
      }
      const approval = plan.approval;
      if (approval?.consumed_at !== undefined) {
        // 消费与派发意图同事务写入；缺少派发记录说明台账不一致，只允许核对。
        kind = "verification";
        needsAttention = true;
        break;
      }
      if (!embeddedApprovalUsable(approval, now)) {
        kind = "approval";
        break;
      }
      kind = "dispatch";
      if (approval.approver.device_id !== device.device_id) {
        effect = "none";
        needsAttention = true;
      }
      break;
    }
    case "unknown":
      kind = "verification";
      needsAttention = true;
      break;
    case "succeeded":
    case "failed":
    case "cancelled":
    case "expired":
      return undefined;
  }
  return buildPendingItem({
    pendingRef: plan.safe_ref,
    ledger: "social_react",
    planId: plan.plan_id,
    actionType: "social.react",
    revision: plan.revision,
    state: plan.state,
    kind,
    effect: effect ?? pendingEffectFor(kind),
    expiresAt: plan.expires_at,
    needsAttention,
    openChallengeId,
  });
}

/**
 * 课程提交待处理投影：计划没有独立期限，只可能带批准期限。
 *
 * 课程计划在派发后仍保持 `approved`，因此先看派发记录；有意图或 unknown
 * 时不能再次提供批准或执行。课程上传不在此列。
 */
function courseSubmissionPendingItem(
  plan: CourseSubmissionPlan,
  dispatch: CourseSubmissionDispatch | undefined,
  device: DeviceRegistration,
  now: string,
  openChallengeId: ApprovalChallengeId | undefined,
): MobilePendingItem | undefined {
  let kind: MobilePendingKind;
  let effect: MobilePendingEffect | undefined;
  let needsAttention = false;
  switch (plan.state) {
    case "prepared":
      kind = "approval";
      break;
    case "approved": {
      if (dispatch !== undefined) {
        if (dispatch.state === "intent_recorded") {
          kind = "in_flight";
          needsAttention = true;
          break;
        }
        if (dispatch.state === "unknown") {
          kind = "verification";
          needsAttention = true;
          break;
        }
        return undefined;
      }
      const approval = plan.approval;
      if (approval?.consumed_at !== undefined) {
        kind = "verification";
        needsAttention = true;
        break;
      }
      if (!embeddedApprovalUsable(approval, now)) {
        kind = "approval";
        break;
      }
      kind = "dispatch";
      if (approval.approver.device_id !== device.device_id) {
        effect = "none";
        needsAttention = true;
      }
      break;
    }
    case "discarded":
      return undefined;
  }
  return buildPendingItem({
    // 旧课程行可能没有 safe_ref；计划 id 本身不承载正文或账户凭据。
    pendingRef: plan.safe_ref ?? plan.plan_id,
    ledger: "course_submission",
    planId: makeSubmissionPlanId(plan.plan_id),
    actionType:
      plan.mode === "resubmit" ? "course.resubmit" : "course.submit",
    revision: plan.revision,
    state: plan.state,
    kind,
    effect: effect ?? pendingEffectFor(kind),
    expiresAt: plan.approval?.expires_at,
    needsAttention,
    openChallengeId,
  });
}

/**
 * 消息发送待处理投影：计划与派发记录分离，批准消费后只能核对。
 *
 * - 已批准但批准缺失/过期/被另一主体消费时回到待批准；
 * - 派发意图已写入（dispatching）或结果 unknown 时只提示关注，不提供执行；
 * - 本机或其他设备签发的批准显示为 `effect: "none"`，不能由当前设备执行。
 */
function messagePendingItem(
  plan: MessageSendPlan,
  dispatch: MessageSendDispatch | undefined,
  device: DeviceRegistration,
  now: string,
  openChallengeId: ApprovalChallengeId | undefined,
): MobilePendingItem | undefined {
  let kind: MobilePendingKind;
  let effect: MobilePendingEffect | undefined;
  let needsAttention = false;
  switch (plan.state) {
    case "prepared": {
      if (Date.parse(plan.expires_at) <= Date.parse(now)) {
        return undefined;
      }
      kind = "approval";
      break;
    }
    case "approved": {
      if (dispatch !== undefined) {
        if (dispatch.state === "dispatching") {
          kind = "in_flight";
          needsAttention = true;
          break;
        }
        if (dispatch.state === "unknown") {
          kind = "verification";
          needsAttention = true;
          break;
        }
        return undefined;
      }
      if (Date.parse(plan.expires_at) <= Date.parse(now)) {
        return undefined;
      }
      const approval = plan.approval;
      if (approval?.consumed_at !== undefined) {
        // 消费与派发意图同事务写入；缺少派发记录说明台账不一致，只允许核对。
        kind = "verification";
        needsAttention = true;
        break;
      }
      if (!embeddedApprovalUsable(approval, now)) {
        kind = "approval";
        break;
      }
      kind = "dispatch";
      if (approval.approver?.device_id !== device.device_id) {
        effect = "none";
        needsAttention = true;
      }
      break;
    }
    case "unknown":
      kind = "verification";
      needsAttention = true;
      break;
    case "succeeded":
    case "failed":
    case "cancelled":
    case "expired":
      return undefined;
  }
  return buildPendingItem({
    pendingRef: plan.safe_ref,
    ledger: "message_send",
    planId: plan.plan_id,
    actionType: messageActionType(plan.canonicalization_version),
    revision: plan.revision,
    state: plan.state,
    kind,
    effect: effect ?? pendingEffectFor(kind),
    expiresAt: plan.expires_at,
    needsAttention,
    openChallengeId,
  });
}

export class DeviceApprovalService {
  private readonly deps: ApplicationDeps;
  private readonly actions: ActionService;
  private readonly authenticator: PasskeyAuthenticator;
  private readonly challengeTtlMs: number;
  private readonly hostReachability: (() => DeviceHostState) | undefined;
  private readonly webauthnVerifier: WebAuthnVerifier | undefined;
  private readonly webauthnOrigin: string;
  private readonly webauthnRpId: string;
  private readonly social: SocialDeviceApprovalPort | undefined;
  private readonly courseSubmission:
    | CourseSubmissionDeviceApprovalPort
    | undefined;
  private readonly message: MessageDeviceApprovalPort | undefined;

  constructor(options: DeviceApprovalServiceOptions) {
    const ttl = options.approvalChallengeTtlMs ?? APPROVAL_CHALLENGE_TTL_MS;
    if (!Number.isInteger(ttl) || ttl < 1_000) {
      throw new AppError("internal_error", "批准挑战期限无效");
    }
    this.deps = options.deps;
    this.actions = options.actions;
    this.authenticator = options.authenticator;
    this.challengeTtlMs = ttl;
    this.hostReachability = options.hostReachability;
    this.webauthnVerifier = options.webauthnVerifier;
    this.webauthnOrigin = options.webauthnOrigin ?? PAIRED_DEVICE_ORIGIN;
    this.webauthnRpId = options.webauthnRpId ?? PAIRED_DEVICE_RP_ID;
    this.social = options.social;
    this.courseSubmission = options.courseSubmission;
    this.message = options.message;
  }

  /** 签发待批准挑战并返回完整预览；仅已解锁的配对设备可读取。 */
  requestApprovalChallenge(actor: unknown, input: unknown): DeviceApprovalPreview {
    const verified = requirePairedDeviceActor(actor);
    const parsed = parseInput(deviceApprovalChallengeInputSchema, input);
    return runCommand(this.deps, "requestDeviceApprovalChallenge", () => {
      const now = this.deps.clock.now();
      return this.deps.store.transaction((tx) => {
        const device = this.requireActiveDevice(tx, verified.device_id);
        const plan = tx.findActionPlan(makePlanId(parsed.plan_id));
        if (plan === undefined) {
          throw new AppError("precondition_failed", "行动计划不存在");
        }
        if (
          plan.execution_state !== "prepared" &&
          plan.execution_state !== "awaiting_approval" &&
          plan.execution_state !== "approved"
        ) {
          throw new AppError("precondition_failed", "行动计划当前不可批准");
        }
        if (Date.parse(now) >= Date.parse(plan.expires_at)) {
          throw new AppError("action_expired");
        }
        // NEXT-01 切片 5：草稿已修订或丢弃时不再为旧计划签发新挑战。
        this.assertDraftBindingCurrentForApproval(tx, plan);

        // 手机刷新或重复点按不应换掉刚看到的签名目标：同一计划同一 revision
        // 的未过期挑战直接复用；只有绑定变化或过期才签发新的。
        const reusable = [...tx.listApprovalChallengesForDevice(device.device_id)]
          .find(
            (candidate) =>
              candidate.subject_kind === "email_action" &&
              candidate.plan_id === plan.plan_id &&
              candidate.state === "issued" &&
              candidate.plan_revision === plan.revision &&
              Date.parse(candidate.expires_at) > Date.parse(now) &&
              this.challengeStillBound(tx, plan, candidate, device.device_id),
          );
        if (reusable !== undefined) {
          return this.previewForChallenge(tx, plan, reusable);
        }

        // 同一设备同一计划的其他待签名挑战失效；不允许两个不同摘要并存。
        for (const previous of tx.listApprovalChallengesForDevice(
          device.device_id,
        )) {
          if (
            previous.subject_kind !== "email_action" ||
            previous.plan_id !== plan.plan_id ||
            previous.state !== "issued"
          ) {
            continue;
          }
          const invalidatedRevision = advanceRevision(previous.revision);
          tx.updateApprovalChallenge(
            {
              ...previous,
              state: "invalidated",
              invalidated_at: now,
              revision: invalidatedRevision,
            },
            previous.revision,
          );
          appendActivity(
            this.deps,
            tx,
            now,
            "device.challenge_invalidated",
            "approval_challenge",
            previous.challenge_id,
            invalidatedRevision,
            1,
          );
        }

        tx.ensureApprovalChallengeCapacity(now);
        const nonce = tx.getObject(plan.approval_nonce_ref).content;
        const payloadDigest = tx.getObject(plan.payload_digest_ref).content;
        const expiresAt = new Date(
          Math.min(
            Date.parse(now) + this.challengeTtlMs,
            Date.parse(plan.expires_at),
          ),
        ).toISOString();
        const digest = approvalChallengeDigest({
          subject_kind: "email_action",
          device_id: device.device_id,
          plan_id: plan.plan_id,
          plan_revision: plan.revision,
          account_subject_ref: plan.account_subject_ref,
          payload_digest: payloadDigest,
          nonce,
          expires_at: expiresAt,
          origin: PAIRED_DEVICE_ORIGIN,
        });
        const digestRef = insertBrokerObject(
          this.deps,
          tx,
          "approval_challenge",
          digest,
          "derived-restricted",
          now,
        );
        const challengeId = makeApprovalChallengeId(
          this.deps.ids.next("challenge"),
        );
        tx.insertApprovalChallenge({
          challenge_id: challengeId,
          revision: 1,
          subject_kind: "email_action",
          device_id: device.device_id,
          plan_id: plan.plan_id,
          plan_revision: plan.revision,
          account_subject_ref: plan.account_subject_ref,
          payload_digest_ref: plan.payload_digest_ref,
          nonce_ref: plan.approval_nonce_ref,
          challenge_digest_ref: digestRef,
          state: "issued",
          issued_at: now,
          expires_at: expiresAt,
        });
        appendActivity(
          this.deps,
          tx,
          now,
          "device.challenge_issued",
          "approval_challenge",
          challengeId,
          1,
          1,
        );
        this.deps.logger.info("device.challenge_issued", {
          entity_kind: "approval_challenge",
          challenge_id: challengeId,
          device_id: device.device_id,
          plan_id: plan.plan_id,
          revision: plan.revision,
        });

        return {
          challenge_id: challengeId,
          plan_id: plan.plan_id,
          plan_revision: plan.revision,
          challenge_digest: digest,
          expires_at: expiresAt,
          origin: PAIRED_DEVICE_ORIGIN,
          effect: MOBILE_APPROVAL_EFFECT,
          dispatch_requires_separate_request: true,
          view: this.actions.previewInTransaction(tx, plan),
          attachment_summaries: this.attachmentSummaries(plan),
        };
      });
    });
  }

  /**
   * 设备签名一次挑战并签发批准。
   *
   * 挑战消费与批准签发在同一事务内提交；任何拒绝都不产生批准。
   */
  approveAction(actor: unknown, input: unknown): ActionApproval {
    const verified = requirePairedDeviceActor(actor);
    const parsed = parseInput(deviceApproveInputSchema, input);
    return runCommand(this.deps, "approveDeviceAction", () => {
      const now = this.deps.clock.now();
      const result = this.deps.store.transaction(
        (tx): ApproveDeviceResult => {
          const device = this.requireActiveDevice(tx, verified.device_id);
          const challenge = tx.findApprovalChallenge(
            makeApprovalChallengeId(parsed.challenge_id),
          );
          if (challenge === undefined) {
            throw new AppError("precondition_failed", "批准挑战不存在");
          }
          // NEXT-03：plan_id 命名空间由主体类型决定；邮件批准只能打开邮件挑战。
          if (challenge.subject_kind !== "email_action") {
            throw new AppError("challenge_invalidated", "挑战主体不匹配");
          }
          if (challenge.device_id !== device.device_id) {
            throw new AppError("actor_mismatch");
          }
          const problem = approvalChallengeProblem(challenge, now);
          if (problem === "consumed") {
            throw new AppError(
              challenge.assertion_id === parsed.assertion_id
                ? "assertion_replayed"
                : "challenge_consumed",
            );
          }
          if (problem === "invalidated") {
            throw new AppError("challenge_invalidated");
          }
          if (problem === "expired") {
            throw new AppError("challenge_expired");
          }
          if (parsed.expected_revision !== challenge.plan_revision) {
            throw new AppError("revision_conflict");
          }

          const plan = tx.findActionPlan(makePlanId(challenge.plan_id));
          if (plan === undefined) {
            throw new AppError("precondition_failed", "行动计划不存在");
          }
          expectRevision(plan.revision, challenge.plan_revision);
          this.assertDraftBindingCurrentForApproval(tx, plan);

          const storedDigest = tx.getObject(challenge.challenge_digest_ref).content;
          const nonce = tx.getObject(plan.approval_nonce_ref).content;
          const payloadDigest = tx.getObject(plan.payload_digest_ref).content;
          const recomputed = approvalChallengeDigest({
            subject_kind: "email_action",
            device_id: device.device_id,
            plan_id: plan.plan_id,
            plan_revision: challenge.plan_revision,
            account_subject_ref: plan.account_subject_ref,
            payload_digest: payloadDigest,
            nonce,
            expires_at: challenge.expires_at,
            origin: PAIRED_DEVICE_ORIGIN,
          });
          if (
            recomputed !== storedDigest ||
            !refEqual(plan.account_subject_ref, challenge.account_subject_ref)
          ) {
            throw new AppError("challenge_invalidated", "挑战绑定已变化");
          }

          const credential = this.loadCredential(tx, device);
          if (
            credential.device_id !== device.device_id ||
            credential.credential_id !== parsed.credential_id
          ) {
            throw new AppError("assertion_invalid", "设备凭据不匹配");
          }
          if (
            parsed.origin !== PAIRED_DEVICE_ORIGIN ||
            credential.origin !== PAIRED_DEVICE_ORIGIN
          ) {
            throw new AppError("origin_mismatch");
          }
          if (
            device.node_id === undefined ||
            parsed.node_id !== device.node_id ||
            credential.node_id !== device.node_id
          ) {
            throw new AppError("node_mismatch");
          }
          if (!parsed.user_verification) {
            throw new AppError("assertion_invalid", "缺少用户验证");
          }
          if (
            !this.authenticator.verifyAssertion({
              credential,
              challenge_digest: storedDigest,
              origin: parsed.origin,
              node_id: parsed.node_id,
              user_verification: parsed.user_verification,
              signature: parsed.signature,
            })
          ) {
            throw new AppError("assertion_invalid");
          }

          const approval = approveActionInTransaction(this.deps, tx, {
            planId: plan.plan_id,
            expectedRevision: challenge.plan_revision,
            approver: pairedDeviceApprover(device.device_id),
            deviceId: device.device_id,
            nonce,
            challengeDigest: storedDigest,
            now,
            approvalTtlMs: this.actions.approvalTtl,
          });
          if (approval === "expired") {
            return { kind: "expired" };
          }

          const consumedRevision = advanceRevision(challenge.revision);
          tx.updateApprovalChallenge(
            {
              ...challenge,
              state: "consumed",
              consumed_at: now,
              assertion_id: parsed.assertion_id,
              revision: consumedRevision,
            },
            challenge.revision,
          );
          const touched = touchDeviceVerification(device, now);
          tx.updateDevice(touched, device.revision);
          appendActivity(
            this.deps,
            tx,
            now,
            "device.approved",
            "approval_challenge",
            challenge.challenge_id,
            consumedRevision,
            1,
          );
          this.deps.logger.info("device.approved", {
            entity_kind: "approval_challenge",
            challenge_id: challenge.challenge_id,
            device_id: device.device_id,
            plan_id: plan.plan_id,
            approval_id: approval.approval_id,
            revision: consumedRevision,
          });
          return { kind: "approved", approval };
        },
      );
      if (result.kind === "expired") {
        this.deps.logger.warn("action.expired", {
          entity_kind: "action_plan",
          code: "action_expired",
          count: 1,
        });
        throw new AppError("action_expired");
      }
      return result.approval;
    });
  }

  /**
   * 真实 WebAuthn 断言批准：验证、消费挑战、签发批准在同一事务内完成。
   *
   * clientDataJSON 的 challenge 必须是 challenge 摘要 32 字节的 base64url；
   * 设备私钥不进入 broker，只更新公开签名计数。
   */
  approveActionWithWebAuthn(
    actor: unknown,
    input: unknown,
    expectedPlanId?: string,
    trusted?: TailscaleApprovalSession,
  ): ActionApproval {
    const verified = requirePairedDeviceActor(actor);
    const parsed = parseMobileApproval(input, trusted);
    const event = trusted === undefined ? "device.webauthn_approved" : "device.approved";
    return runCommand(this.deps, "approveDeviceActionWithWebAuthn", () => {
      const now = this.deps.clock.now();
      const result = this.deps.store.transaction(
        (tx): ApproveDeviceResult => {
          const device = this.requireActiveDevice(tx, verified.device_id);
          const challenge = tx.findApprovalChallenge(
            makeApprovalChallengeId(parsed.challenge_id),
          );
          if (challenge === undefined) {
            throw new AppError("precondition_failed", "批准挑战不存在");
          }
          // NEXT-03：plan_id 命名空间由主体类型决定；邮件批准只能打开邮件挑战。
          if (challenge.subject_kind !== "email_action") {
            throw new AppError("challenge_invalidated", "挑战主体不匹配");
          }
          if (challenge.device_id !== device.device_id) {
            throw new AppError("actor_mismatch");
          }
          // HTTP 路由目标须与挑战绑定一致；不解引用目标，也不改变旧二参调用。
          if (expectedPlanId !== undefined && challenge.plan_id !== expectedPlanId) {
            throw new AppError("precondition_failed", "批准挑战与目标计划不匹配");
          }
          const problem = approvalChallengeProblem(challenge, now);
          if (problem === "consumed") {
            throw new AppError("challenge_consumed");
          }
          if (problem === "invalidated") {
            throw new AppError("challenge_invalidated");
          }
          if (problem === "expired") {
            throw new AppError("challenge_expired");
          }
          if (parsed.expected_revision !== challenge.plan_revision) {
            throw new AppError("revision_conflict");
          }
          const plan = tx.findActionPlan(makePlanId(challenge.plan_id));
          if (plan === undefined) {
            throw new AppError("precondition_failed", "行动计划不存在");
          }
          expectRevision(plan.revision, challenge.plan_revision);
          this.assertDraftBindingCurrentForApproval(tx, plan);
          const storedDigest = tx.getObject(
            challenge.challenge_digest_ref,
          ).content;
          const nonce = tx.getObject(plan.approval_nonce_ref).content;
          const payloadDigest = tx.getObject(plan.payload_digest_ref).content;
          const recomputed = approvalChallengeDigest({
            subject_kind: "email_action",
            device_id: device.device_id,
            plan_id: plan.plan_id,
            plan_revision: challenge.plan_revision,
            account_subject_ref: plan.account_subject_ref,
            payload_digest: payloadDigest,
            nonce,
            expires_at: challenge.expires_at,
            origin: PAIRED_DEVICE_ORIGIN,
          });
          if (
            recomputed !== storedDigest ||
            !refEqual(plan.account_subject_ref, challenge.account_subject_ref)
          ) {
            throw new AppError("challenge_invalidated", "挑战绑定已变化");
          }
          const credentialRef = verifyMobileApprovalCredential(tx, device, parsed, storedDigest, now, {
            verifier: this.webauthnVerifier, origin: this.webauthnOrigin, rpId: this.webauthnRpId,
          }, trusted);

          const approval = approveActionInTransaction(this.deps, tx, {
            planId: plan.plan_id,
            expectedRevision: challenge.plan_revision,
            approver: pairedDeviceApprover(device.device_id),
            deviceId: device.device_id,
            nonce,
            challengeDigest: storedDigest,
            now,
            approvalTtlMs: this.actions.approvalTtl,
          });
          if (approval === "expired") {
            return { kind: "expired" };
          }
          const consumedRevision = advanceRevision(challenge.revision);
          tx.updateApprovalChallenge(
            {
              ...challenge,
              state: "consumed",
              consumed_at: now,
              revision: consumedRevision,
            },
            challenge.revision,
          );
          const touched = touchDeviceVerification(device, now);
          tx.updateDevice(
            { ...touched, credential_ref: credentialRef },
            device.revision,
          );
          appendActivity(
            this.deps,
            tx,
            now,
            event,
            "approval_challenge",
            challenge.challenge_id,
            consumedRevision,
            1,
          );
          this.deps.logger.info(event, {
            entity_kind: "approval_challenge",
            challenge_id: challenge.challenge_id,
            device_id: device.device_id,
            plan_id: plan.plan_id,
            approval_id: approval.approval_id,
            revision: consumedRevision,
          });
          return { kind: "approved", approval };
        },
      );
      if (result.kind === "expired") {
        this.deps.logger.warn("action.expired", {
          entity_kind: "action_plan",
          code: "action_expired",
          count: 1,
        });
        throw new AppError("action_expired");
      }
      return result.approval;
    });
  }

  /**
   * 设备对已批准计划发起一次明确执行。
   *
   * 客户端只提交计划、修订和批准 id；nonce 由 host 从计划台账取用，
   * 不把批准材料或秘密回传给手机。所有派发前检查仍由 ActionsService 执行。
   */
  async dispatchApprovedPlan(
    actor: unknown,
    input: unknown,
  ): Promise<ActionDispatchOutcome> {
    const verified = requirePairedDeviceActor(actor);
    const parsed = parseInput(deviceDispatchApprovedInputSchema, input);
    return runCommandAsync(this.deps, "dispatchDeviceApprovedPlan", async () => {
      const now = this.deps.clock.now();
      const nonce = this.deps.store.read((tx) => {
        this.requireActiveDevice(tx, verified.device_id);
        const plan = tx.findActionPlan(makePlanId(parsed.plan_id));
        if (plan === undefined) {
          throw new AppError("precondition_failed", "行动计划不存在");
        }
        expectRevision(plan.revision, parsed.expected_revision);
        if (plan.execution_state !== "approved") {
          if (
            plan.execution_state === "dispatch_intent" ||
            plan.execution_state === "dispatched" ||
            plan.execution_state === "succeeded" ||
            plan.execution_state === "failed" ||
            plan.execution_state === "unknown"
          ) {
            throw new AppError("action_already_dispatched");
          }
          throw new AppError("precondition_failed", "行动计划尚未批准");
        }
        const approval = tx.findApproval(makeApprovalId(parsed.approval_id));
        if (approval === undefined || approval.plan_id !== plan.plan_id) {
          throw new AppError("precondition_failed", "批准记录不匹配");
        }
        if (approval.device_id !== verified.device_id) {
          throw new AppError("actor_mismatch");
        }
        if (approval.state === "consumed") {
          throw new AppError("approval_consumed");
        }
        if (approval.state !== "issued") {
          throw new AppError("approval_invalidated");
        }
        if (Date.parse(now) >= Date.parse(approval.expires_at)) {
          throw new AppError("approval_expired");
        }
        return tx.getObject(plan.approval_nonce_ref).content;
      });
      return this.actions.dispatch(verified, {
        plan_id: parsed.plan_id,
        expected_revision: parsed.expected_revision,
        approval_id: parsed.approval_id,
        nonce,
      });
    });
  }

  /**
   * NEXT-03：为 social 计划签发设备批准挑战。
   *
   * 挑战绑定 `social_react` 台账、设备、计划 revision、账户主体、载荷摘要、
   * 一次性 nonce、期限与来源。发放挑战不批准、不派发；邮件挑战不能复用。
   */
  requestSocialApprovalChallenge(
    actor: unknown,
    input: unknown,
  ): SocialDeviceApprovalPreview {
    const verified = requirePairedDeviceActor(actor);
    const parsed = parseInput(deviceApprovalChallengeInputSchema, input);
    return runCommand(
      this.deps,
      "requestSocialDeviceApprovalChallenge",
      () => {
        const now = this.deps.clock.now();
        return this.deps.store.transaction((tx) => {
          const device = this.requireActiveDevice(tx, verified.device_id);
          const plan = tx.findSocialReactPlan(makePlanId(parsed.plan_id));
          if (plan === undefined) {
            throw new AppError("precondition_failed", "互动计划不存在");
          }
          if (plan.state !== "prepared" && plan.state !== "approved") {
            throw new AppError("precondition_failed", "互动计划当前不可批准");
          }
          if (Date.parse(now) >= Date.parse(plan.expires_at)) {
            throw new AppError("action_expired");
          }

          // 同一计划同一 revision 的未过期 social 挑战直接复用；
          // 绑定漂移或过期才签发新的，避免手机刷新换掉刚看到的签名目标。
          const reusable = [
            ...tx.listApprovalChallengesForDevice(device.device_id),
          ].find(
            (candidate) =>
              candidate.subject_kind === "social_react" &&
              candidate.plan_id === plan.plan_id &&
              candidate.state === "issued" &&
              candidate.plan_revision === plan.revision &&
              Date.parse(candidate.expires_at) > Date.parse(now) &&
              this.socialChallengeStillBound(tx, plan, candidate),
          );
          if (reusable !== undefined) {
            return this.socialPreviewForChallenge(tx, plan, reusable);
          }

          // 同一设备同一计划的其他待签名 social 挑战失效；不得两个摘要并存。
          for (const previous of tx.listApprovalChallengesForDevice(
            device.device_id,
          )) {
            if (
              previous.subject_kind !== "social_react" ||
              previous.plan_id !== plan.plan_id ||
              previous.state !== "issued"
            ) {
              continue;
            }
            const invalidatedRevision = advanceRevision(previous.revision);
            tx.updateApprovalChallenge(
              {
                ...previous,
                state: "invalidated",
                invalidated_at: now,
                revision: invalidatedRevision,
              },
              previous.revision,
            );
            appendActivity(
              this.deps,
              tx,
              now,
              "device.challenge_invalidated",
              "approval_challenge",
              previous.challenge_id,
              invalidatedRevision,
              1,
            );
          }

          tx.ensureApprovalChallengeCapacity(now);
          const existingNonce = plan.approval?.nonce_ref;
          const nonceRef =
            existingNonce !== undefined &&
            plan.approval !== undefined &&
            isEmbeddedApprovalNonceAvailable(tx, plan.approval)
              ? existingNonce
              : issueEmbeddedApprovalNonce(this.deps, tx, now);
          const nonce = tx.getObject(nonceRef).content;
          // social 计划的载荷摘要内联在计划中；挑战仍保存独立对象引用。
          const payloadDigestRef = insertBrokerObject(
            this.deps,
            tx,
            "action_digest",
            plan.payload_digest,
            "derived-restricted",
            now,
          );
          const expiresAt = new Date(
            Math.min(
              Date.parse(now) + this.challengeTtlMs,
              Date.parse(plan.expires_at),
            ),
          ).toISOString();
          const digest = approvalChallengeDigest({
            subject_kind: "social_react",
            device_id: device.device_id,
            plan_id: plan.plan_id,
            plan_revision: plan.revision,
            account_subject_ref: plan.account_subject_ref,
            payload_digest: plan.payload_digest,
            nonce,
            expires_at: expiresAt,
            origin: PAIRED_DEVICE_ORIGIN,
          });
          const digestRef = insertBrokerObject(
            this.deps,
            tx,
            "approval_challenge",
            digest,
            "derived-restricted",
            now,
          );
          const challengeId = makeApprovalChallengeId(
            this.deps.ids.next("challenge"),
          );
          tx.insertApprovalChallenge({
            challenge_id: challengeId,
            revision: 1,
            subject_kind: "social_react",
            device_id: device.device_id,
            plan_id: plan.plan_id,
            plan_revision: plan.revision,
            account_subject_ref: plan.account_subject_ref,
            payload_digest_ref: payloadDigestRef,
            nonce_ref: nonceRef,
            challenge_digest_ref: digestRef,
            state: "issued",
            issued_at: now,
            expires_at: expiresAt,
          });
          appendActivity(
            this.deps,
            tx,
            now,
            "device.challenge_issued",
            "approval_challenge",
            challengeId,
            1,
            1,
          );
          this.deps.logger.info("device.challenge_issued", {
            entity_kind: "approval_challenge",
            challenge_id: challengeId,
            device_id: device.device_id,
            plan_id: plan.plan_id,
            revision: plan.revision,
          });

          return {
            challenge_id: challengeId,
            subject_kind: "social_react" as const,
            plan_id: plan.plan_id,
            plan_revision: plan.revision,
            challenge_digest: digest,
            expires_at: expiresAt,
            origin: PAIRED_DEVICE_ORIGIN,
            effect: MOBILE_APPROVAL_EFFECT,
            dispatch_requires_separate_request: true as const,
            view: this.socialApprovalView(plan),
          };
        });
      },
    );
  }

  /**
   * NEXT-03：设备签名 social 挑战并签发批准。
   *
   * 挑战消费与批准签发在同一事务内提交；只签发计划批准，不派发。
   */
  approveSocialPlan(
    actor: unknown,
    input: unknown,
  ): SocialDeviceApprovalResult {
    const verified = requirePairedDeviceActor(actor);
    const parsed = parseInput(deviceApproveInputSchema, input);
    return runCommand(this.deps, "approveDeviceSocialPlan", () => {
      const now = this.deps.clock.now();
      const result = this.deps.store.transaction(
        (tx): ApproveSocialResult => {
          const device = this.requireActiveDevice(tx, verified.device_id);
          const opened = this.openSocialChallenge(
            tx,
            device,
            makeApprovalChallengeId(parsed.challenge_id),
            parsed.expected_revision,
            now,
            parsed.assertion_id,
          );
          const credential = this.loadCredential(tx, device);
          if (
            credential.device_id !== device.device_id ||
            credential.credential_id !== parsed.credential_id
          ) {
            throw new AppError("assertion_invalid", "设备凭据不匹配");
          }
          if (
            parsed.origin !== PAIRED_DEVICE_ORIGIN ||
            credential.origin !== PAIRED_DEVICE_ORIGIN
          ) {
            throw new AppError("origin_mismatch");
          }
          if (
            device.node_id === undefined ||
            parsed.node_id !== device.node_id ||
            credential.node_id !== device.node_id
          ) {
            throw new AppError("node_mismatch");
          }
          if (!parsed.user_verification) {
            throw new AppError("assertion_invalid", "缺少用户验证");
          }
          if (
            !this.authenticator.verifyAssertion({
              credential,
              challenge_digest: opened.storedDigest,
              origin: parsed.origin,
              node_id: parsed.node_id,
              user_verification: parsed.user_verification,
              signature: parsed.signature,
            })
          ) {
            throw new AppError("assertion_invalid");
          }

          const approved = this.requireSocial().approveInTransaction(tx, {
            planId: opened.plan.plan_id,
            expectedRevision: opened.challenge.plan_revision,
            approver: pairedDeviceApprover(device.device_id),
            nonceRef: opened.challenge.nonce_ref,
            now,
          });
          if (approved === "expired") {
            return { kind: "expired" };
          }
          const approval = approved.approval;
          // 已由其他主体批准时幂等短路会返回原批准；设备不能冒领该批准。
          if (
            approval === undefined ||
            approval.approver?.device_id !== device.device_id
          ) {
            throw new AppError("actor_mismatch", "互动计划已由其他主体批准");
          }
          if (approval.expires_at === undefined) {
            throw new AppError("internal_error", "互动批准缺少期限");
          }

          const consumedRevision = advanceRevision(opened.challenge.revision);
          tx.updateApprovalChallenge(
            {
              ...opened.challenge,
              state: "consumed",
              consumed_at: now,
              assertion_id: parsed.assertion_id,
              revision: consumedRevision,
            },
            opened.challenge.revision,
          );
          const touched = touchDeviceVerification(device, now);
          tx.updateDevice(touched, device.revision);
          appendActivity(
            this.deps,
            tx,
            now,
            "device.approved",
            "approval_challenge",
            opened.challenge.challenge_id,
            consumedRevision,
            1,
          );
          this.deps.logger.info("device.approved", {
            entity_kind: "approval_challenge",
            challenge_id: opened.challenge.challenge_id,
            device_id: device.device_id,
            plan_id: approved.plan_id,
            revision: consumedRevision,
          });
          return {
            kind: "approved",
            result: {
              plan_id: approved.plan_id,
              revision: approved.revision,
              approved_at: approval.approved_at,
              expires_at: approval.expires_at,
              approver_device_id: device.device_id,
            },
          };
        },
      );
      if (result.kind === "expired") {
        this.deps.logger.warn("action.expired", {
          entity_kind: "action_plan",
          code: "action_expired",
          count: 1,
        });
        throw new AppError("action_expired");
      }
      return result.result;
    });
  }

  /** NEXT-03：真实 WebAuthn 断言批准 social 计划；私钥仍留在认证器。 */
  approveSocialPlanWithWebAuthn(
    actor: unknown,
    input: unknown,
    expectedPlanId?: string,
    trusted?: TailscaleApprovalSession,
  ): SocialDeviceApprovalResult {
    const verified = requirePairedDeviceActor(actor);
    const parsed = parseMobileApproval(input, trusted);
    const event = trusted === undefined ? "device.webauthn_approved" : "device.approved";
    return runCommand(
      this.deps,
      "approveDeviceSocialPlanWithWebAuthn",
      () => {
        const now = this.deps.clock.now();
        const result = this.deps.store.transaction(
          (tx): ApproveSocialResult => {
            const device = this.requireActiveDevice(tx, verified.device_id);
            const opened = this.openSocialChallenge(
              tx,
              device,
              makeApprovalChallengeId(parsed.challenge_id),
              parsed.expected_revision,
              now,
            );
            // helper 只读；路由绑定不匹配必须在验签及任何写入前失败。
            if (expectedPlanId !== undefined && opened.challenge.plan_id !== expectedPlanId) {
              throw new AppError("precondition_failed", "批准挑战与目标计划不匹配");
            }
            const credentialRef = verifyMobileApprovalCredential(tx, device, parsed, opened.storedDigest, now, {
              verifier: this.webauthnVerifier, origin: this.webauthnOrigin, rpId: this.webauthnRpId,
            }, trusted);

            const approved = this.requireSocial().approveInTransaction(tx, {
              planId: opened.plan.plan_id,
              expectedRevision: opened.challenge.plan_revision,
              approver: pairedDeviceApprover(device.device_id),
              nonceRef: opened.challenge.nonce_ref,
              now,
            });
            if (approved === "expired") {
              return { kind: "expired" };
            }
            const approval = approved.approval;
            if (
              approval === undefined ||
              approval.approver?.device_id !== device.device_id
            ) {
              throw new AppError("actor_mismatch", "互动计划已由其他主体批准");
            }
            if (approval.expires_at === undefined) {
              throw new AppError("internal_error", "互动批准缺少期限");
            }
            const consumedRevision = advanceRevision(opened.challenge.revision);
            tx.updateApprovalChallenge(
              {
                ...opened.challenge,
                state: "consumed",
                consumed_at: now,
                revision: consumedRevision,
              },
              opened.challenge.revision,
            );
            const touched = touchDeviceVerification(device, now);
            tx.updateDevice(
              { ...touched, credential_ref: credentialRef },
              device.revision,
            );
            appendActivity(
              this.deps,
              tx,
              now,
              event,
              "approval_challenge",
              opened.challenge.challenge_id,
              consumedRevision,
              1,
            );
            this.deps.logger.info(event, {
              entity_kind: "approval_challenge",
              challenge_id: opened.challenge.challenge_id,
              device_id: device.device_id,
              plan_id: approved.plan_id,
              revision: consumedRevision,
            });
            return {
              kind: "approved",
              result: {
                plan_id: approved.plan_id,
                revision: approved.revision,
                approved_at: approval.approved_at,
                expires_at: approval.expires_at,
                approver_device_id: device.device_id,
              },
            };
          },
        );
        if (result.kind === "expired") {
          this.deps.logger.warn("action.expired", {
            entity_kind: "action_plan",
            code: "action_expired",
            count: 1,
          });
          throw new AppError("action_expired");
        }
        return result.result;
      },
    );
  }

  /**
   * NEXT-03：设备对已批准的 social 计划发起一次明确执行。
   *
   * 客户端只提交计划与修订；批准人、nonce、摘要、账户与统一复核仍由
   * social 台账在账户锁内与派发意图事务内重新检查。
   */
  async dispatchApprovedSocialPlan(
    actor: unknown,
    input: unknown,
  ): Promise<SocialReactDispatchOutcome> {
    const verified = requirePairedDeviceActor(actor);
    const parsed = parseInput(deviceSocialDispatchInputSchema, input);
    return runCommandAsync(
      this.deps,
      "dispatchDeviceApprovedSocialPlan",
      async () => {
        const now = this.deps.clock.now();
        this.deps.store.read((tx) => {
          this.requireActiveDevice(tx, verified.device_id);
          const plan = tx.findSocialReactPlan(makePlanId(parsed.plan_id));
          if (plan === undefined) {
            throw new AppError("precondition_failed", "互动计划不存在");
          }
          expectRevision(plan.revision, parsed.expected_revision);
          if (plan.state !== "approved") {
            if (
              plan.state === "succeeded" ||
              plan.state === "failed" ||
              plan.state === "unknown"
            ) {
              throw new AppError("action_already_dispatched");
            }
            throw new AppError("precondition_failed", "互动计划尚未批准");
          }
          const approval = plan.approval;
          if (approval === undefined || approval.approver === undefined) {
            throw new AppError("stale_approval");
          }
          if (approval.consumed_at !== undefined) {
            throw new AppError("approval_consumed");
          }
          if (approval.approver.device_id !== verified.device_id) {
            throw new AppError("actor_mismatch");
          }
          if (
            approval.expires_at === undefined ||
            Date.parse(now) >= Date.parse(approval.expires_at)
          ) {
            throw new AppError("approval_expired");
          }
        });
        return this.requireSocial().dispatch(verified, {
          plan_id: parsed.plan_id,
          expected_revision: parsed.expected_revision,
        });
      },
    );
  }

  /**
   * NEXT-03：为课程提交计划签发设备批准挑战。
   *
   * 挑战绑定 `course_submission` 台账、设备、计划 revision、账户主体、
   * 计划摘要、一次性 nonce、期限与来源。课程计划没有独立期限，挑战期限
   * 只取 host 的挑战 TTL；远端作业窗口由派发前复核失败关闭。
   */
  requestCourseSubmissionApprovalChallenge(
    actor: unknown,
    input: unknown,
  ): CourseSubmissionDeviceApprovalPreview {
    const verified = requirePairedDeviceActor(actor);
    const parsed = parseInput(
      deviceCourseSubmissionChallengeInputSchema,
      input,
    );
    return runCommand(
      this.deps,
      "requestCourseSubmissionDeviceApprovalChallenge",
      () => {
        const now = this.deps.clock.now();
        return this.deps.store.transaction((tx) => {
          const device = this.requireActiveDevice(tx, verified.device_id);
          const plan = tx.findCourseSubmissionPlan(
            makeSubmissionPlanId(parsed.plan_id),
          );
          if (plan === undefined) {
            throw new AppError("precondition_failed", "提交计划不存在");
          }
          if (plan.state !== "prepared" && plan.state !== "approved") {
            throw new AppError("precondition_failed", "提交计划当前不可批准");
          }
          const account = tx.findAccount(plan.account_id);
          if (account === undefined) {
            throw new AppError("precondition_failed", "账户连接不存在");
          }

          // 同一计划同一 revision 的未过期课程挑战直接复用；绑定漂移或
          // 过期才签发新的，避免手机刷新换掉刚看到的签名目标。
          const reusable = [
            ...tx.listApprovalChallengesForDevice(device.device_id),
          ].find(
            (candidate) =>
              candidate.subject_kind === "course_submission" &&
              candidate.plan_id === plan.plan_id &&
              candidate.state === "issued" &&
              candidate.plan_revision === plan.revision &&
              Date.parse(candidate.expires_at) > Date.parse(now) &&
              this.courseChallengeStillBound(tx, plan, candidate),
          );
          if (reusable !== undefined) {
            return this.coursePreviewForChallenge(tx, plan, reusable);
          }

          // 同一设备同一计划的其他待签名课程挑战失效；不得两个摘要并存。
          for (const previous of tx.listApprovalChallengesForDevice(
            device.device_id,
          )) {
            if (
              previous.subject_kind !== "course_submission" ||
              previous.plan_id !== plan.plan_id ||
              previous.state !== "issued"
            ) {
              continue;
            }
            const invalidatedRevision = advanceRevision(previous.revision);
            tx.updateApprovalChallenge(
              {
                ...previous,
                state: "invalidated",
                invalidated_at: now,
                revision: invalidatedRevision,
              },
              previous.revision,
            );
            appendActivity(
              this.deps,
              tx,
              now,
              "device.challenge_invalidated",
              "approval_challenge",
              previous.challenge_id,
              invalidatedRevision,
              1,
            );
          }

          tx.ensureApprovalChallengeCapacity(now);
          const existingNonce = plan.approval?.nonce_ref;
          const nonceRef =
            existingNonce !== undefined &&
            plan.approval !== undefined &&
            isEmbeddedApprovalNonceAvailable(tx, plan.approval)
              ? existingNonce
              : issueEmbeddedApprovalNonce(this.deps, tx, now);
          const nonce = tx.getObject(nonceRef).content;
          // 课程计划的载荷摘要内联在计划中；挑战仍保存独立对象引用。
          const payloadDigestRef = insertBrokerObject(
            this.deps,
            tx,
            "action_digest",
            plan.plan_digest,
            "derived-restricted",
            now,
          );
          const expiresAt = new Date(
            Date.parse(now) + this.challengeTtlMs,
          ).toISOString();
          const digest = approvalChallengeDigest({
            subject_kind: "course_submission",
            device_id: device.device_id,
            plan_id: plan.plan_id,
            plan_revision: plan.revision,
            account_subject_ref: account.subject_ref,
            payload_digest: plan.plan_digest,
            nonce,
            expires_at: expiresAt,
            origin: PAIRED_DEVICE_ORIGIN,
          });
          const digestRef = insertBrokerObject(
            this.deps,
            tx,
            "approval_challenge",
            digest,
            "derived-restricted",
            now,
          );
          const challengeId = makeApprovalChallengeId(
            this.deps.ids.next("challenge"),
          );
          tx.insertApprovalChallenge({
            challenge_id: challengeId,
            revision: 1,
            subject_kind: "course_submission",
            device_id: device.device_id,
            plan_id: plan.plan_id,
            plan_revision: plan.revision,
            account_subject_ref: account.subject_ref,
            payload_digest_ref: payloadDigestRef,
            nonce_ref: nonceRef,
            challenge_digest_ref: digestRef,
            state: "issued",
            issued_at: now,
            expires_at: expiresAt,
          });
          appendActivity(
            this.deps,
            tx,
            now,
            "device.challenge_issued",
            "approval_challenge",
            challengeId,
            1,
            1,
          );
          this.deps.logger.info("device.challenge_issued", {
            entity_kind: "approval_challenge",
            challenge_id: challengeId,
            device_id: device.device_id,
            plan_id: plan.plan_id,
            revision: plan.revision,
          });

          return {
            challenge_id: challengeId,
            subject_kind: "course_submission" as const,
            plan_id: plan.plan_id,
            plan_revision: plan.revision,
            challenge_digest: digest,
            expires_at: expiresAt,
            origin: PAIRED_DEVICE_ORIGIN,
            effect: MOBILE_APPROVAL_EFFECT,
            dispatch_requires_separate_request: true as const,
            view: this.courseSubmissionApprovalView(plan),
          };
        });
      },
    );
  }

  /**
   * NEXT-03：设备签名课程提交挑战并签发批准。
   *
   * 挑战消费与批准签发在同一事务内提交；只签发计划批准，不派发、
   * 不调用连接器、不读取本地文件路径。
   */
  approveCourseSubmissionPlan(
    actor: unknown,
    input: unknown,
  ): CourseSubmissionDeviceApprovalResult {
    const verified = requirePairedDeviceActor(actor);
    const parsed = parseInput(deviceApproveInputSchema, input);
    return runCommand(this.deps, "approveDeviceCourseSubmissionPlan", () => {
      const now = this.deps.clock.now();
      return this.deps.store.transaction((tx) => {
        const device = this.requireActiveDevice(tx, verified.device_id);
        const opened = this.openCourseSubmissionChallenge(
          tx,
          device,
          makeApprovalChallengeId(parsed.challenge_id),
          parsed.expected_revision,
          now,
          parsed.assertion_id,
        );
        const credential = this.loadCredential(tx, device);
        if (
          credential.device_id !== device.device_id ||
          credential.credential_id !== parsed.credential_id
        ) {
          throw new AppError("assertion_invalid", "设备凭据不匹配");
        }
        if (
          parsed.origin !== PAIRED_DEVICE_ORIGIN ||
          credential.origin !== PAIRED_DEVICE_ORIGIN
        ) {
          throw new AppError("origin_mismatch");
        }
        if (
          device.node_id === undefined ||
          parsed.node_id !== device.node_id ||
          credential.node_id !== device.node_id
        ) {
          throw new AppError("node_mismatch");
        }
        if (!parsed.user_verification) {
          throw new AppError("assertion_invalid", "缺少用户验证");
        }
        if (
          !this.authenticator.verifyAssertion({
            credential,
            challenge_digest: opened.storedDigest,
            origin: parsed.origin,
            node_id: parsed.node_id,
            user_verification: parsed.user_verification,
            signature: parsed.signature,
          })
        ) {
          throw new AppError("assertion_invalid");
        }

        const approved = this.requireCourseSubmission().approveInTransaction(
          tx,
          {
            planId: makeSubmissionPlanId(opened.plan.plan_id),
            expectedRevision: opened.challenge.plan_revision,
            approver: pairedDeviceApprover(device.device_id),
            nonceRef: opened.challenge.nonce_ref,
            now,
          },
        );
        const approval = approved.approval;
        // 已由其他主体批准时幂等短路会返回原批准；设备不能冒领该批准。
        if (
          approval === undefined ||
          approval.approver?.device_id !== device.device_id
        ) {
          throw new AppError("actor_mismatch", "提交计划已由其他主体批准");
        }

        const consumedRevision = advanceRevision(opened.challenge.revision);
        tx.updateApprovalChallenge(
          {
            ...opened.challenge,
            state: "consumed",
            consumed_at: now,
            assertion_id: parsed.assertion_id,
            revision: consumedRevision,
          },
          opened.challenge.revision,
        );
        const touched = touchDeviceVerification(device, now);
        tx.updateDevice(touched, device.revision);
        appendActivity(
          this.deps,
          tx,
          now,
          "device.approved",
          "approval_challenge",
          opened.challenge.challenge_id,
          consumedRevision,
          1,
        );
        this.deps.logger.info("device.approved", {
          entity_kind: "approval_challenge",
          challenge_id: opened.challenge.challenge_id,
          device_id: device.device_id,
          plan_id: approved.plan_id,
          revision: consumedRevision,
        });
        return {
          plan_id: approved.plan_id,
          revision: approved.revision,
          approved_at: approval.approved_at,
          expires_at: approval.expires_at,
          approver_device_id: device.device_id,
        };
      });
    });
  }

  /** NEXT-03：真实 WebAuthn 断言批准课程提交计划；私钥仍留在认证器。 */
  approveCourseSubmissionPlanWithWebAuthn(
    actor: unknown,
    input: unknown,
    expectedPlanId?: string,
    trusted?: TailscaleApprovalSession,
  ): CourseSubmissionDeviceApprovalResult {
    const verified = requirePairedDeviceActor(actor);
    const parsed = parseMobileApproval(input, trusted);
    const event = trusted === undefined ? "device.webauthn_approved" : "device.approved";
    return runCommand(
      this.deps,
      "approveDeviceCourseSubmissionPlanWithWebAuthn",
      () => {
        const now = this.deps.clock.now();
        return this.deps.store.transaction((tx) => {
          const device = this.requireActiveDevice(tx, verified.device_id);
          const opened = this.openCourseSubmissionChallenge(
            tx,
            device,
            makeApprovalChallengeId(parsed.challenge_id),
            parsed.expected_revision,
            now,
          );
          // helper 只读；路由绑定不匹配必须在验签及任何写入前失败。
          if (expectedPlanId !== undefined && opened.challenge.plan_id !== expectedPlanId) {
            throw new AppError("precondition_failed", "批准挑战与目标计划不匹配");
          }
          const credentialRef = verifyMobileApprovalCredential(tx, device, parsed, opened.storedDigest, now, {
            verifier: this.webauthnVerifier, origin: this.webauthnOrigin, rpId: this.webauthnRpId,
          }, trusted);

          const approved = this.requireCourseSubmission().approveInTransaction(
            tx,
            {
              planId: makeSubmissionPlanId(opened.plan.plan_id),
              expectedRevision: opened.challenge.plan_revision,
              approver: pairedDeviceApprover(device.device_id),
              nonceRef: opened.challenge.nonce_ref,
              now,
            },
          );
          const approval = approved.approval;
          if (
            approval === undefined ||
            approval.approver?.device_id !== device.device_id
          ) {
            throw new AppError("actor_mismatch", "提交计划已由其他主体批准");
          }
          const consumedRevision = advanceRevision(opened.challenge.revision);
          tx.updateApprovalChallenge(
            {
              ...opened.challenge,
              state: "consumed",
              consumed_at: now,
              revision: consumedRevision,
            },
            opened.challenge.revision,
          );
          const touched = touchDeviceVerification(device, now);
          tx.updateDevice(
            { ...touched, credential_ref: credentialRef },
            device.revision,
          );
          appendActivity(
            this.deps,
            tx,
            now,
            event,
            "approval_challenge",
            opened.challenge.challenge_id,
            consumedRevision,
            1,
          );
          this.deps.logger.info(event, {
            entity_kind: "approval_challenge",
            challenge_id: opened.challenge.challenge_id,
            device_id: device.device_id,
            plan_id: approved.plan_id,
            revision: consumedRevision,
          });
          return {
            plan_id: approved.plan_id,
            revision: approved.revision,
            approved_at: approval.approved_at,
            expires_at: approval.expires_at,
            approver_device_id: device.device_id,
          };
        });
      },
    );
  }

  /**
   * NEXT-03：设备对已批准的课程提交计划发起一次明确执行。
   *
   * 客户端只提交计划与修订；能力门、批准人、nonce、摘要、远端作业/提交
   * 状态与账户主体仍由课程派发服务在账户锁内与意图事务内重新检查。
   */
  async dispatchApprovedCourseSubmissionPlan(
    actor: unknown,
    input: unknown,
  ): Promise<CourseSubmissionDispatch> {
    const verified = requirePairedDeviceActor(actor);
    const parsed = parseInput(deviceCourseSubmissionDispatchInputSchema, input);
    return runCommandAsync(
      this.deps,
      "dispatchDeviceApprovedCourseSubmissionPlan",
      async () => {
        const now = this.deps.clock.now();
        this.deps.store.read((tx) => {
          this.requireActiveDevice(tx, verified.device_id);
          const plan = tx.findCourseSubmissionPlan(
            makeSubmissionPlanId(parsed.plan_id),
          );
          if (plan === undefined) {
            throw new AppError("precondition_failed", "提交计划不存在");
          }
          expectRevision(plan.revision, parsed.expected_revision);
          if (plan.state !== "approved") {
            throw new AppError("precondition_failed", "提交计划尚未批准");
          }
          const approval = plan.approval;
          if (approval === undefined || approval.approver === undefined) {
            throw new AppError("stale_approval");
          }
          if (approval.consumed_at !== undefined) {
            throw new AppError("approval_consumed");
          }
          if (approval.approver.device_id !== verified.device_id) {
            throw new AppError("actor_mismatch");
          }
          if (Date.parse(now) >= Date.parse(approval.expires_at)) {
            throw new AppError("approval_expired");
          }
        });
        return this.requireCourseSubmission().dispatch(verified, {
          plan_id: parsed.plan_id,
          expected_revision: parsed.expected_revision,
        });
      },
    );
  }

  /**
   * NEXT-11：为消息发送计划签发设备批准挑战。
   *
   * 挑战绑定 `message_send` 台账、设备、计划 revision、账户主体、载荷摘要、
   * 一次性 nonce、期限与来源。发放挑战不批准、不派发；其他台账挑战不能复用。
   */
  requestMessageApprovalChallenge(
    actor: unknown,
    input: unknown,
  ): MessageDeviceApprovalPreview {
    const verified = requirePairedDeviceActor(actor);
    const parsed = parseInput(deviceMessageChallengeInputSchema, input);
    return runCommand(
      this.deps,
      "requestMessageDeviceApprovalChallenge",
      () => {
        this.requireMessage();
        const now = this.deps.clock.now();
        return this.deps.store.transaction((tx) => {
          const device = this.requireActiveDevice(tx, verified.device_id);
          const plan = tx.findMessageSendPlan(makePlanId(parsed.plan_id));
          if (plan === undefined) {
            throw new AppError("precondition_failed", "消息计划不存在");
          }
          if (plan.state !== "prepared" && plan.state !== "approved") {
            throw new AppError("precondition_failed", "消息计划当前不可批准");
          }
          if (Date.parse(now) >= Date.parse(plan.expires_at)) {
            throw new AppError("action_expired");
          }

          // 同一计划同一 revision 的未过期消息挑战直接复用；
          // 绑定漂移或过期才签发新的，避免手机刷新换掉刚看到的签名目标。
          const reusable = [
            ...tx.listApprovalChallengesForDevice(device.device_id),
          ].find(
            (candidate) =>
              candidate.subject_kind === "message_send" &&
              candidate.plan_id === plan.plan_id &&
              candidate.state === "issued" &&
              candidate.plan_revision === plan.revision &&
              Date.parse(candidate.expires_at) > Date.parse(now) &&
              this.messageChallengeStillBound(tx, plan, candidate),
          );
          if (reusable !== undefined) {
            return this.messagePreviewForChallenge(tx, plan, reusable);
          }

          // 同一设备同一计划的其他待签名消息挑战失效；不得两个摘要并存。
          for (const previous of tx.listApprovalChallengesForDevice(
            device.device_id,
          )) {
            if (
              previous.subject_kind !== "message_send" ||
              previous.plan_id !== plan.plan_id ||
              previous.state !== "issued"
            ) {
              continue;
            }
            const invalidatedRevision = advanceRevision(previous.revision);
            tx.updateApprovalChallenge(
              {
                ...previous,
                state: "invalidated",
                invalidated_at: now,
                revision: invalidatedRevision,
              },
              previous.revision,
            );
            appendActivity(
              this.deps,
              tx,
              now,
              "device.challenge_invalidated",
              "approval_challenge",
              previous.challenge_id,
              invalidatedRevision,
              1,
            );
          }

          tx.ensureApprovalChallengeCapacity(now);
          const existingNonce = plan.approval?.nonce_ref;
          const nonceRef =
            existingNonce !== undefined &&
            plan.approval !== undefined &&
            isEmbeddedApprovalNonceAvailable(tx, plan.approval)
              ? existingNonce
              : issueEmbeddedApprovalNonce(this.deps, tx, now);
          const nonce = tx.getObject(nonceRef).content;
          // 消息计划的摘要内联在计划中；挑战仍保存独立对象引用。
          const payloadDigestRef = insertBrokerObject(
            this.deps,
            tx,
            "action_digest",
            plan.payload_digest,
            "derived-restricted",
            now,
          );
          const expiresAt = new Date(
            Math.min(
              Date.parse(now) + this.challengeTtlMs,
              Date.parse(plan.expires_at),
            ),
          ).toISOString();
          const digest = approvalChallengeDigest({
            subject_kind: "message_send",
            device_id: device.device_id,
            plan_id: plan.plan_id,
            plan_revision: plan.revision,
            account_subject_ref: plan.account_subject_ref,
            payload_digest: plan.payload_digest,
            nonce,
            expires_at: expiresAt,
            origin: PAIRED_DEVICE_ORIGIN,
          });
          const digestRef = insertBrokerObject(
            this.deps,
            tx,
            "approval_challenge",
            digest,
            "derived-restricted",
            now,
          );
          const challengeId = makeApprovalChallengeId(
            this.deps.ids.next("challenge"),
          );
          tx.insertApprovalChallenge({
            challenge_id: challengeId,
            revision: 1,
            subject_kind: "message_send",
            device_id: device.device_id,
            plan_id: plan.plan_id,
            plan_revision: plan.revision,
            account_subject_ref: plan.account_subject_ref,
            payload_digest_ref: payloadDigestRef,
            nonce_ref: nonceRef,
            challenge_digest_ref: digestRef,
            state: "issued",
            issued_at: now,
            expires_at: expiresAt,
          });
          appendActivity(
            this.deps,
            tx,
            now,
            "device.challenge_issued",
            "approval_challenge",
            challengeId,
            1,
            1,
          );
          this.deps.logger.info("device.challenge_issued", {
            entity_kind: "approval_challenge",
            challenge_id: challengeId,
            device_id: device.device_id,
            plan_id: plan.plan_id,
            revision: plan.revision,
          });

          return {
            challenge_id: challengeId,
            subject_kind: "message_send" as const,
            plan_id: plan.plan_id,
            plan_revision: plan.revision,
            challenge_digest: digest,
            expires_at: expiresAt,
            origin: PAIRED_DEVICE_ORIGIN,
            effect: MOBILE_APPROVAL_EFFECT,
            dispatch_requires_separate_request: true as const,
            view: this.messageApprovalView(tx, plan),
          };
        });
      },
    );
  }

  /**
   * NEXT-11：设备签名消息挑战并签发批准。
   *
   * 挑战消费与批准签发在同一事务内提交；只签发计划批准，不派发。
   */
  approveMessagePlan(actor: unknown, input: unknown): MessageDeviceApprovalResult {
    const verified = requirePairedDeviceActor(actor);
    const parsed = parseInput(deviceApproveInputSchema, input);
    return runCommand(this.deps, "approveDeviceMessagePlan", () => {
      this.requireMessage();
      const now = this.deps.clock.now();
      const result = this.deps.store.transaction(
        (tx): ApproveMessageResult => {
          const device = this.requireActiveDevice(tx, verified.device_id);
          const opened = this.openMessageChallenge(
            tx,
            device,
            makeApprovalChallengeId(parsed.challenge_id),
            parsed.expected_revision,
            now,
            parsed.assertion_id,
          );
          const credential = this.loadCredential(tx, device);
          if (
            credential.device_id !== device.device_id ||
            credential.credential_id !== parsed.credential_id
          ) {
            throw new AppError("assertion_invalid", "设备凭据不匹配");
          }
          if (
            parsed.origin !== PAIRED_DEVICE_ORIGIN ||
            credential.origin !== PAIRED_DEVICE_ORIGIN
          ) {
            throw new AppError("origin_mismatch");
          }
          if (
            device.node_id === undefined ||
            parsed.node_id !== device.node_id ||
            credential.node_id !== device.node_id
          ) {
            throw new AppError("node_mismatch");
          }
          if (!parsed.user_verification) {
            throw new AppError("assertion_invalid", "缺少用户验证");
          }
          if (
            !this.authenticator.verifyAssertion({
              credential,
              challenge_digest: opened.storedDigest,
              origin: parsed.origin,
              node_id: parsed.node_id,
              user_verification: parsed.user_verification,
              signature: parsed.signature,
            })
          ) {
            throw new AppError("assertion_invalid");
          }

          const approved = this.requireMessage().approveInTransaction(tx, {
            planId: opened.plan.plan_id,
            expectedRevision: opened.challenge.plan_revision,
            approver: pairedDeviceApprover(device.device_id),
            nonceRef: opened.challenge.nonce_ref,
            now,
          });
          if (approved === "expired") {
            return { kind: "expired" };
          }
          const approval = approved.approval;
          // 已由其他主体批准时幂等短路会返回原批准；设备不能冒领该批准。
          if (
            approval === undefined ||
            approval.approver?.device_id !== device.device_id
          ) {
            throw new AppError("actor_mismatch", "消息计划已由其他主体批准");
          }
          if (approval.expires_at === undefined) {
            throw new AppError("internal_error", "消息批准缺少期限");
          }

          const consumedRevision = advanceRevision(opened.challenge.revision);
          tx.updateApprovalChallenge(
            {
              ...opened.challenge,
              state: "consumed",
              consumed_at: now,
              assertion_id: parsed.assertion_id,
              revision: consumedRevision,
            },
            opened.challenge.revision,
          );
          const touched = touchDeviceVerification(device, now);
          tx.updateDevice(touched, device.revision);
          appendActivity(
            this.deps,
            tx,
            now,
            "device.approved",
            "approval_challenge",
            opened.challenge.challenge_id,
            consumedRevision,
            1,
          );
          this.deps.logger.info("device.approved", {
            entity_kind: "approval_challenge",
            challenge_id: opened.challenge.challenge_id,
            device_id: device.device_id,
            plan_id: approved.plan_id,
            revision: consumedRevision,
          });
          return {
            kind: "approved",
            result: {
              plan_id: approved.plan_id,
              revision: approved.revision,
              approved_at: approval.approved_at,
              expires_at: approval.expires_at,
              approver_device_id: device.device_id,
            },
          };
        },
      );
      if (result.kind === "expired") {
        this.deps.logger.warn("action.expired", {
          entity_kind: "action_plan",
          code: "action_expired",
          count: 1,
        });
        throw new AppError("action_expired");
      }
      return result.result;
    });
  }

  /** NEXT-11：真实 WebAuthn 断言批准消息计划；私钥仍留在认证器。 */
  approveMessagePlanWithWebAuthn(
    actor: unknown,
    input: unknown,
    expectedPlanId?: string,
    trusted?: TailscaleApprovalSession,
  ): MessageDeviceApprovalResult {
    const verified = requirePairedDeviceActor(actor);
    const parsed = parseMobileApproval(input, trusted);
    const event = trusted === undefined ? "device.webauthn_approved" : "device.approved";
    return runCommand(
      this.deps,
      "approveDeviceMessagePlanWithWebAuthn",
      () => {
        this.requireMessage();
        const now = this.deps.clock.now();
        const result = this.deps.store.transaction(
          (tx): ApproveMessageResult => {
            const device = this.requireActiveDevice(tx, verified.device_id);
            const opened = this.openMessageChallenge(
              tx,
              device,
              makeApprovalChallengeId(parsed.challenge_id),
              parsed.expected_revision,
              now,
            );
            // helper 只读；路由绑定不匹配必须在验签及任何写入前失败。
            if (expectedPlanId !== undefined && opened.challenge.plan_id !== expectedPlanId) {
              throw new AppError("precondition_failed", "批准挑战与目标计划不匹配");
            }
            const credentialRef = verifyMobileApprovalCredential(tx, device, parsed, opened.storedDigest, now, {
              verifier: this.webauthnVerifier, origin: this.webauthnOrigin, rpId: this.webauthnRpId,
            }, trusted);

            const approved = this.requireMessage().approveInTransaction(tx, {
              planId: opened.plan.plan_id,
              expectedRevision: opened.challenge.plan_revision,
              approver: pairedDeviceApprover(device.device_id),
              nonceRef: opened.challenge.nonce_ref,
              now,
            });
            if (approved === "expired") {
              return { kind: "expired" };
            }
            const approval = approved.approval;
            if (
              approval === undefined ||
              approval.approver?.device_id !== device.device_id
            ) {
              throw new AppError("actor_mismatch", "消息计划已由其他主体批准");
            }
            if (approval.expires_at === undefined) {
              throw new AppError("internal_error", "消息批准缺少期限");
            }
            const consumedRevision = advanceRevision(opened.challenge.revision);
            tx.updateApprovalChallenge(
              {
                ...opened.challenge,
                state: "consumed",
                consumed_at: now,
                revision: consumedRevision,
              },
              opened.challenge.revision,
            );
            const touched = touchDeviceVerification(device, now);
            tx.updateDevice(
              { ...touched, credential_ref: credentialRef },
              device.revision,
            );
            appendActivity(
              this.deps,
              tx,
              now,
              event,
              "approval_challenge",
              opened.challenge.challenge_id,
              consumedRevision,
              1,
            );
            this.deps.logger.info(event, {
              entity_kind: "approval_challenge",
              challenge_id: opened.challenge.challenge_id,
              device_id: device.device_id,
              plan_id: approved.plan_id,
              revision: consumedRevision,
            });
            return {
              kind: "approved",
              result: {
                plan_id: approved.plan_id,
                revision: approved.revision,
                approved_at: approval.approved_at,
                expires_at: approval.expires_at,
                approver_device_id: device.device_id,
              },
            };
          },
        );
        if (result.kind === "expired") {
          this.deps.logger.warn("action.expired", {
            entity_kind: "action_plan",
            code: "action_expired",
            count: 1,
          });
          throw new AppError("action_expired");
        }
        return result.result;
      },
    );
  }

  /**
   * NEXT-11：设备对已批准的消息计划发起一次明确执行。
   *
   * 客户端只提交计划与修订；批准人、nonce、摘要、账户与统一复核仍由
   * 消息台账在账户锁内与派发意图事务内重新检查，连接器只调用一次。
   */
  async dispatchApprovedMessagePlan(
    actor: unknown,
    input: unknown,
  ): Promise<MessageSendDispatchOutcome> {
    const verified = requirePairedDeviceActor(actor);
    const parsed = parseInput(deviceMessageDispatchInputSchema, input);
    return runCommandAsync(
      this.deps,
      "dispatchDeviceApprovedMessagePlan",
      async () => {
        this.requireMessage();
        const now = this.deps.clock.now();
        this.deps.store.read((tx) => {
          this.requireActiveDevice(tx, verified.device_id);
          const plan = tx.findMessageSendPlan(makePlanId(parsed.plan_id));
          if (plan === undefined) {
            throw new AppError("precondition_failed", "消息计划不存在");
          }
          expectRevision(plan.revision, parsed.expected_revision);
          if (plan.state !== "approved") {
            if (
              plan.state === "succeeded" ||
              plan.state === "failed" ||
              plan.state === "unknown"
            ) {
              throw new AppError("action_already_dispatched");
            }
            throw new AppError("precondition_failed", "消息计划尚未批准");
          }
          const approval = plan.approval;
          if (approval === undefined || approval.approver === undefined) {
            throw new AppError("stale_approval");
          }
          if (approval.consumed_at !== undefined) {
            throw new AppError("approval_consumed");
          }
          if (approval.approver.device_id !== verified.device_id) {
            throw new AppError("actor_mismatch");
          }
          if (
            approval.expires_at === undefined ||
            Date.parse(now) >= Date.parse(approval.expires_at)
          ) {
            throw new AppError("approval_expired");
          }
        });
        return this.requireMessage().dispatch(verified, {
          plan_id: parsed.plan_id,
          expected_revision: parsed.expected_revision,
        });
      },
    );
  }

  /**
   * NEXT-11：消息计划的手机私密预览。
   *
   * 只读台账；批准摘要只在该计划已批准、且批准属于当前设备、未消费、
   * 未过期时返回。正文只在设备解锁后返回，不进入日志或通知。
   */
  getMessagePlanPreview(
    actor: unknown,
    input: unknown,
  ): MobileMessagePlanPreview {
    const verified = requirePairedDeviceActor(actor);
    const parsed = parseInput(deviceMessageChallengeInputSchema, input);
    return runCommand(this.deps, "getDeviceMessagePlanPreview", () => {
      this.requireMessage();
      const now = this.deps.clock.now();
      return this.deps.store.read((tx) => {
        const device = this.requireActiveDevice(tx, verified.device_id);
        const plan = tx.findMessageSendPlan(makePlanId(parsed.plan_id));
        if (plan === undefined) {
          throw new AppError("precondition_failed", "消息计划不存在");
        }
        const open = [...tx.listApprovalChallengesForDevice(device.device_id)]
          .find(
            (challenge) =>
              challenge.subject_kind === "message_send" &&
              challenge.plan_id === plan.plan_id &&
              challenge.state === "issued" &&
              challenge.plan_revision === plan.revision &&
              Date.parse(challenge.expires_at) > Date.parse(now) &&
              this.messageChallengeStillBound(tx, plan, challenge),
          );
        const approval = plan.approval;
        const usableApproval =
          plan.state === "approved" &&
          approval !== undefined &&
          approval.approver?.device_id === device.device_id &&
          approval.consumed_at === undefined &&
          approval.expires_at !== undefined &&
          Date.parse(approval.expires_at) > Date.parse(now)
            ? approval
            : undefined;
        const approvalExpiresAt = usableApproval?.expires_at;
        const dispatch = tx.findMessageSendDispatchByPlan(plan.plan_id);
        const delivery = tx.findLatestDeliveryBySource(
          "action",
          plan.plan_id,
        );
        const notification = notificationStateOf(delivery);
        const verification = dispatch?.verification ?? "pending";
        return {
          ledger: "message_send" as const,
          plan_id: plan.plan_id,
          revision: plan.revision,
          action_type: messageActionType(plan.canonicalization_version),
          state: plan.state,
          effect: MOBILE_APPROVAL_EFFECT,
          dispatch_requires_separate_request: true as const,
          expires_at: plan.expires_at,
          view: this.messageApprovalView(tx, plan),
          ...(dispatch === undefined
            ? {}
            : {
                receipt: {
                  dispatch_state: dispatch.state,
                  verification,
                  notification,
                  needs_attention:
                    plan.state === "unknown" ||
                    plan.state === "failed" ||
                    dispatch.state === "unknown" ||
                    dispatch.state === "failed" ||
                    dispatch.state === "dispatching" ||
                    verification === "mismatch" ||
                    verification === "unverified" ||
                    verification === "inconclusive" ||
                    notification === "failed" ||
                    notification === "abandoned",
                  updated_at:
                    Date.parse(dispatch.updated_at) > Date.parse(plan.updated_at)
                      ? dispatch.updated_at
                      : plan.updated_at,
                },
              }),
          ...(open === undefined
            ? {}
            : {
                open_challenge: {
                  challenge_id: open.challenge_id,
                  expires_at: open.expires_at,
                },
              }),
          ...(usableApproval === undefined || approvalExpiresAt === undefined
            ? {}
            : {
                approval: {
                  approved_at: usableApproval.approved_at,
                  plan_revision: usableApproval.plan_revision,
                  expires_at: approvalExpiresAt,
                },
              }),
        };
      });
    });
  }

  /** 手机待处理投影：只含安全元数据，不含正文、收件人或附件内容。 */
  listPending(actor: unknown): MobilePendingOverview {
    const verified = requirePairedDeviceActor(actor);
    return runCommand(this.deps, "listDevicePending", () => {
      const now = this.deps.clock.now();
      const items = this.deps.store.read((tx) => {
        const device = this.requireActiveDevice(tx, verified.device_id);
        const challenges = tx.listApprovalChallengesForDevice(device.device_id);
        /** 只返回本设备仍可签名、未过期且绑定当前 revision 的挑战。 */
        const openChallengeId = (
          subjectKind: ApprovalChallenge["subject_kind"],
          planId: string,
          revision: number,
          stillBound: (challenge: ApprovalChallenge) => boolean,
        ): ApprovalChallengeId | undefined =>
          challenges.find(
            (challenge) =>
              challenge.subject_kind === subjectKind &&
              challenge.plan_id === planId &&
              challenge.state === "issued" &&
              challenge.plan_revision === revision &&
              Date.parse(challenge.expires_at) > Date.parse(now) &&
              stillBound(challenge),
          )?.challenge_id;

        const emailItems = tx
          .listActionPlans()
          .flatMap((plan): MobilePendingItem[] => {
            let kind = pendingKindFor(plan.execution_state);
            if (kind === undefined) {
              return [];
            }
            let effectOverride: MobilePendingEffect | undefined;
            // 已批准但批准缺失/过期时需要重新批准；其他主体批准的计划
            // 只能由该主体执行，当前设备不能把它显示为可执行。
            if (kind === "dispatch") {
              const approval = tx.findApprovalByPlan(plan.plan_id);
              if (
                approval === undefined ||
                approval.state !== "issued" ||
                Date.parse(approval.expires_at) <= Date.parse(now)
              ) {
                kind = "approval";
              } else if (approval.device_id !== device.device_id) {
                effectOverride = "none";
              }
            }
            // unknown/in_flight 仍要展示；其余已过期限的计划不应再提供批准。
            const actionable = Date.parse(plan.expires_at) > Date.parse(now);
            if (
              !actionable &&
              plan.execution_state !== "unknown" &&
              plan.execution_state !== "dispatch_intent" &&
              plan.execution_state !== "dispatched"
            ) {
              return [];
            }
            const open = openChallengeId(
              "email_action",
              plan.plan_id,
              plan.revision,
              () => true,
            );
            return [
              buildPendingItem({
                pendingRef: plan.safe_ref,
                ledger: "email_action",
                planId: plan.plan_id,
                actionType: plan.action_type,
                revision: plan.revision,
                state: plan.execution_state,
                kind,
                effect: effectOverride ?? pendingEffectFor(kind),
                expiresAt: plan.expires_at,
                needsAttention:
                  plan.execution_state === "unknown" ||
                  plan.execution_state === "dispatch_intent" ||
                  effectOverride === "none",
                openChallengeId: open,
              }),
            ];
          });

        // 只在对应设备操作接缝已装配时聚合该台账，避免给出打不开的详情页。
        const socialItems =
          this.social === undefined
            ? []
            : tx.listSocialReactPlans().flatMap((plan): MobilePendingItem[] => {
                const open = openChallengeId(
                  "social_react",
                  plan.plan_id,
                  plan.revision,
                  (challenge) =>
                    this.socialChallengeStillBound(tx, plan, challenge),
                );
                const item = socialPendingItem(
                  plan,
                  tx.findSocialReactDispatchByPlan(plan.plan_id),
                  device,
                  now,
                  open,
                );
                return item === undefined ? [] : [item];
              });

        const courseSubmissionItems =
          this.courseSubmission === undefined
            ? []
            : tx
                .listCourseSubmissionPlans()
                .flatMap((plan): MobilePendingItem[] => {
                  const open = openChallengeId(
                    "course_submission",
                    plan.plan_id,
                    plan.revision,
                    (challenge) =>
                      this.courseChallengeStillBound(tx, plan, challenge),
                  );
                  const item = courseSubmissionPendingItem(
                    plan,
                    tx.findCourseSubmissionDispatchByPlan(
                      makeSubmissionPlanId(plan.plan_id),
                    ),
                    device,
                    now,
                    open,
                  );
                  return item === undefined ? [] : [item];
                });

        const messageItems =
          this.message === undefined
            ? []
            : tx.listMessageSendPlans().flatMap((plan): MobilePendingItem[] => {
                const open = openChallengeId(
                  "message_send",
                  plan.plan_id,
                  plan.revision,
                  (challenge) =>
                    this.messageChallengeStillBound(tx, plan, challenge),
                );
                const item = messagePendingItem(
                  plan,
                  tx.findMessageSendDispatchByPlan(plan.plan_id),
                  device,
                  now,
                  open,
                );
                return item === undefined ? [] : [item];
              });

        return [
          ...emailItems,
          ...socialItems,
          ...courseSubmissionItems,
          ...messageItems,
        ].sort((left, right) => {
          const leftExpiry = left.expires_at ?? "";
          const rightExpiry = right.expires_at ?? "";
          if (leftExpiry !== rightExpiry) {
            return leftExpiry.localeCompare(rightExpiry);
          }
          if (left.pending_ref !== right.pending_ref) {
            return left.pending_ref.localeCompare(right.pending_ref);
          }
          return String(left.plan_id).localeCompare(String(right.plan_id));
        });
      });
      // 先验证设备再探测主机；未注入探针时不能默认宣称在线。
      const hostState =
        this.hostReachability === undefined ? "unknown" : this.hostReachability();
      const counts: Record<MobilePendingKind, number> = {
        approval: 0,
        dispatch: 0,
        verification: 0,
        in_flight: 0,
      };
      for (const item of items) {
        counts[item.pending_kind] += 1;
      }
      return {
        host: {
          state: hostState,
          checked_at: now,
          refresh_hint_ms: MOBILE_REFRESH_HINT_MS,
          host_modifications: "none",
          requires_unlock: true,
        },
        items,
        counts,
        generated_at: now,
      };
    });
  }

  /**
   * AUDIT-01：手机 HTTP 会话的每个受保护请求都复查设备当前状态。
   *
   * Cookie 只证明会话曾建立；设备可能在会话有效期内被冻结或吊销。
   * 这里直接读取台账，不依赖尚未接线的会话清理，也不接受客户端自报状态。
   */
  assertSessionDeviceActive(deviceId: string): void {
    this.deps.store.read((tx) =>
      this.requireActiveDevice(tx, makeDeviceId(deviceId)),
    );
  }

  /**
   * AUDIT-45：会话签发时的凭据必须仍是设备当前凭据。
   *
   * 设备换钥后旧 Cookie 只绑定设备 ID，仍能读取私密内容；这里比较凭据引用，
   * 不一致即要求重新登录。旧会话没有记录凭据引用时按不匹配处理。
   */
  assertSessionCredential(deviceId: string, credentialRef?: string): void {
    if (credentialRef === undefined) {
      throw new AppError("unauthenticated");
    }
    const device = this.deps.store.read((tx) =>
      this.requireActiveDevice(tx, makeDeviceId(deviceId)),
    );
    if (
      device.credential_ref === undefined ||
      device.credential_ref.object_id !== credentialRef
    ) {
      throw new AppError("unauthenticated");
    }
  }

  /** 手机 JSON 预览；包含完整私密载荷，仅由已验证设备通道读取。 */
  getPlanPreview(actor: unknown, input: unknown): MobilePlanPreview {
    const verified = requirePairedDeviceActor(actor);
    const parsed = parseInput(deviceActionPageInputSchema, input);
    return runCommand(this.deps, "getDevicePlanPreview", () => {
      const now = this.deps.clock.now();
      return this.deps.store.read((tx) => {
        const device = this.requireActiveDevice(tx, verified.device_id);
        const plan = tx.findActionPlan(makePlanId(parsed.plan_id));
        if (plan === undefined) {
          throw new AppError("precondition_failed", "行动计划不存在");
        }
        const open = [...tx.listApprovalChallengesForDevice(device.device_id)]
          .find(
            (challenge) =>
              challenge.subject_kind === "email_action" &&
              challenge.plan_id === plan.plan_id &&
              challenge.state === "issued" &&
              challenge.plan_revision === plan.revision &&
              Date.parse(challenge.expires_at) > Date.parse(now),
          );
        const approval = tx.findApprovalByPlan(plan.plan_id);
        const usableApproval =
          approval !== undefined &&
          approval.state === "issued" &&
          approval.device_id === device.device_id &&
          Date.parse(approval.expires_at) > Date.parse(now)
            ? approval
            : undefined;
        const draft = this.draftLinkFor(tx, plan);
        return {
          plan_id: plan.plan_id,
          revision: plan.revision,
          action_type: plan.action_type,
          state: plan.execution_state,
          effect: MOBILE_APPROVAL_EFFECT,
          dispatch_requires_separate_request: true,
          expires_at: plan.expires_at,
          view: this.actions.previewInTransaction(tx, plan),
          attachment_summaries: this.attachmentSummaries(plan),
          ...(draft === undefined ? {} : { draft }),
          ...(open === undefined
            ? {}
            : {
                open_challenge: {
                  challenge_id: open.challenge_id,
                  expires_at: open.expires_at,
                },
              }),
          ...(usableApproval === undefined
            ? {}
            : {
                approval: {
                  approval_id: usableApproval.approval_id,
                  plan_revision: usableApproval.plan_revision,
                  expires_at: usableApproval.expires_at,
                },
              }),
        };
      });
    });
  }

  /**
   * NEXT-01 切片 5：把计划的来源草稿绑定解析为可展示状态。
   *
   * 只比较台账中的 revision 与摘要，不读取载荷；草稿被丢弃时返回
   * `missing`，不再暗示可以继续批准旧计划。
   */
  private draftLinkFor(
    tx: DomainTransaction,
    plan: ActionPlan,
  ): MobilePlanDraftLink | undefined {
    const binding = plan.draft_binding;
    if (binding === undefined) {
      return undefined;
    }
    const draft = tx.findEmailDraft(binding.draft_id);
    if (draft === undefined) {
      return {
        draft_id: binding.draft_id,
        plan_draft_revision: binding.draft_revision,
        state: "missing",
      };
    }
    const current =
      draft.revision === binding.draft_revision &&
      draft.payload_digest === binding.draft_payload_digest;
    return {
      draft_id: binding.draft_id,
      plan_draft_revision: binding.draft_revision,
      current_revision: draft.revision,
      state: current ? "current" : "stale",
    };
  }

  /**
   * NEXT-01 切片 5：草稿已修订或丢弃时，旧计划不得再签发挑战或批准。
   *
   * 页面禁用只是体验；这里是接口层的失败关闭。派发阶段仍由
   * `assertDraftStillCurrent` 再核对一次载荷摘要。
   */
  private assertDraftBindingCurrentForApproval(
    tx: DomainTransaction,
    plan: ActionPlan,
  ): void {
    const link = this.draftLinkFor(tx, plan);
    if (link === undefined || link.state === "current") {
      return;
    }
    throw new AppError(
      "payload_digest_mismatch",
      link.state === "missing"
        ? "来源草稿已丢弃，请重新生成计划"
        : "来源草稿已变化，请重新生成计划",
    );
  }

  /**
   * NEXT-03：social 互动计划的手机私密预览。
   *
   * 只读台账；开放挑战复用前重新核对绑定。批准摘要只在该计划已批准、
   * 且批准属于当前设备、未消费、未过期时返回；批准自身记录的是签发时的
   * revision，计划批准后 revision 会前进一格，不能要求两者相等。
   */
  getSocialPlanPreview(actor: unknown, input: unknown): MobileSocialPlanPreview {
    const verified = requirePairedDeviceActor(actor);
    const parsed = parseInput(deviceApprovalChallengeInputSchema, input);
    return runCommand(this.deps, "getDeviceSocialPlanPreview", () => {
      this.requireSocial();
      const now = this.deps.clock.now();
      return this.deps.store.read((tx) => {
        const device = this.requireActiveDevice(tx, verified.device_id);
        const plan = tx.findSocialReactPlan(makePlanId(parsed.plan_id));
        if (plan === undefined) {
          throw new AppError("precondition_failed", "互动计划不存在");
        }
        const open = [...tx.listApprovalChallengesForDevice(device.device_id)]
          .find(
            (challenge) =>
              challenge.subject_kind === "social_react" &&
              challenge.plan_id === plan.plan_id &&
              challenge.state === "issued" &&
              challenge.plan_revision === plan.revision &&
              Date.parse(challenge.expires_at) > Date.parse(now) &&
              this.socialChallengeStillBound(tx, plan, challenge),
          );
        const approval = plan.approval;
        const usableApproval =
          plan.state === "approved" &&
          approval !== undefined &&
          approval.approver?.device_id === device.device_id &&
          approval.consumed_at === undefined &&
          approval.expires_at !== undefined &&
          Date.parse(approval.expires_at) > Date.parse(now)
            ? approval
            : undefined;
        const approvalExpiresAt = usableApproval?.expires_at;
        return {
          ledger: "social_react" as const,
          plan_id: plan.plan_id,
          revision: plan.revision,
          action_type: "social.react" as const,
          state: plan.state,
          effect: MOBILE_APPROVAL_EFFECT,
          dispatch_requires_separate_request: true as const,
          expires_at: plan.expires_at,
          view: this.socialApprovalView(plan),
          ...(open === undefined
            ? {}
            : {
                open_challenge: {
                  challenge_id: open.challenge_id,
                  expires_at: open.expires_at,
                },
              }),
          ...(usableApproval === undefined || approvalExpiresAt === undefined
            ? {}
            : {
                approval: {
                  approved_at: usableApproval.approved_at,
                  plan_revision: usableApproval.plan_revision,
                  expires_at: approvalExpiresAt,
                },
              }),
        };
      });
    });
  }

  /**
   * NEXT-03：课程提交计划的手机私密预览。
   *
   * 课程计划没有独立期限；批准到期时间单独返回。只读台账，开放挑战
   * 复用前重新核对计划摘要、账户主体与 nonce 绑定。
   */
  getCourseSubmissionPlanPreview(
    actor: unknown,
    input: unknown,
  ): MobileCourseSubmissionPlanPreview {
    const verified = requirePairedDeviceActor(actor);
    const parsed = parseInput(
      deviceCourseSubmissionChallengeInputSchema,
      input,
    );
    return runCommand(this.deps, "getDeviceCourseSubmissionPlanPreview", () => {
      this.requireCourseSubmission();
      const now = this.deps.clock.now();
      return this.deps.store.read((tx) => {
        const device = this.requireActiveDevice(tx, verified.device_id);
        const plan = tx.findCourseSubmissionPlan(
          makeSubmissionPlanId(parsed.plan_id),
        );
        if (plan === undefined) {
          throw new AppError("precondition_failed", "提交计划不存在");
        }
        const open = [...tx.listApprovalChallengesForDevice(device.device_id)]
          .find(
            (challenge) =>
              challenge.subject_kind === "course_submission" &&
              challenge.plan_id === plan.plan_id &&
              challenge.state === "issued" &&
              challenge.plan_revision === plan.revision &&
              Date.parse(challenge.expires_at) > Date.parse(now) &&
              this.courseChallengeStillBound(tx, plan, challenge),
          );
        const approval = plan.approval;
        const usableApproval =
          plan.state === "approved" &&
          approval !== undefined &&
          approval.approver?.device_id === device.device_id &&
          approval.consumed_at === undefined &&
          Date.parse(approval.expires_at) > Date.parse(now)
            ? approval
            : undefined;
        const dispatch = tx.findCourseSubmissionDispatchByPlan(
          makeSubmissionPlanId(plan.plan_id),
        );
        return {
          ledger: "course_submission" as const,
          plan_id: plan.plan_id,
          revision: plan.revision,
          action_type:
            plan.mode === "resubmit"
              ? ("course.resubmit" as const)
              : ("course.submit" as const),
          state: plan.state,
          effect: MOBILE_APPROVAL_EFFECT,
          dispatch_requires_separate_request: true as const,
          ...(usableApproval === undefined
            ? {}
            : { approval_expires_at: usableApproval.expires_at }),
          view: this.courseSubmissionApprovalView(plan),
          ...(dispatch === undefined
            ? {}
            : {
                receipt: {
                  dispatch_state: dispatch.state,
                  needs_attention:
                    dispatch.state === "unknown" ||
                    dispatch.state === "failed" ||
                    dispatch.state === "intent_recorded",
                  ...(this.courseSubmission?.reconcile !== undefined &&
                    approval?.approver?.device_id === device.device_id &&
                    courseSubmissionNeedsReconcile(dispatch.state) &&
                    tx.findCourseSubmissionAcknowledgment(makeCourseSubmissionDispatchId(dispatch.dispatch_id)) !== undefined
                    ? { can_reconcile: true as const }
                    : {}),
                  updated_at:
                    Date.parse(dispatch.updated_at) > Date.parse(plan.updated_at)
                      ? dispatch.updated_at
                      : plan.updated_at,
                },
              }),
          ...(open === undefined
            ? {}
            : {
                open_challenge: {
                  challenge_id: open.challenge_id,
                  expires_at: open.expires_at,
                },
              }),
          ...(usableApproval === undefined
            ? {}
            : {
                approval: {
                  approved_at: usableApproval.approved_at,
                  plan_revision: usableApproval.plan_revision,
                  expires_at: usableApproval.expires_at,
                },
              }),
        };
      });
    });
  }

  /**
   * 退回修改：作废尚未派发的计划，并让所有设备上的开放挑战失效。
   *
   * 不做远端撤回，也不自动编辑草稿；来源草稿仍可按正常流程修订并重新生成预览。
   */
  returnForRevision(actor: unknown, input: unknown): MobileReturnResult {
    const verified = requirePairedDeviceActor(actor);
    const parsed = parseInput(deviceReturnForRevisionInputSchema, input);
    return runCommand(this.deps, "returnDeviceActionForRevision", () => {
      const now = this.deps.clock.now();
      return this.deps.store.transaction((tx) => {
        const device = this.requireActiveDevice(tx, verified.device_id);
        const plan = tx.findActionPlan(makePlanId(parsed.plan_id));
        if (plan === undefined) {
          throw new AppError("precondition_failed", "行动计划不存在");
        }
        expectRevision(plan.revision, parsed.expected_revision);
        const cancelled = cancelPlanInTransaction(
          this.deps,
          tx,
          plan,
          parsed.expected_revision,
          now,
        );

        // 本机取消不清理挑战；手机退回必须显式让所有开放挑战失效。
        let invalidated = 0;
        for (const challenge of tx.listApprovalChallengesForPlan(plan.plan_id)) {
          if (challenge.state !== "issued") {
            continue;
          }
          const invalidatedRevision = advanceRevision(challenge.revision);
          tx.updateApprovalChallenge(
            {
              ...challenge,
              state: "invalidated",
              invalidated_at: now,
              revision: invalidatedRevision,
            },
            challenge.revision,
          );
          appendActivity(
            this.deps,
            tx,
            now,
            "device.challenge_invalidated",
            "approval_challenge",
            challenge.challenge_id,
            invalidatedRevision,
            1,
          );
          invalidated += 1;
        }

        appendActivity(
          this.deps,
          tx,
          now,
          "device.returned_for_revision",
          "action_plan",
          cancelled.plan_id,
          cancelled.revision,
          1,
        );
        this.deps.logger.info("device.returned_for_revision", {
          entity_kind: "action_plan",
          plan_id: cancelled.plan_id,
          device_id: device.device_id,
          revision: cancelled.revision,
          count: invalidated,
        });
        return {
          plan_id: cancelled.plan_id,
          revision: cancelled.revision,
          state: "cancelled",
          reason: parsed.reason,
          ...(cancelled.draft_binding === undefined
            ? {}
            : {
                draft_binding: {
                  draft_id: cancelled.draft_binding.draft_id,
                  draft_revision: cancelled.draft_binding.draft_revision,
                },
              }),
          dispatch_calls: 0,
          remote_effects: "none",
        };
      });
    });
  }

  /** 私密完整预览页面；与工作台共用 no-store / CSP 安全头。 */
  getActionPage(actor: unknown, input: unknown): DevicePageResponse {
    const verified = requirePairedDeviceActor(actor);
    const parsed = parseInput(deviceActionPageInputSchema, input);
    return runCommand(this.deps, "getDeviceActionPage", () => {
      const now = this.deps.clock.now();
      return this.deps.store.read((tx) => {
        const device = this.requireActiveDevice(tx, verified.device_id);
        const plan = tx.findActionPlan(makePlanId(parsed.plan_id));
        if (plan === undefined) {
          throw new AppError("precondition_failed", "行动计划不存在");
        }
        // 页面上的签名目标必须对应当前 revision、未过期且仍绑定当前载荷；
        // 本机取消/过期不会清理旧挑战，不能把旧摘要渲染成可签目标。
        const challenge = [...tx.listApprovalChallengesForDevice(device.device_id)]
          .find(
            (candidate) =>
              candidate.subject_kind === "email_action" &&
              candidate.plan_id === plan.plan_id &&
              candidate.state === "issued" &&
              candidate.plan_revision === plan.revision &&
              Date.parse(candidate.expires_at) > Date.parse(now) &&
              this.challengeStillBound(tx, plan, candidate, device.device_id),
          );
        const view = this.actions.previewInTransaction(tx, plan);
        return renderDeviceActionPage(
          view,
          challenge === undefined
            ? undefined
            : {
                challenge_id: challenge.challenge_id,
                challenge_digest: tx.getObject(challenge.challenge_digest_ref)
                  .content,
                expires_at: challenge.expires_at,
              },
        );
      });
    });
  }

  /** 附件字节导出必须显式确认，确认只针对本次附件版本。 */
  downloadAttachment(
    actor: unknown,
    input: unknown,
  ): DeviceAttachmentDownload {
    const verified = requirePairedDeviceActor(actor);
    const parsed = parseInput(deviceAttachmentInputSchema, input);
    return runCommand(this.deps, "downloadDeviceAttachment", () => {
      if (!parsed.confirm) {
        throw new AppError("consent_missing", "附件下载需要显式确认");
      }
      const now = this.deps.clock.now();
      const download = this.deps.store.read((tx) => {
        this.requireActiveDevice(tx, verified.device_id);
        const plan = tx.findActionPlan(makePlanId(parsed.plan_id));
        if (plan === undefined) {
          throw new AppError("precondition_failed", "行动计划不存在");
        }
        const { attachment, content, content_encoding } =
          this.actions.readAttachmentForExport(
          tx,
          plan,
          makeAttachmentId(parsed.attachment_id),
        );
        return {
          planId: plan.plan_id,
          planRevision: plan.revision,
          attachment,
          content,
          content_encoding,
        };
      });
      this.deps.logger.info("device.attachment_exported", {
        entity_kind: "action_plan",
        device_id: verified.device_id,
        plan_id: download.planId,
        attachment_count: 1,
        revision: download.planRevision,
      });
      return {
        attachment_id: download.attachment.attachment_id,
        file_name: download.attachment.file_name,
        content_type: download.attachment.content_type,
        byte_length: download.attachment.byte_length,
        content_digest: download.attachment.content_digest,
        content: download.content,
        content_encoding: download.content_encoding,
        downloaded_at: now,
      };
    });
  }

  /**
   * 主机状态只报告可达性。
   *
   * 明确不返回“已唤醒”之类的结果，也不触碰电源、锁屏、防火墙或端口。
   */
  getHostStatus(actor: unknown): DeviceHostStatus {
    const verified = requirePairedDeviceActor(actor);
    return runCommand(this.deps, "getDeviceHostStatus", () => {
      const now = this.deps.clock.now();
      this.deps.store.read((tx) =>
        this.requireActiveDevice(tx, verified.device_id),
      );
      const state = this.hostReachability?.() ?? "unknown";
      this.deps.logger.info("device.host_status", {
        device_id: verified.device_id,
        state,
      });
      return {
        state,
        requires_unlock: true,
        host_modifications: "none",
        checked_at: now,
      };
    });
  }

  private requireActiveDevice(
    tx: DomainTransaction,
    deviceId: DeviceId,
  ): DeviceRegistration {
    return requireActivePairedDevice(tx.findDevice(deviceId));
  }

  private loadCredential(
    tx: DomainTransaction,
    device: DeviceRegistration,
  ): DeviceCredential {
    if (device.credential_ref === undefined) {
      throw new AppError("device_key_missing");
    }
    let text: string;
    try {
      text = tx.getObject(device.credential_ref).content;
    } catch {
      throw new AppError("device_key_missing", "设备凭据已不可用");
    }
    return parseCredential(text);
  }

  /**
   * 复用前重新核对挑战仍绑定当前计划。
   *
   * 仅比较 plan_revision 不够：摘要对象或 nonce 也可能被替换而 revision 不变。
   */
  private challengeStillBound(
    tx: DomainTransaction,
    plan: ActionPlan,
    challenge: ApprovalChallenge,
    deviceId: DeviceId,
  ): boolean {
    if (challenge.subject_kind !== "email_action") {
      return false;
    }
    if (
      !refEqual(plan.account_subject_ref, challenge.account_subject_ref) ||
      !refEqual(plan.payload_digest_ref, challenge.payload_digest_ref) ||
      !refEqual(plan.approval_nonce_ref, challenge.nonce_ref)
    ) {
      return false;
    }
    const nonce = tx.getObject(plan.approval_nonce_ref).content;
    const payloadDigest = tx.getObject(plan.payload_digest_ref).content;
    const recomputed = approvalChallengeDigest({
      subject_kind: challenge.subject_kind,
      device_id: deviceId,
      plan_id: plan.plan_id,
      plan_revision: plan.revision,
      account_subject_ref: plan.account_subject_ref,
      payload_digest: payloadDigest,
      nonce,
      expires_at: challenge.expires_at,
      origin: PAIRED_DEVICE_ORIGIN,
    });
    return recomputed === tx.getObject(challenge.challenge_digest_ref).content;
  }

  /** social 接缝由组合根显式注入；未装配时拒绝设备操作而不是假装支持。 */
  private requireSocial(): SocialDeviceApprovalPort {
    if (this.social === undefined) {
      throw new AppError(
        "connector_unavailable",
        "social 设备批准未装配",
      );
    }
    return this.social;
  }

  /** 课程提交接缝同样必须由组合根显式注入；缺省时拒绝而不是猜测。 */
  private requireCourseSubmission(): CourseSubmissionDeviceApprovalPort {
    if (this.courseSubmission === undefined) {
      throw new AppError(
        "connector_unavailable",
        "课程提交设备批准未装配",
      );
    }
    return this.courseSubmission;
  }

  /**
   * 读取并复核课程提交挑战：台账类型、设备、状态、revision、绑定一致性。
   *
   * 账户主体不在计划中，必须从当前账户台账读取并与挑战比较；任一漂移
   * 都在验签前失败关闭。
   */
  private openCourseSubmissionChallenge(
    tx: DomainTransaction,
    device: DeviceRegistration,
    challengeId: ApprovalChallengeId,
    expectedRevision: number,
    now: string,
    assertionId?: string,
  ): OpenedCourseSubmissionChallenge {
    const challenge = tx.findApprovalChallenge(challengeId);
    if (challenge === undefined) {
      throw new AppError("precondition_failed", "批准挑战不存在");
    }
    if (challenge.subject_kind !== "course_submission") {
      throw new AppError("challenge_invalidated", "挑战主体不匹配");
    }
    if (challenge.device_id !== device.device_id) {
      throw new AppError("actor_mismatch");
    }
    const problem = approvalChallengeProblem(challenge, now);
    if (problem === "consumed") {
      throw new AppError(
        assertionId !== undefined && challenge.assertion_id === assertionId
          ? "assertion_replayed"
          : "challenge_consumed",
      );
    }
    if (problem === "invalidated") {
      throw new AppError("challenge_invalidated");
    }
    if (problem === "expired") {
      throw new AppError("challenge_expired");
    }
    if (expectedRevision !== challenge.plan_revision) {
      throw new AppError("revision_conflict");
    }

    const plan = tx.findCourseSubmissionPlan(
      makeSubmissionPlanId(challenge.plan_id),
    );
    if (plan === undefined) {
      throw new AppError("precondition_failed", "提交计划不存在");
    }
    expectRevision(plan.revision, challenge.plan_revision);

    const account = tx.findAccount(plan.account_id);
    if (account === undefined) {
      throw new AppError("precondition_failed", "账户连接不存在");
    }
    const storedDigest = tx.getObject(challenge.challenge_digest_ref).content;
    const challengePayloadDigest = tx.getObject(
      challenge.payload_digest_ref,
    ).content;
    const nonce = tx.getObject(challenge.nonce_ref).content;
    // 计划内联摘要与挑战对象都必须仍与签发时一致；任一替换都失败关闭。
    if (
      challengePayloadDigest !== plan.plan_digest ||
      !refEqual(account.subject_ref, challenge.account_subject_ref)
    ) {
      throw new AppError("challenge_invalidated", "挑战绑定已变化");
    }
    const recomputed = approvalChallengeDigest({
      subject_kind: "course_submission",
      device_id: device.device_id,
      plan_id: plan.plan_id,
      plan_revision: challenge.plan_revision,
      account_subject_ref: challenge.account_subject_ref,
      payload_digest: challengePayloadDigest,
      nonce,
      expires_at: challenge.expires_at,
      origin: PAIRED_DEVICE_ORIGIN,
    });
    if (
      recomputed !== storedDigest ||
      !this.courseChallengeStillBound(tx, plan, challenge)
    ) {
      throw new AppError("challenge_invalidated", "挑战摘要不匹配");
    }
    return { challenge, plan, storedDigest };
  }

  /**
   * 课程挑战复用前的只读核对：台账、当前账户主体、计划摘要、nonce 与摘要。
   * 对象不可读时视为已漂移，不尝试猜测或补齐。
   */
  private courseChallengeStillBound(
    tx: DomainTransaction,
    plan: CourseSubmissionPlan,
    challenge: ApprovalChallenge,
  ): boolean {
    if (challenge.subject_kind !== "course_submission") {
      return false;
    }
    const account = tx.findAccount(plan.account_id);
    if (
      account === undefined ||
      !refEqual(account.subject_ref, challenge.account_subject_ref)
    ) {
      return false;
    }
    let payloadDigest: string;
    let nonce: string;
    let storedDigest: string;
    try {
      payloadDigest = tx.getObject(challenge.payload_digest_ref).content;
      nonce = tx.getObject(challenge.nonce_ref).content;
      storedDigest = tx.getObject(challenge.challenge_digest_ref).content;
    } catch {
      return false;
    }
    if (payloadDigest !== plan.plan_digest) {
      return false;
    }
    const recomputed = approvalChallengeDigest({
      subject_kind: "course_submission",
      device_id: challenge.device_id,
      plan_id: plan.plan_id,
      plan_revision: challenge.plan_revision,
      account_subject_ref: challenge.account_subject_ref,
      payload_digest: payloadDigest,
      nonce,
      expires_at: challenge.expires_at,
      origin: PAIRED_DEVICE_ORIGIN,
    });
    return recomputed === storedDigest;
  }

  private coursePreviewForChallenge(
    tx: DomainTransaction,
    plan: CourseSubmissionPlan,
    challenge: ApprovalChallenge,
  ): CourseSubmissionDeviceApprovalPreview {
    return {
      challenge_id: challenge.challenge_id,
      subject_kind: "course_submission",
      plan_id: plan.plan_id,
      plan_revision: challenge.plan_revision,
      challenge_digest: tx.getObject(challenge.challenge_digest_ref).content,
      expires_at: challenge.expires_at,
      origin: PAIRED_DEVICE_ORIGIN,
      effect: MOBILE_APPROVAL_EFFECT,
      dispatch_requires_separate_request: true,
      view: this.courseSubmissionApprovalView(plan),
    };
  }

  /**
   * 设备预览只含确认最终提交所需的计划快照；文件只保留基本名、字节数与
   * 摘要，不含本地路径、远端上传 URL、批准 nonce 或账户主体引用。
   */
  private courseSubmissionApprovalView(
    plan: CourseSubmissionPlan,
  ): CourseSubmissionDeviceApprovalView {
    return {
      plan_id: plan.plan_id,
      revision: plan.revision,
      ...(plan.safe_ref === undefined ? {} : { safe_ref: plan.safe_ref }),
      mode: plan.mode,
      account_id: plan.account_id,
      remote_course_id: plan.remote_course_id,
      remote_assignment_id: plan.remote_assignment_id,
      assignment: plan.assignment,
      baseline: plan.baseline,
      ...(plan.supersedes === undefined
        ? {}
        : { supersedes: plan.supersedes }),
      files: plan.files.map((file) => file.file),
      plan_digest: plan.plan_digest,
      state: plan.state,
    };
  }

  /** 消息发送接缝必须由组合根显式注入；缺省时拒绝而不是猜测。 */
  private requireMessage(): MessageDeviceApprovalPort {
    if (this.message === undefined) {
      throw new AppError(
        "connector_unavailable",
        "消息发送设备批准未装配",
      );
    }
    return this.message;
  }

  /**
   * 读取并复核消息挑战：台账类型、设备、状态、revision、绑定一致性。
   *
   * 任一绑定漂移都在验签前失败关闭；验签由调用方用返回的摘要完成。
   */
  private openMessageChallenge(
    tx: DomainTransaction,
    device: DeviceRegistration,
    challengeId: ApprovalChallengeId,
    expectedRevision: number,
    now: string,
    assertionId?: string,
  ): OpenedMessageChallenge {
    const challenge = tx.findApprovalChallenge(challengeId);
    if (challenge === undefined) {
      throw new AppError("precondition_failed", "批准挑战不存在");
    }
    if (challenge.subject_kind !== "message_send") {
      throw new AppError("challenge_invalidated", "挑战主体不匹配");
    }
    if (challenge.device_id !== device.device_id) {
      throw new AppError("actor_mismatch");
    }
    const problem = approvalChallengeProblem(challenge, now);
    if (problem === "consumed") {
      throw new AppError(
        assertionId !== undefined && challenge.assertion_id === assertionId
          ? "assertion_replayed"
          : "challenge_consumed",
      );
    }
    if (problem === "invalidated") {
      throw new AppError("challenge_invalidated");
    }
    if (problem === "expired") {
      throw new AppError("challenge_expired");
    }
    if (expectedRevision !== challenge.plan_revision) {
      throw new AppError("revision_conflict");
    }

    const plan = tx.findMessageSendPlan(makePlanId(challenge.plan_id));
    if (plan === undefined) {
      throw new AppError("precondition_failed", "消息计划不存在");
    }
    expectRevision(plan.revision, challenge.plan_revision);

    const storedDigest = tx.getObject(challenge.challenge_digest_ref).content;
    const challengePayloadDigest = tx.getObject(
      challenge.payload_digest_ref,
    ).content;
    const nonce = tx.getObject(challenge.nonce_ref).content;
    // 计划内联摘要与挑战对象都必须仍与签发时一致；任一替换都失败关闭。
    if (
      challengePayloadDigest !== plan.payload_digest ||
      !refEqual(plan.account_subject_ref, challenge.account_subject_ref)
    ) {
      throw new AppError("challenge_invalidated", "挑战绑定已变化");
    }
    const recomputed = approvalChallengeDigest({
      subject_kind: "message_send",
      device_id: device.device_id,
      plan_id: plan.plan_id,
      plan_revision: challenge.plan_revision,
      account_subject_ref: challenge.account_subject_ref,
      payload_digest: challengePayloadDigest,
      nonce,
      expires_at: challenge.expires_at,
      origin: PAIRED_DEVICE_ORIGIN,
    });
    if (
      recomputed !== storedDigest ||
      !this.messageChallengeStillBound(tx, plan, challenge)
    ) {
      throw new AppError("challenge_invalidated", "挑战摘要不匹配");
    }
    return { challenge, plan, storedDigest };
  }

  /**
   * 消息挑战复用前的只读核对：台账、账户主体、载荷摘要、nonce 与摘要。
   * 对象不可读时视为已漂移，不尝试猜测或补齐。
   */
  private messageChallengeStillBound(
    tx: DomainTransaction,
    plan: MessageSendPlan,
    challenge: ApprovalChallenge,
  ): boolean {
    if (challenge.subject_kind !== "message_send") {
      return false;
    }
    if (!refEqual(plan.account_subject_ref, challenge.account_subject_ref)) {
      return false;
    }
    let payloadDigest: string;
    let nonce: string;
    let storedDigest: string;
    try {
      payloadDigest = tx.getObject(challenge.payload_digest_ref).content;
      nonce = tx.getObject(challenge.nonce_ref).content;
      storedDigest = tx.getObject(challenge.challenge_digest_ref).content;
    } catch {
      return false;
    }
    if (payloadDigest !== plan.payload_digest) {
      return false;
    }
    const recomputed = approvalChallengeDigest({
      subject_kind: "message_send",
      device_id: challenge.device_id,
      plan_id: plan.plan_id,
      plan_revision: challenge.plan_revision,
      account_subject_ref: challenge.account_subject_ref,
      payload_digest: payloadDigest,
      nonce,
      expires_at: challenge.expires_at,
      origin: PAIRED_DEVICE_ORIGIN,
    });
    return recomputed === storedDigest;
  }

  private messagePreviewForChallenge(
    tx: DomainTransaction,
    plan: MessageSendPlan,
    challenge: ApprovalChallenge,
  ): MessageDeviceApprovalPreview {
    return {
      challenge_id: challenge.challenge_id,
      subject_kind: "message_send",
      plan_id: plan.plan_id,
      plan_revision: challenge.plan_revision,
      challenge_digest: tx.getObject(challenge.challenge_digest_ref).content,
      expires_at: challenge.expires_at,
      origin: PAIRED_DEVICE_ORIGIN,
      effect: MOBILE_APPROVAL_EFFECT,
      dispatch_requires_separate_request: true,
      view: this.messageApprovalView(tx, plan),
    };
  }

  /**
   * 设备预览包含目标会话、回复所指向的原消息与最终正文；不含 nonce、
   * 账户主体引用或载荷对象标识。正文读取前重算摘要，漂移即失败关闭。
   */
  private messageApprovalView(
    tx: DomainTransaction,
    plan: MessageSendPlan,
  ): MessageDeviceApprovalView {
    const { parsed: { payload } } = verifyMessagePayloadTx(tx, plan);
    return {
      plan_id: plan.plan_id,
      revision: plan.revision,
      safe_ref: plan.safe_ref,
      platform: plan.platform,
      target: plan.target,
      visibility: plan.visibility,
      ...(payload.kind === "message.reply"
        ? { in_reply_to_message_id: payload.in_reply_to_message_id }
        : {}),
      body: payload.body,
      payload_digest: plan.payload_digest,
      state: plan.state,
      expires_at: plan.expires_at,
    };
  }

  /**
   * 读取并复核 social 挑战：台账类型、设备、状态、revision、绑定一致性。
   *
   * 任一绑定漂移都在验签前失败关闭；验签由调用方用返回的摘要完成。
   */
  private openSocialChallenge(
    tx: DomainTransaction,
    device: DeviceRegistration,
    challengeId: ApprovalChallengeId,
    expectedRevision: number,
    now: string,
    assertionId?: string,
  ): OpenedSocialChallenge {
    const challenge = tx.findApprovalChallenge(challengeId);
    if (challenge === undefined) {
      throw new AppError("precondition_failed", "批准挑战不存在");
    }
    if (challenge.subject_kind !== "social_react") {
      throw new AppError("challenge_invalidated", "挑战主体不匹配");
    }
    if (challenge.device_id !== device.device_id) {
      throw new AppError("actor_mismatch");
    }
    const problem = approvalChallengeProblem(challenge, now);
    if (problem === "consumed") {
      throw new AppError(
        assertionId !== undefined && challenge.assertion_id === assertionId
          ? "assertion_replayed"
          : "challenge_consumed",
      );
    }
    if (problem === "invalidated") {
      throw new AppError("challenge_invalidated");
    }
    if (problem === "expired") {
      throw new AppError("challenge_expired");
    }
    if (expectedRevision !== challenge.plan_revision) {
      throw new AppError("revision_conflict");
    }

    const plan = tx.findSocialReactPlan(makePlanId(challenge.plan_id));
    if (plan === undefined) {
      throw new AppError("precondition_failed", "互动计划不存在");
    }
    expectRevision(plan.revision, challenge.plan_revision);

    const storedDigest = tx.getObject(challenge.challenge_digest_ref).content;
    const challengePayloadDigest = tx.getObject(
      challenge.payload_digest_ref,
    ).content;
    const nonce = tx.getObject(challenge.nonce_ref).content;
    // 计划内联摘要与挑战对象都必须仍与签发时一致；任一替换都失败关闭。
    if (
      challengePayloadDigest !== plan.payload_digest ||
      !refEqual(plan.account_subject_ref, challenge.account_subject_ref)
    ) {
      throw new AppError("challenge_invalidated", "挑战绑定已变化");
    }
    const recomputed = approvalChallengeDigest({
      subject_kind: "social_react",
      device_id: device.device_id,
      plan_id: plan.plan_id,
      plan_revision: challenge.plan_revision,
      account_subject_ref: challenge.account_subject_ref,
      payload_digest: challengePayloadDigest,
      nonce,
      expires_at: challenge.expires_at,
      origin: PAIRED_DEVICE_ORIGIN,
    });
    if (
      recomputed !== storedDigest ||
      !this.socialChallengeStillBound(tx, plan, challenge)
    ) {
      throw new AppError("challenge_invalidated", "挑战摘要不匹配");
    }
    return { challenge, plan, storedDigest };
  }

  /**
   * social 挑战复用前的只读核对：台账、账户主体、载荷摘要、nonce 与摘要。
   * 对象不可读时视为已漂移，不尝试猜测或补齐。
   */
  private socialChallengeStillBound(
    tx: DomainTransaction,
    plan: SocialReactPlan,
    challenge: ApprovalChallenge,
  ): boolean {
    if (challenge.subject_kind !== "social_react") {
      return false;
    }
    if (!refEqual(plan.account_subject_ref, challenge.account_subject_ref)) {
      return false;
    }
    let payloadDigest: string;
    let nonce: string;
    let storedDigest: string;
    try {
      payloadDigest = tx.getObject(challenge.payload_digest_ref).content;
      nonce = tx.getObject(challenge.nonce_ref).content;
      storedDigest = tx.getObject(challenge.challenge_digest_ref).content;
    } catch {
      return false;
    }
    if (payloadDigest !== plan.payload_digest) {
      return false;
    }
    const recomputed = approvalChallengeDigest({
      subject_kind: "social_react",
      device_id: challenge.device_id,
      plan_id: plan.plan_id,
      plan_revision: challenge.plan_revision,
      account_subject_ref: challenge.account_subject_ref,
      payload_digest: payloadDigest,
      nonce,
      expires_at: challenge.expires_at,
      origin: PAIRED_DEVICE_ORIGIN,
    });
    return recomputed === storedDigest;
  }

  private socialPreviewForChallenge(
    tx: DomainTransaction,
    plan: SocialReactPlan,
    challenge: ApprovalChallenge,
  ): SocialDeviceApprovalPreview {
    return {
      challenge_id: challenge.challenge_id,
      subject_kind: "social_react",
      plan_id: plan.plan_id,
      plan_revision: challenge.plan_revision,
      challenge_digest: tx.getObject(challenge.challenge_digest_ref).content,
      expires_at: challenge.expires_at,
      origin: PAIRED_DEVICE_ORIGIN,
      effect: MOBILE_APPROVAL_EFFECT,
      dispatch_requires_separate_request: true,
      view: this.socialApprovalView(plan),
    };
  }

  /** 设备预览只含确认目标反应所需的计划快照，不含 nonce 或账户主体引用。 */
  private socialApprovalView(
    plan: SocialReactPlan,
  ): SocialDeviceApprovalView {
    return {
      plan_id: plan.plan_id,
      revision: plan.revision,
      safe_ref: plan.safe_ref,
      platform: plan.platform,
      target: plan.target,
      visibility: plan.visibility,
      payload: plan.payload,
      payload_digest: plan.payload_digest,
      state: plan.state,
      expires_at: plan.expires_at,
    };
  }

  private previewForChallenge(
    tx: DomainTransaction,
    plan: ActionPlan,
    challenge: ApprovalChallenge,
  ): DeviceApprovalPreview {
    return {
      challenge_id: challenge.challenge_id,
      plan_id: plan.plan_id,
      plan_revision: challenge.plan_revision,
      challenge_digest: tx.getObject(challenge.challenge_digest_ref).content,
      expires_at: challenge.expires_at,
      origin: PAIRED_DEVICE_ORIGIN,
      effect: MOBILE_APPROVAL_EFFECT,
      dispatch_requires_separate_request: true,
      view: this.actions.previewInTransaction(tx, plan),
      attachment_summaries: this.attachmentSummaries(plan),
    };
  }

  private attachmentSummaries(
    plan: ActionPlan,
  ): readonly DeviceAttachmentSummary[] {
    return plan.attachments.map((attachment) => ({
      attachment_id: attachment.attachment_id,
      file_name: attachment.file_name,
      content_type: attachment.content_type,
      byte_length: attachment.byte_length,
      content_digest: attachment.content_digest,
    }));
  }
}
