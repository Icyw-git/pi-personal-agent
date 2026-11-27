import { posix } from "node:path";
import { Readable } from "node:stream";
import { DOMParser, onErrorStopParsing, type Element } from "@xmldom/xmldom";
import { fromBufferPromise, fromRandomAccessReaderPromise, RandomAccessReader, type Entry, type ZipFile } from "yauzl";
import type {
  OfficeFormat, OfficeSection, OfficeSectionInput, ReadPrivateOfficeSection, ReadPrivateWorkbookWindow,
  WorksheetPosition, WorksheetPreview,
} from "../../ports/privateOfficeReader.js";
import type { PrivatePdfRangeSource } from "../../ports/privatePdfReader.js";
import { TABLE_PREVIEW_CELL_CHARS, TABLE_PREVIEW_COLUMNS, TABLE_PREVIEW_ROWS } from "../../contracts/tablePreview.js";
import { streamWorksheetWindow } from "./worksheetStream.js";

const MAX_ENTRIES = 2048;
const MAX_XML_BYTES = 12 * 1024 * 1024;
const MAX_WORKSHEET_XML_BYTES = 256 * 1024 * 1024;
const WORD_PARAGRAPHS_PER_SECTION = 20;
const COMPOUND_DOCUMENT_SIGNATURE = Buffer.from("d0cf11e0a1b11ae1", "hex");
const REL_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const STRICT_REL_NS = "http://purl.oclc.org/ooxml/officeDocument/relationships";

class OfficeSizeError extends Error {}

function parseXml(bytes: Buffer): Element {
  const utf16 = bytes[0] === 0xff && bytes[1] === 0xfe ? "utf-16le" :
    bytes[0] === 0xfe && bytes[1] === 0xff ? "utf-16be" : "utf-8";
  const xml = new TextDecoder(utf16, { fatal: true }).decode(bytes);
  const document = new DOMParser({ onError: onErrorStopParsing }).parseFromString(xml, "application/xml");
  if (document.doctype !== null || document.documentElement === null) throw new Error("invalid Office XML");
  return document.documentElement;
}

type ReadPart = (path: string) => Promise<Element>;

