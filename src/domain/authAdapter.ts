/**
 * NEXT-08 切片 1：认证适配清单的纯评估。
 *
 * 只比较清单、连接器 manifest 与策略声明；不读取时钟、不访问存储、
 * 不持有令牌，也不调用策略方法。阻断原因按契约中的固定顺序输出。
 */

import type {
  AuthCapability,
  AuthSessionPurpose,
  AuthStrategyDescriptor,
} from "../contracts/auth.js";
import { AUTH_CAPABILITIES } from "../contracts/auth.js";
import type {
  AuthAdapterBlocker,
  AuthAdapterObservedStrategy,
  AuthAdapterProfile,
} from "../contracts/authAdapter.js";
import { AUTH_ADAPTER_BLOCKERS } from "../contracts/authAdapter.js";
import type { ConnectorManifest } from "../contracts/connector.js";

/** 服务侧归一化后的策略事实：descriptor + 实际可调用的能力交集。 */
export interface AuthAdapterStrategyFacts {
  readonly descriptor: AuthStrategyDescriptor;
  readonly effective_capabilities: readonly AuthCapability[];
}

export interface AuthAdapterEvaluationFacts {
  readonly profile: AuthAdapterProfile;
  readonly manifest?: ConnectorManifest | undefined;
  readonly strategy?: AuthAdapterStrategyFacts | undefined;
  /** 同一 service + connector_id + purpose 是否被多条清单重复声明。 */
  readonly duplicate: boolean;
}

export interface AuthAdapterEvaluation {
  readonly blockers: readonly AuthAdapterBlocker[];
  readonly missing_capabilities: readonly AuthCapability[];
  readonly observed?: AuthAdapterObservedStrategy | undefined;
}

/**
 * 按用途推导必需能力：读写都需要开始、完成与主体核对；
 * 写入额外要求可撤销，避免无法停止的长期写许可。
 */
export function requiredAuthAdapterCapabilities(
  purpose: AuthSessionPurpose,
): readonly AuthCapability[] {
  return purpose === "read"
    ? ["begin", "complete", "verify_subject"]
    : ["begin", "complete", "verify_subject", "revoke"];
}

export function evaluateAuthAdapter(
  facts: AuthAdapterEvaluationFacts,
): AuthAdapterEvaluation {
  const blockers = new Set<AuthAdapterBlocker>();
  const missing = new Set<AuthCapability>();
  const { profile, manifest, strategy } = facts;

  if (manifest === undefined) {
    blockers.add("unknown_connector");
  } else {
    if (manifest.service !== profile.service) {
      blockers.add("connector_service_mismatch");
    }
    if (manifest.auth_kind !== profile.auth_kind) {
      blockers.add("connector_auth_mismatch");
    }
  }

  let observed: AuthAdapterObservedStrategy | undefined;
  if (strategy === undefined) {
    blockers.add("unknown_strategy");
  } else {
    const descriptor = strategy.descriptor;
    observed = {
      auth_kind: descriptor.auth_kind,
      transport: descriptor.transport,
      capabilities: [...descriptor.capabilities],
      challenge_ttl_ms: descriptor.challenge_ttl_ms,
      session_ttl_ms: descriptor.session_ttl_ms,
      refresh_margin_ms: descriptor.refresh_margin_ms,
    };
    if (descriptor.auth_kind !== profile.auth_kind) {
      blockers.add("strategy_auth_mismatch");
    }
    if (descriptor.transport !== "network") {
      blockers.add("synthetic_transport");
    }
    if (descriptor.session_ttl_ms > profile.session_ttl_max_ms) {
      blockers.add("session_ttl_exceeded");
    }
    if (descriptor.challenge_ttl_ms > profile.challenge_ttl_max_ms) {
      blockers.add("challenge_ttl_exceeded");
    }

    const effective = new Set(strategy.effective_capabilities);
    for (const capability of requiredAuthAdapterCapabilities(profile.purpose)) {
      if (!effective.has(capability)) {
        missing.add(capability);
      }
    }
    if (missing.size > 0) {
      blockers.add("capability_missing");
    }

    if (profile.refresh_required) {
      if (!effective.has("refresh")) {
        blockers.add("refresh_missing");
      } else if (
        descriptor.refresh_margin_ms < profile.min_refresh_margin_ms
      ) {
        blockers.add("refresh_margin_insufficient");
      }
    }
  }

  if (facts.duplicate) {
    blockers.add("duplicate_profile");
  }

  return {
    blockers: AUTH_ADAPTER_BLOCKERS.filter((blocker) =>
      blockers.has(blocker),
    ),
    missing_capabilities: AUTH_CAPABILITIES.filter((capability) =>
      missing.has(capability),
    ),
    ...(observed === undefined ? {} : { observed }),
  };
}
