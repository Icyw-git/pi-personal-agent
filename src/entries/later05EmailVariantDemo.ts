/**
 * LATER-05 切片 1 L0 演示：邮件变体载荷登记。
 *
 * 只使用合成来源与声明；不读取正文、不连接账户、不创建计划、不派发。
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DEFAULT_STORE_LIMITS,
  type LocalWorkbenchActor,
} from "../contracts/common.js";
import { isAppError } from "../contracts/errors.js";
import { EmailVariantService } from "../application/emailVariantService.js";
import { CryptoIdGenerator } from "../infrastructure/cryptoIds.js";
import { openPrivateDomainStore } from "../infrastructure/sqlite/domainStore.js";
import { JsonLineSafeLogger } from "../ports/logger.js";

const ACTOR: LocalWorkbenchActor = {
  actor_id: "demo-later05-workbench",
  surface: "local_workbench",
  verified: true,
};

const DIGEST = "a".repeat(64);

const SOURCES = [
  {
    source_message_id: "message-one",
    source_digest: DIGEST,
    thread_digest: DIGEST,
    subject_digest: DIGEST,
    visibility: "restricted" as const,
    // AUDIT-46：宿主提供的来源成员集合，标签必须命中它。
    sender_ref: "sender",
    recipient_refs: ["other"],
  },
];

class DemoClock {
  now(): string {
    return "2026-11-17T11:00:00.000Z";
  }
}

function line(step: string, detail: string): void {
  process.stdout.write(`${step}: ${detail}\n`);
}

function main(): void {
  const root = mkdtempSync(join(tmpdir(), "pi-personal-agent-later05-"));
  const logger = new JsonLineSafeLogger({
    sink: (value) => process.stdout.write(`${value}\n`),
  });
  const store = openPrivateDomainStore({
    dataRoot: root,
    clock: new DemoClock(),
    logger,
    limits: DEFAULT_STORE_LIMITS,
  });
  try {
    const disabled = new EmailVariantService(
      { store, clock: new DemoClock(), ids: new CryptoIdGenerator(), logger, limits: DEFAULT_STORE_LIMITS },
      SOURCES,
    );
    line(
      "default-disabled",
      disabled.register(ACTOR, {
        variant_id: "variant-reply",
        kind: "reply",
        source_message_id: "message-one",
        source_digest: DIGEST,
        thread_digest: DIGEST,
        subject_digest: DIGEST,
        recipients: [{ recipient_ref: "sender", source: "source_sender" }],
        body_source: "new_only",
        body_digest: DIGEST,
        attachment_digests: [],
        visibility: "restricted",
        synthetic: true,
      }).outcome === "rejected"
        ? "reason=capability_not_granted"
        : "unexpected",
    );

    const service = new EmailVariantService(
      { store, clock: new DemoClock(), ids: new CryptoIdGenerator(), logger, limits: DEFAULT_STORE_LIMITS },
      SOURCES,
      { reply: true, reply_all: false, forward: false },
    );
    const reply = service.register(ACTOR, {
      variant_id: "variant-reply",
      kind: "reply",
      source_message_id: "message-one",
      source_digest: DIGEST,
      thread_digest: DIGEST,
      subject_digest: DIGEST,
      recipients: [{ recipient_ref: "sender", source: "source_sender" }],
      body_source: "new_only",
      body_digest: DIGEST,
      attachment_digests: [],
      visibility: "restricted",
      synthetic: true,
    });
    line(
      "reply",
      reply.outcome === "accepted"
        ? `variant=${reply.variant_id} kind=${reply.kind} recipients=${reply.recipient_count} attachments=${reply.attachment_count} visibility=${reply.visibility} grants=${reply.grants} execution=${reply.execution}`
        : `rejected reason=${reply.reason}`,
    );

    const forward = service.register(ACTOR, {
      variant_id: "variant-forward",
      kind: "forward",
      source_message_id: "message-one",
      source_digest: DIGEST,
      thread_digest: DIGEST,
      subject_digest: DIGEST,
      recipients: [{ recipient_ref: "third", source: "explicit" }],
      body_source: "quote_source",
      body_digest: DIGEST,
      attachment_digests: [],
      visibility: "restricted",
      synthetic: true,
    });
    line(
      "forward-blocked",
      forward.outcome === "rejected" ? `reason=${forward.reason}` : "unexpected",
    );

    const widened = service.register(ACTOR, {
      variant_id: "variant-widen",
      kind: "reply",
      source_message_id: "message-one",
      source_digest: DIGEST,
      thread_digest: DIGEST,
      subject_digest: DIGEST,
      recipients: [{ recipient_ref: "sender", source: "source_sender" }],
      body_source: "new_only",
      body_digest: DIGEST,
      attachment_digests: [],
      visibility: "public",
      synthetic: true,
    });
    line(
      "visibility-blocked",
      widened.outcome === "rejected" ? `reason=${widened.reason}` : "unexpected",
    );

    const duplicated = service.register(ACTOR, {
      variant_id: "variant-duplicate",
      kind: "reply",
      source_message_id: "message-one",
      source_digest: DIGEST,
      thread_digest: DIGEST,
      subject_digest: DIGEST,
      recipients: [
        { recipient_ref: "sender", source: "source_sender" },
        { recipient_ref: "sender", source: "source_sender" },
      ],
      body_source: "new_only",
      body_digest: DIGEST,
      attachment_digests: [],
      visibility: "restricted",
      synthetic: true,
    });
    line(
      "duplicate-blocked",
      duplicated.outcome === "rejected"
        ? `reason=${duplicated.reason}`
        : "unexpected",
    );

    // 伪标为来源收件人的第三方：标签本身不构成成员证明。
    const impostor = service.register(ACTOR, {
      variant_id: "variant-impostor",
      kind: "reply",
      source_message_id: "message-one",
      source_digest: DIGEST,
      thread_digest: DIGEST,
      subject_digest: DIGEST,
      recipients: [{ recipient_ref: "stranger", source: "source_sender" }],
      body_source: "new_only",
      body_digest: DIGEST,
      attachment_digests: [],
      visibility: "restricted",
      synthetic: true,
    });
    line(
      "source-membership-blocked",
      impostor.outcome === "rejected"
        ? `reason=${impostor.reason}`
        : "unexpected",
    );

    const view = service.list(ACTOR);
    line(
      "view",
      `total=${view.total} reply=${view.capabilities.reply} reply_all=${view.capabilities.reply_all} forward=${view.capabilities.forward} dispatch_supported=${view.dispatch_supported} real_execution=${view.real_execution}`,
    );
    line(
      "effects",
      "body_reads=0 contacts_queried=0 plans_created=0 approvals=0 dispatches=0 sends=0",
    );
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
}

try {
  main();
} catch (error: unknown) {
  const code = isAppError(error) ? error.code : "internal_error";
  process.stderr.write(`later05_demo_failed: ${code}\n`);
  process.exitCode = 1;
}
