/**
 * NEXT-01 手机网页：待处理、行动详情与登录页。
 *
 * 页面只引用同源脚本 `/mobile/app.js`；脚本内容由 `mobileAppScript.ts`
 * 提供。HTML 本身不含内联脚本、外部资源或私密数据出口之外的新字段。
 * 批准/退回/执行仍由既有 JSON 路由与设备验证完成。
 */

import { MOBILE_COURSE_UPLOAD_PATH, type MobileCourseUploadView } from "./courseUploadDeviceService.js";
import {
  DELEGATION_PROGRESS_LABELS,
  DELEGATION_PROGRESS_PHASES,
  type DelegationSourcePreview,
} from "../contracts/agentDelegation.js";
import type {
  ConversationMessageResource,
  MobileAgentGroupMessageLink,
  ConversationMessageSourcePreview,
} from "../contracts/conversation.js";
import type {
  ActionExecutionState,
  ActionNotificationState,
  ActionVerificationState,
} from "../contracts/action.js";
import type {
  MobileAgentHandoffOption,
  MobileAgentContext,
  MobileAgentModelOption,
  MobileAgentModelSettings,
  MobileAgentConversationSummary,
  MobileAgentRequestView,
  MobileAgentThreadTurnView,
  MobileAgentThreadView,
  MobileCommitmentCandidate,
  MobileCourseSubmissionPlanPreview,
  MobileDraftPreview,
  MobileEmbeddedApproval,
  MobileFactDetail,
  MobileInboxDetail,
  MobileInboxCommitment,
  MobileInboxSummary,
  MobileMessagePlanPreview,
  MobileOpenChallenge,
  MobilePendingItem,
  MobilePendingKind,
  MobilePendingOverview,
  MobilePlanPreview,
  MobileProposalRevisionPhase,
  MobilePublicModelOption,
  MobileSocialPlanPreview,
} from "../contracts/mobile.js";
import { renderMobileMarkdown, renderMobileMarkdownStreaming } from "./mobileMarkdown.js";
import {
  canRetryMobileAgentRequest,
  MAX_PROPOSAL_FEEDBACK_CHARS,
  MOBILE_AGENT_MAX_FILES,
  MOBILE_AGENT_MAX_IMAGES,
  MOBILE_AGENT_REQUEST_MAX_CHARS,
  MOBILE_AGENT_THINKING_LEVELS,
  MOBILE_RETURN_REASONS,
} from "../contracts/mobile.js";
import type { ActionLedgerKind, CrossLedgerMaintenanceView, LedgerAttentionReason, LedgerLinkSummary } from "../contracts/maintenance.js";
import type {
  LocalReviewActionEntry,
  LocalReviewEntry,
  LocalReviewPeriod,
  LocalReviewPurpose,
  LocalReviewSource,
  LocalReviewView,
} from "../contracts/review.js";
import { SUGGESTION_KINDS, SUGGESTION_TIME_BUCKETS, type SuggestionPrompt, type SuggestionPromptDetail } from "../contracts/entities.js";
import type { ProactiveWatchStatus, SuggestionPromptPage, SuggestionPromptQuery } from "./proactiveSuggestionService.js";
import {
  PERSONAL_AGENT_CAPABILITY_CATEGORIES,
  type PersonalAgentCapabilitiesView,
  type PersonalAgentCapability,
} from "./personalAgentCapabilitiesService.js";
import type {
  ImprovementCandidateDetail,
  ImprovementCandidateListView,
} from "../contracts/improvement.js";
import type {
  ExtensionActivationListView,
  ExtensionPinnedTaskListView,
  ExtensionRecoveryView,
} from "../contracts/extensionActivation.js";
import type { ExtensionAcceptanceListView } from "../contracts/extensionAcceptance.js";
import type {
  ExtensionChangeDetail,
  ExtensionChangeListView,
} from "../contracts/extensionChange.js";
import type { EmailVariantListView } from "../contracts/emailVariant.js";
import type { CloudDraftListView } from "../contracts/cloudDraft.js";
import type { CloudDraftObservation, MobileCloudDraftCreateLink, MobileCloudDraftCreateView } from "../contracts/cloudDraftCreate.js";
import type { MobileAgentDocumentSource } from "../contracts/cloudDocument.js";
import { mobileCloudDraftCreatePath } from "../contracts/mobileHttp.js";
import type {
  MessageSendDispatchState,
  MessageSendPlanState,
} from "../contracts/message.js";
import type {
  CourseSubmissionDispatchState,
  CourseSubmissionPlanState,
} from "../contracts/course.js";
import {
  WORKBENCH_SAFE_HEADERS,
  escapeHtml,
  layout,
} from "./workbenchPage.js";
import { MOBILE_APP_SCRIPT_SRI, MOBILE_CONTEXT_STATUS_LABELS, MOBILE_INLINE_PLAN_VIEWS, MOBILE_PROPOSAL_REVISION_STAGES, MOBILE_PROPOSAL_STEP_LABELS, MOBILE_WATCH_STATUS_LABELS } from "./mobileAppScript.js";
import { MOBILE_WORKSPACE_STYLE } from "./mobileWorkspaceStyle.js";
import { MOBILE_WEB_APP_HEAD_TAGS } from "./mobileWebApp.js";
import type { MobileAgentFileView } from "../contracts/mobile.js";
import { TABLE_PREVIEW_COLUMNS, type TablePreviewWindow } from "../contracts/tablePreview.js";
import type { OfficeSection, OfficeSectionInput, WorksheetPosition, WorksheetPreview } from "../ports/privateOfficeReader.js";
import type { PrivatePdfResult } from "../ports/privatePdfReader.js";
import type { PrivateArchiveListing } from "../ports/privateArchiveReader.js";
import {
  previousDelimitedRow,
  type DelimitedPreview,
  type DelimitedPreviewPosition,
} from "./mobileDelimitedPreview.js";
import { readStoredEmail } from "./storedEmail.js";
import { truncateDisplayText } from "./displayText.js";
import { calendarProposalTime, proactivePreparationText } from "./proactivePreparation.js";
import { canPreviewMobileArchiveEntry, mobileAgentFileMimeType, mobileAgentPreviewKind } from "./mobileAgentAttachments.js";
import type { PrivateTextEncoding } from "./privateTextWindow.js";

/** 手机页面允许加载同源脚本并发起同源请求；其余仍失败关闭。 */
export const MOBILE_APP_HEADERS: Readonly<Record<string, string>> = Object.freeze({
  ...WORKBENCH_SAFE_HEADERS,
  "Content-Security-Policy":
    "default-src 'none'; script-src 'self'; connect-src 'self'; img-src 'self'; media-src 'self'; manifest-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
});

export const MOBILE_FILE_PREVIEW_HEADERS: Readonly<Record<string, string>> = Object.freeze({
  ...MOBILE_APP_HEADERS,
  "Content-Security-Policy": MOBILE_APP_HEADERS["Content-Security-Policy"]!
    .replace("form-action 'none'", "form-action 'self'"),
});

type Meta = readonly [name: string, content: string];
const MOBILE_STATUS = '<p id="pi-status" class="meta" role="status"></p>';

function agentContextLine(context: MobileAgentContext | undefined): string {
  const state = context?.compaction === undefined ? "" : MOBILE_CONTEXT_STATUS_LABELS[context.compaction];
  const usage = context?.percent === undefined ? "" : `上下文 · 约 ${context.percent}% 已用`;
  const text = context?.compaction === "running" ? state : [usage, state].filter(Boolean).join(" · ");
  return `<p id="pi-agent-context" class="meta" role="status"${text ? "" : " hidden"}>${escapeHtml(text)}</p>`;
}

const PROACTIVE_TIME_LABELS: Readonly<
  Record<SuggestionPrompt["time_bucket"], string>
> = Object.freeze({
  today: "今天",
  next_3_days: "未来三天",
  later: "之后",
  attention: "需要跟进",
});

const PROACTIVE_KIND_LABELS: Readonly<
  Record<SuggestionPrompt["kind"], string>
> = Object.freeze({
  deadline_due: "临近截止",
  waiting_followup: "等待回复",
  inbox_review: "待整理",
  action_attention: "执行核对",
  account_health: "账户异常",
  calendar_upcoming: "临近日程",
  improvement_health: "健康检查",
});

const THINKING_LEVEL_LABELS: Readonly<
  Record<(typeof MOBILE_AGENT_THINKING_LEVELS)[number], string>
> = Object.freeze({
  off: "关闭",
  minimal: "极简",
  low: "低",
  medium: "中",
  high: "高",
  xhigh: "极高",
  max: "最高",
});

const ACCOUNT_STATE_LABELS: Readonly<Record<string, string>> = Object.freeze({
  unconnected: "未连接",
  authenticating: "认证中",
  verified: "已验证",
  active: "可用",
  paused: "已暂停",
  expired: "已过期",
  revoked: "已撤销",
});

const PERSONAL_AGENT_CAPABILITY_CATEGORY_LABELS: Readonly<
  Record<(typeof PERSONAL_AGENT_CAPABILITY_CATEGORIES)[number], string>
> = Object.freeze({
  conversation: "对话与上下文",
  personal_data: "个人资料",
  productivity: "内容与媒体",
  external_actions: "对外操作",
  extensions: "扩展能力",
  automation: "主动工作",
});

const PERSONAL_AGENT_CAPABILITY_STATUS_LABELS: Readonly<
  Record<PersonalAgentCapability["status"], string>
> = Object.freeze({
  available: "可用",
  not_configured: "未配置",
  disabled: "需处理",
});

const ACCOUNT_HEALTH_LABELS: Readonly<Record<string, string>> = Object.freeze({
  healthy: "正常",
  degraded: "受限",
  needs_reauth: "需要重新认证",
  unknown: "未知",
});

interface MobileReviewPreset {
  readonly label: string;
  readonly period: LocalReviewPeriod;
  readonly sources: readonly LocalReviewSource[];
  readonly purpose: LocalReviewPurpose;
}

const MOBILE_REVIEW_ALL_SOURCES: readonly LocalReviewSource[] = Object.freeze([
  "commitments",
  "inbox",
  "actions",
  "accounts",
  "facts",
]);

/**
 * NEXT-06 切片 3：页面只提供固定预设链接，不接受任意时间窗或临时扩大来源；
 * 每个链接都是一次显式选择，服务端仍逐项校验。
 */
const MOBILE_REVIEW_DAILY_TRIAGE: MobileReviewPreset = Object.freeze({
  label: "每日 · 承诺与收集",
  period: "daily",
  sources: Object.freeze(["commitments", "inbox"] as const),
  purpose: "triage",
});

const MOBILE_REVIEW_PRESETS: readonly MobileReviewPreset[] = Object.freeze([
  MOBILE_REVIEW_DAILY_TRIAGE,
  {
    label: "每日 · 全部来源",
    period: "daily",
    sources: MOBILE_REVIEW_ALL_SOURCES,
    purpose: "triage",
  },
  {
    label: "每周 · 全部来源",
    period: "weekly",
    sources: MOBILE_REVIEW_ALL_SOURCES,
    purpose: "triage",
  },
]);

const MOBILE_REVIEW_SOURCE_LABELS: Readonly<
  Record<LocalReviewSource, string>
> = Object.freeze({
  commitments: "事务",
  inbox: "收集箱",
  actions: "执行回执",
  accounts: "账户",
  facts: "记忆事实",
});

const MOBILE_REVIEW_PERIOD_LABELS: Readonly<
  Record<LocalReviewPeriod, string>
> = Object.freeze({
  daily: "每日回顾",
  weekly: "每周回顾",
});

const MOBILE_REVIEW_PURPOSE_LABELS: Readonly<
  Record<LocalReviewPurpose, string>
> = Object.freeze({
  triage: "整理",
  semantic_summary: "摘要",
  commitment_tracking: "事务跟踪",
  context_use: "当前上下文",
  context_retain: "长期记忆",
  reconcile: "结果核对",
  notification: "通知",
  diagnostics: "诊断",
});

const MOBILE_REVIEW_AUTOMATION_LABELS: Readonly<Record<string, string>> =
  Object.freeze({
    enabled: "已启用",
    paused: "已暂停",
    disabled: "已停用",
    unregistered: "未登记",
  });

const MOBILE_REVIEW_NOTIFICATION_LABELS: Readonly<Record<string, string>> =
  Object.freeze({
    immediate: "即时提醒",
    digest: "每日摘要",
    off: "只在工作台显示",
  });

const MOBILE_REVIEW_DELIVERY_LABELS: Readonly<Record<string, string>> =
  Object.freeze({
    pending: "待投递",
    delivering: "投递中",
    retry_wait: "等待重试",
    delivered: "已送达",
    failed: "投递失败",
    abandoned: "已放弃投递",
  });

const MOBILE_REVIEW_REASON_LABELS: Readonly<Record<string, string>> =
  Object.freeze({
    updated: "有新更新",
    due: "已到期",
    updated_and_due: "有新更新且已到期",
  });

const MOBILE_REVIEW_INBOX_STATE_LABELS: Readonly<Record<string, string>> =
  Object.freeze({
    received: "待整理",
    triaging: "整理中",
    needs_review: "候选待确认",
    accepted: "候选待确认",
    converted: "已转为事务",
    dismissed: "已忽略",
    deferred: "稍后整理",
    archived: "已归档",
    failed: "需要重新整理",
  });

const MOBILE_REVIEW_SOURCE_TRUST_LABELS: Readonly<Record<string, string>> =
  Object.freeze({
    user_explicit: "用户明确提供",
    host_verified: "宿主已核验",
    external_untrusted: "外部内容，尚未信任",
    inferred: "由内容推断",
    unknown: "来源可信度未知",
  });

const MOBILE_REVIEW_VERIFICATION_LABELS: Readonly<Record<string, string>> =
  Object.freeze({
    pending: "待核验",
    unverified: "未核验",
    inconclusive: "暂无法核验",
    mismatch: "核验结果不一致",
    verified: "已核验",
  });

const MOBILE_REVIEW_ACTION_TYPE_LABELS: Readonly<Record<string, string>> =
  Object.freeze({
    "email.send": "发送邮件",
    "social.react": "平台互动",
    "course.upload": "上传课程文件",
    "course.submit": "提交作业",
    "course.resubmit": "重新提交作业",
    "message.send": "发送消息",
    "message.reply": "回复消息",
  });

function reviewHref(preset: MobileReviewPreset): string {
  const params = new URLSearchParams();
  params.set("period", preset.period);
  for (const source of preset.sources) {
    params.append("sources", source);
  }
  params.set("purpose", preset.purpose);
  return `/mobile/review/page?${params.toString()}`;
}

function mobileReviewCountLabel(
  source: LocalReviewSource,
  key: string,
): string {
  switch (source) {
    case "commitments":
      return mobileLabel(COMMITMENT_STATE_LABELS, key);
    case "inbox":
      return mobileLabel(MOBILE_REVIEW_INBOX_STATE_LABELS, key);
    case "actions":
      return mobileLabel(ACTION_STATES, key);
    case "accounts":
      return mobileLabel(ACCOUNT_STATE_LABELS, key);
    case "facts":
      return mobileLabel(FACT_STATE_LABELS, key);
  }
}

function describeMobileReviewEntry(entry: LocalReviewEntry): string {
  switch (entry.kind) {
    case "commitments": {
      const due =
        entry.due_at === undefined
          ? ""
          : ` · 截止 ${deadline(entry.due_at)}${entry.overdue ? "（已逾期）" : ""}`;
      return `${escapeHtml(
        mobileLabel(COMMITMENT_STATE_LABELS, entry.state),
      )} · ${escapeHtml(entry.label)}${due} · ${escapeHtml(
        mobileLabel(MOBILE_REVIEW_REASON_LABELS, entry.reason),
      )}`;
    }
    case "inbox":
      return `${escapeHtml(
        mobileLabel(MOBILE_REVIEW_INBOX_STATE_LABELS, entry.state),
      )} · ${escapeHtml(entry.preview)} · 来自 ${escapeHtml(
        displayLabel(SOURCE_KIND_LABELS, entry.source_kind),
      )} · ${escapeHtml(
        mobileLabel(MOBILE_REVIEW_SOURCE_TRUST_LABELS, entry.source_trust),
      )}`;
    case "actions":
      return `${escapeHtml(
        mobileLabel(MOBILE_REVIEW_ACTION_TYPE_LABELS, entry.action_type),
      )} · ${escapeHtml(
        mobileLabel(ACTION_STATES, entry.execution_state),
      )} · ${escapeHtml(
        mobileLabel(MOBILE_REVIEW_VERIFICATION_LABELS, entry.verification),
      )}${entry.needs_attention ? " · 需要关注" : ""}`;
    case "accounts":
      return `账户 ${escapeHtml(entry.account_id)} · ${escapeHtml(
        mobileLabel(ACCOUNT_STATE_LABELS, entry.state),
      )} · 健康${escapeHtml(
        mobileLabel(ACCOUNT_HEALTH_LABELS, entry.health),
      )}`;
    case "facts":
      return `${escapeHtml(
        mobileLabel(FACT_KIND_LABELS, entry.fact_kind),
      )} · ${escapeHtml(
        mobileLabel(FACT_STATE_LABELS, entry.state),
      )} · 第 ${entry.generation} 版`;
  }
}

function pageMetaTags(metas: readonly Meta[]): string {
  return metas
    .map(
      ([name, content]) =>
        `<meta name="${escapeHtml(name)}" content="${escapeHtml(content)}">`,
    )
    .join("\n");
}

function mobileMainContent(page: string, body: string): string {
  return page === "plan" || page === "agent" ? body : `${MOBILE_STATUS}\n${body}`;
}

function mobilePageUpdate(title: string, page: string, metas: readonly Meta[], body: string): string {
  return `<head><title>${escapeHtml(title)}</title>${pageMetaTags(metas)}</head><body data-page="${escapeHtml(page)}"><main>${mobileMainContent(page, body)}</main></body>`;
}

export function renderMobilePcFileUnavailablePage(requestId: string): string {
  const href = `/mobile/agent/${encodeURIComponent(requestId)}/page`;
  return appLayout("电脑原件暂不可用", "agent", [], [
    '<header class="mobile-header"><h1>电脑原件暂不可用</h1></header>',
    '<section class="mobile-card"><p>文件可能已更新或移走。回到原对话后，可以请 Pi 重新查找。</p>',
    `<a class="mobile-primary mobile-link" data-agent-navigation="return" href="${href}">返回原对话</a></section>`,
  ].join("\n"));
}

function appLayout(
  title: string,
  page: string,
  metas: readonly Meta[],
  body: string,
): string {
  const tags = pageMetaTags(metas);
  const html = layout(title, mobileMainContent(page, body));
  const workspace =
    page === "home" ||
    page === "inbox" ||
    Object.hasOwn(MOBILE_INLINE_PLAN_VIEWS, page) ||
    page === "ledger" ||
    page === "agent" ||
    page === "agent-history" ||
    page === "documents" ||
    page === "conversations" ||
    page === "review" ||
    page === "settings";
  return html
    .replace("<body>", `<body data-page="${escapeHtml(page)}"${workspace ? ' class="mobile-workspace"' : ""}>`)
    .replace(
      "</head>",
      `<meta name="viewport" content="width=device-width, initial-scale=1">\n${MOBILE_WEB_APP_HEAD_TAGS}\n${workspace ? `<style>${MOBILE_WORKSPACE_STYLE}</style>\n` : ""}${tags}\n<script src="/mobile/app.js" integrity="${MOBILE_APP_SCRIPT_SRI}" defer></script>\n</head>`,
    );
}

/** 不同台账使用各自的计划命名空间，首页链接不能一律指向邮件路由。 */
function pendingHref(item: MobilePendingItem): string {
  const planId = encodeURIComponent(item.plan_id);
  switch (item.ledger) {
    case "email_action":
      return `/mobile/plans/${planId}/page`;
    case "social_react":
      return `/mobile/social/plans/${planId}/page`;
    case "course_submission":
      return `/mobile/course-submission/plans/${planId}/page`;
    case "message_send":
      return `/mobile/message/plans/${planId}/page`;
  }
}

function inlinePlanNavigation(ledger: ActionLedgerKind): string {
  const page = Object.entries(MOBILE_INLINE_PLAN_VIEWS).find(([, view]) => view.ledger === ledger)?.[0];
  return page === undefined ? "" : ` data-agent-navigation data-workbench-page="${page}"`;
}

const LEDGER_LABELS: Record<ActionLedgerKind, string> = {
  email_action: "发送邮件", social_react: "平台互动", course_upload: "上传课程文件",
  course_submission: "提交作业", message_send: "发送消息",
};

const PENDING_LABELS: Record<MobilePendingKind, string> = {
  approval: "待批准", dispatch: "待执行", verification: "待核验", in_flight: "处理中",
};

function inboxStateLabel(item: MobileInboxSummary): string {
  if (item.linked_commitment_state === "candidate") return "候选待确认";
  if (
    item.linked_commitment_state === "confirmed" ||
    item.linked_commitment_state === "active" ||
    item.linked_commitment_state === "waiting"
  ) {
    return "事务已确认";
  }
  switch (item.state) {
    case "failed":
      return "需要重新整理";
    case "deferred":
      return "稍后整理";
    case "needs_review":
    case "accepted":
      return "候选待确认";
    case "received":
      return "待整理";
    case "triaging":
      return "整理中";
    case "converted":
      return "已转为事务";
    case "dismissed":
      return "已忽略";
    case "archived":
      return "已归档";
  }
}

const COMMITMENT_KIND_LABELS: Readonly<
  Record<MobileInboxCommitment["kind"], string>
> = Object.freeze({
  obligation: "待办事务",
  coursework: "课程任务",
  project: "项目事项",
  waiting_for: "等待回复",
  personal: "个人事项",
});

const COMMITMENT_STATE_LABELS: Readonly<
  Record<MobileInboxCommitment["state"], string>
> = Object.freeze({
  candidate: "候选待确认",
  confirmed: "已确认",
  active: "进行中",
  waiting: "等待中",
  completed: "已完成",
  cancelled: "已取消",
  dismissed: "已忽略",
});

const AGENT_STATE_LABELS: Record<MobileAgentConversationSummary["state"], string> = {
  accepted: "已发送",
  queued: "排队中",
  running: "正在处理",
  settled: "已完成",
  failed: "处理失败",
  cancelled: "已停止",
  interrupted: "已中断",
  needs_review: "需要重新发送",
};

const EMAIL_STATES: Record<ActionExecutionState, string> = {
  prepared: "待批准", awaiting_approval: "待批准", approved: "已批准，待发送",
  dispatch_intent: "发送处理中", dispatched: "已提交发送请求", succeeded: "发送请求已受理",
  failed: "发送失败", unknown: "发送结果待核验", cancelled: "已取消", expired: "已过期",
};

const ACTION_STATES: Record<ActionExecutionState, string> = {
  prepared: "待批准", awaiting_approval: "待批准", approved: "已批准，待执行",
  dispatch_intent: "执行处理中", dispatched: "已提交执行请求", succeeded: "已完成",
  failed: "执行失败", unknown: "执行结果待核验", cancelled: "已取消", expired: "已过期",
};

const VERIFICATION_LABELS: Record<ActionVerificationState, string> = {
  pending: "待核验", unverified: "执行结果未核验", inconclusive: "暂无法核验",
  mismatch: "核验结果不一致", verified: "已核验",
};

const MESSAGE_STATES: Record<MessageSendPlanState, string> = {
  prepared: "待批准", approved: "已批准，待发送", succeeded: "发送请求已受理",
  failed: "发送失败", unknown: "发送结果待核验", cancelled: "已取消", expired: "已过期",
};

const MESSAGE_DISPATCH_STATES: Record<MessageSendDispatchState, string> = {
  dispatching: "发送处理中", succeeded: "发送请求已结算",
  failed: "发送失败", unknown: "发送结果待核验",
};

const COURSE_SUBMISSION_STATES: Record<CourseSubmissionPlanState, string> = {
  prepared: "待批准", approved: "已批准，待提交", discarded: "已放弃",
};

const COURSE_SUBMISSION_DISPATCH_STATES: Record<
  CourseSubmissionDispatchState,
  string
> = {
  intent_recorded: "提交请求已记录，结果待结算",
  succeeded: "提交已核验",
  failed: "提交失败",
  unknown: "提交结果待核验",
};

const NOTIFICATION_LABELS: Readonly<
  Record<ActionNotificationState | "not_applicable", string>
> = Object.freeze({
  pending: "待投递",
  delivered: "已送达",
  failed: "投递失败",
  abandoned: "已停止投递",
  not_applicable: "不适用",
});

const ATTENTION_LABELS: Record<LedgerAttentionReason, string> = {
  unknown_result: "执行结果尚未确认", failed_result: "执行失败", intent_unsettled: "执行尚未结算",
  verification_mismatch: "核验结果不一致", verification_unverified: "结果未核验",
  verification_inconclusive: "暂无法核验结果", notification_failed: "通知投递失败",
};

const RETURN_LABELS: Record<(typeof MOBILE_RETURN_REASONS)[number], string> = {
  content: "内容要修改", recipient: "收件人要修改", attachment: "附件要修改",
  timing: "发送时机不合适", defer: "稍后处理",
};

function actionLabel(ledger: ActionLedgerKind, actionType: string): string {
  if (actionType === "message.reply") return "回复消息";
  if (actionType === "course.resubmit") return "重新提交作业";
  return LEDGER_LABELS[ledger];
}

const deadlineFormat = new Intl.DateTimeFormat("zh-CN", {
  dateStyle: "short", timeStyle: "short", timeZone: "Asia/Shanghai", hourCycle: "h23",
});

function deadline(iso: string): string {
  return `<time datetime="${escapeHtml(iso)}">${escapeHtml(deadlineFormat.format(new Date(iso)))}（北京时间）</time>`;
}

function embeddedApprovalSummary(
  approval: MobileEmbeddedApproval | undefined,
): string {
  return approval === undefined
    ? "<p>当前没有本设备可用的批准；批准后仍需单独执行方案。</p>"
    : `<p>已在本设备批准，可在 ${deadline(approval.expires_at)} 前执行方案一次。</p>`;
}

function embeddedApprovalTechnicalLines(
  approval: MobileEmbeddedApproval | undefined,
): readonly string[] {
  return approval === undefined
    ? []
    : [
        `批准计划修订 ${approval.plan_revision}`,
        `批准签发 ${approval.approved_at}`,
        `批准到期 ${approval.expires_at}`,
      ];
}

const VISIBILITY_LABELS: Readonly<Record<string, string>> = Object.freeze({
  private: "仅自己",
  restricted: "受限范围",
  public: "公开",
  friends: "好友可见",
});

const PLATFORM_LABELS: Readonly<Record<string, string>> = Object.freeze({
  "feishu-im": "飞书",
  "fake-message": "合成消息平台",
  "fake-social": "合成互动平台",
  "real-social": "社交平台",
});

const CONVERSATION_KIND_LABELS: Readonly<Record<string, string>> =
  Object.freeze({
    conversation: "会话",
    group: "群聊",
    direct: "单聊",
    p2p: "单聊",
  });

const SOCIAL_OBJECT_KIND_LABELS: Readonly<Record<string, string>> =
  Object.freeze({ post: "帖子" });

const SOCIAL_REACTION_LABELS: Readonly<Record<string, string>> =
  Object.freeze({ like: "点赞", dislike: "点踩" });

const SOCIAL_REACTION_STATE_LABELS: Readonly<Record<string, string>> =
  Object.freeze({ present: "添加", absent: "取消", toggle: "切换" });

const COMMITMENT_LINK_STATE_LABELS: Readonly<Record<string, string>> =
  Object.freeze({
    current: "一致",
    changed: "已变化",
    missing: "已删除",
  });

const SOURCE_KIND_LABELS: Readonly<Record<string, string>> = Object.freeze({
  local_input: "本地记录",
  email: "邮件",
  document: "云文档",
  course: "课程",
  message: "消息",
  social: "社交动态",
  user_confirmed: "用户确认",
  system: "系统",
  model_inferred: "Pi 整理",
});

function displayLabel<T extends string>(
  labels: Readonly<Partial<Record<T, string>>>,
  value: T,
): string {
  return labels[value] ?? value;
}

function agentConversationLine(request: MobileAgentConversationSummary): string {
  const href = `/mobile/agent/${encodeURIComponent(request.request_id)}/page`;
  const stateLabel = request.forgotten === true
    ? "已清除"
    : AGENT_STATE_LABELS[request.state];
  return [
    '<li class="mobile-card mobile-item"><a class="mobile-item-link" data-agent-navigation href="' + escapeHtml(href) + '">',
    `<div class="mobile-row"><h3>${escapeHtml(request.label)}</h3>`,
    `<span class="mobile-state">${stateLabel}</span>`,
    '<span class="mobile-chevron" aria-hidden="true">›</span></div>',
    `<p class="meta">${request.forgotten ? "" : `${request.turn_count} 轮 · `}最近发送于 ${deadline(request.created_at)}</p>`,
    "</a></li>",
  ].join("");
}

function inboxLine(item: MobileInboxSummary): string {
  const href = `/mobile/inbox/${encodeURIComponent(item.inbox_item_id)}/page`;
  const source = displayLabel(SOURCE_KIND_LABELS, item.source_kind);
  return [
    `<li class="mobile-card mobile-item"><a class="mobile-item-link" href="${escapeHtml(href)}">`,
    '<div class="mobile-row"><h3>' + source + "整理</h3>",
    `<span class="mobile-state">${inboxStateLabel(item)}</span>`,
    '<span class="mobile-chevron" aria-hidden="true">›</span></div>',
    `<p class="meta">更新于 ${deadline(item.updated_at)}</p>`,
    "</a></li>",
  ].join("");
}

