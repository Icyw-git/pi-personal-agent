import type { RenderPrivatePresentation } from "../../ports/privatePresentationWriter.js";

type PresentationDocument = InstanceType<typeof import("pptxgenjs").default>;

const ACCENT = "7C3AED";
const INK = "231C2A";
const MUTED = "675E70";
const PAPER = "FBF8FD";
const HEADER = "EDE7F0";

export const renderPrivatePresentation: RenderPrivatePresentation = async (slides, signal) => {
  signal?.throwIfAborted();
  const module = await import("pptxgenjs");
  const PptxGenJSConstructor = (
    "default" in module ? module.default : module
  ) as unknown as new () => PresentationDocument;
  const presentation = new PptxGenJSConstructor();
  presentation.layout = "LAYOUT_WIDE";
  presentation.author = "Pi";
  presentation.company = "Pi Workbench";
  presentation.subject = "Pi generated private presentation";
  presentation.title = slides[0]?.title ?? "Pi presentation";
  presentation.theme = {
    headFontFace: "Aptos Display",
    bodyFontFace: "Aptos",
  };

  for (const spec of slides) {
    signal?.throwIfAborted();
    const slide = presentation.addSlide();
    slide.background = { color: PAPER };
    if (spec.layout === "title") {
      slide.addShape(presentation.ShapeType.rect, {
        x: 0,
        y: 0,
        w: 13.333,
        h: 0.16,
        fill: { color: ACCENT },
        line: { color: ACCENT },
      });
      slide.addText(spec.title, {
        x: 0.75,
        y: 2.05,
        w: 11.83,
        h: 1.25,
        fontFace: "Aptos Display",
        fontSize: 34,
        bold: true,
        color: INK,
        margin: 0,
        breakLine: false,
        valign: "middle",
      });
      if (spec.body !== undefined && spec.body.length > 0) {
        slide.addText(spec.body.join("\n"), {
          x: 0.95,
          y: 3.55,
          w: 11.4,
          h: 1.4,
          fontSize: 19,
          color: MUTED,
          margin: 0,
          breakLine: false,
          valign: "top",
        });
      }
    } else {
      slide.addShape(presentation.ShapeType.rect, {
        x: 0,
        y: 0,
        w: 13.333,
        h: 1.15,
        fill: { color: HEADER },
        line: { color: HEADER },
      });
      slide.addShape(presentation.ShapeType.rect, {
        x: 0,
        y: 0,
        w: 0.14,
        h: 1.15,
        fill: { color: ACCENT },
        line: { color: ACCENT },
      });
      slide.addText(spec.title, {
        x: 0.72,
        y: 0.2,
        w: 11.8,
        h: 0.66,
        fontFace: "Aptos Display",
        fontSize: 25,
        bold: true,
        color: INK,
        margin: 0,
        breakLine: false,
        valign: "middle",
      });
      if (spec.body !== undefined && spec.body.length > 0) {
        slide.addText(spec.body.join("\n"), {
          x: 0.82,
          y: 1.55,
          w: 11.65,
          h: 5.25,
          fontSize: 18,
          color: INK,
          breakLine: false,
          margin: 0.08,
          valign: "top",
          paraSpaceAfter: 12,
        });
      }
    }
    if (spec.notes !== undefined) slide.addNotes(spec.notes);
  }

  signal?.throwIfAborted();
  const output = await presentation.write({
    outputType: "nodebuffer",
    compression: true,
  });
  signal?.throwIfAborted();
  return Buffer.from(output as Uint8Array);
};
