/**
 * NEXT-08 切片 1：按服务的认证适配就绪核对。
 *
 * 服务只读取宿主注入的连接器注册表与认证策略声明，返回只读清单；
 * 不调用策略方法、不读取凭据、不打开网络、不写数据库。`ready` 只表示
 * 清单与声明在当前进程内自洽，真实认证执行仍由 GATE-02/GATE-04 单独授权。
 */

import type {
  AuthAdapterReadinessEntry,
  AuthAdapterReadinessView,
  AuthAdapterProfile,
} from "../contracts/authAdapter.js";
import { authAdapterProfileSchema } from "../contracts/authAdapter.js";
import type { AuthCapability } from "../contracts/auth.js";
import { AppError } from "../contracts/errors.js";
import { parseInput } from "../contracts/schemas.js";
import {
  evaluateAuthAdapter,
  type AuthAdapterStrategyFacts,
} from "../domain/authAdapter.js";
import type { AuthStrategy } from "../ports/authStrategy.js";
import type { ConnectorRegistry } from "./connectorRegistry.js";
import {
  requireActor,
  runCommand,
  type ApplicationDeps,
} from "./support.js";

export interface AuthAdapterReadinessServiceOptions {
  readonly deps: ApplicationDeps;
  readonly registry: ConnectorRegistry;
  readonly strategies: readonly AuthStrategy[];
  readonly profiles: readonly unknown[];
}

export class AuthAdapterReadinessService {
  private readonly deps: ApplicationDeps;
  private readonly registry: ConnectorRegistry;
  private readonly strategies: ReadonlyMap<string, AuthStrategy>;
  private readonly profiles: readonly AuthAdapterProfile[];

  constructor(options: AuthAdapterReadinessServiceOptions) {
    this.deps = options.deps;
    this.registry = options.registry;

    const strategies = new Map<string, AuthStrategy>();
    for (const strategy of options.strategies) {
      const strategyId = strategy.descriptor.strategy_id;
      if (strategies.has(strategyId)) {
        throw new AppError("invalid_request", "认证策略标识重复");
      }
      strategies.set(strategyId, strategy);
    }
    this.strategies = strategies;

    const profiles: AuthAdapterProfile[] = [];
    const profileIds = new Set<string>();
    for (const candidate of options.profiles) {
      const profile = parseInput(authAdapterProfileSchema, candidate);
      if (profileIds.has(profile.profile_id)) {
        throw new AppError("invalid_request", "认证适配清单标识重复");
      }
      profileIds.add(profile.profile_id);
      profiles.push(Object.freeze(profile));
    }
    this.profiles = Object.freeze(profiles);
  }

  /** 只读清单：不含秘密、账号主体、凭据标识或真实执行结果。 */
  list(actor: unknown): AuthAdapterReadinessView {
    requireActor(actor);
    return runCommand(this.deps, "getAuthAdapterReadiness", () => {
      const now = this.deps.clock.now();
      const coverage = new Map<string, number>();
      for (const profile of this.profiles) {
        const key = coverageKey(profile);
        coverage.set(key, (coverage.get(key) ?? 0) + 1);
      }

      const entries = this.profiles
        .map((profile) => this.evaluate(profile, coverage))
        .sort(
          (left, right) =>
            left.service.localeCompare(right.service) ||
            left.connector_id.localeCompare(right.connector_id) ||
            left.purpose.localeCompare(right.purpose) ||
            left.profile_id.localeCompare(right.profile_id),
        );
      const ready = entries.filter((entry) => entry.state === "ready").length;
      return {
        generated_at: now,
        real_execution: "not_run" as const,
        ready,
        blocked: entries.length - ready,
        entries,
      };
    });
  }

  private evaluate(
    profile: AuthAdapterProfile,
    coverage: ReadonlyMap<string, number>,
  ): AuthAdapterReadinessEntry {
    const strategy = this.strategies.get(profile.strategy_id);
    const evaluation = evaluateAuthAdapter({
      profile,
      manifest: this.registry.find(profile.connector_id),
      strategy: strategy === undefined ? undefined : factsFor(strategy),
      duplicate: (coverage.get(coverageKey(profile)) ?? 0) > 1,
    });
    return {
      profile_id: profile.profile_id,
      service: profile.service,
      connector_id: profile.connector_id,
      auth_kind: profile.auth_kind,
      purpose: profile.purpose,
      strategy_id: profile.strategy_id,
      response_mode: profile.response_mode,
      refresh_required: profile.refresh_required,
      state: evaluation.blockers.length === 0 ? "ready" : "blocked",
      blockers: evaluation.blockers,
      missing_capabilities: evaluation.missing_capabilities,
      ...(evaluation.observed === undefined
        ? {}
        : { observed: evaluation.observed }),
    };
  }
}

function coverageKey(profile: AuthAdapterProfile): string {
  return `${profile.service}\u0000${profile.connector_id}\u0000${profile.purpose}`;
}

/**
 * 能力以 descriptor 声明与实际方法存在的交集为准：声明了但没有实现，
 * 认证服务同样会拒绝，因此不能算作就绪。
 */
function factsFor(strategy: AuthStrategy): AuthAdapterStrategyFacts {
  return {
    descriptor: strategy.descriptor,
    effective_capabilities: implementedCapabilities(strategy).filter(
      (capability) => strategy.descriptor.capabilities.includes(capability),
    ),
  };
}

function implementedCapabilities(
  strategy: AuthStrategy,
): readonly AuthCapability[] {
  const capabilities: AuthCapability[] = [];
  if (strategy.begin !== undefined) {
    capabilities.push("begin");
  }
  if (strategy.complete !== undefined) {
    capabilities.push("complete");
  }
  if (strategy.refresh !== undefined) {
    capabilities.push("refresh");
  }
  if (strategy.revoke !== undefined) {
    capabilities.push("revoke");
  }
  if (strategy.verifySubject !== undefined) {
    capabilities.push("verify_subject");
  }
  return capabilities;
}
