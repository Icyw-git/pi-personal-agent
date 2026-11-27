import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
  type Model,
} from "@earendil-works/pi-ai/compat";
import { expect, it } from "vitest";
import { fromBufferPromise } from "yauzl";
import { PiLaneSessionFactory } from "../../src/adapters/pi/factory.js";
import { readPrivateOfficeSection } from "../../src/adapters/documents/officeText.js";
import { readPrivatePdfPage } from "../../src/adapters/documents/pdfDocument.js";
import { MOBILE_CSRF_HEADER } from "../../src/contracts/mobileHttp.js";
import { MOBILE_UPLOAD_CHUNK_BYTES } from "../../src/contracts/mobileUploads.js";
import { createSyntheticMobileHost } from "../../src/entries/gate03MobileHost.js";
import { SystemClock } from "../../src/infrastructure/systemClock.js";
import { syntheticDocumentArchive, syntheticDocx, syntheticPptx, syntheticXlsx } from "../support/officeFixtures.js";
import { syntheticPdf } from "../support/pdfFixtures.js";
import { syntheticArchiveWithImage } from "../support/zipFixtures.js";

const ORIGIN = "https://workbench.example.test:8443";
const PEER = {
  node_id: "SYNTHETIC-MOBILE-ATTACHMENTS-PHONE",
  user_id: "7311",
};
const ATTACHMENT_TEXT = "GATE03-ATTACHMENT：周五下午提交项目材料。";
const OUTPUT_TEXT = "整理结果：周五下午提交项目材料。";
const CHART_TITLE = "课程预算变动";
const REPORT_TITLE = "课程复盘";
const REPORT_BODY = ["周五前提交课程资料", ...Array.from({ length: 42 }, (_, index) => `复盘记录 ${index + 1}`), "复盘结束"].join("\n");
const WORD_REPORT_NAME = "可编辑课程复盘.docx";
const WORD_REPORT_BODY = "# 课程复盘\n## 截止时间\n周五前提交中文材料 <合成>。\n- 核对课程要求\n- 整理最终版本";
const ORIGINAL_PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

