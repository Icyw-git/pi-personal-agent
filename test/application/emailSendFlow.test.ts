/**
 * R7 切片 3：由本地草稿生成最终预览并串联一次发送。
 *
 * 覆盖草稿绑定、批准后草稿漂移、能力门、回执查询声明、完整闭环、
 * 同修订去重与明确失败后的重新生成。全程使用合成账户、fake 连接器
 * 与临时库；不触达真实邮箱或网络，也不产生任何远端副作用。
 */

import { afterEach, describe, expect, it } from "vitest";
import type {
  ActionApproval,
  ActionPlan,
  EmailDraft,
} from "../../src/contracts/action.js";
import { AppError } from "../../src/contracts/errors.js";
import { makeApprovalId, makePlanId } from "../../src/contracts/ids.js";
import { ConnectorRegistry } from "../../src/application/connectorRegistry.js";
import type { PreparedAction } from "../../src/application/actionService.js";
import {
  FAKE_EMAIL_MANIFEST,
} from "../../src/adapters/fake/fakeEmailConnector.js";
import {
  createHarness,
  TEST_ACTOR,
  type Harness,
  type HarnessOptions,
} from "../support/harness.js";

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

async function expectCode(
  action: () => unknown,
  code: string,
): Promise<AppError> {
  try {
    await action();
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).code).toBe(code);
    return error as AppError;
  }
  throw new Error(`expected ${code}`);
}

function expectSyncCode(action: () => unknown, code: string): void {
  try {
    action();
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).code).toBe(code);
    return;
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

function createDraft(
  h: Harness,
  overrides: Record<string, unknown> = {},
): EmailDraft {
  return h.actionCenter.drafts.prepare(TEST_ACTOR, {
    account_id: ACCOUNT_ID,
    ...draftContent(overrides),
  }).draft;
}

function finalPreview(
  h: Harness,
  draft: EmailDraft,
  overrides: Record<string, unknown> = {},
): PreparedAction {
  return h.actionCenter.actions.prepareFromDraft(TEST_ACTOR, {
    draft_id: draft.draft_id,
    expected_revision: draft.revision,
    expires_in_ms: 3_600_000,
    ...overrides,
  });
}

function approvePrepared(h: Harness, prepared: PreparedAction): ActionApproval {
  return h.actionCenter.actions.approve(TEST_ACTOR, {
    plan_id: prepared.view.plan.plan_id,
    expected_revision: prepared.view.plan.revision,
    nonce: prepared.approval_nonce,
  });
}

function dispatchInput(
  prepared: PreparedAction,
  approval: ActionApproval,
  expectedRevision = approval.plan_revision + 1,
): Record<string, unknown> {
  return {
    plan_id: prepared.view.plan.plan_id,
    expected_revision: expectedRevision,
    approval_id: approval.approval_id,
    nonce: prepared.approval_nonce,
  };
}

function currentPlan(h: Harness, planId: string): ActionPlan {
  const plan = h.store.read((tx) => tx.findActionPlan(makePlanId(planId)));
  if (plan === undefined) {
    throw new Error("missing action plan");
  }
  return plan;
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
}

