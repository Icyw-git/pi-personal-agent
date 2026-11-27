/**
 * R7 L0：本地邮件草稿与真实目标预检。
 *
 * 全程使用合成账户、fake 连接器与临时库；只验证本地规范化、revision、
 * 附件字节绑定、预检快照与清理。任何用例都不应触发连接器调用或创建计划。
 */

import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_STORE_LIMITS } from "../../src/contracts/common.js";
import type { EmailDraftView } from "../../src/contracts/action.js";
import { AppError } from "../../src/contracts/errors.js";
import { makeDeviceId } from "../../src/contracts/ids.js";
import { pairedDeviceActor } from "../../src/application/support.js";
import { createHarness, TEST_ACTOR, type Harness, type HarnessOptions } from "../support/harness.js";

const ACCOUNT_ID = "synthetic_primary";
const SUBJECT = "alex@example.test";

const harnesses: Harness[] = [];

function harness(options: HarnessOptions = {}): Harness {
  const created = createHarness(options);
  harnesses.push(created);
  return created;
}

afterEach(() => {
  while (harnesses.length > 0) {
    harnesses.pop()?.cleanup();
  }
});

function expectCode(action: () => unknown, code: string): AppError {
  try {
    action();
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).code).toBe(code);
    return error as AppError;
  }
  throw new Error(`expected ${code}`);
}

function createAccount(h: Harness, accountId = ACCOUNT_ID): void {
  h.actionCenter.accounts.connectSynthetic(TEST_ACTOR, {
    account_id: accountId,
    subject: SUBJECT,
    connector_id: "fake-email",
  });
}

function draftContent(overrides: Record<string, unknown> = {}) {
  return {
    to: ["Casey@Example.Test"],
    cc: ["dana@example.test"],
    subject: "合成草稿：课程进度",
    body: "合成正文，不含真实个人信息。",
    thread_id: "thread-draft-1",
    in_reply_to: "<draft-1@example.test>",
    visibility: "private",
    attachments: [
      {
        file_name: "draft.txt",
        content_type: "text/plain",
        content: "synthetic draft attachment",
      },
    ],
    ...overrides,
  };
}

function draftInput(overrides: Record<string, unknown> = {}) {
  return { account_id: ACCOUNT_ID, ...draftContent(overrides) };
}

function counts(h: Harness): {
  drafts: number;
  plans: number;
  approvals: number;
  objects: number;
} {
  return h.store.read((tx) => ({
    drafts: tx.countEmailDrafts(),
    plans: tx.countActionPlans(),
    approvals: tx.countApprovals(),
    objects: tx.countObjects(),
  }));
}

function assertNoExternalEffect(h: Harness): void {
  expect(h.connector.sendCount).toBe(0);
  expect(h.connector.queryCount).toBe(0);
  const current = counts(h);
  expect(current.plans).toBe(0);
  expect(current.approvals).toBe(0);
}

