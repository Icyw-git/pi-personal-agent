/**
 * 飞书模拟通知通道（L0）。
 *
 * 只接收安全模板参数，并据此生成不含批准按钮的安全卡片。
 * 任何多余字段、未知模板或非本地收件人一律返回 sink_denied，
 * 且不会被记录为已投递；模拟器中的“批准”按钮在受理层被拒绝。
 *
 * R10 增加 `suggestion_ready`：只含建议不透明引用、类型与待处理计数，
 * 深链指向私密工作台的建议分区，不携带标题、正文或账户。
 *
 * NEXT-07 切片 3 增加 `inbound_failure`：只含死信状态与总数，深链指向
 * 私密工作台的入站失败页，不含事件身份、来源或正文。
 */

import {
  ACTION_EXECUTION_STATES,
  ACTION_NOTIFICATION_LEDGERS,
  ACTION_VERIFICATION_STATES,
  type ActionResultTemplateArgs,
  type ActionExecutionState,
  type ActionNotificationLedger,
  type ActionVerificationState,
  type LegacyActionResultTemplateArgs,
} from "../../contracts/action.js";
import { SUGGESTION_KINDS, type SuggestionKind } from "../../contracts/entities.js";
import {
  LOCAL_REVIEW_DEEP_LINK,
  LOCAL_REVIEW_DIGEST_TEMPLATE_ID,
  LOCAL_REVIEW_PERIODS,
  localReviewWebPath,
  type LocalReviewPeriod,
} from "../../contracts/review.js";
import type { FeishuSafeCard } from "../../contracts/feishu.js";
import { ENTITY_PREFIXES, isEntityId } from "../../contracts/ids.js";
import { mobileEmailLedgerPagePath } from "../../contracts/mobileHttp.js";
import type {
  NotificationChannel,
  NotificationDeliveryResult,
  SafeNotification,
} from "../../ports/notificationChannel.js";
import { FakeNotificationChannel, type FakeDeliveryStep } from "./fakeNotificationChannel.js";

const ALLOWED_NOTIFICATION_KEYS = [
  "delivery_id",
  "recipient",
  "template_id",
  "safe_args",
] as const;
const ALLOWED_ACTION_ARG_KEYS = [
  "ledger",
  "action_ref",
  "execution_state",
  "verification",
  "needs_attention",
] as const;
const LEGACY_ACTION_ARG_KEYS = [
  "action_ref",
  "execution_state",
  "verification",
  "needs_attention",
] as const;
const ALLOWED_SUGGESTION_ARG_KEYS = [
  "suggestion_ref",
  "suggestion_kind",
  "open_count",
] as const;
const ALLOWED_DIGEST_ARG_KEYS = [
  "digest_ref",
  "open_count",
  "deadline_count",
  "inbox_count",
  "action_count",
  "account_count",
] as const;
const ALLOWED_INBOUND_FAILURE_ARG_KEYS = [
  "failure_state",
  "dead_letter_count",
  "needs_attention",
] as const;
const ALLOWED_REVIEW_DIGEST_ARG_KEYS = [
  "review_ref",
  "period",
  "commitment_count",
  "inbox_count",
  "action_count",
  "account_count",
  "fact_count",
] as const;
const ACTION_TEMPLATE_ID = "action_result";
const SUGGESTION_TEMPLATE_ID = "suggestion_ready";
const SUGGESTION_DIGEST_TEMPLATE_ID = "suggestion_digest";
const INBOUND_FAILURE_TEMPLATE_ID = "inbound_failure";
const LOCAL_RECIPIENT = "local_workbench";

function hasExactKeys(
  value: unknown,
  allowed: readonly string[],
): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const keys = Object.keys(value);
  return (
    keys.length === allowed.length && keys.every((key) => allowed.includes(key))
  );
}

function isExecutionState(value: unknown): value is ActionExecutionState {
  return (
    typeof value === "string" &&
    (ACTION_EXECUTION_STATES as readonly string[]).includes(value)
  );
}

function isVerification(value: unknown): value is ActionVerificationState {
  return (
    typeof value === "string" &&
    (ACTION_VERIFICATION_STATES as readonly string[]).includes(value)
  );
}

function isNotificationLedger(
  value: unknown,
): value is ActionNotificationLedger {
  return (
    typeof value === "string" &&
    (ACTION_NOTIFICATION_LEDGERS as readonly string[]).includes(value)
  );
}

