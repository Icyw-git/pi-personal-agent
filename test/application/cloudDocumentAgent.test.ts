import { afterEach, describe, expect, it } from "vitest";
import {
  FakeCloudDocumentReader,
} from "../../src/adapters/fake/fakeCloudDocumentReader.js";
import {
  CLOUD_DOCUMENT_AGENT_TOOL_NAME,
  CLOUD_DOCUMENT_SEARCH_AGENT_TOOL_NAME,
  CloudDocumentAgentService,
} from "../../src/application/cloudDocumentAgentService.js";
import { CloudDocumentService } from "../../src/application/cloudDocumentService.js";
import { pairedDeviceActor } from "../../src/application/support.js";
import { makeDeviceId } from "../../src/contracts/ids.js";
import { createHarness, type Harness } from "../support/harness.js";

const ACTOR = pairedDeviceActor(makeDeviceId("device_cloud_document_agent"));
const DOCUMENT_ORIGIN = "https://docs.example.test";
const DOCUMENT_URL = `${DOCUMENT_ORIGIN}/docx/doc_agent_plan`;
const DOCUMENT_ID = "doc_agent_plan";
const CONTENT = "GATE-04 合成文档正文：周五前确认提交范围。";

describe("private cloud document tool", () => {
  let harness: Harness | undefined;

  afterEach(() => {
    harness?.cleanup();
    harness = undefined;
  });

  function setup(): {
    readonly reader: FakeCloudDocumentReader;
    readonly service: CloudDocumentAgentService;
  } {
    harness = createHarness({ start: "2026-11-21T00:00:00.000Z" });
    const reader = new FakeCloudDocumentReader({
      origin: DOCUMENT_ORIGIN,
      account_label: "合成飞书账户",
      documents: [{
        document_id: DOCUMENT_ID,
        url: DOCUMENT_URL,
        title: "GATE-04 合成项目资料",
        content: CONTENT,
        revision: 3,
        observed_at: "2026-11-20T10:00:00.000Z",
      }],
    });
    const documents = new CloudDocumentService(
      harness.deps,
      reader,
      harness.services.inbox,
    );
    return {
      reader,
      service: new CloudDocumentAgentService(documents),
    };
  }

  it("lets private Pi read one linked document without writing an Inbox item", async () => {
    const fixture = setup();
    const tool = fixture.service.toolsFor(ACTOR).find(
      (candidate) => candidate.name === CLOUD_DOCUMENT_AGENT_TOOL_NAME,
    )!;
    expect(tool.name).toBe(CLOUD_DOCUMENT_AGENT_TOOL_NAME);

    const result = JSON.parse(
      await tool.execute("doc", { url: `${DOCUMENT_URL}?from=chat#section` }),
    ) as {
      readonly title: string;
      readonly content: string;
      readonly revision: number;
      readonly source_url: string;
    };
    expect(result).toEqual({
      provider: "合成云文档",
      account: "合成飞书账户",
      document_id: DOCUMENT_ID,
      title: "GATE-04 合成项目资料",
      revision: 3,
      observed_at: "2026-11-20T10:00:00.000Z",
      source_url: DOCUMENT_URL,
      content: CONTENT,
      truncated: false,
      limits: { content_bytes: 96 * 1_024 },
    });
    expect(fixture.reader.requests).toEqual([{ url: DOCUMENT_URL }]);
    expect(
      harness!.store.read((tx) => tx.countInboxItems()),
    ).toBe(0);
  });

  it("searches visible documents and reads a hit by its returned identifier", async () => {
    const fixture = setup();
    const tools = fixture.service.toolsFor(ACTOR);
    const searchTool = tools.find(
      (candidate) =>
        candidate.name === CLOUD_DOCUMENT_SEARCH_AGENT_TOOL_NAME,
    )!;
    const readTool = tools.find(
      (candidate) => candidate.name === CLOUD_DOCUMENT_AGENT_TOOL_NAME,
    )!;

    const search = JSON.parse(
      await searchTool.execute("search", {
        query: "GATE-04",
        limit: 5,
      }),
    ) as {
      readonly results: readonly {
        readonly document_id: string;
        readonly document_type: string;
        readonly title: string;
      }[];
      readonly truncated: boolean;
    };
    expect(search).toEqual({
      provider: "合成云文档",
      account_label: "合成飞书账户",
      query: "GATE-04",
      results: [{
        document_id: DOCUMENT_ID,
        document_type: "doc",
        title: "GATE-04 合成项目资料",
      }],
      truncated: false,
      limits: { results: 5 },
    });

    const read = JSON.parse(
      await readTool.execute("read", { document_id: DOCUMENT_ID }),
    ) as { readonly content: string; readonly title: string };
    expect(read).toMatchObject({
      title: "GATE-04 合成项目资料",
      content: CONTENT,
    });
    expect(fixture.reader.searchRequests).toEqual([{
      query: "GATE-04",
      limit: 5,
    }]);
    expect(fixture.reader.requests).toEqual([{
      document_id: DOCUMENT_ID,
    }]);
    expect(
      harness!.store.read((tx) => tx.countInboxItems()),
    ).toBe(0);
  });

  it("lets Pi request a broader document search across bounded result pages", async () => {
    const fixture = setup();
    for (let index = 0; index < 25; index += 1) {
      const id = `doc_agent_page_${String(index).padStart(2, "0")}`;
      fixture.reader.add({
        document_id: id,
        url: `${DOCUMENT_ORIGIN}/docx/${id}`,
        title: `GATE-04 合成批量资料 ${index}`,
        content: `合成正文 ${index}`,
        revision: 1,
        observed_at: "2026-11-20T10:00:00.000Z",
      });
    }
    const tool = fixture.service.toolsFor(ACTOR).find(
      (candidate) =>
        candidate.name === CLOUD_DOCUMENT_SEARCH_AGENT_TOOL_NAME,
    )!;

    const search = JSON.parse(
      await tool.execute("search", {
        query: "合成批量资料",
        limit: 25,
      }),
    ) as {
      readonly results: readonly unknown[];
      readonly truncated: boolean;
      readonly limits: { readonly results: number };
    };
    expect(search.results).toHaveLength(25);
    expect(search.truncated).toBe(false);
    expect(search.limits.results).toBe(25);
    expect(fixture.reader.searchRequests).toEqual([{
      query: "合成批量资料",
      limit: 25,
    }]);
  });

  it("honors a lower model-selected document content budget", async () => {
    const fixture = setup();
    const documentId = "doc_agent_large";
    const url = `${DOCUMENT_ORIGIN}/docx/${documentId}`;
    fixture.reader.add({
      document_id: documentId,
      url,
      title: "GATE-04 长文合成资料",
      content: "正文".repeat(8_000),
      revision: 1,
      observed_at: "2026-11-21T00:00:00.000Z",
    });
    const tool = fixture.service.toolsFor(ACTOR).find(
      (candidate) => candidate.name === CLOUD_DOCUMENT_AGENT_TOOL_NAME,
    )!;

    const raw = await tool.execute("doc", {
      document_id: documentId,
      max_content_bytes: 8 * 1_024,
    });
    const result = JSON.parse(raw) as {
      readonly content: string;
      readonly truncated: boolean;
      readonly limits: { readonly content_bytes: number };
    };
    expect(Buffer.byteLength(result.content, "utf8")).toBeLessThanOrEqual(
      8 * 1_024,
    );
    expect(result.truncated).toBe(true);
    expect(result.limits.content_bytes).toBe(8 * 1_024);
  });

  it("stops returning document content after account revocation", async () => {
    const fixture = setup();
    const tool = fixture.service.toolsFor(ACTOR).find(
      (candidate) => candidate.name === CLOUD_DOCUMENT_AGENT_TOOL_NAME,
    )!;
    fixture.reader.setAccess(DOCUMENT_ID, "revoked");

    await expect(
      tool.execute("doc", { url: DOCUMENT_URL }),
    ).rejects.toMatchObject({ code: "account_revoked" });
  });
});