describe("EmailDraftService", () => {
  it("创建本地草稿：规范化载荷、字节绑定与仅本地预检", () => {
    const h = harness();
    createAccount(h);

    const view = h.actionCenter.drafts.prepare(TEST_ACTOR, draftInput());
    expect(view.draft.revision).toBe(1);
    expect(view.draft.account_id).toBe(ACCOUNT_ID);
    expect(view.draft.visibility).toBe("private");
    expect(view.draft.canonicalization_version).toBe("email.send.v1");
    expect(view.draft.object_version).toBe("email.object.v1");
    expect(view.payload.to).toEqual(["casey@example.test"]);
    expect(view.payload.cc).toEqual(["dana@example.test"]);
    expect(view.payload.subject).toBe("合成草稿：课程进度");
    expect(view.draft.attachments).toHaveLength(1);
    const attachment = view.draft.attachments[0];
    expect(attachment?.file_name).toBe("draft.txt");
    expect(attachment?.content_type).toBe("text/plain");
    expect(attachment?.byte_length).toBe(
      Buffer.byteLength("synthetic draft attachment", "utf8"),
    );
    expect(attachment?.content_digest).toHaveLength(64);
    expect(view.draft.preflight).toEqual({
      checked_at: h.clock.now(),
      checked_revision: 1,
      account_state: "active",
      account_health: "healthy",
      connector_id: "fake-email",
      remote_contacted: false,
    });
    expect(view.draft.payload_digest).toHaveLength(64);

    assertNoExternalEffect(h);
    expect(counts(h).drafts).toBe(1);

    const preview = h.actionCenter.drafts.getPreview(TEST_ACTOR, {
      draft_id: view.draft.draft_id,
    });
    expect(preview.payload).toEqual(view.payload);
    expect(preview.draft.revision).toBe(1);

    const activity = h.store.read((tx) => tx.listActivity(20));
    expect(activity.map((record) => record.event_code)).toContain("draft.prepared");

    const logs = h.logLines.join("\n");
    expect(logs).toContain("draft.prepared");
    expect(logs).not.toContain("casey@example.test");
    expect(logs).not.toContain("合成草稿");
    expect(logs).not.toContain("合成正文");
    expect(logs).not.toContain("draft.txt");
    assertNoExternalEffect(h);
  });

  it("账户预检：不存在、连接器不匹配、暂停状态都在写入前拒绝", () => {
    const h = harness();
    createAccount(h);

    expectCode(
      () => h.actionCenter.drafts.prepare(TEST_ACTOR, draftInput({ account_id: "synthetic_missing" })),
      "precondition_failed",
    );
    expect(counts(h).drafts).toBe(0);

    h.store.transaction((tx) => {
      const base = tx.findAccount(ACCOUNT_ID);
      if (base === undefined) {
        throw new Error("missing fixture account");
      }
      tx.insertAccount({
        ...base,
        account_id: "synthetic_other_connector",
        connector_id: "other-email",
      });
    });
    expectCode(
      () =>
        h.actionCenter.drafts.prepare(
          TEST_ACTOR,
          draftInput({ account_id: "synthetic_other_connector" }),
        ),
      "precondition_failed",
    );
    expect(counts(h).drafts).toBe(0);

    h.actionCenter.accounts.pause(TEST_ACTOR, {
      account_id: ACCOUNT_ID,
      expected_revision: 1,
    });
    expectCode(
      () => h.actionCenter.drafts.prepare(TEST_ACTOR, draftInput()),
      "account_paused",
    );
    expect(counts(h).drafts).toBe(0);
    assertNoExternalEffect(h);
  });

  it("拒绝未知账户与严格输入；不创建计划或批准", () => {
    const h = harness();
    createAccount(h);

    expectCode(
      () => h.actionCenter.drafts.prepare(TEST_ACTOR, draftInput({ account_id: "primary" })),
      "precondition_failed",
    );
    expectCode(
      () => h.actionCenter.drafts.prepare(TEST_ACTOR, { ...draftInput(), extra: true }),
      "invalid_request",
    );
    expectCode(
      () =>
        h.actionCenter.drafts.prepare(
          TEST_ACTOR,
          draftInput({ to: ["casey@example.test"], cc: ["Casey@Example.Test"] }),
        ),
      "invalid_request",
    );
    expectCode(
      () => h.actionCenter.drafts.prepare(TEST_ACTOR, draftInput({ subject: "bad\nsubject" })),
      "invalid_request",
    );
    expectCode(
      () => h.actionCenter.drafts.prepare(TEST_ACTOR, draftInput({ body: "" })),
      "invalid_request",
    );
    expectCode(
      () => h.actionCenter.drafts.prepare(TEST_ACTOR, draftInput({ attachments: [{ file_name: "../x", content_type: "text/plain", content: "x" }] })),
      "invalid_request",
    );
    expect(counts(h).drafts).toBe(0);
    assertNoExternalEffect(h);
  });

  it("附件内容超过限制时在事务内回滚，不留下孤立对象", () => {
    const h = harness({
      limits: { ...DEFAULT_STORE_LIMITS, maxContentBytes: 96 },
    });
    h.actionCenter.accounts.connectSynthetic(TEST_ACTOR, {
      account_id: ACCOUNT_ID,
      subject: "a@b.c",
      connector_id: "fake-email",
    });
    const before = counts(h);
    expectCode(
      () =>
        h.actionCenter.drafts.prepare(
          TEST_ACTOR,
          draftInput({
            body: "ok",
            subject: "s",
            attachments: [
              {
                file_name: "big.txt",
                content_type: "text/plain",
                content: "x".repeat(97),
              },
            ],
          }),
        ),
      "payload_too_large",
    );
    expect(counts(h)).toEqual(before);
  });

  it("revision 冲突时草稿保持不变", () => {
    const h = harness();
    createAccount(h);
    const created = h.actionCenter.drafts.prepare(TEST_ACTOR, draftInput());

    expectCode(
      () =>
        h.actionCenter.drafts.revise(
          TEST_ACTOR,
          draftContent({
            draft_id: created.draft.draft_id,
            expected_revision: 2,
            body: "不应写入",
          }),
        ),
      "revision_conflict",
    );

    const preview = h.actionCenter.drafts.getPreview(TEST_ACTOR, {
      draft_id: created.draft.draft_id,
    });
    expect(preview.draft.revision).toBe(1);
    expect(preview.payload.body).toBe("合成正文，不含真实个人信息。");
    assertNoExternalEffect(h);
  });

  it("修订替换载荷与附件，并删除被替换的本地对象", () => {
    const h = harness();
    createAccount(h);
    const created = h.actionCenter.drafts.prepare(TEST_ACTOR, draftInput());
    const oldPayloadRef = created.draft.payload_ref;
    const oldAttachmentRef = created.draft.attachments[0]?.content_ref;
    if (oldAttachmentRef === undefined) {
      throw new Error("missing attachment fixture");
    }
    const objectsBefore = counts(h).objects;
    const revised = h.actionCenter.drafts.revise(TEST_ACTOR, {
      draft_id: created.draft.draft_id,
      expected_revision: created.draft.revision,
      to: ["casey@example.test", "frank@example.test"],
      subject: "合成草稿：修订版",
      body: "修订后的合成正文。",
      visibility: "restricted",
      attachments: [
        { file_name: "b.txt", content_type: "text/plain", content: "b" },
        { file_name: "a.txt", content_type: "text/plain", content: "a" },
      ],
    });

    expect(revised.draft.revision).toBe(2);
    expect(revised.draft.draft_id).toBe(created.draft.draft_id);
    expect(revised.payload.subject).toBe("合成草稿：修订版");
    expect(revised.draft.visibility).toBe("restricted");
    expect(revised.payload.to).toEqual(["casey@example.test", "frank@example.test"]);
    expect(revised.draft.attachments.map((entry) => entry.file_name).sort()).toEqual([
      "a.txt",
      "b.txt",
    ]);
    expect(revised.draft.preflight.checked_revision).toBe(2);
    expect(counts(h).objects).toBe(objectsBefore + 1);

    expectCode(() => h.store.read((tx) => tx.getObject(oldPayloadRef)), "object_version_conflict");
    expectCode(() => h.store.read((tx) => tx.getObject(oldAttachmentRef)), "precondition_failed");

    const preview = h.actionCenter.drafts.getPreview(TEST_ACTOR, {
      draft_id: created.draft.draft_id,
    });
    expect(preview.payload.body).toBe("修订后的合成正文。");
    const activity = h.store.read((tx) => tx.listActivity(20));
    expect(activity.map((record) => record.event_code)).toContain("draft.revised");
    assertNoExternalEffect(h);
  });

  it("账户主体或同意版本变化后拒绝修订", () => {
    const h = harness();
    createAccount(h);
    const created = h.actionCenter.drafts.prepare(TEST_ACTOR, draftInput());

    h.store.transaction((tx) => {
      const account = tx.findAccount(ACCOUNT_ID);
      if (account === undefined) {
        throw new Error("missing fixture account");
      }
      tx.updateAccount(
        {
          ...account,
          revision: 2,
          subject_ref: { ...account.subject_ref, object_revision: 2 },
          updated_at: h.clock.now(),
        },
        1,
      );
    });

    expectCode(
      () =>
        h.actionCenter.drafts.revise(
          TEST_ACTOR,
          draftContent({
            draft_id: created.draft.draft_id,
            expected_revision: 1,
            body: "不应写入",
          }),
        ),
      "account_subject_mismatch",
    );
    const preview = h.actionCenter.drafts.getPreview(TEST_ACTOR, {
      draft_id: created.draft.draft_id,
    });
    expect(preview.draft.revision).toBe(1);
    expect(preview.payload.body).toBe("合成正文，不含真实个人信息。");
  });

  it("丢弃草稿删除载荷与附件对象，并保留活动记录", () => {
    const h = harness();
    createAccount(h);
    const created = h.actionCenter.drafts.prepare(TEST_ACTOR, draftInput());
    const payloadRef = created.draft.payload_ref;
    const attachmentRef = created.draft.attachments[0]?.content_ref;
    if (attachmentRef === undefined) {
      throw new Error("missing attachment fixture");
    }
    const before = counts(h).objects;

    expectCode(
      () =>
        h.actionCenter.drafts.discard(TEST_ACTOR, {
          draft_id: created.draft.draft_id,
          expected_revision: 2,
        }),
      "revision_conflict",
    );
    expect(counts(h).drafts).toBe(1);

    const result = h.actionCenter.drafts.discard(TEST_ACTOR, {
      draft_id: created.draft.draft_id,
      expected_revision: 1,
    });
    expect(result).toEqual({ draft_id: created.draft.draft_id, discarded: true });
    expect(counts(h).drafts).toBe(0);
    expect(counts(h).objects).toBe(before - 2);
    expectCode(() => h.store.read((tx) => tx.getObject(payloadRef)), "precondition_failed");
    expectCode(() => h.store.read((tx) => tx.getObject(attachmentRef)), "precondition_failed");
    expectCode(
      () => h.actionCenter.drafts.getPreview(TEST_ACTOR, { draft_id: created.draft.draft_id }),
      "precondition_failed",
    );
    const activity = h.store.read((tx) => tx.listActivity(20));
    expect(activity.map((record) => record.event_code)).toContain("draft.discarded");
    assertNoExternalEffect(h);
  });

  it("列表只返回计数与时间，不含收件人、主题或正文", () => {
    const h = harness();
    createAccount(h);
    const first = h.actionCenter.drafts.prepare(TEST_ACTOR, draftInput());
    h.clock.advanceMs(1_000);
    const second = h.actionCenter.drafts.prepare(
      TEST_ACTOR,
      draftInput({ subject: "第二封草稿", body: "第二封正文" }),
    );

    const list = h.actionCenter.drafts.list(TEST_ACTOR);
    expect(list).toHaveLength(2);
    expect(list[0]?.draft_id).toBe(second.draft.draft_id);
    expect(list[1]?.draft_id).toBe(first.draft.draft_id);
    const serialized = JSON.stringify(list);
    expect(serialized).not.toContain("casey@example.test");
    expect(serialized).not.toContain("合成草稿");
    expect(serialized).not.toContain("合成正文");
    assertNoExternalEffect(h);
  });

  it("草稿容量上限与失败回滚", () => {
    const h = harness({
      limits: { ...DEFAULT_STORE_LIMITS, maxEmailDrafts: 1 },
    });
    createAccount(h);
    h.actionCenter.drafts.prepare(TEST_ACTOR, draftInput());
    const before = counts(h);

    expectCode(
      () =>
        h.actionCenter.drafts.prepare(
          TEST_ACTOR,
          draftInput({ subject: "第二封", body: "第二封" }),
        ),
      "capacity_exceeded",
    );
    expect(counts(h)).toEqual(before);
    assertNoExternalEffect(h);
  });

  it("重启后草稿与预检快照仍可读取", () => {
    const h = harness();
    createAccount(h);
    const created = h.actionCenter.drafts.prepare(TEST_ACTOR, draftInput());

    h.reopen();

    const preview: EmailDraftView = h.actionCenter.drafts.getPreview(TEST_ACTOR, {
      draft_id: created.draft.draft_id,
    });
    expect(preview.payload).toEqual(created.payload);
    expect(preview.draft.preflight).toEqual(created.draft.preflight);
    expect(h.actionCenter.drafts.list(TEST_ACTOR)).toHaveLength(1);
    assertNoExternalEffect(h);
  });

  it("拒绝非本机工作台 actor", () => {
    const h = harness();
    createAccount(h);
    expectCode(
      () =>
        h.actionCenter.drafts.prepare(
          { actor_id: "remote-device", surface: "paired_device", verified: true },
          draftInput(),
        ),
      "forbidden",
    );
    expect(counts(h).drafts).toBe(0);
  });
});

