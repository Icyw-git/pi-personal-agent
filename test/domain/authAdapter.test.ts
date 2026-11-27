/**
 * NEXT-08 切片 1：认证适配纯评估（离线 L0）。
 *
 * 只比较清单、manifest 与策略声明，不调用任何策略方法或网络。
 */

import { describe, expect, it } from "vitest";
import type {
  AuthCapability,
  AuthStrategyDescriptor,
} from "../../src/contracts/auth.js";
import type {
  AuthAdapterProfile,
  AuthAdapterResponseMode,
} from "../../src/contracts/authAdapter.js";
import type { ConnectorManifest } from "../../src/contracts/connector.js";
import {
  evaluateAuthAdapter,
  requiredAuthAdapterCapabilities,
  type AuthAdapterStrategyFacts,
} from "../../src/domain/authAdapter.js";

const MANIFEST: ConnectorManifest = {
  connector_id: "fake-email",
  service: "email",
  display_name: "合成邮件",
  auth_kind: "password",
  capabilities: ["email.read", "email.send"],
  allowed_hosts: ["example.test"],
  receipt_query: true,
};

const DESCRIPTOR: AuthStrategyDescriptor = {
  strategy_id: "synthetic-password-v1",
  auth_kind: "password",
  transport: "network",
  capabilities: ["begin", "complete", "revoke", "verify_subject"],
  challenge_ttl_ms: 5 * 60 * 1000,
  session_ttl_ms: 4 * 60 * 60 * 1000,
  refresh_margin_ms: 0,
};

function profile(
  overrides: Partial<AuthAdapterProfile> = {},
): AuthAdapterProfile {
  return {
    profile_id: "email-read-v1",
    service: "email",
    connector_id: "fake-email",
    auth_kind: "password",
    purpose: "read",
    strategy_id: "synthetic-password-v1",
    response_mode: "bounded_read_only",
    challenge_ttl_max_ms: 10 * 60 * 1000,
    session_ttl_max_ms: 4 * 60 * 60 * 1000,
    refresh_required: false,
    min_refresh_margin_ms: 0,
    ...overrides,
  };
}

function strategy(
  overrides: Partial<AuthStrategyDescriptor> = {},
  effective?: readonly AuthCapability[],
): AuthAdapterStrategyFacts {
  const descriptor: AuthStrategyDescriptor = {
    ...DESCRIPTOR,
    ...overrides,
  };
  return {
    descriptor,
    effective_capabilities: effective ?? [...descriptor.capabilities],
  };
}

describe("requiredAuthAdapterCapabilities", () => {
  it("读写用途都要求主体核对，写入额外要求撤销", () => {
    expect(requiredAuthAdapterCapabilities("read")).toEqual([
      "begin",
      "complete",
      "verify_subject",
    ]);
    expect(requiredAuthAdapterCapabilities("write")).toEqual([
      "begin",
      "complete",
      "verify_subject",
      "revoke",
    ]);
  });
});

describe("evaluateAuthAdapter", () => {
  it("声明自洽且为网络传输时返回 ready", () => {
    const result = evaluateAuthAdapter({
      profile: profile(),
      manifest: MANIFEST,
      strategy: strategy(),
      duplicate: false,
    });
    expect(result.blockers).toEqual([]);
    expect(result.missing_capabilities).toEqual([]);
    expect(result.observed).toMatchObject({
      auth_kind: "password",
      transport: "network",
      session_ttl_ms: DESCRIPTOR.session_ttl_ms,
    });
  });

  it("未注册连接器与策略分别给出稳定阻断", () => {
    const result = evaluateAuthAdapter({
      profile: profile(),
      duplicate: false,
    });
    expect(result.blockers).toEqual([
      "unknown_connector",
      "unknown_strategy",
    ]);
    expect(result.observed).toBeUndefined();
  });

  it("服务与认证种类不一致时同时报告连接器与策略漂移", () => {
    const result = evaluateAuthAdapter({
      profile: profile({ auth_kind: "oauth2" }),
      manifest: { ...MANIFEST, service: "social", auth_kind: "qr_session" },
      strategy: strategy({ auth_kind: "personal_access_token" }),
      duplicate: false,
    });
    expect(result.blockers).toEqual([
      "connector_service_mismatch",
      "connector_auth_mismatch",
      "strategy_auth_mismatch",
    ]);
  });

  it("按用途计算缺失能力：读取缺主体核对、写入缺撤销", () => {
    const read = evaluateAuthAdapter({
      profile: profile(),
      manifest: MANIFEST,
      strategy: strategy({}, ["begin", "complete", "revoke"]),
      duplicate: false,
    });
    expect(read.blockers).toEqual(["capability_missing"]);
    expect(read.missing_capabilities).toEqual(["verify_subject"]);

    const write = evaluateAuthAdapter({
      profile: profile({
        purpose: "write",
        response_mode: "write_readback" satisfies AuthAdapterResponseMode,
      }),
      manifest: MANIFEST,
      strategy: strategy({}, ["begin", "complete", "verify_subject"]),
      duplicate: false,
    });
    expect(write.blockers).toEqual(["capability_missing"]);
    expect(write.missing_capabilities).toEqual(["revoke"]);
  });

  it("短期限服务缺少刷新或余量不足时分别阻断", () => {
    const missing = evaluateAuthAdapter({
      profile: profile({
        refresh_required: true,
        min_refresh_margin_ms: 60_000,
      }),
      manifest: MANIFEST,
      strategy: strategy({}, ["begin", "complete", "revoke", "verify_subject"]),
      duplicate: false,
    });
    expect(missing.blockers).toEqual(["refresh_missing"]);

    const withRefresh = [...DESCRIPTOR.capabilities, "refresh"] as const;

    const insufficient = evaluateAuthAdapter({
      profile: profile({
        refresh_required: true,
        min_refresh_margin_ms: 60_000,
      }),
      manifest: MANIFEST,
      strategy: strategy(
        { capabilities: withRefresh, refresh_margin_ms: 30_000 },
        withRefresh,
      ),
      duplicate: false,
    });
    expect(insufficient.blockers).toEqual(["refresh_margin_insufficient"]);

    const enough = evaluateAuthAdapter({
      profile: profile({
        refresh_required: true,
        min_refresh_margin_ms: 60_000,
      }),
      manifest: MANIFEST,
      strategy: strategy(
        { capabilities: withRefresh, refresh_margin_ms: 60_000 },
        withRefresh,
      ),
      duplicate: false,
    });
    expect(enough.blockers).toEqual([]);
  });

  it("合成传输、期限越界与重复清单按固定顺序输出", () => {
    const result = evaluateAuthAdapter({
      profile: profile(),
      manifest: MANIFEST,
      strategy: strategy({
        transport: "synthetic",
        session_ttl_ms: 5 * 60 * 60 * 1000,
        challenge_ttl_ms: 30 * 60 * 1000,
      }),
      duplicate: true,
    });
    expect(result.blockers).toEqual([
      "synthetic_transport",
      "session_ttl_exceeded",
      "challenge_ttl_exceeded",
      "duplicate_profile",
    ]);
  });
});
