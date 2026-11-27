/**
 * NEXT-08 切片 1 L0 演示：按服务的认证适配清单与离线就绪核对。
 *
 * 使用临时私有库、合成连接器注册表与 fake 认证策略；不读取凭据、不打开
 * 网络、不调用策略方法。输出只含清单标识、用途、状态、阻断原因与计数。
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DEFAULT_STORE_LIMITS,
  type LocalWorkbenchActor,
} from "../contracts/common.js";
import { isAppError } from "../contracts/errors.js";
import { createAuthAdapterReadinessService } from "../application/services.js";
import { ConnectorRegistry } from "../application/connectorRegistry.js";
import { FakeAuthStrategy } from "../adapters/fake/fakeAuthStrategy.js";
import { FAKE_EMAIL_MANIFEST } from "../adapters/fake/fakeEmailConnector.js";
import { FAKE_SOCIAL_MANIFEST } from "../adapters/fake/fakeSocialReactConnector.js";
import { CryptoIdGenerator } from "../infrastructure/cryptoIds.js";
import { openPrivateDomainStore } from "../infrastructure/sqlite/domainStore.js";
import { JsonLineSafeLogger } from "../ports/logger.js";

const ACTOR: LocalWorkbenchActor = {
  actor_id: "demo-next08-workbench",
  surface: "local_workbench",
  verified: true,
};

class DemoClock {
  private current: string;

  constructor(start: string) {
    this.current = start;
  }

  now(): string {
    return this.current;
  }
}

function line(step: string, detail: string): void {
  process.stdout.write(`${step}: ${detail}\n`);
}

function profile(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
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

function blockedCode(action: () => unknown): string {
  try {
    action();
    return "unexpected_success";
  } catch (error) {
    return isAppError(error) ? error.code : "internal_error";
  }
}

async function main(): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), "pi-personal-agent-next08-"));
  const logger = new JsonLineSafeLogger({
    sink: (value) => process.stdout.write(`${value}\n`),
  });
  const clock = new DemoClock("2026-11-16T12:00:00.000Z");
  const store = openPrivateDomainStore({
    dataRoot: root,
    clock,
    logger,
    limits: DEFAULT_STORE_LIMITS,
  });
  try {
    const deps = {
      store,
      clock,
      logger,
      ids: new CryptoIdGenerator(),
      limits: DEFAULT_STORE_LIMITS,
    };
    const registry = new ConnectorRegistry([
      FAKE_EMAIL_MANIFEST,
      FAKE_SOCIAL_MANIFEST,
    ]);
    const ready = new FakeAuthStrategy({
      strategy_id: "synthetic-password-network",
      transport: "network",
    });
    const synthetic = new FakeAuthStrategy({
      strategy_id: "synthetic-password-local",
      transport: "synthetic",
    });
    const noVerify = new FakeAuthStrategy({
      strategy_id: "synthetic-password-no-verify",
      transport: "network",
      capabilities: ["begin", "complete", "revoke"],
    });
    const pat = new FakeAuthStrategy({
      strategy_id: "synthetic-pat-network",
      auth_kind: "personal_access_token",
      transport: "network",
    });
    const strategies = [ready, synthetic, noVerify, pat];
    const profiles = [
      profile(),
      profile({
        profile_id: "email-write-v1",
        purpose: "write",
        response_mode: "write_readback",
        strategy_id: "synthetic-password-local",
      }),
      profile({
        profile_id: "social-read-v1",
        service: "social",
        connector_id: "fake-social",
        strategy_id: "synthetic-password-no-verify",
      }),
      profile({
        profile_id: "course-read-v1",
        service: "course",
        connector_id: "canvas-course",
        auth_kind: "personal_access_token",
        strategy_id: "synthetic-pat-network",
      }),
    ];

    const service = createAuthAdapterReadinessService(
      deps,
      registry,
      strategies,
      profiles,
    );
    const view = service.list(ACTOR);
    line(
      "summary",
      `ready=${view.ready} blocked=${view.blocked} real_execution=${view.real_execution}`,
    );
    for (const entry of view.entries) {
      line(
        "adapter",
        `${entry.profile_id} purpose=${entry.purpose} state=${entry.state} blockers=${entry.blockers.join(",") || "none"} missing=${entry.missing_capabilities.join(",") || "none"}`,
      );
    }

    const strategyCalls = strategies.reduce(
      (total, strategy) =>
        total +
        strategy.counters.begin +
        strategy.counters.complete +
        strategy.counters.refresh +
        strategy.counters.revoke +
        strategy.counters.verify_subject,
      0,
    );
    line("strategy_calls", `total=${strategyCalls}`);
    line(
      "store_counts",
      `accounts=${store.read((tx) => tx.listAccounts().length)} credentials=${store.read((tx) => tx.listCredentials().length)}`,
    );

    line(
      "invalid_profile",
      blockedCode(() =>
        createAuthAdapterReadinessService(deps, registry, strategies, [
          profile({ response_mode: "write_readback" }),
        ]),
      ),
    );
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
}

await main();