describe("NEXT-04 草稿绑定已确认事务", () => {
  function seedCandidate(h: Harness, requestId: string) {
    const captured = h.services.inbox.capturePrivate(TEST_ACTOR, {
      request_id: requestId,
      content: "title: 回复导师的邮件",
    });
    const triaged = h.services.inbox.triage(TEST_ACTOR, {
      inbox_item_id: captured.inbox_item_id,
      expected_revision: captured.revision,
    });
    if (triaged.candidate === undefined) {
      throw new Error("expected candidate commitment");
    }
    return triaged.candidate;
  }

  it("候选事务不能作为草稿来源，用户确认后才写入绑定", () => {
    const h = harness();
    createAccount(h);
    const candidate = seedCandidate(h, "capture.next-04.1");

    expectCode(
      () =>
        h.actionCenter.drafts.prepare(
          TEST_ACTOR,
          draftInput({
            commitment_id: candidate.commitment_id,
            expected_commitment_revision: candidate.revision,
          }),
        ),
      "precondition_failed",
    );
    expect(counts(h).drafts).toBe(0);

    const confirmed = h.services.commitments.confirm(TEST_ACTOR, {
      commitment_id: candidate.commitment_id,
      expected_revision: candidate.revision,
    });
    const view = h.actionCenter.drafts.prepare(
      TEST_ACTOR,
      draftInput({
        commitment_id: confirmed.commitment_id,
        expected_commitment_revision: confirmed.revision,
      }),
    );
    expect(view.draft.commitment_id).toBe(confirmed.commitment_id);
    expect(view.draft.commitment_revision).toBe(confirmed.revision);
    expect(view.draft.preflight.remote_contacted).toBe(false);
    expect(counts(h)).toMatchObject({ drafts: 1, plans: 0, approvals: 0 });
    assertNoExternalEffect(h);
  });

  it("事务绑定必须成对出现，单独字段按 invalid_request 拒绝", () => {
    const h = harness();
    createAccount(h);
    const candidate = seedCandidate(h, "capture.next-04.2");
    const confirmed = h.services.commitments.confirm(TEST_ACTOR, {
      commitment_id: candidate.commitment_id,
      expected_revision: candidate.revision,
    });

    expectCode(
      () =>
        h.actionCenter.drafts.prepare(
          TEST_ACTOR,
          draftInput({ commitment_id: confirmed.commitment_id }),
        ),
      "invalid_request",
    );
    expectCode(
      () =>
        h.actionCenter.drafts.prepare(
          TEST_ACTOR,
          draftInput({
            expected_commitment_revision: confirmed.revision,
          }),
        ),
      "invalid_request",
    );
    expect(counts(h).drafts).toBe(0);
  });

  it("事务 revision 漂移或进入终态后，修订与计划生成失败关闭", () => {
    const h = harness();
    createAccount(h);
    const candidate = seedCandidate(h, "capture.next-04.3");
    const confirmed = h.services.commitments.confirm(TEST_ACTOR, {
      commitment_id: candidate.commitment_id,
      expected_revision: candidate.revision,
    });
    const created = h.actionCenter.drafts.prepare(
      TEST_ACTOR,
      draftInput({
        commitment_id: confirmed.commitment_id,
        expected_commitment_revision: confirmed.revision,
      }),
    );

    h.services.commitments.update(TEST_ACTOR, {
      commitment_id: confirmed.commitment_id,
      expected_revision: confirmed.revision,
      title: "回复导师的邮件（补充）",
    });

    expectCode(
      () =>
        h.actionCenter.drafts.revise(
          TEST_ACTOR,
          draftContent({
            draft_id: created.draft.draft_id,
            expected_revision: created.draft.revision,
            subject: "更新主题",
          }),
        ),
      "precondition_failed",
    );
    expectCode(
      () =>
        h.actionCenter.actions.prepareFromDraft(TEST_ACTOR, {
          draft_id: created.draft.draft_id,
          expected_revision: created.draft.revision,
          expires_in_ms: 3_600_000,
        }),
      "precondition_failed",
    );

    // 既有草稿仍可只读追溯原绑定，不会被静默升级到新 revision。
    const preview = h.actionCenter.drafts.getPreview(TEST_ACTOR, {
      draft_id: created.draft.draft_id,
    });
    expect(preview.draft.commitment_id).toBe(confirmed.commitment_id);
    expect(preview.draft.commitment_revision).toBe(confirmed.revision);
    expect(counts(h)).toMatchObject({ drafts: 1, plans: 0, approvals: 0 });
    assertNoExternalEffect(h);
  });

  it("已取消事务不能再作为新草稿来源", () => {
    const h = harness();
    createAccount(h);
    const candidate = seedCandidate(h, "capture.next-04.4");
    const confirmed = h.services.commitments.confirm(TEST_ACTOR, {
      commitment_id: candidate.commitment_id,
      expected_revision: candidate.revision,
    });
    const cancelled = h.services.commitments.cancel(TEST_ACTOR, {
      commitment_id: confirmed.commitment_id,
      expected_revision: confirmed.revision,
    });

    expectCode(
      () =>
        h.actionCenter.drafts.prepare(
          TEST_ACTOR,
          draftInput({
            commitment_id: cancelled.commitment_id,
            expected_commitment_revision: cancelled.revision,
          }),
        ),
      "precondition_failed",
    );
    expect(counts(h).drafts).toBe(0);
    assertNoExternalEffect(h);
  });
});