function itemLine(item: MobilePendingItem): string {
  const expires = item.expires_at === undefined ? "" : `<p class="meta">有效至 ${deadline(item.expires_at)}</p>`;
  return [
    `<li class="mobile-card mobile-item"><a class="mobile-item-link"${inlinePlanNavigation(item.ledger)} href="${escapeHtml(pendingHref(item))}"><div class="mobile-row">`,
    `<h3>${actionLabel(item.ledger, item.action_type)}</h3>`,
    `<span class="mobile-state">${PENDING_LABELS[item.pending_kind]}</span><span class="mobile-chevron" aria-hidden="true">›</span></div>`,
    `${expires}</a></li>`,
  ].join("\n");
}

function proposalCard(prompt: SuggestionPrompt): string {
  return `<li><a class="mobile-card mobile-prompt-card" data-agent-navigation href="${escapeHtml(
    `/mobile/agent/page?prompt_id=${encodeURIComponent(prompt.prompt_id)}`,
  )}"><span class="mobile-state">${PROACTIVE_KIND_LABELS[prompt.kind]}</span><strong>${escapeHtml(
    prompt.title,
  )}</strong><span class="meta">${escapeHtml(
    prompt.overview,
  )}</span><span class="mobile-prompt-open">查看 <span aria-hidden="true">→</span></span></a></li>`;
}

/** 当前设备的只读设置与自动诊断；宿主配置仍在电脑端完成。 */
export function renderMobileSettingsPage(view: PersonalAgentCapabilitiesView): string {
  const preferences = view.conversation_preferences;
  const setup = view.host_setup;
  const disabled = view.capabilities.filter((capability) => capability.status === "disabled");
  const notConfigured = view.capabilities.filter(
    (capability) => capability.status === "not_configured",
  );
  const unavailableNames = notConfigured.map((capability) => capability.label).join("、");
  const setupActions = setup?.next_actions ?? [];
  const firstSetupAction = setupActions[0];
  const nextStep = firstSetupAction !== undefined
    ? setupActions.length > 1
      ? `${firstSetupAction} 另有 ${setupActions.length - 1} 项需在电脑端处理。`
      : firstSetupAction
    : disabled.length > 0
    ? `有 ${disabled.length} 项配置需要处理；请回电脑端修复后重启工作台。`
    : notConfigured.length > 0
      ? `核心功能可用，另有 ${notConfigured.length} 项可选能力未启用。`
      : "已登记的能力均可用。";
  const capabilityLine = (capability: PersonalAgentCapability): string => {
    const tone = capability.status === "available"
      ? " mobile-success"
      : capability.status === "disabled"
        ? " mobile-warning"
        : "";
    return [
      '<li class="mobile-capability-item"><div class="mobile-row">',
      `<strong>${escapeHtml(capability.label)}</strong>`,
      `<span class="mobile-state${tone}">${PERSONAL_AGENT_CAPABILITY_STATUS_LABELS[capability.status]}</span>`,
      "</div>",
      `<p>${escapeHtml(capability.detail)}</p></li>`,
    ].join("");
  };
  const body = [
    '<header class="mobile-header"><a class="mobile-back" data-agent-navigation="return" data-workbench-page="home" href="/mobile">← 工作台</a><p class="mobile-kicker">这台手机</p><h1>设置与能力</h1></header>',
    '<section class="mobile-card mobile-settings-overview"><div class="mobile-row"><h2>工作台已连接</h2><span class="mobile-state mobile-success">已配对</span></div>',
    '<div class="mobile-settings-connection">',
    '<div><span>电脑</span><strong>在线</strong></div>',
    '<div><span>这台手机</span><strong>已授权</strong></div>',
    `<div><span>电脑配置</span><strong>${setup === undefined ? "电脑管理" : setup.core_ready ? "检查通过" : "需处理"}</strong></div>`,
    "</div>",
    `<p class="mobile-settings-count"><strong>${view.counts.available}</strong> 项能力可用<span>共 ${view.counts.total} 项</span></p>`,
    ...(preferences === undefined ? [] : [
      '<div class="mobile-settings-defaults">',
      '<span>新对话默认</span>',
      `<strong>${escapeHtml(preferences.default_model_label)}</strong>`,
      `<span>推理 ${escapeHtml(THINKING_LEVEL_LABELS[preferences.default_thinking_level])}</span>`,
      `<span>${preferences.model_count} 个模型</span>`,
      "</div>",
    ]),
    ...(setup === undefined ? [] : [
      `<p class="meta">启动检查：就绪 ${setup.counts.ready} · 留意 ${setup.counts.notes} · 未配置 ${setup.counts.not_configured} · 需处理 ${setup.counts.blocked}</p>`,
    ]),
    `<p class="mobile-settings-next"><strong>下一步</strong>${escapeHtml(nextStep)}</p>`,
    `<p class="meta">电脑在启动时自动检查配置，本页读取检查于 ${deadline(view.checked_at)}。手机不会自行探测账号或读取未登记资源。</p></section>`,
    ...(disabled.length === 0 ? [] : [
      `<section class="mobile-group mobile-settings-attention"><div class="mobile-group-heading"><h2>需要处理</h2><span class="mobile-count">${disabled.length}</span></div>`,
      `<ul class="mobile-list">${disabled.map(capabilityLine).join("")}</ul></section>`,
    ]),
    ...(notConfigured.length === 0 ? [] : [
      `<section class="mobile-card mobile-settings-optional"><div class="mobile-row"><h2>可选能力未启用</h2><span class="mobile-count">${notConfigured.length}</span></div>`,
      `<p>${escapeHtml(unavailableNames)}</p>`,
      '<details class="mobile-settings-optional-details"><summary>查看说明</summary>',
      `<ul class="mobile-capability-list">${notConfigured.map(capabilityLine).join("")}</ul></details></section>`,
    ]),
    '<section class="mobile-group mobile-settings-catalog"><div class="mobile-group-heading"><h2>全部能力</h2></div>',
    ...PERSONAL_AGENT_CAPABILITY_CATEGORIES.flatMap((category) => {
      const capabilities = view.capabilities.filter((capability) =>
        capability.category === category
      );
      if (capabilities.length === 0) return [];
      const available = capabilities.filter((capability) => capability.status === "available").length;
      return [
        '<details class="mobile-capability-category">',
        `<summary><strong>${PERSONAL_AGENT_CAPABILITY_CATEGORY_LABELS[category]}</strong><span>${available} / ${capabilities.length} 可用</span></summary>`,
        `<ul class="mobile-capability-list">${capabilities.map(capabilityLine).join("")}</ul>`,
        "</details>",
      ];
    }),
    "</section>",
    '<p class="meta">账号、密钥、模型端点和文件权限只在电脑端设置。手机不显示这些内容。</p>',
  ].join("\n");
  return appLayout("设置与能力 · Pi", "settings", [], body);
}

/** 手机首页：待处理摘要与入口，不含正文、收件人或附件。 */
export function renderMobileHomePage(
  overview: MobilePendingOverview,
  csrfToken: string,
  features: {
    readonly courseUpload?: boolean;
    readonly agentRequest?: boolean;
    readonly proposalControls?: boolean;
    readonly documents?: boolean;
    readonly conversations?: boolean;
    readonly improvementReview?: boolean;
    readonly settings?: boolean;
  } = {},
  agentRequests: readonly MobileAgentConversationSummary[] = [],
  inboxItems: readonly MobileInboxSummary[] = [],
  suggestionPrompts: readonly SuggestionPrompt[] = [],
  proposalTotal = suggestionPrompts.length,
): string {
  const recentAgentRequests = agentRequests.slice(0, 5);
  const visiblePrompts = suggestionPrompts.slice(0, 3);
  const groups = [
    {
      title: "需要你处理",
      items: overview.items.filter((item) => item.pending_kind !== "in_flight"),
    },
    {
      title: "正在处理",
      items: overview.items.filter((item) => item.pending_kind === "in_flight"),
    },
  ];
  const summary = Object.entries(overview.counts)
    .filter(([, count]) => count > 0)
    .map(([kind, count]) => `${PENDING_LABELS[kind as MobilePendingKind]} ${count} 项`)
    .join(" · ");
  const visibleGroups = groups.filter(group => group.items.length > 0);
  const body = [
    '<header class="mobile-header mobile-home-header"><p class="mobile-kicker">Pi 工作台</p><h1>现在要做什么？</h1>',
    summary
      ? `<p class="mobile-home-summary">${summary}</p>`
      : visiblePrompts.length > 0
        ? '<p class="mobile-home-summary">当前没有待批准、待执行或待核验的操作。</p>'
        : '<p class="mobile-home-summary">当前没有需要你决定的事项。</p>',
    overview.host.state === "offline" ? '<p class="meta">主机当前不可达，恢复连接后可刷新。</p>' : "",
    "</header>",
    ...(features.agentRequest
      ? [
          '<section class="mobile-agent-entry">',
          '<div class="mobile-agent-entry-copy"><span class="mobile-agent-mark" aria-hidden="true">Pi</span><div><h2>开始对话</h2><p>用自然语言描述任务，Pi 会按需查资料和调用工具。</p></div></div>',
          '<a class="mobile-link mobile-primary mobile-agent-launch" data-agent-navigation href="/mobile/agent/page"><span>新对话</span><span aria-hidden="true">→</span></a>',
          "</section>",
        ]
      : []),
    ...visibleGroups.map((group, index) =>
      `<section class="mobile-group mobile-home-group" style="--group-order:${index}"><div class="mobile-group-heading"><h2>${group.title}</h2><span class="mobile-count">${group.items.length}</span></div><ul class="mobile-list">${group.items.map(itemLine).join("\n")}</ul></section>`),
    ...(visiblePrompts.length === 0
      ? []
      : [
          '<section class="mobile-group mobile-prompt-group"><h2>提案</h2>',
          '<p class="meta">Pi 已根据相关事项完成调研；批准后再继续。</p>',
          ...SUGGESTION_TIME_BUCKETS.flatMap(
            (bucket) => {
              const prompts = visiblePrompts.filter(
                (prompt) => prompt.time_bucket === bucket,
              );
              if (prompts.length === 0) return [];
              return [
                `<h3 class="mobile-prompt-heading">${PROACTIVE_TIME_LABELS[bucket]}</h3>`,
                `<ul class="mobile-list mobile-prompt-list">${prompts
                  .map(proposalCard)
                  .join("\n")}</ul>`,
              ];
            },
          ),
          ...(proposalTotal <= visiblePrompts.length
            ? []
            : [
                `<a class="mobile-link mobile-proposal-more" data-agent-navigation data-workbench-page="agent" href="/mobile/agent/proposals/page">查看全部 ${proposalTotal} 条提案</a>`,
              ]),
          "</section>",
        ]),
    ...(recentAgentRequests.length === 0 && inboxItems.length === 0
      ? []
      : [
          '<details class="mobile-home-recent">',
          `<summary>最近与资料<span>${recentAgentRequests.length + inboxItems.length}</span></summary>`,
          ...(recentAgentRequests.length === 0
            ? []
            : [
                '<section class="mobile-group"><h2>最近对话<span class="mobile-count">' +
                  recentAgentRequests.length +
                  "</span></h2>",
                `<ul class="mobile-list">${recentAgentRequests.map(agentConversationLine).join("\n")}</ul>`,
                ...(agentRequests.length > recentAgentRequests.length
                  ? [
                      '<p><a class="mobile-link" data-agent-navigation data-workbench-page="agent-history" href="/mobile/agent/history/page">查看全部 ' +
                        agentRequests.length +
                        " 条对话</a></p>",
                    ]
                  : []),
                "</section>",
              ]),
          ...(inboxItems.length === 0
            ? []
            : [
                '<section class="mobile-group"><h2>整理来源<span class="mobile-count">' +
                  inboxItems.length +
                  "</span></h2>",
                `<ul class="mobile-list">${inboxItems.map(inboxLine).join("\n")}</ul></section>`,
              ]),
          "</details>",
        ]),
    overview.items.length === 0 && visiblePrompts.length === 0 && overview.host.state !== "offline"
      ? '<section class="mobile-empty mobile-card"><p class="mobile-kicker">现在很安静</p><h2>没有待处理项目</h2><p class="meta">新对话和需要你决定的事项会出现在这里。</p></section>'
      : "",
    '<nav class="mobile-nav mobile-home-nav" aria-label="工作台入口">',
    '<a class="mobile-link" data-agent-navigation data-workbench-page="ledger" href="/mobile/ledger">执行记录</a>',
    ...(features.settings
      ? ['<a class="mobile-link" data-agent-navigation data-workbench-page="settings" href="/mobile/settings/page">设置与能力</a>']
      : []),
    ...(features.proposalControls && proposalTotal <= visiblePrompts.length
      ? ['<a class="mobile-link" data-agent-navigation data-workbench-page="agent" href="/mobile/agent/proposals/page">提案</a>']
      : []),
    ...(features.documents
      ? ['<a class="mobile-link" data-agent-navigation data-workbench-page="documents" href="/mobile/documents/page">读取云文档</a>']
      : []),
    ...(features.conversations
      ? ['<a class="mobile-link" data-agent-navigation data-workbench-page="conversations" href="/mobile/conversations/page">读取群聊</a>']
      : []),
    ...(features.courseUpload
      ? [`<a class="mobile-link" data-agent-navigation data-workbench-page="course-upload-plan" href="${MOBILE_COURSE_UPLOAD_PATH}/page">课程上传</a>`]
      : []),
    ...(features.improvementReview
      ? ['<a class="mobile-link" data-agent-navigation data-workbench-page="improvement" href="/mobile/improvement/page">改进候选</a>']
      : []),
    // NEXT-06 切片 3：首页只链接固定预设；回顾页本身不接受任意时间窗。
    `<a class="mobile-link" data-agent-navigation data-workbench-page="review" href="${escapeHtml(
      reviewHref(MOBILE_REVIEW_DAILY_TRIAGE),
    )}">本机回顾</a>`,
    '<button id="pi-logout" type="button">退出</button>',
    "</nav>",
  ].join("\n");
  return appLayout("Pi 手机工作台", "home", [["pi-csrf", csrfToken]], body);
}

export function renderMobileProposalsPage(
  result: SuggestionPromptPage,
  filters: Pick<SuggestionPromptQuery, "time_bucket" | "kind">,
  watch?: ProactiveWatchStatus,
  csrfToken?: string,
): string {
  const { proposals: prompts, matching_total: total, available_total: available, page, page_count: pages } = result;
  const { time_bucket: time, kind } = filters;
  const href = (query: Pick<SuggestionPromptQuery, "time_bucket" | "kind" | "page">) => {
    const params = new URLSearchParams();
    if (query.time_bucket !== undefined) params.set("time_bucket", query.time_bucket);
    if (query.kind !== undefined) params.set("kind", query.kind);
    if (query.page !== undefined && query.page > 1) params.set("page", String(query.page));
    return escapeHtml(`/mobile/agent/proposals/page${params.size > 0 ? `?${params}` : ""}`);
  };
  const option = (label: string, selected: boolean, query: Pick<SuggestionPromptQuery, "time_bucket" | "kind">) =>
    selected ? `<span aria-current="true">${label}</span>` : `<a class="mobile-link" data-agent-navigation href="${href(query)}">${label}</a>`;
  const filterLabel = [time === undefined ? undefined : PROACTIVE_TIME_LABELS[time], kind === undefined ? undefined : PROACTIVE_KIND_LABELS[kind]].filter(Boolean).join(" · ");
  const body = [
    '<header class="mobile-header"><a class="mobile-back" data-agent-navigation="return" data-workbench-page="home" href="/mobile">← 待处理</a><h1>提案</h1>',
    "</header>",
    ...(watch === undefined || watch.state === "disabled" ? [] : [
      '<section class="mobile-card mobile-actions" aria-label="主动调研">',
      `<p id="pi-proposals-watch-state" role="status">主动调研 · ${MOBILE_WATCH_STATUS_LABELS[watch.state === "paused" ? "paused" : watch.quiet_now ? "quiet" : "enabled"]}</p>`,
      `<button id="pi-proposals-watch-toggle" data-revision="${watch.revision}" data-pause="${watch.state === "enabled"}" type="button">${watch.state === "enabled" ? "暂停调研" : "恢复调研"}</button>`,
      MOBILE_STATUS,
      "</section>",
    ]),
    ...(available === 0 ? [] : [
      '<details class="mobile-card">',
      `<summary>筛选${filterLabel ? ` · ${filterLabel}` : ""}</summary>`,
      '<p class="meta">时间</p><nav class="mobile-actions" aria-label="按时间筛选">',
      option("全部时间", time === undefined, { kind }),
      ...SUGGESTION_TIME_BUCKETS.map((bucket) => option(PROACTIVE_TIME_LABELS[bucket], time === bucket, { time_bucket: bucket, kind })),
      '</nav><p class="meta">事项类型</p><nav class="mobile-actions" aria-label="按事项类型筛选">',
      option("全部类型", kind === undefined, { time_bucket: time }),
      ...SUGGESTION_KINDS.map((value) => option(PROACTIVE_KIND_LABELS[value], kind === value, { time_bucket: time, kind: value })),
      '</nav></details>',
    ]),
    ...(total > 0 ? [`<p class="meta">${total} 条提案${pages > 1 ? ` · 第 ${page} / ${pages} 页` : ""}</p>`] : []),
    ...(prompts.length === 0
      ? [`<section class="mobile-card"><p>${available === 0 ? "当前没有需要处理的提案。" : "没有符合当前筛选的提案。"}</p></section>`]
      : SUGGESTION_TIME_BUCKETS.flatMap(
          (bucket) => {
            const bucketPrompts = prompts.filter(
              (prompt) => prompt.time_bucket === bucket,
            );
            if (bucketPrompts.length === 0) return [];
            return [
              `<section class="mobile-group mobile-prompt-group"><div class="mobile-group-heading"><h2>${PROACTIVE_TIME_LABELS[bucket]}</h2><span class="mobile-count">${bucketPrompts.length}</span></div>`,
              `<ul class="mobile-list mobile-prompt-list">${bucketPrompts.map(proposalCard).join("\n")}</ul>`,
              "</section>",
            ];
          },
        )),
    ...(pages > 1 ? [
      '<nav class="mobile-actions" aria-label="提案翻页">',
      ...(page > 1 ? [`<a class="mobile-link" data-agent-navigation href="${href({ ...filters, page: page - 1 })}">上一页</a>`] : []),
      ...(page < pages ? [`<a class="mobile-link" data-agent-navigation href="${href({ ...filters, page: page + 1 })}">下一页</a>`] : []),
      '</nav>',
    ] : []),
  ].join("\n");
  return appLayout("提案", "agent", csrfToken === undefined ? [] : [["pi-csrf", csrfToken]], body);
}

/** 当前设备的对话记录，每条打开最新一轮。 */
export function renderMobileAgentHistoryPage(
  requests: readonly MobileAgentConversationSummary[],
): string {
  const body = [
    '<header class="mobile-header"><a class="mobile-back" data-agent-navigation="return" data-workbench-page="home" href="/mobile">← 工作台</a>',
    '<p class="mobile-kicker">Pi</p><h1>对话记录</h1>',
    `<p class="meta">共 ${requests.length} 条，按最近发送排序。</p></header>`,
    ...(requests.length === 0
      ? [
          '<section class="mobile-empty mobile-card"><h2>还没有对话</h2><p class="meta">从工作台点「开始对话」发起新对话。</p></section>',
        ]
      : [
          `<section class="mobile-group"><ul class="mobile-list">${requests.map(agentConversationLine).join("\n")}</ul></section>`,
        ]),
    '<p><a data-agent-navigation="return" data-workbench-page="home" href="/mobile">返回工作台</a></p>',
  ].join("\n");
  return appLayout("对话记录 · Pi", "agent-history", [], body);
}

/** 已配对设备专用的来源原文、候选确认与下一动作页。 */
export function renderMobileInboxDetailPage(
  detail: MobileInboxDetail,
  csrfToken: string,
  downloadableAttachments: readonly number[] = [],
): string {
  const commitment = detail.linked_commitment;
  const canTriage =
    commitment === undefined &&
    (detail.state === "received" ||
      detail.state === "failed" ||
      detail.state === "deferred");
  const canConfirm = commitment?.state === "candidate";
  const email = detail.source_kind === "email" ? readStoredEmail(detail.content) : undefined;
  const documentParts =
    detail.source_kind === "document"
      ? (() => {
          const separator = detail.content.indexOf("\n\n");
          return separator < 0
            ? { title: "云文档", content: detail.content }
            : {
                title: detail.content.slice(0, separator),
                content: detail.content.slice(separator + 2),
              };
        })()
      : undefined;
  const due =
    commitment === undefined
      ? []
      : commitment.due_confirmation === "confirmed" &&
          commitment.due_at !== undefined
        ? [
            `<p><strong>截止：</strong>${deadline(commitment.due_at)}</p>`,
          ]
        : commitment.due_confirmation === "unconfirmed"
          ? ["<p><strong>截止：</strong>截止未定，待确认。</p>"]
          : ["<p><strong>截止：</strong>无需截止时间。</p>"];
  const commitmentCard =
    commitment === undefined
      ? []
      : [
          '<section class="mobile-card mobile-commitment">',
          "<h2>事务候选</h2>",
          `<p><strong>${escapeHtml(commitment.title)}</strong></p>`,
          `<p class="meta">${COMMITMENT_KIND_LABELS[commitment.kind]} · ${COMMITMENT_STATE_LABELS[commitment.state]}</p>`,
          ...due,
          commitment.next_action === undefined
            ? "<p><strong>下一动作：</strong>尚未设置。</p>"
            : `<p><strong>下一动作：</strong>${escapeHtml(commitment.next_action)}</p>`,
          "</section>",
        ];
  const sourceLabel =
    detail.source_kind === "email"
      ? "本地邮件"
      : escapeHtml(displayLabel(SOURCE_KIND_LABELS, detail.source_kind));
  const sourceTitle =
    detail.source_kind === "email"
      ? email?.subject ?? "查看邮件"
      : detail.source_kind === "document"
      ? "查看云文档"
      : detail.source_kind === "message"
        ? "查看消息"
        : "整理来源";
  const body = [
    '<header class="mobile-header"><a class="mobile-back" href="/mobile">← 待处理</a>',
    `<h1>${escapeHtml(sourceTitle)}</h1>`,
    `<span class="mobile-state">${inboxStateLabel(detail)}</span>`,
    `<p class="meta">${sourceLabel} · 更新于 ${deadline(detail.updated_at)}</p>`,
    ...(email === undefined ? [] : [`<p class="meta">发件人：${escapeHtml(email.from)}</p>`]),
    "</header>",
    ...(detail.source_url === undefined
      ? []
      : [
          `<p><a class="mobile-link" href="${escapeHtml(detail.source_url)}" rel="noopener noreferrer">打开原文 ↗</a></p>`,
        ]),
    `<section class="mobile-card"><h2>${escapeHtml(email === undefined ? documentParts?.title ?? "原始内容" : "正文")}</h2>`,
    `<pre>${escapeHtml(email?.body ?? documentParts?.content ?? detail.content)}</pre></section>`,
    ...(email === undefined || email.attachments.length === 0 ? [] : [
      '<section class="mobile-card"><h2>附件信息</h2><ul>',
      ...email.attachments.map((attachment, index) => {
        const metadata = email.attachment_sources[index];
        if (!downloadableAttachments.includes(index + 1) || metadata === undefined) {
          return `<li>${escapeHtml(attachment)}</li>`;
        }
        const href = `/mobile/inbox/${encodeURIComponent(detail.inbox_item_id)}/attachments/${detail.revision}/${index + 1}`;
        return `<li><a href="${href}" download>${escapeHtml(metadata.file_name)}</a></li>`;
      }),
      "</ul></section>",
    ]),
    ...commitmentCard,
    ...(detail.state === "failed"
      ? [
          '<section class="mobile-card mobile-warning"><h2>需要重新整理</h2>',
          "<p>上次没有识别出事务候选。原文未丢失，可以重新整理。</p></section>",
        ]
      : []),
    ...(canTriage
      ? [
          '<section class="mobile-card"><h2>操作</h2>',
          '<p>Pi 只会读取原文并整理候选；不会确认事务或执行外部动作。</p>',
          '<button id="pi-inbox-triage" class="mobile-primary" type="button">整理为事务候选</button>',
          "</section>",
        ]
      : []),
    ...(canConfirm
      ? [
          '<section class="mobile-card"><h2>确认事务</h2>',
          "<p>确认后，这条来源会转为当前事务，并显示截止时间和下一动作。</p>",
          '<button id="pi-inbox-confirm" class="mobile-primary" type="button">确认此事务</button>',
          "</section>",
        ]
      : []),
    ...(commitment !== undefined &&
    commitment.state !== "candidate"
      ? [
          '<section class="mobile-card mobile-success"><h2>事务已确认</h2>',
          "<p>后续仍从原事务查看详情。这里不会直接发信或执行其他外部动作。</p></section>",
        ]
      : []),
    technicalDetails([
      `来源 ${detail.inbox_item_id}`,
      `来源修订 ${detail.revision}`,
      ...(commitment === undefined
        ? []
        : [
            `事务 ${commitment.commitment_id}`,
            `事务修订 ${commitment.revision}`,
          ]),
    ]),
    '<p><a href="/mobile">返回待处理</a></p>',
  ].join("\n");
  const metas: Meta[] = [
    ["pi-csrf", csrfToken],
    ["pi-inbox-id", detail.inbox_item_id],
    ["pi-inbox-revision", String(detail.revision)],
    ...(commitment === undefined
      ? []
      : ([
          ["pi-commitment-id", commitment.commitment_id],
          ["pi-commitment-revision", String(commitment.revision)],
        ] as const)),
  ];
  return appLayout("整理邮件与事务", "inbox", metas, body);
}

const FACT_KIND_LABELS: Readonly<Record<MobileFactDetail["kind"], string>> =
  Object.freeze({
    identity_alias: "身份称呼",
    course: "课程",
    project: "项目",
    contact: "联系人",
    preference: "偏好",
    availability: "可用时间",
  });

const FACT_STATE_LABELS: Readonly<Record<MobileFactDetail["state"], string>> =
  Object.freeze({
    candidate: "待确认",
    confirmed: "已确认",
    rejected: "已忽略",
    suppressed: "已停止使用",
    expired: "已过期",
  });

/** 已配对设备的事实候选详情；确认只改变记忆状态，不执行外部动作。 */
export function renderMobileFactPage(
  detail: MobileFactDetail,
  csrfToken: string,
): string {
  const candidate = detail.state === "candidate";
  const confirmed = detail.state === "confirmed";
  const heading = candidate ? "记忆候选" : "个人记忆";
  const valueVisible =
    detail.state === "candidate" || detail.state === "confirmed";
  const sourceDescription =
    detail.state === "candidate"
      ? "由 Pi 根据你的这次请求整理，尚未确认。"
      : detail.state === "confirmed"
        ? "由你确认，可作为已确认的个人记忆使用。"
        : detail.state === "rejected"
          ? "你已忽略这条记忆，原值不再显示。"
          : detail.state === "suppressed"
            ? "这条记忆已停止使用，原值不再显示。"
            : "这条记忆已过期，原值不再显示。";
  const body = [
    '<header class="mobile-header"><a class="mobile-back" href="/mobile">← 待处理</a>',
    `<h1>${heading}</h1>`,
    `<span class="mobile-state">${FACT_STATE_LABELS[detail.state]}</span>`,
    `<p class="meta">${FACT_KIND_LABELS[detail.kind]} · 记录于 ${deadline(detail.observed_at)}</p></header>`,
    ...(valueVisible
      ? [
          `<section class="mobile-card"><h2>${candidate ? "准备记住" : "记忆内容"}</h2>`,
          `<pre>${escapeHtml(detail.value)}</pre></section>`,
        ]
      : []),
    '<section class="mobile-card"><h2>来源与用途</h2>',
    `<p>${sourceDescription}</p>`,
    ...(candidate
      ? [
          '<p class="meta">允许用于个人上下文；确认前不会成为已确认记忆。</p></section>',
        ]
      : ["</section>"]),
    ...(candidate
      ? [
          '<section class="mobile-card"><h2>由你决定</h2>',
          "<p>确认后才会作为已确认记忆使用；忽略不会创建任务或执行外部动作。</p>",
          '<button id="pi-fact-confirm" class="mobile-primary" type="button">确认记住</button>',
          '<button id="pi-fact-reject" type="button">忽略这条</button></section>',
        ]
      : confirmed ? [
          '<section class="mobile-card"><h2>停止使用</h2>',
          '<p>后续的记忆检索会跳过这条。本机副本和原对话仍可按各自的保留规则管理。</p>',
          '<button id="pi-fact-stop-use" type="button">停止使用这条记忆</button></section>',
        ] : [
          '<section class="mobile-card mobile-success"><h2>这条记忆已处理</h2>',
          `<p>当前状态：${FACT_STATE_LABELS[detail.state]}。这里不会执行外部动作。</p></section>`,
        ]),
    technicalDetails([
      `事实 ${detail.fact_id}`,
      `事实修订 ${detail.revision}`,
    ]),
    '<p><a href="/mobile">返回待处理</a></p>',
  ].join("\n");
  return appLayout(heading, "fact", [
    ["pi-csrf", csrfToken],
    ["pi-fact-id", detail.fact_id],
    ["pi-fact-revision", String(detail.revision)],
  ], body);
}

