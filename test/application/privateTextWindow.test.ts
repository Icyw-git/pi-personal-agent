import { expect, it } from "vitest";
import { readPrivateTextLines, readTextPreviewPrefix, readTextWindow } from "../../src/application/privateTextWindow.js";

function textSource(bytes: Uint8Array) {
  return { byte_length: bytes.length, read: (begin: number, end: number) => bytes.subarray(begin, end) };
}

it("starts at the requested line across UTF-8 chunks and clips a long line without splitting an emoji", async () => {
  const ignored = "a".repeat(64 * 1024 - 3);
  const long = "字".repeat(599);
  const bytes = Buffer.from(`${ignored}\r\n🙂前\r\n${long}🙂尾\n最后一行`);
  expect(await readPrivateTextLines(textSource(bytes), 2, 4)).toEqual([
    { number: 2, text: "🙂前" }, { number: 3, text: `${long}…` }, { number: 4, text: "最后一行" },
  ]);
  expect(await readPrivateTextLines(textSource(Buffer.from("一\n")), 2, 3)).toEqual([]);
});

it("continues across a split UTF-8 sequence without returning half an emoji", async () => {
  const prefix = "a".repeat(64 * 1024 - 1);
  const source = textSource(Buffer.from(`${prefix}🙂中文`));
  const first = await readTextWindow(source, { offset: prefix.length - 1, maxChars: 2 });
  expect(first).toMatchObject({ status: "ok", content: "a", truncated: true, next_offset: prefix.length });
  const second = await readTextWindow(source, { offset: prefix.length, maxChars: 1 });
  expect(second).toMatchObject({ status: "ok", content: "🙂", truncated: true, next_offset: prefix.length + 2 });
  expect(await readTextWindow(source, { offset: prefix.length + 2, maxChars: 2 }))
    .toEqual({ status: "ok", content: "中文", truncated: false });
});

it("skips the file BOM in byte mode and reports invalid UTF-8", async () => {
  const source = textSource(Buffer.from("\ufeff中\ufeff尾"));
  expect(await readTextWindow(source, { offset: 0, byte_offset: 0, maxChars: 2 })).toMatchObject({
    content: "中\ufeff", byte_offset: 3, next_byte_offset: 9,
  });
  expect(await readTextWindow(source, { offset: 0, byte_offset: 9, maxChars: 2 })).toMatchObject({
    content: "尾", byte_offset: 9, truncated: false,
  });
  expect(await readTextWindow(textSource(Uint8Array.of(0xff)), { offset: 0, byte_offset: 0, maxChars: 2 }))
    .toEqual({ status: "unsupported", reason: "invalid_utf8" });
});

it.each(["utf-16le", "utf-16be"] as const)("reads %s by original byte offset and keeps surrogate pairs together", async (encoding) => {
  const bytes = Buffer.from("\ufeff前🙂后\ufeff尾", "utf16le");
  if (encoding === "utf-16be") bytes.swap16();
  expect(readTextPreviewPrefix(bytes, 6)).toEqual({ source: "前", offset: 4, encoding });
  const source = textSource(bytes);
  expect(await readTextWindow(source, { offset: 0, byte_offset: 0, maxChars: 1 }))
    .toMatchObject({ status: "ok", content: "前", byte_offset: 2, next_byte_offset: 4 });
  expect(await readTextWindow(source, { offset: 0, byte_offset: 4, maxChars: 1 }))
    .toMatchObject({ status: "ok", content: "🙂", byte_offset: 4, next_byte_offset: 8 });
  expect(await readTextWindow(source, { offset: 0, byte_offset: 5, maxChars: 2 }))
    .toMatchObject({ status: "ok", content: "后\ufeff", byte_offset: 8, next_byte_offset: 12 });
});
