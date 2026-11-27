import { extname } from "node:path";
import { z } from "zod";
import { AppError } from "../contracts/errors.js";
import { MOBILE_AGENT_MAX_FILE_NAME_CHARS, MOBILE_AGENT_MAX_OUTPUT_BYTES } from "../contracts/mobile.js";
import type { RenderPrivateWorkbook } from "../ports/privateWorkbookWriter.js";
import { mobileAgentFileMimeType, sanitizeMobileAgentFileName } from "./mobileAgentAttachments.js";
import type { PrivateLaneToolProvider } from "./mobileAgentRequestService.js";
import { requirePairedDeviceActor } from "./support.js";
import { fileOutputFromBytes } from "./mobileUploadSource.js";

const MAX_CELLS = 50_000;
const worksheetName = z.string().trim().min(1).max(31).refine((name) =>
  !/[\\/?*:\[\]\u0000-\u001f\ufffe\uffff]/u.test(name) &&
  !name.startsWith("'") && !name.endsWith("'") && name.toLowerCase() !== "history");
const workbookCell = z.union([
  z.string().max(32_767),
  z.number(),
  z.boolean(),
  z.null(),
]);
const workbookInputSchema = z.strictObject({
  name: z.string().trim().min(1).max(MOBILE_AGENT_MAX_FILE_NAME_CHARS).describe("以 .xlsx 结尾的文件名。"),
  sheets: z.array(z.strictObject({
    name: worksheetName.describe("工作表名称，工作簿内唯一。"),
    rows: z.array(z.array(workbookCell).max(16_384)).min(1).max(MAX_CELLS)
      .describe("按行排列的单元格。可用字符串、数值、布尔值和表示空值的 null。"),
    header_row: z.boolean().optional().describe("首行是列标题时设为 true。"),
  })).min(1).max(16),
});

export function createPrivateWorkbookAgentTools(renderWorkbook: RenderPrivateWorkbook): PrivateLaneToolProvider {
  return {
    toolsFor(actor, { record_output: recordOutput, record_file_output: recordFileOutput }) {
      requirePairedDeviceActor(actor);
      if (recordOutput === undefined && recordFileOutput === undefined) return [];
      return [{
        name: "write_private_workbook",
        label: "生成 Excel 工作簿",
        description: "将用户提供或本次任务查到的数据生成可预览、可编辑的 .xlsx 文件，并附到当前答复。支持多张工作表、数字、文本、布尔值和空单元格。以等号开头的文本也按原文字保存。",
        parameters: z.toJSONSchema(workbookInputSchema, { io: "input" }),
        execute: async (_id, args, signal) => {
          const parsed = workbookInputSchema.safeParse(args);
          if (!parsed.success) throw new AppError("invalid_request", "请提供有效的工作表名称和单元格数据");
          const name = sanitizeMobileAgentFileName(parsed.data.name);
          if (extname(name).toLowerCase() !== ".xlsx") throw new AppError("invalid_request", "工作簿文件名需以 .xlsx 结尾");
          const sheets = parsed.data.sheets;
          if (new Set(sheets.map((sheet) => sheet.name.toLowerCase())).size !== sheets.length) {
            throw new AppError("invalid_request", "工作表名称不能重复");
          }
          let cells = 0;
          let textBytes = 0;
          for (const { rows } of sheets) {
            for (const row of rows) {
              cells += Math.max(1, row.length);
              for (const value of row) {
                if (typeof value === "string") textBytes += Buffer.byteLength(value, "utf8");
              }
              if (cells > MAX_CELLS || textBytes > MOBILE_AGENT_MAX_OUTPUT_BYTES) {
                throw new AppError("payload_too_large", "工作簿内容太多，请分开生成");
              }
            }
          }
          signal?.throwIfAborted();
          const bytes = await renderWorkbook(sheets, signal);
          signal?.throwIfAborted();
          const mimeType = mobileAgentFileMimeType(name);
          const file = { kind: "file" as const, name, mime_type: mimeType };
          if (recordFileOutput !== undefined) await recordFileOutput(fileOutputFromBytes(file, bytes), signal);
          else recordOutput?.({ ...file, data: bytes.toString("base64") });
          return JSON.stringify({ status: "created", name, mime_type: mimeType, sheets: sheets.length });
        },
      }];
    },
  };
}
