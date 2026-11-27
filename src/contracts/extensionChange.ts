/**
 * LATER-04 / S1-c 后续：C 级人工变更审查契约。
 *
 * 设计约束（§8 等级表、§10、§11）：
 * - C 级是宿主/权限变更（Connector Pack、新认证/秘密处理、MCP 可执行文件、
 *   新依赖/主机/能力、数据库或安全内核变动），属于宿主代码变更；
 * - 必须重新审查、构建、验证和部署，不是普通插件热启用；
 * - 手机只能预览完整差异和意见，实际启用转本机单独处理，手机不能自授扩权。
 *
 * 本切片只登记变更声明与本机审查意见：不构建、不部署、不启用、不改权限、
 * 不接触真实账户或凭据。
 */

import { z } from "zod";
import {
  resourceDigestSchema,
  resourceIdentifierSchema,
} from "./resources.js";

const CONTROL_CHARACTER_PATTERN = /[\u0000-\u001f\u007f]/u;
const ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/u;

function safeText(max: number): z.ZodString {
  return z
    .string()
    .min(1)
    .max(max)
    .refine(
      (value) => !CONTROL_CHARACTER_PATTERN.test(value),
      "invalid_text",
    );
}

/** C 级变更类别；每一类都需要宿主重新审查与人工部署。 */
export const EXTENSION_CHANGE_KINDS = [
  "host_code",
  "dependency",
  "host_or_kernel",
  "security_kernel",
  "database_schema",
] as const;
export type ExtensionChangeKind = (typeof EXTENSION_CHANGE_KINDS)[number];

/** 审查意见；`approve_for_manual_deploy` 只表示“转人工部署”，不部署。 */
export const EXTENSION_CHANGE_DECISIONS = [
  "approve_for_manual_deploy",
  "reject",
  "needs_more_info",
] as const;
export type ExtensionChangeDecision =
  (typeof EXTENSION_CHANGE_DECISIONS)[number];

export const EXTENSION_CHANGE_REJECTION_REASONS = [
  "manual_reject",
  "insufficient_evidence",
  "scope_not_allowed",
] as const;
export type ExtensionChangeRejectionReason =
  (typeof EXTENSION_CHANGE_REJECTION_REASONS)[number];

export const EXTENSION_MAX_CHANGES = 64;
export const EXTENSION_MAX_CHANGE_ITEMS = 64;

/** 变更条目：只存路径/标识与摘要，不存正文。 */
const changeItemSchema = z.strictObject({
  path: resourceIdentifierSchema,
  /** 变更类型只作分类，不据此推断安全性。 */
  operation: z.enum(["added", "modified", "removed"]),
  before_digest: resourceDigestSchema.optional(),
  after_digest: resourceDigestSchema.optional(),
});

export const extensionChangeSchema = z
  .strictObject({
    change_id: z.string().regex(ID_PATTERN, "invalid_change_id"),
    kind: z.enum(EXTENSION_CHANGE_KINDS),
    title: safeText(200),
    /** 完整差异摘要；差异正文留在宿主审查环境，不进入本台账。 */
    diff_digest: resourceDigestSchema,
    /** 构建输入摘要；空值表示无法确认构建可复现。 */
    build_input_digest: resourceDigestSchema,
    /** 回退说明摘要；必须显式给出，缺失即不能批准。 */
    rollback_digest: resourceDigestSchema,
    items: z.array(changeItemSchema).min(1).max(EXTENSION_MAX_CHANGE_ITEMS),
    /** 权限/能力影响声明；只用于审查，不自动授予。 */
    capabilities: z.array(resourceIdentifierSchema).max(16),
    requires_host_restart: z.boolean(),
    requires_migration: z.boolean(),
    requested_at: safeText(64),
    synthetic: z.literal(true),
  })
  .refine(
    (change) =>
      change.items.every(
        (item) =>
          (item.operation === "added" ? item.before_digest === undefined : true) &&
          (item.operation === "removed" ? item.after_digest === undefined : true) &&
          (item.operation === "modified"
            ? item.before_digest !== undefined && item.after_digest !== undefined
            : true),
      ),
    "invalid_change_item",
  );
export type ExtensionChange = z.infer<typeof extensionChangeSchema>;

/** 审查决定：绑定变更摘要，必须本机 actor 记录。 */
export const extensionChangeDecisionInputSchema = z.strictObject({
  change_id: z.string().regex(ID_PATTERN, "invalid_change_id"),
  expected_change_digest: resourceDigestSchema,
  decision: z.enum(EXTENSION_CHANGE_DECISIONS),
  /** 拒绝或需补充时必须给固定原因；批准时缺省。 */
  reason: z.enum(EXTENSION_CHANGE_REJECTION_REASONS).optional(),
});
export type ExtensionChangeDecisionInput = z.infer<
  typeof extensionChangeDecisionInputSchema
