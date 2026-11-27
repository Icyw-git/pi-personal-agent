/**
 * AUDIT-09 L0：策略回顾按账户范围与当前授权过滤。
 *
 * 绑定账户 A 的回顾策略只读取 A 的记录；A 暂停、撤销后其内容不再进入
 * 摘要，恢复后才重新计入。未限定账户的旧策略保持原有全量只读行为。
 * 全程使用合成账户、合成文本与临时数据根；不调用模型、连接器或网络，
 * 摘要载荷只含计数。
 */

import { afterEach, describe, expect, it } from "vitest";
import { LOCAL_REVIEW_DIGEST_TEMPLATE_ID } from "../../src/contracts/review.js";
import { LOCAL_REVIEW_TEMPLATE_ID } from "../../src/domain/review.js";
import {
  createHarness,
  TEST_ACTOR,
  TEST_UNLOCK_CODE,
  type Harness,
} from "../support/harness.js";

const ACCOUNT_A = "synthetic_scope_a";
const ACCOUNT_B = "synthetic_scope_b";

const INBOX_A = "CANARY-AUDIT09-INBOX-A-1c4e";
const INBOX_B = "CANARY-AUDIT09-INBOX-B-7d20";
const COMMITMENT_A = "CANARY-AUDIT09-COMMITMENT-A-91af";
const COMMITMENT_B = "CANARY-AUDIT09-COMMITMENT-B-2b76";
const FACT_A = "CANARY-AUDIT09-FACT-A-5e13";
const FACT_B = "CANARY-AUDIT09-FACT-B-8f40";

const ALL_SOURCES = [
  "commitments",
  "inbox",
  "actions",
  "accounts",
  "facts",
] as const;

const harnesses: Harness[] = [];

function harness(start = "2026-11-14T10:00:00.000Z"): Harness {
  const created = createHarness({ start });
  harnesses.push(created);
  return created;
}

afterEach(() => {
  while (harnesses.length > 0) {
    harnesses.pop()?.cleanup();
  }
});

let requestCounter = 0;

function connectAccount(h: Harness, accountId: string): void {
  h.actionCenter.accounts.connectSynthetic(TEST_ACTOR, {
    account_id: accountId,
    subject: `${accountId}@example.test`,
    connector_id: "fake-email",
  });
}

function seedInbox(h: Harness, accountId: string, firstLine: string) {
  requestCounter += 1;
  return h.services.inbox.captureExternal(h.actor, {
    request_id: `audit09-${requestCounter}`,
    content: `${firstLine}\nnext: 合成下一动作`,
    account_id: accountId,
    source_kind: "email",
    source_id: `synthetic-message-${requestCounter}`,
    content_revision: 1,
  });
}

function seedCommitment(h: Harness, accountId: string, title: string) {
  const item = seedInbox(h, accountId, title);
  const triaged = h.services.inbox.triage(h.actor, {
    inbox_item_id: item.inbox_item_id,
    expected_revision: item.revision,
  });
  const candidate = triaged.candidate;
  if (candidate === undefined) {
    throw new Error("commitment candidate missing");
  }
  return h.services.commitments.confirm(h.actor, {
    commitment_id: candidate.commitment_id,
    expected_revision: candidate.revision,
  });
}

function seedFact(h: Harness, accountId: string, value: string) {
  return h.services.facts.propose(h.actor, {
    kind: "preference",
    value,
    source_trust: "inferred",
    source_revision: 1,
    generation: 1,
    source: { source_id: "synthetic-model", source_kind: "model_inferred" },
    account_id: accountId,
    scope: { scope_id: accountId, scope_kind: "account" },
  });
}

function seedAction(h: Harness, accountId: string): void {
  h.actionCenter.actions.prepare(TEST_ACTOR, {
    account_id: accountId,
    to: ["casey-scope@example.test"],
    subject: `合成回顾主题 ${accountId}`,
    body: "合成回顾正文",
    visibility: "private",
    attachments: [],
    expires_in_ms: 3_600_000,
  });
}

function unlock(h: Harness): void {
  h.workbench.workbench.openSession(h.actor, { code: TEST_UNLOCK_CODE });
}

function registerReview(h: Harness, accountIds: readonly string[]) {
  unlock(h);
  return h.workbench.workbench.registerAutomation(h.actor, {
    template_id: LOCAL_REVIEW_TEMPLATE_ID,
    account_ids: [...accountIds],
    schedule: {
      cadence_ms: 86_400_000,
      lookahead_ms: 0,
      waiting_follow_up_ms: 0,
      misfire_grace_ms: 0,
      daily_suggestion_budget: 5,
      local_review: {
        period: "daily",
        sources: [...ALL_SOURCES],
        purpose: "context_use",
        limit_per_source: 10,
      },
    },
  });
}

function latestDigestArgs(h: Harness) {
  const delivery = h.store.read((tx) =>
    tx.findLatestDeliveryByTemplate(LOCAL_REVIEW_DIGEST_TEMPLATE_ID),
  );
  return delivery?.safe_args as Record<string, unknown> | undefined;
}

