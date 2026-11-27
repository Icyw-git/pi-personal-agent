/** 平台包只描述宿主登记的代码与能力，不承载账户、秘密或许可。 */
import { z } from "zod";
import type { ConnectorManifest } from "./connector.js";
import { connectorManifestSchema } from "./schemas.js";

export const PLATFORM_HOST_API_VERSION = 1;
export const PLATFORM_CREDENTIAL_STORAGE = ["vault", "ephemeral", "none"] as const;

export interface PlatformPackDescriptor {
  readonly pack_id: string;
  readonly version: string;
  readonly host_api_version: typeof PLATFORM_HOST_API_VERSION;
  readonly credential_storage: (typeof PLATFORM_CREDENTIAL_STORAGE)[number];
  readonly connectors: readonly ConnectorManifest[];
}

export const platformPackDescriptorSchema = z.strictObject({
  pack_id: z.string().min(1).max(128).regex(/^[a-z][a-z0-9-]*$/u),
  version: z.string().max(64).regex(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/u),
  host_api_version: z.literal(PLATFORM_HOST_API_VERSION),
  credential_storage: z.enum(PLATFORM_CREDENTIAL_STORAGE),
  connectors: z.array(connectorManifestSchema).min(1).max(16),
});