describe("R7 最终预览：由草稿生成计划", () => {
  it("计划复制草稿载荷与附件字节，并绑定草稿修订与摘要", () => {
    const h = harness();
    createAccount(h);
    const draft = createDraft(h);
    const draftView = h.actionCenter.drafts.getPreview(TEST_ACTOR, {
      draft_id: draft.draft_id,
    });
    const draftAttachment = draftView.draft.attachments[0];
    if (draftAttachment === undefined) {
      throw new Error("missing draft attachment fixture");
    }

    const prepared = finalPreview(h, draft, {
      operation_id: "operation_000901",
    });
    const plan = prepared.view.plan;

    expect(plan.action_type).toBe("email.send");
    expect(plan.execution_state).toBe("awaiting_approval");
    expect(plan.account_id).toBe(ACCOUNT_ID);
    expect(plan.target).toEqual(draft.target);
    expect(plan.visibility).toBe(draft.visibility);
    expect(plan.draft_binding).toEqual({
      draft_id: draft.draft_id,
      draft_revision: 1,
      draft_payload_digest: draft.payload_digest,
    });
    expect(prepared.view.payload).toEqual(draftView.payload);
    expect(prepared.view.payload.to).toEqual(["casey@example.test"]);
    expect(prepared.view.payload.cc).toEqual(["dana@example.test"]);
    expect(prepared.view.payload.subject).toBe("合成草稿：课程进度");
    expect(prepared.view.payload.body).toBe("合成正文，不含真实个人信息。");

    // 计划拥有自己的载荷对象，草稿被修订或丢弃不会改写已批准内容。
    expect(plan.payload_ref.object_id).not.toBe(draft.payload_ref.object_id);
    expect(
      h.store.read((tx) => tx.getObject(plan.payload_digest_ref).content),
    ).toBe(draft.payload_digest);

    const planAttachment = plan.attachments[0];
    if (planAttachment === undefined) {
      throw new Error("missing plan attachment");
    }
    expect(plan.attachments).toHaveLength(1);
    expect(planAttachment.attachment_id).toBe(draftAttachment.attachment_id);
    expect(planAttachment.file_name).toBe("draft.txt");
    expect(planAttachment.content_digest).toBe(draftAttachment.content_digest);
    expect(planAttachment.byte_length).toBe(draftAttachment.byte_length);
    expect(planAttachment.content_ref.object_id).not.toBe(
      draftAttachment.content_ref.object_id,
    );

    assertNoExternalEffect(h);
    expect(counts(h)).toMatchObject({ drafts: 1, plans: 1, approvals: 0 });
  });

  it("expected_revision 不匹配时不创建计划", () => {
    const h = harness();
    createAccount(h);
    const draft = createDraft(h);

    expectSyncCode(
      () =>
        h.actionCenter.actions.prepareFromDraft(TEST_ACTOR, {
          draft_id: draft.draft_id,
          expected_revision: 2,
          expires_in_ms: 3_600_000,
        }),
      "revision_conflict",
    );
    expect(counts(h).plans).toBe(0);
    assertNoExternalEffect(h);
  });

  it("非本机 actor 不能生成最终预览", () => {
    const h = harness();
    createAccount(h);
    const draft = createDraft(h);

    expectSyncCode(
      () =>
        h.actionCenter.actions.prepareFromDraft(h.controlActor, {
          draft_id: draft.draft_id,
          expected_revision: 1,
          expires_in_ms: 3_600_000,
        }),
      "forbidden",
    );
    expect(counts(h).plans).toBe(0);
    assertNoExternalEffect(h);
  });

  it("草稿附件对象被替换后拒绝生成计划，零计划", () => {
    const h = harness();
    createAccount(h);
    const draft = createDraft(h);
    const attachment = draft.attachments[0];
    if (attachment === undefined) {
      throw new Error("missing draft attachment fixture");
    }
    h.store.transaction((tx) => {
      tx.replaceObject(attachment.content_ref, "tampered draft bytes", h.clock.now());
    });

    expectSyncCode(
      () =>
        h.actionCenter.actions.prepareFromDraft(TEST_ACTOR, {
          draft_id: draft.draft_id,
          expected_revision: 1,
          expires_in_ms: 3_600_000,
        }),
      "payload_digest_mismatch",
    );
    expect(counts(h).plans).toBe(0);
    assertNoExternalEffect(h);
  });
});

