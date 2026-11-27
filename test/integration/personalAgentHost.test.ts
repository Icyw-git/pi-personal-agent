import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { PassThrough } from "node:stream";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from "@earendil-works/pi-ai/compat";
import { expect, it, vi } from "vitest";
import { SJTU_IMAP_CONNECTOR_ID } from "../../src/adapters/imap/imapReadConnector.js";
import { SMTP_SJTU_MANIFEST } from "../../src/adapters/smtp/smtpSendConnector.js";
import { AccountService } from "../../src/application/accountService.js";
import { EmailReadService, renderEmailContent } from "../../src/application/emailReadService.js";
import { InboxService } from "../../src/application/inboxService.js";
import { DEFAULT_STORE_LIMITS } from "../../src/contracts/common.js";
import type { MobileAgentRequestView } from "../../src/contracts/mobile.js";
import { MOBILE_CSRF_HEADER } from "../../src/contracts/mobileHttp.js";
import {
  createPersonalAgentHost,
  disconnectConfiguredFeishuOAuth,
  readConfiguredFeishuOAuth,
  readFeishuLaunchOptions,
  splitFeishuOAuthFlag,
} from "../../src/entries/personalAgentHost.js";
import { readSmtpPlanScope } from "../../src/entries/personalAgentSmtp.js";
import { FeishuOAuthVault } from "../../src/adapters/feishu/feishuOAuthVault.js";
import { parsePersonalAgentHostConfig } from "../../src/contracts/personalAgentHost.js";
import { openPrivateDomainStore } from "../../src/infrastructure/sqlite/domainStore.js";
import { CryptoIdGenerator } from "../../src/infrastructure/cryptoIds.js";
import { SystemClock } from "../../src/infrastructure/systemClock.js";
import { NullSafeLogger } from "../../src/ports/logger.js";
import type { SecretStore } from "../../src/ports/secretStore.js";

const ORIGIN = "https://workbench.example.test:8443";
const PEER = {
  node_id: "PERSONAL-AGENT-PHONE",
  user_id: "7201",
};
const FEISHU_ACCOUNT_ID = "ou_personal_agent_synthetic";
const FEISHU_DOCUMENT_ID = "doxcn1234567890123456789012";
const FEISHU_DOCUMENT_URL =
  `https://tenant.feishu.cn/docx/${FEISHU_DOCUMENT_ID}`;
const FEISHU_TOKEN = "u-host-synthetic-feishu-token-canary".repeat(48);
const FEISHU_RESOURCE_TOKEN = "t-host-synthetic-feishu-tenant-token-canary";
const FEISHU_OAUTH_CLIENT_ID = "cli_synthetic_oauth_host";
const FEISHU_OAUTH_CLIENT_SECRET = "synthetic-oauth-app-secret-canary";
const FEISHU_START = "2026-11-19T00:00:00.000Z";
const FEISHU_END = "2026-11-20T00:00:00.000Z";
const FEISHU_MESSAGE_TIME = String(
  Date.parse("2026-11-19T01:00:00.000Z"),
);
const MAIL_ACTOR = { actor_id: "local-mail-import", surface: "local_workbench", verified: true } as const;
const MAIL_FROM = "sender@example.test";
const MAIL_SUBJECT = "合成项目邮件 <交付>";
const MAIL_BODY = "周五提交材料，正文保留纯文本。";
const MAIL_REMOTE_ID = "remote-mail-id-canary";
const MAIL_ACCOUNT_ID = "sjtu-synthetic-read";
const MAIL_READER = "reader@example.test";
const MAIL_ATTACHMENT_TEXT = "合成交付清单\n甲、确认稿件\n乙、归档";
const MAIL_ATTACHMENT = Buffer.from(MAIL_ATTACHMENT_TEXT);
const MAIL_ATTACHMENT_REF = "mail-attachment-canary";
const FEISHU_REPLY_BODY = "周五下午可以，我会提交合成项目说明。";

class MemorySecretStore implements SecretStore {
  readonly values = new Map<string, string>();

  async set(target: string, secret: string): Promise<void> {
    this.values.set(target, secret);
  }

  async get(target: string): Promise<string | null> {
    return this.values.get(target) ?? null;
  }

  async delete(target: string): Promise<boolean> {
    return this.values.delete(target);
  }
}

function syntheticMailConnector() {
  return {
    connector_id: SJTU_IMAP_CONNECTOR_ID,
    async readSubject() { return { email_address: MAIL_READER }; },
    async listWindow() {
      return { messages: [{ remote_message_id: MAIL_REMOTE_ID, thread_id: "" }], has_more: false };
    },
    async readMessage() {
      return {
        remote_message_id: MAIL_REMOTE_ID, thread_id: "", from: MAIL_FROM,
        rfc_message_id: "<synthetic-handoff@example.test>",
        observed_at: FEISHU_START, subject: MAIL_SUBJECT, text_plain: MAIL_BODY,
        html_only: false, body_not_inlined: false, attachments: [{
          file_name: "项目材料.txt", content_type: "application/octet-stream",
          size_bytes: 12, source_ref: MAIL_ATTACHMENT_REF,
        }],
      };
    },
  };
}

async function importSyntheticMail(dataRoot: string, clock: SystemClock) {
  const logger = new NullSafeLogger();
  const store = openPrivateDomainStore({ dataRoot, clock, logger });
  try {
    const deps = { store, clock, logger, ids: new CryptoIdGenerator(), limits: DEFAULT_STORE_LIMITS };
    const accounts = new AccountService(deps, SMTP_SJTU_MANIFEST.connector_id);
    for (const [accountId, subject] of [[MAIL_ACCOUNT_ID, MAIL_READER], ["other-smtp", "other@example.test"]]) {
      accounts.connectDeclaredEmail(MAIL_ACTOR, {
        account_id: accountId, subject, connector_id: SMTP_SJTU_MANIFEST.connector_id,
        confirmation: "CONFIRM_MY_ACCOUNT",
      });
    }
    const inbox = new InboxService(deps);
    const outsideTime = "2026-11-18T00:00:00.000Z";
    const outside = inbox.captureExternal(MAIL_ACTOR, {
      request_id: "older-synthetic-imap-mail", account_id: MAIL_ACCOUNT_ID,
      source_kind: "email", source_id: "older-synthetic-mail", content_revision: 1,
      observed_at: outsideTime,
      content: renderEmailContent({
        ...await syntheticMailConnector().readMessage(), remote_message_id: "older-synthetic-mail",
        observed_at: outsideTime, subject: "旧邮件", text_plain: "此前已导入。",
      }),
    });
    const importer = new EmailReadService({
      deps,
      inbox,
      connector: syntheticMailConnector(),
    });
    const imported = await importer.readWindow(MAIL_ACTOR, {
      account_id: MAIL_ACCOUNT_ID, expected_subject: MAIL_READER,
      after_epoch_seconds: Date.parse(FEISHU_START) / 1000,
      before_epoch_seconds: Date.parse(FEISHU_END) / 1000,
      max_messages: 1, label_ids: ["INBOX"],
    });
    expect(imported).toMatchObject({ imported: 1, stopped: false });
    return { mailId: imported.inbox_item_ids[0]!, outside };
  } finally {
    store.close();
  }
}

