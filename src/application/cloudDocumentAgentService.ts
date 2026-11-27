/**
 * private Pi 的飞书云文档只读工具。
 *
 * Pi 可先按用户意图搜索可见文档，再读取命中或用户直接给出的 Docx。
 * 正文只进入当前 private run，宿主可登记成功查阅的文档链接。
 */

import { z } from "zod";
import {
  CLOUD_DOCUMENT_AGENT_DEFAULT_CONTENT_BYTES,
  cloudDocumentAgentReadInputSchema,
  cloudDocumentSearchInputSchema,
} from "../contracts/cloudDocument.js";
import { parseInput } from "../contracts/schemas.js";
import type { LaneToolDefinition, PrivateLaneToolContext } from "../ports/laneRunner.js";
import type { CloudDocumentService } from "./cloudDocumentService.js";

export const CLOUD_DOCUMENT_AGENT_TOOL_NAME = "read_feishu_document";
export const CLOUD_DOCUMENT_SEARCH_AGENT_TOOL_NAME =
  "search_feishu_documents";

function truncateUtf8(value: string, maxBytes: number): {
  readonly text: string;
  readonly truncated: boolean;
} {
  if (Buffer.byteLength(value, "utf8") <= maxBytes) {
    return { text: value, truncated: false };
  }
  let bytes = 0;
  let end = 0;
  for (const character of value) {
    const characterBytes = Buffer.byteLength(character, "utf8");
    if (bytes + characterBytes > maxBytes - 3) break;
    bytes += characterBytes;
    end += character.length;
  }
  return { text: `${value.slice(0, end)}…`, truncated: true };
}

export class CloudDocumentAgentService {
  constructor(
    private readonly documents: Pick<
      CloudDocumentService,
      "read" | "readByDocumentId" | "search"
    >,
    private readonly searchEnabled = true,
  ) {}

  toolsFor(actor: unknown, context?: PrivateLaneToolContext): readonly LaneToolDefinition[] {
    const tools: LaneToolDefinition[] = [
      {
        name: CLOUD_DOCUMENT_SEARCH_AGENT_TOOL_NAME,
        label: "Search Feishu documents",
        description:
          "Search documents the user is authorized to access. Use a short semantic query from the user's request. Returns at most 10 results by default and can read up to 80 across bounded result pages when the user needs a broader search. Then read a Docx result with read_feishu_document.",
        parameters: z.toJSONSchema(cloudDocumentSearchInputSchema),
        execute: async (_id, args, signal) => {
          signal?.throwIfAborted();
          const input = parseInput(cloudDocumentSearchInputSchema, args);
          const search = await this.documents.search(actor, input);
          signal?.throwIfAborted();
          return JSON.stringify(search);
        },
      },
      {
        name: CLOUD_DOCUMENT_AGENT_TOOL_NAME,
        label: "Read Feishu document",
        description:
          "Read one Feishu Docx by an HTTPS /docx/ URL supplied by the user or listed in a group message's document_urls, or by a known document_id. The default content budget is 96 KiB; lower max_content_bytes when only a specific part is needed.",
        parameters: z.toJSONSchema(cloudDocumentAgentReadInputSchema),
        execute: async (_id, args, signal) => {
          signal?.throwIfAborted();
          const input = parseInput(cloudDocumentAgentReadInputSchema, args);
          const contentBytes =
            input.max_content_bytes ??
            CLOUD_DOCUMENT_AGENT_DEFAULT_CONTENT_BYTES;
          const preview = "url" in input
            ? await this.documents.read(actor, { url: input.url })
            : await this.documents.readByDocumentId(actor, {
                document_id: input.document_id,
              });
          signal?.throwIfAborted();
          const content = truncateUtf8(preview.content, contentBytes);
          context?.record_document_source?.({
            title: preview.title.slice(0, 256),
            source_url: preview.source_url,
          });
          return JSON.stringify({
            provider: preview.provider,
            account: preview.account_label,
            document_id: preview.document_id,
            title: preview.title,
            revision: preview.revision,
            observed_at: preview.observed_at,
            source_url: preview.source_url,
            content: content.text,
            truncated: content.truncated,
            limits: { content_bytes: contentBytes },
          });
        },
      },
    ];
    return this.searchEnabled ? tools : tools.filter(({ name }) => name !== CLOUD_DOCUMENT_SEARCH_AGENT_TOOL_NAME);
  }
}
