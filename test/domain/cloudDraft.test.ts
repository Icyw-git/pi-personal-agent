/**
 * LATER-05：云草稿映射纯规则。
 *
 * 只比较声明与摘要；不调用远端 API、不创建/更新/删除远端草稿。
 */

import { describe, expect, it } from "vitest";
import {
  describeCloudDraft,
  registerCloudDraft,
  validateCloudDraft,
} from "../../src/domain/cloudDraft.js";
import type { CloudDraft } from "../../src/contracts/cloudDraft.js";

const DIGEST = "a".repeat(64);
const NEXT = "b".repeat(64);
const ALL = { create: true, update: true, delete: true };

function binding(overrides: Record<string, unknown> = {}) {
  return {
    local_draft_id: "draft-one",
    account_ref: "account-one",
    local_revision: 2,
    local_content_digest: DIGEST,
    ...overrides,
  };
}

function draft(overrides: Partial<CloudDraft> = {}): CloudDraft {
  return {
    cloud_draft_id: "cloud-one",
    local_draft_id: "draft-one",
    account_ref: "account-one",
    remote_ref_digest: NEXT,
    local_revision: 2,
    local_content_digest: DIGEST,
    state: "declared",
    operations: ["create"],
    synthetic: true,
    ...overrides,
  };
}

function reasonOf(result: ReturnType<typeof validateCloudDraft>): string {
  return result.ok ? "ok" : result.reason;
}

describe("云草稿映射纯规则", () => {
  it("本地草稿缺失或账户不符时拒绝", () => {
    expect(
      reasonOf(validateCloudDraft(undefined, draft(), ALL, new Set())),
    ).toBe("local_draft_missing");
    expect(
      reasonOf(
        validateCloudDraft(binding({ local_draft_id: "other" }), draft(), ALL, new Set()),
      ),
    ).toBe("local_draft_missing");
    expect(
      reasonOf(
        validateCloudDraft(binding({ account_ref: "other" }), draft(), ALL, new Set()),
      ),
    ).toBe("account_mismatch");
  });

  it("本地 revision 或内容摘要与绑定不一致时拒绝", () => {
    expect(
      reasonOf(
        validateCloudDraft(
          binding(),
          draft({ local_revision: 3 }),
          ALL,
          new Set(),
        ),
      ),
    ).toBe("local_revision_stale");
    // 自报本地摘要等于远端摘要不能绕过漂移判定。
    expect(
      reasonOf(
        validateCloudDraft(
          binding(),
          draft({
            local_content_digest: NEXT,
            remote_content_digest: NEXT,
          }),
          ALL,
          new Set(),
        ),
      ),
    ).toBe("local_content_mismatch");
  });

  it("能力未开放时拒绝，缺省全关", () => {    expect(
      reasonOf(validateCloudDraft(binding(), draft(), undefined, new Set())),
    ).toBe("operation_not_allowed");
    expect(
      reasonOf(
        validateCloudDraft(
          binding(),
          draft({ operations: ["create", "update"] }),
          { create: true, update: false, delete: false },
          new Set(),
        ),
      ),
    ).toBe("operation_not_allowed");
  });

  it("远端标识复用、删除未确认与远端漂移都拒绝", () => {
    expect(
      reasonOf(
        validateCloudDraft(binding(), draft(), ALL, new Set([NEXT])),
      ),
    ).toBe("remote_ref_reused");
    expect(
      reasonOf(
        validateCloudDraft(
          binding(),
          draft({ operations: ["delete"], state: "declared" }),
          ALL,
          new Set(),
        ),
      ),
    ).toBe("delete_requires_confirmation");
    expect(
      reasonOf(
        validateCloudDraft(
          binding(),
          draft({ remote_content_digest: NEXT }),
          ALL,
          new Set(),
        ),
      ),
    ).toBe("remote_drift");
    expect(
      reasonOf(
        validateCloudDraft(
          binding(),
          draft({ operations: ["delete"], state: "confirmed" }),
          ALL,
          new Set(),
        ),
      ),
    ).toBe("ok");
  });

  it("登记结果只到声明自洽，远端写始终不允许", () => {
    expect(registerCloudDraft(binding(), draft(), ALL, new Set())).toMatchObject({
      outcome: "accepted",
      operations: ["create"],
      remote_writes: "not_permitted",
      grants: "none",
      execution: "not_run",
    });
    expect(
      registerCloudDraft(binding(), draft({ account_ref: "other" }), ALL, new Set()),
    ).toMatchObject({ outcome: "rejected", reason: "account_mismatch" });
  });

  it("修改远端草稿同样要求远端已确认", () => {
    expect(
      reasonOf(
        validateCloudDraft(
          binding(),
          draft({ operations: ["update"], state: "declared" }),
          ALL,
          new Set(),
        ),
      ),
    ).toBe("update_requires_confirmation");
    expect(
      reasonOf(
        validateCloudDraft(
          binding(),
          draft({ operations: ["update"], state: "confirmed" }),
          ALL,
          new Set(),
        ),
      ),
    ).toBe("ok");
  });

  it("摘要区分一致、漂移与未知", () => {
    expect(describeCloudDraft(draft())).toMatchObject({
      content_match: "unknown",
      remote_writes: "not_permitted",
      grants: "none",
    });
    expect(
      describeCloudDraft(draft({ remote_content_digest: DIGEST })),
    ).toMatchObject({ content_match: "match" });
    expect(
      describeCloudDraft(draft({ remote_content_digest: "c".repeat(64) })),
    ).toMatchObject({ content_match: "drift" });
  });
});
