import { join } from "node:path";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from "@earendil-works/pi-ai/compat";
import { expect, it } from "vitest";
import { renderEmailContent } from "../../src/application/emailReadService.js";
import { MOBILE_CSRF_HEADER } from "../../src/contracts/mobileHttp.js";
import type { MobileAgentRequestView } from "../../src/contracts/mobile.js";
import { createPersonalAgentHost } from "../../src/entries/personalAgentHost.js";
import { openPrivateDomainStoreReadOnly } from "../../src/infrastructure/sqlite/domainStore.js";
import { FakeEmailAttachmentReader } from "../support/fakeEmailAttachmentReader.js";
import {
  createHarness,
  TEST_ACTOR,
} from "../support/harness.js";

it("Pi autonomously prepares one email reply preview from a saved source", async () => {
  const fixture = createHarness({ start: "2026-11-24T05:30:00.000Z" });
  const root = fixture.root;
  const origin = "https://workbench.example.test:8443";
  const peer = { node_id: "private-email-reply-pi", user_id: "7201" };
  const sender = "reply.sender@example.test";
  const newFileName = "合成补充.txt";
  const newFileBody = "SYNTHETIC-REPLY-ADDED-FILE";
  const subject = "GATE03-PI-REPLY: synthetic project handoff";
  const sourceBody = "GATE03-PI-REPLY-SOURCE: project handoff details.";
  const rfcMessageId = "<gate03-pi-reply@example.test>";
  const replyBody = "GATE03-PI-REPLY-BODY: approved response.";
  const attachmentBytes = new Uint8Array([0, 255, 1, 254, 128, 65]);
  const attachmentName = "synthetic-pi-reply.bin";
  const attachmentReader = new FakeEmailAttachmentReader();
  let toolResults = "";
  let host: Awaited<ReturnType<typeof createPersonalAgentHost>> | undefined;

  try {
    const accountId = "synthetic_private_reply_pi";
    fixture.actionCenter.accounts.connectSynthetic(TEST_ACTOR, {
      account_id: accountId,
      subject: "owner@example.test",
      connector_id: fixture.connector.connector_id,
    });
    attachmentReader.set({
      account_id: accountId,
      remote_message_id: "remote-private-email-reply-pi",
      source_ref: "reply-attachment-2",
    }, attachmentBytes);
    fixture.services.inbox.captureExternal(TEST_ACTOR, {
      request_id: "capture-private-email-reply-pi",
      content: renderEmailContent({
        remote_message_id: "remote-private-email-reply-pi",
        thread_id: "private-email-reply-thread",
        rfc_message_id: rfcMessageId,
        to: [
          "owner@example.test",
          "team@example.test",
        ],
        cc: ["manager@example.test"],
        observed_at: "2026-11-24T05:20:00.000Z",
        subject,
        from: `Synthetic Sender <${sender}>`,
        text_plain: sourceBody,
        html_only: false,
        body_not_inlined: false,
        attachments: [{
          file_name: "unselected-internal.txt",
          content_type: "text/plain",
          size_bytes: 20,
          source_ref: "reply-attachment-1",
        }, {
          file_name: attachmentName,
          content_type: "application/octet-stream",
          size_bytes: attachmentBytes.length,
          source_ref: "reply-attachment-2",
        }],
      }),
      account_id: accountId,
      source_kind: "email",
      source_id: "remote-private-email-reply-pi",
      content_revision: 1,
      observed_at: "2026-11-24T05:20:00.000Z",
    });
    fixture.store.close();

    const runtime = await ModelRuntime.create({
      authPath: join(root, "auth.json"),
      modelsPath: null,
      refreshOnCreate: false,
    });
    const local = fauxProvider({
      api: "faux-private-email-reply",
      provider: "private-email-reply",
      models: [{ id: "reply-model" }],
    });
    const cloud = fauxProvider({
      api: "faux-public-email-reply",
      provider: "public-email-reply",
      models: [{ id: "public-model" }],
    });
    runtime.registerNativeProvider(local.provider);
    runtime.registerNativeProvider(cloud.provider);
    local.setResponses([
      (context) => {
        expect(JSON.stringify(context.messages)).not.toContain(rfcMessageId);
        return fauxAssistantMessage([fauxToolCall("search_private_workspace", {
          query: "project handoff details",
        }, { id: "find-original-email" })], { stopReason: "toolUse" });
      },
      (context) => {
        const search = context.messages.find((message) => message.role === "toolResult" && message.toolCallId === "find-original-email");
        const found = search?.role === "toolResult" ? search.content.find(({ type }) => type === "text") : undefined;
        if (found?.type !== "text") throw new Error("missing email search result");
        const result = JSON.parse(found.text) as {
          email_attachments: { attachments: { index: number; name: string }[] }[];
        };
        const selected = result.email_attachments[0]?.attachments.find(({ name }) => name === attachmentName);
        if (selected === undefined) throw new Error("missing selected original attachment");
        expect(selected).toEqual({ index: 2, name: attachmentName });
        expect(attachmentReader.calls).toHaveLength(0);
        return fauxAssistantMessage([
          fauxToolCall("prepare_private_email_reply", {
            target: { match_text: "project handoff details" },
            body: replyBody,
            audience: "all",
            quote_source: true,
            source_attachments: [selected],
            request_attachments: [{ kind: "file", index: 1, name: newFileName }],
          }, { id: "prepare-selected-reply" }),
        ], { stopReason: "toolUse" });
      },
      (context) => {
        toolResults = context.messages
          .flatMap((message) => message.role === "toolResult" && message.toolCallId === "prepare-selected-reply"
            ? message.content.flatMap((part) => part.type === "text" ? [part.text] : [])
            : [])
          .join("\n");
        return fauxAssistantMessage("邮件回复预览已准备。");
      },
    ]);
    const privateProfile = {
      profile_id: "private-email-reply",
      provider: "private-email-reply",
      model: "reply-model",
      cwd: join(root, "private"),
      agent_dir: join(root, "private-agent"),
      auth_path: join(root, "auth.json"),
      models_path: null,
    };
    const publicProfile = {
      profile_id: "public-email-reply",
      provider: "public-email-reply",
      model: "public-model",
      cwd: join(root, "public"),
      agent_dir: join(root, "public-agent"),
      session_dir: join(root, "public-sessions"),
      auth_path: join(root, "auth.json"),
      models_path: null,
    };
    host = await createPersonalAgentHost({
      data_root: root,
      mobile: {
        origin,
        rp_id: "workbench.example.test",
        bind_host: "100.70.1.10",
        port: 8443,
        cert_path: join(root, "cert.pem"),
        key_path: join(root, "key.pem"),
      },
      tailscale: {
        executable: join(root, "tailscale.exe"),
        peer,
      },
      pi: {
        private: privateProfile,
        public: publicProfile,
      },
    }, {
      clock: fixture.clock,
      runtimes: { private: runtime, public: runtime },
      sourceAttachmentReader: attachmentReader,
      mobileEmailAttachmentSource: {
        accountId,
        connector: {
          readSubject: async () => ({ email_address: "owner@example.test" }),
          readAttachment: (input) => attachmentReader.readAttachment(input),
        },
      },
    });

    const headers = new Headers({
      origin,
      "content-type": "application/json",
    });
    const request = (path: string, data?: object) => host!.handle(
      new Request(origin + path, data === undefined
        ? { headers }
        : {
            headers,
            method: "POST",
            body: JSON.stringify(data),
          }),
      peer,
    );
    const session = await request("/mobile/tailscale/session", {});
    expect(session.status).toBe(200);
    headers.set(
      "cookie",
      session.headers.get("set-cookie")!.split(";", 1)[0]!,
    );
    const promptPage = await (await request("/mobile/agent/page")).text();
    headers.set(
      MOBILE_CSRF_HEADER,
      promptPage.match(/name="pi-csrf" content="([^"]+)"/u)?.[1] ?? "",
    );
    const requestId = promptPage.match(
      /id="pi-agent-request-id" type="hidden" value="([^"]+)"/u,
    )?.[1];
    if (requestId === undefined) throw new Error("missing request id");

    const submitted = await request("/mobile/agent", {
      request_id: requestId,
      input: `回复所有收件人，引用 project handoff details 的原信，附上原件 ${attachmentName} 和这次上传的 ${newFileName}。`,
      files: [{ name: newFileName, mime_type: "text/plain", data: Buffer.from(newFileBody).toString("base64") }],
    });
    expect(submitted.status).toBe(200);
    const requestPath = `/mobile/agent/${requestId}`;
    let view: MobileAgentRequestView | undefined;
    await expect.poll(async () => {
      const response = await request(requestPath);
      const body = await response.json() as {
        request: MobileAgentRequestView;
      };
      view = body.request;
      return {
        state: view.state,
        error_code: view.error_code,
      };
    }).toMatchObject({ state: "settled" });

    expect(view?.response).toBe("邮件回复预览已准备。");
    expect(toolResults).toContain("reply_preview_created");
    expect(toolResults).toContain('"attachment_count":2');
    expect(toolResults).not.toContain(newFileBody);
    expect(toolResults).not.toContain(attachmentName);
    expect(toolResults).not.toContain("reply-attachment-2");
    expect(toolResults).not.toContain(sender);
    expect(toolResults).not.toContain(rfcMessageId);
    expect(toolResults).not.toContain(replyBody);
    expect(view?.artifacts?.map(({ kind }) => kind).sort()).toEqual(["action_preview", "email_source"]);
    const artifact = view?.artifacts?.find(({ kind }) => kind === "action_preview");
    expect(artifact).toMatchObject({
      kind: "action_preview",
      ledger: "email_action",
    });
    const preview = await (await request(artifact!.href)).text();
    expect(preview).toContain(`Re: ${subject}`);
    expect(preview).toContain(replyBody);
    expect(preview).toContain(`&gt; ${sourceBody}`);
    expect(preview).toContain(attachmentName);
    expect(preview).toContain(newFileName);
    expect(preview).toContain("本次回复仅附上选中的原始附件");
    expect(preview).not.toContain("unselected-internal.txt");
    expect(preview).toContain("team@example.test");
    expect(preview).toContain("manager@example.test");
    expect(attachmentReader.calls).toEqual([{
      account_id: accountId,
      remote_message_id: "remote-private-email-reply-pi",
      source_ref: "reply-attachment-2",
      max_bytes: 8 * 1024 * 1024,
      signal: expect.any(AbortSignal),
    }]);
    expect(local.state.callCount).toBe(3);
    expect(cloud.state.callCount).toBe(0);
    await host.close();
    host = undefined;
    const reopened = openPrivateDomainStoreReadOnly({
      dataRoot: root,
      logger: fixture.deps.logger,
    });
    try {
      const plan = reopened.read((tx) => tx.listActionPlans()[0]);
      expect(plan?.target).toEqual({
        kind: "email",
        thread_id: "private-email-reply-thread",
        in_reply_to: rfcMessageId,
      });
      const plannedAttachments = reopened.read((tx) => plan!.attachments.map((attachment) => ({
        name: attachment.file_name,
        content: tx.getObject(attachment.content_ref).content,
      })));
      expect(plannedAttachments).toEqual(expect.arrayContaining([
        { name: attachmentName, content: Buffer.from(attachmentBytes).toString("base64") },
        { name: newFileName, content: Buffer.from(newFileBody).toString("base64") },
      ]));
      expect(reopened.read((tx) => tx.countApprovals())).toBe(0);
      expect(reopened.read((tx) => tx.countReceipts())).toBe(0);
    } finally {
      reopened.close();
    }
  } finally {
    await host?.close();
    fixture.cleanup();
  }
});
