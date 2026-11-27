/**
 * R3 行动规范化、摘要与前提的纯领域测试。
 */

import { describe, expect, it } from "vitest";
import { AppError } from "../../src/contracts/errors.js";
import {
  ACTION_CANONICALIZATION_VERSION,
  type AccountConnection,
  type ActionPlan,
} from "../../src/contracts/action.js";
import {
  makeActionRefId,
  makeAttachmentId,
  makePlanId,
} from "../../src/contracts/ids.js";
import {
  actionDigest,
  assertAccountUsable,
  assertActionTransition,
  assertCommitmentBinding,
  assertPreconditions,
  buildPreconditions,
  canonicalActionText,
  contentDigest,
  normalizeAttachment,
  normalizeEmailAddress,
  normalizeEmailPayload,
  parseCanonicalActionText,
} from "../../src/domain/action.js";
import { makeCommitment, makeObjectRef } from "../support/factories.js";

const ACCOUNT = (overrides: Partial<AccountConnection> = {}): AccountConnection => ({
  account_id: "synthetic_demo",
  revision: 1,
  generation: 1,
  service: "email",
  connector_id: "fake-email",
  subject_ref: makeObjectRef("account_subject"),
  subject_fingerprint_ref: makeObjectRef("account_subject_fingerprint"),
  state: "active",
  scopes: [],
  consent_version: 1,
  health: "healthy",
  created_at: "2026-11-14T00:00:00.000Z",
  updated_at: "2026-11-14T00:00:00.000Z",
  ...overrides,
});

const PLAN = (overrides: Partial<ActionPlan> = {}): ActionPlan => ({
  plan_id: makePlanId("plan_000001"),
  revision: 1,
  operation_id: "operation_000001",
  safe_ref: makeActionRefId("action_ref_000001"),
  action_type: "email.send",
  account_id: "synthetic_demo",
  account_subject_ref: makeObjectRef("account_subject"),
  target: { kind: "email" },
  visibility: "private",
  payload_ref: makeObjectRef("action_payload"),
  payload_digest_ref: makeObjectRef("action_digest"),
  canonicalization_version: ACTION_CANONICALIZATION_VERSION,
  attachments: [],
  object_version: "email.object.v1",
  preconditions: buildPreconditions(ACCOUNT()),
  policy_version: 1,
  consent_version: 1,
  execution_state: "awaiting_approval",
  not_before: "2026-11-14T00:00:00.000Z",
  expires_at: "2026-11-14T01:00:00.000Z",
  approval_nonce_ref: makeObjectRef("approval_nonce"),
  created_at: "2026-11-14T00:00:00.000Z",
  updated_at: "2026-11-14T00:00:00.000Z",
  ...overrides,
});

describe("email normalization", () => {
  it("trims and lowercases addresses deterministically", () => {
    expect(normalizeEmailAddress("  Alex@Example.TEST ")).toBe("alex@example.test");
  });

  it("rejects malformed addresses and control characters", () => {
    for (const value of [
      "",
      "no-at-sign",
      "a@b",
      "a@@b.test",
      ".a@b.test",
      "a..b@c.test",
      "a@.b.test",
      "a@b..test",
      "a\u0000@b.test",
      "a @b.test",
    ]) {
      expect(() => normalizeEmailAddress(value)).toThrow(AppError);
    }
  });

  it("requires at least one recipient and rejects cross-field duplicates", () => {
    expect(() =>
      normalizeEmailPayload({ to: [], subject: "s", body: "b" }),
    ).toThrow(AppError);
    expect(() =>
      normalizeEmailPayload({
        to: ["a@example.test"],
        cc: ["A@example.test"],
        subject: "s",
        body: "b",
      }),
    ).toThrow(AppError);
  });

  it("rejects subjects with line breaks", () => {
    expect(() =>
      normalizeEmailPayload({
        to: ["a@example.test"],
        subject: "hello\r\nBcc: x@example.test",
        body: "b",
      }),
    ).toThrow(AppError);
  });
});

describe("attachments", () => {
  it("computes byte length and digest and normalizes the content type", () => {
    const attachment = normalizeAttachment({
      file_name: "agenda.txt",
      content_type: "Text/Plain",
      content: "合成附件",
    });
    expect(attachment.content_type).toBe("text/plain");
    expect(attachment.byte_length).toBe(Buffer.byteLength("合成附件", "utf8"));
    expect(attachment.content_digest).toBe(contentDigest("合成附件"));
  });

  it("rejects path separators and traversal names", () => {
    for (const file_name of ["../a.txt", "a/b.txt", "a\\b.txt", ".."]) {
      expect(() =>
        normalizeAttachment({
          file_name,
          content_type: "text/plain",
          content: "x",
        }),
      ).toThrow(AppError);
    }
  });
});