it("combines the two opt-in read sources without accepting conflicting modes", () => {
  const imap = ["--sjtu-imap-read", "imap-profile.json"];
  expect(splitFeishuOAuthFlag(imap)).toEqual({ useOAuth: false, sourceArgs: imap });
  expect(splitFeishuOAuthFlag(["--feishu-oauth"])).toEqual({ useOAuth: true, sourceArgs: [] });
  for (const args of [["--feishu-oauth", ...imap], [...imap, "--feishu-oauth"]]) {
    expect(splitFeishuOAuthFlag(args)).toEqual({ useOAuth: true, sourceArgs: imap });
  }
  for (const args of [
    ["--feishu-oauth", "--sjtu-imap-read"],
    ["--feishu-oauth", "--feishu-oauth"],
    ["--feishu-oauth", "--feishu-read-only", "ou_synthetic"],
    ["--feishu-oauth", "--smtp-acceptance", "synthetic-scope.json"],
    ["--feishu-oauth", "--smtp-preview", ...imap],
  ]) {
    expect(() => splitFeishuOAuthFlag(args)).toThrow("飞书 OAuth");
  }
});

it("authorizes configured Feishu OAuth without storing the app secret", async () => {
  const root = mkdtempSync(join(tmpdir(), "pi-feishu-oauth-config-"));
  try {
    const config = parsePersonalAgentHostConfig({
      data_root: join(root, "data"),
      mobile: {
        origin: ORIGIN,
        rp_id: "workbench.example.test",
        bind_host: "100.70.1.10",
        port: 8443,
        cert_path: join(root, "cert.pem"),
        key_path: join(root, "key.pem"),
      },
      tailscale: {
        executable: join(root, "tailscale.exe"),
        peer: PEER,
      },
      feishu_oauth: {
        client_id: FEISHU_OAUTH_CLIENT_ID,
        expected_account_id: FEISHU_ACCOUNT_ID,
        scopes: ["offline_access", "im:message:readonly"],
      },
      pi: {
        public: {
          profile_id: "personal-public",
          provider: "personal-cloud",
          model: "personal-cloud-model",
          cwd: join(root, "public-cwd"),
          agent_dir: join(root, "public-agent"),
          session_dir: join(root, "public-sessions"),
          auth_path: join(root, "public-auth.json"),
          models_path: null,
          tool_profile: "chat-only",
        },
        private: {
          profile_id: "personal-private",
          provider: "personal-local",
          model: "personal-local-model",
          cwd: join(root, "private-cwd"),
          agent_dir: join(root, "private-agent"),
          auth_path: join(root, "private-auth.json"),
          models_path: null,
        },
      },
    });
    expect(JSON.stringify(config)).not.toContain(FEISHU_OAUTH_CLIENT_SECRET);
    expect(() => parsePersonalAgentHostConfig({
      ...config,
      feishu_oauth: {
        ...config.feishu_oauth,
        scopes: ["im:message:readonly"],
      },
    })).toThrow();

    const secrets = new MemorySecretStore();
    const vault = new FeishuOAuthVault(secrets);
    const terminalOutput: string[] = [];
    let authUrl = "";
    let resolveAuthUrl: ((url: string) => void) | undefined;
    const authReady = new Promise<string>((resolve) => {
      resolveAuthUrl = resolve;
    });
    const fetchImpl = async (input: string, init?: RequestInit) => {
      const url = new URL(input);
      if (url.pathname === "/oauth/v3/token") {
        expect(new URLSearchParams(String(init?.body)).get("client_secret")).toBe(
          FEISHU_OAUTH_CLIENT_SECRET,
        );
        return Response.json({
          code: 0,
          access_token: "synthetic-oauth-access",
          expires_in: 7_200,
          refresh_token: "synthetic-oauth-refresh",
          token_type: "Bearer",
          scope: "im:message:readonly",
        });
      }
      if (url.pathname === "/open-apis/authen/v1/user_info") {
        return Response.json({
          code: 0,
          data: { open_id: FEISHU_ACCOUNT_ID },
        });
      }
      return Response.json({ error: "unexpected" }, { status: 500 });
    };
    const authorization = readConfiguredFeishuOAuth(
      config,
      {
        input: Object.assign(new PassThrough(), { isTTY: true }),
        output: { write: (line: string) => terminalOutput.push(line) },
        readSecret: async (_input, output) => {
          output.write("飞书应用 App Secret（隐藏输入，按回车继续）：");
          return FEISHU_OAUTH_CLIENT_SECRET;
        },
      },
      {
        onAuthUrl: (url) => {
          authUrl = url;
          resolveAuthUrl?.(url);
        },
        openUrl: async () => undefined,
        fetchImpl,
        vault,
      },
    );
    authUrl = await authReady;
    const redirectUri = new URL(authUrl).searchParams.get("redirect_uri");
    expect(redirectUri).toBe("http://127.0.0.1:18766");
    if (redirectUri === null) throw new Error("missing OAuth redirect");
    await fetch(`${redirectUri}?code=synthetic-code&state=${
      new URL(authUrl).searchParams.get("state")
    }`);
    const feishu = await authorization;
    if (feishu === undefined) throw new Error("missing OAuth options");
    expect(await feishu.oauth?.accessToken()).toBe("synthetic-oauth-access");
    expect(terminalOutput.join("")).toContain("飞书应用 App Secret");
    expect(terminalOutput.join("")).not.toContain(FEISHU_OAUTH_CLIENT_SECRET);
    expect([...secrets.values.keys()].join("\n")).not.toContain(
      FEISHU_OAUTH_CLIENT_ID,
    );
    expect([...secrets.values.keys()].join("\n")).not.toContain(
      FEISHU_ACCOUNT_ID,
    );
    expect([...secrets.values.values()].join("\n")).toContain(
      "synthetic-oauth-refresh",
    );

    const restored = await readConfiguredFeishuOAuth(
      config,
      {
        input: Object.assign(new PassThrough(), { isTTY: true }),
        output: { write: () => undefined },
        readSecret: async () => {
          throw new Error("saved Feishu OAuth should not prompt again");
        },
      },
      { fetchImpl, vault },
    );
    expect(await restored?.oauth?.accessToken()).toBe("synthetic-oauth-access");

    const currentSnapshot = await vault.loadSession(FEISHU_OAUTH_CLIENT_ID, FEISHU_ACCOUNT_ID);
    if (currentSnapshot === null) throw new Error("missing persisted OAuth session");
    await vault.saveSession({
      ...currentSnapshot,
      expires_at: "2000-01-01T00:00:00.000Z",
      refresh_token_expires_at: "2000-01-02T00:00:00.000Z",
    });
    const prompted = new Error("fresh OAuth authorization reached");
    const expiredFetch = vi.fn(fetchImpl);
    await expect(readConfiguredFeishuOAuth(config, {
      input: Object.assign(new PassThrough(), { isTTY: true }),
      output: { write: () => undefined },
      readSecret: async () => { throw new Error("saved app secret was not reused"); },
    }, {
      fetchImpl: expiredFetch,
      vault,
      onAuthUrl: () => { throw prompted; },
    })).rejects.toBe(prompted);
    expect(expiredFetch).not.toHaveBeenCalled();
    expect(await vault.loadSession(FEISHU_OAUTH_CLIENT_ID, FEISHU_ACCOUNT_ID)).toBeNull();

    await vault.saveSession(currentSnapshot);

    await expect(disconnectConfiguredFeishuOAuth(config, {
      fetchImpl,
      vault,
    })).resolves.toEqual({ cleared: true });
    expect(secrets.values.size).toBe(0);

    await vault.saveAppSecret(FEISHU_OAUTH_CLIENT_ID, FEISHU_OAUTH_CLIENT_SECRET);
    await vault.saveSession({
      client_id: FEISHU_OAUTH_CLIENT_ID,
      account_id: FEISHU_ACCOUNT_ID,
      access_token: "synthetic-stale-access",
      refresh_token: "synthetic-stale-refresh",
      expires_at: FEISHU_START,
      granted_scopes: ["offline_access", "im:message:readonly"],
    });
    await expect(disconnectConfiguredFeishuOAuth(config, {
      fetchImpl: async () => {
        throw new Error("synthetic network failure");
      },
      vault,
    })).resolves.toEqual({ cleared: true });
    expect(secrets.values.size).toBe(0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("finds saved mail in private Pi and keeps its source link across host restart", async () => {
  const root = mkdtempSync(join(tmpdir(), "pi-personal-agent-host-"));
  const clock = new SystemClock();
  try {
    const publicRuntime = await ModelRuntime.create({
      authPath: join(root, "public-auth.json"),
      modelsPath: null,
      refreshOnCreate: false,
    });
    const privateRuntime = await ModelRuntime.create({
      authPath: join(root, "private-auth.json"),
      modelsPath: null,
      refreshOnCreate: false,
    });
    const cloud = fauxProvider({
      api: "faux-cloud",
      provider: "personal-cloud",
      models: [{ id: "personal-cloud-model" }],
    });
    const local = fauxProvider({
      api: "faux-local",
      provider: "personal-local",
      models: [{ id: "personal-local-model" }],
    });
    publicRuntime.registerNativeProvider(cloud.provider);
    privateRuntime.registerNativeProvider(local.provider);
    const toolResults: string[] = [];
    local.setResponses([
      fauxAssistantMessage([
        fauxToolCall("search_private_workspace", { query: "周五提交材料" }, { id: "mail-search" }),
        fauxToolCall(
          "get_personal_agent_capabilities",
          { include_unavailable: true },
          { id: "personal-capabilities" },
        ),
        fauxToolCall(
          "get_private_proposals",
          { time_bucket: "today" },
          { id: "private-proposals" },
        ),
      ], { stopReason: "toolUse" }),
      (context) => {
        for (const message of context.messages) {
          if (message.role !== "toolResult") continue;
          for (const part of message.content) {
            if (part.type === "text" && !toolResults.includes(part.text)) {
              toolResults.push(part.text);
            }
          }
        }
        return fauxAssistantMessage("PERSONAL-AGENT-RESPONSE");
      },
      fauxAssistantMessage([
        fauxToolCall(
          "search_feishu_group_messages",
          {
            query: "群聊合成正文",
            groups: ["合成项目群"],
            start_at: FEISHU_START,
            end_at: FEISHU_END,
          },
          { id: "reply-source-search" },
        ),
      ], { stopReason: "toolUse" }),
      (context) => {
        const latestResult = context.messages
          .filter((message) => message.role === "toolResult")
          .at(-1);
        if (latestResult === undefined) {
          throw new Error("missing Feishu reply search result");
        }
        const text = latestResult.content
          .flatMap((part) => part.type === "text" ? [part.text] : [])
          .join("\n");
        if (!toolResults.includes(text)) toolResults.push(text);
        const search = JSON.parse(text) as {
          readonly range: {
            readonly start_at: string;
            readonly end_at: string;
          };
          readonly results: readonly {
            readonly group_id: string;
            readonly message_id: string;
            readonly sent_at: string;
            readonly content_digest: string;
          }[];
        };
        const source = search.results[0];
        if (source === undefined) {
          throw new Error("missing synthetic Feishu reply source");
        }
        return fauxAssistantMessage([
          fauxToolCall(
            "prepare_private_feishu_reply",
            {
              conversation_id: source.group_id,
              message_id: source.message_id,
              start_at: search.range.start_at,
              end_at: search.range.end_at,
              expected_sent_at: source.sent_at,
              expected_content_digest: source.content_digest,
              body: FEISHU_REPLY_BODY,
            },
            { id: "feishu-reply-preview" },
          ),
        ], { stopReason: "toolUse" });
      },
      (context) => {
        for (const message of context.messages) {
          if (message.role !== "toolResult") continue;
          for (const part of message.content) {
            if (part.type === "text" && !toolResults.includes(part.text)) {
              toolResults.push(part.text);
            }
          }
        }
        return fauxAssistantMessage("PERSONAL-AGENT-REPLY-RESPONSE");
      },
    ]);

    const config = {
      data_root: join(root, "data"),
      mobile: {
        origin: ORIGIN,
        rp_id: "workbench.example.test",
        bind_host: "100.70.1.10",
        port: 8443,
        cert_path: resolve(root, "cert.pem"),
        key_path: resolve(root, "key.pem"),
      },
      tailscale: {
        executable: resolve(root, "tailscale.exe"),
        peer: PEER,
        device_label: "Huawei phone",
      },
      pi: {
        public: {
          profile_id: "personal-public",
          provider: "personal-cloud",
          model: "personal-cloud-model",
          cwd: join(root, "public-cwd"),
          agent_dir: join(root, "public-agent"),
          session_dir: join(root, "public-sessions"),
          auth_path: join(root, "public-auth.json"),
          models_path: null,
          tool_profile: "chat-only" as const,
        },
        private: {
          profile_id: "personal-private",
          provider: "personal-local",
          model: "personal-local-model",
          cwd: join(root, "private-cwd"),
          agent_dir: join(root, "private-agent"),
          auth_path: join(root, "private-auth.json"),
          models_path: null,
        },
      },
    };
    const { mailId, outside } = await importSyntheticMail(config.data_root, clock);
    const mailPath = `/mobile/inbox/${mailId}/page`;
    const feishuPaths: string[] = [];
    const options = {
      clock,
      logger: new NullSafeLogger(),
      runtimes: { public: publicRuntime, private: privateRuntime },
      feishu: {
        expected_account_id: FEISHU_ACCOUNT_ID,
        access_token: () => FEISHU_TOKEN,
        message_reply: true,
        fetchImpl: async (input: string, init?: RequestInit) => {
          expect(init?.method).toBe("GET");
          const authorization = new Headers(init?.headers).get("authorization");
          expect(authorization === `Bearer ${FEISHU_TOKEN}`).toBe(true);
          const url = new URL(input);
          feishuPaths.push(url.pathname);
          if (url.pathname === "/open-apis/authen/v1/user_info") {
            return Response.json({
              code: 0,
              data: {
                open_id: FEISHU_ACCOUNT_ID,
                name: "合成飞书账户",
              },
            });
          }
          if (
            url.pathname ===
              `/open-apis/docx/v1/documents/${FEISHU_DOCUMENT_ID}`
          ) {
            return Response.json({
              code: 0,
              data: {
                document: {
                  document_id: FEISHU_DOCUMENT_ID,
                  revision_id: 3,
                  title: "GATE-04 宿主合成文档",
                },
              },
            });
          }
          if (
            url.pathname ===
              `/open-apis/docx/v1/documents/${FEISHU_DOCUMENT_ID}/raw_content`
          ) {
            return Response.json({
              code: 0,
              data: { content: "从宿主入口读取的合成正文" },
            });
          }
          if (url.pathname === "/open-apis/im/v1/chats") {
            return Response.json({
              code: 0,
              data: {
                items: [{
                  chat_id: "oc_synthetic_group",
                  name: "合成项目群",
                  chat_mode: "group",
                }],
                has_more: false,
              },
            });
          }
          if (url.pathname === "/open-apis/im/v1/chats/oc_synthetic_group") {
            return Response.json({
              code: 0,
              data: {
                chat_id: "oc_synthetic_group",
                name: "合成项目群",
                chat_mode: "group",
              },
            });
          }
          if (url.pathname === "/open-apis/im/v1/messages") {
            return Response.json({
              code: 0,
              data: {
                items: [{
                  message_id: "om_synthetic_group",
                  chat_id: "oc_synthetic_group",
                  msg_type: "text",
                  create_time: FEISHU_MESSAGE_TIME,
                  deleted: false,
                  sender: { sender_type: "user" },
                  body: {
                    content: JSON.stringify({ text: "群聊合成正文" }),
                  },
                }],
                has_more: false,
              },
            });
          }
          if (url.pathname === "/open-apis/im/v1/messages/om_synthetic_group") {
            return Response.json({
              code: 0,
              data: {
                items: [{
                  message_id: "om_synthetic_group",
                  chat_id: "oc_synthetic_group",
                  msg_type: "text",
                  create_time: FEISHU_MESSAGE_TIME,
                  deleted: false,
                  sender: { sender_type: "user" },
                  body: {
                    content: JSON.stringify({ text: "群聊合成正文" }),
                  },
                }],
              },
            });
          }
          return Response.json({ code: 230027, data: null });
        },
      },
    };

    const first = await createPersonalAgentHost(config, options);
    let requestId: string;
    let replyRequestId: string;
    let replyArtifactHref = "";
    try {
      const login = await first.handle(
        new Request(`${ORIGIN}/mobile/tailscale/session`, {
          method: "POST",
          headers: { origin: ORIGIN },
        }),
        PEER,
      );
      expect(login.status).toBe(200);
      const cookie = login.headers.get("set-cookie")?.split(";", 1)[0];
      if (cookie === undefined) throw new Error("missing mobile session cookie");

      const home = await first.handle(
        new Request(`${ORIGIN}/mobile`, { headers: { cookie } }),
        PEER,
      );
      const homeHtml = await home.text();
      expect(homeHtml).toContain("开始对话");
      expect(homeHtml).toContain("读取云文档");
      expect(homeHtml).toContain("读取群聊");
      const csrf = homeHtml.match(/name="pi-csrf" content="([^"]+)"/u)?.[1];
      if (csrf === undefined) throw new Error("missing mobile CSRF token");

      const documentRead = await first.handle(
        new Request(`${ORIGIN}/mobile/documents/read`, {
          method: "POST",
          headers: {
            cookie,
            origin: ORIGIN,
            "content-type": "application/json",
            [MOBILE_CSRF_HEADER]: csrf,
          },
          body: JSON.stringify({ url: FEISHU_DOCUMENT_URL }),
        }),
        PEER,
      );
      expect(documentRead.status).toBe(200);
      expect(await documentRead.json()).toMatchObject({
        preview: {
          provider: "飞书云文档",
          account_label: "合成飞书账户",
          document_id: FEISHU_DOCUMENT_ID,
          title: "GATE-04 宿主合成文档",
          content: "从宿主入口读取的合成正文",
          revision: 3,
        },
      });

      const conversationList = await first.handle(
        new Request(`${ORIGIN}/mobile/conversations/available`, {
          headers: { cookie },
        }),
        PEER,
      );
      expect(await conversationList.json()).toMatchObject({
        provider: "飞书聊天",
        account_label: "合成飞书账户",
        conversations: [{
          conversation_id: "oc_synthetic_group",
          title: "合成项目群",
          kind: "group",
        }],
      });

      const conversationRead = await first.handle(
        new Request(`${ORIGIN}/mobile/conversations/read`, {
          method: "POST",
          headers: {
            cookie,
            origin: ORIGIN,
            "content-type": "application/json",
            [MOBILE_CSRF_HEADER]: csrf,
          },
          body: JSON.stringify({
            conversation_id: "oc_synthetic_group",
            start_at: FEISHU_START,
            end_at: FEISHU_END,
            limit: 20,
          }),
        }),
        PEER,
      );
      const conversationPage = await conversationRead.json() as {
        readonly page: {
          readonly messages: readonly Record<string, unknown>[];
        };
      };
      expect(conversationPage).toMatchObject({
        page: {
          provider: "飞书聊天",
          conversation_id: "oc_synthetic_group",
          title: "合成项目群",
          kind: "group",
          messages: [{
            message_id: "om_synthetic_group",
            sender_label: "飞书用户",
            content: "群聊合成正文",
          }],
        },
      });
      const original = conversationPage.page.messages[0]!;
      const conversationsPage = await first.handle(
        new Request(`${ORIGIN}/mobile/conversations/page`, {
          headers: { cookie },
        }),
        PEER,
      );
      expect(await conversationsPage.text()).toContain(
        'name="pi-conversation-reply" content="1"',
      );
      const replyPlan = await first.handle(
        new Request(`${ORIGIN}/mobile/conversations/reply`, {
          method: "POST",
          headers: {
            cookie,
            origin: ORIGIN,
            "content-type": "application/json",
            [MOBILE_CSRF_HEADER]: csrf,
          },
          body: JSON.stringify({
            conversation_id: "oc_synthetic_group",
            message_id: "om_synthetic_group",
            start_at: FEISHU_START,
            end_at: FEISHU_END,
            expected_sent_at: original.sent_at,
            expected_content_digest: original.content_digest,
            body: "宿主合成群聊回复",
            expires_in_ms: 600_000,
          }),
        }),
        PEER,
      );
      expect(replyPlan.status).toBe(200);
      expect(await replyPlan.json()).toMatchObject({
        plan: { revision: 1 },
      });
      expect(feishuPaths.every((path) => !path.includes("/send"))).toBe(true);
      expect(feishuPaths.some((path) => path.endsWith("/reply"))).toBe(false);

      const form = await first.handle(
        new Request(`${ORIGIN}/mobile/agent/page`, { headers: { cookie } }),
        PEER,
      );
      const formHtml = await form.text();
      requestId = formHtml.match(
        /id="pi-agent-request-id" type="hidden" value="([^"]+)"/u,
      )?.[1] ?? "";
      expect(requestId).not.toBe("");

      const submitted = await first.handle(
        new Request(`${ORIGIN}/mobile/agent`, {
          method: "POST",
          headers: {
            cookie,
            origin: ORIGIN,
            "content-type": "application/json",
            [MOBILE_CSRF_HEADER]: csrf,
          },
          body: JSON.stringify({
            request_id: requestId,
            input: "找一下已收集的邮件，哪封提到周五提交材料？",
          }),
        }),
        PEER,
      );
      expect(submitted.status).toBe(200);
      await expect.poll(async () => {
        const response = await first.handle(
          new Request(`${ORIGIN}/mobile/agent/${requestId}`, {
            headers: { cookie },
          }),
          PEER,
        );
        return response.clone().json();
      }).toMatchObject({
        request: {
          request_id: requestId,
          state: "settled",
          response: "PERSONAL-AGENT-RESPONSE",
          artifacts: [{ kind: "email_source", href: mailPath, link_state: "current" }],
        },
      });
      expect(toolResults).toHaveLength(3);
      const searchResult = toolResults.find((text) =>
        text.includes('"source_kind":"email"')
      );
      const capabilitiesResult = toolResults.find((text) =>
        text.includes('"availability_scope":"host_assembly"')
      );
      const proposalsResult = toolResults.find((text) =>
        text.includes('"approval_effect":"prepare_only"')
      );
      if (
        searchResult === undefined ||
        capabilitiesResult === undefined ||
        proposalsResult === undefined
      ) {
        throw new Error("missing private tool results");
      }
      expect(JSON.parse(searchResult)).toMatchObject({
        results: [{ source_kind: "email", text: expect.stringContaining(MAIL_BODY) }],
      });
      expect(searchResult).not.toContain(mailId);
      expect(searchResult).not.toContain(MAIL_REMOTE_ID);
      expect(JSON.parse(capabilitiesResult)).toMatchObject({
        live_probe: false,
        external_effects: "none",
        capabilities: expect.arrayContaining([
          expect.objectContaining({
            id: "private_conversation",
            status: "available",
          }),
          expect.objectContaining({
            id: "feishu_group_read",
            status: "available",
          }),
          expect.objectContaining({
            id: "feishu_document_read",
            status: "available",
          }),
          expect.objectContaining({
            id: "feishu_message_reply",
            status: "available",
          }),
          expect.objectContaining({
            id: "feishu_message_send",
            status: "not_configured",
          }),
        ]),
      });
      expect(capabilitiesResult).not.toContain(FEISHU_TOKEN);
      expect(capabilitiesResult).not.toContain(FEISHU_ACCOUNT_ID);
      expect(JSON.parse(proposalsResult)).toMatchObject({
        available_total: 0,
        returned: 0,
        approval_effect: "prepare_only",
        external_effects: "none",
        proposals: [],
      });
      const replyForm = await first.handle(
        new Request(`${ORIGIN}/mobile/agent/page`, { headers: { cookie } }),
        PEER,
      );
      const replyFormHtml = await replyForm.text();
      replyRequestId = replyFormHtml.match(
        /id="pi-agent-request-id" type="hidden" value="([^"]+)"/u,
      )?.[1] ?? "";
      expect(replyRequestId).not.toBe("");
      const replySubmitted = await first.handle(
        new Request(`${ORIGIN}/mobile/agent`, {
          method: "POST",
          headers: {
            cookie,
            origin: ORIGIN,
            "content-type": "application/json",
            [MOBILE_CSRF_HEADER]: csrf,
          },
          body: JSON.stringify({
            request_id: replyRequestId,
            input: "找到合成项目群那条群聊消息，并帮我准备一条回复预览。",
          }),
        }),
        PEER,
      );
      expect(replySubmitted.status).toBe(200);
      let replyRequest: {
        readonly request: {
          readonly request_id: string;
          readonly state: string;
          readonly response?: string | undefined;
          readonly artifacts: readonly {
            readonly kind: string;
            readonly ledger?: string | undefined;
            readonly revision: number;
            readonly label: string;
            readonly href: string;
            readonly link_state: string;
          }[];
        };
      } | undefined;
      await expect.poll(async () => {
        const response = await first.handle(
          new Request(`${ORIGIN}/mobile/agent/${replyRequestId}`, {
            headers: { cookie },
          }),
          PEER,
        );
        const body = await response.json() as NonNullable<typeof replyRequest>;
        if (body.request.state === "settled") replyRequest = body;
        return body.request.state;
      }).toBe("settled");
      expect(replyRequest).toMatchObject({
        request: {
          request_id: replyRequestId,
          state: "settled",
          response: "PERSONAL-AGENT-REPLY-RESPONSE",
          artifacts: [{
            kind: "action_preview",
            ledger: "message_send",
            revision: 1,
            label: `消息行动：${FEISHU_REPLY_BODY}`,
            link_state: "current",
          }],
        },
      });
      const replyArtifact = replyRequest!.request.artifacts[0]!;
      expect(replyArtifact.href).toMatch(
        /^\/mobile\/message\/plans\/plan_[^/]+\/page$/u,
      );
      replyArtifactHref = replyArtifact.href;
      const replyRequestPage = await first.handle(
        new Request(`${ORIGIN}/mobile/agent/${replyRequestId}/page`, {
          headers: { cookie },
        }),
        PEER,
      );
      const replyRequestHtml = await replyRequestPage.text();
      expect(replyRequestHtml).toContain("<h2>本次结果</h2>");
      expect(replyRequestHtml).toContain(`href="${replyArtifact.href}"`);
      const replyPreviewPage = await first.handle(
        new Request(`${ORIGIN}${replyArtifact.href}`, {
          headers: { cookie },
        }),
        PEER,
      );
      const replyPreviewHtml = await replyPreviewPage.text();
      expect(replyPreviewHtml).toContain(FEISHU_REPLY_BODY);
      expect(replyPreviewHtml).toContain("回复一条原消息");
      expect(replyPreviewHtml).toContain("原消息 om_synthetic_group");
      expect(replyPreviewHtml).toContain("批准方案");
      expect(feishuPaths.every((path) => !path.includes("/send"))).toBe(true);
      expect(feishuPaths.some((path) => path.endsWith("/reply"))).toBe(false);
      expect(toolResults).toHaveLength(5);
      const replySearchResult = toolResults.find((text) =>
        text.includes('"message_id":"om_synthetic_group"')
      );
      const replyPreviewResult = toolResults.find((text) =>
        text.includes('"kind":"message_reply"')
      );
      if (
        replySearchResult === undefined ||
        replyPreviewResult === undefined
      ) {
        throw new Error("missing reply tool results");
      }
      expect(JSON.parse(replySearchResult)).toMatchObject({
        results: [{
          group_id: "oc_synthetic_group",
          message_id: "om_synthetic_group",
          content_digest: expect.stringMatching(/^[a-f0-9]{64}$/u),
        }],
      });
      expect(JSON.parse(replyPreviewResult)).toEqual({
        status: "approval_preview_created",
        kind: "message_reply",
        state: "awaiting_approval",
        message: "已准备群消息回复预览，尚未批准或发送。",
        open_path: "/mobile/agent/page",
        approval_calls: 0,
        dispatch_calls: 0,
        remote_effects: "none",
      });
      expect(replyPreviewResult).not.toContain(FEISHU_REPLY_BODY);
      expect(local.state.callCount).toBe(5);
      expect(cloud.state.callCount).toBe(0);
    } finally {
      await first.close();
    }

    const terminalInput = Object.assign(new PassThrough(), { isTTY: true });
    const terminalOutput: string[] = [];
    const terminal = {
      input: terminalInput,
      output: { write: (line: string) => terminalOutput.push(line) },
    };
    expect(await readFeishuLaunchOptions([], terminal)).toBeUndefined();
    await expect(
      readFeishuLaunchOptions(["--feishu-read-only", "wrong-id"], terminal),
    ).rejects.toThrow("Expected --feishu-read-only <open_id>");
    expect(terminalOutput).toEqual([]);
    const launchOptions = readFeishuLaunchOptions(
      ["--feishu-read-only", FEISHU_ACCOUNT_ID],
      terminal,
    );
    terminalInput.write(Buffer.from(`${FEISHU_TOKEN}\r`));
    await new Promise<void>((resolve) => setImmediate(resolve));
    terminalInput.end(Buffer.from(`${FEISHU_RESOURCE_TOKEN}\r`));
    const feishu = await launchOptions;
    if (feishu === undefined) throw new Error("missing Feishu read-only options");
    expect(await feishu.resource_access_token?.()).toBe(FEISHU_RESOURCE_TOKEN);
    expect(terminalOutput.join("")).toBe(
      "飞书用户访问凭据（隐藏输入，按回车继续）：\n" +
      "飞书应用 tenant access token（可选，用于读取消息图片和文件；直接回车跳过）：\n",
    );
    expect(terminalOutput.join("")).not.toContain(FEISHU_RESOURCE_TOKEN);
    let attachmentReads = 0;
    let imapCloses = 0;
    const second = await createPersonalAgentHost(config, {
      ...options,
      smtpPreview: true,
      feishu: { ...feishu, fetchImpl: options.feishu.fetchImpl },
      sjtuImapRead: {
        profile: {
          data_root: config.data_root, account_id: MAIL_ACCOUNT_ID, username: MAIL_READER,
          window_start: FEISHU_START, window_end: FEISHU_END, max_messages: 1,
        },
        async openConnector() {
          return {
            ...syntheticMailConnector(),
            attachmentSizeKind: "transfer",
            async close() { imapCloses += 1; return true; },
            async readAttachment(request) {
              attachmentReads += 1;
              expect(request).toMatchObject({
                account_id: MAIL_ACCOUNT_ID, remote_message_id: MAIL_REMOTE_ID, source_ref: MAIL_ATTACHMENT_REF,
              });
              return { content: MAIL_ATTACHMENT };
            },
          };
        },
      },
    });
    try {
      const login = await second.handle(
        new Request(`${ORIGIN}/mobile/tailscale/session`, {
          method: "POST",
          headers: { origin: ORIGIN },
        }),
        PEER,
      );
      expect(login.status).toBe(200);
      const cookie = login.headers.get("set-cookie")?.split(";", 1)[0];
      if (cookie === undefined) throw new Error("missing restarted session cookie");
      const chatPage = await second.handle(
        new Request(`${ORIGIN}/mobile/conversations/page`, { headers: { cookie } }),
        PEER,
      );
      expect(await chatPage.text()).toContain('name="pi-conversation-reply" content="0"');
      const beforeReading = feishuPaths.length;
      const chats = await second.handle(
        new Request(`${ORIGIN}/mobile/conversations/available`, { headers: { cookie } }),
        PEER,
      );
      expect(chats.status).toBe(200);
      expect(feishuPaths.slice(beforeReading)).toEqual([
        "/open-apis/authen/v1/user_info",
        "/open-apis/im/v1/chats",
      ]);
      const response = await second.handle(
        new Request(`${ORIGIN}/mobile/agent/${requestId}`, {
          headers: { cookie },
        }),
        PEER,
      );
      expect(await response.json()).toMatchObject({
        request: {
          request_id: requestId,
          state: "settled",
          response: "PERSONAL-AGENT-RESPONSE",
          artifacts: [{ kind: "email_source", href: mailPath, link_state: "current" }],
        },
      });
      const persistedReply = await second.handle(
        new Request(`${ORIGIN}/mobile/agent/${replyRequestId}`, {
          headers: { cookie },
        }),
        PEER,
      );
      expect(await persistedReply.json()).toMatchObject({
        request: {
          request_id: replyRequestId,
          state: "settled",
          response: "PERSONAL-AGENT-REPLY-RESPONSE",
          artifacts: [{
            kind: "action_preview",
            ledger: "message_send",
            href: replyArtifactHref,
            link_state: "current",
          }],
        },
      });
      const getHtml = async (path: string) => {
        const page = await second.handle(new Request(`${ORIGIN}${path}`, { headers: { cookie } }), PEER);
        expect(page.status).toBe(200);
        return page.text();
      };
      const resultPage = await getHtml(`/mobile/agent/${requestId}/page`);
      expect(resultPage).toContain('<summary>本次依据 <span class="mobile-count">1</span></summary>');
      expect(resultPage).toContain(`href="${mailPath}"`);
      expect(resultPage).not.toContain("<h2>本次结果</h2>");
      const mailPage = await getHtml(mailPath);
      expect(mailPage).toContain("<h1>合成项目邮件 &lt;交付&gt;</h1>");
      expect(mailPage).toContain(MAIL_FROM);
      expect(mailPage).toContain(MAIL_BODY);
      expect(mailPage).not.toContain(MAIL_REMOTE_ID);
      expect(mailPage).not.toContain(MAIL_ATTACHMENT_REF);
      const outsideUrl = `${ORIGIN}/mobile/inbox/${outside.inbox_item_id}`;
      const outsidePage = await second.handle(new Request(`${outsideUrl}/page`, { headers: { cookie } }), PEER);
      expect(outsidePage.status).toBe(200);
      expect(await outsidePage.text()).not.toContain("/attachments/");
      const outsideDownload = await second.handle(new Request(
        `${outsideUrl}/attachments/${outside.revision}/1`, { headers: { cookie } },
      ), PEER);
      expect(outsideDownload.status).toBe(409);
      expect(attachmentReads).toBe(0);
      const attachmentPath = mailPage.match(/href="([^"]+\/attachments\/[0-9]+\/1)" download/u)?.[1];
      if (attachmentPath === undefined) throw new Error("missing source attachment download");
      const attachment = await second.handle(new Request(`${ORIGIN}${attachmentPath}`, { headers: { cookie } }), PEER);
      expect(attachment.status).toBe(200);
      expect(Buffer.from(await attachment.arrayBuffer())).toEqual(MAIL_ATTACHMENT);
      expect(attachmentReads).toBe(1);
      expect(local.state.callCount).toBe(5);

      const csrf = (await getHtml("/mobile")).match(/name="pi-csrf" content="([^"]+)"/u)?.[1];
      if (csrf === undefined) throw new Error("missing mobile CSRF token");
      const post = (path: string, body: unknown) => second.handle(new Request(`${ORIGIN}${path}`, {
        method: "POST",
        headers: { cookie, origin: ORIGIN, [MOBILE_CSRF_HEADER]: csrf, "content-type": "application/json" },
        body: JSON.stringify(body),
      }), PEER);
      const fileRequestId = "request_sjtu_attachment_preview";
      const fileRequestPath = `/mobile/agent/${fileRequestId}`;
      local.setResponses([
        fauxAssistantMessage([fauxToolCall("search_private_workspace", { query: "合成项目邮件" })], { stopReason: "toolUse" }),
        (context) => {
          const result = context.messages.filter((message) => message.role === "toolResult").at(-1);
          expect(JSON.stringify(result?.content)).not.toContain(MAIL_ATTACHMENT_REF);
          expect(JSON.stringify(result?.content)).not.toContain("确认稿件");
          expect(result?.content[0]).toMatchObject({ type: "text", text: expect.stringContaining("项目材料.txt") });
          expect(attachmentReads).toBe(1);
          return fauxAssistantMessage([
            fauxToolCall("use_private_email_attachment", { email_index: 2, attachment_index: 1 }, { id: "unmatched-mail" }),
            fauxToolCall("use_private_email_attachment", { email_index: 1, attachment_index: 1 }, { id: "read-mail" }),
            fauxToolCall("use_private_email_attachment", { email_index: 1, attachment_index: 1, operation: "attach" }, { id: "attach-mail" }),
          ], { stopReason: "toolUse" });
        },
        (context) => {
          const results = context.messages.filter((message) => message.role === "toolResult");
          expect(results.find(({ toolCallId }) => toolCallId === "unmatched-mail")?.isError).toBe(true);
          expect(results.find(({ toolCallId }) => toolCallId === "read-mail")?.content[0]).toMatchObject({
            type: "text", text: expect.stringContaining("确认稿件"),
          });
          expect(results.find(({ toolCallId }) => toolCallId === "attach-mail")?.content[0]).toMatchObject({
            type: "text", text: expect.stringContaining('"status":"attached"'),
          });
          expect(JSON.stringify(results)).not.toContain(MAIL_ATTACHMENT_REF);
          expect(JSON.stringify(results)).not.toContain(MAIL_ATTACHMENT.toString("base64"));
          return fauxAssistantMessage("项目材料已附上。");
        },
      ]);
      expect((await post("/mobile/agent", {
        request_id: fileRequestId, input: "看看合成项目邮件的附件，并把原件附上。",
      })).status).toBe(200);
      await expect.poll(async () => {
        const result = await second.handle(new Request(`${ORIGIN}${fileRequestPath}`, { headers: { cookie } }), PEER);
        return result.json();
      }).toMatchObject({ request: {
        response: "项目材料已附上。",
        outputs: [{ name: "项目材料.txt", preview_kind: "text" }],
      } });
      expect(await getHtml(`${fileRequestPath}/output/1/preview`)).toContain("确认稿件");
      const returnedFile = await second.handle(
        new Request(`${ORIGIN}${fileRequestPath}/output/1`, { headers: { cookie } }), PEER,
      );
      expect(Buffer.from(await returnedFile.arrayBuffer())).toEqual(MAIL_ATTACHMENT);
      expect(attachmentReads).toBe(3);
      const prepareReply = async (requestId: string, match: string) => {
        local.setResponses([
          fauxAssistantMessage([fauxToolCall("prepare_private_email_reply", {
            target: { match_text: match }, body: "收到，附件见此回复。", include_source_attachments: true,
          })], { stopReason: "toolUse" }),
          (context) => {
            const result = context.messages.filter((message) => message.role === "toolResult").at(-1);
            const details = JSON.stringify(result?.content);
            expect(details).not.toContain(MAIL_ATTACHMENT_REF);
            expect(details).not.toContain(MAIL_ATTACHMENT.toString("base64"));
            return fauxAssistantMessage(details.includes("reply_preview_created") ? "回复已准备" : "暂时无法准备");
          },
        ]);
        expect((await post("/mobile/agent", { request_id: requestId, input: `回复${match}并带上原附件` })).status).toBe(200);
        const read = async () => {
          const response = await second.handle(new Request(`${ORIGIN}/mobile/agent/${requestId}`, { headers: { cookie } }), PEER);
          return (await response.json() as { request: MobileAgentRequestView }).request;
        };
        await expect.poll(async () => (await read()).state).toBe("settled");
        return read();
      };

      const oldReply = await prepareReply("request_sjtu_old_reply", "旧邮件");
      expect(oldReply.response).toBe("暂时无法准备");
      expect(oldReply.artifacts ?? []).toHaveLength(0);
      expect(attachmentReads).toBe(3);
      const newReply = await prepareReply("request_sjtu_current_reply", "合成项目邮件");
      expect(newReply.response).toBe("回复已准备");
      const artifact = newReply.artifacts?.[0];
      expect(artifact).toMatchObject({ kind: "action_preview", ledger: "email_action" });
      if (artifact?.href === undefined) throw new Error("missing SMTP preview");
      const preview = await getHtml(artifact.href);
      expect(preview).toContain("Re: 合成项目邮件");
      expect(preview).toContain("项目材料.txt");
      expect(preview).toContain(MAIL_FROM);
      expect(attachmentReads).toBe(4);
      const actionPath = artifact.href.replace(/\/page$/u, "");
      expect((await post(`${actionPath}/challenge`, {})).status).toBe(403);
      expect((await post(`${actionPath}/dispatch`, {})).status).toBe(403);

      const resumeAttachment = async (id: string, parentRequestId?: string) => {
        const path = `/mobile/agent/${id}`;
        const before = attachmentReads;
        local.setResponses([
          fauxAssistantMessage([
            fauxToolCall("use_private_email_attachment", { operation: "list" }, { id: "list-prior-mail" }),
          ], { stopReason: "toolUse" }),
          (context) => {
            const result = context.messages.find((message) =>
              message.role === "toolResult" && message.toolCallId === "list-prior-mail");
            const block = result?.role === "toolResult" ? result.content[0] : undefined;
            if (block?.type !== "text") throw new Error("missing prior mail list");
            const listed = JSON.parse(block.text);
            expect(attachmentReads).toBe(before);
            expect(block.text).not.toContain(MAIL_ATTACHMENT_REF);
            expect(block.text).not.toContain(MAIL_REMOTE_ID);
            if (parentRequestId === undefined) {
              expect(listed).toEqual({ email_attachments: [] });
              return fauxAssistantMessage("这项任务尚未查过邮件。");
            }
            expect(listed).toEqual({ email_attachments: [{
              email_index: 1, subject: MAIL_SUBJECT, attachments: [{ index: 1, name: "项目材料.txt" }],
            }] });
            return fauxAssistantMessage([
              fauxToolCall("use_private_email_attachment", {
                operation: "attach", email_index: 1, attachment_index: 1,
              }),
            ], { stopReason: "toolUse" });
          },
          fauxAssistantMessage("已附上前文邮件的原件。"),
        ]);
        expect((await post("/mobile/agent", {
          request_id: id,
          parent_request_id: parentRequestId,
          input: "把前文查到的邮件附件附上。",
        })).status).toBe(200);
        const read = async () => {
          const result = await second.handle(new Request(`${ORIGIN}${path}`, { headers: { cookie } }), PEER);
          return (await result.json() as { request: MobileAgentRequestView }).request;
        };
        await expect.poll(async () => (await read()).state).toBe("settled");
        return read();
      };
      const unrelated = await resumeAttachment("request_sjtu_mail_unrelated");
      expect(unrelated).toMatchObject({ response: "这项任务尚未查过邮件。" });
      expect(unrelated.outputs ?? []).toHaveLength(0);
      expect(attachmentReads).toBe(4);
      const follow = await resumeAttachment("request_sjtu_mail_after_restart", requestId);
      expect(follow).toMatchObject({
        parent_request_id: requestId,
        response: "已附上前文邮件的原件。",
        artifacts: [{ kind: "email_source", href: mailPath, link_state: "current" }],
        outputs: [{ name: "项目材料.txt", preview_kind: "text" }],
      });
      expect(await getHtml("/mobile/agent/request_sjtu_mail_after_restart/output/1/preview")).toContain("确认稿件");
      const resumedFile = await second.handle(new Request(
        `${ORIGIN}/mobile/agent/request_sjtu_mail_after_restart/output/1`, { headers: { cookie } },
      ), PEER);
      expect(Buffer.from(await resumedFile.arrayBuffer())).toEqual(MAIL_ATTACHMENT);
      expect(attachmentReads).toBe(5);
    } finally {
      await second.close();
    }
    expect(imapCloses).toBe(1);

    const reopened = openPrivateDomainStore({
      dataRoot: config.data_root,
      clock,
      logger: new NullSafeLogger(),
    });
    try {
      expect(reopened.read((tx) => tx.listDevices())).toHaveLength(1);
      const actions = reopened.read((tx) => tx.listActionPlans());
      expect(actions).toEqual([expect.objectContaining({
        account_id: MAIL_ACCOUNT_ID, execution_state: "awaiting_approval",
        target: { kind: "email", in_reply_to: "<synthetic-handoff@example.test>" },
      })]);
      const plan = actions[0]!;
      expect(readSmtpPlanScope(reopened, plan.plan_id, clock.now())).toMatchObject({
        from: MAIL_READER, plan_id: plan.plan_id,
      });
      expect(reopened.read((tx) => plan.attachments.map((attachment) => ({
        encoding: attachment.content_encoding, content: tx.getObject(attachment.content_ref).content,
      })))).toEqual([{ encoding: "base64", content: MAIL_ATTACHMENT.toString("base64") }]);
      expect(reopened.read((tx) => tx.countApprovals())).toBe(0);
      expect(reopened.read((tx) => tx.countReceipts())).toBe(0);
    } finally {
      reopened.close();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
