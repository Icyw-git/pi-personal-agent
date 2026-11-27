/**
 * LATER-05：云草稿映射台账。
 *
 * 只使用合成绑定与声明；不调用远端 API、不创建/更新/删除远端草稿。
 */

import { afterEach, describe, expect, it } from "vitest";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  CloudDraftService,
  StoredEmailDraftBindingSource,
  type CloudDraftBindingSource,
} from "../../src/application/cloudDraftService.js";
import { AppError } from "../../src/contracts/errors.js";
import type { CloudDraftLocalBinding } from "../../src/domain/cloudDraft.js";
import {
  createHarness,
  TEST_ACTOR,
  type Harness,
} from "../support/harness.js";

const DIGEST = "a".repeat(64);
const REMOTE = "b".repeat(64);

function bindings(): readonly CloudDraftLocalBinding[] {
  return [
    {
      local_draft_id: "draft-one",
      account_ref: "account-one",
      local_revision: 2,
      local_content_digest: DIGEST,
    },
  ];
}

function bindingSource(): CloudDraftBindingSource {
  const binding = bindings()[0]!;
  return {
    get: (localDraftId) =>
      localDraftId === binding.local_draft_id ? binding : undefined,
  };
}

function draft(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    cloud_draft_id: "cloud-one",
    local_draft_id: "draft-one",
    account_ref: "account-one",
    remote_ref_digest: REMOTE,
    local_revision: 2,
    local_content_digest: DIGEST,
    state: "declared",
    operations: ["create"],
    synthetic: true,
    ...overrides,
  };
}

function codeOf(action: () => unknown): string {
  try {
    action();
    return "unexpected_success";
  } catch (error) {
    return error instanceof AppError ? error.code : "internal_error";
  }
}