/** 云文档入口：链接只读取指定文档，加入收集箱需用户再次点击。 */
export function renderMobileDocumentsPage(csrfToken: string): string {
  const body = [
    '<header class="mobile-header"><a class="mobile-back" href="/mobile">← 待处理</a>',
    "<h1>读取云文档</h1>",
    '<p class="meta">只读取你粘贴的一篇文档。预览不会自动保存。</p></header>',
    '<section class="mobile-card mobile-document-reader">',
    '<label for="pi-document-url"><strong>文档链接</strong></label>',
    '<p class="meta">请粘贴有查看权限的 HTTPS 链接。</p>',
    '<input id="pi-document-url" type="url" inputmode="url" autocomplete="off" spellcheck="false" placeholder="https://…">',
    '<button id="pi-document-read" class="mobile-primary" type="button">读取预览</button>',
    "</section>",
    '<section id="pi-document-preview" class="mobile-card" hidden>',
    '<p id="pi-document-source" class="meta"></p>',
    "<h2 id=\"pi-document-title\">云文档</h2>",
    '<pre id="pi-document-content"></pre>',
    '<div class="mobile-actions"><a id="pi-document-open" class="mobile-link" rel="noopener noreferrer">打开原文 ↗</a>',
    '<button id="pi-document-add" class="mobile-primary" type="button">加入收集箱</button></div>',
    "</section>",
  ].join("\n");
  return appLayout("读取云文档", "documents", [["pi-csrf", csrfToken]], body);
}

/** 群聊入口：先选群聊和时间窗，再按页读取；写操作始终从独立预览开始。 */
export function renderMobileConversationsPage(
  csrfToken: string,
  repliesEnabled = false,
): string {
  const body = [
    '<header class="mobile-header"><a class="mobile-back" href="/mobile">← 待处理</a>',
    "<h1>读取群聊</h1>",
    '<p class="meta">选择一段时间的消息。预览不会自动保存。</p></header>',
    '<section class="mobile-card mobile-conversation-reader">',
    '<label for="pi-conversation-id"><strong>群聊</strong></label>',
    '<select id="pi-conversation-id"><option value="">正在读取群聊…</option></select>',
    '<div class="mobile-actions mobile-range-presets" aria-label="时间范围">',
    '<button id="pi-conversation-reload" type="button">刷新群聊</button>',
    '<button type="button" data-conversation-hours="24">最近 24 小时</button>',
    '<button type="button" data-conversation-hours="168">最近 7 天</button>',
    '<button type="button" data-conversation-hours="720">最近 30 天</button>',
    "</div>",
    '<div class="mobile-fields mobile-conversation-range">',
    '<div><label for="pi-conversation-start">开始</label>',
    '<input id="pi-conversation-start" type="datetime-local"></div>',
    '<div><label for="pi-conversation-end">结束</label>',
    '<input id="pi-conversation-end" type="datetime-local"></div>',
    "</div>",
    '<button id="pi-conversation-read" class="mobile-primary" type="button">读取消息</button>',
    "</section>",
    '<section id="pi-conversation-preview" hidden>',
    '<p id="pi-conversation-source" class="meta"></p>',
    '<p><a id="pi-conversation-open" class="mobile-link" rel="noopener noreferrer" hidden>打开原群聊 ↗</a></p>',
    '<div id="pi-conversation-messages"></div>',
    '<button id="pi-conversation-more" class="mobile-link" type="button" hidden>继续读取更早消息</button>',
    "</section>",
  ].join("\n");
  return appLayout(
    "读取群聊",
    "conversations",
    [
      ["pi-csrf", csrfToken],
      ["pi-conversation-reply", repliesEnabled ? "1" : "0"],
    ],
    body,
  );
}

function agentErrorText(code: MobileAgentRequestView["error_code"]): string {
  switch (code) {
    case "local_model_unavailable":
      return "本地模型暂时不可用。原文仍保留在下方，可以修改后重新发送。";
    case "shutdown_degraded":
      return "工作台正在停止。重新打开后可再发送。";
    case "capacity_exceeded":
      return "当前请求较多，请完成或稍后再试。";
    case "interrupted_needs_review":
      return "上次处理已中断。你可以检查原文后重新发送。";
    default:
      return code === undefined
        ? ""
        : "这次请求未完成。原文仍保留在下方。";
  }
}

export function renderMobilePublicModelQuota(option: MobilePublicModelOption | undefined, now: string): string {
  const quota = option?.quota;
  if (quota === undefined) return "";
  const labels = { ample: "充足", limited: "有限", exhausted: "已用尽", unavailable: "暂不可用" };
  const ageMinutes = quota.updated_at === undefined ? undefined
    : Math.max(0, Math.floor((Date.parse(now) - Date.parse(quota.updated_at)) / 60_000));
  const freshness = ageMinutes === undefined ? ""
    : ageMinutes < 1 ? "刚刚更新" : ageMinutes < 5 ? `${ageMinutes} 分钟前` : "快照较早，额度可能已变化";
  return [
    '<div class="mobile-agent-quota" data-agent-public-quota>',
    '<span>Magpie 公开线路</span>',
    `<strong>额度${labels[quota.status]}</strong>`,
    ...(freshness === "" ? [] : [`<small>${freshness}</small>`]),
    "</div>",
  ].join("");
}

export function agentModelSettingsControl(
  options: readonly MobileAgentModelOption[],
  current: MobileAgentModelSettings | undefined,
  prefix: "compose" | "active",
  publicQuotaHtml = "",
): string {
  if (options.length === 0) return "";
  const selectedModel = options.find(({ id }) =>
    id === current?.model_id
  ) ?? options[0]!;
  const selectedThinking = selectedModel.available_thinking_levels.includes(
    current?.thinking_level as MobileAgentModelOption["default_thinking_level"],
  )
    ? current!.thinking_level
    : selectedModel.default_thinking_level;
  const summaryId = `pi-agent-${prefix}-settings-summary`;
  const modelSelectId = `pi-agent-${prefix}-model`;
  const thinkingSelectId = `pi-agent-${prefix}-thinking`;
  const applyButtonId = `pi-agent-${prefix}-settings-apply`;
  const statusId = `pi-agent-${prefix}-settings-status`;
  const selectedLevels = new Set(selectedModel.available_thinking_levels);
  return [
    `<details class="mobile-agent-settings" data-agent-settings="${prefix}">`,
    `<summary id="${summaryId}" aria-label="模型与推理设置">`,
    `<span class="mobile-agent-settings-value"><small>模型</small><strong data-agent-settings-model>${escapeHtml(selectedModel.label)}</strong></span>`,
    `<span class="mobile-agent-settings-value"><small>推理</small><strong data-agent-settings-thinking>${escapeHtml(THINKING_LEVEL_LABELS[selectedThinking])}</strong></span>`,
    '<span class="mobile-agent-settings-chevron" aria-hidden="true">⌄</span>',
    "</summary>",
    '<div class="mobile-agent-settings-body">',
    '<fieldset class="mobile-agent-settings-group">',
    '<legend>模型<small>选择适合这次任务的模型</small></legend>',
    '<div class="mobile-agent-model-options">',
    ...options.map((option) =>
      [
        '<label class="mobile-agent-setting-option">',
        `<input id="${modelSelectId}-${escapeHtml(option.id)}" type="radio" name="pi-agent-${prefix}-model" value="${escapeHtml(option.id)}" data-agent-model-option="${prefix}" data-agent-label="${escapeHtml(option.label)}" data-thinking-levels="${option.available_thinking_levels.join(",")}" data-default-thinking-level="${option.default_thinking_level}"${option.id === selectedModel.id ? " checked" : ""}>`,
        "<span>",
        `<strong>${escapeHtml(option.label)}</strong>`,
        `<small>默认推理 · ${escapeHtml(THINKING_LEVEL_LABELS[option.default_thinking_level])}</small>`,
        "</span></label>",
      ].join(""),
    ),
    `</div><div data-agent-quota-slot>${publicQuotaHtml}</div></fieldset>`,
    '<fieldset class="mobile-agent-settings-group">',
    '<legend>推理强度<small>只显示当前模型支持的档位</small></legend>',
    '<div class="mobile-agent-thinking-options">',
    ...MOBILE_AGENT_THINKING_LEVELS.map((level) =>
      [
        `<label class="mobile-agent-setting-option" data-agent-thinking-option="${prefix}"${selectedLevels.has(level) ? "" : " hidden"}>`,
        `<input id="${thinkingSelectId}-${level}" type="radio" name="pi-agent-${prefix}-thinking" value="${level}" data-agent-thinking-input="${prefix}"${level === selectedThinking ? " checked" : ""}${selectedLevels.has(level) ? "" : " disabled"}>`,
        `<span>${escapeHtml(THINKING_LEVEL_LABELS[level])}</span></label>`,
      ].join(""),
    ),
    "</div></fieldset>",
    ...(prefix === "active"
      ? [
          `<button id="${applyButtonId}" class="mobile-prompt-pick" type="button">应用设置</button>`,
          `<p id="${statusId}" class="meta" role="status">切换仅影响后续模型推理；已执行的步骤不会重放。</p>`,
        ]
      : [
          `<p id="${statusId}" class="meta">仅影响本次会话；默认值在电脑端设置。</p>`,
        ]),
    "</div></details>",
  ].join("\n");
}

function agentInput(
  input: string,
  requestId: string,
  handoffOptions: readonly MobileAgentHandoffOption[] = [],
  parentRequestId?: string | undefined,
  modelOptions: readonly MobileAgentModelOption[] = [],
  modelSettings?: MobileAgentModelSettings | undefined,
  modelConfigRevision?: string | undefined,
  reuseAttachmentsFrom?: string | undefined,
  publicQuotaHtml = "",
  voiceEnabled = false,
  branchFromRequestId?: string | undefined,
): string {
  return [
    `<section class="mobile-card mobile-agent-compose"${parentRequestId !== undefined || input !== "" ? " data-agent-inherited-model" : ""}>`,
    '<label class="mobile-visually-hidden" for="pi-agent-input">你希望 Pi 完成什么？</label>',
    '<p class="meta" id="pi-agent-hint">例如：找一下项目群上周讨论的提交日期。</p>',
    `<textarea id="pi-agent-input" name="input" rows="4" maxlength="${MOBILE_AGENT_REQUEST_MAX_CHARS}" aria-describedby="pi-agent-hint" placeholder="描述任务，或直接提出要求…" autofocus>${escapeHtml(input)}</textarea>`,
    agentModelSettingsControl(modelOptions, modelSettings, "compose", publicQuotaHtml),
    ...handoffChooser(handoffOptions),
    ...(reuseAttachmentsFrom === undefined ? [] : [
      `<label class="mobile-agent-reuse"><input id="pi-agent-reuse-attachments" type="checkbox" value="${escapeHtml(reuseAttachmentsFrom)}" checked> 沿用原附件</label>`,
    ]),
    '<div class="mobile-agent-compose-bar">',
    '<div class="mobile-agent-attachment-actions">',
    `<div class="mobile-agent-images"><input id="pi-agent-images" class="mobile-image-input" type="file" accept="image/jpeg,image/png,image/webp" multiple aria-describedby="pi-agent-attachment-limit"><label class="mobile-image-picker" for="pi-agent-images"><span aria-hidden="true">＋</span> 图片</label><div id="pi-agent-image-preview" class="mobile-agent-image-preview" aria-live="polite" hidden></div></div>`,
    `<div class="mobile-agent-files"><input id="pi-agent-files" class="mobile-file-input" type="file" multiple aria-describedby="pi-agent-attachment-limit"><label class="mobile-file-picker" for="pi-agent-files"><span aria-hidden="true">＋</span> 文件</label><div id="pi-agent-file-preview" class="mobile-agent-file-preview" aria-live="polite" hidden></div></div>`,
    ...(voiceEnabled ? [
      '<button id="pi-agent-voice" class="mobile-file-picker" type="button" hidden>录音</button>',
      '<button id="pi-agent-voice-cancel" type="button" hidden>取消录音</button>',
    ] : []),
    "</div>",
    '<button id="pi-agent-send" class="mobile-primary" type="button">发送</button>',
    "</div>",
    `<p id="pi-agent-attachment-limit" class="mobile-visually-hidden">最多可附 ${MOBILE_AGENT_MAX_IMAGES} 张图片、${MOBILE_AGENT_MAX_FILES} 个文件。</p>`,
    '<p id="pi-agent-attachment-status" class="error" role="status" hidden></p>',
    MOBILE_STATUS,
    `<input id="pi-agent-request-id" type="hidden" value="${escapeHtml(requestId)}">`,
    ...(modelConfigRevision === undefined
      ? []
      : [`<input id="pi-agent-model-config-revision" type="hidden" value="${escapeHtml(modelConfigRevision)}">`]),
    ...(parentRequestId === undefined
      ? []
      : [
          `<input id="pi-agent-parent-request-id" type="hidden" value="${escapeHtml(parentRequestId)}">`,
        ]),
    ...(branchFromRequestId === undefined
      ? []
      : [
          `<input id="pi-agent-branch-from-request-id" type="hidden" value="${escapeHtml(branchFromRequestId)}">`,
        ]),
    "</section>",
  ].join("\n");
}

function fileSizeLabel(byteLength: number): string {
  if (byteLength >= 1024 * 1024) {
    return `${(byteLength / (1024 * 1024)).toFixed(1)} MB`;
  }
  return `${Math.max(1, Math.ceil(byteLength / 1024))} KB`;
}

function agentInputAttachmentsSection(
  view: MobileAgentRequestView,
  summary = "本次附件",
): readonly string[] {
  const images = view.images ?? [];
  const files = view.files ?? [];
  if (images.length === 0 && files.length === 0) return [];
  const requestPath = `/mobile/agent/${encodeURIComponent(view.request_id)}/image`;
  return [
    `<details class="mobile-card mobile-agent-input-attachments"><summary>${escapeHtml(summary)}<span class="mobile-count">${images.length + files.length}</span></summary>`,
    ...(images.length === 0
      ? []
      : [
          '<div class="mobile-agent-image-gallery">',
          ...images.map(
            (image) =>
              `<a href="${requestPath}/${image.index}" target="_blank" rel="noreferrer"><img src="${requestPath}/${image.index}" alt="请求图片 ${image.index}" loading="lazy"></a>`,
          ),
          "</div>",
        ]),
    ...(files.length === 0
      ? []
      : [
          '<ul class="mobile-list mobile-file-list">',
          ...files.map(agentFileItem),
          "</ul>",
        ]),
    "</details>",
  ];
}

function agentFileItem(file: MobileAgentFileView): string {
  const workbenchPreview = file.preview_kind === "office" || file.preview_kind === "pdf" ||
    file.preview_kind === "text" || file.preview_kind === "archive";
  const href = workbenchPreview ? `${file.href}/preview` : file.href;
  if (file.preview_kind === "audio" || file.preview_kind === "video") {
    const media = file.preview_kind === "audio"
      ? `<audio controls preload="none" src="${escapeHtml(href)}"><a href="${escapeHtml(href)}">播放音频</a></audio>`
      : `<video controls preload="none" playsinline src="${escapeHtml(href)}"><a href="${escapeHtml(href)}">播放视频</a></video>`;
    return [
      '<li class="mobile-file-link mobile-media-preview">',
      `<div class="mobile-row"><strong>${escapeHtml(file.name)}</strong>`,
      `<span>${fileSizeLabel(file.byte_length)}</span></div>`,
      media,
      `<a class="mobile-media-download" href="${escapeHtml(href)}" download>下载原件</a>`,
      "</li>",
    ].join("");
  }
  const target = workbenchPreview ? ' data-agent-navigation="open"' : ' target="_blank" rel="noreferrer"';
  return `<li><a class="mobile-file-link"${target} href="${escapeHtml(href)}"><strong>${escapeHtml(file.name)}</strong><span>${fileSizeLabel(file.byte_length)}</span><small>${file.preview_kind === "download" ? "下载文件" : "打开预览"}</small></a></li>`;
}

function renderTablePreview(
  result: TablePreviewWindow,
  columnLabel: (index: number) => string,
  rowLabel: (index: number) => number,
  navigation: readonly string[],
): string[] {
  const columns = Array.from({ length: result.columnCount }, (_value, index) => index);
  return [
    ...(result.columnCount > 3 ? ['<p class="meta">左右滑动查看同组的列。</p>'] : []),
    '<div class="mobile-table-scroll" role="region" aria-label="表格内容" tabindex="0">',
    '<table class="mobile-data-table" aria-label="文件数据"><thead><tr><th scope="col">行</th>',
    ...columns.map((index) => `<th scope="col">${escapeHtml(columnLabel(index))}</th>`),
    "</tr></thead><tbody>",
    ...result.rows.map((row, index) =>
      `<tr><th scope="row">${rowLabel(index)}</th>${columns.map((column) => `<td>${escapeHtml(row[column] ?? "")}</td>`).join("")}</tr>`),
    "</tbody></table></div>",
    ...(result.clipped ? ['<p class="meta">较长单元格只显示开头，完整内容可下载原文件。</p>'] : []),
    ...(navigation.length === 0 ? [] : ['<nav class="mobile-table-actions" aria-label="表格导航">', ...navigation, "</nav>"]),
  ];
}

function previousTableColumn(column: number): number | undefined {
  return column === 1 ? undefined : Math.max(1, column - TABLE_PREVIEW_COLUMNS);
}

function previewJumpForm(
  fileHref: string,
  title: string,
  fields: readonly { name: string; label: string; value: number | string }[],
  options: readonly Meta[] = [],
): string {
  return [
    `<details class="mobile-preview-jump"><summary>${escapeHtml(title)}</summary>`,
    `<form method="get" data-agent-preview-jump action="${escapeHtml(`${fileHref}/preview`)}">`,
    ...options.map(([name, value]) => `<input type="hidden" name="${escapeHtml(name)}" value="${escapeHtml(value)}">`),
    ...fields.map(({ name, label, value }) => {
      const numeric = typeof value === "number";
      const format = numeric ? 'inputmode="numeric" pattern="[1-9][0-9]*"' : 'pattern="[A-Za-z]{1,3}|[1-9][0-9]*"';
      return `<label>${escapeHtml(label)}<input type="text" name="${escapeHtml(name)}" value="${escapeHtml(String(value))}" ${format} required></label>`;
    }),
    '<button type="submit" class="mobile-primary">跳转</button>',
    '</form></details>',
  ].join("\n");
}

function previewPageLink(label: string, href: string): string {
  return `<a class="mobile-link" data-agent-navigation="page" href="${escapeHtml(href)}">${label}</a>`;
}

function previewHeader(fileName: string, requestId: string, archiveHref?: string): string {
  const back = archiveHref ?? `/mobile/agent/${encodeURIComponent(requestId)}/page`;
  return `<header class="mobile-header"><a class="mobile-back" data-agent-navigation="return" href="${escapeHtml(back)}">← 返回${archiveHref === undefined ? "原请求" : "压缩包"}</a><h1>${escapeHtml(fileName)}</h1></header>`;
}

export function renderMobileDelimitedPreview(
  fileName: string,
  fileHref: string,
  requestId: string,
  position: DelimitedPreviewPosition,
  result: DelimitedPreview,
  archiveHref?: string,
): string {
  const link = (label: string, updates: Partial<DelimitedPreviewPosition>): string => {
    const settings = { ...position, ...updates };
    const query = new URLSearchParams();
    if (settings.row !== 1) query.set("row", String(settings.row));
    if (settings.column !== 1) query.set("column", String(settings.column));
    if (settings.header) query.set("header", "1");
    if (settings.encoding !== "auto") query.set("encoding", settings.encoding);
    const suffix = query.size === 0 ? "" : `?${query}`;
    return previewPageLink(label, `${fileHref}/preview${suffix}`);
  };
  const errors = {
    empty: "这个表格是空的。",
    invalid_encoding: "无法用当前编码打开表格。",
    invalid_table: "这个表格的格式无法读取。",
    out_of_range: "这里没有可预览的行列。",
  } as const;
  const body = result.status === "ok" ? (() => {
    const previousRow = previousDelimitedRow(position);
    const previousColumn = previousTableColumn(position.column);
    const navigation = [
      ...(previousRow === undefined ? [] : [link("上一页", { row: previousRow })]),
      ...(result.nextRow === undefined ? [] : [link("下一页", { row: result.nextRow })]),
      ...(previousColumn === undefined ? [] : [link("前面的列", { column: previousColumn })]),
      ...(result.nextColumn === undefined ? [] : [link("后面的列", { column: result.nextColumn })]),
    ];
    return [
      '<nav class="mobile-table-actions" aria-label="表头选项">',
      link(position.header ? "首行作数据" : "首行作表头", { row: 1, header: !position.header }),
      '</nav>',
      ...renderTablePreview(result, (index) => result.header?.[index] || `列 ${position.column + index}`,
        (index) => result.firstRow + index, navigation),
    ];
  })() : [
    `<p>${errors[result.status]}</p>`,
    ...(result.status === "invalid_encoding" && position.encoding === "auto"
      ? [link("用简体中文编码打开", { encoding: "gb18030" })] : []),
    ...(result.status === "out_of_range" ? [link("返回表格开头", { row: 1, column: 1 })] : []),
  ];
  return appLayout(fileName, "agent", [], [
    previewHeader(fileName, requestId, archiveHref),
    '<article class="mobile-card mobile-table-preview">',
    ...(result.status === "ok" || result.status === "out_of_range" ? [
      previewJumpForm(fileHref, "定位行列", [
        { name: "row", label: "行号", value: position.row },
        { name: "column", label: "列号", value: position.column },
      ], [
        ...(position.header ? [["header", "1"] as const] : []),
        ...(position.encoding !== "auto" ? [["encoding", position.encoding] as const] : []),
      ]),
    ] : []),
    ...body,
    `<a class="mobile-link" href="${escapeHtml(fileHref)}" download>下载原文件</a>`,
    "</article>",
  ].join("\n"));
}

export function renderMobileMarkdownPreview(
  fileName: string,
  fileHref: string,
  requestId: string,
  source: string,
  continuation?: {
    readonly offset: number;
    readonly totalBytes: number;
    readonly chunkBytes: number;
  },
  archiveHref?: string,
): string {
  const content = source.trim() === ""
    ? "<p>这个 Markdown 文件没有内容。</p>"
    : `<div id="pi-markdown-preview" class="mobile-markdown">${
        continuation === undefined
          ? renderMobileMarkdown(source)
          : renderMobileMarkdownStreaming(source)
      }</div>`;
  const more = continuation === undefined
    ? []
    : [
        `<div id="pi-markdown-continuation" class="mobile-text-continuation" data-preview-href="${escapeHtml(fileHref)}/preview" data-preview-offset="${continuation.offset}" data-preview-total="${continuation.totalBytes}" data-preview-chunk-bytes="${continuation.chunkBytes}">`,
        '<p class="meta">文件较长，继续向下滚动读取更多。</p>',
        '<button id="pi-markdown-more" type="button">继续读取</button>',
        '<p id="pi-markdown-progress" class="meta" role="status" aria-live="polite"></p>',
        "</div>",
      ];
  return appLayout(fileName, "agent", [], [
    previewHeader(fileName, requestId, archiveHref),
    '<article class="mobile-card mobile-markdown-preview">',
    content,
    ...more,
    `<a class="mobile-link" href="${escapeHtml(fileHref)}" download>下载原文件</a>`,
    "</article>",
  ].join("\n"));
}

export function renderMobileArchivePreview(
  fileName: string,
  fileHref: string,
  requestId: string,
  listing: PrivateArchiveListing,
): string {
  const back = `/mobile/agent/${encodeURIComponent(requestId)}/page`;
  const entries = listing.entries.map((entry) => {
    const kind = mobileAgentPreviewKind(entry.path, mobileAgentFileMimeType(entry.path));
    const inWorkbench = canPreviewMobileArchiveEntry(kind);
    const entryHref = `${fileHref}/preview/archive/${entry.index}${inWorkbench ? "/preview" : ""}`;
    const details = [
      fileSizeLabel(entry.byte_length),
      ...(entry.protected ? ["已加密，无法预览"] : []),
    ].join(" · ");
    const content = `<strong>${escapeHtml(entry.path)}</strong><span>${details}</span><small>${
      entry.protected ? "下载压缩包" : "打开"
    }</small>`;
    return entry.protected
      ? `<li class="mobile-archive-entry is-protected">${content}</li>`
      : `<li><a class="mobile-file-link" href="${escapeHtml(entryHref)}"${inWorkbench ? ' data-agent-navigation="open"' : ' target="_blank" rel="noreferrer"'}>${content}</a></li>`;
  });
  const summary = listing.truncated
    ? `共 ${listing.total_entries} 个条目，先显示前 ${listing.entries.length} 个文件。`
    : `共 ${listing.total_entries} 个条目，其中 ${listing.entries.length} 个文件可查看。`;
  return appLayout(fileName, "agent", [], [
    `<header class="mobile-header"><a class="mobile-back" data-agent-navigation="return" href="${back}">← 返回原请求</a><h1>${escapeHtml(fileName)}</h1></header>`,
    '<article class="mobile-card mobile-archive-preview">',
    `<p class="meta">${summary}</p>`,
    ...(listing.skipped_unsafe > 0
      ? [`<p class="meta">已隐藏 ${listing.skipped_unsafe} 个路径不安全的条目。</p>`]
      : []),
    ...(entries.length === 0
      ? ["<p>这个压缩包没有可查看的文件。</p>"]
      : [`<ul class="mobile-list mobile-file-list">${entries.join("")}</ul>`]),
    `<a class="mobile-link" href="${escapeHtml(fileHref)}" download>下载压缩包</a>`,
    "</article>",
  ].join("\n"));
}

export function renderMobileTextPreview(
  fileName: string,
  fileHref: string,
  requestId: string,
  source: string,
  truncated: boolean,
  continuation?: {
    readonly offset: number;
    readonly totalBytes: number;
    readonly chunkBytes: number;
    readonly encoding: PrivateTextEncoding;
  },
  archiveHref?: string,
): string {
  const more = truncated && continuation !== undefined
    ? [
        `<div id="pi-text-continuation" class="mobile-text-continuation" data-preview-href="${escapeHtml(fileHref)}" data-preview-offset="${continuation.offset}" data-preview-total="${continuation.totalBytes}" data-preview-chunk-bytes="${continuation.chunkBytes}" data-preview-encoding="${continuation.encoding}">`,
        '<p class="meta">文件较长，继续向下滚动读取更多。</p>',
        '<button id="pi-text-more" type="button">继续读取</button>',
        '<p id="pi-text-progress" class="meta" role="status" aria-live="polite"></p>',
        "</div>",
      ]
    : [];
  return appLayout(fileName, "agent", [], [
    previewHeader(fileName, requestId, archiveHref),
    '<article class="mobile-card mobile-text-preview">',
    `<pre id="pi-text-preview">${escapeHtml(source)}</pre>`,
    ...more,
    `<a class="mobile-link" href="${escapeHtml(fileHref)}" download>下载原文件</a>`,
    "</article>",
  ].join("\n"));
}

export function renderMobilePdfPreview(
  fileName: string,
  fileHref: string,
  requestId: string,
  page: number,
  result: PrivatePdfResult,
  archiveHref?: string,
): string {
  const previewHref = (number: number) => `${fileHref}/preview?page=${number}`;
  const errors = {
    page_out_of_range: "没有这一页。",
    password_required: "这个 PDF 需要密码，可以下载后打开。",
    invalid_pdf: "这个 PDF 暂时无法预览。",
  } as const;
  return appLayout(fileName, "agent", [], [
    previewHeader(fileName, requestId, archiveHref),
    '<article class="mobile-card mobile-result-image">',
    ...(result.status === "ok" ? [
      `<p class="meta">第 ${page} 页，共 ${result.page_count} 页</p>`,
      ...(result.page_count > 1 ? [previewJumpForm(fileHref, "跳到指定页", [{ name: "page", label: "页码", value: page }])] : []),
      `<img src="${escapeHtml(`${fileHref}/preview/image?page=${page}`)}" alt="PDF 第 ${page} 页">`,
      '<nav class="mobile-range-presets" aria-label="PDF 翻页">',
      ...(page > 1 ? [previewPageLink("上一页", previewHref(page - 1))] : []),
      ...(page < result.page_count ? [previewPageLink("下一页", previewHref(page + 1))] : []),
      '</nav>',
    ] : [
      `<p>${errors[result.status]}</p>`,
      ...(result.status === "page_out_of_range" ? [previewPageLink("查看第一页", previewHref(1))] : []),
    ]),
    `<a class="mobile-link" href="${escapeHtml(fileHref)}" download>下载原文件</a>`,
    '</article>',
  ].join("\n"));
}

function worksheetColumnName(column: number): string {
  let label = "";
  for (let value = column; value > 0; value = Math.floor((value - 1) / 26)) {
    label = String.fromCharCode(65 + (value - 1) % 26) + label;
  }
  return label;
}

function renderWorksheetPreview(
  fileHref: string,
  section: number,
  position: WorksheetPosition,
  worksheet: WorksheetPreview,
): string[] {
  const link = (label: string, row: number, column: number) =>
    previewPageLink(label, `${fileHref}/preview?section=${section}&row=${row}&column=${column}`);
  if (worksheet.status === "empty") return ["<p>这张工作表没有数据。</p>"];
  if (worksheet.status === "out_of_range") {
    return ["<p>这里没有可预览的行列。</p>", link("回到工作表开头", 1, 1)];
  }
  const previousColumn = previousTableColumn(position.column);
  return renderTablePreview(
    worksheet, (index) => worksheetColumnName(position.column + index),
    (index) => worksheet.rowNumbers[index]!,
    [
      ...(worksheet.previousRow === undefined ? [] : [link("前面的行", worksheet.previousRow, position.column)]),
      ...(worksheet.nextRow === undefined ? [] : [link("后面的行", worksheet.nextRow, position.column)]),
      ...(previousColumn === undefined ? [] : [link("前面的列", position.row, previousColumn)]),
      ...(worksheet.nextColumn === undefined ? [] : [link("后面的列", position.row, worksheet.nextColumn)]),
    ],
  );
}

