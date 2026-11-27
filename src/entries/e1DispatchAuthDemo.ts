/**
 * NEXT-08 切片 2/3 L0 演示：写派发认证门。
 *
 * 只用临时私有库、fake 邮件/消息连接器、fake 通知通道与合成认证策略。
 * 演示顺序：无写会话时阻断 → 读会话不派生写授权 → 网络写会话就绪后单次
 * 派发 → 合成传输仍阻断 → message.send 复用同一认证门。输出只含状态、
 * 阻断原因与计数，不打印令牌、主体、收件人或正文。
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DEFAULT_STORE_LIMITS,
  type LocalWorkbenchActor,
} from "../contracts/common.js";
import { isAppError } from "../contracts/errors.js";
import { AccountAuthService } from "../application/accountAuthService.js";
import { AccountService } from "../application/accountService.js";
import { ActionService } from "../application/actionService.js";
import { ConnectorRegistry } from "../application/connectorRegistry.js";
import { createDispatchAuthGate } from "../application/dispatchAuthGate.js";
import { createLedgerDispatchReadiness } from "../application/dispatchReadiness.js";
import { KeyedLock } from "../application/keyedLock.js";
import { createMessageActionCenter } from "../application/messageServices.js";
import { NotificationService } from "../application/notificationService.js";
import {
  FAKE_EMAIL_MANIFEST,
  FakeEmailConnector,
} from "../adapters/fake/fakeEmailConnector.js";
import {
  FAKE_MESSAGE_MANIFEST,
  FakeMessageConnector,
} from "../adapters/fake/fakeMessageConnector.js";
import { FakeAuthStrategy } from "../adapters/fake/fakeAuthStrategy.js";
import { FakeNotificationChannel } from "../adapters/fake/fakeNotificationChannel.js";
import { CryptoIdGenerator } from "../infrastructure/cryptoIds.js";
import { openPrivateDomainStore } from "../infrastructure/sqlite/domainStore.js";
import { SystemClock } from "../infrastructure/systemClock.js";
import { JsonLineSafeLogger } from "../ports/logger.js";

const ACTOR: LocalWorkbenchActor = {
  actor_id: "demo-next08-workbench",
  surface: "local_workbench",
  verified: true,
};

const NETWORK_ACCOUNT = "synthetic_dispatch_network";
const SYNTHETIC_ACCOUNT = "synthetic_dispatch_local";
const MESSAGE_ACCOUNT = "synthetic_dispatch_message";
const NETWORK_STRATEGY = "synthetic-password-network";
const SYNTHETIC_STRATEGY = "synthetic-password-local";
/** 与 fake 策略默认主体一致；仅用于合成账户指纹。 */
const SUBJECT = "synthetic-auth-subject@example.test";

function line(step: string, detail: string): void {
  process.stdout.write(`${step}: ${detail}\n`);
}

