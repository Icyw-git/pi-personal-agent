/**
 * E1-d-17：课程上传结果分类纯函数。
 *
 * 只验证连接器结果到派发状态的映射与不可信响应复核，
 * 不经过存储、连接器调用或时钟。
 */

import { describe, expect, it } from "vitest";
import { classifyCourseUploadOutcome } from "../../src/domain/courseUploadOutcome.js";

describe("classifyCourseUploadOutcome", () => {
  it("marks a safe remote file id as succeeded", () => {
    expect(
      classifyCourseUploadOutcome({
        kind: "succeeded",
        remote_file_id: "file_000001",
      }),
    ).toEqual({ state: "succeeded", remote_file_id: "file_000001" });
  });

  it("turns a missing or unsafe remote file id into unknown", () => {
    for (const remote_file_id of [
      undefined,
      "",
      "file\u0000id",
      "x".repeat(257),
      42,
    ]) {
      expect(
        classifyCourseUploadOutcome({ kind: "succeeded", remote_file_id }),
      ).toEqual({
        state: "unknown",
        error_code: "connector_response_invalid",
      });
    }
  });

  it("keeps a known error code for failed results", () => {
    expect(
      classifyCourseUploadOutcome({
        kind: "failed",
        error_code: "connector_unavailable",
      }),
    ).toEqual({ state: "failed", error_code: "connector_unavailable" });
  });

  it("replaces an unknown error code with connector_response_invalid", () => {
    for (const error_code of [undefined, "not_a_code", 42]) {
      expect(classifyCourseUploadOutcome({ kind: "failed", error_code })).toEqual(
        { state: "failed", error_code: "connector_response_invalid" },
      );
      expect(
        classifyCourseUploadOutcome({ kind: "unknown", error_code }),
      ).toEqual({
        state: "unknown",
        error_code: "connector_response_invalid",
      });
    }
  });

  it("keeps a known error code for unknown results", () => {
    expect(
      classifyCourseUploadOutcome({
        kind: "unknown",
        error_code: "interrupted_needs_review",
      }),
    ).toEqual({ state: "unknown", error_code: "interrupted_needs_review" });
  });

  it("treats an unexpected result kind as unknown", () => {
    expect(classifyCourseUploadOutcome({ kind: "weird" })).toEqual({
      state: "unknown",
      error_code: "connector_response_invalid",
    });
  });

  it("does not mutate the input", () => {
    const input = { kind: "unknown", error_code: "connector_unavailable" };
    const snapshot = JSON.stringify(input);
    classifyCourseUploadOutcome(input);
    expect(JSON.stringify(input)).toBe(snapshot);
  });
});
