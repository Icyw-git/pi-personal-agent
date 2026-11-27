import { describe, expect, it } from "vitest";
import {
  isMobileMarkdownFile,
  renderMobileMarkdown,
  renderMobileMarkdownStreaming,
} from "../../src/application/mobileMarkdown.js";

describe("mobile Markdown", () => {
  it("renders readable headings, lists, code and tables", () => {
    const html = renderMobileMarkdown([
      "# 今日安排",
      "",
      "- 整理课程",
      "- 回复邮件",
      "",
      "```ts",
      "const ready = true;",
      "```",
      "",
      "| 时间 | 事项 |",
      "| --- | --- |",
      "| 09:00 | 周会 |",
    ].join("\n"));

    expect(html).toContain("<h1>今日安排</h1>");
    expect(html).toContain("<ul>");
    expect(html).toContain("<code class=\"language-ts\">");
    expect(html).toContain('<div class="mobile-markdown-table"><table>');
    expect(html).toContain("<th>时间</th>");
  });

  it("escapes raw HTML and does not load Markdown images", () => {
    const html = renderMobileMarkdown([
      "<script>alert(1)</script>",
      "",
      "![截图](https://example.test/private.png)",
    ].join("\n"));

    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<img");
    expect(html).toContain("[图片未显示：截图]");
  });

  it("isolates HTTPS links and allows the local read-only review page", () => {
    const html = renderMobileMarkdown([
      "[安全链接](https://example.test/path)",
      "",
      "[危险链接](javascript:alert(1))",
      "[查看回顾](/mobile/review/page?sources=actions&action_types=course.submit)",
      "[其他路径](/mobile/review/page/../other)",
    ].join("\n"));

    expect(html).toContain(
      'href="https://example.test/path" target="_blank" rel="noopener noreferrer"',
    );
    expect(html).not.toContain('href="javascript:');
    expect(html).toContain('<a href="/mobile/review/page?sources=actions&amp;action_types=course.submit">查看回顾</a>');
    expect(html).not.toContain('href="/mobile/review/page/../other"');
  });

  it("renders unambiguous partial Markdown while tokens are arriving", () => {
    const html = renderMobileMarkdownStreaming("正在 **整理");

    expect(html).toContain("<p>正在 <strong>整理</strong></p>");
  });

  it("shows an incomplete link as its label until the destination is complete", () => {
    const prefix = "见 [资料](https://example.test";

    expect(renderMobileMarkdownStreaming(prefix)).toBe("<p>见 资料</p>\n");
    expect(renderMobileMarkdownStreaming(prefix + ")")).toBe(renderMobileMarkdown(prefix + ")"));
  });

  it("recognizes Markdown files by MIME type or extension", () => {
    expect(isMobileMarkdownFile("notes.md", "application/octet-stream")).toBe(true);
    expect(isMobileMarkdownFile("NOTES.MARKDOWN", "")).toBe(true);
    expect(isMobileMarkdownFile("README", "text/markdown")).toBe(true);
    expect(isMobileMarkdownFile("notes.txt", "text/plain")).toBe(false);
  });
});