describe("R7 派发串联：草稿漂移与能力门", () => {
  it("批准后修订草稿时拒绝派发，0 次调用且计划保持 approved", async () => {
    const h = harness();
    createAccount(h);
    const draft = createDraft(h);
    const prepared = finalPreview(h, draft);
    const approval = approvePrepared(h, prepared);

    h.actionCenter.drafts.revise(TEST_ACTOR, {
      draft_id: draft.draft_id,
      expected_revision: 1,
      ...draftContent({ body: "批准后修改的合成正文。" }),
    });

    await expectCode(
      () =>
        h.actionCenter.actions.dispatch(
          TEST_ACTOR,
          dispatchInput(prepared, approval),
        ),
      "payload_digest_mismatch",
    );
    assertNoExternalEffect(h);
    expect(currentPlan(h, prepared.view.plan.plan_id).execution_state).toBe(
      "approved",
    );
  });

  it("批准后丢弃草稿时拒绝派发，但计划预览仍可读取", async () => {
    const h = harness();
    createAccount(h);
    const draft = createDraft(h);
    const prepared = finalPreview(h, draft);
    const approval = approvePrepared(h, prepared);

    h.actionCenter.drafts.discard(TEST_ACTOR, {
      draft_id: draft.draft_id,
      expected_revision: 1,
    });

    await expectCode(
      () =>
        h.actionCenter.actions.dispatch(
          TEST_ACTOR,
          dispatchInput(prepared, approval),
        ),
      "precondition_failed",
    );
    assertNoExternalEffect(h);

    const preview = h.actionCenter.actions.getPreview(TEST_ACTOR, {
      plan_id: prepared.view.plan.plan_id,
    });
    expect(preview.payload.body).toBe("合成正文，不含真实个人信息。");
    expectSyncCode(
      () =>
        h.actionCenter.drafts.getPreview(TEST_ACTOR, {
          draft_id: draft.draft_id,
        }),
      "precondition_failed",
    );
  });

  it("连接器未声明 email.send 时在写入前拒绝，0 次调用", async () => {
    const h = harness({
      registry: new ConnectorRegistry([
        {
          ...FAKE_EMAIL_MANIFEST,
          capabilities: ["email.read"],
        },
      ]),
    });
    createAccount(h);
    const draft = createDraft(h);
    const prepared = finalPreview(h, draft);
    const approval = approvePrepared(h, prepared);
    const revisionAfterApproval = currentPlan(
      h,
      prepared.view.plan.plan_id,
    ).revision;

    await expectCode(
      () =>
        h.actionCenter.actions.dispatch(
          TEST_ACTOR,
          dispatchInput(prepared, approval),
        ),
      "forbidden",
    );
    assertNoExternalEffect(h);

    const plan = currentPlan(h, prepared.view.plan.plan_id);
    expect(plan.execution_state).toBe("approved");
    expect(plan.revision).toBe(revisionAfterApproval);
    expect(
      h.store.read((tx) => tx.findIntentByOperation(plan.operation_id)),
    ).toBeUndefined();
    expect(
      h.store.read((tx) => tx.findReceiptByPlan(plan.plan_id)),
    ).toBeUndefined();
  });

  it("连接器未声明回执查询时只发送一次并保留 unverified", async () => {
    const h = harness({
      registry: new ConnectorRegistry([
        { ...FAKE_EMAIL_MANIFEST, receipt_query: false },
      ]),
    });
    createAccount(h);
    const draft = createDraft(h);
    const prepared = finalPreview(h, draft);
    const approval = approvePrepared(h, prepared);

    const outcome = await h.actionCenter.actions.dispatch(
      TEST_ACTOR,
      dispatchInput(prepared, approval),
    );
    expect(outcome.plan.execution_state).toBe("succeeded");
    expect(outcome.receipt.verification).toBe("unverified");
    expect(outcome.receipt.execution_code).toBe("verification_unavailable");
    expect(outcome.receipt.verification_method).toBe("none");
    expect(outcome.receipt.next_reconcile_at).toBeDefined();
    expect(h.connector.sendCount).toBe(1);
    expect(h.connector.queryCount).toBe(0);
    expect(
      h.actionCenter.actions.getSafeStatus({
        plan_id: outcome.plan.plan_id,
      }).needs_attention,
    ).toBe(true);
  });
});

describe("E1-d-26 邮件：批准在意图写入时消费", () => {
  it("派发后批准状态为 consumed，批准修订与 nonce 绑定不变", async () => {
    const h = harness();
    createAccount(h);
    const draft = createDraft(h);
    const prepared = finalPreview(h, draft);
    const approval = approvePrepared(h, prepared);

    await h.actionCenter.actions.dispatch(
      TEST_ACTOR,
      dispatchInput(prepared, approval),
    );

    const stored = h.store.read((tx) =>
      tx.findApproval(makeApprovalId(approval.approval_id)),
    );
    expect(stored?.state).toBe("consumed");
    expect(stored?.consumed_at).toBe(h.clock.now());
    expect(stored?.plan_revision).toBe(approval.plan_revision);
    expect(stored?.nonce_ref).toEqual(approval.nonce_ref);
    expect(h.connector.sendCount).toBe(1);
  });

  it("已消费批准在派发前被拒绝，连接器 0 次", async () => {
    const h = harness();
    createAccount(h);
    const draft = createDraft(h);
    const prepared = finalPreview(h, draft);
    const approval = approvePrepared(h, prepared);
    h.store.transaction((tx) => {
      tx.updateApproval({
        ...approval,
        state: "consumed",
        consumed_at: h.clock.now(),
      });
    });

    await expectCode(
      () => h.actionCenter.actions.dispatch(TEST_ACTOR, dispatchInput(prepared, approval)),
      "approval_consumed",
    );
    expect(h.connector.sendCount).toBe(0);
    expect(h.connector.queryCount).toBe(0);
  });
});