export function renderMobileOfficePreview(
  fileName: string,
  fileHref: string,
  requestId: string,
  { section, offset, worksheet }: Omit<OfficeSectionInput, "max_chars">,
  result: OfficeSection,
  archiveHref?: string,
): string {
  const previewHref = (part: number, start = 0) =>
    `${fileHref}/preview?section=${part}${worksheet === undefined ? `&offset=${start}` : ""}`;
  const grid = result.status === "ok" && worksheet !== undefined && result.worksheet !== undefined
    ? renderWorksheetPreview(fileHref, section, worksheet, result.worksheet) : undefined;
  const errorMessage = {
    section_out_of_range: "这里没有可预览的内容。",
    protected_or_legacy: "文件可能已加密或使用旧版 Office 格式。",
    invalid_office: "这个文件暂时无法预览。",
    office_too_large: "文件内容超出预览容量。",
  } as const;
  return appLayout(fileName, "agent", [], [
    previewHeader(fileName, requestId, archiveHref),
    worksheet === undefined ? '<article class="mobile-card">' : '<article class="mobile-card mobile-table-preview">',
    ...(result.status === "ok" ? [
      `<h2>${escapeHtml(result.title)}</h2>`,
      `<p class="meta">${worksheet === undefined ? "" : "工作表 "}${section} / ${result.section_count}</p>`,
      ...(worksheet === undefined ? [] : [previewJumpForm(fileHref, "定位工作表和单元格", [
        { name: "section", label: "工作表序号", value: section },
        { name: "row", label: "行号", value: worksheet.row },
        { name: "column", label: "列（如 D）", value: worksheetColumnName(worksheet.column) },
      ])]),
      ...(grid ?? [`<pre>${escapeHtml(result.content || "本节没有可预览的文字。")}</pre>`]),
      '<nav aria-label="预览导航" class="mobile-range-presets">',
      ...(offset > 0 ? [previewPageLink("回到本节开头", previewHref(section))] : []),
      ...(result.next_offset === undefined ? [] : [previewPageLink("继续阅读本节", previewHref(section, result.next_offset))]),
      ...(section > 1 ? [previewPageLink(worksheet === undefined ? "上一节" : "上一张工作表", previewHref(section - 1))] : []),
      ...(section < result.section_count ? [previewPageLink(worksheet === undefined ? "下一节" : "下一张工作表", previewHref(section + 1))] : []),
      '</nav>',
    ] : [`<p>${errorMessage[result.status]}</p>`,
      ...(result.status === "section_out_of_range" && result.section_count > 0 ?
        [previewPageLink(worksheet === undefined ? "查看第一节" : "查看第一张工作表", previewHref(1))] : []),
    ]),
    `<a class="mobile-link" href="${escapeHtml(fileHref)}" download>下载原文件</a>`,
    '</article>',
  ].join("\n"));
}

export function renderMobileAgentOutputImagePreview(fileName: string, fileHref: string, requestId: string, archiveHref?: string): string {
  return appLayout(fileName, "agent", [], [
    previewHeader(fileName, requestId, archiveHref),
    '<article class="mobile-card mobile-result-image">',
    `<img src="${escapeHtml(fileHref)}" alt="${escapeHtml(fileName)}">`,
    `<a class="mobile-link" href="${escapeHtml(fileHref)}" download>下载原图</a>`,
    '</article>',
  ].join("\n"));
}

function agentOutputsSection(view: MobileAgentRequestView): readonly string[] {
  const outputs = view.outputs ?? [];
  if (outputs.length === 0) return [];
  const images = outputs.filter((output) => output.kind === "image");
  const files = outputs.filter((output) => output.kind === "file");
  return [
    '<section class="mobile-card mobile-agent-outputs-card"><h2>结果附件</h2>',
    ...(images.length === 0
      ? []
      : [
          '<div class="mobile-agent-image-gallery">',
          ...images.map(
            (image) =>
              `<a data-agent-navigation="open" href="${escapeHtml(`${image.href}/preview`)}"><img src="${escapeHtml(image.href)}" alt="${escapeHtml(image.name)}" loading="lazy"></a>`,
          ),
          "</div>",
        ]),
    ...(files.length === 0
      ? []
      : [
          '<ul class="mobile-list mobile-file-list">',
          ...files.map(agentFileItem),
          "</ul>",
        ]),
    "</section>",
  ];
}

function handoffOptionValue(option: MobileAgentHandoffOption): string {
  const ref =
    option.kind === "action_preview"
      ? {
          kind: option.kind,
          ledger: option.ledger,
          object_id: option.object_id,
          revision: option.revision,
        }
      : {
          kind: option.kind,
          object_id: option.object_id,
          revision: option.revision,
        };
  return encodeURIComponent(JSON.stringify(ref));
}

function handoffChooser(
  options: readonly MobileAgentHandoffOption[],
): readonly string[] {
  return [
    `<details id="pi-agent-handoff-panel" class="mobile-agent-handoff"${options.length === 0 ? " hidden" : ""}>`,
    '<summary>关联现有项目（可选）</summary>',
    '<label for="pi-agent-handoff">选择要关联的项目</label>',
    '<select id="pi-agent-handoff">',
    '<option value="">不关联</option>',
    ...options.map(
      (option) =>
        `<option value="${escapeHtml(handoffOptionValue(option))}">${escapeHtml(
          option.label,
        )}</option>`,
    ),
    "</select>",
    "</details>",
  ];
}

function handoffSection(view: MobileAgentRequestView): readonly string[] {
  const handoff = view.handoff;
  if (handoff === undefined) return [];
  const status =
    handoff.link_state === "current"
      ? `<p><a class="mobile-link" href="${escapeHtml(handoff.href)}">${escapeHtml(
          handoff.label,
        )}</a></p>`
      : handoff.link_state === "stale"
        ? "<p><strong>关联对象已更新。</strong>请从工作台打开最新版本。</p>"
        : "<p><strong>关联对象已不存在。</strong>本次答复仍保留，原项目无法再打开。</p>";
  return [
    '<section class="mobile-card"><h2>相关项目</h2>',
    status,
    "</section>",
  ];
}

type CreatedArtifact = Exclude<
  NonNullable<MobileAgentRequestView["artifacts"]>[number],
  {
    kind:
      | "email_source"
      | "mobile_agent_request"
      | "proposal"
      | "pc_pdf"
      | "pc_workbook"
      | "pc_file";
  }
>;

type RelatedConversationArtifact = Extract<
  NonNullable<MobileAgentRequestView["artifacts"]>[number],
  { kind: "mobile_agent_request" }
>;

type EmailSourceArtifact = Extract<
  NonNullable<MobileAgentRequestView["artifacts"]>[number],
  { kind: "email_source" }
>;

type PcFileSourceArtifact = Extract<
  NonNullable<MobileAgentRequestView["artifacts"]>[number],
  { kind: "pc_pdf" | "pc_workbook" | "pc_file" }
>;

type ProposalArtifact = Extract<
  NonNullable<MobileAgentRequestView["artifacts"]>[number],
  { kind: "proposal" }
>;

const ARTIFACT_KIND_LABELS: Readonly<Record<CreatedArtifact["kind"], string>> = Object.freeze({
  course_upload_plan: "作业文件预览",
  email_draft: "本地邮件草稿",
  cloud_draft_create: "云草稿计划",
  inbox_item: "待整理事项",
  fact: "记忆",
  commitment: "事务候选",
  commitment_candidate: "事务候选",
  action_preview: "待批准预览",
});

function artifactOutcome(artifact: CreatedArtifact): string {
  switch (artifact.kind) {
    case "course_upload_plan":
      return "文件已核对，等待批准，尚未上传或提交。";
    case "email_draft":
      return "草稿已保存在本机，尚未批准或发送。";
    case "cloud_draft_create":
      return "查看计划或核对草稿创建结果。";
    case "inbox_item":
      return "已放入私密收集箱，等待你整理。";
    case "fact":
      return "查看这条记忆及可用操作。";
    case "commitment":
      return "Pi 已整理事务字段，等待你确认。";
    case "commitment_candidate":
      return "Pi 已整理事务字段，等待你确认。";
    case "action_preview":
      return "最终内容已准备，尚未批准或执行。";
  }
}

function artifactLinkLabel(artifact: CreatedArtifact): string {
  switch (artifact.kind) {
    case "course_upload_plan":
      return "查看文件";
    case "email_draft":
      return "打开草稿";
    case "cloud_draft_create":
      return "打开云草稿计划";
    case "inbox_item":
      return "打开事项";
    case "fact":
      return "核对记忆";
    case "commitment":
      return "核对事务";
    case "commitment_candidate":
      return "核对事务";
    case "action_preview":
      return "打开最终预览";
  }
}

function artifactCard(artifact: CreatedArtifact): string {
  const label = escapeHtml(artifact.label);
  if (artifact.link_state !== "current") {
    const state =
      artifact.link_state === "stale" ? "内容已更新" : "对象已删除";
    const detail =
      artifact.link_state === "stale"
        ? "为保留这次请求的原结果，不会自动跳到新版本。请从最新内容重新查看。"
        : "这次请求和答复仍保留，原对象已经无法打开。";
    return [
      '<li class="mobile-artifact mobile-artifact-inactive">',
      `<div class="mobile-row"><h3>${label}</h3><span class="mobile-state">${state}</span></div>`,
      `<p>${detail}</p></li>`,
    ].join("");
  }
  if (artifact.kind === "course_upload_plan" && artifact.course_upload !== undefined) {
    const { due_at, files } = artifact.course_upload;
    return [
      '<li class="mobile-artifact"><div class="mobile-artifact-link">',
      `<div class="mobile-row"><h3>${label}</h3><span class="mobile-artifact-kind">${ARTIFACT_KIND_LABELS[artifact.kind]}</span></div>`,
      ...(due_at === undefined ? [] : [`<p class="meta">截止 ${deadline(due_at)}</p>`]),
      `<ul>${files.map((file) => `<li>${escapeHtml(file.name)} · ${fileSizeLabel(file.byte_length)}</li>`).join("")}</ul>`,
      `<p>${artifactOutcome(artifact)}</p>`,
      "</div></li>",
    ].join("");
  }
  return [
    '<li class="mobile-artifact">',
    `<a class="mobile-artifact-link" href="${escapeHtml(artifact.href)}">`,
    `<div class="mobile-row"><h3>${label}</h3><span class="mobile-artifact-kind">${ARTIFACT_KIND_LABELS[artifact.kind]}</span></div>`,
    `<p>${artifactOutcome(artifact)}</p>`,
    `<span class="mobile-artifact-action">${artifactLinkLabel(artifact)}<span aria-hidden="true">›</span></span>`,
    "</a></li>",
  ].join("");
}

function artifactSection(view: MobileAgentRequestView): readonly string[] {
  const artifacts = view.artifacts?.filter(
    (artifact) =>
      artifact.kind !== "email_source" &&
      artifact.kind !== "mobile_agent_request" &&
      artifact.kind !== "proposal" &&
      artifact.kind !== "pc_pdf" &&
      artifact.kind !== "pc_workbook" &&
      artifact.kind !== "pc_file",
  ) ?? [];
  if (artifacts.length === 0) return [];
  return [
    '<section class="mobile-card mobile-result-card"><h2>本次结果</h2>',
    `<ul class="mobile-list mobile-artifact-list">${artifacts.map(artifactCard).join("\n")}</ul>`,
    "</section>",
  ];
}

function proposalArtifactSection(view: MobileAgentRequestView): readonly string[] {
  const proposals = view.artifacts?.filter(
    (artifact): artifact is ProposalArtifact => artifact.kind === "proposal",
  ) ?? [];
  if (proposals.length === 0) return [];
  const items = proposals.map((proposal) =>
    proposal.link_state === "current"
      ? [
          '<li class="mobile-artifact"><a class="mobile-artifact-link" data-agent-navigation ',
          `href="${escapeHtml(proposal.href)}">`,
          `<div class="mobile-row"><h3>${escapeHtml(proposal.label)}</h3>`,
          '<span class="mobile-artifact-kind">提案</span></div>',
          '<p>Pi 根据当前事项整理，批准前仍由你决定。</p>',
          '<span class="mobile-artifact-action">查看提案<span aria-hidden="true">›</span></span>',
          "</a></li>",
        ].join("")
      : [
          '<li class="mobile-artifact mobile-artifact-inactive">',
          `<div class="mobile-row"><h3>${escapeHtml(proposal.label)}</h3>`,
          '<span class="mobile-state">已更新或暂不显示</span></div>',
          "<p>这次答复仍保留，提案当前不可打开。</p></li>",
        ].join(""),
  );
  return [
    '<section class="mobile-card mobile-result-card"><h2>本次找到的提案</h2>',
    `<ul class="mobile-list mobile-artifact-list">${items.join("\n")}</ul>`,
    "</section>",
  ];
}

function relatedConversationItem(conversation: RelatedConversationArtifact): string {
  return (
    conversation.link_state === "current"
      ? conversation.continue_href === undefined
        ? [
            '<li class="mobile-artifact"><a class="mobile-artifact-link" ',
            `href="${escapeHtml(conversation.href)}">`,
            `${escapeHtml(conversation.label)}`,
            '<span class="mobile-artifact-action">打开原对话<span aria-hidden="true">›</span></span>',
            "</a></li>",
          ].join("")
        : [
            '<li class="mobile-artifact mobile-related-conversation">',
            '<a class="mobile-artifact-link" ',
            `href="${escapeHtml(conversation.continue_href)}">`,
            `<strong>${escapeHtml(conversation.label)}</strong>`,
            '<span class="mobile-artifact-action">继续对话<span aria-hidden="true">→</span></span>',
            "</a>",
            `<a class="mobile-artifact-secondary" href="${escapeHtml(conversation.href)}">查看原对话</a>`,
            "</li>",
          ].join("")
      : `<li class="mobile-artifact mobile-artifact-inactive"><div class="mobile-row"><strong>相关对话</strong><span class="mobile-state">已不可用</span></div><p>原对话已被清除，本次答复仍保留。</p></li>`
  );
}

function emailSourceItem(source: EmailSourceArtifact): string {
  return (
    source.link_state === "current"
      ? [
          '<li class="mobile-artifact"><a class="mobile-artifact-link" ',
          `href="${escapeHtml(source.href)}">`,
          '<div class="mobile-row"><strong>',
          escapeHtml(source.label),
          '</strong><span class="mobile-artifact-kind">邮件</span></div>',
          '<span class="mobile-artifact-action">查看原邮件<span aria-hidden="true">›</span></span>',
          "</a></li>",
        ].join("")
      : [
          '<li class="mobile-artifact mobile-artifact-inactive">',
          '<div class="mobile-row"><strong>参考邮件</strong><span class="mobile-state">',
          source.link_state === "stale" ? "已更新" : "已不可用",
          '</span></div><p>',
          source.link_state === "stale"
            ? "原邮件已有新版本，请从工作台查看最新内容。"
            : "原邮件已被删除或不再可用。",
          "</p></li>",
        ].join("")
  );
}

function documentSourceItem(source: MobileAgentDocumentSource): string {
  return [
    '<li class="mobile-artifact"><a class="mobile-artifact-link" ',
    `href="${escapeHtml(source.source_url)}" rel="noopener noreferrer">`,
    '<div class="mobile-row"><strong>',
    escapeHtml(source.title),
    '</strong><span class="mobile-artifact-kind">云文档</span></div>',
    '<span class="mobile-artifact-action">打开原文<span aria-hidden="true">↗</span></span>',
    "</a></li>",
  ].join("");
}

function groupMessageSourceItem(source: MobileAgentGroupMessageLink): string {
  return [
    '<li class="mobile-artifact"><a class="mobile-artifact-link" ',
    `href="${escapeHtml(source.href)}">`,
    '<div class="mobile-row"><strong>',
    escapeHtml(source.group_title),
    '</strong><span class="mobile-artifact-kind">群消息</span></div>',
    `<p class="meta">${deadline(source.sent_at)}</p>`,
    '<span class="mobile-artifact-action">查看原消息<span aria-hidden="true">›</span></span>',
    "</a></li>",
  ].join("");
}

function pcFileSourceItem(source: PcFileSourceArtifact): string {
  if (source.link_state !== "current") {
    return [
      '<li class="mobile-artifact mobile-artifact-inactive">',
      `<div class="mobile-row"><strong>${escapeHtml(source.label)}</strong>`,
      `<span class="mobile-state">${source.link_state === "stale" ? "已更新" : "已不可用"}</span></div>`,
      "<p>电脑原件版本已变化或无法打开，本次答复仍保留。</p></li>",
    ].join("");
  }
  const kind =
    source.kind === "pc_pdf" ? "电脑 PDF" : source.kind === "pc_workbook" ? "电脑表格" : "电脑文件";
  const action =
    source.kind === "pc_pdf" ? "打开 PDF" : source.kind === "pc_workbook" ? "打开表格" : "打开文件";
  return [
    '<li class="mobile-artifact"><a class="mobile-artifact-link" ',
    `href="${escapeHtml(source.href)}">`,
    `<div class="mobile-row"><strong>${escapeHtml(source.label)}</strong>`,
    `<span class="mobile-artifact-kind">${kind}</span></div>`,
    '<p>Pi 在本次答复中读取了这台电脑上的原件。</p>',
    `<span class="mobile-artifact-action">${action}<span aria-hidden="true">›</span></span>`,
    "</a></li>",
  ].join("");
}

function evidenceSection(view: MobileAgentRequestView): readonly string[] {
  const conversations = view.artifacts?.filter(
    (artifact): artifact is RelatedConversationArtifact =>
      artifact.kind === "mobile_agent_request",
  ) ?? [];
  const emails = view.artifacts?.filter(
    (artifact): artifact is EmailSourceArtifact => artifact.kind === "email_source",
  ) ?? [];
  const pcFiles = view.artifacts?.filter(
    (artifact): artifact is PcFileSourceArtifact =>
      artifact.kind === "pc_pdf" ||
      artifact.kind === "pc_workbook" ||
      artifact.kind === "pc_file",
  ) ?? [];
  const groups = view.group_message_sources ?? [];
  const documents = view.document_sources ?? [];
  const count = conversations.length + emails.length + pcFiles.length + groups.length + documents.length;
  if (count === 0) return [];
  return [
    '<details class="mobile-card mobile-evidence-card">',
    `<summary>本次依据 <span class="mobile-count">${count}</span></summary>`,
    '<p class="meta">这里只列出 Pi 实际查阅、且宿主能够定位的原件。</p>',
    '<ul class="mobile-list mobile-artifact-list">',
    ...groups.map(groupMessageSourceItem),
    ...documents.map(documentSourceItem),
    ...emails.map(emailSourceItem),
    ...pcFiles.map(pcFileSourceItem),
    ...conversations.map(relatedConversationItem),
    "</ul></details>",
  ];
}

export function renderMobileAgentGroupMessagePage(
  requestId: string,
  message: ConversationMessageSourcePreview | string,
  sourceIndex = 1,
): string {
  const back = `/mobile/agent/${encodeURIComponent(requestId)}/page`;
  const resources = typeof message === "string" ? [] : message.resources ?? [];
  const resourceHref = (resource: ConversationMessageResource) =>
    `/mobile/agent/${encodeURIComponent(requestId)}/group-message/${sourceIndex}/resources/${resource.index}`;
  const images = resources.filter((resource) => resource.kind === "image");
  const files = resources.filter((resource) => resource.kind !== "image");
  const fileItems = files.map((resource) => {
    const href = resourceHref(resource);
    const previewKind = mobileAgentPreviewKind(
      resource.name,
      resource.mime_type ?? "application/octet-stream",
    );
    if (previewKind === "audio" || previewKind === "video") {
      const media = previewKind === "audio"
        ? `<audio controls preload="none" src="${escapeHtml(href)}"><a href="${escapeHtml(href)}">播放音频</a></audio>`
        : `<video controls preload="none" playsinline src="${escapeHtml(href)}"><a href="${escapeHtml(href)}">播放视频</a></video>`;
      return [
        '<li class="mobile-file-link mobile-media-preview">',
        `<strong>${escapeHtml(resource.name)}</strong>`,
        media,
        `<a class="mobile-media-download" href="${escapeHtml(href)}" download>下载原件</a>`,
        "</li>",
      ].join("");
    }
    const action = previewKind === "download" || previewKind === "office" ||
        previewKind === "archive"
      ? "下载附件"
      : "打开附件";
    return [
      '<li><a class="mobile-file-link" href="',
      escapeHtml(href),
      '" target="_blank" rel="noreferrer">',
      `<strong>${escapeHtml(resource.name)}</strong>`,
      `<small>${action}</small>`,
      "</a></li>",
    ].join("");
  });
  const resourceSection = resources.length === 0 ? [] : [
    "<h3>消息附件</h3>",
    ...(images.length === 0
      ? []
      : [
          '<div class="mobile-agent-image-gallery">',
          ...images.map((resource) => {
            const href = resourceHref(resource);
            return `<a href="${escapeHtml(href)}" target="_blank" rel="noreferrer"><img src="${escapeHtml(href)}" alt="${escapeHtml(resource.name)}" loading="lazy"></a>`;
          }),
          "</div>",
        ]),
    ...(fileItems.length === 0
      ? []
      : [`<ul class="mobile-list mobile-file-list">${fileItems.join("")}</ul>`]),
  ];
  return appLayout("群消息原文", "agent-group-message", [], [
    `<header class="mobile-header"><a class="mobile-back" href="${back}">← 返回原请求</a><h1>群消息原文</h1></header>`,
    typeof message === "string"
      ? `<section class="mobile-card"><p>${escapeHtml(message)}</p></section>`
      : [
          `<article class="mobile-card"><h2>${escapeHtml(message.group_title)}</h2>`,
          `<p class="meta">${escapeHtml(message.sender_label)} · ${deadline(message.sent_at)}</p>`,
          `<pre>${escapeHtml(message.content)}</pre>`,
          message.resources_require_refresh ? "<p>请让 Pi 重新查阅这条群消息以打开附件。</p>" : "",
          ...resourceSection,
          "</article>",
        ].join(""),
  ].join("\n"));
}

function agentActiveActions(
  modelOptions: readonly MobileAgentModelOption[] = [],
  modelSettings?: MobileAgentModelSettings | undefined,
): string {
  return [
    '<section id="pi-agent-active-actions" class="mobile-card mobile-agent-active-actions">',
    agentModelSettingsControl(modelOptions, modelSettings, "active"),
    '<details class="mobile-agent-supplement">',
    '<summary>引导当前处理</summary>',
    '<p class="meta" id="pi-agent-supplement-hint">发送后，Pi 会在当前步骤安全结束后采用；不会重放已经完成的步骤。</p>',
    '<label class="mobile-visually-hidden" for="pi-agent-supplement">引导当前处理</label>',
    `<textarea id="pi-agent-supplement" rows="4" maxlength="${MOBILE_AGENT_REQUEST_MAX_CHARS}" aria-describedby="pi-agent-supplement-hint"></textarea>`,
    '<button id="pi-agent-supplement-send" class="mobile-primary" type="button">发送引导</button>',
    "</details>",
    '<button id="pi-agent-clear-queue" class="mobile-agent-queue-clear" type="button" hidden>撤回排队引导</button>',
    '<button id="pi-agent-stop" class="mobile-agent-stop" type="button">停止本次处理</button>',
    "</section>",
  ].join("\n");
}

function proactiveProposalSection(prompt: SuggestionPromptDetail, phase?: MobileProposalRevisionPhase): readonly string[] {
  const heading = [
    '<section class="mobile-card mobile-proposal-detail" aria-labelledby="pi-proposal-title">',
    `<span class="mobile-state">${PROACTIVE_KIND_LABELS[prompt.kind]} · ${PROACTIVE_TIME_LABELS[prompt.time_bucket]}</span>`,
    `<h2 id="pi-proposal-title">${escapeHtml(prompt.title)}</h2>`,
  ];
  if (prompt.disposition !== undefined) {
    const message = prompt.disposition === "dismissed" ? "已关闭这版提案；来源有新进展时会重新出现。" : "已设为稍后。到期后仍有效的提案会回到待处理。";
    return [...heading, `<p role="status">${message}</p>`, "</section>"];
  }
  const promptId = escapeHtml(prompt.prompt_id);
  const revisionStage = phase === undefined ? undefined : MOBILE_PROPOSAL_REVISION_STAGES[phase];
  return [
    ...heading,
    "<h3>事项概览</h3>",
    `<p>${escapeHtml(prompt.overview)}</p>`,
    ...(prompt.calendar_event === undefined ? [] : [
      "<h3>来源日程</h3>",
      `<p><strong>${escapeHtml(prompt.calendar_event.title)}</strong><br>${escapeHtml(calendarProposalTime(prompt.calendar_event))}</p>`,
    ]),
    "<h3>调研结论</h3>",
    `<ul class="mobile-proposal-facts">${prompt.facts
      .map((fact) => `<li>${escapeHtml(fact)}</li>`)
      .join("")}</ul>`,
    "<h3>行动计划</h3>",
    `<ol class="mobile-proposal-steps">${prompt.action_steps
      .map((step) => `<li>${escapeHtml(step)}</li>`)
      .join("")}</ol>`,
    `<details><summary>查看后续处理内容</summary><p>${escapeHtml(proactivePreparationText(prompt)).replaceAll("\n", "<br>")}</p></details>`,
    '<p class="mobile-proposal-boundary">批准后只继续调研和准备；发送、提交等外部操作仍需最终预览确认。</p>',
    `<button id="pi-proposal-approve" class="mobile-primary" type="button" data-proposal-id="${promptId}">批准提案</button>`,
    '<div class="mobile-actions">',
    `<button id="pi-proposal-snooze" class="mobile-prompt-pick" type="button" data-proposal-id="${promptId}">稍后处理</button>`,
    `<button id="pi-proposal-dismiss" class="mobile-prompt-pick" type="button" data-proposal-id="${promptId}">关闭提案</button>`,
    "</div>",
    `<details${revisionStage === undefined ? "" : " open"}><summary>提出修改意见</summary>`,
    '<label class="mobile-visually-hidden" for="pi-proposal-feedback">修改意见</label>',
    `<textarea id="pi-proposal-feedback" rows="3" maxlength="${MAX_PROPOSAL_FEEDBACK_CHARS}" placeholder="例如：只准备会议提纲，暂不拟邮件"></textarea>`,
    `<button id="pi-proposal-revise" class="mobile-prompt-pick" type="button" data-proposal-id="${promptId}">生成新版提案</button>`,
    `<div id="pi-proposal-revision-progress" class="mobile-proposal-revision-progress"${revisionStage === undefined ? " hidden" : ' data-resume-revision="true"'}>`,
    `<p id="pi-proposal-revision-stage" class="meta" role="status">${revisionStage?.label ?? ""}</p>`,
    `<progress id="pi-proposal-revision-meter" aria-label="提案修订进度" max="3" value="${revisionStage?.value ?? 0}"></progress>`,
    '</div>',
    "</details>",
    MOBILE_STATUS,
    "</section>",
  ];
}

export function renderMobileProactiveProposalPage(prompt: SuggestionPromptDetail, csrfToken: string, phase?: MobileProposalRevisionPhase): string {
  return appLayout("审阅提案", "agent", [["pi-csrf", csrfToken]], [
    '<header class="mobile-header"><a class="mobile-back" data-agent-navigation="return" href="/mobile/agent/proposals/page">← 提案</a>',
    `<h1>${prompt.disposition === "dismissed" ? "提案已关闭" : prompt.disposition === "snoozed" ? "已设为稍后" : "审阅提案"}</h1>`,
    ...(prompt.disposition === undefined
      ? ['<p class="meta">先审阅事项和准备步骤，再决定是否让 Pi 继续。</p>']
      : []),
    "</header>",
    ...proactiveProposalSection(prompt, phase),
  ].join("\n"));
}

export function renderMobileProactiveUnavailablePage(retryHref?: string): string {
  const title = retryHref === undefined ? "这版提案已失效" : "暂时无法核对日程";
  const message = retryHref === undefined
    ? "来源或提案版本已有变化。可以到提案列表查看目前可处理的事项。"
    : "日程恢复后可继续查看原提案。";
  return appLayout(title, "agent", [], [
    `<header class="mobile-header"><h1>${title}</h1></header>`,
    '<section class="mobile-card">',
    `<p>${message}</p>`,
    ...(retryHref === undefined ? [] : [
      `<a class="mobile-primary mobile-link" href="${escapeHtml(retryHref)}">重新核对</a>`,
    ]),
    `<a class="${retryHref === undefined ? "mobile-primary mobile-link" : "mobile-back"}" href="/mobile/agent/proposals/page">查看当前提案</a>`,
    "</section>",
  ].join("\n"));
}

/** 首页「问 Pi」的新请求页；请求标识固定在本次页面中，网络重试保持幂等。 */
export function renderMobileAgentPage(
  requestId: string,
  csrfToken: string,
  handoffOptions: readonly MobileAgentHandoffOption[] = [],
  modelOptions: readonly MobileAgentModelOption[] = [],
  modelSettings?: MobileAgentModelSettings | undefined,
  modelConfigRevision?: string | undefined,
  publicQuotaHtml = "",
  voiceEnabled = false,
): string {
  const body = [
    '<header class="mobile-header"><a class="mobile-back" data-agent-navigation="return" data-workbench-page="home" href="/mobile">← 待处理</a>',
    "<h1>新对话</h1>",
    '<p class="meta">直接描述任务。Pi 会按需查找资料和调用工具，需要你决定时再停下来。</p>',
    "</header>",
    agentInput("", requestId, handoffOptions, undefined, modelOptions, modelSettings, modelConfigRevision, undefined, publicQuotaHtml, voiceEnabled),
  ].join("\n");
  return appLayout("新对话", "agent", [
    ["pi-csrf", csrfToken],
    ...(modelConfigRevision === undefined
      ? []
      : [["pi-model-config-revision", modelConfigRevision] as const]),
  ], body);
}

