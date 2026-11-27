import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/compat";
import { expect, it, vi } from "vitest";
import { SJTU_IMAP_CONNECTOR_ID } from "../../src/adapters/imap/imapReadConnector.js";
import {
  SMTP_SJTU_MANIFEST,
  SmtpSendConnector,
} from "../../src/adapters/smtp/smtpSendConnector.js";
import { ConnectorRegistry } from "../../src/application/connectorRegistry.js";
import { createActionCenter } from "../../src/application/services.js";
import type { MobileAgentRequestView } from "../../src/contracts/mobile.js";
import { MOBILE_CSRF_HEADER } from "../../src/contracts/mobileHttp.js";
import { createPersonalAgentHost } from "../../src/entries/personalAgentHost.js";
import { readSmtpAcceptanceOptions, readSmtpPlanScope } from "../../src/entries/personalAgentSmtp.js";
import { openPrivateDomainStoreReadOnly } from "../../src/infrastructure/sqlite/domainStore.js";
import { createHarness } from "../support/harness.js";

it("GATE-07: continues an IMAP attachment reply on the phone and sends only the scoped plan", async () => {
  const fixture = createHarness();
  const root = fixture.root;
  const from = "smtp-phone@example.test";
  const to = "recipient@example.test";
  const body = "GATE07-SYNTHETIC-MOBILE";
  const subject = "指定验收邮件";
  const originalMessageId = "<original-handoff@example.test>";
  const receivedAt = "2026-11-13T22:00:00.000Z";
  const attachment = { filename: "handoff.bin", contentType: "application/octet-stream", content: Buffer.from([0, 9, 255]) };
  const origin = "https://workbench.example.test:8443";
  const peer = { node_id: "gate07-phone", user_id: "7201" };
  const sendMail = vi.fn(async () => ({ messageId: "<gate07-phone@example.test>" }));
  const verify = vi.fn(async () => {});
  const transport = { sendMail, verify };
  const readAttachment = vi.fn(async () => ({ content: attachment.content }));
  const closeImap = vi.fn(async () => true);
  let host: Awaited<ReturnType<typeof createPersonalAgentHost>> | undefined;

  try {
    const center = createActionCenter({
      deps: fixture.deps,
      connector: new SmtpSendConnector({ from, transport }),
      registry: new ConnectorRegistry([SMTP_SJTU_MANIFEST]),
      channel: fixture.channel,
    });
    const account = center.accounts.connectDeclaredEmail(fixture.actor, {
      account_id: "gate07_phone",
      subject: from,
      connector_id: SMTP_SJTU_MANIFEST.connector_id,
      confirmation: "CONFIRM_MY_ACCOUNT",
    });
    const prepare = (subject: string) => {
      const { draft } = center.drafts.prepare(fixture.actor, {
        account_id: account.account_id, to: [to], subject, body, visibility: "private",
      });
      return center.actions.prepareFromDraft(fixture.actor, {
        draft_id: draft.draft_id, expected_revision: draft.revision, expires_in_ms: 600_000,
      }).view.plan;
    };
    const other = prepare("同账号的另一封邮件");
    const stale = prepare("修改过的验收邮件");
    const binding = stale.draft_binding!;
    center.drafts.revise(fixture.actor, {
      draft_id: binding.draft_id,
      expected_revision: binding.draft_revision,
      to: [to],
      subject: "已修改主题的验收邮件",
      body,
      visibility: "private",
    });
    fixture.store.close();

    const lane = async (name: string) => {
      const authPath = join(root, name, "auth.json");
      const runtime = await ModelRuntime.create({
        authPath, modelsPath: null, refreshOnCreate: false,
      });
      const provider = fauxProvider({
        api: `smtp-faux-${name}`, provider: `smtp-${name}`, models: [{ id: "acceptance" }],
      });
      runtime.registerNativeProvider(provider.provider);
      return {
        runtime,
        provider,
        config: {
          profile_id: name, provider: `smtp-${name}`, model: "acceptance",
          cwd: join(root, name), agent_dir: join(root, name, "agent"),
          auth_path: authPath, models_path: null,
        },
      };
    };
    const local = await lane("private");
    const publicLane = await lane("public");
    const config = {
      data_root: root,
      mobile: {
        origin, rp_id: "workbench.example.test", bind_host: "100.70.1.10", port: 8443,
        cert_path: join(root, "cert.pem"), key_path: join(root, "key.pem"),
      },
      tailscale: { executable: join(root, "tailscale.exe"), peer },
      pi: {
        private: local.config,
        public: { ...publicLane.config, session_dir: join(root, "public-sessions") },
      },
    };
    const hostOptions = {
      clock: fixture.clock,
      runtimes: { public: publicLane.runtime, private: local.runtime },
    };
    local.provider.setResponses([
      fauxAssistantMessage([
        fauxToolCall("prepare_private_email_reply", {
          target: { match_text: subject }, body, include_source_attachments: true,
        }),
      ], { stopReason: "toolUse" }),
      fauxAssistantMessage([{ type: "text", text: "发送预览已准备。" }]),
    ]);
    const headers = new Headers({ origin, "content-type": "application/json" });
    const request = (path: string, data?: object) => host!.handle(
      new Request(origin + path, data === undefined
        ? { headers }
        : { headers, method: "POST", body: JSON.stringify(data) }),
      peer,
    );
    const login = async () => {
      const response = await request("/mobile/tailscale/session", {});
      expect(response.status).toBe(200);
      headers.set("cookie", response.headers.get("set-cookie")!.split(";", 1)[0]!);
    };
    const meta = (html: string, name: string) =>
      html.match(new RegExp('name="' + name + '" content="([^"]+)"', "u"))?.[1];

    host = await createPersonalAgentHost(config, {
      ...hostOptions,
      smtpPreview: true,
      sjtuImapRead: {
        profile: {
          data_root: root, account_id: account.account_id, username: from, max_messages: 1,
          window_start: "2026-11-13T00:00:00.000Z", window_end: "2026-11-14T00:00:00.000Z",
        },
        async openConnector() {
          return {
            connector_id: SJTU_IMAP_CONNECTOR_ID,
            async readSubject() { return { email_address: from }; },
            async listWindow() {
              return { messages: [{ remote_message_id: "34:1", thread_id: "" }], has_more: false };
            },
            async readMessage() {
              return {
                remote_message_id: "34:1", thread_id: "", rfc_message_id: originalMessageId,
                observed_at: receivedAt, from: to, subject, text_plain: "合成原信",
                attachments: [{
                  file_name: attachment.filename, content_type: attachment.contentType,
                  size_bytes: 6, source_ref: "2",
                }],
                html_only: false, body_not_inlined: false,
              };
            },
            readAttachment,
            close: closeImap,
          };
        },
      },
    });
    expect(readAttachment).not.toHaveBeenCalled();
    await login();
    const promptPage = await (await request("/mobile/agent/page")).text();
    headers.set(MOBILE_CSRF_HEADER, meta(promptPage, "pi-csrf")!);
    const requestId = promptPage.match(/id="pi-agent-request-id" type="hidden" value="([^"]+)"/u)?.[1];
    expect(requestId).toBeDefined();
    expect((await request("/mobile/agent", {
      request_id: requestId,
      input: `回复主题包含「${subject}」的邮件，带上原附件，正文是 ${body}。`,
    })).status).toBe(200);
    const requestPath = "/mobile/agent/" + requestId;
    const readRequest = async () =>
      (await (await request(requestPath)).json() as { request: MobileAgentRequestView }).request;
    await expect.poll(async () => {
      const result = await readRequest();
      return { state: result.state, error_code: result.error_code };
    }).toMatchObject({ state: "settled" });
    const result = await readRequest();
    expect(result.artifacts).toHaveLength(1);
    const artifact = result.artifacts?.[0];
    if (artifact?.kind !== "action_preview") throw new Error("missing email preview");
    const planPath = artifact.href.replace(/\/page$/u, "");
    const planId = planPath.split("/").at(-1)!;
    const previewHtml = await (await request(planPath + "/page")).text();
    expect(previewHtml).toContain(to);
    expect(previewHtml).toContain(body);
    expect(previewHtml).toContain(attachment.filename);
    expect(readAttachment).toHaveBeenCalledExactlyOnceWith({
      account_id: account.account_id, remote_message_id: "34:1", source_ref: "2", max_bytes: 8 * 1024 * 1024,
      signal: expect.any(AbortSignal),
    });
    expect(previewHtml).not.toMatch(/id="pi-(?:approve|dispatch)"/u);
    for (const route of ["challenge", "approve", "dispatch"]) {
      const response = await request(planPath + "/" + route, {});
      expect(await response.json()).toEqual({ error: { code: "scope_denied" } });
    }
    expect(sendMail).not.toHaveBeenCalled();
    expect(verify).not.toHaveBeenCalled();
    await host.close();
    expect(closeImap).toHaveBeenCalledOnce();
    host = undefined;

    const previewStore = openPrivateDomainStoreReadOnly({
      dataRoot: root,
      logger: fixture.deps.logger,
    });
    let scope: ReturnType<typeof readSmtpPlanScope>;
    try {
      scope = readSmtpPlanScope(previewStore, planId, fixture.clock.now());
      expect(scope).toMatchObject({ from, plan_id: planId });
      expect(() => readSmtpPlanScope(previewStore, stale.plan_id, fixture.clock.now()))
        .toThrow(expect.objectContaining({ code: "payload_digest_mismatch" }));
      expect(previewStore.read((tx) => tx.countApprovals())).toBe(0);
    } finally {
      previewStore.close();
    }
    const scopeFile = join(root, "scope.json");
    writeFileSync(scopeFile, JSON.stringify(scope));
    const readPassword = vi.fn(async () => "synthetic password");
    const openTransport = vi.fn(async () => transport);
    const smtpAcceptance = await readSmtpAcceptanceOptions([scopeFile], readPassword, openTransport);
    await expect(createPersonalAgentHost(config, {
      ...hostOptions,
      smtpAcceptance: { ...smtpAcceptance, payload_digest: "0".repeat(64) },
    })).rejects.toMatchObject({ code: "payload_digest_mismatch" });
    expect(readPassword).not.toHaveBeenCalled();
    expect(openTransport).not.toHaveBeenCalled();
    host = await createPersonalAgentHost(config, {
      ...hostOptions,
      smtpAcceptance,
    });
    expect(readPassword).toHaveBeenCalledOnce();
    expect(openTransport).toHaveBeenCalledExactlyOnceWith(from, "synthetic password");
    expect(verify).toHaveBeenCalledOnce();

    await login();
    expect(await (await request(requestPath)).json()).toMatchObject({
      request: { state: "settled", artifacts: [{ href: planPath + "/page" }] },
    });

    const approve = async (planId: string, expectedSubject: string) => {
      const path = `/mobile/plans/${planId}`;
      const html = await (await request(`${path}/page`)).text();
      expect(html).toContain(to);
      expect(html).toContain(expectedSubject);
      expect(html).toContain(body);
      headers.set(MOBILE_CSRF_HEADER, html.match(/name="pi-csrf" content="([^"]+)"/u)![1]!);
      const challenge = await request(`${path}/challenge`, {});
      expect(challenge.status).toBe(200);
      const { preview } = await challenge.json() as {
        preview: { challenge_id: string; plan_revision: number; confirmation: string };
      };
      const approval = await request(`${path}/approve`, {
        challenge_id: preview.challenge_id,
        expected_revision: preview.plan_revision,
        confirmation: preview.confirmation,
      });
      expect(approval.status).toBe(200);
      const approved = await (await request(`${path}/page`)).text();
      return {
        path,
        payload: {
          expected_revision: Number(approved.match(/name="pi-plan-revision" content="(\d+)"/u)?.[1]),
          approval_id: approved.match(/name="pi-approval-id" content="([^"]+)"/u)?.[1],
        },
      };
    };

    const blocked = await approve(other.plan_id, "同账号的另一封邮件");
    const refusal = await request(`${blocked.path}/dispatch`, blocked.payload);
    expect(await refusal.json()).toEqual({ error: { code: "scope_denied" } });
    const authorized = await approve(planId, `Re: ${subject}`);
    expect(sendMail).not.toHaveBeenCalled();
    expect((await request(`${authorized.path}/dispatch`, authorized.payload)).status).toBe(200);
    expect((await request(`${authorized.path}/dispatch`, authorized.payload)).status).toBe(409);
    expect(sendMail).toHaveBeenCalledExactlyOnceWith({
      from, to, subject: `Re: ${subject}`, text: body,
      headers: { "In-Reply-To": originalMessageId, References: originalMessageId },
      attachments: [attachment],
    });
    expect(readAttachment).toHaveBeenCalledOnce();
    expect(await (await request(authorized.path)).json()).toMatchObject({
      plan: { view: { receipt: { execution_state: "succeeded", verification: "unverified" } } },
    });
    expect(local.provider.state.callCount).toBe(2);
    expect(publicLane.provider.state.callCount).toBe(0);
  } finally {
    await host?.close();
    fixture.cleanup();
  }
});
