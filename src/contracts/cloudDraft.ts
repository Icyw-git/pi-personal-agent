/**
 * LATER-05 切片 4：云草稿（远端草稿）的离线契约。
 *
 * 设计约束（R7 §1 非目标、§6 未覆盖；路线图 LATER-05）：
 * - 云草稿 create/update/delete 与远端草稿删除此前明确未实现；
 * - 远端草稿是外部副作用：创建、修改、删除都会在用户账户里留下痕迹；
 * - 不得把本地草稿自动同步到远端，也不得因本地丢弃而删除远端草稿。
 *
 * 本切片只登记“宿主声明的云草稿映射”：不调用任何远端 API、不创建或删除
 * 远端草稿、不读取正文、不接触凭据。真实接入须点名账户与对象后另批进行。
 */

import { z } from "zod";
import {
  resourceDigestSchema,
  resourceIdentifierSchema,
} from "./resources.js";

/** 云草稿操作种类；每种都是独立的远端副作用，必须单独授权。 */
export const CLOUD_DRAFT_OPERATIONS = [
  "create",
  "update",
  "delete",
] as const;
export type CloudDraftOperation = (typeof CLOUD_DRAFT_OPERATIONS)[number];

/** 远端状态：只登记宿主报告的结果，不在本切片重试或补建。 */
export const CLOUD_DRAFT_STATES = [
  "declared",
  "unknown",
  "confirmed",
] as const;
export type CloudDraftState = (typeof CLOUD_DRAFT_STATES)[number];

/**
 * 本地草稿与远端草稿的映射声明。
 *
 * `remote_ref_digest` 只保存远端标识摘要，不保存真实远端 id；本地与远端
 * 内容摘要分开保存，便于识别“远端已被其他客户端修改”。
 */
export const cloudDraftSchema = z.strictObject({
  cloud_draft_id: z
    .string()
    .regex(/^[a-z0-9][a-z0-9._-]{0,63}$/u, "invalid_cloud_draft_id"),
  local_draft_id: resourceIdentifierSchema,
  account_ref: resourceIdentifierSchema,
  remote_ref_digest: resourceDigestSchema,
  local_revision: z.number().int().min(1).max(1_000_000),
  local_content_digest: resourceDigestSchema,
  remote_content_digest: resourceDigestSchema.optional(),
  state: z.enum(CLOUD_DRAFT_STATES),
  /** 已执行过的远端操作；只记录声明，不触发调用。 */
  operations: z
    .array(z.enum(CLOUD_DRAFT_OPERATIONS))
    .max(CLOUD_DRAFT_OPERATIONS.length),
  synthetic: z.literal(true),
});
export type CloudDraft = z.infer<typeof cloudDraftSchema>;

export const CLOUD_DRAFT_REJECTION_REASONS = [
  "local_draft_missing",
  "account_mismatch",
  "local_revision_stale",
  "local_content_mismatch",
  "remote_ref_reused",
  "operation_not_allowed",
  "remote_drift",
  "delete_requires_confirmation",
  "update_requires_confirmation",
] as const;
export type CloudDraftRejectionReason =
  (typeof CLOUD_DRAFT_REJECTION_REASONS)[number];

/**
 * 登记结果只表示“映射声明自洽且被允许记录”：
 * 不创建远端草稿、不更新、不删除，也不代表远端已确认。
 */
export type CloudDraftRegistration =
  | {
      readonly outcome: "accepted";
      readonly cloud_draft_id: string;
      readonly local_draft_id: string;
      readonly operations: readonly CloudDraftOperation[];
      /** 只允许登记；远端写始终需要单独点名授权。 */
      readonly remote_writes: "not_permitted";
      readonly grants: "none";
      readonly execution: "not_run";
      readonly synthetic: true;
    }
  | {
      readonly outcome: "rejected";
      readonly cloud_draft_id: string;
      readonly reason: CloudDraftRejectionReason;
    };

/** 能力门：宿主显式开放哪些云草稿操作；缺省全部关闭。 */
export const cloudDraftCapabilitiesSchema = z
  .strictObject({
    create: z.boolean(),
    update: z.boolean(),
    delete: z.boolean(),
  })
  .optional();
export type CloudDraftCapabilities = NonNullable<
  z.infer<typeof cloudDraftCapabilitiesSchema>
>;

export const cloudDraftRefSchema = z.strictObject({
  cloud_draft_id: z
    .string()
    .regex(/^[a-z0-9][a-z0-9._-]{0,63}$/u, "invalid_cloud_draft_id"),
});
export type CloudDraftRef = z.infer<typeof cloudDraftRefSchema>;

/** 只读摘要：不含正文、真实远端 id 或地址。 */
export interface CloudDraftSummary {
  readonly cloud_draft_id: string;
  readonly local_draft_id: string;
  readonly state: CloudDraftState;
  readonly local_revision: number;
  readonly operations: readonly CloudDraftOperation[];
  /** 本地与远端内容摘要是否一致；远端未知时为 `unknown`。 */
  readonly content_match: "match" | "drift" | "unknown";
  readonly remote_writes: "not_permitted";
  readonly grants: "none";
}

export interface CloudDraftListView {
  readonly drafts: readonly CloudDraftSummary[];
  readonly total: number;
  readonly confirmed: number;
  readonly unknown: number;
  readonly drifted: number;
  readonly capabilities: {
    readonly create: boolean;
    readonly update: boolean;
    readonly delete: boolean;
  };
  readonly remote_write_supported: false;
  readonly real_execution: "not_run";
  readonly synthetic: true;
}
