import { mobileMarkdownSpeechText } from "./mobileMarkdown.js";

const sentences = new Intl.Segmenter("zh-CN", { granularity: "sentence" });
const SEGMENT_CHARS = 420;

export function mobileSpeechSegments(markdown: string): readonly string[] {
  const segments: string[] = [];
  let current = "";
  for (const { segment } of sentences.segment(mobileMarkdownSpeechText(markdown))) {
    // Split an unusually long sentence by code point, preserving Unicode characters.
    const chars = Array.from(segment.trim());
    for (let offset = 0; offset < chars.length; offset += SEGMENT_CHARS) {
      const text = chars.slice(offset, offset + SEGMENT_CHARS).join("");
      if (current.length + 1 + text.length > SEGMENT_CHARS && current !== "") {
        segments.push(current);
        current = "";
      }
      current = current === "" ? text : current + " " + text;
    }
  }
  if (current !== "") segments.push(current);
  return segments;
}
