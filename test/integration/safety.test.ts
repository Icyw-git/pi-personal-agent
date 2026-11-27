import { afterEach, describe, expect, it } from "vitest";
import { AppError } from "../../src/contracts/errors.js";
import { DEFAULT_STORE_LIMITS } from "../../src/contracts/common.js";
import { createHarness, type Harness } from "../support/harness.js";

const CANARY = "CANARY-SECRET-9f2c";

function expectAppError(action: () => unknown, code: string): AppError {
  try {
    action();
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    const appError = error as AppError;
    expect(appError.code).toBe(code);
    return appError;
  }
  throw new Error("expected action to fail");
}

function parsedLogLines(harness: Harness): readonly Record<string, unknown>[] {
  return harness.logLines.map((line) => JSON.parse(line) as Record<string, unknown>);
}

const ALLOWED_LOG_KEYS = new Set([
  "ts",
  "level",
  "event",
  "command",
  "code",
  "entity_kind",
  "state",
  "revision",
  "generation",
  "count",
  "duration_ms",
]);

describe("R1 safety boundaries", () => {
  let cleanupHarness: Harness | undefined;

  afterEach(() => {
    cleanupHarness?.cleanup();
    cleanupHarness = undefined;
  });

  function newHarness(options: Parameters<typeof createHarness>[0] = {}): Harness {
    const harness = createHarness(options);
    cleanupHarness = harness;
    return harness;
  }

  it("内容超限时不落盘任何收集项", () => {
    const harness = newHarness({
      limits: { ...DEFAULT_STORE_LIMITS, maxContentBytes: 16 },
    });
    expectAppError(
      () =>
        harness?.services.inbox.capturePrivate(harness.actor, {
          request_id: "req-big",
          content: "x".repeat(17),
        }),
      "payload_too_large",
    );
    expect(harness.store.read((tx) => tx.countInboxItems())).toBe(0);
    expect(harness.store.read((tx) => tx.countObjects())).toBe(0);
  });

  it("容量满时整体回滚，不清理既有未决证据", () => {
    const harness = newHarness({
      limits: { ...DEFAULT_STORE_LIMITS, maxInboxItems: 1 },
    });
    const first = harness.services.inbox.capturePrivate(harness.actor, {
      request_id: "req-1",
      content: "第一条合成输入",
    });

    expectAppError(
      () =>
        harness?.services.inbox.capturePrivate(harness.actor, {
          request_id: "req-2",
          content: "第二条合成输入",
        }),
      "capacity_exceeded",
    );

    expect(harness.store.read((tx) => tx.countInboxItems())).toBe(1);
    expect(harness.store.read((tx) => tx.countObjects())).toBe(1);
    expect(
      harness.store.read((tx) => tx.findInboxItem(first.inbox_item_id)?.state),
    ).toBe("received");
  });

  it("revision 冲突回滚新创建的对象", () => {
    const harness = newHarness();
    const { inbox, commitments } = harness.services;
    const captured = inbox.capturePrivate(harness.actor, {
      request_id: "req-1",
      content: "合成事务\nnext: 原始动作",
    });
    const triaged = inbox.triage(harness.actor, {
      inbox_item_id: captured.inbox_item_id,
      expected_revision: captured.revision,
    });
    const candidate = triaged.candidate;
    if (candidate === undefined) {
      throw new Error("missing candidate");
    }

    const objectsBefore = harness.store.read((tx) => tx.countObjects());
    expectAppError(
      () =>
        commitments.update(harness.actor, {
          commitment_id: candidate.commitment_id,
          expected_revision: candidate.revision + 5,
          title: "这次写入必须整体回滚",
        }),
      "revision_conflict",
    );
    expect(harness.store.read((tx) => tx.countObjects())).toBe(objectsBefore);
  });

  it("校验错误只返回字段路径，不回显输入值", () => {
    const harness = newHarness();
    const error = expectAppError(
      () =>
        harness?.services.inbox.capturePrivate(harness.actor, {
          request_id: "req-1",
          content: `合成输入 ${CANARY}`,
          unexpected_field: CANARY,
        }),
      "invalid_request",
    );
    const safe = JSON.stringify(error.toSafeView());
    expect(safe).not.toContain(CANARY);
    expect([...error.invalidFields].join(",")).not.toContain(CANARY);
  });

  it("日志与安全摘要不包含私密正文或 canary", () => {
    const harness = newHarness();
    const { inbox, commitments, today } = harness.services;

    const captured = inbox.capturePrivate(harness.actor, {
      request_id: "req-1",
      content: `${CANARY} 合成任务\nnext: ${CANARY} 下一步`,
    });
    const triaged = inbox.triage(harness.actor, {
      inbox_item_id: captured.inbox_item_id,
      expected_revision: captured.revision,
    });
    const candidate = triaged.candidate;
    if (candidate === undefined) {
      throw new Error("missing candidate");
    }
    commitments.confirm(harness.actor, {
      commitment_id: candidate.commitment_id,
      expected_revision: candidate.revision,
    });

    const summary = today.getSafeTodaySummary(harness.actor);
    expect(JSON.stringify(summary)).not.toContain(CANARY);

    const logText = harness.logLines.join("\n");
    expect(logText).not.toContain(CANARY);
    expect(harness.logLines.length).toBeGreaterThan(0);

    for (const record of parsedLogLines(harness)) {
      for (const key of Object.keys(record)) {
        expect(ALLOWED_LOG_KEYS.has(key)).toBe(true);
      }
    }

    // 私密视图是唯一允许读取标题的出口，正向功能仍然可用。
    const view = today.getToday(harness.actor);
    expect(view.upcoming[0]?.title).toContain(CANARY);
  });

  it("搜索按字面匹配 % 和 _，不当作通配符", () => {
    const harness = newHarness();
    const { inbox, search } = harness.services;
    inbox.capturePrivate(harness.actor, {
      request_id: "req-1",
      content: "进度 100% 完成",
    });
    inbox.capturePrivate(harness.actor, {
      request_id: "req-2",
      content: "进度 100X 完成",
    });
    search.rebuild(harness.actor);

    expect(search.search(harness.actor, { query: "100%" })).toHaveLength(1);
    expect(search.search(harness.actor, { query: "100_" })).toHaveLength(0);
  });
});
