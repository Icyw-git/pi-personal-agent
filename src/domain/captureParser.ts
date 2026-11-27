/**
 * 合成输入的确定性解析器。
 *
 * 只识别固定的键值行，不执行来源文本中的任何指令，也不调用模型。
 * 未知行保留在原始内容对象中，不进入结构化字段。
 */

import { AppError } from "../contracts/errors.js";
import { COMMITMENT_KINDS, type CommitmentKind } from "../contracts/common.js";
import { parseDueText, type DueParseResult } from "./time.js";

export interface ParsedCapture {
  readonly title: string;
  readonly kind: CommitmentKind;
  readonly due: DueParseResult;
  readonly nextActionText?: string | undefined;
  readonly waitingForText?: string | undefined;
  readonly projectName?: string | undefined;
}

const KEY_PATTERN = /^\s*([A-Za-z][A-Za-z0-9_]*)\s*[:：]\s*(.+?)\s*$/;

function normalizeLines(content: string): readonly string[] {
  return content
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

function assertTextLength(value: string, field: string): string {
  if (value.length > 500) {
    throw new AppError("invalid_request", `${field} 过长`);
  }
  return value;
}

function parseKind(rawValue: string | undefined): CommitmentKind {
  if (rawValue === undefined) {
    return "obligation";
  }
  const normalized = rawValue.trim().toLowerCase();
  return (COMMITMENT_KINDS as readonly string[]).includes(normalized)
    ? (normalized as CommitmentKind)
    : "obligation";
}

export function parseCaptureText(content: string): ParsedCapture {
  const lines = normalizeLines(content);
  if (lines.length === 0) {
    throw new AppError("invalid_request", "输入为空");
  }

  let title: string | undefined;
  let dueRaw: string | undefined;
  let timeZone: string | undefined;
  let kindRaw: string | undefined;
  let waitingForText: string | undefined;
  let nextActionText: string | undefined;
  let projectName: string | undefined;

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (line === undefined) {
      continue;
    }
    const match = KEY_PATTERN.exec(line);
    if (match === null) {
      if (title === undefined) {
        title = assertTextLength(line, "标题");
      }
      continue;
    }

    const key = (match[1] ?? "").toLowerCase();
    const value = match[2] ?? "";
    switch (key) {
      case "title":
      case "task":
        if (title === undefined) {
          title = assertTextLength(value, "标题");
        }
        break;
      case "due":
      case "deadline":
        dueRaw = value;
        break;
      case "timezone":
      case "tz":
        timeZone = value;
        break;
      case "kind":
      case "type":
        kindRaw = value;
        break;
      case "waiting":
      case "waiting_for":
        waitingForText = assertTextLength(value, "等待对象");
        break;
      case "next":
      case "next_action":
        nextActionText = assertTextLength(value, "下一动作");
        break;
      case "project":
      case "course":
        projectName = assertTextLength(value, "项目名称");
        break;
      default:
        break;
    }
  }

  if (title === undefined || title.length === 0) {
    throw new AppError("invalid_request", "缺少标题");
  }

  const due =
    dueRaw === undefined ? ({ kind: "none" } as const) : parseDueText(dueRaw, timeZone);

  return {
    title,
    kind: parseKind(kindRaw),
    due,
    ...(nextActionText === undefined ? {} : { nextActionText }),
    ...(waitingForText === undefined ? {} : { waitingForText }),
    ...(projectName === undefined ? {} : { projectName }),
  };
}
