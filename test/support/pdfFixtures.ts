import { deflateSync } from "node:zlib";

/** One cover page, one text page and one raster-only page. */
export function syntheticPdf(paddingBytes = 0): string {
  const pageText = ["cover only", "Page two: submit Friday", ""];
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [4 0 R 6 0 R 8 0 R] /Count 3 >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ...pageText.flatMap((text, index) => {
      const content = text === ""
        ? "q 80 0 0 60 40 20 cm /ScanImage Do Q"
        : `BT /F1 12 Tf 20 50 Td (${text}) Tj ET`;
      const image = text === "" ? "/XObject << /ScanImage 10 0 R >>" : "";
      return [
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 160 100] /Resources << /Font << /F1 3 0 R >> ${image} >> /Contents ${5 + 2 * index} 0 R >>`,
        `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
      ];
    }),
    "<< /Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /ASCIIHexDecode /Length 7 >>\nstream\n226699>\nendstream",
    ...(paddingBytes === 0 ? [] : [`<< /Length ${paddingBytes} >>\nstream\n${"x".repeat(paddingBytes)}\nendstream`]),
  ];
  let pdf = "%PDF-1.4\n";
  const refs = objects.map((object, index) => {
    const offset = String(pdf.length).padStart(10, "0");
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return `${offset} 00000 n \n`;
  });
  return `${pdf}xref\n0 ${refs.length + 1}\n0000000000 65535 f \n${refs.join("")}trailer\n<< /Size ${refs.length + 1} /Root 1 0 R >>\nstartxref\n${pdf.length}\n%%EOF`;
}

/** Compressed pages using a composite font with a known Unicode mapping. */
export function syntheticChineseCidPdf(pages: readonly string[]): Buffer {
  const code = (character: string) => character.charCodeAt(0).toString(16).padStart(4, "0");
  const characters = [...new Set(pages.join(""))];
  const unicodeMap = [
    '/CIDInit /ProcSet findresource begin 12 dict begin begincmap',
    '/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def',
    '/CMapName /SyntheticCN def /CMapType 2 def',
    '1 begincodespacerange <0000> <FFFF> endcodespacerange',
    `${characters.length} beginbfchar`,
    ...characters.map((character) => `<${code(character)}> <${code(character)}>`),
    'endbfchar endcmap CMapName currentdict /CMap defineresource pop end end',
  ].join("\n");
  const stream = (content: string) => {
    const compressed = deflateSync(content);
    return Buffer.concat([
      Buffer.from(`<< /Filter /FlateDecode /Length ${compressed.length} >>\nstream\n`),
      compressed, Buffer.from("\nendstream"),
    ]);
  };
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Kids [${pages.map((_, index) => `${6 + index * 2} 0 R`).join(" ")}] /Count ${pages.length} >>`,
    "<< /Type /Font /Subtype /Type0 /BaseFont /SyntheticCN /Encoding /Identity-H /DescendantFonts [4 0 R] /ToUnicode 5 0 R >>",
    "<< /Type /Font /Subtype /CIDFontType2 /BaseFont /SyntheticCN /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /DW 1000 >>",
    stream(unicodeMap),
    ...pages.flatMap((text, index) => [
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 320 160] /Resources << /Font << /F1 3 0 R >> >> /Contents ${7 + index * 2} 0 R >>`,
      stream(`BT /F1 12 Tf 20 80 Td <${Array.from(text, code).join("")}> Tj ET`),
    ]),
  ];
  const parts = [Buffer.from("%PDF-1.4\n")];
  let offset = parts[0]!.length;
  const refs = objects.map((object, index) => {
    const entry = Buffer.concat([Buffer.from(`${index + 1} 0 obj\n`), Buffer.from(object), Buffer.from("\nendobj\n")]);
    parts.push(entry);
    const start = offset;
    offset += entry.length;
    return `${String(start).padStart(10, "0")} 00000 n \n`;
  });
  parts.push(Buffer.from(
    `xref\n0 ${refs.length + 1}\n0000000000 65535 f \n${refs.join("")}trailer\n<< /Size ${refs.length + 1} /Root 1 0 R >>\nstartxref\n${offset}\n%%EOF`,
  ));
  return Buffer.concat(parts);
}
