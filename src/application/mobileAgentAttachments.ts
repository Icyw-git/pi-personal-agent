import { Buffer } from "node:buffer";
import { randomUUID } from "node:crypto";
import { extname } from "node:path";
import { setImmediate } from "node:timers/promises";
import { z } from "zod";
import { MAX_EMAIL_ATTACHMENT_BYTES, MAX_EMAIL_ATTACHMENT_TOTAL_BYTES } from "../contracts/action.js";
import type { ObjectRef } from "../contracts/common.js";
import { AppError } from "../contracts/errors.js";
import type { DeviceId } from "../contracts/ids.js";
import {
  MOBILE_AGENT_IMAGE_MIME_TYPES,
  MOBILE_AGENT_MAX_ENCODED_FILE_CHARS,
  MOBILE_AGENT_MAX_FILE_NAME_CHARS,
  MOBILE_AGENT_MAX_FILE_BYTES,
  MOBILE_AGENT_MAX_IMAGE_BYTES,
  MOBILE_AGENT_MAX_OUTPUTS,
  MOBILE_AGENT_MAX_OUTPUT_BYTES,
  type MobileAttachmentSavePreview,
  type MobileAgentFileInput,
  type MobileAgentFileView,
  type MobileAgentImageInput,
  type MobileAgentImageMimeType,
  type MobileAgentImageView,
  type MobileAgentOutputView,
  type MobileAgentOutputInput,
  type MobileAgentPreviewKind,
  type MobileAgentRequestRecord,
} from "../contracts/mobile.js";
import {
  mobileAgentImageSchema,
  mobileAgentStoredFileRefsSchema,
  mobileAgentStoredImageRefsSchema,
  mobileAgentStoredOutputRefsSchema,
  parseInput,
  type PrivateEmailRequestAttachment,
} from "../contracts/schemas.js";
import type { AttachmentInput } from "../domain/action.js";
import { TABLE_PREVIEW_COLUMNS, TABLE_PREVIEW_ROWS } from "../contracts/tablePreview.js";
import type { DomainTransaction } from "../ports/domainStore.js";
import type { LaneToolDefinition, LaneToolImageReceiver } from "../ports/laneRunner.js";
import type { MobileAgentFileOutputSource, MobileAgentRangedFile, SaveLocalAttachment } from "../ports/mobileAgentRequest.js";
import type { PrivateImageGenerator } from "../ports/privateImageGenerator.js";
import type { PrivateArchiveInput, PrivateArchiveReader } from "../ports/privateArchiveReader.js";
import type { PrivateAudioFormat, PrivateAudioTranscriber } from "../ports/privateAudioTranscriber.js";
import type { PrivateVideoSource, ReadPrivateVideoAudio, ReadPrivateVideoFrame } from "../ports/privateVideo.js";
import type { PrivatePdfInput, PrivatePdfPreview, ReadPrivatePdfPage } from "../ports/privatePdfReader.js";
import type { RenderPrivateReport } from "../ports/privateReportWriter.js";
import type { OfficeFormat, OfficeSectionInput, ReadPrivateOfficeSection, ReadPrivateWorkbookWindow } from "../ports/privateOfficeReader.js";
import { MOBILE_UPLOAD_CHUNK_BYTES, MOBILE_UPLOAD_IMAGE_INDEX_BASE, MOBILE_UPLOAD_MAX_BYTES, MOBILE_UPLOAD_STORAGE_BYTES,
  mobileUploadImageMimeType, type MobileUploadRecord } from "../contracts/mobileUploads.js";
import { boundMobileFileUploads, boundMobileImageUploads, fileOutputFromBytes, findBoundMobileImage,
  readMobileUploadRange, uploadRange } from "./mobileUploadSource.js";
import { requireActivePairedDevice } from "../domain/device.js";
import { insertPrivateObject, type ApplicationDeps } from "./support.js";
import { mobileAgentWorkItemIsForgotten } from "./mobileAgentWorkItem.js";
import { limitCellText, readTextWindow } from "./privateTextWindow.js";
import { delimitedSeparator, readDelimitedPreview, type DelimitedPreviewPosition } from "./mobileDelimitedPreview.js";

const MAX_ATTACHMENT_READ_CHARS = 200_000;
const ARCHIVE_TOOL_LIST_COUNT = 40;
const AUDIO_MAX_BYTES = 32 * 1024 * 1024;
const AUDIO_WINDOW_MS = 5 * 60_000;
export const DEFAULT_ATTACHMENT_READ_CHARS = 48_000;
const TEXT_EXTENSIONS = new Set([
  ".c",
  ".cpp",
  ".css",
  ".csv",
  ".go",
  ".h",
  ".hpp",
  ".html",
  ".ics",
  ".java",
  ".js",
  ".json",
  ".jsonl",
  ".log",
  ".md",
  ".markdown",
  ".mjs",
  ".py",
  ".rs",
  ".sql",
  ".svg",
  ".toml",
  ".ts",
  ".tsx",
  ".txt",
  ".tsv",
  ".xml",
  ".yaml",
  ".yml",
]);

const fileNameSchema = z
  .string()
  .min(1)
  .max(MOBILE_AGENT_MAX_FILE_NAME_CHARS)
  .refine(
    (value) =>
      value.trim() === value &&
      !/[\\/\u0000-\u001f\u007f]/u.test(value) &&
      value !== "." &&
      value !== "..",
    "invalid_file_name",
  );

const mimeTypeSchema = z
  .string()
  .min(1)
  .max(160)
  .regex(
    /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/u,
    "invalid_mime_type",
  );

const delimitedReadPositionSchema = z.strictObject({
  row: z.number().int().min(1).default(1).describe("原文件行号，从 1 开始，包含表头所在行。"),
  column: z.number().int().min(1).default(1).describe("起始列，从 1 开始。"),
  row_count: z.number().int().min(1).max(TABLE_PREVIEW_ROWS).optional(),
  column_count: z.number().int().min(1).max(TABLE_PREVIEW_COLUMNS).optional(),
  header: z.boolean().default(false).describe("首行作为独立表头返回。"),
  encoding: z.enum(["auto", "gb18030"]).default("auto"),
});
const { $schema: _tableDialect, ...delimitedReadParameter } = z.toJSONSchema(delimitedReadPositionSchema, { io: "input" });

export const attachmentReadPositionSchema = z.strictObject({
  page: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER).default(1),
  pdf_mode: z.enum(["text", "image"]).default("text").describe("PDF 默认读文字。扫描件或需要看版式时，选择 image 查看一页。"),
  section: z.number().int().min(1).default(1),
  archive_entry: z.number().int().min(1).optional().describe("ZIP 目录中的条目序号。省略时列目录，offset 为已跳过的条目数。指定 PDF 或 Office 条目后，可用 page 或 section 选择位置。"),
  offset: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).default(0),
  byte_offset: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional().describe("文本的原文件字节偏移，支持 UTF-8 和带 BOM 的 UTF-16。随后用 next_byte_offset 继续。与 offset 二选一。"),
  table: delimitedReadPositionSchema.optional().describe("按行列读取 CSV 或 TSV，可与 archive_entry 一起指定 ZIP 内的表格。与文本偏移二选一。"),
  audio_start_ms: z.number().int().min(0).max(2_000_000_000).optional().describe("录音起点，毫秒。默认从头。"),
  audio_duration_ms: z.number().int().min(1).max(AUDIO_WINDOW_MS).optional().describe("转写片段时长，毫秒。默认与最大值均为 300000。"),
  video_time_ms: z.number().int().min(0).max(2_000_000_000).optional().describe("查看视频画面的时间点，毫秒，默认从头。"),
  video_part: z.enum(["frame", "audio"]).optional().describe("视频默认查看画面。需要理解讲话时用 audio，并指定音频起点和时长。"),
  attach_frame: z.boolean().optional().describe("将所选视频画面附到当前答复，默认只查看。"),
  max_chars: z
    .number()
    .int()
    .min(1)
    .max(MAX_ATTACHMENT_READ_CHARS)
    .optional(),
});

export const pdfReadPositionSchema = attachmentReadPositionSchema.pick({
  page: true, pdf_mode: true, offset: true, max_chars: true,
});

const readAttachmentArgumentsSchema = attachmentReadPositionSchema.extend({
  index: z.number().int().min(1),
  row: z.number().int().min(1).max(1_048_576).optional(),
  column: z.number().int().min(1).max(16_384).optional(),
});
const inspectOutputArgumentsSchema = readAttachmentArgumentsSchema.omit({ attach_frame: true }).partial({ index: true });

const writeOutputArgumentsSchema = z.strictObject({
  name: fileNameSchema,
  mime_type: mimeTypeSchema.optional(),
  content: z.string().min(1).max(MOBILE_AGENT_MAX_OUTPUT_BYTES),
});

const attachOutputArgumentsSchema = z.strictObject({
  kind: z.enum(["file", "image"]),
  index: z.number().int().min(1),
  archive_entry: z.number().int().min(1).optional(),
});

const generateImageArgumentsSchema = z.strictObject({
  prompt: z.string().trim().min(1).max(4_000),
  name: fileNameSchema.optional(),
});

function base64ByteLength(value: string): number {
  const padding = value.endsWith("==") ? 2 : value.endsWith("=") ? 1 : 0;
  return Math.floor((value.length * 3) / 4) - padding;
}

function parseToolArguments<T>(
  schema: z.ZodType<T>,
  value: unknown,
): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    throw new AppError("invalid_request", "工具参数无效");
  }
  return parsed.data;
}

function normalizeMimeType(value: string | undefined): string {
  return value === undefined || value.length === 0
    ? "application/octet-stream"
    : value.toLowerCase();
}

export function sanitizeMobileAgentFileName(value: string): string {
  const parsed = fileNameSchema.safeParse(value);
  if (!parsed.success) {
    throw new AppError("invalid_request", "文件名无效");
  }
  return parsed.data;
}

const OFFICE_TYPES = {
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
} as const;

