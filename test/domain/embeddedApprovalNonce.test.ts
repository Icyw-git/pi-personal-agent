/**
 * E1-d-28：内嵌批准 nonce 引用纯检查。
 *
 * 只验证引用缺失/形状错误映射到 `stale_approval`；不读存储、不消费批准，
 * 也不接触 nonce 明文。
 */

import { describe, expect, it } from "vitest";
import type { ObjectRef } from "../../src/contracts/common.js";
import {
  assertEmbeddedApprovalNonce,
  hasEmbeddedApprovalNonce,
} from "../../src/domain/embeddedApprovalBinding.js";
import { makeObjectRef } from "../support/factories.js";

const NONCE = makeObjectRef("approval_nonce", "object_000777");

function codeOf(run: () => void): string {
  try {
    run();
  } catch (error) {
    return (error as { code?: string }).code ?? "no-code";
  }
  return "no-error";
}

describe("assertEmbeddedApprovalNonce", () => {
  it("返回已签发的私有 approval_nonce 引用", () => {
    expect(assertEmbeddedApprovalNonce({ nonce_ref: NONCE })).toEqual(NONCE);
    expect(hasEmbeddedApprovalNonce({ nonce_ref: NONCE })).toBe(true);
  });

  it("缺少 nonce 引用的旧批准以 stale_approval 失败关闭", () => {
    expect(hasEmbeddedApprovalNonce({})).toBe(false);
    expect(codeOf(() => assertEmbeddedApprovalNonce({}))).toBe(
      "stale_approval",
    );
  });

  it("引用不是 approval_nonce 或不是 private 敏感度时拒绝", () => {
    const wrongKind = makeObjectRef("account_subject", "object_000778");
    expect(
      codeOf(() => assertEmbeddedApprovalNonce({ nonce_ref: wrongKind })),
    ).toBe("stale_approval");

    const wrongSensitivity: ObjectRef = {
      ...NONCE,
      sensitivity: "public",
    };
    expect(
      codeOf(() => assertEmbeddedApprovalNonce({ nonce_ref: wrongSensitivity })),
    ).toBe("stale_approval");
  });
});
