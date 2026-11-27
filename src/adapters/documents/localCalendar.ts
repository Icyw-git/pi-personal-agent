import { AppError } from "../../contracts/errors.js";
import { canonicalLocalSourcePath, NodeLocalFileSource } from "../../infrastructure/files/nodeLocalFileSource.js";
import type { ReadPrivateCalendar, ReadPrivateCalendarOccurrences } from "../../ports/privateCalendar.js";
import { projectCalendarAgenda, readIcalOccurrences } from "./icalAgenda.js";

const MAX_CALENDAR_BYTES = 2 * 1024 * 1024;

export function localCalendar(path: string): { read: ReadPrivateCalendar; readOccurrences: ReadPrivateCalendarOccurrences } {
  const source = new NodeLocalFileSource();
  const readOccurrences: ReadPrivateCalendarOccurrences = (window) => {
    let bytes: Uint8Array;
    try {
      const file = canonicalLocalSourcePath(path);
      const version = source.snapshot(file, MAX_CALENDAR_BYTES);
      bytes = source.read(file, version, MAX_CALENDAR_BYTES);
    } catch (error) {
      if (error instanceof AppError) {
        return { status: error.code === "payload_too_large" ? "calendar_too_large" : "unavailable" };
      }
      throw error;
    }
    try {
      return readIcalOccurrences(new TextDecoder("utf-8", { fatal: true }).decode(bytes), window);
    } catch {
      return { status: "invalid_calendar" };
    }
  };
  return { read: async (window) => projectCalendarAgenda(readOccurrences(window)), readOccurrences };
}
