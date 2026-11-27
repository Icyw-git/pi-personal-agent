/**
 * R10 保留期计划器：只读、只统计终态记录，不删除、不读取正文。
 */

import { afterEach, describe, expect, it } from "vitest";
import { AutomationService } from "../../src/application/automationService.js";
import { ProjectionService } from "../../src/application/projectionService.js";
import { RetentionPlanner } from "../../src/application/retentionPlanner.js";
import type { DeliveryRecord } from "../../src/contracts/action.js";
import {
  makeCommitmentId,
  makeObjectId,
  makeDeliveryId,
  makeSuggestionId,
} from "../../src/contracts/ids.js";
import {
  createHarness,
  TEST_SCHEDULER_PROFILE,
  type Harness,
} from "../support/harness.js";
import { FakeLaneSessionFactory } from "../support/fakeLane.js";
import { makeCommitment, makeSourceRef } from "../support/factories.js";

const CANARY = "CANARY-RETENTION-7c1a";
const START = "2026-11-14T00:00:00.000Z";
const DAY_MS = 24 * 60 * 60 * 1000;
const TEN_DAYS = 10 * DAY_MS;

const harnesses: Harness[] = [];
function setup(): Harness {
  const harness = createHarness({ start: START });
  harnesses.push(harness);
  return harness;
}
afterEach(() => {
  while (harnesses.length > 0) {
    harnesses.pop()?.cleanup();
  }
});

function plan(harness: Harness, options: Record<string, number> = {}) {
  return new RetentionPlanner({
    store: harness.store,
    clock: harness.clock,
    limits: harness.limits,
    ...options,
  }).plan(harness.actor);
}

function seedArchivedInbox(harness: Harness, requestId: string): void {
  const item = harness.services.inbox.capturePrivate(harness.actor, {
    request_id: requestId,
    content: `${CANARY} 合成归档内容`,
  });
  const triaged = harness.services.inbox.triage(harness.actor, {
    inbox_item_id: item.inbox_item_id,
    expected_revision: item.revision,
  });
  harness.services.inbox.dismiss(harness.actor, {
    inbox_item_id: triaged.inbox_item.inbox_item_id,
    expected_revision: triaged.inbox_item.revision,
  });
}

function seedPendingInbox(harness: Harness): void {
  harness.services.inbox.capturePrivate(harness.actor, {
    request_id: "req-retention-pending",
    content: `${CANARY} 未决内容`,
  });
}

function seedDismissedSuggestion(harness: Harness): void {
  const now = harness.clock.now();
  const policy = new AutomationService(harness.deps).register(harness.actor, {
    template_id: "synthetic_watch",
    account_ids: [],
  });
  harness.store.transaction((tx) => {
    tx.insertSuggestion({
      suggestion_id: makeSuggestionId(harness.ids.next("suggestion")),
      revision: 2,
      policy_id: policy.policy_id,
      kind: "inbox_review",
      subject_kind: "inbox_item",
      subject_id: "inbox_000001",
      subject_revision: 1,
      dedupe_key: "retention:suggestion:1",
      status: "dismissed",
      proposed_at: now,
      updated_at: now,
    });
  });
}

function seedCancelledPlan(harness: Harness): void {
  harness.actionCenter.accounts.connectSynthetic(harness.actor, {
    account_id: "synthetic_retention",
    subject: "retention@example.test",
    connector_id: "fake-email",
  });
  const prepared = harness.actionCenter.actions.prepare(harness.actor, {
    account_id: "synthetic_retention",
    to: ["casey@example.test"],
    cc: [],
    bcc: [],
    subject: "合成保留期计划",
    body: "合成正文",
    thread_id: "thread-retention-1",
    in_reply_to: "<retention-1@example.test>",
    visibility: "private",
    attachments: [],
    expires_in_ms: 600_000,
  });
  harness.actionCenter.actions.cancel(harness.actor, {
    plan_id: prepared.view.plan.plan_id,
    expected_revision: prepared.view.plan.revision,
  });
}

function seedDelivered(harness: Harness): void {
  const now = harness.clock.now();
  const delivery: DeliveryRecord = {
    delivery_id: makeDeliveryId(harness.ids.next("delivery")),
    source_kind: "action",
    source_id: "plan_retention_0001",
    source_revision: 1,
    recipient: "local_workbench",
    template_id: "action_result",
    safe_args: {
      action_ref: "action_ref_retention",
      execution_state: "succeeded",
      verification: "verified",
      needs_attention: false,
    },
    state: "delivered",
    attempts: 1,
    expires_at: new Date(Date.parse(now) + 86_400_000).toISOString(),
    created_at: now,
    updated_at: now,
  };
  harness.store.transaction((tx) => tx.insertDelivery(delivery));
}

