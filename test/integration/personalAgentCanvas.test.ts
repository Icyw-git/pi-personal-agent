import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/compat";
import { expect, it, vi } from "vitest";
import type { CanvasFetch } from "../../src/adapters/canvas/canvasReadConnector.js";
import { canvasManifest } from "../../src/adapters/canvas/manifest.js";
import { SJTU_IMAP_CONNECTOR_ID } from "../../src/adapters/imap/imapReadConnector.js";
import { ConnectorAccountService } from "../../src/application/connectorAccountService.js";
import { ConnectorRegistry } from "../../src/application/connectorRegistry.js";
import { DEFAULT_STORE_LIMITS } from "../../src/contracts/common.js";
import { MOBILE_CSRF_HEADER } from "../../src/contracts/mobileHttp.js";
import { MOBILE_UPLOAD_CHUNK_BYTES } from "../../src/contracts/mobileUploads.js";
import { parsePersonalAgentHostConfig } from "../../src/contracts/personalAgentHost.js";
import { bindPersonalAgentCanvas, bindPersonalAgentCanvasCalendar, connectPersonalAgentCanvas } from "../../src/entries/personalAgentCanvas.js";
import { feishuPermissionImport, saveFeishuLoginSettings } from "../../src/entries/personalAgentConnectionSettings.js";
import { createPersonalAgentHost } from "../../src/entries/personalAgentHost.js";
import { inspectPersonalAgentReadSources } from "../../src/entries/personalAgentReadSourceCheck.js";
import { CryptoIdGenerator } from "../../src/infrastructure/cryptoIds.js";
import { openPrivateDomainStore, openPrivateDomainStoreReadOnly } from "../../src/infrastructure/sqlite/domainStore.js";
import { SystemClock } from "../../src/infrastructure/systemClock.js";
import { NullSafeLogger } from "../../src/ports/logger.js";
import type { SecretStore } from "../../src/ports/secretStore.js";
import { createHarness } from "../support/harness.js";