export function renderMobileAgentContinuationPage(
  parent: MobileAgentRequestView,
  thread: MobileAgentThreadView,
  requestId: string,
  csrfToken: string,
  handoffOptions: readonly MobileAgentHandoffOption[] = [],
  modelOptions: readonly MobileAgentModelOption[] = [],
  defaultModelSettings?: MobileAgentModelSettings | undefined,
  modelConfigRevision?: string | undefined,
  publicQuotaHtml = "",
  voiceEnabled = false,
): string {
  const body = [
    `<header class="mobile-header"><a class="mobile-back" data-agent-navigation="return" href="/mobile/agent/${encodeURIComponent(parent.request_id)}/page">← 上一轮</a>`,
    "<h1>继续对话</h1>",
    agentContextLine(parent.context),
    '<a class="mobile-link" href="#pi-agent-input">跳到输入</a>',
    "</header>",
    '<section aria-label="对话前文">',
    ...(thread.truncated ? [`<p><a class="mobile-link" data-agent-navigation href="/mobile/agent/${encodeURIComponent(parent.request_id)}/thread/page">查看完整对话</a></p>`] : []),
    ...threadTurns(thread.turns),
    '</section>',
    agentInput(
      "",
      requestId,
      handoffOptions,
      parent.request_id,
      modelOptions,
      parent.model_settings ?? defaultModelSettings,
      modelConfigRevision,
      undefined,
      publicQuotaHtml,
      voiceEnabled,
    ),
  ].join("\n");
  return appLayout("继续对话", "agent", [
    ["pi-csrf", csrfToken],
    ...(modelConfigRevision === undefined
      ? []
      : [["pi-model-config-revision", modelConfigRevision] as const]),
  ], body);
}

function threadTurnBody(
  turn: MobileAgentThreadTurnView,
  current: boolean,
): readonly string[] {
  const state = AGENT_STATE_LABELS[turn.state];
  const error = agentErrorText(turn.error_code);
  return [
    `<div class="mobile-row"><strong>你</strong><span class="mobile-state">${state}</span></div>`,
    `<pre>${escapeHtml(turn.input)}</pre>`,
    ...(turn.response === undefined
      ? []
      : [
          "<h2>Pi</h2>",
          `<div class="mobile-markdown">${renderMobileMarkdown(turn.response)}</div>`,
        ]),
    ...(error === "" ? [] : [`<p class="meta">${escapeHtml(error)}</p>`]),
    `<p class="meta">${deadline(turn.created_at)}</p>`,
    `<a class="mobile-link" data-agent-navigation href="/mobile/agent/${encodeURIComponent(turn.request_id)}/page">${current ? "打开这一轮详情" : "查看这一轮"}</a>`,
  ];
}

function threadTurns(turns: readonly MobileAgentThreadTurnView[]): readonly string[] {
  return turns.map((turn, index) => {
    const current = index === turns.length - 1;
    const body = threadTurnBody(turn, current).join("\n");
    if (current) return `<article class="mobile-card mobile-agent-thread-turn">${body}</article>`;
    const summary = truncateDisplayText(turn.input.trim().replace(/\s+/gu, " "), 48);
    return [
      '<details class="mobile-card mobile-agent-thread-turn">',
      `<summary>${escapeHtml(summary.text)}</summary>`,
      body,
      '</details>',
    ].join("\n");
  });
}

/**
 * 一项任务的对话轮次。旧轮默认折叠，当前轮展开；底层 Pi Session、
 * 工具结果和内部标识都不进入页面。
 */
export function renderMobileAgentThreadPage(
  view: MobileAgentThreadView,
): string {
  if (view.forgotten === true) {
    return appLayout("对话已清除", "agent", [], [
      '<header class="mobile-header"><a class="mobile-back" data-agent-navigation="return" data-workbench-page="agent-history" href="/mobile/agent/history/page">← 对话记录</a><h1>这段对话已清除</h1></header>',
      '<section class="mobile-card"><p>原文、答复、附件和对话上下文已不再可用；其他栏目中已保存的结果不受影响。</p></section>',
    ].join("\n"));
  }
  return appLayout("对话详情", "agent", [], [
    '<header class="mobile-header"><a class="mobile-back" data-agent-navigation="return" data-workbench-page="home" href="/mobile">← 待处理</a><h1>对话详情</h1>',
    '<p class="meta">这里显示这段对话的每轮消息、答复和状态。</p></header>',
    ...(view.older_request_id !== undefined
      ? [`<p><a class="mobile-link" data-agent-navigation href="/mobile/agent/${encodeURIComponent(view.older_request_id)}/thread/page">查看更早的对话</a></p>`]
      : []),
    ...threadTurns(view.turns),
    '<p><a class="mobile-link" data-agent-navigation data-workbench-page="agent-history" href="/mobile/agent/history/page">全部对话记录</a></p>',
  ].join("\n"));
}

/** A retry edits and sends one text turn from a native Pi branch. */
export function renderMobileAgentRetryPage(
  source: MobileAgentRequestView,
  requestId: string,
  csrfToken: string,
  modelOptions: readonly MobileAgentModelOption[] = [],
  modelSettings?: MobileAgentModelSettings | undefined,
  modelConfigRevision?: string | undefined,
  publicQuotaHtml = "",
): string {
  const sourcePath = `/mobile/agent/${encodeURIComponent(source.request_id)}/page`;
  const attachmentCount = (source.images?.length ?? 0) + (source.files?.length ?? 0);
  const body = [
    `<header class="mobile-header"><a class="mobile-back" data-agent-navigation="return" href="${sourcePath}">← 原答复</a>`,
    "<h1>从这一轮重新尝试</h1>",
    '<p class="meta">Pi 会回到这一轮之前。后来的对话、旧答复和已有外部结果不会重放。</p>',
    ...(attachmentCount === 0
      ? []
      : [
          `<p class="meta">原附件 ${attachmentCount} 个。默认沿用；取消后可以换成本次附件。</p>`,
        ]),
    "</header>",
    ...agentInputAttachmentsSection(source, "原附件"),
    agentInput(
      source.input,
      requestId,
      [],
      source.request_id,
      modelOptions,
      source.model_settings ?? modelSettings,
      modelConfigRevision,
      attachmentCount === 0 ? undefined : source.request_id,
      publicQuotaHtml,
      false,
      source.request_id,
    ),
  ].join("\n");
  return appLayout("重新尝试", "agent", [
    ["pi-csrf", csrfToken],
    ...(modelConfigRevision === undefined
      ? []
      : [["pi-model-config-revision", modelConfigRevision] as const]),
  ], body);
}

function agentDataPanel(view: MobileAgentRequestView): string[] {
  return [
    '<details class="mobile-card mobile-agent-forget"><summary>对话数据</summary>',
    ...(view.can_compact_context ? [
      '<p class="meta">整理较早的内容，为后续对话留出空间。</p>',
      `<button id="pi-agent-compact" data-request-id="${escapeHtml(view.request_id)}" type="button">整理上下文</button>`,
      '<p id="pi-agent-compact-status" class="meta" role="status"></p>',
    ] : []),
    '<p class="meta">清除后，这段对话的原文、答复、附件和上下文将不再可用；其他栏目中已保存的结果不受影响。</p>',
    '<button id="pi-agent-forget" class="mobile-danger" type="button">清除这段对话</button></details>',
  ];
}

/** Static request page and authenticated stream completion share these cards. */
export function renderMobileDelegationSourcePage(requestId: string, source: DelegationSourcePreview): string {
  const lines = source.lines.map(({ number, text }) => {
    const row = `${number}  ${escapeHtml(text)}`;
    return number === source.line ? `<mark aria-current="location">${row}</mark>` : row;
  });
  return appLayout(source.path, "agent", [], [
    previewHeader(source.path, requestId),
    '<article class="mobile-card mobile-text-preview">',
    `<p class="meta">引用 · 第 ${source.line} 行</p>`,
    `<pre>${lines.join("\n")}</pre>`,
    "</article>",
  ].join("\n"));
}

export function renderMobileDelegationCards(view: Pick<MobileAgentRequestView, "request_id" | "delegations">): string {
  const labels = {
    proposed: "待确认", dispatching: "正在派发", running: "执行中", not_started: "未启动",
    cancel_requested: "正在确认停止", cancelled: "已停止", completed: "已完成", failed: "执行失败", unknown: "待核对",
  };
  const executorLabel = (executor: "codex" | "qoder") => executor === "codex" ? "Codex" : "Qoder";
  const endpoint = `/mobile/agent/${encodeURIComponent(view.request_id)}/delegation`;
  return (view.delegations ?? []).map((delegation) => {
    const { id, state, settings, result, options, recommendation } = delegation;
    const executor = settings?.executor ?? recommendation?.executor;
    const currentProgress = delegation.progress === undefined
      ? -1
      : DELEGATION_PROGRESS_PHASES.indexOf(delegation.progress.phase);
    return [
      `<section class="mobile-card" data-delegation-card="${escapeHtml(id)}" data-delegation-state="${state}" data-delegation-endpoint="${endpoint}">`,
      `<h2>${executor === undefined ? "委派任务" : `${executorLabel(executor)} 的${result === undefined ? "委派任务" : "委派结果"}`}</h2>`,
      `<p role="status" data-delegation-status>${labels[state]}</p>`,
      ...(state === "running" ? [
        `<p class="meta" aria-live="polite" data-delegation-progress${delegation.progress === undefined ? " hidden" : ""}>${
          delegation.progress === undefined ? "" : DELEGATION_PROGRESS_LABELS[delegation.progress.phase]
        }</p>`,
      ] : []),
      `<p>${escapeHtml(delegation.brief)}</p>`,
      ...(delegation.snapshot_label === undefined ? [] : [`<p class="meta">资料 · ${escapeHtml(delegation.snapshot_label)}</p>`]),
      ...(state === "running" ? [
        '<div class="mobile-delegation-progress" aria-label="委派进度"><ol>',
        ...DELEGATION_PROGRESS_PHASES.map((phase, index) => {
          const stepState = currentProgress < 0
            ? "pending"
            : index < currentProgress
              ? "completed"
              : index === currentProgress
                ? "current"
                : "pending";
          return `<li data-delegation-progress-step="${phase}" data-step-state="${stepState}"${stepState === "current" ? ' aria-current="step"' : ""}>${escapeHtml(DELEGATION_PROGRESS_LABELS[phase].replace(/^正在/, ""))}</li>`;
        }),
        "</ol></div>",
      ] : []),
      ...(state === "proposed" && recommendation !== undefined ? [`<p>${escapeHtml(recommendation.reason)}</p>`] : []),
      ...(state === "proposed" && recommendation?.model !== undefined ? [
        `<p class="meta">建议 · ${escapeHtml(recommendation.model)} · ${escapeHtml(recommendation.effort ?? "")}</p>`,
      ] : []),
      ...(delegation.start_failure === undefined ? [] : [
        delegation.start_failure === "windows_file_scope_unavailable"
          ? "<p>当前 Windows 环境无法为这次任务限制 Codex 的文件读取范围。请先修复电脑端配置，再让 Pi 准备新的委派。</p>"
          : "<p>执行器无法打开原会话。可以改选会话或新建会话后重新确认。</p>",
      ]),
      ...(options?.length ? [
        `<form data-delegation-confirm data-options="${escapeHtml(JSON.stringify(options))}"${recommendation?.resume_delegation_id === undefined ? "" : ` data-recommended-session="${escapeHtml(recommendation.resume_delegation_id)}"`}${recommendation?.model === undefined ? "" : ` data-recommended-model="${escapeHtml(recommendation.model)}" data-recommended-effort="${escapeHtml(recommendation.effort ?? "")}"`}>`,
        '<label>执行 Agent<select name="executor" required>',
        ...options.map((item) => `<option value="${item.executor}"${item.executor === executor ? " selected" : ""}>${executorLabel(item.executor)}</option>`),
        '</select></label><label>模型<select name="model" required></select></label>',
        '<label>思考强度<select name="effort" required></select></label>',
        '<label>会话<select name="session"></select></label>',
        `<div class="mobile-actions"><button class="mobile-primary" type="submit">${state === "not_started" ? "重新确认委派" : "确认委派"}</button></div></form>`,
      ] : []),
      ...(settings === undefined ? [] : [
        `<p class="meta">${escapeHtml(settings.model)} · ${escapeHtml(settings.effort)} · ${settings.session_mode === "resume" ? "续用会话" : "新建会话"}</p>`,
      ]),
      ...(state === "running" || state === "cancel_requested" ? [
        '<progress aria-label="委派执行中"></progress>',
        '<form data-delegation-refresh><div class="mobile-actions"><button type="submit" value="reconcile">查看进度</button>',
        ...(delegation.can_cancel ? ['<button type="submit" value="cancel">停止委派</button>'] : []),
        '</div></form>',
      ] : []),
      ...(state === "running" && delegation.can_steer ? [
        '<form data-delegation-steer><label>补充要求<textarea name="steer_text" maxlength="2000" required placeholder="只补充这次任务的方向或验收条件"></textarea></label>',
        '<div class="mobile-actions"><button class="mobile-primary" type="submit">补充给执行 Agent</button></div></form>',
      ] : []),
      ...(state === "unknown" ? ["<p>尚未确认这次执行是否启动。</p>"] : []),
      ...(delegation.can_check_start ? [
        '<form data-delegation-refresh><div class="mobile-actions"><button type="submit" value="reconcile">查询启动结果</button></div></form>',
      ] : []),
      ...(result === undefined ? [] : [
        `<div class="mobile-markdown">${renderMobileMarkdown(result.answer)}</div>`,
        ...(result.sources.length === 0 ? [] : [
          "<h3>引用位置</h3><ul>",
          ...result.sources.map(({ path, line, href }) => {
            const label = `${escapeHtml(path)} · 第 ${line} 行`;
            return href === undefined ? `<li>${label}</li>`
              : `<li><a class="mobile-link" data-agent-navigation="open" href="${escapeHtml(href)}">${label}</a></li>`;
          }),
          "</ul>",
        ]),
        ...(result.unverified_source_count === 0 ? [] : [
          `<p class="meta">${result.unverified_source_count} 个引用位置未能核实。</p>`,
        ]),
      ]),
      "</section>",
    ].join("\n");
  }).join("\n");
}

export function renderMobileAgentResults(view: MobileAgentRequestView, speechEnabled = false): string {
  const sections = [
    ...(speechEnabled && view.state === "settled" && view.response?.trim() ? [
      '<section class="mobile-card mobile-agent-speech">',
      `<button id="pi-agent-read-aloud" class="mobile-file-picker" type="button" data-speech-path="/mobile/agent/${encodeURIComponent(view.request_id)}/speech">朗读答复</button>`,
      '<audio id="pi-agent-speech-player" controls preload="none" hidden></audio>',
      '<p id="pi-agent-speech-status" class="meta" role="status" hidden></p>',
      "</section>",
    ] : []),
    ...agentOutputsSection(view),
    ...artifactSection(view),
    ...proposalArtifactSection(view),
    ...evidenceSection(view),
    ...handoffSection(view),
    renderMobileDelegationCards(view),
  ];
  if (view.state === "settled") {
    const requestPath = `/mobile/agent/${encodeURIComponent(view.request_id)}`;
    sections.push(
      '<section class="mobile-agent-next"><div><h2>继续对话</h2></div>',
      '<div class="mobile-actions">',
      `<a class="mobile-primary mobile-link" data-agent-navigation="open" href="${requestPath}/continue">继续对话</a>`,
      '<a class="mobile-link" data-agent-navigation href="/mobile/agent/page">新对话</a>',
      '</div></section>',
      ...agentDataPanel(view),
    );
    if (view.can_retry_from_turn === true) {
      sections.push(
        '<section class="mobile-card mobile-agent-retry"><div><h2>换一种做法</h2>',
        '<p class="meta">回到这一轮之前，编辑后重新发送；不会自动重放原有动作。</p></div>',
        `<a class="mobile-link" data-agent-navigation href="${requestPath}/retry/page">从这一轮重新尝试</a></section>`,
      );
    }
  }
  return sections.join("\n");
}

function renderProposalPreparation(steps: NonNullable<MobileAgentRequestView["proposal_steps"]>, pending: boolean): string {
  const completed = steps.filter(({ state }) => state === "completed").length;
  return [
    '<section class="mobile-card mobile-proposal-preparation" aria-labelledby="pi-proposal-preparation-title">',
    '<h2 id="pi-proposal-preparation-title">提案步骤</h2>',
    `<p id="pi-proposal-preparation-summary" class="meta" role="status">已完成 ${completed} / ${steps.length} 步</p>`,
    `<progress id="pi-proposal-preparation-meter" aria-label="提案步骤完成数" value="${completed}" max="${steps.length}"></progress>`,
    '<ol>',
    ...steps.map(({ text, state }, index) => {
      const display = !pending && state === "running" ? "blocked" : state;
      const label = !pending && display === "pending" ? "未报告" : MOBILE_PROPOSAL_STEP_LABELS[display];
      return `<li id="pi-proposal-step-${index + 1}" data-step-state="${display}"><span>${escapeHtml(text)}</span> <span class="mobile-proposal-step-label" data-proposal-step-label>${label}</span></li>`;
    }),
    '</ol></section>',
  ].join("\n");
}

/**
 * 原请求详情。失败页重新生成请求标识，避免把修改后的文本塞回已完成或
 * 已失败的旧请求；原文保留用于编辑。
 */
export function renderMobileAgentRequestPage(
  view: MobileAgentRequestView,
  retryRequestId: string,
  csrfToken: string,
  modelOptions: readonly MobileAgentModelOption[] = [],
  modelConfigRevision?: string | undefined,
  format: "document" | "fragment" = "document",
  publicQuotaHtml = "",
  speechEnabled = false,
): string {
  const render = format === "fragment" ? mobilePageUpdate : appLayout;
  if (view.forgotten === true) {
    return render("对话已清除", "agent", [["pi-csrf", csrfToken]], [
      '<header class="mobile-header"><a class="mobile-back" data-agent-navigation="return" data-workbench-page="agent-history" href="/mobile/agent/history/page">← 对话记录</a><h1>这段对话已清除</h1></header>',
      '<section class="mobile-card"><p>原文、答复、附件和对话上下文已不再可用。</p></section>',
    ].join("\n"));
  }
  const retryable = canRetryMobileAgentRequest(view.state);
  const hasOriginalAttachments = (view.images?.length ?? 0) + (view.files?.length ?? 0) > 0;
  const pending =
    view.state === "accepted" ||
    view.state === "queued" ||
    view.state === "running";
  const controllable = view.state === "queued" || view.state === "running";
  const error = agentErrorText(view.error_code);
  const requestPath = `/mobile/agent/${encodeURIComponent(view.request_id)}`;
  const inputSummary = truncateDisplayText(
    view.input.trim().replace(/\s+/gu, " "),
    56,
  );
  const pageTitle =
    pending
      ? "正在处理"
      : view.state === "settled"
        ? "已回复"
        : "这次请求未完成";
  const body = [
    '<header class="mobile-header"><a class="mobile-back" data-agent-navigation="return" data-workbench-page="home" href="/mobile">← 待处理</a>',
    pending ? `<h1 id="pi-agent-request-title">${pageTitle}</h1>` : `<h1>${pageTitle}</h1>`,
    `<p class="mobile-request-summary">${escapeHtml(inputSummary.text)}</p>`,
    `<div class="mobile-request-meta"><span id="pi-agent-state" class="mobile-state"${pending ? " hidden" : ""}>${AGENT_STATE_LABELS[view.state]}</span><p class="meta">发送于 ${deadline(view.created_at)}</p></div></header>`,
    agentContextLine(view.context),
    ...(view.proposal_steps === undefined ? [] : [renderProposalPreparation(view.proposal_steps, pending)]),
    ...(view.parent_request_id === undefined
      ? []
      : [
          `<p><a class="mobile-link" data-agent-navigation href="${requestPath}/thread/page">查看对话</a></p>`,
        ]),
    ...(error === ""
      ? []
      : [
          `<section class="mobile-card${retryable ? " mobile-warning" : ""}">`,
          "<h2>处理情况</h2>",
          `<p>${escapeHtml(error)}</p>`,
          "</section>",
        ]),
    ...(view.response === undefined || pending
      ? []
      : [
          '<section class="mobile-card mobile-agent-response"><h2>答复</h2>',
          `<div class="mobile-markdown">${
            view.response_html ?? renderMobileMarkdown(view.response)
          }</div></section>`,
        ]),
    ...(pending
      ? [
          `<input id="pi-agent-active-request-id" type="hidden" value="${escapeHtml(view.request_id)}">`,
          '<section id="pi-agent-live-response" class="mobile-card mobile-agent-live-response" aria-busy="true" aria-labelledby="pi-agent-live-title">',
          '<h2 id="pi-agent-live-title">处理进度</h2>',
          `<p id="pi-agent-live-status" class="mobile-agent-live-status" role="status">${view.state === "running" ? "正在理解请求" : "正在等待处理"}</p>`,
          '<p id="pi-agent-live-history" class="mobile-agent-live-history" aria-live="polite" hidden></p>',
          '<p id="pi-agent-live-queue" class="mobile-agent-live-queue" role="status" aria-live="polite" hidden></p>',
          '<div id="pi-agent-live-text" class="mobile-agent-live-text mobile-markdown"></div>',
          '<button id="pi-agent-live-latest" class="mobile-agent-live-latest" type="button" hidden>回到最新</button>',
          '<div id="pi-agent-working">',
          ...(view.active_input_mode === "steer" ? ['<p class="meta">已收到引导。</p>'] : []),
          `<a id="pi-agent-refresh" class="mobile-agent-refresh" data-agent-navigation="refresh" href="${requestPath}/page" hidden>刷新状态</a></div>`,
          "</section>",
          '<section id="pi-public-query" class="mobile-card" aria-labelledby="pi-public-query-title" hidden>',
          '<h2 id="pi-public-query-title">确认公开查询</h2>',
          '<p>Pi 将以下参数发送给此服务。</p>',
          '<p id="pi-public-query-endpoint"></p><p id="pi-public-query-tool"></p>',
          '<pre id="pi-public-query-arguments"></pre>',
          '<div class="mobile-actions"><button id="pi-public-query-approve" class="mobile-primary" type="button">确认查询</button>',
          '<button id="pi-public-query-skip" type="button">跳过</button></div>',
          '</section>',
          '<section id="pi-attachment-save" class="mobile-card" aria-labelledby="pi-attachment-save-title" hidden>',
          '<h2 id="pi-attachment-save-title">确认保存位置</h2>',
          '<p id="pi-attachment-save-name"></p>',
          '<div class="mobile-markdown"><pre id="pi-attachment-save-destination"></pre></div>',
          '<p class="meta">如有同名文件，会保留已有文件。</p>',
          '<div class="mobile-actions"><button id="pi-attachment-save-approve" class="mobile-primary" type="button">保存到这里</button>',
          '<button id="pi-attachment-save-skip" type="button">取消</button></div>',
          '</section>',
        ]
      : []),
    ...(controllable
      ? [agentActiveActions(modelOptions, view.model_settings)]
      : []),
    `<div id="pi-agent-results">${renderMobileAgentResults(view, speechEnabled)}</div>`,
    ...(!pending && view.state !== "settled" ? agentDataPanel(view) : []),
    ...(retryable ? [] : [MOBILE_STATUS]),
    ...agentInputAttachmentsSection(view),
    ...(retryable
      ? [
          "<h2>修改后重新发送</h2>",
          ...(view.parent_request_id === undefined ? [] : [
            '<p class="meta">接续已完成内容并保留所选附件；不会继续上次未完成的步骤。</p>',
          ]),
          agentInput(
            view.input,
            retryRequestId,
            [],
            view.parent_request_id,
            modelOptions,
            view.model_settings,
            modelConfigRevision,
            hasOriginalAttachments ? view.request_id : undefined,
            publicQuotaHtml,
          ),
        ]
      : []),
    '<details class="mobile-card mobile-agent-original"><summary>查看原请求</summary>',
    `<pre>${escapeHtml(view.input)}</pre></details>`,
  ].join("\n");
  return render("对话", "agent", [
    ["pi-csrf", csrfToken],
    ...(modelConfigRevision === undefined
      ? []
      : [["pi-model-config-revision", modelConfigRevision] as const]),
  ], body);
}

export function renderMobileCourseUploadPage(view: MobileCourseUploadView, csrfToken: string): string {
  const stateText: Record<MobileCourseUploadView["state"], string> = {
    prepared: "等待当前设备批准", approved: "已批准，待执行", unavailable: "当前不可操作",
    intent_recorded: "正在上传，结果待核验", succeeded: "上传已受理，未提交作业",
    failed: "上传失败，请查看执行记录", unknown: "结果未知，请查看执行记录，勿再次上传",
  };
  const body = [
    '<header class="mobile-header"><a class="mobile-back" href="/mobile">← 待处理</a>',
    `<h1>上传课程文件</h1><span class="mobile-state">${stateText[view.state]}</span></header>`,
    '<section class="mobile-card mobile-action-stage">',
    `<h2>${escapeHtml(view.assignment_name)}</h2>`,
    `<p>${escapeHtml(view.file.name)} · ${view.file.byte_length} 字节</p>`,
    "<p>这一步只上传文件，不会提交作业。</p>",
    `<p class="meta">操作有效至 ${deadline(view.authorized_until)}</p>`,
    '<div class="mobile-actions">',
    ...(view.state === "prepared" ? ['<button id="pi-approve" type="button">批准方案</button>'] : []),
    ...(view.state === "approved" ? ['<button id="pi-dispatch" type="button">执行方案</button>'] : []),
    "</div></section>",
    technicalDetails([
      `课程 ${view.course_id}`,
      `作业 ${view.assignment_id}`,
      `账户 ${view.account_id}`,
      `修订 ${view.revision}`,
    ]),
    '<p><a href="/mobile">返回工作台</a></p>',
  ].join("\n");
  return appLayout("课程文件上传", "course-upload-plan", [
    ["pi-csrf", csrfToken], ["pi-plan-path", MOBILE_COURSE_UPLOAD_PATH],
    ["pi-plan-revision", String(view.revision)], ["pi-dispatch-ready", view.state === "approved" ? "1" : "0"],
  ], body);
}

function attachmentLine(name: string, contentType: string, bytes: number): string {
  return `${escapeHtml(name)} · ${escapeHtml(contentType)} · ${bytes} 字节 · 需单独确认下载`;
}

function actionSection(
  preview: MobilePlanPreview,
  staleDraft: boolean,
): string {
  const reasonOptions = MOBILE_RETURN_REASONS.map(
    (reason) => `<option value="${reason}">${RETURN_LABELS[reason]}</option>`,
  ).join("");
  const approved = preview.approval !== undefined;
  const disabled = staleDraft ? " disabled" : "";
  const currentStage = approved ? 3 : 2;
  const stages = ["检查内容", "批准版本", "单独发送"]
    .map((label, index) => {
      const step = index + 1;
      const state =
        staleDraft
          ? ""
          : step < currentStage
            ? " is-complete"
            : step === currentStage
              ? " is-current"
              : "";
      const current =
        step === currentStage && !staleDraft
          ? ' aria-current="step"'
          : "";
      return `<li class="mobile-stage${state}"${current}><span>${step}</span>${label}</li>`;
    })
    .join("");
  const stepLabel =
    staleDraft
      ? "需要重新准备"
      : approved
        ? "下一步 · 单独发送"
        : "下一步 · 批准版本";
  const title =
    staleDraft
      ? "这版预览已失效"
      : approved
        ? "内容已批准，尚未发送"
        : "检查无误后批准";
  const description =
    staleDraft
      ? "内容或草稿版本已经变化。请从最新草稿重新准备预览，不要批准或发送旧版本。"
      : approved
        ? "执行需单独确认。点击后只执行一次，结果仍需核验。"
        : "批准确认当前版本。之后点「执行方案」才会发送邮件。";
  return [
    `<section class="mobile-card mobile-commit mobile-action-stage${staleDraft ? " mobile-warning" : ""}">`,
    `<p class="mobile-step-label">${stepLabel}</p>`,
    `<h2>${title}</h2>`,
    `<p>${description}</p>`,
    `<ol class="mobile-stages" aria-label="发送步骤">${stages}</ol>`,
    `<p class="meta">${approved ? "批准有效至" : "计划有效至"} ${deadline(preview.approval?.expires_at ?? preview.expires_at)}</p>`,
    '<div class="mobile-actions">',
    !approved || staleDraft ? `<button id="pi-approve" type="button"${disabled}>批准方案</button>` : "",
    approved || staleDraft ? `<button id="pi-dispatch" type="button"${disabled}>执行方案</button>` : "",
    "</div>",
    MOBILE_STATUS,
    '<details><summary>退回修改</summary><div class="mobile-actions">',
    '<label for="pi-return-reason">退回原因</label>',
    `<select id="pi-return-reason">${reasonOptions}</select>`,
    '<button id="pi-return" type="button">退回修改</button>',
    '</div></details></section>',
  ].join("\n");
}

/**
 * NEXT-01 切片 5：来源草稿状态与编辑入口。
 *
 * 草稿 revision 变化或草稿被丢弃时，页面只提示重新加载并禁止继续批准；
 * 不会把最新草稿内容当作旧计划的一部分静默展示。
 */
