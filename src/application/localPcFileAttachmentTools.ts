import { randomUUID } from "node:crypto";
import { basename } from "node:path";
import { z } from "zod";
import { AppError, isAppError } from "../contracts/errors.js";
import { MOBILE_UPLOAD_MAX_BYTES } from "../contracts/mobileUploads.js";
import { parseInput } from "../contracts/schemas.js";
import { TABLE_PREVIEW_COLUMNS, TABLE_PREVIEW_ROWS } from "../contracts/tablePreview.js";
import type { LaneToolDefinition, LaneToolImageReceiver } from "../ports/laneRunner.js";
import type { ReadPrivateWorkbookWindow } from "../ports/privateOfficeReader.js";
import type { PrivatePcFileRange, PrivatePcHistoryResult, PrivatePcLocalFileReference } from "../ports/privatePcFiles.js";
import type { PrivateLaneToolProvider } from "./mobileAgentRequestService.js";
import {
  attachmentReadPositionSchema, DEFAULT_ATTACHMENT_READ_CHARS, mobileAgentFileMimeType, mobileAgentPreviewKind, officeFormat,
  pdfReadPositionSchema, readAudioAttachment, readPdfAttachment, readVideoAttachment,
  sanitizeMobileAgentFileName, type AttachmentTextReaders,
} from "./mobileAgentAttachments.js";
import { limitCellText } from "./privateTextWindow.js";
import { requirePairedDeviceActor } from "./support.js";

const operation = z.enum(["attach", "open"]).optional();
const filePath = { path: z.string().min(1).max(4096).describe("Absolute path from a PC file search or the user's request.") };
const fileRef = { file_ref: z.uuid().describe("Handle from search_local_pc_file_history in this request.") };
const attachInput = z.union([
  z.strictObject({ ...filePath, operation }),
  z.strictObject({ ...fileRef, operation }),
]);
const pdfInput = z.union([
  pdfReadPositionSchema.extend(filePath),
  pdfReadPositionSchema.extend(fileRef),
]);
const mediaPosition = attachmentReadPositionSchema.pick({
  offset: true,
  audio_start_ms: true,
  audio_duration_ms: true,
  video_time_ms: true,
  video_part: true,
  attach_frame: true,
  max_chars: true,
});
const mediaInput = z.union([
  mediaPosition.extend(filePath),
  mediaPosition.extend(fileRef),
]);
const officePosition = attachmentReadPositionSchema.pick({ section: true, offset: true, max_chars: true }).extend({
  worksheet: z.strictObject({
    row: z.number().int().min(1).max(1_048_576).default(1),
    column: z.number().int().min(1).max(16_384).default(1),
    row_count: z.number().int().min(1).max(TABLE_PREVIEW_ROWS).optional(),
    column_count: z.number().int().min(1).max(TABLE_PREVIEW_COLUMNS).optional(),
  }).optional(),
});
const officeInput = z.union([officePosition.extend(filePath), officePosition.extend(fileRef)]);
const historyInput = z.strictObject({
  query: z.string().trim().min(1).max(180).optional(),
  request_query: z.string().trim().min(1).max(180).optional(),
  scope: z.enum(["current_conversation", "all_conversations"]).default("all_conversations"),
  limit: z.number().int().min(1).max(30).default(10),
});

