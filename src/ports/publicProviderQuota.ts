import type { PublicProviderQuotaView } from "../contracts/providerProfile.js";

/** Host-owned quota snapshot. Implementations may cache and refresh upstream. */
export interface PublicProviderQuotaSource {
  statusFor(provider: string): PublicProviderQuotaView | undefined;
  refresh(): Promise<void>;
}
