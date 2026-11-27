import { randomUUID } from "node:crypto";
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { AppError } from "../contracts/errors.js";
import { parsePersonalAgentHostConfig, type PersonalAgentHostConfig } from "../contracts/personalAgentHost.js";
import type { SecretStore } from "../ports/secretStore.js";
import { readSjtuImapLaunchOptions, SjtuImapPasswordStore } from "./personalAgentImap.js";
import { inspectPersonalAgentReadSources } from "./personalAgentReadSourceCheck.js";
import { readPasswordHidden } from "./ttyPassword.js";

// Feishu user authorization for group history and accessible cloud documents.
const FEISHU_READ_SCOPES = [
  "offline_access",
  "im:chat:readonly",
  "im:message:readonly",
  "im:message.group_msg:get_as_user",
  "docx:document:readonly",
];

export function feishuPermissionImport(config: Pick<PersonalAgentHostConfig, "feishu_oauth">) {
  return { scopes: { tenant: [], user: config.feishu_oauth?.scopes ?? FEISHU_READ_SCOPES } };
}

export function saveFeishuLoginSettings(file: string, clientId: string, accountId: string): PersonalAgentHostConfig {
  const raw = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
  const current = parsePersonalAgentHostConfig(raw);
  const updated = {
    ...raw,
    feishu_oauth: {
      client_id: clientId,
      expected_account_id: accountId,
      scopes: current.feishu_oauth?.client_id === clientId ? current.feishu_oauth.scopes : FEISHU_READ_SCOPES,
    },
  };
  const parsed = parsePersonalAgentHostConfig(updated);
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, `${JSON.stringify(updated, null, 2)}\n`, { flag: "wx", mode: 0o600 });
    renameSync(temporary, file);
  } finally {
    rmSync(temporary, { force: true });
  }
  return parsed;
}

export async function openPersonalAgentConnectionSettings(
  file: string,
  config: PersonalAgentHostConfig,
  imapProfile: string | undefined,
  login: {
    readonly feishu: (config: PersonalAgentHostConfig) => Promise<void>;
    readonly canvas: (config: PersonalAgentHostConfig) => Promise<void>;
    readonly mailSecrets: SecretStore;
  },
): Promise<void> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new AppError("invalid_request", "请在电脑本机终端打开连接设置");
  }
  const local = inspectPersonalAgentReadSources(config, imapProfile);
  process.stdout.write(
    "\nPi 工作台 · 连接设置\n\n" +
    `1  飞书      ${local.feishu_oauth.state === "configured" ? "已配置应用，可登录" : "配置应用并登录"}\n` +
    `2  Canvas    ${local.canvas.local_enrollment === "enrolled" ? "已登记，可更新令牌" : "登记课程账号"}\n` +
    `3  交大邮箱  ${local.sjtu_imap.state === "configured" ? "已配置读取窗口" : "查看配置要求"}\n` +
    "4  飞书权限清单\n\n",
  );
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  let choice: string;
  let settings = config;
  let mail: SjtuImapPasswordStore | undefined;
  let mailAction = "";
  try {
    choice = (await terminal.question("请选择 1–4，直接回车退出：")).trim();
    if (choice === "1" && (config.feishu_oauth === undefined ||
      (await terminal.question("重新填写 App ID 和用户 Open ID？输入 y 更改，直接回车继续登录：")).trim().toLowerCase() === "y")) {
      const clientId = (await terminal.question("飞书 App ID（cli_ 开头）：")).trim();
      const accountId = (await terminal.question("同一应用下的用户 Open ID（ou_ 开头）：")).trim();
      settings = saveFeishuLoginSettings(file, clientId, accountId);
      process.stdout.write("飞书应用和账号已保存。接下来在本机隐藏输入 App Secret 并完成飞书授权。\n");
    }
    if (choice === "3" && local.sjtu_imap.state === "configured" && imapProfile !== undefined) {
      const { profile } = readSjtuImapLaunchOptions([imapProfile], config.data_root);
      mail = new SjtuImapPasswordStore(login.mailSecrets, profile);
      process.stdout.write(`邮箱读取窗口已保存，每批最多 ${profile.max_messages} 封。\n`);
      mailAction = (await terminal.question(
        "输入 s 将 jAccount 密码保存在此 Windows 账户，输入 d 移除已保存的密码；回车返回：",
      )).trim().toLowerCase();
    }
  } finally {
    terminal.close();
  }

  if (choice === "1") await login.feishu(settings);
  if (choice === "2") await login.canvas(config);
  if (choice === "4") {
    process.stdout.write(
      "在飞书开发者后台选同一个应用，进入「开发配置 → 权限管理 → 批量导入／导出」，将以下内容粘贴到导入框。\n" +
      `${JSON.stringify(feishuPermissionImport(config), null, 2)}\n`,
    );
  }
  if (choice === "3" && mail === undefined) {
    process.stdout.write("请先准备与本工作台使用同一数据目录的 SJTU IMAP 配置文件。\n");
  }
  if (mailAction === "s" && mail !== undefined) {
    await mail.verifyAndSave(await readPasswordHidden("SJTU jAccount 密码（隐藏输入）："));
    process.stdout.write("登录已核验并保存。以后启动工作台可复用。\n");
  }
  if (mailAction === "d" && mail !== undefined) {
    await mail.remove();
    process.stdout.write("此 Windows 账户已移除保存的邮箱密码。\n");
  }
}
