import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { fauxAssistantMessage, fauxProvider, fauxToolCall, type FauxResponseStep } from "@earendil-works/pi-ai/compat";
import { expect, it } from "vitest";
import { MOBILE_CSRF_HEADER } from "../../src/contracts/mobileHttp.js";
import { pairedDeviceActor } from "../../src/application/support.js";
import { makeDeviceId } from "../../src/contracts/ids.js";
import { localMobileResults } from "../../src/entries/localMobileResults.js";
import { createPersonalAgentHost, runMobileResultsCommand } from "../../src/entries/personalAgentHost.js";
import { privatePcFileSource } from "../../src/infrastructure/files/privatePcFileSource.js";
import { createPrivatePcFileTools } from "../../src/application/privatePcFileAgentTools.js";
import { openPrivateDomainStoreReadOnly } from "../../src/infrastructure/sqlite/domainStore.js";
import { NullSafeLogger } from "../../src/ports/logger.js";
import { syntheticChineseCidPdf, syntheticPdf } from "../support/pdfFixtures.js";
import { syntheticDocumentArchive, syntheticDocx, syntheticLargeXlsx, syntheticPptx, syntheticXlsx } from "../support/officeFixtures.js";
import { privatePdfPreview, readPrivatePdfPage } from "../../src/adapters/documents/pdfDocument.js";
import { readPrivateOfficeSection, readPrivateWorkbookWindow } from "../../src/adapters/documents/officeText.js";
import { readPrivateArchive } from "../../src/adapters/documents/zipArchive.js";
import { MOBILE_AGENT_MAX_FILE_BYTES, type MobileAttachmentSavePreview } from "../../src/contracts/mobile.js";
import { MOBILE_UPLOAD_CHUNK_BYTES, MOBILE_UPLOAD_MAX_BYTES } from "../../src/contracts/mobileUploads.js";

const ORIGIN = "https://workbench.example.test:8443";
const PEER = { node_id: "PC-FILES-TEST-PHONE", user_id: "7420" };
const FIRST_TEXT = "PC-OLD: 周一截止";
const UPDATED_TEXT = "PC-LATEST: 改到周五";

function toolResult(context: Parameters<Extract<FauxResponseStep, (...args: never[]) => unknown>>[0]) {
  const message = context.messages.findLast((entry) => entry.role === "toolResult");
  const block = message?.content.find(({ type }) => type === "text");
  if (block?.type !== "text") throw new Error("missing tool result");
  return JSON.parse(block.text) as {
    matches?: { file_id: string; name: string; relative_path: string; byte_length?: number; modified_at?: string;
      requested_at?: string; section?: number; row?: number; column?: number; match_offset?: number }[];
    content?: string;
    next_offset?: number;
    status?: string;
    byte_length?: number;
    modified_at?: string;
    attachments?: { name: string; attachment_id: string }[];
    files?: { name: string; file_ref: string }[];
    events?: { title: string; start: string }[];
    start_date?: string;
  };
}

