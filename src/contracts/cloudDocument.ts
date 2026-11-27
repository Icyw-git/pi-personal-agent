import { z } from "zod";
import type { InboxItemId } from "./ids.js";

export const CLOUD_DOCUMENT_SEARCH_TYPES = [
  "doc",
  "sheet",
  "slides",
  "bitable",
  "mindnote",
  "file",
] as const;

export type CloudDocumentSearchType =
  (typeof CLOUD_DOCUMENT_SEARCH_TYPES)[number];

/**
 * 云文档读取只接受可直接打开的单篇 HTTPS 文档链接。
 * Query 与 fragment 会让同一文档出现多个去重键，因此在入口统一去掉。
 */
export const cloudDocumentUrlSchema = z
  .string()
  .min(1)
  .max(2048)
  .url()
  .refine((value) => {
    try {
      const url = new URL(value);
      return (
        url.protocol === "https:" &&
        url.username === "" &&
        url.password === ""
      );
    } catch {
      return false;
    }
  }, "cloud_document_url_invalid");

export function normalizeCloudDocumentUrl(value: string): string {
  const parsed = cloudDocumentUrlSchema.parse(value);
  const url = new URL(parsed);
  url.search = "";
  url.hash = "";
  return url.toString();
}

export const MOBILE_AGENT_MAX_DOCUMENT_SOURCES = 8;
export const mobileAgentDocumentSourcesSchema = z.array(z.strictObject({
  title: z.string().min(1).max(256),
  source_url: cloudDocumentUrlSchema,
})).max(MOBILE_AGENT_MAX_DOCUMENT_SOURCES);
export type MobileAgentDocumentSource = z.infer<typeof mobileAgentDocumentSourcesSchema>[number];

export const cloudDocumentReadInputSchema = z.strictObject({
  url: cloudDocumentUrlSchema,
});

export const cloudDocumentIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9_-]+$/u);

export const CLOUD_DOCUMENT_SEARCH_DEFAULT_LIMIT = 10;
export const CLOUD_DOCUMENT_SEARCH_PAGE_SIZE = 20;
export const CLOUD_DOCUMENT_SEARCH_MAX_RESULTS = 80;

export const cloudDocumentSearchInputSchema = z.strictObject({
  query: z.string().trim().min(1).max(200),
  limit: z
    .number()
    .int()
    .min(1)
    .max(CLOUD_DOCUMENT_SEARCH_MAX_RESULTS)
    .default(CLOUD_DOCUMENT_SEARCH_DEFAULT_LIMIT),
});

export const CLOUD_DOCUMENT_AGENT_DEFAULT_CONTENT_BYTES = 96 * 1_024;
export const CLOUD_DOCUMENT_AGENT_MIN_CONTENT_BYTES = 8 * 1_024;
const cloudDocumentAgentContentBytesSchema = z
  .number()
  .int()
  .min(CLOUD_DOCUMENT_AGENT_MIN_CONTENT_BYTES)
  .max(CLOUD_DOCUMENT_AGENT_DEFAULT_CONTENT_BYTES)
  .optional();

export const cloudDocumentAgentReadInputSchema = z.union([
  z.strictObject({
    url: cloudDocumentUrlSchema,
    max_content_bytes: cloudDocumentAgentContentBytesSchema,
  }),
  z.strictObject({
    document_id: cloudDocumentIdSchema,
    max_content_bytes: cloudDocumentAgentContentBytesSchema,
  }),
]);

const contentDigestSchema = z.string().regex(/^[a-f0-9]{64}$/u);

export const cloudDocumentAddInputSchema = z.strictObject({
  url: cloudDocumentUrlSchema,
  expected_document_id: z.string().min(1).max(256),
  expected_revision: z.number().int().min(1),
  expected_content_digest: contentDigestSchema,
});

export type CloudDocumentReadInput = z.infer<typeof cloudDocumentReadInputSchema>;
export type CloudDocumentSearchInput =
  z.infer<typeof cloudDocumentSearchInputSchema>;
export type CloudDocumentAgentReadInput =
  z.infer<typeof cloudDocumentAgentReadInputSchema>;
export type CloudDocumentAddInput = z.infer<typeof cloudDocumentAddInputSchema>;

/** 手机端可见的预览；只由当前已配对设备会话返回。 */
export interface CloudDocumentPreview {
  readonly provider: string;
  readonly account_label: string;
  readonly document_id: string;
  readonly title: string;
  readonly content: string;
  readonly source_url: string;
  readonly revision: number;
  readonly content_digest: string;
  readonly observed_at: string;
}

export interface CloudDocumentSearchPreview {
  readonly provider: string;
  readonly account_label: string;
  readonly query: string;
  readonly results: readonly {
    readonly document_id: string;
    readonly document_type: CloudDocumentSearchType;
    readonly title: string;
  }[];
  readonly truncated: boolean;
  readonly limits: {
    readonly results: number;
  };
}

export interface CloudDocumentAddResult {
  readonly inbox_item_id: InboxItemId;
  readonly revision: number;
}
