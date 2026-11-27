/**
 * R6 本地一次性入口的共享约束。
 *
 * 这些守卫只防止把私密配置/数据误放进仓库，或把时间与账号字段写成不合契约的
 * 形态；它们不是 OS 级隔离，也不能替代真实运行前的逐项授权。
 */

import { dirname, isAbsolute, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { AppError } from "../contracts/errors.js";

const MODULE_DIR = dirname(fileURLToPath(import.meta.url));

export const REPO_ROOT = resolve(MODULE_DIR, "..", "..");
export const MAX_WINDOW_SECONDS = 8 * 24 * 60 * 60;

export const offsetInstantSchema = z
  .string()
  .max(64)
  .refine(
    (value) =>
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/u.test(
        value,
      ) && Number.isFinite(Date.parse(value)),
    "invalid_instant",
  );

export const addressLikeSchema = z
  .string()
  .min(3)
  .max(320)
  .refine((value) => /^[^\s@]+@[^\s@]+$/u.test(value.trim()));

export const localPathSchema = z
  .string()
  .min(1)
  .max(1024)
  .refine(
    (value) => isAbsolute(value) && !/[\u0000-\u001f\u007f]/u.test(value),
    "invalid_path",
  );

export const accountIdSchema = z
  .string()
  .min(1)
  .max(256)
  .refine(
    (value) => !value.includes("@") && !/[\u0000-\u001f\u007f]/u.test(value),
    "invalid_account_id",
  );

export function comparablePath(value: string): string {
  const trimmed = value.replace(/[\\/]+$/u, "");
  return process.platform === "win32" ? trimmed.toLowerCase() : trimmed;
}

/**
 * 私密配置与数据不得放进仓库，除非位于 git 忽略的 `.private-data/` 下。
 * 这是防误提交的路径守卫，不是 OS 级隔离。
 */
export function assertPrivateLocation(
  target: string,
  repoRoot: string = REPO_ROOT,
): string {
  const resolved = resolve(target);
  const repo = comparablePath(resolve(repoRoot));
  const privateRoot = comparablePath(resolve(repoRoot, ".private-data"));
  const candidate = comparablePath(resolved);
  const insideRepo = candidate === repo || candidate.startsWith(`${repo}${sep}`);
  const insidePrivate =
    candidate === privateRoot || candidate.startsWith(`${privateRoot}${sep}`);
  if (insideRepo && !insidePrivate) {
    throw new AppError(
      "invalid_request",
      "私密配置与数据必须放在仓库外或 .private-data/ 下",
    );
  }
  return resolved;
}

export function toEpochSeconds(value: string): number {
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) {
    throw new AppError("invalid_request", "时间格式无效");
  }
  return Math.floor(parsed / 1000);
}

export function printSummary(summary: object): void {
  process.stdout.write(`${JSON.stringify(summary)}\n`);
}
