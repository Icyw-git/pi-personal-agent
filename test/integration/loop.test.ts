import { afterEach, describe, expect, it } from "vitest";
import { AppError } from "../../src/contracts/errors.js";
import { createHarness, type Harness } from "../support/harness.js";

const CONTENT = [
  "合成课程报告",
  "kind: coursework",
  "due: 2026-11-20 09:00",
  "timezone: Asia/Shanghai",
  "next: 打开报告草稿",
  "project: 合成课程",
].join("\n");

function expectCode(action: () => unknown, code: string): void {
  try {
    action();
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).code).toBe(code);
    return;
  }
  throw new Error("expected action to fail");
}

describe("R1 synthetic loop", () => {
  let cleanupHarness: Harness | undefined;

  afterEach(() => {
    cleanupHarness?.cleanup();
    cleanupHarness = undefined;
  });

  function newHarness(): Harness {
    const harness = createHarness();
    cleanupHarness = harness;
    return harness;
  }

  it("私密录入 → 解析 → 确认 → 今日投影，重启后重建", () => {
    const harness = newHarness();
    const { inbox, commitments, today } = harness.services;

    const captured = inbox.capturePrivate(harness.actor, {
      request_id: "req-1",
      content: CONTENT,
      client_source_id: "local-note-1",
    });
    expect(captured.state).toBe("received");

    const triaged = inbox.triage(harness.actor, {
      inbox_item_id: captured.inbox_item_id,
      expected_revision: captured.revision,
    });
    expect(triaged.inbox_item.state).toBe("needs_review");
    expect(triaged.candidate?.state).toBe("candidate");

    const candidate = triaged.candidate;
    if (candidate === undefined) {
      throw new Error("missing candidate");
    }

    const confirmed = commitments.confirm(harness.actor, {
      commitment_id: candidate.commitment_id,
      expected_revision: candidate.revision,
    });
    expect(confirmed.state).toBe("confirmed");

    const converted = harness.store.read((tx) =>
      tx.findInboxItem(captured.inbox_item_id),
    );
    expect(converted?.state).toBe("converted");
    expect(converted?.linked_commitment_ids).toContain(confirmed.commitment_id);

    const started = commitments.start(harness.actor, {
      commitment_id: confirmed.commitment_id,
      expected_revision: confirmed.revision,
    });
    expect(started.state).toBe("active");

    const view = today.getToday(harness.actor);
    expect(view.upcoming).toHaveLength(1);
    expect(view.upcoming[0]?.title).toBe("合成课程报告");
    expect(view.upcoming[0]?.due_at).toBe("2026-11-20T01:00:00.000Z");
    expect(view.upcoming[0]?.next_action).toBe("打开报告草稿");
    expect(view.needs_confirmation).toHaveLength(0);

    const summary = today.getSafeTodaySummary(harness.actor);
    expect(summary.counts.commitments_upcoming).toBe(1);
    expect(JSON.stringify(summary)).not.toContain("合成课程报告");

    harness.reopen();

    const rebuilt = harness.services.today.getToday(harness.actor);
    expect(rebuilt.upcoming).toHaveLength(1);
    expect(rebuilt.upcoming[0]?.title).toBe("合成课程报告");
    expect(rebuilt.upcoming[0]?.state).toBe("active");
    expect(rebuilt.generated_at).toBe(harness.clock.now());
  });

  it("解析失败保留原文并进入需要核对", () => {
    const harness = newHarness();
    const { inbox, today } = harness.services;

    const captured = inbox.capturePrivate(harness.actor, {
      request_id: "req-invalid",
      content: "due: 2026-11-20 09:00",
    });
    const triaged = inbox.triage(harness.actor, {
      inbox_item_id: captured.inbox_item_id,
      expected_revision: captured.revision,
    });
    expect(triaged.inbox_item.state).toBe("failed");
    expect(triaged.parse_error_code).toBe("invalid_request");
    expect(triaged.candidate).toBeUndefined();

    const content = harness.store.read(
      (tx) => tx.getObject(captured.content_ref).content,
    );
    expect(content).toBe("due: 2026-11-20 09:00");

    const view = today.getToday(harness.actor);
    expect(view.needs_attention).toHaveLength(1);
    expect(view.needs_attention[0]?.entity_id).toBe(captured.inbox_item_id);
  });

  it("私密录入按请求标识幂等，不同输入返回冲突", () => {
    const harness = newHarness();
    const { inbox } = harness.services;

    const first = inbox.capturePrivate(harness.actor, {
      request_id: "req-1",
      content: CONTENT,
    });
    const replay = inbox.capturePrivate(harness.actor, {
      request_id: "req-1",
      content: CONTENT,
    });
    expect(replay.inbox_item_id).toBe(first.inbox_item_id);
    expect(harness.store.read((tx) => tx.countInboxItems())).toBe(1);

    expectCode(
      () =>
        inbox.capturePrivate(harness.actor, {
          request_id: "req-1",
          content: "另一条合成输入",
        }),
      "request_id_conflict",
    );
  });

  it("事务可以等待、恢复并完成", () => {
    const harness = newHarness();
    const { inbox, commitments } = harness.services;

    const captured = inbox.capturePrivate(harness.actor, {
      request_id: "req-1",
      content: CONTENT,
    });
    const triaged = inbox.triage(harness.actor, {
      inbox_item_id: captured.inbox_item_id,
      expected_revision: captured.revision,
    });
    const candidate = triaged.candidate;
    if (candidate === undefined) {
      throw new Error("missing candidate");
    }

    const confirmed = commitments.confirm(harness.actor, {
      commitment_id: candidate.commitment_id,
      expected_revision: candidate.revision,
    });
    const started = commitments.start(harness.actor, {
      commitment_id: confirmed.commitment_id,
      expected_revision: confirmed.revision,
    });
    const waiting = commitments.wait(harness.actor, {
      commitment_id: started.commitment_id,
      expected_revision: started.revision,
      waiting_for_text: "对方回复",
    });
    expect(waiting.state).toBe("waiting");

    const resumed = commitments.resume(harness.actor, {
      commitment_id: waiting.commitment_id,
      expected_revision: waiting.revision,
    });
    expect(resumed.state).toBe("active");

    const completed = commitments.complete(harness.actor, {
      commitment_id: resumed.commitment_id,
      expected_revision: resumed.revision,
    });
    expect(completed.state).toBe("completed");
    expect(completed.completion_evidence?.kind).toBe("user_explicit");

    const view = harness.services.today.getToday(harness.actor);
    expect(view.upcoming).toHaveLength(0);
  });

  it("编辑事务后旧 revision 被拒绝", () => {
    const harness = newHarness();
    const { inbox, commitments } = harness.services;

    const captured = inbox.capturePrivate(harness.actor, {
      request_id: "req-1",
      content: CONTENT,
    });
    const triaged = inbox.triage(harness.actor, {
      inbox_item_id: captured.inbox_item_id,
      expected_revision: captured.revision,
    });
    const candidate = triaged.candidate;
    if (candidate === undefined) {
      throw new Error("missing candidate");
    }

    const updated = commitments.update(harness.actor, {
      commitment_id: candidate.commitment_id,
      expected_revision: candidate.revision,
      title: "用户改写的标题",
      clear_due: true,
    });
    expect(updated.revision).toBe(candidate.revision + 1);

    expectCode(
      () =>
        commitments.update(harness.actor, {
          commitment_id: candidate.commitment_id,
          expected_revision: candidate.revision,
          title: "基于旧版本",
        }),
      "revision_conflict",
    );

    const stored = harness.store.read((tx) =>
      tx.findCommitment(candidate.commitment_id),
    );
    expect(stored?.title_ref.object_id).toBe(updated.title_ref.object_id);
  });

  it("外部来源按账户+来源+版本幂等更新，旧版本不能覆盖", () => {
    const harness = newHarness();
    const { inbox } = harness.services;
    const base = {
      account_id: "account-1",
      source_kind: "email" as const,
      source_id: "mail-1",
      content: "外部邮件：提交作业\ndue: 2026-11-25 18:00\ntimezone: Asia/Shanghai",
      content_revision: 1,
    };

    const first = inbox.captureExternal(harness.actor, {
      request_id: "ext-1",
      ...base,
    });
    expect(first.source_trust).toBe("external_untrusted");

    const replay = inbox.captureExternal(harness.actor, {
      request_id: "ext-2",
      ...base,
    });
    expect(replay.inbox_item_id).toBe(first.inbox_item_id);

    expectCode(
      () =>
        inbox.captureExternal(harness.actor, {
          request_id: "ext-3",
          ...base,
          content: "同一版本却不同内容",
        }),
      "object_version_conflict",
    );

    const second = inbox.captureExternal(harness.actor, {
      request_id: "ext-4",
      ...base,
      content_revision: 2,
      content: "外部邮件：提交作业（更新）\ndue: 2026-11-26 18:00\ntimezone: Asia/Shanghai",
    });
    expect(second.inbox_item_id).toBe(first.inbox_item_id);
    expect(second.content_revision).toBe(2);
    expect(second.revision).toBeGreaterThan(first.revision);

    expectCode(
      () =>
        inbox.captureExternal(harness.actor, {
          request_id: "ext-5",
          ...base,
          content_revision: 1,
        }),
      "revision_conflict",
    );
  });

  it("删除外部收集项后同版本来源重读不复活", () => {
    const harness = newHarness();
    const { inbox, forget } = harness.services;
    const base = {
      account_id: "account-1",
      source_kind: "email" as const,
      source_id: "mail-forget-1",
      content: "外部邮件：待删除\ndue: 2026-11-25 18:00\ntimezone: Asia/Shanghai",
      content_revision: 1,
    };

    const first = inbox.captureExternal(harness.actor, {
      request_id: "ext-forget-1",
      ...base,
    });
    forget.forget(harness.actor, {
      target_kind: "inbox_item",
      target_id: first.inbox_item_id,
      expected_revision: first.revision,
      mode: "delete_local",
    });

    // 同来源同版本重读：不得重新落正文或生成候选。
    expectCode(
      () =>
        inbox.captureExternal(harness.actor, {
          request_id: "ext-forget-2",
          ...base,
        }),
      "revision_conflict",
    );

    // 其他来源不受影响。
    const other = inbox.captureExternal(harness.actor, {
      request_id: "ext-forget-3",
      ...base,
      source_id: "mail-forget-2",
    });
    expect(other.inbox_item_id).toBeDefined();
  });

  it("同一来源新版本合并到同一候选事务", () => {
    const harness = newHarness();
    const { inbox } = harness.services;
    const base = {
      account_id: "account-1",
      source_kind: "message" as const,
      source_id: "thread-1",
      content_revision: 1,
      content: "小组作业：初稿\ndue: 2026-11-28 20:00\ntimezone: Asia/Shanghai",
    };

    const first = inbox.captureExternal(harness.actor, { request_id: "m-1", ...base });
    const triagedFirst = inbox.triage(harness.actor, {
      inbox_item_id: first.inbox_item_id,
      expected_revision: first.revision,
    });
    const candidate = triagedFirst.candidate;
    if (candidate === undefined) {
      throw new Error("missing candidate");
    }

    harness.clock.advanceMs(60_000);
    const second = inbox.captureExternal(harness.actor, {
      request_id: "m-2",
      ...base,
      content_revision: 2,
      content: "小组作业：终稿\ndue: 2026-11-29 20:00\ntimezone: Asia/Shanghai",
    });
    const triagedSecond = inbox.triage(harness.actor, {
      inbox_item_id: second.inbox_item_id,
      expected_revision: second.revision,
    });

    expect(triagedSecond.candidate?.commitment_id).toBe(candidate.commitment_id);
    expect(triagedSecond.candidate?.revision).toBeGreaterThan(candidate.revision);
    expect(harness.store.read((tx) => tx.countCommitments())).toBe(1);
  });
});
