/**
 * R3 L0：行动中心合成闭环。
 *
 * 覆盖路线图第 6 节的 9 项必测场景：同源载荷、批准绑定、重放与期限、
 * 派发故障矩阵、核验、通知、账户拒绝、并发与恢复。
 * 全程使用合成账户、fake 连接器与临时数据根，不触达真实邮箱或网络。
 */

import { afterEach, describe, expect, it } from "vitest";
import type { LocalWorkbenchActor } from "../../src/contracts/common.js";
import { DEFAULT_STORE_LIMITS } from "../../src/contracts/common.js";
import type {
  ActionApproval,
  ActionPlan,
  DeliveryRecord,
  EmailSendPayload,
} from "../../src/contracts/action.js";
import { AppError } from "../../src/contracts/errors.js";
import {
  makeApprovalId,
  makeCommitmentId,
  makeObjectId,
  makePlanId,
} from "../../src/contracts/ids.js";
import {
  canonicalActionText,
  parseCanonicalActionText,
} from "../../src/domain/action.js";
import {
  createActionCenter,
  type ActionCenterServices,
} from "../../src/application/services.js";
import type { PreparedAction } from "../../src/application/actionService.js";
import type { DomainStore, DomainTransaction } from "../../src/ports/domainStore.js";
import type { EmailSendRequest } from "../../src/ports/emailConnector.js";
import { createHarness, TEST_ACTOR, type Harness, type HarnessOptions } from "../support/harness.js";
import { makeCommitment } from "../support/factories.js";

const ACCOUNT_ID = "synthetic_primary";
const OTHER_ACCOUNT_ID = "synthetic_other";
const SUBJECT = "alex@example.test";
const OTHER_ACTOR: LocalWorkbenchActor = {
  actor_id: "test-other-workbench",
  surface: "local_workbench",
  verified: true,
};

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

function connect(
  h: Harness,
  accountId = ACCOUNT_ID,
  subject = SUBJECT,
): void {
  h.actionCenter.accounts.connectSynthetic(TEST_ACTOR, {
    account_id: accountId,
    subject,
    connector_id: "fake-email",
  });
}

function emailInput(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    account_id: ACCOUNT_ID,
    to: ["casey@example.test"],
    cc: ["dana@example.test"],
    bcc: ["erin@example.test"],
    subject: "合成邮件：课程进度",
    body: "合成正文，不含真实个人信息。",
    thread_id: "thread-0001",
    in_reply_to: "<message-0001@example.test>",
    visibility: "private",
    attachments: [
      {
        file_name: "report.txt",
        content_type: "text/plain",
        content: "synthetic attachment body",
      },
    ],
    expires_in_ms: 3_600_000,
    ...overrides,
  };
}

interface ApprovedSetup {
  readonly prepared: PreparedAction;
  readonly approval: ActionApproval;
}

