/**
 * LATER-05：合成云草稿创建闭环。
 *
 * 只使用临时私密库、合成邮箱账户与合成云草稿连接器；不连接真实邮箱、
 * 不启动监听、不发送通知，也不把正文或远端标识写进安全摘要与日志。
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  FAKE_CLOUD_DRAFT_MANIFEST,
  FakeCloudDraftCreateConnector,
  type FakeCloudDraftCreateStep,
  type FakeCloudDraftQueryStep,
} from "../../src/adapters/fake/fakeCloudDraftCreateConnector.js";
import { CloudDraftCreateService } from "../../src/application/cloudDraftCreateService.js";
import { ConnectorRegistry } from "../../src/application/connectorRegistry.js";
import { KeyedLock } from "../../src/application/keyedLock.js";
import { pairedDeviceActor } from "../../src/application/support.js";
import { AppError } from "../../src/contracts/errors.js";
import { makePlanId } from "../../src/contracts/ids.js";
import {
  createHarness,
  TEST_ACTOR,
  TEST_UNLOCK_CODE,
  type Harness,
} from "../support/harness.js";

const ACCOUNT_ID = "synthetic_cloud_create";
const RECIPIENT = "recipient@example.test";
const SUBJECT = "GATE synthetic cloud create";
const BODY = "Synthetic cloud draft body.";
const REMOTE_DIGEST = "b".repeat(64);

const harnesses: Harness[] = [];

afterEach(() => {
  while (harnesses.length > 0) {
    harnesses.pop()?.cleanup();
  }
});

function harness(): Harness {
  const created = createHarness();
  harnesses.push(created);
  created.actionCenter.accounts.connectSynthetic(TEST_ACTOR, {
    account_id: ACCOUNT_ID,
    subject: "owner@example.test",
    connector_id: "fake-email",
  });
  return created;
}

function localDraft(h: Harness) {
  return h.actionCenter.drafts.prepare(TEST_ACTOR, {
    account_id: ACCOUNT_ID,
    to: [RECIPIENT],
    subject: SUBJECT,
    body: BODY,
    visibility: "private",
    attachments: [
      {
        file_name: "synthetic.txt",
        content_type: "text/plain",
        content: "synthetic attachment",
      },
    ],
  }).draft;
}

function setup(
  h: Harness,
  options: {
    readonly steps?: readonly FakeCloudDraftCreateStep[];
    readonly querySteps?: readonly FakeCloudDraftQueryStep[];
    readonly unregisteredConnector?: boolean;
    readonly receiptQuery?: boolean;
    readonly updateSteps?: readonly ("updated" | "response_lost")[];
    readonly deleteSteps?: readonly ("deleted" | "response_lost")[];
  } = {},
) {
  const draft = localDraft(h);
  const connector = new FakeCloudDraftCreateConnector({
    ...(options.updateSteps === undefined ? {} : { updateSteps: options.updateSteps }),
    ...(options.deleteSteps === undefined ? {} : { deleteSteps: options.deleteSteps }),
    ...(options.steps === undefined ? {} : { steps: options.steps }),
    ...(options.querySteps === undefined
      ? {}
      : { querySteps: options.querySteps }),
  });
  const registry = new ConnectorRegistry(
    options.unregisteredConnector === true
      ? []
      : [
          options.receiptQuery === false
            ? { ...FAKE_CLOUD_DRAFT_MANIFEST, receipt_query: false }
            : FAKE_CLOUD_DRAFT_MANIFEST,
        ],
  );
  const service = new CloudDraftCreateService({
    deps: h.deps,
    connector,
    sourceConnectorId: "fake-email",
    registry,
    lock: new KeyedLock(),
    timeoutMs: 25,
  });
  return { draft, connector, service };
}

function prepared(service: CloudDraftCreateService, draftId: string) {
  const plan = service.prepare(TEST_ACTOR, {
    local_draft_id: draftId,
    operation_id: "operation_cloud_create_0001",
    expires_in_ms: 3_600_000,
  });
  return plan;
}

function approved(
  service: CloudDraftCreateService,
  draftId: string,
) {
  const plan = prepared(service, draftId);
  const approval = service.approve(TEST_ACTOR, {
    plan_id: plan.preview.plan_id,
    expected_revision: plan.preview.revision,
    nonce: plan.approval_nonce,
  });
  return { plan, approval };
}

async function expectCode(
  action: () => Promise<unknown> | unknown,
  code: string,
): Promise<void> {
  try {
    await action();
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).code).toBe(code);
    return;
  }
  throw new Error(`expected ${code}`);
}

describe("CloudDraftCreateService", () => {
  it("删除只处理已批准的云端副本，查无对象不能代替删除回执，本地新版仍保留", async () => {
    const h = harness();
    const { service, draft, connector } = setup(h, { deleteSteps: ["response_lost"] });
    const created = approved(service, draft.draft_id);
    const early = service.prepare(TEST_ACTOR, {
      local_draft_id: draft.draft_id, operation_id: "operation_create_old_preview", expires_in_ms: 60_000,
    });
    const { receipt: originalReceipt } = await service.dispatch(TEST_ACTOR, {
      plan_id: created.approval.plan_id, expected_revision: created.approval.plan_revision,
      approval_id: created.approval.approval_id, nonce: created.plan.approval_nonce,
    });
    const local = h.actionCenter.drafts.revise(TEST_ACTOR, {
      draft_id: draft.draft_id, expected_revision: draft.revision,
      to: [RECIPIENT], subject: SUBJECT, body: "Keep this local revision.", visibility: "private",
    }).draft;
    const { preview, approval_nonce: nonce } = service.prepareDelete(TEST_ACTOR, {
      local_draft_id: draft.draft_id, operation_id: "operation_delete_confirmed_draft", expires_in_ms: 60_000,
    });
    expect(preview).toMatchObject({ operation: "delete", payload: { body: BODY }, local_revision: draft.revision });
    const approval = service.approve(TEST_ACTOR, {
      plan_id: preview.plan_id, expected_revision: preview.revision, nonce,
    });
    expect(connector.deleted).toHaveLength(0);
    const command = {
      plan_id: preview.plan_id, expected_revision: approval.plan_revision, approval_id: approval.approval_id, nonce,
    };
    expect(await service.dispatch(TEST_ACTOR, command)).toMatchObject({ state: "unknown" });
    expect(connector.deleted).toEqual([{
      operation_id: "operation_delete_confirmed_draft", account_id: ACCOUNT_ID,
      remote_draft_id: "remote_draft_operation_cloud_create_0001", expected_remote_content_digest: draft.payload_digest,
    }]);
    connector.queueQuery({ kind: "not_found" });
    expect(await service.reconcile(TEST_ACTOR, { plan_id: preview.plan_id })).toMatchObject({ state: "unknown" });
    expect(prepared(service, draft.draft_id).preview.plan_id).toBe(created.approval.plan_id);
    expect(service.prepare(TEST_ACTOR, {
      local_draft_id: draft.draft_id, operation_id: "operation_create_while_deletion_unknown", expires_in_ms: 60_000,
    }).preview.plan_id).toBe(preview.plan_id);
    expect(await service.reconcile(TEST_ACTOR, { plan_id: preview.plan_id })).toMatchObject({
      state: "succeeded", receipt: { verification: "verified", verification_method: "api_query" },
    });
    await expectCode(() => service.dispatch(TEST_ACTOR, command), "revision_conflict");
    expect(h.store.read((tx) => tx.findCloudDraftCreatePlan(created.approval.plan_id))?.receipt).toEqual(originalReceipt);
    expect(h.store.read((tx) => tx.findEmailDraft(draft.draft_id))).toMatchObject({ revision: local.revision });
    await expectCode(() => service.approve(TEST_ACTOR, {
      plan_id: early.preview.plan_id, expected_revision: early.preview.revision, nonce: early.approval_nonce,
    }), "action_already_dispatched");
    const fresh = service.prepare(TEST_ACTOR, {
      local_draft_id: draft.draft_id, operation_id: "operation_new_copy_after_delete", expires_in_ms: 60_000,
    });
    expect(fresh.preview).toMatchObject({ operation: "create", local_revision: local.revision, state: "awaiting_approval" });
    expect(connector.deleted).toHaveLength(1);
    expect(connector.createCount).toBe(1);
    const newApproval = service.approve(TEST_ACTOR, {
      plan_id: fresh.preview.plan_id, expected_revision: fresh.preview.revision, nonce: fresh.approval_nonce,
    });
    expect(await service.dispatch(TEST_ACTOR, {
      plan_id: fresh.preview.plan_id, expected_revision: newApproval.plan_revision,
      approval_id: newApproval.approval_id, nonce: fresh.approval_nonce,
    })).toMatchObject({ state: "succeeded" });
    expect(await connector.readDraft(ACCOUNT_ID, "remote_draft_operation_cloud_create_0001")).toEqual({ kind: "not_found" });
    expect(connector.createCount).toBe(2);
    expect(connector.deleted).toHaveLength(1);
  });

  it("批准后远端被改动时条件删除保留原副本", async () => {
    const h = harness();
    const { service, draft, connector } = setup(h);
    const created = approved(service, draft.draft_id);
    await service.dispatch(TEST_ACTOR, {
      plan_id: created.approval.plan_id, expected_revision: created.approval.plan_revision,
      approval_id: created.approval.approval_id, nonce: created.plan.approval_nonce,
    });
    const { preview, approval_nonce: nonce } = service.prepareDelete(TEST_ACTOR, {
      local_draft_id: draft.draft_id, expires_in_ms: 60_000,
    });
    const approval = service.approve(TEST_ACTOR, {
      plan_id: preview.plan_id, expected_revision: preview.revision, nonce,
    });
    const remoteId = "remote_draft_operation_cloud_create_0001";
    connector.editRemoteDraft(remoteId, REMOTE_DIGEST);
    expect(await service.dispatch(TEST_ACTOR, {
      plan_id: preview.plan_id, expected_revision: approval.plan_revision, approval_id: approval.approval_id, nonce,
    })).toMatchObject({ state: "failed", receipt: { execution_code: "verification_mismatch" } });
    expect(connector.deleted).toHaveLength(0);
    expect(await connector.readDraft(ACCOUNT_ID, remoteId)).toMatchObject({ remote_content_digest: REMOTE_DIGEST });
  });

  it("用独立批准更新原云草稿，响应丢失后只查询，查看旧回执不改变当前版本", async () => {
    const h = harness();
    const { service, draft, connector } = setup(h, { updateSteps: ["response_lost"] });
    const makeUpdate = (operationId: string) => service.prepareUpdate(TEST_ACTOR, {
      local_draft_id: draft.draft_id, operation_id: operationId, expires_in_ms: 60_000,
    });
    await expectCode(() => makeUpdate("operation_update_before_create"), "precondition_failed");
    const created = approved(service, draft.draft_id);
    const createReply = await service.dispatch(TEST_ACTOR, {
      plan_id: created.approval.plan_id, expected_revision: created.approval.plan_revision,
      approval_id: created.approval.approval_id, nonce: created.plan.approval_nonce,
    });
    const body = "Changed locally after creating the cloud draft.";
    const revised = h.actionCenter.drafts.revise(TEST_ACTOR, {
      draft_id: draft.draft_id, expected_revision: draft.revision,
      to: [RECIPIENT], subject: SUBJECT, body, visibility: "private",
    }).draft;
    const { preview, approval_nonce: nonce } = makeUpdate("operation_update_confirmed_draft");
    expect(preview).toMatchObject({
      operation: "update", state: "awaiting_approval", local_revision: revised.revision,
      payload: { body },
    });
    expect(connector.updated).toHaveLength(0);
    const approval = service.approve(TEST_ACTOR, {
      plan_id: preview.plan_id, expected_revision: preview.revision, nonce,
    });
    const dispatch = {
      plan_id: preview.plan_id, expected_revision: approval.plan_revision, approval_id: approval.approval_id, nonce,
    };
    expect(connector.updated).toHaveLength(0);
    expect(await service.dispatch(TEST_ACTOR, dispatch)).toMatchObject({ state: "unknown" });
    expect(connector.updated).toEqual([expect.objectContaining({
      remote_draft_id: "remote_draft_operation_cloud_create_0001",
      expected_remote_content_digest: draft.payload_digest,
      payload_digest: revised.payload_digest, body,
    })]);
    expect(makeUpdate("operation_update_repeat_unknown").preview.plan_id).toBe(preview.plan_id);
    await expectCode(() => service.dispatch(TEST_ACTOR, dispatch), "revision_conflict");
    const checked = await service.reconcile(TEST_ACTOR, { plan_id: preview.plan_id });
    expect(checked).toMatchObject({ state: "succeeded", receipt: { verification_method: "api_query" } });
    expect(connector.queried).toEqual(["operation_update_confirmed_draft"]);
    expect(await service.observe(TEST_ACTOR, { plan_id: created.approval.plan_id })).toMatchObject({ state: "changed" });
    expect(h.store.read((tx) => tx.findCloudDraftCreatePlan(created.approval.plan_id))?.receipt).toEqual(createReply.receipt);
    expect(makeUpdate("operation_update_repeat_confirmed").preview.plan_id).toBe(preview.plan_id);
    expect(connector.createCount).toBe(1);
    expect(connector.updated).toHaveLength(1);
  });

  it("远端在批准后变化时，条件更新拒绝覆盖", async () => {
    const h = harness();
    const { service, draft, connector } = setup(h);
    const created = approved(service, draft.draft_id);
    await service.dispatch(TEST_ACTOR, {
      plan_id: created.approval.plan_id, expected_revision: created.approval.plan_revision,
      approval_id: created.approval.approval_id, nonce: created.plan.approval_nonce,
    });
    h.actionCenter.drafts.revise(TEST_ACTOR, {
      draft_id: draft.draft_id, expected_revision: draft.revision,
      to: [RECIPIENT], subject: SUBJECT, body: "Local replacement content.", visibility: "private",
    });
    const { preview, approval_nonce: nonce } = service.prepareUpdate(TEST_ACTOR, {
      local_draft_id: draft.draft_id, operation_id: "operation_update_remote_drift", expires_in_ms: 60_000,
    });
    const approval = service.approve(TEST_ACTOR, {
      plan_id: preview.plan_id, expected_revision: preview.revision, nonce,
    });
    const remoteId = "remote_draft_operation_cloud_create_0001";
    connector.editRemoteDraft(remoteId, REMOTE_DIGEST);
    expect(await service.dispatch(TEST_ACTOR, {
      plan_id: preview.plan_id, expected_revision: approval.plan_revision, approval_id: approval.approval_id, nonce,
    })).toMatchObject({ state: "failed", receipt: { execution_code: "verification_mismatch" } });
    expect(connector.updated).toHaveLength(0);
    expect(await connector.readDraft(ACCOUNT_ID, remoteId)).toMatchObject({ remote_content_digest: REMOTE_DIGEST });
    expect(connector.createCount).toBe(1);
  });

  it("未批准时不调用连接器，批准后恰好创建一次并保存安全回执", async () => {
    const h = harness();
    const { draft, connector, service } = setup(h);
    const plan = prepared(service, draft.draft_id);

    expect(connector.createCount).toBe(0);
    expect(plan.preview).toMatchObject({
      local_draft_id: draft.draft_id,
      local_revision: 1,
      account_id: ACCOUNT_ID,
      state: "awaiting_approval",
      synthetic: true,
    });
    expect(plan.preview.payload).toMatchObject({
      to: [RECIPIENT],
      subject: SUBJECT,
      body: BODY,
    });
    expect(plan.preview.attachments[0]).toMatchObject({
      file_name: "synthetic.txt",
      content_type: "text/plain",
    });

    await expectCode(
      () =>
        service.dispatch(TEST_ACTOR, {
          plan_id: plan.preview.plan_id,
          expected_revision: plan.preview.revision,
          approval_id: "approval_000000",
          nonce: plan.approval_nonce,
        }),
      "stale_approval",
    );
    expect(connector.createCount).toBe(0);

    const approval = service.approve(TEST_ACTOR, {
      plan_id: plan.preview.plan_id,
      expected_revision: plan.preview.revision,
      nonce: plan.approval_nonce,
    });
    const result = await service.dispatch(TEST_ACTOR, {
      plan_id: approval.plan_id,
      expected_revision: approval.plan_revision,
      approval_id: approval.approval_id,
      nonce: plan.approval_nonce,
    });
    expect(result).toMatchObject({
      state: "succeeded",
      connector_called: true,
      receipt: {
        state: "succeeded",
        execution_code: "ok",
        verification: "verified",
        verification_method: "create_response",
        remote_content_digest: draft.payload_digest,
      },
    });
    expect(connector.createCount).toBe(1);
    expect(connector.queried).toEqual([]);

    const list = service.list(TEST_ACTOR);
    expect(list).toHaveLength(1);
    expect(JSON.stringify(list)).not.toContain(RECIPIENT);
    expect(JSON.stringify(list)).not.toContain(SUBJECT);
    expect(JSON.stringify(list)).not.toContain(BODY);
    expect(JSON.stringify(list)).not.toContain("remote_draft_");
    expect(h.logLines.join("\n")).not.toContain(RECIPIENT);
    expect(h.logLines.join("\n")).not.toContain(SUBJECT);
    expect(h.logLines.join("\n")).not.toContain(BODY);

    await expectCode(
      () =>
        service.dispatch(TEST_ACTOR, {
          plan_id: approval.plan_id,
          expected_revision: approval.plan_revision,
          approval_id: approval.approval_id,
          nonce: plan.approval_nonce,
        }),
      "revision_conflict",
    );
    expect(connector.createCount).toBe(1);
  });

  it("草稿修订、丢弃、错误口令与缺少能力都在连接器调用前失败", async () => {
    const h = harness();
    const { draft, connector, service } = setup(h);
    const plan = prepared(service, draft.draft_id);

    h.actionCenter.drafts.revise(TEST_ACTOR, {
      draft_id: draft.draft_id,
      expected_revision: draft.revision,
      to: [RECIPIENT],
      subject: SUBJECT,
      body: "Changed before approval.",
      visibility: "private",
    });
    await expectCode(
      () =>
        service.approve(TEST_ACTOR, {
          plan_id: plan.preview.plan_id,
          expected_revision: plan.preview.revision,
          nonce: plan.approval_nonce,
        }),
      "revision_conflict",
    );
    expect(connector.createCount).toBe(0);

    const h2 = harness();
    const missingCapability = setup(h2, { unregisteredConnector: true });
    const missingDraft = localDraft(h2);
    await expectCode(
      () =>
        missingCapability.service.prepare(TEST_ACTOR, {
          local_draft_id: missingDraft.draft_id,
          operation_id: "operation_cloud_create_missing",
          expires_in_ms: 3_600_000,
        }),
      "connector_unavailable",
    );
    expect(missingCapability.connector.createCount).toBe(0);

    const h3 = harness();
    const badNonce = setup(h3);
    const badNoncePlan = prepared(badNonce.service, badNonce.draft.draft_id);
    await expectCode(
      () =>
        badNonce.service.approve(TEST_ACTOR, {
          plan_id: badNoncePlan.preview.plan_id,
          expected_revision: badNoncePlan.preview.revision,
          nonce: "wrong-nonce",
        }),
      "approval_invalidated",
    );
    expect(badNonce.connector.createCount).toBe(0);

    const h4 = harness();
    const discarded = setup(h4);
    const discardedPlan = prepared(
      discarded.service,
      discarded.draft.draft_id,
    );
    h4.actionCenter.drafts.discard(TEST_ACTOR, {
      draft_id: discarded.draft.draft_id,
      expected_revision: discarded.draft.revision,
    });
    await expectCode(
      () =>
        discarded.service.approve(TEST_ACTOR, {
          plan_id: discardedPlan.preview.plan_id,
          expected_revision: discardedPlan.preview.revision,
          nonce: discardedPlan.approval_nonce,
        }),
      "revision_conflict",
    );
    expect(discarded.connector.createCount).toBe(0);
  });

  it("明确拒绝落为 failed；响应丢失后只查询，匹配摘要转为 succeeded", async () => {
    const rejectedHarness = harness();
    const rejected = setup(rejectedHarness, { steps: [{ kind: "rejected" }] });
    const rejectedPlan = approved(
      rejected.service,
      rejected.draft.draft_id,
    );
    const rejectedResult = await rejected.service.dispatch(TEST_ACTOR, {
      plan_id: rejectedPlan.approval.plan_id,
      expected_revision: rejectedPlan.approval.plan_revision,
      approval_id: rejectedPlan.approval.approval_id,
      nonce: rejectedPlan.plan.approval_nonce,
    });
    expect(rejectedResult).toMatchObject({
      state: "failed",
      connector_called: true,
      receipt: {
        state: "failed",
        execution_code: "connector_unavailable",
        verification: "unverified",
      },
    });
    expect(rejected.connector.createCount).toBe(1);
    expect(rejected.connector.queryCount).toBe(0);
    const replacement = rejected.service.prepare(TEST_ACTOR, {
      local_draft_id: rejected.draft.draft_id,
      operation_id: "operation_cloud_create_after_rejection",
      expires_in_ms: 60_000,
    });
    expect(replacement.preview.plan_id).not.toBe(rejectedPlan.approval.plan_id);
    expect(replacement.preview.state).toBe("awaiting_approval");

    const lostHarness = harness();
    const lost = setup(lostHarness, {
      steps: [{ kind: "response_lost" }],
    });
    const lostPlan = approved(lost.service, lost.draft.draft_id);
    const unknown = await lost.service.dispatch(TEST_ACTOR, {
      plan_id: lostPlan.approval.plan_id,
      expected_revision: lostPlan.approval.plan_revision,
      approval_id: lostPlan.approval.approval_id,
      nonce: lostPlan.plan.approval_nonce,
    });
    expect(unknown).toMatchObject({
      state: "unknown",
      receipt: {
        state: "unknown",
        verification: "unverified",
      },
    });
    expect(lost.connector.createCount).toBe(1);

    const reconciled = await lost.service.reconcile(TEST_ACTOR, {
      plan_id: lostPlan.approval.plan_id,
    });
    expect(reconciled).toMatchObject({
      state: "succeeded",
      receipt: {
        state: "succeeded",
        execution_code: "ok",
        verification: "verified",
        remote_content_digest: lost.draft.payload_digest,
      },
    });
    expect(lost.connector.createCount).toBe(1);
    expect(lost.connector.queryCount).toBe(1);

    await expectCode(
      () =>
        lost.service.dispatch(TEST_ACTOR, {
          plan_id: lostPlan.approval.plan_id,
          expected_revision: lostPlan.approval.plan_revision,
          approval_id: lostPlan.approval.approval_id,
          nonce: lostPlan.plan.approval_nonce,
        }),
      "revision_conflict",
    );
    expect(lost.connector.createCount).toBe(1);
  });

  it("同一草稿的两个已批准计划并发时只创建一次，新请求重启后恢复原计划", async () => {
    const h = harness();
    const { draft, connector, service } = setup(h, { steps: [{ kind: "response_lost" }] });
    const commands = ["first", "second"].map((suffix) => {
      const { preview, approval_nonce: nonce } = service.prepare(TEST_ACTOR, {
        local_draft_id: draft.draft_id,
        operation_id: `operation_cloud_create_${suffix}`,
        expires_in_ms: 60_000,
      });
      const approval = service.approve(TEST_ACTOR, {
        plan_id: preview.plan_id, expected_revision: preview.revision, nonce,
      });
      return {
        plan_id: approval.plan_id, expected_revision: approval.plan_revision,
        approval_id: approval.approval_id, nonce,
      };
    });
    const outcomes = await Promise.allSettled(commands.map((command) => service.dispatch(TEST_ACTOR, command)));
    const resolved = outcomes.find((result) => result.status === "fulfilled");
    const rejected = outcomes.find((result) => result.status === "rejected");
    expect(resolved?.value.state).toBe("unknown");
    expect(rejected?.reason).toMatchObject({ code: "action_already_dispatched" });
    expect(connector.createCount).toBe(1);

    h.actionCenter.drafts.revise(TEST_ACTOR, {
      draft_id: draft.draft_id, expected_revision: draft.revision,
      to: [RECIPIENT], subject: SUBJECT, body: "Edited after the first attempt.", visibility: "private",
    });
    h.reopen();
    const reopened = new CloudDraftCreateService({
      deps: h.deps, connector, sourceConnectorId: "fake-email",
      registry: new ConnectorRegistry([FAKE_CLOUD_DRAFT_MANIFEST]), lock: new KeyedLock(),
    });
    const restored = reopened.prepare(TEST_ACTOR, {
      local_draft_id: draft.draft_id,
      operation_id: "operation_cloud_create_after_restart",
      expires_in_ms: 60_000,
    });
    expect(restored.preview).toMatchObject({
      plan_id: resolved?.value.plan_id, state: "unknown", local_revision: draft.revision,
      payload: { body: BODY },
    });
    expect(reopened.list(TEST_ACTOR)).toHaveLength(2);
    expect(connector.createCount).toBe(1);
    expect(connector.queryCount).toBe(0);
  });

  it("核对已确认副本的变化与缺失，重启保留观察结果和原创建回执", async () => {
    const h = harness();
    const { draft, connector, service } = setup(h);
    const { plan, approval } = approved(service, draft.draft_id);
    const reference = { plan_id: approval.plan_id };
    await expectCode(() => service.observe(TEST_ACTOR, reference), "precondition_failed");
    expect(connector.read).toHaveLength(0);
    const { receipt } = await service.dispatch(TEST_ACTOR, {
      ...reference, expected_revision: approval.plan_revision,
      approval_id: approval.approval_id, nonce: plan.approval_nonce,
    });
    expect(receipt).toMatchObject({ state: "succeeded", verification: "verified" });
    expect(await service.observe(TEST_ACTOR, reference)).toMatchObject({ state: "unchanged" });
    expect(connector.read[0]).toEqual({
      account_id: ACCOUNT_ID, remote_draft_id: "remote_draft_operation_cloud_create_0001",
    });
    connector.queueDraftRead({ kind: "found", remote_content_digest: REMOTE_DIGEST });
    const drift = await service.observe(TEST_ACTOR, reference);
    expect(drift.state).toBe("changed");
    h.reopen();
    const persisted = () => h.store.read((tx) => tx.findCloudDraftCreatePlan(approval.plan_id));
    expect(persisted()).toMatchObject({ state: "succeeded", remote_observation: drift });
    expect(persisted()?.receipt).toEqual(receipt);
    const reopened = new CloudDraftCreateService({
      deps: h.deps, connector, sourceConnectorId: "fake-email",
      registry: new ConnectorRegistry([FAKE_CLOUD_DRAFT_MANIFEST]), lock: new KeyedLock(),
    });
    connector.queueDraftRead({ kind: "not_found" });
    expect(await reopened.observe(TEST_ACTOR, reference)).toMatchObject({ state: "not_found" });
    connector.queueDraftRead({ kind: "failed" });
    expect(await reopened.observe(TEST_ACTOR, reference)).toMatchObject({ state: "unavailable" });
    expect(persisted()?.receipt).toEqual(receipt);
    expect(connector.createCount).toBe(1);
    expect(connector.queryCount).toBe(0);
    expect(connector.read).toHaveLength(4);
  });

  it("核对当前副本前校验原主体、独立读取能力和账户状态", async () => {
    const h = harness();
    const { draft, connector, service } = setup(h);
    const { plan, approval } = approved(service, draft.draft_id);
    const reference = { plan_id: approval.plan_id };
    await service.dispatch(TEST_ACTOR, {
      ...reference, expected_revision: approval.plan_revision,
      approval_id: approval.approval_id, nonce: plan.approval_nonce,
    });
    await expectCode(() => service.observe({ ...TEST_ACTOR, actor_id: "other-actor" }, reference), "actor_mismatch");
    const writeOnly = new CloudDraftCreateService({
      deps: h.deps, connector, sourceConnectorId: "fake-email",
      registry: new ConnectorRegistry([{ ...FAKE_CLOUD_DRAFT_MANIFEST, capabilities: ["cloud_draft.create"] }]),
      lock: new KeyedLock(),
    });
    await expectCode(() => writeOnly.observe(TEST_ACTOR, reference), "forbidden");
    h.actionCenter.accounts.revoke(TEST_ACTOR, { account_id: ACCOUNT_ID, expected_revision: 1 });
    await expectCode(() => service.observe(TEST_ACTOR, reference), "account_revoked");
    expect(connector.read).toHaveLength(0);
  });

  it("查询未找到、查询不可用或摘要不一致保持 unknown，重复核对不重发", async () => {
    const h = harness();
    const notFound = setup(h, {
      steps: [{ kind: "response_lost" }],
      querySteps: [{ kind: "not_found" }],
    });
    const notFoundPlan = approved(
      notFound.service,
      notFound.draft.draft_id,
    );
    await notFound.service.dispatch(TEST_ACTOR, {
      plan_id: notFoundPlan.approval.plan_id,
      expected_revision: notFoundPlan.approval.plan_revision,
      approval_id: notFoundPlan.approval.approval_id,
      nonce: notFoundPlan.plan.approval_nonce,
    });
    expect(
      await notFound.service.reconcile(TEST_ACTOR, {
        plan_id: notFoundPlan.approval.plan_id,
      }),
    ).toMatchObject({
      state: "unknown",
      receipt: {
        state: "unknown",
        execution_code: "connector_unavailable",
        verification: "unverified",
      },
    });
    expect(notFound.connector.createCount).toBe(1);
    expect(notFound.connector.queryCount).toBe(1);

    const h2 = harness();
    const mismatch = setup(h2, {
      steps: [{ kind: "response_lost" }],
      querySteps: [
        { kind: "found", remote_content_digest: REMOTE_DIGEST },
      ],
    });
    const mismatchPlan = approved(mismatch.service, mismatch.draft.draft_id);
    await mismatch.service.dispatch(TEST_ACTOR, {
      plan_id: mismatchPlan.approval.plan_id,
      expected_revision: mismatchPlan.approval.plan_revision,
      approval_id: mismatchPlan.approval.approval_id,
      nonce: mismatchPlan.plan.approval_nonce,
    });
    expect(
      await mismatch.service.reconcile(TEST_ACTOR, {
        plan_id: mismatchPlan.approval.plan_id,
      }),
    ).toMatchObject({
      state: "unknown",
      receipt: {
        state: "unknown",
        execution_code: "verification_mismatch",
        verification: "mismatch",
      },
    });
    expect(mismatch.connector.createCount).toBe(1);
    expect(mismatch.connector.queryCount).toBe(1);

    const h3 = harness();
    const unavailable = setup(h3, {
      steps: [{ kind: "response_lost" }],
      querySteps: [{ kind: "failed" }],
    });
    const unavailablePlan = approved(
      unavailable.service,
      unavailable.draft.draft_id,
    );
    await unavailable.service.dispatch(TEST_ACTOR, {
      plan_id: unavailablePlan.approval.plan_id,
      expected_revision: unavailablePlan.approval.plan_revision,
      approval_id: unavailablePlan.approval.approval_id,
      nonce: unavailablePlan.plan.approval_nonce,
    });
    expect(
      await unavailable.service.reconcile(TEST_ACTOR, {
        plan_id: unavailablePlan.approval.plan_id,
      }),
    ).toMatchObject({
      state: "unknown",
      receipt: {
        state: "unknown",
        execution_code: "verification_unavailable",
        verification: "unverified",
      },
    });
    expect(unavailable.connector.createCount).toBe(1);
    expect(unavailable.connector.queryCount).toBe(1);
  });

  it("连接器不声明回执查询时 unknown 保持原回执且零查询", async () => {
    const h = harness();
    const noQuery = setup(h, {
      steps: [{ kind: "response_lost" }],
      receiptQuery: false,
    });
    const plan = approved(noQuery.service, noQuery.draft.draft_id);
    await noQuery.service.dispatch(TEST_ACTOR, {
      plan_id: plan.approval.plan_id,
      expected_revision: plan.approval.plan_revision,
      approval_id: plan.approval.approval_id,
      nonce: plan.plan.approval_nonce,
    });
    const reconciled = await noQuery.service.reconcile(TEST_ACTOR, {
      plan_id: plan.approval.plan_id,
    });
    expect(reconciled).toMatchObject({
      state: "unknown",
      receipt: { state: "unknown", verification: "unverified" },
    });
    expect(noQuery.connector.createCount).toBe(1);
    expect(noQuery.connector.queryCount).toBe(0);
  });

  it("计划、批准、意图与回执跨重启保留，列表只返回安全摘要", async () => {
    const h = harness();
    const { draft, connector, service } = setup(h, {
      steps: [{ kind: "response_lost" }],
    });
    const plan = approved(service, draft.draft_id);
    await service.dispatch(TEST_ACTOR, {
      plan_id: plan.approval.plan_id,
      expected_revision: plan.approval.plan_revision,
      approval_id: plan.approval.approval_id,
      nonce: plan.plan.approval_nonce,
    });
    expect(connector.createCount).toBe(1);

    h.reopen();
    const reopened = new CloudDraftCreateService({
      deps: h.deps,
      connector,
      sourceConnectorId: "fake-email",
      registry: new ConnectorRegistry([FAKE_CLOUD_DRAFT_MANIFEST]),
      lock: new KeyedLock(),
    });
    const stored = h.store.read((tx) =>
      tx.findCloudDraftCreatePlan(makePlanId(plan.approval.plan_id)),
    );
    expect(stored).toMatchObject({
      state: "unknown",
      approval: { state: "consumed" },
      intent: { operation_id: "operation_cloud_create_0001" },
      receipt: { state: "unknown" },
    });
    expect(reopened.list(TEST_ACTOR)).toMatchObject([
      {
        plan_id: plan.approval.plan_id,
        state: "unknown",
        local_draft_id: draft.draft_id,
      },
    ]);
    expect(JSON.stringify(reopened.list(TEST_ACTOR))).not.toContain(RECIPIENT);
    expect(JSON.stringify(reopened.list(TEST_ACTOR))).not.toContain(SUBJECT);
    expect(JSON.stringify(reopened.list(TEST_ACTOR))).not.toContain(BODY);
    expect(connector.createCount).toBe(1);
  });

  it("重启只剩派发意图时只核对，两个并发核对不重复查询已确认结果", async () => {
    const h = harness();
    const { draft, connector, service } = setup(h);
    const { plan, approval } = approved(service, draft.draft_id);
    const create = connector.create.bind(connector);
    const createSpy = vi.spyOn(connector, "create").mockImplementation(async (request) => {
      const result = await create(request);
      vi.spyOn(h.store, "transaction").mockImplementationOnce(() => {
        throw new AppError("internal_error", "synthetic interruption before receipt commit");
      });
      return result;
    });
    await expectCode(() => service.dispatch(TEST_ACTOR, {
      plan_id: approval.plan_id,
      expected_revision: approval.plan_revision,
      approval_id: approval.approval_id,
      nonce: plan.approval_nonce,
    }), "internal_error");
    createSpy.mockRestore();
    vi.mocked(h.store.transaction).mockRestore();
    expect(h.store.read((tx) => tx.findCloudDraftCreatePlan(approval.plan_id))).toMatchObject({
      state: "dispatch_intent",
      approval: { state: "consumed" },
    });
    h.reopen();
    const reopened = new CloudDraftCreateService({
      deps: h.deps, connector, sourceConnectorId: "fake-email",
      registry: new ConnectorRegistry([FAKE_CLOUD_DRAFT_MANIFEST]), lock: new KeyedLock(),
    });
    const results = await Promise.all([
      reopened.reconcile(TEST_ACTOR, { plan_id: approval.plan_id }),
      reopened.reconcile(TEST_ACTOR, { plan_id: approval.plan_id }),
    ]);
    for (const result of results) {
      expect(result).toMatchObject({
        state: "succeeded", receipt: { verification: "verified", verification_method: "api_query" },
      });
    }
    expect(connector.createCount).toBe(1);
    expect(connector.queryCount).toBe(1);
  });

  it("另一台已配对手机不能读写计划，草稿修订使原批准不能派发", async () => {
    const h = harness();
    const { draft, connector, service } = setup(h);
    const workbench = h.workbench.workbench;
    workbench.openSession(TEST_ACTOR, { code: TEST_UNLOCK_CODE });
    const pair = (nodeId: string) => {
      const pairing = workbench.beginDevicePairing(TEST_ACTOR, { label: nodeId });
      const device = workbench.completeTailscalePairing(TEST_ACTOR, {
        pairing_id: pairing.pairing_id, code: pairing.pairing_code, node_id: nodeId,
      }, { node_id: nodeId, user_id: "7201" });
      return pairedDeviceActor(device.device_id);
    };
    const owner = pair("cloud-draft-owner");
    const other = pair("cloud-draft-other");
    const { preview } = service.prepare(owner, {
      local_draft_id: draft.draft_id, expires_in_ms: 60_000,
    });
    const reference = { plan_id: preview.plan_id };
    await expectCode(() => service.getForDevice(other, reference), "actor_mismatch");
    await expectCode(() => service.approveForDevice(other, {
      ...reference, expected_revision: preview.revision,
    }), "actor_mismatch");
    const approval = service.approveForDevice(owner, {
      ...reference, expected_revision: preview.revision,
    });
    const input = {
      ...reference, expected_revision: approval.plan_revision, approval_id: approval.approval_id,
    };
    await expectCode(() => service.dispatchForDevice(other, input), "actor_mismatch");
    await expectCode(() => service.reconcile(other, reference), "actor_mismatch");
    h.actionCenter.drafts.revise(TEST_ACTOR, {
      draft_id: draft.draft_id, expected_revision: draft.revision,
      to: [RECIPIENT], subject: SUBJECT, body: "Revised synthetic body.",
      visibility: "private",
    });
    expect(service.getForDevice(owner, reference)).toMatchObject({ draft_changed: true });
    expect(service.getForDevice(owner, reference).next_action).toBeUndefined();
    await expectCode(() => service.dispatchForDevice(owner, input), "revision_conflict");
    expect(connector.createCount).toBe(0);
    expect(connector.queryCount).toBe(0);
  });

  it("只有原批准操作者可以核对未知结果", async () => {
    const h = harness();
    const { draft, connector, service } = setup(h, {
      steps: [{ kind: "response_lost" }],
    });
    const plan = approved(service, draft.draft_id);
    const otherActor = {
      actor_id: "other-local-workbench",
      surface: "local_workbench" as const,
      verified: true as const,
    };
    expect(service.list(otherActor)).toEqual([]);
    await expectCode(
      () =>
        service.approve(otherActor, {
          plan_id: plan.approval.plan_id,
          expected_revision: plan.approval.plan_revision - 1,
          nonce: plan.plan.approval_nonce,
        }),
      "actor_mismatch",
    );
    await expectCode(
      () =>
        service.dispatch(otherActor, {
          plan_id: plan.approval.plan_id,
          expected_revision: plan.approval.plan_revision,
          approval_id: plan.approval.approval_id,
          nonce: plan.plan.approval_nonce,
        }),
      "actor_mismatch",
    );
    await service.dispatch(TEST_ACTOR, {
      plan_id: plan.approval.plan_id,
      expected_revision: plan.approval.plan_revision,
      approval_id: plan.approval.approval_id,
      nonce: plan.plan.approval_nonce,
    });

    await expectCode(
      () =>
        service.reconcile(
          otherActor,
          { plan_id: plan.approval.plan_id },
        ),
      "actor_mismatch",
    );
    expect(connector.createCount).toBe(1);
    expect(connector.queryCount).toBe(0);
  });
});
