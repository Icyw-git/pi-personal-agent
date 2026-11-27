/**
 * R6 SJTU IMAP 本地一次性只读入口。
 *
 * 使用方式：
 *   node dist/entries/r6Imap.js [--check] [config.json]
 *
 * 配置默认位于仓库内 `.private-data/r6/sjtu-imap.json`（被 .gitignore 忽略）。
 * 流程：读取本地配置 → 本机 TTY 隐藏输入 jAccount 密码 → EXAMINE INBOX →
 * 固定窗口读取最多 20 封 → 写入私有收集箱 → 关闭会话。
 *
 * `--check` 只校验配置、窗口和私密路径，不提示密码、不连接网络、不创建数据根，
 * 用于在输入 jAccount 密码前确认参数。
 *
 * 本入口不打印账号、主题、正文或密码；stdout 只输出计数、本地收集项 id 和
 * 连接是否关闭。密码不写入配置、日志、argv 或环境变量，也不在运行结束后保留。
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ImapFlow } from "imapflow";
import { z } from "zod";
import { DEFAULT_STORE_LIMITS, type LocalWorkbenchActor } from "../contracts/common.js";
import { AppError, toAppError } from "../contracts/errors.js";
import { EMAIL_READ_MAX_MESSAGES } from "../contracts/schemas.js";
import { InboxService } from "../application/inboxService.js";
import { EmailReadService } from "../application/emailReadService.js";
import {
  ImapReadConnector,
  type ImapClient,
} from "../adapters/imap/imapReadConnector.js";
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
import { readPasswordHidden } from "./ttyPassword.js";

export const DEFAULT_CONFIG_PATH = resolve(
  REPO_ROOT,
  ".private-data",
  "r6",
  "sjtu-imap.json",
);
const MAX_CONFIG_BYTES = 64 * 1024;
const AUTHORIZED_LABEL = "INBOX";
const SERVER_HOST = "mail.sjtu.edu.cn";
const SERVER_PORT = 993;
const CONNECT_TIMEOUT_MS = 20_000;
const SOCKET_TIMEOUT_MS = 60_000;
const MAX_MESSAGES = EMAIL_READ_MAX_MESSAGES;

const ACTOR: LocalWorkbenchActor = {
  actor_id: "r6-local-workbench",
  surface: "local_workbench",
  verified: true,
};

const PROXY_PROTOCOLS = new Set([
  "http:",
  "https:",
  "socks:",
  "socks4:",
  "socks4a:",
  "socks5:",
]);

const proxyUrlSchema = z
  .string()
  .min(1)
  .max(512)
  .refine((value) => {
    try {
      const url = new URL(value);
      return (
        PROXY_PROTOCOLS.has(url.protocol) &&
        url.hostname.length > 0 &&
        url.username === "" &&
        url.password === ""
      );
    } catch {
      return false;
    }
  }, "invalid_proxy");

export const r6ImapConfigSchema = z.strictObject({
  data_root: localPathSchema,
  account_id: accountIdSchema,
  username: addressLikeSchema,
  window_start: offsetInstantSchema,
  window_end: offsetInstantSchema,
  max_messages: z.number().int().min(1).max(MAX_MESSAGES).default(MAX_MESSAGES),
  proxy_url: proxyUrlSchema.optional(),
});

export interface R6ImapConfig {
  readonly data_root: string;
  readonly account_id: string;
  readonly username: string;
  readonly window_start: string;
  readonly window_end: string;
  readonly max_messages: number;
  readonly proxy_url?: string | undefined;
}

export function parseR6ImapConfig(raw: string): R6ImapConfig {
  let value: unknown;
  try {
    value = JSON.parse(raw) as unknown;
  } catch {
    throw new AppError("invalid_request", "配置不是有效 JSON");
  }
  const parsed = r6ImapConfigSchema.safeParse(value);
  if (!parsed.success) {
    throw new AppError("invalid_request", "配置不符合契约");
  }
  return parsed.data;
}

export function loadR6ImapConfig(configPath: string): R6ImapConfig {
  let raw: string;
  try {
    raw = readFileSync(configPath, "utf8");
  } catch {
    throw new AppError("invalid_request", "配置不可读");
  }
  if (Buffer.byteLength(raw, "utf8") > MAX_CONFIG_BYTES) {
    throw new AppError("payload_too_large", "配置超过允许大小");
  }
  return parseR6ImapConfig(raw);
}

export function windowEpochSeconds(config: R6ImapConfig): {
  afterEpochSeconds: number;
  beforeEpochSeconds: number;
} {
  const afterEpochSeconds = toEpochSeconds(config.window_start);
  const beforeEpochSeconds = toEpochSeconds(config.window_end);
  if (
    beforeEpochSeconds <= afterEpochSeconds ||
    beforeEpochSeconds - afterEpochSeconds > MAX_WINDOW_SECONDS
  ) {
    throw new AppError("invalid_request", "读取窗口无效");
  }
  return { afterEpochSeconds, beforeEpochSeconds };
}

export interface R6ImapCliArgs {
  readonly check: boolean;
  readonly configPath?: string | undefined;
}

/** 解析 `[--check] [config.json]`；不接受其他参数或重复路径。 */
export function parseR6ImapCliArgs(argv: readonly string[]): R6ImapCliArgs {
  let check = false;
  let configPath: string | undefined;
  for (const arg of argv) {
    if (arg === "--check") {
      if (check) {
        throw new AppError("invalid_request", "重复的 --check");
      }
      check = true;
      continue;
    }
    if (arg.startsWith("-")) {
      throw new AppError("invalid_request", "未知参数");
    }
    if (configPath !== undefined) {
      throw new AppError("invalid_request", "只能指定一个配置文件");
    }
    configPath = arg;
  }
  return { check, ...(configPath === undefined ? {} : { configPath }) };
}

