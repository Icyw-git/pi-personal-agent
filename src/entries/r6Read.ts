/**
 * R6 本地一次性只读入口。
 *
 * 使用方式：
 *   node dist/entries/r6Read.js [config.json]
 *
 * 配置默认位于仓库内 `.private-data/r6/gmail.json`（被 .gitignore 忽略）。
 * 流程：读取本地配置 → 系统浏览器 + loopback + PKCE 授权 → 固定窗口读取
 * 最多 20 封 INBOX 邮件 → 写入私有收集箱 → 立即撤销 grant。
 *
 * 本入口不打印邮件地址、主题、正文或 token；stdout 只输出计数和本地收集项 id。
 */

import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { DEFAULT_STORE_LIMITS, type LocalWorkbenchActor } from "../contracts/common.js";
import { AppError, toAppError } from "../contracts/errors.js";
import { EMAIL_READ_MAX_MESSAGES } from "../contracts/schemas.js";
import { InboxService } from "../application/inboxService.js";
import { EmailReadService } from "../application/emailReadService.js";
import { GmailReadConnector } from "../adapters/gmail/gmailReadConnector.js";
import {
  authorizeGmailReadOnly,
  type GmailAccessSession,
} from "../adapters/gmail/gmailOAuth.js";
import { CryptoIdGenerator } from "../infrastructure/cryptoIds.js";
import { openPrivateDomainStore } from "../infrastructure/sqlite/domainStore.js";
import { SystemClock } from "../infrastructure/systemClock.js";
import { JsonLineSafeLogger } from "../ports/logger.js";
import {
  MAX_WINDOW_SECONDS,
  REPO_ROOT,
  accountIdSchema,
  addressLikeSchema,
  assertPrivateLocation,
  comparablePath,
  localPathSchema,
  offsetInstantSchema,
  printSummary,
  toEpochSeconds,
} from "./r6Shared.js";

export {
  MAX_WINDOW_SECONDS,
  REPO_ROOT,
  assertPrivateLocation,
  toEpochSeconds,
} from "./r6Shared.js";

const DEFAULT_CONFIG_PATH = resolve(REPO_ROOT, ".private-data", "r6", "gmail.json");
const MAX_CONFIG_BYTES = 64 * 1024;
const AUTHORIZED_LABEL = "INBOX";

const ACTOR: LocalWorkbenchActor = {
  actor_id: "r6-local-workbench",
  surface: "local_workbench",
  verified: true,
};

const REVOKE_WARNING =
  "warning: 远端授权未确认撤销，请在 Google 账户权限页手动移除\n";

export const r6ConfigSchema = z.strictObject({
  data_root: localPathSchema,
  account_id: accountIdSchema,
  expected_subject: addressLikeSchema,
  window_start: offsetInstantSchema,
  window_end: offsetInstantSchema,
  oauth: z.strictObject({
    client_id: z.string().min(1).max(256),
    client_secret: z.string().min(1).max(512).optional(),
    callback_timeout_ms: z.number().int().min(10_000).max(15 * 60 * 1000).optional(),
  }),
});

export interface R6Config {
  readonly data_root: string;
  readonly account_id: string;
  readonly expected_subject: string;
  readonly window_start: string;
  readonly window_end: string;
  readonly oauth: {
    readonly client_id: string;
    readonly client_secret?: string | undefined;
    readonly callback_timeout_ms?: number | undefined;
  };
}

export function parseR6Config(raw: string): R6Config {
  let value: unknown;
  try {
    value = JSON.parse(raw) as unknown;
  } catch {
    throw new AppError("invalid_request", "配置不是有效 JSON");
  }
  const parsed = r6ConfigSchema.safeParse(value);
  if (!parsed.success) {
    throw new AppError("invalid_request", "配置不符合契约");
  }
  return parsed.data;
}

