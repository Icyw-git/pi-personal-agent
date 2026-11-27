import { Temporal } from "temporal-polyfill";
import { z } from "zod";
import { AppError } from "../contracts/errors.js";
import type { Clock } from "../ports/clock.js";
import type { ReadPrivateCalendar } from "../ports/privateCalendar.js";
import type { PrivateLaneToolProvider } from "./mobileAgentRequestService.js";
import { requirePairedDeviceActor } from "./support.js";

const inputSchema = z.strictObject({
  start_date: z.iso.date().optional(),
  day_offset: z.number().int().min(-31).max(90).optional(),
  days: z.number().int().min(1).max(14).default(1),
  limit: z.number().int().min(1).max(40).default(20),
}).refine((input) => input.start_date === undefined || input.day_offset === undefined, "single_start_required");

export function createPrivateCalendarTools(read: ReadPrivateCalendar, clock: Clock, timeZone: string): PrivateLaneToolProvider {
  return {
    toolsFor(actor) {
      requirePairedDeviceActor(actor);
      return [{
        name: "read_private_calendar",
        label: "查阅个人日程",
        description: "读取用户在电脑端选定的日历。默认查用户时区的今天；明天用 day_offset=1，指定日期用 start_date（YYYY-MM-DD）。一次可查 1 至 14 天。partial 表示还有未覆盖的日程。",
        parameters: z.toJSONSchema(inputSchema, { io: "input" }),
        execute: async (_id, args, signal) => {
          const parsed = inputSchema.safeParse(args);
          if (!parsed.success) throw new AppError("invalid_request", "请提供有效的日期和天数");
          const today = Temporal.Instant.from(clock.now()).toZonedDateTimeISO(timeZone).toPlainDate();
          const start = parsed.data.start_date === undefined
            ? today.add({ days: parsed.data.day_offset ?? 0 })
            : Temporal.PlainDate.from(parsed.data.start_date);
          const window = { start_date: start.toString(), end_date: start.add({ days: parsed.data.days }).toString(), time_zone: timeZone, limit: parsed.data.limit };
          signal?.throwIfAborted();
          const agenda = await read(window);
          signal?.throwIfAborted();
          return JSON.stringify({ ...window, ...agenda });
        },
      }];
    },
  };
}
