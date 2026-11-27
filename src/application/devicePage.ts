/**
 * 已配对手机的合成页面渲染。
 *
 * 响应与工作台共用 `no-store`、CSP `default-src 'none'` 等安全头：
 * 页面不含脚本，因此无法注册 service worker；页面也不含附件内容，
 * 附件下载必须由设备另行确认。截屏、通知预览和系统备份列在残余风险中，
 * 不声称可被页面阻止。
 */

import type { PrivateActionView } from "../contracts/action.js";
import {
  DEVICE_RESIDUAL_RISKS,
  PAIRED_DEVICE_ORIGIN,
  type DevicePageResponse,
} from "../contracts/device.js";
import { WORKBENCH_SAFE_HEADERS, escapeHtml, layout } from "./workbenchPage.js";

export interface DevicePageChallengeView {
  readonly challenge_id: string;
  readonly challenge_digest: string;
  readonly expires_at: string;
}

function list(title: string, items: readonly string[]): string {
  const children =
    items.length === 0
      ? "<li>无</li>"
      : items.map((item) => `<li>${item}</li>`).join("\n");
  return `<h2>${escapeHtml(title)}</h2>\n<ul>\n${children}\n</ul>`;
}

export function renderDeviceActionPage(
  view: PrivateActionView,
  challenge?: DevicePageChallengeView | undefined,
): DevicePageResponse {
  const payload = view.payload;
  const attachments =
    view.plan.attachments.length === 0
      ? ["无"]
      : view.plan.attachments.map(
          (attachment) =>
            `${escapeHtml(attachment.file_name)} · ${escapeHtml(attachment.content_type)} · ${attachment.byte_length} 字节 · 需单独确认下载`,
        );
  const challengeItems =
    challenge === undefined
      ? ["当前没有待批准挑战"]
      : [
          `挑战 ${escapeHtml(challenge.challenge_id)}`,
          `到期 ${escapeHtml(challenge.expires_at)}`,
        ];
  const body = [
    "<h1>Pi 手机批准</h1>",
    `<p class="meta">${escapeHtml(view.plan.safe_ref)} · revision ${view.plan.revision} · 执行 ${escapeHtml(view.plan.execution_state)}</p>`,
    `<p class="meta">审批效果：仅批准此版本，不会自动执行；执行外部动作需另一次明确请求。</p>`,
    `<p class="meta">来源 ${escapeHtml(PAIRED_DEVICE_ORIGIN)} · 本页不缓存原文</p>`,
    list("收件人", payload.to.map(escapeHtml)),
    list("抄送", payload.cc.map(escapeHtml)),
    list("密送", payload.bcc.map(escapeHtml)),
    list("主题", [escapeHtml(payload.subject)]),
    `<h2>正文</h2>\n<pre>${escapeHtml(payload.body)}</pre>`,
    list("附件", attachments),
    list("批准挑战", challengeItems),
    challenge === undefined
      ? ""
      : `<h2>签名目标</h2>\n<pre>${escapeHtml(challenge.challenge_digest)}</pre>`,
    list("残余风险", [...DEVICE_RESIDUAL_RISKS].map(escapeHtml)),
  ]
    .filter((part) => part.length > 0)
    .join("\n");
  return {
    status: 200,
    headers: WORKBENCH_SAFE_HEADERS,
    body: layout("Pi 手机批准", body),
  };
}
