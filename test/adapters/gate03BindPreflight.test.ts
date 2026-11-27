import { describe, expect, it, vi } from "vitest";
import { preflightGate03Bind } from "../../src/adapters/http/gate03BindPreflight.js";

const config = { bind_host: "192.168.50.10", port: 8443 };
const observed = {
  localAddresses: ["192.168.50.10", "fd12:3456::10", "fe80::a%12"],
  listeningPorts: [80, 443],
};

describe("GATE-03 no-listener host readiness", () => {
  it("accepts an assigned private address and an unused port", () => {
    const snapshot = vi.fn(() => observed);
    expect(() => preflightGate03Bind(config, snapshot)).not.toThrow();
    expect(snapshot).toHaveBeenCalledOnce();
    expect(() => preflightGate03Bind({ ...config, bind_host: "FD12:3456:0:0:0:0:0:10" }, snapshot)).not.toThrow();
  });

  it("rejects an unassigned address and an occupied TCP port", () => {
    expect(() => preflightGate03Bind({ ...config, bind_host: "192.168.50.11" }, () => observed))
      .toThrow(/^bind_address_unassigned$/u);
    expect(() => preflightGate03Bind({ ...config, port: 443 }, () => observed))
      .toThrow(/^port_already_listening$/u);
  });

  it.each(["localhost", "127.0.0.2", "0:0:0:0:0:0:0:1"])("rejects loopback for mobile readiness before inventory (%s)", (bind_host) => {
    const snapshot = vi.fn(() => observed);
    expect(() => preflightGate03Bind({ ...config, bind_host }, snapshot)).toThrow(/^loopback_only$/u);
    expect(snapshot).not.toHaveBeenCalled();
  });

  it("does not infer availability from unreadable or empty interface observations", () => {
    const inaccessible = () => { throw new Error("GATE03-SYNTHETIC-OS-DETAIL"); };
    expect(() => preflightGate03Bind(config, inaccessible)).toThrow(/^bind_state_unverified$/u);
    expect(() => preflightGate03Bind(config, () => ({ localAddresses: [], listeningPorts: [] })))
      .toThrow(/^bind_state_unverified$/u);
  });
});
