/**
 * R9 L0：合成互动反应计划与单次派发。
 *
 * 全程使用临时私有库、合成社交账户与 fake 连接器；不连接真实平台。
 * 覆盖目标状态绑定、批准漂移、能力门、重复设置不 toggle、unreact 新计划、
 * unknown 只核对与重启持久化。
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EMBEDDED_APPROVAL_POLICY_VERSION } from "../../src/contracts/action.js";
import { DEFAULT_STORE_LIMITS } from "../../src/contracts/common.js";
import { AppError } from "../../src/contracts/errors.js";
import type {
  SocialReactApproval,
  SocialReactPlan,
} from "../../src/contracts/social.js";
import { makeIntentId, makePlanId } from "../../src/contracts/ids.js";
import { ConnectorRegistry } from "../../src/application/connectorRegistry.js";
import { AccountAuthService } from "../../src/application/accountAuthService.js";
import { createDispatchAuthGate } from "../../src/application/dispatchAuthGate.js";
import { createLedgerDispatchReadiness } from "../../src/application/dispatchReadiness.js";
import {
  createSocialActionCenter,
  type SocialActionCenterServices,
} from "../../src/application/socialServices.js";
import { KeyedLock } from "../../src/application/keyedLock.js";
import { SocialReactService } from "../../src/application/socialReactService.js";
import { FakeAuthStrategy } from "../../src/adapters/fake/fakeAuthStrategy.js";
import {
  FAKE_SOCIAL_MANIFEST,
  FakeSocialReactConnector,
} from "../../src/adapters/fake/fakeSocialReactConnector.js";
import { FakeNotificationChannel } from "../../src/adapters/fake/fakeNotificationChannel.js";
import { openPrivateDomainStore, type SqliteDomainStore } from "../../src/infrastructure/sqlite/domainStore.js";
import { JsonLineSafeLogger } from "../../src/ports/logger.js";
import {
  FixedClock,
  SequentialIdGenerator,
  TEST_ACTOR,
} from "../support/harness.js";

const ACCOUNT_ID = "synthetic_social_primary";
const ACCOUNT_SUBJECT = "social@example.test";
const OBJECT_ID = "synthetic_post_0001";
const OBJECT_VERSION = "post.object.v1";

const CONTROL_ACTOR = {
  actor_id: "test-feishu-control",
  surface: "control_plane",
  verified: true,
  channel: "feishu_simulator",
} as const;

interface SocialHarnessOptions {
  readonly registry?: ConnectorRegistry | undefined;
  readonly connector?: FakeSocialReactConnector | undefined;
  readonly channel?: FakeNotificationChannel | undefined;
  readonly connectorTimeoutMs?: number | undefined;
}

class SocialHarness {
  readonly root: string;
  readonly clock = new FixedClock();
  readonly ids = new SequentialIdGenerator();
  readonly logLines: string[] = [];
  readonly logger: JsonLineSafeLogger;
  readonly connector: FakeSocialReactConnector;
  readonly registry: ConnectorRegistry;
  readonly channel: FakeNotificationChannel;
  store: SqliteDomainStore;
  center: SocialActionCenterServices;
  private readonly connectorTimeoutMs: number | undefined;

  constructor(options: SocialHarnessOptions = {}) {
    this.root = mkdtempSync(join(tmpdir(), "pi-personal-agent-r9-"));
    this.logger = new JsonLineSafeLogger({
      sink: (value) => {
        this.logLines.push(value);
      },
      now: () => this.clock.now(),
    });
    this.connector = options.connector ?? new FakeSocialReactConnector();
    this.registry =
      options.registry ??
      new ConnectorRegistry([FAKE_SOCIAL_MANIFEST]);
    this.channel = options.channel ?? new FakeNotificationChannel();
    this.connectorTimeoutMs = options.connectorTimeoutMs;
    this.store = this.openStore();
    this.center = this.buildCenter();
  }

  get deps() {
    return {
      store: this.store,
      clock: this.clock,
      ids: this.ids,
      logger: this.logger,
      limits: DEFAULT_STORE_LIMITS,
    };
  }

  reopen(): void {
    this.store.close();
    this.store = this.openStore();
    this.center = this.buildCenter();
  }

  cleanup(): void {
    try {
      this.store.close();
    } catch {
      // 清理不掩盖用例失败。
    }
    rmSync(this.root, { recursive: true, force: true });
  }

  private openStore(): SqliteDomainStore {
    return openPrivateDomainStore({
      dataRoot: this.root,
      clock: this.clock,
      logger: this.logger,
      limits: DEFAULT_STORE_LIMITS,
    });
  }

  private buildCenter(): SocialActionCenterServices {
    return createSocialActionCenter({
      deps: this.deps,
      connector: this.connector,
      registry: this.registry,
      channel: this.channel,
      ...(this.connectorTimeoutMs === undefined
        ? {}
        : { connectorTimeoutMs: this.connectorTimeoutMs }),
    });
  }
}

const harnesses: SocialHarness[] = [];

function harness(options: SocialHarnessOptions = {}): SocialHarness {
  const created = new SocialHarness(options);
  harnesses.push(created);
  return created;
}

afterEach(() => {
  while (harnesses.length > 0) {
    harnesses.pop()?.cleanup();
  }
});

async function expectCode(action: () => unknown, code: string): Promise<AppError> {
  try {
    await action();
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).code).toBe(code);
    return error as AppError;
  }
  throw new Error(`expected ${code}`);
}

function deferred(): { readonly promise: Promise<void>; readonly resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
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

function createAccount(h: SocialHarness, accountId = ACCOUNT_ID): void {
  h.center.accounts.connectSynthetic(TEST_ACTOR, {
    account_id: accountId,
    subject: ACCOUNT_SUBJECT,
    connector_id: "fake-social",
  });
}

function prepareInput(overrides: Record<string, unknown> = {}) {
  return {
    account_id: ACCOUNT_ID,
    platform: "fake-social",
    object_kind: "post",
    object_id: OBJECT_ID,
    object_version: OBJECT_VERSION,
    visibility: "private",
    reaction: "like",
    desired_state: "present",
    expires_in_ms: 600_000,
    ...overrides,
  };
}

function prepare(h: SocialHarness, overrides: Record<string, unknown> = {}): SocialReactPlan {
  return h.center.reactions.prepare(TEST_ACTOR, prepareInput(overrides));
}

function approve(h: SocialHarness, plan: SocialReactPlan): SocialReactPlan {
  return h.center.reactions.approve(TEST_ACTOR, {
    plan_id: plan.plan_id,
    expected_revision: plan.revision,
  });
}

function approveAndPlan(
  h: SocialHarness,
  overrides: Record<string, unknown> = {},
): { readonly prepared: SocialReactPlan; readonly approved: SocialReactPlan } {
  const prepared = prepare(h, overrides);
  return { prepared, approved: approve(h, prepared) };
}

function currentPlan(h: SocialHarness, planId: string): SocialReactPlan {
  const plan = h.store.read((tx) => tx.findSocialReactPlan(makePlanId(planId)));
  if (plan === undefined) {
    throw new Error("missing social plan");
  }
  return plan;
}

function currentDispatch(h: SocialHarness, planId: string) {
  return h.store.read((tx) =>
    tx.findSocialReactDispatchByPlan(makePlanId(planId)),
  );
}

it("NEXT-08：点赞需要同一主体的有效写会话，恢复后只派发一次", async () => {
  const h = harness();
  createAccount(h);
  const sessionTtlMs = 10_000;
  const strategy = new FakeAuthStrategy({
    strategy_id: "social-like-auth-test",
    auth_kind: FAKE_SOCIAL_MANIFEST.auth_kind,
    // 进程内替身仅投影认证门需要的传输类型，不发起网络请求。
    transport: "network",
    subject: ACCOUNT_SUBJECT,
    session_ttl_ms: sessionTtlMs,
    capabilities: ["begin", "complete", "verify_subject", "refresh", "revoke"],
    token_prefix: "social-like-auth-canary",
  });
  const auth = new AccountAuthService({
    deps: h.deps,
    strategies: [strategy],
    strategyScopes: [{
      strategy_id: strategy.descriptor.strategy_id,
      services: ["social"],
      connector_ids: [h.connector.connector_id],
      purposes: ["read", "write"],
    }],
  });
  const authGate = createDispatchAuthGate({ deps: h.deps, registry: h.registry, auth });
  const reactions = new SocialReactService({
    deps: h.deps,
    connector: h.connector,
    registry: h.registry,
    notifications: h.center.notifications,
    lock: new KeyedLock(),
    dispatchReadiness: createLedgerDispatchReadiness(h.deps, "social_react", { authGate }),
  });
  const { approved } = approveAndPlan(h);
  const submit = (revision = approved.revision) => reactions.dispatch(TEST_ACTOR, {
    plan_id: approved.plan_id, expected_revision: revision,
  });
  const state = () => h.connector.stateOf(ACCOUNT_ID, OBJECT_ID, "like");
  const countDispatches = () => h.store.read((tx) => tx.countSocialReactDispatches());
  const completeAuth = (purpose: "read" | "write") => {
    const { session_id, challenge_id } = auth.begin(TEST_ACTOR, {
      account_id: ACCOUNT_ID, strategy_id: strategy.descriptor.strategy_id, purpose,
    });
    expect(auth.complete(TEST_ACTOR, { session_id, challenge_id }).state).toBe("pending_verification");
    return { session_id };
  };
  const expectBlocked = async () => {
    await expect(submit()).rejects.toMatchObject({ code: "reauth_required" });
    expect(currentPlan(h, approved.plan_id)).toEqual(approved);
    expect(countDispatches()).toBe(0);
    expect(h.connector.reactCount).toBe(0);
    expect(h.connector.queryCount).toBe(0);
    expect(state()).toBe("absent");
  };

  const read = completeAuth("read");
  expect(auth.verifySubject(TEST_ACTOR, read).state).toBe("ready");
  expect(authGate.check(ACCOUNT_ID).blockers).toContain("write_session_missing");
  await expectBlocked();

  const write = completeAuth("write");
  expect(auth.verifySubject(TEST_ACTOR, write).state).toBe("ready");
  h.clock.advanceMs(sessionTtlMs);
  expect(authGate.check(ACCOUNT_ID).blockers).toContain("token_expired");
  await expectBlocked();

  strategy.rotateSubject("other-social-user@example.test");
  expect(auth.refresh(TEST_ACTOR, write)).toMatchObject({ state: "reauth_required", subject_state: "changed" });
  await expectBlocked();

  strategy.rotateSubject(ACCOUNT_SUBJECT);
  const revoked = completeAuth("write");
  expect(auth.verifySubject(TEST_ACTOR, revoked).state).toBe("ready");
  expect(auth.revoke(TEST_ACTOR, revoked).state).toBe("revoked");
  await expectBlocked();

  const restored = completeAuth("write");
  await expectBlocked();
  expect(auth.verifySubject(TEST_ACTOR, restored)).toMatchObject({ state: "ready", subject_state: "verified" });
  expect(authGate.check(ACCOUNT_ID)).toEqual({ authorized: true, blockers: [] });

  const applyReaction = h.connector.react.bind(h.connector);
  let intentAtCall: string | undefined;
  let consumedAtCall: string | undefined;
  vi.spyOn(h.connector, "react").mockImplementationOnce((request) => {
    intentAtCall = currentDispatch(h, approved.plan_id)?.state;
    consumedAtCall = currentPlan(h, approved.plan_id).approval?.consumed_at;
    return applyReaction(request);
  });
  const outcome = await submit();
  expect(outcome.dispatch).toMatchObject({ state: "succeeded", verification: "verified", observed_state: "present" });
  expect(intentAtCall).toBe("dispatching");
  expect(consumedAtCall).toBeDefined();
  await expect(submit(outcome.plan.revision)).rejects.toMatchObject({ code: "action_already_dispatched" });
  expect(countDispatches()).toBe(1);
  expect(h.connector.sent).toEqual([
    expect.objectContaining({ target: approved.target, payload: approved.payload }),
  ]);
  expect(JSON.stringify(h.connector.sent)).not.toContain("social-like-auth-canary");
  expect(h.connector.queryCount).toBe(1);
  expect(state()).toBe("present");

  await h.center.notifications.relay(TEST_ACTOR, {});
  expect(h.channel.delivered).toHaveLength(1);
  const safeOutput = JSON.stringify({ logs: h.logLines, notifications: h.channel.delivered });
  for (const value of [OBJECT_ID, ACCOUNT_SUBJECT, "social-like-auth-canary"]) expect(safeOutput).not.toContain(value);
});

describe("R9 互动反应：计划与批准绑定", () => {
  it("计划绑定目标对象、版本、公开范围与目标状态，且不联系连接器", () => {
    const h = harness();
    createAccount(h);

    const plan = prepare(h);
    expect(plan.revision).toBe(1);
    expect(plan.state).toBe("prepared");
    expect(plan.platform).toBe("fake-social");
    expect(plan.target).toEqual({
      object_kind: "post",
      object_id: OBJECT_ID,
      object_version: OBJECT_VERSION,
    });
    expect(plan.visibility).toBe("private");
    expect(plan.payload).toEqual({
      kind: "social.react",
      reaction: "like",
      desired_state: "present",
    });
    expect(plan.canonicalization_version).toBe("social.react.v1");
    expect(plan.payload_digest).toHaveLength(64);
    expect(plan.approval).toBeUndefined();
    expect(h.connector.reactCount).toBe(0);
    expect(h.connector.queryCount).toBe(0);
  });

  it("严格输入：未知平台/反应/状态/公开范围与控制字符都拒绝", () => {
    const h = harness();
    createAccount(h);

    for (const overrides of [
      { platform: "real-social" },
      { reaction: "dislike" },
      { desired_state: "toggle" },
      { visibility: "friends" },
      { object_id: "bad id" },
      { object_version: "bad\nversion" },
      { expires_in_ms: 1_000 },
      { extra: true },
    ]) {
      expectSyncCode(() => prepare(h, overrides), "invalid_request");
    }
    expect(h.store.read((tx) => tx.countSocialReactPlans())).toBe(0);
    expect(h.connector.reactCount).toBe(0);
  });

  it("账户不存在、暂停或撤销时在写入前拒绝", () => {
    const h = harness();
    expectSyncCode(() => prepare(h), "precondition_failed");

    createAccount(h);
    h.center.accounts.pause(TEST_ACTOR, {
      account_id: ACCOUNT_ID,
      expected_revision: 1,
    });
    expectSyncCode(() => prepare(h), "account_paused");

    h.center.accounts.revoke(TEST_ACTOR, {
      account_id: ACCOUNT_ID,
      expected_revision: 2,
    });
    expectSyncCode(() => prepare(h), "account_revoked");
    expect(h.store.read((tx) => tx.countSocialReactPlans())).toBe(0);
  });

  it("非本机 actor 不能生成或批准计划", () => {
    const h = harness();
    createAccount(h);
    expectSyncCode(
      () => h.center.reactions.prepare(CONTROL_ACTOR as unknown, prepareInput()),
      "forbidden",
    );
    const plan = prepare(h);
    expectSyncCode(
      () => h.center.reactions.approve(CONTROL_ACTOR as unknown, {
        plan_id: plan.plan_id,
        expected_revision: plan.revision,
      }),
      "forbidden",
    );
    expect(h.connector.reactCount).toBe(0);
  });

  it("批准 revision 冲突与过期都被拒绝", () => {
    const h = harness();
    createAccount(h);
    const plan = prepare(h);
    expectSyncCode(
      () =>
        h.center.reactions.approve(TEST_ACTOR, {
          plan_id: plan.plan_id,
          expected_revision: 2,
        }),
      "revision_conflict",
    );

    const expiring = prepare(h, { expires_in_ms: 60_000 });
    h.clock.advanceMs(61_000);
    expectSyncCode(
      () =>
        h.center.reactions.approve(TEST_ACTOR, {
          plan_id: expiring.plan_id,
          expected_revision: expiring.revision,
        }),
      "action_expired",
    );
    expect(currentPlan(h, expiring.plan_id).state).toBe("expired");
  });
});

describe("R9 互动反应：批准后漂移与能力门", () => {
  it("批准期限过后可显式重新批准，仍只派发一次", async () => {
    const h = harness();
    createAccount(h);
    // 批准 TTL 远短于计划期限：批准会先过期，计划仍有效。
    const reactions = new SocialReactService({
      deps: h.deps,
      connector: h.connector,
      registry: h.registry,
      notifications: h.center.notifications,
      lock: new KeyedLock(),
      approvalTtlMs: 60_000,
    });
    const plan = reactions.prepare(TEST_ACTOR, prepareInput());
    const approved = reactions.approve(TEST_ACTOR, {
      plan_id: plan.plan_id,
      expected_revision: plan.revision,
    });
    const firstApproval = approved.approval;
    if (firstApproval === undefined) {
      throw new Error("expected approval");
    }

    // 越过批准期限、但仍在计划期限内：重复批准必须签发新批准。
    h.clock.advanceMs(61_000);
    const current = h.store.read((tx) =>
      tx.findSocialReactPlan(makePlanId(plan.plan_id)),
    );
    if (current === undefined) {
      throw new Error("missing plan");
    }
    const renewed = reactions.approve(TEST_ACTOR, {
      plan_id: plan.plan_id,
      expected_revision: current.revision,
    });
    expect(renewed.approval?.expires_at).not.toBe(firstApproval.expires_at);
    const firstExpires = firstApproval.expires_at;
    const renewedExpires = renewed.approval?.expires_at;
    if (firstExpires === undefined || renewedExpires === undefined) {
      throw new Error("expected approval expiry");
    }
    expect(Date.parse(renewedExpires)).toBeGreaterThan(Date.parse(firstExpires));

    const dispatched = await reactions.dispatch(TEST_ACTOR, {
      plan_id: plan.plan_id,
      expected_revision: renewed.revision,
    });
    expect(dispatched.plan.state).toBe("succeeded");
    expect(h.connector.reactCount).toBe(1);
  });

  it("批准后目标对象版本漂移时拒绝派发，0 次调用", async () => {
    const h = harness();
    createAccount(h);
    const { prepared, approved } = approveAndPlan(h);
    h.store.transaction((tx) => {
      const current = tx.findSocialReactPlan(prepared.plan_id);
      if (current === undefined) {
        throw new Error("missing plan");
      }
      tx.updateSocialReactPlan(
        {
          ...current,
          target: { ...current.target, object_version: "post.object.v2" },
          updated_at: h.clock.now(),
        },
        current.revision,
      );
    });

    await expectCode(
      () =>
        h.center.reactions.dispatch(TEST_ACTOR, {
          plan_id: approved.plan_id,
          expected_revision: approved.revision,
        }),
      "payload_digest_mismatch",
    );
    expect(h.connector.reactCount).toBe(0);
    expect(currentPlan(h, prepared.plan_id).state).toBe("approved");
  });

  it("批准后公开范围扩大时拒绝派发，0 次调用", async () => {
    const h = harness();
    createAccount(h);
    const { prepared, approved } = approveAndPlan(h);
    h.store.transaction((tx) => {
      const current = tx.findSocialReactPlan(prepared.plan_id);
      if (current === undefined) {
        throw new Error("missing plan");
      }
      tx.updateSocialReactPlan(
        { ...current, visibility: "public", updated_at: h.clock.now() },
        current.revision,
      );
    });

    await expectCode(
      () =>
        h.center.reactions.dispatch(TEST_ACTOR, {
          plan_id: approved.plan_id,
          expected_revision: approved.revision,
        }),
      "payload_digest_mismatch",
    );
    expect(h.connector.reactCount).toBe(0);
  });

  it("未声明 social.react 能力时在写入与网络前拒绝", async () => {
    const h = harness({
      registry: new ConnectorRegistry([
        { ...FAKE_SOCIAL_MANIFEST, capabilities: ["social.read"] },
      ]),
    });
    createAccount(h);
    const { prepared, approved } = approveAndPlan(h);

    await expectCode(
      () =>
        h.center.reactions.dispatch(TEST_ACTOR, {
          plan_id: approved.plan_id,
          expected_revision: approved.revision,
        }),
      "forbidden",
    );
    expect(h.connector.reactCount).toBe(0);
    expect(h.connector.queryCount).toBe(0);
    expect(h.store.read((tx) => tx.countSocialReactDispatches())).toBe(0);
    expect(currentPlan(h, prepared.plan_id).state).toBe("approved");
  });

  it("连接器未声明回执查询时只派发一次并保留 unverified", async () => {
    const h = harness({
      registry: new ConnectorRegistry([
        { ...FAKE_SOCIAL_MANIFEST, receipt_query: false },
      ]),
    });
    createAccount(h);
    const { approved } = approveAndPlan(h);
    const outcome = await h.center.reactions.dispatch(TEST_ACTOR, {
      plan_id: approved.plan_id,
      expected_revision: approved.revision,
    });
    expect(outcome.plan.state).toBe("succeeded");
    expect(outcome.dispatch.verification).toBe("unverified");
    expect(outcome.dispatch.execution_code).toBe("verification_unavailable");
    expect(h.connector.reactCount).toBe(1);
    expect(h.connector.queryCount).toBe(0);
    expect(
      h.center.reactions.getStatus(TEST_ACTOR, { plan_id: approved.plan_id })
        .needs_attention,
    ).toBe(true);
  });
});

describe("R9 互动反应：单次派发与目标状态", () => {
  it("一次批准只调用一次连接器，回执核对为 verified", async () => {
    const h = harness();
    createAccount(h);
    const { approved } = approveAndPlan(h);
    const outcome = await h.center.reactions.dispatch(TEST_ACTOR, {
      plan_id: approved.plan_id,
      expected_revision: approved.revision,
    });

    expect(outcome.connector_called).toBe(true);
    expect(outcome.plan.state).toBe("succeeded");
    expect(outcome.dispatch.state).toBe("succeeded");
    expect(outcome.dispatch.verification).toBe("verified");
    expect(outcome.dispatch.observed_state).toBe("present");
    expect(h.connector.reactCount).toBe(1);
    expect(h.connector.queryCount).toBe(1);
    expect(h.connector.stateOf(ACCOUNT_ID, OBJECT_ID, "like")).toBe("present");
    expect(h.connector.changed).toEqual([true]);
  });

  it("重复设置同一目标状态不 toggle，远端状态保持 present", async () => {
    const h = harness();
    createAccount(h);
    const first = approveAndPlan(h);
    await h.center.reactions.dispatch(TEST_ACTOR, {
      plan_id: first.approved.plan_id,
      expected_revision: first.approved.revision,
    });

    const second = approveAndPlan(h);
    const outcome = await h.center.reactions.dispatch(TEST_ACTOR, {
      plan_id: second.approved.plan_id,
      expected_revision: second.approved.revision,
    });
    expect(outcome.dispatch.verification).toBe("verified");
    expect(h.connector.changed).toEqual([true, false]);
    expect(h.connector.stateOf(ACCOUNT_ID, OBJECT_ID, "like")).toBe("present");
    expect(h.connector.reactCount).toBe(2);
  });

  it("unreact 是另一条新计划，明确设置 absent", async () => {
    const h = harness();
    createAccount(h);
    const first = approveAndPlan(h);
    await h.center.reactions.dispatch(TEST_ACTOR, {
      plan_id: first.approved.plan_id,
      expected_revision: first.approved.revision,
    });

    const { prepared, approved } = approveAndPlan(h, {
      desired_state: "absent",
    });
    expect(prepared.plan_id).not.toBe(first.prepared.plan_id);
    const outcome = await h.center.reactions.dispatch(TEST_ACTOR, {
      plan_id: approved.plan_id,
      expected_revision: approved.revision,
    });
    expect(outcome.dispatch.observed_state).toBe("absent");
    expect(h.connector.stateOf(ACCOUNT_ID, OBJECT_ID, "like")).toBe("absent");
    expect(h.connector.reactCount).toBe(2);
  });

  it("未批准与成功后的重复派发都被拒绝，连接器调用不增加", async () => {
    const h = harness();
    createAccount(h);
    const plan = prepare(h);
    await expectCode(
      () =>
        h.center.reactions.dispatch(TEST_ACTOR, {
          plan_id: plan.plan_id,
          expected_revision: plan.revision,
        }),
      "precondition_failed",
    );

    const approved = approve(h, plan);
    const outcome = await h.center.reactions.dispatch(TEST_ACTOR, {
      plan_id: approved.plan_id,
      expected_revision: approved.revision,
    });
    await expectCode(
      () =>
        h.center.reactions.dispatch(TEST_ACTOR, {
          plan_id: approved.plan_id,
          expected_revision: outcome.plan.revision,
        }),
      "action_already_dispatched",
    );
    expect(h.connector.reactCount).toBe(1);
  });

  it("批准后账户暂停时拒绝派发，0 次调用", async () => {
    const h = harness();
    createAccount(h);
    const { approved } = approveAndPlan(h);
    h.center.accounts.pause(TEST_ACTOR, {
      account_id: ACCOUNT_ID,
      expected_revision: 1,
    });
    await expectCode(
      () =>
        h.center.reactions.dispatch(TEST_ACTOR, {
          plan_id: approved.plan_id,
          expected_revision: approved.revision,
        }),
      "account_paused",
    );
    expect(h.connector.reactCount).toBe(0);
  });
});

describe("E1-d-26 互动反应：批准在意图写入时消费", () => {
  it.each(["正常回执", "丢回执"] as const)(
    "在途跨期限重复批准不改台账，%s仍可收敛且只 react 一次",
    async (receipt) => {
      const h = harness();
      createAccount(h);
      const { approved } = approveAndPlan(h, { expires_in_ms: 60_000 });
      const reacted = deferred();
      const release = deferred();
      const react = h.connector.react.bind(h.connector);
      h.connector.react = async (request) => {
        // 先产生合成远端效果，再阻塞回执；不能用未执行的 hang 冒充丢回执。
        const result = await react(request);
        reacted.resolve();
        await release.promise;
        if (receipt === "丢回执") {
          throw new AppError("connector_unavailable");
        }
        return result;
      };

      const dispatching = h.center.reactions.dispatch(TEST_ACTOR, {
        plan_id: approved.plan_id,
        expected_revision: approved.revision,
      });
      try {
        await reacted.promise;
        const inFlightPlan = currentPlan(h, approved.plan_id);
        const inFlightDispatch = currentDispatch(h, approved.plan_id);
        expect(inFlightPlan.state).toBe("approved");
        expect(inFlightPlan.revision).toBe(approved.revision);
        expect(inFlightPlan.approval?.consumed_at).toBe(h.clock.now());
        expect(inFlightDispatch?.state).toBe("dispatching");
        expect(h.connector.stateOf(ACCOUNT_ID, OBJECT_ID, "like")).toBe("present");
        expect(h.connector.reactCount).toBe(1);
        expect(h.connector.queryCount).toBe(0);

        h.clock.set(new Date(Date.parse(approved.expires_at) + 1).toISOString());
        expectSyncCode(
          () => approve(h, { ...inFlightPlan, revision: inFlightPlan.revision + 1 }),
          "revision_conflict",
        );
        expectSyncCode(
          () => approve(h, inFlightPlan),
          "action_already_dispatched",
        );
        expect(currentPlan(h, approved.plan_id)).toStrictEqual(inFlightPlan);
        expect(currentDispatch(h, approved.plan_id)).toStrictEqual(inFlightDispatch);
        expect(h.store.read((tx) => tx.countSocialReactPlans())).toBe(1);
        expect(h.store.read((tx) => tx.countSocialReactDispatches())).toBe(1);
        expect(h.connector.reactCount).toBe(1);
        expect(h.connector.queryCount).toBe(0);
      } finally {
        // 即使红测断言失败，也释放并等待派发，避免关库后仍有异步写入。
        release.resolve();
        await dispatching.catch(() => undefined);
      }

      const outcome = await dispatching;
      const lostReceipt = receipt === "丢回执";
      expect(outcome.connector_called).toBe(true);
      expect(outcome.plan.state).toBe(lostReceipt ? "unknown" : "succeeded");
      expect(outcome.dispatch.state).toBe(outcome.plan.state);
      expect(outcome.dispatch.verification).toBe(lostReceipt ? "inconclusive" : "verified");
      expect(outcome.plan.revision).toBe(approved.revision + 1);
      expect(currentPlan(h, approved.plan_id)).toStrictEqual(outcome.plan);
      expect(currentDispatch(h, approved.plan_id)).toStrictEqual(outcome.dispatch);
      expect(h.connector.queryCount).toBe(lostReceipt ? 0 : 1);
      expectSyncCode(() => approve(h, outcome.plan), "action_already_dispatched");
      expect(currentPlan(h, approved.plan_id)).toStrictEqual(outcome.plan);
      expect(currentDispatch(h, approved.plan_id)).toStrictEqual(outcome.dispatch);

      h.reopen();
      const reconciled = await h.center.reactions.reconcile(TEST_ACTOR, {
        plan_id: approved.plan_id,
      });
      expect(reconciled.state).toBe("succeeded");
      expect(reconciled.verification).toBe("verified");
      expect(reconciled.observed_state).toBe("present");
      const completed = currentPlan(h, approved.plan_id);
      expect(completed.state).toBe("succeeded");
      expect(completed.approval).toStrictEqual(outcome.plan.approval);
      expect(currentDispatch(h, approved.plan_id)).toStrictEqual(reconciled);
      expectSyncCode(() => approve(h, completed), "action_already_dispatched");
      expect(currentPlan(h, approved.plan_id)).toStrictEqual(completed);
      expect(currentDispatch(h, approved.plan_id)).toStrictEqual(reconciled);
      expect(h.connector.queryCount).toBe(1);
      expect(h.connector.reactCount).toBe(1);
      expect(h.connector.changed).toEqual([true]);
      expect(h.connector.stateOf(ACCOUNT_ID, OBJECT_ID, "like")).toBe("present");
    },
  );

  it("派发后批准带 consumed_at，批准修订不变且重启仍可读", async () => {
    const h = harness();
    createAccount(h);
    const { approved } = approveAndPlan(h);
    const approvedRevision = approved.approval?.plan_revision;
    expect(approvedRevision).toBe(1);

    const outcome = await h.center.reactions.dispatch(TEST_ACTOR, {
      plan_id: approved.plan_id,
      expected_revision: approved.revision,
    });

    const plan = currentPlan(h, approved.plan_id);
    expect(plan.state).toBe("succeeded");
    expect(plan.approval?.consumed_at).toBe(h.clock.now());
    expect(plan.approval?.plan_revision).toBe(approvedRevision);
    expect(plan.approval?.payload_digest).toBe(approved.payload_digest);
    expect(outcome.plan.approval?.consumed_at).toBe(h.clock.now());
    expect(h.connector.reactCount).toBe(1);

    h.reopen();
    const reopened = currentPlan(h, approved.plan_id);
    expect(reopened.approval?.consumed_at).toBe(h.clock.now());
    expect(reopened.state).toBe("succeeded");
    expect(h.connector.reactCount).toBe(1);
  });

  it("把已消费批准重新暴露为 approved 计划时拒绝派发，0 次调用", async () => {
    const h = harness();
    createAccount(h);
    const { approved } = approveAndPlan(h);
    await h.center.reactions.dispatch(TEST_ACTOR, {
      plan_id: approved.plan_id,
      expected_revision: approved.revision,
    });

    const tampered = h.store.transaction((tx) => {
      const current = tx.findSocialReactPlan(makePlanId(approved.plan_id));
      if (current === undefined || current.approval === undefined) {
        throw new Error("missing social plan");
      }
      const next: SocialReactPlan = { ...current, state: "approved" };
      tx.updateSocialReactPlan(next, current.revision);
      return next;
    });
    expect(tampered.approval?.consumed_at).toBeDefined();

    await expectCode(
      () =>
        h.center.reactions.dispatch(TEST_ACTOR, {
          plan_id: tampered.plan_id,
          expected_revision: tampered.revision,
        }),
      "approval_consumed",
    );
    expect(h.connector.reactCount).toBe(1);
    expect(h.store.read((tx) => tx.countSocialReactDispatches())).toBe(1);
  });
});

describe("R9 互动反应：安全通知", () => {
  it("派发后只投递安全模板参数，不含对象 id 或反应内容", async () => {
    const h = harness();
    createAccount(h);
    const { approved } = approveAndPlan(h);
    const outcome = await h.center.reactions.dispatch(TEST_ACTOR, {
      plan_id: approved.plan_id,
      expected_revision: approved.revision,
    });

    const relayed = await h.center.notifications.relay(TEST_ACTOR, {});
    expect(relayed.delivered).toBe(1);
    const delivery = h.channel.delivered[0];
    if (delivery === undefined) {
      throw new Error("missing notification");
    }
    expect(delivery.template_id).toBe("action_result");
    expect(delivery.safe_args).toEqual({
      ledger: "social_react",
      action_ref: approved.safe_ref,
      execution_state: "succeeded",
      verification: "verified",
      needs_attention: false,
    });
    const serialized = JSON.stringify(delivery.safe_args);
    expect(serialized).not.toContain(OBJECT_ID);
    expect(serialized).not.toContain("like");
    expect(h.connector.reactCount).toBe(1);

    const status = h.center.reactions.getStatus(TEST_ACTOR, {
      plan_id: outcome.plan.plan_id,
    });
    expect(status.notification).toBe("delivered");
    expect(status.delivery_id).toBeDefined();
  });

  it("通知失败只重试 Delivery，不重复 react", async () => {
    const channel = new FakeNotificationChannel([
      { kind: "failed", code: "delivery_unavailable" },
    ]);
    const h = harness({ channel });
    createAccount(h);
    const { approved } = approveAndPlan(h);
    await h.center.reactions.dispatch(TEST_ACTOR, {
      plan_id: approved.plan_id,
      expected_revision: approved.revision,
    });

    const firstRelay = await h.center.notifications.relay(TEST_ACTOR, {});
    expect(firstRelay.retry_wait).toBe(1);
    const status = h.center.reactions.getStatus(TEST_ACTOR, {
      plan_id: approved.plan_id,
    });
    expect(status.notification).toBe("pending");
    if (status.delivery_id === undefined) {
      throw new Error("missing delivery");
    }
    const retried = await h.center.notifications.retry(TEST_ACTOR, {
      delivery_id: status.delivery_id,
    });
    expect(retried.state).toBe("delivered");
    expect(h.channel.attempts).toBe(2);
    expect(h.connector.reactCount).toBe(1);
  });

  it("核对后验证状态变化会产生新的 Delivery 并保留旧记录", async () => {
    const h = harness();
    createAccount(h);
    h.connector.queueQuery({
      kind: "failed",
      code: "verification_unavailable",
    });
    const { approved } = approveAndPlan(h);
    await h.center.reactions.dispatch(TEST_ACTOR, {
      plan_id: approved.plan_id,
      expected_revision: approved.revision,
    });
    await h.center.notifications.relay(TEST_ACTOR, {});

    h.connector.queueQuery({ kind: "found", state: "present" });
    const reconciled = await h.center.reactions.reconcile(TEST_ACTOR, {
      plan_id: approved.plan_id,
    });
    expect(reconciled.verification).toBe("verified");
    const secondRelay = await h.center.notifications.relay(TEST_ACTOR, {});
    expect(secondRelay.delivered).toBe(1);

    const deliveries = h.store
      .read((tx) => tx.listDeliveries(10))
      .filter((entry) => entry.source_id === approved.plan_id);
    expect(deliveries).toHaveLength(2);
    const latest = h.store.read((tx) =>
      tx.findLatestDeliveryBySource("action", approved.plan_id),
    );
    expect(latest?.safe_args).toMatchObject({
      action_ref: approved.safe_ref,
      verification: "verified",
      needs_attention: false,
    });
    expect(
      deliveries.find(
        (entry) => entry.delivery_id === latest?.supersedes_delivery_id,
      ),
    ).toBeDefined();
    expect(h.connector.reactCount).toBe(1);
  });
});

describe("R9 互动反应：unknown 与恢复", () => {
  it("调用超时落为 unknown，只读查询恢复 verified 且不重复 react", async () => {
    const h = harness({ connectorTimeoutMs: 25 });
    createAccount(h);
    h.connector.queueReact({ kind: "hang" });
    const { approved } = approveAndPlan(h);

    const outcome = await h.center.reactions.dispatch(TEST_ACTOR, {
      plan_id: approved.plan_id,
      expected_revision: approved.revision,
    });
    expect(outcome.plan.state).toBe("unknown");
    expect(outcome.dispatch.verification).toBe("inconclusive");
    expect(h.connector.reactCount).toBe(1);

    h.connector.queueQuery({ kind: "found", state: "present" });
    const reconciled = await h.center.reactions.reconcile(TEST_ACTOR, {
      plan_id: approved.plan_id,
    });
    expect(reconciled.verification).toBe("verified");
    expect(reconciled.state).toBe("succeeded");
    expect(currentPlan(h, approved.plan_id).state).toBe("succeeded");
    expect(currentDispatch(h, approved.plan_id)?.state).toBe("succeeded");
    expect(h.connector.reactCount).toBe(1);
    expect(h.connector.queryCount).toBe(1);
  });

  it("旧版本留下的成功计划/unknown 派发在核对后收敛为 succeeded", async () => {
    const h = harness();
    createAccount(h);
    h.connector.queueReact({ kind: "accepted", changed: true });
    h.connector.queueQuery({ kind: "found", state: "present" });
    const { approved } = approveAndPlan(h);
    const outcome = await h.center.reactions.dispatch(TEST_ACTOR, {
      plan_id: approved.plan_id,
      expected_revision: approved.revision,
    });
    expect(outcome.dispatch.state).toBe("succeeded");

    // 模拟旧实现：核对只把计划改为 succeeded，派发记录仍停留在 unknown。
    h.store.transaction((tx) => {
      const plan = tx.findSocialReactPlan(makePlanId(approved.plan_id));
      const dispatch = tx.findSocialReactDispatchByPlan(
        makePlanId(approved.plan_id),
      );
      if (plan === undefined || dispatch === undefined) {
        throw new Error("missing social records");
      }
      tx.updateSocialReactDispatch(
        {
          ...dispatch,
          revision: dispatch.revision + 1,
          state: "unknown",
          verification: "inconclusive",
          execution_code: "interrupted_needs_review",
          updated_at: h.clock.now(),
        },
        dispatch.revision,
      );
      tx.updateSocialReactPlan(
        { ...plan, revision: plan.revision + 1, updated_at: h.clock.now() },
        plan.revision,
      );
    });

    h.connector.queueQuery({ kind: "found", state: "present" });
    const reconciled = await h.center.reactions.reconcile(TEST_ACTOR, {
      plan_id: approved.plan_id,
    });
    expect(reconciled.verification).toBe("verified");
    expect(reconciled.state).toBe("succeeded");
    expect(currentPlan(h, approved.plan_id).state).toBe("succeeded");
    expect(currentDispatch(h, approved.plan_id)?.state).toBe("succeeded");
    expect(h.connector.reactCount).toBe(1);
  });

  it("查询状态不匹配时保留 mismatch，不自动重试", async () => {
    const h = harness();
    createAccount(h);
    h.connector.queueReact({ kind: "accepted", changed: true });
    h.connector.queueQuery({ kind: "found", state: "absent" });
    const { approved } = approveAndPlan(h);
    const outcome = await h.center.reactions.dispatch(TEST_ACTOR, {
      plan_id: approved.plan_id,
      expected_revision: approved.revision,
    });
    expect(outcome.plan.state).toBe("succeeded");
    expect(outcome.dispatch.verification).toBe("mismatch");
    expect(
      h.center.reactions.getStatus(TEST_ACTOR, { plan_id: approved.plan_id })
        .needs_attention,
    ).toBe(true);

    const reconciled = await h.center.reactions.reconcile(TEST_ACTOR, {
      plan_id: approved.plan_id,
    });
    expect(reconciled.verification).toBe("mismatch");
    expect(h.connector.reactCount).toBe(1);
  });

  it("派发记录停留在 dispatching 时先落 unknown，再只读核对", async () => {
    const h = harness();
    createAccount(h);
    const { approved } = approveAndPlan(h);
    const now = h.clock.now();
    h.store.transaction((tx) => {
      tx.insertSocialReactDispatch({
        dispatch_id: makeIntentId("intent_000001"),
        revision: 1,
        plan_id: approved.plan_id,
        plan_revision: approved.revision,
        operation_id: approved.operation_id,
        account_id: ACCOUNT_ID,
        payload_digest: approved.payload_digest,
        target: approved.target,
        payload: approved.payload,
        state: "dispatching",
        execution_code: "pending",
        verification: "pending",
        created_at: now,
        updated_at: now,
      });
    });
    expect(
      h.center.reactions.getStatus(TEST_ACTOR, { plan_id: approved.plan_id })
        .needs_attention,
    ).toBe(true);

    h.connector.queueQuery({ kind: "found", state: "present" });
    const reconciled = await h.center.reactions.reconcile(TEST_ACTOR, {
      plan_id: approved.plan_id,
    });
    expect(reconciled.verification).toBe("verified");
    expect(currentPlan(h, approved.plan_id).state).toBe("succeeded");
    expect(h.connector.reactCount).toBe(0);
  });

  it("重启后计划与派发记录仍可读", async () => {
    const h = harness();
    createAccount(h);
    const { approved } = approveAndPlan(h);
    const outcome = await h.center.reactions.dispatch(TEST_ACTOR, {
      plan_id: approved.plan_id,
      expected_revision: approved.revision,
    });

    h.reopen();

    const plan = currentPlan(h, approved.plan_id);
    expect(plan.state).toBe("succeeded");
    const dispatch = h.store.read((tx) =>
      tx.findSocialReactDispatchByPlan(makePlanId(approved.plan_id)),
    );
    expect(dispatch?.dispatch_id).toBe(outcome.dispatch.dispatch_id);
    expect(dispatch?.verification).toBe("verified");
    expect(
      h.center.reactions.getStatus(TEST_ACTOR, { plan_id: approved.plan_id })
        .state,
    ).toBe("succeeded");
  });
});

describe("E1-d-27 社交批准提升绑定", () => {
  const OTHER_ACTOR = {
    actor_id: "test-other-workbench",
    surface: "local_workbench",
    verified: true,
  } as const;

  it("批准记录绑定 actor、账户主体、同意版本与独立期限", () => {
    const h = harness();
    createAccount(h);
    const { approved } = approveAndPlan(h);
    const approval = approved.approval;
    if (approval === undefined) {
      throw new Error("missing approval");
    }
    const account = h.store.read((tx) => tx.findAccount(ACCOUNT_ID));
    expect(approval.approver).toEqual({
      actor_id: TEST_ACTOR.actor_id,
      surface: "local_workbench",
      verified: true,
    });
    expect(account).toBeDefined();
    expect(approval.account_subject_ref).toEqual(account?.subject_ref);
    expect(approval.consent_version).toBe(account?.consent_version);
    expect(approval.expires_at).toBeDefined();
    expect(Date.parse(approval.expires_at ?? "")).toBeLessThanOrEqual(
      Date.parse(approval.approved_at) + 15 * 60 * 1000,
    );
    expect(h.connector.reactCount).toBe(0);
  });

  it("派发 actor 与批准人不一致时 actor_mismatch，0 次调用", async () => {
    const h = harness();
    createAccount(h);
    const { prepared, approved } = approveAndPlan(h);

    await expectCode(
      () =>
        h.center.reactions.dispatch(OTHER_ACTOR, {
          plan_id: approved.plan_id,
          expected_revision: approved.revision,
        }),
      "actor_mismatch",
    );
    expect(h.connector.reactCount).toBe(0);
    expect(h.store.read((tx) => tx.countSocialReactDispatches())).toBe(0);
    expect(currentPlan(h, prepared.plan_id).state).toBe("approved");
  });

  it("批准后计划同意版本漂移时拒绝派发", async () => {
    const h = harness();
    createAccount(h);
    const { prepared, approved } = approveAndPlan(h);
    h.store.transaction((tx) => {
      const current = tx.findSocialReactPlan(makePlanId(prepared.plan_id));
      if (current === undefined) {
        throw new Error("missing plan");
      }
      tx.updateSocialReactPlan(
        { ...current, consent_version: 2, updated_at: h.clock.now() },
        current.revision,
      );
    });

    await expectCode(
      () =>
        h.center.reactions.dispatch(TEST_ACTOR, {
          plan_id: approved.plan_id,
          expected_revision: approved.revision,
        }),
      "stale_approval",
    );
    expect(h.connector.reactCount).toBe(0);
  });

  it("批准自身期限已到而计划未到时报 approval_expired", async () => {
    const h = harness();
    createAccount(h);
    const { prepared, approved } = approveAndPlan(h);
    h.store.transaction((tx) => {
      const current = tx.findSocialReactPlan(makePlanId(prepared.plan_id));
      if (current === undefined || current.approval === undefined) {
        throw new Error("missing plan approval");
      }
      tx.updateSocialReactPlan(
        {
          ...current,
          approval: { ...current.approval, expires_at: h.clock.now() },
        },
        current.revision,
      );
    });

    await expectCode(
      () =>
        h.center.reactions.dispatch(TEST_ACTOR, {
          plan_id: approved.plan_id,
          expected_revision: approved.revision,
        }),
      "approval_expired",
    );
    expect(h.connector.reactCount).toBe(0);
    expect(currentPlan(h, prepared.plan_id).state).toBe("approved");
  });

  it("旧批准不能派发；重新批准后保持已批准状态并可派发一次", async () => {
    const h = harness();
    createAccount(h);
    const { prepared, approved } = approveAndPlan(h);
    const injected = h.store.transaction((tx) => {
      const current = tx.findSocialReactPlan(makePlanId(prepared.plan_id));
      if (current === undefined || current.approval === undefined) {
        throw new Error("missing plan approval");
      }
      const legacy = {
        approved_by: current.approval.approved_by,
        approved_at: current.approval.approved_at,
        plan_revision: current.approval.plan_revision,
        payload_digest: current.approval.payload_digest,
      };
      tx.updateSocialReactPlan(
        { ...current, approval: legacy },
        current.revision,
      );
      const updated = tx.findSocialReactPlan(makePlanId(prepared.plan_id));
      if (updated === undefined) {
        throw new Error("missing updated plan");
      }
      return updated;
    });

    await expectCode(
      () =>
        h.center.reactions.dispatch(TEST_ACTOR, {
          plan_id: approved.plan_id,
          expected_revision: approved.revision,
        }),
      "stale_approval",
    );
    expect(h.connector.reactCount).toBe(0);

    const reapproved = h.center.reactions.approve(TEST_ACTOR, {
      plan_id: prepared.plan_id,
      expected_revision: injected.revision,
    });
    expect(reapproved.state).toBe("approved");
    expect(reapproved.revision).toBe(injected.revision + 1);
    expect(reapproved.approval?.approver?.verified).toBe(true);

    const outcome = await h.center.reactions.dispatch(TEST_ACTOR, {
      plan_id: prepared.plan_id,
      expected_revision: reapproved.revision,
    });
    expect(outcome.plan.state).toBe("succeeded");
    expect(h.connector.reactCount).toBe(1);
  });
});

describe("E1-d-28 内嵌批准 nonce", () => {
  it("批准签发私有 nonce；派发只消费一次且明文不进入结果或日志", async () => {
    const h = harness();
    createAccount(h);
    const approved = approveAndPlan(h).approved;
    const nonce = approved.approval?.nonce_ref;
    if (nonce === undefined) {
      throw new Error("missing nonce");
    }
    expect(nonce).toMatchObject({
      object_kind: "approval_nonce",
      sensitivity: "private",
      generation: 1,
      object_revision: 1,
    });
    const nonceText = h.store.read((tx) => tx.getObject(nonce).content);
    expect(nonceText.length).toBeGreaterThan(0);

    const outcome = await h.center.reactions.dispatch(TEST_ACTOR, {
      plan_id: approved.plan_id,
      expected_revision: approved.revision,
    });

    expect(outcome.plan.state).toBe("succeeded");
    expect(outcome.plan.approval?.nonce_ref).toEqual(nonce);
    expect(h.connector.reactCount).toBe(1);
    expect(JSON.stringify(outcome)).not.toContain(nonceText);
    expect(h.logLines.join("\n")).not.toContain(nonceText);
    expect(nonceText).not.toContain(nonce.object_id);

    const consumed = currentPlan(h, approved.plan_id);
    expect(consumed.approval?.consumed_at).toBe(h.clock.now());
    await expectCode(
      () =>
        h.center.reactions.dispatch(TEST_ACTOR, {
          plan_id: approved.plan_id,
          expected_revision: consumed.revision,
        }),
      "action_already_dispatched",
    );
    expect(h.connector.reactCount).toBe(1);
  });

  it("缺少 nonce 的旧批准零远端调用；重新批准签发新 nonce 后只派发一次", async () => {
    const h = harness();
    createAccount(h);
    const approved = approveAndPlan(h).approved;
    const firstNonce = approved.approval?.nonce_ref;
    if (firstNonce === undefined) {
      throw new Error("missing nonce");
    }
    const legacy = h.store.transaction((tx) => {
      const current = tx.findSocialReactPlan(makePlanId(approved.plan_id));
      if (current === undefined || current.approval === undefined) {
        throw new Error("missing social plan");
      }
      const approval: SocialReactApproval = {
        approved_by: current.approval.approved_by,
        approved_at: current.approval.approved_at,
        approver: current.approval.approver,
        account_subject_ref: current.approval.account_subject_ref,
        consent_version: current.approval.consent_version,
        policy_version: EMBEDDED_APPROVAL_POLICY_VERSION,
        plan_revision: current.approval.plan_revision,
        payload_digest: current.approval.payload_digest,
        expires_at: current.approval.expires_at,
      };
      tx.updateSocialReactPlan({ ...current, approval }, current.revision);
      const updated = tx.findSocialReactPlan(makePlanId(approved.plan_id));
      if (updated === undefined) {
        throw new Error("missing updated social plan");
      }
      return updated;
    });

    const error = await expectCode(
      () =>
        h.center.reactions.dispatch(TEST_ACTOR, {
          plan_id: approved.plan_id,
          expected_revision: legacy.revision,
        }),
      "stale_approval",
    );
    expect(error.message).toContain("nonce");
    expect(h.connector.reactCount).toBe(0);
    expect(currentDispatch(h, approved.plan_id)).toBeUndefined();

    const reapproved = h.center.reactions.approve(TEST_ACTOR, {
      plan_id: approved.plan_id,
      expected_revision: legacy.revision,
    });
    expect(reapproved.approval?.nonce_ref).toBeDefined();
    expect(reapproved.approval?.nonce_ref?.object_id).not.toBe(
      firstNonce.object_id,
    );

    const outcome = await h.center.reactions.dispatch(TEST_ACTOR, {
      plan_id: approved.plan_id,
      expected_revision: reapproved.revision,
    });
    expect(outcome.plan.state).toBe("succeeded");
    expect(h.connector.reactCount).toBe(1);
  });

  it("nonce 对象不可用时失败关闭，且允许重新批准恢复", async () => {
    const h = harness();
    createAccount(h);
    const approved = approveAndPlan(h).approved;
    const nonce = approved.approval?.nonce_ref;
    if (nonce === undefined) {
      throw new Error("missing nonce");
    }
    expect(h.store.transaction((tx) => tx.deleteObject(nonce))).toBe("deleted");

    await expectCode(
      () =>
        h.center.reactions.dispatch(TEST_ACTOR, {
          plan_id: approved.plan_id,
          expected_revision: approved.revision,
        }),
      "stale_approval",
    );
    expect(h.connector.reactCount).toBe(0);
    expect(currentDispatch(h, approved.plan_id)).toBeUndefined();

    const reapproved = h.center.reactions.approve(TEST_ACTOR, {
      plan_id: approved.plan_id,
      expected_revision: approved.revision,
    });
    expect(reapproved.revision).toBe(approved.revision + 1);
    expect(reapproved.approval?.nonce_ref?.object_id).not.toBe(
      nonce.object_id,
    );

    const outcome = await h.center.reactions.dispatch(TEST_ACTOR, {
      plan_id: approved.plan_id,
      expected_revision: reapproved.revision,
    });
    expect(outcome.plan.state).toBe("succeeded");
    expect(h.connector.reactCount).toBe(1);
  });

  it("nonce 引用随库持久化，重启后仍只派发一次", async () => {
    const h = harness();
    createAccount(h);
    const approved = approveAndPlan(h).approved;
    const nonce = approved.approval?.nonce_ref;
    if (nonce === undefined) {
      throw new Error("missing nonce");
    }

    h.reopen();
    const outcome = await h.center.reactions.dispatch(TEST_ACTOR, {
      plan_id: approved.plan_id,
      expected_revision: approved.revision,
    });
    expect(outcome.plan.state).toBe("succeeded");
    expect(outcome.plan.approval?.nonce_ref).toEqual(nonce);
    expect(h.connector.reactCount).toBe(1);

    await expectCode(
      () =>
        h.center.reactions.dispatch(TEST_ACTOR, {
          plan_id: approved.plan_id,
          expected_revision: outcome.plan.revision,
        }),
      "action_already_dispatched",
    );
    expect(h.connector.reactCount).toBe(1);
  });
});

describe("E1-d-29 内嵌批准策略版本", () => {
  it("批准签发时绑定当前策略版本", () => {
    const h = harness();
    createAccount(h);
    const { approved } = approveAndPlan(h);
    expect(approved.approval?.policy_version).toBe(
      EMBEDDED_APPROVAL_POLICY_VERSION,
    );
  });

  it("策略版本漂移的批准零远端调用；重新批准恢复后只派发一次", async () => {
    const h = harness();
    createAccount(h);
    const { prepared } = approveAndPlan(h);
    const drifted = h.store.transaction((tx) => {
      const current = tx.findSocialReactPlan(makePlanId(prepared.plan_id));
      if (current === undefined || current.approval === undefined) {
        throw new Error("missing plan approval");
      }
      tx.updateSocialReactPlan(
        {
          ...current,
          approval: {
            ...current.approval,
            policy_version: EMBEDDED_APPROVAL_POLICY_VERSION + 1,
          },
        },
        current.revision,
      );
      const updated = tx.findSocialReactPlan(makePlanId(prepared.plan_id));
      if (updated === undefined) {
        throw new Error("missing updated plan");
      }
      return updated;
    });

    const error = await expectCode(
      () =>
        h.center.reactions.dispatch(TEST_ACTOR, {
          plan_id: prepared.plan_id,
          expected_revision: drifted.revision,
        }),
      "approval_invalidated",
    );
    expect(error.message).toContain("安全策略");
    expect(h.connector.reactCount).toBe(0);
    expect(currentDispatch(h, prepared.plan_id)).toBeUndefined();

    const reapproved = h.center.reactions.approve(TEST_ACTOR, {
      plan_id: prepared.plan_id,
      expected_revision: drifted.revision,
    });
    expect(reapproved.revision).toBe(drifted.revision + 1);
    expect(reapproved.approval?.policy_version).toBe(
      EMBEDDED_APPROVAL_POLICY_VERSION,
    );

    const outcome = await h.center.reactions.dispatch(TEST_ACTOR, {
      plan_id: prepared.plan_id,
      expected_revision: reapproved.revision,
    });
    expect(outcome.plan.state).toBe("succeeded");
    expect(h.connector.reactCount).toBe(1);
  });

  it("缺少策略版本的旧批准以 stale_approval 拒绝，重新批准补齐后可派发", async () => {
    const h = harness();
    createAccount(h);
    const { prepared } = approveAndPlan(h);
    const legacy = h.store.transaction((tx) => {
      const current = tx.findSocialReactPlan(makePlanId(prepared.plan_id));
      if (current === undefined || current.approval === undefined) {
        throw new Error("missing plan approval");
      }
      const { policy_version: _omitted, ...legacyApproval } = current.approval;
      tx.updateSocialReactPlan(
        { ...current, approval: legacyApproval },
        current.revision,
      );
      const updated = tx.findSocialReactPlan(makePlanId(prepared.plan_id));
      if (updated === undefined) {
        throw new Error("missing updated plan");
      }
      return updated;
    });

    const error = await expectCode(
      () =>
        h.center.reactions.dispatch(TEST_ACTOR, {
          plan_id: prepared.plan_id,
          expected_revision: legacy.revision,
        }),
      "stale_approval",
    );
    expect(error.message).toContain("策略版本");
    expect(h.connector.reactCount).toBe(0);
    expect(currentDispatch(h, prepared.plan_id)).toBeUndefined();

    const reapproved = h.center.reactions.approve(TEST_ACTOR, {
      plan_id: prepared.plan_id,
      expected_revision: legacy.revision,
    });
    expect(reapproved.approval?.policy_version).toBe(
      EMBEDDED_APPROVAL_POLICY_VERSION,
    );

    const outcome = await h.center.reactions.dispatch(TEST_ACTOR, {
      plan_id: prepared.plan_id,
      expected_revision: reapproved.revision,
    });
    expect(outcome.plan.state).toBe("succeeded");
    expect(h.connector.reactCount).toBe(1);
  });
});

describe("NEXT-02 互动反应：统一派发前置检查", () => {
  it("统一检查未通过时零写入、零调用，批准未消费", async () => {
    const h = harness();
    createAccount(h);
    const seen: { planId: string; digest: string }[] = [];
    const reactions = new SocialReactService({
      deps: h.deps,
      connector: h.connector,
      registry: h.registry,
      notifications: h.center.notifications,
      lock: new KeyedLock(),
      dispatchReadiness: {
        assertReady(_actor, planId, digest) {
          seen.push({ planId, digest });
          throw new AppError("precondition_failed", "统一前置检查未通过");
        },
      },
    });
    const prepared = reactions.prepare(TEST_ACTOR, prepareInput());
    const approved = reactions.approve(TEST_ACTOR, {
      plan_id: prepared.plan_id,
      expected_revision: prepared.revision,
    });

    await expectCode(
      () =>
        reactions.dispatch(TEST_ACTOR, {
          plan_id: approved.plan_id,
          expected_revision: approved.revision,
        }),
      "precondition_failed",
    );

    expect(seen).toEqual([
      { planId: approved.plan_id, digest: approved.payload_digest },
    ]);
    expect(h.connector.reactCount).toBe(0);
    expect(h.connector.queryCount).toBe(0);
    expect(h.store.read((tx) => tx.countSocialReactDispatches())).toBe(0);
    const stored = currentPlan(h, approved.plan_id);
    expect(stored.state).toBe("approved");
    expect(stored.revision).toBe(approved.revision);
    expect(stored.approval?.consumed_at).toBeUndefined();
  });
});