describe("云草稿映射台账", () => {
  let harness: Harness | undefined;

  afterEach(() => {
    harness?.cleanup();
    harness = undefined;
  });

  it("默认能力全关，登记被拒且不落库", () => {
    const h = createHarness();
    harness = h;
    const service = new CloudDraftService(h.deps, bindingSource());
    expect(service.register(h.actor, draft())).toMatchObject({
      outcome: "rejected",
      reason: "operation_not_allowed",
    });
    const view = service.list(h.actor);
    expect(view).toMatchObject({
      total: 0,
      remote_write_supported: false,
      real_execution: "not_run",
    });
    expect(view.capabilities).toEqual({
      create: false,
      update: false,
      delete: false,
    });
  });

  it("仅开放 create 时 update/delete 被拒绝，且重复标识失败关闭", () => {
    const h = createHarness();
    harness = h;
    const service = new CloudDraftService(h.deps, bindingSource(), {
      create: true,
      update: false,
      delete: false,
    });
    expect(service.register(h.actor, draft())).toMatchObject({
      outcome: "accepted",
      operations: ["create"],
      remote_writes: "not_permitted",
      grants: "none",
      execution: "not_run",
    });
    expect(
      service.register(
        h.actor,
        draft({ cloud_draft_id: "cloud-two", operations: ["update"] }),
      ),
    ).toMatchObject({ outcome: "rejected", reason: "operation_not_allowed" });
    expect(codeOf(() => service.register(h.actor, draft()))).toBe(
      "precondition_failed",
    );
    expect(service.list(h.actor).total).toBe(1);
  });

  it("本地草稿缺失、远端标识复用与远端漂移都拒绝", () => {
    const h = createHarness();
    harness = h;
    const service = new CloudDraftService(h.deps, bindingSource(), {
      create: true,
      update: true,
      delete: true,
    });
    expect(
      service.register(h.actor, draft({ local_draft_id: "missing" })),
    ).toMatchObject({ outcome: "rejected", reason: "local_draft_missing" });

    service.register(h.actor, draft());
    expect(
      service.register(
        h.actor,
        draft({ cloud_draft_id: "cloud-dup-ref" }),
      ),
    ).toMatchObject({ outcome: "rejected", reason: "remote_ref_reused" });

    expect(
      service.register(
        h.actor,
        draft({
          cloud_draft_id: "cloud-drift",
          remote_ref_digest: "d".repeat(64),
          remote_content_digest: "e".repeat(64),
        }),
      ),
    ).toMatchObject({ outcome: "rejected", reason: "remote_drift" });
  });

  it("映射在重启后保留，重复标识和远端引用仍然失败关闭", () => {
    const h = createHarness();
    harness = h;
    const service = new CloudDraftService(h.deps, bindingSource(), {
      create: true,
      update: false,
      delete: false,
    });
    expect(
      service.register(
        h.actor,
        draft({ state: "confirmed", remote_content_digest: DIGEST }),
      ),
    ).toMatchObject({ outcome: "accepted" });

    h.reopen();
    const reopened = new CloudDraftService(h.deps, bindingSource(), {
      create: true,
      update: false,
      delete: false,
    });
    expect(reopened.list(h.actor)).toMatchObject({
      total: 1,
      confirmed: 1,
    });
    expect(codeOf(() => reopened.register(h.actor, draft()))).toBe(
      "precondition_failed",
    );
    expect(
      reopened.register(
        h.actor,
        draft({ cloud_draft_id: "cloud-two" }),
      ),
    ).toMatchObject({ outcome: "rejected", reason: "remote_ref_reused" });
  });

  it("容量上限跨重启保留", () => {
    const h = createHarness();
    harness = h;
    const service = new CloudDraftService(h.deps, bindingSource(), {
      create: true,
      update: false,
      delete: false,
    });
    for (let index = 0; index < 64; index += 1) {
      expect(
        service.register(
          h.actor,
          draft({
            cloud_draft_id: `cloud-${index}`,
            remote_ref_digest: index.toString(16).padStart(64, "0"),
          }),
        ),
      ).toMatchObject({ outcome: "accepted" });
    }

    h.reopen();
    const reopened = new CloudDraftService(h.deps, bindingSource(), {
      create: true,
      update: false,
      delete: false,
    });
    expect(reopened.list(h.actor).total).toBe(64);
    expect(
      codeOf(() =>
        reopened.register(
          h.actor,
          draft({
            cloud_draft_id: "cloud-overflow",
            remote_ref_digest: "f".repeat(64),
          }),
        ),
      ),
    ).toBe("capacity_exceeded");
  });

  it("损坏的持久化记录在构造时失败关闭", () => {
    const h = createHarness();
    harness = h;
    const service = new CloudDraftService(h.deps, bindingSource(), {
      create: true,
      update: false,
      delete: false,
    });
    service.register(h.actor, draft());

    const db = new DatabaseSync(join(h.root, "private-domain.sqlite"));
    db.prepare(
      "UPDATE cloud_draft_mappings SET record_json = ? WHERE cloud_draft_id = ?",
    ).run("{}", "cloud-one");
    db.close();

    expect(
      codeOf(
        () =>
          new CloudDraftService(h.deps, bindingSource(), {
            create: true,
            update: false,
            delete: false,
          }),
      ),
    ).toBe("internal_error");
  });

  it("列表摘要不含正文与真实远端 id，手机只读拒绝本机 actor", () => {
    const h = createHarness();
    harness = h;
    const service = new CloudDraftService(h.deps, bindingSource(), {
      create: true,
      update: true,
      delete: true,
    });
    service.register(
      h.actor,
      draft({ remote_content_digest: DIGEST, state: "confirmed" }),
    );
    const view = service.list(h.actor);
    expect(view).toMatchObject({
      total: 1,
      confirmed: 1,
      drifted: 0,
      remote_write_supported: false,
    });
    expect(view.drafts[0]).toMatchObject({
      cloud_draft_id: "cloud-one",
      local_draft_id: "draft-one",
      content_match: "match",
      remote_writes: "not_permitted",
    });
    expect(JSON.stringify(view)).not.toContain(REMOTE);
    expect(JSON.stringify(view)).not.toContain(DIGEST);
    expect(codeOf(() => service.listForDevice(h.actor))).toBe("forbidden");
    expect(codeOf(() => service.get(h.actor, { cloud_draft_id: "missing" }))).toBe(
      "precondition_failed",
    );
  });

  it("正式绑定从私密库当前草稿派生，修订或丢弃后不能继续复用旧声明", () => {
    const h = createHarness();
    harness = h;
    h.actionCenter.accounts.connectSynthetic(TEST_ACTOR, {
      account_id: "synthetic_cloud_draft",
      subject: "owner@example.test",
      connector_id: "fake-email",
    });
    const local = h.actionCenter.drafts.prepare(TEST_ACTOR, {
      account_id: "synthetic_cloud_draft",
      to: ["recipient@example.test"],
      subject: "Synthetic cloud draft",
      body: "Synthetic body.",
      visibility: "private",
    }).draft;
    const service = new CloudDraftService(
      h.deps,
      new StoredEmailDraftBindingSource(h.deps),
      { create: true, update: true, delete: true },
    );
    const input = draft({
      cloud_draft_id: "cloud-stored",
      local_draft_id: local.draft_id,
      account_ref: local.account_id,
      local_revision: local.revision,
      local_content_digest: local.payload_digest,
    });

    expect(service.register(h.actor, input)).toMatchObject({
      outcome: "accepted",
      local_draft_id: local.draft_id,
    });
    expect(
      service.register(
        h.actor,
        draft({
          ...input,
          cloud_draft_id: "cloud-self-reported",
          remote_ref_digest: "9".repeat(64),
          local_content_digest: "8".repeat(64),
        }),
      ),
    ).toMatchObject({
      outcome: "rejected",
      reason: "local_content_mismatch",
    });

    h.actionCenter.drafts.revise(TEST_ACTOR, {
      draft_id: local.draft_id,
      expected_revision: local.revision,
      to: ["recipient@example.test"],
      subject: "Synthetic cloud draft",
      body: "Revised synthetic body.",
      visibility: "private",
    });
    h.reopen();
    const reopened = new CloudDraftService(
      h.deps,
      new StoredEmailDraftBindingSource(h.deps),
      { create: true, update: true, delete: true },
    );
    expect(
      reopened.register(
        h.actor,
        draft({
          ...input,
          cloud_draft_id: "cloud-stale",
          remote_ref_digest: "7".repeat(64),
        }),
      ),
    ).toMatchObject({
      outcome: "rejected",
      reason: "local_revision_stale",
    });

    const current = h.actionCenter.drafts.getPreview(TEST_ACTOR, {
      draft_id: local.draft_id,
    }).draft;
    h.actionCenter.drafts.discard(TEST_ACTOR, {
      draft_id: current.draft_id,
      expected_revision: current.revision,
    });
    h.reopen();
    const afterDiscard = new CloudDraftService(
      h.deps,
      new StoredEmailDraftBindingSource(h.deps),
      { create: true, update: true, delete: true },
    );
    expect(
      afterDiscard.register(
        h.actor,
        draft({
          ...input,
          cloud_draft_id: "cloud-missing",
          remote_ref_digest: "6".repeat(64),
          local_revision: current.revision,
          local_content_digest: current.payload_digest,
        }),
      ),
    ).toMatchObject({
      outcome: "rejected",
      reason: "local_draft_missing",
    });
  });
});


