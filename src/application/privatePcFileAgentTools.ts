import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { CourseFileSnapshot } from "../contracts/course.js";
import { AppError } from "../contracts/errors.js";
import { MOBILE_AGENT_MAX_FILE_BYTES } from "../contracts/mobile.js";
import { TABLE_PREVIEW_COLUMNS, TABLE_PREVIEW_ROWS } from "../contracts/tablePreview.js";
import type { PrivatePcFile, PrivatePcFileSource } from "../ports/privatePcFiles.js";
import type { LaneToolImageReceiver } from "../ports/laneRunner.js";
import {
  archiveEntryOutput, attachmentReadPositionSchema, DEFAULT_ATTACHMENT_READ_CHARS, mobileAgentFileMimeType, mobileAgentPreviewKind,
  officeFormat, readArchiveAttachment, readAttachmentContent, readAttachmentTable, readAudioAttachment, readPdfAttachment, readVideoAttachment,
  type AttachmentTextReaders,
} from "./mobileAgentAttachments.js";
import type { PrivateLaneToolProvider } from "./mobileAgentRequestService.js";
import type { ReadPrivateWorkbookWindow } from "../ports/privateOfficeReader.js";
import { requirePairedDeviceActor } from "./support.js";
import { limitCellText, readTextWindow } from "./privateTextWindow.js";

const searchSchema = z.strictObject({
  search_in: z.enum(["current", "history"]).default("current").describe(
    "current 查找共享目录的当前文件。history 找回以前在手机对话中登记的电脑原件和当时的版本。",
  ),
  query: z.string().trim().min(1).max(160).optional(),
  content_query: z.string().trim().min(1).max(160).optional().describe("在当前共享文本中查找这一段原文。"),
  max_files: z.number().int().min(1).max(128).default(32).describe("正文搜索最多检查多少个文本文件。"),
  max_chars_per_file: z.number().int().min(256).max(128_000).default(32_000).describe("正文搜索每个文件最多检查多少字符。"),
  folder_id: z.string().min(1).max(64).optional(),
  relative_path: z.string().trim().min(1).max(1024).optional().describe(
    "用户已共享根内的相对路径。文件直接定位，目录只搜索其内部；不填则从共享根搜索。",
  ),
  limit: z.number().int().min(1).max(30).default(12),
});
const targetSchema = z.strictObject({ file_id: z.string().min(1).max(64) });
const workbookPosition = {
  row: z.number().int().min(1).max(1_048_576).optional(),
  column: z.number().int().min(1).max(16_384).optional().describe("工作表列号，从 A=1 开始。"),
};
const useSchema = z.discriminatedUnion("operation", [
  targetSchema.extend(attachmentReadPositionSchema.shape).extend({ operation: z.literal("read"), ...workbookPosition,
    row_count: z.number().int().min(1).max(TABLE_PREVIEW_ROWS).optional(),
    column_count: z.number().int().min(1).max(TABLE_PREVIEW_COLUMNS).optional(),
  }),
  targetSchema.extend({ operation: z.literal("attach"), archive_entry: z.number().int().min(1).optional() }),
  targetSchema.extend({ operation: z.literal("preview"), page: attachmentReadPositionSchema.shape.page }),
  targetSchema.extend({ operation: z.literal("open"), page: attachmentReadPositionSchema.shape.page,
    section: attachmentReadPositionSchema.shape.section, ...workbookPosition }),
]);

function fileLocation(file: PrivatePcFile): string {
  return `${file.folder_id}/${file.relative_path}`;
}

function referenceFile(file: PrivatePcFile): PrivatePcFile {
  return {
    folder_id: file.folder_id,
    folder_label: file.folder_label,
    relative_path: file.relative_path,
    name: file.name,
  };
}

type PcFileSearch = z.output<typeof searchSchema>;