>;

export interface ExtensionChangeReview {
  readonly change_id: string;
  readonly change_digest: string;
  readonly decision: ExtensionChangeDecision;
  readonly reason?: ExtensionChangeRejectionReason | undefined;
  readonly decided_by: string;
  readonly decided_at: string;
  /** 只表示转人工部署，不部署、不启用、不改权限。 */
  readonly deploy: "manual_required";
  readonly grants: "none";
  readonly synthetic: true;
}

export type ExtensionChangeDecisionStatus =
  | "none"
  | ExtensionChangeDecision;

export type ExtensionChangeDecisionResult =
  | {
      readonly outcome: "recorded";
      readonly change_id: string;
      readonly change_digest: string;
      readonly decision: ExtensionChangeDecision;
      readonly reason?: ExtensionChangeRejectionReason | undefined;
      readonly decided_by: string;
      readonly decided_at: string;
      readonly deploy: "manual_required";
      readonly grants: "none";
      readonly execution: "not_run";
      readonly synthetic: true;
    }
  | {
      readonly outcome: "rejected";
      readonly change_id: string;
      readonly reason: "change_not_found" | "change_digest_mismatch" | "already_decided";
    };

/** 只读摘要：不含差异正文、路径清单或能力正文以外的细节。 */
export interface ExtensionChangeSummary {
  readonly change_id: string;
  readonly change_digest: string;
  readonly kind: ExtensionChangeKind;
  readonly title: string;
  readonly item_count: number;
  readonly capabilities: readonly string[];
  readonly requires_host_restart: boolean;
  readonly requires_migration: boolean;
  readonly requested_at: string;
  readonly decision_status: ExtensionChangeDecisionStatus;
  readonly decided_at?: string | undefined;
  /** 预览只给本机或已配对手机；实际启用转本机。 */
  readonly deploy: "manual_required";
  readonly grants: "none";
}

/** 本机审查包：完整差异摘要绑定与逐条变更，不含差异正文。 */
export interface ExtensionChangeDetail {
  readonly change_id: string;
  readonly change_digest: string;
  readonly kind: ExtensionChangeKind;
  readonly title: string;
  readonly diff_digest: string;
  readonly build_input_digest: string;
  readonly rollback_digest: string;
  readonly items: readonly {
    readonly path: string;
    readonly operation: "added" | "modified" | "removed";
  }[];
  readonly capabilities: readonly string[];
  readonly requires_host_restart: boolean;
  readonly requires_migration: boolean;
  readonly requested_at: string;
  readonly review: ExtensionChangeReviewView;
  readonly deploy: "manual_required";
  readonly grants: "none";
  readonly real_execution: "not_run";
  readonly synthetic: true;
}

export interface ExtensionChangeReviewView {
  readonly status: ExtensionChangeDecisionStatus;
  readonly reason?: ExtensionChangeRejectionReason | undefined;
  readonly decided_by?: string | undefined;
  readonly decided_at?: string | undefined;
  readonly deploy: "manual_required";
  readonly grants: "none";
}

export interface ExtensionChangeListView {
  readonly changes: readonly ExtensionChangeSummary[];
  readonly total: number;
  readonly approved_for_manual_deploy: number;
  readonly rejected: number;
  readonly needs_more_info: number;
  readonly pending: number;
  /** 手机只能预览，不能批准或部署。 */
  readonly approval_surface: "local_only";
  readonly real_execution: "not_run";
  readonly synthetic: true;
}

export const extensionChangeRefSchema = z.strictObject({
  change_id: z.string().regex(ID_PATTERN, "invalid_change_id"),
});
export type ExtensionChangeRef = z.infer<typeof extensionChangeRefSchema>;

/** 持久化：每个变更一条记录，含审查决定。 */
export const extensionChangeStateSchema = z.strictObject({
  change: extensionChangeSchema,
  review: z
    .strictObject({
      change_digest: resourceDigestSchema,
      decision: z.enum(EXTENSION_CHANGE_DECISIONS),
      reason: z.enum(EXTENSION_CHANGE_REJECTION_REASONS).optional(),
      decided_by: safeText(200),
      decided_at: safeText(64),
    })
    .optional(),
});
export type ExtensionChangeState = z.infer<
  typeof extensionChangeStateSchema
>;
