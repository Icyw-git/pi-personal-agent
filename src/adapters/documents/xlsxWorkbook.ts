import type { RenderPrivateWorkbook } from "../../ports/privateWorkbookWriter.js";

export const renderPrivateWorkbook: RenderPrivateWorkbook = async (sheets, signal) => {
  signal?.throwIfAborted();
  const { default: writeXlsxFile } = await import("write-excel-file/node");
  signal?.throwIfAborted();
  return writeXlsxFile(sheets.map(({ name, rows, header_row }) => ({
    sheet: name,
    ...(header_row ? { stickyRowsCount: 1 } : {}),
    data: rows.map((row, index) => row.map((value) => {
      if (value === null || index !== 0 || !header_row) return value;
      return { value, fontWeight: "bold" as const, backgroundColor: "#EDE7F0" };
    })),
  }))).toBuffer();
};
