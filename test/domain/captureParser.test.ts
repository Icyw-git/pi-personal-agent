import { describe, expect, it } from "vitest";
import { AppError } from "../../src/contracts/errors.js";
import { parseCaptureText } from "../../src/domain/captureParser.js";

describe("parseCaptureText", () => {
  it("解析固定键值行并保留确定性结果", () => {
    const parsed = parseCaptureText(
      [
        "提交课程报告",
        "kind: coursework",
        "due: 2026-11-20 09:00",
        "timezone: Asia/Shanghai",
        "next: 打开报告草稿",
        "project: 合成课程",
      ].join("\n"),
    );
    expect(parsed.title).toBe("提交课程报告");
    expect(parsed.kind).toBe("coursework");
    expect(parsed.due).toEqual({
      kind: "confirmed",
      due_at: "2026-11-20T01:00:00.000Z",
      due_timezone: "Asia/Shanghai",
    });
    expect(parsed.nextActionText).toBe("打开报告草稿");
    expect(parsed.projectName).toBe("合成课程");
  });

  it("没有键的第一行作为标题", () => {
    const parsed = parseCaptureText("等待对方回复\nwaiting: 对方确认时间");
    expect(parsed.title).toBe("等待对方回复");
    expect(parsed.waitingForText).toBe("对方确认时间");
    expect(parsed.kind).toBe("obligation");
  });

  it("缺标题时拒绝解析", () => {
    expect(() => parseCaptureText("due: 2026-11-20 09:00")).toThrowError(AppError);
    try {
      parseCaptureText("due: 2026-11-20 09:00");
    } catch (error) {
      expect((error as AppError).code).toBe("invalid_request");
    }
  });

  it("空内容被拒绝", () => {
    expect(() => parseCaptureText("  \n  ")).toThrowError(AppError);
  });

  it("未知键不进入结构化字段也不执行", () => {
    const parsed = parseCaptureText(
      "合成任务\nunknown: rm -rf /\nnext: 人工检查",
    );
    expect(parsed.title).toBe("合成任务");
    expect(parsed.nextActionText).toBe("人工检查");
    expect(JSON.stringify(parsed)).not.toContain("rm -rf");
  });

  it("接受带毫秒的 ISO 截止时间而不丢精度", () => {
    const parsed = parseCaptureText(
      "提交报告\nkind: coursework\ndue: 2026-11-27T10:00:00.123Z",
    );
    expect(parsed.due).toEqual({
      kind: "confirmed",
      due_at: "2026-11-27T10:00:00.123Z",
      due_timezone: "UTC",
    });
  });

  it("超长字段被拒绝", () => {
    expect(() => parseCaptureText(`合成任务\nnext: ${"x".repeat(501)}`)).toThrowError(
      AppError,
    );
  });
});