function pathInPackage(source: string, target: string): string {
  const path = target.startsWith("/") ? posix.normalize(target.slice(1)) : posix.join(posix.dirname(source), target);
  if (path === ".." || path.startsWith("../") || /[:\\?#]/u.test(path)) throw new Error("invalid part target");
  return path;
}

interface Relationship {
  readonly id: string;
  readonly type: string;
  readonly path: string;
}

async function relationships(read: ReadPart, source: string): Promise<readonly Relationship[]> {
  const relsPath = source === "" ? "_rels/.rels" :
    posix.join(posix.dirname(source), "_rels", `${posix.basename(source)}.rels`);
  const root = await read(relsPath);
  return Array.from(root.getElementsByTagNameNS(root.namespaceURI, "Relationship"))
    .flatMap((element) => {
      const id = element.getAttribute("Id");
      const type = element.getAttribute("Type")?.split("/").at(-1);
      const target = element.getAttribute("Target");
      if (!id || !type || !target || element.getAttribute("TargetMode") === "External") return [];
      return [{ id, type, path: pathInPackage(source, decodeURI(target)) }];
    });
}

function elements(root: Element, name: string, namespace = root.namespaceURI): Element[] {
  return Array.from(root.getElementsByTagNameNS(namespace, name));
}

function relationshipId(element: Element): string {
  return element.getAttributeNS(REL_NS, "id") ?? element.getAttributeNS(STRICT_REL_NS, "id") ?? "";
}

function textOf(element: Element, namespace: string | null): string {
  return elements(element, "t", namespace).map((node) => node.textContent ?? "").join("");
}

function firstText(element: Element, name: string): string | undefined {
  return element.getElementsByTagNameNS(element.namespaceURI, name).item(0)?.textContent ?? undefined;
}

function textWindow(
  values: Iterable<string>,
  input: OfficeSectionInput,
  title: string,
  sectionCount: number,
): OfficeSection {
  let skipped = input.offset;
  let content = "";
  for (const value of values) {
    if (skipped >= value.length) {
      skipped -= value.length;
      continue;
    }
    const remaining = input.max_chars - content.length;
    const end = skipped + remaining;
    content += value.slice(skipped, end);
    if (end < value.length) {
      return { status: "ok", title, section_count: sectionCount, content, next_offset: input.offset + content.length };
    }
    skipped = 0;
  }
  return { status: "ok", title, section_count: sectionCount, content };
}

function* paragraphs(root: Element, namespace: string | null, selected = elements(root, "p", namespace)) {
  for (const paragraph of selected) {
    const text = elements(paragraph, "*", namespace).map((node) => {
      if (node.localName === "t") return node.textContent ?? "";
      if (node.localName === "tab") return "\t";
      if (node.localName === "br" || node.localName === "cr") return "\n";
      return "";
    }).join("");
    if (text !== "") yield `${text}\n`;
  }
}

function worksheetCellValue(cell: Element, sharedStrings: readonly string[]): string | undefined {
  const saved = firstText(cell, "v");
  const type = cell.getAttribute("t");
  if (type === "inlineStr") return textOf(cell, cell.namespaceURI);
  if (type === "s" && saved !== undefined) return sharedStrings[Number(saved)];
  if (type === "b" && saved !== undefined) return saved === "1" ? "TRUE" : "FALSE";
  return saved;
}

function* worksheetText(rows: readonly Element[], sharedStrings: readonly string[]) {
  for (const row of rows) {
    let preceding = false;
    for (const cell of elements(row, "c")) {
      const value = worksheetCellValue(cell, sharedStrings);
      if (value === undefined || value === "") continue;
      if (preceding) yield "\t";
      const address = cell.getAttribute("r");
      yield address ? `${address}: ${value}` : value;
      preceding = true;
    }
    if (preceding) yield "\n";
  }
}

function worksheetWindow(
  rows: readonly Element[],
  sharedStrings: readonly string[],
  position: WorksheetPosition,
): WorksheetPreview {
  const rowNumbers: number[] = [];
  const values: string[][] = [];
  const precedingRows: number[] = [];
  let rowNumber = 0;
  let lastColumn = 0;
  let nextRow: number | undefined;
  let clipped = false;
  for (const row of rows) {
    rowNumber = Number(row.getAttribute("r")) || rowNumber + 1;
    const capture = rowNumber >= position.row && values.length < TABLE_PREVIEW_ROWS;
    const cells: string[] = [];
    let columnNumber = 0;
    let occupied = false;
    for (const cell of elements(row, "c")) {
      const reference = /^([A-Z]{1,3})[1-9][0-9]*$/u.exec(cell.getAttribute("r") ?? "")?.[1];
      columnNumber = reference === undefined ? columnNumber + 1 :
        Array.from(reference).reduce((number, letter) => number * 26 + letter.charCodeAt(0) - 64, 0);
      const value = worksheetCellValue(cell, sharedStrings);
      if (value === undefined || value === "") continue;
      occupied = true;
      lastColumn = Math.max(lastColumn, columnNumber);
      const index = columnNumber - position.column;
      if (capture && index >= 0 && index < TABLE_PREVIEW_COLUMNS) {
        if (value.length > TABLE_PREVIEW_CELL_CHARS) {
          cells[index] = value.slice(0, TABLE_PREVIEW_CELL_CHARS) + "…";
          clipped = true;
        } else {
          cells[index] = value;
        }
      }
    }
    if (!occupied) continue;
    if (capture) {
      rowNumbers.push(rowNumber);
      values.push(cells);
    } else if (rowNumber < position.row) {
      precedingRows.push(rowNumber);
    } else {
      nextRow ??= rowNumber;
    }
  }
  if (lastColumn === 0) return { status: "empty" };
  if (values.length === 0 || position.column > lastColumn) return { status: "out_of_range" };
  const columnCount = Math.min(TABLE_PREVIEW_COLUMNS, lastColumn - position.column + 1);
  return {
    status: "ok", rowNumbers, rows: values, columnCount, clipped, nextRow,
    previousRow: precedingRows[Math.max(0, precedingRows.length - TABLE_PREVIEW_ROWS)],
    nextColumn: position.column + columnCount <= lastColumn ? position.column + columnCount : undefined,
  };
}

async function mainPart(read: ReadPart, format: OfficeFormat) {
  const mainPath = (await relationships(read, "")).find((rel) => rel.type === "officeDocument")?.path;
  if (mainPath === undefined) throw new Error("missing Office main part");
  const main = await read(mainPath);
  const rootName = format === "docx" ? "document" : format === "xlsx" ? "workbook" : "presentation";
  if (main.localName !== rootName) throw new Error("unexpected Office format");
  return { mainPath, main };
}

function linkedSections(main: Element, links: readonly Relationship[], elementName: string, linkType: string) {
  const byId = new Map(links.map((link) => [link.id, link]));
  return elements(main, elementName).flatMap((element) => {
    const link = byId.get(relationshipId(element));
    return link?.type === linkType ? [{ path: link.path, title: element.getAttribute("name") }] : [];
  });
}

async function officeSection(read: ReadPart, format: OfficeFormat, input: OfficeSectionInput): Promise<OfficeSection> {
  const { mainPath, main } = await mainPart(read, format);
  if (format === "docx") {
    const body = elements(main, "body")[0];
    if (body === undefined) throw new Error("missing document body");
    const blocks = elements(body, "p");
    const sectionCount = Math.max(1, Math.ceil(blocks.length / WORD_PARAGRAPHS_PER_SECTION));
    if (input.section > sectionCount) return { status: "section_out_of_range", section_count: sectionCount };
    const start = (input.section - 1) * WORD_PARAGRAPHS_PER_SECTION;
    const end = Math.min(start + WORD_PARAGRAPHS_PER_SECTION, blocks.length);
    return textWindow(paragraphs(body, main.namespaceURI, blocks.slice(start, end)), input,
      end === 0 ? "正文" : `第 ${start + 1}–${end} 段`, sectionCount);
  }

  const links = await relationships(read, mainPath);
  const parts = format === "xlsx" ? linkedSections(main, links, "sheet", "worksheet") : linkedSections(main, links, "sldId", "slide");
  const selected = parts[input.section - 1];
  if (selected === undefined) return { status: "section_out_of_range", section_count: parts.length };
  const part = await read(selected.path);
  if (format === "pptx") {
    const drawingNS = main.namespaceURI === "http://purl.oclc.org/ooxml/presentationml/main"
      ? "http://purl.oclc.org/ooxml/drawingml/main" : "http://schemas.openxmlformats.org/drawingml/2006/main";
    return textWindow(paragraphs(part, drawingNS), input, `第 ${input.section} 张幻灯片`, parts.length);
  }
  const sharedPath = links.find((link) => link.type === "sharedStrings")?.path;
  const shared = sharedPath === undefined ? undefined : await read(sharedPath);
  const strings = shared === undefined ? [] : elements(shared, "si").map((cell) => textOf(cell, shared.namespaceURI));
  const rows = elements(part, "row");
  const title = selected.title || `工作表 ${input.section}`;
  if (input.worksheet !== undefined) {
    return { status: "ok", title, section_count: parts.length, content: "",
      worksheet: worksheetWindow(rows, strings, input.worksheet) };
  }
  return textWindow(worksheetText(rows, strings), input, title, parts.length);
}

async function officePackage(zip: ZipFile) {
  if (zip.entryCount > MAX_ENTRIES) throw new OfficeSizeError();
  const entries = new Map<string, Entry>();
  for await (const entry of zip.eachEntry()) entries.set(entry.fileName, entry);
  async function stream(path: string, maxBytes: number) {
    const entry = entries.get(path);
    if (entry === undefined) throw new Error("Office part missing");
    if (entry.uncompressedSize > maxBytes) throw new OfficeSizeError();
    return await zip.openReadStreamPromise(entry) as Readable;
  }
  let remaining = MAX_XML_BYTES;
  return {
    stream,
    async read(path: string) {
      const buffers: Buffer[] = [];
      for await (const chunk of await stream(path, remaining) as AsyncIterable<Buffer>) {
        remaining -= chunk.length;
        buffers.push(chunk);
      }
      return parseXml(Buffer.concat(buffers));
    },
  };
}

function officeArchive(file: Buffer | PrivatePdfRangeSource, signal?: AbortSignal): Promise<ZipFile> {
  if (Buffer.isBuffer(file)) return fromBufferPromise(file, { autoClose: false });
  const source = file;
  class PackageRanges extends RandomAccessReader {
    override _readStreamForRange(start: number, end: number): Readable {
      return Readable.from((function* () {
        for (let offset = start; offset < end; offset += 64 * 1024) {
          signal?.throwIfAborted();
          yield Buffer.from(source.read(offset, Math.min(end, offset + 64 * 1024)));
        }
      })(), { objectMode: false });
    }
  }
  return fromRandomAccessReaderPromise(new PackageRanges(), file.byte_length, { autoClose: false });
}

function isCompoundOffice(file: Buffer | PrivatePdfRangeSource): boolean {
  if (Buffer.isBuffer(file)) return file.subarray(0, COMPOUND_DOCUMENT_SIGNATURE.length).equals(COMPOUND_DOCUMENT_SIGNATURE);
  return file.byte_length >= COMPOUND_DOCUMENT_SIGNATURE.length &&
    Buffer.from(file.read(0, COMPOUND_DOCUMENT_SIGNATURE.length)).equals(COMPOUND_DOCUMENT_SIGNATURE);
}

export const readPrivateOfficeSection: ReadPrivateOfficeSection = async (bytes, format, input, signal) => {
  try {
    if (isCompoundOffice(bytes)) return { status: "protected_or_legacy" };
    const zip = await officeArchive(bytes, signal);
    try {
      const { read } = await officePackage(zip);
      return await officeSection(read, format, input);
    } finally {
      zip.close();
    }
  } catch (error) {
    signal?.throwIfAborted();
    return { status: error instanceof OfficeSizeError ? "office_too_large" : "invalid_office" };
  }
};

export const readPrivateWorkbookWindow: ReadPrivateWorkbookWindow = async (file, section, position, signal) => {
  try {
    if (isCompoundOffice(file)) return { status: "protected_or_legacy" };
    const zip = await officeArchive(file, signal);
    try {
      const { read, stream } = await officePackage(zip);
      const { mainPath, main } = await mainPart(read, "xlsx");
      if (main.namespaceURI === null) throw new Error("missing workbook namespace");
      const links = await relationships(read, mainPath);
      const sheets = linkedSections(main, links, "sheet", "worksheet");
      const sheet = sheets[section - 1];
      if (sheet === undefined) return { status: "section_out_of_range", section_count: sheets.length };
      const shared = links.find((link) => link.type === "sharedStrings")?.path;
      const worksheet = await streamWorksheetWindow(await stream(sheet.path, MAX_WORKSHEET_XML_BYTES),
        shared === undefined ? undefined : () => stream(shared, MAX_WORKSHEET_XML_BYTES), main.namespaceURI, position, signal);
      return { status: "ok", title: sheet.title || `工作表 ${section}`, section_count: sheets.length, content: "", worksheet };
    } finally {
      zip.close();
    }
  } catch (error) {
    signal?.throwIfAborted();
    return { status: error instanceof OfficeSizeError ? "office_too_large" : "invalid_office" };
  }
};
