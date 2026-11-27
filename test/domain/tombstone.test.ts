import { describe, expect, it } from "vitest";
import { AppError } from "../../src/contracts/errors.js";
import { assertForgetModeAllowed, tombstoneBlocks } from "../../src/domain/tombstone.js";
import { makeTombstone } from "../support/factories.js";

const TOMBSTONE = makeTombstone({
  target_kind: "fact",
  target_id: "fact_000001",
  target_generation: 3,
  minimum_source_revision: 5,
});

describe("tombstoneBlocks", () => {
  it("阻止目标 generation 及更旧写者", () => {
    expect(tombstoneBlocks([TOMBSTONE], "fact", "fact_000001", 3, 9)).toBe(true);
    expect(tombstoneBlocks([TOMBSTONE], "fact", "fact_000001", 2, 9)).toBe(true);
  });

  it("阻止低于最低来源版本的候选", () => {
    expect(tombstoneBlocks([TOMBSTONE], "fact", "fact_000001", 4, 4)).toBe(true);
  });

  it("新 generation 与新来源版本可以通过", () => {
    expect(tombstoneBlocks([TOMBSTONE], "fact", "fact_000001", 4, 5)).toBe(false);
  });

  it("其他目标不受影响", () => {
    expect(tombstoneBlocks([TOMBSTONE], "fact", "fact_000002", 1, 1)).toBe(false);
    expect(tombstoneBlocks([TOMBSTONE], "commitment", "commitment_000001", 1, 1)).toBe(
      false,
    );
  });
});

describe("assertForgetModeAllowed", () => {
  it("revoke_connection 只适用于账户", () => {
    expect(() => assertForgetModeAllowed("account", "revoke_connection")).not.toThrow();
    expect(() => assertForgetModeAllowed("fact", "revoke_connection")).toThrowError(
      AppError,
    );
  });

  it("WorkItem 只支持删除本地 checkpoint", () => {
    expect(() =>
      assertForgetModeAllowed("work_item", "delete_local"),
    ).not.toThrow();
    expect(() =>
      assertForgetModeAllowed("work_item", "stop_use"),
    ).toThrowError(AppError);
  });
});
