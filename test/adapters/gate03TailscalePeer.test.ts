import { Socket } from "node:net";
import { describe, expect, it, vi } from "vitest";
import { createGate03TailscalePeerResolver } from "../../src/adapters/http/gate03TailscalePeer.js";

const host = "100.70.1.10";
const phone = "100.70.1.20";
const verified = {
  Node: { StableID: "synthetic-phone", User: 7123, Addresses: [`${phone}/32`] },
  UserProfile: { ID: 7123 },
};

function connection(localAddress: string, remoteAddress: string, remotePort = 51300): Socket {
  const socket = new Socket();
  Object.defineProperties(socket, {
    localAddress: { value: localAddress },
    remoteAddress: { value: remoteAddress },
    remotePort: { value: remotePort },
  });
  return socket;
}

describe("GATE-03 Tailscale connection identity", () => {
  it("passes the actual peer socket endpoint to whois", async () => {
    const lookup = vi.fn(async () => verified);
    const resolve = createGate03TailscalePeerResolver(host, lookup);
    const socket = connection(host, phone);
    try {
      expect(await resolve(socket)).toEqual({ node_id: "synthetic-phone", user_id: "7123" });
      expect(lookup).toHaveBeenCalledExactlyOnceWith(`${phone}:51300`);
    } finally {
      socket.destroy();
    }
  });

  it("rejects loopback, LAN, self, and the wrong local interface before consulting whois", async () => {
    const lookup = vi.fn(async () => verified);
    const resolve = createGate03TailscalePeerResolver(host, lookup);
    for (const [local, remote] of [[host, "127.0.0.1"], [host, "192.168.1.2"], [host, host], ["127.0.0.1", phone]] as const) {
      const socket = connection(local, remote);
      try {
        expect(await resolve(socket)).toBeUndefined();
      } finally {
        socket.destroy();
      }
    }
    expect(lookup).not.toHaveBeenCalled();
  });

  it("rejects expired, shared, tagged, redirected, mismatched and failed lookups", async () => {
    const socket = connection(host, phone);
    try {
      const missing = createGate03TailscalePeerResolver(host, async () => { throw new Error("synthetic-local-api-error"); });
      expect(await missing(socket)).toBeUndefined();
      const refused = [
        { ...verified, Node: { ...verified.Node, Expired: true } },
        { ...verified, Node: { ...verified.Node, Sharer: 7171 } },
        { ...verified, Node: { ...verified.Node, Tags: ["tag:synthetic"] } },
        { ...verified, Node: { ...verified.Node, Addresses: ["100.70.1.0/24"] } },
        { ...verified, UserProfile: { ID: 7124 } },
        {},
      ];
      for (const response of refused) {
        const resolve = createGate03TailscalePeerResolver(host, async () => response);
        expect(await resolve(socket)).toBeUndefined();
      }
    } finally {
      socket.destroy();
    }
  });
});