async function searchPcFileContent(
  source: PrivatePcFileSource,
  search: PcFileSearch & { readonly content_query: string },
  signal?: AbortSignal,
) {
  const { matches: candidates, partial_reasons, folders, unavailable_folders } = source.search(
    search.query ?? "", search.max_files, search.folder_id, search.relative_path,
    (name) => mobileAgentPreviewKind(name, mobileAgentFileMimeType(name)) === "text",
  );
  const reasons = new Set<string>(partial_reasons.map((reason) => reason === "result_limit" ? "file_limit" : reason));
  const escaped = search.content_query.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  const needle = new RegExp(escaped, "iu");
  const matches: { file: PrivatePcFile; version: string; match_offset: number }[] = [];
  let scannedFiles = 0;
  for (const { version, ...candidate } of candidates) {
    if (matches.length >= search.limit) {
      reasons.add("result_limit");
      break;
    }
    signal?.throwIfAborted();
    scannedFiles++;
    try {
      const file = source.openRange(candidate, version);
      try {
        const text = await readTextWindow(file, { offset: 0, maxChars: search.max_chars_per_file }, signal);
        file.verify();
        if (text.status !== "ok") {
          reasons.add("unsupported_text");
          continue;
        }
        if (text.truncated) reasons.add("content_limit");
        const found = needle.exec(text.content);
        if (found !== null) {
          matches.push({
            file: { ...candidate, byte_length: file.byte_length, modified_at: file.modified_at },
            version: file.version,
            match_offset: found.index,
          });
        }
      } finally {
        file.close();
      }
    } catch (error) {
      signal?.throwIfAborted();
      if (!(error instanceof AppError)) throw error;
      reasons.add(error.code === "payload_too_large" ? "content_limit" : "unavailable");
    }
  }
  return { matches, folders, unavailable_folders, scanned_files: scannedFiles,
    partial: reasons.size > 0, partial_reasons: [...reasons] };
}

