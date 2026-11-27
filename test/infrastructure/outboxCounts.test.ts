/**
 * AUDIT-56：通知队列真实计数。
 *
 * 列表接口对上限有硬截断（100 条），soak 健康/收尾报告若用
 * `list(...).length` 会在积压超过上限时严重少报；这里验证按状态计数
 * 与整表计数都返回真实总数，且不改变列表接口自身的截断语义。
 *
 * 只用临时数据根与合成载荷。
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { DeliveryRecord, NotificationOutboxEntry } from "../../src/contracts/action.js";
import { makeDeliveryId, makeOutboxId } from "../../src/contracts/ids.js";
import { openPrivateDomainStore } from "../../src/infrastructure/sqlite/domainStore.js";
import { JsonLineSafeLogger } from "../../src/ports/logger.js";

const NOW = "2026-11-18T00:00:00.000Z";
const OVER_LIMIT = 150;
const roots: string[] = [];
const stores: ReturnType<typeof openPrivateDomainStore>[] = [];

afterEach(() => {
  while (stores.length > 0) {
    stores.pop()?.close();
  }
  while (roots.length > 0) {
    rmSync(roots.pop() as string, { recursive: true, force: true });
  }
});

function openStore() {
  const root = mkdtempSync(join(tmpdir(), "pi-audit56-"));
  roots.push(root);
  const logger = new JsonLineSafeLogger({ sink: () => {} });
  const store = openPrivateDomainStore({
    dataRoot: root,
    clock: { now: () => NOW },
    logger,
  });
  stores.push(store);
  return store;
}

function seed(
  store: ReturnType<typeof openStore>,
  index: number,
  state: NotificationOutboxEntry["state"],
): void {
  const delivery: DeliveryRecord = {
    delivery_id: makeDeliveryId(`delivery_${String(index).padStart(6, "0")}`),
    source_kind: "system",
    source_id: `synthetic-${index}`,
    source_revision: 1,
    recipient: "local_workbench",
    template_id: "inbound_failure",
    safe_args: {
      failure_state: "dead_letter",
      dead_letter_count: index,
      needs_attention: true,
    },
    state: "pending",
    attempts: 0,
    expires_at: "2026-11-19T00:00:00.000Z",
    created_at: NOW,
    updated_at: NOW,
  };
  const entry: NotificationOutboxEntry = {
    outbox_id: makeOutboxId(`outbox_${String(index).padStart(6, "0")}`),
    delivery_id: delivery.delivery_id,
    source_kind: "system",
    source_id: delivery.source_id,
    source_revision: 1,
    recipient: "local_workbench",
    template_id: "inbound_failure",
    safe_args: delivery.safe_args,
    state,
    control_persisted_at: NOW,
    expires_at: delivery.expires_at,
    created_at: NOW,
  };
  store.transaction((tx) => {
    tx.insertDelivery(delivery);
    tx.insertOutbox(entry);
  });
}

describe("AUDIT-56 通知队列真实计数", () => {
  it("超过列表上限时按状态计数仍返回真实总数", () => {
    const store = openStore();
    for (let index = 1; index <= OVER_LIMIT; index += 1) {
      seed(store, index, index % 10 === 0 ? "relayed" : "pending");
    }

    const pending = store.read((tx) => tx.countOutboxByState("pending"));
    const relayed = store.read((tx) => tx.countOutboxByState("relayed"));
    const abandoned = store.read((tx) => tx.countOutboxByState("abandoned"));

    expect(pending).toBe(OVER_LIMIT - OVER_LIMIT / 10);
    expect(relayed).toBe(OVER_LIMIT / 10);
    expect(abandoned).toBe(0);
    // 对照：列表接口仍按上限截断，正是旧报告少报的原因。
    expect(store.read((tx) => tx.listPendingOutbox(10_000)).length).toBe(100);
    expect(store.read((tx) => tx.countOutbox())).toBe(OVER_LIMIT);
  });

  it("空队列各状态计数为 0", () => {
    const store = openStore();
    expect(store.read((tx) => tx.countOutboxByState("pending"))).toBe(0);
    expect(store.read((tx) => tx.countOutboxByState("relayed"))).toBe(0);
    expect(store.read((tx) => tx.countOutboxByState("abandoned"))).toBe(0);
  });
});
