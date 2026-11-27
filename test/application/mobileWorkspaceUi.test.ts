import { describe, expect, it } from "vitest";
import type { SuggestionPrompt } from "../../src/contracts/entities.js";
import { pageSuggestionPrompts } from "../../src/application/proactiveSuggestionService.js";
import type {
  MobileAgentConversationSummary,
  MobileAgentRequestView,
  MobilePendingOverview,
} from "../../src/contracts/mobile.js";
import {
  renderMobileAgentPage,
  renderMobileAgentGroupMessagePage,
  renderMobileAgentRequestPage,
  renderMobileAgentThreadPage,
  renderMobileHomePage,
  renderMobileProactiveProposalPage,
  renderMobileProposalsPage,
  renderMobileSettingsPage,
  renderMobileTextPreview,
} from "../../src/application/mobilePage.js";
import {
  mobileAgentFileMimeType,
  mobileAgentPreviewKind,
} from "../../src/application/mobileAgentAttachments.js";
import {
  makeInboxItemId,
  makePlanId,
  makeSuggestionId,
} from "../../src/contracts/ids.js";

const NOW = "2026-11-22T12:00:00.000Z";

const overview: MobilePendingOverview = {
  host: {
    state: "reachable",
    checked_at: NOW,
    refresh_hint_ms: 30_000,
    host_modifications: "none",
    requires_unlock: true,
  },
  items: [
    {
      pending_ref: "plan_mail",
      ledger: "email_action",
      plan_id: makePlanId("plan_mail"),
      action_type: "email.send",
      revision: 1,
      state: "awaiting_approval",
      pending_kind: "approval",
      effect: "approve_plan_only",
      expires_at: "2026-11-22T12:10:00.000Z",
      needs_attention: false,
    },
  ],
  counts: {
    approval: 1,
    dispatch: 0,
    verification: 0,
    in_flight: 0,
  },
  generated_at: NOW,
};

const request: MobileAgentConversationSummary = {
  request_id: "request_report",
  label: "整理项目复盘",
  state: "settled",
  created_at: NOW,
  turn_count: 1,
};

const prompt: SuggestionPrompt = {
  prompt_id: "prompt_review",
  suggestion_id: makeSuggestionId("suggestion_review"),
  suggestion_revision: 1,
  kind: "deadline_due",
  time_bucket: "today",
  ordinal: 0,
  title: "今天提交项目复盘",
  overview: "已有材料可以整理。",
  facts: ["截止时间在今晚"],
  action_steps: ["核对附件"],
  prompt: "整理今晚要提交的项目复盘。",
  request_id: "request_prompt_review",
  status: "proposed",
  created_at: NOW,
};