it("finds current shared PC files from a phone and returns the exact version read", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "pi-pc-files-")));
  let legacySharedLink = "";
  try {
    const shared = join(root, "shared");
    mkdirSync(join(shared, "归档"), { recursive: true });
    const original = join(shared, "项目计划.md");
    const removed = join(shared, "项目旧说明.md");
    writeFileSync(original, FIRST_TEXT);
    writeFileSync(removed, "删除的旧资料");
    const outside = join(root, "outside");
    mkdirSync(outside);
    writeFileSync(join(outside, "项目未共享.md"), "PC-OUTSIDE-CANARY");
    const largeLocalPath = join(outside, "整机大文件.txt");
    const largeLocalBytes = MOBILE_UPLOAD_MAX_BYTES + 1;
    const largeLocalPrefix = "SYNTHETIC-LARGE-PC-FILE";
    writeFileSync(largeLocalPath, largeLocalPrefix);
    truncateSync(largeLocalPath, largeLocalBytes);
    const largePcRequestId = "request_large_whole_pc";
    let largePcLink: string | undefined;
    const temporarilyShared = join(root, "temporarily-shared");
    mkdirSync(temporarilyShared);
    writeFileSync(join(temporarilyShared, "已撤销资料.md"), "PC-REVOKED-SHARE");
    const legacyCompatibilityRoot = join(root, "legacy-compatibility");
    mkdirSync(legacyCompatibilityRoot);
    const calendarPath = join(root, "agenda.ics");
    writeFileSync(calendarPath, ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Pi//Synthetic//EN", "BEGIN:VEVENT",
      "UID:INTERNAL-ICS-UID", "DTSTART:20261123T013000Z", "DTEND:20261123T020000Z", "SUMMARY:课程答疑",
      "DESCRIPTION:PRIVATE-CALENDAR-DESCRIPTION", "END:VEVENT", "END:VCALENDAR", ""].join("\r\n"));

    const publicRuntime = await ModelRuntime.create({ authPath: join(root, "public-auth.json"), modelsPath: null, refreshOnCreate: false });
    const privateRuntime = await ModelRuntime.create({ authPath: join(root, "private-auth.json"), modelsPath: null, refreshOnCreate: false });
    const cloud = fauxProvider({ api: "faux-pc-cloud", provider: "pc-cloud", models: [{ id: "pc-cloud-model" }] });
    const local = fauxProvider({ api: "faux-pc-local", provider: "pc-local", models: [{ id: "pc-local-model", input: ["text", "image"] }] });
    publicRuntime.registerNativeProvider(cloud.provider);
    privateRuntime.registerNativeProvider(local.provider);
    const config = {
      data_root: join(root, "database"),
      mobile: {
        origin: ORIGIN, rp_id: "workbench.example.test", bind_host: "100.75.0.25", port: 8443,
        cert_path: join(root, "unused.pem"), key_path: join(root, "unused-key.pem"),
      },
      tailscale: { executable: join(root, "unused.exe"), peer: PEER },
      private_pc_folders: [
        { id: "projects", path: shared, label: "项目资料" },
        { id: "temporary", path: temporarilyShared, label: "临时资料" },
        { id: "compatibility", path: legacyCompatibilityRoot, label: "兼容资料" },
      ],
      private_calendar: { path: calendarPath, time_zone: "Asia/Shanghai" },
      pi: {
        public: { profile_id: "pc-public", provider: "pc-cloud", model: "pc-cloud-model", cwd: join(root, "public-cwd"),
          agent_dir: join(root, "public-agent"), session_dir: join(root, "public-sessions"), auth_path: join(root, "public-auth.json"), models_path: null },
        private: { profile_id: "pc-private", provider: "pc-local", model: "pc-local-model", cwd: join(root, "private-cwd"),
          agent_dir: join(root, "private-agent"), auth_path: join(root, "private-auth.json"), models_path: null },
      },
    };
    const options = { clock: { now: () => "2026-11-22T17:10:00.000Z" }, runtimes: { public: publicRuntime, private: privateRuntime } };
    const legacyOptions = (folders: typeof config.private_pc_folders) => ({
      ...options,
      privateToolProviders: [createPrivatePcFileTools(privatePcFileSource(folders), {
        read_pdf_page: readPrivatePdfPage,
        render_pdf_page: privatePdfPreview.render,
        read_office_section: readPrivateOfficeSection,
        read_workbook_window: readPrivateWorkbookWindow,
        read_archive: readPrivateArchive,
      })],
    });
    const host = await createPersonalAgentHost(config, legacyOptions(config.private_pc_folders));

    try {
      const login = await host.handle(new Request(`${ORIGIN}/mobile/tailscale/session`, { method: "POST", headers: { origin: ORIGIN } }), PEER);
      expect(login.status).toBe(200);
      const cookie = login.headers.get("set-cookie")?.split(";", 1)[0];
      if (cookie === undefined) throw new Error("missing phone session");
      const get = (path: string, accept = "*/*") => host.handle(new Request(`${ORIGIN}${path}`, { headers: { cookie, accept } }), PEER);
      const firstForm = await get("/mobile/agent/page");
      const csrf = (await firstForm.text()).match(/name="pi-csrf" content="([^"]+)"/u)?.[1];
      if (csrf === undefined) throw new Error("missing phone CSRF token");
      async function submit(id: string, input: string, uploadIds?: readonly string[], parent?: string) {
        const request = new Request(`${ORIGIN}/mobile/agent`, {
          method: "POST", headers: { cookie: cookie!, origin: ORIGIN, "content-type": "application/json", [MOBILE_CSRF_HEADER]: csrf! },
          body: JSON.stringify({ request_id: id, input, upload_ids: uploadIds, parent_request_id: parent }),
        });
        expect((await host.handle(request, PEER)).status).toBe(200);
      }
      async function ask(id: string, input: string, uploadIds?: readonly string[]) {
        await submit(id, input, uploadIds);
        return (await get(`/mobile/agent/${id}/events`)).text();
      }

      const legacyStablePath = join(legacyCompatibilityRoot, "共享兼容.txt");
      writeFileSync(legacyStablePath, "LEGACY-SHARED-LINK");
      local.setResponses([
        fauxAssistantMessage([fauxToolCall("search_private_pc_files", { query: "共享兼容" })], { stopReason: "toolUse" }),
        (context) => fauxAssistantMessage([fauxToolCall("use_private_pc_file", {
          operation: "open", file_id: toolResult(context).matches![0]!.file_id,
        })], { stopReason: "toolUse" }),
        fauxAssistantMessage("已打开旧共享文件。"),
      ]);
      expect(await ask("request_legacy_shared_link", "打开共享兼容.txt。")).toContain("已打开旧共享文件。");
      const legacySharedPage = await (await get("/mobile/agent/request_legacy_shared_link/page")).text();
      legacySharedLink = legacySharedPage.match(
        /href="(\/mobile\/agent\/request_legacy_shared_link\/pc-file\/[^/]+)\/preview"/u,
      )?.[1] ?? "";
      expect(legacySharedLink).not.toBe("");

      const pdfTheory = join(outside, "合成理论讲义.pdf");
      const theoryPages = ["理论题一：解释工作台如何定位文件。", "理论题二：说明为何要记录来源页码。"];
      writeFileSync(pdfTheory, syntheticChineseCidPdf(theoryPages));
      let foundTheory = "";
      local.setResponses([
        (context) => {
          expect(JSON.stringify(context.messages.filter((msg) => msg.role === "system"))).toContain("read_local_pc_pdf");
          return fauxAssistantMessage([fauxToolCall("find", { path: root, pattern: "*理论讲义*.pdf", budget_ms: 4_000 })], { stopReason: "toolUse" });
        },
        (context) => {
          const [result, diagnostics] = context.messages.findLast((msg) => msg.role === "toolResult")?.content ?? [];
          if (result?.type !== "text" || diagnostics?.type !== "text") throw new Error("missing PDF search result");
          const search = JSON.parse(diagnostics.text) as { directory: string };
          expect(search).toMatchObject({ directory: root, matched: true, limited: false, elapsed_ms: expect.any(Number) });
          foundTheory = join(search.directory, result.text.trim());
          expect(foundTheory).toBe(pdfTheory);
          return fauxAssistantMessage([fauxToolCall("read", { path: `@${join("..", "outside", "合成理论讲义.pdf")}` })],
            { stopReason: "toolUse" });
        },
        (context) => {
          expect(toolResult(context)).toMatchObject({ status: "ok", page: 1, page_count: 2, content: theoryPages[0] });
          return fauxAssistantMessage([fauxToolCall("read_local_pc_pdf", { path: foundTheory, page: 1, max_chars: 4 })],
            { stopReason: "toolUse" });
        },
        (context) => {
          const first = toolResult(context);
          expect(first).toMatchObject({ status: "ok", page: 1, page_count: 2, content: "理论题一", next_offset: 4 });
          if (first.next_offset === undefined) throw new Error("missing PDF text continuation");
          return fauxAssistantMessage([fauxToolCall("read_local_pc_pdf", { path: foundTheory, page: 1, offset: first.next_offset })],
            { stopReason: "toolUse" });
        },
        (context) => {
          expect(toolResult(context)).toMatchObject({ page: 1, content: theoryPages[0]!.slice(4), truncated: false });
          return fauxAssistantMessage([fauxToolCall("read_local_pc_pdf", { path: foundTheory, page: 2 })], { stopReason: "toolUse" });
        },
        (context) => {
          expect(toolResult(context)).toMatchObject({ page: 2, page_count: 2, content: theoryPages[1] });
          writeFileSync(pdfTheory, syntheticChineseCidPdf(["已替换讲义。"]));
          return fauxAssistantMessage([fauxToolCall("read_local_pc_pdf", { path: foundTheory, page: 1 })], { stopReason: "toolUse" });
        },
        (context) => {
          expect(toolResult(context)).toMatchObject({ status: "file_changed_or_unavailable" });
          return fauxAssistantMessage("第 1、2 页已读取，原件随后发生变化。");
        },
      ]);
      const theoryResponse = await ask("request_whole_pc_cid_pdf", "找一下文件名含理论讲义的 PDF，逐页核对理论题。");
      expect(theoryResponse).toContain("第 1、2 页已读取，原件随后发生变化。");
      expect(theoryResponse).not.toContain(JSON.stringify(root).slice(1, -1));

      const pcDocument = join(outside, "电脑会议纪要.docx");
      const pcSlides = join(outside, "电脑会议演示.pptx");
      const pcWorkbook = join(outside, "电脑会议预算.xlsx");
      writeFileSync(pcDocument, syntheticDocx());
      writeFileSync(pcSlides, syntheticPptx());
      writeFileSync(pcWorkbook, syntheticLargeXlsx());
      const officeRead = (args: Record<string, string | number | Record<string, number>>) =>
        fauxAssistantMessage([fauxToolCall("read_local_pc_office", args)], { stopReason: "toolUse" });
      const ordinaryRead = (path: string) => fauxAssistantMessage([fauxToolCall("read", { path })], { stopReason: "toolUse" });
      const officeReads: ReturnType<typeof toolResult>[] = [];
      local.setResponses([
        (context) => {
          expect(JSON.stringify(context.messages.filter((msg) => msg.role === "system"))).toContain("Use read_local_pc_office");
          return ordinaryRead(`@${join("..", "outside", "电脑会议纪要.docx")}`);
        },
        (context) => {
          const firstGroup = toolResult(context);
          officeReads.push(firstGroup);
          expect(firstGroup).toMatchObject({ status: "ok", section: 1, section_count: 2, content: expect.stringContaining("Filler 1\n") });
          return officeRead({ path: pcDocument, section: 2 });
        },
        (context) => {
          const document = toolResult(context);
          officeReads.push(document);
          expect(document).toMatchObject({ status: "ok", section: 2, section_count: 2, content: "DOCX-CANARY 第 21 段 <草稿>\n" });
          return ordinaryRead(pcSlides);
        },
        (context) => {
          const cover = toolResult(context);
          officeReads.push(cover);
          expect(cover).toMatchObject({ status: "ok", section: 1, section_count: 2, content: "Cover\n" });
          return officeRead({ path: pcSlides, section: 2 });
        },
        (context) => {
          const slides = toolResult(context);
          officeReads.push(slides);
          expect(slides).toMatchObject({ status: "ok", section: 2, section_count: 2, content: "PPTX-CANARY 项目计划\n" });
          return ordinaryRead(pcWorkbook);
        },
        (context) => {
          const firstSheet = toolResult(context);
          officeReads.push(firstSheet);
          expect(firstSheet).toMatchObject({ status: "ok", section: 1, title: "封面", worksheet: { rows: [["COVER-CANARY"]] } });
          return officeRead({ path: pcWorkbook, section: 2, worksheet: { row: 20_000, column: 27, row_count: 1, column_count: 3 } });
        },
        (context) => {
          const workbook = toolResult(context);
          officeReads.push(workbook);
          expect(workbook).toMatchObject({ status: "ok", section: 2, title: "预算", worksheet: {
            rowNumbers: [20_000], rows: [["预算 <批次>", null, "150"]], nextRow: 20_010,
          } });
          expect(JSON.stringify(workbook)).not.toContain("OUTSIDE-WINDOW-CANARY");
          writeFileSync(pcDocument, syntheticDocx(50));
          return fauxAssistantMessage([fauxToolCall("attach_local_pc_file", { path: pcDocument, operation: "open" })], { stopReason: "toolUse" });
        },
        (context) => {
          expect(toolResult(context)).toEqual({ status: "file_changed_or_unavailable" });
          return fauxAssistantMessage([fauxToolCall("attach_local_pc_file", { path: pcWorkbook, operation: "open" })], { stopReason: "toolUse" });
        },
        (context) => {
          expect(toolResult(context)).toMatchObject({ status: "linked", name: "电脑会议预算.xlsx" });
          return fauxAssistantMessage("已核对纪要、演示和预算，可打开预算原件。");
        },
      ]);
      const officeRequest = "request_whole_pc_office";
      const officeResponse = await ask(officeRequest, "核对电脑上的会议纪要、演示和预算，附上预算的在线原件。");
      expect(officeResponse, JSON.stringify(officeReads)).toContain("已核对纪要、演示和预算，可打开预算原件。");
      expect(officeResponse).not.toContain('"outputs"');
      expect(officeResponse).not.toContain(JSON.stringify(root).slice(1, -1));
      const officePage = await (await get(`/mobile/agent/${officeRequest}/page`)).text();
      const officePreview = officePage.match(/href="(\/mobile\/agent\/request_whole_pc_office\/pc-file\/[^/]+\/preview)"/u)?.[1];
      if (officePreview === undefined) throw new Error("missing workbook preview");
      expect(await (await get(`${officePreview}?section=2&row=20000&column=27`)).text()).toContain("预算 &lt;批次&gt;");

      const pcOriginal = join(outside, "整机合成报告.pdf");
      const pcOriginalBytes = Buffer.from(syntheticPdf());
      writeFileSync(pcOriginal, pcOriginalBytes);
      const inspectOutput = (args: Record<string, number> = {}) =>
        fauxAssistantMessage([fauxToolCall("inspect_current_output", args)], { stopReason: "toolUse" });
      local.setResponses([
        inspectOutput(),
        (context) => {
          expect(toolResult(context)).toEqual({ outputs: [] });
          return fauxAssistantMessage([fauxToolCall("find", { path: root, pattern: "整机合成报告.pdf" })], { stopReason: "toolUse" });
        },
        (context) => {
          const result = context.messages.findLast((entry) => entry.role === "toolResult")?.content[0];
          if (result?.type !== "text") throw new Error("missing local file search result");
          expect(result.text.trim()).toBe("outside/整机合成报告.pdf");
          return fauxAssistantMessage([fauxToolCall("attach_local_pc_file", { path: join(root, result.text.trim()) })],
            { stopReason: "toolUse" });
        },
        (context) => {
          expect(toolResult(context)).toEqual({ status: "attached", name: "整机合成报告.pdf", mime_type: "application/pdf",
            byte_length: pcOriginalBytes.length });
          return inspectOutput();
        },
        (context) => {
          expect(toolResult(context)).toEqual({ outputs: [{ index: 1, kind: "file", name: "整机合成报告.pdf",
            mime_type: "application/pdf", byte_length: pcOriginalBytes.length }] });
          return inspectOutput({ index: 1, page: 2 });
        },
        (context) => {
          expect(toolResult(context)).toMatchObject({ status: "ok", page: 2, content: "Page two: submit Friday" });
          return fauxAssistantMessage("已将电脑上的合成报告附到本次答复。");
        },
      ]);
      const attachedPcId = "request_whole_pc_attach";
      const attachedPcStream = await ask(attachedPcId, "找到整机合成报告.pdf，附上原件。");
      expect(attachedPcStream).toContain("已将电脑上的合成报告附到本次答复");
      expect(attachedPcStream).not.toContain(JSON.stringify(root).slice(1, -1));
      const attachedPcOutput = `/mobile/agent/${attachedPcId}/output/1`;

      const openPcPdfId = "request_open_whole_pc_pdf";
      local.setResponses([
        fauxAssistantMessage([fauxToolCall("read_local_pc_pdf", { path: pcOriginal, page: 3 })], { stopReason: "toolUse" }),
        (context) => {
          expect(toolResult(context)).toMatchObject({ status: "no_page_text", page: 3, page_count: 3, visual_available: true });
          return fauxAssistantMessage([fauxToolCall("read_local_pc_pdf", { path: pcOriginal, page: 3, pdf_mode: "image" })],
            { stopReason: "toolUse" });
        },
        (context) => {
          expect(toolResult(context)).toMatchObject({ status: "ok", page: 3, mode: "image" });
          const result = context.messages.findLast((entry) => entry.role === "toolResult");
          expect(result?.content).toContainEqual(expect.objectContaining({ type: "image", mimeType: "image/png" }));
          return fauxAssistantMessage([fauxToolCall("attach_local_pc_file", { path: pcOriginal, operation: "open" })],
            { stopReason: "toolUse" });
        },
        (context) => {
          expect(toolResult(context)).toMatchObject({ status: "linked", name: "整机合成报告.pdf" });
          return fauxAssistantMessage("可以预览电脑上的 PDF。");
        },
      ]);
      const openedPdf = await ask(openPcPdfId, "直接预览电脑上的整机合成报告。");
      expect(openedPdf).toContain("可以预览电脑上的 PDF");
      expect(openedPdf).not.toContain('"outputs"');
      const openPcPdfPage = await (await get(`/mobile/agent/${openPcPdfId}/page`)).text();
      const openPdfPreview = openPcPdfPage.match(/href="(\/mobile\/agent\/request_open_whole_pc_pdf\/pc-file\/[^/]+\/preview)"/u)?.[1];
      if (openPdfPreview === undefined) throw new Error("missing live PDF preview");
      const livePdf = await get(`${openPdfPreview}?page=2`);
      expect(livePdf.status).toBe(200);
      expect(await livePdf.text()).toContain("整机合成报告.pdf");

      const otherFolder = join(outside, "other");
      mkdirSync(otherFolder);
      const sameName = join(otherFolder, "整机合成报告.pdf");
      writeFileSync(sameName, syntheticChineseCidPdf(["另一个对话打开的同名原件。"]));
      local.setResponses([
        fauxAssistantMessage([fauxToolCall("attach_local_pc_file", { path: sameName, operation: "open" })], { stopReason: "toolUse" }),
        fauxAssistantMessage("另一个同名报告已打开。"),
      ]);
      expect(await ask("request_other_whole_pc_pdf", "另开一个同名报告。")).toContain("另一个同名报告已打开。");

      let previousPdf: string;
      local.setResponses([
        (context) => {
          const systemContext = JSON.stringify(context.messages.filter((msg) => msg.role === "system"));
          expect(systemContext).toContain("search_local_pc_file_history (scope=current_conversation");
          return fauxAssistantMessage([fauxToolCall("search_local_pc_file_history", { scope: "current_conversation" })], { stopReason: "toolUse" });
        },
        (context) => {
          const files = toolResult(context).files ?? [];
          expect(files).toEqual([{ name: "整机合成报告.pdf", file_ref: expect.any(String), requested_at: options.clock.now() }]);
          previousPdf = files[0]!.file_ref;
          return fauxAssistantMessage([fauxToolCall("read_local_pc_pdf", { file_ref: previousPdf, page: 2 })], { stopReason: "toolUse" });
        },
        (context) => {
          expect(toolResult(context)).toMatchObject({ status: "ok", page: 2, page_count: 3, content: "Page two: submit Friday" });
          writeFileSync(pcOriginal, syntheticChineseCidPdf(["原件已更新。"]));
          return fauxAssistantMessage([fauxToolCall("read_local_pc_pdf", { file_ref: previousPdf, page: 2 })], { stopReason: "toolUse" });
        },
        (context) => {
          expect(toolResult(context)).toMatchObject({ status: "file_changed_or_unavailable" });
          return fauxAssistantMessage("已核对刚才那份报告的第二页，原件随后更新。");
        },
      ]);
      const followPdfId = "request_follow_whole_pc_pdf";
      await submit(followPdfId, "读一下刚才打开的 PDF 第二页。", undefined, openPcPdfId);
      const followedPdf = await (await get(`/mobile/agent/${followPdfId}/events`)).text();
      expect(followedPdf).toContain("已核对刚才那份报告的第二页，原件随后更新。");
      expect(followedPdf).not.toContain(JSON.stringify(root).slice(1, -1));

      rmSync(pcOriginal);
      expect((await get(openPdfPreview)).status).toBe(409);
      const attachedPcFile = await get(attachedPcOutput);
      expect(attachedPcFile.status).toBe(200);
      expect(Buffer.from(await attachedPcFile.arrayBuffer())).toEqual(pcOriginalBytes);
      const attachedPcPreview = await get(`${attachedPcOutput}/preview?page=2`);
      expect(attachedPcPreview.status).toBe(200);
      expect(await attachedPcPreview.text()).toContain("整机合成报告.pdf");
      expect((await host.handle(new Request(ORIGIN + attachedPcOutput), PEER)).status).toBe(401);

      local.setResponses([
        fauxAssistantMessage([fauxToolCall("attach_local_pc_file", { path: largeLocalPath })], { stopReason: "toolUse" }),
        (context) => {
          expect(toolResult(context)).toMatchObject({
            status: "linked", name: "整机大文件.txt", byte_length: largeLocalBytes,
          });
          return fauxAssistantMessage("可以打开电脑上的大文件。");
        },
      ]);
      const largeEvents = await ask(largePcRequestId, "把电脑上的整机大文件附回来。");
      expect(largeEvents).toContain("可以打开电脑上的大文件");
      expect(largeEvents).not.toContain('"outputs"');
      expect(largeEvents).not.toContain(JSON.stringify(largeLocalPath).slice(1, -1));
      const largePage = await (await get(`/mobile/agent/${largePcRequestId}/page`)).text();
      expect(largePage).not.toContain(largeLocalPath);
      largePcLink = largePage.match(/href="(\/mobile\/agent\/request_large_whole_pc\/pc-file\/[^/]+)\/preview"/u)?.[1];
      if (largePcLink === undefined) throw new Error("missing live local file preview");
      expect(await (await get(`${largePcLink}/preview`)).text()).toContain(largeLocalPrefix);
      expect((await host.handle(new Request(ORIGIN + largePcLink), PEER)).status).toBe(401);

      const uploadId = randomUUID();
      const phoneRequestId = "request_save_current_phone_file";
      const uploadPath = `/mobile/agent/${phoneRequestId}/uploads/${uploadId}`;
      const uploadParts = [Buffer.alloc(MOBILE_UPLOAD_CHUNK_BYTES, 0x38), Buffer.from([0, 7, 128, 255])];
      const uploadBytes = Buffer.concat(uploadParts);
      const uploadName = "手机合成原件.bin";
      const savedCurrent = join(outside, "手机带回电脑.bin");
      const writeHeaders = { cookie, origin: ORIGIN, [MOBILE_CSRF_HEADER]: csrf };
      expect((await host.handle(new Request(ORIGIN + uploadPath, {
        method: "POST", headers: { ...writeHeaders, "content-type": "application/json" },
        body: JSON.stringify({ name: uploadName, mime_type: "application/octet-stream", byte_length: uploadBytes.length,
          chunks: uploadParts.map((part) => createHash("sha256").update(part).digest("hex")) }),
      }), PEER)).status).toBe(200);
      for (const [index, part] of uploadParts.entries()) {
        expect((await host.handle(new Request(`${ORIGIN}${uploadPath}?offset=${index * MOBILE_UPLOAD_CHUNK_BYTES}`, {
          method: "PUT", headers: { ...writeHeaders, "content-type": "application/octet-stream" }, body: Uint8Array.from(part),
        }), PEER)).status).toBe(200);
      }
      local.setResponses([
        fauxAssistantMessage([fauxToolCall("save_private_attachment_to_pc", {
          source: "file", index: 1, destination: savedCurrent,
        })], { stopReason: "toolUse" }),
        (context) => {
          expect(toolResult(context)).toEqual({ status: "saved", name: uploadName, byte_length: uploadBytes.length });
          return fauxAssistantMessage("已把手机原件保存到电脑。");
        },
      ]);
      const savedCurrentStream = await ask(phoneRequestId, `把附件保存到 ${savedCurrent}。`, [uploadId]);
      expect(savedCurrentStream).toContain("已把手机原件保存到电脑");
      expect(readFileSync(savedCurrent)).toEqual(uploadBytes);

      const occupiedTarget = join(outside, "已有原件.bin");
      const savedHistory = join(outside, "从历史找回.bin");
      writeFileSync(occupiedTarget, "原来的文件");
      let attachmentId: string;
      local.setResponses([
        fauxAssistantMessage([fauxToolCall("search_private_attachments", { query: uploadName, source: "file" })],
          { stopReason: "toolUse" }),
        (context) => {
          const { attachments } = toolResult(context);
          expect(attachments).toMatchObject([{ name: uploadName }]);
          attachmentId = attachments![0]!.attachment_id;
          return fauxAssistantMessage([fauxToolCall("save_private_attachment_to_pc", {
            attachment_id: attachmentId, destination: occupiedTarget,
          })], { stopReason: "toolUse" });
        },
        (context) => {
          expect(context.messages.findLast((entry) => entry.role === "toolResult")?.isError).toBe(true);
          return fauxAssistantMessage([fauxToolCall("save_private_attachment_to_pc", {
            attachment_id: attachmentId, destination: savedHistory,
          })], { stopReason: "toolUse" });
        },
        (context) => {
          expect(toolResult(context)).toEqual({ status: "saved", name: uploadName, byte_length: uploadBytes.length });
          return fauxAssistantMessage("已找回历史原件并另存，已有文件保持不变。");
        },
      ]);
      expect(await ask("request_save_history_phone_file", `找回 ${uploadName} 保存到 ${occupiedTarget}，若已存在就另存到 ${savedHistory}。`))
        .toContain("已找回历史原件并另存");
      expect(readFileSync(occupiedTarget, "utf8")).toBe("原来的文件");
      expect(readFileSync(savedHistory)).toEqual(uploadBytes);
      expect(readdirSync(outside).some((name) => name.startsWith(".pi-result-"))).toBe(false);

      const saveWithConfirmation = async (requestId: string, destination: string, outcome: "saved" | "cancelled" | "forgotten") => {
        const replies = { saved: "已保存原件。", cancelled: "已取消保存。", forgotten: "原件已不可用。" };
        local.setResponses([
          fauxAssistantMessage([fauxToolCall("search_private_attachments", { query: uploadName, source: "file" })], { stopReason: "toolUse" }),
          (context) => fauxAssistantMessage([fauxToolCall("save_private_attachment_to_pc", {
            attachment_id: toolResult(context).attachments![0]!.attachment_id,
            destination,
          })], { stopReason: "toolUse" }),
          (context) => {
            if (outcome === "forgotten") {
              expect(context.messages.findLast((message) => message.role === "toolResult")?.isError).toBe(true);
            } else {
              expect(toolResult(context).status).toBe(outcome);
            }
            return fauxAssistantMessage(replies[outcome]);
          },
        ]);
        await submit(requestId, `找回 ${uploadName}，放到资料文件夹里合适的位置。`);
        const page = await get(`/mobile/agent/${requestId}/page`);
        expect(await page.text()).toContain("确认保存位置");
        const eventsPath = `/mobile/agent/${requestId}/events`;
        const response = await get(eventsPath);
        const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
        let preview: MobileAttachmentSavePreview | undefined;
        try {
          while (preview === undefined) {
            const frame = await reader.read();
            if (frame.done) throw new Error("no attachment confirmation");
            const data = frame.value.split("\n").find((line) => line.startsWith("data: "));
            if (data !== undefined) preview = (JSON.parse(data.slice(6)) as { attachment_save?: MobileAttachmentSavePreview }).attachment_save;
          }
          expect(preview).toMatchObject({ name: uploadName, destination });
          expect(existsSync(destination)).toBe(false);
          const decideSave = (decision: Record<string, unknown>, route = "attachment-save", withCsrf = true) => host.handle(new Request(
            `${ORIGIN}/mobile/agent/${requestId}/${route}/decision`,
            { method: "POST", headers: { cookie, origin: ORIGIN, "content-type": "application/json",
              ...(withCsrf ? { [MOBILE_CSRF_HEADER]: csrf } : {}) }, body: JSON.stringify(decision) },
          ), PEER);
          const decision = { confirmation_id: preview.confirmation_id, approve: outcome !== "cancelled" };
          expect((await decideSave(decision, "attachment-save", false)).status).toBe(403);
          expect((await decideSave(decision, "public-query")).status).toBe(409);
          expect((await decideSave({ ...decision, destination: occupiedTarget })).status).toBe(400);
          expect(existsSync(destination)).toBe(false);
          if (outcome === "forgotten") {
            const forgotten = await host.handle(new Request(`${ORIGIN}/mobile/agent/${phoneRequestId}/forget`, {
              method: "POST", headers: { ...writeHeaders, "content-type": "application/json" }, body: "{}",
            }), PEER);
            expect(forgotten.status).toBe(200);
          }
          expect((await decideSave(decision)).status).toBe(200);
          expect((await decideSave(decision)).status).toBe(409);
        } finally {
          await reader.cancel();
        }
        expect(await (await get(eventsPath)).text()).toContain(replies[outcome]);
      };
      const skippedTarget = join(outside, "建议目录一.bin");
      await saveWithConfirmation("request_skip_attachment_location", skippedTarget, "cancelled");
      expect(existsSync(skippedTarget)).toBe(false);
      const approvedTarget = join(outside, "建议目录二.bin");
      await saveWithConfirmation("request_approve_attachment_location", approvedTarget, "saved");
      expect(readFileSync(approvedTarget)).toEqual(uploadBytes);
      const unavailableTarget = join(outside, "已遗忘的原件.bin");
      await saveWithConfirmation("request_forgotten_attachment_location", unavailableTarget, "forgotten");
      expect(existsSync(unavailableTarget)).toBe(false);
      expect(readFileSync(occupiedTarget, "utf8")).toBe("原来的文件");
      expect(readdirSync(outside).some((name) => name.startsWith(".pi-result-"))).toBe(false);

      let firstId: string | undefined;
      local.setResponses([
        fauxAssistantMessage([fauxToolCall("search_private_pc_files", { content_query: "周一截止", folder_id: "projects" })], { stopReason: "toolUse" }),
        (context) => {
          const result = toolResult(context);
          expect(result.matches?.map(({ name }) => name)).toEqual(["项目计划.md"]);
          expect(result.matches?.[0]).toMatchObject({
            byte_length: Buffer.byteLength(FIRST_TEXT),
            modified_at: expect.any(String),
            match_offset: FIRST_TEXT.indexOf("周一截止"),
          });
          firstId = result.matches?.[0]?.file_id;
          if (firstId === undefined) throw new Error("shared file was not found");
          return fauxAssistantMessage([fauxToolCall("use_private_pc_file", { operation: "read", file_id: firstId })], { stopReason: "toolUse" });
        },
        (context) => {
          expect(toolResult(context).content).toBe(FIRST_TEXT);
          writeFileSync(original, UPDATED_TEXT);
          return fauxAssistantMessage([fauxToolCall("use_private_pc_file", { operation: "attach", file_id: firstId! })], { stopReason: "toolUse" });
        },
        (context) => {
          expect(toolResult(context).status).toBe("file_changed_or_unavailable");
          return fauxAssistantMessage("文件在这次请求中更新了，请重新查找。");
        },
      ]);
      const first = await ask("request_pc_before_move", "在项目资料里找写着‘周一截止’的文件，读一下并附上。");
      expect(first).toContain("文件在这次请求中更新了");
      expect(first).not.toContain('"outputs"');

      renameSync(original, join(shared, "归档", "项目新计划.md"));
      rmSync(removed);
      writeFileSync(join(shared, "项目补充.md"), "补充资料");
      local.setResponses([
        fauxAssistantMessage([fauxToolCall("search_private_pc_files", { query: "项目" })], { stopReason: "toolUse" }),
        (context) => {
          expect(toolResult(context).matches?.map(({ name }) => name).sort()).toEqual(["项目补充.md", "项目新计划.md"].sort());
          return fauxAssistantMessage([fauxToolCall("search_private_pc_files", { relative_path: "归档", query: "项目" })], { stopReason: "toolUse" });
        },
        (context) => {
          const result = toolResult(context);
          expect(result.matches?.map(({ name }) => name)).toEqual(["项目新计划.md"]);
          const latest = result.matches?.find(({ name }) => name === "项目新计划.md");
          expect(latest?.relative_path).toBe(join("归档", "项目新计划.md"));
          if (latest === undefined) throw new Error("moved file was not found");
          return fauxAssistantMessage([fauxToolCall("use_private_pc_file", { operation: "attach", file_id: latest.file_id })], { stopReason: "toolUse" });
        },
        (context) => {
          expect(toolResult(context).status).toBe("attached");
          return fauxAssistantMessage("已找到并附上最新项目计划。");
        },
      ]);
      const latest = await ask("request_pc_after_move", "找更新后的项目计划，附上原件。");
      expect(latest).toContain("已找到并附上最新项目计划。");
      expect(latest).not.toContain(UPDATED_TEXT);
      expect(latest).not.toContain(JSON.stringify(root).slice(1, -1));
      const output = await get("/mobile/agent/request_pc_after_move/output/1");
      expect(output.status).toBe(200);
      expect(await output.text()).toBe(UPDATED_TEXT);
      const callsBeforeInspection = local.state.callCount;
      const resultRequestId = "request_pc_after_move";
      expect(runMobileResultsCommand(host.config, ["list"])).toMatchObject({
        requests: expect.arrayContaining([{ request_id: resultRequestId, state: "settled",
          label: "找更新后的项目计划，附上原件。", created_at: "2026-11-22T17:10:00.000Z" }]),
      });
      expect(runMobileResultsCommand(host.config, ["show", resultRequestId])).toMatchObject({
        request_id: resultRequestId,
        response: "已找到并附上最新项目计划。",
        outputs: [{ index: 1, name: "项目新计划.md", mime_type: "text/markdown" }],
      });
      const found = runMobileResultsCommand(host.config, ["find", "项目新计划.md", "output"]) as {
        matches: { request_id: string; source: string; index: number; name: string }[];
      };
      expect(found).toMatchObject({ truncated: false, matches: [{
        request_id: resultRequestId, source: "output", index: 1, name: "项目新计划.md",
      }] });
      const match = found.matches[0]!;
      const localCopy = join(root, "结果.md");
      expect(runMobileResultsCommand(host.config, ["save", match.request_id, match.source, String(match.index), localCopy]))
        .toEqual({ saved: localCopy, byte_length: Buffer.byteLength(UPDATED_TEXT) });
      expect(readFileSync(localCopy)).toEqual(Buffer.from(UPDATED_TEXT));
      writeFileSync(localCopy, "已有的本机文件");
      expect(() => runMobileResultsCommand(host.config, ["save", resultRequestId, "output", "1", localCopy]))
        .toThrow("目标文件已存在");
      expect(readFileSync(localCopy, "utf8")).toBe("已有的本机文件");
      expect(readdirSync(root).some((name) => name.startsWith(".pi-result-"))).toBe(false);
      expect(local.state.callCount).toBe(callsBeforeInspection);
      expect(() => runMobileResultsCommand({
        ...host.config,
        tailscale: { ...host.config.tailscale, peer: { ...PEER, node_id: "DIFFERENT-PHONE" } },
      }, ["list"])).toThrow();
      const readOnly = openPrivateDomainStoreReadOnly({
        dataRoot: host.config.data_root, logger: new NullSafeLogger(),
      });
      try {
        const other = pairedDeviceActor(makeDeviceId("device_other_mobile_result_owner"));
        expect(localMobileResults(readOnly, other, ["list"])).toEqual({ requests: [] });
        expect(() => localMobileResults(readOnly, other, ["show", resultRequestId])).toThrow("未找到此手机的请求");
      } finally {
        readOnly.close();
      }

      local.setResponses([
        fauxAssistantMessage([fauxToolCall("read_private_calendar", {})], { stopReason: "toolUse" }),
        (context) => {
          const agenda = toolResult(context);
          expect(agenda).toMatchObject({ status: "ok", events: [{ title: "课程答疑", start: "2026-11-23T09:30:00+08:00" }] });
          expect(JSON.stringify(agenda)).not.toMatch(/PRIVATE-CALENDAR-DESCRIPTION|INTERNAL-ICS-UID|agenda\.ics/u);
          return fauxAssistantMessage("今天 9:30 有课程答疑。");
        },
      ]);
      const agenda = await ask("request_calendar_today", "今天有什么安排？");
      expect(agenda).toContain("今天 9:30 有课程答疑。");
      local.setResponses([
        fauxAssistantMessage([fauxToolCall("read_private_calendar", { day_offset: 1 })], { stopReason: "toolUse" }),
        (context) => {
          expect(toolResult(context)).toMatchObject({ status: "ok", start_date: "2026-11-24", events: [] });
          return fauxAssistantMessage("明天没有已登记的安排。");
        },
      ]);
      expect(await ask("request_calendar_tomorrow", "明天有什么安排？")).toContain("明天没有已登记的安排。");

      const largePdf = syntheticPdf(MOBILE_AGENT_MAX_FILE_BYTES);
      const largePdfPath = join(shared, "合成收据扫描.pdf");
      writeFileSync(largePdfPath, largePdf);
      expect(Buffer.byteLength(largePdf)).toBeGreaterThan(MOBILE_AGENT_MAX_FILE_BYTES);
      let scanData: string | undefined;
      let scanId: string;
      local.setResponses([
        fauxAssistantMessage([fauxToolCall("search_private_pc_files", { query: "收据扫描" })], { stopReason: "toolUse" }),
        (context) => {
          const scan = toolResult(context).matches?.[0];
          expect(scan?.name).toBe("合成收据扫描.pdf");
          if (scan === undefined) throw new Error("missing shared scan");
          scanId = scan.file_id;
          return fauxAssistantMessage([fauxToolCall("use_private_pc_file", {
            operation: "read", file_id: scanId, page: 2,
          })], { stopReason: "toolUse" });
        },
        (context) => {
          expect(toolResult(context)).toMatchObject({ status: "ok", page: 2, content: "Page two: submit Friday" });
          return fauxAssistantMessage([fauxToolCall("use_private_pc_file", {
            operation: "read", file_id: scanId, page: 3, pdf_mode: "image",
          })], { stopReason: "toolUse" });
        },
        (context) => {
          expect(toolResult(context)).toMatchObject({ status: "ok", mode: "image", page: 3, page_count: 3 });
          const result = context.messages.findLast((entry) => entry.role === "toolResult");
          const image = result?.content.find((block) => block.type === "image");
          if (image?.type !== "image") throw new Error("missing shared PDF image");
          expect(image.mimeType).toBe("image/png");
          scanData = image.data;
          return fauxAssistantMessage([fauxToolCall("use_private_pc_file", {
            operation: "preview", file_id: scanId, page: 3,
          })], { stopReason: "toolUse" });
        },
        (context) => {
          expect(toolResult(context)).toMatchObject({ status: "attached", page: 3, page_count: 3 });
          return fauxAssistantMessage([fauxToolCall("use_private_pc_file", {
            operation: "open", file_id: scanId, page: 2,
          })], { stopReason: "toolUse" });
        },
        (context) => {
          expect(toolResult(context)).toMatchObject({ status: "linked", page: 2 });
          return fauxAssistantMessage("已查看第三页合成扫描。");
        },
      ]);
      const scanResult = await ask("request_pc_pdf_scan", "看看电脑共享里的收据扫描第三页。");
      expect(scanResult).toContain("已查看第三页合成扫描。");
      expect(scanData).toBeDefined();
      expect(scanResult).not.toContain(scanData!);
      const scanOutput = "/mobile/agent/request_pc_pdf_scan/output/1";
      expect(scanResult).toContain(scanOutput);
      const scanPreview = await get(`${scanOutput}/preview`);
      expect(scanPreview.status).toBe(200);
      expect(await scanPreview.text()).toContain("合成收据扫描.pdf · 第 3 页.png");
      const scanImage = await get(scanOutput);
      expect(scanImage.headers.get("content-type")).toBe("image/png");
      expect(Buffer.from(await scanImage.arrayBuffer()).toString("base64")).toBe(scanData);
      const scanPage = await get("/mobile/agent/request_pc_pdf_scan/page");
      const resultHtml = await scanPage.text();
      const pdfLink = resultHtml.match(/href="(\/mobile\/agent\/request_pc_pdf_scan\/pc-pdf\/[^/]+)\/preview\?page=2"/u)?.[1];
      if (pdfLink === undefined) throw new Error("missing shared PDF link");
      expect(resultHtml).not.toContain(largePdfPath);
      const pdfPreview = await get(`${pdfLink}/preview?page=2`);
      expect(pdfPreview.status).toBe(200);
      expect(await pdfPreview.text()).toContain("第 2 页，共 3 页");
      const rasterPage = await get(`${pdfLink}/preview/image?page=3`);
      expect(rasterPage.headers.get("content-type")).toBe("image/png");
      expect(Buffer.from(await rasterPage.arrayBuffer()).toString("base64")).toBe(scanData);
      const range = await host.handle(new Request(ORIGIN + pdfLink, { headers: { cookie, range: "bytes=0-7" } }), PEER);
      expect(range.status).toBe(206);
      expect(range.headers.get("content-length")).toBe("8");
      expect(await range.text()).toBe("%PDF-1.4");
      expect((await host.handle(new Request(ORIGIN + `${pdfLink}/preview`), PEER)).status).toBe(401);
      expect((await get(`${pdfLink.replace("request_pc_pdf_scan", "request_calendar_today")}/preview`)).status).toBe(409);
      writeFileSync(largePdfPath, largePdf.replace("submit Friday", "submit Monday"));
      expect((await get(`${pdfLink}/preview?page=2`)).status).toBe(409);

      const workbook = syntheticLargeXlsx();
      const workbookPath = join(shared, "合成预算.xlsx");
      expect(workbook.byteLength).toBeGreaterThan(12 * 1024 * 1024);
      writeFileSync(workbookPath, workbook);
      let workbookId: string;
      local.setResponses([
        fauxAssistantMessage([fauxToolCall("search_private_pc_files", { query: "合成预算" })], { stopReason: "toolUse" }),
        (context) => {
          const match = toolResult(context).matches?.[0];
          if (match?.name !== "合成预算.xlsx") throw new Error("missing shared workbook");
          workbookId = match.file_id;
          return fauxAssistantMessage([fauxToolCall("use_private_pc_file", {
            operation: "read", file_id: workbookId, section: 2, row: 20_000, column: 27,
          })], { stopReason: "toolUse" });
        },
        (context) => {
          const result = toolResult(context);
          expect(result).toMatchObject({ status: "ok", title: "预算", section: 2, row_numbers: [20_000, 20_010],
            rows: [["预算 <批次>", null, "150"], [null, "TRUE"]], previous_row: 371, next_column: 39 });
          expect(JSON.stringify(result)).not.toMatch(/OUTSIDE-WINDOW-CANARY|UNSELECTED-STRING-CANARY|COVER-CANARY/u);
          return fauxAssistantMessage([fauxToolCall("use_private_pc_file", {
            operation: "read", file_id: workbookId, section: 2, row: 20_000, column: 27,
            row_count: 1, column_count: 3, max_chars: 6,
          })], { stopReason: "toolUse" });
        },
        (context) => {
          expect(toolResult(context)).toMatchObject({ status: "ok", row_numbers: [20_000], rows: [["预算 ", null, "150"]],
            next_row: 20_010, next_column: 30, clipped: true });
          return fauxAssistantMessage([fauxToolCall("use_private_pc_file", {
            operation: "open", file_id: workbookId, section: 2, row: 20_000, column: 27,
          })], { stopReason: "toolUse" });
        },
        (context) => {
          expect(toolResult(context)).toMatchObject({ status: "linked", section: 2, row: 20_000, column: 27 });
          return fauxAssistantMessage([fauxToolCall("use_private_pc_file", {
            operation: "attach", file_id: workbookId,
          })], { stopReason: "toolUse" });
        },
        (context) => {
          expect(toolResult(context)).toMatchObject({ status: "attached", name: "合成预算.xlsx" });
          return inspectOutput({ index: 1, section: 2, row: 20_000, column: 27 });
        },
        (context) => {
          const copied = toolResult(context);
          expect(copied).toMatchObject({ status: "ok", title: "预算", row_numbers: [20_000, 20_010],
            content: expect.stringContaining("预算 <批次>\t\t150") });
          expect(JSON.stringify(copied)).not.toMatch(/OUTSIDE-WINDOW-CANARY|UNSELECTED-STRING-CANARY|COVER-CANARY/u);
          return fauxAssistantMessage("已找到预算表对应行列。");
        },
      ]);
      const workbookRequest = "request_large_workbook";
      expect(await ask(workbookRequest, "找到预算表第 2 张工作表的 AA20000，打开相关行列。"))
        .toContain("已找到预算表对应行列。");
      const workbookPage = await (await get(`/mobile/agent/${workbookRequest}/page`)).text();
      const sheetLink = workbookPage.match(/href="(\/mobile\/agent\/request_large_workbook\/pc-workbook\/[^/]+)\/preview\?section=2&amp;row=20000&amp;column=27"/u)?.[1];
      if (sheetLink === undefined) throw new Error("missing workbook preview link");
      const sheet = await get(`${sheetLink}/preview`);
      expect(sheet.status).toBe(200);
      const sheetHtml = await sheet.text();
      expect(sheetHtml).toContain("预算 &lt;批次&gt;");
      expect(sheetHtml).toContain(">AA</th>");
      expect(sheetHtml).toContain(">20010</th>");
      expect(sheetHtml).not.toMatch(/OUTSIDE-WINDOW-CANARY|UNSELECTED-STRING-CANARY|COVER-CANARY/u);
      expect(sheetHtml).not.toContain(workbookPath);
      expect(await (await get(`${sheetLink}/preview?section=1`)).text()).toContain("COVER-CANARY");
      const workbookRange = await host.handle(new Request(ORIGIN + sheetLink, { headers: { cookie, range: "bytes=0-3" } }), PEER);
      expect(workbookRange.status).toBe(206);
      expect(Buffer.from(await workbookRange.arrayBuffer())).toEqual(workbook.subarray(0, 4));
      expect((await host.handle(new Request(ORIGIN + `${sheetLink}/preview`), PEER)).status).toBe(401);
      expect((await get(`${sheetLink.replace(workbookRequest, "request_calendar_today")}/preview`)).status).toBe(409);
      renameSync(workbookPath, join(shared, "合成预算已移动.xlsx"));
      expect((await get(`${sheetLink}/preview`)).status).toBe(409);
      const outputPath = `/mobile/agent/${workbookRequest}/output/1`;
      expect(await (await get(`${outputPath}/preview?section=2&row=20000&column=AA`)).text()).toContain("预算 &lt;批次&gt;");
      const downloadedWorkbook = await get(outputPath);
      expect(downloadedWorkbook.status).toBe(200);
      expect(Buffer.compare(Buffer.from(await downloadedWorkbook.arrayBuffer()), workbook)).toBe(0);
      expect((await host.handle(new Request(ORIGIN + outputPath), PEER)).status).toBe(401);
      const localWorkbook = join(root, "取回的合成预算.xlsx");
      expect(runMobileResultsCommand(host.config, ["save", workbookRequest, "output", "1", localWorkbook]))
        .toEqual({ saved: localWorkbook, byte_length: workbook.length });
      expect(Buffer.compare(readFileSync(localWorkbook), workbook)).toBe(0);

      const protectedWorkbook = Buffer.from("d0cf11e0a1b11ae1", "hex");
      writeFileSync(join(shared, "合成保护.xlsx"), protectedWorkbook);
      local.setResponses([
        fauxAssistantMessage([fauxToolCall("search_private_pc_files", { query: "合成保护" })], { stopReason: "toolUse" }),
        (context) => {
          const match = toolResult(context).matches?.[0];
          if (match === undefined) throw new Error("missing protected workbook");
          return fauxAssistantMessage([fauxToolCall("use_private_pc_file", { operation: "open", file_id: match.file_id })], { stopReason: "toolUse" });
        },
        (context) => {
          expect(toolResult(context)).toMatchObject({ status: "linked", preview_status: "protected_or_legacy" });
          return fauxAssistantMessage("此工作簿可下载原件。");
        },
      ]);
      const protectedResult = await ask("request_protected_workbook", "打开合成保护工作簿。");
      const protectedLink = protectedResult.match(/(\/mobile\/agent\/request_protected_workbook\/pc-workbook\/[^/]+)\/preview\?/u)?.[1];
      if (protectedLink === undefined) throw new Error("missing download fallback link");
      expect(await (await get(`${protectedLink}/preview`)).text()).toContain("文件可能已加密或使用旧版 Office 格式。");
      expect(Buffer.from(await (await get(protectedLink)).arrayBuffer())).toEqual(protectedWorkbook);
      expect(cloud.state.callCount).toBe(0);

      const largeMarkdownPath = join(shared, "电脑远程大文件.md");
      const largeMarkdownTail = "PC-REMOTE-TAIL-CANARY";
      const largeMarkdown = Buffer.concat([
        Buffer.from("# 电脑远程大文件\n\n"),
        Buffer.alloc(256 * 1024, "a"),
        Buffer.from(largeMarkdownTail),
      ]);
      writeFileSync(largeMarkdownPath, largeMarkdown);
      local.setResponses([
        fauxAssistantMessage([fauxToolCall("search_private_pc_files", { query: "电脑远程大文件" })], { stopReason: "toolUse" }),
        (context) => {
          const match = toolResult(context).matches?.[0];
          if (match?.name !== "电脑远程大文件.md") throw new Error("missing large shared file");
          return fauxAssistantMessage([fauxToolCall("use_private_pc_file", {
            operation: "open",
            file_id: match.file_id,
          })], { stopReason: "toolUse" });
        },
        (context) => {
          const result = toolResult(context);
          expect(result).toMatchObject({
            status: "linked",
            name: "电脑远程大文件.md",
          });
          return fauxAssistantMessage("已打开电脑上的大文件。");
        },
      ]);
      const pcFileRequest = "request_generic_pc_file";
      expect(await ask(pcFileRequest, "打开电脑共享里的电脑远程大文件。"))
        .toContain("已打开电脑上的大文件。");
      const pcFilePage = await (await get(`/mobile/agent/${pcFileRequest}/page`)).text();
      const pcFileLink = pcFilePage.match(
        /href="(\/mobile\/agent\/request_generic_pc_file\/pc-file\/[^/]+)\/preview"/u,
      )?.[1];
      if (pcFileLink === undefined) throw new Error("missing generic computer file link");
      expect(pcFilePage).toContain("电脑文件");
      expect(pcFilePage).not.toContain(largeMarkdownPath);
      const pcFilePreview = await get(`${pcFileLink}/preview`);
      expect(pcFilePreview.status).toBe(200);
      const pcFileHtml = await pcFilePreview.text();
      expect(pcFileHtml).toContain("电脑远程大文件");
      expect(pcFileHtml).not.toContain(largeMarkdownTail);
      const headPcFile = () => host.handle(new Request(`${ORIGIN}${pcFileLink}`, { method: "HEAD", headers: { cookie } }), PEER);
      const metadata = await headPcFile();
      expect(metadata.status).toBe(200);
      expect(metadata.body).toBeNull();
      expect(metadata.headers.get("content-length")).toBe(String(largeMarkdown.byteLength));
      const etag = metadata.headers.get("etag")!;
      expect(etag).toMatch(/^"[\w-]+"$/u);
      const pcFileRange = await host.handle(new Request(`${ORIGIN}${pcFileLink}`, {
        headers: { cookie, range: "bytes=0-20", "if-range": etag },
      }), PEER);
      expect(pcFileRange.status).toBe(206);
      expect(pcFileRange.headers.get("etag")).toBe(etag);
      expect(await pcFileRange.text()).toBe(largeMarkdown.subarray(0, 21).toString("utf8"));
      writeFileSync(largeMarkdownPath, Buffer.concat([
        Buffer.from("# 电脑远程大文件\n\n"),
        Buffer.alloc(256 * 1024, "b"),
        Buffer.from(largeMarkdownTail),
      ]));
      expect((await get(`${pcFileLink}/preview`)).status).toBe(409);
      const missingPreview = await get(`${pcFileLink}/preview`, "text/html");
      expect(missingPreview.status).toBe(409);
      expect(missingPreview.headers.get("content-type")).toContain("text/html");
      expect(missingPreview.headers.get("cache-control")).toContain("no-store");
      const missingPreviewPage = await missingPreview.text();
      expect(missingPreviewPage).toContain("电脑原件暂不可用");
      expect(missingPreviewPage).toContain(`href="/mobile/agent/${pcFileRequest}/page">返回原对话`);
      expect(missingPreviewPage).not.toContain(largeMarkdownPath);
      expect(missingPreviewPage).not.toContain(largeMarkdownTail);
      const wrongPreview = await get(`${pcFileLink.replace(pcFileRequest, "request_calendar_today")}/preview`, "text/html");
      expect(wrongPreview.status).toBe(409);
      expect(wrongPreview.headers.get("content-type")).toContain("application/json");
      expect((await headPcFile()).status).toBe(409);

      const sharedTable = join(shared, "电脑合成支出明细.tsv");
      writeFileSync(sharedTable, "项目\t金额\r\n课程\t150\r\n材料\t-25\r\n");
      local.setResponses([
        fauxAssistantMessage([fauxToolCall("search_private_pc_files", { query: "电脑合成支出明细" })], { stopReason: "toolUse" }),
        (context) => {
          const file_id = toolResult(context).matches![0]!.file_id;
          return fauxAssistantMessage([
            fauxToolCall("use_private_pc_file", { operation: "open", file_id }),
            fauxToolCall("use_private_pc_file", { operation: "read", file_id,
              table: { row: 3, column: 2, row_count: 1, column_count: 1, header: true } }, { id: "tsv-window" }),
          ], { stopReason: "toolUse" });
        },
        (context) => {
          const result = context.messages.find((entry) => entry.role === "toolResult" && entry.toolCallId === "tsv-window");
          const content = result?.role === "toolResult" && result.content[0];
          if (!content || content.type !== "text") throw new Error("missing TSV tool result");
          expect(JSON.parse(content.text)).toMatchObject({
            status: "ok", mode: "table", row: 3, column: 2, header: ["金额"], rows: [["-25"]],
          });
          return fauxAssistantMessage("已打开电脑合成预算。");
        },
      ]);
      const tableRequest = "request_shared_tsv_preview";
      expect(await ask(tableRequest, "打开电脑上的合成预算表。")).toContain("已打开电脑合成预算。");
      const tablePage = await (await get(`/mobile/agent/${tableRequest}/page`)).text();
      const tableLink = tablePage.match(/href="(\/mobile\/agent\/request_shared_tsv_preview\/pc-file\/[^/]+\/preview)"/u)?.[1];
      if (tableLink === undefined) throw new Error("missing shared TSV preview link");
      const tableSlice = await (await get(`${tableLink}?header=1&row=3&column=2`)).text();
      expect(tableSlice).toContain('<th scope="col">金额</th>');
      expect(tableSlice).toContain("<td>-25</td>");
      expect(tableSlice).not.toContain("<td>150</td>");
      writeFileSync(sharedTable, "替换后的表格\t123\r\n");
      expect((await get(`${tableLink}?header=1`)).status).toBe(409);

      const sharedArchive = join(shared, "电脑合成资料.zip");
      writeFileSync(sharedArchive, syntheticDocumentArchive());
      local.setResponses([
        fauxAssistantMessage([fauxToolCall("search_private_pc_files", { query: "电脑合成资料" })], { stopReason: "toolUse" }),
        (context) => {
          const file_id = toolResult(context).matches![0]!.file_id;
          return fauxAssistantMessage([
            fauxToolCall("use_private_pc_file", { operation: "open", file_id }),
            fauxToolCall("use_private_pc_file", { operation: "attach", file_id, archive_entry: 5 }),
          ], { stopReason: "toolUse" });
        },
        fauxAssistantMessage("已打开电脑合成资料。"),
      ]);
      const archiveRequest = "request_shared_zip_preview";
      expect(await ask(archiveRequest, "打开电脑上的合成资料压缩包，并把其中的预算表附上。"))
        .toContain("已打开电脑合成资料。");
      const archivePage = await (await get(`/mobile/agent/${archiveRequest}/page`)).text();
      const archiveLink = archivePage.match(/href="(\/mobile\/agent\/request_shared_zip_preview\/pc-file\/[^/]+\/preview)"/u)?.[1];
      if (archiveLink === undefined) throw new Error("missing shared ZIP link");
      const nestedPreview = `${archiveLink}/archive/5/preview?section=2&row=4&column=B`;
      expect(await (await get(nestedPreview)).text()).toContain("XLSX-CANARY 总计");
      const csvPreview = `${archiveLink}/archive/2/preview?header=1`;
      const csvHtml = await (await get(csvPreview)).text();
      expect(csvHtml).toContain("<td>alpha</td><td>1</td>");
      expect(csvHtml).toContain(`href="${archiveLink}">← 返回压缩包`);
      writeFileSync(sharedArchive, Buffer.from("updated archive"));
      expect((await get(nestedPreview)).status).toBe(409);
      expect((await get(csvPreview)).status).toBe(409);
      const copiedWorkbook = await get(`/mobile/agent/${archiveRequest}/output/1`);
      expect(Buffer.from(await copiedWorkbook.arrayBuffer())).toEqual(syntheticXlsx());

      const forgot = await host.handle(new Request(`${ORIGIN}/mobile/agent/${resultRequestId}/forget`, {
        method: "POST",
        headers: { cookie, origin: ORIGIN, "content-type": "application/json", [MOBILE_CSRF_HEADER]: csrf },
        body: "{}",
      }), PEER);
      expect(forgot.status).toBe(200);
      expect(await forgot.json()).toMatchObject({ request: { forgotten: true, input: "" } });
      const forgottenCopy = join(root, "已遗忘结果.md");
      expect(runMobileResultsCommand(host.config, ["find", "项目新计划.md", "output"]))
        .toEqual({ truncated: false, matches: [] });
      expect(() => runMobileResultsCommand(host.config, ["save", resultRequestId, "output", "1", forgottenCopy]))
        .toThrow("未找到此手机的请求");
      expect(readdirSync(root)).not.toContain("已遗忘结果.md");

      local.setResponses([
        fauxAssistantMessage([fauxToolCall("search_private_pc_files", { folder_id: "temporary", query: "已撤销资料" })],
          { stopReason: "toolUse" }),
        (context) => fauxAssistantMessage([fauxToolCall("use_private_pc_file", {
          operation: "open", file_id: toolResult(context).matches![0]!.file_id,
        })], { stopReason: "toolUse" }),
        fauxAssistantMessage("已打开临时共享资料。"),
      ]);
      expect(await ask("request_pc_temporary_share", "打开临时资料。")).toContain("已打开临时共享资料。");
    } finally {
      await host.close();
    }

    const reopenedFolders = config.private_pc_folders.filter(({ id }) => id !== "temporary");
    const reopened = await createPersonalAgentHost({
      ...config, private_pc_folders: reopenedFolders,
    }, legacyOptions(reopenedFolders));
    try {
      const login = await reopened.handle(new Request(`${ORIGIN}/mobile/tailscale/session`, {
        method: "POST", headers: { origin: ORIGIN },
      }), PEER);
      const cookie = login.headers.get("set-cookie")?.split(";", 1)[0];
      if (cookie === undefined) throw new Error("missing restarted phone session");
      const get = (path: string) => reopened.handle(new Request(`${ORIGIN}${path}`, { headers: { cookie } }), PEER);
      const csrf = (await (await get("/mobile/agent/page")).text()).match(/name="pi-csrf" content="([^"]+)"/u)?.[1];
      if (csrf === undefined) throw new Error("missing phone CSRF token");
      const post = (path: string, body: object) => reopened.handle(new Request(`${ORIGIN}${path}`, {
        method: "POST", headers: { cookie, origin: ORIGIN, "content-type": "application/json", [MOBILE_CSRF_HEADER]: csrf },
        body: JSON.stringify(body),
      }), PEER);
      const history = (query: string) => fauxAssistantMessage([
        fauxToolCall("search_private_pc_files", { search_in: "history", query }),
      ], { stopReason: "toolUse" });
      let changedId: string;
      let savedId: string;
      local.setResponses([
        history("已撤销资料"),
        (context) => {
          expect(toolResult(context).matches).toEqual([]);
          return history("合成预算");
        },
        (context) => {
          expect(toolResult(context).matches).toEqual([expect.objectContaining({
            name: "合成预算.xlsx", section: 2, row: 20_000, column: 27,
          })]);
          return history("合成保护");
        },
        (context) => {
          const matches = toolResult(context).matches;
          expect(matches).toEqual([expect.objectContaining({
            name: "合成保护.xlsx", section: 1, row: 1, column: 1, requested_at: options.clock.now(),
          })]);
          expect(JSON.stringify(matches)).not.toContain(shared);
          savedId = matches![0]!.file_id;
          return fauxAssistantMessage([fauxToolCall("use_private_pc_file", { operation: "attach", file_id: savedId })],
            { stopReason: "toolUse" });
        },
        (context) => {
          expect(toolResult(context)).toMatchObject({ status: "attached", name: "合成保护.xlsx" });
          return history("电脑远程大文件");
        },
        (context) => {
          changedId = toolResult(context).matches![0]!.file_id;
          return fauxAssistantMessage([fauxToolCall("use_private_pc_file", { operation: "read", file_id: changedId })],
            { stopReason: "toolUse" });
        },
        (context) => {
          expect(toolResult(context)).toEqual({ status: "file_changed_or_unavailable" });
          return fauxAssistantMessage([fauxToolCall("refresh_private_pc_file", { file_id: changedId })], { stopReason: "toolUse" });
        },
        async (context) => {
          expect(toolResult(context)).toMatchObject({ status: "refreshed", name: "电脑远程大文件.md" });
          expect((await post("/mobile/agent/request_protected_workbook/forget", {})).status).toBe(200);
          return fauxAssistantMessage([fauxToolCall("use_private_pc_file", { operation: "attach", file_id: savedId })],
            { stopReason: "toolUse" });
        },
        (context) => {
          expect(toolResult(context)).toEqual({ status: "file_changed_or_unavailable" });
          return history("合成保护");
        },
        (context) => {
          expect(toolResult(context).matches).toEqual([]);
          return fauxAssistantMessage("查看了之前登记的电脑文件。");
        },
      ]);
      const historyId = "request_pc_file_history";
      expect((await post("/mobile/agent", { request_id: historyId, input: "找回之前打开的工作簿和电脑原件。" })).status).toBe(200);
      const events = await (await get(`/mobile/agent/${historyId}/events`)).text();
      expect(events).toContain("查看了之前登记的电脑文件。");
      const output = await get(`/mobile/agent/${historyId}/output/1`);
      expect(Buffer.from(await output.arrayBuffer()).toString("hex")).toBe("d0cf11e0a1b11ae1");
      expect((await get(`/mobile/agent/${historyId}/output/2`)).status).toBe(409);
      expect(cloud.state.callCount).toBe(0);
    } finally {
      await reopened.close();
    }

    const nativeOnly = await createPersonalAgentHost({
      ...config, private_pc_folders: reopenedFolders,
    }, options);
    try {
      const login = await nativeOnly.handle(new Request(`${ORIGIN}/mobile/tailscale/session`, {
        method: "POST", headers: { origin: ORIGIN },
      }), PEER);
      const cookie = login.headers.get("set-cookie")?.split(";", 1)[0];
      if (cookie === undefined) throw new Error("missing native-only phone session");
      const get = (path: string) => nativeOnly.handle(new Request(`${ORIGIN}${path}`, {
        headers: { cookie },
      }), PEER);
      const oldLink = await get(legacySharedLink);
      expect(oldLink.status).toBe(200);
      expect(await oldLink.text()).toContain("LEGACY-SHARED-LINK");
      const csrf = (await (await get("/mobile/agent/page")).text()).match(/name="pi-csrf" content="([^"]+)"/u)?.[1];
      if (csrf === undefined) throw new Error("missing native-only CSRF token");
      local.setResponses([
        (context) => {
          const systemContext = JSON.stringify(context.messages.filter((message) => message.role === "system"));
          expect(systemContext).toContain("read_local_pc_pdf");
          expect(systemContext).toContain("Use read_local_pc_office");
          expect(systemContext).not.toContain("search_private_pc_files");
          expect(systemContext).not.toContain("use_private_pc_file");
          return fauxAssistantMessage("整机文件工具面已就绪。");
        },
      ]);
      const requestId = "request_native_only_file_surface";
      const submitted = await nativeOnly.handle(new Request(`${ORIGIN}/mobile/agent`, {
        method: "POST",
        headers: { cookie, origin: ORIGIN, "content-type": "application/json", [MOBILE_CSRF_HEADER]: csrf },
        body: JSON.stringify({ request_id: requestId, input: "确认当前文件工具。" }),
      }), PEER);
      expect(submitted.status).toBe(200);
      expect(await (await get(`/mobile/agent/${requestId}/events`)).text()).toContain("整机文件工具面已就绪");
    } finally {
      await nativeOnly.close();
    }

    const withoutShares = await createPersonalAgentHost({ ...config, private_pc_folders: [] }, options);
    try {
      if (largePcLink === undefined) throw new Error("missing persisted live local file link");
      const login = await withoutShares.handle(new Request(`${ORIGIN}/mobile/tailscale/session`, {
        method: "POST", headers: { origin: ORIGIN },
      }), PEER);
      const cookie = login.headers.get("set-cookie")?.split(";", 1)[0];
      if (cookie === undefined) throw new Error("missing restarted phone session");
      const head = await withoutShares.handle(new Request(ORIGIN + largePcLink, { method: "HEAD", headers: { cookie } }), PEER);
      expect(head.status).toBe(200);
      expect(head.headers.get("content-length")).toBe(String(largeLocalBytes));
      const slice = await withoutShares.handle(new Request(ORIGIN + largePcLink, {
        headers: { cookie, range: `bytes=0-${largeLocalPrefix.length - 1}` },
      }), PEER);
      expect(slice.status).toBe(206);
      expect(await slice.text()).toBe(largeLocalPrefix);
      const requestFromPhone = (path: string, init: RequestInit = {}) => {
        const headers = new Headers(init.headers);
        headers.set("cookie", cookie);
        return withoutShares.handle(new Request(ORIGIN + path, { ...init, headers }), PEER);
      };
      const csrf = (await (await requestFromPhone("/mobile/agent/page")).text()).match(/name="pi-csrf" content="([^"]+)"/u)?.[1];
      if (csrf === undefined) throw new Error("missing phone CSRF token");
      const askFromPhone = async (id: string, input: string) => {
        const submitted = await requestFromPhone("/mobile/agent", {
          method: "POST", headers: { origin: ORIGIN, "content-type": "application/json", [MOBILE_CSRF_HEADER]: csrf },
          body: JSON.stringify({ request_id: id, input }),
        });
        expect(submitted.status).toBe(200);
        return (await requestFromPhone(`/mobile/agent/${id}/events`)).text();
      };
      const historySearch = (request_query: string) => fauxAssistantMessage(
        [fauxToolCall("search_local_pc_file_history", { query: "大文件", request_query })],
        { stopReason: "toolUse" },
      );
      let previousHandle: string;
      const openHistoricalFile = (context: Parameters<Extract<FauxResponseStep, (...args: never[]) => unknown>>[0]) => {
        const result = toolResult(context);
        expect(result.files).toEqual([{ name: "整机大文件.txt", file_ref: expect.any(String), requested_at: options.clock.now() }]);
        previousHandle = result.files![0]!.file_ref;
        return fauxAssistantMessage([fauxToolCall("attach_local_pc_file", { file_ref: previousHandle })], { stopReason: "toolUse" });
      };
      local.setResponses([
        historySearch("另一个事项"),
        (context) => {
          expect(toolResult(context).files).toEqual([]);
          return historySearch("把电脑上的整机大文件附回来");
        },
        openHistoricalFile,
        (context) => {
          expect(toolResult(context)).toMatchObject({ status: "linked", name: "整机大文件.txt", byte_length: largeLocalBytes });
          return fauxAssistantMessage("已找回之前的大文件。");
        },
      ]);
      const recalledId = "request_recalled_live_pc_file";
      expect(await askFromPhone(recalledId, "打开我上次看过的那份电脑原件。")).toContain("已找回之前的大文件");
      const recalledPage = await (await requestFromPhone(`/mobile/agent/${recalledId}/page`)).text();
      expect(recalledPage).not.toContain(largeLocalPath);
      expect(recalledPage).toContain(largePcRequestId);
      const recalledHref = recalledPage.match(/href="(\/mobile\/agent\/request_recalled_live_pc_file\/pc-file\/[^/]+\/preview)"/u)?.[1];
      if (recalledHref === undefined) throw new Error("missing recalled file link");
      expect(await (await requestFromPhone(recalledHref)).text()).toContain(largeLocalPrefix);

      const previewPath = `${ORIGIN}${largePcLink}/preview`;
      const preview = () => withoutShares.handle(new Request(previewPath, { headers: { cookie, accept: "text/html" } }), PEER);
      truncateSync(largeLocalPath, largeLocalBytes + 1);
      const stale = await preview();
      expect(stale.status).toBe(409);
      expect(await stale.text()).toContain("电脑原件暂不可用");
      local.setResponses([
        () => fauxAssistantMessage([fauxToolCall("attach_local_pc_file", { file_ref: previousHandle })], { stopReason: "toolUse" }),
        (context) => {
          expect(context.messages.findLast((message) => message.role === "toolResult")?.isError).toBe(true);
          return historySearch("把电脑上的整机大文件附回来");
        },
        openHistoricalFile,
        (context) => {
          expect(toolResult(context)).toEqual({ status: "file_changed_or_unavailable" });
          return fauxAssistantMessage("之前的原件已经更新。");
        },
      ]);
      const changed = await askFromPhone("request_changed_live_pc_file", "再打开此前的大文件。");
      expect(changed).toContain("之前的原件已经更新");
      expect(changed).not.toContain("/pc-file/");
      const forgetOriginal = await requestFromPhone(`/mobile/agent/${largePcRequestId}/forget`, {
        method: "POST", headers: { origin: ORIGIN, "content-type": "application/json", [MOBILE_CSRF_HEADER]: csrf }, body: "{}",
      });
      expect(forgetOriginal.status).toBe(200);
      local.setResponses([
        historySearch("把电脑上的整机大文件附回来"),
        (context) => {
          expect(toolResult(context).files).toEqual([]);
          return fauxAssistantMessage("没有找到那次对话的原件。");
        },
      ]);
      expect(await askFromPhone("request_forgotten_live_pc_file", "从历史对话找回旧原件。")).toContain("没有找到那次对话的原件");
    } finally {
      await withoutShares.close();
    }
    expect(() => runMobileResultsCommand(host.config, ["show", "request_pc_after_move"])).toThrow("未找到此手机的请求");
    const recent = JSON.stringify(runMobileResultsCommand(host.config, ["list"]));
    expect(recent).not.toContain("request_pc_after_move");
    expect(recent).not.toContain("找更新后的项目计划");
    expect(runMobileResultsCommand(host.config, ["show", "request_pc_pdf_scan"])).toMatchObject({
      state: "settled",
      response: "已查看第三页合成扫描。",
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 45_000);

it("finds a literal passage in shared text and pins the matching version", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "pi-pc-content-")));
  try {
    const shared = join(root, "shared");
    mkdirSync(shared);
    const phrase = "预算(一)";
    const matching = join(shared, "a.txt");
    writeFileSync(matching, `整理说明\n${phrase}：改为 35 元。`);
    writeFileSync(join(shared, "b.md"), `${"长".repeat(300)}${phrase}`);
    writeFileSync(join(shared, "c.txt"), "预算一不是同一段正文");
    writeFileSync(join(shared, "d.bin"), phrase);
    writeFileSync(join(root, "未共享.txt"), phrase);
    const [search, , use] = createPrivatePcFileTools(privatePcFileSource([{ id: "work", path: shared }]), {})
      .toolsFor(pairedDeviceActor(makeDeviceId("device_pc_content_test")), {
        request_id: "request_pc_content", record_output: () => undefined,
      });
    const searchText = async (maxFiles: number, maxChars: number) => JSON.parse(await search!.execute("search-content", {
      content_query: phrase, max_files: maxFiles, max_chars_per_file: maxChars,
    })) as { matches: { file_id: string; name: string; match_offset: number }[]; partial_reasons: string[]; scanned_files: number };

    const limited = await searchText(1, 256);
    expect(limited.scanned_files).toBe(1);
    expect(limited.partial_reasons).toEqual(["file_limit"]);
    expect(limited.matches).toMatchObject([{ name: "a.txt", match_offset: "整理说明\n".length }]);

    const short = await searchText(10, 256);
    expect(short.scanned_files).toBe(3);
    expect(short.matches.map(({ name }) => name)).toEqual(["a.txt"]);
    expect(short.partial_reasons).toEqual(["content_limit"]);

    const full = await searchText(10, 512);
    expect(full.matches.map(({ name }) => name)).toEqual(["a.txt", "b.md"]);
    expect(full.partial_reasons).toEqual([]);
    const [first, second] = full.matches;
    writeFileSync(matching, "这份文件已经更新，原查找结果失效。");
    const read = async (match: NonNullable<typeof first>) => JSON.parse(await use!.execute("read-match", {
      operation: "read", file_id: match.file_id, offset: match.match_offset,
    })) as unknown;
    expect(await read(first!)).toMatchObject({ status: "file_changed_or_unavailable" });
    expect(await read(second!)).toMatchObject({ content: phrase });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("refreshes an in-place updated shared file without searching again", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "pi-pc-refresh-")));
  try {
    const path = join(root, "live.txt");
    writeFileSync(path, FIRST_TEXT);
    const outputs: unknown[] = [];
    const source = privatePcFileSource([{ id: "work", label: "工作资料", path: root }]);
    const [search, refresh, use] = createPrivatePcFileTools(source, {}).toolsFor(
      pairedDeviceActor(makeDeviceId("device_pc_refresh_test")),
      { request_id: "request_pc_refresh", record_output: (output) => outputs.push(output), record_pc_file: () => undefined },
    );
    if (search === undefined || refresh === undefined || use === undefined) throw new Error("missing shared-file tools");

    const found = JSON.parse(await search.execute("search", { query: "live" })) as {
      matches: { file_id: string; byte_length: number; modified_at: string }[];
    };
    expect(found.matches[0]).toMatchObject({ byte_length: Buffer.byteLength(FIRST_TEXT), modified_at: expect.any(String) });
    const fileId = found.matches[0]?.file_id;
    if (fileId === undefined) throw new Error("missing refreshed file");
    expect(JSON.parse(await use.execute("read", { operation: "read", file_id: fileId }))).toMatchObject({
      status: "ok", content: FIRST_TEXT,
    });

    writeFileSync(path, UPDATED_TEXT);
    expect(JSON.parse(await use.execute("attach", { operation: "attach", file_id: fileId }))).toMatchObject({
      status: "file_changed_or_unavailable",
    });
    expect(JSON.parse(await refresh.execute("refresh", { file_id: fileId }))).toMatchObject({
      status: "refreshed", byte_length: Buffer.byteLength(UPDATED_TEXT), modified_at: expect.any(String),
    });
    expect(JSON.parse(await use.execute("read", { operation: "read", file_id: fileId }))).toMatchObject({
      status: "ok", content: UPDATED_TEXT,
    });
    expect(outputs).toEqual([]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("pins filename search before the first read or preview and gives updates their own id", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "pi-pc-search-version-")));
  try {
    const file = join(root, "预算.txt");
    const moved = join(root, "移走的预算.txt");
    const original = "预算：125 元";
    const replacement = "预算：250 元";
    writeFileSync(file, original);
    const previews: unknown[] = [];
    const [search, , use] = createPrivatePcFileTools(privatePcFileSource([{ id: "work", path: root }]), {})
      .toolsFor(pairedDeviceActor(makeDeviceId("device_pc_search_version")), {
        request_id: "request_pc_search_version",
        record_output: () => undefined,
        record_pc_file: (reference) => previews.push(reference),
      });
    const find = async () => {
      const text = await search!.execute("find-file", { relative_path: "预算.txt" });
      const result = JSON.parse(text) as { matches: { file_id: string }[] };
      expect(result.matches[0]).not.toHaveProperty("version");
      expect(text).not.toContain(root);
      return result.matches[0]!.file_id;
    };
    const useFile = async (fileId: string, operation: "read" | "open") =>
      JSON.parse(await use!.execute("use-file", { operation, file_id: fileId })) as unknown;

    const originalId = await find();
    expect(await find()).toBe(originalId);
    expect(Buffer.byteLength(replacement)).toBe(Buffer.byteLength(original));
    renameSync(file, moved);
    writeFileSync(file, replacement);

    expect(await useFile(originalId, "read")).toEqual({ status: "file_changed_or_unavailable" });
    expect(await useFile(originalId, "open")).toEqual({ status: "file_changed_or_unavailable" });
    expect(previews).toEqual([]);
    const replacementId = await find();
    expect(replacementId).not.toBe(originalId);
    expect(await useFile(replacementId, "read")).toMatchObject({ status: "ok", content: replacement });
    expect(await useFile(originalId, "read")).toEqual({ status: "file_changed_or_unavailable" });
    expect(await useFile(replacementId, "open")).toMatchObject({ status: "linked" });
    expect(previews).toHaveLength(1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("skips unrelated ZIP parts when reading the small sheet of a large workbook", async () => {
  const bytes = syntheticLargeXlsx();
  let bytesRead = 0;
  const result = await readPrivateWorkbookWindow({
    byte_length: bytes.length,
    read(begin, end) {
      bytesRead += end - begin;
      return bytes.subarray(begin, end);
    },
  }, 1, { row: 1, column: 1 });
  expect(result).toMatchObject({ status: "ok", title: "封面", worksheet: { rowNumbers: [1], rows: [["COVER-CANARY"]] } });
  expect(bytesRead).toBeLessThan(256 * 1024);
});

it("uses the same shared ZIP version when reading a listed entry", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "pi-pc-archive-")));
  try {
    const path = join(root, "materials.zip");
    writeFileSync(path, syntheticDocumentArchive());
    const source = privatePcFileSource([{ id: "work", path: root }]);
    let outputs = 0;
    const [search, , use] = createPrivatePcFileTools(source, {
      read_archive: readPrivateArchive, read_pdf_page: readPrivatePdfPage,
    }).toolsFor(
      pairedDeviceActor(makeDeviceId("device_pc_archive_test")),
      { request_id: "request_pc_archive", record_output: () => undefined, record_file_output: async () => { outputs += 1; } },
    );
    const { matches } = JSON.parse(await search!.execute("find-zip", { query: "materials" })) as {
      matches: { file_id: string }[];
    };
    const read = async (archive_entry?: number, page?: number) => JSON.parse(await use!.execute("read-zip", {
      operation: "read", file_id: matches[0]!.file_id, archive_entry, page,
    })) as unknown;
    expect(await read()).toMatchObject({ archive: { entries: [
      { index: 1, path: "notes/readme.md" }, { index: 2, path: "data/rows.csv" },
      { index: 3, path: "report/summary.pdf" }, { index: 4, path: "report/draft.docx" }, { index: 5, path: "report/budget.xlsx" },
    ] } });
    expect(await read(1)).toMatchObject({ archive: { content: "# Synthetic archive\n" } });
    expect(await read(3, 2)).toMatchObject({ archive: { page: 2, content: "Page two: submit Friday" } });
    writeFileSync(path, "replacement archive bytes");
    expect(await read(3, 2)).toMatchObject({ status: "file_changed_or_unavailable" });
    expect(JSON.parse(await use!.execute("attach-stale-zip", {
      operation: "attach", file_id: matches[0]!.file_id, archive_entry: 3,
    }))).toMatchObject({ status: "file_changed_or_unavailable" });
    expect(outputs).toBe(0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("seeks to the end of a shared log without reading its preceding bytes", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "pi-pc-text-window-")));
  try {
    const path = join(root, "synthetic.log");
    const prefix = Buffer.alloc(MOBILE_AGENT_MAX_FILE_BYTES + 7, 0x61);
    const tail = Buffer.from("🙂启动失败\n");
    writeFileSync(path, Buffer.concat([prefix, tail]));
    const source = privatePcFileSource([{ id: "work", path: root }]);
    const reads: [number, number][] = [];
    const [search, , use] = createPrivatePcFileTools({
      ...source,
      openRange(file, expectedVersion) {
        const range = source.openRange(file, expectedVersion);
        return { ...range, read(begin, end) { reads.push([begin, end]); return range.read(begin, end); } };
      },
    }, {}).toolsFor(pairedDeviceActor(makeDeviceId("device_pc_log_test")), {
      request_id: "request_pc_log_window", record_output: () => undefined,
    });
    const { matches } = JSON.parse(await search!.execute("find-log", { query: "synthetic.log" })) as {
      matches: { file_id: string }[];
    };
    const read = async (byte_offset: number) => JSON.parse(await use!.execute("read-log", {
      operation: "read", file_id: matches[0]!.file_id, byte_offset, max_chars: 2,
    })) as unknown;
    const start = prefix.length + 4;
    expect(await read(prefix.length + 1)).toMatchObject({
      status: "ok", byte_offset: start, next_byte_offset: start + 6, content: "启动", truncated: true,
    });
    expect(await read(start + 6)).toMatchObject({ content: "失败", truncated: true });
    expect(reads.length).toBeGreaterThan(0);
    expect(reads).toContainEqual([0, 3]);
    expect(Math.min(...reads.filter(([begin]) => begin !== 0).map(([begin]) => begin))).toBe(prefix.length + 1);
    expect(reads.filter(([begin]) => begin === 0).every(([, end]) => end === 3)).toBe(true);
    writeFileSync(path, "replacement");
    expect(await read(start + 6)).toMatchObject({ status: "file_changed_or_unavailable" });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("reads a PDF page from ranges without loading the whole shared file", async () => {
  const bytes = Buffer.from(syntheticPdf(MOBILE_AGENT_MAX_FILE_BYTES));
  let readBytes = 0;
  const page = await readPrivatePdfPage({
    byte_length: bytes.length,
    read(begin, end) {
      readBytes += end - begin;
      return Uint8Array.from(bytes.subarray(begin, end));
    },
  }, 2);
  expect(page).toMatchObject({ status: "ok", text: "Page two: submit Friday" });
  expect(readBytes).toBeGreaterThan(0);
  expect(readBytes).toBeLessThan(bytes.length);
  await expect(readPrivatePdfPage({
    byte_length: bytes.length,
    read(begin, end) {
      if (begin > 0) throw new Error("synthetic range read failure");
      return Uint8Array.from(bytes.subarray(begin, end));
    },
  }, 2)).rejects.toMatchObject({ code: "precondition_failed" });
});

it("locates an exact path or searches a subdirectory beyond the broad scan budget", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "pi-pc-scope-")));
  try {
    const shared = join(root, "shared");
    const archive = join(shared, "归档");
    mkdirSync(shared);
    mkdirSync(archive);
    for (let i = 0; i <= 2_000; i++) writeFileSync(join(shared, `sample-${i}.txt`), "合成文件");
    const original = join(archive, "项目计划.md");
    const moved = join(archive, "项目新计划.md");
    writeFileSync(original, "旧位置");
    writeFileSync(join(archive, "项目说明.md"), "另一份资料");
    const source = privatePcFileSource([{ id: "work", label: "工作资料", path: shared }]);

    expect(source.search("项目", 12)).toMatchObject({
      matches: [], partial: true, partial_reasons: ["scan_limit"],
      folders: [{ id: "work", label: "工作资料" }],
    });
    expect(source.search("项目", 1, "work", "归档")).toMatchObject({ partial_reasons: ["result_limit"] });
    renameSync(original, moved);
    expect(source.search("", 12, "work", "归档/项目计划.md")).toMatchObject({
      matches: [], partial_reasons: ["unavailable"],
    });
    expect(source.search("", 12, "work", "归档/项目新计划.md")).toMatchObject({
      matches: [{ relative_path: join("归档", "项目新计划.md") }], partial: false,
    });
    expect(() => source.search("", 12, "work", "../outside.md")).toThrow("相对路径");
    expect(() => source.search("", 12, "work", moved)).toThrow("相对路径");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("skips a directory link that points out of a shared folder", ({ skip }) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "pi-pc-link-")));
  try {
    const shared = join(root, "shared");
    const outside = join(root, "outside");
    mkdirSync(shared);
    mkdirSync(outside);
    writeFileSync(join(outside, "unshared.md"), "OUTSIDE-CANARY");
    try {
      symlinkSync(outside, join(shared, "linked"), process.platform === "win32" ? "junction" : "dir");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EPERM") throw error;
      skip("This host does not allow creating a test directory link");
    }
    const source = privatePcFileSource([{ id: "test", path: shared }]);
    expect(source.search("unshared", 12).matches).toEqual([]);
    expect(source.search("", 12, "test", "linked/unshared.md")).toMatchObject({
      matches: [], partial_reasons: ["unavailable"],
    });
    expect(() => source.snapshot({ folder_id: "test", folder_label: "shared", relative_path: join("linked", "unshared.md"), name: "unshared.md" }, 32))
      .toThrow("本机来源不可用");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
