import { describe, expect, it } from "vitest";
import { classifyMessageDispatchResult } from "../../src/domain/messageDispatchOutcome.js";

describe("消息派发回执身份", () => {
  it("冲突观察不能覆盖发送回执，也不能被分类为 verified", () => {
    expect(classifyMessageDispatchResult(
      { kind: "accepted", code: "precondition_failed", remoteMessageId: "A" },
      { verification: "verified", code: "ok", remoteMessageId: "B" },
    )).toEqual({
      nextState: "succeeded", executionCode: "verification_mismatch",
      verification: "mismatch", remoteMessageId: "A",
    });
  });

  it("身份一致且核验通过才采用 verified", () => {
    expect(classifyMessageDispatchResult(
      { kind: "accepted", code: "precondition_failed", remoteMessageId: "A" },
      { verification: "verified", code: "ok", remoteMessageId: "A" },
    )).toMatchObject({ verification: "verified", remoteMessageId: "A" });
  });

  it("没有发送 ID 时不采用 mismatch 的观察 ID", () => {
    expect(classifyMessageDispatchResult(
      { kind: "accepted", code: "precondition_failed" },
      { verification: "mismatch", code: "verification_mismatch", remoteMessageId: "B" },
    )).not.toHaveProperty("remoteMessageId");
  });
});
