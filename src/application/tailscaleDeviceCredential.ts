import { z } from "zod";
import type { DeviceRegistration } from "../contracts/entities.js";
import { AppError } from "../contracts/errors.js";
import type { DomainTransaction } from "../ports/domainStore.js";

export const tailscalePeerSchema = z.strictObject({
  node_id: z.string().min(1).max(128),
  user_id: z.string().regex(/^[0-9]{1,20}$/u),
});
export type TailscalePeer = z.infer<typeof tailscalePeerSchema>;

const credentialSchema = tailscalePeerSchema.extend({
  algorithm: z.literal("tailscale-node-v1"),
  credential_id: z.string().min(1),
  origin: z.string().min(1),
  created_at: z.string().datetime(),
});
export type StoredTailscaleCredential = z.infer<typeof credentialSchema>;

export function assertTailscaleCredential(
  tx: DomainTransaction,
  device: DeviceRegistration,
  origin: string,
  peer: TailscalePeer,
): void {
  if (device.credential_ref === undefined) throw new AppError("device_key_missing");
  let value: unknown;
  try {
    value = JSON.parse(tx.getObject(device.credential_ref).content) as unknown;
  } catch {
    throw new AppError("device_key_missing");
  }
  const credential = credentialSchema.safeParse(value);
  if (!credential.success || credential.data.origin !== origin ||
      credential.data.node_id !== peer.node_id || credential.data.user_id !== peer.user_id) {
    throw new AppError("actor_mismatch");
  }
}
