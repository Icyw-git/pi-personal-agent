/**
 * R6 本地只读查看器。
 *
 * 使用方式：
 *   node dist/entries/r6View.js [config.json]
 *
 * 读取与 r6Imap 相同的本地配置，只使用 `data_root` 与 `account_id`；以 SQLite
 * 只读连接打开既有私有库，把该账户的邮件收集项渲染成一个自包含 HTML 文件
 * （默认 `<data_root>/r6-view.html`）。
 *
 * 全程不联网、不读取密码、不修改数据库内容、不创建数据根；页面不引用脚本、
 * 样式表、图片或任何远程资源。SQLite 只读连接可能留下 0 字节 -wal 与 -shm
 * 运行时文件。stdout 只输出条数与输出路径，不打印正文。
 */

import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { AppError, toAppError } from "../contracts/errors.js";
import type { InboxItem } from "../contracts/entities.js";
import {
  openPrivateDomainStoreReadOnly,
  type SqliteDomainStore,
} from "../infrastructure/sqlite/domainStore.js";
import { JsonLineSafeLogger } from "../ports/logger.js";
import { DEFAULT_CONFIG_PATH, loadR6ImapConfig } from "./r6Imap.js";
import {
  assertPrivateLocation,
  comparablePath,
  printSummary,
} from "./r6Shared.js";

export const VIEW_FILE_NAME = "r6-view.html";
export const MAX_VIEW_ITEMS = 200;

export interface ViewItem {
  readonly inbox_item_id: string;
  readonly source_id: string;
  readonly received_at: string;
  readonly state: string;
  readonly content_revision: number;
  readonly content: string;
}

export interface R6ViewOptions {
  readonly configPath: string;
  readonly now?: string | undefined;
}

export interface R6ViewSummary {
  readonly view: "written";
  readonly items: number;
  readonly total_items: number;
  readonly output_path: string;
  readonly network_attempted: false;
  readonly content_printed: false;
}

const HTML_ESCAPE: Readonly<Record<string, string>> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

const CONTROL_CHARS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/gu;