const FILE_MIME_BY_EXTENSION = new Map([
  [".docx", OFFICE_TYPES.docx], [".xlsx", OFFICE_TYPES.xlsx], [".pptx", OFFICE_TYPES.pptx],
  [".zip", "application/zip"],
  [".pdf", "application/pdf"], [".png", "image/png"], [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"], [".webp", "image/webp"], [".txt", "text/plain"],
  [".md", "text/markdown"], [".markdown", "text/markdown"],
  [".csv", "text/csv"], [".tsv", "text/tab-separated-values"], [".json", "application/json"],
  [".mp3", "audio/mpeg"], [".m4a", "audio/mp4"], [".wav", "audio/wav"],
  [".ogg", "audio/ogg"], [".aac", "audio/aac"], [".flac", "audio/flac"], [".mp4", "video/mp4"],
  [".webm", "video/webm"], [".mov", "video/quicktime"], [".m4v", "video/x-m4v"],
]);

export function mobileAgentFileMimeType(name: string): string {
  return FILE_MIME_BY_EXTENSION.get(extname(name).toLowerCase()) ?? "application/octet-stream";
}

export function officeFormat(name: string, mimeType: string): OfficeFormat | undefined {
  for (const format of ["docx", "xlsx", "pptx"] as const) {
    if (mimeType === OFFICE_TYPES[format] ||
        ((mimeType === "application/octet-stream" || mimeType === "application/zip") &&
         extname(name).toLowerCase() === `.${format}`)) {
      return format;
    }
  }
  return undefined;
}

export function mobileAgentOfficeMimeType(name: string, mimeType: string): string | undefined {
  const format = officeFormat(name, mimeType);
  return format === undefined ? undefined : OFFICE_TYPES[format];
}

export function readOfficeAttachment(
  file: MobileAgentFileInput,
  input: OfficeSectionInput,
  read: ReadPrivateOfficeSection | undefined,
) {
  const format = officeFormat(file.name, file.mime_type);
  if (format === undefined || read === undefined) return undefined;
  return read(Buffer.from(file.data, "base64"), format, input);
}

export function mobileAgentPreviewKind(
  name: string,
  mimeType: string,
): MobileAgentPreviewKind {
  if (MOBILE_AGENT_IMAGE_MIME_TYPES.includes(mimeType as MobileAgentImageMimeType)) {
    return "image";
  }
  if (mimeType.startsWith("audio/")) return "audio";
  if (mimeType.startsWith("video/")) return "video";
  if (officeFormat(name, mimeType) !== undefined) return "office";
  if (mimeType === "application/zip" || mimeType === "application/x-zip-compressed" ||
      (mimeType === "application/octet-stream" && extname(name).toLowerCase() === ".zip")) {
    return "archive";
  }
  if (mimeType === "application/pdf" ||
      (mimeType === "application/octet-stream" && extname(name).toLowerCase() === ".pdf")) {
    return "pdf";
  }
  if (
    mimeType.startsWith("text/") ||
    /(?:json|xml|yaml|yml|csv|markdown)/u.test(mimeType) ||
    TEXT_EXTENSIONS.has(extname(name).toLowerCase())
  ) {
    return "text";
  }
  return "download";
}

export function canPreviewMobileArchiveEntry(kind: MobileAgentPreviewKind): boolean {
  return kind === "pdf" || kind === "office" || kind === "text" || kind === "image";
}

export interface AttachmentTextReaders {
  readonly read_pdf_page?: ReadPrivatePdfPage | undefined;
  readonly render_pdf_page?: PrivatePdfPreview["render"] | undefined;
  readonly read_office_section?: ReadPrivateOfficeSection | undefined;
  readonly read_archive?: PrivateArchiveReader | undefined;
  readonly transcribe_audio?: PrivateAudioTranscriber | undefined;
  readonly read_video_frame?: ReadPrivateVideoFrame | undefined;
  readonly read_video_audio?: ReadPrivateVideoAudio | undefined;
}

type AttachmentReadOptions = {
  signal?: AbortSignal | undefined;
  addImage?: LaneToolImageReceiver | undefined;
  recordOutput?: ((output: MobileAgentOutputInput) => void) | undefined;
};

function textWindow(text: string, offset: number, maxChars: number) {
  const end = offset + maxChars;
  const truncated = end < text.length;
  return { content: text.slice(offset, end), truncated, ...(truncated ? { next_offset: end } : {}) };
}

const AUDIO_FORMAT_BY_MIME: ReadonlyMap<string, PrivateAudioFormat> = new Map([
  ["audio/wav", "wav"], ["audio/x-wav", "wav"], ["audio/wave", "wav"],
  ["audio/mpeg", "mp3"], ["audio/mp4", "m4a"], ["audio/x-m4a", "m4a"],
  ["audio/ogg", "ogg"], ["audio/aac", "aac"], ["audio/webm", "webm"], ["audio/flac", "flac"],
]);

export function mobileAgentAudioFormat(mime: string): PrivateAudioFormat | undefined {
  return AUDIO_FORMAT_BY_MIME.get(mime.split(";", 1)[0]?.trim().toLowerCase() ?? "");
}

export async function readAudioAttachment(
  file: { readonly name: string; readonly mime_type: string },
  source: PrivatePdfInput & { verify?(): void },
  position: z.output<typeof attachmentReadPositionSchema>,
  transcribe: PrivateAudioTranscriber | undefined,
  signal?: AbortSignal,
) {
  if (transcribe === undefined) return { status: "transcription_unavailable" };
  const format = mobileAgentAudioFormat(file.mime_type) ?? mobileAgentAudioFormat(mobileAgentFileMimeType(file.name));
  if (format === undefined) return { status: "unsupported", reason: "audio_format" };
  const byteLength = source instanceof Uint8Array ? source.byteLength : source.byte_length;
  if (byteLength > AUDIO_MAX_BYTES) return { status: "audio_too_large", max_bytes: AUDIO_MAX_BYTES };
  const bytes = new Uint8Array(byteLength);
  if (source instanceof Uint8Array) {
    bytes.set(source);
  } else {
    for (let offset = 0; offset < bytes.byteLength; offset += MOBILE_UPLOAD_CHUNK_BYTES) {
      signal?.throwIfAborted();
      const end = Math.min(offset + MOBILE_UPLOAD_CHUNK_BYTES, bytes.byteLength);
      bytes.set(source.read(offset, end), offset);
    }
  }
  signal?.throwIfAborted();
  source.verify?.();
  const start_ms = position.audio_start_ms ?? 0;
  const duration_ms = position.audio_duration_ms ?? AUDIO_WINDOW_MS;
  const text = await transcribe({ bytes, format, start_ms, duration_ms }, signal);
  signal?.throwIfAborted();
  source.verify?.();
  return { status: text.length === 0 ? "no_speech" : "ok", mode: "transcript", start_ms, duration_ms,
    ...textWindow(text, position.offset, position.max_chars ?? DEFAULT_ATTACHMENT_READ_CHARS) };
}

export async function readVideoAttachment(
  file: { readonly name: string; readonly mime_type: string },
  source: PrivatePdfInput & { verify?(): void },
  position: z.output<typeof attachmentReadPositionSchema>,
  readers: AttachmentTextReaders,
  { signal, addImage, recordOutput }: AttachmentReadOptions,
) {
  const mime = file.mime_type === "application/octet-stream" ? mobileAgentFileMimeType(file.name) : file.mime_type;
  const container = mime === "video/webm" ? "matroska"
    : ["video/mp4", "video/quicktime", "video/x-m4v"].includes(mime) ? "mov" : undefined;
  if (container === undefined) return { status: "unsupported", reason: "video_format" };
  const range = source instanceof Uint8Array
    ? { byte_length: source.byteLength, read: (begin: number, end: number) => source.subarray(begin, end) }
    : source;
  if (range.byte_length > MOBILE_UPLOAD_MAX_BYTES) {
    return { status: "video_too_large", max_bytes: MOBILE_UPLOAD_MAX_BYTES };
  }
  const video: PrivateVideoSource = {
    byte_length: range.byte_length,
    read: (begin, end) => range.read(begin, end),
    container,
  };
  const verify = () => {
    signal?.throwIfAborted();
    source.verify?.();
  };
  if (position.video_part === "audio") {
    const { read_video_audio, transcribe_audio } = readers;
    if (read_video_audio === undefined || transcribe_audio === undefined) return { status: "transcription_unavailable" };
    const start_ms = position.audio_start_ms ?? 0;
    const duration_ms = position.audio_duration_ms ?? AUDIO_WINDOW_MS;
    verify();
    const audio = await read_video_audio({ ...video, start_ms, duration_ms }, signal);
    verify();
    if (audio.status !== "ok") return { status: audio.status, start_ms, duration_ms };
    const text = await transcribe_audio({ bytes: audio.wav, format: "wav", start_ms: 0, duration_ms }, signal);
    verify();
    return { status: text.length === 0 ? "no_speech" : "ok", mode: "video_transcript", start_ms, duration_ms,
      ...textWindow(text, position.offset, position.max_chars ?? DEFAULT_ATTACHMENT_READ_CHARS) };
  }

  if (readers.read_video_frame === undefined) return { status: "video_decoder_unavailable" };
  const attach = position.attach_frame === true ? recordOutput : undefined;
  if (position.attach_frame && attach === undefined) return { status: "attachment_unavailable" };
  if (attach === undefined && addImage === undefined) return { status: "vision_unavailable" };
  const time_ms = position.video_time_ms ?? 0;
  verify();
  const frame = await readers.read_video_frame({ ...video, time_ms }, signal);
  verify();
  if (frame.status !== "ok") return { status: frame.status, time_ms };
  const image = { mime_type: "image/png" as const, data: Buffer.from(frame.png).toString("base64") };
  const displayName = Array.from(file.name).slice(0, 72).join("");
  const name = `${displayName} · ${time_ms / 1_000} 秒.png`;
  attach?.({ kind: "image", name, ...image });
  addImage?.(image);
  return { status: attach === undefined ? "ok" : "attached", mode: "video_frame", time_ms,
    ...(attach === undefined ? {} : { frame_name: name }) };
}

export async function readPdfAttachment(
  data: PrivatePdfInput,
  position: z.output<typeof pdfReadPositionSchema>,
  readers: AttachmentTextReaders,
  { signal, addImage }: AttachmentReadOptions,
) {
  if (position.pdf_mode === "image") {
    const render = readers.render_pdf_page;
    if (render === undefined || addImage === undefined) {
      return { status: "vision_unavailable", page: position.page };
    }
    signal?.throwIfAborted();
    const page = await render(data, position.page);
    signal?.throwIfAborted();
    if (page.status !== "ok") return { page: position.page, ...page };
    addImage({ mime_type: "image/png", data: Buffer.from(page.png).toString("base64") });
    return { status: "ok", page: position.page, page_count: page.page_count, mode: "image" };
  }
  const read = readers.read_pdf_page;
  if (read === undefined) return { status: "unsupported", reason: "binary_attachment" };
  const page = await read(data, position.page);
  signal?.throwIfAborted();
  if (page.status !== "ok") return page;
  if (page.text.length === 0) {
    return { status: "no_page_text", page: position.page, page_count: page.page_count,
      visual_available: readers.render_pdf_page !== undefined && addImage !== undefined };
  }
  return { status: "ok", page: position.page, page_count: page.page_count,
    ...textWindow(page.text, position.offset, position.max_chars ?? DEFAULT_ATTACHMENT_READ_CHARS) };
}

export async function readArchiveAttachment(
  data: PrivateArchiveInput,
  position: z.output<typeof attachmentReadPositionSchema>,
  readers: AttachmentTextReaders,
  options: AttachmentReadOptions = {},
) {
  const reader = readers.read_archive;
  const { signal, addImage } = options;
  if (reader === undefined) return { status: "unsupported", reason: "archive_reader_unavailable" };
  signal?.throwIfAborted();
  if (position.archive_entry === undefined) {
    const listing = await reader.list(data, signal);
    const { offset } = position;
    const end = offset + ARCHIVE_TOOL_LIST_COUNT;
    return {
      ...listing,
      status: "ok",
      mode: "archive_listing",
      entries: listing.entries.slice(offset, end),
      ...(end < listing.entries.length ? { next_offset: end } : {}),
    };
  }
  const { path, data: bytes } = await reader.readEntry(data, position.archive_entry, signal, MOBILE_AGENT_MAX_FILE_BYTES);
  signal?.throwIfAborted();
  const mimeType = mobileAgentFileMimeType(path);
  const imageMime = MOBILE_AGENT_IMAGE_MIME_TYPES.find((mime) => mime === mimeType);
  const details = { archive_entry: position.archive_entry, path, mime_type: mimeType, byte_length: bytes.byteLength };
  if (position.table !== undefined) {
    return { ...details, ...await readAttachmentTable({ name: path, mime_type: mimeType }, bytes, position.table, position, signal) };
  }
  if (imageMime !== undefined) {
    if (addImage === undefined) return { ...details, status: "vision_unavailable" };
    if (bytes.byteLength > MOBILE_AGENT_MAX_IMAGE_BYTES) throw new AppError("payload_too_large", "图片条目超过模型读取上限");
    addImage({ mime_type: imageMime, data: Buffer.from(bytes).toString("base64") });
    return { ...details, status: "ok", mode: "image" };
  }
  const kind = mobileAgentPreviewKind(path, mimeType);
  if (kind === "pdf") {
    return { ...details, ...await readPdfAttachment(Uint8Array.from(bytes), position, readers, options) };
  }
  const format = officeFormat(path, mimeType);
  if (format !== undefined && readers.read_office_section !== undefined) {
    const result = await readers.read_office_section(Buffer.from(bytes), format, {
      section: position.section, offset: position.offset, max_chars: position.max_chars ?? DEFAULT_ATTACHMENT_READ_CHARS,
    }, signal);
    return { ...details, section: position.section, ...result,
      ...(result.status === "ok" ? { truncated: result.next_offset !== undefined } : {}) };
  }
  if (kind !== "text") {
    return { ...details, status: "unsupported", reason: "open_archive_preview" };
  }
  return { ...details, ...await readInlineText(bytes, position, signal) };
}

export async function archiveEntryOutput(
  file: MobileAgentFileInput | MobileAgentRangedFile,
  index: number,
  reader: PrivateArchiveReader | undefined,
  signal?: AbortSignal,
): Promise<MobileAgentFileOutputSource> {
  if (reader === undefined || mobileAgentPreviewKind(file.name, file.mime_type) !== "archive") {
    throw new AppError("invalid_request", "请先选择一个可读取的 ZIP 压缩包");
  }
  const source = "read" in file ? file : Buffer.from(file.data, "base64");
  const entry = await reader.readEntry(source, index, signal);
  signal?.throwIfAborted();
  const name = entry.path.slice(entry.path.lastIndexOf("/") + 1);
  const mime_type = mobileAgentFileMimeType(name);
  const kind = mobileAgentPreviewKind(name, mime_type) === "image" ? "image" : "file";
  const output = fileOutputFromBytes({ name, mime_type, kind }, entry.data);
  return "read" in file && file.verify !== undefined ? { ...output, verify: () => file.verify?.() } : output;
}

function readInlineText(
  bytes: Uint8Array,
  position: z.output<typeof attachmentReadPositionSchema>,
  signal?: AbortSignal,
) {
  return readTextWindow({ byte_length: bytes.byteLength, read: (begin, end) => bytes.subarray(begin, end) }, {
    offset: position.offset,
    byte_offset: position.byte_offset,
    maxChars: position.max_chars ?? DEFAULT_ATTACHMENT_READ_CHARS,
  }, signal);
}

export async function readAttachmentTable(
  file: { readonly name: string; readonly mime_type: string },
  source: PrivatePdfInput,
  table: DelimitedPreviewPosition,
  position: Pick<z.output<typeof attachmentReadPositionSchema>, "offset" | "byte_offset" | "max_chars">,
  signal?: AbortSignal,
) {
  if (position.offset !== 0 || position.byte_offset !== undefined) {
    throw new AppError("invalid_request", "表格定位和文本偏移请选择一种");
  }
  const separator = delimitedSeparator(file.name, file.mime_type);
  if (separator === undefined) return { status: "unsupported", reason: "not_delimited_table" };
  const result = await readDelimitedPreview(source, separator, table, signal);
  if (result.status !== "ok") return result;
  const text = limitCellText(result.header === undefined ? result.rows : [result.header, ...result.rows],
    position.max_chars ?? DEFAULT_ATTACHMENT_READ_CHARS);
  return {
    status: "ok", mode: "table", row: result.firstRow, column: table.column, column_count: result.columnCount,
    ...(result.header === undefined ? { rows: text.values } : { header: text.values[0], rows: text.values.slice(1) }),
    next_row: result.nextRow, next_column: result.nextColumn, clipped: result.clipped || text.clipped,
  };
}

export async function readAttachmentContent(
  file: MobileAgentFileInput,
  position: z.output<typeof attachmentReadPositionSchema>,
  readers: AttachmentTextReaders,
  options: AttachmentReadOptions = {},
): Promise<string> {
  const metadata = { name: file.name, mime_type: file.mime_type, byte_length: base64ByteLength(file.data) };
  const preview = mobileAgentPreviewKind(file.name, file.mime_type);
  const maxChars = position.max_chars ?? DEFAULT_ATTACHMENT_READ_CHARS;
  if (preview === "archive") {
    const result = await readArchiveAttachment(Buffer.from(file.data, "base64"), position, readers, options);
    return JSON.stringify({ ...metadata, archive: result });
  }
  if (position.table !== undefined) {
    const result = await readAttachmentTable(file, Buffer.from(file.data, "base64"), position.table, position, options.signal);
    return JSON.stringify({ ...metadata, ...result });
  }
  if (preview === "audio") {
    const result = await readAudioAttachment(file, Buffer.from(file.data, "base64"), position, readers.transcribe_audio, options.signal);
    return JSON.stringify({ ...metadata, ...result });
  }
  if (preview === "video") {
    const result = await readVideoAttachment(file, Buffer.from(file.data, "base64"), position, readers, options);
    return JSON.stringify({ ...metadata, ...result });
  }
  if (preview === "pdf") {
    const result = await readPdfAttachment(Uint8Array.from(Buffer.from(file.data, "base64")), position, readers, options);
    return JSON.stringify({ ...metadata, ...result });
  }
  if (position.pdf_mode === "image") {
    return JSON.stringify({ ...metadata, status: "unsupported", reason: "not_pdf" });
  }
  if (preview === "office") {
    const result = await readOfficeAttachment(file, {
      section: position.section, offset: position.offset, max_chars: maxChars,
    }, readers.read_office_section);
    if (result !== undefined) {
      return JSON.stringify({ ...metadata, section: position.section, ...result,
        ...(result.status === "ok" ? { truncated: result.next_offset !== undefined } : {}) });
    }
  }
  if (preview !== "text") {
    return JSON.stringify({ ...metadata, status: "unsupported", reason: "binary_attachment" });
  }
  return JSON.stringify({ ...metadata, ...await readInlineText(Buffer.from(file.data, "base64"), position, options.signal) });
}

function imageExtension(mimeType: MobileAgentImageMimeType): string {
  return mimeType === "image/jpeg" ? "jpg" : mimeType.slice("image/".length);
}

export function storedMobileAgentImages(tx: DomainTransaction, record: MobileAgentRequestRecord) {
  return record.images_ref === undefined
    ? []
    : mobileAgentStoredImageRefsSchema.parse(JSON.parse(tx.getObject(record.images_ref).content));
}

export function readMobileAgentImage(
  tx: DomainTransaction,
  record: MobileAgentRequestRecord,
  index: number,
): MobileAgentImageInput {
  const image = storedMobileAgentImages(tx, record)[index - 1];
  if (image === undefined) {
    const upload = findBoundMobileImage(tx, record.request_id, index);
    if (upload === undefined) throw new AppError("precondition_failed", "未找到请求图片");
    return mobileAgentImageSchema.parse({
      mime_type: upload.mime_type,
      data: Buffer.from(readMobileUploadRange(tx, upload.upload_id, 0, upload.byte_length)).toString("base64"),
    });
  }
  return mobileAgentImageSchema.parse({
    mime_type: image.mime_type,
    data: tx.getObject(image.object_ref).content,
  });
}

export function mobileAgentImageViews(tx: DomainTransaction, record: MobileAgentRequestRecord): readonly MobileAgentImageView[] {
  return [
    ...storedMobileAgentImages(tx, record).map(({ mime_type, object_ref }, offset) => ({
      index: offset + 1, mime_type, byte_length: base64ByteLength(tx.getObject(object_ref).content),
    })),
    ...boundMobileImageUploads(tx, record.request_id).map((upload) => ({
      index: upload.file_index! - MOBILE_UPLOAD_IMAGE_INDEX_BASE,
      mime_type: mobileUploadImageMimeType(upload.mime_type)!,
      byte_length: upload.byte_length,
    })),
  ];
}

function storedFiles(
  tx: DomainTransaction,
  record: MobileAgentRequestRecord,
) {
  return record.files_ref === undefined
    ? []
    : mobileAgentStoredFileRefsSchema.parse(
        JSON.parse(tx.getObject(record.files_ref).content),
      );
}

function storedOutputs(
  tx: DomainTransaction,
  record: MobileAgentRequestRecord,
) {
  return record.outputs_ref === undefined
    ? []
    : mobileAgentStoredOutputRefsSchema.parse(
        JSON.parse(tx.getObject(record.outputs_ref).content),
      );
}

export function createMobileAgentFilesRef(
  deps: ApplicationDeps,
  tx: DomainTransaction,
  files: readonly MobileAgentFileInput[],
  now: string,
) {
  if (files.length === 0) return undefined;
  return insertPrivateObject(
    deps,
    tx,
    "mobile_agent_files",
    JSON.stringify(
      files.map((file) => ({
        name: sanitizeMobileAgentFileName(file.name),
        mime_type: normalizeMimeType(file.mime_type),
        byte_length: base64ByteLength(file.data),
        object_ref: insertPrivateObject(
          deps,
          tx,
          "mobile_agent_files",
          file.data,
          now,
          MOBILE_AGENT_MAX_ENCODED_FILE_CHARS,
        ),
      })),
    ),
    now,
  );
}

export function readMobileAgentFiles(
  tx: DomainTransaction,
  record: MobileAgentRequestRecord,
): readonly MobileAgentFileInput[] {
  return storedFiles(tx, record).map((file) => ({
    name: file.name,
    mime_type: file.mime_type,
    data: tx.getObject(file.object_ref).content,
  }));
}

export function mobileAgentFileViews(
  tx: DomainTransaction,
  record: MobileAgentRequestRecord,
): readonly MobileAgentFileView[] {
  const uploaded = boundMobileFileUploads(tx, record.request_id);
  return [...storedFiles(tx, record), ...uploaded].map((file, index) => ({
    index: index + 1,
    name: file.name,
    mime_type: file.mime_type,
    byte_length: file.byte_length,
    preview_kind: mobileAgentPreviewKind(file.name, file.mime_type),
    href: `/mobile/agent/${encodeURIComponent(record.request_id)}/file/${index + 1}`,
  }));
}

export function mobileAgentOutputViews(
  tx: DomainTransaction,
  record: MobileAgentRequestRecord,
): readonly MobileAgentOutputView[] {
  return storedOutputs(tx, record).map((output, index) => ({
    kind: output.kind,
    index: index + 1,
    name: output.name,
    mime_type: output.mime_type,
    byte_length: output.byte_length,
    preview_kind: mobileAgentPreviewKind(output.name, output.mime_type),
    href: `/mobile/agent/${encodeURIComponent(record.request_id)}/output/${index + 1}`,
  }));
}

export function readMobileAgentFile(
  tx: DomainTransaction,
  record: MobileAgentRequestRecord,
  index: number,
): MobileAgentFileInput {
  const file = storedFiles(tx, record)[index - 1];
  if (file === undefined) {
    throw new AppError("precondition_failed", "未找到请求文件");
  }
  return {
    name: file.name,
    mime_type: file.mime_type,
    data: tx.getObject(file.object_ref).content,
  };
}

type NamedOutputRecord = MobileUploadRecord & { readonly kind: "file" | "image" };
type InlineOutput = MobileAgentFileInput & { readonly kind: "file" | "image" };
type StoredOutput = z.output<typeof mobileAgentStoredOutputRefsSchema>[number];

function requireFinishedOutput(tx: DomainTransaction, request: MobileAgentRequestRecord, id: string): MobileUploadRecord {
  const file = tx.findMobileUpload(id);
  if (file?.output_state !== "ready" || file.request_id !== request.request_id || file.actor_key !== request.actor_key) {
    throw new AppError("precondition_failed", "结果文件已不可用");
  }
  return file;
}

export function readMobileAgentOutput(
  tx: DomainTransaction,
  record: MobileAgentRequestRecord,
  index: number,
): InlineOutput | NamedOutputRecord {
  const output = storedOutputs(tx, record)[index - 1];
  if (output === undefined) {
    throw new AppError("precondition_failed", "未找到生成结果");
  }
  if ("chunk_id" in output) return { ...requireFinishedOutput(tx, record, output.chunk_id), kind: output.kind };
  return {
    kind: output.kind,
    name: output.name,
    mime_type: output.mime_type,
    data: tx.getObject(output.object_ref).content,
  };
}

export function readEmailRequestAttachments(
  tx: DomainTransaction,
  request: MobileAgentRequestRecord,
  selections: readonly PrivateEmailRequestAttachment[],
): readonly AttachmentInput[] {
  const files = mobileAgentFileViews(tx, request);
  const outputs = mobileAgentOutputViews(tx, request);
  const uploads = boundMobileFileUploads(tx, request.request_id);
  let totalBytes = 0;
  function count(byteLength: number): void {
    totalBytes += byteLength;
    if (byteLength > MAX_EMAIL_ATTACHMENT_BYTES || totalBytes > MAX_EMAIL_ATTACHMENT_TOTAL_BYTES) {
      throw new AppError("payload_too_large", "附件超过邮件允许大小");
    }
  }
  return selections.map((selection) => {
    const { index } = selection;
    if (selection.kind === "image") {
      const image = readMobileAgentImage(tx, request, index);
      count(Buffer.byteLength(image.data, "base64"));
      return {
        file_name: `原图-${index}.${imageExtension(image.mime_type)}`,
        content_type: image.mime_type, content: image.data, content_encoding: "base64",
      };
    }

    const view = (selection.kind === "file" ? files : outputs)[index - 1];
    if (view === undefined || view.name !== selection.name) {
      throw new AppError("precondition_failed", "附件名称与序号不符，请核对后重试");
    }
    count(view.byte_length);
    const source = selection.kind === "output"
      ? readMobileAgentOutput(tx, request, index)
      : uploads.find(({ file_index }) => file_index === index) ?? readMobileAgentFile(tx, request, index);
    const content = "upload_id" in source
      ? Buffer.from(readMobileUploadRange(tx, source.upload_id, 0, source.byte_length)).toString("base64")
      : source.data;
    return { file_name: view.name, content_type: view.mime_type, content, content_encoding: "base64" };
  });
}

function requireOutputRequest(tx: DomainTransaction, owner: string, requestId: string): MobileAgentRequestRecord {
  const record = tx.findMobileAgentRequest(requestId);
  if (record === undefined) throw new AppError("precondition_failed", "请求尚未被受理");
  if (record.actor_key !== owner) throw new AppError("actor_mismatch", "请求归属不符");
  if (mobileAgentWorkItemIsForgotten(tx, record.work_item_id)) throw new AppError("precondition_failed", "对话已遗忘");
  return record;
}

function requireActiveOutputRequest(tx: DomainTransaction, owner: string, requestId: string): MobileAgentRequestRecord {
  const record = requireOutputRequest(tx, owner, requestId);
  if (record.state !== "accepted" && record.state !== "queued" && record.state !== "running") {
    throw new AppError("precondition_failed", "请求已结束");
  }
  return record;
}

function availableOutputEntries(tx: DomainTransaction, record: MobileAgentRequestRecord): StoredOutput[] {
  const current = [...storedOutputs(tx, record)];
  if (current.length >= MOBILE_AGENT_MAX_OUTPUTS) throw new AppError("payload_too_large", "生成结果数量超过上限");
  return current;
}

function publishOutput(
  deps: ApplicationDeps, tx: DomainTransaction, record: MobileAgentRequestRecord, current: StoredOutput[],
  entry: StoredOutput, now: string,
): MobileAgentOutputView {
  current.push(entry);
  const outputsRef = insertPrivateObject(deps, tx, "mobile_agent_outputs", JSON.stringify(current), now);
  tx.updateMobileAgentRequest({ ...record, outputs_ref: outputsRef, updated_at: now });
  return {
    kind: entry.kind, index: current.length, name: entry.name, mime_type: entry.mime_type, byte_length: entry.byte_length,
    preview_kind: mobileAgentPreviewKind(entry.name, entry.mime_type),
    href: `/mobile/agent/${encodeURIComponent(record.request_id)}/output/${current.length}`,
  };
}

export function recordMobileAgentOutput(
  deps: ApplicationDeps,
  actorKey: string,
  requestId: string,
  output: MobileAgentOutputInput,
): MobileAgentOutputView {
  const now = deps.clock.now();
  return deps.store.transaction((tx) => {
    const record = requireOutputRequest(tx, actorKey, requestId);
    const current = availableOutputEntries(tx, record);
    const byteLength = output.kind === "file"
      ? Buffer.from(output.data, "base64").byteLength
      : base64ByteLength(output.data);
    if (byteLength < 1 || byteLength > MOBILE_AGENT_MAX_OUTPUT_BYTES) {
      throw new AppError("payload_too_large", "生成结果超过上限");
    }
    const entry = {
      kind: output.kind,
      name: sanitizeMobileAgentFileName(output.name),
      mime_type: normalizeMimeType(output.mime_type),
      byte_length: byteLength,
      object_ref: insertPrivateObject(
        deps,
        tx,
        "mobile_agent_outputs",
        output.data,
        now,
        MOBILE_AGENT_MAX_ENCODED_FILE_CHARS,
      ),
    };
    return publishOutput(deps, tx, record, current, entry, now);
  });
}

export async function recordMobileAgentFileOutput(
  deps: ApplicationDeps, owner: string, requestId: string, source: MobileAgentFileOutputSource, signal?: AbortSignal,
): Promise<MobileAgentOutputView> {
  const byteLength = source.byte_length;
  if (!Number.isSafeInteger(byteLength) || byteLength < 1 || byteLength > MOBILE_UPLOAD_MAX_BYTES) {
    throw new AppError("payload_too_large", "结果文件超过上限");
  }
  const name = sanitizeMobileAgentFileName(source.name);
  const mimeType = normalizeMimeType(source.mime_type);
  signal?.throwIfAborted();
  source.verify?.();
  if (byteLength <= MOBILE_AGENT_MAX_OUTPUT_BYTES) {
    const bytes = source.read(0, byteLength);
    if (bytes.byteLength !== byteLength) throw new AppError("precondition_failed", "结果文件不完整");
    source.verify?.();
    signal?.throwIfAborted();
    return recordMobileAgentOutput(deps, owner, requestId, {
      kind: source.kind, name, mime_type: mimeType, data: Buffer.from(bytes).toString("base64"),
    });
  }

  const id = randomUUID();
  deps.store.transaction((tx) => {
    const request = requireActiveOutputRequest(tx, owner, requestId);
    availableOutputEntries(tx, request);
    if (tx.reservedMobileUploadBytes() + byteLength > MOBILE_UPLOAD_STORAGE_BYTES) {
      throw new AppError("capacity_exceeded", "附件存储已满");
    }
    tx.insertMobileUpload({ upload_id: id, request_id: requestId, actor_key: owner, chunks: [], output_state: "writing",
      name, mime_type: mimeType, byte_length: byteLength, received_bytes: 0, updated_at: deps.clock.now() });
  });
  try {
    for (let offset = 0; offset < byteLength; offset += MOBILE_UPLOAD_CHUNK_BYTES) {
      const end = Math.min(offset + MOBILE_UPLOAD_CHUNK_BYTES, byteLength);
      const bytes = source.read(offset, end);
      if (bytes.byteLength !== end - offset) throw new AppError("precondition_failed", "结果文件不完整");
      deps.store.transaction((tx) => tx.appendMobileUploadChunk(id, offset / MOBILE_UPLOAD_CHUNK_BYTES, bytes, deps.clock.now()));
      await setImmediate(undefined, { signal });
    }
    source.verify?.();
    signal?.throwIfAborted();
    return deps.store.transaction((tx) => {
      const request = requireActiveOutputRequest(tx, owner, requestId);
      const current = availableOutputEntries(tx, request);
      tx.completeMobileUploadOutput(id);
      return publishOutput(deps, tx, request, current, {
        kind: source.kind, name, mime_type: mimeType, byte_length: byteLength, chunk_id: id,
      }, deps.clock.now());
    });
  } catch (error) {
    deps.store.transaction((tx) => tx.deleteMobileUpload(id));
    throw error;
  }
}

export function withMobileAgentFileManifest(
  input: string,
  files: readonly MobileAgentFileView[],
): string {
  if (files.length === 0) return input;
  return [
    input,
    "",
    "<private-attachments>",
    ...files.map(
      (file, index) =>
        `${index + 1}. ${file.name} | ${file.mime_type} | ${file.byte_length} bytes`,
    ),
    "</private-attachments>",
    "需要查看文件内容时调用 read_private_attachment，并按任务需要设置 max_chars。",
  ].join("\n");
}

export interface MobileAgentAttachmentToolOptions extends AttachmentTextReaders {
  readonly deps: ApplicationDeps;
  readonly actor_key: string;
  readonly device_id: DeviceId;
  readonly request_id: string;
  readonly files: readonly MobileAgentFileInput[];
  readonly file_count: number;
  readonly read_uploaded_workbook?: ReadPrivateWorkbookWindow | undefined;
  readonly images: readonly MobileAgentImageInput[];
  readonly previous_turns: readonly MobileAgentRequestRecord[];
  readonly find_history_turn_request_id?: (turnRef: string) => string | undefined;
  readonly record_source_request: (requestId: string) => void;
  readonly save_local_attachment?: SaveLocalAttachment | undefined;
  readonly confirm_attachment_save?: (
    preview: Omit<MobileAttachmentSavePreview, "confirmation_id">,
    signal?: AbortSignal,
  ) => Promise<(() => void) | undefined>;
  readonly image_generator?: PrivateImageGenerator | undefined;
  readonly render_pdf_report?: RenderPrivateReport | undefined;
  readonly render_docx_report?: RenderPrivateReport | undefined;
}

async function readUploadedAttachment(
  options: MobileAgentAttachmentToolOptions, file: MobileUploadRecord,
  position: z.output<typeof attachmentReadPositionSchema> & { row?: number | undefined; column?: number | undefined },
  readOptions: AttachmentReadOptions,
): Promise<string> {
  const { signal } = readOptions;
  const source = uploadRange(options.deps.store, file);
  const metadata = { name: file.name, mime_type: file.mime_type, byte_length: file.byte_length };
  const kind = mobileAgentPreviewKind(file.name, file.mime_type);
  const imageMime = mobileUploadImageMimeType(file.mime_type);
  if (imageMime !== undefined) {
    if (readOptions.addImage === undefined) return JSON.stringify({ ...metadata, status: "vision_unavailable" });
    readOptions.addImage({ mime_type: imageMime, data: Buffer.from(source.read(0, file.byte_length)).toString("base64") });
    return JSON.stringify({ ...metadata, status: "ok", mode: "image" });
  }
  if (kind === "archive") {
    return JSON.stringify({ ...metadata, archive: await readArchiveAttachment(source, position, options, readOptions) });
  }
  if (position.table !== undefined) {
    return JSON.stringify({ ...metadata, ...await readAttachmentTable(file, source, position.table, position, signal) });
  }
  if (kind === "audio") {
    return JSON.stringify({ ...metadata, ...await readAudioAttachment(file, source, position, options.transcribe_audio, signal) });
  }
  if (kind === "video") {
    return JSON.stringify({ ...metadata, ...await readVideoAttachment(file, source, position, options, readOptions) });
  }
  if (kind === "pdf") {
    return JSON.stringify({ ...metadata, ...await readPdfAttachment(source, position, options, readOptions) });
  }
  const format = officeFormat(file.name, file.mime_type);
  if (format === "xlsx" && options.read_uploaded_workbook !== undefined) {
    const row = position.row ?? 1;
    const column = position.column ?? 1;
    const result = await options.read_uploaded_workbook(source, position.section, { row, column }, signal);
    if (result.status !== "ok" || result.worksheet?.status !== "ok") return JSON.stringify({ ...metadata, ...result, row, column });
    const worksheet = result.worksheet;
    return JSON.stringify({ ...metadata, status: "ok", title: result.title, section_count: result.section_count,
      row, column, row_numbers: worksheet.rowNumbers, next_row: worksheet.nextRow, next_column: worksheet.nextColumn,
      ...textWindow(worksheet.rows.map((cells) => cells.join("\t")).join("\n"), 0, position.max_chars ?? DEFAULT_ATTACHMENT_READ_CHARS) });
  }
  if (format !== undefined && options.read_office_section !== undefined) {
    const result = await options.read_office_section(source, format, {
      section: position.section, offset: position.offset, max_chars: position.max_chars ?? DEFAULT_ATTACHMENT_READ_CHARS,
    }, signal);
    return JSON.stringify({ ...metadata, section: position.section, ...result,
      ...(result.status === "ok" ? { truncated: result.next_offset !== undefined } : {}) });
  }
  if (kind !== "text") return JSON.stringify({ ...metadata, status: "unsupported", reason: "download_original" });
  const result = await readTextWindow(source, {
    offset: position.offset, byte_offset: position.byte_offset, maxChars: position.max_chars ?? DEFAULT_ATTACHMENT_READ_CHARS,
  }, signal);
  return JSON.stringify({ ...metadata, ...result });
}

const previousTurnSchema = z.number().int().min(1).describe("从本次请求往前数的轮次，1 是上一轮。");
const attachmentSourceSchema = z.enum(["image", "file", "output"]);
const listPreviousMaterialsSchema = z.strictObject({ turn: previousTurnSchema.optional() });
const previousMaterialSchema = z.strictObject({
  turn: previousTurnSchema,
  source: attachmentSourceSchema,
  index: z.number().int().min(1),
});
const materialHandleSchema = z.strictObject({ attachment_id: z.uuid() });
const localDestination = z.string().min(1).max(4096);
const saveMaterialSchema = z.union([
  z.strictObject({ source: attachmentSourceSchema, index: z.number().int().min(1), destination: localDestination }),
  materialHandleSchema.extend({ destination: localDestination }),
]);

function explicitlyNamesDestination(input: string, destination: string): boolean {
  const parts = input.split(destination);
  return parts.some((before, index) => {
    const after = parts[index + 1];
    return after !== undefined && /(?:^|[\s"'“‘「`])$/u.test(before) &&
      /^(?:$|["'”’」`\r\n。，、；！？])/u.test(after);
  });
}
const attachMaterial = { operation: z.literal("attach"), archive_entry: attachOutputArgumentsSchema.shape.archive_entry };
const usePreviousMaterialSchema = z.union([
  previousMaterialSchema.extend(attachmentReadPositionSchema.shape).extend({ operation: z.literal("read") }),
  previousMaterialSchema.extend(attachMaterial),
  materialHandleSchema.extend(attachmentReadPositionSchema.shape).extend({ operation: z.literal("read") }),
  materialHandleSchema.extend(attachMaterial),
]);

const MAX_HISTORY_SCAN_REQUESTS = 256;
const DAY_MS = 24 * 60 * 60 * 1000;
const historyMaterialSearchSchema = z.strictObject({
  query: z.string().trim().min(1).max(180).optional().describe("文件名或当时请求里的关键词。省略时列出近期附件。"),
  match_request: z.boolean().optional().describe("文件名不足以识别时，也查当时的请求文字，例如查找上次发的收据截图。"),
  request_query: z.string().trim().min(1).max(180).optional().describe("要求当时的用户提问包含这段线索。可和 query 一起限定同名附件，也可单独按原提问找附件。"),
  source: attachmentSourceSchema.optional().describe("image 为原图，file 为上传文件，output 为 Pi 回传结果。"),
  before: z.iso.datetime({ offset: true }).optional().describe("只查这之前的请求，按 ISO 时间传入。"),
  lookback_days: z.number().int().min(1).max(3650).optional().describe("从 before 或当前时间往前查几天，默认 90 天。"),
  limit: z.number().int().min(1).max(30).optional().describe("结果数量，默认 10 条。"),
});
const historyMaterialToolSchema = z.union([
  historyMaterialSearchSchema,
  z.strictObject({ cursor: z.uuid().describe("上次搜索返回的 next_cursor。传入后沿用上次的条件。") }),
  z.strictObject({
    turn_ref: z.uuid().describe("本次 search_private_conversations 返回的 turn_ref，只查看命中那一轮的附件。"),
    source: attachmentSourceSchema.optional(),
  }),
]);
const savedMaterialSearchSchema = historyMaterialSearchSchema.pick({ query: true, source: true }).required({ query: true });
const SAVED_MATERIAL_RESULT_LIMIT = 30;

type RequestMaterial = {
  readonly source: z.infer<typeof attachmentSourceSchema>;
  readonly index: number;
  readonly name: string;
  readonly mime_type: string;
  readonly byte_length?: number;
} & ({ readonly object_ref: ObjectRef; readonly upload?: never } |
  { readonly object_ref?: never; readonly upload: MobileUploadRecord });

function requestMaterials(tx: DomainTransaction, record: MobileAgentRequestRecord): RequestMaterial[] {
  return [
    ...storedMobileAgentImages(tx, record).map(({ mime_type, object_ref }, index) => ({
      source: "image" as const, index: index + 1, name: `原图-${index + 1}.${imageExtension(mime_type)}`, mime_type, object_ref,
    })),
    ...storedFiles(tx, record).map((file, index) => ({ ...file, source: "file" as const, index: index + 1 })),
    ...boundMobileImageUploads(tx, record.request_id).map((upload) => ({
      source: "image" as const, index: upload.file_index! - MOBILE_UPLOAD_IMAGE_INDEX_BASE, name: upload.name,
      mime_type: upload.mime_type, byte_length: upload.byte_length, upload,
    })),
    ...boundMobileFileUploads(tx, record.request_id).map((upload) => ({
      source: "file" as const, index: upload.file_index!, name: upload.name, mime_type: upload.mime_type,
      byte_length: upload.byte_length, upload,
    })),
    ...storedOutputs(tx, record).map((output, index) => {
      const { name, mime_type, byte_length } = output;
      const storage = "chunk_id" in output ? { upload: requireFinishedOutput(tx, record, output.chunk_id) } :
        { object_ref: output.object_ref };
      return { source: "output" as const, index: index + 1, name, mime_type, byte_length, ...storage };
    }),
  ];
}

function materialMetadata({ source, index, name, mime_type, byte_length }: RequestMaterial) {
  return { source, index, name, mime_type, ...(byte_length === undefined ? {} : { byte_length }) };
}

type HistorySearchInput = z.output<typeof historyMaterialSearchSchema>;
type HistorySearch = HistorySearchInput & { readonly from: string; readonly until: string };
type HistoryMatch = { readonly record: MobileAgentRequestRecord; readonly material: RequestMaterial };
type HistoryMatchKind = "exact_name" | "file_name" | "request_text";
type RankedHistoryMatch = HistoryMatch & { readonly matched_by: HistoryMatchKind };
type HistoryAnchor = Pick<MobileAgentRequestRecord, "created_at" | "request_id">;
type HistoryWindow = { readonly matches: readonly RankedHistoryMatch[]; readonly older?: HistoryAnchor | undefined };
type HistoryCursor = { readonly search: HistorySearch; readonly window: HistoryWindow; readonly offset: number };

function historySearch(options: MobileAgentAttachmentToolOptions, input: HistorySearchInput): HistorySearch {
  const before = input.before === undefined ? Date.parse(options.deps.clock.now()) + 1 : Date.parse(input.before);
  const from = new Date(before - (input.lookback_days ?? 90) * DAY_MS).toISOString();
  return { ...input, from, until: new Date(before).toISOString() };
}

function scanHistoryMaterials(
  tx: DomainTransaction,
  scope: { readonly actor_key: string; readonly request_id?: string },
  search: HistorySearch,
  after?: HistoryAnchor,
): HistoryWindow {
  const fold = (value: string) => value.normalize("NFKC").toLowerCase().replace(/\s+/gu, " ").trim();
  const query = search.query === undefined ? undefined : fold(search.query);
  const requestQuery = search.request_query === undefined ? undefined : fold(search.request_query);
  const records = tx.listSettledMobileAgentRequestsWithAttachments(
    scope.actor_key, search.from, search.until, MAX_HISTORY_SCAN_REQUESTS + 1, after,
  );
  const window = records.slice(0, MAX_HISTORY_SCAN_REQUESTS);
  const exactNames: RankedHistoryMatch[] = [];
  const fileNames: RankedHistoryMatch[] = [];
  const requestTexts: RankedHistoryMatch[] = [];
  for (const record of window) {
    if (record.request_id === scope.request_id || mobileAgentWorkItemIsForgotten(tx, record.work_item_id)) continue;
    let requestText: string | undefined;
    const matchesRequest = (term: string) => {
      requestText ??= fold(tx.getObject(record.input_ref).content);
      return requestText.includes(term);
    };
    if (requestQuery !== undefined && !matchesRequest(requestQuery)) continue;
    for (const material of requestMaterials(tx, record)) {
      if (search.source !== undefined && search.source !== material.source) continue;
      const name = fold(material.name);
      if (name === query) {
        exactNames.push({ record, material, matched_by: "exact_name" });
      } else if (query === undefined && requestQuery !== undefined) {
        requestTexts.push({ record, material, matched_by: "request_text" });
      } else if (query === undefined || name.includes(query)) {
        fileNames.push({ record, material, matched_by: "file_name" });
      } else if (search.match_request && matchesRequest(query)) {
        requestTexts.push({ record, material, matched_by: "request_text" });
      }
    }
  }
  return {
    matches: exactNames.concat(fileNames, requestTexts),
    older: records.length > MAX_HISTORY_SCAN_REQUESTS ? window.at(-1) : undefined,
  };
}

/** Metadata only for the local results command. The caller supplies the configured device owner. */
export function findSavedMobileMaterials(tx: DomainTransaction, owner: string, input: unknown) {
  const filter = parseInput(savedMaterialSearchSchema, input);
  const search: HistorySearch = {
    ...filter,
    match_request: true,
    from: "0000-01-01T00:00:00.000Z",
    until: "9999-12-31T23:59:59.999Z",
  };
  const ranked: Record<HistoryMatchKind, RankedHistoryMatch[]> = { exact_name: [], file_name: [], request_text: [] };
  let anchor: HistoryAnchor | undefined;
  // Newer partial matches must not hide an older exact filename.
  do {
    const window = scanHistoryMaterials(tx, { actor_key: owner }, search, anchor);
    for (const match of window.matches) {
      const bucket = ranked[match.matched_by];
      if (bucket.length <= SAVED_MATERIAL_RESULT_LIMIT) bucket.push(match);
    }
    anchor = window.older;
  } while (anchor !== undefined && ranked.exact_name.length <= SAVED_MATERIAL_RESULT_LIMIT);
  const matches = ranked.exact_name.concat(ranked.file_name, ranked.request_text);
  return {
    matches: matches.slice(0, SAVED_MATERIAL_RESULT_LIMIT).map(({ record, material, matched_by }) => ({
      request_id: record.request_id,
      requested_at: record.created_at,
      matched_by,
      ...materialMetadata(material),
    })),
    truncated: matches.length > SAVED_MATERIAL_RESULT_LIMIT,
  };
}

function searchHistoryMaterials(
  options: MobileAgentAttachmentToolOptions,
  search: HistorySearch,
  cursor?: HistoryCursor,
) {
  return options.deps.store.read((tx) => {
    requireActivePairedDevice(tx.findDevice(options.device_id));
    const cached = cursor !== undefined && cursor.offset < cursor.window.matches.length;
    const window = cached ? cursor.window : scanHistoryMaterials(tx, options, search, cursor?.window.older);
    let offset = cached ? cursor.offset : 0;
    const selected: RankedHistoryMatch[] = [];
    const limit = search.limit ?? 10;
    while (offset < window.matches.length && selected.length < limit) {
      const match = window.matches[offset++]!;
      if (cached && findAvailableHistoryRequest(tx, options, match.record.request_id) === undefined) continue;
      selected.push(match);
    }
    const partial = offset < window.matches.length || window.older !== undefined;
    return {
      selected,
      partial,
      ...(partial ? { next: { search, window, offset } satisfies HistoryCursor } : {}),
      ...(window.older === undefined ? {} : { oldest_scanned_at: window.older.created_at }),
    };
  });
}

function findAvailableHistoryRequest(
  tx: DomainTransaction, options: MobileAgentAttachmentToolOptions, requestId: string,
): MobileAgentRequestRecord | undefined {
  const record = tx.findMobileAgentRequest(requestId);
  return record?.actor_key === options.actor_key && record.state === "settled" &&
    record.request_id !== options.request_id && !mobileAgentWorkItemIsForgotten(tx, record.work_item_id)
    ? record : undefined;
}

function continuationMaterialTools(
  options: MobileAgentAttachmentToolOptions,
  recordOutput: (file: MobileAgentOutputInput) => string,
  recordFileOutput: (file: MobileAgentFileOutputSource, signal?: AbortSignal) => Promise<string>,
): readonly LaneToolDefinition[] {
  // The request service has already resolved these settled, device-owned ancestors.
  const turns = new Map<number, MobileAgentRequestRecord>();
  options.previous_turns.forEach((record, offset) => {
    if (record.images_ref !== undefined || record.files_ref !== undefined || record.outputs_ref !== undefined ||
        options.deps.store.read((tx) => tx.listBoundMobileUploads(record.request_id).length > 0)) {
      turns.set(offset + 1, record);
    }
  });
  const availableTurns = [...turns.keys()];
  const latestTurn = availableTurns[0];
  const handles = new Map<string, { requestId: string; material: RequestMaterial }>();
  const cursors = new Map<string, HistoryCursor>();
  const findHistoryAttachment = (tx: DomainTransaction, id: string) => {
    const binding = handles.get(id);
    if (binding === undefined) throw new AppError("precondition_failed", "请先查找本次请求可用的历史附件");
    const record = findAvailableHistoryRequest(tx, options, binding.requestId);
    if (record === undefined) throw new AppError("precondition_failed", "历史附件已不可用");
    const material = requestMaterials(tx, record).find((entry) =>
      entry.source === binding.material.source && entry.index === binding.material.index &&
      entry.object_ref?.object_id === binding.material.object_ref?.object_id &&
      entry.upload?.upload_id === binding.material.upload?.upload_id);
    if (material === undefined) throw new AppError("precondition_failed", "历史附件已不可用");
    return { material, sourceRequestId: record.request_id };
  };
  const attachmentResults = (selected: readonly (HistoryMatch & { matched_by?: HistoryMatchKind })[], includeMatch = false) => selected.map(({ record, material, matched_by }) => {
    const attachmentId = randomUUID();
    handles.set(attachmentId, { requestId: record.request_id, material });
    return { ...materialMetadata(material), attachment_id: attachmentId, requested_at: record.created_at,
      ...(!includeMatch || matched_by === undefined ? {} : { matched_by }) };
  });
  const saveLocalAttachment = options.save_local_attachment;
  const saveTools: LaneToolDefinition[] = saveLocalAttachment === undefined ? [] : [{
    name: "save_private_attachment_to_pc",
    label: "保存附件到电脑",
    description: "Save the original bytes of a current or historical attachment when the user asks to save it to this computer. Use their full destination when given, or choose a suitable existing folder and file name within the requested scope. Pass the complete absolute local path. The workbench will ask for confirmation when it cannot match that exact destination to the current user request. If cancelled, wait for a new user request. For current files pass source and index. For history use an attachment_id from search_private_attachments. Existing files are never replaced.",
    parameters: z.toJSONSchema(saveMaterialSchema, { io: "input" }),
    execute: async (_id, args, signal) => {
      const input = parseToolArguments(saveMaterialSchema, args);
      const store = options.deps.store;
      const ensureCurrent = (tx: DomainTransaction) => {
        requireActivePairedDevice(tx.findDevice(options.device_id));
        return requireActiveOutputRequest(tx, options.actor_key, options.request_id);
      };
      signal?.throwIfAborted();
      const selected = store.read((tx) => {
        const current = ensureCurrent(tx);
        const history = "attachment_id" in input ? findHistoryAttachment(tx, input.attachment_id) : undefined;
        const material = history?.material ?? ("source" in input ? requestMaterials(tx, current)
          .find((entry) => entry.source === input.source && entry.index === input.index) : undefined);
        if (material === undefined) throw new AppError("precondition_failed", "本次请求没有该附件");
        const file = material.upload === undefined
          ? fileOutputFromBytes({ name: material.name, mime_type: material.mime_type, kind: "file" },
            Buffer.from(tx.getObject(material.object_ref).content, "base64"))
          : uploadRange(store, material.upload);
        return {
          name: material.name,
          file,
          history,
          explicit: explicitlyNamesDestination(tx.getObject(current.input_ref).content, input.destination),
        };
      });
      let assertSessionCurrent: (() => void) | undefined;
      if (!selected.explicit) {
        assertSessionCurrent = await options.confirm_attachment_save?.({ name: selected.name, destination: input.destination }, signal);
        if (assertSessionCurrent === undefined) return JSON.stringify({ status: "cancelled" });
      }
      const verify = () => {
        assertSessionCurrent?.();
        store.read((tx) => {
          ensureCurrent(tx);
          if ("attachment_id" in input) findHistoryAttachment(tx, input.attachment_id);
        });
      };
      if (assertSessionCurrent !== undefined) verify();
      await saveLocalAttachment(input.destination, { ...selected.file, verify }, signal);
      if (selected.history !== undefined) options.record_source_request(selected.history.sourceRequestId);
      return JSON.stringify({ status: "saved", name: selected.name, byte_length: selected.file.byte_length });
    },
  }];
  return [...saveTools, {
    name: "search_private_attachments",
    label: "查找历史附件",
    description: "查找本设备已完成对话里保存的附件副本。query 查文件名，request_query 可同时限定原提问，用来区分同名文件。也可以通过 search_private_conversations 返回的 turn_ref 直接列出那一轮的附件。如返回 next_cursor，可用 cursor 继续查找。用 attachment_id 调用 use_previous_attachment 读取或附回保存的副本；用户要电脑上的最新版本时，用 find 或 grep 找当前文件，再读取原件。",
    parameters: z.toJSONSchema(historyMaterialToolSchema, { io: "input" }),
    execute: async (_id, args, signal) => {
      const input = parseToolArguments(historyMaterialToolSchema, args);
      signal?.throwIfAborted();
      if ("turn_ref" in input) {
        const selected = options.deps.store.read((tx) => {
          requireActivePairedDevice(tx.findDevice(options.device_id));
          const requestId = options.find_history_turn_request_id?.(input.turn_ref);
          if (requestId === undefined) throw new AppError("precondition_failed", "请在本次请求先搜索历史对话");
          const record = findAvailableHistoryRequest(tx, options, requestId);
          if (record === undefined) throw new AppError("precondition_failed", "原对话的附件已不可用");
          return requestMaterials(tx, record).filter(({ source }) => input.source === undefined || source === input.source)
            .map((material) => ({ record, material }));
        });
        return JSON.stringify({ partial: false, attachments: attachmentResults(selected) });
      }
      const cursor = "cursor" in input ? cursors.get(input.cursor) : undefined;
      if ("cursor" in input && cursor === undefined) {
        throw new AppError("precondition_failed", "请在本次请求重新查找历史附件");
      }
      const search = "cursor" in input ? cursor!.search : historySearch(options, input);
      const { selected, next, ...bounds } = searchHistoryMaterials(options, search, cursor);
      let nextCursor: string | undefined;
      if (next !== undefined) {
        nextCursor = randomUUID();
        cursors.set(nextCursor, next);
      }
      return JSON.stringify({
        ...bounds,
        next_cursor: nextCursor,
        attachments: attachmentResults(selected, search.query !== undefined || search.request_query !== undefined),
      });
    },
  }, ...(latestTurn === undefined ? [] : [{
    name: "list_previous_attachments",
    label: "查找前文附件",
    description: "查看当前追问链里已有的原图片、原文件和 Pi 生成结果。默认列出最近一轮有附件的记录。需要更早内容时，按 available_turns 选择轮次。",
    parameters: z.toJSONSchema(listPreviousMaterialsSchema, { io: "input" }),
    execute: async (_id: string, args: unknown) => {
      const turn = parseToolArguments(listPreviousMaterialsSchema, args).turn ?? latestTurn;
      const record = turns.get(turn);
      const attachments = record === undefined ? [] : options.deps.store.read((tx) =>
        requestMaterials(tx, record).map(materialMetadata));
      return JSON.stringify({ turn, available_turns: availableTurns, attachments });
    },
  }]), {
    name: "use_previous_attachment",
    label: "使用前文附件",
    description: "用历史搜索返回的 attachment_id，或追问链的 turn、source 和 index 读取附件。PDF 支持页码及图像模式，Office 支持分节，CSV 和 TSV 用 table 选择行列，ZIP 可按条目读取。录音用 audio_start_ms 和 audio_duration_ms，视频转写另设 video_part=audio。视频画面用 video_time_ms；需附上画面时用 read 并指定 attach_frame。附上原件用 attach；只附 ZIP 中一个原件时，传入目录返回的 archive_entry。",
    parameters: z.toJSONSchema(usePreviousMaterialSchema, { io: "input" }),
    execute: async (_id, args, signal, addImage) => {
      const input = parseToolArguments(usePreviousMaterialSchema, args);
      signal?.throwIfAborted();
      const selected = options.deps.store.read((tx) => {
        if ("attachment_id" in input) {
          requireActivePairedDevice(tx.findDevice(options.device_id));
          const { material, sourceRequestId } = findHistoryAttachment(tx, input.attachment_id);
          if (material.upload !== undefined) return { file: material.upload, sourceRequestId };
          return {
            file: { ...materialMetadata(material), data: tx.getObject(material.object_ref).content },
            sourceRequestId,
          };
        }
        const record = turns.get(input.turn);
        if (record === undefined) throw new AppError("precondition_failed", "这一轮没有可用的前文附件");
        if (input.source === "file") {
          const upload = boundMobileFileUploads(tx, record.request_id).find(({ file_index }) => file_index === input.index);
          return upload === undefined ? { file: readMobileAgentFile(tx, record, input.index) } :
            { file: upload, sourceRequestId: record.request_id };
        }
        if (input.source === "output") return { file: readMobileAgentOutput(tx, record, input.index) };
        const upload = findBoundMobileImage(tx, record.request_id, input.index);
        if (upload !== undefined) return { file: upload, sourceRequestId: record.request_id };
        const image = readMobileAgentImage(tx, record, input.index);
        return { file: { ...image, name: `原图-${input.index}.${imageExtension(image.mime_type)}` } };
      });
      const { file } = selected;
      const finish = (result: string) => {
        if (selected.sourceRequestId !== undefined) options.record_source_request(selected.sourceRequestId);
        return result;
      };
      if (input.operation === "attach" && input.archive_entry !== undefined) {
        const source = "upload_id" in file ? { ...file, ...uploadRange(options.deps.store, file) } : file;
        const output = await archiveEntryOutput(source, input.archive_entry, options.read_archive, signal);
        const sourceRequestId = selected.sourceRequestId ?? ("turn" in input ? turns.get(input.turn)?.request_id : undefined);
        if (sourceRequestId === undefined) throw new AppError("precondition_failed", "历史附件已不可用");
        return finish(await recordFileOutput({
          ...output,
          verify: () => options.deps.store.read((tx) => {
            const original = tx.findMobileAgentRequest(sourceRequestId);
            if (original?.state !== "settled" || mobileAgentWorkItemIsForgotten(tx, original.work_item_id)) {
              throw new AppError("precondition_failed", "历史附件已不可用");
            }
          }),
        }, signal));
      }
      if ("upload_id" in file) {
        if (input.operation === "attach") return finish(await recordFileOutput({
          ...uploadRange(options.deps.store, file), name: file.name, mime_type: file.mime_type,
          kind: mobileAgentPreviewKind(file.name, file.mime_type) === "image" ? "image" : "file",
        }, signal));
        return finish(await readUploadedAttachment(options, file, input, { signal, addImage, recordOutput }));
      }
      const imageMime = MOBILE_AGENT_IMAGE_MIME_TYPES.find((mime) => mime === file.mime_type);
      if (input.operation === "attach") {
        return finish(recordOutput({ ...file, kind: imageMime === undefined ? "file" : "image" }));
      }
      if (imageMime === undefined) return finish(await readAttachmentContent(file, input, options, { signal, addImage, recordOutput }));
      if (addImage === undefined) return JSON.stringify({ status: "vision_unavailable", name: file.name });
      addImage({ data: file.data, mime_type: imageMime });
      return finish(JSON.stringify({ status: "ok", mode: "image", name: file.name, mime_type: imageMime }));
    },
  }];
}

export function mobileAgentAttachmentTools(
  options: MobileAgentAttachmentToolOptions,
): readonly LaneToolDefinition[] {
  const tools: LaneToolDefinition[] = [];
  const summarizeOutput = (result: MobileAgentOutputView) => JSON.stringify({
      status: "created",
      index: result.index,
      name: result.name,
      mime_type: result.mime_type,
      byte_length: result.byte_length,
  });
  const recordOutput = (entry: MobileAgentOutputInput) =>
    summarizeOutput(recordMobileAgentOutput(options.deps, options.actor_key, options.request_id, entry));
  const recordFileOutput = async (file: MobileAgentFileOutputSource, signal?: AbortSignal) =>
    summarizeOutput(await recordMobileAgentFileOutput(options.deps, options.actor_key, options.request_id, file, signal));
  tools.push(...continuationMaterialTools(options, recordOutput, recordFileOutput));
  tools.push({
    name: "inspect_current_output",
    label: "核对本轮产物",
    description: "查看本轮刚生成或附上的文件副本。省略 index 列出已保存的结果；指定 index 读取该结果。PDF 可按 page 或 pdf_mode 读取，其他位置参数沿用附件读取方式。用于在当前轮核对产物。",
    parameters: z.toJSONSchema(inspectOutputArgumentsSchema, { io: "input" }),
    async execute(_id, args, signal, addImage) {
      const position = parseToolArguments(inspectOutputArgumentsSchema, args);
      signal?.throwIfAborted();
      const current = (tx: DomainTransaction) => {
        requireActivePairedDevice(tx.findDevice(options.device_id));
        return requireActiveOutputRequest(tx, options.actor_key, options.request_id);
      };
      const { index } = position;
      if (index === undefined) {
        return options.deps.store.read((tx) => JSON.stringify({
          outputs: storedOutputs(tx, current(tx)).map(({ kind, name, mime_type, byte_length }, order) =>
            ({ index: order + 1, kind, name, mime_type, byte_length })),
        }));
      }
      const file = options.deps.store.read((tx) => readMobileAgentOutput(tx, current(tx), index));
      let image: Parameters<LaneToolImageReceiver>[0] | undefined;
      const readOptions: AttachmentReadOptions = {
        signal, addImage: addImage === undefined ? undefined : (value) => { image = value; },
      };
      let text: string;
      if ("upload_id" in file) {
        text = await readUploadedAttachment(options, file, position, readOptions);
      } else {
        const mime = mobileUploadImageMimeType(file.mime_type);
        if (mime === undefined) {
          text = await readAttachmentContent(file, position, options, readOptions);
        } else {
          readOptions.addImage?.({ data: file.data, mime_type: mime });
          text = JSON.stringify({ status: image === undefined ? "vision_unavailable" : "ok", name: file.name, mime_type: mime });
        }
      }
      signal?.throwIfAborted();
      options.deps.store.read(current);
      if (image !== undefined) addImage?.(image);
      return text;
    },
  });
  if (options.file_count > 0 || options.images.length > 0) {
    tools.push({
      name: "attach_private_input",
      label: "附上原文件",
      description: "把本次请求已有的原图或文件附到答复中，保留原始字节。kind 区分 image 与 file，两类序号分别从 1 开始。只附 ZIP 中一个原件时，使用 kind=file 并传入目录返回的 archive_entry。",
      parameters: {
        type: "object",
        additionalProperties: false,
        required: ["kind", "index"],
        properties: {
          kind: { type: "string", enum: ["file", "image"] },
          index: { type: "integer", minimum: 1 },
          archive_entry: { type: "integer", minimum: 1, description: "仅用于 kind=file 的 ZIP，取目录中的条目序号。" },
        },
      },
      execute: async (_id, args, signal) => {
        const { kind, index, archive_entry } = parseToolArguments(attachOutputArgumentsSchema, args);
        if (kind === "image" && archive_entry !== undefined) throw new AppError("invalid_request", "ZIP 条目只适用于文件附件");
        const image = kind === "image" ? options.images[index - 1] : undefined;
        const file = kind === "file" ? options.files[index - 1] : undefined;
        if (image !== undefined) {
          const uploaded = options.deps.store.read((tx) => findBoundMobileImage(tx, options.request_id, index));
          const name = uploaded?.name ?? `原图-${index}.${imageExtension(image.mime_type)}`;
          return recordFileOutput(uploaded === undefined
            ? fileOutputFromBytes({ name, mime_type: image.mime_type, kind }, Buffer.from(image.data, "base64"))
            : { ...uploadRange(options.deps.store, uploaded), name, mime_type: image.mime_type, kind }, signal);
        }
        if (file !== undefined) {
          return archive_entry === undefined ? recordOutput({ ...file, kind }) :
            recordFileOutput(await archiveEntryOutput(file, archive_entry, options.read_archive, signal), signal);
        }
        if (kind === "file" && index <= options.file_count) {
          const uploaded = options.deps.store.read((tx) => boundMobileFileUploads(tx, options.request_id)
            .find(({ file_index }) => file_index === index));
          if (uploaded !== undefined) {
            const source = { ...uploadRange(options.deps.store, uploaded), kind: "file" as const,
              name: uploaded.name, mime_type: uploaded.mime_type };
            return recordFileOutput(archive_entry === undefined ? source :
              await archiveEntryOutput(source, archive_entry, options.read_archive, signal), signal);
          }
        }
        throw new AppError("precondition_failed", "本次请求没有该附件");
      },
    });
  }
  if (options.file_count > 0) {
    tools.push({
      name: "read_private_attachment",
      label: "读取附件",
      description:
        "读取本次请求的附件。index 从 1 开始。PDF 用 page，扫描件用 pdf_mode=image。Office 用 section。CSV 和 TSV 用 table 选择行列。ZIP 用 archive_entry。文本用 offset 或 byte_offset。录音用 audio_start_ms 和 audio_duration_ms，视频转写另设 video_part=audio。视频画面用 video_time_ms，需附上时指定 attach_frame。",
      parameters: {
        type: "object",
        additionalProperties: false,
        required: ["index"],
        properties: {
          index: { type: "integer", minimum: 1 },
          page: { type: "integer", minimum: 1, description: "PDF 页码，默认 1。" },
          pdf_mode: { type: "string", enum: ["text", "image"], description: "PDF 默认读文字；需要看扫描内容时用 image。" },
          section: { type: "integer", minimum: 1, description: "Office 段落组、工作表或幻灯片序号，默认 1。" },
          archive_entry: { type: "integer", minimum: 1, description: "ZIP 目录中的条目序号。省略时列目录，offset 为已跳过的条目数。指定 PDF 或 Office 条目后，可用 page 或 section 选择位置。" },
          row: { type: "integer", minimum: 1, description: "大 XLSX 的起始行。" },
          column: { type: "integer", minimum: 1, description: "大 XLSX 的起始列，A 为 1。" },
          offset: { type: "integer", minimum: 0, description: "从正文、所选页或所选节的第几个字符开始，默认 0。" },
          byte_offset: { type: "integer", minimum: 0, description: "文本可按原文件字节偏移跳到后段。与 offset 二选一。" },
          table: delimitedReadParameter,
          audio_start_ms: { type: "integer", minimum: 0, maximum: 2_000_000_000, description: "录音起点，毫秒。默认从头。" },
          video_time_ms: { type: "integer", minimum: 0, maximum: 2_000_000_000, description: "查看视频画面的时间点，毫秒。" },
          video_part: { type: "string", enum: ["frame", "audio"], description: "视频默认查看画面，转写讲话时选择 audio。" },
          attach_frame: { type: "boolean", description: "将所选视频画面附到当前答复，默认只查看。" },
          audio_duration_ms: { type: "integer", minimum: 1, maximum: AUDIO_WINDOW_MS, description: "转写片段时长，毫秒。默认 300000。" },
          max_chars: {
            type: "integer",
            minimum: 1,
            maximum: MAX_ATTACHMENT_READ_CHARS,
          },
        },
      },
      execute: async (_id, args, signal, addImage) => {
        const parsed = parseToolArguments(readAttachmentArgumentsSchema, args);
        const file = options.deps.store.read((tx) => {
          const record = tx.findMobileAgentRequest(options.request_id);
          if (record === undefined) {
            throw new AppError("precondition_failed", "请求尚未被受理");
          }
          if (record.actor_key !== options.actor_key) {
            throw new AppError("actor_mismatch", "请求归属不符");
          }
          return boundMobileFileUploads(tx, record.request_id).find(({ file_index }) => file_index === parsed.index) ??
            readMobileAgentFile(tx, record, parsed.index);
        });
        const readOptions = { signal, addImage, recordOutput };
        if ("upload_id" in file) return readUploadedAttachment(options, file, parsed, readOptions);
        return readAttachmentContent(file, parsed, options, readOptions);
      },
    });
  }
  tools.push({
    name: "write_private_output",
    label: "生成文件",
    description:
      "把用户需要保存的文本、Markdown、JSON、CSV 或代码写成本次请求的私密文件。" +
      (options.render_pdf_report === undefined ? "" : "指定 .pdf 文件名或 application/pdf 可将纯文字正文排成 PDF。") +
      (options.render_docx_report === undefined ? "" : "指定 .docx 文件名可生成可编辑的 Word 文档。正文一行一段，支持 # 标题、## 小标题和 - 项目列表。") +
      "不要用于生成图片。",
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["name", "content"],
      properties: {
        name: {
          type: "string",
          minLength: 1,
          maxLength: MOBILE_AGENT_MAX_FILE_NAME_CHARS,
        },
        mime_type: { type: "string", minLength: 1, maxLength: 160 },
        content: { type: "string", minLength: 1 },
      },
    },
    execute: async (_id, args, signal) => {
      const parsed = parseToolArguments(writeOutputArgumentsSchema, args);
      const mimeType = normalizeMimeType(parsed.mime_type ?? "text/plain");
      if (mimeType.startsWith("image/")) {
        throw new AppError(
          "invalid_request",
          "该工具只接受文本。可用附件工具回传原图。",
        );
      }
      const extension = extname(parsed.name).toLowerCase();
      const pdf = extension === ".pdf" || mimeType === "application/pdf";
      const docx = extension === ".docx" || mimeType === OFFICE_TYPES.docx;
      if (pdf && docx) throw new AppError("invalid_request", "文件名和文档格式不一致");
      if (extension === ".xlsx" || mimeType === OFFICE_TYPES.xlsx) {
        throw new AppError("invalid_request", "生成 Excel 请使用工作簿工具，已有文件也可直接回传");
      }
      if (extension === ".pptx" || mimeType === OFFICE_TYPES.pptx) {
        throw new AppError("invalid_request", "生成 PowerPoint 请使用演示文稿工具，已有文件也可直接回传");
      }
      if (pdf || docx) {
        if (Buffer.byteLength(parsed.content, "utf8") > MOBILE_AGENT_MAX_OUTPUT_BYTES) {
          throw new AppError("payload_too_large", "报告正文超过上限");
        }
        const suffix = pdf ? ".pdf" : ".docx";
        const render = pdf ? options.render_pdf_report : options.render_docx_report;
        if (render === undefined) throw new AppError("precondition_failed", `当前宿主未启用 ${pdf ? "PDF" : "Word"} 生成`);
        const name = extension === suffix ? parsed.name :
          parsed.name.slice(0, MOBILE_AGENT_MAX_FILE_NAME_CHARS - suffix.length).trimEnd() + suffix;
        const bytes = await render({ title: name.slice(0, -suffix.length), text: parsed.content, signal });
        signal?.throwIfAborted();
        return recordFileOutput(fileOutputFromBytes({ kind: "file", name, mime_type: pdf ? "application/pdf" : OFFICE_TYPES.docx }, bytes), signal);
      }
      return recordFileOutput(fileOutputFromBytes({ kind: "file", name: parsed.name, mime_type: mimeType },
        Buffer.from(parsed.content, "utf8")), signal);
    },
  });
  if (options.image_generator !== undefined) {
    tools.push({
      name: "generate_private_image",
      label: "生成本地图片",
      description:
        "用宿主配置的本地图片模型生成一张私密图片。仅在用户明确需要图片时调用。",
      parameters: {
        type: "object",
        additionalProperties: false,
        required: ["prompt"],
        properties: {
          prompt: { type: "string", minLength: 1, maxLength: 4000 },
          name: {
            type: "string",
            minLength: 1,
            maxLength: MOBILE_AGENT_MAX_FILE_NAME_CHARS,
          },
        },
      },
      execute: async (_id, args, signal) => {
        const parsed = parseToolArguments(generateImageArgumentsSchema, args);
        const generated = await options.image_generator?.generate({
          prompt: parsed.prompt,
          signal,
        });
        if (generated === undefined) {
          throw new AppError("local_model_unavailable");
        }
        if (
          !MOBILE_AGENT_IMAGE_MIME_TYPES.includes(generated.mime_type)
        ) {
          throw new AppError("invalid_request", "本地图片格式不受支持");
        }
        const byteLength = base64ByteLength(generated.data);
        if (byteLength < 1 || byteLength > MOBILE_UPLOAD_MAX_BYTES) {
          throw new AppError("payload_too_large", "生成图片超过上限");
        }
        return recordFileOutput(fileOutputFromBytes({
          kind: "image",
          name: parsed.name ?? `pi-image.${imageExtension(generated.mime_type)}`,
          mime_type: generated.mime_type,
        }, Buffer.from(generated.data, "base64")), signal);
      },
    });
  }
  return tools;
}