it("answers a phone request using Canvas, Feishu and an approved IMAP window through the same host", async () => {
  const root = mkdtempSync(join(tmpdir(), "pi-personal-canvas-"));
  const token = "SYNTHETIC-CANVAS-TOKEN";
  const origin = "https://workbench.example.test:8443";
  const peer = { node_id: "SYNTHETIC-CANVAS-PHONE", user_id: "7210" };
  const actor = { actor_id: "test-local-canvas", surface: "local_workbench", verified: true } as const;
  const clock = new SystemClock();
  const logger = new NullSafeLogger();
  const secretValues = new Map<string, string>();
  let secretReads = 0;
  const secrets: SecretStore = {
    async get(key) { secretReads += 1; return secretValues.get(key) ?? null; },
    async set(key, value) { secretValues.set(key, value); },
    async delete(key) { return secretValues.delete(key); },
  };
  const paths: string[] = [];
  let subject = "synthetic-student";
  let expectedToken = token;
  const fetchImpl: CanvasFetch = async (input, init) => {
    const url = new URL(input);
    expect(url.origin).toBe("https://oc.sjtu.edu.cn");
    expect(url.href).not.toContain(expectedToken);
    expect(init?.method).toBe("GET");
    expect(init?.redirect).toBe("error");
    expect(new Headers(init?.headers).get("authorization")).toBe(`Bearer ${expectedToken}`);
    paths.push(url.pathname);
    if (url.pathname === "/api/v1/users/self") return Response.json({ id: subject });
    if (url.pathname === "/api/v1/planner/items") {
      expect(url.searchParams.get("start_date")).toBe("2026-11-30T16:00:00Z");
      expect(url.searchParams.get("end_date")).toBe("2026-12-14T16:00:00Z");
      return Response.json([{
        course_id: 11, plannable_type: "assignment", plannable_date: "2026-12-01T15:00:00Z",
        plannable: { id: 7, title: "合成期末报告截止", details: "CANVAS-DESCRIPTION-CANARY" },
      }]);
    }
    if (url.pathname === "/api/v1/courses") {
      if (url.searchParams.get("page") === "unique-bookmark") return Response.json([{ id: 11, name: "合成数据科学" }]);
      return Response.json([{ id: 10, name: "合成通识课程" }], {
        headers: {
          link: '<https://oc.sjtu.edu.cn/api/v1/courses?enrollment_state=active&page=unique-bookmark>; rel="next"',
        },
      });
    }
    if (url.pathname === "/api/v1/courses/11/assignments") {
      return Response.json([{ id: 7, course_id: 11, name: "合成期末报告", published: true }]);
    }
    if (url.pathname === "/api/v1/courses/11/assignments/7") {
      return Response.json({
        id: 7,
        course_id: 11,
        name: "合成期末报告",
        published: true,
        due_at: "2026-12-01T15:00:00Z",
        submission_types: ["online_upload"],
        allowed_extensions: ["pdf"],
        description: `<p>比较两个合成数据集并说明方法。</p><script>CANARY-CANVAS-MARKUP</script>`
          + `<p>${"补充说明".repeat(50)}说明末尾。</p>`,
      });
    }
    throw new Error("unexpected Canvas request");
  };
  const profile = (id: string) => ({
    profile_id: id, provider: id, model: `${id}-model`, cwd: join(root, id, "cwd"),
    agent_dir: join(root, id, "agent"), auth_path: join(root, id, "auth.json"), models_path: null,
  });
  const config = parsePersonalAgentHostConfig({
    data_root: join(root, "db"),
    canvas_read: true,
    private_calendar: { source: "canvas", time_zone: "Asia/Shanghai" },
    feishu_oauth: { client_id: "cli_synthetic_course", expected_account_id: "ou_synthetic_student", scopes: ["offline_access", "im:message:readonly"] },
    mobile: {
      origin, rp_id: "workbench.example.test", bind_host: "100.70.1.10", port: 8443,
      cert_path: join(root, "cert.pem"), key_path: join(root, "key.pem"),
    },
    tailscale: { executable: join(root, "tailscale.exe"), peer },
    pi: {
      private: profile("course-local"),
      public: { ...profile("course-public"), session_dir: join(root, "public-sessions"), tool_profile: "chat-only" },
    },
  });
  try {
    const configFile = join(root, "workbench.json");
    const { feishu_oauth: existingFeishu, ...unconfigured } = config;
    writeFileSync(configFile, JSON.stringify(unconfigured));
    const enrolled = saveFeishuLoginSettings(configFile, "cli_synthetic_settings", "ou_synthetic_settings");
    expect(enrolled.feishu_oauth).toMatchObject({
      client_id: "cli_synthetic_settings", expected_account_id: "ou_synthetic_settings",
      scopes: expect.arrayContaining(["offline_access", "im:message.group_msg:get_as_user", "docx:document:readonly"]),
    });
    expect(feishuPermissionImport(enrolled)).toEqual({
      scopes: { tenant: [], user: [
        "offline_access", "im:chat:readonly", "im:message:readonly",
        "im:message.group_msg:get_as_user", "docx:document:readonly",
      ] },
    });
    expect(feishuPermissionImport(config)).toEqual({
      scopes: { tenant: [], user: ["offline_access", "im:message:readonly"] },
    });
    const saved = readFileSync(configFile, "utf8");
    expect(saved).not.toContain("client_secret");
    expect(() => saveFeishuLoginSettings(configFile, "not-an-app-id", "ou_synthetic_settings")).toThrow();
    expect(readFileSync(configFile, "utf8")).toBe(saved);

    const imapProfile = {
      data_root: config.data_root, account_id: "sjtu-synthetic", username: "student@example.test",
      window_start: "2026-11-24T00:00:00.000Z", window_end: "2026-11-25T00:00:00.000Z", max_messages: 1,
    };
    const imapFile = join(root, "imap-profile.json");
    writeFileSync(imapFile, JSON.stringify(imapProfile));
    expect(inspectPersonalAgentReadSources(config)).toMatchObject({
      data_root: { state: "missing", location: "outside_repository" },
      sjtu_imap: { state: "not_configured" },
      canvas: { local_enrollment: "not_enrolled" },
    });
    expect(inspectPersonalAgentReadSources({ ...config, data_root: join(root, "other-db") }, imapFile).sjtu_imap)
      .toMatchObject({ state: "invalid_profile", message: expect.stringContaining("当前工作台的数据根") });
    const store = openPrivateDomainStore({ dataRoot: config.data_root, clock, logger });
    try {
      const deps = { store, clock, logger, ids: new CryptoIdGenerator(), limits: DEFAULT_STORE_LIMITS };
      expect(bindPersonalAgentCanvas(deps, { secrets, fetchImpl })).toBeUndefined();
      await connectPersonalAgentCanvas(deps, actor, token, { secrets, fetchImpl });
      expect(paths).toEqual(["/api/v1/users/self"]);
      expect(store.read((tx) => tx.listCredentials())).toMatchObject([{ scopes: ["read"] }]);
      subject = "different-student";
      expectedToken = "SYNTHETIC-WRONG-OWNER-TOKEN";
      await expect(connectPersonalAgentCanvas(deps, actor, expectedToken, { secrets, fetchImpl }))
        .rejects.toMatchObject({ code: "account_subject_mismatch" });
      expect([...secretValues.values()]).toEqual([token]);
      subject = "synthetic-student";
      expectedToken = token;
      paths.length = 0;
    } finally {
      store.close();
    }

    const inspection = inspectPersonalAgentReadSources(config, imapFile);
    expect(inspection).toEqual({
      data_root: { state: "directory", location: "outside_repository" },
      feishu_oauth: { state: "configured", requested_scope_count: 2 },
      sjtu_imap: { state: "configured", window_start: imapProfile.window_start, window_end: imapProfile.window_end, max_messages: 1 },
      canvas: { local_enrollment: "enrolled" },
    });
    expect(JSON.stringify(inspection)).not.toMatch(/SYNTHETIC-CANVAS-TOKEN|ou_synthetic_student|student@example\.test|synthetic-student/u);
    expect(secretReads).toBe(0);
    expect(paths).toEqual([]);

    const local = fauxProvider({ api: "faux-course-local", provider: "course-local", models: [{ id: "course-local-model" }] });
    const cloud = fauxProvider({ api: "faux-course-cloud", provider: "course-public", models: [{ id: "course-public-model" }] });
    const runtimes = {
      private: await ModelRuntime.create({ authPath: config.pi.private.auth_path, modelsPath: null, refreshOnCreate: false }),
      public: await ModelRuntime.create({ authPath: config.pi.public.auth_path, modelsPath: null, refreshOnCreate: false }),
    };
    runtimes.private.registerNativeProvider(local.provider);
    runtimes.public.registerNativeProvider(cloud.provider);
    local.setResponses([
      (context) => {
        const toolNames = context.messages.flatMap((message) =>
          message.role === "system" ? (message.toolsAdded ?? []).map(({ name }) => name) : []);
        expect(toolNames).toContain("read_feishu_document");
        expect(toolNames).toContain("read_private_calendar");
        expect(toolNames).not.toContain("search_feishu_documents");
        return fauxAssistantMessage([
          fauxToolCall("list_feishu_groups", {}, { id: "feishu-lookup" }),
          fauxToolCall("read_feishu_document", { url: "https://example.feishu.cn/docx/synthetic_course_doc" }, { id: "feishu-document" }),
          fauxToolCall("search_private_workspace", { query: "邮件格式确认" }, { id: "imap-lookup" }),
          fauxToolCall("read_private_calendar", { start_date: "2026-12-01", days: 14 }, { id: "canvas-calendar" }),
        ], { stopReason: "toolUse" });
      },
      (context) => {
        const results = context.messages.filter(({ role }) => role === "toolResult");
        expect(JSON.stringify(results)).toContain("合成课程项目群");
        expect(JSON.stringify(results)).toContain("合成报告可附原始数据");
        expect(JSON.stringify(results)).toContain("老师说明可以提交 PDF");
        expect(JSON.stringify(results)).toContain("合成期末报告截止");
        expect(JSON.stringify(results)).not.toContain("CANVAS-DESCRIPTION-CANARY");
        return fauxAssistantMessage([fauxToolCall("read_private_courses", { operation: "courses", limit: 5, max_pages: 2 })], { stopReason: "toolUse" });
      },
      (context) => {
        const result = context.messages.findLast((message) => message.role === "toolResult");
        expect(result).toMatchObject({ isError: false, content: [{ type: "text", text: expect.stringContaining("合成数据科学") }] });
        expect(JSON.stringify(context.messages)).not.toContain(token);
        expect(JSON.stringify(result)).not.toContain("unique-bookmark");
        return fauxAssistantMessage([fauxToolCall("read_private_courses", {
          operation: "assignments", course_id: "11",
        })], { stopReason: "toolUse" });
      },
      (context) => {
        const result = context.messages.findLast((message) => message.role === "toolResult");
        expect(result).toMatchObject({ isError: false, content: [{ type: "text", text: expect.stringContaining("合成期末报告") }] });
        return fauxAssistantMessage([fauxToolCall("read_private_courses", {
          operation: "assignment", course_id: "11", assignment_id: "7", max_chars: 100,
        })], { stopReason: "toolUse" });
      },
      (context) => {
        const result = context.messages.findLast((message) => message.role === "toolResult");
        expect(result).toMatchObject({
          isError: false,
          content: [{ type: "text", text: expect.stringContaining('"instructions_truncated":true') }],
        });
        const actual = JSON.stringify(result);
        expect(actual).toContain("比较两个合成数据集并说明方法");
        expect(actual).toContain("online_upload");
        expect(actual).toContain("pdf");
        expect(actual).not.toContain("CANARY-CANVAS-MARKUP");
        expect(actual).not.toContain("说明末尾");
        expect(JSON.stringify(context.messages)).not.toContain(token);
        return fauxAssistantMessage("合成期末报告要求比较两个数据集，可上传 PDF。");
      },
    ]);
    const feishuPaths: string[] = [];
    const emailAddress = imapProfile.username;
    const mail = { remote_message_id: "synthetic-mail-1", thread_id: "synthetic-thread-1" };
    const pdfOnPc = Buffer.from("SYNTHETIC-SUBMISSION-DATA");
    const inlinePdf = Buffer.from("INLINE-PHONE-ATTACHMENT-CANARY");
    const chunkedPdf = Buffer.concat([Buffer.alloc(MOBILE_UPLOAD_CHUNK_BYTES, 23), Buffer.from("CHUNKED-PHONE-ATTACHMENT-CANARY")]);
    let mailClosures = 0;
    const host = await createPersonalAgentHost(config, {
      runtimes,
      canvas: { secrets, fetchImpl },
      feishu: {
        expected_account_id: "ou_synthetic_student",
        oauth: {
          account_id: "ou_synthetic_student",
          granted_scopes: ["offline_access", "im:chat:readonly", "im:message:readonly", "im:message.group_msg:get_as_user", "docx:document:readonly"],
          expires_at: "2026-12-01T00:00:00Z",
          accessToken: async () => "SYNTHETIC-FEISHU-TOKEN",
          refresh: async () => undefined,
          revoke: async () => true,
        },
        fetchImpl: async (input, init) => {
          const url = new URL(input);
          expect(init?.method).toBe("GET");
          feishuPaths.push(url.pathname);
          if (url.pathname === "/open-apis/authen/v1/user_info") {
            return Response.json({ code: 0, data: { open_id: "ou_synthetic_student", name: "合成同学" } });
          }
          if (url.pathname === "/open-apis/im/v1/chats") {
            return Response.json({ code: 0, data: {
              items: [{ chat_id: "oc_synthetic_course", name: "合成课程项目群", chat_mode: "group" }], has_more: false,
            } });
          }
          if (url.pathname === "/open-apis/docx/v1/documents/synthetic_course_doc") {
            return Response.json({ code: 0, data: {
              document: { document_id: "synthetic_course_doc", title: "合成报告说明", revision_id: 1 },
            } });
          }
          if (url.pathname === "/open-apis/docx/v1/documents/synthetic_course_doc/raw_content") {
            return Response.json({ code: 0, data: { content: "合成报告可附原始数据" } });
          }
          throw new Error("unexpected Feishu request");
        },
      },
      sjtuImapRead: {
        profile: imapProfile,
        openConnector: async () => ({
          connector_id: SJTU_IMAP_CONNECTOR_ID,
          readSubject: async () => ({ email_address: emailAddress }),
          listWindow: async (input) => {
            expect(input.max_messages).toBe(1);
            expect(input.label_ids).toEqual(["INBOX"]);
            return { messages: [mail], has_more: false };
          },
          readMessage: async (id) => {
            expect(id).toBe(mail.remote_message_id);
            return {
              ...mail, observed_at: "2026-11-24T09:00:00.000Z", subject: "邮件格式确认", from: "teacher@example.test",
              text_plain: "老师说明可以提交 PDF。", html_only: false, body_not_inlined: false, attachments: [],
            };
          },
          readAttachment: async () => { throw new Error("unexpected attachment read"); },
          close: async () => { mailClosures += 1; return true; },
        }),
      },
    });
    try {
      expect(secretReads).toBe(0);
      expect(paths).toEqual([]);
      expect(feishuPaths).toEqual([]);
      const login = await host.handle(new Request(origin + "/mobile/tailscale/session", { method: "POST", headers: { origin } }), peer);
      expect(login.status).toBe(200);
      const cookie = login.headers.get("set-cookie")!.split(";", 1)[0]!;
      const get = (path: string) => host.handle(new Request(origin + path, { headers: { cookie } }), peer);
      const page = await (await get("/mobile/agent/page")).text();
      const csrf = page.match(/name="pi-csrf" content="([^"]+)"/u)![1]!;
      const accepted = await host.handle(new Request(origin + "/mobile/agent", {
        method: "POST",
        headers: { cookie, origin, "content-type": "application/json", [MOBILE_CSRF_HEADER]: csrf },
        body: JSON.stringify({ request_id: "request_host_canvas_read", input: "核对群和邮件，再查数据科学课的期末报告要求，可以提交 PDF 吗？" }),
      }), peer);
      expect(accepted.status).toBe(200);
      const stream = await (await get("/mobile/agent/request_host_canvas_read/events")).text();
      expect(stream).toContain("合成期末报告要求比较两个数据集，可上传 PDF");
      expect(stream).not.toContain(token);
      expect(stream).not.toContain("CANARY-CANVAS-MARKUP");
      expect(stream).not.toContain("SYNTHETIC-FEISHU-TOKEN");
      expect(feishuPaths.sort()).toEqual([
        "/open-apis/authen/v1/user_info", "/open-apis/authen/v1/user_info",
        "/open-apis/docx/v1/documents/synthetic_course_doc", "/open-apis/docx/v1/documents/synthetic_course_doc/raw_content",
        "/open-apis/im/v1/chats",
      ]);
      expect(secretReads).toBe(4);
      expect(paths).toEqual([
        "/api/v1/users/self", "/api/v1/planner/items",
        "/api/v1/users/self", "/api/v1/courses", "/api/v1/courses",
        "/api/v1/users/self", "/api/v1/courses/11/assignments",
        "/api/v1/users/self", "/api/v1/courses/11/assignments/7",
      ]);

      const selectedFile = join(root, "本次报告.pdf");
      const wrongFormat = join(root, "本次报告.txt");
      writeFileSync(selectedFile, pdfOnPc);
      writeFileSync(wrongFormat, "SYNTHETIC-UNSUPPORTED-FORMAT");
      const target = { course_id: "11", assignment_id: "7" };
      const selections = [{ index: 1, name: "手机附表.pdf" }, { index: 2, name: "扫描附录.pdf" }];
      const prepare = () => fauxToolCall("prepare_private_course_upload", {
        ...target, paths: [selectedFile], attachments: selections,
      });
      const prepareToolResults: unknown[] = [];
      local.setResponses([
        () => fauxAssistantMessage([
          fauxToolCall("prepare_private_course_upload", { ...target, paths: [wrongFormat] }),
          fauxToolCall("prepare_private_course_upload", { ...target, attachments: [{ index: 2, name: "手机附表.pdf" }] }),
        ], { stopReason: "toolUse" }),
        (context) => {
          prepareToolResults.push(...context.messages.filter(({ role }) => role === "toolResult").slice(-2));
          return fauxAssistantMessage([prepare(), prepare()], { stopReason: "toolUse" });
        },
        (context) => {
          const results = context.messages.filter(({ role }) => role === "toolResult").slice(-2);
          prepareToolResults.push(...results);
          return fauxAssistantMessage("合成报告已准备，尚未上传或提交。");
        },
      ]);
      const prepareRequestId = "request_host_canvas_prepare";
      const uploadId = randomUUID();
      const uploadPath = `/mobile/agent/${prepareRequestId}/uploads/${uploadId}`;
      const headers = { cookie, origin, [MOBILE_CSRF_HEADER]: csrf };
      const chunks = [chunkedPdf.subarray(0, MOBILE_UPLOAD_CHUNK_BYTES), chunkedPdf.subarray(MOBILE_UPLOAD_CHUNK_BYTES)];
      const registered = await host.handle(new Request(origin + uploadPath, {
        method: "POST", headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({
          name: selections[1]!.name, mime_type: "application/pdf", byte_length: chunkedPdf.length,
          chunks: chunks.map((part) => createHash("sha256").update(part).digest("hex")),
        }),
      }), peer);
      expect(registered.status).toBe(200);
      for (const [index, part] of chunks.entries()) {
        const saved = await host.handle(new Request(`${origin}${uploadPath}?offset=${index * MOBILE_UPLOAD_CHUNK_BYTES}`, {
          method: "PUT", headers: { ...headers, "content-type": "application/octet-stream" }, body: Uint8Array.from(part),
        }), peer);
        expect(saved.status).toBe(200);
      }
      const staged = await host.handle(new Request(origin + "/mobile/agent", {
        method: "POST", headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({ request_id: prepareRequestId, parent_request_id: "request_host_canvas_read",
          input: "根据刚才的作业要求，用电脑上的本次报告.pdf 和手机选的两个文件准备预览。",
          files: [{ name: selections[0]!.name, mime_type: "application/pdf", data: inlinePdf.toString("base64") }],
          upload_ids: [uploadId],
        }),
      }), peer);
      expect(staged.status).toBe(200);
      const preparationEvents = await (await get(`/mobile/agent/${prepareRequestId}/events`)).text();
      expect(prepareToolResults).toHaveLength(4);
      expect(prepareToolResults.slice(0, 2)).toMatchObject([{ isError: true }, { isError: true }]);
      expect(JSON.stringify(prepareToolResults[1])).toContain("附件名称与序号不符");
      for (const result of prepareToolResults.slice(2)) {
        expect(result).toMatchObject({ isError: false, content: [{ type: "text", text: expect.stringContaining('"status":"prepared"') }] });
        expect(JSON.stringify(result)).not.toMatch(/SYNTHETIC-SUBMISSION-DATA|SYNTHETIC-CANVAS-TOKEN|upload_[a-z0-9]/u);
      }
      const preparation = await (await get(`/mobile/agent/${prepareRequestId}`)).json();
      expect(preparation).toMatchObject({ request: { artifacts: [{
        kind: "course_upload_plan", label: "合成期末报告", link_state: "current",
        course_upload: { due_at: "2026-12-01T15:00:00Z", files: [
          { name: "本次报告.pdf", byte_length: pdfOnPc.length },
          { name: "手机附表.pdf", byte_length: inlinePdf.length },
          { name: "扫描附录.pdf", byte_length: chunkedPdf.length },
        ] },
      }] } });
      const resultPage = await (await get(`/mobile/agent/${prepareRequestId}/page`)).text();
      expect(resultPage).toContain("作业文件预览");
      expect(resultPage).toContain("本次报告.pdf");
      expect(resultPage).toContain("尚未上传或提交");
      expect(resultPage + preparationEvents).not.toMatch(/SYNTHETIC-SUBMISSION-DATA|PHONE-ATTACHMENT-CANARY|SYNTHETIC-CANVAS-TOKEN|本次报告\.txt/u);
      expect(paths.slice(9).sort()).toEqual([
        ...Array<string>(3).fill("/api/v1/users/self"), ...Array<string>(3).fill("/api/v1/courses/11/assignments/7"),
      ].sort());
      expect(cloud.state.callCount).toBe(0);
    } finally {
      await host.close();
    }
    const review = openPrivateDomainStoreReadOnly({ dataRoot: config.data_root, logger });
    try {
      const plans = review.read((tx) => tx.listCourseUploadPlans());
      expect(plans).toMatchObject([{ state: "prepared", files: [pdfOnPc, inlinePdf, chunkedPdf].map((bytes) => ({
        byte_length: bytes.length,
        digest_sha256: createHash("sha256").update(bytes).digest("hex"),
      })) }]);
    } finally {
      review.close();
    }
    expect(mailClosures).toBe(1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("invalidates the Canvas calendar snapshot as soon as local access changes", async () => {
  const fixture = createHarness({ start: "2026-12-01T00:00:00.000Z" });
  const secretsByTarget = new Map<string, string>();
  const secrets: SecretStore = {
    async get(target) { return secretsByTarget.get(target) ?? null; },
    async set(target, value) { secretsByTarget.set(target, value); },
    async delete(target) { return secretsByTarget.delete(target); },
  };
  let markSubjectStarted!: () => void;
  let finishSubject!: (response: Response) => void;
  const subjectStarted = new Promise<void>((resolve) => { markSubjectStarted = resolve; });
  const subjectResponse = new Promise<Response>((resolve) => { finishSubject = resolve; });
  let delaySubject = false;
  let plannerCalls = 0;
  const fetchImpl: CanvasFetch = async (input) => {
    const url = new URL(input);
    if (url.pathname === "/api/v1/users/self") {
      if (delaySubject) {
        markSubjectStarted();
        return subjectResponse;
      }
      return Response.json({ id: "synthetic-learner" });
    }
    expect(url.pathname).toBe("/api/v1/planner/items");
    expect(url.searchParams.get("filter")).toBe("incomplete_items");
    plannerCalls += 1;
    return Response.json([{
      course_id: 11, plannable_type: "assignment", plannable_date: "2026-12-01T15:00:00Z",
      plannable: { id: 7, title: "合成课作业截止" },
    }]);
  };
  try {
    const options = { secrets, fetchImpl };
    const accounts = new ConnectorAccountService(fixture.deps, new ConnectorRegistry([canvasManifest]));
    await connectPersonalAgentCanvas(fixture.deps, fixture.actor, "synthetic-calendar-access", options);
    const calendar = bindPersonalAgentCanvasCalendar(fixture.deps, options);
    const window = { start_date: "2026-12-01", end_date: "2026-12-02", time_zone: "Asia/Shanghai", limit: 20 };
    const mayUseSnapshot = () => fixture.store.read(calendar.canUseSnapshot);
    await calendar.refresh(window);
    expect(mayUseSnapshot()).toBe(true);
    expect(calendar.readOccurrences(window)).toMatchObject({ status: "ok", events: [{ event: { title: "合成课作业截止" } }] });

    const [account] = fixture.store.read((tx) => tx.listAccounts());
    if (account === undefined) throw new Error("missing Canvas account");
    const paused = accounts.pause(fixture.actor, { account_id: account.account_id, expected_revision: account.revision });
    expect(mayUseSnapshot()).toBe(false);
    const resumed = accounts.resume(fixture.actor, { account_id: paused.account_id, expected_revision: paused.revision });
    expect(mayUseSnapshot()).toBe(false);
    await calendar.refresh(window);
    expect(mayUseSnapshot()).toBe(true);

    delaySubject = true;
    const refresh = calendar.refresh(window);
    try {
      await subjectStarted;
      accounts.revoke(fixture.actor, { account_id: resumed.account_id, expected_revision: resumed.revision });
      expect(mayUseSnapshot()).toBe(false);
    } finally {
      finishSubject(Response.json({ id: "synthetic-learner" }));
      await refresh;
    }
    expect(plannerCalls).toBe(2);
    expect(calendar.readOccurrences(window)).toEqual({ status: "unavailable" });
    await expect(calendar.read(window)).rejects.toMatchObject({ code: "account_revoked" });
  } finally {
    fixture.cleanup();
  }
});

it("refreshes the Canvas calendar while one Pi proposal is still being researched", async () => {
  const fixture = createHarness({ start: "2026-12-01T00:00:00.000Z" });
  const { root, clock } = fixture;
  const origin = "https://workbench.example.test:8443";
  const peer = { node_id: "SYNTHETIC-CALENDAR-REFRESH", user_id: "7301" };
  let token: string | null = null;
  const secrets: SecretStore = {
    async get() { return token; },
    async set(_target, value) { token = value; },
    async delete() {
      const existed = token !== null;
      token = null;
      return existed;
    },
  };
  const item = (id: number, at: string, title: string) => ({
    course_id: 11, plannable_type: "assignment", plannable_date: at, plannable: { id, title },
  });
  const first = item(7, "2026-12-01T10:00:00Z", "合成近期作业");
  const second = item(8, "2026-12-01T11:00:00Z", "合成后续作业");
  let plannerItems = [first, second];
  let plannerCalls = 0;
  const fetchImpl: CanvasFetch = async (url, init) => {
    expect(init?.method).toBe("GET");
    if (new URL(url).pathname === "/api/v1/users/self") return Response.json({ id: "synthetic-learner" });
    expect(new URL(url).pathname).toBe("/api/v1/planner/items");
    expect(new URL(url).searchParams.get("filter")).toBe("incomplete_items");
    plannerCalls += 1;
    return Response.json(plannerItems);
  };
  const canvas = { secrets, fetchImpl };
  let finishResearch!: () => void;
  const release = new Promise<void>((resolve) => { finishResearch = resolve; });
  let host: Awaited<ReturnType<typeof createPersonalAgentHost>> | undefined;
  try {
    await connectPersonalAgentCanvas(fixture.deps, fixture.actor, "synthetic-canvas-token", canvas);
    fixture.store.close();
    const lane = async (name: string) => {
      const authPath = join(root, `${name}-auth.json`);
      const runtime = await ModelRuntime.create({ authPath, modelsPath: null, refreshOnCreate: false });
      const provider = fauxProvider({ api: `faux-refresh-${name}`, provider: name, models: [{ id: "synthetic" }] });
      runtime.registerNativeProvider(provider.provider);
      return { runtime, provider, profile: {
        profile_id: name, provider: name, model: "synthetic", cwd: join(root, `${name}-cwd`),
        agent_dir: join(root, `${name}-agent`), auth_path: authPath, models_path: null,
      } };
    };
    const local = await lane("calendar-refresh-private");
    const cloud = await lane("calendar-refresh-public");
    const record = (title: string) => fauxAssistantMessage([fauxToolCall("record_proactive_prompts", {
      proposal: { title, overview: "先整理提交材料。", facts: ["Canvas 有一项作业。"],
        action_steps: ["核对附件。"], prompt: "整理作业材料供确认。" },
    })], { stopReason: "toolUse" });
    local.provider.setResponses([
      record(first.plannable.title), fauxAssistantMessage("已准备提案。"),
      async () => { await release; return record(second.plannable.title); },
      fauxAssistantMessage("已准备后续提案。"),
    ]);
    const workbench = await createPersonalAgentHost({
      data_root: root, canvas_read: true, proactive_research_scope: "calendar_only",
      private_calendar: { source: "canvas", time_zone: "Asia/Shanghai", suggest_upcoming: true, lookahead_days: 14 },
      mobile: { origin, rp_id: "workbench.example.test", bind_host: "100.70.1.10", port: 8443,
        cert_path: join(root, "unused.pem"), key_path: join(root, "unused-key.pem") },
      tailscale: { executable: join(root, "unused.exe"), peer },
      pi: { private: local.profile, public: { ...cloud.profile, session_dir: join(root, "sessions") } },
    }, { canvas, clock, runtimes: { private: local.runtime, public: cloud.runtime } });
    host = workbench;
    clock.advanceMs(30 * 60_000);
    await workbench.runProactiveCycle();
    expect(local.provider.state.callCount).toBe(2);
    const login = await workbench.handle(new Request(origin + "/mobile/tailscale/session", {
      method: "POST", headers: { origin },
    }), peer);
    expect(login.status).toBe(200);
    const cookie = login.headers.get("set-cookie")?.split(";", 1)[0] ?? "";
    const page = async (path: string) => (await workbench.handle(new Request(origin + path, { headers: { cookie } }), peer)).text();
    const href = (await page("/mobile")).match(/href="(\/mobile\/agent\/page\?prompt_id=[^"]+)"/u)?.[1];
    if (href === undefined) throw new Error("missing first calendar proposal");

    const research = workbench.runProactiveCycle();
    await vi.waitFor(() => expect(local.provider.state.callCount).toBe(3));
    clock.advanceMs(120_000);
    const refresh = workbench.runProactiveCycle();
    const duplicate = workbench.runProactiveCycle();
    await vi.waitFor(async () => expect(await page(href)).toContain(first.plannable.title));
    expect(plannerCalls).toBe(3);
    expect(local.provider.state.callCount).toBe(3);

    plannerItems = [second];
    clock.advanceMs(60_000);
    const changed = workbench.runProactiveCycle();
    await vi.waitFor(async () => expect(await page("/mobile")).not.toContain(href));
    expect(plannerCalls).toBe(4);
    expect(local.provider.state.callCount).toBe(3);

    finishResearch();
    await Promise.all([research, refresh, duplicate, changed]);
    expect(await page("/mobile")).toContain(second.plannable.title);
    expect(local.provider.state.callCount).toBe(4);
    expect(cloud.provider.state.callCount).toBe(0);
  } finally {
    finishResearch();
    await host?.close();
    fixture.cleanup();
  }
});
