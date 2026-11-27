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
import {
  createHarness,
  TEST_ACTOR,
} from "../support/harness.js";

it("Pi autonomously prepares one email forward preview from a saved source", async () => {
  const fixture = createHarness({ start: "2026-11-24T06:30:00.000Z" });
  const root = fixture.root;
  const origin = "https://workbench.example.test:8443";
  const peer = { node_id: "private-email-forward-pi", user_id: "7202" };
  const sender = "forward.sender@example.test";
  const summaryName = "合成转发摘要.txt";
  const summary = "SYNTHETIC-FORWARD-SUMMARY";
  const subject = "GATE03-PI-FORWARD: synthetic project handoff";
  const sourceBody = "GATE03-PI-FORWARD-SOURCE: project handoff details.";
  const rfcMessageId = "<gate03-pi-forward@example.test>";
  const recipient = "forward.recipient@example.test";
  const accountId = "synthetic_private_forward_pi";
  const note = "GATE03-PI-FORWARD-NOTE: please review.";
  let toolResults = "";
  let host: Awaited<ReturnType<typeof createPersonalAgentHost>> | undefined;

  try {
    fixture.actionCenter.accounts.connectSynthetic(TEST_ACTOR, {
      account_id: accountId,
      subject: "owner@example.test",
      connector_id: fixture.connector.connector_id,
    });
    fixture.services.inbox.captureExternal(TEST_ACTOR, {
      request_id: "capture-private-email-forward-pi",
      content: renderEmailContent({
        remote_message_id: "remote-private-email-forward-pi",
        thread_id: "private-email-forward-thread",
        rfc_message_id: rfcMessageId,
        to: ["owner@example.test"],
        cc: [],
        observed_at: "2026-11-24T06:20:00.000Z",
        subject,
        from: `Synthetic Sender <${sender}>`,
        text_plain: sourceBody,
        html_only: false,
        body_not_inlined: false,
        attachments: [{
          file_name: "synthetic-forward.pdf",
          content_type: "application/pdf",
          size_bytes: 2048,
        }],
      }),
      account_id: accountId,
      source_kind: "email",
      source_id: "remote-private-email-forward-pi",
      content_revision: 1,
      observed_at: "2026-11-24T06:20:00.000Z",
    });
    fixture.store.close();

    const runtime = await ModelRuntime.create({
      authPath: join(root, "auth.json"),
      modelsPath: null,
      refreshOnCreate: false,
    });
    const local = fauxProvider({
      api: "faux-private-email-forward",
      provider: "private-email-forward",
      models: [{ id: "forward-model" }],
    });
    const cloud = fauxProvider({
      api: "faux-public-email-forward",
      provider: "public-email-forward",
      models: [{ id: "public-model" }],
    });
    runtime.registerNativeProvider(local.provider);
    runtime.registerNativeProvider(cloud.provider);
    local.setResponses([
      fauxAssistantMessage([fauxToolCall("write_private_output", {
        name: summaryName, content: summary,
      })], { stopReason: "toolUse" }),
      (context) => {
        expect(JSON.stringify(context.messages)).not.toContain(rfcMessageId);
        return fauxAssistantMessage([
          fauxToolCall("prepare_private_email_forward", {
            target: { match_text: "project handoff details" },
            to: [recipient],
            note,
            request_attachments: [{ kind: "output", index: 1, name: summaryName }],
          }),
        ], { stopReason: "toolUse" });
      },
      (context) => {
        toolResults = context.messages
          .filter((message) => message.role === "toolResult")
          .flatMap((message) => message.content.flatMap((part) => part.type === "text" ? [part.text] : []))
          .join("\n");
        return fauxAssistantMessage("邮件转发预览已准备。");
      },
    ]);
    const privateProfile = {
      profile_id: "private-email-forward",
      provider: "private-email-forward",
      model: "forward-model",
      cwd: join(root, "private"),
      agent_dir: join(root, "private-agent"),
      auth_path: join(root, "auth.json"),
      models_path: null,
    };
    const publicProfile = {
      profile_id: "public-email-forward",
      provider: "public-email-forward",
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
      input: `把 project handoff details 那封邮件转给 ${recipient}，附言：${note}。生成一份摘要文件并附上。`,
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

    expect(view?.response).toBe("邮件转发预览已准备。");
    expect(toolResults).toContain("forward_preview_created");
    expect(toolResults).toContain('"attachment_count":1');
    expect(toolResults).not.toContain(summary);
    expect(toolResults).not.toContain(sender);
    expect(toolResults).not.toContain(rfcMessageId);
    expect(toolResults).not.toContain(recipient);
    expect(toolResults).not.toContain(sourceBody);
    expect(view?.artifacts).toHaveLength(1);
    const artifact = view?.artifacts?.[0];
    expect(artifact).toMatchObject({
      kind: "action_preview",
      ledger: "email_action",
    });
    const preview = await (await request(artifact!.href)).text();
    expect(preview).toContain(`Fwd: ${subject}`);
    expect(preview).toContain(recipient);
    expect(preview).toContain(note);
    expect(preview).toContain(sourceBody);
    expect(preview).toContain("synthetic-forward.pdf");
    expect(preview).toContain(summaryName);
    expect(preview).toContain("原始附件未随本次转发");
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
      expect(plan?.target).toEqual({ kind: "email" });
      const attachment = plan?.attachments[0];
      expect(attachment).toMatchObject({ file_name: summaryName, content_encoding: "base64" });
      expect(reopened.read((tx) => tx.getObject(attachment!.content_ref).content))
        .toBe(Buffer.from(summary).toString("base64"));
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
