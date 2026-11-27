/**
 * LATER-01 / S1-a：合成改进请求与候选的纯规则。
 *
 * 只比较声明值：请求范围必须在构造期自洽；候选必须匹配请求、基线与预算，
 * 只能触碰允许文件，且不能自行增加审批/激活/秘密/宿主能力或新依赖。
 * 不读取候选文件、不执行 diff、不构建/测试、不评估或激活。
 */

import { AppError } from "../contracts/errors.js";
import {
  IMPROVEMENT_FORBIDDEN_CAPABILITIES,
  type ImprovementCandidate,
  type ImprovementRejectionReason,
  type ImprovementRequest,
} from "../contracts/improvement.js";

export type ImprovementValidation =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: ImprovementRejectionReason };

const FORBIDDEN_CAPABILITIES = new Set<string>(
  IMPROVEMENT_FORBIDDEN_CAPABILITIES,
);

function duplicates(values: readonly string[]): boolean {
  return new Set(values).size !== values.length;
}

/** 与 `resourceRelativePathSchema` 相同的判定：拒绝绝对路径、反斜杠与 `..`。 */
function isSafeRelativePath(value: string): boolean {
  if (value.length === 0 || value.length > 512) {
    return false;
  }
  if (
    value.startsWith("/") ||
    value.startsWith("\\") ||
    /^[A-Za-z]:/u.test(value) ||
    value.includes("\\")
  ) {
    return false;
  }
  return value
    .split("/")
    .every((segment) => segment.length > 0 && segment !== "." && segment !== "..");
}

/** diff 文件头解析结果：路径清单，或“存在无法识别的文件头”。 */
export interface DiffHeaderScan {
  readonly paths: readonly string[];
  /** 出现无法解析的 `---`/`+++` 文件头：必须失败关闭，不能静默跳过。 */
  readonly unrecognized: boolean;
}

/**
 * 扫描 unified diff 的文件头。
 *
 * 支持 `a/<path>`、`b/<path>` 前缀，以及无前缀的 `<path>`（部分工具输出）。
 * 两侧路径去掉前缀后必须一致；`/dev/null` 表示新增或删除，不产生路径要求。
 * 任何无法解析的 `---`/`+++` 行都标记 `unrecognized`，由调用方拒绝，
 * 避免“解析不到路径”被当成“没有改动文件”。
 */
export function scanDiffHeaders(diff: string): DiffHeaderScan {
  const paths = new Set<string>();
  let unrecognized = false;
  let previous: string | undefined;
  for (const line of diff.split("\n")) {
    if (!line.startsWith("--- ") && !line.startsWith("+++ ")) {
      previous = undefined;
      continue;
    }
    const isOld = line.startsWith("--- ");
    const raw = line.slice(4).trim();
    // 去掉可选的时间戳尾注（`\t` 分隔），只保留路径部分。
    const withoutTimestamp = raw.split("\t")[0]?.trim() ?? "";
    if (withoutTimestamp.length === 0) {
      unrecognized = true;
      previous = undefined;
      continue;
    }
    if (withoutTimestamp === "/dev/null") {
      previous = undefined;
      continue;
    }
    const stripped = /^[ab]\/(.+)$/u.exec(withoutTimestamp);
    const path = stripped === null ? withoutTimestamp : (stripped[1] as string);
    if (path.length === 0) {
      unrecognized = true;
      previous = undefined;
      continue;
    }
    if (isOld) {
      previous = path;
    } else if (previous !== undefined && previous !== path) {
      // 新旧路径不一致（重命名）：两个路径都要纳入声明检查。
      paths.add(previous);
      paths.add(path);
      previous = undefined;
    } else {
      paths.add(path);
      previous = undefined;
    }
  }
  return Object.freeze({
    paths: Object.freeze([...paths]),
    unrecognized,
  });
}