describe("R7 完整闭环：一次批准、一次发送、一次查询、一次安全通知", () => {
  it("发送载荷与预览一致，回执 verified，通知不含私密内容", async () => {
    const h = harness();
    createAccount(h);
    const draft = createDraft(h);
    const prepared = finalPreview(h, draft);
    const approval = approvePrepared(h, prepared);
    const preview = h.actionCenter.actions.getPreview(TEST_ACTOR, {
      plan_id: prepared.view.plan.plan_id,
    });

    const outcome = await h.actionCenter.actions.dispatch(
      TEST_ACTOR,
      dispatchInput(prepared, approval),
    );

    expect(outcome.connector_called).toBe(true);
    expect(outcome.plan.execution_state).toBe("succeeded");
    expect(outcome.receipt.verification).toBe("verified");
    expect(outcome.receipt.execution_code).toBe("ok");
    expect(h.connector.sendCount).toBe(1);
    expect(h.connector.queryCount).toBe(1);

    const sent = h.connector.sent[0];
    if (sent === undefined) {
      throw new Error("connector was not called");
    }
    expect(sent.operation_id).toBe(preview.plan.operation_id);
    expect(sent.to).toEqual(preview.payload.to);
    expect(sent.cc).toEqual(preview.payload.cc);
    expect(sent.bcc).toEqual(preview.payload.bcc);
    expect(sent.subject).toBe(preview.payload.subject);
    expect(sent.body).toBe(preview.payload.body);
    expect(sent.thread_id).toBe("thread-draft-1");
    expect(sent.in_reply_to).toBe("<draft-1@example.test>");
    expect(sent.attachments).toHaveLength(1);
    expect(sent.attachments[0]?.file_name).toBe("draft.txt");
    expect(sent.attachments[0]?.content).toBe("synthetic draft attachment");

    const receipt = h.actionCenter.actions.getReceipt(TEST_ACTOR, {
      plan_id: outcome.plan.plan_id,
    });
    expect(receipt.verification).toBe("verified");
    expect(receipt.reconcile_attempts).toBe(0);

    const relay = await h.actionCenter.notifications.relay(TEST_ACTOR, {});
    expect(relay.delivered).toBe(1);
    const delivery = h.channel.delivered[0];
    if (delivery === undefined) {
      throw new Error("notification was not delivered");
    }
    expect(delivery.template_id).toBe("action_result");
    expect(delivery.safe_args).toEqual({
      ledger: "email_action",
      action_ref: outcome.plan.safe_ref,
      execution_state: "succeeded",
      verification: "verified",
      needs_attention: false,
    });
    expect(h.connector.sendCount).toBe(1);
    expect(h.connector.queryCount).toBe(1);

    const logs = h.logLines.join("\n");
    expect(logs).not.toContain("casey@example.test");
    expect(logs).not.toContain("dana@example.test");
    expect(logs).not.toContain("合成草稿");
    expect(logs).not.toContain("合成正文");
    expect(logs).not.toContain("draft.txt");
    expect(logs).not.toContain("synthetic draft attachment");
  });

  it("首次查询失败后仅用独立查询恢复为 verified，不重发", async () => {
    const h = harness();
    createAccount(h);
    h.connector.queueSend({ kind: "accepted" });
    h.connector.queueQuery({
      kind: "failed",
      code: "verification_unavailable",
    });
    const draft = createDraft(h);
    const prepared = finalPreview(h, draft);
    const approval = approvePrepared(h, prepared);

    const outcome = await h.actionCenter.actions.dispatch(
      TEST_ACTOR,
      dispatchInput(prepared, approval),
    );
    expect(outcome.plan.execution_state).toBe("succeeded");
    expect(outcome.receipt.verification).toBe("unverified");
    expect(h.connector.sendCount).toBe(1);

    h.connector.queueQuery({ kind: "found" });
    const reconciled = await h.actionCenter.actions.reconcile(TEST_ACTOR, {
      plan_id: outcome.plan.plan_id,
    });
    expect(reconciled.verification).toBe("verified");
    expect(reconciled.execution_state).toBe("succeeded");
    expect(reconciled.reconcile_attempts).toBe(1);
    expect(h.connector.sendCount).toBe(1);
  });
});

