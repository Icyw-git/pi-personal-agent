/**
 * 本机工作台页面渲染。
 *
 * 纯函数：输入快照或锁定状态，输出带安全响应头的 HTML。
 * 所有响应 no-store；页面不含脚本或外部资源，表单只提交同源固定动作，
 * 文本一律转义。锁定页只有解锁说明，不得包含任何私密字段或计数。
 */

import type {
  PrivateWorkbenchSnapshot,
  WorkbenchActionDetail,
  WorkbenchPageResponse,
} from "../contracts/workbench.js";
import type { LedgerLinkResult } from "../contracts/maintenance.js";
import type {
  LocalReviewEntry,
  LocalReviewSource,
  LocalReviewView,
} from "../contracts/review.js";
import type { InboundFailureProjection } from "../contracts/observation.js";
import type { PrivateSkillBoundaryView } from "../contracts/privateSkill.js";
import type {
  PublicProviderQuotaStatus,
  PublicProviderReadinessView,
} from "../contracts/providerProfile.js";
import type {
  ImprovementCandidateDetail,
  ImprovementRetentionView,
} from "../contracts/improvement.js";
import type { EmailVariantListView } from "../contracts/emailVariant.js";
import type { CloudDraftListView } from "../contracts/cloudDraft.js";
import type { DeclarativeMappingListView } from "../contracts/declarativeMapping.js";
import type { CourseReadCandidateListView } from "../contracts/courseReadAdapterCandidate.js";
import type {
  WorkspacePatchBatchView,
  WorkspacePatchListView,
} from "../contracts/workspacePatch.js";
import type {
  ExtensionActivationListView,
  ExtensionPinnedTaskListView,
  ExtensionRecoveryView,
  ExtensionRetentionView,
} from "../contracts/extensionActivation.js";
import type { ExtensionAcceptanceListView } from "../contracts/extensionAcceptance.js";
import type {
  ExtensionChangeDetail,
  ExtensionChangeListView,
} from "../contracts/extensionChange.js";
import type {
  CatalogResourceSummary,
  ResourceActivationView,
  ResourceDiagnosticCode,
  ResourceDiagnostics,
  ResourceRuntimeSummary,
  ResourceVersionChange,
  ResourceVersionDiff,
} from "../contracts/resources.js";

const PUBLIC_PROVIDER_QUOTA_LABELS: Record<PublicProviderQuotaStatus, string> = {
  ample: "充足",
  limited: "有限",
  exhausted: "已用尽",
  unavailable: "暂不可用",
};

export const WORKBENCH_SAFE_HEADERS: Readonly<Record<string, string>> = Object.freeze({
  "Content-Type": "text/html; charset=utf-8",
  "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0",
  Pragma: "no-cache",
  Expires: "0",
  "Referrer-Policy": "no-referrer",
  "Content-Security-Policy":
    "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  "X-Content-Type-Options": "nosniff",
});

const PAGE_STYLE = `
body{font-family:system-ui,-apple-system,"Segoe UI",sans-serif;margin:0;padding:24px;background:#111;color:#eee}
h1{font-size:20px;margin:0 0 4px}h2{font-size:15px;margin:20px 0 6px;border-bottom:1px solid #333;padding-bottom:4px}
p{margin:6px 0}ul{margin:6px 0;padding-left:20px}li{margin:3px 0}
.meta{color:#9a9a9a;font-size:12px}pre{white-space:pre-wrap;word-break:break-word;background:#1b1b1b;padding:8px}
`;

export type LockedReason = "locked" | "expired";

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/gu, (character) => {
    switch (character) {
      case "&":
        return "&amp;";
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      case '"':
        return "&quot;";
      default:
        return "&#39;";
    }
  });
}

