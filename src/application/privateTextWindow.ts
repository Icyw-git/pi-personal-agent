import { Buffer } from "node:buffer";
import { setImmediate } from "node:timers/promises";
import { AppError } from "../contracts/errors.js";
import type { PrivatePdfRangeSource } from "../ports/privatePdfReader.js";

const READ_BYTES = 64 * 1024;

export function limitCellText(rows: readonly (readonly string[])[], maxChars: number) {
  // Share the text budget between populated cells so later rows are still represented.
  let remainingCells = rows.flat().length;
  let remainingChars = maxChars;
  let clipped = false;
  const values = rows.map((row) => row.map((value) => {
    const selected = value.slice(0, Math.ceil(remainingChars / remainingCells));
    remainingCells--;
    remainingChars -= selected.length;
    clipped ||= selected !== value;
    return selected;
  }));
  return { values, clipped };
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

export type PrivateTextEncoding = "utf-8" | "utf-16le" | "utf-16be";

export function privateTextEncoding(prefix: Uint8Array): PrivateTextEncoding {
  if (prefix[0] === 0xff && prefix[1] === 0xfe) return "utf-16le";
  if (prefix[0] === 0xfe && prefix[1] === 0xff) return "utf-16be";
  return "utf-8";
}

/** Read a small numbered excerpt without accumulating the preceding text. */
export async function readPrivateTextLines(
  source: PrivatePdfRangeSource, first: number, last: number, signal?: AbortSignal,
): Promise<readonly { readonly number: number; readonly text: string }[]> {
  if (source.byte_length === 0) return [];
  const prefix = source.read(0, Math.min(3, source.byte_length));
  const decoder = new TextDecoder(privateTextEncoding(prefix), { fatal: true });
  const lines: { number: number; text: string }[] = [];
  const maxLineChars = 600;
  let number = 1;
  let text = "";
  let clipped = false;
  for (let offset = 0; offset < source.byte_length && number <= last; offset += READ_BYTES) {
    signal?.throwIfAborted();
    const end = Math.min(offset + READ_BYTES, source.byte_length);
    let chunk: string;
    try {
      chunk = decoder.decode(source.read(offset, end), { stream: end < source.byte_length });
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw new AppError("precondition_failed", "这个文件无法按文本查看");
    }
    const pieces = chunk.split("\n");
    for (const [index, piece] of pieces.entries()) {
      if (number > last) break;
      if (number >= first) {
        const remaining = maxLineChars - text.length;
        let count = Math.min(remaining, piece.length);
        if (count > 0 && isLowSurrogate(piece.charCodeAt(count))) count--;
        if (!clipped) text += piece.slice(0, count);
        clipped ||= count < piece.length;
      }
      if (index === pieces.length - 1) break;
      if (number >= first) lines.push({ number, text: text.replace(/\r$/u, "") + (clipped ? "…" : "") });
      number++;
      text = "";
      clipped = false;
    }
    if (end === source.byte_length && number >= first && number <= last && (text !== "" || !chunk.endsWith("\n"))) {
      lines.push({ number, text: text.replace(/\r$/u, "") + (clipped ? "…" : "") });
    }
    if (end < source.byte_length && number <= last) await setImmediate();
  }
  return lines;
}

function utf16CodeUnit(bytes: Uint8Array, index: number, encoding: "utf-16le" | "utf-16be"): number {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    .getUint16(index, encoding === "utf-16le");
}

export function readTextPreviewPrefix(bytes: Uint8Array, requestedEnd: number) {
  const encoding = privateTextEncoding(bytes);
  let end = Math.min(bytes.byteLength, requestedEnd);
  if (end < bytes.byteLength) {
    if (encoding === "utf-8") {
      while (end > 0 && (bytes[end]! & 0xc0) === 0x80) end--;
    } else {
      end -= end % 2;
      if (end >= 2) {
        const last = utf16CodeUnit(bytes, end - 2, encoding);
        if (last >= 0xd800 && last <= 0xdbff) end -= 2;
      }
    }
  }
  return { source: new TextDecoder(encoding).decode(bytes.subarray(0, end)), offset: end, encoding };
}

function startOfTextCharacter(
  source: PrivatePdfRangeSource, offset: number, prefix: Uint8Array, encoding: PrivateTextEncoding,
): number {
  if (offset >= source.byte_length) return source.byte_length;
  if (encoding !== "utf-8") {
    const aligned = Math.max(2, offset + offset % 2);
    if (aligned + 2 > source.byte_length) return Math.min(aligned, source.byte_length);
    const unit = utf16CodeUnit(source.read(aligned, aligned + 2), 0, encoding);
    return isLowSurrogate(unit) ? aligned + 2 : aligned;
  }
  if (offset === 0) return prefix[0] === 0xef && prefix[1] === 0xbb && prefix[2] === 0xbf ? 3 : 0;
  const atOffset = source.read(offset, Math.min(offset + 4, source.byte_length));
  let skip = 0;
  while (skip < Math.min(3, atOffset.length) && (atOffset[skip]! & 0xc0) === 0x80) skip++;
  return offset + skip;
}

export async function readTextWindow(
  source: PrivatePdfRangeSource,
  position: { readonly offset: number; readonly byte_offset?: number | undefined; readonly maxChars: number },
  signal?: AbortSignal,
) {
  const byteOffset = position.byte_offset;
  const byteMode = byteOffset !== undefined;
  if (byteMode && position.offset !== 0) throw new AppError("invalid_request", "一次只使用一种文本偏移");
  signal?.throwIfAborted();
  const prefix = source.byte_length === 0 ? new Uint8Array() : source.read(0, Math.min(3, source.byte_length));
  const encoding = privateTextEncoding(prefix);
  const start = byteOffset === undefined ? 0 : startOfTextCharacter(source, byteOffset, prefix, encoding);
  const decoder = new TextDecoder(encoding, { fatal: true, ignoreBOM: byteMode });
  let remainingSkip = position.offset;
  let actualOffset = position.offset;
  let content = "";
  let truncated = false;
  for (let cursor = start; cursor < source.byte_length; cursor += READ_BYTES) {
    signal?.throwIfAborted();
    const end = Math.min(cursor + READ_BYTES, source.byte_length);
    const bytes = source.read(cursor, end);
    let chunk: string;
    try {
      chunk = decoder.decode(bytes, { stream: end < source.byte_length });
    } catch {
      return { status: "unsupported", reason: encoding === "utf-8" ? "invalid_utf8" : "invalid_utf16" } as const;
    }
    if (remainingSkip >= chunk.length) {
      remainingSkip -= chunk.length;
      await setImmediate();
      continue;
    }
    let begin = remainingSkip;
    if (isLowSurrogate(chunk.charCodeAt(begin))) {
      begin++;
      actualOffset++;
    }
    remainingSkip = 0;
    let endChar = Math.min(chunk.length, begin + position.maxChars - content.length);
    if (isLowSurrogate(chunk.charCodeAt(endChar))) {
      endChar += endChar - begin === 1 && content.length === 0 ? 1 : -1;
    }
    content += chunk.slice(begin, endChar);
    if (endChar < chunk.length || content.length >= position.maxChars) {
      truncated = endChar < chunk.length || end < source.byte_length;
      break;
    }
    await setImmediate();
  }
  signal?.throwIfAborted();
  return {
    status: "ok" as const,
    content,
    truncated,
    ...(byteMode ? {
      byte_offset: start,
      ...(truncated ? { next_byte_offset: start + (encoding === "utf-8" ? Buffer.byteLength(content, "utf8") : content.length * 2) } : {}),
    } : (truncated ? { next_offset: actualOffset + content.length } : {})),
  };
}
