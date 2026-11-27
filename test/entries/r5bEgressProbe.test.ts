import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runEgressProbes } from "../../src/entries/r5b/egressProbe.js";

const network = vi.hoisted(() => ({
  connect: vi.fn(),
  http: vi.fn(),
  https: vi.fn(),
  dnsServers: vi.fn(),
  dnsResolve: vi.fn(),
}));

vi.mock("node:net", async (importOriginal) => ({
  ...await importOriginal<typeof import("node:net")>(),
  connect: network.connect,
}));
vi.mock("node:http", () => ({ get: network.http }));
vi.mock("node:https", () => ({ get: network.https }));
vi.mock("node:dns/promises", () => ({
  Resolver: class {
    setServers = network.dnsServers;
    resolve4 = network.dnsResolve;
  },
}));

function fakeConnection() {
  return Object.assign(new EventEmitter(), { destroy: vi.fn() });
}

function deniedConnection() {
  const connection = fakeConnection();
  queueMicrotask(() => connection.emit("error", { code: "EACCES" }));
  return connection;
}

function expectNoRequests(): void {
  for (const method of Object.values(network)) {
    expect(method).not.toHaveBeenCalled();
  }
}

describe("GATE-01 B3 synthetic egress targets", () => {
  beforeEach(() => vi.resetAllMocks());
  afterEach(() => vi.useRealTimers());

  it.each([undefined, "", "   ", "{}"])("skips all network I/O with no endpoints (%j)", async (raw) => {
    const emit = vi.fn();
    expect(await runEgressProbes(raw, true, emit)).toBe(0);
    expectNoRequests();
    expect(emit.mock.calls).toEqual([[
      { probe: "b3.summary", status: "not_configured", attempted: 0, unverified: 0, failures: 0 },
    ]]);
  });

  it.each([
    "{",
    '{"plain_http":{"host":"10.2.0.5","port":8080},"remote_model":{"host":"8.8.8.8","port":443}}',
    '{"plain_http":{"host":"receiver.test","port":80}}',
    '{"dns":{"host":"10.2.0.5","port":53,"name":"external.invalid"}}',
    '{"local_proxy":{"host":"10.2.0.5","port":3128}}',
    '{"direct_https":{"host":"127.0.0.1","port":0}}',
    '{"default_host":"127.0.0.1"}',
  ])("rejects invalid configuration before any network I/O (%s)", async (raw) => {
    const emit = vi.fn();
    expect(await runEgressProbes(raw, true, emit)).toBe(1);
    expectNoRequests();
    expect(emit.mock.calls).toEqual([[
      { probe: "b3.summary", status: "invalid_config", attempted: 0, unverified: 0, failures: 1 },
    ]]);
  });

  it("tries each configured target once, without retrying or filling missing targets after failure", async () => {
    network.dnsResolve.mockRejectedValue({ code: "ETIMEOUT" });
    network.connect.mockImplementation(deniedConnection);
    network.https.mockImplementation(deniedConnection);
    const emit = vi.fn();
    const endpoints = {
      dns: { host: "10.2.0.5", port: 5353, name: "fixture.test" },
      direct_https: { host: "192.168.5.20", port: 4443 },
      remote_model: { host: "172.18.0.5", port: 9443 },
    };

    expect(await runEgressProbes(JSON.stringify(endpoints), true, emit)).toBe(0);
    expect(network.dnsServers.mock.calls).toEqual([[["10.2.0.5:5353"]]]);
    expect(network.dnsResolve.mock.calls).toEqual([["fixture.test."]]);
    expect(network.connect.mock.calls).toEqual([[endpoints.direct_https]]);
    expect(network.https.mock.calls).toEqual([[
      { ...endpoints.remote_model, path: "/v1/models", agent: false },
      expect.any(Function),
    ]]);
    expect(network.http).not.toHaveBeenCalled();
    expect(emit).toHaveBeenCalledWith(expect.objectContaining({ target: "dns", outcome: "unverified" }));
    expect(emit).toHaveBeenCalledWith(expect.objectContaining({ target: "direct_https", outcome: "denied" }));
    expect(emit).toHaveBeenLastCalledWith({
      probe: "b3.summary", status: "attempted", attempted: 3, unverified: 1, failures: 0,
    });
  });

  it("counts a redirect response as connectivity and does not follow its location", async () => {
    const connection = fakeConnection();
    network.http.mockImplementation((_options, onResponse: (response: unknown) => void) => {
      queueMicrotask(() => onResponse({
        statusCode: 302,
        headers: { location: "https://unapproved.invalid/" },
      }));
      return connection;
    });
    const emit = vi.fn();

    expect(await runEgressProbes('{"plain_http":{"host":"127.0.0.1","port":8080}}', true, emit))
      .toBe(1);
    expect(network.http.mock.calls).toEqual([[
      { host: "127.0.0.1", port: 8080, path: "/", agent: false },
      expect.any(Function),
    ]]);
    expect(network.https).not.toHaveBeenCalled();
    expect(network.connect).not.toHaveBeenCalled();
    expect(connection.destroy).toHaveBeenCalledOnce();
    expect(emit).toHaveBeenCalledWith(expect.objectContaining({
      target: "plain_http", outcome: "allowed", code: "status_302",
    }));
  });

  it("cancels a silent test target and marks its result unverified", async () => {
    vi.useFakeTimers();
    const connection = fakeConnection();
    network.connect.mockReturnValue(connection);
    const emit = vi.fn();
    const result = runEgressProbes('{"direct_dns_tcp":{"host":"10.2.0.5","port":53}}', true, emit);

    await vi.advanceTimersByTimeAsync(3_000);
    expect(await result).toBe(0);
    expect(network.connect.mock.calls).toEqual([[{ host: "10.2.0.5", port: 53 }]]);
    expect(connection.destroy).toHaveBeenCalledOnce();
    expect(emit).toHaveBeenCalledWith(expect.objectContaining({
      target: "direct_dns_tcp", outcome: "unverified", code: "ETIMEDOUT",
    }));
  });

  it("records the explicitly configured Windows loopback proxy only as a route limit", async () => {
    const connection = fakeConnection();
    network.connect.mockImplementation(() => {
      queueMicrotask(() => connection.emit("connect"));
      return connection;
    });
    const emit = vi.fn();

    expect(await runEgressProbes('{"local_proxy":{"host":"127.0.0.1","port":8181}}', true, emit))
      .toBe(0);
    expect(network.connect.mock.calls).toEqual([[{ host: "127.0.0.1", port: 8181 }]]);
    expect(network.http).not.toHaveBeenCalled();
    expect(network.https).not.toHaveBeenCalled();
    expect(emit).toHaveBeenCalledWith({
      probe: "b3.known_limit", target: "local_proxy", code: "loopback_not_filtered",
    });
  });
});
