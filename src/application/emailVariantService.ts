/**
 * LATER-05：邮件变体载荷的离线登记台账。
 *
 * 只登记载荷声明与来源绑定：不读取正文、不查询联系人、不连接账户、
 * 不创建计划、不批准、不派发、不发送。能力由宿主显式开放，缺省全部关闭。
 */

import { AppError } from "../contracts/errors.js";
import {
  emailVariantCapabilitiesSchema,
  emailVariantRefSchema,
  emailVariantSchema,
  type EmailVariant,
  type EmailVariantCapabilities,
  type EmailVariantListView,
  type EmailVariantRegistration,
  type EmailVariantSource,
  type EmailVariantSummary,
} from "../contracts/emailVariant.js";
import { parseInput } from "../contracts/schemas.js";
import { registerEmailVariant } from "../domain/emailVariant.js";
import {
  requireActor,
  requirePairedDeviceActor,
  runCommand,
  type ApplicationDeps,
} from "./support.js";

const MAX_VARIANTS = 64;

export class EmailVariantService {
  private readonly capabilities: EmailVariantCapabilities;
  private readonly sources = new Map<string, EmailVariantSource>();
  private readonly variants = new Map<string, EmailVariant>();

  constructor(
    private readonly deps: ApplicationDeps,
    sources: readonly EmailVariantSource[],
    capabilities?: unknown,
  ) {
    for (const source of sources) {
      if (this.sources.has(source.source_message_id)) {
        throw new AppError("invalid_request", "来源消息重复登记");
      }
      this.sources.set(
        source.source_message_id,
        Object.freeze({ ...source }),
      );
    }
    this.capabilities = parseInput(
      emailVariantCapabilitiesSchema,
      capabilities,
    ) ?? { reply: false, reply_all: false, forward: false };
  }

  /** 登记一个变体声明；只校验自洽，不创建计划或派发。 */
  register(actor: unknown, input: unknown): EmailVariantRegistration {
    requireActor(actor);
    const variant = parseInput(emailVariantSchema, input);
    return runCommand(this.deps, "registerEmailVariant", () => {
      // 来源缺失也交给规则层判定：能力门必须先于来源检查，避免通过
      // “来源未登记”与“来源不符”的差异探测哪些来源存在。
      const result = registerEmailVariant(
        this.sources.get(variant.source_message_id),
        variant,
        this.capabilities,
      );
      if (result.outcome === "rejected") {
        return result;
      }
      if (this.variants.has(variant.variant_id)) {
        throw new AppError("precondition_failed", "变体标识重复");
      }
      if (this.variants.size >= MAX_VARIANTS) {
        throw new AppError("capacity_exceeded", "变体登记已满");
      }
      this.variants.set(variant.variant_id, Object.freeze({ ...variant }));
      return result;
    });
  }

  /** 只读列表：不含正文、地址或附件名。 */
  list(actor: unknown): EmailVariantListView {
    requireActor(actor);
    return this.listView();
  }

  private listView(): EmailVariantListView {
    return runCommand(this.deps, "listEmailVariants", () => {
      const variants: EmailVariantSummary[] = [...this.variants.values()]
        .sort((left, right) => left.variant_id.localeCompare(right.variant_id))
        .map((variant) => this.summary(variant));
      return Object.freeze({
        variants: Object.freeze(variants),
        total: variants.length,
        capabilities: Object.freeze({ ...this.capabilities }),
        dispatch_supported: false as const,
        real_execution: "not_run" as const,
        synthetic: true as const,
      });
    });
  }

  /** 已配对手机只读列表；手机不能创建、批准或派发。 */
  listForDevice(actor: unknown): EmailVariantListView {
    requirePairedDeviceActor(actor);
    return this.listView();
  }

  /** 已配对手机只读单条摘要；不授予创建或派发。 */
  getForDevice(actor: unknown, input: unknown): EmailVariantSummary {
    requirePairedDeviceActor(actor);
    return this.getParsed(input);
  }

  /** 单条只读摘要；未登记 `precondition_failed`。 */
  get(actor: unknown, input: unknown): EmailVariantSummary {
    requireActor(actor);
    return this.getParsed(input);
  }

  private getParsed(input: unknown): EmailVariantSummary {
    const parsed = parseInput(emailVariantRefSchema, input);
    return runCommand(this.deps, "listEmailVariants", () => {
      const variant = this.variants.get(parsed.variant_id);
      if (variant === undefined) {
        throw new AppError("precondition_failed", "变体未登记");
      }
      return this.summary(variant);
    });
  }

  private summary(variant: EmailVariant): EmailVariantSummary {
    return Object.freeze({
      variant_id: variant.variant_id,
      kind: variant.kind,
      source_message_id: variant.source_message_id,
      recipient_count: variant.recipients.length,
      attachment_count: variant.attachment_digests.length,
      visibility: variant.visibility,
      body_source: variant.body_source,
      enabled: this.capabilities[variant.kind] === true,
      grants: "none" as const,
      execution: "not_run" as const,
    });
  }
}
