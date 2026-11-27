/**
 * LATER-05：邮件变体载荷纯规则。
 *
 * 只比较声明与摘要；不读取正文、不连接账户、不创建计划、不派发。
 */

import { describe, expect, it } from "vitest";
import {
  registerEmailVariant,
  validateEmailVariant,
} from "../../src/domain/emailVariant.js";
import type {
  EmailVariant,
  EmailVariantSource,
} from "../../src/contracts/emailVariant.js";

const DIGEST = "a".repeat(64);
const NEXT = "b".repeat(64);
const ALL = { reply: true, reply_all: true, forward: true };

function source(overrides: Partial<EmailVariantSource> = {}): EmailVariantSource {
  return {
    source_message_id: "message-one",
    source_digest: DIGEST,
    thread_digest: DIGEST,
    subject_digest: DIGEST,
    visibility: "restricted",
    sender_ref: "sender",
    recipient_refs: ["other"],
    ...overrides,
  };
}

function variant(overrides: Partial<EmailVariant> = {}): EmailVariant {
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

function reasonOf(result: ReturnType<typeof validateEmailVariant>): string {
  return result.ok ? "ok" : result.reason;
}

describe("邮件变体载荷纯规则", () => {
  it("能力未开放时先拒绝，不看内容", () => {
    expect(
      reasonOf(
        validateEmailVariant(source(), variant(), {
          reply: false,
          reply_all: false,
          forward: false,
        }),
      ),
    ).toBe("capability_not_granted");
    expect(reasonOf(validateEmailVariant(source(), variant(), undefined))).toBe(
      "capability_not_granted",
    );
  });

  it("重复收件人与重复附件在来源比对前拒绝", () => {
    expect(
      reasonOf(
        validateEmailVariant(
          source(),
          variant({
            source_digest: NEXT,
            recipients: [
              { recipient_ref: "sender", source: "source_sender" },
              { recipient_ref: "sender", source: "source_sender" },
            ],
          }),
          ALL,
        ),
      ),
    ).toBe("duplicate_recipient");
    expect(
      reasonOf(
        validateEmailVariant(
          source(),
          variant({ kind: "forward", attachment_digests: [DIGEST, DIGEST] }),
          ALL,
        ),
      ),
    ).toBe("duplicate_attachment");
  });

  it("reply 必须恰好一位来源发件人", () => {
    expect(
      reasonOf(
        validateEmailVariant(
          source(),
          variant({
            recipients: [
              { recipient_ref: "sender", source: "source_sender" },
              { recipient_ref: "other", source: "source_recipients" },
            ],
          }),
          ALL,
        ),
      ),
    ).toBe("recipient_not_allowed");
  });

  it("来源、线程、主题与披露范围必须一致", () => {
    expect(
      reasonOf(validateEmailVariant(source(), variant({ source_digest: NEXT }), ALL)),
    ).toBe("source_mismatch");
    expect(
      reasonOf(validateEmailVariant(source(), variant({ thread_digest: NEXT }), ALL)),
    ).toBe("thread_mismatch");
    expect(
      reasonOf(validateEmailVariant(source(), variant({ subject_digest: NEXT }), ALL)),
    ).toBe("subject_mismatch");
    expect(
      reasonOf(
        validateEmailVariant(
          source({ visibility: "private" }),
          variant({ visibility: "public" }),
          ALL,
        ),
      ),
    ).toBe("visibility_widened");
  });

  it("reply 只能回给来源发件人", () => {
    expect(
      reasonOf(
        validateEmailVariant(
          source(),
          variant({ recipients: [{ recipient_ref: "x", source: "explicit" }] }),
          ALL,
        ),
      ),
    ).toBe("recipient_not_allowed");
  });

  it("reply_all 不允许显式新增第三方", () => {
    expect(
      reasonOf(
        validateEmailVariant(
          source(),
          variant({
            kind: "reply_all",
            recipients: [
              { recipient_ref: "sender", source: "source_sender" },
              { recipient_ref: "other", source: "source_recipients" },
            ],
          }),
          ALL,
        ),
      ),
    ).toBe("ok");
    expect(
      reasonOf(
        validateEmailVariant(
          source(),
          variant({
            kind: "reply_all",
            recipients: [{ recipient_ref: "new", source: "explicit" }],
          }),
          ALL,
        ),
      ),
    ).toBe("recipient_not_allowed");
  });

  it("forward 必须显式新增第三方并引用原文", () => {
    expect(
      reasonOf(
        validateEmailVariant(
          source(),
          variant({
            kind: "forward",
            recipients: [{ recipient_ref: "third", source: "explicit" }],
            body_source: "quote_source",
          }),
          ALL,
        ),
      ),
    ).toBe("ok");
    expect(
      reasonOf(
        validateEmailVariant(
          source(),
          variant({
            kind: "forward",
            recipients: [{ recipient_ref: "sender", source: "source_sender" }],
            body_source: "quote_source",
          }),
          ALL,
        ),
      ),
    ).toBe("recipient_not_allowed");
  });

  it("回复不得携带附件", () => {
    expect(
      reasonOf(
        validateEmailVariant(
          source(),
          variant({ attachment_digests: [NEXT] }),
          ALL,
        ),
      ),
    ).toBe("body_source_not_allowed");
  });

  it("来源集合未提供或成员不符时拒绝", () => {
    // 宿主未提供来源集合：`source_sender` 标签本身不构成证明。
    expect(
      reasonOf(
        validateEmailVariant(source({ sender_ref: undefined }), variant(), ALL),
      ),
    ).toBe("recipient_not_allowed");

    // 伪标为来源收件人的第三方被拒绝。
    expect(
      reasonOf(
        validateEmailVariant(
          source(),
          variant({
            kind: "reply_all",
            recipients: [
              { recipient_ref: "sender", source: "source_sender" },
              { recipient_ref: "stranger", source: "source_recipients" },
            ],
          }),
          ALL,
        ),
      ),
    ).toBe("recipient_not_allowed");

    // 命中来源集合的合法成员仍可登记。
    expect(
      reasonOf(
        validateEmailVariant(
          source(),
          variant({
            kind: "reply_all",
            recipients: [
              { recipient_ref: "sender", source: "source_sender" },
              { recipient_ref: "other", source: "source_recipients" },
            ],
          }),
          ALL,
        ),
      ),
    ).toBe("ok");
  });

  it("登记结果只到声明自洽，不授予执行", () => {
    expect(registerEmailVariant(source(), variant(), ALL)).toMatchObject({
      outcome: "accepted",
      kind: "reply",
      recipient_count: 1,
      attachment_count: 0,
      visibility: "restricted",
      grants: "none",
      execution: "not_run",
    });
    expect(
      registerEmailVariant(source(), variant({ source_digest: NEXT }), ALL),
    ).toMatchObject({ outcome: "rejected", reason: "source_mismatch" });
  });
});
