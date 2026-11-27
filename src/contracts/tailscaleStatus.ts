import { z } from "zod";

const peerStatus = z.object({
  ID: z.string().optional(),
  StableID: z.string().optional(),
  UserID: z.union([z.string().min(1), z.number().int().nonnegative()]),
  HostName: z.string().optional(),
  OS: z.string(),
  Online: z.boolean(),
});

export const tailscaleBackendStatusSchema = z.object({ BackendState: z.string().min(1) });

export const tailscaleStatusSchema = tailscaleBackendStatusSchema.extend({
  Self: z.object({
    DNSName: z.string().min(1),
    TailscaleIPs: z.array(z.string().min(1)).min(1),
  }),
  Peer: z.record(z.string(), peerStatus).nullish().transform((peers) => peers ?? {}),
});

export function tailscalePeerNodeId(peer: z.output<typeof peerStatus>): string | undefined {
  return peer.StableID || peer.ID || undefined;
}
