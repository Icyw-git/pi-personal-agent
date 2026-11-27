/**
 * S1 切片 4：工作区补丁应用日志与恢复/回退纯规则。
 *
 * 只比较摘要与阶段；不替换文件、不操作 git。
 */

import { describe, expect, it } from "vitest";
import {
  assessWorkspaceRecovery,
  assessWorkspaceRollback,
  preflightWorkspacePatch,
} from "../../src/domain/workspacePatch.js";
import type {
  WorkspacePatchBatch,
  WorkspacePatchObservation,
} from "../../src/contracts/workspacePatch.js";

const BEFORE = "a".repeat(64);
const AFTER = "b".repeat(64);
const OTHER = "c".repeat(64);

function batch(overrides: Partial<WorkspacePatchBatch> = {}): WorkspacePatchBatch {
  return {
    batch_id: "batch-one",
    approval_digest: "d".repeat(64),
    policy_digest: "e".repeat(64),
    baseline_digest: "f".repeat(64),
    state: "interrupted",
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

describe("工作区补丁恢复判定", () => {
  it("区分未应用、已应用与后续修改", () => {
    const observations: WorkspacePatchObservation[] = [
      { path: "src/a.ts", digest: AFTER },
      { path: "src/new.ts" },
    ];
    const finding = assessWorkspaceRecovery(batch(), observations);
    expect(finding).toMatchObject({
      state: "interrupted",
      applied: 1,
      not_applied: 1,
      modified: 0,
      reapply: "not_run",
      grants: "none",
    });
    expect(finding.files[0]).toMatchObject({ path: "src/a.ts", state: "applied" });
    expect(finding.files[1]).toMatchObject({
      path: "src/new.ts",
      state: "not_applied",
    });
  });

  it("第三种内容标记为后续修改并要求人工核对", () => {
    const finding = assessWorkspaceRecovery(batch(), [
      { path: "src/a.ts", digest: OTHER },
      { path: "src/new.ts", digest: AFTER },
    ]);
    expect(finding).toMatchObject({ modified: 1, applied: 1 });
    expect(finding.files[0]).toMatchObject({
      state: "modified",
      needs_review: true,
    });
  });

  it("recovery_required 保持原状态，缺失观察不推断为未修改", () => {
    // 空观察：两个文件都无法确认，不能按“未提供=不存在”判成未应用。
    const empty = assessWorkspaceRecovery(
      batch({ state: "recovery_required" }),
      [],
    );
    expect(empty).toMatchObject({
      state: "recovery_required",
      applied: 0,
      not_applied: 0,
      modified: 0,
      unknown: 2,
    });

    // 完整观察下才给出三态判定，并保留 recovery_required。
    const full = assessWorkspaceRecovery(
      batch({ state: "recovery_required" }),
      [
        { path: "src/a.ts", digest: BEFORE },
        { path: "src/new.ts", digest: OTHER },
      ],
    );
    expect(full).toMatchObject({
      state: "recovery_required",
      not_applied: 1,
      modified: 1,
      unknown: 0,
    });
  });

  it("缺少单个文件的观察时标 unknown 且要求人工核对", () => {
    const finding = assessWorkspaceRecovery(batch(), [
      { path: "src/a.ts", digest: AFTER },
    ]);
    expect(finding).toMatchObject({ applied: 1, unknown: 1 });
    expect(finding.files[1]).toMatchObject({
      path: "src/new.ts",
      state: "unknown",
      needs_review: true,
    });
  });
});

describe("工作区补丁回退判定", () => {
  it("全部仍为 after 时可完整回退", () => {
    const finding = assessWorkspaceRollback(batch(), [
      { path: "src/a.ts", digest: AFTER },
      { path: "src/new.ts", digest: AFTER },
    ]);
    expect(finding).toMatchObject({
      state: "rolled_back",
      restore: ["src/a.ts", "src/new.ts"],
      keep_modified: [],
      git_operations: "none",
      grants: "none",
    });
  });

  it("发现用户修改即保留并报告 rollback_blocked", () => {
    const finding = assessWorkspaceRollback(batch(), [
      { path: "src/a.ts", digest: OTHER },
      { path: "src/new.ts", digest: AFTER },
    ]);
    expect(finding).toMatchObject({
      state: "rollback_blocked",
      restore: ["src/new.ts"],
      keep_modified: ["src/a.ts"],
    });
  });
});


describe("工作区补丁应用前预检", () => {
  const input = {
    batch_id: "batch-one",
    approval_digest: "d".repeat(64),
    policy_digest: "e".repeat(64),
    baseline_digest: "f".repeat(64),
    observations: [
      { path: "src/a.ts", digest: BEFORE },
      { path: "src/new.ts" },
    ],
  };

  it("全部命中基线、批准与 before 字节时允许尝试替换", () => {
    const finding = preflightWorkspacePatch(
      batch({ state: "prepared" }),
      input,
    );
    expect(finding).toMatchObject({
      outcome: "ready",
      conflicts: [],
      writes: "none",
      grants: "none",
      real_execution: "not_run",
    });
  });

  it("批次未就绪、基线/批准/策略漂移都整批零写入", () => {
    expect(
      preflightWorkspacePatch(batch({ state: "applying" }), input),
    ).toMatchObject({ outcome: "blocked", reason: "batch_not_prepared" });
    expect(
      preflightWorkspacePatch(batch({ state: "prepared" }), {
        ...input,
        baseline_digest: "9".repeat(64),
      }),
    ).toMatchObject({ outcome: "blocked", reason: "baseline_mismatch" });
    expect(
      preflightWorkspacePatch(batch({ state: "prepared" }), {
        ...input,
        approval_digest: "9".repeat(64),
      }),
    ).toMatchObject({ outcome: "blocked", reason: "approval_mismatch" });
    expect(
      preflightWorkspacePatch(batch({ state: "prepared" }), {
        ...input,
        policy_digest: "9".repeat(64),
      }),
    ).toMatchObject({ outcome: "blocked", reason: "policy_mismatch" });
  });

  it("新增文件必须逐项观察并确认不存在", () => {
    const prepared = batch({
      state: "prepared",
      files: ["src/new.ts", "src/other.ts"].map((path) => ({
        path,
        exists_before: false,
        after_digest: AFTER,
        state: "pending",
      })),
    });
    expect(preflightWorkspacePatch(prepared, { ...input, observations: [] }))
      .toMatchObject({
        outcome: "blocked",
        conflicts: ["src/new.ts", "src/other.ts"],
        writes: "none",
      });
    expect(preflightWorkspacePatch(prepared, {
      ...input,
      observations: [{ path: "src/new.ts" }],
    })).toMatchObject({
      outcome: "blocked",
      conflicts: ["src/other.ts"],
      writes: "none",
    });
    expect(preflightWorkspacePatch(prepared, {
      ...input,
      observations: [{ path: "src/new.ts" }, { path: "src/other.ts" }],
    })).toMatchObject({ outcome: "ready", conflicts: [] });
  });

  it("外部编辑与新增文件已存在都列为冲突", () => {
    expect(
      preflightWorkspacePatch(batch({ state: "prepared" }), {
        ...input,
        observations: [
          { path: "src/a.ts", digest: OTHER },
          { path: "src/new.ts" },
        ],
      }),
    ).toMatchObject({
      outcome: "blocked",
      reason: "external_edit",
      conflicts: ["src/a.ts"],
    });
    expect(
      preflightWorkspacePatch(batch({ state: "prepared" }), {
        ...input,
        observations: [
          { path: "src/a.ts", digest: BEFORE },
          { path: "src/new.ts", digest: AFTER },
        ],
      }),
    ).toMatchObject({
      outcome: "blocked",
      reason: "external_edit",
      conflicts: ["src/new.ts"],
    });
  });
});
