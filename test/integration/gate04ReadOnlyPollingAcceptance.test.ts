import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { FakeAuthStrategy } from "../../src/adapters/fake/fakeAuthStrategy.js";
import { FAKE_EMAIL_MANIFEST } from "../../src/adapters/fake/fakeEmailConnector.js";
import {
  FAKE_MESSAGE_INBOUND_MANIFEST,
  FakeMessageInboundSource,
  fakeMessageInboundBinding,
} from "../../src/adapters/fake/fakeMessageInboundSource.js";
import { FAKE_SOCIAL_MANIFEST } from "../../src/adapters/fake/fakeSocialReactConnector.js";
import { AccountAuthService } from "../../src/application/accountAuthService.js";
import { ConnectorAccountService } from "../../src/application/connectorAccountService.js";
import { ConnectorRegistry } from "../../src/application/connectorRegistry.js";
import {
  createObservationReadAuthGate,
} from "../../src/application/observationReadAuthGate.js";
import type { ObservationPollingOptions } from "../../src/application/observationPollingService.js";
import {
  createObservationIngestService,
  createObservationPollingService,
  createScheduledSourceRunner,
} from "../../src/application/services.js";
import { DEFAULT_STORE_LIMITS, type StoreLimits } from "../../src/contracts/common.js";
import { createHarness } from "../support/harness.js";

const BINDING = fakeMessageInboundBinding({
  binding_id: "binding_gate04_messages",
  scope_id: "account_synthetic_gate04",
});
const INTERVAL_MS = 60_000;
const OBSERVED_AT = "2026-11-14T00:00:00.000Z";
const FIRST_BODY = "GATE-04 synthetic private message";
const PENDING_BODY = "GATE-04 synthetic unread message";
const ENABLED = { enabled_binding_ids: [BINDING.binding_id] };
const REVOKED = { enabled_binding_ids: [] };

function fixture(limits: StoreLimits = DEFAULT_STORE_LIMITS) {
  const source = new FakeMessageInboundSource([{
    message_id: "message_gate04_first",
    conversation_id: "conversation_gate04_first",
    conversation_revision: 1,
    received_at: OBSERVED_AT,
    body: FIRST_BODY,
  }]);
  const h = createHarness({
    limits,
    registry: new ConnectorRegistry([
      FAKE_EMAIL_MANIFEST,
      FAKE_SOCIAL_MANIFEST,
      FAKE_MESSAGE_INBOUND_MANIFEST,
    ]),
  });

  function buildRunner(options: Pick<ObservationPollingOptions, "readAuth" | "maxItemsPerPoll"> = {}) {
    const ingest = createObservationIngestService(h.deps, h.registry, [BINDING]);
    const polling = createObservationPollingService(
      h.deps,
      ingest,
      [{ binding_id: BINDING.binding_id, poller: source }],
      { maxItemsPerPoll: 1, ...options },
    );
    return createScheduledSourceRunner({
      deps: h.deps,
      scheduler: h.scheduler,
      ingest,
      polling,
      schedules: [{ binding_id: BINDING.binding_id, poll_interval_ms: INTERVAL_MS }],
    });
  }

  function appendPendingMessage(suffix = "pending") {
    source.push({
      message_id: `message_gate04_${suffix}`,
      conversation_id: `conversation_gate04_${suffix}`,
      conversation_revision: 1,
      received_at: h.clock.now(),
      body: PENDING_BODY,
    });
  }

  return { h, source, buildRunner, appendPendingMessage };
}

