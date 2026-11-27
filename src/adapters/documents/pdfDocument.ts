import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { PDFPageProxy } from "pdfjs-dist/types/src/display/api.js";
import { AppError } from "../../contracts/errors.js";
import type { PrivatePdfInput, PrivatePdfPreview, PrivatePdfResult, ReadPrivatePdfPage } from "../../ports/privatePdfReader.js";

const MAX_PREVIEW_EDGE = 1600;
type PdfRenderCanvas = Parameters<PDFPageProxy["render"]>[0]["canvas"];

async function withPdfPage<T extends object>(
  data: PrivatePdfInput,
  pageNumber: number,
  read: (page: PDFPageProxy) => T | Promise<T>,
): Promise<PrivatePdfResult<T>> {
  const { getDocument, PasswordException, PDFDataRangeTransport, VerbosityLevel } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const assets = dirname(fileURLToPath(import.meta.resolve("pdfjs-dist/package.json")));
  let rangeFailure: AppError | undefined;
  class LocalRanges extends PDFDataRangeTransport {
    constructor(private readonly source: Exclude<PrivatePdfInput, Uint8Array>) {
      super(source.byte_length, source.read(0, Math.min(source.byte_length, 64 * 1024)), true);
    }

    override requestDataRange(begin: number, end: number): void {
      let bytes: Uint8Array;
      try {
        bytes = this.source.read(begin, end);
      } catch {
        rangeFailure ??= new AppError("precondition_failed", "PDF 文件当前不可读");
        // The transport has no read-error callback. Let PDF.js finish the pending read before teardown.
        bytes = new Uint8Array(end - begin);
      }
      this.onDataRange(begin, bytes);
    }
  }
  const task = getDocument({
    ...(data instanceof Uint8Array
      ? { data }
      : { range: new LocalRanges(data), disableAutoFetch: true, disableStream: true }),
    cMapUrl: join(assets, "cmaps") + "/",
    standardFontDataUrl: join(assets, "standard_fonts") + "/",
    useWorkerFetch: false,
    useSystemFonts: false,
    useWasm: false,
    canvasMaxAreaInBytes: 16 * 1024 * 1024,
    stopAtErrors: true,
    verbosity: VerbosityLevel.ERRORS,
  });

  try {
    const document = await task.promise;
    if (rangeFailure !== undefined) throw rangeFailure;
    const pageCount = document.numPages;
    if (pageNumber > pageCount) return { status: "page_out_of_range", page_count: pageCount };

    const result = await read(await document.getPage(pageNumber));
    if (rangeFailure !== undefined) throw rangeFailure;
    return { status: "ok", page_count: pageCount, ...result };
  } catch (error) {
    if (rangeFailure !== undefined) throw rangeFailure;
    if (error instanceof AppError) throw error;
    return { status: error instanceof PasswordException ? "password_required" : "invalid_pdf" };
  } finally {
    await task.destroy();
  }
}

export const readPrivatePdfPage: ReadPrivatePdfPage = (data, pageNumber) =>
  withPdfPage(data, pageNumber, async (page) => {
    const { items } = await page.getTextContent();
    const text = items
      .map((item) => "str" in item ? item.str + (item.hasEOL ? "\n" : " ") : "")
      .join("")
      .trim();
    return { text };
  });

export const privatePdfPreview: PrivatePdfPreview = {
  inspect: (data, pageNumber) => withPdfPage(data, pageNumber, () => ({})),
  render: (data, pageNumber) => withPdfPage(data, pageNumber, async (page) => {
    const { createCanvas } = await import("@napi-rs/canvas");
    const natural = page.getViewport({ scale: 1 });
    const scale = Math.min(2, MAX_PREVIEW_EDGE / Math.max(natural.width, natural.height));
    const viewport = page.getViewport({ scale });
    const width = Math.max(1, Math.ceil(viewport.width));
    const height = Math.max(1, Math.ceil(viewport.height));
    const canvas = createCanvas(width, height);
    await page.render({
      // PDF.js accepts its native Node canvas at runtime but declares a DOM canvas.
      canvas: canvas as unknown as PdfRenderCanvas,
      viewport,
      background: "#ffffff",
    }).promise;
    return { png: await canvas.encode("png") };
  }),
};