describe("云草稿工作台与手机只读入口", () => {
  let harness: Harness | undefined;

  afterEach(() => {
    harness?.cleanup();
    harness = undefined;
  });

  it("工作台未装配返回空视图，锁定页不含映射", () => {
    const h = createHarness();
    harness = h;
    const locked = h.workbench.workbench.getCloudDraftPage(h.actor);
    expect(locked.body).not.toContain("cloud-one");

    h.workbench.workbench.openSession(h.actor, {
      code: h.workbenchOptions.unlockCode,
    });
    expect(h.workbench.workbench.listCloudDrafts(h.actor)).toEqual({
      drafts: [],
      total: 0,
      confirmed: 0,
      unknown: 0,
      drifted: 0,
      capabilities: { create: false, update: false, delete: false },
      remote_write_supported: false,
      real_execution: "not_run",
      synthetic: true,
    });
  });

  it("页面展示映射与能力，无远端写入口", () => {
    const h = createHarness();
    harness = h;
    const service = new CloudDraftService(h.deps, bindingSource(), {
      create: true,
      update: false,
      delete: false,
    });
    service.register(h.actor, draft({ state: "confirmed" }));
    h.applyCloudDrafts(service);
    h.workbench.workbench.openSession(h.actor, {
      code: h.workbenchOptions.unlockCode,
    });

    const page = h.workbench.workbench.getCloudDraftPage(h.actor);
    expect(page.status).toBe(200);
    expect(page.body).toContain("cloud-one");
    expect(page.body).toContain("create 开放");
    expect(page.body).toContain("delete 关闭");
    expect(page.body).toContain("远端写 不支持");
    expect(page.body).not.toContain("<form");
    expect(page.body).not.toContain("<script");
  });

  it("手机只读拒绝本机 actor", () => {
    const h = createHarness();
    harness = h;
    const service = new CloudDraftService(h.deps, bindingSource(), {
      create: true,
      update: true,
      delete: true,
    });
    expect(codeOf(() => service.listForDevice(h.actor))).toBe("forbidden");
    expect(
      codeOf(() => service.getForDevice(h.actor, { cloud_draft_id: "cloud-one" })),
    ).toBe("forbidden");
  });
});