it("GATE-04 polls one read-only message source, deduplicates a restart and stops on revocation", async () => {
  const { h, source, buildRunner, appendPendingMessage } = fixture();
  try {
    const runner = buildRunner();
    const first = await runner.runOnce(h.actor, ENABLED);
    expect(first).toMatchObject({
      polls: [{
        binding_id: BINDING.binding_id,
        status: "polled",
        summary: { polled: 1, accepted: 1, duplicates: 0, stop_reason: "completed" },
      }],
      model_calls: 0,
      failed: 0,
    });
    const [received] = h.store.read((tx) => tx.listInboxItems());
    if (received === undefined) throw new Error("Expected one synthetic Inbox item");
    expect(received.account_id).toBe(BINDING.scope_id);
    expect(h.store.read((tx) => tx.getObject(received.content_ref).content)).toBe(FIRST_BODY);
    const notDue = await runner.runOnce(h.actor, ENABLED);
    expect(notDue.polls).toEqual([
      { binding_id: BINDING.binding_id, status: "skipped", reason: "not_due" },
    ]);
    expect(source.requests).toHaveLength(1);

    h.reopen();
    const restarted = buildRunner();
    const replay = await restarted.runOnce(h.actor, ENABLED);
    expect(replay.polls).toMatchObject([{
      status: "polled",
      summary: { polled: 1, accepted: 0, duplicates: 1, stop_reason: "completed" },
    }]);
    expect(h.store.read((tx) => tx.listInboxItems())).toEqual([received]);
    expect(h.store.read((tx) => tx.countObservationReceipts())).toBe(1);

    h.clock.advanceMs(INTERVAL_MS);
    const empty = await restarted.runOnce(h.actor, ENABLED);
    expect(empty.polls).toMatchObject([{
      status: "polled",
      summary: { polled: 0, accepted: 0, duplicates: 0 },
    }]);
    expect(source.requests).toEqual([
      { binding_id: BINDING.binding_id, max_items: 1 },
      { binding_id: BINDING.binding_id, max_items: 1 },
      { binding_id: BINDING.binding_id, max_items: 1, cursor: "1" },
    ]);

    appendPendingMessage();
    h.clock.advanceMs(INTERVAL_MS);
    const revoked = await restarted.runOnce(h.actor, REVOKED);
    expect(revoked).toMatchObject({
      capacity_before: { backpressure: false },
      polls: [{ binding_id: BINDING.binding_id, status: "skipped", reason: "revoked" }],
      failed: 0,
      model_calls: 0,
    });
    expect(source.requests).toHaveLength(3);
    expect(h.store.read((tx) => ({
      inbox: tx.listInboxItems(),
      receipts: tx.countObservationReceipts(),
      failures: tx.countObservationFailures(),
      approvals: tx.countApprovals(),
      messagePlans: tx.countMessageSendPlans(),
      messageDispatches: tx.countMessageSendDispatches(),
      outbox: tx.countOutbox(),
      deliveries: tx.countDeliveries(),
    }))).toEqual({
      inbox: [received],
      receipts: 1,
      failures: 0,
      approvals: 0,
      messagePlans: 0,
      messageDispatches: 0,
      outbox: 0,
      deliveries: 0,
    });
    const outputs = JSON.stringify({ first, notDue, replay, empty, revoked, logs: h.logLines });
    expect(outputs).not.toContain(FIRST_BODY);
    expect(outputs).not.toContain(PENDING_BODY);
  } finally {
    h.cleanup();
  }
});

