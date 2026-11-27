/**
 * E1-d-31：最终预览统一执行状态与课程上传派发聚合纯规则。
 *
 * 只验证计划/派发事实到只读行动卡的映射；不经过存储、连接器或时钟。
 */

import { describe, expect, it } from "vitest";
import { aggregateCourseUploadDispatchState } from "../../src/domain/courseDispatchAggregate.js";
import { summarizeFinalPreviewExecution } from "../../src/domain/finalPreview.js";

describe("summarizeFinalPreviewExecution", () => {
  it("未派发的邮件计划报告 pending 且不冒充已开始", () => {
    expect(
      summarizeFinalPreviewExecution({
        kind: "email",
        planState: "awaiting_approval",
        notification: "pending",
      }),
    ).toEqual({
      plan_state: "awaiting_approval",
      dispatch_started: false,
      verification: "pending",
      notification: "pending",
    });
  });

  it("邮件派发已开始时即使没有回执也报告 inconclusive", () => {
    for (const planState of ["dispatched", "succeeded", "failed", "unknown"]) {
      expect(
        summarizeFinalPreviewExecution({
          kind: "email",
          planState,
          notification: "pending",
        }),
      ).toMatchObject({
        dispatch_started: true,
        verification: "inconclusive",
      });
    }
  });

  it("回执核验优先于派发核验与推测值", () => {
    expect(
      summarizeFinalPreviewExecution({
        kind: "email",
        planState: "succeeded",
        receiptVerification: "verified",
        dispatchVerification: "inconclusive",
        notification: "delivered",
      }),
    ).toEqual({
      plan_state: "succeeded",
      dispatch_started: true,
      verification: "verified",
      notification: "delivered",
    });
  });

  it("社交使用派发状态与核验，并保留 not_applicable 通知", () => {
    expect(
      summarizeFinalPreviewExecution({
        kind: "social",
        planState: "succeeded",
        dispatchState: "succeeded",
        dispatchVerification: "unverified",
        notification: "not_applicable",
      }),
    ).toEqual({
      plan_state: "succeeded",
      dispatch_state: "succeeded",
      dispatch_started: true,
      verification: "unverified",
      notification: "not_applicable",
    });
  });

  it("社交 unknown 计划没有派发记录时仍视为已开始", () => {
    expect(
      summarizeFinalPreviewExecution({
        kind: "social",
        planState: "unknown",
        notification: "pending",
      }),
    ).toMatchObject({ dispatch_started: true, verification: "inconclusive" });
  });

  it("课程计划未派发时不因 approved 状态被当作已开始", () => {
    expect(
      summarizeFinalPreviewExecution({
        kind: "course_submission",
        planState: "approved",
        notification: "not_applicable",
      }),
    ).toEqual({
      plan_state: "approved",
      dispatch_started: false,
      verification: "pending",
      notification: "not_applicable",
    });
  });

  it("课程存在派发记录时报告派发状态并保守标记 inconclusive", () => {
    expect(
      summarizeFinalPreviewExecution({
        kind: "course_upload",
        planState: "dispatched",
        dispatchState: "intent_recorded",
        notification: "not_applicable",
      }),
    ).toEqual({
      plan_state: "dispatched",
      dispatch_state: "intent_recorded",
      dispatch_started: true,
      verification: "inconclusive",
      notification: "not_applicable",
    });
  });
});

describe("aggregateCourseUploadDispatchState", () => {
  it("没有派发记录时返回 undefined", () => {
    expect(aggregateCourseUploadDispatchState([])).toBeUndefined();
  });

  it("unknown 优先于未结算意图与失败", () => {
    expect(
      aggregateCourseUploadDispatchState([
        { state: "succeeded" },
        { state: "failed" },
        { state: "intent_recorded" },
        { state: "unknown" },
      ]),
    ).toBe("unknown");
  });

  it("intent_recorded 优先于 failed，失败优先于成功", () => {
    expect(
      aggregateCourseUploadDispatchState([
        { state: "failed" },
        { state: "intent_recorded" },
      ]),
    ).toBe("intent_recorded");
    expect(
      aggregateCourseUploadDispatchState([
        { state: "succeeded" },
        { state: "failed" },
      ]),
    ).toBe("failed");
  });

  it("全部成功时返回 succeeded", () => {
    expect(
      aggregateCourseUploadDispatchState([
        { state: "succeeded" },
        { state: "succeeded" },
      ]),
    ).toBe("succeeded");
  });
});
