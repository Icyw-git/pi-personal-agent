import { expect, it } from "vitest";
import { readAttachmentTable } from "../../src/application/mobileAgentAttachments.js";
import { delimitedPreviewPosition, readDelimitedPreview } from "../../src/application/mobileDelimitedPreview.js";

const position = (query = "") => delimitedPreviewPosition(new URLSearchParams(query));

it("keeps table coordinates while sharing the tool text budget across the header and rows", async () => {
  const file = { name: "budget.csv", mime_type: "text/csv" };
  const bytes = Buffer.from("name,value\nalpha,120\nbeta,40\n");
  const table = { ...position("header=1"), row_count: 1, column_count: 2 };
  expect(await readAttachmentTable(file, bytes, table, { offset: 0, max_chars: 3 })).toMatchObject({
    mode: "table", row: 2, column: 1, header: ["n", "v"], rows: [["a", ""]], next_row: 3, clipped: true,
  });
  await expect(readAttachmentTable(file, bytes, table, { offset: 0, byte_offset: 1 })).rejects.toMatchObject({
    code: "invalid_request",
  });
});

it("reads quoted CSV fields and preserves leading spaces, newlines and trailing cells", async () => {
  const bytes = Buffer.from('\ufeff事项,说明,金额\r\n"课程,材料","一行\r\n两行，含""双引号""", 12\r\n=<tag>,,');
  expect(await readDelimitedPreview(bytes, ",", position("header=1"))).toEqual({
    status: "ok",
    header: ["事项", "说明", "金额"],
    rows: [["课程,材料", '一行\r\n两行，含"双引号"', " 12"], ["=<tag>", "", ""]],
    firstRow: 2,
    columnCount: 3,
    nextRow: undefined,
    nextColumn: undefined,
    clipped: false,
  });
  expect(await readDelimitedPreview(Buffer.from('"缺结束引号'), ",", position())).toEqual({ status: "invalid_table" });
});

it("can reach later rows and columns while handling long cells and Chinese spreadsheet encodings", async () => {
  const table = Array.from({ length: 31 }, (_, row) =>
    Array.from({ length: 13 }, (_, col) => `${row + 1}/${col + 1}`).join("\t"),
  ).join("\n");
  const bytes = Buffer.from("\ufeff" + table, "utf16le");
  expect(await readDelimitedPreview(bytes, "\t", position())).toMatchObject({ status: "ok", nextRow: 31, nextColumn: 13 });
  expect(await readDelimitedPreview(bytes, "\t", position("row=31&column=13"))).toMatchObject({
    status: "ok", rows: [["31/13"]], nextRow: undefined, nextColumn: undefined,
  });
  expect(await readDelimitedPreview(Buffer.from("分".repeat(1025)), ",", position())).toMatchObject({
    status: "ok", rows: [["分".repeat(1024) + "…"]], clipped: true,
  });
  const gb18030 = Buffer.from([0xc4, 0xe3, 0xba, 0xc3, 0x09, 0x31]);
  expect(await readDelimitedPreview(gb18030, "\t", position())).toEqual({ status: "invalid_encoding" });
  expect(await readDelimitedPreview(gb18030, "\t", position("encoding=gb18030"))).toMatchObject({
    status: "ok", rows: [["你好", "1"]],
  });
});

it("stops a ranged preview after the first page and reads later rows on demand", async () => {
  const bytes = Buffer.from(Array.from({ length: 80_000 }, (_, index) => `${index + 1},合成项目\n`).join(""));
  const reads: number[] = [];
  const file = { byte_length: bytes.length, read(begin: number, end: number) {
    reads.push(end - begin);
    return bytes.subarray(begin, end);
  } };
  expect(await readDelimitedPreview(file, ",", position())).toMatchObject({ status: "ok", nextRow: 31 });
  expect(reads).toEqual([64 * 1024]);
  expect(await readDelimitedPreview(file, ",", position("row=79999"))).toMatchObject({
    status: "ok", firstRow: 79_999, rows: [["79999", "合成项目"], ["80000", "合成项目"]], nextRow: undefined,
  });
  expect(Math.max(...reads)).toBe(64 * 1024);
});

it.each([
  [`"${"x".repeat(65534)}""尾",保留\r\n下一行,值`, [["保留"], ["值"]]],
  [`${"x".repeat(65534)},好\r\n下一行,值`, [["好"], ["值"]]],
  [`${"x".repeat(65534)}\r\n下一行,值`, [[], ["值"]]],
  [`${"x".repeat(65535)}\r\n下一行,值`, [[], ["值"]]],
])("keeps delimiters, quoted fields and UTF-8 intact between reads", async (text, rows) => {
  const bytes = Buffer.from(text);
  const file = { byte_length: bytes.length, read: (begin: number, end: number) => bytes.subarray(begin, end) };
  expect(await readDelimitedPreview(file, ",", position("column=2"))).toMatchObject({ status: "ok", rows });
});
