import { AppError } from "../../contracts/errors.js";
import type { RenderPrivateReport } from "../../ports/privateReportWriter.js";

const MAX_PARAGRAPHS = 4_000;

export const renderPrivateDocxReport: RenderPrivateReport = async ({ title, text, signal }) => {
  signal?.throwIfAborted();
  const lines = text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/gu, "")
    .split(/\r\n|[\r\n]/u, MAX_PARAGRAPHS + 1);
  if (lines.length > MAX_PARAGRAPHS) {
    throw new AppError("payload_too_large", "文档段落太多，请分开生成");
  }
  const { Document, HeadingLevel, Packer, Paragraph } = await import("docx");
  signal?.throwIfAborted();
  const mainHeading = /^#\s+(.+)$/u.exec(lines[0] ?? "")?.[1]?.trim();
  const documentTitle = mainHeading || title;
  const headings = [HeadingLevel.HEADING_1, HeadingLevel.HEADING_2, HeadingLevel.HEADING_3] as const;
  const children = [
    new Paragraph({ text: documentTitle, heading: HeadingLevel.TITLE }),
    ...lines.slice(mainHeading ? 1 : 0).map((line) => {
      const heading = /^(#{1,3})\s+(.+)$/u.exec(line);
      if (heading) {
        const level = heading[1]?.length ?? 1;
        return new Paragraph({ text: heading[2] ?? "", heading: headings[level - 1] ?? HeadingLevel.HEADING_1 });
      }
      const bullet = /^[-*]\s+(.+)$/u.exec(line)?.[1];
      if (bullet !== undefined) return new Paragraph({ text: bullet, bullet: { level: 0 } });
      return new Paragraph(line);
    }),
  ];
  const file = new Document({
    title: documentTitle,
    creator: "Pi Workbench",
    sections: [{ children }],
  });
  return Packer.toBuffer(file);
};
