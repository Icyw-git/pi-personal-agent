/**
 * E1-d-29：内嵌批准策略版本纯检查。
 *
 * 只验证缺失、漂移与当前三种映射到既有错误码；不读存储、不消费批准，
 * 也不把 host 常量写回批准。
 */

import { describe, expect, it } from "vitest";
import { EMBEDDED_APPROVAL_POLICY_VERSION } from "../../src/contracts/action.js";
import {
  assertEmbeddedApprovalPolicyVersion,
  isEmbeddedApprovalPolicyCurrent,
} from "../../src/domain/embeddedApprovalBinding.js";

function codeOf(run: () => void): string {
  try {
    run();
  } catch (error) {
    return (error as { code?: string }).code ?? "no-code";
  }
  return "no-error";
}

describe("assertEmbeddedApprovalPolicyVersion", () => {
  it("接受当前策略版本并返回批准记录的版本", () => {
    expect(
      assertEmbeddedApprovalPolicyVersion(
        { policy_version: EMBEDDED_APPROVAL_POLICY_VERSION },
        EMBEDDED_APPROVAL_POLICY_VERSION,
      ),
    ).toBe(EMBEDDED_APPROVAL_POLICY_VERSION);
    expect(
      isEmbeddedApprovalPolicyCurrent(
        { policy_version: EMBEDDED_APPROVAL_POLICY_VERSION },
        EMBEDDED_APPROVAL_POLICY_VERSION,
      ),
    ).toBe(true);
  });

  it("缺少策略版本的旧批准以 stale_approval 失败关闭", () => {
    expect(isEmbeddedApprovalPolicyCurrent({}, 1)).toBe(false);
    expect(codeOf(() => assertEmbeddedApprovalPolicyVersion({}, 1))).toBe(
      "stale_approval",
    );
  });

  it("策略版本漂移以 approval_invalidated 失败关闭", () => {
    const drifted = { policy_version: EMBEDDED_APPROVAL_POLICY_VERSION + 1 };
    expect(
      isEmbeddedApprovalPolicyCurrent(
        drifted,
        EMBEDDED_APPROVAL_POLICY_VERSION,
      ),
    ).toBe(false);
    expect(
      codeOf(() =>
        assertEmbeddedApprovalPolicyVersion(
          drifted,
          EMBEDDED_APPROVAL_POLICY_VERSION,
        ),
      ),
    ).toBe("approval_invalidated");
  });
});
