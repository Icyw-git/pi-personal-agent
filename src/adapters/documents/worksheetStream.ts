import { SaxesParser } from "saxes";
import { TextDecoder } from "node:util";
import type { WorksheetPosition, WorksheetPreview } from "../../ports/privateOfficeReader.js";
import { TABLE_PREVIEW_CELL_CHARS, TABLE_PREVIEW_COLUMNS, TABLE_PREVIEW_ROWS } from "../../contracts/tablePreview.js";

type XmlStream = AsyncIterable<Buffer>;
type Parser = SaxesParser<{ xmlns: true }>;
type CellValue = string | number;

async function parse(stream: XmlStream, parser: Parser, root: string, signal?: AbortSignal) {
  parser.on("doctype", () => { throw new Error("unexpected workbook doctype"); });
  parser.on("opentagstart", ({ name }) => {
    if (name.split(":").at(-1) !== root) throw new Error("unexpected workbook part");
    parser.off("opentagstart");
  });
  let decoder: TextDecoder | undefined;
  let prefix = Buffer.alloc(0);
  for await (const chunk of stream) {
    signal?.throwIfAborted();
    if (decoder === undefined) {
      prefix = Buffer.concat([prefix, chunk]);
      if (prefix.length < 3) continue;
      const encoding = prefix[0] === 0xff && prefix[1] === 0xfe ? "utf-16le" :
        prefix[0] === 0xfe && prefix[1] === 0xff ? "utf-16be" : "utf-8";
      decoder = new TextDecoder(encoding, { fatal: true });
      parser.write(decoder.decode(prefix, { stream: true }));
    } else {
      parser.write(decoder.decode(chunk, { stream: true }));
    }
  }
  if (decoder === undefined) throw new Error("missing workbook XML");
  parser.write(decoder.decode()).close();
}

function columnAt(reference: string | undefined, previous: number): number {
  const letters = /^([A-Z]{1,3})[1-9][0-9]*$/u.exec(reference ?? "")?.[1];
  if (letters === undefined) return previous + 1;
  return Array.from(letters).reduce((column, letter) => column * 26 + letter.charCodeAt(0) - 64, 0);
}

const readBound = TABLE_PREVIEW_CELL_CHARS + 1;

export async function streamWorksheetWindow(
  worksheet: XmlStream,
  sharedStrings: (() => Promise<XmlStream>) | undefined,
  namespace: string,
  position: WorksheetPosition,
  signal?: AbortSignal,
): Promise<WorksheetPreview> {
  const parser = new SaxesParser({ xmlns: true });
  const rowLimit = position.row_count ?? TABLE_PREVIEW_ROWS;
  const columnLimit = position.column_count ?? TABLE_PREVIEW_COLUMNS;
  const rowNumbers: number[] = [];
  const values: CellValue[][] = [];
  const previous: number[] = [];
  let nextRow: number | undefined;
  let lastColumn = 0;
  let rowNumber = 0;
  let column = 0;
  let occupied = false;
  let cells: CellValue[] | undefined;
  let type: string | undefined;
  let text = "";
  let reading = false;
  parser.on("opentag", (tag) => {
    if (tag.uri !== namespace) return;
    if (tag.local === "row") {
      rowNumber = Number(tag.attributes.r?.value) || rowNumber + 1;
      column = 0;
      occupied = false;
      cells = rowNumber >= position.row && values.length < rowLimit ? [] : undefined;
    } else if (tag.local === "c") {
      column = columnAt(tag.attributes.r?.value, column);
      type = tag.attributes.t?.value ?? "";
      text = "";
    } else if (type !== undefined && (type === "inlineStr" ? tag.local === "t" : tag.local === "v")) {
      reading = true;
    }
  });
  const readText = (part: string) => { if (reading) text += part.slice(0, readBound - text.length); };
  parser.on("text", readText);
  parser.on("cdata", readText);
  parser.on("closetag", (tag) => {
    if (tag.uri !== namespace) return;
    if (reading && (tag.local === "t" || tag.local === "v")) reading = false;
    if (tag.local === "c" && type !== undefined) {
      const value = text === "" ? undefined : type === "s" ? Number(text) :
        type === "b" ? (text === "1" ? "TRUE" : "FALSE") : text;
      if (value !== undefined) {
        occupied = true;
        lastColumn = Math.max(lastColumn, column);
        const index = column - position.column;
        if (cells !== undefined && index >= 0 && index < columnLimit) cells[index] = value;
      }
      type = undefined;
    }
    if (tag.local === "row" && occupied) {
      if (cells !== undefined) {
        rowNumbers.push(rowNumber);
        values.push(cells);
      } else if (rowNumber < position.row) {
        previous.push(rowNumber);
        if (previous.length > rowLimit) previous.shift();
      } else {
        nextRow ??= rowNumber;
      }
    }
  });
  await parse(worksheet, parser, "worksheet", signal);
  if (lastColumn === 0) return { status: "empty" };
  if (values.length === 0 || position.column > lastColumn) return { status: "out_of_range" };
  const wanted = new Set(values.flat().filter((value): value is number => typeof value === "number"));
  const strings = wanted.size > 0 && sharedStrings !== undefined ?
    await readSelectedStrings(await sharedStrings(), namespace, wanted, signal) : new Map<number, string>();
  let clipped = false;
  const rows = values.map((row) => row.map((cell) => {
    const value = typeof cell === "number" ? strings.get(cell) ?? "" : cell;
    if (value.length <= TABLE_PREVIEW_CELL_CHARS) return value;
    clipped = true;
    return value.slice(0, TABLE_PREVIEW_CELL_CHARS) + "…";
  }));
  const columnCount = Math.min(columnLimit, lastColumn - position.column + 1);
  return { status: "ok", rowNumbers, rows, columnCount, clipped, nextRow, previousRow: previous[0],
    nextColumn: position.column + columnCount <= lastColumn ? position.column + columnCount : undefined };
}

async function readSelectedStrings(stream: XmlStream, namespace: string, wanted: Set<number>, signal?: AbortSignal) {
  const parser = new SaxesParser({ xmlns: true });
  const strings = new Map<number, string>();
  let index = 0;
  let text = "";
  let reading = false;
  parser.on("opentag", (tag) => {
    if (tag.uri === namespace && tag.local === "t" && wanted.has(index)) reading = true;
  });
  const readText = (part: string) => { if (reading) text += part.slice(0, readBound - text.length); };
  parser.on("text", readText);
  parser.on("cdata", readText);
  parser.on("closetag", (tag) => {
    if (tag.uri !== namespace) return;
    if (tag.local === "t") reading = false;
    if (tag.local === "si") {
      if (wanted.has(index)) strings.set(index, text);
      index++;
      text = "";
    }
  });
  await parse(stream, parser, "sst", signal);
  return strings;
}
