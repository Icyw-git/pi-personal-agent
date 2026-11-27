/**
 * S1 切片 4：工作区补丁应用日志台账。
 *
 * 只登记批次、阶段与判定；不替换文件、不操作 git。
 */

import { afterEach, describe, expect, it } from "vitest";
import { WorkspacePatchService } from "../../src/application/workspacePatchService.js";
import { AppError } from "../../src/contracts/errors.js";
import {
  createHarness,
  type Harness,
} from "../support/harness.js";

const BEFORE = "a".repeat(64);
const AFTER = "b".repeat(64);
const OTHER = "c".repeat(64);

function batch(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    batch_id: "batch-one",
    approval_digest: "d".repeat(64),
    policy_digest: "e".repeat(64),
    baseline_digest: "f".repeat(64),
    state: "prepared",
    files: [
      {
        path: "src/a.ts",
        exists_before: true,
        before_digest: BEFORE,
        after_digest: AFTER,
        state: "pending",
      },
      {
        path: "src/new.ts",
        exists_before: false,
        after_digest: AFTER,
        state: "pending",
      },
    ],
    recorded_at: "2026-11-17T00:00:00.000Z",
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

describe("工作区补丁台账", () => {
  let harness: Harness | undefined;

  afterEach(() => {
    harness?.cleanup();
    harness = undefined;
  });

  it("逐文件推进阶段，全部完成后记 applied", () => {
    const h = createHarness();
    harness = h;
    const service = new WorkspacePatchService(h.deps, [batch()]);
    expect(
      service.stageFile(h.actor, { batch_id: "batch-one", path: "src/a.ts" , observed_digest: AFTER }),
    ).toMatchObject({
      outcome: "applying",
      applied_files: 1,
      pending_files: 1,
      real_execution: "not_run",
    });
    expect(
      service.stageFile(h.actor, { batch_id: "batch-one", path: "src/new.ts" , observed_digest: AFTER }),
    ).toMatchObject({ outcome: "applied", applied_files: 2, pending_files: 0 });

    const view = service.list(h.actor);
    expect(view).toMatchObject({ total: 1, applied: 1, interrupted: 0 });
    expect(view.batches[0]).toMatchObject({
      state: "applied",
      file_count: 2,
      applied_files: 2,
      grants: "none",
    });
  });

  it("提交后字节不等于 after 时拒绝推进", () => {
    const h = createHarness();
    harness = h;
    const service = new WorkspacePatchService(h.deps, [batch()]);
    expect(
      service.stageFile(h.actor, {
        batch_id: "batch-one",
        path: "src/a.ts",
        observed_digest: BEFORE,
      }),
    ).toMatchObject({ outcome: "rejected", reason: "stage_digest_mismatch" });
    expect(service.get(h.actor, { batch_id: "batch-one" })).toMatchObject({
      state: "prepared",
      applied_files: 0,
    });
    expect(
      service.stageFile(h.actor, {
        batch_id: "batch-one",
        path: "src/a.ts",
        observed_digest: AFTER,
      }),
    ).toMatchObject({ outcome: "applying", applied_files: 1 });
  });

  it("重复推进、批次外文件与未登记批次失败关闭", () => {
    const h = createHarness();
    harness = h;
    const service = new WorkspacePatchService(h.deps, [batch()]);
    service.stageFile(h.actor, { batch_id: "batch-one", path: "src/a.ts" , observed_digest: AFTER });
    expect(
      service.stageFile(h.actor, { batch_id: "batch-one", path: "src/a.ts" , observed_digest: AFTER }),
    ).toMatchObject({ outcome: "rejected", reason: "stage_regression" });
    expect(
      service.stageFile(h.actor, { batch_id: "batch-one", path: "src/other.ts" , observed_digest: AFTER }),
    ).toMatchObject({ outcome: "rejected", reason: "file_not_in_batch" });
    expect(
      codeOf(() =>
        service.stageFile(h.actor, { batch_id: "missing", path: "src/a.ts" , observed_digest: AFTER }),
      ),
    ).toBe("precondition_failed");
  });

  it("恢复与回退只按观察判定，不操作 git", () => {
    const h = createHarness();
    harness = h;
    const service = new WorkspacePatchService(h.deps, [
      batch({ state: "interrupted" }),
    ]);

    const recovery = service.recovery(h.actor, {
      batch_id: "batch-one",
      observations: [
        { path: "src/a.ts", digest: AFTER },
        { path: "src/new.ts" },
      ],
    });
    expect(recovery).toMatchObject({
      state: "interrupted",
      applied: 1,
      not_applied: 1,
      modified: 0,
      reapply: "not_run",
      grants: "none",
    });

    const rollback = service.rollback(h.actor, {
      batch_id: "batch-one",
      observations: [
        { path: "src/a.ts", digest: OTHER },
        { path: "src/new.ts", digest: AFTER },
      ],
    });
    expect(rollback).toMatchObject({
      outcome: "rollback_blocked",
      restore: ["src/new.ts"],
      keep_modified: ["src/a.ts"],
      git_operations: "none",
      real_execution: "not_run",
    });
  });

  it("同一路径重复观察失败关闭，不按顺序消解冲突", () => {
    const h = createHarness();
    harness = h;
    const service = new WorkspacePatchService(h.deps, [
      batch({ state: "interrupted" }),
    ]);
    expect(
      codeOf(() =>
        service.recovery(h.actor, {
          batch_id: "batch-one",
          observations: [
            { path: "src/a.ts", digest: BEFORE },
            { path: "src/a.ts", digest: AFTER },
          ],
        }),
      ),
    ).toBe("invalid_request");
    expect(
      codeOf(() =>
        service.preflight(h.actor, {
          batch_id: "batch-one",
          approval_digest: "d".repeat(64),
          policy_digest: "e".repeat(64),
          baseline_digest: "f".repeat(64),
          observations: [
            { path: "src/a.ts", digest: BEFORE },
            { path: "src/a.ts", digest: OTHER },
          ],
        }),
      ),
    ).toBe("invalid_request");
  });

  it("非中断批次不做恢复判定", () => {
    const h = createHarness();
    harness = h;
    const service = new WorkspacePatchService(h.deps, [batch()]);
    service.stageFile(h.actor, {
      batch_id: "batch-one",
      path: "src/a.ts",
      observed_digest: AFTER,
    });
    expect(
      service.recovery(h.actor, {
        batch_id: "batch-one",
        observations: [
          { path: "src/a.ts", digest: AFTER },
          { path: "src/new.ts" },
        ],
      }),
    ).toMatchObject({
      state: "not_interrupted",
      files: [],
      applied: 0,
      not_applied: 0,
      modified: 0,
      reapply: "not_run",
    });
  });

  it("构造期重复批次与非法 before 摘要失败关闭", () => {
    const h = createHarness();
    harness = h;
    expect(
      codeOf(() => new WorkspacePatchService(h.deps, [batch(), batch()])),
    ).toBe("invalid_request");
    expect(
      codeOf(
        () =>
          new WorkspacePatchService(h.deps, [
            batch({
              files: [
                {
                  path: "src/a.ts",
                  exists_before: true,
                  after_digest: AFTER,
                  state: "pending",
                },
              ],
            }),
          ]),
      ),
    ).toBe("invalid_request");
  });
});


describe("工作区补丁预检入口", () => {
  let harness: Harness | undefined;

  afterEach(() => {
    harness?.cleanup();
    harness = undefined;
  });

  it("预检通过时不写任何字节，冲突时列出文件", () => {
    const h = createHarness();
    harness = h;
    const service = new WorkspacePatchService(h.deps, [batch()]);

    const ready = service.preflight(h.actor, {
      batch_id: "batch-one",
      approval_digest: "d".repeat(64),
      policy_digest: "e".repeat(64),
      baseline_digest: "f".repeat(64),
      observations: [
        { path: "src/a.ts", digest: BEFORE },
        { path: "src/new.ts" },
      ],
    });
    expect(ready).toMatchObject({
      outcome: "ready",
      writes: "none",
      grants: "none",
      real_execution: "not_run",
    });

    const blocked = service.preflight(h.actor, {
      batch_id: "batch-one",
      approval_digest: "d".repeat(64),
      policy_digest: "e".repeat(64),
      baseline_digest: "f".repeat(64),
      observations: [
        { path: "src/a.ts", digest: OTHER },
        { path: "src/new.ts" },
      ],
    });
    expect(blocked).toMatchObject({
      outcome: "blocked",
      reason: "external_edit",
      conflicts: ["src/a.ts"],
      writes: "none",
    });

    // 预检不改阶段，批次仍为 prepared。
    expect(service.get(h.actor, { batch_id: "batch-one" })).toMatchObject({
      state: "prepared",
      applied_files: 0,
    });
    expect(
      codeOf(() =>
        service.preflight(h.actor, {
          batch_id: "missing",
          approval_digest: "d".repeat(64),
          policy_digest: "e".repeat(64),
          baseline_digest: "f".repeat(64),
          observations: [],
        }),
      ),
    ).toBe("precondition_failed");
  });
});


describe("工作区补丁日志持久化", () => {
  let harness: Harness | undefined;

  afterEach(() => {
    harness?.cleanup();
    harness = undefined;
  });

  it("阶段进度与批次状态在重启后保留", () => {
    const h = createHarness();
    harness = h;
    const service = new WorkspacePatchService(h.deps, [batch()]);
    service.stageFile(h.actor, { batch_id: "batch-one", path: "src/a.ts" , observed_digest: AFTER });

    h.reopen();
    const reloaded = new WorkspacePatchService(h.deps, [batch()]);
    expect(reloaded.get(h.actor, { batch_id: "batch-one" })).toMatchObject({
      state: "applying",
      applied_files: 1,
      pending_files: 1,
    });
    // 已完成文件不允许回退阶段。
    expect(
      reloaded.stageFile(h.actor, { batch_id: "batch-one", path: "src/a.ts" , observed_digest: AFTER }),
    ).toMatchObject({ outcome: "rejected", reason: "stage_regression" });
    expect(
      reloaded.stageFile(h.actor, { batch_id: "batch-one", path: "src/new.ts" , observed_digest: AFTER }),
    ).toMatchObject({ outcome: "applied", applied_files: 2 });
  });

  it("持久记录损坏时构造期失败关闭", () => {
    const h = createHarness();
    harness = h;
    new WorkspacePatchService(h.deps, [batch()]);
    h.deps.store.transaction((tx) =>
      tx.saveWorkspacePatch("batch-one", JSON.stringify({ batch_id: "batch-one", state: "bogus" }), h.clock.now()),
    );
    expect(
      codeOf(() => new WorkspacePatchService(h.deps, [batch()])),
    ).toBe("internal_error");
  });

  it("非 JSON 日志也在构造期失败关闭，不按空日志覆盖写入", () => {
    const h = createHarness();
    harness = h;
    new WorkspacePatchService(h.deps, [batch()]);
    h.deps.store.transaction((tx) =>
      tx.saveWorkspacePatch("batch-one", "{not json", h.clock.now()),
    );
    expect(
      codeOf(() => new WorkspacePatchService(h.deps, [batch()])),
    ).toBe("internal_error");
  });
});


describe("工作区补丁日志工作台只读页", () => {
  let harness: Harness | undefined;

  afterEach(() => {
    harness?.cleanup();
    harness = undefined;
  });

  it("未装配时返回空视图，锁定页不含批次", () => {
    const h = createHarness();
    harness = h;
    const locked = h.workbench.workbench.getWorkspacePatchPage(h.actor);
    expect(locked.body).not.toContain("batch-one");

    h.workbench.workbench.openSession(h.actor, {
      code: h.workbenchOptions.unlockCode,
    });
    expect(h.workbench.workbench.listWorkspacePatches(h.actor)).toEqual({
      batches: [],
      total: 0,
      applied: 0,
      interrupted: 0,
      real_execution: "not_run",
      synthetic: true,
    });
  });

  it("列表与详情只显示计数与状态，不含路径或摘要", () => {
    const h = createHarness();
    harness = h;
    const service = new WorkspacePatchService(h.deps, [
      batch({ state: "interrupted" }),
    ]);
    h.applyWorkspacePatches(service);
    h.workbench.workbench.openSession(h.actor, {
      code: h.workbenchOptions.unlockCode,
    });

    const page = h.workbench.workbench.getWorkspacePatchPage(h.actor);
    expect(page.status).toBe(200);
    expect(page.body).toContain("batch-one");
    expect(page.body).toContain("interrupted");
    expect(page.body).toContain("文件 2");
    expect(page.body).not.toContain("src/a.ts");
    expect(page.body).not.toContain(BEFORE);
    expect(page.body).not.toContain("<form");

    const detail = h.workbench.workbench.getWorkspacePatchDetailPage(h.actor, {
      batch_id: "batch-one",
    });
    expect(detail.body).toContain("batch-one");
    expect(detail.body).toContain("待应用 2");
    expect(detail.body).not.toContain("src/new.ts");
    expect(detail.body).not.toContain("<script");
  });

  it("未装配详情与未知批次失败关闭", () => {
    const h = createHarness();
    harness = h;
    h.workbench.workbench.openSession(h.actor, {
      code: h.workbenchOptions.unlockCode,
    });
    expect(
      codeOf(() =>
        h.workbench.workbench.getWorkspacePatchDetailPage(h.actor, {
          batch_id: "batch-one",
        }),
      ),
    ).toBe("precondition_failed");

    const service = new WorkspacePatchService(h.deps, [batch()]);
    h.applyWorkspacePatches(service);
    h.workbench.workbench.openSession(h.actor, {
      code: h.workbenchOptions.unlockCode,
    });
    expect(
      codeOf(() =>
        h.workbench.workbench.getWorkspacePatchDetailPage(h.actor, {
          batch_id: "missing",
        }),
      ),
    ).toBe("precondition_failed");
  });
});

describe("补丁批次中断登记与阶段门", () => {
  let harness: Harness | undefined;

  afterEach(() => {
    harness?.cleanup();
    harness = undefined;
  });

  it("外部编辑与写入失败标 recovery_required，其余标 interrupted", () => {
    const h = createHarness();
    harness = h;
    const service = new WorkspacePatchService(h.deps, [
      batch(),
      batch({ batch_id: "batch-two" }),
    ]);
    service.stageFile(h.actor, { batch_id: "batch-one", path: "src/a.ts" , observed_digest: AFTER });

    const external = service.interrupt(h.actor, {
      batch_id: "batch-one",
      reason: "external_edit",
    });
    expect(external).toMatchObject({
      outcome: "recovery_required",
      reason: "external_edit",
      applied_files: 1,
      pending_files: 1,
      reapply: "not_run",
      grants: "none",
    });
    expect(service.get(h.actor, { batch_id: "batch-one" })).toMatchObject({
      state: "recovery_required",
      applied_files: 1,
    });

    const shutdown = service.interrupt(h.actor, {
      batch_id: "batch-two",
      reason: "host_shutdown",
    });
    expect(shutdown).toMatchObject({ outcome: "interrupted" });
  });

  it("中断后不能再推进阶段，也不能重复中断", () => {
    const h = createHarness();
    harness = h;
    const service = new WorkspacePatchService(h.deps, [batch()]);
    service.stageFile(h.actor, { batch_id: "batch-one", path: "src/a.ts" , observed_digest: AFTER });
    service.interrupt(h.actor, {
      batch_id: "batch-one",
      reason: "write_failed",
    });

    expect(
      service.stageFile(h.actor, { batch_id: "batch-one", path: "src/new.ts" , observed_digest: AFTER }),
    ).toMatchObject({ outcome: "rejected", reason: "batch_already_interrupted" });
    expect(
      service.interrupt(h.actor, {
        batch_id: "batch-one",
        reason: "external_edit",
      }),
    ).toMatchObject({ outcome: "rejected", reason: "batch_already_interrupted" });
    expect(service.get(h.actor, { batch_id: "batch-one" })).toMatchObject({
      state: "recovery_required",
      applied_files: 1,
    });
  });

  it("已完成批次不能继续推进，未知批次中断失败关闭", () => {
    const h = createHarness();
    harness = h;
    const service = new WorkspacePatchService(h.deps, [batch()]);
    service.stageFile(h.actor, { batch_id: "batch-one", path: "src/a.ts" , observed_digest: AFTER });
    service.stageFile(h.actor, { batch_id: "batch-one", path: "src/new.ts" , observed_digest: AFTER });
    expect(service.get(h.actor, { batch_id: "batch-one" })).toMatchObject({
      state: "applied",
    });
    expect(
      service.stageFile(h.actor, { batch_id: "batch-one", path: "src/a.ts" , observed_digest: AFTER }),
    ).toMatchObject({ outcome: "rejected", reason: "batch_not_applying" });
    expect(
      service.interrupt(h.actor, { batch_id: "missing", reason: "external_edit" }),
    ).toMatchObject({ outcome: "rejected", reason: "unknown_batch" });
  });

  it("已回退的批次不能再标成中断", () => {
    const h = createHarness();
    harness = h;
    // 崩溃窗口：批次仍为 prepared，但已登记回退结论。
    const service = new WorkspacePatchService(h.deps, [batch()]);
    service.rollback(h.actor, {
      batch_id: "batch-one",
      observations: [
        { path: "src/a.ts", digest: AFTER },
        { path: "src/new.ts", digest: AFTER },
      ],
    });
    expect(
      service.interrupt(h.actor, {
        batch_id: "batch-one",
        reason: "external_edit",
      }),
    ).toMatchObject({ outcome: "rejected", reason: "already_rolled_back" });
  });

  it("已完成批次不能标成中断", () => {
    const h = createHarness();
    harness = h;
    const service = new WorkspacePatchService(h.deps, [batch()]);
    service.stageFile(h.actor, {
      batch_id: "batch-one",
      path: "src/a.ts",
      observed_digest: AFTER,
    });
    service.stageFile(h.actor, {
      batch_id: "batch-one",
      path: "src/new.ts",
      observed_digest: AFTER,
    });
    expect(service.get(h.actor, { batch_id: "batch-one" })).toMatchObject({
      state: "applied",
    });
    expect(
      service.interrupt(h.actor, {
        batch_id: "batch-one",
        reason: "host_shutdown",
      }),
    ).toMatchObject({ outcome: "rejected", reason: "batch_already_applied" });
    // 已完成状态不被改写。
    expect(service.get(h.actor, { batch_id: "batch-one" })).toMatchObject({
      state: "applied",
      applied_files: 2,
    });
  });

  it("中断状态持久化，重启后仍阻止推进", () => {
    const h = createHarness();
    harness = h;
    const service = new WorkspacePatchService(h.deps, [batch()]);
    service.interrupt(h.actor, { batch_id: "batch-one", reason: "external_edit" });

    h.reopen();
    const reloaded = new WorkspacePatchService(h.deps, [batch()]);
    expect(reloaded.get(h.actor, { batch_id: "batch-one" })).toMatchObject({
      state: "recovery_required",
    });
    expect(
      reloaded.stageFile(h.actor, { batch_id: "batch-one", path: "src/a.ts" , observed_digest: AFTER }),
    ).toMatchObject({ outcome: "rejected", reason: "batch_already_interrupted" });
  });
});

describe("补丁批次恢复处置", () => {
  let harness: Harness | undefined;

  afterEach(() => {
    harness?.cleanup();
    harness = undefined;
  });

  function interrupted(h: Harness): WorkspacePatchService {
    const service = new WorkspacePatchService(h.deps, [batch()]);
    service.stageFile(h.actor, { batch_id: "batch-one", path: "src/a.ts" , observed_digest: AFTER });
    service.interrupt(h.actor, {
      batch_id: "batch-one",
      reason: "external_edit",
    });
    return service;
  }

  it("批准与策略未变时可登记处置，不需要重新批准", () => {
    const h = createHarness();
    harness = h;
    const service = interrupted(h);

    expect(
      service.resolve(h.actor, {
        batch_id: "batch-one",
        action: "abandon",
        approval_digest: "d".repeat(64),
        policy_digest: "e".repeat(64),
      }),
    ).toMatchObject({
      outcome: "recorded",
      action: "abandon",
      reapproval_required: false,
      grants: "none",
      real_execution: "not_run",
    });
    expect(service.get(h.actor, { batch_id: "batch-one" })).toMatchObject({
      resolution_action: "abandon",
      reapproval_required: false,
    });
  });

  it("批准或策略已变化时标记需要重新批准，放弃不受影响", () => {
    const h = createHarness();
    harness = h;
    const service = interrupted(h);

    expect(
      service.resolve(h.actor, {
        batch_id: "batch-one",
        action: "require_reapproval",
        approval_digest: "9".repeat(64),
        policy_digest: "e".repeat(64),
      }),
    ).toMatchObject({
      outcome: "recorded",
      action: "require_reapproval",
      reapproval_required: true,
    });

    const second = createHarness();
    harness = second;
    const abandoned = interrupted(second);
    expect(
      abandoned.resolve(second.actor, {
        batch_id: "batch-one",
        action: "abandon",
        approval_digest: "d".repeat(64),
        policy_digest: "9".repeat(64),
      }),
    ).toMatchObject({
      outcome: "recorded",
      action: "abandon",
      reapproval_required: false,
    });
  });

  it("同一批次只登记一次处置，且结论在重启后保留", () => {
    const h = createHarness();
    harness = h;
    const service = interrupted(h);
    service.resolve(h.actor, {
      batch_id: "batch-one",
      action: "manual_review",
      approval_digest: "d".repeat(64),
      policy_digest: "e".repeat(64),
    });
    expect(
      service.resolve(h.actor, {
        batch_id: "batch-one",
        action: "abandon",
        approval_digest: "d".repeat(64),
        policy_digest: "e".repeat(64),
      }),
    ).toMatchObject({ outcome: "rejected", reason: "already_resolved" });

    h.reopen();
    const reloaded = new WorkspacePatchService(h.deps, [batch()]);
    expect(reloaded.get(h.actor, { batch_id: "batch-one" })).toMatchObject({
      resolution_action: "manual_review",
      reapproval_required: false,
    });
  });

  it("已回退批次不能再登记处置结论", () => {
    const h = createHarness();
    harness = h;
    const service = new WorkspacePatchService(h.deps, [
      batch({ state: "interrupted" }),
    ]);
    service.rollback(h.actor, {
      batch_id: "batch-one",
      observations: [
        { path: "src/a.ts", digest: AFTER },
        { path: "src/new.ts", digest: AFTER },
      ],
    });
    expect(
      service.resolve(h.actor, {
        batch_id: "batch-one",
        action: "abandon",
        approval_digest: "d".repeat(64),
        policy_digest: "e".repeat(64),
      }),
    ).toMatchObject({ outcome: "rejected", reason: "already_rolled_back" });
    expect(
      service.get(h.actor, { batch_id: "batch-one" }).resolution_action,
    ).toBeUndefined();
  });

  it("未中断批次与未知批次失败关闭", () => {
    const h = createHarness();
    harness = h;
    const service = new WorkspacePatchService(h.deps, [batch()]);
    expect(
      service.resolve(h.actor, {
        batch_id: "batch-one",
        action: "abandon",
        approval_digest: "d".repeat(64),
        policy_digest: "e".repeat(64),
      }),
    ).toMatchObject({ outcome: "rejected", reason: "batch_not_interrupted" });
    expect(
      service.resolve(h.actor, {
        batch_id: "missing",
        action: "abandon",
        approval_digest: "d".repeat(64),
        policy_digest: "e".repeat(64),
      }),
    ).toMatchObject({ outcome: "rejected", reason: "unknown_batch" });
  });
});

describe("补丁批次准备登记", () => {
  let harness: Harness | undefined;

  afterEach(() => {
    harness?.cleanup();
    harness = undefined;
  });

  function prepared(): Record<string, unknown> {
    return {
      batch_id: "batch-new",
      approval_digest: "d".repeat(64),
      policy_digest: "e".repeat(64),
      baseline_digest: "f".repeat(64),
      files: [
        {
          path: "src/a.ts",
          exists_before: true,
          before_digest: BEFORE,
          after_digest: AFTER,
        },
        { path: "src/new.ts", exists_before: false, after_digest: AFTER },
      ],
    };
  }

  it("准备只登记意图，批次进入 prepared 且不写文件", () => {
    const h = createHarness();
    harness = h;
    const service = new WorkspacePatchService(h.deps, []);
    expect(service.prepare(h.actor, prepared())).toMatchObject({
      outcome: "prepared",
      batch_id: "batch-new",
      file_count: 2,
      writes: "none",
      grants: "none",
      real_execution: "not_run",
    });
    expect(service.get(h.actor, { batch_id: "batch-new" })).toMatchObject({
      state: "prepared",
      applied_files: 0,
      pending_files: 2,
    });
    // 准备后仍需显式推进；准备本身不改变阶段。
    expect(
      service.stageFile(h.actor, { batch_id: "batch-new", path: "src/a.ts" , observed_digest: AFTER }),
    ).toMatchObject({ outcome: "applying", applied_files: 1 });
  });

  it("重复批次与超限失败关闭，准备结果持久", () => {
    const h = createHarness();
    harness = h;
    const service = new WorkspacePatchService(h.deps, []);
    service.prepare(h.actor, prepared());
    expect(service.prepare(h.actor, prepared())).toMatchObject({
      outcome: "rejected",
      reason: "batch_exists",
    });

    h.reopen();
    const reloaded = new WorkspacePatchService(h.deps, []);
    expect(reloaded.get(h.actor, { batch_id: "batch-new" })).toMatchObject({
      state: "prepared",
      file_count: 2,
    });
  });

  it("准备输入校验失败关闭，不落任何批次", () => {
    const h = createHarness();
    harness = h;
    const service = new WorkspacePatchService(h.deps, []);
    expect(
      codeOf(() =>
        service.prepare(h.actor, {
          ...prepared(),
          files: [
            {
              path: "src/a.ts",
              exists_before: true,
              after_digest: AFTER,
            },
          ],
        }),
      ),
    ).toBe("invalid_request");
    expect(
      codeOf(() =>
        service.prepare(h.actor, {
          ...prepared(),
          files: [
            {
              path: "src/a.ts",
              exists_before: true,
              before_digest: BEFORE,
              after_digest: AFTER,
            },
            {
              path: "src/a.ts",
              exists_before: false,
              after_digest: AFTER,
            },
          ],
        }),
      ),
    ).toBe("invalid_request");
    expect(service.list(h.actor).total).toBe(0);
  });
});

describe("补丁批次回退结论登记", () => {
  let harness: Harness | undefined;

  afterEach(() => {
    harness?.cleanup();
    harness = undefined;
  });

  it("回退结论写入日志，视图显示可还原与保留计数", () => {
    const h = createHarness();
    harness = h;
    const service = new WorkspacePatchService(h.deps, [
      batch({ state: "interrupted" }),
    ]);

    const rollback = service.rollback(h.actor, {
      batch_id: "batch-one",
      observations: [
        { path: "src/a.ts", digest: OTHER },
        { path: "src/new.ts", digest: AFTER },
      ],
    });
    expect(rollback).toMatchObject({
      outcome: "rollback_blocked",
      restore: ["src/new.ts"],
      keep_modified: ["src/a.ts"],
      git_operations: "none",
      real_execution: "not_run",
    });
    expect(service.get(h.actor, { batch_id: "batch-one" })).toMatchObject({
      rollback_state: "rollback_blocked",
      rollback_restore: 1,
      rollback_keep: 1,
    });
  });

  it("重复回退拒绝，避免用过期观察覆盖结论", () => {
    const h = createHarness();
    harness = h;
    const service = new WorkspacePatchService(h.deps, [
      batch({ state: "interrupted" }),
    ]);
    const observations = [
      { path: "src/a.ts", digest: AFTER },
      { path: "src/new.ts", digest: AFTER },
    ];
    expect(
      service.rollback(h.actor, { batch_id: "batch-one", observations }),
    ).toMatchObject({ outcome: "rolled_back", keep_modified: [] });
    expect(
      service.rollback(h.actor, {
        batch_id: "batch-one",
        observations: [
          { path: "src/a.ts", digest: OTHER },
          { path: "src/new.ts", digest: OTHER },
        ],
      }),
    ).toMatchObject({ outcome: "rejected", reason: "already_rolled_back" });
    expect(service.get(h.actor, { batch_id: "batch-one" })).toMatchObject({
      rollback_state: "rolled_back",
      rollback_keep: 0,
    });
  });

  it("回退结论在重启后保留，详情页只显示计数", () => {
    const h = createHarness();
    harness = h;
    const service = new WorkspacePatchService(h.deps, [
      batch({ state: "interrupted" }),
    ]);
    service.rollback(h.actor, {
      batch_id: "batch-one",
      observations: [
        { path: "src/a.ts", digest: OTHER },
        { path: "src/new.ts", digest: AFTER },
      ],
    });

    h.reopen();
    const reloaded = new WorkspacePatchService(h.deps, [
      batch({ state: "interrupted" }),
    ]);
    expect(reloaded.get(h.actor, { batch_id: "batch-one" })).toMatchObject({
      rollback_state: "rollback_blocked",
      rollback_restore: 1,
      rollback_keep: 1,
    });

    h.applyWorkspacePatches(reloaded);
    h.workbench.workbench.openSession(h.actor, {
      code: h.workbenchOptions.unlockCode,
    });
    const detail = h.workbench.workbench.getWorkspacePatchDetailPage(h.actor, {
      batch_id: "batch-one",
    });
    expect(detail.body).toContain("rollback_blocked");
    expect(detail.body).toContain("可还原 1");
    expect(detail.body).toContain("保留 1");
    expect(detail.body).toContain("未应用 0");
    expect(detail.body).not.toContain("src/a.ts");
  });

  it("缺少观察时恢复标 unknown，回退拒绝登记结论", () => {
    const h = createHarness();
    harness = h;
    const service = new WorkspacePatchService(h.deps, [
      batch({ state: "interrupted" }),
    ]);

    // 只观察 src/a.ts：src/new.ts 无法确认，不能当作“已确认不存在”。
    const recovery = service.recovery(h.actor, {
      batch_id: "batch-one",
      observations: [{ path: "src/a.ts", digest: AFTER }],
    });
    expect(recovery).toMatchObject({
      state: "interrupted",
      applied: 1,
      not_applied: 0,
      modified: 0,
      unknown: 1,
    });
    expect(recovery.files).toEqual([
      { path: "src/a.ts", state: "applied", needs_review: false },
      { path: "src/new.ts", state: "unknown", needs_review: true },
    ]);

    expect(
      service.rollback(h.actor, {
        batch_id: "batch-one",
        observations: [{ path: "src/a.ts", digest: AFTER }],
      }),
    ).toMatchObject({
      outcome: "rejected",
      reason: "incomplete_observation",
    });
    // 拒绝时不写回退结论。
    expect(
      service.get(h.actor, { batch_id: "batch-one" }).rollback_state,
    ).toBeUndefined();
  });

  it("空观察清单不误放行恢复与回退", () => {
    const h = createHarness();
    harness = h;
    const service = new WorkspacePatchService(h.deps, [
      batch({ state: "interrupted" }),
    ]);
    const recovery = service.recovery(h.actor, {
      batch_id: "batch-one",
      observations: [],
    });
    expect(recovery).toMatchObject({
      applied: 0,
      not_applied: 0,
      modified: 0,
      unknown: 2,
    });
    expect(
      service.rollback(h.actor, { batch_id: "batch-one", observations: [] }),
    ).toMatchObject({ outcome: "rejected", reason: "incomplete_observation" });
  });

  it("从未应用与用户修改分开报告，不把未应用算作受阻", () => {
    const h = createHarness();
    harness = h;
    const service = new WorkspacePatchService(h.deps, [
      batch({ state: "interrupted" }),
    ]);
    // a.ts 仍为 before（未应用）；new.ts 为 after（可还原）。
    const finding = service.rollback(h.actor, {
      batch_id: "batch-one",
      observations: [
        { path: "src/a.ts", digest: BEFORE },
        { path: "src/new.ts", digest: AFTER },
      ],
    });
    expect(finding).toMatchObject({
      outcome: "rolled_back",
      restore: ["src/new.ts"],
      keep_modified: [],
      not_applied: ["src/a.ts"],
    });
    expect(service.get(h.actor, { batch_id: "batch-one" })).toMatchObject({
      rollback_state: "rolled_back",
      rollback_restore: 1,
      rollback_keep: 0,
    });
  });

  it("从未写入的批次不登记回退结论", () => {
    const h = createHarness();
    harness = h;
    const service = new WorkspacePatchService(h.deps, [batch()]);
    expect(
      service.rollback(h.actor, {
        batch_id: "batch-one",
        observations: [
          { path: "src/a.ts", digest: BEFORE },
          { path: "src/new.ts" },
        ],
      }),
    ).toMatchObject({ outcome: "rejected", reason: "nothing_applied" });
    expect(service.get(h.actor, { batch_id: "batch-one" })).toMatchObject({
      state: "prepared",
    });
    expect(
      service.get(h.actor, { batch_id: "batch-one" }).rollback_state,
    ).toBeUndefined();
  });

  it("回退后不得再推进阶段或重新预检", () => {
    const h = createHarness();
    harness = h;
    const service = new WorkspacePatchService(h.deps, [
      batch({ state: "interrupted" }),
    ]);
    service.rollback(h.actor, {
      batch_id: "batch-one",
      observations: [
        { path: "src/a.ts", digest: OTHER },
        { path: "src/new.ts", digest: AFTER },
      ],
    });

    expect(
      service.stageFile(h.actor, { batch_id: "batch-one", path: "src/a.ts" , observed_digest: AFTER }),
    ).toMatchObject({ outcome: "rejected", reason: "already_rolled_back" });

    // 崩溃窗口：批次仍为 prepared 但已有回退结论时，预检也必须阻断。
    const prepared = createHarness();
    harness = prepared;
    const crashed = new WorkspacePatchService(prepared.deps, [batch()]);
    crashed.rollback(prepared.actor, {
      batch_id: "batch-one",
      observations: [
        { path: "src/a.ts", digest: AFTER },
        { path: "src/new.ts", digest: AFTER },
      ],
    });
    expect(
      crashed.preflight(prepared.actor, {
        batch_id: "batch-one",
        approval_digest: "d".repeat(64),
        policy_digest: "e".repeat(64),
        baseline_digest: "f".repeat(64),
        observations: [
          { path: "src/a.ts", digest: BEFORE },
          { path: "src/new.ts" },
        ],
      }),
    ).toMatchObject({
      outcome: "blocked",
      reason: "already_rolled_back",
      writes: "none",
    });
  });

  it("回退计数与结论不一致时构造期失败关闭", () => {
    const h = createHarness();
    harness = h;
    expect(
      codeOf(
        () =>
          new WorkspacePatchService(h.deps, [
            batch({
              state: "interrupted",
              rollback: {
                state: "rolled_back",
                restore_count: 1,
                keep_count: 1,
                recorded_at: "2026-11-17T00:00:00.000Z",
              },
            }),
          ]),
      ),
    ).toBe("invalid_request");
    expect(
      codeOf(
        () =>
          new WorkspacePatchService(h.deps, [
            batch({
              state: "interrupted",
              rollback: {
                state: "rolled_back",
                restore_count: 1,
                keep_count: 0,
                recorded_at: "2026-11-17T00:00:00.000Z",
              },
            }),
          ]),
      ),
    ).toBe("invalid_request");
  });

  it("批次状态与逐文件阶段脱节时构造期失败关闭", () => {
    const h = createHarness();
    harness = h;
    // applied 但文件仍 pending：预检/回退会以不存在的进度为基准。
    expect(
      codeOf(() => new WorkspacePatchService(h.deps, [batch({ state: "applied" })])),
    ).toBe("invalid_request");
    // prepared 却已有 applied 文件：等价于“未开始却已完成部分”。
    expect(
      codeOf(() =>
        new WorkspacePatchService(h.deps, [
          batch({
            files: [
              {
                path: "src/a.ts",
                exists_before: true,
                before_digest: BEFORE,
                after_digest: AFTER,
                state: "applied",
              },
              {
                path: "src/new.ts",
                exists_before: false,
                after_digest: AFTER,
                state: "pending",
              },
            ],
          }),
        ]),
      ),
    ).toBe("invalid_request");
  });

  it("加载期拒绝状态与文件阶段脱节的篡改记录", () => {
    const h = createHarness();
    harness = h;
    const service = new WorkspacePatchService(h.deps, [batch()]);
    service.stageFile(h.actor, {
      batch_id: "batch-one",
      path: "src/a.ts",
      observed_digest: AFTER,
    });
    const record = h.deps.store.read((tx) => tx.listWorkspacePatches())[0] as string;
    const state = JSON.parse(record) as { state: string };
    state.state = "applied";
    h.deps.store.transaction((tx) =>
      tx.saveWorkspacePatch("batch-one", JSON.stringify(state), h.clock.now()),
    );
    expect(
      codeOf(() => new WorkspacePatchService(h.deps, [batch()])),
    ).toBe("internal_error");
  });

  it("非中断批次带处置结论时加载期失败关闭", () => {
    const h = createHarness();
    harness = h;
    const service = new WorkspacePatchService(h.deps, [batch()]);
    service.stageFile(h.actor, {
      batch_id: "batch-one",
      path: "src/a.ts",
      observed_digest: AFTER,
    });
    service.stageFile(h.actor, {
      batch_id: "batch-one",
      path: "src/new.ts",
      observed_digest: AFTER,
    });
    const record = h.deps.store.read((tx) => tx.listWorkspacePatches())[0] as string;
    const state = JSON.parse(record) as Record<string, unknown>;
    state.resolution = {
      action: "manual_review",
      reapproval_required: false,
      recorded_at: "2026-11-17T00:00:00.000Z",
    };
    h.deps.store.transaction((tx) =>
      tx.saveWorkspacePatch("batch-one", JSON.stringify(state), h.clock.now()),
    );
    expect(
      codeOf(() => new WorkspacePatchService(h.deps, [batch()])),
    ).toBe("internal_error");
  });
});
