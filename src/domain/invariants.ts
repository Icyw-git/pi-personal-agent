/**
 * 领域通用不变量。
 */

import { AppError } from "../contracts/errors.js";
import { nextCounter } from "../contracts/common.js";

export function expectRevision(current: number, expected: number): void {
  if (!Number.isInteger(expected) || expected !== current) {
    throw new AppError("revision_conflict", "对象已变化，请基于最新 revision 重试");
  }
}

export function expectGeneration(current: number, expected: number): void {
  if (!Number.isInteger(expected) || expected !== current) {
    throw new AppError("revision_conflict", "对象代次已变化，旧写入被拒绝");
  }
}

export function advanceRevision(current: number): number {
  return nextCounter(current, "revision");
}

export function advanceGeneration(current: number): number {
  return nextCounter(current, "generation");
}

export function assertPositiveRevision(value: number, field: string): void {
  if (!Number.isInteger(value) || value < 1) {
    throw new AppError("invalid_request", `${field} 无效`);
  }
}

export function assertNonEmptyText(value: string, field: string): string {
  if (value.trim().length === 0) {
    throw new AppError("invalid_request", `${field} 不能为空`);
  }
  return value;
}
