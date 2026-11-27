const graphemeSegmenter = new Intl.Segmenter("zh-CN", {
  granularity: "grapheme",
});

export interface TruncatedDisplayText {
  readonly text: string;
  readonly truncated: boolean;
}

/** 按用户看到的字符截断，不拆开代理对、组合字符或 ZWJ 表情。 */
export function truncateDisplayText(
  value: string,
  maxCharacters: number,
): TruncatedDisplayText {
  const characters = Array.from(
    graphemeSegmenter.segment(value),
    ({ segment }) => segment,
  );
  if (characters.length <= maxCharacters) {
    return { text: value, truncated: false };
  }
  return {
    text: `${characters.slice(0, maxCharacters - 1).join("")}…`,
    truncated: true,
  };
}