describe("AUDIT-09 策略回顾账户范围", () => {
  it("绑定 A 的策略只计 A 的条目，B 的记录存在但不进入摘要", () => {
    const h = harness();
    connectAccount(h, ACCOUNT_A);
    connectAccount(h, ACCOUNT_B);
    seedCommitment(h, ACCOUNT_A, COMMITMENT_A);
    seedCommitment(h, ACCOUNT_B, COMMITMENT_B);
    seedInbox(h, ACCOUNT_A, INBOX_A);
    seedInbox(h, ACCOUNT_B, INBOX_B);
    seedFact(h, ACCOUNT_A, FACT_A);
    seedFact(h, ACCOUNT_B, FACT_B);
    seedAction(h, ACCOUNT_A);
    seedAction(h, ACCOUNT_B);

    h.clock.set("2026-11-14T11:00:00.000Z");
    registerReview(h, [ACCOUNT_A]);

    // 未限定的显式本机回顾仍能看到两个账户，证明 B 的记录确实存在。
    const view = h.services.review.getReview(h.actor, {
      period: "daily",
      window: {
        start_at: "2026-11-13T11:00:00.000Z",
        end_at: "2026-11-14T11:00:00.000Z",
      },
      sources: [...ALL_SOURCES],
      purpose: "context_use",
      limit_per_source: 10,
    });
    expect(view.sources.find((item) => item.source === "inbox")?.total).toBe(4);
    expect(JSON.stringify(view.sources)).toContain(INBOX_B);

    const result = h.services.review.runScheduled(h.actor);
    expect(result).toMatchObject({
      outcome: "queued",
      policy_id: expect.any(String),
      counts: { commitments: 1, inbox: 2, actions: 1, accounts: 1, facts: 1 },
      model: "none",
      external_effects: "none",
      model_calls: 0,
      connector_calls: 0,
    });
    expect(h.store.read((tx) => tx.countDeliveries())).toBe(1);

    const args = latestDigestArgs(h);
    expect(args).toMatchObject({
      commitment_count: 1,
      inbox_count: 2,
      action_count: 1,
      account_count: 1,
      fact_count: 1,
    });
    const serialized = JSON.stringify(args);
    expect(serialized).not.toContain(INBOX_B);
    expect(serialized).not.toContain(COMMITMENT_B);
    expect(serialized).not.toContain(FACT_B);
    expect(h.logLines.join("\n")).not.toContain(INBOX_B);
    expect(h.logLines.join("\n")).not.toContain(FACT_B);
  });

  it("A 暂停或撤销后不再读取其内容，恢复后才重新计入", () => {
    const h = harness();
    connectAccount(h, ACCOUNT_A);
    seedCommitment(h, ACCOUNT_A, COMMITMENT_A);
    seedInbox(h, ACCOUNT_A, INBOX_A);
    seedFact(h, ACCOUNT_A, FACT_A);
    seedAction(h, ACCOUNT_A);

    h.clock.set("2026-11-14T11:00:00.000Z");
    registerReview(h, [ACCOUNT_A]);
    expect(h.services.review.runScheduled(h.actor).counts).toEqual({
      commitments: 1,
      inbox: 2,
      actions: 1,
      accounts: 1,
      facts: 1,
    });

    // 第二天：账户暂停后再产生的新内容不进入摘要；账户状态元数据仍可见。
    h.clock.set("2026-11-15T10:00:00.000Z");
    const paused = h.actionCenter.accounts.pause(TEST_ACTOR, {
      account_id: ACCOUNT_A,
      expected_revision: 1,
    });
    expect(paused.state).toBe("paused");
    seedInbox(h, ACCOUNT_A, INBOX_A);
    seedFact(h, ACCOUNT_A, FACT_A);
    h.clock.set("2026-11-15T11:00:00.000Z");
    const whilePaused = h.services.review.runScheduled(h.actor);
    expect(whilePaused).toMatchObject({
      outcome: "queued",
      counts: { commitments: 0, inbox: 0, actions: 0, accounts: 1, facts: 0 },
    });

    // 第三天：恢复后新内容重新计入。
    h.clock.set("2026-11-16T10:00:00.000Z");
    const resumed = h.actionCenter.accounts.resume(TEST_ACTOR, {
      account_id: ACCOUNT_A,
      expected_revision: paused.revision,
    });
    expect(resumed.state).toBe("active");
    seedInbox(h, ACCOUNT_A, INBOX_A);
    seedFact(h, ACCOUNT_A, FACT_A);
    h.clock.set("2026-11-16T11:00:00.000Z");
    expect(h.services.review.runScheduled(h.actor).counts).toEqual({
      commitments: 0,
      inbox: 1,
      actions: 0,
      accounts: 1,
      facts: 1,
    });

    // 第四天：撤销后即使仍有新内容也不读取。
    h.clock.set("2026-11-17T10:00:00.000Z");
    const revoked = h.actionCenter.accounts.revoke(TEST_ACTOR, {
      account_id: ACCOUNT_A,
      expected_revision: resumed.revision,
    });
    expect(revoked.state).toBe("revoked");
    seedInbox(h, ACCOUNT_A, INBOX_A);
    seedFact(h, ACCOUNT_A, FACT_A);
    h.clock.set("2026-11-17T11:00:00.000Z");
    expect(h.services.review.runScheduled(h.actor).counts).toEqual({
      commitments: 0,
      inbox: 0,
      actions: 0,
      accounts: 1,
      facts: 0,
    });
  });

  it("未限定账户的旧策略保持全量只读", () => {
    const h = harness();
    connectAccount(h, ACCOUNT_A);
    connectAccount(h, ACCOUNT_B);
    seedInbox(h, ACCOUNT_A, INBOX_A);
    seedInbox(h, ACCOUNT_B, INBOX_B);

    h.clock.set("2026-11-14T11:00:00.000Z");
    registerReview(h, []);
    const result = h.services.review.runScheduled(h.actor);
    expect(result).toMatchObject({
      outcome: "queued",
      counts: { commitments: 0, inbox: 2, actions: 0, accounts: 2, facts: 0 },
    });
    expect(latestDigestArgs(h)).toMatchObject({
      inbox_count: 2,
      account_count: 2,
    });
  });
});
