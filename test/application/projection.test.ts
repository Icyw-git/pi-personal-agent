import { afterEach, describe, expect, it } from "vitest";
import { AppError } from "../../src/contracts/errors.js";
import type { Commitment } from "../../src/contracts/entities.js";
import {
  makeCommitmentId,
  makeObjectId,
} from "../../src/contracts/ids.js";
import { canonicalProjectionText } from "../../src/domain/projection.js";
import {
  createRuntimeServices,
  type AgentRuntimeServices,
} from "../../src/application/services.js";
import { DEFAULT_STORE_LIMITS } from "../../src/contracts/common.js";
import { createHarness, type Harness } from "../support/harness.js";
import { makeCommitment } from "../support/factories.js";
import { FakeLaneSessionFactory } from "../support/fakeLane.js";

const TITLE = "合成课程报告";
const NEXT_ACTION = "打开报告草稿";
const WAITING_CANARY = "CANARY-WAITING-9c1d";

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

interface Fixture {
  readonly harness: Harness;
  readonly factory: FakeLaneSessionFactory;
  readonly runtime: AgentRuntimeServices;
}

describe("R2 projection grant", () => {
  let fixture: Fixture | undefined;

  afterEach(async () => {
    for (const session of fixture?.factory.projectionSessions ?? []) {
      await session.dispose();
    }
    await fixture?.runtime.conversation.close();
    fixture?.harness.cleanup();
    fixture = undefined;
  });

  function setup(): Fixture {
    const harness = createHarness();
    const factory = new FakeLaneSessionFactory();
    const runtime = createRuntimeServices(
      {
        store: harness.store,
        clock: harness.clock,
        ids: harness.ids,
        logger: harness.logger,
        limits: harness.limits,
      },
      factory,
    );
    fixture = { harness, factory, runtime };
    return fixture;
  }

  function seedCommitment(harness: Harness): Commitment {
    return harness.store.transaction((tx) => {
      const now = harness.clock.now();
      const title = tx.insertObject(
        {
          object_id: makeObjectId(harness.ids.next("object")),
          object_kind: "commitment_title",
          sensitivity: "private",
          generation: 1,
          content: TITLE,
        },
        now,
      );
      const next = tx.insertObject(
        {
          object_id: makeObjectId(harness.ids.next("object")),
          object_kind: "commitment_next_action",
          sensitivity: "private",
          generation: 1,
          content: NEXT_ACTION,
        },
        now,
      );
      const waiting = tx.insertObject(
        {
          object_id: makeObjectId(harness.ids.next("object")),
          object_kind: "commitment_waiting_for",
          sensitivity: "private",
          generation: 1,
          content: WAITING_CANARY,
        },
        now,
      );
      const commitment = makeCommitment({
        commitment_id: makeCommitmentId(harness.ids.next("commitment")),
        revision: 2,
        state: "active",
        title_ref: title.ref,
        next_action_ref: next.ref,
        waiting_for_ref: waiting.ref,
        due_at: "2026-11-20T01:00:00.000Z",
        due_timezone: "Asia/Shanghai",
        due_confirmation: "confirmed",
        updated_at: now,
      });
      tx.insertCommitment(commitment);
      return commitment;
    });
  }

  function prepareInput(
    commitmentId: string,
    fields: Array<{ field: string; max_chars: number }> = [
      { field: "title", max_chars: 200 },
      { field: "next_action", max_chars: 200 },
    ],
  ): Record<string, unknown> {
    return {
      source_commitment_id: commitmentId,
      field_policy: fields,
      target_provider_id: "fake-cloud",
      expires_in_ms: 600_000,
    };
  }

  function restart(): Fixture {
    const current = fixture;
    if (current === undefined) {
      throw new Error("fixture missing");
    }
    current.harness.reopen();
    const runtime = createRuntimeServices(current.harness.deps, current.factory);
    fixture = { harness: current.harness, factory: current.factory, runtime };
    return fixture;
  }

  it("重启后仍可读取已准备投影，并可继续批准", () => {
    const { harness, runtime } = setup();
    const commitment = seedCommitment(harness);
    const prepared = runtime.projections.prepare(
      harness.actor,
      prepareInput(commitment.commitment_id),
    );

    const next = restart();
    const view = next.runtime.projections.getPrivateView(harness.actor, {
      projection_id: prepared.grant.projection_id,
    });
    expect(view.payload).toEqual(prepared.payload);
    expect(view.grant.state).toBe("prepared");
    expect(harness.store.read((tx) => tx.countProjectionGrants())).toBe(1);

    const approved = next.runtime.projections.approve(harness.actor, {
      projection_id: prepared.grant.projection_id,
      expected_revision: prepared.grant.revision,
    });
    expect(approved.state).toBe("approved");
    expect(approved.revision).toBe(prepared.grant.revision);

    restart();
    expect(
      fixture?.runtime.projections.getSafeStatus({
        projection_id: prepared.grant.projection_id,
      }).state,
    ).toBe("approved");
  });

  it("重启后已批准投影只能消费一次，状态持久化", async () => {
    const { harness, runtime } = setup();
    const commitment = seedCommitment(harness);
    const prepared = runtime.projections.prepare(
      harness.actor,
      prepareInput(commitment.commitment_id),
    );
    const approved = runtime.projections.approve(harness.actor, {
      projection_id: prepared.grant.projection_id,
      expected_revision: prepared.grant.revision,
    });

    const next = restart();
    const consumed = await next.runtime.projections.consume(harness.actor, {
      projection_id: prepared.grant.projection_id,
      expected_revision: approved.revision,
      target_provider_id: "fake-cloud",
    });
    expect(consumed.grant.state).toBe("consumed");
    expect(consumed.grant.target_session_id).toBeDefined();
    await expectCode(
      () =>
        next.runtime.projections.consume(harness.actor, {
          projection_id: prepared.grant.projection_id,
          expected_revision: consumed.grant.revision,
          target_provider_id: "fake-cloud",
        }),
      "approval_consumed",
    );

    restart();
    const status = fixture?.runtime.projections.getSafeStatus({
      projection_id: prepared.grant.projection_id,
    });
    expect(status?.state).toBe("consumed");
    const persisted = harness.store.read((tx) =>
      tx.findProjectionGrant(prepared.grant.projection_id),
    );
    expect(persisted?.grant.target_session_id).toBe(
      consumed.grant.target_session_id,
    );
  });

  it("撤销与过期在重启后保持终态", () => {
    const { harness, runtime } = setup();
    const commitment = seedCommitment(harness);
    const revokedView = runtime.projections.prepare(
      harness.actor,
      prepareInput(commitment.commitment_id),
    );
    runtime.projections.revoke(harness.actor, {
      projection_id: revokedView.grant.projection_id,
      expected_revision: revokedView.grant.revision,
    });
    restart();
    expect(
      fixture?.runtime.projections.getSafeStatus({
        projection_id: revokedView.grant.projection_id,
      }).state,
    ).toBe("revoked");

    const expiring = fixture?.runtime.projections.prepare(
      harness.actor,
      prepareInput(commitment.commitment_id),
    );
    if (expiring === undefined) {
      throw new Error("projection missing");
    }
    harness.clock.advanceMs(600_001);
    expectSyncCode(
      () =>
        fixture?.runtime.projections.approve(harness.actor, {
          projection_id: expiring.grant.projection_id,
          expected_revision: expiring.grant.revision,
        }),
      "projection_expired",
    );
    restart();
    expect(
      fixture?.runtime.projections.getSafeStatus({
        projection_id: expiring.grant.projection_id,
      }).state,
    ).toBe("expired");
  });

  it("投影台账容量满时拒绝写入并回滚派生对象", () => {
    const harness = createHarness({
      limits: { ...DEFAULT_STORE_LIMITS, maxProjectionGrants: 1 },
    });
    const factory = new FakeLaneSessionFactory();
    const runtime = createRuntimeServices(harness.deps, factory);
    fixture = { harness, factory, runtime };
    const commitment = seedCommitment(harness);

    runtime.projections.prepare(harness.actor, prepareInput(commitment.commitment_id));
    const objectsBefore = harness.store.read((tx) => tx.countObjects());
    expectSyncCode(
      () =>
        runtime.projections.prepare(
          harness.actor,
          prepareInput(commitment.commitment_id),
        ),
      "capacity_exceeded",
    );
    expect(harness.store.read((tx) => tx.countProjectionGrants())).toBe(1);
    expect(harness.store.read((tx) => tx.countObjects())).toBe(objectsBefore);
  });

  it("只投影所选字段，未选字段与安全状态都不含原文", () => {
    const { harness, runtime } = setup();
    const commitment = seedCommitment(harness);

    const view = runtime.projections.prepare(
      harness.actor,
      prepareInput(commitment.commitment_id),
    );
    expect(view.payload.fields.map((field) => field.field)).toEqual([
      "title",
      "next_action",
    ]);
    expect(view.payload.fields.map((field) => field.value)).toEqual([
      TITLE,
      NEXT_ACTION,
    ]);
    expect(view.grant.state).toBe("prepared");
    expect(view.grant.revision).toBe(1);
    expect(JSON.stringify(view.payload)).not.toContain(WAITING_CANARY);

    const storedPayload = harness.store.read(
      (tx) => tx.getObject(view.grant.projected_payload_ref),
    );
    expect(storedPayload.ref.sensitivity).toBe("derived-restricted");
    expect(storedPayload.content).toBe(canonicalProjectionText(view.payload));

    const status = runtime.projections.getSafeStatus({
      projection_id: view.grant.projection_id,
    });
    expect(status.field_count).toBe(2);
    expect(status.approval_required).toBe(true);
    const exposed = JSON.stringify({
      status,
      logs: harness.logLines,
    });
    expect(exposed).not.toContain(TITLE);
    expect(exposed).not.toContain(NEXT_ACTION);
    expect(exposed).not.toContain(WAITING_CANARY);
  });

  it("批准后才能消费，且同一批准只能消费一次", async () => {
    const { harness, factory, runtime } = setup();
    const commitment = seedCommitment(harness);
    const view = runtime.projections.prepare(
      harness.actor,
      prepareInput(commitment.commitment_id),
    );

    await expectCode(
      () =>
        runtime.projections.consume(harness.actor, {
          projection_id: view.grant.projection_id,
          expected_revision: 1,
          target_provider_id: "fake-cloud",
        }),
      "projection_required",
    );

    const approved = runtime.projections.approve(harness.actor, {
      projection_id: view.grant.projection_id,
      expected_revision: 1,
    });
    expect(approved.state).toBe("approved");
    expect(approved.approved_by?.actor_id).toBe(harness.actor.actor_id);

    const consumed = await runtime.projections.consume(harness.actor, {
      projection_id: view.grant.projection_id,
      expected_revision: 1,
      target_provider_id: "fake-cloud",
    });
    expect(consumed.grant.state).toBe("consumed");
    expect(consumed.grant.target_session_id).toBe(consumed.session.session_ref);
    expect(factory.openProjectionCalls).toBe(1);
    expect(factory.projections[0]?.fields).toEqual(view.payload.fields);

    await expectCode(
      () =>
        runtime.projections.consume(harness.actor, {
          projection_id: view.grant.projection_id,
          expected_revision: 1,
          target_provider_id: "fake-cloud",
        }),
      "approval_consumed",
    );
    expect(factory.openProjectionCalls).toBe(1);
  });

  it("目的地、批准人和 revision 都必须一致", async () => {
    const { harness, runtime } = setup();
    const commitment = seedCommitment(harness);
    const view = runtime.projections.prepare(
      harness.actor,
      prepareInput(commitment.commitment_id),
    );

    expectSyncCode(
      () =>
        runtime.projections.approve(harness.actor, {
          projection_id: view.grant.projection_id,
          expected_revision: 2,
        }),
      "revision_conflict",
    );

    runtime.projections.approve(harness.actor, {
      projection_id: view.grant.projection_id,
      expected_revision: 1,
    });

    await expectCode(
      () =>
        runtime.projections.consume(harness.actor, {
          projection_id: view.grant.projection_id,
          expected_revision: 1,
          target_provider_id: "other-cloud",
        }),
      "projection_destination_mismatch",
    );

    await expectCode(
      () =>
        runtime.projections.consume(
          { actor_id: "other-workbench", surface: "local_workbench", verified: true },
          {
            projection_id: view.grant.projection_id,
            expected_revision: 1,
            target_provider_id: "fake-cloud",
          },
        ),
      "actor_mismatch",
    );
  });

  it("目的地 provider 变化使批准失效", async () => {
    const { harness, factory, runtime } = setup();
    const commitment = seedCommitment(harness);
    const view = runtime.projections.prepare(
      harness.actor,
      prepareInput(commitment.commitment_id),
    );
    runtime.projections.approve(harness.actor, {
      projection_id: view.grant.projection_id,
      expected_revision: 1,
    });

    Object.defineProperty(factory, "public_provider_id", {
      value: "rotated-cloud",
      configurable: true,
    });

    await expectCode(
      () =>
        runtime.projections.consume(harness.actor, {
          projection_id: view.grant.projection_id,
          expected_revision: 1,
          target_provider_id: "fake-cloud",
        }),
      "projection_destination_mismatch",
    );
  });

  it("来源对象、事务 revision 或摘要变化都使批准失效", async () => {
    const { harness, runtime } = setup();
    const commitment = seedCommitment(harness);

    const updateCommitment = (
      mutate: (current: Commitment) => Commitment,
    ): void => {
      const current = harness.store.read((tx) =>
        tx.findCommitment(commitment.commitment_id),
      );
      if (current === undefined) {
        throw new Error("missing commitment");
      }
      const now = harness.clock.now();
      const next = mutate({
        ...current,
        revision: current.revision + 1,
        updated_at: now,
      });
      harness.store.transaction((tx) => tx.updateCommitment(next, current.revision));
    };

    const byObject = runtime.projections.prepare(
      harness.actor,
      prepareInput(commitment.commitment_id),
    );
    runtime.projections.approve(harness.actor, {
      projection_id: byObject.grant.projection_id,
      expected_revision: 1,
    });
    const replaced = harness.store.transaction((tx) =>
      tx.replaceObject(commitment.title_ref, "被改写的标题", harness.clock.now()),
    );
    updateCommitment((current) => ({ ...current, title_ref: replaced.ref }));
    await expectCode(
      () =>
        runtime.projections.consume(harness.actor, {
          projection_id: byObject.grant.projection_id,
          expected_revision: 1,
          target_provider_id: "fake-cloud",
        }),
      "approval_invalidated",
    );

    const byCommitment = runtime.projections.prepare(
      harness.actor,
      prepareInput(commitment.commitment_id),
    );
    runtime.projections.approve(harness.actor, {
      projection_id: byCommitment.grant.projection_id,
      expected_revision: 1,
    });
    updateCommitment((current) => current);
    await expectCode(
      () =>
        runtime.projections.consume(harness.actor, {
          projection_id: byCommitment.grant.projection_id,
          expected_revision: 1,
          target_provider_id: "fake-cloud",
        }),
      "approval_invalidated",
    );

    const byDigest = runtime.projections.prepare(
      harness.actor,
      prepareInput(commitment.commitment_id),
    );
    runtime.projections.approve(harness.actor, {
      projection_id: byDigest.grant.projection_id,
      expected_revision: 1,
    });
    harness.store.transaction((tx) =>
      tx.replaceObject(
        byDigest.grant.payload_digest_ref,
        "tampered-digest",
        harness.clock.now(),
      ),
    );
    await expectCode(
      () =>
        runtime.projections.consume(harness.actor, {
          projection_id: byDigest.grant.projection_id,
          expected_revision: 1,
          target_provider_id: "fake-cloud",
        }),
      "approval_invalidated",
    );
  });

  it("过期与撤销都阻止消费", async () => {
    const { harness, factory, runtime } = setup();
    const commitment = seedCommitment(harness);

    const expiring = runtime.projections.prepare(harness.actor, {
      ...prepareInput(commitment.commitment_id),
      expires_in_ms: 60_000,
    });
    harness.clock.advanceMs(60_001);
    expectSyncCode(
      () =>
        runtime.projections.approve(harness.actor, {
          projection_id: expiring.grant.projection_id,
          expected_revision: 1,
        }),
      "projection_expired",
    );
    expect(
      runtime.projections.getSafeStatus({
        projection_id: expiring.grant.projection_id,
      }).state,
    ).toBe("expired");

    const revoked = runtime.projections.prepare(
      harness.actor,
      prepareInput(commitment.commitment_id),
    );
    const revokedGrant = runtime.projections.revoke(harness.actor, {
      projection_id: revoked.grant.projection_id,
      expected_revision: 1,
    });
    expect(revokedGrant.state).toBe("revoked");
    await expectCode(
      () =>
        runtime.projections.consume(harness.actor, {
          projection_id: revoked.grant.projection_id,
          expected_revision: 1,
          target_provider_id: "fake-cloud",
        }),
      "precondition_failed",
    );
    expect(factory.openProjectionCalls).toBe(0);
  });

  it("未确认的事务不能生成投影，超长字段被拒绝", () => {
    const { harness, runtime } = setup();
    const candidate = makeCommitment({
      commitment_id: makeCommitmentId(harness.ids.next("commitment")),
      state: "candidate",
    });
    harness.store.transaction((tx) => {
      const title = tx.insertObject(
        {
          object_id: makeObjectId(harness.ids.next("object")),
          object_kind: "commitment_title",
          sensitivity: "private",
          generation: 1,
          content: TITLE,
        },
        harness.clock.now(),
      );
      tx.insertCommitment({ ...candidate, title_ref: title.ref });
    });

    expectSyncCode(
      () =>
        runtime.projections.prepare(
          harness.actor,
          prepareInput(candidate.commitment_id),
        ),
      "precondition_failed",
    );

    const active = seedCommitment(harness);
    expectSyncCode(
      () =>
        runtime.projections.prepare(
          harness.actor,
          prepareInput(active.commitment_id, [{ field: "title", max_chars: 3 }]),
        ),
      "payload_too_large",
    );
  });
});
