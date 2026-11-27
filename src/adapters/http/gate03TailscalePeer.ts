import { execFile } from "node:child_process";
import type { IncomingMessage } from "node:http";
import { isIPv4 } from "node:net";
import { isAbsolute } from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import type { TailscalePeer } from "../../application/tailscaleDeviceCredential.js";

const run = promisify(execFile);
const userId = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const whoisResponse = z.object({
  Node: z.object({
    StableID: z.string().min(1).max(128),
    User: userId,
    Addresses: z.array(z.string()),
    Expired: z.boolean().optional(),
    Sharer: z.number().optional(),
    Tags: z.array(z.string()).nullable().optional(),
  }),
  UserProfile: z.object({ ID: userId }),
});

export function isTailscaleIPv4(address: string): boolean {
  return isIPv4(address) && address.startsWith("100.") &&
    Number(address.split(".")[1]) >= 64 && Number(address.split(".")[1]) <= 127;
}

export type Gate03PeerResolver = (socket: IncomingMessage["socket"]) => Promise<TailscalePeer | undefined>;

/** For a direct Tailscale-interface listener. PROXY protocol and HTTP forwarding headers are outside this boundary. */
export function createGate03TailscalePeerResolver(
  boundAddress: string,
  whois: (remoteEndpoint: string) => Promise<unknown>,
): Gate03PeerResolver {
  if (!isTailscaleIPv4(boundAddress)) throw new Error("Expected a Tailscale IPv4 bind address");
  return async ({ localAddress, remoteAddress, remotePort }) => {
    if (localAddress !== boundAddress || remoteAddress === undefined || remoteAddress === boundAddress ||
        !isTailscaleIPv4(remoteAddress) || remotePort === undefined ||
        !Number.isInteger(remotePort) || remotePort < 1 || remotePort > 65_535) return undefined;
    let raw: unknown;
    try {
      raw = await whois(`${remoteAddress}:${remotePort}`);
    } catch {
      return undefined;
    }
    const parsed = whoisResponse.safeParse(raw);
    if (!parsed.success) return undefined;
    const { Node: node, UserProfile: user } = parsed.data;
    if (node.Expired || node.Sharer || node.Tags?.length ||
        node.User !== user.ID || !node.Addresses.includes(`${remoteAddress}/32`)) return undefined;
    return { node_id: node.StableID, user_id: String(user.ID) };
  };
}

/** Invoke only the explicitly selected local CLI. No shell or remote management API is used. */
export function gate03TailscaleWhois(executable: string) {
  if (!isAbsolute(executable)) throw new Error("Tailscale CLI requires an absolute path");
  return async (remoteEndpoint: string): Promise<unknown> => {
    const { stdout } = await run(executable, ["whois", "--json", "--proto", "tcp", remoteEndpoint], {
      encoding: "utf8", timeout: 1_500, maxBuffer: 64 * 1024, windowsHide: true,
    });
    return JSON.parse(stdout) as unknown;
  };
}