describe("mobile workspace hierarchy", () => {
  it("summarizes settings and keeps the full capability catalog collapsed", () => {
    const html = renderMobileSettingsPage({
      checked_at: NOW,
      availability_scope: "host_assembly",
      live_probe: false,
      counts: {
        available: 2,
        not_configured: 1,
        disabled: 1,
        total: 4,
      },
      capabilities: [
        {
          id: "conversation",
          label: "问 Pi",
          category: "conversation",
          status: "available",
          access: "read",
          detail: "可以继续对话。",
        },
        {
          id: "files",
          label: "电脑文件",
          category: "personal_data",
          status: "available",
          access: "local_change",
          detail: "可以搜索和编辑电脑文件。",
        },
        {
          id: "calendar",
          label: "本地日历",
          category: "personal_data",
          status: "not_configured",
          access: "read",
          detail: "尚未配置日历。",
        },
        {
          id: "email_send",
          label: "邮件发送",
          category: "external_actions",
          status: "disabled",
          access: "external_write_approval",
          detail: "当前为预览模式。",
        },
      ],
      conversation_preferences: {
        default_model_label: "本地均衡",
        default_thinking_level: "medium",
        model_count: 2,
      },
      host_setup: {
        status: "needs_attention",
        core_ready: false,
        counts: {
          ready: 6,
          notes: 1,
          not_configured: 2,
          blocked: 1,
        },
        checks: [
          {
            id: "https",
            label: "HTTPS 证书",
            kind: "core",
            state: "blocked",
            detail: "HTTPS 材料未通过（certificate_expired）。",
          },
        ],
        next_actions: [
          "检查手机入口证书的主机名、有效期、私钥匹配和读取权限。",
        ],
      },
      external_effects: "none",
    });

    expect(html).toContain("<strong>2</strong> 项能力可用");
    expect(html).toContain("工作台已连接");
    expect(html).toContain("<span>电脑配置</span><strong>需处理</strong>");
    expect(html).toContain("启动检查：就绪 6 · 留意 1 · 未配置 2 · 需处理 1");
    expect(html).toContain(
      "<strong>下一步</strong>检查手机入口证书的主机名、有效期、私钥匹配和读取权限。",
    );
    expect(html).toContain('<span class="mobile-count">1</span>');
    expect(html).not.toContain("${");
    expect(html).toContain("<span>推理 中</span>");
    expect(html.indexOf("需要处理")).toBeLessThan(html.indexOf("可选能力未启用"));
    expect(html).toContain("当前为预览模式。");
    expect(html).toContain("本地日历");
    expect(html).toContain('<details class="mobile-capability-category">');
    expect(html).toContain("<summary><strong>个人资料</strong><span>1 / 2 可用</span></summary>");
  });

  it("uses the calendar dates for an all-day proposal with an exclusive end", () => {
    const html = renderMobileProactiveProposalPage({
      ...prompt,
      kind: "calendar_upcoming",
      calendar_event: { title: "<培训>", start: "2026-11-22", end: "2026-11-24", all_day: true },
    }, "synthetic-csrf");
    expect(html).toContain("&lt;培训&gt;");
    expect(html).toContain("2026-11-22 至 2026-11-23 · 全天");
    expect(html).not.toContain("2026-11-24");
  });

  it("puts the natural-language entry and pending work ahead of secondary history", () => {
    const html = renderMobileHomePage(
      overview,
      "synthetic-csrf",
      { agentRequest: true },
      [request],
      [],
      [prompt],
    );

    const taskEntry = html.indexOf("开始对话");
    const pending = html.indexOf("需要你处理");
    const proposal = html.indexOf("提案");
    const recent = html.indexOf("最近与资料");
    expect(taskEntry).toBeGreaterThan(-1);
    expect(pending).toBeGreaterThan(taskEntry);
    expect(proposal).toBeGreaterThan(pending);
    expect(recent).toBeGreaterThan(proposal);
    expect(html).toContain('<details class="mobile-home-recent">');
    expect(html).toContain('data-agent-navigation href="/mobile/agent/page"');
    expect(html).toContain('data-agent-navigation href="/mobile/agent/request_report/page"');
    expect(html).toContain('data-agent-navigation data-workbench-page="plan" href="/mobile/plans/plan_mail/page"');
    expect(html).toContain('data-agent-navigation data-workbench-page="ledger" href="/mobile/ledger"');
    expect(html).toContain(
      "<summary>最近与资料<span>1</span></summary>",
    );
    expect(html).not.toMatch(/公开对话|私密对话|对话模式/u);
  });

  it("keeps the home concise and offers a grouped list for every proposal", () => {
    const prompts: SuggestionPrompt[] = [
      prompt,
      {
        ...prompt,
        prompt_id: "prompt_second",
        title: "第二条提案",
        time_bucket: "next_3_days",
      },
      {
        ...prompt,
        prompt_id: "prompt_third",
        title: "第三条提案",
        time_bucket: "attention",
      },
      {
        ...prompt,
        prompt_id: "prompt_fourth",
        title: "第四条提案",
        time_bucket: "later",
      },
    ];
    const home = renderMobileHomePage(
      overview,
      "synthetic-csrf",
      {
        agentRequest: true,
        conversations: true,
        courseUpload: true,
        documents: true,
        improvementReview: true,
        proposalControls: true,
        settings: true,
      },
      [],
      [],
      prompts,
    );
    expect(home).not.toContain("第四条提案");
    expect(home).toContain("查看全部 4 条提案");
    expect(home).toContain(
      'data-agent-navigation data-workbench-page="settings" href="/mobile/settings/page"',
    );
    expect(home).toContain(
      'data-agent-navigation data-workbench-page="agent" href="/mobile/agent/proposals/page"',
    );
    for (const [page, href] of [
      ["documents", "/mobile/documents/page"],
      ["conversations", "/mobile/conversations/page"],
      ["course-upload-plan", "/mobile/course-upload/page"],
      ["improvement", "/mobile/improvement/page"],
      ["review", "/mobile/review/page?period=daily&amp;sources=commitments&amp;sources=inbox&amp;purpose=triage"],
    ]) {
      expect(home).toContain(`data-agent-navigation data-workbench-page="${page}" href="${href}"`);
    }

    const list = renderMobileProposalsPage(pageSuggestionPrompts(prompts, { limit: 20 }, NOW), {});
    expect(list).toContain("<h1>提案</h1>");
    expect(list).toContain("未来三天");
    expect(list).toContain("需要跟进");
    expect(list).toContain("之后");
    expect(list).toContain("第四条提案");
  });

  it("keeps proposals visible without reporting a completely empty home", () => {
    const noActions = { ...overview, items: [], counts: { ...overview.counts, approval: 0 } };
    const home = renderMobileHomePage(noActions, "synthetic-csrf", {}, [], [], [prompt]);
    expect(home).toContain(prompt.title);
    expect(home).toContain("当前没有待批准、待执行或待核验的操作");
    expect(home).not.toContain("没有待处理项目");
  });

  it("treats Markdown extensions as text when the browser omits MIME", () => {
    expect(mobileAgentFileMimeType("notes.markdown")).toBe("text/markdown");
    expect(mobileAgentPreviewKind("notes.markdown", "application/octet-stream")).toBe("text");
  });

  it("renders plain text as escaped content with a clear download path", () => {
    const html = renderMobileTextPreview(
      "运行日志.txt",
      "/mobile/agent/request_log/output/1",
      "request_log",
      "<script>不应执行</script>\n课程读取完成",
      true,
      { offset: 64 * 1024, totalBytes: 2 * 1024 * 1024, chunkBytes: 64 * 1024, encoding: "utf-16le" },
    );
    expect(html).toContain("&lt;script&gt;不应执行&lt;/script&gt;");
    expect(html).not.toContain("<script>不应执行</script>");
    expect(html).toContain("继续向下滚动读取更多");
    expect(html).toContain('data-preview-offset="65536"');
    expect(html).toContain('data-preview-total="2097152"');
    expect(html).toContain('data-preview-encoding="utf-16le"');
    expect(html).toContain('id="pi-text-continuation"');
    expect(html).toContain(
      'href="/mobile/agent/request_log/output/1" download',
    );
    expect(html).toContain('href="/mobile/agent/request_log/page"');
  });

  it("shows proposal results separately from newly created objects", () => {
    const view: MobileAgentRequestView = {
      request_id: "request_proposal_results",
      input: "现在建议我先处理什么？",
      state: "settled",
      created_at: NOW,
      response: "先处理今天到期的事项。",
      artifacts: [
        {
          kind: "proposal",
          object_id: "suggestion_prompt_current",
          revision: 1,
          label: "提案：今天提交项目复盘",
          href: "/mobile/agent/page?prompt_id=suggestion_prompt_current",
          link_state: "current",
        },
        {
          kind: "proposal",
          object_id: "suggestion_prompt_stale",
          revision: 1,
          label: "提案：等待回复",
          href: "",
          link_state: "stale",
          current_revision: 2,
        },
      ],
    };
    const html = renderMobileAgentRequestPage(
      view,
      "request_proposal_results_retry",
      "synthetic-csrf",
    );
    expect(html).toContain("<h2>本次找到的提案</h2>");
    expect(html).toContain("查看提案");
    expect(html).toContain("已更新或暂不显示");
    expect(html).not.toContain("<h2>本次结果</h2>");
  });

  it("groups everything Pi actually read into one evidence area", () => {
    const view: MobileAgentRequestView = {
      request_id: "request_related_conversation",
      input: "接着上次的项目继续。",
      state: "settled",
      created_at: NOW,
      response: "找到了相关对话。",
      group_message_sources: [{
        group_title: "项目群",
        sent_at: NOW,
        href: "/mobile/agent/request_related_conversation/group-message/1",
      }],
      document_sources: [{
        title: "项目排期",
        source_url: "https://example.test/docx/project",
      }],
      artifacts: [
        {
          kind: "email_source",
          object_id: makeInboxItemId("inbox_project_mail"),
          revision: 1,
          label: "项目截止时间",
          href: "/mobile/inbox/inbox_project_mail/page",
          link_state: "current",
        },
        {
          kind: "pc_file",
          object_id: "object_project_brief",
          revision: 1,
          label: "项目简报.docx",
          href: "/mobile/agent/request_related_conversation/pc-file/object_project_brief/preview",
          link_state: "current",
        },
        {
          kind: "mobile_agent_request",
          object_id: "request_project_previous",
          revision: 1,
          label: "过去的对话：整理项目复盘",
          href: "/mobile/agent/request_project_previous/page",
          continue_href: "/mobile/agent/request_project_previous/continue",
          link_state: "current",
        },
      ],
    };
    const html = renderMobileAgentRequestPage(
      view,
      "request_related_conversation_retry",
      "synthetic-csrf",
    );
    expect(html).toContain(
      '<summary>本次依据 <span class="mobile-count">5</span></summary>',
    );
    expect(html).not.toContain("<h2>本次结果</h2>");
    expect(html.match(/<ul class="mobile-list mobile-artifact-list">/gu)).toHaveLength(1);
    expect(html.indexOf("项目群")).toBeLessThan(html.indexOf("项目排期"));
    expect(html.indexOf("项目排期")).toBeLessThan(html.indexOf("项目截止时间"));
    expect(html.indexOf("项目截止时间")).toBeLessThan(html.indexOf("项目简报.docx"));
    expect(html.indexOf("项目简报.docx")).toBeLessThan(
      html.indexOf("过去的对话：整理项目复盘"),
    );
    expect(html).toContain("查看原消息");
    expect(html).toContain("打开原文");
    expect(html).toContain("查看原邮件");
    expect(html).toContain("打开文件");
    expect(html).toContain('href="/mobile/agent/request_project_previous/continue"');
    expect(html).toContain("继续对话");
    expect(html).toContain('href="/mobile/agent/request_project_previous/page"');
    expect(html).toContain("查看原对话");
  });

  it("offers one return-to-latest control while a reply is streaming", () => {
    const view: MobileAgentRequestView = {
      request_id: "request_stream_follow",
      input: "整理这周的课程安排",
      state: "running",
      created_at: NOW,
    };
    const html = renderMobileAgentRequestPage(
      view,
      "request_stream_follow_retry",
      "synthetic-csrf",
    );
    expect(html).toContain(
      '<button id="pi-agent-live-latest" class="mobile-agent-live-latest" type="button" hidden>回到最新</button>',
    );
    expect(html).toContain(
      '<section id="pi-agent-live-response" class="mobile-card mobile-agent-live-response" aria-busy="true" aria-labelledby="pi-agent-live-title">',
    );
    expect(html).toContain(
      '<span id="pi-agent-state" class="mobile-state" hidden>正在处理</span>',
    );
    expect(html).toContain(".mobile-workspace [hidden] { display: none !important; }");
    expect(html).toContain(
      '<a id="pi-agent-refresh" class="mobile-agent-refresh" data-agent-navigation="refresh" href="/mobile/agent/request_stream_follow/page" hidden>刷新状态</a>',
    );
    expect(html).toContain(
      '<div id="pi-agent-live-text" class="mobile-agent-live-text mobile-markdown"></div>',
    );
    const live = html.indexOf('id="pi-agent-live-response"');
    const controls = html.indexOf('id="pi-agent-active-actions"');
    expect(controls).toBeGreaterThan(live);
    expect(html).toContain('<details class="mobile-agent-supplement">');
    expect(html).toContain('<summary>引导当前处理</summary>');
    expect(html).toContain('id="pi-agent-supplement-send"');
  });

  it("keeps attachments and send together while hiding low-frequency limits visually", () => {
    const html = renderMobileAgentPage("request_compose", "synthetic-csrf");
    const bar = html.indexOf('<div class="mobile-agent-compose-bar">');
    const image = html.indexOf('id="pi-agent-images"');
    const file = html.indexOf('id="pi-agent-files"');
    const send = html.indexOf('id="pi-agent-send"');
    expect(bar).toBeGreaterThan(-1);
    expect(image).toBeGreaterThan(bar);
    expect(file).toBeGreaterThan(image);
    expect(send).toBeGreaterThan(file);
    expect(html).toContain('id="pi-agent-attachment-limit" class="mobile-visually-hidden"');
  });

  it("shows safe model and reasoning settings without provider internals", () => {
    const options = [
      {
        id: "local_balanced",
        label: "本地均衡",
        available_thinking_levels: ["off", "low", "medium", "high"] as const,
        default_thinking_level: "medium" as const,
      },
      {
        id: "local_deep",
        label: "本地深度",
        available_thinking_levels: ["off", "high", "max"] as const,
        default_thinking_level: "high" as const,
      },
    ];
    const compose = renderMobileAgentPage(
      "request_model_compose",
      "synthetic-csrf",
      [],
      options,
      { model_id: "local_balanced", thinking_level: "medium" },
    );
    expect(compose).toContain("data-agent-settings-model>本地均衡");
    expect(compose).toContain("data-agent-settings-thinking>中");
    expect(compose).toContain('data-agent-model-option="compose"');
    expect(compose).toContain('data-thinking-levels="off,high,max"');
    expect(compose).toContain('type="radio" name="pi-agent-compose-thinking" value="max"');
    expect(compose).toContain("默认推理 · 高");
    expect(compose).not.toContain("private-provider");
    expect(compose).not.toContain("actual-model-id");

    const active = renderMobileAgentRequestPage(
      {
        request_id: "request_model_active",
        input: "继续处理",
        state: "running",
        created_at: NOW,
        model_settings: { model_id: "local_deep", thinking_level: "max" },
      },
      "request_model_active_retry",
      "synthetic-csrf",
      options,
    );
    expect(active).toContain("data-agent-settings-model>本地深度");
    expect(active).toContain("data-agent-settings-thinking>最高");
    expect(active).toContain('id="pi-agent-active-settings-apply"');
    expect(active).toContain("后续模型推理");
  });

  it("puts follow-up actions before a collapsed conversation cleanup control", () => {
    const view: MobileAgentRequestView = {
      request_id: "request_done",
      input: "整理今天的安排",
      state: "settled",
      created_at: NOW,
      response: "已完成。",
    };
    const html = renderMobileAgentRequestPage(
      view,
      "request_done_retry",
      "synthetic-csrf",
    );
    const answer = html.indexOf("<h2>答复</h2>");
    const next = html.indexOf("继续对话");
    const forget = html.indexOf("对话数据");
    expect(next).toBeGreaterThan(answer);
    expect(forget).toBeGreaterThan(next);
    expect(html).toContain('<details class="mobile-card mobile-agent-forget">');
    expect(html).toContain('href="/mobile/agent/page">新对话</a>');
  });

  it("renders the authoritative Markdown reply as readable rich text", () => {
    const view: MobileAgentRequestView = {
      request_id: "request_markdown",
      input: "整理今天的安排",
      state: "settled",
      created_at: NOW,
      response: "## 今天\n\n- 09:00 周会\n- 14:00 评审",
    };
    const html = renderMobileAgentRequestPage(
      view,
      "request_markdown_retry",
      "synthetic-csrf",
    );
    expect(html).toContain('<div class="mobile-markdown"><h2>今天</h2>');
    expect(html).toContain("<li>09:00 周会</li>");
    expect(html).not.toContain("<pre>## 今天");
  });

  it("keeps family emoji intact in collapsed request and thread summaries", () => {
    const family = "👨‍👩‍👧‍👦";
    const longInput = family.repeat(80);
    const requestHtml = renderMobileAgentRequestPage(
      {
        request_id: "request_emoji_summary",
        input: longInput,
        state: "settled",
        created_at: NOW,
        response: "完成。",
      },
      "request_emoji_summary_retry",
      "synthetic-csrf",
    );
    expect(requestHtml).toContain(
      `<p class="mobile-request-summary">${family.repeat(55)}…</p>`,
    );
    expect(requestHtml).not.toContain("\uFFFD");

    const threadHtml = renderMobileAgentThreadPage({
      current_request_id: "request_emoji_current",
      older_request_id: "request_emoji_earliest",
      truncated: true,
      turns: [
        {
          request_id: "request_emoji_old",
          input: longInput,
          state: "settled",
          created_at: NOW,
          response: "旧答复",
        },
        {
          request_id: "request_emoji_current",
          input: "继续",
          state: "settled",
          created_at: NOW,
          response: "新答复",
        },
      ],
    });
    expect(threadHtml).toContain(
      `<summary>${family.repeat(47)}…</summary>`,
    );
    expect(threadHtml).toContain('href="/mobile/agent/request_emoji_earliest/thread/page">查看更早的对话');
    expect(threadHtml).not.toContain("\uFFFD");
  });

  it("plays audio and video attachments in place without automatic loading", () => {
    const view: MobileAgentRequestView = {
      request_id: "request_media_results",
      input: "整理录音和演示视频",
      state: "settled",
      created_at: NOW,
      response: "文件已整理。",
      files: [{
        index: 1,
        name: "访谈.mp3",
        mime_type: "audio/mpeg",
        byte_length: 1_024,
        preview_kind: "audio",
        href: "/mobile/agent/request_media_results/file/1",
      }],
      outputs: [{
        kind: "file",
        index: 1,
        name: "演示.webm",
        mime_type: "video/webm",
        byte_length: 2_048,
        preview_kind: "video",
        href: "/mobile/agent/request_media_results/output/1",
      }],
    };
    const html = renderMobileAgentRequestPage(
      view,
      "request_media_results_retry",
      "synthetic-csrf",
    );
    expect(html).toContain(
      '<audio controls preload="none" src="/mobile/agent/request_media_results/file/1">',
    );
    expect(html).toContain(
      '<video controls preload="none" playsinline src="/mobile/agent/request_media_results/output/1">',
    );
    expect(html.match(/download>下载原件<\/a>/gu)).toHaveLength(2);
  });

  it("classifies common audio and video formats for native preview", () => {
    expect(mobileAgentFileMimeType("访谈.mp3")).toBe("audio/mpeg");
    expect(mobileAgentFileMimeType("演示.webm")).toBe("video/webm");
    expect(mobileAgentPreviewKind("unknown.bin", "audio/ogg")).toBe("audio");
    expect(mobileAgentPreviewKind("unknown.bin", "video/mp4")).toBe("video");
  });

  it("previews group message resources by type and keeps unknown files as downloads", () => {
    const html = renderMobileAgentGroupMessagePage("request_resources", {
      group_title: "合成资料群",
      sender_label: "合成同事",
      sent_at: NOW,
      content: "资料如下。",
      resources: [
        { index: 0, kind: "image", name: "现场.png", mime_type: "image/png" },
        { index: 1, kind: "file", name: "语音.mp3", mime_type: "audio/mpeg" },
        { index: 2, kind: "file", name: "说明.pdf", mime_type: "application/pdf" },
        { index: 3, kind: "file", name: "明细.xlsx", mime_type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" },
        { index: 4, kind: "file", name: "未知.bin", mime_type: "application/octet-stream" },
      ],
    }, 3);
    expect(html).toContain("<h3>消息附件</h3>");
    expect(html).toContain(
      'src="/mobile/agent/request_resources/group-message/3/resources/0"',
    );
    expect(html).toContain(
      '<audio controls preload="none" src="/mobile/agent/request_resources/group-message/3/resources/1">',
    );
    expect(html).toContain("打开附件");
    expect(html.match(/下载附件/gu)).toHaveLength(2);
    expect(html).not.toContain(">图片</a>");
    const old = renderMobileAgentGroupMessagePage("request_resources", {
      group_title: "合成资料群", sender_label: "合成同事", sent_at: NOW,
      content: "资料如下。", resources_require_refresh: true,
    }, 3);
    expect(old).toContain("资料如下。");
    expect(old).toContain("请让 Pi 重新查阅这条群消息以打开附件。");
    expect(old).not.toContain("/resources/");
  });
});