/** 转义为 HTML 文本节点；同时去掉会破坏排版的控制字符。 */
export function escapeHtml(value: string): string {
  return value
    .replace(/\r\n?/gu, "\n")
    .replace(CONTROL_CHARS, " ")
    .replace(/[&<>"']/gu, (ch) => HTML_ESCAPE[ch] ?? ch);
}

function newestFirst(a: InboxItem, b: InboxItem): number {
  if (a.received_at !== b.received_at) {
    return a.received_at < b.received_at ? 1 : -1;
  }
  if (a.inbox_item_id === b.inbox_item_id) {
    return 0;
  }
  return a.inbox_item_id < b.inbox_item_id ? -1 : 1;
}

function renderItem(item: ViewItem, index: number): string {
  return `    <article>
      <h2><span class="index">#${index + 1}</span> ${escapeHtml(item.received_at)}</h2>
      <dl>
        <dt>来源</dt><dd><code>${escapeHtml(item.source_id)}</code></dd>
        <dt>收集项</dt><dd><code>${escapeHtml(item.inbox_item_id)}</code></dd>
        <dt>状态</dt><dd>${escapeHtml(item.state)} · revision ${item.content_revision}</dd>
      </dl>
      <pre>${escapeHtml(item.content)}</pre>
    </article>`;
}

export function renderViewHtml(options: {
  readonly accountId: string;
  readonly generatedAt: string;
  readonly total: number;
  readonly items: readonly ViewItem[];
}): string {
  const shown = options.items.length;
  const countText =
    shown === options.total
      ? `共 ${options.total} 条`
      : `显示最新 ${shown} / 共 ${options.total} 条`;
  const body =
    shown === 0
      ? `    <p class="empty">该账户在本地私有库中还没有邮件收集项。</p>`
      : options.items.map(renderItem).join("\n");

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src 'none'; base-uri 'none'; form-action 'none'">
<title>R6 本地只读查看</title>
<style>
  :root { color-scheme: light dark; }
  body {
    margin: 0 auto;
    padding: 24px 16px 48px;
    max-width: 920px;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft YaHei", sans-serif;
    line-height: 1.6;
  }
  h1 { font-size: 1.4rem; margin: 0 0 4px; }
  .meta, .notice, .empty { color: #666; }
  .notice {
    margin: 12px 0 24px;
    padding: 10px 12px;
    border-left: 3px solid #b45309;
    background: rgba(180, 83, 9, 0.08);
  }
  article {
    margin: 0 0 20px;
    padding: 16px;
    border: 1px solid rgba(128, 128, 128, 0.35);
    border-radius: 8px;
  }
  h2 { font-size: 1rem; margin: 0 0 8px; }
  .index { color: #888; margin-right: 6px; }
  dl {
    display: grid;
    grid-template-columns: max-content 1fr;
    gap: 2px 12px;
    margin: 0 0 12px;
    font-size: 0.85rem;
  }
  dt { color: #888; }
  dd { margin: 0; overflow-wrap: anywhere; }
  pre {
    margin: 0;
    padding: 12px;
    border-radius: 6px;
    background: rgba(128, 128, 128, 0.12);
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    font-family: ui-monospace, SFMono-Regular, Consolas, "Courier New", monospace;
    font-size: 0.85rem;
  }
  footer { margin-top: 32px; font-size: 0.8rem; color: #888; }
</style>
</head>
<body>
  <h1>R6 本地只读查看</h1>
  <p class="meta">账户标签：<code>${escapeHtml(options.accountId)}</code> · ${countText} · 生成于 ${escapeHtml(options.generatedAt)}</p>
  <p class="notice">本页内容来自外部邮件，可能包含不可信文本。页面不加载脚本、样式表、图片或任何远程资源；请只在受保护的本地环境打开。</p>
${body}
  <footer>由本机私有库生成，不含密码、凭据或远端会话信息。</footer>
</body>
</html>
`;
}

function collectItems(
  store: SqliteDomainStore,
  accountId: string,
): { readonly total: number; readonly items: readonly ViewItem[] } {
  return store.read((tx) => {
    const matched = tx
      .listInboxItems()
      .filter(
        (item) =>
          item.account_id === accountId && item.source.source_kind === "email",
      )
      .sort(newestFirst);
    const items = matched.slice(0, MAX_VIEW_ITEMS).map((item) => {
      const object = tx.getObject(item.content_ref);
      return {
        inbox_item_id: item.inbox_item_id,
        source_id: item.source.source_id,
        received_at: item.received_at,
        state: item.state,
        content_revision: item.content_revision,
        content: object.content,
      };
    });
    return { total: matched.length, items };
  });
}

/** 只读生成本地 HTML；不创建数据根、不迁移 schema、不发起网络请求。 */
export function writeView(options: R6ViewOptions): R6ViewSummary {
  assertPrivateLocation(options.configPath);
  const config = loadR6ImapConfig(options.configPath);
  const dataRoot = assertPrivateLocation(config.data_root);
  const outputPath = assertPrivateLocation(join(dataRoot, VIEW_FILE_NAME));

  const logger = new JsonLineSafeLogger();
  const store = openPrivateDomainStoreReadOnly({ dataRoot, logger });
  let collected: ReturnType<typeof collectItems>;
  try {
    collected = collectItems(store, config.account_id);
  } finally {
    store.close();
  }

  const generatedAt = options.now ?? new Date().toISOString();
  const html = renderViewHtml({
    accountId: config.account_id,
    generatedAt,
    total: collected.total,
    items: collected.items,
  });
  writeFileSync(outputPath, html, { encoding: "utf8", mode: 0o600 });

  return {
    view: "written",
    items: collected.items.length,
    total_items: collected.total,
    output_path: outputPath,
    network_attempted: false,
    content_printed: false,
  };
}

export interface R6ViewCliArgs {
  readonly configPath?: string | undefined;
}

/** 解析 `[config.json]`；查看器不接受其他参数。 */
export function parseR6ViewCliArgs(argv: readonly string[]): R6ViewCliArgs {
  let configPath: string | undefined;
  for (const arg of argv) {
    if (arg.startsWith("-")) {
      throw new AppError("invalid_request", "未知参数");
    }
    if (configPath !== undefined) {
      throw new AppError("invalid_request", "只能指定一个配置文件");
    }
    configPath = arg;
  }
  return { ...(configPath === undefined ? {} : { configPath }) };
}

export async function main(argv: readonly string[]): Promise<number> {
  let args: R6ViewCliArgs;
  try {
    args = parseR6ViewCliArgs(argv);
  } catch {
    process.stderr.write(
      "usage: node dist/entries/r6View.js [config.json]\n",
    );
    return 2;
  }
  try {
    const summary = writeView({
      configPath: args.configPath ?? DEFAULT_CONFIG_PATH,
    });
    printSummary(summary);
    return 0;
  } catch (error) {
    process.stderr.write(`error: ${toAppError(error).code}\n`);
    return 1;
  }
}

const invokedDirectly =
  process.argv[1] !== undefined &&
  comparablePath(resolve(process.argv[1])) ===
    comparablePath(fileURLToPath(import.meta.url));

if (invokedDirectly) {
  void main(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
