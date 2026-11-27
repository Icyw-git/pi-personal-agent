/**
 * 保留期计划 CLI：参数守卫、只读打开与计划输出。
 *
 * 只使用临时数据根，不读取真实 .private-data 或账户。
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_STORE_LIMITS } from "../../src/contracts/common.js";
import { AppError } from "../../src/contracts/errors.js";
import { createServices } from "../../src/application/services.js";
import {
  main,
  parseRetentionPlanArgs,
  planForStore,
} from "../../src/entries/retentionPlan.js";
import { REPO_ROOT } from "../../src/entries/r6Shared.js";
import { openPrivateDomainStore } from "../../src/infrastructure/sqlite/domainStore.js";
import { JsonLineSafeLogger } from "../../src/ports/logger.js";
import { SystemClock } from "../../src/infrastructure/systemClock.js";
import { SequentialIdGenerator, TEST_ACTOR } from "../support/harness.js";

const roots: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  while (roots.length > 0) {
    const root = roots.pop();
    if (root !== undefined) {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

function tempRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "retention-plan-"));
  roots.push(root);
  return root;
}

function expectCode(action: () => unknown): void {
  expect(action).toThrowError(AppError);
  try {
    action();
  } catch (error) {
    expect((error as AppError).code).toBe("invalid_request");
  }
}

describe("parseRetentionPlanArgs", () => {
  it("接受绝对数据根与保留天数", () => {
    const root = tempRoot();
    expect(
      parseRetentionPlanArgs([
        "--data-root",
        root,
        "--inbox-days",
        "7",
        "--suggestion-days",
        "30",
        "--projection-days",
        "7",
        "--delivery-days",
        "30",
        "--action-days",
        "45",
      ]),
    ).toEqual({
      data_root: root,
      inboxDays: 7,
      suggestionDays: 30,
      projectionDays: 7,
      deliveryDays: 30,
      actionDays: 45,
    });
  });

  it("拒绝缺失/相对路径、未知参数与非法天数", () => {
    expectCode(() => parseRetentionPlanArgs([]));
    expectCode(() => parseRetentionPlanArgs(["--data-root", "relative/path"]));
    expectCode(() => parseRetentionPlanArgs(["--data-root", tempRoot(), "--delete"]));
    expectCode(() =>
      parseRetentionPlanArgs(["--data-root", tempRoot(), "--inbox-days", "0"]),
    );
    expectCode(() =>
      parseRetentionPlanArgs(["--data-root", tempRoot(), "--inbox-days", "abc"]),
    );
  });

  it("拒绝仓库内非 .private-data 路径", () => {
    expectCode(() =>
      parseRetentionPlanArgs(["--data-root", join(REPO_ROOT, "somewhere")]),
    );
  });
});

describe("planForStore / main", () => {
  function seed(root: string): void {
    const clock = new SystemClock();
    const logger = new JsonLineSafeLogger({ sink: () => {} });
    const store = openPrivateDomainStore({ dataRoot: root, clock, logger });
    const deps = {
      store,
      clock,
      ids: new SequentialIdGenerator(),
      logger,
      limits: DEFAULT_STORE_LIMITS,
    };
    const services = createServices(deps);
    services.inbox.capturePrivate(TEST_ACTOR, {
      request_id: "req-retention-cli-1",
      content: "合成保留期内容",
    });
    store.close();
  }

  it("只读打开并输出计划，不删除数据", () => {
    const root = tempRoot();
    seed(root);
    const clock = new SystemClock();
    const logger = new JsonLineSafeLogger({ sink: () => {} });
    const store = openPrivateDomainStore({ dataRoot: root, clock, logger });
    try {
      const plan = planForStore(store, { inboxDays: 7 });
      expect(plan.delete_supported).toBe(false);
      expect(plan.note).toBe("plan_only_terminal_records");
      expect(plan.classes.map((entry) => entry.class)).toEqual([
        "inbox_items",
        "suggestions",
        "projection_grants",
        "deliveries",
        "action_plans",
      ]);
      expect(store.read((tx) => tx.countInboxItems())).toBe(1);
    } finally {
      store.close();
    }
  });

  it("main 输出 JSON 且退出码为 0；缺失库返回 1", () => {
    const root = tempRoot();
    seed(root);
    const writes: string[] = [];
    vi.spyOn(process.stdout, "write").mockImplementation((chunk: unknown) => {
      writes.push(String(chunk));
      return true;
    });
    expect(main(["--data-root", root])).toBe(0);
    const parsed = JSON.parse(writes.join("")) as { delete_supported?: boolean };
    expect(parsed.delete_supported).toBe(false);
    expect(parsed).toMatchObject({
      classes: [
        { class: "inbox_items", retention_days: 7, eligible: 0 },
        { class: "suggestions", retention_days: 30, eligible: 0 },
        { class: "projection_grants", retention_days: 7, eligible: 0 },
        { class: "deliveries", retention_days: 30, eligible: 0 },
        { class: "action_plans", retention_days: 90, eligible: 0 },
      ],
    });

    const missing = tempRoot();
    const errors: string[] = [];
    vi.spyOn(process.stderr, "write").mockImplementation((chunk: unknown) => {
      errors.push(String(chunk));
      return true;
    });
    expect(main(["--data-root", missing])).toBe(1);
    expect(errors.join("")).toContain("precondition_failed");
  });
});
