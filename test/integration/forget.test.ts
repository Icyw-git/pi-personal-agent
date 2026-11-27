import { afterEach, describe, expect, it } from "vitest";
import { AppError } from "../../src/contracts/errors.js";
import { makeTombstoneId } from "../../src/contracts/ids.js";
import { createHarness, type Harness } from "../support/harness.js";

function expectCode(action: () => unknown, code: string): void {
  try {
    action();
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).code).toBe(code);
    return;
  }
  throw new Error("expected action to fail");
}

function proposePreference(harness: Harness, factId: string, value: string) {
  return harness.services.facts.propose(harness.actor, {
    fact_id: factId,
    kind: "preference",
    value,
    source_trust: "inferred",
    source_revision: 1,
    generation: 1,
    source: { source_id: "model-1", source_kind: "model_inferred" },
  });
}

describe("forget and search", () => {
  let cleanupHarness: Harness | undefined;

  afterEach(() => {
    cleanupHarness?.cleanup();
    cleanupHarness = undefined;
  });

  function newHarness(): Harness {
    const harness = createHarness();
    cleanupHarness = harness;
    return harness;
  }

  it("停止使用事实后旧候选不能写回，搜索也不再收录", () => {
    const harness = newHarness();
    const { facts, forget, search } = harness.services;

    const candidate = proposePreference(harness, "fact_000100", "合成偏好：早起");
    const confirmed = facts.confirm(harness.actor, {
      fact_id: candidate.fact_id,
      expected_revision: candidate.revision,
    });

    const rebuilt = search.rebuild(harness.actor);
    expect(rebuilt.indexed).toBeGreaterThan(0);
    expect(search.search(harness.actor, { query: "早起" })).toHaveLength(1);

    const result = forget.forget(harness.actor, {
      target_kind: "fact",
      target_id: confirmed.fact_id,
      expected_revision: confirmed.revision,
      expected_generation: confirmed.generation,
      mode: "stop_use",
    });
    expect(result.tombstone.target_generation).toBe(confirmed.generation);
    expect(result.tombstone.minimum_source_revision).toBe(2);
    expect(result.deleted_local).toBe(false);

    expectCode(
      () => proposePreference(harness, confirmed.fact_id, "合成偏好：早起"),
      "revision_conflict",
    );

    expect(search.search(harness.actor, { query: "早起" })).toHaveLength(0);

    search.rebuild(harness.actor);
    expect(search.search(harness.actor, { query: "早起" })).toHaveLength(0);

    harness.reopen();
    expectCode(
      () => proposePreference(harness, confirmed.fact_id, "合成偏好：早起"),
      "revision_conflict",
    );
  });

  it("先停止使用再删除本地值不被状态机拒绝", () => {
    const harness = newHarness();
    const { facts, forget } = harness.services;

    const candidate = proposePreference(harness, "fact_000102", "合成偏好：周末跑步");
    const confirmed = facts.confirm(harness.actor, {
      fact_id: candidate.fact_id,
      expected_revision: candidate.revision,
    });

    const stopped = forget.forget(harness.actor, {
      target_kind: "fact",
      target_id: confirmed.fact_id,
      expected_revision: confirmed.revision,
      expected_generation: confirmed.generation,
      mode: "stop_use",
    });
    expect(stopped.deleted_local).toBe(false);

    // 用最新 revision/generation 串联删除：抑制状态保留，值被清除。
    const fact = harness.deps.store.read((tx) =>
      tx.findFact(confirmed.fact_id as never),
    );
    if (fact === undefined) {
      throw new Error("expected fact");
    }
    const deleted = forget.forget(harness.actor, {
      target_kind: "fact",
      target_id: confirmed.fact_id,
      expected_revision: fact.revision,
      expected_generation: fact.generation,
      mode: "delete_local",
    });
    expect(deleted.deleted_local).toBe(true);
    expect(deleted.residues).toEqual(["storage_journal"]);

    // 旧候选仍不可复活。
    expectCode(
      () => proposePreference(harness, confirmed.fact_id, "合成偏好：周末跑步"),
      "revision_conflict",
    );
  });

  it("delete_local 删除事实值与索引，但保留 tombstone", () => {
    const harness = newHarness();
    const { facts, forget } = harness.services;

    const candidate = proposePreference(harness, "fact_000101", "合成偏好：夜间工作");
    const confirmed = facts.confirm(harness.actor, {
      fact_id: candidate.fact_id,
      expected_revision: candidate.revision,
    });

    harness.services.search.rebuild(harness.actor);

    const result = forget.forget(harness.actor, {
      target_kind: "fact",
      target_id: confirmed.fact_id,
      expected_revision: confirmed.revision,
      mode: "delete_local",
    });
    expect(result.deleted_local).toBe(true);
    expect(result.residues).toContain("storage_journal");

    expectCode(
      () =>
        harness?.store.read((tx) => tx.getObject(confirmed.value_ref)),
      "precondition_failed",
    );
    expect(
      harness.store.read((tx) =>
        tx.listTombstonesFor("fact", confirmed.fact_id),
      ),
    ).toHaveLength(1);
    expect(
      harness.store.read((tx) => tx.findFact(confirmed.fact_id))?.state,
    ).toBe("suppressed");
  });

  it("收集项 delete_local 删除正文与请求记录", () => {
    const harness = newHarness();
    const { inbox, forget } = harness.services;

    const captured = inbox.capturePrivate(harness.actor, {
      request_id: "req-forget-1",
      content: "合成输入：待遗忘",
    });

    const result = forget.forget(harness.actor, {
      target_kind: "inbox_item",
      target_id: captured.inbox_item_id,
      expected_revision: captured.revision,
      mode: "delete_local",
    });
    expect(result.deleted_local).toBe(true);

    expect(
      harness.store.read((tx) =>
        tx.findInboxItem(captured.inbox_item_id),
      ),
    ).toBeUndefined();
    expect(
      harness.store.read((tx) => tx.findCaptureRequest("req-forget-1")),
    ).toBeUndefined();
    expectCode(
      () => harness?.store.read((tx) => tx.getObject(captured.content_ref)),
      "precondition_failed",
    );

    const again = inbox.capturePrivate(harness.actor, {
      request_id: "req-forget-1",
      content: "合成输入：重新受理",
    });
    expect(again.inbox_item_id).not.toBe(captured.inbox_item_id);
  });

  it("外部收集项删除后只抑制同一账户的旧来源版本", () => {
    const h = newHarness();
    const { inbox, forget } = h.services;
    const capture = (accountId: string, revision: number, requestId: string) =>
      inbox.captureExternal(h.actor, {
        request_id: requestId,
        account_id: accountId,
        source_id: "synthetic-shared-mail",
        source_kind: "email",
        content_revision: revision,
        content: `合成邮件 ${accountId} v${revision}`,
      });
    const old = capture("account-a", 2, "capture-a-v2");
    forget.forget(h.actor, {
      target_kind: "inbox_item",
      target_id: old.inbox_item_id,
      expected_revision: old.revision,
      mode: "delete_local",
    });

    expectCode(() => capture("account-a", 1, "capture-a-v1"), "revision_conflict");
    expectCode(() => capture("account-a", 2, "capture-a-v2"), "revision_conflict");
    expect(h.store.read((tx) => tx.countObjects())).toBe(0);
    expect(capture("account-b", 2, "capture-b-v2")).toMatchObject({
      account_id: "account-b",
      content_revision: 2,
    });
    const fresh = capture("account-a", 3, "capture-a-v3");
    expect(fresh.inbox_item_id).not.toBe(old.inbox_item_id);
    expect(capture("account-a", 4, "capture-a-v4")).toMatchObject({
      inbox_item_id: fresh.inbox_item_id,
      content_revision: 4,
    });
  });

  it("旧来源墓碑继续抑制低于门槛的重读，且允许受理门槛版本", () => {
    const h = newHarness();
    const sourceId = "synthetic-legacy-mail";
    h.store.transaction((tx) => tx.insertTombstone({
      tombstone_id: makeTombstoneId(h.deps.ids.next("tombstone")),
      target_kind: "source",
      target_id: `\u0000${sourceId}`,
      target_generation: 1,
      minimum_source_revision: 3,
      consent_version: 1,
      mode: "delete_local",
      created_at: h.clock.now(),
    }));
    h.reopen();
    const capture = (accountId: string, revision: number) =>
      h.services.inbox.captureExternal(h.actor, {
        request_id: `legacy-${accountId}-${revision}`,
        account_id: accountId,
        source_id: sourceId,
        source_kind: "email",
        content_revision: revision,
        content: `合成历史来源 ${revision}`,
      });

    expectCode(() => capture("account-a", 2), "revision_conflict");
    expectCode(() => capture("account-b", 2), "revision_conflict");
    expect(h.store.read((tx) => tx.countInboxItems())).toBe(0);
    expect(capture("account-a", 3).content_revision).toBe(3);
  });

  it("收集项 stop_use 归档并移出搜索", () => {
    const harness = newHarness();
    const { inbox, forget, search } = harness.services;

    const captured = inbox.capturePrivate(harness.actor, {
      request_id: "req-forget-2",
      content: "合成输入：归档即可",
    });
    search.rebuild(harness.actor);

    const result = forget.forget(harness.actor, {
      target_kind: "inbox_item",
      target_id: captured.inbox_item_id,
      expected_revision: captured.revision,
      mode: "stop_use",
    });
    expect(result.deleted_local).toBe(false);

    const stored = harness.store.read((tx) => tx.findInboxItem(captured.inbox_item_id));
    expect(stored?.state).toBe("archived");
  });

  it("事务 delete_local 删除关联对象与索引", () => {
    const harness = newHarness();
    const { inbox, commitments, forget, search } = harness.services;

    const captured = inbox.capturePrivate(harness.actor, {
      request_id: "req-forget-3",
      content: "合成事务：待删除\nnext: 下一步",
    });
    const triaged = inbox.triage(harness.actor, {
      inbox_item_id: captured.inbox_item_id,
      expected_revision: captured.revision,
    });
    const candidate = triaged.candidate;
    if (candidate === undefined) {
      throw new Error("missing candidate");
    }
    const confirmed = commitments.confirm(harness.actor, {
      commitment_id: candidate.commitment_id,
      expected_revision: candidate.revision,
    });
    search.rebuild(harness.actor);

    const result = forget.forget(harness.actor, {
      target_kind: "commitment",
      target_id: confirmed.commitment_id,
      expected_revision: confirmed.revision,
      mode: "delete_local",
    });
    expect(result.deleted_local).toBe(true);
    expect(
      harness.store.read((tx) => tx.findCommitment(confirmed.commitment_id)),
    ).toBeUndefined();
    expectCode(
      () => harness?.store.read((tx) => tx.getObject(confirmed.title_ref)),
      "precondition_failed",
    );
    const hits = search.search(harness.actor, { query: "待删除" });
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.every((hit) => hit.entity_kind === "inbox_item")).toBe(true);
  });

  it("R1 拒绝 source/account 遗忘并说明原因", () => {
    const harness = newHarness();
    expectCode(
      () =>
        harness?.services.forget.forget(harness.actor, {
          target_kind: "account",
          target_id: "account-1",
          expected_revision: 1,
          mode: "revoke_connection",
        }),
      "precondition_failed",
    );
    expectCode(
      () =>
        harness?.services.forget.forget(harness.actor, {
          target_kind: "source",
          target_id: "mail-1",
          expected_revision: 1,
          mode: "delete_local",
        }),
      "precondition_failed",
    );
  });

  it("revision 过旧时遗忘被拒绝", () => {
    const harness = newHarness();
    const candidate = proposePreference(harness, "fact_000102", "合成偏好");
    expectCode(
      () =>
        harness?.services.forget.forget(harness.actor, {
          target_kind: "fact",
          target_id: candidate.fact_id,
          expected_revision: 99,
          mode: "stop_use",
        }),
      "revision_conflict",
    );
  });

  it("AUDIT-52：拒绝事实后旧索引不再返回其内容", () => {
    const harness = newHarness();
    const { facts, search } = harness.services;

    const candidate = proposePreference(harness, "fact_000103", "合成偏好：深夜写作");
    search.rebuild(harness.actor);
    expect(search.search(harness.actor, { query: "深夜写作" })).toHaveLength(1);

    const rejected = facts.reject(harness.actor, {
      fact_id: candidate.fact_id,
      expected_revision: candidate.revision,
    });
    expect(rejected.state).toBe("rejected");

    // 同事务内失效索引：不重建也不返回旧正文。
    expect(search.search(harness.actor, { query: "深夜写作" })).toHaveLength(0);
  });
});
