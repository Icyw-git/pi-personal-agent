/**
 * S1 首轮任务（§9.3）：A 级声明式字段映射的纯规则。
 *
 * 只做白名单字段的字符串归一与时间解析：不执行表达式、不访问网络、
 * 不读取正文、不写业务表。缺字段、时区缺失、非法时间与控制字符都失败关闭。
 */

import { createHash } from "node:crypto";
import type {
  DeclarativeApplyInput,
  DeclarativeDraft,
  DeclarativeMapping,
  DeclarativeRejectionReason,
  DeclarativeApplyResult,
} from "../contracts/declarativeMapping.js";

const CONTROL_CHARACTER_PATTERN = /[\u0000-\u001f\u007f]/u;
/** 只接受带 `Z` 或 ±HH:MM 偏移的 ISO 8601；无偏移即“时区不明”。 */
const ISO_WITH_ZONE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})$/u;
const ISO_NO_ZONE = /^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?)?$/u;

function hasControlCharacters(value: string): boolean {
  return CONTROL_CHARACTER_PATTERN.test(value);
}

/**
 * 变换结果用判别联合表示（AUDIT-43）。
 *
 * 旧实现用 `"invalid"`/`"missing_timezone"` 字符串当哨兵，合法的标题或课程
 * 代码若恰好等于这些字面量会被误判为错误；判别字段不会与普通文本冲突。
 */
type TransformResult =
  | { readonly ok: true; readonly value: string }
  | { readonly ok: false; readonly reason: "missing_timezone" | "invalid_datetime" };

const MISSING_TIMEZONE: TransformResult = Object.freeze({
  ok: false,
  reason: "missing_timezone",
});
const INVALID_DATETIME: TransformResult = Object.freeze({
  ok: false,
  reason: "invalid_datetime",
});

/**
 * 把字符串解析为带时区的 ISO 时间。
 *
 * 先按日历合法性检查原始日期（`2026-02-30` 之类不允许被 `Date` 自动顺延），
 * 再要求显式时区，最后规范化。
 */
function parseDeadline(value: string): TransformResult {
  if (ISO_NO_ZONE.test(value)) {
    return MISSING_TIMEZONE;
  }
  if (!ISO_WITH_ZONE.test(value)) {
    return INVALID_DATETIME;
  }
  // 日历合法性：拆分年月日后回构，拒绝 2 月 30 日、4 月 31 日等被自动顺延的值。
  const match = /^(\d{4})-(\d{2})-(\d{2})/u.exec(value);
  if (match === null) {
    return INVALID_DATETIME;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const calendar = new Date(Date.UTC(year, month - 1, day));
  if (
    calendar.getUTCFullYear() !== year ||
    calendar.getUTCMonth() !== month - 1 ||
    calendar.getUTCDate() !== day
  ) {
    return INVALID_DATETIME;
  }
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime())
    ? { ok: true, value: parsed.toISOString() }
    : INVALID_DATETIME;
}

function applyTransform(
  transform: "identity" | "trim" | "iso_date",
  value: string,
): TransformResult {
  switch (transform) {
    case "identity":
      return { ok: true, value };
    case "trim":
      return { ok: true, value: value.trim() };
    case "iso_date":
      return parseDeadline(value);
  }
}

/** 草稿去重键：绑定映射、来源与归一后的三个目标字段。 */
export function declarativeDraftDigest(
  mappingId: string,
  sourceRef: string,
  draft: Omit<DeclarativeDraft, "draft_digest" | "mapping_id" | "source_ref">,
): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        mappingId,
        sourceRef,
        draft.title,
        draft.course_id,
        draft.due_at,
      ]),
      "utf8",
    )
    .digest("hex");
}

/**
 * 把一条合成来源记录归一成候选截止草稿。
 *
 * 固定顺序：映射/来源摘要 → 缺字段 → 控制字符 → 时间与时区 → 去重。
 * 只返回草稿或固定拒绝原因；`business_writes` 恒为 `none`。
 */
export function applyDeclarativeMapping(
  mapping: DeclarativeMapping,
  input: DeclarativeApplyInput,
  seenDigests: ReadonlySet<string>,
): DeclarativeApplyResult {
  const reject = (reason: DeclarativeRejectionReason): DeclarativeApplyResult =>
    Object.freeze({
      outcome: "rejected" as const,
      mapping_id: mapping.mapping_id,
      reason,
    });

  if (input.mapping_id !== mapping.mapping_id) {
    return reject("mapping_mismatch");
  }
  if (input.source_digest !== mapping.source_digest) {
    return reject("source_digest_mismatch");
  }

  const values = new Map<string, string>();
  for (const field of mapping.fields) {
    const raw = input.record[field.source];
    if (raw === undefined) {
      return reject("missing_source_field");
    }
    if (hasControlCharacters(raw)) {
      return reject("control_characters");
    }
    if (raw.trim().length === 0) {
      return reject("missing_source_field");
    }
    const transformed = applyTransform(field.transform, raw);
    if (!transformed.ok) {
      return reject(transformed.reason);
    }
    // AUDIT-41：`due_at` 无论使用何种合法变换都必须符合截止字段约束，
    // 不能靠“选了 identity/trim 就跳过时区与日历检查”绕过。
    if (field.target === "due_at") {
      const deadline = parseDeadline(transformed.value);
      if (!deadline.ok) {
        return reject(deadline.reason);
      }
      values.set(field.target, deadline.value);
      continue;
    }
    values.set(field.target, transformed.value);
  }

  const title = values.get("title");
  const courseId = values.get("course_id");
  const dueAt = values.get("due_at");
  if (title === undefined || courseId === undefined || dueAt === undefined) {
    // 契约已在登记时要求三个目标全覆盖，因此正常路径不会走到这里；
    // 保留分支只为拒绝未经 schema 校验的手工映射，不做部分草稿。
    return reject("missing_source_field");
  }

  const digest = declarativeDraftDigest(mapping.mapping_id, mapping.source_ref, {
    title,
    course_id: courseId,
    due_at: dueAt,
  });
  if (seenDigests.has(digest)) {
    return reject("duplicate_draft");
  }

  return Object.freeze({
    outcome: "draft" as const,
    draft: Object.freeze({
      mapping_id: mapping.mapping_id,
      source_ref: mapping.source_ref,
      title,
      course_id: courseId,
      due_at: dueAt,
      draft_digest: digest,
    }),
    business_writes: "none" as const,
    execution: "not_run" as const,
    synthetic: true as const,
  });
}
