/**
 * NEXT-12：public provider 声明的只读就绪检查。
 *
 * 服务只解析宿主显式提供的声明并运行纯策略；不读取 auth/models 文件、
 * 不访问保险库、不调用 provider 或网络。结果只含 profile 标识、状态、
 * 工具类别与固定 blocker，不复制配置路径或任何秘密。
 */

import { AppError } from "../contracts/errors.js";
import {
  publicProviderDeclarationsSchema,
  type PublicProviderDeclaration,
  type PublicProviderReadinessView,
} from "../contracts/providerProfile.js";
import { parseInput } from "../contracts/schemas.js";
import { evaluatePublicProviderProfile } from "../domain/providerProfile.js";
import type { PublicProviderQuotaSource } from "../ports/publicProviderQuota.js";
import {
  requireActor,
  runCommand,
  type ApplicationDeps,
} from "./support.js";

export class PublicProviderReadinessService {
  private readonly declarations: readonly PublicProviderDeclaration[];
  private readonly quotaSource: PublicProviderQuotaSource | undefined;

  constructor(
    private readonly deps: ApplicationDeps,
    declarations: unknown,
    quotaSource?: PublicProviderQuotaSource | undefined,
  ) {
    const parsed = parseInput(publicProviderDeclarationsSchema, declarations);
    const seen = new Set<string>();
    for (const declaration of parsed) {
      if (seen.has(declaration.profile_id)) {
        throw new AppError("invalid_request", "public provider profile 重复");
      }
      seen.add(declaration.profile_id);
    }
    this.declarations = Object.freeze(
      parsed.map((declaration) => Object.freeze({ ...declaration })),
    );
    this.quotaSource = quotaSource;
  }

  /**
   * 只读汇总：已解锁不是必要条件，但调用方仍须是本机已验证 actor。
   * 路径与模型配置不进入结果，`real_execution` 恒为 `not_run`。
   */
  inspect(actor: unknown): PublicProviderReadinessView {
    requireActor(actor);
    return runCommand(this.deps, "getPublicProviderReadiness", () => {
      const profiles = this.declarations
        .map((declaration) => {
          const profile = evaluatePublicProviderProfile(declaration);
          const quota = this.quotaSource?.statusFor(declaration.provider);
          return quota === undefined ? profile : { ...profile, quota };
        })
        .sort((left, right) =>
          left.profile_id.localeCompare(right.profile_id),
        );
      const ready = profiles.filter(
        (profile) => profile.status === "ready",
      ).length;
      return Object.freeze({
        declared: profiles.length,
        ready,
        blocked: profiles.length - ready,
        profiles: Object.freeze(profiles),
        config_read: "none" as const,
        credential_access: "none" as const,
        real_execution: "not_run" as const,
        quota_source: this.quotaSource === undefined
          ? "none" as const
          : "configured" as const,
      });
    });
  }

  async refreshQuota(): Promise<void> {
    await this.quotaSource?.refresh();
  }
}
