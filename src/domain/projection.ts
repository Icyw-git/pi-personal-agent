/**
 * 投影的确定性构建规则。
 *
 * 字段顺序固定、只接受有限字段与长度；不读取正文之外的状态，
 * 也不做脱敏猜测。任何超出策略的值都拒绝，由用户调整字段后重新预览。
 */

import { AppError } from "../contracts/errors.js";
import {
  PROJECTION_CANONICALIZATION_VERSION,
  PROJECTION_FIELDS,
  type FieldProjection,
  type ProjectedField,
  type ProjectedPayload,
  type ProjectionField,
} from "../contracts/lane.js";

export const MAX_PROJECTION_FIELD_CHARS = 2_000;

export type ProjectionSourceValues = Readonly<
  Partial<Record<ProjectionField, string>>
>;

export function normalizeFieldPolicy(
  policy: readonly FieldProjection[],
): readonly FieldProjection[] {
  if (policy.length === 0) {
    throw new AppError("invalid_request", "投影至少需要一个字段");
  }
  const byField = new Map<ProjectionField, number>();
  for (const entry of policy) {
    if (!PROJECTION_FIELDS.includes(entry.field)) {
      throw new AppError("invalid_request", "投影字段不受支持");
    }
    if (byField.has(entry.field)) {
      throw new AppError("invalid_request", "投影字段不能重复");
    }
    if (
      !Number.isInteger(entry.max_chars) ||
      entry.max_chars < 1 ||
      entry.max_chars > MAX_PROJECTION_FIELD_CHARS
    ) {
      throw new AppError("invalid_request", "投影字段长度无效");
    }
    byField.set(entry.field, entry.max_chars);
  }
  return PROJECTION_FIELDS.filter((field) => byField.has(field)).map((field) => ({
    field,
    max_chars: byField.get(field) ?? 0,
  }));
}

export function buildProjectedPayload(
  policy: readonly FieldProjection[],
  values: ProjectionSourceValues,
): ProjectedPayload {
  const normalized = normalizeFieldPolicy(policy);
  const fields: ProjectedField[] = [];
  for (const entry of normalized) {
    const value = values[entry.field];
    if (value === undefined || value.length === 0) {
      continue;
    }
    if ([...value].length > entry.max_chars) {
      throw new AppError("payload_too_large", "所选字段超过投影长度限制");
    }
    fields.push({ field: entry.field, value });
  }
  if (fields.length === 0) {
    throw new AppError("invalid_request", "投影没有可发送字段");
  }
  return {
    canonicalization_version: PROJECTION_CANONICALIZATION_VERSION,
    sensitivity: "derived-restricted",
    fields,
  };
}

/** canonical 文本只由版本和有序字段对组成，不含 id、时间或来源元数据。 */
/**
 * 从 canonical 文本重建投影正文。
 *
 * 持久化只保存这一份 canonical 文本；加载时重新校验版本、字段顺序、
 * 唯一性与长度，并要求重建后的文本逐字节一致，防止手工篡改。
 */
export function parseCanonicalProjectionText(text: string): ProjectedPayload {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new AppError("invalid_request", "投影正文无效");
  }
  if (typeof parsed !== "object" || parsed === null) {
    throw new AppError("invalid_request", "投影正文无效");
  }
  const record = parsed as Record<string, unknown>;
  if (
    record.version !== PROJECTION_CANONICALIZATION_VERSION ||
    !Array.isArray(record.fields)
  ) {
    throw new AppError("invalid_request", "投影正文无效");
  }
  const fields: ProjectedField[] = [];
  for (const entry of record.fields) {
    if (!Array.isArray(entry) || entry.length !== 2) {
      throw new AppError("invalid_request", "投影正文无效");
    }
    const [field, value] = entry as [unknown, unknown];
    if (
      typeof field !== "string" ||
      !(PROJECTION_FIELDS as readonly string[]).includes(field) ||
      typeof value !== "string" ||
      value.length === 0 ||
      [...value].length > MAX_PROJECTION_FIELD_CHARS
    ) {
      throw new AppError("invalid_request", "投影正文无效");
    }
    if (fields.some((existing) => existing.field === field)) {
      throw new AppError("invalid_request", "投影正文无效");
    }
    fields.push({ field: field as ProjectionField, value });
  }
  const payload: ProjectedPayload = {
    canonicalization_version: PROJECTION_CANONICALIZATION_VERSION,
    sensitivity: "derived-restricted",
    fields,
  };
  if (canonicalProjectionText(payload) !== text) {
    throw new AppError("invalid_request", "投影正文无效");
  }
  return payload;
}

export function canonicalProjectionText(payload: ProjectedPayload): string {
  return JSON.stringify({
    version: payload.canonicalization_version,
    fields: payload.fields.map((field) => [field.field, field.value]),
  });
}