describe("R7 同修订去重与失败重试", () => {
  it("同一草稿修订成功后不能再次生成计划，修订后可重新派发", async () => {
    const h = harness();
    createAccount(h);
    const draft = createDraft(h);
    const first = finalPreview(h, draft);
    const firstApproval = approvePrepared(h, first);
    const firstOutcome = await h.actionCenter.actions.dispatch(
      TEST_ACTOR,
      dispatchInput(first, firstApproval),
    );
    expect(firstOutcome.plan.execution_state).toBe("succeeded");

    expectSyncCode(
      () => finalPreview(h, draft),
      "precondition_failed",
    );

    const revised = h.actionCenter.drafts.revise(TEST_ACTOR, {
      draft_id: draft.draft_id,
      expected_revision: 1,
      ...draftContent({ subject: "合成草稿：修订后再次发送" }),
    }).draft;
    const second = finalPreview(h, revised);
    expect(second.view.plan.draft_binding?.draft_revision).toBe(2);
    const secondApproval = approvePrepared(h, second);
    const secondOutcome = await h.actionCenter.actions.dispatch(
      TEST_ACTOR,
      dispatchInput(second, secondApproval),
    );
    expect(secondOutcome.plan.execution_state).toBe("succeeded");
    expect(h.connector.sendCount).toBe(2);
    expect(h.connector.queryCount).toBe(2);
  });

  it("同一草稿修订在途时拒绝并行生成第二个计划", () => {
    const h = harness();
    createAccount(h);
    const draft = createDraft(h);
    finalPreview(h, draft);

    expectSyncCode(
      () => finalPreview(h, draft),
      "precondition_failed",
    );
    expect(counts(h).plans).toBe(1);
    assertNoExternalEffect(h);
  });

  it("明确失败后可以重新生成计划并成功派发", async () => {
    const h = harness();
    createAccount(h);
    h.connector.queueSend({ kind: "rejected", code: "recipient_revoked" });
    const draft = createDraft(h);
    const first = finalPreview(h, draft);
    const firstApproval = approvePrepared(h, first);
    const failed = await h.actionCenter.actions.dispatch(
      TEST_ACTOR,
      dispatchInput(first, firstApproval),
    );
    expect(failed.plan.execution_state).toBe("failed");
    expect(failed.receipt.execution_code).toBe("recipient_revoked");

    const second = finalPreview(h, draft);
    expect(second.view.plan.plan_id).not.toBe(first.view.plan.plan_id);
    const secondApproval = approvePrepared(h, second);
    const succeeded = await h.actionCenter.actions.dispatch(
      TEST_ACTOR,
      dispatchInput(second, secondApproval),
    );
    expect(succeeded.plan.execution_state).toBe("succeeded");
    expect(h.connector.sendCount).toBe(2);
  });

  it("同一 operation_id 重试返回原计划，改绑其他草稿时冲突", () => {
    const h = harness();
    createAccount(h);
    const firstDraft = createDraft(h);
    const first = finalPreview(h, firstDraft, {
      operation_id: "operation_000777",
    });
    const retried = finalPreview(h, firstDraft, {
      operation_id: "operation_000777",
    });
    expect(retried.view.plan.plan_id).toBe(first.view.plan.plan_id);
    expect(retried.view.plan.revision).toBe(first.view.plan.revision);
    expect(counts(h).plans).toBe(1);

    const otherDraft = createDraft(h, {
      subject: "另一份合成草稿",
      body: "另一份合成正文。",
    });
    expectSyncCode(
      () =>
        finalPreview(h, otherDraft, {
          operation_id: "operation_000777",
        }),
      "request_id_conflict",
    );
    expect(counts(h).plans).toBe(1);
    assertNoExternalEffect(h);
  });

  it("重启后草稿绑定与计划预览保持可读", async () => {
    const h = harness();
    createAccount(h);
    const draft = createDraft(h);
    const prepared = finalPreview(h, draft);
    const approval = approvePrepared(h, prepared);

    h.reopen();

    const plan = currentPlan(h, prepared.view.plan.plan_id);
    expect(plan.draft_binding).toEqual({
      draft_id: draft.draft_id,
      draft_revision: 1,
      draft_payload_digest: draft.payload_digest,
    });
    const preview = h.actionCenter.actions.getPreview(TEST_ACTOR, {
      plan_id: prepared.view.plan.plan_id,
    });
    expect(preview.payload.subject).toBe("合成草稿：课程进度");

    const outcome = await h.actionCenter.actions.dispatch(
      TEST_ACTOR,
      dispatchInput(prepared, approval),
    );
    expect(outcome.plan.execution_state).toBe("succeeded");
    expect(h.connector.sendCount).toBe(1);
  });
});