function checkConfig(configPath: string): number {
  assertPrivateLocation(configPath);
  const config = loadR6ImapConfig(configPath);
  assertPrivateLocation(config.data_root);
  const { afterEpochSeconds, beforeEpochSeconds } = windowEpochSeconds(config);
  printSummary({
    config: "ok",
    connector: "sjtu-imap",
    window_start_epoch: afterEpochSeconds,
    window_end_epoch: beforeEpochSeconds,
    window_seconds: beforeEpochSeconds - afterEpochSeconds,
    max_messages: config.max_messages,
    egress: config.proxy_url === undefined ? "direct" : "proxy",
    password_required: true,
    network_attempted: false,
    data_root_created: false,
  });
  return 0;
}

const EXIT_NOTICE =
  "note: IMAP 没有单独的授权令牌；本工具不保存密码。停止使用即撤销本次读取；如需使旧密码失效，请在 jAccount 修改密码。\n";

export function createSjtuImapConnector(
  config: Pick<R6ImapConfig, "username" | "proxy_url">,
  password: string,
): ImapReadConnector {
  const client = new ImapFlow({
    host: SERVER_HOST,
    port: SERVER_PORT,
    secure: true,
    auth: { user: config.username, pass: password },
    clientInfo: { name: "pi-personal-agent-r6", version: "0.1.0" },
    logger: false,
    logRaw: false,
    emitLogs: false,
    disableAutoIdle: true,
    connectionTimeout: CONNECT_TIMEOUT_MS,
    greetingTimeout: CONNECT_TIMEOUT_MS,
    socketTimeout: SOCKET_TIMEOUT_MS,
    ...(config.proxy_url === undefined ? {} : { proxy: config.proxy_url }),
  });
  return new ImapReadConnector({
    client: client as unknown as ImapClient,
    username: config.username,
  });
}

async function run(configPath: string): Promise<number> {
  assertPrivateLocation(configPath);
  const config = loadR6ImapConfig(configPath);
  const dataRoot = assertPrivateLocation(config.data_root);
  const { afterEpochSeconds, beforeEpochSeconds } = windowEpochSeconds(config);

  let password = await readPasswordHidden(
    "SJTU jAccount 密码（不回显、不保存）: ",
  );

  const logger = new JsonLineSafeLogger();
  const clock = new SystemClock();
  const ids = new CryptoIdGenerator();
  let connector: ImapReadConnector | undefined;
  let store: ReturnType<typeof openPrivateDomainStore> | undefined;

  try {
    store = openPrivateDomainStore({ dataRoot, clock, logger });
    connector = createSjtuImapConnector(config, password);
    password = "";

    const deps = {
      store,
      clock,
      ids,
      logger,
      limits: DEFAULT_STORE_LIMITS,
    };
    const inbox = new InboxService(deps);
    const service = new EmailReadService({ deps, connector, inbox });
    const summary = await service.readWindow(ACTOR, {
      account_id: config.account_id,
      expected_subject: config.username,
      after_epoch_seconds: afterEpochSeconds,
      before_epoch_seconds: beforeEpochSeconds,
      max_messages: config.max_messages,
      label_ids: [AUTHORIZED_LABEL],
    });

    const closed = await connector.close();
    printSummary({
      ...summary,
      connector: "sjtu-imap",
      connection_closed: closed,
      password_stored: false,
      egress: config.proxy_url === undefined ? "direct" : "proxy",
    });
    if (!closed) {
      process.stderr.write(
        "warning: 会话未确认关闭，请关闭终端或等待服务器超时\n",
      );
    }
    process.stderr.write(EXIT_NOTICE);
    return summary.stopped ? 1 : 0;
  } finally {
    password = "";
    if (connector !== undefined) {
      await connector.close();
    }
    store?.close();
  }
}

export async function main(argv: readonly string[]): Promise<number> {
  let args: R6ImapCliArgs;
  try {
    args = parseR6ImapCliArgs(argv);
  } catch {
    process.stderr.write(
      "usage: node dist/entries/r6Imap.js [--check] [config.json]\n",
    );
    return 2;
  }
  const configPath = args.configPath ?? DEFAULT_CONFIG_PATH;
  try {
    return args.check ? checkConfig(configPath) : await run(configPath);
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