export function createPrivatePcFileTools(
  source: PrivatePcFileSource,
  readers: AttachmentTextReaders & { readonly read_workbook_window?: ReadPrivateWorkbookWindow },
): PrivateLaneToolProvider {
  const sharedFolderIds = new Set(source.folders.map(({ id }) => id));
  return {
    toolsFor(actor, {
      record_output: recordOutput, record_pc_file: recordPcFile,
      record_file_output: recordFileOutput, find_pc_file_history: findPcFileHistory,
    }) {
      requirePairedDeviceActor(actor);
      if (recordOutput === undefined) return [];
      const files = new Map<string, PrivatePcFile>();
      const fileIds = new Map<string, string>();
      const versions = new Map<string, CourseFileSnapshot>();
      const rangeVersions = new Map<string, string>();
      const historyAccess = new Map<string, () => void>();
      return [
        {
          name: "search_private_pc_files",
          label: "查找电脑共享文件",
          description: "查找电脑共享文件。用 query 匹配文件名或路径，用 relative_path 指定共享目录内的位置。只记得一段正文时，给 content_query 搜索当前 UTF-8 或带 BOM 的 UTF-16 文本。命中的 match_offset 可传给 use_private_pc_file 的 offset。每个结果绑定查到的版本。partial 表示还有未检查的文件或内容，可缩小范围或调整 max_files、max_chars_per_file。用户提到上次打开过的电脑文件时，用 search_in=history 找回当时的原件版本和已打开的位置。",
          parameters: z.toJSONSchema(searchSchema, { io: "input" }),
          execute: async (_id, args, signal) => {
            const parsed = searchSchema.safeParse(args);
            if (!parsed.success) throw new AppError("invalid_request", "请用短关键词查找文件");
            const { query, limit, folder_id, relative_path, search_in, content_query } = parsed.data;
            signal?.throwIfAborted();
            if (content_query !== undefined) {
              if (search_in !== "current") throw new AppError("invalid_request", "正文搜索适用于当前共享文件");
              const { matches, ...status } = await searchPcFileContent(source, { ...parsed.data, content_query }, signal);
              return JSON.stringify({ ...status, matches: matches.map(({ file, version, match_offset }) => {
                const fileId = randomUUID();
                files.set(fileId, file);
                rangeVersions.set(fileId, version);
                return { ...file, file_id: fileId, mime_type: mobileAgentFileMimeType(file.name), match_offset };
              }) });
            }
            if (search_in === "history") {
              const result = findPcFileHistory?.({ query, limit, folder_id, relative_path, shared_folder_ids: sharedFolderIds });
              if (result === undefined) return JSON.stringify({ matches: [], partial: false, partial_reasons: [] });
              const { matches, ...bounds } = result;
              return JSON.stringify({ ...bounds, matches: matches.map(({ reference, requested_at, assertAvailable }) => {
                const { file, version, ...position } = reference;
                const fileId = randomUUID();
                files.set(fileId, file);
                rangeVersions.set(fileId, version);
                historyAccess.set(fileId, assertAvailable);
                return { ...file, ...position, file_id: fileId, mime_type: mobileAgentFileMimeType(file.name), requested_at };
              }) });
            }
            const { matches, ...status } = source.search(query ?? "", limit, folder_id, relative_path);
            return JSON.stringify({ ...status, matches: matches.map(({ version, ...file }) => {
              const location = fileLocation(file);
              const previousId = fileIds.get(location);
              const fileId = previousId !== undefined && version === rangeVersions.get(previousId)
                ? previousId
                : randomUUID();
              fileIds.set(location, fileId);
              files.set(fileId, file);
              rangeVersions.set(fileId, version);
              return { file_id: fileId, name: file.name, folder_id: file.folder_id, folder_label: file.folder_label, relative_path: file.relative_path,
                mime_type: mobileAgentFileMimeType(file.name),
                ...(file.byte_length === undefined ? {} : { byte_length: file.byte_length }),
                ...(file.modified_at === undefined ? {} : { modified_at: file.modified_at }) };
            }) });
          },
        },
        {
          name: "refresh_private_pc_file",
          label: "刷新电脑共享文件版本",
          description: "文件在原位置更新后，用本次搜索得到的文件标识重新绑定当前版本并返回大小和修改时间。随后可继续读取或回传；文件移动或删除时需要重新搜索。",
          parameters: z.toJSONSchema(targetSchema, { io: "input" }),
          execute: async (_id, args) => {
            const parsed = targetSchema.safeParse(args);
            if (!parsed.success) throw new AppError("invalid_request", "请使用已登记的电脑文件标识");
            const entry = files.get(parsed.data.file_id);
            if (entry === undefined) return JSON.stringify({ status: "not_found" });
            historyAccess.get(parsed.data.file_id)?.();
            const current = source.openRange(entry);
            try {
              current.verify();
              versions.delete(parsed.data.file_id);
              rangeVersions.set(parsed.data.file_id, current.version);
              return JSON.stringify({ status: "refreshed", name: entry.name,
                mime_type: mobileAgentFileMimeType(entry.name), byte_length: current.byte_length,
                modified_at: current.modified_at });
            } finally {
              current.close();
            }
          },
        },
        {
          name: "use_private_pc_file",
          label: "使用电脑共享文件",
          description: "使用本次搜索的文件标识。历史文件按登记版本读取。open 登记原件在手机预览。read 可按 byte_offset 读文本、按 page 读 PDF、按 section、row 和 column 读 XLSX，CSV 和 TSV 用 table 选择行列。ZIP 用 archive_entry 选条目。录音用 audio_start_ms 和 audio_duration_ms，视频转写另设 video_part=audio。视频画面用 video_time_ms，需附上时指定 attach_frame。preview 附回 PDF 单页图片。attach 保存原件，加 archive_entry 可只附 ZIP 中一个文件。原地更新后可刷新版本；移动或删除时重新搜索。",
          parameters: z.toJSONSchema(useSchema, { io: "input" }),
          execute: async (_id, args, signal, addImage) => {
            const parsed = useSchema.safeParse(args);
            if (!parsed.success) throw new AppError("invalid_request", "请使用已登记的电脑文件标识");
            const input = parsed.data;
            const entry = files.get(input.file_id);
            if (entry === undefined) return JSON.stringify({ status: "not_found" });
            const assertHistoryAvailable = historyAccess.get(input.file_id);
            const openRange = () => {
              assertHistoryAvailable?.();
              const range = source.openRange(entry, rangeVersions.get(input.file_id));
              return assertHistoryAvailable === undefined ? range : { ...range, verify() {
                range.verify();
                assertHistoryAvailable();
              } };
            };
            signal?.throwIfAborted();
            const mimeType = mobileAgentFileMimeType(entry.name);
            const previewKind = mobileAgentPreviewKind(entry.name, mimeType);
            const workbook = officeFormat(entry.name, mimeType) === "xlsx";
            if (input.operation === "preview" && mimeType !== "application/pdf") {
              return JSON.stringify({ status: "unsupported", reason: "not_pdf" });
            }
            let bytes: Uint8Array;
            try {
              if (input.operation === "attach" && (recordFileOutput !== undefined || input.archive_entry !== undefined)) {
                if (recordFileOutput === undefined) return JSON.stringify({ status: "unsupported" });
                const range = openRange();
                try {
                  const source = { ...range, name: entry.name, mime_type: mimeType };
                  const output = input.archive_entry === undefined
                    ? { ...source, kind: previewKind === "image" ? "image" as const : "file" as const }
                    : await archiveEntryOutput(source, input.archive_entry, readers.read_archive, signal);
                  await recordFileOutput(output, signal);
                  rangeVersions.set(input.file_id, range.version);
                  return JSON.stringify({ status: "attached", name: output.name, mime_type: output.mime_type });
                } finally {
                  range.close();
                }
              }
              if (input.operation === "open" && !workbook && mimeType !== "application/pdf") {
                if (recordPcFile === undefined) return JSON.stringify({ status: "unsupported" });
                const range = openRange();
                try {
                  range.verify();
                  recordPcFile({ file: referenceFile(entry), version: range.version });
                  rangeVersions.set(input.file_id, range.version);
                  return JSON.stringify({ status: "linked", name: entry.name,
                    byte_length: range.byte_length, modified_at: range.modified_at });
                } finally {
                  range.close();
                }
              }
              if (input.operation === "read" && mimeType === "application/zip") {
                const file = openRange();
                try {
                  let image: Parameters<LaneToolImageReceiver>[0] | undefined;
                  const archive = await readArchiveAttachment(file, input, readers, {
                    signal,
                    addImage: addImage === undefined ? undefined : (value) => { image = value; },
                  });
                  file.verify();
                  rangeVersions.set(input.file_id, file.version);
                  if (image !== undefined) addImage?.(image);
                  return JSON.stringify({ name: entry.name, mime_type: mimeType, byte_length: file.byte_length, archive });
                } finally {
                  file.close();
                }
              }
              if (input.operation === "read" && (previewKind === "text" || input.table !== undefined)) {
                if (input.pdf_mode === "image") return JSON.stringify({ status: "unsupported", reason: "not_pdf" });
                const file = openRange();
                try {
                  const result = input.table !== undefined
                    ? await readAttachmentTable({ name: entry.name, mime_type: mimeType }, file, input.table, input, signal)
                    : await readTextWindow(file, {
                      offset: input.offset,
                      byte_offset: input.byte_offset,
                      maxChars: input.max_chars ?? DEFAULT_ATTACHMENT_READ_CHARS,
                    }, signal);
                  file.verify();
                  rangeVersions.set(input.file_id, file.version);
                  return JSON.stringify({ name: entry.name, mime_type: mimeType, byte_length: file.byte_length, ...result });
                } finally {
                  file.close();
                }
              }
              if (input.operation === "read" && previewKind === "audio") {
                const file = openRange();
                try {
                  const result = await readAudioAttachment({ name: entry.name, mime_type: mimeType },
                    file, input, readers.transcribe_audio, signal);
                  file.verify();
                  rangeVersions.set(input.file_id, file.version);
                  return JSON.stringify({ name: entry.name, mime_type: mimeType, byte_length: file.byte_length, ...result });
                } finally {
                  file.close();
                }
              }
              if (input.operation === "read" && previewKind === "video") {
                const file = openRange();
                try {
                  const result = await readVideoAttachment({ name: entry.name, mime_type: mimeType },
                    file, input, readers, { signal, addImage, recordOutput });
                  rangeVersions.set(input.file_id, file.version);
                  return JSON.stringify({ name: entry.name, mime_type: mimeType, byte_length: file.byte_length, ...result });
                } finally {
                  file.close();
                }
              }
              if (mimeType === "application/pdf" && input.operation !== "attach") {
                const pdf = openRange();
                try {
                  rangeVersions.set(input.file_id, pdf.version);
                  if (input.operation === "open") {
                    if (recordPcFile === undefined) return JSON.stringify({ status: "unsupported" });
                    pdf.verify();
                    recordPcFile({ file: referenceFile(entry), version: pdf.version, page: input.page });
                    return JSON.stringify({ status: "linked", name: entry.name, page: input.page,
                      byte_length: pdf.byte_length, modified_at: pdf.modified_at });
                  }
                  if (input.operation === "preview") {
                    const render = readers.render_pdf_page;
                    if (render === undefined) return JSON.stringify({ status: "unsupported" });
                    const page = await render(pdf, input.page);
                    signal?.throwIfAborted();
                    pdf.verify();
                    if (page.status !== "ok") return JSON.stringify(page);
                    const name = `${entry.name.slice(0, 140)} · 第 ${input.page} 页.png`;
                    recordOutput({ kind: "image", name, mime_type: "image/png", data: Buffer.from(page.png).toString("base64") });
                    return JSON.stringify({ status: "attached", name, page: input.page, page_count: page.page_count });
                  }
                  let image: Parameters<LaneToolImageReceiver>[0] | undefined;
                  const result = await readPdfAttachment(pdf, input, readers, {
                    signal,
                    addImage: addImage === undefined ? undefined : (value) => { image = value; },
                  });
                  pdf.verify();
                  if (image !== undefined) addImage?.(image);
                  return JSON.stringify({ ...result, name: entry.name, mime_type: mimeType, byte_length: pdf.byte_length });
                } finally {
                  pdf.close();
                }
              }
              if (workbook && (input.operation === "read" || input.operation === "open")) {
                const readWindow = readers.read_workbook_window;
                if (readWindow === undefined) return JSON.stringify({ status: "unsupported" });
                const file = openRange();
                try {
                  const position = { row: input.row ?? 1, column: input.column ?? 1 };
                  const section = input.section;
                  const metadata = { name: entry.name, mime_type: mimeType, byte_length: file.byte_length,
                    modified_at: file.modified_at, section };
                  rangeVersions.set(input.file_id, file.version);
                  if (input.operation === "read" && input.row === undefined && input.column === undefined &&
                      input.row_count === undefined && input.column_count === undefined &&
                      file.byte_length <= MOBILE_AGENT_MAX_FILE_BYTES && readers.read_office_section !== undefined) {
                    const result = await readers.read_office_section(Buffer.from(file.read(0, file.byte_length)), "xlsx", {
                      section, offset: input.offset, max_chars: input.max_chars ?? DEFAULT_ATTACHMENT_READ_CHARS,
                    });
                    signal?.throwIfAborted();
                    file.verify();
                    if (result.status !== "office_too_large" || input.offset > 0) {
                      return JSON.stringify({ ...metadata, ...result,
                        ...(result.status === "ok" ? { truncated: result.next_offset !== undefined } : {}) });
                    }
                  }
                  if (input.operation === "read" && input.offset > 0) {
                    return JSON.stringify({ ...metadata, status: "unsupported", reason: "use_worksheet_position" });
                  }
                  const windowPosition = input.operation === "open" ? position : { ...position,
                    ...(input.row_count === undefined ? {} : { row_count: input.row_count }),
                    ...(input.column_count === undefined ? {} : { column_count: input.column_count }) };
                  const result = await readWindow(file, section, windowPosition, signal);
                  signal?.throwIfAborted();
                  file.verify();
                  if (input.operation === "open") {
                    if (result.status === "section_out_of_range") return JSON.stringify({ ...metadata, ...result });
                    if (result.status === "ok" && result.worksheet?.status === "out_of_range") {
                      return JSON.stringify({ ...metadata, status: "out_of_range", ...position });
                    }
                    if (recordPcFile === undefined) return JSON.stringify({ status: "unsupported" });
                    recordPcFile({ file: referenceFile(entry), version: file.version, section, ...position });
                    return JSON.stringify({ ...metadata, status: "linked", ...position, preview_status: result.status,
                      ...(result.status === "ok" ? { section_count: result.section_count } : {}) });
                  }
                  if (result.status !== "ok" || result.worksheet?.status !== "ok") {
                    return JSON.stringify({ ...metadata, ...result, ...position });
                  }
                  const window = result.worksheet;
                  const cellText = limitCellText(window.rows, input.max_chars ?? DEFAULT_ATTACHMENT_READ_CHARS);
                  return JSON.stringify({ ...metadata, status: "ok", title: result.title, section_count: result.section_count,
                    ...position, rows: cellText.values, row_numbers: window.rowNumbers, column_count: window.columnCount,
                    next_row: window.nextRow, previous_row: window.previousRow, next_column: window.nextColumn,
                    clipped: window.clipped || cellText.clipped });
                } finally {
                  file.close();
                }
              }
              const range = openRange();
              try {
                const version = versions.get(input.file_id) ?? source.snapshot(entry, MOBILE_AGENT_MAX_FILE_BYTES);
                bytes = source.read(entry, version, MOBILE_AGENT_MAX_FILE_BYTES);
                range.verify();
                rangeVersions.set(input.file_id, range.version);
                versions.set(input.file_id, version);
              } finally {
                range.close();
              }
            } catch (error) {
              if (error instanceof AppError && error.code === "invalid_request") throw error;
              if (error instanceof AppError && error.code === "payload_too_large") {
                return JSON.stringify({ status: "file_too_large" });
              }
              if (error instanceof AppError && error.code !== "capacity_exceeded") {
                const changed = versions.has(input.file_id) || rangeVersions.has(input.file_id);
                return JSON.stringify({ status: changed ? "file_changed_or_unavailable" : "file_unavailable" });
              }
              throw error;
            }
            signal?.throwIfAborted();
            const file = { name: entry.name, mime_type: mimeType, data: Buffer.from(bytes).toString("base64") };
            if (input.operation === "read") return readAttachmentContent(file, input, readers, { signal, addImage });
            const kind = mobileAgentPreviewKind(file.name, file.mime_type) === "image" ? "image" : "file";
            recordOutput({ ...file, kind });
            return JSON.stringify({ status: "attached", name: file.name, mime_type: file.mime_type });
          },
        },
      ];
    },
  };
}
