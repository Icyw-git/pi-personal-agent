import MarkdownIt from "markdown-it";
import remend from "remend";

const MARKDOWN_EXTENSIONS = [".md", ".markdown"] as const;

const markdown = new MarkdownIt({
  html: false,
  linkify: true,
  breaks: true,
});

markdown.enable("table");

function isReviewPageLink(url: string): boolean {
  return url === "/mobile/review/page" || url.startsWith("/mobile/review/page?");
}

markdown.validateLink = (url) => {
  if (isReviewPageLink(url)) return true;
  try {
    return new URL(url).protocol === "https:";
  } catch {
    return false;
  }
};

markdown.renderer.rules.link_open = (tokens, index, options, _env, renderer) => {
  const token = tokens[index];
  if (token === undefined) return "";
  if (!isReviewPageLink(token.attrGet("href") ?? "")) {
    token.attrSet("target", "_blank");
    token.attrSet("rel", "noopener noreferrer");
  }
  return renderer.renderToken(tokens, index, options);
};

markdown.renderer.rules.image = (tokens, index) => {
  const token = tokens[index];
  if (token === undefined) return "";
  const label = token.content.trim();
  return `<span class="mobile-markdown-image-note">[图片未显示${
    label === "" ? "" : `：${markdown.utils.escapeHtml(label)}`
  }]</span>`;
};

markdown.renderer.rules.table_open = (tokens, index, options, _env, renderer) =>
  `<div class="mobile-markdown-table">${renderer.renderToken(tokens, index, options)}`;

markdown.renderer.rules.table_close = () => "</table></div>";

/** Render trusted Markdown from Pi into the phone page without executable HTML. */
export function renderMobileMarkdown(source: string): string {
  return source.trim() === "" ? "" : markdown.render(source);
}

/** Keep visible words, with paragraph breaks for the local speech engine. */
export function mobileMarkdownSpeechText(source: string): string {
  const parts: string[] = [];
  for (const token of markdown.parse(source, {})) {
    if (token.type === "fence" || token.type === "code_block") {
      parts.push(token.content.trim());
    } else if (token.children !== null) {
      const line = token.children.map((child) => {
        if (child.type === "softbreak" || child.type === "hardbreak") return "\n";
        return ["text", "code_inline", "image"].includes(child.type) ? child.content : "";
      }).join("").trim();
      if (line !== "") parts.push(line);
    }
  }
  return parts.join("\n").trim();
}

/**
 * Render a partial model reply. Remend closes unambiguous streaming markers
 * before the same allow-listed renderer converts the result to safe HTML.
 */
export function renderMobileMarkdownStreaming(source: string): string {
  return source.trim() === ""
    ? ""
    : renderMobileMarkdown(remend(source, { inlineKatex: false, linkMode: "text-only" }));
}

export function isMobileMarkdownFile(name: string, mimeType: string): boolean {
  const lowerName = name.toLowerCase();
  return mimeType.toLowerCase() === "text/markdown" ||
    MARKDOWN_EXTENSIONS.some((extension) => lowerName.endsWith(extension));
}