describe("R10 保留期计划器", () => {
  it("默认到期边界只统计终态记录且不删除任何数据", () => {
    const harness = setup();
    seedArchivedInbox(harness, "req-retention-archive");
    seedPendingInbox(harness);
    seedDismissedSuggestion(harness);
    seedDelivered(harness);
    seedCancelledPlan(harness);

    const projection = new ProjectionService({
      deps: harness.deps,
      sessions: new FakeLaneSessionFactory(),
    });
    const commitment = harness.store.transaction((tx) => {
      const title = tx.insertObject(
        {
          object_id: makeObjectId(harness.ids.next("object")),
          object_kind: "commitment_title",
          sensitivity: "private",
          generation: 1,
          content: CANARY,
        },
        harness.clock.now(),
      );
      const record = makeCommitment({
        commitment_id: makeCommitmentId(harness.ids.next("commitment")),
        title_ref: title.ref,
        source_refs: [makeSourceRef(START)],
        state: "active",
        revision: 2,
        updated_at: START,
      });
      tx.insertCommitment(record);
      return record;
    });
    const view = projection.prepare(harness.actor, {
      source_commitment_id: commitment.commitment_id,
      field_policy: [{ field: "title", max_chars: 200 }],
      target_provider_id: "fake-cloud",
      expires_in_ms: 600_000,
    });
    projection.revoke(harness.actor, {
      projection_id: view.grant.projection_id,
      expected_revision: view.grant.revision,
    });

    const byClassAt = (elapsedMs: number) => {
      harness.clock.set(new Date(Date.parse(START) + elapsedMs).toISOString());
      return plan(harness).classes.map(({ eligible }) => eligible);
    };
    expect(byClassAt(7 * DAY_MS)).toEqual([0, 0, 0, 0, 0]);
    expect(byClassAt(7 * DAY_MS + 1)).toEqual([1, 0, 1, 0, 0]);
    expect(byClassAt(30 * DAY_MS)).toEqual([1, 0, 1, 0, 0]);
    expect(byClassAt(30 * DAY_MS + 1)).toEqual([1, 1, 1, 1, 0]);
    expect(byClassAt(90 * DAY_MS)).toEqual([1, 1, 1, 1, 0]);
    expect(byClassAt(90 * DAY_MS + 1)).toEqual([1, 1, 1, 1, 1]);
    const result = plan(harness);
    expect(result.delete_supported).toBe(false);
    expect(result.note).toBe("plan_only_terminal_records");
    expect(JSON.stringify(result)).not.toContain(CANARY);

    const byClass = new Map(result.classes.map((entry) => [entry.class, entry]));
    expect(byClass.get("inbox_items")?.eligible).toBe(1);
    expect(byClass.get("inbox_items")?.oldest_at).toBe(START);
    expect(byClass.get("suggestions")?.eligible).toBe(1);
    expect(byClass.get("projection_grants")?.eligible).toBe(1);
    expect(byClass.get("deliveries")?.eligible).toBe(1);
    expect(byClass.get("action_plans")?.eligible).toBe(1);

    // 只读计划：项目数没有变化。
    expect(harness.store.read((tx) => tx.countInboxItems())).toBe(2);
    expect(harness.store.read((tx) => tx.countSuggestions())).toBe(1);
    expect(harness.store.read((tx) => tx.countProjectionGrants())).toBe(1);
    expect(harness.store.read((tx) => tx.countActionPlans())).toBe(1);
  });

  it("自定义保留天数会排除较新的终态记录", () => {
    const harness = setup();
    seedArchivedInbox(harness, "req-retention-window");
    harness.clock.advanceMs(TEN_DAYS);
    expect(
      plan(harness, { inboxDays: 30 }).classes.find(
        (entry) => entry.class === "inbox_items",
      )?.eligible,
    ).toBe(0);
    expect(
      plan(harness, { inboxDays: 7 }).classes.find(
        (entry) => entry.class === "inbox_items",
      )?.eligible,
    ).toBe(1);
  });

  it("无终态记录时全部为 0，且没有最老时间", () => {
    const harness = setup();
    seedPendingInbox(harness);
    harness.clock.advanceMs(TEN_DAYS);
    const result = plan(harness);
    for (const entry of result.classes) {
      expect(entry.eligible).toBe(0);
      expect(entry.oldest_at).toBeUndefined();
    }
  });

  it("投递超过列表上限时仍按真实计数报告", () => {
    const harness = setup();
    // 150 条已送达投递，超过 listDeliveries 的 100 条上限。
    for (let index = 0; index < 150; index += 1) {
      seedDelivered(harness);
    }
    // 另加一条仍在重试的投递：不是终态，不能计入。
    harness.store.transaction((tx) => {
      tx.insertDelivery({
        delivery_id: makeDeliveryId(harness.ids.next("delivery")),
        source_kind: "action",
        source_id: "plan_retention_pending",
        source_revision: 1,
        recipient: "local_workbench",
        template_id: "action_result",
        safe_args: {
          action_ref: "action_ref_retention_pending",
          execution_state: "succeeded",
          verification: "verified",
          needs_attention: false,
        },
        state: "retry_wait",
        attempts: 1,
        expires_at: new Date(
          Date.parse(harness.clock.now()) + 86_400_000,
        ).toISOString(),
        created_at: harness.clock.now(),
        updated_at: harness.clock.now(),
      });
    });

    harness.clock.advanceMs(TEN_DAYS);
    const delivery = plan(harness, { deliveryDays: 7 }).classes.find(
      (entry) => entry.class === "deliveries",
    );
    expect(delivery?.eligible).toBe(150);
    expect(delivery?.oldest_at).toBe(START);
    // 对照：列表接口仍按上限截断，正是旧口径少报的原因。
    expect(harness.store.read((tx) => tx.listDeliveries(10_000)).length).toBe(
      100,
    );
    expect(harness.store.read((tx) => tx.countDeliveries())).toBe(151);
  });

  it("非法保留天数与非法 actor 被拒绝", () => {
    const harness = setup();
    seedPendingInbox(harness);
    expect(() =>
      new RetentionPlanner({
        store: harness.store,
        clock: harness.clock,
        limits: harness.limits,
        inboxDays: 0,
      }),
    ).toThrowError(/保留天数无效/u);
    expect(() =>
      new RetentionPlanner({
        store: harness.store,
        clock: harness.clock,
        limits: harness.limits,
      }).plan({ actor_id: "other", surface: "local_workbench", verified: false }),
    ).toThrowError();
    expect(TEST_SCHEDULER_PROFILE.templateId).toBe("synthetic_watch");
  });
});
