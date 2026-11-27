import { describe, expect, it } from "vitest";
import { requestLabel } from "../../src/application/mobileAgentRequestService.js";

describe("手机请求标签", () => {
  it("按用户可见字符截断，不拆开 ZWJ 表情", () => {
    const family = "👨‍👩‍👧‍👦";
    const label = requestLabel(family.repeat(80), 0, 0);

    expect(label).toBe(`${family.repeat(63)}…`);
    expect(label.endsWith("…")).toBe(true);
  });

  it("附件前缀参与同一字符预算", () => {
    const family = "👨‍👩‍👧‍👦";
    const label = requestLabel(family.repeat(80), 2, 3);

    expect(label).toMatch(/^\[2 张图片，3 个文件\] /u);
    expect(label.endsWith("…")).toBe(true);
    expect(label).not.toContain("\uFFFD");
  });
});