export function loadR6Config(configPath: string): R6Config {
  let raw: string;
  try {
    raw = readFileSync(configPath, "utf8");
  } catch {
    throw new AppError("invalid_request", "配置不可读");
  }
  if (Buffer.byteLength(raw, "utf8") > MAX_CONFIG_BYTES) {
    throw new AppError("payload_too_large", "配置超过允许大小");
  }
  return parseR6Config(raw);
}

function openInBrowser(url: string): void {
  const [command, args] =
    process.platform === "win32"
      ? ["cmd", ["/c", "start", "", url]]
      : process.platform === "darwin"
        ? ["open", [url]]
        : ["xdg-open", [url]];
  try {
    const child = spawn(command, args, { detached: true, stdio: "ignore" });
    child.on("error", () => {
      // 打开失败时用户仍可从 stderr 的授权 URL 手动继续。
    });
    child.unref();
  } catch {
    // 同上。
  }
}

async function run(configPath: string): Promise<number> {
  assertPrivateLocation(configPath);
  const config = loadR6Config(configPath);
  const dataRoot = assertPrivateLocation(config.data_root);

  const afterEpochSeconds = toEpochSeconds(config.window_start);
  const beforeEpochSeconds = toEpochSeconds(config.window_end);
  if (
    beforeEpochSeconds <= afterEpochSeconds ||
    beforeEpochSeconds - afterEpochSeconds > MAX_WINDOW_SECONDS
  ) {
    throw new AppError("invalid_request", "读取窗口无效");
  }

  const logger = new JsonLineSafeLogger();
  const clock = new SystemClock();
  const ids = new CryptoIdGenerator();
  const store = openPrivateDomainStore({ dataRoot, clock, logger });
  let session: GmailAccessSession | undefined;

  try {
    const deps = {
      store,
      clock,
      ids,
      logger,
      limits: DEFAULT_STORE_LIMITS,
    };
    const inbox = new InboxService(deps);

    session = await authorizeGmailReadOnly(
      {
        client_id: config.oauth.client_id,
        ...(config.oauth.client_secret === undefined
          ? {}
          : { client_secret: config.oauth.client_secret }),
        ...(config.oauth.callback_timeout_ms === undefined
          ? {}
          : { callback_timeout_ms: config.oauth.callback_timeout_ms }),
      },
      {
        onAuthUrl: (url) => {
          process.stderr.write(`authorization_url: ${url}\n`);
        },
        openUrl: openInBrowser,
      },
    );
    const current = session;

    const connector = new GmailReadConnector({
      accessToken: current.token_provider,
    });
    const service = new EmailReadService({ deps, connector, inbox });
    const summary = await service.readWindow(ACTOR, {
      account_id: config.account_id,
      expected_subject: config.expected_subject,
      after_epoch_seconds: afterEpochSeconds,
      before_epoch_seconds: beforeEpochSeconds,
      max_messages: EMAIL_READ_MAX_MESSAGES,
      label_ids: [AUTHORIZED_LABEL],
    });

    const revoked = await current.revoke();
    session = undefined;
    printSummary({ ...summary, grant_revoked: revoked });
    if (!revoked) {
      process.stderr.write(REVOKE_WARNING);
    }
    return summary.stopped ? 1 : 0;
  } finally {
    if (session !== undefined) {
      const revoked = await session.revoke();
      if (!revoked) {
        process.stderr.write(REVOKE_WARNING);
      }
    }
    store.close();
  }
}

export async function main(argv: readonly string[]): Promise<number> {
  if (argv.length > 1) {
    process.stderr.write("usage: node dist/entries/r6Read.js [config.json]\n");
    return 2;
  }
  const configPath = argv[0] ?? DEFAULT_CONFIG_PATH;
  try {
    return await run(configPath);
  } catch (error) {
    process.stderr.write(`error: ${toAppError(error).code}\n`);
    return 1;
  }
}

const invokedDirectly =
  process.argv[1] !== undefined &&
  comparablePath(resolve(process.argv[1])) ===
    comparablePath(fileURLToPath(import.meta.url));

if (invokedDirectly) {
  void main(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
