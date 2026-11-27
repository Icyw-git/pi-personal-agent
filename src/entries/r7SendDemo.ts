/**
 * R7 切片 3 合成演示：本地草稿 → 最终预览 → 一次批准 → 单次派发 → 安全通知。
 *
 * 只使用合成账户、fake 邮件连接器与临时私有库。演示同修订去重、
 * 批准后草稿漂移的失败关闭，以及修订后重新生成计划的完整路径。
 * 输出仅含状态、revision、计数与长度，不打印收件人、主题、正文或附件名。
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DEFAULT_STORE_LIMITS,
  type LocalWorkbenchActor,
} from "../contracts/common.js";
import { isAppError } from "../contracts/errors.js";
import { makePlanId } from "../contracts/ids.js";
import {
  createActionCenter,
  type ActionCenterServices,
} from "../application/services.js";
import { fakeEmailPlatformPack } from "../adapters/fake/emailPlatformPack.js";
import { PlatformPackRegistry } from "../application/platformPackRegistry.js";
import { FakeNotificationChannel } from "../adapters/fake/fakeNotificationChannel.js";
import { CryptoIdGenerator } from "../infrastructure/cryptoIds.js";
import { openPrivateDomainStore } from "../infrastructure/sqlite/domainStore.js";
import { SystemClock } from "../infrastructure/systemClock.js";
import { JsonLineSafeLogger } from "../ports/logger.js";

const ACTOR: LocalWorkbenchActor = {
  actor_id: "demo-local-workbench",
  surface: "local_workbench",
  verified: true,
};

const ACCOUNT_ID = "synthetic_demo";

function line(step: string, detail: string): void {
  process.stdout.write(`${step}: ${detail}\n`);
}

/** 只读取当前执行状态，用于证明失败关闭没有推进计划。 */
function currentState(
  store: ReturnType<typeof openPrivateDomainStore>,
  planId: string,
): string {
  return store.read(
    (tx) => tx.findActionPlan(makePlanId(planId))?.execution_state ?? "missing",
  );
}

/** 只输出错误代码，不输出可能含私密内容的错误消息。 */
function errorCodeOf(action: () => unknown): string {
  try {
    action();
    return "none";
  } catch (error) {
    return isAppError(error) ? error.code : "internal_error";
  }
}

function draftContent(subject: string, body: string) {
  return {
    to: ["Casey@Example.Test"],
    cc: ["dana@example.test"],
    subject,
    body,
    thread_id: "thread-demo-1",
    in_reply_to: "<demo-1@example.test>",
    visibility: "private" as const,
    attachments: [
      {
        file_name: "demo.txt",
        content_type: "text/plain",
        content: "synthetic attachment body",
      },
    ],
  };
}