describe("NEXT-04 切片2 手机端补绑已确认事务", () => {
  const DEVICE_ACTOR = pairedDeviceActor(makeDeviceId("device_mobile_bind_01"));

  function seedCandidate(h: Harness, requestId: string) {
    const captured = h.services.inbox.capturePrivate(TEST_ACTOR, {
      request_id: requestId,
      content: "title: 回复导师的邮件",
    });
    const triaged = h.services.inbox.triage(TEST_ACTOR, {
      inbox_item_id: captured.inbox_item_id,
      expected_revision: captured.revision,
    });
    if (triaged.candidate === undefined) {
      throw new Error("expected candidate commitment");
    }
    return triaged.candidate;
  }

  function confirm(h: Harness, requestId: string) {
    const candidate = seedCandidate(h, requestId);
    return h.services.commitments.confirm(TEST_ACTOR, {
      commitment_id: candidate.commitment_id,
      expected_revision: candidate.revision,
    });
  }

  it("未绑定且无计划的草稿可由配对设备补绑，不改变 revision", () => {
    const h = harness();
    createAccount(h);
    const confirmed = confirm(h, "capture.next-04-s2.1");
    const created = h.actionCenter.drafts.prepare(TEST_ACTOR, draftInput());

    const candidates = h.actionCenter.drafts.listBindableCommitments(DEVICE_ACTOR);
    expect(candidates.map((item) => item.commitment_id)).toEqual([
      confirmed.commitment_id,
    ]);
    expect(candidates[0]).toMatchObject({
      commitment_id: confirmed.commitment_id,
      revision: confirmed.revision,
      kind: confirmed.kind,
      state: "confirmed",
      title: "回复导师的邮件",
    });

    const before = h.actionCenter.drafts.getDevicePreview(DEVICE_ACTOR, {
      draft_id: created.draft.draft_id,
    });
    expect(before.can_bind_commitment).toBe(true);
    expect(before.commitment).toBeUndefined();

    const bound = h.actionCenter.drafts.bindCommitmentFromDevice(DEVICE_ACTOR, {
      draft_id: created.draft.draft_id,
      expected_revision: 1,
      commitment_id: confirmed.commitment_id,
      expected_commitment_revision: confirmed.revision,
    });
    expect(bound.revision).toBe(1);
    expect(bound.commitment).toMatchObject({
      commitment_id: confirmed.commitment_id,
      bound_revision: confirmed.revision,
      current_revision: confirmed.revision,
      state: "confirmed",
      title: "回复导师的邮件",
      link_state: "current",
    });
    expect(bound.dispatch_calls).toBe(0);
    expect(bound.remote_effects).toBe("none");

    const after = h.actionCenter.drafts.getDevicePreview(DEVICE_ACTOR, {
      draft_id: created.draft.draft_id,
    });
    expect(after.revision).toBe(1);
    expect(after.can_bind_commitment).toBe(false);
    expect(after.commitment).toMatchObject({
      commitment_id: confirmed.commitment_id,
      link_state: "current",
    });

    const stored = h.actionCenter.drafts.getPreview(TEST_ACTOR, {
      draft_id: created.draft.draft_id,
    });
    expect(stored.draft.revision).toBe(1);
    expect(stored.draft.commitment_id).toBe(confirmed.commitment_id);
    expect(stored.draft.commitment_revision).toBe(confirmed.revision);
    expect(counts(h)).toMatchObject({ drafts: 1, plans: 0, approvals: 0 });
    assertNoExternalEffect(h);
  });

  it("已绑定、已有计划或版本变化时拒绝补绑", () => {
    const h = harness();
    createAccount(h);
    const first = confirm(h, "capture.next-04-s2.2");
    const second = confirm(h, "capture.next-04-s2.3");

    const boundDraft = h.actionCenter.drafts.prepare(
      TEST_ACTOR,
      draftInput({
        commitment_id: first.commitment_id,
        expected_commitment_revision: first.revision,
      }),
    );
    expectCode(
      () =>
        h.actionCenter.drafts.bindCommitmentFromDevice(DEVICE_ACTOR, {
          draft_id: boundDraft.draft.draft_id,
          expected_revision: boundDraft.draft.revision,
          commitment_id: second.commitment_id,
          expected_commitment_revision: second.revision,
        }),
      "precondition_failed",
    );

    const plain = h.actionCenter.drafts.prepare(TEST_ACTOR, draftInput());
    expectCode(
      () =>
        h.actionCenter.drafts.bindCommitmentFromDevice(DEVICE_ACTOR, {
          draft_id: plain.draft.draft_id,
          expected_revision: 99,
          commitment_id: second.commitment_id,
          expected_commitment_revision: second.revision,
        }),
      "revision_conflict",
    );
    expectCode(
      () =>
        h.actionCenter.drafts.bindCommitmentFromDevice(DEVICE_ACTOR, {
          draft_id: plain.draft.draft_id,
          expected_revision: 1,
          commitment_id: second.commitment_id,
        }),
      "invalid_request",
    );

    h.actionCenter.actions.prepareFromDraft(TEST_ACTOR, {
      draft_id: plain.draft.draft_id,
      expected_revision: plain.draft.revision,
      expires_in_ms: 3_600_000,
    });
    expectCode(
      () =>
        h.actionCenter.drafts.bindCommitmentFromDevice(DEVICE_ACTOR, {
          draft_id: plain.draft.draft_id,
          expected_revision: plain.draft.revision,
          commitment_id: second.commitment_id,
          expected_commitment_revision: second.revision,
        }),
      "precondition_failed",
    );

    const preview = h.actionCenter.drafts.getDevicePreview(DEVICE_ACTOR, {
      draft_id: plain.draft.draft_id,
    });
    expect(preview.can_bind_commitment).toBe(false);
    expect(preview.commitment).toBeUndefined();
    expect(preview.bound_plans).toHaveLength(1);
    expect(counts(h)).toMatchObject({ drafts: 2, plans: 1, approvals: 0 });
    expect(h.connector.sendCount).toBe(0);
    expect(h.connector.queryCount).toBe(0);
  });

  it("候选、终态与漂移事务不能从手机绑定", () => {
    const h = harness();
    createAccount(h);
    const draft = h.actionCenter.drafts.prepare(TEST_ACTOR, draftInput());

    const candidate = seedCandidate(h, "capture.next-04-s2.4");
    expectCode(
      () =>
        h.actionCenter.drafts.bindCommitmentFromDevice(DEVICE_ACTOR, {
          draft_id: draft.draft.draft_id,
          expected_revision: draft.draft.revision,
          commitment_id: candidate.commitment_id,
          expected_commitment_revision: candidate.revision,
        }),
      "precondition_failed",
    );
    expect(
      h.actionCenter.drafts.listBindableCommitments(DEVICE_ACTOR),
    ).toHaveLength(0);

    const confirmed = h.services.commitments.confirm(TEST_ACTOR, {
      commitment_id: candidate.commitment_id,
      expected_revision: candidate.revision,
    });
    const updated = h.services.commitments.update(TEST_ACTOR, {
      commitment_id: confirmed.commitment_id,
      expected_revision: confirmed.revision,
      title: "回复导师的邮件（补充）",
    });
    expectCode(
      () =>
        h.actionCenter.drafts.bindCommitmentFromDevice(DEVICE_ACTOR, {
          draft_id: draft.draft.draft_id,
          expected_revision: draft.draft.revision,
          commitment_id: confirmed.commitment_id,
          expected_commitment_revision: confirmed.revision,
        }),
      "precondition_failed",
    );

    const cancelled = h.services.commitments.cancel(TEST_ACTOR, {
      commitment_id: updated.commitment_id,
      expected_revision: updated.revision,
    });
    expect(
      h.actionCenter.drafts.listBindableCommitments(DEVICE_ACTOR),
    ).toHaveLength(0);
    expectCode(
      () =>
        h.actionCenter.drafts.bindCommitmentFromDevice(DEVICE_ACTOR, {
          draft_id: draft.draft.draft_id,
          expected_revision: draft.draft.revision,
          commitment_id: cancelled.commitment_id,
          expected_commitment_revision: cancelled.revision,
        }),
      "precondition_failed",
    );

    const preview = h.actionCenter.drafts.getDevicePreview(DEVICE_ACTOR, {
      draft_id: draft.draft.draft_id,
    });
    expect(preview.commitment).toBeUndefined();
    expect(preview.can_bind_commitment).toBe(true);
    expect(counts(h)).toMatchObject({ drafts: 1, plans: 0, approvals: 0 });
    assertNoExternalEffect(h);
  });

  it("非配对设备 actor 不能列出候选或绑定", () => {
    const h = harness();
    createAccount(h);
    const confirmed = confirm(h, "capture.next-04-s2.5");
    const draft = h.actionCenter.drafts.prepare(TEST_ACTOR, draftInput());

    expectCode(
      () => h.actionCenter.drafts.listBindableCommitments(TEST_ACTOR),
      "forbidden",
    );
    expectCode(
      () =>
        h.actionCenter.drafts.bindCommitmentFromDevice(TEST_ACTOR, {
          draft_id: draft.draft.draft_id,
          expected_revision: draft.draft.revision,
          commitment_id: confirmed.commitment_id,
          expected_commitment_revision: confirmed.revision,
        }),
      "forbidden",
    );
    expect(
      h.actionCenter.drafts.getPreview(TEST_ACTOR, {
        draft_id: draft.draft.draft_id,
      }).draft.commitment_id,
    ).toBeUndefined();
    assertNoExternalEffect(h);
  });

  it("绑定在重启后仍可读，且事务变化只标记 changed", () => {
    const h = harness();
    createAccount(h);
    const confirmed = confirm(h, "capture.next-04-s2.6");
    const draft = h.actionCenter.drafts.prepare(TEST_ACTOR, draftInput());
    h.actionCenter.drafts.bindCommitmentFromDevice(DEVICE_ACTOR, {
      draft_id: draft.draft.draft_id,
      expected_revision: draft.draft.revision,
      commitment_id: confirmed.commitment_id,
      expected_commitment_revision: confirmed.revision,
    });

    h.reopen();

    const reopened = h.actionCenter.drafts.getDevicePreview(DEVICE_ACTOR, {
      draft_id: draft.draft.draft_id,
    });
    expect(reopened.commitment).toMatchObject({
      commitment_id: confirmed.commitment_id,
      bound_revision: confirmed.revision,
      link_state: "current",
    });

    const updated = h.services.commitments.update(TEST_ACTOR, {
      commitment_id: confirmed.commitment_id,
      expected_revision: confirmed.revision,
      title: "回复导师的邮件（重启后更新）",
    });
    const changed = h.actionCenter.drafts.getDevicePreview(DEVICE_ACTOR, {
      draft_id: draft.draft.draft_id,
    });
    expect(changed.commitment).toMatchObject({
      commitment_id: confirmed.commitment_id,
      bound_revision: confirmed.revision,
      current_revision: updated.revision,
      link_state: "changed",
    });
    assertNoExternalEffect(h);
  });
});
