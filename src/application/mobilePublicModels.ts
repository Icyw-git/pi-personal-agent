/**
 * Safe public-model projection for a paired phone.
 *
 * Public quota is advisory metadata for the public route. The catalog never
 * exposes provider/model identifiers, credential paths, raw quota ratios or
 * private model choices.
 */

import { createHash } from "node:crypto";
import {
  MOBILE_AGENT_THINKING_LEVELS,
  type MobileAgentModelOption,
  type MobileAgentModelSettings,
  type MobilePublicModelCatalogView,
  type MobilePublicModelOption,
} from "../contracts/mobile.js";
import type {
  MobilePublicModelAccess,
  MobilePublicModelCatalogOptions,
} from "../ports/mobilePublicModels.js";
import type { PublicProviderQuotaSource } from "../ports/publicProviderQuota.js";
import {
  requirePairedDeviceActor,
  runCommand,
  type ApplicationDeps,
} from "./support.js";

function revisionFor(
  option: MobileAgentModelOption,
  provider: string | undefined,
  modelId: string | undefined,
): string {
  return createHash("sha256")
    .update(JSON.stringify({
      id: option.id,
      label: option.label,
      provider,
      model_id: modelId,
      available_thinking_levels: option.available_thinking_levels,
      default_thinking_level: option.default_thinking_level,
    }))
    .digest("hex")
    .slice(0, 32);
}

export class MobilePublicModelCatalog implements MobilePublicModelAccess {
  private readonly option: MobileAgentModelOption;
  private readonly settings: MobileAgentModelSettings;
  private readonly quotaSource: PublicProviderQuotaSource | undefined;
  private readonly provider: string | undefined;
  private readonly modelId: string | undefined;
  private readonly revision: string;

  constructor(
    private readonly deps: ApplicationDeps,
    options: MobilePublicModelCatalogOptions,
  ) {
    if (!options.option.id || !options.option.label) {
      throw new Error("invalid_public_model_option");
    }
    if (
      !MOBILE_AGENT_THINKING_LEVELS.includes(
        options.option.default_thinking_level,
      ) ||
      !options.option.available_thinking_levels.includes(
        options.option.default_thinking_level,
      )
    ) {
      throw new Error("invalid_public_model_thinking_level");
    }
    this.option = Object.freeze({
      ...options.option,
      available_thinking_levels: Object.freeze([
        ...options.option.available_thinking_levels,
      ]),
    });
    this.settings = Object.freeze({
      model_id: options.option.id,
      thinking_level: options.option.default_thinking_level,
    });
    this.quotaSource = options.quotaSource;
    this.provider = options.provider;
    this.modelId = options.model_id;
    this.revision = revisionFor(this.option, this.provider, this.modelId);
  }

  inspect(actor: unknown): MobilePublicModelCatalogView {
    requirePairedDeviceActor(actor);
    return runCommand(this.deps, "getMobilePublicModelCatalog", () => {
      const quota = this.provider === undefined
        ? undefined
        : this.quotaSource?.statusFor(this.provider);
      const model: MobilePublicModelOption = quota === undefined
        ? this.option
        : { ...this.option, quota };
      return Object.freeze({
        models: Object.freeze([Object.freeze(model)]),
        default_model_settings: this.settings,
        config_revision: this.revision,
        source: "host_registered" as const,
        private_tools: "none" as const,
        private_data: "none" as const,
      });
    });
  }

  modelOptions(): readonly MobileAgentModelOption[] {
    return Object.freeze([this.option]);
  }

  defaultModelSettings(): MobileAgentModelSettings {
    return this.settings;
  }

  modelConfigRevision(): string {
    return this.revision;
  }
}