async function main(): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), "pi-personal-agent-r7-send-"));
  const logger = new JsonLineSafeLogger({
    sink: (value) => process.stdout.write(`${value}\n`),
  });
  const clock = new SystemClock();
  const ids = new CryptoIdGenerator();
  const platforms = new PlatformPackRegistry([fakeEmailPlatformPack]);
  const { email: connector } = platforms.bind(fakeEmailPlatformPack, {});
  const channel = new FakeNotificationChannel();
  const store = openPrivateDomainStore({ dataRoot: root, clock, logger });

  try {
    const center: ActionCenterServices = createActionCenter({
      deps: { store, clock, ids, logger, limits: DEFAULT_STORE_LIMITS },
      connector,
      registry: platforms.connectors,
      channel,
    });

    center.accounts.connectSynthetic(ACTOR, {
      account_id: ACCOUNT_ID,
      subject: "alex@example.test",
      connector_id: "fake-email",
    });
    line("account", "active synthetic");

    const created = center.drafts.prepare(ACTOR, {
      account_id: ACCOUNT_ID,
      ...draftContent("合成草稿：课程进度", "合成正文，不含真实个人信息。"),
    });
    line(
      "draft",
      `revision=${created.draft.revision} attachments=${created.draft.attachments.length}`,
    );

    const prepared = center.actions.prepareFromDraft(ACTOR, {
      draft_id: created.draft.draft_id,
      expected_revision: created.draft.revision,
      operation_id: "operation_000001",
      expires_in_ms: 600_000,
    });
    const planId = prepared.view.plan.plan_id;
    line(
      "final_preview",
      [
        `binding_revision=${prepared.view.plan.draft_binding?.draft_revision}`,
        `digest_bound=${prepared.view.plan.draft_binding?.draft_payload_digest === created.draft.payload_digest}`,
        `to=${prepared.view.payload.to.length}`,
        `cc=${prepared.view.payload.cc.length}`,
        `subject_chars=${prepared.view.payload.subject.length}`,
        `body_chars=${prepared.view.payload.body.length}`,
        `plan_copies_payload=${prepared.view.plan.payload_ref.object_id !== created.draft.payload_ref.object_id}`,
        `send_calls=${connector.sendCount}`,
      ].join(" "),
    );

    const approval = center.actions.approve(ACTOR, {
      plan_id: planId,
      expected_revision: prepared.view.plan.revision,
      nonce: prepared.approval_nonce,
    });
    line("approve", `state=${approval.state} revision=${approval.plan_revision}`);

    const firstOutcome = await center.actions.dispatch(ACTOR, {
      plan_id: planId,
      expected_revision: approval.plan_revision + 1,
      approval_id: approval.approval_id,
      nonce: prepared.approval_nonce,
    });
    line(
      "dispatch",
      [
        `state=${firstOutcome.plan.execution_state}`,
        `verification=${firstOutcome.receipt.verification}`,
        `send_calls=${connector.sendCount}`,
        `query_calls=${connector.queryCount}`,
      ].join(" "),
    );

    line(
      "same_revision_guard",
      `code=${errorCodeOf(() =>
        center.actions.prepareFromDraft(ACTOR, {
          draft_id: created.draft.draft_id,
          expected_revision: created.draft.revision,
          expires_in_ms: 600_000,
        }),
      )}`,
    );

    const revised = center.drafts.revise(ACTOR, {
      draft_id: created.draft.draft_id,
      expected_revision: created.draft.revision,
      ...draftContent("合成草稿：修订版", "修订后的合成正文。"),
    });
    const second = center.actions.prepareFromDraft(ACTOR, {
      draft_id: revised.draft.draft_id,
      expected_revision: revised.draft.revision,
      expires_in_ms: 600_000,
    });
    const secondApproval = center.actions.approve(ACTOR, {
      plan_id: second.view.plan.plan_id,
      expected_revision: second.view.plan.revision,
      nonce: second.approval_nonce,
    });
    line(
      "replan",
      `draft_revision=${revised.draft.revision} binding_revision=${second.view.plan.draft_binding?.draft_revision}`,
    );

    // 批准后再次修订草稿：旧计划必须在派发前失败关闭。
    const revisedAgain = center.drafts.revise(ACTOR, {
      draft_id: created.draft.draft_id,
      expected_revision: revised.draft.revision,
      ...draftContent("合成草稿：批准后修改", "批准后修改的合成正文。"),
    });
    let driftCode = "none";
    try {
      await center.actions.dispatch(ACTOR, {
        plan_id: second.view.plan.plan_id,
        expected_revision: secondApproval.plan_revision + 1,
        approval_id: secondApproval.approval_id,
        nonce: second.approval_nonce,
      });
    } catch (error) {
      driftCode = isAppError(error) ? error.code : "internal_error";
    }
    line(
      "drift_guard",
      [
        `code=${driftCode}`,
        `send_calls=${connector.sendCount}`,
        `plan_state=${currentState(store, second.view.plan.plan_id)}`,
      ].join(" "),
    );

    const third = center.actions.prepareFromDraft(ACTOR, {
      draft_id: revisedAgain.draft.draft_id,
      expected_revision: revisedAgain.draft.revision,
      expires_in_ms: 600_000,
    });
    const thirdApproval = center.actions.approve(ACTOR, {
      plan_id: third.view.plan.plan_id,
      expected_revision: third.view.plan.revision,
      nonce: third.approval_nonce,
    });
    const finalOutcome = await center.actions.dispatch(ACTOR, {
      plan_id: third.view.plan.plan_id,
      expected_revision: thirdApproval.plan_revision + 1,
      approval_id: thirdApproval.approval_id,
      nonce: third.approval_nonce,
    });

    const relayed = await center.notifications.relay(ACTOR, { limit: 10 });
    const safeStatus = center.actions.getSafeStatus({
      plan_id: finalOutcome.plan.plan_id,
    });
    line(
      "final",
      [
        `state=${finalOutcome.plan.execution_state}`,
        `verification=${finalOutcome.receipt.verification}`,
        `send_calls=${connector.sendCount}`,
        `query_calls=${connector.queryCount}`,
        `notifications_delivered=${relayed.delivered}`,
        `needs_attention=${safeStatus.needs_attention}`,
      ].join(" "),
    );
    line(
      "safe_args",
      JSON.stringify(channel.delivered[channel.delivered.length - 1]?.safe_args),
    );

    // 两条成功路径各发送一次：草稿修订 1 与批准后再次修订的草稿修订 3。
    if (connector.sendCount !== 2 || connector.queryCount !== 2) {
      throw new Error("unexpected connector call count for synthetic demo");
    }
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
}

main().catch((error: unknown) => {
  const code = isAppError(error) ? error.code : "internal_error";
  process.stderr.write(`r7_send_demo_failed: ${code}\n`);
  process.exitCode = 1;
});