function confirmCandidate(
  h: Harness,
  requestId: string,
): { readonly commitment_id: string; readonly revision: number } {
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
  return h.services.commitments.confirm(TEST_ACTOR, {
    commitment_id: triaged.candidate.commitment_id,
    expected_revision: triaged.candidate.revision,
  });
}

describe("NEXT-04 由草稿生成的计划继承事务绑定", () => {
  it("计划继承草稿事务与前提，事务漂移后派发失败关闭", async () => {
    const h = harness();
    createAccount(h);
    const commitment = confirmCandidate(h, "capture.next-04.send.1");
    const draft = createDraft(h, {
      commitment_id: commitment.commitment_id,
      expected_commitment_revision: commitment.revision,
    });
    const prepared = finalPreview(h, draft);
    const plan = prepared.view.plan;

    expect(plan.commitment_id).toBe(commitment.commitment_id);
    expect(plan.commitment_revision).toBe(commitment.revision);
    expect(plan.preconditions).toContainEqual({
      kind: "commitment_unchanged",
      value: `${commitment.commitment_id}:${commitment.revision}`,
    });

    const approval = approvePrepared(h, prepared);
    const updated = h.services.commitments.update(TEST_ACTOR, {
      commitment_id: commitment.commitment_id,
      expected_revision: commitment.revision,
      title: "回复导师的邮件（已调整）",
    });
    expect(updated.revision).toBeGreaterThan(commitment.revision);

    await expectCode(
      () =>
        h.actionCenter.actions.dispatch(
          TEST_ACTOR,
          dispatchInput(prepared, approval),
        ),
      "precondition_failed",
    );
    expect(h.connector.sendCount).toBe(0);
    expect(h.connector.queryCount).toBe(0);
    expect(currentPlan(h, plan.plan_id).execution_state).toBe("approved");
    // 前提复核在写入意图前完成：批准未被消费，仍停留在已签发状态。
    expect(
      h.store.read((tx) =>
        tx.findApproval(makeApprovalId(approval.approval_id)),
      )?.state,
    ).toBe("issued");
  });

  it("重启后计划仍保留事务绑定，事务未变时继续派发", async () => {
    const h = harness();
    createAccount(h);
    const commitment = confirmCandidate(h, "capture.next-04.send.2");
    const draft = createDraft(h, {
      commitment_id: commitment.commitment_id,
      expected_commitment_revision: commitment.revision,
    });
    const prepared = finalPreview(h, draft);
    const approval = approvePrepared(h, prepared);

    h.reopen();

    const plan = currentPlan(h, prepared.view.plan.plan_id);
    expect(plan.commitment_id).toBe(commitment.commitment_id);
    expect(plan.commitment_revision).toBe(commitment.revision);
    expect(plan.preconditions).toContainEqual({
      kind: "commitment_unchanged",
      value: `${commitment.commitment_id}:${commitment.revision}`,
    });

    const outcome = await h.actionCenter.actions.dispatch(
      TEST_ACTOR,
      dispatchInput(prepared, approval),
    );
    expect(outcome.plan.execution_state).toBe("succeeded");
    expect(h.connector.sendCount).toBe(1);
    expect(h.connector.queryCount).toBe(1);
  });
});
