/**
 * NEXT-08 切片 1：按服务的认证适配就绪核对（离线 L0）。
 *
 * 使用合成连接器注册表、fake 认证策略与固定时钟；不读取凭据、不打开
 * 网络、不调用策略方法、不写数据库。`ready` 只表示清单与声明自洽。
 */

import { afterEach, describe, expect, it } from "vitest";
import { createAuthAdapterReadinessService } from "../../src/application/services.js";
import {
  FakeAuthStrategy,
  type FakeAuthStrategyOptions,
} from "../../src/adapters/fake/fakeAuthStrategy.js";
import type { AuthAdapterProfile } from "../../src/contracts/authAdapter.js";
import { AppError } from "../../src/contracts/errors.js";
import {
  createHarness,
  TEST_ACTOR,
  type Harness,
  type HarnessOptions,
} from "../support/harness.js";

function profile(
  overrides: Partial<AuthAdapterProfile> = {},
): AuthAdapterProfile {
  return {
    profile_id: "email-read-v1",
    service: "email",
    connector_id: "fake-email",
    auth_kind: "password",
    purpose: "read",
    strategy_id: "synthetic-password-network",
    response_mode: "bounded_read_only",
    challenge_ttl_max_ms: 10 * 60 * 1000,
    session_ttl_max_ms: 4 * 60 * 60 * 1000,
    refresh_required: false,
    min_refresh_margin_ms: 0,
    ...overrides,
  };
}

function networkStrategy(
  overrides: FakeAuthStrategyOptions = {},
): FakeAuthStrategy {
  return new FakeAuthStrategy({ transport: "network", ...overrides });
}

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
    const appError = error as AppError;
    expect(appError.code).toBe(code);
    return appError;
  }
  throw new Error(`expected ${code}`);
}

describe("AuthAdapterReadinessService", () => {
  it("按服务排序返回只读清单，缺失与能力不足分别阻断", () => {
    const h = harness();
    const ready = networkStrategy({
      strategy_id: "synthetic-password-network",
    });
    const noVerify = networkStrategy({
      strategy_id: "synthetic-password-no-verify",
      capabilities: ["begin", "complete", "revoke"],
    });
    const pat = networkStrategy({
      strategy_id: "synthetic-pat-network",
      auth_kind: "personal_access_token",
    });
    const service = createAuthAdapterReadinessService(
      h.deps,
      h.registry,
      [ready, noVerify, pat],
      [
        profile({ profile_id: "social-read-v1", service: "social", connector_id: "fake-social", strategy_id: "synthetic-password-no-verify" }),
        profile(),
        profile({
          profile_id: "course-read-v1",
          service: "course",
          connector_id: "canvas-course",
          auth_kind: "personal_access_token",
          strategy_id: "synthetic-pat-network",
        }),
      ],
    );

    h.logLines.length = 0;
    const view = service.list(TEST_ACTOR);

    expect(view.real_execution).toBe("not_run");
    expect(view.ready).toBe(1);
    expect(view.blocked).toBe(2);
    expect(view.entries.map((entry) => entry.profile_id)).toEqual([
      "course-read-v1",
      "email-read-v1",
      "social-read-v1",
    ]);

    const email = view.entries[1];
    expect(email?.state).toBe("ready");
    expect(email?.observed?.transport).toBe("network");

    const social = view.entries[2];
    expect(social?.state).toBe("blocked");
    expect(social?.blockers).toEqual(["capability_missing"]);
    expect(social?.missing_capabilities).toEqual(["verify_subject"]);

    const course = view.entries[0];
    expect(course?.state).toBe("blocked");
    expect(course?.blockers).toEqual(["unknown_connector"]);

    for (const strategy of [ready, noVerify, pat]) {
      expect(strategy.counters).toEqual({
        begin: 0,
        complete: 0,
        refresh: 0,
        revoke: 0,
        verify_subject: 0,
      });
    }
    expect(h.connector.sent).toEqual([]);
    expect(h.socialConnector.sent).toEqual([]);

    const logs = h.logLines.join("\n");
    expect(logs).toContain("getAuthAdapterReadiness");
    expect(logs).not.toContain("fake-email");
    expect(logs).not.toContain("synthetic-password-network");
    expect(logs).not.toContain("fake-social");
  });

  it("同一服务、连接器与用途重复声明时双方都阻断", () => {
    const h = harness();
    const strategy = networkStrategy({
      strategy_id: "synthetic-password-network",
    });
    const service = createAuthAdapterReadinessService(
      h.deps,
      h.registry,
      [strategy],
      [
        profile({ profile_id: "email-read-a" }),
        profile({ profile_id: "email-read-b" }),
      ],
    );

    const view = service.list(TEST_ACTOR);
    expect(view.ready).toBe(0);
    expect(view.blocked).toBe(2);
    for (const entry of view.entries) {
      expect(entry.blockers).toEqual(["duplicate_profile"]);
    }
  });

  it("合成传输不会被报告为真实适配就绪", () => {
    const h = harness();
    const synthetic = new FakeAuthStrategy({
      strategy_id: "synthetic-password-local",
      transport: "synthetic",
    });
    const service = createAuthAdapterReadinessService(
      h.deps,
      h.registry,
      [synthetic],
      [
        profile({
          profile_id: "email-write-v1",
          purpose: "write",
          response_mode: "write_readback",
          strategy_id: "synthetic-password-local",
        }),
      ],
    );

    const view = service.list(TEST_ACTOR);
    expect(view.entries[0]?.state).toBe("blocked");
    expect(view.entries[0]?.blockers).toEqual(["synthetic_transport"]);
  });

  it("构造期拒绝自相矛盾的清单与重复标识", () => {
    const h = harness();
    const strategy = networkStrategy({
      strategy_id: "synthetic-password-network",
    });

    expectCode(
      () =>
        createAuthAdapterReadinessService(h.deps, h.registry, [strategy], [
          profile({ response_mode: "write_readback" }),
        ]),
      "invalid_request",
    );
    expectCode(
      () =>
        createAuthAdapterReadinessService(h.deps, h.registry, [strategy], [
          profile({ refresh_required: true, min_refresh_margin_ms: 0 }),
        ]),
      "invalid_request",
    );
    expectCode(
      () =>
        createAuthAdapterReadinessService(h.deps, h.registry, [strategy], [
          profile({ min_refresh_margin_ms: 1_000 }),
        ]),
      "invalid_request",
    );
    expectCode(
      () =>
        createAuthAdapterReadinessService(h.deps, h.registry, [strategy], [
          profile(),
          profile({ strategy_id: "synthetic-password-other" }),
        ]),
      "invalid_request",
    );
    expectCode(
      () =>
        createAuthAdapterReadinessService(
          h.deps,
          h.registry,
          [strategy, networkStrategy({ strategy_id: "synthetic-password-network" })],
          [],
        ),
      "invalid_request",
    );
  });

  it("只接受本机已解锁工作台 actor", () => {
    const h = harness();
    const service = createAuthAdapterReadinessService(
      h.deps,
      h.registry,
      [networkStrategy({ strategy_id: "synthetic-password-network" })],
      [profile()],
    );

    expectCode(
      () =>
        service.list({
          actor_id: "paired-device:demo",
          surface: "paired_device",
          verified: true,
        }),
      "forbidden",
    );
    expectCode(() => service.list({}), "forbidden");
  });
});
