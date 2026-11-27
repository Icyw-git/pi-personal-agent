/**
 * NEXT-05 L0：个人事实与偏好的工作台入口。
 *
 * 覆盖来源/允许用途投影、纠正/停止使用/遗忘三种动作、会话与 CSRF 边界，
 * 以及纠正或抑制后旧后台候选不能复活。全程使用合成事实、临时数据根，
 * 不连接账户、不写入外部系统。
 */

import { afterEach, describe, expect, it } from "vitest";
import type { LocalWorkbenchActor } from "../../src/contracts/common.js";
import { AppError } from "../../src/contracts/errors.js";
import {
  createHarness,
  TEST_UNLOCK_CODE,
  type Harness,
} from "../support/harness.js";

const ACCOUNT_CANARY = "CANARY-NEXT05-ACCOUNT-7d11";
const FACT_CANARY = "CANARY-NEXT05-FACT-3a48";
const CORRECTED_CANARY = "CANARY-NEXT05-CORRECTED-9c62";
const OLD_CANDIDATE = "CANARY-NEXT05-OLD-CANDIDATE-5f30";

const OTHER_ACTOR: LocalWorkbenchActor = {
  actor_id: "test-other-workbench",
  surface: "local_workbench",
  verified: true,
};

const harnesses: Harness[] = [];

function harness(): Harness {
  const created = createHarness();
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
    const appError = error as AppError;
    expect(appError.code).toBe(code);
    return appError;
  }
  throw new Error(`expected ${code}`);
}

function seedFact(h: Harness, value = FACT_CANARY) {
  return h.services.facts.propose(h.actor, {
    kind: "preference",
    value,
    source_trust: "inferred",
    source_revision: 1,
    generation: 1,
    source: {
      source_id: "synthetic-model",
      source_kind: "model_inferred",
      account_id: ACCOUNT_CANARY,
    },
  });
}

function unlock(h: Harness): void {
  h.workbench.workbench.openSession(h.actor, { code: TEST_UNLOCK_CODE });
}

function csrfToken(h: Harness): string {
  unlock(h);
  const page = h.workbench.workbench.getPage(h.actor);
  const match = /name="csrf_token" value="([^"]+)"/u.exec(page.body);
  if (match === null) {
    throw new Error("csrf token missing");
  }
  return match[1] ?? "";
}