/**
 * 提取 unified diff 中的文件路径（`--- a/<path>` / `+++ b/<path>` 或无前缀）。
 *
 * 只返回路径；需要区分“无法解析”时使用 `scanDiffHeaders`。
 */
export function diffFilePaths(diff: string): readonly string[] {
  return scanDiffHeaders(diff).paths;
}

/**
 * 请求范围自洽：允许/禁止文件不重叠、清单不重复，允许能力不含保留能力。
 * 构造期失败关闭，避免候选规则依赖一个自相矛盾的请求。
 */
export function assertImprovementRequestScope(request: ImprovementRequest): void {
  if (duplicates(request.allowed_files) || duplicates(request.forbidden_files)) {
    throw new AppError("invalid_request", "改进请求文件清单重复");
  }
  const allowed = new Set(request.allowed_files);
  if (request.forbidden_files.some((path) => allowed.has(path))) {
    throw new AppError("invalid_request", "允许与禁止文件重叠");
  }
  if (
    duplicates(request.allowed_new_capabilities) ||
    request.allowed_new_capabilities.some((capability) =>
      FORBIDDEN_CAPABILITIES.has(capability),
    )
  ) {
    throw new AppError("invalid_request", "改进请求能力范围无效");
  }
}

export function validateImprovementCandidate(
  request: ImprovementRequest,
  candidate: ImprovementCandidate,
): ImprovementValidation {
  if (candidate.request_id !== request.request_id) {
    return { ok: false, reason: "request_mismatch" };
  }
  if (candidate.base_digest !== request.baseline_digest) {
    return { ok: false, reason: "baseline_mismatch" };
  }

  const allowedFiles = new Set(request.allowed_files);
  const forbiddenFiles = new Set(request.forbidden_files);
  const seen = new Set<string>();
  for (const file of candidate.files) {
    if (seen.has(file.path)) {
      return { ok: false, reason: "duplicate_file" };
    }
    seen.add(file.path);
    if (forbiddenFiles.has(file.path)) {
      return { ok: false, reason: "forbidden_file" };
    }
    if (!allowedFiles.has(file.path)) {
      return { ok: false, reason: "file_not_allowed" };
    }
  }

  // §9.1/§9.3：diff 只能触碰声明过的文件，否则审查包会展示未声明的改动，
  // 而批准绑定的文件清单里没有它们。无法解析的文件头必须失败关闭，
  // 不能因为“提取不到路径”而当成没有改动。
  const declared = new Set(candidate.files.map((file) => file.path));
  const scan = scanDiffHeaders(candidate.diff);
  if (scan.unrecognized) {
    return { ok: false, reason: "diff_header_unrecognized" };
  }
  for (const path of scan.paths) {
    if (!isSafeRelativePath(path)) {
      return { ok: false, reason: "diff_path_invalid" };
    }
    if (!declared.has(path)) {
      return { ok: false, reason: "diff_file_not_declared" };
    }
  }

  const allowedCapabilities = new Set(request.allowed_new_capabilities);
  for (const capability of candidate.permission_delta.added) {
    if (
      FORBIDDEN_CAPABILITIES.has(capability) ||
      !allowedCapabilities.has(capability)
    ) {
      return { ok: false, reason: "permission_escalation" };
    }
  }

  if (candidate.new_dependencies.length > 0) {
    return { ok: false, reason: "dependency_requires_review" };
  }
  if (candidate.revision > request.budget.max_rounds) {
    return { ok: false, reason: "budget_exhausted" };
  }
  if (candidate.supersedes_candidate_id === candidate.candidate_id) {
    return { ok: false, reason: "request_mismatch" };
  }
  return { ok: true };
}

export function countDiffLines(diff: string): number {
  let lines = 1;
  for (const character of diff) {
    if (character === "\n") {
      lines += 1;
    }
  }
  return lines;
}

export function candidateTotalBytes(candidate: ImprovementCandidate): number {
  return candidate.files.reduce((sum, file) => sum + file.byte_length, 0);
}