it("lets Pi read PDF and Office attachments and return a report, chart and source files", async () => {
  const root = mkdtempSync(join(tmpdir(), "pi-mobile-attachments-"));
  try {
    const directories = [
      "public-cwd",
      "private-cwd",
      "public-sessions",
      "public-agent",
      "private-agent",
    ];
    for (const directory of directories) {
      mkdirSync(join(root, directory), { recursive: true });
    }
    const runtime = await ModelRuntime.create({
      authPath: join(root, "auth.json"),
      modelsPath: null,
      refreshOnCreate: false,
    });
    const cloud = fauxProvider({
      api: "faux-attachment-cloud",
      provider: "attachment-cloud",
      models: [{ id: "attachment-cloud-model" }],
    });
    const local = fauxProvider({
      api: "faux-attachment-local",
      provider: "attachment-local",
      models: [{ id: "attachment-local-model", input: ["text", "image"] }],
    });
    runtime.registerNativeProvider(cloud.provider);
    runtime.registerNativeProvider(local.provider);

    const toolResults: string[] = [];
    let budgetRows: string | undefined;
    let scanImageData: string | undefined;
    local.setResponses([
      fauxAssistantMessage([
        fauxToolCall(
          "read_private_attachment",
          { index: 1, max_chars: 120 },
          { id: "read-private-file" },
        ),
        fauxToolCall("read_private_attachment", { index: 2, page: 2, offset: 10, max_chars: 6 }, { id: "pdf-page-2" }),
        fauxToolCall("read_private_attachment", { index: 2, page: 3 }, { id: "pdf-empty-page" }),
        fauxToolCall("read_private_attachment", { index: 2, page: 4 }, { id: "pdf-missing-page" }),
        fauxToolCall("read_private_attachment", { index: 3, section: 2 }, { id: "word-section" }),
        fauxToolCall("read_private_attachment", { index: 4, section: 2 }, { id: "workbook-sheet" }),
        fauxToolCall("read_private_attachment", { index: 5, section: 2 }, { id: "presentation-slide" }),
        fauxToolCall("read_private_attachment", { index: 6 }, { id: "protected-office" }),
        fauxToolCall("read_private_attachment", { index: 7 }, { id: "invalid-office" }),
      ], { stopReason: "toolUse" }),
      (context) => {
        for (const message of context.messages) {
          if (message.role !== "toolResult") continue;
          const text = message.content.flatMap((block) => block.type === "text" ? [block.text] : []).join("\n");
          toolResults.push(text);
          if (message.toolCallId === "workbook-sheet") budgetRows = (JSON.parse(text) as { content: string }).content;
        }
        return fauxAssistantMessage([
          fauxToolCall("read_private_attachment", { index: 2, page: 3, pdf_mode: "image" }, { id: "pdf-scan-image" }),
          fauxToolCall("read_private_attachment", { index: 2, page: 4, pdf_mode: "image" }, { id: "pdf-missing-image" }),
          fauxToolCall("read_private_attachment", { index: 1, pdf_mode: "image" }, { id: "non-pdf-image" }),
        ], { stopReason: "toolUse" });
      },
      (context) => {
        for (const message of context.messages) {
          if (message.role !== "toolResult") continue;
          const image = message.content.find((block) => block.type === "image");
          if (message.toolCallId === "pdf-scan-image") {
            const text = message.content.find((block) => block.type === "text");
            if (image?.type !== "image" || text?.type !== "text") throw new Error("missing visual PDF result");
            expect(image.mimeType).toBe("image/png");
            expect(JSON.parse(text.text)).toMatchObject({ status: "ok", mode: "image", page: 3, page_count: 3 });
            scanImageData = image.data;
          } else if (message.toolCallId === "pdf-missing-image" || message.toolCallId === "non-pdf-image") {
            expect(image).toBeUndefined();
            const text = message.content.find((block) => block.type === "text");
            if (text?.type !== "text") throw new Error("missing PDF failure status");
            toolResults.push(text.text);
          }
        }
        return fauxAssistantMessage([
          fauxToolCall(
            "write_private_output",
            {
              name: "整理结果.md",
              mime_type: "text/markdown",
              content: OUTPUT_TEXT,
            },
            { id: "write-private-result" },
          ),
        ], { stopReason: "toolUse" });
      },
      fauxAssistantMessage([
        fauxToolCall("attach_private_input", { kind: "image", index: 1 }),
      ], { stopReason: "toolUse" }),
      fauxAssistantMessage([
        fauxToolCall("attach_private_input", { kind: "file", index: 5 }),
      ], { stopReason: "toolUse" }),
      () => {
        if (budgetRows === undefined) throw new Error("workbook contents missing");
        const points = budgetRows.trim().split("\n").map((row) => {
          const [, label, value] = /^[A-Z]+\d+: (.+)\t[A-Z]+\d+: (-?\d+)$/u.exec(row) ?? [];
          if (label === undefined || value === undefined) throw new Error("unexpected budget row");
          return { label, value: Number(value) };
        });
        return fauxAssistantMessage([
          fauxToolCall("render_private_chart", { title: CHART_TITLE, unit: "单位：元", points }),
        ], { stopReason: "toolUse" });
      },
      fauxAssistantMessage([
        fauxToolCall("attach_private_input", { kind: "file", index: 2 }),
      ], { stopReason: "toolUse" }),
      fauxAssistantMessage([
        fauxToolCall("write_private_output", { name: `${REPORT_TITLE}.pdf`, content: REPORT_BODY }),
      ], { stopReason: "toolUse" }),
      fauxAssistantMessage([
        fauxToolCall("attach_private_input", { kind: "file", index: 4 }),
      ], { stopReason: "toolUse" }),
      fauxAssistantMessage([
        fauxToolCall("write_private_output", { name: WORD_REPORT_NAME, content: WORD_REPORT_BODY }, { id: "write-word-report" }),
        fauxToolCall("write_private_output", { name: "invalid.xlsx", content: "A,B" }, { id: "wrong-binary-output" }),
      ], { stopReason: "toolUse" }),
      (context) => {
        const results = context.messages.filter((entry) => entry.role === "toolResult");
        expect(results.find((entry) => entry.toolCallId === "write-word-report")).toMatchObject({ isError: false });
        expect(results.find((entry) => entry.toolCallId === "wrong-binary-output")).toMatchObject({ isError: true });
        return fauxAssistantMessage("已整理结果，并附上预算图表、原图和演示文稿。");
      },
    ]);

    const laneSessions = new PiLaneSessionFactory({
      public: {
        profile_id: "attachment-public",
        cwd: join(root, "public-cwd"),
        agent_dir: join(root, "public-agent"),
        session_dir: join(root, "public-sessions"),
        runtime,
        model: cloud.getModel() as unknown as Model<never>,
      },
      private: {
        profile_id: "attachment-private",
        cwd: join(root, "private-cwd"),
        agent_dir: join(root, "private-agent"),
        runtime,
        model: local.getModel() as unknown as Model<never>,
        local_provider_id: "attachment-local",
      },
    });
    const host = createSyntheticMobileHost(
      {
        origin: ORIGIN,
        rp_id: "workbench.example.test",
        bind_host: "127.0.0.1",
        port: 8443,
        cert_path: resolve(root, "cert.pem"),
        key_path: resolve(root, "key.pem"),
      },
      new SystemClock(),
      { tailscalePeer: PEER, laneSessions },
    );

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
      if (cookie === undefined) throw new Error("missing mobile session");

      const formPage = await host.handle(
        new Request(`${ORIGIN}/mobile/agent/page`, { headers: { cookie } }),
        PEER,
      );
      const formHtml = await formPage.text();
      const requestId = formHtml.match(
        /id="pi-agent-request-id" type="hidden" value="([^"]+)"/u,
      )?.[1];
      const csrf = formHtml.match(
        /name="pi-csrf" content="([^"]+)"/u,
      )?.[1];
      if (requestId === undefined || csrf === undefined) {
        throw new Error("missing mobile request form data");
      }

      const form = new FormData();
      form.set("request_id", requestId);
      form.set("input", "读取附件并整理成一份可下载的结果，把课程预算画成条形图，附上原图和演示文稿。");
      form.append(
        "files",
        new File([ATTACHMENT_TEXT], "项目要求.md", {
          type: "text/markdown",
        }),
      );
      form.append("images", new File([Buffer.from(ORIGINAL_PNG, "base64")], "original.png", {
        type: "image/png",
      }));
      const pdf = syntheticPdf();
      form.append("files", new File([pdf], "agenda.pdf", { type: "application/octet-stream" }));
      const deck = syntheticPptx();
      form.append("files", new File([syntheticDocx()], "课程说明.docx"));
      const workbookBytes = syntheticXlsx();
      form.append("files", new File([workbookBytes], "课程预算.xlsx", { type: "application/zip" }));
      form.append("files", new File([deck], "项目计划.pptx", { type: "application/vnd.openxmlformats-officedocument.presentationml.presentation" }));
      form.append("files", new File([Buffer.from("d0cf11e0a1b11ae1", "hex")], "protected.xlsx"));
      form.append("files", new File(["damaged package"], "broken.docx"));
      form.append("files", new File(["not a PDF"], "broken.pdf", { type: "application/pdf" }));
      const submitted = await host.handle(
        new Request(`${ORIGIN}/mobile/agent`, {
          method: "POST",
          headers: {
            cookie,
            origin: ORIGIN,
            [MOBILE_CSRF_HEADER]: csrf,
          },
          body: form,
        }),
        PEER,
      );
      expect(submitted.status).toBe(200);

      const requestUrl = `${ORIGIN}/mobile/agent/${requestId}`;
      const events = await host.handle(new Request(`${requestUrl}/events`, { headers: { cookie } }), PEER);
      const stream = await events.text();
      expect(stream).toContain('"type":"done"');
      expect(stream).toContain('"name":"原图-1.png"');
      expect(stream).toContain(`"name":"${CHART_TITLE}.png"`);
      expect(stream).not.toContain(ORIGINAL_PNG);
      expect(stream).not.toMatch(/(?:DOCX|XLSX|PPTX)-CANARY/u);
      const result = await host.handle(new Request(requestUrl, { headers: { cookie } }), PEER);
      expect(await result.json()).toMatchObject({
        request: {
          state: "settled",
          response: "已整理结果，并附上预算图表、原图和演示文稿。",
          files: expect.arrayContaining([expect.objectContaining({
            index: 1,
            name: "项目要求.md",
            preview_kind: "text",
          }), expect.objectContaining({
            index: 2,
            name: "agenda.pdf",
            preview_kind: "pdf",
          }), expect.objectContaining({ index: 3, name: "课程说明.docx", preview_kind: "office" })]),
          outputs: [{
            kind: "file",
            index: 1,
            name: "整理结果.md",
            preview_kind: "text",
          }, {
            kind: "image",
            index: 2,
            name: "原图-1.png",
            preview_kind: "image",
          }, {
            kind: "file",
            index: 3,
            name: "项目计划.pptx",
            preview_kind: "office",
          }, {
            kind: "image",
            index: 4,
            name: `${CHART_TITLE}.png`,
            preview_kind: "image",
          }, {
            kind: "file",
            index: 5,
            name: "agenda.pdf",
            preview_kind: "pdf",
          }, {
            kind: "file",
            index: 6,
            name: `${REPORT_TITLE}.pdf`,
            preview_kind: "pdf",
          }, {
            kind: "file",
            index: 7,
            name: "课程预算.xlsx",
            preview_kind: "office",
          }, {
            kind: "file",
            index: 8,
            name: WORD_REPORT_NAME,
            preview_kind: "office",
          }],
        },
      });

      expect(toolResults.join("\n")).toContain(ATTACHMENT_TEXT);
      for (const result of toolResults) expect(result).toMatch(/^\{/u);
      expect(toolResults.map((result) => JSON.parse(result))).toEqual(expect.arrayContaining([
        expect.objectContaining({ status: "ok", page: 2, page_count: 3, content: "submit", next_offset: 16 }),
        expect.objectContaining({ status: "no_page_text", page: 3, page_count: 3, visual_available: true }),
        expect.objectContaining({ status: "page_out_of_range", page_count: 3 }),
        expect.objectContaining({ status: "page_out_of_range", page: 4, page_count: 3 }),
        expect.objectContaining({ status: "unsupported", reason: "not_pdf" }),
        expect.objectContaining({ status: "ok", section: 2, section_count: 2, content: "DOCX-CANARY 第 21 段 <草稿>\n" }),
        expect.objectContaining({ status: "ok", title: "预算", content: "B4: XLSX-CANARY 总计\tD4: 150\nB5: 支出\tD5: -25\n" }),
        expect.objectContaining({ status: "ok", title: "第 2 张幻灯片", content: "PPTX-CANARY 项目计划\n" }),
        expect.objectContaining({ status: "protected_or_legacy", name: "protected.xlsx" }),
        expect.objectContaining({ status: "invalid_office", name: "broken.docx" }),
      ]));
      expect(toolResults.join("\n")).not.toContain("cover only");
      const get = (url: string) => host.handle(new Request(url, { headers: { cookie } }), PEER);
      const pdfOriginal = await get(`${requestUrl}/file/2`);
      expect(pdfOriginal.headers.get("content-type")).toBe("application/pdf");
      expect(await pdfOriginal.text()).toBe(pdf);
      const pdfOutput = await get(`${requestUrl}/output/5`);
      expect(await pdfOutput.text()).toBe(pdf);

      const pdfPage = await get(`${requestUrl}/file/2/preview?page=2`);
      expect(pdfPage.headers.get("cache-control")).toContain("no-store");
      expect(pdfPage.headers.get("content-security-policy")).toContain("form-action 'self'");
      const pdfHtml = await pdfPage.text();
      const pdfPath = `/mobile/agent/${requestId}/file/2`;
      expect(pdfHtml).toContain("第 2 页，共 3 页");
      expect(pdfHtml).toContain(`src="${pdfPath}/preview/image?page=2"`);
      expect(pdfHtml).toContain(`href="${pdfPath}/preview?page=1">上一页`);
      expect(pdfHtml).toContain(`data-agent-navigation="page" href="${pdfPath}/preview?page=3">下一页`);
      expect(pdfHtml).toContain(`<form method="get" data-agent-preview-jump action="${pdfPath}/preview">`);
      expect(pdfHtml).toContain('name="page" value="2"');
      expect(await (await get(`${requestUrl}/file/2/preview?page=3`)).text()).toContain("第 3 页，共 3 页");
      expect(pdfHtml).toContain(`href="${pdfPath}" download`);
      expect(pdfHtml).not.toContain("Page two: submit Friday");
      expect(await (await get(`${requestUrl}/output/5/preview`)).text()).toContain("第 1 页，共 3 页");

      const scanUrl = `${requestUrl}/output/5/preview/image?page=3`;
      expect((await host.handle(new Request(scanUrl), PEER)).status).toBe(401);
      const scan = await get(scanUrl);
      expect(scan.headers.get("content-type")).toBe("image/png");
      expect(scan.headers.get("cache-control")).toContain("no-store");
      if (scanImageData === undefined) throw new Error("local model did not receive the raster-only PDF page");
      expect(stream).not.toContain(scanImageData);
      const scanBytes = Buffer.from(await scan.arrayBuffer());
      expect(Buffer.from(scanImageData, "base64")).toEqual(scanBytes);
      const scanImage = await loadImage(scanBytes);
      const scanCanvas = createCanvas(scanImage.width, scanImage.height);
      const scanContext = scanCanvas.getContext("2d");
      scanContext.drawImage(scanImage, 0, 0);
      const scanColor = scanContext.getImageData(scanImage.width / 2, scanImage.height / 2, 1, 1).data;
      expect([...scanColor]).toEqual([34, 102, 153, 255]);
      expect(await (await get(`${requestUrl}/file/2/preview?page=4`)).text()).toContain("没有这一页");
      expect((await get(`${requestUrl}/file/2/preview?page=1&page=2`)).status).toBe(400);
      const brokenPdf = await get(`${requestUrl}/file/8/preview`);
      expect(await brokenPdf.text()).toContain("这个 PDF 暂时无法预览");
      const output = await host.handle(
        new Request(`${ORIGIN}/mobile/agent/${requestId}/output/1`, {
          headers: { cookie },
        }),
        PEER,
      );
      expect(output.status).toBe(200);
      expect(await output.text()).toBe(OUTPUT_TEXT);
      const original = await host.handle(new Request(`${requestUrl}/output/2`, { headers: { cookie } }), PEER);
      expect(original.headers.get("content-type")).toBe("image/png");
      expect(Buffer.from(await original.arrayBuffer()).toString("base64")).toBe(ORIGINAL_PNG);
      const page = await host.handle(new Request(`${requestUrl}/page`, { headers: { cookie } }), PEER);
      const requestHtml = await page.text();
      expect(requestHtml).toContain(`href="${pdfPath}/preview"`);
      expect(requestHtml).toContain(`href="/mobile/agent/${requestId}/output/5/preview"`);
      expect(requestHtml).toContain(`src="/mobile/agent/${requestId}/output/2"`);
      expect(requestHtml).toContain(`href="/mobile/agent/${requestId}/output/3/preview"`);
      const chartHref = `/mobile/agent/${requestId}/output/4`;
      expect(requestHtml).toContain(`href="${chartHref}/preview"`);
      const chartPreview = await host.handle(new Request(`${ORIGIN}${chartHref}/preview`, { headers: { cookie } }), PEER);
      expect(chartPreview.status).toBe(200);
      expect(chartPreview.headers.get("cache-control")).toContain("no-store");
      const chartHtml = await chartPreview.text();
      expect(chartHtml).toContain(`src="${chartHref}"`);
      expect(chartHtml).toContain(`href="${chartHref}" download`);
      expect(chartHtml).toContain(`href="/mobile/agent/${requestId}/page"`);
      expect((await host.handle(new Request(`${ORIGIN}${chartHref}`), PEER)).status).toBe(401);
      const chart = await host.handle(new Request(`${ORIGIN}${chartHref}`, { headers: { cookie } }), PEER);
      expect(chart.headers.get("content-type")).toBe("image/png");
      const png = Buffer.from(await chart.arrayBuffer());
      expect(stream).not.toContain(png.toString("base64"));
      const image = await loadImage(png);
      const canvas = createCanvas(image.width, image.height);
      const context = canvas.getContext("2d");
      context.drawImage(image, 0, 0);
      const pixels = context.getImageData(0, 0, image.width, image.height).data;
      let positivePixels = 0;
      let negativePixels = 0;
      for (let i = 0; i < pixels.length; i += 4) {
        if (pixels[i] === 22 && pixels[i + 1] === 109 && pixels[i + 2] === 105) positivePixels++;
        if (pixels[i] === 173 && pixels[i + 1] === 75 && pixels[i + 2] === 50) negativePixels++;
      }
      expect(negativePixels).toBeGreaterThan(0);
      expect(positivePixels / negativePixels).toBeCloseTo(6, 0);
      const wordUrl = `${requestUrl}/file/3/preview?section=2`;
      const word = await host.handle(new Request(wordUrl, { headers: { cookie } }), PEER);
      expect(word.headers.get("cache-control")).toContain("no-store");
      expect(await word.text()).toContain("DOCX-CANARY 第 21 段 &lt;草稿&gt;");
      const worksheetUrl = `${requestUrl}/file/4/preview`;
      const workbook = await get(`${worksheetUrl}?section=2`);
      expect(workbook.headers.get("cache-control")).toContain("no-store");
      const workbookHtml = await workbook.text();
      expect(workbookHtml).toContain("<h2>预算</h2>");
      expect(workbookHtml).toContain('<th scope="col">D</th>');
      expect(workbookHtml).toContain('<th scope="row">4</th><td></td><td>XLSX-CANARY 总计</td><td></td><td>150</td>');
      expect(workbookHtml).toContain(`/mobile/agent/${requestId}/file/4/preview?section=1`);
      expect(workbookHtml).toContain(`<form method="get" data-agent-preview-jump action="/mobile/agent/${requestId}/file/4/preview">`);
      expect(workbookHtml).toContain('name="section" value="2"');
      expect(await (await get(`${worksheetUrl}?section=2&offset=0`)).text()).toContain("D4: 150");
      const workbookIndex = await (await get(worksheetUrl)).text();
      expect(workbookIndex).toContain("section=1&amp;row=31&amp;column=1");
      expect(workbookIndex).toContain("section=1&amp;row=1&amp;column=13");
      expect(workbookIndex).not.toContain('<th scope="row">31</th>');
      const workbookResultUrl = `${requestUrl}/output/7`;
      const secondGridPage = await (await get(`${workbookResultUrl}/preview?row=31&column=25`)).text();
      expect(secondGridPage).toContain('<th scope="col">AA</th>');
      expect(secondGridPage).toContain('<th scope="row">80</th><td></td><td></td><td>&lt;script&gt;一项补充&lt;/script&gt;</td>');
      expect(secondGridPage).toContain("section=1&amp;row=1&amp;column=25");
      const jumpedGrid = await get(`${workbookResultUrl}/preview?section=1&row=80&column=aa`);
      expect(jumpedGrid.status).toBe(200);
      const jumpedHtml = await jumpedGrid.text();
      expect(jumpedHtml).toContain('name="column" value="AA"');
      expect(jumpedHtml).toContain('<th scope="row">80</th><td>&lt;script&gt;一项补充&lt;/script&gt;</td>');
      expect(Buffer.from(await (await get(workbookResultUrl)).arrayBuffer())).toEqual(workbookBytes);
      expect((await host.handle(new Request(`${workbookResultUrl}/preview`), PEER)).status).toBe(401);
      expect((await get(`${worksheetUrl}?row=0`)).status).toBe(400);
      expect((await get(`${worksheetUrl}?section=2&column=1&column=2`)).status).toBe(400);
      expect(await (await get(`${worksheetUrl}?row=81`)).text()).toContain("回到工作表开头");
      const protectedFile = await host.handle(new Request(`${requestUrl}/file/6/preview`, { headers: { cookie } }), PEER);
      expect(await protectedFile.text()).toContain("文件可能已加密或使用旧版 Office 格式。");
      const denied = await host.handle(new Request(wordUrl), PEER);
      expect(await denied.text()).not.toContain("DOCX-CANARY");
      expect(denied.status).toBe(401);
      const resultUrl = `${requestUrl}/output/3`;
      const resultPreview = await host.handle(new Request(`${resultUrl}/preview?section=2`, { headers: { cookie } }), PEER);
      const resultHtml = await resultPreview.text();
      expect(resultHtml).toContain("PPTX-CANARY 项目计划");
      expect(resultHtml).not.toContain("assets.example.test");
      expect(resultHtml).toContain(`/mobile/agent/${requestId}/output/3" download`);
      const download = await host.handle(new Request(resultUrl, { headers: { cookie } }), PEER);
      expect(download.headers.get("content-disposition")).toContain("attachment");
      expect(Buffer.from(await download.arrayBuffer())).toEqual(deck);
      const reportUrl = `${requestUrl}/output/6`;
      const report = await get(reportUrl);
      expect(report.headers.get("content-type")).toBe("application/pdf");
      const reportBytes = new Uint8Array(await report.arrayBuffer());
      expect(Buffer.from(reportBytes.subarray(0, 5)).toString()).toBe("%PDF-");
      expect(await readPrivatePdfPage(reportBytes.slice(), 1)).toMatchObject({
        status: "ok", page_count: 2, text: expect.stringContaining("周五前提交课程资料"),
      });
      expect(await readPrivatePdfPage(reportBytes.slice(), 2)).toMatchObject({
        status: "ok", page_count: 2, text: expect.stringContaining("复盘结束"),
      });
      expect(await (await get(`${reportUrl}/preview?page=2`)).text()).toContain("第 2 页，共 2 页");
      expect((await get(`${reportUrl}/preview/image?page=2`)).headers.get("content-type")).toBe("image/png");
      expect(stream).not.toContain(Buffer.from(reportBytes).toString("base64").slice(0, 64));
      const wordReportUrl = `${requestUrl}/output/8`;
      const wordReport = await get(wordReportUrl);
      expect(wordReport.headers.get("content-type")).toBe("application/vnd.openxmlformats-officedocument.wordprocessingml.document");
      expect(wordReport.headers.get("content-disposition")).toContain("attachment");
      expect(wordReport.headers.get("x-content-type-options")).toBe("nosniff");
      const wordReportBytes = Buffer.from(await wordReport.arrayBuffer());
      expect(wordReportBytes.subarray(0, 4)).toEqual(Buffer.from([0x50, 0x4b, 0x03, 0x04]));
      expect(await readPrivateOfficeSection(wordReportBytes, "docx", { section: 1, offset: 0, max_chars: 2_000 }))
        .toMatchObject({ status: "ok", content: "课程复盘\n截止时间\n周五前提交中文材料 <合成>。\n核对课程要求\n整理最终版本\n" });
      const wordReportHtml = await (await get(`${wordReportUrl}/preview`)).text();
      expect(wordReportHtml).toContain("周五前提交中文材料 &lt;合成&gt;。");
      expect(wordReportHtml).toContain('download>下载原文件');
      expect((await host.handle(new Request(`${wordReportUrl}/preview`), PEER)).status).toBe(401);
      expect(stream).not.toContain(wordReportBytes.toString("base64").slice(0, 64));
      expect(stream).not.toContain("周五前提交中文材料");
      expect(local.state.callCount).toBe(11);

      const followUpId = "request_attachment_follow_up";
      const submitRequest = async (id: string, input: string, parentId?: string) => {
        const followUp = await host.handle(new Request(`${ORIGIN}/mobile/agent`, {
          method: "POST",
          headers: { cookie, origin: ORIGIN, [MOBILE_CSRF_HEADER]: csrf, "content-type": "application/json" },
          body: JSON.stringify({ request_id: id, parent_request_id: parentId, input }),
        }), PEER);
        expect(followUp.status).toBe(200);
        return (await get(`${ORIGIN}/mobile/agent/${id}/events`)).text();
      };
      local.setResponses([
        fauxAssistantMessage([fauxToolCall("list_previous_attachments", {})], { stopReason: "toolUse" }),
        (context) => {
          const message = context.messages.findLast((entry) => entry.role === "toolResult");
          const block = message?.content.find((entry) => entry.type === "text");
          if (block?.type !== "text") throw new Error("missing previous attachment listing");
          expect(JSON.parse(block.text)).toMatchObject({ turn: 1, available_turns: [1], attachments: expect.arrayContaining([
            { source: "image", index: 1, name: "原图-1.png", mime_type: "image/png" },
            expect.objectContaining({ source: "file", index: 1, name: "项目要求.md" }),
            expect.objectContaining({ source: "output", index: 4, name: `${CHART_TITLE}.png` }),
          ]) });
          expect(block.text).not.toContain(requestId);
          expect(block.text).not.toContain(ATTACHMENT_TEXT);
          expect(block.text).not.toContain(ORIGINAL_PNG);
          return fauxAssistantMessage([
            fauxToolCall("use_previous_attachment", { turn: 1, source: "file", index: 1, operation: "read" }, { id: "previous-markdown" }),
            fauxToolCall("use_previous_attachment", { turn: 1, source: "output", index: 4, operation: "read" }, { id: "previous-chart" }),
            fauxToolCall("use_previous_attachment", { turn: 1, source: "output", index: 5, operation: "attach" }, { id: "previous-pdf" }),
            fauxToolCall("use_previous_attachment", { turn: 2, source: "output", index: 4, operation: "read" }, { id: "unrelated-turn" }),
          ], { stopReason: "toolUse" });
        },
        (context) => {
          const results = context.messages.filter((message) => message.role === "toolResult");
          const text = results.find((message) => message.toolCallId === "previous-markdown");
          expect(text?.content).toEqual([{ type: "text", text: expect.stringContaining(ATTACHMENT_TEXT) }]);
          const chartResult = results.find((message) => message.toolCallId === "previous-chart");
          expect(chartResult?.content).toContainEqual({ type: "image", data: png.toString("base64"), mimeType: "image/png" });
          expect(results.find((message) => message.toolCallId === "unrelated-turn")?.isError).toBe(true);
          return fauxAssistantMessage("已参考原要求和预算图，附上原 PDF。");
        },
      ]);
      const followUp = await submitRequest(followUpId, "参考上一轮的要求和预算图，再把原 PDF 附上。", requestId);
      expect(followUp).toContain("已参考原要求和预算图，附上原 PDF。");
      expect(followUp).not.toContain(png.toString("base64"));
      expect(await (await get(`${ORIGIN}/mobile/agent/${followUpId}/output/1`)).text()).toBe(pdf);
      expect((await get(`${ORIGIN}/mobile/agent/${followUpId}/output/2`)).status).toBe(409);

      local.setResponses([
        fauxAssistantMessage([fauxToolCall("list_previous_attachments", { turn: 2 })], { stopReason: "toolUse" }),
        (context) => {
          const message = context.messages.findLast((entry) => entry.role === "toolResult");
          const block = message?.content.find((entry) => entry.type === "text");
          if (block?.type !== "text") throw new Error("missing earlier attachment listing");
          expect(JSON.parse(block.text)).toMatchObject({ turn: 2, available_turns: [1, 2], attachments: expect.arrayContaining([
            expect.objectContaining({ source: "output", name: `${CHART_TITLE}.png` }),
          ]) });
          return fauxAssistantMessage("已找到最初生成的预算图。");
        },
      ]);
      const grandchild = await submitRequest("request_attachment_second_follow_up", "再找最初生成的预算图。", followUpId);
      expect(grandchild).toContain("已找到最初生成的预算图。");

      const historyRequestId = "request_attachment_search";
      let historyHandle = "";
      local.setResponses([
        fauxAssistantMessage([
          fauxToolCall("search_private_attachments", { query: "课程预算", source: "file", limit: 1 }, { id: "history-workbook" }),
          fauxToolCall("search_private_attachments", { query: "课程预算画成条形图", match_request: true, source: "image" }, { id: "history-input-image" }),
          fauxToolCall("search_private_attachments", { query: "课程预算", before: "2001-01-01T00:00:00Z" }, { id: "history-old-window" }),
          fauxToolCall("search_private_attachments", { source: "output", limit: 1 }, { id: "history-outputs" }),
        ], { stopReason: "toolUse" }),
        (context) => {
          const searchResult = (id: string) => {
            const message = context.messages.find((entry) => entry.role === "toolResult" && entry.toolCallId === id);
            const block = message?.role === "toolResult" ? message.content.find((entry) => entry.type === "text") : undefined;
            if (block?.type !== "text") throw new Error("missing history attachment result");
            expect(block.text).not.toContain(requestId);
            expect(block.text).not.toContain("课程预算画成条形图");
            expect(block.text).not.toContain(ORIGINAL_PNG);
            return JSON.parse(block.text) as { next_cursor?: string; attachments: Array<{ attachment_id: string; name: string }> };
          };
          const workbook = searchResult("history-workbook").attachments;
          const photos = searchResult("history-input-image").attachments;
          expect(workbook).toEqual([expect.objectContaining({ name: "课程预算.xlsx" })]);
          expect(photos).toEqual([expect.objectContaining({ name: "原图-1.png" })]);
          expect(searchResult("history-old-window").attachments).toEqual([]);
          const outputs = searchResult("history-outputs");
          expect(outputs.attachments).toHaveLength(1);
          if (outputs.next_cursor === undefined) throw new Error("missing history continuation cursor");
          historyHandle = workbook[0]!.attachment_id;
          return fauxAssistantMessage([
            fauxToolCall("use_previous_attachment", { attachment_id: historyHandle, operation: "read", section: 2 }, { id: "history-read-workbook" }),
            fauxToolCall("use_previous_attachment", { attachment_id: historyHandle, operation: "attach" }, { id: "history-attach-workbook" }),
            fauxToolCall("use_previous_attachment", { attachment_id: photos[0]!.attachment_id, operation: "read" }, { id: "history-read-image" }),
            fauxToolCall("search_private_attachments", { cursor: outputs.next_cursor }, { id: "history-outputs-next" }),
          ], { stopReason: "toolUse" });
        },
        (context) => {
          const results = context.messages.filter((entry) => entry.role === "toolResult");
          expect(results.find((entry) => entry.toolCallId === "history-read-workbook")?.content)
            .toContainEqual({ type: "text", text: expect.stringContaining("D4: 150") });
          expect(results.find((entry) => entry.toolCallId === "history-read-image")?.content)
            .toContainEqual({ type: "image", data: ORIGINAL_PNG, mimeType: "image/png" });
          expect(results.find((entry) => entry.toolCallId === "history-outputs-next"))
            .toMatchObject({ isError: false, content: [{ type: "text", text: expect.stringContaining('"source":"output"') }] });
          return fauxAssistantMessage("找到了之前的预算表，并附上原件。");
        },
      ]);
      const historyReply = await submitRequest(historyRequestId, "找一下之前上传的课程预算表和那张原图，把预算表附上。");
      expect(historyReply).toContain("找到了之前的预算表，并附上原件。");
      expect(historyReply).not.toContain(ORIGINAL_PNG);
      expect(historyReply).not.toContain(historyHandle);
      expect(Buffer.from(await (await get(`${ORIGIN}/mobile/agent/${historyRequestId}/output/1`)).arrayBuffer())).toEqual(workbookBytes);
      const historyPage = await (await get(`${ORIGIN}/mobile/agent/${historyRequestId}/page`)).text();
      expect(historyPage).toContain("<summary>本次依据 ");
      expect(historyPage).toContain(`/mobile/agent/${requestId}/page`);

      local.setResponses([
        fauxAssistantMessage([
          fauxToolCall("use_previous_attachment", { attachment_id: historyHandle, operation: "attach" }, { id: "reused-attachment-handle" }),
        ], { stopReason: "toolUse" }),
        (context) => {
          expect(context.messages.find((entry) => entry.role === "toolResult" && entry.toolCallId === "reused-attachment-handle"))
            .toMatchObject({ isError: true });
          return fauxAssistantMessage("请重新查找这一份附件。");
        },
      ]);
      const replay = await submitRequest("request_attachment_handle_replay", "再次核对附件。");
      expect(replay).toContain("请重新查找这一份附件。");

      const generatedWorkbookId = "request_generate_private_workbook";
      const generatedWorkbookName = "预算汇总.xlsx";
      const workbookRows = [
        ["项目", "金额", "已核对", "标签"],
        ["资料", -25, true, "00123"],
        ["待确认", null, false, "=1+1"],
      ];
      local.setResponses([
        fauxAssistantMessage([
          fauxToolCall("write_private_workbook", {
            name: generatedWorkbookName,
            sheets: [
              { name: "预算", header_row: true, rows: workbookRows },
              { name: "备注", rows: [["来源"], ["<合成预算说明>"]] },
            ],
          }, { id: "write-budget-workbook" }),
          fauxToolCall("write_private_workbook", {
            name: "duplicate.xlsx",
            sheets: [{ name: "SheetA", rows: [["text"]] }, { name: "sheeta", rows: [["other"]] }],
          }, { id: "invalid-duplicate-sheets" }),
        ], { stopReason: "toolUse" }),
        (context) => {
          const results = context.messages.filter((entry) => entry.role === "toolResult");
          expect(results.find((entry) => entry.toolCallId === "write-budget-workbook"))
            .toMatchObject({ isError: false, content: [{ type: "text", text: expect.stringContaining('"sheets":2') }] });
          expect(results.find((entry) => entry.toolCallId === "invalid-duplicate-sheets"))
            .toMatchObject({ isError: true });
          return fauxAssistantMessage("已生成含预算和备注的 Excel 工作簿。");
        },
      ]);
      const workbookReply = await submitRequest(generatedWorkbookId, "把预算整理成 Excel，分成预算和备注两张表。");
      expect(workbookReply).toContain("已生成含预算和备注的 Excel 工作簿。");
      expect(workbookReply).not.toContain("合成预算说明");
      const generatedWorkbookUrl = `${ORIGIN}/mobile/agent/${generatedWorkbookId}/output/1`;
      const generatedWorkbook = await get(generatedWorkbookUrl);
      expect(generatedWorkbook.headers.get("content-type")).toBe("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
      expect(generatedWorkbook.headers.get("content-disposition")).toContain("attachment");
      expect(generatedWorkbook.headers.get("x-content-type-options")).toBe("nosniff");
      const generatedWorkbookBytes = Buffer.from(await generatedWorkbook.arrayBuffer());
      expect(workbookReply).not.toContain(generatedWorkbookBytes.toString("base64").slice(0, 64));
      const budgetPreview = await (await get(`${generatedWorkbookUrl}/preview`)).text();
      expect(budgetPreview).toContain("<h2>预算</h2>");
      expect(budgetPreview).toContain("<td>资料</td><td>-25</td><td>TRUE</td><td>00123</td>");
      expect(budgetPreview).toContain("<td>待确认</td><td></td><td>FALSE</td><td>=1+1</td>");
      const notesPreview = await (await get(`${generatedWorkbookUrl}/preview?section=2`)).text();
      expect(notesPreview).toContain("<h2>备注</h2>");
      expect(notesPreview).toContain("&lt;合成预算说明&gt;");
      expect((await host.handle(new Request(`${generatedWorkbookUrl}/preview`), PEER)).status).toBe(401);
      expect((await get(`${ORIGIN}/mobile/agent/${generatedWorkbookId}/output/2`)).status).toBe(409);

      const zip = await fromBufferPromise(generatedWorkbookBytes, { lazyEntries: true, autoClose: false });
      try {
        let worksheet = "";
        for await (const entry of zip.eachEntry()) {
          if (entry.fileName !== "xl/worksheets/sheet1.xml") continue;
          const stream = await zip.openReadStreamPromise(entry);
          for await (const chunk of stream as AsyncIterable<Buffer>) worksheet += chunk.toString("utf8");
        }
        expect(worksheet).toContain('state="frozen"');
        expect(worksheet).toMatch(/<c[^>]*r="B2"[^>]*><v>-25<\/v><\/c>/u);
        expect(worksheet).toMatch(/<c[^>]*r="C2"[^>]*t="b"/u);
        expect(worksheet).toMatch(/<c[^>]*r="D2"[^>]*t="(?:s|inlineStr)"/u);
        expect(worksheet).toMatch(/<c[^>]*r="D3"[^>]*t="(?:s|inlineStr)"/u);
        expect(worksheet).not.toMatch(/<f[ >]/u);
      } finally {
        zip.close();
      }

      const generatedPresentationId = "request_generate_private_presentation";
      const generatedPresentationName = "项目汇报.pptx";
      local.setResponses([
        fauxAssistantMessage([
          fauxToolCall("write_private_presentation", {
            name: generatedPresentationName,
            slides: [{
              title: "项目复盘",
              body: ["课程材料整理", "合成数据演示"],
              layout: "title",
            }, {
              title: "下一步",
              body: ["核对附件", "<提交截止：周五>"],
              notes: "演讲者备注不应进入普通预览。",
            }],
          }, { id: "write-project-presentation" }),
          fauxToolCall("write_private_presentation", {
            name: "wrong.ppt",
            slides: [{ title: "错误格式" }],
          }, { id: "invalid-presentation-extension" }),
        ], { stopReason: "toolUse" }),
        (context) => {
          const results = context.messages.filter((entry) => entry.role === "toolResult");
          expect(results.find((entry) => entry.toolCallId === "write-project-presentation"))
            .toMatchObject({ isError: false, content: [{ type: "text", text: expect.stringContaining('"slides":2') }] });
          expect(results.find((entry) => entry.toolCallId === "invalid-presentation-extension"))
            .toMatchObject({ isError: true });
          return fauxAssistantMessage("已生成可编辑的项目汇报演示文稿。");
        },
      ]);
      const presentationReply = await submitRequest(
        generatedPresentationId,
        "把项目复盘整理成两页 PowerPoint。",
      );
      expect(presentationReply).toContain("已生成可编辑的项目汇报演示文稿。");
      const generatedPresentationUrl =
        `${ORIGIN}/mobile/agent/${generatedPresentationId}/output/1`;
      const generatedPresentation = await get(generatedPresentationUrl);
      expect(generatedPresentation.headers.get("content-type"))
        .toBe("application/vnd.openxmlformats-officedocument.presentationml.presentation");
      expect(generatedPresentation.headers.get("content-disposition")).toContain("attachment");
      expect(generatedPresentation.headers.get("x-content-type-options")).toBe("nosniff");
      const firstSlide = await (await get(`${generatedPresentationUrl}/preview?section=1`)).text();
      expect(firstSlide).toContain("<h2>第 1 张幻灯片</h2>");
      expect(firstSlide).toContain("项目复盘");
      expect(firstSlide).toContain("课程材料整理");
      expect(firstSlide).toContain("合成数据演示");
      const secondSlide = await (await get(`${generatedPresentationUrl}/preview?section=2`)).text();
      expect(secondSlide).toContain("<h2>第 2 张幻灯片</h2>");
      expect(secondSlide).toContain("下一步");
      expect(secondSlide).toContain("核对附件");
      expect(secondSlide).toContain("&lt;提交截止：周五&gt;");
      expect(secondSlide).not.toContain("演讲者备注不应进入普通预览");
      expect((await host.handle(new Request(`${generatedPresentationUrl}/preview`), PEER)).status).toBe(401);
      expect((await get(`${ORIGIN}/mobile/agent/${generatedPresentationId}/output/2`)).status).toBe(409);

      const uploadRequest = "request_chunked_documents";
      const uploadDocument = async (name: string, mimeType: string, bytes: Buffer) => {
        const id = randomUUID();
        const url = `${ORIGIN}/mobile/agent/${uploadRequest}/uploads/${id}`;
        const headers = { cookie, origin: ORIGIN, [MOBILE_CSRF_HEADER]: csrf };
        const chunks = Array.from({ length: Math.ceil(bytes.length / MOBILE_UPLOAD_CHUNK_BYTES) }, (_, index) =>
          bytes.subarray(index * MOBILE_UPLOAD_CHUNK_BYTES, (index + 1) * MOBILE_UPLOAD_CHUNK_BYTES));
        expect((await host.handle(new Request(url, { method: "POST", headers: { ...headers, "content-type": "application/json" },
          body: JSON.stringify({ name, mime_type: mimeType, byte_length: bytes.length,
            chunks: chunks.map((chunk) => createHash("sha256").update(chunk).digest("hex")) }),
        }), PEER)).status).toBe(200);
        for (const [index, chunk] of chunks.entries()) {
          expect((await host.handle(new Request(`${url}?offset=${index * MOBILE_UPLOAD_CHUNK_BYTES}`, {
            method: "PUT", headers: { ...headers, "content-type": "application/octet-stream" }, body: Uint8Array.from(chunk),
          }), PEER)).status).toBe(200);
        }
        return id;
      };
      const pdfUploadId = await uploadDocument("大合成报告.pdf", "application/pdf", Buffer.from(syntheticPdf(8 * MOBILE_UPLOAD_CHUNK_BYTES)));
      const workbookUploadId = await uploadDocument("合成工作簿.xlsx", "", syntheticXlsx());
      const docxUploadId = await uploadDocument("大合成文档.docx", "", syntheticDocx(8 * MOBILE_UPLOAD_CHUNK_BYTES));
      const archiveUploadId = await uploadDocument("合成资料.zip", "application/zip", syntheticDocumentArchive());
      local.setResponses([
        fauxAssistantMessage([
          fauxToolCall("read_private_attachment", { index: 2, page: 2 }, { id: "chunked-pdf" }),
          fauxToolCall("read_private_attachment", { index: 3, section: 2, row: 4, column: 2 }, { id: "chunked-workbook" }),
          fauxToolCall("attach_private_input", { index: 2, kind: "file" }, { id: "return-chunked-pdf" }),
          fauxToolCall("read_private_attachment", { index: 4, section: 2 }, { id: "chunked-docx" }),
          fauxToolCall("attach_private_input", { index: 4, kind: "file" }, { id: "return-chunked-docx" }),
          fauxToolCall("read_private_attachment", { index: 5 }, { id: "zip-list" }),
        ], { stopReason: "toolUse" }),
        (context) => {
          const results = context.messages.filter((entry) => entry.role === "toolResult");
          expect(results.find((entry) => entry.toolCallId === "chunked-pdf"))
            .toMatchObject({ isError: false, content: [{ type: "text", text: expect.stringContaining("Page two: submit Friday") }] });
          expect(results.find((entry) => entry.toolCallId === "chunked-workbook"))
            .toMatchObject({ isError: false, content: [{ type: "text", text: expect.stringContaining("XLSX-CANARY 总计") }] });
          expect(results.find((entry) => entry.toolCallId === "return-chunked-pdf"))
            .toMatchObject({ isError: false, content: [{ type: "text", text: expect.stringContaining('"status":"created"') }] });
          expect(results.find((entry) => entry.toolCallId === "chunked-docx"))
            .toMatchObject({ isError: false, content: [{ type: "text", text: expect.stringContaining("DOCX-CANARY 第 21 段") }] });
          expect(results.find((entry) => entry.toolCallId === "return-chunked-docx"))
            .toMatchObject({ isError: false, content: [{ type: "text", text: expect.stringContaining('"status":"created"') }] });
          const directory = results.find((entry) => entry.toolCallId === "zip-list")?.content[0];
          if (directory?.type !== "text") throw new Error("missing ZIP directory");
          const { archive } = JSON.parse(directory.text) as {
            archive: { skipped_unsafe: number; entries: { index: number; path: string }[] };
          };
          expect(archive.skipped_unsafe).toBe(1);
          expect(archive.entries.map(({ path }) => path)).toEqual([
            "notes/readme.md", "data/rows.csv", "report/summary.pdf", "report/draft.docx", "report/budget.xlsx",
          ]);
          return fauxAssistantMessage([
            fauxToolCall("read_private_attachment", { index: 5, archive_entry: archive.entries[1]!.index, offset: 11, max_chars: 5 }, { id: "zip-read" }),
            fauxToolCall("read_private_attachment", { index: 5, archive_entry: archive.entries.length + 1 }, { id: "zip-missing" }),
            fauxToolCall("read_private_attachment", { index: 1, archive_entry: 1 }, { id: "zip-image" }),
            fauxToolCall("read_private_attachment", { index: 5, archive_entry: archive.entries[2]!.index, page: 2 }, { id: "zip-pdf" }),
            fauxToolCall("read_private_attachment", { index: 5, archive_entry: archive.entries[3]!.index, section: 2 }, { id: "zip-docx" }),
            fauxToolCall("read_private_attachment", { index: 5, archive_entry: archive.entries[4]!.index, section: 2 }, { id: "zip-xlsx" }),
            fauxToolCall("attach_private_input", { index: 5, kind: "file", archive_entry: archive.entries[2]!.index }, { id: "attach-zip-pdf" }),
            fauxToolCall("attach_private_input", { index: 2, kind: "file", archive_entry: 1 }, { id: "attach-non-zip" }),
          ], { stopReason: "toolUse" });
        },
        (context) => {
          const results = context.messages.filter((entry) => entry.role === "toolResult");
          expect(results.find((entry) => entry.toolCallId === "zip-read")).toMatchObject({
            isError: false, content: [{ type: "text", text: expect.stringContaining('"content":"alpha","truncated":true,"next_offset":16') }],
          });
          expect(results.find((entry) => entry.toolCallId === "zip-missing")?.isError).toBe(true);
          expect(results.find((entry) => entry.toolCallId === "attach-non-zip")?.isError).toBe(true);
          expect(results.find((entry) => entry.toolCallId === "attach-zip-pdf")).toMatchObject({
            isError: false, content: [{ type: "text", text: expect.stringContaining('"name":"summary.pdf"') }],
          });
          expect(results.find((entry) => entry.toolCallId === "zip-image")).toMatchObject({
            isError: false, content: [expect.objectContaining({ type: "text" }),
              { type: "image", mimeType: "image/png", data: ORIGINAL_PNG }],
          });
          for (const [id, expected] of [
            ["zip-pdf", "Page two: submit Friday"],
            ["zip-docx", "DOCX-CANARY 第 21 段"],
            ["zip-xlsx", "XLSX-CANARY 总计"],
          ] as const) {
            expect(results.find((entry) => entry.toolCallId === id)).toMatchObject({
              isError: false, content: [{ type: "text", text: expect.stringContaining(expected) }],
            });
          }
          return fauxAssistantMessage("已核对分块上传的附件。");
        },
      ]);
      const uploadedSubmit = await host.handle(new Request(`${ORIGIN}/mobile/agent`, { method: "POST",
        headers: { cookie, origin: ORIGIN, [MOBILE_CSRF_HEADER]: csrf, "content-type": "application/json" },
        body: JSON.stringify({ request_id: uploadRequest, input: "查看上传文件指定位置，再附上 ZIP 内的 PDF 原件。",
          files: [{ name: "合成图片.zip", mime_type: "application/zip", data: syntheticArchiveWithImage().toString("base64") }],
          upload_ids: [pdfUploadId, workbookUploadId, docxUploadId, archiveUploadId] }),
      }), PEER);
      expect(uploadedSubmit.status).toBe(200);
      const uploadedBase = `${ORIGIN}/mobile/agent/${uploadRequest}`;
      const uploadStream = await (await get(`${uploadedBase}/events`)).text();
      expect(uploadStream).toContain("已核对分块上传的附件。");
      expect(uploadStream).not.toContain(ORIGINAL_PNG);
      expect(await (await get(`${uploadedBase}/file/2/preview?page=2`)).text()).toContain("第 2 页，共 3 页");
      expect(await (await get(`${uploadedBase}/file/3/preview?section=2&row=4&column=B`)).text()).toContain("XLSX-CANARY 总计");
      const archiveBase = `${uploadedBase}/file/5/preview`;
      const pdfEntry = `${archiveBase}/archive/3`;
      const wordEntry = `${archiveBase}/archive/4`;
      const workbookEntry = `${archiveBase}/archive/5`;
      const archiveListing = await (await get(archiveBase)).text();
      expect(archiveListing).toContain("data/rows.csv");
      expect(archiveListing).toContain(`href="${new URL(pdfEntry).pathname}/preview" data-agent-navigation="open"`);
      expect(archiveListing).toContain(`href="${new URL(workbookEntry).pathname}/preview"`);
      const pdfPreview = await (await get(`${pdfEntry}/preview?page=2`)).text();
      expect(pdfPreview).toContain("第 2 页，共 3 页");
      expect(pdfPreview).toContain(`href="${new URL(archiveBase).pathname}">← 返回压缩包`);
      expect(pdfPreview).toContain(`src="${new URL(pdfEntry).pathname}/preview/image?page=2"`);
      const archivePageImage = await get(`${pdfEntry}/preview/image?page=2`);
      expect(archivePageImage.headers.get("content-type")).toBe("image/png");
      expect(Buffer.from(await archivePageImage.arrayBuffer()).subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
      expect(Buffer.from(await (await get(pdfEntry)).arrayBuffer())).toEqual(Buffer.from(syntheticPdf()));
      expect(await (await get(`${wordEntry}/preview?section=2`)).text()).toContain("DOCX-CANARY 第 21 段 &lt;草稿&gt;");
      expect(await (await get(`${workbookEntry}/preview?section=2&row=4&column=B`)).text()).toContain("XLSX-CANARY 总计");
      expect((await get(`${pdfEntry}/preview?page=1&page=2`)).status).toBe(400);
      expect((await host.handle(new Request(`${pdfEntry}/preview/image?page=2`), PEER)).status).toBe(401);
      expect(await (await get(`${uploadedBase}/output/1/preview?page=2`)).text()).toContain("第 2 页，共 3 页");
      const returned = await host.handle(new Request(`${uploadedBase}/output/1`, {
        headers: { cookie, range: "bytes=0-7" },
      }), PEER);
      expect(returned.status).toBe(206);
      expect(await returned.text()).toBe("%PDF-1.4");
      expect(await (await get(`${uploadedBase}/output/2/preview?section=2`)).text()).toContain("DOCX-CANARY 第 21 段 &lt;草稿&gt;");
      expect(Buffer.from(await (await get(`${uploadedBase}/output/3`)).arrayBuffer())).toEqual(Buffer.from(syntheticPdf()));
      expect((await get(`${uploadedBase}/output/4`)).status).toBe(409);

      local.setResponses([
        fauxAssistantMessage([
          fauxToolCall("use_previous_attachment", {
            operation: "read", turn: 1, source: "file", index: 5, archive_entry: 3, page: 2,
          }, { id: "previous-zip-pdf" }),
          fauxToolCall("use_previous_attachment", {
            operation: "attach", turn: 1, source: "file", index: 5, archive_entry: 5,
          }, { id: "previous-zip-xlsx" }),
          fauxToolCall("use_previous_attachment", {
            operation: "read", turn: 1, source: "file", index: 5, archive_entry: 2,
            table: { row: 2, column: 2, row_count: 1, column_count: 1, header: true },
          }, { id: "previous-zip-csv-window" }),
        ], { stopReason: "toolUse" }),
        (context) => {
          expect(context.messages.find((entry) => entry.role === "toolResult" && entry.toolCallId === "previous-zip-pdf"))
            .toMatchObject({ isError: false, content: [{ type: "text", text: expect.stringContaining("Page two: submit Friday") }] });
          expect(context.messages.find((entry) => entry.role === "toolResult" && entry.toolCallId === "previous-zip-xlsx"))
            .toMatchObject({ isError: false, content: [{ type: "text", text: expect.stringContaining('"name":"budget.xlsx"') }] });
          const csv = context.messages.find((entry) => entry.role === "toolResult" && entry.toolCallId === "previous-zip-csv-window");
          const content = csv?.role === "toolResult" && csv.content[0];
          if (!content || content.type !== "text") throw new Error("missing CSV tool result");
          expect(JSON.parse(content.text)).toMatchObject({
            archive: { status: "ok", mode: "table", row: 2, column: 2, header: ["value"], rows: [["1"]] },
          });
          return fauxAssistantMessage("已从原压缩包核对 PDF 第 2 页。");
        },
      ]);
      const archiveFollowUp = "request_chunked_archive_follow_up";
      const followed = await host.handle(new Request(`${ORIGIN}/mobile/agent`, { method: "POST",
        headers: { cookie, origin: ORIGIN, [MOBILE_CSRF_HEADER]: csrf, "content-type": "application/json" },
        body: JSON.stringify({ request_id: archiveFollowUp, parent_request_id: uploadRequest, input: "核对压缩包里 PDF 第 2 页和 CSV 第 2 行第 2 列，再附上 Excel 原件。" }),
      }), PEER);
      expect(followed.status).toBe(200);
      expect(await (await get(`${ORIGIN}/mobile/agent/${archiveFollowUp}/events`)).text()).toContain("已从原压缩包核对 PDF 第 2 页。");
      expect(Buffer.from(await (await get(`${ORIGIN}/mobile/agent/${archiveFollowUp}/output/1`)).arrayBuffer())).toEqual(syntheticXlsx());
      expect(cloud.state.callCount).toBe(0);
    } finally {
      await host.close();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 20_000);