export function layout(title: string, body: string): string {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="referrer" content="no-referrer">
<title>${escapeHtml(title)}</title>
<style>${PAGE_STYLE}</style>
</head>
<body>
<main>
${body}
</main>
</body>
</html>`;
}

function section(title: string, items: readonly string[]): string {
  const children =
    items.length === 0
      ? "<li>无</li>"
      : items.map((item) => `<li>${item}</li>`).join("\n");
  return `<h2>${escapeHtml(title)}</h2>\n<ul>\n${children}\n</ul>`;
}

function lockedBody(reason: LockedReason): string {
  const message =
    reason === "expired"
      ? "私密会话已过期，请重新解锁后查看。"
      : "工作台已锁定，解锁后才能查看私密内容。";
  return `<h1>Pi 私密工作台</h1>\n<p>${escapeHtml(message)}</p>`;
}

export function renderLockedPage(reason: LockedReason): WorkbenchPageResponse {
  return {
    status: 401,
    headers: WORKBENCH_SAFE_HEADERS,
    body: layout("Pi 私密工作台", lockedBody(reason)),
  };
}

function renderInbox(snapshot: PrivateWorkbenchSnapshot): string {
  return section(
    "Inbox",
    snapshot.inbox.map((item) => {
      const error =
        item.parse_error_code === undefined
          ? ""
          : ` · 解析失败 ${escapeHtml(item.parse_error_code)}`;
      return `[${escapeHtml(item.state)}] ${escapeHtml(item.preview)}${error}`;
    }),
  );
}

function renderCommitments(snapshot: PrivateWorkbenchSnapshot): string {
  return section(
    "Commitments",
    snapshot.commitments.map((item) => {
      const due =
        item.due_at === undefined
          ? ""
          : ` · 截止 ${escapeHtml(item.due_at)}${item.overdue ? "（已逾期）" : ""}`;
      const next =
        item.next_action === undefined ? "" : ` · 下一步 ${escapeHtml(item.next_action)}`;
      return `[${escapeHtml(item.state)}] ${escapeHtml(item.title)}${due}${next}`;
    }),
  );
}

function factForm(
  item: PrivateWorkbenchSnapshot["context"][number],
  csrfToken: string,
  action: "correct" | "stop_use" | "forget",
  label: string,
): string {
  const fields = [
    '<input type="hidden" name="csrf_token" value="' + escapeHtml(csrfToken) + '">',
    '<input type="hidden" name="action" value="' + action + '">',
    '<input type="hidden" name="fact_id" value="' + escapeHtml(item.fact_id) + '">',
    '<input type="hidden" name="expected_revision" value="' + item.revision + '">',
    '<input type="hidden" name="expected_generation" value="' + item.generation + '">',
  ];
  if (action === "correct") {
    fields.push('<input type="text" name="value" required aria-label="新的值">');
  }
  return '<form method="post" action="/workbench/facts">' + fields.join("") + '<button type="submit">' + label + "</button></form>";
}

/**
 * 事实来源与允许用途；只有候选/已确认状态显示动作表单。
 *
 * 表单不含来源内容或原始账户标识，CSRF 令牌只在本页出现；
 * 停止使用与遗忘是不同动作，页面不把两者合并。
 */
function renderContext(
  snapshot: PrivateWorkbenchSnapshot,
  csrfToken: string,
): string {
  return section(
    "Context",
    snapshot.context.map((item) => {
      const sources =
        item.sources.length === 0
          ? "无来源"
          : item.sources
              .map(
                (source) =>
                  `${escapeHtml(source.source_kind)}/${escapeHtml(source.source_trust)} · ${escapeHtml(source.source_id)} · ${escapeHtml(source.observed_at)}`,
              )
              .join("、");
      const purposes =
        item.allowed_purposes.length === 0
          ? "无"
          : item.allowed_purposes.map(escapeHtml).join("、");
      const actions =
        item.state === "candidate" || item.state === "confirmed"
          ? [
              factForm(item, csrfToken, "correct", "纠正"),
              factForm(item, csrfToken, "stop_use", "停止使用"),
              factForm(item, csrfToken, "forget", "遗忘"),
            ].join(" ")
          : "（已结束）";
      return `[${escapeHtml(item.kind)}/${escapeHtml(item.state)}] ${escapeHtml(item.value)} · 范围 ${escapeHtml(item.scope_id)} · 来源 ${sources} · 允许用途 ${purposes} ${actions}`;
    }),
  );
}

function renderActions(snapshot: PrivateWorkbenchSnapshot): string {
  return section(
    "Actions",
    snapshot.actions.map((item) => {
      const attention = item.needs_attention ? " · 需要关注" : "";
      return `${escapeHtml(item.safe_ref)} · ${escapeHtml(item.action_type)} · 执行 ${escapeHtml(item.execution_state)} · 核验 ${escapeHtml(item.verification)} · 通知 ${escapeHtml(item.notification)}${attention}`;
    }),
  );
}

function renderActivity(snapshot: PrivateWorkbenchSnapshot): string {
  return section(
    "Activity",
    snapshot.activity.map(
      (item) => `${escapeHtml(item.occurred_at)} · ${escapeHtml(item.event_code)}`,
    ),
  );
}

function suggestionForm(
  item: PrivateWorkbenchSnapshot["suggestions"][number],
  csrfToken: string,
  action: "accept" | "snooze" | "dismiss",
  label: string,
  now: string,
): string {
  const fields = [
    '<input type="hidden" name="csrf_token" value="' + escapeHtml(csrfToken) + '">',
    '<input type="hidden" name="action" value="' + action + '">',
    '<input type="hidden" name="suggestion_id" value="' + escapeHtml(item.suggestion_id) + '">',
    '<input type="hidden" name="expected_revision" value="' + item.revision + '">',
  ];
  if (action === "snooze") {
    const until = new Date(Date.parse(now) + 60 * 60 * 1000).toISOString();
    fields.push(
      '<input type="hidden" name="until" value="' + escapeHtml(until) + '">',
    );
  }
  return '<form method="post" action="/workbench/suggestions">' + fields.join("") + '<button type="submit">' + label + "</button></form>";
}

/**
 * 建议分区：只渲染类型/状态/时间与固定动作表单。
 *
 * 表单不含标题、正文或账户；CSRF 令牌只在此页 HTML 出现（每会话一个），
 * 页面被锁定时不会渲染。宿主必须只接受同源 POST 并由服务端复核令牌。
 */
function renderSuggestions(
  snapshot: PrivateWorkbenchSnapshot,
  csrfToken: string,
): string {
  return section(
    "Suggestions",
    snapshot.suggestions.map((item) => {
      const snooze =
        item.snooze_until === undefined
          ? ""
          : ` · 稍后至 ${escapeHtml(item.snooze_until)}`;
      const actions =
        item.status === "proposed" || item.status === "snoozed"
          ? [
              suggestionForm(item, csrfToken, "accept", "接受", snapshot.generated_at),
              suggestionForm(item, csrfToken, "snooze", "稍后 1 小时", snapshot.generated_at),
              suggestionForm(item, csrfToken, "dismiss", "忽略", snapshot.generated_at),
            ].join(" ")
          : "（已处理）";
      return `[${escapeHtml(item.status)}] ${escapeHtml(item.kind)} · 对象 ${escapeHtml(item.subject_kind)}/${escapeHtml(item.subject_id)} · revision ${item.subject_revision}${snooze} · 提出 ${escapeHtml(item.proposed_at)} ${actions}`;
    }),
  );
}

function renderMaintenance(snapshot: PrivateWorkbenchSnapshot): string {
  const view = snapshot.maintenance;
  return section("Maintenance", [
    view.entries.length === 0
      ? "无需要人工接管的计划"
      : `需人工接管 ${view.entries.length} 项 · 重发入口 ${view.resend_supported ? "有" : "无"}`,
    ...view.entries.map((entry) =>
      `${escapeHtml(entry.safe_ref)} · 执行 ${escapeHtml(entry.execution_state)} · 核验 ${escapeHtml(entry.verification)} · 通知 ${escapeHtml(entry.notification)} · 允许 ${entry.allowed_actions.map(escapeHtml).join("、")}`,
    ),
  ]);
}

function renderLedgerMaintenance(snapshot: PrivateWorkbenchSnapshot): string {
  const view = snapshot.ledger_maintenance;
  return section("Ledger Maintenance", [
    view.entries.length === 0
      ? "无跨台账待接管项"
      : `跨台账需关注 ${view.total} 项 · 重发入口 ${view.resend_supported ? "有" : "无"} · 自动重试 ${view.automatic_retry_supported ? "有" : "无"}`,
    ...view.entries.map((entry) => {
      const ref =
        entry.safe_ref === undefined ? "无安全引用" : escapeHtml(entry.safe_ref);
      const dispatch =
        entry.dispatch_state === undefined
          ? ""
          : ` · 派发 ${escapeHtml(entry.dispatch_state)}`;
      const reasons = entry.reasons.map(escapeHtml).join("、");
      return `${escapeHtml(entry.ledger)} · ${ref} · ${escapeHtml(entry.action_type)} · 计划 ${escapeHtml(entry.plan_state)}${dispatch} · 核验 ${escapeHtml(entry.verification)} · 通知 ${escapeHtml(entry.notification)} · 原因 ${reasons} · 允许 ${entry.allowed_actions.map(escapeHtml).join("、")}`;
    }),
  ]);
}

function renderCounts(snapshot: PrivateWorkbenchSnapshot): string {
  const counts = snapshot.counts;
  return section("Counts", [
    `收集项 ${counts.inbox_items} · 事务 ${counts.commitments} · 上下文 ${counts.facts}`,
    `行动计划 ${counts.action_plans} · 需关注 ${counts.actions_needing_attention} · 结果未知 ${counts.unknown_actions}`,
    `待处理建议 ${counts.suggestions_open}`,
  ]);
}

export function renderSnapshotPage(
  snapshot: PrivateWorkbenchSnapshot,
  csrfToken: string,
): WorkbenchPageResponse {
  const body = [
    "<h1>Pi 私密工作台</h1>",
    `<p class="meta">生成于 ${escapeHtml(snapshot.generated_at)} · 会话到期 ${escapeHtml(snapshot.session_expires_at)}</p>`,
    renderCounts(snapshot),
    renderInbox(snapshot),
    renderCommitments(snapshot),
    renderContext(snapshot, csrfToken),
    renderActions(snapshot),
    renderMaintenance(snapshot),
    renderLedgerMaintenance(snapshot),
    renderSuggestions(snapshot, csrfToken),
    renderActivity(snapshot),
  ].join("\n");
  return {
    status: 200,
    headers: WORKBENCH_SAFE_HEADERS,
    body: layout("Pi 私密工作台", body),
  };
}

function addressList(addresses: readonly string[]): string {
  return addresses.length === 0 ? "无" : addresses.map(escapeHtml).join(", ");
}

export function renderActionPage(detail: WorkbenchActionDetail): WorkbenchPageResponse {
  const view = detail.view;
  const payload = view.payload;
  const attachments =
    view.plan.attachments.length === 0
      ? ["无"]
      : view.plan.attachments.map(
          (attachment) =>
            `${escapeHtml(attachment.file_name)} · ${escapeHtml(attachment.content_type)} · ${attachment.byte_length} 字节`,
        );
  const approval =
    view.approval === undefined
      ? "未批准"
      : `${escapeHtml(view.approval.state)} · 到期 ${escapeHtml(view.approval.expires_at)}`;
  const receipt =
    view.receipt === undefined
      ? "无回执"
      : `${escapeHtml(view.receipt.execution_state)} · 核验 ${escapeHtml(view.receipt.verification)}`;
  const body = [
    "<h1>行动详情</h1>",
    `<p class="meta">${escapeHtml(view.plan.safe_ref)} · revision ${view.plan.revision} · 执行 ${escapeHtml(view.plan.execution_state)}</p>`,
    section("收件人", [addressList(payload.to)]),
    section("抄送", [addressList(payload.cc)]),
    section("密送", [addressList(payload.bcc)]),
    section("主题", [escapeHtml(payload.subject)]),
    `<h2>正文</h2>\n<pre>${escapeHtml(payload.body)}</pre>`,
    section("附件", attachments),
    section("批准", [approval]),
    section("回执", [receipt]),
    section("通知", [escapeHtml(view.notification)]),
  ].join("\n");
  return {
    status: 200,
    headers: WORKBENCH_SAFE_HEADERS,
    body: layout("Pi 行动详情", body),
  };
}

/**
 * 台账深链详情页。
 *
 * 只显示安全状态：不渲染邮件正文/收件人、social 目标或课程文件，
 * 也不渲染台账内部主键；页面不含脚本或表单，不授予任何动作入口。
 */
export function renderLedgerLinkPage(result: LedgerLinkResult): WorkbenchPageResponse {
  const detail = result.detail;
  const dispatch =
    detail.dispatch_state === undefined
      ? ""
      : ` · 派发 ${escapeHtml(detail.dispatch_state)}`;
  const body = [
    "<h1>台账详情</h1>",
    `<p class="meta">${escapeHtml(detail.ledger)} · ${escapeHtml(detail.link_ref)} · ${escapeHtml(detail.action_type)}</p>`,
    section("状态", [
      `计划 ${escapeHtml(detail.plan_state)}${dispatch}`,
      `核验 ${escapeHtml(detail.verification)} · 通知 ${escapeHtml(detail.notification)}`,
      `需要关注 ${detail.needs_attention ? "是" : "否"} · 更新 ${escapeHtml(detail.updated_at)}`,
    ]),
  ].join("\n");
  return {
    status: 200,
    headers: WORKBENCH_SAFE_HEADERS,
    body: layout("Pi 台账详情", body),
  };
}

/**
 * NEXT-07 切片 2：入站失败台账页。
 *
 * 只显示事件身份、稳定错误码、尝试次数与时间；不显示正文、收件人、
 * 对象内容或远端响应。手动恢复只清除死信标记并由下一次轮询重新处理，
 * 页面不提供自动重试、批量恢复或立即重放入口。
 */
export function renderInboundFailuresPage(
  projection: InboundFailureProjection,
): WorkbenchPageResponse {
  const summary = projection.configured
    ? [
        `记录 ${projection.total} · 死信 ${projection.dead_letter} · 重试中 ${projection.retrying}`,
        `本次列表上限 ${projection.limit}`,
      ]
    : ["未装配入站轮询/失败台账"];
  const items = projection.failures.map((failure) => {
    const dead =
      failure.dead_lettered_at === undefined
        ? ""
        : ` · 死信于 ${escapeHtml(failure.dead_lettered_at)}`;
    return `${escapeHtml(failure.state)} · ${escapeHtml(failure.connector_id)}/${escapeHtml(failure.scope_kind)}:${escapeHtml(failure.scope_id)} · 事件 ${escapeHtml(failure.event_id)} · ${escapeHtml(failure.event_type)} · ${escapeHtml(failure.code)} · 尝试 ${failure.attempts} · 最近失败 ${escapeHtml(failure.last_failed_at)}${dead}`;
  });
  const body = [
    "<h1>入站失败台账</h1>",
    '<p class="meta">只读投影；手动恢复只清除死信标记，下一次轮询重新处理，不立即重放、不重发、不调用连接器</p>',
    section("Summary", summary),
    section("Failures", items),
  ].join("\n");
  return {
    status: 200,
    headers: WORKBENCH_SAFE_HEADERS,
    body: layout("Pi 入站失败台账", body),
  };
}

/**
 * NEXT-06 切片 3：手机回顾页复用同一来源标签与条目描述，避免两处展示
 * 语义漂移；`describeReviewEntry` 返回已转义的 HTML 片段。
 */
export const REVIEW_SOURCE_LABELS: Readonly<Record<LocalReviewSource, string>> = {
  commitments: "Commitments",
  inbox: "Inbox",
  actions: "Actions",
  accounts: "Accounts",
  facts: "Facts",
};

/**
 * NEXT-06：本机回顾页。
 *
 * 只显示显式选择的来源与时间窗、状态计数与有界条目；事实不显示值，
 * 账户不显示主体引用。页面无脚本、无表单，不提供模型、通知或外部写入口。
 */
export function describeReviewEntry(entry: LocalReviewEntry): string {
  switch (entry.kind) {
    case "commitments": {
      const due =
        entry.due_at === undefined
          ? ""
          : ` · 截止 ${escapeHtml(entry.due_at)}${entry.overdue ? "（已逾期）" : ""}`;
      return `[${escapeHtml(entry.state)}] ${escapeHtml(entry.label)}${due} · 原因 ${escapeHtml(entry.reason)} · 更新 ${escapeHtml(entry.updated_at)}`;
    }
    case "inbox":
      return `[${escapeHtml(entry.state)}] ${escapeHtml(entry.preview)} · 来源 ${escapeHtml(entry.source_kind)}/${escapeHtml(entry.source_trust)} · 收到 ${escapeHtml(entry.received_at)}`;
    case "actions":
      return `${escapeHtml(entry.safe_ref ?? "无安全引用")} · ${escapeHtml(entry.action_type)} · 执行 ${escapeHtml(entry.execution_state)} · 核验 ${escapeHtml(entry.verification)}${entry.needs_attention ? " · 需要关注" : ""} · 更新 ${escapeHtml(entry.updated_at)}`;
    case "accounts":
      return `${escapeHtml(entry.account_id)} · ${escapeHtml(entry.state)} · 健康 ${escapeHtml(entry.health)} · 更新 ${escapeHtml(entry.updated_at)}`;
    case "facts":
      return `${escapeHtml(entry.fact_kind)}/${escapeHtml(entry.state)} · generation ${entry.generation} · 观察 ${escapeHtml(entry.observed_at)}`;
  }
}

export function renderReviewPage(view: LocalReviewView): WorkbenchPageResponse {
  const schedule = view.automation.schedule;
  const automation =
    view.automation.configured && schedule !== null
      ? [
          `状态 ${escapeHtml(view.automation.state)}`,
          `周期 ${schedule.cadence_ms} ms · 每日预算 ${schedule.daily_suggestion_budget}`,
          schedule.quiet_hours === null
            ? "未设置静默时段"
            : `静默 ${schedule.quiet_hours.start_minute}–${schedule.quiet_hours.end_minute} ${escapeHtml(schedule.quiet_hours.time_zone)} · 当前${schedule.quiet_now ? "在静默时段" : "不在静默时段"}`,
          `通知模式 ${escapeHtml(schedule.notification_mode)}（off 时宿主触发只跳过；其余排队低敏摘要）`,
          schedule.review === null
            ? "缺少回顾配置：宿主触发会跳过，不读取私密内容"
            : `回顾 ${escapeHtml(schedule.review.period)} · 来源 ${escapeHtml(schedule.review.sources.join(","))} · 用途 ${escapeHtml(schedule.review.purpose)} · 每条上限 ${schedule.review.limit_per_source}`,
          schedule.last_delivery === null
            ? "尚未排队回顾摘要"
            : `最近投递 ${escapeHtml(schedule.last_delivery.state)} · 尝试 ${schedule.last_delivery.attempts} · 更新 ${escapeHtml(schedule.last_delivery.updated_at)}${schedule.last_delivery.next_retry_at === undefined ? "" : ` · 计划投递 ${escapeHtml(schedule.last_delivery.next_retry_at)}`}`,
          "摘要深链 pi-workbench://review（不含标题、预览或事实值）",
        ]
      : ["未登记 local_review 策略；本页只按需生成，不调度、不通知"];

  const sections = view.sources.map((summary) => {
    const counts =
      summary.counts
        .filter((count) => count.count > 0)
        .map((count) => `${escapeHtml(count.key)} ${count.count}`)
        .join("、") || "无";
    const lines = [`共 ${summary.total} 条 · ${counts}`];
    if (summary.truncated) {
      lines.push(`条目已截断，仅显示前 ${summary.entries.length} 条`);
    }
    if (summary.source === "facts" && summary.excluded_by_purpose > 0) {
      lines.push(
        `因用途不允许或已停止使用排除 ${summary.excluded_by_purpose} 条`,
      );
    }
    lines.push(...summary.entries.map(describeReviewEntry));
    return section(REVIEW_SOURCE_LABELS[summary.source], lines);
  });

  const body = [
    "<h1>本机回顾</h1>",
    `<p class="meta">${escapeHtml(view.period)} · ${escapeHtml(view.window.start_at)} → ${escapeHtml(view.window.end_at)} · 用途 ${escapeHtml(view.purpose)}</p>`,
    section("范围", [
      "确定性展示（model=none）",
      "外部效果：无 · 模型调用 0 · 连接器调用 0",
    ]),
    section("Automation", automation),
    ...sections,
  ].join("\n");
  return {
    status: 200,
    headers: WORKBENCH_SAFE_HEADERS,
    body: layout("Pi 本机回顾", body),
  };
}

/**
 * 离线资源目录页（E1-f-1 / E1-f-2）。
 *
 * 只读展示宿主显式登记的候选清单与端口装配状态：不启动 MCP、不读取
 * Skill 文件、不执行工具或脚本，也不提供批准启用入口。摘要不含命令
 * 参数、来源、文件路径、依赖或工具结果。
 */
export function renderResourcesPage(
  resources: readonly CatalogResourceSummary[],
  runtime: readonly ResourceRuntimeSummary[] = [],
): WorkbenchPageResponse {
  const runtimeStates = new Map(
    runtime.map((entry) => [
      `${entry.kind}:${entry.resource_id}@${entry.version}`,
      entry.runtime_state,
    ]),
  );
  const items =
    resources.length === 0
      ? ["无已登记资源"]
      : resources.map((resource) => {
          const label = `${escapeHtml(resource.kind)} · ${escapeHtml(resource.resource_id)} · v${escapeHtml(resource.version)} · ${escapeHtml(resource.lane)} · ${escapeHtml(resource.review_state)}`;
          const state =
            runtimeStates.get(
              `${resource.kind}:${resource.resource_id}@${resource.version}`,
            ) === "configured"
              ? "已装配"
              : "未装配";
          if (resource.kind === "mcp_server") {
            const transport =
              resource.transport === undefined
                ? ""
                : ` · 传输 ${escapeHtml(resource.transport)}`;
            const protocol =
              resource.protocol_version === undefined
                ? ""
                : ` · 协议 ${escapeHtml(resource.protocol_version)}`;
            return `${label}${transport}${protocol} · 工具 ${resource.tool_count ?? 0} · 运行时 ${state}`;
          }
          return `${label} · 文件 ${resource.file_count ?? 0} · ${resource.total_bytes ?? 0} 字节 · 运行时 ${state}`;
        });
  const body = [
    "<h1>资源目录</h1>",
    '<p class="meta">只读离线目录；不启动 MCP、不读取 Skill 文件、不执行工具</p>',
    section("Resources", items),
  ].join("\n");
  return {
    status: 200,
    headers: WORKBENCH_SAFE_HEADERS,
    body: layout("Pi 资源目录", body),
  };
}

/**
 * NEXT-10：private Skill 边界只读页。
 *
 * 只显示快照计数、用途固定与固定出口；不显示路径、用途正文、文件内容或
 * 依赖，也不提供加载入口。`loader` 始终是空实现。
 */
export function renderPrivateSkillBoundaryPage(
  view: PrivateSkillBoundaryView,
): WorkbenchPageResponse {
  const summary = [
    `快照 ${view.snapshot_count}`,
    `目录绑定 ${view.catalog_bound ? "已启用" : "未注入"}`,
    `private ResourceLoader ${view.loader === "empty" ? "保持为空" : "未知"}`,
    `秘密导入 ${view.secret_import === "none" ? "无" : "未知"}`,
    `桌面发现 ${view.desktop_discovery === "none" ? "无" : "未知"}`,
  ];
  const items = view.configured
    ? view.snapshots.map(
        (snapshot) =>
          `${escapeHtml(snapshot.resource_id)} · v${escapeHtml(snapshot.version)} · 文件 ${snapshot.file_count} · ${snapshot.total_bytes} 字节 · 用途固定 · 出口 ${escapeHtml(snapshot.egress)}`,
      )
    : ["未装配 private Skill 边界"];
  const body = [
    "<h1>private Skill 边界</h1>",
    '<p class="meta">只读；不读取目录、不加载 Skill、不导入桌面工具或认证状态</p>',
    section("Summary", summary),
    section("Snapshots", items),
  ].join("\n");
  return {
    status: 200,
    headers: WORKBENCH_SAFE_HEADERS,
    body: layout("Pi private Skill 边界", body),
  };
}

/**
 * NEXT-12：public provider 声明就绪页。
 *
 * 只显示 profile 标识、provider/model、工具 profile、状态与 blocker；
 * 不显示 auth/models 路径、工作区或密钥，也不提供真实调用入口。
 */
export function renderPublicProviderReadinessPage(
  view: PublicProviderReadinessView,
): WorkbenchPageResponse {
  const summary = [
    `已声明 ${view.declared}`,
    `就绪 ${view.ready}`,
    `阻断 ${view.blocked}`,
    `额度 ${view.quota_source === "none" ? "未配置" : "只读快照"}`,
    `配置读取 ${view.config_read === "none" ? "无" : "未知"}`,
    `凭据访问 ${view.credential_access === "none" ? "无" : "未知"}`,
    `真实执行 ${view.real_execution === "not_run" ? "未运行" : "未知"}`,
  ];
  const items =
    view.profiles.length === 0
      ? ["无 public provider 声明"]
      : view.profiles.map((profile) => {
          const tools =
            profile.tools.length === 0 ? "无" : profile.tools.join("/");
          const blockers =
            profile.blockers.length === 0
              ? ""
              : ` · 阻断 ${profile.blockers.join(",")}`;
          const quota = profile.quota === undefined
            ? ""
            : ` · 额度 ${PUBLIC_PROVIDER_QUOTA_LABELS[profile.quota.status]}${profile.quota.updated_at === undefined ? "" : ` · 更新于 ${profile.quota.updated_at}`}`;
          return escapeHtml(
            `${profile.profile_id} · ${profile.provider} · ${profile.model_id} · ${profile.tool_profile} · ${profile.status} · 工具 ${tools}${blockers}${quota}`,
          );
        });
  const body = [
    "<h1>public provider 就绪</h1>",
    '<p class="meta">只读；不读取配置或凭据、不探测工作区、不调用 provider</p>',
    section("Summary", summary),
    section("Profiles", items),
  ].join("\n");
  return {
    status: 200,
    headers: WORKBENCH_SAFE_HEADERS,
    body: layout("Pi public provider 就绪", body),
  };
}

/**
 * LATER-01：本地合成改进候选审查页。
 *
 * 展示完整 synthetic diff、文件清单、权限差异、依赖与证据结果；转义全部
 * 文本，不提供批准/激活/执行表单，也不含脚本或外部资源。
 */
export function renderImprovementCandidatePage(
  detail: ImprovementCandidateDetail,
): WorkbenchPageResponse {
  const summary = [
    `候选 ${escapeHtml(detail.candidate_id)} · revision ${detail.revision}`,
    ...(detail.supersedes_candidate_id === undefined
      ? []
      : [`重做自 ${escapeHtml(detail.supersedes_candidate_id)}`]),
    `摘要 ${escapeHtml(detail.candidate_digest)}`,
    `基线 ${escapeHtml(detail.base_digest)}`,
    "合成候选 · 不执行",
    `真实执行 ${detail.real_execution === "not_run" ? "未运行" : "未知"}`,
  ];
  const files = detail.files.map(
    (file) =>
      `${escapeHtml(file.path)} · ${file.byte_length} 字节 · ${escapeHtml(file.digest_sha256)}`,
  );
  const permissions = [
    `新增 ${detail.permission_delta.added.length === 0 ? "无" : escapeHtml(detail.permission_delta.added.join(","))}`,
    `移除 ${detail.permission_delta.removed.length === 0 ? "无" : escapeHtml(detail.permission_delta.removed.join(","))}`,
  ];
  const dependencies =
    detail.new_dependencies.length === 0
      ? ["无新依赖"]
      : detail.new_dependencies.map((dependency) => escapeHtml(dependency));
  const evaluation =
    detail.evaluation.status === "not_evaluated"
      ? ["状态 未评估（not_evaluated）"]
      : [
          detail.evaluation.status === "failed"
            ? `状态 failed · 失败 ${detail.evaluation.failed_checks} · 跳过 ${detail.evaluation.skipped_checks}（不能批准）`
            : "状态 ready_for_review",
          `清单 ${escapeHtml(detail.evaluation.checklist_id)}@${detail.evaluation.checklist_version}`,
          `工具链 ${escapeHtml(detail.evaluation.toolchain_digest)}`,
          `Fixture ${escapeHtml(detail.evaluation.fixture_digest)}`,
          `证据来源 ${escapeHtml(detail.evaluation.evidence_source)} · 执行 ${escapeHtml(detail.evaluation.execution)}`,
          ...detail.evaluation.checks.map(
            (check) => `${escapeHtml(check.check_id)} · ${escapeHtml(check.outcome)}`,
          ),
        ];
  const courseMapping =
    detail.course_mapping_check === undefined
      ? []
      : [
          `状态 ${detail.course_mapping_check.status}`,
          `映射 ${escapeHtml(detail.course_mapping_check.mapping_id)} · 摘要 ${escapeHtml(detail.course_mapping_check.mapping_digest)}`,
          `文件摘要 ${escapeHtml(detail.course_mapping_check.file_sha256)}`,
          ...detail.course_mapping_check.checks.map(
            (check) => `${escapeHtml(check.id)} · ${check.passed ? "passed" : "failed"}`,
          ),
        ];
  const decision =
    detail.decision.status === "none"
      ? ["无审查决定"]
      : detail.decision.status === "rejected"
        ? [
            "状态 rejected",
            `原因 ${escapeHtml(detail.decision.reason ?? "")}`,
            `决定人 ${escapeHtml(detail.decision.decided_by ?? "")}`,
            `时间 ${escapeHtml(detail.decision.decided_at ?? "")}`,
          ]
        : [
            "状态 approved（仅审查批准，不等于激活或部署）",
            `授权效果 ${escapeHtml(detail.decision.effect ?? "未声明（旧记录，不可用于激活）")}`,
            `批准摘要 ${escapeHtml(detail.decision.approval_digest ?? "")}`,
            `到期 ${escapeHtml(detail.decision.expires_at ?? "")}`,
            ...(detail.decision.consumed_at === undefined
              ? ["尚未用于激活"]
              : [
                  `已用于激活 ${escapeHtml(detail.decision.consumed_at)}（单次授权，需重新审查才能再次切换）`,
                ]),
            `决定人 ${escapeHtml(detail.decision.decided_by ?? "")}`,
            `时间 ${escapeHtml(detail.decision.decided_at ?? "")}`,
          ];
  const isolation =
    detail.isolation.status === "not_recorded"
      ? ["未记录隔离证据（载体名称不构成隔离证明）"]
      : [
          `状态 ${escapeHtml(detail.isolation.status)}`,
          `载体 ${escapeHtml(detail.isolation.isolation_kind ?? "")}`,
          `测量时间 ${escapeHtml(detail.isolation.measured_at ?? "")}`,
          `边界 ${escapeHtml((detail.isolation.areas ?? []).join(","))}`,
        ];
  const review = detail.review.ready
    ? ["可人工审查（不代表批准或激活）"]
    : [`不可审查 · 阻断 ${detail.review.blockers.join(",")}`];
  const stopped =
    detail.stopped_reason === undefined
      ? []
      : [`请求已停止 · ${escapeHtml(detail.stopped_reason)}`];
  const body = [
    "<h1>改进候选审查</h1>",
    '<p class="meta">只读合成审查；不批准、不激活、不执行，也不改生产或评估目标</p>',
    section("Summary", summary),
    section("Review", [...review, ...stopped]),
    section("Files", files),
    section("Permissions", permissions),
    section("Dependencies", dependencies),
    section("Evaluation", evaluation),
    ...(courseMapping.length === 0 ? [] : [section("Course mapping", courseMapping)]),
    section("Isolation", isolation),
    section("Decision", decision),
    "<h2>Diff</h2>",
    `<pre class="diff">${escapeHtml(detail.diff)}</pre>`,
  ].join("\n");
  return {
    status: 200,
    headers: WORKBENCH_SAFE_HEADERS,
    body: layout("Pi 改进候选审查", body),
  };
}

/**
 * E1-f-3：版本差异页。
 *
 * 只显示稳定变更码与安全值：命令、origin、用途正文、文件路径和依赖标识
 * 不出现；空差异也不表示批准启用。
 */
export function renderResourceComparisonPage(
  diff: ResourceVersionDiff,
): WorkbenchPageResponse {
  const summary = [
    `${escapeHtml(diff.kind)} · ${escapeHtml(diff.resource_id)}`,
    `版本 ${escapeHtml(diff.from_version)} → ${escapeHtml(diff.to_version)}`,
    `内容变化 ${diff.content_changed ? "是" : "否"}`,
    `需重新审查 ${diff.review_required ? "是" : "否"}`,
  ];
  const body = [
    "<h1>资源版本差异</h1>",
    '<p class="meta">只读差异；不显示命令、origin、来源、用途正文、文件路径或依赖标识</p>',
    section("Summary", summary),
    section("Changes", diff.changes.map(describeResourceChange)),
  ].join("\n");
  return {
    status: 200,
    headers: WORKBENCH_SAFE_HEADERS,
    body: layout("Pi 资源版本差异", body),
  };
}

const DIAGNOSTIC_LABELS: Readonly<Record<ResourceDiagnosticCode, string>> = {
  review_pending: "待审查",
  runtime_unavailable: "未注入只读端口",
  private_lane_load_disabled: "private 不加载",
  version_choice_required: "存在多个版本待选择",
};

/**
 * E1-f-4：资源就绪诊断页。
 *
 * 只显示计数与稳定问题码对应的中文标签；不调用端口、不读取内容，也不显示
 * 命令、来源、用途正文或文件路径。MCP 与 Skill 的启用/禁用统一指向
 * E1-f-6 / E1-f-5 的本机激活页。
 */
export function renderResourceDiagnosticsPage(
  diagnostics: ResourceDiagnostics,
): WorkbenchPageResponse {
  const { summary } = diagnostics;
  const summaryItems = [
    `资源总数 ${summary.total}`,
    `MCP ${summary.mcp_servers} · Skill ${summary.skills}`,
    `运行时 已装配 ${summary.runtime_configured} · 未装配 ${summary.runtime_unavailable}`,
    `待审查 ${summary.review_pending}`,
    "MCP 与 Skill 激活见激活页",
  ];
  const items = diagnostics.resources.map((resource) => {
    const runtime =
      resource.runtime_state === "configured" ? "已装配" : "未装配";
    const issues =
      resource.issues.length === 0
        ? "无"
        : resource.issues
            .map((code) => DIAGNOSTIC_LABELS[code])
            .join("、");
    return `${escapeHtml(resource.kind)} · ${escapeHtml(resource.resource_id)} · v${escapeHtml(resource.version)} · 运行时 ${runtime} · 版本数 ${resource.version_count} · 问题：${escapeHtml(issues)}`;
  });
  const body = [
    "<h1>资源诊断</h1>",
    '<p class="meta">只读诊断；不调用端口、不读取内容；MCP 与 Skill 启停见激活页</p>',
    section("Summary", summaryItems),
    section("Resources", items),
  ].join("\n");
  return {
    status: 200,
    headers: WORKBENCH_SAFE_HEADERS,
    body: layout("Pi 资源诊断", body),
  };
}

const ACTIVATION_LABELS: Readonly<Record<ResourceActivationView["state"], string>> = {
  active: "已启用",
  disabled: "已禁用",
  inactive: "未启用",
  unsupported: "不支持（private）",
};

/**
 * E1-f-5 / E1-f-6：MCP 与 Skill 激活台账页。
 *
 * 只显示版本、状态、generation 与批准时间；不显示内容摘要、来源、用途或
 * 文件路径。分节展示，停用只影响后续调用，不撤回已产生的效果。
 */
export function renderResourceActivationPage(
  views: readonly ResourceActivationView[],
): WorkbenchPageResponse {
  const groups = (["mcp_server", "skill"] as const).map((kind) => {
    const items = views
      .filter((view) => view.kind === kind)
      .map((view) => {
        const approved =
          view.approved_at === undefined
            ? ""
            : ` · 批准于 ${escapeHtml(view.approved_at)}`;
        return `${escapeHtml(view.resource_id)} · v${escapeHtml(view.version)} · ${ACTIVATION_LABELS[view.state]} · generation ${view.generation}${approved}`;
      });
    return section(
      kind === "mcp_server" ? "MCP servers" : "Skills",
      items.length === 0 ? ["无已登记资源"] : items,
    );
  });
  const body = [
    "<h1>资源激活</h1>",
    '<p class="meta">只读激活台账；不显示摘要、内容、来源、用途或文件路径</p>',
    ...groups,
  ].join("\n");
  return {
    status: 200,
    headers: WORKBENCH_SAFE_HEADERS,
    body: layout("Pi 资源激活", body),
  };
}

function describeResourceChange(change: ResourceVersionChange): string {  switch (change.code) {
    case "content_digest_changed":
      return `内容摘要 ${escapeHtml(change.from)} → ${escapeHtml(change.to)}`;
    case "lane_changed":
      return `lane ${escapeHtml(change.from)} → ${escapeHtml(change.to)}`;
    case "transport_changed":
      return `传输 ${escapeHtml(change.from)} → ${escapeHtml(change.to)}`;
    case "protocol_version_changed":
      return `协议 ${escapeHtml(change.from)} → ${escapeHtml(change.to)}`;
    case "command_changed":
      return "启动命令已变化（不显示路径与参数）";
    case "origin_changed":
      return "origin 已变化（不显示地址）";
    case "env_keys_changed":
      return `环境键新增 ${change.added}；移除 ${change.removed}`;
    case "tools_changed": {
      const added =
        change.added.length === 0
          ? "无"
          : change.added.map((value) => escapeHtml(value)).join("、");
      const removed =
        change.removed.length === 0
          ? "无"
          : change.removed.map((value) => escapeHtml(value)).join("、");
      return `工具新增 ${added}；移除 ${removed}`;
    }
    case "data_categories_changed": {
      const added =
        change.added.length === 0
          ? "无"
          : change.added.map((value) => escapeHtml(value)).join("、");
      const removed =
        change.removed.length === 0
          ? "无"
          : change.removed.map((value) => escapeHtml(value)).join("、");
      return `数据类别新增 ${added}；移除 ${removed}`;
    }
    case "timeout_changed":
      return `超时 ${change.from} → ${change.to} ms`;
    case "max_response_bytes_changed":
      return `响应上限 ${change.from} → ${change.to} 字节`;
    case "purpose_changed":
      return "用途说明已变化（不显示正文）";
    case "files_changed":
      return `文件新增 ${change.added}、移除 ${change.removed}、修改 ${change.modified}（不显示路径）`;
    case "dependencies_changed":
      return `依赖新增 ${change.added}、移除 ${change.removed}`;
    case "max_content_bytes_changed":
      return `内容上限 ${change.from} → ${change.to} 字节`;
  }
}

/**
 * LATER-03 切片 1：A 级扩展槽位只读页。
 *
 * 只显示槽位、等级、generation、当前工件标识与最近意图阶段；不显示批准
 * 摘要、不提供激活/结算表单，也不含脚本或外部资源。
 */
export function renderExtensionActivationPage(
  view: ExtensionActivationListView,
): WorkbenchPageResponse {
  const summary = [
    `槽位 ${view.slots.length}`,
    `已启用 ${view.active}`,
    `待结算 ${view.pending}`,
    `需人工 ${view.manual_review}`,
    `在途任务 ${view.pinned_tasks}`,
    `已停用 ${view.disabled}`,
    `真实执行 ${view.real_execution === "not_run" ? "未运行" : "未知"}`,
  ];
  const slots =
    view.slots.length === 0
      ? ["无扩展槽位"]
      : view.slots.map((slot) => {
          const artifact =
            slot.artifact_id === undefined
              ? "无"
              : escapeHtml(slot.artifact_id);
          const pending =
            slot.pending_intent_id === undefined
              ? ""
              : ` · 待结算意图 ${escapeHtml(slot.pending_intent_id)}`;
          const disabled =
            slot.disabled_reason === undefined
              ? ""
              : ` · 已停用 ${escapeHtml(slot.disabled_reason)}`;
          // §9.1：最近记录的激活/回退种类与结算理由必须可见。
          const audit = [
            slot.operation === undefined
              ? undefined
              : `操作 ${escapeHtml(slot.operation)}`,
            slot.settlement_reason === undefined
              ? undefined
              : `结算 ${escapeHtml(slot.settlement_reason)}`,
            slot.settled_at === undefined
              ? undefined
              : `结算于 ${escapeHtml(slot.settled_at)}`,
          ]
            .filter((part): part is string => part !== undefined)
            .map((part) => ` · ${part}`)
            .join("");
          return `${escapeHtml(slot.slot_id)} · ${escapeHtml(slot.level)} 级 · generation ${slot.generation} · ${escapeHtml(slot.state)} · 工件 ${artifact}${pending}${disabled}${audit}`;
        });
  const body = [
    "<h1>扩展槽位激活</h1>",
    '<p class="meta">只读；不安装工件、不启动实例、不执行扩展；快照才是版本选择</p>',
    section("Summary", summary),
    section("Slots", slots),
  ].join("\n");
  return {
    status: 200,
    headers: WORKBENCH_SAFE_HEADERS,
    body: layout("Pi 扩展槽位激活", body),
  };
}

/**
 * LATER-03 切片 4：崩溃恢复只读核对页。
 *
 * 只显示槽位、快照 generation、未结算意图与固定处置建议；不提供停止、
 * 重试、结算或切换入口，也不含脚本或外部资源。
 */
export function renderExtensionRecoveryPage(
  view: ExtensionRecoveryView,
): WorkbenchPageResponse {
  const summary = [
    `槽位 ${view.findings.length}`,
    `等待结算 ${view.waiting}`,
    `需人工 ${view.manual_review}`,
    `真实执行 ${view.real_execution === "not_run" ? "未运行" : "未知"}`,
  ];
  const findings =
    view.findings.length === 0
      ? ["无扩展槽位"]
      : view.findings.map((finding) => {
          const artifact =
            finding.artifact_id === undefined
              ? "无"
              : escapeHtml(finding.artifact_id);
          const intent =
            finding.intent_id === undefined
              ? ""
              : ` · 意图 ${escapeHtml(finding.intent_id)} ${finding.expected_generation ?? "?"}→${finding.target_generation ?? "?"}`;
          // §10.1：核对方向取决于未结算意图是激活还是精确回退。
          const pendingOperation =
            finding.pending_operation === undefined
              ? ""
              : ` · 未结算 ${escapeHtml(finding.pending_operation)}`;
          return `${escapeHtml(finding.slot_id)} · ${escapeHtml(finding.level)} 级 · generation ${finding.generation} · 工件 ${artifact} · 建议 ${escapeHtml(finding.action)} · ${escapeHtml(finding.reason)}${intent}${pendingOperation}`;
        });
  const body = [
    "<h1>扩展崩溃恢复核对</h1>",
    '<p class="meta">只读；不停止实例、不重试、不重放批准、不重写快照</p>',
    section("Summary", summary),
    section("Findings", findings),
  ].join("\n");
  return {
    status: 200,
    headers: WORKBENCH_SAFE_HEADERS,
    body: layout("Pi 扩展恢复核对", body),
  };
}


/**
 * LATER-03 切片 8：在途任务只读核对页。
 *
 * 只显示任务固定版本、是否仍为当前版本与固定处置建议；不读取任务内容、
 * 不调用连接器、不提供重发或核对写入口，也不含脚本。
 */
export function renderExtensionTaskPage(
  view: ExtensionPinnedTaskListView,
): WorkbenchPageResponse {
  const summary = [
    `任务 ${view.tasks.length}`,
    `在途 ${view.in_flight}`,
    `需人工 ${view.manual_review}`,
    `真实执行 ${view.real_execution === "not_run" ? "未运行" : "未知"}`,
  ];
  const tasks =
    view.tasks.length === 0
      ? ["无在途任务"]
      : view.tasks.map((task) => {
          const released =
            task.released_at === undefined ? "" : " · 已释放";
          return `${escapeHtml(task.slot_id)} · 任务 ${escapeHtml(task.task_id)} · generation ${task.generation} · 工件 ${escapeHtml(task.artifact_id)} · ${task.current ? "当前版本" : "旧版本"} · 建议 ${escapeHtml(task.disposition)} · ${escapeHtml(task.reason)}${released}`;
        });
  const body = [
    "<h1>在途任务核对</h1>",
    '<p class="meta">只读；不读取任务内容、不调用连接器、不重发</p>',
    section("Summary", summary),
    section("Tasks", tasks),
  ].join("\n");
  return {
    status: 200,
    headers: WORKBENCH_SAFE_HEADERS,
    body: layout("Pi 在途任务核对", body),
  };
}


/**
 * LATER-03 切片 9：扩展保留摘要只读页。
 *
 * 只显示意图/任务计数与保留结论；不提供清理或删除入口，也不含脚本。
 */
export function renderExtensionRetentionPage(
  view: ExtensionRetentionView,
): WorkbenchPageResponse {
  const summary = [
    `槽位 ${view.slots.length}`,
    `意图 ${view.intents}`,
    `未结算 ${view.unsettled_intents}`,
    `在途任务 ${view.tasks_in_flight}`,
    `策略 ${view.policy}`,
    `自动删除 ${view.auto_deleted}`,
  ];
  const slots =
    view.slots.length === 0
      ? ["无扩展槽位"]
      : view.slots.map((slot) => {
          const range =
            slot.oldest_record_at === undefined
              ? "无记录"
              : `${escapeHtml(slot.oldest_record_at)} → ${escapeHtml(slot.newest_record_at ?? "")}`;
          return `${escapeHtml(slot.slot_id)} · generation ${slot.generation} · 意图 ${slot.intents}（未结算 ${slot.unsettled_intents}） · 在途 ${slot.tasks_in_flight} · 已释放 ${slot.tasks_released} · ${slot.disabled ? "已停用" : "未停用"} · ${slot.must_keep ? "必须保留" : "可人工清理"} · ${range}`;
        });
  const body = [
    "<h1>扩展保留摘要</h1>",
    '<p class="meta">只读；不自动删除、不清理未决记录</p>',
    section("Summary", summary),
    section("Slots", slots),
  ].join("\n");
  return {
    status: 200,
    headers: WORKBENCH_SAFE_HEADERS,
    body: layout("Pi 扩展保留摘要", body),
  };
}


/**
 * LATER-04：B 级扩展验收只读页。
 *
 * 只显示槽位、边界验收状态、逐项权限与 blocker；不显示证据摘要或工件正文，
 * 无表单或脚本，不提供启用、激活或验收写入口。
 */
export function renderExtensionAcceptancePage(
  view: ExtensionAcceptanceListView,
): WorkbenchPageResponse {
  const summary = [
    `槽位 ${view.slots.length}`,
    `就绪 ${view.ready}`,
    `待验收 ${view.pending}`,
    `需宿主审查 ${view.requires_host_review}`,
    `真实执行 ${view.real_execution === "not_run" ? "未运行" : "未知"}`,
  ];
  const slots =
    view.slots.length === 0
      ? ["无扩展槽位"]
      : view.slots.map((slot) => {
          const areas =
            slot.accepted_areas.length === 0
              ? "无"
              : slot.accepted_areas.join(",");
          const pending =
            slot.pending_areas.length === 0
              ? ""
              : ` · 待验收 ${slot.pending_areas.join(",")}`;
          const permissions =
            slot.permissions.length === 0
              ? "无"
              : slot.permissions
                  .map(
                    (permission) =>
                      `${permission.capability}=${permission.accepted ? "通过" : "待定"}`,
                  )
                  .join(",");
          const blockers =
            slot.blockers.length === 0
              ? ""
              : ` · 阻断 ${slot.blockers.join(",")}`;
          return `${escapeHtml(slot.slot_id)} · ${escapeHtml(slot.level)} 级 · 工件 ${escapeHtml(slot.artifact_id)} · ${slot.ready ? "可进入本机启用审查" : "未就绪"} · 已验收边界 ${escapeHtml(areas)}${escapeHtml(pending)} · 权限 ${escapeHtml(permissions)} · 出口 ${escapeHtml(slot.private_egress)} · 批准面 ${escapeHtml(slot.approval_surface)}${escapeHtml(blockers)}`;
        });
  const body = [
    "<h1>扩展验收</h1>",
    '<p class="meta">只读；不构建、不运行、不启用、不激活；C 级保留本机独立审查</p>',
    section("Summary", summary),
    section("Slots", slots),
  ].join("\n");
  return {
    status: 200,
    headers: WORKBENCH_SAFE_HEADERS,
    body: layout("Pi 扩展验收", body),
  };
}


/**
 * LATER-04：C 级人工变更只读列表页。
 *
 * 只显示变更标识、类别、标题、条目数、能力与审查状态；不显示差异正文，
 * 无表单或脚本，不提供批准、部署或启用入口。
 */
export function renderExtensionChangeListPage(
  view: ExtensionChangeListView,
): WorkbenchPageResponse {
  const summary = [
    `变更 ${view.total}`,
    `待审查 ${view.pending}`,
    `转人工部署 ${view.approved_for_manual_deploy}`,
    `拒绝 ${view.rejected}`,
    `需补充 ${view.needs_more_info}`,
    `批准面 ${view.approval_surface}`,
  ];
  const changes =
    view.changes.length === 0
      ? ["无 C 级变更"]
      : view.changes.map((change) => {
          const capabilities =
            change.capabilities.length === 0
              ? "无"
              : escapeHtml(change.capabilities.join(","));
          const restart = change.requires_host_restart ? "是" : "否";
          const migration = change.requires_migration ? "是" : "否";
          return `${escapeHtml(change.change_id)} · ${escapeHtml(change.kind)} · ${escapeHtml(change.title)} · 条目 ${change.item_count} · 能力 ${capabilities} · 重启 ${restart} · 迁移 ${migration} · 状态 ${escapeHtml(change.decision_status)} · 部署 ${escapeHtml(change.deploy)}`;
        });
  const body = [
    "<h1>C 级人工变更</h1>",
    '<p class="meta">只读；不构建、不部署、不启用；实际启用转本机单独处理</p>',
    section("Summary", summary),
    section("Changes", changes),
  ].join("\n");
  return {
    status: 200,
    headers: WORKBENCH_SAFE_HEADERS,
    body: layout("Pi C 级人工变更", body),
  };
}

/**
 * LATER-04：C 级变更本机审查包页。
 *
 * 展示逐条变更路径/操作与差异、构建、回退摘要，以及审查意见；不显示差异
 * 正文，无表单或脚本，不提供部署或启用入口。
 */
export function renderExtensionChangePage(
  detail: ExtensionChangeDetail,
): WorkbenchPageResponse {
  const restart = detail.requires_host_restart ? "需要" : "不需要";
  const migration = detail.requires_migration ? "需要" : "不需要";
  const summary = [
    `变更 ${escapeHtml(detail.change_id)} · ${escapeHtml(detail.kind)}`,
    `标题 ${escapeHtml(detail.title)}`,
    `摘要 ${escapeHtml(detail.change_digest)}`,
    `差异 ${escapeHtml(detail.diff_digest)}`,
    `构建输入 ${escapeHtml(detail.build_input_digest)}`,
    `回退 ${escapeHtml(detail.rollback_digest)}`,
    `重启 ${restart} · 迁移 ${migration}`,
    `部署 ${escapeHtml(detail.deploy)} · 授权 ${escapeHtml(detail.grants)}`,
  ];
  const items = detail.items.map(
    (item) => `${escapeHtml(item.path)} · ${escapeHtml(item.operation)}`,
  );
  const capabilities =
    detail.capabilities.length === 0
      ? ["无能力声明"]
      : detail.capabilities.map((capability) => escapeHtml(capability));
  const review =
    detail.review.status === "none"
      ? ["无审查意见"]
      : [
          `状态 ${escapeHtml(detail.review.status)}`,
          ...(detail.review.reason === undefined
            ? []
            : [`原因 ${escapeHtml(detail.review.reason)}`]),
          ...(detail.review.decided_by === undefined
            ? []
            : [`决定人 ${escapeHtml(detail.review.decided_by)}`]),
          ...(detail.review.decided_at === undefined
            ? []
            : [`时间 ${escapeHtml(detail.review.decided_at)}`]),
          `部署 ${escapeHtml(detail.review.deploy)} · 授权 ${escapeHtml(detail.review.grants)}`,
        ];
  const body = [
    "<h1>C 级变更审查包</h1>",
    '<p class="meta">只读；不含差异正文；实际启用转本机单独处理</p>',
    section("Summary", summary),
    section("Items", items),
    section("Capabilities", capabilities),
    section("Review", review),
  ].join("\n");
  return {
    status: 200,
    headers: WORKBENCH_SAFE_HEADERS,
    body: layout("Pi C 级变更审查包", body),
  };
}


/**
 * LATER-01：改进候选保留摘要只读页。
 *
 * 只显示候选状态、保留结论与固定策略；不提供清理或删除入口，也不含脚本。
 */
export function renderImprovementRetentionPage(
  view: ImprovementRetentionView,
): WorkbenchPageResponse {
  const summary = [
    `候选 ${view.total}`,
    `待审查 ${view.awaiting_review}`,
    `已批准 ${view.approved}`,
    `已拒绝 ${view.rejected}`,
    `评估失败 ${view.failed}`,
    `未评估 ${view.not_evaluated}`,
    `策略 ${view.policy}`,
    `自动删除 ${view.auto_deleted}`,
  ];
  const candidates =
    view.candidates.length === 0
      ? ["无候选"]
      : view.candidates.map(
          (candidate) =>
            `${escapeHtml(candidate.candidate_id)} · revision ${candidate.revision} · ${escapeHtml(candidate.state)} · ${candidate.must_keep ? "必须保留" : "可人工清理"}`,
        );
  const body = [
    "<h1>改进候选保留摘要</h1>",
    '<p class="meta">只读；不自动删除、不清理候选或证据</p>',
    section("Summary", summary),
    section("Candidates", candidates),
  ].join("\n");
  return {
    status: 200,
    headers: WORKBENCH_SAFE_HEADERS,
    body: layout("Pi 改进候选保留摘要", body),
  };
}


/**
 * LATER-05：邮件变体登记只读页。
 *
 * 只显示变体种类、收件人/附件计数、披露范围与能力开关；不显示正文、
 * 真实地址或附件名，无表单或脚本，不提供创建、批准或派发入口。
 */
export function renderEmailVariantPage(
  view: EmailVariantListView,
): WorkbenchPageResponse {
  const summary = [
    `变体 ${view.total}`,
    `reply ${view.capabilities.reply ? "开放" : "关闭"}`,
    `reply_all ${view.capabilities.reply_all ? "开放" : "关闭"}`,
    `forward ${view.capabilities.forward ? "开放" : "关闭"}`,
    `派发 ${view.dispatch_supported ? "支持" : "不支持"}`,
    `真实执行 ${view.real_execution === "not_run" ? "未运行" : "未知"}`,
  ];
  const variants =
    view.variants.length === 0
      ? ["无变体登记"]
      : view.variants.map(
          (variant) =>
            `${escapeHtml(variant.variant_id)} · ${escapeHtml(variant.kind)} · 收件人 ${variant.recipient_count} · 附件 ${variant.attachment_count} · 披露 ${escapeHtml(variant.visibility)} · 正文 ${escapeHtml(variant.body_source)} · ${variant.enabled ? "已开放" : "未开放"} · 授权 ${escapeHtml(variant.grants)}`,
        );
  const body = [
    "<h1>邮件变体登记</h1>",
    '<p class="meta">只读；不读取正文、不连接账户、不创建计划、不批准、不派发</p>',
    section("Summary", summary),
    section("Variants", variants),
  ].join("\n");
  return {
    status: 200,
    headers: WORKBENCH_SAFE_HEADERS,
    body: layout("Pi 邮件变体登记", body),
  };
}


/**
 * LATER-05 切片 5：云草稿映射只读页。
 *
 * 只显示映射标识、状态、操作与内容一致性；不含正文、真实远端 id 或地址，
 * 无表单或脚本，不提供创建、更新或删除远端草稿的入口。
 */
export function renderCloudDraftPage(
  view: CloudDraftListView,
): WorkbenchPageResponse {
  const summary = [
    `映射 ${view.total}`,
    `已确认 ${view.confirmed}`,
    `未知 ${view.unknown}`,
    `漂移 ${view.drifted}`,
    `create ${view.capabilities.create ? "开放" : "关闭"}`,
    `update ${view.capabilities.update ? "开放" : "关闭"}`,
    `delete ${view.capabilities.delete ? "开放" : "关闭"}`,
    `远端写 ${view.remote_write_supported ? "支持" : "不支持"}`,
    `真实执行 ${view.real_execution === "not_run" ? "未运行" : "未知"}`,
  ];
  const drafts =
    view.drafts.length === 0
      ? ["无云草稿映射"]
      : view.drafts.map(
          (draft) =>
            `${escapeHtml(draft.cloud_draft_id)} · 本地 ${escapeHtml(draft.local_draft_id)} · revision ${draft.local_revision} · ${escapeHtml(draft.state)} · 操作 ${escapeHtml(draft.operations.join(","))} · 内容 ${escapeHtml(draft.content_match)} · 授权 ${escapeHtml(draft.grants)}`,
        );
  const body = [
    "<h1>云草稿映射</h1>",
    '<p class="meta">只读；不调用远端 API、不创建/更新/删除远端草稿</p>',
    section("Summary", summary),
    section("Mappings", drafts),
  ].join("\n");
  return {
    status: 200,
    headers: WORKBENCH_SAFE_HEADERS,
    body: layout("Pi 云草稿映射", body),
  };
}


/**
 * S1 首轮任务：A 级声明式字段映射只读页。
 *
 * 只显示目标字段与草稿/重复/拒绝计数；不显示来源正文、字段值或草稿内容，
 * 无表单或脚本，不提供业务写入口。
 */
export function renderDeclarativeMappingPage(
  view: DeclarativeMappingListView,
): WorkbenchPageResponse {
  const summary = [
    `映射 ${view.total}`,
    `草稿 ${view.drafts}`,
    `重复 ${view.duplicates}`,
    `拒绝 ${view.rejected}`,
    `业务写 ${view.business_writes === "none" ? "无" : "未知"}`,
    `真实执行 ${view.real_execution === "not_run" ? "未运行" : "未知"}`,
  ];
  const mappings =
    view.mappings.length === 0
      ? ["无声明式映射"]
      : view.mappings.map(
          (mapping) =>
            `${escapeHtml(mapping.mapping_id)} · ${escapeHtml(mapping.channel)} · 出口 ${escapeHtml(mapping.model_egress)} · 目标 ${escapeHtml(mapping.targets.join(","))} · 草稿 ${mapping.drafts} · 重复 ${mapping.duplicates} · 拒绝 ${mapping.rejected} · 授权 ${escapeHtml(mapping.grants)}`,
        );
  const body = [
    "<h1>声明式字段映射</h1>",
    '<p class="meta">只读；不执行表达式、不访问网络、不写业务表</p>',
    section("Summary", summary),
    section("Mappings", mappings),
  ].join("\n");
  return {
    status: 200,
    headers: WORKBENCH_SAFE_HEADERS,
    body: layout("Pi 声明式字段映射", body),
  };
}

/**
 * S1 首轮任务：课程适配器候选只读页。
 *
 * 只显示协议方法覆盖、证据类别与缺口；不显示 diff 正文或假响应内容，
 * 无表单或脚本，不提供注册或运行入口。
 */
export function renderCourseReadCandidatePage(
  view: CourseReadCandidateListView,
): WorkbenchPageResponse {
  const summary = [
    `候选 ${view.total}`,
    `协议完整 ${view.protocol_complete}`,
    `不完整 ${view.incomplete}`,
    `运行时 ${view.runtime === "not_registered" ? "未注册" : "未知"}`,
    `真实执行 ${view.real_execution === "not_run" ? "未运行" : "未知"}`,
  ];
  const candidates =
    view.candidates.length === 0
      ? ["无适配器候选"]
      : view.candidates.map((candidate) => {
          const missing =
            candidate.missing_methods.length === 0
              ? "无"
              : escapeHtml(candidate.missing_methods.join(","));
          return `${escapeHtml(candidate.candidate_id)} · ${escapeHtml(candidate.protocol)} · 方法 ${candidate.methods.length} · 证据 ${candidate.evidence_kinds.length} · 缺 ${missing} · ${candidate.protocol_complete ? "协议完整" : "不完整"} · 运行时 ${escapeHtml(candidate.runtime)}`;
        });
  const body = [
    "<h1>课程适配器候选</h1>",
    '<p class="meta">只读；不生成代码、不构建、不运行、不注册连接器、不联网</p>',
    section("Summary", summary),
    section("Candidates", candidates),
  ].join("\n");
  return {
    status: 200,
    headers: WORKBENCH_SAFE_HEADERS,
    body: layout("Pi 课程适配器候选", body),
  };
}


/**
 * S1：工作区补丁应用日志只读页。
 *
 * 只显示批次状态与逐文件计数；不显示文件内容、摘要或路径清单，无表单或
 * 脚本，不提供预检、替换、恢复或回退执行入口。
 */
export function renderWorkspacePatchPage(
  view: WorkspacePatchListView,
): WorkbenchPageResponse {
  const summary = [
    `批次 ${view.total}`,
    `已完成 ${view.applied}`,
    `中断 ${view.interrupted}`,
    `真实执行 ${view.real_execution === "not_run" ? "未运行" : "未知"}`,
  ];
  const batches =
    view.batches.length === 0
      ? ["无补丁批次"]
      : view.batches.map(
          (batch) =>
            `${escapeHtml(batch.batch_id)} · ${escapeHtml(batch.state)} · 文件 ${batch.file_count} · 已应用 ${batch.applied_files} · 待应用 ${batch.pending_files} · 授权 ${escapeHtml(batch.grants)}`,
        );
  const body = [
    "<h1>工作区补丁日志</h1>",
    '<p class="meta">只读；不替换文件、不操作 git、不执行预检或回退</p>',
    section("Summary", summary),
    section("Batches", batches),
  ].join("\n");
  return {
    status: 200,
    headers: WORKBENCH_SAFE_HEADERS,
    body: layout("Pi 工作区补丁日志", body),
  };
}

/**
 * S1：单个补丁批次的只读详情页。
 *
 * 只显示状态、文件计数与（可选）回退结论；不显示摘要、路径或内容。
 */
export function renderWorkspacePatchDetailPage(
  batch: WorkspacePatchBatchView,
): WorkbenchPageResponse {
  const summary = [
    `批次 ${escapeHtml(batch.batch_id)}`,
    `状态 ${escapeHtml(batch.state)}`,
    `文件 ${batch.file_count} · 已应用 ${batch.applied_files} · 待应用 ${batch.pending_files}`,
    ...(batch.rollback_state === undefined
      ? []
      : [
          `回退 ${escapeHtml(batch.rollback_state)} · 可还原 ${batch.rollback_restore ?? 0} · 保留 ${batch.rollback_keep ?? 0} · 未应用 ${batch.rollback_not_applied ?? 0}`,
        ]),
    ...(batch.resolution_action === undefined
      ? []
      : [
          `处置 ${escapeHtml(batch.resolution_action)} · 需重新批准 ${batch.reapproval_required === true ? "是" : "否"}`,
        ]),
    `授权 ${escapeHtml(batch.grants)} · 真实执行 ${batch.real_execution === "not_run" ? "未运行" : "未知"}`,
  ];
  const body = [
    "<h1>补丁批次详情</h1>",
    '<p class="meta">只读；不显示文件内容或路径清单，不提供执行入口</p>',
    section("Summary", summary),
  ].join("\n");
  return {
    status: 200,
    headers: WORKBENCH_SAFE_HEADERS,
    body: layout("Pi 补丁批次详情", body),
  };
}
