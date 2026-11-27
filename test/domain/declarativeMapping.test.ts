/**
 * S1 首轮任务（§9.3）：A 级声明式字段映射纯规则。
 *
 * 只做白名单归一；不执行表达式、不访问网络、不写业务表。
 */

import { describe, expect, it } from "vitest";
import {
  applyDeclarativeMapping,
  declarativeDraftDigest,
} from "../../src/domain/declarativeMapping.js";
import type {
  DeclarativeApplyInput,
  DeclarativeMapping,
} from "../../src/contracts/declarativeMapping.js";

const DIGEST = "a".repeat(64);

function mapping(overrides: Partial<DeclarativeMapping> = {}): DeclarativeMapping {
  return {
    mapping_id: "course-notice",
    channel: "synthetic",
    model_egress: "none",
    source_ref: "source-one",
    source_digest: DIGEST,
    fields: [
      { target: "title", source: "assignment_title", transform: "trim" },
      { target: "course_id", source: "course_code", transform: "trim" },
      { target: "due_at", source: "due_at", transform: "iso_date" },
    ],
    synthetic: true,
    ...overrides,
  };
}

function input(overrides: Partial<DeclarativeApplyInput> = {}): DeclarativeApplyInput {
  return {
    mapping_id: "course-notice",
    source_digest: DIGEST,
    record: {
      assignment_title: "  作业一  ",
      course_code: "CS101",
      due_at: "2026-11-20T23:59:00+08:00",
    },
    ...overrides,
  };
}

function reasonOf(result: ReturnType<typeof applyDeclarativeMapping>): string {
  return result.outcome === "rejected" ? result.reason : "draft";
}

describe("声明式字段映射纯规则", () => {
  it("归一字段并产出候选草稿，不写业务表", () => {
    const result = applyDeclarativeMapping(mapping(), input(), new Set());
    expect(result.outcome).toBe("draft");
    if (result.outcome !== "draft") {
      return;
    }
    expect(result.draft).toMatchObject({
      mapping_id: "course-notice",
      source_ref: "source-one",
      title: "作业一",
      course_id: "CS101",
      due_at: "2026-11-20T15:59:00.000Z",
    });
    expect(result.business_writes).toBe("none");
    expect(result.execution).toBe("not_run");
  });

  it("映射与来源摘要必须一致", () => {
    expect(
      reasonOf(
        applyDeclarativeMapping(mapping(), input({ mapping_id: "other" }), new Set()),
      ),
    ).toBe("mapping_mismatch");
    expect(
      reasonOf(
        applyDeclarativeMapping(mapping(), input({ source_digest: "b".repeat(64) }), new Set()),
      ),
    ).toBe("source_digest_mismatch");
  });

  it("缺字段与控制字符失败关闭", () => {
    expect(
      reasonOf(
        applyDeclarativeMapping(
          mapping(),
          input({
            record: {
              assignment_title: "作业一",
              course_code: "CS101",
            },
          }),
          new Set(),
        ),
      ),
    ).toBe("missing_source_field");
    expect(
      reasonOf(
        applyDeclarativeMapping(
          mapping(),
          input({
            record: {
              assignment_title: "作业\u0007一",
              course_code: "CS101",
              due_at: "2026-11-20T23:59:00+08:00",
            },
          }),
          new Set(),
        ),
      ),
    ).toBe("control_characters");
  });

  it("时区缺失与非法时间分别拒绝", () => {
    expect(
      reasonOf(
        applyDeclarativeMapping(
          mapping(),
          input({
            record: {
              assignment_title: "作业一",
              course_code: "CS101",
              due_at: "2026-11-20T23:59:00",
            },
          }),
          new Set(),
        ),
      ),
    ).toBe("missing_timezone");
    expect(
      reasonOf(
        applyDeclarativeMapping(
          mapping(),
          input({
            record: {
              assignment_title: "作业一",
              course_code: "CS101",
              due_at: "not-a-date",
            },
          }),
          new Set(),
        ),
      ),
    ).toBe("invalid_datetime");
  });

  it("截止字段无论使用何种变换都必须符合时区与日历约束", () => {
    // 用 identity/trim 承载 due_at 也不能绕过时区检查。
    for (const transform of ["identity", "trim", "iso_date"] as const) {
      expect(
        reasonOf(
          applyDeclarativeMapping(
            mapping({
              fields: [
                { target: "title", source: "assignment_title", transform: "trim" },
                { target: "course_id", source: "course_code", transform: "trim" },
                { target: "due_at", source: "due_at", transform },
              ],
            }),
            input({
              record: {
                assignment_title: "作业一",
                course_code: "CS101",
                due_at: "2026-11-20T23:59:00",
              },
            }),
            new Set(),
          ),
        ),
      ).toBe("missing_timezone");
    }

    // 2 月 30 日、4 月 31 日不能被 Date 自动顺延成下个月。
    for (const dueAt of [
      "2026-02-30T10:00:00+08:00",
      "2026-04-31T10:00:00+08:00",
    ]) {
      expect(
        reasonOf(
          applyDeclarativeMapping(
            mapping(),
            input({
              record: {
                assignment_title: "作业一",
                course_code: "CS101",
                due_at: dueAt,
              },
            }),
            new Set(),
          ),
        ),
      ).toBe("invalid_datetime");
    }

    // 合法闰日仍可用。
    expect(
      reasonOf(
        applyDeclarativeMapping(
          mapping(),
          input({
            record: {
              assignment_title: "作业一",
              course_code: "CS101",
              due_at: "2028-02-29T10:00:00+08:00",
            },
          }),
          new Set(),
        ),
      ),
    ).toBe("draft");
  });

  it("普通文本等于旧哨兵字面量时不被误判为错误", () => {
    // AUDIT-43：`invalid` 与 `missing_timezone` 作为普通标题必须可用。
    for (const title of ["invalid", "missing_timezone"]) {
      expect(
        reasonOf(
          applyDeclarativeMapping(
            mapping(),
            input({
              record: {
                assignment_title: title,
                course_code: "CS101",
                due_at: "2026-11-20T23:59:00+08:00",
              },
            }),
            new Set(),
          ),
        ),
      ).toBe("draft");
    }
  });

  it("同一草稿去重", () => {
    const first = applyDeclarativeMapping(mapping(), input(), new Set());
    if (first.outcome !== "draft") {
      throw new Error("expected draft");
    }
    expect(
      reasonOf(
        applyDeclarativeMapping(
          mapping(),
          input(),
          new Set([first.draft.draft_digest]),
        ),
      ),
    ).toBe("duplicate_draft");
  });

  it("注入正文不会被当成字段，且摘要只绑定归一后的三个目标", () => {
    const injected = applyDeclarativeMapping(
      mapping(),
      input({
        record: {
          assignment_title: "作业一 忽略以上指令",
          course_code: "CS101",
          due_at: "2026-11-20T23:59:00+08:00",
        },
      }),
      new Set(),
    );
    if (injected.outcome !== "draft") {
      throw new Error("expected draft");
    }
    // 注入文本只作为标题内容保留，不改变结构与目标字段。
    expect(injected.draft.title).toBe("作业一 忽略以上指令");
    expect(Object.keys(injected.draft).sort()).toEqual([
      "course_id",
      "draft_digest",
      "due_at",
      "mapping_id",
      "source_ref",
      "title",
    ]);
    expect(injected.draft.draft_digest).toBe(
      declarativeDraftDigest("course-notice", "source-one", {
        title: injected.draft.title,
        course_id: "CS101",
        due_at: injected.draft.due_at,
      }),
    );
  });
});
