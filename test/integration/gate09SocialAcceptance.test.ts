import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname } from "node:path";
import { expect, it, vi } from "vitest";
import { FAKE_SOCIAL_OBJECT_VERSION } from "../../src/adapters/fake/fakeSocialReactConnector.js";
import type { SocialReactionState } from "../../src/contracts/social.js";
import { createHarness } from "../support/harness.js";

const ACCOUNT = "synthetic_gate09";
const SUBJECT = "gate09-synthetic-subject@example.test";
const POST = "gate09-synthetic-private-post";

it("GATE-09 点赞响应丢失后只读核对，取消点赞另行批准", async () => {
  const temp = realpathSync(tmpdir());
  const fixture = createHarness();
  const root = realpathSync(fixture.root);
  try {
    const actor = fixture.actor;
    const connector = fixture.socialConnector;
    fixture.social.accounts.connectSynthetic(actor, {
      account_id: ACCOUNT,
      subject: SUBJECT,
      connector_id: connector.connector_id,
    });
    const prepare = (desiredState: SocialReactionState) => fixture.social.reactions.prepare(actor, {
      account_id: ACCOUNT,
      platform: "fake-social",
      object_kind: "post",
      object_id: POST,
      object_version: FAKE_SOCIAL_OBJECT_VERSION,
      visibility: "public",
      reaction: "like",
      desired_state: desiredState,
      expires_in_ms: 600_000,
    });
    const approve = (plan: ReturnType<typeof prepare>) => fixture.social.reactions.approve(actor, {
      plan_id: plan.plan_id,
      expected_revision: plan.revision,
    });
    const dispatch = (plan: ReturnType<typeof prepare>) => fixture.social.reactions.dispatch(actor, {
      plan_id: plan.plan_id,
      expected_revision: plan.revision,
    });
    const state = () => connector.stateOf(ACCOUNT, POST, "like");

    const planned = prepare("present");
    expect(planned).toMatchObject({
      target: { object_id: POST, object_version: FAKE_SOCIAL_OBJECT_VERSION },
      visibility: "public",
      payload: { reaction: "like", desired_state: "present" },
    });
    const approved = approve(planned);
    expect(state()).toBe("absent");
    expect(connector.reactCount).toBe(0);
    const applyReaction = connector.react.bind(connector);
    vi.spyOn(connector, "react").mockImplementationOnce(async (request) => {
      await applyReaction(request);
      throw new Error("synthetic response lost after applying the reaction");
    });
    const interrupted = await dispatch(approved);
    expect(interrupted.dispatch).toMatchObject({ state: "unknown", verification: "inconclusive" });
    expect(state()).toBe("present");
    expect(connector.reactCount).toBe(1);

    fixture.reopen();
    const { reactions, notifications } = fixture.social;
    const ref = { plan_id: approved.plan_id };
    expect(reactions.getStatus(actor, ref)).toMatchObject({ state: "unknown" });
    const readsBefore = connector.queryCount;
    const verified = await reactions.reconcile(actor, ref);
    expect(verified).toMatchObject({
      dispatch_id: interrupted.dispatch.dispatch_id,
      state: "succeeded",
      verification: "verified",
      observed_state: "present",
    });
    expect(connector.queryCount).toBe(readsBefore + 1);
    await expect(dispatch(reactions.getPlan(actor, ref)))
      .rejects.toMatchObject({ code: "action_already_dispatched" });

    const status = reactions.getStatus(actor, ref);
    if (status.delivery_id === undefined) throw new Error("missing synthetic notification");
    const delivery = { delivery_id: status.delivery_id };
    fixture.channel.queue({ kind: "failed", code: "delivery_unavailable" });
    expect((await notifications.retry(actor, delivery)).state).toBe("retry_wait");
    expect((await notifications.retry(actor, delivery)).state).toBe("delivered");
    expect(connector.reactCount).toBe(1);
    expect(state()).toBe("present");

    const removal = prepare("absent");
    expect(removal.plan_id).not.toBe(approved.plan_id);
    await expect(dispatch(removal)).rejects.toMatchObject({ code: "precondition_failed" });
    expect(connector.reactCount).toBe(1);
    const removed = await dispatch(approve(removal));
    expect(removed.dispatch).toMatchObject({ verification: "verified", observed_state: "absent" });
    expect(state()).toBe("absent");
    expect(connector.sent.map(({ payload }) => payload.desired_state)).toEqual(["present", "absent"]);
    const safeOutput = JSON.stringify({ status, notices: fixture.channel.delivered, logs: fixture.logLines });
    expect(safeOutput).not.toContain(POST);
    expect(safeOutput).not.toContain(SUBJECT);
  } finally {
    if (realpathSync(fixture.root) !== root || dirname(root) !== temp ||
        !basename(root).startsWith("pi-personal-agent-test-")) {
      throw new Error("unexpected GATE-09 test directory");
    }
    fixture.cleanup();
  }
});