function hasValidActionResult(
  args: Record<string, unknown>,
  withLedger: boolean,
): boolean {
  if (withLedger && !isNotificationLedger(args.ledger)) {
    return false;
  }
  return (
    typeof args.action_ref === "string" &&
    args.action_ref.length > 0 &&
    args.action_ref.length <= 128 &&
    isExecutionState(args.execution_state) &&
    isVerification(args.verification) &&
    typeof args.needs_attention === "boolean"
  );
}

function isSuggestionKind(value: unknown): value is SuggestionKind {
  return (
    typeof value === "string" &&
    (SUGGESTION_KINDS as readonly string[]).includes(value)
  );
}

function isReviewPeriod(value: unknown): value is LocalReviewPeriod {
  return (
    typeof value === "string" &&
    (LOCAL_REVIEW_PERIODS as readonly string[]).includes(value)
  );
}

/** 运行时复核：端口类型不能阻止调用方塞入额外字段。 */
function isValidNotification(value: SafeNotification): boolean {
  if (!hasExactKeys(value, ALLOWED_NOTIFICATION_KEYS)) {
    return false;
  }
  if (
    typeof value.delivery_id !== "string" ||
    value.delivery_id.length === 0 ||
    value.recipient !== LOCAL_RECIPIENT
  ) {
    return false;
  }
  const args: unknown = value.safe_args;
  if (value.template_id === ACTION_TEMPLATE_ID) {
    if (!hasExactKeys(args, ALLOWED_ACTION_ARG_KEYS)) {
      return hasExactKeys(args, LEGACY_ACTION_ARG_KEYS)
        ? hasValidActionResult(args, false)
        : false;
    }
    return hasValidActionResult(args, true);
  }
  if (value.template_id === SUGGESTION_TEMPLATE_ID) {
    if (!hasExactKeys(args, ALLOWED_SUGGESTION_ARG_KEYS)) {
      return false;
    }
    return (
      typeof args.suggestion_ref === "string" &&
      args.suggestion_ref.length > 0 &&
      args.suggestion_ref.length <= 128 &&
      isSuggestionKind(args.suggestion_kind) &&
      typeof args.open_count === "number" &&
      Number.isInteger(args.open_count) &&
      args.open_count >= 0
    );
  }
  if (value.template_id === SUGGESTION_DIGEST_TEMPLATE_ID) {
    if (!hasExactKeys(args, ALLOWED_DIGEST_ARG_KEYS)) {
      return false;
    }
    return (
      typeof args.digest_ref === "string" &&
      args.digest_ref.length > 0 &&
      args.digest_ref.length <= 160 &&
      ["open_count", "deadline_count", "inbox_count", "action_count", "account_count"].every(
        (key) =>
          typeof args[key] === "number" &&
          Number.isInteger(args[key]) &&
          (args[key] as number) >= 0,
      )
    );
  }
  if (value.template_id === INBOUND_FAILURE_TEMPLATE_ID) {
    if (!hasExactKeys(args, ALLOWED_INBOUND_FAILURE_ARG_KEYS)) {
      return false;
    }
    return (
      args.failure_state === "dead_letter" &&
      typeof args.dead_letter_count === "number" &&
      Number.isInteger(args.dead_letter_count) &&
      args.dead_letter_count >= 1 &&
      args.needs_attention === true
    );
  }
  if (value.template_id === LOCAL_REVIEW_DIGEST_TEMPLATE_ID) {
    if (!hasExactKeys(args, ALLOWED_REVIEW_DIGEST_ARG_KEYS)) {
      return false;
    }
    return (
      typeof args.review_ref === "string" &&
      /^review_[0-9a-f]{32}$/u.test(args.review_ref) &&
      isReviewPeriod(args.period) &&
      ["commitment_count", "inbox_count", "action_count", "account_count", "fact_count"].every(
        (key) =>
          typeof args[key] === "number" &&
          Number.isInteger(args[key]) &&
          (args[key] as number) >= 0,
      )
    );
  }
  return false;
}