describe("canonical text", () => {
  const payload = normalizeEmailPayload({
    to: ["b@example.test", "a@example.test"],
    subject: "合成主题",
    body: "合成正文",
  });
  const attachmentA = {
    attachment_id: makeAttachmentId("attachment_000001"),
    file_name: "b.txt",
    content_type: "text/plain",
    byte_length: 1,
    content_digest: contentDigest("b"),
    content_ref: makeObjectRef("attachment_content", "object_000010"),
  };
  const attachmentB = {
    attachment_id: makeAttachmentId("attachment_000002"),
    file_name: "a.txt",
    content_type: "text/plain",
    byte_length: 1,
    content_digest: contentDigest("a"),
    content_ref: makeObjectRef("attachment_content", "object_000011"),
  };

  it("is stable regardless of attachment input order", () => {
    const left = canonicalActionText({
      account_id: "synthetic_demo",
      account_subject_ref: makeObjectRef("account_subject"),
      target: { kind: "email", thread_id: "thread-1" },
      visibility: "private",
      payload,
      attachments: [attachmentA, attachmentB],
    });
    const right = canonicalActionText({
      account_id: "synthetic_demo",
      account_subject_ref: makeObjectRef("account_subject"),
      target: { kind: "email", thread_id: "thread-1" },
      visibility: "private",
      payload,
      attachments: [attachmentB, attachmentA],
    });
    expect(left).toBe(right);
    expect(actionDigest(left)).toBe(actionDigest(right));
  });

  it("round-trips through strict parsing and rejects version drift", () => {
    const text = canonicalActionText({
      account_id: "synthetic_demo",
      account_subject_ref: makeObjectRef("account_subject"),
      target: { kind: "email" },
      visibility: "private",
      payload,
      attachments: [attachmentA],
    });
    const parsed = parseCanonicalActionText(text);
    expect(parsed.payload).toEqual(payload);
    expect(parsed.attachments).toHaveLength(1);

    const tampered = text.replace("email.send.v1", "email.send.v2");
    expect(() => parseCanonicalActionText(tampered)).toThrow(AppError);
    expect(() => parseCanonicalActionText("not-json")).toThrow(AppError);
  });
});

describe("action state machine", () => {
  it("allows only the documented transitions", () => {
    expect(() => assertActionTransition("approved", "dispatch_intent")).not.toThrow();
    expect(() => assertActionTransition("unknown", "succeeded")).not.toThrow();
    expect(() => assertActionTransition("succeeded", "failed")).toThrow(AppError);
    expect(() => assertActionTransition("awaiting_approval", "succeeded")).toThrow(
      AppError,
    );
  });
});

describe("account and commitment preconditions", () => {
  it("rejects non-active accounts with stable codes", () => {
    const ref = makeObjectRef("account_subject");
    expect(() =>
      assertAccountUsable(ACCOUNT({ state: "paused" }), ref, 1),
    ).toThrow(/账户已暂停/);
    expect(() =>
      assertAccountUsable(ACCOUNT({ state: "expired" }), ref, 1),
    ).toThrow(/账户连接已过期/);
    expect(() =>
      assertAccountUsable(ACCOUNT({ state: "revoked" }), ref, 1),
    ).toThrow(/账户连接已撤销/);
  });

  it("detects subject drift and consent changes", () => {
    const ref = makeObjectRef("account_subject");
    expect(() =>
      assertAccountUsable(
        ACCOUNT({ subject_ref: makeObjectRef("account_subject", "object_other") }),
        ref,
        1,
      ),
    ).toThrow(/账户主体不匹配/);
    expect(() => assertAccountUsable(ACCOUNT(), ref, 2)).toThrow(/缺少所需同意/);
  });

  it("requires a bound commitment to keep its revision and usable state", () => {
    const commitment = makeCommitment({ state: "confirmed" });
    expect(() =>
      assertCommitmentBinding(commitment, commitment.commitment_id, 1),
    ).not.toThrow();
    expect(() =>
      assertCommitmentBinding({ ...commitment, revision: 2 }, commitment.commitment_id, 1),
    ).toThrow(AppError);
    expect(() =>
      assertCommitmentBinding(
        { ...commitment, state: "completed" },
        commitment.commitment_id,
        1,
      ),
    ).toThrow(AppError);
  });

  it("compares the recorded precondition list against current state", () => {
    const account = ACCOUNT();
    const commitment = makeCommitment({ state: "confirmed" });
    const plan = PLAN({ preconditions: buildPreconditions(account, commitment) });
    expect(() => assertPreconditions(plan, account, commitment)).not.toThrow();
    expect(() =>
      assertPreconditions({ ...plan, preconditions: [] }, account, commitment),
    ).toThrow(AppError);
    expect(() =>
      assertPreconditions(plan, account, { ...commitment, revision: 2 }),
    ).toThrow(AppError);
  });
});
