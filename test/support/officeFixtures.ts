import { crc32, deflateRawSync } from "node:zlib";
import { syntheticPdf } from "./pdfFixtures.js";

function officeZip(parts: Record<string, string | Uint8Array>, compressionLevel = 6): Buffer<ArrayBuffer> {
  const local: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  let directoryLength = 0;
  for (const [path, content] of Object.entries(parts)) {
    const name = Buffer.from(path);
    const bytes = typeof content === "string" ? Buffer.from(content) : content;
    const checksum = crc32(bytes);
    const compressed = deflateRawSync(bytes, { level: compressionLevel });

    const file = Buffer.alloc(30);
    file.writeUInt32LE(0x04034b50);
    file.writeUInt16LE(20, 4);
    file.writeUInt16LE(8, 8);
    file.writeUInt32LE(checksum, 14);
    file.writeUInt32LE(compressed.length, 18);
    file.writeUInt32LE(bytes.length, 22);
    file.writeUInt16LE(name.length, 26);

    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50);
    entry.writeUInt16LE(20, 4);
    entry.writeUInt16LE(20, 6);
    entry.writeUInt16LE(8, 10);
    entry.writeUInt32LE(checksum, 16);
    entry.writeUInt32LE(compressed.length, 20);
    entry.writeUInt32LE(bytes.length, 24);
    entry.writeUInt16LE(name.length, 28);
    entry.writeUInt32LE(offset, 42);

    local.push(file, name, compressed);
    central.push(entry, name);
    offset += file.length + name.length + compressed.length;
    directoryLength += entry.length + name.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(central.length / 2, 8);
  end.writeUInt16LE(central.length / 2, 10);
  end.writeUInt32LE(directoryLength, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, ...central, end]);
}

export function syntheticDocumentArchive(): Buffer {
  return officeZip({
    "notes/readme.md": "# Synthetic archive\n",
    "data/rows.csv": "name,value\nalpha,1\n",
    "../secret.txt": "must-not-list",
    "report/summary.pdf": syntheticPdf(),
    "report/draft.docx": syntheticDocx(),
    "report/budget.xlsx": syntheticXlsx(),
  });
}

const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const PKG = "http://schemas.openxmlformats.org/package/2006/relationships";
const rootRelationships = (part: string) =>
  `<Relationships xmlns="${PKG}"><Relationship Id="main" Type="${REL}/officeDocument" Target="${part}"/></Relationships>`;

export function syntheticDocx(extraBytes = 0) {
  const paragraphs = Array.from({ length: 20 }, (_, index) => `<w:p><w:r><w:t>Filler ${index + 1}</w:t></w:r></w:p>`).join("");
  return officeZip({
    "_rels/.rels": rootRelationships("word/document.xml"),
    "word/document.xml": `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${paragraphs}<w:p><w:r><w:t>DOCX-CANARY 第 21 段 &lt;草稿&gt;</w:t></w:r></w:p></w:body></w:document>`,
    ...(extraBytes > 0 ? { "word/media/fixture.bin": "x".repeat(extraBytes) } : {}),
  }, extraBytes > 0 ? 0 : 6);
}

export function syntheticXlsx() {
  const main = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
  const listRows = Array.from({ length: 30 }, (_, index) => {
    const number = index + 2;
    return `<row r="${number}"><c r="A${number}"><v>${number}</v></c></row>`;
  }).join("");
  return officeZip({
    "_rels/.rels": rootRelationships("xl/workbook.xml"),
    "xl/workbook.xml": `<workbook xmlns="${main}" xmlns:r="${REL}"><sheets><sheet name="目录" r:id="first"/><sheet name="预算" r:id="second"/></sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": `<Relationships xmlns="${PKG}"><Relationship Id="second" Type="${REL}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="first" Type="${REL}/worksheet" Target="worksheets/sheet2.xml"/><Relationship Id="strings" Type="${REL}/sharedStrings" Target="sharedStrings.xml"/></Relationships>`,
    "xl/worksheets/sheet1.xml": `<worksheet xmlns="${main}"><sheetData><row r="4"><c r="B4" t="s"><v>0</v></c><c r="D4"><f>SUM(D1:D3)</f><v>150</v></c></row><row r="5"><c r="B5" t="inlineStr"><is><t>支出</t></is></c><c r="D5"><v>-25</v></c></row></sheetData></worksheet>`,
    "xl/worksheets/sheet2.xml": `<worksheet xmlns="${main}"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Workbook contents</t></is></c></row>${listRows}<row r="80"><c r="AA80" t="inlineStr"><is><t>&lt;script&gt;一项补充&lt;/script&gt;</t></is></c></row></sheetData></worksheet>`,
    "xl/sharedStrings.xml": `<sst xmlns="${main}"><si><r><t>XLSX-CANARY </t></r><r><t>总计</t></r></si></sst>`,
  });
}

