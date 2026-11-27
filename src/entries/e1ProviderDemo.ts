/**
 * NEXT-12 切片 1 L0 演示：public provider 声明与工具 profile 就绪检查。
 *
 * 使用临时私有库与合成声明；不读取 auth/models 文件、不访问保险库或网络、
 * 不调用 provider。输出只含 profile 标识、状态、工具类别与固定 blocker，
 * 不打印配置路径、模型密钥或真实账户信息。
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DEFAULT_STORE_LIMITS,
  type LocalWorkbenchActor,
} from "../contracts/common.js";
import { isAppError } from "../contracts/errors.js";
import { PublicProviderReadinessService } from "../application/publicProviderReadiness.js";
import { CryptoIdGenerator } from "../infrastructure/cryptoIds.js";
import { openPrivateDomainStore } from "../infrastructure/sqlite/domainStore.js";
import { JsonLineSafeLogger } from "../ports/logger.js";

const ACTOR: LocalWorkbenchActor = {
  actor_id: "demo-next12-workbench",
  surface: "local_workbench",
  verified: true,
};

const DECLARATIONS = [
  {
    profile_id: "public-ready",
    provider: "synthetic-public",
    model_id: "synthetic-model",
    auth_path: "C:/synthetic/pi/auth.json",
    models_path: "C:/synthetic/pi/models.json",
    tool_profile: "workspace-write",
    workspace_root: "C:/synthetic/workspace",
  },
  {
    profile_id: "public-relative-auth",
    provider: "synthetic-public",
    model_id: "synthetic-model",
    auth_path: "relative/auth.json",
    models_path: "C:/synthetic/pi/models.json",
    tool_profile: "chat-only",
  },
  {
    profile_id: "public-readonly-missing-workspace",
    provider: "synthetic-public",
    model_id: "synthetic-model",
    auth_path: "C:/synthetic/pi/auth.json",
    models_path: "C:/synthetic/pi/models.json",
    tool_profile: "read-only",
  },
  {
    profile_id: "public-chat-with-workspace",
    provider: "synthetic-public",
    model_id: "synthetic-model",
    auth_path: "C:/synthetic/pi/auth.json",
    models_path: "C:/synthetic/pi/models.json",
    tool_profile: "chat-only",
    workspace_root: "C:/synthetic/workspace",
  },
];

class DemoClock {
  now(): string {
    return "2026-11-16T19:00:00.000Z";
  }
}

function line(step: string, detail: string): void {
  process.stdout.write(`${step}: ${detail}\n`);
}

function main(): void {
  const root = mkdtempSync(join(tmpdir(), "pi-personal-agent-next12-"));
  const logger = new JsonLineSafeLogger({
    sink: (value) => process.stdout.write(`${value}\n`),
  });
  const store = openPrivateDomainStore({
    dataRoot: root,
    clock: new DemoClock(),
    logger,
    limits: DEFAULT_STORE_LIMITS,
  });
  try {
    const service = new PublicProviderReadinessService(
      {
        store,
        clock: new DemoClock(),
        ids: new CryptoIdGenerator(),
        logger,
        limits: DEFAULT_STORE_LIMITS,
      },
      DECLARATIONS,
    );
    const view = service.inspect(ACTOR);
    line(
      "readiness",
      `declared=${view.declared} ready=${view.ready} blocked=${view.blocked}`,
    );
    for (const profile of view.profiles) {
      if (profile.status === "ready") {
        line(
          "ready",
          [
            `profile=${profile.profile_id}`,
            `provider=${profile.provider}`,
            `model=${profile.model_id}`,
            `tool_profile=${profile.tool_profile}`,
            `tools=${profile.tools.join(",")}`,
            `workspace_scoped=${profile.workspace_scoped}`,
          ].join(" "),
        );
      } else {
        line(
          "blocked",
          `profile=${profile.profile_id} blockers=${profile.blockers.join(",")}`,
        );
      }
    }
    line(
      "effects",
      "config_read=none credential_access=none real_execution=not_run provider_calls=0",
    );
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
}

try {
  main();
} catch (error: unknown) {
  const code = isAppError(error) ? error.code : "internal_error";
  process.stderr.write(`next12_demo_failed: ${code}\n`);
  process.exitCode = 1;
}
