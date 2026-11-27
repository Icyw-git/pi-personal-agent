/**
 * R7 真实单次发信入口（预览 + 执行分离）。
 *
 * 用法：
 *   node dist/entries/r7RealSend.js preview [--config <绝对路径>]
 *   node dist/entries/r7RealSend.js send --confirm <payload_digest> [--config <绝对路径>]
 *
 * - preview：只读本地文件并写入私有草稿/计划，不联网、不需要密码；
 * - send：必须在本机 TTY 输入密码（不落盘），只执行一次，不自动重试；
 * - 配置文件与预览文件必须位于仓库外或 `.private-data/` 下。
 */

import { createHash } from "node:crypto";
import { basename, isAbsolute } from "node:path";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { z } from "zod";
import { AppError, isAppError } from "../contracts/errors.js";
import {
  DEFAULT_STORE_LIMITS,
  type LocalWorkbenchActor,
} from "../contracts/common.js";
import { createActionCenter } from "../application/services.js";
import { PlatformPackRegistry } from "../application/platformPackRegistry.js";
import { smtpPlatformPack } from "../adapters/smtp/platformPack.js";
import { FakeNotificationChannel } from "../adapters/fake/fakeNotificationChannel.js";
import {
  SMTP_SJTU_MANIFEST,
  createSmtpTransport,
} from "../adapters/smtp/smtpSendConnector.js";
import { CryptoIdGenerator } from "../infrastructure/cryptoIds.js";
import { openPrivateDomainStore } from "../infrastructure/sqlite/domainStore.js";
import { SystemClock } from "../infrastructure/systemClock.js";
import { JsonLineSafeLogger } from "../ports/logger.js";
import { assertPrivateLocation } from "./r6Shared.js";
import { readPasswordHidden } from "./ttyPassword.js";

const ACTOR: LocalWorkbenchActor = {
  actor_id: "r7-real-send-operator",
  surface: "local_workbench",
  verified: true,
};
const DEFAULT_CONFIG = ".private-data/r7/smtp-send.json";
const PREVIEW_FILE = "r7-send-preview.json";

const localPath = z
  .string()
  .min(1)
  .max(1024)
  .refine((value) => isAbsolute(value), "invalid_path");

const configSchema = z.strictObject({
  data_root: localPath,
  account_id: z.string().min(1).max(256).refine((v) => !v.includes("@")),
  from: z.string().min(3).max(320),
  to: z.string().min(3).max(320),
  subject: z.string().min(1).max(500),
  body_file: localPath,
  attachment_path: localPath,
  body_content_type: z.string().min(3).max(128).default("text/plain; charset=utf-8"),
});

export interface RealSendConfig {
  readonly data_root: string;
  readonly account_id: string;
  readonly from: string;
  readonly to: string;
  readonly subject: string;
  readonly body_file: string;
  readonly attachment_path: string;
  readonly body_content_type: string;
}

export function parseRealSendConfig(raw: string): RealSendConfig {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new AppError("invalid_request", "配置不是有效 JSON");
  }
  const parsed = configSchema.safeParse(value);
  if (!parsed.success) {
    throw new AppError("invalid_request", "配置不符合契约");
  }
  const config = parsed.data;
  assertPrivateLocation(config.data_root);
  assertPrivateLocation(config.body_file);
  assertPrivateLocation(config.attachment_path);
  return {
    data_root: config.data_root,
    account_id: config.account_id,
    from: config.from,
    to: config.to,
    subject: config.subject,
    body_file: config.body_file,
    attachment_path: config.attachment_path,
    body_content_type: config.body_content_type,
  };
}

interface PreviewRecord {
  readonly plan_id: string;
  readonly plan_revision: number;
  readonly draft_id: string;
  readonly draft_revision: number;
  readonly payload_digest: string;
  readonly approval_nonce: string;
  readonly attachment_sha256: string;
  readonly attachment_bytes: number;
  readonly created_at: string;
}

function readConfig(configPath: string): RealSendConfig {
  const resolved = assertPrivateLocation(configPath);
  return parseRealSendConfig(readFileSync(resolved, "utf8"));
}