export function createLocalPcFileAttachmentTools(
  openFile: (path: string, version?: string) => PrivatePcFileRange,
  readers: AttachmentTextReaders & {
    readonly read_workbook_window?: ReadPrivateWorkbookWindow;
  },
): PrivateLaneToolProvider {
  return {
    toolsFor(actor, {
      record_file_output: recordFileOutput, record_pc_file: recordPcFile,
      find_local_pc_file_history: findHistory, record_artifact: recordArtifact, record_output: recordOutput,
    }) {
      requirePairedDeviceActor(actor);
      if (recordFileOutput === undefined || recordPcFile === undefined) return [];
      const handles = new Map<string, PrivatePcHistoryResult<PrivatePcLocalFileReference>["matches"][number]>();
      const readVersions = new Map<string, string>();
      const locate = (input: { path: string } | { file_ref: string }) => {
        const prior = "file_ref" in input ? handles.get(input.file_ref) : undefined;
        const path = "path" in input ? input.path : prior?.reference.local_path;
        if (path === undefined) throw new AppError("precondition_failed", "请在本次对话先查找电脑原件");
        const name = prior?.reference.file.name ?? sanitizeMobileAgentFileName(basename(path));
        return { path, name, prior };
      };
      const readVersionedFile = async (
        { path, name, prior }: ReturnType<typeof locate>, signal: AbortSignal | undefined,
        read: (file: PrivatePcFileRange) => Promise<{ status: string } & Record<string, unknown>>,
      ) => {
        signal?.throwIfAborted();
        let file: PrivatePcFileRange | undefined;
        try {
          prior?.assertAvailable();
          file = openFile(path, prior?.reference.version ?? readVersions.get(path));
          readVersions.set(path, file.version);
          const result = await read(file);
          signal?.throwIfAborted();
          prior?.assertAvailable();
          file.verify();
          return { ...result, name };
        } catch (error) {
          if (isAppError(error) && error.code === "precondition_failed") {
            return { status: "file_changed_or_unavailable", name };
          }
          throw error;
        } finally {
          file?.close();
        }
      };
      const historyTools: LaneToolDefinition[] = findHistory === undefined ? [] : [{
        name: "search_local_pc_file_history",
        label: "查找对话中的电脑原件",
        description: "Find computer files previously opened through live links. Use scope=current_conversation for a file opened earlier in this conversation, without requiring its name. Use all_conversations for other conversations on this device. Optional query matches the filename, and request_query matches the earlier question. Pass file_ref to the local file reader or attachment tool in this request. Use find to locate the current version on disk.",
        parameters: z.toJSONSchema(historyInput, { io: "input" }),
        async execute(_id, args, signal) {
          signal?.throwIfAborted();
          const { matches, ...bounds } = findHistory(parseInput(historyInput, args));
          return JSON.stringify({ ...bounds, files: matches.map((entry) => {
            const file_ref = randomUUID();
            handles.set(file_ref, entry);
            return { file_ref, name: entry.reference.file.name, requested_at: entry.requested_at };
          }) });
        },
      }];
      const pdfTools: LaneToolDefinition[] = readers.read_pdf_page === undefined ? [] : [{
        name: "read_local_pc_pdf",
        label: "按页读取电脑 PDF",
        description: "Read a PDF already located on this computer using its absolute path or a file_ref from local file history. Read page 1 first to learn page_count, then read the remaining relevant pages. Use offset or next_offset to continue a long page. For scanned pages without extractable text, use pdf_mode=image when vision is available. Cite page numbers and identify pages you could not check.",
        parameters: z.toJSONSchema(pdfInput, { io: "input" }),
        async execute(_id, args, signal, addImage) {
          const input = parseInput(pdfInput, args);
          const source = locate(input);
          if (mobileAgentFileMimeType(source.name) !== "application/pdf") {
            throw new AppError("invalid_request", "请选择 PDF 文件");
          }
          let image: Parameters<LaneToolImageReceiver>[0] | undefined;
          const result = await readVersionedFile(source, signal, (file) =>
            readPdfAttachment(file, input, readers, {
              signal, addImage: addImage === undefined ? undefined : (value) => { image = value; },
            }));
          if (result.status === "ok" && image !== undefined) addImage?.(image);
          return JSON.stringify(result);
        },
      }];
      const readOffice = readers.read_office_section;
      const readWorkbook = readers.read_workbook_window;
      const officeTools: LaneToolDefinition[] = readOffice === undefined || readWorkbook === undefined ? [] : [{
        name: "read_local_pc_office",
        label: "读取电脑 Office 原件",
        description: "Read a DOCX, PPTX or XLSX by absolute path or local history file_ref. Start at section 1 and use section_count to continue. For documents and slides, continue using next_offset. For XLSX, section selects the sheet and worksheet selects a row and column window. Reading does not copy the file into the conversation.",
        parameters: z.toJSONSchema(officeInput, { io: "input" }),
        async execute(_id, args, signal) {
          const input = parseInput(officeInput, args);
          const source = locate(input);
          const mime_type = mobileAgentFileMimeType(source.name);
          const format = officeFormat(source.name, mime_type);
          if (format === undefined) throw new AppError("invalid_request", "请选择 DOCX、PPTX 或 XLSX 文件");
          const { section, offset, worksheet } = input;
          if (format === "xlsx" && offset !== 0) throw new AppError("invalid_request", "请按行列继续读取工作簿");
          if (format !== "xlsx" && worksheet !== undefined) throw new AppError("invalid_request", "只有工作簿支持行列窗口");
          const max_chars = input.max_chars ?? DEFAULT_ATTACHMENT_READ_CHARS;
          return JSON.stringify(await readVersionedFile(source, signal, async (file) => {
            const metadata = { mime_type, section };
            if (format !== "xlsx") {
              const result = await readOffice(file, format, { section, offset, max_chars }, signal);
              return { ...metadata, ...result,
                ...(result.status === "ok" ? { truncated: result.next_offset !== undefined } : {}) };
            }
            const position = worksheet ?? { row: 1, column: 1 };
            const result = await readWorkbook(file, section, { row: position.row, column: position.column,
              ...(worksheet?.row_count === undefined ? {} : { row_count: worksheet.row_count }),
              ...(worksheet?.column_count === undefined ? {} : { column_count: worksheet.column_count }),
            }, signal);
            const window = result.status === "ok" ? result.worksheet : undefined;
            if (window?.status !== "ok") return { ...metadata, ...result, row: position.row, column: position.column };
            const cells = limitCellText(window.rows, max_chars);
            return { ...metadata, ...result, row: position.row, column: position.column,
              worksheet: { ...window, rows: cells.values, clipped: window.clipped || cells.clipped } };
          }));
        },
      }];
      const mediaTools: LaneToolDefinition[] = readers.transcribe_audio === undefined &&
          readers.read_video_frame === undefined && readers.read_video_audio === undefined ? [] : [{
        name: "read_local_pc_media",
        label: "读取电脑录音或视频",
        description: "Read an audio or video file found on this computer using its absolute path or a local history file_ref. Audio is transcribed for the selected window. Video can return one frame, optionally attach that frame to this reply, or transcribe a selected audio window when local transcription is configured. Use the Pi find tool to locate an unknown path first.",
        parameters: z.toJSONSchema(mediaInput, { io: "input" }),
        async execute(_id, args, signal, addImage) {
          const input = parseInput(mediaInput, args);
          const source = locate(input);
          const mime_type = mobileAgentFileMimeType(source.name);
          const preview = mobileAgentPreviewKind(source.name, mime_type);
          if (preview !== "audio" && preview !== "video") {
            throw new AppError("invalid_request", "请选择录音或视频文件");
          }
          const position = attachmentReadPositionSchema.parse({
            offset: input.offset,
            audio_start_ms: input.audio_start_ms,
            audio_duration_ms: input.audio_duration_ms,
            video_time_ms: input.video_time_ms,
            video_part: input.video_part,
            attach_frame: input.attach_frame,
            max_chars: input.max_chars,
          });
          const result = await readVersionedFile(source, signal, async (file) => {
            const item = { name: source.name, mime_type };
            return preview === "audio"
              ? readAudioAttachment(item, file, position, readers.transcribe_audio, signal)
              : readVideoAttachment(item, file, position, readers, {
                  signal,
                  addImage,
                  recordOutput,
                });
          });
          return JSON.stringify({ ...result, mime_type });
        },
      }];
      return [...historyTools, ...pdfTools, ...officeTools, ...mediaTools, {
        name: "attach_local_pc_file",
        label: "将电脑原件附到此对话",
        description: "Provide an original file link or a requested file copy with this reply. For questions about file contents, use the local file readers directly. Pass an absolute path or a file_ref from this request. Select operation=open for a live preview, or operation=attach when the user wants a copy. Without an operation, paths save a copy and file_ref opens a link. Use inspect_current_output to check a saved copy in the current turn.",
        parameters: z.toJSONSchema(attachInput),
        async execute(_id, args, signal) {
          const input = parseInput(attachInput, args);
          const { path, name, prior } = locate(input);
          const action = input.operation ?? (prior === undefined ? "attach" : "open");
          const mime_type = mobileAgentFileMimeType(name);
          const kind = mobileAgentPreviewKind(name, mime_type) === "image" ? "image" : "file";
          signal?.throwIfAborted();
          let source: PrivatePcFileRange | undefined;
          try {
            prior?.assertAvailable();
            const file = openFile(path, prior?.reference.version ?? readVersions.get(path));
            source = file;
            const verify = () => {
              prior?.assertAvailable();
              file.verify();
            };
            const link = action === "open" || file.byte_length > MOBILE_UPLOAD_MAX_BYTES;
            if (link) {
              verify();
              recordPcFile({ file: { name }, local_path: path, version: file.version });
            } else {
              await recordFileOutput({ ...file, name, mime_type, kind, verify }, signal);
            }
            if (prior !== undefined) {
              recordArtifact?.({ kind: "mobile_agent_request", object_id: prior.request_id, revision: 1 });
            }
            return JSON.stringify({ status: link ? "linked" : "attached", name, mime_type, byte_length: file.byte_length });
          } catch (error) {
            if ((prior !== undefined || readVersions.has(path)) && isAppError(error) && error.code === "precondition_failed") {
              return JSON.stringify({ status: "file_changed_or_unavailable" });
            }
            throw error;
          } finally {
            source?.close();
          }
        },
      }];
    },
  };
}