function draftSection(preview: MobilePlanPreview): readonly string[] {
  const draft = preview.draft;
  if (draft === undefined) {
    return [];
  }
  const href = `/mobile/drafts/${encodeURIComponent(draft.draft_id)}/page`;
  const status =
    draft.state === "current"
      ? '<p class="meta">内容与当前草稿一致。</p>'
      : draft.state === "stale"
        ? "<p><strong>内容已变化。请从最新草稿重新准备预览，旧计划不能继续批准或发送。</strong></p>"
        : "<p><strong>来源草稿已被丢弃；本计划无法再派发，请重新创建草稿与计划。</strong></p>";
  return [
    "<h2>来源草稿</h2>",
    status,
    `<p><a href="${escapeHtml(href)}">查看并修改草稿</a></p>`,
  ];
}

/** 行动详情页：实际账户、目标、最终正文、附件摘要与批准状态。 */
function mobileEmailPlanContent(
  preview: MobilePlanPreview,
  csrfToken: string,
  emailPreviewOnly: boolean,
): { readonly body: string; readonly metas: readonly Meta[] } {
  const view = preview.view;
  const payload = view.payload;
  const attachments =
    view.plan.attachments.map((attachment) =>
          attachmentLine(
            attachment.file_name,
            attachment.content_type,
            attachment.byte_length,
          ),
        );
  const summaries =
    preview.attachment_summaries.length === 0
      ? []
      : preview.attachment_summaries.map((summary) =>
          attachmentLine(
            summary.file_name,
            summary.content_type,
            summary.byte_length,
          ),
        );
  const verification = view.receipt?.verification;
  const receiptNeedsReconcile =
    preview.state === "unknown" ||
    preview.state === "failed" ||
    verification === "mismatch" ||
    verification === "unverified" ||
    verification === "inconclusive";
  const displayedState = verification === "verified" && preview.state === "succeeded"
    ? VERIFICATION_LABELS.verified
    : preview.state === "approved" && preview.approval === undefined
      ? "需要在此设备批准"
      : EMAIL_STATES[preview.state];
  const mayEdit = preview.state === "prepared" || preview.state === "awaiting_approval" || preview.state === "approved";
  const draft = draftSection(preview);
  const receiptTone = preview.state === "unknown" ? " mobile-warning" : verification === "verified" ? " mobile-success" : "";
  const addresses = (values: readonly string[]): string => values.map(escapeHtml).join("、") || "无";
  const body = [
    '<header class="mobile-header"><a class="mobile-back" data-agent-navigation="return" data-workbench-page="home" href="/mobile">← 待处理</a>',
    `<h1>${escapeHtml(payload.subject || "（无主题）")}</h1><span id="pi-email-plan-state" class="mobile-state">${displayedState}</span></header>`,
    ...(view.receipt === undefined ? [] : [
      `<section id="pi-email-receipt" class="mobile-card${receiptTone}" aria-label="执行回执"><h2>执行回执</h2>`,
      `<p>${EMAIL_STATES[view.receipt.execution_state]} · ${VERIFICATION_LABELS[view.receipt.verification]}</p>`,
      ...(preview.state === "unknown" ? ['<p>执行结果尚未确认，请查询原记录。</p>'] : []),
      ...(receiptNeedsReconcile
        ? [
            '<div class="mobile-actions">',
            `<button type="button" data-reconcile data-ledger="email_action" data-record="${escapeHtml(preview.plan_id)}">核验结果</button>`,
            '<a class="mobile-link" data-agent-navigation="return" data-workbench-page="ledger" href="/mobile/ledger">查看执行记录</a>',
            "</div>",
          ]
        : []),
      ...(!mayEdit ? [MOBILE_STATUS] : []),
      "</section>",
    ]),
    ...(!mayEdit && view.receipt === undefined ? [MOBILE_STATUS] : []),
    '<article class="mobile-card mobile-letter" aria-label="邮件预览"><section><h2>收件信息</h2><dl class="mobile-fields">',
    `<div><dt>收件人</dt><dd>${addresses(payload.to)}</dd></div>`,
    `<div><dt>抄送</dt><dd>${addresses(payload.cc)}</dd></div>`,
    `<div><dt>密送</dt><dd>${addresses(payload.bcc)}</dd></div>`,
    "</dl></section>",
    `<section><h2>正文</h2><pre>${escapeHtml(payload.body)}</pre></section>`,
    '<section><h2>附件</h2>',
    attachments.length ? `<ul>${attachments.map((line) => `<li>${line}</li>`).join("")}</ul>` : '<p class="meta">无附件</p>',
    ...(summaries.length === 0 ? [] : ["<h2>附件摘要</h2>", `<ul>${summaries.map((line) => `<li>${line}</li>`).join("")}</ul>`]),
    "</section></article>",
    ...(draft.length === 0 ? [] : ['<section class="mobile-card">', ...draft, "</section>"]),
    ...(mayEdit
      ? [emailPreviewOnly
          ? '<section class="mobile-card"><h2>邮件预览已准备</h2><p>请先在电脑上为这封邮件开启发送，再回来批准。</p></section>'
          : actionSection(preview, preview.draft !== undefined && preview.draft.state !== "current")]
      : []),
    technicalDetails([
      `计划 ${preview.plan_id}`,
      `修订 ${preview.revision}`,
      ...(preview.draft === undefined
        ? []
        : [
            `草稿 ${preview.draft.draft_id}`,
            `计划绑定草稿修订 ${preview.draft.plan_draft_revision}`,
          ]),
    ]),
  ].join("\n");
  const metas: Meta[] = [
    ["pi-csrf", csrfToken],
    ["pi-plan-id", preview.plan_id],
    ["pi-plan-revision", String(preview.revision)],
    ...(preview.approval === undefined
      ? []
      : ([["pi-approval-id", preview.approval.approval_id]] as const)),
    ...(preview.draft === undefined
      ? []
      : ([["pi-draft-state", preview.draft.state]] as const)),
  ];
  return { body, metas };
}

export function renderMobilePlanPage(preview: MobilePlanPreview, csrfToken: string, emailPreviewOnly = false): string {
  const { body, metas } = mobileEmailPlanContent(preview, csrfToken, emailPreviewOnly);
  return appLayout("邮件详情", "plan", metas, body);
}

export function renderMobilePlanUpdate(preview: MobilePlanPreview, csrfToken: string, emailPreviewOnly = false): string {
  const { body, metas } = mobileEmailPlanContent(preview, csrfToken, emailPreviewOnly);
  return mobilePageUpdate("邮件详情", "plan", metas, body);
}

function challengeSummaryLines(
  challenge: MobileOpenChallenge | undefined,
): readonly string[] {
  return challenge === undefined
    ? ["当前没有待签名挑战"]
    : [
        "设备确认等待中",
        `到期 ${escapeHtml(challenge.expires_at)}`,
      ];
}

function challengeTechnicalLines(
  challenge: MobileOpenChallenge | undefined,
): readonly string[] {
  return challenge === undefined
    ? []
    : [`挑战 ${challenge.challenge_id}`];
}

function technicalDetails(lines: readonly string[]): string {
  return [
    '<details class="mobile-card mobile-technical-details">',
    "<summary>技术信息</summary>",
    `<p class="meta">${lines.map(escapeHtml).join(" · ")}</p>`,
    "</details>",
  ].join("");
}

/**
 * NEXT-03：social 互动计划的手机私密预览。
 *
 * 只展示确认互动所需的目标对象、计划反应与摘要；不含批准 nonce、账户
 * 主体引用或远端凭据。批准只签发计划，执行仍需另一次明确请求。
 */
export function renderMobileSocialPlanPage(
  preview: MobileSocialPlanPreview,
  csrfToken: string,
): string {
  const view = preview.view;
  const approvalLine = embeddedApprovalSummary(preview.approval);
  const body = [
    `<header class="mobile-header"><a class="mobile-back" href="/mobile">← 待处理</a><h1>确认互动</h1><span class="mobile-state">${ACTION_STATES[preview.state]}</span></header>`,
    "<p class=\"meta\">批准只确认这版互动，不执行；执行需要另一次明确请求。</p>",
    `<p class="meta">计划有效至 ${deadline(preview.expires_at)} · 原对象内容不在本页缓存</p>`,
    "<h2>目标对象</h2>",
    `<p>${escapeHtml(displayLabel(PLATFORM_LABELS, view.platform))} · ${escapeHtml(displayLabel(SOCIAL_OBJECT_KIND_LABELS, view.target.object_kind))}</p>`,
    "<h2>反应</h2>",
    `<p>动作：${escapeHtml(displayLabel(SOCIAL_REACTION_LABELS, view.payload.reaction))} · 结果：${escapeHtml(displayLabel(SOCIAL_REACTION_STATE_LABELS, view.payload.desired_state))} · 可见范围 ${escapeHtml(displayLabel(VISIBILITY_LABELS, view.visibility))}</p>`,
    "<h2>批准状态</h2>",
    `<ul>\n${challengeSummaryLines(preview.open_challenge)
      .map((line) => `<li>${line}</li>`)
      .join("\n")}\n</ul>`,
    "<h2>操作</h2>",
    approvalLine,
    "<p>",
    '<button id="pi-approve" type="button">批准方案</button> ',
    '<button id="pi-dispatch" type="button">执行方案</button>',
    "</p>",
    "<p>批准只签发计划批准，不会自动执行；执行是另一次明确请求，结果仍需独立核验。本页不提供退回。</p>",
    technicalDetails([
      ...challengeTechnicalLines(preview.open_challenge),
      ...embeddedApprovalTechnicalLines(preview.approval),
      `安全引用 ${view.safe_ref}`,
      `动作 ${preview.action_type}`,
      `修订 ${preview.revision}`,
      `对象 ${view.target.object_id}`,
      `对象版本 ${view.target.object_version}`,
      `载荷摘要 ${view.payload_digest}`,
    ]),
    "<p><a href=\"/mobile/ledger\">返回执行记录</a> · <a href=\"/mobile\">返回待处理</a></p>",
  ].join("\n");
  const metas: Meta[] = [
    ["pi-csrf", csrfToken],
    [
      "pi-plan-path",
      `/mobile/social/plans/${encodeURIComponent(preview.plan_id)}`,
    ],
    ["pi-plan-id", preview.plan_id],
    ["pi-plan-revision", String(preview.revision)],
    ["pi-dispatch-ready", preview.approval === undefined ? "0" : "1"],
  ];
  return appLayout("Pi 手机互动详情", "social-plan", metas, body);
}

/**
 * NEXT-11：消息发送与回复计划的手机私密预览。
 *
 * 只展示确认发送所需的平台、目标会话快照、最终正文与摘要；不含批准 nonce、
 * 账户主体引用或载荷对象标识。批准只签发计划，发送仍需另一次明确请求。
 */
export function renderMobileMessagePlanPage(
  preview: MobileMessagePlanPreview,
  csrfToken: string,
  fragment = false,
): string {
  const view = preview.view;
  const receipt = preview.receipt;
  const receiptNeedsReconcile =
    receipt !== undefined &&
    (preview.state === "unknown" ||
      preview.state === "failed" ||
      receipt.dispatch_state === "unknown" ||
      receipt.dispatch_state === "failed" ||
      receipt.verification === "mismatch" ||
      receipt.verification === "unverified" ||
      receipt.verification === "inconclusive");
  const displayState =
    receipt?.verification === "verified" && preview.state === "succeeded"
      ? VERIFICATION_LABELS.verified
      : preview.state === "approved" && preview.approval === undefined
        ? "批准属于其他设备或已失效"
        : MESSAGE_STATES[preview.state];
  const actionLabel =
    preview.action_type === "message.reply" ? "回复消息" : "发送消息";
  const receiptTone =
    receiptNeedsReconcile
      ? " mobile-warning"
      : receipt?.verification === "verified"
        ? " mobile-success"
        : "";
  const approvalLine = embeddedApprovalSummary(preview.approval);
  const body = [
    `<header class="mobile-header"><a class="mobile-back" data-agent-navigation="return" data-workbench-page="home" href="/mobile">← 待处理</a><h1>确认${actionLabel}</h1><span id="pi-plan-state" class="mobile-state">${displayState}</span></header>`,
    `<p class="meta">计划有效至 ${deadline(preview.expires_at)}</p>`,
    ...(receipt === undefined
      ? []
      : [
          `<section id="pi-plan-receipt" class="mobile-card${receiptTone}" aria-labelledby="pi-plan-receipt-title"><h2 id="pi-plan-receipt-title">执行回执</h2>`,
          `<p>${receipt.dispatch_state === undefined ? MESSAGE_STATES[preview.state] : MESSAGE_DISPATCH_STATES[receipt.dispatch_state]} · ${VERIFICATION_LABELS[receipt.verification]}</p>`,
          `<p class="meta">结果通知：${NOTIFICATION_LABELS[receipt.notification]} · 更新于 ${deadline(receipt.updated_at)}</p>`,
          ...(receiptNeedsReconcile
            ? [
                '<div class="mobile-actions">',
                `<button type="button" data-reconcile data-ledger="message_send" data-record="${escapeHtml(preview.plan_id)}">核验结果</button>`,
                '<a class="mobile-link" data-agent-navigation="return" data-workbench-page="ledger" href="/mobile/ledger">查看执行记录</a>',
                "</div>",
              ]
            : []),
          "</section>",
        ]),
    "<h2>目标会话</h2>",
    `<p>${escapeHtml(displayLabel(PLATFORM_LABELS, view.platform))} · ${escapeHtml(displayLabel(CONVERSATION_KIND_LABELS, view.target.conversation_kind))} · 可见范围 ${escapeHtml(displayLabel(VISIBILITY_LABELS, view.visibility))}</p>`,
    ...(view.in_reply_to_message_id === undefined
      ? []
      : ["<p>回复一条原消息</p>"]),
    "<h2>最终正文</h2>",
    `<pre>\n${escapeHtml(view.body)}</pre>`,
    ...(preview.state === "prepared" || preview.state === "approved"
      ? [
          "<h2>批准状态</h2>",
          `<ul>\n${challengeSummaryLines(preview.open_challenge)
            .map((line) => `<li>${line}</li>`)
            .join("\n")}\n</ul>`,
          "<h2>操作</h2>",
          approvalLine,
          ...(preview.state === "prepared"
            ? ['<p><button id="pi-approve" type="button">批准方案</button></p>']
            : preview.approval !== undefined
              ? ['<p><button id="pi-dispatch" type="button">执行方案</button></p>']
              : []),
          "<p>批准只签发计划批准，不会自动发送；发送是另一次明确请求，结果仍需独立核验。本页不提供退回。</p>",
        ]
      : []),
    ...(receiptNeedsReconcile
      ? ["<p>只查询这条已派发消息的结果；不会再次发送。</p>"]
      : []),
    technicalDetails([
      ...challengeTechnicalLines(preview.open_challenge),
      ...embeddedApprovalTechnicalLines(preview.approval),
      `动作 ${preview.action_type}`,
      `安全引用 ${view.safe_ref}`,
      `修订 ${preview.revision}`,
      `会话 ${view.target.conversation_id}`,
      `会话版本 ${view.target.conversation_version}`,
      ...(view.in_reply_to_message_id === undefined
        ? []
        : [`原消息 ${view.in_reply_to_message_id}`]),
      `载荷摘要 ${view.payload_digest}`,
    ]),
    '<p><a data-agent-navigation="return" data-workbench-page="ledger" href="/mobile/ledger">返回执行记录</a> · <a data-agent-navigation="return" data-workbench-page="home" href="/mobile">返回待处理</a></p>',
  ].join("\n");
  const metas: Meta[] = [
    ["pi-csrf", csrfToken],
    [
      "pi-plan-path",
      `/mobile/message/plans/${encodeURIComponent(preview.plan_id)}`,
    ],
    ["pi-plan-id", preview.plan_id],
    ["pi-plan-revision", String(preview.revision)],
    ["pi-dispatch-ready", preview.approval === undefined ? "0" : "1"],
  ];
  const render = fragment ? mobilePageUpdate : appLayout;
  return render("Pi 手机消息详情", "message-plan", metas, body);
}

const COURSE_WORKFLOW_LABELS: Readonly<Record<string, string>> =
  Object.freeze({
    available: "可提交",
    submitted: "已提交",
    unsubmitted: "未提交",
  });

const COURSE_SUBMISSION_TYPE_LABELS: Readonly<Record<string, string>> =
  Object.freeze({
    online_upload: "文件上传",
    online_text_entry: "在线文字",
  });

function courseBaselineLine(
  label: string,
  baseline: MobileCourseSubmissionPlanPreview["view"]["baseline"],
): string {
  const parts = [
    `${label}：${escapeHtml(
      COURSE_WORKFLOW_LABELS[baseline.workflow_state] ??
        baseline.workflow_state,
    )}`,
  ];
  if (baseline.attempt !== undefined) {
    parts.push(`第 ${baseline.attempt} 次`);
  }
  if (baseline.submitted_at !== undefined) {
    parts.push(`提交于 ${deadline(baseline.submitted_at)}`);
  }
  return parts.join(" · ");
}

function courseBaselineTechnicalLines(
  label: string,
  baseline: MobileCourseSubmissionPlanPreview["view"]["baseline"],
): readonly string[] {
  return [
    ...(baseline.remote_submission_id === "none"
      ? []
      : [`${label}提交 ${baseline.remote_submission_id}`]),
    `${label}远端状态 ${baseline.workflow_state}`,
  ];
}

/**
 * NEXT-03：课程提交计划的手机私密预览。
 *
 * 只展示作业快照、提交基线、文件基本名/字节数/摘要与计划摘要；不含本地
 * 路径、远端上传 URL、批准 nonce 或账户主体引用。批准与执行分开。
 */
export function renderMobileCourseSubmissionPlanPage(
  preview: MobileCourseSubmissionPlanPreview,
  csrfToken: string,
  fragment = false,
): string {
  const view = preview.view;
  const assignment = view.assignment;
  const receipt = preview.receipt;
  const mayAct =
    receipt === undefined &&
    (preview.state === "prepared" || preview.state === "approved");
  const displayState =
    receipt === undefined
      ? preview.state === "approved" && preview.approval === undefined
        ? "批准属于其他设备或已失效"
        : COURSE_SUBMISSION_STATES[preview.state]
      : COURSE_SUBMISSION_DISPATCH_STATES[receipt.dispatch_state];
  const receiptTone =
    receipt?.needs_attention
      ? " mobile-warning"
      : receipt?.dispatch_state === "succeeded"
        ? " mobile-success"
        : "";
  const actionLabel =
    preview.action_type === "course.resubmit" ? "重新提交作业" : "提交作业";
  const files =
    view.files.length === 0
      ? "<li>无</li>"
      : view.files
          .map(
            (file) =>
              `<li>${escapeHtml(file.name)} · ${file.byte_length} 字节</li>`,
          )
          .join("\n");
  const approvalLine = embeddedApprovalSummary(preview.approval);
  const body = [
    `<header class="mobile-header"><a class="mobile-back" data-agent-navigation="return" data-workbench-page="home" href="/mobile">← 待处理</a><h1>确认${actionLabel}</h1><span id="pi-plan-state" class="mobile-state">${displayState}</span></header>`,
    ...(receipt === undefined
      ? []
      : [
          `<section id="pi-plan-receipt" class="mobile-card${receiptTone}" aria-labelledby="pi-plan-receipt-title"><h2 id="pi-plan-receipt-title">提交回执</h2>`,
          `<p>${COURSE_SUBMISSION_DISPATCH_STATES[receipt.dispatch_state]}</p>`,
          `<p class="meta">更新于 ${deadline(receipt.updated_at)}</p>`,
          '<div class="mobile-actions">',
          ...(receipt.can_reconcile
            ? [`<button type="button" data-reconcile data-ledger="course_submission" data-record="${escapeHtml(preview.plan_id)}">核验结果</button>`]
            : []),
          '<a class="mobile-link" data-agent-navigation="return" data-workbench-page="ledger" href="/mobile/ledger">查看执行记录</a></div>',
          "</section>",
        ]),
    "<h2>作业</h2>",
    `<p>${escapeHtml(assignment.name)}</p>`,
    `<p class="meta">${assignment.published ? "已发布" : "未发布"} · 提交方式 ${
      assignment.submission_types
        .map((type) =>
          escapeHtml(COURSE_SUBMISSION_TYPE_LABELS[type] ?? type),
        )
        .join("、") || "无"
    } · 文件类型 ${
      assignment.allowed_extensions.map(escapeHtml).join("、") || "无"
    }</p>`,
    ...(assignment.due_at === undefined
      ? []
      : [`<p class="meta">截止 ${deadline(assignment.due_at)}</p>`]),
    ...(assignment.lock_at === undefined
      ? []
      : [`<p class="meta">锁定 ${deadline(assignment.lock_at)}</p>`]),
    "<h2>提交基线</h2>",
    `<p>${courseBaselineLine("当前", view.baseline)}</p>`,
    ...(view.supersedes === undefined
      ? []
      : [`<p>${courseBaselineLine("替代", view.supersedes)}</p>`]),
    "<h2>文件</h2>",
    `<ul>\n${files}\n</ul>`,
    ...(mayAct
      ? [
          "<h2>批准状态</h2>",
          `<ul>\n${challengeSummaryLines(preview.open_challenge)
            .map((line) => `<li>${line}</li>`)
            .join("\n")}\n</ul>`,
          "<h2>操作</h2>",
          approvalLine,
          ...(preview.state === "prepared"
            ? ['<p><button id="pi-approve" type="button">批准方案</button></p>']
            : preview.approval !== undefined
              ? ['<p><button id="pi-dispatch" type="button">执行方案</button></p>']
              : []),
          "<p>批准只签发计划批准，不会自动提交；提交是另一次明确请求，结果仍需独立核验。本页不提供退回。</p>",
        ]
      : []),
    technicalDetails([
      ...challengeTechnicalLines(preview.open_challenge),
      ...embeddedApprovalTechnicalLines(preview.approval),
      `动作 ${preview.action_type}`,
      `安全引用 ${view.safe_ref ?? "无"}`,
      `修订 ${preview.revision}`,
      `课程 ${view.remote_course_id}`,
      `作业 ${view.remote_assignment_id}`,
      ...courseBaselineTechnicalLines("当前", view.baseline),
      ...(view.supersedes === undefined
        ? []
        : courseBaselineTechnicalLines("替代", view.supersedes)),
      ...view.files.map(
        (file) => `${file.name} 摘要 ${file.digest_sha256}`,
      ),
      `计划摘要 ${view.plan_digest}`,
    ]),
    '<p><a data-agent-navigation="return" data-workbench-page="ledger" href="/mobile/ledger">返回执行记录</a> · <a data-agent-navigation="return" data-workbench-page="home" href="/mobile">返回待处理</a></p>',
  ].join("\n");
  const metas: Meta[] = [
    ["pi-csrf", csrfToken],
    [
      "pi-plan-path",
      `/mobile/course-submission/plans/${encodeURIComponent(preview.plan_id)}`,
    ],
    ["pi-plan-id", preview.plan_id],
    ["pi-plan-revision", String(preview.revision)],
    ["pi-dispatch-ready", preview.approval === undefined ? "0" : "1"],
  ];
  const render = fragment ? mobilePageUpdate : appLayout;
  return render(
    "Pi 手机提交详情",
    "course-submission-plan",
    metas,
    body,
  );
}

/**
 * 登录页是唯一无需会话的手机页面；只含设备标识输入与同源脚本。
 * 页面不包含挑战、凭据或任何账户数据。
 */
export function renderMobileLoginPage(tailscale?: { readonly auto: boolean; readonly returnPath?: string }): string {
  if (tailscale !== undefined) {
    const metas: Meta[] = [["pi-tailscale-login", tailscale.auto ? "auto" : "manual"]];
    if (tailscale.returnPath !== undefined) metas.push(["pi-tailscale-return", tailscale.returnPath]);
    return appLayout("Pi 工作台", "login", metas, [
      '<header class="mobile-header mobile-login-header"><p class="mobile-kicker">Pi Personal Agent</p><h1>连接到你的电脑</h1>',
      '<p class="meta">先确认连接，再打开工作台。无需在手机上输入账号、密码或模型配置。</p></header>',
      '<section class="mobile-card mobile-login-card" aria-labelledby="pi-login-title">',
      '<h2 id="pi-login-title">连接检查</h2>',
      '<ol class="mobile-login-steps">',
      '<li class="is-ready"><span>私网入口</span><strong>已连接</strong></li>',
      `<li${tailscale.auto ? ' class="is-checking"' : ""}><span>手机授权</span><strong id="pi-login-device-state">${tailscale.auto ? "正在检查" : "等待重新识别"}</strong></li>`,
      `<li><span>工作台</span><strong id="pi-login-workspace-state">${tailscale.auto ? "等待授权" : "可以进入"}</strong></li>`,
      "</ol>",
      `<button id="pi-tailscale-login" class="mobile-primary mobile-login-primary" type="button"${tailscale.auto ? " disabled>正在进入…</button>" : ">重新识别这台手机</button>"}`,
      `<p id="pi-login-help" class="meta" role="status">${tailscale.auto ? "正在识别这台已授权的手机。" : "如果重新识别失败，请在电脑端重新配对。"}</p>`,
      "</section>",
      '<details class="mobile-onboarding-note"><summary>第一次在这台手机上使用？</summary>',
      "<p>配对由电脑端发起。完成后，这台手机会保留授权；Pi 会自动读取电脑已开启的能力。</p></details>",
    ].join("\n"));
  }
  const body = [
    '<header class="mobile-header mobile-login-header"><p class="mobile-kicker">Pi Personal Agent</p><h1>连接 Pi 工作台</h1>',
    '<p class="meta">输入电脑配对时显示的设备标识，然后完成设备验证。</p></header>',
    '<section class="mobile-card mobile-login-card">',
    '<label for="pi-device-id">设备标识</label>',
    '<input id="pi-device-id" autocomplete="off" spellcheck="false">',
    '<button id="pi-login" class="mobile-primary mobile-login-primary" type="button">继续</button>',
    '<p class="meta">本页不含挑战、账号或密钥。配对成功后会自动识别这台手机。</p></section>',
    '<details class="mobile-onboarding-note"><summary>还没有配对？</summary>',
    "<p>请先在电脑端发起设备配对，再回到这里继续。进入后可在「设置与能力」查看电脑自动发现的可用功能。</p></details>",
  ].join("\n");
  return appLayout("Pi 工作台", "login", [], body);
}

/**
 * NEXT-01 切片 5：草稿文本修订页。
 *
 * 只开放主题与正文；收件人、目标、可见范围与附件字节要求回到本机修改。
 * 页面不含账户主体引用、载荷摘要对象或附件字节，保存后旧批准与挑战失效。
 */
