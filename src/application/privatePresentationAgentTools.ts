import { extname } from "node:path";
import { z } from "zod";
import { AppError } from "../contracts/errors.js";
import { MOBILE_AGENT_MAX_FILE_NAME_CHARS, MOBILE_AGENT_MAX_OUTPUT_BYTES } from "../contracts/mobile.js";
import type { RenderPrivatePresentation } from "../ports/privatePresentationWriter.js";
import { mobileAgentFileMimeType, sanitizeMobileAgentFileName } from "./mobileAgentAttachments.js";
import type { PrivateLaneToolProvider } from "./mobileAgentRequestService.js";
import { requirePairedDeviceActor } from "./support.js";
import { fileOutputFromBytes } from "./mobileUploadSource.js";

const presentationInputSchema = z.strictObject({
  name: z.string().trim().min(1).max(MOBILE_AGENT_MAX_FILE_NAME_CHARS)
    .describe("以 .pptx 结尾的文件名。"),
  slides: z.array(z.strictObject({
    title: z.string().trim().min(1).max(180).describe("幻灯片标题。"),
    body: z.array(z.string().trim().min(1).max(2_000)).max(20).optional()
      .describe("按显示顺序排列的正文段落；每项单独成段。"),
    notes: z.string().trim().min(1).max(8_000).optional()
      .describe("可选演讲者备注。"),
    layout: z.enum(["title", "content"]).optional()
      .describe("封面使用 title，普通内容页使用 content。"),
  })).min(1).max(80),
});

export function createPrivatePresentationAgentTools(
  renderPresentation: RenderPrivatePresentation,
): PrivateLaneToolProvider {
  return {
    toolsFor(actor, { record_output: recordOutput, record_file_output: recordFileOutput }) {
      requirePairedDeviceActor(actor);
      if (recordOutput === undefined && recordFileOutput === undefined) return [];
      return [{
        name: "write_private_presentation",
        label: "生成 PowerPoint 演示文稿",
        description: "将用户需要的内容生成可预览、可编辑的 .pptx 文件。按页提供标题、正文段落和可选演讲者备注；封面页使用 layout=title，普通内容页使用 content。",
        parameters: z.toJSONSchema(presentationInputSchema, { io: "input" }),
        execute: async (_id, args, signal) => {
          const parsed = presentationInputSchema.safeParse(args);
          if (!parsed.success) throw new AppError("invalid_request", "请提供有效的幻灯片标题和正文");
          const name = sanitizeMobileAgentFileName(parsed.data.name);
          if (extname(name).toLowerCase() !== ".pptx") {
            throw new AppError("invalid_request", "演示文稿文件名需以 .pptx 结尾");
          }
          const textBytes = parsed.data.slides.reduce(
            (total, slide) => total +
              Buffer.byteLength(slide.title, "utf8") +
              (slide.body ?? []).reduce((bodyTotal, line) => bodyTotal + Buffer.byteLength(line, "utf8"), 0) +
              (slide.notes === undefined ? 0 : Buffer.byteLength(slide.notes, "utf8")),
            0,
          );
          if (textBytes > MOBILE_AGENT_MAX_OUTPUT_BYTES) {
            throw new AppError("payload_too_large", "演示文稿内容太多，请减少页数或文字");
          }
          signal?.throwIfAborted();
          const bytes = await renderPresentation(parsed.data.slides, signal);
          signal?.throwIfAborted();
          const mimeType = mobileAgentFileMimeType(name);
          const file = { kind: "file" as const, name, mime_type: mimeType };
          if (recordFileOutput !== undefined) await recordFileOutput(fileOutputFromBytes(file, bytes), signal);
          else recordOutput?.({ ...file, data: bytes.toString("base64") });
          return JSON.stringify({
            status: "created",
            name,
            mime_type: mimeType,
            slides: parsed.data.slides.length,
          });
        },
      }];
    },
  };
}
