/**
 * R9 L0 合成演示：社交反应计划 → 批准 → 单次 fake 派发 → 回执核对。
 *
 * 只使用临时私有库、合成社交账户与 fake 连接器；不连接任何真实平台。
 * 演示目标状态语义、重复设置不 toggle、unreact 新计划与批准后目标漂移的
 * 失败关闭。输出只含状态、计数与布尔值，不打印对象 id。
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DEFAULT_STORE_LIMITS,
  type LocalWorkbenchActor,
} from "../contracts/common.js";
import { isAppError } from "../contracts/errors.js";
import { ConnectorRegistry } from "../application/connectorRegistry.js";
import { createSocialActionCenter } from "../application/socialServices.js";
import {
  FAKE_SOCIAL_MANIFEST,
  FakeSocialReactConnector,
} from "../adapters/fake/fakeSocialReactConnector.js";
import { FakeNotificationChannel } from "../adapters/fake/fakeNotificationChannel.js";
import { CryptoIdGenerator } from "../infrastructure/cryptoIds.js";
import { openPrivateDomainStore } from "../infrastructure/sqlite/domainStore.js";
import { SystemClock } from "../infrastructure/systemClock.js";
import { JsonLineSafeLogger } from "../ports/logger.js";

const ACTOR: LocalWorkbenchActor = {
  actor_id: "demo-r9-social",
  surface: "local_workbench",
  verified: true,
};
const ACCOUNT_ID = "synthetic_social_demo";
const OBJECT_ID = "synthetic_post_0001";

function line(step: string, detail: string): void {
  process.stdout.write(`${step}: ${detail}\n`);
}

async function main(): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), "pi-personal-agent-r9-social-"));
  const logger = new JsonLineSafeLogger({
    sink: (value) => process.stdout.write(`${value}\n`),
  });
  const clock = new SystemClock();
  const ids = new CryptoIdGenerator();
  const connector = new FakeSocialReactConnector();
  const channel = new FakeNotificationChannel();
  const store = openPrivateDomainStore({ dataRoot: root, clock, logger });

  try {
    const deps = { store, clock, ids, logger, limits: DEFAULT_STORE_LIMITS };
    const center = createSocialActionCenter({
      deps,
      connector,
      registry: new ConnectorRegistry([FAKE_SOCIAL_MANIFEST]),
      channel,
      connectorTimeoutMs: 1_000,
    });
    center.accounts.connectSynthetic(ACTOR, {
      account_id: ACCOUNT_ID,
      subject: "social@example.test",
      connector_id: "fake-social",
    });
    line("account", "active synthetic social");

    const plan = center.reactions.prepare(ACTOR, {
      account_id: ACCOUNT_ID,
      platform: "fake-social",
      object_kind: "post",
      object_id: OBJECT_ID,
      object_version: "post.object.v1",
      visibility: "private",
      reaction: "like",
      desired_state: "present",
      expires_in_ms: 600_000,
    });
    line(
      "prepare",
      `revision=${plan.revision} state=${plan.state} visibility=${plan.visibility} react_calls=${connector.reactCount}`,
    );

    const approved = center.reactions.approve(ACTOR, {
      plan_id: plan.plan_id,
      expected_revision: plan.revision,
    });
    line("approve", `revision=${approved.revision} state=${approved.state}`);

    const first = await center.reactions.dispatch(ACTOR, {
      plan_id: approved.plan_id,
      expected_revision: approved.revision,
    });
    line(
      "dispatch",
      [
        `state=${first.plan.state}`,
        `verification=${first.dispatch.verification}`,
        `changed=${connector.changed[0]}`,
        `observed=${first.dispatch.observed_state}`,
        `react_calls=${connector.reactCount}`,
        `query_calls=${connector.queryCount}`,
      ].join(" "),
    );

    // 重复设置同一目标状态：不 toggle，远端状态保持不变。
    const repeat = center.reactions.prepare(ACTOR, {
      account_id: ACCOUNT_ID,
      platform: "fake-social",
      object_kind: "post",
      object_id: OBJECT_ID,
      object_version: "post.object.v1",
      visibility: "private",
      reaction: "like",
      desired_state: "present",
      expires_in_ms: 600_000,
    });
    const repeatApproved = center.reactions.approve(ACTOR, {
      plan_id: repeat.plan_id,
      expected_revision: repeat.revision,
    });
    const repeated = await center.reactions.dispatch(ACTOR, {
      plan_id: repeatApproved.plan_id,
      expected_revision: repeatApproved.revision,
    });
    line(
      "repeat",
      `changed=${connector.changed[1]} remote_state=${connector.stateOf(ACCOUNT_ID, OBJECT_ID, "like")} observed=${repeated.dispatch.observed_state}`,
    );

    // unreact 是另一条新计划，明确设置 absent。
    const unreact = center.reactions.prepare(ACTOR, {
      account_id: ACCOUNT_ID,
      platform: "fake-social",
      object_kind: "post",
      object_id: OBJECT_ID,
      object_version: "post.object.v1",
      visibility: "private",
      reaction: "like",
      desired_state: "absent",
      expires_in_ms: 600_000,
    });
    const unreactApproved = center.reactions.approve(ACTOR, {
      plan_id: unreact.plan_id,
      expected_revision: unreact.revision,
    });
    await center.reactions.dispatch(ACTOR, {
      plan_id: unreactApproved.plan_id,
      expected_revision: unreactApproved.revision,
    });
    line(
      "unreact",
      `remote_state=${connector.stateOf(ACCOUNT_ID, OBJECT_ID, "like")} react_calls=${connector.reactCount}`,
    );

    // 批准后目标对象版本漂移：摘要不匹配，0 次新调用。
    const drift = center.reactions.prepare(ACTOR, {
      account_id: ACCOUNT_ID,
      platform: "fake-social",
      object_kind: "post",
      object_id: OBJECT_ID,
      object_version: "post.object.v1",
      visibility: "private",
      reaction: "like",
      desired_state: "present",
      expires_in_ms: 600_000,
    });
    const driftApproved = center.reactions.approve(ACTOR, {
      plan_id: drift.plan_id,
      expected_revision: drift.revision,
    });
    store.transaction((tx) => {
      const current = tx.findSocialReactPlan(drift.plan_id);
      if (current === undefined) {
        throw new Error("missing drift plan");
      }
      tx.updateSocialReactPlan(
        {
          ...current,
          target: { ...current.target, object_version: "post.object.v2" },
          updated_at: clock.now(),
        },
        current.revision,
      );
    });
    let driftCode = "none";
    try {
      await center.reactions.dispatch(ACTOR, {
        plan_id: driftApproved.plan_id,
        expected_revision: driftApproved.revision,
      });
    } catch (error) {
      driftCode = isAppError(error) ? error.code : "internal_error";
    }
    line(
      "drift_guard",
      `code=${driftCode} react_calls=${connector.reactCount}`,
    );

    const relayed = await center.notifications.relay(ACTOR, { limit: 20 });
    const lastSafeArgs = channel.delivered[channel.delivered.length - 1]?.safe_args;
    line(
      "notify",
      `delivered=${relayed.delivered} retry_wait=${relayed.retry_wait} safe_keys=${lastSafeArgs === undefined ? "none" : Object.keys(lastSafeArgs).sort().join(",")}`,
    );

    const status = center.reactions.getStatus(ACTOR, {
      plan_id: first.plan.plan_id,
    });
    line(
      "status",
      `state=${status.state} verification=${status.verification} notification=${status.notification} needs_attention=${status.needs_attention}`,
    );
    line("done", "synthetic_only=true external_effects=none");
  } finally {
    try {
      store.close();
    } catch {
      // 关闭失败不改变演示结论。
    }
    rmSync(root, { recursive: true, force: true });
  }
}

await main();
