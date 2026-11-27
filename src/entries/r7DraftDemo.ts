/**
 * R7 L0 本地草稿合成演示。
 *
 * 只使用合成账户目录、fake 连接器与临时私有库：创建草稿 → 修订 →
 * 读取预览 → 列表摘要 → 丢弃。全程不联系连接器、不创建计划或批准。
 * 输出仅含状态、revision、计数与字节数，不打印收件人、主题或正文。
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DEFAULT_STORE_LIMITS,
  type LocalWorkbenchActor,
} from "../contracts/common.js";
import { isAppError } from "../contracts/errors.js";
import { createActionCenter } from "../application/services.js";
import {
  FAKE_EMAIL_MANIFEST,
  FakeEmailConnector,
} from "../adapters/fake/fakeEmailConnector.js";
import { ConnectorRegistry } from "../application/connectorRegistry.js";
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

function assertLocalOnly(connector: FakeEmailConnector): void {
  if (connector.sendCount !== 0 || connector.queryCount !== 0) {
    throw new Error("草稿演示触发了连接器调用");
  }
}

async function main(): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), "pi-personal-agent-r7-draft-"));
  const logger = new JsonLineSafeLogger({
    sink: (value) => process.stdout.write(`${value}\n`),
  });
  const clock = new SystemClock();
  const ids = new CryptoIdGenerator();
  const connector = new FakeEmailConnector();
  const channel = new FakeNotificationChannel();
  const store = openPrivateDomainStore({ dataRoot: root, clock, logger });

  try {
    const deps = { store, clock, ids, logger, limits: DEFAULT_STORE_LIMITS };
    const center = createActionCenter({
      deps,
      connector,
      registry: new ConnectorRegistry([FAKE_EMAIL_MANIFEST]),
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
      to: ["Casey@Example.Test"],
      cc: ["dana@example.test"],
      subject: "合成草稿：课程进度",
      body: "合成正文，不含真实个人信息。",
      thread_id: "thread-demo-1",
      in_reply_to: "<demo-1@example.test>",
      visibility: "private",
      attachments: [
        {
          file_name: "demo.txt",
          content_type: "text/plain",
          content: "synthetic attachment body",
        },
      ],
    });
    line(
      "prepare",
      [
        `revision=${created.draft.revision}`,
        `to=${created.payload.to.length}`,
        `cc=${created.payload.cc.length}`,
        `subject_chars=${created.payload.subject.length}`,
        `body_chars=${created.payload.body.length}`,
        `attachments=${created.draft.attachments
          .map((entry) => `${entry.content_type}:${entry.byte_length}B`)
          .join(",")}`,
        `preflight=${created.draft.preflight.account_state}/${created.draft.preflight.account_health}`,
        `remote_contacted=${created.draft.preflight.remote_contacted}`,
      ].join(" "),
    );

    const revised = center.drafts.revise(ACTOR, {
      draft_id: created.draft.draft_id,
      expected_revision: created.draft.revision,
      to: ["casey@example.test", "frank@example.test"],
      subject: "合成草稿：课程进度（修订）",
      body: "修订后的合成正文。",
      visibility: "restricted",
      attachments: [
        { file_name: "a.txt", content_type: "text/plain", content: "a" },
        { file_name: "b.txt", content_type: "text/plain", content: "b" },
      ],
    });
    line(
      "revise",
      [
        `revision=${revised.draft.revision}`,
        `to=${revised.payload.to.length}`,
        `cc=${revised.payload.cc.length}`,
        `subject_chars=${revised.payload.subject.length}`,
        `body_chars=${revised.payload.body.length}`,
        `attachments=${revised.draft.attachments.length}`,
        `preflight_revision=${revised.draft.preflight.checked_revision}`,
      ].join(" "),
    );

    const preview = center.drafts.getPreview(ACTOR, {
      draft_id: created.draft.draft_id,
    });
    line(
      "preview",
      [
        `revision=${preview.draft.revision}`,
        `visibility=${preview.draft.visibility}`,
        `digest_match=${preview.draft.payload_digest === revised.draft.payload_digest}`,
        `body_chars=${preview.payload.body.length}`,
      ].join(" "),
    );

    const summaries = center.drafts.list(ACTOR);
    line(
      "list",
      `count=${summaries.length} attachments=${summaries
        .map((entry) => entry.attachment_count)
        .join(",")}`,
    );

    const discarded = center.drafts.discard(ACTOR, {
      draft_id: created.draft.draft_id,
      expected_revision: preview.draft.revision,
    });
    line("discard", `discarded=${discarded.discarded} remaining=${center.drafts.list(ACTOR).length}`);

    assertLocalOnly(connector);
    line("local_only", `send_calls=${connector.sendCount} query_calls=${connector.queryCount}`);
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
}

main().catch((error: unknown) => {
  const code = isAppError(error) ? error.code : "internal_error";
  process.stderr.write(`r7_draft_demo_failed: ${code}\n`);
  process.exitCode = 1;
});