async function main(): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), "pi-personal-agent-next08-dispatch-"));
  const logger = new JsonLineSafeLogger({
    sink: (value) => process.stdout.write(`${value}\n`),
  });
  const clock = new SystemClock();
  const ids = new CryptoIdGenerator();
  const store = openPrivateDomainStore({
    dataRoot: root,
    clock,
    logger,
    limits: DEFAULT_STORE_LIMITS,
  });
  try {
    const deps = { store, clock, ids, logger, limits: DEFAULT_STORE_LIMITS };
    const registry = new ConnectorRegistry([
      FAKE_EMAIL_MANIFEST,
      FAKE_MESSAGE_MANIFEST,
    ]);
    const connector = new FakeEmailConnector();
    const channel = new FakeNotificationChannel();
    const networkStrategy = new FakeAuthStrategy({
      strategy_id: NETWORK_STRATEGY,
      transport: "network",
    });
    const syntheticStrategy = new FakeAuthStrategy({
      strategy_id: SYNTHETIC_STRATEGY,
      transport: "synthetic",
    });
    const auth = new AccountAuthService({
      deps,
      strategies: [networkStrategy, syntheticStrategy],
    });
    const gate = createDispatchAuthGate({ deps, registry, auth });
    const readiness = createLedgerDispatchReadiness(deps, "email_action", {
      authGate: gate,
    });
    const notifications = new NotificationService({ deps, channel });
    const actions = new ActionService({
      deps,
      connector,
      registry,
      notifications,
      lock: new KeyedLock(),
      dispatchReadiness: readiness,
      connectorTimeoutMs: 30,
    });
    const accounts = new AccountService(deps, "fake-email");
    for (const accountId of [NETWORK_ACCOUNT, SYNTHETIC_ACCOUNT]) {
      accounts.connectSynthetic(ACTOR, {
        account_id: accountId,
        subject: SUBJECT,
        connector_id: "fake-email",
      });
    }
    const messageConnector = new FakeMessageConnector();
    const messages = createMessageActionCenter({
      deps,
      connector: messageConnector,
      registry,
      channel,
      authGate: gate,
    });
    messages.accounts.connectSynthetic(ACTOR, {
      account_id: MESSAGE_ACCOUNT,
      subject: SUBJECT,
      connector_id: "fake-message",
    });
    line("accounts", "network=1 synthetic=1 message=1");

    function authenticate(
      accountId: string,
      strategyId: string,
      purpose: "read" | "write",
    ): string {
      const challenge = auth.begin(ACTOR, {
        account_id: accountId,
        strategy_id: strategyId,
        purpose,
      });
      const started = auth.complete(ACTOR, {
        session_id: challenge.session_id,
        challenge_id: challenge.challenge_id,
      });
      const verified = auth.verifySubject(ACTOR, {
        session_id: started.session_id,
      });
      return verified.state;
    }

    function describeCheck(accountId: string): string {
      const check = gate.check(accountId);
      return `authorized=${check.authorized} blockers=${check.blockers.join(",") || "none"}`;
    }

    async function prepared(
      accountId: string,
      subject: string,
    ): Promise<{ planId: string; revision: number; approvalId: string; nonce: string }> {
      const plan = actions.prepare(ACTOR, {
        account_id: accountId,
        to: ["casey@example.test"],
        subject,
        body: "合成正文，不含真实个人信息。",
        visibility: "private",
        expires_in_ms: 600_000,
      });
      const approval = actions.approve(ACTOR, {
        plan_id: plan.view.plan.plan_id,
        expected_revision: plan.view.plan.revision,
        nonce: plan.approval_nonce,
      });
      return {
        planId: plan.view.plan.plan_id,
        revision: approval.plan_revision + 1,
        approvalId: approval.approval_id,
        nonce: plan.approval_nonce,
      };
    }

    const first = await prepared(NETWORK_ACCOUNT, "合成邮件：认证门前置");
    line("check_before_auth", describeCheck(NETWORK_ACCOUNT));
    await dispatchCode(actions, first, "dispatch_without_session");

    line("read_session", authenticate(NETWORK_ACCOUNT, NETWORK_STRATEGY, "read"));
    line("check_read_only", describeCheck(NETWORK_ACCOUNT));

    line("write_session", authenticate(NETWORK_ACCOUNT, NETWORK_STRATEGY, "write"));
    line("check_write", describeCheck(NETWORK_ACCOUNT));
    const outcome = await actions.dispatch(ACTOR, {
      plan_id: first.planId,
      expected_revision: first.revision,
      approval_id: first.approvalId,
      nonce: first.nonce,
    });
    line(
      "dispatch",
      `state=${outcome.plan.execution_state} calls=${connector.sendCount}`,
    );

    const second = await prepared(SYNTHETIC_ACCOUNT, "合成邮件：合成传输");
    line("synthetic_session", authenticate(SYNTHETIC_ACCOUNT, SYNTHETIC_STRATEGY, "write"));
    line("check_synthetic", describeCheck(SYNTHETIC_ACCOUNT));
    await dispatchCode(actions, second, "dispatch_synthetic_transport");

    // NEXT-08 切片 3：message.send 派发复用同一认证门。
    const messagePlan = messages.messages.prepare(ACTOR, {
      account_id: MESSAGE_ACCOUNT,
      platform: "fake-message",
      conversation_id: "conversation_0001",
      conversation_version: "conversation.v1",
      visibility: "private",
      body: "合成消息正文，不含真实个人信息。",
      expires_in_ms: 600_000,
    });
    const messageApproval = messages.messages.approve(ACTOR, {
      plan_id: messagePlan.plan_id,
      expected_revision: messagePlan.revision,
    });
    line("message_check_before_auth", describeCheck(MESSAGE_ACCOUNT));
    try {
      await messages.messages.dispatch(ACTOR, {
        plan_id: messagePlan.plan_id,
        expected_revision: messageApproval.revision,
      });
      line("message_dispatch_without_session", "unexpected_success");
    } catch (error) {
      line(
        "message_dispatch_without_session",
        isAppError(error) ? error.code : "internal_error",
      );
    }
    line(
      "message_write_session",
      authenticate(MESSAGE_ACCOUNT, NETWORK_STRATEGY, "write"),
    );
    line("message_check_write", describeCheck(MESSAGE_ACCOUNT));
    const messageOutcome = await messages.messages.dispatch(ACTOR, {
      plan_id: messagePlan.plan_id,
      expected_revision: messageApproval.revision,
    });
    line(
      "message_dispatch",
      `state=${messageOutcome.dispatch.state} verification=${messageOutcome.dispatch.verification} calls=${messageConnector.sendCount}`,
    );

    const calls =
      networkStrategy.counters.begin +
      networkStrategy.counters.complete +
      networkStrategy.counters.verify_subject +
      syntheticStrategy.counters.begin +
      syntheticStrategy.counters.complete +
      syntheticStrategy.counters.verify_subject;
    line(
      "strategy_calls",
      `begin_complete_verify=${calls} refresh=0 revoke=0`,
    );
    line(
      "store_counts",
      `plans=${store.read((tx) => tx.countActionPlans())} message_plans=${store.read((tx) => tx.countMessageSendPlans())} receipts=${store.read((tx) => tx.countReceipts())}`,
    );
    line("done", "synthetic_only=true external_effects=fake_connector_only");
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
}

async function dispatchCode(
  actions: ActionService,
  target: { planId: string; revision: number; approvalId: string; nonce: string },
  label: string,
): Promise<void> {
  try {
    await actions.dispatch(ACTOR, {
      plan_id: target.planId,
      expected_revision: target.revision,
      approval_id: target.approvalId,
      nonce: target.nonce,
    });
    line(label, "unexpected_success");
  } catch (error) {
    line(label, isAppError(error) ? error.code : "internal_error");
  }
}

main().catch((error: unknown) => {
  const code = isAppError(error) ? error.code : "internal_error";
  process.stderr.write(`dispatch_auth_demo_failed: ${code}\n`);
  process.exitCode = 1;
});
