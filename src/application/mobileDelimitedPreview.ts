import { extname } from "node:path";
import { setImmediate } from "node:timers/promises";
import { TextDecoder } from "node:util";
import { AppError } from "../contracts/errors.js";
import {
  TABLE_PREVIEW_ROWS as ROWS_PER_PAGE,
  TABLE_PREVIEW_COLUMNS as COLUMNS_PER_PAGE,
  TABLE_PREVIEW_CELL_CHARS as CELL_PREVIEW_CHARS,
  type TablePreviewWindow,
} from "../contracts/tablePreview.js";
import type { PrivatePdfRangeSource } from "../ports/privatePdfReader.js";
import { privateTextEncoding } from "./privateTextWindow.js";

type Delimiter = "," | "\t";
const PREVIEW_READ_BYTES = 64 * 1024;

export interface DelimitedPreviewPosition {
  readonly row: number;
  readonly column: number;
  readonly row_count?: number | undefined;
  readonly column_count?: number | undefined;
  readonly header: boolean;
  readonly encoding: "auto" | "gb18030";
}

export type DelimitedPreview =
  | (TablePreviewWindow & {
      readonly status: "ok";
      readonly header: readonly string[] | undefined;
      readonly firstRow: number;
    })
  | { readonly status: "empty" | "invalid_encoding" | "invalid_table" | "out_of_range" };

export function delimitedSeparator(name: string, mimeType: string): Delimiter | undefined {
  const extension = extname(name).toLowerCase();
  if (extension === ".tsv" || mimeType === "text/tab-separated-values") return "\t";
  if (extension === ".csv" || mimeType === "text/csv") return ",";
  return undefined;
}

export function delimitedPreviewPosition(query: URLSearchParams): DelimitedPreviewPosition {
  const keys = new Set(["row", "column", "header", "encoding"]);
  for (const key of query.keys()) {
    if (!keys.has(key) || query.getAll(key).length !== 1) throw new AppError("invalid_request");
  }
  const position = (key: string) => {
    const raw = query.get(key);
    if (raw === null) return 1;
    const number = Number(raw);
    if (!/^[1-9][0-9]*$/u.test(raw) || !Number.isSafeInteger(number)) throw new AppError("invalid_request");
    return number;
  };
  const header = query.get("header");
  const encoding = query.get("encoding");
  if (header !== null && header !== "1") throw new AppError("invalid_request");
  if (encoding !== null && encoding !== "gb18030") throw new AppError("invalid_request");
  return { row: position("row"), column: position("column"), header: header === "1", encoding: encoding ?? "auto" };
}

function tableDecoder(bytes: Uint8Array, encoding: DelimitedPreviewPosition["encoding"]): TextDecoder {
  return new TextDecoder(encoding === "auto" ? privateTextEncoding(bytes) : encoding, { fatal: true });
}

export async function readDelimitedPreview(
  input: Uint8Array | PrivatePdfRangeSource,
  separator: Delimiter,
  position: DelimitedPreviewPosition,
  signal?: AbortSignal,
): Promise<DelimitedPreview> {
  const length = input instanceof Uint8Array ? input.byteLength : input.byte_length;
  const firstRow = Math.max(position.row, position.header ? 2 : 1);
  const rowsPerPage = position.row_count ?? ROWS_PER_PAGE;
  const columnsPerPage = position.column_count ?? COLUMNS_PER_PAGE;
  const rows: string[][] = [];
  let header: string[] | undefined;
  let maxColumns = 0;
  let row = 1;
  let column = 1;
  let cells: string[] = [];
  let value = "";
  let field: "start" | "plain" | "quoted" | "after_quote" = "start";
  let skipLineFeed = false;
  let rowOpen = false;
  let clipped = false;
  const isHeader = () => position.header && row === 1;
  const capture = () => isHeader() || row >= firstRow;
  const captureCell = () => capture() && column >= position.column && column - position.column < columnsPerPage;
  const append = (character: string) => {
    if (value.length <= CELL_PREVIEW_CHARS && captureCell()) value += character;
  };
  const finishCell = () => {
    if (captureCell()) {
      if (value.length > CELL_PREVIEW_CHARS) {
        clipped = true;
        cells.push(value.slice(0, CELL_PREVIEW_CHARS) + "…");
      } else {
        cells.push(value);
      }
    }
    value = "";
  };
  const finishRow = () => {
    if (capture()) {
      maxColumns = Math.max(maxColumns, column);
      if (isHeader()) header = cells;
      else rows.push(cells);
    }
    cells = [];
    column = 1;
    rowOpen = false;
    row++;
  };
  const result = (nextRow?: number): DelimitedPreview => {
    if (row === 1) return { status: "empty" };
    if ((rows.length === 0 && (header === undefined || firstRow > 2)) || maxColumns < position.column) {
      return { status: "out_of_range" };
    }
    return {
      status: "ok", header, rows, firstRow, nextRow, clipped,
      columnCount: Math.min(columnsPerPage, maxColumns - position.column + 1),
      nextColumn: maxColumns - position.column >= columnsPerPage ? position.column + columnsPerPage : undefined,
    };
  };

  let decoder: TextDecoder | undefined;
  for (let offset = 0; offset < length;) {
    signal?.throwIfAborted();
    const end = input instanceof Uint8Array ? length : Math.min(length, offset + PREVIEW_READ_BYTES);
    const bytes = input instanceof Uint8Array ? input : input.read(offset, end);
    decoder ??= tableDecoder(bytes, position.encoding);
    let text: string;
    try {
      text = decoder.decode(bytes, { stream: end < length });
    } catch {
      return { status: "invalid_encoding" };
    }
    for (let index = 0; index < text.length; index++) {
      const character = text[index]!;
      if (skipLineFeed) {
        skipLineFeed = false;
        if (character === "\n") continue;
      }
      if (rows.length === rowsPerPage) return result(row);
      rowOpen = true;
      if (field === "quoted") {
        if (character === '"') field = "after_quote";
        else append(character);
        continue;
      }
      const atFieldEnd = character === separator || character === "\r" || character === "\n";
      if (field === "after_quote" && !atFieldEnd) {
        if (character !== '"') return { status: "invalid_table" };
        append('"');
        field = "quoted";
        continue;
      }
      if (atFieldEnd) {
        finishCell();
        field = "start";
        if (character === separator) column++;
        else {
          finishRow();
          skipLineFeed = character === "\r";
        }
      } else if (field === "start" && character === '"') {
        field = "quoted";
      } else {
        field = "plain";
        append(character);
      }
    }
    offset = end;
    if (offset < length) await setImmediate(undefined, { signal });
  }
  if (field === "quoted") return { status: "invalid_table" };
  if (rowOpen) {
    finishCell();
    finishRow();
  }
  return result();
}

export function previousDelimitedRow(position: DelimitedPreviewPosition): number | undefined {
  const firstDataRow = position.header ? 2 : 1;
  return position.row <= firstDataRow ? undefined : Math.max(firstDataRow, position.row - ROWS_PER_PAGE);
}
