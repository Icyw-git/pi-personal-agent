import { setImmediate } from "node:timers/promises";
import { AppError } from "../../contracts/errors.js";
import type { RenderPrivateReport } from "../../ports/privateReportWriter.js";

const PAGE_WIDTH = 595;
const PAGE_HEIGHT = 842;
const MARGIN = 52;
const LINE_WIDTH = PAGE_WIDTH - MARGIN * 2;
const BODY_BOTTOM = PAGE_HEIGHT - 76;
const LINE_HEIGHT = 21;
const MAX_PAGES = 64;
// On Windows this face embeds a searchable CJK font within the file output budget.
const FONT = '"SimHei", "Noto Sans CJK SC", "Noto Sans SC", sans-serif';
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

function* wrapLine(text: string, widthOf: (line: string) => number): Generator<string> {
  let line = "";
  for (const { segment } of graphemes.segment(text)) {
    if (line.length > 0 && widthOf(line + segment) > LINE_WIDTH) {
      const space = line.trim().includes(" ") ? line.lastIndexOf(" ") : -1;
      if (space > line.length / 2) {
        yield line.slice(0, space).trimEnd();
        line = line.slice(space + 1);
      } else {
        yield line.trimEnd();
        line = "";
      }
    }
    line += segment;
  }
  yield line.trimEnd();
}

export const renderPrivatePdfReport: RenderPrivateReport = async ({ title, text, signal }) => {
  signal?.throwIfAborted();
  const { PDFDocument } = await import("@napi-rs/canvas");
  const document = new PDFDocument({ title, creator: "Pi Workbench", compressionLevel: 9 });
  let pageNumber = 0;
  const startPage = () => {
    pageNumber++;
    const page = document.beginPage(PAGE_WIDTH, PAGE_HEIGHT);
    page.textBaseline = "top";
    page.font = `10px ${FONT}`;
    page.textAlign = "right";
    page.fillStyle = "#60565d";
    page.fillText(String(pageNumber), PAGE_WIDTH - MARGIN, PAGE_HEIGHT - 38);
    page.textAlign = "left";
    page.fillStyle = "#252127";
    return page;
  };

  let page = startPage();
  let y = MARGIN;
  const widthOf = (line: string) => page.measureText(line).width;
  page.font = `24px ${FONT}`;
  for (const line of wrapLine(title, widthOf)) {
    page.fillText(line, MARGIN, y);
    y += 32;
  }
  page.fillStyle = "#74385d";
  page.fillRect(MARGIN, y + 3, LINE_WIDTH, 1);
  y += 19;
  page.fillStyle = "#252127";
  page.font = `13px ${FONT}`;

  for (const match of text.matchAll(/([^\r\n]*)(?:\r\n|\r|\n|$)/gu)) {
    if (match[0] === "") break;
    for (const line of wrapLine((match[1] ?? "").replaceAll("\t", "    "), widthOf)) {
      if (y + LINE_HEIGHT > BODY_BOTTOM) {
        document.endPage();
        if (pageNumber >= MAX_PAGES) {
          throw new AppError("payload_too_large", "单份 PDF 最多 64 页，请分开生成");
        }
        await setImmediate(undefined, { signal });
        page = startPage();
        page.font = `13px ${FONT}`;
        y = MARGIN;
      }
      if (line !== "") page.fillText(line, MARGIN, y);
      y += LINE_HEIGHT;
    }
  }
  document.endPage();
  return document.close();
};