it("GATE-04 retries a partially committed page without skipping or duplicating messages", async () => {
  const { h, source, buildRunner, appendPendingMessage } = fixture();
  const [secondEvent, thirdEvent, fourthEvent] = [
    "message_gate04_second",
    "message_gate04_third",
    "message_gate04_fourth",
  ] as const;
  const failureCanary = "gate04 synthetic receipt write failure";
  const readReceipt = (eventId: string) => h.store.read((tx) =>
    tx.findObservationReceipt(BINDING.connector_id, BINDING.scope_kind, BINDING.scope_id, eventId));
  const counts = () => h.store.read((tx) => ({
    inbox: tx.countInboxItems(),
    bodies: tx.countObjects(),
    receipts: tx.countObservationReceipts(),
    failures: tx.countObservationFailures(),
    outbox: tx.countOutbox(),
    deliveries: tx.countDeliveries(),
  }));

  try {
    const runner = buildRunner({ maxItemsPerPoll: 2 });
    const tick = () => runner.runOnce(h.actor, ENABLED);
    expect((await tick()).polls).toMatchObject([{ summary: { accepted: 1 } }]);
    appendPendingMessage("second");
    appendPendingMessage("third");
    appendPendingMessage("fourth");

    // 只中断第三条消息的回执写入，此时该条的正文和收集项已经在同一事务内写入。
    const database = new DatabaseSync(join(h.root, "private-domain.sqlite"));
    let failed;
    try {
      database.exec(`
        CREATE TRIGGER reject_synthetic_receipt BEFORE INSERT ON observation_receipts
        WHEN NEW.event_id = '${thirdEvent}'
        BEGIN SELECT RAISE(ABORT, '${failureCanary}'); END;
      `);
      h.clock.advanceMs(INTERVAL_MS);
      failed = await tick();
      database.exec("DROP TRIGGER reject_synthetic_receipt");
    } finally {
      database.close();
    }

    expect(failed).toMatchObject({
      failed: 1,
      model_calls: 0,
      polls: [{ status: "polled", summary: {
        polled: 2, accepted: 1, duplicates: 0, stop_reason: "failed",
        failure: { index: 1, event_id: thirdEvent, code: "internal_error" },
        failure_record: { attempts: 1, state: "retrying" },
      } }],
    });
    const committed = readReceipt(secondEvent);
    expect(committed).toBeDefined();
    expect(readReceipt(thirdEvent)).toBeUndefined();
    expect(readReceipt(fourthEvent)).toBeUndefined();
    expect(counts()).toEqual({ inbox: 2, bodies: 2, receipts: 2, failures: 1, outbox: 0, deliveries: 0 });

    const notDue = await tick();
    expect(notDue.polls).toEqual([{ binding_id: BINDING.binding_id, status: "skipped", reason: "not_due" }]);
    expect(source.requests).toHaveLength(2);
    h.clock.advanceMs(INTERVAL_MS);
    const retried = await tick();
    expect(retried).toMatchObject({
      failed: 0,
      model_calls: 0,
      polls: [{ status: "polled", summary: {
        polled: 2, accepted: 1, duplicates: 1, stop_reason: "completed",
      } }],
    });
    expect(readReceipt(secondEvent)).toEqual(committed);
    expect(readReceipt(thirdEvent)).toBeDefined();
    expect(readReceipt(fourthEvent)).toBeUndefined();
    expect(counts()).toEqual({ inbox: 3, bodies: 3, receipts: 3, failures: 0, outbox: 0, deliveries: 0 });

    h.clock.advanceMs(INTERVAL_MS);
    const nextPage = await tick();
    expect(nextPage).toMatchObject({
      failed: 0,
      model_calls: 0,
      polls: [{ status: "polled", summary: { polled: 1, accepted: 1, duplicates: 0 } }],
    });
    expect(source.requests.map(({ cursor }) => cursor)).toEqual([undefined, "1", "1", "3"]);
    expect(readReceipt(fourthEvent)).toBeDefined();
    expect(counts()).toEqual({ inbox: 4, bodies: 4, receipts: 4, failures: 0, outbox: 0, deliveries: 0 });
    expect(h.connector.sendCount + h.connector.queryCount).toBe(0);
    const outputs = JSON.stringify({ failed, notDue, retried, nextPage, logs: h.logLines });
    for (const canary of [FIRST_BODY, PENDING_BODY, failureCanary]) {
      expect(outputs).not.toContain(canary);
    }
  } finally {
    h.cleanup();
  }
});

it.each(["maxInboxItems", "maxObservationReceipts"] as const)(
  "GATE-04 pauses source reads once %s is full",
  async (limit) => {
    const limits = { ...DEFAULT_STORE_LIMITS, [limit]: 1 };
    const { h, source, buildRunner, appendPendingMessage } = fixture(limits);
    try {
      const runner = buildRunner();
      const first = await runner.runOnce(h.actor, ENABLED);
      expect(first.capacity_before.backpressure).toBe(false);
      expect(first.capacity_after).toEqual({
        inbox_items: 1,
        inbox_limit: limits.maxInboxItems,
        observation_receipts: 1,
        receipt_limit: limits.maxObservationReceipts,
        backpressure: true,
      });

      appendPendingMessage();
      h.clock.advanceMs(INTERVAL_MS);
      const blocked = await runner.runOnce(h.actor, ENABLED);
      expect(blocked).toMatchObject({
        capacity_before: first.capacity_after,
        capacity_after: first.capacity_after,
        polls: [{ binding_id: BINDING.binding_id, status: "skipped", reason: "backpressure" }],
        failed: 0,
        model_calls: 0,
      });
      expect(source.requests).toHaveLength(1);
      expect(h.store.read((tx) => tx.countObservationFailures())).toBe(0);
      expect(JSON.stringify({ first, blocked, logs: h.logLines })).not.toContain(FIRST_BODY);
    } finally {
      h.cleanup();
    }
  },
);

