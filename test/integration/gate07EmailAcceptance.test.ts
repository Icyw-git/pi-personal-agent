import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname } from "node:path";
import { expect, it, vi } from "vitest";
import { ConnectorRegistry } from "../../src/application/connectorRegistry.js";
import { createActionCenter } from "../../src/application/services.js";
import {
  SMTP_SJTU_MANIFEST,
  SmtpSendConnector,
  type SmtpTransportLike,
} from "../../src/adapters/smtp/smtpSendConnector.js";
import { createHarness } from "../support/harness.js";

const SENDER = "gate07-sender@example.test";
const RECIPIENT = "gate07-recipient@example.test";
const SUBJECT = "gate07-synthetic-subject";
const BODY = "gate07-synthetic-private-body";
const MESSAGE_ID = "<gate07-synthetic-id@example.test>";

it.each([
  {
    outcome: "SMTP 接受",
    state: "succeeded",
    verification: "unverified",
    code: "verification_unavailable",
  },
  {
    outcome: "SMTP 传输超时",
    state: "unknown",
    verification: "inconclusive",
    code: "connector_unavailable",
  },
  {
    outcome: "SMTP 部分拒收",
    state: "unknown",
    verification: "inconclusive",
    code: "action_result_unknown",
  },
])("GATE-07 $outcome：核对和通知重试都不再次发信", async (scenario) => {
  const temp = realpathSync(tmpdir());
  const fixture = createHarness();
  const root = realpathSync(fixture.root);
  try {
    const verify = vi.fn(async () => {});
    const sendMail = vi.fn<SmtpTransportLike["sendMail"]>();
    if (scenario.state === "succeeded") {
      sendMail.mockResolvedValue({ messageId: MESSAGE_ID });
    } else if (scenario.outcome === "SMTP 部分拒收") {
      sendMail.mockResolvedValue({ messageId: MESSAGE_ID, rejected: ["gate07-rejected@example.test"] });
    } else {
      sendMail.mockRejectedValue(new Error("synthetic ETIMEDOUT"));
    }
    const connector = new SmtpSendConnector({ from: SENDER, transport: { sendMail, verify } });
    const query = vi.spyOn(connector, "query");
    const { accounts, drafts, actions, notifications } = createActionCenter({
      deps: fixture.deps,
      connector,
      registry: new ConnectorRegistry([SMTP_SJTU_MANIFEST]),
      channel: fixture.channel,
    });
    const actor = fixture.actor;
    const account = accounts.connectDeclaredEmail(actor, {
      account_id: "gate07_synthetic",
      subject: SENDER,
      connector_id: connector.connector_id,
      confirmation: "CONFIRM_MY_ACCOUNT",
    });
    const { draft } = drafts.prepare(actor, {
      account_id: account.account_id,
      to: [RECIPIENT],
      cc: scenario.outcome === "SMTP 部分拒收" ? ["gate07-rejected@example.test"] : [],
      bcc: [],
      subject: SUBJECT,
      body: BODY,
      visibility: "private",
      attachments: [],
    });
    const preview = actions.prepareFromDraft(actor, {
      draft_id: draft.draft_id,
      expected_revision: draft.revision,
      expires_in_ms: 600_000,
    });
    expect(preview.view.payload).toMatchObject({ to: [RECIPIENT], subject: SUBJECT, body: BODY });
    expect(await connector.verify()).toEqual({ kind: "ok" });
    expect(verify).toHaveBeenCalledOnce();
    expect(sendMail).not.toHaveBeenCalled();

    const planId = preview.view.plan.plan_id;
    const approval = actions.approve(actor, {
      plan_id: planId,
      expected_revision: preview.view.plan.revision,
      nonce: preview.approval_nonce,
    });
    const dispatchInput = {
      plan_id: planId,
      expected_revision: approval.plan_revision + 1,
      approval_id: approval.approval_id,
      nonce: preview.approval_nonce,
    };
    expect(sendMail).not.toHaveBeenCalled();
    await expect(fixture.actionCenter.actions.dispatch(actor, dispatchInput))
      .rejects.toMatchObject({ code: "connector_unavailable" });
    expect(fixture.connector.sendCount).toBe(0);
    expect(fixture.store.read((tx) => tx.findIntentByOperation(preview.view.plan.operation_id)))
      .toBeUndefined();
    const { plan, receipt } = await actions.dispatch(actor, dispatchInput);
    expect(plan.execution_state).toBe(scenario.state);
    expect(receipt).toMatchObject({
      execution_state: scenario.state,
      verification: scenario.verification,
      execution_code: scenario.code,
    });
    expect(sendMail).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      from: SENDER, to: RECIPIENT, subject: SUBJECT, text: BODY,
    }));
    await expect(fixture.actionCenter.actions.reconcile(actor, { plan_id: planId }))
      .rejects.toMatchObject({ code: "connector_unavailable" });
    expect(fixture.connector.queryCount).toBe(0);
    const maintenance = actions.getMaintenanceView(actor);
    expect(maintenance.resend_supported).toBe(false);
    expect(maintenance.entries).toEqual([expect.objectContaining({
      safe_ref: plan.safe_ref,
      verification: scenario.verification,
      allowed_actions: scenario.state === "unknown"
        ? ["reconcile", "retry_notification"]
        : ["retry_notification"],
    })]);
    if (scenario.state === "unknown") {
      const checked = await actions.reconcile(actor, { plan_id: planId });
      expect(checked.execution_state).toBe("unknown");
      expect(checked.verification).not.toBe("verified");
    }

    const status = actions.getSafeStatus({ plan_id: planId });
    if (status.delivery_id === undefined) throw new Error("missing synthetic result notification");
    const delivery = { delivery_id: status.delivery_id };
    fixture.channel.queue({ kind: "failed", code: "delivery_unavailable" });
    expect((await notifications.retry(actor, delivery)).state).toBe("retry_wait");
    expect((await notifications.retry(actor, delivery)).state).toBe("delivered");
    expect(fixture.channel.attempts).toBe(2);

    await expect(actions.dispatch(actor, dispatchInput))
      .rejects.toMatchObject({ code: "revision_conflict" });
    const currentRevision = actions.getPreview(actor, { plan_id: planId }).plan.revision;
    await expect(actions.dispatch(actor, { ...dispatchInput, expected_revision: currentRevision }))
      .rejects.toMatchObject({ code: "action_already_dispatched" });
    expect(sendMail).toHaveBeenCalledOnce();
    expect(query).not.toHaveBeenCalled();
    expect(actions.getSafeStatus({ plan_id: planId })).toMatchObject({
      execution_state: scenario.state,
      notification: "delivered",
      needs_attention: true,
    });
    const publicOutput = JSON.stringify({ status, notifications: fixture.channel.delivered, logs: fixture.logLines });
    for (const value of [SENDER, RECIPIENT, SUBJECT, BODY, MESSAGE_ID, "gate07-rejected@example.test"]) {
      expect(publicOutput).not.toContain(value);
    }
  } finally {
    if (realpathSync(fixture.root) !== root || dirname(root) !== temp ||
        !basename(root).startsWith("pi-personal-agent-test-")) {
      throw new Error("unexpected GATE-07 test directory");
    }
    fixture.cleanup();
  }
});