export function renderMobileDraftPage(
  preview: MobileDraftPreview,
  csrfToken: string,
  commitmentCandidates: readonly MobileCommitmentCandidate[] = [],
  cloudDraft?: MobileCloudDraftCreateLink,
): string {
  const recipientList = (values: readonly string[]): string =>
    values.length === 0
      ? "<li>无</li>"
      : values.map((value) => `<li>${escapeHtml(value)}</li>`).join("\n");
  const attachments =
    preview.attachment_summaries.length === 0
      ? "<li>无</li>"
      : preview.attachment_summaries
          .map(
            (attachment) =>
              `<li>${escapeHtml(attachment.file_name)} · ${escapeHtml(attachment.content_type)} · ${attachment.byte_length} 字节</li>`,
          )
          .join("\n");
  const boundPlans =
    preview.bound_plans.length === 0
      ? "<li>当前没有绑定计划</li>"
      : preview.bound_plans
          .map(
            (plan, index) =>
              `<li><a href="/mobile/plans/${encodeURIComponent(plan.plan_id)}/page">发送计划 ${index + 1}</a> · ${EMAIL_STATES[plan.state]}</li>`,
          )
          .join("\n");
  const commitmentLines: string[] = ["<h2>来源事务</h2>"];
  if (preview.commitment !== undefined) {
    const link = preview.commitment;
    const title =
      link.title === undefined || link.title.length === 0
        ? "（标题不可用）"
        : link.title;
    commitmentLines.push(
      `<p>${escapeHtml(title)} · ${escapeHtml(
        link.kind === undefined
          ? "事务"
          : COMMITMENT_KIND_LABELS[link.kind],
      )} · ${escapeHtml(
        link.state === undefined
          ? "状态未知"
          : COMMITMENT_STATE_LABELS[link.state],
      )}</p>`,
    );
    if (link.link_state === "current") {
      commitmentLines.push(
        "<p>绑定版本与当前事务一致；生成计划会继承该事务与前提。</p>",
      );
    } else if (link.link_state === "changed") {
      commitmentLines.push(
        "<p><strong>事务已变化或进入终态：修订、计划生成与派发都会失败关闭。绑定不会自动升级，也不能解绑；请新建草稿重新绑定。</strong></p>",
      );
    } else {
      commitmentLines.push(
        "<p><strong>事务对象已不存在：修订、计划生成与派发都会失败关闭；请新建草稿。</strong></p>",
      );
    }
    commitmentLines.push(
      '<p class="meta">绑定不是批准，也不授权派发。</p>',
    );
  } else if (preview.can_bind_commitment) {
    if (commitmentCandidates.length === 0) {
      commitmentLines.push("<p>当前没有已确认事务可绑定。</p>");
    } else {
      const options = commitmentCandidates
        .map((candidate) => {
          const title =
            candidate.title.length === 0 ? "（无标题）" : candidate.title;
          const due =
            candidate.due_at === undefined
              ? ""
              : ` · 截止 ${deadline(candidate.due_at)}`;
          return `<option value="${escapeHtml(candidate.commitment_id)}|${candidate.revision}">${escapeHtml(title)} · ${COMMITMENT_KIND_LABELS[candidate.kind]} · ${COMMITMENT_STATE_LABELS[candidate.state]}${due}</option>`;
        })
        .join("\n");
      commitmentLines.push(
        '<p><label for="pi-draft-commitment">已确认事务</label></p>',
        `<p><select id="pi-draft-commitment">\n${options}\n</select></p>`,
        '<p><button id="pi-draft-bind" type="button">绑定来源事务</button></p>',
        "<p>绑定只记录来源关系，不改变草稿内容，也不创建方案或批准；绑定后不能更改或解除。</p>",
      );
    }
  } else {
    commitmentLines.push(
      "<p>草稿已生成计划，不能再补绑事务；请新建草稿后再绑定来源事务。</p>",
    );
  }
  const thread =
    preview.thread_id === undefined && preview.in_reply_to === undefined
      ? '<p class="meta">这是一封新邮件。</p>'
      : '<p class="meta">这是对原邮件的回复。</p>';
  const technicalLines = [
    `草稿 ${preview.draft_id}`,
    `修订 ${preview.revision}`,
    `账户 ${preview.account_id}`,
    `可见范围 ${displayLabel(VISIBILITY_LABELS, preview.visibility)}`,
    ...(preview.thread_id === undefined ? [] : [`线程 ${preview.thread_id}`]),
    ...(preview.in_reply_to === undefined ? [] : [`回复消息 ${preview.in_reply_to}`]),
    ...(preview.commitment === undefined
      ? []
      : [
          `事务 ${preview.commitment.commitment_id}`,
          `绑定修订 ${preview.commitment.bound_revision}`,
          `当前修订 ${preview.commitment.current_revision ?? "无"}`,
          `事务链接 ${displayLabel(COMMITMENT_LINK_STATE_LABELS, preview.commitment.link_state)}`,
        ]),
    ...preview.bound_plans.flatMap((plan) => [
      `计划 ${plan.plan_id}`,
      `计划修订 ${plan.plan_revision}`,
      `绑定草稿修订 ${plan.draft_revision}`,
    ]),
  ];
  const body = [
    '<header class="mobile-header"><a class="mobile-back" href="/mobile">← 待处理</a><h1>修改邮件草稿</h1></header>',
    `<p class="meta">${escapeHtml(displayLabel(VISIBILITY_LABELS, preview.visibility))}可见 · 预检于 ${deadline(preview.preflight.checked_at)}</p>`,
    `<p class="meta">账户${escapeHtml(ACCOUNT_STATE_LABELS[preview.preflight.account_state] ?? preview.preflight.account_state)} · ${escapeHtml(ACCOUNT_HEALTH_LABELS[preview.preflight.account_health] ?? preview.preflight.account_health)} · 尚未连接远端</p>`,
    thread,
    "<h2>收件人</h2>",
    `<ul>\n${recipientList(preview.recipients.to)}\n</ul>`,
    "<h2>抄送</h2>",
    `<ul>\n${recipientList(preview.recipients.cc)}\n</ul>`,
    "<h2>密送</h2>",
    `<ul>\n${recipientList(preview.recipients.bcc)}\n</ul>`,
    "<h2>主题</h2>",
    "<p><label for=\"pi-draft-subject\">主题</label> ",
    `<input id="pi-draft-subject" autocomplete="off" value="${escapeHtml(preview.subject)}"></p>`,
    "<h2>正文</h2>",
    "<p><label for=\"pi-draft-body\">正文</label></p>",
    `<p><textarea id="pi-draft-body" rows="12">${escapeHtml(preview.body)}</textarea></p>`,
    "<h2>附件</h2>",
    `<ul>\n${attachments}\n</ul>`,
    "<h2>绑定计划</h2>",
    `<ul>\n${boundPlans}\n</ul>`,
    ...(cloudDraft === undefined ? [] : [
      "<h2>云草稿</h2>",
      `<p>${cloudDraft.remote_observation === undefined
        ? cloudDraft.operation === "delete"
          ? cloudDraft.confirmed ? "云端副本已删除" : "删除结果待核对"
          : cloudDraft.confirmed ? "已保存到云端" : cloudDraft.operation === "update" ? "更新结果待核对" : "创建结果待核对"
        : cloudDraftObservationLabels[cloudDraft.remote_observation.state]}</p>`,
      cloudDraft.draft_changed ? "<p>云草稿操作使用本地草稿的旧版本。</p>" : "",
      `<a class="mobile-link" href="${escapeHtml(mobileCloudDraftCreatePath(cloudDraft.plan_id))}/page">${cloudDraft.operation === "delete" ? "查看删除记录" : cloudDraft.operation === "update" ? "查看更新记录" : "查看创建记录"}</a>`,
    ]),
    ...commitmentLines,
    "<h2>操作</h2>",
    '<p><button id="pi-draft-save" type="button">保存为新修订</button></p>',
    "<p>保存后草稿会成为新版本；旧批准和待确认操作立即失效。已有方案保留，但执行前会重新检查。收件人、目标、可见范围与附件不变。</p>",
    technicalDetails(technicalLines),
    "<p><a href=\"/mobile\">返回待处理</a> · <a href=\"/mobile/ledger\">返回执行记录</a></p>",
  ].join("\n");
  const metas: Meta[] = [
    ["pi-csrf", csrfToken],
    ["pi-draft-id", preview.draft_id],
    ["pi-draft-revision", String(preview.revision)],
  ];
  return appLayout("Pi 手机草稿修订", "draft", metas, body);
}

/**
 * 台账关注页：unknown/失败/未核验记录的只读摘要、查询式核对与通知重试入口。
 * 核对只查询；重发通知只重送同一低敏 Delivery，不重新执行业务动作。
 * 课程与没有可用投递的记录只显示原因，不生成动作按钮。
 */
export function renderMobileLedgerPage(
  view: CrossLedgerMaintenanceView,
  csrfToken: string,
): string {
  const entries =
    view.entries.length === 0
      ? '<li class="mobile-card">当前没有需要关注的记录</li>'
      : view.entries
          .map((entry) => {
            const description = entry.reasons.map((reason) => ATTENTION_LABELS[reason]).join(" · ");
            const returnToReceipt = entry.ledger === "email_action" || entry.ledger === "course_submission";
            const detailPath = entry.safe_ref === undefined || entry.ledger === "course_upload"
              ? undefined
              : `/mobile/ledger/${encodeURIComponent(entry.ledger)}/${encodeURIComponent(entry.safe_ref)}/page`;
            const buttons: string[] = [];
            if (entry.allowed_actions.includes("reconcile")) {
              const detail = returnToReceipt && detailPath !== undefined
                ? ` data-detail-path="${escapeHtml(detailPath)}"` : "";
              buttons.push(
                `<button type="button" data-reconcile data-ledger="${escapeHtml(entry.ledger)}" data-record="${escapeHtml(entry.record_id)}"${detail}>核验结果</button>`,
              );
            }
            if (entry.allowed_actions.includes("retry_notification")) {
              buttons.push(
                `<button type="button" data-retry-notification data-ledger="${escapeHtml(entry.ledger)}" data-record="${escapeHtml(entry.record_id)}">重发通知</button>`,
              );
            }
            if (detailPath !== undefined) buttons.push(`<a class="mobile-link"${inlinePlanNavigation(entry.ledger)} href="${escapeHtml(detailPath)}">查看原详情</a>`);
            return [
              `<li class="mobile-card${entry.reasons.includes("unknown_result") ? " mobile-warning" : ""}">`,
              `<h2>${actionLabel(entry.ledger, entry.action_type)}</h2>`,
              `<p>${description}</p>`,
              ...(entry.allowed_actions.includes("reconcile") ? ['<p class="meta">只查询这次操作的结果。</p>'] : []),
              buttons.length === 0 ? "" : `<div class="mobile-actions">${buttons.join(" ")}</div>`,
              "</li>",
            ].join("\n");
          })
          .join("\n");
  const body = [
    '<header class="mobile-header"><a class="mobile-back" data-agent-navigation="return" data-workbench-page="home" href="/mobile">← 待处理</a>',
    `<h1>执行记录</h1><p class="meta">${view.total} 项需要关注</p></header>`,
    `<ul class="mobile-list">\n${entries}\n</ul>`,
  ].join("\n");
  return appLayout("执行记录", "ledger", [["pi-csrf", csrfToken]], body);
}

/**
 * NEXT-11 切片 2：消息发送台账的手机只读摘要渲染器。
 *
 * 只展示安全摘要（台账类型、执行/核验/通知状态与更新时间）；正文、
 * 目标会话 id、会话版本与远端消息 id 均不进入页面。本页不提供发送、
 * 批准或重发入口；核对与通知重试仍走台账关注页。
 *
 * 切片 3 起 `/mobile/ledger/message_send/{safe_ref}/page` 改为打开消息
 * 计划页（批准/派发入口），本渲染器只保留为摘要投影的回归出口。
 */
export function renderMobileMessageLedgerPage(
  detail: LedgerLinkSummary,
  csrfToken: string,
): string {
  const parts = [
    `计划 ${displayLabel(MESSAGE_STATES, detail.plan_state)}`,
    ...(detail.dispatch_state === undefined
      ? []
      : [
          `派发 ${displayLabel(
            MESSAGE_DISPATCH_STATES,
            detail.dispatch_state,
          )}`,
        ]),
    `核验 ${VERIFICATION_LABELS[detail.verification]}`,
    `通知 ${NOTIFICATION_LABELS[detail.notification]}`,
    `关注 ${detail.needs_attention ? "是" : "否"}`,
  ];
  const body = [
    "<h1>消息执行记录</h1>",
    `<p class="meta">${escapeHtml(actionLabel("message_send", detail.action_type))}</p>`,
    `<p>${parts.join(" · ")}</p>`,
    `<p class="meta">更新于 ${deadline(detail.updated_at)}</p>`,
    "<p>本页只读：不展示消息正文、目标会话或远端消息 id，也不提供发送、批准或重发入口。核验只读取既有结果，通知重试只重送低敏通知。</p>",
    technicalDetails([
      `记录 ${detail.record_id}`,
      `动作 ${detail.action_type}`,
      `计划状态 ${detail.plan_state}`,
      ...(detail.dispatch_state === undefined
        ? []
        : [`派发状态 ${detail.dispatch_state}`]),
      `核验状态 ${detail.verification}`,
      `通知状态 ${detail.notification}`,
    ]),
    "<p><a href=\"/mobile/ledger\">返回执行记录</a> · <a href=\"/mobile\">返回待处理</a></p>",
  ].join("\n");
  return appLayout("消息执行记录", "ledger", [["pi-csrf", csrfToken]], body);
}

/**
 * NEXT-06 切片 3：已配对手机的本机回顾页。
 *
 * 只展示显式选择来源的有界条目、状态计数与自动化只读摘要；事实不显示值，
 * 账户不显示主体引用。页面无表单、无写入口，不调用模型或连接器；固定
 * 预设链接只是重新发起一次显式只读请求。
 */
const IMPROVEMENT_EVALUATION_LABELS: Readonly<Record<string, string>> =
  Object.freeze({
    not_evaluated: "未评估",
    ready_for_review: "评估通过，可审查",
    failed: "评估未通过",
  });

const IMPROVEMENT_DECISION_LABELS: Readonly<Record<string, string>> =
  Object.freeze({
    none: "待决定",
    rejected: "已退回",
    approved: "已批准",
  });

const IMPROVEMENT_CHECK_OUTCOME_LABELS: Readonly<Record<string, string>> =
  Object.freeze({
    passed: "通过",
    failed: "失败",
    skipped: "跳过",
  });

const IMPROVEMENT_REVIEW_BLOCKER_LABELS: Readonly<Record<string, string>> =
  Object.freeze({
    not_evaluated: "尚未评估",
    evaluation_failed: "评估未通过",
    isolation_not_recorded: "尚未记录隔离证据",
    rejected: "候选已退回",
    approved: "候选已批准",
  });

const IMPROVEMENT_ISOLATION_STATUS_LABELS: Readonly<
  Record<string, string>
> = Object.freeze({
  not_recorded: "未记录隔离证据",
  verified: "隔离证据已验证",
  blocked: "隔离证据未通过",
});

const IMPROVEMENT_ISOLATION_KIND_LABELS: Readonly<Record<string, string>> =
  Object.freeze({
    none: "无隔离载体",
    host_process: "宿主进程",
    worker: "独立工作进程",
    container: "容器",
    vm: "虚拟机",
  });

const IMPROVEMENT_BOUNDARY_LABELS: Readonly<Record<string, string>> =
  Object.freeze({
    filesystem: "文件系统",
    network: "网络",
    credentials: "凭据",
    process: "进程",
  });

const IMPROVEMENT_DECISION_REASON_LABELS: Readonly<Record<string, string>> =
  Object.freeze({
    manual_reject: "人工退回",
    evidence_insufficient: "证据不足",
    scope_not_allowed: "超出允许范围",
  });

const IMPROVEMENT_ISOLATION_REASON_LABELS: Readonly<Record<string, string>> =
  Object.freeze({
    candidate_mismatch: "候选不匹配",
    artifact_mismatch: "工件不匹配",
    toolchain_mismatch: "工具链不匹配",
    fixture_mismatch: "测试样本不匹配",
    duplicate_area: "隔离边界重复",
    area_missing: "缺少隔离边界",
    level_insufficient: "证据等级不足",
    denial_conflict: "拒绝项与实测冲突",
    denial_missing: "缺少拒绝项",
  });

const IMPROVEMENT_STOP_LABELS: Readonly<Record<string, string>> =
  Object.freeze({
    budget_rounds: "已停止：轮次预算用尽",
    budget_tokens: "已停止：Token 预算用尽",
    budget_time: "已停止：时间预算用尽",
    baseline_drift: "已停止：基线发生变化",
    manual_cancel: "已人工停止",
  });

export function renderMobileImprovementListPage(
  view: ImprovementCandidateListView,
  allowDecisions = true,
): string {
  const items =
    view.candidates.length === 0
      ? ["<li>无改进候选</li>"]
      : view.candidates.map((candidate, index) => {
          const review = candidate.review_ready
            ? "可人工审查"
            : `暂不可审查：${candidate.review_blockers
                .map((blocker) =>
                  displayLabel(IMPROVEMENT_REVIEW_BLOCKER_LABELS, blocker),
                )
                .join("、")}`;
          return `<li><a title="${escapeHtml(candidate.candidate_id)}" href="/mobile/improvement/${encodeURIComponent(candidate.candidate_id)}/page">候选 ${index + 1}</a><p>${candidate.file_count} 个文件 · ${candidate.diff_lines} 行差异 · 权限新增 ${candidate.permission_added} / 移除 ${candidate.permission_removed} · 新依赖 ${candidate.new_dependency_count}</p><p>${escapeHtml(displayLabel(IMPROVEMENT_EVALUATION_LABELS, candidate.evaluation_status))} · ${escapeHtml(displayLabel(IMPROVEMENT_DECISION_LABELS, candidate.decision_status))} · ${escapeHtml(review)}</p></li>`;
        });
  const body = [
    "<h1>改进候选</h1>",
    allowDecisions
      ? '<p class="meta">这些是合成改进候选。详情页可以审查批准或退回；批准不激活、不部署、不执行。</p>'
      : '<p class="meta">查看合成候选的差异和检查结果。审查决定在本机处理。</p>',
    `<p class="meta">共 ${view.candidates.length} 项 · 待审查 ${view.ready_for_review} · 可人工审查 ${view.review_ready} · 评估失败 ${view.failed} · 未评估 ${view.not_evaluated} · 已批准 ${view.approved} · 已拒绝 ${view.rejected}</p>`,
    `<p class="meta">请求状态 ${view.stopped === "none" ? "开放" : escapeHtml(displayLabel(IMPROVEMENT_STOP_LABELS, view.stopped))}</p>`,
    `<p class="meta">通道：合成数据 · 模型出口：无 · 真实执行：未运行</p>`,
    `<ul>\n${items.join("\n")}\n</ul>`,
    '<p><a href="/mobile">返回首页</a></p>',
  ].join("\n");
  return layout("Pi 改进候选列表", body);
}

export function renderMobileImprovementPage(
  detail: ImprovementCandidateDetail,
  csrfToken?: string,
): string {
  const evaluation =
    detail.evaluation.status === "not_evaluated"
      ? ["尚未登记评估证据。"]
      : [
          detail.evaluation.status === "failed"
            ? `评估未通过 · 失败 ${detail.evaluation.failed_checks} · 跳过 ${detail.evaluation.skipped_checks}，当前不能批准`
            : "评估通过，可以进入人工审查。",
          ...detail.evaluation.checks.map(
            (check, index) =>
              `检查 ${index + 1}：${escapeHtml(
                displayLabel(
                  IMPROVEMENT_CHECK_OUTCOME_LABELS,
                  check.outcome,
                ),
              )}`,
          ),
        ];
  const decision =
    detail.decision.status === "none"
      ? ["尚未作出审查决定。"]
      : detail.decision.status === "rejected"
        ? [
            `已退回 · ${escapeHtml(
              detail.decision.reason === undefined
                ? "未说明原因"
                : displayLabel(
                    IMPROVEMENT_DECISION_REASON_LABELS,
                    detail.decision.reason,
                  ),
            )}`,
          ]
        : [
            "已批准 · 仅限一次版本切换审查，不等于激活或部署",
            ...(detail.decision.expires_at === undefined
              ? ["旧记录未声明期限，不能用于激活"]
              : [`有效至 ${deadline(detail.decision.expires_at)}`]),
            ...(detail.decision.consumed_at === undefined
              ? ["尚未用于激活"]
              : ["此批准已经用于一次激活，不能再次使用"]),
          ];
  const isolation =
    detail.isolation.status === "not_recorded"
      ? ["尚未记录隔离证据；进程或容器名称本身不能作为隔离证明。"]
      : [
          escapeHtml(
            displayLabel(
              IMPROVEMENT_ISOLATION_STATUS_LABELS,
              detail.isolation.status,
            ),
          ),
          `隔离载体：${escapeHtml(
            detail.isolation.isolation_kind === undefined
              ? "未声明"
              : displayLabel(
                  IMPROVEMENT_ISOLATION_KIND_LABELS,
                  detail.isolation.isolation_kind,
                ),
          )}`,
          `已核对边界：${(detail.isolation.areas ?? [])
            .map((area) =>
              escapeHtml(displayLabel(IMPROVEMENT_BOUNDARY_LABELS, area)),
            )
            .join("、") || "无"}`,
          ...(detail.isolation.reason === undefined
            ? []
            : [
                `未通过原因：${escapeHtml(
                  displayLabel(
                    IMPROVEMENT_ISOLATION_REASON_LABELS,
                    detail.isolation.reason,
                  ),
                )}`,
              ]),
        ];
  const review = detail.review.ready
    ? ["可人工审查；审查不会授予激活权限。"]
    : [
        `暂不可审查 · ${detail.review.blockers
          .map((blocker) =>
            escapeHtml(
              displayLabel(IMPROVEMENT_REVIEW_BLOCKER_LABELS, blocker),
            ),
          )
          .join("、")}`,
      ];
  const files =
    detail.files.length === 0
      ? "<li>无文件</li>"
      : detail.files
          .map(
            (file) =>
              `<li>${escapeHtml(file.path)} · ${file.byte_length} 字节</li>`,
          )
          .join("");
  const evaluationTechnical =
    detail.evaluation.status === "not_evaluated"
      ? []
      : [
          `评估清单 ${detail.evaluation.checklist_id}@${detail.evaluation.checklist_version}`,
          ...detail.evaluation.checks.map(
            (check) => `${check.check_id} ${check.outcome}`,
          ),
          `工具链摘要 ${detail.evaluation.toolchain_digest}`,
          `测试样本摘要 ${detail.evaluation.fixture_digest}`,
        ];
  const courseMapping =
    detail.course_mapping_check === undefined
      ? []
      : [
          detail.course_mapping_check.status === "passed"
            ? "课程映射评估通过。"
            : "课程映射评估未通过，当前不能批准。",
          ...detail.course_mapping_check.checks.map(
            (check) =>
              `${escapeHtml(check.id)}：${check.passed ? "通过" : "失败"}`,
          ),
        ];
  const courseMappingTechnical =
    detail.course_mapping_check === undefined
      ? []
      : [
          `课程映射 ${detail.course_mapping_check.mapping_id}`,
          `映射摘要 ${detail.course_mapping_check.mapping_digest}`,
          `文件摘要 ${detail.course_mapping_check.file_sha256}`,
          `检查清单 ${detail.course_mapping_check.checklist}`,
          ...detail.course_mapping_check.checks.map(
            (check) => `${check.id} ${check.passed ? "passed" : "failed"}`,
          ),
        ];
  const decisionTechnical =
    detail.decision.status === "none"
      ? []
      : [
          ...(detail.decision.reason === undefined
            ? []
            : [`决定原因 ${detail.decision.reason}`]),
          ...(detail.decision.effect === undefined
            ? []
            : [`授权效果 ${detail.decision.effect}`]),
          ...(detail.decision.approval_digest === undefined
            ? []
            : [`批准摘要 ${detail.decision.approval_digest}`]),
          ...(detail.decision.expires_at === undefined
            ? []
            : [`批准到期 ${detail.decision.expires_at}`]),
          ...(detail.decision.consumed_at === undefined
            ? []
            : [`批准消费 ${detail.decision.consumed_at}`]),
          ...(detail.decision.decided_by === undefined
            ? []
            : [`决定人 ${detail.decision.decided_by}`]),
          ...(detail.decision.decided_at === undefined
            ? []
            : [`决定时间 ${detail.decision.decided_at}`]),
        ];
  const isolationTechnical = [
    `隔离状态 ${detail.isolation.status}`,
    ...(detail.isolation.isolation_kind === undefined
      ? []
      : [`隔离载体 ${detail.isolation.isolation_kind}`]),
    ...(detail.isolation.areas === undefined
      ? []
      : [`隔离边界 ${detail.isolation.areas.join(",")}`]),
    ...(detail.isolation.reason === undefined
      ? []
      : [`隔离失败原因 ${detail.isolation.reason}`]),
  ];
  const body = [
    "<h1>改进候选</h1>",
    csrfToken === undefined
      ? '<p class="meta">合成候选。审查决定在本机处理。</p>'
      : '<p class="meta">合成候选。可在本页签发审查批准或退回；批准不激活、不部署、不执行。</p>',
    `<h2>候选概览</h2><p>${detail.files.length} 个文件 · 权限新增 ${detail.permission_delta.added.length} / 移除 ${detail.permission_delta.removed.length} · 新依赖 ${detail.new_dependencies.length}</p>`,
    ...(detail.supersedes_candidate_id === undefined
      ? []
      : ["<p class=\"meta\">这是对已退回候选的重新制作。</p>"]),
    `<h2>影响文件</h2><ul>${files}</ul>`,
    `<h2>审查条件</h2><ul>${review.map((item) => `<li>${item}</li>`).join("")}</ul>`,
    `<h2>评估结果</h2><ul>${evaluation.map((item) => `<li>${item}</li>`).join("")}</ul>`,
    ...(courseMapping.length === 0
      ? []
      : [`<h2>课程映射</h2><ul>${courseMapping.map((item) => `<li>${item}</li>`).join("")}</ul>`]),
    `<h2>隔离证据</h2><ul>${isolation.map((item) => `<li>${item}</li>`).join("")}</ul>`,
    `<h2>审查决定</h2><ul>${decision.map((item) => `<li>${item}</li>`).join("")}</ul>`,
    ...(csrfToken !== undefined && detail.decision.status === "none"
      ? [
          "<h2>操作</h2>",
          '<button id="pi-improvement-reject" type="button">退回候选</button>',
          ...(detail.review.ready
            ? ['<button id="pi-improvement-approve" type="button">批准候选</button>']
            : []),
          "<p class=\"meta\">退回只记录负向决定；批准只签发审查批准。两者都不激活、不部署，也不删除工件。</p>",
        ]
      : []),
    technicalDetails([
      `候选 ${detail.candidate_id}`,
      `请求 ${detail.request_id}`,
      `修订 ${detail.revision}`,
      `候选摘要 ${detail.candidate_digest}`,
      `基线摘要 ${detail.base_digest}`,
      ...(detail.supersedes_candidate_id === undefined
        ? []
        : [`重做自 ${detail.supersedes_candidate_id}`]),
      ...evaluationTechnical,
      ...courseMappingTechnical,
      ...decisionTechnical,
      ...isolationTechnical,
      ...detail.files.map(
        (file) => `${file.path} 摘要 ${file.digest_sha256}`,
      ),
      ...detail.permission_delta.added.map(
        (capability) => `新增权限 ${capability}`,
      ),
      ...detail.permission_delta.removed.map(
        (capability) => `移除权限 ${capability}`,
      ),
      ...detail.new_dependencies.map(
        (dependency) => `新依赖 ${dependency}`,
      ),
    ]),
    "<h2>代码差异</h2>",
    `<pre class="diff">${escapeHtml(detail.diff)}</pre>`,
    '<p><a href="/mobile/improvement/page">返回候选列表</a></p>',
  ].join("\n");
  if (csrfToken === undefined) return layout("Pi 改进候选", body);
  return appLayout("Pi 改进候选", "improvement", [
    ["pi-csrf", csrfToken],
    ["pi-candidate-id", detail.candidate_id],
    ["pi-candidate-digest", detail.candidate_digest],
  ], body);
}

export function renderMobileReviewPage(view: LocalReviewView): string {
  const sections = view.sources.map((summary) => {
    const counts =
      summary.counts
        .filter((count) => count.count > 0)
        .map(
          (count) =>
            `${escapeHtml(
              mobileReviewCountLabel(summary.source, count.key),
            )} ${count.count}`,
        )
        .join("、") || "无";
    const meta = [`共 ${summary.total} 条 · ${counts}`];
    if (summary.truncated) {
      meta.push(`条目已截断，仅显示前 ${summary.entries.length} 条`);
    }
    if (summary.source === "facts" && summary.excluded_by_purpose > 0) {
      meta.push(
        `因用途不允许或已停止使用排除 ${summary.excluded_by_purpose} 条`,
      );
    }
    const entries =
      summary.entries.length === 0
        ? '<li class="mobile-item"><p class="meta">这个时间段没有需要关注的事项</p></li>'
        : summary.entries
            .map((entry) => {
              const href = reviewEntryHref(entry);
              const content = describeMobileReviewEntry(entry);
              return href === undefined
                ? `<li class="mobile-item"><p>${content}</p></li>`
                : `<li class="mobile-item"><a class="mobile-item-link" href="${escapeHtml(href)}"><p>${content}</p><span class="mobile-chevron" aria-hidden="true">›</span></a></li>`;
            })
            .join("\n");
    return [
      '<section class="mobile-group">',
      `<h2>${escapeHtml(MOBILE_REVIEW_SOURCE_LABELS[summary.source])}</h2>`,
      ...meta.map((line) => `<p class="meta">${line}</p>`),
      `<ul class="mobile-list">\n${entries}\n</ul>`,
      "</section>",
    ].join("\n");
  });
  const schedule = view.automation.schedule;
  const automation =
    view.automation.configured && schedule !== null
      ? [
          `策略状态 ${escapeHtml(
            mobileLabel(MOBILE_REVIEW_AUTOMATION_LABELS, view.automation.state),
          )}`,
          `每 ${Math.max(1, Math.round(schedule.cadence_ms / 60_000))} 分钟检查一次 · 每日最多 ${schedule.daily_suggestion_budget} 条`,
          schedule.quiet_hours === null
            ? "未设置静默时段"
            : `静默时段 ${String(schedule.quiet_hours.start_minute).padStart(2, "0")}:00–${String(schedule.quiet_hours.end_minute).padStart(2, "0")}:00 · ${schedule.quiet_now ? "当前静默中" : "当前可提醒"}`,
          `通知方式 ${escapeHtml(
            mobileLabel(
              MOBILE_REVIEW_NOTIFICATION_LABELS,
              schedule.notification_mode,
            ),
          )}`,
          schedule.review === null
            ? "回顾配置无效，后台检查会跳过，不读取私密内容"
            : `回顾范围 ${escapeHtml(
                MOBILE_REVIEW_PERIOD_LABELS[schedule.review.period],
              )} · ${schedule.review.sources
                .map((source) =>
                  escapeHtml(MOBILE_REVIEW_SOURCE_LABELS[source]),
                )
                .join("、")} · 用途 ${escapeHtml(
                MOBILE_REVIEW_PURPOSE_LABELS[schedule.review.purpose],
              )}`,
          schedule.last_delivery === null
            ? "尚未排队回顾摘要"
            : `最近通知 ${escapeHtml(
                mobileLabel(
                  MOBILE_REVIEW_DELIVERY_LABELS,
                  schedule.last_delivery.state,
                ),
              )} · 尝试 ${schedule.last_delivery.attempts} 次 · ${deadline(schedule.last_delivery.updated_at)}`,
          "通知只包含数量和状态，不含标题、正文或事实值。",
        ]
      : ["未登记 local_review 策略；本页只按需生成，不调度、不通知"];
  const presets = MOBILE_REVIEW_PRESETS.map(
    (preset) =>
      `<a class="mobile-link" href="${escapeHtml(reviewHref(preset))}">${escapeHtml(preset.label)}</a>`,
  ).join("\n");
  const body = [
    `<header class="mobile-header"><p class="meta">本机回顾</p><h1>${escapeHtml(MOBILE_REVIEW_PERIOD_LABELS[view.period])}</h1>`,
    `<p class="meta">${deadline(view.window.start_at)} 至 ${deadline(view.window.end_at)}</p></header>`,
    `<p class="meta">生成于 ${deadline(view.generated_at)} · 本地整理 · 不调用模型、连接器或外部服务 · 用途 ${escapeHtml(MOBILE_REVIEW_PURPOSE_LABELS[view.purpose])}</p>`,
    ...(view.action_types === undefined ? [] : [
      `<p class="meta">操作类型 · ${view.action_types.map((type) =>
        escapeHtml(mobileLabel(MOBILE_REVIEW_ACTION_TYPE_LABELS, type))).join("、")}</p>`,
    ]),
    "<h2>预设视图</h2>",
    `<nav class="mobile-nav" aria-label="回顾视图">\n${presets}\n</nav>`,
    '<p class="meta">页面每次按固定周期重新读取；当前结果不会写入通知。</p>',
    ...sections,
    "<h2>提醒状态</h2>",
    `<ul class="mobile-list mobile-card">\n${automation.map((line) => `<li>${line}</li>`).join("\n")}\n</ul>`,
    "<p class=\"meta\">敏感事实只显示状态，不展示值；本页不缓存原文。</p>",
    '<p><a href="/mobile">返回待处理</a></p>',
  ].join("\n");
  return appLayout("Pi 手机回顾", "review", [], body);
}

