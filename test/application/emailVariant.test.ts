/**
 * LATER-05：邮件变体登记台账。
 *
 * 只使用合成来源与声明；不读取正文、不连接账户、不创建计划、不派发。
 */

import { afterEach, describe, expect, it } from "vitest";
import { EmailVariantService } from "../../src/application/emailVariantService.js";
import { AppError } from "../../src/contracts/errors.js";
import type { EmailVariantSource } from "../../src/contracts/emailVariant.js";
import {
  createHarness,
  type Harness,
} from "../support/harness.js";

const DIGEST = "a".repeat(64);

function sources(): readonly EmailVariantSource[] {
  return [
    {
      source_message_id: "message-one",
      source_digest: DIGEST,
      thread_digest: DIGEST,
      subject_digest: DIGEST,
      visibility: "restricted",
      sender_ref: "sender",
      recipient_refs: ["other"],
    },
  ];
}

function variant(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    variant_id: "variant-one",
    kind: "reply",
    source_message_id: "message-one",
    source_digest: DIGEST,
    thread_digest: DIGEST,
    subject_digest: DIGEST,
    recipients: [{ recipient_ref: "sender", source: "source_sender" }],
    body_source: "new_only",
    body_digest: DIGEST,
    attachment_digests: [],
    visibility: "restricted",
    synthetic: true,
    ...overrides,
  };
}

function codeOf(action: () => unknown): string {
  try {
    action();
    return "unexpected_success";
  } catch (error) {
    return error instanceof AppError ? error.code : "internal_error";
  }
}

describe("邮件变体登记台账", () => {
  let harness: Harness | undefined;

  afterEach(() => {
    harness?.cleanup();
    harness = undefined;
  });

  it("默认能力全关，登记被拒且不落库", () => {
    const h = createHarness();
    harness = h;
    const service = new EmailVariantService(h.deps, sources());
    expect(service.register(h.actor, variant())).toMatchObject({
      outcome: "rejected",
      reason: "capability_not_granted",
    });
    const view = service.list(h.actor);
    expect(view.total).toBe(0);
    expect(view.capabilities).toEqual({
      reply: false,
      reply_all: false,
      forward: false,
    });
    expect(view.dispatch_supported).toBe(false);
    expect(view.real_execution).toBe("not_run");
  });

  it("仅开放 reply 时 reply_all 与 forward 仍被拒绝", () => {
    const h = createHarness();
    harness = h;
    const service = new EmailVariantService(h.deps, sources(), {
      reply: true,
      reply_all: false,
      forward: false,
    });
    expect(service.register(h.actor, variant())).toMatchObject({
      outcome: "accepted",
      kind: "reply",
      grants: "none",
      execution: "not_run",
    });
    expect(
      service.register(
        h.actor,
        variant({
          variant_id: "variant-all",
          kind: "reply_all",
          recipients: [
            { recipient_ref: "sender", source: "source_sender" },
            { recipient_ref: "other", source: "source_recipients" },
          ],
        }),
      ),
    ).toMatchObject({ outcome: "rejected", reason: "capability_not_granted" });
    expect(
      service.register(
        h.actor,
        variant({
          variant_id: "variant-fwd",
          kind: "forward",
          recipients: [{ recipient_ref: "third", source: "explicit" }],
          body_source: "quote_source",
        }),
      ),
    ).toMatchObject({ outcome: "rejected", reason: "capability_not_granted" });
    expect(service.list(h.actor).total).toBe(1);
  });

  it("未开放能力时不因来源缺失而泄露来源是否存在", () => {
    const h = createHarness();
    harness = h;
    const service = new EmailVariantService(h.deps, sources());
    // 能力未开放：无论来源是否登记，都必须先报 capability_not_granted。
    expect(
      service.register(h.actor, variant({ source_message_id: "missing" })),
    ).toMatchObject({ outcome: "rejected", reason: "capability_not_granted" });
    expect(service.register(h.actor, variant())).toMatchObject({
      outcome: "rejected",
      reason: "capability_not_granted",
    });
  });

  it("未登记来源、重复标识与列表摘要不含正文", () => {
    const h = createHarness();
    harness = h;
    const service = new EmailVariantService(h.deps, sources(), {
      reply: true,
      reply_all: true,
      forward: true,
    });
    expect(
      service.register(
        h.actor,
        variant({ source_message_id: "missing" }),
      ),
    ).toMatchObject({ outcome: "rejected", reason: "source_mismatch" });

    service.register(h.actor, variant());
    expect(codeOf(() => service.register(h.actor, variant()))).toBe(
      "precondition_failed",
    );

    const view = service.list(h.actor);
    expect(view.variants[0]).toMatchObject({
      variant_id: "variant-one",
      kind: "reply",
      recipient_count: 1,
      attachment_count: 0,
      visibility: "restricted",
      enabled: true,
      grants: "none",
    });
    expect(JSON.stringify(view)).not.toContain("@");
    expect(codeOf(() => service.get(h.actor, { variant_id: "missing" }))).toBe(
      "precondition_failed",
    );
  });
});


describe("邮件变体工作台只读页", () => {
  let harness: Harness | undefined;

  afterEach(() => {
    harness?.cleanup();
    harness = undefined;
  });

  it("未装配时返回空视图，锁定页不含变体", () => {
    const h = createHarness();
    harness = h;
    const locked = h.workbench.workbench.getEmailVariantPage(h.actor);
    expect(locked.body).not.toContain("variant-one");

    h.workbench.workbench.openSession(h.actor, {
      code: h.workbenchOptions.unlockCode,
    });
    expect(h.workbench.workbench.listEmailVariants(h.actor)).toEqual({
      variants: [],
      total: 0,
      capabilities: { reply: false, reply_all: false, forward: false },
      dispatch_supported: false,
      real_execution: "not_run",
      synthetic: true,
    });
  });

  it("展示能力开关与变体摘要，无创建/批准/派发入口", () => {
    const h = createHarness();
    harness = h;
    const service = new EmailVariantService(h.deps, sources(), {
      reply: true,
      reply_all: false,
      forward: false,
    });
    service.register(h.actor, variant());
    h.applyEmailVariants(service);
    h.workbench.workbench.openSession(h.actor, {
      code: h.workbenchOptions.unlockCode,
    });

    const page = h.workbench.workbench.getEmailVariantPage(h.actor);
    expect(page.status).toBe(200);
    expect(page.body).toContain("variant-one");
    expect(page.body).toContain("reply 开放");
    expect(page.body).toContain("forward 关闭");
    expect(page.body).toContain("派发 不支持");
    expect(page.body).toContain("授权 none");
    expect(page.body).not.toContain("<form");
    expect(page.body).not.toContain("<script");
  });
});
