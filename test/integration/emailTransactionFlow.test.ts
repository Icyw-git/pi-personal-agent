/**
 * 日常事务整理：合成邮件来源贯通 Inbox、候选、已确认事务、本地草稿与回执。
 *
 * 只使用临时库、合成账户和 fake connector；不读取真实邮箱，不启动监听，
 * 也不产生网络或远端副作用。
 */

import { afterEach, describe, expect, it } from "vitest";
import type {
  ActionApproval,
  ActionPlan,
  EmailDraft,
} from "../../src/contracts/action.js";
import { makePlanId } from "../../src/contracts/ids.js";
import type { PreparedAction } from "../../src/application/actionService.js";
import {
  createHarness,
  TEST_ACTOR,
  type Harness,
} from "../support/harness.js";

const ACCOUNT_ID = "synthetic_mailbox";
const SOURCE_ID = "synthetic-message-001";
const CONTENT_CANARY = "GATE-EMAIL-TRANSACTION-CANARY-7f41";

const harnesses: Harness[] = [];

afterEach(() => {
  while (harnesses.length > 0) {
    harnesses.pop()?.cleanup();
  }
});

function harness(): Harness {
  const created = createHarness();
  harnesses.push(created);
  return created;
}

function emailContent(revision: number): string {
  return [
    revision === 1 ? "回复课程进度邮件" : "回复课程进度邮件（更新）",
    "kind: obligation",
    "due: 2026-11-30 18:00",
    "timezone: Asia/Shanghai",
    "next: 发送最新进度说明",
    "project: 合成课程",
    `note: ${CONTENT_CANARY}-${revision}`,
  ].join("\n");
}

function capture(
  h: Harness,
  requestId: string,
  contentRevision: number,
) {
  return h.services.inbox.captureExternal(TEST_ACTOR, {
    request_id: requestId,
    account_id: ACCOUNT_ID,
    source_kind: "email",
    source_id: SOURCE_ID,
    content_revision: contentRevision,
    content: emailContent(contentRevision),
  });
}

function approve(
  h: Harness,
  prepared: PreparedAction,
): ActionApproval {
  return h.actionCenter.actions.approve(TEST_ACTOR, {
    plan_id: prepared.view.plan.plan_id,
    expected_revision: prepared.view.plan.revision,
    nonce: prepared.approval_nonce,
  });
}

function dispatchInput(
  prepared: PreparedAction,
  approval: ActionApproval,
): Record<string, unknown> {
  return {
    plan_id: prepared.view.plan.plan_id,
    expected_revision: approval.plan_revision + 1,
    approval_id: approval.approval_id,
    nonce: prepared.approval_nonce,
  };
}

function currentPlan(h: Harness, planId: string): ActionPlan {
  const plan = h.store.read((tx) => tx.findActionPlan(makePlanId(planId)));
  if (plan === undefined) {
    throw new Error("missing action plan");
  }
  return plan;
}

describe("合成邮件事务闭环", () => {
  it("同一来源更新归到原项，确认后绑定草稿并只派发一次", async () => {
    const h = harness();
    h.actionCenter.accounts.connectSynthetic(TEST_ACTOR, {
      account_id: ACCOUNT_ID,
      subject: "mailbox@example.test",
      connector_id: "fake-email",
    });

    const first = capture(h, "mail-request-1", 1);
    const firstTriage = h.services.inbox.triage(TEST_ACTOR, {
      inbox_item_id: first.inbox_item_id,
      expected_revision: first.revision,
    });
    const initialCandidate = firstTriage.candidate;
    if (initialCandidate === undefined) {
      throw new Error("missing initial candidate");
    }

    h.clock.advanceMs(60_000);
    const updated = capture(h, "mail-request-2", 2);
    expect(updated.inbox_item_id).toBe(first.inbox_item_id);
    expect(updated.content_revision).toBe(2);

    const secondTriage = h.services.inbox.triage(TEST_ACTOR, {
      inbox_item_id: updated.inbox_item_id,
      expected_revision: updated.revision,
    });
    const candidate = secondTriage.candidate;
    if (candidate === undefined) {
      throw new Error("missing updated candidate");
    }
    expect(candidate.commitment_id).toBe(initialCandidate.commitment_id);
    expect(candidate.revision).toBeGreaterThan(initialCandidate.revision);
    expect(h.store.read((tx) => tx.countInboxItems())).toBe(1);
    expect(h.store.read((tx) => tx.countCommitments())).toBe(1);

    const confirmed = h.services.commitments.confirm(TEST_ACTOR, {
      commitment_id: candidate.commitment_id,
      expected_revision: candidate.revision,
    });
    const converted = h.store.read((tx) =>
      tx.findInboxItem(first.inbox_item_id),
    );
    expect(confirmed.state).toBe("confirmed");
    expect(converted?.state).toBe("converted");
    expect(converted?.linked_commitment_ids).toEqual([
      confirmed.commitment_id,
    ]);

    const draft: EmailDraft = h.actionCenter.drafts.prepare(TEST_ACTOR, {
      account_id: ACCOUNT_ID,
      commitment_id: confirmed.commitment_id,
      expected_commitment_revision: confirmed.revision,
      to: ["recipient@example.test"],
      subject: "合成课程进度回复",
      body: CONTENT_CANARY,
      visibility: "private",
    }).draft;
    expect(draft.commitment_id).toBe(confirmed.commitment_id);
    expect(draft.commitment_revision).toBe(confirmed.revision);

    const prepared = h.actionCenter.actions.prepareFromDraft(TEST_ACTOR, {
      draft_id: draft.draft_id,
      expected_revision: draft.revision,
      expires_in_ms: 3_600_000,
    });
    expect(prepared.view.plan.commitment_id).toBe(confirmed.commitment_id);
    expect(prepared.view.plan.preconditions).toContainEqual({
      kind: "commitment_unchanged",
      value: `${confirmed.commitment_id}:${confirmed.revision}`,
    });

    const approval = approve(h, prepared);
    const outcome = await h.actionCenter.actions.dispatch(
      TEST_ACTOR,
      dispatchInput(prepared, approval),
    );

    expect(outcome.connector_called).toBe(true);
    expect(outcome.plan.execution_state).toBe("succeeded");
    expect(outcome.receipt.verification).toBe("verified");
    expect(currentPlan(h, outcome.plan.plan_id).commitment_id).toBe(
      confirmed.commitment_id,
    );
    expect(h.connector.sendCount).toBe(1);
    expect(h.connector.queryCount).toBe(1);
    expect(h.connector.sent[0]).toMatchObject({
      to: ["recipient@example.test"],
      subject: "合成课程进度回复",
      body: CONTENT_CANARY,
    });
    expect(h.logLines.join("\n")).not.toContain(CONTENT_CANARY);
  });
});
