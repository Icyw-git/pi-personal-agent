/**
 * NEXT-11 切片 4 L0：合成入站消息源 → 观察轮询 → 私密 Inbox。
 *
 * 覆盖同一会话新版本复用收集项、游标翻页与空页不重扫、重启后重投去重、
 * 同事件异载荷死信跳过、合成来源输入校验、绑定白名单失败关闭，以及
 * “来源只读、零发送/零计划/零批准/零派发”的隐私与权限边界。
 * 全部使用合成消息、临时数据根与内存来源；不连接真实平台。
 */

import { afterEach, describe, expect, it } from "vitest";
import type { ConnectorManifest } from "../../src/contracts/connector.js";
import { AppError } from "../../src/contracts/errors.js";
import type { ObservationEnvelope } from "../../src/contracts/observation.js";
import { ConnectorRegistry } from "../../src/application/connectorRegistry.js";
import type { ObservationIngestService } from "../../src/application/observationIngestService.js";
import type { ObservationPollingService } from "../../src/application/observationPollingService.js";
import {
  createObservationIngestService,
  createObservationPollingService,
} from "../../src/application/services.js";
import { FAKE_EMAIL_MANIFEST } from "../../src/adapters/fake/fakeEmailConnector.js";
import { FAKE_SOCIAL_MANIFEST } from "../../src/adapters/fake/fakeSocialReactConnector.js";
import {
  FAKE_MESSAGE_INBOUND_MANIFEST,
  FakeMessageInboundSource,
  fakeMessageInboundBinding,
  type FakeMessageInboundInput,
} from "../../src/adapters/fake/fakeMessageInboundSource.js";
import { createHarness, type Harness } from "../support/harness.js";

const BINDING = fakeMessageInboundBinding({
  binding_id: "binding_synthetic_message_inbound",
  scope_id: "account_synthetic_message",
});

const BODY_CANARY = "合成入站消息：周一实验报告的最新要求。";
const BODY_CANARY_2 = "合成入站消息：同一会话的更新要求。";
const BODY_CANARY_3 = "合成入站消息：另一会话的内容。";
const OBSERVED_AT = "2026-11-16T00:00:00.000Z";

const harnesses: Harness[] = [];

function harness(): Harness {
  const created = createHarness({
    registry: new ConnectorRegistry([
      FAKE_EMAIL_MANIFEST,
      FAKE_SOCIAL_MANIFEST,
      FAKE_MESSAGE_INBOUND_MANIFEST,
    ]),
  });
  harnesses.push(created);
  return created;
}

afterEach(() => {
  while (harnesses.length > 0) {
    harnesses.pop()?.cleanup();
  }
});

function message(
  overrides: Partial<FakeMessageInboundInput> = {},
): FakeMessageInboundInput {
  return {
    message_id: overrides.message_id ?? "synthetic_message_0001",
    conversation_id: overrides.conversation_id ?? "synthetic_conversation_a",
    conversation_revision: overrides.conversation_revision ?? 1,
    received_at: overrides.received_at ?? OBSERVED_AT,
    body: overrides.body ?? BODY_CANARY,
  };
}

function inbound(
  h: Harness,
  source: FakeMessageInboundSource,
  options: {
    readonly maxItemsPerPoll?: number;
  } = {},
): { readonly service: ObservationPollingService; readonly ingest: ObservationIngestService } {
  const ingest = createObservationIngestService(h.deps, h.registry, [BINDING]);
  const service = createObservationPollingService(
    h.deps,
    ingest,
    [{ binding_id: BINDING.binding_id, poller: source }],
    {
      ...(options.maxItemsPerPoll === undefined
        ? {}
        : { maxItemsPerPoll: options.maxItemsPerPoll }),
    },
  );
  return { service, ingest };
}