it("NEXT-08 allows a due read only with a current, verified read session", async () => {
  const { h, source, buildRunner, appendPendingMessage } = fixture();
  const subject = "gate04-auth-subject@example.test";
  const otherSubject = "gate04-other-subject@example.test";
  const tokenPrefix = "gate04-auth-synthetic-secret";
  try {
    const account = new ConnectorAccountService(h.deps, h.registry).connect(h.actor, {
      account_id: BINDING.scope_id, connector_id: BINDING.connector_id, subject,
    });
    const strategy = new FakeAuthStrategy({
      strategy_id: "gate04-read-auth",
      transport: "network", // Models an eligible session with an in-memory strategy.
      subject,
      token_prefix: tokenPrefix,
      session_ttl_ms: 90_000,
      capabilities: ["begin", "complete", "verify_subject", "refresh", "revoke"],
    });
    const auth = new AccountAuthService({
      deps: h.deps,
      strategies: [strategy],
      strategyScopes: [{
        strategy_id: strategy.descriptor.strategy_id,
        services: ["message"],
        connector_ids: [BINDING.connector_id],
        purposes: ["read", "write"],
      }],
    });
    const runner = buildRunner({
      readAuth: createObservationReadAuthGate({ deps: h.deps, registry: h.registry, auth }),
    });

    function beginSession(purpose: "read" | "write") {
      const challenge = auth.begin(h.actor, {
        account_id: account.account_id, strategy_id: strategy.descriptor.strategy_id, purpose,
      });
      const ref = { session_id: challenge.session_id };
      const pending = auth.complete(h.actor, { ...ref, challenge_id: challenge.challenge_id });
      expect(pending.state).toBe("pending_verification");
      return ref;
    }

    async function expectBlocked(accepted: number) {
      const tick = await runner.runOnce(h.actor, ENABLED);
      expect(tick).toMatchObject({
        capacity_before: { backpressure: false },
        polls: [{ binding_id: BINDING.binding_id, status: "error", code: "reauth_required" }],
      });
      expect(source.requests).toHaveLength(accepted);
      expect(h.store.read((tx) => tx.countObservationReceipts())).toBe(accepted);
      expect(h.store.read((tx) => tx.countObservationFailures())).toBe(0);
      h.clock.advanceMs(INTERVAL_MS);
    }

    expect(auth.verifySubject(h.actor, beginSession("write"))).toMatchObject({
      write_authorized: true, read_authorized: false,
    });
    await expectBlocked(0);

    strategy.rotateSubject(otherSubject);
    expect(auth.verifySubject(h.actor, beginSession("read"))).toMatchObject({
      state: "reauth_required", subject_state: "changed", read_authorized: false,
    });
    await expectBlocked(0);

    strategy.rotateSubject(subject);
    const readSession = beginSession("read");
    await expectBlocked(0);
    expect(auth.verifySubject(h.actor, readSession)).toMatchObject({
      state: "ready", subject_state: "verified", read_authorized: true,
    });
    const first = await runner.runOnce(h.actor, ENABLED);
    expect(first.polls).toMatchObject([{ status: "polled", summary: { accepted: 1 } }]);
    expect(source.requests).toHaveLength(1);

    appendPendingMessage();
    h.clock.advanceMs(INTERVAL_MS);
    await expectBlocked(1);
    expect(auth.getStatus(h.actor, readSession)).toMatchObject({
      state: "refresh_required", read_authorized: false,
    });
    expect(strategy.counters.refresh).toBe(0);

    const verified = strategy.counters.verify_subject;
    expect(auth.refresh(h.actor, readSession)).toMatchObject({
      state: "ready", subject_state: "verified", read_authorized: true,
    });
    expect(strategy.counters.refresh).toBe(1);
    expect(strategy.counters.verify_subject).toBe(verified + 1);
    const resumed = await runner.runOnce(h.actor, ENABLED);
    expect(resumed.polls).toMatchObject([{ status: "polled", summary: { accepted: 1 } }]);
    expect(source.requests).toEqual([
      { binding_id: BINDING.binding_id, max_items: 1 },
      { binding_id: BINDING.binding_id, max_items: 1, cursor: "1" },
    ]);

    expect(auth.revoke(h.actor, readSession)).toMatchObject({
      state: "revoked", read_authorized: false,
    });
    expect(() => auth.refresh(h.actor, readSession))
      .toThrow(expect.objectContaining({ code: "precondition_failed" }));
    appendPendingMessage("after_revocation");
    h.clock.advanceMs(INTERVAL_MS);
    await expectBlocked(2);
    const outputs = JSON.stringify({ first, resumed, logs: h.logLines });
    for (const value of [FIRST_BODY, PENDING_BODY, subject, otherSubject, tokenPrefix]) {
      expect(outputs).not.toContain(value);
    }
  } finally {
    h.cleanup();
  }
});
