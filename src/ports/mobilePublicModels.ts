import type {
  MobileAgentModelOption,
  MobileAgentModelSettings,
  MobilePublicModelCatalogView,
} from "../contracts/mobile.js";
import type { PublicProviderQuotaSource } from "./publicProviderQuota.js";

/** Paired-phone access to the host-registered public model catalog. */
export interface MobilePublicModelAccess {
  inspect(actor: unknown): MobilePublicModelCatalogView;
  modelOptions(): readonly MobileAgentModelOption[];
  defaultModelSettings(): MobileAgentModelSettings;
  modelConfigRevision(): string;
}

export interface MobilePublicModelCatalogOptions {
  readonly option: MobileAgentModelOption;
  readonly quotaSource?: PublicProviderQuotaSource | undefined;
  readonly provider?: string | undefined;
  readonly model_id?: string | undefined;
}