function counts(h: Harness): {
  readonly inbox: number;
  readonly receipts: number;
  readonly objects: number;
  readonly commitments: number;
  readonly approvals: number;
  readonly plans: number;
  readonly message_plans: number;
  readonly message_dispatches: number;
  readonly outbox: number;
  readonly deliveries: number;
} {
  return h.store.read((tx) => ({
    inbox: tx.countInboxItems(),
    receipts: tx.countObservationReceipts(),
    objects: tx.countObjects(),
    commitments: tx.countCommitments(),
    approvals: tx.countApprovals(),
    plans: tx.countActionPlans(),
    message_plans: tx.countMessageSendPlans(),
    message_dispatches: tx.countMessageSendDispatches(),
    outbox: tx.countOutbox(),
    deliveries: tx.countDeliveries(),
  }));
}

function activityCodes(h: Harness, code: string): number {
  return h.store
    .read((tx) => tx.listActivity(200))
    .filter((record) => record.event_code === code).length;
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

async function expectAsyncCode(
  action: () => Promise<unknown>,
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

describe("NEXT-11 切片 4 合成入站消息源", () => {
  it("同一会话的新消息复用收集项并推进 revision，零业务写与零外部调用", async () => {
    const h = harness();
    const source = new FakeMessageInboundSource([
      message({ message_id: "synthetic_message_0001", body: BODY_CANARY }),
      message({
        message_id: "synthetic_message_0002",
        conversation_revision: 2,
        body: BODY_CANARY_2,
      }),
      message({
        message_id: "synthetic_message_0003",
        conversation_id: "synthetic_conversation_b",
        body: BODY_CANARY_3,
      }),
    ]);
    const { service } = inbound(h, source, { maxItemsPerPoll: 10 });

    const summary = await service.pollOnce(BINDING.binding_id);
    expect(summary).toEqual({
      binding_id: BINDING.binding_id,
      polled: 3,
      accepted: 3,
      duplicates: 0,
      stop_reason: "completed",
    });
    expect(JSON.stringify(summary)).not.toContain(BODY_CANARY);

    expect(counts(h)).toEqual({
      inbox: 2,
      receipts: 3,
      objects: 2,
      commitments: 0,
      approvals: 0,
      plans: 0,
      message_plans: 0,
      message_dispatches: 0,
      outbox: 0,
      deliveries: 0,
    });
    expect(activityCodes(h, "inbox.received")).toBe(2);
    expect(activityCodes(h, "inbox.updated")).toBe(1);

    const items = h.store.read((tx) => tx.listInboxItems());
    const updated = items.find(
      (item) => item.source.source_id === "synthetic_conversation_a",
    );
    const other = items.find(
      (item) => item.source.source_id === "synthetic_conversation_b",
    );
    expect(updated).toMatchObject({
      revision: 2,
      content_revision: 2,
      state: "received",
      account_id: BINDING.scope_id,
    });
    expect(other).toMatchObject({ revision: 1, content_revision: 1 });
    expect(
      updated === undefined
        ? undefined
        : h.store.read((tx) => tx.getObject(updated.content_ref).content),
    ).toBe(BODY_CANARY_2);
    expect(
      other === undefined
        ? undefined
        : h.store.read((tx) => tx.getObject(other.content_ref).content),
    ).toBe(BODY_CANARY_3);

    // 入站正文与事件标识不进入日志，也不触发任何出站或业务台账。
    const logs = h.logLines.join("\n");
    for (const canary of [BODY_CANARY, BODY_CANARY_2, BODY_CANARY_3]) {
      expect(logs).not.toContain(canary);
    }
    expect(h.connector.sent).toHaveLength(0);
    expect(h.connector.queries).toHaveLength(0);
    expect(h.socialConnector.reactCount).toBe(0);
  });

  it("按游标有界翻页，空页保留游标而不整源重扫", async () => {
    const h = harness();
    const source = new FakeMessageInboundSource([
      message({ message_id: "synthetic_message_0001", body: BODY_CANARY }),
      message({
        message_id: "synthetic_message_0002",
        conversation_revision: 2,
        body: BODY_CANARY_2,
      }),
      message({
        message_id: "synthetic_message_0003",
        conversation_id: "synthetic_conversation_b",
        body: BODY_CANARY_3,
      }),
    ]);
    const { service } = inbound(h, source, { maxItemsPerPoll: 2 });

    expect(await service.pollOnce(BINDING.binding_id)).toMatchObject({
      polled: 2,
      accepted: 2,
    });
    expect(await service.pollOnce(BINDING.binding_id)).toMatchObject({
      polled: 1,
      accepted: 1,
    });
    expect(await service.pollOnce(BINDING.binding_id)).toMatchObject({
      polled: 0,
      accepted: 0,
      duplicates: 0,
      stop_reason: "completed",
    });
    expect(await service.pollOnce(BINDING.binding_id)).toMatchObject({
      polled: 0,
      accepted: 0,
    });

    expect(source.requests.map((request) => request.cursor)).toEqual([
      undefined,
      "2",
      "3",
      "3",
    ]);
    expect(source.requests.every((request) => request.max_items === 2)).toBe(true);
    expect(counts(h)).toMatchObject({ inbox: 2, receipts: 3, objects: 2 });
  });

  it("重启后从开头重读，已受理事件返回 duplicate 且不新增行", async () => {
    const h = harness();
    const source = new FakeMessageInboundSource([
      message({ message_id: "synthetic_message_0001", body: BODY_CANARY }),
      message({
        message_id: "synthetic_message_0002",
        conversation_id: "synthetic_conversation_b",
        body: BODY_CANARY_3,
      }),
    ]);
    const first = inbound(h, source, { maxItemsPerPoll: 10 });
    expect(await first.service.pollOnce(BINDING.binding_id)).toMatchObject({
      accepted: 2,
    });
    const before = counts(h);

    h.reopen();
    const restarted = inbound(h, source, { maxItemsPerPoll: 10 });
    expect(await restarted.service.pollOnce(BINDING.binding_id)).toMatchObject({
      polled: 2,
      accepted: 0,
      duplicates: 2,
      stop_reason: "completed",
    });

    expect(counts(h)).toEqual(before);
    expect(activityCodes(h, "inbox.received")).toBe(2);
    expect(activityCodes(h, "inbox.updated")).toBe(0);
  });

  it("同事件已受理但载荷不同时立即死信，并在后续批次跳过", async () => {
    const h = harness();
    const source = new FakeMessageInboundSource([
      message({
        message_id: "synthetic_message_conflict",
        body: BODY_CANARY_2,
      }),
    ]);
    const { service, ingest } = inbound(h, source, { maxItemsPerPoll: 10 });

    // 先以同一事件键受理另一份正文，模拟上游重用了事件标识。
    ingest.ingest(BINDING.binding_id, {
      event_id: "synthetic_message_conflict",
      event_type: "message.received",
      object_id: "synthetic_conversation_a",
      object_revision: 1,
      observed_at: OBSERVED_AT,
      body: BODY_CANARY,
    } satisfies ObservationEnvelope);

    const failed = await service.pollOnce(BINDING.binding_id);
    expect(failed).toMatchObject({
      polled: 1,
      accepted: 0,
      duplicates: 0,
      stop_reason: "failed",
      failure: {
        index: 0,
        event_id: "synthetic_message_conflict",
        code: "event_id_conflict",
      },
      failure_record: { attempts: 1, state: "dead_letter" },
    });
    expect(counts(h)).toMatchObject({ inbox: 1, receipts: 1, objects: 1 });

    const skipped = await service.pollOnce(BINDING.binding_id);
    expect(skipped).toEqual({
      binding_id: BINDING.binding_id,
      polled: 1,
      accepted: 0,
      duplicates: 0,
      stop_reason: "completed",
      skipped_dead_letter: 1,
    });
    const failures = service.listFailures();
    expect(failures).toHaveLength(1);
    expect(failures[0]).toMatchObject({
      event_id: "synthetic_message_conflict",
      state: "dead_letter",
      attempts: 1,
      code: "event_id_conflict",
    });
    expect(counts(h)).toMatchObject({
      inbox: 1,
      receipts: 1,
      commitments: 0,
      approvals: 0,
      plans: 0,
      message_plans: 0,
      message_dispatches: 0,
    });
    expect(h.connector.sent).toHaveLength(0);
    expect(h.socialConnector.reactCount).toBe(0);
  });

  it("合成来源拒绝重复事件、倒退会话版本与畸形输入", () => {
    const h = harness();
    const source = new FakeMessageInboundSource([
      message({ message_id: "synthetic_message_0001" }),
    ]);

    expectSyncCode(
      () => source.push(message({ message_id: "synthetic_message_0001" })),
      "invalid_request",
    );
    expectSyncCode(
      () =>
        source.push(
          message({
            message_id: "synthetic_message_0002",
            conversation_revision: 1,
          }),
        ),
      "invalid_request",
    );
    expectSyncCode(
      () => source.push(message({ message_id: "" })),
      "invalid_request",
    );
    expectSyncCode(
      () =>
        source.push(
          message({
            message_id: "synthetic_message_0003",
            unexpected: "not-allowed",
          } as unknown as FakeMessageInboundInput),
        ),
      "invalid_request",
    );
    expectSyncCode(
      () => source.poll({ binding_id: BINDING.binding_id, max_items: 0 }),
      "invalid_request",
    );
    expectSyncCode(
      () =>
        source.poll({
          binding_id: BINDING.binding_id,
          cursor: "not-a-cursor",
          max_items: 5,
        }),
      "invalid_request",
    );
    expectSyncCode(
      () => source.poll({ binding_id: BINDING.binding_id, max_items: 51 }),
      "invalid_request",
    );

    expect(source.size).toBe(1);
    expect(counts(h)).toMatchObject({ inbox: 0, receipts: 0, objects: 0 });
  });

  it("绑定白名单与装配失败关闭，且来源只声明 message.read", async () => {
    const h = harness();
    expect(FAKE_MESSAGE_INBOUND_MANIFEST.capabilities).toEqual(["message.read"]);

    const wrongWhitelist: ConnectorManifest = {
      ...FAKE_MESSAGE_INBOUND_MANIFEST,
      connector_id: "fake-message-inbound-wrong-whitelist",
    };
    const wrongRegistry = new ConnectorRegistry([
      FAKE_EMAIL_MANIFEST,
      FAKE_SOCIAL_MANIFEST,
      FAKE_MESSAGE_INBOUND_MANIFEST,
      wrongWhitelist,
    ]);
    const wrongBinding = {
      ...BINDING,
      binding_id: "binding_message_wrong_whitelist",
      connector_id: wrongWhitelist.connector_id,
      event_types: ["mail.received"],
    };
    const wrongIngest = createObservationIngestService(
      h.deps,
      wrongRegistry,
      [wrongBinding],
    );
    const wrongService = createObservationPollingService(
      h.deps,
      wrongIngest,
      [{ binding_id: wrongBinding.binding_id, poller: new FakeMessageInboundSource([message()]) }],
    );
    await expectAsyncCode(
      () => wrongService.pollOnce(wrongBinding.binding_id),
      "forbidden",
    );

    const { service } = inbound(h, new FakeMessageInboundSource([message()]));
    await expectAsyncCode(
      () => service.pollOnce("binding_not_registered"),
      "forbidden",
    );

    const unbound = createObservationPollingService(
      h.deps,
      createObservationIngestService(h.deps, h.registry, [BINDING]),
      [],
    );
    await expectAsyncCode(
      () => unbound.pollOnce(BINDING.binding_id),
      "connector_unavailable",
    );

    expect(counts(h)).toMatchObject({ inbox: 0, receipts: 0, objects: 0 });
  });
});
