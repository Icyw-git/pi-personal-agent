import { z } from "zod";
import { AppError } from "../contracts/errors.js";
import type { RenderPrivateChart } from "../ports/privateChartRenderer.js";
import type { PrivateLaneToolProvider } from "./mobileAgentRequestService.js";
import { requirePairedDeviceActor } from "./support.js";

const inputSchema = z.strictObject({
  title: z.string().trim().min(1).max(60),
  unit: z.string().trim().min(1).max(16).optional(),
  points: z.array(z.strictObject({
    label: z.string().trim().min(1).max(32),
    value: z.number(),
  })).min(1).max(12),
});

export function createPrivateChartAgentTools(renderChart: RenderPrivateChart): PrivateLaneToolProvider {
  return {
    toolsFor(actor, { record_output: recordOutput }) {
      requirePairedDeviceActor(actor);
      if (recordOutput === undefined) return [];
      return [{
        name: "render_private_chart",
        label: "绘制数据图表",
        description: "把用户给出或本次任务查到的可信数字绘成横向条形图，并把 PNG 附到当前答复。填写标题、可选单位和按展示顺序排列的数据点。数据不足时先核对来源，不要编造数值。",
        parameters: z.toJSONSchema(inputSchema),
        execute: async (_id, args, signal) => {
          const parsed = inputSchema.safeParse(args);
          if (!parsed.success) throw new AppError("invalid_request", "图表需要标题和有效的数据点");
          signal?.throwIfAborted();
          const png = await renderChart(parsed.data);
          signal?.throwIfAborted();
          const name = `${parsed.data.title.replace(/[<>:"/\\|?*\u0000-\u001f\u007f]/gu, "-")}.png`;
          recordOutput({ kind: "image", name, mime_type: "image/png", data: png.toString("base64") });
          return JSON.stringify({ status: "created", name, mime_type: "image/png" });
        },
      }];
    },
  };
}