function toCard(notification: SafeNotification, mobileOrigin: string | undefined): FeishuSafeCard {
  if (notification.template_id === LOCAL_REVIEW_DIGEST_TEMPLATE_ID) {
    const args = notification.safe_args as {
      review_ref: string;
      period: LocalReviewPeriod;
      commitment_count: number;
      inbox_count: number;
      action_count: number;
      account_count: number;
      fact_count: number;
    };
    return {
      delivery_id: notification.delivery_id,
      template_id: notification.template_id,
      review_ref: args.review_ref,
      period: args.period,
      commitment_count: args.commitment_count,
      inbox_count: args.inbox_count,
      action_count: args.action_count,
      account_count: args.account_count,
      fact_count: args.fact_count,
      deep_link:
        mobileOrigin === undefined
          ? LOCAL_REVIEW_DEEP_LINK
          : new URL(localReviewWebPath(args.period), mobileOrigin).toString(),
      available_actions: ["private_workbench.open"],
    };
  }
  if (notification.template_id === INBOUND_FAILURE_TEMPLATE_ID) {
    const args = notification.safe_args as {
      failure_state: "dead_letter";
      dead_letter_count: number;
      needs_attention: true;
    };
    return {
      delivery_id: notification.delivery_id,
      template_id: notification.template_id,
      failure_state: args.failure_state,
      dead_letter_count: args.dead_letter_count,
      needs_attention: args.needs_attention,
      deep_link: "pi-workbench://inbound-failures",
      available_actions: ["private_workbench.open"],
    };
  }
  if (notification.template_id === SUGGESTION_DIGEST_TEMPLATE_ID) {
    const args = notification.safe_args as {
      digest_ref: string;
      open_count: number;
      deadline_count: number;
      inbox_count: number;
      action_count: number;
      account_count: number;
    };
    return {
      delivery_id: notification.delivery_id,
      template_id: notification.template_id,
      digest_ref: args.digest_ref,
      open_count: args.open_count,
      deadline_count: args.deadline_count,
      inbox_count: args.inbox_count,
      action_count: args.action_count,
      account_count: args.account_count,
      deep_link: "pi-workbench://suggestions",
      available_actions: ["private_workbench.open"],
    };
  }
  if (notification.template_id === SUGGESTION_TEMPLATE_ID) {
    const args = notification.safe_args as {
      suggestion_ref: string;
      suggestion_kind: SuggestionKind;
      open_count: number;
    };
    return {
      delivery_id: notification.delivery_id,
      template_id: notification.template_id,
      suggestion_ref: args.suggestion_ref,
      suggestion_kind: args.suggestion_kind,
      open_count: args.open_count,
      deep_link: "pi-workbench://suggestions",
      available_actions: ["private_workbench.open"],
    };
  }
  const args = notification.safe_args as
    | ActionResultTemplateArgs
    | LegacyActionResultTemplateArgs;
  const ledger = "ledger" in args ? args.ledger : undefined;
  const ref = encodeURIComponent(args.action_ref);
  let deepLink = ledger === undefined
    ? `pi-workbench://action/${ref}`
    : `pi-workbench://ledger/${encodeURIComponent(ledger)}/${ref}`;
  if (ledger === "email_action" && mobileOrigin !== undefined) {
    deepLink = `${mobileOrigin}${mobileEmailLedgerPagePath(args.action_ref)}`;
  }
  return {
    delivery_id: notification.delivery_id,
    template_id: notification.template_id,
    ...(ledger === undefined ? {} : { ledger }),
    action_ref: args.action_ref,
    execution_state: args.execution_state,
    verification: args.verification,
    needs_attention: args.needs_attention,
    deep_link: deepLink,
    available_actions: ["private_workbench.open"],
  };
}

export class FeishuSimulatorChannel
  extends FakeNotificationChannel
  implements NotificationChannel
{
  readonly cards: FeishuSafeCard[] = [];
  private readonly mobileOrigin: string | undefined;

  constructor(steps: readonly FakeDeliveryStep[] = [], options: { readonly mobileOrigin?: string } = {}) {
    super(steps);
    if (options.mobileOrigin !== undefined) {
      const url = URL.parse(options.mobileOrigin);
      if (url?.protocol !== "https:" || url.origin !== options.mobileOrigin) {
        throw new Error("Invalid mobile workbench origin");
      }
    }
    this.mobileOrigin = options.mobileOrigin;
  }

  override async deliver(
    notification: SafeNotification,
  ): Promise<NotificationDeliveryResult> {
    if (!isValidNotification(notification)) {
      return { kind: "failed", code: "sink_denied" };
    }
    const args = notification.safe_args;
    if (this.mobileOrigin !== undefined && notification.template_id === ACTION_TEMPLATE_ID &&
        "ledger" in args && args.ledger === "email_action" &&
        !isEntityId(args.action_ref, ENTITY_PREFIXES.action_ref)) {
      return { kind: "failed", code: "sink_denied" };
    }
    const result = await super.deliver(notification);
    this.cards.push(toCard(notification, this.mobileOrigin));
    return result;
  }
}