describe("工作台事实入口", () => {
  it("快照展示来源与允许用途，不复制账户主体或连接器标识", () => {
    const h = harness();
    const fact = seedFact(h);
    unlock(h);

    const snapshot = h.workbench.workbench.getSnapshot(h.actor);
    const summary = snapshot.context[0];
    expect(summary?.fact_id).toBe(fact.fact_id);
    expect(summary?.generation).toBe(fact.generation);
    expect(summary?.value).toBe(FACT_CANARY);
    expect(summary?.allowed_purposes).toEqual(["context_use", "context_retain"]);
    expect(summary?.sources).toHaveLength(1);
    expect(summary?.sources[0]?.source_id).toBe("synthetic-model");
    expect(summary?.sources[0]?.source_kind).toBe("model_inferred");
    expect(summary?.sources[0]?.source_trust).toBe("inferred");
    expect(summary?.sources[0]?.observed_at).toBe(h.clock.now());
    expect(JSON.stringify(summary)).not.toContain(ACCOUNT_CANARY);

    const page = h.workbench.workbench.getPage(h.actor);
    expect(page.status).toBe(200);
    expect(page.body).toContain("来源");
    expect(page.body).toContain("允许用途");
    expect(page.body).toContain("context_use");
    expect(page.body).toContain('action="/workbench/facts"');
    expect(page.body).toContain("纠正");
    expect(page.body).toContain("停止使用");
    expect(page.body).toContain("遗忘");
    expect(page.body).not.toContain("<script");
    expect(page.body).not.toContain(ACCOUNT_CANARY);
  });

  it("锁定、他人 actor、错误令牌与缺少 generation 都被拒绝", () => {
    const h = harness();
    const fact = seedFact(h);
    const lockedPage = h.workbench.workbench.getPage(h.actor);
    expect(lockedPage.status).toBe(401);
    expect(lockedPage.body).not.toContain("csrf_token");
    expect(lockedPage.body).not.toContain(FACT_CANARY);

    expectCode(
      () =>
        h.workbench.workbench.submitFactAction(h.actor, {
          csrf_token: "x".repeat(43),
          action: "stop_use",
          fact_id: fact.fact_id,
          expected_revision: fact.revision,
          expected_generation: fact.generation,
        }),
      "unauthenticated",
    );

    unlock(h);
    const token = csrfToken(h);
    expectCode(
      () =>
        h.workbench.workbench.submitFactAction(OTHER_ACTOR, {
          csrf_token: token,
          action: "stop_use",
          fact_id: fact.fact_id,
          expected_revision: fact.revision,
          expected_generation: fact.generation,
        }),
      "actor_mismatch",
    );
    expectCode(
      () =>
        h.workbench.workbench.submitFactAction(h.actor, {
          csrf_token: "y".repeat(43),
          action: "stop_use",
          fact_id: fact.fact_id,
          expected_revision: fact.revision,
          expected_generation: fact.generation,
        }),
      "forbidden",
    );
    expectCode(
      () =>
        h.workbench.workbench.submitFactAction(h.actor, {
          csrf_token: token,
          action: "correct",
          fact_id: fact.fact_id,
          expected_revision: fact.revision,
          value: CORRECTED_CANARY,
        }),
      "invalid_request",
    );
    expect(h.store.read((tx) => tx.findFact(fact.fact_id))?.state).toBe("candidate");
  });

  it("纠正递增 generation 并标记显式确认，旧候选不能复活", () => {
    const h = harness();
    const fact = seedFact(h);
    expect(h.services.search.rebuild(h.actor).indexed).toBeGreaterThanOrEqual(1);
    expect(h.services.search.search(h.actor, { query: FACT_CANARY })).toHaveLength(1);
    const token = csrfToken(h);

    const corrected = h.workbench.workbench.submitFactAction(h.actor, {
      csrf_token: token,
      action: "correct",
      fact_id: fact.fact_id,
      expected_revision: fact.revision,
      expected_generation: fact.generation,
      value: CORRECTED_CANARY,
    });
    expect(corrected.action).toBe("correct");
    expect(corrected.deleted_local).toBe(false);
    expect(corrected.fact.state).toBe("confirmed");
    expect(corrected.fact.explicitness).toBe("explicit");
    expect(corrected.fact.source_trust).toBe("user_explicit");
    expect(corrected.fact.value).toBe(CORRECTED_CANARY);
    expect(corrected.fact.generation).toBe(fact.generation + 1);
    expect(corrected.fact.sources.at(-1)?.source_kind).toBe("user_confirmed");
    expect(corrected.fact.sources.at(-1)?.source_trust).toBe("user_explicit");

    expectCode(
      () =>
        h.services.facts.propose(h.actor, {
          fact_id: fact.fact_id,
          kind: "preference",
          value: OLD_CANDIDATE,
          source_trust: "inferred",
          source_revision: 2,
          generation: fact.generation,
          source: { source_id: "synthetic-model", source_kind: "model_inferred" },
        }),
      "revision_conflict",
    );
    expectCode(
      () =>
        h.services.facts.propose(h.actor, {
          fact_id: fact.fact_id,
          kind: "preference",
          value: OLD_CANDIDATE,
          source_trust: "inferred",
          source_revision: 2,
          generation: fact.generation + 1,
          source: { source_id: "synthetic-model", source_kind: "model_inferred" },
        }),
      "revision_conflict",
    );

    const page = h.workbench.workbench.getPage(h.actor);
    expect(page.body).toContain(CORRECTED_CANARY);
    expect(page.body).not.toContain(FACT_CANARY);
    expect(h.services.search.search(h.actor, { query: FACT_CANARY })).toHaveLength(0);
    h.services.search.rebuild(h.actor);
    expect(h.services.search.search(h.actor, { query: CORRECTED_CANARY })).toHaveLength(1);
    expect(h.logLines.join("\n")).toContain("updateWorkbenchFact");
    expect(h.logLines.join("\n")).not.toContain(CORRECTED_CANARY);
    expect(h.logLines.join("\n")).not.toContain(FACT_CANARY);
  });

  it("停止使用保留本地值但抑制事实，并阻断旧候选", () => {
    const h = harness();
    const fact = seedFact(h);
    const token = csrfToken(h);

    const stopped = h.workbench.workbench.submitFactAction(h.actor, {
      csrf_token: token,
      action: "stop_use",
      fact_id: fact.fact_id,
      expected_revision: fact.revision,
      expected_generation: fact.generation,
    });
    expect(stopped.action).toBe("stop_use");
    expect(stopped.fact.state).toBe("suppressed");
    expect(stopped.deleted_local).toBe(false);
    expect(stopped.residues).toEqual([]);
    expect(stopped.fact.value).toBe(FACT_CANARY);

    expectCode(
      () =>
        h.services.facts.propose(h.actor, {
          fact_id: fact.fact_id,
          kind: "preference",
          value: OLD_CANDIDATE,
          source_trust: "inferred",
          source_revision: 2,
          generation: fact.generation,
          source: { source_id: "synthetic-model", source_kind: "model_inferred" },
        }),
      "revision_conflict",
    );

    const page = h.workbench.workbench.getPage(h.actor);
    expect(page.body).toContain("（已结束）");
    expect(page.body).not.toContain('action="/workbench/facts"');
  });

  it("遗忘删除本地值并报告残留，页面不再出现原文", () => {
    const h = harness();
    const fact = seedFact(h);
    const token = csrfToken(h);

    const forgotten = h.workbench.workbench.submitFactAction(h.actor, {
      csrf_token: token,
      action: "forget",
      fact_id: fact.fact_id,
      expected_revision: fact.revision,
      expected_generation: fact.generation,
    });
    expect(forgotten.action).toBe("forget");
    expect(forgotten.fact.state).toBe("suppressed");
    expect(forgotten.deleted_local).toBe(true);
    expect(forgotten.residues).toEqual(["storage_journal"]);
    expect(forgotten.fact.value).not.toContain(FACT_CANARY);

    expectCode(
      () =>
        h.services.facts.propose(h.actor, {
          fact_id: fact.fact_id,
          kind: "preference",
          value: OLD_CANDIDATE,
          source_trust: "inferred",
          source_revision: 2,
          generation: fact.generation,
          source: { source_id: "synthetic-model", source_kind: "model_inferred" },
        }),
      "revision_conflict",
    );

    const page = h.workbench.workbench.getPage(h.actor);
    expect(page.body).not.toContain(FACT_CANARY);
    expect(page.body).not.toContain(OLD_CANDIDATE);
    expect(page.body).toContain("（内容已不可用）");
  });

  it("语义提取只产生候选，同版本同内容可幂等读取", () => {
    const h = harness();
    const fact = seedFact(h);
    expect(fact.state).toBe("candidate");
    expect(fact.explicitness).toBe("inferred");
    expect(fact.source_trust).toBe("inferred");
    expect(fact.allowed_purposes).toEqual(["context_use", "context_retain"]);

    const repeated = h.services.facts.propose(h.actor, {
      fact_id: fact.fact_id,
      kind: "preference",
      value: FACT_CANARY,
      source_trust: "inferred",
      source_revision: 1,
      generation: 1,
      source: { source_id: "synthetic-model", source_kind: "model_inferred" },
    });
    expect(repeated.revision).toBe(fact.revision);
    expect(repeated.state).toBe("candidate");
  });
});