export function syntheticLargeXlsx() {
  const main = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
  const longValue = "x".repeat(32_000);
  const rows = Array.from({ length: 400 }, (_, index) => {
    const row = index + 1;
    return `<row r="${row}"><c r="A${row}" t="inlineStr"><is><t>${longValue}</t></is></c></row>`;
  }).join("");
  return officeZip({
    "_rels/.rels": rootRelationships("xl/workbook.xml"),
    "xl/workbook.xml": `<workbook xmlns="${main}" xmlns:r="${REL}"><sheets><sheet name="封面" r:id="first"/><sheet name="预算" r:id="large"/></sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": `<Relationships xmlns="${PKG}"><Relationship Id="large" Type="${REL}/worksheet" Target="worksheets/large.xml"/><Relationship Id="first" Type="${REL}/worksheet" Target="worksheets/first.xml"/><Relationship Id="strings" Type="${REL}/sharedStrings" Target="sharedStrings.xml"/></Relationships>`,
    "xl/worksheets/first.xml": `<worksheet xmlns="${main}"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>COVER-CANARY</t></is></c></row></sheetData></worksheet>`,
    "xl/worksheets/large.xml": `<worksheet xmlns="${main}"><sheetData>${rows}<row r="20000"><c r="A20000" t="inlineStr"><is><t>OUTSIDE-WINDOW-CANARY</t></is></c><c r="AA20000" t="s"><v>1</v></c><c r="AC20000"><f>SUM(AC1:AC4)</f><v>150</v></c></row><row r="20010"><c r="AB20010" t="b"><v>1</v></c><c r="AZ20010" t="inlineStr"><is><t>远处的列</t></is></c></row></sheetData></worksheet>`,
    "xl/sharedStrings.xml": `<sst xmlns="${main}"><si><t>UNSELECTED-STRING-CANARY</t></si><si><r><t>预算 </t></r><r><t>&lt;批次&gt;</t></r></si></sst>`,
  }, 0);
}

export function syntheticPptx() {
  const main = "http://schemas.openxmlformats.org/presentationml/2006/main";
  const drawing = "http://schemas.openxmlformats.org/drawingml/2006/main";
  const slide = (text: string) => `<p:sld xmlns:p="${main}" xmlns:a="${drawing}"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>${text}</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`;
  return officeZip({
    "_rels/.rels": rootRelationships("ppt/presentation.xml"),
    "ppt/presentation.xml": `<p:presentation xmlns:p="${main}" xmlns:r="${REL}"><p:sldIdLst><p:sldId id="256" r:id="first"/><p:sldId id="257" r:id="second"/></p:sldIdLst></p:presentation>`,
    "ppt/_rels/presentation.xml.rels": `<Relationships xmlns="${PKG}"><Relationship Id="first" Type="${REL}/slide" Target="slides/slide2.xml"/><Relationship Id="second" Type="${REL}/slide" Target="slides/slide1.xml"/><Relationship Id="link" Type="${REL}/hyperlink" TargetMode="External" Target="https://assets.example.test/"/></Relationships>`,
    "ppt/slides/slide1.xml": slide("PPTX-CANARY 项目计划"),
    "ppt/slides/slide2.xml": slide("Cover"),
  });
}