function reviewEntryHref(entry: LocalReviewEntry): string | undefined {
  if (entry.kind === "commitments" && entry.inbox_item_id !== undefined) {
    return `/mobile/inbox/${encodeURIComponent(entry.inbox_item_id)}/page`;
  }
  if (entry.kind === "inbox") {
    return `/mobile/inbox/${encodeURIComponent(entry.inbox_item_id)}/page`;
  }
  if (entry.kind === "actions") {
    const ledger = mobileReviewActionLedger(entry.action_type);
    return ledger === undefined || entry.safe_ref === undefined
      ? undefined
      : `/mobile/ledger/${ledger}/${encodeURIComponent(entry.safe_ref)}/page`;
  }
  return undefined;
}

function mobileReviewActionLedger(
  actionType: LocalReviewActionEntry["action_type"],
): ActionLedgerKind | undefined {
  switch (actionType) {
    case "email.send":
      return "email_action";
    case "social.react":
      return "social_react";
    case "course.upload":
      return "course_upload";
    case "course.submit":
    case "course.resubmit":
      return "course_submission";
    case "message.send":
    case "message.reply":
      return "message_send";
  }
}

export function mobileHtmlResponse(
  body: string,
  headers: Readonly<Record<string, string>> = MOBILE_APP_HEADERS,
  status = 200,
): Response {
  return new Response(body, { status, headers });
}

const MOBILE_EXTENSION_LEVEL_LABELS: Readonly<Record<string, string>> =
  Object.freeze({
    A: "声明式扩展",
    B: "隔离扩展",
    C: "本机变更",
  });

const MOBILE_EXTENSION_STATE_LABELS: Readonly<Record<string, string>> =
  Object.freeze({
    none: "未启用",
    active: "已启用",
    intent_recorded: "正在切换",
    switched: "已切换，等待实例就绪",
    not_switched: "未完成切换",
    superseded: "已被新版本替代",
    manual_review: "需要人工核对",
  });

const MOBILE_EXTENSION_OPERATION_LABELS: Readonly<Record<string, string>> =
  Object.freeze({
    activate: "激活",
    rollback: "回退",
  });

const MOBILE_EXTENSION_SETTLEMENT_LABELS: Readonly<Record<string, string>> =
  Object.freeze({
    snapshot_not_switched: "版本尚未切换",
    awaiting_instance_ready: "等待实例就绪",
    instance_ready: "实例已就绪",
    superseded_by_other_generation: "已被其他版本替代",
    artifact_mismatch: "实例版本与预期不符",
    artifact_missing: "实例文件缺失",
    instance_version_unknown: "无法确认实例版本",
    already_settled: "此前已经结算",
  });

const MOBILE_EXTENSION_DISABLE_LABELS: Readonly<Record<string, string>> =
  Object.freeze({
    health_failure: "健康检查失败",
    manual: "已人工停用",
  });

const MOBILE_EXTENSION_RECOVERY_ACTION_LABELS: Readonly<
  Record<string, string>
> = Object.freeze({
  no_action: "无需操作",
  resume_waiting_settlement: "等待实例结算",
  manual_review: "需要人工核对",
  stop_new_work: "停止接受新任务",
});

const MOBILE_EXTENSION_RECOVERY_REASON_LABELS: Readonly<
  Record<string, string>
> = Object.freeze({
  no_pending_intent: "没有未结算的切换",
  settled: "切换已经结算",
  waiting_instance: "等待实例报告装载结果",
  instance_version_unknown: "无法确认当前实例版本",
  artifact_missing: "找不到登记的实例文件",
  artifact_mismatch: "实例文件与登记版本不一致",
  superseded: "切换已被更新版本替代",
  not_switched: "快照没有完成切换",
});

const MOBILE_EXTENSION_TASK_DISPOSITION_LABELS: Readonly<
  Record<string, string>
> = Object.freeze({
  no_action: "无需操作",
  keep_old_version: "保留旧版本完成",
  manual_review: "需要人工核对",
});

const MOBILE_EXTENSION_TASK_REASON_LABELS: Readonly<Record<string, string>> =
  Object.freeze({
    released: "任务已经释放版本固定",
    current_version: "任务固定当前版本",
    old_version_available: "旧版本仍可回退",
    old_version_unregistered: "旧版本已无法回退",
  });

const MOBILE_EXTENSION_AREA_LABELS: Readonly<Record<string, string>> =
  Object.freeze({
    process_isolation: "进程隔离",
    typed_ipc: "类型化进程通信",
    resource_limits: "资源上限",
    filesystem: "文件访问",
    network: "网络访问",
    credentials: "凭据访问",
    private_egress: "私密数据出口",
  });

const MOBILE_EXTENSION_CHANGE_KIND_LABELS: Readonly<Record<string, string>> =
  Object.freeze({
    host_code: "宿主代码",
    dependency: "依赖",
    host_or_kernel: "宿主或系统内核",
    security_kernel: "安全内核",
    database_schema: "数据库结构",
  });

const MOBILE_EXTENSION_CHANGE_DECISION_LABELS: Readonly<
  Record<string, string>
> = Object.freeze({
  none: "等待审查",
  approve_for_manual_deploy: "可转本机人工部署",
  reject: "已拒绝",
  needs_more_info: "需要补充信息",
});

const MOBILE_EXTENSION_CHANGE_OPERATION_LABELS: Readonly<
  Record<string, string>
> = Object.freeze({
  added: "新增",
  modified: "修改",
  removed: "删除",
});

const MOBILE_EMAIL_VARIANT_KIND_LABELS: Readonly<Record<string, string>> =
  Object.freeze({
    reply: "回复发件人",
    reply_all: "回复全部",
    forward: "转发",
  });

const MOBILE_VISIBILITY_LABELS: Readonly<Record<string, string>> =
  Object.freeze({
    private: "仅自己",
    restricted: "限定收件人",
    public: "公开",
  });

const MOBILE_CLOUD_DRAFT_STATE_LABELS: Readonly<Record<string, string>> =
  Object.freeze({
    declared: "已登记",
    unknown: "结果待确认",
    confirmed: "已确认",
  });

const MOBILE_CLOUD_DRAFT_OPERATION_LABELS: Readonly<Record<string, string>> =
  Object.freeze({
    create: "创建",
    update: "更新",
    delete: "删除",
  });

const MOBILE_CONTENT_MATCH_LABELS: Readonly<Record<string, string>> =
  Object.freeze({
    match: "内容一致",
    drift: "远端内容已变化",
    unknown: "尚无法比较",
  });

function mobileLabel(
  labels: Readonly<Record<string, string>>,
  value: string,
): string {
  return labels[value] ?? value;
}

/**
 * LATER-03 切片 5：已配对手机的扩展槽位只读页。
 *
 * 只显示槽位、等级、generation、工件标识与阶段；不含批准摘要、无表单或
 * 脚本，不提供激活、结算、回退或停止入口。
 */
export function renderMobileExtensionPage(
  view: ExtensionActivationListView,
): string {
  const items =
    view.slots.length === 0
      ? ["<li>无扩展槽位</li>"]
      : view.slots.map((slot) => {
          const status = mobileLabel(
            MOBILE_EXTENSION_STATE_LABELS,
            slot.state,
          );
          const operation =
            slot.operation === undefined
              ? ""
              : ` · 最近${escapeHtml(
                  mobileLabel(
                    MOBILE_EXTENSION_OPERATION_LABELS,
                    slot.operation,
                  ),
                )}`;
          const settlement =
            slot.settlement_reason === undefined
              ? ""
              : ` · ${escapeHtml(
                  mobileLabel(
                    MOBILE_EXTENSION_SETTLEMENT_LABELS,
                    slot.settlement_reason,
                  ),
                )}`;
          const disabled =
            slot.disabled_reason === undefined
              ? ""
              : `<p class="error">${escapeHtml(
                  mobileLabel(
                    MOBILE_EXTENSION_DISABLE_LABELS,
                    slot.disabled_reason,
                  ),
                )}</p>`;
          return [
            '<li class="mobile-card">',
            `<h2>${escapeHtml(
              mobileLabel(MOBILE_EXTENSION_LEVEL_LABELS, slot.level),
            )} · ${escapeHtml(status)}</h2>`,
            `<p>${escapeHtml(status)}${operation}${settlement}</p>`,
            disabled,
            `<p class="meta">${slot.pinned_tasks} 个在途任务继续使用原版本</p>`,
            '<details class="mobile-technical-details"><summary>技术信息</summary>',
            `<p class="meta">槽位 ${escapeHtml(slot.slot_id)} · generation ${slot.generation}</p>`,
            `<p class="meta">工件 ${escapeHtml(slot.artifact_id ?? "无")} · 待结算意图 ${escapeHtml(slot.pending_intent_id ?? "无")}</p>`,
            "</details>",
            "</li>",
          ]
            .filter((part) => part !== "")
            .join("\n");
        });
  const body = [
    "<h1>扩展槽位</h1>",
    '<p class="meta">只读；不激活、不结算、不回退、不停止实例</p>',
    `<p class="meta">共 ${view.slots.length} 项 · 已启用 ${view.active} · 待结算 ${view.pending} · 需人工 ${view.manual_review} · 在途任务 ${view.pinned_tasks} · 已停用 ${view.disabled}</p>`,
    '<nav class="mobile-nav" aria-label="扩展状态">',
    '<a class="mobile-link" href="/mobile/extension/recovery/page">恢复核对</a>',
    '<a class="mobile-link" href="/mobile/extension/tasks/page">在途任务</a>',
    '<a class="mobile-link" href="/mobile/extension/acceptance/page">验收状态</a>',
    '<a class="mobile-link" href="/mobile/extension/change/page">本机变更</a>',
    "</nav>",
    '<p class="meta">真实执行：未运行</p>',
    `<ul class="mobile-list">\n${items.join("\n")}\n</ul>`,
    '<p><a href="/mobile">返回首页</a></p>',
  ].join("\n");
  return layout("Pi 扩展槽位", body);
}

/**
 * LATER-03 切片 5：已配对手机的崩溃恢复只读页。
 *
 * 只显示快照 generation、未结算意图与固定处置建议；无停止、重试、结算
 * 或切换入口，也不含脚本。
 */
export function renderMobileExtensionRecoveryPage(
  view: ExtensionRecoveryView,
): string {
  const items =
    view.findings.length === 0
      ? ["<li>无扩展槽位</li>"]
      : view.findings.map((finding) => {
          const action = mobileLabel(
            MOBILE_EXTENSION_RECOVERY_ACTION_LABELS,
            finding.action,
          );
          const reason = mobileLabel(
            MOBILE_EXTENSION_RECOVERY_REASON_LABELS,
            finding.reason,
          );
          const pendingOperation =
            finding.pending_operation === undefined
              ? ""
              : ` · 未结算${escapeHtml(
                  mobileLabel(
                    MOBILE_EXTENSION_OPERATION_LABELS,
                    finding.pending_operation,
                  ),
                )}`;
          return [
            '<li class="mobile-card">',
            `<h2>${escapeHtml(action)}</h2>`,
            `<p>${escapeHtml(reason)}${pendingOperation}</p>`,
            '<details class="mobile-technical-details"><summary>技术信息</summary>',
            `<p class="meta">槽位 ${escapeHtml(finding.slot_id)} · ${escapeHtml(
              mobileLabel(MOBILE_EXTENSION_LEVEL_LABELS, finding.level),
            )} · generation ${finding.generation}</p>`,
            `<p class="meta">工件 ${escapeHtml(finding.artifact_id ?? "无")} · 意图 ${escapeHtml(finding.intent_id ?? "无")} ${finding.expected_generation ?? "?"}→${finding.target_generation ?? "?"}</p>`,
            "</details>",
            "</li>",
          ].join("\n");
        });
  const body = [
    "<h1>扩展恢复核对</h1>",
    '<p class="meta">只读；不停止实例、不重试、不重放批准、不重写快照</p>',
    `<p class="meta">共 ${view.findings.length} 项 · 等待结算 ${view.waiting} · 需人工 ${view.manual_review}</p>`,
    `<ul class="mobile-list">\n${items.join("\n")}\n</ul>`,
    '<p><a href="/mobile/extension/page">扩展槽位</a> · <a href="/mobile">返回首页</a></p>',
  ].join("\n");
  return layout("Pi 扩展恢复核对", body);
}


/**
 * LATER-03 切片 8：已配对手机的在途任务只读核对页。
 *
 * 只显示固定版本与处置建议；不读取任务内容、不调用连接器、不提供重发
 * 或核对写入口，也不含脚本。
 */
export function renderMobileExtensionTaskPage(
  view: ExtensionPinnedTaskListView,
): string {
  const items =
    view.tasks.length === 0
      ? ["<li>无在途任务</li>"]
      : view.tasks.map((task) => {
          const disposition = mobileLabel(
            MOBILE_EXTENSION_TASK_DISPOSITION_LABELS,
            task.disposition,
          );
          const reason = mobileLabel(
            MOBILE_EXTENSION_TASK_REASON_LABELS,
            task.reason,
          );
          return [
            '<li class="mobile-card">',
            `<h2>${escapeHtml(disposition)}</h2>`,
            `<p>${task.current ? "固定当前版本" : "仍使用旧版本"} · ${escapeHtml(reason)}</p>`,
            task.released_at === undefined
              ? ""
              : '<p class="meta">任务已经释放版本固定</p>',
            '<details class="mobile-technical-details"><summary>技术信息</summary>',
            `<p class="meta">槽位 ${escapeHtml(task.slot_id)} · 任务 ${escapeHtml(task.task_id)}</p>`,
            `<p class="meta">工件 ${escapeHtml(task.artifact_id)} · generation ${task.generation} · 固定于 ${escapeHtml(task.pinned_at)}</p>`,
            "</details>",
            "</li>",
          ]
            .filter((part) => part !== "")
            .join("\n");
        });
  const body = [
    "<h1>在途任务核对</h1>",
    '<p class="meta">只读；不读取任务内容、不调用连接器、不重发</p>',
    `<p class="meta">共 ${view.tasks.length} 项 · 在途 ${view.in_flight} · 需人工 ${view.manual_review}</p>`,
    `<ul class="mobile-list">\n${items.join("\n")}\n</ul>`,
    '<p><a href="/mobile/extension/page">扩展槽位</a> · <a href="/mobile">返回首页</a></p>',
  ].join("\n");
  return layout("Pi 在途任务核对", body);
}


/**
 * LATER-04：已配对手机的 B 级验收只读页。
 *
 * 只显示边界验收状态、逐项权限与 blocker；手机不能记录验收或自授扩权，
 * 页面无表单或脚本。
 */
export function renderMobileExtensionAcceptancePage(
  view: ExtensionAcceptanceListView,
): string {
  const items =
    view.slots.length === 0
      ? ["<li>无扩展槽位</li>"]
      : view.slots.map((slot) => {
          const areas =
            slot.accepted_areas.length === 0
              ? "无"
              : slot.accepted_areas
                  .map((area) => mobileLabel(MOBILE_EXTENSION_AREA_LABELS, area))
                  .join("、");
          const permissions =
            slot.permissions.length === 0
              ? "无"
              : slot.permissions
                  .map(
                    (permission) =>
                      `${permission.capability} ${permission.accepted ? "通过" : "待定"}`,
                  )
                  .join("、");
          const blockers =
            slot.blockers.length === 0
              ? ""
              : ` · 待处理 ${escapeHtml(slot.blockers.join("、"))}`;
          return [
            '<li class="mobile-card">',
            `<h2>${slot.ready ? "可进入本机启用审查" : "尚未通过验收"}</h2>`,
            `<p>已核验：${escapeHtml(areas)}</p>`,
            `<p>权限：${escapeHtml(permissions)}${blockers}</p>`,
            '<details class="mobile-technical-details"><summary>技术信息</summary>',
            `<p class="meta">槽位 ${escapeHtml(slot.slot_id)} · ${escapeHtml(
              mobileLabel(MOBILE_EXTENSION_LEVEL_LABELS, slot.level),
            )} · 私密出口 ${escapeHtml(slot.private_egress)}</p>`,
            "</details>",
            "</li>",
          ].join("\n");
        });
  const body = [
    "<h1>扩展验收</h1>",
    '<p class="meta">只读；手机不能记录验收或自授扩权</p>',
    `<p class="meta">共 ${view.slots.length} 项 · 就绪 ${view.ready} · 待验收 ${view.pending} · 需宿主审查 ${view.requires_host_review}</p>`,
    `<ul class="mobile-list">\n${items.join("\n")}\n</ul>`,
    '<p><a href="/mobile">返回首页</a></p>',
  ].join("\n");
  return layout("Pi 扩展验收", body);
}


/**
 * LATER-04：已配对手机的 C 级变更只读列表页。
 *
 * 只显示变更标识、类别、标题与审查状态；手机只能预览，不能批准、部署或
 * 启用，页面无表单或脚本。
 */
export function renderMobileExtensionChangeListPage(
  view: ExtensionChangeListView,
): string {
  const items =
    view.changes.length === 0
      ? ["<li>无 C 级变更</li>"]
      : view.changes.map(
          (change) => {
            const status = mobileLabel(
              MOBILE_EXTENSION_CHANGE_DECISION_LABELS,
              change.decision_status,
            );
            return [
              '<li class="mobile-card">',
              `<h2><a href="/mobile/extension/change/${encodeURIComponent(change.change_id)}/page">${escapeHtml(change.title)}</a></h2>`,
              `<p>${escapeHtml(
                mobileLabel(MOBILE_EXTENSION_CHANGE_KIND_LABELS, change.kind),
              )} · ${escapeHtml(status)}</p>`,
              `<p class="meta">${change.item_count} 项变更 · 实际部署仅在本机人工处理</p>`,
              `<details class="mobile-technical-details"><summary>技术信息</summary><p class="meta">变更 ${escapeHtml(change.change_id)} · 部署 ${escapeHtml(change.deploy)}</p></details>`,
              "</li>",
            ].join("\n");
          },
        );
  const body = [
    "<h1>C 级人工变更</h1>",
    '<p class="meta">只读预览；手机不能批准、部署或启用</p>',
    `<p class="meta">共 ${view.total} 项 · 待审查 ${view.pending} · 转人工部署 ${view.approved_for_manual_deploy} · 拒绝 ${view.rejected} · 需补充 ${view.needs_more_info}</p>`,
    `<ul class="mobile-list">\n${items.join("\n")}\n</ul>`,
    '<p><a href="/mobile">返回首页</a></p>',
  ].join("\n");
  return layout("Pi C 级人工变更", body);
}

/**
 * LATER-04：已配对手机的 C 级变更只读审查包页。
 *
 * 展示逐条路径/操作与摘要，不显示差异正文；无表单或脚本，不提供批准或
 * 部署入口。
 */
export function renderMobileExtensionChangePage(
  detail: ExtensionChangeDetail,
): string {
  const items = detail.items.map(
    (item) =>
      `<li>${escapeHtml(item.path)} · ${escapeHtml(
        mobileLabel(MOBILE_EXTENSION_CHANGE_OPERATION_LABELS, item.operation),
      )}</li>`,
  );
  const review = mobileLabel(
    MOBILE_EXTENSION_CHANGE_DECISION_LABELS,
    detail.review.status,
  );
  const body = [
    "<h1>C 级变更审查包</h1>",
    '<p class="meta">只读预览；不含差异正文；实际启用转本机单独处理</p>',
    `<h2>${escapeHtml(detail.title)}</h2>`,
    `<p>${escapeHtml(
      mobileLabel(MOBILE_EXTENSION_CHANGE_KIND_LABELS, detail.kind),
    )} · ${escapeHtml(review)}</p>`,
    `<p>${detail.items.length} 项文件变更；实际部署仅在本机人工处理。</p>`,
    `<ul class="mobile-card">\n${items.join("\n")}\n</ul>`,
    '<details class="mobile-technical-details"><summary>技术信息</summary>',
    `<p class="meta">变更 ${escapeHtml(detail.change_id)} · 部署 ${escapeHtml(detail.deploy)} · 授权 ${escapeHtml(detail.grants)}</p>`,
    `<p class="meta">摘要 ${escapeHtml(detail.change_digest)} · 差异 ${escapeHtml(detail.diff_digest)} · 回退 ${escapeHtml(detail.rollback_digest)}</p>`,
    "</details>",
    '<p><a href="/mobile/extension/change/page">变更列表</a> · <a href="/mobile">返回首页</a></p>',
  ].join("\n");
  return layout("Pi C 级变更审查包", body);
}


/**
 * LATER-05 切片 3：已配对手机的邮件变体只读页。
 *
 * 只显示种类、计数、披露范围与能力开关；手机不能创建、批准或派发，
 * 页面无表单或脚本，也不含正文、真实地址或附件名。
 */
export function renderMobileEmailVariantPage(
  view: EmailVariantListView,
): string {
  const items =
    view.variants.length === 0
      ? ["<li>无变体登记</li>"]
      : view.variants.map(
          (variant) => [
            '<li class="mobile-card">',
            `<h2>${escapeHtml(
              mobileLabel(MOBILE_EMAIL_VARIANT_KIND_LABELS, variant.kind),
            )}</h2>`,
            `<p>${variant.recipient_count} 位收件人 · ${variant.attachment_count} 个附件 · ${escapeHtml(
              mobileLabel(MOBILE_VISIBILITY_LABELS, variant.visibility),
            )} · ${variant.enabled ? "已开放" : "未开放"}</p>`,
            `<details class="mobile-technical-details"><summary>技术信息</summary><p class="meta">变体 ${escapeHtml(variant.variant_id)} · 授权 ${escapeHtml(variant.grants)}</p></details>`,
            "</li>",
          ].join("\n"),
        );
  const reply = view.capabilities.reply ? "开放" : "关闭";
  const replyAll = view.capabilities.reply_all ? "开放" : "关闭";
  const forward = view.capabilities.forward ? "开放" : "关闭";
  const body = [
    "<h1>邮件变体登记</h1>",
    '<p class="meta">只读预览；手机不能创建、批准或派发</p>',
    `<p class="meta">共 ${view.total} 项 · 回复发件人 ${reply} · 回复全部 ${replyAll} · 转发 ${forward}</p>`,
    '<p class="meta">派发尚未开放；真实执行未运行</p>',
    `<ul class="mobile-list">\n${items.join("\n")}\n</ul>`,
    '<p><a href="/mobile">返回首页</a></p>',
  ].join("\n");
  return layout("Pi 邮件变体登记", body);
}


/**
 * LATER-05 切片 5：已配对手机的云草稿映射只读页。
 *
 * 只显示映射、状态、操作与内容一致性；手机不能创建、修改或删除远端草稿，
 * 页面无表单或脚本，也不含正文、真实远端 id 或地址。
 */
export function renderMobileCloudDraftPage(
  view: CloudDraftListView,
): string {
  const items =
    view.drafts.length === 0
      ? ["<li>无云草稿映射</li>"]
      : view.drafts.map(
          (draft) => [
            '<li class="mobile-card">',
            `<h2>${escapeHtml(
              mobileLabel(MOBILE_CLOUD_DRAFT_STATE_LABELS, draft.state),
            )}</h2>`,
            `<p>${escapeHtml(
              mobileLabel(MOBILE_CONTENT_MATCH_LABELS, draft.content_match),
            )} · 已登记${draft.operations
              .map((operation) =>
                escapeHtml(
                  mobileLabel(MOBILE_CLOUD_DRAFT_OPERATION_LABELS, operation),
                ),
              )
              .join("、")}</p>`,
            `<details class="mobile-technical-details"><summary>技术信息</summary><p class="meta">云草稿 ${escapeHtml(draft.cloud_draft_id)} · 本地草稿 ${escapeHtml(draft.local_draft_id)} · revision ${draft.local_revision} · 授权 ${escapeHtml(draft.grants)}</p></details>`,
            "</li>",
          ].join("\n"),
        );
  const create = view.capabilities.create ? "开放" : "关闭";
  const update = view.capabilities.update ? "开放" : "关闭";
  const del = view.capabilities.delete ? "开放" : "关闭";
  const body = [
    "<h1>云草稿映射</h1>",
    '<p class="meta">只读预览；手机不能创建、修改或删除远端草稿</p>',
    `<p class="meta">共 ${view.total} 项 · 已确认 ${view.confirmed} · 未知 ${view.unknown} · 漂移 ${view.drifted}</p>`,
    `<p class="meta">创建 ${create} · 更新 ${update} · 删除 ${del} · 远端写尚未开放</p>`,
    `<ul class="mobile-list">\n${items.join("\n")}\n</ul>`,
    '<p><a href="/mobile">返回首页</a></p>',
  ].join("\n");
  return layout("Pi 云草稿映射", body);
}

const cloudDraftCreateStates: Readonly<Record<MobileCloudDraftCreateView["state"], string>> = {
  awaiting_approval: "待批准",
  approved: "已批准",
  dispatch_intent: "正在确认",
  succeeded: "已核实创建",
  failed: "创建失败",
  unknown: "结果未确认",
};

const cloudDraftCreateActions = {
  approve: "批准此版本",
  dispatch: "创建云草稿",
  reconcile: "查询创建结果",
  observe: "核对云端副本",
} as const;

const cloudDraftObservationLabels: Readonly<Record<CloudDraftObservation["state"], string>> = {
  unchanged: "云端副本与已创建版本一致",
  changed: "云端副本已变化",
  not_found: "云端未找到这份草稿",
  unavailable: "暂时无法核对云端副本",
};

export function renderMobileCloudDraftCreatePage(view: MobileCloudDraftCreateView, csrf: string): string {
  const { next_action: action, remote_observation: observation } = view;
  const updating = view.operation === "update";
  const deleting = view.operation === "delete";
  const title = deleting ? "删除云草稿" : updating ? "更新云草稿" : "创建云草稿";
  const pending = view.state === "awaiting_approval" || view.state === "approved";
  let state = cloudDraftCreateStates[view.state];
  if (updating && view.state === "succeeded") state = "已核实更新";
  if (updating && view.state === "failed") state = "更新未完成";
  if (deleting && view.state === "succeeded") state = "已核实删除";
  if (deleting && view.state === "failed") state = "删除未完成";
  if (pending && action === undefined) {
    if (view.other_create_recorded) state = "已有更新的云草稿记录";
    else state = view.draft_changed ? "原草稿已更新" : "计划已过期";
  }
  const content = (snapshot: Pick<MobileCloudDraftCreateView, "payload" | "attachments">, heading?: string) => {
    const { payload, attachments } = snapshot;
    const fields = [
      ["收件人", payload.to.join("、")],
      ["抄送", payload.cc.join("、")],
      ["密送", payload.bcc.join("、")],
      ["附件", attachments.map(({ file_name, byte_length }) => `${file_name}（${byte_length} 字节）`).join("、")],
    ].filter(([, value]) => value !== "");
    return [
      '<section class="mobile-card">',
      heading === undefined ? "" : `<h2>${heading}</h2>`,
      `<p><strong>${escapeHtml(payload.subject)}</strong></p>`,
      ...fields.map(([label, value]) => `<p>${label}：${escapeHtml(value!)}</p>`),
      `<pre>${escapeHtml(payload.body)}</pre></section>`,
    ];
  };
  const actionLabel = action === undefined ? "" :
    deleting && action === "approve" ? "批准删除" :
    deleting && action === "dispatch" ? "删除云草稿" :
    deleting && action === "reconcile" ? "查询删除结果" :
    updating && action === "dispatch" ? "更新云草稿" :
    updating && action === "reconcile" ? "查询更新结果" : cloudDraftCreateActions[action];
  const body = [
    '<main class="mobile-main">',
    '<a href="/mobile/agent/page">返回对话</a>',
    `<h1>${title}</h1>`,
    `<p>合成演练 · 目标邮箱 ${escapeHtml(view.mailbox)}</p>`,
    deleting ? "<p>删除只影响云端副本，本地草稿会保留。</p>" : "",
    ...(view.previous === undefined ? [] : content(view.previous, "上次确认的云端版本")),
    ...content(view, deleting ? "删除目标的上次确认版本" : updating ? "本次更新版本" : undefined),
    `<p>${state}</p>`,
    view.remote_conflict
      ? `<p>云端副本已变化或无法找到，本次${deleting ? "删除" : "更新"}未生效。</p>`
      : "",
    view.verification === "mismatch" ? "<p>草稿内容与本次计划不一致。</p>" : "",
    observation === undefined ? "" :
      `<p>${cloudDraftObservationLabels[observation.state]} · ${deadline(observation.checked_at)}</p>`,
    action === undefined ? "" : `<button type="button" id="pi-cloud-draft-action" data-cmd="${action}">${actionLabel}</button>`,
    view.can_prepare_delete ? '<button type="button" id="pi-cloud-draft-prepare-delete">准备删除云草稿</button>' : "",
    "</main>",
  ].join("\n");
  return appLayout(`Pi ${title}`, "ledger", [
    ["pi-csrf", csrf],
    ["pi-cloud-draft-revision", String(view.revision)],
    ["pi-cloud-draft-approval", view.approval_id ?? ""],
  ], body);
}