function prepareApproved(
  h: Harness,
  overrides: Record<string, unknown> = {},
): ApprovedSetup {
  const prepared = h.actionCenter.actions.prepare(TEST_ACTOR, emailInput(overrides));
  const approval = h.actionCenter.actions.approve(TEST_ACTOR, {
    plan_id: prepared.view.plan.plan_id,
    expected_revision: prepared.view.plan.revision,
    nonce: prepared.approval_nonce,
  });
  return { prepared, approval };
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

function lastSent(h: Harness): EmailSendRequest {
  const sent = h.connector.sent[h.connector.sent.length - 1];
  if (sent === undefined) {
    throw new Error("connector was not called");
  }
  return sent;
}

function deliveriesFor(h: Harness, planId: string): readonly DeliveryRecord[] {
  return h.store.read((tx) =>
    tx.listDeliveries(200).filter((entry) => entry.source_id === planId),
  );
}

/** 只对特定事务方法注入失败；其余调用原样转发。 */
function storeWithFailures(
  store: DomainStore,
  failures: {
    readonly insertIntent?: boolean | undefined;
    readonly insertReceipt?: boolean | undefined;
  },
): DomainStore {
  const wrap = (tx: DomainTransaction): DomainTransaction =>
    new Proxy(tx, {
      get(target, property, receiver) {
        if (failures.insertIntent === true && property === "insertIntent") {
          return () => {
            throw new Error("synthetic intent write failure");
          };
        }
        if (failures.insertReceipt === true && property === "insertReceipt") {
          return () => {
            throw new Error("synthetic receipt write failure");
          };
        }
        const value = Reflect.get(target, property, receiver);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  return {
    dataRoot: store.dataRoot,
    read: (fn) => store.read((tx) => fn(wrap(tx))),
    transaction: (fn) => store.transaction((tx) => fn(wrap(tx))),
    close: () => {
      store.close();
    },
  };
}

function actionCenterWithStore(h: Harness, store: DomainStore): ActionCenterServices {
  return createActionCenter({
    deps: { ...h.deps, store },
    connector: h.connector,
    registry: h.registry,
    channel: h.channel,
    ...(h.actionOptions.approvalTtlMs === undefined
      ? {}
      : { approvalTtlMs: h.actionOptions.approvalTtlMs }),
    ...(h.actionOptions.reconcileDelayMs === undefined
      ? {}
      : { reconcileDelayMs: h.actionOptions.reconcileDelayMs }),
    ...(h.actionOptions.connectorTimeoutMs === undefined
      ? {}
      : { connectorTimeoutMs: h.actionOptions.connectorTimeoutMs }),
  });
}

describe("R3 行动中心：预览与派发同源", () => {
  it("connector 收到的收件人、线程、正文与附件字节和预览完全一致", async () => {
    const h = harness();
    connect(h);
    const { prepared, approval } = prepareApproved(h);
    const planId = prepared.view.plan.plan_id;

    const preview = h.actionCenter.actions.getPreview(TEST_ACTOR, {
      plan_id: planId,
    });
    const digestBefore = h.store.read((tx) =>
      tx.getObject(preview.plan.payload_digest_ref).content,
    );

    const outcome = await h.actionCenter.actions.dispatch(
      TEST_ACTOR,
      dispatchInput(prepared, approval),
    );

    expect(outcome.connector_called).toBe(true);
    expect(h.connector.sendCount).toBe(1);
    const sent = lastSent(h);
    expect(sent.operation_id).toBe(preview.plan.operation_id);
    expect(sent.to).toEqual(preview.payload.to);
    expect(sent.cc).toEqual(preview.payload.cc);
    expect(sent.bcc).toEqual(preview.payload.bcc);
    expect(sent.subject).toBe(preview.payload.subject);
    expect(sent.body).toBe(preview.payload.body);
    expect(sent.thread_id).toBe("thread-0001");
    expect(sent.in_reply_to).toBe("<message-0001@example.test>");
    expect(sent.attachments).toHaveLength(1);
    expect(sent.attachments[0]?.file_name).toBe("report.txt");
    expect(sent.attachments[0]?.content).toBe("synthetic attachment body");

    expect(outcome.plan.canonicalization_version).toBe("email.send.v1");
    const digestAfter = h.store.read((tx) =>
      tx.getObject(outcome.plan.payload_digest_ref).content,
    );
    expect(digestAfter).toBe(digestBefore);
    expect(
      h.actionCenter.actions.getPreview(TEST_ACTOR, { plan_id: planId }).payload,
    ).toEqual(preview.payload);
  });

  it("同一 operation 重复 prepare 不会新建计划，也不会消耗 connector", () => {
    const h = harness();
    connect(h);
    const first = h.actionCenter.actions.prepare(
      TEST_ACTOR,
      emailInput({ operation_id: "operation_000777" }),
    );
    const second = h.actionCenter.actions.prepare(
      TEST_ACTOR,
      emailInput({ operation_id: "operation_000777" }),
    );
    expect(second.view.plan.plan_id).toBe(first.view.plan.plan_id);
    expect(second.view.plan.revision).toBe(first.view.plan.revision);
    expect(h.connector.sendCount).toBe(0);
  });
});

describe("R3 行动中心：批准绑定", () => {
  it("批准后载荷正文被替换时摘要不匹配，0 次调用", async () => {
    const h = harness();
    connect(h);
    const { prepared, approval } = prepareApproved(h);
    const plan = prepared.view.plan;

    const canonical = h.store.read(
      (tx) => tx.getObject(plan.payload_ref).content,
    );
    const parsed = parseCanonicalActionText(canonical);
    const tamperedBody: EmailSendPayload = {
      ...parsed.payload,
      body: "被篡改的合成正文",
    };
    const tamperedText = canonicalActionText({
      account_id: parsed.account_id,
      account_subject_ref: parsed.account_subject_ref,
      target: parsed.target,
      visibility: parsed.visibility,
      payload: tamperedBody,
      attachments: plan.attachments,
    });
    const tamperedRef = h.store.transaction(
      (tx) =>
        tx.insertObject(
          {
            object_id: makeObjectId("object_090001"),
            object_kind: "action_payload",
            sensitivity: "private",
            generation: 1,
            content: tamperedText,
          },
          h.clock.now(),
        ).ref,
    );
    h.store.transaction((tx) => {
      const current = tx.findActionPlan(makePlanId(plan.plan_id));
      if (current === undefined) {
        throw new Error("missing action plan");
      }
      // 保持 revision 不变，模拟对象内容被就地替换但元数据未变。
      tx.updateActionPlan({ ...current, payload_ref: tamperedRef }, current.revision);
    });

    await expectCode(
      () =>
        h.actionCenter.actions.dispatch(
          TEST_ACTOR,
          dispatchInput(prepared, approval),
        ),
      "payload_digest_mismatch",
    );
    expect(h.connector.sendCount).toBe(0);
  });

  it("批准后附件内容对象被替换时拒绝派发，0 次调用", async () => {
    const h = harness();
    connect(h);
    const { prepared, approval } = prepareApproved(h);
    const attachmentRef = prepared.view.plan.attachments[0]?.content_ref;
    if (attachmentRef === undefined) {
      throw new Error("missing attachment");
    }
    h.store.transaction((tx) => {
      tx.replaceObject(attachmentRef, "tampered attachment", h.clock.now());
    });

    await expectCode(
      () =>
        h.actionCenter.actions.dispatch(
          TEST_ACTOR,
          dispatchInput(prepared, approval),
        ),
      "payload_digest_mismatch",
    );
    expect(h.connector.sendCount).toBe(0);
  });

  it("批准后计划 revision 变化使旧批准失效，0 次调用", async () => {
    const h = harness();
    connect(h);
    const { prepared, approval } = prepareApproved(h);
    const planId = prepared.view.plan.plan_id;
    const bumped = h.store.transaction((tx) => {
      const current = tx.findActionPlan(makePlanId(planId));
      if (current === undefined) {
        throw new Error("missing action plan");
      }
      const next: ActionPlan = {
        ...current,
        revision: current.revision + 1,
        updated_at: h.clock.now(),
      };
      tx.updateActionPlan(next, current.revision);
      return next;
    });

    await expectCode(
      () =>
        h.actionCenter.actions.dispatch(
          TEST_ACTOR,
          dispatchInput(prepared, approval, bumped.revision),
        ),
      "stale_approval",
    );
    expect(h.connector.sendCount).toBe(0);
  });

  const violations: readonly {
    readonly name: string;
    readonly code: string;
    readonly input?: Record<string, unknown> | undefined;
    readonly mutate: (h: Harness) => void;
  }[] = [
    {
      name: "账户暂停",
      code: "account_paused",
      mutate: (h) => {
        h.actionCenter.accounts.pause(TEST_ACTOR, {
          account_id: ACCOUNT_ID,
          expected_revision: 1,
        });
      },
    },
    {
      name: "账户过期",
      code: "account_expired",
      mutate: (h) => {
        h.actionCenter.accounts.expire(TEST_ACTOR, {
          account_id: ACCOUNT_ID,
          expected_revision: 1,
        });
      },
    },
    {
      name: "账户撤销",
      code: "account_revoked",
      mutate: (h) => {
        h.actionCenter.accounts.revoke(TEST_ACTOR, {
          account_id: ACCOUNT_ID,
          expected_revision: 1,
        });
      },
    },
    {
      name: "主体漂移",
      code: "account_subject_mismatch",
      mutate: (h) => {
        h.store.transaction((tx) => {
          const account = tx.findAccount(ACCOUNT_ID);
          if (account === undefined) {
            throw new Error("missing account");
          }
          const subjectRef = tx.insertObject(
            {
              object_id: makeObjectId("object_090010"),
              object_kind: "account_subject",
              sensitivity: "private",
              generation: 1,
              content: "drifted@example.test",
            },
            h.clock.now(),
          ).ref;
          tx.updateAccount(
            { ...account, subject_ref: subjectRef, revision: account.revision + 1 },
            account.revision,
          );
        });
      },
    },
    {
      name: "同意版本变化",
      code: "consent_missing",
      mutate: (h) => {
        h.store.transaction((tx) => {
          const account = tx.findAccount(ACCOUNT_ID);
          if (account === undefined) {
            throw new Error("missing account");
          }
          tx.updateAccount(
            { ...account, consent_version: 2, revision: account.revision + 1 },
            account.revision,
          );
        });
      },
    },
    {
      name: "关联事务 revision 变化",
      code: "precondition_failed",
      input: {
        commitment_id: "commitment_000001",
        expected_commitment_revision: 1,
      },
      mutate: (h) => {
        h.store.transaction((tx) => {
          const commitment = tx.findCommitment(
            makeCommitmentId("commitment_000001"),
          );
          if (commitment === undefined) {
            throw new Error("missing commitment");
          }
          tx.updateCommitment({ ...commitment, revision: 2 }, commitment.revision);
        });
      },
    },
  ];

  for (const violation of violations) {
    it(`批准后${violation.name}时拒绝派发，0 次调用`, async () => {
      const h = harness();
      connect(h);
      if (violation.input !== undefined) {
        h.store.transaction((tx) => {
          tx.insertCommitment(makeCommitment({ state: "confirmed" }));
        });
      }
      const { prepared, approval } = prepareApproved(h, violation.input ?? {});
      violation.mutate(h);

      await expectCode(
        () =>
          h.actionCenter.actions.dispatch(
            TEST_ACTOR,
            dispatchInput(prepared, approval),
          ),
        violation.code,
      );
      expect(h.connector.sendCount).toBe(0);
    });
  }
});

describe("R3 行动中心：批准重放与期限", () => {
  it("旧 revision 重复批准、未消费再批准与错误 nonce 都被拒绝", () => {
    const h = harness();
    connect(h);
    const { prepared, approval } = prepareApproved(h);
    const planId = prepared.view.plan.plan_id;

    expectSyncCode(
      () =>
        h.actionCenter.actions.approve(TEST_ACTOR, {
          plan_id: planId,
          expected_revision: approval.plan_revision,
          nonce: prepared.approval_nonce,
        }),
      "revision_conflict",
    );
    expectSyncCode(
      () =>
        h.actionCenter.actions.approve(TEST_ACTOR, {
          plan_id: planId,
          expected_revision: approval.plan_revision + 1,
          nonce: prepared.approval_nonce,
        }),
      "precondition_failed",
    );

    const fresh = h.actionCenter.actions.prepare(TEST_ACTOR, emailInput());
    expectSyncCode(
      () =>
        h.actionCenter.actions.approve(TEST_ACTOR, {
          plan_id: fresh.view.plan.plan_id,
          expected_revision: fresh.view.plan.revision,
          nonce: "wrong-nonce-0001",
        }),
      "approval_invalidated",
    );
    expect(h.connector.sendCount).toBe(0);
  });

  it("跨设备的 nonce 与不同 actor 都被拒绝，成功派发后不可重复派发", async () => {
    const h = harness();
    connect(h);
    const { prepared, approval } = prepareApproved(h);
    const other = h.actionCenter.actions.prepare(TEST_ACTOR, emailInput());

    await expectCode(
      () =>
        h.actionCenter.actions.dispatch(TEST_ACTOR, {
          ...dispatchInput(prepared, approval),
          nonce: other.approval_nonce,
        }),
      "approval_invalidated",
    );
    await expectCode(
      () =>
        h.actionCenter.actions.dispatch(
          OTHER_ACTOR,
          dispatchInput(prepared, approval),
        ),
      "actor_mismatch",
    );
    expect(h.connector.sendCount).toBe(0);

    const outcome = await h.actionCenter.actions.dispatch(
      TEST_ACTOR,
      dispatchInput(prepared, approval),
    );
    expect(outcome.plan.execution_state).toBe("succeeded");

    await expectCode(
      () =>
        h.actionCenter.actions.dispatch(
          TEST_ACTOR,
          dispatchInput(prepared, approval, outcome.plan.revision),
        ),
      "action_already_dispatched",
    );
    expect(h.connector.sendCount).toBe(1);
    const intentCount = h.store.read(
      (tx) =>
        tx.findIntentByOperation(outcome.plan.operation_id) === undefined
          ? 0
          : 1,
    );
    expect(intentCount).toBe(1);
  });

  it("批准过期后派发被拒，重新批准可以派发一次", async () => {
    const h = harness({ approvalTtlMs: 60_000 });
    connect(h);
    const { prepared, approval } = prepareApproved(h);

    h.clock.advanceMs(61_000);
    await expectCode(
      () =>
        h.actionCenter.actions.dispatch(
          TEST_ACTOR,
          dispatchInput(prepared, approval),
        ),
      "approval_expired",
    );
    expect(h.connector.sendCount).toBe(0);

    const renewed = h.actionCenter.actions.approve(TEST_ACTOR, {
      plan_id: prepared.view.plan.plan_id,
      expected_revision: currentPlan(h, prepared.view.plan.plan_id).revision,
      nonce: prepared.approval_nonce,
    });
    expect(renewed.state).toBe("issued");
    expect(Date.parse(renewed.expires_at)).toBeGreaterThan(
      Date.parse(h.clock.now()),
    );

    const outcome = await h.actionCenter.actions.dispatch(
      TEST_ACTOR,
      dispatchInput(prepared, renewed),
    );
    expect(outcome.plan.execution_state).toBe("succeeded");
    expect(h.connector.sendCount).toBe(1);
  });

  it("计划过期在批准时被拒绝并持久化 expired", () => {
    const h = harness();
    connect(h);
    const prepared = h.actionCenter.actions.prepare(
      TEST_ACTOR,
      emailInput({ expires_in_ms: 60_000 }),
    );
    h.clock.advanceMs(61_000);

    expectSyncCode(
      () =>
        h.actionCenter.actions.approve(TEST_ACTOR, {
          plan_id: prepared.view.plan.plan_id,
          expected_revision: prepared.view.plan.revision,
          nonce: prepared.approval_nonce,
        }),
      "action_expired",
    );
    expect(currentPlan(h, prepared.view.plan.plan_id).execution_state).toBe(
      "expired",
    );
  });

  it("not_before 未到时派发被拒且 0 次调用", async () => {
    const h = harness();
    connect(h);
    const notBefore = new Date(
      Date.parse(h.clock.now()) + 60_000,
    ).toISOString();
    const { prepared, approval } = prepareApproved(h, { not_before: notBefore });

    await expectCode(
      () =>
        h.actionCenter.actions.dispatch(
          TEST_ACTOR,
          dispatchInput(prepared, approval),
        ),
      "precondition_failed",
    );
    expect(h.connector.sendCount).toBe(0);
  });

  it("同一 operation 不能跨账户复用", () => {
    const h = harness();
    connect(h);
    connect(h, OTHER_ACCOUNT_ID, "other@example.test");
    const prepared = h.actionCenter.actions.prepare(
      TEST_ACTOR,
      emailInput({ operation_id: "operation_000888" }),
    );

    expectSyncCode(
      () =>
        h.actionCenter.actions.prepare(
          TEST_ACTOR,
          emailInput({
            account_id: OTHER_ACCOUNT_ID,
            operation_id: "operation_000888",
          }),
        ),
      "request_id_conflict",
    );
    expect(prepared.view.plan.account_id).toBe(ACCOUNT_ID);
    expect(h.connector.sendCount).toBe(0);
  });
});

describe("R3 行动中心：派发故障矩阵", () => {
  it("intent 写失败时 0 次调用，计划保持 approved", async () => {
    const h = harness();
    connect(h);
    const { prepared, approval } = prepareApproved(h);
    const planId = prepared.view.plan.plan_id;
    const failing = actionCenterWithStore(
      h,
      storeWithFailures(h.store, { insertIntent: true }),
    );

    await expectCode(
      () =>
        failing.actions.dispatch(TEST_ACTOR, dispatchInput(prepared, approval)),
      "dispatch_intent_persist_failed",
    );
    expect(h.connector.sendCount).toBe(0);

    const plan = currentPlan(h, planId);
    expect(plan.execution_state).toBe("approved");
    expect(plan.revision).toBe(approval.plan_revision + 1);
    const stored = h.store.read((tx) =>
      tx.findApproval(makeApprovalId(approval.approval_id)),
    );
    expect(stored?.state).toBe("issued");
  });

  it("调用后回执丢失时计划为 unknown，恢复只写一次未知回执", async () => {
    const h = harness();
    connect(h);
    const { prepared, approval } = prepareApproved(h);
    const planId = prepared.view.plan.plan_id;
    const failing = actionCenterWithStore(
      h,
      storeWithFailures(h.store, { insertReceipt: true }),
    );

    await expectCode(
      () =>
        failing.actions.dispatch(TEST_ACTOR, dispatchInput(prepared, approval)),
      "action_result_unknown",
    );
    expect(h.connector.sendCount).toBe(1);
    expect(currentPlan(h, planId).execution_state).toBe("dispatch_intent");

    const recovered = h.actionCenter.actions.recoverPendingActions(TEST_ACTOR);
    expect(recovered.unknown_actions).toBe(1);
    expect(currentPlan(h, planId).execution_state).toBe("unknown");
    const receipt = h.actionCenter.actions.getReceipt(TEST_ACTOR, {
      plan_id: planId,
    });
    expect(receipt.execution_state).toBe("unknown");
    expect(receipt.verification).toBe("inconclusive");
    expect(h.connector.sendCount).toBe(1);

    expect(
      h.actionCenter.actions.recoverPendingActions(TEST_ACTOR).unknown_actions,
    ).toBe(0);
  });

  const faultCases: readonly {
    readonly name: string;
    readonly step: { readonly kind: "hang" } | { readonly kind: "throw" } | { readonly kind: "invalid" };
    readonly code: string;
  }[] = [
    { name: "调用超时", step: { kind: "hang" }, code: "deadline_exceeded" },
    { name: "调用抛错", step: { kind: "throw" }, code: "connector_unavailable" },
    {
      name: "响应无效",
      step: { kind: "invalid" },
      code: "connector_response_invalid",
    },
  ];

  for (const fault of faultCases) {
    it(`${fault.name}时结果为 unknown，不自动重发`, async () => {
      const h = harness({ connectorTimeoutMs: 25 });
      connect(h);
      h.connector.queueSend(fault.step);
      const { prepared, approval } = prepareApproved(h);

      const outcome = await h.actionCenter.actions.dispatch(
        TEST_ACTOR,
        dispatchInput(prepared, approval),
      );
      expect(outcome.plan.execution_state).toBe("unknown");
      expect(outcome.receipt.execution_state).toBe("unknown");
      expect(outcome.receipt.verification).toBe("inconclusive");
      expect(outcome.receipt.execution_code).toBe(fault.code);
      expect(h.connector.sendCount).toBe(1);
      expect(
        h.actionCenter.actions.getSafeStatus({
          plan_id: outcome.plan.plan_id,
        }).needs_attention,
      ).toBe(true);
    });
  }

  it("拒绝的业务结果落为 failed，不进入 unknown", async () => {
    const h = harness();
    connect(h);
    h.connector.queueSend({ kind: "rejected", code: "recipient_revoked" });
    const { prepared, approval } = prepareApproved(h);

    const outcome = await h.actionCenter.actions.dispatch(
      TEST_ACTOR,
      dispatchInput(prepared, approval),
    );
    expect(outcome.plan.execution_state).toBe("failed");
    expect(outcome.receipt.execution_code).toBe("recipient_revoked");
    expect(h.connector.sendCount).toBe(1);
  });
});

describe("R3 行动中心：核验", () => {
  it("连接器成功但查询不可用时为 succeeded + unverified，随后可 reconcile 到 verified", async () => {
    const h = harness();
    connect(h);
    h.connector.queueSend({ kind: "accepted" });
    h.connector.queueQuery({
      kind: "failed",
      code: "verification_unavailable",
    });
    const { prepared, approval } = prepareApproved(h);
    const outcome = await h.actionCenter.actions.dispatch(
      TEST_ACTOR,
      dispatchInput(prepared, approval),
    );
    expect(outcome.plan.execution_state).toBe("succeeded");
    expect(outcome.receipt.verification).toBe("unverified");
    expect(outcome.receipt.next_reconcile_at).toBeDefined();
    expect(
      h.actionCenter.actions.getSafeStatus({
        plan_id: outcome.plan.plan_id,
      }).needs_attention,
    ).toBe(true);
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

  it("版本不匹配落为 mismatch，reconcile 不自动修复也不重复查询", async () => {
    const h = harness();
    connect(h);
    h.connector.queueSend({ kind: "accepted" });
    h.connector.queueQuery({ kind: "found", object_version: "email.object.v2" });
    const { prepared, approval } = prepareApproved(h);

    const outcome = await h.actionCenter.actions.dispatch(
      TEST_ACTOR,
      dispatchInput(prepared, approval),
    );
    expect(outcome.plan.execution_state).toBe("succeeded");
    expect(outcome.receipt.verification).toBe("mismatch");
    expect(outcome.receipt.execution_code).toBe("verification_mismatch");

    const queriesBefore = h.connector.queryCount;
    const reconciled = await h.actionCenter.actions.reconcile(TEST_ACTOR, {
      plan_id: outcome.plan.plan_id,
    });
    expect(reconciled.verification).toBe("mismatch");
    expect(h.connector.queryCount).toBe(queriesBefore);
    expect(h.connector.sendCount).toBe(1);
  });
});

describe("邮件回执身份回归", () => {
  const CANARY = "synthetic-private-receipt-canary";
  const RECEIPT_A = `${CANARY}-A`;
  const RECEIPT_B = `${CANARY}-B`;

  function withReceiptId(): Harness {
    const h = harness();
    connect(h);
    const send = h.connector.send.bind(h.connector);
    h.connector.send = async (request) => {
      const result = await send(request);
      return result.kind === "accepted"
        ? { ...result, remote_receipt_id: RECEIPT_A }
        : result;
    };
    return h;
  }

  async function assertPrivateOutputs(h: Harness, planId: string): Promise<void> {
    await h.actionCenter.notifications.relay(TEST_ACTOR, { limit: 10 });
    expect(h.channel.delivered.length).toBeGreaterThan(0);
    const outputs = JSON.stringify({
      notifications: h.channel.delivered,
      deliveries: deliveriesFor(h, planId),
      logs: h.logLines,
    });
    expect(outputs).not.toContain(CANARY);
    expect(h.connector.sendCount).toBe(1);
  }

  it.each(["即时", "延后"] as const)("%s查询返回同版本的另一回执时 mismatch，保留发送证据", async (phase) => {
    const h = withReceiptId();
    const { prepared, approval } = prepareApproved(h, { body: CANARY });
    const version = prepared.view.plan.object_version;
    h.connector.query = async (request) => {
      h.connector.queries.push(request);
      if (phase === "延后" && h.connector.queryCount === 1) {
        return { kind: "failed", code: "verification_unavailable" };
      }
      return {
        kind: "found",
        remote_receipt_id: RECEIPT_B,
        remote_object_version: version,
      };
    };
    const outcome = await h.actionCenter.actions.dispatch(
      TEST_ACTOR,
      dispatchInput(prepared, approval),
    );
    const planId = outcome.plan.plan_id;
    const originalRef = outcome.receipt.remote_receipt_ref;
    if (originalRef === undefined) {
      throw new Error("missing remote receipt reference");
    }
    expect(h.store.read((tx) => tx.getObject(originalRef).content)).toBe(RECEIPT_A);
    if (phase === "延后") {
      expect(outcome.receipt.verification).toBe("unverified");
      h.reopen();
    }
    const receipt = phase === "即时"
      ? outcome.receipt
      : await h.actionCenter.actions.reconcile(TEST_ACTOR, { plan_id: planId });
    expect(receipt.verification).toBe("mismatch");
    expect(receipt.execution_code).toBe("verification_mismatch");
    expect(receipt.execution_state).toBe("succeeded");
    expect(currentPlan(h, planId).execution_state).toBe("succeeded");
    expect(receipt.verified_object_version).toBe(version);
    expect(receipt.remote_receipt_ref).toEqual(originalRef);
    expect(h.store.read((tx) => tx.getObject(originalRef).content)).toBe(RECEIPT_A);
    expect(h.connector.queries).toEqual(Array.from(
      { length: phase === "即时" ? 1 : 2 },
      () => ({
        operation_id: outcome.plan.operation_id,
        account_id: ACCOUNT_ID,
        remote_receipt_id: RECEIPT_A,
      }),
    ));
    const queryCount = h.connector.queryCount;
    expect(await h.actionCenter.actions.reconcile(TEST_ACTOR, {
      plan_id: planId,
    })).toEqual(receipt);
    expect(h.connector.queryCount).toBe(queryCount);
    await assertPrivateOutputs(h, planId);
  });

  it("延后查询仅接受真实回执 ID，重启后解引用而不传本地 object_id", async () => {
    const h = withReceiptId();
    const { prepared, approval } = prepareApproved(h, { body: CANARY });
    h.connector.query = async (request) => {
      h.connector.queries.push(request);
      if (h.connector.queryCount === 1) {
        return { kind: "failed", code: "verification_unavailable" };
      }
      if (request.remote_receipt_id !== RECEIPT_A) {
        return { kind: "not_found" };
      }
      return {
        kind: "found",
        remote_receipt_id: RECEIPT_A,
        remote_object_version: prepared.view.plan.object_version,
      };
    };
    const outcome = await h.actionCenter.actions.dispatch(
      TEST_ACTOR,
      dispatchInput(prepared, approval),
    );
    expect(outcome.receipt.verification).toBe("unverified");
    expect(outcome.receipt.remote_receipt_ref?.object_id).not.toBe(RECEIPT_A);
    h.reopen();
    const receipt = await h.actionCenter.actions.reconcile(TEST_ACTOR, {
      plan_id: outcome.plan.plan_id,
    });
    expect(receipt.verification).toBe("verified");
    expect(receipt.execution_code).toBe("ok");
    expect(receipt.execution_state).toBe("succeeded");
    expect(receipt.reconcile_attempts).toBe(1);
    expect(receipt.remote_receipt_ref).toEqual(outcome.receipt.remote_receipt_ref);
    expect(h.connector.queries).toEqual(Array.from({ length: 2 }, () => ({
      operation_id: outcome.plan.operation_id,
      account_id: ACCOUNT_ID,
      remote_receipt_id: RECEIPT_A,
    })));
    await assertPrivateOutputs(h, outcome.plan.plan_id);
  });

  it.each([
    { fault: "缺失", code: "precondition_failed" },
    { fault: "版本漂移", code: "object_version_conflict" },
  ])("已知回执对象 $fault 时停止核对，不降级为 operation 查询", async ({ fault, code }) => {
    const h = withReceiptId();
    h.connector.queueQuery({ kind: "failed", code: "verification_unavailable" });
    const { prepared, approval } = prepareApproved(h, { body: CANARY });
    const outcome = await h.actionCenter.actions.dispatch(
      TEST_ACTOR,
      dispatchInput(prepared, approval),
    );
    const ref = outcome.receipt.remote_receipt_ref;
    if (ref === undefined) {
      throw new Error("missing remote receipt reference");
    }
    h.store.transaction((tx) => {
      if (fault === "缺失") {
        tx.deleteObject(ref);
      } else {
        tx.replaceObject(ref, RECEIPT_B, h.clock.now());
      }
    });
    h.reopen();
    await expectCode(() => h.actionCenter.actions.reconcile(TEST_ACTOR, {
      plan_id: outcome.plan.plan_id,
    }), code);
    expect(h.connector.queryCount).toBe(1);
    expect(h.actionCenter.actions.getReceipt(TEST_ACTOR, {
      plan_id: outcome.plan.plan_id,
    })).toEqual(outcome.receipt);
    expect(currentPlan(h, outcome.plan.plan_id)).toEqual(outcome.plan);
    await assertPrivateOutputs(h, outcome.plan.plan_id);
  });

  it("无回执 ID 的 unknown 仍按 operation 查询，未找到与恢复都不重发", async () => {
    const h = withReceiptId();
    const send = h.connector.send.bind(h.connector);
    h.connector.send = async (request) => {
      await send(request);
      throw new Error(CANARY);
    };
    const { prepared, approval } = prepareApproved(h, { body: CANARY });
    h.connector.query = async (request) => {
      h.connector.queries.push(request);
      return h.connector.queryCount === 1
        ? { kind: "not_found" }
        : {
            kind: "found",
            remote_receipt_id: RECEIPT_A,
            remote_object_version: prepared.view.plan.object_version,
          };
    };
    const outcome = await h.actionCenter.actions.dispatch(
      TEST_ACTOR,
      dispatchInput(prepared, approval),
    );
    expect(outcome.receipt.execution_state).toBe("unknown");
    expect(outcome.receipt.remote_receipt_ref).toBeUndefined();
    expect(h.connector.queryCount).toBe(0);
    h.reopen();
    const first = await h.actionCenter.actions.reconcile(TEST_ACTOR, {
      plan_id: outcome.plan.plan_id,
    });
    expect(first.execution_state).toBe("unknown");
    expect(first.verification).toBe("unverified");
    expect(first.remote_receipt_ref).toBeUndefined();
    const second = await h.actionCenter.actions.reconcile(TEST_ACTOR, {
      plan_id: outcome.plan.plan_id,
    });
    expect(second.execution_state).toBe("succeeded");
    expect(second.verification).toBe("verified");
    expect(h.connector.queries).toEqual(Array.from({ length: 2 }, () => ({
      operation_id: outcome.plan.operation_id,
      account_id: ACCOUNT_ID,
    })));
    await expectCode(() => h.actionCenter.actions.dispatch(
      TEST_ACTOR,
      dispatchInput(prepared, approval, currentPlan(h, outcome.plan.plan_id).revision),
    ), "action_already_dispatched");
    await assertPrivateOutputs(h, outcome.plan.plan_id);
  });
});

describe("R3 行动中心：通知", () => {
  it("业务成功、通知失败时只重试 Delivery，不重复调用连接器", async () => {
    const h = harness();
    connect(h);
    h.channel.queue({ kind: "failed", code: "delivery_unavailable" });
    const { prepared, approval } = prepareApproved(h);
    const outcome = await h.actionCenter.actions.dispatch(
      TEST_ACTOR,
      dispatchInput(prepared, approval),
    );
    const planId = outcome.plan.plan_id;
    expect(deliveriesFor(h, planId)).toHaveLength(1);

    const firstRelay = await h.actionCenter.notifications.relay(
      TEST_ACTOR,
      {},
    );
    expect(firstRelay.retry_wait).toBe(1);

    const status = h.actionCenter.actions.getSafeStatus({ plan_id: planId });
    expect(status.notification).toBe("pending");
    expect(status.delivery_id).toBeDefined();
    if (status.delivery_id === undefined) {
      throw new Error("missing delivery reference");
    }

    const retried = await h.actionCenter.notifications.retry(
      TEST_ACTOR,
      { delivery_id: status.delivery_id },
    );
    expect(retried.state).toBe("delivered");
    expect(h.connector.sendCount).toBe(1);
    expect(h.channel.attempts).toBe(2);

    const secondRelay = await h.actionCenter.notifications.relay(
      TEST_ACTOR,
      {},
    );
    expect(secondRelay.delivered).toBe(0);
    expect(secondRelay.skipped).toBe(0);
    expect(deliveriesFor(h, planId)).toHaveLength(1);
    expect(h.channel.attempts).toBe(2);
  });

  it("崩溃恢复覆盖第 101 条及以后的在途投递", async () => {
    const h = harness();
    connect(h);
    const { prepared, approval } = prepareApproved(h);
    const outcome = await h.actionCenter.actions.dispatch(
      TEST_ACTOR,
      dispatchInput(prepared, approval),
    );
    const seed = deliveriesFor(h, outcome.plan.plan_id)[0];
    if (seed === undefined) {
      throw new Error("missing delivery");
    }

    // 100 条已完成历史 + 1 条更晚的在途记录：旧实现只看最早 100 条。
    h.store.transaction((tx) => {
      for (let index = 0; index < 100; index += 1) {
        tx.insertDelivery({
          ...seed,
          delivery_id: `delivery_hist_${String(index).padStart(3, "0")}` as typeof seed.delivery_id,
          state: "delivered",
          updated_at: `2026-11-15T00:${String(index % 60).padStart(2, "0")}:00.000Z`,
        });
      }
      tx.insertDelivery({
        ...seed,
        delivery_id: "delivery_late_inflight" as typeof seed.delivery_id,
        state: "delivering",
        updated_at: "2026-11-16T00:00:00.000Z",
      });
    });

    const recovered = h.actionCenter.actions.recoverPendingActions(TEST_ACTOR);
    expect(recovered.retry_deliveries).toBe(1);
    expect(
      h.store.read((tx) =>
        tx.findDelivery("delivery_late_inflight" as typeof seed.delivery_id),
      )?.state,
    ).toBe("retry_wait");
  });

  it("未确认的 delivering 在恢复时转回 retry_wait", async () => {
    const h = harness();
    connect(h);
    const { prepared, approval } = prepareApproved(h);
    const outcome = await h.actionCenter.actions.dispatch(
      TEST_ACTOR,
      dispatchInput(prepared, approval),
    );
    const delivery = deliveriesFor(h, outcome.plan.plan_id)[0];
    if (delivery === undefined) {
      throw new Error("missing delivery");
    }
    h.store.transaction((tx) => {
      tx.updateDelivery(
        { ...delivery, state: "delivering", updated_at: h.clock.now() },
        delivery.attempts,
      );
    });

    const recovered = h.actionCenter.actions.recoverPendingActions(TEST_ACTOR);
    expect(recovered.retry_deliveries).toBe(1);
    const stored = h.store.read((tx) => tx.findDelivery(delivery.delivery_id));
    expect(stored?.state).toBe("retry_wait");
    expect(h.connector.sendCount).toBe(1);
  });
});

describe("R3 行动中心：并发与恢复", () => {
  it("同一计划并发派发只调用一次连接器", async () => {
    const h = harness({ connectorOptions: { sendDelayMs: 20 } });
    connect(h);
    const { prepared, approval } = prepareApproved(h);
    const input = dispatchInput(prepared, approval);

    const results = await Promise.allSettled([
      h.actionCenter.actions.dispatch(TEST_ACTOR, input),
      h.actionCenter.actions.dispatch(TEST_ACTOR, input),
    ]);
    const fulfilled = results.filter((entry) => entry.status === "fulfilled");
    expect(fulfilled).toHaveLength(1);
    const rejected = results.filter(
      (entry): entry is PromiseRejectedResult => entry.status === "rejected",
    );
    expect(rejected).toHaveLength(1);
    const reason = rejected[0]?.reason;
    expect(reason).toBeInstanceOf(AppError);
    expect([
      "revision_conflict",
      "action_already_dispatched",
    ]).toContain((reason as AppError).code);
    expect(h.connector.sendCount).toBe(1);
  });

  it("同账户并发写串行，只读预览可并行", async () => {
    const h = harness({ connectorOptions: { sendDelayMs: 25 } });
    connect(h);
    const first = prepareApproved(h);
    const second = prepareApproved(h);

    const [firstOutcome, secondOutcome] = await Promise.all([
      h.actionCenter.actions.dispatch(
        TEST_ACTOR,
        dispatchInput(first.prepared, first.approval),
      ),
      h.actionCenter.actions.dispatch(
        TEST_ACTOR,
        dispatchInput(second.prepared, second.approval),
      ),
    ]);
    expect(firstOutcome.plan.execution_state).toBe("succeeded");
    expect(secondOutcome.plan.execution_state).toBe("succeeded");
    expect(h.connector.maxConcurrentSends).toBe(1);
    expect(h.connector.sendCount).toBe(2);

    const previews = await Promise.all(
      Array.from({ length: 8 }, async () =>
        h.actionCenter.actions.getPreview(TEST_ACTOR, {
          plan_id: first.prepared.view.plan.plan_id,
        }),
      ),
    );
    for (const preview of previews) {
      expect(preview.payload.subject).toBe(first.prepared.view.payload.subject);
    }
  });

  it("unknown 在重启后保留，恢复不对账外重发", async () => {
    const h = harness({ connectorTimeoutMs: 25 });
    connect(h);
    h.connector.queueSend({ kind: "hang" });
    const { prepared, approval } = prepareApproved(h);
    const outcome = await h.actionCenter.actions.dispatch(
      TEST_ACTOR,
      dispatchInput(prepared, approval),
    );
    expect(outcome.plan.execution_state).toBe("unknown");
    const planId = outcome.plan.plan_id;

    h.reopen();

    expect(currentPlan(h, planId).execution_state).toBe("unknown");
    const receipt = h.actionCenter.actions.getReceipt(TEST_ACTOR, {
      plan_id: planId,
    });
    expect(receipt.execution_state).toBe("unknown");
    expect(
      h.actionCenter.actions.recoverPendingActions(TEST_ACTOR).unknown_actions,
    ).toBe(0);
    expect(h.connector.sendCount).toBe(1);

    h.connector.queueQuery({ kind: "not_found" });
    const reconciled = await h.actionCenter.actions.reconcile(TEST_ACTOR, {
      plan_id: planId,
    });
    expect(reconciled.execution_state).toBe("unknown");
    expect(reconciled.verification).toBe("unverified");
    expect(h.connector.sendCount).toBe(1);
  });

  it("投递回执幂等，未送达/未知投递/外部接收人与重复重试被拒绝", async () => {
    const h = harness();
    connect(h);
    const { prepared, approval } = prepareApproved(h);
    const outcome = await h.actionCenter.actions.dispatch(
      TEST_ACTOR,
      dispatchInput(prepared, approval),
    );
    expect(outcome.plan.execution_state).toBe("succeeded");

    const pendingStatus = h.actionCenter.actions.getSafeStatus({
      plan_id: outcome.plan.plan_id,
    });
    if (pendingStatus.delivery_id === undefined) {
      throw new Error("delivery missing");
    }
    await expectCode(
      () =>
        h.actionCenter.notifications.acknowledge(TEST_ACTOR, {
          delivery_id: pendingStatus.delivery_id,
          recipient: "local_workbench",
        }),
      "precondition_failed",
    );

    await h.actionCenter.notifications.relay(TEST_ACTOR, { limit: 10 });
    const first = h.actionCenter.notifications.acknowledge(TEST_ACTOR, {
      delivery_id: pendingStatus.delivery_id,
      recipient: "local_workbench",
    });
    expect(first.acknowledged).toBe(true);
    expect(first.acked_at).toBeDefined();
    expect(h.store.read((tx) => tx.countDeliveryAcks())).toBe(1);

    const again = h.actionCenter.notifications.acknowledge(TEST_ACTOR, {
      delivery_id: pendingStatus.delivery_id,
      recipient: "local_workbench",
    });
    expect(again.acknowledged).toBe(true);
    expect(h.store.read((tx) => tx.countDeliveryAcks())).toBe(1);

    expect(
      h.actionCenter.notifications.getStatus({
        delivery_id: pendingStatus.delivery_id,
      }).acknowledged,
    ).toBe(true);

    const retried = await h.actionCenter.notifications.retry(TEST_ACTOR, {
      delivery_id: pendingStatus.delivery_id,
    });
    expect(retried.state).toBe("delivered");
    expect(retried.attempts).toBe(1);
    expect(h.connector.sendCount).toBe(1);

    await expectCode(
      () =>
        h.actionCenter.notifications.acknowledge(TEST_ACTOR, {
          delivery_id: "delivery_999999",
          recipient: "local_workbench",
        }),
      "precondition_failed",
    );
    expectSyncCode(
      () =>
        h.actionCenter.notifications.acknowledge(TEST_ACTOR, {
          delivery_id: pendingStatus.delivery_id,
          recipient: "feishu_public",
        }),
      "invalid_request",
    );
  });

  it("人工接管视图只允许只读核对与通知重试，不提供重发", async () => {
    const h = harness({ connectorTimeoutMs: 25 });
    connect(h);
    h.connector.queueSend({ kind: "hang" });
    const { prepared, approval } = prepareApproved(h);
    const outcome = await h.actionCenter.actions.dispatch(
      TEST_ACTOR,
      dispatchInput(prepared, approval),
    );
    expect(outcome.plan.execution_state).toBe("unknown");

    const view = h.actionCenter.actions.getMaintenanceView(TEST_ACTOR);
    expect(view.resend_supported).toBe(false);
    expect(view.entries).toHaveLength(1);
    expect(view.entries[0]?.safe_ref).toBe(prepared.view.plan.safe_ref);
    expect(view.entries[0]?.allowed_actions).toContain("reconcile");

    h.connector.queueQuery({ kind: "not_found" });
    const reconciled = await h.actionCenter.actions.reconcile(TEST_ACTOR, {
      plan_id: outcome.plan.plan_id,
    });
    expect(reconciled.execution_state).toBe("unknown");
    expect(h.connector.sendCount).toBe(1);

    // 核对可能产生新的通知 revision；重试“最新”投递而不是先前那条。
    const status = h.actionCenter.actions.getSafeStatus({
      plan_id: outcome.plan.plan_id,
    });
    if (status.delivery_id === undefined) {
      throw new Error("unknown plan should have one delivery");
    }
    const retried = await h.actionCenter.notifications.retry(TEST_ACTOR, {
      delivery_id: status.delivery_id,
    });
    expect(retried.state).toBe("delivered");
    expect(h.connector.sendCount).toBe(1);

    const after = h.actionCenter.actions.getMaintenanceView(TEST_ACTOR);
    expect(after.entries[0]?.allowed_actions).toEqual(["reconcile"]);
  });

  it("回执容量满时保留 intent，恢复不丢状态也不重发", async () => {
    const h = harness({
      limits: { ...DEFAULT_STORE_LIMITS, maxActionReceipts: 1 },
    });
    connect(h);
    const first = prepareApproved(h);
    const firstOutcome = await h.actionCenter.actions.dispatch(
      TEST_ACTOR,
      dispatchInput(first.prepared, first.approval),
    );
    expect(firstOutcome.receipt.execution_state).toBe("succeeded");

    const second = prepareApproved(h);
    const secondPlanId = second.prepared.view.plan.plan_id;
    await expectCode(
      () =>
        h.actionCenter.actions.dispatch(
          TEST_ACTOR,
          dispatchInput(second.prepared, second.approval),
        ),
      "action_result_unknown",
    );
    expect(h.connector.sendCount).toBe(2);
    expect(currentPlan(h, secondPlanId).execution_state).toBe("dispatch_intent");

    const recovered = h.actionCenter.actions.recoverPendingActions(TEST_ACTOR);
    expect(recovered.unknown_actions).toBe(0);
    expect(currentPlan(h, secondPlanId).execution_state).toBe("dispatch_intent");
    expect(h.connector.sendCount).toBe(2);
  });
});