function sha256(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function line(step: string, detail: string): void {
  process.stdout.write(`${step}: ${detail}\n`);
}

function previewPath(config: RealSendConfig): string {
  return `${config.data_root.replace(/[\\/]+$/u, "")}/${PREVIEW_FILE}`;
}

async function buildCenter(config: RealSendConfig, password?: string) {
  const clock = new SystemClock();
  const logger = new JsonLineSafeLogger();
  const ids = new CryptoIdGenerator();
  const store = openPrivateDomainStore({
    dataRoot: config.data_root,
    clock,
    logger,
    limits: DEFAULT_STORE_LIMITS,
  });
  const platforms = new PlatformPackRegistry([smtpPlatformPack]);
  const { email: connector } = platforms.bind(smtpPlatformPack, {
    from: config.from,
    transport:
      password === undefined
        ? {
            async sendMail() {
              throw new Error("preview transport must not be called");
            },
          }
        : await createSmtpTransport(config.from, password),
  });
  const center = createActionCenter({
    deps: {
      store,
      clock,
      ids,
      logger,
      limits: DEFAULT_STORE_LIMITS,
    },
    connector,
    registry: platforms.connectors,
    channel: new FakeNotificationChannel(),
    // SMTP 握手可能超过默认 5 秒；动作层给足 90 秒，避免把慢连接误判为 unknown。
    connectorTimeoutMs: 90_000,
  });
  return { store, center, connector };
}

export async function runPreview(configPath: string): Promise<number> {
  const config = readConfig(configPath);
  const { store, center } = await buildCenter(config);
  try {
    const existing = store.read((tx) => tx.findAccount(config.account_id));
    if (existing === undefined) {
      center.accounts.connectDeclaredEmail(ACTOR, {
        account_id: config.account_id,
        subject: config.from,
        connector_id: SMTP_SJTU_MANIFEST.connector_id,
        confirmation: "CONFIRM_MY_ACCOUNT",
      });
    }

    const body = readFileSync(config.body_file, "utf8");
    const attachmentBytes = readFileSync(config.attachment_path);
    if (attachmentBytes.length === 0) {
      throw new AppError("invalid_request", "附件为空");
    }
    const attachmentName = basename(config.attachment_path);
    const created = center.drafts.prepare(ACTOR, {
      account_id: config.account_id,
      to: [config.to],
      cc: [],
      bcc: [],
      subject: config.subject,
      body,
      visibility: "private",
      attachments: [
        {
          file_name: attachmentName,
          content_type: "text/plain",
          content: attachmentBytes.toString("utf8"),
        },
      ],
    });
    const prepared = center.actions.prepareFromDraft(ACTOR, {
      draft_id: created.draft.draft_id,
      expected_revision: created.draft.revision,
      expires_in_ms: 30 * 60 * 1000,
    });
    const plan = prepared.view.plan;
    if (plan.draft_binding === undefined) {
      throw new AppError("internal_error", "计划缺少草稿绑定");
    }

    const record: PreviewRecord = {
      plan_id: plan.plan_id,
      plan_revision: plan.revision,
      draft_id: created.draft.draft_id,
      draft_revision: created.draft.revision,
      payload_digest: plan.draft_binding.draft_payload_digest,
      approval_nonce: prepared.approval_nonce,
      attachment_sha256: sha256(attachmentBytes),
      attachment_bytes: attachmentBytes.length,
      created_at: new Date().toISOString(),
    };
    mkdirSync(config.data_root, { recursive: true, mode: 0o700 });
    const target = previewPath(config);
    writeFileSync(target, JSON.stringify(record, null, 2), { mode: 0o600 });

    line("from", config.from);
    line("to", config.to);
    line("subject", config.subject);
    line("body", body);
    line("attachment", `${attachmentName} bytes=${attachmentBytes.length} sha256=${record.attachment_sha256}`);
    line("plan", `revision=${plan.revision} digest=${record.payload_digest}`);
    line("preview_file", target);
    line("next", `send --confirm ${record.payload_digest}`);
    line("network", "none");
    return 0;
  } finally {
    store.close();
  }
}

export async function runSend(
  configPath: string,
  confirmDigest: string,
): Promise<number> {
  const config = readConfig(configPath);
  const previewRaw = readFileSync(previewPath(config), "utf8");
  let preview: PreviewRecord;
  try {
    preview = JSON.parse(previewRaw) as PreviewRecord;
  } catch {
    throw new AppError("invalid_request", "预览文件损坏");
  }
  if (preview.payload_digest !== confirmDigest) {
    throw new AppError("invalid_request", "确认摘要与预览不一致");
  }
  const password = await readPasswordHidden(
    `请输入 ${config.from} 的密码（仅本次内存使用）：`,
  );
  const { store, center, connector } = await buildCenter(config, password);
  try {
    const preflight = await connector.verify();
    if (preflight.kind !== "ok") {
      line(
        "preflight",
        `result=${preflight.kind}`,
      );
      line("note", "预检失败：未批准、未派发、未发送；请核对密码/网络后重新预览");
      return 1;
    }
    line("preflight", "result=ok");

    const current = center.actions.getPreview(ACTOR, {
      plan_id: preview.plan_id,
    });
    if (
      current.plan.revision !== preview.plan_revision ||
      current.plan.draft_binding?.draft_payload_digest !== preview.payload_digest
    ) {
      throw new AppError("precondition_failed", "计划或摘要已变化，请重新预览");
    }
    const approval = center.actions.approve(ACTOR, {
      plan_id: preview.plan_id,
      expected_revision: preview.plan_revision,
      nonce: preview.approval_nonce,
    });
    const outcome = await center.actions.dispatch(ACTOR, {
      plan_id: preview.plan_id,
      expected_revision: approval.plan_revision + 1,
      approval_id: approval.approval_id,
      nonce: preview.approval_nonce,
    });
    line(
      "result",
      `state=${outcome.plan.execution_state} verification=${outcome.receipt.verification} code=${outcome.receipt.execution_code}`,
    );
    line(
      "note",
      outcome.plan.execution_state === "unknown"
        ? "结果未知：只核对，不重发（本工具没有重发命令）"
        : "已按单次批准执行；不会自动重试",
    );
    // 批准后的清理：删除本地草稿及其附件副本；计划自有载荷作为回执证据保留。
    try {
      center.drafts.discard(ACTOR, {
        draft_id: preview.draft_id,
        expected_revision: preview.draft_revision,
      });
      line("cleanup", "draft_discarded=true");
    } catch (error) {
      line(
        "cleanup",
        `draft_discarded=false code=${isAppError(error) ? error.code : "internal_error"}`,
      );
    }
    rmSync(previewPath(config), { force: true });
    return 0;
  } finally {
    store.close();
  }
}

export function main(argv: readonly string[] = process.argv.slice(2)): number {
  const [command, ...rest] = argv;
  let configPath = DEFAULT_CONFIG;
  let confirm: string | undefined;
  for (let index = 0; index < rest.length; index += 1) {
    const arg = rest[index];
    if (arg === "--config") {
      const value = rest[index + 1];
      if (value === undefined) {
        process.stderr.write("缺少 --config 取值\n");
        return 1;
      }
      configPath = value;
      index += 1;
      continue;
    }
    if (arg === "--confirm") {
      const value = rest[index + 1];
      if (value === undefined) {
        process.stderr.write("缺少 --confirm 取值\n");
        return 1;
      }
      confirm = value;
      index += 1;
      continue;
    }
    process.stderr.write("未知参数\n");
    return 1;
  }
  void runAsync(command, configPath, confirm);
  return 0;
}

function runAsync(
  command: string | undefined,
  configPath: string,
  confirm: string | undefined,
): void {
  const run = async (): Promise<number> => {
    if (command === "preview") {
      return runPreview(configPath);
    }
    if (command === "send") {
      if (confirm === undefined) {
        throw new AppError("invalid_request", "send 需要 --confirm <digest>");
      }
      return runSend(configPath, confirm);
    }
    throw new AppError("invalid_request", "未知命令（preview/send）");
  };
  run().then(
    (code) => {
      process.exitCode = code;
    },
    (error: unknown) => {
      if (isAppError(error)) {
        process.stderr.write(`${error.code}: ${error.message}\n`);
        process.exitCode = 1;
        return;
      }
      process.stderr.write("internal_error\n");
      process.exitCode = 1;
    },
  );
}

const invokedDirectly = process.argv[1]?.endsWith("r7RealSend.js") ?? false;
if (invokedDirectly) {
  main();
}
