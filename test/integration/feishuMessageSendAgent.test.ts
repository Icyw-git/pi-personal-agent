import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from "@earendil-works/pi-ai/compat";
import { expect, it } from "vitest";
import { MOBILE_CSRF_HEADER } from "../../src/contracts/mobileHttp.js";
import { createPersonalAgentHost } from "../../src/entries/personalAgentHost.js";
import { NullSafeLogger } from "../../src/ports/logger.js";
import { SystemClock } from "../../src/infrastructure/systemClock.js";

const ORIGIN = "https://workbench.example.test:8443";
const PEER = {
  node_id: "FEISHU-MESSAGE-SEND-PHONE",
  user_id: "7201",
};
const ACCOUNT_ID = "ou_feishu_message_send_agent";
const GROUP_ID = "oc_feishu_message_send_agent";
const TOKEN = "u-feishu-message-send-agent-canary";
const BODY = "发布合成测试版本。";
const READ_START = "2026-11-20T00:00:00.000Z";
const READ_END = "2026-11-21T00:00:00.000Z";

it("lets private Pi find a group and prepare a send preview without a write", async () => {
  const root = mkdtempSync(join(tmpdir(), "pi-personal-agent-feishu-send-"));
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
        fauxToolCall(
          "list_feishu_groups",
          { query: "合成发布群" },
          { id: "message-send-group-list" },
        ),
      ], { stopReason: "toolUse" }),
      (context) => {
        const latest = context.messages
          .filter((message) => message.role === "toolResult")
          .at(-1);
        if (latest === undefined) throw new Error("missing group list result");
        const text = latest.content
          .flatMap((part) => part.type === "text" ? [part.text] : [])
          .join("\n");
        toolResults.push(text);
        const listing = JSON.parse(text) as {
          readonly groups: readonly {
            readonly id: string;
            readonly title: string;
          }[];
        };
        const group = listing.groups.find((item) => item.title === "合成发布群");
        if (group === undefined) throw new Error("missing synthetic group");
        return fauxAssistantMessage([
          fauxToolCall(
            "prepare_private_feishu_message",
            {
              conversation_id: group.id,
              body: BODY,
            },
            { id: "message-send-preview" },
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
        return fauxAssistantMessage("MESSAGE-SEND-PREVIEW-RESPONSE");
      },
    ]);

    const fetches: string[] = [];
    const clock = new SystemClock();
    const host = await createPersonalAgentHost({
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
    }, {
      clock,
      logger: new NullSafeLogger(),
      runtimes: { public: publicRuntime, private: privateRuntime },
      feishu: {
        expected_account_id: ACCOUNT_ID,
        access_token: () => TOKEN,
        message_send: true,
        fetchImpl: async (input, init) => {
          const url = new URL(input);
          fetches.push(`${init?.method ?? "GET"} ${url.pathname}`);
          if (url.pathname === "/open-apis/authen/v1/user_info") {
            return Response.json({
              code: 0,
              data: { open_id: ACCOUNT_ID, name: "合成飞书账户" },
            });
          }
          if (url.pathname === "/open-apis/im/v1/chats") {
            return Response.json({
              code: 0,
              data: {
                items: [{
                  chat_id: GROUP_ID,
                  name: "合成发布群",
                  chat_mode: "group",
                }],
                has_more: false,
              },
            });
          }
          return Response.json({ code: 230027, data: null });
        },
      },
    });
    try {
      const login = await host.handle(
        new Request(`${ORIGIN}/mobile/tailscale/session`, {
          method: "POST",
          headers: { origin: ORIGIN },
        }),
        PEER,
      );
      expect(login.status).toBe(200);
      const cookie = login.headers.get("set-cookie")?.split(";", 1)[0];
      if (cookie === undefined) throw new Error("missing mobile cookie");
      const form = await host.handle(
        new Request(`${ORIGIN}/mobile/agent/page`, { headers: { cookie } }),
        PEER,
      );
      const formHtml = await form.text();
      const requestId = formHtml.match(
        /id="pi-agent-request-id" type="hidden" value="([^"]+)"/u,
      )?.[1];
      const csrf = formHtml.match(
        /name="pi-csrf" content="([^"]+)"/u,
      )?.[1];
      if (requestId === undefined || csrf === undefined) {
        throw new Error("missing mobile agent form fields");
      }
      const submitted = await host.handle(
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
            input: "向合成发布群发送：发布合成测试版本。",
          }),
        }),
        PEER,
      );
      expect(submitted.status).toBe(200);
      let request: {
        readonly request: {
          readonly state: string;
          readonly response?: string | undefined;
          readonly artifacts: readonly {
            readonly kind: string;
            readonly ledger?: string | undefined;
            readonly label: string;
            readonly href: string;
            readonly link_state: string;
          }[];
        };
      } | undefined;
      await expect.poll(async () => {
        const response = await host.handle(
          new Request(`${ORIGIN}/mobile/agent/${requestId}`, {
            headers: { cookie },
          }),
          PEER,
        );
        const body = await response.json() as NonNullable<typeof request>;
        if (body.request.state === "settled") request = body;
        return body.request.state;
      }).toBe("settled");
      expect(request).toMatchObject({
        request: {
          state: "settled",
          response: "MESSAGE-SEND-PREVIEW-RESPONSE",
          artifacts: [{
            kind: "action_preview",
            ledger: "message_send",
            label: `消息行动：${BODY}`,
            link_state: "current",
          }],
        },
      });
      const artifact = request!.request.artifacts[0]!;
      expect(artifact.href).toMatch(
        /^\/mobile\/message\/plans\/plan_[^/]+\/page$/u,
      );
      const preview = await host.handle(
        new Request(`${ORIGIN}${artifact.href}`, { headers: { cookie } }),
        PEER,
      );
      const previewHtml = await preview.text();
      expect(previewHtml).toContain("<h1>确认发送消息</h1>");
      expect(previewHtml).toContain(BODY);
      expect(previewHtml).toContain("批准方案");
      const conversations = await host.handle(
        new Request(`${ORIGIN}/mobile/conversations/page`, {
          headers: { cookie },
        }),
        PEER,
      );
      expect(await conversations.text()).toContain(
        'name="pi-conversation-reply" content="0"',
      );
      const disabledReply = await host.handle(
        new Request(`${ORIGIN}/mobile/conversations/reply`, {
          method: "POST",
          headers: {
            cookie,
            origin: ORIGIN,
            "content-type": "application/json",
            [MOBILE_CSRF_HEADER]: csrf,
          },
          body: JSON.stringify({
            conversation_id: GROUP_ID,
            message_id: "om_not_read",
            start_at: READ_START,
            end_at: READ_END,
            expected_sent_at: READ_START,
            expected_content_digest: "a".repeat(64),
            body: "不应发送的合成回复",
            expires_in_ms: 600_000,
          }),
        }),
        PEER,
      );
      expect(disabledReply.ok).toBe(false);
      expect(fetches).toEqual([
        "GET /open-apis/authen/v1/user_info",
        "GET /open-apis/im/v1/chats",
        "GET /open-apis/authen/v1/user_info",
        "GET /open-apis/im/v1/chats",
      ]);
      expect(fetches.some((value) => value.startsWith("POST "))).toBe(false);
      expect(toolResults[1]).not.toContain(BODY);
      expect(toolResults[1]).not.toContain(GROUP_ID);
      expect(toolResults[1]).not.toContain("plan_");
      expect(local.state.callCount).toBe(3);
      expect(cloud.state.callCount).toBe(0);
    } finally {
      await host.close();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
