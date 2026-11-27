import { describe, expect, it } from "vitest";
import type { InboxItem } from "../../src/contracts/entities.js";
import type { CommitmentId } from "../../src/contracts/ids.js";
import {
  buildPrivateTodayView,
  buildSafeTodaySummary,
  countToday,
} from "../../src/domain/today.js";
import { makeCommitment, makeFact } from "../support/factories.js";

const NOW = "2026-11-14T00:00:00.000Z";

describe("buildPrivateTodayView", () => {
  it("候选事务只进入待确认，不混入正式日程", () => {
    const candidate = makeCommitment({ state: "candidate" });
    const view = buildPrivateTodayView({
      now: NOW,
      commitments: [{ commitment: candidate, title: "候选标题" }],
      inbox: [],
      facts: [],
    });

    expect(view.upcoming).toHaveLength(0);
    expect(view.needs_confirmation).toHaveLength(1);
    expect(view.needs_confirmation[0]?.entity_kind).toBe("commitment");
    expect(view.counts.commitment_candidates).toBe(1);
  });

  it("已确认事务按截止时间排序并标记逾期", () => {
    const later = makeCommitment({
      commitment_id: "commitment_000002" as CommitmentId,
      state: "confirmed",
      due_at: "2026-12-01T00:00:00.000Z",
      due_timezone: "UTC",
      due_confirmation: "confirmed",
    });
    const earlier = makeCommitment({
      commitment_id: "commitment_000001" as CommitmentId,
      state: "active",
      due_at: "2026-11-01T00:00:00.000Z",
      due_timezone: "UTC",
      due_confirmation: "confirmed",
    });

    const view = buildPrivateTodayView({
      now: NOW,
      commitments: [
        { commitment: later, title: "较晚" },
        { commitment: earlier, title: "已逾期" },
      ],
      inbox: [],
      facts: [],
    });

    expect(view.upcoming.map((item) => item.title)).toEqual(["已逾期", "较晚"]);
    expect(view.upcoming[0]?.overdue).toBe(true);
    expect(view.upcoming[1]?.overdue).toBe(false);
    expect(view.counts.commitments_upcoming).toBe(2);
  });

  it("等待与下一动作进入私密视图，但安全摘要不含正文", () => {
    const waiting = makeCommitment({ state: "waiting" });
    const view = buildPrivateTodayView({
      now: NOW,
      commitments: [
        {
          commitment: waiting,
          title: "等待对方",
          waitingFor: "对方回复",
          nextAction: "周五跟进",
        },
      ],
      inbox: [],
      facts: [makeFact()],
    });

    expect(view.upcoming[0]?.waiting_for).toBe("对方回复");
    expect(view.upcoming[0]?.next_action).toBe("周五跟进");
    expect(view.counts.fact_candidates).toBe(1);

    const summary = buildSafeTodaySummary(view);
    expect(JSON.stringify(summary)).not.toContain("等待对方");
    expect(JSON.stringify(summary)).not.toContain("对方回复");
    expect(summary.needs_attention).toBe(false);
  });

  it("解析失败的收集项进入需要核对", () => {
    const failed: InboxItem = {
      inbox_item_id: "inbox_000001" as InboxItem["inbox_item_id"],
      revision: 2,
      generation: 1,
      source: {
        source_id: "mail-1",
        source_kind: "email",
        observed_at: NOW,
        source_trust: "external_untrusted",
      },
      content_ref: {
        object_id: "object_000001",
        owner: "private-broker",
        object_kind: "inbox_content",
        generation: 1,
        object_revision: 1,
        sensitivity: "private",
      },
      content_revision: 1,
      sensitivity: "private",
      source_trust: "external_untrusted",
      purposes: ["capture", "triage"],
      state: "failed",
      linked_commitment_ids: [],
      parse_error_code: "invalid_request",
      received_at: NOW,
      updated_at: NOW,
    };

    const view = buildPrivateTodayView({
      now: NOW,
      commitments: [],
      inbox: [{ item: failed, label: "外部邮件" }],
      facts: [],
    });

    expect(view.needs_attention).toHaveLength(1);
    expect(view.needs_attention[0]?.code).toBe("invalid_request");
    expect(view.counts.needs_attention).toBe(1);
  });
});

describe("countToday", () => {
  it("只统计状态，不读取标题或正文", () => {
    const counts = countToday(
      [makeCommitment({ state: "candidate" }), makeCommitment({ state: "active" })],
      [],
      [makeFact({ state: "candidate" })],
    );
    expect(counts).toEqual({
      inbox_needs_review: 0,
      commitment_candidates: 1,
      fact_candidates: 1,
      commitments_upcoming: 1,
      needs_attention: 0,
    });
  });
});
